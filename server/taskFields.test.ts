import { describe, expect, it } from "vitest";
import { normaliseTaskPriority, taskDuePrefix, taskDueState, taskOverdueBefore, tasksDueNow, taskTodayEnd, taskDaysOverdue, taskDueClock, isTaskOverdue, taskHasDueDate } from "../shared/taskFields";

describe("normaliseTaskPriority", () => {
  it("keeps low / normal / high and reads older words sensibly", () => {
    expect(normaliseTaskPriority("low")).toBe("low");
    expect(normaliseTaskPriority("normal")).toBe("normal");
    expect(normaliseTaskPriority("HIGH")).toBe("high");
    expect(normaliseTaskPriority("medium")).toBe("normal");
    expect(normaliseTaskPriority("urgent")).toBe("high");
    expect(normaliseTaskPriority("")).toBe("normal");
    expect(normaliseTaskPriority(null)).toBe("normal");
    expect(normaliseTaskPriority(undefined)).toBe("normal");
  });
});

describe("taskDueState", () => {
  const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
  const now = at(2026, 11, 17, 15, 30);

  it("a task due earlier today is due today, not overdue (both places agree)", () => {
    expect(taskDueState(at(2026, 11, 17, 12), now)).toBe("today");
    expect(taskDueState(at(2026, 11, 17, 0), now)).toBe("today");
    expect(taskDueState(at(2026, 11, 17, 23, 59), now)).toBe("today");
  });

  it("yesterday or before is overdue; tomorrow on is later", () => {
    expect(taskDueState(at(2026, 11, 16, 23, 59), now)).toBe("overdue");
    expect(taskDueState(at(2026, 10, 1), now)).toBe("overdue");
    expect(taskDueState(at(2026, 11, 18, 0), now)).toBe("later");
  });

  it("words before the date", () => {
    expect(taskDuePrefix("overdue")).toBe("Overdue — ");
    expect(taskDuePrefix("today")).toBe("Due today — ");
    expect(taskDuePrefix("later")).toBe("Due ");
  });
});

describe("taskOverdueBefore", () => {
  // 13:16 on Wed 18 Nov 2026 in Auckland (NZDT, UTC+13) is 00:16 UTC that day.
  const now = Date.UTC(2026, 10, 18, 0, 16);

  it("is the start of today in the venue's zone", () => {
    expect(new Date(taskOverdueBefore("Pacific/Auckland", now)).toISOString()).toBe("2026-11-17T11:00:00.000Z");
    expect(new Date(taskOverdueBefore("UTC", now)).toISOString()).toBe("2026-11-18T00:00:00.000Z");
    // Late evening in Sydney is still the 18th's start there.
    expect(new Date(taskOverdueBefore("Australia/Sydney", Date.UTC(2026, 10, 18, 12))).toISOString()).toBe("2026-11-17T13:00:00.000Z");
  });

  it("so a task due 9am today is not overdue, one due yesterday is", () => {
    const nineToday = Date.UTC(2026, 10, 17, 20); // 09:00 18 Nov NZDT
    const yesterday = Date.UTC(2026, 10, 17, 10, 59); // 23:59 17 Nov NZDT
    expect(nineToday < taskOverdueBefore("Pacific/Auckland", now)).toBe(false);
    expect(yesterday < taskOverdueBefore("Pacific/Auckland", now)).toBe(true);
    // An old date-only task (midnight UTC on the 18th) is due today too.
    expect(Date.UTC(2026, 10, 18) < taskOverdueBefore("Pacific/Auckland", now)).toBe(false);
  });

  it("handles the day daylight saving starts, and an unknown or empty zone", () => {
    // NZ daylight saving starts 2am Sun 27 Sep 2026: midnight that day is still +12.
    expect(new Date(taskOverdueBefore("Pacific/Auckland", Date.UTC(2026, 8, 27, 3))).toISOString()).toBe("2026-09-26T12:00:00.000Z");
    expect(taskOverdueBefore("Not/AZone", now)).toBe(taskOverdueBefore("Pacific/Auckland", now));
    expect(taskOverdueBefore(null, now)).toBe(taskOverdueBefore("Pacific/Auckland", now));
  });
});

