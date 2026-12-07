/**
 * Make Now Book It match what VenueFlow wants for one event.
 *
 * planNbi (plan.ts) says what should be there; nbi_links says what was sent.
 * This works out the smallest set of calls and makes them, or in Preview
 * only (and whenever NBI_WRITES_DISABLED=true) only reads from Now Book It
 * and logs each change as "Would …". The client used in Preview is read-only,
 * so even a mistake here can't write.
 *
 * Safety rules (design.md D3-D6, verify-code.md, verify-docs.md):
 * - A pending link row is written before a create is sent. If the answer is
 *   lost, the next run lists that day's bookings and adopts the one whose
 *   notes carry our "VF#" reference before it ever sends another create.
 *   The partial unique index on (owner, event, area) stops two workers
 *   creating the same booking.
 * - A date change PATCHes the booking; Now Book It answers with a new id,
 *   which is stored (the old one is kept in previousReservationIds). If Now
 *   Book It refuses the move, the new day is booked first and the old one
 *   cancelled after (the old day is no longer the event's), with an alert.
 * - A change of area is a PATCH; if Now Book It refuses, the new area is
 *   booked first and the old one cancelled only after that worked.
 * - Every PATCH that re-runs table allocation sends includeDiaryOnlyTables.
 * - Cancel only when the plan says so (event cancelled or deleted), or for an
 *   area the event no longer uses when every space was worked out.
 * - A booking cancelled in Now Book It's diary is never sent again until the
 *   owner presses "Send again"; one Now Book It refused isn't retried until
 *   the event changes or the owner presses "Send now".
 * - 401/403 from the reservation API pauses the connection with one alert.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, getVenueSettings } from "../db";
import {
  bookings, contacts, eventSpaces, leads, nbiAreaMappings, nbiConnections, nbiLinks, runsheets,
  type NbiConnection, type NbiLink,
} from "../../drizzle/schema";
import {
  addDaysYmd, chooseSlot, dayLabel, hashFields, localStamp, makeRefToken, notesWithRef, NOTES_MAX, planNbi, rangeLabel, readAreaHolds, safeTz, timeLabel,
  type ChosenSlot, type DesiredReservation, type NbiPlan, type PlanBooking, type PlanMapping, type PlanSpace, type SentFields,
} from "./plan";
import { isNbiError, nbiWritesDisabled, WRITES_PAUSED_MESSAGE, type NbiError, type PlatformClient } from "./platformClient";
import type { Reservation, UpdateReservationRequest } from "./types";
import { clientFor, describeFailure, getConnectionRow, nbiConnectionKey, readApiKey, saveConnection, UNREADABLE_KEY_MESSAGE } from "./connection";
import { defaultConfirmedStatusId, readCatalog, venueToday, type CatalogService } from "./catalog";
import { checkAreaOpen, areaOpenTitle, areaOpenWhatToDo } from "./blockoutCheck";
import { eventName, NBI_ALERT_KINDS, raiseNbiAlert, settleBookingAlerts, settleNbiAlert } from "./alerts";
import { lastSyncSummary, writeSyncLines, type SyncLine } from "./syncLog";

export const SETTINGS_LINK = "/dashboard?tab=settings&sub=integrations";
const ACTIVE = ["pending", "live"];

// ─── What was sent ───────────────────────────────────────────────────────────

/** `sent` on a link: the fields VenueFlow sent, plus the slot and service
 *  Now Book It actually booked. `notesSent`: VenueFlow's part of the notes as
 *  it is in Now Book It, when not notesBody with the reference (cut to fit
 *  beside staff notes, or not changed there). */
export type StoredSent = SentFields & { slotTime: string; actualServiceId: string; notesSent?: string };
/** `pendingSent` while a PATCH that moves a booking to another day is out:
 *  Now Book It answers a date change with a new booking (its
 *  movedFromBookingId is `moveFrom`), so a lost answer is found on the new
 *  day before anything else is sent. */
type PendingMove = StoredSent & { moveFrom: string; linkKey?: string; sectionName?: string };
/** `pendingSent` while a create for a new area (Now Book It wouldn't move
 *  the booking) is out: the area it is for, so a lost answer is filed there. */
type PendingArea = StoredSent & { linkKey?: string; sectionName?: string };
type Area = { linkKey: string; sectionId: string; sectionName: string };

function pendingMoveOf(link: Pick<NbiLink, "pendingSent">): PendingMove | null {
  const p = link.pendingSent as PendingMove | null;
  return p && typeof p === "object" && typeof p.moveFrom === "string" && p.moveFrom ? p : null;
}

function withoutMove(p: PendingMove | PendingArea): StoredSent {
  const { moveFrom: _m, linkKey: _k, sectionName: _n, ...rest } = p as PendingMove;
  void _m; void _k; void _n;
  return rest;
}

/** The area a stored pending mark was for (older marks: the link's own). */
function areaOf(p: PendingArea, link: NbiLink): Area {
  return p.linkKey
    ? { linkKey: p.linkKey, sectionId: p.sectionId, sectionName: p.sectionName ?? p.sectionId }
    : { linkKey: link.linkKey, sectionId: link.sectionId, sectionName: link.sectionName ?? link.sectionId };
}

function sentOf(link: Pick<NbiLink, "sent">): StoredSent | null {
  const s = link.sent as StoredSent | null;
  return s && typeof s === "object" && typeof s.date === "string" ? s : null;
}

/** The event's spaces a booking for `d` is sent for (see heldBack). */
const spacesOf = (d: Pick<DesiredReservation, "spaceIds" | "spaceNames">) => ({ spaceIds: d.spaceIds, spaceNames: d.spaceNames });

/** VenueFlow's part of a booking's notes, as it was last put in Now Book It. */
const notesPartOf = (s: StoredSent, ref: string) => s.notesSent ?? notesWithRef(s.notesBody ?? "", ref);

/** `s`, with `part` as VenueFlow's part of the notes in Now Book It. */
function withNotesPart(s: StoredSent, part: string, ref: string): StoredSent {
  const { notesSent: _n, ...rest } = s;
  void _n;
  return part === notesWithRef(rest.notesBody ?? "", ref) ? rest : { ...rest, notesSent: part };
}

function fieldsOf(s: StoredSent): SentFields {
  return {
    date: s.date, startTime: s.startTime, partySize: s.partySize, sectionId: s.sectionId, serviceId: s.serviceId ?? null,
    includeDiaryOnlyTables: !!s.includeDiaryOnlyTables, firstName: s.firstName ?? null, lastName: s.lastName ?? null,
    email: s.email ?? null, mobileNumber: s.mobileNumber ?? null, notesBody: s.notesBody ?? "", tagIds: s.tagIds ?? [], statusId: s.statusId ?? null,
  };
}

function observedOf(r: Reservation) {
  return {
    status: r.status ?? null, statusId: r.statusId ?? null, bookingDateTime: r.bookingDateTime, partySize: r.partySize,
    durationMinutes: r.durationMinutes ?? null, tableIds: Array.isArray(r.tableIds) ? r.tableIds : [], requestedSectionId: r.requestedSectionId ?? null,
    at: new Date().toISOString(),
  };
}

// ─── Context ─────────────────────────────────────────────────────────────────

export type NbiContext = {
  ownerId: number;
  row: NbiConnection;
  /** No writes this run: Preview only, or writes paused on this server. */
  preview: boolean;
  writesPaused: boolean;
  client: PlatformClient;
  connectionKey: string;
  tz: string;
  spaces: PlanSpace[];
  mappings: PlanMapping[];
  statusId: string | null;
  functionTagId: string | null;
  services: CatalogService[];
  now: Date;
};

export type NotReady = { outcome: "off" | "paused"; message: string };

export type ContextOptions = { forcePreview?: boolean; now?: Date };

/** The owner's connection, ready to use, or why it isn't. */
export async function loadContext(ownerId: number, opts: ContextOptions = {}): Promise<NbiContext | NotReady> {
  const row = await getConnectionRow(ownerId);
  if (!row || row.mode === "off") return { outcome: "off", message: "The Now Book It connection is off." };
  const connectionKey = nbiConnectionKey(row);
  if (!connectionKey || !row.apiKeyEnc) return { outcome: "paused", message: "Save your Now Book It venue ID and key first." };
  if (row.status !== "ok") {
    return { outcome: "paused", message: "The connection to Now Book It isn't working right now, so nothing is worked out or sent. Check it in Settings → Integrations → Now Book It." };
  }
  const { key, unreadable } = await readApiKey(row);
  if (unreadable || !key) {
    await saveConnection(ownerId, { status: "key_unreadable", statusMessage: UNREADABLE_KEY_MESSAGE });
    return { outcome: "paused", message: UNREADABLE_KEY_MESSAGE };
  }
  const writesPaused = nbiWritesDisabled();
  const preview = !!opts.forcePreview || row.mode !== "live" || writesPaused;
  let client: PlatformClient;
  try {
    client = clientFor(row, key, { readOnly: preview });
  } catch (e) {
    return { outcome: "paused", message: describeFailure(e, row.venueId).message };
  }
  const db = (await getDb())!;
  const [vs, spaces, mappings] = await Promise.all([
    getVenueSettings(ownerId),
    db.select({ id: eventSpaces.id, name: eventSpaces.name, maxCapacity: eventSpaces.maxCapacity }).from(eventSpaces).where(eq(eventSpaces.ownerId, ownerId)),
    db.select().from(nbiAreaMappings).where(eq(nbiAreaMappings.ownerId, ownerId)),
  ]);
  const catalog = readCatalog(row.catalog);
  const chosen = row.confirmedStatusId ? catalog.statuses.find(s => s.id === row.confirmedStatusId) : null;
  // A chosen status that has gone, or no longer means confirmed, isn't used.
  const statusId = chosen && chosen.code === "C" ? chosen.id : defaultConfirmedStatusId(catalog.statuses);
  return {
    ownerId, row, preview, writesPaused, client, connectionKey,
    tz: safeTz(vs?.timezone),
    spaces: spaces.map(s => ({ id: s.id, name: s.name, maxCapacity: s.maxCapacity ?? null })),
    mappings: mappings.map(m => ({
      spaceId: m.spaceId, sectionId: m.sectionId, sectionName: m.sectionName, serviceId: m.serviceId, serviceName: m.serviceName,
      keepClear: m.keepClear, setupMinutes: m.setupMinutes, packdownMinutes: m.packdownMinutes, includeDiaryOnlyTables: m.includeDiaryOnlyTables,
      current: m.connectionKey === connectionKey,
    })),
    statusId,
    functionTagId: row.functionTagId && catalog.tags.some(t => t.id === row.functionTagId) ? row.functionTagId : null,
    services: catalog.services,
    now: opts.now ?? new Date(),
  };
}

export type BookingData = {
  booking: (PlanBooking & { ownerId: number; contactId: number | null }) | null;
  phone: string | null;
  runsheetEndTime: string | null;
  links: NbiLink[];
};

export async function loadBookingData(ownerId: number, bookingId: number): Promise<BookingData> {
  const db = (await getDb())!;
  const [b] = await db.select().from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.ownerId, ownerId))).limit(1);
  const links = await db.select().from(nbiLinks).where(and(eq(nbiLinks.ownerId, ownerId), eq(nbiLinks.bookingId, bookingId))).orderBy(asc(nbiLinks.id));
  if (!b) return { booking: null, phone: null, runsheetEndTime: null, links };
  let phone: string | null = null;
  if (b.contactId) {
    const [c] = await db.select({ phone: contacts.phone }).from(contacts).where(and(eq(contacts.id, b.contactId), eq(contacts.ownerId, ownerId))).limit(1);
    phone = c?.phone?.trim() || null;
  }
  if (!phone && b.leadId) {
    const [l] = await db.select({ phone: leads.phone }).from(leads).where(and(eq(leads.id, b.leadId), eq(leads.ownerId, ownerId))).limit(1);
    phone = l?.phone?.trim() || null;
  }
  const [rs] = await db.select({ end: runsheets.eventEndTime }).from(runsheets)
    .where(and(eq(runsheets.ownerId, ownerId), eq(runsheets.bookingId, bookingId))).orderBy(desc(runsheets.id)).limit(1);
  return {
    booking: {
      id: b.id, ownerId: b.ownerId, status: b.status, leadId: b.leadId, contactId: b.contactId, firstName: b.firstName, lastName: b.lastName, email: b.email,
      eventType: b.eventType, eventDate: b.eventDate, eventEndDate: b.eventEndDate, guestCount: b.guestCount, finalGuestCount: b.finalGuestCount,
      spaceName: b.spaceName, nbiBookingId: b.nbiBookingId, confirmedAt: b.confirmedAt,
    },
    phone,
    runsheetEndTime: rs?.end?.trim() || null,
    links,
  };
}

export function planFor(ctx: NbiContext, data: BookingData, bookingId: number, opts: { explicitSend?: boolean } = {}): NbiPlan {
  const mine = data.links.filter(l => l.connectionKey === ctx.connectionKey);
  return planNbi({
    bookingId,
    booking: data.booking,
    tz: ctx.tz,
    now: ctx.now,
    spaces: ctx.spaces,
    mappings: ctx.mappings,
    phone: data.phone,
    runsheetEndTime: data.runsheetEndTime,
    statusId: ctx.statusId,
    functionTagId: ctx.functionTagId,
    // An old answer isn't trusted to hold events back (venues change it).
    horizonDays: ctx.row.horizonCheckedAt && ctx.now.getTime() - new Date(ctx.row.horizonCheckedAt).getTime() < HORIZON_MAX_AGE_MS ? ctx.row.horizonDays ?? null : null,
    eventServiceIds: ctx.services.filter(s => s.isEvent).map(s => s.serviceId),
    hasLinks: mine.length > 0,
    hasActiveLinks: mine.some(l => ACTIVE.includes(l.state)),
    // Only while sending for real: Preview only shows every confirmed event.
    liveSince: ctx.row.mode === "live" ? ctx.row.liveSince ?? null : null,
    explicitSend: !!opts.explicitSend,
    areaHolds: readAreaHolds(ctx.row.areaHolds),
  });
}

// ─── Running ─────────────────────────────────────────────────────────────────

export type ReconcileOptions = ContextOptions & {
  /** Read each live booking back from Now Book It (the daily sweep). */
  checkDrift?: boolean;
  /** Run the keep-clear check even if nothing was sent. */
  checkAreas?: boolean;
  /** "Send now": try again what Now Book It refused before. */
  retryRefused?: boolean;
  /** "Check with Now Book It" while sending for real: reads only (run with
   *  forcePreview), but what it finds is acted on as a real run would: a
   *  booking cancelled or changed in Now Book It, or a keep-clear area that
   *  can still be booked online, raises its alert. Nothing is ever written to
   *  Now Book It. */
  recordChecks?: boolean;
  /** The owner chose this event ("Send existing events", "Send now", "Send
   *  again"): sent even if it was confirmed before "Send for real". */
  explicitSend?: boolean;
  /** "Send again" on this link, a booking cancelled in Now Book It: it is
   *  released, or followed if Now Book It moved it to another day. */
  sendAgain?: number;
  /** POS connection: read the booking back from Now Book It first and, if it
   *  was moved there, change the event to match (posTwoWay.ts). */
  pullFromNbi?: boolean;
};

