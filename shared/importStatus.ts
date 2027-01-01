/**
 * Reading the status column of an imported spreadsheet (Enquiries › Import).
 * The browser turns each cell into a status before sending the rows; the
 * server (server/csvImport.ts planImportRow) then decides what the row
 * becomes: Confirmed makes an event, on hold ("tentative") and Confirmed rows
 * that can't be events come in as Negotiating with a note, and a status the
 * venue doesn't have comes in as New with a note quoting it.
 *
 * So a word we don't know is sent as it is, never quietly turned into New:
 * only then can the server say so on the enquiry. The venue's own statuses
 * (their keys and the names they gave them) come first, then the everyday
 * words other systems use.
 */
import { DEFAULT_STATUSES, type StatusDef } from "./enquiryStatuses";

type Status = Pick<StatusDef, "key" | "label">;

const squash = (s: string) => s.toLowerCase().replace(/[\s_\-]+/g, "");

const WORDS: Record<string, string> = {
  new: "new", enquiry: "new", newenquiry: "new", newinquiry: "new",
  inquiry: "new", open: "new", received: "new", pending: "new",
  contacted: "contacted", inprogress: "contacted", followup: "contacted",
  followingup: "contacted", intouch: "contacted", active: "contacted", followedup: "contacted",
  proposalsent: "proposal_sent", proposal: "proposal_sent", quoted: "proposal_sent",
  quote: "proposal_sent", quotesent: "proposal_sent", sent: "proposal_sent",
  functionpacksent: "proposal_sent", packsent: "proposal_sent", functionpack: "proposal_sent",
  negotiating: "negotiating", negotiation: "negotiating", reviewing: "negotiating",
  underreview: "negotiating", considering: "negotiating",
  sitevisit: "negotiating", sitevisitscheduled: "negotiating", sitevisitbooked: "negotiating",
  // A date held for the client. The server brings these in as Negotiating,
  // with follow-up emails stopped and a note to place the hold.
  tentative: "tentative", hold: "tentative", onhold: "tentative", held: "tentative",
  provisional: "tentative", pencilled: "tentative", pencilledin: "tentative", penciled: "tentative", penciledin: "tentative",
  booked: "booked", confirmed: "booked", won: "booked", closed: "booked",
  booking: "booked", secured: "booked", accepted: "booked",
  finished: "finished", completed: "finished", complete: "finished",
  lost: "lost", declined: "lost", rejected: "lost", notproceeding: "lost",
  noproceeding: "lost", unsuccessful: "lost",
  cancelled: "cancelled", canceled: "cancelled", withdrawn: "cancelled",
};

/**
 * The status to send for one imported cell: one of the venue's statuses, a
 * word the server reads (tentative, cancelled), or the cell as it is.
 */
export function importStatusKey(raw: string | null | undefined, statuses: readonly Status[] = DEFAULT_STATUSES): string {
  const text = String(raw ?? "").trim();
  const s = squash(text);
  if (!s) return "new";
  const own = statuses.find(d => squash(d.key) === s || squash(d.label) === s);
  if (own) return own.key;
  return WORDS[s] ?? text;
}

/** How a row's status reads in the import preview: what it will come in as. */
export function importStatusLabel(status: string, statuses: readonly Status[] = DEFAULT_STATUSES): string {
  if (status === "tentative") return "Negotiating (on hold)";
  if (status === "cancelled") return "Lost (cancelled)";
  const own = statuses.find(d => d.key === status);
  if (own) return own.label;
  return `New Enquiry ("${status}" isn't one of your statuses)`;
}
