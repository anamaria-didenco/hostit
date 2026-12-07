/**
 * A fake Now Book It platform API, in memory, for tests and local try-outs.
 * It follows the published Reservation API v1 and the webhooks event-list
 * endpoint closely enough to exercise VenueFlow's client: Bearer keys per
 * venue (401 / 403), availability with real seat times per section and
 * service, a notice period and a booking horizon, the 14-day list window,
 * create / patch / cancel with table allocation, 409s when nothing can seat
 * the party, a date change that returns a new id with movedFromBookingId,
 * 400 validation bodies, 501s, and webhooks that answer 404 until switched on.
 *
 * Use it two ways:
 *  - in process: `createFakeNbi().fetch` is a fetch-compatible transport;
 *  - over HTTP on this computer: `pnpm nbi:fake` (port 5491) and point
 *    NBI_PLATFORM_BASE_URL at it.
 *
 * All data is invented. It never contacts anything.
 */
import http from "node:http";
import { randomUUID } from "node:crypto";
import type { Reservation, ReservationStatus, UpdateReservationRequest, VenueTag } from "../types";

// ─── Model ───────────────────────────────────────────────────────────────────

export interface FakeTable {
  id: string;
  capacity: number;
  minCapacity?: number;
  /** Kept for the venue's own diary bookings. */
  diaryOnly?: boolean;
  /** Kept for walk-in guests. */
  walkInOnly?: boolean;
}

/** A table join set up in the layout: offered only once no single table can
 *  seat the party, to a party from `minCapacity` to `capacity`, lowest
 *  priority first, and only when every table in it is free. */
export interface FakeJoin {
  tableIds: string[];
  capacity: number;
  minCapacity: number;
  priority?: number;
  diaryOnly?: boolean;
}

export interface FakeSection {
  id: string;
  name: string;
  tables: FakeTable[];
  /** Table joins. Without any, tables are pushed together largest first. */
  joins?: FakeJoin[];
}

export interface FakeService {
  id: string;
  name: string;
  /** Weekdays it runs (0 = Sunday). Ignored for an event. */
  days?: number[];
  /** For an event (isEvent): the dates it runs. */
  dates?: string[];
  isEvent?: boolean;
  /** First and last seating, "HH:mm". */
  first: string;
  last: string;
  intervalMinutes: number;
  durationMinutes: number;
  sectionIds: string[];
  /** A section offered only on some weekdays by this service. */
  sectionDays?: Record<string, number[]>;
}

export interface FakeVenue {
  venueId: string;
  timezone: string;
  maxPartySize: number;
  horizonDays: number;
  noticeMinutes: number;
  changeWindowHours: number;
  takeaway?: boolean;
  /** Answer PATCH notes/tagIds with 501 (the docs disagree on this). */
  notesPatch501?: boolean;
  webhooksEnabled: boolean;
  sections: FakeSection[];
  services: FakeService[];
  statuses: ReservationStatus[];
  tags: VenueTag[];
}

export interface FakeKey {
  key: string;
  venueId: string;
  /** "webhooks:manage" is needed for the webhooks API. */
  permissions: string[];
  suspended?: boolean;
}

interface StoredReservation extends Reservation {
  _sectionId: string | null;
  _serviceId: string;
  _comms: boolean;
  _hasPayment: boolean;
}

export interface FakeRequestLog {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  /** Whether a Bearer key was sent. The key itself is never kept. */
  auth: "bearer" | "none" | "other";
  status: number;
}

