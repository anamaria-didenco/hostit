/**
 * "I marked it as replied and it still says I haven't replied, and it's a
 * task": every way the venue replies (an email from VenueFlow, Mark as
 * replied, moving it off New) now ends in the same state — the reply stamps,
 * no "waiting for a reply" alert, the "Reply to enquiry" rule task ticked
 * off, one follow-up task at most — and the client's email counts as waiting
 * only until the venue answers it by any route.
 *
 * DB-backed (skipped without DATABASE_URL). nodemailer is stubbed; nothing is
 * sent. The clock is frozen at Tue 1 Dec 2026, 09:15 in Auckland. All names
 * and addresses are invented.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";

const { sent } = vi.hoisted(() => ({ sent: [] as any[] }));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      sendMail: async (msg: any) => { sent.push(msg); return { messageId: `test-${sent.length}` }; },
    }),
  },
}));

import { appRouter } from "./routers";
import { getDb } from "./db";
import { backfillRepliedRuleTasks, fireTaskRules } from "./automatedTasks";
import * as followUpTaskModule from "./followUpTask";
import { syncFollowUpTask } from "./followUpTask";
import { confirmWalkthrough } from "./enquiryForm";
import { advanceAfterReply } from "./venueReply";
import { runReplyOverdueCheck } from "./speedToLead";
import { handleInboundEmail } from "./inbox";
import { sinceLastSeen } from "./sinceLastSeen";
import { buildReport } from "./enquiryReport";
import {
  automatedTaskRuns, leadActivity, leadMessages, leads, tasks, venueNotifications, venueSettings, bookings, users, proposals,
} from "../drizzle/schema";
import { dueAfterTrigger } from "../shared/automatedTasks";
import type { TrpcContext } from "./_core/context";

const hasDb = !!process.env.DATABASE_URL;
const OWNER = 961_000 + Math.floor(Math.random() * 9_000);
const OTHER = OWNER + 20_000; // another venue
const BACKFILL_OWNER = OWNER + 40_000;
const DEPLOY_OWNER = OWNER + 60_000; // the one-off cleanup on a venue as main left it
const OWNERS = [OWNER, OTHER, BACKFILL_OWNER, DEPLOY_OWNER];
const TZ = "Pacific/Auckland";

// Tue 1 Dec 2026, 09:15 NZDT.
const NOW = Date.UTC(2026, 10, 30, 20, 15);
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
// Noon Fri 4 Dec NZ: three days on from the frozen clock.
const FOLLOW_UP = dueAfterTrigger(NOW, 3, TZ);
// Mon 30 Nov 2026 in Auckland.
const MON_1000 = Date.UTC(2026, 10, 29, 21, 0);
const MON_1015 = Date.UTC(2026, 10, 29, 21, 15);
const MON_1940 = Date.UTC(2026, 10, 30, 6, 40);

function caller(ownerId = OWNER) {
  const ctx: TrpcContext = {
    user: {
      id: ownerId, openId: `venue-reply-${ownerId}`, email: "owner@example.test", name: "Owner Testwell",
      loginMethod: "password", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as any,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
  return appRouter.createCaller(ctx);
}

const db = async () => (await getDb())!;

async function leadRow(id: number) {
  const [row] = await (await db()).select().from(leads).where(eq(leads.id, id));
  return row;
}
// This file's venues only: the shared test DB can hold other tests' tasks
// whose linked enquiry is long gone, and whose id a new enquiry can reuse.
async function leadTasks(id: number) {
  return (await db()).select().from(tasks)
    .where(and(eq(tasks.linkedLeadId, id), inArray(tasks.ownerId, OWNERS)));
}
async function activity(id: number) {
  return (await db()).select().from(leadActivity).where(eq(leadActivity.leadId, id));
}
async function alerts(id: number) {
  return (await db()).select().from(venueNotifications).where(eq(venueNotifications.leadId, id));
}
async function replyStatusOf(id: number, ownerId = OWNER) {
  return (await caller(ownerId).inbox.replyStatus()).find(r => r.leadId === id);
}

let seq = 0;
/** A web enquiry, its new-enquiry rules fired as leads.submit would. */
async function newLead(over: Partial<typeof leads.$inferInsert> = {}, ownerId = OWNER) {
  seq++;
  const [row] = await (await db()).insert(leads).values({
    ownerId, firstName: over.firstName ?? `Kiri${seq}`, lastName: "Testwell",
    email: `kiri${seq}.${ownerId}@example.test`, status: "new", source: "website",
    createdAt: new Date(MON_1000), ...over,
  } as any).returning();
  await fireTaskRules(ownerId, { trigger: "on_enquiry_received", leadId: row.id });
  return row;
}

