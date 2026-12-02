/**
 * Runs the venue's automated task rules (Settings → Automated Tasks).
 *
 * Event triggers — called from the routers where the event happens:
 *   on_enquiry_received   leads.submit (public form) and leads.create (manual)
 *   on_status_change      leads.updateStatus / bulkUpdateStatus / proposals.send
 *   on_booking_confirmed  a lead or booking moving into confirmed
 * Time trigger — a background job:
 *   days_before_event     confirmed bookings, created a week ahead of the due date
 *
 * Each (rule, lead-or-booking) fires once: automated_task_runs holds a unique
 * claim row, so a lead bouncing back into the same status (or a booking being
 * re-confirmed) doesn't create a duplicate task. Never throws — a failed rule
 * must not break the status change that triggered it.
 *
 * Rules marked doneWhenReplied (on by default for new-enquiry rules) tick
 * their task off once the venue replies to that enquiry: see
 * completeRepliedRuleTasks, called from server/venueReply.ts.
 */
import { and, eq, gte, inArray, isNotNull, isNull, like, lte, ne, or, sql } from "drizzle-orm";
import { addLeadActivity, getDb } from "./db";
import { registerJob } from "./jobs";
import {
  automatedTaskRuns, bookings, leadActivity, leads, tasks, venueNotifications, venueSettings,
} from "../drizzle/schema";
import { CLOSED_LEAD_STATUSES } from "../shared/followUp";
import {
  BOOKED_STATUSES, DAYS_BEFORE_LEAD_WINDOW_DAYS, VENUE_TZ,
  dueAfterTrigger, dueBeforeEvent, noonInTzMs, parseTaskRules, rulesForStatus, ymdInTz,
  type TaskRule,
} from "../shared/automatedTasks";

const DAY_MS = 86_400_000;

type Subject = {
  leadId: number | null;
  bookingId: number | null;
  clientName: string;
  eventMs: number | null;
};

async function loadVenue(ownerId: number) {
  const db = await getDb();
  if (!db) return null;
  const [vs] = await db.select({ rules: venueSettings.automatedTaskRules, tz: venueSettings.timezone })
    .from(venueSettings).where(eq(venueSettings.ownerId, ownerId)).limit(1);
  return { db, rules: parseTaskRules(vs?.rules ?? null), tz: vs?.tz || VENUE_TZ };
}

async function resolveSubject(ownerId: number, ref: { leadId?: number | null; bookingId?: number | null }): Promise<Subject | null> {
  const db = await getDb();
  if (!db) return null;
  let lead: any = null;
  let booking: any = null;
  if (ref.bookingId) {
    [booking] = await db.select().from(bookings)
      .where(and(eq(bookings.id, ref.bookingId), eq(bookings.ownerId, ownerId))).limit(1);
  }
  const leadId = ref.leadId ?? booking?.leadId ?? null;
  if (leadId) {
    [lead] = await db.select().from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.ownerId, ownerId))).limit(1);
  }
  if (lead && !booking) {
    [booking] = await db.select().from(bookings)
      .where(and(eq(bookings.leadId, lead.id), eq(bookings.ownerId, ownerId))).limit(1);
  }
  if (!lead && !booking) return null;
  const src = lead ?? booking;
  const clientName = [src.firstName, src.lastName].filter(Boolean).join(" ").trim() || "client";
  const eventDate = booking?.eventDate ?? lead?.eventDate ?? null;
  return {
    leadId: lead?.id ?? booking?.leadId ?? null,
    bookingId: booking?.id ?? null,
    clientName,
    eventMs: eventDate ? new Date(eventDate).getTime() : null,
  };
}

// One task per (rule, subject). A lead-linked booking counts as its lead, so
// confirming via the lead and then via the booking doesn't fire twice.
function subjectKey(s: Subject): string {
  return s.leadId ? `lead:${s.leadId}` : `booking:${s.bookingId}`;
}

