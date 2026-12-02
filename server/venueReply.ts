/**
 * "The venue replied to this enquiry", in one place, whichever way it
 * happened: an email from VenueFlow (email.send), a proposal emailed
 * (proposals.send), a walkthrough confirmation emailed (confirmWalkthrough),
 * moving it off New (leads.updateStatus, bulkUpdateStatus), or "Mark as
 * replied" after a phone call, a text or an email from the venue's own inbox
 * (leads.markReplied). Every route ends in the same state, so nothing keeps
 * saying "waiting for a reply" after the venue has answered.
 *
 * recordVenueReply   the reply itself: the reply stamps, the bell, and rule
 *                    tasks that tick themselves off once you reply.
 * advanceAfterReply  what a reply moves on (email.send and markReplied only):
 *                    New → Contacted, and the follow-up date.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { addLeadActivity, getDb, getLeadById, updateLead } from "./db";
import { leadMessages, leads, venueNotifications, venueSettings } from "../drizzle/schema";
import { followUpAfterReply } from "../shared/followUp";
import { clientWaitingSince } from "../shared/needsReply";
import { VENUE_TZ } from "../shared/automatedTasks";

/** How the venue replied. */
export type ReplyVia = "email" | "proposal" | "walkthrough" | "status" | "phone" | "own_email" | "message" | "in_person";

export type RecordedReply = {
  /** Titles of the rule tasks ticked off ("Reply to enquiry — Kiri Testwell"). */
  ticked: string[];
};

/**
 * Record that the venue replied to this enquiry at `at` (default now):
 *  (a) firstResponseAt and respondedAt are stamped the first time,
 *      lastReplyAt moves forward to `at`, and lastStaffEmailAt moves only
 *      when the client was emailed from VenueFlow (it starts the "client
 *      hasn't replied" emails, which a phone call mustn't);
 *  (b) the enquiry's "X is waiting for a reply" alerts are removed (they were
 *      a to-do, now done) and its "X wrote back" alerts are marked read;
 *  (c) its open tasks from rules that tick off on reply are ticked off.
 * Scoped to the owner. Never throws: the reply itself has already happened.
 */
export async function recordVenueReply(
  ownerId: number,
  leadId: number,
  opts: { via: ReplyVia; at?: Date; emailedClient?: boolean },
): Promise<RecordedReply> {
  const out: RecordedReply = { ticked: [] };
  const at = opts.at ?? new Date();
  // The UTC wall-clock convention drizzle uses for timestamp columns.
  const atSql = sql`${at.toISOString()}::timestamp`;
  try {
    const db = await getDb();
    if (!db) return out;
    const updated = await db.update(leads)
      .set({
        firstResponseAt: sql`COALESCE(${leads.firstResponseAt}, ${atSql})`,
        respondedAt: sql`COALESCE(${leads.respondedAt}, ${atSql})`,
        // GREATEST ignores NULL, so the first reply sets it.
        lastReplyAt: sql`GREATEST(${leads.lastReplyAt}, ${atSql})`,
        ...(opts.emailedClient ? { lastStaffEmailAt: at } : {}),
      })
      .where(and(eq(leads.id, leadId), eq(leads.ownerId, ownerId)))
      .returning({ id: leads.id });
    if (updated.length === 0) return out; // not this owner's enquiry
  } catch (err) {
    console.error(`[venueReply] stamping lead ${leadId} failed (non-fatal):`, err);
    return out;
  }
  try {
    const db = (await getDb())!;
    await db.delete(venueNotifications).where(and(
      eq(venueNotifications.ownerId, ownerId), eq(venueNotifications.leadId, leadId),
      eq(venueNotifications.kind, "reply_overdue"),
    ));
    await db.update(venueNotifications).set({ readAt: new Date() }).where(and(
      eq(venueNotifications.ownerId, ownerId), eq(venueNotifications.leadId, leadId),
      eq(venueNotifications.kind, "client_replied"), isNull(venueNotifications.readAt),
    ));
  } catch (err) {
    console.error(`[venueReply] clearing alerts for lead ${leadId} failed (non-fatal):`, err);
  }
  const { completeRepliedRuleTasks } = await import("./automatedTasks");
  out.ticked = await completeRepliedRuleTasks(ownerId, leadId);
  return out;
}

export type AdvancedLead = {
  status: string;
  followUpDate: Date | null;
  /** It was New and is now Contacted. */
  movedToContacted: boolean;
  /** The follow-up date this reply set, moved or cleared ("unchanged" when left alone). */
  followUp: "set" | "cleared" | "unchanged";
  /** Tasks made by on_status_change rules for Contacted. */
  tasksCreated: number;
};

const nzDay = (d: Date, tz: string) =>
  d.toLocaleDateString("en-NZ", { weekday: "short", day: "numeric", month: "short", timeZone: tz });

/**
 * After a reply (an email to the client from VenueFlow, or Mark as replied):
 *  - a New enquiry moves to Contacted, logged and with its status rules run,
 *    as a status change does;
 *  - the follow-up date: a first reply gets one three days on (noon, venue
 *    time) when `followUp` is on; a date that has arrived moves three days on
 *    (cleared when `followUp` is off); a date still to come stays
 *    (followUpAfterReply in shared/followUp.ts). The follow-up task follows.
 * Returns the enquiry as it now is, or null when it isn't this owner's.
 */
