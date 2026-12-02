/**
 * The Now Book It sync log (Settings → Integrations → Now Book It): what
 * VenueFlow sent, or in Preview only what it would have sent. Lines never
 * hold the client's name, email or phone: just the day, the area, guests,
 * times and Now Book It's own references.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, lt, ne } from "drizzle-orm";
import { getDb } from "../db";
import { nbiSyncLog, type NbiSyncLogRow } from "../../drizzle/schema";

export type SyncAction = "create" | "update" | "move" | "cancel" | "adopt" | "check" | "wait" | "skip" | "refused" | "error";
export type SyncOutcome = "ok" | "would" | "failed" | "info";

export type SyncLine = {
  action: SyncAction;
  outcome: SyncOutcome;
  summary: string;
  linkId?: number | null;
  httpStatus?: number | null;
  requestId?: string | null;
};

export async function writeSyncLines(ownerId: number, bookingId: number | null, lines: SyncLine[], opts: { preview?: boolean } = {}): Promise<void> {
  if (lines.length === 0) return;
  const db = await getDb();
  if (!db) return;
  let planHash: string | null = null;
  if (opts.preview) {
    // The same preview again (the queue saw another change that doesn't
    // alter what would be sent) isn't logged twice in a row.
    planHash = createHash("sha256").update(JSON.stringify(lines.map(l => [l.action, l.outcome, l.summary]))).digest("hex");
    if (bookingId !== null) {
      const [last] = await db.select({ planHash: nbiSyncLog.planHash, preview: nbiSyncLog.preview }).from(nbiSyncLog)
        .where(and(eq(nbiSyncLog.ownerId, ownerId), eq(nbiSyncLog.bookingId, bookingId)))
        .orderBy(desc(nbiSyncLog.at), desc(nbiSyncLog.id)).limit(1);
      if (last?.preview && last.planHash === planHash) return;
    }
  }
  const at = new Date();
  await db.insert(nbiSyncLog).values(lines.map(l => ({
    ownerId,
    bookingId,
    linkId: l.linkId ?? null,
    action: l.action,
    outcome: l.outcome,
    preview: !!opts.preview,
    httpStatus: l.httpStatus ?? null,
    requestId: l.requestId ?? null,
    summary: l.summary.slice(0, 500),
    planHash,
    at,
  })));
}

export async function recentSyncLog(ownerId: number, limit = 50): Promise<NbiSyncLogRow[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(nbiSyncLog).where(eq(nbiSyncLog.ownerId, ownerId))
    .orderBy(desc(nbiSyncLog.at), desc(nbiSyncLog.id)).limit(limit);
}

export async function bookingSyncLog(ownerId: number, bookingId: number, limit = 10): Promise<NbiSyncLogRow[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(nbiSyncLog).where(and(eq(nbiSyncLog.ownerId, ownerId), eq(nbiSyncLog.bookingId, bookingId)))
    .orderBy(desc(nbiSyncLog.at), desc(nbiSyncLog.id)).limit(limit);
}

/** The latest line sent for real for one event, or null. `notChecks`:
 *  leaving out what checks found (a keep-clear area, a change made in Now
 *  Book It), which are logged after the rest of a run. */
export async function lastSyncSummary(ownerId: number, bookingId: number, opts: { notChecks?: boolean } = {}): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select({ summary: nbiSyncLog.summary }).from(nbiSyncLog)
    .where(and(eq(nbiSyncLog.ownerId, ownerId), eq(nbiSyncLog.bookingId, bookingId), eq(nbiSyncLog.preview, false), opts.notChecks ? ne(nbiSyncLog.action, "check") : undefined))
    .orderBy(desc(nbiSyncLog.at), desc(nbiSyncLog.id)).limit(1);
  return row?.summary ?? null;
}

/** Lines older than 90 days go. */
export async function pruneSyncLog(now = new Date()): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(nbiSyncLog).where(lt(nbiSyncLog.at, new Date(now.getTime() - 90 * 86_400_000)));
}
