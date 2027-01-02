import { and, desc, eq, gte, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  InsertUser, users,
  venueSettings, VenueSettings,
  eventSpaces,
  contacts, InsertContact,
  leads, InsertLead,
  proposals, InsertProposal,
  bookings, InsertBooking,
  leadActivity,
} from "../drizzle/schema";
import { ENV } from "./_core/env";
import { withoutMailPasswords } from "./mailPasswords";
import { PARTIAL_LEAD_NOTE } from "@shared/leadConstants";
import { sameEnquiryName } from "@shared/enquiryRules";
import { PARTIAL_PING_CAP_MS, PARTIAL_PING_MIN_GAP_MS } from "@shared/enquiryTiming";

let _db: ReturnType<typeof drizzle> | null = null;
let _pool: Pool | null = null;

/** The database, or a transaction on it: helpers that take one run inside the caller's transaction. */
export type DbOrTx = ReturnType<typeof drizzle> | Parameters<Parameters<ReturnType<typeof drizzle>["transaction"]>[0]>[0];

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      // Own the Pool explicitly so we can attach an 'error' handler. Without
      // one, when the managed Postgres restarts/does maintenance an idle
      // client emits 'error', pg re-emits it as an uncaught exception, and the
      // single web instance crash-loops. With the handler it's just logged and
      // the pool transparently reconnects on the next query.
      _pool = new Pool({ connectionString: process.env.DATABASE_URL });
      _pool.on("error", (err) => {
        console.error("[Database] idle client error (recovered):", err?.message ?? err);
      });
      _db = drizzle(_pool);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
      _pool = null;
    }
  }
  return _db;
}

/** Lightweight liveness check for /healthz — returns false instead of throwing
 *  so a DB outage surfaces as an unhealthy instance rather than a crash. */
export async function pingDb(): Promise<boolean> {
  try {
    const db = await getDb();
    if (!db) return false;
    await db.execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}

// ─── Users ────────────────────────────────────────────────────────────────────
export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) { console.warn("[Database] Cannot upsert user: database not available"); return; }
  try {
    const values: InsertUser = { openId: user.openId };
    const updateSet: Record<string, unknown> = {};
    const textFields = ["name", "email", "loginMethod"] as const;
    for (const field of textFields) {
      const value = user[field];
      if (value === undefined) continue;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    }
    if (user.lastSignedIn !== undefined) { values.lastSignedIn = user.lastSignedIn; updateSet.lastSignedIn = user.lastSignedIn; }
    if (user.role !== undefined) { values.role = user.role; updateSet.role = user.role; }
    else if (user.openId === ENV.ownerOpenId) { values.role = "admin"; updateSet.role = "admin"; }
    if (!values.lastSignedIn) values.lastSignedIn = new Date();
    if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();
    await db.insert(users).values(values).onConflictDoUpdate({ target: users.openId, set: updateSet });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result[0] ?? undefined;
}

// ─── Venue Settings ───────────────────────────────────────────────────────────
export async function getVenueSettings(ownerId: number) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ownerId)).limit(1);
  if (!result[0]) return null;
  // This row is returned to the browser (venue.get / getOwn / update): the
  // mailbox passwords never leave the server, only whether each is saved.
  // Mail is sent and polled with server/mailPasswords.ts mailPassword().
  return withoutMailPasswords(result[0]);
}

/** The stored (sealed, or older plain) mailbox passwords, for re-sealing. Server only. */
export async function getStoredMailPasswords(ownerId: number) {
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select({ smtpPass: venueSettings.smtpPass, imapPass: venueSettings.imapPass })
    .from(venueSettings).where(eq(venueSettings.ownerId, ownerId)).limit(1);
  return row ?? null;
}

export async function upsertVenueSettings(ownerId: number, data: Partial<Omit<VenueSettings, "id" | "ownerId" | "createdAt" | "updatedAt">>) {
  const db = await getDb();
  if (!db) return null;
  const existing = await getVenueSettings(ownerId);
  if (existing) {
    // Nothing to save (e.g. a save of only settings no longer taken, such as
    // the removed Now Book It widget's): leave the row as it is.
    if (Object.values(data).some(v => v !== undefined)) {
      await db.update(venueSettings).set(data).where(eq(venueSettings.ownerId, ownerId));
    }
  } else {
    const slug = data.slug ?? await unusedVenueSlug(`venue-${ownerId}`, ownerId);
    await db.insert(venueSettings).values({ ownerId, name: "My Venue", ...data, slug });
  }
  return getVenueSettings(ownerId);
}

