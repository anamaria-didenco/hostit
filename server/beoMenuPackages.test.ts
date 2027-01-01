/**
 * The BEO prints a menu package (its name, price and menu) only when the
 * event bought it: the event's proposal has the package's line. A dish that
 * also sits in a package but was ordered on its own doesn't pull the package
 * in. Older hand-typed package items still match by dish name. Throwaway
 * owner; skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { beoMenuPackages } from "./beoMenuPackages";
import { handleBeoPdf } from "./beoPdf";
import { bookings, fnbItems, leads, menuCategories, menuCategoryItems, menuItems, menuPackages, proposals, runsheets } from "../drizzle/schema";
import { packageLineDescription } from "../shared/proposalPackages";

const HAS_DB = !!process.env.DATABASE_URL;
const OWNER = 950000 + Math.floor(Math.random() * 9999);

function ctx(): TrpcContext {
  return {
    user: {
      id: OWNER, openId: `beo-pkg-${OWNER}`, email: `owner${OWNER}@example.test`, name: "BEO Package Test",
      loginMethod: "local", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as NonNullable<TrpcContext["user"]>,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  } as TrpcContext;
}

/** The BEO's on-screen HTML for a booking, the same document that prints. */
async function beoHtml(bookingId: number): Promise<string> {
  let body = "";
  let status = 200;
  const req: any = { params: { bookingId: String(bookingId) }, query: { format: "html" }, user: { id: OWNER } };
  const res: any = {
    headersSent: false,
    setHeader() {}, getHeader() { return undefined; },
    status(code: number) { status = code; return res; },
    type() { return res; },
    send(payload: any) { body = String(payload); res.headersSent = true; return res; },
  };
  await handleBeoPdf(req, res);
  expect(status).toBe(200);
  return body;
}

