import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { trpc } from "@/lib/trpc";

/**
 * Settings → Integrations → Now Book It (new connection) → Areas.
 * One row per active VenueFlow space: which Now Book It area its events go
 * into, which service, whether the area must be kept clear, and set-up and
 * pack-down time. Spaces are listed from Settings → Spaces, never typed.
 */

const HAND = "__hand__";
const LABEL = "font-dm text-[12px] font-semibold text-ink/80 block mb-1";
const FIELD = "w-full min-w-0 min-h-[44px] font-dm text-sm border border-gold/40 rounded px-3 py-2 bg-white text-ink focus:outline-none focus:border-forest disabled:bg-stone-100 disabled:text-ink/50";
const BTN = "inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 font-bebas tracking-widest text-xs rounded disabled:opacity-50";

type Row = {
  spaceId: number;
  spaceName: string;
  /** "" = not sent; HAND = typed by hand (in handId). */
  choice: string;
  handId: string;
  serviceId: string;
  keepClear: boolean;
  setup: string;
  packdown: string;
};

const fmtWhen = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : null;
const fmtDay = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-NZ", { day: "numeric", month: "short" }) : null;

export default function NbiAreaMappings({ keySaved }: { keySaved: boolean }) {
  const utils = trpc.useUtils();
  const uid = useId();
  const { data, isLoading, isError } = trpc.nbi.listAreas.useQuery();
  const [rows, setRows] = useState<Row[]>([]);
  const [baseline, setBaseline] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);

  const sectionIds = useMemo(() => new Set((data?.sections ?? []).map(s => s.sectionId)), [data?.sections]);

  // Load the saved choices; keep the owner's unsaved edits if data refreshes.
  const fromData = useMemo<Row[]>(() => {
    if (!data) return [];
    return data.spaces.map(s => {
      const m = data.mappings.find(x => x.spaceId === s.id);
      const known = m ? sectionIds.has(m.sectionId) : false;
      return {
        spaceId: s.id,
        spaceName: s.name,
        choice: !m ? "" : known ? m.sectionId : HAND,
        handId: m && !known ? m.sectionId : "",
        serviceId: m?.serviceId ?? "",
        keepClear: m?.keepClear ?? false,
        setup: String(m?.setupMinutes ?? 0),
        packdown: String(m?.packdownMinutes ?? 0),
      };
    });
  }, [data, sectionIds]);
  const serial = (r: Row[]) => JSON.stringify(r);
  const dirty = rows.length > 0 && serial(rows) !== baseline;
  useEffect(() => {
    if (!dirty) {
      setRows(fromData);
      setBaseline(serial(fromData));
    }
    // Only when the server's view changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromData]);

  const refresh = trpc.nbi.refreshAreas.useMutation({
    onSuccess: (r) => {
      setResult({ ok: r.ok, text: r.message });
      utils.nbi.listAreas.invalidate();
      utils.nbi.getConnection.invalidate();
    },
    onError: (e) => setResult({ ok: false, text: e.message || "Couldn't get the areas from Now Book It. Try again." }),
  });
  const save = trpc.nbi.saveMappings.useMutation({
    onSuccess: (r) => {
      toast.success(r.saved === 1 ? "Saved: 1 space goes to Now Book It" : `Saved: ${r.saved} spaces go to Now Book It`);
      setBaseline(serial(rows));
      utils.nbi.listAreas.invalidate();
    },
    onError: (e) => toast.error(e.message || "Couldn't save the areas. Try again."),
  });
  useEffect(() => { if (result) resultRef.current?.focus(); }, [result]);

  const update = (spaceId: number, patch: Partial<Row>) =>
    setRows(rs => rs.map(r => (r.spaceId === spaceId ? { ...r, ...patch } : r)));

  const chooseArea = (r: Row, choice: string) => {
    const patch: Partial<Row> = { choice };
    // First time this space gets an area: start from the venue's buffer time.
    if (!r.choice && choice && r.setup === "0" && r.packdown === "0" && data?.defaultBufferMinutes) {
      patch.setup = String(data.defaultBufferMinutes);
      patch.packdown = String(data.defaultBufferMinutes);
    }
    if (!choice) patch.serviceId = "";
    update(r.spaceId, patch);
  };

  const minutesError = (v: string) => {
    if (v.trim() === "") return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 480 ? null : "Use whole minutes from 0 to 480.";
  };
  const handError = (r: Row) =>
    r.choice === HAND && !/^[\x21-\x7e]{1,150}$/.test(r.handId.trim()) ? "Enter the area ID exactly as Now Book It shows it, with no spaces." : null;

  const onSave = () => {
    const bad = rows.find(r => handError(r) || minutesError(r.setup) || minutesError(r.packdown));
    if (bad) {
      const el = document.getElementById(`${uid}-${handError(bad) ? "hand" : minutesError(bad.setup) ? "setup" : "packdown"}-${bad.spaceId}`);
      el?.focus();
      toast.error(`Check the details for ${bad.spaceName}.`);
      return;
    }
    save.mutate({
      rows: rows.map(r => {
        const sectionId = r.choice === HAND ? r.handId.trim() : r.choice;
        return {
          spaceId: r.spaceId,
          sectionId: sectionId || null,
          serviceId: sectionId && r.serviceId ? r.serviceId : null,
          keepClear: !!sectionId && r.keepClear,
          setupMinutes: sectionId ? Number(r.setup || 0) : 0,
          packdownMinutes: sectionId ? Number(r.packdown || 0) : 0,
          includeDiaryOnlyTables: true,
        };
      }),
    });
  };

  const sections = data?.sections ?? [];
  const services = data?.services ?? [];
  const fetchedAt = data?.catalogFetchedAt ? new Date(data.catalogFetchedAt).getTime() : null;
  const staleNote = (lastSeenAt: string) =>
    fetchedAt && new Date(lastSeenAt).getTime() < fetchedAt - 60_000 ? ` (not seen since ${fmtDay(lastSeenAt)})` : "";

  return (
    <section aria-labelledby={`${uid}-h`} className="border-t border-gold/20 pt-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={`${uid}-h`} className="font-cormorant text-lg font-semibold text-ink">Areas for each space</h3>
          <p className="font-dm text-[13px] text-ink/70 max-w-prose">
            Choose the Now Book It area each VenueFlow space goes into. Now Book It calls areas &ldquo;sections&rdquo;.
          </p>
        </div>
        <button type="button" onClick={() => { setResult(null); refresh.mutate(); }} disabled={!keySaved || refresh.isPending}
          className={`${BTN} border border-[#2f5488] text-[#2f5488] hover:bg-[#2f5488]/10`}>
          <RefreshCw className={`w-3.5 h-3.5 ${refresh.isPending ? "animate-spin" : ""}`} aria-hidden="true" />
          {refresh.isPending ? "Getting areas…" : "Get areas from Now Book It"}
        </button>
      </div>

      <p className="font-dm text-[12px] text-ink/70">
        {!keySaved ? "Save your venue ID and API key above first."
          : data?.catalogFetchedAt
            ? <>Found {sections.length} area{sections.length === 1 ? "" : "s"} on {fmtWhen(data.catalogFetchedAt)}, looking at the next 4 weeks. An area that's fully booked or closed for all of that time won't show &mdash; choose &ldquo;Enter an area ID&rdquo; for it.</>
            : "Press “Get areas from Now Book It” to fill in the lists. VenueFlow only reads; nothing is booked."}
      </p>
      {result && (
        <p ref={resultRef} tabIndex={-1} role="status"
          className={`font-dm text-[13px] px-3 py-2 border rounded focus:outline-none ${result.ok ? "bg-green-50 border-green-200 text-green-900" : "bg-amber-50 border-amber-300 text-amber-900"}`}>
          {result.text}
        </p>
      )}

      <p className="font-dm text-[12px] text-ink/70 max-w-prose">
        <strong className="text-ink/90">Keep clear</strong> means the area should have no other bookings during the event.
        Once sending starts, VenueFlow will check Now Book It and tell you if guests can still book that area online.
        <strong className="text-ink/90"> Set-up</strong> and <strong className="text-ink/90">pack-down</strong> are minutes before and after the event.
      </p>

      {isLoading && <p className="font-dm text-sm text-ink/60">Loading your spaces…</p>}
      {isError && <p className="font-dm text-sm text-red-700">Couldn't load your spaces. Reload the page to try again.</p>}
      {data && data.spaces.length === 0 && (
        <p className="font-dm text-sm text-ink/70">You have no active spaces yet. Add them in Settings &rarr; Spaces first.</p>
      )}

      <div className="space-y-3">
        {rows.map(r => {
          const sectionId = r.choice === HAND ? r.handId.trim() : r.choice;
          const offered = sections.find(s => s.sectionId === sectionId)?.serviceIds ?? [];
          const serviceChoices = offered.length ? services.filter(s => offered.includes(s.serviceId)) : services;
          const unknownService = r.serviceId && !serviceChoices.some(s => s.serviceId === r.serviceId);
          const hErr = handError(r);
          const sErr = minutesError(r.setup);
          const pErr = minutesError(r.packdown);
          const id = (k: string) => `${uid}-${k}-${r.spaceId}`;
          return (
            <fieldset key={r.spaceId} className="border border-gold/30 rounded bg-white/60 p-3 min-w-0">
              <legend className="font-dm text-sm font-semibold text-ink px-1">{r.spaceName}</legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)_auto_minmax(0,1.2fr)] gap-3 items-start">
                <div className="min-w-0">
                  <label htmlFor={id("area")} className={LABEL}>Now Book It area</label>
                  <select id={id("area")} value={r.choice} onChange={e => chooseArea(r, e.target.value)} className={FIELD}>
                    <option value="">Not sent to Now Book It</option>
                    {sections.map(s => (
                      <option key={s.sectionId} value={s.sectionId}>{s.sectionName}{staleNote(s.lastSeenAt)}</option>
                    ))}
                    <option value={HAND}>Enter an area ID…</option>
                  </select>
                  {r.choice === HAND && (
                    <div className="mt-2">
                      <label htmlFor={id("hand")} className={LABEL}>Area ID</label>
                      <input id={id("hand")} value={r.handId} onChange={e => update(r.spaceId, { handId: e.target.value })}
                        placeholder="e.g. section_terrace" autoComplete="off" spellCheck={false}
                        aria-invalid={!!hErr} aria-describedby={hErr ? id("hand-err") : undefined}
                        className={`${FIELD} font-mono`} />
                      {hErr && <p id={id("hand-err")} className="font-dm text-[12px] text-red-700 mt-1">{hErr}</p>}
                    </div>
                  )}
                </div>
                <div className="min-w-0">
                  <label htmlFor={id("service")} className={LABEL}>Service</label>
                  <select id={id("service")} value={r.serviceId} disabled={!sectionId}
                    onChange={e => update(r.spaceId, { serviceId: e.target.value })} className={FIELD}>
                    <option value="">Any service</option>
                    {unknownService && <option value={r.serviceId}>{r.serviceId}</option>}
                    {serviceChoices.map(s => <option key={s.serviceId} value={s.serviceId}>{s.serviceName}{s.isEvent ? " (event)" : ""}</option>)}
                  </select>
                </div>
                <div className="min-w-0 sm:pt-6">
                  <label htmlFor={id("clear")} className="inline-flex items-center gap-2 min-h-[44px] font-dm text-sm text-ink cursor-pointer">
                    <input id={id("clear")} type="checkbox" checked={r.keepClear} disabled={!sectionId}
                      onChange={e => update(r.spaceId, { keepClear: e.target.checked })} className="w-5 h-5 accent-[#2f5488]" />
                    Keep clear
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-3 items-end min-w-0 sm:col-span-2 lg:col-span-1">
                <div className="min-w-0">
                  <label htmlFor={id("setup")} className={LABEL}>Set-up (minutes)</label>
                  <input id={id("setup")} type="number" inputMode="numeric" min={0} max={480} step={5} value={r.setup} disabled={!sectionId}
                    onChange={e => update(r.spaceId, { setup: e.target.value })}
                    aria-invalid={!!sErr} aria-describedby={sErr ? id("setup-err") : undefined} className={FIELD} />
                  {sErr && <p id={id("setup-err")} className="font-dm text-[12px] text-red-700 mt-1">{sErr}</p>}
                </div>
                <div className="min-w-0">
                  <label htmlFor={id("packdown")} className={LABEL}>Pack-down (minutes)</label>
                  <input id={id("packdown")} type="number" inputMode="numeric" min={0} max={480} step={5} value={r.packdown} disabled={!sectionId}
                    onChange={e => update(r.spaceId, { packdown: e.target.value })}
                    aria-invalid={!!pErr} aria-describedby={pErr ? id("packdown-err") : undefined} className={FIELD} />
                  {pErr && <p id={id("packdown-err")} className="font-dm text-[12px] text-red-700 mt-1">{pErr}</p>}
                </div>
                </div>
              </div>
            </fieldset>
          );
        })}
      </div>

      {data && data.inactiveMappedSpaces > 0 && (
        <p className="font-dm text-[12px] text-ink/60">
          {data.inactiveMappedSpaces === 1 ? "1 space that's no longer active keeps its area." : `${data.inactiveMappedSpaces} spaces that are no longer active keep their areas.`}
        </p>
      )}

      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={onSave} disabled={save.isPending || !dirty}
            className={`${BTN} bg-forest text-cream hover:bg-forest/90`}>
            {save.isPending ? "Saving…" : "Save areas"}
          </button>
          <span className="font-dm text-[12px] text-ink/70" aria-live="polite">{dirty ? "You have changes that aren't saved yet." : ""}</span>
        </div>
      )}
    </section>
  );
}
