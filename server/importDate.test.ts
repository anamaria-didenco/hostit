import { describe, it, expect } from "vitest";
import { importDateOrder, importDateProblem, readImportDate, type ImportDateRules } from "@shared/importDate";

const NZ: ImportDateRules = { order: "dmy", mixed: false, timeZone: "Pacific/Auckland" };
const iso = (d: ReturnType<typeof readImportDate>) => (d.kind === "date" ? d.date.toISOString() : d.kind);

describe("reading imported dates", () => {
  it("reads day/month dates day first, as in New Zealand", () => {
    expect(iso(readImportDate("03/04/2027", NZ))).toBe("2027-04-03T00:00:00.000Z");
    expect(iso(readImportDate("25/12/2027", NZ))).toBe("2027-12-25T00:00:00.000Z");
    expect(iso(readImportDate("3-4-2027", NZ))).toBe("2027-04-03T00:00:00.000Z");
    expect(iso(readImportDate("3.4.27", NZ))).toBe("2027-04-03T00:00:00.000Z");
    expect(readImportDate("03/04/2027", NZ)).toMatchObject({ kind: "date", label: "Sat 3 Apr 2027" });
  });

  it("reads ISO dates, written-out months and Excel's date numbers", () => {
    expect(iso(readImportDate("2027-04-03", NZ))).toBe("2027-04-03T00:00:00.000Z");
    expect(iso(readImportDate("2027/4/3", NZ))).toBe("2027-04-03T00:00:00.000Z");
    expect(iso(readImportDate("3 April 2027", NZ))).toBe("2027-04-03T00:00:00.000Z");
    expect(iso(readImportDate("Sat 3rd Apr 2027", NZ))).toBe("2027-04-03T00:00:00.000Z");
    expect(iso(readImportDate("April 3, 2027", NZ))).toBe("2027-04-03T00:00:00.000Z");
    expect(iso(readImportDate("Sept 14 2027", NZ))).toBe("2027-09-14T00:00:00.000Z");
    // 46480 is 3 April 2027 in Excel (days since 30 Dec 1899).
    expect(iso(readImportDate("46480", NZ))).toBe("2027-04-03T00:00:00.000Z");
    expect(iso(readImportDate(46480, NZ))).toBe("2027-04-03T00:00:00.000Z");
  });

  it("reads Excel's 3-Apr-2027 and two-digit years with a month name", () => {
    // What new Date() used to read, so these files kept their dates before.
    for (const t of ["3-Apr-2027", "03-Apr-27", "3 Apr 27", "3/Apr/2027", "3.Apr.2027", "Sat 3-Apr-27", "Apr-03-2027", "April 3, 27"]) {
      expect(iso(readImportDate(t, NZ)), t).toBe("2027-04-03T00:00:00.000Z");
    }
    expect(iso(readImportDate("15-Aug-2027", NZ))).toBe("2027-08-15T00:00:00.000Z");
    expect(iso(readImportDate("15-Aug-27", NZ))).toBe("2027-08-15T00:00:00.000Z");
    expect(readImportDate("3-Apr-2027", NZ)).toMatchObject({ kind: "date", label: "Sat 3 Apr 2027" });
    // With a time, still a time at the venue.
    expect(iso(readImportDate("3-Apr-27 18:30", NZ))).toBe("2027-04-03T05:30:00.000Z");
    // Still not guessed: no year, a made-up month, or a time where the year should be.
    for (const t of ["3-Apr", "3-Smarch-2027", "3 April 18:30", "Apr 3 18:30", "31-Apr-2027"]) {
      expect(readImportDate(t, NZ).kind, t).toBe("unreadable");
    }
  });

  it("reads exact moments with any offset, including an hour-only one", () => {
    // Postgres writes "+13" for New Zealand daylight time.
    expect(iso(readImportDate("2027-04-03 18:30:00+13", NZ))).toBe("2027-04-03T05:30:00.000Z");
    expect(iso(readImportDate("2027-04-03T18:30:00+13:00", NZ))).toBe("2027-04-03T05:30:00.000Z");
    expect(iso(readImportDate("2027-04-03T18:30:00.000+1300", NZ))).toBe("2027-04-03T05:30:00.000Z");
    expect(iso(readImportDate("2027-04-03 08:15:00-05", NZ))).toBe("2027-04-03T13:15:00.000Z");
    expect(iso(readImportDate("2027/04/03 18:30Z", NZ))).toBe("2027-04-03T18:30:00.000Z");
    expect(readImportDate("2027-04-03 18:30:00+13", NZ)).toMatchObject({ label: "Sat 3 Apr 2027, 6:30 pm" });
    for (const t of ["2027-04-03 25:30:00+13", "2027-04-03 18:30:00+15", "2027-02-30 18:30:00+13", "2027-04-03 late+13"]) {
      expect(readImportDate(t, NZ).kind, t).toBe("unreadable");
    }
  });

  it("takes a time with the date as a time at the venue, in its time zone", () => {
    // 6:30 pm in Auckland on 3 April 2027 (still daylight saving, +13) is 05:30 UTC.
    expect(iso(readImportDate("03/04/2027 18:30", NZ))).toBe("2027-04-03T05:30:00.000Z");
    expect(iso(readImportDate("2027-04-03 6:30 pm", NZ))).toBe("2027-04-03T05:30:00.000Z");
    // A week later daylight saving has ended (+12).
    expect(iso(readImportDate("10/04/2027 18:30", NZ))).toBe("2027-04-10T06:30:00.000Z");
    expect(iso(readImportDate("03/04/2027 18:30", { ...NZ, timeZone: "Australia/Perth" }))).toBe("2027-04-03T10:30:00.000Z");
    expect(readImportDate("03/04/2027 18:30", NZ)).toMatchObject({ label: "Sat 3 Apr 2027, 6:30 pm" });
    // Midnight is how spreadsheets write "no time".
    expect(iso(readImportDate("2027-04-03 00:00:00", NZ))).toBe("2027-04-03T00:00:00.000Z");
    // Noon as an Excel number.
    expect(iso(readImportDate("46480.5", NZ))).toBe(iso(readImportDate("2027-04-03 12:00", NZ)));
    expect(iso(readImportDate("46480.5", NZ))).toBe("2027-04-02T23:00:00.000Z");
    // An exact moment from another system stays that moment.
    expect(iso(readImportDate("2027-04-03T06:30:00Z", NZ))).toBe("2027-04-03T06:30:00.000Z");
  });

  it("doesn't guess: nonsense and impossible days are unreadable", () => {
    for (const t of ["not a date", "31/02/2027", "13/13/2027", "2027-13-01", "3/4", "TBC", "03/04/2027 late", "99999", "Smarch 3 2027"]) {
      expect(readImportDate(t, NZ).kind, t).toBe("unreadable");
    }
    expect(readImportDate("", NZ).kind).toBe("none");
    expect(readImportDate("  ", NZ).kind).toBe("none");
    expect(importDateProblem(readImportDate("25/13/27", NZ))).toBe(`the date "25/13/27" couldn't be read`);
  });

  it("follows the file: month first only when its own rows show it", () => {
    expect(importDateOrder(["03/04/2027", "05/06/2027"])).toEqual({ order: "dmy", mixed: false });
    expect(importDateOrder(["25/12/2027", "03/04/2027"])).toEqual({ order: "dmy", mixed: false });
    expect(importDateOrder(["12/25/2027", "03/04/2027", "2027-01-01"])).toEqual({ order: "mdy", mixed: false });
    expect(importDateOrder(["12/25/2027", "25/12/2027"])).toEqual({ order: "dmy", mixed: true });
    const us: ImportDateRules = { ...NZ, ...importDateOrder(["12/25/2027", "03/04/2027"]) };
    expect(iso(readImportDate("03/04/2027", us))).toBe("2027-03-04T00:00:00.000Z");
    expect(iso(readImportDate("12/25/2027", us))).toBe("2027-12-25T00:00:00.000Z");
  });

  it("calls a date ambiguous when the file writes dates both ways round", () => {
    const mixed: ImportDateRules = { ...NZ, ...importDateOrder(["12/25/2027", "25/12/2027"]) };
    const d = readImportDate("03/04/2027", mixed);
    expect(d).toEqual({ kind: "ambiguous", text: "03/04/2027", readings: ["3 April 2027", "4 March 2027"] });
    expect(importDateProblem(d)).toBe(`the date "03/04/2027" could be 3 April 2027 or 4 March 2027`);
    // The same number twice, or one over 12, still reads one way only.
    expect(iso(readImportDate("05/05/2027", mixed))).toBe("2027-05-05T00:00:00.000Z");
    expect(iso(readImportDate("25/12/2027", mixed))).toBe("2027-12-25T00:00:00.000Z");
  });
});
