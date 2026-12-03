import { describe, it, expect } from "vitest";
import { zonedWallTimeToDate } from "@shared/eventDate";
import { defaultStatusMap, effectiveStatusMap, eventLink, FALLBACK_STATUS_MAP, planPos, tableSpecOf, type PosPlanInput } from "./posPlan";
import { catalogPosStatuses } from "./catalog";
import { demoPosStatuses } from "./testing/fakePos";

const TZ = "Pacific/Auckland";
const NOW = new Date("2026-12-01T00:00:00Z");
const at = (day: string, hhmm: string) => {
  const [y, m, d] = day.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  return zonedWallTimeToDate(y, m, d, h, mi, TZ);
};
const STATUSES = catalogPosStatuses(demoPosStatuses());

function input(over: Partial<PosPlanInput> = {}, booking: Partial<NonNullable<PosPlanInput["booking"]>> = {}): PosPlanInput {
  return {
    bookingId: 12,
    booking: {
      id: 12, status: "confirmed", leadId: null, firstName: "Ana", lastName: "Testwhetu", email: "ana@example.test", eventType: "Birthday dinner",
      eventDate: at("2026-12-18", "18:00"), eventEndDate: at("2026-12-18", "22:30"), guestCount: 30, finalGuestCount: null, spaceName: "Restaurant",
      nbiBookingId: null, createdAt: new Date("2026-11-20T00:00:00Z"), nbiNotes: null, nbiTableIds: null,
      ...booking,
    },
    tz: TZ, now: NOW,
    spaces: [{ id: 1, name: "Restaurant", maxCapacity: 40 }, { id: 2, name: "La Saletta", maxCapacity: 20 }, { id: 3, name: "Bar", maxCapacity: 30 }],
    mappings: [
      { spaceId: 1, sectionId: "sec_restaurant", sectionName: "Restaurant", tableIds: [], tableNames: [], current: true },
      { spaceId: 1, sectionId: "sec_saletta", sectionName: "La Saletta", tableIds: [], tableNames: [], current: true },
      { spaceId: 2, sectionId: "sec_saletta", sectionName: "La Saletta", tableIds: [], tableNames: [], current: true },
      { spaceId: 3, sectionId: "sec_bar", sectionName: "Bar", tableIds: ["tbl_b1", "tbl_b2"], tableNames: ["B1", "B2"], current: true },
    ],
    phone: "021 123 4567",
    runsheetEndTime: null,
    statusMap: defaultStatusMap(STATUSES),
    hasLinks: false, hasActiveLinks: false, liveSince: null, explicitSend: false,
    appUrl: "https://venueflow.example.test",
    ...over,
  };
}

describe("POS status names (the Function Tracker way)", () => {
  it("defaults tentative to Unconfirmed, confirmed to Confirmed, cancelled to Cancelled, finished to Finished", () => {
    expect(defaultStatusMap(STATUSES)).toEqual({ tentative: "Unconfirmed", confirmed: "Confirmed", cancelled: "Cancelled", finished: "Finished" });
  });
  it("uses the usual names before Now Book It's list is known", () => {
    expect(defaultStatusMap([])).toEqual(FALLBACK_STATUS_MAP);
  });
  it("keeps the owner's choice, but not a name Now Book It no longer has", () => {
    expect(effectiveStatusMap({ tentative: "Arrived", confirmed: "Gone" }, STATUSES)).toMatchObject({ tentative: "Arrived", confirmed: "Confirmed" });
    expect(effectiveStatusMap({ tentative: null }, STATUSES).tentative).toBeNull();
  });
});

