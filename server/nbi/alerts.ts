/**
 * Alerts about Now Book It, through notifyVenue (bell + email).
 *
 * Every alert has a dedupe key so a re-run never repeats it. The key holds
 * hashes, never raw Now Book It ids: venue_notifications.dedupeKey is 160
 * characters and an area id alone can be 150, and an insert that's too long
 * is swallowed by notifyVenue, so the alert would silently be lost.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { getDb } from "../db";
import { venueNotifications } from "../../drizzle/schema";
import { notifyVenue, bookingLink } from "../notify";

export const NBI_ALERT_KINDS = {
  /** Now Book It couldn't fit or wouldn't take an event (or a change to it). */
  conflict: "nbi_conflict",
  /** A keep-clear area can still be booked online during an event. */
  areaOpen: "nbi_area_open",
  /** Now Book It refused the API key: sending is paused. */
  auth: "nbi_auth",
  /** An event moved to another day, but its Now Book It booking couldn't. */
  moveFailed: "nbi_move_failed",
  /** An event needs something fixed before it can go to Now Book It. */
  needsMapping: "nbi_needs_mapping",
  /** Someone changed or cancelled an event's booking in Now Book It. */
  changed: "nbi_changed",
  /** A cancelled (or deleted) event still has a booking in Now Book It that
   *  VenueFlow can't cancel: the owner cancels it there. Shown until read,
   *  although the event itself is cancelled. */
  cancelByHand: "nbi_cancel_by_hand",
} as const;
export type NbiAlertKind = (typeof NBI_ALERT_KINDS)[keyof typeof NBI_ALERT_KINDS];

const MAX_KEY = 160;

/** "<kind>:<20 hex>" from any parts. Always well under 160 characters. */
export function nbiDedupeKey(kind: NbiAlertKind, ...parts: (string | number | null | undefined)[]): string {
  const h = createHash("sha1").update(parts.map(p => String(p ?? "")).join("|")).digest("hex").slice(0, 20);
  return `${kind}:${h}`.slice(0, MAX_KEY);
}

export type NbiAlert = {
  kind: NbiAlertKind;
  title: string;
  body: string;
  /** Omit for an event that was deleted (its alerts went with it). */
  bookingId?: number | null;
  leadId?: number | null;
  link?: string | null;
  dedupe: (string | number | null | undefined)[];
};

/**
 * Raise an alert once. When it was raised before: `refresh` brings its
 * title and text up to date (the window or time may have moved), and
 * `reopen` makes it unread again (the problem had gone and is back). Neither
 * sends its email again.
 */
export async function raiseNbiAlert(ownerId: number, a: NbiAlert, opts: { refresh?: boolean; reopen?: boolean } = {}): Promise<{ created: boolean; dedupeKey: string }> {
  const dedupeKey = nbiDedupeKey(a.kind, ...a.dedupe);
  const r = await notifyVenue(ownerId, {
    kind: a.kind,
    title: a.title,
    body: a.body,
    bookingId: a.bookingId ?? null,
    leadId: a.leadId ?? null,
    link: a.link ?? (a.bookingId ? bookingLink(a.bookingId) : null),
    dedupeKey,
  });
  if (!r.created && (opts.refresh || opts.reopen)) {
    try {
      const db = await getDb();
      if (db) {
        await db.update(venueNotifications).set({
          ...(opts.refresh ? { title: a.title.slice(0, 255), body: a.body } : {}),
          ...(opts.reopen ? { readAt: null } : {}),
        }).where(and(eq(venueNotifications.ownerId, ownerId), eq(venueNotifications.dedupeKey, dedupeKey)));
      }
    } catch (err) {
      console.error(`[nbi] couldn't refresh a ${a.kind} alert for owner ${ownerId} (non-fatal):`, err);
    }
  }
  return { created: r.created, dedupeKey };
}

/** Every unread alert of these kinds about one event has been dealt with
 *  (optionally all but the one with `keepKey`): mark them read. */
export async function settleBookingAlerts(ownerId: number, bookingId: number, kinds: NbiAlertKind[], keepKey?: string): Promise<void> {
  try {
    const db = await getDb();
    if (!db || kinds.length === 0) return;
    await db.update(venueNotifications).set({ readAt: new Date() }).where(and(
      eq(venueNotifications.ownerId, ownerId), eq(venueNotifications.bookingId, bookingId),
      inArray(venueNotifications.kind, kinds), isNull(venueNotifications.readAt),
      keepKey ? ne(venueNotifications.dedupeKey, keepKey) : undefined,
    ));
  } catch (err) {
    console.error(`[nbi] couldn't settle alerts for owner ${ownerId} (non-fatal):`, err);
  }
}

/** The problem an alert was about has gone: mark it read so it leaves the
 *  bell and the Overview. */
export async function settleNbiAlert(ownerId: number, kind: NbiAlertKind, ...parts: (string | number | null | undefined)[]): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.update(venueNotifications).set({ readAt: new Date() })
      .where(and(eq(venueNotifications.ownerId, ownerId), eq(venueNotifications.dedupeKey, nbiDedupeKey(kind, ...parts)), isNull(venueNotifications.readAt)));
  } catch (err) {
    console.error(`[nbi] couldn't settle a ${kind} alert for owner ${ownerId} (non-fatal):`, err);
  }
}

/** "Mere's function", for alert titles (the client's first name only). */
export function eventName(firstName: string | null | undefined): string {
  const f = (firstName ?? "").trim().split(/\s+/)[0];
  return f ? `${f}'s function` : "A function";
}