export type ReconcileResult = {
  outcome: "done" | "retry" | "paused" | "off";
  retryAt?: Date;
  /** Retry only because another server was working on this event. */
  busy?: boolean;
  /** POS two-way: the booking couldn't be read back from Now Book It, so a
   *  change made there may not be followed yet (the 10-minute check keeps it). */
  pullFailed?: boolean;
  message?: string;
  lines: SyncLine[];
  plan: NbiPlan | null;
  preview: boolean;
  /** Sending for real, but NBI_WRITES_DISABLED stopped every write: the
   *  event must stay queued so it goes out once writes are allowed again. */
  writesPaused?: boolean;
  /** "Mere's function", for alerts about this run. */
  who?: string;
  /** Its bookings in Now Book It before this run, in words ("Fri 18 Dec at
   *  6:00 pm in Courtyard"), or null. */
  where?: string | null;
  /** Sending for real, but a space of the event can't be worked out, so
   *  nothing was changed, added or cancelled (`message` says why). */
  held?: boolean;
};

class RetryLater extends Error {
  constructor(readonly at: Date, readonly why: string) { super(why); }
}
class AuthStop extends Error {
  constructor(readonly err: NbiError) { super(err.message); }
}

type Run = {
  ctx: NbiContext;
  data: BookingData;
  plan: NbiPlan;
  opts: ReconcileOptions;
  lines: SyncLine[];
  /** Links as this run has left them (by id). */
  links: Map<number, NbiLink>;
  /** Areas sent or moved this run (keep-clear check follows). */
  touched: Set<string>;
  /** Links already followed to a booking Now Book It moved, this run. */
  followed: Set<number>;
  /** Held back (see heldBack): why, in words. */
  held?: string;
  today: string;
  who: string;
};

/** What kind of failure an error is, for what to do next. */
function failureKind(e: unknown): "auth" | "not_sent" | "maybe_sent" | "refused" {
  if (!isNbiError(e)) return "maybe_sent";
  switch (e.kind) {
    case "auth": return "auth";
    case "config": return "not_sent";
    case "rate_limited": return "not_sent"; // our pacing, or a 429 Now Book It didn't act on
    case "timeout": case "unreachable": case "server": return "maybe_sent";
    default: return "refused";
  }
}

function retryAtFor(e: unknown, run: Run): Date {
  const seconds = isNbiError(e) && e.retryAfterSeconds ? e.retryAfterSeconds : null;
  return new Date(run.ctx.now.getTime() + (seconds ? seconds * 1000 + 1000 : 60_000));
}

/** Throw for what this run can't handle itself (bad key, try later). */
function rethrow(e: unknown, run: Run): never {
  const k = failureKind(e);
  if (k === "auth") throw new AuthStop(e as NbiError);
  throw new RetryLater(retryAtFor(e, run), isNbiError(e) ? e.message : "Something went wrong");
}

type Refusal = { code: "horizon" | "notice" | "too_close" | "started" | "already_cancelled" | "options" | "too_big" | "no_table" | "other"; text: string };

function refusal(e: NbiError, d: Pick<DesiredReservation, "partySize" | "sectionName" | "date" | "startTime">): Refusal {
  const said = `${e.detail ?? ""} ${e.fieldErrors ? Object.values(e.fieldErrors).flat().join(" ") : ""}`;
  const ref = e.requestId ? ` (Now Book It reference ${e.requestId})` : "";
  if (/how far ahead|horizon/i.test(said)) return { code: "horizon", text: "Now Book It doesn't take bookings that far ahead yet." };
  if (/notice period/i.test(said)) return { code: "notice", text: `It's too close to the event for Now Book It to take it now (inside its notice period). Add or change it in Now Book It yourself.${ref}` };
  if (/stops taking changes/i.test(said)) return { code: "too_close", text: `Now Book It stops taking changes shortly before a booking starts. Make this change in Now Book It yourself.${ref}` };
  if (/already started/i.test(said)) return { code: "started", text: "The booking has already started in Now Book It." };
  if (/already cancelled/i.test(said)) return { code: "already_cancelled", text: "The booking is already cancelled in Now Book It." };
  if (/selectedOptions|perpax|menu/i.test(said)) return { code: "options", text: `That Now Book It service needs a set menu chosen, which VenueFlow can't do. Choose a different service for this area in Settings → Integrations → Now Book It.${ref}` };
  if (e.kind === "validation" && /partySize|party size|maximum/i.test(said)) return { code: "too_big", text: `Now Book It won't take ${d.partySize} guests in one booking at this venue (more than its largest party). Add it in Now Book It yourself, or split the event across more areas.${ref}` };
  if (e.kind === "conflict") return { code: "no_table", text: `Now Book It has no table free for ${d.partySize} in ${d.sectionName} near ${timeLabel(d.startTime)} on ${dayLabel(d.date)}.${ref}` };
  if (e.kind === "not_implemented" && /payment/i.test(said)) return { code: "other", text: `${PAID_CHANGE}${ref}` };
  if (e.kind === "not_implemented") return { code: "other", text: `Now Book It doesn't support this yet${e.detail ? `: ${e.detail}` : ""}.${ref}` };
  return { code: "other", text: `Now Book It refused it${e.detail ? `: ${e.detail}` : ""}.${ref}` };
}

const say = (d: Pick<DesiredReservation, "date" | "sectionName">) => `${dayLabel(d.date)} · ${d.sectionName}`;

const PAID_CHANGE = "Now Book It won't change a booking with a payment on it. Make this change in Now Book It yourself.";
const PAID_CANCEL = "Now Book It won't cancel a booking with a payment on it. Cancel it in Now Book It yourself.";

/** A deposit, full payment or pre-auth is on the booking. */
const hasPayment = (r: Pick<Reservation, "paymentDetails">) => !!r.paymentDetails?.state && r.paymentDetails.state !== "None";

/** Alerts come from runs that send for real, and from "Check with Now Book
 *  It" while sending for real (reads only); never from Preview only. */
const raisesAlerts = (run: Run) => !run.ctx.preview || !!run.opts.recordChecks;

async function updateLinkRow(run: Run, id: number, patch: Partial<NbiLink>): Promise<NbiLink> {
  const db = (await getDb())!;
  const [row] = await db.update(nbiLinks).set({ ...patch, updatedAt: new Date() }).where(eq(nbiLinks.id, id)).returning();
  run.links.set(row.id, row);
  return row;
}

// ─── Slots and how far ahead ─────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, "0");
const hhmmss = (mins: number) => `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}:00`;

/** The time and service to book for `d`, from Now Book It's availability
 *  around the event's start. */
async function findSlot(run: Run, d: DesiredReservation): Promise<{ slot: ChosenSlot | null; dayHasServices: boolean }> {
  const [h, m] = d.startTime.split(":").map(Number);
  const w = h * 60 + m;
  const days = await run.ctx.client.getAvailability({
    startDate: `${d.date}T${hhmmss(Math.max(0, w - 60))}`,
    endDate: `${d.date}T${hhmmss(Math.min(23 * 60 + 59, w + 60))}`,
    partySize: d.partySize,
    sectionId: d.sectionId,
    includeDiaryOnlyTables: d.includeDiaryOnlyTables,
  });
  const slot = chooseSlot(days, { date: d.date, startTime: d.startTime, sectionId: d.sectionId, serviceId: d.serviceId, serviceName: d.serviceName });
  const dayHasServices = days.some(x => x.date === d.date && (x.availableServices ?? []).length > 0);
  return { slot, dayHasServices };
}

/** The stored "how far ahead" was found out in the last 20 hours. */
export function horizonFresh(row: Pick<NbiConnection, "horizonCheckedAt">, now: Date): boolean {
  return !!row.horizonCheckedAt && now.getTime() - new Date(row.horizonCheckedAt).getTime() < 20 * 3600_000;
}

/** A stored "how far ahead" older than this isn't used to hold events back. */
export const HORIZON_MAX_AGE_MS = 7 * 86_400_000;

/**
 * How many days ahead Now Book It takes bookings, found by asking for
 * 14-day windows (a party of 1, any table) further and further out. A
 * window counts as past the limit only when it and the next two are all
 * closed, so a closed fortnight (a holiday) isn't taken for the end; the
 * answer is the latest open day seen. At most once a day per connection;
 * about 8 to 12 reads.
 */
export async function learnHorizon(ctx: NbiContext): Promise<number | null> {
  if (horizonFresh(ctx.row, ctx.now)) return ctx.row.horizonDays ?? null;
  const today = venueToday(ctx.tz, ctx.now);
  const lastOpenIn = async (k: number): Promise<string | null> => {
    const start = addDaysYmd(today, 1 + 14 * k);
    try {
      const days = await ctx.client.getAvailability({ startDate: start, endDate: addDaysYmd(start, 13), partySize: 1, includeDiaryOnlyTables: true, includeWalkInOnlyTables: true });
      const open = days.filter(x => (x.availableServices ?? []).some(s => !s.isEvent && (s.availableSections ?? []).length > 0)).map(x => x.date).sort();
      return open.length ? open[open.length - 1] : null;
    } catch (e) {
      if (isNbiError(e) && (e.kind === "validation" || e.kind === "not_found")) return null;
      throw e;
    }
  };
  const MAX = 26; // about a year
  const seen = new Map<number, string | null>();
  let latest: string | null = null;
  const probe = async (k: number): Promise<string | null> => {
    if (!seen.has(k)) {
      const d = await lastOpenIn(k);
      seen.set(k, d);
      if (d && (!latest || d > latest)) latest = d;
    }
    return seen.get(k) ?? null;
  };
  /** Window k, or one of the two after it, has an open day. */
  const openFrom = async (k: number): Promise<boolean> => {
    for (let j = k; j <= Math.min(MAX, k + 2); j++) if (await probe(j)) return true;
    return false;
  };
  if (!(await openFrom(0))) return ctx.row.horizonDays ?? null;
  let lo = 0;
  let hi = 1;
  for (;;) {
    if (hi > MAX) { hi = MAX + 1; break; }
    if (!(await openFrom(hi))) break;
    lo = hi;
    hi *= 2;
  }
  // Also when the doubling went past the last window: the end is between lo
  // and MAX + 1 (every window up to MAX open means about a year ahead).
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await openFrom(mid)) lo = mid; else hi = mid;
  }
  const lastDate: string = latest!;
  const days = Math.round((Date.parse(`${lastDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const row = await saveConnection(ctx.ownerId, { horizonDays: days, horizonCheckedAt: ctx.now });
  ctx.row = row;
  return days;
}

/** If `d` is beyond how far ahead Now Book It takes bookings, the date it
 *  will be sent from; otherwise null. */
async function deferredFrom(run: Run, d: DesiredReservation): Promise<string | null> {
  if (d.sendFrom) return d.sendFrom;
  // The area scan saw 4 weeks, so nearer than that it's a real refusal.
  if (d.date <= addDaysYmd(run.today, 28)) return null;
  const horizon = await learnHorizon(run.ctx);
  if (horizon === null || d.date <= addDaysYmd(run.today, horizon)) return null;
  return addDaysYmd(d.date, -horizon);
}

// ─── Alerts ──────────────────────────────────────────────────────────────────

/** The area of a booking that holds part of an area ("section:<id>#<round>.<table>"). */
function holdAreaOf(linkKey: string): string | null {
  const m = /^section:(.+)#\d+\.\d+$/.exec(linkKey);
  return m ? m[1] : null;
}

/** "table 2 of 6 (4 seats)", or "the table join (20 guests)" for an area booked on its join. */
function heldWhat(h: NonNullable<DesiredReservation["hold"]>, party: number): string {
  return h.join ? `the table join (${party} guests)` : `table ${h.table} of ${h.of} (${party} seats)`;
}

async function alertRefused(run: Run, d: DesiredReservation, r: Refusal, doing: string) {
  if (run.ctx.preview) return;
  const b = run.data.booking;
  if (d.hold?.join) {
    // The whole area on one table join: it goes on whole or not at all.
    await raiseNbiAlert(run.ctx.ownerId, {
      kind: NBI_ALERT_KINDS.conflict,
      title: `Now Book It couldn't put ${midSentence(run.who)} on ${d.sectionName}'s table join (${dayLabel(run.plan.reservations[0]?.date ?? d.date)})`,
      body: `${r.text}\n\nNow Book It gives the join only when every table in it is free, and only to a party of ${d.hold.join.min} to ${d.hold.join.cap}. What to do: in Now Book It, check the join (Settings → Tables → Layouts → ${d.sectionName}'s layout → Table Joins: every table ticked, Capacity ${d.hold.join.cap}, Min capacity ${d.hold.join.min}, Available: Diary only) and move any booking on its tables. Then open the event in VenueFlow and press "Send now".`,
      bookingId: b?.id ?? null,
      dedupe: [run.plan.bookingId, d.sectionId, "hold", doing],
    }, { refresh: true, reopen: true });
    return;
  }
  if (d.hold) {
    // An area held whole: one alert for the area, not one per table.
    await raiseNbiAlert(run.ctx.ownerId, {
      kind: NBI_ALERT_KINDS.conflict,
      title: `Now Book It couldn't hold all of ${d.sectionName} for ${midSentence(run.who)} (${dayLabel(run.plan.reservations[0]?.date ?? d.date)})`,
      body: `${r.text}\n\nEvery table of ${d.sectionName} that Now Book It would take is held. What to do: in Now Book It, move the bookings on the other tables (or check they're meant to be there), then open the event in VenueFlow and press "Send now".`,
      bookingId: b?.id ?? null,
      dedupe: [run.plan.bookingId, d.sectionId, "hold", doing],
      // Unread again if it was put right and is back.
    }, { refresh: true, reopen: true });
    return;
  }
  await raiseNbiAlert(run.ctx.ownerId, {
    kind: NBI_ALERT_KINDS.conflict,
    title: `Now Book It couldn't ${doing} ${midSentence(run.who)} in ${d.sectionName} (${dayLabel(d.date)})`,
    // Pressing "Send now" can't get round a payment: Now Book It refuses again.
    body: r.text.startsWith(PAID_CHANGE) ? r.text : `${r.text}\n\nVenueFlow won't try this again until the event changes. To try again now, open the event and press "Send now".`,
    bookingId: b?.id ?? null,
    dedupe: [run.plan.bookingId, d.sectionId, d.hash, doing],
  });
}

async function pauseForAuth(ctx: NbiContext, e: NbiError) {
  const f = describeFailure(e, ctx.row.venueId);
  await saveConnection(ctx.ownerId, { status: "auth_failed", statusMessage: f.message, lastTestedAt: new Date() });
  await raiseNbiAlert(ctx.ownerId, {
    kind: NBI_ALERT_KINDS.auth,
    title: "Now Book It refused VenueFlow's key, so nothing is being sent",
    body: `${f.message}\n\nWhat to do: in Settings → Integrations → Now Book It, paste a new key and press "Test connection". VenueFlow catches up once the key works.`,
    link: SETTINGS_LINK,
    dedupe: [ctx.connectionKey, ctx.row.apiKeySetAt ? new Date(ctx.row.apiKeySetAt).getTime() : "none"],
  });
}

