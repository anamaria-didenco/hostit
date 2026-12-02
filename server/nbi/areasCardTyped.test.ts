import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

/**
 * The Areas card's own code (its effects, and the edits it keeps while the
 * owner is elsewhere in Settings) when area IDs are typed before any Now Book
 * It venue is saved. There is no DOM library here, so the card runs on a
 * small stand-in for React's hooks: each change runs the card again, then its
 * effects, until nothing changes; leaving runs the effects' clean-ups.
 */
const r = vi.hoisted(() => {
  type Slot = { value?: any; deps?: readonly unknown[]; cleanup?: unknown; set?: (v: unknown) => void };
  const card = {
    slots: [] as Slot[], i: 0, busy: false, again: false,
    queued: [] as Array<{ slot: Slot; run: () => unknown }>,
    draw: null as null | (() => unknown), tree: null as unknown,
  };
  const slot = () => (card.slots[card.i++] ??= {});
  const changed = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
    !a || !b || a.length !== b.length || a.some((x, k) => !Object.is(x, b[k]));
  const cleanUp = (s: Slot) => { if (typeof s.cleanup === "function") s.cleanup(); s.cleanup = undefined; };
  function flush() {
    if (card.busy) { card.again = true; return; }
    card.busy = true;
    try {
      for (let n = 0; n < 50; n++) {
        card.again = false; card.i = 0; card.queued = [];
        card.tree = card.draw!();
        // As React does: every clean-up first, then every effect.
        card.queued.forEach(q => cleanUp(q.slot));
        card.queued.forEach(q => { q.slot.cleanup = q.run(); });
        if (!card.again) return;
      }
      throw new Error("The card kept changing");
    } finally { card.busy = false; }
  }
  const hooks = {
    useState(init: unknown) {
      const s = slot();
      if (!("value" in s)) s.value = typeof init === "function" ? (init as () => unknown)() : init;
      s.set ??= (next: unknown) => {
        const v = typeof next === "function" ? (next as (p: unknown) => unknown)(s.value) : next;
        if (Object.is(v, s.value)) return;
        s.value = v;
        flush();
      };
      return [s.value, s.set];
    },
    useRef(init: unknown) { const s = slot(); if (!("value" in s)) s.value = { current: init }; return s.value; },
    useMemo(make: () => unknown, deps: readonly unknown[]) {
      const s = slot();
      if (!("value" in s) || changed(s.deps, deps)) { s.value = make(); s.deps = deps; }
      return s.value;
    },
    useEffect(run: () => unknown, deps?: readonly unknown[]) {
      const s = slot();
      if (!("deps" in s) || changed(s.deps, deps)) { s.deps = deps; card.queued.push({ slot: s, run }); }
    },
    useId: () => "card",
  };
  return {
    card, hooks,
    mount(draw: () => unknown) { card.slots = []; card.draw = draw; flush(); },
    rerender: flush,
    unmount() { card.slots.forEach(cleanUp); card.slots = []; card.draw = null; card.tree = null; },
  };
});

const t = vi.hoisted(() => ({ data: undefined as any, sent: [] as any[] }));

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...r.hooks }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ nbi: { listAreas: { invalidate() {} }, getConnection: { invalidate() {} } } }),
    nbi: {
      listAreas: { useQuery: () => ({ data: t.data, isLoading: !t.data, isError: false }) },
      refreshAreas: { useMutation: () => ({ mutate() {}, isPending: false }) },
      saveMappings: {
        useMutation: (opts: any) => ({
          mutate(input: any) { t.sent.push(input); opts.onSuccess?.({ saved: input.rows.length }, input); },
          isPending: false, isSuccess: false,
        }),
      },
    },
  },
}));
vi.mock("sonner", () => ({ toast: { success() {}, warning() {}, error() {} } }));

import NbiAreaMappings from "../../client/src/components/NbiAreaMappings";

/** What the server sends for one space, Restaurant, with no area saved. */
const areas = (connectionKey: string | null) => ({
  connectionKey, spaces: [{ id: 1, name: "Restaurant", maxCapacity: 40 }], mappings: [], sections: [], services: [],
  catalogFetchedAt: null, defaultBufferMinutes: 30, inactiveMappedSpaces: 0,
});

type El = { type: unknown; props: Record<string, any> };
const isEl = (n: unknown): n is El => !!n && typeof n === "object" && "props" in n;
function* walk(n: unknown): Generator<El> {
  if (Array.isArray(n)) { for (const c of n) yield* walk(c); return; }
  if (isEl(n)) { yield n; yield* walk(n.props.children); }
}
const textOf = (n: unknown): string =>
  typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(textOf).join("") : isEl(n) ? textOf(n.props.children) : "";
const text = () => textOf(r.card.tree);
const byId = (end: string) => [...walk(r.card.tree)].find(e => typeof e.props.id === "string" && e.props.id.endsWith(end));
const typed = () => byId("-hand-1")?.props.value ?? "(no area ID field)";

const mount = () => r.mount(() => NbiAreaMappings({ keySaved: t.data?.connectionKey != null }));
/** The owner picks "Enter an area ID…" for Restaurant and types one. */
function typeAreaId(id: string) {
  byId("-area-1")!.props.onChange({ target: { value: "__hand__" } });
  byId("-hand-1")!.props.onChange({ target: { value: id } });
}
function save() {
  const button = [...walk(r.card.tree)].find(e => e.type === "button" && /Save areas/.test(textOf(e.props.children)))!;
  button.props.onClick();
  return t.sent.at(-1);
}

describe("Areas card: area IDs typed before the first venue is saved", () => {
  beforeAll(() => { vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} }); });
  afterAll(() => { vi.unstubAllGlobals(); });

  it("stay when the first venue is saved while the card is open, and Save sends them for that venue", () => {
    t.data = areas(null);
    mount();
    typeAreaId("section_main");
    expect(text()).toMatch(/aren't saved yet/);

    t.data = areas("uat:1001");
    r.rerender();
    expect(typed()).toBe("section_main");
    expect(text()).toMatch(/aren't saved yet/);
    expect(text()).not.toMatch(/so they were cleared/);

    const sent = save();
    expect(sent.expectedConnectionKey).toBe("uat:1001");
    expect(sent.rows).toEqual([expect.objectContaining({ spaceId: 1, sectionId: "section_main" })]);
    expect(text()).not.toMatch(/aren't saved yet/);
    r.unmount();
  });

  it("come back when the first venue was saved while the owner was elsewhere in Settings, and Save sends them for that venue", () => {
    t.data = areas(null);
    mount();
    typeAreaId("section_main");
    r.unmount();

    // Saved in another tab, or the list refetch landed after the owner left.
    t.data = areas("uat:1001");
    mount();
    expect(typed()).toBe("section_main");
    expect(text()).toMatch(/Your unsaved changes to the areas are back/);
    expect(text()).toMatch(/aren't saved yet/);

    const sent = save();
    expect(sent.expectedConnectionKey).toBe("uat:1001");
    expect(sent.rows).toEqual([expect.objectContaining({ spaceId: 1, sectionId: "section_main" })]);
    r.unmount();
  });

  it("don't come back for a different venue once one was saved", () => {
    t.data = areas("uat:1001");
    mount();
    typeAreaId("section_main");
    r.unmount();

    t.data = areas("uat:2002");
    mount();
    expect(typed()).toBe("(no area ID field)");
    expect(text()).not.toMatch(/aren't saved yet/);
    r.unmount();
  });
});
