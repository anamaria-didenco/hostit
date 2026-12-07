/**
 * Settings → Integrations → Now Book It (new connection): the venue's
 * platform API key, the connection check, the venue's areas, which area each
 * VenueFlow space goes to, the Off / Preview only / Send for real switch,
 * the sync log and "Send existing events"; and each event's Now Book It
 * panel (what is or would be there, Check with Now Book It, Send now, Send again).
 *
 * Owner only, for reads as well as changes: the key acts on the venue's real
 * diary. Staff logins are also refused by the "nbi." read prefix (trpc.ts).
 * The key is never sent back to the browser — only its last 4 characters.
 *
 * Rules for what plans and sends events (server/nbi/reconcile.ts):
 * - Do nothing unless status is "ok". Saving a new key or changing the venue
 *   sets "untested", and a failed test sets a failure status, while the
 *   chosen mode (Preview only) is kept so the owner doesn't have to turn it
 *   on again; the card warns that nothing can be worked out meanwhile.
 * - Use only area choices whose connectionKey equals nbiConnectionKey(row).
 *   Others were chosen for a different venue or system and wait for the
 *   owner to check them.
 * - Don't use a confirmed status the view flags in confirmedStatusProblem.
 * - Set-up and pack-down minutes only widen the keep-clear check; Now Book
 *   It has no block-out and no settable booking length.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { protectedProcedure, router, isAccountManager } from "../_core/trpc";
import { getDb, getEventSpaces, getVenueSettings } from "../db";
import { bookings, eventSpaces, nbiAreaMappings, nbiConnections, nbiQueue, nbiSyncLog, venueNotifications, type NbiConnection } from "../../drizzle/schema";
import { isImportedBooking } from "@shared/conversion";
import { isHeld, loadBookingData, loadContext, linksFor, bookingIdsForAreaChange, bookingIdsWithActiveLinks, planFor, type StoredSent } from "./reconcile";
import { reconcileLocked } from "./jobs";
import { clearQueue, enqueueBookings } from "./queue";
import { bookingSyncLog, recentSyncLog } from "./syncLog";
import { dayLabel, localStamp, MAX_HOLD_TABLES, MAX_JOIN_SEATS, rangeLabel, readAreaHolds, timeLabel, type AreaHold } from "./plan";
import { isDateOnly } from "@shared/eventDate";
import { areaOpenWhatToDo } from "./blockoutCheck";
import { spaceList } from "../availability";
import { gte, asc } from "drizzle-orm";
import { currentKeyId, open, SecretBoxConfigError } from "./secretBox";
import { NBI_VENUE_ID_RE, probeWebhooks, WRITES_PAUSED_MESSAGE } from "./platformClient";
import {
  catalogStatuses, catalogTags, defaultConfirmedStatusId, readCatalog, scanCatalog, scanStart, venueToday, type CatalogStatus, type NbiCatalog,
} from "./catalog";
import {
  apiKeyContext, canReachNbi, clientFor, connectionKind, describeFailure, describeWebhooks, getConnectionRow, nbiConnectionKey, nbiReachProblem, parseBufferMinutes,
  parseConnectionKey, posReachProblem, readApiKey, saveConnection, saveConnectionIfUnchanged, sealApiKey, UNREADABLE_KEY_MESSAGE, usingLocalPosServer, usingLocalTestServer,
  type NbiMode, type NbiStatus,
} from "./connection";
import { effectiveStatusMap, POS_STATUS_KEYS } from "./posPlan";
import { posEventPanel, posExistingEvents, posRefreshAreas, posTestConnection, savePosMappings, setEventNbi, setPosStatusMap } from "./posRouter";
import { ensurePosWebhook, HOOK_OFF_MESSAGE, HOOK_ON_MESSAGE } from "./posTwoWay";

export const NBI_OWNER_ONLY = "Only the venue owner can set up the Now Book It connection.";
export const LIVE_NEEDS_CONFIRM = "Confirm that VenueFlow may add, move and cancel bookings in your Now Book It diary.";
export const LIVE_NEEDS_AREAS = "Choose a Now Book It area for at least one space first.";
export const NOT_LIVE = "Turn on \"Send for real\" in Settings → Integrations → Now Book It first.";
export const WRITES_PAUSED_LATER = `${WRITES_PAUSED_MESSAGE} Nothing was sent yet: VenueFlow sends it once sending is allowed again.`;
/** Events at a time for "Send existing events" (each takes a few requests). */
export const BATCH_MAX = 25;
export const CHANGED_WHILE_CHECKING = "The venue or key changed while VenueFlow was asking Now Book It, so nothing was saved. Try again.";
export const AREAS_VENUE_CHANGED = "The Now Book It venue or system changed, so these areas weren't saved. Check them again.";

const ownerProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (!isAccountManager(ctx)) throw new TRPCError({ code: "FORBIDDEN", message: NBI_OWNER_ONLY });
  return next();
});

// An id as Now Book It writes them ("section_main", "6247"): printable, no spaces.
const nbiId = (what: string) => z.string().trim().min(1, `${what} is required.`).max(150, `${what} is too long.`)
  .regex(/^[\x21-\x7e]+$/, `use the ${what.toLowerCase()} exactly as Now Book It shows it, with no spaces`);
const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

function canStoreKeys(): boolean {
  try { currentKeyId(); return true; } catch { return false; }
}

function keyUnreadable(row: NbiConnection | null): boolean {
  return !!row?.apiKeyEnc && !open(row.apiKeyEnc, apiKeyContext(row.ownerId)).ok;
}

/** A status means confirmed only with Now Book It's code "C". Seated,
 *  finished, unconfirmed or pending payment would be wrong for a future
 *  function, and cancelled or no-show would hide it. */
export function isConfirmedStatus(s: Pick<CatalogStatus, "code">): boolean {
  return s.code === "C";
}

function confirmedStatusProblem(id: string | null, statuses: CatalogStatus[]): "missing" | "not_confirmed" | null {
  if (!id) return null;
  const s = statuses.find(x => x.id === id);
  if (!s) return "missing";
  return isConfirmedStatus(s) ? null : "not_confirmed";
}