// ─── Live steps ──────────────────────────────────────────────────────────────

/** How long after a lost answer Now Book It may still be saving the booking:
 *  until then, not finding it doesn't mean it isn't coming. */
const PENDING_GRACE_MS = 60_000;

/** A create (or a move to another day) whose answer was lost: find it on
 *  its day, by Now Book It's link to the booking it moved or by our
 *  reference, or forget it. Not forgotten in the first minute, whoever asks
 *  (the queue, "Send now" pressed again, a change, a cancel): a second
 *  create sent while the first is still being saved would double it. */
async function resolvePending(run: Run, link: NbiLink): Promise<NbiLink> {
  if (!link.pendingRefToken || !link.pendingRefDate) return link;
  const move = pendingMoveOf(link);
  let found: Reservation | undefined;
  try {
    const list = await run.ctx.client.listReservations({ startDate: link.pendingRefDate, endDate: link.pendingRefDate });
    const open = list.filter(r => r.status !== "X" && r.status !== "NS");
    found = (move ? open.find(r => r.movedFromBookingId === move.moveFrom) : undefined)
      ?? open.find(r => (r.notes ?? "").includes(link.pendingRefToken!) && r.id !== link.nbiReservationId);
  } catch (e) { rethrow(e, run); }
  if (found && move) return adoptMoved(run, link, found, withoutMove(move), areaOf(move, link), "found the booking Now Book It moved when its answer didn't arrive");
  if (!found) {
    const since = new Date(link.updatedAt).getTime();
    if (run.ctx.now.getTime() - since < PENDING_GRACE_MS) {
      throw new RetryLater(new Date(since + PENDING_GRACE_MS + 1000), "Waiting to see whether Now Book It added it.");
    }
    return updateLinkRow(run, link.id, { pendingRefToken: null, pendingRefDate: null, pendingSent: null });
  }
  const old = link.nbiReservationId;
  const replacing = !!old && old !== found.id;
  const pend = link.pendingSent as PendingArea | null;
  const sent = pend ? withoutMove(pend) : null;
  const row = await updateLinkRow(run, link.id, {
    ...(pend?.linkKey ? { ...(await rekeyTo(run, link, areaOf(pend, link))), serviceId: pend.actualServiceId } : {}),
    nbiReservationId: found.id,
    bookingRef: found.bookingRef ?? null,
    refToken: link.pendingRefToken,
    pendingRefToken: null, pendingRefDate: null, pendingSent: null,
    state: "live",
    ...(sent ? { sent, sentHash: hashFields(fieldsOf(sent)) } : {}),
    observed: observedOf(found),
    previousReservationIds: replacing ? [...(link.previousReservationIds ?? []), old!] : link.previousReservationIds,
    toCancelIds: replacing ? [...(link.toCancelIds ?? []), old!] : link.toCancelIds,
    sendFrom: null, attempts: 0, lastError: null, lastErrorKind: null, requestId: null,
  });
  run.lines.push({ action: "adopt", outcome: "ok", linkId: row.id, summary: `${dayLabel(link.pendingRefDate)} · ${row.sectionName ?? row.sectionId} · found the booking Now Book It made when its answer didn't arrive (ref ${found.bookingRef ?? found.id})` });
  return row;
}

/** The key to file a link under once a booking for `area` is adopted. A
 *  waiting link (nothing sent yet) holding that key is closed: the adopted
 *  booking is the one for that area. One that has or may have a booking, or
 *  is another connection's, keeps it (one key per event while active). */
async function rekeyTo(run: Run, link: NbiLink, area: Area): Promise<Partial<NbiLink>> {
  if (area.linkKey === link.linkKey) return {};
  const holder = [...run.links.values()].find(l => l.id !== link.id && l.linkKey === area.linkKey && ACTIVE.includes(l.state));
  if (holder && (holder.connectionKey !== link.connectionKey || holder.nbiReservationId || holder.pendingRefToken)) return {};
  if (holder) await updateLinkRow(run, holder.id, { state: "cancelled" });
  return { linkKey: area.linkKey, sectionId: area.sectionId, sectionName: area.sectionName };
}

/** Now Book It moved `link`'s booking to another day (a new booking; it
 *  cancelled the old one itself): follow it, filed under `area`. */
async function adoptMoved(run: Run, link: NbiLink, found: Reservation, sent: StoredSent, area: Area, said: string): Promise<NbiLink> {
  const old = link.nbiReservationId;
  const row = await updateLinkRow(run, link.id, {
    ...(await rekeyTo(run, link, area)), serviceId: sent.actualServiceId,
    nbiReservationId: found.id,
    bookingRef: found.bookingRef ?? link.bookingRef,
    pendingRefToken: null, pendingRefDate: null, pendingSent: null,
    state: "live",
    sent, sentHash: hashFields(fieldsOf(sent)), observed: observedOf(found), driftNote: null,
    previousReservationIds: old && old !== found.id ? [...(link.previousReservationIds ?? []), old] : link.previousReservationIds,
    sendFrom: null, attempts: 0, lastError: null, lastErrorKind: null, requestId: null, refusedHash: null,
  });
  run.touched.add(row.linkKey);
  run.lines.push({ action: "adopt", outcome: "ok", linkId: row.id, summary: `${dayLabel(found.bookingDateTime?.slice(0, 10) ?? sent.date)} · ${row.sectionName ?? row.sectionId} · ${said} (ref ${found.bookingRef ?? found.id})` });
  return row;
}

/**
 * A booking that reads as cancelled may have been moved to another day in
 * Now Book It's diary instead (a new booking; Now Book It cancels the old
 * one itself). The moved one: the open booking whose movedFromBookingId is
 * this link's, or else the one open booking carrying its reference (a booking
 * moved twice). Looked for on `first` (the event's day) when given, then up
 * to two weeks either side of the day it was sent for: at most three reads.
 * Bookings another link of the event has are never taken.
 */
async function findMoved(run: Run, link: NbiLink, first?: string | null): Promise<Reservation | null> {
  const had = sentOf(link);
  if (!had || !link.nbiReservationId) return null;
  const ours = new Set([...run.links.values()].flatMap(l => [l.nbiReservationId, ...(l.previousReservationIds ?? []), ...(l.toCancelIds ?? [])]).filter((x): x is string => !!x));
  const from = new Set([link.nbiReservationId, ...(link.previousReservationIds ?? [])]);
  const windows: [string, string][] = [];
  if (first && first !== had.date) windows.push([first, first]);
  windows.push([addDaysYmd(had.date, -13), had.date], [addDaysYmd(had.date, 1), addDaysYmd(had.date, 14)]);
  for (const [start0, end] of windows) {
    const start = start0 < run.today ? run.today : start0;
    if (start > end) continue;
    let list: Reservation[] = [];
    try {
      list = await run.ctx.client.listReservations({ startDate: start, endDate: end });
    } catch (e) {
      if (failureKind(e) !== "refused") rethrow(e, run);
      continue;
    }
    const open = list.filter(r => r.status !== "X" && r.status !== "NS" && !ours.has(r.id));
    const moved = open.find(r => !!r.movedFromBookingId && from.has(r.movedFromBookingId));
    if (moved) return moved;
    const byRef = open.filter(r => (r.notes ?? "").includes(`[${link.refToken}]`));
    if (byRef.length === 1) return byRef[0];
  }
  return null;
}

/** Follow a booking Now Book It moved to another day. Moved to the event's
 *  own day (as the owner is asked to do for a paid booking): that change is
 *  done, and so is its time there and its guests if they are the event's.
 *  Anywhere else: what VenueFlow sent stands, and the move shows as a change
 *  made in Now Book It, which "Send now" puts back. Either way any other
 *  difference (the time, guests) shows as a change there. */
async function followMoved(run: Run, link: NbiLink, found: Reservation, want: DesiredReservation | null | undefined): Promise<NbiLink> {
  const had = sentOf(link)!;
  const day = found.bookingDateTime?.slice(0, 10) ?? had.date;
  const sent = asWanted(had, found, want);
  const driftNote = driftText(found, sent);
  const old = link.nbiReservationId;
  const row = await updateLinkRow(run, link.id, {
    nbiReservationId: found.id, bookingRef: found.bookingRef ?? link.bookingRef, state: "live",
    previousReservationIds: old && old !== found.id ? [...(link.previousReservationIds ?? []), old] : link.previousReservationIds,
    sent, sentHash: hashFields(fieldsOf(sent)), observed: observedOf(found), driftNote, refusedHash: null,
    pendingRefToken: null, pendingRefDate: null, pendingSent: null, lastError: null, lastErrorKind: null, requestId: null,
  });
  const area = link.sectionName ?? link.sectionId;
  run.lines.push({ action: "adopt", outcome: "ok", linkId: row.id, summary: `${area} · followed the booking moved to ${dayLabel(day)} in Now Book It (ref ${found.bookingRef ?? found.id})` });
  if (driftNote) {
    run.lines.push({ action: "check", outcome: "info", linkId: row.id, summary: `${area} · ${driftNote}` });
    if (raisesAlerts(run)) await alertChanged(run, row, driftNote, found);
  }
  return row;
}

/** Cancel replaced bookings a move left behind. */
async function cancelLeftovers(run: Run, link: NbiLink): Promise<NbiLink> {
  let left = [...(link.toCancelIds ?? [])];
  const area = link.sectionName ?? link.sectionId;
  for (const id of [...left]) {
    let line: SyncLine;
    try {
      await run.ctx.client.cancelReservation(id);
      line = { action: "cancel", outcome: "ok", linkId: link.id, summary: `${area} · cancelled the booking it replaced` };
    } catch (e) {
      if (failureKind(e) !== "refused") rethrow(e, run);
      const ne = e as NbiError;
      // Kept, and tried again on the next run (before anything else).
      if (/concurrent/i.test(ne.detail ?? "")) throw new RetryLater(new Date(run.ctx.now.getTime() + 60_000), "Now Book It was changing it at the same moment.");
      if (ne.kind === "not_implemented") {
        // Never cancellable by VenueFlow: the owner is told once, and it isn't
        // sent again (previousReservationIds keeps it).
        await alertOldBooking(run, link, id, ne);
        link = await updateLinkRow(run, link.id, { lastError: PAID_CANCEL });
        line = { action: "cancel", outcome: "failed", linkId: link.id, summary: `${area} · couldn't cancel the booking it replaced: ${PAID_CANCEL}`, httpStatus: ne.status, requestId: ne.requestId };
      } else {
        line = { action: "cancel", outcome: "info", linkId: link.id, summary: `${area} · the booking it replaced was already cancelled, started or gone in Now Book It` };
      }
    }
    left = left.filter(x => x !== id);
    link = await updateLinkRow(run, link.id, { toCancelIds: left });
    run.lines.push(line);
  }
  return link;
}

/** A replaced booking Now Book It won't cancel (a payment on it): the owner
 *  cancels it, so its tables aren't held twice. */
async function alertOldBooking(run: Run, link: NbiLink, id: string, e: NbiError) {
  let old: Reservation | null = null;
  try { old = await run.ctx.client.getReservation(id); } catch (err) { if (failureKind(err) !== "refused") rethrow(err, run); }
  const day = old?.bookingDateTime ? dayLabel(old.bookingDateTime.slice(0, 10)) : null;
  await raiseNbiAlert(run.ctx.ownerId, {
    kind: NBI_ALERT_KINDS.cancelByHand,
    title: `Cancel ${midSentence(run.who)}'s old booking in Now Book It yourself${day ? ` (${day})` : ""}`,
    body: `The event changed and VenueFlow added its new booking in Now Book It, but couldn't cancel the old one${day ? ` on ${day}` : ""}${old?.bookingRef ? ` (its reference there: ${old.bookingRef})` : ""}. ${PAID_CANCEL}${e.requestId ? ` (Now Book It reference ${e.requestId})` : ""}`,
    bookingId: run.data.booking ? run.data.booking.id : null,
    dedupe: [link.id, id, "cancel"],
  });
}

function createBody(run: Run, d: DesiredReservation, slot: ChosenSlot, ref: string) {
  return {
    localBookingDateAndTime: `${d.date}T${slot.time}`,
    partySize: d.partySize,
    serviceId: slot.serviceId,
    sectionId: d.sectionId,
    ...(d.fields.firstName ? { firstName: d.fields.firstName } : {}),
    ...(d.fields.lastName ? { lastName: d.fields.lastName } : {}),
    ...(d.fields.email ? { email: d.fields.email } : {}),
    ...(d.fields.mobileNumber ? { mobileNumber: d.fields.mobileNumber } : {}),
    notes: notesWithRef(d.fields.notesBody, ref),
    ...(d.fields.tagIds.length ? { tagIds: d.fields.tagIds } : {}),
    includeDiaryOnlyTables: d.includeDiaryOnlyTables,
  };
}

/** Set the owner's confirmed status (a new booking starts Unconfirmed). */
async function patchStatus(run: Run, link: NbiLink, d: DesiredReservation): Promise<NbiLink> {
  const sent = sentOf(link);
  if (!sent || !d.fields.statusId || sent.statusId === d.fields.statusId || !link.nbiReservationId) return link;
  try {
    const res = await run.ctx.client.updateReservation(link.nbiReservationId, { status: d.fields.statusId });
    const next = { ...sent, statusId: d.fields.statusId };
    return updateLinkRow(run, link.id, { sent: next, sentHash: hashFields(fieldsOf(next)), observed: observedOf(res) });
  } catch (e) {
    const k = failureKind(e);
    if (k !== "refused") rethrow(e, run);
    run.lines.push({ action: "refused", outcome: "failed", linkId: link.id, summary: `${say(d)} · Now Book It wouldn't set the confirmed status, so it shows as Unconfirmed there`, httpStatus: (e as NbiError).status, requestId: (e as NbiError).requestId });
    const next = { ...sent, statusId: d.fields.statusId };
    return updateLinkRow(run, link.id, { sent: next, sentHash: hashFields(fieldsOf(next)) });
  }
}

