/**
 * Make Now Book It match one event over the POS connection (posPlan.ts says
 * what should be there; nbi_links says what was sent). One booking per event
 * (linkKey "event").
 *
 * - A pending link is written before a create is sent. If the answer is lost,
 *   the next run lists that day's bookings and adopts the one whose notes
 *   carry the "VF#" reference before it ever sends another create.
 * - "Every free table of the area" is worked out from GET /Bookings/tables
 *   when the booking is added, and again only when its day, time, length or
 *   table choice changes (the booking's own tables count as free for it).
 * - A cancelled event's booking gets the cancelled status (the POS API has no
 *   cancel); a finished one, the finished status if one is chosen.
 * - Preview only (and NBI_WRITES_DISABLED=true) only logs "Would …": its
 *   client can't write.
 * - A refused key pauses the connection with one alert.
 */
import { and, asc, eq } from "drizzle-orm";
import { getDb, getVenueSettings } from "../db";
import { bookings, eventSpaces, nbiAreaMappings, nbiLinks, type NbiConnection, type NbiLink } from "../../drizzle/schema";
import { dayLabel, localStamp, makeRefToken, notesWithRef, REF_TOKEN_RE, safeTz, timeLabel } from "./plan";
import {
  asNbiPlan, durationLabel, effectiveStatusMap, hashPosFields, planPos, posTime,
  type PosDesired, type PosPlan, type PosPlanMapping, type PosSentFields, type PosStatusMap,
} from "./posPlan";
import { isNbiError, nbiWritesDisabled, type NbiError } from "./platformClient";
import { isKeyProblem, type PosClient } from "./posClient";
import type { PosBookingRequest } from "./posTypes";
import { describePosFailure, getConnectionRow, nbiConnectionKey, posClientFor, readApiKey, saveConnection, UNREADABLE_KEY_MESSAGE } from "./connection";
import { readCatalog } from "./catalog";
import { eventName, NBI_ALERT_KINDS, raiseNbiAlert, settleBookingAlerts, settleNbiAlert } from "./alerts";
import { writeSyncLines, type SyncLine } from "./syncLog";
import { loadBookingData, SETTINGS_LINK, type NotReady, type ReconcileOptions, type ReconcileResult } from "./reconcile";
import { publicBaseUrl } from "../publicUrl";
import { followNbi } from "./posTwoWay";
import type { PlanSpace } from "./plan";

const ACTIVE = ["pending", "live"];
const LINK_KEY = "event";
/** A lost answer may still be being saved this long after. */
const PENDING_GRACE_MS = 60_000;

/** `sent` on a POS link: what was asked for, plus the tables it took. */
export type PosStoredSent = PosSentFields & { tables: string[]; tableNames?: string[] };

export function posSentOf(link: Pick<NbiLink, "sent">): PosStoredSent | null {
  const s = link.sent as PosStoredSent | null;
  return s && typeof s === "object" && typeof s.date === "string" && typeof s.tableSpec === "string" ? s : null;
}

export type PosContext = {
  ownerId: number;
  row: NbiConnection;
  preview: boolean;
  writesPaused: boolean;
  client: PosClient;
  connectionKey: string;
  tz: string;
  spaces: PlanSpace[];
  mappings: PosPlanMapping[];
  statusMap: PosStatusMap;
  now: Date;
};

export async function loadPosContext(ownerId: number, opts: { forcePreview?: boolean; now?: Date } = {}): Promise<PosContext | NotReady> {
  const row = await getConnectionRow(ownerId);
  if (!row || row.mode === "off") return { outcome: "off", message: "The Now Book It connection is off." };
  const connectionKey = nbiConnectionKey(row);
  if (!connectionKey || !row.apiKeyEnc) return { outcome: "paused", message: "Save your Now Book It key first." };
  if (row.status !== "ok") {
    return { outcome: "paused", message: "The connection to Now Book It isn't working right now, so nothing is worked out or sent. Check it in Settings → Integrations → Now Book It." };
  }
  const { key, unreadable } = await readApiKey(row);
  if (unreadable || !key) {
    await saveConnection(ownerId, { status: "key_unreadable", statusMessage: UNREADABLE_KEY_MESSAGE });
    return { outcome: "paused", message: UNREADABLE_KEY_MESSAGE };
  }
  const writesPaused = nbiWritesDisabled();
  const preview = !!opts.forcePreview || row.mode !== "live" || writesPaused;
  let client: PosClient;
  try {
    client = posClientFor(row, key, { readOnly: preview });
  } catch (e) {
    return { outcome: "paused", message: describePosFailure(e).message };
  }
  const db = (await getDb())!;
  const [vs, spaces, mappings] = await Promise.all([
    getVenueSettings(ownerId),
    db.select({ id: eventSpaces.id, name: eventSpaces.name, maxCapacity: eventSpaces.maxCapacity }).from(eventSpaces).where(eq(eventSpaces.ownerId, ownerId)),
    db.select().from(nbiAreaMappings).where(eq(nbiAreaMappings.ownerId, ownerId)),
  ]);
  const catalog = readCatalog(row.catalog);
  return {
    ownerId, row, preview, writesPaused, client, connectionKey,
    tz: safeTz(vs?.timezone),
    spaces: spaces.map(s => ({ id: s.id, name: s.name, maxCapacity: s.maxCapacity ?? null })),
    mappings: mappings.map(m => ({
      spaceId: m.spaceId, sectionId: m.sectionId, sectionName: m.sectionName,
      tableIds: Array.isArray(m.tableIds) ? m.tableIds : [], tableNames: Array.isArray(m.tableNames) ? m.tableNames : [],
      current: m.connectionKey === connectionKey,
    })),
    statusMap: effectiveStatusMap(row.statusMap, catalog.posStatuses ?? []),
    now: opts.now ?? new Date(),
  };
}

