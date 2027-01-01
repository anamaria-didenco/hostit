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
import { leadActivity, leads, menuCategories, menuCategoryItems, menuItems, menuPackages, proposals, venueNotifications } from "../drizzle/schema";
import {
  duplicatePackageNameError, lineIsPackage, packageForLine, packageForProposalLine, packageLineDescription, packageLines, packagePins,
  packagesOnLines, previousLinesAfterEdit, savedPackageMenus, togglePackageOnLines,
} from "../shared/proposalPackages";
import { menuPackageErrors, packagePrice, packagePriceError } from "../shared/menuPackageForm";
import { parsePaymentAmount } from "../shared/paymentForm";
import { settingsPlace, settingsSearch } from "../client/src/lib/settingsAddress";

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

describe("one package per proposal line", () => {
  const line = packageLineDescription({ type: "food", name: "Canapés" });
  const deleted = { id: 1, type: "food", name: "Canapés", archivedAt: new Date("2026-03-01") };
  const live = { id: 5, type: "food", name: "Canapés", archivedAt: null };
  const renamedAway = { id: 3, type: "food", name: "Finger food", previousLines: [line], archivedAt: null };

  it("a deleted package and a new one with its name: the live one, once", () => {
    expect(packageForLine([deleted, live], line)?.id).toBe(5);
    expect(packagesOnLines([deleted, live], [{ description: line }]).map(m => m.pkg.id)).toEqual([5]);
    // With only the deleted one, the old proposal still finds it.
    expect(packageForLine([deleted], line)?.id).toBe(1);
  });

  it("on a draft: current name first, then an earlier one; live before deleted", () => {
    // Renamed away from "Canapés" while another now has that name. (Once a
    // proposal has gone out its line is pinned instead; see below.)
    expect(packageForLine([renamedAway, live], line)?.id).toBe(5);
    expect(packageForLine([renamedAway, deleted], line)?.id).toBe(3);
    // Two deleted: the most recently deleted.
    const deletedLater = { ...deleted, id: 2, archivedAt: new Date("2026-05-01") };
    expect(packageForLine([deleted, deletedLater], line)?.id).toBe(2);
    // Two live with one name (saved before that was refused): the oldest.
    expect(packageForLine([{ ...live, id: 9 }, live], line)?.id).toBe(5);
    expect(packageForLine([live], "Venue hire")).toBeNull();
    expect(packageForLine([live], packageLineDescription({ type: "beverages", name: "Canapés" }))).toBeNull();
  });

  it("a line pinned when the proposal went out keeps its package", () => {
    const all = [deleted, renamedAway, live];
    // The line was sent for the package since renamed away, or the deleted one.
    expect(packageForProposalLine(all, line, new Map([[line, 3]]))?.id).toBe(3);
    expect(packageForProposalLine(all, line, { [line]: 1 })?.id).toBe(1);
    expect(packagesOnLines(all, [{ description: line }], new Map([[line, 3]])).map(m => m.pkg.id)).toEqual([3]);
    // Pinned to no package (none had that name when it went out): nothing,
    // even though a live one has the name now.
    expect(packageForProposalLine(all, line, { [line]: null })).toBeNull();
    expect(packagesOnLines(all, [{ description: line }], { [line]: null })).toEqual([]);
    // A pin to a package that no longer exists at all: nothing either.
    expect(packageForProposalLine(all, line, { [line]: 99 })).toBeNull();
    // Lines with no pin are picked by name as before.
    expect(packageForProposalLine(all, line, {})?.id).toBe(5);
    expect(packageForProposalLine(all, "Venue hire", { "Venue hire": 5 })).toBeNull();
  });

  it("reads pins from a proposal's saved copies, ignoring junk", () => {
    const saved = [
      { line, packageId: 3, description: "Six pieces", menu: "Arancini", kitchenMenu: "Arancini", pricePerHead: "40.00", customPriceLabel: null },
      { line: "🍽 Food Package: Kids", packageId: null, description: null, menu: null },
      { line: "🍽 Food Package: Old copy", description: "Kept wording", menu: "Soup" },
      { nope: true }, null, "x",
    ];
    expect(Array.from(packagePins(saved))).toEqual([[line, 3], ["🍽 Food Package: Kids", null]]);
    const copies = savedPackageMenus(saved);
    expect(copies.size).toBe(3);
    // A copy saved before the package was kept still has its wording, and
    // says nothing about the kitchen menu or price.
    expect(copies.get("🍽 Food Package: Old copy")).toEqual({
      line: "🍽 Food Package: Old copy", packageId: undefined, description: "Kept wording", menu: "Soup",
      kitchenMenu: undefined, pricePerHead: undefined, customPriceLabel: undefined,
    });
    expect(packagePins("not a list").size).toBe(0);
  });

  it("the builder's tick swaps a line sent for another package, and untick takes off only its own", () => {
    const a = { ...renamedAway, pricePerHead: "40.00" };
    const b = { ...live, pricePerHead: "25.00" };
    const hire = { description: "Venue hire", qty: 1, unitPrice: 500, total: 500 };
    // Sent with "Canapés" for the package since renamed "Finger food".
    const sent = [hire, { description: line, qty: 20, unitPrice: 40, total: 800 }];
    const pins = { [line]: a.id };
    expect(packagesOnLines([a, b], sent, pins).map(m => m.pkg.id)).toEqual([a.id]);
    // Ticking the new "Canapés" takes that line over at its own price, once.
    const swapped = togglePackageOnLines([a, b], sent, pins, b, 20);
    expect(swapped.lines).toEqual([hire, { description: line, qty: 20, unitPrice: 25, total: 500 }]);
    expect(swapped.pins).toEqual({ [line]: b.id });
    expect(packagesOnLines([a, b], swapped.lines, swapped.pins).map(m => m.pkg.id)).toEqual([b.id]);
    // Unticking it takes the line and its pin off; other lines stay.
    expect(togglePackageOnLines([a, b], swapped.lines, swapped.pins, b, 20)).toEqual({ lines: [hire], pins: {} });
    // Ticking a package not on the proposal adds its line.
    const drinks = { id: 7, type: "beverages", name: "Spritz", pricePerHead: "18", archivedAt: null };
    const added = togglePackageOnLines([a, b, drinks], [hire], {}, drinks, 12);
    expect(added.lines).toEqual([hire, { description: "🍷 Beverages Package: Spritz", qty: 12, unitPrice: 18, total: 216 }]);
    expect(added.pins).toEqual({ "🍷 Beverages Package: Spritz": 7 });
  });

  it("refuses a second live package with the same name and kind", () => {
    const pkgs = [deleted, live];
    expect(duplicatePackageNameError(pkgs, { type: "food", name: "  canapés " })).toBe('You already have a package called "Canapés". Give this one a different name.');
    expect(duplicatePackageNameError(pkgs, { id: 5, type: "food", name: "Canapés" })).toBeNull();
    expect(duplicatePackageNameError(pkgs, { type: "beverages", name: "Canapés" })).toBeNull();
    expect(duplicatePackageNameError([deleted], { type: "food", name: "Canapés" })).toBeNull();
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

  it("takes a price typed like the payment form's amount: $, commas and spaces are fine", () => {
    for (const [typed, price] of [["$80", 80], ["1,200", 1200], [" 65.50 ", 65.5], ["$ 1,200.5", 1200.5], [65.5, 65.5]] as const) {
      expect(packagePriceError(typed), String(typed)).toBeNull();
      expect(packagePrice(typed), String(typed)).toBe(price);
      // The same tidy step as the payment form, so the two agree.
      if (typeof typed === "string") expect(parsePaymentAmount(typed)).toBe(price);
    }
    expect(packagePrice("")).toBeNull();
    expect(packagePrice("  ")).toBeNull();
    expect(packagePrice(null)).toBeNull();
    expect(packagePriceError("$")).toBeNull(); // nothing but the sign: no price
    expect(packagePriceError("$12.345")).toMatch(/dollars/);
    expect(packagePriceError("80 dollars")).toMatch(/dollars/);
    expect(packagePriceError("$100,001")).toMatch(/under/);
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

  it("?stab=packages lands on the packages card, though the address drops it at once", () => {
    // The Settings address keeps only real sections, and Menu & Catalogue has
    // one, so stab=packages is gone straight after the page opens (while the
    // dashboard is still loading, before the editor draws).
    expect(settingsSearch("?tab=settings&sub=menu&stab=packages", settingsPlace("menu", "catalogue"))).toBe("?tab=settings&sub=menu");
    // So it is read once, as the page opens, not from the address on each draw.
    expect(dashboard).toContain('const [openMenuPackages] = useState(_initSubTab === "menu" && _rawStab === "packages");');
    expect(dashboard).not.toMatch(/const openMenuPackages\s*=/);
    // The catalogue above loads after that and pushes the card down: the card
    // is put back each time the page above it grows, until they move.
    const editor = fs.readFileSync(path.resolve(__dirname, "../client/src/components/MenuPackagesEditor.tsx"), "utf8");
    expect(editor).toContain("const observer = new ResizeObserver(place);");
    expect(editor).toContain("observer.observe(card.parentElement ?? card);");
    expect(editor).toContain('const userMoves = ["wheel", "touchstart", "pointerdown", "keydown"] as const;');
  });
});

describe("a catalogue change refreshes the package editor", () => {
  const dashboard = fs.readFileSync(path.resolve(__dirname, "../client/src/pages/Dashboard.tsx"), "utf8");
  const helper = fs.readFileSync(path.resolve(__dirname, "../client/src/lib/invalidateCatalogue.ts"), "utf8");
  it("so a ticked dish deleted a moment ago shows under 'No longer in your catalogue'", () => {
    // The editor reads the catalogue by kind and the package's ticked items.
    expect(helper).toContain("utils.menuCatalog.listItems.invalidate();");
    expect(helper).toContain("utils.menu.getPackage.invalidate();");
    for (const m of ["createItem", "updateItem", "deleteItem", "bulkCreateItems", "bulkDeleteItems", "bulkUpdateItems", "deleteCategory"]) {
      const hooks = dashboard.split(`trpc.menuCatalog.${m}.useMutation({`).slice(1);
      expect(hooks.length, m).toBeGreaterThan(0);
      for (const h of hooks) expect(h.slice(0, h.indexOf("});")), m).toContain("invalidateCatalogue(utils)");
    }
    expect(dashboard).not.toContain("refetchCatalogItems");
  });
});

describe("the proposal builder ticks one card per package line", () => {
  const builder = fs.readFileSync(path.resolve(__dirname, "../client/src/pages/ProposalBuilder.tsx"), "utf8");
  it("resolves lines with the shared helper the client's page and BEO use, pinned as sent", () => {
    expect(builder).toContain("packagesOnLines(menuPackages ?? [], lineItems, linePins)");
    expect(builder).toContain("togglePackageOnLines(menuPackages ?? [], lineItems, linePins, pkg, covers || 1)");
    // Pins come from the proposal's saved copies and go back with each save.
    expect(builder).toContain("setLinePins(Object.fromEntries(Array.from(packagePins(p.packageMenus))))");
    expect(builder).toContain("packagePicks: selectedPackages.map(m => ({ line: m.line, packageId: m.pkg.id }))");
    expect(builder).not.toMatch(/lineIsPackage\(/);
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
      await db.delete(leadActivity).where(eq(leadActivity.ownerId, owner));
      await db.delete(venueNotifications).where(eq(venueNotifications.ownerId, owner));
      await db.delete(leads).where(eq(leads.ownerId, owner));
    }
  });

  async function proposalWith(lines: Array<{ description: string; qty: number; unitPrice: number; total: number }>, n: number, status = "sent") {
    const db = (await getDb())!;
    const [p] = await db.insert(proposals).values({
      ownerId: OWNER, leadId, title: `Package test ${n}`, status, lineItems: JSON.stringify(lines), publicToken: `pkg-${OWNER}-${n}`,
    } as any).returning();
    return p;
  }
  /** What the client's proposal page shows for these menus. */
  async function clientMenus(proposalId: number) {
    const db = (await getDb())!;
    const [p] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    return proposalMenus(OWNER, p.lineItems, p.packageMenus);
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

  it("saves a price typed with $, commas or spaces, as the form sends it", async () => {
    const { id } = await caller.menu.createPackage({ name: "Typed price", type: "food", pricePerHead: "$80" });
    expect((await caller.menu.getPackage({ id })).pricePerHead).toBe("80.00");
    await caller.menu.updatePackage({ id, pricePerHead: "1,200" });
    expect((await caller.menu.getPackage({ id })).pricePerHead).toBe("1200.00");
    await caller.menu.updatePackage({ id, pricePerHead: " 65.50 " });
    expect((await caller.menu.getPackage({ id })).pricePerHead).toBe("65.50");
    // Blank clears it, as null does.
    await caller.menu.updatePackage({ id, pricePerHead: "  " });
    expect((await caller.menu.getPackage({ id })).pricePerHead).toBeNull();
    // What the form refuses, the server refuses too.
    await expect(caller.menu.updatePackage({ id, pricePerHead: "$12.345" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.menu.createPackage({ name: "Words", type: "food", pricePerHead: "eighty" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller.menu.deletePackage({ id });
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
    expect(await clientMenus(sent.id)).toEqual([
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
    expect(await clientMenus(sent.id)).toEqual([{ line, name: "Canapés", description: "Six pieces", menu: "Arancini\nCrostini" }]);

    // A new package with the same name wins over the deleted one on drafts
    // and new proposals; the one already sent keeps what it went out with.
    const draft = await proposalWith([{ description: line, qty: 10, unitPrice: 30, total: 300 }], 8, "draft");
    await caller.menu.createPackage({ name: "Canapés", type: "food", description: "Eight pieces", chefNotes: "New list" });
    expect((await clientMenus(draft.id))[0]).toMatchObject({ description: "Eight pieces", menu: "New list" });
    expect((await clientMenus(sent.id))[0]).toMatchObject({ description: "Six pieces", menu: "Arancini\nCrostini" });
  });

  it("an accepted proposal keeps the menu the client accepted after the package is edited", async () => {
    const db = (await getDb())!;
    const { id } = await caller.menu.createPackage({ name: "Set lunch", type: "food", pricePerHead: 55, description: "Two courses", catalogueItemIds: [focaccia, olives] });
    const line = packageLineDescription({ type: "food", name: "Set lunch" });
    const lines = [{ description: line, qty: 12, unitPrice: 55, total: 660 }];
    const accepted = await proposalWith(lines, 9, "accepted");
    const viewed = await proposalWith(lines, 10, "viewed");
    const draft = await proposalWith(lines, 11, "draft");
    const before = { line, name: "Set lunch", description: "Two courses", menu: "Focaccia\nOlives" };
    expect(await clientMenus(accepted.id)).toEqual([before]);

    await caller.menu.updatePackage({ id, description: "Three courses", chefNotes: "Focaccia\nPorchetta\nTiramisu", catalogueItemIds: [tiramisu] });
    // What the client accepted, and what a client is looking at, stays put.
    expect(await clientMenus(accepted.id)).toEqual([before]);
    expect(await clientMenus(viewed.id)).toEqual([before]);
    const after = { line, name: "Set lunch", description: "Three courses", menu: "Focaccia\nPorchetta\nTiramisu" };
    expect(await clientMenus(draft.id)).toEqual([after]);
    // The public page reads the saved copy too, and doesn't hand it out raw.
    const page = await appRouter.createCaller({ ...ctx(OTHER), user: null } as any).proposals.getByToken({ token: accepted.publicToken });
    expect(page?.menus).toEqual([before]);
    expect(page?.proposal).not.toHaveProperty("packageMenus");
    // A second edit doesn't overwrite the first copy.
    await caller.menu.updatePackage({ id, description: "Four courses" });
    expect(await clientMenus(accepted.id)).toEqual([before]);
    const [row] = await db.select().from(proposals).where(eq(proposals.id, accepted.id));
    expect(row.packageMenus).toEqual([{
      line, packageId: id, description: "Two courses", menu: "Focaccia\nOlives",
      kitchenMenu: "Focaccia\nOlives", pricePerHead: "55.00", customPriceLabel: null,
    }]);

    // Sending the viewed one again shows the client the package as it is now.
    await caller.proposals.send({ id: viewed.id });
    expect(await clientMenus(viewed.id)).toEqual([{ ...after, description: "Four courses" }]);
    // Deleting it afterwards changes nothing for either.
    await caller.menu.deletePackage({ id });
    expect(await clientMenus(accepted.id)).toEqual([before]);
    expect(await clientMenus(viewed.id)).toEqual([{ ...after, description: "Four courses" }]);
    await db.delete(proposals).where(inArray(proposals.id, [accepted.id, viewed.id, draft.id]));
  });

  it("counts only this venue's proposals that have the package", async () => {
    const db = (await getDb())!;
    const { id } = await caller.menu.createPackage({ name: "Was counted", type: "food" });
    await caller.menu.updatePackage({ id, name: "Counted" });
    const pkg = { id, type: "food", name: "Counted" };
    await proposalWith([{ description: packageLineDescription(pkg), qty: 1, unitPrice: 1, total: 1 }], 3);
    await proposalWith([{ description: "🍽 Food Package: Was counted", qty: 1, unitPrice: 1, total: 1 }], 4);
    await proposalWith([{ description: "Room hire", qty: 1, unitPrice: 1, total: 1 }], 5);
    await db.insert(proposals).values({ ownerId: OWNER, leadId, title: "Broken", status: "draft", lineItems: "not json", publicToken: `pkg-${OWNER}-6` } as any);
    expect(await proposalsUsingPackage(db, OWNER, pkg)).toBe(2);
    expect(await proposalsUsingPackage(db, OTHER, pkg)).toBe(0);
    expect((await caller.menu.getPackage({ id })).proposalCount).toBe(2);
    const ids = (await db.select({ id: proposals.id }).from(proposals).where(eq(proposals.ownerId, OWNER))).map(r => r.id);
    expect(ids.length).toBeGreaterThan(0);
    await db.delete(proposals).where(inArray(proposals.id, ids));
  });

  it("one name, one live package; after delete and re-create, sent proposals stay with the one they were sent with", async () => {
    const db = (await getDb())!;
    const { id: first } = await caller.menu.createPackage({ name: "Long table", type: "food", pricePerHead: 60 });
    // Same name and kind, any spacing or capitals: refused, nothing saved.
    await expect(caller.menu.createPackage({ name: " long TABLE ", type: "food" })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining('called "Long table"') });
    expect(await db.select().from(menuPackages).where(and(eq(menuPackages.ownerId, OWNER), eq(menuPackages.name, "long TABLE")))).toHaveLength(0);
    // Same name as a drinks package is fine: it's a different line.
    const { id: drinks } = await caller.menu.createPackage({ name: "Long table", type: "beverages" });
    // Renaming another package to it is refused; renaming to itself is fine.
    const { id: other } = await caller.menu.createPackage({ name: "Short table", type: "food" });
    await expect(caller.menu.updatePackage({ id: other, name: "Long Table" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.menu.updatePackage({ id: drinks, type: "food" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await caller.menu.getPackage({ id: other })).name).toBe("Short table");
    await caller.menu.updatePackage({ id: first, name: "Long table", description: "Same name, new words" });

    // Delete it and start over under the same name: allowed.
    const line = packageLineDescription({ type: "food", name: "Long table" });
    const sent = await proposalWith([{ description: line, qty: 20, unitPrice: 60, total: 1200 }], 7);
    const draft = await proposalWith([{ description: line, qty: 20, unitPrice: 60, total: 1200 }], 12, "draft");
    await caller.menu.deletePackage({ id: first });
    const { id: again } = await caller.menu.createPackage({ name: "Long table", type: "food", pricePerHead: 70 });
    // The sent proposal still stands for the package it went out with; the
    // draft's line means the live package now.
    expect(await proposalsUsingPackage(db, OWNER, { id: first })).toBe(1);
    expect((await caller.menu.getPackage({ id: again })).proposalCount).toBe(1);
    const all = await caller.menu.listPackages({ includeArchived: true });
    const [sentRow] = await db.select().from(proposals).where(eq(proposals.id, sent.id));
    expect(packagesOnLines(all, [{ description: line }], packagePins(sentRow.packageMenus)).map(m => m.pkg.id)).toEqual([first]);
    expect(packagesOnLines(all, [{ description: line }]).map(m => m.pkg.id)).toEqual([again]);
    await db.delete(proposals).where(inArray(proposals.id, [sent.id, draft.id]));

    // Two live ones saved with one name before the check: either can still be
    // edited as long as the name stays.
    const [dup] = await db.insert(menuPackages).values({ ownerId: OWNER, name: "Short table", type: "food" }).returning();
    await expect(caller.menu.updatePackage({ id: dup.id, pricePerHead: 20, name: "Short table" })).resolves.toEqual({ success: true });
  });

  it("a package made later under an old package's name never takes over a sent or accepted proposal", async () => {
    const db = (await getDb())!;
    const line = packageLineDescription({ type: "food", name: "Aperitivo" });
    const { id: a } = await caller.menu.createPackage({ name: "Aperitivo", type: "food", pricePerHead: 40, description: "A: six pieces", catalogueItemIds: [focaccia] });
    const lines = [{ description: line, qty: 20, unitPrice: 40, total: 800 }];
    const accepted = await proposalWith(lines, 13, "accepted");
    const sent = await proposalWith(lines, 14, "sent");
    const draft = await proposalWith(lines, 15, "draft");
    // Renamed, then a different package gets the old name.
    await caller.menu.updatePackage({ id: a, name: "Grazing" });
    const { id: b } = await caller.menu.createPackage({ name: "Aperitivo", type: "food", pricePerHead: 25, description: "B: cheap bites", catalogueItemIds: [olives] });

    const sold = { line, name: "Aperitivo", description: "A: six pieces", menu: "Focaccia" };
    expect(await clientMenus(accepted.id)).toEqual([sold]);
    expect(await clientMenus(sent.id)).toEqual([sold]);
    // The draft hasn't gone out: its line means the package with that name now.
    expect(await clientMenus(draft.id)).toEqual([{ line, name: "Aperitivo", description: "B: cheap bites", menu: "Olives" }]);
    // The counts stay with the package that was sold.
    expect((await caller.menu.getPackage({ id: a })).proposalCount).toBe(2);
    expect((await caller.menu.getPackage({ id: b })).proposalCount).toBe(1);
    // And the proposal builder ticks the package that was sold.
    const all = await caller.menu.listPackages({ includeArchived: true });
    const [row] = await db.select().from(proposals).where(eq(proposals.id, accepted.id));
    expect(packagesOnLines(all, JSON.parse(row.lineItems!), packagePins(row.packageMenus)).map(m => m.pkg.id)).toEqual([a]);
    await db.delete(proposals).where(inArray(proposals.id, [accepted.id, sent.id, draft.id]));
    await caller.menu.deletePackage({ id: a });
    await caller.menu.deletePackage({ id: b });
  });

  it("a package line that stood for no package stays empty when a package with that name is made", async () => {
    const db = (await getDb())!;
    const line = packageLineDescription({ type: "food", name: "Kids menu" });
    const accepted = await proposalWith([{ description: line, qty: 6, unitPrice: 25, total: 150 }], 16, "accepted");
    expect(await clientMenus(accepted.id)).toEqual([]);
    const { id } = await caller.menu.createPackage({ name: "Kids menu", type: "food", description: "NEW kids", chefNotes: "Nuggets" });
    // What the client accepted showed no menu for it, and still doesn't.
    expect(await clientMenus(accepted.id)).toEqual([]);
    const [row] = await db.select().from(proposals).where(eq(proposals.id, accepted.id));
    expect(row.packageMenus).toEqual([{ line, packageId: null, description: null, menu: null, kitchenMenu: null, pricePerHead: null, customPriceLabel: null }]);
    expect((await caller.menu.getPackage({ id })).proposalCount).toBe(0);
    // The public page leaves it out too.
    const page = await appRouter.createCaller({ ...ctx(OTHER), user: null } as any).proposals.getByToken({ token: accepted.publicToken });
    expect(page?.menus).toEqual([]);
    await db.delete(proposals).where(eq(proposals.id, accepted.id));
    await caller.menu.deletePackage({ id });
  });

  it("sending saves the copy at once, and a save on a sent proposal keeps it in step with the lines", async () => {
    const db = (await getDb())!;
    const line = packageLineDescription({ type: "food", name: "Cicchetti" });
    const { id: a } = await caller.menu.createPackage({ name: "Cicchetti", type: "food", pricePerHead: 30, description: "Small plates", chefNotes: "Crostini\nPolpette" });
    const { id: other } = await caller.menu.createPackage({ name: "Dolci table", type: "food", pricePerHead: 15, description: "Sweets", catalogueItemIds: [tiramisu] });
    const draft = await proposalWith([{ description: line, qty: 10, unitPrice: 30, total: 300 }], 17, "draft");
    const copies = async () => (await db.select().from(proposals).where(eq(proposals.id, draft.id)))[0].packageMenus;
    expect(await copies()).toBeNull();
    await caller.proposals.send({ id: draft.id });
    // Saved as it went out, without waiting for a package change.
    expect(await copies()).toEqual([{
      line, packageId: a, description: "Small plates", menu: "Crostini\nPolpette",
      kitchenMenu: "Crostini\nPolpette", pricePerHead: "30.00", customPriceLabel: null,
    }]);

    // Renamed and its old name reused: the venue swaps this sent proposal to
    // the new package in the builder (same line text, ticked for the other).
    await caller.menu.updatePackage({ id: a, name: "Cicchetti classic" });
    const { id: b } = await caller.menu.createPackage({ name: "Cicchetti", type: "food", pricePerHead: 35, description: "New small plates", chefNotes: "Arancini" });
    const swapped = [{ description: line, qty: 10, unitPrice: 35, total: 350 }];
    await caller.proposals.update({ id: draft.id, lineItems: swapped, packagePicks: [{ line, packageId: b }] });
    expect(await clientMenus(draft.id)).toEqual([{ line, name: "Cicchetti", description: "New small plates", menu: "Arancini" }]);
    // A save that doesn't say which package keeps the copy as it is.
    await caller.proposals.update({ id: draft.id, lineItems: swapped });
    expect(((await copies()) as any[])[0].packageId).toBe(b);
    // A pick for a package that can't mean this line is ignored, and so is
    // another venue's package.
    const { id: theirs } = await appRouter.createCaller(ctx(OTHER)).menu.createPackage({ name: "Cicchetti", type: "food" });
    await caller.proposals.update({ id: draft.id, lineItems: swapped, packagePicks: [{ line, packageId: other }] });
    await caller.proposals.update({ id: draft.id, lineItems: swapped, packagePicks: [{ line, packageId: theirs }] });
    expect(((await copies()) as any[]).map(c => c.packageId)).toEqual([b]);

    // Adding a package line to the sent proposal saves it as it is now;
    // taking a line off drops its copy.
    const dolci = packageLineDescription({ type: "food", name: "Dolci table" });
    await caller.proposals.update({ id: draft.id, lineItems: [{ description: dolci, qty: 10, unitPrice: 15, total: 150 }] });
    expect(((await copies()) as any[]).map(c => [c.line, c.packageId, c.menu])).toEqual([[dolci, other, "Tiramisu"]]);
    await db.delete(proposals).where(eq(proposals.id, draft.id));
    for (const id of [a, b, other]) await caller.menu.deletePackage({ id });
  });
});
