/**
 * What Now Book It should have for one VenueFlow event: the planner.
 *
 * Pure: no database, no network, no clock except `now` passed in. The
 * reconcile engine (reconcile.ts) compares this plan with what was sent
 * (nbi_links) and makes the smallest set of calls; Preview only shows it.
 *
 * Rules (design.md D1-D4 with verify-code.md's corrections):
 * - Only confirmed events are sent. A date hold, a tentative event, or one
 *   that is finished or already started is left as it is.
 * - Something is cancelled in Now Book It only on a lifecycle fact: the event
 *   was cancelled (which is also what marking the enquiry lost does) or
 *   deleted. A space name that can't be matched, or a space with no area,
 *   never cancels anything: what was sent is left alone ("frozen") and the
 *   owner gets a to-do.
 * - Bookings that came from Now Book It's diary, and events the older
 *   booking-widget connection already sent (nbiBookingId set, nothing sent
 *   by this connection), are never planned, so nothing is sent twice.
 * - Date-only events (no start time) are refused: they'd land at midnight.
 * - Guests: the planning count; the client's final count only when it's
 *   above 0 and within what the event's spaces hold.
 * - End: the event's end time unless it's date-only or more than a day
 *   later (multi-day: Now Book It gets day 1); else the run sheet's end time;
 *   else 4 hours, with a warning. Now Book It sets a booking's length itself,
 *   so the end only shapes the notes and the keep-clear check.
 * - One Now Book It booking per area, guests split by the spaces' capacity.
 *   Or, for an area set to "hold every table" (areaHolds: the seats at each
 *   of its tables), one booking per table, largest first, so Now Book It
 *   seats each on a table of its size and the whole area is the function's.
 *   An event longer than Now Book It's booking length there (learned from
 *   the first booking) gets more rounds, each starting as the last ends.
 * - Beyond how far ahead Now Book It takes bookings: "will be sent from
 *   <date>", not a conflict.
 * - Notes at most 1000 characters, and the "VF#" reference always fits.
 * - Phone only when it can be written in international format; never a
 *   placeholder email; Now Book It never messages the client (comms:false,
 *   set by the client in platformClient.ts).
 * - Wall-clock values are in the venue's time zone, worked out from the
 *   stored instant (daylight saving safe).
 */
import { createHash } from "node:crypto";
import { isDateOnly, zonedWallTimeToDate } from "@shared/eventDate";
import { isImportedBooking } from "@shared/conversion";
import { spaceList } from "../availability";
import type { AvailabilityDay } from "./types";

export const DEFAULT_FUNCTION_MINUTES = 240;
export const SLOT_TOLERANCE_MINUTES = 60;
/** How far before the event the keep-clear check looks, for online bookings
 *  that start earlier and run into it. */
export const AREA_CHECK_LEAD_MINUTES = 90;
export const NOTES_MAX = 1000;
/** Now Book It's own limit on one booking. */
export const MAX_PARTY = 1000;
/** "Hold every table": at most this many rounds, and tables per area. */
export const MAX_HOLD_ROUNDS = 4;
export const MAX_HOLD_TABLES = 60;
const DAY_MS = 86_400_000;
export const BEFORE_LIVE_MESSAGE = "Confirmed before sending to Now Book It was turned on, so VenueFlow doesn't send it by itself. If it isn't in Now Book It yet, press \"Send now\", or send it from \"Send existing events\" in Settings → Integrations → Now Book It.";

// ─── Input ───────────────────────────────────────────────────────────────────

export type PlanBooking = {
  id: number;
  status: string | null;
  leadId: number | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  eventType: string | null;
  eventDate: Date | string;
  eventEndDate: Date | string | null;
  guestCount: number | null;
  finalGuestCount: number | null;
  spaceName: string | null;
  nbiBookingId: string | null;
  /** When the event was first confirmed (bookings.confirmedAt). */
  confirmedAt?: Date | string | null;
};

export type PlanSpace = { id: number; name: string; maxCapacity: number | null };

export type PlanMapping = {
  spaceId: number;
  sectionId: string;
  sectionName: string | null;
  serviceId: string | null;
  serviceName: string | null;
  keepClear: boolean;
  setupMinutes: number;
  packdownMinutes: number;
  includeDiaryOnlyTables: boolean;
  /** Chosen for the venue and system connected now (connectionKey matches). */
  current: boolean;
};

/** An area held whole, and how long Now Book It makes a booking there
 *  (learned), if known. `join`: a table join in Now Book It covering every
 *  table, with `seats` its one Capacity and `joinMin` its Min capacity (the
 *  only way Settings saves now). Without `join`, the older way: the seats at
 *  each of its tables, one booking per table, kept working until the owner
 *  switches the area to its join. A function
 *  then takes one booking for its guests there, never fewer than `joinMin`
 *  (Now Book It offers a join only once no single table can seat the party,
 *  so the Min capacity is set above the area's biggest table). */
export type AreaHold = { seats: number[]; minutes: number | null; join?: true; joinMin?: number };

/** The largest table join VenueFlow books (Now Book It takes up to 1000). */
export const MAX_JOIN_SEATS = 500;

