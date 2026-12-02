import { describe, it, expect } from "vitest";
import {
  catalogStatuses, defaultConfirmedStatusId, readCatalog, safeTimeZone, scanCatalog, scanStart, scanWindows, unionAvailability, venueToday,
  type NbiCatalog,
} from "./catalog";
import { createPlatformClient, NbiError, type NbiTransport } from "./platformClient";
import { createFakeNbi, DEMO_KEY, DEMO_VENUE_ID } from "./testing/fakeNbi";
import type { AvailabilityDay } from "./types";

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
  it("scans the next 4 weeks in two 14-day windows, for 2 guests and then 1", () => {
    expect(scanWindows(TODAY)).toEqual([
      { startDate: "2026-12-03", endDate: "2026-12-16", partySize: 2 },
      { startDate: "2026-12-17", endDate: "2026-12-30", partySize: 2 },
      { startDate: "2026-12-03", endDate: "2026-12-16", partySize: 1 },
      { startDate: "2026-12-17", endDate: "2026-12-30", partySize: 1 },
    ]);
  });

  it("unions areas and services across every answer, sorted by name", () => {
    const a = [day("2026-12-03", [{ id: "service_dinner", name: "Dinner", sections: [["section_main", "Main Dining"], ["section_courtyard", "Courtyard"]] }])];
    const b = [day("2026-12-05", [
      { id: "service_lunch", name: "Lunch", sections: [["section_main", "Main Dining"]] },
      { id: "service_wine", name: "Wine Dinner", isEvent: true, sections: [["section_private", "Private Room"]] },
    ])];
    const out = unionAvailability([a, b, []], NOW);
    expect(out.sections.map(s => s.sectionName)).toEqual(["Courtyard", "Main Dining", "Private Room"]);
    expect(out.sections.find(s => s.sectionId === "section_main")!.serviceIds.sort()).toEqual(["service_dinner", "service_lunch"]);
    expect(out.services.map(s => [s.serviceName, s.isEvent])).toEqual([["Dinner", false], ["Lunch", false], ["Wine Dinner", true]]);
    expect(out.sections.every(s => s.lastSeenAt === NOW.toISOString())).toBe(true);
  });

  it("keeps areas seen before (with when they were last seen) and takes new names", () => {
    const earlier = new Date("2026-11-01T00:00:00Z");
    const previous = unionAvailability([[day("2026-11-02", [{ id: "service_dinner", name: "Dinner", sections: [["section_main", "Main"], ["section_old", "Old Terrace"]] }])]], earlier);
    const now = unionAvailability([[day("2026-12-03", [{ id: "service_dinner", name: "Dinner", sections: [["section_main", "Main Dining"]] }])]], NOW, { ...previous, statuses: [], tags: [] });
    expect(now.sections.find(s => s.sectionId === "section_main")).toMatchObject({ sectionName: "Main Dining", lastSeenAt: NOW.toISOString() });
    expect(now.sections.find(s => s.sectionId === "section_old")).toMatchObject({ sectionName: "Old Terrace", lastSeenAt: earlier.toISOString() });
  });

  it("ignores junk in an answer", () => {
    const junk = [[{ venueId: "1", date: TODAY, isVenueOpen: true, availableServices: [
      { serviceId: "", serviceName: "x", availableSections: [] },
      { serviceId: "service_ok", serviceName: "", availableSections: [{ sectionId: "", sectionName: "nope" }, null, { sectionId: "s1", sectionName: "" }] },
    ] }]] as unknown as AvailabilityDay[][];
    const out = unionAvailability(junk, NOW);
    expect(out.services.map(s => s.serviceName)).toEqual(["service_ok"]);
    expect(out.sections.map(s => s.sectionName)).toEqual(["s1"]);
  });

  it("finds every demo area from the fake, including ones only a party of 2 or diary-only tables reveal", async () => {
    const fake = createFakeNbi({ now: () => NOW });
    const client = createPlatformClient({ env: "uat", venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, transport: fake.fetch, limiter: null, origin: { override: "http://127.0.0.1:5491", nodeEnv: "test" } });
    const cat = await scanCatalog(client, TODAY, readCatalog(null), NOW);
    expect(cat.sections.map(s => s.sectionName)).toEqual(["Bar Leaners", "Courtyard", "Main Dining", "Private Room"]);
    expect(cat.services.map(s => s.serviceName)).toEqual(["Dinner", "Lunch", "Winemaker's Dinner"]);
    expect(cat.services.find(s => s.serviceId === "service_wine_dinner")!.isEvent).toBe(true);
    expect(cat.statuses.length).toBe(8);
    expect(cat.tags.map(t => t.name)).toContain("Function");
    expect(cat).toMatchObject({ scannedFrom: TODAY, scannedTo: "2026-12-30" });
    const avail = fake.requests.filter(r => r.path.endsWith("/availability"));
    expect(avail).toHaveLength(4);
    expect(avail.map(r => r.query.partySize)).toEqual(["2", "2", "1", "1"]);
    expect(avail.every(r => r.query.includeDiaryOnlyTables === "true" && r.query.includeWalkInOnlyTables === "true")).toBe(true);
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
      scanStart(TODAY), readCatalog(null), NOW,
    );

    it("keeps what the other windows found and counts the ones it skipped", async () => {
      const cat = await scan(refuse(400, url => /[?&]partySize=1(&|$)/.test(url)));
      expect(cat.skippedWindows).toBe(2);
      expect(cat.sections.map(s => s.sectionName)).toEqual(["Bar Leaners", "Courtyard", "Main Dining", "Private Room"]);
      // The second 14 days refused too (past the booking horizon, say).
      const later = await scan(refuse(404, url => url.includes("startDate=2026-12-18")));
      expect(later.skippedWindows).toBe(2);
      expect(later.sections.length).toBeGreaterThan(0);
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
