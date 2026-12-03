import { describe, it, expect } from "vitest";
import { createPosClient, isAllowedPosUrl, isKeyProblem, resolvePosOrigin } from "./posClient";
import { NbiError } from "./platformClient";
import { createFakePos, DEMO_POS_KEY, DEMO_POS_KEY_UNLINKED } from "./testing/fakePos";

const LOCAL = { override: "http://127.0.0.1:5493" };

describe("POS client: where requests may go", () => {
  it("refuses Now Book It's real hosts on a copy that isn't the live server", () => {
    expect(() => resolvePosOrigin("uat", { allowRealHosts: false })).toThrow(NbiError);
    expect(() => resolvePosOrigin("production", { allowRealHosts: true, nodeEnv: "development" })).toThrow(/live VenueFlow server/);
    expect(resolvePosOrigin("production", { allowRealHosts: true, nodeEnv: "production" }).origin).toBe("https://ipos.nowbookit.com");
    expect(resolvePosOrigin("uat", { allowRealHosts: true }).origin).toBe("https://ipos.dev.nowbookit.com");
  });
  it("only lets NBI_POS_BASE_URL point at this computer", () => {
    expect(resolvePosOrigin("uat", LOCAL)).toEqual({ origin: "http://127.0.0.1:5493", local: true });
    expect(() => resolvePosOrigin("uat", { override: "https://example.test" })).toThrow(/this computer/);
    expect(() => resolvePosOrigin("uat", { override: "http://127.0.0.1:5493/x" })).toThrow();
  });
  it("allows only the two real hosts over https, and this computer", () => {
    expect(isAllowedPosUrl("https://ipos.nowbookit.com/Bookings")).toBe(true);
    expect(isAllowedPosUrl("http://ipos.nowbookit.com/Bookings")).toBe(false);
    expect(isAllowedPosUrl("https://api.nowbookit.com/x")).toBe(false);
    expect(isAllowedPosUrl("http://127.0.0.1:5493/Bookings")).toBe(true);
  });
});

describe("POS client against the fake", () => {
  const fake = createFakePos();
  const client = (key = DEMO_POS_KEY, readOnly = false) => createPosClient({ env: "uat", apiKey: key, transport: fake.fetch, limiter: null, origin: LOCAL, readOnly });

  it("sends the key as X-API-KEY and reads statuses and tables", async () => {
    const statuses = await client().getStatuses();
    expect(statuses.map(s => s.name)).toContain("Unconfirmed");
    const tables = await client().getTables({ at: "2026-12-18T05:00:00.000Z", durationMinutes: 120 });
    expect(tables.find(s => s.sectionId === "sec_saletta")?.tables?.map(t => t._id)).toEqual(["tbl_s1", "tbl_s2"]);
  });

  it("explains a key that isn't linked to a venue", async () => {
    const e = await client(DEMO_POS_KEY_UNLINKED).getStatuses().catch(x => x);
    expect(e).toBeInstanceOf(NbiError);
    expect(e.detail).toBe("No Venue Subscribed to your App.");
    expect(isKeyProblem(e)).toBe(true);
  });

  it("treats isSuccess false as a refusal with Now Book It's words", async () => {
    fake.faults.push({ path: "/Bookings", kind: "refuse", message: "Table already booked." });
    const e = await client().createBooking({ time: "2026-12-18 18:00", numOfPeople: 4 }).catch(x => x);
    expect(e.kind).toBe("validation");
    expect(e.message).toContain("Table already booked.");
  });

  it("never writes when read-only (Preview only)", async () => {
    const before = fake.bookings.size;
    await expect(client(DEMO_POS_KEY, true).createBooking({ time: "2026-12-18 18:00", numOfPeople: 4 })).rejects.toThrow(/Preview only/);
    expect(fake.bookings.size).toBe(before);
  });

  it("never puts the key in an error", async () => {
    const leaky = createPosClient({
      env: "uat", apiKey: DEMO_POS_KEY, limiter: null, origin: LOCAL,
      transport: async () => new Response(JSON.stringify(`bad key ${DEMO_POS_KEY}`), { status: 400 }),
    });
    const e = await leaky.getStatuses().catch(x => x);
    expect(String(e.message)).not.toContain(DEMO_POS_KEY);
    expect(String(e.detail)).toContain("[key]");
  });
});
