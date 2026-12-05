/**
 * Settings and event-panel work for the POS connection (the Function Tracker
 * way), called from router.ts: testing the key, reading Now Book It's areas,
 * tables and statuses, saving which areas and tables each space takes, the
 * status for each VenueFlow status, and an event's own notes and tables.
 */
import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, eq, gte, inArray, like, or } from "drizzle-orm";
import { getDb, getVenueSettings } from "../db";
import { bookings, eventSpaces, nbiAreaMappings, nbiConnections, nbiLinks, type NbiConnection } from "../../drizzle/schema";
import { isImportedBooking } from "@shared/conversion";
import { isDateOnly } from "@shared/eventDate";
import { catalogPosStatuses, posSectionsFrom, readCatalog, venueToday, type CatalogSection, type NbiCatalog } from "./catalog";
import {
  describePosFailure, getConnectionRow, nbiConnectionKey, posClientFor, posConnectionKey, posVenueTagOf, readApiKey, saveConnection,
  saveConnectionIfUnchanged, UNREADABLE_KEY_MESSAGE, type NbiStatus,
} from "./connection";
import { addDaysYmd, dayLabel, localStamp, timeLabel } from "./plan";
import { defaultStatusMap, durationLabel, effectiveStatusMap, POS_STATUS_KEYS, type PosStatusKey } from "./posPlan";
import { loadPosContext, planPosFor, posSentOf } from "./posReconcile";
import { bookingIdsForAreaChange, bookingIdsWithActiveLinks } from "./reconcile";
import { enqueueBookings } from "./queue";
import { zonedWallTimeToDate } from "@shared/eventDate";
import type { PosClient } from "./posClient";
import { ensurePosWebhook } from "./posTwoWay";

export const CHANGED_WHILE_CHECKING_POS = "The key changed while VenueFlow was asking Now Book It, so nothing was saved. Try again.";

async function venueTz(ownerId: number): Promise<string> {
  return (await getVenueSettings(ownerId))?.timezone ?? "Pacific/Auckland";
}

async function readyPos(ownerId: number): Promise<{ row: NonNullable<Awaited<ReturnType<typeof getConnectionRow>>>; client?: PosClient; failure?: { status: NbiStatus; message: string } }> {
  const row = await getConnectionRow(ownerId);
  if (!row?.apiKeyEnc || row.kind !== "pos") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Save your Now Book It key first." });
  }
  const { key, unreadable } = await readApiKey(row);
  if (unreadable || !key) {
    await saveConnection(ownerId, { status: "key_unreadable", statusMessage: UNREADABLE_KEY_MESSAGE, lastTestedAt: new Date() });
    return { row, failure: { status: "key_unreadable", message: UNREADABLE_KEY_MESSAGE } };
  }
  try {
    return { row, client: posClientFor(row, key) };
  } catch (e) {
    return { row, failure: describePosFailure(e) };
  }
}

/** Days whose free tables are read for the areas list: Now Book It only
 *  lists tables free then, so a few days are joined (a quiet weekday
 *  morning first, when nearly every table is free). */
function scanInstants(tz: string): string[] {
  const today = venueToday(tz);
  const out: string[] = [];
  for (const [days, hour] of [[1, 10], [2, 15], [8, 11], [22, 10]] as const) {
    const [y, m, d] = addDaysYmd(today, days).split("-").map(Number);
    out.push(zonedWallTimeToDate(y, m, d, hour, 0, tz).toISOString().replace(/\.\d{3}Z$/, ".000Z"));
  }
  return out;
}

async function scanPos(client: PosClient, tz: string, previous: NbiCatalog) {
  const answers = [];
  let skipped = 0;
  for (const [i, at] of scanInstants(tz).entries()) {
    try {
      answers.push(await client.getTables({ at, durationMinutes: 60 }));
    } catch (e) {
      if (i === 0) throw e;
      skipped++;
    }
  }
  const seenAt = new Date().toISOString();
  // The areas Now Book It showed this time (not the ones remembered).
  const seen = new Set(answers.flatMap(a => (a ?? []).map(s => (typeof s?.sectionId === "string" ? s.sectionId.trim() : "")).filter(Boolean)));
  return { sections: posSectionsFrom(answers, previous.sections, seenAt), fresh: posSectionsFrom(answers, [], seenAt), seen, skipped };
}

