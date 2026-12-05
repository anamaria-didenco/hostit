import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { getDb } from "../db";
import { bookings, eventSpaces, nbiAreaMappings, nbiConnections, nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, venueSettings } from "../../drizzle/schema";
import { zonedWallTimeToDate } from "@shared/eventDate";
import { __setNbiLimiterForTests, __setPosTransportForTests } from "./connection";
import { createFakePos, DEMO_POS_KEY, DEMO_POS_KEY_OTHER_VENUE, DEMO_POS_KEY_UNLINKED, otherVenuePosSections, type FakePos } from "./testing/fakePos";
import { processNbiQueue } from "./jobs";

/**
 * Now Book It the Function Tracker way (the POS key): connect, map spaces to
 * areas and tables, then events go in with their whole length, their tables
 * and the status chosen for their VenueFlow status. Real database, in-process
 * fake POS API, invented data; skipped without DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 981000 + Math.floor(Math.random() * 8999);
const TZ = "Pacific/Auckland";

const user = (id: number) => ({
  id, openId: `nbi-pos-${id}`, email: "owner@example.test", name: "Owner", loginMethod: "local", role: "admin",
  createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
}) as any;
const ctx = (): TrpcContext => ({
  user: user(OWNER), isTeamMember: false, isStaff: false, actorName: null,
  req: { protocol: "https", headers: {} } as unknown as TrpcContext["req"],
  res: { clearCookie: () => {} } as unknown as TrpcContext["res"],
});

function nzDay(ahead: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const dt = new Date(`${today}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + ahead);
  return dt.toISOString().slice(0, 10);
}
const at = (day: string, hhmm: string) => {
  const [y, m, dd] = day.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  return zonedWallTimeToDate(y, m, dd, h, mi, TZ);
};

d("Now Book It the Function Tracker way (POS key, DB + fake)", () => {
  const owner = appRouter.createCaller(ctx());
  let fake: FakePos;
  const space: Record<string, number> = {};
  const DAY = nzDay(12);
  const db = async () => (await getDb())!;
  const drain = () => processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 1000) });
  const linksOf = async (bookingId: number) => (await db()).select().from(nbiLinks).where(and(eq(nbiLinks.ownerId, OWNER), eq(nbiLinks.bookingId, bookingId))).orderBy(nbiLinks.id);
  const posBooking = (id: string | null | undefined) => (id ? fake.bookings.get(id) : undefined);
  async function event(over: Partial<typeof bookings.$inferInsert> = {}): Promise<number> {
    const [b] = await (await db()).insert(bookings).values({
      ownerId: OWNER, firstName: "Ana", lastName: "Testwhetu", email: "ana@example.test", eventType: "Birthday dinner",
      eventDate: at(DAY, "18:00"), eventEndDate: at(DAY, "22:00"), guestCount: 30, spaceName: "Restaurant", status: "tentative", ...over,
    }).returning({ id: bookings.id });
    return b.id;
  }
  async function connectLive() {
    await owner.nbi.saveKey({ kind: "pos", apiKey: DEMO_POS_KEY, env: "uat" });
    const t = await owner.nbi.testConnection();
    expect(t.ok).toBe(true);
    const areas = await owner.nbi.listAreas();
    await owner.nbi.savePosMappings({
      expectedConnectionKey: areas.connectionKey,
      rows: [
        { spaceId: space.Restaurant, areas: [{ sectionId: "sec_restaurant", tableIds: [] }, { sectionId: "sec_saletta", tableIds: [] }] },
        { spaceId: space.Bar, areas: [{ sectionId: "sec_bar", tableIds: ["tbl_b1"] }] },
      ],
    });
    await owner.nbi.setMode({ mode: "live", confirmLive: true });
    // Events made before "Send for real" aren't sent by themselves.
    await (await db()).update(nbiConnections).set({ liveSince: new Date(Date.now() - 3600_000) }).where(eq(nbiConnections.ownerId, OWNER));
  }

  beforeAll(async () => {
    vi.stubEnv("NBI_POS_BASE_URL", "http://127.0.0.1:5493");
    __setNbiLimiterForTests(null);
    const x = await db();
    await x.insert(venueSettings).values({ ownerId: OWNER, name: "NBI POS Test Venue", slug: `nbi-pos-${OWNER}`, timezone: TZ });
    for (const name of ["Restaurant", "Bar"]) {
      const [s] = await x.insert(eventSpaces).values({ ownerId: OWNER, name, maxCapacity: 60 }).returning({ id: eventSpaces.id });
      space[name] = s.id;
    }
  });

  beforeEach(async () => {
    fake = createFakePos();
    __setPosTransportForTests(fake.fetch);
    const x = await db();
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, nbiAreaMappings, nbiConnections, venueNotifications]) await x.delete(t).where(eq(t.ownerId, OWNER));
    await x.delete(bookings).where(eq(bookings.ownerId, OWNER));
  });

  afterAll(async () => {
    __setPosTransportForTests(null);
    __setNbiLimiterForTests(undefined);
    vi.unstubAllEnvs();
    const x = await db();
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, nbiAreaMappings, nbiConnections, venueNotifications, bookings, eventSpaces, venueSettings]) await x.delete(t).where(eq(t.ownerId, OWNER));
  });

  it("connects with a POS key (no venue ID) and reads areas, tables and statuses", async () => {
    await owner.nbi.saveKey({ kind: "pos", apiKey: DEMO_POS_KEY, env: "uat" });
    const t = await owner.nbi.testConnection();
    expect(t.ok).toBe(true);
    expect(t.connection.kind).toBe("pos");
    expect(t.connection.statusMap).toEqual({ tentative: "Unconfirmed", confirmed: "Confirmed", cancelled: "Cancelled", finished: "Finished" });
    const areas = await owner.nbi.listAreas();
    expect(areas.kind).toBe("pos");
    expect(areas.sections.find(s => s.sectionId === "sec_saletta")?.tables?.map(t2 => t2.name)).toEqual(["S1", "S2"]);
    // The key never comes back.
    expect(JSON.stringify(t.connection)).not.toContain(DEMO_POS_KEY);
  });

  it("explains a key that isn't linked to a venue", async () => {
    await owner.nbi.saveKey({ kind: "pos", apiKey: DEMO_POS_KEY_UNLINKED, env: "uat" });
    const t = await owner.nbi.testConnection();
    expect(t.ok).toBe(false);
    expect(t.status).toBe("auth_failed");
    expect(t.message).toContain("Dashboard → Integrations");
  });

  it("sends a tentative event as Unconfirmed, for its whole length, on every free table of Restaurant and La Saletta", async () => {
    await connectLive();
    fake.addDinerBooking(`${DAY} 19:00`, ["tbl_r1"]);
    const id = await event();
    await drain();
    const [link] = await linksOf(id);
    expect(link.state).toBe("live");
    const b = posBooking(link.nbiReservationId)!;
    expect(b.status).toBe("Unconfirmed");
    expect(b.duration).toBe(240);
    expect(b.time).toBe(`${DAY} 18:00`);
    expect(b.people).toBe(30);
    // R1 is taken by a diner; every other table of both areas is held.
    expect([...b.tables].sort()).toEqual(["tbl_r2", "tbl_r3", "tbl_r4", "tbl_s1", "tbl_s2"]);
    expect(b.notes).toContain(link.refToken);
    expect(b.links[0]?.linkURL).toMatch(new RegExp(`/event/${id}$`));
  });

  it("confirming the event changes its status in Now Book It; cancelling marks it Cancelled", async () => {
    await connectLive();
    const id = await event();
    await drain();
    const [link] = await linksOf(id);
    await (await db()).update(bookings).set({ status: "confirmed" }).where(eq(bookings.id, id));
    await drain();
    expect(posBooking(link.nbiReservationId)!.status).toBe("Confirmed");
    await (await db()).update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, id));
    await drain();
    expect(posBooking(link.nbiReservationId)!.status).toBe("Cancelled");
    expect((await linksOf(id))[0].state).toBe("cancelled");
  });

  it("moving the event moves the booking and keeps its tables; guests and length follow", async () => {
    await connectLive();
    const id = await event({ spaceName: "Bar", guestCount: 4 });
    await drain();
    const [link] = await linksOf(id);
    expect(posBooking(link.nbiReservationId)!.tables).toEqual(["tbl_b1"]);
    await (await db()).update(bookings).set({ eventDate: at(DAY, "19:30"), eventEndDate: at(DAY, "21:00"), guestCount: 6 }).where(eq(bookings.id, id));
    await drain();
    const b = posBooking(link.nbiReservationId)!;
    expect(b.time).toBe(`${DAY} 19:30`);
    expect(b.duration).toBe(90);
    expect(b.people).toBe(6);
    expect(b.tables).toEqual(["tbl_b1"]);
    expect(fake.bookings.size).toBe(1);
  });

  it("an event's own notes and tables reach Now Book It", async () => {
    await connectLive();
    const id = await event({ status: "confirmed" });
    await drain();
    await owner.nbi.setEventNbi({ bookingId: id, notes: "Long table, cake at 9", tableIds: ["tbl_r3", "tbl_r4"] });
    await drain();
    const [link] = await linksOf(id);
    const b = posBooking(link.nbiReservationId)!;
    expect(b.notes?.startsWith("Long table, cake at 9")).toBe(true);
    expect([...b.tables].sort()).toEqual(["tbl_r3", "tbl_r4"]);
  });

  it("a create whose answer was lost is found by its reference, not added twice", async () => {
    await connectLive();
    fake.faults.push({ path: "/Bookings", kind: "500_after_save" });
    const id = await event();
    await drain();
    expect(fake.bookings.size).toBe(1);
    expect((await linksOf(id))[0].state).toBe("pending");
    // The next run (a minute later) finds it.
    await (await db()).update(nbiLinks).set({ updatedAt: new Date(Date.now() - 120_000) }).where(eq(nbiLinks.bookingId, id));
    await (await db()).update(nbiQueue).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(nbiQueue.bookingId, id));
    await drain();
    expect(fake.bookings.size).toBe(1);
    const [link] = await linksOf(id);
    expect(link.state).toBe("live");
    expect(link.nbiReservationId).toBe([...fake.bookings.keys()][0]);
  });

  it("Preview only sends nothing and logs what it would do", async () => {
    await connectLive();
    await owner.nbi.setMode({ mode: "preview" });
    const from = fake.requests.length;
    const id = await event();
    await drain();
    expect(fake.bookings.size).toBe(0);
    expect(fake.requests.slice(from).some(r => r.method !== "GET")).toBe(false);
    const log = await (await db()).select().from(nbiSyncLog).where(and(eq(nbiSyncLog.ownerId, OWNER), eq(nbiSyncLog.bookingId, id)));
    expect(log.some(l => l.outcome === "would" && l.summary.includes("Unconfirmed"))).toBe(true);
  });

  it("an event made before Send for real waits for the owner, then Send now adds it", async () => {
    const id = await event();
    await (await db()).update(bookings).set({ createdAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(bookings.id, id));
    await connectLive();
    await (await db()).update(bookings).set({ guestCount: 31 }).where(eq(bookings.id, id));
    await drain();
    expect(fake.bookings.size).toBe(0);
    const r = await owner.nbi.sendNow({ bookingId: id });
    expect(r.ok).toBe(true);
    expect(fake.bookings.size).toBe(1);
  });

  it("lists tentative and confirmed events for Send existing events", async () => {
    await connectLive();
    const a = await event();
    const b = await event({ status: "confirmed", firstName: "Bo" });
    await event({ status: "cancelled", firstName: "Cy" });
    const r = await owner.nbi.existingEvents();
    expect(r.ready).toBe(true);
    expect(r.events.map(e => e.bookingId).sort()).toEqual([a, b].sort());
  });

  it("warns when an area isn't all held (a diner already has a table), and Send now adds the table once it's free", async () => {
    await connectLive();
    const diner = fake.addDinerBooking(`${DAY} 19:00`, ["tbl_s1"]);
    const id = await event({ status: "confirmed" });
    await drain();
    let [link] = await linksOf(id);
    expect([...posBooking(link.nbiReservationId)!.tables].sort()).toEqual(["tbl_r1", "tbl_r2", "tbl_r3", "tbl_r4", "tbl_s2"]);
    expect(link.areaOpen).toBe(true);
    expect(link.areaNote).toContain("La Saletta: S1");
    const alertsFor = async () => (await (await db()).select().from(venueNotifications)
      .where(and(eq(venueNotifications.ownerId, OWNER), eq(venueNotifications.kind, "nbi_area_open"))));
    let alerts = await alertsFor();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toContain("La Saletta isn't all held");
    expect(alerts[0].body).toContain("La Saletta: S1");
    expect(alerts[0].readAt).toBeNull();
    // The event panel says so too.
    const panel = await owner.nbi.eventStatus({ bookingId: id });
    expect(JSON.stringify(panel)).toContain("Not held, already booked: La Saletta: S1");
    // The diner is moved off S1 in Now Book It; Send now adds it.
    fake.staffChange(diner.bookingId, { status: "Cancelled" });
    expect((await owner.nbi.sendNow({ bookingId: id })).ok).toBe(true);
    [link] = await linksOf(id);
    expect([...posBooking(link.nbiReservationId)!.tables].sort()).toEqual(["tbl_r1", "tbl_r2", "tbl_r3", "tbl_r4", "tbl_s1", "tbl_s2"]);
    expect(link.areaOpen).toBe(false);
    alerts = await alertsFor();
    expect(alerts[0].readAt).not.toBeNull();
    expect(fake.bookings.size).toBe(2);
  });

  it("moving an event to another space on the same day lets go of the tables of the area it left", async () => {
    await connectLive();
    const areas = await owner.nbi.listAreas();
    await owner.nbi.savePosMappings({
      expectedConnectionKey: areas.connectionKey,
      rows: [{ spaceId: space.Bar, areas: [{ sectionId: "sec_bar", tableIds: [] }] }],
    });
    const id = await event({ status: "confirmed" });
    await drain();
    const [link] = await linksOf(id);
    expect([...posBooking(link.nbiReservationId)!.tables].sort()).toEqual(["tbl_r1", "tbl_r2", "tbl_r3", "tbl_r4", "tbl_s1", "tbl_s2"]);
    await (await db()).update(bookings).set({ spaceName: "Bar" }).where(eq(bookings.id, id));
    await drain();
    // Only the Bar's tables (B1, B2; BW is walk-in only): Restaurant and La Saletta are free again.
    expect([...posBooking(link.nbiReservationId)!.tables].sort()).toEqual(["tbl_b1", "tbl_b2"]);
    expect(fake.bookings.size).toBe(1);
  });

  it("Send now on an older event isn't forgotten when Now Book It can't list free tables: the retry sends it", async () => {
    const id = await event();
    await (await db()).update(bookings).set({ createdAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(bookings.id, id));
    await connectLive();
    fake.faults.push({ path: "/Bookings/tables", method: "GET", kind: "500" });
    const r = await owner.nbi.sendNow({ bookingId: id });
    expect(r.ok).toBe(false);
    expect(fake.bookings.size).toBe(0);
    // The owner's choice is kept, so the queued retry sends it although the
    // event was made before sending for real.
    expect((await linksOf(id)).map(l => l.state)).toEqual(["pending"]);
    await processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 10 * 60_000) });
    const [link] = await linksOf(id);
    expect(link.state).toBe("live");
    expect(fake.bookings.size).toBe(1);
  });

  it("a key for another venue starts afresh there; the first venue's key uses its bookings again; a new key for the same venue carries on", async () => {
    await connectLive();
    const id = await event({ status: "confirmed" });
    await drain();
    const [first] = await linksOf(id);
    const firstKey = first.connectionKey;
    expect(fake.bookings.size).toBe(1);

    // Same venue, a new key (pasted again): nothing changes.
    await owner.nbi.saveKey({ kind: "pos", apiKey: DEMO_POS_KEY, env: "uat" });
    let t = await owner.nbi.testConnection();
    expect(t.ok).toBe(true);
    expect(t.connection.mode).toBe("live");
    expect((await owner.nbi.listAreas()).connectionKey).toBe(firstKey);

    // Another venue's key: its own areas, nothing of the first venue's used.
    const other = createFakePos({ key: DEMO_POS_KEY_OTHER_VENUE, sections: otherVenuePosSections(), locationId: "LOC-OTHER" });
    __setPosTransportForTests(other.fetch);
    await owner.nbi.saveKey({ kind: "pos", apiKey: DEMO_POS_KEY_OTHER_VENUE, env: "uat" });
    // Its areas aren't mixed into the first venue's list.
    const refreshed = await owner.nbi.refreshAreas();
    expect(refreshed.ok).toBe(false);
    expect(refreshed.message).toContain("Test connection");
    t = await owner.nbi.testConnection();
    expect(t.ok).toBe(true);
    expect(t.message).toContain("different Now Book It venue");
    expect(t.connection.mode).toBe("off");
    expect(t.connection.venueId).toBeNull();
    let areas = await owner.nbi.listAreas();
    expect(areas.connectionKey).not.toBe(firstKey);
    expect(areas.sections.map(s => s.sectionId).sort()).toEqual(["sec_other_dining", "sec_other_terrace"]);
    expect(areas.mappings.every(m => m.stale)).toBe(true);
    await owner.nbi.savePosMappings({ expectedConnectionKey: areas.connectionKey, rows: [{ spaceId: space.Restaurant, areas: [{ sectionId: "sec_other_dining", tableIds: [] }] }] });
    await owner.nbi.setMode({ mode: "live", confirmLive: true });
    await (await db()).update(bookings).set({ guestCount: 32 }).where(eq(bookings.id, id));
    const r = await owner.nbi.sendNow({ bookingId: id });
    expect(r.ok).toBe(true);
    // A new booking in the other venue; the first venue's booking id is never sent there.
    expect(other.bookings.size).toBe(1);
    expect([...other.bookings.values()][0].tables.sort()).toEqual(["tbl_o1", "tbl_o2", "tbl_o3"]);
    expect(other.requests.some(q => JSON.stringify(q.body ?? "").includes(first.nbiReservationId!))).toBe(false);
    expect(posBooking(first.nbiReservationId)!.people).toBe(30);

    // Back to the first venue: the booking VenueFlow made there is used again.
    __setPosTransportForTests(fake.fetch);
    await owner.nbi.saveKey({ kind: "pos", apiKey: DEMO_POS_KEY, env: "uat" });
    t = await owner.nbi.testConnection();
    expect(t.ok).toBe(true);
    expect(t.message).toContain("connected to before");
    expect(t.connection.mode).toBe("off");
    areas = await owner.nbi.listAreas();
    expect(areas.connectionKey).toBe(firstKey);
    // The Bar's choice for this venue is still there; Restaurant's was replaced in the other venue.
    expect(areas.mappings.filter(m => !m.stale).map(m => m.sectionId).sort()).toEqual(["sec_bar"]);
    await owner.nbi.savePosMappings({ expectedConnectionKey: areas.connectionKey, rows: [{ spaceId: space.Restaurant, areas: [{ sectionId: "sec_restaurant", tableIds: [] }, { sectionId: "sec_saletta", tableIds: [] }] }] });
    await owner.nbi.setMode({ mode: "live", confirmLive: true });
    expect((await owner.nbi.sendNow({ bookingId: id })).ok).toBe(true);
    // The first venue's own booking was changed, not a second one added.
    expect(fake.bookings.size).toBe(1);
    expect(posBooking(first.nbiReservationId)!.people).toBe(32);
  });
});
