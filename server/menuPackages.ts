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

/** The catalogue items picked for a package, in the order they were picked. */
export async function packageCatalogueItemIds(db: Db, ownerId: number, packageId: number): Promise<number[]> {
  const rows = await db.select({ catalogueItemId: menuItems.catalogueItemId, sortOrder: menuItems.sortOrder, id: menuItems.id })
    .from(menuItems)
    .where(and(eq(menuItems.packageId, packageId), eq(menuItems.ownerId, ownerId), isNotNull(menuItems.catalogueItemId)));
  return rows
    .sort((a: any, b: any) => a.sortOrder - b.sortOrder || a.id - b.id)
    .map((r: any) => r.catalogueItemId as number);
}

/**
 * Makes the package's picked items match `catalogueItemIds`. Each becomes a
 * menu_items row copied from the catalogue (name, description, allergens,
 * category), which is what the BEO matches a run sheet's dishes against.
 * Rows from before the editor (no catalogueItemId) are left alone. Another
 * venue's catalogue item reads as not found.
 */
export async function syncPackageItems(db: Db, ownerId: number, packageId: number, catalogueItemIds: number[]): Promise<void> {
  const ids = Array.from(new Set(catalogueItemIds));
  const found = ids.length === 0 ? [] : await db.select({
    id: menuCategoryItems.id, name: menuCategoryItems.name, description: menuCategoryItems.description,
    allergens: menuCategoryItems.allergens, category: menuCategories.name,
  }).from(menuCategoryItems)
    .leftJoin(menuCategories, eq(menuCategories.id, menuCategoryItems.categoryId))
    .where(and(eq(menuCategoryItems.ownerId, ownerId), inArray(menuCategoryItems.id, ids)));
  if (found.length !== ids.length) throw new TRPCError({ code: "NOT_FOUND", message: "Menu item not found" });
  const byId = new Map<number, any>(found.map((f: any) => [f.id, f]));

  const linked: Array<{ id: number; catalogueItemId: number }> = await db.select({ id: menuItems.id, catalogueItemId: menuItems.catalogueItemId })
    .from(menuItems)
    .where(and(eq(menuItems.packageId, packageId), eq(menuItems.ownerId, ownerId), isNotNull(menuItems.catalogueItemId)));
  const gone = linked.filter(l => !byId.has(l.catalogueItemId)).map(l => l.id);
  if (gone.length) await db.delete(menuItems).where(and(eq(menuItems.ownerId, ownerId), inArray(menuItems.id, gone)));

  const have = new Map(linked.filter(l => byId.has(l.catalogueItemId)).map(l => [l.catalogueItemId, l.id]));
  for (const [i, id] of ids.entries()) {
    const c = byId.get(id);
    const values = {
      name: String(c.name).slice(0, 255),
      description: c.description ?? null,
      dietaryNotes: c.allergens ? String(c.allergens).slice(0, 255) : null,
      category: c.category ? String(c.category).slice(0, 100) : null,
      sortOrder: i,
    };
    const rowId = have.get(id);
    if (rowId) await db.update(menuItems).set(values).where(and(eq(menuItems.id, rowId), eq(menuItems.ownerId, ownerId)));
    else await db.insert(menuItems).values({ ...values, packageId, ownerId, catalogueItemId: id });
  }
}
