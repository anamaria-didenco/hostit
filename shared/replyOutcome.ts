/**
 * What a reply changed, in one line for the toast after an email from
 * VenueFlow or Mark as replied: "Sent to Mere. Moved to Contacted ·
 * follow-up Fri 4 Dec · “Reply to enquiry” ticked off". Built from what the
 * server says it did (email.send / leads.markReplied), never guessed, so the
 * owner is told about the follow-up task the reply made.
 */
export type ReplyOutcome = {
  movedToContacted?: boolean;
  followUp?: "set" | "cleared" | "unchanged";
  followUpDate?: Date | string | number | null;
  /** Titles of the rule tasks ticked off ("Reply to enquiry — Mere Testwell"). */
  ticked?: string[];
};

/** "Fri 4 Dec" in the given time zone (default: the viewer's), the same in every browser. */
export function shortDay(when: Date | string | number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-NZ", { weekday: "short", day: "numeric", month: "short", ...(timeZone ? { timeZone } : {}) })
    .formatToParts(new Date(when));
  const part = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}

/** A rule task's title without the client's name: "Reply to enquiry — Mere" → "Reply to enquiry". */
const ruleName = (title: string) => title.split(" — ")[0].trim() || title;

export function replyOutcomeText(lead: string, out: ReplyOutcome, opts: { timeZone?: string } = {}): string {
  const parts: string[] = [];
  if (out.movedToContacted) parts.push("Moved to Contacted");
  if (out.followUp === "set" && out.followUpDate != null) parts.push(`follow-up ${shortDay(out.followUpDate, opts.timeZone)}`);
  if (out.followUp === "cleared") parts.push("follow-up cleared");
  const ticked = out.ticked ?? [];
  if (ticked.length === 1) parts.push(`“${ruleName(ticked[0])}” ticked off`);
  else if (ticked.length > 1) parts.push(`${ticked.length} tasks ticked off`);
  const tail = parts.join(" · ");
  return tail ? `${lead} ${tail.charAt(0).toUpperCase()}${tail.slice(1)}` : lead;
}
