/**
 * What VenueFlow knows about a venue's Now Book It set-up: its areas
 * ("sections"), services, booking statuses and tags.
 *
 * The platform API has no endpoint that lists areas or services. They only
 * appear inside availability answers, and only where a party can be seated.
 * So VenueFlow scans 4 weeks from tomorrow (two 14-day windows) for a party
 * of 2 and then for 1 — some areas only have tables for 2 or more — with
 * diary-only and walk-in-only tables included, and keeps the union. It starts
 * tomorrow because VenueFlow's "today" can be Now Book It's yesterday, which
 * Now Book It refuses as a range in the past. An area that is fully booked or
 * closed on every one of those days still won't show; the owner can enter
 * its area ID by hand.
 *
 * The first window must work. A later one that Now Book It refuses (past its
 * booking horizon, or a party of 1 it won't take) is skipped and counted, so
 * one awkward window doesn't throw away what the others found.
 *
 * Areas seen before but not in this scan are kept, with the date they were
 * last seen, so a mapping never silently loses its name.
 */
import type { AvailabilityDay, ReservationStatus, VenueTag } from "./types";
import type { PosSectionTables, PosStatus } from "./posTypes";
import { isNbiError, type PlatformClient } from "./platformClient";

export interface CatalogSection {
  sectionId: string;
  sectionName: string;
  /** Services seen offering this area. */
  serviceIds: string[];
  /** ISO instant of the last scan that saw it. */
  lastSeenAt: string;
  /** POS connection: the area's tables (as seen free on some day scanned). */
  tables?: CatalogTable[];
}

export interface CatalogTable {
  id: string;
  name: string;
  capacity: number | null;
  /** Walk-in only: never booked, so never held for a function. */
  walkinOnly?: boolean;
}

/** POS connection: a booking status, by the name the POS API takes. */
export interface CatalogPosStatus {
  name: string;
  code: string | null;
  statusType: string | null;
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
  /** POS connection: Now Book It's booking statuses. */
  posStatuses?: CatalogPosStatus[];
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
    ...(Array.isArray(c.posStatuses) ? { posStatuses: arr<CatalogPosStatus>(c.posStatuses).filter(x => x && typeof x.name === "string" && x.name.trim()) } : {}),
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

/** The first day a scan or check looks at: tomorrow, venue-local. */
export function scanStart(today: string): string {
  return addDays(today, 1);
}

/** Two 14-day windows from the start day, for a party of 2 and then 1. */
export function scanWindows(start: string): { startDate: string; endDate: string; partySize: number }[] {
  const windows = [
    { startDate: start, endDate: addDays(start, 13) },
    { startDate: addDays(start, 14), endDate: addDays(start, 27) },
  ];
  return [2, 1].flatMap(partySize => windows.map(w => ({ ...w, partySize })));
}

/** Read statuses, tags and four availability windows from `start`; return
 *  the new catalog and how many windows Now Book It refused. */
export async function scanCatalog(client: PlatformClient, start: string, previous: NbiCatalog, now: Date = new Date()): Promise<NbiCatalog & { skippedWindows: number }> {
  const statuses = await client.getReservationStatuses();
  const tags = await client.getTags();
  const answers: AvailabilityDay[][] = [];
  let skippedWindows = 0;
  for (const [i, w] of scanWindows(start).entries()) {
    try {
      answers.push(await client.getAvailability({ ...w, includeDiaryOnlyTables: true, includeWalkInOnlyTables: true }));
    } catch (e) {
      // Only Now Book It saying no to this window; anything else (the key,
      // the venue, Now Book It down) still fails the scan.
      if (i === 0 || !isNbiError(e) || (e.kind !== "validation" && e.kind !== "not_found")) throw e;
      skippedWindows++;
    }
  }
  const { sections, services } = unionAvailability(answers, now, previous);
  return {
    sections,
    services,
    statuses: catalogStatuses(statuses),
    tags: catalogTags(tags),
    scannedFrom: start,
    scannedTo: addDays(start, 27),
    skippedWindows,
  };
}

// ─── POS connection ──────────────────────────────────────────────────────────


export function catalogPosStatuses(list: PosStatus[]): CatalogPosStatus[] {
  const seen = new Set<string>();
  const out: CatalogPosStatus[] = [];
  for (const s of list) {
    const name = typeof s?.name === "string" ? s.name.trim() : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name: name.slice(0, 100), code: typeof s.code === "string" ? s.code.slice(0, 40) : null, statusType: typeof s.statusType === "string" ? s.statusType.slice(0, 40) : null });
  }
  return out;
}

/**
 * Areas and their tables from one or more GET /Bookings/tables answers (each
 * lists only the tables free then, so several days are joined). Areas and
 * tables seen before but not now are kept, so a choice never loses its name.
 */
export function posSectionsFrom(answers: PosSectionTables[][], previous: CatalogSection[], seenAt: string): CatalogSection[] {
  const byId = new Map<string, CatalogSection>();
  for (const p of previous) byId.set(p.sectionId, { ...p, tables: [...(p.tables ?? [])] });
  for (const answer of answers) {
    for (const sec of answer ?? []) {
      const id = typeof sec?.sectionId === "string" ? sec.sectionId.trim() : "";
      if (!id) continue;
      const cur = byId.get(id) ?? { sectionId: id, sectionName: id, serviceIds: [], lastSeenAt: seenAt, tables: [] };
      if (typeof sec.sectionName === "string" && sec.sectionName.trim()) cur.sectionName = sec.sectionName.trim().slice(0, 255);
      cur.lastSeenAt = seenAt;
      const tables = new Map((cur.tables ?? []).map(t => [t.id, t]));
      for (const t of sec.tables ?? []) {
        const tid = typeof t?._id === "string" ? t._id.trim() : "";
        if (!tid) continue;
        tables.set(tid, { id: tid, name: (typeof t.name === "string" && t.name.trim() ? t.name.trim() : tid).slice(0, 100), capacity: typeof t.capacity === "number" ? t.capacity : null, ...(t.walkinOnly ? { walkinOnly: true } : {}) });
      }
      cur.tables = [...tables.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }));
      byId.set(id, cur);
    }
  }
  return [...byId.values()].sort((a, b) => a.sectionName.localeCompare(b.sectionName, "en", { sensitivity: "base" }));
}
