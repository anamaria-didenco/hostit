/**
 * Importing enquiries from a spreadsheet (Enquiries › Import, leads.bulkCreate).
 *
 * The space column goes into the enquiry's space (it used to land in
 * Company). A row marked Confirmed becomes a real event exactly as "Add
 * enquiry as Confirmed" does: it needs one of the venue's spaces and a date,
 * and the date mustn't be taken, and then the event (booking) is made so the
 * date is blocked and the BEO, run sheet and payments exist. A Confirmed row
 * that can't meet those rules comes in as Negotiating with a note saying why,
 * never as a Confirmed enquiry with no event behind it.
 */
import { parseCustomStatuses } from "@shared/enquiryStatuses";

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
};

const EVENT_STATUSES = new Set(["booked", "finished"]);
const FALLBACK = "negotiating";

function confirmedNote(reason: string): string {
  return `Imported as Confirmed, but ${reason} Fix that, then mark it Confirmed to create the event.`;
}

/**
 * Pure: how one imported row should come in. `spaces` are the venue's spaces;
 * `statusKeys` its statuses (so a status the venue doesn't have comes in as New).
 */
export function planImportRow(
  row: Pick<ImportRow, "status" | "spaceName" | "eventDate">,
  spaces: readonly { name: string }[],
  statusKeys: readonly string[],
): ImportPlan {
  const raw = (row.status ?? "new").trim().toLowerCase() || "new";
  let status = raw === "confirmed" ? "booked" : raw;
  let note: string | null = null;
  if (status === "cancelled" || status === "canceled") {
    status = "lost";
    note = "Marked as cancelled in the imported file.";
  } else if (status === "tentative") {
    // A hold needs an end date, which a spreadsheet doesn't give.
    status = FALLBACK;
    note = "Marked as on hold in the imported file. Place a hold from the enquiry to keep the date.";
  } else if (!statusKeys.includes(status)) {
    note = `The file's status "${row.status}" isn't one of your statuses, so it came in as a new enquiry.`;
    status = "new";
  }

  const typedSpace = row.spaceName?.trim() || "";
  const matched = typedSpace ? spaces.find(s => s.name.trim().toLowerCase() === typedSpace.toLowerCase()) : undefined;
  const spaceName = matched?.name ?? (typedSpace || null);
  const date = row.eventDate?.trim() ? new Date(row.eventDate) : null;
  const eventDate = date && !isNaN(date.getTime()) ? date : null;

  if (!EVENT_STATUSES.has(status)) return { status, spaceName, eventDate, makeEvent: false, note };

  const problem = !typedSpace ? "it has no space."
    : !matched ? `its space "${typedSpace}" isn't one of your spaces.`
      : !eventDate ? "it has no event date." : null;
  if (problem) return { status: FALLBACK, spaceName, eventDate, makeEvent: false, note: confirmedNote(problem) };
  return { status, spaceName, eventDate, makeEvent: true, note };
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
  const [spaces, vs] = await Promise.all([getEventSpaces(ownerId), getVenueSettings(ownerId)]);
  const statusKeys = parseCustomStatuses((vs as any)?.customStatuses).map(s => s.key);

  const out: ImportResult = { imported: 0, events: 0, changed: 0, errors: [] };
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      const plan = planImportRow(row, spaces, statusKeys);
      // The same double-booking check as "Add enquiry as Confirmed". Earlier
      // rows of this import are already in, so two rows can't take one date.
      if (plan.makeEvent) {
        const clash = (await findClashes(ownerId, { start: plan.eventDate!, spaceName: plan.spaceName }))
          .find(c => c.certainty === "clash");
        if (clash) {
          plan.makeEvent = false;
          plan.status = FALLBACK;
          plan.note = confirmedNote(`the date is taken: ${clash.summary}`);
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