/** `base`, or `base-2`, `base-3`… if another venue has it: a new settings row
 *  must not share a slug (its /enquire/<slug> link) with another venue. */
export async function unusedVenueSlug(base: string, ownerId: number): Promise<string> {
  const db = await getDb();
  if (!db) return base;
  let slug = base;
  for (let n = 2; n < 1000; n++) {
    const [clash] = await db.select({ ownerId: venueSettings.ownerId }).from(venueSettings)
      .where(and(eq(venueSettings.slug, slug), ne(venueSettings.ownerId, ownerId))).limit(1);
    if (!clash) break;
    slug = `${base}-${n}`;
  }
  return slug;
}

// ─── Event Spaces ─────────────────────────────────────────────────────────────
export async function getEventSpaces(ownerId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(eventSpaces).where(and(eq(eventSpaces.ownerId, ownerId), eq(eventSpaces.isActive, true)));
}

export async function createEventSpace(data: { ownerId: number; name: string; description?: string; minCapacity?: number; maxCapacity?: number; minSpend?: number; minSpendWeekend?: number; packagesFromPp?: number; showPricingOnForm?: boolean; color?: string }) {
  const db = await getDb();
  if (!db) return null;
  await db.insert(eventSpaces).values({
    ownerId: data.ownerId,
    name: data.name,
    description: data.description,
    minCapacity: data.minCapacity,
    maxCapacity: data.maxCapacity,
    minSpend: data.minSpend?.toString() as any,
    minSpendWeekend: data.minSpendWeekend?.toString() as any,
    packagesFromPp: data.packagesFromPp?.toString() as any,
    showPricingOnForm: data.showPricingOnForm ?? false,
    color: data.color ?? null,
  });
  const result = await db.select().from(eventSpaces).where(eq(eventSpaces.ownerId, data.ownerId)).orderBy(desc(eventSpaces.id)).limit(1);
  return result[0] ?? null;
}

// ─── Contacts ─────────────────────────────────────────────────────────────────
export async function getContacts(ownerId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(contacts).where(eq(contacts.ownerId, ownerId)).orderBy(desc(contacts.createdAt));
}

export async function getContactById(id: number, ownerId: number) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.ownerId, ownerId)))
    .limit(1);
  return result[0] ?? null;
}

export async function createContact(data: InsertContact) {
  const db = await getDb();
  if (!db) return null;
  await db.insert(contacts).values(data);
  const result = await db.select().from(contacts).where(and(eq(contacts.ownerId, data.ownerId), eq(contacts.email, data.email))).limit(1);
  return result[0] ?? null;
}

// ─── Leads ────────────────────────────────────────────────────────────────────
export async function getLeads(ownerId: number, status?: string) {
  const db = await getDb();
  if (!db) return [];
  // Synthetic pings (manual deploy/migration verification — see
  // routers.ts leads.submit) use source 'healthcheck' specifically so they
  // never show up as a real, unread enquiry in anyone's dashboard.
  const conditions = [eq(leads.ownerId, ownerId), ne(leads.source, 'healthcheck')];
  if (status) conditions.push(eq(leads.status, status as any));
  return db.select().from(leads).where(and(...conditions)).orderBy(desc(leads.createdAt));
}

// All lead read/write helpers below require ownerId to prevent cross-tenant
// IDOR — a logged-in user must never be able to read or mutate another
// venue's lead by guessing an ID. Callers in routers.ts pass ctx.user.id.
export async function getLeadById(id: number, ownerId: number) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(leads)
    .where(and(eq(leads.id, id), eq(leads.ownerId, ownerId)))
    .limit(1);
  return result[0] ?? null;
}

export async function createLead(data: InsertLead, tx?: DbOrTx) {
  const db = tx ?? await getDb();
  if (!db) return null;
  // RETURNING, not a re-select by email: a returning client (or a manual
  // lead with a blank email) shares that email with other rows, and the
  // re-select could hand back a different lead.
  const [row] = await db.insert(leads).values(data).returning();
  return row ?? null;
}

