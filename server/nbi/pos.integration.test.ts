import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { getDb } from "../db";
import { bookings, eventSpaces, nbiAreaMappings, nbiConnections, nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, venueSettings } from "../../drizzle/schema";
import { zonedWallTimeToDate } from "@shared/eventDate";
import { __setNbiLimiterForTests, __setPosTransportForTests } from "./connection";
import { createFakePos, DEMO_POS_KEY, DEMO_POS_KEY_UNLINKED, type FakePos } from "./testing/fakePos";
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
});
