import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { and, eq } from "drizzle-orm";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { getDb } from "../db";
import {
  bookings, communications, eventSpaces, nbiAreaMappings, nbiConnections, nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, venueSettings,
} from "../../drizzle/schema";
import { zonedWallTimeToDate } from "@shared/eventDate";
import { __setNbiLimiterForTests, __setPosTransportForTests } from "./connection";
import { createFakePos, DEMO_POS_KEY, type FakePos } from "./testing/fakePos";
import { processNbiQueue, pullFromNbi } from "./jobs";
import { HOOK_ON_MESSAGE, pollPosChanges, POS_HOOK_PATH, registerPosHook, verifyTokenFor } from "./posTwoWay";

/**
 * Two-way, the Function Tracker way: a booking moved in Now Book It moves the
 * event in VenueFlow (day, time, length, guests), with a note on the event and
 * an alert, and nothing is sent back. A cancellation there only alerts.
 * Real database, in-process fake POS API, invented data; skipped without
 * DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 971000 + Math.floor(Math.random() * 8999);
const TZ = "Pacific/Auckland";

const user = (id: number) => ({
  id, openId: `nbi-pos2-${id}`, email: "owner@example.test", name: "Owner", loginMethod: "local", role: "admin",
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

d("Now Book It two-way (POS key, DB + fake)", () => {
  const owner = appRouter.createCaller(ctx());
  let fake: FakePos;
  let spaceId = 0;
  const DAY = nzDay(14);
  const NEXT = nzDay(15);
  const db = async () => (await getDb())!;
  const drain = () => processNbiQueue({ ownerId: OWNER, now: new Date(Date.now() + 1000) });
  const linkOf = async (bookingId: number) => (await (await db()).select().from(nbiLinks).where(and(eq(nbiLinks.ownerId, OWNER), eq(nbiLinks.bookingId, bookingId))))[0];
  const eventRow = async (id: number) => (await (await db()).select().from(bookings).where(eq(bookings.id, id)))[0];
  const alerts = async () => (await db()).select().from(venueNotifications).where(eq(venueNotifications.ownerId, OWNER));

  async function sentEvent(): Promise<{ id: number; nbiId: string }> {
    await owner.nbi.saveKey({ kind: "pos", apiKey: DEMO_POS_KEY, env: "uat" });
    expect((await owner.nbi.testConnection()).ok).toBe(true);
    const areas = await owner.nbi.listAreas();
    await owner.nbi.savePosMappings({ expectedConnectionKey: areas.connectionKey, rows: [{ spaceId, areas: [{ sectionId: "sec_restaurant", tableIds: [] }] }] });
    await owner.nbi.setMode({ mode: "live", confirmLive: true });
    await (await db()).update(nbiConnections).set({ liveSince: new Date(Date.now() - 3600_000) }).where(eq(nbiConnections.ownerId, OWNER));
    const [b] = await (await db()).insert(bookings).values({
      ownerId: OWNER, firstName: "Ana", lastName: "Testwhetu", email: "ana@example.test", eventType: "Birthday dinner",
      eventDate: at(DAY, "18:00"), eventEndDate: at(DAY, "22:00"), guestCount: 30, spaceName: "Restaurant", status: "confirmed",
    }).returning({ id: bookings.id });
    await drain();
    const link = await linkOf(b.id);
    expect(link.state).toBe("live");
    await (await db()).delete(venueNotifications).where(eq(venueNotifications.ownerId, OWNER));
    return { id: b.id, nbiId: link.nbiReservationId! };
  }

  beforeAll(async () => {
    vi.stubEnv("NBI_POS_BASE_URL", "http://127.0.0.1:5493");
    __setNbiLimiterForTests(null);
    const x = await db();
    await x.insert(venueSettings).values({ ownerId: OWNER, name: "NBI POS 2-way Venue", slug: `nbi-pos2-${OWNER}`, timezone: TZ });
    const [s] = await x.insert(eventSpaces).values({ ownerId: OWNER, name: "Restaurant", maxCapacity: 60 }).returning({ id: eventSpaces.id });
    spaceId = s.id;
  });
  beforeEach(async () => {
    fake = createFakePos();
    __setPosTransportForTests(fake.fetch);
    const x = await db();
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, nbiAreaMappings, nbiConnections, venueNotifications]) await x.delete(t).where(eq(t.ownerId, OWNER));
    await x.delete(communications).where(eq(communications.ownerId, OWNER));
    await x.delete(bookings).where(eq(bookings.ownerId, OWNER));
  });
  afterAll(async () => {
    __setPosTransportForTests(null);
    __setNbiLimiterForTests(undefined);
    vi.unstubAllEnvs();
    const x = await db();
    for (const t of [nbiLinks, nbiQueue, nbiSyncLog, nbiAreaMappings, nbiConnections, venueNotifications, communications, bookings, eventSpaces, venueSettings]) await x.delete(t).where(eq(t.ownerId, OWNER));
  });

  it("going live asks Now Book It to call VenueFlow when a booking changes", async () => {
    await sentEvent();
    const w = fake.webhooks.get("BOOKING_UPDATED");
    expect(w?.webhookUrl).toMatch(new RegExp(`^https://[^/]+${POS_HOOK_PATH}/[A-Za-z0-9_-]{20,}$`));
    const view = await owner.nbi.getConnection();
    expect(view.webhooksStatus).toBe("on");
    expect(view.webhooksMessage).toBe(HOOK_ON_MESSAGE);
  });

  it("a booking moved in Now Book It moves the event (day, time, length, guests), notes it and alerts, and isn't put back", async () => {
    const { id, nbiId } = await sentEvent();
    fake.staffChange(nbiId, { time: `${NEXT} 19:30`, duration: 300, people: 34 });
    await pullFromNbi(OWNER, id);
    const ev = await eventRow(id);
    expect(ev.eventDate.getTime()).toBe(at(NEXT, "19:30").getTime());
    expect(ev.eventEndDate!.getTime()).toBe(at(NEXT, "19:30").getTime() + 300 * 60_000);
    expect(ev.guestCount).toBe(34);
    const notes = await (await db()).select().from(communications).where(eq(communications.bookingId, id));
    expect(notes.some(n => n.subject === "Changed in Now Book It" && n.body.includes("guests 30 → 34"))).toBe(true);
    expect((await alerts()).some(a => a.kind === "nbi_changed" && a.title.includes("moved in Now Book It"))).toBe(true);
    // The event's own change (queued by the trigger) doesn't move the booking back.
    await drain();
    const b = fake.bookings.get(nbiId)!;
    expect(b.time).toBe(`${NEXT} 19:30`);
    expect(b.duration).toBe(300);
    expect(b.people).toBe(34);
  });

  it("a booking cancelled in Now Book It only alerts: the event stays as it is", async () => {
    const { id, nbiId } = await sentEvent();
    fake.staffChange(nbiId, { status: "Cancelled" });
    await pullFromNbi(OWNER, id);
    const ev = await eventRow(id);
    expect(ev.status).toBe("confirmed");
    expect(ev.eventDate.getTime()).toBe(at(DAY, "18:00").getTime());
    expect((await alerts()).some(a => a.kind === "nbi_changed" && a.title.includes("cancelled in Now Book It"))).toBe(true);
    expect((await linkOf(id)).driftNote).toContain("Cancelled in Now Book It");
    // "Send now" puts the booking back as VenueFlow has it.
    const r = await owner.nbi.sendNow({ bookingId: id });
    expect(r.ok).toBe(true);
    expect(fake.bookings.get(nbiId)!.status).toBe("Confirmed");
    expect((await linkOf(id)).driftNote).toBeNull();
  });

  it("a move followed from Now Book It isn't written back, so notes changed there with it stay", async () => {
    const { id, nbiId } = await sentEvent();
    const notes = `${fake.bookings.get(nbiId)!.notes}\nStaff: needs the long table`;
    fake.staffChange(nbiId, { time: `${NEXT} 19:30`, people: 34, notes });
    const before = fake.requests.length;
    await pullFromNbi(OWNER, id);
    await drain();
    const writes = fake.requests.slice(before).filter(q => q.method !== "GET");
    expect(writes).toEqual([]);
    expect(fake.bookings.get(nbiId)!.notes).toBe(notes);
    // A change made in VenueFlow afterwards is still sent.
    await (await db()).update(bookings).set({ guestCount: 36 }).where(eq(bookings.id, id));
    await drain();
    expect(fake.bookings.get(nbiId)!.people).toBe(36);
  });

  it("the 10-minute check doesn't move on past a booking it couldn't read back", async () => {
    const { id, nbiId } = await sentEvent();
    const polledAt = new Date(Date.now() - 10 * 60_000);
    const polled = async () => (await (await db()).select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER)))[0].posPolledAt!.getTime();
    await (await db()).update(nbiConnections).set({ posPolledAt: polledAt }).where(eq(nbiConnections.ownerId, OWNER));
    fake.staffChange(nbiId, { time: `${DAY} 17:00` });
    // Another server held the event: not read, so the check stays put.
    await pollPosChanges(async () => ({ outcome: "retry", busy: true }), new Date(Date.now() + 1000));
    expect(await polled()).toBe(polledAt.getTime());
    // Now Book It failed to answer for the booking: the same.
    fake.faults.push({ path: `/Bookings/${nbiId}`, method: "GET", kind: "500" });
    await pollPosChanges(pullFromNbi, new Date(Date.now() + 1000));
    expect(await polled()).toBe(polledAt.getTime());
    expect((await eventRow(id)).eventDate.getTime()).toBe(at(DAY, "18:00").getTime());
    // The next check finds it, follows it and moves on.
    const now = new Date(Date.now() + 2000);
    await pollPosChanges(pullFromNbi, now);
    expect((await eventRow(id)).eventDate.getTime()).toBe(at(DAY, "17:00").getTime());
    expect(await polled()).toBe(now.getTime());
  });

  it("tables moved in Now Book It are kept, not put back", async () => {
    const { id, nbiId } = await sentEvent();
    fake.staffChange(nbiId, { tables: ["tbl_r1", "tbl_r2"] });
    await pullFromNbi(OWNER, id);
    await (await db()).update(bookings).set({ eventType: "Birthday dinner (updated)" }).where(eq(bookings.id, id));
    await drain();
    expect(fake.bookings.get(nbiId)!.tables).toEqual(["tbl_r1", "tbl_r2"]);
  });

  it("the 10-minute check finds a booking moved in Now Book It", async () => {
    const { id, nbiId } = await sentEvent();
    await (await db()).update(nbiConnections).set({ posPolledAt: new Date(Date.now() - 10 * 60_000) }).where(eq(nbiConnections.ownerId, OWNER));
    fake.staffChange(nbiId, { time: `${DAY} 17:00` });
    const n = await pollPosChanges(pullFromNbi, new Date(Date.now() + 1000));
    expect(n).toBeGreaterThanOrEqual(1);
    expect((await eventRow(id)).eventDate.getTime()).toBe(at(DAY, "17:00").getTime());
  });

  it("VenueFlow's address answers Now Book It's check, refuses strangers, and only reads the booking it names", async () => {
    const { id, nbiId } = await sentEvent();
    const token = fake.webhooks.get("BOOKING_UPDATED")!.webhookUrl.split("/").pop()!;
    const pulled: [number, number][] = [];
    const app = express();
    registerPosHook(app, async (o, b) => { pulled.push([o, b]); });
    const server = app.listen(0, "127.0.0.1");
    await new Promise(r => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${POS_HOOK_PATH}`;
    try {
      const ok = await fetch(`${base}/${token}?challenge=12345&verify_token=${verifyTokenFor(token)}`);
      expect(ok.status).toBe(200);
      expect(await ok.text()).toBe("12345");
      expect((await fetch(`${base}/${token}?challenge=12345&verify_token=wrong`)).status).toBe(400);
      expect((await fetch(`${base}/not-a-real-token-at-all?challenge=1`)).status).toBe(404);
      const post = (t: string, body: unknown) => fetch(`${base}/${t}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await post("not-a-real-token-at-all", { eventType: "BOOKING_UPDATED", data: { bookingId: nbiId } })).status).toBe(404);
      expect((await post(token, { eventType: "BOOKING_UPDATED", data: { bookingId: "pos_unknown" } })).status).toBe(200);
      expect((await post(token, { eventType: "BOOKING_UPDATED", data: { bookingId: nbiId } })).status).toBe(200);
      await new Promise(r => setTimeout(r, 200));
      expect(pulled).toEqual([[OWNER, id]]);
    } finally {
      await new Promise(r => server.close(r));
    }
  });
});
