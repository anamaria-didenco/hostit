/**
 * The event page's extras are gone (owner decision): the Comms log,
 * Budget plan, Equipment and Seating tabs, and the Overview's "Record actual
 * spend" prompt. Their server procedures went with them, but what venues
 * already saved stays in the database, and the budget lines still show in
 * "Budget & spend". The data part runs against the real database and is
 * skipped without DATABASE_URL; it cleans up after itself.
 */
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { bookings, communications, eventBudgets, eventEquipment, seatingCharts } from "../drizzle/schema";
import { EVENT_MODULE_TABS, eventModuleTabs, opensSpendSection, pickEventModuleTab } from "../client/src/lib/eventTabs";

const procedures = (appRouter as any)._def.procedures as Record<string, unknown>;

describe("event page extras: server procedures", () => {
  it("the removed screens' procedures are off the API", () => {
    for (const path of [
      "comms.list", "comms.create", "comms.delete",
      "equipment.listEvent", "equipment.addToEvent", "equipment.updateEvent", "equipment.deleteEvent",
      "seating.get", "seating.save",
      "bookings.pendingSpend", "bookings.recordActualSpend", "bookings.dismissSpendPrompt",
    ]) expect(procedures[path], path).toBeUndefined();
  });

  it("Budget & spend keeps its procedures", () => {
    for (const path of ["budgets.list", "budgets.create", "budgets.update", "budgets.delete", "bookings.getById"]) {
      expect(procedures[path], path).toBeDefined();
    }
  });
});

describe("event page tabs (lib/eventTabs)", () => {
  it("has only Contracts and Client portal", () => {
    expect(EVENT_MODULE_TABS.map(t => t.label)).toEqual(["Contracts", "Client portal"]);
  });

  it("opens Contracts by default and for old links to removed tabs", () => {
    for (const old of [null, undefined, "", "comms", "budget", "equipment", "seating", "nonsense"]) {
      expect(pickEventModuleTab(old as any, false), String(old)).toBe("contracts");
    }
    expect(pickEventModuleTab("portal", false)).toBe("portal");
  });

  it("gives a staff login no tabs (it can read neither contracts nor portal links)", () => {
    expect(eventModuleTabs(true)).toEqual([]);
    expect(pickEventModuleTab("portal", true)).toBeNull();
    expect(pickEventModuleTab("contracts", true)).toBeNull();
  });

  it("sends the SPEND button and old Budget plan links to Budget & spend", () => {
    expect(opensSpendSection("spend")).toBe(true);
    expect(opensSpendSection("budget")).toBe(true);
    for (const t of [null, "contracts", "portal", "comms"]) expect(opensSpendSection(t), String(t)).toBe(false);
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const OWNER = 930000 + Math.floor(Math.random() * 9999);

function ctx(): TrpcContext {
  return {
    user: {
      id: OWNER, openId: `extras-test-${OWNER}`, email: `owner${OWNER}@example.test`, name: "Extras Test",
      loginMethod: "local", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as NonNullable<TrpcContext["user"]>,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
}

describe.skipIf(!HAS_DB)("event page extras: saved data stays", () => {
  afterAll(async () => {
    const db = (await getDb())!;
    for (const t of [eventEquipment, communications, seatingCharts, eventBudgets, bookings] as const) {
      await db.delete(t as any).where(eq((t as any).ownerId, OWNER));
    }
  });

  it("keeps equipment, comms, seating and actual-spend values, and budget lines still list", async () => {
    const db = (await getDb())!;
    const now = Date.now();
    const [b] = await db.insert(bookings).values({
      ownerId: OWNER, firstName: "Extras", email: "extras@example.test",
      eventDate: new Date("2026-03-01T00:00:00Z"), status: "finished",
      actualSpend: "4321.50", actualSpendNotes: "Bar tab ran over", actualSpendRecordedAt: new Date(),
    }).returning();
    await db.insert(eventEquipment).values({ ownerId: OWNER, bookingId: b.id, name: "PA system", createdAt: now });
    await db.insert(communications).values({ ownerId: OWNER, bookingId: b.id, body: "Called about parking", createdAt: now });
    await db.insert(seatingCharts).values({ ownerId: OWNER, bookingId: b.id, canvasData: "[]", createdAt: now, updatedAt: now });
    await db.insert(eventBudgets).values({ ownerId: OWNER, bookingId: b.id, name: "Venue hire", category: "venue", type: "expense", estimatedAmount: 500, createdAt: now });

    const caller = appRouter.createCaller(ctx());
    // The old Budget plan lines (old categories too) show in Budget & spend.
    const lines = await caller.budgets.list({ bookingId: b.id });
    expect(lines.map((l: any) => [l.name, l.category])).toEqual([["Venue hire", "venue"]]);
    // The event still reads, with the actual spend typed before.
    const got: any = await caller.bookings.getById({ id: b.id });
    expect(got.actualSpend).toBe("4321.50");
    expect(got.actualSpendNotes).toBe("Bar tab ran over");

    expect(await db.select().from(eventEquipment).where(eq(eventEquipment.bookingId, b.id))).toHaveLength(1);
    expect(await db.select().from(communications).where(eq(communications.bookingId, b.id))).toHaveLength(1);
    expect(await db.select().from(seatingCharts).where(eq(seatingCharts.bookingId, b.id))).toHaveLength(1);
  });
});
