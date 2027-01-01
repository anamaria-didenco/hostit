/**
 * Which of an enquiry's proposals an event goes by when the booking isn't
 * linked to one (the venue confirmed it itself): the accepted one, else the
 * latest one sent or opened. Drafts, declined and expired ones don't count.
 * The BEO's menu packages and the event page's prep list both use it.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { eventProposal } from "../shared/eventProposal";

const p = (id: number, status: string, at: Partial<Record<"sentAt" | "respondedAt" | "createdAt", string>> = {}) => ({ id, status, ...at });

describe("eventProposal", () => {
  it("is null with nothing sent", () => {
    expect(eventProposal([])).toBeNull();
    expect(eventProposal(null)).toBeNull();
    expect(eventProposal([p(1, "draft"), p(2, "declined"), p(3, "expired")])).toBeNull();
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

describe("the event page's prep list", () => {
  const page = fs.readFileSync(path.resolve(__dirname, "../client/src/pages/EventDetail.tsx"), "utf8");
  it("shows the enquiry's proposal (Sent, Opened, Accepted) when the event isn't linked to one", () => {
    expect(page).toContain("trpc.proposals.byLead.useQuery(");
    expect(page).toContain(": eventProposal(proposalList) ?? proposalList[0] ?? null;");
    expect(page).toContain("note: eventsProposal ? proposalStatusLabel(eventsProposal.status) : \"On file\",");
    // Open goes to that proposal, not a new one.
    expect(page).toContain("const proposalIdToOpen = booking.proposalId ?? eventsProposal?.id ?? null;");
    expect(page).toContain("setLocation(`/proposals/new?proposalId=${proposalIdToOpen}`);");
  });
});
