import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { bookings, leads, venueSettings } from "../drizzle/schema";
import { OLD_NBI_WEBHOOK_GONE, registerOldNbiWebhookGone } from "./_core/oldNbiWebhook";

/**
 * The older Now Book It connection (the booking widget and its inbound
 * webhook) is removed:
 * - its webhook address answers 410 Gone, imports nothing and logs neither
 *   the address's secret nor the payload;
 * - venue.update no longer takes its settings, and no venue output carries
 *   them, the owner's included;
 * - its procedures are gone.
 * Invented data; the database parts are skipped without DATABASE_URL.
 */

const OLD_FIELDS = [
  "nbiApiKey", "nbiVenueId", "nbiAccountId", "nbiServiceId", "nbiSectionId", "nbiSyncEnabled", "nbiWebhookSecret", "nbiServiceMappings",
] as const;
const SECRET = "whtest0123456789abcdef0123456789abcdef";
const BOOKING_PAYLOAD = {
  event: "booking.created",
  booking: { id: "88002", firstName: "Guest", lastName: "Testpae", email: "guest.nbi@example.test", date: "2027-03-05", time: "12:30", covers: 2 },
};

/** The app's routes for this address, mounted as server/_core/index.ts does. */
async function startApp(): Promise<{ server: Server; base: string }> {
  const app = express();
  registerOldNbiWebhookGone(app);
  app.use(express.json());
  app.use((_req, res) => { res.status(404).json({ fellThrough: true }); });
  const server = await new Promise<Server>(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function logged(): { lines: () => string } {
  const calls: unknown[][] = [];
  for (const k of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, k).mockImplementation((...args: unknown[]) => { calls.push(args); });
  }
  return { lines: () => calls.map(a => a.map(x => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")).join("\n") };
}

describe("the old Now Book It webhook address", () => {
  let server: Server;
  let base = "";
  beforeAll(async () => ({ server, base } = await startApp()));
  afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("answers 410 Gone with a short plain message, and logs neither the secret nor the booking", async () => {
    const log = logged();
    const res = await fetch(`${base}/api/webhook/nowbookit/${SECRET}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(BOOKING_PAYLOAD),
    });
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ ok: false, error: "gone", message: OLD_NBI_WEBHOOK_GONE });
    expect(OLD_NBI_WEBHOOK_GONE).toMatch(/^[^<>{}]{20,140}$/);
    expect(log.lines()).not.toContain(SECRET);
    expect(log.lines()).not.toContain(SECRET.slice(0, 8));
    expect(log.lines()).not.toMatch(/guest\.nbi@example\.test|Testpae|88002/);
  });

  it("answers 410 to any address under it, any method, and a body that isn't JSON", async () => {
    const tries: [string, RequestInit][] = [
      ["/api/webhook/nowbookit/anything-at-all", { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" }],
      ["/api/webhook/nowbookit/short", { method: "POST" }],
      ["/api/webhook/nowbookit", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }],
      ["/api/webhook/nowbookit/a/b", { method: "PUT" }],
      [`/api/webhook/nowbookit/${SECRET}`, { method: "GET" }],
    ];
    for (const [path, init] of tries) {
      const res = await fetch(base + path, init);
      expect(res.status, path).toBe(410);
    }
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 994000 + Math.floor(Math.random() * 999);

function ctxFor(flags: { isTeamMember?: boolean; isStaff?: boolean } = {}): TrpcContext {
  return {
    user: {
      id: OWNER, openId: `nbi-old-${OWNER}`, email: "owner@example.test", name: "Test Owner",
      loginMethod: "local", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as any,
    isTeamMember: flags.isTeamMember ?? false,
    isStaff: flags.isStaff ?? false,
    actorName: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
}

// What the old connection left on a venue (before migration 0110 cleared the
// key, secret and switch, or on a row written some other way since).
const STORED = {
  nbiApiKey: "test_key_old_widget", nbiAccountId: "acct_test_1", nbiVenueId: "9999", nbiServiceId: "Dinner",
  nbiSectionId: "all", nbiSyncEnabled: 1, nbiWebhookSecret: SECRET, nbiServiceMappings: "[]",
};
const oldKeysIn = (v: unknown) => OLD_FIELDS.filter(k => v != null && typeof v === "object" && k in (v as object));

d("the old Now Book It connection, with a database", () => {
  const owner = appRouter.createCaller(ctxFor());
  const db = async () => (await getDb())!;
  let server: Server;
  let base = "";

  beforeAll(async () => {
    await (await db()).insert(venueSettings).values({ ownerId: OWNER, name: "Old NBI Test Venue", slug: `nbi-old-${OWNER}`, ...STORED });
    ({ server, base } = await startApp());
  });
  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    const x = await db();
    await x.delete(bookings).where(eq(bookings.ownerId, OWNER));
    await x.delete(leads).where(eq(leads.ownerId, OWNER));
    await x.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("a booking sent to the venue's old webhook address creates, changes and cancels nothing", async () => {
    const x = await db();
    const [kept] = await x.insert(bookings).values({
      ownerId: OWNER, firstName: "Ana", email: "ana@example.test", eventDate: new Date("2027-03-05T05:00:00Z"),
      status: "confirmed", nbiBookingId: "77001", guestCount: 10,
    }).returning();
    const before = await x.select().from(bookings).where(eq(bookings.ownerId, OWNER));
    for (const body of [
      BOOKING_PAYLOAD,
      { event: "booking.updated", booking: { id: "77001", firstName: "Changed", email: "x@example.test", date: "2027-03-06", time: "19:00", covers: 2 } },
      { event: "booking.cancelled", booking: { id: "77001" } },
    ]) {
      const res = await fetch(`${base}/api/webhook/nowbookit/${SECRET}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      expect(res.status).toBe(410);
    }
    expect(await x.select().from(bookings).where(eq(bookings.ownerId, OWNER))).toEqual(before);
    expect(await x.select().from(leads).where(eq(leads.ownerId, OWNER))).toEqual([]);
    expect(before.map(b => b.id)).toEqual([kept.id]);
  });

  it("venue.update ignores the old connection's settings and stores the rest", async () => {
    const saved = await owner.venue.update({
      tagline: "Tested tagline",
      nbiSyncEnabled: 1, nbiApiKey: "test_key_new", nbiAccountId: "acct_test_2", nbiVenueId: "1234",
      nbiServiceId: "Lunch", nbiSectionId: "section_x", nbiWebhookSecret: "test_secret_new", nbiServiceMappings: "[{\"spaceName\":\"Bar\"}]",
    } as any);
    expect(oldKeysIn(saved)).toEqual([]);
    expect(saved?.tagline).toBe("Tested tagline");
    const [row] = await (await db()).select().from(venueSettings).where(eq(venueSettings.ownerId, OWNER));
    expect(row.tagline).toBe("Tested tagline");
    for (const k of OLD_FIELDS) expect(row[k], k).toEqual(STORED[k]);
    // The older form's own call (only these fields) changes nothing either.
    await owner.venue.update({ nbiSyncEnabled: 0, nbiAccountId: "acct_test_3" } as any);
    const [again] = await (await db()).select().from(venueSettings).where(eq(venueSettings.ownerId, OWNER));
    for (const k of OLD_FIELDS) expect(again[k], k).toEqual(STORED[k]);
  });

  it("venue.upsert ignores them too", async () => {
    const saved = await owner.venue.upsert({ tagline: "Upserted", nbiApiKey: "test_key_upsert", nbiSyncEnabled: 0 } as any);
    expect(oldKeysIn(saved)).toEqual([]);
    const [row] = await (await db()).select().from(venueSettings).where(eq(venueSettings.ownerId, OWNER));
    expect(row.tagline).toBe("Upserted");
    expect(row.nbiApiKey).toBe(STORED.nbiApiKey);
    expect(row.nbiSyncEnabled).toBe(STORED.nbiSyncEnabled);
  });

  it("no venue output carries the old connection's settings: owner, team, staff or someone else", async () => {
    const outputs = [
      await owner.venue.getOwn(),
      await owner.venue.get({}),
      await appRouter.createCaller(ctxFor({ isTeamMember: true })).venue.get({ ownerId: OWNER }),
      await appRouter.createCaller(ctxFor({ isStaff: true })).venue.getOwn(),
      await appRouter.createCaller({ ...ctxFor(), user: null }).venue.get({ ownerId: OWNER }),
    ];
    for (const v of outputs) {
      expect(v).toBeTruthy();
      expect(oldKeysIn(v)).toEqual([]);
      expect(JSON.stringify(v)).not.toMatch(/test_key_old_widget|acct_test_1|whtest0123/);
    }
    expect((outputs[0] as any).name).toBe("Old NBI Test Venue");
  });

  it("its procedures are gone", async () => {
    const procedures = (appRouter as any)._def.procedures;
    for (const p of ["venue.verifyNbi", "venue.listNbiServices", "venue.getNbiWebhookUrl", "venue.regenerateNbiWebhookSecret", "bookings.markNbiSynced", "bookings.clearNbiSync"]) {
      expect(procedures[p], p).toBeUndefined();
    }
    expect(procedures["bookings.pushToNbi"]).toBeDefined();
    await expect((owner.venue as any).getNbiWebhookUrl()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
