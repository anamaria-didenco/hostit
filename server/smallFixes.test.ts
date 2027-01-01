import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { ENV } from "./_core/env";
import { getDb } from "./db";
import { menuCategories, users, venueSettings, xeroConnections } from "../drizzle/schema";
import { createVenueOwner, DEFAULT_VENUE_NAME, newVenueNaming } from "./signup";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("small fixes, in the source", () => {
  it("INVOICE buttons show only once Xero is connected", () => {
    const dash = src("client/src/pages/Dashboard.tsx");
    expect(dash).toContain("trpc.xero.hasConnection.useQuery");
    // All five ways in: the two sidebar ones, the two drawer ones and the Money section.
    expect(dash.match(/\{canInvoice && \(/g)?.length).toBe(4);
    expect(dash).toContain("{!selectedBooking._isLead && canInvoice && (");
  });

  it("Smart paste is only offered when the server has an AI key", () => {
    const dash = src("client/src/pages/Dashboard.tsx");
    expect(dash).toContain("trpc.ai.available.useQuery");
    expect(dash).toContain("const enquiryPasteMode = enquiryPasteChoice && smartPasteAvailable;");
    expect(dash).toMatch(/\{smartPasteAvailable && \(\s*<div role="tablist" aria-label="How to add this enquiry"/);
  });

  it("no Bar Franco address or slug as example text", () => {
    const dash = src("client/src/pages/Dashboard.tsx");
    expect(dash).not.toMatch(/Cashel|Christchurch/);
    expect(src("client/public/embed.js")).not.toMatch(/bar-franco/i);
  });

  it("the Welcome page only promises the checklist's real steps", () => {
    const welcome = src("client/src/pages/Welcome.tsx");
    expect(welcome).not.toMatch(/deposit terms|branding/);
    expect(welcome).toContain("its name, your spaces and menu, your email, and where new enquiries are sent");
  });

  it("Integrations says what the connect button connects, and keeps server set-up words for whoever runs VenueFlow", () => {
    const dash = src("client/src/pages/Dashboard.tsx");
    expect(dash).not.toContain("New API connection");
    expect(dash).toContain("Connect Now Book It");
    const xero = src("client/src/components/XeroSettingsCard.tsx");
    expect(xero).toMatch(/isPlatformOwner\s*\n?\s*\? "Needs XERO_CLIENT_ID/);
    expect(xero).toContain("Connecting to Xero isn't available yet.");
  });

  it("a new venue is named from sign-up, or \"My venue\", never \"<your name>'s Venue\"", () => {
    expect(newVenueNaming("  The  Harbour Rooms ")).toEqual({ name: "The Harbour Rooms", slugBase: "the-harbour-rooms" });
    expect(newVenueNaming("")).toEqual({ name: DEFAULT_VENUE_NAME, slugBase: "venue" });
    expect(newVenueNaming("!!!")).toEqual({ name: "!!!", slugBase: "venue" });
    expect(src("server/signup.ts")).not.toMatch(/'s Venue`/);
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 991500 + Math.floor(Math.random() * 400);
function ctx(id = OWNER): TrpcContext {
  return {
    user: { id, openId: `small-${id}`, email: "owner@example.test", name: "Small Fixes", loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() } as any,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
}

d("small fixes (DB)", () => {
  const caller = appRouter.createCaller(ctx());
  const newOwners: number[] = [];
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(menuCategories).where(inArray(menuCategories.ownerId, [OWNER, OWNER + 1]));
    await db.delete(xeroConnections).where(eq(xeroConnections.ownerId, OWNER));
    if (newOwners.length) {
      await db.delete(venueSettings).where(inArray(venueSettings.ownerId, newOwners));
      await db.delete(users).where(inArray(users.id, newOwners));
    }
  });

  it("renames a catalogue category, refuses a blank name, and never touches another venue's", async () => {
    const db = (await getDb())!;
    const [mine] = await db.insert(menuCategories).values({ ownerId: OWNER, name: "Canapes", type: "food", createdAt: Date.now() }).returning();
    const [theirs] = await db.insert(menuCategories).values({ ownerId: OWNER + 1, name: "Theirs", type: "food", createdAt: Date.now() }).returning();
    await caller.menuCatalog.updateCategory({ id: mine.id, name: "  Canapés  " });
    await expect(caller.menuCatalog.updateCategory({ id: mine.id, name: "   " })).rejects.toThrow();
    await caller.menuCatalog.updateCategory({ id: theirs.id, name: "Hijacked" });
    const rows = await db.select().from(menuCategories).where(inArray(menuCategories.id, [mine.id, theirs.id]));
    expect(rows.find(r => r.id === mine.id)?.name).toBe("Canapés");
    expect(rows.find(r => r.id === theirs.id)?.name).toBe("Theirs");
  });

  it("knows whether Xero is connected without calling Xero", async () => {
    expect(await caller.xero.hasConnection()).toEqual({ connected: false });
    const db = (await getDb())!;
    await db.insert(xeroConnections).values({ ownerId: OWNER, tenantId: "tenant-test", tenantName: "Test Org" } as any);
    expect(await caller.xero.hasConnection()).toEqual({ connected: true });
  });

  it("says whether AI is set up on this server", async () => {
    expect(await caller.ai.available()).toEqual({ available: !!ENV.forgeApiKey });
  });

  it("signs a new venue up under its own name and address, or \"My venue\" with no name given", async () => {
    const rand = Math.random().toString(36).slice(2, 8);
    const named = await createVenueOwner({ email: `named-${rand}@example.test`, password: "longenough1", name: "Jordan", venueName: `Harbour Rooms ${rand}` });
    const unnamed = await createVenueOwner({ email: `unnamed-${rand}@example.test`, password: "longenough1", name: "Jordan" });
    newOwners.push(named.id, unnamed.id);
    const db = (await getDb())!;
    const vs = await db.select().from(venueSettings).where(inArray(venueSettings.ownerId, [named.id, unnamed.id]));
    const a = vs.find(v => v.ownerId === named.id)!;
    const b = vs.find(v => v.ownerId === unnamed.id)!;
    expect(a).toMatchObject({ name: `Harbour Rooms ${rand}`, slug: `harbour-rooms-${rand}` });
    expect(b).toMatchObject({ name: "My venue", slug: `venue-${unnamed.id}` });
    // The checklist still asks an unnamed venue to name itself.
    const setup = await appRouter.createCaller(ctx(unnamed.id)).quickstart.setupStatus();
    expect(setup?.venueDetails).toBe(false);
  });
});
