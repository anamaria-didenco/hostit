import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { readSettingsPlace, settingsPlace, settingsSearch } from "../client/src/lib/settingsAddress";

describe("the Settings section is in the address", () => {
  it("writes ?sub= for the section chosen, keeping the other params", () => {
    expect(settingsSearch("?tab=settings&sub=menu", settingsPlace("email", null))).toBe("?tab=settings&sub=email");
    expect(settingsSearch("?tab=settings&sub=integrations&connect=nowbookit", settingsPlace("integrations", null)))
      .toBe("?tab=settings&sub=integrations&connect=nowbookit");
  });

  it("writes ?stab= only for a part other than the section's first one", () => {
    expect(settingsSearch("?tab=settings", settingsPlace("venue", "spaces"))).toBe("?tab=settings&sub=venue&stab=spaces");
    expect(settingsSearch("?tab=settings&sub=venue&stab=spaces", settingsPlace("venue", "details"))).toBe("?tab=settings&sub=venue");
    expect(settingsSearch("?tab=settings&sub=venue&stab=spaces", settingsPlace("email", "spaces"))).toBe("?tab=settings&sub=email");
    expect(settingsPlace("menu", "packages")).toEqual({ sub: "menu", stab: "packages" });
    expect(settingsPlace("menu", "catalogue")).toEqual({ sub: "menu", stab: null });
  });

  it("reads back what it wrote, so Reload lands on the same section", () => {
    const qs = settingsSearch("?tab=settings", settingsPlace("venue", "profile"));
    expect(readSettingsPlace(qs)).toEqual({ sub: "venue", stab: "profile" });
    expect(readSettingsPlace("?tab=settings")).toEqual({ sub: null, stab: null });
  });
});

describe("links into Settings", () => {
  const src = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");

  it("Daily Checklists' logo links open Settings › Brand Pack, not the Overview", () => {
    const page = src("client/src/pages/DailyChecklists.tsx");
    expect(page).not.toContain("/dashboard#settings");
    expect(page.match(/\/dashboard\?tab=settings&sub=brand-pack/g)?.length).toBe(2);
  });

  it("the Dashboard keeps ?sub= and ?stab= in the address while Settings shows, and drops them elsewhere", () => {
    const dash = src("client/src/pages/Dashboard.tsx");
    expect(dash).toContain("useSettingsAddress({");
    expect(dash).toContain(`{ tab: "settings", keys: ["sub", "stab"] }`);
  });
});
