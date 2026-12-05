/**
 * The owner's Now Book It connection row (nbi_connections), its encrypted
 * key, and the plain-language words the owner sees about it.
 */
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "../db";
import { nbiConnections, type NbiConnection } from "../../drizzle/schema";
import { open, seal, UNREADABLE_KEY_MESSAGE } from "./secretBox";
import {
  createPlatformClient, defaultNbiLimiter, NbiError, originOptionsFromEnv, resolveNbiOrigin, type NbiRateLimiter, type NbiTransport, type PlatformClient, type WebhooksProbe,
} from "./platformClient";
import type { NbiEnv } from "./types";
import { createPosClient, isKeyProblem, posOriginOptionsFromEnv, resolvePosOrigin, type PosClient } from "./posClient";

export type NbiMode = "off" | "preview" | "live";
/** platform: the newer API (venue ID + key from Organisation settings).
 *  pos: the older POS API Function Tracker uses (key from Dashboard →
 *  Integrations, "POS Vendor Name"). */
export type NbiKind = "platform" | "pos";
export function connectionKind(row: Pick<NbiConnection, "kind"> | null | undefined): NbiKind {
  return row?.kind === "pos" ? "pos" : "platform";
}
export type NbiStatus = "not_set" | "untested" | "ok" | "auth_failed" | "not_found" | "unreachable" | "error" | "key_unreadable";

// ─── Test hooks ──────────────────────────────────────────────────────────────
// Tests swap in the fake's in-process transport and turn pacing off. Nothing
// else sets these.
let transportOverride: NbiTransport | null = null;
let posTransportOverride: NbiTransport | null = null;
let limiterOverride: NbiRateLimiter | null | undefined = undefined;
export function __setNbiTransportForTests(t: NbiTransport | null) { transportOverride = t; }
export function __setPosTransportForTests(t: NbiTransport | null) { posTransportOverride = t; }
export function __setNbiLimiterForTests(l: NbiRateLimiter | null | undefined) { limiterOverride = l; }

// ─── Rows ────────────────────────────────────────────────────────────────────

export async function getConnectionRow(ownerId: number): Promise<NbiConnection | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(nbiConnections).where(eq(nbiConnections.ownerId, ownerId)).limit(1);
  return rows[0] ?? null;
}

/** Insert or update the owner's row. */
export async function saveConnection(ownerId: number, patch: Partial<Omit<NbiConnection, "id" | "ownerId" | "createdAt">>): Promise<NbiConnection> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const values = { ...patch, updatedAt: new Date() };
  const [row] = await db.insert(nbiConnections).values({ ownerId, ...values })
    .onConflictDoUpdate({ target: nbiConnections.ownerId, set: values })
    .returning();
  return row;
}

/**
 * Save what a check of Now Book It found, but only onto the connection that
 * was checked: the same venue, system and key. A check takes seconds, and the
 * owner may change the venue, or replace or remove the key, meanwhile; the
 * old venue's areas, statuses or "ok" must not land on the new one. Null when
 * the connection changed, and nothing was saved.
 * (apiKeySetAt, not apiKeyEnc: reading the key can seal it again.)
 */
export async function saveConnectionIfUnchanged(
  checked: Pick<NbiConnection, "ownerId" | "venueId" | "env" | "apiKeySetAt"> & { kind?: string },
  patch: Partial<Omit<NbiConnection, "id" | "ownerId" | "createdAt">>,
): Promise<NbiConnection | null> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [row] = await db.update(nbiConnections).set({ ...patch, updatedAt: new Date() })
    .where(and(
      eq(nbiConnections.ownerId, checked.ownerId),
      checked.venueId === null ? isNull(nbiConnections.venueId) : eq(nbiConnections.venueId, checked.venueId),
      eq(nbiConnections.env, checked.env),
      eq(nbiConnections.kind, checked.kind === "pos" ? "pos" : "platform"),
      checked.apiKeySetAt === null ? isNull(nbiConnections.apiKeySetAt) : eq(nbiConnections.apiKeySetAt, checked.apiKeySetAt),
    ))
    .returning();
  return row ?? null;
}

/** Which Now Book It system and venue the connection points at ("uat:1001").
 *  Area choices are stamped with it (nbi_area_mappings.connectionKey); a
 *  choice made for another venue or system is never sent. */
export function nbiConnectionKey(row: (Pick<NbiConnection, "env" | "venueId"> & { kind?: string | null }) | null | undefined): string | null {
  // A POS key belongs to one venue and Now Book It doesn't say which, so the
  // venue is told apart by its areas (posRouter.ts posVenueCheck): a key for
  // another venue gets a new tag (kept in venueId), and with it a new key.
  if (row?.kind === "pos") return posConnectionKey(row.env, row.venueId);
  if (!row?.venueId) return null;
  return `${row.env === "uat" ? "uat" : "production"}:${row.venueId}`;
}

