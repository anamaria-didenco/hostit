import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { planImportRow } from "./csvImport";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { bookings, eventSpaces, leads, tasks, venueSettings } from "../drizzle/schema";
import { DEFAULT_STATUSES } from "@shared/enquiryStatuses";

const KEYS = DEFAULT_STATUSES.map(s => s.key);
const SPACES = [{ name: "Courtyard" }, { name: "Long Room" }];

describe("planImportRow", () => {
  it("puts the space column in the space, matched to the venue's own spelling", () => {
    const p = planImportRow({ status: "contacted", spaceName: " long room " }, SPACES, KEYS);
    expect(p).toMatchObject({ status: "contacted", spaceName: "Long Room", makeEvent: false, note: null });
  });

  it("keeps a space the venue doesn't have on an ordinary enquiry", () => {
    expect(planImportRow({ status: "new", spaceName: "Rooftop" }, SPACES, KEYS).spaceName).toBe("Rooftop");
  });

  it("makes an event from a Confirmed row with a real space and a date", () => {
    const p = planImportRow({ status: "booked", spaceName: "Courtyard", eventDate: "2027-09-04" }, SPACES, KEYS);
    expect(p).toMatchObject({ status: "booked", spaceName: "Courtyard", makeEvent: true, note: null });
    expect(planImportRow({ status: "confirmed", spaceName: "Courtyard", eventDate: "2027-09-04" }, SPACES, KEYS).makeEvent).toBe(true);
  });

  it("never leaves a Confirmed enquiry without an event: it comes in as Negotiating, saying why", () => {
    const noSpace = planImportRow({ status: "booked", eventDate: "2027-09-04" }, SPACES, KEYS);
    expect(noSpace).toMatchObject({ status: "negotiating", makeEvent: false });
    expect(noSpace.note).toBe("Imported as Confirmed, but it has no space. Fix that, then mark it Confirmed to create the event.");
    const unknown = planImportRow({ status: "booked", spaceName: "Rooftop", eventDate: "2027-09-04" }, SPACES, KEYS);
    expect(unknown.note).toContain(`its space "Rooftop" isn't one of your spaces.`);
    const noDate = planImportRow({ status: "booked", spaceName: "Courtyard", eventDate: "not a date" }, SPACES, KEYS);
    expect(noDate).toMatchObject({ status: "negotiating", eventDate: null });
    expect(noDate.note).toContain("it has no event date.");
  });

  it("reads cancelled as Lost, a hold as Negotiating, and an unknown status as New, each with a note", () => {
    expect(planImportRow({ status: "cancelled" }, SPACES, KEYS)).toMatchObject({ status: "lost", note: "Marked as cancelled in the imported file." });
    expect(planImportRow({ status: "tentative" }, SPACES, KEYS).status).toBe("negotiating");
    const odd = planImportRow({ status: "Whatever" }, SPACES, KEYS);
    expect(odd.status).toBe("new");
    expect(odd.note).toContain(`"Whatever"`);
    expect(planImportRow({ status: "site_visit" }, SPACES, [...KEYS, "site_visit"]).status).toBe("site_visit");
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 950000 + Math.floor(Math.random() * 9999);

function ctx(): TrpcContext {
  return {
    user: {
      id: OWNER, openId: `csv-import-${OWNER}`, email: "owner@example.test", name: "Import Test",
      loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as any,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
}

d("leads.bulkCreate (DB)", () => {
  const caller = appRouter.createCaller(ctx());
  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({ id: OWNER as any, ownerId: OWNER, name: "Import Venue", slug: `csv-import-${OWNER}` });
    await db.insert(eventSpaces).values([{ ownerId: OWNER, name: "Courtyard" }, { ownerId: OWNER, name: "Long Room" }]);
  });
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(tasks).where(eq(tasks.ownerId, OWNER));
    await db.delete(bookings).where(eq(bookings.ownerId, OWNER));
    await db.delete(leads).where(eq(leads.ownerId, OWNER));
    await db.delete(eventSpaces).where(eq(eventSpaces.ownerId, OWNER));
    await db.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });

  it("imports the space as the space, makes events for Confirmed rows, and never double-books", async () => {
    const r = await caller.leads.bulkCreate([
      { firstName: "Ava", lastName: "Example", email: "ava@example.test", status: "booked", spaceName: "courtyard", eventDate: "2027-10-09" },
      { firstName: "Ben", email: "ben@example.test", status: "booked", eventDate: "2027-10-16" },
      { firstName: "Cal", email: "cal@example.test", status: "booked", spaceName: "Courtyard", eventDate: "2027-10-09" },
      { firstName: "Dee", email: "dee@example.test", status: "contacted", spaceName: "Long Room", company: "Dee Ltd" },
    ]);
    expect(r).toMatchObject({ imported: 4, events: 1, changed: 2, errors: [] });

    const db = (await getDb())!;
    const rows = await db.select().from(leads).where(eq(leads.ownerId, OWNER));
    const by = (n: string) => rows.find(l => l.firstName === n)!;
    expect(by("Ava")).toMatchObject({ status: "booked", spaceName: "Courtyard", company: null });
    expect(by("Dee")).toMatchObject({ status: "contacted", spaceName: "Long Room", company: "Dee Ltd" });
    expect(by("Ben").status).toBe("negotiating");
    expect(by("Ben").internalNotes).toContain("it has no space");
    expect(by("Cal").status).toBe("negotiating");
    expect(by("Cal").internalNotes).toContain("the date is taken");

    const evs = await db.select().from(bookings).where(inArray(bookings.leadId, rows.map(l => l.id)));
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ leadId: by("Ava").id, status: "confirmed", spaceName: "Courtyard" });
  });
});
