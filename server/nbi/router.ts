/**
 * Settings → Integrations → Now Book It (new connection): the venue's
 * platform API key, the connection check, the venue's areas, which area each
 * VenueFlow space goes to, and the Off / Preview only switch.
 *
 * Owner only, for reads as well as changes: the key acts on the venue's real
 * diary. Staff logins are also refused by the "nbi." read prefix (trpc.ts).
 * The key is never sent back to the browser — only its last 4 characters.
 *
 * Rules for whatever plans or sends events (the next update), set here:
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
import { and, eq, inArray, sql } from "drizzle-orm";
import { protectedProcedure, router, isAccountManager } from "../_core/trpc";
import { getDb, getEventSpaces, getVenueSettings } from "../db";
import { eventSpaces, nbiAreaMappings, nbiConnections, type NbiConnection } from "../../drizzle/schema";
import { currentKeyId, open, SecretBoxConfigError } from "./secretBox";
import { NBI_VENUE_ID_RE, probeWebhooks } from "./platformClient";
import {
  catalogStatuses, catalogTags, defaultConfirmedStatusId, readCatalog, scanCatalog, scanStart, venueToday, type CatalogStatus, type NbiCatalog,
} from "./catalog";
import {
  apiKeyContext, canReachNbi, clientFor, describeFailure, describeWebhooks, getConnectionRow, nbiConnectionKey, nbiReachProblem, parseBufferMinutes,
  parseConnectionKey, readApiKey, saveConnection, saveConnectionIfUnchanged, sealApiKey, UNREADABLE_KEY_MESSAGE, usingLocalTestServer, type NbiMode, type NbiStatus,
} from "./connection";

export const NBI_OWNER_ONLY = "Only the venue owner can set up the Now Book It connection.";
export const LIVE_NOT_YET = "Sending for real comes in the next update.";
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
  return {
    mode: ((row?.mode as NbiMode) ?? "off"),
    env: (row?.env === "uat" ? "uat" : "production") as "production" | "uat",
    venueId: row?.venueId ?? null,
    keySaved: !!row?.apiKeyEnc,
    apiKeyLast4: row?.apiKeyLast4 ?? null,
    apiKeySetAt: row?.apiKeySetAt ?? null,
    status,
    statusMessage: unreadable ? UNREADABLE_KEY_MESSAGE : (row?.statusMessage ?? null),
    lastTestedAt: row?.lastTestedAt ?? null,
    webhooksStatus: row?.webhooksStatus ?? null,
    webhooksMessage: describeWebhooks(row?.webhooksStatus),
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
    localTestServer: usingLocalTestServer(),
    /** False on a copy of VenueFlow that may not contact Now Book It at all
     *  (not the hosted server, and no local test copy). */
    canReachNbi: canReachNbi(),
    /** Why not: "bad_override" (NBI_PLATFORM_BASE_URL set to an address
     *  VenueFlow won't use) or "real_hosts_refused" (not the hosted server). */
    reachProblem: nbiReachProblem(),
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

