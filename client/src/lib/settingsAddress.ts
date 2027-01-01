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
