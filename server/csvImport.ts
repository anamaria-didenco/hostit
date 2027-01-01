/**
 * Importing enquiries from a spreadsheet (Enquiries › Import, leads.bulkCreate).
 *
 * The space column goes into the enquiry's space (it used to land in
 * Company). A row marked Confirmed becomes a real event exactly as "Add
 * enquiry as Confirmed" does: it needs one of the venue's spaces and a date,
 * and the date mustn't be taken, and then the event (booking) is made so the
 * date is blocked and the BEO, run sheet and payments exist. A Confirmed row
 * that can't meet those rules comes in as Negotiating with a note saying why,
 * never as a Confirmed enquiry with no event behind it. Those rows (and rows
 * on hold) have their automatic follow-up emails stopped: Negotiating is one
 * of the statuses the "still thinking about it?" email goes to, and a client
 * whose booking was confirmed elsewhere mustn't get it. So do open rows whose
 * date couldn't be read, which may well be past events. A row whose date has
 * passed gets no automatic email anyway (server/followUpSchedule.ts), which
 * is what keeps an imported history quiet.
 *
 * Dates are read by shared/importDate.ts: day first as in New Zealand (unless
 * the file's rows clearly put the month first), in the venue's time zone. A
 * date that can't be read, only works the other way round from the rest of
 * the file, or could be read two ways, is never guessed: the row comes in
 * with no date and a note quoting the text.
 */
import { parseCustomStatuses } from "@shared/enquiryStatuses";
import { importDateOrder, importDateProblem, readImportDate, type ImportDateRules } from "@shared/importDate";
import { DEFAULT_VENUE_TZ } from "@shared/eventDate";

export type ImportRow = {
  firstName: string;
  lastName?: string;
  email?: string;
  phone?: string;
  company?: string;
  eventType?: string;
  eventDate?: string;
  guestCount?: number;
  budget?: number;
  message?: string;
  status?: string;
  source?: string;
  spaceName?: string;
  internalNotes?: string;
};

/** What a row becomes before the date check: its status, space and any note. */
export type ImportPlan = {
  status: string;
  spaceName: string | null;
  eventDate: Date | null;
  /** Make the event (the row is Confirmed, or Finished, and passed the rules). */
  makeEvent: boolean;
  /** Said on the enquiry (internal notes) when the row couldn't come in as given. */
  note: string | null;
  /**
   * Stop its automatic follow-up emails: a Confirmed or on-hold row that came
   * in as Negotiating, or an open row whose date couldn't be read.
   */
  pauseFollowUps: boolean;
};

const EVENT_STATUSES = new Set(["booked", "finished"]);
/** The statuses the automatic follow-up emails chase (server/followUpSchedule.ts). */
const CHASED_STATUSES = new Set(["contacted", "proposal_sent", "negotiating"]);
const FALLBACK = "negotiating";
/** Said on every row that came in as Negotiating instead of Confirmed or on hold. */
export const FOLLOW_UPS_STOPPED_NOTE =
  "Automatic follow-up emails are stopped for this enquiry, so the client isn't emailed while you sort it out. You can turn them back on from the enquiry.";

function confirmedNote(reason: string, status: string): string {
  return `Imported as ${status === "finished" ? "Finished" : "Confirmed"}, but ${reason} Fix that, then mark it Confirmed to create the event. ${FOLLOW_UPS_STOPPED_NOTE}`;
}

const DEFAULT_DATE_RULES: ImportDateRules = { order: "dmy", mixed: false, timeZone: DEFAULT_VENUE_TZ };

/** The date rules for one import: the file's day/month order and the venue's time zone. */
export function importDateRules(rows: readonly Pick<ImportRow, "eventDate">[], timeZone: string): ImportDateRules {
  return { ...importDateOrder(rows.map(r => r.eventDate)), timeZone };
}

/**
 * Pure: how one imported row should come in. `spaces` are the venue's spaces;
 * `statusKeys` its statuses (so a status the venue doesn't have comes in as New);
 * `dates` how this file's dates read (importDateRules).
 */