async function extraBookingFields(ownerId: number, bookingId: number) {
  const db = (await getDb())!;
  const [r] = await db.select({ createdAt: bookings.createdAt, nbiNotes: bookings.nbiNotes, nbiTableIds: bookings.nbiTableIds })
    .from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId))).limit(1);
  return r ?? null;
}

export async function planPosFor(ctx: PosContext, bookingId: number, opts: { explicitSend?: boolean } = {}) {
  const data = await loadBookingData(ctx.ownerId, bookingId);
  const extra = data.booking ? await extraBookingFields(ctx.ownerId, bookingId) : null;
  const mine = data.links.filter(l => l.connectionKey === ctx.connectionKey);
  const plan = planPos({
    bookingId,
    booking: data.booking ? {
      ...data.booking,
      createdAt: extra?.createdAt ?? null,
      nbiNotes: extra?.nbiNotes ?? null,
      nbiTableIds: Array.isArray(extra?.nbiTableIds) ? extra!.nbiTableIds as string[] : null,
    } : null,
    tz: ctx.tz,
    now: ctx.now,
    spaces: ctx.spaces,
    mappings: ctx.mappings,
    phone: data.phone,
    runsheetEndTime: data.runsheetEndTime,
    statusMap: ctx.statusMap,
    hasLinks: mine.length > 0,
    hasActiveLinks: mine.some(l => ACTIVE.includes(l.state)),
    liveSince: ctx.row.mode === "live" ? ctx.row.liveSince ?? null : null,
    explicitSend: !!opts.explicitSend,
    appUrl: publicBaseUrl(),
  });
  return { data, plan, mine };
}

// ─── Running ─────────────────────────────────────────────────────────────────

class RetryLater extends Error {
  constructor(readonly at: Date, readonly why: string) { super(why); }
}
class AuthStop extends Error {
  constructor(readonly err: NbiError) { super(err.message); }
}

type Run = {
  ctx: PosContext;
  plan: PosPlan;
  opts: ReconcileOptions;
  lines: SyncLine[];
  link: NbiLink | null;
  who: string;
};

function failureKind(e: unknown): "auth" | "not_sent" | "maybe_sent" | "refused" {
  if (!isNbiError(e)) return "maybe_sent";
  if (isKeyProblem(e)) return "auth";
  switch (e.kind) {
    case "config": case "rate_limited": return "not_sent";
    case "timeout": case "unreachable": case "server": return "maybe_sent";
    default: return "refused";
  }
}

function rethrow(e: unknown, run: Run): never {
  const k = failureKind(e);
  if (k === "auth") throw new AuthStop(e as NbiError);
  const secs = isNbiError(e) && e.retryAfterSeconds ? e.retryAfterSeconds : 60;
  throw new RetryLater(new Date(run.ctx.now.getTime() + Math.max(60, secs) * 1000), (e as Error)?.message ?? "Now Book It didn't answer.");
}

async function setLink(run: Run, id: number, patch: Partial<NbiLink>): Promise<NbiLink> {
  const db = (await getDb())!;
  const [row] = await db.update(nbiLinks).set({ ...patch, updatedAt: new Date() }).where(eq(nbiLinks.id, id)).returning();
  run.link = row;
  return row;
}

function where(d: PosDesired): string {
  return `${dayLabel(d.date)} ${timeLabel(d.startTime)} · ${d.areas.map(a => a.sectionName).join(" + ")}`;
}

function tablesWords(names: string[] | undefined, count: number): string {
  if (!count) return "Now Book It chose the tables";
  if (names && names.length && names.length <= 6) return `tables ${names.join(", ")}`;
  return `${count} tables`;
}

/** The table ids to ask for: the event's own choice, the tables chosen per
 *  area, and every free table of the areas where none are chosen. `keep`:
 *  the booking's own tables, which count as free for it. When the event's
 *  areas changed (`sameAreas` false), only those of the whole areas it still
 *  takes are kept: an area it left is let go. */
type Resolved = { ids: string[]; names: string[]; missing: NotHeld[] };
/** Tables of a whole area that another booking already has during the
 *  function, so the area isn't all the function's. */
type NotHeld = { sectionName: string; names: string[] };

