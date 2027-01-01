/**
 * Menu packages on a proposal are ordinary pricing lines. A package is
 * "picked" when its line is on the proposal; picking adds the line and
 * unpicking removes it, so saving can never add a package a second time.
 *
 * Saves before this fix appended the picked packages to lines that already
 * held them, so one package could appear twice. These helpers find and remove
 * those copies.
 */
export type PricingLine = { description: string; qty: number; unitPrice: number; total: number };

const PACKAGE_PREFIX: Record<string, string> = {
  food: "🍽 Food Package",
  beverages: "🍷 Beverages Package",
  food_and_beverages: "🍽🍷 Food & Beverages Package",
};

/** The pricing-line text for a package, e.g. "🍽 Food Package: Shared Franco". */
export function packageLineDescription(pkg: { type?: string | null; name: string }): string {
  return `${PACKAGE_PREFIX[pkg.type ?? ""] ?? PACKAGE_PREFIX.food_and_beverages}: ${pkg.name}`;
}

const PACKAGE_LINE_RE = /^(🍽🍷 Food & Beverages Package|🍽 Food Package|🍷 Beverages Package): /u;
export function isPackageLine(description: string | null | undefined): boolean {
  return PACKAGE_LINE_RE.test(String(description ?? ""));
}

/** Package lines that appear more than once, by name, with how many extra copies. */
export function duplicatePackageLines(lines: PricingLine[]): Array<{ description: string; extra: number }> {
  const counts = new Map<string, number>();
  for (const l of lines) if (isPackageLine(l.description)) counts.set(l.description, (counts.get(l.description) ?? 0) + 1);
  return Array.from(counts.entries()).filter(([, n]) => n > 1).map(([description, n]) => ({ description, extra: n - 1 }));
}

/** The lines with every repeated package line after the first removed. Other lines are untouched. */
export function withoutDuplicatePackageLines<T extends PricingLine>(lines: T[]): T[] {
  const seen = new Set<string>();
  return lines.filter(l => {
    if (!isPackageLine(l.description)) return true;
    if (seen.has(l.description)) return false;
    seen.add(l.description);
    return true;
  });
}

/** The package name from its line ("🍽 Food Package: Shared Franco" → "Shared Franco"). */
export function packageNameFromLine(description: string): string {
  return description.replace(PACKAGE_LINE_RE, "");
}

/**
 * Every pricing-line text that means this package: its current one, then any
 * it had before a rename or a change of kind. A proposal's line keeps the
 * text it was sent with, so a renamed package is still recognised on it.
 */
export function packageLines(pkg: { type?: string | null; name: string; previousLines?: unknown }): string[] {
  const previous = Array.isArray(pkg.previousLines) ? pkg.previousLines.filter((l): l is string => typeof l === "string") : [];
  const current = packageLineDescription(pkg);
  return [current, ...previous.filter(l => l !== current)];
}

/** True when this pricing line is this package (under its current or an earlier name). */
export function lineIsPackage(pkg: { type?: string | null; name: string; previousLines?: unknown }, description: string): boolean {
  return packageLines(pkg).includes(description);
}

/** The earlier line texts to keep after an edit: the old text is added when
 *  the name or kind changes, and the new one never counts as "earlier". */
export function previousLinesAfterEdit(
  before: { type?: string | null; name: string; previousLines?: unknown },
  after: { type?: string | null; name: string },
): string[] {
  const now = packageLineDescription(after);
  const all = packageLines(before);
  return Array.from(new Set(all)).filter(l => l !== now);
}

/** What the line resolver needs to know about a package. */
export type LinePackage = { id: number; type?: string | null; name: string; previousLines?: unknown; archivedAt?: Date | string | null };

const archivedTime = (p: LinePackage) => (p.archivedAt ? new Date(p.archivedAt).getTime() || 0 : 0);

/**
 * The one package a proposal's pricing line stands for. More than one can
 * claim a line: a deleted package and a new one given the same name, a
 * package renamed away from a name another one now has, or two packages
 * saved with the same name before that was refused. The order is fixed:
 * a live package under its current name, then a live one under an earlier
 * name, then a deleted one under its name at the time, then under an earlier
 * one (most recently deleted first). Ties go to the oldest package.
 *
 * This is the pick for a draft, and for a line on a proposal that went out
 * before it was pinned. Once a proposal goes out, each line is pinned to the
 * package picked then (see packageForProposalLine), so a package made later
 * under an old name never takes over a proposal already sent.
 *
 * The proposal builder, the client's proposal page and PDF, the BEO and the
 * "already on N proposals" count all pick this way, so they agree on it.
 */
export function packageForLine<T extends LinePackage>(pkgs: readonly T[], line: string): T | null {
  if (!isPackageLine(line)) return null;
  const live = pkgs.filter(p => !p.archivedAt).sort((a, b) => a.id - b.id);
  const deleted = pkgs.filter(p => p.archivedAt).sort((a, b) => archivedTime(b) - archivedTime(a) || a.id - b.id);
  const current = (p: T) => packageLineDescription(p) === line;
  return live.find(current) ?? live.find(p => lineIsPackage(p, line))
    ?? deleted.find(current) ?? deleted.find(p => lineIsPackage(p, line)) ?? null;
}

/**
 * What a proposal that has gone out showed for one of its package lines,
 * saved on it (proposals.packageMenus) so a later change in Settings doesn't
 * change it. `packageId` is the package the line stood for at the time, or
 * null when no package did (then nothing is shown for the line). Copies saved
 * before the id was kept have none (undefined): their wording still counts.
 */
