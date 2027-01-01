import { describe, it, expect } from "vitest";
import { importPreviewCount } from "../client/src/lib/importPreview";
import { importStatusKey, importStatusLabel } from "@shared/importStatus";
import { DEFAULT_STATUSES } from "@shared/enquiryStatuses";
import { planImportRow } from "./csvImport";

const KEYS = DEFAULT_STATUSES.map(s => s.key);

describe("reading the imported status column", () => {
  it("reads a hold as on hold, whatever the file calls it", () => {
    for (const t of ["On Hold", "on-hold", "ONHOLD", "Hold", "held", "Tentative", "Provisional", "Pencilled in"]) {
      expect(importStatusKey(t), t).toBe("tentative");
    }
  });

  it("matches the venue's own statuses by key or by the name they gave it", () => {
    const mine = [...DEFAULT_STATUSES, { key: "deposit_paid", label: "Deposit Paid", colorId: "teal" }];
    expect(importStatusKey("Deposit Paid", mine)).toBe("deposit_paid");
    expect(importStatusKey("deposit_paid", mine)).toBe("deposit_paid");
    expect(importStatusKey("Confirmed")).toBe("booked");
    expect(importStatusKey("Finished")).toBe("finished");
    expect(importStatusKey("New Enquiry")).toBe("new");
    // A built-in status the venue renamed.
    const renamed = DEFAULT_STATUSES.map(s => (s.key === "negotiating" ? { ...s, label: "Thinking it over" } : s));
    expect(importStatusKey("Thinking it over", renamed)).toBe("negotiating");
  });

  it("still reads the everyday words other systems use", () => {
    expect(importStatusKey("Quote Sent")).toBe("proposal_sent");
    expect(importStatusKey("in progress")).toBe("contacted");
    expect(importStatusKey("Won")).toBe("booked");
    expect(importStatusKey("Cancelled")).toBe("cancelled");
    expect(importStatusKey("")).toBe("new");
    expect(importStatusKey(null)).toBe("new");
  });

  it("sends a word it doesn't know as it is, never quietly as New", () => {
    expect(importStatusKey("  Awaiting deposit ")).toBe("Awaiting deposit");
    const plan = planImportRow({ status: importStatusKey("Awaiting deposit") }, [], KEYS);
    expect(plan).toMatchObject({ status: "new", pauseFollowUps: false });
    expect(plan.note).toBe(`The file's status "Awaiting deposit" isn't one of your statuses, so it came in as a new enquiry.`);
  });

  it("a held client comes in as Negotiating with follow-ups stopped and a note, not as New", () => {
    const plan = planImportRow({ status: importStatusKey("On Hold"), spaceName: "main hall", eventDate: "3 Apr 2027" }, [{ name: "Main Hall" }], KEYS);
    expect(plan).toMatchObject({ status: "negotiating", pauseFollowUps: true, makeEvent: false, spaceName: "Main Hall" });
    expect(plan.note).toContain("Marked as on hold in the imported file.");
  });

  it("shows in the preview what each row will come in as", () => {
    expect(importStatusLabel("tentative")).toBe("Negotiating (on hold)");
    expect(importStatusLabel("cancelled")).toBe("Lost (cancelled)");
    expect(importStatusLabel("booked")).toBe("Confirmed");
    expect(importStatusLabel("Awaiting deposit")).toBe(`New Enquiry ("Awaiting deposit" isn't one of your statuses)`);
  });

  it("says Finished, not Confirmed, on a finished row that couldn't be an event", () => {
    const plan = planImportRow({ status: importStatusKey("Completed"), eventDate: "3/4/2025" }, [], KEYS);
    expect(plan.status).toBe("negotiating");
    expect(plan.note).toMatch(/^Imported as Finished, but it has no space\./);
  });
});

describe("the import preview's row count", () => {
  const text = (n: number) => { const c = importPreviewCount(n); return c.count == null ? c.lead : `${c.lead} ${c.count} ${c.rest}`; };
  it("says all N rows for a short file, and the first 5 of N for a longer one", () => {
    expect(text(4)).toBe("Showing all 4 rows that will be imported.");
    expect(text(1)).toBe("Showing all 1 row that will be imported.");
    expect(text(5)).toBe("Showing all 5 rows that will be imported.");
    expect(text(6)).toBe("Showing the first 5 of 6 rows that will be imported.");
    expect(text(0)).toBe("No rows can be imported: each row needs a name or an email address.");
  });
});
