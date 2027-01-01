/**
 * Menu packages (menu_packages + their items in menu_items), edited in
 * Settings › Menu & Catalogue. Proposals hold a package as a pricing line
 * ("🍽 Food Package: Shared Franco"); the client's proposal page and the BEO
 * read the package's wording and items from here.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { menuCategories, menuCategoryItems, menuItems, proposals } from "../drizzle/schema";
import { packageLines } from "@shared/proposalPackages";

type Db = any;

/** How many of this venue's proposals have the package on them (under its
 *  current or an earlier name). */
export async function proposalsUsingPackage(
  db: Db, ownerId: number, pkg: { type?: string | null; name: string; previousLines?: unknown },
): Promise<number> {
  const lines = new Set(packageLines(pkg));
  const rows: Array<{ lineItems: string | null }> = await db.select({ lineItems: proposals.lineItems })
    .from(proposals).where(eq(proposals.ownerId, ownerId));
  let n = 0;
  for (const r of rows) {
    let parsed: unknown;
    try { parsed = JSON.parse(r.lineItems ?? "[]"); } catch { continue; }
    if (Array.isArray(parsed) && parsed.some((l: any) => lines.has(String(l?.description ?? "")))) n++;
  }
  return n;
}

/** One of a package's picked items. `inCatalogue` is false once the dish or
 *  drink has been deleted from Menu & Catalogue: the package keeps its copy
 *  (the name, as sold) until the venue unticks it in the editor. */
export type PackageItem = { catalogueItemId: number; name: string; inCatalogue: boolean };

/** The catalogue items picked for a package, in the order they were picked. */
export async function packageItems(db: Db, ownerId: number, packageId: number): Promise<PackageItem[]> {
  const rows: Array<{ id: number; catalogueItemId: number; name: string; sortOrder: number; live: number | null }> = await db.select({
    id: menuItems.id, catalogueItemId: menuItems.catalogueItemId, name: menuItems.name, sortOrder: menuItems.sortOrder,
    live: menuCategoryItems.id,
  }).from(menuItems)
    .leftJoin(menuCategoryItems, and(eq(menuCategoryItems.id, menuItems.catalogueItemId), eq(menuCategoryItems.ownerId, ownerId)))
    .where(and(eq(menuItems.packageId, packageId), eq(menuItems.ownerId, ownerId), isNotNull(menuItems.catalogueItemId)));
  return rows
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
    .map(r => ({ catalogueItemId: r.catalogueItemId, name: r.name, inCatalogue: r.live != null }));
}

/** The picked items that are still in this venue's catalogue. */
export async function packageCatalogueItemIds(db: Db, ownerId: number, packageId: number): Promise<number[]> {
  return (await packageItems(db, ownerId, packageId)).filter(i => i.inCatalogue).map(i => i.catalogueItemId);
}

/**
 * Makes the package's picked items match `catalogueItemIds`. Each becomes a
 * menu_items row copied from the catalogue (name, description, allergens,
 * category), which is what the client's proposal page lists.
 * Rows from before the editor (no catalogueItemId) are left alone.
 *
 * An id that is no longer in the catalogue (the item was deleted after it was
 * ticked) keeps its copy as it is while it stays ticked, and one that was
 * never in this package is skipped, so a deleted dish never stops the package
 * from saving. Another venue's catalogue item reads as not found.
 */
export async function syncPackageItems(db: Db, ownerId: number, packageId: number, catalogueItemIds: number[]): Promise<void> {
  const ids = Array.from(new Set(catalogueItemIds));
  const found: Array<{ id: number; ownerId: number; name: string; description: string | null; allergens: string | null; category: string | null }> = ids.length === 0 ? [] : await db.select({
    id: menuCategoryItems.id, ownerId: menuCategoryItems.ownerId, name: menuCategoryItems.name, description: menuCategoryItems.description,
    allergens: menuCategoryItems.allergens, category: menuCategories.name,
  }).from(menuCategoryItems)
    .leftJoin(menuCategories, eq(menuCategories.id, menuCategoryItems.categoryId))
    .where(inArray(menuCategoryItems.id, ids));
  if (found.some(f => f.ownerId !== ownerId)) throw new TRPCError({ code: "NOT_FOUND", message: "Menu item not found" });
  const byId = new Map(found.map(f => [f.id, f]));

  const linked: Array<{ id: number; catalogueItemId: number }> = await db.select({ id: menuItems.id, catalogueItemId: menuItems.catalogueItemId })
    .from(menuItems)
    .where(and(eq(menuItems.packageId, packageId), eq(menuItems.ownerId, ownerId), isNotNull(menuItems.catalogueItemId)));
  const have = new Map(linked.map(l => [l.catalogueItemId, l.id]));
  const keep = ids.filter(id => byId.has(id) || have.has(id));
  const keepSet = new Set(keep);
  const unticked = linked.filter(l => !keepSet.has(l.catalogueItemId)).map(l => l.id);
  if (unticked.length) await db.delete(menuItems).where(and(eq(menuItems.ownerId, ownerId), inArray(menuItems.id, unticked)));

  for (const [i, id] of keep.entries()) {
    const c = byId.get(id);
    const rowId = have.get(id);
    if (!c) {
      // Deleted from the catalogue: nothing to copy, so only its place moves.
      await db.update(menuItems).set({ sortOrder: i }).where(and(eq(menuItems.id, rowId!), eq(menuItems.ownerId, ownerId)));
      continue;
    }
    const values = {
      name: String(c.name).slice(0, 255),
      description: c.description ?? null,
      dietaryNotes: c.allergens ? String(c.allergens).slice(0, 255) : null,
      category: c.category ? String(c.category).slice(0, 100) : null,
      sortOrder: i,
    };
    if (rowId) await db.update(menuItems).set(values).where(and(eq(menuItems.id, rowId), eq(menuItems.ownerId, ownerId)));
    else await db.insert(menuItems).values({ ...values, packageId, ownerId, catalogueItemId: id });
  }
}