export const POS_NEW_VENUE_MESSAGE = "This key is for a different Now Book It venue from before, so VenueFlow started afresh for it: choose the areas for each space again, then turn sending back on. Bookings VenueFlow made in the other venue were left there.";
export const POS_KNOWN_VENUE_MESSAGE = "This key is for a Now Book It venue VenueFlow was connected to before, so the bookings VenueFlow made there are kept up to date again (none is added twice). Check the areas for each space, then turn sending back on.";
export const POS_VENUE_REFRESH_MESSAGE = "This key looks like it's for a different Now Book It venue from before. Press \"Test connection\" to check it.";

/**
 * Which Now Book It venue the areas just read belong to. A POS key doesn't
 * say, but a venue's area ids are its own, so they are compared with the
 * areas, area choices and bookings of each venue used before on this system.
 * same: carry on. Otherwise switch to `tag` ("" for the first venue): a
 * venue used before (`known`), or a new one. Each venue's bookings and area
 * choices are kept apart by the connection key.
 */
export async function posVenueCheck(ownerId: number, row: NbiConnection, previous: CatalogSection[], seen: Set<string>): Promise<{ same: true } | { same: false; tag: string; known: boolean }> {
  if (seen.size === 0) return { same: true };
  const current = nbiConnectionKey(row)!;
  const base = posConnectionKey(row.env, null);
  const db = (await getDb())!;
  const [links, maps] = await Promise.all([
    db.selectDistinct({ key: nbiLinks.connectionKey, sectionId: nbiLinks.sectionId }).from(nbiLinks)
      .where(and(eq(nbiLinks.ownerId, ownerId), or(eq(nbiLinks.connectionKey, base), like(nbiLinks.connectionKey, `${base}:%`)))),
    db.selectDistinct({ key: nbiAreaMappings.connectionKey, sectionId: nbiAreaMappings.sectionId }).from(nbiAreaMappings)
      .where(and(eq(nbiAreaMappings.ownerId, ownerId), or(eq(nbiAreaMappings.connectionKey, base), like(nbiAreaMappings.connectionKey, `${base}:%`)))),
  ]);
  const byKey = new Map<string, Set<string>>();
  const add = (key: string | null, sectionId: string | null) => {
    if (!key || !sectionId) return;
    if (!byKey.has(key)) byKey.set(key, new Set());
    byKey.get(key)!.add(sectionId);
  };
  for (const s of previous) add(current, s.sectionId);
  for (const r of [...links, ...maps]) add(r.key, r.sectionId);
  const overlaps = (key: string) => [...(byKey.get(key) ?? [])].some(id => seen.has(id));
  if (overlaps(current)) return { same: true };
  const other = [...byKey.keys()].filter(k => k !== current && overlaps(k)).map(k => posVenueTagOf(k, row.env)).find(t => t !== null);
  if (other !== undefined && other !== null) return { same: false, tag: other, known: true };
  // Nothing to compare with yet: this is the venue.
  if (!byKey.get(current)?.size) return { same: true };
  return { same: false, tag: `v${randomBytes(4).toString("hex")}`, known: false };
}

