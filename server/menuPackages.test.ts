/**
 * Menu packages can be created, edited, renamed and deleted in Settings ›
 * Menu & Catalogue, in the same storage proposals and BEOs read (menu
 * packages + their menu items). Renaming or deleting one never breaks a
 * proposal that already has it. The database part is skipped without
 * DATABASE_URL and cleans up after itself.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { proposalMenus } from "./proposalMenus";
import { proposalsUsingPackage } from "./menuPackages";
import { leads, menuCategories, menuCategoryItems, menuItems, menuPackages, proposals } from "../drizzle/schema";
import { lineIsPackage, packageLineDescription, packageLines, previousLinesAfterEdit } from "../shared/proposalPackages";
import { menuPackageErrors, packagePriceError } from "../shared/menuPackageForm";

describe("package line helpers", () => {
  const pkg = { type: "food", name: "Shared menu" };

  it("knows a package under its current and earlier names", () => {
    const renamed = { type: "food", name: "Feast", previousLines: previousLinesAfterEdit(pkg, { type: "food", name: "Feast" }) };
    expect(renamed.previousLines).toEqual(["🍽 Food Package: Shared menu"]);
    expect(packageLines(renamed)).toEqual(["🍽 Food Package: Feast", "🍽 Food Package: Shared menu"]);
    expect(lineIsPackage(renamed, "🍽 Food Package: Shared menu")).toBe(true);
    expect(lineIsPackage(renamed, "🍽 Food Package: Feast")).toBe(true);
    expect(lineIsPackage(renamed, "🍽 Food Package: Something else")).toBe(false);
    // A change of kind changes the line, so it is remembered too.
    const drinks = { type: "beverages", name: "Feast", previousLines: previousLinesAfterEdit(renamed, { type: "beverages", name: "Feast" }) };
    expect(packageLines(drinks)).toEqual(["🍷 Beverages Package: Feast", "🍽 Food Package: Feast", "🍽 Food Package: Shared menu"]);
    // Renaming back doesn't list the current name as an old one.
    const back = previousLinesAfterEdit(drinks, { type: "food", name: "Shared menu" });
    expect(back).not.toContain("🍽 Food Package: Shared menu");
    expect(back).toContain("🍷 Beverages Package: Feast");
  });

  it("ignores junk in previousLines", () => {
    expect(packageLines({ ...pkg, previousLines: [42, null, "🍽 Food Package: Old"] })).toEqual(["🍽 Food Package: Shared menu", "🍽 Food Package: Old"]);
    expect(packageLines({ ...pkg, previousLines: "nope" })).toEqual([packageLineDescription(pkg)]);
  });
});

describe("menu package form checks", () => {
  it("needs a name and a price in dollars and cents", () => {
    expect(menuPackageErrors({ name: "  " }).name).toBe("Give the package a name.");
    expect(menuPackageErrors({ name: "Canapés", pricePerHead: "" })).toEqual({});
    expect(packagePriceError("65")).toBeNull();
    expect(packagePriceError("65.5")).toBeNull();
    expect(packagePriceError(65.5)).toBeNull();
    expect(packagePriceError("12.345")).toMatch(/dollars/);
    expect(packagePriceError("-5")).toMatch(/dollars/);
    expect(packagePriceError("abc")).toMatch(/dollars/);
    expect(packagePriceError("1000000")).toMatch(/under/);
  });
});

describe("Settings › Menu & Catalogue has the package editor", () => {
  const dashboard = fs.readFileSync(path.resolve(__dirname, "../client/src/pages/Dashboard.tsx"), "utf8");
  it("renders it and no longer carries the unused package hooks", () => {
    expect(dashboard).toContain("<MenuPackagesEditor scrollOnOpen={openMenuPackages} />");
    for (const dead of ["createMenuPackage", "updateMenuPackage", "deleteMenuPackage", "togglePackageActive", "setShowMenuForm"]) {
      expect(dashboard, dead).not.toContain(dead);
    }
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const OWNER = 940000 + Math.floor(Math.random() * 9999);
const OTHER = OWNER + 10000;

function ctx(id = OWNER): TrpcContext {
  return {
    user: {
      id, openId: `pkg-test-${id}`, email: `owner${id}@example.test`, name: "Package Test",
      loginMethod: "local", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as NonNullable<TrpcContext["user"]>,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  } as TrpcContext;
}

describe.skipIf(!HAS_DB)("menu packages (DB)", () => {
  const caller = appRouter.createCaller(ctx());
  let focaccia = 0, olives = 0, tiramisu = 0, foreign = 0, leadId = 0;

  beforeAll(async () => {
    const db = (await getDb())!;
    const now = Date.now();
    const [lead] = await db.insert(leads).values({ ownerId: OWNER, firstName: "Package", email: `pkg-${OWNER}@example.test`, source: "manual" }).returning();
    leadId = lead.id;
    const [food] = await db.insert(menuCategories).values({ ownerId: OWNER, name: "To start", type: "food", createdAt: now }).returning();
    const [sweet] = await db.insert(menuCategories).values({ ownerId: OWNER, name: "Dolci", type: "food", createdAt: now }).returning();
    const rows = await db.insert(menuCategoryItems).values([
      { ownerId: OWNER, categoryId: food.id, name: "Focaccia", description: "Rosemary", allergens: "GF on request", createdAt: now },
      { ownerId: OWNER, categoryId: food.id, name: "Olives", createdAt: now },
      { ownerId: OWNER, categoryId: sweet.id, name: "Tiramisu", createdAt: now },
    ]).returning();
    [focaccia, olives, tiramisu] = rows.map(r => r.id);
    const [otherCat] = await db.insert(menuCategories).values({ ownerId: OTHER, name: "Theirs", type: "food", createdAt: now }).returning();
    const [theirs] = await db.insert(menuCategoryItems).values({ ownerId: OTHER, categoryId: otherCat.id, name: "Their dish", createdAt: now }).returning();
    foreign = theirs.id;
  });

  afterAll(async () => {
    const db = (await getDb())!;
    for (const owner of [OWNER, OTHER]) {
      await db.delete(menuItems).where(eq(menuItems.ownerId, owner));
      await db.delete(menuPackages).where(eq(menuPackages.ownerId, owner));
      await db.delete(menuCategoryItems).where(eq(menuCategoryItems.ownerId, owner));
      await db.delete(menuCategories).where(eq(menuCategories.ownerId, owner));
      await db.delete(proposals).where(eq(proposals.ownerId, owner));
      await db.delete(leads).where(eq(leads.ownerId, owner));
    }
  });

  async function proposalWith(lines: Array<{ description: string; qty: number; unitPrice: number; total: number }>, n: number) {
    const db = (await getDb())!;
    const [p] = await db.insert(proposals).values({
      ownerId: OWNER, leadId, title: `Package test ${n}`, status: "sent", lineItems: JSON.stringify(lines), publicToken: `pkg-${OWNER}-${n}`,
    } as any).returning();
    return p;
  }

  it("creates a package with its catalogue items, where the BEO reads them", async () => {
    const { id } = await caller.menu.createPackage({
      name: "  Shared menu ", type: "food", pricePerHead: 65.5, description: "To share", catalogueItemIds: [tiramisu, focaccia],
    });
    const db = (await getDb())!;
    const [pkg] = await db.select().from(menuPackages).where(eq(menuPackages.id, id));
    expect(pkg).toMatchObject({ name: "Shared menu", pricePerHead: "65.50", description: "To share", isActive: true, archivedAt: null });
    const items = await db.select().from(menuItems).where(eq(menuItems.packageId, id));
    expect(items.map(i => [i.name, i.catalogueItemId, i.category, i.dietaryNotes]).sort()).toEqual([
      ["Focaccia", focaccia, "To start", "GF on request"],
      ["Tiramisu", tiramisu, "Dolci", null],
    ]);
    const got = await caller.menu.getPackage({ id });
    expect(got.catalogueItemIds).toEqual([tiramisu, focaccia]);
    expect(got.proposalCount).toBe(0);
  });

  it("edits the items: unticked ones go, a row from before the editor stays", async () => {
    const { id } = await caller.menu.createPackage({ name: "Edit me", type: "food", catalogueItemIds: [focaccia, olives] });
    const db = (await getDb())!;
    await db.insert(menuItems).values({ ownerId: OWNER, packageId: id, name: "Hand-typed dish" });
    await caller.menu.updatePackage({ id, pricePerHead: 40, catalogueItemIds: [olives, tiramisu] });
    const items = await db.select().from(menuItems).where(eq(menuItems.packageId, id));
    expect(items.map(i => i.name).sort()).toEqual(["Hand-typed dish", "Olives", "Tiramisu"]);
    expect((await caller.menu.getPackage({ id })).catalogueItemIds).toEqual([olives, tiramisu]);
    // Leaving catalogueItemIds out changes nothing about the items.
    await caller.menu.updatePackage({ id, description: "Now with a description" });
    expect(await db.select().from(menuItems).where(eq(menuItems.packageId, id))).toHaveLength(3);
  });

  it("a catalogue item deleted after it was ticked never stops the package saving", async () => {
    const db = (await getDb())!;
    const now = Date.now();
    const [cat] = await db.insert(menuCategories).values({ ownerId: OWNER, name: "Canapés", type: "food", createdAt: now }).returning();
    const [arancini, crostini] = await db.insert(menuCategoryItems).values([
      { ownerId: OWNER, categoryId: cat.id, name: "Arancini", createdAt: now },
      { ownerId: OWNER, categoryId: cat.id, name: "Crostini", createdAt: now },
    ]).returning();
    const { id } = await caller.menu.createPackage({ name: "Canapé package", type: "food", pricePerHead: 40, catalogueItemIds: [arancini.id, crostini.id] });

    // The venue deletes Arancini from Menu & Catalogue.
    await caller.menuCatalog.deleteItem({ id: arancini.id });
    const got = await caller.menu.getPackage({ id });
    // Only items still in the catalogue count as picked from it; the deleted
    // one is listed (with its name) so the editor can show it to untick.
    expect(got.catalogueItemIds).toEqual([crostini.id]);
    expect(got.items).toEqual([
      { catalogueItemId: arancini.id, name: "Arancini", inCatalogue: false },
      { catalogueItemId: crostini.id, name: "Crostini", inCatalogue: true },
    ]);

    // Saving with everything the editor loaded works, and keeps the deleted
    // dish's copy (the client's proposal still lists it) until it's unticked.
    await caller.menu.updatePackage({ id, name: "Canapé package", type: "food", pricePerHead: 45, catalogueItemIds: got.items.map(i => i.catalogueItemId) });
    const names = async () => (await db.select().from(menuItems).where(eq(menuItems.packageId, id))).sort((a, b) => a.sortOrder - b.sortOrder).map(i => i.name);
    expect(await names()).toEqual(["Arancini", "Crostini"]);
    expect((await caller.menu.getPackage({ id })).pricePerHead).toBe("45.00");

    // Unticking it takes it out; an id that was never in the package and no
    // longer exists (deleted in another tab) is skipped, not an error.
    const [gone] = await db.insert(menuCategoryItems).values({ ownerId: OWNER, categoryId: cat.id, name: "Gone soon", createdAt: now }).returning();
    await caller.menuCatalog.deleteItem({ id: gone.id });
    await caller.menu.updatePackage({ id, catalogueItemIds: [crostini.id, gone.id] });
    expect(await names()).toEqual(["Crostini"]);
    expect((await caller.menu.getPackage({ id })).items).toEqual([{ catalogueItemId: crostini.id, name: "Crostini", inCatalogue: true }]);

    // A whole category deleted: the package still saves.
    await caller.menuCatalog.deleteCategory({ id: cat.id });
    const after = await caller.menu.getPackage({ id });
    expect(after.catalogueItemIds).toEqual([]);
    await expect(caller.menu.updatePackage({ id, description: "Passed on trays", catalogueItemIds: after.items.map(i => i.catalogueItemId) })).resolves.toEqual({ success: true });
  });

  it("refuses another venue's catalogue item and bad input", async () => {
    await expect(caller.menu.createPackage({ name: "Sneaky", type: "food", catalogueItemIds: [foreign] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Mixed in with this venue's own items, still refused.
    await expect(caller.menu.createPackage({ name: "Sneaky", type: "food", catalogueItemIds: [olives, foreign] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const db = (await getDb())!;
    expect(await db.select().from(menuPackages).where(and(eq(menuPackages.ownerId, OWNER), eq(menuPackages.name, "Sneaky")))).toHaveLength(0);
    await expect(caller.menu.createPackage({ name: "Cents", type: "food", pricePerHead: 12.345 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.menu.createPackage({ name: "   ", type: "food" })).rejects.toThrow();
    const { id } = await caller.menu.createPackage({ name: "Mine", type: "food" });
    // Another venue can't read, edit or delete it.
    const other = appRouter.createCaller(ctx(OTHER));
    await expect(other.menu.getPackage({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(other.menu.updatePackage({ id, name: "Taken" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(other.menu.deletePackage({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await caller.menu.getPackage({ id })).name).toBe("Mine");
  });

  it("a rename keeps proposals sent under the old name working", async () => {
    const { id } = await caller.menu.createPackage({ name: "Long lunch", type: "food", pricePerHead: 70, description: "Three courses", catalogueItemIds: [focaccia] });
    const oldLine = packageLineDescription({ type: "food", name: "Long lunch" });
    const sent = await proposalWith([{ description: oldLine, qty: 20, unitPrice: 70, total: 1400 }], 1);
    expect((await caller.menu.getPackage({ id })).proposalCount).toBe(1);

    await caller.menu.updatePackage({ id, name: "Long lunch deluxe", pricePerHead: 85 });
    const got = await caller.menu.getPackage({ id });
    expect(got.previousLines).toEqual([oldLine]);
    expect(got.proposalCount).toBe(1);
    const db = (await getDb())!;
    // The proposal itself is untouched: same line, same price.
    const [after] = await db.select().from(proposals).where(eq(proposals.id, sent.id));
    expect(JSON.parse(after.lineItems!)).toEqual([{ description: oldLine, qty: 20, unitPrice: 70, total: 1400 }]);
    // The client still sees the menu, under the name it was sent with; with
    // no written menu, the ticked items are the menu.
    expect(await proposalMenus(OWNER, after.lineItems)).toEqual([
      { line: oldLine, name: "Long lunch", description: "Three courses", menu: "Focaccia" },
    ]);
  });

  it("deleting keeps the package for proposals that have it, and off everything new", async () => {
    const { id } = await caller.menu.createPackage({ name: "Canapés", type: "food", pricePerHead: 30, description: "Six pieces", chefNotes: "Arancini\nCrostini", catalogueItemIds: [olives] });
    const line = packageLineDescription({ type: "food", name: "Canapés" });
    const sent = await proposalWith([{ description: line, qty: 10, unitPrice: 30, total: 300 }], 2);
    await caller.menu.deletePackage({ id });

    const db = (await getDb())!;
    const [row] = await db.select().from(menuPackages).where(eq(menuPackages.id, id));
    expect(row.archivedAt).not.toBeNull();
    expect(row.isActive).toBe(false);
    expect(await db.select().from(menuItems).where(eq(menuItems.packageId, id))).toHaveLength(1);

    // Gone from Settings and from what new proposals are offered...
    expect((await caller.menu.listPackages()).map(p => p.id)).not.toContain(id);
    await expect(caller.menu.getPackage({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.menu.updatePackage({ id, name: "Back" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.menu.deletePackage({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // ...but the proposal builder still recognises it on an old proposal,
    const withArchived = await caller.menu.listPackages({ includeArchived: true });
    expect(withArchived.find(p => p.id === id)).toMatchObject({ isActive: false });
    // and the client still sees what they were sold.
    const [p] = await db.select().from(proposals).where(eq(proposals.id, sent.id));
    expect(await proposalMenus(OWNER, p.lineItems)).toEqual([{ line, name: "Canapés", description: "Six pieces", menu: "Arancini\nCrostini" }]);

    // A new package with the same name wins over the deleted one.
    await caller.menu.createPackage({ name: "Canapés", type: "food", description: "Eight pieces", chefNotes: "New list" });
    expect((await proposalMenus(OWNER, p.lineItems))[0]).toMatchObject({ description: "Eight pieces", menu: "New list" });
  });

  it("counts only this venue's proposals that have the package", async () => {
    const db = (await getDb())!;
    const pkg = { type: "food", name: "Counted", previousLines: [packageLineDescription({ type: "food", name: "Was counted" })] };
    await proposalWith([{ description: packageLineDescription(pkg), qty: 1, unitPrice: 1, total: 1 }], 3);
    await proposalWith([{ description: "🍽 Food Package: Was counted", qty: 1, unitPrice: 1, total: 1 }], 4);
    await proposalWith([{ description: "Room hire", qty: 1, unitPrice: 1, total: 1 }], 5);
    await db.insert(proposals).values({ ownerId: OWNER, leadId, title: "Broken", status: "draft", lineItems: "not json", publicToken: `pkg-${OWNER}-6` } as any);
    expect(await proposalsUsingPackage(db, OWNER, pkg)).toBe(2);
    expect(await proposalsUsingPackage(db, OTHER, pkg)).toBe(0);
    const ids = (await db.select({ id: proposals.id }).from(proposals).where(eq(proposals.ownerId, OWNER))).map(r => r.id);
    expect(ids.length).toBeGreaterThan(0);
    await db.delete(proposals).where(inArray(proposals.id, ids));
  });
});