/** "pos:production" (the first venue) or "pos:production:<tag>". */
export function posConnectionKey(env: string | null | undefined, tag: string | null | undefined): string {
  const base = `pos:${env === "uat" ? "uat" : "production"}`;
  return tag ? `${base}:${tag}` : base;
}

/** The venue tag in a POS connection key ("" for the first venue), or null
 *  when the key is for another system or isn't a POS key. */
export function posVenueTagOf(key: string, env: string | null | undefined): string | null {
  const base = posConnectionKey(env, null);
  if (key === base) return "";
  return key.startsWith(`${base}:`) ? key.slice(base.length + 1) : null;
}

/** The venue and system a connection key names, for the owner to read. */
export function parseConnectionKey(key: string | null | undefined): { env: "production" | "uat"; venueId: string } | null {
  const m = /^(production|uat):(.+)$/.exec(key ?? "");
  return m ? { env: m[1] as "production" | "uat", venueId: m[2] } : null;
}

/** Binds the sealed key to its owner, so it can't be moved to another row. */
export function apiKeyContext(ownerId: number): string {
  return `nbi-api-key:owner:${ownerId}`;
}

export function sealApiKey(ownerId: number, apiKey: string): string {
  return seal(apiKey, apiKeyContext(ownerId));
}

/** The saved key in clear, or null when there is none or it can't be read.
 *  A key sealed with an older master key is sealed again with the current one. */
export async function readApiKey(row: NbiConnection): Promise<{ key: string | null; unreadable: boolean }> {
  if (!row.apiKeyEnc) return { key: null, unreadable: false };
  const opened = open(row.apiKeyEnc, apiKeyContext(row.ownerId));
  if (!opened.ok) return { key: null, unreadable: true };
  if (opened.stale) {
    try {
      // Only while the row still holds the key just read: a key replaced or
      // removed meanwhile must not be written back over, or brought back.
      const db = await getDb();
      if (db) {
        await db.update(nbiConnections)
          .set({ apiKeyEnc: sealApiKey(row.ownerId, opened.value), updatedAt: new Date() })
          .where(and(eq(nbiConnections.ownerId, row.ownerId), eq(nbiConnections.apiKeyEnc, row.apiKeyEnc)));
      }
    } catch { /* keep the old sealing; it still opens */ }
  }
  return { key: opened.value, unreadable: false };
}

export function clientFor(row: Pick<NbiConnection, "env" | "venueId">, apiKey: string, opts: { readOnly?: boolean } = {}): PlatformClient {
  return createPlatformClient({
    env: (row.env === "uat" ? "uat" : "production") as NbiEnv,
    venueId: row.venueId ?? "",
    apiKey,
    readOnly: !!opts.readOnly,
    ...(transportOverride ? { transport: transportOverride } : {}),
    limiter: limiterOverride === undefined ? defaultNbiLimiter : limiterOverride,
  });
}

export function posClientFor(row: Pick<NbiConnection, "env">, apiKey: string, opts: { readOnly?: boolean } = {}): PosClient {
  return createPosClient({
    env: (row.env === "uat" ? "uat" : "production") as NbiEnv,
    apiKey,
    readOnly: !!opts.readOnly,
    ...(posTransportOverride ? { transport: posTransportOverride } : {}),
    limiter: limiterOverride === undefined ? defaultNbiLimiter : limiterOverride,
  });
}

/** The POS connection: a local test copy (NBI_POS_BASE_URL), or why this
 *  server may not contact Now Book It at all. */
export function usingLocalPosServer(): boolean {
  try { return resolvePosOrigin("uat").local; } catch { return false; }
}
export function posReachProblem(): NbiReachProblem | null {
  const opts = posOriginOptionsFromEnv();
  try { resolvePosOrigin("uat", opts); return null; } catch { return opts.override.trim() ? "bad_override" : "real_hosts_refused"; }
}

/** What a failed call on the POS connection means, in plain words. */
export function describePosFailure(e: unknown): { status: NbiStatus; message: string } {
  if (!(e instanceof NbiError)) {
    return { status: "error", message: "Something went wrong while checking Now Book It. Try again in a few minutes." };
  }
  if (isKeyProblem(e)) {
    return { status: "auth_failed", message: "Now Book It didn't accept this key. In Now Book It, open the Dashboard → Integrations, make a key (POS Vendor Name: VenueFlow), copy it with the copy button and paste the whole key here." };
  }
  if (e.kind === "not_found") return { status: "error", message: `Now Book It couldn't find it${e.detail ? `: ${e.detail}` : ""}.` };
  return describeFailure(e, null);
}

