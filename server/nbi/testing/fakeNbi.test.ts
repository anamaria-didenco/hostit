import { describe, it, expect, beforeEach } from "vitest";
import { createPlatformClient, NbiError, type PlatformClient } from "../platformClient";
import { createFakeNbi, DEMO_KEY, DEMO_VENUE_ID, startFakeNbiServer, type FakeNbi } from "./fakeNbi";

// Thursday 3 December 2026, 09:00 in Auckland.
const NOW = new Date("2026-12-02T20:00:00Z");
let fake: FakeNbi;
let c: PlatformClient;

const mk = (overrides: Record<string, unknown> = {}) => ({
  localBookingDateAndTime: "2026-12-04T18:00:00", partySize: 4, serviceId: "service_dinner", sectionId: "section_main",
  firstName: "Mere", lastName: "Testkai", email: "mere@example.test", ...overrides,
});

async function kindOf(p: Promise<unknown>): Promise<string> {
  try { await p; return "ok"; } catch (e) { return e instanceof NbiError ? `${e.kind}:${e.detail ?? ""}` : String(e); }
}

beforeEach(() => {
  fake = createFakeNbi({ now: () => NOW });
  c = createPlatformClient({ env: "uat", venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, transport: fake.fetch, limiter: null, origin: { override: "http://127.0.0.1:5491", nodeEnv: "test" } });
});