export interface FakeFault {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Wait this long before answering (honours the caller's abort signal). */
  delayMs?: number;
  /** How many matching requests to fail (default 1). */
  times?: number;
  /** Only requests whose method and path match. */
  method?: string;
  pathIncludes?: string;
  /** Instead of answering, carry out the request, then drop the connection. */
  dropAfterHandling?: boolean;
}

export type FakeNbiOptions = {
  now?: () => Date;
  venues?: FakeVenue[];
  keys?: FakeKey[];
};

// ─── Demo data (invented) ────────────────────────────────────────────────────

export const DEMO_VENUE_ID = "1001";
export const DEMO_KEY = "test_key_demo_venue1001_a1b2";
export const DEMO_KEY_NO_WEBHOOKS = "test_key_demo_noperm_c3d4";

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

export function demoStatuses(): ReservationStatus[] {
  return [
    { id: "status_confirmed_old", code: "C", name: "Confirmed (old)", statusType: "confirmed", hide: true, order: 0 },
    { id: "status_unconfirmed", code: "U", name: "Unconfirmed", statusType: "unconfirmed", hide: false, order: 1 },
    { id: "status_confirmed", code: "C", name: "Confirmed", statusType: "confirmed", hide: false, order: 2 },
    { id: "status_function_confirmed", code: "C", name: "Function - confirmed", statusType: "confirmed", hide: false, order: 3 },
    { id: "status_seated_main", code: "S", name: "Seated - Main", statusType: "seated", hide: false, order: 5 },
    { id: "status_finished", code: "F", name: "Finished", statusType: "finished", hide: false, order: 6 },
    { id: "status_cancelled", code: "X", name: "Cancelled", statusType: "cancelled", hide: false, order: 7 },
    { id: "status_no_show", code: "NS", name: "No show", statusType: "noshow", hide: false, order: 8 },
  ];
}

export function demoTags(): VenueTag[] {
  return [
    { id: "tag_function", name: "Function", tagType: { id: "tagtype_occasion", name: "Occasion" }, icon: "star", online: false, order: 1 },
    { id: "tag_birthday", name: "Birthday", tagType: { id: "tagtype_occasion", name: "Occasion" }, icon: "cake", online: true, order: 2 },
    { id: "tag_allergy_nuts", name: "Nut allergy", tagType: { id: "tagtype_allergy", name: "Allergy" }, icon: "allergy", online: false, order: 3 },
    { id: "tag_vip", name: "VIP", icon: "crown", online: false, order: 4 },
  ];
}

/** A venue like a small restaurant with a function room. `today` is the
 *  venue-local date, used to place a one-off event 10 days ahead. */
export function demoVenue(today: string, venueId = DEMO_VENUE_ID): FakeVenue {
  return {
    venueId,
    timezone: "Pacific/Auckland",
    maxPartySize: 30,
    horizonDays: 90,
    noticeMinutes: 60,
    changeWindowHours: 2,
    webhooksEnabled: false,
    sections: [
      { id: "section_main", name: "Main Dining", tables: [
        { id: "table_1", capacity: 2 }, { id: "table_2", capacity: 2 }, { id: "table_3", capacity: 4 },
        { id: "table_4", capacity: 4 }, { id: "table_5", capacity: 6 }, { id: "table_6", capacity: 8 },
      ] },
      // Every courtyard table seats at least 2, so a scan for 1 guest misses it.
      { id: "section_courtyard", name: "Courtyard", tables: [
        { id: "table_c1", capacity: 2, minCapacity: 2 }, { id: "table_c2", capacity: 4, minCapacity: 2 },
        { id: "table_c3", capacity: 4, minCapacity: 2 }, { id: "table_c4", capacity: 6, minCapacity: 2 },
      ] },
      // Kept for the venue's own diary: hidden from online guests.
      { id: "section_private", name: "Private Room", tables: [
        { id: "table_p1", capacity: 12, minCapacity: 2, diaryOnly: true }, { id: "table_p2", capacity: 12, minCapacity: 2, diaryOnly: true },
      ] },
      // Single stools kept for walk-ins.
      { id: "section_bar", name: "Bar Leaners", tables: [
        { id: "table_b1", capacity: 1, walkInOnly: true }, { id: "table_b2", capacity: 1, walkInOnly: true }, { id: "table_b3", capacity: 2 },
      ] },
    ],
    services: [
      { id: "service_lunch", name: "Lunch", days: ALL_DAYS, first: "12:00", last: "14:00", intervalMinutes: 15, durationMinutes: 90,
        sectionIds: ["section_main", "section_courtyard", "section_bar"] },
      { id: "service_dinner", name: "Dinner", days: [2, 3, 4, 5, 6, 0], first: "17:30", last: "21:00", intervalMinutes: 15, durationMinutes: 120,
        sectionIds: ["section_main", "section_courtyard", "section_private", "section_bar"], sectionDays: { section_private: [5, 6] } },
      { id: "service_wine_dinner", name: "Winemaker's Dinner", isEvent: true, dates: [addDays(today, 10)], first: "18:30", last: "18:30",
        intervalMinutes: 30, durationMinutes: 180, sectionIds: ["section_private"] },
    ],
    statuses: demoStatuses(),
    tags: demoTags(),
  };
}

// ─── Date helpers (venue-local wall clock) ───────────────────────────────────

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}
function localNow(tz: string, now: Date): { date: string; time: string; stamp: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "00";
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  const time = `${get("hour")}:${get("minute")}:${get("second")}`;
  return { date, time, stamp: `${date}T${time}` };
}
/** Add minutes to a local "YYYY-MM-DDTHH:mm:ss" (wall-clock arithmetic). */
function addMinutes(stamp: string, mins: number): string {
  const d = new Date(`${stamp}Z`);
  d.setUTCMinutes(d.getUTCMinutes() + mins);
  return d.toISOString().slice(0, 19);
}
function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}
function fromMinutes(mins: number): string {
  return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}:00`;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
function validDate(s: string): boolean {
  return DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
}

// ─── The fake ────────────────────────────────────────────────────────────────

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };

export type FakeNbi = ReturnType<typeof createFakeNbi>;

export function createFakeNbi(opts: FakeNbiOptions = {}) {
  const now = opts.now ?? (() => new Date());
  const today = localNow("Pacific/Auckland", now()).date;
  const venues = new Map<string, FakeVenue>();
  for (const v of opts.venues ?? [demoVenue(today)]) venues.set(v.venueId, v);
  const keys: FakeKey[] = opts.keys ?? [
    { key: DEMO_KEY, venueId: DEMO_VENUE_ID, permissions: ["reservations", "webhooks:manage"] },
    { key: DEMO_KEY_NO_WEBHOOKS, venueId: DEMO_VENUE_ID, permissions: ["reservations"] },
  ];
  const reservations = new Map<string, Map<string, StoredReservation>>();
  const requests: FakeRequestLog[] = [];
  const faults: FakeFault[] = [];
  let seq = 0;

  const resvOf = (venueId: string) => {
    let m = reservations.get(venueId);
    if (!m) { m = new Map(); reservations.set(venueId, m); }
    return m;
  };

  const errorBody = (code: string, message: string, errors?: Record<string, string[]>) =>
    ({ code, message, requestId: randomUUID(), ...(errors ? { errors } : {}) });
  const validation = (message: string, errors: Record<string, string[]>): Answer =>
    ({ status: 400, body: errorBody("ValidationError", message, errors) });
  const detail = (status: number, text: string): Answer => ({ status, body: { detail: text } });

  // ── Seating ──
  function busyTables(v: FakeVenue, startStamp: string, mins: number, exceptId?: string): Set<string> {
    const end = addMinutes(startStamp, mins);
    const busy = new Set<string>();
    for (const r of resvOf(v.venueId).values()) {
      if (r.id === exceptId || r.status === "X" || r.status === "NS") continue;
      const rEnd = addMinutes(r.bookingDateTime, r.durationMinutes ?? 120);
      if (r.bookingDateTime < end && startStamp < rEnd) for (const t of r.tableIds) busy.add(t);
    }
    return busy;
  }

  function seat(v: FakeVenue, section: FakeSection, stamp: string, party: number, mins: number,
    flags: { diary?: boolean; walkIn?: boolean }, exceptId?: string): string[] | null {
    const busy = busyTables(v, stamp, mins, exceptId);
    const free = section.tables.filter(t => !busy.has(t.id) && (!t.diaryOnly || flags.diary) && (!t.walkInOnly || flags.walkIn));
    const single = free.filter(t => (t.minCapacity ?? 1) <= party && t.capacity >= party).sort((a, b) => a.capacity - b.capacity)[0];
    if (single) return [single.id];
    // The layout's table joins, when it has any: one every table of which is free.
    if (section.joins?.length) {
      const join = [...section.joins]
        .filter(j => (!j.diaryOnly || flags.diary) && j.minCapacity <= party && j.capacity >= party && j.tableIds.every(id => !busy.has(id)))
        .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))[0];
      return join ? [...join.tableIds] : null;
    }
    // Push tables together, largest first.
    const chosen: FakeTable[] = [];
    let seats = 0;
    for (const t of [...free].sort((a, b) => b.capacity - a.capacity)) {
      if ((t.minCapacity ?? 1) > party) continue;
      chosen.push(t);
      seats += t.capacity;
      if (seats >= party) return chosen.map(c => c.id);
    }
    return null;
  }

  function serviceRunsOn(s: FakeService, date: string): boolean {
    return s.isEvent ? (s.dates ?? []).includes(date) : (s.days ?? []).includes(weekday(date));
  }
  function sectionsFor(v: FakeVenue, s: FakeService, date: string): FakeSection[] {
    return s.sectionIds
      .filter(id => !s.sectionDays?.[id] || s.sectionDays[id].includes(weekday(date)))
      .map(id => v.sections.find(x => x.id === id))
      .filter((x): x is FakeSection => !!x);
  }
  function slotTimes(s: FakeService): string[] {
    const out: string[] = [];
    for (let m = toMinutes(s.first); m <= toMinutes(s.last); m += s.intervalMinutes) out.push(fromMinutes(m));
    return out;
  }
  function earliestBookable(v: FakeVenue): string {
    return addMinutes(localNow(v.timezone, now()).stamp, v.noticeMinutes);
  }
  function horizonEnd(v: FakeVenue): string {
    return addDays(localNow(v.timezone, now()).date, v.horizonDays);
  }

  // ── Auth ──
  function authorise(headers: Record<string, string>, venueId: string | null, api: "reservations" | "comms"): { key?: FakeKey; fail?: Answer } {
    const h = headers["authorization"] ?? "";
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    if (!m) return { fail: { status: 401, body: errorBody("UnauthorisedError", api === "comms" ? "Invalid API key" : "An API key is required") } };
    const key = keys.find(k => k.key === m[1]);
    if (api === "comms") {
      if (!key || key.suspended) return { fail: { status: 401, body: errorBody("UnauthorisedError", "Invalid API key") } };
      return { key };
    }
    if (!key || key.suspended || (venueId !== null && key.venueId !== venueId)) {
      return { fail: { status: 403, body: errorBody("ForbiddenError", "This API key can't be used for this venue") } };
    }
    return { key };
  }

  // ── Endpoints ──
  function availability(v: FakeVenue, q: URLSearchParams): Answer {
    const errors: Record<string, string[]> = {};
    const startRaw = q.get("startDate") ?? "";
    const endRaw = q.get("endDate") ?? startRaw;
    const partyRaw = q.get("partySize");
    const party = Number(partyRaw);
    const okForm = (s: string) => (DATE_RE.test(s) && validDate(s)) || (STAMP_RE.test(s) && validDate(s.slice(0, 10)));
    if (!startRaw) errors.startDate = ["startDate is required"];
    else if (!okForm(startRaw)) errors.startDate = ["startDate must be a local ISO date or datetime with no offset"];
    if (endRaw && !okForm(endRaw)) errors.endDate = ["endDate must be a local ISO date or datetime with no offset"];
    if (partyRaw === null) errors.partySize = ["partySize is required"];
    else if (!Number.isInteger(party) || party < 1) errors.partySize = ["partySize must be at least 1"];
    if (Object.keys(errors).length) return validation("Query parameters failed validation", errors);
    const startDate = startRaw.slice(0, 10);
    const endDate = endRaw.slice(0, 10);
    const fromStamp = STAMP_RE.test(startRaw) ? startRaw : `${startDate}T00:00:00`;
    const toStamp = STAMP_RE.test(endRaw) ? endRaw : `${endDate}T23:59:59`;
    if (toStamp < fromStamp) return validation("Query parameters failed validation", { endDate: ["endDate must be on or after startDate"] });
    if (endDate < localNow(v.timezone, now()).date) return validation("Query parameters failed validation", { query: ["The range is entirely in the past"] });
    if (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`) > 62 * 86_400_000) {
      return validation("Query parameters failed validation", { endDate: ["The fake only answers up to 62 days at a time"] });
    }
    if (party > v.maxPartySize) return validation("Query parameters failed validation", { partySize: [`partySize is over the venue's maximum of ${v.maxPartySize}`] });
    const flags = { diary: q.get("includeDiaryOnlyTables") === "true", walkIn: q.get("includeWalkInOnlyTables") === "true" };
    const onlyService = q.get("serviceId");
    const onlySection = q.get("sectionId");
    const earliest = earliestBookable(v);
    const horizon = horizonEnd(v);
    const days = [];
    for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
      const running = v.services.filter(s => serviceRunsOn(s, d));
      const availableServices = [];
      for (const s of running) {
        if (onlyService && s.id !== onlyService) continue;
        if (!s.isEvent && d > horizon) continue;
        const sections = [];
        for (const sec of sectionsFor(v, s, d)) {
          if (onlySection && sec.id !== onlySection) continue;
          const times = slotTimes(s).filter(t => {
            const stamp = `${d}T${t}`;
            return stamp >= fromStamp && stamp <= toStamp && stamp >= earliest && !!seat(v, sec, stamp, party, s.durationMinutes, flags);
          });
          if (times.length) sections.push({ sectionId: sec.id, sectionName: sec.name, availableTimes: times });
        }
        if (sections.length) {
          availableServices.push({
            serviceId: s.id, serviceName: s.name, continuesBack: false, continuesNext: false, isEvent: !!s.isEvent,
            policyAgreementRequired: false, availableSections: sections,
          });
        }
      }
      days.push({ venueId: v.venueId, date: d, isVenueOpen: running.length > 0, availableServices });
    }
    return { status: 200, body: days };
  }

  function list(v: FakeVenue, q: URLSearchParams): Answer {
    const start = q.get("startDate") ?? "";
    const end = q.get("endDate") ?? start;
    if (!start) return validation("Query parameters failed validation", { startDate: ["startDate is required"] });
    if (!validDate(start)) return validation("Query parameters failed validation", { startDate: ["A bare calendar date — a time component is not accepted"] });
    if (!validDate(end)) return validation("Query parameters failed validation", { endDate: ["A bare calendar date — a time component is not accepted"] });
    if (end < start) return validation("Query parameters failed validation", { endDate: ["endDate must be on or after startDate"] });
    if (end > addDays(start, 13)) return validation("Query parameters failed validation", { endDate: ["At most 14 days from startDate, counting both ends"] });
    const rows = [...resvOf(v.venueId).values()]
      .filter(r => r.bookingDateTime.slice(0, 10) >= start && r.bookingDateTime.slice(0, 10) <= end)
      .sort((a, b) => a.bookingDateTime.localeCompare(b.bookingDateTime))
      .map(publicView);
    return { status: 200, body: rows };
  }

  function publicView(r: StoredReservation): Reservation {
    const { _sectionId, _serviceId, _comms, _hasPayment, ...pub } = r;
    void _sectionId; void _serviceId; void _comms; void _hasPayment;
    return JSON.parse(JSON.stringify(pub));
  }

  function checkGuestFields(b: Record<string, unknown>, errors: Record<string, string[]>, creating: boolean) {
    const str = (k: string, max: number) => {
      if (b[k] === undefined) return;
      if (typeof b[k] !== "string") errors[k] = [`${k} must be a string`];
      else if ((b[k] as string).length > max) errors[k] = [`${k} must be at most ${max} characters`];
    };
    str("firstName", 100); str("lastName", 200); str("email", 250); str("mobileNumber", 20);
    str("companyName", 100); str("membershipNumber", 30); str("notes", 1000);
    if (typeof b.email === "string" && b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) errors.email = ["email must be a valid email address"];
    if (typeof b.mobileNumber === "string" && b.mobileNumber && !/^\+[1-9]\d{6,18}$/.test(b.mobileNumber)) errors.mobileNumber = ["mobileNumber must be in international format"];
    if (b.tagIds !== undefined) {
      if (!Array.isArray(b.tagIds) || b.tagIds.some(t => typeof t !== "string" || !t)) errors.tagIds = ["tagIds must be a list of tag ids"];
      else if (b.tagIds.length > 20) errors.tagIds = ["At most 20 tags"];
    }
    if (creating) {
      if (!b.firstName && !b.lastName) errors.firstName = ["At least one of firstName or lastName is required"];
      if (!b.email && !b.mobileNumber) errors.email = [...(errors.email ?? []), "At least one of email or mobileNumber is required"];
    }
  }

  function allocate(v: FakeVenue, svc: FakeService, sectionId: string | null, stamp: string, party: number, flags: { diary?: boolean; walkIn?: boolean }, exceptId?: string): { sectionId: string; tables: string[] } | null {
    const date = stamp.slice(0, 10);
    if (!serviceRunsOn(svc, date)) return null;
    if (!slotTimes(svc).includes(stamp.slice(11))) return null;
    const candidates = sectionsFor(v, svc, date).filter(s => !sectionId || s.id === sectionId);
    for (const sec of candidates) {
      const tables = seat(v, sec, stamp, party, svc.durationMinutes, flags, exceptId);
      if (tables) return { sectionId: sec.id, tables };
    }
    return null;
  }

  function create(v: FakeVenue, raw: unknown): Answer {
    if (v.takeaway) return detail(501, "Takeaway venues are not supported on this endpoint");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return validation("Request body failed validation", { body: ["A JSON object is required"] });
    const b = raw as Record<string, unknown>;
    const errors: Record<string, string[]> = {};
    if (typeof b.localBookingDateAndTime !== "string" || !b.localBookingDateAndTime) errors.localBookingDateAndTime = ["localBookingDateAndTime is required"];
    else if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(b.localBookingDateAndTime.slice(10))) errors.localBookingDateAndTime = ["Send the venue's local wall clock with no Z or offset"];
    else if (!(STAMP_RE.test(b.localBookingDateAndTime) || DATE_RE.test(b.localBookingDateAndTime))) errors.localBookingDateAndTime = ["localBookingDateAndTime must be a local ISO datetime"];
    if (b.partySize === undefined) errors.partySize = ["partySize is required"];
    else if (!Number.isInteger(b.partySize) || (b.partySize as number) < 1 || (b.partySize as number) > 1000) errors.partySize = ["partySize must be between 1 and 1000"];
    if (typeof b.serviceId !== "string" || !b.serviceId) errors.serviceId = ["serviceId is required"];
    checkGuestFields(b, errors, true);
    if (Object.keys(errors).length) return validation("Request body failed validation", errors);
    const stamp = DATE_RE.test(b.localBookingDateAndTime as string) ? `${b.localBookingDateAndTime}T00:00:00` : (b.localBookingDateAndTime as string);
    const party = b.partySize as number;
    const svc = v.services.find(s => s.id === b.serviceId);
    if (!svc) return validation("Request body failed validation", { serviceId: ["No such service at this venue"] });
    if (party > v.maxPartySize) return validation("Request body failed validation", { partySize: [`Over the venue's maximum party size of ${v.maxPartySize}`] });
    if (stamp < earliestBookable(v)) return validation("Request body failed validation", { localBookingDateAndTime: ["Inside the venue's minimum notice period"] });
    if (!svc.isEvent && stamp.slice(0, 10) > horizonEnd(v)) return validation("Request body failed validation", { localBookingDateAndTime: ["Beyond how far ahead the venue takes bookings"] });
    const wantSection = typeof b.sectionId === "string" && b.sectionId && b.sectionId !== "any" && b.sectionId !== "all" ? b.sectionId : null;
    const flags = { diary: b.includeDiaryOnlyTables === true, walkIn: b.includeWalkInOnlyTables === true };
    const placed = allocate(v, svc, wantSection, stamp, party, flags);
    if (!placed) return detail(409, `No table can seat ${party} at the requested time`);
    const id = `booking_${stamp.slice(0, 10)}_FAKE${String(++seq).padStart(9, "0")}_${now().getTime()}`;
    const ts = now().toISOString();
    const r: StoredReservation = {
      id,
      bookingRef: String(90000000 + seq),
      status: "U",
      statusId: "status_unconfirmed",
      reservationType: "Booking",
      bookingDateTime: stamp,
      durationMinutes: svc.durationMinutes,
      partySize: party,
      service: { id: svc.id, name: svc.name },
      diner: {
        id: `customer_fake${seq}`,
        ...(typeof b.firstName === "string" ? { firstName: b.firstName } : {}),
        ...(typeof b.lastName === "string" ? { lastName: b.lastName } : {}),
        ...(typeof b.email === "string" ? { email: b.email } : {}),
        ...(typeof b.mobileNumber === "string" ? { phone: b.mobileNumber } : {}),
      },
      tableIds: placed.tables,
      ...(wantSection ? { requestedSectionId: wantSection } : {}),
      tagIds: Array.isArray(b.tagIds) ? (b.tagIds as string[]) : [],
      optionsSelected: [],
      paymentDetails: { paymentType: "NoPayment", total: 0, paid: 0, state: "None" },
      ...(typeof b.notes === "string" ? { notes: b.notes } : {}),
      source: "api",
      subscribed: b.subscribed === true,
      createdAt: ts,
      updatedAt: ts,
      _sectionId: placed.sectionId,
      _serviceId: svc.id,
      _comms: b.comms === true,
      _hasPayment: false,
    };
    resvOf(v.venueId).set(id, r);
    return { status: 201, body: publicView(r) };
  }

  const REALLOCATING = ["localBookingDateAndTime", "partySize", "sectionId", "serviceId", "tableId"] as const;

  function patch(v: FakeVenue, id: string, raw: unknown): Answer {
    const r = resvOf(v.venueId).get(id);
    if (!r) return detail(404, `Reservation not found: ${id}`);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return validation("Request body failed validation", { body: ["A JSON object is required"] });
    const known: (keyof UpdateReservationRequest)[] = [
      "localBookingDateAndTime", "partySize", "sectionId", "serviceId", "tableId", "firstName", "lastName", "email", "mobileNumber",
      "companyName", "membershipNumber", "notes", "tagIds", "selectedOptions", "status", "includeDiaryOnlyTables", "includeWalkInOnlyTables",
    ];
    // Unknown fields are ignored; an empty body is refused.
    const b = Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([k]) => (known as string[]).includes(k))) as Record<string, unknown>;
    if (Object.keys(b).length === 0) return validation("Request body failed validation", { body: ["Send at least one field to change"] });
    const errors: Record<string, string[]> = {};
    checkGuestFields(b, errors, false);
    if (b.partySize !== undefined && (!Number.isInteger(b.partySize) || (b.partySize as number) < 1 || (b.partySize as number) > 1000)) errors.partySize = ["partySize must be between 1 and 1000"];
    if (b.localBookingDateAndTime !== undefined && (typeof b.localBookingDateAndTime !== "string" || !STAMP_RE.test(b.localBookingDateAndTime))) {
      errors.localBookingDateAndTime = ["localBookingDateAndTime must be a local ISO datetime with no offset"];
    }
    let newStatus: ReservationStatus | undefined;
    if (b.status !== undefined) {
      newStatus = v.statuses.find(s => s.id === b.status);
      if (!newStatus) errors.status = ["No such status at this venue"];
      else if (newStatus.code === "X") errors.status = ["Use the cancel endpoint to cancel"];
    }
    if (Object.keys(errors).length) return validation("Request body failed validation", errors);
    if (b.companyName !== undefined || b.membershipNumber !== undefined) {
      return detail(501, `Not implemented yet: ${["companyName", "membershipNumber"].filter(k => b[k] !== undefined).join(", ")}`);
    }
    if (v.notesPatch501 && (b.notes !== undefined || b.tagIds !== undefined)) return detail(501, "Not implemented yet: notes, tagIds");
    if (r.status === "X" || r.status === "NS") return detail(409, "This reservation is already cancelled");
    const statusOnly = Object.keys(b).every(k => k === "status");
    const reallocating = REALLOCATING.some(k => b[k] !== undefined);
    const nowStamp = localNow(v.timezone, now()).stamp;
    if (!statusOnly) {
      if (r.bookingDateTime <= nowStamp) return detail(409, "This reservation has already started");
      if (addMinutes(nowStamp, v.changeWindowHours * 60) >= r.bookingDateTime) {
        return detail(409, `This venue stops taking changes ${v.changeWindowHours} hour(s) before a reservation starts`);
      }
      if (r._hasPayment) return detail(501, "Changing a reservation that involves payment is not implemented yet");
    }
    const flags = { diary: b.includeDiaryOnlyTables === true, walkIn: b.includeWalkInOnlyTables === true };
    let target = r;
    if (reallocating) {
      const stamp = (b.localBookingDateAndTime as string | undefined) ?? r.bookingDateTime;
      const party = (b.partySize as number | undefined) ?? r.partySize;
      const svc = v.services.find(s => s.id === ((b.serviceId as string | undefined) ?? r._serviceId));
      if (!svc) return validation("Request body failed validation", { serviceId: ["No such service at this venue"] });
      if (party > v.maxPartySize) return validation("Request body failed validation", { partySize: [`Over the venue's maximum party size of ${v.maxPartySize}`] });
      if (stamp < earliestBookable(v)) return validation("Request body failed validation", { localBookingDateAndTime: ["Inside the venue's minimum notice period"] });
      let placed: { sectionId: string; tables: string[] } | null;
      if (typeof b.tableId === "string") {
        const sec = v.sections.find(s => s.tables.some(t => t.id === b.tableId));
        const table = sec?.tables.find(t => t.id === b.tableId);
        if (!sec || !table) return validation("Request body failed validation", { tableId: ["No such table at this venue"] });
        if ((table.diaryOnly && !flags.diary) || (table.walkInOnly && !flags.walkIn)) {
          return validation("Request body failed validation", { tableId: ["That table is diary-only or walk-in only"] });
        }
        placed = { sectionId: sec.id, tables: [table.id] }; // no availability check, as documented
      } else {
        const wantSection = typeof b.sectionId === "string" ? b.sectionId : r._sectionId;
        placed = allocate(v, svc, wantSection, stamp, party, flags, r.id);
      }
      if (!placed) return detail(409, `No table can seat ${party} at the requested time`);
      const ts = now().toISOString();
      if (stamp.slice(0, 10) !== r.bookingDateTime.slice(0, 10)) {
        // A different date: recreated on the new day, the original cancelled.
        const newId = `booking_${stamp.slice(0, 10)}_FAKE${String(++seq).padStart(9, "0")}_${now().getTime()}`;
        target = { ...r, id: newId, bookingRef: String(90000000 + seq), movedFromBookingId: r.id, createdAt: ts };
        r.status = "X"; r.statusId = "status_cancelled"; r.updatedAt = ts;
        resvOf(v.venueId).set(newId, target);
      }
      target.bookingDateTime = stamp;
      target.partySize = party;
      target.durationMinutes = svc.durationMinutes;
      target.service = { id: svc.id, name: svc.name };
      target._serviceId = svc.id;
      target._sectionId = placed.sectionId;
      target.tableIds = placed.tables;
      if (typeof b.sectionId === "string") target.requestedSectionId = b.sectionId;
    }
    const diner = { ...(target.diner ?? {}) };
    if (typeof b.firstName === "string") diner.firstName = b.firstName;
    if (typeof b.lastName === "string") diner.lastName = b.lastName;
    if (typeof b.email === "string") diner.email = b.email;
    if (typeof b.mobileNumber === "string") diner.phone = b.mobileNumber;
    target.diner = diner;
    if (typeof b.notes === "string") target.notes = b.notes;
    if (Array.isArray(b.tagIds)) target.tagIds = b.tagIds as string[];
    if (newStatus) { target.status = newStatus.code; target.statusId = newStatus.id; }
    target.updatedAt = now().toISOString();
    return { status: 200, body: publicView(target) };
  }

  function cancel(v: FakeVenue, id: string): Answer {
    const r = resvOf(v.venueId).get(id);
    if (!r) return detail(404, `Reservation not found: ${id}`);
    if (r.status === "X" || r.status === "NS") return detail(409, "This reservation is already cancelled");
    if (r.bookingDateTime <= localNow(v.timezone, now()).stamp) return detail(409, "This reservation has already started");
    if (r._hasPayment) return detail(501, "Cancelling a reservation that involves payment is not implemented yet");
    r.status = "X";
    r.statusId = "status_cancelled";
    r.updatedAt = now().toISOString();
    return { status: 200, body: { id: r.id, status: "X" } };
  }

  async function route(method: string, url: URL, headers: Record<string, string>, body: unknown): Promise<Answer> {
    const p = url.pathname.replace(/\/+$/, "");
    // ── Webhooks API ──
    if (p === "/api/comms/webhooks/events" && method === "GET") {
      const a = authorise(headers, null, "comms");
      if (a.fail) return a.fail;
      const v = venues.get(a.key!.venueId);
      if (!v || !v.webhooksEnabled) return { status: 404, body: errorBody("AppError", "Webhooks aren't switched on for this organisation.") };
      if (!a.key!.permissions.includes("webhooks:manage")) return { status: 403, body: errorBody("AppError", "Insufficient permissions for this operation.") };
      return { status: 200, body: { events: [
        { eventType: "booking.created", permission: "reservations:read", description: "A booking is created." },
        { eventType: "booking.updated", permission: "reservations:read", description: "A booking changes." },
        { eventType: "booking.seated", permission: "reservations:read", description: "A booking is seated." },
        { eventType: "booking.finished", permission: "reservations:read", description: "A booking is finished." },
        { eventType: "booking.cancelled", permission: "reservations:read", description: "A booking is cancelled." },
      ] } };
    }
    if (p.startsWith("/api/comms/")) {
      const a = authorise(headers, null, "comms");
      if (a.fail) return a.fail;
      return { status: 404, body: errorBody("AppError", "Webhooks aren't switched on for this organisation.") };
    }
    // ── Reservation API ──
    const m = /^\/api\/reservations\/venue\/([^/]+)(\/.*)?$/.exec(p);
    if (!m) return { status: 404, body: errorBody("NotFoundError", "No such endpoint") };
    const venueId = decodeURIComponent(m[1]);
    const rest = m[2] ?? "";
    const a = authorise(headers, venueId, "reservations");
    if (a.fail) return a.fail;
    const v = venues.get(venueId);
    if (!v) return { status: 404, body: errorBody("NotFoundError", `Venue not found: ${venueId}`) };
    if (rest === "/availability" && method === "GET") return availability(v, url.searchParams);
    if (rest === "" && method === "GET") return list(v, url.searchParams);
    if (rest === "/tags" && method === "GET") return { status: 200, body: [...v.tags].sort((x, y) => (x.order ?? 0) - (y.order ?? 0)) };
    if (rest === "/reservation-statuses" && method === "GET") return { status: 200, body: [...v.statuses].sort((x, y) => (x.order ?? 0) - (y.order ?? 0)) };
    if (rest === "/reservation" && method === "POST") return create(v, body);
    const rm = /^\/reservation\/([^/]+)(\/cancel)?$/.exec(rest);
    if (rm) {
      const id = decodeURIComponent(rm[1]);
      if (rm[2] && method === "POST") return cancel(v, id);
      if (!rm[2] && method === "GET") {
        const r = resvOf(v.venueId).get(id);
        return r ? { status: 200, body: publicView(r) } : { status: 404, body: errorBody("NotFoundError", `Reservation not found: ${id}`) };
      }
      if (!rm[2] && method === "PATCH") return patch(v, id, body);
    }
    return { status: 404, body: errorBody("NotFoundError", "No such endpoint") };
  }

  function takeFault(method: string, path: string): FakeFault | null {
    const i = faults.findIndex(f => (!f.method || f.method === method) && (!f.pathIncludes || path.includes(f.pathIncludes)));
    if (i < 0) return null;
    const f = faults[i];
    const left = (f.times ?? 1) - 1;
    if (left <= 0) faults.splice(i, 1);
    else faults[i] = { ...f, times: left };
    return f;
  }

  function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException("aborted", "AbortError"));
      const t = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("aborted", "AbortError")); }, { once: true });
    });
  }

  /** Handle one request. Throws (like a dropped connection) for a
   *  dropAfterHandling fault or an aborted wait. */
  async function handle(method: string, rawUrl: string, headers: Record<string, string>, bodyText: string, signal?: AbortSignal | null): Promise<Answer> {
    const url = new URL(rawUrl, "http://fake-nbi.local");
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    let body: unknown = undefined;
    if (bodyText) {
      try { body = JSON.parse(bodyText); } catch {
        return log(method, url, lower, bodyText, { status: 400, body: errorBody("ValidationError", "Request body is not valid JSON", { body: ["Not valid JSON"] }) });
      }
    }
    const fault = takeFault(method, url.pathname);
    if (fault?.delayMs) await wait(fault.delayMs, signal);
    if (fault && fault.dropAfterHandling) {
      const answer = await route(method, url, lower, body);
      log(method, url, lower, body, answer);
      throw new TypeError("fetch failed (the fake dropped the connection)");
    }
    if (fault) return log(method, url, lower, body, { status: fault.status, body: fault.body ?? {}, headers: fault.headers });
    return log(method, url, lower, body, await route(method, url, lower, body));
  }

  function log(method: string, url: URL, headers: Record<string, string>, body: unknown, answer: Answer): Answer {
    const h = headers["authorization"];
    requests.push({
      method, path: url.pathname, query: Object.fromEntries(url.searchParams), body,
      auth: !h ? "none" : /^Bearer\s+\S+$/i.test(h) ? "bearer" : "other",
      status: answer.status,
    });
    return answer;
  }

  /** A fetch-compatible transport that never leaves the process. */
  const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((v, k) => { headers[k] = v; });
    const bodyText = typeof init.body === "string" ? init.body : "";
    try {
      const a = await handle(method, url, headers, bodyText, init.signal);
      return new Response(a.body === undefined ? null : JSON.stringify(a.body), {
        status: a.status, headers: { "content-type": "application/json", ...(a.headers ?? {}) },
      });
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") throw e;
      throw new TypeError("fetch failed");
    }
  };

  return {
    fetch: fakeFetch,
    handle,
    /** Every request seen (no keys). */
    requests,
    /** Requests that would have changed something (not GET). */
    writes: () => requests.filter(r => r.method !== "GET"),
    venue: (id = DEMO_VENUE_ID) => venues.get(id),
    keys,
    reservations: (venueId = DEMO_VENUE_ID) => [...resvOf(venueId).values()].map(publicView),
    setWebhooksEnabled(on: boolean, venueId = DEMO_VENUE_ID) {
      const v = venues.get(venueId);
      if (v) v.webhooksEnabled = on;
    },
    /** Make the next matching request(s) fail. */
    failNext(f: FakeFault) { faults.push(f); },
    clearFaults() { faults.length = 0; },
    /** Mark a stored reservation as involving payment (cancel/patch → 501). */
    markPaid(id: string, venueId = DEMO_VENUE_ID) {
      const r = resvOf(venueId).get(id);
      if (r) { r._hasPayment = true; r.paymentDetails = { paymentType: "Deposit", total: 5000, paid: 5000, state: "Paid" }; }
    },
    /** Staff cancel a booking in Now Book It's own diary (even a paid one,
     *  refunding it there): not a request through the API. */
    cancelInDiary(id: string, venueId = DEMO_VENUE_ID) {
      const r = resvOf(venueId).get(id);
      if (r) { r.status = "X"; r.statusId = "status_cancelled"; r.updatedAt = now().toISOString(); }
    },
    /** Staff change the client's details in Now Book It's own diary, as
     *  they type them (even on a paid booking): not a request through the API. */
    editDinerInDiary(id: string, diner: NonNullable<Reservation["diner"]>, venueId = DEMO_VENUE_ID) {
      const r = resvOf(venueId).get(id);
      if (r) { r.diner = { ...(r.diner ?? {}), ...diner }; r.updatedAt = now().toISOString(); }
    },
    /** A guest's own booking made in Now Book It (online or by phone) on
     *  these tables: not a request through the API. */
    seatDiner(stamp: string, tableIds: string[], durationMinutes = 120, venueId = DEMO_VENUE_ID): string {
      const v = venues.get(venueId)!;
      const sec = v.sections.find(x => x.tables.some(t => t.id === tableIds[0]))!;
      const id = `booking_${stamp.slice(0, 10)}_DINER${String(++seq).padStart(9, "0")}`;
      const ts = now().toISOString();
      resvOf(venueId).set(id, {
        id, bookingRef: String(90000000 + seq), status: "C", statusId: "status_confirmed", reservationType: "Booking",
        bookingDateTime: stamp, durationMinutes, partySize: 2, service: { id: "service_dinner", name: "Dinner" },
        diner: { id: `customer_fake${seq}`, firstName: "Diner" }, tableIds, tagIds: [], optionsSelected: [],
        paymentDetails: { paymentType: "NoPayment", total: 0, paid: 0, state: "None" }, source: "online", subscribed: false,
        createdAt: ts, updatedAt: ts, _sectionId: sec.id, _serviceId: "service_dinner", _comms: false, _hasPayment: false,
      });
      return id;
    },
    reset() { reservations.clear(); requests.length = 0; faults.length = 0; },
  };
}

