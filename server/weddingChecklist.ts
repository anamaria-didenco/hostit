/**
 * The couple's wedding checklist: telling the venue when it comes in. The
 * answers themselves are shown read-only on the run sheet
 * (shared/weddingAnswers.ts).
 */
import { weddingAnswerCount } from "@shared/weddingAnswers";
import { venueTimeZone, zonedYmd } from "./availability";

type Checklist = { id: number; ownerId: number; runsheetId: number; answers: unknown };

/** The run sheet the checklist belongs to. */
export const runsheetLink = (runsheetId: number) => `/runsheet?id=${runsheetId}`;

/** Never throws: the couple's submit must go through regardless. */
export async function notifyWeddingChecklistSubmitted(wc: Checklist, at: Date = new Date()): Promise<void> {
  try {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) return;
    const { runsheets, leads } = await import("../drizzle/schema");
    const { eq, and } = await import("drizzle-orm");
    const [rs] = await db.select({ id: runsheets.id, title: runsheets.title, leadId: runsheets.leadId, bookingId: runsheets.bookingId })
      .from(runsheets).where(and(eq(runsheets.id, wc.runsheetId), eq(runsheets.ownerId, wc.ownerId))).limit(1);
    if (!rs) return;
    let who = "The couple";
    if (rs.leadId) {
      const [lead] = await db.select({ firstName: leads.firstName, lastName: leads.lastName }).from(leads)
        .where(and(eq(leads.id, rs.leadId), eq(leads.ownerId, wc.ownerId))).limit(1);
      const name = [lead?.firstName, lead?.lastName].filter(Boolean).join(" ").trim();
      if (name) who = name;
    }
    const n = weddingAnswerCount(wc.answers);
    const { notifyVenue } = await import("./notify");
    const day = zonedYmd(at, await venueTimeZone(wc.ownerId));
    await notifyVenue(wc.ownerId, {
      kind: "wedding_checklist",
      title: `${who} sent their wedding checklist`,
      body: `${n} answer${n === 1 ? "" : "s"} for ${rs.title || "their wedding"}. Open the run sheet to read them.`,
      leadId: rs.leadId ?? null,
      bookingId: rs.bookingId ?? null,
      link: runsheetLink(rs.id),
      dedupeKey: `wedding_checklist:${wc.id}:${day}`,
    });
  } catch (err) {
    console.error(`[weddingChecklist] submit alert for checklist ${wc.id} failed (non-fatal):`, err);
  }
}