async function createRuleTask(ownerId: number, rule: TaskRule, subject: Subject, dueMs: number, key = subjectKey(subject)): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const claimed = await db.insert(automatedTaskRuns)
    .values({ ownerId, ruleKey: rule.key, subjectKey: key })
    .onConflictDoNothing()
    .returning({ id: automatedTaskRuns.id });
  if (claimed.length === 0) return false; // already fired for this lead/booking
  const now = Date.now();
  const builtin = rule.key.startsWith("builtin:");
  // The built-in "Follow up with <client>" is the enquiry's follow-up task: it
  // shares the lead's one follow-up task (server/followUpTask.ts) rather than
  // adding a second "Follow up with" row. If the lead already has an open one,
  // that one stands (its date is the lead's follow-up date); otherwise the
  // task is created by setting the lead's follow-up date to the rule's due date.
  if (builtin && subject.leadId) {
    const { syncFollowUpTask, FOLLOW_UP_SOURCE } = await import("./followUpTask");
    const [existing] = await db.select({ id: tasks.id }).from(tasks).where(and(
      eq(tasks.ownerId, ownerId), eq(tasks.linkedLeadId, subject.leadId),
      eq(tasks.completed, false), eq(tasks.source, FOLLOW_UP_SOURCE),
    )).limit(1);
    let taskId: number | null = existing?.id ?? null;
    if (!taskId) {
      await db.update(leads).set({ followUpDate: new Date(dueMs) })
        .where(and(eq(leads.id, subject.leadId), eq(leads.ownerId, ownerId)));
      taskId = await syncFollowUpTask(ownerId, subject.leadId, {
        description: `Function pack was sent — check in with ${subject.clientName} to confirm they've received it and answer any questions.`,
        priority: rule.priority,
      });
    }
    if (taskId) await db.update(automatedTaskRuns).set({ taskId }).where(eq(automatedTaskRuns.id, claimed[0].id));
    return !!taskId && !existing;
  }
  const [task] = await db.insert(tasks).values({
    ownerId,
    title: builtin ? `Follow up with ${subject.clientName}` : `${rule.name} — ${subject.clientName}`,
    description: builtin
      ? `Function pack was sent — check in with ${subject.clientName} to confirm they've received it and answer any questions.`
      : `Created automatically by your "${rule.name}" task rule.${rule.doneWhenReplied && subject.leadId ? " It ticks itself off once you reply to them." : ""}`,
    dueDate: dueMs,
    linkedLeadId: subject.leadId ?? undefined,
    linkedBookingId: subject.bookingId ?? undefined,
    priority: rule.priority,
    completed: false,
    createdAt: now,
    updatedAt: now,
  }).returning({ id: tasks.id });
  if (task?.id) {
    await db.update(automatedTaskRuns).set({ taskId: task.id }).where(eq(automatedTaskRuns.id, claimed[0].id));
  }
  return true;
}

export type TaskTrigger =
  | { trigger: "on_enquiry_received"; leadId: number }
  | { trigger: "on_status_change"; leadId: number; status: string }
  | { trigger: "on_booking_confirmed"; leadId?: number | null; bookingId?: number | null };

/** Fire the rules for one event. Returns how many tasks were created. */
export async function fireTaskRules(ownerId: number, ev: TaskTrigger): Promise<number> {
  try {
    const venue = await loadVenue(ownerId);
    if (!venue) return 0;
    let matching: TaskRule[];
    if (ev.trigger === "on_status_change") {
      // Moving into a booked status is the booking-confirmed trigger.
      if (BOOKED_STATUSES.includes(ev.status)) return 0;
      matching = rulesForStatus(venue.rules, ev.status);
    } else {
      matching = venue.rules.filter(r => r.trigger === ev.trigger);
    }
    if (matching.length === 0) return 0;
    const subject = await resolveSubject(ownerId, {
      leadId: "leadId" in ev ? ev.leadId : null,
      bookingId: "bookingId" in ev ? ev.bookingId : null,
    });
    if (!subject) return 0;
    let created = 0;
    for (const rule of matching) {
      if (await createRuleTask(ownerId, rule, subject, dueAfterTrigger(Date.now(), rule.days, venue.tz))) created++;
    }
    if (created) console.log(`[automatedTasks] owner ${ownerId} ${ev.trigger}: created ${created} task(s)`);
    return created;
  } catch (err: any) {
    console.error(`[automatedTasks] ${ev.trigger} failed for owner ${ownerId}:`, err?.message ?? err);
    return 0;
  }
}