describe("planPos", () => {
  it("sends a tentative event as Unconfirmed", () => {
    const p = planPos(input({}, { status: "tentative" }));
    expect(p.kind).toBe("send");
    expect(p.desired!.status).toBe("Unconfirmed");
  });

  it("doesn't send tentative events when the owner turned that off", () => {
    const p = planPos(input({ statusMap: { ...defaultStatusMap(STATUSES), tentative: null } }, { status: "tentative" }));
    expect(p.kind).toBe("leave");
    expect(p.reason).toBe("not_confirmed");
  });

  it("books a space mapped to two areas (Restaurant + La Saletta) as one booking taking every free table of both", () => {
    const p = planPos(input());
    const d = p.desired!;
    expect(p.kind).toBe("send");
    expect(d.areas.map(a => a.sectionId).sort()).toEqual(["sec_restaurant", "sec_saletta"]);
    expect(d.areas.every(a => a.tableIds.length === 0)).toBe(true);
    expect(d.status).toBe("Confirmed");
    expect(p.message).toContain("all of La Saletta and all of Restaurant");
  });

  it("uses the event's whole length", () => {
    const d = planPos(input()).desired!;
    expect(d.durationMinutes).toBe(270);
    expect(d.fields.startTime).toBe("18:00:00");
  });

  it("uses the tables chosen for a space", () => {
    const d = planPos(input({}, { spaceName: "Bar" })).desired!;
    expect(d.areas).toEqual([{ sectionId: "sec_bar", sectionName: "Bar", tableIds: ["tbl_b1", "tbl_b2"], tableNames: ["B1", "B2"] }]);
  });

  it("uses the tables chosen on the event over its spaces'", () => {
    const d = planPos(input({}, { nbiTableIds: ["tbl_r1", "tbl_r2"] })).desired!;
    expect(d.eventTableIds).toEqual(["tbl_r1", "tbl_r2"]);
    expect(d.fields.tableSpec).toBe("ids:tbl_r1,tbl_r2");
  });

  it("puts the event's own Now Book It notes first and links back to the event", () => {
    const d = planPos(input({}, { nbiNotes: "Long table, cake at 9" })).desired!;
    expect(d.fields.notesBody.startsWith("Long table, cake at 9\n")).toBe(true);
    expect(d.fields.link).toBe("https://venueflow.example.test/event/12");
  });

  it("sends the client's phone in international format", () => {
    expect(planPos(input()).desired!.fields.phone).toBe("+64211234567");
  });

  it("doesn't need an email or phone (Now Book It's POS API doesn't)", () => {
    const p = planPos(input({ phone: null }, { email: null }));
    expect(p.kind).toBe("send");
  });

  it("marks a cancelled event's booking Cancelled when one was sent, and sends nothing otherwise", () => {
    const sent = planPos(input({ hasLinks: true, hasActiveLinks: true }, { status: "cancelled" }));
    expect(sent.kind).toBe("cancel");
    expect(sent.statusName).toBe("Cancelled");
    expect(planPos(input({}, { status: "cancelled" })).kind).toBe("leave");
  });

  it("marks a finished event's booking Finished", () => {
    const p = planPos(input({ hasLinks: true, hasActiveLinks: true }, { status: "finished", eventDate: at("2026-11-28", "18:00"), eventEndDate: at("2026-11-28", "21:00") }));
    expect(p.kind).toBe("status");
    expect(p.statusName).toBe("Finished");
  });

  it("cancels a deleted event's booking", () => {
    const p = planPos({ ...input({ hasLinks: true, hasActiveLinks: true }), booking: null });
    expect(p.kind).toBe("cancel");
  });

  it("doesn't send by itself an event made before Send for real, unless the owner chooses it", () => {
    const liveSince = new Date("2026-11-25T00:00:00Z");
    expect(planPos(input({ liveSince })).reason).toBe("before_live");
    expect(planPos(input({ liveSince, explicitSend: true })).kind).toBe("send");
    expect(planPos(input({ liveSince }, { createdAt: new Date("2026-11-26T00:00:00Z") })).kind).toBe("send");
  });

  it("holds back a space that isn't linked to an area", () => {
    const p = planPos(input({}, { spaceName: "Restaurant, Garden" }));
    expect(p.kind).toBe("send");
    expect(p.freeze).toBe(true);
    expect(p.problems[0].code).toBe("unmatched_space");
  });

  it("changes its hash when the tables or status change, not otherwise", () => {
    const a = planPos(input()).desired!.hash;
    expect(planPos(input()).desired!.hash).toBe(a);
    expect(planPos(input({}, { status: "tentative" })).desired!.hash).not.toBe(a);
    expect(planPos(input({}, { nbiTableIds: ["tbl_r1"] })).desired!.hash).not.toBe(a);
  });

  it("table specs are order-independent", () => {
    expect(tableSpecOf([{ sectionId: "a", sectionName: "A", tableIds: ["2", "1"], tableNames: [] }], null))
      .toBe(tableSpecOf([{ sectionId: "a", sectionName: "A", tableIds: ["1", "2"], tableNames: [] }], null));
  });

  it("only links back from an https address", () => {
    expect(eventLink("http://localhost:3000", 1)).toBeNull();
    expect(eventLink("https://venueflowhq.com/", 7)).toBe("https://venueflowhq.com/event/7");
  });
});
