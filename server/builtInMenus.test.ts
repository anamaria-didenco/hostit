/**
 * Bar Franco's built-in drinks list and Shared Franco dishes are offered only
 * in Bar Franco's workspace (the platform owner). Other venues build from
 * their own Menu & Catalogue, and an old proposal still shows exactly what
 * was sold. The database part is skipped without DATABASE_URL and cleans up
 * after itself.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { allowedBuiltInKeys } from "../shared/builtInMenus";
import { DRINKS_MENU, selectedDrinkItems } from "../shared/drinksMenu";
import { SHARED_MENU_SECTIONS, selectedSharedMenuSections } from "../shared/proposalSharedMenu";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { ENV } from "./_core/env";
import { getDb } from "./db";
import { leads, proposalDrinks, proposals, users } from "../drizzle/schema";

const drinkA = DRINKS_MENU[0].items[0].key;
const drinkB = DRINKS_MENU[0].items[1].key;
const drinkC = DRINKS_MENU[1].items[0].key;
const dishA = SHARED_MENU_SECTIONS[0].items[0].key;
const dishB = SHARED_MENU_SECTIONS[0].items[1].key;

describe("allowedBuiltInKeys", () => {
  it("lets Bar Franco pick anything from its own lists", () => {
    expect(allowedBuiltInKeys([drinkA, drinkC], [], true)).toEqual([drinkA, drinkC]);
    expect(allowedBuiltInKeys(undefined, [drinkA], true)).toEqual([]);
  });

  it("lets another venue keep or untick what is already on the proposal, but not add", () => {
    expect(allowedBuiltInKeys([drinkA, drinkC], [drinkA, drinkB], false)).toEqual([drinkA]);
    expect(allowedBuiltInKeys([], [drinkA, drinkB], false)).toEqual([]);
    expect(allowedBuiltInKeys([drinkC], null, false)).toEqual([]);
    // Retired keys from the previous menu are kept the same way.
    expect(allowedBuiltInKeys(["aperol_spritz"], ["aperol_spritz"], false)).toEqual(["aperol_spritz"]);
  });

  it("old keys still read back, so proposals show what was sold", () => {
    expect(selectedDrinkItems(["aperol_spritz", drinkA]).map(d => d.key)).toEqual([drinkA, "aperol_spritz"]);
    expect(selectedSharedMenuSections(["antipasto_olives"])[0].items.map(i => i.key)).toEqual(["antipasto_olives"]);
  });
});

describe("proposal builder shows the built-in lists only to Bar Franco", () => {
  const builder = fs.readFileSync(path.resolve(__dirname, "../client/src/pages/ProposalBuilder.tsx"), "utf8");

  it("gates the drinks list and Shared Franco on the platform owner", () => {
    expect(builder).toContain("const offersBuiltInMenus = isPlatformOwner;");
    expect(builder).toMatch(/\{offersBuiltInMenus && DRINKS_MENU\.map\(/);
    expect(builder).toMatch(/\.\.\.\(offersBuiltInMenus \? SHARED_MENU_SECTIONS : \[\]\)/);
    // The old wording pointed at a screen that no longer exists.
    expect(builder).not.toContain("Dashboard → Menu Catalogue");
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const TAG = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;

function ctxFor(user: { id: number; openId: string }): TrpcContext {
  return {
    user: {
      id: user.id, openId: user.openId, email: `${user.openId}@example.test`, name: "Menu Test",
      loginMethod: "local", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as NonNullable<TrpcContext["user"]>,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  } as TrpcContext;
}

describe.skipIf(!HAS_DB)("proposals.saveDrinks and Bar Franco's lists (DB)", () => {
  const prevOwnerOpenId = ENV.ownerOpenId;
  let franco: { id: number; openId: string };
  let other: { id: number; openId: string };
  const made: number[] = [];

  beforeAll(async () => {
    ENV.ownerOpenId = `franco-menus-${TAG}`;
    const db = (await getDb())!;
    const [f] = await db.insert(users).values({ openId: `franco-menus-${TAG}`, name: "Franco", role: "user" }).returning();
    const [o] = await db.insert(users).values({ openId: `other-menus-${TAG}`, name: "Other", role: "user" }).returning();
    franco = { id: f.id, openId: f.openId };
    other = { id: o.id, openId: o.openId };
  });

  afterAll(async () => {
    ENV.ownerOpenId = prevOwnerOpenId;
    const db = (await getDb())!;
    if (made.length) {
      await db.delete(proposalDrinks).where(inArray(proposalDrinks.proposalId, made));
      await db.delete(proposals).where(inArray(proposals.id, made));
    }
    await db.delete(leads).where(inArray(leads.ownerId, [franco.id, other.id]));
    await db.delete(users).where(inArray(users.id, [franco.id, other.id]));
  });

  async function newProposal(owner: { id: number }) {
    const db = (await getDb())!;
    const [lead] = await db.insert(leads).values({ ownerId: owner.id, firstName: "Menu", email: `menu-${TAG}@example.test`, source: "manual" }).returning();
    const [p] = await db.insert(proposals).values({ ownerId: owner.id, leadId: lead.id, title: "Menu test", status: "draft", publicToken: `menus-${TAG}-${made.length}-${owner.id}` } as any).returning();
    made.push(p.id);
    return p;
  }

  it("Bar Franco can add its drinks and Shared Franco dishes", async () => {
    const p = await newProposal(franco);
    const caller = appRouter.createCaller(ctxFor(franco));
    await caller.proposals.saveDrinks({ proposalId: p.id, barOption: "cash_bar", selectedDrinks: [drinkA, drinkC], customDrinks: [], selectedSampleItems: [dishA] });
    const saved: any = await caller.proposals.getDrinks({ proposalId: p.id });
    expect(saved.selectedDrinks).toEqual([drinkA, drinkC]);
    expect(saved.selectedSampleItems).toEqual([dishA]);
  });

  it("another venue keeps what its old proposal sold, can untick, and can't add", async () => {
    const p = await newProposal(other);
    const db = (await getDb())!;
    // Saved before the change, when every venue was offered the lists.
    await db.insert(proposalDrinks).values({
      proposalId: p.id, ownerId: other.id, barOption: "cash_bar",
      selectedDrinks: [drinkA, drinkB, "aperol_spritz"], customDrinks: [], selectedSampleItems: [dishA, dishB],
    });
    const caller = appRouter.createCaller(ctxFor(other));
    // Its own drinks (custom) save as before; re-saving unchanged keeps everything.
    await caller.proposals.saveDrinks({ proposalId: p.id, barOption: "bar_tab", selectedDrinks: [drinkA, drinkB, "aperol_spritz"], customDrinks: [{ name: "House Lager", price: 9 }], selectedSampleItems: [dishA, dishB] });
    let saved: any = await caller.proposals.getDrinks({ proposalId: p.id });
    expect(saved.selectedDrinks).toEqual([drinkA, drinkB, "aperol_spritz"]);
    expect(saved.selectedSampleItems).toEqual([dishA, dishB]);
    expect(saved.customDrinks).toEqual([{ name: "House Lager", price: 9 }]);
    // Untick one, and try to add a new one from Bar Franco's list.
    await caller.proposals.saveDrinks({ proposalId: p.id, barOption: "bar_tab", selectedDrinks: [drinkA, "aperol_spritz", drinkC], customDrinks: [], selectedSampleItems: [dishB] });
    saved = await caller.proposals.getDrinks({ proposalId: p.id });
    expect(saved.selectedDrinks).toEqual([drinkA, "aperol_spritz"]);
    expect(saved.selectedSampleItems).toEqual([dishB]);
  });

  it("a new proposal at another venue gets none of Bar Franco's items", async () => {
    const p = await newProposal(other);
    const caller = appRouter.createCaller(ctxFor(other));
    await caller.proposals.saveDrinks({ proposalId: p.id, barOption: "cash_bar", selectedDrinks: [drinkA], customDrinks: [], selectedSampleItems: [dishA] });
    const [row] = await (await getDb())!.select().from(proposalDrinks).where(eq(proposalDrinks.proposalId, p.id));
    expect(row.selectedDrinks).toEqual([]);
    expect(row.selectedSampleItems).toEqual([]);
  });
});