export async function posTestConnection(ownerId: number, view: (row: Awaited<ReturnType<typeof getConnectionRow>>) => unknown) {
  const ready = await readyPos(ownerId);
  if (!ready.client) {
    await saveConnection(ownerId, { status: ready.failure!.status, statusMessage: ready.failure!.message, lastTestedAt: new Date() });
    return { ok: false, ...ready.failure!, connection: view(await getConnectionRow(ownerId)) };
  }
  const { row, client } = ready;
  const tz = await venueTz(ownerId);
  const previous = readCatalog(row.catalog);
  let statuses, scanned;
  try {
    statuses = catalogPosStatuses(await client.getStatuses());
    scanned = await scanPos(client, tz, previous);
  } catch (e) {
    const f = describePosFailure(e);
    const saved = await saveConnectionIfUnchanged(row, { status: f.status, statusMessage: f.message, lastTestedAt: new Date() });
    if (!saved) return { ok: false, status: (await getConnectionRow(ownerId))?.status ?? "untested", message: CHANGED_WHILE_CHECKING_POS, connection: view(await getConnectionRow(ownerId)) };
    return { ok: false, ...f, connection: view(saved) };
  }
  // Another venue's key: start afresh for that venue (nothing of the other
  // venue's is used or sent), or go back to a venue used before.
  const venue = await posVenueCheck(ownerId, row, previous.sections, scanned.seen);
  const sections = venue.same ? scanned.sections : scanned.fresh;
  const tables = sections.reduce((n, s) => n + (s.tables?.length ?? 0), 0);
  const where = client.isLocal ? " (a local test copy)" : row.env === "uat" ? " (test system)" : "";
  const found = `Connected to Now Book It${where} with the POS key. Found ${sections.length} area${sections.length === 1 ? "" : "s"}, ${tables} table${tables === 1 ? "" : "s"} and ${statuses.length} booking statuses.`;
  const message = venue.same ? found : `${found} ${venue.known ? POS_KNOWN_VENUE_MESSAGE : POS_NEW_VENUE_MESSAGE}`;
  const catalog = venue.same ? { ...previous, posStatuses: statuses, sections } : { ...readCatalog(null), posStatuses: statuses, sections };
  const saved = await saveConnectionIfUnchanged(row, {
    status: "ok", statusMessage: message, lastTestedAt: new Date(), catalog, catalogFetchedAt: new Date(),
    // First test: the usual status for each VenueFlow status.
    ...(row.statusMap && venue.same ? {} : { statusMap: defaultStatusMap(statuses) }),
    ...(venue.same ? {} : {
      venueId: venue.tag || null, mode: "off", liveSince: null, horizonDays: null, horizonCheckedAt: null,
      confirmedStatusId: null, functionTagId: null, posPolledAt: null, webhooksStatus: null,
    }),
  });
  if (!saved) return { ok: false, status: (await getConnectionRow(ownerId))?.status ?? "untested", message: CHANGED_WHILE_CHECKING_POS, connection: view(await getConnectionRow(ownerId)) };
  // Sending for real: (re)ask Now Book It to call VenueFlow when a booking moves.
  if (saved.mode === "live") await ensurePosWebhook(ownerId, client);
  return { ok: true, status: "ok" as NbiStatus, message, connection: view(await getConnectionRow(ownerId)) };
}

export async function posRefreshAreas(ownerId: number) {
  const ready = await readyPos(ownerId);
  if (!ready.client) {
    await saveConnection(ownerId, { status: ready.failure!.status, statusMessage: ready.failure!.message });
    return { ok: false, message: ready.failure!.message, sectionCount: 0, serviceCount: 0 };
  }
  const { row, client } = ready;
  const previous = readCatalog(row.catalog);
  let scanned;
  try {
    scanned = await scanPos(client, await venueTz(ownerId), previous);
  } catch (e) {
    const f = describePosFailure(e);
    await saveConnectionIfUnchanged(row, { status: f.status, statusMessage: f.message, lastTestedAt: new Date() });
    return { ok: false, message: f.message, sectionCount: previous.sections.length, serviceCount: 0 };
  }
  // Another venue's areas are never mixed into this venue's list.
  if (!(await posVenueCheck(ownerId, row, previous.sections, scanned.seen)).same) {
    return { ok: false, message: POS_VENUE_REFRESH_MESSAGE, sectionCount: previous.sections.length, serviceCount: 0 };
  }
  const saved = await saveConnectionIfUnchanged(row, { catalog: { ...previous, sections: scanned.sections }, catalogFetchedAt: new Date() });
  if (!saved) return { ok: false, message: CHANGED_WHILE_CHECKING_POS, sectionCount: previous.sections.length, serviceCount: 0 };
  const tables = scanned.sections.reduce((n, s) => n + (s.tables?.length ?? 0), 0);
  return {
    ok: true,
    message: `Found ${scanned.sections.length} area${scanned.sections.length === 1 ? "" : "s"} and ${tables} table${tables === 1 ? "" : "s"} in Now Book It.${scanned.skipped ? " Now Book It wouldn't show some days, so a table that was booked on every day checked may be missing." : ""}`,
    sectionCount: scanned.sections.length, serviceCount: 0,
  };
}

