import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { settingsSectionAllowed, shownSettingsSection } from "../client/src/lib/settingsSections";

// The Settings sections the Dashboard knows (SETTINGS_SUB_TABS there).
const KNOWN = ["venue", "brand-pack", "lead-form", "integrations", "menu", "templates", "email", "staff-emails",
  "automated-tasks", "team", "floor-plans", "statuses", "waitlist", "follow-ups"];
// Every venue that signs up owns its account (role "admin" there); only the
// platform owner's own login has canSeeWaitlist.
const owner = { canManageAccount: true, canSeeWaitlist: false };
const manager = { canManageAccount: false, canSeeWaitlist: false };
const platformOwner = { canManageAccount: true, canSeeWaitlist: true };

describe("settingsSectionAllowed", () => {
  it("opens every ordinary section for an owner", () => {
    for (const sub of ["venue", "menu", "templates", "follow-ups"]) {
      expect(settingsSectionAllowed(sub, KNOWN, owner), sub).toBe(true);
    }
  });

  it("sends old mock-ups and unknown values to Venue", () => {
    // "taxes" was the Taxes & Fees page; its one line is under Venue now.
    for (const sub of ["group-settings", "billing", "profile", "email-settings", "taxes", "", "constructor"]) {
      expect(settingsSectionAllowed(sub, KNOWN, platformOwner), sub).toBe(false);
    }
  });

  it("keeps owner-only sections from a manager", () => {
    for (const sub of ["brand-pack", "team", "integrations"]) {
      expect(settingsSectionAllowed(sub, KNOWN, manager), sub).toBe(false);
      expect(settingsSectionAllowed(sub, KNOWN, owner), sub).toBe(true);
    }
  });

  it("shows Waitlist only to the login auth.me lets see it, and waits while that loads", () => {
    expect(settingsSectionAllowed("waitlist", KNOWN, owner)).toBe(false);
    expect(settingsSectionAllowed("waitlist", KNOWN, manager)).toBe(false);
    expect(settingsSectionAllowed("waitlist", KNOWN, platformOwner)).toBe(true);
    expect(settingsSectionAllowed("waitlist", KNOWN, { canManageAccount: true, canSeeWaitlist: undefined })).toBe(true);
    // Another venue following ?sub=waitlist lands on Venue, not a blank panel.
    expect(shownSettingsSection("waitlist", KNOWN, owner, "venue")).toBe("venue");
    expect(shownSettingsSection("waitlist", KNOWN, platformOwner, "venue")).toBe("waitlist");
  });

  it("the Dashboard decides Waitlist with auth.me's canSeeWaitlist, not the role", () => {
    const dash = readFileSync(path.resolve(__dirname, "..", "client/src/pages/Dashboard.tsx"), "utf8");
    expect(dash).toContain("const settingsWho = { canManageAccount, canSeeWaitlist: user ? canSeeWaitlist : undefined };");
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
