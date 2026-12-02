/**
 * "Needs reply": a new enquiry nobody at the venue has answered yet — no
 * outbound email, call or status change since it arrived.
 *
 * Separate from `readAt` on purpose: opening a lead clears the unread badge,
 * but looking at an enquiry isn't replying to it. The server stamps
 * `leads.respondedAt` the first time the venue replies (see addLeadActivity in
 * server/db.ts); the venue's automatic "we've got it" email doesn't count.
 *
 * Kept here so the enquiries list and anything built on top of it (e.g.
 * response-time alerts) share one rule.
 */
import { PARTIAL_LEAD_NOTE } from "./leadConstants";
import { CLOSED_LEAD_STATUSES } from "./followUp";

export type LeadNeedsReplyInput = {
  status?: string | null;
  respondedAt?: Date | string | number | null;
  // Speed-to-lead's stamp (server/speedToLead.ts) — either one means replied.
  firstResponseAt?: Date | string | number | null;
  createdAt?: Date | string | number | null;
  internalNotes?: string | null;
};

/**
 * True when the lead is a new enquiry with no reply from the venue yet.
 * Partial leads (visitor left after step 1 of the embed) are excluded unless
 * `includePartial` is set — they didn't finish the enquiry.
 */
export function leadNeedsReply(lead: LeadNeedsReplyInput, opts: { includePartial?: boolean } = {}): boolean {
  if ((lead.status ?? "") !== "new") return false;
  if (lead.respondedAt != null || lead.firstResponseAt != null) return false;
  if (!opts.includePartial && lead.internalNotes === PARTIAL_LEAD_NOTE) return false;
  return true;
}

/** How long (ms) a lead has been waiting for a first reply, or null if it isn't. */
export function leadReplyWaitMs(lead: LeadNeedsReplyInput, nowMs: number = Date.now(), opts: { includePartial?: boolean } = {}): number | null {
  if (!leadNeedsReply(lead, opts)) return null;
  const created = lead.createdAt != null ? new Date(lead.createdAt).getTime() : NaN;
  return Number.isFinite(created) ? Math.max(0, nowMs - created) : null;
}

type TimeLike = Date | string | number | null | undefined;

const timeMs = (v: TimeLike): number | null => {
  if (v == null || v === "") return null;
  const t = v instanceof Date ? v.getTime() : typeof v === "number" ? v : new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
};

/** When each side last spoke on an enquiry. */
export type ReplyTimes = {
  /** The client's latest email to the venue (lead_messages, direction "in"). */
  lastInAt?: TimeLike;
  /** The venue's latest email to the client from VenueFlow ("out"). */
  lastOutAt?: TimeLike;
  /** The venue's latest reply by any route, "Mark as replied" included (leads.lastReplyAt). */
  lastReplyAt?: TimeLike;
};

/**
 * Is the client waiting on the venue? Yes while their latest email is newer
 * than both the venue's latest email and its latest reply by any other route
 * (a phone call, a text, an email from the venue's own inbox, marked with
 * "Mark as replied"). Returns when the client wrote, or null. Equal times
 * count as answered.
 */
export function clientWaitingSince(t: ReplyTimes): Date | null {
  const inAt = timeMs(t.lastInAt);
  if (inAt == null) return null;
  const out = timeMs(t.lastOutAt);
  const reply = timeMs(t.lastReplyAt);
  if (out != null && out >= inAt) return null;
  if (reply != null && reply >= inAt) return null;
  return new Date(inAt);
}

/** What the venue owes this enquiry: its first reply, an answer to the client's email, or nothing. */
export type AwaitingVenue = "first_reply" | "client_wrote" | null;

/**
 * The one "is this enquiry waiting on us?" rule, in the order the enquiry
 * list uses (shared/enquirySignal.ts): confirmed and closed enquiries never
 * wait; an unfinished form doesn't; a client email nobody has answered comes
 * first; otherwise a new enquiry with no reply yet. `clientWroteAt` is the
 * client's latest email when it is still unanswered by email (the server's
 * inbox.replyStatus with direction "in"); the lead's own lastReplyAt is
 * checked here too, so "Mark as replied" clears it as soon as the lead is
 * refreshed.
 */
export function awaitingVenue(
  lead: LeadNeedsReplyInput & { lastReplyAt?: TimeLike },
  clientWroteAt: TimeLike,
  opts: { partial?: boolean } = {},
): AwaitingVenue {
  const status = String(lead.status ?? "").toLowerCase();
  if (CLOSED_LEAD_STATUSES.includes(status)) return null;
  if (opts.partial || lead.internalNotes === PARTIAL_LEAD_NOTE) return null;
  if (clientWaitingSince({ lastInAt: clientWroteAt, lastReplyAt: lead.lastReplyAt })) return "client_wrote";
  if (leadNeedsReply(lead)) return "first_reply";
  return null;
}
