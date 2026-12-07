/**
 * The "Your Now Book It set-up" summary in Settings: each area Now Book It
 * showed, with the services that offer it and on which days.
 */

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Monday first: Sunday sorts last. */
const order = (d: number) => (d === 0 ? 7 : d);

/** [2, 3, 4, 5, 6, 0] → "Tue–Sun"; [5, 6] → "Fri, Sat"; all seven → "every
 *  day"; [] → "". Days are 0 Sunday … 6 Saturday. */
export function describeDays(days: readonly number[] | undefined): string {
  const list = Array.from(new Set((days ?? []).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))).sort((a, b) => order(a) - order(b));
  if (list.length === 7) return "every day";
  const runs: number[][] = [];
  for (const d of list) {
    const run = runs[runs.length - 1];
    if (run && order(d) === order(run[run.length - 1]) + 1) run.push(d);
    else runs.push([d]);
  }
  return runs.map(r => (r.length >= 3 ? `${DAY[r[0]]}–${DAY[r[r.length - 1]]}` : r.map(d => DAY[d]).join(", "))).join(", ");
}

type Section = { sectionId: string; sectionName: string; serviceIds: string[]; serviceDays?: Record<string, number[]>; nameUnknown?: boolean; lastSeenAt: string };
type Service = { serviceId: string; serviceName: string; isEvent: boolean; days?: number[] };

/** An area's name as listed: its ID when Now Book It only showed it on bookings. */
export function areaLabel(s: Pick<Section, "sectionId" | "sectionName" | "nameUnknown">): string {
  return s.nameUnknown ? `Area ${s.sectionId} (seen on bookings)` : s.sectionName;
}

/** One line per area: "Dinner (Tue–Sun), Lunch (Fri, Sat)". */
export function setupSummary(sections: readonly Section[], services: readonly Service[]): { sectionId: string; area: string; offers: string }[] {
  const byId = new Map(services.map(s => [s.serviceId, s]));
  return sections.map(s => ({
    sectionId: s.sectionId,
    area: areaLabel(s),
    offers: s.serviceIds
      .map(id => {
        const svc = byId.get(id);
        const notes = [svc?.isEvent ? "event" : "", describeDays(s.serviceDays?.[id])].filter(Boolean).join(", ");
        const name = svc ? svc.serviceName : id;
        return notes ? `${name} (${notes})` : name;
      })
      .join(", "),
  }));
}

/** Whole weeks from one venue-local date to another, counting both ends. */
export function weeksCovered(from: string | null | undefined, to: string | null | undefined): number | null {
  if (!from || !to) return null;
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return Number.isFinite(days) && days > 0 ? Math.max(1, Math.round(days / 7)) : null;
}
