/**
 * Reading the event date column of an imported spreadsheet (Enquiries ›
 * Import). JavaScript's own date reading takes "03/04/2027" as 4 March (US
 * order) and can't read "25/12/2027" at all, so a New Zealand file came in
 * with dates swapped or missing, and a Confirmed row could book the wrong day.
 *
 * What it reads:
 *  - 2027-04-03 (and 2027/04/03), with or without a time, and exact moments
 *    from other systems (2027-04-03T05:30:00Z, 2027-04-03 18:30:00+13);
 *  - 3/4/2027, 03-04-27, 3.4.2027: day first, as in New Zealand, unless the
 *    file itself clearly puts the month first (importDateOrder: more than one
 *    row reads like 12/25/2027, and they clearly outnumber rows like
 *    25/12/2027);
 *  - 3 April 2027, Sat 3 Apr 2027, April 3, 2027, and Excel's 3-Apr-2027,
 *    03-Apr-27 and 3 Apr 27 (a two-digit year is 20xx, as above);
 *  - Excel's own date numbers (46480), which is how .xlsx date cells arrive.
 * A time with the date ("18:30", "6:30 pm") is a time at the venue, in its
 * time zone; without one the date is stored as a date only (midnight UTC,
 * shared/eventDate.ts).
 *
 * Anything else is "unreadable". So is a date that only works the other way
 * round from the rest of the file (4/13/2027 in a file read day first): one
 * odd row, often a typo, doesn't decide how the whole file reads. A date that
 * could be read either way round in a file that really uses both orders (as
 * many rows like 25/12/2027 as like 12/25/2027) is "ambiguous". None is
 * guessed: the row comes in with no date and a note quoting the text, and
 * never becomes an event.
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
  /**
   * `fileOrder` is set when the date only works the other way round from the
   * file (4/13/2027 in a file read day first): it's the file's order.
   */
  | { kind: "unreadable"; text: string; fileOrder?: DateOrder }
  | { kind: "ambiguous"; text: string; readings: [string, string] };

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;

const NUMERIC = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:(?:[ T]|,\s*)(.+))?$/;
const ISO = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:(?:[ T]|,\s*)(.+))?$/;
const WEEKDAY = "(?:(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\\.?,?\\s+)?";
// Between the day, month and year: spaces (3 Apr 2027), or Excel's dashes
// (3-Apr-2027), slashes or dots. The year has four digits or two (03-Apr-27).
const SEP = "\\s*[-/.]\\s*";
const YEAR = "(\\d{4}|\\d{2})";
const DAY_MONTH_YEAR = new RegExp(`^${WEEKDAY}(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+|${SEP})([a-z]{3,9})(?:\\.?,?\\s+|${SEP})${YEAR}(?:(?:\\s+|,\\s*)(.+))?$`, "i");
const MONTH_DAY_YEAR = new RegExp(`^${WEEKDAY}([a-z]{3,9})(?:\\.?\\s+|${SEP})(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+|${SEP})${YEAR}(?:(?:\\s+|,\\s*)(.+))?$`, "i");
/** The time of an exact moment: 06:30:00Z, 18:30:00+13, 18:30+13:00, 18:30:00.000+1300. */
const MOMENT = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(z|[+-]\d{2}(?::?\d{2})?)$/i;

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

/**
 * A date and a time with its UTC offset ("18:30:00+13", "06:30Z") as that
 * exact moment. Read by hand, not by new Date(), which refuses an hour-only
 * offset and reads other shapes differently from one browser to the next.
 */
function exactMoment(y: number, m: number, d: number, rest: string): Date | null {
  const t = MOMENT.exec(rest.trim());
  if (!t || !validDay(y, m, d)) return null;
  const h = Number(t[1]), mi = Number(t[2]), sec = Number(t[3] ?? 0);
  if (h > 23 || mi > 59 || sec > 59) return null;
  let offset = 0;
  if (t[5].toLowerCase() !== "z") {
    const digits = t[5].slice(1).replace(":", "");
    const oh = Number(digits.slice(0, 2)), om = Number(digits.slice(2) || 0);
    if (oh > 14 || om > 59) return null;
    offset = (t[5][0] === "-" ? -1 : 1) * (oh * 60 + om);
  }
  const msPart = t[4] ? Math.round(Number(`0.${t[4]}`) * 1000) : 0;
  return new Date(Date.UTC(y, m - 1, d, h, mi, sec, msPart) - offset * 60_000);
}

