import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "../db";
import {
  bookings, contacts, eventSpaces, leads, nbiAreaMappings, nbiConnections, nbiLinks, nbiQueue, nbiSyncLog, runsheets, venueNotifications, venueSettings,
} from "../../drizzle/schema";
import { zonedWallTimeToDate } from "@shared/eventDate";
import { NBI_IMPORT_EVENT_TYPE } from "@shared/conversion";
import { __setNbiLimiterForTests, __setNbiTransportForTests, saveConnection, sealApiKey } from "./connection";
import { catalogStatuses, catalogTags } from "./catalog";
import { createFakeNbi, demoStatuses, demoTags, demoVenue, DEMO_KEY, DEMO_VENUE_ID, type FakeNbi } from "./testing/fakeNbi";
import { bookingIdsForAreaChange, bookingIdsWithActiveLinks, reconcileBooking } from "./reconcile";
import { claimDue, finishClaim } from "./queue";
import { nbiDailySweep, processNbiQueue, reconcileLocked, RUN_BUSY_MESSAGE } from "./jobs";
import { nbiDedupeKey, raiseNbiAlert, NBI_ALERT_KINDS } from "./alerts";
import { dayLabel, REF_TOKEN_RE } from "./plan";
import { getNeedsAttention } from "../needsAttention";

