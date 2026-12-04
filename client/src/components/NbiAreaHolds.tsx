import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";

/**
 * Settings → Integrations → Now Book It (organisation key) → Hold whole areas.
 * Now Book It seats a booking on one table, so a function that takes over an
 * area is booked one table at a time: for each area set here, an event takes
 * one booking per table, biggest first, and the whole area is the function's.
 * The owner types the seats at each table once.
 */

const LABEL = "font-dm text-[12px] font-semibold text-ink/80 block mb-1";
const FIELD = "w-full min-w-0 min-h-[44px] font-dm text-sm border border-gold/40 rounded px-3 py-2 bg-white text-ink focus:outline-none focus:border-forest disabled:bg-stone-100 disabled:text-ink/50";
const BTN = "inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 font-bebas tracking-widest text-xs rounded aria-disabled:opacity-50 aria-disabled:cursor-not-allowed";
const MAX_TABLES = 60;

type Draft = Record<string, { on: boolean; seats: string }>;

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
      out[a.sectionId] = { on: !!h, seats: h ? h.seats.join(", ") : "" };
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
  const errorFor = (sectionId: string) => (current[sectionId]?.on ? parseSeats(current[sectionId].seats).error : null);

  const onSave = () => {
    if (save.isPending || !dirty) return;
    const bad = areas.find(a => errorFor(a.sectionId));
    if (bad) {
      document.getElementById(`${uid}-seats-${bad.sectionId}`)?.focus();
      toast.error(`Check the tables for ${bad.name}.`);
      return;
    }
    save.mutate({
      expectedConnectionKey: data.connectionKey ?? null,
      holds: areas.filter(a => current[a.sectionId]?.on).map(a => ({ sectionId: a.sectionId, seats: parseSeats(current[a.sectionId].seats).seats })),
    });
  };
  const blocked = save.isPending || !dirty;

  return (
    <section aria-labelledby={`${uid}-h`} className="border-t border-gold/20 pt-5 space-y-3">
      <div className="max-w-prose">
        <h3 id={`${uid}-h`} className="font-cormorant text-lg font-semibold text-ink">Hold whole areas</h3>
        <p className="font-dm text-[12px] text-ink/70">
          Now Book It seats a booking at one table, so a big function can&rsquo;t go in as one booking. For an area held whole, a confirmed event takes one booking for every table, biggest first, so the whole area is the function&rsquo;s and nobody can book it online. If the event runs longer than Now Book It&rsquo;s usual booking there, VenueFlow adds more rounds of bookings to cover it.
        </p>
      </div>
      <div className="space-y-3">
        {areas.map(a => {
          const c = current[a.sectionId] ?? { on: false, seats: "" };
          const err = errorFor(a.sectionId);
          const minutes = data.areaHolds?.[a.sectionId]?.minutes ?? null;
          const parsed = c.on && !err ? parseSeats(c.seats).seats : [];
          return (
            <fieldset key={a.sectionId} className="border border-gold/30 rounded bg-white/60 p-3 min-w-0">
              <legend className="font-dm text-sm font-semibold text-ink px-1">{a.name}</legend>
              <label className="inline-flex items-center gap-2 min-h-[44px] font-dm text-sm text-ink cursor-pointer">
                <input type="checkbox" checked={c.on} onChange={e => set(a.sectionId, { on: e.target.checked })} className="w-5 h-5 accent-[#2f5488]" />
                Hold every table
              </label>
              {c.on && (
                <div className="mt-1 min-w-0">
                  <label htmlFor={`${uid}-seats-${a.sectionId}`} className={LABEL}>Seats at each table</label>
                  <input id={`${uid}-seats-${a.sectionId}`} value={c.seats} onChange={e => set(a.sectionId, { seats: e.target.value })}
                    placeholder="e.g. 2, 2, 4, 4, 6, 8" inputMode="numeric" autoComplete="off"
                    aria-invalid={!!err} aria-describedby={`${uid}-seats-help-${a.sectionId}${err ? ` ${uid}-seats-err-${a.sectionId}` : ""}`}
                    className={FIELD} />
                  <p id={`${uid}-seats-help-${a.sectionId}`} className="font-dm text-[12px] text-ink/70 mt-1">
                    One number per table, as Now Book It has them.
                    {parsed.length ? ` ${parsed.length} table${parsed.length === 1 ? "" : "s"}, ${parsed.reduce((n, x) => n + x, 0)} seats.` : ""}
                    {minutes ? ` Now Book It makes a booking here ${minutes} minutes long, so a longer function gets more rounds.` : ""}
                  </p>
                  {err && <p id={`${uid}-seats-err-${a.sectionId}`} className="font-dm text-[12px] text-red-700 mt-1">{err}</p>}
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
