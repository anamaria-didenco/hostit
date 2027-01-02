import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { emailAccountReady, fillQuickReply, leftOutText, ownTemplates, quickReplyChoices, sendFailedText, unfilledPlaceholder, unfilledPlaceholderProblem, FIRST_REPLY } from "../client/src/lib/quickReply";
import { EMAIL_NOT_SET_UP } from "../shared/emailDelivery";
import { STARTER_TEMPLATES } from "../shared/starterTemplates";
import { quickReplyDate } from "./quickReply";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { bookings, leads, proposals, venueSettings } from "../drizzle/schema";

const starter = (name: string) => STARTER_TEMPLATES.find(t => t.name === name)!;
const lead = { firstName: "Mia", lastName: "Example", eventDate: "2027-03-13T07:00:00.000Z" };
const venue = { name: "Harbour Rooms" };

describe("quick reply: when Send fails", () => {
  it("says why, and that the reply is still there to try again", () => {
    expect(sendFailedText({ message: "Connection timed out", data: { code: "INTERNAL_SERVER_ERROR" } }))
      .toBe("Your reply wasn't sent: Connection timed out. It's still here, so you can try again.");
    expect(sendFailedText({ message: "There is no email address on this enquiry. Add one from the enquiry first." }))
      .toBe("Your reply wasn't sent: There is no email address on this enquiry. Add one from the enquiry first. It's still here, so you can try again.");
    expect(sendFailedText(null)).toBe("Your reply wasn't sent. It's still here, so you can try again.");
  });

  it("says plainly that email isn't set up", () => {
    expect(sendFailedText({ message: EMAIL_NOT_SET_UP, data: { code: "PRECONDITION_FAILED" } })).toBe(EMAIL_NOT_SET_UP);
  });

  it("offers Send only once the email account is set up", () => {
    expect(emailAccountReady({ smtpHost: "smtp.example.test", smtpUser: "events@example.test", smtpPasswordSet: true })).toBe(true);
    expect(emailAccountReady({ smtpHost: "smtp.example.test", smtpUser: "events@example.test", smtpPasswordSet: false })).toBe(false);
    expect(emailAccountReady({ smtpHost: null, smtpUser: null, smtpPasswordSet: false })).toBe(false);
    expect(emailAccountReady(null)).toBe(false);
  });
});