export async function advanceAfterReply(
  ownerId: number,
  leadId: number,
  opts: { followUp: boolean; nowMs?: number },
): Promise<AdvancedLead | null> {
  const lead = await getLeadById(leadId, ownerId);
  if (!lead) return null;
  const nowMs = opts.nowMs ?? Date.now();
  const db = (await getDb())!;
  const [vs] = await db.select({ tz: venueSettings.timezone }).from(venueSettings)
    .where(eq(venueSettings.ownerId, ownerId)).limit(1);
  const tz = vs?.tz || VENUE_TZ;

  const wasNew = lead.status === "new";
  if (wasNew) {
    // Only while it is still New, in one UPDATE: when two replies race (a
    // double click, two tabs), Postgres makes the second wait and re-check,
    // so exactly one moves it, logs it and runs the Contacted rules.
    const now = new Date();
    const moved = await db.update(leads).set({ status: "contacted", updatedAt: now, lastActivityAt: now })
      .where(and(eq(leads.id, leadId), eq(leads.ownerId, ownerId), eq(leads.status, "new")))
      .returning({ id: leads.id });
    if (moved.length === 0) {
      // The other reply did all of this already; report the enquiry as it is.
      const nowLead = await getLeadById(leadId, ownerId);
      return {
        status: nowLead?.status ?? "contacted", followUpDate: nowLead?.followUpDate ?? null,
        movedToContacted: false, followUp: "unchanged", tasksCreated: 0,
      };
    }
  }
  const next = followUpAfterReply(lead, nowMs, { followUp: opts.followUp, tz });
  const followUpDate = next === undefined ? (lead.followUpDate ?? null) : next === null ? null : new Date(next);

  if (next !== undefined) {
    await updateLead(leadId, ownerId, { followUpDate: followUpDate as any });
  }
  if (wasNew || next !== undefined) {
    // Contacted keeps a follow-up task; the date it has now decides when.
    const { trySyncFollowUpTask } = await import("./followUpTask");
    await trySyncFollowUpTask(ownerId, leadId);
  }

  const followText = next === undefined ? "" : next === null
    ? "Follow-up date cleared."
    : `Follow-up set for ${nzDay(new Date(next), tz)}.`;
  if (wasNew) {
    await addLeadActivity({
      leadId, ownerId, type: "status_change",
      content: `Status changed to contacted after your reply.${followText ? ` ${followText}` : ""}`,
    });
  } else if (followText) {
    await addLeadActivity({ leadId, ownerId, type: "note", content: `${followText.replace(/\.$/, "")} after your reply.` });
  }

  let tasksCreated = 0;
  if (wasNew) {
    const { onLeadStatusChanged } = await import("./automatedTasks");
    tasksCreated = await onLeadStatusChanged(ownerId, leadId, "new", "contacted");
  }
  return {
    status: wasNew ? "contacted" : (lead.status ?? ""),
    followUpDate,
    movedToContacted: wasNew,
    followUp: next === undefined ? "unchanged" : next === null ? "cleared" : "set",
    tasksCreated,
  };
}

/** The enquiry's reply fields as the server now has them, for the client to patch its copy. */
export async function replyFields(ownerId: number, leadId: number) {
  const lead = await getLeadById(leadId, ownerId);
  if (!lead) return null;
  return {
    id: lead.id,
    status: lead.status,
    followUpDate: lead.followUpDate ?? null,
    firstResponseAt: lead.firstResponseAt ?? null,
    respondedAt: lead.respondedAt ?? null,
    lastReplyAt: lead.lastReplyAt ?? null,
  };
}

/**
 * Per enquiry with emails: is the client waiting on a reply? direction "in"
 * (with when they wrote) only while the client's latest email is newer than
 * both the venue's latest email and its latest reply by any route
 * (leads.lastReplyAt: Mark as replied after a call, say). Otherwise "out",
 * with when the venue last replied. One rule: clientWaitingSince. Serves
 * inbox.replyStatus (the list, the drawer, the badge) and the weekly email.
 */
export async function replyStatusFor(ownerId: number): Promise<{ leadId: number; direction: "in" | "out"; at: Date }[]> {
  const db = await getDb();
  if (!db) return [];
  // Epoch ms in SQL: timestamps are UTC wall-clock, so this reads them the
  // same whatever the server's own time zone.
  const rows = await db.execute(sql`
    SELECT m."leadId" AS "leadId",
      EXTRACT(EPOCH FROM MAX(m."receivedAt") FILTER (WHERE m."direction" = 'in')) * 1000 AS "lastIn",
      EXTRACT(EPOCH FROM MAX(m."receivedAt") FILTER (WHERE m."direction" <> 'in')) * 1000 AS "lastOut",
      EXTRACT(EPOCH FROM l."lastReplyAt") * 1000 AS "lastReply"
    FROM ${leadMessages} m
    JOIN ${leads} l ON l."id" = m."leadId" AND l."ownerId" = ${ownerId}
    WHERE m."ownerId" = ${ownerId}
    GROUP BY m."leadId", l."lastReplyAt"
  `);
  const list = (Array.isArray(rows) ? rows : (rows as any).rows ?? []) as { leadId: number; lastIn: unknown; lastOut: unknown; lastReply: unknown }[];
  const ms = (v: unknown) => (v == null ? null : Number(v));
  return list.map(r => {
    const lastInAt = ms(r.lastIn), lastOutAt = ms(r.lastOut), lastReplyAt = ms(r.lastReply);
    const waiting = clientWaitingSince({ lastInAt, lastOutAt, lastReplyAt });
    const at = waiting ?? new Date(Math.max(lastOutAt ?? 0, lastReplyAt ?? 0, lastInAt ?? 0));
    return { leadId: Number(r.leadId), direction: waiting ? "in" as const : "out" as const, at };
  });
}
