/**
 * Reading the event date column of an imported spreadsheet (Enquiries ›
 * Import). JavaScript's own date reading takes "03/04/2027" as 4 March (US
 * order) and can't read "25/12/2027" at all, so a New Zealand file came in
 * with dates swapped or missing, and a Confirmed row could book the wrong day.
 *
 * What it reads:
 *  - 2027-04-03 (and 2027/04/03), with or without a time;
 *  - 3/4/2027, 03-04-27, 3.4.2027: day first, as in New Zealand, unless the
 *    file itself shows it puts the month first (some row reads 12/25/2027 and
 *    none reads 25/12/2027);
 *  - 3 April 2027, Sat 3 Apr 2027, April 3, 2027;
 *  - Excel's own date numbers (46480), which is how .xlsx date cells arrive.
 * A time with the date ("18:30", "6:30 pm") is a time at the venue, in its
 * time zone; without one the date is stored as a date only (midnight UTC,
 * shared/eventDate.ts).
 *
 * Anything else is "unreadable". A date that could be read either way round
 * in a file that uses both orders (3/4/2027 next to 25/12/2027 and 12/25/2027)
 * is "ambiguous". Neither is guessed: the row comes in with no date and a
 * note quoting the text, and never becomes an event.
 *
 * Shared by the server (server/csvImport.ts) and the import preview
 * (client/src/components/CsvImportModal.tsx), so the preview shows the date
 * the import will use.
 */
import { formatEventDate, formatEventTime, zonedWallTimeToDate } from "./eventDate";

export type DateOrder = "dmy" | "mdy";
export type ImportDateRules = { order: DateOrder; mixed: boolean; timeZone: string };

export type ImportDate =
  | { kind: "none" }
  | { kind: "date"; date: Date; label: string }
  | { kind: "unreadable"; text: string }
  | { kind: "ambiguous"; text: string; readings: [string, string] };

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;

const NUMERIC = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:(?:[ T]|,\s*)(.+))?$/;
const ISO = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:(?:[ T]|,\s*)(.+))?$/;
const WEEKDAY = "(?:(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\\.?,?\\s+)?";
const DAY_MONTH_YEAR = new RegExp(`^${WEEKDAY}(\\d{1,2})(?:st|nd|rd|th)?\\s+([a-z]{3,9})\\.?,?\\s+(\\d{4})(?:(?:\\s+|,\\s*)(.+))?$`, "i");
const MONTH_DAY_YEAR = new RegExp(`^${WEEKDAY}([a-z]{3,9})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?:(?:\\s+|,\\s*)(.+))?$`, "i");

/** "April", "apr", "Sept" → 1–12, else null. */
function monthNumber(word: string): number | null {
  const w = word.toLowerCase();
  if (w.length < 3) return null;
  const i = MONTHS.findIndex(m => m === w || m.startsWith(w) || (w === "sept" && m === "september"));
  return i >= 0 ? i + 1 : null;
}

/** "18:30", "6:30 pm", "7pm", "18:30:00" → minutes after midnight; "00:00" → 0. Null when not a time. */
function readTime(raw: string): number | null {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?(?::(\d{2})(?:\.\d+)?)?\s*(am|pm|a\.m\.|p\.m\.)?$/i.exec(raw.trim());
  if (!m || (m[2] === undefined && !m[4])) return null;
  let h = Number(m[1]);
  const mi = m[2] === undefined ? 0 : Number(m[2]);
  if (mi > 59) return null;
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    const pm = m[4].toLowerCase().startsWith("p");
    h = (h % 12) + (pm ? 12 : 0);
  } else if (h > 23) return null;
  return h * 60 + mi;
}

const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
const validDay = (y: number, m: number, d: number) =>
  y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();

function dayLabel(y: number, m: number, d: number): string {
  return `${WEEKDAY_SHORT[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTH_SHORT[m - 1]} ${y}`;
}
const longDay = (y: number, m: number, d: number) => `${d} ${MONTHS[m - 1][0].toUpperCase()}${MONTHS[m - 1].slice(1)} ${y}`;

/** A calendar day, with a time at the venue when the file gave one. */
function onDay(y: number, m: number, d: number, minutes: number | null, timeZone: string): ImportDate | null {
  if (!validDay(y, m, d)) return null;
  // Midnight with no am/pm is how spreadsheets write "no time": a date only.
  if (!minutes) return { kind: "date", date: new Date(Date.UTC(y, m - 1, d)), label: dayLabel(y, m, d) };
  const date = zonedWallTimeToDate(y, m, d, Math.floor(minutes / 60), minutes % 60, timeZone);
  return { kind: "date", date, label: `${dayLabel(y, m, d)}, ${formatEventTime(date, timeZone)}` };
}

