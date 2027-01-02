/**
 * The BEO prints a menu package (its name, price and menu) only when the
 * event bought it: the event's proposal has the package's line. A dish that
 * also sits in a package but was ordered on its own doesn't pull the package
 * in. Older hand-typed package items still match by dish name. Once the
 * proposal has gone out, the BEO prints what it showed the client then (its
 * saved copy), so the kitchen sheet and the client's page agree on what was
 * sold. Throwaway owner; skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { beoMenuPackages, menuChoiceWords, packageProposal, pendingMenuChoice } from "./beoMenuPackages";
import { menuChoiceLines } from "../shared/proposalTotals";
import { handleBeoPdf } from "./beoPdf";
import { proposalMenus } from "./proposalMenus";
import { expireOverdueProposals } from "./proposalExpiry";
import { respondToProposal } from "./proposalResponses";
import { bookings, fnbItems, leadActivity, leads, menuCategories, menuCategoryItems, menuItems, menuPackages, proposals, runsheets, venueNotifications } from "../drizzle/schema";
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

/** The BEO's on-screen HTML for a booking, the same document that prints:
 *  the team's run sheet, or with `copy: "client"` the client's copy. */
async function beoHtml(bookingId: number, query: Record<string, string> = {}): Promise<string> {
  let body = "";
  let status = 200;
  const req: any = { params: { bookingId: String(bookingId) }, query: { format: "html", ...query }, user: { id: OWNER } };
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

describe("a choice of menus on the BEO", () => {
  const ga = packageLineDescription({ type: "food", name: "Garden menu" });
  const ta = packageLineDescription({ type: "food", name: "Tasting menu" });
  const lines = (...ds: string[]) => JSON.stringify(ds.map(description => ({ description, qty: 10, unitPrice: 50, total: 500 })));

  it("is pending while the proposal offers two or more menus to choose from", () => {
    expect(menuChoiceLines([{ description: "Room hire" }, { description: ga }, { description: ta }, { description: ga }], true)).toEqual([ga, ta]);
    expect(pendingMenuChoice({ lineItems: lines("Room hire", ga, ta), menuChoice: true })).toBe("Garden menu or Tasting menu");
    expect(menuChoiceWords(["A", "B", "C"])).toBe("A, B or C");
  });

  it("isn't when the menus add up, or only one is left", () => {
    expect(pendingMenuChoice({ lineItems: lines(ga, ta), menuChoice: false })).toBeNull();
    expect(pendingMenuChoice({ lineItems: lines("Room hire", ga), menuChoice: true })).toBeNull();
    expect(pendingMenuChoice(null)).toBeNull();
    expect(menuChoiceLines([{ description: ga }], true)).toEqual([]);
  });
});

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
    await db.delete(leadActivity).where(eq(leadActivity.ownerId, OWNER));
    await db.delete(venueNotifications).where(eq(venueNotifications.ownerId, OWNER));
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
  /** What the BEO prints for an event, reading its proposal as it is now. */
  async function printed(e: { proposal: { id: number }; fnbList: Array<{ dishName: string }> }) {
    const db = (await getDb())!;
    const [proposal] = await db.select().from(proposals).where(eq(proposals.id, e.proposal.id));
    return beoMenuPackages(db, OWNER, { fnbList: e.fnbList, proposal });
  }
  /** What the client's page shows for the event's proposal. */
  async function clientSees(proposalId: number) {
    const db = (await getDb())!;
    const [p] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    return proposalMenus(OWNER, p.lineItems, p.packageMenus);
  }

  it("a dish ordered on its own doesn't bring in a package that contains it", async () => {
    const db = (await getDb())!;
    const e = await event(1, ["Arancini"], []);
    expect(await printed(e)).toEqual([]);
    const html = await beoHtml(e.booking.id);
    expect(html).toContain("Arancini");
    expect(html).not.toContain("Canape package");
    expect(html).not.toContain("Six pieces each");
  });

  it("a package sold on the proposal prints, with its ticked items as the menu", async () => {
    const db = (await getDb())!;
    const e = await event(2, ["Focaccia"], [line]);
    const got = await printed(e);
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
    expect((await printed(sold)).map(p => [p.name, p.menuText]))
      .toEqual([["Grazing table", "Cheese\nCharcuterie"]]);
    // Another event ordering Olives on its own gets neither package.
    const other = await event(4, ["Olives"], []);
    expect(await printed(other)).toEqual([]);
  });

  it("older hand-typed package items still find their menu by dish name, unless the package was deleted", async () => {
    const db = (await getDb())!;
    const [legacy] = await db.insert(menuPackages).values({ ownerId: OWNER, name: "Long lunch", type: "food", description: "Three courses", chefNotes: "ENTRÉE\nBurrata\nMAIN\nPorchetta" }).returning();
    await db.insert(menuItems).values({ ownerId: OWNER, packageId: legacy.id, name: "Porchetta" });
    const e = await event(5, ["porchetta "], []);
    expect((await printed(e)).map(p => p.id)).toEqual([legacy.id]);
    await db.update(menuPackages).set({ archivedAt: new Date() }).where(eq(menuPackages.id, legacy.id));
    expect(await printed(e)).toEqual([]);
  });

  it("delete then re-create: an event sold before prints what it was sold, as the client's page does", async () => {
    const db = (await getDb())!;
    const feast = packageLineDescription({ type: "food", name: "Feast" });
    const { id: old } = await caller.menu.createPackage({ name: "Feast", type: "food", pricePerHead: 90, chefNotes: "ENTRÉE\nOysters\nMAIN\nLamb shoulder" });
    const soldBefore = await event(6, [], [feast]);
    await caller.menu.deletePackage({ id: old });
    const { id: fresh } = await caller.menu.createPackage({ name: "Feast", type: "food", pricePerHead: 60, chefNotes: "ENTRÉE\nSoup\nMAIN\nChicken" });
    expect((await printed(soldBefore)).map(p => [p.id, p.menuText, p.pricePerHead])).toEqual([[old, "ENTRÉE\nOysters\nMAIN\nLamb shoulder", "90.00"]]);
    expect((await clientSees(soldBefore.proposal.id)).map(m => m.menu)).toEqual(["ENTRÉE\nOysters\nMAIN\nLamb shoulder"]);
    const html = await beoHtml(soldBefore.booking.id);
    expect(html).toContain("Lamb shoulder");
    expect(html).not.toContain("Chicken");
    // An event sold after the new one was made gets the new one, once.
    const soldAfter = await event(7, [], [feast]);
    expect((await printed(soldAfter)).map(p => [p.id, p.menuText])).toEqual([[fresh, "ENTRÉE\nSoup\nMAIN\nChicken"]]);
    await caller.menu.deletePackage({ id: fresh });
  });

  it("renamed, then a new package under the old name: the accepted event's BEO prints the one sold, and the counts stay with it", async () => {
    const db = (await getDb())!;
    const line = packageLineDescription({ type: "food", name: "Canapes" });
    const { id: a } = await caller.menu.createPackage({ name: "Canapes", type: "food", pricePerHead: 40, description: "A: six pieces", catalogueItemIds: [arancini] });
    const e = await event(8, [], [line]);
    await caller.menu.updatePackage({ id: a, name: "Finger food" });
    const { id: b } = await caller.menu.createPackage({ name: "Canapes", type: "food", pricePerHead: 25, description: "B: cheap bites", catalogueItemIds: [olives] });

    // The kitchen sheet prints A under the name it was sold as, at A's price.
    expect((await printed(e)).map(p => [p.id, p.name, p.description, p.menuText, p.pricePerHead]))
      .toEqual([[a, "Canapes", "A: six pieces", "Arancini", "40.00"]]);
    expect((await clientSees(e.proposal.id)).map(m => [m.description, m.menu])).toEqual([["A: six pieces", "Arancini"]]);
    const html = await beoHtml(e.booking.id);
    expect(html).toContain("Arancini");
    expect(html).not.toContain("Olives");
    expect(html).not.toContain("B: cheap bites");
    expect((await caller.menu.getPackage({ id: a })).proposalCount).toBe(1);
    expect((await caller.menu.getPackage({ id: b })).proposalCount).toBe(0);
    await caller.menu.deletePackage({ id: a });
    await caller.menu.deletePackage({ id: b });
  });

  it("a line that stood for no package prints nothing, even once a package has that name", async () => {
    const kids = packageLineDescription({ type: "food", name: "Kids menu" });
    const e = await event(9, [], [kids]);
    const { id } = await caller.menu.createPackage({ name: "Kids menu", type: "food", description: "NEW kids", chefNotes: "Nuggets" });
    expect(await printed(e)).toEqual([]);
    expect(await beoHtml(e.booking.id)).not.toContain("Nuggets");
    await caller.menu.deletePackage({ id });
  });

  it("the kitchen sheet prints the menu the client accepted, not the package as edited since", async () => {
    const db = (await getDb())!;
    const now = Date.now();
    const [cat] = await db.insert(menuCategories).values({ ownerId: OWNER, name: "Canapés", type: "food", createdAt: now }).returning();
    const [beef, tuna, mushroom] = await db.insert(menuCategoryItems).values([
      { ownerId: OWNER, categoryId: cat.id, name: "Beef sliders", createdAt: now },
      { ownerId: OWNER, categoryId: cat.id, name: "Tuna tartare", createdAt: now },
      { ownerId: OWNER, categoryId: cat.id, name: "Mushroom tart", createdAt: now },
    ]).returning();
    const { id } = await caller.menu.createPackage({
      name: "Party canapes", type: "food", pricePerHead: 45, description: "Four canapes per guest", catalogueItemIds: [arancini, beef.id, tuna.id],
    });
    const [ella] = await db.insert(leads).values({
      ownerId: OWNER, firstName: "Ella", email: `ella-${OWNER}@example.test`, source: "manual",
      spaceName: "Back Bar", eventDate: new Date("2027-06-18T07:00:00Z"), guestCount: 30,
    }).returning();
    const line = packageLineDescription({ type: "food", name: "Party canapes" });
    const p = await caller.proposals.create({
      leadId: ella.id, title: "Ella's birthday", spaceName: "Back Bar", eventDate: "2027-06-18",
      lineItems: [{ description: line, qty: 30, unitPrice: 45, total: 1350 }],
    });
    await caller.proposals.send({ id: p.id });
    // The venue then changes the package in Settings.
    await caller.menu.updatePackage({ id, description: "Five canapes per guest (new)", catalogueItemIds: [arancini, beef.id, mushroom.id] });
    const accepted = { line, name: "Party canapes", description: "Four canapes per guest", menu: "Arancini\nBeef sliders\nTuna tartare" };
    expect(await clientSees(p.id)).toEqual([accepted]);
    await respondToProposal({ token: p.publicToken, action: "accepted" });
    expect(await clientSees(p.id)).toEqual([accepted]);

    const [booking] = await db.select().from(bookings).where(eq(bookings.proposalId, p.id));
    const [row] = await db.select().from(proposals).where(eq(proposals.id, p.id));
    expect(row.status).toBe("accepted");
    expect((await beoMenuPackages(db, OWNER, { fnbList: [], proposal: row })).map(x => [x.id, x.description, x.menuText]))
      .toEqual([[id, "Four canapes per guest", "Arancini\nBeef sliders\nTuna tartare"]]);
    const html = await beoHtml(booking.id);
    expect(html).toContain("Tuna tartare");
    expect(html).not.toContain("Mushroom tart");
    await caller.menu.deletePackage({ id });
  });

  it("an event the venue confirmed itself prints the packages on the proposal the client was sent", async () => {
    const db = (await getDb())!;
    const { id } = await caller.menu.createPackage({ name: "Lunch", type: "food", pricePerHead: 55, description: "Two courses", chefNotes: "Gnocchi\nTiramisu" });
    const { id: other } = await caller.menu.createPackage({ name: "Supper", type: "food", pricePerHead: 35, chefNotes: "Pizza" });
    const lunch = packageLineDescription({ type: "food", name: "Lunch" });
    const supper = packageLineDescription({ type: "food", name: "Supper" });
    // The venue marks the enquiry booked itself: nothing was accepted online.
    const [mia] = await db.insert(leads).values({
      ownerId: OWNER, firstName: "Mia", email: `mia-${OWNER}@example.test`, source: "manual", status: "booked",
      spaceName: "Back Bar", eventDate: new Date("2027-08-06T07:00:00Z"), guestCount: 12,
    }).returning();
    const sent = await caller.proposals.create({
      leadId: mia.id, title: "Mia's lunch", spaceName: "Back Bar", eventDate: "2027-08-06",
      lineItems: [{ description: lunch, qty: 12, unitPrice: 55, total: 660 }],
    });
    await caller.proposals.send({ id: sent.id });
    // A draft made later, and another enquiry's proposal, don't count.
    await caller.proposals.create({
      leadId: mia.id, title: "Mia's supper (draft)", spaceName: "Back Bar", eventDate: "2027-08-06",
      lineItems: [{ description: supper, qty: 12, unitPrice: 35, total: 420 }],
    });
    const booking = await caller.bookings.ensureForLead({ leadId: mia.id });
    expect(booking.proposalId ?? null).toBeNull();
    // Edited in Settings after it was sent: the kitchen gets what the client was sent.
    await caller.menu.updatePackage({ id, chefNotes: "Soup" });

    const [row] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
    const soldOn = await packageProposal(db, OWNER, row, null);
    expect(soldOn?.id).toBe(sent.id);
    expect((await beoMenuPackages(db, OWNER, { fnbList: [], proposal: soldOn })).map(p => [p.id, p.name, p.menuText, p.pricePerHead]))
      .toEqual([[id, "Lunch", "Gnocchi\nTiramisu", "55.00"]]);
    let html = await beoHtml(booking.id);
    expect(html).toContain("Gnocchi");
    expect(html).not.toContain("Soup");
    expect(html).not.toContain("Pizza");

    // Once the client accepts a proposal, that one wins over a later one sent.
    const [accepted] = await db.insert(proposals).values({
      ownerId: OWNER, leadId: mia.id, title: "Mia's supper", status: "accepted", publicToken: `beo-${OWNER}-mia-acc`,
      sentAt: new Date("2026-12-01T00:00:00Z"), respondedAt: new Date("2026-12-02T00:00:00Z"),
      lineItems: JSON.stringify([{ description: supper, qty: 12, unitPrice: 35, total: 420 }]),
    } as any).returning();
    await caller.proposals.send({ id: (await caller.proposals.create({
      leadId: mia.id, title: "Mia's lunch again", spaceName: "Back Bar", eventDate: "2027-08-06",
      lineItems: [{ description: lunch, qty: 12, unitPrice: 55, total: 660 }],
    })).id });
    expect((await packageProposal(db, OWNER, row, null))?.id).toBe(accepted.id);
    html = await beoHtml(booking.id);
    expect(html).toContain("Pizza");
    expect(html).not.toContain("Gnocchi");

    // No proposal sent at all: no package, as before.
    const [solo] = await db.insert(leads).values({
      ownerId: OWNER, firstName: "Solo", email: `solo-${OWNER}@example.test`, source: "manual", status: "booked",
      spaceName: "Back Bar", eventDate: new Date("2027-08-07T07:00:00Z"),
    }).returning();
    const bare = await caller.bookings.ensureForLead({ leadId: solo.id });
    expect(await packageProposal(db, OWNER, bare, null)).toBeNull();
    expect(await beoHtml(bare.id)).not.toContain("Pizza");
    await caller.menu.deletePackage({ id });
    await caller.menu.deletePackage({ id: other });
  });

  it("an event linked to its proposal keeps using that one", async () => {
    const e = await event(10, [], [line]);
    const db = (await getDb())!;
    // Another proposal on the same enquiry, sent later, isn't the event's.
    await db.insert(proposals).values({
      ownerId: OWNER, leadId, title: "Later", status: "sent", publicToken: `beo-${OWNER}-later`, sentAt: new Date(),
      lineItems: JSON.stringify([]),
    } as any);
    const [p] = await db.select().from(proposals).where(eq(proposals.id, e.proposal.id));
    expect((await packageProposal(db, OWNER, e.booking, p))?.id).toBe(e.proposal.id);
  });

  it("a venue-confirmed event keeps its package once the proposal's expiry passes", async () => {
    const db = (await getDb())!;
    const { id } = await caller.menu.createPackage({ name: "Long lunch", type: "food", pricePerHead: 55, chefNotes: "Gnocchi\nTiramisu" });
    const lunch = packageLineDescription({ type: "food", name: "Long lunch" });
    const [ada] = await db.insert(leads).values({
      ownerId: OWNER, firstName: "Ada", email: `ada-${OWNER}@example.test`, source: "manual", status: "booked",
      spaceName: "Back Bar", eventDate: new Date("2027-09-10T07:00:00Z"), guestCount: 12,
    }).returning();
    // Sent with the builder's usual expiry, 14 days out. The client says yes
    // by email and the venue confirms the event itself.
    const expires = new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10);
    const sent = await caller.proposals.create({
      leadId: ada.id, title: "Ada's lunch", spaceName: "Back Bar", eventDate: "2027-09-10", expiresAt: expires,
      lineItems: [{ description: lunch, qty: 12, unitPrice: 55, total: 660 }],
    });
    await caller.proposals.send({ id: sent.id });
    const booking = await caller.bookings.ensureForLead({ leadId: ada.id });
    expect(booking.proposalId ?? null).toBeNull();
    expect(await beoHtml(booking.id)).toContain("Gnocchi");

    // Weeks later its expiry has passed and the hourly job marks it expired:
    // nothing the client agreed changed. (Moved into the past rather than
    // running the job in the future, which would expire other tests' rows.)
    await db.update(proposals).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(proposals.id, sent.id));
    await expireOverdueProposals();
    const [after] = await db.select().from(proposals).where(eq(proposals.id, sent.id));
    expect(after.status).toBe("expired");
    const [row] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
    expect((await packageProposal(db, OWNER, row, null))?.id).toBe(sent.id);
    expect(await beoHtml(booking.id)).toContain("Gnocchi");
    expect(await beoHtml(booking.id, { copy: "client" })).toContain("Gnocchi");

    // A declined proposal still doesn't count.
    await db.update(proposals).set({ status: "declined" }).where(eq(proposals.id, sent.id));
    expect(await packageProposal(db, OWNER, row, null)).toBeNull();
    expect(await beoHtml(booking.id)).not.toContain("Gnocchi");
    await caller.menu.deletePackage({ id });
  });

  it("a choice of menus nobody chose online prints as to be confirmed, not as bought", async () => {
    const db = (await getDb())!;
    const { id: garden } = await caller.menu.createPackage({ name: "Garden menu", type: "food", pricePerHead: 60, chefNotes: "Focaccia\nLamb shoulder" });
    const { id: tasting } = await caller.menu.createPackage({ name: "Tasting menu", type: "food", pricePerHead: 85, chefNotes: "Oysters\nBeef fillet" });
    const ga = packageLineDescription({ type: "food", name: "Garden menu" });
    const ta = packageLineDescription({ type: "food", name: "Tasting menu" });
    const [vic] = await db.insert(leads).values({
      ownerId: OWNER, firstName: "Vic", email: `vic-${OWNER}@example.test`, source: "manual", status: "booked",
      spaceName: "Main", eventDate: new Date("2027-10-01T07:00:00Z"), guestCount: 20,
    }).returning();
    const p = await caller.proposals.create({
      leadId: vic.id, title: "Vic's dinner", spaceName: "Main", eventDate: "2027-10-01", menuChoice: true,
      lineItems: [
        { description: "Room hire", qty: 1, unitPrice: 300, total: 300 },
        { description: ga, qty: 20, unitPrice: 60, total: 1200 },
        { description: ta, qty: 20, unitPrice: 85, total: 1700 },
      ],
    });
    await caller.proposals.send({ id: p.id });
    // The client picks one by phone; the venue confirms the event itself.
    const booking = await caller.bookings.ensureForLead({ leadId: vic.id });
    expect(booking.proposalId ?? null).toBeNull();

    const [row] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
    const soldOn = await packageProposal(db, OWNER, row, null);
    expect(soldOn?.id).toBe(p.id);
    expect(pendingMenuChoice(soldOn)).toBe("Garden menu or Tasting menu");
    expect((await beoMenuPackages(db, OWNER, { fnbList: [], proposal: soldOn })).map(x => [x.id, x.offered ?? false]))
      .toEqual([[garden, true], [tasting, true]]);

    // The kitchen's sheet names the choice and preps neither menu.
    const team = await beoHtml(booking.id);
    expect(team).toContain("To be confirmed:");
    expect(team).toContain("Garden menu or Tasting menu");
    expect(team).toContain("Check which menu they chose before prepping.");
    for (const dish of ["Lamb shoulder", "Beef fillet", "Oysters", "Focaccia"]) expect(team).not.toContain(dish);
    // The client's copy says the same in its words, with no per-head prices.
    const client = await beoHtml(booking.id, { copy: "client" });
    expect(client).toContain("Menu to be confirmed");
    expect(client).toContain("A choice of Garden menu or Tasting menu.");
    for (const bit of ["Lamb shoulder", "Beef fillet", "$60.00 pp", "$85.00 pp"]) expect(client).not.toContain(bit);

    // The venue takes the menu the client didn't choose off the proposal:
    // the one left is the event's menu.
    await caller.proposals.update({
      id: p.id,
      lineItems: [
        { description: "Room hire", qty: 1, unitPrice: 300, total: 300 },
        { description: ga, qty: 20, unitPrice: 60, total: 1200 },
      ],
    });
    const [edited] = await db.select().from(proposals).where(eq(proposals.id, p.id));
    expect(pendingMenuChoice(edited)).toBeNull();
    expect((await beoMenuPackages(db, OWNER, { fnbList: [], proposal: edited })).map(x => [x.id, x.offered ?? false]))
      .toEqual([[garden, false]]);
    const now = await beoHtml(booking.id);
    expect(now).toContain("Lamb shoulder");
    expect(now).not.toContain("Beef fillet");
    expect(now).not.toContain("To be confirmed:");
    expect(await beoHtml(booking.id, { copy: "client" })).not.toContain("Menu to be confirmed");
    await caller.menu.deletePackage({ id: garden });
    await caller.menu.deletePackage({ id: tasting });
  });

  it("accepting saves the menu of a proposal sent before copies were kept", async () => {
    const db = (await getDb())!;
    const { id } = await caller.menu.createPackage({ name: "Pranzo", type: "food", pricePerHead: 50, chefNotes: "Risotto\nPanna cotta" });
    const [lead] = await db.insert(leads).values({
      ownerId: OWNER, firstName: "Leo", email: `leo-${OWNER}@example.test`, source: "manual",
      spaceName: "Back Bar", eventDate: new Date("2027-07-02T07:00:00Z"),
    }).returning();
    const line = packageLineDescription({ type: "food", name: "Pranzo" });
    // Sent before this change: no copy on it.
    const [p] = await db.insert(proposals).values({
      ownerId: OWNER, leadId: lead.id, title: "Old send", status: "sent", publicToken: `beo-${OWNER}-old`, spaceName: "Back Bar",
      lineItems: JSON.stringify([{ description: line, qty: 10, unitPrice: 50, total: 500 }]),
    } as any).returning();
    await respondToProposal({ token: p.publicToken, action: "accepted" });
    const [row] = await db.select().from(proposals).where(eq(proposals.id, p.id));
    expect(row.packageMenus).toEqual([{
      line, packageId: id, description: null, menu: "Risotto\nPanna cotta",
      kitchenMenu: "Risotto\nPanna cotta", pricePerHead: "50.00", customPriceLabel: null,
    }]);
    await caller.menu.updatePackage({ id, chefNotes: "Pasta" });
    expect((await beoMenuPackages(db, OWNER, { fnbList: [], proposal: (await db.select().from(proposals).where(eq(proposals.id, p.id)))[0] })).map(x => x.menuText))
      .toEqual(["Risotto\nPanna cotta"]);
    await caller.menu.deletePackage({ id });
  });
});
