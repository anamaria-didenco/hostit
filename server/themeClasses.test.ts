import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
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