export const nbiRouter = router({
  getConnection: ownerProcedure.query(async ({ ctx }) => connectionView(await getConnectionRow(ctx.user.id))),

  saveKey: ownerProcedure
    .input(z.object({
      // Not "." or "..": in the address they would send the key to another endpoint.
      venueId: z.string().trim().min(1, "Enter your Now Book It venue ID.").max(100, "That venue ID is too long.")
        .regex(NBI_VENUE_ID_RE, "use the venue ID exactly as Now Book It shows it (letters and numbers, no spaces)"),
      apiKey: z.preprocess(blankToUndefined, z.string().trim().max(500, "That key is too long.")
        .regex(/^[\x21-\x7e]{8,}$/, "paste the whole key exactly as Now Book It showed it, with no spaces").optional()),
      env: z.enum(["production", "uat"]),
    }))
    .mutation(async ({ ctx, input }) => {
      const ownerId = ctx.user.id;
      const row = await getConnectionRow(ownerId);
      if (!input.apiKey && !row?.apiKeyEnc) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Paste your Now Book It API key." });
      }
      const venueChanged = !row || row.venueId !== input.venueId || row.env !== input.env;
      const patch: Parameters<typeof saveConnection>[1] = { venueId: input.venueId, env: input.env };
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
        // Areas, statuses and tags belong to the old venue or system.
        patch.catalog = null;
        patch.catalogFetchedAt = null;
        patch.confirmedStatusId = null;
        patch.functionTagId = null;
        patch.mode = "off";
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

  testConnection: ownerProcedure.mutation(async ({ ctx }) => {
    const ownerId = ctx.user.id;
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
    const mappings = db ? await db.select().from(nbiAreaMappings).where(eq(nbiAreaMappings.ownerId, ownerId)) : [];
    const catalog = readCatalog(row?.catalog);
    const active = new Set(spaces.map(s => s.id));
    const currentKey = nbiConnectionKey(row);
    return {
      /** The venue and system these choices are listed for. Sent back with
       *  saveMappings, so choices made for one venue are never saved for
       *  another that was connected meanwhile. */
      connectionKey: currentKey,
      spaces: spaces
        .map(s => ({ id: s.id, name: s.name, maxCapacity: s.maxCapacity ?? null }))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" })),
      mappings: mappings.map(m => ({
        spaceId: m.spaceId, spaceName: m.spaceName, sectionId: m.sectionId, sectionName: m.sectionName,
        serviceId: m.serviceId, serviceName: m.serviceName, keepClear: m.keepClear,
        setupMinutes: m.setupMinutes, packdownMinutes: m.packdownMinutes, includeDiaryOnlyTables: m.includeDiaryOnlyTables,
        /** Chosen for a different Now Book It venue or system than the one
         *  connected now: shown for the owner to check, never sent. */
        stale: !!currentKey && m.connectionKey !== currentKey,
        chosenFor: parseConnectionKey(m.connectionKey),
      })),
      sections: catalog.sections,
      services: catalog.services,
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
      const toInsert = input.rows.filter(r => r.sectionId).map(r => ({
        ownerId,
        spaceId: r.spaceId,
        spaceName: names.get(r.spaceId)!,
        connectionKey,
        sectionId: r.sectionId!,
        sectionName: sectionName(r.spaceId, r.sectionId!),
        serviceId: r.serviceId ?? null,
        serviceName: serviceName(r.spaceId, r.serviceId),
        keepClear: r.keepClear,
        // Extra time only widens the keep-clear check, so it means nothing
        // without it.
        setupMinutes: r.keepClear ? r.setupMinutes : 0,
        packdownMinutes: r.keepClear ? r.packdownMinutes : 0,
        includeDiaryOnlyTables: r.includeDiaryOnlyTables,
      }));
      await db.transaction(async (tx) => {
        // A venue change saved since the check above waits for this, or wins.
        const [locked] = await tx.select({ env: nbiConnections.env, venueId: nbiConnections.venueId }).from(nbiConnections)
          .where(eq(nbiConnections.ownerId, ownerId)).for("update");
        if (nbiConnectionKey(locked) !== connectionKey) throw new TRPCError({ code: "CONFLICT", message: AREAS_VENUE_CHANGED });
        await tx.delete(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, ownerId), inArray(nbiAreaMappings.spaceId, ids)));
        if (toInsert.length) await tx.insert(nbiAreaMappings).values(toInsert);
      });
      return { saved: toInsert.length };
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
      return connectionView(await saveConnection(ownerId, patch));
    }),

  setMode: ownerProcedure
    .input(z.object({ mode: z.enum(["off", "preview", "live"]) }))
    .mutation(async ({ ctx, input }) => {
      const ownerId = ctx.user.id;
      if (input.mode === "live") throw new TRPCError({ code: "BAD_REQUEST", message: LIVE_NOT_YET });
      const row = await getConnectionRow(ownerId);
      if (input.mode === "off") {
        if (!row) return connectionView(null);
        return connectionView(await saveConnection(ownerId, { mode: "off" }));
      }
      if (!row?.apiKeyEnc || !row.venueId || keyUnreadable(row) || row.status !== "ok") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Test the connection first: Preview only needs a working connection to Now Book It." });
      }
      return connectionView(await saveConnection(ownerId, { mode: "preview" }));
    }),
});
