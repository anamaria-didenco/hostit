import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { trpc } from "@/lib/trpc";

/**
 * Settings → Integrations → Now Book It, POS key (the Function Tracker way):
 * which Now Book It areas each VenueFlow space takes, and on which tables.
 * "Every free table" holds the whole area for the event; or pick tables.
 * A space can take more than one area (Restaurant → Restaurant + La Saletta).
 */

const BTN = "inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 font-bebas tracking-widest text-xs rounded disabled:opacity-50";
const HELP = "font-dm text-[12px] text-ink/70";

type AreaChoice = { on: boolean; all: boolean; tableIds: string[] };
type Draft = Record<number, Record<string, AreaChoice>>;

export default function NbiPosAreas({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const uid = useId();
  const utils = trpc.useUtils();
  const { data, isLoading, isError } = trpc.nbi.listAreas.useQuery();
  const [draft, setDraft] = useState<Draft | null>(null);

  const saved: Draft = useMemo(() => {
    const out: Draft = {};
    for (const s of data?.spaces ?? []) {
      out[s.id] = {};
      for (const m of (data?.mappings ?? []).filter(x => x.spaceId === s.id && !x.stale)) {
        out[s.id][m.sectionId] = { on: true, all: m.tableIds.length === 0, tableIds: m.tableIds };
      }
    }
    return out;
  }, [data]);
  const current = draft ?? saved;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);

  const save = trpc.nbi.savePosMappings.useMutation({
    onSuccess: (r) => {
      setDraft(null);
      utils.nbi.listAreas.invalidate();
      utils.nbi.existingEvents.invalidate();
      toast.success(r.saved ? "Areas saved." : "Saved. No space goes to Now Book It now.");
    },
    onError: (e) => toast.error(e.message || "Couldn't save the areas. Try again."),
  });
  const refresh = trpc.nbi.refreshAreas.useMutation({
    onSuccess: (r) => { utils.nbi.listAreas.invalidate(); (r.ok ? toast.success : toast.error)(r.message); },
    onError: (e) => toast.error(e.message || "Couldn't ask Now Book It. Try again."),
  });

  if (isLoading) return <p className="font-dm text-sm text-ink/60 border-t border-gold/20 pt-5">Loading areas…</p>;
  if (isError || !data) return <p className="font-dm text-sm text-red-700 border-t border-gold/20 pt-5">Couldn't load the areas. Reload the page to try again.</p>;

  const sections = data.sections;
  const update = (spaceId: number, sectionId: string, patch: Partial<AreaChoice>) => {
    setDraft(prev => {
      const base = structuredClone(prev ?? saved);
      const sp = base[spaceId] ?? (base[spaceId] = {});
      const cur = sp[sectionId] ?? { on: false, all: true, tableIds: [] };
      sp[sectionId] = { ...cur, ...patch };
      return base;
    });
  };
  const toggleTable = (spaceId: number, sectionId: string, tableId: string, on: boolean) => {
    const cur = current[spaceId]?.[sectionId] ?? { on: true, all: false, tableIds: [] };
    const ids = new Set(cur.tableIds);
    if (on) ids.add(tableId); else ids.delete(tableId);
    update(spaceId, sectionId, { tableIds: [...ids] });
  };
  const onSave = () => {
    const rows = data.spaces.map(s => ({
      spaceId: s.id,
      areas: Object.entries(current[s.id] ?? {}).filter(([, c]) => c.on).map(([sectionId, c]) => ({ sectionId, tableIds: c.all ? [] : c.tableIds })),
    }));
    const noTables = rows.flatMap(r => r.areas.map(a => ({ r, a }))).find(({ r, a }) => !(current[r.spaceId]?.[a.sectionId]?.all) && a.tableIds.length === 0);
    if (noTables) {
      const space = data.spaces.find(s => s.id === noTables.r.spaceId)?.name;
      const area = sections.find(x => x.sectionId === noTables.a.sectionId)?.sectionName;
      toast.error(`Pick at least one table of ${area ?? "the area"} for ${space ?? "the space"}, or choose "Every free table".`);
      return;
    }
    save.mutate({ expectedConnectionKey: data.connectionKey, rows });
  };

  return (
    <section aria-labelledby={`${uid}-title`} className="border-t border-gold/20 pt-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 max-w-prose">
          <h3 id={`${uid}-title`} className="font-cormorant text-lg font-semibold text-ink">Areas and tables</h3>
          <p className={HELP}>
            For each space, tick the Now Book It areas its events take. &ldquo;Every free table&rdquo; puts the booking on all the area&rsquo;s tables that are free, so the whole area is held for the event. Or choose the tables.
          </p>
        </div>
        <button type="button" onClick={() => refresh.mutate()} disabled={refresh.isPending}
          className={`${BTN} border border-[#2f5488] text-[#2f5488] hover:bg-[#2f5488]/10`}>
          <RefreshCw className={`w-3.5 h-3.5 ${refresh.isPending ? "animate-spin" : ""}`} aria-hidden="true" />
          {refresh.isPending ? "Checking…" : "Refresh areas"}
        </button>
      </div>

      {sections.length === 0 ? (
        <p className="font-dm text-[13px] text-ink/70">No areas yet. Test the connection (or press &ldquo;Refresh areas&rdquo;) to load your areas and tables from Now Book It.</p>
      ) : data.spaces.length === 0 ? (
        <p className="font-dm text-[13px] text-ink/70">Add your spaces in Settings → Venue → Spaces first.</p>
      ) : (
        <div className="space-y-3">
          {data.spaces.map(s => (
            <fieldset key={s.id} className="border border-gold/30 rounded bg-white/70 p-3 min-w-0">
              <legend className="font-dm text-sm font-semibold text-ink px-1">{s.name}</legend>
              <div className="space-y-2">
                {sections.map(sec => {
                  const c = current[s.id]?.[sec.sectionId];
                  const on = !!c?.on;
                  const id = `${uid}-${s.id}-${sec.sectionId}`;
                  const tables = sec.tables ?? [];
                  return (
                    <div key={sec.sectionId} className="min-w-0">
                      <label htmlFor={id} className="flex items-center gap-3 min-h-[44px] cursor-pointer">
                        <input id={id} type="checkbox" checked={on} onChange={e => update(s.id, sec.sectionId, { on: e.target.checked })}
                          className="w-5 h-5 accent-[#2f5488] flex-shrink-0" />
                        <span className="font-dm text-sm text-ink">{sec.sectionName}</span>
                      </label>
                      {on && (
                        <div className="pl-8 space-y-1">
                          <div role="radiogroup" aria-label={`Tables in ${sec.sectionName} for ${s.name}`} className="flex flex-wrap gap-x-4">
                            <label className="flex items-center gap-2 min-h-[44px] cursor-pointer font-dm text-[13px] text-ink">
                              <input type="radio" name={`${id}-how`} checked={c!.all} onChange={() => update(s.id, sec.sectionId, { all: true })} className="w-4 h-4 accent-[#2f5488]" />
                              Every free table
                            </label>
                            <label className="flex items-center gap-2 min-h-[44px] cursor-pointer font-dm text-[13px] text-ink">
                              <input type="radio" name={`${id}-how`} checked={!c!.all} onChange={() => update(s.id, sec.sectionId, { all: false })} className="w-4 h-4 accent-[#2f5488]" />
                              Only these tables
                            </label>
                          </div>
                          {!c!.all && (
                            tables.length === 0 ? (
                              <p className={HELP}>Now Book It hasn&rsquo;t shown any tables for this area yet. Press &ldquo;Refresh areas&rdquo;.</p>
                            ) : (
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3">
                                {tables.map(t => (
                                  <label key={t.id} className="flex items-center gap-2 min-h-[44px] cursor-pointer font-dm text-[13px] text-ink">
                                    <input type="checkbox" checked={c!.tableIds.includes(t.id)} onChange={e => toggleTable(s.id, sec.sectionId, t.id, e.target.checked)}
                                      className="w-4 h-4 accent-[#2f5488]" />
                                    <span>{t.name}{t.capacity ? <span className="text-ink/60"> · {t.capacity}</span> : null}</span>
                                  </label>
                                ))}
                              </div>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </fieldset>
          ))}
        </div>
      )}

      {sections.length > 0 && data.spaces.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onSave} disabled={!dirty || save.isPending}
            className={`${BTN} bg-forest text-cream hover:bg-forest/90`}>{save.isPending ? "Saving…" : "Save areas"}</button>
          {dirty && (
            <button type="button" onClick={() => setDraft(null)} className={`${BTN} border border-gold/50 text-ink hover:bg-gold/10`}>Undo changes</button>
          )}
          {dirty && <span className="font-dm text-[12px] text-amber-900" role="status">Not saved yet</span>}
        </div>
      )}
    </section>
  );
}
