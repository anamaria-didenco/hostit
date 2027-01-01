import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { addBusinessHours, describeBusinessHours, venueBusinessHours, zonedTimeToUtcMs, DEFAULT_BUSINESS_HOURS } from "../shared/businessHours";
import { classifyClashes, findClashes, venueTimeZone } from "./availability";
import { getDb } from "./db";
import { bookings, leads, venueNotifications, venueSettings } from "../drizzle/schema";

const week = (rows: { day: string; enabled: boolean; start: string; end: string }[]) => JSON.stringify(rows);
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const allWeek = (start: string, end: string, closed: string[] = []) =>
  week(DAYS.map(day => ({ day, enabled: !closed.includes(day), start, end })));

describe("the venue's own opening hours", () => {
  it("reads the saved week, in the venue's time zone", () => {
    const bh = venueBusinessHours({ operatingHours: allWeek("10:00", "16:00", ["Monday"]), timezone: "Australia/Perth" });
    expect(bh.timeZone).toBe("Australia/Perth");
    expect(bh.days).toEqual([0, 2, 3, 4, 5, 6]);
    expect(bh.byDay?.[0]).toEqual({ openMin: 600, closeMin: 960 });
    expect(describeBusinessHours(bh)).toBe("Sun, Tue, Wed, Thu, Fri, Sat, 10am–4pm");
  });

  it("falls back to Mon–Sat 9–6 in the venue's zone when no hours are saved or none are open", () => {
    expect(venueBusinessHours({ operatingHours: null, timezone: "Australia/Sydney" }))
      .toEqual({ ...DEFAULT_BUSINESS_HOURS, timeZone: "Australia/Sydney" });
    expect(venueBusinessHours({ operatingHours: allWeek("09:00", "17:00", DAYS), timezone: null }).days).toEqual([1, 2, 3, 4, 5, 6]);
    expect(venueBusinessHours({ operatingHours: "not json", timezone: "Not/AZone" })).toEqual(DEFAULT_BUSINESS_HOURS);
    expect(describeBusinessHours(DEFAULT_BUSINESS_HOURS)).toBe("Monday to Saturday, 9am–6pm");
  });

  it("counts a late close until midnight, and per-day hours", () => {
    const bh = venueBusinessHours({
      operatingHours: week([
        { day: "Friday", enabled: true, start: "17:00", end: "02:00" },
        { day: "Saturday", enabled: true, start: "12:00", end: "00:00" },
      ]),
      timezone: "Pacific/Auckland",
    });
    expect(bh.byDay?.[5]).toEqual({ openMin: 1020, closeMin: 1440 });
    expect(bh.byDay?.[6]).toEqual({ openMin: 720, closeMin: 1440 });
    expect(describeBusinessHours(bh)).toBe("your opening hours");
  });

  it("a venue open on Sundays is due on Sunday, not on Monday", () => {
    const bh = venueBusinessHours({ operatingHours: allWeek("10:00", "18:00"), timezone: "Pacific/Auckland" });
    // Sunday 3 Oct 2027, 8am in Auckland: due 2 business hours after 10am opening.
    const at = zonedTimeToUtcMs(2027, 10, 3, 8 * 60, "Pacific/Auckland");
    expect(addBusinessHours(at, 2, bh).getTime()).toBe(zonedTimeToUtcMs(2027, 10, 3, 12 * 60, "Pacific/Auckland"));
    // The old fixed week (closed Sundays) made it Monday 11am.
    expect(addBusinessHours(at, 2).getTime()).toBe(zonedTimeToUtcMs(2027, 10, 4, 11 * 60, "Pacific/Auckland"));
  });
});

