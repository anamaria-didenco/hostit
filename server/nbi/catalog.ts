/**
 * What VenueFlow knows about a venue's Now Book It set-up: its areas
 * ("sections"), services, booking statuses and tags.
 *
 * The platform API has no endpoint that lists areas or services. They only
 * appear inside availability answers (only where a party can be seated) and
 * on bookings (a booking's service, and the area it asked for). So a scan:
 * - asks for availability from tomorrow, 14 days at a time, for a party of 2
 *   over the next 12 weeks and for a party of 1 over the first 4 (some areas
 *   only have tables for 2 or more), with diary-only and walk-in-only tables
 *   included. It starts tomorrow because VenueFlow's "today" can be Now Book
 *   It's yesterday, which Now Book It refuses as a range in the past. Once
 *   Now Book It refuses a window or shows nothing in it (past how far ahead
 *   it takes bookings), the later ones are skipped;
 * - reads the bookings from 14 days back to 13 days ahead, keeping only each
 *   booking's service and the area it asked for (never a guest's details),
 *   so a service or area that's fully booked still shows. An area seen only
 *   on bookings has no name in the API: it's listed by its ID until a later
 *   scan sees it in availability.
 *
 * Each scan replaces the lists. An area or service that wasn't seen is
 * dropped, unless a space uses it (or it's held whole): that one is kept
 * with the date it was last seen, so the owner can check it.
 *
 * For each area the scan also records which services offer it and on which
 * days of the week, for the "your Now Book It set-up" summary in Settings.
 */
import type { AvailabilityDay, Reservation, ReservationStatus, VenueTag } from "./types";
import { isNbiError, type PlatformClient } from "./platformClient";

export interface CatalogSection {
  sectionId: string;
  /** The ID itself when `nameUnknown`. */
  sectionName: string;
  /** Services seen offering this area (or booked in it). */
  serviceIds: string[];
  /** Days of the week (0 Sunday … 6 Saturday) each service offered it on. */
  serviceDays?: Record<string, number[]>;
  /** Seen only on bookings: Now Book It gives no name there. */
  nameUnknown?: boolean;
  /** ISO instant of the last scan that saw it. */
  lastSeenAt: string;
}

export interface CatalogService {
  serviceId: string;
  serviceName: string;
  isEvent: boolean;
  /** Days of the week (0 Sunday … 6 Saturday) it was offered or booked on. */
  days?: number[];
  lastSeenAt: string;
}

export interface CatalogStatus {
  id: string;
  name: string;
  code: string | null;
  hide: boolean;
  order: number | null;
}

export interface CatalogTag {
  id: string;
  name: string;
  group: string | null;
}

export interface NbiCatalog {
  sections: CatalogSection[];
  services: CatalogService[];
  statuses: CatalogStatus[];
  tags: CatalogTag[];
  /** The venue-local dates the last area scan covered. */
  scannedFrom?: string;
  scannedTo?: string;
  /** Whether the last scan could read the venue's bookings too. */
  bookingsRead?: boolean;
}

export const EMPTY_CATALOG: NbiCatalog = { sections: [], services: [], statuses: [], tags: [] };

/** Read a stored catalog defensively (it is jsonb written by this module). */
export function readCatalog(raw: unknown): NbiCatalog {
  if (!raw || typeof raw !== "object") return { ...EMPTY_CATALOG };
  const c = raw as Partial<NbiCatalog>;
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return {
    sections: arr<CatalogSection>(c.sections).filter(s => s && typeof s.sectionId === "string"),
    services: arr<CatalogService>(c.services).filter(s => s && typeof s.serviceId === "string"),
    statuses: arr<CatalogStatus>(c.statuses).filter(s => s && typeof s.id === "string"),
    tags: arr<CatalogTag>(c.tags).filter(t => t && typeof t.id === "string"),
    ...(typeof c.scannedFrom === "string" ? { scannedFrom: c.scannedFrom } : {}),
    ...(typeof c.scannedTo === "string" ? { scannedTo: c.scannedTo } : {}),
    ...(typeof c.bookingsRead === "boolean" ? { bookingsRead: c.bookingsRead } : {}),
  };
}