/** True when a valid NBI_PLATFORM_BASE_URL points requests at a local test
 *  copy. An override that isn't allowed doesn't count: every call fails. */
export function usingLocalTestServer(): boolean {
  try { return resolveNbiOrigin("uat").local; } catch { return false; }
}

/** Why this server may not contact Now Book It at all, or null when it may.
 *  "bad_override": NBI_PLATFORM_BASE_URL is set, but not to a local test
 *  copy, so it is refused (even on the hosted server).
 *  "real_hosts_refused": not the hosted server, and no local test copy. */
export type NbiReachProblem = "bad_override" | "real_hosts_refused";
export function nbiReachProblem(): NbiReachProblem | null {
  const opts = originOptionsFromEnv();
  try { resolveNbiOrigin("uat", opts); return null; } catch { return opts.override.trim() ? "bad_override" : "real_hosts_refused"; }
}

/** False when this server may not contact Now Book It at all. */
export function canReachNbi(): boolean {
  return nbiReachProblem() === null;
}

// ─── Words for the owner ─────────────────────────────────────────────────────

export { UNREADABLE_KEY_MESSAGE };

/** What a failed call means for the connection, in plain words. */
export function describeFailure(e: unknown, venueId: string | null): { status: NbiStatus; message: string } {
  const venue = venueId ? `venue ${venueId}` : "this venue";
  if (!(e instanceof NbiError)) {
    return { status: "error", message: "Something went wrong while checking Now Book It. Try again in a few minutes." };
  }
  const ref = e.requestId ? ` (Now Book It reference ${e.requestId})` : "";
  switch (e.kind) {
    case "auth":
      return { status: "auth_failed", message: `Now Book It didn't accept this key for ${venue}. Check the venue ID, that the key was made for this venue, and that "Reservations" was ticked when the key was made. If it still fails, create a new key in Now Book It and paste it here.` };
    case "permission":
      return { status: "auth_failed", message: `This key isn't allowed to do that in Now Book It. Make a new key with "Reservations" ticked.` };
    case "not_found":
      return { status: "not_found", message: `Now Book It doesn't know ${venue}. Check the venue ID.` };
    case "rate_limited":
      // No HTTP status: VenueFlow's own pacing said wait, not Now Book It.
      return e.status === null
        ? { status: "error", message: "VenueFlow is spacing out its requests to Now Book It. Try again in a minute." }
        : { status: "error", message: "Now Book It asked VenueFlow to slow down. Try again in a minute." };
    case "timeout":
    case "unreachable":
      return { status: "unreachable", message: "VenueFlow couldn't reach Now Book It just now. Try again in a few minutes." };
    case "server":
      return { status: "error", message: `Now Book It had a problem on their side${ref}. Try again later.` };
    case "config":
      return { status: "error", message: e.message };
    default: {
      // Saved as the status message (500 characters at most): Now Book It's
      // words are cut short so its reference still fits.
      const detail = e.detail && e.detail.length > 300 ? `${e.detail.slice(0, 300).trimEnd()}…` : e.detail;
      return { status: "error", message: `Now Book It refused the check${detail ? `: ${detail}` : ""}${ref}.` };
    }
  }
}

/** What the updates (webhooks) check found, in plain words. */
export function describeWebhooks(state: WebhooksProbe | string | null | undefined): string | null {
  switch (state) {
    case "on":
      return "Now Book It has switched on updates (webhooks) for your organisation. VenueFlow will use them in a later update.";
    case "off":
      return "Now Book It hasn't switched updates on yet, so changes made in Now Book It won't come back to VenueFlow. Email Now Book It and ask them to switch on webhooks for your organisation.";
    case "no_permission":
      return "This key isn't allowed to manage updates (webhooks). If Now Book It has switched them on, ask them to add the webhooks permission to your key.";
    case "unknown":
      return "VenueFlow couldn't check updates (webhooks) just now.";
    default:
      return null;
  }
}

/** Minutes from the venue's "Buffer time" setting ("30 minutes", "1 hour",
 *  "None"), used to pre-fill set-up and pack-down. */
export function parseBufferMinutes(label: string | null | undefined): number {
  const s = (label ?? "").trim().toLowerCase();
  if (!s || s === "none") return 0;
  const m = /^(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|h)\b/.exec(s);
  if (!m) return 0;
  const n = Number(m[1]);
  const mins = m[2].startsWith("h") ? n * 60 : n;
  return Math.max(0, Math.min(480, Math.round(mins)));
}
