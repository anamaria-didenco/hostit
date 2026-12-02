/**
 * Background work for Now Book It (registered in server/backgroundJobs.ts):
 *
 * - nbi-queue, every minute: works out each queued event (reconcile.ts).
 *   A failure waits 1, 5, 15 minutes, 1 hour, 6 hours; after that the event
 *   stays queued and is tried once a day until it goes through (sooner if it
 *   changes), and the owner gets one alert.
 * - nbi-daily-sweep, once a day: every event with a booking in Now Book It
 *   (or waiting to be sent) in the next 90 days is read back from Now Book
 *   It (a change or cancellation there raises an alert; VenueFlow's event is
 *   never edited), keep-clear areas are checked, and events waiting until Now
 *   Book It takes bookings that far ahead are sent when it does. Confirmed
 *   enquiries that have no event yet raise a to-do. Events confirmed before
 *   "Send for real" was turned on are never sent by themselves (plan.ts):
 *   the owner sends them with "Send existing events" or "Send now".
 * - nbi-area-check, every hour: keep-clear areas again about a day before.
 */
import { and, eq, gte, inArray, isNull, lte, ne, notExists, or, sql, lt } from "drizzle-orm";
import { getDb } from "../db";
import { bookings, leads, nbiConnections, nbiLinks } from "../../drizzle/schema";
import { backgroundJobsRunning, onAfterChange, registerJob, runJob } from "../jobs";
import { withKeyedLock } from "../keyedLock";
import { backoffMs, claimDue, enqueueBookings, finishClaim, retryClaim, type Claimed } from "./queue";
import { midSentence, reconcileBooking, type ReconcileOptions, type ReconcileResult } from "./reconcile";
import { nbiConnectionKey } from "./connection";
import { pruneSyncLog } from "./syncLog";
import { eventName, NBI_ALERT_KINDS, raiseNbiAlert, settleNbiAlert } from "./alerts";
import { dayLabel, localStamp, safeTz } from "./plan";
import { getVenueSettings } from "../db";

export const MAX_QUEUE_ATTEMPTS = 6;
const HORIZON_DAYS = 90;
const DAY_MS = 86_400_000;

/** One event at a time per event (in this process); the partial unique
 *  index on nbi_links guards across processes. */
export function reconcileLocked(ownerId: number, bookingId: number, opts: ReconcileOptions = {}): Promise<ReconcileResult> {
  return withKeyedLock(`nbi:${ownerId}:${bookingId}`, () => reconcileBooking(ownerId, bookingId, opts));
}

/** The one alert for an event the queue keeps failing on, per change. */
function gaveUpParts(row: Claimed) {
  return [row.bookingId, "gave_up", row.requestedAt ? new Date(row.requestedAt).getTime() : null] as const;
}

