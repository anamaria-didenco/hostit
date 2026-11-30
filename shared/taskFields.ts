/**
 * Small rules about a task's fields, shared by the Tasks tab, the Tasks box on
 * an enquiry / event, the automated-task rules and the server.
 */
import { DEFAULT_VENUE_TZ, zonedWallTimeToDate } from "./eventDate";

export const TASK_PRIORITIES = ["low", "normal", "high"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

/**
 * A stored or typed priority as one of low / normal / high. Older tasks and
 * rules can carry other words ("medium", "urgent", "", null): "medium" and
 * anything unknown are "normal", "urgent" is "high".
 */
export function normaliseTaskPriority(p: unknown): TaskPriority {
  const v = String(p ?? "").trim().toLowerCase();
  if (v === "low") return "low";
  if (v === "high" || v === "urgent") return "high";
  return "normal";
}

export type TaskDueState = "overdue" | "today" | "later";

/**
 * How a due date reads: a task is due on a calendar day (the time of day isn't
 * shown), so it is "Due today" all of that day and "Overdue" from the next.
 * Days are the viewer's local days.
 */
export function taskDueState(dueMs: number, nowMs: number = Date.now()): TaskDueState {
  const start = new Date(nowMs); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  if (dueMs < start.getTime()) return "overdue";
  if (dueMs < end.getTime()) return "today";
  return "later";
}

/** "Overdue — ", "Due today — " or "Due ", put before the date. */
export function taskDuePrefix(state: TaskDueState): string {
  return state === "overdue" ? "Overdue — " : state === "today" ? "Due today — " : "Due ";
}

/**
 * Where "Overdue" starts on the server (the Tasks tab's Overdue and Upcoming
 * filters, the Overview's overdue count and Needs-you-today list): the start
 * of today in the venue's time zone. A task due earlier today is "Due today"
 * on its row (taskDueState), so it isn't counted as overdue until tomorrow.
 * An unknown zone falls back to the default venue zone.
 */
export function taskOverdueBefore(tz: string | null | undefined, nowMs: number = Date.now()): number {
  let ymd: { y: number; m: number; d: number };
  try {
    ymd = ymdIn(tz || DEFAULT_VENUE_TZ, nowMs);
  } catch {
    tz = DEFAULT_VENUE_TZ;
    ymd = ymdIn(tz, nowMs);
  }
  // zonedWallTimeToDate nudges an exact UTC midnight on by 1 ms (its marker
  // for "has a time"); midnight anywhere is on a whole second, so drop it.
  const start = zonedWallTimeToDate(ymd.y, ymd.m, ymd.d, 0, 0, tz || DEFAULT_VENUE_TZ).getTime();
  return Math.floor(start / 1000) * 1000;
}

/**
 * Whether a task has a due date. A stored 0 (or anything not a real number) is
 * no date, as every task screen reads it (`task.dueDate ? … : …`).
 */
export function taskHasDueDate(dueDate: number | null | undefined): dueDate is number {
  return typeof dueDate === "number" && Number.isFinite(dueDate) && dueDate !== 0;
}

/**
 * The one overdue test: an open task with a due date before `overdueBefore`
 * (taskOverdueBefore in the venue's zone). The Overdue Tasks tile and the
 * Tasks badge (dashboard.stats), the Tasks tab's Overdue filter and the
 * Overview's Tasks card (tasksDueNow) all count with it, so they agree.
 */
export function isTaskOverdue(t: { completed?: boolean | null; dueDate?: number | null }, overdueBefore: number): boolean {
  return !t.completed && taskHasDueDate(t.dueDate) && t.dueDate < overdueBefore;
}

function ymdIn(tz: string, nowMs: number) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date(nowMs));
  const n = (t: string) => Number(parts.find(p => p.type === t)?.value);
  return { y: n("year"), m: n("month"), d: n("day") };
}

/**
 * The tasks the Overview's Tasks card lists: every open task due before today
 * (`overdue`, by the same taskOverdueBefore rule as the Tasks tab's Overdue
 * filter and the Overdue Tasks tile) and every one due today (`today`), both
 * in the venue's time zone. A task with no due date, or due tomorrow or later,
 * is in neither.
 *
 * Order: the day it was due, earliest first (most overdue first), then high
 * priority before normal before low on the same day, then the due time, then
 * the order the tasks were made in.
 */
export function tasksDueNow<T extends { id: number; dueDate: number | null; completed?: boolean | null; priority?: string | null }>(
  rows: readonly T[], tz: string | null | undefined, nowMs: number = Date.now(),
): { overdue: T[]; today: T[] } {
  const zone = safeZone(tz);
  const start = taskOverdueBefore(zone, nowMs);
  const end = taskTodayEnd(zone, nowMs);
  const keyed = rows
    .filter(t => !t.completed && taskHasDueDate(t.dueDate) && t.dueDate < end)
    .map(t => ({ t, day: dayKeyIn(zone, t.dueDate!), rank: PRIORITY_RANK[normaliseTaskPriority(t.priority)] }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) || a.rank - b.rank || a.t.dueDate! - b.t.dueDate! || a.t.id - b.t.id);
  return {
    overdue: keyed.filter(k => isTaskOverdue(k.t, start)).map(k => k.t),
    today: keyed.filter(k => !isTaskOverdue(k.t, start)).map(k => k.t),
  };
}

const PRIORITY_RANK: Record<TaskPriority, number> = { high: 0, normal: 1, low: 2 };

/** The start of tomorrow in the venue's zone: a task due before it (and not before today) is due today. */
export function taskTodayEnd(tz: string | null | undefined, nowMs: number = Date.now()): number {
  const zone = safeZone(tz);
  // Noon tomorrow is tomorrow whatever daylight saving does tonight.
  return taskOverdueBefore(zone, taskOverdueBefore(zone, nowMs) + 36 * 3_600_000);
}

/** Whole days late in the venue's zone: due yesterday is 1, never less than 1 for an overdue task. */
export function taskDaysOverdue(dueMs: number, tz: string | null | undefined, nowMs: number = Date.now()): number {
  const zone = safeZone(tz);
  const [ay, am, ad] = dayKeyIn(zone, dueMs).split("-").map(Number);
  const [by, bm, bd] = dayKeyIn(zone, nowMs).split("-").map(Number);
  return Math.max(1, Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000));
}

/**
 * The due time to show next to "Due today", as "HH:MM" in the venue's zone, or
 * null at noon: the time a task made by a rule or a follow-up date, or picked
 * from a date box, is given when it has no time of its own (so it isn't one).
 */
export function taskDueClock(dueMs: number, tz: string | null | undefined): string | null {
  // An older task saved as a bare date (midnight UTC) has no time either.
  if (dueMs % 86_400_000 === 0) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: safeZone(tz), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(dueMs));
  const h = parts.find(p => p.type === "hour")?.value ?? "12";
  const m = parts.find(p => p.type === "minute")?.value ?? "00";
  const hhmm = `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
  return hhmm === "12:00" ? null : hhmm;
}

function safeZone(tz: string | null | undefined): string {
  const zone = tz || DEFAULT_VENUE_TZ;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return zone; } catch { return DEFAULT_VENUE_TZ; }
}

function dayKeyIn(tz: string, ms: number): string {
  const { y, m, d } = ymdIn(tz, ms);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