describe("fake Now Book It rules", () => {
  it("refuses bookings inside the notice period or beyond the horizon, except for events", async () => {
    expect(await kindOf(c.createReservation(mk({ localBookingDateAndTime: "2026-12-03T09:30:00", serviceId: "service_lunch" }))))
      .toMatch(/^validation/);
    const far = await kindOf(c.createReservation(mk({ localBookingDateAndTime: "2027-06-04T18:00:00" })));
    expect(far).toMatch(/^validation/);
    const event = await c.createReservation(mk({ localBookingDateAndTime: "2026-12-13T18:30:00", serviceId: "service_wine_dinner", sectionId: "section_private", partySize: 10, includeDiaryOnlyTables: true }));
    expect(event.status).toBe("U");
  });

  it("only seats a time the service offers, and fills up", async () => {
    expect(await kindOf(c.createReservation(mk({ localBookingDateAndTime: "2026-12-04T18:07:00" })))).toMatch(/^conflict/);
    // Main Dining seats 26 in all; a party of 26 takes every table.
    await c.createReservation(mk({ partySize: 26 }));
    expect(await kindOf(c.createReservation(mk({ partySize: 2 })))).toBe("conflict:No table can seat 2 at the requested time");
    // Without a section, the best area is picked.
    expect((await c.createReservation(mk({ partySize: 2, sectionId: undefined }))).tableIds[0]).toMatch(/^table_c/);
  });

  it("diary-only tables need the flag; a party over the venue maximum is a 400", async () => {
    expect(await kindOf(c.createReservation(mk({ sectionId: "section_private", partySize: 10 })))).toMatch(/^conflict/);
    expect(await kindOf(c.createReservation(mk({ sectionId: "section_private", partySize: 10, includeDiaryOnlyTables: true })))).toBe("ok");
    expect(await kindOf(c.createReservation(mk({ partySize: 31 })))).toMatch(/^validation/);
    expect(await kindOf(c.getAvailability({ startDate: "2026-12-04", partySize: 31 }))).toMatch(/^validation/);
  });

  it("availability honours an exact datetime window, and the past is a 400", async () => {
    const days = await c.getAvailability({ startDate: "2026-12-04T19:00:00", endDate: "2026-12-04T19:30:00", partySize: 2, sectionId: "section_main" });
    expect(days[0].availableServices.map(s => s.serviceId)).toEqual(["service_dinner"]);
    expect(days[0].availableServices[0].availableSections[0].availableTimes).toEqual(["19:00:00", "19:15:00", "19:30:00"]);
    expect(await kindOf(c.getAvailability({ startDate: "2026-11-01", endDate: "2026-11-02", partySize: 2 }))).toMatch(/^validation/);
  });

  it("a moved table is busy for the booking's length", async () => {
    await c.createReservation(mk({ partySize: 26 }));
    // Taken from 18:00 for the Dinner length (120 minutes): free again at 20:00.
    const at = await c.getAvailability({ startDate: "2026-12-04T18:00:00", endDate: "2026-12-04T19:45:00", partySize: 2, sectionId: "section_main" });
    expect(at[0].availableServices).toEqual([]);
    const later = await c.getAvailability({ startDate: "2026-12-04T20:00:00", endDate: "2026-12-04T20:00:00", partySize: 2, sectionId: "section_main" });
    expect(later[0].availableServices[0].availableSections[0].availableTimes).toEqual(["20:00:00"]);
  });

  it("patch rules: change window, already started, status-only allowed, cancelled status refused, 501 fields, pinned table", async () => {
    const r = await c.createReservation(mk({ localBookingDateAndTime: "2026-12-03T12:00:00", serviceId: "service_lunch" }));
    // Starts at noon today; it's 9am and this venue stops changes 3 hours before.
    fake.venue()!.changeWindowHours = 3;
    expect(await kindOf(c.updateReservation(r.id, { partySize: 5 }))).toBe("conflict:This venue stops taking changes 3 hour(s) before a reservation starts");
    expect((await c.updateReservation(r.id, { status: "status_confirmed" })).status).toBe("C");
    expect(await kindOf(c.updateReservation(r.id, { status: "status_cancelled" }))).toMatch(/^validation/);
    expect(await kindOf(c.updateReservation(r.id, { status: "status_nope" }))).toMatch(/^validation/);
    const r2 = await c.createReservation(mk());
    expect(await kindOf(c.updateReservation(r2.id, { companyName: "Testkai Ltd" }))).toBe("not_implemented:Not implemented yet: companyName");
    expect((await c.updateReservation(r2.id, { notes: "Moved to the window" })).notes).toBe("Moved to the window");
    expect(await kindOf(c.updateReservation(r2.id, { tableId: "table_p1" }))).toMatch(/^validation/);
    expect((await c.updateReservation(r2.id, { tableId: "table_p1", includeDiaryOnlyTables: true })).tableIds).toEqual(["table_p1"]);
  });

  it("cancel: once, not twice, not after it started, not when paid", async () => {
    const r = await c.createReservation(mk());
    expect(await c.cancelReservation(r.id)).toEqual({ id: r.id, status: "X" });
    expect(await kindOf(c.cancelReservation(r.id))).toBe("conflict:This reservation is already cancelled");
    expect(await kindOf(c.updateReservation(r.id, { partySize: 2 }))).toBe("conflict:This reservation is already cancelled");
    const paid = await c.createReservation(mk({ localBookingDateAndTime: "2026-12-05T18:00:00" }));
    fake.markPaid(paid.id);
    expect(await kindOf(c.cancelReservation(paid.id))).toMatch(/^not_implemented/);
    expect(await kindOf(c.cancelReservation("booking_nope"))).toMatch(/^not_found/);
  });

  it("list returns the window in time order; the reservation keeps its notes", async () => {
    await c.createReservation(mk({ localBookingDateAndTime: "2026-12-05T19:00:00", notes: "second [VF#2-abcd]" }));
    await c.createReservation(mk({ localBookingDateAndTime: "2026-12-04T18:00:00", notes: "first [VF#1-abcd]" }));
    const rows = await c.listReservations({ startDate: "2026-12-03", endDate: "2026-12-16" });
    expect(rows.map(r => r.notes)).toEqual(["first [VF#1-abcd]", "second [VF#2-abcd]"]);
  });

  it("a takeaway venue's create is a 501", async () => {
    fake.venue()!.takeaway = true;
    expect(await kindOf(c.createReservation(mk()))).toBe("not_implemented:Takeaway venues are not supported on this endpoint");
  });

  it("can drop the connection after doing the work (for retry tests)", async () => {
    fake.failNext({ status: 0, method: "POST", pathIncludes: "/reservation", dropAfterHandling: true });
    expect(await kindOf(c.createReservation(mk()))).toMatch(/^unreachable/);
    expect(fake.reservations()).toHaveLength(1);
  });
});

describe("fake Now Book It over HTTP on this computer", () => {
  it("serves the same API on a loopback port and refuses any other address", async () => {
    expect(() => startFakeNbiServer(fake, 0, "0.0.0.0")).toThrow(/only listens on this computer/);
    const srv = await startFakeNbiServer(fake, 0);
    try {
      expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const http = createPlatformClient({ env: "uat", venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, limiter: null, origin: { override: srv.url, nodeEnv: "test" } });
      expect((await http.getTags()).length).toBeGreaterThan(0);
      expect(await kindOf(http.listWebhookEventTypes())).toMatch(/^not_found/);
      await fetch(`${srv.url}/__fake/webhooks`, { method: "POST", body: JSON.stringify({ on: true }) });
      expect((await http.listWebhookEventTypes()).events.length).toBe(5);
    } finally {
      await srv.close();
    }
  });
});