// ─── Over HTTP on this computer ──────────────────────────────────────────────

/** Serve a fake over HTTP. Only binds to a loopback address. Extra control
 *  routes for try-outs: GET /__fake/requests, POST /__fake/webhooks {"on":true}. */
export function startFakeNbiServer(fake: FakeNbi, port: number, host = "127.0.0.1"): Promise<{ url: string; close: () => Promise<void> }> {
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("The fake Now Book It only listens on this computer.");
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const url = req.url ?? "/";
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    try {
      if (url.startsWith("/__fake/requests")) return send(200, fake.requests);
      if (url.startsWith("/__fake/reservations")) return send(200, fake.reservations());
      if (url.startsWith("/__fake/webhooks") && req.method === "POST") {
        const on = (() => { try { return JSON.parse(bodyText)?.on === true; } catch { return false; } })();
        fake.setWebhooksEnabled(on);
        return send(200, { webhooksEnabled: on });
      }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
      const a = await fake.handle(req.method ?? "GET", url, headers, bodyText);
      send(a.status, a.body, a.headers);
    } catch {
      res.destroy();
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const p = typeof addr === "object" && addr ? addr.port : port;
      resolve({
        url: `http://${host === "::1" ? "[::1]" : host}:${p}`,
        close: () => new Promise<void>(r => server.close(() => r())),
      });
    });
  });
}
