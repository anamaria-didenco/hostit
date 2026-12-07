import { describe, it, expect } from "vitest";
import { areaLabel, describeDays, setupSummary, weeksCovered } from "../../client/src/lib/nbiSetup";

/** Settings → Now Book It → "Your Now Book It set-up". Invented data. */
describe("Now Book It set-up summary", () => {
  it("says the days plainly, Monday first", () => {
    expect(describeDays([2, 3, 4, 5, 6, 0])).toBe("Tue–Sun");
    expect(describeDays([0, 1, 2, 3, 4, 5, 6])).toBe("every day");
    expect(describeDays([5, 6])).toBe("Fri, Sat");
    expect(describeDays([1, 3, 4, 5, 0])).toBe("Mon, Wed–Fri, Sun");
    expect(describeDays([6, 0])).toBe("Sat, Sun");
    expect(describeDays([])).toBe("");
    expect(describeDays(undefined)).toBe("");
    expect(describeDays([9, -1, 2.5, 3, 3])).toBe("Wed");
  });

  it("lists each area with its services and days", () => {
    const rows = setupSummary(
      [
        { sectionId: "section_main", sectionName: "Main Dining", serviceIds: ["service_dinner", "service_lunch"], serviceDays: { service_dinner: [2, 3, 4, 5, 6, 0], service_lunch: [5, 6] }, lastSeenAt: "" },
        { sectionId: "section_rooftop", sectionName: "section_rooftop", serviceIds: ["service_brunch"], nameUnknown: true, lastSeenAt: "" },
        { sectionId: "section_private", sectionName: "Private Room", serviceIds: ["service_brunch"], serviceDays: { service_brunch: [5] }, lastSeenAt: "" },
      ],
      [
        { serviceId: "service_dinner", serviceName: "Dinner", isEvent: false },
        { serviceId: "service_lunch", serviceName: "Lunch", isEvent: false },
        { serviceId: "service_brunch", serviceName: "Brunch", isEvent: true },
      ],
    );
    expect(rows).toEqual([
      { sectionId: "section_main", area: "Main Dining", offers: "Dinner (Tue–Sun), Lunch (Fri, Sat)" },
      { sectionId: "section_rooftop", area: "Area section_rooftop (seen on bookings)", offers: "Brunch (event)" },
      { sectionId: "section_private", area: "Private Room", offers: "Brunch (event, Fri)" },
    ]);
    expect(areaLabel({ sectionId: "s", sectionName: "Courtyard" })).toBe("Courtyard");
  });

  it("counts the weeks a scan covered", () => {
    expect(weeksCovered("2026-12-04", "2027-02-25")).toBe(12);
    expect(weeksCovered("2026-12-04", "2026-12-17")).toBe(2);
    expect(weeksCovered(null, "2026-12-17")).toBeNull();
  });
});
