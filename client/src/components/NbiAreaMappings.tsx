import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { areasLoadAction, canRestoreDraft, describeVenue, saveAnswer } from "@/lib/nbiAreaDraft";
import { areaLabel, setupSummary, weeksCovered } from "@/lib/nbiSetup";

/**
 * Settings → Integrations → Now Book It → Areas.
 * One row per active VenueFlow space: which Now Book It area its events go
 * into, which service, whether the area must be kept clear, and how much
 * extra time before and after the event the keep-clear check covers. Spaces
 * are listed from Settings → Spaces, never typed.
 *
 * Now Book It can't block out an area or make a booking longer than its
 * service allows, so "Keep clear" and the extra time only steer VenueFlow's
 * own check. Holding a whole area (one booking on its table join) is set
 * below, in NbiAreaHolds. A space can also take more areas ("Its events also
 * take"). "Your Now Book It set-up" lists what the last scan found: each
 * area with the services that offer it, and on which days.
 */

const HAND = "__hand__";
const LABEL = "font-dm text-[12px] font-semibold text-ink/80 block mb-1";
const FIELD = "w-full min-w-0 min-h-[44px] font-dm text-sm border border-gold/40 rounded px-3 py-2 bg-white text-ink focus:outline-none focus:border-forest disabled:bg-stone-100 disabled:text-ink/50";
const BTN = "inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 font-bebas tracking-widest text-xs rounded disabled:opacity-50 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed";

type Row = {
  spaceId: number;
  spaceName: string;
  /** "" = not sent; HAND = typed by hand (in handId); otherwise an area id. */
  choice: string;
  handId: string;
  serviceId: string;
  keepClear: boolean;
  setup: string;
  packdown: string;
  /** More areas its events also take (Restaurant also takes La Saletta). */
  also: string[];
  /** Chosen for a different Now Book It venue or system. Not sent, and left
   *  as it is on save, until the owner changes it or keeps it. */
  stale: boolean;
};

/** Unsaved changes kept when the owner moves to another part of Settings and
 *  back (this card unmounts). Restored only if nothing changed meanwhile,
 *  including the Now Book It venue and system (key) they were made for.
 *  Changes made before any venue was saved come back for the first one. */
let keptDraft: { baseline: string; rows: Row[]; key: string | null } | null = null;

const fmtWhen = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : null;
const fmtDay = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-NZ", { day: "numeric", month: "short" }) : null;

