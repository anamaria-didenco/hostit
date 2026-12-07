import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";

/**
 * Settings → Integrations → Now Book It (organisation key) → Hold whole areas.
 * A function that takes over an area goes in as one booking for its guests
 * (never fewer than the join's Min capacity, so only the join can seat it) on
 * a table join the owner set up once in Now Book It covering every table of
 * the area. An area saved before joins were the only way (one booking per
 * table) keeps working as it was until the owner switches it to its join.
 */

const LABEL = "font-dm text-[12px] font-semibold text-ink/80 block mb-1";
const FIELD = "w-full min-w-0 min-h-[44px] font-dm text-sm border border-gold/40 rounded px-3 py-2 bg-white text-ink focus:outline-none focus:border-forest disabled:bg-stone-100 disabled:text-ink/50";
const BTN = "inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 font-bebas tracking-widest text-xs rounded aria-disabled:opacity-50 aria-disabled:cursor-not-allowed";
const MAX_TABLES = 60;
const MAX_JOIN = 500;

/** "join": the table join. "tables": the older one booking per table, only
 *  ever as it was saved (it can't be chosen for an area any more). */
type Mode = "join" | "tables";
type Draft = Record<string, { on: boolean; mode: Mode; seats: string; joinSeats: string; joinMin: string }>;

/** The join's Capacity and Min capacity as typed ("26", "9"), or what's wrong with which. */
export function parseJoin(cap: string, min: string): { cap: number | null; min: number | null; error: string | null; field: "cap" | "min" | null } {
  const c = Number(cap.trim());
  if (!cap.trim()) return { cap: null, min: null, error: "Enter the join's Capacity: the most it seats, for example 26.", field: "cap" };
  if (!Number.isInteger(c) || c < 2 || c > MAX_JOIN) return { cap: null, min: null, error: `Capacity: use a whole number from 2 to ${MAX_JOIN}.`, field: "cap" };
  const m = Number(min.trim());
  if (!min.trim()) return { cap: c, min: null, error: "Enter the join's Min capacity: one more than the biggest single table here.", field: "min" };
  if (!Number.isInteger(m) || m < 1 || m > c) return { cap: c, min: null, error: `Min capacity: use a whole number from 1 to ${c} (the Capacity).`, field: "min" };
  return { cap: c, min: m, error: null, field: null };
}

/** An area held the older way (seats at each table) → a join to start from:
 *  Capacity is every seat there, Min capacity one more than its biggest
 *  table (Now Book It offers a join only once no single table fits). */
export function joinFromTables(seats: number[]): { cap: string; min: string } {
  if (!seats.length) return { cap: "", min: "" };
  const cap = Math.min(seats.reduce((n, x) => n + x, 0), MAX_JOIN);
  return { cap: String(cap), min: String(Math.min(Math.max(...seats) + 1, cap)) };
}

/** "2, 2, 4 6" → [2, 2, 4, 6], or why not. */
export function parseSeats(text: string): { seats: number[]; error: string | null } {
  const parts = text.split(/[\s,;]+/).map(p => p.trim()).filter(Boolean);
  if (parts.length === 0) return { seats: [], error: "Enter the seats at each table, for example 2, 2, 4, 6." };
  const seats: number[] = [];
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 1 || n > 100) return { seats: [], error: `"${p}" isn't a number of seats. Use whole numbers from 1 to 100, separated by commas.` };
    seats.push(n);
  }
  if (seats.length > MAX_TABLES) return { seats: [], error: `At most ${MAX_TABLES} tables in an area.` };
  return { seats, error: null };
}

