import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import ts from "typescript";
import { composite, contrastRatio, parseColor } from "../shared/contrast";

// The old colour classes (.bg-forest, .text-forest, .bg-sage-green,
// .bg-forest-dark, .bg-sage-tint…) paint the app's headers, nav, buttons and
// drawers. They were hard-coded to VenueFlow blue, so picking Forest or Claret
// in Settings › Theme left the shell blue. They now follow the scheme's
// --primary; this checks that, and that every scheme still reads.

const CSS = readFileSync(new URL("../client/src/index.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function tokens(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const root = tokens(/:root\s*\{([^}]*)\}/.exec(CSS)![1]);
const schemes: [string, Record<string, string>][] = [[":root", root]];
for (const m of CSS.matchAll(/\[data-theme="([\w-]+)"\]\s*\{([^}]*)\}/g)) schemes.push([m[1], { ...root, ...tokens(m[2]) }]);

/** The declaration a one-line utility rule makes, e.g. rule(".bg-forest"). */
function rule(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
  const m = new RegExp(`(?:^|\\n)\\s*${esc}\\s*\\{\\s*[\\w-]+\\s*:\\s*([^;]+);\\s*\\}`).exec(CSS);
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[1].trim();
}

/** A value with the scheme's var()s filled in, as the browser paints it. */
function paint(value: string, t: Record<string, string>): string {
  return value.replace(/var\(--([\w-]+)\)/g, (_, k) => {
    if (!t[k]) throw new Error(`--${k} isn't set`);
    return t[k];
  });
}

const PLAIN = [".text-sage-green", ".text-forest", ".text-teal", ".text-burgundy", ".text-blue",
  ".bg-sage-green", ".bg-forest", ".bg-teal", ".bg-burgundy", ".bg-blue",
  ".border-sage-green", ".border-forest", ".border-teal", ".border-burgundy"];
const DARK = [".text-sage-dark", ".bg-sage-dark", ".bg-forest-dark", ".bg-teal-dark", ".bg-burg-dark", ".border-sage-dark"];
const TINT = [".bg-sage-tint"];
const LIGHT = [".text-sage-light", ".bg-sage-light"];

describe("the old colour classes follow the colour scheme", () => {
  it("name no fixed colour, only the scheme's primary", () => {
    for (const sel of [...PLAIN, ...DARK, ...TINT, ...LIGHT]) {
      const v = rule(sel);
      expect(v, sel).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|oklch\(/i);
      expect(v, sel).toContain("var(--primary)");
    }
    for (const sel of PLAIN) expect(rule(sel), sel).toBe("var(--primary)");
  });

  it("each family shares one shade", () => {
    expect(new Set(DARK.map(rule)).size).toBe(1);
    expect(new Set(LIGHT.map(rule)).size).toBe(1);
  });

  it("the buttons, rules and skip link that used the same blue follow it too", () => {
    const blues = /#2f5488|#1f3a63|#25426c|#6b98e7|#e8edf6/i;
    for (const sel of [".btn-teal, .btn-forest", ".btn-teal:hover, .btn-forest:hover", ".vf-btn-primary:hover:not(:disabled)",
      ".btn-terra-outline, .btn-gold-outline", ".btn-terra-outline:hover, .btn-gold-outline:hover",
      ".terra-rule::before, .terra-rule::after,\n  .gold-rule::before, .gold-rule::after",
      ".input-paradiso:focus, .input-dante:focus", ".skip-link"]) {
      const at = CSS.indexOf(`${sel} {`);
      expect(at, sel).toBeGreaterThan(-1);
      const body = CSS.slice(at, CSS.indexOf("}", at));
      expect(body, sel).not.toMatch(blues);
      expect(body, sel).toContain("var(--primary)");
    }
  });

  it("look as they did in the default scheme", () => {
    const near = (a: string, b: string) => {
      const x = parseColor(a)!, y = parseColor(b)!;
      return Math.max(...[0, 1, 2].map(i => Math.abs(x[i] - y[i])));
    };
    expect(near(paint(rule(".bg-forest"), root), "#2f5488")).toBeLessThan(1);
    expect(near(paint(rule(".bg-forest-dark"), root), "#1f3a63")).toBeLessThan(8);
    expect(near(paint(rule(".bg-sage-tint"), root), "#e8edf6")).toBeLessThan(8);
  });
});

describe("every scheme reads on the shell", () => {
  const CREAM = "#fffdf9", WHITE = "#ffffff", INK = "#211d18";
  for (const [name, t] of schemes) {
    it(`${name}: cream and white on the headers and buttons, the dark shade on the tint`, () => {
      const primary = paint(rule(".bg-forest"), t);
      const dark = paint(rule(".bg-forest-dark"), t);
      const tint = paint(rule(".bg-sage-tint"), t);
      const problems: string[] = [];
      const need = (fg: string, bg: string, min: number, what: string) => {
        const r = contrastRatio(fg, bg);
        if (r < min) problems.push(`${what}: ${r.toFixed(2)}:1`);
      };
      for (const fg of [CREAM, WHITE]) {
        need(fg, primary, 4.5, `${fg} on .bg-forest`);
        need(fg, dark, 4.5, `${fg} on .bg-forest-dark`);
      }
      // Text on the tint (the selected nav item, chips, sent emails, the
      // deposit row) is .text-sage-dark or ink. Plain primary text on it only
      // reaches 4.2:1 in Seafoam, so it's kept for edges and large text.
      need(paint(rule(".text-sage-dark"), t), tint, 4.5, ".text-sage-dark on .bg-sage-tint");
      need(INK, tint, 4.5, ".text-ink on .bg-sage-tint");
      need(primary, tint, 3, ".border-forest on .bg-sage-tint");
      // The gold eyebrow on the dark headers (Invoice, Send to Xero).
      need(rule(".text-gold-bright"), dark, 4.5, ".text-gold-bright on .bg-forest-dark");
      // The focus ring painted on the dark headers.
      const ring = /:focus-visible\s*\{\s*outline-color:\s*([^;]+?)\s*!important;\s*\}/.exec(CSS.slice(CSS.indexOf(":is(.bg-forest, .bg-forest-dark")))![1];
      expect(ring).toContain("var(--primary)");
      need(paint(ring, t), dark, 3, "focus ring on .bg-forest-dark");
      need(paint(ring, t), primary, 3, "focus ring on .bg-forest");
      expect(problems).toEqual([]);
    });
  }

  it("found the schemes", () => {
    expect(schemes.map(([n]) => n)).toEqual(expect.arrayContaining([":root", "sage", "forest", "dusty-merlot", "charcoal", "claret"]));
  });
});

describe("color-mix in oklab", () => {
  it("mixes like the browser", () => {
    // 50% black and white in oklab is L 0.5, about #636363.
    const grey = parseColor("color-mix(in oklab, white 50%, black)")!;
    expect(grey[0]).toBeGreaterThan(95);
    expect(grey[0]).toBeLessThan(104);
    expect(parseColor("color-mix(in oklab, #2f5488 100%, black)")!.slice(0, 3).map(Math.round)).toEqual([47, 84, 136]);
    expect(parseColor("color-mix(in oklab, oklch(0.34 0.08 145) 78%, black)")).not.toBeNull();
    expect(parseColor("color-mix(in oklab, #2f5488 18%, transparent)")![3]).toBeCloseTo(0.18, 5);
  });
});

// ── Text on the scheme-coloured headers ─────────────────────────────────────
// Dialog and page headers are painted with .bg-forest / .bg-sage-green (the
// scheme's primary) or .bg-forest-dark (its dark shade). In the default blue,
// see-through cream and white (text-cream/70, text-white/50…) and the amber
// .text-gold all read, but Seafoam, Retro Warm and Matcha have a lighter
// primary, where they fell to 2-4:1. So this reads every component: any
// light text or icon colour on an element inside one of those headers (and not
// on a panel with its own background) must reach 4.5:1 on that header in every
// scheme. Icons are held to the same line as text, to keep the rule simple. A
// white or cream wash under it (bg-white/20, hover:bg-white/10…) counts too, at
// its strongest state: on Seafoam's primary even a 5% white wash takes white
// text below 4.5:1, so buttons on these headers darken instead (bg-black/15).

const PLAIN_BG = new Set(["bg-forest", "bg-sage-green", "bg-teal", "bg-blue", "bg-burgundy", "bg-primary"]);
const DARK_BG = new Set(["bg-forest-dark", "bg-sage-dark", "bg-teal-dark", "bg-burg-dark", "bg-primary-dark"]);
/** bg- utilities that aren't a colour, or are a light wash over the header. */
const NOT_OWN_BG = /^bg-(?:(?:white|black|cream)\/(?:\[0?\.[01]\d*\]|[0-9]|1[0-9]|20)|transparent|cover|contain|center|top|bottom|left|right|no-repeat|repeat\S*|fixed|local|scroll|none|auto|clip-\S+|origin-\S+|blend-\S+)$/;
/** States that don't count: disabled controls are exempt, print is on paper. */
const SKIP_STATE = /(?:^|:)(?:disabled|aria-disabled|print|placeholder):/;
/** A light wash in any state (bg-white/20, hover:bg-cream/10); group 2 is its %. */
const LIGHT_WASH = /^((?:[\w-]+:)*)bg-(?:white|cream)\/(\d+)$/;

/** The colour a light text class paints, or null for anything else. */
function lightText(cls: string): string | null {
  const c = cls.replace(/^(?:[\w-]+:)*/, "");
  let m = /^text-(cream|white)(?:\/(\d+))?$/.exec(c);
  if (m) {
    const rgb = m[1] === "cream" ? "255,253,249" : "255,255,255";
    return m[2] ? `rgba(${rgb},${+m[2] / 100})` : `rgb(${rgb})`;
  }
  if (c === "text-gold" || c === "text-terra" || c === "text-sienna" || c === "text-amber") return "#b07c25";
  if (c === "text-gold-bright") return rule(".text-gold-bright");
  m = /^text-\[(#[0-9a-fA-F]{6})\](?:\/(\d+))?$/.exec(c);
  if (m) {
    const [r, g, b] = parseColor(m[1])!;
    if ((r + g + b) / 3 > 150) return m[2] ? `rgba(${r},${g},${b},${+m[2] / 100})` : m[1];
  }
  return null;
}

/** wash: the share of white painted over the header under this text (0-1). */
type HeaderText = { at: string; bg: "plain" | "dark"; cls: string; wash: number };

/** Every light text class inside a scheme-coloured header in a .tsx source. */
function headerTexts(source: string, name: string): HeaderText[] {
  const sf = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: HeaderText[] = [];
  const classes = (el: ts.JsxOpeningLikeElement): string[] => {
    for (const a of el.attributes.properties) {
      if (ts.isJsxAttribute(a) && a.name.getText(sf) === "className" && a.initializer) {
        return a.initializer.getText(sf).split(/[\s'"`{}()?$,]+/).filter(x => x && x !== ":");
      }
    }
    return [];
  };
  const visit = (node: ts.Node, bg: "plain" | "dark" | null, wash: number) => {
    const el = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (el) {
      const c = classes(el);
      if (c.some(x => DARK_BG.has(x))) { bg = "dark"; wash = 0; }
      else if (c.some(x => PLAIN_BG.has(x))) { bg = "plain"; wash = 0; }
      else if (c.some(x => x.startsWith("bg-") && !NOT_OWN_BG.test(x))) bg = null;
      if (bg) {
        const own = Math.max(0, ...c.filter(x => !SKIP_STATE.test(x)).map(x => LIGHT_WASH.exec(x)).map(m => (m ? +m[2] / 100 : 0)));
        wash = 1 - (1 - wash) * (1 - own);
        const line = sf.getLineAndCharacterOfPosition(el.getStart(sf)).line + 1;
        for (const x of c) if (!SKIP_STATE.test(x) && lightText(x)) out.push({ at: `${name}:${line}`, bg, cls: x, wash });
      }
    }
    ts.forEachChild(node, ch => visit(ch, bg, wash));
  };
  visit(sf, null, 0);
  return out;
}

function headerFailures(found: HeaderText[]): string[] {
  const bad: string[] = [];
  for (const h of found) {
    const fg = lightText(h.cls)!;
    const low = schemes.map(([name, t]) => {
      const header = paint(rule(h.bg === "dark" ? ".bg-forest-dark" : ".bg-forest"), t);
      const bg = h.wash ? composite(parseColor(`rgba(255,255,255,${h.wash})`)!, parseColor(header)!) : header;
      return [name, contrastRatio(fg, bg)] as const;
    }).filter(([, r]) => r < 4.5);
    const on = `${h.bg === "dark" ? ".bg-forest-dark" : ".bg-forest"}${h.wash ? ` + ${Math.round(h.wash * 100)}% white` : ""}`;
    if (low.length) bad.push(`${h.at} ${h.cls} on ${on}: ${low.map(([n, r]) => `${n} ${r.toFixed(2)}`).join(", ")}`);
  }
  return bad;
}

const SRC = fileURLToPath(new URL("../client/src", import.meta.url));
function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? tsxFiles(p) : p.endsWith(".tsx") ? [p] : [];
  });
}

describe("text on the scheme-coloured headers", () => {
  it("catches see-through and amber text, and stops at a panel with its own background", () => {
    const found = headerTexts(`
      const A = () => (
        <div className="bg-forest px-5 py-4">
          <div className="text-cream">TITLE</div>
          <p className="text-cream/70">Subtitle</p>
          <button className={\`\${busy ? "opacity-50" : ""} text-white/50 hover:text-white\`}><X /></button>
          <span className="text-gold">EYEBROW</span>
          <div className="bg-white p-2"><span className="text-white/50">on its own panel</span></div>
          <button disabled className="disabled:text-white/40 text-white">Off</button>
        </div>
      );`, "fixture.tsx");
    expect(found.map(f => f.cls)).toEqual(["text-cream", "text-cream/70", "text-white/50", "hover:text-white", "text-gold", "text-white"]);
    expect(headerFailures(found).map(f => f.split(" ")[1])).toEqual(["text-cream/70", "text-white/50", "text-gold"]);
    // The dark shade carries more: 85% cream reads on it everywhere.
    expect(headerFailures(headerTexts(`<div className="bg-forest-dark"><p className="text-cream/85">x</p></div>`, "f.tsx"))).toEqual([]);
    // A light wash under solid white text (at rest or on hover) fails on the
    // plain header; a dark wash passes, and so does a light one on the dark shade.
    const washed = headerTexts(`
      <div className="bg-forest">
        <button className="bg-white/20 text-white"><span>AI PASTE</span></button>
        <button className="hover:bg-white/10 text-white">x</button>
        <button className="bg-black/15 hover:bg-black/25 text-white">NEW</button>
      </div>`, "f.tsx");
    expect(washed.map(w => [w.cls, Math.round(w.wash * 100)])).toEqual([["text-white", 20], ["text-white", 10], ["text-white", 0]]);
    expect(headerFailures(washed).map(f => f.split(":")[1].split(" ")[0])).toEqual(["3", "4"]);
    expect(headerFailures(headerTexts(`<div className="bg-forest-dark"><button className="hover:bg-white/10 text-cream">x</button></div>`, "f.tsx"))).toEqual([]);
  });

  it("every light text and icon inside one reads in every scheme", () => {
    const found = tsxFiles(SRC).flatMap(f => headerTexts(readFileSync(f, "utf8"), f.slice(SRC.length + 1)));
    // The dialogs named in the finding are among those checked.
    const files = new Set(found.map(f => f.at.split(":")[0]));
    for (const f of ["components/DayTitle.tsx", "components/PrintWeekModal.tsx", "pages/Dashboard.tsx", "pages/RunsheetBuilder.tsx"]) expect(files, f).toContain(f);
    expect(found.length).toBeGreaterThan(150);
    expect(headerFailures(found)).toEqual([]);
  });
});

// ── The desktop sidebar and the rest of the in-app chrome ───────────────────
// The sidebar was an inline VenueFlow blue whatever the scheme, and many
// headers and buttons were bg-[#2f5488]. The sidebar now uses the scheme's own
// --sidebar colours (the default's is the same blue; every scheme's is dark),
// and the headers and buttons the scheme's primary.

/** A token from the @theme inline block, e.g. themeToken("color-primary-dark"). */
function themeToken(name: string): string {
  const block = /@theme inline\s*\{([^}]*)\}/.exec(CSS)![1];
  const m = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(block);
  if (!m) throw new Error(`no --${name} in @theme inline`);
  return m[1].trim();
}
const DASHBOARD = readFileSync(new URL("../client/src/pages/Dashboard.tsx", import.meta.url), "utf8");
const SIDEBAR = DASHBOARD.slice(DASHBOARD.indexOf('<aside aria-label="Main sidebar"'), DASHBOARD.indexOf("</aside>", DASHBOARD.indexOf('<aside aria-label="Main sidebar"')));
const over = (top: string, bottom: string) => composite(parseColor(top)!, parseColor(bottom)!);

describe("the desktop sidebar follows the colour scheme", () => {
  it("paints with the scheme's sidebar tokens, not a fixed blue", () => {
    expect(SIDEBAR.length).toBeGreaterThan(1000);
    const aside = SIDEBAR.slice(0, SIDEBAR.indexOf(">"));
    expect(aside).toContain("bg-sidebar");
    expect(aside).toContain("text-sidebar-foreground");
    expect(aside).not.toMatch(/style=/);
    // No fixed hex colour anywhere in it (translucent white/black washes are fine).
    expect(SIDEBAR).not.toMatch(/#[0-9a-fA-F]{6}\b/);
    expect(themeToken("color-sidebar-muted")).toContain("var(--sidebar)");
  });

  for (const [name, t] of schemes) {
    it(`${name}: every sidebar text, pill, badge and ring reads`, () => {
      const bg = t.sidebar, fg = t["sidebar-foreground"];
      const muted = paint(themeToken("color-sidebar-muted"), t);
      const pill = over("rgba(255,255,255,0.14)", bg);
      const hover = over("rgba(255,255,255,0.08)", bg);
      const badge = composite(parseColor("rgba(0,0,0,0.22)")!, pill);
      const invoiceHover = paint(/hover:bg-\[(color-mix\([^\]]+\))\]/.exec(SIDEBAR)![1].replace(/_/g, " "), t);
      const ring = paint(/\.vf-sidebar :focus-visible\s*\{\s*outline-color:\s*([^;]+?)\s*!important/.exec(CSS)![1], t);
      const problems: string[] = [];
      const need = (f: string | ReturnType<typeof composite>, b: string | ReturnType<typeof composite>, min: number, what: string) => {
        const r = contrastRatio(f, b);
        if (r < min) problems.push(`${what}: ${r.toFixed(2)}:1`);
      };
      need(fg, bg, 4.5, "sidebar text");
      need(muted, bg, 4.5, "idle nav item and venue name");
      need(muted, hover, 3, "idle nav icon under the pointer");
      need("#ffffff", hover, 4.5, "nav item under the pointer");
      need("#ffffff", pill, 4.5, "current nav item");
      need("#ffffff", badge, 4.5, "Enquiries count");
      need(bg, "#ffffff", 4.5, "INVOICE button");
      need(bg, invoiceHover, 4.5, "INVOICE button under the pointer");
      need(ring, bg, 3, "focus ring");
      expect(problems).toEqual([]);
    });
  }
});

describe("the primary dark shade", () => {
  it("is the same shade as .bg-forest-dark", () => {
    expect(themeToken("color-primary-dark")).toBe(rule(".bg-forest-dark"));
  });
  for (const [name, t] of schemes) {
    it(`${name}: carries text on a primary tint, and white on it`, () => {
      const dark = paint(themeToken("color-primary-dark"), t);
      for (const pct of [5, 8, 10]) {
        const tint = over(`color-mix(in oklab, ${t.primary} ${pct}%, transparent)`, "#ffffff");
        expect(contrastRatio(dark, tint), `text-primary-dark on bg-primary/${pct}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrastRatio("#ffffff", dark)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe("no in-app screen paints fixed VenueFlow blue chrome", () => {
  // The sign-in, sign-up, home and embed-docs pages are VenueFlow's own, shown
  // before a venue (and its scheme) is known. StatusManager's "VenueFlow" is a
  // status colour a venue can pick, not chrome.
  const ALLOWED = new Set(["pages/Login.tsx", "pages/Signup.tsx", "pages/Home.tsx", "pages/EmbedDocs.tsx", "components/StatusManager.tsx"]);
  it("uses the scheme's classes instead of bg-[#2f5488] and friends", () => {
    const blue = /(?:bg|text|border|ring|outline|accent|fill|stroke|shadow)-\[[^\]]*#(?:2f5488|1f3a63|25426c|264469|e8edf6|6b98e7|bcd2f2|eef2f8|d6deea|f3f6fb|a9c8f2)[^\]]*\]/gi;
    const files = [...tsxFiles(SRC), join(SRC, "lib/sessionExpiry.ts")];
    const found: string[] = [];
    for (const f of files) {
      const rel = f.slice(SRC.length + 1);
      if (ALLOWED.has(rel)) continue;
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(blue)) found.push(`${rel}: ${m[0]}`);
    }
    expect(found).toEqual([]);
  });
});
