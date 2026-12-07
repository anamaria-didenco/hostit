import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import NbiAreaHolds, { joinFromTables, parseJoin } from "../../client/src/components/NbiAreaHolds";

/** Settings → Now Book It → Hold whole areas: a table join only, and an area
 *  held the older way (one booking per table) offers the switch. Invented data. */
vi.mock("@/lib/trpc", () => {
  const data = {
    connectionKey: "uat:1001",
    mappings: [
      { spaceId: 1, sectionId: "section_main", sectionName: "Main Dining", stale: false },
      { spaceId: 2, sectionId: "section_courtyard", sectionName: "Courtyard", stale: false },
      { spaceId: 3, sectionId: "section_bar", sectionName: "Bar", stale: false },
    ],
    sections: [],
    areaHolds: {
      section_main: { seats: [2, 2, 4, 4, 6, 8], minutes: 120 },
      section_courtyard: { seats: [16], minutes: null, join: true, joinMin: 7 },
    },
  };
  const mutation = () => ({ mutate() {}, isPending: false });
  return {
    trpc: {
      useUtils: () => ({}),
      nbi: {
        listAreas: { useQuery: () => ({ data }) },
        saveAreaHolds: { useMutation: mutation },
      },
    },
  };
});

describe("Hold whole areas card", () => {
  it("offers only the table join; an area held the older way shows the switch", () => {
    const html = renderToStaticMarkup(createElement(NbiAreaHolds));
    expect(html).not.toContain("One booking for each table");
    expect(html).not.toContain("Seats at each table");
    expect(html).toContain("Held the older way: one booking for each table (6 tables, 26 seats)");
    expect(html).toContain("Switch to a table join");
    // The join already saved: its Capacity and Min capacity.
    expect(html).toContain('value="16"');
    expect(html).toContain('value="7"');
    expect(html).toContain("Capacity (the most it seats)");
  });

  it("switching starts from every seat there, and one more than the biggest table", () => {
    expect(joinFromTables([2, 2, 4, 4, 6, 8])).toEqual({ cap: "26", min: "9" });
    expect(joinFromTables([10])).toEqual({ cap: "10", min: "10" });
    expect(joinFromTables(Array(60).fill(100))).toEqual({ cap: "500", min: "101" });
    expect(joinFromTables([])).toEqual({ cap: "", min: "" });
    const j = joinFromTables([6, 4, 4, 2]);
    expect(parseJoin(j.cap, j.min)).toEqual({ cap: 16, min: 7, error: null, field: null });
  });
});