/**
 * Lead status change → status rules, or the booking-confirmed rules when it
 * moves into a booked status from a non-booked one.
 */
export async function onLeadStatusChanged(ownerId: number, leadId: number, prior: string | null | undefined, next: string): Promise<number> {
  if (prior === next) return 0;
  if (BOOKED_STATUSES.includes(next)) {
    if (BOOKED_STATUSES.includes(prior ?? "")) return 0;
    return fireTaskRules(ownerId, { trigger: "on_booking_confirmed", leadId });
  }
  return fireTaskRules(ownerId, { trigger: "on_status_change", leadId, status: next });
}

/**
 * days_before_event: for each confirmed upcoming booking, create the task once
 * its due date is within DAYS_BEFORE_LEAD_WINDOW_DAYS. A rule added after its
 * due date has passed (event still ahead) gets a task due today.
 */
export async function sweepDaysBeforeEvent(onlyOwnerId?: number): Promise<number> {
  let created = 0;
  try {
    const db = await getDb();
    if (!db) return 0;
    const venues = await db.select({ ownerId: venueSettings.ownerId, rules: venueSettings.automatedTaskRules, tz: venueSettings.timezone })
      .from(venueSettings)
      .where(onlyOwnerId != null ? eq(venueSettings.ownerId, onlyOwnerId) : undefined);
    const now = Date.now();
    for (const v of venues) {
      const rules = parseTaskRules(v.rules).filter(r => r.trigger === "days_before_event");
      if (rules.length === 0) continue;
      const tz = v.tz || VENUE_TZ;
      const maxDays = Math.max(...rules.map(r => r.days));
      const todayNoon = noonInTzMs(ymdInTz(now, tz), tz);
      const upcoming = await db.select().from(bookings).where(and(
        eq(bookings.ownerId, v.ownerId),
        inArray(bookings.status, ["confirmed"]),
        gte(bookings.eventDate, new Date(now - DAY_MS)),
        lte(bookings.eventDate, new Date(now + (maxDays + DAYS_BEFORE_LEAD_WINDOW_DAYS + 1) * DAY_MS)),
      ));
      for (const b of upcoming) {
        const eventMs = new Date(b.eventDate).getTime();
        // Skip events whose NZ calendar day has already passed.
        if (ymdInTz(eventMs, tz) < ymdInTz(now, tz)) continue;
        for (const rule of rules) {
          const due = dueBeforeEvent(eventMs, rule.days, tz);
          if (due - now > DAYS_BEFORE_LEAD_WINDOW_DAYS * DAY_MS) continue;
          const subject: Subject = {
            leadId: b.leadId ?? null,
            bookingId: b.id,
            clientName: [b.firstName, b.lastName].filter(Boolean).join(" ").trim() || "client",
            eventMs,
          };
          // Keyed per booking (not lead) — it's about this event's date.
          if (await createRuleTask(v.ownerId, rule, subject, Math.max(due, todayNoon), `booking:${b.id}`)) created++;
        }
      }
    }
    if (created) console.log(`[automatedTasks] days_before_event: created ${created} task(s)`);
  } catch (err: any) {
    console.error("[automatedTasks] days_before_event sweep failed:", err?.message ?? err);
  }
  return created;
}

/**
 * The venue replied to this enquiry: tick off its open tasks from rules marked
 * doneWhenReplied (e.g. "Reply to enquiry — Kiri Testwell"), each with one
 * line on the enquiry's timeline. Only tasks a rule made for this lead are
 * touched (found through automated_task_runs), never the follow-up task or
 * tasks people added. Returns the titles ticked off.
 *
 * `touch: false` writes the timeline line without counting it as activity on
 * the enquiry (lastActivityAt, updatedAt): the one-off backfill below isn't
 * something that happened to the enquiry, and bumping it would hide a quiet
 * enquiry from "Gone quiet" for a week. A live reply bumps them anyway.
 * Never throws, unless `strict` (the backfill, which must know it failed).
 */
