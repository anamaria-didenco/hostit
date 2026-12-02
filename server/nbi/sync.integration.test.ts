import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { getDb } from "../db";
import {
  bookings, eventSpaces, leadActivity, leads, nbiAreaMappings, nbiConnections, nbiLinks, nbiQueue, nbiSyncLog, proposals, venueNotifications, venueSettings,
} from "../../drizzle/schema";
import { zonedWallTimeToDate } from "@shared/eventDate";
import { NBI_IMPORT_EVENT_TYPE } from "@shared/conversion";
import { __setNbiLimiterForTests, __setNbiTransportForTests, saveConnection, sealApiKey } from "./connection";
import { catalogStatuses, catalogTags } from "./catalog";
import { createFakeNbi, demoStatuses, demoTags, DEMO_KEY, DEMO_VENUE_ID, type FakeNbi } from "./testing/fakeNbi";
import { LIVE_NEEDS_AREAS, LIVE_NEEDS_CONFIRM, NBI_OWNER_ONLY, NOT_LIVE, WRITES_PAUSED_LATER } from "./router";
import { processNbiQueue } from "./jobs";
import { dayLabel } from "./plan";

/**
 * The Now Book It event panel and Settings procedures, and the places the
 * rest of VenueFlow meets the connection: confirming events, the event
 * drawer's "Send to Now Book It" button, and bulk status changes. The older
 * booking-widget connection is gone: nothing goes to its host
 * (api.nowbookit.com), even with its old settings still stored. Real
 * database, in-process fake Now Book It, invented data; skipped without
 * DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 991000 + Math.floor(Math.random() * 8999);
const TZ = "Pacific/Auckland";

const user = (id: number) => ({
  id, openId: `nbi-sync-${id}`, email: "owner@example.test", name: "Owner", loginMethod: "local", role: "admin",
  createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
}) as any;
function ctx(over: Partial<TrpcContext> = {}): TrpcContext {
  return {
    user: user(OWNER), isTeamMember: false, isStaff: false, actorName: null,
    req: { protocol: "https", headers: {} } as unknown as TrpcContext["req"],
    res: { clearCookie: () => {} } as unknown as TrpcContext["res"],
    ...over,
  };
}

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

/** Every global fetch while `run` runs, answered with a 503 so nothing
 *  leaves the machine. The new connection uses its own transport (the
 *  fake), so anything here came from somewhere else. */
async function fetchesDuring(run: () => Promise<void>): Promise<string[]> {
  const seen: string[] = [];
  vi.stubGlobal("fetch", async (u: unknown) => { seen.push(String(u instanceof Request ? u.url : u)); return new Response("{}", { status: 503 }); });
  try {
    await run();
  } finally {
    vi.unstubAllGlobals();
  }
  return seen;
}
const OLD_WIDGET_SETTINGS = { nbiSyncEnabled: 1, nbiAccountId: "acct_test_1", nbiVenueId: "9999", nbiServiceId: "Dinner" };