export async function updateLeadStatus(id: number, ownerId: number, status: string, internalNotes?: string) {
  const db = await getDb();
  if (!db) return;
  const now = new Date();
  const updateData: Record<string, any> = { status, updatedAt: now, lastActivityAt: now };
  if (internalNotes !== undefined) updateData.internalNotes = internalNotes;
  await db.update(leads).set(updateData)
    .where(and(eq(leads.id, id), eq(leads.ownerId, ownerId)));
  // A booked, finished, lost or cancelled enquiry has no follow-up left, so
  // its follow-up task goes; moved back to an open status, it comes back.
  const { trySyncFollowUpTask } = await import("./followUpTask");
  await trySyncFollowUpTask(ownerId, id);
}

export async function updateLead(id: number, ownerId: number, data: Partial<InsertLead>) {
  const db = await getDb();
  if (!db) return;
  await db.update(leads).set({ updatedAt: new Date(), ...data })
    .where(and(eq(leads.id, id), eq(leads.ownerId, ownerId)));
}

/**
 * Finish a lead the public form saved at step 1 (startCapture), only while it
 * is still that untouched partial: status "new" with the Partial note. One
 * conditional UPDATE, so when several requests race to finish the same
 * partial exactly one gets the row back. Postgres makes a second UPDATE of
 * the row wait for the first to commit, then re-checks the WHERE, which no
 * longer matches once the note is cleared. The rest get null. The note is
 * cleared here (or replaced by `opts.internalNotes`, the possible-spam
 * note); a staff note written meanwhile also stops the match, and is left
 * alone.
 */
export async function completePartialLead(id: number, ownerId: number, data: Partial<InsertLead>, opts: { internalNotes?: string | null } = {}, tx?: DbOrTx) {
  const db = tx ?? await getDb();
  if (!db) return null;
  const [row] = await db.update(leads).set({ updatedAt: new Date(), ...data, internalNotes: opts.internalNotes ?? null })
    .where(and(
      eq(leads.id, id), eq(leads.ownerId, ownerId),
      eq(leads.status, "new"), eq(leads.internalNotes, PARTIAL_LEAD_NOTE),
    ))
    .returning();
  return row ?? null;
}

/**
 * The visitor went BACK on the form and changed their step-1 details
 * (usually a mistyped email): put the new ones on the lead this page saved,
 * instead of leaving it behind as an Unfinished enquiry next to a second one.
 * Only while it is still the untouched partial, and with the same email or
 * the same name; null otherwise (finished, staff have worked on it, or a new
 * name with a new email: someone else on a shared device, who gets their own
 * lead). createdAt, partialSeenAt and the ad attribution stay
 * as they were. The details replaced go on the lead's timeline, so nothing
 * typed is lost.
 */
export async function updatePartialLeadContact(
  id: number,
  ownerId: number,
  data: Pick<InsertLead, "firstName" | "lastName" | "email" | "phone" | "company" | "contactId">,
) {
  const db = await getDb();
  if (!db) return null;
  return db.transaction(async (tx) => {
    const [before] = await tx.select({
      firstName: leads.firstName, lastName: leads.lastName, email: leads.email, phone: leads.phone, company: leads.company,
    }).from(leads)
      .where(and(eq(leads.id, id), eq(leads.ownerId, ownerId), eq(leads.status, "new"), eq(leads.internalNotes, PARTIAL_LEAD_NOTE)))
      .limit(1).for("update");
    const sameEmail = (before?.email ?? "").trim().toLowerCase() === (data.email ?? "").trim().toLowerCase();
    if (!before || !(sameEmail || sameEnquiryName(before, data))) return null;
    const [row] = await tx.update(leads).set({
      firstName: data.firstName,
      lastName: data.lastName ?? null,
      email: data.email,
      phone: data.phone ?? null,
      company: data.company ?? null,
      contactId: data.contactId ?? null,
      updatedAt: new Date(),
    })
      .where(and(
        eq(leads.id, id), eq(leads.ownerId, ownerId),
        eq(leads.status, "new"), eq(leads.internalNotes, PARTIAL_LEAD_NOTE),
      ))
      .returning();
    if (!row) return null;
    const was = [
      (before.email ?? "") !== (row.email ?? "") && `email ${before.email || "(none)"}`,
      (before.phone ?? "") !== (row.phone ?? "") && `phone ${before.phone || "(none)"}`,
      (before.company ?? "") !== (row.company ?? "") && `company ${before.company || "(none)"}`,
      ((before.firstName ?? "") !== (row.firstName ?? "") || (before.lastName ?? "") !== (row.lastName ?? "")) && `name ${[before.firstName, before.lastName].filter(Boolean).join(" ")}`,
    ].filter(Boolean);
    // Straight onto the timeline: not a staff touch, so the lead stays an untouched partial.
    if (was.length) {
      await tx.insert(leadActivity).values({ leadId: id, ownerId, type: "note", content: `Step 1 of the website form was changed before it was sent. Before the change: ${was.join(", ")}.` });
    }
    return row;
  });
}

