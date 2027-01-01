import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  readSettingsPlace, settingsAddressUpdate, settingsHistoryStep, settingsPlace, settingsPlaceKey, settingsSearch,
  type SettingsAddressMemo,
} from "../client/src/lib/settingsAddress";
import { logoSettingsLink, shownSettingsSection, type SettingsWho } from "../client/src/lib/settingsSections";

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

  it("Daily Checklists' logo links open a Settings section that login can use, not the Overview", () => {
    const page = src("client/src/pages/DailyChecklists.tsx");
    expect(page).not.toContain("/dashboard#settings");
    expect(page.match(/href=\{logoLink\.href\}/g)?.length).toBe(2);
    // The owner goes to Brand Pack; a manager can't open it, so goes to Contact
    // Form, which sets the same logo (not Venue, which has no logo).
    expect(logoSettingsLink(true)).toEqual({ href: "/dashboard?tab=settings&sub=brand-pack", label: "Settings › Brand Pack" });
    expect(logoSettingsLink(false)).toEqual({ href: "/dashboard?tab=settings&sub=lead-form", label: "Settings › Contact Form" });
  });

  it("the Dashboard keeps ?sub= and ?stab= in the address while Settings shows, and drops them elsewhere", () => {
    const dash = src("client/src/pages/Dashboard.tsx");
    expect(dash).toContain("useSettingsAddress({");
    expect(dash).toContain(`{ tab: "settings", keys: ["sub", "stab"] }`);
  });
});

// ─── Back never gets stuck on Settings ──────────────────────────────────────
// A copy of window.history, and the Dashboard + useSettingsAddress loop in
// the order React runs it: draw (the shown section is worked out from the one
// asked for), then the address effect; Back fires popstate, which restores.

const KNOWN = ["venue", "brand-pack", "lead-form", "integrations", "menu", "email", "team"] as const;
type Sub = typeof KNOWN[number];

function fakeBrowser(start: string) {
  const entries = [start];
  let i = 0;
  const loc = () => { const [pathname, q] = entries[i].split("?"); return { pathname, search: q ? `?${q}` : "" }; };
  return {
    entries, get index() { return i; }, loc,
    push(u: string) { entries.splice(i + 1); entries.push(u); i++; },
    replace(u: string) { entries[i] = u; },
    back() { if (i > 0) i--; return i; },
  };
}

type VenuePart = "details" | "profile" | "spaces";
const VENUE_PARTS: readonly string[] = ["details", "profile", "spaces"];

function dashboard(start: string, who: SettingsWho) {
  const h = fakeBrowser(start);
  const isSub = (v: string | null): v is Sub => v !== null && (KNOWN as readonly string[]).includes(v);
  const r0 = readSettingsPlace(h.loc().search);
  let asked: Sub = isSub(r0.sub) ? r0.sub : "venue";
  // Venue's part (Details, Profile, Spaces), as Dashboard's venueSettingsSection.
  let venuePart: VenuePart = asked === "venue" && VENUE_PARTS.includes(r0.stab ?? "") ? r0.stab as VenuePart : "details";
  const partOf = (sub: Sub) => (sub === "venue" ? venuePart : null);
  let last: SettingsAddressMemo = { active: false, shown: "", asked: "" };
  const shownSub = () => shownSettingsSection<Sub>(asked, KNOWN, who, "venue");
  const draw = () => {
    if (!h.loc().search.includes("tab=settings")) return;
    const place = settingsPlace(shownSub(), partOf(shownSub()));
    const now = { active: true, shown: settingsPlaceKey(place), asked: settingsPlaceKey(settingsPlace(asked, partOf(asked))) };
    const was = last;
    last = now;
    const change = settingsAddressUpdate(was, now, place, h.loc());
    if (change?.action === "push") h.push(change.url);
    else if (change) h.replace(change.url);
  };
  draw();
  return {
    h,
    shown: shownSub,
    get part() { return venuePart; },
    choose(sub: Sub) { asked = sub; draw(); },
    /** Venue's Details / Profile / Spaces buttons. */
    choosePart(part: VenuePart) { venuePart = part; draw(); },
    back() {
      h.back();
      const r = readSettingsPlace(h.loc().search);
      if (h.loc().search.includes("tab=settings")) {
        // Dashboard's onRestore.
        asked = isSub(r.sub) ? r.sub : "venue";
        const s = shownSettingsSection<Sub>(asked, KNOWN, who, "venue");
        venuePart = s === "venue" && asked === "venue" && VENUE_PARTS.includes(r.stab ?? "") ? r.stab as VenuePart : "details";
        const showing = settingsPlaceKey(settingsPlace(s, partOf(s)));
        last = { active: true, shown: showing, asked: showing };
      }
      draw();
    },
    /** What the login may open arrives after the first draw. */
    setWho(next: typeof who) { who = next; draw(); },
  };
}