/** Everything the Settings card shows. Never the key. */
function connectionView(row: NbiConnection | null) {
  const catalog = readCatalog(row?.catalog);
  const unreadable = keyUnreadable(row);
  const status: NbiStatus = unreadable ? "key_unreadable" : ((row?.status as NbiStatus) ?? "not_set");
  const kind = connectionKind(row);
  const reachProblem = kind === "pos" ? posReachProblem() : nbiReachProblem();
  return {
    /** "platform" (venue ID + key from Organisation settings) or "pos" (the
     *  Function Tracker way: a key from Dashboard → Integrations). */
    kind,
    /** pos: the Now Book It status for each VenueFlow event status. */
    statusMap: kind === "pos" ? effectiveStatusMap(row?.statusMap, catalog.posStatuses ?? []) : null,
    /** pos: Now Book It's booking statuses, by name. */
    posStatuses: catalog.posStatuses ?? [],
    mode: ((row?.mode as NbiMode) ?? "off"),
    env: (row?.env === "uat" ? "uat" : "production") as "production" | "uat",
    // pos: venueId holds VenueFlow's own tag for the venue, not Now Book It's.
    venueId: kind === "pos" ? null : row?.venueId ?? null,
    keySaved: !!row?.apiKeyEnc,
    apiKeyLast4: row?.apiKeyLast4 ?? null,
    apiKeySetAt: row?.apiKeySetAt ?? null,
    status,
    statusMessage: unreadable ? UNREADABLE_KEY_MESSAGE : (row?.statusMessage ?? null),
    lastTestedAt: row?.lastTestedAt ?? null,
    webhooksStatus: row?.webhooksStatus ?? null,
    webhooksMessage: kind === "pos"
      ? (row?.mode === "live" ? (row?.webhooksStatus === "on" ? HOOK_ON_MESSAGE : HOOK_OFF_MESSAGE) : null)
      : describeWebhooks(row?.webhooksStatus),
    confirmedStatusId: row?.confirmedStatusId ?? null,
    /** "missing": the chosen status isn't in Now Book It's latest list;
     *  "not_confirmed": it no longer means confirmed (code C). Either way
     *  nothing should be sent with it until the owner picks another. */
    confirmedStatusProblem: confirmedStatusProblem(row?.confirmedStatusId ?? null, catalog.statuses),
    suggestedConfirmedStatusId: defaultConfirmedStatusId(catalog.statuses),
    functionTagId: row?.functionTagId ?? null,
    statuses: catalog.statuses,
    tags: catalog.tags,
    catalogFetchedAt: row?.catalogFetchedAt ?? null,
    /** Requests go to a local test copy of Now Book It (NBI_PLATFORM_BASE_URL). */
    localTestServer: kind === "pos" ? usingLocalPosServer() : usingLocalTestServer(),
    /** False on a copy of VenueFlow that may not contact Now Book It at all
     *  (not the hosted server, and no local test copy). */
    canReachNbi: kind === "pos" ? reachProblem === null : canReachNbi(),
    /** Why not: "bad_override" (NBI_PLATFORM_BASE_URL / NBI_POS_BASE_URL set
     *  to an address VenueFlow won't use) or "real_hosts_refused". */
    reachProblem,
    /** The same three for each kind of key, so a set-up can show the one
     *  for the key being chosen. */
    reach: {
      platform: { localTestServer: usingLocalTestServer(), canReachNbi: canReachNbi(), reachProblem: nbiReachProblem() },
      pos: { localTestServer: usingLocalPosServer(), canReachNbi: posReachProblem() === null, reachProblem: posReachProblem() },
    },
    /** False when APP_SECRETS_KEY is set but not valid. */
    canStoreKeys: canStoreKeys(),
  };
}
export type NbiConnectionView = ReturnType<typeof connectionView>;

async function venueTz(ownerId: number): Promise<string> {
  const vs = await getVenueSettings(ownerId);
  return vs?.timezone ?? "Pacific/Auckland";
}

/** The saved row with a readable key, or a result explaining why not. */
async function readyConnection(ownerId: number) {
  const row = await getConnectionRow(ownerId);
  if (!row?.apiKeyEnc || !row.venueId) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Save your Now Book It venue ID and API key first." });
  }
  const { key, unreadable } = await readApiKey(row);
  if (unreadable || !key) {
    await saveConnection(ownerId, { status: "key_unreadable", statusMessage: UNREADABLE_KEY_MESSAGE, lastTestedAt: new Date() });
    return { row, failure: { status: "key_unreadable" as NbiStatus, message: UNREADABLE_KEY_MESSAGE } };
  }
  try {
    return { row, client: clientFor(row, key) };
  } catch (e) {
    return { row, failure: describeFailure(e, row.venueId) };
  }
}

/** The venue, system or key changed while a test or scan waited on Now Book
 *  It: its result was for the connection before, so it was dropped. */
async function testOvertaken(ownerId: number) {
  const connection = connectionView(await getConnectionRow(ownerId));
  return { ok: false, status: connection.status, message: CHANGED_WHILE_CHECKING, connection };
}
async function scanOvertaken(ownerId: number) {
  const catalog = readCatalog((await getConnectionRow(ownerId))?.catalog);
  return { ok: false, message: CHANGED_WHILE_CHECKING, sectionCount: catalog.sections.length, serviceCount: catalog.services.length };
}

function logFailure(what: string, ownerId: number, e: unknown) {
  const x = e as { kind?: string; status?: number | null; requestId?: string | null };
  console.warn(`[nbi] ${what} failed for owner ${ownerId}: ${x?.kind ?? "error"}${x?.status ? ` ${x.status}` : ""}${x?.requestId ? ` request ${x.requestId}` : ""}`);
}

async function ownsBooking(ownerId: number, bookingId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const [b] = await db.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId))).limit(1);
  return !!b;
}

async function assertLive(ownerId: number) {
  const row = await getConnectionRow(ownerId);
  if (row?.mode !== "live") throw new TRPCError({ code: "PRECONDITION_FAILED", message: NOT_LIVE });
}

/**
 * A space was renamed, re-sized, added or deleted in Settings → Spaces:
 * events already in Now Book It, and confirmed events to come that name the
 * space, are worked out again now (a renamed space holds their changes back
 * with a to-do; naming it back lets them through), not at their next edit.
 */
export async function requeueAfterSpaceChange(ownerId: number, names: (string | null | undefined)[]): Promise<void> {
  try {
    const row = await getConnectionRow(ownerId);
    const key = nbiConnectionKey(row);
    if (!row || row.mode === "off" || !key) return;
    const db = await getDb();
    if (!db) return;
    const ids = new Set(await bookingIdsWithActiveLinks(ownerId, key));
    const wanted = names.map(n => (n ?? "").trim().toLowerCase()).filter(Boolean);
    if (wanted.length) {
      const rows = await db.select({ id: bookings.id, spaceName: bookings.spaceName }).from(bookings)
        .where(and(eq(bookings.ownerId, ownerId), row.kind === "pos" ? inArray(bookings.status, ["confirmed", "tentative"]) : eq(bookings.status, "confirmed"), gte(bookings.eventDate, new Date())));
      for (const r of rows) if (spaceList(r.spaceName).some(n => wanted.includes(n))) ids.add(r.id);
    }
    await enqueueBookings(ownerId, [...ids], "spaces");
  } catch (err) {
    console.error(`[nbi] couldn't queue events after a space change for owner ${ownerId} (non-fatal):`, err);
  }
}

/** Send one event now (the event panel's "Send now", and the event
 *  drawer's "Send to Now Book It" button, bookings.pushToNbi). */