async function resolveTables(run: Run, d: PosDesired, keep: string[], sameAreas = true): Promise<Resolved> {
  if (d.eventTableIds) return { ids: d.eventTableIds, names: [], missing: [] };
  const missing: NotHeld[] = [];
  const ids = new Map<string, string>();
  for (const a of d.areas) a.tableIds.forEach((id, i) => ids.set(id, a.tableNames[i] ?? id));
  const whole = d.areas.filter(a => a.tableIds.length === 0);
  if (whole.length) {
    const free = await run.ctx.client.getTables({ at: d.startUtc, durationMinutes: d.durationMinutes });
    const known = new Map<string, string>();
    for (const sec of free) for (const t of sec.tables ?? []) if (t?._id) known.set(t._id, t.name ?? t._id);
    for (const a of whole) {
      const sec = free.find(s => s.sectionId === a.sectionId);
      for (const t of sec?.tables ?? []) if (t?._id && !t.walkinOnly) ids.set(t._id, t.name ?? t._id);
    }
    // Its own tables in those areas (Now Book It lists them as taken).
    const sectionOf = new Map<string, string>();
    for (const s of readCatalog(run.ctx.row.catalog).sections) for (const t of s.tables ?? []) sectionOf.set(t.id, s.sectionId);
    for (const sec of free) for (const t of sec.tables ?? []) if (t?._id && sec.sectionId) sectionOf.set(t._id, sec.sectionId);
    const wholeIds = new Set(whole.map(a => a.sectionId));
    const prev = posSentOf(run.link ?? { sent: null });
    keep.forEach((id, i) => {
      if (ids.has(id)) return;
      const section = sectionOf.get(id);
      if (!sameAreas && !(section && wholeIds.has(section))) return;
      ids.set(id, prev?.tableNames?.[i] ?? known.get(id) ?? id);
    });
    // Any other table of those areas (as last read from Now Book It) is
    // booked by someone else then: say so, so the owner can move it.
    const catalog = readCatalog(run.ctx.row.catalog);
    for (const a of whole) {
      const sec = free.find(s => s.sectionId === a.sectionId);
      const freeHere = new Set((sec?.tables ?? []).map(t => t?._id).filter(Boolean));
      const taken = (catalog.sections.find(s => s.sectionId === a.sectionId)?.tables ?? [])
        .filter(t => !t.walkinOnly && !freeHere.has(t.id) && !ids.has(t.id));
      if (taken.length) missing.push({ sectionName: a.sectionName, names: taken.map(t => t.name) });
    }
  }
  return { ids: [...ids.keys()], names: [...ids.values()], missing };
}

function notHeldWords(missing: NotHeld[]): string {
  return missing.map(m => `${m.sectionName}: ${m.names.length <= 6 ? m.names.join(", ") : `${m.names.length} tables`}`).join("; ");
}

/** After the booking's tables were worked out: whether its whole areas are
 *  all the function's. Not: a note on the link, a line and one alert per
 *  event and day (kept up to date). All of them again: the alert is read. */
async function noteHeld(run: Run, d: PosDesired, link: NbiLink, missing: NotHeld[]): Promise<void> {
  if (missing.length) {
    const words = notHeldWords(missing);
    const areas = missing.map(m => m.sectionName).join(" and ");
    await setLink(run, link.id, { areaOpen: true, areaCheckedAt: new Date(), areaNote: `Not held, already booked: ${words}`.slice(0, 300) });
    run.lines.push({ action: "check", outcome: "info", linkId: link.id, summary: `${where(d)} · not all of it is held: another booking already has ${words}` });
    if (!run.ctx.preview) {
      await raiseNbiAlert(run.ctx.ownerId, {
        kind: NBI_ALERT_KINDS.areaOpen,
        title: `${areas} isn't all held for ${run.who} (${dayLabel(d.date)})`,
        body: `Now Book It already has another booking on ${words} during the function, so VenueFlow couldn't put the function on ${missing.reduce((n, m) => n + m.names.length, 0) === 1 ? "that table" : "those tables"}. Every other table is held.\n\nWhat to do: in Now Book It, move that booking to another table (or check it's meant to be there). Then open the event in VenueFlow and press "Send now": VenueFlow adds the tables that are free.`,
        bookingId: run.plan.bookingId,
        dedupe: [run.plan.bookingId, "pos_not_held", d.date],
      }, { refresh: true });
    }
  } else if (link.areaOpen) {
    await setLink(run, link.id, { areaOpen: false, areaCheckedAt: new Date(), areaNote: null });
    if (!run.ctx.preview) await settleNbiAlert(run.ctx.ownerId, NBI_ALERT_KINDS.areaOpen, run.plan.bookingId, "pos_not_held", d.date);
  }
}