export type SavedPackageMenu = {
  line: string;
  packageId?: number | null;
  description: string | null;
  /** What the client's page and PDF list under the package ("what's on it"). */
  menu: string | null;
  /** What the kitchen sheet (BEO) prints: the written menu as typed, or the ticked items. */
  kitchenMenu?: string | null;
  pricePerHead?: string | null;
  customPriceLabel?: string | null;
};

const textOrNull = (v: unknown) => (typeof v === "string" ? v : null);

/** A proposal's saved copies, by line. Anything malformed is ignored. */
export function savedPackageMenus(value: unknown): Map<string, SavedPackageMenu> {
  const out = new Map<string, SavedPackageMenu>();
  if (!Array.isArray(value)) return out;
  for (const v of value) {
    if (!v || typeof v !== "object" || typeof (v as any).line !== "string") continue;
    const s = v as any;
    const packageId = typeof s.packageId === "number" ? s.packageId : s.packageId === null ? null : undefined;
    // Left out (not null) when an older copy didn't save it.
    const optional = (key: string) => (key in s ? textOrNull(s[key]) : undefined);
    out.set(s.line, {
      line: s.line, packageId,
      description: textOrNull(s.description), menu: textOrNull(s.menu), kitchenMenu: optional("kitchenMenu"),
      pricePerHead: optional("pricePerHead"), customPriceLabel: optional("customPriceLabel"),
    });
  }
  return out;
}

/** Which package each line stood for, from a proposal's saved copies (or
 *  the builder's own record of what was ticked). null: no package. */
export type PackagePins = ReadonlyMap<string, number | null> | Readonly<Record<string, number | null>>;

/** The package pins in a proposal's saved copies. */
export function packagePins(saved: unknown): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const [line, s] of Array.from(savedPackageMenus(saved))) if (s.packageId !== undefined) out.set(line, s.packageId);
  return out;
}

function pinFor(pins: PackagePins | undefined, line: string): number | null | undefined {
  if (!pins) return undefined;
  if (pins instanceof Map) return pins.get(line);
  return Object.prototype.hasOwnProperty.call(pins, line) ? (pins as Record<string, number | null>)[line] : undefined;
}

/**
 * The package a line on this proposal stands for. A line pinned when the
 * proposal went out keeps meaning that package, whatever has been renamed,
 * deleted or added since; any other line is picked as packageForLine does.
 */
export function packageForProposalLine<T extends LinePackage>(pkgs: readonly T[], line: string, pins?: PackagePins): T | null {
  if (!isPackageLine(line)) return null;
  const pinned = pinFor(pins, line);
  if (pinned === undefined) return packageForLine(pkgs, line);
  return pinned === null ? null : pkgs.find(p => p.id === pinned) ?? null;
}

/** The packages a proposal's lines stand for, one per package line, in line
 *  order (each package once). `pins`: see packageForProposalLine. */
export function packagesOnLines<T extends LinePackage>(pkgs: readonly T[], lines: ReadonlyArray<{ description?: string | null }>, pins?: PackagePins): Array<{ line: string; pkg: T }> {
  const out: Array<{ line: string; pkg: T }> = [];
  const seen = new Set<number>();
  for (const l of lines) {
    const line = String(l?.description ?? "");
    const pkg = packageForProposalLine(pkgs, line, pins);
    if (pkg && !seen.has(pkg.id)) { seen.add(pkg.id); out.push({ line, pkg }); }
  }
  return out;
}

/**
 * Ticking or unticking a package card in the proposal builder: the lines and
 * pins after. Unticking takes off every line that stands for the package.
 * Ticking adds its line at its price per head, and pins the line to it; if
 * that line text is already there (standing for another package, say one
 * sent under this name before it was renamed, or for none), that line
 * becomes this package's, at this package's price, so no line is doubled.
 */
export function togglePackageOnLines<T extends LinePackage & { pricePerHead?: string | number | null }>(
  pkgs: readonly T[], lines: readonly PricingLine[], pins: Readonly<Record<string, number | null>>, pkg: T, qty: number,
): { lines: PricingLine[]; pins: Record<string, number | null> } {
  const picked = packagesOnLines(pkgs, lines, pins).some(m => m.pkg.id === pkg.id);
  if (picked) {
    const gone = new Set(lines.filter(l => packageForProposalLine(pkgs, l.description, pins)?.id === pkg.id).map(l => l.description));
    return {
      lines: lines.filter(l => !gone.has(l.description)),
      pins: Object.fromEntries(Object.entries(pins).filter(([line]) => !gone.has(line))),
    };
  }
  const description = packageLineDescription(pkg);
  const unitPrice = Number(pkg.pricePerHead) || 0;
  const line = { description, qty, unitPrice, total: qty * unitPrice };
  return {
    lines: lines.some(l => l.description === description)
      ? lines.map(l => (l.description === description ? { ...l, ...line } : l))
      : [...lines, line],
    pins: { ...pins, [description]: pkg.id },
  };
}

/** Why a package can't take this name and kind: another live package already has it. */
export function duplicatePackageNameError(
  pkgs: ReadonlyArray<LinePackage>, candidate: { id?: number; type?: string | null; name: string },
): string | null {
  const norm = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();
  const name = norm(candidate.name);
  const kind = candidate.type ?? "food_and_beverages";
  const clash = pkgs.find(p => !p.archivedAt && p.id !== candidate.id && (p.type ?? "food_and_beverages") === kind && norm(p.name) === name);
  return clash ? `You already have a package called "${clash.name.trim()}". Give this one a different name.` : null;
}