export default function NbiAreaMappings({ keySaved, onDirtyChange }: { keySaved: boolean; onDirtyChange?: (dirty: boolean) => void }) {
  const utils = trpc.useUtils();
  const uid = useId();
  const { data, isLoading, isError } = trpc.nbi.listAreas.useQuery();
  const [rows, setRows] = useState<Row[]>([]);
  const [baseline, setBaseline] = useState("");
  const [restored, setRestored] = useState(false);
  // Unsaved edits made for the venue connected before were dropped.
  const [cleared, setCleared] = useState(false);
  // The venue and system the rows were loaded for (listAreas' connectionKey),
  // sent with Save. Set only when the rows are (re)loaded, or when edits made
  // before any venue was saved are kept for the first one, so it always goes
  // with the rows on screen.
  const loadedKey = useRef<string | null | undefined>(undefined);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);
  const scanning = useRef(false);

  const sectionIds = useMemo(() => new Set((data?.sections ?? []).map(s => s.sectionId)), [data?.sections]);
  const mappingFor = (spaceId: number) => data?.mappings.find(x => x.spaceId === spaceId);

  // Load the saved choices; keep the owner's unsaved edits if data refreshes.
  const fromData = useMemo<Row[]>(() => {
    if (!data) return [];
    return data.spaces.map(s => {
      // The first area chosen is the space's own; any others it also takes.
      const all = data.mappings.filter(x => x.spaceId === s.id);
      const m = all[0];
      // An area chosen from a list keeps its saved name even when the latest
      // look didn't find it; only an id typed by hand shows as typed.
      const listed = m ? sectionIds.has(m.sectionId) || !!m.sectionName : false;
      return {
        spaceId: s.id,
        spaceName: s.name,
        choice: !m ? "" : listed ? m.sectionId : HAND,
        handId: m && !listed ? m.sectionId : "",
        serviceId: m?.serviceId ?? "",
        keepClear: m?.keepClear ?? false,
        setup: String(m?.keepClear ? m.setupMinutes : 0),
        packdown: String(m?.keepClear ? m.packdownMinutes : 0),
        also: all.slice(1).map(x => x.sectionId),
        stale: !!m?.stale,
      };
    });
  }, [data, sectionIds]);
  const serial = (r: Row[]) => JSON.stringify(r);
  const dirty = rows.length > 0 && serial(rows) !== baseline;
  // For the connection card above: its question before a change of venue
  // says these changes will be cleared.
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!data) return;
    // Unsaved edits stay through a reload for the same venue, but not
    // through a change of venue or system.
    const action = areasLoadAction({ dirty, loadedKey: loadedKey.current, incomingKey: data.connectionKey });
    if (action === "keep_edits") return;
    if (action === "adopt_edits") {
      // Typed before the first venue was saved: they stay, now for that venue,
      // so Save sends them with its key.
      setBaseline(serial(fromData));
      loadedKey.current = data.connectionKey;
      return;
    }
    const base = serial(fromData);
    const kept = keptDraft;
    keptDraft = null;
    if (action === "load" && kept && canRestoreDraft({ baseline: kept.baseline, key: kept.key, rows: serial(kept.rows) }, base, data.connectionKey)) {
      setRows(kept.rows);
      setRestored(true);
    } else {
      setRows(fromData);
      if (action === "clear_edits") setRestored(false);
    }
    setCleared(action === "clear_edits");
    setBaseline(base);
    loadedKey.current = data.connectionKey;
    // Only when the server's view changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromData]);

  // Leaving with unsaved changes: keep them for when the owner comes back to
  // this page, and ask before the tab is closed or reloaded.
  const latest = useRef({ rows, baseline, dirty });
  latest.current = { rows, baseline, dirty };
  useEffect(() => () => {
    const l = latest.current;
    keptDraft = l.dirty ? { baseline: l.baseline, rows: l.rows, key: loadedKey.current ?? null } : null;
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const refresh = trpc.nbi.refreshAreas.useMutation({
    onSuccess: (r) => {
      setResult({ ok: r.ok, text: r.message });
      utils.nbi.listAreas.invalidate();
      utils.nbi.getConnection.invalidate();
    },
    onError: (e) => setResult({ ok: false, text: e.message || "Couldn't get the areas from Now Book It. Try again." }),
  });
  const getAreas = () => {
    // A double-click mustn't start a second scan before the button disables.
    if (scanning.current) return;
    scanning.current = true;
    setResult(null);
    refresh.mutate(undefined, { onSettled: () => { scanning.current = false; } });
  };
  // The rows as they were when Save was pressed (edits made while saving
  // stay unsaved).
  const rowsSent = useRef<Row[] | null>(null);
  const save = trpc.nbi.saveMappings.useMutation({
    onSuccess: (r, input) => {
      const answer = saveAnswer({ sentKey: input.expectedConnectionKey, loadedKey: loadedKey.current, saved: r.saved });
      if (answer.current) {
        toast.success(answer.message);
        setBaseline(serial(rowsSent.current ?? rows));
        setRestored(false);
      } else {
        // A change of venue or system reloaded the rows while this save was
        // on its way, and set the baseline for them. What was saved shows
        // below as chosen for the venue before.
        toast.warning(answer.message);
      }
      setCleared(false);
      utils.nbi.listAreas.invalidate();
    },
    onError: (e) => {
      toast.error(e.message || "Couldn't save the areas. Try again.");
      // The venue or system changed (perhaps in another tab): reloading
      // clears these edits and shows the choices to check.
      if (e.data?.code === "CONFLICT") utils.nbi.listAreas.invalidate();
    },
  });
  useEffect(() => { if (result) resultRef.current?.focus(); }, [result]);
  // A new venue or system clears the lists: an earlier "Found 4 areas" no
  // longer applies.
  const fetchedKey = data ? String(data.catalogFetchedAt ?? "") : null;
  useEffect(() => { if (fetchedKey === "") setResult(null); }, [fetchedKey]);

  const update = (spaceId: number, patch: Partial<Row>) => {
    setCleared(false);
    setRows(rs => rs.map(r => (r.spaceId === spaceId ? { ...r, stale: false, ...patch } : r)));
  };

  const chooseArea = (r: Row, choice: string) => {
    const patch: Partial<Row> = { choice, also: r.also.filter(a => a !== choice) };
    if (!choice) Object.assign(patch, { serviceId: "", keepClear: false, setup: "0", packdown: "0", also: [] });
    update(r.spaceId, patch);
  };
  const setKeepClear = (r: Row, on: boolean) => {
    if (!on) return update(r.spaceId, { keepClear: false, setup: "0", packdown: "0" });
    // Start from the venue's buffer time the first time.
    const fill = r.setup === "0" && r.packdown === "0" && data?.defaultBufferMinutes ? String(data.defaultBufferMinutes) : null;
    update(r.spaceId, { keepClear: true, ...(fill ? { setup: fill, packdown: fill } : {}) });
  };

  const minutesError = (v: string) => {
    if (v.trim() === "") return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 480 ? null : "Use whole minutes from 0 to 480.";
  };
  const handError = (r: Row) =>
    r.choice === HAND && !/^[\x21-\x7e]{1,150}$/.test(r.handId.trim()) ? "Enter the area ID exactly as Now Book It shows it, with no spaces." : null;
  const rowErrors = (r: Row) => ({
    hand: handError(r),
    setup: r.keepClear ? minutesError(r.setup) : null,
    packdown: r.keepClear ? minutesError(r.packdown) : null,
  });

  const onSave = () => {
    if (save.isPending || !dirty) return;
    const bad = rows.find(r => { const e = rowErrors(r); return e.hand || e.setup || e.packdown; });
    if (bad) {
      const e = rowErrors(bad);
      document.getElementById(`${uid}-${e.hand ? "hand" : e.setup ? "setup" : "packdown"}-${bad.spaceId}`)?.focus();
      toast.error(`Check the details for ${bad.spaceName}.`);
      return;
    }
    rowsSent.current = rows;
    save.mutate({
      // The venue and system these rows were chosen for.
      expectedConnectionKey: loadedKey.current ?? null,
      // Choices made for another venue or system that the owner hasn't
      // checked are left as they are.
      rows: rows.filter(r => !r.stale).map(r => {
        const sectionId = r.choice === HAND ? r.handId.trim() : r.choice;
        const clear = !!sectionId && r.keepClear;
        return {
          spaceId: r.spaceId,
          sectionId: sectionId || null,
          serviceId: sectionId && r.serviceId ? r.serviceId : null,
          keepClear: clear,
          setupMinutes: clear ? Number(r.setup || 0) : 0,
          packdownMinutes: clear ? Number(r.packdown || 0) : 0,
          includeDiaryOnlyTables: true,
          alsoSectionIds: sectionId ? r.also.filter(a => a !== sectionId) : [],
        };
      }),
    });
  };

  const sections = data?.sections ?? [];
  const services = data?.services ?? [];
  const fetchedAt = data?.catalogFetchedAt ? new Date(data.catalogFetchedAt).getTime() : null;
  const staleNote = (lastSeenAt: string) =>
    fetchedAt && new Date(lastSeenAt).getTime() < fetchedAt - 60_000 ? ` (not seen since ${fmtDay(lastSeenAt)})` : "";
  const staleCount = rows.filter(r => r.stale).length;
  const weeks = weeksCovered(data?.scannedFrom, data?.scannedTo);
  const summary = setupSummary(sections, services);
  const saveBlocked = save.isPending || !dirty;
  const showCleared = cleared && !dirty;

  return (
    <section aria-labelledby={`${uid}-h`} className="border-t border-gold/20 pt-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={`${uid}-h`} className="font-cormorant text-lg font-semibold text-ink">Areas for each space</h3>
          <p className="font-dm text-[13px] text-ink/70 max-w-prose">
            Choose the Now Book It area each VenueFlow space goes into. Now Book It calls areas &ldquo;sections&rdquo;.
          </p>
        </div>
        <button type="button" onClick={getAreas} disabled={!keySaved || refresh.isPending}
          className={`${BTN} border border-primary text-primary hover:bg-primary/10 hover:text-primary-dark`}>
          <RefreshCw className={`w-3.5 h-3.5 ${refresh.isPending ? "animate-spin" : ""}`} aria-hidden="true" />
          {refresh.isPending ? "Getting areas…" : "Get areas from Now Book It"}
        </button>
      </div>

      <p className="font-dm text-[12px] text-ink/70">
        {!keySaved ? "Save your venue ID and API key above first."
          : refresh.isPending ? "Looking at the next 12 weeks and recent bookings in Now Book It. This can take up to a minute."
          : data?.catalogFetchedAt
            ? <>Lists last updated {fmtWhen(data.catalogFetchedAt)}{weeks ? `, from the next ${weeks} weeks${data.bookingsRead ? " and recent bookings" : ""}` : ""}. An area with no free table and no bookings in that time won't show &mdash; choose &ldquo;Enter an area ID&rdquo; for it.</>
            : "Press “Get areas from Now Book It” to fill in the lists. VenueFlow only reads; nothing is booked."}
      </p>
      {result && (
        <p ref={resultRef} tabIndex={-1} role="status"
          className={`font-dm text-[13px] px-3 py-2 border rounded focus:outline-none ${result.ok ? "bg-green-50 border-green-200 text-green-900" : "bg-amber-50 border-amber-300 text-amber-900"}`}>
          {result.text}
        </p>
      )}

      {data?.catalogFetchedAt && summary.length > 0 && (
        <details className="font-dm text-[13px] text-ink border border-gold/30 rounded bg-white/60 px-3 py-2">
          <summary className="cursor-pointer min-h-[32px] flex items-center font-semibold">
            Your Now Book It set-up ({summary.length} area{summary.length === 1 ? "" : "s"}, {services.length} service{services.length === 1 ? "" : "s"})
          </summary>
          <ul className="mt-2 space-y-1.5">
            {summary.map(a => (
              <li key={a.sectionId} className="min-w-0 break-words">
                <span className="font-semibold">{a.area}</span>
                {a.offers ? <>: {a.offers}</> : null}
                {staleNote(sections.find(x => x.sectionId === a.sectionId)?.lastSeenAt ?? "")}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[12px] text-ink/70">
            Days are when Now Book It had a free table there (or a booking). Now Book It has no list of its areas, so this is what VenueFlow could see.
          </p>
        </details>
      )}

      <div className="font-dm text-[12px] text-ink/70 max-w-prose space-y-1">
        <p>
          Now Book It can't block out an area, or make a booking longer than the usual length for its service, so each
          event goes in as one booking of that length.
        </p>
        <p>
          <strong className="text-ink/90">Keep clear</strong> means VenueFlow checks Now Book It for the whole event, plus
          the extra time you set, and tells you if guests can still book that area online. In Preview only, what it
          finds goes in the sync log; alerts start once you send for real.
        </p>
      </div>

      {staleCount > 0 && (
        <p className="font-dm text-[13px] text-amber-950 bg-amber-50 border border-amber-300 rounded px-3 py-2 flex gap-2">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {staleCount === 1 ? "1 space has an area" : `${staleCount} spaces have areas`} chosen for a different Now Book It venue
            or system. {staleCount === 1 ? "It isn't" : "They aren't"} sent until you check {staleCount === 1 ? "it" : "them"} below.
          </span>
        </p>
      )}
      {/* On the page from the start and filled later, so screen readers
          announce it (a status added with its words already in it may not be). */}
      <p role="status" className={showCleared ? "font-dm text-[13px] text-amber-950 bg-amber-50 border border-amber-300 rounded px-3 py-2" : "sr-only"}>
        {showCleared ? "Your unsaved area changes were for the venue or system connected before, so they were cleared." : null}
      </p>
      {restored && dirty && (
        <p role="status" className="font-dm text-[13px] text-blue-950 bg-blue-50 border border-blue-200 rounded px-3 py-2">
          Your unsaved changes to the areas are back. Press &ldquo;Save areas&rdquo; to keep them.
        </p>
      )}

      {isLoading && <p className="font-dm text-sm text-ink/60">Loading your spaces…</p>}
      {isError && <p className="font-dm text-sm text-red-700">Couldn't load your spaces. Reload the page to try again.</p>}
      {data && data.spaces.length === 0 && (
        <p className="font-dm text-sm text-ink/70">You have no active spaces yet. Add them in Settings &rarr; Spaces first.</p>
      )}

      <div className="space-y-3">
        {rows.map(r => {
          const sectionId = r.choice === HAND ? r.handId.trim() : r.choice;
          const m = mappingFor(r.spaceId);
          // The saved area when the latest look didn't list it.
          const savedArea = m && m.sectionName && !sectionIds.has(m.sectionId) ? m : null;
          const offered = sections.find(s => s.sectionId === sectionId)?.serviceIds ?? [];
          const serviceChoices = offered.length ? services.filter(s => offered.includes(s.serviceId)) : services;
          const unknownService = r.serviceId && !serviceChoices.some(s => s.serviceId === r.serviceId);
          const unknownServiceName = unknownService && m?.serviceId === r.serviceId && m.serviceName ? m.serviceName : r.serviceId;
          const err = rowErrors(r);
          const id = (k: string) => `${uid}-${k}-${r.spaceId}`;
          const minutesOff = !sectionId || !r.keepClear;
          return (
            <fieldset key={r.spaceId} className={`border rounded bg-white/60 p-3 min-w-0 ${r.stale ? "border-amber-400" : "border-gold/30"}`}>
              <legend className="font-dm text-sm font-semibold text-ink px-1">{r.spaceName}</legend>
              {r.stale && (
                <div id={id("stale")} className="mb-3 font-dm text-[12px] text-amber-950 bg-amber-50 border border-amber-300 rounded px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1 basis-60">
                    Chosen for {describeVenue(m?.chosenFor)}, not the venue connected now. Check it: choose the right area, or keep this one.
                  </span>
                  <button type="button" onClick={() => { update(r.spaceId, {}); requestAnimationFrame(() => document.getElementById(id("area"))?.focus()); }}
                    className={`${BTN} border border-amber-500 text-amber-950 hover:bg-amber-100`}>
                    Keep this area
                  </button>
                </div>
              )}
              {/* Two columns at most: the Settings column is narrow even on a
                  wide screen, and four would squeeze the extra-time labels. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                <div className="min-w-0">
                  <label htmlFor={id("area")} className={LABEL}>Now Book It area</label>
                  <select id={id("area")} value={r.choice} onChange={e => chooseArea(r, e.target.value)}
                    aria-describedby={r.stale ? id("stale") : undefined} className={FIELD}>
                    <option value="">Not sent to Now Book It</option>
                    {savedArea && <option value={savedArea.sectionId}>{savedArea.sectionName} (chosen earlier)</option>}
                    {sections.map(s => (
                      <option key={s.sectionId} value={s.sectionId}>{areaLabel(s)}{staleNote(s.lastSeenAt)}</option>
                    ))}
                    <option value={HAND}>Enter an area ID…</option>
                  </select>
                  {r.choice === HAND && (
                    <div className="mt-2">
                      <label htmlFor={id("hand")} className={LABEL}>Area ID</label>
                      <input id={id("hand")} value={r.handId} onChange={e => update(r.spaceId, { handId: e.target.value })}
                        placeholder="e.g. section_terrace" autoComplete="off" spellCheck={false}
                        aria-invalid={!!err.hand} aria-describedby={err.hand ? id("hand-err") : undefined}
                        className={`${FIELD} font-mono`} />
                      {err.hand && <p id={id("hand-err")} className="font-dm text-[12px] text-red-700 mt-1">{err.hand}</p>}
                    </div>
                  )}
                </div>
                <div className="min-w-0">
                  <label htmlFor={id("service")} className={LABEL}>Service</label>
                  <select id={id("service")} value={r.serviceId} disabled={!sectionId}
                    onChange={e => update(r.spaceId, { serviceId: e.target.value })} className={FIELD}>
                    <option value="">Any service</option>
                    {unknownService && <option value={r.serviceId}>{unknownServiceName}</option>}
                    {serviceChoices.map(s => <option key={s.serviceId} value={s.serviceId}>{s.serviceName}{s.isEvent ? " (event)" : ""}</option>)}
                  </select>
                </div>
                <div className="min-w-0 sm:pt-6">
                  <label htmlFor={id("clear")} className="inline-flex items-center gap-2 min-h-[44px] font-dm text-sm text-ink cursor-pointer">
                    <input id={id("clear")} type="checkbox" checked={r.keepClear} disabled={!sectionId}
                      onChange={e => setKeepClear(r, e.target.checked)} className="w-5 h-5 accent-primary" />
                    Keep clear
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-3 items-end min-w-0">
                  <div className="min-w-0">
                    <label htmlFor={id("setup")} className={LABEL}>Extra time checked before (minutes)</label>
                    <input id={id("setup")} type="number" inputMode="numeric" min={0} max={480} step={5} value={r.setup} disabled={minutesOff}
                      onChange={e => update(r.spaceId, { setup: e.target.value })}
                      aria-invalid={!!err.setup} aria-describedby={err.setup ? id("setup-err") : undefined} className={FIELD} />
                    {err.setup && <p id={id("setup-err")} className="font-dm text-[12px] text-red-700 mt-1">{err.setup}</p>}
                  </div>
                  <div className="min-w-0">
                    <label htmlFor={id("packdown")} className={LABEL}>Extra time checked after (minutes)</label>
                    <input id={id("packdown")} type="number" inputMode="numeric" min={0} max={480} step={5} value={r.packdown} disabled={minutesOff}
                      onChange={e => update(r.spaceId, { packdown: e.target.value })}
                      aria-invalid={!!err.packdown} aria-describedby={err.packdown ? id("packdown-err") : undefined} className={FIELD} />
                    {err.packdown && <p id={id("packdown-err")} className="font-dm text-[12px] text-red-700 mt-1">{err.packdown}</p>}
                  </div>
                </div>
              </div>
              {sectionId && sections.some(s => s.sectionId !== sectionId) && (
                <fieldset className="mt-3 min-w-0">
                  <legend className={LABEL}>Its events also take</legend>
                  <div className="flex flex-wrap gap-x-4">
                    {sections.filter(s => s.sectionId !== sectionId).map(s => (
                      <label key={s.sectionId} className="inline-flex items-center gap-2 min-h-[44px] font-dm text-sm text-ink cursor-pointer">
                        <input type="checkbox" checked={r.also.includes(s.sectionId)} className="w-5 h-5 accent-primary"
                          onChange={e => update(r.spaceId, { also: e.target.checked ? [...r.also, s.sectionId] : r.also.filter(a => a !== s.sectionId) })} />
                        {s.sectionName}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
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
          {/* Not disabled while saving or once saved: a disabled button drops
              keyboard focus to the page. */}
          <button type="button" onClick={onSave} aria-disabled={saveBlocked || undefined}
            className={`${BTN} bg-forest text-cream ${saveBlocked ? "" : "hover:bg-forest/90"}`}>
            {save.isPending ? "Saving…" : "Save areas"}
          </button>
          <span className="font-dm text-[12px] text-ink/70" aria-live="polite">
            {dirty ? "You have changes that aren't saved yet." : save.isSuccess ? "All changes saved." : ""}
          </span>
        </div>
      )}
    </section>
  );
}
