import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { COLOUR_THEMES, COLOUR_THEME_KEYS, DEFAULT_THEME, normaliseThemeKey } from "../shared/themes";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { venueSettings } from "../drizzle/schema";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("one colour scheme setting", () => {
  it("offers exactly the schemes the stylesheet has", () => {
    const css = src("client/src/index.css");
    const inCss = Array.from(css.matchAll(/^\[data-theme="([\w-]+)"\]/gm), m => m[1]).sort();
    expect([...COLOUR_THEME_KEYS].sort()).toEqual(inCss);
    expect(COLOUR_THEME_KEYS).not.toContain("blush");
    expect(new Set(COLOUR_THEMES.map(t => t.label)).size).toBe(COLOUR_THEMES.length);
  });

  it("reads a key with no scheme behind it (the old Blush) as the default", () => {
    expect(normaliseThemeKey("blush")).toBe(DEFAULT_THEME);
    expect(normaliseThemeKey(null)).toBe("sage");
    expect(normaliseThemeKey(" matcha ")).toBe("matcha");
  });

  it("the header button only changes the font; Settings' tiles come from the same list", () => {
    const switcher = src("client/src/components/ThemeSwitcher.tsx");
    expect(switcher).not.toMatch(/setColourTheme|COLOUR_THEMES/);
    const dash = src("client/src/pages/Dashboard.tsx");
    expect(dash).not.toContain("'blush'");
    expect(dash).not.toMatch(/setAttribute\(\s*['"]data-theme/);
    expect(dash).toContain("COLOUR_THEMES.map(");
  });

  it("each font in the header's Font dialog has its own name", () => {
    const ctxSrc = src("client/src/contexts/ThemeContext.tsx");
    const list = ctxSrc.slice(ctxSrc.indexOf("export const FONT_THEMES"), ctxSrc.indexOf("];", ctxSrc.indexOf("export const FONT_THEMES")));
    const labels = Array.from(list.matchAll(/label:\s*"([^"]+)"/g), m => m[1]);
    expect(labels.length).toBeGreaterThan(1);
    expect(new Set(labels).size).toBe(labels.length);
    expect(list).toMatch(/id: "modern",\s*label: "Modern"/);
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 960000 + Math.floor(Math.random() * 9999);
function ctx(): TrpcContext {
  return {
    user: { id: OWNER, openId: `themes-${OWNER}`, email: "owner@example.test", name: "Theme Test", loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() } as any,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
}

d("venue.update stores a real colour scheme (DB)", () => {
  const caller = appRouter.createCaller(ctx());
  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({ id: OWNER as any, ownerId: OWNER, name: "Theme Venue", slug: `themes-${OWNER}` });
  });
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });
  const saved = async () => {
    const db = (await getDb())!;
    return (await db.select({ k: venueSettings.themeKey }).from(venueSettings).where(eq(venueSettings.ownerId, OWNER)))[0].k;
  };

  it("keeps a scheme the app has, and saves the old Blush as the default", async () => {
    await caller.venue.update({ themeKey: "claret" });
    expect(await saved()).toBe("claret");
    await caller.venue.update({ themeKey: "blush" });
    expect(await saved()).toBe("sage");
  });
});