export async function sendEventNow(ownerId: number, bookingId: number, opts: { sendAgain?: number } = {}): Promise<{ ok: boolean; message: string; lines: { outcome: string; summary: string }[] }> {
  const row = await getConnectionRow(ownerId);
  if (row?.mode !== "live") return { ok: false, message: NOT_LIVE, lines: [] };
  if (!(await ownsBooking(ownerId, bookingId))) return { ok: false, message: "Event not found", lines: [] };
  const r = await reconcileLocked(ownerId, bookingId, { retryRefused: true, checkAreas: true, explicitSend: true, sendAgain: opts.sendAgain });
  // Not before the run said it can be tried again (a lost answer is given a
  // minute to arrive before anything is sent again).
  if (r.outcome === "retry") await enqueueBookings(ownerId, [bookingId], "retry", { at: r.retryAt });
  const lines = r.lines.map(l => ({ outcome: l.outcome, summary: l.summary }));
  if (r.writesPaused && r.outcome === "done") {
    // Nothing went out: it waits in the queue (reconcile.ts keepForLater).
    await enqueueBookings(ownerId, [bookingId], "send_now");
    return { ok: false, message: WRITES_PAUSED_LATER, lines };
  }
  if (r.outcome === "paused" || r.outcome === "off") return { ok: false, message: r.message ?? "Sending to Now Book It is paused.", lines };
  // The queue's run won't carry this press (an event confirmed before "Send
  // for real", a change Now Book It refused): the owner presses again.
  if (r.outcome === "retry" && r.busy) return { ok: false, message: `${r.message} Try again in a minute.`, lines };
  // "Send again" stopped before the booking was released (looking for a
  // move got no answer): the queue's run won't add it, so the owner presses again.
  if (r.outcome === "retry" && opts.sendAgain && (await linksFor(ownerId, bookingId)).some(l => l.id === opts.sendAgain && l.state === "nbi_cancelled")) {
    return { ok: false, message: `Now Book It didn't answer just now, so it wasn't added again. Press "Send again" in a minute.${r.message ? ` (${r.message})` : ""}`, lines };
  }
  if (r.outcome === "retry") return { ok: false, message: `Now Book It didn't answer just now. VenueFlow will try again in a few minutes.${r.message ? ` (${r.message})` : ""}`, lines };
  // Nothing was sent: a space of the event can't be worked out.
  if (r.held) return { ok: false, message: r.message ?? "A space of this event can't be worked out, so nothing was sent.", lines };
  const failed = lines.find(l => l.outcome === "failed");
  if (failed) return { ok: false, message: failed.summary, lines };
  const message = lines.length ? lines.map(l => l.summary).join(" ") : (r.plan?.kind === "send" ? "Now Book It already has this event as it is in VenueFlow." : (r.plan?.message ?? "Nothing to send."));
  return { ok: true, message, lines };
}