describe.skipIf(!HAS_DB)("BEO menu packages (DB)", () => {
  const caller = appRouter.createCaller(ctx());
  let leadId = 0, canapes = 0, arancini = 0, olives = 0;
  const line = packageLineDescription({ type: "food", name: "Canape package" });

  beforeAll(async () => {
    const db = (await getDb())!;
    const now = Date.now();
    const [lead] = await db.insert(leads).values({ ownerId: OWNER, firstName: "Beo", email: `beo-${OWNER}@example.test`, source: "manual" }).returning();
    leadId = lead.id;
    const [cat] = await db.insert(menuCategories).values({ ownerId: OWNER, name: "Bites", type: "food", createdAt: now }).returning();
    const [a, o] = await db.insert(menuCategoryItems).values([
      { ownerId: OWNER, categoryId: cat.id, name: "Arancini", createdAt: now },
      { ownerId: OWNER, categoryId: cat.id, name: "Olives", createdAt: now },
    ]).returning();
    arancini = a.id; olives = o.id;
    // Made in the Settings editor: no written menu, just the two ticked items.
    canapes = (await caller.menu.createPackage({
      name: "Canape package", type: "food", pricePerHead: 40, description: "Six pieces each, passed on trays", catalogueItemIds: [arancini, olives],
    })).id;
  });

  afterAll(async () => {
    const db = (await getDb())!;
    const sheets = await db.select({ id: runsheets.id }).from(runsheets).where(eq(runsheets.ownerId, OWNER));
    for (const s of sheets) await db.delete(fnbItems).where(eq(fnbItems.runsheetId, s.id));
    await db.delete(runsheets).where(eq(runsheets.ownerId, OWNER));
    await db.delete(bookings).where(eq(bookings.ownerId, OWNER));
    await db.delete(proposals).where(eq(proposals.ownerId, OWNER));
    await db.delete(menuItems).where(eq(menuItems.ownerId, OWNER));
    await db.delete(menuPackages).where(eq(menuPackages.ownerId, OWNER));
    await db.delete(menuCategoryItems).where(eq(menuCategoryItems.ownerId, OWNER));
    await db.delete(menuCategories).where(eq(menuCategories.ownerId, OWNER));
    await db.delete(leads).where(eq(leads.ownerId, OWNER));
  });

  /** An event with a run sheet ordering `dishes`, and a proposal with `lines`. */
  async function event(n: number, dishes: string[], lines: string[]) {
    const db = (await getDb())!;
    const [p] = await db.insert(proposals).values({
      ownerId: OWNER, leadId, title: `BEO ${n}`, status: "accepted", publicToken: `beo-${OWNER}-${n}`,
      lineItems: JSON.stringify([{ description: "Venue hire", qty: 1, unitPrice: 500, total: 500 }, ...lines.map(d => ({ description: d, qty: 20, unitPrice: 40, total: 800 }))]),
    } as any).returning();
    const [b] = await db.insert(bookings).values({
      ownerId: OWNER, leadId, proposalId: p.id, firstName: "Beo", email: `beo-${OWNER}@example.test`,
      eventDate: new Date("2027-03-12T07:00:00Z"), guestCount: 20, status: "confirmed",
    } as any).returning();
    const [rs] = await db.insert(runsheets).values({ ownerId: OWNER, bookingId: b.id, title: `BEO ${n}` } as any).returning();
    if (dishes.length) {
      await db.insert(fnbItems).values(dishes.map((dishName, i) => ({ runsheetId: rs.id, ownerId: OWNER, course: "Canapés", dishName, qty: 20, sortOrder: i })));
    }
    return { proposal: p, booking: b, fnbList: dishes.map(dishName => ({ dishName })) };
  }

  it("a dish ordered on its own doesn't bring in a package that contains it", async () => {
    const db = (await getDb())!;
    const e = await event(1, ["Arancini"], []);
    expect(await beoMenuPackages(db, OWNER, { fnbList: e.fnbList, proposalLineItems: e.proposal.lineItems })).toEqual([]);
    const html = await beoHtml(e.booking.id);
    expect(html).toContain("Arancini");
    expect(html).not.toContain("Canape package");
    expect(html).not.toContain("Six pieces each");
  });

  it("a package sold on the proposal prints, with its ticked items as the menu", async () => {
    const db = (await getDb())!;
    const e = await event(2, ["Focaccia"], [line]);
    const got = await beoMenuPackages(db, OWNER, { fnbList: e.fnbList, proposalLineItems: e.proposal.lineItems });
    expect(got.map(p => [p.id, p.menuText])).toEqual([[canapes, "Arancini\nOlives"]]);
    const html = await beoHtml(e.booking.id);
    expect(html).toContain("Canape package");
    expect(html).toContain("Olives");
  });

  it("a deleted package still prints for the events that bought it, and never by dish name", async () => {
    const db = (await getDb())!;
    const { id } = await caller.menu.createPackage({ name: "Grazing table", type: "food", chefNotes: "Cheese\nCharcuterie", catalogueItemIds: [olives] });
    const sold = await event(3, [], [packageLineDescription({ type: "food", name: "Grazing table" })]);
    await caller.menu.deletePackage({ id });
    expect((await beoMenuPackages(db, OWNER, { fnbList: [], proposalLineItems: sold.proposal.lineItems })).map(p => [p.name, p.menuText]))
      .toEqual([["Grazing table", "Cheese\nCharcuterie"]]);
    // Another event ordering Olives on its own gets neither package.
    const other = await event(4, ["Olives"], []);
    expect(await beoMenuPackages(db, OWNER, { fnbList: other.fnbList, proposalLineItems: other.proposal.lineItems })).toEqual([]);
  });

  it("older hand-typed package items still find their menu by dish name, unless the package was deleted", async () => {
    const db = (await getDb())!;
    const [legacy] = await db.insert(menuPackages).values({ ownerId: OWNER, name: "Long lunch", type: "food", description: "Three courses", chefNotes: "ENTRÉE\nBurrata\nMAIN\nPorchetta" }).returning();
    await db.insert(menuItems).values({ ownerId: OWNER, packageId: legacy.id, name: "Porchetta" });
    const e = await event(5, ["porchetta "], []);
    expect((await beoMenuPackages(db, OWNER, { fnbList: e.fnbList, proposalLineItems: e.proposal.lineItems })).map(p => p.id)).toEqual([legacy.id]);
    await db.update(menuPackages).set({ archivedAt: new Date() }).where(eq(menuPackages.id, legacy.id));
    expect(await beoMenuPackages(db, OWNER, { fnbList: e.fnbList, proposalLineItems: e.proposal.lineItems })).toEqual([]);
  });

  it("a line shared by a deleted package and its replacement prints the live one once", async () => {
    const db = (await getDb())!;
    const { id: old } = await caller.menu.createPackage({ name: "Feast", type: "food", chefNotes: "Old feast" });
    await caller.menu.deletePackage({ id: old });
    const { id: fresh } = await caller.menu.createPackage({ name: "Feast", type: "food", chefNotes: "New feast" });
    const feast = packageLineDescription({ type: "food", name: "Feast" });
    const e = await event(6, [], [feast]);
    expect((await beoMenuPackages(db, OWNER, { fnbList: [], proposalLineItems: e.proposal.lineItems })).map(p => [p.id, p.menuText])).toEqual([[fresh, "New feast"]]);
  });
});
