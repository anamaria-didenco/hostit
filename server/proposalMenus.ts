/**
 * The menus on a proposal, for the client: each menu package on it, with the
 * description and full menu ("what's on it") the venue wrote for it.
 *
 * A draft shows each package as it is now. Once a proposal has gone out, it
 * keeps what it showed: each package line gets a saved copy
 * (proposals.packageMenus) with the package it stood for then, its
 * description, the client's menu, the kitchen's menu and the price. The copy
 * is taken when the proposal is sent, when the venue saves a change to it,
 * when the client accepts it, and (for anything sent before copies were
 * kept) just before any package is added, edited or deleted in Settings. A
 * line that stood for no package gets an empty copy, so a package made later
 * under that name doesn't appear on it. Sending again refreshes the copies
 * from the same packages, since that's what the venue has just sent.
 *
 * The client's page and PDF, the BEO, the proposal builder and the "already
 * on N proposals" count all read the copies, so they agree on what was sold.
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import { menuItems, menuPackages, proposals } from "../drizzle/schema";
import { getDb } from "./db";
import {
  isPackageLine, lineIsPackage, packageForLine, packageNameFromLine, savedPackageMenus,
  type LinePackage, type SavedPackageMenu,
} from "@shared/proposalPackages";
import { lockPackages, parseLines } from "./menuPackages";

export { savedPackageMenus, type SavedPackageMenu } from "@shared/proposalPackages";

type Db = any;

export type ProposalMenu = { line: string; name: string; description: string | null; menu: string | null };

type Pkg = LinePackage & { description: string | null; chefNotes: string | null; pricePerHead: string | null; customPriceLabel: string | null };
type Loaded = Awaited<ReturnType<typeof loadPackages>>;

/** The package lines on a proposal, each once, in order. */
function packageLinesOn(lineItemsJson: string | null | undefined): string[] {
  return Array.from(new Set(parseLines(lineItemsJson).map(l => l.description).filter(isPackageLine)));
}

/** This venue's packages, and the ticked items of those without a written menu. */
async function loadPackages(db: Db, ownerId: number) {
  const pkgs: Pkg[] = await db.select({
    id: menuPackages.id, name: menuPackages.name, type: menuPackages.type, description: menuPackages.description,
    chefNotes: menuPackages.chefNotes, previousLines: menuPackages.previousLines, archivedAt: menuPackages.archivedAt,
    pricePerHead: menuPackages.pricePerHead, customPriceLabel: menuPackages.customPriceLabel,
  }).from(menuPackages).where(eq(menuPackages.ownerId, ownerId));
  const needItems = pkgs.filter(p => !String(p.chefNotes ?? "").trim()).map(p => p.id);
  const items: Array<{ packageId: number; name: string; sortOrder: number; id: number }> = needItems.length === 0 ? [] : await db
    .select({ packageId: menuItems.packageId, name: menuItems.name, sortOrder: menuItems.sortOrder, id: menuItems.id })
    .from(menuItems).where(and(eq(menuItems.ownerId, ownerId), inArray(menuItems.packageId, needItems)));
  items.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  return { pkgs, items };
}

/** What a line shows for this package as it is now (no package: nothing). */
function copyOf(line: string, pkg: Pkg | null, loaded: Loaded): SavedPackageMenu {
  if (!pkg) return { line, packageId: null, description: null, menu: null, kitchenMenu: null, pricePerHead: null, customPriceLabel: null };
  const name = packageNameFromLine(line);
  // With no written menu, the items picked for it in Settings are the menu.
  const listed = loaded.items.filter(i => i.packageId === pkg.id).map(i => i.name).join("\n");
  const written = String(pkg.chefNotes ?? "").trim();
  return {
    line, packageId: pkg.id, description: pkg.description ?? null,
    menu: menuBody(pkg.chefNotes, name, pkg.description) ?? (listed || null),
    kitchenMenu: written || listed || null,
    pricePerHead: pkg.pricePerHead ?? null, customPriceLabel: pkg.customPriceLabel ?? null,
  };
}

function shown(copy: SavedPackageMenu): ProposalMenu | null {
  if (copy.packageId === null) return null;
  return { line: copy.line, name: packageNameFromLine(copy.line), description: copy.description, menu: copy.menu };
}

export async function proposalMenus(ownerId: number, lineItemsJson: string | null | undefined, saved?: unknown): Promise<ProposalMenu[]> {
  const wanted = packageLinesOn(lineItemsJson);
  if (wanted.length === 0) return [];
  const kept = savedPackageMenus(saved);
  let loaded: Loaded | null = null;
  if (wanted.some(line => !kept.has(line))) {
    const db = await getDb();
    if (db) loaded = await loadPackages(db, ownerId);
  }
  const out: ProposalMenu[] = [];
  for (const line of wanted) {
    const copy = kept.get(line) ?? (loaded ? copyOf(line, packageForLine(loaded.pkgs, line), loaded) : null);
    const menu = copy ? shown(copy) : null;
    if (menu) out.push(menu);
  }
  return out;
}