/** Send a create for `d` (on `existing`, a pending row, or a new one). */
async function create(run: Run, d: DesiredReservation, existing: NbiLink | null): Promise<void> {
  const { ctx } = run;
  // How far ahead Now Book It takes bookings changes (and a guess can be
  // wrong): once the stored limit is a day old, ask about the event itself
  // before holding it back, and learn the limit again if it can't be booked.
  const recheck = !!d.sendFrom && !horizonFresh(ctx.row, ctx.now);
  const want = recheck ? { ...d, sendFrom: null } : d;
  const later = want.sendFrom && want.sendFrom > run.today ? want.sendFrom : null;
  if (later) {
    if (existing?.sendFrom === later) return;
    await waitRow(run, d, existing, later);
    return;
  }
  let found: { slot: ChosenSlot | null; dayHasServices: boolean };
  try {
    found = await findSlot(run, d);
  } catch (e) {
    if (failureKind(e) !== "refused") rethrow(e, run);
    const r = refusal(e as NbiError, d);
    if (recheck && r.code === "horizon") {
      const from = await deferredFrom(run, want);
      if (from && from > run.today) { if (existing?.sendFrom !== from) await waitRow(run, d, existing, from); return; }
    }
    await refuseCreate(run, d, existing, r, e as NbiError);
    return;
  }
  if (!found.slot) {
    const from = await deferredFrom(run, want);
    if (recheck && from && from > run.today && existing?.sendFrom === from) return;
    if (from && from > run.today) { await waitRow(run, d, existing, from); return; }
    await refuseCreate(run, d, existing, { code: "no_table", text: `Now Book It has no table free for ${d.partySize} in ${d.sectionName} within an hour of ${timeLabel(d.startTime)} on ${dayLabel(d.date)}.` }, null);
    return;
  }
  const slot = found.slot;
  const ref = makeRefToken(run.plan.bookingId);
  const attempt: StoredSent = { ...d.fields, statusId: null, slotTime: slot.time, actualServiceId: slot.serviceId };
  const db = (await getDb())!;
  let link: NbiLink;
  if (existing) {
    link = await updateLinkRow(run, existing.id, { refToken: ref, pendingRefToken: ref, pendingRefDate: d.date, pendingSent: attempt, sendFrom: null, sectionName: d.sectionName, serviceId: slot.serviceId, ...spacesOf(d) });
  } else {
    const [row] = await db.insert(nbiLinks).values({
      ownerId: ctx.ownerId, bookingId: run.plan.bookingId, linkKey: d.linkKey, connectionKey: ctx.connectionKey,
      sectionId: d.sectionId, sectionName: d.sectionName, serviceId: slot.serviceId, refToken: ref, ...spacesOf(d),
      pendingRefToken: ref, pendingRefDate: d.date, pendingSent: attempt, state: "pending",
    }).onConflictDoNothing().returning();
    // Another worker is creating this one right now.
    if (!row) throw new RetryLater(new Date(ctx.now.getTime() + 60_000), "Another update is sending this booking.");
    run.links.set(row.id, row);
    link = row;
  }
  let res: Reservation;
  try {
    res = await ctx.client.createReservation(createBody(run, d, slot, ref));
  } catch (e) {
    const k = failureKind(e);
    if (k === "auth" || k === "not_sent") {
      await updateLinkRow(run, link.id, { pendingRefToken: null, pendingRefDate: null, pendingSent: null });
      rethrow(e, run);
    }
    if (k === "maybe_sent") {
      // The answer was lost: it may exist. Next time it's looked up by its reference first.
      await updateLinkRow(run, link.id, { attempts: link.attempts + 1, lastError: (e as Error).message?.slice(0, 500) ?? null, lastErrorKind: isNbiError(e) ? e.kind : "error" });
      run.lines.push({ action: "error", outcome: "failed", linkId: link.id, summary: `${say(d)} · no answer from Now Book It; VenueFlow will check whether it was added before trying again` });
      rethrow(e, run);
    }
    const r = refusal(e as NbiError, d);
    if (r.code === "horizon") {
      const from = await deferredFrom(run, { ...d, date: d.date });
      if (from && from > run.today) {
        await updateLinkRow(run, link.id, { pendingRefToken: null, pendingRefDate: null, pendingSent: null });
        await waitRow(run, d, run.links.get(link.id)!, from);
        return;
      }
    }
    await updateLinkRow(run, link.id, { pendingRefToken: null, pendingRefDate: null, pendingSent: null });
    await refuseCreate(run, d, run.links.get(link.id)!, r, e as NbiError);
    return;
  }
  link = await updateLinkRow(run, link.id, {
    nbiReservationId: res.id, bookingRef: res.bookingRef ?? null, state: "live",
    pendingRefToken: null, pendingRefDate: null, pendingSent: null,
    sent: attempt, sentHash: hashFields(fieldsOf(attempt)), observed: observedOf(res), refusedHash: null,
    sendFrom: null, attempts: 0, lastError: null, lastErrorKind: null, requestId: null,
  });
  run.touched.add(d.linkKey);
  const off = slot.time !== d.startTime ? ` (Now Book It's nearest time to ${timeLabel(d.startTime)})` : "";
  run.lines.push({ action: "create", outcome: "ok", linkId: link.id, summary: d.hold
    ? `${say(d)} · held ${heldWhat(d.hold, d.partySize)} at ${timeLabel(slot.time)}${off} (ref ${res.bookingRef ?? res.id})`
    : `${say(d)} · added ${d.partySize} guests at ${timeLabel(slot.time)}${off} (ref ${res.bookingRef ?? res.id})` });
  if (d.hold && res.durationMinutes) await learnHoldMinutes(run, d.sectionId, res.durationMinutes);
  await settleNbiAlert(ctx.ownerId, NBI_ALERT_KINDS.conflict, run.plan.bookingId, d.sectionId, d.hash, "add");
  await patchStatus(run, link, d);
}

/** An area held whole: how long Now Book It makes a booking there (the
 *  shortest seen). Learned or shortened, every event holding that area is
 *  worked out again, so one longer than a booking gets its later rounds. */
async function learnHoldMinutes(run: Run, sectionId: string, minutes: number) {
  if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 24 * 60) return;
  const db = (await getDb())!;
  const changed = await db.update(nbiConnections)
    .set({ areaHolds: sql`jsonb_set(${nbiConnections.areaHolds}, ARRAY[${sectionId}, 'minutes']::text[], to_jsonb(${minutes}::int))` })
    .where(and(
      eq(nbiConnections.ownerId, run.ctx.ownerId),
      sql`${nbiConnections.areaHolds} ? ${sectionId}`,
      sql`(${nbiConnections.areaHolds} -> ${sectionId} ->> 'minutes' IS NULL OR (${nbiConnections.areaHolds} -> ${sectionId} ->> 'minutes')::int > ${minutes})`,
    ))
    .returning({ id: nbiConnections.id });
  if (!changed.length) return;
  run.lines.push({ action: "check", outcome: "info", summary: `Now Book It makes a booking ${minutes} minutes long in this area: longer functions get more rounds of bookings` });
  const { enqueueBookings } = await import("./queue");
  await enqueueBookings(run.ctx.ownerId, [run.plan.bookingId, ...(await bookingIdsWithActiveLinks(run.ctx.ownerId, run.ctx.connectionKey))], "options");
}

/** Not sent yet: Now Book It doesn't take bookings that far ahead. */
async function waitRow(run: Run, d: DesiredReservation, existing: NbiLink | null, from: string) {
  const db = (await getDb())!;
  let link: NbiLink | undefined;
  if (existing) {
    link = await updateLinkRow(run, existing.id, { sendFrom: from, state: "pending", sectionName: d.sectionName, ...spacesOf(d) });
  } else {
    const [row] = await db.insert(nbiLinks).values({
      ownerId: run.ctx.ownerId, bookingId: run.plan.bookingId, linkKey: d.linkKey, connectionKey: run.ctx.connectionKey,
      sectionId: d.sectionId, sectionName: d.sectionName, serviceId: d.serviceId, refToken: makeRefToken(run.plan.bookingId), ...spacesOf(d),
      state: "pending", sendFrom: from,
    }).onConflictDoNothing().returning();
    if (!row) throw new RetryLater(new Date(run.ctx.now.getTime() + 60_000), "Another update is sending this booking.");
    run.links.set(row.id, row);
    link = row;
  }
  run.lines.push({ action: "wait", outcome: "info", linkId: link.id, summary: `${say(d)} · Now Book It doesn't take bookings that far ahead yet; VenueFlow will send it from ${dayLabel(from)}` });
}

/** Now Book It refused a create: remember it (not retried until the event
 *  changes) and tell the owner. */
async function refuseCreate(run: Run, d: DesiredReservation, existing: NbiLink | null, r: Refusal, e: NbiError | null) {
  const db = (await getDb())!;
  const patch = {
    state: "failed", sentHash: d.hash, refusedHash: d.hash, lastError: r.text.slice(0, 500), lastErrorKind: r.code,
    requestId: e?.requestId ?? null, sendFrom: null, pendingRefToken: null, pendingRefDate: null, pendingSent: null,
  } as const;
  let id: number;
  if (existing) {
    id = (await updateLinkRow(run, existing.id, patch)).id;
  } else {
    const [row] = await db.insert(nbiLinks).values({
      ownerId: run.ctx.ownerId, bookingId: run.plan.bookingId, linkKey: d.linkKey, connectionKey: run.ctx.connectionKey,
      sectionId: d.sectionId, sectionName: d.sectionName, serviceId: d.serviceId, refToken: makeRefToken(run.plan.bookingId), ...spacesOf(d), ...patch,
    }).returning();
    run.links.set(row.id, row);
    id = row.id;
  }
  run.lines.push({ action: "refused", outcome: "failed", linkId: id, summary: `${say(d)} · not added: ${r.text}`, httpStatus: e?.status ?? null, requestId: e?.requestId ?? null });
  await alertRefused(run, d, r, "add");
}

/** The booking was cancelled (or vanished) in Now Book It's diary. */
async function markCancelledInNbi(run: Run, link: NbiLink, how: string) {
  await updateLinkRow(run, link.id, { state: "nbi_cancelled", driftNote: `It was ${how} in Now Book It.` });
  run.lines.push({ action: "check", outcome: "info", linkId: link.id, summary: `${link.sectionName ?? link.sectionId} · ${how} in Now Book It; VenueFlow won't add it again unless you press "Send again"` });
  if (!raisesAlerts(run)) return;
  const b = run.data.booking;
  await raiseNbiAlert(run.ctx.ownerId, {
    kind: NBI_ALERT_KINDS.changed,
    title: `Booking for ${midSentence(run.who)} in ${link.sectionName ?? "its area"} was ${how} in Now Book It`,
    body: `In Now Book It's diary, this booking was ${how}. VenueFlow hasn't changed the event, and won't add the booking again by itself.\n\nWhat to do: if the function is still going ahead as planned, open it and press "Send again" in the Now Book It panel.${/moved/.test(how) ? ` VenueFlow looked two weeks either side and found no moved booking: if it was moved further than that, cancel the moved one in Now Book It first.` : ""} If the change in Now Book It was right, update the event in VenueFlow to match.`,
    bookingId: b?.id ?? null,
    dedupe: [link.id, link.nbiReservationId, how],
  });
}

/** Cancel a link's booking(s) in Now Book It. False when Now Book It won't
 *  cancel its booking (a payment on it): the owner is told to, and the link
 *  stays as it is, so nothing is added beside the booking still there (the
 *  event restored, or moved back). Tried again when the event is next worked
 *  out; once the owner has cancelled it, that closes the link. */
async function cancelLink(run: Run, link: NbiLink, why: string): Promise<boolean> {
  if (link.pendingRefToken) link = await resolvePending(run, link);
  let main = link.nbiReservationId;
  const ids = [main, ...(link.toCancelIds ?? [])].filter((x): x is string => !!x);
  let note: string | null = null;
  let kept = false;
  let done = 0;
  let movedTo: string | null = null;
  /** Cancel one booking: true when it was cancelled now; "gone" when Now
   *  Book It had it cancelled already. */
  const cancelOne = async (id: string): Promise<boolean | "gone"> => {
    try {
      await run.ctx.client.cancelReservation(id);
      return true;
    } catch (e) {
      const k = failureKind(e);
      if (k !== "refused") rethrow(e, run);
      const ne = e as NbiError;
      if (ne.kind === "not_implemented") {
        note = PAID_CANCEL;
        if (id === main) kept = true;
        if (!run.ctx.preview) {
          // Unread again when newly said (the event cancelled once more after
          // it went ahead), not on every daily sweep.
          await raiseNbiAlert(run.ctx.ownerId, {
            kind: NBI_ALERT_KINDS.cancelByHand,
            title: `Cancel ${midSentence(run.who)}'s booking in Now Book It yourself (${[link.sectionName, sentOf(link) ? dayLabel(sentOf(link)!.date) : null].filter(Boolean).join(", ") || "its area"})`,
            body: `${note}${ne.requestId ? ` (Now Book It reference ${ne.requestId})` : ""}`,
            bookingId: run.data.booking ? run.data.booking.id : null,
            dedupe: [link.id, id, "cancel"],
          }, { reopen: link.lastError !== PAID_CANCEL });
        }
        return false;
      }
      if (/concurrent/i.test(ne.detail ?? "")) {
        throw new RetryLater(new Date(run.ctx.now.getTime() + 60_000), "Now Book It was changing it at the same moment.");
      }
      // Already cancelled, already started or not found: nothing more to do.
      return /already cancelled/i.test(ne.detail ?? "") ? "gone" : false;
    }
  };
  for (const id of ids) {
    const r = await cancelOne(id);
    if (r === true) done++;
    // Cancelled already: it may have been moved to another day in Now Book
    // It's diary (a new booking) rather than cancelled. That one goes too.
    if (r === "gone" && id === main) {
      const moved = await findMoved(run, link);
      if (moved) {
        movedTo = moved.bookingDateTime?.slice(0, 10) ?? null;
        link = await updateLinkRow(run, link.id, { nbiReservationId: moved.id, bookingRef: moved.bookingRef ?? link.bookingRef, previousReservationIds: [...(link.previousReservationIds ?? []), id] });
        main = moved.id;
        if ((await cancelOne(moved.id)) === true) done++;
      }
    }
  }
  const area = link.sectionName ?? link.sectionId;
  const where = movedTo ? `, moved to ${dayLabel(movedTo)} there` : "";
  if (kept) {
    // Said once (and whenever the owner sends it), not on every daily sweep.
    const told = link.lastError === PAID_CANCEL;
    await updateLinkRow(run, link.id, { toCancelIds: [], lastError: PAID_CANCEL, pendingRefToken: null, pendingRefDate: null, pendingSent: null });
    if (!told || run.opts.explicitSend) run.lines.push({ action: "cancel", outcome: "failed", linkId: link.id, summary: `${area} · not cancelled in Now Book It (${why}${where}): ${PAID_CANCEL}` });
    return false;
  }
  await updateLinkRow(run, link.id, { state: "cancelled", toCancelIds: [], lastError: note, pendingRefToken: null, pendingRefDate: null, pendingSent: null });
  if (ids.length) {
    run.lines.push(note
      ? { action: "cancel", outcome: "failed", linkId: link.id, summary: `${area} · cancelled in Now Book It (${why}), but not the booking it replaced: ${PAID_CANCEL}` }
      : done > 0
        ? { action: "cancel", outcome: "ok", linkId: link.id, summary: `${area} · cancelled in Now Book It (${why}${where})` }
        : { action: "cancel", outcome: "info", linkId: link.id, summary: `${area} · already cancelled, started or gone in Now Book It (${why})` });
  }
  return true;
}

