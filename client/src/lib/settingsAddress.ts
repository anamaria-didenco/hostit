/**
 * Where in Settings the address points: ?tab=settings&sub=<section>, plus
 * &stab=<part> for a section with parts of its own (Venue's Profile and
 * Spaces, Menu's Packages). Choosing a section writes it, so Reload, Back and
 * a copied link land on the same place. Pure, tested in
 * server/settingsAddress.test.ts.
 */
export type SettingsPlace = { sub: string; stab: string | null };

/** The part a section opens on when the address names none. */
export const DEFAULT_SETTINGS_PART: Record<string, string> = { venue: "details", menu: "catalogue" };

/** What the address says (either may be missing). */
export function readSettingsPlace(search: string): { sub: string | null; stab: string | null } {
  const qp = new URLSearchParams(search);
  return { sub: qp.get("sub"), stab: qp.get("stab") };
}

/** The place to write for a section and its part: the default part is left out. */
export function settingsPlace(sub: string, part: string | null | undefined): SettingsPlace {
  const def = DEFAULT_SETTINGS_PART[sub];
  return { sub, stab: def && part && part !== def ? part : null };
}

/** The query string (with "?", or "") for this place, every other param kept. */
export function settingsSearch(search: string, place: SettingsPlace): string {
  const qp = new URLSearchParams(search);
  qp.set("sub", place.sub);
  if (place.stab) qp.set("stab", place.stab); else qp.delete("stab");
  const qs = qp.toString();
  return qs ? `?${qs}` : "";
}

/** One string per place, to compare two places. */
export function settingsPlaceKey(place: SettingsPlace): string {
  return `${place.sub}|${place.stab ?? ""}`;
}

/**
 * What useSettingsAddress remembers between draws: whether Settings showed,
 * the place it showed, and the place that was asked for (they differ when a
 * login is sent to a section it may not open and sees Venue instead).
 * Keys from settingsPlaceKey.
 */
export type SettingsAddressMemo = { active: boolean; shown: string; asked: string };

/**
 * Add a history entry, or rewrite the current one, when the section showing
 * changes. Only a new section (or part) the person chose gets an entry of its
 * own, so Back returns to the one before. Everything else rewrites the entry:
 * arriving in Settings (the tab change has its entry already), coming back
 * with Back / Forward, and a section swapped for Venue because this login
 * may not open it (it was never a choice, so Back mustn't lead to it again).
 *
 * That swap changes the section showing while the one asked for stays put.
 * After it, the refused section is still what was "asked", so moving between
 * Venue's Details, Profile and Spaces changes only the part showing: those
 * are choices, and get their entries as they do for an owner.
 */
export function settingsHistoryStep(was: SettingsAddressMemo, now: SettingsAddressMemo): "push" | "replace" {
  if (!was.active) return "replace";
  if (was.shown === now.shown) return "replace";
  if (was.asked === now.asked && sectionOf(was.shown) !== sectionOf(now.shown)) return "replace";
  return "push";
}

/** The section of a settingsPlaceKey ("venue|spaces" → "venue"). */
const sectionOf = (key: string) => key.split("|")[0];

/**
 * The change to make to the address after a draw (null: none): the new URL,
 * and whether it gets an entry of its own. Only on the Dashboard while
 * Settings shows.
 */
export function settingsAddressUpdate(
  was: SettingsAddressMemo,
  now: SettingsAddressMemo,
  place: SettingsPlace,
  location: { pathname: string; search: string },
): { action: "push" | "replace"; url: string } | null {
  if (!now.active || location.pathname !== "/dashboard") return null;
  const url = `${location.pathname}${settingsSearch(location.search, place)}`;
  if (url === `${location.pathname}${location.search}`) return null;
  return { action: settingsHistoryStep(was, now), url };
}
