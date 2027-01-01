import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { weddingAnswerCount, weddingAnswerSections } from "../shared/weddingAnswers";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { leads, runsheets, venueNotifications, venueSettings, weddingChecklists } from "../drizzle/schema";

describe("the couple's wedding checklist answers, as the venue reads them", () => {
  it("lists only what they filled in, grouped and worded as on their form", () => {
    const sections = weddingAnswerSections({
      ceremonyNotes: "  Short reading by Nana  ",
      firstDanceSong: "At Last",
      doNotPlay: "",
      dietaries: [{ name: "Vegetarian", count: 3 }, { name: "Coeliac", count: 1, notes: "Seat 4" }, { name: " ", count: 2 }],
      dayOfContactName: "Sam Example",
      dayOfContactPhone: "021 000 000",
    });
    expect(sections.map(s => s.heading)).toEqual(["Ceremony", "Music", "Dietary requirements", "On the day"]);
    expect(sections[0].rows).toEqual([{ label: "Anything special about the ceremony", value: "Short reading by Nana" }]);
    expect(sections[1].rows).toEqual([{ label: "First dance song", value: "At Last" }]);
    expect(sections[2].rows).toEqual([{ label: "Vegetarian", value: "3 guests" }, { label: "Coeliac", value: "1 guest · Seat 4" }]);
    expect(sections[3].rows).toEqual([{ label: "Day-of contact", value: "Sam Example, 021 000 000" }]);
    expect(weddingAnswerCount({ firstDanceSong: "At Last", familyNotes: "x" })).toBe(2);
    expect(weddingAnswerSections(null)).toEqual([]);
  });

  it("the run sheet shows them read-only, not by opening the couple's own page", () => {
    const rs = readFileSync(new URL("../client/src/pages/RunsheetBuilder.tsx", import.meta.url), "utf8");
    expect(rs).toContain("<WeddingAnswersView");
    expect(rs).not.toMatch(/href=\{`\/wedding-checklist\//);
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 990300 + Math.floor(Math.random() * 600);
const publicCtx = (): TrpcContext => ({
  user: null, isTeamMember: false,
  req: { protocol: "https", headers: {}, socket: { remoteAddress: "203.0.113.9" } } as any,
  res: { clearCookie: () => {} } as TrpcContext["res"],
});

d("a couple sending their checklist alerts the venue (DB)", () => {
  let token = "";
  let runsheetId = 0;
  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({ id: OWNER as any, ownerId: OWNER, name: "Wedding Venue", slug: `wedding-${OWNER}` });
    const [lead] = await db.insert(leads).values({ ownerId: OWNER, firstName: "Alex", lastName: "Example", email: "alex@example.test", status: "booked", source: "manual" }).returning();
    const [rs] = await db.insert(runsheets).values({ ownerId: OWNER, leadId: lead.id, title: "Alex & Jo wedding", eventType: "Wedding" } as any).returning();
    runsheetId = rs.id;
    token = `wedding-test-${OWNER}`;
    await db.insert(weddingChecklists).values({ runsheetId: rs.id, ownerId: OWNER, shareToken: token, answers: {} });
  });
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(venueNotifications).where(eq(venueNotifications.ownerId, OWNER));
    await db.delete(weddingChecklists).where(eq(weddingChecklists.ownerId, OWNER));
    await db.delete(runsheets).where(eq(runsheets.ownerId, OWNER));
    await db.delete(leads).where(eq(leads.ownerId, OWNER));
    await db.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });

  it("raises one alert that links to the run sheet, even if they send it twice that day", async () => {
    const caller = appRouter.createCaller(publicCtx());
    await caller.weddingChecklist.saveByToken({ token, answers: { firstDanceSong: "At Last", dayOfContactName: "Sam" } });
    await caller.weddingChecklist.submitByToken({ token });
    await caller.weddingChecklist.submitByToken({ token });
    const db = (await getDb())!;
    const rows = await db.select().from(venueNotifications).where(eq(venueNotifications.ownerId, OWNER));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "wedding_checklist", title: "Alex Example sent their wedding checklist", link: `/runsheet?id=${runsheetId}` });
    expect(rows[0].body).toContain("2 answers");
  });
});