/** What changed between what was sent and what's wanted. */
function changesFor(sent: StoredSent, d: DesiredReservation) {
  return {
    date: sent.date !== d.date,
    time: sent.startTime !== d.startTime,
    service: (sent.serviceId ?? null) !== (d.serviceId ?? null),
    party: sent.partySize !== d.partySize,
    section: sent.sectionId !== d.sectionId,
    diary: !!sent.includeDiaryOnlyTables !== d.includeDiaryOnlyTables,
    guest: (sent.firstName ?? null) !== d.fields.firstName || (sent.lastName ?? null) !== d.fields.lastName
      || (sent.email ?? null) !== d.fields.email || (sent.mobileNumber ?? null) !== d.fields.mobileNumber,
    notes: (sent.notesBody ?? "") !== d.fields.notesBody,
    tags: JSON.stringify([...(sent.tagIds ?? [])].sort()) !== JSON.stringify([...d.fields.tagIds].sort()),
    status: !!d.fields.statusId && (sent.statusId ?? null) !== d.fields.statusId,
  };
}

function describeChanges(c: ReturnType<typeof changesFor>, sent: StoredSent, d: DesiredReservation): string {
  const out: string[] = [];
  // (The same at both ends: putting back a change made in Now Book It.)
  if (c.date) out.push(sent.date !== d.date ? `day ${dayLabel(sent.date)} → ${dayLabel(d.date)}` : `day back to ${dayLabel(d.date)}`);
  if (c.time) out.push(sent.startTime !== d.startTime ? `time ${timeLabel(sent.startTime)} → ${timeLabel(d.startTime)}` : `time back to ${timeLabel(d.startTime)}`);
  if (c.section) out.push(`area → ${d.sectionName}`);
  if (c.party) out.push(`guests ${sent.partySize} → ${d.partySize}`);
  if (c.service) out.push("service");
  if (c.guest) out.push("client's details");
  if (c.notes) out.push("notes");
  if (c.tags) out.push("tag");
  if (c.status) out.push("status");
  return out.join(", ");
}

/** Bring a live booking in line with `d` (same area, or a new one for a
 *  change of area). */
async function update(run: Run, link: NbiLink, d: DesiredReservation): Promise<void> {
  const sent = sentOf(link);
  if (!sent || !link.nbiReservationId) return;
  // "Send now" after someone changed the booking in Now Book It's diary puts
  // VenueFlow's time and guests back.
  const drift = run.opts.retryRefused && link.driftNote ? driftOf(link, sent) : null;
  if (hashFields(fieldsOf(sent)) === d.hash && !drift) return;
  if (link.refusedHash === d.hash && !run.opts.retryRefused) return;
  const asked = changesFor(sent, d);
  const c = { ...asked };
  // Moved to another day in the diary: back to the event's day as a move
  // (a slot is looked for there), not as a new time on the same day.
  if (drift?.day) c.date = true;
  else if (drift?.time && !c.date && !c.section && !c.service) c.time = true;
  if (drift?.party) c.party = true;
  const reallocate = c.date || c.time || c.service || c.party || c.section;
  // The event moved further ahead than Now Book It takes bookings: the old
  // day is wrong, and the new one can't be booked yet. (Only when the event's
  // own day changed: putting back a move made in Now Book It's diary never
  // cancels the moved booking.)
  const later = d.sendFrom && d.sendFrom > run.today ? d.sendFrom : null;
  if (asked.date && later) {
    await moveFailed(run, link, d, `${dayLabel(d.date)} is further ahead than Now Book It takes bookings. VenueFlow will add it from ${dayLabel(later)}.`, later);
    return;
  }
  const body: UpdateReservationRequest = {};
  let slot: ChosenSlot | null = null;
  // Only the time moved, on the same day and area: ask for the event's own
  // start first. Availability counts this booking's own tables as taken, so
  // it would push the booking later than it needs to be; Now Book It's
  // PATCH re-allocates without them.
  const timeOnly = c.time && !c.date && !c.service && !c.section;
  if (timeOnly) {
    slot = { serviceId: sent.actualServiceId, serviceName: "", time: d.startTime, isEvent: false };
    body.localBookingDateAndTime = `${d.date}T${d.startTime}`;
  } else if (c.date || c.time || c.service || c.section) {
    let found: { slot: ChosenSlot | null; dayHasServices: boolean };
    try {
      found = await findSlot(run, d);
    } catch (e) {
      if (failureKind(e) !== "refused") rethrow(e, run);
      await refuseUpdate(run, link, d, refusal(e as NbiError, d), e as NbiError, c);
      return;
    }
    slot = found.slot;
    if (!slot) {
      if (asked.date) {
        const from = await deferredFrom(run, d);
        if (from && from > run.today) {
          await moveFailed(run, link, d, `${dayLabel(d.date)} is further ahead than Now Book It takes bookings. VenueFlow will add it from ${dayLabel(from)}.`, from);
          return;
        }
        // The old day is wrong either way: cancel it, and say so.
        await moveFailed(run, link, d, `Now Book It has no table free for ${d.partySize} in ${d.sectionName} within an hour of ${timeLabel(d.startTime)} on ${dayLabel(d.date)}.`, null);
        return;
      }
      // A different area, or the event's day to put back a move made in Now
      // Book It's diary, that can't seat them: the booking stays where it is.
      await refuseUpdate(run, link, d, { code: "no_table", text: `Now Book It has no table free for ${d.partySize} in ${d.sectionName} within an hour of ${timeLabel(d.startTime)} on ${dayLabel(d.date)}.` }, null, c);
      return;
    }
    body.localBookingDateAndTime = `${d.date}T${slot.time}`;
    if (slot.serviceId !== sent.actualServiceId) body.serviceId = slot.serviceId;
  }
  if (c.section) body.sectionId = d.sectionId;
  if (c.party) body.partySize = d.partySize;
  if (reallocate) body.includeDiaryOnlyTables = d.includeDiaryOnlyTables;
  if (c.guest) {
    if (d.fields.firstName && d.fields.firstName !== sent.firstName) body.firstName = d.fields.firstName;
    if (d.fields.lastName && d.fields.lastName !== sent.lastName) body.lastName = d.fields.lastName;
    if (d.fields.email && d.fields.email !== sent.email) body.email = d.fields.email;
    if (d.fields.mobileNumber && d.fields.mobileNumber !== sent.mobileNumber) body.mobileNumber = d.fields.mobileNumber;
  }
  if (c.notes) body.notes = notesWithRef(d.fields.notesBody, link.refToken);
  if (c.tags) body.tagIds = d.fields.tagIds;
  if (c.status && d.fields.statusId) body.status = d.fields.statusId;
  const oldPart = notesPartOf(sent, link.refToken);
  let part: string | undefined = body.notes;
  let paid = false;
  if (body.notes !== undefined || body.tagIds !== undefined) ({ part, paid } = await keepStaffEdits(run, link, sent, d, body));
  // A payment on the booking: its notes and tags (the event's time and guests
  // in words) aren't worth a refusal. Taken as sent; anything else is refused.
  if (paid && Object.keys(body).every(k => k === "status")) {
    run.lines.push({ action: "update", outcome: "info", linkId: link.id, summary: `${say(d)} · ${c.notes && c.tags ? "notes and tags" : c.notes ? "notes" : "tags"} left as they are: Now Book It won't change a booking with a payment on it` });
  }
  let next: StoredSent = { ...d.fields, statusId: c.status || !d.fields.statusId ? d.fields.statusId : sent.statusId, slotTime: slot?.time ?? sent.slotTime, actualServiceId: slot?.serviceId ?? sent.actualServiceId };
  // What VenueFlow's part of the notes will be in Now Book It, so the next
  // change finds it (it may be cut to fit, or left as it was).
  next = withNotesPart(next, part ?? oldPart, link.refToken);
  if (Object.keys(body).length === 0) {
    // Only something Now Book It can't change (a cleared phone number).
    await updateLinkRow(run, link.id, { sent: next, sentHash: hashFields(fieldsOf(next)) });
    return;
  }
  const changed = describeChanges(paid ? { ...asked, notes: false, tags: false } : asked, sent, d);
  const what = [
    changed ? `changed ${changed}` : "",
    drift ? `put back VenueFlow's ${[drift.day ? `day and time (${dayLabel(d.date)} at ${timeLabel(d.startTime)})` : drift.time ? `time (${timeLabel(d.startTime)})` : null, drift.party ? `guests (${d.partySize})` : null].filter(Boolean).join(" and ")}` : "",
  ].filter(Boolean).join("; ");
  const resId = link.nbiReservationId;
  // A move to another day: Now Book It answers with a new booking. Mark it
  // first, so a lost answer is looked for on the new day before anything
  // else is sent (resolvePending).
  if (c.date) {
    link = await updateLinkRow(run, link.id, { pendingRefToken: link.refToken, pendingRefDate: d.date, pendingSent: { ...next, moveFrom: resId, linkKey: d.linkKey, sectionName: d.sectionName } satisfies PendingMove });
  }
  const clearMove = async () => {
    if (c.date) link = await updateLinkRow(run, link.id, { pendingRefToken: null, pendingRefDate: null, pendingSent: null });
  };
  let notesRefused = false;
  /** One PATCH; if Now Book It can't change notes or tags yet (the docs
   *  disagree), the rest is sent without them. Null: nothing left to send.
   *  Not for a payment on the booking: that refuses any change. */
  const patch = async (b: UpdateReservationRequest): Promise<Reservation | null> => {
    try {
      return await run.ctx.client.updateReservation(resId, b);
    } catch (e) {
      const ne = e as NbiError;
      if (failureKind(e) === "refused" && ne.kind === "not_implemented" && !/payment/i.test(ne.detail ?? "") && (b.notes !== undefined || b.tagIds !== undefined)) {
        const { notes: _n, tagIds: _t, ...rest } = b;
        void _n; void _t;
        notesRefused = true;
        return Object.keys(rest).length ? run.ctx.client.updateReservation(resId, rest) : null;
      }
      throw e;
    }
  };
  let res: Reservation | null;
  try {
    res = await patch(body);
  } catch (e) {
    const k = failureKind(e);
    // No answer: the move may have happened; the mark stays for next time.
    if (k === "auth" || k === "not_sent") await clearMove();
    if (k !== "refused") rethrow(e, run);
    await clearMove();
    let ne = e as NbiError;
    const r = refusal(ne, d);
    // The exact start wasn't bookable: take Now Book It's nearest time.
    if (timeOnly && (r.code === "no_table" || r.code === "other")) {
      let found: { slot: ChosenSlot | null } = { slot: null };
      try { found = await findSlot(run, d); } catch (e2) { if (failureKind(e2) !== "refused") rethrow(e2, run); }
      if (found.slot && found.slot.time !== d.startTime) {
        slot = found.slot;
        body.localBookingDateAndTime = `${d.date}T${slot.time}`;
        if (slot.serviceId !== sent.actualServiceId) body.serviceId = slot.serviceId;
        next.slotTime = slot.time;
        next.actualServiceId = slot.serviceId;
        try {
          res = await patch(body);
        } catch (e3) {
          if (failureKind(e3) !== "refused") rethrow(e3, run);
          ne = e3 as NbiError;
          await afterRefusedUpdate(run, link, d, ne, c);
          return;
        }
      } else {
        await afterRefusedUpdate(run, link, d, ne, c);
        return;
      }
    } else {
      await afterRefusedUpdate(run, link, d, ne, c);
      return;
    }
  }
  if (notesRefused) {
    next = withNotesPart(next, oldPart, link.refToken);
    run.lines.push({ action: "update", outcome: "info", linkId: link.id, summary: `${say(d)} · Now Book It doesn't take changes to notes or tags yet, so those stay as first sent` });
  }
  if (!res) {
    await updateLinkRow(run, link.id, { sent: next, sentHash: hashFields(fieldsOf(next)), pendingRefToken: null, pendingRefDate: null, pendingSent: null });
    return;
  }
  const moved = res.id && res.id !== link.nbiReservationId;
  const row = await updateLinkRow(run, link.id, {
    ...(moved ? { nbiReservationId: res.id, bookingRef: res.bookingRef ?? link.bookingRef, previousReservationIds: [...(link.previousReservationIds ?? []), link.nbiReservationId!] } : {}),
    linkKey: d.linkKey, sectionId: d.sectionId, sectionName: d.sectionName, serviceId: next.actualServiceId, ...spacesOf(d),
    sent: next, sentHash: hashFields(fieldsOf(next)), observed: observedOf(res), refusedHash: null,
    // What Now Book It answered is what it now has: any difference left is
    // still worth showing.
    driftNote: driftText(res, next),
    pendingRefToken: null, pendingRefDate: null, pendingSent: null,
    lastError: null, lastErrorKind: null, requestId: null, attempts: 0,
  });
  if (reallocate) run.touched.add(d.linkKey);
  run.lines.push({ action: c.date || c.section ? "move" : "update", outcome: "ok", linkId: row.id, summary: `${say(d)} · ${what}${moved ? ` (Now Book It gave it a new reference: ${res.bookingRef ?? res.id})` : ""}` });
  // Moved to a service with shorter bookings: later rounds are worked out again.
  if (d.hold && res.durationMinutes) await learnHoldMinutes(run, d.sectionId, res.durationMinutes);
  await settleNbiAlert(run.ctx.ownerId, NBI_ALERT_KINDS.conflict, run.plan.bookingId, d.sectionId, d.hash, "change");
}

/**
 * Now Book It replaces a booking's notes and tags outright, so what staff
 * added there is kept: the notes VenueFlow sent last are swapped for the
 * new ones inside the rest (VenueFlow's part made shorter if the whole
 * would pass Now Book It's limit; the [VF#…] reference always stays), and
 * if staff changed VenueFlow's part itself, the notes are left alone. Tags
 * are the booking's own, less the one VenueFlow sent before, plus VenueFlow's.
 * A booking with a payment on it gets neither: Now Book It changes nothing
 * but its status. Returns VenueFlow's part of the notes as sent (undefined:
 * not sent), and whether there is a payment on the booking.
 */
async function keepStaffEdits(run: Run, link: NbiLink, sent: StoredSent, d: DesiredReservation, body: UpdateReservationRequest): Promise<{ part: string | undefined; paid: boolean }> {
  let current: Reservation;
  try {
    current = await run.ctx.client.getReservation(link.nbiReservationId!);
  } catch (e) {
    if (failureKind(e) !== "refused") rethrow(e, run);
    return { part: body.notes, paid: false }; // the PATCH that follows says what is wrong
  }
  if (hasPayment(current)) {
    delete body.notes;
    delete body.tagIds;
    return { part: undefined, paid: true };
  }
  let part = body.notes;
  if (body.notes !== undefined) {
    const now = current.notes ?? "";
    const prev = notesPartOf(sent, link.refToken);
    if (now !== prev) {
      const room = NOTES_MAX - (now.length - prev.length);
      if (now.includes(prev) && room >= link.refToken.length + 3) {
        // As a function, so a "$" in the event's own words is kept as typed.
        const cut = notesWithRef(d.fields.notesBody, link.refToken, room);
        body.notes = now.replace(prev, () => cut);
        part = cut;
      } else {
        delete body.notes;
        part = undefined;
        run.lines.push({ action: "update", outcome: "info", linkId: link.id, summary: `${say(d)} · notes left as they are: they were changed in Now Book It` });
      }
    }
  }
  if (body.tagIds !== undefined && Array.isArray(current.tagIds)) {
    const before = new Set(sent.tagIds ?? []);
    body.tagIds = [...new Set([...current.tagIds.filter(t => !before.has(t)), ...d.fields.tagIds])].slice(0, 20);
  }
  return { part, paid: false };
}

