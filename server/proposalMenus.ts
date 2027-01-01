/**
 * The menus on a proposal, for the client: each menu package on it, with the
 * description and full menu ("what's on it") the venue wrote for it.
 *
 * A draft shows each package as it is now. Once a proposal has gone out, it
 * keeps what it showed: before any package is added, edited or deleted in
 * Settings, keepSentProposalMenus saves each sent proposal's menus on it
 * (proposals.packageMenus), and those saved copies are shown from then on.
 * Sending the proposal again shows the current packages (proposals.send
 * clears the copies), since that's what the venue has just sent.
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import { menuItems, menuPackages, proposals } from "../drizzle/schema";
import { getDb } from "./db";
import { isPackageLine, packageForLine, packageNameFromLine, type LinePackage } from "@shared/proposalPackages";
import { parseLines } from "./menuPackages";

type Db = any;

export type ProposalMenu = { line: string; name: string; description: string | null; menu: string | null };

/** What a sent proposal showed for one of its package lines. */
export type SavedPackageMenu = { line: string; description: string | null; menu: string | null };

type Pkg = LinePackage & { description: string | null; chefNotes: string | null };

/** The package lines on a proposal, each once, in order. */
function packageLinesOn(lineItemsJson: string | null | undefined): string[] {
  return Array.from(new Set(parseLines(lineItemsJson).map(l => l.description).filter(isPackageLine)));
}

/** The saved copies on a proposal, by line. Anything malformed is ignored. */
export function savedPackageMenus(value: unknown): Map<string, SavedPackageMenu> {
  const out = new Map<string, SavedPackageMenu>();
  if (!Array.isArray(value)) return out;
  for (const v of value) {
    if (!v || typeof v !== "object" || typeof (v as any).line !== "string") continue;
    const s = v as any;
    out.set(s.line, {
      line: s.line,
      description: typeof s.description === "string" ? s.description : null,
      menu: typeof s.menu === "string" ? s.menu : null,
    });
  }
  return out;
}

/** This venue's packages, and the ticked items of those without a written menu. */
async function loadPackages(db: Db, ownerId: number) {
  const pkgs: Pkg[] = await db.select({
    id: menuPackages.id, name: menuPackages.name, type: menuPackages.type, description: menuPackages.description,
    chefNotes: menuPackages.chefNotes, previousLines: menuPackages.previousLines, archivedAt: menuPackages.archivedAt,
  }).from(menuPackages).where(eq(menuPackages.ownerId, ownerId));
  const needItems = pkgs.filter(p => !String(p.chefNotes ?? "").trim()).map(p => p.id);
  const items: Array<{ packageId: number; name: string; sortOrder: number; id: number }> = needItems.length === 0 ? [] : await db
    .select({ packageId: menuItems.packageId, name: menuItems.name, sortOrder: menuItems.sortOrder, id: menuItems.id })
    .from(menuItems).where(and(eq(menuItems.ownerId, ownerId), inArray(menuItems.packageId, needItems)));
  items.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  return { pkgs, items };
}

/** A line's menu from the package it stands for as it is now (packageForLine). */
function liveMenu(line: string, loaded: Awaited<ReturnType<typeof loadPackages>>): ProposalMenu | null {
  const pkg = packageForLine(loaded.pkgs, line);
  if (!pkg) return null;
  const name = packageNameFromLine(line);
  // With no written menu, the items picked for it in Settings are the menu.
  const listed = loaded.items.filter(i => i.packageId === pkg.id).map(i => i.name).join("\n");
  return { line, name, description: pkg.description ?? null, menu: menuBody(pkg.chefNotes, name, pkg.description) ?? (listed || null) };
}

export async function proposalMenus(ownerId: number, lineItemsJson: string | null | undefined, saved?: unknown): Promise<ProposalMenu[]> {
  const wanted = packageLinesOn(lineItemsJson);
  if (wanted.length === 0) return [];
  const kept = savedPackageMenus(saved);
  let loaded: Awaited<ReturnType<typeof loadPackages>> | null = null;
  if (wanted.some(line => !kept.has(line))) {
    const db = await getDb();
    if (db) loaded = await loadPackages(db, ownerId);
  }
  const out: ProposalMenu[] = [];
  for (const line of wanted) {
    const copy = kept.get(line);
    const menu = copy
      ? { line, name: packageNameFromLine(line), description: copy.description, menu: copy.menu }
      : loaded ? liveMenu(line, loaded) : null;
    if (menu) out.push(menu);
  }
  return out;
}

/**
 * Call inside the transaction of any change to this venue's packages, before
 * the change (with the package lock held, see lockPackages): every proposal
 * that has gone out (not a draft) saves what each of its package lines shows
 * now, where it hasn't already. So a sent or accepted proposal never changes
 * what it says the client is getting. Returns how many proposals were updated.
 */
export async function keepSentProposalMenus(db: Db, ownerId: number): Promise<number> {
  const rows: Array<{ id: number; lineItems: string | null; packageMenus: unknown }> = await db
    .select({ id: proposals.id, lineItems: proposals.lineItems, packageMenus: proposals.packageMenus })
    .from(proposals).where(and(eq(proposals.ownerId, ownerId), ne(proposals.status, "draft")));
  let loaded: Awaited<ReturnType<typeof loadPackages>> | null = null;
  let changed = 0;
  for (const r of rows) {
    const kept = savedPackageMenus(r.packageMenus);
    const missing = packageLinesOn(r.lineItems).filter(line => !kept.has(line));
    if (missing.length === 0) continue;
    loaded ??= await loadPackages(db, ownerId);
    const add = missing.map(line => liveMenu(line, loaded!)).filter((m): m is ProposalMenu => !!m)
      .map(m => ({ line: m.line, description: m.description, menu: m.menu }));
    if (add.length === 0) continue;
    await db.update(proposals).set({ packageMenus: [...Array.from(kept.values()), ...add] })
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
