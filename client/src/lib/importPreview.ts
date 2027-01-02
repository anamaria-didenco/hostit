/**
 * Enquiries › Import's preview: how many rows it shows of how many will come
 * in. Pure, tested in server/importStatus.test.ts.
 */
export const IMPORT_PREVIEW_ROWS = 5;

/**
 * "Showing all 4 rows …" for a short file, "Showing the first 5 of 40 rows …"
 * otherwise, and what's wrong when no row can come in. `count` is drawn bold.
 */
export function importPreviewCount(total: number, shown = IMPORT_PREVIEW_ROWS): { lead: string; count: number | null; rest: string } {
  if (total <= 0) return { lead: "No rows can be imported: each row needs a name or an email address.", count: null, rest: "" };
  if (total <= shown) return { lead: "Showing all", count: total, rest: `${total === 1 ? "row" : "rows"} that will be imported.` };
  return { lead: `Showing the first ${shown} of`, count: total, rest: "rows that will be imported." };
}