const clean = (s: unknown, max = 255) => (typeof s === "string" ? s.trim().slice(0, max) : "");

/** Day of the week of a "YYYY-MM-DD" date: 0 Sunday … 6 Saturday. */
export function weekday(date: string): number {
  return new Date(`${date.slice(0, 10)}T00:00:00Z`).getUTCDay();
}

const addDay = (set: number[] | undefined, day: number): number[] => (set?.includes(day) ? set : [...(set ?? []), day].sort((a, b) => a - b));

/** What VenueFlow uses and must not lose from the lists: the areas spaces
 *  go into (or held whole) and the services chosen for them. */
export type CatalogKeep = { sectionIds: Iterable<string>; serviceIds: Iterable<string> };

/** The areas and services seen in this scan's availability answers and
 *  bookings. What `previous` had and this scan didn't see is dropped, unless
 *  `keep` names it: then it stays, with its old lastSeenAt. */
export function buildCatalog(
  answers: AvailabilityDay[][], bookings: Reservation[], seenAt: Date, previous: NbiCatalog = EMPTY_CATALOG,
  keep: CatalogKeep = { sectionIds: [], serviceIds: [] },
): Pick<NbiCatalog, "sections" | "services"> {
  const stamp = seenAt.toISOString();
  const sections = new Map<string, CatalogSection>();
  const services = new Map<string, CatalogService>();
  const prevSection = new Map(previous.sections.map(s => [s.sectionId, s]));
  const prevService = new Map(previous.services.map(s => [s.serviceId, s]));

  for (const days of answers) {
    for (const day of Array.isArray(days) ? days : []) {
      const date = typeof day?.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(day.date) ? day.date : null;
      const wd = date ? weekday(date) : null;
      for (const svc of Array.isArray(day?.availableServices) ? day.availableServices : []) {
        const serviceId = clean(svc?.serviceId, 150);
        if (!serviceId) continue;
        const hadSvc = services.get(serviceId);
        services.set(serviceId, {
          serviceId,
          serviceName: clean(svc.serviceName) || hadSvc?.serviceName || prevService.get(serviceId)?.serviceName || serviceId,
          isEvent: svc.isEvent === true || hadSvc?.isEvent === true,
          days: wd === null ? hadSvc?.days ?? [] : addDay(hadSvc?.days, wd),
          lastSeenAt: stamp,
        });
        for (const sec of Array.isArray(svc.availableSections) ? svc.availableSections : []) {
          const sectionId = clean(sec?.sectionId, 150);
          if (!sectionId) continue;
          const had = sections.get(sectionId);
          const serviceDays = { ...(had?.serviceDays ?? {}) };
          if (wd !== null) serviceDays[serviceId] = addDay(serviceDays[serviceId], wd);
          sections.set(sectionId, {
            sectionId,
            sectionName: clean(sec.sectionName) || (had && !had.nameUnknown ? had.sectionName : "") || sectionId,
            serviceIds: Array.from(new Set([...(had?.serviceIds ?? []), serviceId])),
            serviceDays,
            lastSeenAt: stamp,
          });
        }
      }
    }
  }

  // Bookings: only the service and the area asked for. A service seen only
  // here keeps the days it was booked on; an area, its ID for a name.
  for (const r of Array.isArray(bookings) ? bookings : []) {
    if (!r || r.reservationType === "WaitList" || r.reservationType === "StandbyList") continue;
    const date = typeof r.bookingDateTime === "string" && /^\d{4}-\d{2}-\d{2}/.test(r.bookingDateTime) ? r.bookingDateTime.slice(0, 10) : null;
    const wd = date ? weekday(date) : null;
    const serviceId = clean(r.service?.id, 150);
    if (serviceId && !services.has(serviceId)) {
      services.set(serviceId, {
        serviceId,
        serviceName: clean(r.service?.name) || prevService.get(serviceId)?.serviceName || serviceId,
        isEvent: prevService.get(serviceId)?.isEvent === true,
        days: [],
        lastSeenAt: stamp,
      });
    }
    if (serviceId && wd !== null) {
      const svc = services.get(serviceId)!;
      // Days only from bookings for a service availability never showed.
      if (!answersShowed(answers, serviceId)) svc.days = addDay(svc.days, wd);
    }
    const sectionId = clean(r.requestedSectionId, 150);
    if (!sectionId) continue;
    const had = sections.get(sectionId);
    if (had) {
      if (serviceId && !had.serviceIds.includes(serviceId)) had.serviceIds = [...had.serviceIds, serviceId];
      continue;
    }
    const before = prevSection.get(sectionId);
    const named = before && !before.nameUnknown ? before.sectionName : null;
    sections.set(sectionId, {
      sectionId,
      sectionName: named ?? sectionId,
      serviceIds: serviceId ? [serviceId] : [],
      serviceDays: {},
      ...(named ? {} : { nameUnknown: true }),
      lastSeenAt: stamp,
    });
  }

  // Not seen this time: kept only if VenueFlow uses it.
  for (const id of keep.sectionIds) {
    const before = prevSection.get(id);
    if (before && !sections.has(id)) sections.set(id, { ...before, serviceIds: [...before.serviceIds] });
  }
  for (const id of keep.serviceIds) {
    const before = prevService.get(id);
    if (before && !services.has(id)) services.set(id, { ...before });
  }

  const byName = <T,>(name: (x: T) => string) => (a: T, b: T) =>
    name(a).localeCompare(name(b), "en", { sensitivity: "base" });
  return {
    // Named areas first, then ones known only by ID.
    sections: [...sections.values()].sort((a, b) => Number(!!a.nameUnknown) - Number(!!b.nameUnknown) || byName<CatalogSection>(s => s.sectionName)(a, b)),
    services: [...services.values()].sort(byName<CatalogService>(s => s.serviceName)),
  };
}