function bookingBody(d: PosDesired, ref: string, tables: string[]): PosBookingRequest {
  const f = d.fields;
  const customer = {
    ...(f.firstName ? { firstName: f.firstName } : {}),
    ...(f.lastName ? { lastName: f.lastName } : {}),
    ...(f.email ? { email: f.email } : {}),
    ...(f.phone ? { phone: f.phone } : {}),
  };
  return {
    time: posTime(d.startLocal),
    numOfPeople: d.partySize,
    sectionId: d.sectionId,
    customer,
    notes: notesWithRef(f.notesBody, ref),
    ...(tables.length ? { tables } : {}),
    ...(f.link ? { links: [{ linkName: "VenueFlow", linkURL: f.link }] } : {}),
    status: d.status,
    duration: d.durationMinutes,
  };
}

async function alertRefused(run: Run, d: PosDesired | null, e: NbiError, doing: string) {
  if (run.ctx.preview) return;
  const day = d ? ` (${dayLabel(d.date)})` : "";
  await raiseNbiAlert(run.ctx.ownerId, {
    kind: NBI_ALERT_KINDS.conflict,
    title: `Now Book It couldn't ${doing} ${run.who}${day}`,
    body: `${e.message}\n\nVenueFlow won't try this again until the event changes. To try again now, open the event and press "Send now".`,
    bookingId: run.plan.desired ? run.plan.bookingId : null,
    dedupe: [run.plan.bookingId, d?.hash ?? run.plan.statusName, doing],
  });
}

async function pauseForAuth(ctx: PosContext, e: NbiError) {
  const f = describePosFailure(e);
  await saveConnection(ctx.ownerId, { status: "auth_failed", statusMessage: f.message, lastTestedAt: new Date() });
  await raiseNbiAlert(ctx.ownerId, {
    kind: NBI_ALERT_KINDS.auth,
    title: "Now Book It refused VenueFlow's key, so nothing is being sent",
    body: `${f.message}\n\nWhat to do: in Settings → Integrations → Now Book It, paste a new key and press "Test connection". VenueFlow catches up once the key works.`,
    link: SETTINGS_LINK,
    dedupe: [ctx.connectionKey, ctx.row.apiKeySetAt ? new Date(ctx.row.apiKeySetAt).getTime() : "none"],
  });
}

/** A create whose answer was lost: find it on its day by our reference. */
async function resolvePending(run: Run, link: NbiLink): Promise<NbiLink | null> {
  if (!link.pendingRefToken) return link;
  const since = link.updatedAt ? run.ctx.now.getTime() - new Date(link.updatedAt).getTime() : Infinity;
  const day = link.pendingRefDate;
  let found: { bookingId?: string | null } | undefined;
  if (day) {
    const startUtc = new Date(`${day}T00:00:00.000Z`).getTime() - 86_400_000;
    let list;
    try {
      list = await run.ctx.client.listBookings({ startUtc: new Date(startUtc).toISOString(), endUtc: new Date(startUtc + 3 * 86_400_000).toISOString() });
    } catch (e) {
      rethrow(e, run);
    }
    found = list.find(b => typeof b.notes === "string" && b.notes.includes(link.pendingRefToken!) && b.bookingId);
  }
  if (found?.bookingId) {
    const sent = link.pendingSent as PosStoredSent | null;
    const row = await setLink(run, link.id, {
      nbiReservationId: found.bookingId, state: "live", pendingRefToken: null, pendingRefDate: null, pendingSent: null,
      sent, sentHash: sent ? hashPosFields(sent) : null, attempts: 0, lastError: null, lastErrorKind: null,
    });
    run.lines.push({ action: "adopt", outcome: "ok", linkId: row.id, summary: `Found the booking Now Book It added earlier (its answer was lost)` });
    return row;
  }
  if (since < PENDING_GRACE_MS) throw new RetryLater(new Date(run.ctx.now.getTime() + PENDING_GRACE_MS), "Waiting to see whether Now Book It added the booking.");
  // Not there: it was never added. Forget the attempt and send it again.
  if (!link.nbiReservationId) {
    const db = (await getDb())!;
    await db.delete(nbiLinks).where(eq(nbiLinks.id, link.id));
    run.link = null;
    return null;
  }
  return setLink(run, link.id, { pendingRefToken: null, pendingRefDate: null, pendingSent: null });
}