async function afterRefusedUpdate(run: Run, link: NbiLink, d: DesiredReservation, e: NbiError, c: ReturnType<typeof changesFor>) {
  const r = refusal(e, d);
  if (r.code === "already_cancelled") {
    // Moving to another day cancels the old booking: if Now Book It moved it
    // (to this event's day or another), follow it. Once per run.
    if (link.nbiReservationId && !run.followed.has(link.id)) {
      run.followed.add(link.id);
      const found = await findMoved(run, link, d.date);
      if (found) {
        // Follow it (moved to the event's day, that much is done), and send
        // the moved booking what is still different (the area, guests, time).
        await update(run, await followMoved(run, link, found, d), d);
        return;
      }
    }
    await markCancelledInNbi(run, link, "cancelled (or moved to another day)");
    return;
  }
  if (r.code === "started") return;
  if (/concurrent/i.test(e.detail ?? "")) throw new RetryLater(new Date(run.ctx.now.getTime() + 60_000), "Now Book It was changing it at the same moment.");
  // Not something a new booking gets round (a payment on it, most likely):
  // the booking stays as it is, and the owner is told.
  if (e.kind === "not_implemented") { await refuseUpdate(run, link, d, r, e, c); return; }
  if ((c.date || c.section) && (r.code === "no_table" || r.code === "other" || r.code === "options" || r.code === "too_big")) {
    await makeBeforeBreak(run, link, d, r, e, c);
    return;
  }
  await refuseUpdate(run, link, d, r, e, c);
}

/** Now Book It refused a change: remember it and tell the owner. */
async function refuseUpdate(run: Run, link: NbiLink, d: DesiredReservation, r: Refusal, e: NbiError | null, c: ReturnType<typeof changesFor>) {
  const sent = sentOf(link)!;
  await updateLinkRow(run, link.id, { refusedHash: d.hash, lastError: r.text.slice(0, 500), lastErrorKind: r.code, requestId: e?.requestId ?? null });
  run.lines.push({ action: "refused", outcome: "failed", linkId: link.id, summary: `${say(d)} · not changed (${describeChanges(c, sent, d)}): ${r.text}`, httpStatus: e?.status ?? null, requestId: e?.requestId ?? null });
  await alertRefused(run, d, r, "change");
}

/** A move Now Book It refused: book the new day or area first, then cancel
 *  the old one. */
async function makeBeforeBreak(run: Run, link: NbiLink, d: DesiredReservation, r: Refusal, e: NbiError, c: ReturnType<typeof changesFor>) {
  const sent = sentOf(link)!;
  // Now Book It may refuse for want of a table before it looks at a payment:
  // a paid booking is never replaced, as it couldn't be cancelled after.
  let current: Reservation | null = null;
  try { current = await run.ctx.client.getReservation(link.nbiReservationId!); } catch (err) { if (failureKind(err) !== "refused") rethrow(err, run); }
  if (current && hasPayment(current)) {
    await refuseUpdate(run, link, d, { code: "other", text: PAID_CHANGE }, e, c);
    return;
  }
  let found: { slot: ChosenSlot | null } = { slot: null };
  try { found = await findSlot(run, d); } catch (err) { if (failureKind(err) !== "refused") rethrow(err, run); }
  const slot = found.slot;
  if (!slot) {
    // Only when the event's own day changed (see update).
    if (sent.date !== d.date) await moveFailed(run, link, d, r.text, null, current);
    else await refuseUpdate(run, link, d, r, e, c);
    return;
  }
  const ref = makeRefToken(run.plan.bookingId);
  const attempt: StoredSent = { ...d.fields, statusId: null, slotTime: slot.time, actualServiceId: slot.serviceId };
  link = await updateLinkRow(run, link.id, { pendingRefToken: ref, pendingRefDate: d.date, pendingSent: { ...attempt, linkKey: d.linkKey, sectionName: d.sectionName } satisfies PendingArea });
  let res: Reservation;
  try {
    res = await run.ctx.client.createReservation(createBody(run, d, slot, ref));
  } catch (err) {
    const k = failureKind(err);
    if (k === "auth" || k === "not_sent") { await updateLinkRow(run, link.id, { pendingRefToken: null, pendingRefDate: null, pendingSent: null }); rethrow(err, run); }
    if (k === "maybe_sent") rethrow(err, run);
    await updateLinkRow(run, link.id, { pendingRefToken: null, pendingRefDate: null, pendingSent: null });
    const r2 = refusal(err as NbiError, d);
    if (sent.date !== d.date) await moveFailed(run, link, d, r2.text, null, current);
    else await refuseUpdate(run, run.links.get(link.id)!, d, r2, err as NbiError, c);
    return;
  }
  const old = link.nbiReservationId!;
  link = await updateLinkRow(run, link.id, {
    nbiReservationId: res.id, bookingRef: res.bookingRef ?? null, refToken: ref, linkKey: d.linkKey, sectionId: d.sectionId, sectionName: d.sectionName,
    serviceId: slot.serviceId, ...spacesOf(d), pendingRefToken: null, pendingRefDate: null, pendingSent: null,
    previousReservationIds: [...(link.previousReservationIds ?? []), old], toCancelIds: [...(link.toCancelIds ?? []), old],
    sent: attempt, sentHash: hashFields(fieldsOf(attempt)), observed: observedOf(res), refusedHash: null, driftNote: null, lastError: null, lastErrorKind: null,
  });
  run.touched.add(d.linkKey);
  run.lines.push({ action: "move", outcome: "ok", linkId: link.id, summary: `${say(d)} · Now Book It wouldn't move the booking (${describeChanges(c, sent, d)}), so VenueFlow added a new one (ref ${res.bookingRef ?? res.id})` });
  link = await cancelLeftovers(run, link);
  await patchStatus(run, link, d);
}

/** The event moved to a day Now Book It won't take it on: the old booking is
 *  on a day the event no longer uses, so it is cancelled, and the owner told.
 *  A paid booking is left as it is (Now Book It wouldn't cancel it, and a new
 *  one would be added beside it later): the owner is told to move it. One
 *  staff already moved to the event's new day in Now Book It's diary is
 *  followed, never cancelled: its own tables are why no table was free.
 *  `read`: the booking as just read from Now Book It, if it was. */
async function moveFailed(run: Run, link: NbiLink, d: DesiredReservation, why: string, sendFrom: string | null, read: Reservation | null = null) {
  const sent = sentOf(link)!;
  let current = read;
  if (!current) {
    try { current = await run.ctx.client.getReservation(link.nbiReservationId!); } catch (err) { if (failureKind(err) !== "refused") rethrow(err, run); }
  }
  if (current && !run.followed.has(link.id)) {
    const there = current.status === "X" ? await findMoved(run, link, d.date) : current.status !== "NS" ? current : null;
    if (there && there.bookingDateTime?.slice(0, 10) === d.date) {
      run.followed.add(link.id);
      await update(run, await followMoved(run, link, there, d), d);
      return;
    }
  }
  if ((current && hasPayment(current)) || !(await cancelLink(run, link, "the event moved to another day"))) {
    await refuseUpdate(run, run.links.get(link.id) ?? link, d, { code: "other", text: PAID_CHANGE }, null, changesFor(sent, d));
    return;
  }
  if (sendFrom) {
    await waitRow(run, d, null, sendFrom);
  } else {
    // Shown on the event; not tried again until the event changes.
    const db = (await getDb())!;
    const [row] = await db.insert(nbiLinks).values({
      ownerId: run.ctx.ownerId, bookingId: run.plan.bookingId, linkKey: d.linkKey, connectionKey: run.ctx.connectionKey,
      sectionId: d.sectionId, sectionName: d.sectionName, serviceId: d.serviceId, refToken: makeRefToken(run.plan.bookingId), ...spacesOf(d),
      state: "failed", sentHash: d.hash, refusedHash: d.hash, lastError: why.slice(0, 500), lastErrorKind: "move_failed",
    }).returning();
    run.links.set(row.id, row);
    run.lines.push({ action: "refused", outcome: "failed", linkId: row.id, summary: `${say(d)} · couldn't move the booking here: ${why}` });
  }
  if (run.ctx.preview) return;
  const b = run.data.booking;
  await raiseNbiAlert(run.ctx.ownerId, {
    kind: NBI_ALERT_KINDS.moveFailed,
    title: `${run.who} moved to ${dayLabel(d.date)}, but its Now Book It booking couldn't move`,
    body: `${why}\n\nVenueFlow cancelled the booking on ${dayLabel(sent.date)} in ${link.sectionName ?? "its area"}, because the event isn't on that day any more.${sendFrom ? "" : ` What to do: add the booking for ${dayLabel(d.date)} in Now Book It yourself, or change the event and VenueFlow will try again.`}`,
    bookingId: b?.id ?? null,
    dedupe: [run.plan.bookingId, d.sectionId, sent.date, d.date],
  });
}

// ─── Checks (reads only) ─────────────────────────────────────────────────────

/** How Now Book It's booking differs from what VenueFlow sent (time, day or
 *  guests), in words, or null. */
function driftText(r: Pick<Reservation, "bookingDateTime" | "partySize">, sent: StoredSent): string | null {
  const diffs: string[] = [];
  const had: string[] = [];
  const expected = `${sent.date}T${sent.slotTime}`;
  if (r.bookingDateTime && r.bookingDateTime !== expected) {
    const sameDay = r.bookingDateTime.slice(0, 10) === sent.date;
    diffs.push(sameDay ? timeLabel(r.bookingDateTime.slice(11, 16)) : `${dayLabel(r.bookingDateTime.slice(0, 10))} at ${timeLabel(r.bookingDateTime.slice(11, 16))}`);
    had.push(sameDay ? timeLabel(sent.slotTime) : `${dayLabel(sent.date)} at ${timeLabel(sent.slotTime)}`);
  }
  if (typeof r.partySize === "number" && r.partySize !== sent.partySize) { diffs.push(`${r.partySize} guests`); had.push(`${sent.partySize} guests`); }
  return diffs.length ? `Changed in Now Book It: now ${diffs.join(", ")}. VenueFlow sent ${had.join(", ")}.` : null;
}

/** `sent`, with what the booking in Now Book It already has of what the
 *  event wants taken as done: its day, its time on that day, its guests, the
 *  client's name, email and phone (the owner made a change by hand that Now
 *  Book It wouldn't take from VenueFlow, a booking with a payment on it).
 *  Then it isn't shown as changed there. */
function asWanted(sent: StoredSent, r: Pick<Reservation, "bookingDateTime" | "partySize" | "diner">, want: DesiredReservation | null | undefined): StoredSent {
  if (!want) return sent;
  let out = sent;
  const day = r.bookingDateTime?.slice(0, 10);
  const time = r.bookingDateTime?.slice(11, 19);
  if (day && day === want.date) {
    if (out.date !== day) out = { ...out, date: day };
    if (time === want.startTime && (out.startTime !== time || out.slotTime !== time)) out = { ...out, startTime: time, slotTime: time };
  }
  if (typeof r.partySize === "number" && r.partySize === want.partySize && out.partySize !== r.partySize) out = { ...out, partySize: r.partySize };
  // The client's details, as Now Book It writes them (any case for the
  // email, any spacing for the phone).
  const g = r.diner;
  if (g) {
    const f = want.fields;
    const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
    if (f.firstName && g.firstName === f.firstName && out.firstName !== f.firstName) out = { ...out, firstName: f.firstName };
    if (f.lastName && g.lastName === f.lastName && out.lastName !== f.lastName) out = { ...out, lastName: f.lastName };
    if (f.email && g.email?.toLowerCase() === f.email.toLowerCase() && out.email !== f.email) out = { ...out, email: f.email };
    if (f.mobileNumber && digits(g.phone) === digits(f.mobileNumber) && out.mobileNumber !== f.mobileNumber) out = { ...out, mobileNumber: f.mobileNumber };
  }
  return out;
}

/** What the last read of Now Book It found changed there, from `observed`. */
function driftOf(link: Pick<NbiLink, "observed">, sent: StoredSent): { time: boolean; day: boolean; party: boolean } | null {
  const o = link.observed as { bookingDateTime?: string | null; partySize?: number | null } | null;
  if (!o) return null;
  const time = !!o.bookingDateTime && o.bookingDateTime !== `${sent.date}T${sent.slotTime}`;
  const day = time && o.bookingDateTime!.slice(0, 10) !== sent.date;
  const party = typeof o.partySize === "number" && o.partySize !== sent.partySize;
  return time || party ? { time, day, party } : null;
}

async function checkDrift(run: Run, link: NbiLink): Promise<NbiLink | null> {
  if (link.state !== "live" || !link.nbiReservationId) return link;
  // A move whose answer was lost: the old booking reads as cancelled because
  // Now Book It moved it. The next run that sends finds the moved one
  // (resolvePending) before anything else; a live run always has by now.
  if (link.pendingRefToken) return link;
  let r: Reservation;
  try {
    r = await run.ctx.client.getReservation(link.nbiReservationId);
  } catch (e) {
    if (isNbiError(e) && e.kind === "not_found") { await markCancelledInNbi(run, link, "removed"); return null; }
    rethrow(e, run);
  }
  const want = run.plan.kind === "send" ? run.plan.reservations.find(x => x.linkKey === link.linkKey) : undefined;
  if (r.status === "X") {
    // Moved to another day in the diary (as the owner is asked to do for a
    // paid booking), or cancelled.
    const moved = await findMoved(run, link, want?.date);
    if (moved) return followMoved(run, link, moved, want);
    await markCancelledInNbi(run, link, "cancelled (or moved to another day)");
    return null;
  }
  if (r.status === "NS") { await markCancelledInNbi(run, link, "marked as a no-show"); return null; }
  const had = sentOf(link);
  // Changed by hand to what the event wants (a paid booking): done, not a
  // change made in Now Book It, and not refused any more.
  const sent = had ? asWanted(had, r, want) : null;
  const driftNote = sent ? driftText(r, sent) : null;
  const done = sent && sent !== had ? { sent, sentHash: hashFields(fieldsOf(sent)), refusedHash: null } : {};
  const row = await updateLinkRow(run, link.id, { observed: observedOf(r), driftNote, ...done });
  if (driftNote && driftNote !== link.driftNote) {
    run.lines.push({ action: "check", outcome: "info", linkId: link.id, summary: `${link.sectionName ?? link.sectionId} · ${driftNote}` });
    if (raisesAlerts(run)) await alertChanged(run, link, driftNote, r);
  }
  return row;
}

async function alertChanged(run: Run, link: NbiLink, driftNote: string, r: Pick<Reservation, "bookingDateTime" | "partySize">) {
  await raiseNbiAlert(run.ctx.ownerId, {
    kind: NBI_ALERT_KINDS.changed,
    title: `${run.who}'s booking was changed in Now Book It (${link.sectionName ?? "its area"})`,
    body: `${driftNote}\n\nVenueFlow hasn't changed the event. What to do: if Now Book It is right, update the event in VenueFlow. If VenueFlow is right, open the event and press "Send now" to put VenueFlow's version back.`,
    bookingId: run.data.booking?.id ?? null,
    dedupe: [link.id, r.bookingDateTime, r.partySize],
  });
}