async function addAlerts(leadId: number, ownerId = OWNER) {
  await (await db()).insert(venueNotifications).values([
    { ownerId, kind: "reply_overdue", title: "Kiri is waiting for a reply", leadId, dedupeKey: `reply_overdue:${leadId}` },
    { ownerId, kind: "client_replied", title: "Kiri wrote back: Re: your enquiry", leadId },
  ] as any);
}

/** The client wrote back on Monday evening after the venue's Monday-morning email. */
async function clientWroteBack(leadId: number, ownerId = OWNER) {
  await (await db()).insert(leadMessages).values([
    { ownerId, leadId, direction: "out", messageId: `<out-${leadId}@example.test>`, subject: "Your enquiry", receivedAt: new Date(MON_1015) },
    { ownerId, leadId, direction: "in", messageId: `<in-${leadId}@example.test>`, subject: "Re: Your enquiry", receivedAt: new Date(MON_1940) },
  ] as any);
}

const RULES = JSON.stringify([
  { id: "r-reply", name: "Reply to enquiry", trigger: "on_enquiry_received", daysOffset: "0", priority: "high" },
  { id: "r-call", name: "Call them", trigger: "on_enquiry_received", daysOffset: "1", priority: "normal", doneWhenReplied: false },
]);

async function cleanup() {
  const d = await getDb();
  if (!d) return;
  for (const o of OWNERS) {
    const ids = (await d.select({ id: leads.id }).from(leads).where(eq(leads.ownerId, o))).map(r => r.id);
    if (ids.length) {
      await d.delete(leadActivity).where(inArray(leadActivity.leadId, ids));
      await d.delete(leadMessages).where(inArray(leadMessages.leadId, ids));
    }
    await d.delete(venueNotifications).where(eq(venueNotifications.ownerId, o));
    await d.delete(tasks).where(eq(tasks.ownerId, o));
    await d.delete(automatedTaskRuns).where(eq(automatedTaskRuns.ownerId, o));
    await d.delete(proposals).where(eq(proposals.ownerId, o));
    await d.delete(bookings).where(eq(bookings.ownerId, o));
    await d.delete(leads).where(eq(leads.ownerId, o));
    await d.delete(venueSettings).where(eq(venueSettings.ownerId, o));
    await d.delete(users).where(eq(users.id, o));
  }
}

