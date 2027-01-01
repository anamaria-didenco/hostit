/**
 * The enquiry list's quick reply: which templates to offer, and filling one in
 * for a particular enquiry.
 *
 * Two rules keep it honest:
 *  - Nothing in brackets or braces goes out. A link the enquiry doesn't have
 *    yet (no proposal, no client portal…) leaves its line out, along with the
 *    "here's the link:" lead-in before it, instead of sending "[your proposal
 *    link]"; and a reply with any [ … ] cue left in is refused, here and by
 *    the server.
 *  - "Good news: your date is available" is only offered once the server's
 *    clash check (holds, bookings and confirmed enquiries on that date) found
 *    nothing. Otherwise the first reply says nothing about availability.
 *
 * Pure, so it is tested from server/quickReply.test.ts.
 */
import { STARTER_TEMPLATES, type StarterTemplate } from "@shared/starterTemplates";
import { TEMPLATE_VARIABLES, templateVarValues, type LeadVarData, type TemplateLinkVars, type VenueVarData } from "./templateVars";

/** What the clash check said about the enquiry's date (server/quickReply.ts). */
export type QuickReplyDateState = "none" | "free" | "taken" | "unsure";

/** A template as the quick reply offers it: one of ours, or the venue's own. */
export type QuickTemplate = StarterTemplate & { key: string; own?: boolean };

/** A first reply that doesn't say whether the date is free. */
export const FIRST_REPLY: StarterTemplate = {
  name: "First reply",
  subject: "Your enquiry with {{venueName}}",
  body: `Hi {{firstName}},

Thanks so much for your enquiry. It's lovely to hear from you.

I'd love to hear a bit more about what you have in mind for {{eventDate}} so we can put together the right options. Is there a good time for a quick chat this week, or would you rather I email some ideas through?

Kind regards,
The {{venueName}} team`,
};

const starter = (name: string): QuickTemplate => {
  const t = STARTER_TEMPLATES.find(s => s.name === name);
  if (!t) throw new Error(`Missing starter template "${name}"`);
  return { ...t, key: `starter:${name}` };
};
const firstReply: QuickTemplate = { ...FIRST_REPLY, key: "starter:First reply" };

/**
 * The template buttons for a row, the one to fill in first. `group` is the
 * row's signal group ("reply" = waiting on a first answer, "followup" = a
 * follow-up is due).
 */
export function quickReplyChoices(group: string, date: QuickReplyDateState, opts: { proposalLink?: boolean } = {}): QuickTemplate[] {
  if (group === "reply") {
    if (date === "free") return [starter("First reply: date available"), starter("Checking in")];
    if (date === "taken") return [firstReply, starter("Sorry, we're booked"), starter("Checking in")];
    return [firstReply, starter("Checking in")];
  }
  if (group === "followup") {
    // No proposal to follow up on: don't offer a follow-up about one.
    return opts.proposalLink ? [starter("Proposal follow-up"), starter("Checking in")] : [starter("Checking in")];
  }
  return [];
}

/** The venue's own templates (Settings › Email › Email templates) as choices. */
export function ownTemplates(list: readonly { id: number; name: string; subject: string; body: string }[] | null | undefined): QuickTemplate[] {
  return (list ?? []).map(t => ({ key: `own:${t.id}`, name: t.name, subject: t.subject, body: t.body, own: true }));
}

const LABEL = new Map(TEMPLATE_VARIABLES.map(v => [v.token.slice(2, -2), v.label.toLowerCase()]));

export type FilledReply = {
  subject: string;
  body: string;
  /** What had nothing to fill it, e.g. ["proposal link"]: its line was left out. */
  leftOut: string[];
};

/**
 * Fill a template for this enquiry. Known values go in; a line whose value is
 * missing (or whose placeholder we don't know) is left out, and so is the
 * sentence introducing it ("Here's the link again:"). Nothing in {{braces}}
 * survives.
 */
export function fillQuickReply(
  tpl: Pick<StarterTemplate, "subject" | "body">,
  lead: LeadVarData,
  venue: VenueVarData | null | undefined,
  links: TemplateLinkVars | null | undefined,
): FilledReply {
  const vars = templateVarValues(lead, venue ?? undefined, links ?? undefined);
  if (!vars.firstName) vars.firstName = "there";
  if (!vars.contactName) vars.contactName = vars.firstName;
  if (!vars.eventDate) vars.eventDate = "your date";
  if (!vars.venueName) vars.venueName = "the venue";
  const leftOut: string[] = [];
  const missing = (key: string) => !Object.prototype.hasOwnProperty.call(vars, key) || !vars[key];
  const note = (key: string) => {
    const label = LABEL.get(key) ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    if (!leftOut.includes(label)) leftOut.push(label);
  };
  const fill = (s: string) => s.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => vars[key] ?? "");

  const out: string[] = [];
  for (const line of tpl.body.split("\n")) {
    const keys = Array.from(line.matchAll(/\{\{(\w+)\}\}/g), m => m[1]);
    const gaps = keys.filter(missing);
    if (gaps.length === 0) { out.push(fill(line)); continue; }
    gaps.forEach(note);
    // The line before introduced what's missing ("…in case it's handy:"):
    // drop that sentence too, or the whole line when it's the only one.
    const prev = out.length - 1;
    if (prev >= 0 && /:\s*$/.test(out[prev])) {
      const cut = out[prev].replace(/\s*[^.!?]*:\s*$/, "");
      if (cut.trim()) out[prev] = cut;
      else out.pop();
    }
  }
  const body = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const subject = tpl.subject.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
    if (missing(key)) { note(key); return ""; }
    return vars[key];
  }).replace(/\s{2,}/g, " ").replace(/\s+([,.:;])/g, "$1").trim();
  return { subject, body, leftOut };
}

/**
 * Any {{placeholder}} or [bracketed cue] still in the text, so it isn't sent
 * as is (shared/unfilledCue.ts; email.send checks the same for quick replies).
 */
export { unfilledPlaceholder, unfilledPlaceholderProblem } from "@shared/unfilledCue";

/** "the proposal link" / "the proposal link and client portal link". */
export function leftOutText(leftOut: readonly string[]): string {
  if (leftOut.length === 0) return "";
  const list = leftOut.length === 1 ? leftOut[0] : `${leftOut.slice(0, -1).join(", ")} and ${leftOut[leftOut.length - 1]}`;
  return `This enquiry has no ${list} yet, so ${leftOut.length === 1 ? "that line was" : "those lines were"} left out.`;
}

/** The venue's email account is set up (Settings › Email), so a reply can be sent. */
export function emailAccountReady(vs: { smtpHost?: string | null; smtpUser?: string | null; smtpPasswordSet?: boolean | null } | null | undefined): boolean {
  return !!(vs?.smtpHost && vs?.smtpUser && vs?.smtpPasswordSet);
}

/**
 * What the quick reply says under the text when Send failed. The reply stays
 * open with the text, so it says so; "email isn't set up" is already the
 * whole story.
 */
export function sendFailedText(err: { message?: string; data?: { code?: string } | null } | null | undefined): string {
  const why = String(err?.message ?? "").trim();
  if (err?.data?.code === "PRECONDITION_FAILED" && why) return why;
  return `Your reply wasn't sent${why ? `: ${why.replace(/[.!]?$/, ".")}` : "."} It's still here, so you can try again.`;
}
