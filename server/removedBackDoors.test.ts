import { describe, expect, it } from "vitest";
import { appRouter } from "./routers";

/**
 * Unused ways in, removed: a public enquiry endpoint with none of the form's
 * checks (Express Book), a settings save that skipped validation and the
 * unique-slug check (venue.upsert), contract reading and signing outside the
 * client portal, a quote read by token, a team-link lookup that returned the
 * link's own login token, and the old walkthrough slot endpoints.
 */
const REMOVED = [
  "expressBook.checkAvailability",
  "expressBook.submit",
  "venue.upsert",
  "contracts.getByToken",
  "contracts.sign",
  "quote.getByToken",
  "team.getByToken",
  "leads.walkthroughSlots",
  "leads.bookWalkthrough",
];

describe("removed public back doors", () => {
  const procedures = (appRouter as any)._def.procedures as Record<string, unknown>;

  it("are not on the API any more", () => {
    for (const path of REMOVED) expect(procedures[path], path).toBeUndefined();
  });

  it("their supported replacements are still there", () => {
    for (const path of ["leads.submit", "leads.requestWalkthrough", "venue.update", "portal.signContract", "portal.getByToken", "proposals.getByToken", "contracts.list"]) {
      expect(procedures[path], path).toBeDefined();
    }
  });
});
