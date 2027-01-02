import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { FOLLOW_UPS_STOPPED_NOTE, importDateRules, planImportRow } from "./csvImport";
import { planLeadSteps } from "./followUpSchedule";
import { readSequenceSettings } from "@shared/followUpSequences";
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
    expect(noSpace).toMatchObject({ status: "negotiating", makeEvent: false, pauseFollowUps: true });
    expect(noSpace.note).toBe(`Imported as Confirmed, but it has no space. Fix that, then mark it Confirmed to create the event. ${FOLLOW_UPS_STOPPED_NOTE}`);
    const unknown = planImportRow({ status: "booked", spaceName: "Rooftop", eventDate: "2027-09-04" }, SPACES, KEYS);
    expect(unknown.note).toContain(`its space "Rooftop" isn't one of your spaces.`);
    const noDate = planImportRow({ status: "booked", spaceName: "Courtyard" }, SPACES, KEYS);
    expect(noDate).toMatchObject({ status: "negotiating", eventDate: null });
    expect(noDate.note).toContain("it has no event date.");
    const badDate = planImportRow({ status: "booked", spaceName: "Courtyard", eventDate: "not a date" }, SPACES, KEYS);
    expect(badDate).toMatchObject({ status: "negotiating", eventDate: null, makeEvent: false });
    expect(badDate.note).toContain(`Imported as Confirmed, but its date "not a date" couldn't be read. Fix that`);
    const both = planImportRow({ status: "booked", eventDate: "31/02/2027" }, SPACES, KEYS);
    expect(both.note).toContain(`but it has no space, and its date "31/02/2027" couldn't be read.`);
  });

  it("reads dates day first, as in New Zealand, so a Confirmed row books the right day", () => {
    const rules = importDateRules([{ eventDate: "03/04/2027" }, { eventDate: "25/12/2027" }], "Pacific/Auckland");
    const april = planImportRow({ status: "booked", spaceName: "Courtyard", eventDate: "03/04/2027" }, SPACES, KEYS, rules);
    expect(april).toMatchObject({ status: "booked", makeEvent: true, note: null });
    expect(april.eventDate?.toISOString()).toBe("2027-04-03T00:00:00.000Z");
    const xmas = planImportRow({ status: "new", eventDate: "25/12/2027" }, SPACES, KEYS, rules);
    expect(xmas.eventDate?.toISOString()).toBe("2027-12-25T00:00:00.000Z");
    expect(xmas.note).toBeNull();
    // Without the file's rules (the default): day first too.
    expect(planImportRow({ status: "new", eventDate: "03/04/2027" }, SPACES, KEYS).eventDate?.toISOString()).toBe("2027-04-03T00:00:00.000Z");
  });

  it("keeps an unreadable date out and says so, quoting the file", () => {
    const p = planImportRow({ status: "new", eventDate: "25/13/27" }, SPACES, KEYS);
    expect(p).toMatchObject({ status: "new", eventDate: null, pauseFollowUps: false });
    expect(p.note).toBe(`The date "25/13/27" couldn't be read, so it came in with no date.`);
  });

  it("stops follow-up emails on an open row whose date couldn't be read: it may be a past event", () => {
    for (const status of ["contacted", "proposal_sent", "negotiating"]) {
      const p = planImportRow({ status, eventDate: "25/13/27" }, SPACES, KEYS);
      expect(p, status).toMatchObject({ status, eventDate: null, pauseFollowUps: true });
      expect(p.note).toBe(`The date "25/13/27" couldn't be read, so it came in with no date. ${FOLLOW_UPS_STOPPED_NOTE}`);
    }
    // A readable date, or none at all, keeps them; a hold says it only once.
    expect(planImportRow({ status: "contacted", eventDate: "3-Apr-2027" }, SPACES, KEYS).pauseFollowUps).toBe(false);
    expect(planImportRow({ status: "contacted" }, SPACES, KEYS).pauseFollowUps).toBe(false);
    const held = planImportRow({ status: "tentative", eventDate: "TBC" }, SPACES, KEYS);
    expect(held.pauseFollowUps).toBe(true);
    expect(held.note!.split(FOLLOW_UPS_STOPPED_NOTE)).toHaveLength(2);
  });

  it("never makes an event from a date that could be two days", () => {
    // This file writes dates both ways round, so 03/04/2027 could be April or March.
    const rules = importDateRules(
      ["25/12/2027", "26/12/2027", "12/25/2027", "12/26/2027", "03/04/2027"].map(eventDate => ({ eventDate })),
      "Pacific/Auckland",
    );
    const p = planImportRow({ status: "booked", spaceName: "Courtyard", eventDate: "03/04/2027" }, SPACES, KEYS, rules);
    expect(p).toMatchObject({ status: "negotiating", makeEvent: false, eventDate: null });
    expect(p.note).toContain(`its date "03/04/2027" could be 3 April 2027 or 4 March 2027.`);
    const plain = planImportRow({ status: "new", eventDate: "03/04/2027" }, SPACES, KEYS, rules);
    expect(plain).toMatchObject({ eventDate: null, note: `The date "03/04/2027" could be 3 April 2027 or 4 March 2027, so it came in with no date.` });
  });

  it("flags just the odd row out when a few rows go the other way round", () => {
    // One typo in a day-first file: the Confirmed 3/4/2027 row still books 3 April.
    const rules = importDateRules(["3/4/2027", "5/6/2027", "4/13/2027"].map(eventDate => ({ eventDate })), "Pacific/Auckland");
    const april = planImportRow({ status: "booked", spaceName: "Courtyard", eventDate: "3/4/2027" }, SPACES, KEYS, rules);
    expect(april).toMatchObject({ status: "booked", makeEvent: true, note: null });
    expect(april.eventDate?.toISOString()).toBe("2027-04-03T00:00:00.000Z");
    const odd = planImportRow({ status: "booked", spaceName: "Courtyard", eventDate: "4/13/2027" }, SPACES, KEYS, rules);
    expect(odd).toMatchObject({ status: "negotiating", makeEvent: false, eventDate: null, pauseFollowUps: true });
    expect(odd.note).toContain(`Imported as Confirmed, but its date "4/13/2027" couldn't be read (it only works with the month first, but this file's dates are read day first). Fix that`);
    const plain = planImportRow({ status: "new", eventDate: "4/13/2027" }, SPACES, KEYS, rules);
    expect(plain.note).toBe(`The date "4/13/2027" couldn't be read (it only works with the month first, but this file's dates are read day first), so it came in with no date.`);
  });

  it("stops follow-up emails on a row that came in as Negotiating instead of Confirmed", () => {
    const settings = readSequenceSettings({ quiet_lead: { enabled: true, enabledAt: "2026-01-01T00:00:00Z", delay: 14 } });
    const created = new Date("2027-01-01T00:00:00Z");
    const later = new Date("2027-01-20T00:00:00Z");
    const steps = (plan: ReturnType<typeof planImportRow>) => planLeadSteps({
      id: 1, status: plan.status, email: "past-client@example.test", source: "csv_import", internalNotes: plan.note,
      createdAt: created, firstResponseAt: null, lastInboundAt: null, lastStaffEmailAt: null, lastActivityAt: null,
      followUpsPaused: plan.pauseFollowUps,
    }, [], [], settings, later);
    const downgraded = planImportRow({ status: "booked", eventDate: "2026-03-01" }, SPACES, KEYS);
    expect(downgraded).toMatchObject({ status: "negotiating", pauseFollowUps: true });
    expect(downgraded.note).toContain(FOLLOW_UPS_STOPPED_NOTE);
    expect(steps(downgraded)).toEqual([]);
    const held = planImportRow({ status: "tentative" }, SPACES, KEYS);
    expect(held).toMatchObject({ status: "negotiating", pauseFollowUps: true });
    expect(steps(held)).toEqual([]);
    // An ordinary row the file gave as Negotiating keeps its follow-ups.
    const ordinary = planImportRow({ status: "negotiating" }, SPACES, KEYS);
    expect(ordinary.pauseFollowUps).toBe(false);
    expect(steps(ordinary).map(s => s.key)).toEqual(["quiet_lead"]);
    // ...but not once its event date has passed, as when moving history across.
    const past = planImportRow({ status: "proposal_sent", eventDate: "15/03/2025" }, SPACES, KEYS);
    expect(past.pauseFollowUps).toBe(false);
    const stepsFor = (eventDate: Date | null) => planLeadSteps({
      id: 1, status: past.status, email: "past-client@example.test", source: "csv_import", internalNotes: past.note,
      createdAt: created, firstResponseAt: null, lastInboundAt: null, lastStaffEmailAt: null, lastActivityAt: null,
      followUpsPaused: past.pauseFollowUps, eventDate,
    }, [], [], settings, later);
    expect(stepsFor(past.eventDate)).toEqual([]);
    expect(stepsFor(new Date("2027-06-01T00:00:00Z")).map(s => s.key)).toEqual(["quiet_lead"]);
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
      // New Zealand order: 6 November, not 11 June.
      { firstName: "Eve", email: "eve@example.test", status: "booked", spaceName: "Long Room", eventDate: "06/11/2027" },
      { firstName: "Fay", email: "fay@example.test", status: "new", eventDate: "31/11/2027" },
    ]);
    expect(r).toMatchObject({ imported: 6, events: 2, changed: 3, errors: [] });

    const db = (await getDb())!;
    const rows = await db.select().from(leads).where(eq(leads.ownerId, OWNER));
    const by = (n: string) => rows.find(l => l.firstName === n)!;
    expect(by("Ava")).toMatchObject({ status: "booked", spaceName: "Courtyard", company: null, followUpsPaused: false });
    expect(by("Dee")).toMatchObject({ status: "contacted", spaceName: "Long Room", company: "Dee Ltd", followUpsPaused: false });
    // Came in as Negotiating instead of Confirmed: no "still thinking about it?" email.
    expect(by("Ben")).toMatchObject({ status: "negotiating", followUpsPaused: true });
    expect(by("Ben").internalNotes).toContain("it has no space");
    expect(by("Ben").internalNotes).toContain(FOLLOW_UPS_STOPPED_NOTE);
    expect(by("Cal")).toMatchObject({ status: "negotiating", followUpsPaused: true });
    expect(by("Cal").internalNotes).toContain("the date is taken");
    expect(by("Eve").eventDate?.toISOString()).toBe("2027-11-06T00:00:00.000Z");
    // Used to fail the whole row; now it comes in, with no date and a note.
    expect(by("Fay")).toMatchObject({ status: "new", eventDate: null, followUpsPaused: false });
    expect(by("Fay").internalNotes).toBe(`The date "31/11/2027" couldn't be read, so it came in with no date.`);

    const evs = await db.select().from(bookings).where(inArray(bookings.leadId, rows.map(l => l.id)));
    expect(evs).toHaveLength(2);
    expect(evs.find(e => e.leadId === by("Ava").id)).toMatchObject({ status: "confirmed", spaceName: "Courtyard" });
    const eve = evs.find(e => e.leadId === by("Eve").id)!;
    expect(eve).toMatchObject({ status: "confirmed", spaceName: "Long Room" });
    expect(new Date(eve.eventDate as any).toISOString()).toBe("2027-11-06T00:00:00.000Z");
  });

  it("reads a day-first file day first even with one odd row, and flags only that row", async () => {
    const r = await caller.leads.bulkCreate([
      { firstName: "Kim", email: "kim@example.test", status: "new", eventDate: "25/12/2027" },
      { firstName: "Lou", email: "lou@example.test", status: "booked", spaceName: "Courtyard", eventDate: "3/4/2027" },
      { firstName: "Max", email: "max@example.test", status: "new", eventDate: "9/10/2027" },
      { firstName: "Nia", email: "nia@example.test", status: "new", eventDate: "4/13/2027" },
    ]);
    expect(r).toMatchObject({ imported: 4, events: 1, changed: 1, errors: [] });
    const db = (await getDb())!;
    const rows = await db.select().from(leads).where(eq(leads.ownerId, OWNER));
    const by = (n: string) => rows.find(l => l.firstName === n)!;
    expect(by("Lou")).toMatchObject({ status: "booked" });
    expect(by("Lou").eventDate?.toISOString()).toBe("2027-04-03T00:00:00.000Z");
    expect(by("Max").eventDate?.toISOString()).toBe("2027-10-09T00:00:00.000Z");
    expect(by("Kim").eventDate?.toISOString()).toBe("2027-12-25T00:00:00.000Z");
    expect(by("Nia")).toMatchObject({ eventDate: null });
    expect(by("Nia").internalNotes).toContain(`The date "4/13/2027" couldn't be read (it only works with the month first`);
  });

  it("sends no automatic follow-up to an imported row whose event date has passed", async () => {
    const db = (await getDb())!;
    const importedAt = new Date();
    // The quiet-lead check-in was switched on yesterday; imported rows are newer than that.
    await db.update(venueSettings).set({
      followUpSequences: { quiet_lead: { enabled: true, enabledAt: new Date(importedAt.getTime() - 86_400_000).toISOString(), delay: 14 } } as any,
    }).where(eq(venueSettings.ownerId, OWNER));
    const r = await caller.leads.bulkCreate([
      { firstName: "Gus", email: "gus@example.test", status: "proposal_sent", eventDate: "15/03/2025" },
      { firstName: "Hana", email: "hana@example.test", status: "negotiating", eventDate: "20/06/2024" },
      { firstName: "Ivo", email: "ivo@example.test", status: "negotiating", eventDate: "15-Aug-2099" },
      { firstName: "Jo", email: "jo@example.test", status: "contacted", eventDate: "sometime in spring" },
    ]);
    expect(r).toMatchObject({ imported: 4, events: 0, errors: [] });
    const rows = await db.select().from(leads).where(eq(leads.ownerId, OWNER));
    const by = (n: string) => rows.find(l => l.firstName === n)!;
    const { leadFollowUpOutlook } = await import("./followUpSequences");
    const inFifteenDays = new Date(importedAt.getTime() + 15 * 86_400_000);
    const outlook = (n: string) => leadFollowUpOutlook(OWNER, by(n).id, inFifteenDays);

    // Past events: nothing planned, and the drawer says why.
    for (const n of ["Gus", "Hana"]) {
      expect(by(n).followUpsPaused, n).toBe(false);
      expect(await outlook(n), n).toMatchObject({ anyEnabled: true, paused: false, datePassed: true, next: null });
    }
    // A future event still gets its check-in.
    expect(by("Ivo").eventDate?.toISOString()).toBe("2099-08-15T00:00:00.000Z");
    expect((await outlook("Ivo"))?.next).toMatchObject({ key: "quiet_lead" });
    // A date that couldn't be read may be a past event too: stopped, and the note says so.
    expect(by("Jo")).toMatchObject({ followUpsPaused: true, eventDate: null });
    expect(by("Jo").internalNotes).toContain(FOLLOW_UPS_STOPPED_NOTE);
    expect(await outlook("Jo")).toMatchObject({ paused: true, next: null });
  });
});
