/**
 * Settings → Now Book It → Areas: what the card does with the owner's rows
 * when the saved areas arrive from the server (the first load, or a reload).
 *
 * The rows belong to one Now Book It venue and system: the connection key
 * the card loaded them with. Unsaved edits survive a reload for that same
 * venue. After a change of venue or system they are cleared, because an area
 * picked from the old venue's list would otherwise be saved as the new
 * venue's choice without the owner checking it.
 *
 * Edits made before any venue was saved are the exception: with no venue
 * there are no lists, so each area was typed by hand for the venue being set
 * up. They are kept for the first venue saved ("adopt_edits").
 */
export type AreasLoadAction = "load" | "keep_edits" | "adopt_edits" | "clear_edits";

export function areasLoadAction(o: {
  dirty: boolean;
  /** The key the card's rows were loaded with (undefined before the first load). */
  loadedKey: string | null | undefined;
  /** The key the server sent now. */
  incomingKey: string | null;
}): AreasLoadAction {
  if (!o.dirty) return "load";
  if (o.loadedKey === undefined || o.loadedKey === o.incomingKey) return "keep_edits";
  if (o.loadedKey === null) return "adopt_edits";
  return "clear_edits";
}

/** Unsaved edits kept while the card was away come back only if nothing
 *  changed meanwhile: the same saved rows, for the same venue and system.
 *  As on a reload ("adopt_edits"), edits made before any venue was saved
 *  also come back for the first venue saved. */
export function canRestoreDraft(
  kept: { baseline: string; key: string | null; rows: string } | null,
  baseline: string,
  key: string | null,
): boolean {
  return !!kept && kept.baseline === baseline && (kept.key === key || kept.key === null) && kept.rows !== baseline;
}

/** "venue 1001 on Now Book It's test system", for the owner to read. */
export function describeVenue(c: { env: "production" | "uat"; venueId: string } | null | undefined): string {
  return c ? `venue ${c.venueId} on ${c.env === "uat" ? "Now Book It's test system" : "the live Now Book It"}` : "a different Now Book It venue or system";
}

/**
 * What the card says when a save of the areas answers. The answer can come
 * after a change of venue or system has already reloaded the card and
 * cleared the edits: then the rows on screen aren't the ones that were
 * saved, so they stay as loaded (no "unsaved changes"), and the owner is
 * told the save was for the venue connected before.
 */
export function saveAnswer(o: {
  /** The connection key sent with the save. */
  sentKey: string | null;
  /** The key the rows on screen were loaded with. */
  loadedKey: string | null | undefined;
  saved: number;
}): { current: boolean; message: string } {
  if ((o.loadedKey ?? null) === o.sentKey) {
    return { current: true, message: o.saved === 1 ? "Saved: 1 space goes to Now Book It" : `Saved: ${o.saved} spaces go to Now Book It` };
  }
  const m = /^(production|uat):(.+)$/.exec(o.sentKey ?? "");
  const was = m ? describeVenue({ env: m[1] as "production" | "uat", venueId: m[2] }) : "the Now Book It venue or system";
  return { current: false, message: `Saved for ${was}, which was connected before. Check the areas below for the venue connected now.` };
}
