/**
 * Turning a confirmed enquiry into its event (the booking row that carries the
 * BEO, run sheet and payments). One place for it, so "Add enquiry as
 * Confirmed", opening a confirmed enquiry (bookings.ensureForLead) and the
 * spreadsheet import (server/csvImport.ts) all make the same event.
 *
 * The caller has already checked the rules: a space, a date, and no clash
 * (or the owner chose to go ahead).
 */
import type { Lead } from "../drizzle/schema";

export async function createEventForLead(ownerId: number, lead: Lead) {
  const { createBooking } = await import("./db");
  const created = await createBooking({
    ownerId,
    leadId: lead.id,
    firstName: lead.firstName,
    lastName: lead.lastName ?? undefined,
    email: lead.email,
    eventType: lead.eventType ?? undefined,
    eventDate: lead.eventDate!,
    eventEndDate: lead.eventEndDate ?? undefined,
    guestCount: lead.guestCount ?? undefined,
    spaceName: lead.spaceName,
    status: lead.status === "finished" ? "finished" : "confirmed",
  } as any);
  // A run sheet already started from the enquiry belongs to this event.
  if (created) {
    const { linkLeadRunsheets } = await import("./runsheetLinks");
    await linkLeadRunsheets(null, ownerId, lead.id, (created as any).id);
  }
  // A lead added straight in as Confirmed lands here (no status change fired
  // the rule). Keyed by lead, so a lead already confirmed via updateStatus
  // doesn't get the task twice. Past events (old rows, imports) are skipped.
  const eventAhead = !lead.eventDate || new Date(lead.eventDate).getTime() >= Date.now() - 86_400_000;
  if (created && lead.status !== "finished" && eventAhead) {
    const { fireTaskRules } = await import("./automatedTasks");
    await fireTaskRules(ownerId, { trigger: "on_booking_confirmed", leadId: lead.id, bookingId: (created as any).id });
  }
  return created;
}
