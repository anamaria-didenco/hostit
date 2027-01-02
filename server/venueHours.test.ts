import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  addBusinessHours, describeBusinessHours, hasOwnOpeningHours, openingHoursForForm, openingHoursState, openingHoursToSave, venueBusinessHours,
  venueFormToSave, zonedTimeToUtcMs, DEFAULT_BUSINESS_HOURS, OLD_FORM_DEFAULT_HOURS, UNSET_FORM_HOURS,
} from "../shared/businessHours";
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

describe("hours nobody chose", () => {
  // Exactly what the Profile form used to start with, and what both Venue
  // forms saved with every save (the Dashboard built it this way).
  const formDefault = JSON.stringify([
    { day: "Sunday", enabled: true, start: "08:00", end: "22:00" },
    { day: "Monday", enabled: true, start: "08:00", end: "22:00" },
    { day: "Tuesday", enabled: true, start: "08:00", end: "22:00" },
    { day: "Wednesday", enabled: true, start: "08:00", end: "22:00" },
    { day: "Thursday", enabled: true, start: "08:00", end: "22:00" },
    { day: "Friday", enabled: true, start: "08:00", end: "22:00" },
    { day: "Saturday", enabled: true, start: "08:00", end: "22:00" },
  ]);

  it("the old untouched form default counts as not set: Mon–Sat 9–6 in the venue's zone", () => {
    expect(JSON.stringify(OLD_FORM_DEFAULT_HOURS)).toBe(formDefault);
    const bh = venueBusinessHours({ operatingHours: formDefault, timezone: "Pacific/Auckland" });
    expect(bh).toEqual(DEFAULT_BUSINESS_HOURS);
    expect(describeBusinessHours(bh)).toBe("Monday to Saturday, 9am–6pm");
    expect(hasOwnOpeningHours(formDefault)).toBe(false);
    expect(hasOwnOpeningHours(null)).toBe(false);
    // A Saturday 9pm enquiry with 2 business hours is due Monday 11am, not Sunday 9am.
    const sat9pm = new Date("2026-12-05T08:00:00Z");
    expect(addBusinessHours(sat9pm, 2, bh).toISOString()).toBe("2026-12-06T22:00:00.000Z");
    expect(venueBusinessHours({ operatingHours: formDefault, timezone: "Australia/Perth" }).timeZone).toBe("Australia/Perth");
  });

  it("any change to it is the venue's own choice", () => {
    const sundayOff = JSON.stringify(OLD_FORM_DEFAULT_HOURS.map(r => r.day === "Sunday" ? { ...r, enabled: false } : r));
    expect(hasOwnOpeningHours(sundayOff)).toBe(true);
    expect(venueBusinessHours({ operatingHours: sundayOff, timezone: null }).days).toEqual([1, 2, 3, 4, 5, 6]);
    expect(venueBusinessHours({ operatingHours: sundayOff, timezone: null }).openMin).toBe(8 * 60);
    // Every day 8am–10pm chosen from today's form (Monday first) is honoured.
    const chosen = JSON.stringify(UNSET_FORM_HOURS.map(r => ({ ...r, enabled: true, start: "08:00", end: "22:00" })));
    expect(describeBusinessHours(venueBusinessHours({ operatingHours: chosen, timezone: null }))).toBe("Every day, 8am–10pm");
  });

  it("the form shows the hours in use, and a save sends hours only when they were edited", () => {
    const unset = JSON.stringify(UNSET_FORM_HOURS);
    expect(openingHoursForForm(null)).toBe(unset);
    expect(openingHoursForForm(formDefault)).toBe(unset);
    expect(describeBusinessHours(venueBusinessHours({ operatingHours: unset }))).toBe("Monday to Saturday, 9am–6pm");
    const own = allWeek("10:00", "16:00", ["Monday"]);
    expect(openingHoursForForm(own)).toBe(own);

    // Saving the address with the hours untouched: no hours sent.
    expect(openingHoursToSave(unset, null)).toBeUndefined();
    expect(openingHoursToSave(unset, formDefault)).toBeUndefined();
    expect(openingHoursToSave(own, own)).toBeUndefined();
    expect(venueFormToSave({ name: "Harbour Rooms", operatingHours: unset }, null)).toEqual({ name: "Harbour Rooms" });
    // Edited: sent.
    const edited = JSON.stringify(UNSET_FORM_HOURS.map(r => r.day === "Sunday" ? { ...r, enabled: true } : r));
    expect(openingHoursToSave(edited, null)).toBe(edited);
    expect(venueFormToSave({ name: "Harbour Rooms", operatingHours: edited }, formDefault)).toEqual({ name: "Harbour Rooms", operatingHours: edited });
  });

  it("every day closed on purpose is kept as saved, not shown as 'not set'", () => {
    // From today's form: untick every day and save (e.g. events by appointment only).
    const closed = JSON.stringify(UNSET_FORM_HOURS.map(r => ({ ...r, enabled: false })));
    expect(openingHoursToSave(closed, null)).toBe(closed);
    expect(openingHoursState(closed)).toBe("closed");
    expect(hasOwnOpeningHours(closed)).toBe(false);
    // The form reopens with every day unticked, as saved: not Mon–Sat 9–6.
    expect(openingHoursForForm(closed)).toBe(closed);
    expect(JSON.parse(openingHoursForForm(closed)).some((r: any) => r.enabled)).toBe(false);
    // Saving the address afterwards doesn't touch them.
    expect(openingHoursToSave(closed, closed)).toBeUndefined();
    // Reply-time alerts need open time to count in: Mon–Sat 9–6, in the venue's zone.
    expect(venueBusinessHours({ operatingHours: closed, timezone: "Australia/Perth" }))
      .toEqual({ ...DEFAULT_BUSINESS_HOURS, timeZone: "Australia/Perth" });
    // Sunday-first (older saves) reads the same.
    expect(openingHoursState(allWeek("09:00", "17:00", DAYS))).toBe("closed");

    // Still "not set": nothing saved, unreadable, or the old untouched default.
    for (const raw of [null, "", "not json", "{}", "[]", formDefault, JSON.stringify([{ day: "Someday", enabled: false }])]) {
      expect(openingHoursState(raw), String(raw)).toBe("unset");
      expect(openingHoursForForm(raw), String(raw)).toBe(JSON.stringify(UNSET_FORM_HOURS));
    }
    expect(openingHoursState(allWeek("10:00", "16:00", ["Monday"]))).toBe("own");
  });

  it("the Dashboard seeds and saves the Venue forms through these helpers", async () => {
    const { readFileSync } = await import("node:fs");
    const dash = readFileSync(new URL("../client/src/pages/Dashboard.tsx", import.meta.url), "utf8");
    expect(dash).toContain("operatingHours: openingHoursForForm(vs?.operatingHours)");
    expect(dash).not.toContain("updateSettings.mutate(settingsForm)");
    expect(dash.match(/updateSettings\.mutate\(venueFormToSave\(settingsForm,/g)?.length).toBe(2);
    // The note above the form tells "every day closed" apart from "not set".
    expect(dash).toContain("[openingHoursState((venueSettings as any)?.operatingHours)]");
    expect(dash).toContain("Every day is marked closed.");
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

d("Follow-ups settings say when every day is marked closed (DB)", () => {
  const OWNER2 = OWNER + 5;
  const caller = async () => {
    const { appRouter } = await import("./routers");
    return appRouter.createCaller({
      user: { id: OWNER2, openId: `hours-${OWNER2}`, email: "owner@example.test", name: "Hours Test", loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() } as any,
      isTeamMember: false,
      req: { protocol: "https", headers: {} } as any,
      res: { clearCookie: () => {} } as any,
    } as any);
  };
  afterAll(async () => {
    await (await getDb())!.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER2));
  });

  it("all closed on purpose: not 'not set', and Mon–Sat 9–6 is what's counted", async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({
      id: OWNER2 as any, ownerId: OWNER2, name: "By Appointment", slug: `appt-${OWNER2}`,
      operatingHours: JSON.stringify(UNSET_FORM_HOURS.map(r => ({ ...r, enabled: false }))),
    } as any);
    const s = await (await caller()).followUps.settings();
    expect(s).toMatchObject({ ownOpeningHours: false, allDaysClosed: true, businessHoursText: "Monday to Saturday, 9am–6pm" });
    await db.update(venueSettings).set({ operatingHours: null }).where(eq(venueSettings.ownerId, OWNER2));
    expect(await (await caller()).followUps.settings()).toMatchObject({ ownOpeningHours: false, allDaysClosed: false });
  });
});
