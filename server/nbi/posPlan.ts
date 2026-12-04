/**
 * What one event should look like in Now Book It over the POS connection,
 * the way Function Tracker does it (pure: no database, no network).
 *
 * - Every event is sent, tentative ones too, each with the Now Book It status
 *   the owner chose for its VenueFlow status (tentative → Unconfirmed by
 *   default). A cancelled event's booking gets the cancelled status; a
 *   finished one, the finished status if one is chosen.
 * - One booking per event, for the event's whole length, on the tables its
 *   spaces take: the tables chosen for a space in Settings, or every table of
 *   the area that is free when none are chosen (which holds the whole area).
 *   Tables chosen on the event itself replace those.
 * - The notes carry the event's own Now Book It notes, a short summary and
 *   VenueFlow's reference; the booking links back to the event.
 * - An event that existed before "Send for real" was turned on isn't sent by
 *   itself (she may have put it in Now Book It by hand); the owner sends it.
 */
import { createHash } from "node:crypto";
import { isDateOnly, zonedWallTimeToDate } from "@shared/eventDate";
import { isImportedBooking } from "@shared/conversion";
import { spaceList } from "../availability";
import {
  addDaysYmd, BEFORE_LIVE_MESSAGE, DEFAULT_FUNCTION_MINUTES, dayLabel, localStamp, MAX_PARTY, rangeLabel, safeTz, timeLabel, usableEmail, internationalPhone,
  type NbiPlan, type PlanProblem, type PlanReason, type PlanSpace,
} from "./plan";

const DAY_MS = 86_400_000;

// ─── Status names ────────────────────────────────────────────────────────────

export const POS_STATUS_KEYS = ["tentative", "confirmed", "cancelled", "finished"] as const;
export type PosStatusKey = (typeof POS_STATUS_KEYS)[number];
/** The Now Book It status name for each VenueFlow event status; null = not
 *  sent (tentative), or left as it is (finished). */
export type PosStatusMap = Record<PosStatusKey, string | null>;
export type PosStatusOption = { name: string; code: string | null; statusType: string | null };

const DEFAULT_NAMES: Record<PosStatusKey, { names: string[]; codes: string[] }> = {
  tentative: { names: ["unconfirmed", "tentative", "pending", "provisional"], codes: ["u", "unconfirmed"] },
  confirmed: { names: ["confirmed"], codes: ["c", "confirmed"] },
  cancelled: { names: ["cancelled", "canceled"], codes: ["x", "cancelled", "canceled"] },
  finished: { names: ["finished", "completed", "complete", "departed"], codes: ["f", "finished", "completed"] },
};
/** Used when Now Book It's list isn't known yet (or has no match). */
export const FALLBACK_STATUS_MAP: PosStatusMap = { tentative: "Unconfirmed", confirmed: "Confirmed", cancelled: "Cancelled", finished: null };

/** The usual choice for each status, from Now Book It's own list. */
export function defaultStatusMap(statuses: PosStatusOption[]): PosStatusMap {
  const out = { ...FALLBACK_STATUS_MAP };
  if (statuses.length === 0) return out;
  for (const key of POS_STATUS_KEYS) {
    const want = DEFAULT_NAMES[key];
    const byName = want.names.map(n => statuses.find(s => s.name.trim().toLowerCase() === n)).find(Boolean);
    const byCode = statuses.find(s => s.code && want.codes.includes(s.code.trim().toLowerCase()));
    out[key] = (byName ?? byCode)?.name ?? (key === "finished" ? null : out[key]);
  }
  return out;
}

/** The owner's saved choices over the defaults. A saved name that isn't in
 *  Now Book It's latest list falls back to the default (so a renamed status
 *  can't make every send fail). */
export function effectiveStatusMap(saved: unknown, statuses: PosStatusOption[]): PosStatusMap {
  const out = defaultStatusMap(statuses);
  if (!saved || typeof saved !== "object") return out;
  const s = saved as Partial<Record<PosStatusKey, unknown>>;
  for (const key of POS_STATUS_KEYS) {
    if (!(key in s)) continue;
    const v = s[key];
    if (v === null) { if (key === "tentative" || key === "finished") out[key] = null; continue; }
    if (typeof v !== "string" || !v.trim()) continue;
    if (statuses.length === 0 || statuses.some(x => x.name === v)) out[key] = v;
  }
  return out;
}