/**
 * The reconcile engine against a real database and the in-process fake Now
 * Book It. Invented data only; skipped without DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 981000 + Math.floor(Math.random() * 9999);
const TZ = "Pacific/Auckland";
const KEY = "uat:1001";

/** A venue-local date `ahead` days from today that falls on `weekday` (5 = Friday) or later. */
function nzDay(ahead: number, weekday = 5): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const dt = new Date(`${today}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + ahead);
  while (dt.getUTCDay() !== weekday) dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}
const at = (day: string, hhmm: string) => {
  const [y, m, dd] = day.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  return zonedWallTimeToDate(y, m, dd, h, mi, TZ);
};

d("Now Book It: reconcile against the fake (DB)", () => {
  let fake: FakeNbi;
  const space: Record<string, number> = {};
  const DAY = nzDay(10); // a Friday 10+ days ahead
  const DAY2 = nzDay(17); // the Friday after

  const db = async () => (await getDb())!;
  const linksOf = async (bookingId: number) => (await db()).select().from(nbiLinks).where(and(eq(nbiLinks.ownerId, OWNER), eq(nbiLinks.bookingId, bookingId))).orderBy(nbiLinks.id);
  const alerts = async (kind?: string) => (await (await db()).select().from(venueNotifications).where(eq(venueNotifications.ownerId, OWNER))).filter(a => !kind || a.kind === kind);
  const posts = () => fake.requests.filter(r => r.method === "POST" && r.path.endsWith("/reservation"));
  const live = () => fake.reservations().filter(r => r.status !== "X");

  async function connect(mode: "preview" | "live", over: Partial<typeof nbiConnections.$inferInsert> = {}) {
    await saveConnection(OWNER, {
      mode, env: "uat", venueId: DEMO_VENUE_ID, apiKeyEnc: sealApiKey(OWNER, DEMO_KEY), apiKeyLast4: DEMO_KEY.slice(-4), apiKeySetAt: new Date(),
      status: "ok", statusMessage: "ok", confirmedStatusId: "status_confirmed", functionTagId: "tag_function",
      catalog: { sections: [], services: [], statuses: catalogStatuses(demoStatuses()), tags: catalogTags(demoTags()) },
      horizonDays: null, horizonCheckedAt: null, ...over,
    });
  }
  async function mapArea(spaceName: string, sectionId: string, sectionName: string, over: Partial<typeof nbiAreaMappings.$inferInsert> = {}) {
    await (await db()).insert(nbiAreaMappings).values({
      ownerId: OWNER, spaceId: space[spaceName], spaceName, connectionKey: KEY, sectionId, sectionName, includeDiaryOnlyTables: true, ...over,
    });
  }
  async function event(over: Partial<typeof bookings.$inferInsert> = {}): Promise<number> {
    const [b] = await (await db()).insert(bookings).values({
      ownerId: OWNER, firstName: "Mere", lastName: "Testkai", email: "mere@example.test", eventType: "Corporate dinner",
      eventDate: at(DAY, "18:00"), eventEndDate: at(DAY, "21:00"), guestCount: 12, spaceName: "Courtyard", status: "confirmed", ...over,
    }).returning({ id: bookings.id });
    return b.id;
  }
  const setEvent = async (id: number, set: Partial<typeof bookings.$inferInsert>) => (await db()).update(bookings).set(set).where(eq(bookings.id, id));

  beforeAll(async () => {
    vi.stubEnv("NBI_PLATFORM_BASE_URL", "http://127.0.0.1:5491");
    __setNbiLimiterForTests(null);
    const x = await db();
    await x.insert(venueSettings).values({
      ownerId: OWNER, name: "NBI Sync Test Venue", slug: `nbi-sync-${OWNER}`, timezone: TZ,
    });
    for (const [name, cap] of [["Courtyard", 16], ["Restaurant", 26], ["Function Room", 24], ["Garden", 20]] as const) {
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
    await x.update(eventSpaces).set({ name: "Courtyard" }).where(eq(eventSpaces.id, space["Courtyard"]));
    await connect("live");
    await mapArea("Courtyard", "section_courtyard", "Courtyard");
    await mapArea("Restaurant", "section_main", "Main Dining");
  });

  afterAll(async () => {
    __setNbiTransportForTests(null);
    __setNbiLimiterForTests(undefined);
    vi.unstubAllEnvs();
    const x = await db();
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, nbiAreaMappings, nbiConnections, bookings, runsheets, contacts, leads, eventSpaces, venueSettings] as const) {
      await x.delete(t).where(eq((t as any).ownerId, OWNER));
    }
  });

  it("a confirmed event is added in its area, confirmed, tagged, with its reference in the notes", async () => {
    const id = await event();
    const r = await reconcileBooking(OWNER, id);
    expect(r.outcome).toBe("done");
    const [link] = await linksOf(id);
    expect(link).toMatchObject({ state: "live", linkKey: "section:section_courtyard", connectionKey: KEY, pendingRefToken: null });
    const [res] = fake.reservations();
    expect(res).toMatchObject({ id: link.nbiReservationId, partySize: 12, bookingDateTime: `${DAY}T18:00:00`, status: "C", statusId: "status_confirmed", tagIds: ["tag_function"], requestedSectionId: "section_courtyard" });
    expect(res.notes).toContain(`[${link.refToken}]`);
    expect(link.refToken).toMatch(REF_TOKEN_RE);
    expect(res.diner).toMatchObject({ firstName: "Mere", lastName: "Testkai", email: "mere@example.test" });
    // Never lets Now Book It message the client.
    const create = posts()[0];
    expect(create.body).toMatchObject({ comms: false, subscribed: false, includeDiaryOnlyTables: true, sectionId: "section_courtyard" });
    expect(fake.writes().map(w => w.method)).toEqual(["POST", "PATCH"]);
    expect(r.lines.map(l => l.summary).join("\n")).toMatch(/added 12 guests at 6:00 pm/);
    // The log has no client details.
    const log = await (await db()).select().from(nbiSyncLog).where(eq(nbiSyncLog.ownerId, OWNER));
    expect(JSON.stringify(log)).not.toMatch(/Testkai|example\.test/);
  });

  it("running again with nothing changed sends nothing", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const before = fake.requests.length;
    const r = await reconcileBooking(OWNER, id);
    expect(r.lines).toEqual([]);
    expect(fake.requests.length).toBe(before);
  });

  it("a new time on the same day is a PATCH of the same booking", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [before] = await linksOf(id);
    await setEvent(id, { eventDate: at(DAY, "19:00"), eventEndDate: at(DAY, "22:00") });
    await reconcileBooking(OWNER, id);
    const [after] = await linksOf(id);
    expect(after.nbiReservationId).toBe(before.nbiReservationId);
    expect(fake.reservations().find(r => r.id === after.nbiReservationId)?.bookingDateTime).toBe(`${DAY}T19:00:00`);
    const patch = fake.requests.filter(r => r.method === "PATCH").at(-1)!;
    // Re-allocating changes always say whether diary-only tables may be used.
    expect(patch.body).toMatchObject({ localBookingDateAndTime: `${DAY}T19:00:00`, includeDiaryOnlyTables: true });
  });

  it("a new day gives a new Now Book It id; the old one is kept", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [before] = await linksOf(id);
    await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
    await reconcileBooking(OWNER, id);
    const [after] = await linksOf(id);
    expect(after.nbiReservationId).not.toBe(before.nbiReservationId);
    expect(after.previousReservationIds).toEqual([before.nbiReservationId]);
    expect(fake.reservations().find(r => r.id === before.nbiReservationId)?.status).toBe("X");
    expect(live()).toHaveLength(1);
    expect(live()[0]).toMatchObject({ id: after.nbiReservationId, bookingDateTime: `${DAY2}T18:00:00`, movedFromBookingId: before.nbiReservationId });
  });

  it("a different area: PATCH, and when Now Book It refuses, the new area is booked before the old is cancelled", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [first] = await linksOf(id);
    // Refuse the PATCH that moves it.
    fake.failNext({ method: "PATCH", status: 409, body: { detail: "No table can seat 12 at the requested time" } });
    await setEvent(id, { spaceName: "Restaurant" });
    await reconcileBooking(OWNER, id);
    const links = await linksOf(id);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ state: "live", linkKey: "section:section_main", sectionId: "section_main", toCancelIds: [] });
    expect(links[0].previousReservationIds).toEqual([first.nbiReservationId]);
    // Make before break: the create came before the cancel.
    const writes = fake.writes().map(w => `${w.method} ${w.path.replace(/^.*\/venue\/1001/, "")}`);
    const createAt = writes.lastIndexOf("POST /reservation");
    const cancelAt = writes.findIndex(w => w.endsWith("/cancel"));
    expect(createAt).toBeGreaterThan(-1);
    expect(cancelAt).toBeGreaterThan(createAt);
    expect(live()).toHaveLength(1);
    expect(live()[0]).toMatchObject({ requestedSectionId: "section_main", status: "C" });
  });

  it("a move to another day that Now Book It refuses: the new day is booked first, then the old one cancelled", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [first] = await linksOf(id);
    fake.failNext({ method: "PATCH", status: 409, body: { detail: "No table can seat 12 at the requested time" } });
    await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
    await reconcileBooking(OWNER, id);
    const [after] = await linksOf(id);
    expect(after).toMatchObject({ state: "live", toCancelIds: [] });
    expect(after.previousReservationIds).toEqual([first.nbiReservationId]);
    expect(live()).toHaveLength(1);
    expect(live()[0]).toMatchObject({ id: after.nbiReservationId, bookingDateTime: `${DAY2}T18:00:00`, status: "C" });
    expect(await alerts(NBI_ALERT_KINDS.moveFailed)).toEqual([]);
  });

  it("a paid booking isn't replaced when the event moves: the owner is told to move it", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    fake.markPaid(link.nbiReservationId!);
    await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
    const r = await reconcileBooking(OWNER, id);
    expect(r.lines.map(l => l.summary).join("\n")).toMatch(/not changed \(day .*\): Now Book It won't change a booking with a payment on it/);
    expect(posts()).toHaveLength(1);
    expect(live().map(x => x.bookingDateTime)).toEqual([`${DAY}T18:00:00`]);
    const [a] = await alerts(NBI_ALERT_KINDS.conflict);
    // Send now can't get round a payment, so it isn't offered.
    expect(a.body).toBe("Now Book It won't change a booking with a payment on it. Make this change in Now Book It yourself.");
  });

  it("a paid booking Now Book It refused to move for want of a table isn't replaced either", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    fake.markPaid(link.nbiReservationId!);
    // Now Book It may look for a table before it looks at the payment.
    fake.failNext({ method: "PATCH", status: 409, body: { detail: "No table can seat 12 at the requested time" } });
    await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
    await reconcileBooking(OWNER, id);
    expect(posts()).toHaveLength(1);
    expect(live().map(x => x.bookingDateTime)).toEqual([`${DAY}T18:00:00`]);
    expect((await linksOf(id))[0]).toMatchObject({ state: "live", nbiReservationId: link.nbiReservationId });
  });

  describe("a paid booking is never cancelled and forgotten, so nothing is added beside it", () => {
    const said = (r: { lines: { outcome: string; summary: string }[] }) => r.lines.map(l => `${l.outcome}: ${l.summary}`).join("\n");

    it("the event moves to a day with no table: the booking stays, the owner is told to move it, and moving back adds nothing", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      fake.markPaid(link.nbiReservationId!);
      // Dinner doesn't run on Mondays at the fake venue.
      const monday = nzDay(17, 1);
      await setEvent(id, { eventDate: at(monday, "18:00"), eventEndDate: at(monday, "21:00") });
      const r = await reconcileBooking(OWNER, id);
      expect(said(r)).toMatch(/failed: .*not changed \(day .*\): Now Book It won't change a booking with a payment on it/);
      expect(said(r)).not.toMatch(/ok: .*cancelled/);
      expect(fake.writes().filter(w => w.path.endsWith("/cancel"))).toEqual([]);
      expect((await linksOf(id)).map(l => l.state)).toEqual(["live"]);
      expect(await alerts(NBI_ALERT_KINDS.moveFailed)).toEqual([]);
      expect(await alerts(NBI_ALERT_KINDS.conflict)).toHaveLength(1);
      // Back to the first day, with more guests: still the one booking.
      await setEvent(id, { eventDate: at(DAY, "18:00"), eventEndDate: at(DAY, "21:00"), guestCount: 6 });
      await reconcileBooking(OWNER, id);
      expect(posts()).toHaveLength(1);
      expect(live().map(x => x.id)).toEqual([link.nbiReservationId]);
    });

    it("the event moves further ahead than Now Book It takes: the booking stays, and no second one is added later", async () => {
      await connect("live", { horizonDays: 30, horizonCheckedAt: new Date() });
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      fake.markPaid(link.nbiReservationId!);
      const far = nzDay(45);
      await setEvent(id, { eventDate: at(far, "18:00"), eventEndDate: at(far, "21:00") });
      const r = await reconcileBooking(OWNER, id);
      expect(said(r)).toMatch(/not changed \(day .*\): Now Book It won't change a booking with a payment on it/);
      expect((await linksOf(id)).map(l => [l.state, l.sendFrom])).toEqual([["live", null]]);
      expect(await alerts(NBI_ALERT_KINDS.moveFailed)).toEqual([]);
      // Now Book It takes that day now: nothing is added beside the paid booking.
      await connect("live", { horizonDays: 90, horizonCheckedAt: new Date() });
      await reconcileBooking(OWNER, id, { checkDrift: true });
      expect(posts()).toHaveLength(1);
      expect(live().map(x => x.id)).toEqual([link.nbiReservationId]);
    });

    it("paid between the look and the cancel: the booking stays, and the owner isn't told VenueFlow cancelled it", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      fake.failNext({ method: "POST", pathIncludes: "/cancel", status: 501, body: { detail: "The reservation involves a payment" } });
      const monday = nzDay(17, 1);
      await setEvent(id, { eventDate: at(monday, "18:00"), eventEndDate: at(monday, "21:00") });
      const r = await reconcileBooking(OWNER, id);
      expect(said(r)).toMatch(/failed: Courtyard · not cancelled in Now Book It \(the event moved to another day\)/);
      expect((await linksOf(id)).map(l => l.state)).toEqual(["live"]);
      expect(live()).toHaveLength(1);
      expect(await alerts(NBI_ALERT_KINDS.moveFailed)).toEqual([]);
    });

    it("the event is cancelled, then confirmed again: no second booking; cancelled by hand, the link closes quietly", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      fake.markPaid(link.nbiReservationId!);
      await setEvent(id, { status: "cancelled" });
      const r = await reconcileBooking(OWNER, id);
      expect(said(r)).toMatch(/failed: Courtyard · not cancelled in Now Book It \(the event was cancelled\): Now Book It won't cancel a booking with a payment on it/);
      expect((await linksOf(id)).map(l => l.state)).toEqual(["live"]);
      expect(await alerts(NBI_ALERT_KINDS.cancelByHand)).toHaveLength(1);
      // The daily sweep says nothing new.
      expect((await reconcileBooking(OWNER, id, { checkDrift: true, checkAreas: true })).lines).toEqual([]);
      // The client is back on: the paid booking is the event's again.
      await setEvent(id, { status: "confirmed" });
      await reconcileBooking(OWNER, id);
      expect(posts()).toHaveLength(1);
      expect(live().map(x => x.id)).toEqual([link.nbiReservationId]);
      // Cancelled again, and this time the owner cancels it in Now Book It's
      // diary (refunding the deposit there): the next run closes the link and
      // raises nothing.
      await setEvent(id, { status: "cancelled" });
      await reconcileBooking(OWNER, id);
      fake.cancelInDiary(link.nbiReservationId!);
      await reconcileBooking(OWNER, id, { checkDrift: true, checkAreas: true });
      expect((await linksOf(id)).map(l => l.state)).toEqual(["cancelled"]);
      expect(await alerts(NBI_ALERT_KINDS.changed)).toEqual([]);
    });

    it("the event goes ahead again: \"cancel it yourself\" is put away; cancelled once more, the owner is told again", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      fake.markPaid(link.nbiReservationId!);
      await setEvent(id, { status: "cancelled" });
      await reconcileBooking(OWNER, id);
      const unread = async () => (await alerts(NBI_ALERT_KINDS.cancelByHand)).filter(a => !a.readAt);
      expect(await unread()).toHaveLength(1);
      await setEvent(id, { status: "confirmed" });
      await reconcileBooking(OWNER, id);
      expect(await unread()).toEqual([]);
      expect((await linksOf(id))[0]).toMatchObject({ state: "live", lastError: null });
      await nbiDailySweep({ ownerId: OWNER });
      expect(await unread()).toEqual([]);
      // Cancelled again: the same alert is unread again, once.
      await setEvent(id, { status: "cancelled" });
      const r = await reconcileBooking(OWNER, id);
      expect(said(r)).toMatch(/failed: Courtyard · not cancelled in Now Book It \(the event was cancelled\)/);
      expect(await unread()).toHaveLength(1);
      expect(await alerts(NBI_ALERT_KINDS.cancelByHand)).toHaveLength(1);
      await (await db()).update(venueNotifications).set({ readAt: new Date() }).where(eq(venueNotifications.ownerId, OWNER));
      await nbiDailySweep({ ownerId: OWNER });
      expect(await unread()).toEqual([]);
    });

    it("the event goes ahead again in another area Now Book It won't move it to: \"cancel it yourself\" is put away, and the booking stays", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      fake.markPaid(link.nbiReservationId!);
      await setEvent(id, { status: "cancelled" });
      await reconcileBooking(OWNER, id);
      const unread = async (kind: string) => (await alerts(kind)).filter(a => !a.readAt);
      expect(await unread(NBI_ALERT_KINDS.cancelByHand)).toHaveLength(1);
      // The client goes ahead, in the Restaurant: the move is refused (the payment).
      await setEvent(id, { status: "confirmed", spaceName: "Restaurant" });
      const r = await reconcileBooking(OWNER, id);
      expect(said(r)).toMatch(/failed: .*Main Dining · not changed \(area → Main Dining.*\): Now Book It won't change a booking with a payment on it/);
      expect(await unread(NBI_ALERT_KINDS.cancelByHand)).toEqual([]);
      expect(await unread(NBI_ALERT_KINDS.conflict)).toHaveLength(1);
      await nbiDailySweep({ ownerId: OWNER });
      expect(await unread(NBI_ALERT_KINDS.cancelByHand)).toEqual([]);
      expect(live().map(x => x.id)).toEqual([link.nbiReservationId]);
      // Cancelled once more: the owner is told again.
      await setEvent(id, { status: "cancelled" });
      await reconcileBooking(OWNER, id);
      expect(await unread(NBI_ALERT_KINDS.cancelByHand)).toHaveLength(1);
    });

    it("the event goes ahead again but is held (a space renamed): \"cancel it yourself\" is put away for the area it still plans", async () => {
      const id = await event({ spaceName: "Courtyard, Restaurant", guestCount: 30 });
      await reconcileBooking(OWNER, id);
      for (const x of live()) fake.markPaid(x.id);
      await setEvent(id, { status: "cancelled" });
      await reconcileBooking(OWNER, id);
      const unread = async () => (await alerts(NBI_ALERT_KINDS.cancelByHand)).filter(a => !a.readAt).map(a => a.title);
      expect(await unread()).toHaveLength(2);
      await (await db()).update(eventSpaces).set({ name: "Courtyard Garden" }).where(eq(eventSpaces.id, space["Courtyard"]));
      await setEvent(id, { status: "confirmed" });
      const r = await reconcileBooking(OWNER, id);
      expect(said(r)).toMatch(/held back/);
      // Main Dining is still the event's; which space the Courtyard booking
      // is for can't be told yet.
      expect(await unread()).toEqual([expect.stringMatching(/yourself \(Courtyard, /)]);
      expect(live()).toHaveLength(2);
    });
  });

  it("a replaced booking Now Book It won't cancel (paid since) is named to the owner, not logged as cancelled", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    fake.failNext({ method: "PATCH", status: 409, body: { detail: "No table can seat 12 at the requested time" } });
    fake.failNext({ method: "POST", pathIncludes: "/cancel", status: 501, body: { detail: "The reservation involves a payment" } });
    await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
    const r = await reconcileBooking(OWNER, id);
    const said = r.lines.map(l => `${l.outcome}: ${l.summary}`).join("\n");
    expect(said).not.toMatch(/cancelled the old one|ok: .*cancelled the booking it replaced/);
    expect(said).toMatch(/failed: .*couldn't cancel the booking it replaced/);
    const [after] = await linksOf(id);
    expect(after.toCancelIds).toEqual([]);
    expect(after.previousReservationIds).toEqual([link.nbiReservationId]);
    const [a] = await alerts(NBI_ALERT_KINDS.cancelByHand);
    expect(a.title).toBe(`Cancel Mere's function's old booking in Now Book It yourself (${dayLabel(DAY)})`);
    // Not sent again on the next run.
    const cancels = () => fake.writes().filter(w => w.path.endsWith("/cancel")).length;
    const before = cancels();
    await reconcileBooking(OWNER, id);
    expect(cancels()).toBe(before);
  });

  it("a replaced booking Now Book It was changing at the same moment is cancelled on the next run", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    fake.failNext({ method: "PATCH", status: 409, body: { detail: "No table can seat 12 at the requested time" } });
    fake.failNext({ method: "POST", pathIncludes: "/cancel", status: 409, body: { detail: "The reservation was changed by a concurrent request" } });
    await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
    expect((await reconcileBooking(OWNER, id)).outcome).toBe("retry");
    expect((await linksOf(id))[0].toCancelIds).toEqual([link.nbiReservationId]);
    expect(live()).toHaveLength(2);
    await reconcileBooking(OWNER, id);
    expect(live().map(x => x.bookingDateTime)).toEqual([`${DAY2}T18:00:00`]);
    expect((await linksOf(id))[0].toCancelIds).toEqual([]);
  });

  it("a move to a day Now Book It can't take: the old day is cancelled and the owner told", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    // Dinner doesn't run on Mondays at the fake venue.
    const monday = nzDay(17, 1);
    await setEvent(id, { eventDate: at(monday, "18:00"), eventEndDate: at(monday, "21:00") });
    await reconcileBooking(OWNER, id);
    expect(live()).toEqual([]);
    const links = await linksOf(id);
    expect(links.map(l => l.state)).toEqual(["cancelled", "failed"]);
    const [a] = await alerts(NBI_ALERT_KINDS.moveFailed);
    expect(a.title).toMatch(/moved to Mon .*, but its Now Book It booking couldn't move/);
    expect(a.body).toMatch(/VenueFlow cancelled the booking on Fri/);
    // Not tried again until the event changes.
    const before = fake.requests.length;
    await reconcileBooking(OWNER, id);
    expect(fake.requests.length).toBe(before);
  });

  for (const guests of [12, 4]) {
    it(`a move to another day whose answer was lost is found on the new day, never doubled or left behind (${guests} guests)`, async () => {
      const id = await event({ guestCount: guests });
      await reconcileBooking(OWNER, id);
      const [first] = await linksOf(id);
      await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
      // Now Book It moves it, but its answer never arrives.
      fake.failNext({ status: 200, method: "PATCH", dropAfterHandling: true });
      expect((await reconcileBooking(OWNER, id)).outcome).toBe("retry");
      const [marked] = await linksOf(id);
      expect(marked.pendingRefDate).toBe(DAY2);
      const r2 = await reconcileBooking(OWNER, id);
      expect(r2.lines.map(l => l.summary).join("\n")).toMatch(/found the booking Now Book It moved/);
      const links = await linksOf(id);
      expect(links).toHaveLength(1);
      expect(links[0]).toMatchObject({ state: "live", pendingRefToken: null, pendingSent: null });
      expect(links[0].previousReservationIds).toEqual([first.nbiReservationId]);
      expect(live()).toHaveLength(1);
      expect(live()[0]).toMatchObject({ id: links[0].nbiReservationId, bookingDateTime: `${DAY2}T18:00:00`, movedFromBookingId: first.nbiReservationId });
      expect(await alerts()).toEqual([]);
      // Nothing more to send; cancelling the event cancels the moved booking.
      const before = fake.writes().length;
      expect((await reconcileBooking(OWNER, id)).lines).toEqual([]);
      expect(fake.writes().length).toBe(before);
      await setEvent(id, { status: "cancelled" });
      await reconcileBooking(OWNER, id);
      expect(live()).toEqual([]);
    });
  }

  it("a lost move answer while the event is cancelled: the moved booking is found and cancelled", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
    fake.failNext({ status: 200, method: "PATCH", dropAfterHandling: true });
    await reconcileBooking(OWNER, id);
    await setEvent(id, { status: "cancelled" });
    await reconcileBooking(OWNER, id);
    expect(live()).toEqual([]);
    expect((await linksOf(id)).map(l => l.state)).toEqual(["cancelled"]);
  });

  describe("a booking followed after a lost answer is filed under its new area", () => {
    const toMain = (id: number, day: string) => setEvent(id, { spaceName: "Restaurant", eventDate: at(day, "18:00"), eventEndDate: at(day, "21:00") });
    const keepMainClear = async () => (await db()).update(nbiAreaMappings).set({ keepClear: true }).where(eq(nbiAreaMappings.spaceId, space["Restaurant"]));
    /** One booking, in Main Dining, under its key; `creates` POSTs in all. */
    const filedUnderMain = async (id: number, creates = 1) => {
      expect(posts()).toHaveLength(creates);
      const mine = (await linksOf(id)).filter(l => l.state === "live");
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ linkKey: "section:section_main", sectionId: "section_main", sectionName: "Main Dining", nbiReservationId: live()[0].id });
      expect(live()).toHaveLength(1);
      expect(live()[0].requestedSectionId).toBe("section_main");
      // A space with no Now Book It area added after: nothing is added twice.
      await setEvent(id, { spaceName: "Restaurant, Garden" });
      await reconcileBooking(OWNER, id);
      expect(live()).toHaveLength(1);
      expect(posts()).toHaveLength(creates);
    };

    it("a move to another day and area whose answer was lost", async () => {
      await keepMainClear();
      const id = await event({ guestCount: 4 });
      await reconcileBooking(OWNER, id);
      await toMain(id, DAY2);
      fake.failNext({ status: 200, method: "PATCH", dropAfterHandling: true });
      expect((await reconcileBooking(OWNER, id)).outcome).toBe("retry");
      const r = await reconcileBooking(OWNER, id, { checkAreas: true });
      expect(r.lines.map(l => l.summary).join("\n")).toMatch(new RegExp(`${dayLabel(DAY2)} · Main Dining · found the booking Now Book It moved`));
      // The keep-clear check runs for the new area.
      expect(r.lines.some(l => l.action === "check" && /Main Dining · (can still be booked online|closed to online bookings)/.test(l.summary))).toBe(true);
      await filedUnderMain(id);
    });

    it("a booking staff already moved to that day and area in Now Book It", async () => {
      const id = await event({ guestCount: 4 });
      await reconcileBooking(OWNER, id);
      const [orig] = live();
      await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/${DEMO_VENUE_ID}/reservation/${orig.id}`, {
        method: "PATCH", headers: { authorization: `Bearer ${DEMO_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ localBookingDateAndTime: `${DAY2}T18:00:00`, sectionId: "section_main", includeDiaryOnlyTables: true }),
      });
      await toMain(id, DAY2);
      const r = await reconcileBooking(OWNER, id);
      expect(r.lines.map(l => l.summary).join("\n")).toMatch(/followed the booking moved to/);
      await filedUnderMain(id);
    });

    it("a booking staff moved to that day only: it is moved to the new area too, not just filed there", async () => {
      const id = await event({ guestCount: 4 });
      await reconcileBooking(OWNER, id);
      const [orig] = live();
      await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/${DEMO_VENUE_ID}/reservation/${orig.id}`, {
        method: "PATCH", headers: { authorization: `Bearer ${DEMO_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ localBookingDateAndTime: `${DAY2}T18:00:00`, includeDiaryOnlyTables: true }),
      });
      await toMain(id, DAY2);
      await reconcileBooking(OWNER, id);
      expect(live()[0].tableIds.every(t => !t.startsWith("table_c"))).toBe(true);
      expect((await linksOf(id))[0].sent).toMatchObject({ date: DAY2, sectionId: "section_main" });
      await filedUnderMain(id);
    });

    it("a new area booked first (Now Book It wouldn't move it) whose answer was lost", async () => {
      const id = await event({ guestCount: 4 });
      await reconcileBooking(OWNER, id);
      await setEvent(id, { spaceName: "Restaurant" });
      fake.failNext({ status: 409, method: "PATCH", body: { detail: "No table can seat 4 at the requested time" } });
      fake.failNext({ status: 200, method: "POST", pathIncludes: "/reservation", dropAfterHandling: true });
      expect((await reconcileBooking(OWNER, id)).outcome).toBe("retry");
      // A space with no Now Book It area added before the next run.
      await setEvent(id, { spaceName: "Restaurant, Garden" });
      await reconcileBooking(OWNER, id);
      await filedUnderMain(id, 2);
    });

    it("a waiting link for the new area, left by Send now while writes were stopped, is closed instead", async () => {
      const id = await event({ guestCount: 4 });
      await reconcileBooking(OWNER, id);
      await toMain(id, DAY2);
      fake.failNext({ status: 200, method: "PATCH", dropAfterHandling: true });
      await reconcileBooking(OWNER, id);
      vi.stubEnv("NBI_WRITES_DISABLED", "true");
      try {
        await reconcileBooking(OWNER, id, { explicitSend: true });
      } finally {
        vi.stubEnv("NBI_WRITES_DISABLED", "");
      }
      expect((await linksOf(id)).filter(l => l.linkKey === "section:section_main" && l.state === "pending")).toHaveLength(1);
      expect((await reconcileBooking(OWNER, id)).outcome).toBe("done");
      await filedUnderMain(id);
    });
  });

  it("a check (or a Preview sweep) during a lost move leaves it for the next run, which follows the moved booking", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
    fake.failNext({ status: 200, method: "PATCH", dropAfterHandling: true });
    expect((await reconcileBooking(OWNER, id)).outcome).toBe("retry");
    // "Check with Now Book It" before the retry: the old booking reads as cancelled.
    await reconcileBooking(OWNER, id, { forcePreview: true, checkAreas: true, checkDrift: true, recordChecks: true, explicitSend: true });
    expect((await linksOf(id))[0]).toMatchObject({ state: "live", pendingRefDate: DAY2 });
    expect(await alerts(NBI_ALERT_KINDS.changed)).toEqual([]);
    const r = await reconcileBooking(OWNER, id);
    expect(r.lines.map(l => l.summary).join("\n")).toMatch(/found the booking Now Book It moved/);
    const links = await linksOf(id);
    expect(links).toHaveLength(1);
    expect(live()).toHaveLength(1);
    expect(links[0]).toMatchObject({ state: "live", nbiReservationId: live()[0].id, pendingRefToken: null });
    expect(live()[0].bookingDateTime).toBe(`${DAY2}T18:00:00`);
  });

  it("\"Send now\" puts VenueFlow's time and guests back after a change in Now Book It's diary", async () => {
    const id = await event({ guestCount: 4 });
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    // Staff move it to 7 pm and make it 6 guests in Now Book It.
    await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${encodeURIComponent(link.nbiReservationId!)}`, {
      method: "PATCH", headers: { authorization: `Bearer ${DEMO_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ localBookingDateAndTime: `${DAY}T19:00:00`, partySize: 6 }),
    });
    await reconcileBooking(OWNER, id, { checkDrift: true });
    const [drifted] = await linksOf(id);
    expect(drifted.driftNote).toMatch(/now 7:00 pm, 6 guests/);
    expect(await alerts("nbi_changed")).toHaveLength(1);
    // An ordinary run leaves Now Book It's version alone.
    await reconcileBooking(OWNER, id);
    expect(live()[0]).toMatchObject({ bookingDateTime: `${DAY}T19:00:00`, partySize: 6 });
    // "Send now" puts VenueFlow's back.
    const r = await reconcileBooking(OWNER, id, { retryRefused: true });
    expect(r.lines.map(l => l.summary)).toContain(`${dayLabel(DAY)} · Courtyard · put back VenueFlow's time (6:00 pm) and guests (4)`);
    expect(live()[0]).toMatchObject({ id: link.nbiReservationId, bookingDateTime: `${DAY}T18:00:00`, partySize: 4 });
    const [after] = await linksOf(id);
    expect(after.driftNote).toBeNull();
    // Nothing more to send after that.
    expect((await reconcileBooking(OWNER, id, { retryRefused: true })).lines).toEqual([]);
    // Moved again in the diary while the event changes too: both are said.
    await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${encodeURIComponent(link.nbiReservationId!)}`, {
      method: "PATCH", headers: { authorization: `Bearer ${DEMO_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ localBookingDateAndTime: `${DAY}T19:00:00` }),
    });
    await reconcileBooking(OWNER, id, { checkDrift: true });
    await setEvent(id, { guestCount: 5 });
    const r2 = await reconcileBooking(OWNER, id, { retryRefused: true });
    expect(r2.lines.map(l => l.summary)).toContain(`${dayLabel(DAY)} · Courtyard · changed guests 4 → 5, notes; put back VenueFlow's time (6:00 pm)`);
  });

  it("a change to a paid booking is one PATCH, not a second one without the notes", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    fake.markPaid(live()[0].id);
    await setEvent(id, { guestCount: 14 });
    const r = await reconcileBooking(OWNER, id);
    expect(r.lines.map(l => l.summary).join("\n")).toMatch(/not changed \(guests 12 → 14, notes\): Now Book It won't change a booking with a payment on it/);
    expect(fake.writes().filter(w => w.method === "PATCH" && w.status === 501)).toHaveLength(1);
  });

  it("notes Now Book It won't change yet don't stop the rest of a change", async () => {
    fake = createFakeNbi();
    fake.venue()!.notesPatch501 = true;
    __setNbiTransportForTests(fake.fetch);
    const id = await event();
    await reconcileBooking(OWNER, id);
    await setEvent(id, { guestCount: 14, eventType: "Christmas party" });
    const r = await reconcileBooking(OWNER, id);
    expect(live()[0].partySize).toBe(14);
    expect(r.lines.map(l => l.summary).join(" ")).toMatch(/doesn't take changes to notes or tags yet/);
    // Recorded as done: not tried again and again.
    const before = fake.requests.length;
    await reconcileBooking(OWNER, id);
    expect(fake.requests.length).toBe(before);
  });

  describe("what staff add to a booking in Now Book It is kept when VenueFlow changes it", () => {
    /** Staff change a booking in Now Book It's diary. */
    async function staffPatch(id: string, body: Record<string, unknown>) {
      const r = await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${encodeURIComponent(id)}`, {
        method: "PATCH", headers: { authorization: `Bearer ${DEMO_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      expect(r.status).toBe(200);
    }

    it("notes staff added stay when the guests change; VenueFlow's part and its reference are brought up to date", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [res] = live();
      await staffPatch(res.id, { notes: `${res.notes} | Staff: nut allergy at table 4` });
      await setEvent(id, { guestCount: 14 });
      await reconcileBooking(OWNER, id);
      const notes = live()[0].notes!;
      expect(notes).toContain(" | Staff: nut allergy at table 4");
      expect(notes).toContain("14 guests");
      expect(notes).not.toContain("12 guests");
      expect(notes).toMatch(REF_TOKEN_RE);
      expect(live()[0].partySize).toBe(14);
    });

    it("an event type with $ in it goes into the notes as typed, and staff notes stay once", async () => {
      const type = "Trivia $& raffle $' prize $$";
      const id = await event({ eventType: type });
      await reconcileBooking(OWNER, id);
      const [res] = live();
      await staffPatch(res.id, { notes: `${res.notes}\nStaff: allergy table 4` });
      await setEvent(id, { guestCount: 14 });
      const r = await reconcileBooking(OWNER, id);
      const notes = live()[0].notes!;
      expect(notes.split("Staff: allergy table 4")).toHaveLength(2);
      expect(notes.split(type)).toHaveLength(2);
      expect(notes).toContain("14 guests");
      // VenueFlow's part is found again next time.
      await setEvent(id, { guestCount: 15 });
      const r2 = await reconcileBooking(OWNER, id);
      expect([...r.lines, ...r2.lines].map(l => l.summary).join("\n")).not.toMatch(/notes left as they are/);
      expect(live()[0].notes).toContain("15 guests");
    });

    it("staff edits inside VenueFlow's part of the notes are left alone, and the log says so", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [res] = live();
      const edited = res.notes!.replace("Corporate dinner", "Corporate dinner (all vegan)");
      await staffPatch(res.id, { notes: edited });
      await setEvent(id, { guestCount: 14 });
      const r = await reconcileBooking(OWNER, id);
      expect(live()[0]).toMatchObject({ notes: edited, partySize: 14 });
      expect(r.lines.map(l => l.summary)).toContain(`${dayLabel(DAY)} · Courtyard · notes left as they are: they were changed in Now Book It`);
    });

    it("long staff notes: VenueFlow's part is cut to fit Now Book It's 1000 characters, never the staff text or the reference", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [res] = live();
      const staff = ` | Staff: ${"x".repeat(1000 - res.notes!.length - 10)}`;
      await staffPatch(res.id, { notes: `${res.notes}${staff}` });
      await setEvent(id, { guestCount: 14, eventType: "Corporate dinner and awards night for the whole regional team" });
      await reconcileBooking(OWNER, id);
      const notes = live()[0].notes!;
      expect(notes.length).toBeLessThanOrEqual(1000);
      expect(notes.endsWith(staff)).toBe(true);
      expect(notes).toMatch(new RegExp(`… \\[${REF_TOKEN_RE.source}\\]`));
      expect(live()[0].partySize).toBe(14);
      // The part cut to fit is found again on the next change.
      await setEvent(id, { guestCount: 15, eventType: "Corporate dinner" });
      const r = await reconcileBooking(OWNER, id);
      expect(r.lines.map(l => l.summary).join("\n")).not.toMatch(/notes left as they are/);
      const after = live()[0].notes!;
      expect(after).toContain("Corporate dinner · 15 guests");
      expect(after.endsWith(staff)).toBe(true);
      expect(after.match(new RegExp(REF_TOKEN_RE.source, "g"))).toHaveLength(1);
    });

    it("tags staff added stay when the Function tag changes or is cleared", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [res] = live();
      await staffPatch(res.id, { tagIds: ["tag_function", "tag_vip", "tag_allergy_nuts"] });
      await (await db()).update(nbiConnections).set({ functionTagId: "tag_birthday" }).where(eq(nbiConnections.ownerId, OWNER));
      await reconcileBooking(OWNER, id);
      expect([...live()[0].tagIds].sort()).toEqual(["tag_allergy_nuts", "tag_birthday", "tag_vip"]);
      await (await db()).update(nbiConnections).set({ functionTagId: null }).where(eq(nbiConnections.ownerId, OWNER));
      await reconcileBooking(OWNER, id);
      expect([...live()[0].tagIds].sort()).toEqual(["tag_allergy_nuts", "tag_vip"]);
    });
  });

  it("\"Send now\" tries again what Now Book It refused", async () => {
    const id = await event();
    fake.failNext({ method: "POST", pathIncludes: "/reservation", status: 409, body: { detail: "No table can seat 12 at the requested time" } });
    await reconcileBooking(OWNER, id);
    expect((await linksOf(id))[0].state).toBe("failed");
    await reconcileBooking(OWNER, id);
    expect(live()).toEqual([]);
    await reconcileBooking(OWNER, id, { retryRefused: true });
    expect(live()).toHaveLength(1);
  });

  describe("moving back to an area Now Book It refused before is a move, never a bare cancel", () => {
    /** Refused in Main Dining, then sent to the Courtyard. */
    async function refusedThenCourtyard() {
      const id = await event({ spaceName: "Restaurant", guestCount: 12 });
      fake.failNext({ method: "POST", pathIncludes: "/reservation", status: 409, body: { detail: "No table can seat 12 at the requested time" } });
      await reconcileBooking(OWNER, id);
      expect((await linksOf(id)).map(l => l.state)).toEqual(["failed"]);
      await setEvent(id, { spaceName: "Courtyard" });
      await reconcileBooking(OWNER, id);
      const [court] = live();
      expect(court.requestedSectionId).toBe("section_courtyard");
      return { id, court };
    }

    it("refused again: the Courtyard booking stays, and the owner is told", async () => {
      const { id, court } = await refusedThenCourtyard();
      await setEvent(id, { spaceName: "Restaurant", guestCount: 14 });
      fake.failNext({ method: "PATCH", status: 409, body: { detail: "No table can seat 14 at the requested time" } });
      fake.failNext({ method: "POST", pathIncludes: "/reservation", status: 409, body: { detail: "No table can seat 14 at the requested time" } });
      const r = await reconcileBooking(OWNER, id);
      expect(r.lines.map(l => `${l.outcome}: ${l.summary}`).join("\n")).not.toMatch(/ok: .*cancelled in Now Book It/);
      expect(live().map(x => x.id)).toEqual([court.id]);
      expect((await alerts(NBI_ALERT_KINDS.conflict)).filter(a => !a.readAt)).toHaveLength(1);
    });

    it("the same details as the refusal: moved there with a PATCH, and the old refusal no longer shows", async () => {
      const { id, court } = await refusedThenCourtyard();
      await setEvent(id, { spaceName: "Restaurant" });
      await reconcileBooking(OWNER, id);
      expect(live().map(x => [x.id, x.requestedSectionId])).toEqual([[court.id, "section_main"]]);
      expect((await linksOf(id)).map(l => `${l.linkKey}=${l.state}`)).toEqual(["section:section_main=cancelled", "section:section_main=live"]);
    });
  });

  it("an area change Now Book It accepts is a PATCH on the same booking", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [first] = await linksOf(id);
    await setEvent(id, { spaceName: "Restaurant" });
    await reconcileBooking(OWNER, id);
    const [after] = await linksOf(id);
    expect(after).toMatchObject({ nbiReservationId: first.nbiReservationId, linkKey: "section:section_main" });
    expect(fake.writes().filter(w => w.path.endsWith("/cancel"))).toEqual([]);
  });

  it("more guests is a PATCH of partySize", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    await setEvent(id, { guestCount: 14 });
    await reconcileBooking(OWNER, id);
    expect(fake.requests.filter(r => r.method === "PATCH").at(-1)!.body).toMatchObject({ partySize: 14, includeDiaryOnlyTables: true });
    expect(live()[0].partySize).toBe(14);
  });

  it("an event in two spaces gets one booking per area, guests split", async () => {
    const id = await event({ spaceName: "Courtyard, Restaurant", guestCount: 21 });
    await reconcileBooking(OWNER, id);
    const parts = live().map(r => [r.requestedSectionId, r.partySize]).sort();
    expect(parts).toEqual([["section_courtyard", 8], ["section_main", 13]]);
  });

  it("cancelling the event cancels the booking", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    await setEvent(id, { status: "cancelled" });
    await reconcileBooking(OWNER, id);
    expect((await linksOf(id))[0].state).toBe("cancelled");
    expect(live()).toEqual([]);
  });

  it("deleting the event cancels the booking", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    await (await db()).delete(bookings).where(eq(bookings.id, id));
    const r = await reconcileBooking(OWNER, id);
    expect(r.plan?.kind).toBe("cancel");
    expect((await linksOf(id))[0].state).toBe("cancelled");
    expect(live()).toEqual([]);
  });

  it("a booking cancelled in Now Book It isn't added again until the owner says so, and raises an alert", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    // Someone cancels it in Now Book It's diary.
    await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${link.nbiReservationId}/cancel`, { method: "POST", headers: { authorization: `Bearer ${DEMO_KEY}` } });
    await nbiDailySweep({ ownerId: OWNER });
    expect((await linksOf(id))[0].state).toBe("nbi_cancelled");
    expect(await alerts(NBI_ALERT_KINDS.changed)).toHaveLength(1);
    // The event changes: still not added again.
    await setEvent(id, { guestCount: 13 });
    const postsBefore = posts().length;
    await reconcileBooking(OWNER, id);
    expect(posts().length).toBe(postsBefore);
    expect(live()).toEqual([]);
    // "Send again": the owner releases it.
    await (await db()).update(nbiLinks).set({ state: "cancelled" }).where(eq(nbiLinks.id, link.id));
    await reconcileBooking(OWNER, id);
    expect(live()).toHaveLength(1);
    expect(live()[0].partySize).toBe(13);
    // Back in Now Book It: the alert has done its job.
    expect((await alerts(NBI_ALERT_KINDS.changed)).map(a => !!a.readAt)).toEqual([true]);
  });

  it("a booking cancelled in Now Book It isn't added again in another area either, until the owner presses Send now", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${link.nbiReservationId}/cancel`, { method: "POST", headers: { authorization: `Bearer ${DEMO_KEY}` } });
    await nbiDailySweep({ ownerId: OWNER });
    expect((await linksOf(id))[0].state).toBe("nbi_cancelled");
    // Someone changes the event's space before it is cancelled in VenueFlow.
    await setEvent(id, { spaceName: "Restaurant" });
    const preview = await reconcileBooking(OWNER, id, { forcePreview: true });
    expect(preview.lines.filter(l => l.outcome === "would")).toEqual([]);
    const r = await reconcileBooking(OWNER, id);
    expect(r.lines.map(l => l.summary).join("\n")).toMatch(/Main Dining · not added: the booking in Courtyard was cancelled in Now Book It\. Press "Send now"/);
    expect(posts()).toHaveLength(1);
    expect(live()).toEqual([]);
    // "Send now": the owner says it should go.
    await reconcileBooking(OWNER, id, { retryRefused: true, checkAreas: true, explicitSend: true });
    expect(live().map(x => x.requestedSectionId)).toEqual(["section_main"]);
    expect((await linksOf(id)).map(l => l.state)).toEqual(["cancelled", "live"]);
    expect((await alerts(NBI_ALERT_KINDS.changed)).map(a => !!a.readAt)).toEqual([true]);
    // A later change of area is a move as usual.
    await setEvent(id, { spaceName: "Courtyard" });
    await reconcileBooking(OWNER, id);
    expect(live().map(x => x.requestedSectionId)).toEqual(["section_courtyard"]);
  });

  describe("a booking moved to another day in Now Book It's diary is followed, never taken for cancelled", () => {
    /** Staff move a booking in Now Book It's diary: a new booking on `day`, the old one cancelled. */
    async function staffMove(id: string, day: string, time = "18:00:00"): Promise<string> {
      const r = await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${encodeURIComponent(id)}`, {
        method: "PATCH", headers: { authorization: `Bearer ${DEMO_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ localBookingDateAndTime: `${day}T${time}`, includeDiaryOnlyTables: true }),
      });
      expect(r.status).toBe(200);
      return ((await r.json()) as { id: string }).id;
    }
    const DAY3 = nzDay(24);

    it("moved by hand to the event's new day after Now Book It refused the change (a payment): followed, nothing added", async () => {
      const id = await event({ guestCount: 4 });
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      fake.failNext({ method: "PATCH", status: 501, body: { detail: "The reservation involves a payment - a deposit, full payment or pre-auth." } });
      await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
      const r = await reconcileBooking(OWNER, id);
      expect(r.lines.map(l => l.summary).join("\n")).toMatch(/Make this change in Now Book It yourself/);
      // The owner does as told.
      const moved = await staffMove(link.nbiReservationId!, DAY2);
      fake.markPaid(moved);
      // "Check with Now Book It" follows it, and says nothing more is to be done.
      const check = await reconcileBooking(OWNER, id, { forcePreview: true, checkAreas: true, checkDrift: true, recordChecks: true, explicitSend: true });
      expect(check.lines.map(l => `${l.outcome}: ${l.summary}`).join("\n")).toMatch(new RegExp(`ok: Courtyard · followed the booking moved to ${dayLabel(DAY2)} in Now Book It`));
      expect(check.lines.filter(l => l.outcome === "would")).toEqual([]);
      const before = fake.writes().length;
      await nbiDailySweep({ ownerId: OWNER });
      expect((await linksOf(id))).toMatchObject([{ state: "live", nbiReservationId: moved, driftNote: null }]);
      expect(await alerts(NBI_ALERT_KINDS.changed)).toEqual([]);
      expect((await alerts(NBI_ALERT_KINDS.conflict)).map(a => !!a.readAt)).toEqual([true]);
      expect((await reconcileBooking(OWNER, id)).lines).toEqual([]);
      expect(fake.writes().length).toBe(before);
      expect(live().map(x => x.id)).toEqual([moved]);
    });

    describe("a paid booking the owner changed by hand as told: taken as done, nothing sent, no alert left", () => {
      const PAID = { method: "PATCH", status: 501, body: { detail: "The reservation involves a payment - a deposit, full payment or pre-auth." } };
      const done = async (id: number, res: string, day: string, writesBefore: number) => {
        expect(fake.writes().length).toBe(writesBefore);
        expect(await linksOf(id)).toMatchObject([{ state: "live", nbiReservationId: res, driftNote: null, refusedHash: null }]);
        expect(await alerts(NBI_ALERT_KINDS.changed)).toEqual([]);
        expect((await alerts(NBI_ALERT_KINDS.conflict)).map(a => !!a.readAt)).toEqual([true]);
        const log = (await (await db()).select().from(nbiSyncLog).where(eq(nbiSyncLog.ownerId, OWNER))).map(l => l.summary);
        expect(log).toContain(`${dayLabel(day)} · Courtyard · notes left as they are: Now Book It won't change a booking with a payment on it`);
        expect((await reconcileBooking(OWNER, id, { checkDrift: true, checkAreas: true })).lines).toEqual([]);
        expect(fake.writes().length).toBe(writesBefore);
      };

      it("a new day and time: the booking moved there is followed", async () => {
        const id = await event({ guestCount: 4 });
        await reconcileBooking(OWNER, id);
        const [link] = await linksOf(id);
        fake.failNext(PAID);
        await setEvent(id, { eventDate: at(DAY2, "19:00"), eventEndDate: at(DAY2, "22:00") });
        expect((await reconcileBooking(OWNER, id)).lines.map(l => l.summary).join("\n")).toMatch(/Make this change in Now Book It yourself/);
        const moved = await staffMove(link.nbiReservationId!, DAY2, "19:00:00");
        fake.markPaid(moved);
        const before = fake.writes().length;
        await nbiDailySweep({ ownerId: OWNER });
        await done(id, moved, DAY2, before);
      });

      it("a new time on the same day", async () => {
        const id = await event({ guestCount: 4 });
        await reconcileBooking(OWNER, id);
        const [link] = await linksOf(id);
        fake.failNext(PAID);
        await setEvent(id, { eventDate: at(DAY, "19:00"), eventEndDate: at(DAY, "22:00") });
        expect((await reconcileBooking(OWNER, id)).lines.map(l => l.summary).join("\n")).toMatch(/Make this change in Now Book It yourself/);
        await staffMove(link.nbiReservationId!, DAY, "19:00:00");
        fake.markPaid(link.nbiReservationId!);
        const before = fake.writes().length;
        await nbiDailySweep({ ownerId: OWNER });
        await done(id, link.nbiReservationId!, DAY, before);
      });

      it("the client's name, email and phone, as Now Book It writes them", async () => {
        const x = await db();
        const [contact] = await x.insert(contacts).values({ ownerId: OWNER, firstName: "Mere", email: "mere@example.test", phone: "021 555 0101" }).returning();
        const id = await event({ guestCount: 4, contactId: contact.id });
        await reconcileBooking(OWNER, id);
        const [link] = await linksOf(id);
        fake.failNext(PAID);
        await setEvent(id, { lastName: "Testkai-Hart", email: "Mere.New@example.test" });
        await x.update(contacts).set({ phone: "021 555 0199" }).where(eq(contacts.id, contact.id));
        expect((await reconcileBooking(OWNER, id)).lines.map(l => l.summary).join("\n")).toMatch(/not changed \(client's details\): .*Make this change in Now Book It yourself/);
        fake.editDinerInDiary(link.nbiReservationId!, { lastName: "Testkai-Hart", email: "mere.new@example.test", phone: "+64 21 555 0199" });
        fake.markPaid(link.nbiReservationId!);
        const before = fake.writes().length;
        await nbiDailySweep({ ownerId: OWNER });
        expect(fake.writes().length).toBe(before);
        expect(await linksOf(id)).toMatchObject([{ state: "live", nbiReservationId: link.nbiReservationId, driftNote: null, refusedHash: null }]);
        expect(await alerts(NBI_ALERT_KINDS.changed)).toEqual([]);
        expect((await alerts(NBI_ALERT_KINDS.conflict)).map(a => !!a.readAt)).toEqual([true]);
        expect((await reconcileBooking(OWNER, id, { checkDrift: true, checkAreas: true })).lines).toEqual([]);
        expect(fake.writes().length).toBe(before);
      });
    });

    it("moved by hand to a day the event isn't on: shown as a change there; cancelling the event cancels the moved booking", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      const moved = await staffMove(link.nbiReservationId!, DAY2);
      await nbiDailySweep({ ownerId: OWNER });
      const [after] = await linksOf(id);
      expect(after).toMatchObject({ state: "live", nbiReservationId: moved });
      expect(after.driftNote).toMatch(new RegExp(`Changed in Now Book It: now ${dayLabel(DAY2)} at 6:00 pm\\. VenueFlow sent ${dayLabel(DAY)} at 6:00 pm\\.`));
      const [a] = await alerts(NBI_ALERT_KINDS.changed);
      expect(a.title).toMatch(/was changed in Now Book It/);
      // An ordinary run leaves Now Book It's version alone.
      await reconcileBooking(OWNER, id);
      expect(live().map(x => x.id)).toEqual([moved]);
      await setEvent(id, { status: "cancelled" });
      await reconcileBooking(OWNER, id);
      expect(live()).toEqual([]);
    });

    it("\"Send now\" moves a booking moved by hand back to the event's day", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      await staffMove(link.nbiReservationId!, DAY2);
      await nbiDailySweep({ ownerId: OWNER });
      const r = await reconcileBooking(OWNER, id, { retryRefused: true, checkAreas: true, explicitSend: true });
      expect(r.lines.map(l => l.summary)).toContain(`${dayLabel(DAY)} · Courtyard · put back VenueFlow's day and time (${dayLabel(DAY)} at 6:00 pm) (Now Book It gave it a new reference: ${live()[0].bookingRef})`);
      expect(live().map(x => x.bookingDateTime)).toEqual([`${DAY}T18:00:00`]);
      expect((await linksOf(id))[0].driftNote).toBeNull();
    });

    describe("the event moves to the day staff already moved its booking to, and the area is full there (by that booking): it stays", () => {
      const kept = async (id: number, moved: string) => {
        expect(fake.writes().filter(w => w.path.endsWith("/cancel"))).toEqual([]);
        expect(posts()).toHaveLength(1);
        expect(live().map(x => [x.id, x.status, x.bookingDateTime])).toEqual([[moved, "C", `${DAY2}T18:00:00`]]);
        expect(await linksOf(id)).toMatchObject([{ state: "live", nbiReservationId: moved, driftNote: null }]);
        expect(await alerts(NBI_ALERT_KINDS.moveFailed)).toEqual([]);
        expect((await alerts(NBI_ALERT_KINDS.changed)).filter(a => !a.readAt)).toEqual([]);
        // Nothing more to send.
        expect((await reconcileBooking(OWNER, id)).lines).toEqual([]);
      };

      it("before anything read the move", async () => {
        const id = await event();
        await reconcileBooking(OWNER, id);
        const moved = await staffMove(live()[0].id, DAY2);
        await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
        const r = await reconcileBooking(OWNER, id);
        expect(r.lines.map(l => `${l.outcome}: ${l.summary}`)).toEqual([`ok: Courtyard · followed the booking moved to ${dayLabel(DAY2)} in Now Book It (ref ${live()[0].bookingRef})`]);
        await kept(id, moved);
      });

      it("after the sweep followed it, and the owner then changed the event to match", async () => {
        const id = await event();
        await reconcileBooking(OWNER, id);
        const moved = await staffMove(live()[0].id, DAY2);
        await nbiDailySweep({ ownerId: OWNER });
        expect(await linksOf(id)).toMatchObject([{ state: "live", nbiReservationId: moved }]);
        expect(await alerts(NBI_ALERT_KINDS.changed)).toHaveLength(1);
        await setEvent(id, { eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
        await reconcileBooking(OWNER, id);
        await kept(id, moved);
      });
    });

    describe("\"Send now\" can't put a booking moved by hand back when the event's day is full: the moved booking stays", () => {
      /** Moved by hand to DAY2, followed by the sweep; then (`full`) another
       *  party takes the Courtyard on the event's own day. */
      async function movedThenFull(full = true) {
        const id = await event();
        await reconcileBooking(OWNER, id);
        const [link] = await linksOf(id);
        const moved = await staffMove(link.nbiReservationId!, DAY2);
        await nbiDailySweep({ ownerId: OWNER });
        if (!full) return { id, moved };
        const other = await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation`, {
          method: "POST", headers: { authorization: `Bearer ${DEMO_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ localBookingDateAndTime: `${DAY}T18:00:00`, partySize: 12, serviceId: (link.sent as { actualServiceId: string }).actualServiceId, sectionId: "section_courtyard", firstName: "Other", lastName: "Guest", email: "other@example.test", includeDiaryOnlyTables: true }),
        });
        expect(other.status).toBe(201);
        return { id, moved };
      }
      const stays = async (id: number, moved: string, r: Awaited<ReturnType<typeof reconcileBooking>>) => {
        expect(r.lines.map(l => `${l.outcome}: ${l.summary}`).join("\n")).toMatch(new RegExp(`failed: ${dayLabel(DAY)} · Courtyard · not changed \\(day back to ${dayLabel(DAY)}\\)`));
        expect(fake.writes().filter(w => w.path.endsWith("/cancel"))).toEqual([]);
        expect(fake.reservations().find(x => x.id === moved)).toMatchObject({ status: "C", bookingDateTime: `${DAY2}T18:00:00` });
        expect(await linksOf(id)).toMatchObject([{ state: "live", nbiReservationId: moved }]);
        expect(await alerts(NBI_ALERT_KINDS.moveFailed)).toEqual([]);
      };

      it("no table there", async () => {
        const { id, moved } = await movedThenFull();
        await stays(id, moved, await reconcileBooking(OWNER, id, { retryRefused: true, checkAreas: true, explicitSend: true }));
      });

      it("Now Book It refuses the move, and then has no table there", async () => {
        const { id, moved } = await movedThenFull(false);
        // The day reads as free, but the PATCH is refused and the next look finds nothing.
        fake.failNext({ method: "PATCH", status: 409, body: { detail: "No table can seat 12 at the requested time" } });
        const base = fake.fetch;
        __setNbiTransportForTests((async (url: string | URL | Request, init?: RequestInit) => {
          if (init?.method === "PATCH") fake.failNext({ method: "GET", pathIncludes: "/availability", status: 409, body: { detail: "No tables available" } });
          return base(url, init);
        }) as typeof fake.fetch);
        await stays(id, moved, await reconcileBooking(OWNER, id, { retryRefused: true, checkAreas: true, explicitSend: true }));
      });
    });

    it("the event is cancelled before anything read the move: the moved booking is cancelled too", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      await staffMove(link.nbiReservationId!, DAY3);
      await setEvent(id, { status: "cancelled" });
      const r = await reconcileBooking(OWNER, id);
      expect(r.lines.map(l => `${l.outcome}: ${l.summary}`)).toEqual([`ok: Courtyard · cancelled in Now Book It (the event was cancelled, moved to ${dayLabel(DAY3)} there)`]);
      expect(live()).toEqual([]);
    });

    it("a booking already cancelled in Now Book It isn't logged as cancelled by VenueFlow", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      fake.cancelInDiary(live()[0].id);
      await setEvent(id, { status: "cancelled" });
      const r = await reconcileBooking(OWNER, id);
      expect(r.lines.map(l => `${l.outcome}: ${l.summary}`)).toEqual(["info: Courtyard · already cancelled, started or gone in Now Book It (the event was cancelled)"]);
    });

    it("a change made in VenueFlow after a move by hand goes to the moved booking, not a new one", async () => {
      const id = await event();
      await reconcileBooking(OWNER, id);
      const [link] = await linksOf(id);
      const moved = await staffMove(link.nbiReservationId!, DAY2);
      await setEvent(id, { guestCount: 14 });
      await reconcileBooking(OWNER, id);
      expect(posts()).toHaveLength(1);
      expect(live().map(x => [x.id, x.partySize])).toEqual([[moved, 14]]);
      expect((await linksOf(id))).toMatchObject([{ state: "live", nbiReservationId: moved }]);
      expect(await alerts(NBI_ALERT_KINDS.changed)).toHaveLength(1);
    });
  });

  it("a create whose answer was lost is found and adopted, never sent twice", async () => {
    const id = await event();
    fake.failNext({ status: 0, method: "POST", pathIncludes: "/reservation", dropAfterHandling: true });
    const first = await reconcileBooking(OWNER, id);
    expect(first.outcome).toBe("retry");
    const [pending] = await linksOf(id);
    expect(pending).toMatchObject({ state: "pending", nbiReservationId: null });
    expect(pending.pendingRefToken).toMatch(REF_TOKEN_RE);
    expect(fake.reservations()).toHaveLength(1); // it was made
    const second = await reconcileBooking(OWNER, id);
    expect(second.outcome).toBe("done");
    const [adopted] = await linksOf(id);
    expect(adopted).toMatchObject({ state: "live", nbiReservationId: fake.reservations()[0].id, pendingRefToken: null });
    expect(posts()).toHaveLength(1);
    expect(fake.reservations()).toHaveLength(1);
    expect(fake.reservations()[0].status).toBe("C");
    // And again: still one.
    await reconcileBooking(OWNER, id);
    expect(posts()).toHaveLength(1);
  });

  it("a create that never reached Now Book It is sent again after one look, a minute on", async () => {
    const id = await event();
    fake.failNext({ method: "POST", pathIncludes: "/reservation", status: 503, body: { code: "AppError", message: "down", requestId: "req-1" } });
    expect((await reconcileBooking(OWNER, id)).outcome).toBe("retry");
    expect(fake.reservations()).toHaveLength(0);
    await reconcileBooking(OWNER, id, { now: new Date(Date.now() + 61_000) });
    expect(live()).toHaveLength(1);
    expect(fake.requests.filter(r => r.method === "GET" && /\/venue\/1001$/.test(r.path))).toHaveLength(1); // the one look
  });

  it("a lost create isn't sent again within the minute Now Book It may still be saving it, whoever runs the event", async () => {
    const id = await event({ guestCount: 4 });
    let held: { url: string; init: RequestInit } | null = null;
    __setNbiTransportForTests(async (url: any, init: any) => {
      if (!held && init?.method === "POST" && /\/reservation$/.test(String(url))) {
        held = { url: String(url), init: { ...init, signal: undefined } };
        throw new TypeError("fetch failed"); // dropped while Now Book It is still working on it
      }
      return fake.fetch(url, init);
    });
    const first = await reconcileLocked(OWNER, id, { retryRefused: true, explicitSend: true });
    expect(first).toMatchObject({ outcome: "retry" });
    expect(first.retryAt!.getTime()).toBeGreaterThan(Date.now() + 55_000);
    // Pressed again, the queue nudged after it, and a cancel-and-restore all wait.
    const again = await reconcileLocked(OWNER, id, { retryRefused: true, explicitSend: true });
    expect(again).toMatchObject({ outcome: "retry", message: "Waiting to see whether Now Book It added it." });
    await reconcileBooking(OWNER, id, { now: new Date(Date.now() + 2000) });
    expect(posts()).toEqual([]); // the lost one never reached the fake's log; nothing else was sent
    // Now Book It finishes the first request: it is found, and there is one booking.
    await fake.fetch(held!.url, held!.init);
    await reconcileBooking(OWNER, id, { now: new Date(Date.now() + 61_000) });
    expect(posts()).toHaveLength(1);
    expect(live()).toHaveLength(1);
    expect((await linksOf(id))[0]).toMatchObject({ state: "live", nbiReservationId: live()[0].id, pendingRefToken: null });
  });

  it("cancelling an event whose create answer was lost moments ago waits for it, then cancels it", async () => {
    const id = await event({ guestCount: 4 });
    let held: { url: string; init: RequestInit } | null = null;
    __setNbiTransportForTests(async (url: any, init: any) => {
      if (!held && init?.method === "POST" && /\/reservation$/.test(String(url))) {
        held = { url: String(url), init: { ...init, signal: undefined } };
        throw new TypeError("fetch failed");
      }
      return fake.fetch(url, init);
    });
    expect((await reconcileBooking(OWNER, id)).outcome).toBe("retry");
    await setEvent(id, { status: "cancelled" });
    expect((await reconcileBooking(OWNER, id)).outcome).toBe("retry");
    await fake.fetch(held!.url, held!.init);
    await reconcileBooking(OWNER, id, { now: new Date(Date.now() + 61_000) });
    expect(live()).toEqual([]);
  });

  it("another server working on the same event: this one sends nothing and tries again in a minute, not as a failed try", async () => {
    const id = await event();
    const other = await (await db()).$client.connect();
    try {
      await other.query("SELECT pg_advisory_lock(hashtext('nbi-run'), $1::int)", [id]);
      expect(await reconcileLocked(OWNER, id)).toMatchObject({ outcome: "retry", busy: true, message: RUN_BUSY_MESSAGE });
      expect(await processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 1000) })).toMatchObject({ retried: 1 });
      const [row] = await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
      expect(row).toMatchObject({ bookingId: id, attempts: 0 });
      expect(fake.requests).toEqual([]);
      expect(await linksOf(id)).toEqual([]);
    } finally {
      await other.query("SELECT pg_advisory_unlock(hashtext('nbi-run'), $1::int)", [id]);
      other.release();
    }
    expect((await reconcileLocked(OWNER, id)).outcome).toBe("done");
    expect(live()).toHaveLength(1);
  });

  it("two workers at once create one booking", async () => {
    const id = await event();
    const rs = await Promise.all([reconcileBooking(OWNER, id), reconcileBooking(OWNER, id), reconcileBooking(OWNER, id)]);
    expect(rs.map(r => r.outcome).sort()).toContain("done");
    expect(posts()).toHaveLength(1);
    expect((await linksOf(id)).filter(l => l.state === "live")).toHaveLength(1);
  });

  it("Preview only reads, never writes, and logs what it would do", async () => {
    await connect("preview");
    const id = await event();
    const r = await reconcileBooking(OWNER, id);
    expect(r.preview).toBe(true);
    expect(fake.writes()).toEqual([]);
    expect(await linksOf(id)).toEqual([]);
    const log = await (await db()).select().from(nbiSyncLog).where(eq(nbiSyncLog.ownerId, OWNER));
    expect(log.every(l => l.preview)).toBe(true);
    expect(log.map(l => l.summary).join("\n")).toMatch(/would add 12 guests at 6:00 pm, confirmed/);
    // The same preview again isn't logged twice.
    await reconcileBooking(OWNER, id);
    expect((await (await db()).select().from(nbiSyncLog).where(eq(nbiSyncLog.ownerId, OWNER))).length).toBe(log.length);
    expect(await alerts()).toEqual([]);
  });

  it("NBI_WRITES_DISABLED=true stops every write even when sending for real; queued events go out after", async () => {
    vi.stubEnv("NBI_WRITES_DISABLED", "true");
    let id = 0;
    try {
      id = await event();
      const r = await reconcileBooking(OWNER, id);
      expect(r.preview).toBe(true);
      expect(r.writesPaused).toBe(true);
      expect(fake.writes()).toEqual([]);
      expect(r.lines.map(l => l.summary).join(" ")).toMatch(/paused on this VenueFlow server/);
      // The queue keeps it while writes are stopped.
      const out = await processNbiQueue({ ownerId: OWNER });
      expect(out.paused).toBe(1);
      expect((await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER))).length).toBe(1);
      expect(fake.writes()).toEqual([]);
    } finally {
      vi.stubEnv("NBI_WRITES_DISABLED", "");
    }
    // Writes allowed again: it goes out on the next pass.
    await (await db()).update(nbiQueue).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(nbiQueue.ownerId, OWNER));
    expect((await processNbiQueue({ ownerId: OWNER })).done).toBe(1);
    expect(live()).toHaveLength(1);
  });

  it("a refused key pauses sending with one alert", async () => {
    const id = await event();
    fake.failNext({ method: "GET", status: 403, body: { code: "ForbiddenError", message: "This API key can't be used for this venue", requestId: "req-403" }, times: 5 });
    const r = await reconcileBooking(OWNER, id);
    expect(r.outcome).toBe("paused");
    const [conn] = await (await db()).select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER));
    expect(conn.status).toBe("auth_failed");
    expect(await alerts(NBI_ALERT_KINDS.auth)).toHaveLength(1);
    // Nothing more is tried, and no second alert.
    const before = fake.requests.length;
    expect((await reconcileBooking(OWNER, id)).outcome).toBe("paused");
    expect(fake.requests.length).toBe(before);
    expect(await alerts(NBI_ALERT_KINDS.auth)).toHaveLength(1);
    expect(fake.writes()).toEqual([]);
  });

  it("an event the older widget sent is left alone", async () => {
    const id = await event({ nbiBookingId: "88112" });
    const r = await reconcileBooking(OWNER, id);
    expect(r.plan?.reason).toBe("legacy");
    expect(fake.requests).toEqual([]);
    await setEvent(id, { guestCount: 30, status: "cancelled" });
    await reconcileBooking(OWNER, id);
    expect(fake.requests).toEqual([]);
    // Cancelled while sending for real: the owner is told once to cancel it
    // in Now Book It herself, and it shows on the Overview.
    const [a] = await alerts("nbi_cancel_by_hand");
    expect(a.title).toMatch(/^Cancel Mere's function's booking in Now Book It yourself/);
    expect(a.body).toMatch(/older booking-widget connection added it to Now Book It \(its number there: 88112\)/);
    await reconcileBooking(OWNER, id);
    expect(await alerts("nbi_cancel_by_hand")).toHaveLength(1);
    const na = await getNeedsAttention(OWNER);
    expect(na.alerts.items.map(x => x.title)).toContain(a.title);
  });

  it("a booking Now Book It won't cancel (a payment on it): the owner is told, and the Overview shows it although the event is cancelled", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    fake.markPaid(link.nbiReservationId!);
    await setEvent(id, { status: "cancelled" });
    await reconcileBooking(OWNER, id);
    const [a] = await alerts("nbi_cancel_by_hand");
    expect(a.title).toBe(`Cancel Mere's function's booking in Now Book It yourself (Courtyard, ${dayLabel(DAY)})`);
    const na = await getNeedsAttention(OWNER);
    expect(na.alerts.items.find(x => x.title === a.title)).toMatchObject({ kind: "nbi_cancel_by_hand" });
    // Kept until read.
    await (await db()).update(venueNotifications).set({ readAt: new Date() }).where(eq(venueNotifications.id, a.id));
    expect((await getNeedsAttention(OWNER)).alerts.items.find(x => x.title === a.title)).toBeUndefined();
  });

  it("an event Now Book It keeps failing on stays queued, is tried once a day, and the owner hears once", async () => {
    const id = await event();
    fake.failNext({ status: 503, pathIncludes: "/availability", times: 100, body: { detail: "down" } });
    let now = Date.now() + 1000;
    const pass = async () => { const out = await processNbiQueue({ ownerId: OWNER, now: new Date(now) }); return out; };
    for (let i = 0; i < 5; i++) { expect((await pass()).retried).toBe(1); now += 7 * 3600_000; }
    expect(await pass()).toMatchObject({ daily: 1 });
    const [row] = await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    expect(row.bookingId).toBe(id);
    expect(row.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(now + 86_400_000 - 1000);
    const [a] = await alerts("nbi_conflict");
    expect(a.title).toBe("VenueFlow couldn't update Now Book It for Mere's function after several tries");
    expect(a.body).toMatch(/keeps trying once a day/);
    // A day later, still down: tried again, and no second alert.
    now += 25 * 3600_000;
    expect(await pass()).toMatchObject({ daily: 1 });
    expect(await alerts("nbi_conflict")).toHaveLength(1);
    // Back up: it goes through, and the alert is settled.
    fake.clearFaults();
    now += 25 * 3600_000;
    expect(await pass()).toMatchObject({ done: 1 });
    expect(live()).toHaveLength(1);
    expect(await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER))).toEqual([]);
    expect((await alerts("nbi_conflict"))[0].readAt).not.toBeNull();
  });

  it("the daily sweep doesn't restart the queue's tries: one alert, marked read once the cancel goes through", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    await (await db()).delete(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    fake.failNext({ status: 503, pathIncludes: "/cancel", times: 100, body: { detail: "down" } });
    await setEvent(id, { status: "cancelled" });
    let now = Date.now() + 1000;
    const pass = () => processNbiQueue({ ownerId: OWNER, now: new Date(now) });
    for (let i = 0; i < 5; i++) { expect((await pass()).retried).toBe(1); now += 7 * 3600_000; }
    expect(await pass()).toMatchObject({ daily: 1 });
    const queueRow = async () => (await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER)))[0];
    const before = await queueRow();
    // Still down at the daily sweep: the queue row keeps its tries and its time.
    await nbiDailySweep({ ownerId: OWNER, now: new Date(now) });
    expect(await queueRow()).toMatchObject({ attempts: before.attempts, nextAttemptAt: before.nextAttemptAt, requestedAt: before.requestedAt });
    now += 25 * 3600_000;
    expect(await pass()).toMatchObject({ daily: 1 });
    expect(await alerts(NBI_ALERT_KINDS.cancelByHand)).toHaveLength(1);
    fake.clearFaults();
    now += 25 * 3600_000;
    expect(await pass()).toMatchObject({ done: 1 });
    expect(live()).toEqual([]);
    expect((await alerts(NBI_ALERT_KINDS.cancelByHand)).map(a => !!a.readAt)).toEqual([true]);
  });

  it("a \"couldn't cancel yet\" alert is marked read when a later change lets the cancel go through at once", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    await (await db()).delete(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    fake.failNext({ status: 503, pathIncludes: "/cancel", times: 100, body: { detail: "down" } });
    await setEvent(id, { status: "cancelled" });
    let now = Date.now() + 1000;
    const pass = () => processNbiQueue({ ownerId: OWNER, now: new Date(now) });
    for (let i = 0; i < 5; i++) { await pass(); now += 7 * 3600_000; }
    expect(await pass()).toMatchObject({ daily: 1 });
    expect(await alerts(NBI_ALERT_KINDS.cancelByHand)).toHaveLength(1);
    // Back up, and the event is changed: queued again, and the cancel goes through at the first try.
    fake.clearFaults();
    await setEvent(id, { guestCount: 13 });
    expect(await processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 1000) })).toMatchObject({ done: 1 });
    expect(live()).toEqual([]);
    expect((await alerts(NBI_ALERT_KINDS.cancelByHand)).map(a => !!a.readAt)).toEqual([true]);
  });

  it("a booking imported from Now Book It is never sent back", async () => {
    const id = await event({ eventType: NBI_IMPORT_EVENT_TYPE, leadId: null, email: "nbi-777@unknown.local" });
    const r = await reconcileBooking(OWNER, id);
    expect(r.plan?.reason).toBe("imported");
    expect(fake.requests).toEqual([]);
  });

  it("renaming a space never cancels: what was sent stays, with a to-do", async () => {
    const id = await event();
    await reconcileBooking(OWNER, id);
    // Settings → Spaces rename doesn't change events' text.
    await (await db()).update(eventSpaces).set({ name: "Courtyard Garden" }).where(eq(eventSpaces.id, space["Courtyard"]));
    await setEvent(id, { guestCount: 13 });
    await reconcileBooking(OWNER, id);
    expect((await linksOf(id))[0].state).toBe("live");
    expect(fake.writes().filter(w => w.path.endsWith("/cancel"))).toEqual([]);
    expect(live()).toHaveLength(1);
    expect(await alerts(NBI_ALERT_KINDS.needsMapping)).toHaveLength(1);
    // Named back: the held change goes out and the to-do is marked read.
    await (await db()).update(eventSpaces).set({ name: "Courtyard" }).where(eq(eventSpaces.id, space["Courtyard"]));
    await reconcileBooking(OWNER, id);
    expect(live()[0].partySize).toBe(13);
    expect((await alerts(NBI_ALERT_KINDS.needsMapping)).map(a => !!a.readAt)).toEqual([true]);
  });

  for (const how of ["renamed", "deleted", "unlinked"] as const) {
    it(`one space of a two-area event ${how} in Settings: neither booking is changed until it is put right`, async () => {
      const x = await db();
      const [snug] = await x.insert(eventSpaces).values({ ownerId: OWNER, name: "Snug", maxCapacity: 16 }).returning();
      await x.insert(nbiAreaMappings).values({ ownerId: OWNER, spaceId: snug.id, spaceName: "Snug", connectionKey: KEY, sectionId: "section_courtyard", sectionName: "Courtyard", includeDiaryOnlyTables: true });
      const id = await event({ spaceName: "Snug, Restaurant", guestCount: 20 });
      await reconcileBooking(OWNER, id);
      const parties = () => live().map(r => [r.requestedSectionId, r.partySize]).sort();
      expect(parties()).toEqual([["section_courtyard", 8], ["section_main", 12]]);
      if (how === "renamed") await x.update(eventSpaces).set({ name: "Snug Bar" }).where(eq(eventSpaces.id, snug.id));
      if (how === "deleted") await x.delete(eventSpaces).where(eq(eventSpaces.id, snug.id));
      if (how === "unlinked") await x.delete(nbiAreaMappings).where(eq(nbiAreaMappings.spaceId, snug.id));
      const before = fake.writes().length;
      const preview = await reconcileBooking(OWNER, id, { forcePreview: true });
      expect(preview.lines.filter(l => l.outcome === "would")).toEqual([]);
      expect(preview.lines.map(l => l.summary).join("\n")).toMatch(/leaves its Now Book It bookings as they are/);
      await setEvent(id, { guestCount: 22 });
      await reconcileBooking(OWNER, id);
      expect(fake.writes().length).toBe(before);
      expect(parties()).toEqual([["section_courtyard", 8], ["section_main", 12]]);
      const [todo] = await alerts(NBI_ALERT_KINDS.needsMapping);
      expect(todo.body).toMatch(/hasn't cancelled or changed anything/);
      await x.delete(eventSpaces).where(eq(eventSpaces.id, snug.id));
    });
  }

  it("a held event with a keep-clear area says it is held once in the sync log, not on every daily sweep", async () => {
    await (await db()).update(nbiAreaMappings).set({ keepClear: true }).where(eq(nbiAreaMappings.spaceId, space["Courtyard"]));
    const id = await event({ spaceName: "Courtyard, Restaurant", guestCount: 20 });
    await reconcileBooking(OWNER, id);
    expect(live()).toHaveLength(2);
    const log = async () => (await (await db()).select().from(nbiSyncLog).where(eq(nbiSyncLog.bookingId, id))).map(l => `${l.action}: ${l.summary}`);
    const checks = (await log()).filter(l => l.startsWith("check: ")).length;
    await (await db()).update(eventSpaces).set({ name: "Restaurant Room" }).where(eq(eventSpaces.id, space["Restaurant"]));
    try {
      for (let i = 0; i < 3; i++) await nbiDailySweep({ ownerId: OWNER });
      // The keep-clear check is logged after it each time.
      expect((await log()).filter(l => l.startsWith("check: "))).toHaveLength(checks + 3);
      expect((await log()).filter(l => /leaves its Now Book It bookings as they are/.test(l))).toHaveLength(1);
      // A change is said again.
      await setEvent(id, { guestCount: 22 });
      await reconcileBooking(OWNER, id);
      expect((await log()).filter(l => /leaves its Now Book It bookings as they are/.test(l))).toHaveLength(2);
    } finally {
      await (await db()).update(eventSpaces).set({ name: "Restaurant" }).where(eq(eventSpaces.id, space["Restaurant"]));
    }
  });

  it("a space that was never linked to an area doesn't hold back changes to the area that was sent", async () => {
    const id = await event({ spaceName: "Courtyard, Garden", guestCount: 10 });
    await reconcileBooking(OWNER, id);
    expect(live().map(r => r.partySize)).toEqual([10]);
    await setEvent(id, { eventDate: at(DAY, "18:30"), eventEndDate: at(DAY, "21:30") });
    await reconcileBooking(OWNER, id);
    expect(live().map(r => r.bookingDateTime)).toEqual([`${DAY}T18:30:00`]);
  });

  describe("a space never linked to an area, or typed but not in Settings, doesn't stop a move for good", () => {
    for (const [what, other] of [["never linked to an area", "Garden"], ["not in Settings at all", "Kitchen Bar"]] as const) {
      it(`a move to another area and day goes through when the other space is ${what}`, async () => {
        const id = await event({ spaceName: `Courtyard, ${other}`, guestCount: 10 });
        await reconcileBooking(OWNER, id);
        const [first] = live();
        expect([first.requestedSectionId, first.partySize, first.bookingDateTime]).toEqual(["section_courtyard", 10, `${DAY}T18:00:00`]);
        await setEvent(id, { spaceName: `Restaurant, ${other}`, eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
        await reconcileBooking(OWNER, id);
        expect(live().map(r => [r.requestedSectionId, r.partySize, r.bookingDateTime])).toEqual([["section_main", 10, `${DAY2}T18:00:00`]]);
        expect(posts()).toHaveLength(1); // moved, not cancelled and added again
        const [todo] = await alerts(NBI_ALERT_KINDS.needsMapping);
        expect(todo.body).toMatch(/keeps the event's other areas up to date/);
      });
    }

    it("a booking sent before its spaces were recorded is never taken as left: held, and the to-do says what", async () => {
      const id = await event({ spaceName: "Courtyard, Garden", guestCount: 10 });
      await reconcileBooking(OWNER, id);
      await (await db()).update(nbiLinks).set({ spaceIds: [], spaceNames: [] }).where(eq(nbiLinks.bookingId, id));
      const before = fake.writes().length;
      await setEvent(id, { spaceName: "Restaurant, Garden", eventDate: at(DAY2, "18:00"), eventEndDate: at(DAY2, "21:00") });
      await reconcileBooking(OWNER, id);
      expect(fake.writes().length).toBe(before);
      const [todo] = await alerts(NBI_ALERT_KINDS.needsMapping);
      expect(todo.body).toContain(`Held back until then: Main Dining on ${dayLabel(DAY2)} at 6:00 pm for 10 guests isn't added; Courtyard on ${dayLabel(DAY)} isn't moved or cancelled.`);
      expect(todo.body).toMatch(/hasn't cancelled or changed anything/);
    });
  });

  it("an area no longer used is cancelled only when every space was worked out", async () => {
    const id = await event({ spaceName: "Courtyard, Restaurant", guestCount: 20 });
    await reconcileBooking(OWNER, id);
    expect(live()).toHaveLength(2);
    await setEvent(id, { spaceName: "Courtyard" });
    await reconcileBooking(OWNER, id);
    expect(live().map(r => r.requestedSectionId)).toEqual(["section_courtyard"]);
  });

  it("a change Now Book It refuses keeps its alert until the change goes through", async () => {
    const id = await event({ guestCount: 10 });
    await reconcileBooking(OWNER, id);
    await setEvent(id, { guestCount: 40 }); // over the venue's largest party
    const r = await reconcileBooking(OWNER, id);
    expect(r.lines.map(l => l.summary).join("\n")).toMatch(/not changed \(guests 10 → 40/);
    const unread = async () => (await alerts(NBI_ALERT_KINDS.conflict)).map(a => !a.readAt);
    expect(await unread()).toEqual([true]);
    // Run again, and check with Now Book It: still unread.
    await reconcileBooking(OWNER, id);
    await reconcileBooking(OWNER, id, { forcePreview: true, checkAreas: true, checkDrift: true, recordChecks: true, explicitSend: true });
    expect(await unread()).toEqual([true]);
    expect(live()[0].partySize).toBe(10);
    // A change that fits goes through, and the alert is marked read.
    await setEvent(id, { guestCount: 14 });
    await reconcileBooking(OWNER, id);
    expect(live()[0].partySize).toBe(14);
    expect(await unread()).toEqual([false]);
  });

  it("a move to a day further ahead than Now Book It takes keeps its alert until the booking is sent there", async () => {
    await connect("live", { horizonDays: 30, horizonCheckedAt: new Date() });
    const id = await event();
    await reconcileBooking(OWNER, id);
    const far = nzDay(45);
    await setEvent(id, { eventDate: at(far, "18:00"), eventEndDate: at(far, "21:00") });
    await reconcileBooking(OWNER, id);
    expect((await linksOf(id)).map(l => [l.state, !!l.sendFrom])).toEqual([["cancelled", false], ["pending", true]]);
    const unread = async () => (await alerts(NBI_ALERT_KINDS.moveFailed)).map(a => !a.readAt);
    expect(await unread()).toEqual([true]);
    await reconcileBooking(OWNER, id, { checkDrift: true, checkAreas: true });
    expect(await unread()).toEqual([true]);
  });

  it("Now Book It refusing an event (no table) raises one alert and isn't retried until the event changes", async () => {
    const id = await event({ guestCount: 40, spaceName: "Courtyard" }); // over the venue's largest party
    const r = await reconcileBooking(OWNER, id);
    expect(r.outcome).toBe("done");
    const [failed] = await linksOf(id);
    expect(failed.state).toBe("failed");
    expect(await alerts(NBI_ALERT_KINDS.conflict)).toHaveLength(1);
    const before = fake.requests.length;
    await reconcileBooking(OWNER, id);
    expect(fake.requests.length).toBe(before);
    expect(await alerts(NBI_ALERT_KINDS.conflict)).toHaveLength(1);
    // Fewer guests: tried again, and it fits; "couldn't add" is marked read.
    await setEvent(id, { guestCount: 12 });
    await reconcileBooking(OWNER, id);
    expect(live()).toHaveLength(1);
    expect((await alerts(NBI_ALERT_KINDS.conflict)).map(a => !!a.readAt)).toEqual([true]);
  });

  it("an event further ahead than Now Book It takes bookings waits, and says from when", async () => {
    const far = nzDay(120);
    const id = await event({ eventDate: at(far, "18:00"), eventEndDate: at(far, "21:00") });
    const r = await reconcileBooking(OWNER, id);
    expect(r.outcome).toBe("done");
    expect(posts()).toEqual([]);
    const [link] = await linksOf(id);
    expect(link.state).toBe("pending");
    // The fake venue takes bookings 90 days ahead.
    const d90 = new Date(`${far}T00:00:00Z`); d90.setUTCDate(d90.getUTCDate() - 90);
    expect(link.sendFrom).toBe(d90.toISOString().slice(0, 10));
    expect(r.lines.map(l => l.summary).join(" ")).toMatch(/VenueFlow will send it from/);
    const [conn] = await (await db()).select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER));
    expect(conn.horizonDays).toBe(90);
    expect(await alerts(NBI_ALERT_KINDS.conflict)).toEqual([]);
  });

  it("a closed fortnight isn't taken for the end of how far ahead Now Book It takes bookings", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const plus = (n: number) => { const x = new Date(`${today}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    const [closedFrom, closedTo] = [plus(29), plus(42)];
    // The venue is closed for a fortnight (no times offered at all).
    __setNbiTransportForTests(async (input: any, init: any) => {
      const u = new URL(String(input));
      const start = (u.searchParams.get("startDate") ?? "").slice(0, 10);
      if (u.pathname.endsWith("/availability") && !u.searchParams.get("sectionId") && start >= closedFrom && start <= closedTo) {
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }
      return fake.fetch(input, init);
    });
    // A 4 pm function 60 days ahead (nothing offered near it) makes VenueFlow learn the limit.
    const a = await event({ eventDate: at(nzDay(60), "16:00"), eventEndDate: at(nzDay(60), "19:00") });
    await reconcileBooking(OWNER, a);
    const [conn] = await (await db()).select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER));
    expect(conn.horizonDays).toBe(90);
    // An ordinary dinner 50 days ahead goes straight in.
    const b = await event({ firstName: "Hemi", eventDate: at(nzDay(50), "18:00"), eventEndDate: at(nzDay(50), "21:00") });
    await reconcileBooking(OWNER, b);
    expect((await linksOf(b))[0]).toMatchObject({ state: "live", sendFrom: null });
  });

  it("a limit learned a day ago or more never holds back an event Now Book It would take", async () => {
    // Stored wrongly (28 days) two days ago.
    await connect("live", { horizonDays: 28, horizonCheckedAt: new Date(Date.now() - 2 * 86_400_000) });
    const id = await event({ eventDate: at(nzDay(50), "18:00"), eventEndDate: at(nzDay(50), "21:00") });
    expect((await reconcileBooking(OWNER, id)).lines.map(l => l.summary).join(" ")).toMatch(/added 12 guests/);
    expect(live()).toHaveLength(1);
    // A limit older than a week isn't used to plan at all.
    await connect("live", { horizonDays: 28, horizonCheckedAt: new Date(Date.now() - 8 * 86_400_000) });
    const s = await reconcileBooking(OWNER, await event({ firstName: "Hemi", eventDate: at(nzDay(57), "18:00"), eventEndDate: at(nzDay(57), "21:00") }));
    expect(s.plan?.reservations[0].sendFrom).toBeNull();
    expect(live()).toHaveLength(2);
  });

  it("the daily sweep sends a waiting event once Now Book It takes it, however far ahead the event is", async () => {
    const far = nzDay(120);
    const id = await event({ eventDate: at(far, "18:00"), eventEndDate: at(far, "21:00") });
    await reconcileBooking(OWNER, id);
    const [waiting] = await linksOf(id);
    expect(waiting.state).toBe("pending");
    // Not due yet: the sweep leaves it.
    await nbiDailySweep({ ownerId: OWNER });
    expect(posts()).toEqual([]);
    // The day it can be sent (both clocks moved on to it, at 10 am).
    const day = at(waiting.sendFrom!, "10:00");
    fake = createFakeNbi({ now: () => day });
    __setNbiTransportForTests(fake.fetch);
    await nbiDailySweep({ ownerId: OWNER, now: day });
    expect(live()).toHaveLength(1);
    expect(live()[0].bookingDateTime).toBe(`${far}T18:00:00`);
    expect((await linksOf(id))[0]).toMatchObject({ state: "live", sendFrom: null });
  });

  it("keep clear: an area guests can still book online raises an alert with what to do", async () => {
    await (await db()).update(nbiAreaMappings).set({ keepClear: true, setupMinutes: 30, packdownMinutes: 30 }).where(eq(nbiAreaMappings.ownerId, OWNER));
    const id = await event();
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    expect(link.areaOpen).toBe(true);
    const [a] = await alerts(NBI_ALERT_KINDS.areaOpen);
    expect(a.title).toBe(`Courtyard can still be booked online 5:30–9:30 pm on ${new Date(`${DAY}T00:00:00Z`).toLocaleDateString("en-NZ", { weekday: "short", timeZone: "UTC" })} ${Number(DAY.slice(8))} ${new Date(`${DAY}T00:00:00Z`).toLocaleDateString("en-NZ", { month: "short", timeZone: "UTC" })} (Mere's function). Block it out in Now Book It.`);
    expect(a.body).toMatch(/What to do: in Now Book It, block out Courtyard/);
    expect(a.dedupeKey!.length).toBeLessThanOrEqual(160);
    // The availability check asked for a party of 2 with the normal table rules.
    const check = fake.requests.filter(r => r.path.endsWith("/availability") && r.query.partySize === "2").at(-1)!;
    expect(check.query).toMatchObject({ sectionId: "section_courtyard" });
    expect(check.query.includeDiaryOnlyTables).toBeUndefined();
  });

  it("keep clear: the alert follows the event's times, clears when the area is closed, and comes back if it opens again", async () => {
    await (await db()).update(nbiAreaMappings).set({ keepClear: true, setupMinutes: 30, packdownMinutes: 30 }).where(eq(nbiAreaMappings.ownerId, OWNER));
    const id = await event();
    await reconcileBooking(OWNER, id);
    expect((await alerts(NBI_ALERT_KINDS.areaOpen))[0].title).toMatch(/5:30–9:30 pm/);
    // The function moves to 7 pm: the same alert, with the new window.
    await setEvent(id, { eventDate: at(DAY, "19:00"), eventEndDate: at(DAY, "22:00") });
    await reconcileBooking(OWNER, id);
    const moved = await alerts(NBI_ALERT_KINDS.areaOpen);
    expect(moved).toHaveLength(1);
    expect(moved[0].title).toMatch(/6:30–10:30 pm/);
    expect(moved[0].readAt).toBeNull();
    // Blocked out in Now Book It: marked closed, and the alert read.
    let closed = true;
    __setNbiTransportForTests(async (input: any, init: any) => {
      const u = new URL(String(input));
      if (closed && u.pathname.endsWith("/availability") && u.searchParams.get("partySize") === "2" && u.searchParams.get("sectionId") === "section_courtyard") {
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }
      return fake.fetch(input, init);
    });
    await reconcileBooking(OWNER, id, { checkAreas: true });
    expect((await linksOf(id))[0].areaOpen).toBe(false);
    expect((await alerts(NBI_ALERT_KINDS.areaOpen))[0].readAt).not.toBeNull();
    // Opened again: the same alert is unread again.
    closed = false;
    await reconcileBooking(OWNER, id, { checkAreas: true });
    expect((await linksOf(id))[0].areaOpen).toBe(true);
    const back = await alerts(NBI_ALERT_KINDS.areaOpen);
    expect(back).toHaveLength(1);
    expect(back[0].readAt).toBeNull();
    // Still open at the next check: left as the owner left it.
    await (await db()).update(venueNotifications).set({ readAt: new Date() }).where(eq(venueNotifications.id, back[0].id));
    await reconcileBooking(OWNER, id, { checkAreas: true });
    expect((await alerts(NBI_ALERT_KINDS.areaOpen))[0].readAt).not.toBeNull();
  });

  it("how far ahead: a venue taking bookings a year ahead isn't cut short at about 8 months", async () => {
    const v = demoVenue(new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()));
    v.horizonDays = 365;
    fake = createFakeNbi({ venues: [v] });
    __setNbiTransportForTests(fake.fetch);
    // A 4 pm function 300 days ahead (nothing offered near it) makes VenueFlow learn the limit.
    const far = nzDay(300);
    const id = await event({ eventDate: at(far, "16:00"), eventEndDate: at(far, "19:00") });
    await reconcileBooking(OWNER, id);
    const [conn] = await (await db()).select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER));
    expect(conn.horizonDays).toBe(365);
    // Within how far ahead it takes bookings, so it isn't put off to a later day.
    expect((await linksOf(id)).some(l => l.sendFrom)).toBe(false);
  });

  it("keep clear: a new end time is checked at the next queue pass, even when the booking stays as it is", async () => {
    await (await db()).update(nbiAreaMappings).set({ keepClear: true }).where(eq(nbiAreaMappings.ownerId, OWNER));
    const id = await event();
    await reconcileBooking(OWNER, id);
    expect((await linksOf(id))[0].areaOpen).toBe(true);
    // Blocked out in Now Book It meanwhile; then the function is made to run later.
    __setNbiTransportForTests(async (input: any, init: any) => {
      const u = new URL(String(input));
      if (u.pathname.endsWith("/availability") && u.searchParams.get("partySize") === "2" && u.searchParams.get("sectionId") === "section_courtyard") {
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }
      return fake.fetch(input, init);
    });
    await setEvent(id, { eventEndDate: at(DAY, "23:00") });
    await processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 5000) });
    expect((await linksOf(id))[0].areaOpen).toBe(false);
  });

  it("an event Now Book It refused is looked at again when an area choice changes", async () => {
    fake.failNext({ status: 409, method: "POST", body: { detail: "This service needs a set menu" } });
    const id = await event();
    await reconcileBooking(OWNER, id);
    const links = await linksOf(id);
    expect(links.map(l => l.state)).toEqual(["failed"]);
    const key = links[0].connectionKey;
    expect(await bookingIdsWithActiveLinks(OWNER, key)).not.toContain(id);
    expect(await bookingIdsForAreaChange(OWNER, key)).toContain(id);
  });

  it("keep clear: an area nobody can book online during the event is marked clear, no alert", async () => {
    // A courtyard with one big table, and long dinner bookings.
    const v = demoVenue(new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()));
    v.sections = v.sections.map(s => s.id === "section_courtyard" ? { ...s, tables: [{ id: "table_cx", capacity: 16 }] } : s);
    v.services = v.services.map(s => s.id === "service_dinner" ? { ...s, durationMinutes: 300 } : s);
    fake = createFakeNbi({ venues: [v] });
    __setNbiTransportForTests(fake.fetch);
    await (await db()).update(nbiAreaMappings).set({ keepClear: true }).where(eq(nbiAreaMappings.ownerId, OWNER));
    const id = await event({ eventEndDate: at(DAY, "20:00") });
    await reconcileBooking(OWNER, id);
    const [link] = await linksOf(id);
    expect(link.areaOpen).toBe(false);
    expect(await alerts(NBI_ALERT_KINDS.areaOpen)).toEqual([]);
  });

  it("the queue: a change made while an event is being worked on isn't lost", async () => {
    await connect("preview");
    const id = await event();
    // A second ahead: the database stamps the row to the microsecond, and a
    // Date taken straight after the insert can still be in that millisecond.
    const [claimed] = await claimDue(10, new Date(Date.now() + 1000), OWNER);
    expect(claimed.bookingId).toBe(id);
    await setEvent(id, { guestCount: 13 }); // arrives mid-run
    // Due again, but a second worker doesn't take it while it is being worked on.
    expect(await claimDue(10, new Date(Date.now() + 1000), OWNER)).toEqual([]);
    expect(await finishClaim(claimed)).toBe(false);
    const rows = await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    expect(rows).toHaveLength(1);
    expect(rows[0].version).toBe(claimed.version + 1);
    expect(rows[0].nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    // Worked again, then gone.
    const out = await processNbiQueue({ ownerId: OWNER });
    expect(out.done).toBe(1);
    expect(await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER))).toEqual([]);
  });

  it("the trigger queues every change while the connection isn't Off, and nothing when it is", async () => {
    const x = await db();
    const queued = async () => (await x.select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER))).map(q => q.bookingId);
    const id = await event();
    expect(await queued()).toEqual([id]);
    await x.delete(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    // A column that doesn't matter: not queued.
    await setEvent(id, { notes: "Bring the cake stand" });
    expect(await queued()).toEqual([]);
    await setEvent(id, { eventDate: at(DAY, "18:30") });
    expect(await queued()).toEqual([id]);
    await x.delete(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    await x.delete(bookings).where(eq(bookings.id, id));
    expect(await queued()).toEqual([id]);
    await x.delete(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    await connect("live", { mode: "off" });
    await event();
    expect(await queued()).toEqual([]);
  });

  it("a new phone number for the client, or a new end time on the run sheet, reaches Now Book It", async () => {
    const x = await db();
    const queued = async () => (await x.select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER))).map(q => q.bookingId);
    const pass = () => processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 1000) });
    const [lead] = await x.insert(leads).values({ ownerId: OWNER, firstName: "Mere", email: "mere@example.test", phone: "021 000 0001" }).returning();
    const [contact] = await x.insert(contacts).values({ ownerId: OWNER, firstName: "Mere", email: "mere@example.test" }).returning();
    const id = await event({ leadId: lead.id, contactId: contact.id, eventEndDate: null });
    await pass();
    expect(live()[0].diner).toMatchObject({ phone: "+64210000001" });
    // The enquiry's number (the contact has none).
    await x.update(leads).set({ phone: "021 000 0002" }).where(eq(leads.id, lead.id));
    expect(await queued()).toEqual([id]);
    await pass();
    expect(live()[0].diner).toMatchObject({ phone: "+64210000002" });
    // The contact's number, which comes first.
    await x.update(contacts).set({ phone: "021 000 0003" }).where(eq(contacts.id, contact.id));
    expect(await queued()).toEqual([id]);
    await pass();
    expect(live()[0].diner).toMatchObject({ phone: "+64210000003" });
    // Something else on the contact: not queued.
    await x.update(contacts).set({ company: "Testco" }).where(eq(contacts.id, contact.id));
    expect(await queued()).toEqual([]);
    // The run sheet's end time.
    const notes = () => live()[0].notes ?? "";
    expect(notes()).toMatch(/ · 6–10 pm · /);
    const [rs] = await x.insert(runsheets).values({ ownerId: OWNER, bookingId: id, title: "Run sheet", eventEndTime: "22:30" }).returning();
    expect(await queued()).toEqual([id]);
    await pass();
    expect(notes()).toMatch(/ · 6–10:30 pm · /);
    await x.update(runsheets).set({ title: "Run sheet v2" }).where(eq(runsheets.id, rs.id));
    expect(await queued()).toEqual([]);
    await x.update(runsheets).set({ eventEndTime: "23:00" }).where(eq(runsheets.id, rs.id));
    expect(await queued()).toEqual([id]);
    await pass();
    expect(notes()).toMatch(/ · 6–11 pm · /);
    await x.delete(runsheets).where(eq(runsheets.id, rs.id));
    expect(await queued()).toEqual([id]);
    await pass();
    expect(notes()).toMatch(/ · 6–10 pm · /);
  });

  it("alert keys stay within 160 characters, even for long Now Book It ids", async () => {
    const longId = `section_${"x".repeat(142)}`;
    const key = nbiDedupeKey(NBI_ALERT_KINDS.areaOpen, 123456789, longId, "2027-03-12");
    expect(key.length).toBeLessThanOrEqual(160);
    const r = await raiseNbiAlert(OWNER, { kind: NBI_ALERT_KINDS.conflict, title: "t", body: "b", dedupe: [1, longId, "x".repeat(400)] });
    expect(r.created).toBe(true);
    expect((await alerts(NBI_ALERT_KINDS.conflict))[0].dedupeKey).toBe(r.dedupeKey);
    // Same parts: the same alert, not a second one.
    expect((await raiseNbiAlert(OWNER, { kind: NBI_ALERT_KINDS.conflict, title: "t", body: "b", dedupe: [1, longId, "x".repeat(400)] })).created).toBe(false);
  });
});
