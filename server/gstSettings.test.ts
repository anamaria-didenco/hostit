import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GST_PERCENT, GST_SETTINGS_NOTE } from "../shared/gst";
import { GST_RATE } from "../shared/eventBilling";
import { settingsSectionAllowed } from "../client/src/lib/settingsSections";

const root = path.resolve(__dirname, "..");
const dashboard = fs.readFileSync(path.join(root, "client/src/pages/Dashboard.tsx"), "utf8");
const builder = fs.readFileSync(path.join(root, "client/src/pages/ProposalBuilder.tsx"), "utf8");

/** Settings › Taxes & Fees had nothing to set; its GST line is under Venue. */
describe("GST line under Venue settings", () => {
  it("says what the proposal builder does", () => {
    expect(GST_PERCENT).toBe(15);
    expect(GST_PERCENT).toBe(Math.round(GST_RATE * 100));
    expect(GST_SETTINGS_NOTE).toContain("GST is 15%");
    // Prices are entered before GST and GST is added on top...
    expect(GST_SETTINGS_NOTE).toMatch(/without GST/);
    expect(GST_SETTINGS_NOTE).toMatch(/add 15% on top/);
    // ...and it no longer claims the rate can't be changed (each proposal can).
    expect(GST_SETTINGS_NOTE).not.toMatch(/can't be changed/);
    // The builder really does add it on top, starting from the same rate.
    expect(builder).toMatch(/const taxAmount = \(subtotal \* taxPercent\) \/ 100;/);
    expect(builder).toMatch(/useState\(GST_PERCENT\)/);
  });

  it("is shown in Venue's Basic Details and the Taxes & Fees page is gone", () => {
    expect(dashboard).toContain("{GST_SETTINGS_NOTE}");
    expect(dashboard).not.toContain('settingsSubTab === "taxes"');
    expect(dashboard).not.toContain('label: "Taxes & Fees"');
  });

  it("sends an old ?sub=taxes link to Venue", () => {
    const m = dashboard.match(/const SETTINGS_SUB_TABS: readonly SettingsSubTab\[\] = \[([^\]]*)\]/);
    expect(m).not.toBeNull();
    const known = m![1].split(",").map(s => s.trim().replace(/"/g, ""));
    expect(known).toContain("venue");
    expect(known).not.toContain("taxes");
    expect(settingsSectionAllowed("taxes", known, { canManageAccount: true, role: "user" })).toBe(false);
  });
});
