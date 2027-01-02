/**
 * A shift run sheet may only link the venue's own daily checklists. The public
 * shift link returns each linked checklist's token, which opens it for
 * editing, so another venue's list must never be stored or shown there.
 * Skipped without DATABASE_URL; cleans up after itself.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { dailyChecklistItems, dailyChecklists, shiftRunsheets } from "../drizzle/schema";

const HAS_DB = !!process.env.DATABASE_URL;
const A = 970000 + Math.floor(Math.random() * 9999);
const B = A + 10000;

function ctxFor(id: number): TrpcContext {
  return {
    user: {
      id, openId: `shift-links-${id}`, email: `owner${id}@example.test`, name: `Owner ${id}`,
      loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as NonNullable<TrpcContext["user"]>,
    isTeamMember: false,
    isStaff: false,
    actorName: null,
    req: { protocol: "https", headers: {}, ip: `10.9.${A % 250}.1` } as unknown as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  } as TrpcContext;
}

describe.skipIf(!HAS_DB)("shift run sheets link only the venue's own checklists", () => {
  const a = appRouter.createCaller(ctxFor(A));
  const b = appRouter.createCaller(ctxFor(B));
  let mine = 0;
  let theirs = 0;
  let theirToken = "";

  beforeAll(async () => {
    mine = (await a.dailyChecklists.create({ name: "A's opening list" }) as any).id;
    const other = await b.dailyChecklists.create({ name: "B's private list" }) as any;
    theirs = other.id;
    theirToken = other.token;
    await b.dailyChecklists.addItem({ checklistId: theirs, text: "B's secret step" } as any);
  });

  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(shiftRunsheets).where(inArray(shiftRunsheets.ownerId, [A, B]));
    await db.delete(dailyChecklistItems).where(inArray(dailyChecklistItems.ownerId, [A, B]));
    await db.delete(dailyChecklists).where(inArray(dailyChecklists.ownerId, [A, B]));
  });

  it("create keeps A's own list and drops B's", async () => {
    const sr = await a.shiftRunsheets.create({ date: "2027-02-01", linkedChecklistIds: [mine, theirs, mine] });
    expect(sr.linkedChecklistIds).toEqual([mine]);
    const pub = await appRouter.createCaller({ ...ctxFor(A), user: null }).shiftRunsheets.getByToken({ token: sr.token });
    expect(pub?.checklists.map(c => c.id)).toEqual([mine]);
    expect(JSON.stringify(pub)).not.toContain(theirToken);
    expect(JSON.stringify(pub)).not.toContain("B's secret step");
  });

  it("update drops B's list too", async () => {
    const sr = await a.shiftRunsheets.create({ date: "2027-02-02" });
    await a.shiftRunsheets.update({ id: sr.id, linkedChecklistIds: [theirs, mine] });
    const saved = await a.shiftRunsheets.get({ id: sr.id });
    expect(saved?.linkedChecklistIds).toEqual([mine]);
  });

  it("a sheet saved before links were checked still never shows B's list on the public link", async () => {
    const db = (await getDb())!;
    const [sr] = await db.insert(shiftRunsheets).values({
      ownerId: A, date: "2027-02-03", linkedChecklistIds: [theirs, mine], token: `shift-legacy-${A}`,
      createdAt: Date.now(), updatedAt: Date.now(),
    }).returning();
    const pub = await appRouter.createCaller({ ...ctxFor(A), user: null }).shiftRunsheets.getByToken({ token: sr.token });
    expect(pub?.checklists.map(c => c.id)).toEqual([mine]);
    expect(JSON.stringify(pub)).not.toContain(theirToken);
    // B's list is untouched.
    const [still] = await db.select().from(dailyChecklists).where(eq(dailyChecklists.id, theirs));
    expect(still.ownerId).toBe(B);
  });
});