describe("quick reply: filling a template", () => {
  it("fills a real link when the enquiry has one", () => {
    const r = fillQuickReply(starter("Proposal follow-up"), lead, venue, { proposalLink: "https://app.example.test/proposal/abc", timeZone: "Pacific/Auckland" });
    expect(r.body).toContain("https://app.example.test/proposal/abc");
    expect(r.body).toContain("Here's the link again in case it's handy:");
    expect(r.leftOut).toEqual([]);
  });

  it("never sends placeholder text: a missing link leaves its line (and its lead-in) out", () => {
    const r = fillQuickReply(starter("Proposal follow-up"), lead, venue, { proposalLink: null });
    expect(r.body).not.toMatch(/\[|\{\{|your proposal link/);
    expect(r.body).not.toContain("Here's the link again");
    expect(r.body).toContain("Just checking in to see whether you've had a chance to look over your proposal.");
    expect(r.body).not.toMatch(/\n{3,}/);
    expect(r.leftOut).toEqual(["proposal link"]);
    expect(leftOutText(r.leftOut)).toBe("This enquiry has no proposal link yet, so that line was left out.");
  });

  it("drops a whole lead-in line that only introduces the missing link", () => {
    const r = fillQuickReply(starter("Sending your proposal"), lead, venue, {});
    expect(r.body).not.toContain("Here's your proposal for");
    expect(r.body).not.toContain("{{");
    expect(r.body).toContain("It brings together everything");
  });

  it("leaves out unknown placeholders such as {{alternativeDates}}", () => {
    const r = fillQuickReply(starter("Sorry, we're booked"), lead, venue, {});
    expect(r.body).not.toContain("{{");
    expect(r.body).not.toContain("These dates are free at the moment");
    expect(r.body).toContain("If your date has any flexibility, we'd love to host you another day.");
    expect(r.leftOut).toEqual(["alternative dates"]);
  });

  it("uses friendly fallbacks for a missing name or date and fills the subject", () => {
    const r = fillQuickReply(FIRST_REPLY, { firstName: "" }, { name: "" }, {});
    expect(r.body.startsWith("Hi there,")).toBe(true);
    expect(r.body).toContain("in mind for your date");
    expect(r.subject).toBe("Your enquiry with the venue");
  });

  it("fills the venue's own template the same way", () => {
    const [own] = ownTemplates([{ id: 7, name: "Our hello", subject: "Hello from {{venueName}}", body: "Hi {{firstName}},\nYour portal:\n{{portalLink}}\nSee you soon." }]);
    expect(own.own).toBe(true);
    const r = fillQuickReply(own, lead, venue, { portalLink: null });
    expect(r.body).toBe("Hi Mia,\nSee you soon.");
    expect(r.subject).toBe("Hello from Harbour Rooms");
  });

  it("spots text that must not be sent as is", () => {
    expect(unfilledPlaceholder("Here: [your proposal link]")).toBe("[your proposal link]");
    expect(unfilledPlaceholder("Hi {{firstName}}")).toBe("{{firstName}}");
    // Any [ … ] made of words is a cue for the sender, not just a fixed list.
    for (const cue of ["[Insert your name]", "[Name]", "[date]", "[ add menu link ]", "[Venue manager, phone]", "[ingoa o te wāhi]", "[Day 2: times TBC]"]) {
      expect(unfilledPlaceholder(`Kind regards,\n${cue}`), cue).toBe(cue);
    }
    expect(unfilledPlaceholder("All good [see below]")).toBe("[see below]");
    // Not cues: a footnote, a link written [text](address), an address or email.
    for (const ok of ["See note [1].", "Our [menu](https://example.test/menu) is attached.", "[https://example.test/p]", "[events@example.test]", "[www.example.test]", "Plain text.", "[]"]) {
      expect(unfilledPlaceholder(ok), ok).toBeNull();
    }
    expect(unfilledPlaceholderProblem("[Name]")).toBe("Replace [Name] with the real details, or take it out, before sending.");
  });
});

describe("quick reply: which templates are offered", () => {
  it("only offers 'date available' once the date check found nothing", () => {
    expect(quickReplyChoices("reply", "free")[0].name).toBe("First reply: date available");
    for (const state of ["taken", "unsure", "none"] as const) {
      const names = quickReplyChoices("reply", state).map(t => t.name);
      expect(names[0]).toBe("First reply");
      expect(names).not.toContain("First reply: date available");
    }
    expect(quickReplyChoices("reply", "taken").map(t => t.name)).toContain("Sorry, we're booked");
    expect(FIRST_REPLY.body).not.toMatch(/available/i);
  });

  it("offers the proposal follow-up only when there is a proposal", () => {
    expect(quickReplyChoices("followup", "free", { proposalLink: true })[0].name).toBe("Proposal follow-up");
    expect(quickReplyChoices("followup", "free", { proposalLink: false }).map(t => t.name)).toEqual(["Checking in"]);
  });

  it("reads the clash check", () => {
    expect(quickReplyDate(false, [])).toEqual({ state: "none", summary: null });
    expect(quickReplyDate(true, [])).toEqual({ state: "free", summary: null });
    expect(quickReplyDate(true, [{ certainty: "possible", summary: "Sat: x." }, { certainty: "clash", summary: "Sat: Bar is booked." }]))
      .toEqual({ state: "taken", summary: "Sat: Bar is booked." });
    expect(quickReplyDate(true, [{ certainty: "possible", summary: "Sat: y." }])).toEqual({ state: "unsure", summary: "Sat: y." });
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 930000 + Math.floor(Math.random() * 9999);

function ctx(): TrpcContext {
  return {
    user: {
      id: OWNER, openId: `quick-reply-${OWNER}`, email: "owner@example.test", name: "Quick Reply Test",
      loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as any,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
}

d("quick reply context (DB)", () => {
  const caller = appRouter.createCaller(ctx());
  async function newLead(over: Partial<typeof leads.$inferInsert> = {}) {
    const db = (await getDb())!;
    const [row] = await db.insert(leads).values({
      ownerId: OWNER, firstName: "Quinn", lastName: "Example", email: "quinn@example.test",
      eventDate: new Date("2027-05-08T06:00:00Z"), spaceName: "Courtyard", status: "new", source: "manual", ...over,
    }).returning();
    return row;
  }

  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({ id: OWNER as any, ownerId: OWNER, name: "Quick Reply Venue", slug: `quick-reply-${OWNER}` });
  });
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(proposals).where(eq(proposals.ownerId, OWNER));
    await db.delete(bookings).where(eq(bookings.ownerId, OWNER));
    await db.delete(leads).where(eq(leads.ownerId, OWNER));
    await db.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });

  it("says a date is free only when nothing is booked or held then", async () => {
    const l = await newLead();
    const r = await caller.leads.getQuickReplyContext({ leadId: l.id });
    expect(r.date.state).toBe("free");
    expect(r.links.proposalLink).toBeNull();
  });

  it("says the date is taken when an event already has that space", async () => {
    const db = (await getDb())!;
    await db.insert(bookings).values({
      ownerId: OWNER, firstName: "Booked", lastName: "Already", email: "booked@example.test", eventType: "Wedding", status: "confirmed",
      eventDate: new Date("2027-06-12T06:00:00Z"), spaceName: "Courtyard",
    } as any);
    const l = await newLead({ eventDate: new Date("2027-06-12T02:00:00Z") });
    const r = await caller.leads.getQuickReplyContext({ leadId: l.id });
    expect(r.date.state).toBe("taken");
    expect(r.date.summary).toContain("Booked Already");
  });

  it("is never taken by the enquiry's own event", async () => {
    const db = (await getDb())!;
    const l = await newLead({ eventDate: new Date("2027-07-10T06:00:00Z"), status: "booked" });
    await db.insert(bookings).values({
      ownerId: OWNER, leadId: l.id, firstName: "Quinn", lastName: "Example", email: "quinn@example.test", status: "confirmed",
      eventDate: new Date("2027-07-10T06:00:00Z"), spaceName: "Courtyard",
    } as any);
    const r = await caller.leads.getQuickReplyContext({ leadId: l.id });
    expect(r.date.state).toBe("free");
  });

  it("has no date to check without one, and fills the proposal link when there is one", async () => {
    const db = (await getDb())!;
    const l = await newLead({ eventDate: null });
    await db.insert(proposals).values({ ownerId: OWNER, leadId: l.id, title: "Proposal", publicToken: `qr-${OWNER}`, status: "sent" } as any);
    const r = await caller.leads.getQuickReplyContext({ leadId: l.id });
    expect(r.date).toEqual({ state: "none", summary: null });
    expect(r.links.proposalLink).toContain(`/proposal/qr-${OWNER}`);
  });

  it("never offers or fills in a draft proposal: only one that has been sent", async () => {
    const db = (await getDb())!;
    const l = await newLead({ eventDate: null, status: "contacted" });
    await db.insert(proposals).values({ ownerId: OWNER, leadId: l.id, title: "Still a draft", publicToken: `qr-draft-${OWNER}`, status: "draft", depositNzd: "500" } as any);
    const r = await caller.leads.getQuickReplyContext({ leadId: l.id });
    expect(r.links.proposalLink).toBeNull();
    expect(r.links.depositAmount).toBeNull();
    expect(r.proposalSent).toBe(false);
    // So the follow-up group offers "Checking in" only, and a template that
    // uses the link leaves that line out instead of sending the draft.
    const choices = quickReplyChoices("followup", r.date.state, { proposalLink: r.proposalSent && !!r.links.proposalLink });
    expect(choices.map(t => t.name)).toEqual(["Checking in"]);
    const filled = fillQuickReply(starter("Proposal follow-up"), { firstName: "Quinn" } as any, { name: "Quick Reply Venue" }, r.links as any);
    expect(filled.body).not.toContain(`qr-draft-${OWNER}`);
    expect(filled.body).not.toContain("/proposal/");
    expect(filled.leftOut).toEqual(["proposal link"]);

    // Once it's sent, it's offered and filled.
    await db.update(proposals).set({ status: "sent" } as any).where(eq(proposals.publicToken, `qr-draft-${OWNER}`));
    const after = await caller.leads.getQuickReplyContext({ leadId: l.id });
    expect(after.proposalSent).toBe(true);
    expect(after.links.proposalLink).toContain(`/proposal/qr-draft-${OWNER}`);
    expect(quickReplyChoices("followup", after.date.state, { proposalLink: after.proposalSent })[0].name).toBe("Proposal follow-up");
  });

  it("doesn't follow up on a declined proposal while the next one is still a draft", async () => {
    const db = (await getDb())!;
    const l = await newLead({ eventDate: null, status: "negotiating" });
    await db.insert(proposals).values([
      { ownerId: OWNER, leadId: l.id, title: "v1", publicToken: `qr-declined-${OWNER}`, status: "declined", depositNzd: "900", createdAt: new Date("2026-11-01T00:00:00Z") },
      { ownerId: OWNER, leadId: l.id, title: "v2", publicToken: `qr-v2-draft-${OWNER}`, status: "draft", depositNzd: "1200", createdAt: new Date("2026-12-01T00:00:00Z") },
    ] as any);
    const r = await caller.leads.getQuickReplyContext({ leadId: l.id });
    expect(r.proposalSent).toBe(false);
    expect(r.links.proposalLink).toBeNull();
    expect(r.links.depositAmount).toBeNull();
    expect(quickReplyChoices("followup", r.date.state, { proposalLink: r.proposalSent && !!r.links.proposalLink }).map(t => t.name)).toEqual(["Checking in"]);
    const filled = fillQuickReply(starter("Proposal follow-up"), { firstName: "Quinn" } as any, { name: "Quick Reply Venue" }, r.links as any);
    expect(filled.body).not.toContain("/proposal/");
    expect(filled.body).not.toContain("$900");

    // Once v2 goes out, it's the one followed up on, with its own deposit.
    await db.update(proposals).set({ status: "viewed" } as any).where(eq(proposals.publicToken, `qr-v2-draft-${OWNER}`));
    const sent = await caller.leads.getQuickReplyContext({ leadId: l.id });
    expect(sent.proposalSent).toBe(true);
    expect(sent.links.proposalLink).toContain(`/proposal/qr-v2-draft-${OWNER}`);
    expect(sent.links.depositAmount).toBe("$1,200.00");

    // Past its expiry it isn't open any more: no follow-up, no link, no deposit.
    await db.update(proposals).set({ expiresAt: new Date(Date.now() - 86_400_000) } as any).where(eq(proposals.publicToken, `qr-v2-draft-${OWNER}`));
    const expired = await caller.leads.getQuickReplyContext({ leadId: l.id });
    expect(expired).toMatchObject({ proposalSent: false, links: { proposalLink: null, depositAmount: null } });
  });

  it("email.send refuses a quick reply with a [ … ] cue left in, but not an ordinary email", async () => {
    const l = await newLead({ status: "contacted" });
    const send = (body: string, quickReply?: boolean) =>
      caller.email.send({ to: "quinn@example.test", subject: "Your enquiry", body, leadId: l.id, ...(quickReply ? { quickReply } : {}) });
    await expect(send("Hi Quinn,\nKind regards,\n[Insert your name]", true)).rejects.toMatchObject({
      code: "BAD_REQUEST", message: "Replace [Insert your name] with the real details, or take it out, before sending.",
    });
    await expect(send("Hi {{firstName}}", true)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // The subject is checked too.
    await expect(caller.email.send({ to: "quinn@example.test", subject: "About [event name]", body: "Hi Quinn", quickReply: true }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Without the flag (the full composer), brackets are the owner's call: this
    // one only stops because the test venue has no email account set up.
    await expect(send("Hi Quinn,\nKind regards,\n[Insert your name]")).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    // A clean quick reply gets as far as the email account too.
    await expect(send("Hi Quinn,\nThanks for getting in touch.", true)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    // And the quick reply says why, keeping the text.
    expect(sendFailedText({ message: "Replace [Insert your name] with the real details, or take it out, before sending.", data: { code: "BAD_REQUEST" } }))
      .toBe("Your reply wasn't sent: Replace [Insert your name] with the real details, or take it out, before sending. It's still here, so you can try again.");
  });

  it("refuses another venue's enquiry", async () => {
    const db = (await getDb())!;
    const [other] = await db.insert(leads).values({ ownerId: OWNER + 1, firstName: "Other", email: "other@example.test", status: "new", source: "manual" }).returning();
    await expect(caller.leads.getQuickReplyContext({ leadId: other.id })).rejects.toThrow(/not found/i);
    await db.delete(leads).where(eq(leads.id, other.id));
  });
});
