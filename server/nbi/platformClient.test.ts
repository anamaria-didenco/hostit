import { describe, it, expect, beforeEach } from "vitest";
import {
  createPlatformClient, errorFromResponse, isAllowedNbiUrl, NbiError, NbiRateLimiter, probeWebhooks,
  resolveNbiOrigin, TokenBucket, type NbiTransport, type PlatformClientOptions,
} from "./platformClient";
import { createFakeNbi, DEMO_KEY, DEMO_KEY_NO_WEBHOOKS, DEMO_VENUE_ID, type FakeNbi } from "./testing/fakeNbi";

// Thursday 3 December 2026, 09:00 in Auckland (NZDT, UTC+13).
const NOW = new Date("2026-12-02T20:00:00Z");
const TODAY = "2026-12-03";
const LOCAL = { override: "http://127.0.0.1:5491", nodeEnv: "test" };

let fake: FakeNbi;
let seen: { url: string; init: RequestInit }[];

function client(extra: Partial<PlatformClientOptions> = {}) {
  const transport: NbiTransport = (url, init) => {
    seen.push({ url, init });
    return fake.fetch(url, init);
  };
  return createPlatformClient({ env: "uat", venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, transport, limiter: null, origin: LOCAL, ...extra });
}

async function nbiError(p: Promise<unknown>): Promise<NbiError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(NbiError);
    return e as NbiError;
  }
  throw new Error("expected an NbiError");
}

beforeEach(() => {
  fake = createFakeNbi({ now: () => NOW });
  seen = [];
});

describe("venue IDs", () => {
  it("never lets a venue ID change the path the key is sent to", () => {
    for (const venueId of [".", "..", "../x", "a/b", "a b", ".1001"]) {
      expect(() => client({ venueId }), venueId).toThrow(NbiError);
    }
    for (const venueId of ["1001", "6247", "venue_1", "a.b", "A-1"]) {
      expect(client({ venueId }).venueId, venueId).toBe(venueId);
    }
  });
});

