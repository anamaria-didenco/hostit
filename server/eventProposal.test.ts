/**
 * Which of an enquiry's proposals an event goes by when the booking isn't
 * linked to one (the venue confirmed it itself): the accepted one, else the
 * latest one sent (opened or expired too: an expiry only closes online
 * acceptance). Drafts and declined ones don't count. The BEO's menu packages
 * and the event page's prep list both use it.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EVENT_PROPOSAL_STATUSES, eventProposal, proposalPrepRow } from "../shared/eventProposal";

const p = (id: number, status: string, at: Partial<Record<"sentAt" | "respondedAt" | "createdAt", string>> = {}) => ({ id, status, ...at });

describe("eventProposal", () => {
  it("is null with nothing sent", () => {
    expect(eventProposal([])).toBeNull();
    expect(eventProposal(null)).toBeNull();
    expect(eventProposal([p(1, "draft"), p(2, "declined")])).toBeNull();
  });

  it("an expired proposal still counts: the expiry only closed online acceptance", () => {
    expect(eventProposal([p(1, "draft"), p(2, "declined"), p(3, "expired", { sentAt: "2026-10-01" })])?.id).toBe(3);
    // The latest one sent wins, whichever of them has expired.
    expect(eventProposal([
      p(4, "sent", { sentAt: "2026-09-01" }),
      p(5, "expired", { sentAt: "2026-10-01" }),
    ])?.id).toBe(5);
    expect(eventProposal([
      p(6, "expired", { sentAt: "2026-09-01" }),
      p(7, "viewed", { sentAt: "2026-10-01" }),
    ])?.id).toBe(7);
    // An accepted one still wins.
    expect(eventProposal([
      p(8, "accepted", { sentAt: "2026-08-01", respondedAt: "2026-08-02" }),
      p(9, "expired", { sentAt: "2026-10-01" }),
    ])?.id).toBe(8);
    expect(EVENT_PROPOSAL_STATUSES).toContain("expired");
    expect(EVENT_PROPOSAL_STATUSES).not.toContain("draft");
    expect(EVENT_PROPOSAL_STATUSES).not.toContain("declined");
  });

  it("takes the accepted one over any sent since", () => {
    const list = [
      p(1, "accepted", { sentAt: "2026-10-01", respondedAt: "2026-10-03" }),
      p(2, "sent", { sentAt: "2026-11-01" }),
      p(3, "viewed", { sentAt: "2026-11-02" }),
    ];
    expect(eventProposal(list)?.id).toBe(1);
  });

  it("otherwise the latest sent or opened, by when it was sent", () => {
    // Made first but sent last: it's the latest the client was sent.
    const list = [
      p(1, "viewed", { createdAt: "2026-09-01", sentAt: "2026-11-05" }),
      p(2, "sent", { createdAt: "2026-10-01", sentAt: "2026-10-02" }),
      p(3, "draft", { createdAt: "2026-12-01" }),
    ];
    expect(eventProposal(list)?.id).toBe(1);
  });

  it("the newer of two accepted, and the higher id on a tie", () => {
    expect(eventProposal([
      p(4, "accepted", { respondedAt: "2026-10-03" }),
      p(5, "accepted", { respondedAt: "2026-11-03" }),
    ])?.id).toBe(5);
    expect(eventProposal([p(7, "sent"), p(6, "sent")])?.id).toBe(7);
  });
});

describe("the prep list's Proposal row", () => {
  const label = (s: string) => ({ sent: "Sent", viewed: "Opened", accepted: "Accepted", expired: "Expired", draft: "Draft", declined: "Declined" } as Record<string, string>)[s] ?? s;
  const row = (status: string | null, linked: boolean, eventConfirmed: boolean) =>
    proposalPrepRow(status ? { status } : null, { linked, eventConfirmed }, label);

  it("accepted is done, linked or not", () => {
    expect(row("accepted", true, true)).toEqual({ note: "Accepted", done: true });
    expect(row("accepted", false, false)).toEqual({ note: "Accepted", done: true });
    expect(row(null, true, true)).toEqual({ note: "On file", done: true });
  });

  it("on an event the venue confirmed, one that went out is done, and never reads Expired", () => {
    expect(row("expired", false, true)).toEqual({ note: "Sent · not accepted online", done: true });
    expect(row("sent", false, true)).toEqual({ note: "Sent · not accepted online", done: true });
    expect(row("viewed", false, true)).toEqual({ note: "Opened · not accepted online", done: true });
  });

  it("on an event not confirmed yet, sent and opened wait on the client", () => {
    expect(row("sent", false, false)).toEqual({ note: "Sent", done: false });
    expect(row("viewed", false, false)).toEqual({ note: "Opened", done: false });
    expect(row("expired", false, false)).toEqual({ note: "Expired", done: false });
  });

  it("a draft or declined one is still to do", () => {
    expect(row("draft", false, true)).toEqual({ note: "Draft", done: false });
    expect(row("declined", false, true)).toEqual({ note: "Declined", done: false });
  });
});

describe("the event page's prep list", () => {
  const page = fs.readFileSync(path.resolve(__dirname, "../client/src/pages/EventDetail.tsx"), "utf8");
  it("shows the enquiry's proposal (Sent, Opened, Accepted) when the event isn't linked to one", () => {
    expect(page).toContain("trpc.proposals.byLead.useQuery(");
    expect(page).toContain(": eventProposal(proposalList) ?? proposalList[0] ?? null;");
    expect(page).toContain("const proposalRow = proposalPrepRow(eventsProposal, {");
    expect(page).toContain("eventConfirmed: booking.status === \"confirmed\" || booking.status === \"finished\",");
    expect(page).toContain("}, proposalStatusLabel);");
    expect(page).toContain("note: proposalRow.note,");
    expect(page).toContain("state: proposalRow.done ? \"done\" : \"idle\",");
    // Open goes to that proposal, not a new one.
    expect(page).toContain("const proposalIdToOpen = booking.proposalId ?? eventsProposal?.id ?? null;");
    expect(page).toContain("setLocation(`/proposals/new?proposalId=${proposalIdToOpen}`);");
  });
});