async function create(run: Run, d: PosDesired): Promise<void> {
  const { ctx } = run;
  const ref = makeRefToken(run.plan.bookingId);
  let tables: Resolved;
  try {
    tables = await resolveTables(run, d, []);
  } catch (e) {
    rethrow(e, run);
  }
  const attempt: PosStoredSent = { ...d.fields, tables: tables.ids, tableNames: tables.names };
  const db = (await getDb())!;
  let link: NbiLink;
  if (run.link) {
    link = await setLink(run, run.link.id, { refToken: ref, pendingRefToken: ref, pendingRefDate: d.date, pendingSent: attempt, state: "pending", sectionId: d.sectionId, sectionName: d.sectionName, spaceIds: d.spaceIds, spaceNames: d.spaceNames });
  } else {
    const [row] = await db.insert(nbiLinks).values({
      ownerId: ctx.ownerId, bookingId: run.plan.bookingId, linkKey: LINK_KEY, connectionKey: ctx.connectionKey,
      sectionId: d.sectionId, sectionName: d.sectionName, refToken: ref, spaceIds: d.spaceIds, spaceNames: d.spaceNames,
      pendingRefToken: ref, pendingRefDate: d.date, pendingSent: attempt, state: "pending",
    }).onConflictDoNothing().returning();
    if (!row) throw new RetryLater(new Date(ctx.now.getTime() + 60_000), "Another update is sending this booking.");
    run.link = row;
    link = row;
  }
  let res;
  try {
    res = await ctx.client.createBooking(bookingBody(d, ref, tables.ids));
  } catch (e) {
    const k = failureKind(e);
    if (k === "auth" || k === "not_sent") {
      await setLink(run, link.id, { pendingRefToken: null, pendingRefDate: null, pendingSent: null });
      rethrow(e, run);
    }
    if (k === "maybe_sent") {
      await setLink(run, link.id, { attempts: link.attempts + 1, lastError: (e as Error).message?.slice(0, 500) ?? null, lastErrorKind: isNbiError(e) ? e.kind : "error" });
      run.lines.push({ action: "error", outcome: "failed", linkId: link.id, summary: `${where(d)} · no answer from Now Book It; VenueFlow will check whether it was added before trying again` });
      rethrow(e, run);
    }
    const err = e as NbiError;
    await setLink(run, link.id, {
      state: "failed", pendingRefToken: null, pendingRefDate: null, pendingSent: null, refusedHash: d.hash,
      lastError: err.message.slice(0, 500), lastErrorKind: err.kind, requestId: err.requestId,
    });
    run.lines.push({ action: "refused", outcome: "failed", linkId: link.id, httpStatus: err.status, requestId: err.requestId, summary: `${where(d)} · ${err.message}` });
    await alertRefused(run, d, err, "add");
    return;
  }
  if (!res.bookingId) {
    // A success without an id: found by its reference on the next run.
    run.lines.push({ action: "error", outcome: "failed", linkId: link.id, summary: `${where(d)} · Now Book It said yes but sent no booking number; VenueFlow will look for it` });
    throw new RetryLater(new Date(ctx.now.getTime() + PENDING_GRACE_MS), "Now Book It sent no booking number.");
  }
  const names = Array.isArray(res.tableNames) && res.tableNames.length ? res.tableNames : tables.names;
  const sent: PosStoredSent = { ...attempt, tableNames: names };
  const made = await setLink(run, link.id, {
    nbiReservationId: res.bookingId, state: "live", pendingRefToken: null, pendingRefDate: null, pendingSent: null,
    sent, sentHash: d.hash, refusedHash: null, attempts: 0, lastError: null, lastErrorKind: null, requestId: null,
  });
  run.lines.push({ action: "create", outcome: "ok", linkId: link.id, summary: `${where(d)} · added ${d.partySize} guests for ${durationLabel(d.durationMinutes)} on ${tablesWords(names, tables.ids.length)}, ${d.status}` });
  await noteHeld(run, d, made, tables.missing);
}

function changeWords(before: PosStoredSent, d: PosDesired): string {
  const f = d.fields;
  const out: string[] = [];
  if (before.date !== f.date) out.push(`day → ${dayLabel(f.date)}`);
  if (before.startTime !== f.startTime) out.push(`time → ${timeLabel(f.startTime)}`);
  if (before.durationMinutes !== f.durationMinutes) out.push(`length → ${durationLabel(f.durationMinutes)}`);
  if (before.partySize !== f.partySize) out.push(`guests ${before.partySize} → ${f.partySize}`);
  if (before.tableSpec !== f.tableSpec) out.push("tables");
  if (before.status !== f.status) out.push(`status → ${f.status}`);
  if (before.firstName !== f.firstName || before.lastName !== f.lastName || before.email !== f.email || before.phone !== f.phone) out.push("client details");
  if (before.notesBody !== f.notesBody) out.push("notes");
  return out.length ? out.join(", ") : "details";
}