describe("Back from a Settings section this login can't open", () => {
  const manager = { canManageAccount: false, canSeeWaitlist: false };
  const owner = { canManageAccount: true, canSeeWaitlist: false };

  it("a manager sent to Brand Pack sees Venue, and Back leaves Settings", () => {
    const d = dashboard("/dashboard?tab=overview", manager);
    d.h.push("/dashboard?tab=settings&sub=brand-pack");
    d.back(); d.h.push("/dashboard?tab=settings&sub=brand-pack"); // the link, opened from the Overview
    d.choose("brand-pack");
    expect(d.shown()).toBe("venue");
    expect(d.h.entries).toEqual(["/dashboard?tab=overview", "/dashboard?tab=settings&sub=venue"]);
    d.back();
    expect(d.h.loc().search).toBe("?tab=overview");
  });

  it("a page loaded at a refused section rewrites its own entry, adding none", () => {
    const d = dashboard("/dashboard?tab=settings&sub=integrations", manager);
    expect(d.shown()).toBe("venue");
    expect(d.h.entries).toEqual(["/dashboard?tab=settings&sub=venue"]);
  });

  it("a refused section that only shows once the login is known is a correction, not a choice", () => {
    const d = dashboard("/dashboard?tab=settings&sub=team", owner); // still loading: looks like an owner
    expect(d.shown()).toBe("team");
    d.setWho(manager);
    expect(d.shown()).toBe("venue");
    expect(d.h.entries).toEqual(["/dashboard?tab=settings&sub=venue"]);
  });

  it("Back onto an old entry for a refused section rewrites it and carries on back", () => {
    const d = dashboard("/dashboard?tab=overview", manager);
    d.h.push("/dashboard?tab=settings&sub=brand-pack"); // left from before the fix
    d.h.push("/dashboard?tab=settings&sub=email");
    d.back();
    expect(d.shown()).toBe("venue");
    expect(d.h.entries).toEqual(["/dashboard?tab=overview", "/dashboard?tab=settings&sub=venue", "/dashboard?tab=settings&sub=email"]);
    d.back();
    expect(d.h.loc().search).toBe("?tab=overview");
  });

  it("sections the person chooses still get their own entry", () => {
    const d = dashboard("/dashboard?tab=settings&sub=venue", owner);
    d.choose("email");
    d.choose("brand-pack");
    expect(d.h.entries).toEqual(["/dashboard?tab=settings&sub=venue", "/dashboard?tab=settings&sub=email", "/dashboard?tab=settings&sub=brand-pack"]);
    d.back();
    expect(d.shown()).toBe("email");
    d.back();
    expect(d.shown()).toBe("venue");
  });

  it("settingsHistoryStep: only a new choice that changes what shows is pushed", () => {
    const m = (shown: string, asked: string, active = true): SettingsAddressMemo => ({ active, shown, asked });
    expect(settingsHistoryStep(m("venue|", "venue|"), m("email|", "email|"))).toBe("push");
    expect(settingsHistoryStep(m("brand-pack|", "brand-pack|"), m("venue|", "brand-pack|"))).toBe("replace");
    expect(settingsHistoryStep(m("venue|", "venue|"), m("venue|", "integrations|"))).toBe("replace");
    expect(settingsHistoryStep(m("", "", false), m("email|", "email|"))).toBe("replace");
    // Still on a refused section's Venue: a new part is a choice.
    expect(settingsHistoryStep(m("venue|", "integrations|"), m("venue|spaces", "integrations|"))).toBe("push");
  });

  it("an owner moving between Venue's parts gets a Back step for each", () => {
    const d = dashboard("/dashboard?tab=overview", owner);
    d.h.push("/dashboard?tab=settings&sub=venue");
    d.back(); d.h.push("/dashboard?tab=settings&sub=venue"); d.choose("venue");
    d.choosePart("spaces");
    d.choosePart("profile");
    expect(d.h.entries).toEqual([
      "/dashboard?tab=overview", "/dashboard?tab=settings&sub=venue",
      "/dashboard?tab=settings&sub=venue&stab=spaces", "/dashboard?tab=settings&sub=venue&stab=profile",
    ]);
  });

  it("after landing on a refused section, Venue's parts still get a Back step each, as for an owner", () => {
    // A manager follows a Xero or NowBookIt link (?sub=integrations) from the Overview.
    const d = dashboard("/dashboard?tab=overview", manager);
    d.h.push("/dashboard?tab=settings&sub=integrations");
    d.back(); d.h.push("/dashboard?tab=settings&sub=integrations"); d.choose("integrations");
    expect(d.shown()).toBe("venue");
    d.choosePart("spaces");
    d.choosePart("profile");
    expect(d.h.entries).toEqual([
      "/dashboard?tab=overview", "/dashboard?tab=settings&sub=venue",
      "/dashboard?tab=settings&sub=venue&stab=spaces", "/dashboard?tab=settings&sub=venue&stab=profile",
    ]);
    d.back();
    expect([d.shown(), d.part]).toEqual(["venue", "spaces"]);
    d.back();
    expect([d.shown(), d.part]).toEqual(["venue", "details"]);
    d.back();
    expect(d.h.loc().search).toBe("?tab=overview");
  });

  it("a page loaded at a refused section, then Venue's parts: Back walks through them", () => {
    const d = dashboard("/dashboard?tab=settings&sub=integrations", manager);
    d.choosePart("profile");
    d.choosePart("details");
    expect(d.h.entries).toEqual([
      "/dashboard?tab=settings&sub=venue", "/dashboard?tab=settings&sub=venue&stab=profile", "/dashboard?tab=settings&sub=venue",
    ]);
    d.back();
    expect(d.part).toBe("profile");
    d.back();
    expect(d.part).toBe("details");
    expect(d.h.index).toBe(0);
  });
});