export type PosMappingInput = { spaceId: number; areas: { sectionId: string; tableIds: string[] }[] };

/** Save which areas (and tables) each listed space takes. */
export async function savePosMappings(ownerId: number, expectedConnectionKey: string | null, rows: PosMappingInput[], venueChanged: string) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const ids = rows.map(r => r.spaceId);
  if (new Set(ids).size !== ids.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Each space can only be listed once." });
  if (ids.length === 0) return { saved: 0 };
  const owned = await db.select({ id: eventSpaces.id, name: eventSpaces.name }).from(eventSpaces)
    .where(and(eq(eventSpaces.ownerId, ownerId), inArray(eventSpaces.id, ids)));
  if (owned.length !== ids.length) throw new TRPCError({ code: "BAD_REQUEST", message: "One of those spaces no longer exists. Reload the page and try again." });
  const names = new Map(owned.map(s => [s.id, s.name]));
  const conn = await getConnectionRow(ownerId);
  const connectionKey = nbiConnectionKey(conn);
  if (!connectionKey || conn?.kind !== "pos") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Save your Now Book It key first." });
  if (expectedConnectionKey !== connectionKey) throw new TRPCError({ code: "CONFLICT", message: venueChanged });
  const catalog = readCatalog(conn.catalog);
  const before = await db.select().from(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, ownerId), inArray(nbiAreaMappings.spaceId, ids)));
  const sectionName = (id: string) => catalog.sections.find(s => s.sectionId === id)?.sectionName ?? before.find(m => m.sectionId === id)?.sectionName ?? null;
  const tableName = (sectionId: string, id: string) => catalog.sections.find(s => s.sectionId === sectionId)?.tables?.find(t => t.id === id)?.name
    ?? (() => { for (const m of before) { const i = (m.tableIds ?? []).indexOf(id); if (i >= 0) return m.tableNames?.[i]; } return undefined; })() ?? id;
  const toInsert = rows.flatMap(r => {
    const seen = new Set<string>();
    return r.areas.filter(a => !seen.has(a.sectionId) && seen.add(a.sectionId)).map(a => {
      const tableIds = [...new Set(a.tableIds)];
      return {
        ownerId, spaceId: r.spaceId, spaceName: names.get(r.spaceId)!, connectionKey,
        sectionId: a.sectionId, sectionName: sectionName(a.sectionId),
        serviceId: null, serviceName: null, keepClear: false, setupMinutes: 0, packdownMinutes: 0, includeDiaryOnlyTables: true,
        tableIds, tableNames: tableIds.map(t => tableName(a.sectionId, t)),
      };
    });
  });
  await db.transaction(async (tx) => {
    const [locked] = await tx.select({ env: nbiConnections.env, venueId: nbiConnections.venueId, kind: nbiConnections.kind }).from(nbiConnections)
      .where(eq(nbiConnections.ownerId, ownerId)).for("update");
    if (nbiConnectionKey(locked) !== connectionKey) throw new TRPCError({ code: "CONFLICT", message: venueChanged });
    await tx.delete(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, ownerId), inArray(nbiAreaMappings.spaceId, ids)));
    if (toInsert.length) await tx.insert(nbiAreaMappings).values(toInsert);
  });
  await enqueueBookings(ownerId, await bookingIdsForAreaChange(ownerId, connectionKey), "areas");
  return { saved: toInsert.length };
}