/** The time part after a date: none, a time, or null when it isn't one. */
const timeOf = (rest: string | undefined): number | null | undefined => (rest === undefined ? undefined : readTime(rest));

/**
 * Which way round the file writes its day/month dates, by weight of evidence.
 * A first number over 12 (25/12/2027) shows a row puts the day first, a
 * second one over 12 (12/25/2027) that it puts the month first; 3/4/2027
 * shows nothing.
 *  - Day first, as in New Zealand, unless month-first rows clearly win: more
 *    than one of them, and at least four times as many as day-first rows.
 *  - The few rows that go against the winner (at most a quarter as many, or
 *    a single row) are odd ones out, often typos: readImportDate calls just
 *    those unreadable, and the rest of the file reads as normal.
 *  - Only when both orders really are common (3 rows each way, say) is the
 *    file "mixed": then 3/4/2027 could be either day, and is ambiguous.
 */
export function importDateOrder(texts: readonly (string | null | undefined)[]): { order: DateOrder; mixed: boolean } {
  let dayFirst = 0, monthFirst = 0;
  for (const t of texts) {
    const m = NUMERIC.exec(String(t ?? "").trim());
    if (!m) continue;
    const a = Number(m[1]), b = Number(m[2]), y = fullYear(m[3]);
    if (a > 12 && validDay(y, b, a)) dayFirst++;
    else if (b > 12 && validDay(y, a, b)) monthFirst++;
  }
  const clearlyMore = (more: number, fewer: number) => fewer * 4 <= more;
  if (monthFirst >= 2 && clearlyMore(monthFirst, dayFirst)) return { order: "mdy", mixed: false };
  if (monthFirst <= 1 || clearlyMore(dayFirst, monthFirst)) return { order: "dmy", mixed: false };
  return { order: "dmy", mixed: true };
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
    // An exact moment from another system (…T06:30:00Z, +13:00, +13): take it as it is.
    if (rest && /(?:z|[+-]\d{2}(?::?\d{2})?)$/i.test(rest)) {
      const at = exactMoment(Number(m[1]), Number(m[2]), Number(m[3]), rest);
      if (!at) return unreadable;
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
    // A real date, but only the other way round from the rest of the file:
    // an odd one out (often a typo), so not guessed.
    if (!rules.mixed && (rules.order === "dmy" ? b > 12 : a > 12)) {
      const real = rules.order === "dmy" ? validDay(y, a, b) : validDay(y, b, a);
      return real ? { kind: "unreadable", text, fileOrder: rules.order } : unreadable;
    }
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
    return onDay(fullYear(m[3]), month, Number(m[1]), minutes ?? null, rules.timeZone) ?? unreadable;
  }
  m = MONTH_DAY_YEAR.exec(text);
  if (m) {
    const month = monthNumber(m[1]);
    const minutes = timeOf(m[4]);
    if (!month || minutes === null) return unreadable;
    return onDay(fullYear(m[3]), month, Number(m[2]), minutes ?? null, rules.timeZone) ?? unreadable;
  }
  return unreadable;
}

/** What to say on an enquiry whose date couldn't be used (null when it could). */
export function importDateProblem(d: ImportDate): string | null {
  if (d.kind === "unreadable" && d.fileOrder) return `the date "${d.text}" couldn't be read (${wrongWayRound(d.fileOrder)})`;
  if (d.kind === "unreadable") return `the date "${d.text}" couldn't be read`;
  if (d.kind === "ambiguous") return `the date "${d.text}" could be ${d.readings[0]} or ${d.readings[1]}`;
  return null;
}

/** Why a date that only works the other way round from the file wasn't read. */
export function wrongWayRound(fileOrder: DateOrder): string {
  return fileOrder === "dmy"
    ? "it only works with the month first, but this file's dates are read day first"
    : "it only works with the day first, but this file's dates are read month first";
}