export async function completeRepliedRuleTasks(
  ownerId: number,
  leadId: number,
  opts: { why?: string; touch?: boolean; strict?: boolean } = {},
): Promise<string[]> {
  try {
    const venue = await loadVenue(ownerId);
    if (!venue) return [];
    const keys = venue.rules.filter(r => r.doneWhenReplied).map(r => r.key);
    if (keys.length === 0) return [];
    const { db } = venue;
    const { FOLLOW_UP_SOURCE } = await import("./followUpTask");
    const open = await db.select({ id: tasks.id }).from(tasks)
      .innerJoin(automatedTaskRuns, and(
        eq(automatedTaskRuns.taskId, tasks.id),
        eq(automatedTaskRuns.ownerId, ownerId),
        inArray(automatedTaskRuns.ruleKey, keys),
        eq(automatedTaskRuns.subjectKey, `lead:${leadId}`),
      ))
      .where(and(
        eq(tasks.ownerId, ownerId), eq(tasks.linkedLeadId, leadId), eq(tasks.completed, false),
        or(isNull(tasks.source), ne(tasks.source, FOLLOW_UP_SOURCE)),
      ));
    if (open.length === 0) return [];
    const now = Date.now();
    // Only rows still open: a second reply (or a race) ticks nothing twice.
    const done = await db.update(tasks)
      .set({ completed: true, completedAt: now, updatedAt: now })
      .where(and(inArray(tasks.id, open.map(t => t.id)), eq(tasks.ownerId, ownerId), eq(tasks.completed, false)))
      .returning({ title: tasks.title });
    const why = opts.why ?? "you replied";
    for (const t of done) {
      const line = { leadId, ownerId, type: "note" as const, content: `Ticked off “${t.title}”: ${why}` };
      if (opts.touch === false) await db.insert(leadActivity).values(line);
      else await addLeadActivity(line);
    }
    return done.map(t => t.title);
  } catch (err: any) {
    if (opts.strict) throw err;
    console.error(`[automatedTasks] ticking off replied tasks failed for owner ${ownerId}:`, err?.message ?? err);
    return [];
  }
}

// Marks a venue as done in automated_task_runs, so the one-off backfill below
// runs once per venue however often the job wakes.
const REPLIED_BACKFILL_KEY = "system:replied-rule-tasks-backfill";

/** Why the backfill ticked a task off, in the enquiry's own terms. */
export function backfillTickReason(status: string | null | undefined): string {
  const s = String(status ?? "").toLowerCase();
  if (s === "booked" || s === "confirmed" || s === "finished") return "the enquiry is booked";
  if (s === "lost" || s === "cancelled") return "the enquiry is closed";
  return "you'd already replied";
}

/**
 * One-off, for what was left behind before a reply cleared things up (the
 * same work a reply now does, server/venueReply.ts). For each venue, once:
 *  - ticks off the open tasks of its doneWhenReplied rules whose enquiry has
 *    already been answered (a first reply stamped, a reply recorded, moved
 *    off New) or is closed, with one timeline line each that doesn't count
 *    as activity on the enquiry;
 *  - removes "X is waiting for a reply" alerts of those enquiries;
 *  - words old "X replied: …" alerts as "X wrote back: …" (the client wrote);
 *  - removes the open follow-up task of booked, confirmed, finished, lost or
 *    cancelled enquiries (A11 does this live on the next status change).
 * The venue is marked done (REPLIED_BACKFILL_KEY) only after a pass with no
 * errors, so a failed run tries again; a re-run changes nothing new either
 * way. Returns how many tasks were ticked.
 */
