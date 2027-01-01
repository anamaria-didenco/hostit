/**
 * The menus on a proposal, for the client: each menu package on it, with the
 * description and full menu ("what's on it") the venue wrote for it.
 */
import { and, eq, inArray } from "drizzle-orm";
import { menuItems, menuPackages } from "../drizzle/schema";
import { getDb } from "./db";
import { isPackageLine, lineIsPackage, packageNameFromLine } from "@shared/proposalPackages";

export type ProposalMenu = { line: string; name: string; description: string | null; menu: string | null };

export async function proposalMenus(ownerId: number, lineItemsJson: string | null | undefined): Promise<ProposalMenu[]> {
  let lines: Array<{ description: string }> = [];
  try { const parsed = JSON.parse(lineItemsJson ?? "[]"); if (Array.isArray(parsed)) lines = parsed; } catch { return []; }
  const wanted = new Set(lines.map(l => l.description).filter(isPackageLine));
  if (wanted.size === 0) return [];
  const db = await getDb();
  if (!db) return [];
  const pkgs = await db.select({
    id: menuPackages.id, name: menuPackages.name, type: menuPackages.type, description: menuPackages.description,
    chefNotes: menuPackages.chefNotes, previousLines: menuPackages.previousLines, archivedAt: menuPackages.archivedAt,
  }).from(menuPackages).where(and(eq(menuPackages.ownerId, ownerId)));
  // A package deleted in Settings is kept for the proposals that have it; a
  // live one with the same name wins.
  pkgs.sort((a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt));
  const matched: Array<{ line: string; pkg: (typeof pkgs)[number] }> = [];
  for (const line of Array.from(wanted)) {
    // The current name first, then one the package had when this was sent.
    const pkg = pkgs.find(p => lineIsPackage({ type: p.type, name: p.name }, line)) ?? pkgs.find(p => lineIsPackage(p, line));
    if (pkg) matched.push({ line, pkg });
  }
  // With no written menu, the items picked for it in Settings are the menu.
  const needItems = matched.filter(m => !String(m.pkg.chefNotes ?? "").trim()).map(m => m.pkg.id);
  const items = needItems.length === 0 ? [] : await db.select({ packageId: menuItems.packageId, name: menuItems.name, sortOrder: menuItems.sortOrder, id: menuItems.id })
    .from(menuItems).where(and(eq(menuItems.ownerId, ownerId), inArray(menuItems.packageId, needItems)));
  items.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  return matched.map(({ line, pkg }) => {
    const name = packageNameFromLine(line);
    const listed = items.filter(i => i.packageId === pkg.id).map(i => i.name).join("\n");
    return { line, name, description: pkg.description ?? null, menu: menuBody(pkg.chefNotes, name, pkg.description) ?? (listed || null) };
  });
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
