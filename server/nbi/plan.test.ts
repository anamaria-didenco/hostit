import { describe, it, expect } from "vitest";
import {
  chooseSlot, dayLabel, hashFields, internationalPhone, localStamp, makeRefToken, notesWithRef, NOTES_MAX, openTimesInWindow,
  pickSlot, planNbi, rangeLabel, readAreaHolds, REF_TOKEN_RE, splitGuests, timeLabel, usableEmail, type PlanInput, type PlanBooking, type PlanMapping,
} from "./plan";
import { zonedWallTimeToDate } from "@shared/eventDate";
import type { AvailabilityDay } from "./types";

// Invented data only.
const TZ = "Pacific/Auckland";
const NOW = new Date("2027-02-01T00:00:00Z"); // 1 Feb 2027, 1 pm in Auckland
const nz = (y: number, m: number, d: number, h: number, mi = 0) => zonedWallTimeToDate(y, m, d, h, mi, TZ);

const booking = (over: Partial<PlanBooking> = {}): PlanBooking => ({
  id: 1234, status: "confirmed", leadId: 77, firstName: "Mere", lastName: "Testkai", email: "mere@example.test",
  eventType: "Corporate dinner", eventDate: nz(2027, 3, 12, 18), eventEndDate: nz(2027, 3, 12, 23), guestCount: 40,
  finalGuestCount: null, spaceName: "Courtyard", nbiBookingId: null, ...over,
});

const SPACES = [
  { id: 1, name: "Courtyard", maxCapacity: 60 },
  { id: 2, name: "Bar", maxCapacity: 20 },
  { id: 3, name: "Function Room", maxCapacity: null },
  { id: 4, name: "Garden Room", maxCapacity: 30 },
];
const map = (spaceId: number, sectionId: string, over: Partial<PlanMapping> = {}): PlanMapping => ({
  spaceId, sectionId, sectionName: { section_courtyard: "Courtyard", section_main: "Main Dining", section_bar: "Bar Leaners", section_private: "Private Room" }[sectionId] ?? sectionId,
  serviceId: null, serviceName: null, keepClear: false, setupMinutes: 0, packdownMinutes: 0, includeDiaryOnlyTables: true, current: true, ...over,
});

const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  bookingId: 1234, booking: booking(), tz: TZ, now: NOW, spaces: SPACES,
  mappings: [map(1, "section_courtyard"), map(2, "section_main")], phone: null, runsheetEndTime: null,
  statusId: "status_confirmed", functionTagId: null, horizonDays: null, eventServiceIds: [], hasLinks: false, ...over,
});