/**
 * The step-2 "still here" ping (leads.touchPartial): stamp partialSeenAt on
 * a lead that is still the untouched partial, within PARTIAL_PING_CAP_MS of
 * step 1 and at least PARTIAL_PING_MIN_GAP_MS after the last stamp kept
 * (acceptsPartialPing). `alive` is whether the lead is still worth pinging:
 * true also when this ping came too soon to keep. Never touches updatedAt,
 * lastActivityAt or the note.
 */
export async function touchPartialLead(id: number, ownerId: number, now: Date = new Date()): Promise<{ alive: boolean; kept: boolean }> {
  const db = await getDb();
  if (!db) return { alive: false, kept: false };
  const stillOpen = and(
    eq(leads.id, id), eq(leads.ownerId, ownerId),
    eq(leads.status, "new"), eq(leads.internalNotes, PARTIAL_LEAD_NOTE),
    gte(leads.createdAt, new Date(now.getTime() - PARTIAL_PING_CAP_MS)),
  );
  const kept = await db.update(leads).set({ partialSeenAt: now })
    .where(and(stillOpen, or(isNull(leads.partialSeenAt), lte(leads.partialSeenAt, new Date(now.getTime() - PARTIAL_PING_MIN_GAP_MS)))))
    .returning({ id: leads.id });
  if (kept.length) return { alive: true, kept: true };
  const [open] = await db.select({ id: leads.id }).from(leads).where(stillOpen).limit(1);
  return { alive: !!open, kept: false };
}

/**
 * Mark a lead lost, recording why. Safe for other features to call (e.g. a
 * client declining a proposal): `reason` should be one of LOST_REASONS' keys
 * (shared/lostReasons.ts); free text is kept as "other" with the text in the
 * note. Cancels any live booking for the lead, as a manual status change
 * does, and logs one activity entry unless `logActivity: false` (when the
 * caller writes its own). Returns false if the lead isn't this owner's.
 */
export async function markLeadLost(
  ownerId: number,
  leadId: number,
  reason?: string | null,
  note?: string | null,
  opts: { logActivity?: boolean } = {},
): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const lead = await getLeadById(leadId, ownerId);
  if (!lead) return false;
  const { isLostReason, lostReasonLabel } = await import("../shared/lostReasons");
  let key: string | null = null;
  let noteText = note?.trim() || null;
  if (reason && isLostReason(reason)) key = reason;
  else if (reason?.trim()) { key = "other"; noteText = [reason.trim(), noteText].filter(Boolean).join(" — "); }
  await db.update(leads)
    .set({ status: "lost", lostReason: key, lostReasonNote: noteText, updatedAt: new Date() })
    .where(and(eq(leads.id, leadId), eq(leads.ownerId, ownerId)));
  { const { trySyncFollowUpTask } = await import("./followUpTask"); await trySyncFollowUpTask(ownerId, leadId); }
  if (["booked", "confirmed", "finished"].includes(lead.status ?? "")) {
    await db.update(bookings).set({ status: "cancelled" })
      .where(and(eq(bookings.leadId, leadId), eq(bookings.ownerId, ownerId), ne(bookings.status, "cancelled")));
    // A cancelled event no longer double-books anything.
    await (await import("./doubleBookings")).reconcileClashFlags(ownerId);
  }
  if (lead.status === "tentative") {
    // Leaving "tentative" ends the date hold (server/holds.ts).
    const { clearHoldFields } = await import("./holds");
    await clearHoldFields(ownerId, [leadId]);
  }
  if (opts.logActivity !== false) {
    const label = lostReasonLabel(key);
    await addLeadActivity({
      leadId, ownerId, type: "status_change",
      content: `Status changed to lost${label ? ` — ${label}` : ""}${noteText ? `: ${noteText}` : ""}`,
    });
  }
  return true;
}

/**
 * Record that something happened on a lead: bumps lastActivityAt (drives
 * "gone quiet") and updatedAt, and — when the venue replied (outbound email,
 * call, status change) — stamps respondedAt the first time (drives "needs
 * reply"). addLeadActivity calls this; call it directly for changes that don't
 * log an activity row.
 */
