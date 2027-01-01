import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { contractDeleteRefusal, contractEditRefusal } from "./contractRules";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { bookings, contracts, venueSettings } from "../drizzle/schema";

describe("contract rules", () => {
  it("only a draft can be edited", () => {
    expect(contractEditRefusal({ status: "draft" })).toBeNull();
    expect(contractEditRefusal({ status: "sent" })).toMatch(/has been sent/);
    expect(contractEditRefusal({ status: "signed" })).toMatch(/is signed/);
  });

  it("a signed contract is kept unless deleting it is confirmed, and says whose signature it is", () => {
    const signed = { status: "signed", signerName: "Riley Example", signedAt: Date.UTC(2027, 2, 14, 2) };
    expect(contractDeleteRefusal(signed, false)).toBe(
      "This contract was signed by Riley Example on 14 March 2027. It's your record that they agreed to the terms, so it has been kept. Delete it only if you're sure you no longer need it.",
    );
    expect(contractDeleteRefusal(signed, true)).toBeNull();
    expect(contractDeleteRefusal({ status: "draft" }, false)).toBeNull();
    expect(contractDeleteRefusal({ status: "sent" }, false)).toBeNull();
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 990900 + Math.floor(Math.random() * 90);
function ctx(): TrpcContext {
  return {
    user: { id: OWNER, openId: `contracts-${OWNER}`, email: "owner@example.test", name: "Contract Test", loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() } as any,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
}

d("contracts.update and contracts.delete (DB)", () => {
  const caller = appRouter.createCaller(ctx());
  let bookingId = 0;
  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({ id: OWNER as any, ownerId: OWNER, name: "Contract Venue", slug: `contracts-${OWNER}` });
    const [b] = await db.insert(bookings).values({ ownerId: OWNER, firstName: "Riley", email: "riley@example.test", status: "confirmed", eventDate: new Date("2027-05-01T06:00:00Z"), spaceName: "Hall" } as any).returning();
    bookingId = b.id;
  });
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(contracts).where(eq(contracts.ownerId, OWNER));
    await db.delete(bookings).where(eq(bookings.ownerId, OWNER));
    await db.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });

  it("edits a draft, and refuses once it has been sent", async () => {
    const c = await caller.contracts.create({ title: "Venue hire", body: "Teh terms", bookingId });
    const saved = await caller.contracts.update({ id: c.id, body: "The terms", clientName: "  Riley Example " });
    expect(saved).toMatchObject({ body: "The terms", clientName: "Riley Example", title: "Venue hire" });
    const db = (await getDb())!;
    await db.update(contracts).set({ status: "sent" }).where(eq(contracts.id, c.id));
    await expect(caller.contracts.update({ id: c.id, body: "Changed" })).rejects.toThrow(/has been sent/);
  });

  it("keeps a signed contract unless the delete is confirmed", async () => {
    const c = await caller.contracts.create({ title: "Signed hire", body: "Terms", bookingId });
    const db = (await getDb())!;
    await db.update(contracts).set({ status: "signed", signerName: "Riley Example", signedAt: Date.now() }).where(eq(contracts.id, c.id));
    await expect(caller.contracts.delete({ id: c.id })).rejects.toThrow(/signed by Riley Example/);
    expect(await db.select().from(contracts).where(and(eq(contracts.id, c.id), eq(contracts.ownerId, OWNER)))).toHaveLength(1);
    await caller.contracts.delete({ id: c.id, confirmSigned: true });
    expect(await db.select().from(contracts).where(eq(contracts.id, c.id))).toHaveLength(0);
  });

  it("deletes a draft in one step", async () => {
    const c = await caller.contracts.create({ title: "Draft", body: "Terms", bookingId });
    await caller.contracts.delete({ id: c.id });
    const db = (await getDb())!;
    expect(await db.select().from(contracts).where(eq(contracts.id, c.id))).toHaveLength(0);
  });
});
