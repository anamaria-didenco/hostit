/**
 * Settings → Now Book It → Areas: what the card does with the owner's rows
 * when the saved areas arrive from the server (the first load, or a reload).
 *
 * The rows belong to one Now Book It venue and system: the connection key
 * the card loaded them with. Unsaved edits survive a reload for that same
 * venue. After a change of venue or system they are cleared, because an area
 * picked from the old venue's list would otherwise be saved as the new
 * venue's choice without the owner checking it.
 */
export type AreasLoadAction = "load" | "keep_edits" | "clear_edits";

export function areasLoadAction(o: {
  dirty: boolean;
  /** The key the card's rows were loaded with (undefined before the first load). */
  loadedKey: string | null | undefined;
  /** The key the server sent now. */
  incomingKey: string | null;
}): AreasLoadAction {
  if (!o.dirty) return "load";
  if (o.loadedKey !== undefined && o.loadedKey !== o.incomingKey) return "clear_edits";
  return "keep_edits";
}

/** Unsaved edits kept while the card was away come back only if nothing
 *  changed meanwhile: the same saved rows, for the same venue and system. */
export function canRestoreDraft(
  kept: { baseline: string; key: string | null; rows: string } | null,
  baseline: string,
  key: string | null,
): boolean {
  return !!kept && kept.baseline === baseline && kept.key === key && kept.rows !== baseline;
}