// The Overview's Tasks card: what is overdue and what is due today, in the
// venue's zone. Clock: Tue 1 Dec 2026, 09:15 in Auckland (NZDT, UTC+13).
describe("tasksDueNow", () => {
  const TZ = "Pacific/Auckland";
  const NOW = Date.UTC(2026, 10, 30, 20, 15);
  // A wall-clock time in Auckland in Dec 2026 (UTC+13).
  const nz = (d: number, h: number, mi = 0) => Date.UTC(2026, 11, d, h - 13, mi);
  let next = 1;
  const task = (dueDate: number | null, extra: { priority?: string | null; completed?: boolean } = {}) =>
    ({ id: next++, dueDate, priority: "normal" as string | null, completed: false, ...extra });

  it("an 8 am task today is due today, though 8 am has passed", () => {
    const t = task(nz(1, 8));
    expect(tasksDueNow([t], TZ, NOW)).toEqual({ overdue: [], today: [t] });
  });

  it("23:30 yesterday is overdue; tomorrow, no date and done are in neither", () => {
    const yesterday = task(Date.UTC(2026, 10, 30, 10, 30)); // 23:30 Mon 30 Nov NZDT
    const tomorrow = task(nz(2, 12));
    const undated = task(null);
    const done = task(nz(1, 8), { completed: true });
    const r = tasksDueNow([yesterday, tomorrow, undated, done], TZ, NOW);
    expect(r.overdue).toEqual([yesterday]);
    expect(r.today).toEqual([]);
  });

  it("splits at NZ midnight, not UTC midnight", () => {
    const lastMsYesterday = task(Date.UTC(2026, 10, 30, 10, 59, 59, 999)); // 23:59:59.999 Mon
    const firstMsToday = task(Date.UTC(2026, 10, 30, 11, 0));             // 00:00 Tue
    const lastMsToday = task(Date.UTC(2026, 11, 1, 10, 59, 59, 999));     // 23:59:59.999 Tue
    const firstMsTomorrow = task(Date.UTC(2026, 11, 1, 11, 0));           // 00:00 Wed
    const r = tasksDueNow([lastMsYesterday, firstMsToday, lastMsToday, firstMsTomorrow], TZ, NOW);
    expect(r.overdue.map(t => t.id)).toEqual([lastMsYesterday.id]);
    expect(r.today.map(t => t.id)).toEqual([firstMsToday.id, lastMsToday.id]);
    expect(new Date(taskTodayEnd(TZ, NOW)).toISOString()).toBe("2026-12-01T11:00:00.000Z");
  });

  it("uses the same overdue line as the Tasks tab and the tile (taskOverdueBefore)", () => {
    const rows = Array.from({ length: 48 }, (_, i) => task(NOW - i * 3_600_000));
    const r = tasksDueNow(rows, TZ, NOW);
    expect(r.overdue.length).toBe(rows.filter(t => t.dueDate! < taskOverdueBefore(TZ, NOW)).length);
    expect(r.overdue.length + r.today.length).toBe(48);
  });

  it("most overdue first; on the same day high priority first, then low last", () => {
    const old = task(nz(1, 12) - 9 * 86_400_000);
    const ydLowEarly = task(nz(1, 9) - 86_400_000, { priority: "low" });
    const ydNormal = task(nz(1, 12) - 86_400_000);
    const ydHighLate = task(nz(1, 17) - 86_400_000, { priority: "high" });
    const ydUrgent = task(nz(1, 18) - 86_400_000, { priority: "urgent" }); // an older word for high
    const todayLow = task(nz(1, 8), { priority: "low" });
    const todayHigh = task(nz(1, 15), { priority: "high" });
    const r = tasksDueNow([ydNormal, todayLow, ydLowEarly, old, ydUrgent, todayHigh, ydHighLate], TZ, NOW);
    expect(r.overdue.map(t => t.id)).toEqual([old.id, ydHighLate.id, ydUrgent.id, ydNormal.id, ydLowEarly.id]);
    expect(r.today.map(t => t.id)).toEqual([todayHigh.id, todayLow.id]);
  });

  it("a day that daylight saving shortens is still one day", () => {
    // NZ clocks go forward at 2 am Sun 27 Sep 2026: that day runs 12:00Z Sat to 11:00Z Sun.
    const now = Date.UTC(2026, 8, 26, 20); // 09:00 Sun 27 Sep NZDT
    const lateSun = task(Date.UTC(2026, 8, 27, 10, 30)); // 23:30 Sun NZDT
    const earlyMon = task(Date.UTC(2026, 8, 27, 11, 30)); // 00:30 Mon NZDT
    const lateSat = task(Date.UTC(2026, 8, 26, 11, 30)); // 23:30 Sat NZST
    const r = tasksDueNow([lateSun, earlyMon, lateSat], TZ, now);
    expect(r.today.map(t => t.id)).toEqual([lateSun.id]);
    expect(r.overdue.map(t => t.id)).toEqual([lateSat.id]);
    expect(new Date(taskTodayEnd(TZ, now)).toISOString()).toBe("2026-09-27T11:00:00.000Z");
  });

  it("a stored 0 or a non-number is no date: the card, the tile and the Tasks tab all leave it out (isTaskOverdue)", () => {
    const zero = task(0);
    const nan = task(Number.NaN);
    const late = task(nz(1, 12) - 2 * 86_400_000);
    const doneLate = task(nz(1, 12) - 2 * 86_400_000, { completed: true });
    const rows = [zero, nan, late, doneLate, task(null), task(nz(1, 8)), task(nz(3, 12))];
    const r = tasksDueNow(rows, TZ, NOW);
    expect(r.overdue).toEqual([late]);
    expect(r.today.map(t => t.dueDate)).toEqual([nz(1, 8)]);
    // The one overdue test, as getDashboardStats and tasks.list({ filter: "overdue" }) use it.
    const before = taskOverdueBefore(TZ, NOW);
    expect(rows.filter(t => isTaskOverdue(t, before))).toEqual(r.overdue);
    expect(isTaskOverdue(zero, before)).toBe(false);
    expect([0, Number.NaN, null, undefined, Infinity].map(taskHasDueDate)).toEqual([false, false, false, false, false]);
    expect(taskHasDueDate(1)).toBe(true);
  });

  it("an unknown zone falls back to the venue default", () => {
    const t = task(nz(1, 8));
    expect(tasksDueNow([t], "Not/AZone", NOW)).toEqual(tasksDueNow([t], TZ, NOW));
    expect(tasksDueNow([t], null, NOW)).toEqual(tasksDueNow([t], TZ, NOW));
  });
});