export const nbiRouter = router({
  getConnection: ownerProcedure.query(async ({ ctx }) => connectionView(await getConnectionRow(ctx.user.id))),

  saveKey: ownerProcedure
    .input(z.object({
      /** pos: the Function Tracker way (no venue ID: the key belongs to one venue). */
      kind: z.enum(["platform", "pos"]).default("platform"),
      // Not "." or "..": in the address they would send the key to another endpoint.
      venueId: z.preprocess(blankToUndefined, z.string().trim().min(1, "Enter your Now Book It venue ID.").max(100, "That venue ID is too long.")
        .regex(NBI_VENUE_ID_RE, "use the venue ID exactly as Now Book It shows it (letters and numbers, no spaces)").optional()),
      apiKey: z.preprocess(blankToUndefined, z.string().trim().max(500, "That key is too long.")
        .regex(/^[\x21-\x7e]{8,}$/, "paste the whole key exactly as Now Book It showed it, with no spaces").optional()),
      env: z.enum(["production", "uat"]),
    }))
    .mutation(async ({ ctx, input }) => {
      const ownerId = ctx.user.id;
      const row = await getConnectionRow(ownerId);
      const kindChanged = !!row && connectionKind(row) !== input.kind;
      if (!input.apiKey && (!row?.apiKeyEnc || kindChanged)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Paste your Now Book It API key." });
      }
      if (input.kind === "platform" && !input.venueId) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter your Now Book It venue ID." });
      // pos: a new key may be for another venue. That is found out when it is
      // tested (posVenueCheck); until then nothing is sent ("untested").
      const venueId = input.kind === "pos" ? (row && !kindChanged && row.env === input.env ? row.venueId : null) : input.venueId!;
      const venueChanged = !row || kindChanged || row.venueId !== venueId || row.env !== input.env;
      const patch: Parameters<typeof saveConnection>[1] = { kind: input.kind, venueId, env: input.env };
      if (input.apiKey) {
        try {
          patch.apiKeyEnc = sealApiKey(ownerId, input.apiKey);
        } catch (e) {
          if (e instanceof SecretBoxConfigError) {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: "VenueFlow's server isn't set up to store keys safely yet. Ask whoever runs VenueFlow to check APP_SECRETS_KEY." });
          }
          throw e;
        }
        patch.apiKeyLast4 = input.apiKey.slice(-4);
        patch.apiKeySetAt = new Date();
      }
      if (input.apiKey || venueChanged) {
        patch.status = "untested";
        patch.statusMessage = "Saved. Press \"Test connection\" to check it with Now Book It.";
        patch.lastTestedAt = null;
        patch.webhooksStatus = null;
      }
      if (row && venueChanged) {
        // Areas, statuses and tags belong to the old venue or system, and so
        // does how far ahead it takes bookings (learned again when needed).
        patch.catalog = null;
        patch.catalogFetchedAt = null;
        patch.confirmedStatusId = null;
        patch.functionTagId = null;
        patch.statusMap = null;
        patch.mode = "off";
        patch.horizonDays = null;
        patch.horizonCheckedAt = null;
        patch.liveSince = null;
        patch.areaHolds = null;
      }
      return connectionView(await saveConnection(ownerId, patch));
    }),

  removeKey: ownerProcedure.mutation(async ({ ctx }) => {
    const row = await getConnectionRow(ctx.user.id);
    if (!row) return connectionView(null);
    return connectionView(await saveConnection(ctx.user.id, {
      apiKeyEnc: null, apiKeyLast4: null, apiKeySetAt: null, mode: "off",
      status: "not_set", statusMessage: null, lastTestedAt: null, webhooksStatus: null,
    }));
  }),

  /** Delete the whole connection: key, venue, system, area choices, the
   *  statuses/tags list, the sync log and anything waiting to send; Now Book
   *  It alerts are marked read. The record of which events VenueFlow put in
   *  the diary (nbi_links) is kept, so connecting again (same venue) never
   *  adds them twice. With no connection row nothing is queued or sent. */
  deleteConnection: ownerProcedure.mutation(async ({ ctx }) => {
    const ownerId = ctx.user.id;
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Couldn't reach the database. Try again." });
    await db.transaction(async (tx) => {
      await tx.delete(nbiConnections).where(eq(nbiConnections.ownerId, ownerId));
      await tx.delete(nbiAreaMappings).where(eq(nbiAreaMappings.ownerId, ownerId));
      await tx.delete(nbiQueue).where(eq(nbiQueue.ownerId, ownerId));
      await tx.delete(nbiSyncLog).where(eq(nbiSyncLog.ownerId, ownerId));
      await tx.update(venueNotifications).set({ readAt: new Date() })
        .where(and(eq(venueNotifications.ownerId, ownerId), like(venueNotifications.kind, "nbi\\_%"), isNull(venueNotifications.readAt)));
    });
    return connectionView(null);
  }),

  testConnection: ownerProcedure.mutation(async ({ ctx }) => {
    const ownerId = ctx.user.id;
    if ((await getConnectionRow(ownerId))?.kind === "pos") return posTestConnection(ownerId, connectionView) as Promise<{ ok: boolean; status: NbiStatus; message: string; connection: NbiConnectionView }>;
    const ready = await readyConnection(ownerId);
    if (!ready.client) {
      await saveConnection(ownerId, { status: ready.failure!.status, statusMessage: ready.failure!.message, lastTestedAt: new Date() });
      return { ok: false, ...ready.failure!, connection: connectionView(await getConnectionRow(ownerId)) };
    }
    const { row, client } = ready;
    let statuses, tags;
    try {
      statuses = await client.getReservationStatuses();
      tags = await client.getTags();
      // Proves the key works for this venue's bookings too.
      await client.getAvailability({ startDate: scanStart(venueToday(await venueTz(ownerId))), partySize: 2 });
    } catch (e) {
      logFailure("connection test", ownerId, e);
      const f = describeFailure(e, row.venueId);
      const saved = await saveConnectionIfUnchanged(row, { status: f.status, statusMessage: f.message, lastTestedAt: new Date() });
      if (!saved) return testOvertaken(ownerId);
      return { ok: false, ...f, connection: connectionView(saved) };
    }
    const probe = await probeWebhooks(client);
    const found = { statuses: catalogStatuses(statuses), tags: catalogTags(tags) };
    const catalog: NbiCatalog = { ...readCatalog(row.catalog), ...found };
    const where = client.isLocal ? " (a local test copy)" : row.env === "uat" ? " (test system)" : "";
    const message = `Connected to Now Book It${where} for venue ${row.venueId}. Found ${catalog.statuses.length} booking statuses and ${catalog.tags.length} tags.`;
    const saved = await saveConnectionIfUnchanged(row, {
      status: "ok", statusMessage: message, lastTestedAt: new Date(), webhooksStatus: probe.state,
      // Only the statuses and tags, onto the catalog as it is now: an area
      // scan that finished while this test waited keeps the areas it found.
      catalog: sql`coalesce(${nbiConnections.catalog}, '{}'::jsonb) || ${JSON.stringify(found)}::jsonb`,
    });
    if (!saved) return testOvertaken(ownerId);
    return { ok: true, status: "ok" as NbiStatus, message, connection: connectionView(saved) };
  }),

  refreshAreas: ownerProcedure.mutation(async ({ ctx }) => {
    const ownerId = ctx.user.id;
    if ((await getConnectionRow(ownerId))?.kind === "pos") return posRefreshAreas(ownerId);
    const ready = await readyConnection(ownerId);
    if (!ready.client) {
      await saveConnection(ownerId, { status: ready.failure!.status, statusMessage: ready.failure!.message });
      return { ok: false, message: ready.failure!.message, sectionCount: 0, serviceCount: 0 };
    }
    const { row, client } = ready;
    const previous = readCatalog(row.catalog);
    let catalog: NbiCatalog;
    let skippedWindows = 0;
    try {
      const scanned = await scanCatalog(client, scanStart(venueToday(await venueTz(ownerId))), previous);
      ({ skippedWindows, ...catalog } = scanned);
    } catch (e) {
      logFailure("area scan", ownerId, e);
      const f = describeFailure(e, row.venueId);
      if (!(await saveConnectionIfUnchanged(row, { status: f.status, statusMessage: f.message, lastTestedAt: new Date() }))) return scanOvertaken(ownerId);
      return { ok: false, message: f.message, sectionCount: previous.sections.length, serviceCount: previous.services.length };
    }
    const fresh = catalog.sections.filter(s => !previous.sections.some(p => p.sectionId === s.sectionId)).length;
    const patch: Parameters<typeof saveConnection>[1] = { catalog, catalogFetchedAt: new Date() };
    if (row.status !== "ok") {
      patch.status = "ok";
      patch.statusMessage = `Connected to Now Book It for venue ${row.venueId}.`;
      patch.lastTestedAt = new Date();
    }
    if (!(await saveConnectionIfUnchanged(row, patch))) return scanOvertaken(ownerId);
    const seenNow = catalog.sections.filter(s => !previous.sections.some(p => p.sectionId === s.sectionId && p.lastSeenAt === s.lastSeenAt)).length;
    const partly = skippedWindows ? " Now Book It wouldn't show some of those days, so an area may be missing: enter its ID by hand if so." : "";
    const message = catalog.sections.length === 0
      ? `Now Book It didn't show any areas for the next 4 weeks. If you know an area's ID, enter it by hand.${skippedWindows ? " (Now Book It wouldn't show some of those days.)" : ""}`
      : `Found ${seenNow} area${seenNow === 1 ? "" : "s"} and ${catalog.services.length} service${catalog.services.length === 1 ? "" : "s"} in Now Book It for the next 4 weeks${fresh && previous.sections.length ? ` (${fresh} new)` : ""}.${partly}`;
    return { ok: true, message, sectionCount: catalog.sections.length, serviceCount: catalog.services.length };
  }),

  listAreas: ownerProcedure.query(async ({ ctx }) => {
    const ownerId = ctx.user.id;
    const db = await getDb();
    const [row, spaces, vs] = await Promise.all([getConnectionRow(ownerId), getEventSpaces(ownerId), getVenueSettings(ownerId)]);
    // In the order chosen: a space's first area is its main one.
    const mappings = db ? await db.select().from(nbiAreaMappings).where(eq(nbiAreaMappings.ownerId, ownerId)).orderBy(asc(nbiAreaMappings.id)) : [];
    const catalog = readCatalog(row?.catalog);
    const active = new Set(spaces.map(s => s.id));
    const currentKey = nbiConnectionKey(row);
    return {
      /** The venue and system these choices are listed for. Sent back with
       *  saveMappings, so choices made for one venue are never saved for
       *  another that was connected meanwhile. */
      connectionKey: currentKey,
      kind: connectionKind(row),
      spaces: spaces
        .map(s => ({ id: s.id, name: s.name, maxCapacity: s.maxCapacity ?? null }))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" })),
      mappings: mappings.map(m => ({
        spaceId: m.spaceId, spaceName: m.spaceName, sectionId: m.sectionId, sectionName: m.sectionName,
        serviceId: m.serviceId, serviceName: m.serviceName, keepClear: m.keepClear,
        setupMinutes: m.setupMinutes, packdownMinutes: m.packdownMinutes, includeDiaryOnlyTables: m.includeDiaryOnlyTables,
        /** pos: the tables this space takes in the area (empty = every free one). */
        tableIds: Array.isArray(m.tableIds) ? m.tableIds : [],
        tableNames: Array.isArray(m.tableNames) ? m.tableNames : [],
        /** Chosen for a different Now Book It venue or system than the one
         *  connected now: shown for the owner to check, never sent. */
        stale: !!currentKey && m.connectionKey !== currentKey,
        chosenFor: parseConnectionKey(m.connectionKey),
      })),
      sections: catalog.sections,
      services: catalog.services,
      /** Organisation key: areas held whole (one booking per table), by area id. */
      areaHolds: readAreaHolds(row?.areaHolds),
      catalogFetchedAt: row?.catalogFetchedAt ?? null,
      scannedFrom: catalog.scannedFrom ?? null,
      scannedTo: catalog.scannedTo ?? null,
      defaultBufferMinutes: parseBufferMinutes(vs?.bufferTime),
      /** Areas chosen for spaces that are no longer active (kept, not shown). */
      inactiveMappedSpaces: new Set(mappings.filter(m => !active.has(m.spaceId)).map(m => m.spaceId)).size,
    };
  }),

  saveMappings: ownerProcedure
    .input(z.object({
      /** listAreas' connectionKey when these rows were loaded. */
      expectedConnectionKey: z.string().max(250).nullable(),
      rows: z.array(z.object({
        spaceId: z.number().int().positive(),
        /** null: this space isn't sent to Now Book It. */
        sectionId: z.preprocess(v => (blankToUndefined(v) === undefined ? null : v), nbiId("Area ID").nullable()),
        /** null or absent: any service that offers the area at the time. */
        serviceId: z.preprocess(v => (blankToUndefined(v) === undefined ? null : v), nbiId("Service ID").nullable()).optional(),
        keepClear: z.boolean().default(false),
        setupMinutes: z.number().int().min(0).max(480).default(0),
        packdownMinutes: z.number().int().min(0).max(480).default(0),
        includeDiaryOnlyTables: z.boolean().default(true),
        /** More areas the space's events also take (Restaurant also takes
         *  La Saletta), with the same settings and any service. */
        alsoSectionIds: z.array(nbiId("Area ID")).max(10).default([]),
      })).max(200),
    }))
    .mutation(async ({ ctx, input }) => {
      const ownerId = ctx.user.id;
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const ids = input.rows.map(r => r.spaceId);
      if (new Set(ids).size !== ids.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Each space can only be listed once." });
      if (ids.length === 0) return { saved: 0 };
      const owned = await db.select({ id: eventSpaces.id, name: eventSpaces.name }).from(eventSpaces)
        .where(and(eq(eventSpaces.ownerId, ownerId), inArray(eventSpaces.id, ids)));
      const names = new Map(owned.map(s => [s.id, s.name]));
      if (owned.length !== ids.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "One of those spaces no longer exists. Reload the page and try again." });
      }
      const conn = await getConnectionRow(ownerId);
      const connectionKey = nbiConnectionKey(conn);
      if (!connectionKey) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Save your Now Book It venue ID and API key first." });
      }
      // The rows were chosen for the venue and system the card loaded; after
      // a change (here or in another tab) they would be stamped for the new
      // one without the check the owner was promised.
      if (input.expectedConnectionKey !== connectionKey) {
        throw new TRPCError({ code: "CONFLICT", message: AREAS_VENUE_CHANGED });
      }
      const catalog = readCatalog(conn?.catalog);
      // Keep the names saved before when the area isn't in the latest list,
      // so a choice never loses its name: the space's own choice when it
      // keeps the same id (also one kept from another venue or system, as
      // the owner saw it), or else one saved for this venue and system.
      const before = await db.select().from(nbiAreaMappings)
        .where(and(eq(nbiAreaMappings.ownerId, ownerId), inArray(nbiAreaMappings.spaceId, ids)));
      const sectionName = (spaceId: number, id: string) => catalog.sections.find(s => s.sectionId === id)?.sectionName
        ?? before.find(m => m.spaceId === spaceId && m.sectionId === id)?.sectionName
        ?? before.find(m => m.connectionKey === connectionKey && m.sectionId === id)?.sectionName ?? null;
      const serviceName = (spaceId: number, id: string | null | undefined) => (id ? catalog.services.find(s => s.serviceId === id)?.serviceName
        ?? before.find(m => m.spaceId === spaceId && m.serviceId === id)?.serviceName
        ?? before.find(m => m.connectionKey === connectionKey && m.serviceId === id)?.serviceName ?? null : null);
      const toInsert = input.rows.filter(r => r.sectionId).flatMap(r => [r.sectionId!, ...r.alsoSectionIds]
        .filter((id, i, all) => all.indexOf(id) === i)
        .map((sectionId, i) => ({
          ownerId,
          spaceId: r.spaceId,
          spaceName: names.get(r.spaceId)!,
          connectionKey,
          sectionId,
          sectionName: sectionName(r.spaceId, sectionId),
          // The main area keeps the chosen service; the others take any.
          serviceId: i === 0 ? r.serviceId ?? null : null,
          serviceName: i === 0 ? serviceName(r.spaceId, r.serviceId) : null,
          keepClear: r.keepClear,
          // Extra time only widens the keep-clear check, so it means nothing
          // without it.
          setupMinutes: r.keepClear ? r.setupMinutes : 0,
          packdownMinutes: r.keepClear ? r.packdownMinutes : 0,
          includeDiaryOnlyTables: r.includeDiaryOnlyTables,
        })));
      await db.transaction(async (tx) => {
        // A venue change saved since the check above waits for this, or wins.
        const [locked] = await tx.select({ env: nbiConnections.env, venueId: nbiConnections.venueId, kind: nbiConnections.kind }).from(nbiConnections)
          .where(eq(nbiConnections.ownerId, ownerId)).for("update");
        if (nbiConnectionKey(locked) !== connectionKey) throw new TRPCError({ code: "CONFLICT", message: AREAS_VENUE_CHANGED });
        await tx.delete(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, ownerId), inArray(nbiAreaMappings.spaceId, ids)));
        if (toInsert.length) await tx.insert(nbiAreaMappings).values(toInsert);
      });
      // Events already in Now Book It follow a changed area or setting, and
      // events it refused are looked at again with the new choice.
      await enqueueBookings(ownerId, await bookingIdsForAreaChange(ownerId, connectionKey), "areas");
      return { saved: toInsert.length };
    }),

  /** Organisation key: the areas held whole, with the seats at each table
   *  (an event takes one booking per table there) or, with `join`, the seats
   *  on the area's table join (one booking). See plan.ts. What Now Book It's
   *  booking length was learned to be is kept. */
  saveAreaHolds: ownerProcedure
    .input(z.object({
      expectedConnectionKey: z.string().max(250).nullable(),
      holds: z.array(z.object({
        sectionId: nbiId("Area ID"),
        seats: z.array(z.number().int().min(1, "A table seats at least 1.").max(MAX_JOIN_SEATS, `At most ${MAX_JOIN_SEATS} seats.`)).min(1, "Enter the seats at each table.").max(MAX_HOLD_TABLES, `At most ${MAX_HOLD_TABLES} tables in an area.`),
        /** A table join in Now Book It covering the whole area: `seats` is its
         *  one Capacity, `joinMin` its Min capacity. */
        join: z.boolean().optional(),
        joinMin: z.number().int().min(1, "The smallest party is at least 1.").max(MAX_JOIN_SEATS).optional(),
      }).superRefine((h, c) => {
        if (h.join) {
          if (h.seats.length !== 1) c.addIssue({ code: z.ZodIssueCode.custom, path: ["seats"], message: "Enter the seats on the table join." });
          else if (h.seats[0] < 2) c.addIssue({ code: z.ZodIssueCode.custom, path: ["seats"], message: "A table join seats at least 2." });
          else if (h.joinMin === undefined) c.addIssue({ code: z.ZodIssueCode.custom, path: ["joinMin"], message: "Enter the smallest party the table join takes (its Min capacity)." });
          else if (h.joinMin > h.seats[0]) c.addIssue({ code: z.ZodIssueCode.custom, path: ["joinMin"], message: "The smallest party can't be more than the join seats." });
        } else if (h.seats.some(n => n > 100)) c.addIssue({ code: z.ZodIssueCode.custom, path: ["seats"], message: "A table seats at most 100." });
      })).max(50),
    }))
    .mutation(async ({ ctx, input }) => {
      const ownerId = ctx.user.id;
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const conn = await getConnectionRow(ownerId);
      const connectionKey = nbiConnectionKey(conn);
      if (!conn || !connectionKey || connectionKind(conn) !== "platform") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Save your Now Book It venue ID and API key first." });
      }
      if (input.expectedConnectionKey !== connectionKey) throw new TRPCError({ code: "CONFLICT", message: AREAS_VENUE_CHANGED });
      const before = readAreaHolds(conn.areaHolds);
      const next: Record<string, AreaHold> = {};
      for (const h of input.holds) next[h.sectionId] = { seats: h.seats, minutes: before[h.sectionId]?.minutes ?? null, ...(h.join ? { join: true as const, joinMin: h.joinMin } : {}) };
      await db.transaction(async (tx) => {
        const [locked] = await tx.select({ env: nbiConnections.env, venueId: nbiConnections.venueId, kind: nbiConnections.kind }).from(nbiConnections)
          .where(eq(nbiConnections.ownerId, ownerId)).for("update");
        if (nbiConnectionKey(locked) !== connectionKey) throw new TRPCError({ code: "CONFLICT", message: AREAS_VENUE_CHANGED });
        await tx.update(nbiConnections).set({ areaHolds: Object.keys(next).length ? next : null, updatedAt: new Date() }).where(eq(nbiConnections.ownerId, ownerId));
      });
      await enqueueBookings(ownerId, await bookingIdsForAreaChange(ownerId, connectionKey), "areas");
      return { saved: Object.keys(next).length, areaHolds: next };
    }),

  setOptions: ownerProcedure
    .input(z.object({
      confirmedStatusId: z.preprocess(v => (blankToUndefined(v) === undefined && v !== undefined ? null : v), nbiId("Status").nullable().optional()),
      functionTagId: z.preprocess(v => (blankToUndefined(v) === undefined && v !== undefined ? null : v), nbiId("Tag").nullable().optional()),
    }))
    .mutation(async ({ ctx, input }) => {
      const ownerId = ctx.user.id;
      const row = await getConnectionRow(ownerId);
      if (!row) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Save your Now Book It venue ID and API key first." });
      const catalog = readCatalog(row.catalog);
      const patch: Parameters<typeof saveConnection>[1] = {};
      if (input.confirmedStatusId !== undefined) {
        if (input.confirmedStatusId !== null) {
          const s = catalog.statuses.find(x => x.id === input.confirmedStatusId);
          if (!s) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a status from the list. Press \"Test connection\" to refresh it from Now Book It." });
          if (!isConfirmedStatus(s)) throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a status that means confirmed." });
        }
        patch.confirmedStatusId = input.confirmedStatusId;
      }
      if (input.functionTagId !== undefined) {
        if (input.functionTagId !== null && !catalog.tags.some(t => t.id === input.functionTagId)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a tag from the list. Press \"Test connection\" to refresh it from Now Book It." });
        }
        patch.functionTagId = input.functionTagId;
      }
      if (Object.keys(patch).length === 0) return connectionView(row);
      const saved = await saveConnection(ownerId, patch);
      const key = nbiConnectionKey(saved);
      if (key) await enqueueBookings(ownerId, await bookingIdsWithActiveLinks(ownerId, key), "options");
      return connectionView(saved);
    }),

  setMode: ownerProcedure
    .input(z.object({
      mode: z.enum(["off", "preview", "live"]),
      /** Sending for real: the owner has read and accepted what it does. */
      confirmLive: z.boolean().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const ownerId = ctx.user.id;
      const row = await getConnectionRow(ownerId);
      if (input.mode === "off") {
        if (!row) return connectionView(null);
        await clearQueue(ownerId);
        return connectionView(await saveConnection(ownerId, { mode: "off" }));
      }
      if (!row?.apiKeyEnc || (!row.venueId && row.kind !== "pos") || keyUnreadable(row) || row.status !== "ok") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: input.mode === "live"
          ? "Test the connection first: sending needs a working connection to Now Book It."
          : "Test the connection first: Preview only needs a working connection to Now Book It." });
      }
      if (input.mode === "preview") return connectionView(await saveConnection(ownerId, { mode: "preview" }));
      if (!input.confirmLive) throw new TRPCError({ code: "BAD_REQUEST", message: LIVE_NEEDS_CONFIRM });
      const key = nbiConnectionKey(row)!;
      const db = await getDb();
      const current = db ? await db.select({ id: nbiAreaMappings.id }).from(nbiAreaMappings)
        .where(and(eq(nbiAreaMappings.ownerId, ownerId), eq(nbiAreaMappings.connectionKey, key))).limit(1) : [];
      if (current.length === 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: LIVE_NEEDS_AREAS });
      const catalog = readCatalog(row.catalog);
      if (row.kind !== "pos" && confirmedStatusProblem(row.confirmedStatusId, catalog.statuses)) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Pick a status for confirmed events first: the one chosen isn't a confirmed status in Now Book It any more." });
      }
      const saved0 = await saveConnection(ownerId, { mode: "live", liveSince: row.mode === "live" ? row.liveSince : new Date() });
      // POS connection: ask Now Book It to call VenueFlow when a booking is
      // moved there (the 10-minute check covers it if that fails).
      if (row.kind === "pos") await ensurePosWebhook(ownerId);
      const saved = row.kind === "pos" ? (await getConnectionRow(ownerId)) ?? saved0 : saved0;
      // Back to sending for real: what changed meanwhile (a cancel, a new
      // day) reaches Now Book It now, not only through the daily sweep,
      // which looks 90 days ahead. Queued once the mode is saved.
      if (row.mode !== "live") await enqueueBookings(ownerId, await bookingIdsWithActiveLinks(ownerId, key), "live");
      return connectionView(saved);
    }),

  /** The latest 50 lines: what was sent, or in Preview only what would be. */
  syncLog: ownerProcedure.query(async ({ ctx }) => {
    const rows = await recentSyncLog(ctx.user.id, 50);
    return rows.map(r => ({ id: r.id, at: r.at, bookingId: r.bookingId, action: r.action, outcome: r.outcome, preview: r.preview, summary: r.summary, requestId: r.requestId }));
  }),

  /** Confirmed events still to come and where each stands, for "Send
   *  existing events". Worked out here only; nothing is asked of Now Book It
   *  until the owner checks or sends. One further ahead than Now Book It
   *  takes bookings is sent later, by itself. */
  existingEvents: ownerProcedure.query(async ({ ctx }) => {
    const ownerId = ctx.user.id;
    if ((await getConnectionRow(ownerId))?.kind === "pos") return posExistingEvents(ownerId);
    const ready = await loadContext(ownerId, { forcePreview: true });
    if (!("client" in ready)) return { ready: false as const, message: ready.message, mode: (await getConnectionRow(ownerId))?.mode ?? "off", events: [] };
    const db = (await getDb())!;
    const now = new Date();
    const rows = await db.select({ id: bookings.id, leadId: bookings.leadId, eventType: bookings.eventType, email: bookings.email }).from(bookings).where(and(
      eq(bookings.ownerId, ownerId), eq(bookings.status, "confirmed"), gte(bookings.eventDate, now),
    )).orderBy(asc(bookings.eventDate)).limit(200);
    const events = [];
    for (const r of rows.filter(x => !isImportedBooking(x))) {
      const data = await loadBookingData(ownerId, r.id);
      // Listed to be chosen, so planned as if chosen.
      const plan = planFor(ready, data, r.id, { explicitSend: true });
      const mine = data.links.filter(l => l.connectionKey === ready.connectionKey);
      const sent = mine.filter(l => l.state === "live").length;
      // Also for one that can't be sent: its day, and its time when it has one.
      const start = data.booking ? new Date(data.booking.eventDate) : null;
      const dateOnly = !!start && isDateOnly(start);
      const stamp = start && !Number.isNaN(start.getTime()) ? (dateOnly ? `${start.toISOString().slice(0, 10)}T00:00:00` : localStamp(start, ready.tz)) : null;
      events.push({
        bookingId: r.id,
        name: [data.booking?.firstName, data.booking?.lastName].filter(Boolean).join(" ") || "Event",
        eventType: data.booking?.eventType ?? null,
        day: plan.reservations[0] ? dayLabel(plan.reservations[0].date) : stamp ? dayLabel(stamp.slice(0, 10)) : null,
        time: plan.reservations[0] ? timeLabel(plan.reservations[0].startTime) : stamp && !dateOnly ? timeLabel(stamp.slice(11, 16)) : null,
        spaceName: data.booking?.spaceName ?? null,
        kind: plan.kind,
        reason: plan.reason,
        message: plan.message,
        areas: plan.reservations.map(d => ({ sectionName: d.sectionName, partySize: d.partySize, sendFrom: d.sendFrom })),
        /** Already in Now Book It through this connection. */
        sent,
        canSend: plan.kind === "send" && sent === 0 && !mine.some(l => l.state === "pending"),
      });
    }
    return { ready: true as const, message: null, mode: ready.row.mode, events };
  }),

  /** Ask Now Book It (reads only) what sending these events would do. */
  checkEvents: ownerProcedure
    .input(z.object({ bookingIds: z.array(z.number().int().positive()).min(1).max(BATCH_MAX) }))
    .mutation(async ({ ctx, input }) => {
      const results = [];
      for (const id of [...new Set(input.bookingIds)]) {
        if (!(await ownsBooking(ctx.user.id, id))) continue;
        const r = await reconcileLocked(ctx.user.id, id, { forcePreview: true, explicitSend: true });
        results.push({ bookingId: id, outcome: r.outcome, message: r.message ?? null, lines: r.lines.map(l => ({ outcome: l.outcome, summary: l.summary })) });
        if (r.outcome === "paused" || r.outcome === "off") break;
      }
      return { results };
    }),

  /** Send these events now ("Send for real" only). */
  sendExisting: ownerProcedure
    .input(z.object({ bookingIds: z.array(z.number().int().positive()).min(1).max(BATCH_MAX) }))
    .mutation(async ({ ctx, input }) => {
      await assertLive(ctx.user.id);
      const results = [];
      for (const id of [...new Set(input.bookingIds)]) {
        if (!(await ownsBooking(ctx.user.id, id))) continue;
        const r = await reconcileLocked(ctx.user.id, id, { explicitSend: true });
        if (r.outcome === "retry") await enqueueBookings(ctx.user.id, [id], "retry", { at: r.retryAt });
        if (r.writesPaused && r.outcome === "done") {
          await enqueueBookings(ctx.user.id, [id], "send_existing");
          results.push({ bookingId: id, outcome: "paused", message: WRITES_PAUSED_LATER, lines: [] });
          continue;
        }
        results.push({ bookingId: id, outcome: r.outcome, message: r.message ?? null, lines: r.lines.map(l => ({ outcome: l.outcome, summary: l.summary })) });
        if (r.outcome === "paused" || r.outcome === "off") break;
      }
      return { results };
    }),

  /** One event's Now Book It panel. */
  eventStatus: ownerProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const ownerId = ctx.user.id;
      const row = await getConnectionRow(ownerId);
      const mode = (row?.mode as NbiMode) ?? "off";
      if (!row || mode === "off") return { mode: "off" as NbiMode, ready: false, message: null, plan: null, links: [], log: [], pos: null };
      if (row.kind === "pos") {
        const p = await posEventPanel(ownerId, input.bookingId);
        const log = await bookingSyncLog(ownerId, input.bookingId, 8);
        return {
          mode, ready: p.plan !== null, message: p.plan ? null : "The connection to Now Book It isn't working right now. Check it in Settings → Integrations → Now Book It.",
          plan: p.plan, links: p.links, pos: p.pos,
          log: log.map(r => ({ id: r.id, at: r.at, outcome: r.outcome, preview: r.preview, summary: r.summary })),
        };
      }
      const ready = await loadContext(ownerId, { forcePreview: true });
      const links = await linksFor(ownerId, input.bookingId);
      const currentKey = nbiConnectionKey(row);
      let plan = null;
      /** The planned hash per area: a live booking whose last refusal was
       *  for it hasn't had the event's latest change. */
      const planned = new Map<string, string>();
      if ("client" in ready) {
        const data = await loadBookingData(ownerId, input.bookingId);
        if (!data.booking) throw new TRPCError({ code: "NOT_FOUND", message: "Event not found" });
        const p = planFor(ready, data, input.bookingId);
        for (const d of p.reservations) planned.set(d.linkKey, d.hash);
        plan = {
          kind: p.kind, reason: p.reason, message: p.message, warnings: p.warnings, problems: p.problems.map(x => x.message),
          /** Its changes are held back until a problem is fixed. */
          held: isHeld(p, links.filter(l => l.connectionKey === ready.connectionKey && (l.state === "pending" || l.state === "live"))),
          areas: p.reservations.map(d => ({
            linkKey: d.linkKey, sectionName: d.sectionName, partySize: d.partySize, day: dayLabel(d.date), time: timeLabel(d.startTime),
            /** An area held whole: which table this booking holds. */
            holdLabel: d.hold ? `${d.hold.join ? `table join (${d.partySize} guests)` : `table ${d.hold.table} of ${d.hold.of} (${d.partySize} seats)`}${d.hold.rounds > 1 ? `, round ${d.hold.round} of ${d.hold.rounds}` : ""}` : null,
            keepClear: d.keepClear, sendFrom: d.sendFrom ? dayLabel(d.sendFrom) : null,
            /** The keep-clear window in words ("5–11 pm"), and what to do
             *  when online guests can still book it. */
            clearWindow: rangeLabel(d.clearFrom, d.clearTo),
            whatToDo: d.keepClear ? areaOpenWhatToDo(d, []) : null,
          })),
        };
      } else if (!(await ownsBooking(ownerId, input.bookingId))) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Event not found" });
      }
      const log = await bookingSyncLog(ownerId, input.bookingId, 8);
      return {
        mode,
        ready: "client" in ready,
        message: "client" in ready ? null : ready.message,
        plan,
        // Enough for an area held whole (a booking per table, per round).
        links: links.filter(l => l.state !== "cancelled" || l.connectionKey === currentKey).slice(-80).map(l => {
          const sent = l.sent as StoredSent | null;
          const observed = l.observed as { status?: string | null } | null;
          return {
            id: l.id, linkKey: l.linkKey, state: l.state, sectionName: l.sectionName ?? l.sectionId,
            otherConnection: l.connectionKey !== currentKey,
            bookingRef: l.bookingRef, status: observed?.status ?? null,
            partySize: sent?.partySize ?? null, time: sent?.slotTime ? timeLabel(sent.slotTime) : null, day: sent?.date ? dayLabel(sent.date) : null,
            sendFrom: l.sendFrom ? dayLabel(l.sendFrom) : null,
            areaOpen: l.areaOpen, areaNote: l.areaNote, areaCheckedAt: l.areaCheckedAt,
            driftNote: l.driftNote, lastError: l.lastError, waitingForAnswer: !!l.pendingRefToken,
            /** Live, but Now Book It refused the event's latest change (why: lastError). */
            refused: l.state === "live" && !!l.refusedHash && l.refusedHash === planned.get(l.linkKey),
          };
        }),
        log: log.map(r => ({ id: r.id, at: r.at, outcome: r.outcome, preview: r.preview, summary: r.summary })),
        pos: null,
      };
    }),

  /** POS connection: which areas and tables each space takes. */
  savePosMappings: ownerProcedure
    .input(z.object({
      expectedConnectionKey: z.string().max(250).nullable(),
      rows: z.array(z.object({
        spaceId: z.number().int().positive(),
        areas: z.array(z.object({
          sectionId: nbiId("Area ID"),
          /** Empty: every table of the area that is free for the event. */
          tableIds: z.array(nbiId("Table ID")).max(200).default([]),
        })).max(20),
      })).max(200),
    }))
    .mutation(async ({ ctx, input }) => savePosMappings(ctx.user.id, input.expectedConnectionKey, input.rows, AREAS_VENUE_CHANGED)),

  /** POS connection: the Now Book It status for each VenueFlow event status. */
  setStatusMap: ownerProcedure
    .input(z.object(Object.fromEntries(POS_STATUS_KEYS.map(k => [k, z.string().trim().min(1).max(100).nullable().optional()])) as Record<(typeof POS_STATUS_KEYS)[number], z.ZodOptional<z.ZodNullable<z.ZodString>>>))
    .mutation(async ({ ctx, input }) => connectionView(await setPosStatusMap(ctx.user.id, input))),

  /** POS connection: an event's own Now Book It notes and tables. */
  setEventNbi: ownerProcedure
    .input(z.object({
      bookingId: z.number().int().positive(),
      notes: z.string().max(600, "Keep the Now Book It notes under 600 characters.").nullable().optional(),
      tableIds: z.array(nbiId("Table ID")).max(200).nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => setEventNbi(ctx.user.id, input.bookingId, { notes: input.notes, tableIds: input.tableIds })),

  /** How this event stands in Now Book It, and what sending it would do.
   *  Reads only, in every mode: it never adds, changes or cancels anything in
   *  Now Book It ("Send now" does that). While sending for real, what it finds
   *  (a booking changed or cancelled there, a keep-clear area still bookable
   *  online) is stored on the event and raises its alert. */
  checkEvent: ownerProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await ownsBooking(ctx.user.id, input.bookingId))) throw new TRPCError({ code: "NOT_FOUND", message: "Event not found" });
      const row = await getConnectionRow(ctx.user.id);
      const r = await reconcileLocked(ctx.user.id, input.bookingId, {
        // What "Send now" would do, for an event confirmed before sending began too.
        forcePreview: true, checkAreas: true, checkDrift: true, recordChecks: row?.mode === "live", explicitSend: true,
      });
      return { outcome: r.outcome, message: r.message ?? null, lines: r.lines.map(l => ({ outcome: l.outcome, summary: l.summary })) };
    }),

  /** Send this event now, trying again whatever Now Book It refused. */
  sendNow: ownerProcedure
    .input(z.object({ bookingId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => sendEventNow(ctx.user.id, input.bookingId)),

  /** A booking cancelled in Now Book It's diary: add it again. */
  sendAgain: ownerProcedure
    .input(z.object({ bookingId: z.number().int().positive(), linkId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertLive(ctx.user.id);
      const db = (await getDb())!;
      const { nbiLinks } = await import("../../drizzle/schema");
      const [link] = await db.select({ id: nbiLinks.id }).from(nbiLinks).where(and(
        eq(nbiLinks.id, input.linkId), eq(nbiLinks.ownerId, ctx.user.id), eq(nbiLinks.bookingId, input.bookingId), eq(nbiLinks.state, "nbi_cancelled"),
      )).limit(1);
      if (!link) throw new TRPCError({ code: "BAD_REQUEST", message: "That booking isn't marked as cancelled in Now Book It." });
      // Released inside the event's run, which first looks for the booking
      // in case Now Book It moved it to another day rather than cancelled it.
      return sendEventNow(ctx.user.id, input.bookingId, { sendAgain: link.id });
    }),
});
