import { afterEach, describe, it, expect, vi } from "vitest";
import { canReachNbi, describeFailure, describeWebhooks, nbiConnectionKey, nbiReachProblem, parseConnectionKey } from "./connection";
import { NbiError } from "./platformClient";

describe("what a failed check means, in plain words", () => {
  it("a refused key also points at the Reservations tick box", () => {
    const f = describeFailure(new NbiError("auth", "x", { status: 403 }), "1001");
    expect(f.status).toBe("auth_failed");
    expect(f.message).toMatch(/venue 1001/);
    expect(f.message).toMatch(/"Reservations" was ticked when the key was made/);
  });

  it("VenueFlow's own pacing isn't blamed on Now Book It", () => {
    // From the limiter: no HTTP status.
    expect(describeFailure(new NbiError("rate_limited", "x"), "1001").message)
      .toBe("VenueFlow is spacing out its requests to Now Book It. Try again in a minute.");
    // A real 429 from Now Book It.
    expect(describeFailure(new NbiError("rate_limited", "x", { status: 429 }), "1001").message)
      .toBe("Now Book It asked VenueFlow to slow down. Try again in a minute.");
  });

  it("a long refusal is cut short to fit where it's saved, and keeps Now Book It's reference", () => {
    const f = describeFailure(new NbiError("validation", "x", { status: 400, detail: "Refused. ".repeat(60).slice(0, 500), requestId: "r".repeat(100) }), "1001");
    expect(f.status).toBe("error");
    expect(f.message.length).toBeLessThanOrEqual(500); // nbi_connections.statusMessage
    expect(f.message).toMatch(/^Now Book It refused the check: Refused\. Refused\./);
    expect(f.message).toMatch(/…/);
    expect(f.message.endsWith(` (Now Book It reference ${"r".repeat(100)}).`)).toBe(true);
    // A short one is left as it is.
    expect(describeFailure(new NbiError("validation", "x", { status: 400, detail: "Date is in the past", requestId: "req-1" }), "1001").message)
      .toBe("Now Book It refused the check: Date is in the past (Now Book It reference req-1).");
  });

  it("a key without the webhooks permission doesn't claim updates are on", () => {
    const m = describeWebhooks("no_permission")!;
    expect(m).toMatch(/isn't allowed to manage updates \(webhooks\)/);
    expect(m).toMatch(/^This key/);
    expect(m).not.toMatch(/^Updates are on/);
  });
});

describe("which venue and system area choices belong to", () => {
  it("names the system and venue, and reads them back", () => {
    expect(nbiConnectionKey({ env: "uat", venueId: "1001" })).toBe("uat:1001");
    expect(nbiConnectionKey({ env: "production", venueId: "1001" })).toBe("production:1001");
    expect(nbiConnectionKey({ env: "anything else", venueId: "6247" })).toBe("production:6247");
    expect(nbiConnectionKey({ env: "uat", venueId: null })).toBeNull();
    expect(nbiConnectionKey(null)).toBeNull();
    expect(parseConnectionKey("uat:1001")).toEqual({ env: "uat", venueId: "1001" });
    expect(parseConnectionKey("production:a:b")).toEqual({ env: "production", venueId: "a:b" });
    expect(parseConnectionKey(null)).toBeNull();
    expect(parseConnectionKey("nonsense")).toBeNull();
  });
});

describe("why this copy of VenueFlow can't contact Now Book It", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const env = (o: { render?: string; nodeEnv?: string; override?: string; allowReal?: string }) => {
    vi.stubEnv("RENDER", o.render ?? "");
    vi.stubEnv("NODE_ENV", o.nodeEnv ?? "test");
    vi.stubEnv("NBI_PLATFORM_BASE_URL", o.override ?? "");
    vi.stubEnv("NBI_ALLOW_REAL_HOSTS", o.allowReal ?? "");
  };

  it("the hosted server, or a local test copy, can", () => {
    env({ render: "true", nodeEnv: "production" });
    expect(nbiReachProblem()).toBeNull();
    env({ override: "http://127.0.0.1:5491" });
    expect(nbiReachProblem()).toBeNull();
    expect(canReachNbi()).toBe(true);
  });

  it("another copy is refused the real hosts", () => {
    env({ nodeEnv: "production" });
    expect(nbiReachProblem()).toBe("real_hosts_refused");
    expect(canReachNbi()).toBe(false);
  });

  it("an address VenueFlow won't use is named as the reason, even on the hosted server", () => {
    env({ render: "true", nodeEnv: "production", override: "https://platform.uat.nowbookit.com" });
    expect(nbiReachProblem()).toBe("bad_override");
    expect(canReachNbi()).toBe(false);
    env({ override: "not an address" });
    expect(nbiReachProblem()).toBe("bad_override");
  });
});