describe("planNbi: what goes to Now Book It", () => {
  it("one space mapped to one area gives one booking with the client's name and email", () => {
    const p = planNbi(input());
    expect(p.kind).toBe("send");
    expect(p.freeze).toBe(false);
    expect(p.reservations).toHaveLength(1);
    const r = p.reservations[0];
    expect(r).toMatchObject({
      linkKey: "section:section_courtyard", sectionId: "section_courtyard", date: "2027-03-12", startTime: "18:00:00",
      startLocal: "2027-03-12T18:00:00", endLocal: "2027-03-12T23:00:00", partySize: 40, includeDiaryOnlyTables: true, sendFrom: null,
    });
    expect(r.fields).toMatchObject({ firstName: "Mere", lastName: "Testkai", email: "mere@example.test", mobileNumber: null, statusId: "status_confirmed", tagIds: [] });
    // No contact details in the notes; the event and the area are.
    expect(r.fields.notesBody).not.toMatch(/example\.test|Testkai/);
    expect(r.fields.notesBody).toContain("Corporate dinner");
    expect(r.fields.notesBody).toContain("40 guests");
    expect(r.fields.notesBody).toContain("6–11 pm");
    expect(p.warnings).toEqual([]);
  });

  it("two spaces give one booking per area, guests split by what each space holds", () => {
    const p = planNbi(input({ booking: booking({ spaceName: "Courtyard, Bar" }) }));
    expect(p.reservations.map(r => [r.sectionName, r.partySize])).toEqual([["Courtyard", 30], ["Main Dining", 10]]);
    expect(p.reservations[0].fields.notesBody).toContain("(1 of 2 areas)");
    expect(p.reservations.reduce((n, r) => n + r.partySize, 0)).toBe(40);
  });

  it("splits evenly when a space has no capacity, the last area taking the remainder", () => {
    const p = planNbi(input({ booking: booking({ spaceName: "Courtyard, Function Room", guestCount: 41 }), mappings: [map(1, "section_courtyard"), map(3, "section_private")] }));
    expect(p.reservations.map(r => r.partySize)).toEqual([21, 20]);
  });

  it("the split always adds up to the event's guests", () => {
    expect(splitGuests(4, [5, 5, 1])).toEqual([1, 2, 1]);
    expect(splitGuests(40, [60, 20])).toEqual([30, 10]);
    expect(splitGuests(41, [26, 24])).toEqual([21, 20]);
    expect(splitGuests(7, [0, 10, 10])).toEqual([3, 2, 2]);
    for (const [total, weights] of [[5, [100, 1, 1, 1]], [13, [3, 3, 3]], [100, [1, 2, 3, 4]], [3, [9, 1, 1]]] as const) {
      const parts = splitGuests(total, [...weights]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.min(...parts)).toBeGreaterThanOrEqual(1);
    }
    expect(splitGuests(2, [5, 5, 1])).toEqual([1, 1, 1]);
  });

  it("each area holds at least 1 when there are fewer guests than areas", () => {
    const p = planNbi(input({ booking: booking({ spaceName: "Courtyard, Bar", guestCount: 1 }) }));
    expect(p.reservations.map(r => r.partySize)).toEqual([1, 1]);
    expect(p.warnings.join(" ")).toMatch(/at least 1/);
  });

  it("reads a comma list with odd spacing and case", () => {
    const p = planNbi(input({ booking: booking({ spaceName: " bar ,COURTYARD,, " }) }));
    expect(p.reservations.map(r => r.sectionId).sort()).toEqual(["section_courtyard", "section_main"]);
    expect(p.freeze).toBe(false);
  });

  it("two spaces on one area become one booking", () => {
    const p = planNbi(input({ booking: booking({ spaceName: "Courtyard, Bar" }), mappings: [map(1, "section_main"), map(2, "section_main")] }));
    expect(p.reservations).toHaveLength(1);
    expect(p.reservations[0]).toMatchObject({ partySize: 40, spaceNames: ["Courtyard", "Bar"] });
  });

  it("uses every space when two share a name, with a warning", () => {
    const spaces = [...SPACES, { id: 9, name: "courtyard", maxCapacity: 10 }];
    const p = planNbi(input({ spaces, mappings: [map(1, "section_courtyard"), map(9, "section_bar")] }));
    expect(p.reservations).toHaveLength(2);
    expect(p.warnings.join(" ")).toMatch(/More than one space/);
  });

  it("puts the chosen tag on and leaves status to the owner's choice", () => {
    const p = planNbi(input({ functionTagId: "tag_function", statusId: null }));
    expect(p.reservations[0].fields.tagIds).toEqual(["tag_function"]);
    expect(p.reservations[0].fields.statusId).toBeNull();
    expect(p.warnings.join(" ")).toMatch(/Unconfirmed/);
  });

  it("the hash is stable and changes when what's sent changes", () => {
    const a = planNbi(input()).reservations[0];
    const b = planNbi(input()).reservations[0];
    expect(a.hash).toBe(b.hash);
    expect(planNbi(input({ booking: booking({ guestCount: 41 }) })).reservations[0].hash).not.toBe(a.hash);
    expect(planNbi(input({ booking: booking({ eventDate: nz(2027, 3, 12, 19) }) })).reservations[0].hash).not.toBe(a.hash);
    expect(hashFields({ ...a.fields, tagIds: ["b", "a"] })).toBe(hashFields({ ...a.fields, tagIds: ["a", "b"] }));
  });
});

describe("planNbi: spaces that can't be worked out never cancel anything", () => {
  it("an unknown space name freezes what was sent and raises a to-do; known areas are still sent", () => {
    const p = planNbi(input({ booking: booking({ spaceName: "Courtyard, Garden" }), hasLinks: true }));
    expect(p.kind).toBe("send");
    expect(p.freeze).toBe(true);
    expect(p.reservations.map(r => r.sectionId)).toEqual(["section_courtyard"]);
    expect(p.problems.map(x => x.code)).toEqual(["unmatched_space"]);
    expect(p.problems[0].message).toContain('"Garden"'); // as the event has it
    // What the reconcile engine tells a renamed space from an area left by.
    expect(p.unmatchedNames).toEqual(["garden"]);
    expect(p.spaceIds).toEqual([1]);
    expect(p.reservations[0]).toMatchObject({ spaceIds: [1], spaceNames: ["Courtyard"] });
  });

  it("a renamed space (only unknown names left) leaves what was sent alone", () => {
    const p = planNbi(input({ booking: booking({ spaceName: "Old Courtyard" }), hasLinks: true }));
    expect(p.kind).toBe("leave");
    expect(p.freeze).toBe(true);
    expect(p.problems.map(x => x.code)).toEqual(["unmatched_space"]);
  });

  it("a space with no area isn't sent; a to-do only when something was sent before", () => {
    const quiet = planNbi(input({ booking: booking({ spaceName: "Function Room" }) }));
    expect(quiet).toMatchObject({ kind: "leave", reason: "not_mapped", problems: [] });
    const held = planNbi(input({ booking: booking({ spaceName: "Function Room" }), hasLinks: true }));
    expect(held.kind).toBe("leave");
    expect(held.problems.map(x => x.code)).toEqual(["unmapped_space"]);
  });

  it("an area chosen for another Now Book It venue or system is never used", () => {
    const p = planNbi(input({ mappings: [map(1, "section_courtyard", { current: false })] }));
    expect(p.kind).toBe("leave");
    expect(p.problems.map(x => x.code)).toEqual(["stale_mapping"]);
  });

  it("no space at all: nothing sent", () => {
    expect(planNbi(input({ booking: booking({ spaceName: "  " }) }))).toMatchObject({ kind: "leave", reason: "no_space", problems: [] });
    expect(planNbi(input({ booking: booking({ spaceName: null }), hasLinks: true })).problems.map(x => x.code)).toEqual(["no_space"]);
  });
});