export default function NbiAreaHolds() {
  const uid = useId();
  const utils = trpc.useUtils();
  const { data } = trpc.nbi.listAreas.useQuery();
  const [draft, setDraft] = useState<Draft | null>(null);

  // The areas the spaces go into now (one row each, however many spaces).
  const areas = useMemo(() => {
    const seen = new Map<string, string>();
    for (const m of data?.mappings ?? []) {
      if (m.stale || seen.has(m.sectionId)) continue;
      seen.set(m.sectionId, data?.sections.find(s => s.sectionId === m.sectionId)?.sectionName ?? m.sectionName ?? m.sectionId);
    }
    return [...seen.entries()].map(([sectionId, name]) => ({ sectionId, name }));
  }, [data]);
  const saved: Draft = useMemo(() => {
    const out: Draft = {};
    for (const a of areas) {
      const h = data?.areaHolds?.[a.sectionId];
      out[a.sectionId] = h?.join
        ? { on: true, mode: "join", seats: "", joinSeats: String(h.seats[0] ?? ""), joinMin: String(h.joinMin ?? "") }
        : { on: !!h, mode: h ? "tables" : "join", seats: h ? h.seats.join(", ") : "", joinSeats: "", joinMin: "" };
    }
    return out;
  }, [areas, data]);
  const current = draft ?? saved;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => { if (!dirty) return; const f = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; }; window.addEventListener("beforeunload", f); return () => window.removeEventListener("beforeunload", f); }, [dirty]);

  const save = trpc.nbi.saveAreaHolds.useMutation({
    onSuccess: (r) => {
      setDraft(null);
      utils.nbi.listAreas.invalidate();
      toast.success(r.saved ? `Saved. ${r.saved === 1 ? "That area is" : `Those ${r.saved} areas are`} held whole for every function.` : "Saved. No area is held whole now.");
    },
    onError: (e) => {
      toast.error(e.message || "Couldn't save. Try again.");
      if (e.data?.code === "CONFLICT") utils.nbi.listAreas.invalidate();
    },
  });

  if (!data || areas.length === 0) return null;

  const set = (sectionId: string, patch: Partial<Draft[string]>) =>
    setDraft(prev => ({ ...(prev ?? saved), [sectionId]: { ...(prev ?? saved)[sectionId], ...patch } }));
  const errorFor = (sectionId: string) => {
    const c = current[sectionId];
    if (!c?.on) return null;
    return c.mode === "join" ? parseJoin(c.joinSeats, c.joinMin).error : parseSeats(c.seats).error;
  };
  // The field to fix first: the one in error (or the first one shown).
  const fieldId = (sectionId: string) => {
    const c = current[sectionId];
    if (c?.mode !== "join") return `${uid}-seats-${sectionId}`;
    return parseJoin(c.joinSeats, c.joinMin).field === "min" ? `${uid}-jmin-${sectionId}` : `${uid}-join-${sectionId}`;
  };

  const onSave = () => {
    if (save.isPending || !dirty) return;
    const bad = areas.find(a => errorFor(a.sectionId));
    if (bad) {
      document.getElementById(fieldId(bad.sectionId))?.focus();
      toast.error(`Check the seats for ${bad.name}.`);
      return;
    }
    save.mutate({
      expectedConnectionKey: data.connectionKey ?? null,
      holds: areas.filter(a => current[a.sectionId]?.on).map(a => {
        const c = current[a.sectionId];
        const j = parseJoin(c.joinSeats, c.joinMin);
        return c.mode === "join"
          ? { sectionId: a.sectionId, seats: [j.cap!], join: true, joinMin: j.min! }
          : { sectionId: a.sectionId, seats: parseSeats(c.seats).seats };
      }),
    });
  };
  const blocked = save.isPending || !dirty;

  return (
    <section aria-labelledby={`${uid}-h`} className="border-t border-gold/20 pt-5 space-y-3">
      <div className="max-w-prose">
        <h3 id={`${uid}-h`} className="font-cormorant text-lg font-semibold text-ink">Hold whole areas</h3>
        <p className="font-dm text-[12px] text-ink/70">
          For an area held whole, a confirmed event goes into Now Book It as one booking for its guests on a table join of every table there, so nobody can book the area online. You set the join up once in Now Book It. Now Book It decides how long a booking lasts: if the event runs longer, VenueFlow adds another booking straight after.
        </p>
      </div>
      <div className="space-y-3">
        {areas.map(a => {
          const c = current[a.sectionId] ?? { on: false, mode: "join" as Mode, seats: "", joinSeats: "", joinMin: "" };
          const err = errorFor(a.sectionId);
          const minutes = data.areaHolds?.[a.sectionId]?.minutes ?? null;
          const parsed = c.on && c.mode === "tables" && !err ? parseSeats(c.seats).seats : [];
          const j = c.on && c.mode === "join" ? parseJoin(c.joinSeats, c.joinMin) : null;
          const rounds = minutes ? ` Now Book It makes a booking here ${minutes} minutes long, so a longer function gets more rounds.` : "";
          const id = fieldId(a.sectionId);
          return (
            <fieldset key={a.sectionId} className="border border-gold/30 rounded bg-white/60 p-3 min-w-0">
              <legend className="font-dm text-sm font-semibold text-ink px-1">{a.name}</legend>
              <label className="inline-flex items-center gap-2 min-h-[44px] font-dm text-sm text-ink cursor-pointer">
                <input type="checkbox" checked={c.on} onChange={e => set(a.sectionId, { on: e.target.checked })} className="w-5 h-5 accent-[#2f5488]" />
                Hold the whole area
              </label>
              {c.on && (
                <div className="mt-1 min-w-0 space-y-2">
                  {c.mode === "join" ? (
                    <div className="min-w-0 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="min-w-0">
                          <label htmlFor={`${uid}-join-${a.sectionId}`} className={LABEL}>Capacity (the most it seats)</label>
                          <input id={`${uid}-join-${a.sectionId}`} value={c.joinSeats} onChange={e => set(a.sectionId, { joinSeats: e.target.value })}
                            placeholder="e.g. 26" inputMode="numeric" autoComplete="off"
                            aria-invalid={j?.field === "cap" || undefined} aria-describedby={`${uid}-jhelp-${a.sectionId}${j?.field === "cap" ? ` ${uid}-jerr-${a.sectionId}` : ""}`}
                            className={FIELD} />
                        </div>
                        <div className="min-w-0">
                          <label htmlFor={`${uid}-jmin-${a.sectionId}`} className={LABEL}>Min capacity (the smallest party)</label>
                          <input id={`${uid}-jmin-${a.sectionId}`} value={c.joinMin} onChange={e => set(a.sectionId, { joinMin: e.target.value })}
                            placeholder="e.g. 9" inputMode="numeric" autoComplete="off"
                            aria-invalid={j?.field === "min" || undefined} aria-describedby={`${uid}-jhelp-${a.sectionId}${j?.field === "min" ? ` ${uid}-jerr-${a.sectionId}` : ""}`}
                            className={FIELD} />
                        </div>
                      </div>
                      {err && <p id={`${uid}-jerr-${a.sectionId}`} className="font-dm text-[12px] text-red-700">{err}</p>}
                      <p id={`${uid}-jhelp-${a.sectionId}`} className="font-dm text-[12px] text-ink/70">
                        Set the join up once in Now Book It: Settings &rarr; Tables &rarr; Layouts &rarr; {a.name}&rsquo;s layout &rarr; Table Joins &rarr; Add table join. Tick every table, then Priority 1, the same Capacity and Min capacity as here, and Available: Diary only. Make the Min capacity one more than the biggest single table in {a.name}: Now Book It only uses a join when no single table fits. Each function then goes in as one booking for its guests (never fewer than {j?.min ?? "the Min capacity"}), with every table of {a.name} joined to it.{rounds}
                      </p>
                    </div>
                  ) : (
                    <div className="min-w-0 rounded border border-gold/40 bg-cream/60 p-3 space-y-2">
                      <p id={`${id}-old`} className="font-dm text-[13px] text-ink">
                        Held the older way: one booking for each table
                        {parsed.length ? ` (${parsed.length} table${parsed.length === 1 ? "" : "s"}, ${parsed.reduce((n, x) => n + x, 0)} seats)` : ""}.
                        It still works. Switch to a table join to have one booking for the event&rsquo;s guests instead.{rounds}
                      </p>
                      <button type="button" id={id} aria-describedby={`${id}-old`}
                        onClick={() => { const j0 = joinFromTables(parseSeats(c.seats).seats); set(a.sectionId, { mode: "join", joinSeats: j0.cap, joinMin: j0.min }); requestAnimationFrame(() => document.getElementById(`${uid}-join-${a.sectionId}`)?.focus()); }}
                        className={`${BTN} border border-forest text-forest hover:bg-forest/10`}>
                        Switch to a table join
                      </button>
                    </div>
                  )}
                </div>
              )}
            </fieldset>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onSave} aria-disabled={blocked || undefined}
          className={`${BTN} bg-forest text-cream ${blocked ? "" : "hover:bg-forest/90"}`}>
          {save.isPending ? "Saving…" : "Save whole areas"}
        </button>
        {dirty && (
          <button type="button" onClick={() => setDraft(null)} className={`${BTN} border border-gold/50 text-ink hover:bg-gold/10`}>Undo changes</button>
        )}
        <span className="font-dm text-[12px] text-ink/70" aria-live="polite">{dirty ? "You have changes that aren't saved yet." : ""}</span>
      </div>
    </section>
  );
}