/** connection.areaHolds as stored, cleaned: only areas with tables. */
export function readAreaHolds(raw: unknown): Record<string, AreaHold> {
  const out: Record<string, AreaHold> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const h = v as { seats?: unknown; minutes?: unknown; join?: unknown };
    const join = h.join === true;
    const seats = Array.isArray(h.seats) ? h.seats.filter((n): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) <= (join ? MAX_JOIN_SEATS : MAX_PARTY)).slice(0, join ? 1 : MAX_HOLD_TABLES) : [];
    if (!seats.length) continue;
    const minutes = Number.isInteger(h.minutes) && (h.minutes as number) > 0 ? h.minutes as number : null;
    if (join) {
      // A Min capacity that's missing or doesn't fit: the whole join, which only it can seat.
      const m = (v as { joinMin?: unknown }).joinMin;
      const joinMin = Number.isInteger(m) && (m as number) >= 1 && (m as number) <= seats[0] ? m as number : seats[0];
      out[id] = { seats, minutes, join: true, joinMin };
    } else out[id] = { seats, minutes };
  }
  return out;
}

export type PlanInput = {
  bookingId: number;
  /** null: the event was deleted. */
  booking: PlanBooking | null;
  tz: string;
  now: Date;
  /** Every space the owner has (active or not): events name spaces as text. */
  spaces: PlanSpace[];
  mappings: PlanMapping[];
  /** The client's phone from their contact or enquiry, as typed. */
  phone: string | null;
  /** The linked run sheet's end time, "HH:MM". */
  runsheetEndTime: string | null;
  /** The status id to give confirmed events (the owner's choice, else the
   *  suggested one), or null when Now Book It shows none. */
  statusId: string | null;
  functionTagId: string | null;
  /** Days ahead Now Book It takes bookings, when known. */
  horizonDays: number | null;
  /** Services known to be one-off events (exempt from the horizon). */
  eventServiceIds: string[];
  /** This connection has sent (or tried to send) something for this event. */
  hasLinks: boolean;
  /** ...and has it in Now Book It, or is sending it or waiting to (pending
   *  or live). Defaults to `hasLinks`. */
  hasActiveLinks?: boolean;
  /** When "Send for real" was turned on (only while it is on). An event
   *  confirmed before then, with nothing sent yet, waits for the owner to
   *  choose it: she may have added it to Now Book It by hand already. */
  liveSince?: Date | string | null;
  /** The owner chose this event ("Send existing events", "Send now"). */
  explicitSend?: boolean;
  /** Areas set to "hold every table", by area id. */
  areaHolds?: Record<string, AreaHold>;
};

// ─── Output ──────────────────────────────────────────────────────────────────

/** What VenueFlow sends for one area; also what's stored as `sent`. */
export type SentFields = {
  date: string;
  /** The event's start, "HH:mm:ss" (the slot booked may differ). */
  startTime: string;
  partySize: number;
  sectionId: string;
  /** The mapping's service, or null for "any service". */
  serviceId: string | null;
  includeDiaryOnlyTables: boolean;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  mobileNumber: string | null;
  notesBody: string;
  tagIds: string[];
  statusId: string | null;
};

export type DesiredReservation = {
  linkKey: string;
  sectionId: string;
  sectionName: string;
  serviceId: string | null;
  serviceName: string | null;
  includeDiaryOnlyTables: boolean;
  keepClear: boolean;
  setupMinutes: number;
  packdownMinutes: number;
  /** VenueFlow spaces that go to this area. */
  spaceNames: string[];
  spaceIds: number[];
  date: string;
  startTime: string;
  /** Venue-local "YYYY-MM-DDTHH:mm:ss". */
  startLocal: string;
  endLocal: string;
  /** Keep-clear window: set-up before the start to pack-down after the end. */
  clearFrom: string;
  clearTo: string;
  /** What the keep-clear check asks about (clearFrom less 90 minutes). */
  checkFrom: string;
  partySize: number;
  fields: SentFields;
  /** Hash of `fields`: a change means something must be sent. */
  hash: string;
  /** Venue-local date from which Now Book It takes it; null when it already does. */
  sendFrom: string | null;
  /** One table of an area held whole: which, and in which round. With
   *  `join`, the one booking on the area's table join (table 1 of 1), and
   *  the join's Min capacity and Capacity. */
  hold?: { table: number; of: number; round: number; rounds: number; seats: number; join?: { min: number; cap: number } };
};

export type PlanProblemCode =
  | "unmatched_space" | "unmapped_space" | "stale_mapping" | "no_space"
  | "not_confirmed" | "date_only" | "no_guests" | "no_contact" | "no_name";

export type PlanProblem = { code: PlanProblemCode; message: string };

export type PlanReason =
  | "deleted" | "cancelled" | "imported" | "legacy" | "finished" | "past" | "not_confirmed" | "before_live"
  | "date_only" | "no_space" | "not_mapped" | "no_guests" | "no_contact" | "no_name" | "ok";

