import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * The client portal's proposal card shows the proposal's status and one
 * "View proposal" button. It used to copy the price table, and for a "choose
 * one menu" proposal it listed every menu's lines with the total of only the
 * cheapest, so the numbers didn't add up. The proposal page shows prices.
 */
const portal = readFileSync(new URL("../client/src/pages/ClientPortal.tsx", import.meta.url), "utf8");

describe("client portal proposal card", () => {
  it("doesn't repeat the price table or totals", () => {
    expect(portal).not.toMatch(/proposal\.lineItems|proposal\.subtotalNzd|proposal\.totalNzd|proposal\.taxNzd|proposal\.depositNzd/);
    expect(portal).not.toContain("lineItems.map(");
  });

  it("shows the status and links to the proposal once", () => {
    expect(portal).toContain("PROPOSAL_STATUS_LABELS[proposal.status]");
    expect(portal.match(/href=\{`\/proposal\/\$\{proposal\.publicToken\}`\}/g)).toHaveLength(1);
    expect(portal).toMatch(/"View proposal and reply" : "View proposal"/);
  });
});