export async function processNbiQueue(opts: { limit?: number; now?: Date; ownerId?: number } = {}): Promise<{ done: number; retried: number; paused: number; daily: number }> {
  const now = opts.now ?? new Date();
  const out = { done: 0, retried: 0, paused: 0, daily: 0 };
  const rows = await claimDue(opts.limit ?? 20, now, opts.ownerId);
  for (const row of rows) {
    try {
      const r = await reconcileLocked(row.ownerId, row.bookingId);
      if (r.outcome === "retry") {
        if (row.attempts + 1 >= MAX_QUEUE_ATTEMPTS) {
          // About 7 hours of failures: keep it, and try once a day until it
          // goes through (a change to the event tries again at once).
          await retryClaim(row, new Date(Math.max(r.retryAt?.getTime() ?? 0, now.getTime() + DAY_MS)));
          out.daily++;
          const cancelling = r.plan?.kind === "cancel";
          const who = midSentence(r.who ?? "A function");
          const why = r.message ?? "Now Book It didn't answer.";
          const where = r.where ? `\n\nIts booking in Now Book It: ${r.where}.` : "";
          await raiseNbiAlert(row.ownerId, cancelling ? {
            kind: NBI_ALERT_KINDS.cancelByHand,
            title: `VenueFlow couldn't cancel ${who}'s booking in Now Book It yet`,
            body: `${why}${where}\n\nThe function is ${r.plan?.reason === "deleted" ? "deleted" : "cancelled"} in VenueFlow. VenueFlow keeps trying once a day. So its tables aren't held meanwhile, cancel the booking in Now Book It yourself.`,
            // A deleted event's page is gone.
            bookingId: r.plan?.reason === "deleted" ? null : row.bookingId,
            dedupe: [...gaveUpParts(row)],
          } : {
            kind: NBI_ALERT_KINDS.conflict,
            title: `VenueFlow couldn't update Now Book It for ${who} after several tries`,
            body: `${why}${where}\n\nVenueFlow keeps trying once a day, and straight away when the event changes. If Now Book It is down for long, check the booking there.`,
            bookingId: row.bookingId,
            dedupe: [...gaveUpParts(row)],
          });
          continue;
        }
        const at = new Date(Math.max(r.retryAt?.getTime() ?? 0, now.getTime() + backoffMs(row.attempts)));
        await retryClaim(row, at);
        out.retried++;
      } else if (r.outcome === "paused" || r.writesPaused) {
        // Bad key, broken connection, or writes stopped on this server: keep
        // it queued, so it goes out once sending works again. Waiting like
        // this isn't a failed try.
        await retryClaim(row, new Date(now.getTime() + 15 * 60_000), { countTry: false });
        out.paused++;
      } else {
        await finishClaim(row);
        out.done++;
        // It went through in the end: the "couldn't" alert has done its job.
        if (row.attempts + 1 >= MAX_QUEUE_ATTEMPTS) {
          await settleNbiAlert(row.ownerId, NBI_ALERT_KINDS.conflict, ...gaveUpParts(row));
          await settleNbiAlert(row.ownerId, NBI_ALERT_KINDS.cancelByHand, ...gaveUpParts(row));
        }
      }
    } catch (err) {
      console.error(`[nbi] queue: event ${row.bookingId} of owner ${row.ownerId} failed:`, err);
      await retryClaim(row, new Date(now.getTime() + backoffMs(row.attempts)));
      out.retried++;
    }
  }
  return out;
}

/** Events to look at again for one connection: those with a booking in Now
 *  Book It (or waiting to be sent), from yesterday to 90 days ahead; every
 *  one waiting until Now Book It takes bookings that far ahead, however far
 *  ahead (its day may have come, or the limit changed); and deleted events
 *  that still have one. */
async function sweepBookingIds(ownerId: number, connectionKey: string, now: Date): Promise<number[]> {
  const db = (await getDb())!;
  const rows = await db.selectDistinct({ bookingId: nbiLinks.bookingId, eventDate: bookings.eventDate, state: nbiLinks.state, sendFrom: nbiLinks.sendFrom }).from(nbiLinks)
    .leftJoin(bookings, and(eq(bookings.id, nbiLinks.bookingId), eq(bookings.ownerId, nbiLinks.ownerId)))
    .where(and(eq(nbiLinks.ownerId, ownerId), eq(nbiLinks.connectionKey, connectionKey), inArray(nbiLinks.state, ["pending", "live"])));
  const from = now.getTime() - 86_400_000;
  const to = now.getTime() + HORIZON_DAYS * 86_400_000;
  // Waiting ones cost nothing while the limit is fresh, and one read once
  // it is a day old (reconcile.ts create()).
  const due = (r: { state: string; sendFrom: string | null }) => r.state === "pending" && !!r.sendFrom;
  return [...new Set(rows.filter(r => !r.eventDate || due(r) || (new Date(r.eventDate).getTime() >= from && new Date(r.eventDate).getTime() <= to)).map(r => r.bookingId))];
}

/** Confirmed enquiries with a date in the next 90 days and no event yet:
 *  nothing can be sent until the event exists. */
async function bookedLeadsWithoutEvents(ownerId: number, now: Date) {
  const db = (await getDb())!;
  return db.select({ id: leads.id, firstName: leads.firstName, eventDate: leads.eventDate }).from(leads).where(and(
    eq(leads.ownerId, ownerId),
    inArray(leads.status, ["booked", "confirmed"]),
    gte(leads.eventDate, now),
    lte(leads.eventDate, new Date(now.getTime() + HORIZON_DAYS * 86_400_000)),
    notExists(db.select({ one: sql`1` }).from(bookings).where(and(eq(bookings.leadId, leads.id), eq(bookings.ownerId, ownerId), ne(bookings.status, "cancelled")))),
  ));
}

