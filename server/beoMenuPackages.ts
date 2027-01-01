/**
 * The menu packages an event's BEO prints (name, price, description and what's
 * on it) and whose attached PDFs it adds at the end.
 *
 * A package is on the BEO because it was sold: the event's proposal has a
 * pricing line that stands for it. That includes a package deleted in
 * Settings since, because it was still sold. Once the proposal has gone out,
 * each line keeps the package it stood for and what it showed then (the
 * proposal's saved copies, see proposalMenus.ts), and the BEO prints that
 * copy: the same package, name, description, menu and price the client
 * accepted, whatever has been edited, renamed or added in Settings since. A
 * draft, or a line with no copy yet, prints the package as it is now.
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
import { packageNameFromLine, packagesOnLines, packagePins, savedPackageMenus } from "@shared/proposalPackages";
import { parseLines } from "./menuPackages";

type Db = any;

/** A package as the BEO prints it. `menuText` is the written menu, or for a
 *  package sold on the proposal without one, its ticked items (what the
 *  client's proposal listed). */
export type BeoMenuPackage = Pick<MenuPackage, "id" | "name" | "description" | "pricePerHead" | "customPriceLabel" | "pdfUrl" | "pdfName"> & {
  menuText: string | null;
};

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const printed = (p: MenuPackage, menuText: string | null): BeoMenuPackage => ({
  id: p.id, name: p.name, description: p.description, pricePerHead: p.pricePerHead,
  customPriceLabel: p.customPriceLabel, pdfUrl: p.pdfUrl, pdfName: p.pdfName, menuText,
});

export async function beoMenuPackages(db: Db, ownerId: number, opts: {
  fnbList: Array<{ dishName?: string | null }>;
  /** The event's proposal: its pricing lines and saved copies (proposals.packageMenus). */
  proposal?: { lineItems?: string | null; packageMenus?: unknown } | null;
}): Promise<BeoMenuPackage[]> {
  const pkgs: MenuPackage[] = await db.select().from(menuPackages).where(eq(menuPackages.ownerId, ownerId));
  if (pkgs.length === 0) return [];

  // Sold on the proposal (one package per line, in line order).
  const copies = savedPackageMenus(opts.proposal?.packageMenus);
  const sold = packagesOnLines(pkgs, parseLines(opts.proposal?.lineItems), packagePins(opts.proposal?.packageMenus));
  const soldIds = new Set(sold.map(m => m.pkg.id));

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

  // A sold package with no written menu (and no saved copy) prints its ticked items.
  const needItems = sold.filter(m => !copies.has(m.line) && !String(m.pkg.chefNotes ?? "").trim()).map(m => m.pkg.id);
  const itemRows: Array<{ packageId: number; name: string; sortOrder: number; id: number }> = needItems.length === 0 ? [] : await db
    .select({ packageId: menuItems.packageId, name: menuItems.name, sortOrder: menuItems.sortOrder, id: menuItems.id })
    .from(menuItems).where(and(eq(menuItems.ownerId, ownerId), inArray(menuItems.packageId, needItems)));
  itemRows.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const itemsFor = (id: number) => itemRows.filter(r => r.packageId === id).map(r => r.name).join("\n");

  return [
    ...sold.map(({ line, pkg }) => {
      const copy = copies.get(line);
      if (!copy) return printed(pkg, String(pkg.chefNotes ?? "").trim() || itemsFor(pkg.id) || null);
      // What the proposal showed when it went out, under the name it was sold as.
      return {
        ...printed(pkg, copy.kitchenMenu !== undefined ? copy.kitchenMenu : copy.menu),
        name: packageNameFromLine(line),
        description: copy.description,
        ...(copy.pricePerHead !== undefined ? { pricePerHead: copy.pricePerHead } : {}),
        ...(copy.customPriceLabel !== undefined ? { customPriceLabel: copy.customPriceLabel } : {}),
      };
    }),
    ...legacy.map(p => printed(p, String(p.chefNotes ?? "").trim() || null)),
  ];
}