export async function touchLead(leadId: number, ownerId: number, opts: { replied?: boolean } = {}) {
  const db = await getDb();
  if (!db) return;
  const now = new Date();
  const set: Record<string, any> = { lastActivityAt: now, updatedAt: now };
  // Same UTC wall-clock convention drizzle uses for Date values.
  if (opts.replied) set.respondedAt = sql`COALESCE(${leads.respondedAt}, ${now.toISOString()}::timestamp)`;
  await db.update(leads).set(set).where(and(eq(leads.id, leadId), eq(leads.ownerId, ownerId)));
}

// ─── Lead Activity ────────────────────────────────────────────────────────────
export async function getLeadActivity(leadId: number, ownerId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(leadActivity)
    .where(and(eq(leadActivity.leadId, leadId), eq(leadActivity.ownerId, ownerId)))
    .orderBy(desc(leadActivity.createdAt));
}

// Activity types that mean the venue has replied to the enquirer.
const REPLY_ACTIVITY_TYPES = new Set(["email", "call", "status_change", "proposal_sent", "booking_created"]);

export async function addLeadActivity(
  data: { leadId: number; ownerId: number; type: "note" | "status_change" | "proposal_sent" | "email" | "call" | "booking_created"; content?: string },
  // countsAsReply: override for automatic messages (e.g. the enquiry
  // auto-reply is an email, but nobody at the venue has replied yet).
  opts: { countsAsReply?: boolean } = {},
) {
  const db = await getDb();
  if (!db) return;
  await db.insert(leadActivity).values(data);
  await touchLead(data.leadId, data.ownerId, { replied: opts.countsAsReply ?? REPLY_ACTIVITY_TYPES.has(data.type) });
}

// ─── Proposals ────────────────────────────────────────────────────────────────
export async function getProposals(ownerId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(proposals).where(eq(proposals.ownerId, ownerId)).orderBy(desc(proposals.createdAt));
}

// Proposal helpers are owner-scoped (except the public-token lookup which is
// the auth itself). Callers in routers.ts MUST pass ctx.user.id — or, for
// flows initiated by a public token, must pass the proposal's own ownerId.
export async function getProposalById(id: number, ownerId: number) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(proposals)
    .where(and(eq(proposals.id, id), eq(proposals.ownerId, ownerId)))
    .limit(1);
  return result[0] ?? null;
}

export async function getProposalByToken(token: string) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(proposals).where(eq(proposals.publicToken, token)).limit(1);
  return result[0] ?? null;
}

export async function getProposalsByLead(leadId: number, ownerId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(proposals)
    .where(and(eq(proposals.leadId, leadId), eq(proposals.ownerId, ownerId)))
    .orderBy(desc(proposals.createdAt));
}

export async function createProposal(data: InsertProposal) {
  const db = await getDb();
  if (!db) return null;
  await db.insert(proposals).values(data);
  const result = await db.select().from(proposals).where(eq(proposals.publicToken, data.publicToken)).limit(1);
  return result[0] ?? null;
}

export async function updateProposal(id: number, ownerId: number, data: Partial<InsertProposal>) {
  const db = await getDb();
  if (!db) return;
  await db.update(proposals).set(data)
    .where(and(eq(proposals.id, id), eq(proposals.ownerId, ownerId)));
}

// ─── Bookings ─────────────────────────────────────────────────────────────────
// Auto-mark confirmed events as 'finished' once the event date is more than
// 1 day in the past. Checked on list/byMonth fetches, but at most every few
// minutes per venue: the dashboard fetches bookings several times per render
// and every 30s, and each check was an UPDATE. A day's resolution doesn't
// need more.
const AUTO_FINISH_EVERY_MS = 5 * 60 * 1000;
const autoFinishLastRun = new Map<number, number>();
async function autoFinishPastBookings(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, ownerId: number) {
  const now = Date.now();
  if (!process.env.VITEST && now - (autoFinishLastRun.get(ownerId) ?? 0) < AUTO_FINISH_EVERY_MS) return;
  autoFinishLastRun.set(ownerId, now);
  try {
    // Flip confirmed → finished once the event's effective end (eventEndDate
    // when set, else eventDate) is more than 24 h in the past. Multi-day
    // events stay 'confirmed' until their end date passes.
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await db.update(bookings)
      .set({ status: 'finished' })
      .where(and(
        eq(bookings.ownerId, ownerId),
        eq(bookings.status, 'confirmed'),
        or(
          and(isNull(bookings.eventEndDate), lt(bookings.eventDate, cutoff)),
          lt(bookings.eventEndDate, cutoff),
        ),
      ));
  } catch (e) {
    console.warn('[autoFinishPastBookings] failed:', e);
  }
}

