import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { getDb } from "../db";
import {
  bookings, eventSpaces, leads, nbiAreaMappings, nbiConnections, nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, venueSettings,
} from "../../drizzle/schema";
import { zonedWallTimeToDate } from "@shared/eventDate";
import { NBI_IMPORT_EVENT_TYPE } from "@shared/conversion";
import { __setNbiLimiterForTests, __setNbiTransportForTests, saveConnection, sealApiKey } from "./connection";
import { catalogStatuses, catalogTags } from "./catalog";
import { createFakeNbi, demoStatuses, demoTags, DEMO_KEY, DEMO_VENUE_ID, type FakeNbi } from "./testing/fakeNbi";
import { LIVE_NEEDS_AREAS, LIVE_NEEDS_CONFIRM, NBI_OWNER_ONLY, NOT_LIVE, WRITES_PAUSED_LATER } from "./router";
import { pushBookingToNbi } from "../nowbookit";
import { handleNbiWebhook } from "../nbiWebhook";
import { processNbiQueue } from "./jobs";
import { dayLabel } from "./plan";

/**
 * The Now Book It event panel and Settings procedures, and the places the
 * rest of VenueFlow meets the new connection: the older widget push, the
 * older inbound webhook, and bulk status changes. Real database, in-process
 * fake Now Book It, invented data; skipped without DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 991000 + Math.floor(Math.random() * 8999);
const TZ = "Pacific/Auckland";
const WEBHOOK_SECRET = `whtest${OWNER}abcdefabcdefabcdefabcdef`.slice(0, 48);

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

/** Call the older webhook handler as Express would. */
async function oldWebhook(body: unknown): Promise<{ status: number; json: any }> {
  let status = 200;
  let json: any = null;
  const res = { status(s: number) { status = s; return this; }, json(j: unknown) { json = j; return this; } } as any;
  await handleNbiWebhook({ params: { secret: WEBHOOK_SECRET }, body } as any, res);
  return { status, json };
}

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
      ownerId: OWNER, name: "NBI Panel Test Venue", slug: `nbi-panel-${OWNER}`, timezone: TZ, nbiWebhookSecret: WEBHOOK_SECRET,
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
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, nbiAreaMappings, nbiConnections, bookings, leads] as const) {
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
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, nbiAreaMappings, nbiConnections, bookings, leads, eventSpaces, venueSettings] as const) {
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

  it("the older widget push keeps working when the new connection is Off or Preview only, and stops when it sends for real", async () => {
    const id = await event();
    await connect("off");
    expect((await pushBookingToNbi(id, OWNER, { source: "test" })).reason).toMatch(/^not_configured/);
    await connect("preview");
    expect((await pushBookingToNbi(id, OWNER, { source: "test" })).reason).toMatch(/^not_configured/);
    await connect("live");
    expect(await pushBookingToNbi(id, OWNER, { source: "test" })).toMatchObject({ pushed: false, reason: "platform_live" });
    // The older "Push to NowBookIt" button now sends through the new connection.
    const r = await owner.bookings.pushToNbi({ id });
    expect(r).toMatchObject({ success: true, platform: true });
    expect(live()).toHaveLength(1);
  });

  it("after sending for real, going back to Preview only or Off never pushes the same event through the widget", async () => {
    const id = await event();
    await owner.nbi.sendNow({ bookingId: id });
    expect(live()).toHaveLength(1);
    const x = await db();
    await x.update(venueSettings).set({ nbiSyncEnabled: 1, nbiAccountId: "acct_test_1", nbiVenueId: "9999" }).where(eq(venueSettings.ownerId, OWNER));
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (u: unknown) => { seen.push(String(u)); return new Response("{}", { status: 500 }); });
    try {
      for (const mode of ["preview", "off"] as const) {
        await connect(mode);
        const r = await pushBookingToNbi(id, OWNER, { source: "test" });
        expect(r).toMatchObject({ pushed: false, reason: "already_pushed", nbiBookingId: live()[0].id });
      }
      // The older "Push to NowBookIt" button says it's there already.
      await expect(owner.bookings.pushToNbi({ id })).resolves.toMatchObject({ success: true, alreadyPushed: true });
      // An event the new connection never sent still goes through the
      // widget's own checks (here it stops at the missing start time, before
      // any request).
      const other = await event({ firstName: "Rawiri", eventDate: new Date(`${DAY}T00:00:00Z`), eventEndDate: null });
      expect((await pushBookingToNbi(other, OWNER, { source: "test" })).reason).toBe("missing_event_time");
      expect(seen).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      await x.update(venueSettings).set({ nbiSyncEnabled: 0, nbiAccountId: null, nbiVenueId: null }).where(eq(venueSettings.ownerId, OWNER));
    }
  });

  for (const mode of ["off", "preview"] as const) {
    it(`an event only waiting to be sent goes through the widget after going back to ${mode === "off" ? "Off" : "Preview only"}, and isn't sent twice when back to Send for real`, async () => {
      const x = await db();
      // Waiting for its day after a move Now Book It couldn't take yet: an
      // old cancelled row and a waiting one, nothing in Now Book It.
      const id = await event();
      await x.insert(nbiLinks).values([
        { ownerId: OWNER, bookingId: id, linkKey: "section:section_courtyard", connectionKey: "uat:1001", sectionId: "section_courtyard", sectionName: "Courtyard", refToken: "VF#1-aaaa", state: "cancelled", previousReservationIds: ["booking_old_9"] },
        { ownerId: OWNER, bookingId: id, linkKey: "section:section_courtyard", connectionKey: "uat:1001", sectionId: "section_courtyard", sectionName: "Courtyard", refToken: "VF#1-bbbb", state: "pending", sendFrom: nzDay(30) },
      ]);
      await connect(mode);
      await x.update(venueSettings).set({ nbiSyncEnabled: 1, nbiAccountId: "acct_test_1", nbiVenueId: "9999" }).where(eq(venueSettings.ownerId, OWNER));
      const seen: string[] = [];
      vi.stubGlobal("fetch", async (u: unknown, init?: RequestInit) => {
        seen.push(`${init?.method ?? "GET"} ${String(u).replace(/\?.*$/, "")}`);
        if (String(u).includes("/get-schedule/")) {
          return new Response(JSON.stringify({ isVenueOpen: true, services: [{ id: "svc_1", name: "Dinner", times: [{ time: `${DAY}T18:00:00`, sections: [] }] }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ bookingId: "W-5001" }), { status: 200 });
      });
      try {
        const r = await pushBookingToNbi(id, OWNER, { source: "test" });
        expect(r).toMatchObject({ pushed: true, nbiBookingId: "W-5001" });
        expect(seen.filter(s => s.startsWith("POST"))).toHaveLength(1);
      } finally {
        vi.unstubAllGlobals();
        await x.update(venueSettings).set({ nbiSyncEnabled: 0, nbiAccountId: null, nbiVenueId: null }).where(eq(venueSettings.ownerId, OWNER));
      }
      expect((await linksOf(id)).map(l => l.state)).toEqual(["cancelled"]);
      // Back to Send for real: the widget's booking is left alone.
      await connect("live");
      await (await db()).update(bookings).set({ guestCount: 11 }).where(eq(bookings.id, id));
      await drain();
      const s = await owner.nbi.sendNow({ bookingId: id });
      expect(s.message).toMatch(/older booking-widget connection already sent this event/);
      expect(fake.writes()).toEqual([]);
    });
  }

  it("the older inbound webhook, while the new connection is on, never changes VenueFlow's own events or re-imports its bookings", async () => {
    await connect("preview");
    // A VenueFlow event that the older widget once pushed.
    const ours = await event({ nbiBookingId: "77001", leadId: 5 });
    const upd = await oldWebhook({ event: "booking.updated", booking: { id: "77001", firstName: "Changed", email: "x@example.test", date: DAY, time: "12:00", covers: 2, sectionName: "Bar" } });
    expect(upd.json).toMatchObject({ ok: true, action: "ignored", reason: "not_an_import" });
    const cxl = await oldWebhook({ event: "booking.cancelled", booking: { id: "77001" } });
    expect(cxl.json).toMatchObject({ action: "ignored" });
    const [row] = await (await db()).select().from(bookings).where(eq(bookings.id, ours));
    expect(row).toMatchObject({ status: "confirmed", guestCount: 10, spaceName: "Courtyard", firstName: "Ana" });
    // A booking the new connection made comes back: not imported.
    const echo = await oldWebhook({ event: "booking.created", booking: { id: "booking_x", firstName: "Ana", email: "ana@example.test", date: DAY, time: "18:00", notes: "VenueFlow function · 10 guests [VF#123-abcd]" } });
    expect(echo.json).toMatchObject({ action: "ignored", reason: "platform_reservation" });
    await (await db()).insert(nbiLinks).values({ ownerId: OWNER, bookingId: ours, linkKey: "section:s", connectionKey: "uat:1001", sectionId: "s", refToken: "VF#1-abcd", state: "cancelled", previousReservationIds: ["booking_old_1"] });
    const moved = await oldWebhook({ event: "booking.created", booking: { id: "booking_old_1", firstName: "Ana", email: "ana@example.test", date: DAY, time: "18:00" } });
    expect(moved.json).toMatchObject({ action: "ignored", reason: "platform_reservation" });
    // An ordinary restaurant booking is still imported, as before.
    const fresh = await oldWebhook({ event: "booking.created", booking: { id: "88002", firstName: "Guest", email: "guest@example.test", date: DAY, time: "12:30", covers: 2 } });
    expect(fresh.json).toMatchObject({ action: "created" });
    // ...and an import can still be updated.
    const imp = await oldWebhook({ event: "booking.updated", booking: { id: "88002", firstName: "Guest", email: "guest@example.test", date: DAY, time: "13:00", covers: 3 } });
    expect(imp.json).toMatchObject({ action: "updated" });
  });

  it("the older inbound webhook never imports a booking the new connection is still sending, or has sent", async () => {
    const ours = await event();
    const x = await db();
    // A create is out and its answer isn't back yet: only the pending marks exist.
    await x.insert(nbiLinks).values({
      ownerId: OWNER, bookingId: ours, linkKey: "section:section_courtyard", connectionKey: "uat:1001", sectionId: "section_courtyard",
      refToken: "VF#1-abcd", pendingRefToken: "VF#1-abcd", pendingRefDate: DAY, pendingSent: { date: DAY, slotTime: "18:00:00", partySize: 10 }, state: "pending",
    });
    const early = await oldWebhook({ event: "booking.created", booking: { id: "60001", firstName: "Ana", email: "ana@example.test", date: DAY, time: "18:00", covers: 10 } });
    expect(early.json).toMatchObject({ action: "ignored", reason: "platform_reservation" });
    // Sent: matched by day, time and guests, or by Now Book It's reference.
    await x.update(nbiLinks).set({ state: "live", nbiReservationId: "booking_y", bookingRef: "90000077", pendingRefToken: null, pendingRefDate: null, pendingSent: null, sent: { date: DAY, slotTime: "18:00:00", partySize: 10 } }).where(eq(nbiLinks.bookingId, ours));
    const late = await oldWebhook({ event: "booking.created", booking: { id: "60002", firstName: "Ana", email: "ana@example.test", date: DAY, time: "18:00", covers: 10 } });
    expect(late.json).toMatchObject({ action: "ignored", reason: "platform_reservation" });
    const byRef = await oldWebhook({ event: "booking.created", booking: { id: "60003", reference: "90000077", firstName: "Ana", email: "ana@example.test", date: DAY, time: "19:30", covers: 10 } });
    expect(byRef.json).toMatchObject({ action: "ignored", reason: "platform_reservation" });
    // A restaurant booking that day for other numbers is still imported.
    const other = await oldWebhook({ event: "booking.created", booking: { id: "60004", firstName: "Guest", email: "guest@example.test", date: DAY, time: "18:00", covers: 2 } });
    expect(other.json).toMatchObject({ action: "created" });
    expect((await x.select().from(bookings).where(eq(bookings.ownerId, OWNER))).filter(r => r.eventType === NBI_IMPORT_EVENT_TYPE)).toHaveLength(1);
  });

  it("the older inbound webhook still imports a different guest's booking with the same day, time and guests as one VenueFlow sent", async () => {
    const ours = await event();
    const x = await db();
    const guest = { firstName: "Ana", lastName: "Testwhetu", email: "ana@example.test" };
    // A create is out and its answer isn't back yet.
    await x.insert(nbiLinks).values({
      ownerId: OWNER, bookingId: ours, linkKey: "section:section_courtyard", connectionKey: "uat:1001", sectionId: "section_courtyard",
      refToken: "VF#1-abcd", pendingRefToken: "VF#1-abcd", pendingRefDate: DAY, pendingSent: { date: DAY, slotTime: "18:00:00", partySize: 10, ...guest }, state: "pending",
    });
    const lunch = await oldWebhook({ event: "booking.created", booking: { id: "61001", firstName: "Rawiri", email: "rawiri@example.test", date: DAY, time: "12:30", covers: 10 } });
    expect(lunch.json).toMatchObject({ action: "created" });
    const echoEarly = await oldWebhook({ event: "booking.created", booking: { id: "61002", firstName: "ana", email: " ANA@example.test", date: DAY, time: "18:00", covers: 10 } });
    expect(echoEarly.json).toMatchObject({ action: "ignored", reason: "platform_reservation" });
    // Sent.
    await x.update(nbiLinks).set({ state: "live", nbiReservationId: "booking_z", pendingRefToken: null, pendingRefDate: null, pendingSent: null, sent: { date: DAY, slotTime: "18:00:00", partySize: 10, ...guest } }).where(eq(nbiLinks.bookingId, ours));
    const other = await oldWebhook({ event: "booking.created", booking: { id: "61003", firstName: "Aroha", lastName: "Testmaunga", email: "aroha@example.test", date: DAY, time: "18:00", covers: 10 } });
    expect(other.json).toMatchObject({ action: "created" });
    // Ours, with only a name in the payload: still ignored.
    const echo = await oldWebhook({ event: "booking.created", booking: { id: "61004", firstName: "Ana", lastName: "Testwhetu", date: DAY, time: "18:00", covers: 10 } });
    expect(echo.json).toMatchObject({ action: "ignored", reason: "platform_reservation" });
    expect((await x.select().from(bookings).where(eq(bookings.ownerId, OWNER))).filter(r => r.eventType === NBI_IMPORT_EVENT_TYPE)).toHaveLength(2);
  });

  it("the older inbound webhook is unchanged when the new connection is Off", async () => {
    await connect("off");
    const ours = await event({ nbiBookingId: "77003", leadId: 6 });
    const upd = await oldWebhook({ event: "booking.updated", booking: { id: "77003", firstName: "Ana", email: "ana@example.test", date: DAY, time: "19:00", covers: 12 } });
    expect(upd.json).toMatchObject({ action: "updated" });
    const [row] = await (await db()).select().from(bookings).where(eq(bookings.id, ours));
    expect(row.guestCount).toBe(12);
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

  it("the older Push to NowBookIt button sends through the new connection for the owner only", async () => {
    const id = await event();
    await expect(team.bookings.pushToNbi({ id })).rejects.toMatchObject({ code: "FORBIDDEN", message: NBI_OWNER_ONLY });
    expect(fake.requests).toEqual([]);
  });
});