/**
 * The copies a proposal that has gone out should hold: one per package line
 * on it (copies for lines taken off are dropped).
 * - `refresh` (sending it): every line is copied again from the package it
 *   already stands for, or the one packageForLine picks if it has no copy.
 * - `picks` (the builder's save): a line the venue ticked for a different
 *   package than its copy says is copied from that package.
 * - Otherwise a line keeps its copy, and one without gets one now.
 */
function nextCopies(lineItemsJson: string | null | undefined, kept: Map<string, SavedPackageMenu>, loaded: Loaded, opts: {
  refresh?: boolean; picks?: ReadonlyMap<string, number>;
}): SavedPackageMenu[] {
  const byId = (id: number | null | undefined) => (id == null ? null : loaded.pkgs.find(p => p.id === id) ?? null);
  return packageLinesOn(lineItemsJson).map(line => {
    const copy = kept.get(line);
    const picked = opts.picks?.get(line);
    const pick = picked !== undefined ? byId(picked) : null;
    // Only a package this line can mean (its current or an earlier name).
    if (pick && lineIsPackage(pick, line) && copy?.packageId !== pick.id) return copyOf(line, pick, loaded);
    if (copy && !opts.refresh) return copy;
    if (copy && copy.packageId !== undefined) return copyOf(line, byId(copy.packageId), loaded);
    return copyOf(line, packageForLine(loaded.pkgs, line), loaded);
  });
}

const sameCopies = (a: SavedPackageMenu[], b: unknown) => JSON.stringify(a) === JSON.stringify(Array.isArray(b) ? b : []);

/**
 * Saves the copies on one proposal that has gone out (a draft is left alone),
 * under the venue's package lock. See nextCopies for `refresh` and `picks`.
 * Call it after sending, accepting or saving the proposal, inside a
 * transaction, so a package being saved at the same moment goes wholly
 * before or after it.
 */
export async function keepProposalMenus(tx: Db, ownerId: number, proposalId: number, opts: {
  refresh?: boolean; picks?: ReadonlyArray<{ line: string; packageId: number }>;
} = {}): Promise<void> {
  await lockPackages(tx, ownerId);
  const [row]: Array<{ status: string; lineItems: string | null; packageMenus: unknown }> = await tx
    .select({ status: proposals.status, lineItems: proposals.lineItems, packageMenus: proposals.packageMenus })
    .from(proposals).where(and(eq(proposals.id, proposalId), eq(proposals.ownerId, ownerId))).limit(1);
  if (!row || row.status === "draft") return;
  const loaded = await loadPackages(tx, ownerId);
  const picks = new Map((opts.picks ?? []).map(p => [p.line, p.packageId] as const));
  const next = nextCopies(row.lineItems, savedPackageMenus(row.packageMenus), loaded, { refresh: opts.refresh, picks });
  if (sameCopies(next, row.packageMenus)) return;
  await tx.update(proposals).set({ packageMenus: next })
    .where(and(eq(proposals.id, proposalId), eq(proposals.ownerId, ownerId)));
}

/**
 * Call inside the transaction of any change to this venue's packages, before
 * the change (with the package lock held, see lockPackages): every proposal
 * that has gone out (not a draft) gets a copy for each package line that
 * hasn't one yet, including an empty one for a line no package stands for.
 * So a sent or accepted proposal never changes what it says the client is
 * getting. Returns how many proposals were updated.
 */
export async function keepSentProposalMenus(db: Db, ownerId: number): Promise<number> {
  const rows: Array<{ id: number; lineItems: string | null; packageMenus: unknown }> = await db
    .select({ id: proposals.id, lineItems: proposals.lineItems, packageMenus: proposals.packageMenus })
    .from(proposals).where(and(eq(proposals.ownerId, ownerId), ne(proposals.status, "draft")));
  let loaded: Loaded | null = null;
  let changed = 0;
  for (const r of rows) {
    const kept = savedPackageMenus(r.packageMenus);
    if (packageLinesOn(r.lineItems).every(line => kept.has(line))) continue;
    loaded ??= await loadPackages(db, ownerId);
    const next = nextCopies(r.lineItems, kept, loaded, {});
    await db.update(proposals).set({ packageMenus: next })
      .where(and(eq(proposals.id, r.id), eq(proposals.ownerId, ownerId)));
    changed++;
  }
  return changed;
}

/** The menu text without its opening lines when they only repeat the
 *  package's name/price and description, which are shown as the heading. */
export function menuBody(text: string | null | undefined, name: string, description: string | null | undefined): string | null {
  const lines = String(text ?? "").replace(/\r/g, "").split("\n");
  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const n = norm(name);
  const d = norm(description ?? "");
  while (lines.length) {
    const first = norm(lines[0]);
    if (!first || (n && first.startsWith(n)) || (d && (first === d || first.startsWith(d)))) lines.shift();
    else break;
  }
  const body = lines.join("\n").trim();
  return body || null;
}