export async function getBookings(ownerId: number) {
  const db = await getDb();
  if (!db) return [];
  await autoFinishPastBookings(db, ownerId);
  return db.select().from(bookings).where(eq(bookings.ownerId, ownerId)).orderBy(desc(bookings.eventDate));
}

export async function getBookingsByMonth(ownerId: number, year: number, month: number) {
  const db = await getDb();
  if (!db) return [];
  await autoFinishPastBookings(db, ownerId);
  const start = new Date(year, month - 1, 1);
  const end = new Date(year, month, 0, 23, 59, 59);
  return db.select().from(bookings).where(
    and(eq(bookings.ownerId, ownerId), gte(bookings.eventDate, start), lte(bookings.eventDate, end))
  );
}

export async function createBooking(data: InsertBooking) {
  const db = await getDb();
  if (!db) return null;
  await db.insert(bookings).values(data);
  const result = await db.select().from(bookings)
    .where(and(eq(bookings.ownerId, data.ownerId), eq(bookings.email, data.email)))
    .orderBy(desc(bookings.createdAt)).limit(1);
  return result[0] ?? null;
}

/** A confirmed event needs its date: a booking made without one used "now",
 *  and the auto-finish above closed it the next day (audit F-20). */
export const EVENT_DATE_REQUIRED = "Add the event date before confirming this enquiry.";

/**
 * The event to bring back when a cancelled/lost enquiry is confirmed again
 * (audit F-20): its most recent cancelled booking, but only when it has no
 * live one. Null when there's nothing to restore.
 */
export async function cancelledBookingForLead(leadId: number, ownerId: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(bookings)
    .where(and(eq(bookings.leadId, leadId), eq(bookings.ownerId, ownerId)))
    .orderBy(desc(bookings.id));
  if (rows.some(b => b.status !== 'cancelled')) return null;
  return rows[0] ?? null;
}

/** Date-clash query for bringing a cancelled booking back on its own date and space. */
export function restoreClashQuery(b: { id: number; leadId: number | null; eventDate: Date; eventEndDate: Date | null; spaceName: string | null }) {
  return { start: b.eventDate, end: b.eventEndDate, spaceName: b.spaceName, excludeLeadId: b.leadId, excludeBookingId: b.id };
}

/** Un-cancel a booking (callers run the date-clash check first). */
export async function restoreCancelledBooking(id: number, ownerId: number, status: 'confirmed' | 'finished' = 'confirmed') {
  const db = await getDb();
  if (!db) return;
  await db.update(bookings).set({ status, updatedAt: new Date() })
    .where(and(eq(bookings.id, id), eq(bookings.ownerId, ownerId), eq(bookings.status, 'cancelled')));
}