// ─── Input ───────────────────────────────────────────────────────────────────

export type PosPlanBooking = {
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
  createdAt: Date | string | null;
  /** Notes for its Now Book It booking. */
  nbiNotes: string | null;
  /** Tables chosen on the event itself (null = its spaces' tables). */
  nbiTableIds: string[] | null;
};

export type PosPlanMapping = {
  spaceId: number;
  sectionId: string;
  sectionName: string | null;
  /** Empty = every free table of the area. */
  tableIds: string[];
  tableNames: string[];
  /** Chosen for the system connected now. */
  current: boolean;
};

export type PosPlanInput = {
  bookingId: number;
  booking: PosPlanBooking | null;
  tz: string;
  now: Date;
  spaces: PlanSpace[];
  mappings: PosPlanMapping[];
  phone: string | null;
  runsheetEndTime: string | null;
  statusMap: PosStatusMap;
  /** Something of this connection's was sent (or tried) for this event. */
  hasLinks: boolean;
  /** ...and is in Now Book It or being sent. */
  hasActiveLinks: boolean;
  /** When "Send for real" was turned on, while it is on. */
  liveSince: Date | string | null;
  explicitSend: boolean;
  /** "https://venueflowhq.com", for the link back to the event. */
  appUrl: string | null;
};

// ─── Output ──────────────────────────────────────────────────────────────────

export type PosArea = {
  sectionId: string;
  sectionName: string;
  /** Empty = every table of the area that is free for the event. */
  tableIds: string[];
  tableNames: string[];
};

/** What VenueFlow asks for; stored (with the tables it got) as `sent`. */
export type PosSentFields = {
  date: string;
  /** "HH:mm:ss". */
  startTime: string;
  durationMinutes: number;
  partySize: number;
  sectionId: string;
  /** Which tables, as chosen (not as found): "ids:a,b", or
   *  "<area>=<ids or *>|…". A change means the tables are worked out again. */
  tableSpec: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  notesBody: string;
  status: string;
  link: string | null;
};

export type PosDesired = {
  linkKey: "event";
  sectionId: string;
  sectionName: string;
  areas: PosArea[];
  /** Tables chosen on the event itself. */
  eventTableIds: string[] | null;
  spaceIds: number[];
  spaceNames: string[];
  date: string;
  startTime: string;
  startLocal: string;
  endLocal: string;
  /** The start as a UTC instant ("…Z"), for the table list. */
  startUtc: string;
  durationMinutes: number;
  partySize: number;
  status: string;
  fields: PosSentFields;
  hash: string;
};

export type PosPlan = {
  bookingId: number;
  /** send: this booking is wanted (added or changed); cancel: give the booking
   *  sent the cancelled status; status: only change its status; leave: send
   *  nothing and leave what was sent as it is. */
  kind: "send" | "cancel" | "status" | "leave";
  reason: PlanReason;
  message: string;
  desired: PosDesired | null;
  /** cancel / status: the Now Book It status to give it. */
  statusName: string | null;
  freeze: boolean;
  problems: PlanProblem[];
  warnings: string[];
  guests: { count: number; from: "planning" | "final" } | null;
};

