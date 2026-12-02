/**
 * What VenueFlow knows about a venue's Now Book It set-up: its areas
 * ("sections"), services, booking statuses and tags.
 *
 * The platform API has no endpoint that lists areas or services. They only
 * appear inside availability answers, and only where a party can be seated.
 * So VenueFlow scans the next 4 weeks (two 14-day windows) for a party of 2
 * and then for 1 — some areas only have tables for 2 or more — with diary-only
 * and walk-in-only tables included, and keeps the union. An area that is
 * fully booked or closed on every one of those days still won't show; the
 * owner can enter its area ID by hand.
 *
 * Areas seen before but not in this scan are kept, with the date they were
 * last seen, so a mapping never silently loses its name.
 */
import type { AvailabilityDay, ReservationStatus, VenueTag } from "./types";
import type { PlatformClient } from "./platformClient";

export interface CatalogSection {
  sectionId: string;
  sectionName: string;
  /** Services seen offering this area. */
  serviceIds: string[];
  /** ISO instant of the last scan that saw it. */
  lastSeenAt: string;
}

export interface CatalogService {
  serviceId: string;
  serviceName: string;
  isEvent: boolean;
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
  };
}

const clean = (s: unknown, max = 255) => (typeof s === "string" ? s.trim().slice(0, max) : "");

/** Union the areas and services from availability answers into `previous`. */
export function unionAvailability(answers: AvailabilityDay[][], seenAt: Date, previous: NbiCatalog = EMPTY_CATALOG): Pick<NbiCatalog, "sections" | "services"> {
  const stamp = seenAt.toISOString();
  const sections = new Map<string, CatalogSection>();
  const services = new Map<string, CatalogService>();
  for (const s of previous.sections) sections.set(s.sectionId, { ...s, serviceIds: [...s.serviceIds] });
  for (const s of previous.services) services.set(s.serviceId, { ...s });
  for (const days of answers) {
    for (const day of Array.isArray(days) ? days : []) {
      for (const svc of Array.isArray(day?.availableServices) ? day.availableServices : []) {
        const serviceId = clean(svc?.serviceId, 150);
        if (!serviceId) continue;
        services.set(serviceId, {
          serviceId,
          serviceName: clean(svc.serviceName) || serviceId,
          isEvent: svc.isEvent === true,
          lastSeenAt: stamp,
        });
        for (const sec of Array.isArray(svc.availableSections) ? svc.availableSections : []) {
          const sectionId = clean(sec?.sectionId, 150);
          if (!sectionId) continue;
          const had = sections.get(sectionId);
          const wasSeenThisScan = had?.lastSeenAt === stamp;
          sections.set(sectionId, {
            sectionId,
            sectionName: clean(sec.sectionName) || had?.sectionName || sectionId,
            serviceIds: Array.from(new Set([...(wasSeenThisScan ? had!.serviceIds : []), serviceId])),
            lastSeenAt: stamp,
          });
        }
      }
    }
  }
  const byName = <T extends { lastSeenAt: string }>(name: (x: T) => string) => (a: T, b: T) =>
    name(a).localeCompare(name(b), "en", { sensitivity: "base" });
  return {
    sections: [...sections.values()].sort(byName(s => s.sectionName)),
    services: [...services.values()].sort(byName(s => s.serviceName)),
  };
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

/** Two 14-day windows from today, for a party of 2 and then 1. */
export function scanWindows(today: string): { startDate: string; endDate: string; partySize: number }[] {
  const windows = [
    { startDate: today, endDate: addDays(today, 13) },
    { startDate: addDays(today, 14), endDate: addDays(today, 27) },
  ];
  return [2, 1].flatMap(partySize => windows.map(w => ({ ...w, partySize })));
}

/** Read statuses, tags and four availability windows; return the new catalog. */
export async function scanCatalog(client: PlatformClient, today: string, previous: NbiCatalog, now: Date = new Date()): Promise<NbiCatalog> {
  const statuses = await client.getReservationStatuses();
  const tags = await client.getTags();
  const answers: AvailabilityDay[][] = [];
  for (const w of scanWindows(today)) {
    answers.push(await client.getAvailability({ ...w, includeDiaryOnlyTables: true, includeWalkInOnlyTables: true }));
  }
  const { sections, services } = unionAvailability(answers, now, previous);
  return {
    sections,
    services,
    statuses: catalogStatuses(statuses),
    tags: catalogTags(tags),
    scannedFrom: today,
    scannedTo: addDays(today, 27),
  };
}