describe("taskDaysOverdue and taskDueClock", () => {
  const TZ = "Pacific/Auckland";
  const NOW = Date.UTC(2026, 10, 30, 20, 15); // 09:15 Tue 1 Dec NZDT

  it("counts calendar days in the venue's zone, never less than 1", () => {
    expect(taskDaysOverdue(Date.UTC(2026, 10, 29, 23), TZ, NOW)).toBe(1);   // noon Mon: yesterday
    expect(taskDaysOverdue(Date.UTC(2026, 10, 30, 10, 30), TZ, NOW)).toBe(1); // 23:30 Mon
    expect(taskDaysOverdue(Date.UTC(2026, 10, 28, 23), TZ, NOW)).toBe(2);   // noon Sun: 45 h ago, still 2 days
    expect(taskDaysOverdue(Date.UTC(2026, 9, 31, 23), TZ, NOW)).toBe(30);   // noon Sun 1 Nov
  });

  it("shows a time only when it isn't the usual noon", () => {
    expect(taskDueClock(Date.UTC(2026, 10, 30, 23), TZ)).toBeNull();          // noon Tue
    expect(taskDueClock(Date.UTC(2026, 10, 30, 19), TZ)).toBe("08:00");       // 8 am Tue
    expect(taskDueClock(Date.UTC(2026, 10, 30, 21, 30), TZ)).toBe("10:30");
    expect(taskDueClock(Date.UTC(2026, 11, 1), TZ)).toBeNull();               // an old date-only task
  });
});