d("Now Book It: event panel, Settings and the rest of VenueFlow (DB + fake)", () => {
  const owner = appRouter.createCaller(ctx());
  const team = appRouter.createCaller(ctx({ isTeamMember: true, teamRole: "manager", teamMemberId: 1, actorName: "Manager" }));
  const staff = appRouter.createCaller(ctx({ isStaff: true, actorName: "Staff" }));
  let fake: FakeNbi;
  const space: Record<string, number> = {};
  const DAY = nzDay(10);
  const db = async () => (await getDb())!;
  const live = () => fake.reservations().filter(r => r.status !== "X");

  async function connect(mode: "off" | "preview" | "live", over: Partial<typeof nbiConnections.$inferInsert> = {}) {
    await saveConnection(OWNER, {
      mode, env: "uat", venueId: DEMO_VENUE_ID, apiKeyEnc: sealApiKey(OWNER, DEMO_KEY), apiKeyLast4: DEMO_KEY.slice(-4), apiKeySetAt: new Date(),
      status: "ok", statusMessage: "ok", confirmedStatusId: "status_confirmed", functionTagId: null,
      catalog: { sections: [], services: [], statuses: catalogStatuses(demoStatuses()), tags: catalogTags(demoTags()) },
      ...over,
    });
  }
  const linksOf = async (bookingId: number) => (await db()).select().from(nbiLinks).where(and(eq(nbiLinks.ownerId, OWNER), eq(nbiLinks.bookingId, bookingId))).orderBy(nbiLinks.id);
  // The trigger stamps microseconds; a second's grace makes the row due.
  const drain = () => processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 1000) });
  const queued = async () => (await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER))).map(r => r.bookingId);
  const alertsOf = async (kind?: string) => (await (await db()).select().from(venueNotifications).where(eq(venueNotifications.ownerId, OWNER))).filter(a => !kind || a.kind === kind);
  async function event(over: Partial<typeof bookings.$inferInsert> = {}): Promise<number> {
    const [b] = await (await db()).insert(bookings).values({
      ownerId: OWNER, firstName: "Ana", lastName: "Testwhetu", email: "ana@example.test", eventType: "Birthday dinner",
      eventDate: at(DAY, "18:00"), eventEndDate: at(DAY, "21:00"), guestCount: 10, spaceName: "Courtyard", status: "confirmed", ...over,
    }).returning({ id: bookings.id });
    return b.id;
  }

  beforeAll(async () => {
    vi.stubEnv("NBI_PLATFORM_BASE_URL", "http://127.0.0.1:5491");
    __setNbiLimiterForTests(null);
    const x = await db();
    await x.insert(venueSettings).values({
      ownerId: OWNER, name: "NBI Panel Test Venue", slug: `nbi-panel-${OWNER}`, timezone: TZ,
    });
    for (const [name, cap] of [["Courtyard", 16], ["Restaurant", 26]] as const) {
      const [row] = await x.insert(eventSpaces).values({ ownerId: OWNER, name, maxCapacity: cap }).returning();
      space[name] = row.id;
    }
  });

  beforeEach(async () => {
    fake = createFakeNbi();
    __setNbiTransportForTests(fake.fetch);
    const x = await db();
    const leadIds = (await x.select({ id: leads.id }).from(leads).where(eq(leads.ownerId, OWNER))).map(r => r.id);
    for (const id of leadIds) await x.delete(leadActivity).where(eq(leadActivity.leadId, id));
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, nbiAreaMappings, nbiConnections, proposals, bookings, leads] as const) {
      await x.delete(t).where(eq((t as any).ownerId, OWNER));
    }
    await connect("live");
    await x.insert(nbiAreaMappings).values({ ownerId: OWNER, spaceId: space["Courtyard"], spaceName: "Courtyard", connectionKey: "uat:1001", sectionId: "section_courtyard", sectionName: "Courtyard" });
  });

  afterAll(async () => {
    __setNbiTransportForTests(null);
    __setNbiLimiterForTests(undefined);
    vi.unstubAllEnvs();
    const x = await db();
    const leadIds = (await x.select({ id: leads.id }).from(leads).where(eq(leads.ownerId, OWNER))).map(r => r.id);
    for (const id of leadIds) await x.delete(leadActivity).where(eq(leadActivity.leadId, id));
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, nbiAreaMappings, nbiConnections, proposals, bookings, leads, eventSpaces, venueSettings] as const) {
      await x.delete(t).where(eq((t as any).ownerId, OWNER));
    }
  });

  it("every new procedure is owner only", async () => {
    const id = await event();
    const calls = (c: typeof owner) => [
      c.nbi.syncLog(), c.nbi.existingEvents(), c.nbi.checkEvents({ bookingIds: [id] }), c.nbi.sendExisting({ bookingIds: [id] }),
      c.nbi.eventStatus({ bookingId: id }), c.nbi.checkEvent({ bookingId: id }), c.nbi.sendNow({ bookingId: id }),
      c.nbi.sendAgain({ bookingId: id, linkId: 1 }), c.nbi.setMode({ mode: "live", confirmLive: true }),
    ];
    for (const p of calls(team)) await expect(p).rejects.toMatchObject({ code: "FORBIDDEN", message: NBI_OWNER_ONLY });
    for (const p of calls(staff)) await expect(p).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fake.requests).toEqual([]);
  });

  it("Send for real needs a working connection, the owner's confirmation and an area", async () => {
    await connect("preview");
    await expect(owner.nbi.setMode({ mode: "live" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: LIVE_NEEDS_CONFIRM });
    await (await db()).delete(nbiAreaMappings).where(eq(nbiAreaMappings.ownerId, OWNER));
    await expect(owner.nbi.setMode({ mode: "live", confirmLive: true })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: LIVE_NEEDS_AREAS });
    await (await db()).insert(nbiAreaMappings).values({ ownerId: OWNER, spaceId: space["Courtyard"], spaceName: "Courtyard", connectionKey: "uat:1001", sectionId: "section_courtyard", sectionName: "Courtyard" });
    const v = await owner.nbi.setMode({ mode: "live", confirmLive: true });
    expect(v.mode).toBe("live");
    const [row] = await (await db()).select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER));
    expect(row.liveSince).toBeInstanceOf(Date);
    // Off clears the queue: nothing is sent later.
    await event();
    expect((await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER))).length).toBe(1);
    await owner.nbi.setMode({ mode: "off" });
    expect(await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER))).toEqual([]);
    // "Send existing events" says so in the card's own words.
    expect(await owner.nbi.existingEvents()).toMatchObject({ ready: false, mode: "off", message: "The Now Book It connection is off.", events: [] });
    expect(fake.requests).toEqual([]);
  });

  for (const away of ["preview", "off"] as const) {
    it(`back to Send for real after ${away === "off" ? "Off" : "Preview only"}: a cancel made meanwhile reaches Now Book It at once`, async () => {
      const id = await event();
      await drain();
      expect(live()).toHaveLength(1);
      await owner.nbi.setMode({ mode: away });
      await (await db()).update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, id));
      await drain();
      expect(live()).toHaveLength(1);
      expect(await queued()).toEqual([]);
      await owner.nbi.setMode({ mode: "live", confirmLive: true });
      expect(await queued()).toEqual([id]);
      await drain();
      expect(live()).toEqual([]);
      expect((await linksOf(id))[0].state).toBe("cancelled");
    });
  }

  it("the event panel in Preview only shows the plan; checking asks Now Book It but writes nothing", async () => {
    await connect("preview");
    const id = await event();
    const s = await owner.nbi.eventStatus({ bookingId: id });
    expect(s).toMatchObject({ mode: "preview", ready: true, links: [] });
    expect(s.plan).toMatchObject({ kind: "send", areas: [{ sectionName: "Courtyard", partySize: 10, time: "6:00 pm" }] });
    expect(fake.requests).toEqual([]);
    const c = await owner.nbi.checkEvent({ bookingId: id });
    expect(c.lines.map(l => l.summary).join(" ")).toMatch(/would add 10 guests at 6:00 pm/);
    expect(fake.writes()).toEqual([]);
    await expect(owner.nbi.sendNow({ bookingId: id })).resolves.toMatchObject({ ok: false, message: NOT_LIVE });
    expect(fake.writes()).toEqual([]);
  });

  it("Check with Now Book It only reads while sending for real, and what it finds raises its alert", async () => {
    const id = await event();
    await (await db()).delete(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    const c = await owner.nbi.checkEvent({ bookingId: id });
    expect(c.outcome).toBe("done");
    expect(c.lines.map(l => l.summary).join(" ")).toMatch(/would add 10 guests at 6:00 pm/);
    expect(fake.writes()).toEqual([]);
    expect(live()).toEqual([]);
    expect(await linksOf(id)).toEqual([]);
    // A live check logs what it found, never "would" lines as a Preview.
    const log = await owner.nbi.syncLog();
    expect(log.filter(r => r.bookingId === id)).toEqual([]);
    // Sent, then cancelled in Now Book It's diary: the check finds it and
    // raises the alert, and still writes nothing.
    await owner.nbi.sendNow({ bookingId: id });
    const [link] = await linksOf(id);
    await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${link.nbiReservationId}/cancel`, { method: "POST", headers: { authorization: `Bearer ${DEMO_KEY}` } });
    const writes = fake.writes().length;
    const c2 = await owner.nbi.checkEvent({ bookingId: id });
    expect(c2.lines.map(l => l.summary).join(" ")).toMatch(/cancelled \(or moved to another day\) in Now Book It/);
    expect(fake.writes().length).toBe(writes);
    expect((await linksOf(id))[0].state).toBe("nbi_cancelled");
    expect(await alertsOf("nbi_changed")).toHaveLength(1);
  });

  it("an event confirmed before Send for real is sent only when the owner chooses it", async () => {
    await connect("off");
    const before = await event({ confirmedAt: new Date(Date.now() - 3600_000) });
    await connect("live", { liveSince: new Date(Date.now() - 60_000) });
    // An ordinary edit queues it, but nothing goes to Now Book It.
    await (await db()).update(bookings).set({ guestCount: 11 }).where(eq(bookings.id, before));
    expect(await queued()).toEqual([before]);
    await drain();
    expect(fake.writes()).toEqual([]);
    expect(await linksOf(before)).toEqual([]);
    // The panel says why, and Send existing events offers it.
    const s = await owner.nbi.eventStatus({ bookingId: before });
    expect(s.plan).toMatchObject({ kind: "leave", reason: "before_live" });
    expect(s.plan!.message).toMatch(/Send now/);
    const list = await owner.nbi.existingEvents();
    expect(list.events.find(e => e.bookingId === before)).toMatchObject({ kind: "send", canSend: true });
    // Checking it (reads only) says what sending would do.
    const c = await owner.nbi.checkEvent({ bookingId: before });
    expect(c.lines.map(l => l.summary).join(" ")).toMatch(/would add 11 guests/);
    expect(fake.writes()).toEqual([]);
    // Chosen: sent once; later edits follow it as usual.
    const sent = await owner.nbi.sendExisting({ bookingIds: [before] });
    expect(sent.results.map(r => r.outcome)).toEqual(["done"]);
    expect(live()).toHaveLength(1);
    await (await db()).update(bookings).set({ guestCount: 12 }).where(eq(bookings.id, before));
    await drain();
    expect(live()).toHaveLength(1);
    expect(live()[0].partySize).toBe(12);
    // An event confirmed after Send for real goes by itself.
    const after = await event({ firstName: "Hine", eventDate: at(nzDay(17), "18:00"), eventEndDate: at(nzDay(17), "21:00") });
    await drain();
    expect(live()).toHaveLength(2);
    expect((await linksOf(after))[0].state).toBe("live");
  });

  it("Send now also sends an event confirmed before Send for real", async () => {
    await connect("live", { liveSince: new Date(Date.now() - 60_000) });
    const id = await event({ confirmedAt: new Date(Date.now() - 3600_000) });
    await drain();
    expect(live()).toEqual([]);
    const r = await owner.nbi.sendNow({ bookingId: id });
    expect(r.ok).toBe(true);
    expect(live()).toHaveLength(1);
  });

  it("Send now or Send existing events on an event confirmed before Send for real: a Now Book It hiccup is tried again, as promised", async () => {
    await connect("live", { liveSince: new Date(Date.now() - 60_000) });
    const a = await event({ confirmedAt: new Date(Date.now() - 3600_000) });
    const b = await event({ firstName: "Wiremu", eventDate: at(nzDay(17), "18:00"), eventEndDate: at(nzDay(17), "21:00"), confirmedAt: new Date(Date.now() - 3600_000) });
    fake.failNext({ status: 503, pathIncludes: "/availability", times: 2, body: { detail: "down" } });
    const r = await owner.nbi.sendNow({ bookingId: a });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/will try again in a few minutes/) });
    const s = await owner.nbi.sendExisting({ bookingIds: [b] });
    expect(s.results.map(x => x.outcome)).toEqual(["retry"]);
    expect((await queued()).sort()).toEqual([a, b].sort());
    await processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 2 * 60_000) });
    expect(live()).toHaveLength(2);
    expect(await queued()).toEqual([]);
  });

  it("Send now after a lost create answer queues the event for a minute later, not at once", async () => {
    const id = await event();
    __setNbiTransportForTests(async (url: any, init: any) => {
      if (init?.method === "POST" && /\/reservation$/.test(String(url))) throw new TypeError("fetch failed");
      return fake.fetch(url, init);
    });
    const r = await owner.nbi.sendNow({ bookingId: id });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/will try again in a few minutes/) });
    const [row] = await (await db()).select().from(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 55_000);
    // The nudge a couple of seconds later finds nothing due.
    expect(await processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 2000) })).toMatchObject({ done: 0, retried: 0 });
  });

  it("Send now while another server is working on the event asks the owner to try again, without promising a send", async () => {
    await connect("live", { liveSince: new Date(Date.now() - 60_000) });
    const id = await event({ confirmedAt: new Date(Date.now() - 3600_000) });
    const other = await (await db()).$client.connect();
    try {
      await other.query("SELECT pg_advisory_lock(hashtext('nbi-run'), $1::int)", [id]);
      const r = await owner.nbi.sendNow({ bookingId: id });
      expect(r).toEqual({ ok: false, message: "Another update of this event is running right now. Try again in a minute.", lines: [] });
    } finally {
      await other.query("SELECT pg_advisory_unlock(hashtext('nbi-run'), $1::int)", [id]);
      other.release();
    }
    expect((await owner.nbi.sendNow({ bookingId: id })).ok).toBe(true);
    expect(live()).toHaveLength(1);
  });

  it("while sending is stopped on the server, Send now and Send existing events say so, and the events go out once it's allowed", async () => {
    await connect("live", { liveSince: new Date(Date.now() - 60_000) });
    const a = await event({ confirmedAt: new Date(Date.now() - 3600_000) });
    const b = await event({ firstName: "Wiremu", eventDate: at(nzDay(17), "18:00"), eventEndDate: at(nzDay(17), "21:00"), confirmedAt: new Date(Date.now() - 3600_000) });
    vi.stubEnv("NBI_WRITES_DISABLED", "true");
    try {
      const r = await owner.nbi.sendNow({ bookingId: a });
      expect(r).toMatchObject({ ok: false, message: WRITES_PAUSED_LATER });
      const s = await owner.nbi.sendExisting({ bookingIds: [b] });
      expect(s.results).toEqual([{ bookingId: b, outcome: "paused", message: WRITES_PAUSED_LATER, lines: [] }]);
      expect(fake.writes()).toEqual([]);
      expect((await queued()).sort()).toEqual([a, b].sort());
      // The panel says it is waiting.
      const p = await owner.nbi.eventStatus({ bookingId: a });
      expect(p.links).toMatchObject([{ state: "pending" }]);
      await drain();
      expect(fake.writes()).toEqual([]);
      expect((await queued()).sort()).toEqual([a, b].sort());
    } finally {
      vi.stubEnv("NBI_WRITES_DISABLED", "false");
    }
    // Allowed again: the queue sends both, although they were confirmed
    // before "Send for real" (the owner chose them).
    await processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 20 * 60_000) });
    expect(live()).toHaveLength(2);
    expect(await queued()).toEqual([]);
  });

  it("Send now adds the event; the panel then shows it with Now Book It's reference", async () => {
    const id = await event();
    const r = await owner.nbi.sendNow({ bookingId: id });
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/added 10 guests/);
    const s = await owner.nbi.eventStatus({ bookingId: id });
    expect(s.links).toHaveLength(1);
    expect(s.links[0]).toMatchObject({ state: "live", sectionName: "Courtyard", partySize: 10, time: "6:00 pm", status: "C" });
    expect(s.links[0].bookingRef).toBe(live()[0].bookingRef);
    expect(s.log.length).toBeGreaterThan(0);
  });

  it("a change Now Book It refused (a payment) shows on the event panel until it goes through", async () => {
    const id = await event();
    await owner.nbi.sendNow({ bookingId: id });
    const [link] = await (await db()).select().from(nbiLinks).where(eq(nbiLinks.bookingId, id));
    fake.markPaid(link.nbiReservationId!);
    await (await db()).update(bookings).set({ guestCount: 12 }).where(eq(bookings.id, id));
    await drain();
    const s = await owner.nbi.eventStatus({ bookingId: id });
    expect(s.links[0]).toMatchObject({ state: "live", refused: true, lastError: expect.stringMatching(/won't change a booking with a payment on it/) });
    // Back to what Now Book It has: nothing is refused any more.
    await (await db()).update(bookings).set({ guestCount: 10 }).where(eq(bookings.id, id));
    expect((await owner.nbi.eventStatus({ bookingId: id })).links[0].refused).toBe(false);
  });

  it("Send again re-adds a booking cancelled in Now Book It, only when the owner asks", async () => {
    const id = await event();
    await owner.nbi.sendNow({ bookingId: id });
    const [link] = await (await db()).select().from(nbiLinks).where(eq(nbiLinks.bookingId, id));
    await (await db()).update(nbiLinks).set({ state: "nbi_cancelled" }).where(eq(nbiLinks.id, link.id));
    await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${link.nbiReservationId}/cancel`, { method: "POST", headers: { authorization: `Bearer ${DEMO_KEY}` } });
    // Send now alone doesn't undo the diary's cancellation.
    await owner.nbi.sendNow({ bookingId: id });
    expect(live()).toEqual([]);
    await expect(owner.nbi.sendAgain({ bookingId: id, linkId: 999999999 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const r = await owner.nbi.sendAgain({ bookingId: id, linkId: link.id });
    expect(r.ok).toBe(true);
    expect(live()).toHaveLength(1);
  });

  it("Send again while Now Book It doesn't answer asks the owner to press it again: the queue won't add it", async () => {
    const id = await event();
    await owner.nbi.sendNow({ bookingId: id });
    const [link] = await (await db()).select().from(nbiLinks).where(eq(nbiLinks.bookingId, id));
    await (await db()).update(nbiLinks).set({ state: "nbi_cancelled" }).where(eq(nbiLinks.id, link.id));
    await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${link.nbiReservationId}/cancel`, { method: "POST", headers: { authorization: `Bearer ${DEMO_KEY}` } });
    // The look for a moved booking, before it is released, gets no answer.
    fake.failNext({ status: 503, method: "GET", body: { detail: "Service unavailable" } });
    const r = await owner.nbi.sendAgain({ bookingId: id, linkId: link.id });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/^Now Book It didn't answer just now, so it wasn't added again\. Press "Send again" in a minute\./) });
    // The queue's later run (the event's other areas) doesn't add it.
    await processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 2 * 60_000) });
    expect((await (await db()).select().from(nbiLinks).where(eq(nbiLinks.id, link.id)))[0].state).toBe("nbi_cancelled");
    expect(live()).toEqual([]);
    // Pressed again: added.
    expect((await owner.nbi.sendAgain({ bookingId: id, linkId: link.id })).ok).toBe(true);
    expect(live()).toHaveLength(1);
  });

  it("Send now on an event held back by a renamed space says nothing was sent, and the sync log says so once per change", async () => {
    const x = await db();
    await x.insert(nbiAreaMappings).values({ ownerId: OWNER, spaceId: space["Restaurant"], spaceName: "Restaurant", connectionKey: "uat:1001", sectionId: "section_main", sectionName: "Main Dining" });
    const id = await event({ spaceName: "Courtyard, Restaurant", guestCount: 20 });
    await owner.nbi.sendNow({ bookingId: id });
    const parties = () => live().map(r => [r.requestedSectionId, r.partySize]).sort();
    const before = parties();
    expect(before).toHaveLength(2);
    await x.update(eventSpaces).set({ name: "Courtyard Garden" }).where(eq(eventSpaces.id, space["Courtyard"]));
    try {
      await (await db()).update(bookings).set({ guestCount: 22 }).where(eq(bookings.id, id));
      const writes = fake.writes().length;
      const r = await owner.nbi.sendNow({ bookingId: id });
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/^The event's space "Courtyard" isn't in Settings → Spaces .* Until then, VenueFlow leaves its Now Book It bookings as they are \(held back: Main Dining isn't changed \(guests 12 → 22, notes\); Courtyard on .* isn't moved or cancelled\)\.$/);
      expect(fake.writes().length).toBe(writes);
      expect(parties()).toEqual(before);
      // The panel says it is held.
      expect((await owner.nbi.eventStatus({ bookingId: id })).plan?.held).toBe(true);
      // Queue passes and the daily sweep don't log it again while nothing changes.
      const heldLines = async () => (await x.select().from(nbiSyncLog).where(eq(nbiSyncLog.bookingId, id))).filter(l => /leaves its Now Book It bookings as they are/.test(l.summary));
      await drain();
      const { nbiDailySweep } = await import("./jobs");
      await nbiDailySweep({ ownerId: OWNER });
      expect(await heldLines()).toHaveLength(1);
      // A new change is logged again.
      await (await db()).update(bookings).set({ guestCount: 24 }).where(eq(bookings.id, id));
      await drain();
      expect(await heldLines()).toHaveLength(2);
    } finally {
      await x.update(eventSpaces).set({ name: "Courtyard" }).where(eq(eventSpaces.id, space["Courtyard"]));
    }
  });

  it("Send again on a booking Now Book It had moved to another day follows it and puts it back, never adding a second one", async () => {
    const id = await event();
    await owner.nbi.sendNow({ bookingId: id });
    const [link] = await (await db()).select().from(nbiLinks).where(eq(nbiLinks.bookingId, id));
    // Staff move it a week on in Now Book It's diary; it was marked cancelled
    // here (the old booking reads as cancelled).
    const day2 = nzDay(17);
    await fake.fetch(`http://127.0.0.1:5491/api/reservations/venue/1001/reservation/${link.nbiReservationId}`, {
      method: "PATCH", headers: { authorization: `Bearer ${DEMO_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ localBookingDateAndTime: `${day2}T18:00:00`, includeDiaryOnlyTables: true }),
    });
    await (await db()).update(nbiLinks).set({ state: "nbi_cancelled" }).where(eq(nbiLinks.id, link.id));
    const r = await owner.nbi.sendAgain({ bookingId: id, linkId: link.id });
    expect(r.ok).toBe(true);
    expect(r.lines.map(l => l.summary).join("\n")).toMatch(new RegExp(`followed the booking moved to ${dayLabel(day2)} in Now Book It`));
    expect(fake.requests.filter(x => x.method === "POST" && x.path.endsWith("/reservation"))).toHaveLength(1);
    expect(live().map(x => x.bookingDateTime)).toEqual([`${DAY}T18:00:00`]);
  });

  it("Send existing events: listed without asking Now Book It, checked with reads only, then sent", async () => {
    const a = await event();
    const b = await event({ firstName: "Wiremu", guestCount: 8, eventDate: at(nzDay(17), "18:00"), eventEndDate: at(nzDay(17), "21:00") });
    const imported = await event({ leadId: null, eventType: NBI_IMPORT_EVENT_TYPE, email: "nbi-9@unknown.local" });
    const noArea = await event({ firstName: "Pita", spaceName: "Restaurant" });
    const list = await owner.nbi.existingEvents();
    // One that can't be sent still shows its day and time, and why.
    expect(list.events.find(e => e.bookingId === noArea)).toMatchObject({ kind: "leave", canSend: false, day: dayLabel(DAY), time: "6:00 pm" });
    expect(list.ready).toBe(true);
    const ids = list.events.map(e => e.bookingId);
    expect(ids).toEqual(expect.arrayContaining([a, b]));
    expect(ids).not.toContain(imported);
    expect(list.events.find(e => e.bookingId === a)).toMatchObject({ kind: "send", canSend: true, sent: 0, areas: [{ sectionName: "Courtyard", partySize: 10 }] });
    expect(fake.requests).toEqual([]);
    const checked = await owner.nbi.checkEvents({ bookingIds: [a, b] });
    expect(checked.results).toHaveLength(2);
    expect(fake.writes()).toEqual([]);
    const sent = await owner.nbi.sendExisting({ bookingIds: [a, b] });
    expect(sent.results.map(r => r.outcome)).toEqual(["done", "done"]);
    expect(live()).toHaveLength(2);
    const again = await owner.nbi.existingEvents();
    expect(again.events.find(e => e.bookingId === a)).toMatchObject({ sent: 1, canSend: false });
    // Not in Preview only.
    await connect("preview");
    await expect(owner.nbi.sendExisting({ bookingIds: [a] })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: NOT_LIVE });
  });

  it("the sync log lists the latest lines, newest first, with no client details", async () => {
    const id = await event();
    await owner.nbi.sendNow({ bookingId: id });
    const log = await owner.nbi.syncLog();
    expect(log.length).toBeGreaterThan(0);
    expect(log[0].bookingId).toBe(id);
    expect(JSON.stringify(log)).not.toMatch(/Testwhetu|example\.test/);
  });

  /** A tentative event, an enquiry ready to book and a sent proposal, on
   *  three different days, each for the Courtyard. */
  async function threeWaysToConfirm() {
    const x = await db();
    const day2 = nzDay(17), day3 = nzDay(24);
    const tentative = await event({ status: "tentative" });
    const [lead] = await x.insert(leads).values({
      ownerId: OWNER, firstName: "Hine", lastName: "Testrangi", email: "hine@example.test", status: "contacted",
      eventDate: at(day2, "18:00"), guestCount: 8, spaceName: "Courtyard", source: "manual",
    }).returning();
    const [proposed] = await x.insert(leads).values({
      ownerId: OWNER, firstName: "Wiremu", lastName: "Testawa", email: "wiremu@example.test", status: "proposal_sent",
      eventDate: at(day3, "18:00"), guestCount: 6, spaceName: "Courtyard", source: "manual",
    }).returning();
    const token = `nbi-sync-${OWNER}-${Date.now()}`;
    await x.insert(proposals).values({
      ownerId: OWNER, leadId: proposed.id, publicToken: token, title: "Birthday dinner", status: "sent",
      eventDate: at(day3, "18:00"), spaceName: "Courtyard",
    });
    return {
      tentative, lead: lead.id, proposedLead: proposed.id,
      async confirmAll() {
        await owner.bookings.update({ id: tentative, status: "confirmed" });
        await owner.leads.updateStatus({ id: lead.id, status: "booked" });
        await appRouter.createCaller(ctx({ user: null })).proposals.respond({ token, action: "accepted" });
      },
    };
  }
  const nowbookitHost = (u: string) => /nowbookit\.com/i.test(u);

  it("confirming an event, booking an enquiry and accepting a proposal send nothing through the old booking widget, even with its settings still stored", async () => {
    await connect("off");
    const x = await db();
    await x.update(venueSettings).set(OLD_WIDGET_SETTINGS).where(eq(venueSettings.ownerId, OWNER));
    try {
      const ways = await threeWaysToConfirm();
      const seen = await fetchesDuring(ways.confirmAll);
      // All three are confirmed events now…
      const rows = await x.select().from(bookings).where(eq(bookings.ownerId, OWNER));
      expect(rows.filter(r => r.status === "confirmed")).toHaveLength(3);
      // …and nothing went to Now Book It's booking widget (api.nowbookit.com),
      // or to Now Book It at all while the connection is off.
      expect(seen.filter(nowbookitHost)).toEqual([]);
      expect(fake.requests).toEqual([]);
      expect(rows.every(r => r.nbiBookingId == null)).toBe(true);
      expect(await queued()).toEqual([]);
    } finally {
      await x.update(venueSettings).set({ nbiSyncEnabled: 0, nbiAccountId: null, nbiVenueId: null, nbiServiceId: null }).where(eq(venueSettings.ownerId, OWNER));
    }
  });

  it("while sending for real, the same three go to Now Book It through the connection only", async () => {
    const x = await db();
    await x.update(venueSettings).set(OLD_WIDGET_SETTINGS).where(eq(venueSettings.ownerId, OWNER));
    try {
      const ways = await threeWaysToConfirm();
      const seen = await fetchesDuring(async () => {
        await ways.confirmAll();
        await drain();
      });
      expect(seen.filter(nowbookitHost)).toEqual([]);
      expect(live()).toHaveLength(3);
      expect(live().map(r => r.partySize).sort((a, b) => a - b)).toEqual([6, 8, 10]);
      const rows = await x.select().from(bookings).where(eq(bookings.ownerId, OWNER));
      for (const r of rows) expect((await linksOf(r.id)).map(l => l.state)).toEqual(["live"]);
    } finally {
      await x.update(venueSettings).set({ nbiSyncEnabled: 0, nbiAccountId: null, nbiVenueId: null, nbiServiceId: null }).where(eq(venueSettings.ownerId, OWNER));
    }
  });

  it("Send to Now Book It sends only through the connection: refused while Off or Preview only, sent while sending for real", async () => {
    const id = await event();
    const x = await db();
    await x.update(venueSettings).set(OLD_WIDGET_SETTINGS).where(eq(venueSettings.ownerId, OWNER));
    try {
      const seen = await fetchesDuring(async () => {
        for (const mode of ["off", "preview"] as const) {
          await connect(mode);
          await expect(owner.bookings.pushToNbi({ id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: NOT_LIVE });
        }
        expect(fake.writes()).toEqual([]);
        await connect("live");
        const r = await owner.bookings.pushToNbi({ id });
        expect(r).toMatchObject({ success: true, platform: true, sent: true, message: expect.stringMatching(/added 10 guests/) });
      });
      expect(seen.filter(nowbookitHost)).toEqual([]);
      expect(live()).toHaveLength(1);
      expect((await x.select().from(bookings).where(eq(bookings.id, id)))[0].nbiBookingId).toBeNull();
      // Pressed again: nothing more to send, nothing added twice.
      await expect(owner.bookings.pushToNbi({ id })).resolves.toMatchObject({ success: true, sent: false });
      expect(live()).toHaveLength(1);
      // A finished event: nothing goes out, and the answer says so (no tick).
      const done = await event({ status: "finished" });
      await expect(owner.bookings.pushToNbi({ id: done })).resolves.toMatchObject({ success: true, sent: false, message: "The event has finished." });
      expect(live()).toHaveLength(1);
      // Not an event of this venue.
      await expect(owner.bookings.pushToNbi({ id: 999999999 })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: "Event not found" });
    } finally {
      await x.update(venueSettings).set({ nbiSyncEnabled: 0, nbiAccountId: null, nbiVenueId: null, nbiServiceId: null }).where(eq(venueSettings.ownerId, OWNER));
    }
  });

  it("an event the old booking widget sent before, or a booking it imported, is still left alone", async () => {
    const sent = await event({ nbiBookingId: "77001", leadId: 5 });
    const imported = await event({ leadId: null, eventType: NBI_IMPORT_EVENT_TYPE, email: "nbi-77002@unknown.local", nbiBookingId: "77002" });
    await drain();
    // A later change doesn't send either.
    await (await db()).update(bookings).set({ guestCount: 11 }).where(eq(bookings.id, sent));
    await drain();
    expect(fake.writes()).toEqual([]);
    const a = await owner.bookings.pushToNbi({ id: sent });
    expect(a.message).toMatch(/older booking-widget connection already sent this event/);
    const b = await owner.bookings.pushToNbi({ id: imported });
    expect(b.message).toMatch(/came from Now Book It's diary/);
    expect([a.sent, b.sent]).toEqual([false, false]);
    expect(fake.writes()).toEqual([]);
    // Both are kept as they were.
    const rows = await (await db()).select().from(bookings).where(eq(bookings.ownerId, OWNER));
    expect(rows.map(r => r.nbiBookingId).sort()).toEqual(["77001", "77002"]);
  });

  it("bulk lost or cancelled cancels the enquiries' events, like a single change does", async () => {
    const x = await db();
    const mk = async (status: string) => (await x.insert(leads).values({ ownerId: OWNER, firstName: "Tama", email: "tama@example.test", status, eventDate: at(DAY, "18:00"), spaceName: "Courtyard" }).returning())[0];
    const booked = await mk("booked");
    const open = await mk("contacted");
    const ev = await event({ leadId: booked.id });
    const res = await owner.leads.bulkUpdateStatus({ ids: [booked.id, open.id], status: "lost", lostReason: "other" });
    expect(res.updated).toBe(2);
    const [row] = await x.select().from(bookings).where(eq(bookings.id, ev));
    expect(row.status).toBe("cancelled");
    // Queued for Now Book It, which then cancels its booking.
    expect((await x.select().from(nbiQueue).where(and(eq(nbiQueue.ownerId, OWNER), eq(nbiQueue.bookingId, ev)))).length).toBe(1);
  });

  it("bulk back to tentative cancels a confirmed enquiry's event, like a single change does", async () => {
    const x = await db();
    const [lead] = await x.insert(leads).values({ ownerId: OWNER, firstName: "Tama", email: "tama@example.test", status: "booked", eventDate: at(DAY, "18:00"), spaceName: "Courtyard" }).returning();
    const ev = await event({ leadId: lead.id });
    const res = await owner.leads.bulkUpdateStatus({ ids: [lead.id], status: "tentative" });
    expect(res.updated).toBe(1);
    const [row] = await x.select().from(bookings).where(eq(bookings.id, ev));
    expect(row.status).toBe("cancelled");
  });

  it("renaming a space in Settings works out its events again at once: held with a to-do, then let through when named back", async () => {
    const id = await event();
    await owner.nbi.sendNow({ bookingId: id });
    await (await db()).delete(nbiQueue).where(eq(nbiQueue.ownerId, OWNER));
    try {
      await owner.spaces.update({ id: space["Courtyard"], name: "Garden Courtyard" });
      expect(await queued()).toEqual([id]);
      await drain();
      expect(fake.writes().filter(w => w.path.endsWith("/cancel"))).toEqual([]);
      const [todo] = await alertsOf("nbi_needs_mapping");
      expect(todo.title).toMatch(/needs a fix/);
      expect(todo.body).toMatch(/"Courtyard" isn't in Settings → Spaces/);
      await owner.spaces.update({ id: space["Courtyard"], name: "Courtyard" });
      expect(await queued()).toEqual([id]);
      await drain();
      expect((await alertsOf("nbi_needs_mapping"))[0].readAt).not.toBeNull();
      expect(live()).toHaveLength(1);
    } finally {
      await (await db()).update(eventSpaces).set({ name: "Courtyard" }).where(eq(eventSpaces.id, space["Courtyard"]));
    }
  });

  it("Send to Now Book It is for the owner only", async () => {
    const id = await event();
    await expect(team.bookings.pushToNbi({ id })).rejects.toMatchObject({ code: "FORBIDDEN", message: NBI_OWNER_ONLY });
    expect(fake.requests).toEqual([]);
  });
});
