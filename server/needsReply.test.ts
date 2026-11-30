import { describe, it, expect } from "vitest";
import { awaitingVenue, clientWaitingSince, leadNeedsReply } from "../shared/needsReply";
import { PARTIAL_LEAD_NOTE } from "../shared/leadConstants";

// Tue 1 Dec 2026, 09:15 in Auckland (NZDT, UTC+13) is Mon 30 Nov 20:15 UTC.
const NOW = Date.UTC(2026, 10, 30, 20, 15);
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW - ms);

describe("clientWaitingSince — is the client waiting on the venue?", () => {
  it("the client's email is newer than the venue's email and its last reply → when they wrote", () => {
    const got = clientWaitingSince({ lastInAt: ago(2 * HOUR), lastOutAt: ago(20 * HOUR), lastReplyAt: ago(10 * HOUR) });
    expect(got?.getTime()).toBe(NOW - 2 * HOUR);
  });
  it("a reply marked after the client's email (phone, own inbox) → not waiting", () => {
    expect(clientWaitingSince({ lastInAt: ago(2 * HOUR), lastOutAt: ago(20 * HOUR), lastReplyAt: ago(HOUR) })).toBeNull();
  });
  it("a VenueFlow email after the client's email → not waiting", () => {
    expect(clientWaitingSince({ lastInAt: ago(2 * HOUR), lastOutAt: ago(HOUR), lastReplyAt: null })).toBeNull();
  });
  it("equal times count as answered", () => {
    const t = ago(HOUR);
    expect(clientWaitingSince({ lastInAt: t, lastOutAt: t })).toBeNull();
    expect(clientWaitingSince({ lastInAt: t, lastReplyAt: new Date(t.getTime()) })).toBeNull();
  });
  it("nothing known → null; no client email → null", () => {
    expect(clientWaitingSince({})).toBeNull();
    expect(clientWaitingSince({ lastInAt: null, lastOutAt: null, lastReplyAt: null })).toBeNull();
    expect(clientWaitingSince({ lastOutAt: ago(HOUR), lastReplyAt: ago(HOUR) })).toBeNull();
  });
  it("only the client has written → waiting", () => {
    expect(clientWaitingSince({ lastInAt: ago(HOUR) })?.getTime()).toBe(NOW - HOUR);
  });
  it("takes Dates, ISO strings and epoch ms alike", () => {
    expect(clientWaitingSince({ lastInAt: ago(HOUR).toISOString(), lastReplyAt: NOW - 2 * HOUR })?.getTime()).toBe(NOW - HOUR);
    expect(clientWaitingSince({ lastInAt: NOW - 2 * HOUR, lastReplyAt: ago(HOUR).toISOString() })).toBeNull();
  });
});

describe("awaitingVenue — the one 'waiting on us' rule", () => {
  const fresh = { status: "new", createdAt: ago(3 * HOUR), respondedAt: null, firstResponseAt: null };
  it("a new enquiry nobody has answered → first_reply", () => {
    expect(awaitingVenue(fresh, null)).toBe("first_reply");
    expect(leadNeedsReply(fresh)).toBe(true);
  });
  it("answered, and the client wrote back since → client_wrote", () => {
    expect(awaitingVenue({ status: "contacted", respondedAt: ago(20 * HOUR) }, ago(HOUR))).toBe("client_wrote");
  });
  it("a new enquiry whose client has also emailed → client_wrote first (the list's order)", () => {
    expect(awaitingVenue(fresh, ago(HOUR))).toBe("client_wrote");
  });
  it("marked as replied after the client wrote → null", () => {
    expect(awaitingVenue({ status: "contacted", respondedAt: ago(20 * HOUR), lastReplyAt: ago(30 * 60_000) }, ago(HOUR))).toBeNull();
  });
  it("answered and nothing since → null", () => {
    expect(awaitingVenue({ status: "contacted", respondedAt: ago(HOUR) }, null)).toBeNull();
    expect(awaitingVenue({ status: "new", firstResponseAt: ago(HOUR) }, null)).toBeNull();
  });
  it("confirmed, closed and unfinished enquiries never wait", () => {
    for (const status of ["booked", "confirmed", "finished", "lost", "cancelled"]) {
      expect(awaitingVenue({ status }, ago(HOUR))).toBeNull();
    }
    expect(awaitingVenue({ ...fresh, internalNotes: PARTIAL_LEAD_NOTE }, ago(HOUR))).toBeNull();
    expect(awaitingVenue(fresh, ago(HOUR), { partial: true })).toBeNull();
  });
});
