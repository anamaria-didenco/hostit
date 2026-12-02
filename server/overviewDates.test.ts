import { describe, it, expect } from "vitest";
import { dayLabel, hhmmLabel } from "@/lib/overviewDates";

describe("overviewDates", () => {
  it("dayLabel: a venue day as weekday, day and month", () => {
    expect(dayLabel("2026-12-01")).toBe("Tue, 1 Dec");
    expect(dayLabel("2026-11-20", "2026-12-01")).toBe("Fri, 20 Nov");
  });

  it("dayLabel: a day in another year than today says the year instead of the weekday", () => {
    expect(dayLabel("2025-11-20", "2026-12-01")).toBe("20 Nov 2025");
    expect(dayLabel("2027-01-04", "2026-12-01")).toBe("4 Jan 2027");
  });

  it("dayLabel: nothing for a key that isn't a day", () => {
    expect(dayLabel("")).toBe("");
    expect(dayLabel("not-a-day", "2026-12-01")).toBe("");
  });

  it("hhmmLabel", () => {
    expect(hhmmLabel("08:00")).toBe("8 am");
    expect(hhmmLabel("18:30")).toBe("6:30 pm");
    expect(hhmmLabel(null)).toBe("");
  });
});