describe("planNbi: lifecycle", () => {
  it("cancels only when the event is cancelled or deleted", () => {
    expect(planNbi(input({ booking: booking({ status: "cancelled" }), hasLinks: true }))).toMatchObject({ kind: "cancel", reason: "cancelled", freeze: false });
    expect(planNbi(input({ booking: null, hasLinks: true }))).toMatchObject({ kind: "cancel", reason: "deleted" });
    // Never sent: nothing to cancel.
    expect(planNbi(input({ booking: booking({ status: "cancelled" }) })).kind).toBe("leave");
    expect(planNbi(input({ booking: null })).kind).toBe("leave");
  });

  it("finished, started and past events are left as they are", () => {
    expect(planNbi(input({ booking: booking({ status: "finished" }), hasLinks: true }))).toMatchObject({ kind: "leave", reason: "finished" });
    expect(planNbi(input({ booking: booking({ eventDate: nz(2027, 1, 30, 18) }), hasLinks: true }))).toMatchObject({ kind: "leave", reason: "past" });
  });

  it("only confirmed events are sent; an event no longer confirmed keeps its booking and raises a to-do", () => {
    expect(planNbi(input({ booking: booking({ status: "tentative" }) }))).toMatchObject({ kind: "leave", reason: "not_confirmed", problems: [] });
    const p = planNbi(input({ booking: booking({ status: "tentative" }), hasLinks: true }));
    expect(p.kind).toBe("leave");
    expect(p.problems.map(x => x.code)).toEqual(["not_confirmed"]);
  });

  it("refuses an event with no start time (date only)", () => {
    const p = planNbi(input({ booking: booking({ eventDate: new Date("2027-03-12T00:00:00.000Z"), eventEndDate: null }) }));
    expect(p).toMatchObject({ kind: "leave", reason: "date_only" });
    // A start exactly on UTC midnight is stored 1 ms later and is a real time.
    const timed = planNbi(input({ booking: booking({ eventDate: new Date("2027-03-12T00:00:00.001Z"), eventEndDate: null }) }));
    expect(timed.kind).toBe("send");
    expect(timed.reservations[0].startTime).toBe("13:00:00");
  });

  it("never plans a booking that came from Now Book It's diary", () => {
    const imported = booking({ leadId: null, eventType: "Booking (from NowBookIt)", spaceName: "Courtyard" });
    expect(planNbi(input({ booking: imported }))).toMatchObject({ kind: "leave", reason: "imported" });
    const placeholder = booking({ leadId: null, eventType: "Dinner", email: "nbi-555@unknown.local" });
    expect(planNbi(input({ booking: placeholder, hasLinks: true }))).toMatchObject({ kind: "leave", reason: "imported" });
    // Even cancelled: nothing is sent or cancelled for an import.
    expect(planNbi(input({ booking: { ...imported, status: "cancelled" } })).kind).toBe("leave");
  });

  it("never re-sends an event the older widget connection sent", () => {
    expect(planNbi(input({ booking: booking({ nbiBookingId: "88112" }) }))).toMatchObject({ kind: "leave", reason: "legacy" });
    expect(planNbi(input({ booking: booking({ nbiBookingId: "manual-sync-1700000000000" }) }))).toMatchObject({ kind: "leave", reason: "legacy" });
    // Cancelling a legacy event doesn't touch Now Book It either.
    expect(planNbi(input({ booking: booking({ nbiBookingId: "88112", status: "cancelled" }) })).kind).toBe("leave");
    // Once this connection has its own booking for it, it's managed as usual.
    expect(planNbi(input({ booking: booking({ nbiBookingId: "88112" }), hasLinks: true })).kind).toBe("send");
    // The widget sent it after all of this connection's were cancelled or refused: left alone.
    expect(planNbi(input({ booking: booking({ nbiBookingId: "88112" }), hasLinks: true, hasActiveLinks: false }))).toMatchObject({ kind: "leave", reason: "legacy" });
    expect(planNbi(input({ booking: booking({ nbiBookingId: "88112" }), hasLinks: true, hasActiveLinks: true })).kind).toBe("send");
  });

  it("an event confirmed before Send for real waits for the owner to choose it", () => {
    const liveSince = new Date("2027-01-20T00:00:00Z");
    const early = booking({ confirmedAt: new Date("2027-01-10T00:00:00Z") });
    expect(planNbi(input({ booking: early, liveSince }))).toMatchObject({ kind: "leave", reason: "before_live", reservations: [] });
    // Chosen ("Send existing events", "Send now"), or already sent: as usual.
    expect(planNbi(input({ booking: early, liveSince, explicitSend: true })).kind).toBe("send");
    expect(planNbi(input({ booking: early, liveSince, hasLinks: true })).kind).toBe("send");
    // Confirmed since, or no Send for real: as usual.
    expect(planNbi(input({ booking: booking({ confirmedAt: new Date("2027-01-25T00:00:00Z") }), liveSince })).kind).toBe("send");
    expect(planNbi(input({ booking: early, liveSince: null })).kind).toBe("send");
    // A tentative event still says why it isn't sent.
    expect(planNbi(input({ booking: { ...early, status: "tentative" }, liveSince })).reason).toBe("not_confirmed");
  });
});

