import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { venueSettings } from "../drizzle/schema";
import { DEFAULT_STATUSES } from "@shared/enquiryStatuses";

/** The server refuses a statuses save that deletes a built-in status. */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 940000 + Math.floor(Math.random() * 9999);

function ctx(): TrpcContext {
  return {
    user: {
      id: OWNER, openId: `core-status-${OWNER}`, email: "owner@example.test", name: "Core Status Test",
      loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as any,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
}

d("venue.update and the built-in statuses (DB)", () => {
  const caller = appRouter.createCaller(ctx());
  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({ id: OWNER as any, ownerId: OWNER, name: "Core Status Venue", slug: `core-status-${OWNER}` });
  });
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });

  it("saves a renamed built-in status and a venue's own extra one", async () => {
    const list = [...DEFAULT_STATUSES.map(s => (s.key === "contacted" ? { ...s, label: "Replied" } : s)), { key: "site_visit", label: "Site Visit", colorId: "teal" }];
    await caller.venue.update({ customStatuses: JSON.stringify(list) });
    const db = (await getDb())!;
    const [vs] = await db.select({ customStatuses: venueSettings.customStatuses }).from(venueSettings).where(eq(venueSettings.ownerId, OWNER));
    expect(JSON.parse(vs.customStatuses!)).toEqual(list);
  });

  it("refuses to delete a built-in status, with a plain message, and keeps the saved list", async () => {
    const noHold = DEFAULT_STATUSES.filter(s => s.key !== "tentative");
    await expect(caller.venue.update({ customStatuses: JSON.stringify(noHold) }))
      .rejects.toThrow('"On Hold" is a built-in status the app moves enquiries into, so it can be renamed but not deleted.');
    const db = (await getDb())!;
    const [vs] = await db.select({ customStatuses: venueSettings.customStatuses }).from(venueSettings).where(eq(venueSettings.ownerId, OWNER));
    expect(JSON.parse(vs.customStatuses!).some((s: any) => s.key === "tentative")).toBe(true);
  });
});