export async function backfillRepliedRuleTasks(onlyOwnerId?: number): Promise<number> {
  let ticked = 0;
  try {
    const db = await getDb();
    if (!db) return 0;
    const venues = await db.select({ ownerId: venueSettings.ownerId, rules: venueSettings.automatedTaskRules })
      .from(venueSettings)
      .where(onlyOwnerId != null ? eq(venueSettings.ownerId, onlyOwnerId) : undefined);
    const { FOLLOW_UP_SOURCE, syncFollowUpTask } = await import("./followUpTask");
    // Answered (stamped, or moved off New, which covers closed and confirmed).
    const answered = or(
      isNotNull(leads.firstResponseAt), isNotNull(leads.respondedAt), isNotNull(leads.lastReplyAt),
      ne(leads.status, "new"),
    );
    for (const v of venues) {
      const [done] = await db.select({ id: automatedTaskRuns.id }).from(automatedTaskRuns)
        .where(and(eq(automatedTaskRuns.ownerId, v.ownerId), eq(automatedTaskRuns.ruleKey, REPLIED_BACKFILL_KEY))).limit(1);
      if (done) continue;
      try {
        const keys = parseTaskRules(v.rules).filter(r => r.doneWhenReplied).map(r => r.key);
        if (keys.length > 0) {
          // Leads with an open task from one of those rules, already answered or closed.
          const rows = await db.selectDistinct({ leadId: leads.id, status: leads.status }).from(tasks)
            .innerJoin(automatedTaskRuns, and(
              eq(automatedTaskRuns.taskId, tasks.id), eq(automatedTaskRuns.ownerId, v.ownerId),
              inArray(automatedTaskRuns.ruleKey, keys),
            ))
            .innerJoin(leads, and(eq(leads.id, tasks.linkedLeadId), eq(leads.ownerId, v.ownerId)))
            .where(and(eq(tasks.ownerId, v.ownerId), eq(tasks.completed, false), answered));
          for (const r of rows) {
            ticked += (await completeRepliedRuleTasks(v.ownerId, r.leadId, {
              why: backfillTickReason(r.status), touch: false, strict: true,
            })).length;
          }
        }
        // The bell: nobody is waiting for a reply on an answered enquiry.
        await db.delete(venueNotifications).where(and(
          eq(venueNotifications.ownerId, v.ownerId), eq(venueNotifications.kind, "reply_overdue"),
          inArray(venueNotifications.leadId,
            db.select({ id: leads.id }).from(leads).where(and(eq(leads.ownerId, v.ownerId), answered))),
        ));
        // "Replied" means the venue answered; these say the client wrote.
        await db.update(venueNotifications)
          .set({ title: sql`left(regexp_replace(${venueNotifications.title}, ' replied: ', ' wrote back: '), 255)` })
          .where(and(
            eq(venueNotifications.ownerId, v.ownerId), eq(venueNotifications.kind, "client_replied"),
            like(venueNotifications.title, "% replied: %"),
          ));
        // A booked or closed enquiry has nothing left to follow up.
        const stale = await db.selectDistinct({ leadId: leads.id }).from(tasks)
          .innerJoin(leads, and(eq(leads.id, tasks.linkedLeadId), eq(leads.ownerId, v.ownerId)))
          .where(and(
            eq(tasks.ownerId, v.ownerId), eq(tasks.completed, false), eq(tasks.source, FOLLOW_UP_SOURCE),
            inArray(leads.status, CLOSED_LEAD_STATUSES),
          ));
        for (const r of stale) await syncFollowUpTask(v.ownerId, r.leadId);
      } catch (err: any) {
        // Not marked done: the next daily run tries this venue again.
        console.error(`[automatedTasks] replied backfill failed for owner ${v.ownerId}:`, err?.message ?? err);
        continue;
      }
      await db.insert(automatedTaskRuns).values({ ownerId: v.ownerId, ruleKey: REPLIED_BACKFILL_KEY, subjectKey: "once" }).onConflictDoNothing();
    }
    if (ticked) console.log(`[automatedTasks] replied backfill: ticked off ${ticked} task(s)`);
  } catch (err: any) {
    console.error("[automatedTasks] replied backfill failed:", err?.message ?? err);
  }
  return ticked;
}

export function registerAutomatedTaskJobs() {
  registerJob("automated-tasks:days-before-event", 60 * 60 * 1000, async () => { await sweepDaysBeforeEvent(); });
  // A one-off per venue (see backfillRepliedRuleTasks); checked daily so a
  // run that failed tries again.
  registerJob("automated-tasks:replied-backfill", 24 * 60 * 60 * 1000, async () => { await backfillRepliedRuleTasks(); }, 60_000);
}
