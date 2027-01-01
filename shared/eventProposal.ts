/**
 * Which of an enquiry's proposals an event goes by when the booking isn't
 * linked to one. bookings.proposalId is set only when the client accepts a
 * proposal online; an event the venue confirmed itself (marked booked, added
 * as Confirmed, imported) has none, though the client may well have been sent
 * a proposal. Then the event goes by the one the client accepted, else the
 * latest one they were sent (sent or opened). Drafts, declined and expired
 * proposals don't count: nothing in them was agreed.
 *
 * Used by the BEO (which menu packages the event bought) and the event page's
 * prep list (the Proposal row).
 */
type When = Date | string | null | undefined;

export type EventProposalCandidate = {
  id: number;
  status: string;
  sentAt?: When;
  respondedAt?: When;
  createdAt?: When;
};

const ms = (d: When) => (d ? new Date(d).getTime() || 0 : 0);

/** Newest first: by when it was answered (accepted), sent or made, then id. */
function newest<T extends EventProposalCandidate>(list: T[]): T | null {
  let best: T | null = null;
  const at = (p: T) => ms(p.respondedAt) || ms(p.sentAt) || ms(p.createdAt);
  for (const p of list) {
    if (!best || at(p) > at(best) || (at(p) === at(best) && p.id > best.id)) best = p;
  }
  return best;
}

/** The accepted proposal, else the latest sent or opened one, else null. */
export function eventProposal<T extends EventProposalCandidate>(list: readonly T[] | null | undefined): T | null {
  const all = [...(list ?? [])];
  return newest(all.filter(p => p.status === "accepted"))
    ?? newest(all.filter(p => p.status === "sent" || p.status === "viewed"));
}

/** The statuses eventProposal can pick, for a database filter. */
export const EVENT_PROPOSAL_STATUSES = ["accepted", "sent", "viewed"] as const;
