/**
 * The menu packages an event's BEO prints (name, price, description and what's
 * on it) and whose attached PDFs it adds at the end.
 *
 * A package is on the BEO because it was sold: the event's proposal has a
 * pricing line that stands for it (packageForLine, the same pick the client's
 * proposal page makes). That includes a package deleted in Settings since,
 * because it was still sold.
 *
 * Matching the run sheet's dishes by name is kept only for package items
 * typed in before the Settings editor (menu_items with no catalogueItemId)
 * and only for packages that haven't been deleted: that's how older BEOs
 * found their menus. An editor package's items are copies of catalogue
 * dishes, which are also ordered on their own, so one of those dish names
 * says nothing about whether the package was bought.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { menuItems, menuPackages, type MenuPackage } from "../drizzle/schema";
import { packagesOnLines } from "@shared/proposalPackages";
import { parseLines } from "./menuPackages";

type Db = any;

/** A package as the BEO prints it. `menuText` is the written menu, or for a
 *  package sold on the proposal without one, its ticked items (what the
 *  client's proposal listed). */
export type BeoMenuPackage = MenuPackage & { menuText: string | null };

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();

export async function beoMenuPackages(db: Db, ownerId: number, opts: {
  fnbList: Array<{ dishName?: string | null }>;
  proposalLineItems?: string | null;
}): Promise<BeoMenuPackage[]> {
  const pkgs: MenuPackage[] = await db.select().from(menuPackages).where(eq(menuPackages.ownerId, ownerId));
  if (pkgs.length === 0) return [];

  // Sold on the proposal (one package per line, in line order).
  const sold = packagesOnLines(pkgs, parseLines(opts.proposalLineItems)).map(m => m.pkg);
  const soldIds = new Set(sold.map(p => p.id));

  // Older packages found by a run sheet dish matching one of their hand-typed items.
  const dishNames = new Set(opts.fnbList.map(i => norm(i.dishName)).filter(Boolean));
  const legacyIds = new Set<number>();
  if (dishNames.size) {
    const typed: Array<{ name: string; packageId: number }> = await db.select({ name: menuItems.name, packageId: menuItems.packageId })
      .from(menuItems).where(and(eq(menuItems.ownerId, ownerId), isNull(menuItems.catalogueItemId)));
    for (const mi of typed) if (dishNames.has(norm(mi.name))) legacyIds.add(mi.packageId);
  }
  const legacy = pkgs
    .filter(p => legacyIds.has(p.id) && !soldIds.has(p.id) && !p.archivedAt)
    .sort((a, b) => a.id - b.id);

  // A sold package with no written menu prints its ticked items.
  const needItems = sold.filter(p => !String(p.chefNotes ?? "").trim()).map(p => p.id);
  const itemRows: Array<{ packageId: number; name: string; sortOrder: number; id: number }> = needItems.length === 0 ? [] : await db
    .select({ packageId: menuItems.packageId, name: menuItems.name, sortOrder: menuItems.sortOrder, id: menuItems.id })
    .from(menuItems).where(and(eq(menuItems.ownerId, ownerId), inArray(menuItems.packageId, needItems)));
  itemRows.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const itemsFor = (id: number) => itemRows.filter(r => r.packageId === id).map(r => r.name).join("\n");

  return [
    ...sold.map(p => ({ ...p, menuText: String(p.chefNotes ?? "").trim() || itemsFor(p.id) || null })),
    ...legacy.map(p => ({ ...p, menuText: String(p.chefNotes ?? "").trim() || null })),
  ];
}
