import { describe, it, expect } from "vitest";
import {
  bookingWindows, buildCatalog, catalogStatuses, defaultConfirmedStatusId, readCatalog, safeTimeZone, scanCatalog, scanStart, scanWindows, venueToday, weekday,
  type NbiCatalog,
} from "./catalog";
import { createPlatformClient, NbiError, type NbiTransport } from "./platformClient";
import { createFakeNbi, DEMO_KEY, DEMO_VENUE_ID } from "./testing/fakeNbi";
import type { AvailabilityDay, Reservation } from "./types";

const NOW = new Date("2026-12-02T20:00:00Z"); // Thu 3 Dec 2026, 09:00 Auckland
const TODAY = "2026-12-03";

const day = (date: string, services: { id: string; name: string; isEvent?: boolean; sections: [string, string][] }[]): AvailabilityDay => ({
  venueId: "1", date, isVenueOpen: true,
  availableServices: services.map(s => ({
    serviceId: s.id, serviceName: s.name, continuesBack: false, continuesNext: false, isEvent: !!s.isEvent, policyAgreementRequired: false,
    availableSections: s.sections.map(([sectionId, sectionName]) => ({ sectionId, sectionName, availableTimes: ["18:00:00"] })),
  })),
});

describe("finding a venue's areas", () => {
  it("scans 12 weeks for 2 guests and 4 weeks for 1, 14 days at a time; bookings 2 weeks back and ahead", () => {
    const w = scanWindows("2026-12-04");
    expect(w.filter(x => x.partySize === 2)).toHaveLength(6);
    expect(w.filter(x => x.partySize === 1)).toHaveLength(2);
    expect(w[0]).toEqual({ startDate: "2026-12-04", endDate: "2026-12-17", partySize: 2 });
    expect(w[5]).toEqual({ startDate: "2027-02-12", endDate: "2027-02-25", partySize: 2 });
    expect(w[7]).toEqual({ startDate: "2026-12-18", endDate: "2026-12-31", partySize: 1 });
    expect(bookingWindows(TODAY)).toEqual([
      { startDate: "2026-11-19", endDate: "2026-12-02" },
      { startDate: "2026-12-03", endDate: "2026-12-16" },
    ]);
  });

  it("lists areas and services from every answer, sorted by name, with the days each service offers each area", () => {
    const a = [day("2026-12-04", [{ id: "service_dinner", name: "Dinner", sections: [["section_main", "Main Dining"], ["section_courtyard", "Courtyard"]] }])];
    const b = [day("2026-12-05", [
      { id: "service_lunch", name: "Lunch", sections: [["section_main", "Main Dining"]] },
      { id: "service_dinner", name: "Dinner", sections: [["section_main", "Main Dining"]] },
      { id: "service_wine", name: "Wine Dinner", isEvent: true, sections: [["section_private", "Private Room"]] },
    ])];
    const out = buildCatalog([a, b, []], [], NOW);
    expect(out.sections.map(s => s.sectionName)).toEqual(["Courtyard", "Main Dining", "Private Room"]);
    const main = out.sections.find(s => s.sectionId === "section_main")!;
    expect(main.serviceIds.sort()).toEqual(["service_dinner", "service_lunch"]);
    // 4 Dec 2026 is a Friday (5), the 5th a Saturday (6).
    expect(main.serviceDays).toEqual({ service_dinner: [5, 6], service_lunch: [6] });
    expect(out.services.map(s => [s.serviceName, s.isEvent, s.days])).toEqual([["Dinner", false, [5, 6]], ["Lunch", false, [6]], ["Wine Dinner", true, [6]]]);
    expect(out.sections.every(s => s.lastSeenAt === NOW.toISOString())).toBe(true);
    expect(weekday("2026-12-06")).toBe(0);
  });

  it("drops areas and services that weren't seen, unless a space uses them", () => {
    const earlier = new Date("2026-11-01T00:00:00Z");
    const previous = buildCatalog([[day("2026-11-02", [
      { id: "service_dinner", name: "Dinner", sections: [["section_main", "Main"], ["section_old", "Old Terrace"], ["section_gone", "Gone Bar"]] },
      { id: "service_brunch", name: "Brunch", sections: [["section_main", "Main"]] },
    ])]], [], earlier);
    const prev = { ...previous, statuses: [], tags: [] };
    const now = buildCatalog([[day("2026-12-04", [{ id: "service_dinner", name: "Dinner", sections: [["section_main", "Main Dining"]] }])]], [], NOW, prev,
      { sectionIds: ["section_old"], serviceIds: ["service_brunch"] });
    expect(now.sections.find(s => s.sectionId === "section_main")).toMatchObject({ sectionName: "Main Dining", lastSeenAt: NOW.toISOString() });
    expect(now.sections.find(s => s.sectionId === "section_old")).toMatchObject({ sectionName: "Old Terrace", lastSeenAt: earlier.toISOString() });
    expect(now.sections.some(s => s.sectionId === "section_gone")).toBe(false);
    expect(now.services.map(s => s.serviceId).sort()).toEqual(["service_brunch", "service_dinner"]);
    expect(buildCatalog([], [], NOW, prev).sections).toEqual([]);
  });

  it("bookings add services and areas availability didn't show, and nothing about the guest", () => {
    const booking = (over: Partial<Reservation>): Reservation => ({
      id: "booking_x", bookingDateTime: "2026-11-22T11:00:00", partySize: 4, tableIds: ["table_r1"], tagIds: [], optionsSelected: [],
      paymentDetails: { paymentType: "NoPayment", total: 0, paid: 0, state: "None" }, subscribed: false,
      diner: { firstName: "Guest", email: "guest@example.test" }, ...over,
    });
    const avail = [[day("2026-12-04", [{ id: "service_dinner", name: "Dinner", sections: [["section_main", "Main Dining"]] }])]];
    const out = buildCatalog(avail, [
      booking({ service: { id: "service_brunch", name: "Brunch" }, requestedSectionId: "section_rooftop" }),
      booking({ service: { id: "service_dinner", name: "Dinner" }, requestedSectionId: "section_main", bookingDateTime: "2026-11-24T19:00:00" }),
      booking({ service: { id: "service_waitlist", name: "Wait" }, requestedSectionId: "section_wait", reservationType: "WaitList" }),
    ], NOW);
    // 22 Nov 2026 is a Sunday.
    expect(out.services.find(s => s.serviceId === "service_brunch")).toMatchObject({ serviceName: "Brunch", days: [0] });
    // Availability already said when dinner runs; a booking doesn't add days.
    expect(out.services.find(s => s.serviceId === "service_dinner")!.days).toEqual([5]);
    expect(out.sections.find(s => s.sectionId === "section_rooftop")).toMatchObject({ sectionName: "section_rooftop", nameUnknown: true, serviceIds: ["service_brunch"] });
    // Named areas first.
    expect(out.sections.map(s => s.sectionId)).toEqual(["section_main", "section_rooftop"]);
    expect(out.services.some(s => s.serviceId === "service_waitlist")).toBe(false);
    expect(JSON.stringify(out)).not.toMatch(/Guest|example\.test/);
    // A later scan that sees it in availability gives it its name.
    const named = buildCatalog([[day("2026-12-06", [{ id: "service_brunch", name: "Brunch", sections: [["section_rooftop", "Rooftop"]] }])]], [], NOW, { ...out, statuses: [], tags: [] });
    expect(named.sections[0]).toMatchObject({ sectionName: "Rooftop" });
    expect(named.sections[0].nameUnknown).toBeUndefined();
  });

  it("ignores junk in an answer", () => {
    const junk = [[{ venueId: "1", date: TODAY, isVenueOpen: true, availableServices: [
      { serviceId: "", serviceName: "x", availableSections: [] },
      { serviceId: "service_ok", serviceName: "", availableSections: [{ sectionId: "", sectionName: "nope" }, null, { sectionId: "s1", sectionName: "" }] },
    ] }]] as unknown as AvailabilityDay[][];
    const out = buildCatalog(junk, [null, { bookingDateTime: 5 }] as unknown as Reservation[], NOW);
    expect(out.services.map(s => s.serviceName)).toEqual(["service_ok"]);
    expect(out.sections.map(s => s.sectionName)).toEqual(["s1"]);
  });

  it("finds every demo area from the stand-in, with services and days, reading only", async () => {
    const fake = createFakeNbi({ now: () => NOW });
    const client = createPlatformClient({ env: "uat", venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, transport: fake.fetch, limiter: null, origin: { override: "http://127.0.0.1:5491", nodeEnv: "test" } });
    const cat = await scanCatalog(client, TODAY, readCatalog(null), NOW);
    expect(cat.sections.map(s => s.sectionName)).toEqual(["Bar Leaners", "Courtyard", "Main Dining", "Private Room"]);
    expect(cat.services.map(s => s.serviceName)).toEqual(["Dinner", "Lunch", "Winemaker's Dinner"]);
    expect(cat.services.find(s => s.serviceId === "service_wine_dinner")!.isEvent).toBe(true);
    // Dinner runs Tuesday to Sunday.
    expect(cat.sections.find(s => s.sectionId === "section_main")!.serviceDays!.service_dinner).toEqual([0, 2, 3, 4, 5, 6]);
    expect(cat.statuses.length).toBe(8);
    expect(cat.tags.map(t => t.name)).toContain("Function");
    expect(cat).toMatchObject({ scannedFrom: "2026-12-04", scannedTo: "2027-02-25", bookingsRead: true, weeksRead: 12 });
    const avail = fake.requests.filter(r => r.path.endsWith("/availability"));
    expect(avail.map(r => r.query.partySize)).toEqual(["2", "2", "2", "2", "2", "2", "1", "1"]);
    expect(avail.every(r => r.query.includeDiaryOnlyTables === "true" && r.query.includeWalkInOnlyTables === "true")).toBe(true);
    expect(fake.requests.filter(r => !r.path.endsWith("/availability") && r.query.startDate)).toHaveLength(2);
    expect(fake.writes()).toEqual([]);
  });

  it("starts from tomorrow, so VenueFlow's today is never Now Book It's yesterday", () => {
    expect(scanStart(TODAY)).toBe("2026-12-04");
    expect(scanStart("2026-12-31")).toBe("2027-01-01");
  });

  describe("when Now Book It refuses some of the windows", () => {
    const LOCAL = { override: "http://127.0.0.1:5491", nodeEnv: "test" };
    const refuse = (status: number, test: (url: string) => boolean): NbiTransport => {
      const fake = createFakeNbi({ now: () => NOW });
      return (url, init) => test(url)
        ? Promise.resolve(new Response(JSON.stringify(status === 400
          ? { code: "ValidationError", message: "Query parameters failed validation", requestId: "req-1", errors: { partySize: ["too small"] } }
          : { code: "Error", message: "No", requestId: "req-2" }), { status, headers: { "content-type": "application/json" } }))
        : fake.fetch(url, init);
    };
    const scan = (transport: NbiTransport) => scanCatalog(
      createPlatformClient({ env: "uat", venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, transport, limiter: null, origin: LOCAL }),
      TODAY, readCatalog(null), NOW,
    );
    const isList = (url: string) => !url.includes("/availability") && url.includes("startDate=");

    it("keeps what the other windows found; past a refusal it stops asking", async () => {
      const cat = await scan(refuse(400, url => /[?&]partySize=1(&|$)/.test(url)));
      expect(cat.sections.map(s => s.sectionName)).toEqual(["Bar Leaners", "Courtyard", "Main Dining", "Private Room"]);
      // Refused from the third fortnight (past how far ahead it books, say).
      const later = await scan(refuse(404, url => /startDate=2027-01-01/.test(url) && /partySize=2/.test(url)));
      expect(later.sections.length).toBeGreaterThan(0);
      expect(later).toMatchObject({ scannedTo: "2026-12-31", weeksRead: 4 });
    });

    it("bookings it can't read are skipped; the areas still come from availability", async () => {
      const cat = await scan(refuse(403, isList));
      expect(cat.bookingsRead).toBe(false);
      expect(cat.sections).toHaveLength(4);
      await expect(scan(refuse(500, isList))).rejects.toMatchObject({ kind: "server" });
    });

    it("still fails when the first window is refused, or for anything but a refusal", async () => {
      await expect(scan(refuse(400, url => url.includes("startDate=2026-12-04") && /partySize=2/.test(url)))).rejects.toBeInstanceOf(NbiError);
      await expect(scan(refuse(401, url => /[?&]partySize=1(&|$)/.test(url)))).rejects.toMatchObject({ kind: "auth" });
      await expect(scan(refuse(500, url => /[?&]partySize=1(&|$)/.test(url)))).rejects.toMatchObject({ kind: "server" });
    });
  });

  it("suggests the first confirmed status the venue shows, skipping hidden ones", () => {
    const statuses = catalogStatuses([
      { id: "status_confirmed_old", code: "C", name: "Confirmed (old)", hide: true, order: 0 },
      { id: "status_unconfirmed", code: "U", name: "Unconfirmed", order: 1 },
      { id: "status_function", code: "C", name: "Function", order: 4 },
      { id: "status_confirmed", code: "C", name: "Confirmed", order: 2 },
    ]);
    expect(defaultConfirmedStatusId(statuses)).toBe("status_confirmed");
    expect(defaultConfirmedStatusId(catalogStatuses([{ id: "u", code: "U", name: "U" }]))).toBeNull();
  });

  it("reads a stored catalog defensively", () => {
    expect(readCatalog(null)).toEqual({ sections: [], services: [], statuses: [], tags: [] });
    expect(readCatalog({ sections: "x", tags: [{ id: "t", name: "T", group: null }, { nope: 1 }] }).tags).toEqual([{ id: "t", name: "T", group: null }]);
    const c: NbiCatalog = { sections: [], services: [], statuses: [], tags: [], scannedFrom: TODAY };
    expect(readCatalog(JSON.parse(JSON.stringify(c)))).toEqual(c);
  });

  it("uses the venue's time zone for today, falling back to Auckland", () => {
    expect(venueToday("Pacific/Auckland", NOW)).toBe("2026-12-03");
    expect(venueToday("Europe/London", NOW)).toBe("2026-12-02");
    expect(safeTimeZone("Not/AZone")).toBe("Pacific/Auckland");
    expect(safeTimeZone(null)).toBe("Pacific/Auckland");
  });
});
