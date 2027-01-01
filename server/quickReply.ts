/**
 * What the enquiry list's quick reply needs before it fills a template in:
 * the enquiry's real links ({{proposalLink}}, {{portalLink}}…, as the full
 * email composer has them, except that only a proposal still open for the
 * client counts) and whether its date is actually free.
 *
 * "Free" comes from the same clash check that guards holds and bookings
 * (server/availability.ts): a booking, a live hold or a confirmed enquiry on
 * that date counts. Only a date with nothing on it gets the "Good news, your
 * date is available" reply (client/src/lib/quickReply.ts).
 */
import { TRPCError } from "@trpc/server";
import type { Clash } from "./availability";

export type QuickReplyDate =
  /** The enquiry has no event date. */
  | { state: "none"; summary: null }
  /** Nothing is booked or held on that date. */
  | { state: "free"; summary: null }
  /** The same space (or the enquiry's space) is booked or held then. */
  | { state: "taken"; summary: string }
  /** Something else is on that day, but one side has no space set. */
  | { state: "unsure"; summary: string };

/** Pure: the clash check's answer as the quick reply reads it. */
export function quickReplyDate(hasDate: boolean, clashes: readonly Pick<Clash, "certainty" | "summary">[]): QuickReplyDate {
  if (!hasDate) return { state: "none", summary: null };
  const definite = clashes.find(c => c.certainty === "clash");
  if (definite) return { state: "taken", summary: definite.summary };
  if (clashes.length > 0) return { state: "unsure", summary: clashes[0].summary };
  return { state: "free", summary: null };
}

export async function getQuickReplyContext(ownerId: number, leadId: number) {
  const { getDb, getLeadById } = await import("./db");
  const lead = await getLeadById(leadId, ownerId);
  if (!lead) throw new TRPCError({ code: "NOT_FOUND", message: "Enquiry not found" });
  const { resolveTemplateLinks } = await import("./leadRetention");
  // Only a proposal still open for the client (sent or opened, not declined,
  // accepted or past its expiry; leadRetention.proposalStillOpen): a draft's
  // link would show an unfinished proposal, and a declined one's asks about a
  // proposal they've said no to. "Proposal follow-up" is offered only with a
  // link, and the deposit comes from that same proposal.
  const links = await resolveTemplateLinks(ownerId, lead, { openProposalOnly: true });

  let clashes: Clash[] = [];
  if (lead.eventDate) {
    const { findClashes } = await import("./availability");
    const { clashSpace } = await import("./holds");
    // Its own event (if it has one) never makes its date look taken.
    const db = await getDb();
    let ownBookingId: number | null = null;
    if (db) {
      const { bookings } = await import("../drizzle/schema");
      const { and, eq, ne } = await import("drizzle-orm");
      const [own] = await db.select({ id: bookings.id }).from(bookings)
        .where(and(eq(bookings.ownerId, ownerId), eq(bookings.leadId, lead.id), ne(bookings.status, "cancelled"))).limit(1);
      ownBookingId = own?.id ?? null;
    }
    clashes = await findClashes(ownerId, { ...clashSpace(lead), excludeBookingId: ownBookingId });
  }
  return {
    links: { ...links, holdUntil: links.holdUntil ? links.holdUntil.toISOString() : null },
    /** A proposal is out with the client and still open: the proposal follow-up can be offered. */
    proposalSent: !!links.proposalLink,
    date: quickReplyDate(!!lead.eventDate, clashes),
  };
}
