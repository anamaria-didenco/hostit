/**
 * Shared "does this lead need a follow-up?" logic, so the dashboard count, the
 * server query that lists them, and the client all agree on one rule.
 *
 * A lead needs a follow-up when it's still active (not won/lost/cancelled) and
 * either:
 *  - its follow-up date has arrived/passed ("overdue"), or
 *  - it has no pending follow-up and nothing has happened on it (no activity,
 *    status change or email — `lastActivityAt`) beyond the idle threshold
 *    ("idle", shown as "gone quiet").
 * A lead with a follow-up scheduled in the future is considered handled.
 */
import { dueAfterTrigger, ymdInTz, VENUE_TZ } from "./automatedTasks";

export const IDLE_FOLLOWUP_DAYS = 7;
export const FOLLOWUP_AFTER_QUOTE_DAYS = 3;
/** After a reply, check back this many days later if the client goes quiet. */
export const FOLLOWUP_AFTER_REPLY_DAYS = 3;

// Statuses that take a lead out of the follow-up pipeline.
export const CLOSED_LEAD_STATUSES = ["booked", "confirmed", "finished", "lost", "cancelled"];
const CLOSED_STATUSES = CLOSED_LEAD_STATUSES;

export type FollowUpReason = "overdue" | "idle" | null;

export type LeadFollowUpInput = {
  status?: string | null;
  /** The event date. Once it has passed, chasing the enquiry is pointless. */
  eventDate?: Date | string | number | null;
  followUpDate?: Date | string | number | null;
  lastActivityAt?: Date | string | number | null;
  // Fallbacks for rows read before lastActivityAt existed.
  updatedAt?: Date | string | number | null;
  createdAt?: Date | string | number | null;
};

/** When anything last happened on the lead (falls back for older rows). */
export function leadLastActivityMs(lead: LeadFollowUpInput): number | null {
  return toMs(lead.lastActivityAt) ?? toMs(lead.updatedAt) ?? toMs(lead.createdAt);
}

const toMs = (v: Date | string | number | null | undefined): number | null => {
  if (v == null) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
};

/**
 * An open enquiry whose event date is more than a day behind us. It can't be
 * won any more, so it drops out of follow-ups (and gets offered for closing)
 * instead of sitting in "Gone quiet" for months. The one-day margin means an
 * event later today is never treated as passed, whatever the server's timezone.
 */
export function leadDatePassed(lead: LeadFollowUpInput, nowMs: number = Date.now()): boolean {
  if (CLOSED_STATUSES.includes(lead.status ?? "")) return false;
  const ev = toMs(lead.eventDate);
  return ev != null && ev < nowMs - 86_400_000;
}

export function leadFollowUpState(lead: LeadFollowUpInput, nowMs: number = Date.now()): { needs: boolean; reason: FollowUpReason } {
  const status = lead.status ?? "";
  if (CLOSED_STATUSES.includes(status)) return { needs: false, reason: null };
  if (leadDatePassed(lead, nowMs)) return { needs: false, reason: null };
  const fu = toMs(lead.followUpDate);
  if (fu != null) {
    // A set follow-up date is the explicit signal: due/past = needs it now,
    // future = already handled.
    return fu <= nowMs ? { needs: true, reason: "overdue" } : { needs: false, reason: null };
  }
  const last = leadLastActivityMs(lead);
  if (last != null && nowMs - last > IDLE_FOLLOWUP_DAYS * 86_400_000) {
    return { needs: true, reason: "idle" };
  }
  return { needs: false, reason: null };
}

export function leadNeedsFollowUp(lead: LeadFollowUpInput, nowMs: number = Date.now()): boolean {
  return leadFollowUpState(lead, nowMs).needs;
}

/**
 * Has the follow-up date arrived: is it today or earlier, in the venue's time
 * zone (not the viewer's)? A reply on that day is the follow-up. False with
 * no date.
 */
export function followUpDateArrived(
  followUpDate: Date | string | number | null | undefined,
  nowMs: number,
  tz?: string | null,
): boolean {
  const fu = toMs(followUpDate);
  if (fu == null) return false;
  const zone = tz || VENUE_TZ;
  return ymdInTz(fu, zone) <= ymdInTz(nowMs, zone);
}

/**
 * The follow-up date an enquiry should have once the venue has replied
 * (server/venueReply.ts advanceAfterReply). Returns the new date (epoch ms,
 * noon in the venue's time zone, like every date-only due date), null to
 * clear it, or undefined to leave it as it is.
 *  - Closed or confirmed: left alone.
 *  - A date still to come: left alone (someone chose it).
 *  - A date that has arrived (today or earlier, in the venue's time zone):
 *    the reply was the follow-up, so it moves FOLLOWUP_AFTER_REPLY_DAYS on,
 *    or is cleared when `followUp` is off.
 *  - No date: a first reply (the enquiry was New) gets one when `followUp`
 *    is on; anything else stays without.
 */
export function followUpAfterReply(
  lead: { status?: string | null; followUpDate?: Date | string | number | null },
  nowMs: number,
  opts: { followUp: boolean; tz?: string | null },
): number | null | undefined {
  const status = String(lead.status ?? "").toLowerCase();
  if (CLOSED_STATUSES.includes(status)) return undefined;
  const tz = opts.tz || VENUE_TZ;
  const next = () => dueAfterTrigger(nowMs, FOLLOWUP_AFTER_REPLY_DAYS, tz);
  if (toMs(lead.followUpDate) != null) {
    if (!followUpDateArrived(lead.followUpDate, nowMs, tz)) return undefined;
    return opts.followUp ? next() : null;
  }
  if (status === "new" && opts.followUp) return next();
  return undefined;
}