export type NbiPlan = {
  bookingId: number;
  /** send: these reservations are wanted; cancel: cancel what was sent;
   *  leave: send nothing new and leave what was sent as it is. */
  kind: "send" | "cancel" | "leave";
  reason: PlanReason;
  /** One plain sentence for the owner. */
  message: string;
  reservations: DesiredReservation[];
  /** Don't cancel anything that isn't in `reservations`: a space couldn't be
   *  worked out, so it may still be wanted. */
  freeze: boolean;
  /** Things the owner should fix (raised as a to-do when something was sent). */
  problems: PlanProblem[];
  warnings: string[];
  /** Guest count used, and where it came from. */
  guests: { count: number; from: "planning" | "final" } | null;
  /** (send) Every space of the event found in Settings, linked or not. */
  spaceIds?: number[];
  /** (send) The event's space names not found in Settings, lower case. */
  unmatchedNames?: string[];
};

// ─── Time (venue-local wall clock) ───────────────────────────────────────────

/** "YYYY-MM-DDTHH:mm:ss" for an instant in `tz` (24-hour clock). */
export function localStamp(d: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:00`;
}

/** A usable IANA zone, falling back to Pacific/Auckland. */
export function safeTz(tz: string | null | undefined): string {
  if (tz) {
    try { new Intl.DateTimeFormat("en-NZ", { timeZone: tz }); return tz; } catch { /* fall through */ }
  }
  return "Pacific/Auckland";
}

export function addDaysYmd(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

const toMinutes = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

// ─── Words ───────────────────────────────────────────────────────────────────

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Fri 12 Mar" for "2027-03-12". */
export function dayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "6:00 pm" for "18:00" or "18:00:00". */
export function timeLabel(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const suffix = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function shortTime(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? String(h12) : `${h12}:${String(m).padStart(2, "0")}`;
}

/** "5–11 pm", "11 am–2:30 pm", or "10 pm–1 am (Sat 13 Mar)" across midnight. */
export function rangeLabel(fromStamp: string, toStamp: string): string {
  const fromT = fromStamp.slice(11, 16);
  const toT = toStamp.slice(11, 16);
  const fromPm = Number(fromT.slice(0, 2)) >= 12;
  const toPm = Number(toT.slice(0, 2)) >= 12;
  const nextDay = toStamp.slice(0, 10) !== fromStamp.slice(0, 10);
  const end = `${shortTime(toT)} ${toPm ? "pm" : "am"}${nextDay ? ` (${dayLabel(toStamp.slice(0, 10))})` : ""}`;
  if (!nextDay && fromPm === toPm) return `${shortTime(fromT)}–${end}`;
  return `${shortTime(fromT)} ${fromPm ? "pm" : "am"}–${end}`;
}

// ─── Guest details ───────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A real email to give Now Book It, or null (blank, invalid, or one of
 *  VenueFlow's placeholders such as nbi-123@unknown.local). */
export function usableEmail(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s || s.length > 250 || !EMAIL_RE.test(s)) return null;
  if (/@unknown\.local$/i.test(s)) return null;
  return s;
}

/** The country calling code for local numbers at a venue in `tz`. */
function countryCodeFor(tz: string): string | null {
  if (tz === "Pacific/Auckland" || tz === "Pacific/Chatham" || tz === "NZ") return "64";
  if (tz.startsWith("Australia/")) return "61";
  return null;
}

/** A phone number in international format ("+64211234567"), or null when it
 *  can't be made into one with confidence. */
export function internationalPhone(raw: string | null | undefined, tz: string): string | null {
  const s = (raw ?? "").replace(/[\s().\-–]/g, "");
  if (!s) return null;
  let out: string | null = null;
  if (/^\+[1-9]\d{6,18}$/.test(s)) out = s;
  else if (/^00[1-9]\d{6,17}$/.test(s)) out = `+${s.slice(2)}`;
  else {
    const cc = countryCodeFor(tz);
    if (cc && new RegExp(`^${cc}[1-9]\\d{7,10}$`).test(s)) out = `+${s}`;
    else if (cc && /^0[1-9]\d{6,10}$/.test(s)) out = `+${cc}${s.slice(1)}`;
  }
  return out && out.length <= 20 ? out : null;
}

// ─── Notes and references ────────────────────────────────────────────────────

/** "VF#1234-k3p9": in the booking's notes, so VenueFlow can find its own
 *  booking again if Now Book It's answer to a create was lost. */
export function makeRefToken(bookingId: number, random: () => number = Math.random): string {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  let s = "";
  for (let i = 0; i < 4; i++) s += letters[Math.floor(random() * letters.length)];
  return `VF#${bookingId}-${s}`;
}

export const REF_TOKEN_RE = /VF#\d+-[a-z0-9]{4}/;

/** The notes Now Book It gets: the body, cut to fit (`max` characters in
 *  all), then the reference. */
export function notesWithRef(body: string, ref: string, max: number = NOTES_MAX): string {
  const tail = ` [${ref}]`;
  const room = max - tail.length;
  const b = body.length > room ? `${body.slice(0, Math.max(0, room - 1)).trimEnd()}…` : body;
  return `${b}${tail}`;
}

// ─── Hashing ─────────────────────────────────────────────────────────────────