function answersShowed(answers: AvailabilityDay[][], serviceId: string): boolean {
  return answers.some(days => (Array.isArray(days) ? days : []).some(d => (Array.isArray(d?.availableServices) ? d.availableServices : []).some(s => clean(s?.serviceId, 150) === serviceId)));
}

export function catalogStatuses(list: ReservationStatus[]): CatalogStatus[] {
  return (Array.isArray(list) ? list : [])
    .filter(s => s && typeof s.id === "string" && s.id)
    .map(s => ({
      id: clean(s.id, 150),
      name: clean(s.name) || clean(s.id, 150),
      code: typeof s.code === "string" ? s.code : null,
      hide: s.hide === true,
      order: typeof s.order === "number" ? s.order : null,
    }));
}

export function catalogTags(list: VenueTag[]): CatalogTag[] {
  return (Array.isArray(list) ? list : [])
    .filter(t => t && typeof t.id === "string" && t.id)
    .map(t => ({ id: clean(t.id, 150), name: clean(t.name) || clean(t.id, 150), group: clean(t.tagType?.name) || null }));
}

/** The status suggested for confirmed events: the first one the venue shows
 *  in its own picker with code "C" (Confirmed). Hidden ones are skipped. */
export function defaultConfirmedStatusId(statuses: CatalogStatus[]): string | null {
  const shown = statuses.filter(s => s.code === "C" && !s.hide);
  shown.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9));
  return shown[0]?.id ?? null;
}

// ─── Venue-local dates ───────────────────────────────────────────────────────

/** A usable IANA zone, falling back to Pacific/Auckland. */
export function safeTimeZone(tz: string | null | undefined): string {
  if (tz) {
    try {
      new Intl.DateTimeFormat("en-NZ", { timeZone: tz });
      return tz;
    } catch { /* fall through */ }
  }
  return "Pacific/Auckland";
}

