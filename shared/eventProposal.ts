/**
 * Which of an enquiry's proposals an event goes by when the booking isn't
 * linked to one. bookings.proposalId is set only when the client accepts a
 * proposal online; an event the venue confirmed itself (marked booked, added
 * as Confirmed, imported) has none, though the client may well have been sent
 * a proposal. Then the event goes by the one the client accepted, else the
 * latest one they were sent.
 *
 * "Sent" includes opened and expired. A proposal's expiry only closes online
 * acceptance (the builder sets one 14 days out, and the hourly job marks a
 * sent or opened proposal expired once it passes, booked or not); it says
 * nothing about what the client agreed by email or phone. So an expired
 * proposal still counts, and the latest one sent wins whichever of them has
 * expired. Drafts never went out and declined ones were turned down, so
 * those don't count.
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

/** Went out to the client and wasn't answered: sent, opened or expired. */
export function wentOutUnanswered(status: string | null | undefined): boolean {
  return status === "sent" || status === "viewed" || status === "expired";
}

/** The accepted proposal, else the latest one sent (opened or expired too), else null. */
export function eventProposal<T extends EventProposalCandidate>(list: readonly T[] | null | undefined): T | null {
  const all = [...(list ?? [])];
  return newest(all.filter(p => p.status === "accepted"))
    ?? newest(all.filter(p => wentOutUnanswered(p.status)));
}

/** The statuses eventProposal can pick, for a database filter. */
export const EVENT_PROPOSAL_STATUSES = ["accepted", "sent", "viewed", "expired"] as const;

/**
 * The event page's prep list Proposal row, for the proposal the event goes by
 * (`proposal`, null while the list loads). `label` puts a status in the words
 * the Documents list uses ("Sent", "Opened"...).
 *
 * Done once the client accepted it (online, which links the booking, or an
 * accepted one on the enquiry). On an event the venue has confirmed itself, a
 * proposal that went out is done too: the client's yes came some other way,
 * so the row says it wasn't accepted online rather than "Expired". On an
 * event that isn't confirmed (tentative), sent and opened are waiting on the
 * client, and an expired one can't be accepted until its expiry is moved.
 */
export function proposalPrepRow(
  proposal: { status: string } | null,
  opts: { linked: boolean; eventConfirmed: boolean },
  label: (status: string) => string,
): { note: string; done: boolean } {
  if (opts.linked) return { note: proposal ? label(proposal.status) : "On file", done: true };
  if (!proposal) return { note: "Not started", done: false };
  if (proposal.status === "accepted") return { note: label("accepted"), done: true };
  if (opts.eventConfirmed && wentOutUnanswered(proposal.status)) {
    return { note: `${label(proposal.status === "viewed" ? "viewed" : "sent")} · not accepted online`, done: true };
  }
  return { note: label(proposal.status), done: false };
}