async function checkArea(run: Run, d: DesiredReservation, link: NbiLink | null) {
  let result;
  try {
    result = await checkAreaOpen(run.ctx.client, d);
  } catch (e) {
    if (failureKind(e) === "refused") return; // e.g. the window is already in the past
    rethrow(e, run);
  }
  const title = areaOpenTitle(d, run.who);
  const wasOpen = link?.areaOpen === true;
  if (link) await updateLinkRow(run, link.id, { areaOpen: result.open, areaCheckedAt: new Date(), areaNote: result.open ? title.slice(0, 300) : null });
  if (result.open) {
    run.lines.push({ action: "check", outcome: "info", linkId: link?.id ?? null, summary: `${say(d)} · can still be booked online ${rangeLabel(d.clearFrom, d.clearTo)}: block it out in Now Book It` });
    if (raisesAlerts(run)) {
      // One alert per event, area and day: kept up to date with the event's
      // times, and unread again if the area was closed and is open again.
      await raiseNbiAlert(run.ctx.ownerId, {
        kind: NBI_ALERT_KINDS.areaOpen,
        title,
        body: areaOpenWhatToDo(d, result.times),
        bookingId: run.plan.bookingId,
        dedupe: [run.plan.bookingId, d.sectionId, d.date],
      }, { refresh: true, reopen: !wasOpen });
    }
  } else {
    run.lines.push({ action: "check", outcome: "info", linkId: link?.id ?? null, summary: `${say(d)} · closed to online bookings during the function` });
    if (link) await settleNbiAlert(run.ctx.ownerId, NBI_ALERT_KINDS.areaOpen, run.plan.bookingId, d.sectionId, d.date);
  }
}

// ─── Plans with something to fix ─────────────────────────────────────────────

/** The to-do for an event with something to fix. `heldFrom`: the event's
 *  bookings, when its changes are held back (what is held is said, and kept
 *  up to date as the event changes). */
async function raiseProblems(run: Run, heldFrom: NbiLink[] | null = null) {
  const { plan } = run;
  if (run.ctx.preview || plan.problems.length === 0 || !run.data.booking) return;
  const day = plan.reservations[0]?.date;
  const what = heldFrom ? heldWords(run, heldFrom) : "";
  const tail = heldFrom || plan.kind !== "send"
    ? `${what ? `Held back until then: ${what}.\n\n` : ""}VenueFlow hasn't cancelled or changed anything in Now Book It because of this.`
    : "Meanwhile VenueFlow keeps the event's other areas up to date in Now Book It.";
  const { dedupeKey } = await raiseNbiAlert(run.ctx.ownerId, {
    kind: NBI_ALERT_KINDS.needsMapping,
    title: `${run.who}${day ? ` (${dayLabel(day)})` : ""} needs a fix before Now Book It can be kept up to date`,
    body: `${plan.problems.map(p => p.message).join("\n\n")}\n\n${tail}`,
    bookingId: run.data.booking.id,
    dedupe: [plan.bookingId, ...plan.problems.map(p => p.message)],
  }, { refresh: true });
  // An older to-do for this event about something else is out of date.
  await settleBookingAlerts(run.ctx.ownerId, run.data.booking.id, [NBI_ALERT_KINDS.needsMapping], dedupeKey);
}

/** After a run that sends for real (or a check while sending for real):
 *  alerts whose problem has gone are marked read, so they leave the bell
 *  and the Overview. */
async function settleAfterRun(run: Run) {
  const b = run.data.booking;
  if (!b || !raisesAlerts(run)) return;
  const { plan } = run;
  const mine = [...run.links.values()].filter(l => l.connectionKey === run.ctx.connectionKey);
  const kinds: (typeof NBI_ALERT_KINDS)[keyof typeof NBI_ALERT_KINDS][] = [];
  // Every area the event needs is in Now Book It as VenueFlow has it (a
  // change Now Book It refused leaves the old one there), or, for "couldn't
  // add or change", waiting for its day.
  const inPlace = (d: DesiredReservation, waiting: boolean) => mine.some(l => l.linkKey === d.linkKey
    && ((l.state === "live" && l.sentHash === d.hash) || (waiting && l.state === "pending" && !!l.sendFrom)));
  if (plan.kind === "send" && plan.reservations.length > 0) {
    if (plan.reservations.every(d => inPlace(d, true))) kinds.push(NBI_ALERT_KINDS.conflict);
    if (plan.reservations.every(d => inPlace(d, false))) kinds.push(NBI_ALERT_KINDS.moveFailed);
  }
  if (plan.problems.length === 0) kinds.push(NBI_ALERT_KINDS.needsMapping);
  // Nothing cancelled or changed in Now Book It's diary is left unanswered.
  if (!mine.some(l => l.state === "nbi_cancelled") && !mine.some(l => ACTIVE.includes(l.state) && l.driftNote)) kinds.push(NBI_ALERT_KINDS.changed);
  await settleBookingAlerts(run.ctx.ownerId, b.id, kinds);
}

/** A cancelled event the older booking widget sent: VenueFlow can't cancel
 *  that booking, so the owner is told once to do it in Now Book It. */
async function legacyCancelled(run: Run) {
  const b = run.data.booking!;
  const day = dayLabel(localStamp(new Date(b.eventDate), run.ctx.tz).slice(0, 10));
  await raiseNbiAlert(run.ctx.ownerId, {
    kind: NBI_ALERT_KINDS.cancelByHand,
    title: `Cancel ${midSentence(run.who)}'s booking in Now Book It yourself (${day})`,
    body: `This function is cancelled in VenueFlow. The older booking-widget connection added it to Now Book It${b.nbiBookingId && !b.nbiBookingId.startsWith("manual-sync") ? ` (its number there: ${b.nbiBookingId})` : ""}, and VenueFlow can't cancel bookings made that way.\n\nWhat to do: find it in Now Book It's diary on ${day} and cancel it there.`,
    bookingId: b.id,
    dedupe: [b.id, b.nbiBookingId, "legacy_cancel"],
  });
}

// ─── Live run ────────────────────────────────────────────────────────────────

async function liveRun(run: Run) {
  const { plan, ctx } = run;
  const active = () => [...run.links.values()].filter(l => l.connectionKey === ctx.connectionKey && ACTIVE.includes(l.state));

  // Unfinished business first: lost answers, and bookings a move replaced.
  for (const l of active()) {
    let link = l;
    if (link.pendingRefToken) link = await resolvePending(run, link);
    if ((link.toCancelIds ?? []).length) link = await cancelLeftovers(run, link);
  }
  // A cancelled event's booking is only ever cancelled: one Now Book It
  // wouldn't cancel (a payment on it) and the owner then cancelled by hand
  // isn't "cancelled in Now Book It, press Send again".
  if (run.opts.checkDrift && plan.kind !== "cancel") for (const l of active()) await checkDrift(run, l);

  if (plan.kind === "cancel") {
    for (const l of active()) await cancelLink(run, l, plan.reason === "deleted" ? "the event was deleted" : "the event was cancelled");
    for (const l of [...run.links.values()].filter(x => x.connectionKey === ctx.connectionKey && x.state === "failed")) {
      await updateLinkRow(run, l.id, { state: "cancelled" });
    }
    return;
  }
  if (plan.kind === "leave") {
    if (active().length) await raiseProblems(run);
    if (plan.reason === "legacy" && run.data.booking?.status === "cancelled") await legacyCancelled(run);
    await settleAfterRun(run);
    return;
  }
  // "Send now": what Now Book It refused before is tried again, and a
  // booking cancelled in Now Book It in an area the event no longer uses
  // stops holding the new area back.
  if (run.opts.retryRefused) {
    for (const l of [...run.links.values()].filter(x => x.connectionKey === ctx.connectionKey && x.state === "failed")) {
      await updateLinkRow(run, l.id, { state: "cancelled" });
    }
    for (const l of replacedCancels(run)) await updateLinkRow(run, l.id, { state: "cancelled" });
  }
  const wanted = new Map(plan.reservations.map(d => [d.linkKey, d]));
  const byKey = new Map(active().map(l => [l.linkKey, l]));
  const missing = plan.reservations.filter(d => !byKey.has(d.linkKey));
  let extra = active().filter(l => !wanted.has(l.linkKey));
  // A space of the event can't be worked out (renamed, deleted or unlinked in
  // Settings) and its area was sent: the guests can't be split right, so
  // nothing is changed, added or cancelled until it is put right (the to-do
  // says so). A space that was never sent, or an area the event left,
  // doesn't hold the others back (see heldBack).
  const held = heldBack(run, active());
  if (held) await logHeld(run, active());
  // An area held whole that now needs fewer bookings (fewer tables or rounds,
  // or its table join instead of one booking per table): the bookings it no
  // longer needs are cancelled first, so a kept one can grow onto the tables
  // they free (a join booking needs every table of the area).
  if (!held) {
    const heldAreas = new Set(plan.reservations.filter(d => d.hold).map(d => d.sectionId));
    const spare = extra.filter(l => { const a = holdAreaOf(l.linkKey); return !!a && heldAreas.has(a); });
    for (const l of spare) await cancelLink(run, run.links.get(l.id)!, "fewer bookings now hold the area");
    extra = extra.filter(l => !spare.includes(l));
  }
  // A different area for the event: move the booking rather than cancel and
  // re-add. An area Now Book It refused before is a move too, so the old
  // booking stays if it is refused again; one cancelled in Now Book It isn't
  // (see replacedCancels).
  const pairs: [NbiLink, DesiredReservation][] = [];
  if (!held) {
    for (const l of extra.filter(x => x.state === "live" && x.nbiReservationId)) {
      const d = missing.find(m => !pairs.some(p => p[1] === m) && blockedKey(run, m.linkKey) !== "nbi_cancelled");
      if (d) pairs.push([l, d]);
    }
  }
  // A held event still wants the areas it plans.
  if (held) for (const l of active().filter(x => wanted.has(x.linkKey))) await keptWanted(run, l);
  for (const [l, d] of pairs) {
    await keptWanted(run, l);
    await update(run, run.links.get(l.id)!, d);
    // Moved there: the area's old refusal is over.
    if (run.links.get(l.id)?.linkKey === d.linkKey) {
      for (const f of [...run.links.values()].filter(x => x.connectionKey === ctx.connectionKey && x.linkKey === d.linkKey && x.state === "failed")) {
        await updateLinkRow(run, f.id, { state: "cancelled" });
      }
    }
  }

  for (const d of held ? [] : plan.reservations) {
    if (pairs.some(p => p[1] === d)) continue;
    const link = byKey.get(d.linkKey);
    if (link && link.state === "live" && link.nbiReservationId) {
      await keptWanted(run, link);
      // The same area for other spaces (sharing it) changes nothing in Now
      // Book It, but is kept: a space later renamed or unlinked is told by it.
      if (JSON.stringify(link.spaceIds ?? []) !== JSON.stringify(d.spaceIds)) await updateLinkRow(run, link.id, spacesOf(d));
      await update(run, run.links.get(link.id)!, d);
      await patchStatus(run, run.links.get(link.id)!, d);
      continue;
    }
    if (link && link.state === "pending" && !link.nbiReservationId) { await create(run, d, link); continue; }
    if (link) continue;
    const blocked = blockedKey(run, d.linkKey);
    if (blocked === "nbi_cancelled") {
      run.lines.push({ action: "skip", outcome: "info", summary: `${say(d)} · cancelled in Now Book It, so not added again. Press "Send again" on the event if it should be.` });
      continue;
    }
    const gone = replacedCancels(run)[0];
    if (gone) {
      run.lines.push({ action: "skip", outcome: "info", summary: notAddedFor(d, gone) });
      continue;
    }
    if (blocked === "refused" && !run.opts.retryRefused) {
      const failed = latestFailed(run, d.linkKey);
      if (failed?.refusedHash === d.hash) continue;
      if (failed) await updateLinkRow(run, failed.id, { state: "cancelled" });
    }
    await create(run, d, null);
  }
  if (!held) {
    for (const l of extra) {
      if (pairs.some(p => p[0] === l)) continue;
      await cancelLink(run, run.links.get(l.id)!, "the event no longer uses this area");
    }
  }
  await raiseProblems(run, held ? active() : null);

  // Keep-clear areas: check after anything was sent or moved, or when asked.
  // When Now Book It wouldn't take the booking, the area is checked too: it
  // may well still be open online.
  for (const d of plan.reservations.filter(x => x.keepClear)) {
    const link = active().find(l => l.linkKey === d.linkKey && l.state === "live");
    if (link) {
      if (run.touched.has(d.linkKey) || run.opts.checkAreas) await checkArea(run, d, link);
      continue;
    }
    const refused = [...run.links.values()].some(l => l.connectionKey === ctx.connectionKey && l.linkKey === d.linkKey && l.state === "failed");
    if (refused) await checkArea(run, d, null);
  }
  await settleAfterRun(run);
}

/** Kept when the event was cancelled (a payment on it), and the event wants
 *  the booking again (in its area or another): "cancel it yourself" no
 *  longer applies. */
async function keptWanted(run: Run, link: NbiLink) {
  if (link.lastError !== PAID_CANCEL || !link.nbiReservationId) return;
  await updateLinkRow(run, link.id, { lastError: null });
  if (raisesAlerts(run)) await settleNbiAlert(run.ctx.ownerId, NBI_ALERT_KINDS.cancelByHand, link.id, link.nbiReservationId, "cancel");
}

/** A space of the event can't be worked out while a booking it had for an
 *  area it no longer plans is still in Now Book It (or waiting to be sent):
 *  that booking may be the space's, so the event's changes are held back.
 *  Not when the event plainly left that area: none of the spaces it was sent
 *  for is still on the event, and none of the event's space names Settings
 *  doesn't know was one of them (it could be a renamed space). A booking
 *  sent before its spaces were recorded is never taken as left. */
function heldBack(run: Run, active: NbiLink[]): boolean {
  return isHeld(run.plan, active);
}

/** heldBack for a plan and the connection's pending and live links (the
 *  event panel shows it too). */
export function isHeld(plan: NbiPlan, active: Pick<NbiLink, "linkKey" | "spaceIds" | "spaceNames">[]): boolean {
  if (!plan.freeze || plan.kind !== "send") return false;
  const onEvent = new Set(plan.spaceIds ?? []);
  const unknown = new Set(plan.unmatchedNames ?? []);
  const left = (l: Pick<NbiLink, "spaceIds" | "spaceNames">) => {
    const ids = l.spaceIds ?? [];
    return ids.length > 0 && !ids.some(id => onEvent.has(id)) && !(l.spaceNames ?? []).some(n => unknown.has(n.trim().toLowerCase()));
  };
  return active.some(l => !plan.reservations.some(d => d.linkKey === l.linkKey) && !left(l));
}

/** Why a held event's bookings are left as they are, and what that leaves
 *  undone, in one line. */
