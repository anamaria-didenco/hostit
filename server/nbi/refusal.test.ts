import { describe, it, expect } from "vitest";
import { NbiError, errorFromResponse } from "./platformClient";
import { noSlotText, refusal } from "./reconcile";

const d = { partySize: 27, sectionName: "La Saletta", date: "2026-12-18", startTime: "18:00" };

/** Now Book It's answer when the venue's online booking settings turn a
 *  request away (seen live, Dec 2026, for every party over 10). */
const bookingSettings400 = () =>
  errorFromResponse(400, JSON.stringify({
    code: "ValidationError",
    message: "Request rejected by this venue's booking settings",
    requestId: "c51c2f77-fd14-49d4-afa8-4a51601d6bb8",
  }), "reservations", null);

describe("refusal", () => {
  it("names Now Book It's online party limit for a 'booking settings' 400", () => {
    const r = refusal(bookingSettings400(), d);
    expect(r.code).toBe("too_big");
    expect(r.text).toContain("Maximum number of people in an online booking");
    expect(r.text).toContain("at least 27");
    expect(r.text).toContain("(Now Book It reference c51c2f77-fd14-49d4-afa8-4a51601d6bb8)");
  });

  it("still reads a notice-period 400 as the notice period", () => {
    const e = new NbiError("validation", "refused", {
      status: 400, detail: "Request body failed validation",
      fieldErrors: { localBookingDateAndTime: ["Inside the venue's minimum notice period"] },
    });
    expect(refusal(e, d).code).toBe("notice");
  });

  it("leaves an unknown 400 as other", () => {
    const e = new NbiError("validation", "refused", { status: 400, detail: "Something else" });
    expect(refusal(e, d).code).toBe("other");
  });
});

describe("noSlotText", () => {
  it("points at the schedule when no service runs near the time", () => {
    const t = noSlotText({ ...d, partySize: 16, date: "2026-12-03", startTime: "12:30" }, false);
    expect(t).toContain("no sitting runs then");
    expect(t).toContain("Settings → Diary → Schedule");
  });

  it("keeps the plain no-table message when a service is open", () => {
    expect(noSlotText(d, true)).toMatch(/^Now Book It has no table free for 27 in La Saletta within an hour of /);
  });
});