export function venueToday(tz: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: safeTimeZone(tz), year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The first day a scan or check looks at: tomorrow, venue-local. */
export function scanStart(today: string): string {
  return addDays(today, 1);
}

/** How far ahead a scan looks for a party of 2, and for a party of 1. */
export const SCAN_WEEKS = 12;
export const SMALL_PARTY_WEEKS = 4;

/** 14-day windows from the start day: a party of 2 for SCAN_WEEKS, then a
 *  party of 1 for SMALL_PARTY_WEEKS. */
export function scanWindows(start: string): { startDate: string; endDate: string; partySize: number }[] {
  const windows = (weeks: number) => Array.from({ length: weeks / 2 }, (_, i) => ({ startDate: addDays(start, 14 * i), endDate: addDays(start, 14 * i + 13) }));
  return [
    ...windows(SCAN_WEEKS).map(w => ({ ...w, partySize: 2 })),
    ...windows(SMALL_PARTY_WEEKS).map(w => ({ ...w, partySize: 1 })),
  ];
}

/** The bookings a scan reads: 14 days back, then today and 13 days ahead. */
export function bookingWindows(today: string): { startDate: string; endDate: string }[] {
  return [
    { startDate: addDays(today, -14), endDate: addDays(today, -1) },
    { startDate: today, endDate: addDays(today, 13) },
  ];
}

const refusedWindow = (e: unknown) => isNbiError(e) && (e.kind === "validation" || e.kind === "not_found");

/** Read statuses, tags, availability and bookings; return the new catalog,
 *  how many weeks ahead availability was read for, and whether bookings
 *  could be read. `today` is the venue's own date. */
export async function scanCatalog(
  client: PlatformClient, today: string, previous: NbiCatalog, now: Date = new Date(),
  keep: CatalogKeep = { sectionIds: [], serviceIds: [] },
): Promise<NbiCatalog & { weeksRead: number; dropped: { sections: number; services: number } }> {
  const statuses = await client.getReservationStatuses();
  const tags = await client.getTags();
  const start = scanStart(today);
  const answers: AvailabilityDay[][] = [];
  let lastRead = start;
  const stopped = new Set<number>();
  for (const [i, w] of scanWindows(start).entries()) {
    if (stopped.has(w.partySize)) continue;
    let days: AvailabilityDay[];
    try {
      days = await client.getAvailability({ ...w, includeDiaryOnlyTables: true, includeWalkInOnlyTables: true });
    } catch (e) {
      // The first window must work. A later one Now Book It refuses (past
      // how far ahead it takes bookings, or a party of 1 it won't take)
      // stops that party size; anything else (the key, the venue, Now Book
      // It down) still fails the scan.
      if (i === 0 || !refusedWindow(e)) throw e;
      stopped.add(w.partySize);
      continue;
    }
    answers.push(days);
    const anything = days.some(d => Array.isArray(d?.availableServices) && d.availableServices.length > 0);
    if (w.partySize === 2 && (anything || i === 0)) lastRead = w.endDate;
    // Nothing at all in a later window: past the horizon, so stop asking.
    if (!anything && i > 0) stopped.add(w.partySize);
  }
  const bookings: Reservation[] = [];
  let bookingsRead = true;
  for (const w of bookingWindows(today)) {
    try {
      bookings.push(...await client.listReservations(w));
    } catch (e) {
      // A key that may not list bookings (statuses and tags already worked
      // with it, so a refusal here is about this list): availability is
      // still enough. Now Book It down, or too busy, still fails the scan.
      if (!isNbiError(e) || !["validation", "not_found", "auth", "permission", "not_implemented"].includes(e.kind)) throw e;
      bookingsRead = false;
    }
  }
  const { sections, services } = buildCatalog(answers, bookings, now, previous, keep);
  const seen = new Set(sections.map(s => s.sectionId));
  const seenSvc = new Set(services.map(s => s.serviceId));
  return {
    sections,
    services,
    statuses: catalogStatuses(statuses),
    tags: catalogTags(tags),
    scannedFrom: start,
    scannedTo: lastRead,
    bookingsRead,
    weeksRead: Math.max(2, Math.round((daysBetween(start, lastRead) + 1) / 7)),
    dropped: {
      sections: previous.sections.filter(s => !seen.has(s.sectionId)).length,
      services: previous.services.filter(s => !seenSvc.has(s.serviceId)).length,
    },
  };
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