function heldLine(run: Run, active: NbiLink[]): string {
  const what = heldWords(run, active);
  return `${run.plan.problems[0]?.message ?? "A space of this event can't be worked out."} Until then, VenueFlow leaves its Now Book It bookings as they are${what ? ` (held back: ${what})` : ""}.`;
}

/** A held run says so: to "Send now" always, and in the sync log once per
 *  change (not again on every daily sweep while nothing changes). */
async function logHeld(run: Run, active: NbiLink[]) {
  const summary = heldLine(run, active);
  run.held = summary;
  let last: string | null = null;
  if (!run.opts.explicitSend) {
    try { last = await lastSyncSummary(run.ctx.ownerId, run.plan.bookingId, { notChecks: true }); } catch { last = null; }
  }
  if (run.opts.explicitSend || last !== summary.slice(0, 500)) run.lines.push({ action: "skip", outcome: "info", summary });
}

/** What a held event leaves undone, in words ("" when nothing). */
function heldWords(run: Run, active: NbiLink[]): string {
  const parts: string[] = [];
  for (const d of run.plan.reservations) {
    const l = active.find(x => x.linkKey === d.linkKey);
    const sent = l ? sentOf(l) : null;
    if (!l) parts.push(`${d.sectionName} on ${dayLabel(d.date)} at ${timeLabel(d.startTime)} for ${d.partySize} guests isn't added`);
    else if (sent && hashFields(fieldsOf(sent)) !== d.hash) parts.push(`${d.sectionName} isn't changed (${describeChanges(changesFor(sent, d), sent, d)})`);
  }
  for (const l of active.filter(x => !run.plan.reservations.some(d => d.linkKey === x.linkKey))) {
    const sent = sentOf(l);
    parts.push(`${l.sectionName ?? l.sectionId}${sent ? ` on ${dayLabel(sent.date)}` : ""} isn't moved or cancelled`);
  }
  return parts.join("; ");
}

function latestFailed(run: Run, key: string): NbiLink | undefined {
  return [...run.links.values()].filter(l => l.connectionKey === run.ctx.connectionKey && l.linkKey === key && l.state === "failed").sort((a, b) => b.id - a.id)[0];
}

/** This connection's bookings cancelled in Now Book It's diary, in areas the
 *  event no longer uses: a new area isn't added by itself in their place
 *  (the owner was told VenueFlow won't add it again) until "Send now". */
function replacedCancels(run: Run): NbiLink[] {
  const keys = new Set(run.plan.reservations.map(d => d.linkKey));
  return [...run.links.values()].filter(l => l.connectionKey === run.ctx.connectionKey && l.state === "nbi_cancelled" && !keys.has(l.linkKey));
}

const notAddedFor = (d: DesiredReservation, gone: NbiLink) =>
  `${say(d)} · not added: the booking in ${gone.sectionName ?? gone.sectionId} was cancelled in Now Book It. Press "Send now" on the event if it should be.`;

/** Why a missing area isn't simply added: cancelled in Now Book It (until
 *  "Send again"), or refused before. */
function blockedKey(run: Run, key: string): "nbi_cancelled" | "refused" | null {
  const rows = [...run.links.values()].filter(l => l.connectionKey === run.ctx.connectionKey && l.linkKey === key).sort((a, b) => b.id - a.id);
  const latest = rows[0];
  if (!latest) return null;
  if (latest.state === "nbi_cancelled") return "nbi_cancelled";
  if (latest.state === "failed") return "refused";
  return null;
}

// ─── Preview run ─────────────────────────────────────────────────────────────

async function previewRun(run: Run) {
  const { plan, ctx } = run;
  const paused = ctx.writesPaused && ctx.row.mode === "live" ? ` (${WRITES_PAUSED_MESSAGE})` : "";
  const would = (summary: string, action: SyncLine["action"] = "create") => run.lines.push({ action, outcome: "would", summary: `${summary}${paused}` });
  const activeNow = () => [...run.links.values()].filter(l => l.connectionKey === ctx.connectionKey && ACTIVE.includes(l.state));
  if (run.opts.checkDrift && plan.kind !== "cancel") for (const l of activeNow()) await checkDrift(run, l);
  // As the check left them (a booking followed to another day, or cancelled).
  const active = activeNow();
  if (plan.kind === "cancel") {
    for (const l of active) would(`${l.sectionName ?? l.sectionId} · would cancel the booking in Now Book It (${plan.reason === "deleted" ? "the event was deleted" : "the event was cancelled"})`, "cancel");
    return;
  }
  if (plan.kind === "leave") {
    run.lines.push({ action: "skip", outcome: "info", summary: plan.message });
    return;
  }
  const byKey = new Map(active.map(l => [l.linkKey, l]));
  const held = heldBack(run, active);
  if (held) run.lines.push({ action: "skip", outcome: "info", summary: heldLine(run, active) });
  for (const d of held ? [] : plan.reservations) {
    const link = byKey.get(d.linkKey);
    const sent = link ? sentOf(link) : null;
    if (sent && link?.nbiReservationId) {
      if (hashFields(fieldsOf(sent)) === d.hash) continue;
      would(`${say(d)} · would change ${describeChanges(changesFor(sent, d), sent, d)}`, "update");
      continue;
    }
    if (blockedKey(run, d.linkKey) === "nbi_cancelled") { run.lines.push({ action: "skip", outcome: "info", summary: `${say(d)} · cancelled in Now Book It, so not added again` }); continue; }
    const gone = run.opts.retryRefused ? undefined : replacedCancels(run)[0];
    if (gone) { run.lines.push({ action: "skip", outcome: "info", summary: notAddedFor(d, gone) }); continue; }
    if (d.sendFrom && d.sendFrom > run.today) { would(`${say(d)} · would send it from ${dayLabel(d.sendFrom)} (Now Book It doesn't take bookings that far ahead yet)`, "wait"); continue; }
    let found: { slot: ChosenSlot | null; dayHasServices: boolean };
    try {
      found = await findSlot(run, d);
    } catch (e) {
      if (failureKind(e) !== "refused") rethrow(e, run);
      run.lines.push({ action: "refused", outcome: "would", summary: `${say(d)} · wouldn't be added: ${refusal(e as NbiError, d).text}` });
      if (d.keepClear) await checkArea(run, d, null);
      continue;
    }
    if (!found.slot) {
      const from = await deferredFrom(run, d);
      if (from && from > run.today) { would(`${say(d)} · would send it from ${dayLabel(from)} (Now Book It doesn't take bookings that far ahead yet)`, "wait"); continue; }
      run.lines.push({ action: "refused", outcome: "would", summary: `${say(d)} · wouldn't fit: Now Book It has no table free for ${d.partySize} within an hour of ${timeLabel(d.startTime)}` });
      if (d.keepClear) await checkArea(run, d, null);
      continue;
    }
    const off = found.slot.time !== d.startTime ? ` (Now Book It's nearest time to ${timeLabel(d.startTime)})` : "";
    would(d.hold
      ? `${say(d)} · would hold ${heldWhat(d.hold, d.partySize)} at ${timeLabel(found.slot.time)}${off}${d.fields.statusId ? ", confirmed" : ""}`
      : `${say(d)} · would add ${d.partySize} guests at ${timeLabel(found.slot.time)}${off}${d.fields.statusId ? ", confirmed" : ""}`);
    if (d.keepClear) await checkArea(run, d, null);
  }
  for (const l of active.filter(x => !plan.reservations.some(d => d.linkKey === x.linkKey))) {
    if (held) continue;
    would(`${l.sectionName ?? l.sectionId} · would cancel the booking (the event no longer uses this area)`, "cancel");
  }
  if (run.opts.checkAreas) {
    for (const d of plan.reservations.filter(x => x.keepClear)) {
      const link = active.find(l => l.linkKey === d.linkKey && l.state === "live");
      if (link) await checkArea(run, d, link);
    }
  }
  await settleAfterRun(run);
}

// ─── Entry point ─────────────────────────────────────────────────────────────

/** The owner chose to send this event while writes are stopped on this
 *  server: a waiting link per area it needs records that choice, so the
 *  queue sends it once writes are allowed again (and it counts as chosen,
 *  even if it was confirmed before "Send for real"). */
async function keepForLater(run: Run) {
  if (run.plan.kind !== "send") return;
  const db = (await getDb())!;
  const active = new Set([...run.links.values()].filter(l => l.connectionKey === run.ctx.connectionKey && ACTIVE.includes(l.state)).map(l => l.linkKey));
  for (const d of run.plan.reservations) {
    if (active.has(d.linkKey) || blockedKey(run, d.linkKey) === "nbi_cancelled") continue;
    const [row] = await db.insert(nbiLinks).values({
      ownerId: run.ctx.ownerId, bookingId: run.plan.bookingId, linkKey: d.linkKey, connectionKey: run.ctx.connectionKey,
      sectionId: d.sectionId, sectionName: d.sectionName, serviceId: d.serviceId, refToken: makeRefToken(run.plan.bookingId), ...spacesOf(d),
      state: "pending", sendFrom: d.sendFrom,
    }).onConflictDoNothing().returning();
    if (row) run.links.set(row.id, row);
  }
}

/** "Send again" on a booking cancelled in Now Book It's diary: released, so
 *  it is added again; but one Now Book It moved to another day (it reads as
 *  cancelled) is followed instead, never added a second time. */
async function releaseForSendAgain(run: Run, id: number) {
  const link = run.links.get(id);
  if (!link || link.state !== "nbi_cancelled" || link.connectionKey !== run.ctx.connectionKey) return;
  const taken = [...run.links.values()].some(l => l.id !== id && l.linkKey === link.linkKey && ACTIVE.includes(l.state));
  const want = run.plan.kind === "send" ? run.plan.reservations.find(x => x.linkKey === link.linkKey) : undefined;
  const moved = taken ? null : await findMoved(run, link, want?.date);
  if (moved) { await followMoved(run, link, moved, want); return; }
  await updateLinkRow(run, id, { state: "cancelled" });
}

/** "a function" inside a sentence; a client's name as it is. */
export function midSentence(who: string): string {
  return /^A [a-z]/.test(who) ? `a${who.slice(1)}` : who;
}

function bookingsInWords(run: Run): string | null {
  const out = run.data.links
    .filter(l => l.connectionKey === run.ctx.connectionKey && ACTIVE.includes(l.state))
    .map(l => { const s = sentOf(l); return s ? `${dayLabel(s.date)} at ${timeLabel(s.slotTime)} in ${l.sectionName ?? l.sectionId}` : null; })
    .filter((x): x is string => !!x);
  return out.length ? [...new Set(out)].join("; ") : null;
}

/** Work out and (unless Preview only) send what Now Book It should have for
 *  one event. Never throws for Now Book It failures: the result says what to
 *  do next (retry at a time, or paused). Callers serialise per event. */
export async function reconcileBooking(ownerId: number, bookingId: number, opts: ReconcileOptions = {}): Promise<ReconcileResult> {
  // The POS connection (the Function Tracker way) has its own engine.
  const conn = await getConnectionRow(ownerId);
  if (conn?.kind === "pos") return (await import("./posReconcile")).reconcilePosBooking(ownerId, bookingId, opts);
  const ctx = await loadContext(ownerId, opts);
  if (!("client" in ctx)) return { outcome: ctx.outcome, message: ctx.message, lines: [], plan: null, preview: true };
  const data = await loadBookingData(ownerId, bookingId);
  const plan = planFor(ctx, data, bookingId, { explicitSend: opts.explicitSend });
  const run: Run = {
    ctx, data, plan, opts, lines: [], links: new Map(data.links.map(l => [l.id, l])), touched: new Set(), followed: new Set(),
    today: localStamp(ctx.now, ctx.tz).slice(0, 10), who: data.booking ? eventName(data.booking.firstName) : "A deleted function",
  };
  const writesPaused = ctx.writesPaused && ctx.row.mode === "live" && !opts.forcePreview;
  const where = bookingsInWords(run);
  let result: ReconcileResult = { outcome: "done", lines: run.lines, plan, preview: ctx.preview, writesPaused, who: run.who, where };
  try {
    if (opts.sendAgain && !opts.forcePreview) await releaseForSendAgain(run, opts.sendAgain);
    if (ctx.preview) await previewRun(run); else await liveRun(run);
    if (run.held) result = { ...result, held: true, message: run.held };
    if (writesPaused && opts.explicitSend) await keepForLater(run);
  } catch (e) {
    if (e instanceof AuthStop) {
      await pauseForAuth(ctx, e.err);
      run.lines.push({ action: "error", outcome: "failed", summary: "Now Book It refused the key, so sending is paused until a new key is tested", httpStatus: e.err.status, requestId: e.err.requestId });
      result = { outcome: "paused", message: describeFailure(e.err, ctx.row.venueId).message, lines: run.lines, plan, preview: ctx.preview, who: run.who, where };
    } else if (e instanceof RetryLater) {
      // The owner chose this event and Now Book It failed before anything of
      // it was recorded: waiting links keep that choice, so the queue sends
      // it although it was confirmed before "Send for real".
      if (opts.explicitSend && !ctx.preview && ![...run.links.values()].some(l => l.connectionKey === ctx.connectionKey)) await keepForLater(run);
      result = { outcome: "retry", retryAt: e.at, message: e.why, lines: run.lines, plan, preview: ctx.preview, who: run.who, where };
    } else {
      throw e;
    }
  } finally {
    try {
      // A check while sending for real logs what it found in Now Book It; what
      // sending would do is shown to the owner, not logged as a Preview.
      const logged = opts.recordChecks ? run.lines.filter(l => l.outcome !== "would") : run.lines;
      await writeSyncLines(ownerId, bookingId, logged, { preview: ctx.preview && !opts.recordChecks });
    } catch (err) {
      console.error(`[nbi] couldn't write the sync log for owner ${ownerId} (non-fatal):`, err);
    }
  }
  return result;
}

/** Links for one event, for the event panel. */
export async function linksFor(ownerId: number, bookingId: number): Promise<NbiLink[]> {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(nbiLinks).where(and(eq(nbiLinks.ownerId, ownerId), eq(nbiLinks.bookingId, bookingId))).orderBy(asc(nbiLinks.id));
}

/** Bookings with something sent to (or waiting for) the current connection. */
export async function bookingIdsWithActiveLinks(ownerId: number, connectionKey: string): Promise<number[]> {
  return bookingIdsWithLinks(ownerId, connectionKey, ACTIVE);
}

/** Events an area change can affect: those in Now Book It or waiting to be,
 *  and those Now Book It refused (the refusal may have said to choose another
 *  area or service; a run with the same details doesn't try again). */
export async function bookingIdsForAreaChange(ownerId: number, connectionKey: string): Promise<number[]> {
  return bookingIdsWithLinks(ownerId, connectionKey, [...ACTIVE, "failed"]);
}

async function bookingIdsWithLinks(ownerId: number, connectionKey: string, states: string[]): Promise<number[]> {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.selectDistinct({ bookingId: nbiLinks.bookingId }).from(nbiLinks)
    .where(and(eq(nbiLinks.ownerId, ownerId), eq(nbiLinks.connectionKey, connectionKey), inArray(nbiLinks.state, states)));
  return rows.map(r => r.bookingId);
}