// ─── Dashboard Stats ──────────────────────────────────────────────────────────
export async function getDashboardStats(ownerId: number) {
  const db = await getDb();
  if (!db) return { newLeads: 0, totalLeads: 0, proposalsSent: 0, bookingsThisMonth: 0, revenueThisMonth: 0, bookingsMissingTotal: 0, overdueFollowUps: 0, needsFollowUp: 0, upcomingEvents: 0, overdueTasks: 0, depositsDue: 0, conversionRate: 0, totalRevenueAllTime: 0, pendingPayments: 0 };
  const { tasks, bookings: bookingsTable, payments } = await import('../drizzle/schema');
  const allLeads = await db.select().from(leads).where(and(eq(leads.ownerId, ownerId), ne(leads.source, 'healthcheck')));
  // The pipeline's "won" statuses. 'booked' was renamed to 'confirmed' app-wide
  // (and 'finished' follows it), but these tiles still tested only the retired
  // name — so every confirmed event kept counting as an active enquiry, the
  // conversion rate was pinned at 0% and confirmed leads never appeared in
  // "upcoming events". Keep 'booked' for any historical rows.
  const WON = ['booked', 'confirmed', 'finished'];
  const CLOSED = [...WON, 'lost', 'cancelled'];
  // OPEN enquiries (the "Open Enquiries" tile): any lead not yet won/lost/cancelled.
  // NEW / OPEN / FOLLOW-UP are defined once in shared/needsToday.ts.
  const newLeads = allLeads.filter(l => !CLOSED.includes(l.status ?? '')).length;
  const now = new Date();
  const { leadDatePassed } = await import('../shared/followUp');
  const overdueFollowUps = allLeads.filter(l =>
    l.followUpDate &&
    new Date(l.followUpDate) <= now &&
    !CLOSED.includes(l.status ?? '') &&
    !leadDatePassed(l, now.getTime())
  ).length;
  // Broader "needs a follow-up" count: overdue follow-ups PLUS active leads that
  // have gone idle in their status (shared rule, so the list and this agree).
  const { leadNeedsFollowUp } = await import('../shared/followUp');
  const needsFollowUp = allLeads.filter(l => leadNeedsFollowUp(l, now.getTime())).length;
  const allProposals = await db.select().from(proposals).where(eq(proposals.ownerId, ownerId));
  const proposalsSent = allProposals.filter(p => ['sent', 'viewed', 'accepted'].includes(p.status)).length;
  const monthBookings = await getBookingsByMonth(ownerId, now.getFullYear(), now.getMonth() + 1);
  // Revenue only counts bookings that are going ahead, and only what has a
  // total. Bookings without a total are counted separately so the Overview can
  // say "3 bookings have no total" instead of quietly showing $0.
  const { isImportedBooking } = await import('../shared/conversion');
  const monthLive = monthBookings.filter(b => b.status !== 'cancelled');
  const revenueThisMonth = monthLive.reduce((sum, b) => sum + Number(b.totalNzd ?? 0), 0);
  // NowBookIt table reservations never carry a total — they aren't events to price.
  const bookingsMissingTotal = monthLive.filter(b => !isImportedBooking(b) && !(Number(b.totalNzd ?? 0) > 0)).length;
  // Upcoming events (next 30 days) — bookings table + booked leads
  const in30 = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const allBookings = await db.select().from(bookingsTable).where(eq(bookingsTable.ownerId, ownerId));
  const upcomingBookings = allBookings.filter(b => b.eventDate && new Date(b.eventDate) >= now && new Date(b.eventDate) <= in30 && b.status !== 'cancelled');
  // A confirmed lead normally has a bookings row too (ensureForLead) — don't
  // count the same event twice.
  const bookedLeadIds = new Set(upcomingBookings.map(b => b.leadId).filter((id): id is number => id != null));
  const upcomingFromLeads = allLeads.filter(l =>
    WON.includes(l.status ?? '') && !bookedLeadIds.has(l.id) &&
    l.eventDate && new Date(l.eventDate) >= now && new Date(l.eventDate) <= in30
  ).length;
  const upcomingEvents = upcomingBookings.length + upcomingFromLeads;
  // Overdue tasks
  const allTasks = await db.select().from(tasks).where(eq(tasks.ownerId, ownerId));
  // The Tasks tab's Overdue rule: due before today (venue's zone), not earlier today.
  const { taskOverdueBefore, isTaskOverdue } = await import('../shared/taskFields');
  const [tzRow] = await db.select({ tz: venueSettings.timezone }).from(venueSettings).where(eq(venueSettings.ownerId, ownerId)).limit(1);
  const overdueBefore = taskOverdueBefore(tzRow?.tz, now.getTime());
  const overdueTasks = allTasks.filter(t => isTaskOverdue(t, overdueBefore)).length;
  // Conversion rate: of the last 12 months' real enquiries (NZ calendar), how
  // many are won now — the shared definition Reports and the weekly email use.
  const { conversionHeadline } = await import('./conversionReport');
  const conversionRate = (await conversionHeadline(ownerId))?.rate ?? 0;
  // Total revenue all time
  const totalRevenueAllTime = allBookings.filter(b => b.status === 'confirmed' || b.status === 'finished').reduce((s, b) => s + Number(b.totalNzd ?? 0), 0);
  // Pending payments (bookings with outstanding balance)
  const allPayments = await db.select().from(payments).where(eq(payments.ownerId, ownerId));
  const paidByBooking: Record<number, number> = {};
  // Net paid = payments minus refunds, matches payments.summary route.
  allPayments.forEach(p => {
    const sign = p.type === 'refund' ? -1 : 1;
    paidByBooking[p.bookingId] = (paidByBooking[p.bookingId] ?? 0) + sign * Number(p.amount);
  });
  const { covers } = await import('../shared/paymentMath');
  // A booking is "pending" when it has a real total that the net paid doesn't
  // yet cover (epsilon-tolerant so a float sum doesn't read as a 1-cent debt).
  const pendingPayments = allBookings.filter(b => {
    if (b.status !== 'confirmed' && b.status !== 'finished') return false;
    const total = Number(b.totalNzd ?? 0);
    return total > 0 && !covers(paidByBooking[b.id] ?? 0, total);
  }).length;
  // Confirmed upcoming events whose deposit is required and unpaid: the same rule as
  // the Payments board and the Overview's "Needs you today" card (shared/needsToday.ts).
  const depositsDue = await (await import('./needsAttention')).countDepositsDue(ownerId, now);
  return {
    newLeads,
    totalLeads: allLeads.length,
    proposalsSent,
    bookingsThisMonth: monthLive.length,
    revenueThisMonth,
    bookingsMissingTotal,
    overdueFollowUps,
    needsFollowUp,
    upcomingEvents,
    overdueTasks,
    depositsDue,
    conversionRate,
    totalRevenueAllTime,
    pendingPayments,
  };
}