export async function setPosStatusMap(ownerId: number, input: Partial<Record<PosStatusKey, string | null>>) {
  const row = await getConnectionRow(ownerId);
  if (!row || row.kind !== "pos") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Save your Now Book It key first." });
  const statuses = readCatalog(row.catalog).posStatuses ?? [];
  const current = effectiveStatusMap(row.statusMap, statuses);
  const next = { ...current };
  for (const key of POS_STATUS_KEYS) {
    if (!(key in input)) continue;
    const v = input[key];
    if (v === null || v === undefined) {
      if (key === "confirmed" || key === "cancelled") throw new TRPCError({ code: "BAD_REQUEST", message: `Pick a Now Book It status for ${key} events.` });
      next[key] = null;
      continue;
    }
    if (!statuses.some(s => s.name === v)) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a status from the list. Press \"Test connection\" to refresh it from Now Book It." });
    next[key] = v;
  }
  const saved = await saveConnection(ownerId, { statusMap: next });
  const key = nbiConnectionKey(saved);
  if (key) await enqueueBookings(ownerId, await bookingIdsWithActiveLinks(ownerId, key), "options");
  return saved;
}

/** Tentative and confirmed events to come and where each stands, for
 *  "Send existing events". */
export async function posExistingEvents(ownerId: number) {
  const ctx = await loadPosContext(ownerId, { forcePreview: true });
  if (!("client" in ctx)) return { ready: false as const, message: ctx.message, mode: (await getConnectionRow(ownerId))?.mode ?? "off", events: [] };
  const db = (await getDb())!;
  const rows = await db.select({ id: bookings.id, leadId: bookings.leadId, eventType: bookings.eventType, email: bookings.email }).from(bookings).where(and(
    eq(bookings.ownerId, ownerId), inArray(bookings.status, ["confirmed", "tentative"]), gte(bookings.eventDate, new Date()),
  )).orderBy(asc(bookings.eventDate)).limit(200);
  const events = [];
  for (const r of rows.filter(x => !isImportedBooking(x))) {
    const { data, plan, mine } = await planPosFor(ctx, r.id, { explicitSend: true });
    const sent = mine.filter(l => l.state === "live").length;
    const start = data.booking ? new Date(data.booking.eventDate) : null;
    const dateOnly = !!start && isDateOnly(start);
    const stamp = start && !Number.isNaN(start.getTime()) ? (dateOnly ? `${start.toISOString().slice(0, 10)}T00:00:00` : localStamp(start, ctx.tz)) : null;
    const d = plan.desired;
    events.push({
      bookingId: r.id,
      name: [data.booking?.firstName, data.booking?.lastName].filter(Boolean).join(" ") || "Event",
      eventType: data.booking?.eventType ?? null,
      day: d ? dayLabel(d.date) : stamp ? dayLabel(stamp.slice(0, 10)) : null,
      time: d ? timeLabel(d.startTime) : stamp && !dateOnly ? timeLabel(stamp.slice(11, 16)) : null,
      spaceName: data.booking?.spaceName ?? null,
      kind: plan.kind === "status" ? "send" as const : plan.kind,
      reason: plan.reason,
      message: plan.message,
      areas: d ? d.areas.map(a => ({ sectionName: a.sectionName, partySize: d.partySize, sendFrom: null as string | null })) : [],
      sent,
      canSend: plan.kind === "send" && sent === 0 && !mine.some(l => l.state === "pending"),
    });
  }
  return { ready: true as const, message: null, mode: ctx.row.mode, events };
}

