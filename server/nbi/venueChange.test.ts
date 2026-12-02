import { describe, it, expect } from "vitest";
import { venueChangeQuestion } from "../../client/src/lib/nbiVenueChange";

describe("Now Book It card: the question before a change of venue or system", () => {
  const from = { venueId: "1001", env: "uat" };

  it("names both venues, and says saved area choices are kept but marked to check", () => {
    const q = venueChangeQuestion({ from, to: { venueId: "2002", env: "uat" }, unsavedAreaChanges: false });
    expect(q).toBe(
      "Change from venue 1001 to venue 2002?\n\n"
      + "VenueFlow will forget the booking statuses, tag and areas it found for venue 1001 on Now Book It's test system, and turn the Now Book It connection off. "
      + "Your saved area choices are kept, but each one is marked for you to check before anything is sent.",
    );
    expect(venueChangeQuestion({ from, to: { venueId: "1001", env: "production" }, unsavedAreaChanges: false }))
      .toMatch(/^Switch venue 1001 from Now Book It's test system to the live Now Book It\?/);
    expect(venueChangeQuestion({ from, to: { venueId: "2002", env: "production" }, unsavedAreaChanges: false }))
      .toMatch(/^Change from venue 1001 to venue 2002 on the live Now Book It\?/);
  });

  it("says unsaved changes on the Areas card will be cleared, only when there are some", () => {
    const to = { venueId: "2002", env: "uat" };
    expect(venueChangeQuestion({ from, to, unsavedAreaChanges: true }))
      .toMatch(/before anything is sent\. Your unsaved area changes will be cleared\.$/);
    expect(venueChangeQuestion({ from, to, unsavedAreaChanges: false })).not.toMatch(/unsaved/);
  });
});