/**
 * When a deposit-type payment is recorded and the booking has no deposit
 * amount (null or 0), the payment defines the deposit: set depositNzd to the
 * deposit-type total paid. Skipped when the venue marked the booking as not
 * needing a deposit, and never overwrites an amount the venue already set.
 */
export async function adoptRecordedDepositAmount(bookingId: number, ownerId: number) {
  const { bookings, payments } = await import('../drizzle/schema');
  const { eq, and } = await import('drizzle-orm');
  const db = await getDb();
  if (!db) return;
  const [booking] = await db.select({ depositNzd: bookings.depositNzd, depositRequired: bookings.depositRequired })
    .from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId)));
  if (!booking || booking.depositRequired === false) return;
  if (Number(booking.depositNzd ?? 0) > 0) return;
  const pmts = await db.select({ amount: payments.amount, type: payments.type }).from(payments)
    .where(and(eq(payments.bookingId, bookingId), eq(payments.ownerId, ownerId)));
  const { depositPaidAmount } = await import('../shared/paymentMath');
  const paid = depositPaidAmount(pmts);
  if (paid <= 0) return;
  await db.update(bookings).set({ depositNzd: paid.toFixed(2) })
    .where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId)));
}

// Recalculates and persists `bookings.depositPaid` based on net payments
// (sum minus refunds) vs the booking's deposit amount. Called whenever
// payments are added or removed so the deposit badge stays in sync without
// the user having to tick a checkbox manually.
/**
 * Keep bookings.depositPaid in step with deposit-type payments.
 *
 * Upgrade-only by default: recording money can tick the deposit paid but never
 * untick it. It used to recompute both ways on every add, so recording a FINAL
 * payment on a booking whose deposit had been ticked by hand (no deposit-type
 * payment row) silently flipped the deposit back to unpaid. Pass
 * allowDowngrade when a deposit payment itself was removed.
 */
export async function syncDepositPaidFlag(bookingId: number, ownerId: number, opts: { allowDowngrade?: boolean } = {}) {
  try {
    const { getDb } = await import('./db');
    const { bookings, payments } = await import('../drizzle/schema');
    const { eq, and } = await import('drizzle-orm');
    const db = await getDb();
    if (!db) return;
    const [booking] = await db.select().from(bookings)
      .where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId)));
    if (!booking) return;
    const pmts = await db.select().from(payments)
      .where(and(eq(payments.bookingId, bookingId), eq(payments.ownerId, ownerId)));
    const { depositPaidAmount, covers } = await import('../shared/paymentMath');
    const depositAmount = Number(booking.depositNzd ?? 0);
    // If the venue has marked this booking as not requiring a deposit,
    // skip the auto-sync entirely — the flag is meaningless and the UI
    // shows "Not required" anyway.
    if ((booking as any).depositRequired === false) return;
    // Only deposit-type payments count toward the deposit. Summing every
    // payment type here meant a large food/drinks payment (e.g. a balance
    // reconciled from Xero) could exceed the deposit amount and falsely flip
    // this flag even when no deposit was ever taken.
    const shouldBePaid = covers(depositPaidAmount(pmts), depositAmount);
    if (!shouldBePaid && !opts.allowDowngrade) return;
    if (Boolean(booking.depositPaid) !== shouldBePaid) {
      await db.update(bookings)
        .set({ depositPaid: shouldBePaid })
        .where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId)));
    }
  } catch (err) {
    console.error('[syncDepositPaidFlag] failed', err);
  }
}
