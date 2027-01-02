/**
 * A couple's wedding checklist answers (/wedding-checklist/:token), as the
 * venue reads them on the run sheet: read-only, in the order and words of the
 * couple's form, only what they filled in. Pure, tested in
 * server/weddingAnswers.test.ts.
 */
export type WeddingDietary = { name: string; count: number; notes?: string };
export type WeddingAnswers = {
  ceremonyNotes?: string;
  mustHaveMoments?: string;
  firstDanceSong?: string;
  processionalSong?: string;
  doNotPlay?: string;
  seatingNotes?: string;
  familyNotes?: string;
  dietaries?: WeddingDietary[];
  dayOfContactName?: string;
  dayOfContactPhone?: string;
  specialRequests?: string;
};

export type WeddingAnswerSection = { heading: string; rows: { label: string; value: string }[] };

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The filled-in answers, grouped as on the couple's form; empty groups are left out. */
export function weddingAnswerSections(raw: unknown): WeddingAnswerSection[] {
  const a = (raw && typeof raw === "object" ? raw : {}) as WeddingAnswers;
  const rows = (pairs: [string, unknown][]) =>
    pairs.map(([label, v]) => ({ label, value: text(v) })).filter(r => r.value);
  const dietaries = Array.isArray(a.dietaries)
    ? a.dietaries.filter(d => text(d?.name)).map(d => ({
      label: text(d.name),
      value: [`${Number(d.count) > 0 ? Number(d.count) : 1} guest${Number(d.count) === 1 || !(Number(d.count) > 0) ? "" : "s"}`, text(d.notes)].filter(Boolean).join(" · "),
    }))
    : [];
  const contact = [text(a.dayOfContactName), text(a.dayOfContactPhone)].filter(Boolean).join(", ");
  const sections: WeddingAnswerSection[] = [
    { heading: "Ceremony", rows: rows([["Anything special about the ceremony", a.ceremonyNotes], ["Must-have moments", a.mustHaveMoments]]) },
    { heading: "Music", rows: rows([["First dance song", a.firstDanceSong], ["Walking-in song", a.processionalSong], ["Do-not-play list", a.doNotPlay]]) },
    { heading: "Seating and family", rows: rows([["Seating notes", a.seatingNotes], ["Family notes", a.familyNotes]]) },
    { heading: "Dietary requirements", rows: dietaries },
    { heading: "On the day", rows: rows([["Day-of contact", contact], ["Special requests", a.specialRequests]]) },
  ];
  return sections.filter(s => s.rows.length > 0);
}

/** How many questions have an answer (for "3 answers so far"). */
export function weddingAnswerCount(raw: unknown): number {
  return weddingAnswerSections(raw).reduce((n, s) => n + s.rows.length, 0);
}