/** The time part after a date: none, a time, or null when it isn't one. */
const timeOf = (rest: string | undefined): number | null | undefined => (rest === undefined ? undefined : readTime(rest));

/**
 * Which way round the file writes its day/month dates, from every date in it:
 * a first number over 12 means day first, a second one over 12 month first.
 * Nothing either way (or only day-first rows): day first, as in New Zealand.
 */
export function importDateOrder(texts: readonly (string | null | undefined)[]): { order: DateOrder; mixed: boolean } {
  let dayFirst = 0, monthFirst = 0;
  for (const t of texts) {
    const m = NUMERIC.exec(String(t ?? "").trim());
    if (!m) continue;
    const a = Number(m[1]), b = Number(m[2]);
    if (a > 12 && b <= 12) dayFirst++;
    else if (b > 12 && a <= 12) monthFirst++;
  }
  return { order: monthFirst > 0 && dayFirst === 0 ? "mdy" : "dmy", mixed: monthFirst > 0 && dayFirst > 0 };
}

/** Read one imported date by the file's rules (importDateOrder) in the venue's time zone. */
export function readImportDate(raw: string | number | null | undefined, rules: ImportDateRules): ImportDate {
  const text = String(raw ?? "").trim();
  if (!text) return { kind: "none" };
  const unreadable: ImportDate = { kind: "unreadable", text };

  // Excel's date numbers: days since 30 Dec 1899 (1954 to 2119 here), with
  // the time of day as the fraction.
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const n = Number(text);
    if (n < 20000 || n >= 80000) return unreadable;
    const day = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * DAY_MS);
    const minutes = Math.round((n - Math.floor(n)) * 1440) % 1440;
    return onDay(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), minutes, rules.timeZone) ?? unreadable;
  }

  let m = ISO.exec(text);
  if (m) {
    const rest = m[4]?.trim();
    // An exact moment from another system (…T06:30:00Z, +13:00): take it as it is.
    if (rest && /(?:z|[+-]\d{2}:?\d{2})$/i.test(rest)) {
      const at = new Date(text.replace(" ", "T"));
      if (isNaN(at.getTime()) || !validDay(Number(m[1]), Number(m[2]), Number(m[3]))) return unreadable;
      const time = formatEventTime(at, rules.timeZone);
      const label = `${formatEventDate(at, { weekday: "short", day: "numeric", month: "short", year: "numeric" }, rules.timeZone).replace(",", "")}${time ? `, ${time}` : ""}`;
      return { kind: "date", date: at, label };
    }
    const minutes = timeOf(rest);
    if (minutes === null) return unreadable;
    return onDay(Number(m[1]), Number(m[2]), Number(m[3]), minutes ?? null, rules.timeZone) ?? unreadable;
  }

  m = NUMERIC.exec(text);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]), y = fullYear(m[3]);
    const minutes = timeOf(m[4]);
    if (minutes === null) return unreadable;
    let day: number, month: number;
    if (a > 12 && b > 12) return unreadable;
    if (a > 12) { day = a; month = b; }
    else if (b > 12) { day = b; month = a; }
    else if (a === b) { day = a; month = a; }
    else if (rules.mixed) {
      if (!validDay(y, b, a) || !validDay(y, a, b)) return unreadable;
      return { kind: "ambiguous", text, readings: [longDay(y, b, a), longDay(y, a, b)] };
    } else if (rules.order === "mdy") { month = a; day = b; }
    else { day = a; month = b; }
    return onDay(y, month, day, minutes ?? null, rules.timeZone) ?? unreadable;
  }

  m = DAY_MONTH_YEAR.exec(text);
  if (m) {
    const month = monthNumber(m[2]);
    const minutes = timeOf(m[4]);
    if (!month || minutes === null) return unreadable;
    return onDay(Number(m[3]), month, Number(m[1]), minutes ?? null, rules.timeZone) ?? unreadable;
  }
  m = MONTH_DAY_YEAR.exec(text);
  if (m) {
    const month = monthNumber(m[1]);
    const minutes = timeOf(m[4]);
    if (!month || minutes === null) return unreadable;
    return onDay(Number(m[3]), month, Number(m[2]), minutes ?? null, rules.timeZone) ?? unreadable;
  }
  return unreadable;
}

/** What to say on an enquiry whose date couldn't be used (null when it could). */
export function importDateProblem(d: ImportDate): string | null {
  if (d.kind === "unreadable") return `the date "${d.text}" couldn't be read`;
  if (d.kind === "ambiguous") return `the date "${d.text}" could be ${d.readings[0]} or ${d.readings[1]}`;
  return null;
}
