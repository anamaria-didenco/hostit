/**
 * "Keep clear" areas: can online guests still book them during an event?
 *
 * Now Book It has no way to block out an area through its API, so VenueFlow
 * only checks and tells the owner (design.md D2, option H1). It asks Now Book
 * It's availability for a party of 2 (a 1-guest ask misses areas whose
 * tables seat 2 or more) with the normal table rules, which is what online
 * guests can book, from 90 minutes before set-up (a booking made then runs
 * into the event) until pack-down ends.
 */
import { openTimesInWindow, rangeLabel, dayLabel, timeLabel, type DesiredReservation } from "./plan";
import type { PlatformClient } from "./platformClient";

export const AREA_CHECK_PARTY = 2;

export type AreaCheck = { open: boolean; times: string[] };

export async function checkAreaOpen(client: PlatformClient, d: Pick<DesiredReservation, "sectionId" | "checkFrom" | "clearTo">): Promise<AreaCheck> {
  const days = await client.getAvailability({ startDate: d.checkFrom, endDate: d.clearTo, partySize: AREA_CHECK_PARTY, sectionId: d.sectionId });
  const times = openTimesInWindow(days, d.sectionId, d.checkFrom, d.clearTo);
  return { open: times.length > 0, times };
}

/** "Courtyard can still be booked online 5–11 pm on Fri 12 Mar (Mere's function). Block it out in Now Book It." */
export function areaOpenTitle(d: Pick<DesiredReservation, "sectionName" | "clearFrom" | "clearTo">, who: string): string {
  return `${d.sectionName} can still be booked online ${rangeLabel(d.clearFrom, d.clearTo)} on ${dayLabel(d.clearFrom.slice(0, 10))} (${who}). Block it out in Now Book It.`;
}

/** The "What to do" text, in plain words. */
export function areaOpenWhatToDo(d: Pick<DesiredReservation, "sectionName" | "clearFrom" | "clearTo">, times: string[]): string {
  const first = times[0] ? timeLabel(times[0].slice(11, 16)) : null;
  const seen = times.length === 1 ? "1 time" : `${times.length} times`;
  return [
    times.length
      ? `Online guests can still book ${d.sectionName} during this function: Now Book It offered ${seen}${first ? `, the first at ${first}` : ""}.`
      : `When VenueFlow last checked, online guests could still book ${d.sectionName} during this function.`,
    "Now Book It doesn't let VenueFlow block out an area, so this needs doing in Now Book It.",
    `What to do: in Now Book It, block out ${d.sectionName} on ${dayLabel(d.clearFrom.slice(0, 10))} for ${rangeLabel(d.clearFrom, d.clearTo)}, or make its tables "diary only" so online guests can't book them. Then open the event in VenueFlow and press "Check with Now Book It".`,
  ].join("\n\n");
}