describe.skipIf(!hasDb)("one reply rule: every way of replying ends in the same state", () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    await cleanup();
    const d = await db();
    for (const o of OWNERS) {
      await d.insert(venueSettings).values({
        ownerId: o, name: "Reply Test Venue", slug: `reply-test-${o}`, timezone: TZ,
        smtpHost: "smtp.example.test", smtpUser: "events@example.test", smtpPass: "x",
        notificationEmail: "owner@example.test",
        automatedTaskRules: RULES,
      } as any);
    }
  });
  afterAll(async () => {
    await cleanup();
    vi.useRealTimers();
  });

  // ── 6 ──────────────────────────────────────────────────────────────────
  it("6. an email to the client from VenueFlow: Contacted, stamps, one follow-up task, rule task ticked off, alerts cleared", async () => {
    const lead = await newLead({ firstName: "Mere" });
    await addAlerts(lead.id);
    expect((await leadTasks(lead.id)).map(t => t.title).sort()).toEqual(["Call them — Mere Testwell", "Reply to enquiry — Mere Testwell"]);

    const res = await caller().email.send({ to: lead.email, subject: "Your enquiry", body: "Thanks Mere, here are the details.", leadId: lead.id });

    const row = await leadRow(lead.id);
    expect(row.status).toBe("contacted");
    expect(row.firstResponseAt?.getTime()).toBe(NOW);
    expect(row.respondedAt).toBeTruthy();
    expect(row.lastReplyAt?.getTime()).toBe(NOW);
    expect(row.lastStaffEmailAt?.getTime()).toBe(NOW);
    expect(row.followUpDate?.getTime()).toBe(FOLLOW_UP);

    const t = await leadTasks(lead.id);
    const followUps = t.filter(x => x.source === "follow_up");
    expect(followUps).toHaveLength(1);
    expect(followUps[0]).toMatchObject({ title: "Follow up with Mere Testwell", completed: false, dueDate: FOLLOW_UP });
    const rule = t.find(x => x.title === "Reply to enquiry — Mere Testwell")!;
    expect(rule.completed).toBe(true);
    expect(rule.completedAt).toBe(NOW);
    // A rule that doesn't tick off on reply stays open.
    expect(t.find(x => x.title === "Call them — Mere Testwell")!.completed).toBe(false);
    expect((await activity(lead.id)).some(a => a.content === "Ticked off “Reply to enquiry — Mere Testwell”: you replied")).toBe(true);

    const a = await alerts(lead.id);
    expect(a.filter(x => x.kind === "reply_overdue")).toHaveLength(0);
    expect(a.find(x => x.kind === "client_replied")?.readAt).toBeTruthy();

    expect(res).toMatchObject({
      success: true, ticked: ["Reply to enquiry — Mere Testwell"], followUp: "set", movedToContacted: true,
      lead: { id: lead.id, status: "contacted" },
    });
    expect(res.followUpDate?.getTime()).toBe(FOLLOW_UP);
    expect(res.lead?.lastReplyAt?.getTime()).toBe(NOW);
  });

  it("6b. a staff briefing (a list of addresses) sent from the enquiry is not a reply", async () => {
    const lead = await newLead({ firstName: "Hemi" });
    await addAlerts(lead.id);
    const res = await caller().email.send({ to: ["chef@example.test", "bar@example.test"], subject: "Briefing", body: "Numbers for Friday", leadId: lead.id });
    const row = await leadRow(lead.id);
    expect(row.status).toBe("new");
    expect(row.respondedAt).toBeNull();
    expect(row.firstResponseAt).toBeNull();
    expect(row.lastReplyAt).toBeNull();
    expect(row.followUpDate).toBeNull();
    expect((await leadTasks(lead.id)).every(t => !t.completed)).toBe(true);
    expect((await alerts(lead.id)).some(x => x.kind === "reply_overdue")).toBe(true);
    expect(res).toMatchObject({ lead: null, ticked: [], followUpDate: null, movedToContacted: false });
  });

  // ── 7 ──────────────────────────────────────────────────────────────────
  it("7a. Mark as replied → Phone on a New enquiry: as an email, but no 'client hasn't replied' emails start", async () => {
    const lead = await newLead({ firstName: "Nikau" });
    await addAlerts(lead.id);
    const res = await caller().leads.markReplied({ id: lead.id, via: "phone", note: "Rang back, wants a quote", followUp: true });
    const row = await leadRow(lead.id);
    expect(row.status).toBe("contacted");
    expect(row.firstResponseAt?.getTime()).toBe(NOW);
    expect(row.respondedAt).toBeTruthy();
    expect(row.lastReplyAt?.getTime()).toBe(NOW);
    expect(row.lastStaffEmailAt).toBeNull();
    expect(row.followUpDate?.getTime()).toBe(FOLLOW_UP);
    const t = await leadTasks(lead.id);
    expect(t.filter(x => x.source === "follow_up" && !x.completed)).toHaveLength(1);
    expect(t.find(x => x.title.startsWith("Reply to enquiry"))!.completed).toBe(true);
    const acts = await activity(lead.id);
    expect(acts.find(x => x.type === "call")?.content).toBe("Replied by phone (outside VenueFlow): Rang back, wants a quote");
    expect((await alerts(lead.id)).some(x => x.kind === "reply_overdue")).toBe(false);
    expect(res).toMatchObject({ ticked: ["Reply to enquiry — Nikau Testwell"], followUp: "set", movedToContacted: true, lead: { status: "contacted" } });
  });

  it("7b. Mark as replied on a client-wrote-back enquiry: no longer waiting, status unchanged, no follow-up added", async () => {
    const lead = await newLead({ firstName: "Tama", status: "contacted", firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015) } as any);
    await clientWroteBack(lead.id);
    expect(await replyStatusOf(lead.id)).toMatchObject({ direction: "in", at: new Date(MON_1940) });
    const res = await caller().leads.markReplied({ id: lead.id, via: "email", followUp: true });
    expect(await replyStatusOf(lead.id)).toMatchObject({ direction: "out", at: new Date(NOW) });
    const row = await leadRow(lead.id);
    expect(row.status).toBe("contacted");
    expect(row.followUpDate).toBeNull();
    expect(row.lastStaffEmailAt).toBeNull();
    expect(res).toMatchObject({ movedToContacted: false, followUp: "unchanged" });
    expect((await activity(lead.id)).find(a => a.type === "note" && a.content?.startsWith("Replied by email from your own inbox"))).toBeTruthy();
  });

  it("7c. Mark as replied with 'follow up in 3 days' unticked: no date and no follow-up task", async () => {
    const lead = await newLead({ firstName: "Aroha" });
    const res = await caller().leads.markReplied({ id: lead.id, via: "in_person", followUp: false });
    const row = await leadRow(lead.id);
    expect(row.status).toBe("contacted");
    expect(row.followUpDate).toBeNull();
    expect((await leadTasks(lead.id)).filter(t => t.source === "follow_up")).toHaveLength(0);
    expect(res).toMatchObject({ followUp: "unchanged", followUpDate: null });
  });

  it("7d. a client email after the mark puts it back to waiting", async () => {
    const lead = await newLead({ firstName: "Rangi", status: "contacted", firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015) } as any);
    await clientWroteBack(lead.id);
    await caller().leads.markReplied({ id: lead.id, via: "message", followUp: true });
    expect((await replyStatusOf(lead.id))?.direction).toBe("out");
    await (await db()).insert(leadMessages).values({
      ownerId: OWNER, leadId: lead.id, direction: "in", messageId: `<in2-${lead.id}@example.test>`, receivedAt: new Date(NOW + MIN),
    } as any);
    expect(await replyStatusOf(lead.id)).toMatchObject({ direction: "in", at: new Date(NOW + MIN) });
  });

  it("7f. two Mark as replied at once (a double click, two tabs): moved, logged and its rules run once", async () => {
    const lead = await newLead({ firstName: "Manu" });
    const [a, b] = await Promise.all([
      caller().leads.markReplied({ id: lead.id, via: "phone", followUp: true }),
      caller().leads.markReplied({ id: lead.id, via: "phone", followUp: true }),
    ]);
    expect([a.movedToContacted, b.movedToContacted].sort()).toEqual([false, true]);
    expect((await leadRow(lead.id)).status).toBe("contacted");
    const acts = await activity(lead.id);
    expect(acts.filter(x => x.type === "status_change")).toHaveLength(1);
    expect(acts.filter(x => x.content?.startsWith("Ticked off"))).toHaveLength(1);
    expect((await leadTasks(lead.id)).filter(t => t.source === "follow_up" && !t.completed)).toHaveLength(1);

    // The same race inside: both read New before either moves it; one wins.
    const twin = await newLead({ firstName: "Twin" });
    const both = await Promise.all([
      advanceAfterReply(OWNER, twin.id, { followUp: true }),
      advanceAfterReply(OWNER, twin.id, { followUp: true }),
    ]);
    expect(both.map(r => r?.movedToContacted).sort()).toEqual([false, true]);
    expect((await activity(twin.id)).filter(x => x.type === "status_change")).toHaveLength(1);
    expect((await leadRow(twin.id)).status).toBe("contacted");
    expect((await leadTasks(twin.id)).filter(t => t.source === "follow_up" && !t.completed)).toHaveLength(1);
  });

  it("7e. another venue's enquiry is refused and left alone", async () => {
    const lead = await newLead({ firstName: "Other" }, OTHER);
    await expect(caller().leads.markReplied({ id: lead.id, via: "phone", followUp: true })).rejects.toThrow(/not found/i);
    const row = await leadRow(lead.id);
    expect(row.status).toBe("new");
    expect(row.lastReplyAt).toBeNull();
    expect((await leadTasks(lead.id)).every(t => !t.completed)).toBe(true);
  });

  // ── 8 ──────────────────────────────────────────────────────────────────
  it("8. New → Contacted by status ticks the rule task, clears alerts and records the reply", async () => {
    const lead = await newLead({ firstName: "Lena" });
    await addAlerts(lead.id);
    const res: any = await caller().leads.updateStatus({ id: lead.id, status: "contacted" });
    expect(res.ticked).toEqual(["Reply to enquiry — Lena Testwell"]);
    const row = await leadRow(lead.id);
    expect(row.lastReplyAt?.getTime()).toBe(NOW);
    expect(row.firstResponseAt?.getTime()).toBe(NOW);
    expect((await alerts(lead.id)).some(x => x.kind === "reply_overdue")).toBe(false);
    expect((await leadTasks(lead.id)).find(t => t.title.startsWith("Reply to enquiry"))!.completed).toBe(true);
  });

  it("8b. a status change doesn't answer the client's email (Contacted → Negotiating still waiting)", async () => {
    const lead = await newLead({ firstName: "Wiremu", status: "contacted", firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015) } as any);
    await clientWroteBack(lead.id);
    await caller().leads.updateStatus({ id: lead.id, status: "negotiating" });
    expect((await replyStatusOf(lead.id))?.direction).toBe("in");
    expect((await leadRow(lead.id)).lastReplyAt).toBeNull();
  });

  it("8c. bulk status change: only rows that were New get the reply effects", async () => {
    const fresh = await newLead({ firstName: "Bulk" });
    const wrote = await newLead({ firstName: "Wrote", status: "contacted", firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015) } as any);
    await clientWroteBack(wrote.id);
    await addAlerts(fresh.id);
    const res = await caller().leads.bulkUpdateStatus({ ids: [fresh.id, wrote.id], status: "negotiating" });
    // For the toast: "2 leads updated · 1 task ticked off".
    expect(res.ticked).toBe(1);
    const f = await leadRow(fresh.id);
    expect(f.lastReplyAt?.getTime()).toBe(NOW);
    expect(f.firstResponseAt?.getTime()).toBe(NOW);
    expect((await leadTasks(fresh.id)).find(t => t.title.startsWith("Reply to enquiry"))!.completed).toBe(true);
    expect((await alerts(fresh.id)).some(x => x.kind === "reply_overdue")).toBe(false);
    const w = await leadRow(wrote.id);
    expect(w.lastReplyAt).toBeNull();
    expect((await replyStatusOf(wrote.id))?.direction).toBe("in");
  });

  // ── 9 ──────────────────────────────────────────────────────────────────
  it("9. Nudge on an enquiry whose follow-up was yesterday moves the date and keeps the same task", async () => {
    const lead = await newLead({ firstName: "Ana", status: "contacted", firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015), followUpDate: new Date(MON_1000 + 2 * HOUR) } as any);
    const taskId = await syncFollowUpTask(OWNER, lead.id);
    expect(taskId).toBeTruthy();
    const res = await caller().email.send({ to: lead.email, subject: "Checking in", body: "Hi Ana, any questions?", leadId: lead.id });
    const row = await leadRow(lead.id);
    expect(row.followUpDate?.getTime()).toBe(FOLLOW_UP);
    expect(row.status).toBe("contacted");
    const open = (await leadTasks(lead.id)).filter(t => t.source === "follow_up" && !t.completed);
    expect(open.map(t => t.id)).toEqual([taskId]);
    expect(open[0].dueDate).toBe(FOLLOW_UP);
    expect(res).toMatchObject({ followUp: "set", movedToContacted: false });
  });

  // ── 10 ─────────────────────────────────────────────────────────────────
  it("10. rule tasks: only this lead's open doneWhenReplied tasks; a second reply changes nothing more", async () => {
    const a = await newLead({ firstName: "Pita" });
    const b = await newLead({ firstName: "Mihi" });
    // Already ticked by hand: left exactly as it was.
    const d = await db();
    const bReply = (await leadTasks(b.id)).find(t => t.title.startsWith("Reply to enquiry"))!;
    await d.update(tasks).set({ completed: true, completedAt: NOW - DAY }).where(eq(tasks.id, bReply.id));
    // A task someone added by hand on lead a.
    const [own] = await d.insert(tasks).values({ ownerId: OWNER, title: "Reply to enquiry — check menu", linkedLeadId: a.id, completed: false, createdAt: NOW, updatedAt: NOW } as any).returning();

    const first = await caller().leads.markReplied({ id: a.id, via: "phone", followUp: false });
    expect(first.ticked).toEqual(["Reply to enquiry — Pita Testwell"]);
    expect((await leadTasks(b.id)).find(t => t.id === bReply.id)!.completedAt).toBe(NOW - DAY);
    expect((await leadTasks(b.id)).find(t => t.title.startsWith("Call them"))!.completed).toBe(false);
    expect((await leadTasks(a.id)).find(t => t.id === own.id)!.completed).toBe(false);
    expect((await leadTasks(a.id)).find(t => t.title.startsWith("Call them"))!.completed).toBe(false);

    const second = await caller().leads.markReplied({ id: a.id, via: "phone", followUp: false });
    expect(second.ticked).toEqual([]);
    const ticks = (await activity(a.id)).filter(x => x.content?.startsWith("Ticked off"));
    expect(ticks).toHaveLength(1);
  });

  it("10b. backfill: ticks off open rule tasks of replied or closed enquiries only, once", async () => {
    const O = BACKFILL_OWNER;
    const replied = await newLead({ firstName: "Done" }, O);
    const closed = await newLead({ firstName: "Gone" }, O);
    const waiting = await newLead({ firstName: "Still" }, O);
    const d = await db();
    // As main left them: replied or closed, but the rule tasks still open.
    await d.update(leads).set({ status: "contacted", firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015) }).where(eq(leads.id, replied.id));
    await d.update(leads).set({ status: "lost" }).where(eq(leads.id, closed.id));
    const [manual] = await d.insert(tasks).values({ ownerId: O, title: "Send menu", linkedLeadId: replied.id, completed: false, createdAt: NOW, updatedAt: NOW } as any).returning();

    expect(await backfillRepliedRuleTasks(O)).toBe(2);
    const titleState = async (id: number) => Object.fromEntries((await leadTasks(id)).map(t => [t.title, t.completed]));
    expect(await titleState(replied.id)).toEqual({ "Reply to enquiry — Done Testwell": true, "Call them — Done Testwell": false, "Send menu": false });
    expect(await titleState(closed.id)).toEqual({ "Reply to enquiry — Gone Testwell": true, "Call them — Gone Testwell": false });
    expect(await titleState(waiting.id)).toEqual({ "Reply to enquiry — Still Testwell": false, "Call them — Still Testwell": false });
    expect((await leadTasks(replied.id)).find(t => t.id === manual.id)!.completed).toBe(false);
    expect((await activity(replied.id)).map(a => a.content)).toContain("Ticked off “Reply to enquiry — Done Testwell”: you'd already replied");
    expect((await activity(closed.id)).map(a => a.content)).toContain("Ticked off “Reply to enquiry — Gone Testwell”: the enquiry is closed");

    // A second run does nothing, even with a newly replied enquiry (handled live from now on).
    await d.update(leads).set({ status: "contacted", firstResponseAt: new Date(NOW) }).where(eq(leads.id, waiting.id));
    expect(await backfillRepliedRuleTasks(O)).toBe(0);
    expect((await titleState(waiting.id))["Reply to enquiry — Still Testwell"]).toBe(false);
  });

  it("10c. the one-off cleanup on a venue as main left it: quiet enquiries stay quiet, alerts and closed follow-ups go, done once and only after a clean pass", async () => {
    const O = DEPLOY_OWNER;
    const d = await db();
    const NOV_18 = new Date(Date.UTC(2026, 10, 17, 23, 0));
    const stamped = { firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015) };
    // Contacted on main, quiet since 18 Nov ("Gone quiet"), its rule task still open.
    const quiet = await newLead({ firstName: "Ripeka" }, O);
    await d.update(leads).set({ status: "contacted", ...stamped, lastActivityAt: NOV_18, updatedAt: NOV_18 }).where(eq(leads.id, quiet.id));
    // Booked on main, with its follow-up task still open.
    const booked = await newLead({ firstName: "Rua" }, O);
    await d.update(leads).set({ status: "contacted", ...stamped, followUpDate: new Date(MON_1000) }).where(eq(leads.id, booked.id));
    await syncFollowUpTask(O, booked.id);
    await d.update(leads).set({ status: "booked" }).where(eq(leads.id, booked.id));
    // Closed as lost on main (the status change stamped respondedAt).
    const lost = await newLead({ firstName: "Wiremu" }, O);
    await d.update(leads).set({ status: "lost", respondedAt: new Date(MON_1015) }).where(eq(leads.id, lost.id));
    // Moved off New on main, its "waiting for a reply" alert still in the bell.
    const moved = await newLead({ firstName: "Pita" }, O);
    await d.update(leads).set({ status: "contacted", ...stamped }).where(eq(leads.id, moved.id));
    // Still waiting: everything stays.
    const waiting = await newLead({ firstName: "Hine" }, O);
    await d.insert(venueNotifications).values([
      { ownerId: O, kind: "reply_overdue", title: "Pita is waiting for a reply", leadId: moved.id, dedupeKey: `reply_overdue:${moved.id}` },
      { ownerId: O, kind: "reply_overdue", title: "Hine is waiting for a reply", leadId: waiting.id, dedupeKey: `reply_overdue:${waiting.id}` },
      { ownerId: O, kind: "client_replied", title: "Tama Testreply replied: Re: Your enquiry", leadId: moved.id },
      { ownerId: O, kind: "client_replied", title: "Lena Testback wrote back: Friday", leadId: moved.id },
    ] as any);
    const openFollowUps = async (id: number) => (await leadTasks(id)).filter(t => t.source === "follow_up" && !t.completed);
    expect(await openFollowUps(booked.id)).toHaveLength(1);
    const marker = async () => (await d.select().from(automatedTaskRuns)
      .where(and(eq(automatedTaskRuns.ownerId, O), eq(automatedTaskRuns.ruleKey, "system:replied-rule-tasks-backfill"))));

    // First pass: a step fails part-way (a lost connection, say), so the venue isn't marked done.
    const spy = vi.spyOn(followUpTaskModule, "syncFollowUpTask").mockRejectedValueOnce(new Error("connection lost"));
    try {
      expect(await backfillRepliedRuleTasks(O)).toBe(4);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect(await marker()).toHaveLength(0);

    // The quiet enquiry is still quiet: the timeline line isn't activity on it.
    const q = await leadRow(quiet.id);
    expect(q.lastActivityAt?.getTime()).toBe(NOV_18.getTime());
    expect(q.updatedAt?.getTime()).toBe(NOV_18.getTime());
    // Each line says why, in the enquiry's own terms.
    const line = async (id: number) => (await activity(id)).map(a => a.content).find(c => c?.startsWith("Ticked off “Reply to enquiry"));
    expect(await line(quiet.id)).toBe("Ticked off “Reply to enquiry — Ripeka Testwell”: you'd already replied");
    expect(await line(booked.id)).toBe("Ticked off “Reply to enquiry — Rua Testwell”: the enquiry is booked");
    expect(await line(lost.id)).toBe("Ticked off “Reply to enquiry — Wiremu Testwell”: the enquiry is closed");
    expect(await line(moved.id)).toBe("Ticked off “Reply to enquiry — Pita Testwell”: you'd already replied");
    expect(await line(waiting.id)).toBeUndefined();
    // The bell: no "waiting for a reply" on an answered enquiry; the client "wrote back".
    const bell = await d.select().from(venueNotifications).where(eq(venueNotifications.ownerId, O));
    expect(bell.filter(a => a.kind === "reply_overdue").map(a => a.leadId)).toEqual([waiting.id]);
    expect(bell.filter(a => a.kind === "client_replied").map(a => a.title).sort())
      .toEqual(["Lena Testback wrote back: Friday", "Tama Testreply wrote back: Re: Your enquiry"]);

    // The next run finishes the job (the booked enquiry's follow-up task) and marks the venue done.
    expect(await backfillRepliedRuleTasks(O)).toBe(0);
    expect(await openFollowUps(booked.id)).toHaveLength(0);
    expect(await marker()).toHaveLength(1);
    expect((await leadRow(booked.id)).followUpDate).toBeTruthy(); // the date itself is left as it was

    // Done once: later runs leave everything alone.
    await d.insert(venueNotifications).values({ ownerId: O, kind: "reply_overdue", title: "Pita again", leadId: moved.id } as any);
    expect(await backfillRepliedRuleTasks(O)).toBe(0);
    expect((await d.select().from(venueNotifications).where(and(eq(venueNotifications.ownerId, O), eq(venueNotifications.kind, "reply_overdue")))).map(a => a.leadId).sort())
      .toEqual([moved.id, waiting.id].sort());
  });

  // ── 11 ─────────────────────────────────────────────────────────────────
  it("11. the follow-up task goes when an enquiry is booked or finished, and comes back once when it reopens", async () => {
    // A follow-up date already passed: another test file re-runs a migration
    // that gives every enquiry with a future date a follow-up task.
    const lead = await newLead({
      firstName: "Booker", status: "contacted", firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015),
      followUpDate: new Date(MON_1000 + 2 * HOUR), spaceName: "Main Room", eventDate: new Date(NOW + 30 * DAY),
    } as any);
    await syncFollowUpTask(OWNER, lead.id);
    const openFollowUps = async () => (await leadTasks(lead.id)).filter(t => t.source === "follow_up" && !t.completed);
    expect(await openFollowUps()).toHaveLength(1);
    await caller().leads.updateStatus({ id: lead.id, status: "booked" });
    expect(await openFollowUps()).toHaveLength(0);
    await caller().leads.updateStatus({ id: lead.id, status: "contacted" });
    expect(await openFollowUps()).toHaveLength(1);
    await caller().leads.updateStatus({ id: lead.id, status: "contacted" });
    expect(await openFollowUps()).toHaveLength(1);
    // Bulk too.
    await caller().leads.bulkUpdateStatus({ ids: [lead.id], status: "finished" });
    expect(await openFollowUps()).toHaveLength(0);
    await caller().leads.bulkUpdateStatus({ ids: [lead.id], status: "negotiating" });
    expect(await openFollowUps()).toHaveLength(1);
  });

  it("11b. a proposal accepted online books the enquiry and its follow-up task goes", async () => {
    const lead = await newLead({
      firstName: "Accept", status: "proposal_sent", firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015),
      followUpDate: new Date(MON_1000 + 2 * HOUR), spaceName: "Main Room", eventDate: new Date(NOW + 40 * DAY),
    } as any);
    await syncFollowUpTask(OWNER, lead.id);
    const openFollowUps = async () => (await leadTasks(lead.id)).filter(t => t.source === "follow_up" && !t.completed);
    expect(await openFollowUps()).toHaveLength(1);
    const token = `reply-accept-${OWNER}-${lead.id}`;
    await (await db()).insert(proposals).values({
      ownerId: OWNER, leadId: lead.id, publicToken: token, title: "Birthday dinner", status: "sent",
      eventDate: new Date(NOW + 40 * DAY), spaceName: "Main Room",
    } as any);
    const pub = appRouter.createCaller({
      user: null, isTeamMember: false,
      req: { protocol: "https", headers: {} } as TrpcContext["req"],
      res: { clearCookie: () => {} } as TrpcContext["res"],
    } as TrpcContext);
    await pub.proposals.respond({ token, action: "accepted" });
    expect((await leadRow(lead.id)).status).toBe("booked");
    expect(await openFollowUps()).toHaveLength(0);
  });

  it("11c. a walkthrough confirmation emailed to the client is a reply: rule task ticked off, alert gone, no 'client hasn't replied' emails", async () => {
    const lead = await newLead({ firstName: "Walk" });
    await addAlerts(lead.id);
    const res = await confirmWalkthrough(OWNER, lead.id, new Date(NOW + 2 * DAY), { emailClient: true });
    expect(res.emailed).toBe(true);
    const row = await leadRow(lead.id);
    expect(row.firstResponseAt?.getTime()).toBe(NOW);
    expect(row.lastReplyAt?.getTime()).toBe(NOW);
    expect(row.lastStaffEmailAt).toBeNull();
    expect((await leadTasks(lead.id)).find(t => t.title === "Reply to enquiry — Walk Testwell")!.completed).toBe(true);
    expect((await alerts(lead.id)).some(x => x.kind === "reply_overdue")).toBe(false);
    // Not emailed: nothing changes.
    const quiet = await newLead({ firstName: "Nomail" });
    await confirmWalkthrough(OWNER, quiet.id, new Date(NOW + 2 * DAY), { emailClient: false });
    expect((await leadRow(quiet.id)).lastReplyAt).toBeNull();
    expect((await leadTasks(quiet.id)).find(t => t.title.startsWith("Reply to enquiry"))!.completed).toBe(false);
  });

  // ── 12 ─────────────────────────────────────────────────────────────────
  it("12. once marked as replied, the reply-overdue check raises no alert", async () => {
    const lead = await newLead({ firstName: "Overdue" });
    const before = await runReplyOverdueCheck(new Date(NOW), { ownerIds: [OWNER] });
    expect(before.alerted).toContain(lead.id);
    expect((await alerts(lead.id)).some(x => x.kind === "reply_overdue")).toBe(true);
    await caller().leads.markReplied({ id: lead.id, via: "phone", followUp: true });
    expect((await alerts(lead.id)).some(x => x.kind === "reply_overdue")).toBe(false);
    const after = await runReplyOverdueCheck(new Date(NOW + 5 * MIN), { ownerIds: [OWNER] });
    expect(after.alerted).not.toContain(lead.id);
    expect((await alerts(lead.id)).some(x => x.kind === "reply_overdue")).toBe(false);
  });

  it("the drawer's reply fields come back from both routes for the screen to patch", async () => {
    const lead = await newLead({ firstName: "Patch" });
    const res = await caller().leads.markReplied({ id: lead.id, via: "phone", followUp: true });
    expect(Object.keys(res.lead ?? {}).sort()).toEqual(["firstResponseAt", "followUpDate", "id", "lastReplyAt", "respondedAt", "status"]);
    // Owner-scoped: the activity shows only on this venue.
    expect(await caller(OTHER).leads.getActivity({ leadId: lead.id })).toEqual([]);
    const rows = await (await db()).select().from(leads).where(and(eq(leads.ownerId, OTHER), eq(leads.id, lead.id)));
    expect(rows).toHaveLength(0);
  });

  // ── 13 ─────────────────────────────────────────────────────────────────
  it("13. wording: the client 'wrote back' (bell, timeline, Since your last visit); the weekly email counts who is waiting", async () => {
    const lead = await newLead({ firstName: "Sam", lastName: "Sample", status: "contacted", firstResponseAt: new Date(MON_1015), respondedAt: new Date(MON_1015) } as any);
    const d = await db();
    await d.insert(users).values({ id: OWNER, openId: `venue-reply-${OWNER}`, role: "admin", lastSeenAt: NOW - HOUR } as any).onConflictDoNothing();
    const res = await handleInboundEmail(
      { ownerId: OWNER, smtpFromEmail: "events@example.test", smtpUser: "events@example.test", imapUser: null } as any,
      {
        messageId: `<wrote-${lead.id}@example.test>`, inReplyTo: null, references: [], fromEmail: lead.email, fromName: "Sam Sample",
        to: "events@example.test", subject: "Re: Your enquiry", text: "Could we bring the date forward?", html: null, date: null, headers: {}, attachments: [],
      },
      { fallbackMessageId: `<fb-${lead.id}@example.test>`, receivedAt: new Date(NOW - 30 * MIN), notify: true },
    );
    expect(res.status).toBe("stored");
    const bell = (await alerts(lead.id)).find(a => a.kind === "client_replied");
    expect(bell?.title).toBe("Sam Sample wrote back: Re: Your enquiry");
    expect((await activity(lead.id)).some(a => a.content?.startsWith("Sam Sample wrote back: Re: Your enquiry"))).toBe(true);
    const since = await sinceLastSeen(OWNER);
    const item = since.items.find(i => i.kind === "client_reply" && i.leadId === lead.id);
    expect(item?.title).toBe("Sam Sample wrote back");

    // Weekly email: open enquiries, and how many are waiting on a reply by the list's rule.
    const [vs] = await d.select().from(venueSettings).where(eq(venueSettings.ownerId, OWNER));
    const before = (await buildReport(OWNER, vs))!;
    const m = before.html.match(/<strong>(\d+)<\/strong> open enquir(?:ies|y), (?:<strong>(\d+)<\/strong>|none) waiting on a reply\./);
    expect(m).toBeTruthy();
    expect(before.html).not.toContain("awaiting a reply or follow-up");
    const waitingBefore = Number(m![2] ?? 0);
    expect(waitingBefore).toBeGreaterThanOrEqual(1);
    await caller().leads.markReplied({ id: lead.id, via: "phone", followUp: false });
    const after = (await buildReport(OWNER, vs))!;
    const m2 = after.html.match(/(?:<strong>(\d+)<\/strong>|none) waiting on a reply\./)!;
    expect(Number(m2[1] ?? 0)).toBe(waitingBefore - 1);
  });
});
