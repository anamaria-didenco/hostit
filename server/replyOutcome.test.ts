import { describe, it, expect } from "vitest";
import { replyOutcomeText } from "../shared/replyOutcome";

// Noon Fri 4 Dec 2026 in Auckland.
const FRI = Date.UTC(2026, 11, 3, 23, 0);
const TZ = "Pacific/Auckland";

describe("replyOutcomeText — the toast after a reply says what changed", () => {
  it("a first reply: Contacted, the follow-up date and the rule task ticked off", () => {
    expect(replyOutcomeText("Sent to Mere.", {
      movedToContacted: true, followUp: "set", followUpDate: FRI, ticked: ["Reply to enquiry — Mere Testwell"],
    }, { timeZone: TZ })).toBe("Sent to Mere. Moved to Contacted · follow-up Fri 4 Dec · “Reply to enquiry” ticked off");
  });
  it("a follow-up date moved on, nothing else", () => {
    expect(replyOutcomeText("Sent to Ana.", { followUp: "set", followUpDate: FRI }, { timeZone: TZ }))
      .toBe("Sent to Ana. Follow-up Fri 4 Dec");
  });
  it("cleared, several tasks, or nothing changed", () => {
    expect(replyOutcomeText("Marked as replied.", { followUp: "cleared", ticked: ["A — x", "B — x"] }))
      .toBe("Marked as replied. Follow-up cleared · 2 tasks ticked off");
    expect(replyOutcomeText("Marked as replied.", { followUp: "unchanged", ticked: [] })).toBe("Marked as replied.");
  });
});
