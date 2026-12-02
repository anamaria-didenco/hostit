import { describe, it, expect } from "vitest";
import { followUpAfterReply, followUpDateArrived } from "../shared/followUp";

// Tue 1 Dec 2026, 09:15 in Auckland (NZDT, UTC+13).
const NOW = Date.UTC(2026, 10, 30, 20, 15);
const TZ = "Pacific/Auckland";
// Noon Fri 4 Dec 2026 in Auckland.
const FRI_NOON = Date.UTC(2026, 11, 3, 23, 0);
const DAY = 86_400_000;

describe("followUpAfterReply — the follow-up date once the venue has replied", () => {
  it("a New enquiry with no date: noon three days on, in the venue's time zone", () => {
    expect(followUpAfterReply({ status: "new", followUpDate: null }, NOW, { followUp: true, tz: TZ })).toBe(FRI_NOON);
  });

  it("the three days are calendar days across a daylight-saving change", () => {
    // Fri 25 Sep 2026 10:00 NZST (UTC+12); clocks go forward on Sun 27 Sep.
    const fri = Date.UTC(2026, 8, 24, 22, 0);
    // Mon 28 Sep noon is NZDT (UTC+13): 23:00 UTC on the Sunday.
    expect(followUpAfterReply({ status: "new" }, fri, { followUp: true, tz: TZ })).toBe(Date.UTC(2026, 8, 27, 23, 0));
    // And back again: Fri 2 Apr 2027 10:00 NZDT → Mon 5 Apr noon NZST (UTC+12).
    const apr = Date.UTC(2027, 3, 1, 21, 0);
    expect(followUpAfterReply({ status: "new" }, apr, { followUp: true, tz: TZ })).toBe(Date.UTC(2027, 3, 5, 0, 0));
  });

  it("a follow-up date that has arrived moves three days on (the reply was the follow-up)", () => {
    const yesterday = new Date(NOW - DAY);
    expect(followUpAfterReply({ status: "contacted", followUpDate: yesterday }, NOW, { followUp: true, tz: TZ })).toBe(FRI_NOON);
    // Later today counts as arrived too: replying this morning is that follow-up.
    const laterToday = Date.UTC(2026, 10, 30, 23, 0); // noon Tue 1 Dec NZ
    expect(followUpAfterReply({ status: "proposal_sent", followUpDate: laterToday }, NOW, { followUp: true, tz: TZ })).toBe(FRI_NOON);
    // With "follow up" unticked, the arrived date is cleared instead.
    expect(followUpAfterReply({ status: "contacted", followUpDate: yesterday }, NOW, { followUp: false, tz: TZ })).toBeNull();
  });

  it("a future date is left alone", () => {
    const tomorrow = new Date(NOW + DAY);
    expect(followUpAfterReply({ status: "contacted", followUpDate: tomorrow }, NOW, { followUp: true, tz: TZ })).toBeUndefined();
    expect(followUpAfterReply({ status: "new", followUpDate: tomorrow }, NOW, { followUp: false, tz: TZ })).toBeUndefined();
  });

  it("closed and confirmed enquiries are left alone", () => {
    for (const status of ["booked", "confirmed", "finished", "lost", "cancelled"]) {
      expect(followUpAfterReply({ status, followUpDate: new Date(NOW - DAY) }, NOW, { followUp: true, tz: TZ })).toBeUndefined();
      expect(followUpAfterReply({ status, followUpDate: null }, NOW, { followUp: true, tz: TZ })).toBeUndefined();
    }
  });

  it("no date and not New (e.g. answering a client's email): none added; unticked New: none", () => {
    expect(followUpAfterReply({ status: "contacted", followUpDate: null }, NOW, { followUp: true, tz: TZ })).toBeUndefined();
    expect(followUpAfterReply({ status: "new", followUpDate: null }, NOW, { followUp: false, tz: TZ })).toBeUndefined();
  });

  it("falls back to Auckland when the venue has no time zone saved", () => {
    expect(followUpAfterReply({ status: "new" }, NOW, { followUp: true, tz: null })).toBe(FRI_NOON);
  });
});

describe("followUpDateArrived — today or earlier in the venue's time zone, whoever is looking", () => {
  it("is decided in the venue's zone, not the viewer's", () => {
    // 8pm Tue 1 Dec in Auckland: today for the venue (it's 9:15 Tue there),
    // but Tue 2am in New York, where it is still Mon 30 Nov.
    const tueEveningNz = Date.UTC(2026, 11, 1, 7, 0);
    expect(followUpDateArrived(tueEveningNz, NOW, TZ)).toBe(true);
    expect(followUpDateArrived(tueEveningNz, NOW, "America/New_York")).toBe(false);
    // Noon Wed 2 Dec in Auckland has not arrived.
    expect(followUpDateArrived(Date.UTC(2026, 11, 1, 23, 0), NOW, TZ)).toBe(false);
  });

  it("earlier days count; no date doesn't", () => {
    expect(followUpDateArrived(new Date(NOW - 3 * DAY), NOW, TZ)).toBe(true);
    expect(followUpDateArrived(null, NOW, TZ)).toBe(false);
    expect(followUpDateArrived("not a date", NOW, TZ)).toBe(false);
  });
});
