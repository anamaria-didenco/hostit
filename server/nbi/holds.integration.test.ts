import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { getDb } from "../db";
import { bookings, eventSpaces, nbiAreaMappings, nbiConnections, nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, venueSettings } from "../../drizzle/schema";
import { zonedWallTimeToDate } from "@shared/eventDate";
import { __setNbiLimiterForTests, __setNbiTransportForTests, saveConnection, sealApiKey } from "./connection";
import { catalogStatuses, catalogTags } from "./catalog";
import { createFakeNbi, demoStatuses, demoTags, DEMO_KEY, DEMO_VENUE_ID, type FakeNbi } from "./testing/fakeNbi";
import { processNbiQueue } from "./jobs";

/**
 * Now Book It with the organisation key: an area "held whole" takes one
 * booking for the function's guests on a table join of every table there
 * (or, for an area saved before joins were the only way, one booking per
 * table), a space can take more than one area,
 * and Keep clear warns even when Now Book It refused the booking. Real
 * database, in-process fake Now Book It, invented data; skipped without
 * DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 961000 + Math.floor(Math.random() * 8999);
const TZ = "Pacific/Auckland";
const KEY = "uat:1001";

const user = (id: number) => ({
  id, openId: `nbi-holds-${id}`, email: "owner@example.test", name: "Owner", loginMethod: "local", role: "admin",
  createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
}) as any;
const ctx = (): TrpcContext => ({
  user: user(OWNER), isTeamMember: false, isStaff: false, actorName: null,
  req: { protocol: "https", headers: {} } as unknown as TrpcContext["req"],
  res: { clearCookie: () => {} } as unknown as TrpcContext["res"],
});
/** A Friday at least `ahead` days away (dinner runs Tuesday to Sunday). */
function nzFriday(ahead: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const dt = new Date(`${today}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + ahead);
  while (dt.getUTCDay() !== 5) dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}
const at = (day: string, hhmm: string) => {
  const [y, m, dd] = day.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  return zonedWallTimeToDate(y, m, dd, h, mi, TZ);
};
const MAIN = ["table_1", "table_2", "table_3", "table_4", "table_5", "table_6"];
const COURTYARD = ["table_c1", "table_c2", "table_c3", "table_c4"];

d("Now Book It, organisation key: holding whole areas (DB + fake)", () => {
  const owner = appRouter.createCaller(ctx());
  let fake: FakeNbi;
  const space: Record<string, number> = {};
  const DAY = nzFriday(10);
  const db = async () => (await getDb())!;
  const drain = () => processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 1000) });
  const alertsOf = async (kind: string) => (await (await db()).select().from(venueNotifications)
    .where(and(eq(venueNotifications.ownerId, OWNER), eq(venueNotifications.kind, kind))));
  /** The tables our live bookings hold at a time (venue-local "HH:mm"). */
  const heldAt = (hhmm: string) => fake.reservations()
    .filter(r => r.status !== "X" && r.bookingDateTime === `${DAY}T${hhmm}:00` && (r.notes ?? "").includes("VenueFlow function"))
    .flatMap(r => r.tableIds).sort();
  async function event(over: Partial<typeof bookings.$inferInsert> = {}): Promise<number> {
    const [b] = await (await db()).insert(bookings).values({
      ownerId: OWNER, firstName: "Ana", lastName: "Testwhetu", email: "ana@example.test", eventType: "Birthday dinner",
      eventDate: at(DAY, "18:00"), eventEndDate: at(DAY, "20:00"), guestCount: 30, spaceName: "Restaurant", status: "confirmed", ...over,
    }).returning({ id: bookings.id });
    return b.id;
  }
  /** Areas held one booking per table: Settings no longer saves this, but an
   *  area held that way before keeps working until it's switched to a join. */
  async function holdOldWay(holds: Record<string, number[]>) {
    const areaHolds = Object.fromEntries(Object.entries(holds).map(([id, seats]) => [id, { seats, minutes: null }]));
    await (await db()).update(nbiConnections).set({ areaHolds }).where(eq(nbiConnections.ownerId, OWNER));
  }
  async function restaurantTakesBoth(keepClear = false) {
    await owner.nbi.saveMappings({
      expectedConnectionKey: KEY,
      rows: [{ spaceId: space.Restaurant, sectionId: "section_main", alsoSectionIds: ["section_courtyard"], keepClear, setupMinutes: 0, packdownMinutes: 0, includeDiaryOnlyTables: true }],
    });
  }

  beforeAll(async () => {
    vi.stubEnv("NBI_PLATFORM_BASE_URL", "http://127.0.0.1:5491");
    __setNbiLimiterForTests(null);
    const x = await db();
    await x.insert(venueSettings).values({ ownerId: OWNER, name: "NBI Holds Test Venue", slug: `nbi-holds-${OWNER}`, timezone: TZ });
    for (const [name, cap] of [["Restaurant", 26], ["Courtyard", 16]] as const) {
      const [row] = await x.insert(eventSpaces).values({ ownerId: OWNER, name, maxCapacity: cap }).returning();
      space[name] = row.id;
    }
  });
  beforeEach(async () => {
    fake = createFakeNbi();
    __setNbiTransportForTests(fake.fetch);
    const x = await db();
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, nbiAreaMappings, nbiConnections, bookings] as const) {
      await x.delete(t).where(eq((t as any).ownerId, OWNER));
    }
    await saveConnection(OWNER, {
      mode: "live", env: "uat", venueId: DEMO_VENUE_ID, apiKeyEnc: sealApiKey(OWNER, DEMO_KEY), apiKeyLast4: DEMO_KEY.slice(-4), apiKeySetAt: new Date(),
      status: "ok", statusMessage: "ok", confirmedStatusId: "status_confirmed", functionTagId: null,
      catalog: {
        sections: [
          { sectionId: "section_main", sectionName: "Main Dining", serviceIds: ["service_dinner"], lastSeenAt: new Date().toISOString() },
          { sectionId: "section_courtyard", sectionName: "Courtyard", serviceIds: ["service_dinner"], lastSeenAt: new Date().toISOString() },
        ],
        services: [], statuses: catalogStatuses(demoStatuses()), tags: catalogTags(demoTags()),
      },
    });
  });
  afterAll(async () => {
    __setNbiTransportForTests(null);
    __setNbiLimiterForTests(undefined);
    vi.unstubAllEnvs();
    const x = await db();
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, nbiAreaMappings, nbiConnections, bookings, eventSpaces, venueSettings] as const) {
      await x.delete(t).where(eq((t as any).ownerId, OWNER));
    }
  });

  it("without holding, a space that also takes another area gets one booking per area, guests split", async () => {
    await restaurantTakesBoth();
    await event();
    await drain();
    const mine = fake.reservations().filter(r => r.status !== "X");
    expect(mine.map(r => r.partySize).sort()).toEqual([15, 15]);
  });

  it("an area held whole the older way: one booking per table, biggest first, so every table of both areas is the function's", async () => {
    await restaurantTakesBoth();
    const areas = await owner.nbi.listAreas();
    // The space's own area first, then the one it also takes.
    expect(areas.mappings.filter(m => m.spaceId === space.Restaurant).map(m => m.sectionId)).toEqual(["section_main", "section_courtyard"]);
    await holdOldWay({ section_main: [2, 2, 4, 4, 6, 8], section_courtyard: [6, 4, 4, 2] });
    const id = await event();
    await drain();
    await drain();
    expect(heldAt("18:00")).toEqual([...COURTYARD, ...MAIN].sort());
    const mine = fake.reservations().filter(r => r.status !== "X");
    expect(mine).toHaveLength(10);
    // Each booking holds one table, sized to it.
    expect(mine.every(r => r.tableIds.length === 1)).toBe(true);
    expect(mine.find(r => r.tableIds[0] === "table_6")?.partySize).toBe(8);
    expect(mine[0].notes).toContain("held for the function: table 1 of");
    // Nobody can book either area online for the function.
    const panel = await owner.nbi.eventStatus({ bookingId: id });
    expect(panel.plan?.message).toContain("every table of Main Dining (6 bookings)");
    expect(panel.plan?.areas.some(a => "holdLabel" in a && a.holdLabel === "table 1 of 6 (8 seats)")).toBe(true);
    expect(await alertsOf("nbi_conflict")).toEqual([]);
    // Now Book It's booking length there was learned.
    const [row] = await (await db()).select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER));
    expect((row.areaHolds as any).section_main.minutes).toBe(120);
  });

  it("a function longer than a Now Book It booking gets a second round, starting as the first ends", async () => {
    await restaurantTakesBoth();
    await holdOldWay({ section_main: [2, 2, 4, 4, 6, 8] });
    await (await db()).delete(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, OWNER), eq(nbiAreaMappings.sectionId, "section_courtyard")));
    await event({ eventEndDate: at(DAY, "22:00") });
    await drain();
    expect(heldAt("18:00")).toEqual(MAIN);
    // The first booking taught VenueFlow it lasts 2 hours: the event is worked out again.
    await drain();
    expect(heldAt("20:00")).toEqual(MAIN);
    expect(fake.reservations().filter(r => r.status !== "X")).toHaveLength(12);
  });

  it("a table a diner already has: every other table is held, with one alert for the area", async () => {
    await restaurantTakesBoth();
    await (await db()).delete(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, OWNER), eq(nbiAreaMappings.sectionId, "section_courtyard")));
    await holdOldWay({ section_main: [2, 2, 4, 4, 6, 8] });
    fake.seatDiner(`${DAY}T18:00:00`, ["table_6"]);
    await event();
    await drain();
    await drain();
    expect(heldAt("18:00")).toEqual(MAIN.filter(t => t !== "table_6"));
    const alerts = await alertsOf("nbi_conflict");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toContain("couldn't hold all of Main Dining");
    // Read, then the event changes and Now Book It refuses again: unread again.
    await (await db()).update(venueNotifications).set({ readAt: new Date() }).where(eq(venueNotifications.id, alerts[0].id));
    await (await db()).update(bookings).set({ guestCount: 32 }).where(eq(bookings.ownerId, OWNER));
    await drain();
    const again = await alertsOf("nbi_conflict");
    expect(again).toHaveLength(1);
    expect(again[0].readAt).toBeNull();
  });

  it("moved, and Now Book It's bookings there are now shorter: the shorter length is learned and a later round added", async () => {
    await restaurantTakesBoth();
    await (await db()).delete(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, OWNER), eq(nbiAreaMappings.sectionId, "section_courtyard")));
    await holdOldWay({ section_main: [2, 2, 4, 4, 6, 8] });
    const id = await event();
    await drain();
    await drain();
    expect(heldAt("18:00")).toEqual(MAIN);
    // The venue's dinner bookings are now 90 minutes; the event moves to 6:30.
    fake.venue()!.services.find(s => s.id === "service_dinner")!.durationMinutes = 90;
    await (await db()).update(bookings).set({ eventDate: at(DAY, "18:30"), eventEndDate: at(DAY, "20:30") }).where(eq(bookings.id, id));
    await drain();
    await drain();
    const [row] = await (await db()).select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER));
    expect((row.areaHolds as any).section_main.minutes).toBe(90);
    expect(heldAt("18:30")).toEqual(MAIN);
    // The last half hour is held too.
    expect(heldAt("20:00")).toEqual(MAIN);
  });

  /** Table joins in the stand-in's layout: every table of each area, diary only,
   *  for a party bigger than any one table. */
  function addJoins() {
    const sections = fake.venue()!.sections;
    sections.find(x => x.id === "section_main")!.joins = [{ tableIds: MAIN, capacity: 26, minCapacity: 9, priority: 1, diaryOnly: true }];
    sections.find(x => x.id === "section_courtyard")!.joins = [{ tableIds: COURTYARD, capacity: 16, minCapacity: 7, priority: 1, diaryOnly: true }];
  }

  it("a table join: one booking per area for its guests, with every table of the area joined to it", async () => {
    addJoins();
    await restaurantTakesBoth();
    await owner.nbi.saveAreaHolds({ expectedConnectionKey: KEY, holds: [
      { sectionId: "section_main", seats: [26], join: true, joinMin: 9 },
      { sectionId: "section_courtyard", seats: [16], join: true, joinMin: 7 },
    ] });
    expect((await owner.nbi.listAreas()).areaHolds.section_main).toEqual({ seats: [26], minutes: null, join: true, joinMin: 9 });
    const id = await event();
    await drain();
    await drain();
    expect(heldAt("18:00")).toEqual([...COURTYARD, ...MAIN].sort());
    const mine = fake.reservations().filter(r => r.status !== "X");
    // The 30 guests, 15 in each area: one booking each, on all of its tables.
    expect(mine.map(r => [r.partySize, r.tableIds.length]).sort()).toEqual([[15, 4], [15, 6]]);
    expect(mine.find(r => r.tableIds.length === 6)?.notes).toMatch(/Main Dining held for the function on its table join \([12] of 2 areas\)/);
    const panel = await owner.nbi.eventStatus({ bookingId: id });
    expect(panel.plan?.message).toContain("all of Main Dining on its table join (15 guests)");
    expect(panel.plan?.areas.some(a => "holdLabel" in a && a.holdLabel === "table join (15 guests)")).toBe(true);
    expect(await alertsOf("nbi_conflict")).toEqual([]);
  });

  it("switching an area held the older way to its table join leaves one booking on every table; going back is refused", async () => {
    addJoins();
    await restaurantTakesBoth();
    await (await db()).delete(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, OWNER), eq(nbiAreaMappings.sectionId, "section_courtyard")));
    await holdOldWay({ section_main: [2, 2, 4, 4, 6, 8] });
    await event();
    await drain();
    await drain();
    expect(fake.reservations().filter(r => r.status !== "X")).toHaveLength(6);
    // Saving other things leaves it held the older way, as it was.
    await expect(owner.nbi.saveAreaHolds({ expectedConnectionKey: KEY, holds: [{ sectionId: "section_main", seats: [2, 2, 4, 4, 6, 8] }] })).resolves.toMatchObject({ saved: 1 });
    await owner.nbi.saveAreaHolds({ expectedConnectionKey: KEY, holds: [{ sectionId: "section_main", seats: [26], join: true, joinMin: 9 }] });
    await drain();
    await drain();
    // 30 guests, more than the join seats: booked for 26.
    expect(fake.reservations().filter(r => r.status !== "X").map(r => r.partySize)).toEqual([26]);
    expect(heldAt("18:00")).toEqual(MAIN);
    expect(await alertsOf("nbi_conflict")).toEqual([]);
    await expect(owner.nbi.saveAreaHolds({ expectedConnectionKey: KEY, holds: [{ sectionId: "section_main", seats: [2, 2, 4, 4, 6, 8] }] }))
      .rejects.toThrow(/Hold an area on a table join/);
    expect((await owner.nbi.listAreas()).areaHolds.section_main).toMatchObject({ join: true, joinMin: 9 });
  });

  it("a table join with a table already booked: refused whole, with one alert that says how to check the join", async () => {
    addJoins();
    await restaurantTakesBoth();
    await (await db()).delete(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, OWNER), eq(nbiAreaMappings.sectionId, "section_courtyard")));
    await owner.nbi.saveAreaHolds({ expectedConnectionKey: KEY, holds: [{ sectionId: "section_main", seats: [26], join: true, joinMin: 9 }] });
    fake.seatDiner(`${DAY}T18:00:00`, ["table_1"]);
    await event();
    await drain();
    expect(heldAt("18:00")).toEqual([]);
    const alerts = await alertsOf("nbi_conflict");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toContain("on Main Dining's table join");
    expect(alerts[0].body).toContain("Capacity 26, Min capacity 9, Available: Diary only");
  });

  it("saving: a join takes one Capacity from 2 to 500 and a Min capacity no bigger; no new one-booking-per-table areas", async () => {
    const save = (holds: { sectionId: string; seats: number[]; join?: boolean; joinMin?: number }[]) => owner.nbi.saveAreaHolds({ expectedConnectionKey: KEY, holds });
    await expect(save([{ sectionId: "section_main", seats: [20, 6], join: true, joinMin: 9 }])).rejects.toThrow(/seats on the table join/);
    await expect(save([{ sectionId: "section_main", seats: [1], join: true, joinMin: 1 }])).rejects.toThrow(/at least 2/);
    await expect(save([{ sectionId: "section_main", seats: [26], join: true }])).rejects.toThrow(/Min capacity/);
    await expect(save([{ sectionId: "section_main", seats: [26], join: true, joinMin: 30 }])).rejects.toThrow(/can't be more than the join seats/);
    await expect(save([{ sectionId: "section_main", seats: [150] }])).rejects.toThrow(/at most 100/);
    // A new area can't be held one booking per table any more.
    await expect(save([{ sectionId: "section_main", seats: [2, 4, 6] }])).rejects.toThrow(/Hold an area on a table join/);
    await expect(save([{ sectionId: "section_main", seats: [150], join: true, joinMin: 21 }])).resolves.toMatchObject({ saved: 1 });
  });

  it("Keep clear warns that the area can still be booked online even when Now Book It refused the booking", async () => {
    await owner.nbi.saveMappings({
      expectedConnectionKey: KEY,
      rows: [{ spaceId: space.Courtyard, sectionId: "section_courtyard", keepClear: true, setupMinutes: 0, packdownMinutes: 0, includeDiaryOnlyTables: true, alsoSectionIds: [] }],
    });
    await event({ spaceName: "Courtyard" });
    await drain();
    expect((await alertsOf("nbi_conflict")).length).toBe(1);
    const open = await alertsOf("nbi_area_open");
    expect(open).toHaveLength(1);
    expect(open[0].title).toContain("Courtyard can still be booked online");
  });
});
