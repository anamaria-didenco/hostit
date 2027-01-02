import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { eq, inArray } from "drizzle-orm";
import { COOKIE_NAME } from "@shared/const";
import { getDb } from "../db";
import { mfaFactors, teamMembers, users } from "../../drizzle/schema";
import { sdk } from "../_core/sdk";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { base32Decode, hotp, stepAt, totpAt } from "./totp";
import { beginSignIn, getFactor, loginSubject, ownerSubject, PENDING_COOKIE, teamSubject, type TwoStepSubject } from "./twoStep";
import { registerTwoStepRoutes } from "./twoStepRoutes";

/**
 * Two-step sign-in end to end over HTTP: a stand-in sign-in route that does
 * what /api/auth/local-login and the team link do after the password (the
 * same beginSignIn), the real /api/auth/two-step endpoints, and a route that
 * checks the session the way every request does. Real database, invented
 * people (@example.test); skipped without DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const TAG = `ts${process.pid}${Math.floor(Math.random() * 1e6)}`;

type Jar = Map<string, string>;
function storeCookies(jar: Jar, res: Response) {
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const i = pair.indexOf("=");
    const name = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    if (!value || /Max-Age=-|Expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(name); else jar.set(name, value);
  }
}
const cookieHeader = (jar: Jar) => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

d("two-step sign-in (HTTP + DB)", () => {
  let server: Server;
  let base = "";
  const ids: Record<string, number> = {};
  const subjects: Record<string, TwoStepSubject> = {};
  const people: Record<string, { session: Record<string, unknown>; ms: number }> = {};
  let now = Date.now();

  async function call(jar: Jar, method: "GET" | "POST", path: string, body?: unknown) {
    const res = await fetch(base + path, {
      method,
      headers: { cookie: cookieHeader(jar), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: "manual",
    });
    storeCookies(jar, res);
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json };
  }
  const signIn = (jar: Jar, who: string) => call(jar, "POST", `/signin/${who}`, {});
  const whoami = (jar: Jar) => call(jar, "GET", "/whoami");

  /** The app's code for a person, from the secret their QR code carried. */
  const codeFor = (secret: string, offsetSteps = 0) => hotp(base32Decode(secret), stepAt(Date.now()) + offsetSteps);

  async function setUp(jar: Jar, who: string) {
    expect((await signIn(jar, who)).json).toMatchObject({ twoStep: "setup" });
    const s = await call(jar, "POST", "/api/auth/two-step/setup", {});
    expect(s.status).toBe(200);
    const firstCode = totpAt(s.json.secret, Date.now());
    const done = await call(jar, "POST", "/api/auth/two-step/confirm", { code: firstCode });
    expect(done.status).toBe(200);
    return { secret: s.json.secret as string, backupCodes: done.json.backupCodes as string[], firstCode };
  }

  beforeAll(async () => {
    const db = (await getDb())!;
    const mk = async (key: string, over: Partial<typeof users.$inferInsert>) => {
      const [u] = await db.insert(users).values({ openId: `${TAG}-${key}`, name: key, email: `${key}-${TAG}@example.test`, loginMethod: "local", role: "admin", ...over }).returning();
      ids[key] = u.id;
      return u;
    };
    const owner = await mk("owner", {});
    const manager = await mk("manager", { workspaceOwnerId: owner.id, passwordHash: "x" });
    const staff = await mk("staff", { workspaceOwnerId: owner.id, passwordHash: "x", isStaff: true, role: "user" });
    const [tm] = await db.insert(teamMembers).values({ ownerId: owner.id, name: "Link Manager", email: `linkmgr-${TAG}@example.test`, role: "manager", accessToken: `${TAG}-m`, isActive: true, createdAt: Date.now() }).returning();
    const [ts] = await db.insert(teamMembers).values({ ownerId: owner.id, name: "Link Staff", email: null, role: "staff", accessToken: `${TAG}-s`, isActive: true, createdAt: Date.now() }).returning();
    ids.teamManager = tm.id; ids.teamStaff = ts.id;
    subjects.owner = ownerSubject(owner);
    subjects.manager = loginSubject(manager, owner.id);
    subjects.staff = loginSubject(staff, owner.id);
    subjects.teamManager = teamSubject(tm);
    subjects.teamStaff = teamSubject(ts);
    const app0 = { appId: "test-app" };
    people.owner = { session: { ...app0, openId: owner.openId, name: "Owner" }, ms: 3600_000 };
    people.manager = { session: { ...app0, openId: owner.openId, name: "Manager", loginId: manager.id }, ms: 3600_000 };
    people.staff = { session: { ...app0, openId: owner.openId, name: "Staff", loginId: staff.id, isStaff: true }, ms: 3600_000 };
    people.teamManager = { session: { ...app0, openId: owner.openId, name: "Link Manager", isTeamMember: true, teamMemberId: tm.id }, ms: 3600_000 };
    people.teamStaff = { session: { ...app0, openId: owner.openId, name: "Link Staff", isTeamMember: true, teamMemberId: ts.id }, ms: 3600_000 };

    const app = express();
    app.use(express.json());
    registerTwoStepRoutes(app);
    app.post("/signin/:who", async (req, res) => {
      const p = people[req.params.who];
      const twoStep = await beginSignIn(req, res, { session: p.session as any, expiresInMs: p.ms, subject: subjects[req.params.who] });
      res.json({ twoStep });
    });
    app.get("/whoami", async (req, res) => {
      try {
        const { user, access } = await sdk.authenticateWithAccess(req);
        res.json({ ok: true, ownerId: user.id, loginId: access.loginId, teamMemberId: access.teamMemberId });
      } catch (e) {
        res.status(403).json({ ok: false, error: (e as Error).message });
      }
    });
    server = await new Promise<Server>(r => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(async () => {
    const db = (await getDb())!;
    await db.delete(mfaFactors).where(eq(mfaFactors.ownerId, ids.owner));
    await db.update(users).set({ sessionsValidAfter: null }).where(inArray(users.id, [ids.owner, ids.manager, ids.staff]));
    await db.update(teamMembers).set({ sessionsValidAfter: null }).where(inArray(teamMembers.id, [ids.teamManager, ids.teamStaff]));
    now = Date.now();
  });

  afterAll(async () => {
    server?.close();
    const db = (await getDb())!;
    await db.delete(mfaFactors).where(eq(mfaFactors.ownerId, ids.owner));
    await db.delete(teamMembers).where(eq(teamMembers.ownerId, ids.owner));
    await db.delete(users).where(inArray(users.id, [ids.owner, ids.manager, ids.staff]));
  });

  it("who must use it: owner, full-access logins and Manager/Admin links; staff may", () => {
    expect(subjects.owner.required).toBe(true);
    expect(subjects.manager.required).toBe(true);
    expect(subjects.teamManager.required).toBe(true);
    expect(subjects.staff.required).toBe(false);
    expect(subjects.teamStaff.required).toBe(false);
  });

  it("the owner's first sign-in sets the app up: no session until the code, then 10 backup codes", async () => {
    const jar: Jar = new Map();
    expect((await signIn(jar, "owner")).json).toEqual({ twoStep: "setup" });
    expect(jar.has(COOKIE_NAME)).toBe(false);
    expect(jar.has(PENDING_COOKIE)).toBe(true);
    // The pending cookie is not a session.
    expect((await whoami(jar)).status).toBe(403);
    expect((await call(jar, "GET", "/api/auth/two-step")).json).toMatchObject({ stage: "setup", account: `owner-${TAG}@example.test`, required: true });
    const s = await call(jar, "POST", "/api/auth/two-step/setup", {});
    expect(s.json.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(s.json.qrSvg).toContain("<svg");
    expect(s.json.otpauthUrl).toContain("issuer=VenueFlow");
    // A wrong code: still no session.
    const wrong = await call(jar, "POST", "/api/auth/two-step/confirm", { code: "000000" === codeFor(s.json.secret) ? "111111" : "000000" });
    expect(wrong.status).toBe(400);
    expect(jar.has(COOKIE_NAME)).toBe(false);
    const ok = await call(jar, "POST", "/api/auth/two-step/confirm", { code: codeFor(s.json.secret) });
    expect(ok.status).toBe(200);
    expect(ok.json.backupCodes).toHaveLength(10);
    expect(ok.json.backupCodes[0]).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(jar.has(COOKIE_NAME)).toBe(true);
    expect(jar.has(PENDING_COOKIE)).toBe(false);
    expect((await whoami(jar)).json).toMatchObject({ ok: true, ownerId: ids.owner });
    // Stored sealed, backup codes only as hashes.
    const f = await getFactor(subjects.owner);
    expect(f!.secretEnc).toMatch(/^v1\./);
    expect(f!.secretEnc).not.toContain(s.json.secret);
    expect(JSON.stringify(f!.backupCodes)).not.toContain(ok.json.backupCodes[0].replace("-", ""));
  });

  it("next time it asks for the code; each code works once; a backup code works once", async () => {
    const { secret, backupCodes, firstCode } = await setUp(new Map(), "owner");
    const jar: Jar = new Map();
    expect((await signIn(jar, "owner")).json).toEqual({ twoStep: "verify" });
    // The setup page can't replace a phone that's set up.
    expect((await call(jar, "POST", "/api/auth/two-step/setup", {})).status).toBe(409);
    // The code used to set up is spent; the next step's code works.
    const spent = await call(jar, "POST", "/api/auth/two-step/verify", { code: firstCode });
    expect(spent.status).toBe(400);
    const next = codeFor(secret, 1);
    expect((await call(jar, "POST", "/api/auth/two-step/verify", { code: next })).status).toBe(200);
    expect((await whoami(jar)).json.ok).toBe(true);
    // The same code again on another browser: refused.
    const jar2: Jar = new Map();
    await signIn(jar2, "owner");
    expect((await call(jar2, "POST", "/api/auth/two-step/verify", { code: next })).status).toBe(400);
    // A backup code, typed loosely, works once.
    const loose = backupCodes[3].toLowerCase().replace("-", " ");
    const b = await call(jar2, "POST", "/api/auth/two-step/verify", { code: loose });
    expect(b.status).toBe(200);
    expect(b.json).toMatchObject({ usedBackupCode: true, backupCodesLeft: 9 });
    const jar3: Jar = new Map();
    await signIn(jar3, "owner");
    expect((await call(jar3, "POST", "/api/auth/two-step/verify", { code: backupCodes[3] })).status).toBe(400);
  });

  it("five wrong codes lock codes out for 15 minutes, even the right one", async () => {
    const { secret } = await setUp(new Map(), "manager");
    const jar: Jar = new Map();
    await signIn(jar, "manager");
    const bad = codeFor(secret) === "123456" ? "654321" : "123456";
    for (let i = 0; i < 4; i++) expect((await call(jar, "POST", "/api/auth/two-step/verify", { code: bad })).status).toBe(400);
    const fifth = await call(jar, "POST", "/api/auth/two-step/verify", { code: bad });
    expect(fifth.status).toBe(429);
    expect(fifth.json.error).toMatch(/Too many wrong codes/);
    const right = await call(jar, "POST", "/api/auth/two-step/verify", { code: codeFor(secret, 1) });
    expect(right.status).toBe(429);
    expect(jar.has(COOKIE_NAME)).toBe(false);
    const f = await getFactor(subjects.manager);
    expect(f!.lockedUntil!.getTime()).toBeGreaterThan(now + 14 * 60_000);
  });

  it("a session from before two-step (no mark) is refused for those who must use it; staff without it carry on", async () => {
    const old = async (who: string) => {
      const token = await sdk.signSession(people[who].session as any, { expiresInMs: 3600_000 });
      const jar: Jar = new Map([[COOKIE_NAME, token]]);
      return (await whoami(jar)).json;
    };
    expect((await old("owner")).ok).toBe(false);
    expect((await old("manager")).ok).toBe(false);
    expect((await old("teamManager")).ok).toBe(false);
    expect((await old("staff")).ok).toBe(true);
    expect((await old("teamStaff")).ok).toBe(true);
  });

  it("staff without it sign straight in; once they turn it on, it's asked for and old sessions end", async () => {
    const jar: Jar = new Map();
    expect((await signIn(jar, "staff")).json).toEqual({ twoStep: null });
    expect((await whoami(jar)).json.ok).toBe(true);
    // Turned on from inside VenueFlow (the router), with this browser kept.
    const ctx = trpcCtx(jar, { loginId: ids.staff, isStaff: true });
    const caller = appRouter.createCaller(ctx.ctx);
    const begun = await caller.twoStep.begin();
    const fin = await caller.twoStep.finish({ code: totpAt(begun!.secret, Date.now()) });
    expect(fin!.backupCodes).toHaveLength(10);
    // This browser got a fresh session with the mark.
    const fresh = ctx.cookies.get(COOKIE_NAME)!;
    expect((await whoami(new Map([[COOKIE_NAME, fresh]]))).json.ok).toBe(true);
    // The session from before (no mark) is now refused.
    expect((await whoami(jar)).json.ok).toBe(false);
    // And signing in asks for the code.
    expect((await signIn(new Map(), "staff")).json).toEqual({ twoStep: "verify" });
    // Required people can't turn it off; staff can, with a code.
    await expect(caller.twoStep.turnOff({ code: totpAt(begun!.secret, Date.now() + 30_000) })).resolves.toMatchObject({ success: true });
    expect(await getFactor(subjects.staff)).toBeNull();
  });

  it("a Manager team link must set it up before its session is issued", async () => {
    const jar: Jar = new Map();
    expect((await signIn(jar, "teamManager")).json).toEqual({ twoStep: "setup" });
    expect((await call(jar, "GET", "/api/auth/two-step")).json).toMatchObject({ stage: "setup", account: `linkmgr-${TAG}@example.test` });
    const s = await call(jar, "POST", "/api/auth/two-step/setup", {});
    expect((await call(jar, "POST", "/api/auth/two-step/confirm", { code: codeFor(s.json.secret) })).status).toBe(200);
    expect((await whoami(jar)).json).toMatchObject({ ok: true, teamMemberId: ids.teamManager });
  });

  it("sign out everywhere ends other sessions and keeps this one; the owner's reset ends a manager's", async () => {
    const a = await setUp(new Map(), "owner");
    const jarA: Jar = new Map(), jarB: Jar = new Map();
    await signIn(jarA, "owner");
    await call(jarA, "POST", "/api/auth/two-step/verify", { code: codeFor(a.secret, 1) });
    await signIn(jarB, "owner");
    await call(jarB, "POST", "/api/auth/two-step/verify", { code: a.backupCodes[0] });
    expect((await whoami(jarA)).json.ok && (await whoami(jarB)).json.ok).toBe(true);
    // Sessions signed in the same second as the sign-out would survive it.
    await new Promise(r => setTimeout(r, 1100));
    const ctx = trpcCtx(jarA, {});
    await appRouter.createCaller(ctx.ctx).twoStep.signOutEverywhere();
    expect((await whoami(new Map([[COOKIE_NAME, ctx.cookies.get(COOKIE_NAME)!]]))).json.ok).toBe(true);
    expect((await whoami(jarB)).json.ok).toBe(false);
    expect((await whoami(jarA)).json.ok).toBe(false);

    // The manager sets up and signs in; the owner resets them.
    const m = await setUp(new Map(), "manager");
    const jarM: Jar = new Map();
    await signIn(jarM, "manager");
    await call(jarM, "POST", "/api/auth/two-step/verify", { code: codeFor(m.secret, 1) });
    expect((await whoami(jarM)).json.ok).toBe(true);
    await new Promise(r => setTimeout(r, 1100));
    const owner = appRouter.createCaller(trpcCtx(new Map(), {}).ctx);
    expect(await owner.twoStep.people()).toEqual(expect.arrayContaining([{ kind: "login", id: ids.manager }]));
    await owner.twoStep.resetFor({ kind: "login", id: ids.manager });
    expect((await whoami(jarM)).json.ok).toBe(false);
    expect((await signIn(new Map(), "manager")).json).toEqual({ twoStep: "setup" });
    // Not someone else's login.
    await expect(owner.twoStep.resetFor({ kind: "login", id: ids.owner })).rejects.toThrow(/not found/i);
  });

  it("moving to a new phone needs a code from the current one", async () => {
    const a = await setUp(new Map(), "owner");
    const ctx = trpcCtx(new Map(), {});
    const caller = appRouter.createCaller(ctx.ctx);
    const begun = await caller.twoStep.begin();
    await expect(caller.twoStep.finish({ code: totpAt(begun!.secret, Date.now()) })).rejects.toThrow(/current app/);
    await caller.twoStep.finish({ code: totpAt(begun!.secret, Date.now()), currentCode: codeFor(a.secret, 1) });
    // The old phone's codes no longer work; the new one's do.
    const jar: Jar = new Map();
    await signIn(jar, "owner");
    expect((await call(jar, "POST", "/api/auth/two-step/verify", { code: codeFor(a.secret, 1) })).status).toBe(400);
    expect((await call(jar, "POST", "/api/auth/two-step/verify", { code: codeFor(begun!.secret, 1) })).status).toBe(200);
    // Status for the menu.
    expect(await caller.twoStep.status()).toMatchObject({ on: true, required: true, backupCodesLeft: 10 });
  });

  it("the endpoints want JSON and the pending cookie", async () => {
    const jar: Jar = new Map();
    expect((await call(jar, "GET", "/api/auth/two-step")).status).toBe(401);
    await signIn(jar, "owner");
    const form = await fetch(`${base}/api/auth/two-step/verify`, { method: "POST", headers: { cookie: cookieHeader(jar), "content-type": "application/x-www-form-urlencoded" }, body: "code=123456" });
    expect(form.status).toBe(415);
    // A pending cookie made with another secret is ignored. This changes the
    // signature's first character: the low bits of its last one are padding,
    // so changing A to B there could leave the signature as it was (the test
    // then failed about one run in 16).
    const real = jar.get(PENDING_COOKIE)!;
    const sigAt = real.lastIndexOf(".") + 1;
    const forged: Jar = new Map([[PENDING_COOKIE, real.slice(0, sigAt) + (real[sigAt] === "A" ? "B" : "A") + real.slice(sigAt + 1)]]);
    expect((await call(forged, "GET", "/api/auth/two-step")).status).toBe(401);
  });

  /** A tRPC context for the owner's workspace with this browser's cookies;
   *  cookies it sets are collected. */
  function trpcCtx(jar: Jar, access: { loginId?: number; isStaff?: boolean }) {
    const cookies = new Map<string, string>();
    const owner = { id: ids.owner, openId: `${TAG}-owner`, name: "owner", email: `owner-${TAG}@example.test`, role: "admin" } as any;
    const ctx: TrpcContext = {
      user: owner, isTeamMember: false, isStaff: !!access.isStaff, actorName: null, loginId: access.loginId ?? null, teamMemberId: null, teamRole: null,
      req: { protocol: "http", headers: { cookie: cookieHeader(jar) }, get: () => undefined } as unknown as TrpcContext["req"],
      res: {
        cookie: (name: string, value: string) => { cookies.set(name, value); },
        clearCookie: (name: string) => { cookies.delete(name); },
      } as unknown as TrpcContext["res"],
    };
    return { ctx, cookies };
  }
});