export async function nbiDailySweep(opts: { now?: Date; ownerId?: number } = {}): Promise<{ events: number; leadsWithoutEvents: number }> {
  const now = opts.now ?? new Date();
  const db = await getDb();
  if (!db) return { events: 0, leadsWithoutEvents: 0 };
  const conns = await db.select().from(nbiConnections)
    .where(and(ne(nbiConnections.mode, "off"), eq(nbiConnections.status, "ok"), opts.ownerId !== undefined ? eq(nbiConnections.ownerId, opts.ownerId) : undefined));
  const out = { events: 0, leadsWithoutEvents: 0 };
  for (const conn of conns) {
    const key = nbiConnectionKey(conn);
    if (!key) continue;
    for (const id of await sweepBookingIds(conn.ownerId, key, now)) {
      try {
        const r = await reconcileLocked(conn.ownerId, id, { checkDrift: true, checkAreas: true, now });
        out.events++;
        if (r.outcome === "retry") await enqueueBookings(conn.ownerId, [id], "retry");
        if (r.outcome === "paused") break;
      } catch (err) {
        console.error(`[nbi] daily sweep: event ${id} of owner ${conn.ownerId} failed:`, err);
      }
    }
    if (conn.mode === "live") {
      const tz = safeTz((await getVenueSettings(conn.ownerId))?.timezone);
      for (const lead of await bookedLeadsWithoutEvents(conn.ownerId, now)) {
        out.leadsWithoutEvents++;
        const day = lead.eventDate ? dayLabel(localStamp(new Date(lead.eventDate), tz).slice(0, 10)) : null;
        await raiseNbiAlert(conn.ownerId, {
          kind: NBI_ALERT_KINDS.needsMapping,
          title: `${eventName(lead.firstName)}${day ? ` (${day})` : ""} isn't in Now Book It yet`,
          body: "This enquiry is confirmed, but its event hasn't been made in VenueFlow yet, so there's nothing to send to Now Book It.\n\nWhat to do: open the enquiry and then its event once. VenueFlow makes the event and sends it.",
          leadId: lead.id,
          dedupe: [lead.id, "no_event"],
        });
      }
    }
  }
  await pruneSyncLog(now);
  return out;
}

/** Keep-clear areas again about a day before the event. */
export async function nbiAreaCheckSoon(opts: { now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const db = await getDb();
  if (!db) return 0;
  const rows = await db.selectDistinct({ ownerId: nbiLinks.ownerId, bookingId: nbiLinks.bookingId }).from(nbiLinks)
    .innerJoin(bookings, and(eq(bookings.id, nbiLinks.bookingId), eq(bookings.ownerId, nbiLinks.ownerId)))
    .innerJoin(nbiConnections, and(eq(nbiConnections.ownerId, nbiLinks.ownerId), eq(nbiConnections.mode, "live"), eq(nbiConnections.status, "ok")))
    .where(and(
      eq(nbiLinks.state, "live"),
      gte(bookings.eventDate, new Date(now.getTime() + 20 * 3600_000)),
      lte(bookings.eventDate, new Date(now.getTime() + 28 * 3600_000)),
      or(isNull(nbiLinks.areaCheckedAt), lt(nbiLinks.areaCheckedAt, new Date(now.getTime() - 12 * 3600_000))),
    ));
  for (const r of rows) {
    try {
      await reconcileLocked(r.ownerId, r.bookingId, { checkAreas: true, now });
    } catch (err) {
      console.error(`[nbi] area check: event ${r.bookingId} failed:`, err);
    }
  }
  return rows.length;
}

let nudgeTimer: ReturnType<typeof setTimeout> | null = null;
/** Work the queue soon after a change, instead of waiting for the minute. */
export function nudgeNbiQueue(): void {
  if (!backgroundJobsRunning() || nudgeTimer) return;
  nudgeTimer = setTimeout(() => { nudgeTimer = null; void runJob("nbi-queue"); }, 2_000);
  nudgeTimer.unref?.();
}

export function registerNbiJobs() {
  onAfterChange(nudgeNbiQueue);
  registerJob("nbi-queue", 60_000, async () => { await processNbiQueue(); }, 30_000);
  registerJob("nbi-area-check", 60 * 60_000, async () => { await nbiAreaCheckSoon(); }, 10 * 60_000);
  registerJob("nbi-daily-sweep", 24 * 60 * 60_000, async () => { await nbiDailySweep(); }, 15 * 60_000);
}
