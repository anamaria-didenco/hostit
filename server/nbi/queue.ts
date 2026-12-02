/**
 * The queue of events to work out again for Now Book It (nbi_queue).
 *
 * Rows come from the bookings trigger (migration 0109) and from code
 * (enqueueBookings). A worker claims due rows with a lease (5 minutes) and
 * never holds a transaction open while it talks to Now Book It. Finishing
 * deletes the row only if its `version` is still the one claimed: a change
 * that arrived mid-run bumped it (and made it due again), so it is worked out
 * again instead of being lost with the finished row (verify-code.md note 11).
 */
import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { nbiConnections, nbiQueue } from "../../drizzle/schema";

export const LEASE_MS = 5 * 60_000;

export type Claimed = { id: number; ownerId: number; bookingId: number; version: number; attempts: number; reason: string | null; requestedAt: Date | null };

/** Queue events for the owner, if the new connection isn't Off. A row
 *  already queued is due at once (or at `at`: a run that has to wait, such
 *  as for a lost answer) with its tries counted afresh, unless `ifAbsent`
 *  (then it is left as it is). */
export async function enqueueBookings(ownerId: number, bookingIds: number[], reason: string, opts: { ifAbsent?: boolean; at?: Date } = {}): Promise<number> {
  const ids = [...new Set(bookingIds.filter(n => Number.isInteger(n) && n > 0))];
  if (ids.length === 0) return 0;
  const db = await getDb();
  if (!db) return 0;
  const [conn] = await db.select({ mode: nbiConnections.mode }).from(nbiConnections).where(eq(nbiConnections.ownerId, ownerId)).limit(1);
  if (!conn || conn.mode === "off") return 0;
  const now = new Date();
  const due = opts.at && opts.at.getTime() > now.getTime() ? opts.at : now;
  const rows = ids.map(bookingId => ({ ownerId, bookingId, reason: reason.slice(0, 40), requestedAt: now, nextAttemptAt: due }));
  if (opts.ifAbsent) {
    await db.insert(nbiQueue).values(rows).onConflictDoNothing({ target: [nbiQueue.ownerId, nbiQueue.bookingId] });
    return ids.length;
  }
  await db.insert(nbiQueue)
    .values(rows)
    .onConflictDoUpdate({
      target: [nbiQueue.ownerId, nbiQueue.bookingId],
      set: {
        version: sql`${nbiQueue.version} + 1`,
        reason: sql`excluded."reason"`,
        requestedAt: sql`excluded."requestedAt"`,
        nextAttemptAt: sql`excluded."nextAttemptAt"`,
        attempts: 0,
      },
    });
  return ids.length;
}

/** Claim up to `limit` due rows. Each is leased for 5 minutes: if this
 *  worker dies, another picks it up after that. A change that arrives while
 *  a row is leased makes it due again, but it isn't taken by a second worker
 *  (two servers overlap during a deploy) until the first lets it go. */
export async function claimDue(limit = 20, now = new Date(), ownerId?: number): Promise<Claimed[]> {
  const db = await getDb();
  if (!db) return [];
  const lease = new Date(now.getTime() + LEASE_MS);
  const due = db.select({ id: nbiQueue.id }).from(nbiQueue)
    .where(and(
      lte(nbiQueue.nextAttemptAt, now),
      or(isNull(nbiQueue.leaseUntil), lt(nbiQueue.leaseUntil, now)),
      ownerId !== undefined ? eq(nbiQueue.ownerId, ownerId) : undefined,
    ))
    .orderBy(asc(nbiQueue.nextAttemptAt), asc(nbiQueue.id))
    .limit(limit)
    .for("update", { skipLocked: true });
  const rows = await db.update(nbiQueue)
    .set({ leaseUntil: lease, nextAttemptAt: lease })
    .where(inArray(nbiQueue.id, due))
    .returning({ id: nbiQueue.id, ownerId: nbiQueue.ownerId, bookingId: nbiQueue.bookingId, version: nbiQueue.version, attempts: nbiQueue.attempts, reason: nbiQueue.reason, requestedAt: nbiQueue.requestedAt });
  return rows;
}

/** Done: delete the row, unless the event changed while it was worked on. */
export async function finishClaim(c: Claimed): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const gone = await db.delete(nbiQueue).where(and(eq(nbiQueue.id, c.id), eq(nbiQueue.version, c.version))).returning({ id: nbiQueue.id });
  if (gone.length === 0) {
    // Changed meanwhile: it is due again already; just drop the lease.
    await db.update(nbiQueue).set({ leaseUntil: null }).where(eq(nbiQueue.id, c.id));
  }
  return gone.length > 0;
}

/** Try again at `at` (a newer change keeps its own, sooner, time).
 *  `countTry: false` for waiting that isn't a failure (sending paused). */
export async function retryClaim(c: Claimed, at: Date, opts: { countTry?: boolean } = {}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(nbiQueue)
    .set({ nextAttemptAt: at, leaseUntil: null, attempts: opts.countTry === false ? sql`${nbiQueue.attempts}` : sql`${nbiQueue.attempts} + 1` })
    .where(and(eq(nbiQueue.id, c.id), eq(nbiQueue.version, c.version)));
  await db.update(nbiQueue).set({ leaseUntil: null }).where(eq(nbiQueue.id, c.id));
}

/** Wait after a failure: 1, 5, 15 minutes, then 1 hour, then 6 hours. */
export function backoffMs(attempts: number): number {
  const steps = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
  return steps[Math.min(Math.max(0, attempts), steps.length - 1)];
}

export async function queueRowsFor(ownerId: number): Promise<{ bookingId: number; version: number; nextAttemptAt: Date }[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select({ bookingId: nbiQueue.bookingId, version: nbiQueue.version, nextAttemptAt: nbiQueue.nextAttemptAt }).from(nbiQueue).where(eq(nbiQueue.ownerId, ownerId));
}

/** Everything queued for an owner goes (the connection was turned off). */
export async function clearQueue(ownerId: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(nbiQueue).where(eq(nbiQueue.ownerId, ownerId));
}
