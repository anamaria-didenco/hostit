import { describe, it, expect } from "vitest";
import {
  CORE_STATUS_KEYS,
  DEFAULT_STATUSES,
  customStatusesError,
  isCoreStatus,
  withCoreStatuses,
  holdColourClash,
  holdColourNote,
  keepHoldDistinct,
  parseCustomStatuses,
  statusEditorSeed,
  type StatusDef,
} from "@shared/enquiryStatuses";

const saved: StatusDef[] = [
  { key: "new", label: "New Enquiry", colorId: "blue" },
  { key: "contacted", label: "Contacted", colorId: "forest" },
  { key: "proposal_sent", label: "Proposal Sent", colorId: "amber" },
  { key: "site_visit", label: "Site Visit", colorId: "teal" },
  { key: "negotiating", label: "Negotiating", colorId: "orange" },
  { key: "tentative", label: "On Hold", colorId: "purple" },
  { key: "booked", label: "Confirmed", colorId: "forest" },
  { key: "finished", label: "Finished", colorId: "gray" },
  { key: "lost", label: "Lost", colorId: "red" },
];

describe("built-in statuses can be renamed but not deleted", () => {
  it("treats every default status as built in, and a venue's own as not", () => {
    expect(CORE_STATUS_KEYS).toEqual(DEFAULT_STATUSES.map(s => s.key));
    expect(isCoreStatus("contacted")).toBe(true);
    expect(isCoreStatus("tentative")).toBe(true);
    expect(isCoreStatus("site_visit")).toBe(false);
  });

  it("accepts a list with every built-in status, renamed or reordered", () => {
    const renamed = saved.map(s => (s.key === "contacted" ? { ...s, label: "Replied" } : s)).reverse();
    expect(customStatusesError(JSON.stringify(renamed))).toBeNull();
  });

  it("refuses a list that drops a built-in status, naming it", () => {
    const noContacted = saved.filter(s => s.key !== "contacted");
    expect(customStatusesError(JSON.stringify(noContacted))).toBe(
      '"Contacted" is a built-in status the app moves enquiries into, so it can be renamed but not deleted.',
    );
    const two = saved.filter(s => s.key !== "tentative" && s.key !== "lost");
    expect(customStatusesError(JSON.stringify(two))).toMatch(/^"On Hold" and "Lost" are built-in statuses/);
    expect(customStatusesError("not json")).toMatch(/couldn't be read/);
    expect(customStatusesError("[]")).toMatch(/couldn't be read/);
  });

  it("puts back built-in statuses an older list deleted, in their default place, so their enquiries show again", () => {
    const old = [
      { key: "new", label: "New", colorId: "blue" },
      { key: "site_visit", label: "Site Visit", colorId: "teal" },
      { key: "booked", label: "Booked!", colorId: "forest" },
    ];
    const fixed = withCoreStatuses(old);
    expect(fixed.map(s => s.key)).toEqual(["new", "contacted", "proposal_sent", "negotiating", "tentative", "site_visit", "booked", "finished", "lost"]);
    expect(fixed.find(s => s.key === "booked")?.label).toBe("Booked!");
    expect(parseCustomStatuses(JSON.stringify(old)).map(s => s.key)).toEqual(fixed.map(s => s.key));
    expect(withCoreStatuses(saved)).toBe(saved);
  });
});

describe("statusEditorSeed (Settings > Enquiry Statuses opened from a link)", () => {
  it("gives the editor nothing to start from while the venue's settings are still loading", () => {
    // The old editor was seeded with parseCustomStatuses(undefined) = the defaults, and its
    // first save wrote them over the venue's real list (deleted statuses came back,
    // Contacted went back to Sky).
    expect(statusEditorSeed(undefined)).toBeNull();
  });

  it("starts from the venue's saved list once it has loaded", () => {
    expect(statusEditorSeed({ customStatuses: JSON.stringify(saved) })).toEqual(saved);
  });

  it("starts from the defaults for a venue with no saved list or no settings row yet", () => {
    expect(statusEditorSeed({ customStatuses: null })).toEqual(DEFAULT_STATUSES);
    expect(statusEditorSeed(null)).toEqual(DEFAULT_STATUSES);
  });
});

describe("On Hold kept distinct from Proposal Sent", () => {
  const goldHold = saved.map(s => (s.key === "tentative" ? { ...s, colorId: "amber" } : s));

  it("detects Gold/Yellow on both and recolours only On Hold", () => {
    expect(holdColourClash(saved)).toBe(false);
    expect(holdColourClash(goldHold)).toBe(true);
    const fixed = keepHoldDistinct(goldHold);
    expect(fixed.find(s => s.key === "tentative")?.colorId).toBe("purple");
    expect(fixed.find(s => s.key === "proposal_sent")?.colorId).toBe("amber");
    expect(parseCustomStatuses(JSON.stringify(goldHold))).toEqual(fixed);
  });

  it("explains the override in the venue's own words, and says nothing when there is none", () => {
    expect(holdColourNote(saved)).toBeNull();
    const renamed = goldHold.map(s => (s.key === "tentative" ? { ...s, label: "Pencilled In" } : s));
    expect(holdColourNote(renamed)).toBe(
      "Pencilled In will show in Purple so it can't be mistaken for Proposal Sent (Gold and Yellow look too alike).",
    );
  });

  it("leaves the list alone when either status is missing", () => {
    const noProposal = goldHold.filter(s => s.key !== "proposal_sent");
    expect(holdColourClash(noProposal)).toBe(false);
    expect(keepHoldDistinct(noProposal)).toBe(noProposal);
  });
});