async function update(run: Run, link: NbiLink, d: PosDesired): Promise<void> {
  const before = posSentOf(link);
  // "Send now" on a booking changed or cancelled in Now Book It puts
  // VenueFlow's version back, although nothing changed in VenueFlow.
  const putBack = !!run.opts.retryRefused && !!link.driftNote;
  // "Send now" on a booking whose areas weren't all held: the tables that are
  // free now are added.
  const refill = !!run.opts.retryRefused && link.areaOpen === true;
  if (link.sentHash === d.hash && !putBack && !refill) return;
  if (link.refusedHash === d.hash && !run.opts.retryRefused) return;
  const timeChanged = !before || before.date !== d.fields.date || before.startTime !== d.fields.startTime || before.durationMinutes !== d.fields.durationMinutes;
  let tables: Resolved | null;
  if (before && !timeChanged && before.tableSpec === d.fields.tableSpec && !refill) {
    tables = null;
  } else {
    try {
      // Its own tables still count as free when the new time overlaps the old.
      const keep = before && before.date === d.fields.date ? before.tables : [];
      tables = await resolveTables(run, d, keep, !!before && before.tableSpec === d.fields.tableSpec);
    } catch (e) {
      rethrow(e, run);
    }
  }
  const ids = tables ? tables.ids : before!.tables;
  const names = tables ? tables.names : before!.tableNames ?? [];
  const ref = link.refToken;
  try {
    await run.ctx.client.updateBooking({ ...bookingBody(d, ref, ids), bookingId: link.nbiReservationId! });
  } catch (e) {
    const k = failureKind(e);
    if (k !== "refused") rethrow(e, run);
    const err = e as NbiError;
    await setLink(run, link.id, { refusedHash: d.hash, lastError: err.message.slice(0, 500), lastErrorKind: err.kind, requestId: err.requestId });
    run.lines.push({ action: "refused", outcome: "failed", linkId: link.id, httpStatus: err.status, requestId: err.requestId, summary: `${where(d)} · ${err.message}` });
    await alertRefused(run, d, err, "change");
    return;
  }
  const sent: PosStoredSent = { ...d.fields, tables: ids, tableNames: names };
  const saved = await setLink(run, link.id, {
    sent, sentHash: d.hash, refusedHash: null, lastError: null, lastErrorKind: null, requestId: null, attempts: 0, driftNote: null,
    sectionId: d.sectionId, sectionName: d.sectionName, spaceIds: d.spaceIds, spaceNames: d.spaceNames,
  });
  const same = link.sentHash === d.hash;
  run.lines.push({
    action: before && before.date !== d.fields.date ? "move" : "update", outcome: "ok", linkId: link.id,
    summary: putBack && same ? `${where(d)} · put back as VenueFlow has it, ${d.status}`
      : refill && same ? `${where(d)} · tables checked again: on ${tablesWords(names, ids.length)}`
      : `${where(d)} · changed: ${before ? changeWords(before, d) : "details"}`,
  });
  if (tables) await noteHeld(run, d, saved, tables.missing);
}

async function setStatus(run: Run, link: NbiLink, status: string, cancel: boolean): Promise<void> {
  const before = posSentOf(link);
  if (!cancel && before?.status === status) return;
  try {
    await run.ctx.client.updateStatus(link.nbiReservationId!, status);
  } catch (e) {
    const k = failureKind(e);
    if (k !== "refused") rethrow(e, run);
    const err = e as NbiError;
    await setLink(run, link.id, { lastError: err.message.slice(0, 500), lastErrorKind: err.kind, requestId: err.requestId });
    run.lines.push({ action: "refused", outcome: "failed", linkId: link.id, httpStatus: err.status, requestId: err.requestId, summary: `Couldn't mark it ${status}: ${err.message}` });
    if (cancel && !run.ctx.preview) {
      await raiseNbiAlert(run.ctx.ownerId, {
        kind: NBI_ALERT_KINDS.cancelByHand,
        title: `Cancel ${run.who}'s booking in Now Book It yourself`,
        body: `${err.message}\n\nThe function is ${run.plan.reason === "deleted" ? "deleted" : "cancelled"} in VenueFlow. So its tables aren't held, cancel the booking in Now Book It.`,
        bookingId: run.plan.reason === "deleted" ? null : run.plan.bookingId,
        dedupe: [run.plan.bookingId, link.nbiReservationId, "pos_cancel"],
      });
    }
    return;
  }
  const sent = before ? { ...before, status } : null;
  await setLink(run, link.id, { ...(cancel ? { state: "cancelled" } : {}), sent, ...(sent ? { sentHash: hashPosFields(sent) } : {}), lastError: null, lastErrorKind: null });
  run.lines.push({ action: cancel ? "cancel" : "update", outcome: "ok", linkId: link.id, summary: `Marked ${status} in Now Book It` });
}

async function liveRun(run: Run) {
  const { plan } = run;
  let link = run.link;
  if (link && link.state === "pending" && link.pendingRefToken) link = await resolvePending(run, link);
  if (plan.kind === "send" && plan.desired) {
    if (plan.freeze && link) {
      // A space can't be worked out: nothing is changed until it is fixed.
      await raiseProblems(run);
      return;
    }
    if (!link || !link.nbiReservationId) {
      if (link?.state === "failed" && link.refusedHash === plan.desired.hash && !run.opts.retryRefused) return;
      if (link?.state === "failed") {
        const db = (await getDb())!;
        await db.delete(nbiLinks).where(eq(nbiLinks.id, link.id));
        run.link = null;
      }
      await create(run, plan.desired);
    } else {
      await update(run, link, plan.desired);
    }
  } else if ((plan.kind === "cancel" || plan.kind === "status") && link?.nbiReservationId && plan.statusName) {
    await setStatus(run, link, plan.statusName, plan.kind === "cancel");
  } else if (plan.kind === "cancel" && link && !link.nbiReservationId) {
    await setLink(run, link.id, { state: "cancelled", pendingRefToken: null, pendingSent: null });
  }
  await raiseProblems(run);
  await settleAfter(run);
}