describe("clash checks use the venue's day", () => {
  it("an all-day event on a Perth date clashes with a Perth booking that day, not the NZ day", () => {
    // Saturday 9 Oct 2027 in Perth (UTC+8): an all-day event on that date.
    const perthSat = new Date(zonedTimeToUtcMs(2027, 10, 9, 0, "Australia/Perth"));
    const lateFri = new Date(zonedTimeToUtcMs(2027, 10, 8, 20 * 60, "Australia/Perth")); // Fri 8pm Perth = Sat 1am NZ
    const cand = [{ source: "booking" as const, id: 1, leadId: null, bookingId: 1, firstName: "Fri", lastName: "Night", eventType: null, status: "confirmed", start: lateFri, end: null, spaceName: "Hall" }];
    const q = { start: perthSat, spaceName: "Hall" };
    expect(classifyClashes(q, cand, { tz: "Australia/Perth" })).toEqual([]);
    // Read in NZ time the Friday-evening event lands on Saturday and clashes.
    expect(classifyClashes(q, cand, { tz: "Pacific/Auckland" })).toHaveLength(1);
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 970000 + Math.floor(Math.random() * 9999);

d("opening hours and time zone (DB)", () => {
  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({
      id: OWNER as any, ownerId: OWNER, name: "Perth Rooms", slug: `perth-${OWNER}`,
      timezone: "Australia/Perth", operatingHours: allWeek("10:00", "18:00"),
      replyOverdueEnabled: 1, replyOverdueHours: 2,
    } as any);
  });
  afterAll(async () => {
    const db = (await getDb())!;
    const ids = (await db.select({ id: leads.id }).from(leads).where(eq(leads.ownerId, OWNER))).map(r => r.id);
    if (ids.length) await db.delete(venueNotifications).where(inArray(venueNotifications.leadId, ids));
    await db.delete(venueNotifications).where(eq(venueNotifications.ownerId, OWNER));
    await db.delete(leads).where(eq(leads.ownerId, OWNER));
    await db.delete(bookings).where(eq(bookings.ownerId, OWNER));
    await db.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });

  it("reads the venue's time zone", async () => {
    expect(await venueTimeZone(OWNER)).toBe("Australia/Perth");
    expect(await venueTimeZone(OWNER + 1)).toBe("Pacific/Auckland");
  });

  it("the reply-overdue alert follows the venue's Sunday hours in Perth", async () => {
    const { runReplyOverdueCheck } = await import("./speedToLead");
    const db = (await getDb())!;
    // Sunday 3 Oct 2027, 9am in Perth: due at 12pm (opens 10am, +2 hours).
    const came = new Date(zonedTimeToUtcMs(2027, 10, 3, 9 * 60, "Australia/Perth"));
    const [lead] = await db.insert(leads).values({
      ownerId: OWNER, firstName: "Sunny", email: "sunny@example.test", status: "new", source: "website", createdAt: came,
    } as any).returning();
    const at = (h: number, m = 0) => new Date(zonedTimeToUtcMs(2027, 10, 3, h * 60 + m, "Australia/Perth"));
    expect((await runReplyOverdueCheck(at(11, 59), { ownerIds: [OWNER] })).alerted).toEqual([]);
    expect((await runReplyOverdueCheck(at(12, 1), { ownerIds: [OWNER] })).alerted).toEqual([lead.id]);
    const [n] = await db.select().from(venueNotifications).where(eq(venueNotifications.leadId, lead.id));
    // Said in Perth time.
    expect(n.body).toContain("Sun, 3 Oct, 9:00 am");
  });

  it("findClashes uses the venue's day for an all-day event", async () => {
    const db = (await getDb())!;
    await db.insert(bookings).values({
      ownerId: OWNER, firstName: "Fri", lastName: "Night", email: "fri@example.test", status: "confirmed",
      eventDate: new Date(zonedTimeToUtcMs(2027, 10, 8, 20 * 60, "Australia/Perth")), spaceName: "Hall",
    } as any);
    const sat = new Date(zonedTimeToUtcMs(2027, 10, 9, 0, "Australia/Perth"));
    expect((await findClashes(OWNER, { start: sat, spaceName: "Hall" })).filter(c => c.certainty === "clash")).toEqual([]);
    const fri = new Date(zonedTimeToUtcMs(2027, 10, 8, 0, "Australia/Perth"));
    const found = await findClashes(OWNER, { start: fri, spaceName: "Hall" });
    expect(found.filter(c => c.certainty === "clash")).toHaveLength(1);
    expect(found[0].summary).toMatch(/^Friday 8 Oct: Hall is already booked for Fri Night/);
  });
});