describe("where requests go", () => {
  it("uses the documented hosts for each system", () => {
    expect(resolveNbiOrigin("production", { nodeEnv: "production", allowRealHosts: true })).toEqual({ origin: "https://platform.nowbookit.com", local: false });
    expect(resolveNbiOrigin("uat", { nodeEnv: "development", allowRealHosts: true })).toEqual({ origin: "https://platform.uat.nowbookit.com", local: false });
  });

  it("neither real host is used unless this is the hosted server (RENDER) or it is explicitly allowed", () => {
    // A local or test copy started with NODE_ENV=production and no override.
    for (const env of ["production", "uat"] as const) {
      expect(() => resolveNbiOrigin(env, { nodeEnv: "production" }), env).toThrow(/isn't allowed to contact Now Book It/);
      expect(() => resolveNbiOrigin(env, { nodeEnv: "production", allowRealHosts: false }), env).toThrow(NbiError);
    }
    // The settings read from the environment: RENDER=true is the hosted server.
    const saved = { RENDER: process.env.RENDER, NBI_ALLOW_REAL_HOSTS: process.env.NBI_ALLOW_REAL_HOSTS, NBI_PLATFORM_BASE_URL: process.env.NBI_PLATFORM_BASE_URL, NODE_ENV: process.env.NODE_ENV };
    try {
      delete process.env.NBI_PLATFORM_BASE_URL;
      process.env.NODE_ENV = "production";
      delete process.env.RENDER; delete process.env.NBI_ALLOW_REAL_HOSTS;
      expect(() => resolveNbiOrigin("production")).toThrow(/isn't allowed to contact Now Book It/);
      expect(() => resolveNbiOrigin("uat")).toThrow(/isn't allowed to contact Now Book It/);
      expect(() => createPlatformClient({ env: "uat", venueId: DEMO_VENUE_ID, apiKey: DEMO_KEY, limiter: null })).toThrow(/isn't allowed to contact Now Book It/);
      process.env.RENDER = "true";
      expect(resolveNbiOrigin("production").origin).toBe("https://platform.nowbookit.com");
      delete process.env.RENDER;
      process.env.NBI_ALLOW_REAL_HOSTS = "true";
      expect(resolveNbiOrigin("uat").origin).toBe("https://platform.uat.nowbookit.com");
      // The live-system rule still applies on top.
      process.env.NODE_ENV = "development";
      expect(() => resolveNbiOrigin("production")).toThrow(/live Now Book It system/);
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  it("an override may only point at this computer", () => {
    for (const ok of ["http://127.0.0.1:5491", "http://localhost:5491/", "http://[::1]:5491"]) {
      expect(resolveNbiOrigin("production", { override: ok, nodeEnv: "production" }).local).toBe(true);
    }
    for (const bad of [
      "https://platform.nowbookit.com", "https://evil.example.test", "http://10.0.0.5:5491", "http://127.0.0.1.example.test:80",
      "http://127.0.0.1:5491/api", "ftp://127.0.0.1", "not a url", "http://user:pw@127.0.0.1:5491",
    ]) {
      expect(() => resolveNbiOrigin("uat", { override: bad, nodeEnv: "development" }), bad).toThrow(NbiError);
    }
  });

  it("the live system is refused outside a production server unless explicitly allowed", () => {
    expect(() => resolveNbiOrigin("production", { nodeEnv: "development", allowRealHosts: true })).toThrow(/live Now Book It system/);
    expect(() => resolveNbiOrigin("production", { nodeEnv: "test", allowRealHosts: true })).toThrow(NbiError);
    expect(resolveNbiOrigin("production", { nodeEnv: "development", allowProdFromDev: true, allowRealHosts: true }).origin).toBe("https://platform.nowbookit.com");
    // allowProdFromDev alone doesn't open the real hosts.
    expect(() => resolveNbiOrigin("production", { nodeEnv: "development", allowProdFromDev: true })).toThrow(/isn't allowed to contact Now Book It/);
  });

  it("only the two platform hosts (https) and this computer are allowed", () => {
    expect(isAllowedNbiUrl("https://platform.nowbookit.com/api/reservations/venue/1/tags")).toBe(true);
    expect(isAllowedNbiUrl("https://platform.uat.nowbookit.com/api/comms/webhooks/events")).toBe(true);
    expect(isAllowedNbiUrl("http://platform.nowbookit.com/api")).toBe(false);
    expect(isAllowedNbiUrl("https://api.nowbookit.com/bookings")).toBe(false);
    expect(isAllowedNbiUrl("https://ipos.nowbookit.com/Bookings")).toBe(false);
    expect(isAllowedNbiUrl("http://127.0.0.1:5491/api")).toBe(true);
    expect(isAllowedNbiUrl("https://example.test/")).toBe(false);
  });

  it("refuses to build a client without a key or venue, or with a key containing spaces", () => {
    expect(() => client({ apiKey: "" })).toThrow(NbiError);
    expect(() => client({ apiKey: "test key with spaces" })).toThrow(NbiError);
    expect(() => client({ venueId: " " })).toThrow(NbiError);
  });
});

describe("requests", () => {
  it("sends the key as a Bearer header to the venue-scoped path", async () => {
    await client().getTags();
    expect(seen[0].url).toBe(`http://127.0.0.1:5491/api/reservations/venue/${DEMO_VENUE_ID}/tags`);
    expect((seen[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${DEMO_KEY}`);
    expect(seen[0].init.method).toBe("GET");
    expect(seen[0].init.body).toBeUndefined();
    expect(fake.requests[0].auth).toBe("bearer");
    // The fake never keeps the key.
    expect(JSON.stringify(fake.requests)).not.toContain(DEMO_KEY);
  });

  it("reads statuses and tags with their documented fields", async () => {
    const c = client();
    const statuses = await c.getReservationStatuses();
    expect(statuses.find(s => s.id === "status_confirmed")).toMatchObject({ code: "C", name: "Confirmed", hide: false });
    const tags = await c.getTags();
    expect(tags.find(t => t.id === "tag_function")).toMatchObject({ name: "Function", tagType: { name: "Occasion" } });
  });

  it("availability uses the documented query names and returns areas with times", async () => {
    const days = await client().getAvailability({ startDate: TODAY, endDate: "2026-12-04", partySize: 2, includeDiaryOnlyTables: true });
    const q = new URL(seen[0].url).searchParams;
    expect(Object.fromEntries(q)).toEqual({ startDate: TODAY, endDate: "2026-12-04", partySize: "2", includeDiaryOnlyTables: "true" });
    expect(days.map(d => d.date)).toEqual([TODAY, "2026-12-04"]);
    const dinner = days[1].availableServices.find(s => s.serviceId === "service_dinner")!;
    expect(dinner.availableSections.map(s => s.sectionName)).toContain("Private Room"); // Friday, diary-only allowed
    expect(dinner.availableSections[0].availableTimes[0]).toMatch(/^\d{2}:\d{2}:00$/);
  });

  it("availability for 1 guest misses areas whose tables seat 2 or more", async () => {
    const one = await client().getAvailability({ startDate: TODAY, partySize: 1 });
    const two = await client().getAvailability({ startDate: TODAY, partySize: 2 });
    const names = (d: typeof one) => d.flatMap(x => x.availableServices.flatMap(s => s.availableSections.map(a => a.sectionName)));
    expect(names(one)).not.toContain("Courtyard");
    expect(names(two)).toContain("Courtyard");
  });

  it("lists reservations over at most 14 days, calendar dates only, without asking Now Book It otherwise", async () => {
    const c = client();
    await expect(c.listReservations({ startDate: TODAY, endDate: "2026-12-16" })).resolves.toEqual([]);
    expect((await nbiError(c.listReservations({ startDate: TODAY, endDate: "2026-12-17" }))).kind).toBe("config");
    expect((await nbiError(c.listReservations({ startDate: `${TODAY}T10:00:00` }))).kind).toBe("config");
    expect(fake.requests).toHaveLength(1);
  });

  it("creates a reservation in the asked-for area, always with comms and marketing off", async () => {
    const r = await client().createReservation({
      localBookingDateAndTime: "2026-12-04T18:00:00", partySize: 6, serviceId: "service_dinner", sectionId: "section_main",
      firstName: "Mere", lastName: "Testkai", email: "mere@example.test", notes: "VenueFlow function [VF#1-test]", tagIds: ["tag_function"],
      comms: false, includeDiaryOnlyTables: true,
    });
    expect(r).toMatchObject({ status: "U", statusId: "status_unconfirmed", partySize: 6, requestedSectionId: "section_main", tagIds: ["tag_function"] });
    expect(r.tableIds.length).toBeGreaterThan(0);
    const body = fake.requests[0].body as Record<string, unknown>;
    expect(body.comms).toBe(false);
    expect(body.subscribed).toBe(false);
    expect(seen[0].init.method).toBe("POST");
    expect((seen[0].init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("forces comms:false even if a caller tries to turn messages on", async () => {
    await client().createReservation({
      localBookingDateAndTime: "2026-12-04T18:00:00", partySize: 2, serviceId: "service_dinner", firstName: "Mere", email: "mere@example.test",
      ...({ comms: true, subscribed: true } as unknown as object),
    });
    expect(fake.requests[0].body).toMatchObject({ comms: false, subscribed: false });
  });

  it("updates, follows a date change to the new id, and cancels with no body", async () => {
    const c = client();
    const r = await c.createReservation({ localBookingDateAndTime: "2026-12-04T18:00:00", partySize: 4, serviceId: "service_dinner", sectionId: "section_main", firstName: "Mere", email: "mere@example.test" });
    const confirmed = await c.updateReservation(r.id, { status: "status_confirmed" });
    expect(confirmed).toMatchObject({ id: r.id, status: "C", statusId: "status_confirmed" });
    const moved = await c.updateReservation(r.id, { localBookingDateAndTime: "2026-12-05T19:00:00", includeDiaryOnlyTables: true });
    expect(moved.id).not.toBe(r.id);
    expect(moved.movedFromBookingId).toBe(r.id);
    expect((await c.getReservation(r.id)).status).toBe("X");
    expect(await c.cancelReservation(moved.id)).toEqual({ id: moved.id, status: "X" });
    const cancelReq = seen[seen.length - 1];
    expect(cancelReq.url.endsWith(`/reservation/${encodeURIComponent(moved.id)}/cancel`)).toBe(true);
    expect(cancelReq.init.body).toBeUndefined();
    expect(await nbiError(c.updateReservation(moved.id, {}))).toMatchObject({ kind: "config" });
  });

  it("probes updates (webhooks): off until switched on, then on; no permission is told apart", async () => {
    expect((await probeWebhooks(client())).state).toBe("off");
    fake.setWebhooksEnabled(true);
    expect((await probeWebhooks(client())).state).toBe("on");
    expect((await probeWebhooks(client({ apiKey: DEMO_KEY_NO_WEBHOOKS }))).state).toBe("no_permission");
    expect(seen[0].url).toBe("http://127.0.0.1:5491/api/comms/webhooks/events");
  });
});

describe("error mapping", () => {
  it("400 → validation, with field errors and the request id", async () => {
    const e = await nbiError(client().createReservation({ localBookingDateAndTime: "2026-12-04T18:00:00", partySize: 2, serviceId: "service_dinner" }));
    expect(e).toMatchObject({ kind: "validation", status: 400, code: "ValidationError" });
    expect(e.fieldErrors?.firstName?.[0]).toMatch(/firstName or lastName/);
    expect(e.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("409 → conflict, from a { detail } body with no request id", async () => {
    const e = await nbiError(client().createReservation({ localBookingDateAndTime: "2026-12-04T18:00:00", partySize: 30, serviceId: "service_dinner", sectionId: "section_main", firstName: "Mere", email: "mere@example.test" }));
    expect(e).toMatchObject({ kind: "conflict", status: 409, detail: "No table can seat 30 at the requested time", requestId: null });
  });

  it("501 → not_implemented", async () => {
    fake.venue()!.notesPatch501 = true;
    const c = client();
    const r = await c.createReservation({ localBookingDateAndTime: "2026-12-04T18:00:00", partySize: 2, serviceId: "service_dinner", firstName: "Mere", email: "mere@example.test" });
    const e = await nbiError(c.updateReservation(r.id, { notes: "changed" }));
    expect(e).toMatchObject({ kind: "not_implemented", status: 501, detail: "Not implemented yet: notes, tagIds", requestId: null });
  });

  it("404 → not_found, from either body shape", async () => {
    const c = client();
    const a = await nbiError(c.updateReservation("booking_missing", { partySize: 3 }));
    expect(a).toMatchObject({ kind: "not_found", status: 404, requestId: null });
    expect(a.detail).toMatch(/Reservation not found/);
    const b = await nbiError(c.getReservation("booking_missing"));
    expect(b).toMatchObject({ kind: "not_found", status: 404, code: "NotFoundError" });
    expect(b.requestId).toBeTruthy();
  });

  it("an unknown venue for a valid key → not_found", async () => {
    fake.keys.push({ key: "test_key_ghost_venue", venueId: "4040", permissions: ["reservations"] });
    const e = await nbiError(client({ venueId: "4040", apiKey: "test_key_ghost_venue" }).getTags());
    expect(e).toMatchObject({ kind: "not_found", status: 404, detail: "Venue not found: 4040" });
  });

  it("401 → auth (no key reached Now Book It)", async () => {
    const strip: NbiTransport = (url, init) => fake.fetch(url, { ...init, headers: {} });
    const e = await nbiError(client({ transport: strip }).getTags());
    expect(e).toMatchObject({ kind: "auth", status: 401, code: "UnauthorisedError" });
  });

  it("403 from the reservation API → auth (bad key, or a key for another venue)", async () => {
    expect((await nbiError(client({ apiKey: "test_key_wrong_0000" }).getTags())).kind).toBe("auth");
    fake.keys.push({ key: "test_key_other_venue", venueId: "2002", permissions: ["reservations"] });
    expect(await nbiError(client({ apiKey: "test_key_other_venue" }).getTags())).toMatchObject({ kind: "auth", status: 403 });
  });

  it("403 from the webhooks API → permission, not a bad key", async () => {
    fake.setWebhooksEnabled(true);
    const e = await nbiError(client({ apiKey: DEMO_KEY_NO_WEBHOOKS }).listWebhookEventTypes());
    expect(e).toMatchObject({ kind: "permission", status: 403, code: "AppError", detail: "Insufficient permissions for this operation." });
  });

  it("404 from the webhooks API while they're off", async () => {
    const e = await nbiError(client().listWebhookEventTypes());
    expect(e).toMatchObject({ kind: "not_found", status: 404, detail: "Webhooks aren't switched on for this organisation." });
  });

  it("429 → waits for a short Retry-After and tries once more", async () => {
    const slept: number[] = [];
    fake.failNext({ status: 429, headers: { "Retry-After": "2" }, body: { code: "TooManyRequests", message: "Slow down", requestId: "r-1" } });
    const tags = await client({ sleep: async ms => { slept.push(ms); } }).getTags();
    expect(tags.length).toBeGreaterThan(0);
    expect(slept).toEqual([2000]);
    expect(fake.requests.map(r => r.status)).toEqual([429, 200]);
  });

  it("429 → rate_limited with the wait, when Retry-After is long or repeats", async () => {
    fake.failNext({ status: 429, headers: { "Retry-After": "120" } });
    const e = await nbiError(client({ sleep: async () => {} }).getTags());
    expect(e).toMatchObject({ kind: "rate_limited", status: 429, retryAfterSeconds: 120 });
    fake.failNext({ status: 429, headers: { "Retry-After": "1" }, times: 2 });
    const e2 = await nbiError(client({ sleep: async () => {} }).getTags());
    expect(e2.kind).toBe("rate_limited");
  });

  it("a 429 holds that key in the pacer until Retry-After has passed", async () => {
    let t = 0;
    const sleeps: number[] = [];
    const limiter = new NbiRateLimiter({ now: () => t, sleep: async ms => { sleeps.push(ms); t += ms; } });
    fake.failNext({ status: 429, headers: { "Retry-After": "3" } });
    await client({ limiter }).getTags();
    expect(sleeps).toEqual([3000]);
  });

  it("5xx → server, keeping the request id", async () => {
    fake.failNext({ status: 500, body: { code: "InternalError", message: "Internal server error", requestId: "0f1c9f2e-req" } });
    expect(await nbiError(client().getTags())).toMatchObject({ kind: "server", status: 500, requestId: "0f1c9f2e-req" });
    fake.failNext({ status: 503, body: "<html>down</html>" });
    expect(await nbiError(client().getTags())).toMatchObject({ kind: "server", status: 503, requestId: null });
  });

  it("no answer in time → timeout", async () => {
    fake.failNext({ status: 200, delayMs: 5_000 });
    const e = await nbiError(client({ timeoutMs: 30 }).getTags());
    expect(e.kind).toBe("timeout");
  });

  it("a connection failure → unreachable", async () => {
    const down: NbiTransport = async () => { throw new TypeError("fetch failed"); };
    expect((await nbiError(client({ transport: down }).getTags())).kind).toBe("unreachable");
  });

  it("an unreadable 200 → server", async () => {
    const garbled: NbiTransport = async () => new Response("<html>", { status: 200 });
    expect((await nbiError(client({ transport: garbled }).getTags())).kind).toBe("server");
    const notList: NbiTransport = async () => new Response(JSON.stringify({ tags: [] }), { status: 200 });
    expect((await nbiError(client({ transport: notList }).getTags())).kind).toBe("server");
  });

  it("a redirect is not followed", async () => {
    const redirect: NbiTransport = async () => new Response(null, { status: 302, headers: { Location: "https://example.test/" } });
    expect((await nbiError(client({ transport: redirect }).getTags())).kind).toBe("server");
  });

  it("never repeats the key in an error, whatever Now Book It sends back", async () => {
    fake.failNext({ status: 400, body: { code: "ValidationError", message: `Bad key ${DEMO_KEY}`, requestId: "x", errors: {} } });
    const e = await nbiError(client().getTags());
    expect(e.detail).toBe("Bad key [key]");
    expect(e.message).not.toContain(DEMO_KEY);
    expect(JSON.stringify(e)).not.toContain(DEMO_KEY);
  });

  it("maps both documented shapes directly", () => {
    expect(errorFromResponse(409, JSON.stringify({ detail: "This reservation is already cancelled" }), "reservations", null))
      .toMatchObject({ kind: "conflict", detail: "This reservation is already cancelled", requestId: null, code: null });
    expect(errorFromResponse(400, JSON.stringify({ code: "ValidationError", message: "Query parameters failed validation", requestId: "r", errors: { partySize: ["partySize must be at least 1"] } }), "reservations", null))
      .toMatchObject({ kind: "validation", requestId: "r", fieldErrors: { partySize: ["partySize must be at least 1"] } });
    expect(errorFromResponse(403, JSON.stringify({ code: "AppError", message: "Insufficient permissions for this operation.", requestId: "r" }), "comms", null).kind).toBe("permission");
    expect(errorFromResponse(403, "", "reservations", null).kind).toBe("auth");
    expect(errorFromResponse(429, "", "reservations", "7").retryAfterSeconds).toBe(7);
    expect(errorFromResponse(418, "", "reservations", null).kind).toBe("server");
  });
});

describe("pacing", () => {
  it("a token bucket refills continuously", () => {
    let t = 0;
    const b = new TokenBucket(2, 30, () => t);
    expect(b.waitMs()).toBe(0); b.take();
    expect(b.waitMs()).toBe(0); b.take();
    expect(b.waitMs()).toBe(2000);
    t = 1000;
    expect(b.waitMs()).toBe(1000);
    t = 2000;
    expect(b.waitMs()).toBe(0);
    b.blockUntil(10_000);
    expect(b.waitMs()).toBe(8000);
  });

  it("allows a burst of 10 per key, then about one every 2 seconds", async () => {
    let t = 0;
    const sleeps: number[] = [];
    const limiter = new NbiRateLimiter({ now: () => t, sleep: async ms => { sleeps.push(ms); t += ms; } });
    for (let i = 0; i < 12; i++) await limiter.acquire("k1");
    expect(sleeps).toEqual([2000, 2000]);
  });

  it("paces all venues together too", async () => {
    let t = 0;
    const sleeps: number[] = [];
    const limiter = new NbiRateLimiter({ now: () => t, sleep: async ms => { sleeps.push(ms); t += ms; } });
    for (let i = 0; i < 20; i++) await limiter.acquire(`venue-${i}`);
    expect(sleeps).toEqual([]);
    await limiter.acquire("venue-21");
    expect(sleeps).toEqual([1200]);
  });

  it("refuses rather than waits too long", async () => {
    let t = 0;
    const limiter = new NbiRateLimiter({ now: () => t, maxWaitMs: 1000, sleep: async ms => { t += ms; } });
    for (let i = 0; i < 10; i++) await limiter.acquire("k1");
    await expect(limiter.acquire("k1")).rejects.toMatchObject({ kind: "rate_limited" });
  });
});

describe("Preview only and the kill switch", () => {
  const body = { localBookingDateAndTime: "2026-12-10T18:00:00", partySize: 2, serviceId: "service_dinner", firstName: "Mere", email: "mere@example.test" };

  it("a read-only client reads but never writes", async () => {
    const c = client({ readOnly: true });
    expect(c.readOnly).toBe(true);
    await c.getTags();
    expect((await nbiError(c.createReservation(body))).message).toMatch(/Preview only/);
    expect((await nbiError(c.updateReservation("x", { partySize: 3 }))).kind).toBe("config");
    expect((await nbiError(c.cancelReservation("x"))).kind).toBe("config");
    expect(fake.writes()).toEqual([]);
  });

  it("NBI_WRITES_DISABLED=true refuses every write, whatever the client was asked", async () => {
    const before = process.env.NBI_WRITES_DISABLED;
    process.env.NBI_WRITES_DISABLED = "true";
    try {
      const c = client();
      expect(c.readOnly).toBe(true);
      await c.getReservationStatuses();
      expect((await nbiError(c.createReservation(body))).message).toMatch(/paused on this VenueFlow server/);
      expect(fake.writes()).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.NBI_WRITES_DISABLED; else process.env.NBI_WRITES_DISABLED = before;
    }
  });
});
