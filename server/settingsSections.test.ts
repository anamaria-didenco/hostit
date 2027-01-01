import { describe, expect, it } from "vitest";
import { settingsSectionAllowed, shownSettingsSection } from "../client/src/lib/settingsSections";

// The Settings sections the Dashboard knows (SETTINGS_SUB_TABS there).
const KNOWN = ["venue", "brand-pack", "lead-form", "integrations", "menu", "templates", "email", "staff-emails",
  "automated-tasks", "team", "floor-plans", "statuses", "waitlist", "follow-ups"];
const owner = { canManageAccount: true, role: "user" };
const manager = { canManageAccount: false, role: "user" };
const admin = { canManageAccount: true, role: "admin" };

describe("settingsSectionAllowed", () => {
  it("opens every ordinary section for an owner", () => {
    for (const sub of ["venue", "menu", "templates", "follow-ups"]) {
      expect(settingsSectionAllowed(sub, KNOWN, owner), sub).toBe(true);
    }
  });

  it("sends old mock-ups and unknown values to Venue", () => {
    // "taxes" was the Taxes & Fees page; its one line is under Venue now.
    for (const sub of ["group-settings", "billing", "profile", "email-settings", "taxes", "", "constructor"]) {
      expect(settingsSectionAllowed(sub, KNOWN, admin), sub).toBe(false);
    }
  });

  it("keeps owner-only sections from a manager", () => {
    for (const sub of ["brand-pack", "team", "integrations"]) {
      expect(settingsSectionAllowed(sub, KNOWN, manager), sub).toBe(false);
      expect(settingsSectionAllowed(sub, KNOWN, owner), sub).toBe(true);
    }
  });

  it("shows Waitlist only to the platform admin, and waits while the role loads", () => {
    expect(settingsSectionAllowed("waitlist", KNOWN, owner)).toBe(false);
    expect(settingsSectionAllowed("waitlist", KNOWN, manager)).toBe(false);
    expect(settingsSectionAllowed("waitlist", KNOWN, admin)).toBe(true);
    expect(settingsSectionAllowed("waitlist", KNOWN, { canManageAccount: true, role: undefined })).toBe(true);
  });
});

describe("shownSettingsSection", () => {
  it("shows the section asked for when allowed, otherwise Venue", () => {
    expect(shownSettingsSection("menu", KNOWN, manager, "venue")).toBe("menu");
    expect(shownSettingsSection("brand-pack", KNOWN, manager, "venue")).toBe("venue");
    expect(shownSettingsSection("brand-pack", KNOWN, owner, "venue")).toBe("brand-pack");
    expect(shownSettingsSection("old-mock-up", KNOWN, owner, "venue")).toBe("venue");
  });
});
