import { describe, it, expect, vi, beforeEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import NbiEventPanel, { NbiEventNotice, sendResultView } from "../../client/src/components/NbiEventPanel";

/** The event's Now Book It panel rendered once from a given eventStatus. */
const h = vi.hoisted(() => ({ data: null as unknown }));
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({ mutate() {}, isPending: false });
  return {
    trpc: {
      useUtils: () => ({ nbi: { eventStatus: { invalidate() {} }, syncLog: { invalidate() {} } } }),
      nbi: {
        eventStatus: { useQuery: () => ({ data: h.data, isLoading: false, isError: false }) },
        checkEvent: { useMutation: mutation },
        sendNow: { useMutation: mutation },
        sendAgain: { useMutation: mutation },
      },
    },
  };
});

const area = (over: Record<string, unknown> = {}) => ({
  linkKey: "section:section_courtyard", sectionName: "Courtyard", partySize: 12, day: "Fri 18 Dec", time: "6:00 pm",
  keepClear: false, sendFrom: null, clearWindow: "6–9 pm", whatToDo: null, ...over,
});
const link = (over: Record<string, unknown> = {}) => ({
  id: 1, linkKey: "section:section_courtyard", state: "live", sectionName: "Courtyard", otherConnection: false,
  bookingRef: "90000001", status: "C", partySize: 12, time: "6:00 pm", day: "Fri 18 Dec", sendFrom: null,
  areaOpen: null, areaNote: null, areaCheckedAt: null, driftNote: null, lastError: null, waitingForAnswer: false, refused: false, ...over,
});
const status = (over: { plan?: Record<string, unknown>; links?: unknown[] } = {}) => ({
  mode: "live", ready: true, message: null, log: [],
  plan: { kind: "send", reason: "ok", message: "One booking in Now Book It: 12 in Courtyard, Fri 18 Dec from 6:00 pm.", warnings: [], problems: [], held: false, areas: [area()], ...over.plan },
  links: over.links ?? [link()],
});
const render = () => renderToStaticMarkup(createElement(NbiEventPanel, { bookingId: 7 })).replace(/<!-- -->/g, "");

describe("Now Book It event panel", () => {
  beforeEach(() => { h.data = status(); });

  it("says when the event's changes are held back until a space is fixed", () => {
    h.data = status({ plan: { problems: ['The event\'s space "Courtyard" isn\'t in Settings → Spaces.'], held: true } });
    expect(render()).toContain("VenueFlow isn&#x27;t changing this event&#x27;s Now Book It bookings until this is fixed.");
    h.data = status({ plan: { problems: ['"Garden" isn\'t linked to a Now Book It area.'], held: false } });
    expect(render()).not.toContain("until this is fixed");
  });

  it("a booking cancelled in Now Book It (or moved further than VenueFlow looks) says to cancel a moved one first", () => {
    h.data = status({ links: [link({ state: "nbi_cancelled", driftNote: "It was cancelled (or moved to another day) in Now Book It." })] });
    expect(render()).toContain("If it was moved to another day there, cancel the moved one in Now Book It first.");
    h.data = status({ links: [link({ state: "nbi_cancelled", driftNote: "It was marked as a no-show in Now Book It." })] });
    expect(render()).not.toContain("moved to another day there");
  });
});

describe("a change Now Book It refused", () => {
  const PAID = "Now Book It won't change a booking with a payment on it. Make this change in Now Book It yourself.";

  it("shows under the area, and on the side panel's first view", () => {
    h.data = status({ links: [link({ refused: true, lastError: PAID })] });
    const html = render();
    expect(html).toContain("In Now Book It: 12 guests at 6:00 pm");
    expect(html).toContain(`Not changed: ${PAID.replace(/'/g, "&#x27;")}`);
    expect(renderToStaticMarkup(createElement(NbiEventNotice, { bookingId: 7, onOpen: () => {} }))).toContain("It didn&#x27;t take the latest change (Courtyard).");
  });

  it("a booking left in an area the event no longer uses says why", () => {
    const CANCEL = "Now Book It won't cancel a booking with a payment on it. Cancel it in Now Book It yourself.";
    h.data = status({ plan: { kind: "cancel", reason: "cancelled", message: "The event is cancelled, so its Now Book It booking is cancelled.", areas: [] }, links: [link({ lastError: CANCEL })] });
    expect(render()).toContain(`Courtyard: in Now Book It (ref 90000001), left as it is. ${CANCEL.replace(/'/g, "&#x27;")}`);
  });
});

describe("Send now's result", () => {
  it("says Sent only when something went to Now Book It", () => {
    expect(sendResultView({ ok: true, message: "Fri 18 Dec · Courtyard · added 12 guests", lines: [{ outcome: "ok", summary: "Fri 18 Dec · Courtyard · added 12 guests" }] }, "Sent to Now Book It.").text).toBe("Sent to Now Book It.");
    expect(sendResultView({ ok: true, message: "Now Book It already has this event as it is in VenueFlow.", lines: [] }, "Sent to Now Book It.")).toEqual({ ok: true, text: "Now Book It already has this event as it is in VenueFlow.", lines: [] });
  });

  it("doesn't list the heading again under it", () => {
    const refused = "Fri 18 Dec · Courtyard · not changed (guests 12 → 14): Now Book It won't change a booking with a payment on it. Make this change in Now Book It yourself.";
    const v = sendResultView({ ok: false, message: refused, lines: [{ outcome: "failed", summary: refused }, { outcome: "info", summary: "Fri 18 Dec · Main Dining · something else" }] }, "Sent to Now Book It.");
    expect(v.text).toBe(refused);
    expect(v.lines.map(l => l.summary)).toEqual(["Fri 18 Dec · Main Dining · something else"]);
  });
});

describe("Now Book It line on the side panel", () => {
  it("is quiet when all is well", () => {
    h.data = status();
    expect(renderToStaticMarkup(createElement(NbiEventNotice, { bookingId: 7, onOpen: () => {} }))).toBe("");
  });
});