/** The POS part of an event's Now Book It panel. */
export async function posEventPanel(ownerId: number, bookingId: number) {
  const row = await getConnectionRow(ownerId);
  const db = (await getDb())!;
  const [b] = await db.select({ nbiNotes: bookings.nbiNotes, nbiTableIds: bookings.nbiTableIds }).from(bookings)
    .where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId))).limit(1);
  if (!b) throw new TRPCError({ code: "NOT_FOUND", message: "Event not found" });
  const catalog = readCatalog(row?.catalog);
  const ctx = await loadPosContext(ownerId, { forcePreview: true });
  let plan = null;
  if ("client" in ctx) {
    const p = await planPosFor(ctx, bookingId);
    const d = p.plan.desired;
    plan = {
      kind: p.plan.kind === "status" ? "send" as const : p.plan.kind, reason: p.plan.reason, message: p.plan.message,
      warnings: p.plan.warnings, problems: p.plan.problems.map(x => x.message), held: p.plan.freeze && p.mine.some(l => l.state === "live" || l.state === "pending"),
      areas: d ? [{
        linkKey: "event", sectionName: d.areas.map(a => a.sectionName).join(" + "), partySize: d.partySize, day: dayLabel(d.date), time: timeLabel(d.startTime),
        keepClear: false, sendFrom: null as string | null, clearWindow: durationLabel(d.durationMinutes), whatToDo: null as string | null,
      }] : [],
    };
  }
  const links = (await db.select().from(nbiLinks).where(and(eq(nbiLinks.ownerId, ownerId), eq(nbiLinks.bookingId, bookingId))).orderBy(asc(nbiLinks.id)))
    .filter(l => l.linkKey === "event");
  return {
    plan,
    links: links.slice(-6).map(l => {
      const s = posSentOf(l);
      return {
        id: l.id, linkKey: l.linkKey, state: l.state, sectionName: l.sectionName ?? l.sectionId, otherConnection: l.connectionKey !== nbiConnectionKey(row),
        bookingRef: l.nbiReservationId, status: s?.status ?? null, partySize: s?.partySize ?? null,
        time: s ? timeLabel(s.startTime) : null, day: s ? dayLabel(s.date) : null, sendFrom: null,
        areaOpen: null,
        areaNote: s ? `${durationLabel(s.durationMinutes)}${s.tables.length ? ` · ${s.tableNames?.length && s.tableNames.length <= 8 ? `tables ${s.tableNames.join(", ")}` : `${s.tables.length} tables`}` : ""}${l.areaOpen === true && l.areaNote ? ` · ${l.areaNote}` : ""}` : null,
        areaCheckedAt: null, driftNote: l.driftNote, lastError: l.lastError, waitingForAnswer: !!l.pendingRefToken,
        refused: l.state === "live" && !!l.refusedHash,
      };
    }),
    pos: {
      notes: b.nbiNotes ?? "",
      tableIds: Array.isArray(b.nbiTableIds) ? b.nbiTableIds as string[] : null,
      /** Every table Now Book It has shown, by area, to choose from. */
      sections: catalog.sections.map(s => ({ sectionId: s.sectionId, sectionName: s.sectionName, tables: s.tables ?? [] })),
    },
  };
}

/** An event's own Now Book It notes and tables (null = its spaces' tables). */
export async function setEventNbi(ownerId: number, bookingId: number, input: { notes?: string | null; tableIds?: string[] | null }) {
  const db = (await getDb())!;
  const patch: { nbiNotes?: string | null; nbiTableIds?: string[] | null } = {};
  if (input.notes !== undefined) patch.nbiNotes = input.notes?.trim() ? input.notes.trim() : null;
  if (input.tableIds !== undefined) patch.nbiTableIds = input.tableIds && input.tableIds.length ? [...new Set(input.tableIds)] : null;
  if (Object.keys(patch).length === 0) return { ok: true };
  const [r] = await db.update(bookings).set(patch).where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId))).returning({ id: bookings.id });
  if (!r) throw new TRPCError({ code: "NOT_FOUND", message: "Event not found" });
  return { ok: true };
}