export function hashFields(f: SentFields): string {
  const ordered = [
    f.date, f.startTime, f.partySize, f.sectionId, f.serviceId, f.includeDiaryOnlyTables, f.firstName, f.lastName,
    f.email, f.mobileNumber, f.notesBody, [...f.tagIds].sort(), f.statusId,
  ];
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

// ─── Slots ───────────────────────────────────────────────────────────────────

/** The bookable time for an event starting at `wanted` ("HH:mm:ss"): the
 *  latest offered time at or before it, else the earliest after it, within
 *  an hour either way. */
export function pickSlot(times: string[], wanted: string, toleranceMinutes = SLOT_TOLERANCE_MINUTES): string | null {
  const w = toMinutes(wanted);
  const near = times.filter(t => /^\d{2}:\d{2}(:\d{2})?$/.test(t)).map(t => ({ t, m: toMinutes(t) })).filter(x => Math.abs(x.m - w) <= toleranceMinutes);
  const before = near.filter(x => x.m <= w).sort((a, b) => b.m - a.m)[0];
  if (before) return before.t.length === 5 ? `${before.t}:00` : before.t;
  const after = near.filter(x => x.m > w).sort((a, b) => a.m - b.m)[0];
  return after ? (after.t.length === 5 ? `${after.t}:00` : after.t) : null;
}

export type ChosenSlot = { serviceId: string; serviceName: string; time: string; isEvent: boolean };

/**
 * From an availability answer for the event's day, the service and time to
 * book in this area. The mapping's own service wins when Now Book It offers
 * it; otherwise a regular service is preferred over a one-off event, then
 * the time closest to the start.
 */
export function chooseSlot(days: AvailabilityDay[], want: { date: string; startTime: string; sectionId: string; serviceId: string | null; serviceName?: string | null }): ChosenSlot | null {
  const options: (ChosenSlot & { rank: number; gap: number })[] = [];
  for (const day of Array.isArray(days) ? days : []) {
    if (day?.date !== want.date) continue;
    for (const svc of Array.isArray(day.availableServices) ? day.availableServices : []) {
      const sec = (svc.availableSections ?? []).find(s => s.sectionId === want.sectionId);
      if (!sec) continue;
      const time = pickSlot(sec.availableTimes ?? [], want.startTime);
      if (!time) continue;
      const exact = !!want.serviceId && svc.serviceId === want.serviceId;
      const byName = !exact && !!want.serviceName && svc.serviceName?.trim().toLowerCase() === want.serviceName.trim().toLowerCase();
      if (want.serviceId && !exact && !byName) continue;
      const rank = exact ? 0 : byName ? 1 : svc.isEvent ? 3 : 2;
      options.push({ serviceId: svc.serviceId, serviceName: svc.serviceName, time, isEvent: !!svc.isEvent, rank, gap: Math.abs(toMinutes(time) - toMinutes(want.startTime)) });
    }
  }
  options.sort((a, b) => a.rank - b.rank || a.gap - b.gap);
  const best = options[0];
  return best ? { serviceId: best.serviceId, serviceName: best.serviceName, time: best.time, isEvent: best.isEvent } : null;
}

/** Times online guests can still book in `sectionId` between two
 *  venue-local stamps (the keep-clear check). */
export function openTimesInWindow(days: AvailabilityDay[], sectionId: string, fromStamp: string, toStamp: string): string[] {
  const out: string[] = [];
  for (const day of Array.isArray(days) ? days : []) {
    for (const svc of Array.isArray(day?.availableServices) ? day.availableServices : []) {
      for (const sec of svc.availableSections ?? []) {
        if (sec.sectionId !== sectionId) continue;
        for (const t of sec.availableTimes ?? []) {
          const stamp = `${day.date}T${t.length === 5 ? `${t}:00` : t}`;
          if (stamp >= fromStamp && stamp < toStamp) out.push(stamp);
        }
      }
    }
  }
  return [...new Set(out)].sort();
}

// ─── The plan ────────────────────────────────────────────────────────────────

const clean = (s: string | null | undefined, max: number) => {
  const t = (s ?? "").trim();
  return t ? t.slice(0, max) : null;
};

/**
 * Guests per area, by each area's share of the spaces' capacity (evenly
 * when one isn't known): largest remainders first, then at least 1 each,
 * taken from the largest. Adds up to `total` (or to one each when there are
 * fewer guests than areas), and no area gets more than Now Book It takes.
 */
export function splitGuests(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (n === 0) return [];
  if (total <= n) return weights.map(() => 1);
  const w = weights.every(x => x > 0) ? weights : weights.map(() => 1);
  const sum = w.reduce((a, b) => a + b, 0);
  const raw = w.map(x => (total * x) / sum);
  const parts = raw.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const byRemainder = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (const { i } of byRemainder) { if (left <= 0) break; parts[i]++; left--; }
  for (let i = 0; i < n; i++) {
    if (parts[i] > 0) continue;
    const big = parts.indexOf(Math.max(...parts));
    parts[big]--;
    parts[i] = 1;
  }
  return parts.map(x => Math.min(MAX_PARTY, x));
}

function leave(bookingId: number, reason: PlanReason, message: string, problems: PlanProblem[] = [], warnings: string[] = []): NbiPlan {
  return { bookingId, kind: "leave", reason, message, reservations: [], freeze: true, problems, warnings, guests: null };
}

export function planNbi(input: PlanInput): NbiPlan {
  const { bookingId, booking: b, hasLinks } = input;
  const tz = safeTz(input.tz);

  if (!b) {
    return hasLinks
      ? { bookingId, kind: "cancel", reason: "deleted", message: "The event was deleted, so its Now Book It booking is cancelled.", reservations: [], freeze: false, problems: [], warnings: [], guests: null }
      : leave(bookingId, "deleted", "The event was deleted.");
  }
  if (isImportedBooking({ leadId: b.leadId, eventType: b.eventType, email: b.email })) {
    return leave(bookingId, "imported", "This booking came from Now Book It's diary, so it isn't sent back.");
  }
  // The widget sent it, and nothing of this connection's is in Now Book It
  // for it (or waiting to be): what this connection once had was cancelled
  // or refused, so the widget's booking is the one there.
  if (b.nbiBookingId && !(input.hasActiveLinks ?? hasLinks)) {
    return leave(bookingId, "legacy", "The older booking-widget connection already sent this event to Now Book It, so it isn't sent again. Change or cancel it in Now Book It yourself.");
  }
  if (b.status === "cancelled") {
    return hasLinks
      ? { bookingId, kind: "cancel", reason: "cancelled", message: "The event is cancelled, so its Now Book It booking is cancelled.", reservations: [], freeze: false, problems: [], warnings: [], guests: null }
      : leave(bookingId, "cancelled", "The event is cancelled, so nothing is sent.");
  }
  if (b.status === "finished") return leave(bookingId, "finished", "The event has finished.");

  const start = new Date(b.eventDate);
  if (Number.isNaN(start.getTime())) return leave(bookingId, "date_only", "The event has no date.");
  if (isDateOnly(start)) {
    const p: PlanProblem = { code: "date_only", message: "The event has no start time, so it can't go into Now Book It. Add a start time." };
    return leave(bookingId, "date_only", p.message, hasLinks ? [p] : []);
  }
  if (start.getTime() <= input.now.getTime()) return leave(bookingId, "past", "The event has started or is over, so nothing more is sent.");
  if (b.status !== "confirmed") {
    const p: PlanProblem = { code: "not_confirmed", message: "The event isn't confirmed any more. Its Now Book It booking was left as it is: cancel it in Now Book It if it isn't going ahead." };
    return leave(bookingId, "not_confirmed", hasLinks ? p.message : "Only confirmed events are sent to Now Book It.", hasLinks ? [p] : []);
  }
  // Confirmed before "Send for real" was turned on and never sent: no
  // automatic backfill. The owner sends it from "Send existing events" or
  // with "Send now", so one she typed into Now Book It herself isn't doubled.
  if (!hasLinks && !input.explicitSend && input.liveSince && b.confirmedAt) {
    const confirmed = new Date(b.confirmedAt).getTime();
    const since = new Date(input.liveSince).getTime();
    if (Number.isFinite(confirmed) && Number.isFinite(since) && confirmed < since) {
      return leave(bookingId, "before_live", BEFORE_LIVE_MESSAGE);
    }
  }

  // ── Spaces → areas ──
  // Matched without regard to case; named in messages as the event has it.
  const names = spaceList(b.spaceName);
  const asTyped = (b.spaceName ?? "").split(",").map(s => s.trim()).filter(Boolean);
  if (names.length === 0) {
    const p: PlanProblem = { code: "no_space", message: "The event has no space, so VenueFlow can't tell which Now Book It area it goes in. Add a space." };
    return leave(bookingId, "no_space", p.message, hasLinks ? [p] : []);
  }
  const problems: PlanProblem[] = [];
  const warnings: string[] = [];
  let freeze = false;
  const matched: PlanSpace[] = [];
  const unmatchedNames: string[] = [];
  for (const [i, name] of names.entries()) {
    const found = input.spaces.filter(s => s.name.trim().toLowerCase() === name);
    if (found.length === 0) {
      freeze = true;
      unmatchedNames.push(name);
      problems.push({ code: "unmatched_space", message: `The event's space "${asTyped[i] ?? name}" isn't in Settings → Spaces (renamed or deleted?), so VenueFlow can't tell which Now Book It area it goes in. Pick the space again on the event.` });
      continue;
    }
    if (found.length > 1) warnings.push(`More than one space is called "${found[0].name}"; both are used.`);
    matched.push(...found);
  }
  type Group = { mappings: PlanMapping[]; spaces: PlanSpace[] };
  const groups = new Map<string, Group>();
  for (const space of matched) {
    const maps = input.mappings.filter(m => m.spaceId === space.id);
    const current = maps.filter(m => m.current);
    if (current.length === 0) {
      freeze = true;
      if (maps.length > 0) {
        problems.push({ code: "stale_mapping", message: `The Now Book It area for "${space.name}" was chosen for a different Now Book It venue or system. Check it in Settings → Integrations → Now Book It.` });
      } else {
        problems.push({ code: "unmapped_space", message: `"${space.name}" isn't linked to a Now Book It area, so nothing is sent for it. Choose an area in Settings → Integrations → Now Book It if it should be.` });
      }
      continue;
    }
    for (const m of current) {
      const g = groups.get(m.sectionId) ?? { mappings: [], spaces: [] };
      g.mappings.push(m);
      if (!g.spaces.some(s => s.id === space.id)) g.spaces.push(space);
      groups.set(m.sectionId, g);
    }
  }
  if (groups.size === 0) {
    const message = problems.some(p => p.code === "unmatched_space")
      ? problems.find(p => p.code === "unmatched_space")!.message
      : "None of this event's spaces goes to a Now Book It area, so nothing is sent.";
    // Only a to-do when something was sent before and is now being left alone.
    return leave(bookingId, "not_mapped", message, hasLinks || problems.some(p => p.code === "unmatched_space" || p.code === "stale_mapping") ? problems : [], warnings);
  }

  // ── Guests ──
  const capacityKnown = matched.length > 0 && matched.every(s => (s.maxCapacity ?? 0) > 0);
  const capacity = capacityKnown ? matched.reduce((n, s) => n + (s.maxCapacity ?? 0), 0) : null;
  const planning = (b.guestCount ?? 0) > 0 ? b.guestCount! : null;
  const final = b.finalGuestCount ?? null;
  let guests: NbiPlan["guests"] = null;
  if (final !== null && final > 0 && final <= (capacity ?? MAX_PARTY)) {
    guests = { count: final, from: "final" };
    if (planning !== null && planning !== final) warnings.push(`Uses the client's final guest count (${final}) instead of the planning count (${planning}).`);
  } else {
    if (final !== null && final > 0) {
      warnings.push(`The client's final guest count (${final}) is more than ${capacity !== null ? `the event's spaces hold (${capacity})` : "Now Book It takes in one booking"}, so ${planning !== null ? `the planning count (${planning}) is used` : "it isn't used"}.`);
    }
    if (planning !== null) guests = { count: Math.min(planning, MAX_PARTY * groups.size), from: "planning" };
  }
  if (!guests) {
    const p: PlanProblem = { code: "no_guests", message: "The event has no guest count, so VenueFlow can't tell Now Book It how many to seat. Add a guest count." };
    return leave(bookingId, "no_guests", p.message, hasLinks ? [p] : [], warnings);
  }

  // ── Who it's for ──
  const firstName = clean(b.firstName, 100);
  const lastName = clean(b.lastName, 200);
  const email = usableEmail(b.email);
  const mobileNumber = internationalPhone(input.phone, tz);
  if (!firstName && !lastName) {
    const p: PlanProblem = { code: "no_name", message: "The event has no client name, which Now Book It needs. Add the client's name." };
    return leave(bookingId, "no_name", p.message, hasLinks ? [p] : [], warnings);
  }
  if (!email && !mobileNumber) {
    const p: PlanProblem = { code: "no_contact", message: "Now Book It needs the client's email or a mobile number it can read. Add one to the event." };
    return leave(bookingId, "no_contact", p.message, hasLinks ? [p] : [], warnings);
  }
  if (input.phone && !mobileNumber) warnings.push("The client's phone number isn't sent: VenueFlow couldn't write it in international format (+64…).");

  // ── When ──
  const startLocal = localStamp(start, tz);
  const date = startLocal.slice(0, 10);
  const startTime = startLocal.slice(11);
  let end: Date | null = null;
  const endRaw = b.eventEndDate ? new Date(b.eventEndDate) : null;
  if (endRaw && !Number.isNaN(endRaw.getTime())) {
    if (!isDateOnly(endRaw) && endRaw.getTime() > start.getTime() && endRaw.getTime() - start.getTime() <= DAY_MS) end = endRaw;
    else if (endRaw.getTime() - start.getTime() > DAY_MS || (isDateOnly(endRaw) && endRaw.toISOString().slice(0, 10) > date)) {
      warnings.push("This event runs over more than one day: Now Book It gets the first day only.");
    }
  }
  if (!end && input.runsheetEndTime && /^\d{1,2}:\d{2}$/.test(input.runsheetEndTime.trim())) {
    const [h, m] = input.runsheetEndTime.trim().split(":").map(Number);
    if (h <= 23 && m <= 59) {
      const [y, mo, d] = date.split("-").map(Number);
      let e = zonedWallTimeToDate(y, mo, d, h, m, tz);
      if (e.getTime() <= start.getTime()) {
        const [y2, mo2, d2] = addDaysYmd(date, 1).split("-").map(Number);
        e = zonedWallTimeToDate(y2, mo2, d2, h, m, tz);
      }
      end = e;
    }
  }
  if (!end) {
    end = new Date(start.getTime() + DEFAULT_FUNCTION_MINUTES * 60_000);
    warnings.push(`The event has no end time, so VenueFlow assumed ${DEFAULT_FUNCTION_MINUTES / 60} hours.`);
  }
  const endLocal = localStamp(end, tz);

  // ── Areas and guest split ──
  const sections = [...groups.entries()].map(([sectionId, g]) => {
    const merged = {
      sectionId,
      sectionName: g.mappings.find(m => m.sectionName)?.sectionName ?? sectionId,
      // Spaces that disagree about the service leave the choice to Now Book It.
      serviceId: new Set(g.mappings.map(m => m.serviceId ?? "")).size === 1 ? g.mappings[0].serviceId : null,
      serviceName: new Set(g.mappings.map(m => m.serviceId ?? "")).size === 1 ? g.mappings[0].serviceName : null,
      includeDiaryOnlyTables: g.mappings.some(m => m.includeDiaryOnlyTables),
      keepClear: g.mappings.some(m => m.keepClear),
      setupMinutes: Math.max(0, ...g.mappings.filter(m => m.keepClear).map(m => m.setupMinutes)),
      packdownMinutes: Math.max(0, ...g.mappings.filter(m => m.keepClear).map(m => m.packdownMinutes)),
      spaceNames: g.spaces.map(s => s.name),
      spaceIds: g.spaces.map(s => s.id),
      weight: g.spaces.reduce((n, s) => n + (s.maxCapacity ?? 0), 0),
    };
    return merged;
  }).sort((a, b2) => a.sectionName.localeCompare(b2.sectionName, "en", { sensitivity: "base" }) || a.sectionId.localeCompare(b2.sectionId));

  const total = guests.count;
  const parts = splitGuests(total, sections.map(s => s.weight));
  if (sections.length > 1 && total < sections.length) warnings.push(`${total} guest${total === 1 ? "" : "s"} across ${sections.length} areas: each area holds at least 1.`);

  // ── How far ahead Now Book It takes bookings ──
  const today = localStamp(input.now, tz).slice(0, 10);
  const lastBookable = input.horizonDays !== null && input.horizonDays >= 0 ? addDaysYmd(today, input.horizonDays) : null;

  const eventLabel = (clean(b.eventType, 80) ?? "Function");
  const holds = input.areaHolds ?? {};
  const eventMinutes = Math.round((end.getTime() - start.getTime()) / 60_000);
  let heldSeats = 0;
  const notHeldAfter: string[] = [];
  const reservations: DesiredReservation[] = sections.flatMap((s, i) => {
    const clearFromD = new Date(start.getTime() - s.setupMinutes * 60_000);
    const clearToD = new Date(end!.getTime() + s.packdownMinutes * 60_000);
    const checkFromD = new Date(clearFromD.getTime() - AREA_CHECK_LEAD_MINUTES * 60_000);
    const one = (o: { linkKey: string; partySize: number; at: Date; notesBody: string; keepClear: boolean; hold?: DesiredReservation["hold"] }): DesiredReservation => {
      const atLocal = o.at.getTime() === start.getTime() ? startLocal : localStamp(o.at, tz);
      const atDate = atLocal.slice(0, 10);
      const fields: SentFields = {
        date: atDate,
        startTime: atLocal.slice(11),
        partySize: o.partySize,
        sectionId: s.sectionId,
        serviceId: s.serviceId,
        includeDiaryOnlyTables: s.includeDiaryOnlyTables,
        firstName,
        lastName,
        email,
        mobileNumber,
        notesBody: o.notesBody,
        tagIds: input.functionTagId ? [input.functionTagId] : [],
        statusId: input.statusId,
      };
      const exempt = !!s.serviceId && input.eventServiceIds.includes(s.serviceId);
      const sendFrom = lastBookable && !exempt && atDate > lastBookable && input.horizonDays !== null ? addDaysYmd(atDate, -input.horizonDays) : null;
      return {
        linkKey: o.linkKey,
        sectionId: s.sectionId,
        sectionName: s.sectionName,
        serviceId: s.serviceId,
        serviceName: s.serviceName,
        includeDiaryOnlyTables: s.includeDiaryOnlyTables,
        keepClear: o.keepClear,
        setupMinutes: s.setupMinutes,
        packdownMinutes: s.packdownMinutes,
        spaceNames: s.spaceNames,
        spaceIds: s.spaceIds,
        date: atDate,
        startTime: fields.startTime,
        startLocal: atLocal,
        endLocal,
        clearFrom: localStamp(clearFromD, tz),
        clearTo: localStamp(clearToD, tz),
        checkFrom: localStamp(checkFromD, tz),
        partySize: o.partySize,
        fields,
        hash: hashFields(fields),
        sendFrom,
        ...(o.hold ? { hold: o.hold } : {}),
      };
    };
    const hold = holds[s.sectionId];
    // A table join: one booking for the area's guests, which only the join
    // can seat (never fewer than its Min capacity, never more than it seats).
    const join = hold?.join ? { min: Math.min(hold.joinMin ?? hold.seats[0], hold.seats[0]), cap: hold.seats[0] } : null;
    const seats = join
      ? [Math.min(Math.max(parts[i], join.min), join.cap)]
      : (hold?.seats ?? [])
        .filter(n => Number.isInteger(n) && n > 0).map(n => Math.min(n, MAX_PARTY))
        .sort((a, b2) => b2 - a).slice(0, MAX_HOLD_TABLES);
    if (join && parts[i] < join.min) warnings.push(`${s.sectionName}: ${parts[i]} guest${parts[i] === 1 ? "" : "s"}, fewer than the smallest party its table join takes, so its booking is for ${join.min} (the join's Min capacity).`);
    if (join && parts[i] > join.cap) warnings.push(`${s.sectionName}: ${parts[i]} guests, more than its table join seats, so its booking is for ${join.cap}.`);
    if (seats.length === 0) {
      const notesBody = [
        "VenueFlow function",
        eventLabel,
        `${parts[i]} guest${parts[i] === 1 ? "" : "s"}`,
        `${rangeLabel(startLocal, endLocal)}`,
        sections.length > 1 ? `${s.sectionName} (${i + 1} of ${sections.length} areas)` : s.sectionName,
        "Please make changes in VenueFlow",
      ].join(" · ");
      return [one({ linkKey: `section:${s.sectionId}`, partySize: parts[i], at: start, notesBody, keepClear: s.keepClear })];
    }
    // Every table: one booking each, largest first, so Now Book It puts each
    // on a table of its size. Longer than a booking there: more rounds.
    heldSeats += join ? Math.max(join.cap, parts[i]) : seats.reduce((n, x) => n + x, 0);
    const minutes = holds[s.sectionId]?.minutes ?? null;
    const rounds = minutes && minutes > 0 && eventMinutes > minutes ? Math.min(MAX_HOLD_ROUNDS, Math.ceil(eventMinutes / minutes)) : 1;
    if (minutes && minutes > 0 && eventMinutes > minutes * MAX_HOLD_ROUNDS) {
      // Longer than the rounds VenueFlow books: the rest must be blocked by hand.
      const hhmm = localStamp(new Date(start.getTime() + minutes * MAX_HOLD_ROUNDS * 60_000), tz).slice(11, 16);
      const until = `${shortTime(hhmm)} ${Number(hhmm.slice(0, 2)) < 12 ? "am" : "pm"}`;
      notHeldAfter.push(`${s.sectionName} is held only until ${until}: Now Book It's bookings there last ${minutes} minutes, and VenueFlow books at most ${MAX_HOLD_ROUNDS} rounds. Block out ${s.sectionName} in Now Book It from ${until} until the function ends.`);
    }
    // A table join: one booking per round (same link keys as table 1, so
    // switching between the two moves that booking rather than adding one).
    const out: DesiredReservation[] = [];
    for (let r = 0; r < rounds; r++) {
      const at = new Date(start.getTime() + r * (minutes ?? 0) * 60_000);
      seats.forEach((n, k) => {
        const round = rounds > 1 ? `, round ${r + 1} of ${rounds}` : "";
        const notesBody = [
          "VenueFlow function",
          eventLabel,
          join ? `${parts[i]} guest${parts[i] === 1 ? "" : "s"}` : `${total} guest${total === 1 ? "" : "s"}`,
          `${rangeLabel(startLocal, endLocal)}`,
          join
            ? `${s.sectionName} held for the function on its table join${sections.length > 1 ? ` (${i + 1} of ${sections.length} areas)` : ""}${round}`
            : `${s.sectionName} held for the function: table ${k + 1} of ${seats.length}${round}`,
          "Please make changes in VenueFlow",
        ].join(" · ");
        out.push(one({
          linkKey: `section:${s.sectionId}#${r}.${k}`, partySize: n, at, notesBody,
          // One keep-clear check covers the area.
          keepClear: s.keepClear && r === 0 && k === 0,
          hold: { table: k + 1, of: seats.length, round: r + 1, rounds, seats: n, ...(join ? { join } : {}) },
        }));
      });
    }
    return out;
  });
  const holdAreas = sections.filter(s => (holds[s.sectionId]?.seats ?? []).some(n => Number.isInteger(n) && n > 0));
  warnings.push(...notHeldAfter);
  if (holdAreas.length === sections.length && heldSeats > 0 && heldSeats < total) {
    warnings.push(`The tables held seat ${heldSeats} in all, fewer than the ${total} guests.`);
  }
  if (!input.statusId) warnings.push("Now Book It shows no status that means confirmed, so these bookings stay Unconfirmed there.");
  const deferred = reservations.filter(r => r.sendFrom);
  const message = deferred.length === reservations.length
    ? `Now Book It doesn't take bookings that far ahead yet. VenueFlow will send it from ${dayLabel(deferred[0].sendFrom!)}.`
    : holdAreas.length
      ? `${reservations.length === 1 ? "One booking" : `${reservations.length} bookings`} in Now Book It, ${dayLabel(date)} from ${timeLabel(startTime)}: ${sections.map(s => {
        const mine = reservations.filter(r => r.sectionId === s.sectionId);
        if (mine[0]?.hold?.join) return `all of ${s.sectionName} on its table join (${mine[0].partySize} guests${mine.length > 1 ? `, ${mine.length} bookings` : ""})`;
        return mine[0]?.hold ? `every table of ${s.sectionName} (${mine.length} booking${mine.length === 1 ? "" : "s"})` : `${mine[0]?.partySize ?? 0} in ${s.sectionName}`;
      }).join(", ")}.`
      : `${reservations.length === 1 ? "One booking" : `${reservations.length} bookings`} in Now Book It: ${reservations.map(r => `${r.partySize} in ${r.sectionName}`).join(", ")}, ${dayLabel(date)} from ${timeLabel(startTime)}.`;
  // To-dos only matter when something is being held back.
  return {
    bookingId, kind: "send", reason: "ok", message, reservations, freeze, problems, warnings, guests,
    spaceIds: [...new Set(matched.map(s => s.id))], unmatchedNames,
  };
}

/** Days between two venue-local dates (b − a). */
export { daysBetween };