function previewRun(run: Run) {
  const { plan } = run;
  const link = run.link;
  const d = plan.desired;
  if (plan.kind === "send" && d) {
    if (!link || !link.nbiReservationId) {
      const tables = d.eventTableIds ? `the ${d.eventTableIds.length} tables chosen on the event` : d.areas.map(a => a.tableIds.length ? `${a.sectionName}: ${a.tableNames.join(", ")}` : `every free table of ${a.sectionName}`).join("; ");
      run.lines.push({ action: "create", outcome: "would", summary: `${where(d)} · would add ${d.partySize} guests for ${durationLabel(d.durationMinutes)} on ${tables}, ${d.status}` });
    } else if (link.sentHash !== d.hash) {
      const before = posSentOf(link);
      run.lines.push({ action: "update", outcome: "would", linkId: link.id, summary: `${where(d)} · would change: ${before ? changeWords(before, d) : "details"}` });
    }
  } else if ((plan.kind === "cancel" || plan.kind === "status") && link?.nbiReservationId && plan.statusName) {
    if (plan.kind === "status" && posSentOf(link)?.status === plan.statusName) return;
    run.lines.push({ action: plan.kind === "cancel" ? "cancel" : "update", outcome: "would", linkId: link.id, summary: `Would mark it ${plan.statusName} in Now Book It` });
  }
}

async function raiseProblems(run: Run) {
  const { plan } = run;
  if (run.ctx.preview || plan.problems.length === 0) return;
  const { dedupeKey } = await raiseNbiAlert(run.ctx.ownerId, {
    kind: NBI_ALERT_KINDS.needsMapping,
    title: `${run.who}${plan.desired ? ` (${dayLabel(plan.desired.date)})` : ""} needs a fix before Now Book It can be kept up to date`,
    body: `${plan.problems.map(p => p.message).join("\n\n")}\n\nVenueFlow hasn't cancelled or changed anything in Now Book It because of this.`,
    bookingId: plan.bookingId,
    dedupe: [plan.bookingId, ...plan.problems.map(p => p.message)],
  }, { refresh: true });
  await settleBookingAlerts(run.ctx.ownerId, plan.bookingId, [NBI_ALERT_KINDS.needsMapping], dedupeKey);
}

async function settleAfter(run: Run) {
  const { plan } = run;
  if (run.ctx.preview || plan.reason === "deleted") return;
  const kinds: (typeof NBI_ALERT_KINDS)[keyof typeof NBI_ALERT_KINDS][] = [];
  if (plan.kind === "send" && plan.desired && run.link?.state === "live" && run.link.sentHash === plan.desired.hash) kinds.push(NBI_ALERT_KINDS.conflict);
  if (plan.problems.length === 0) kinds.push(NBI_ALERT_KINDS.needsMapping);
  if (kinds.length) await settleBookingAlerts(run.ctx.ownerId, plan.bookingId, kinds);
}

/** "Send now" on an event made before sending for real was turned on, when
 *  Now Book It failed (or writes are paused) before anything of it was
 *  recorded: a waiting link keeps the owner's choice, so the queue sends it
 *  (reconcile.ts keepForLater does the same for the platform connection). */
async function keepForLater(run: Run): Promise<void> {
  const d = run.plan.desired;
  if (run.plan.kind !== "send" || !d || run.link) return;
  const db = (await getDb())!;
  const [row] = await db.insert(nbiLinks).values({
    ownerId: run.ctx.ownerId, bookingId: run.plan.bookingId, linkKey: LINK_KEY, connectionKey: run.ctx.connectionKey,
    sectionId: d.sectionId, sectionName: d.sectionName, refToken: makeRefToken(run.plan.bookingId), spaceIds: d.spaceIds, spaceNames: d.spaceNames,
    state: "pending",
  }).onConflictDoNothing().returning();
  if (row) run.link = row;
}

