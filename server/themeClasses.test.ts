import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import ts from "typescript";
import { contrastRatio, parseColor } from "../shared/contrast";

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
// scheme. Icons are held to the same line as text, to keep the rule simple.

const PLAIN_BG = new Set(["bg-forest", "bg-sage-green", "bg-teal", "bg-blue", "bg-burgundy", "bg-primary"]);
const DARK_BG = new Set(["bg-forest-dark", "bg-sage-dark", "bg-teal-dark", "bg-burg-dark", "bg-primary-dark"]);
/** bg- utilities that aren't a colour, or are a light wash over the header. */
const NOT_OWN_BG = /^bg-(?:(?:white|black|cream)\/(?:\[0?\.[01]\d*\]|[0-9]|1[0-9]|20)|transparent|cover|contain|center|top|bottom|left|right|no-repeat|repeat\S*|fixed|local|scroll|none|auto|clip-\S+|origin-\S+|blend-\S+)$/;
/** States that don't count: disabled controls are exempt, print is on paper. */
const SKIP_STATE = /(?:^|:)(?:disabled|aria-disabled|print|placeholder):/;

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

type HeaderText = { at: string; bg: "plain" | "dark"; cls: string };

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
  const visit = (node: ts.Node, bg: "plain" | "dark" | null) => {
    const el = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (el) {
      const c = classes(el);
      if (c.some(x => DARK_BG.has(x))) bg = "dark";
      else if (c.some(x => PLAIN_BG.has(x))) bg = "plain";
      else if (c.some(x => x.startsWith("bg-") && !NOT_OWN_BG.test(x))) bg = null;
      if (bg) {
        const line = sf.getLineAndCharacterOfPosition(el.getStart(sf)).line + 1;
        for (const x of c) if (!SKIP_STATE.test(x) && lightText(x)) out.push({ at: `${name}:${line}`, bg, cls: x });
      }
    }
    ts.forEachChild(node, ch => visit(ch, bg));
  };
  visit(sf, null);
  return out;
}

function headerFailures(found: HeaderText[]): string[] {
  const bad: string[] = [];
  for (const h of found) {
    const fg = lightText(h.cls)!;
    const low = schemes.map(([name, t]) => {
      const bg = paint(rule(h.bg === "dark" ? ".bg-forest-dark" : ".bg-forest"), t);
      return [name, contrastRatio(fg, bg)] as const;
    }).filter(([, r]) => r < 4.5);
    if (low.length) bad.push(`${h.at} ${h.cls} on ${h.bg === "dark" ? ".bg-forest-dark" : ".bg-forest"}: ${low.map(([n, r]) => `${n} ${r.toFixed(2)}`).join(", ")}`);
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
