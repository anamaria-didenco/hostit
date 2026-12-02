import { describe, it, expect } from "vitest";
import { describeFailure, describeWebhooks } from "./connection";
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

  it("a key without the webhooks permission doesn't claim updates are on", () => {
    const m = describeWebhooks("no_permission")!;
    expect(m).toMatch(/isn't allowed to manage updates \(webhooks\)/);
    expect(m).toMatch(/^This key/);
    expect(m).not.toMatch(/^Updates are on/);
  });
});