/** reconcile.ts reconcileBooking for an owner on the POS connection. */
export async function reconcilePosBooking(ownerId: number, bookingId: number, opts: ReconcileOptions = {}): Promise<ReconcileResult> {
  const ctx = await loadPosContext(ownerId, opts);
  if (!("client" in ctx)) return { outcome: ctx.outcome, message: ctx.message, lines: [], plan: null, preview: true };
  // Two-way: a booking moved in Now Book It moves the event first, so the
  // plan below is worked out from the event as it now is.
  const pulled: SyncLine[] = [];
  let pullFailed = false;
  let adopted: { linkId: number; inSync: boolean } | null = null;
  if (opts.pullFromNbi && ctx.row.mode === "live" && !opts.forcePreview) {
    try {
      // Was the booking as VenueFlow wants it (apart from what Now Book It
      // changed)? Then what VenueFlow works out from the moved event (its
      // notes say the new time and guests) counts as sent too.
      const pre = await planPosFor(ctx, bookingId, { explicitSend: opts.explicitSend });
      const preLink = eventLinkOf(pre.mine);
      const inSync = !!preLink && pre.plan.kind === "send" && !!pre.plan.desired && preLink.sentHash === pre.plan.desired.hash;
      const linkId = await followNbi({ ownerId, bookingId, client: ctx.client, connectionKey: ctx.connectionKey, tz: ctx.tz, statusMap: ctx.statusMap, lines: pulled });
      if (linkId) adopted = { linkId, inSync };
    } catch (e) {
      if (isNbiError(e) && isKeyProblem(e)) {
        await pauseForAuth(ctx, e);
        return { outcome: "paused", message: describePosFailure(e).message, lines: [], plan: null, preview: ctx.preview, pullFailed: true };
      }
      pullFailed = true;
      console.warn(`[nbi] couldn't read event ${bookingId}'s booking back from Now Book It (the 10-minute check tries again): ${(e as Error)?.message ?? e}`);
    }
  }
  const { data, plan, mine } = await planPosFor(ctx, bookingId, { explicitSend: opts.explicitSend });
  if (adopted?.inSync && plan.kind === "send" && plan.desired) {
    const i = mine.findIndex(l => l.id === adopted!.linkId);
    const s = i >= 0 ? posSentOf(mine[i]) : null;
    const f = plan.desired.fields;
    // Only when VenueFlow now asks for what Now Book It has (day, time,
    // length, guests, areas): then nothing is sent back.
    if (s && s.date === f.date && s.startTime === f.startTime && s.durationMinutes === f.durationMinutes && s.partySize === f.partySize && s.tableSpec === f.tableSpec) {
      const next: PosStoredSent = { ...f, tables: s.tables, tableNames: s.tableNames };
      const db = (await getDb())!;
      const [row] = await db.update(nbiLinks).set({ sent: next, sentHash: plan.desired.hash, updatedAt: new Date() }).where(eq(nbiLinks.id, mine[i].id)).returning();
      if (row) mine[i] = row;
    }
  }
  const link = eventLinkOf(mine);
  const run: Run = { ctx, plan, opts, lines: pulled, link, who: data.booking ? eventName(data.booking.firstName) : "A deleted function" };
  const writesPaused = ctx.writesPaused && ctx.row.mode === "live" && !opts.forcePreview;
  const nbiPlan = asNbiPlan(plan);
  const whereNow = (() => {
    const s = link ? posSentOf(link) : null;
    return s && link?.state === "live" ? `${dayLabel(s.date)} at ${timeLabel(s.startTime)}` : null;
  })();
  let result: ReconcileResult = { outcome: "done", lines: run.lines, plan: nbiPlan, preview: ctx.preview, writesPaused, who: run.who, where: whereNow, ...(pullFailed ? { pullFailed } : {}) };
  try {
    if (ctx.preview) previewRun(run); else await liveRun(run);
    if (writesPaused && opts.explicitSend) await keepForLater(run);
    if (plan.freeze && plan.kind === "send" && run.link) result = { ...result, held: true, message: plan.problems[0]?.message ?? plan.message };
  } catch (e) {
    if (e instanceof AuthStop) {
      await pauseForAuth(ctx, e.err);
      run.lines.push({ action: "error", outcome: "failed", summary: "Now Book It refused the key, so sending is paused until a new key is tested", httpStatus: e.err.status, requestId: e.err.requestId });
      result = { outcome: "paused", message: describePosFailure(e.err).message, lines: run.lines, plan: nbiPlan, preview: ctx.preview, who: run.who, where: whereNow };
    } else if (e instanceof RetryLater) {
      if (opts.explicitSend && !ctx.preview) await keepForLater(run);
      result = { outcome: "retry", retryAt: e.at, message: e.why, lines: run.lines, plan: nbiPlan, preview: ctx.preview, who: run.who, where: whereNow, ...(pullFailed ? { pullFailed } : {}) };
    } else {
      throw e;
    }
  } finally {
    try {
      await writeSyncLines(ownerId, bookingId, run.lines, { preview: ctx.preview });
    } catch (err) {
      console.error(`[nbi] couldn't write the sync log for owner ${ownerId} (non-fatal):`, err);
    }
  }
  return result;
}

/** The event's booking link over this connection (the newest). */
function eventLinkOf(mine: NbiLink[]): NbiLink | null {
  return mine.filter(l => l.linkKey === LINK_KEY && (ACTIVE.includes(l.state) || l.state === "failed")).sort((a, b) => b.id - a.id)[0] ?? null;
}

/** Events with a booking (or one being sent) over this connection. */
export async function posLinkRows(ownerId: number, bookingId: number): Promise<NbiLink[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(nbiLinks).where(and(eq(nbiLinks.ownerId, ownerId), eq(nbiLinks.bookingId, bookingId))).orderBy(asc(nbiLinks.id));
}

/** The reference inside a booking's notes ("VF#12-abcd"), if any. */
export function refIn(notes: string | null | undefined): string | null {
  return (notes ?? "").match(REF_TOKEN_RE)?.[0] ?? null;
}

export { localStamp };