describe("planNbi: guests", () => {
  it("uses the client's final count when it's above 0 and fits the spaces", () => {
    const p = planNbi(input({ booking: booking({ finalGuestCount: 45 }) }));
    expect(p.guests).toEqual({ count: 45, from: "final" });
    expect(p.reservations[0].partySize).toBe(45);
    expect(p.warnings.join(" ")).toMatch(/final guest count \(45\)/);
  });

  it("ignores a final count of 0 from the client portal", () => {
    expect(planNbi(input({ booking: booking({ finalGuestCount: 0 }) })).guests).toEqual({ count: 40, from: "planning" });
  });

  it("ignores a final count bigger than the spaces hold", () => {
    const p = planNbi(input({ booking: booking({ finalGuestCount: 100000 }) }));
    expect(p.guests).toEqual({ count: 40, from: "planning" });
    expect(p.warnings.join(" ")).toMatch(/more than the event's spaces hold \(60\)/);
  });

  it("with no guest count, nothing is sent", () => {
    expect(planNbi(input({ booking: booking({ guestCount: null }) }))).toMatchObject({ kind: "leave", reason: "no_guests" });
    expect(planNbi(input({ booking: booking({ guestCount: 0, finalGuestCount: 0 }) })).reason).toBe("no_guests");
    // A sensible final count alone is enough.
    expect(planNbi(input({ booking: booking({ guestCount: null, finalGuestCount: 25 }) })).guests).toEqual({ count: 25, from: "final" });
  });
});

describe("planNbi: client details", () => {
  it("never sends a placeholder email; a phone in international format is enough", () => {
    const p = planNbi(input({ booking: booking({ email: "nbi-x@unknown.local", leadId: 5 }), phone: "021 123 4567" }));
    expect(p.kind).toBe("send");
    expect(p.reservations[0].fields).toMatchObject({ email: null, mobileNumber: "+64211234567" });
  });

  it("without an email or a usable phone, nothing is sent", () => {
    expect(planNbi(input({ booking: booking({ email: "not an email" }), phone: "123" }))).toMatchObject({ kind: "leave", reason: "no_contact" });
  });

  it("without a name, nothing is sent", () => {
    expect(planNbi(input({ booking: booking({ firstName: " ", lastName: null }) }))).toMatchObject({ kind: "leave", reason: "no_name" });
  });

  it("warns when a phone number couldn't be sent", () => {
    const p = planNbi(input({ phone: "ext 22" }));
    expect(p.reservations[0].fields.mobileNumber).toBeNull();
    expect(p.warnings.join(" ")).toMatch(/international format/);
  });

  it("phone numbers become international or are left out", () => {
    expect(internationalPhone("021 123 4567", TZ)).toBe("+64211234567");
    expect(internationalPhone("+64 21 123 4567", TZ)).toBe("+64211234567");
    expect(internationalPhone("0064 21 123 4567", TZ)).toBe("+64211234567");
    expect(internationalPhone("(09) 555-0123", TZ)).toBe("+6495550123");
    expect(internationalPhone("64211234567", TZ)).toBe("+64211234567");
    expect(internationalPhone("0412 345 678", "Australia/Sydney")).toBe("+61412345678");
    expect(internationalPhone("0412 345 678", "America/New_York")).toBeNull();
    expect(internationalPhone("+1 212 555 0100", "America/New_York")).toBe("+12125550100");
    expect(internationalPhone("12", TZ)).toBeNull();
    expect(internationalPhone("", TZ)).toBeNull();
    expect(internationalPhone("+64 21 123 4567 8901 2345 678", TZ)).toBeNull();
  });

  it("emails: real ones only", () => {
    expect(usableEmail(" mere@example.test ")).toBe("mere@example.test");
    expect(usableEmail("nbi-12@unknown.local")).toBeNull();
    expect(usableEmail("someone@unknown.local")).toBeNull();
    expect(usableEmail("nope")).toBeNull();
    expect(usableEmail(null)).toBeNull();
    expect(usableEmail(`${"a".repeat(245)}@example.test`)).toBeNull();
  });
});

describe("planNbi: times in the venue's time zone", () => {
  it("no end time: 4 hours, with a warning", () => {
    const p = planNbi(input({ booking: booking({ eventEndDate: null }) }));
    expect(p.reservations[0].endLocal).toBe("2027-03-12T22:00:00");
    expect(p.warnings.join(" ")).toMatch(/no end time/);
  });

  it("uses the run sheet's end time when the event has none", () => {
    const p = planNbi(input({ booking: booking({ eventEndDate: null }), runsheetEndTime: "23:30" }));
    expect(p.reservations[0].endLocal).toBe("2027-03-12T23:30:00");
    expect(p.warnings).toEqual([]);
  });

  it("a run sheet end earlier than the start means after midnight", () => {
    const p = planNbi(input({ booking: booking({ eventEndDate: null }), runsheetEndTime: "1:00" }));
    expect(p.reservations[0].endLocal).toBe("2027-03-13T01:00:00");
  });

  it("an event across midnight keeps its real end", () => {
    const p = planNbi(input({ booking: booking({ eventDate: nz(2027, 3, 12, 22), eventEndDate: nz(2027, 3, 13, 1) }) }));
    const r = p.reservations[0];
    expect([r.date, r.startTime, r.endLocal]).toEqual(["2027-03-12", "22:00:00", "2027-03-13T01:00:00"]);
    expect(r.fields.notesBody).toContain("10 pm–1 am (Sat 13 Mar)");
  });

  it("ignores a date-only end and a multi-day end (day 1 only, with a warning)", () => {
    const dateOnlyEnd = planNbi(input({ booking: booking({ eventEndDate: new Date("2027-03-12T00:00:00.000Z") }) }));
    expect(dateOnlyEnd.reservations[0].endLocal).toBe("2027-03-12T22:00:00");
    const multi = planNbi(input({ booking: booking({ eventEndDate: nz(2027, 3, 14, 17) }), runsheetEndTime: "23:00" }));
    expect(multi.reservations[0].endLocal).toBe("2027-03-12T23:00:00");
    expect(multi.warnings.join(" ")).toMatch(/more than one day/);
    const multiDateOnly = planNbi(input({ booking: booking({ eventEndDate: new Date("2027-03-14T00:00:00.000Z") }) }));
    expect(multiDateOnly.warnings.join(" ")).toMatch(/more than one day/);
  });

  it("NZ daylight saving ends (Sun 4 Apr 2027): local times stay right", () => {
    // 6 pm on the day the clocks go back (NZST, +12).
    const p = planNbi(input({ booking: booking({ eventDate: new Date("2027-04-04T06:00:00Z"), eventEndDate: null }) }));
    expect([p.reservations[0].date, p.reservations[0].startTime]).toEqual(["2027-04-04", "18:00:00"]);
    // 11 pm the night before (NZDT, +13) plus 4 hours ends at 2 am NZST.
    const q = planNbi(input({ booking: booking({ eventDate: new Date("2027-04-03T10:00:00Z"), eventEndDate: null }) }));
    expect([q.reservations[0].startLocal, q.reservations[0].endLocal]).toEqual(["2027-04-03T23:00:00", "2027-04-04T02:00:00"]);
  });

  it("NZ daylight saving starts (Sun 26 Sep 2027): local times stay right", () => {
    const p = planNbi(input({ booking: booking({ eventDate: new Date("2027-09-26T05:00:00Z"), eventEndDate: null }), runsheetEndTime: "23:00", now: new Date("2027-09-01T00:00:00Z") }));
    expect([p.reservations[0].startLocal, p.reservations[0].endLocal]).toEqual(["2027-09-26T18:00:00", "2027-09-26T23:00:00"]);
    // 10 pm the night before (NZST) to a run sheet end of 2:30, a time that
    // doesn't exist that night: still after the start, never before.
    const q = planNbi(input({ booking: booking({ eventDate: new Date("2027-09-25T10:00:00Z"), eventEndDate: null }), runsheetEndTime: "02:30", now: new Date("2027-09-01T00:00:00Z") }));
    expect(q.reservations[0].startLocal).toBe("2027-09-25T22:00:00");
    expect(q.reservations[0].endLocal > q.reservations[0].startLocal).toBe(true);
    expect(q.reservations[0].endLocal.slice(0, 10)).toBe("2027-09-26");
  });

  it("falls back to Auckland for a time zone that isn't real", () => {
    expect(planNbi(input({ tz: "Mars/Olympus" })).reservations[0].startTime).toBe("18:00:00");
  });

  it("set-up and pack-down widen the keep-clear window, and the check looks 90 minutes earlier", () => {
    const p = planNbi(input({ mappings: [map(1, "section_courtyard", { keepClear: true, setupMinutes: 60, packdownMinutes: 30 })] }));
    const r = p.reservations[0];
    expect(r).toMatchObject({ keepClear: true, clearFrom: "2027-03-12T17:00:00", clearTo: "2027-03-12T23:30:00", checkFrom: "2027-03-12T15:30:00" });
    // Set-up and pack-down are never sent: Now Book It sets a booking's length.
    expect(r.fields).not.toHaveProperty("setupMinutes");
  });
});

describe("planNbi: how far ahead Now Book It takes bookings", () => {
  it("an event beyond the horizon waits until then instead of failing", () => {
    // 90 days from 1 Feb 2027 is 2 May 2027.
    const p = planNbi(input({ horizonDays: 90, booking: booking({ eventDate: nz(2027, 6, 12, 18), eventEndDate: null }) }));
    expect(p.kind).toBe("send");
    expect(p.reservations[0].sendFrom).toBe("2027-03-14");
    expect(p.message).toMatch(/from Sun 14 Mar/);
    // Inside the horizon: send now.
    expect(planNbi(input({ horizonDays: 90 })).reservations[0].sendFrom).toBeNull();
    // A one-off event service is exempt.
    const exempt = planNbi(input({ horizonDays: 90, eventServiceIds: ["service_wine"], mappings: [map(1, "section_courtyard", { serviceId: "service_wine" })], booking: booking({ eventDate: nz(2027, 6, 12, 18) }) }));
    expect(exempt.reservations[0].sendFrom).toBeNull();
  });
});

describe("notes and references", () => {
  it("the reference always fits within 1000 characters", () => {
    const ref = makeRefToken(98765);
    expect(ref).toMatch(REF_TOKEN_RE);
    const long = notesWithRef("x".repeat(1500), ref);
    expect(long.length).toBeLessThanOrEqual(NOTES_MAX);
    expect(long.endsWith(` [${ref}]`)).toBe(true);
    expect(notesWithRef("Short", ref)).toBe(`Short [${ref}]`);
    // A long event type is cut, so planned notes stay short.
    const p = planNbi(input({ booking: booking({ eventType: "y".repeat(900) }) }));
    expect(notesWithRef(p.reservations[0].fields.notesBody, ref).length).toBeLessThanOrEqual(NOTES_MAX);
  });

  it("references are random per create", () => {
    expect(makeRefToken(1, () => 0)).toBe("VF#1-aaaa");
    const many = new Set(Array.from({ length: 50 }, () => makeRefToken(1)));
    expect(many.size).toBeGreaterThan(45);
  });
});

describe("slots", () => {
  it("takes the latest time at or before the start, else the earliest after, within an hour", () => {
    expect(pickSlot(["17:30:00", "17:45:00", "18:15:00"], "18:00:00")).toBe("17:45:00");
    expect(pickSlot(["18:15:00", "18:30:00"], "18:00:00")).toBe("18:15:00");
    expect(pickSlot(["16:30:00", "19:15:00"], "18:00:00")).toBeNull();
    expect(pickSlot(["17:00:00"], "18:00:00")).toBe("17:00:00");
    expect(pickSlot([], "18:00:00")).toBeNull();
  });

  const days: AvailabilityDay[] = [{
    venueId: "1001", date: "2027-03-12", isVenueOpen: true, availableServices: [
      { serviceId: "service_wine", serviceName: "Wine Dinner", isEvent: true, continuesBack: false, continuesNext: false, policyAgreementRequired: false,
        availableSections: [{ sectionId: "section_courtyard", sectionName: "Courtyard", availableTimes: ["18:00:00"] }] },
      { serviceId: "service_dinner", serviceName: "Dinner", isEvent: false, continuesBack: false, continuesNext: false, policyAgreementRequired: false,
        availableSections: [{ sectionId: "section_courtyard", sectionName: "Courtyard", availableTimes: ["17:45:00", "18:15:00"] }] },
    ],
  }];

  it("prefers a regular service, unless the area names one", () => {
    expect(chooseSlot(days, { date: "2027-03-12", startTime: "18:00:00", sectionId: "section_courtyard", serviceId: null })).toEqual({ serviceId: "service_dinner", serviceName: "Dinner", time: "17:45:00", isEvent: false });
    expect(chooseSlot(days, { date: "2027-03-12", startTime: "18:00:00", sectionId: "section_courtyard", serviceId: "service_wine" })?.serviceId).toBe("service_wine");
    // A service id that changed is found by its name.
    expect(chooseSlot(days, { date: "2027-03-12", startTime: "18:00:00", sectionId: "section_courtyard", serviceId: "service_old_id", serviceName: "dinner" })?.serviceId).toBe("service_dinner");
    expect(chooseSlot(days, { date: "2027-03-12", startTime: "18:00:00", sectionId: "section_courtyard", serviceId: "service_gone" })).toBeNull();
    expect(chooseSlot(days, { date: "2027-03-12", startTime: "18:00:00", sectionId: "section_main", serviceId: null })).toBeNull();
    expect(chooseSlot(days, { date: "2027-03-13", startTime: "18:00:00", sectionId: "section_courtyard", serviceId: null })).toBeNull();
  });

  it("open times in a window: from the start, up to but not including the end", () => {
    const d: AvailabilityDay[] = [{ venueId: "1", date: "2027-03-12", isVenueOpen: true, availableServices: [
      { serviceId: "s", serviceName: "Dinner", isEvent: false, continuesBack: false, continuesNext: false, policyAgreementRequired: false,
        availableSections: [
          { sectionId: "section_courtyard", sectionName: "Courtyard", availableTimes: ["15:15:00", "15:30:00", "20:00:00", "23:30:00"] },
          { sectionId: "section_main", sectionName: "Main", availableTimes: ["18:00:00"] },
        ] },
    ] }];
    expect(openTimesInWindow(d, "section_courtyard", "2027-03-12T15:30:00", "2027-03-12T23:30:00")).toEqual(["2027-03-12T15:30:00", "2027-03-12T20:00:00"]);
    expect(openTimesInWindow(d, "section_courtyard", "2027-03-12T16:00:00", "2027-03-12T19:00:00")).toEqual([]);
  });
});

describe("words", () => {
  it("formats days, times and ranges for the owner", () => {
    expect(dayLabel("2027-03-12")).toBe("Fri 12 Mar");
    expect(timeLabel("18:00:00")).toBe("6:00 pm");
    expect(timeLabel("00:30")).toBe("12:30 am");
    expect(timeLabel("12:00")).toBe("12:00 pm");
    expect(rangeLabel("2027-03-12T17:00:00", "2027-03-12T23:00:00")).toBe("5–11 pm");
    expect(rangeLabel("2027-03-12T11:00:00", "2027-03-12T14:30:00")).toBe("11 am–2:30 pm");
    expect(localStamp(new Date("2027-03-12T05:00:00Z"), TZ)).toBe("2027-03-12T18:00:00");
  });
});

describe("planNbi: areas held whole (one booking per table)", () => {
  const holds = { section_courtyard: { seats: [4, 2, 8, 6], minutes: null } };

  it("one booking per table, biggest first, each sized to its table; the event's guests in the notes", () => {
    const p = planNbi(input({ areaHolds: holds }));
    expect(p.reservations.map(r => [r.linkKey, r.partySize])).toEqual([
      ["section:section_courtyard#0.0", 8], ["section:section_courtyard#0.1", 6], ["section:section_courtyard#0.2", 4], ["section:section_courtyard#0.3", 2],
    ]);
    expect(p.reservations.every(r => r.startTime === "18:00:00" && r.date === "2027-03-12")).toBe(true);
    expect(p.reservations[1].hold).toEqual({ table: 2, of: 4, round: 1, rounds: 1, seats: 6 });
    expect(p.reservations[1].fields.notesBody).toContain("40 guests");
    expect(p.reservations[1].fields.notesBody).toContain("Courtyard held for the function: table 2 of 4");
    expect(p.message).toContain("every table of Courtyard (4 bookings)");
    expect(p.warnings).toContain("The tables held seat 20 in all, fewer than the 40 guests.");
  });

  it("only the first booking of an area carries the keep-clear check, for the whole event", () => {
    const p = planNbi(input({ areaHolds: holds, mappings: [map(1, "section_courtyard", { keepClear: true, setupMinutes: 30 })] }));
    expect(p.reservations.map(r => r.keepClear)).toEqual([true, false, false, false]);
    expect(p.reservations[0]).toMatchObject({ clearFrom: "2027-03-12T17:30:00", clearTo: "2027-03-12T23:00:00" });
  });

  it("an event longer than a booking there gets more rounds, each starting as the last ends (at most 4)", () => {
    const p = planNbi(input({ areaHolds: { section_courtyard: { seats: [6, 2], minutes: 120 } } }));
    // 6–11 pm is 300 minutes: three rounds of two hours.
    expect(p.reservations.map(r => [r.linkKey, r.startTime])).toEqual([
      ["section:section_courtyard#0.0", "18:00:00"], ["section:section_courtyard#0.1", "18:00:00"],
      ["section:section_courtyard#1.0", "20:00:00"], ["section:section_courtyard#1.1", "20:00:00"],
      ["section:section_courtyard#2.0", "22:00:00"], ["section:section_courtyard#2.1", "22:00:00"],
    ]);
    expect(p.reservations[4].fields.notesBody).toContain("round 3 of 3");
    const long = planNbi(input({ areaHolds: { section_courtyard: { seats: [2], minutes: 30 } } }));
    expect(long.reservations).toHaveLength(4);
    // Four rounds of 30 minutes cover 6–8 pm of a 6–11 pm function: said, not silent.
    expect(long.warnings.some(w => w.startsWith("Courtyard is held only until 8 pm") && w.includes("Block out Courtyard in Now Book It from 8 pm"))).toBe(true);
    expect(p.warnings.some(w => w.includes("held only until"))).toBe(false);
  });

  it("a table join: one booking for the area's guests, which only the join can seat", () => {
    const join = { section_courtyard: { seats: [60], minutes: null, join: true as const, joinMin: 9 } };
    const p = planNbi(input({ areaHolds: join }));
    expect(p.reservations.map(r => [r.linkKey, r.partySize])).toEqual([["section:section_courtyard#0.0", 40]]);
    expect(p.reservations[0].hold).toEqual({ table: 1, of: 1, round: 1, rounds: 1, seats: 40, join: { min: 9, cap: 60 } });
    expect(p.reservations[0].fields.notesBody).toContain("40 guests");
    expect(p.reservations[0].fields.notesBody).toContain("Courtyard held for the function on its table join");
    expect(p.message).toContain("all of Courtyard on its table join (40 guests)");
    expect(p.warnings.some(w => w.includes("table join"))).toBe(false);
    // Longer than a booking there: one join booking per round.
    const long = planNbi(input({ areaHolds: { section_courtyard: { seats: [60], minutes: 120, join: true as const, joinMin: 9 } } }));
    expect(long.reservations.map(r => [r.linkKey, r.startTime, r.partySize])).toEqual([
      ["section:section_courtyard#0.0", "18:00:00", 40], ["section:section_courtyard#1.0", "20:00:00", 40], ["section:section_courtyard#2.0", "22:00:00", 40],
    ]);
    expect(long.message).toContain("all of Courtyard on its table join (40 guests, 3 bookings)");
  });

  it("a table join: never fewer than its Min capacity, never more than it seats, and said", () => {
    const small = planNbi(input({ booking: booking({ guestCount: 6 }), areaHolds: { section_courtyard: { seats: [30], minutes: null, join: true as const, joinMin: 9 } } }));
    expect(small.reservations.map(r => r.partySize)).toEqual([9]);
    expect(small.warnings).toContain("Courtyard: 6 guests, fewer than the smallest party its table join takes, so its booking is for 9 (the join's Min capacity).");
    const big = planNbi(input({ areaHolds: { section_courtyard: { seats: [30], minutes: null, join: true as const, joinMin: 9 } } }));
    expect(big.reservations.map(r => r.partySize)).toEqual([30]);
    expect(big.warnings).toContain("Courtyard: 40 guests, more than its table join seats, so its booking is for 30.");
  });

  it("readAreaHolds keeps a join's one Capacity (up to 500) and its Min capacity", () => {
    expect(readAreaHolds({
      a: { seats: [40, 2], minutes: 90, join: true, joinMin: 9 },
      b: { seats: [600], join: true },
      c: { seats: [150], minutes: null },
      d: { seats: [20], join: true, joinMin: 50 },
    })).toEqual({
      a: { seats: [40], minutes: 90, join: true, joinMin: 9 },
      c: { seats: [150], minutes: null },
      // A Min capacity that doesn't fit: the whole join.
      d: { seats: [20], minutes: null, join: true, joinMin: 20 },
    });
  });

  it("an area not held whole is planned exactly as before, beside one that is", () => {
    const before = planNbi(input({ booking: booking({ spaceName: "Courtyard, Bar" }) }));
    const after = planNbi(input({ booking: booking({ spaceName: "Courtyard, Bar" }), areaHolds: holds }));
    const bar = (p: typeof before) => p.reservations.find(r => r.sectionId === "section_main")!;
    expect(bar(after)).toEqual(bar(before));
    expect(after.reservations.filter(r => r.sectionId === "section_courtyard")).toHaveLength(4);
  });

  it("a space can take more than one area (Restaurant also takes La Saletta)", () => {
    const p = planNbi(input({ mappings: [map(1, "section_courtyard"), map(1, "section_private")] }));
    expect(p.reservations.map(r => [r.sectionName, r.partySize])).toEqual([["Courtyard", 20], ["Private Room", 20]]);
  });

  it("held areas are read back safely from what's stored", () => {
    expect(readAreaHolds(null)).toEqual({});
    expect(readAreaHolds({ a: { seats: [2, "x", 0, 4], minutes: "90" }, b: { seats: [] }, c: "nope" })).toEqual({ a: { seats: [2, 4], minutes: null } });
  });
});