export function planImportRow(
  row: Pick<ImportRow, "status" | "spaceName" | "eventDate">,
  spaces: readonly { name: string }[],
  statusKeys: readonly string[],
  dates: ImportDateRules = DEFAULT_DATE_RULES,
): ImportPlan {
  const raw = (row.status ?? "new").trim().toLowerCase() || "new";
  let status = raw === "confirmed" ? "booked" : raw;
  let note: string | null = null;
  let pauseFollowUps = false;
  if (status === "cancelled" || status === "canceled") {
    status = "lost";
    note = "Marked as cancelled in the imported file.";
  } else if (status === "tentative") {
    // A hold needs an end date, which a spreadsheet doesn't give.
    status = FALLBACK;
    pauseFollowUps = true;
    note = `Marked as on hold in the imported file. Place a hold from the enquiry to keep the date. ${FOLLOW_UPS_STOPPED_NOTE}`;
  } else if (!statusKeys.includes(status)) {
    note = `The file's status "${row.status}" isn't one of your statuses, so it came in as a new enquiry.`;
    status = "new";
  }

  const typedSpace = row.spaceName?.trim() || "";
  const matched = typedSpace ? spaces.find(s => s.name.trim().toLowerCase() === typedSpace.toLowerCase()) : undefined;
  const spaceName = matched?.name ?? (typedSpace || null);
  const read = readImportDate(row.eventDate, dates);
  const eventDate = read.kind === "date" ? read.date : null;
  const dateProblem = importDateProblem(read);

  if (!EVENT_STATUSES.has(status)) {
    // An open row with a date we couldn't read may be a past event: no
    // automatic email until someone has looked at it.
    const pauseForDate = !!dateProblem && CHASED_STATUSES.has(status) && !pauseFollowUps;
    const dateNote = dateProblem
      ? `${dateProblem[0].toUpperCase()}${dateProblem.slice(1)}, so it came in with no date.${pauseForDate ? ` ${FOLLOW_UPS_STOPPED_NOTE}` : ""}`
      : null;
    return {
      status, spaceName, eventDate, makeEvent: false,
      note: [note, dateNote].filter(Boolean).join(" ") || null,
      pauseFollowUps: pauseFollowUps || pauseForDate,
    };
  }

  const problems = [
    !typedSpace ? "it has no space" : !matched ? `its space "${typedSpace}" isn't one of your spaces` : null,
    dateProblem ? dateProblem.replace(/^the date/, "its date") : !eventDate ? "it has no event date" : null,
  ].filter(Boolean);
  if (problems.length) {
    return { status: FALLBACK, spaceName, eventDate, makeEvent: false, note: confirmedNote(`${problems.join(", and ")}.`, status), pauseFollowUps: true };
  }
  return { status, spaceName, eventDate, makeEvent: true, note, pauseFollowUps: false };
}

export type ImportResult = {
  imported: number;
  /** Confirmed rows that became events. */
  events: number;
  /** Rows that came in differently from the file (each has a note saying why). */
  changed: number;
  errors: string[];
};

export async function importLeads(ownerId: number, rows: readonly ImportRow[]): Promise<ImportResult> {
  const { createLead, getEventSpaces, getVenueSettings } = await import("./db");
  const { findClashes } = await import("./availability");
  const { findContactIdFor } = await import("./leadRetention");
  const { createEventForLead } = await import("./leadEvent");
  const { venueTimeZone } = await import("./enquiryForm");
  const [spaces, vs] = await Promise.all([getEventSpaces(ownerId), getVenueSettings(ownerId)]);
  const statusKeys = parseCustomStatuses((vs as any)?.customStatuses).map(s => s.key);
  // Every row's date is read the same way: the file's order, the venue's zone.
  const dates = importDateRules(rows, venueTimeZone(vs));

  const out: ImportResult = { imported: 0, events: 0, changed: 0, errors: [] };
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      const plan = planImportRow(row, spaces, statusKeys, dates);
      // The same double-booking check as "Add enquiry as Confirmed". Earlier
      // rows of this import are already in, so two rows can't take one date.
      if (plan.makeEvent) {
        const clash = (await findClashes(ownerId, { start: plan.eventDate!, spaceName: plan.spaceName }))
          .find(c => c.certainty === "clash");
        if (clash) {
          plan.note = confirmedNote(`the date is taken: ${clash.summary}`, plan.status);
          plan.makeEvent = false;
          plan.status = FALLBACK;
          plan.pauseFollowUps = true;
        }
      }
      const notes = [row.internalNotes?.trim(), plan.note].filter(Boolean).join("\n\n") || undefined;
      const lead = await createLead({
        ownerId,
        contactId: await findContactIdFor(ownerId, row.email, row.phone),
        firstName: row.firstName,
        lastName: row.lastName,
        email: row.email ?? "",
        phone: row.phone,
        company: row.company,
        eventType: row.eventType,
        eventDate: plan.eventDate ?? undefined,
        guestCount: row.guestCount,
        budget: row.budget?.toString() as any,
        message: row.message,
        internalNotes: notes,
        source: row.source ?? "csv_import",
        status: plan.status,
        spaceName: plan.spaceName ?? undefined,
        ...(plan.pauseFollowUps ? { followUpsPaused: true } : {}),
      });
      if (!lead) throw new Error("The database isn't available.");
      out.imported++;
      if (plan.note) out.changed++;
      if (plan.makeEvent) {
        await createEventForLead(ownerId, lead);
        out.events++;
      }
    } catch (err: any) {
      const { isDatabaseError } = await import("./_core/trpc");
      const why = err && isDatabaseError(err) ? "it couldn't be saved. Check its date and numbers." : (err?.message ?? "Unknown error");
      out.errors.push(`Row ${i + 1}: ${why}`);
    }
  }
  return out;
}
