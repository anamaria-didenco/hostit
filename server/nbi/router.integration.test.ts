import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { appRouter } from "../routers";
import { userFacingMessage } from "../_core/trpc";
import type { TrpcContext } from "../_core/context";
import { getDb } from "../db";
import { eventSpaces, nbiAreaMappings, nbiConnections, nbiLinks, nbiQueue, nbiSyncLog, venueNotifications, venueSettings } from "../../drizzle/schema";
import { __setNbiLimiterForTests, __setNbiTransportForTests } from "./connection";
import { createFakeNbi, demoVenue, DEMO_KEY, DEMO_KEY_NO_WEBHOOKS, DEMO_VENUE_ID, type FakeNbi } from "./testing/fakeNbi";
import type { NbiTransport } from "./platformClient";
import { AREAS_VENUE_CHANGED, CHANGED_WHILE_CHECKING, LIVE_NEEDS_CONFIRM, NBI_OWNER_ONLY } from "./router";

/**
 * nbi.* against a real database and the in-process fake Now Book It.
 * Throwaway owner ids; skipped without DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 973000 + Math.floor(Math.random() * 9999);
const OTHER_OWNER = OWNER + 20000;

const user = (id: number) => ({
  id, openId: `nbi-test-${id}`, email: "owner@example.test", name: "Owner", loginMethod: "local", role: "admin",
  createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
}) as any;

function ctx(over: Partial<TrpcContext> = {}, id = OWNER): TrpcContext {
  return {
    user: user(id), isTeamMember: false, isStaff: false, actorName: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
    ...over,
  };
}

d("Now Book It connection settings (DB + fake Now Book It)", () => {
  const owner = appRouter.createCaller(ctx());
  const team = appRouter.createCaller(ctx({ isTeamMember: true, teamRole: "manager", teamMemberId: 1, actorName: "Manager" }));
  const staff = appRouter.createCaller(ctx({ isStaff: true, actorName: "Staff" }));
  let fake: FakeNbi;
  const space: Record<string, number> = {};
  let otherOwnersSpace = 0;

  beforeAll(async () => {
    vi.stubEnv("NBI_PLATFORM_BASE_URL", "http://127.0.0.1:5491");
    __setNbiLimiterForTests(null);
    const db = (await getDb())!;
    await db.insert(venueSettings).values({
      ownerId: OWNER, name: "NBI Test Venue", slug: `nbi-test-${OWNER}`, bufferTime: "45 minutes", timezone: "Pacific/Auckland",
    });
    for (const [name, isActive] of [["Restaurant", true], ["Courtyard Garden", true], ["Function Room", true], ["Old Bar", false]] as const) {
      const [row] = await db.insert(eventSpaces).values({ ownerId: OWNER, name, isActive, maxCapacity: 40 }).returning();
      space[name] = row.id;
    }
    const [other] = await db.insert(eventSpaces).values({ ownerId: OTHER_OWNER, name: "Someone else's room" }).returning();
    otherOwnersSpace = other.id;
  });

  beforeEach(() => {
    fake = createFakeNbi();
    __setNbiTransportForTests(fake.fetch);
  });

  afterAll(async () => {
    __setNbiTransportForTests(null);
    __setNbiLimiterForTests(undefined);
    vi.unstubAllEnvs();
    const db = (await getDb())!;
    for (const id of [OWNER, OTHER_OWNER]) {
      await db.delete(nbiAreaMappings).where(eq(nbiAreaMappings.ownerId, id));
      await db.delete(nbiConnections).where(eq(nbiConnections.ownerId, id));
      await db.delete(eventSpaces).where(eq(eventSpaces.ownerId, id));
      await db.delete(venueSettings).where(eq(venueSettings.ownerId, id));
    }
  });

  const dbRow = async () => (await (await getDb())!.select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER)))[0];
  // As the Areas card saves: with the venue and system it loaded the rows for.
  const saveAreas = async (input: Omit<Parameters<typeof owner.nbi.saveMappings>[0], "expectedConnectionKey">) =>
    owner.nbi.saveMappings({ expectedConnectionKey: (await owner.nbi.listAreas()).connectionKey, ...input });

  it("is owner only: team-link and staff sessions are refused for reads and changes", async () => {
    const calls = (c: typeof owner) => [
      c.nbi.getConnection(), c.nbi.listAreas(),
      c.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" }), c.nbi.removeKey(),
      c.nbi.testConnection(), c.nbi.refreshAreas(), c.nbi.saveMappings({ expectedConnectionKey: null, rows: [] }),
      c.nbi.setOptions({ confirmedStatusId: null }), c.nbi.setMode({ mode: "off" }), c.nbi.deleteConnection(),
    ];
    for (const p of calls(team)) await expect(p).rejects.toMatchObject({ code: "FORBIDDEN", message: NBI_OWNER_ONLY });
    for (const p of calls(staff)) await expect(p).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await dbRow()).toBeUndefined();
    expect(fake.requests).toEqual([]);
  });

  it("starts off, with nothing saved", async () => {
    expect(await owner.nbi.getConnection()).toMatchObject({
      mode: "off", env: "production", venueId: null, keySaved: false, apiKeyLast4: null, status: "not_set", localTestServer: true, canReachNbi: true, canStoreKeys: true,
    });
  });

  it("needs a key the first time", async () => {
    await expect(owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, env: "uat" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Paste your Now Book It API key." });
    await expect(owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: "has spaces in it", env: "uat" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(owner.nbi.saveKey({ venueId: "12 34", apiKey: DEMO_KEY, env: "uat" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // "." and ".." would send the key to another address on Now Book It.
    for (const venueId of [".", "..", ".hidden"]) {
      await expect(owner.nbi.saveKey({ venueId, apiKey: DEMO_KEY, env: "uat" }), venueId).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    // A pasted key that's far too long is named in plain words (the words
    // the browser gets, from the error formatter).
    const tooLong = await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: `test_key_${"x".repeat(600)}`, env: "uat" }).catch(e => e);
    expect(tooLong).toMatchObject({ code: "BAD_REQUEST" });
    expect(userFacingMessage(tooLong)).toBe("API key is too long (500 characters at most).");
  });

  it("stores the key encrypted, shows only its last 4 characters, and never returns it", async () => {
    const view = await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: `  ${DEMO_KEY}  `, env: "uat" });
    expect(view).toMatchObject({ keySaved: true, apiKeyLast4: DEMO_KEY.slice(-4), venueId: DEMO_VENUE_ID, env: "uat", status: "untested" });
    expect(JSON.stringify(view)).not.toContain(DEMO_KEY);
    expect(JSON.stringify(await owner.nbi.getConnection())).not.toContain(DEMO_KEY);
    const row = await dbRow();
    expect(row.apiKeyEnc).toMatch(/^v1\.[aj]\./);
    expect(row.apiKeyEnc).not.toContain(DEMO_KEY);
    expect(JSON.stringify(row)).not.toContain(DEMO_KEY);
    expect(row.apiKeySetAt).toBeInstanceOf(Date);
    // Saving a key talks to nobody.
    expect(fake.requests).toEqual([]);
  });

  it("tests the connection: statuses, tags and an availability check, and says updates aren't on yet", async () => {
    const r = await owner.nbi.testConnection();
    expect(r).toMatchObject({ ok: true, status: "ok" });
    expect(r.message).toMatch(/^Connected to Now Book It \(a local test copy\) for venue 1001\. Found 8 booking statuses and 4 tags\.$/);
    expect(r.connection).toMatchObject({
      status: "ok", webhooksStatus: "off", suggestedConfirmedStatusId: "status_confirmed",
    });
    expect(r.connection.webhooksMessage).toMatch(/hasn't switched updates on yet/);
    expect(r.connection.statuses.map(s => s.id)).toContain("status_function_confirmed");
    expect(r.connection.tags.map(t => t.name)).toEqual(["Function", "Birthday", "Nut allergy", "VIP"]);
    expect(r.connection.lastTestedAt).toBeInstanceOf(Date);
    expect(fake.requests.map(q => q.path.replace(/^.*\/venue\/1001/, "").replace(/^\/api\/comms/, "comms"))).toEqual([
      "/reservation-statuses", "/tags", "/availability", "comms/webhooks/events",
    ]);
    expect(fake.requests.every(q => q.auth === "bearer")).toBe(true);
    expect(fake.writes()).toEqual([]);
  });

  it("on a copy of VenueFlow that may not contact Now Book It, the test says so and nothing is sent", async () => {
    // A local or test server: NODE_ENV may be production, but RENDER isn't set.
    vi.stubEnv("NBI_PLATFORM_BASE_URL", "");
    vi.stubEnv("RENDER", "");
    vi.stubEnv("NBI_ALLOW_REAL_HOSTS", "");
    try {
      expect(await owner.nbi.getConnection()).toMatchObject({ localTestServer: false, canReachNbi: false, reachProblem: "real_hosts_refused" });
      const r = await owner.nbi.testConnection();
      expect(r).toMatchObject({ ok: false, status: "error" });
      expect(r.message).toMatch(/isn't allowed to contact Now Book It/);
      expect((await owner.nbi.refreshAreas()).ok).toBe(false);
      expect(fake.requests).toEqual([]);
      // An override that isn't on this computer doesn't count as a local test copy.
      vi.stubEnv("NBI_PLATFORM_BASE_URL", "https://example.test");
      expect(await owner.nbi.getConnection()).toMatchObject({ localTestServer: false, canReachNbi: false, reachProblem: "bad_override" });
      // On the hosted server too: the card names the setting, not "only the live server can".
      vi.stubEnv("RENDER", "true");
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NBI_PLATFORM_BASE_URL", "https://platform.uat.nowbookit.com");
      expect(await owner.nbi.getConnection()).toMatchObject({ localTestServer: false, canReachNbi: false, reachProblem: "bad_override" });
      expect(fake.requests).toEqual([]);
    } finally {
      vi.stubEnv("RENDER", "");
      vi.stubEnv("NODE_ENV", "test");
      vi.stubEnv("NBI_PLATFORM_BASE_URL", "http://127.0.0.1:5491");
    }
    expect(await owner.nbi.getConnection()).toMatchObject({ localTestServer: true, canReachNbi: true, reachProblem: null });
  });

  it("reports updates switched on, or a key without that permission", async () => {
    fake.setWebhooksEnabled(true);
    expect((await owner.nbi.testConnection()).connection.webhooksStatus).toBe("on");
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY_NO_WEBHOOKS, env: "uat" });
    const r = await owner.nbi.testConnection();
    expect(r.ok).toBe(true);
    expect(r.connection.webhooksStatus).toBe("no_permission");
    expect(r.connection.webhooksMessage).toMatch(/isn't allowed to manage updates \(webhooks\)/);
  });

  it("a key Now Book It refuses is reported in plain words", async () => {
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: "test_key_wrong_9999", env: "uat" });
    const r = await owner.nbi.testConnection();
    expect(r).toMatchObject({ ok: false, status: "auth_failed" });
    expect(r.message).toMatch(/didn't accept this key for venue 1001/);
    expect(r.connection).toMatchObject({ status: "auth_failed", apiKeyLast4: "9999" });
    expect(fake.requests).toHaveLength(1);
  });

  it("checks from tomorrow, so a VenueFlow time zone behind Now Book It's doesn't fail the test", async () => {
    // Honolulu is nearly a day behind the fake venue's Auckland: its today
    // is Auckland's yesterday, which Now Book It refuses as in the past.
    const db = (await getDb())!;
    await db.update(venueSettings).set({ timezone: "Pacific/Honolulu" }).where(eq(venueSettings.ownerId, OWNER));
    try {
      await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
      expect(await owner.nbi.testConnection()).toMatchObject({ ok: true });
      const honoluluTomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA", { timeZone: "Pacific/Honolulu" });
      expect(fake.requests.find(q => q.path.endsWith("/availability"))!.query.startDate).toBe(honoluluTomorrow);
      expect((await owner.nbi.refreshAreas()).ok).toBe(true);
    } finally {
      await db.update(venueSettings).set({ timezone: "Pacific/Auckland" }).where(eq(venueSettings.ownerId, OWNER));
    }
  });

  it("an unknown venue, and Now Book It being down, are told apart", async () => {
    fake.keys.push({ key: "test_key_ghost_4040", venueId: "4040", permissions: ["reservations"] });
    await owner.nbi.saveKey({ venueId: "4040", apiKey: "test_key_ghost_4040", env: "uat" });
    expect(await owner.nbi.testConnection()).toMatchObject({ ok: false, status: "not_found" });
    fake.failNext({ status: 503 });
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    const down = await owner.nbi.testConnection();
    expect(down).toMatchObject({ ok: false, status: "error" });
    expect(down.message).toMatch(/problem on their side/);
  });

  it("a long refusal from Now Book It is saved and shown, not lost to a database error", async () => {
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    fake.failNext({ status: 400, pathIncludes: "/reservation-statuses", body: { code: "ValidationError", message: "Refused. ".repeat(60), requestId: "req-long-1" } });
    const r = await owner.nbi.testConnection();
    expect(r).toMatchObject({ ok: false, status: "error" });
    expect(r.message).toMatch(/^Now Book It refused the check: Refused\./);
    expect(r.message).toMatch(/\(Now Book It reference req-long-1\)\.$/);
    expect((await dbRow()).statusMessage).toBe(r.message);
  });

  it("a saved key that can't be read any more asks the owner to paste it again, without crashing", async () => {
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    const db = (await getDb())!;
    const row = await dbRow();
    // As if the server's secret changed: the stored value no longer opens.
    const parts = row.apiKeyEnc!.split(".");
    parts[4] = Buffer.from("garbage-garbage").toString("base64url");
    await db.update(nbiConnections).set({ apiKeyEnc: parts.join(".") }).where(eq(nbiConnections.ownerId, OWNER));
    const view = await owner.nbi.getConnection();
    expect(view).toMatchObject({ status: "key_unreadable", statusMessage: "VenueFlow can't read your saved key any more. Paste it again.", keySaved: true });
    expect(await owner.nbi.testConnection()).toMatchObject({ ok: false, status: "key_unreadable" });
    await expect(owner.nbi.setMode({ mode: "preview" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(fake.requests).toEqual([]);
    // Pasting it again fixes it.
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    expect((await owner.nbi.testConnection()).ok).toBe(true);
  });

  it("finds the venue's areas over the next 12 weeks and on recent bookings", async () => {
    const r = await owner.nbi.refreshAreas();
    expect(r).toMatchObject({ ok: true, sectionCount: 4, serviceCount: 3 });
    expect(r.message).toBe("Found 4 areas and 3 services in the next 12 weeks and on recent bookings.");
    const areas = await owner.nbi.listAreas();
    expect(areas.sections.map(s => s.sectionName)).toEqual(["Bar Leaners", "Courtyard", "Main Dining", "Private Room"]);
    expect(areas.sections.find(s => s.sectionId === "section_main")!.serviceDays!.service_dinner).toEqual([0, 2, 3, 4, 5, 6]);
    expect(areas.bookingsRead).toBe(true);
    expect(areas.spaces.map(s => s.name)).toEqual(["Courtyard Garden", "Function Room", "Restaurant"]); // active only
    expect(areas.defaultBufferMinutes).toBe(45);
    expect(areas.catalogFetchedAt).toBeInstanceOf(Date);
    expect(fake.requests.filter(q => q.path.endsWith("/availability")).map(q => q.query.partySize)).toEqual(["2", "2", "2", "2", "2", "2", "1", "1"]);
    expect(fake.writes()).toEqual([]);
  });

  it("a later scan drops an area that's gone, but keeps one a space uses, and says so", async () => {
    await owner.nbi.refreshAreas();
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: "section_private", serviceId: null, keepClear: false, setupMinutes: 0, packdownMinutes: 0 }] });
    // The bar and the private room close in Now Book It.
    const v = fake.venue()!;
    v.sections = v.sections.filter(s => s.id !== "section_bar" && s.id !== "section_private");
    const r = await owner.nbi.refreshAreas();
    expect(r.message).toBe("Found 2 areas and 2 services in the next 12 weeks and on recent bookings. 1 area no longer in Now Book It was taken off the list. 1 area your spaces use wasn't seen: check it below.");
    const areas = await owner.nbi.listAreas();
    expect(areas.sections.map(s => s.sectionName)).toEqual(["Courtyard", "Main Dining", "Private Room"]);
    const priv = areas.sections.find(s => s.sectionId === "section_private")!;
    expect(new Date(priv.lastSeenAt).getTime()).toBeLessThan(new Date(areas.catalogFetchedAt!).getTime());
    expect(fake.writes()).toEqual([]);
  });

  it("saves and loads the area for each space, including one entered by hand", async () => {
    await saveAreas({ rows: [
      { spaceId: space["Restaurant"], sectionId: "section_main", serviceId: "service_dinner", keepClear: true, setupMinutes: 30, packdownMinutes: 15 },
      { spaceId: space["Function Room"], sectionId: "section_mezzanine", serviceId: null, keepClear: false, setupMinutes: 60, packdownMinutes: 60 },
      { spaceId: space["Courtyard Garden"], sectionId: null },
    ] });
    let areas = await owner.nbi.listAreas();
    const bySpace = Object.fromEntries(areas.mappings.map(m => [m.spaceName, m]));
    expect(Object.keys(bySpace).sort()).toEqual(["Function Room", "Restaurant"]);
    expect(bySpace["Restaurant"]).toMatchObject({
      sectionId: "section_main", sectionName: "Main Dining", serviceId: "service_dinner", serviceName: "Dinner",
      keepClear: true, setupMinutes: 30, packdownMinutes: 15, includeDiaryOnlyTables: true,
    });
    // Extra time only counts with Keep clear: saved as 0 without it.
    expect(bySpace["Function Room"]).toMatchObject({
      sectionId: "section_mezzanine", sectionName: null, serviceId: null, keepClear: false, setupMinutes: 0, packdownMinutes: 0, stale: false,
    });
    expect(bySpace["Restaurant"]).toMatchObject({ stale: false, chosenFor: { env: "uat", venueId: DEMO_VENUE_ID } });
    const stamped = await (await getDb())!.select().from(nbiAreaMappings).where(eq(nbiAreaMappings.ownerId, OWNER));
    expect(stamped.map(m => m.connectionKey)).toEqual(["uat:1001", "uat:1001"]);

    // Changing one space leaves the others alone.
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: null }] });
    areas = await owner.nbi.listAreas();
    expect(areas.mappings.map(m => m.spaceName)).toEqual(["Function Room"]);
    expect(fake.writes()).toEqual([]);
  });

  it("needs a saved venue before areas can be chosen", async () => {
    const other = appRouter.createCaller(ctx({}, OTHER_OWNER));
    await expect(other.nbi.saveMappings({ expectedConnectionKey: null, rows: [{ spaceId: otherOwnersSpace, sectionId: "section_main" }] }))
      .rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await (await getDb())!.select().from(nbiAreaMappings).where(eq(nbiAreaMappings.ownerId, OTHER_OWNER))).toEqual([]);
  });

  it("refuses another owner's space, a space listed twice, and silly minutes", async () => {
    await expect(saveAreas({ rows: [{ spaceId: otherOwnersSpace, sectionId: "section_main" }] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: "a" }, { spaceId: space["Restaurant"], sectionId: "b" }] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", message: "Each space can only be listed once." });
    await expect(saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: "section_main", setupMinutes: 9999 }] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: "has a space" }] }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    const db = (await getDb())!;
    const other = await db.select().from(nbiAreaMappings).where(and(eq(nbiAreaMappings.ownerId, OWNER), eq(nbiAreaMappings.spaceId, otherOwnersSpace)));
    expect(other).toEqual([]);
  });

  it("keeps the confirmed status and function tag the owner picks, from Now Book It's own list", async () => {
    const v = await owner.nbi.setOptions({ confirmedStatusId: "status_function_confirmed", functionTagId: "tag_function" });
    expect(v).toMatchObject({ confirmedStatusId: "status_function_confirmed", functionTagId: "tag_function" });
    await expect(owner.nbi.setOptions({ confirmedStatusId: "status_made_up" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Only statuses that mean confirmed (code C): not cancelled, no-show,
    // seated, finished or unconfirmed.
    for (const id of ["status_cancelled", "status_no_show", "status_seated_main", "status_finished", "status_unconfirmed"]) {
      await expect(owner.nbi.setOptions({ confirmedStatusId: id }), id).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Pick a status that means confirmed." });
    }
    expect((await dbRow()).confirmedStatusId).toBe("status_function_confirmed");
    await expect(owner.nbi.setOptions({ functionTagId: "tag_made_up" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await owner.nbi.setOptions({ functionTagId: null })).toMatchObject({ functionTagId: null, confirmedStatusId: "status_function_confirmed", confirmedStatusProblem: null });
  });

  it("says when the chosen status has gone from Now Book It, or no longer means confirmed", async () => {
    const db = (await getDb())!;
    const row = await dbRow();
    const catalog = row.catalog as { statuses: { id: string; code: string | null }[] };
    // Now Book It renamed its statuses: the chosen one is gone.
    const without = { ...catalog, statuses: catalog.statuses.filter(s => s.id !== "status_function_confirmed") };
    await db.update(nbiConnections).set({ catalog: without }).where(eq(nbiConnections.ownerId, OWNER));
    expect(await owner.nbi.getConnection()).toMatchObject({ confirmedStatusId: "status_function_confirmed", confirmedStatusProblem: "missing" });
    // It's there, but now means seated.
    const changed = { ...catalog, statuses: catalog.statuses.map(s => (s.id === "status_function_confirmed" ? { ...s, code: "S" } : s)) };
    await db.update(nbiConnections).set({ catalog: changed }).where(eq(nbiConnections.ownerId, OWNER));
    expect(await owner.nbi.getConnection()).toMatchObject({ confirmedStatusProblem: "not_confirmed" });
    await db.update(nbiConnections).set({ catalog }).where(eq(nbiConnections.ownerId, OWNER));
    expect(await owner.nbi.getConnection()).toMatchObject({ confirmedStatusProblem: null });
  });

  it("turns Preview only on after a good test; sending for real needs the owner's confirmation", async () => {
    await expect(owner.nbi.setMode({ mode: "live" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: LIVE_NEEDS_CONFIRM });
    await expect(owner.nbi.setMode({ mode: "live", confirmLive: false })).rejects.toMatchObject({ code: "BAD_REQUEST", message: LIVE_NEEDS_CONFIRM });
    expect((await dbRow()).mode).not.toBe("live");
    expect(await owner.nbi.setMode({ mode: "preview" })).toMatchObject({ mode: "preview" });
    expect(await owner.nbi.setMode({ mode: "off" })).toMatchObject({ mode: "off" });
    // A key that hasn't passed a test can't go to preview.
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: "test_key_wrong_9999", env: "uat" });
    await expect(owner.nbi.setMode({ mode: "preview" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect((await dbRow()).mode).toBe("off");
  });

  it("replacing the key keeps the venue's areas; changing the venue clears them, turns it off, and marks area choices to check", async () => {
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    await owner.nbi.testConnection();
    await owner.nbi.refreshAreas();
    await owner.nbi.setOptions({ confirmedStatusId: "status_confirmed" });
    await owner.nbi.setMode({ mode: "preview" });
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: "section_main", keepClear: true, setupMinutes: 30, packdownMinutes: 30 }] });
    // Fix only the system without re-pasting the key.
    const moved = await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, env: "production" });
    expect(moved).toMatchObject({ env: "production", keySaved: true, mode: "off", status: "untested", confirmedStatusId: null, statuses: [] });
    let areas = await owner.nbi.listAreas();
    expect(areas.sections).toEqual([]);
    // Area choices are kept, but marked as chosen for the test system's
    // venue 1001, not the live one: they're shown to check and never sent.
    const stale = Object.fromEntries(areas.mappings.map(m => [m.spaceName, m]));
    expect(Object.keys(stale).sort()).toEqual(["Function Room", "Restaurant"]);
    expect(stale["Restaurant"]).toMatchObject({ sectionId: "section_main", sectionName: "Main Dining", stale: true, chosenFor: { env: "uat", venueId: DEMO_VENUE_ID } });
    expect(stale["Function Room"]).toMatchObject({ stale: true });

    // Saving another space leaves the unchecked choices alone.
    await saveAreas({ rows: [{ spaceId: space["Courtyard Garden"], sectionId: "section_courtyard" }] });
    areas = await owner.nbi.listAreas();
    expect(Object.fromEntries(areas.mappings.map(m => [m.spaceName, m.stale]))).toEqual({ "Courtyard Garden": false, "Function Room": true, "Restaurant": true });
    expect(areas.mappings.find(m => m.spaceName === "Courtyard Garden")!.chosenFor).toEqual({ env: "production", venueId: DEMO_VENUE_ID });

    // Back to the test system: its choices are current again, and the live
    // system's one is now the one to check.
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, env: "uat" });
    areas = await owner.nbi.listAreas();
    expect(Object.fromEntries(areas.mappings.map(m => [m.spaceName, m.stale]))).toEqual({ "Courtyard Garden": true, "Function Room": false, "Restaurant": false });

    // Saving a space again makes it this venue's. A name chosen earlier for
    // this venue is kept even though the area list was cleared.
    await saveAreas({ rows: [
      { spaceId: space["Restaurant"], sectionId: "section_main", keepClear: true },
      { spaceId: space["Courtyard Garden"], sectionId: "section_courtyard" },
    ] });
    areas = await owner.nbi.listAreas();
    expect(areas.mappings.every(m => !m.stale)).toBe(true);
    expect(areas.mappings.find(m => m.spaceName === "Restaurant")).toMatchObject({ sectionName: "Main Dining" });
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: null }, { spaceId: space["Courtyard Garden"], sectionId: null }] });
  });

  it("areas loaded before a venue or system change aren't saved for the new one", async () => {
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    await owner.nbi.refreshAreas();
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: "section_main", keepClear: true, setupMinutes: 30, packdownMinutes: 30 }] });
    // What the Areas card loaded while the owner edits.
    const loaded = await owner.nbi.listAreas();
    expect(loaded.connectionKey).toBe("uat:1001");
    // The owner changes the system above and confirms, then presses "Save
    // areas" with the rows (and the key) the card had.
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, env: "production" });
    const stale = { expectedConnectionKey: loaded.connectionKey, rows: [
      { spaceId: space["Restaurant"], sectionId: "section_main", keepClear: true, setupMinutes: 45, packdownMinutes: 30 },
      { spaceId: space["Courtyard Garden"], sectionId: "section_courtyard" },
    ] };
    await expect(owner.nbi.saveMappings(stale)).rejects.toMatchObject({ code: "CONFLICT", message: AREAS_VENUE_CHANGED });
    // Nothing was stamped for the live system: the choice still waits to be checked.
    const after = await owner.nbi.listAreas();
    expect(after.connectionKey).toBe("production:1001");
    expect(after.mappings.find(m => m.spaceName === "Restaurant")).toMatchObject({ setupMinutes: 30, stale: true, chosenFor: { env: "uat", venueId: DEMO_VENUE_ID } });
    expect(after.mappings.find(m => m.spaceName === "Courtyard Garden")).toBeUndefined();
    // A card that never loaded a venue can't save either.
    await expect(owner.nbi.saveMappings({ ...stale, expectedConnectionKey: null })).rejects.toMatchObject({ code: "CONFLICT" });
    // Loaded again for the live system, the owner's check is saved.
    await owner.nbi.saveMappings({ expectedConnectionKey: after.connectionKey, rows: [{ spaceId: space["Restaurant"], sectionId: "section_main" }] });
    expect((await owner.nbi.listAreas()).mappings.find(m => m.spaceName === "Restaurant")).toMatchObject({ stale: false, chosenFor: { env: "production", venueId: DEMO_VENUE_ID } });
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, env: "uat" });
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: null }] });
  });

  it("keeping an area chosen for another system keeps its name", async () => {
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    await owner.nbi.refreshAreas();
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: "section_main", serviceId: "service_dinner" }] });
    // Same venue on the live system: the list is empty, and the choice shows
    // as "Main Dining (chosen earlier)" to check.
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, env: "production" });
    const restaurant = async () => (await owner.nbi.listAreas()).mappings.find(m => m.spaceName === "Restaurant");
    expect(await restaurant()).toMatchObject({ sectionName: "Main Dining", serviceName: "Dinner", stale: true });
    // "Keep this area", then "Save areas": the row goes as it was.
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: "section_main", serviceId: "service_dinner" }] });
    expect(await restaurant()).toMatchObject({
      sectionId: "section_main", sectionName: "Main Dining", serviceName: "Dinner", stale: false, chosenFor: { env: "production", venueId: DEMO_VENUE_ID },
    });
    // Another area typed by hand has no name to carry over.
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: "section_terrace", serviceId: "service_dinner" }] });
    expect(await restaurant()).toMatchObject({ sectionId: "section_terrace", sectionName: null, serviceName: "Dinner" });
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, env: "uat" });
    await saveAreas({ rows: [{ spaceId: space["Restaurant"], sectionId: null }] });
  });

  it("how far ahead Now Book It takes bookings is learned again for a new venue or system, not for a new key", async () => {
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    const learned = { horizonDays: 180, horizonCheckedAt: new Date(), liveSince: new Date() };
    const conn = async () => (await (await getDb())!.select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER)))[0];
    await (await getDb())!.update(nbiConnections).set(learned).where(eq(nbiConnections.ownerId, OWNER));
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: `${DEMO_KEY}`, env: "uat" });
    expect((await conn()).horizonDays).toBe(180);
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, env: "production" });
    expect(await conn()).toMatchObject({ horizonDays: null, horizonCheckedAt: null, liveSince: null });
  });

  it("removing the key turns the connection off and forgets the key", async () => {
    const v = await owner.nbi.removeKey();
    expect(v).toMatchObject({ keySaved: false, apiKeyLast4: null, mode: "off", status: "not_set" });
    const row = await dbRow();
    expect(row.apiKeyEnc).toBeNull();
    await expect(owner.nbi.testConnection()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(fake.requests).toEqual([]);
  });

  it("deleting the connection removes it all but keeps the record of what is in the diary", async () => {
    const db = (await getDb())!;
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    const key = (await owner.nbi.listAreas()).connectionKey!;
    await db.insert(nbiAreaMappings).values({ ownerId: OWNER, spaceId: space["Restaurant"], spaceName: "Restaurant", sectionId: "section_main", connectionKey: key });
    await db.insert(nbiQueue).values({ ownerId: OWNER, bookingId: 999001 });
    await db.insert(nbiSyncLog).values({ ownerId: OWNER, action: "create", outcome: "ok", summary: "test line" });
    await db.insert(nbiLinks).values({ ownerId: OWNER, bookingId: 999001, linkKey: "k1", connectionKey: key, sectionId: "section_main", refToken: "t1" });
    const [alert] = await db.insert(venueNotifications).values({ ownerId: OWNER, kind: "nbi_conflict", title: "test alert" }).returning();
    const [other] = await db.insert(venueNotifications).values({ ownerId: OWNER, kind: "new_enquiry", title: "not Now Book It" }).returning();
    // Another owner's connection is left alone.
    await db.insert(nbiConnections).values({ ownerId: OTHER_OWNER, venueId: "2002" });

    const v = await owner.nbi.deleteConnection();
    expect(v).toMatchObject({ keySaved: false, venueId: null, mode: "off", status: "not_set" });
    expect(await dbRow()).toBeUndefined();
    const count = async (t: any) => (await db.select().from(t).where(eq(t.ownerId, OWNER))).length;
    expect(await count(nbiAreaMappings)).toBe(0);
    expect(await count(nbiQueue)).toBe(0);
    expect(await count(nbiSyncLog)).toBe(0);
    expect(await count(nbiLinks)).toBe(1);
    const read = async (id: number) => (await db.select().from(venueNotifications).where(eq(venueNotifications.id, id)))[0].readAt;
    expect(await read(alert.id)).not.toBeNull();
    expect(await read(other.id)).toBeNull();
    expect((await db.select().from(nbiConnections).where(eq(nbiConnections.ownerId, OTHER_OWNER))).length).toBe(1);
    expect(fake.requests).toEqual([]);
    // Connecting again works.
    expect(await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" })).toMatchObject({ keySaved: true });

    for (const t of [nbiLinks, venueNotifications] as const) await db.delete(t).where(eq((t as any).ownerId, OWNER));
    await db.delete(nbiConnections).where(eq(nbiConnections.ownerId, OTHER_OWNER));
  });

  it("the old booking-widget settings are untouched", async () => {
    const vs = (await (await getDb())!.select().from(venueSettings).where(eq(venueSettings.ownerId, OWNER)))[0];
    expect(vs.nbiApiKey ?? null).toBeNull();
    expect(vs.nbiVenueId ?? null).toBeNull();
    expect(vs.nbiSyncEnabled ?? 0).toBe(0);
  });
});

d("A test or area scan still running when the venue or key changes (DB + fake Now Book It)", () => {
  const OWNER_B = OWNER + 40000;
  const owner = appRouter.createCaller(ctx({}, OWNER_B));
  const KEY_2002 = "test_key_venue2002_e5f6";
  const dbRow = async () => (await (await getDb())!.select().from(nbiConnections).where(eq(nbiConnections.ownerId, OWNER_B)))[0];

  beforeAll(() => {
    vi.stubEnv("NBI_PLATFORM_BASE_URL", "http://127.0.0.1:5491");
    __setNbiLimiterForTests(null);
  });
  afterAll(async () => {
    __setNbiTransportForTests(null);
    __setNbiLimiterForTests(undefined);
    vi.unstubAllEnvs();
    await (await getDb())!.delete(nbiConnections).where(eq(nbiConnections.ownerId, OWNER_B));
  });

  /** Starts `op` for venue 1001, makes the change while Now Book It is slow
   *  to answer, then lets it answer (with a refusal when `refused`). */
  async function overtake(op: "testConnection" | "refreshAreas", change: () => Promise<unknown>, refused = false) {
    await (await getDb())!.delete(nbiConnections).where(eq(nbiConnections.ownerId, OWNER_B));
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Pacific/Auckland" });
    const fake = createFakeNbi({
      venues: [demoVenue(today), demoVenue(today, "2002")],
      keys: [
        { key: DEMO_KEY, venueId: DEMO_VENUE_ID, permissions: ["reservations", "webhooks:manage"] },
        { key: DEMO_KEY_NO_WEBHOOKS, venueId: DEMO_VENUE_ID, permissions: ["reservations"] },
        { key: KEY_2002, venueId: "2002", permissions: ["reservations"] },
      ],
    });
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let reached!: () => void;
    const atGate = new Promise<void>(r => { reached = r; });
    let held = false;
    const transport: NbiTransport = async (url, init) => {
      if (!held && url.includes("/availability")) { held = true; reached(); await gate; }
      return fake.fetch(url, init);
    };
    __setNbiTransportForTests(transport);
    await owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, env: "uat" });
    const running = owner.nbi[op]();
    await atGate;
    await change();
    const left = await dbRow();
    if (refused) fake.failNext({ status: 401, pathIncludes: "/availability" });
    release();
    const r = await running;
    const now = await dbRow();
    const seen = (x: typeof now) => ({
      venueId: x.venueId, env: x.env, apiKeyEnc: x.apiKeyEnc, status: x.status, statusMessage: x.statusMessage, lastTestedAt: x.lastTestedAt,
      webhooksStatus: x.webhooksStatus, catalog: x.catalog, catalogFetchedAt: x.catalogFetchedAt, mode: x.mode,
    });
    return { r, left: seen(left), now: seen(now), fake };
  }

  for (const op of ["testConnection", "refreshAreas"] as const) {
    it(`${op}: another venue saved meanwhile keeps what saving it set`, async () => {
      const { r, left, now, fake } = await overtake(op, () => owner.nbi.saveKey({ venueId: "2002", apiKey: KEY_2002, env: "uat" }));
      expect(r).toMatchObject({ ok: false, message: CHANGED_WHILE_CHECKING });
      expect(left).toMatchObject({ venueId: "2002", status: "untested", catalog: null });
      expect(now).toEqual(left);
      // Venue 1001's areas and statuses aren't listed for 2002.
      expect(await owner.nbi.getConnection()).toMatchObject({ venueId: "2002", status: "untested", statuses: [] });
      expect((await owner.nbi.listAreas()).sections).toEqual([]);
      await expect(owner.nbi.setMode({ mode: "preview" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(fake.requests.some(q => q.path.includes("/venue/2002/"))).toBe(false);
    });

    it(`${op}: a new key for the same venue isn't marked as working`, async () => {
      const { r, left, now } = await overtake(op, () => owner.nbi.saveKey({ venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY_NO_WEBHOOKS, env: "uat" }));
      expect(r).toMatchObject({ ok: false, message: CHANGED_WHILE_CHECKING });
      expect(left).toMatchObject({ status: "untested" });
      expect(now).toEqual(left);
    });

    it(`${op}: a key removed meanwhile stays removed and not set`, async () => {
      const { r, left, now } = await overtake(op, () => owner.nbi.removeKey());
      expect(r).toMatchObject({ ok: false, message: CHANGED_WHILE_CHECKING });
      expect(left).toMatchObject({ apiKeyEnc: null, status: "not_set" });
      expect(now).toEqual(left);
    });

    it(`${op}: a refusal for the old venue isn't written onto the new one`, async () => {
      const { r, left, now } = await overtake(op, () => owner.nbi.saveKey({ venueId: "2002", apiKey: KEY_2002, env: "uat" }), true);
      expect(r).toMatchObject({ ok: false, message: CHANGED_WHILE_CHECKING });
      expect(now).toEqual(left);
      expect(now.status).toBe("untested");
    });
  }

  it("an area scan that finishes while a test waits keeps the areas it found", async () => {
    const { r, now } = await overtake("testConnection", () => owner.nbi.refreshAreas());
    expect(r).toMatchObject({ ok: true, status: "ok" });
    const catalog = now.catalog as { sections: unknown[]; services: unknown[]; statuses: unknown[]; tags: unknown[] };
    expect(catalog.sections).toHaveLength(4);
    expect(catalog.services.length).toBeGreaterThan(0);
    expect(catalog.statuses.length).toBeGreaterThan(0);
    expect(catalog.tags.length).toBeGreaterThan(0);
    expect((await owner.nbi.listAreas()).sections).toHaveLength(4);
  });

  it("with nothing changed, the result is saved as before", async () => {
    const { r, now } = await overtake("refreshAreas", async () => {});
    expect(r).toMatchObject({ ok: true, sectionCount: 4 });
    expect(now).toMatchObject({ venueId: DEMO_VENUE_ID, status: "ok", statusMessage: "Connected to Now Book It for venue 1001." });
    const t = await overtake("testConnection", async () => {});
    expect(t.r).toMatchObject({ ok: true, status: "ok" });
    expect(t.now.status).toBe("ok");
  });
});