export function hashPosFields(f: PosSentFields): string {
  const ordered = [f.date, f.startTime, f.durationMinutes, f.partySize, f.sectionId, f.tableSpec, f.firstName, f.lastName, f.email, f.phone, f.notesBody, f.status, f.link];
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

function clean(v: string | null | undefined, max: number): string | null {
  const s = (v ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
}

function leave(bookingId: number, reason: PlanReason, message: string, problems: PlanProblem[] = [], warnings: string[] = []): PosPlan {
  return { bookingId, kind: "leave", reason, message, desired: null, statusName: null, freeze: true, problems, warnings, guests: null };
}

/** "pos" plans in the shape the queue and alerts read (reconcile.ts NbiPlan). */
export function asNbiPlan(p: PosPlan): NbiPlan {
  return {
    bookingId: p.bookingId, kind: p.kind === "status" ? "send" : p.kind, reason: p.reason, message: p.message,
    reservations: [], freeze: p.freeze, problems: p.problems, warnings: p.warnings, guests: p.guests,
  };
}

export function tableSpecOf(areas: PosArea[], eventTableIds: string[] | null): string {
  if (eventTableIds && eventTableIds.length) return `ids:${[...eventTableIds].sort().join(",")}`;
  return areas.map(a => `${a.sectionId}=${a.tableIds.length ? [...a.tableIds].sort().join(",") : "*"}`).sort().join("|");
}

/** The event's page ("https://venueflowhq.com/event/12"), or null when the
 *  app's address isn't a plain https one (a local copy). */
export function eventLink(appUrl: string | null, bookingId: number): string | null {
  const base = (appUrl ?? "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[^/\s]+$/.test(base)) return null;
  return `${base}/event/${bookingId}`;
}

export function planPos(input: PosPlanInput): PosPlan {
  const { bookingId, booking: b, hasActiveLinks } = input;
  const tz = safeTz(input.tz);
  const map = input.statusMap;

  if (!b) {
    return hasActiveLinks
      ? { bookingId, kind: "cancel", reason: "deleted", message: "The event was deleted, so its Now Book It booking is cancelled.", desired: null, statusName: map.cancelled ?? FALLBACK_STATUS_MAP.cancelled, freeze: false, problems: [], warnings: [], guests: null }
      : leave(bookingId, "deleted", "The event was deleted.");
  }
  if (isImportedBooking({ leadId: b.leadId, eventType: b.eventType, email: b.email })) {
    return leave(bookingId, "imported", "This booking came from Now Book It's diary, so it isn't sent back.");
  }
  if (b.nbiBookingId && !hasActiveLinks) {
    return leave(bookingId, "legacy", "The older booking-widget connection already sent this event to Now Book It, so it isn't sent again. Change or cancel it in Now Book It yourself.");
  }
  const start = new Date(b.eventDate);
  const started = !Number.isNaN(start.getTime()) && start.getTime() <= input.now.getTime();
  if (b.status === "cancelled") {
    if (!hasActiveLinks) return leave(bookingId, "cancelled", "The event is cancelled, so nothing is sent.");
    if (started) return leave(bookingId, "past", "The event is over, so its Now Book It booking is left as it is.");
    return { bookingId, kind: "cancel", reason: "cancelled", message: `The event is cancelled, so its Now Book It booking is marked ${map.cancelled ?? FALLBACK_STATUS_MAP.cancelled}.`, desired: null, statusName: map.cancelled ?? FALLBACK_STATUS_MAP.cancelled, freeze: false, problems: [], warnings: [], guests: null };
  }
  if (b.status === "finished") {
    if (hasActiveLinks && map.finished) {
      return { bookingId, kind: "status", reason: "finished", message: `The event has finished, so its Now Book It booking is marked ${map.finished}.`, desired: null, statusName: map.finished, freeze: false, problems: [], warnings: [], guests: null };
    }
    return leave(bookingId, "finished", "The event has finished.");
  }
  if (Number.isNaN(start.getTime())) return leave(bookingId, "date_only", "The event has no date.");
  if (isDateOnly(start)) {
    const p: PlanProblem = { code: "date_only", message: "The event has no start time, so it can't go into Now Book It. Add a start time." };
    return leave(bookingId, "date_only", p.message, input.hasLinks ? [p] : []);
  }
  if (started) return leave(bookingId, "past", "The event has started or is over, so nothing more is sent.");

  const statusKey: PosStatusKey = b.status === "tentative" ? "tentative" : "confirmed";
  const status = map[statusKey] ?? (statusKey === "confirmed" ? FALLBACK_STATUS_MAP.confirmed : null);
  if (!status) {
    const p: PlanProblem = { code: "not_confirmed", message: "Tentative events aren't sent to Now Book It (Settings → Integrations → Now Book It). Its booking there was left as it is." };
    return leave(bookingId, "not_confirmed", hasActiveLinks ? p.message : "Tentative events aren't sent to Now Book It.", hasActiveLinks ? [p] : []);
  }

  // Made before "Send for real" was turned on and never sent: the owner sends
  // it herself, so one she typed into Now Book It isn't doubled.
  if (!input.hasLinks && !input.explicitSend && input.liveSince && b.createdAt) {
    const made = new Date(b.createdAt).getTime();
    const since = new Date(input.liveSince).getTime();
    if (Number.isFinite(made) && Number.isFinite(since) && made < since) return leave(bookingId, "before_live", BEFORE_LIVE_MESSAGE);
  }

  // ── Spaces → areas and tables ──
  const names = spaceList(b.spaceName);
  const asTyped = (b.spaceName ?? "").split(",").map(s => s.trim()).filter(Boolean);
  if (names.length === 0) {
    const p: PlanProblem = { code: "no_space", message: "The event has no space, so VenueFlow can't tell which Now Book It area it goes in. Add a space." };
    return leave(bookingId, "no_space", p.message, input.hasLinks ? [p] : []);
  }
  const problems: PlanProblem[] = [];
  const warnings: string[] = [];
  let freeze = false;
  const matched: PlanSpace[] = [];
  for (const [i, name] of names.entries()) {
    const found = input.spaces.filter(s => s.name.trim().toLowerCase() === name);
    if (found.length === 0) {
      freeze = true;
      problems.push({ code: "unmatched_space", message: `The event's space "${asTyped[i] ?? name}" isn't in Settings → Spaces (renamed or deleted?), so VenueFlow can't tell which Now Book It area it goes in. Pick the space again on the event.` });
      continue;
    }
    if (found.length > 1) warnings.push(`More than one space is called "${found[0].name}"; both are used.`);
    matched.push(...found);
  }
  const areaMap = new Map<string, { sectionId: string; sectionName: string; tables: Map<string, string>; all: boolean }>();
  const used: PlanSpace[] = [];
  for (const space of matched) {
    const maps = input.mappings.filter(m => m.spaceId === space.id);
    const current = maps.filter(m => m.current);
    if (current.length === 0) {
      freeze = true;
      problems.push(maps.length > 0
        ? { code: "stale_mapping", message: `The Now Book It area for "${space.name}" was chosen for a different Now Book It connection. Check it in Settings → Integrations → Now Book It.` }
        : { code: "unmapped_space", message: `"${space.name}" isn't linked to a Now Book It area, so nothing is sent for it. Choose its area in Settings → Integrations → Now Book It if it should be.` });
      continue;
    }
    if (!used.some(s => s.id === space.id)) used.push(space);
    for (const m of current) {
      const a = areaMap.get(m.sectionId) ?? { sectionId: m.sectionId, sectionName: m.sectionName ?? m.sectionId, tables: new Map<string, string>(), all: false };
      if (m.tableIds.length === 0) a.all = true;
      m.tableIds.forEach((id, i) => a.tables.set(id, m.tableNames[i] ?? id));
      areaMap.set(m.sectionId, a);
    }
  }
  if (areaMap.size === 0) {
    const message = problems.find(p => p.code === "unmatched_space")?.message ?? "None of this event's spaces goes to a Now Book It area, so nothing is sent.";
    return leave(bookingId, "not_mapped", message, input.hasLinks || problems.some(p => p.code === "unmatched_space" || p.code === "stale_mapping") ? problems : [], warnings);
  }
  const areas: PosArea[] = [...areaMap.values()]
    .map(a => ({
      sectionId: a.sectionId, sectionName: a.sectionName,
      // A space that takes the whole area wins over another's few tables.
      tableIds: a.all ? [] : [...a.tables.keys()],
      tableNames: a.all ? [] : [...a.tables.values()],
    }))
    .sort((x, y) => x.sectionName.localeCompare(y.sectionName, "en", { sensitivity: "base" }) || x.sectionId.localeCompare(y.sectionId));
  const eventTableIds = Array.isArray(b.nbiTableIds) && b.nbiTableIds.length ? [...new Set(b.nbiTableIds.filter(t => typeof t === "string" && t))] : null;

  // ── Guests ──
  const planning = (b.guestCount ?? 0) > 0 ? b.guestCount! : null;
  const final = (b.finalGuestCount ?? 0) > 0 ? b.finalGuestCount! : null;
  let guests: PosPlan["guests"] = null;
  if (final !== null) {
    guests = { count: Math.min(final, MAX_PARTY), from: "final" };
    if (planning !== null && planning !== final) warnings.push(`Uses the client's final guest count (${final}) instead of the planning count (${planning}).`);
  } else if (planning !== null) {
    guests = { count: Math.min(planning, MAX_PARTY), from: "planning" };
  }
  if (!guests) {
    const p: PlanProblem = { code: "no_guests", message: "The event has no guest count, so VenueFlow can't tell Now Book It how many to seat. Add a guest count." };
    return leave(bookingId, "no_guests", p.message, input.hasLinks ? [p] : [], warnings);
  }

  // ── Who it's for ──
  const firstName = clean(b.firstName, 100);
  const lastName = clean(b.lastName, 200);
  if (!firstName && !lastName) {
    const p: PlanProblem = { code: "no_name", message: "The event has no client name, which its Now Book It booking needs. Add the client's name." };
    return leave(bookingId, "no_name", p.message, input.hasLinks ? [p] : [], warnings);
  }
  const email = usableEmail(b.email);
  const phone = internationalPhone(input.phone, tz);
  if (input.phone && !phone) warnings.push("The client's phone number isn't sent: VenueFlow couldn't write it in international format (+64…).");

  // ── When, and for how long ──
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
    warnings.push(`The event has no end time, so VenueFlow books ${DEFAULT_FUNCTION_MINUTES / 60} hours.`);
  }
  if (end.getTime() - start.getTime() > DAY_MS) end = new Date(start.getTime() + DAY_MS);
  const endLocal = localStamp(end, tz);
  const durationMinutes = Math.max(15, Math.round((end.getTime() - start.getTime()) / 60_000));

  // ── Notes and link ──
  const label = clean(b.eventType, 80) ?? "Function";
  const own = (b.nbiNotes ?? "").trim().slice(0, 600);
  const summary = [
    "VenueFlow function", label, `${guests.count} guest${guests.count === 1 ? "" : "s"}`, rangeLabel(startLocal, endLocal),
    "Please make changes in VenueFlow",
  ].join(" · ");
  const notesBody = own ? `${own}\n${summary}` : summary;
  const link = eventLink(input.appUrl, b.id);

  const primary = areas[0];
  const tableSpec = tableSpecOf(areas, eventTableIds);
  const fields: PosSentFields = {
    date, startTime, durationMinutes, partySize: guests.count, sectionId: primary.sectionId, tableSpec,
    firstName, lastName, email, phone, notesBody, status, link,
  };
  const where = eventTableIds ? "the tables chosen on the event" : areas.map(a => a.tableIds.length ? `${a.sectionName} (${a.tableNames.join(", ")})` : `all of ${a.sectionName}`).join(" and ");
  const desired: PosDesired = {
    linkKey: "event",
    sectionId: primary.sectionId,
    sectionName: primary.sectionName,
    areas,
    eventTableIds,
    spaceIds: used.map(s => s.id),
    spaceNames: used.map(s => s.name),
    date, startTime, startLocal, endLocal,
    startUtc: start.toISOString(),
    durationMinutes,
    partySize: guests.count,
    status,
    fields,
    hash: hashPosFields(fields),
  };
  return {
    bookingId, kind: "send", reason: "ok",
    message: `One booking in Now Book It: ${guests.count} guest${guests.count === 1 ? "" : "s"} on ${where}, ${dayLabel(date)} ${timeLabel(startTime)} for ${durationLabel(durationMinutes)}, ${status}.`,
    desired, statusName: status, freeze, problems, warnings, guests,
  };
}

export function durationLabel(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} hour${h === 1 ? "" : "s"}`;
}

/** "yyyy-MM-dd HH:mm", the venue-local time the POS API takes. */
export function posTime(startLocal: string): string {
  return `${startLocal.slice(0, 10)} ${startLocal.slice(11, 16)}`;
}
