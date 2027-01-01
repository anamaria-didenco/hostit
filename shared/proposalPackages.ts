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
 * The proposal builder, the client's proposal page and PDF, the BEO and the
 * "already on N proposals" count all use this, so they agree on it.
 */
export function packageForLine<T extends LinePackage>(pkgs: readonly T[], line: string): T | null {
  if (!isPackageLine(line)) return null;
  const live = pkgs.filter(p => !p.archivedAt).sort((a, b) => a.id - b.id);
  const deleted = pkgs.filter(p => p.archivedAt).sort((a, b) => archivedTime(b) - archivedTime(a) || a.id - b.id);
  const current = (p: T) => packageLineDescription(p) === line;
  return live.find(current) ?? live.find(p => lineIsPackage(p, line))
    ?? deleted.find(current) ?? deleted.find(p => lineIsPackage(p, line)) ?? null;
}

/** The packages a proposal's lines stand for, one per package line, in line order (each package once). */
export function packagesOnLines<T extends LinePackage>(pkgs: readonly T[], lines: ReadonlyArray<{ description?: string | null }>): Array<{ line: string; pkg: T }> {
  const out: Array<{ line: string; pkg: T }> = [];
  const seen = new Set<number>();
  for (const l of lines) {
    const line = String(l?.description ?? "");
    const pkg = packageForLine(pkgs, line);
    if (pkg && !seen.has(pkg.id)) { seen.add(pkg.id); out.push({ line, pkg }); }
  }
  return out;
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
