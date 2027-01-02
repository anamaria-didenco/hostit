/**
 * What only the platform owner (Bar Franco, ENV.ownerOpenId) gets: the
 * VenueFlowHQ waitlist, its own tools, the default /enquire venue and the
 * report inbox fallback. A venue that signed up itself (role "admin" too)
 * gets none of them. Skipped without DATABASE_URL; cleans up after itself.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, inArray, sql } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { ENV } from "./_core/env";
import { getDb } from "./db";
import { users, venueSettings } from "../drizzle/schema";
import { isPlatformOwner, isPlatformOwnerId, platformOwnerVenue } from "./platformOwner";
import { OLD_PUBLIC_TOOL_URLS, registerToolPages, TOOL_PAGES } from "./toolPages";

const HAS_DB = !!process.env.DATABASE_URL;
const TAG = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
const PLATFORM_OPEN_ID = `platform-owner-test-${TAG}`;
const OTHER_OPEN_ID = `signup-owner-test-${TAG}`;

type Who = { id: number; openId: string };
function ctxFor(user: Who | null, flags: Partial<Pick<TrpcContext, "isTeamMember" | "isStaff" | "loginId">> = {}): TrpcContext {
  return {
    user: user ? {
      id: user.id, openId: user.openId, email: `${user.openId}@example.test`, name: "Test Owner",
      loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as NonNullable<TrpcContext["user"]> : null,
    isTeamMember: flags.isTeamMember ?? false,
    isStaff: flags.isStaff ?? false,
    loginId: flags.loginId ?? null,
    actorName: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  } as TrpcContext;
}

describe("isPlatformOwner()", () => {
  it("matches only the ENV.ownerOpenId account", () => {
    expect(isPlatformOwner({ openId: ENV.ownerOpenId })).toBe(true);
    expect(isPlatformOwner({ openId: "signup-someone" })).toBe(false);
    expect(isPlatformOwner(null)).toBe(false);
    expect(isPlatformOwner({ openId: "" })).toBe(false);
  });
});

describe.skipIf(!HAS_DB)("platform owner only (DB)", () => {
  const prevOwnerOpenId = ENV.ownerOpenId;
  let platform: Who;
  let other: Who;

  beforeAll(async () => {
    ENV.ownerOpenId = PLATFORM_OPEN_ID;
    const db = (await getDb())!;
    const [p] = await db.insert(users).values({ openId: PLATFORM_OPEN_ID, name: "Platform", role: "admin" }).returning();
    const [o] = await db.insert(users).values({ openId: OTHER_OPEN_ID, name: "Other", role: "admin" }).returning();
    platform = { id: p.id, openId: p.openId };
    other = { id: o.id, openId: o.openId };
    // The other venue's row first, so "the first row" would be the wrong one.
    await db.insert(venueSettings).values({ ownerId: other.id, name: "Other Test Venue", slug: `other-venue-${TAG}` });
    await db.insert(venueSettings).values({ ownerId: platform.id, name: "Platform Test Venue", slug: `platform-venue-${TAG}` });
  });

  afterAll(async () => {
    ENV.ownerOpenId = prevOwnerOpenId;
    const db = (await getDb())!;
    await db.delete(venueSettings).where(inArray(venueSettings.ownerId, [platform.id, other.id]));
    await db.delete(users).where(inArray(users.id, [platform.id, other.id]));
  });

  it("auth.me says which workspace is the platform owner's", async () => {
    expect((await appRouter.createCaller(ctxFor(platform)).auth.me()).isPlatformOwner).toBe(true);
    // A team link or extra login runs under the owner's row, so it's the same workspace.
    expect((await appRouter.createCaller(ctxFor(platform, { isTeamMember: true })).auth.me()).isPlatformOwner).toBe(true);
    expect((await appRouter.createCaller(ctxFor(other)).auth.me()).isPlatformOwner).toBe(false);
    expect((await appRouter.createCaller(ctxFor(null)).auth.me()).isPlatformOwner).toBe(false);
  });

  it("auth.me shows the Waitlist tab only to the login waitlist.list accepts", async () => {
    const me = async (who: Who | null, extra: Record<string, unknown> = {}) => (await appRouter.createCaller(ctxFor(who, extra as any)).auth.me()).canSeeWaitlist;
    expect(await me(platform)).toBe(true);
    expect(await me(platform, { loginId: 999 })).toBe(false);
    expect(await me(platform, { isTeamMember: true })).toBe(false);
    expect(await me(platform, { isStaff: true })).toBe(false);
    expect(await me(other)).toBe(false);
  });

  it("the waitlist is the platform owner's own login only, not any role 'admin' venue", async () => {
    await expect(appRouter.createCaller(ctxFor(platform)).waitlist.list()).resolves.toBeInstanceOf(Array);
    await expect(appRouter.createCaller(ctxFor(other)).waitlist.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(ctxFor(platform, { isTeamMember: true })).waitlist.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(ctxFor(platform, { isStaff: true, loginId: 1 })).waitlist.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(ctxFor(platform, { loginId: 1 })).waitlist.list()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("venue.getDefault (plain /enquire and /book) is the platform owner's venue, never the first row", async () => {
    const v = await appRouter.createCaller(ctxFor(null)).venue.getDefault();
    expect(v?.ownerId).toBe(platform.id);
    expect(v?.name).toBe("Platform Test Venue");
    expect((await platformOwnerVenue())?.ownerId).toBe(platform.id);
  });

  it("venue.getDefault is null when the platform owner has no venue", async () => {
    ENV.ownerOpenId = `nobody-${TAG}`;
    try {
      expect(await appRouter.createCaller(ctxFor(null)).venue.getDefault()).toBeNull();
    } finally {
      ENV.ownerOpenId = PLATFORM_OPEN_ID;
    }
  });

  it("isPlatformOwnerId picks the report/deposit env fallback for the platform venue only", async () => {
    expect(await isPlatformOwnerId(platform.id)).toBe(true);
    expect(await isPlatformOwnerId(other.id)).toBe(false);
    expect(await isPlatformOwnerId(null)).toBe(false);
  });

  describe("Bar Franco's tool pages", () => {
    let server: Server;
    let base = "";
    let dir = "";
    const sessions: Record<string, Who> = {};

    beforeAll(async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "vf-tools-"));
      fs.writeFileSync(path.join(dir, "eon-report.html"), "<title>Test End of Night</title>");
      fs.writeFileSync(path.join(dir, "ordering-guide.html"), "<title>Test Ordering Guide</title>");
      sessions.platform = platform;
      sessions.other = other;
      const app = express();
      registerToolPages(app, {
        dir,
        authenticate: async req => {
          const who = sessions[String(req.headers["x-test-session"] ?? "")];
          if (!who) throw new Error("no session");
          return { user: { id: who.id, openId: who.openId } as any };
        },
      });
      app.use((_req, res) => { res.status(200).send("spa"); });
      await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", () => resolve()); });
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it("serves them to the platform owner's workspace, not cached", async () => {
      for (const url of Object.keys(TOOL_PAGES)) {
        const res = await fetch(base + url, { headers: { "x-test-session": "platform" } });
        expect(res.status, url).toBe(200);
        expect(await res.text()).toMatch(/Test (End of Night|Ordering Guide)/);
        expect(res.headers.get("cache-control")).toMatch(/no-store/);
      }
    });

    it("answers 404 to another venue and to no session", async () => {
      for (const url of Object.keys(TOOL_PAGES)) {
        for (const headers of [{ "x-test-session": "other" }, {}]) {
          const res = await fetch(base + url, { headers });
          expect(res.status, url).toBe(404);
          expect(await res.text()).not.toMatch(/Test/);
        }
      }
    });

    it("the old public addresses answer 404 to everyone", async () => {
      for (const url of OLD_PUBLIC_TOOL_URLS) {
        for (const headers of [{ "x-test-session": "platform" }, {}]) {
          const res = await fetch(base + url, { headers });
          expect(res.status, url).toBe(404);
        }
      }
    });
  });

  it("the real pages are no longer public files, and the build copies them", () => {
    const root = path.resolve(import.meta.dirname, "..");
    for (const f of ["eon-report.html", "ordering-guide.html"]) {
      expect(fs.existsSync(path.join(root, "client", "public", f)), f).toBe(false);
      expect(fs.existsSync(path.join(root, "server", "private", f)), f).toBe(true);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    expect(pkg.scripts.build).toContain("server/private dist/private");
    // Drafts are kept in the browser under this key: it must not change.
    expect(fs.readFileSync(path.join(root, "server", "private", "eon-report.html"), "utf8")).toContain("'bf_eon_cashup_v1'");
  });
});

describe.skipIf(!HAS_DB)("venue slugs stay unique", () => {
  const A = 960000 + Math.floor(Math.random() * 9999);
  const B = A + 10000;
  const C = A + 20000;
  const slugA = `slug-a-${TAG}`;
  const slugB = `slug-b-${TAG}`;
  const caller = (id: number) => appRouter.createCaller(ctxFor({ id, openId: `slug-test-${id}` }));

  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({ ownerId: A, name: "Slug A", slug: slugA });
    await db.insert(venueSettings).values({ ownerId: B, name: "Slug B", slug: slugB });
  });
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(venueSettings).where(inArray(venueSettings.ownerId, [A, B, C]));
  });

  it("refuses another venue's slug with a clear message, and saves nothing", async () => {
    const err = await caller(B).venue.update({ slug: slugA }).catch(e => e);
    expect(err).toMatchObject({ code: "CONFLICT" });
    expect(String(err.message)).toContain(`/enquire/${slugA} is already used by another venue`);
    const db = (await getDb())!;
    const [b] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, B));
    expect(b.slug).toBe(slugB);
  });

  it("still normalises and saves a free slug, and re-saving your own is fine", async () => {
    const saved = await caller(B).venue.update({ slug: `  New Slug ${TAG}!! ` });
    expect(saved?.slug).toBe(`new-slug-${TAG}`);
    await expect(caller(B).venue.update({ slug: `new-slug-${TAG}`, tagline: "again" })).resolves.toBeTruthy();
  });

  it("a new settings row gets a slug of its own, not the shared default", async () => {
    await caller(C).venue.update({ tagline: "first save" });
    const db = (await getDb())!;
    const [c] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, C));
    expect(c.slug).toBe(`venue-${C}`);
  });

  it("the database refuses a duplicate slug where migration 0116 added the index", async () => {
    const db = (await getDb())!;
    const idx = await db.execute(sql`select 1 from pg_indexes where indexname = 'venue_settings_slug_unique'`);
    if ((idx as any).rows.length === 0) return; // older duplicates: the index waits
    await expect(db.insert(venueSettings).values({ ownerId: C + 1, name: "Dup", slug: slugA })).rejects.toBeTruthy();
  });
});
