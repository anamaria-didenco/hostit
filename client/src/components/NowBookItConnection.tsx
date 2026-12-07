import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ChevronDown, Info, KeyRound } from "lucide-react";
import { trpc } from "@/lib/trpc";
import NbiAreaMappings from "@/components/NbiAreaMappings";
import NbiAreaHolds from "@/components/NbiAreaHolds";
import NbiPosAreas from "@/components/NbiPosAreas";
import NbiExistingEvents from "@/components/NbiExistingEvents";
import NbiSyncLog from "@/components/NbiSyncLog";
import { venueChangeQuestion } from "@/lib/nbiVenueChange";

/**
 * Settings → Integrations → "Now Book It" (owner only).
 * Two kinds of key: the Function Tracker way (a POS key made in Now Book
 * It's Dashboard → Integrations; it can hold a whole area, set each event's
 * length and status), or the platform API key (venue ID + a key from
 * Organisation settings → API Keys). It replaced the older booking-widget
 * connection, which is gone.
 */
type Kind = "platform" | "pos";
const STATUS_ROWS: { key: "tentative" | "confirmed" | "cancelled" | "finished"; label: string; none: string | null }[] = [
  { key: "tentative", label: "Tentative events", none: "Don't send tentative events" },
  { key: "confirmed", label: "Confirmed events", none: null },
  { key: "cancelled", label: "Cancelled events", none: null },
  { key: "finished", label: "Finished events", none: "Leave as it is" },
];

const LABEL = "font-dm text-[13px] font-semibold text-ink block mb-1";
const HELP = "font-dm text-[12px] font-normal text-ink/70 mt-1";
const FIELD = "w-full min-w-0 min-h-[44px] font-dm text-sm border border-gold/40 rounded px-3 py-2 bg-white text-ink focus:outline-none focus:border-forest";
const BTN = "inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 font-bebas tracking-widest text-xs rounded disabled:opacity-50";
const KEY_RE = /^[\x21-\x7e]{8,}$/;
// Not "." or "..": they would change the address the key is sent to.
const VENUE_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;
const KEY_MAX = 500;

const fmtWhen = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : null;

type Mode = "off" | "preview" | "live";

// Remove ?connect=nowbookit so a reload after deleting doesn't bring the card back.
function dropConnectParam() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("connect")) return;
  url.searchParams.delete("connect");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

type Props = {
  /** Goes up by one each time the page's "New API connection" button is pressed. */
  openSignal?: number;
  /** That button: focus goes back to it when the form closes or the connection is deleted. */
  returnFocusRef?: React.RefObject<HTMLButtonElement | null>;
};

export default function NowBookItConnection({ openSignal = 0, returnFocusRef }: Props = {}) {
  const utils = trpc.useUtils();
  const uid = useId();
  const { data: conn, isLoading, isError } = trpc.nbi.getConnection.useQuery();

  const [venueId, setVenueId] = useState("");
  const [uat, setUat] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [errors, setErrors] = useState<{ venueId?: string; apiKey?: string }>({});
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const venueRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLButtonElement>(null);
  // Where focus goes once the key field / Replace button / key choice /
  // the page's "New API connection" button is back on screen.
  const focusNext = useRef<"key" | "replace" | "setup" | "connect" | null>(null);
  const testing = useRef(false);
  // The Areas card below has unsaved changes (a change of venue clears them).
  const [areasDirty, setAreasDirty] = useState(false);
  // With nothing connected the card stays off the page. The page's "New API
  // connection" button opens the set-up form, and so does
  // /dashboard?tab=settings&sub=integrations&connect=nowbookit.
  const [setupWanted, setSetupWanted] = useState(
    () => new URLSearchParams(window.location.search).get("connect") === "nowbookit");

  // Which key: the saved kind, or for a fresh set-up the Function Tracker way.
  const [kind, setKind] = useState<Kind>("pos");
  // Take the saved values once they arrive (and after each save).
  useEffect(() => {
    if (!conn) return;
    setVenueId(conn.venueId ?? "");
    setUat(conn.env === "uat");
    setKind(conn.keySaved || conn.venueId ? conn.kind : "pos");
  }, [conn?.venueId, conn?.env, conn?.kind, conn?.keySaved]);
  useEffect(() => { if (result) resultRef.current?.focus(); }, [result]);
  // "Replace" swaps its button for the key field: put the cursor there.
  useEffect(() => { if (replacing) keyRef.current?.focus(); }, [replacing]);
  // "Keep the saved key" and "Remove" swap the control that had focus away.
  useEffect(() => {
    if (focusNext.current === "replace" && replaceRef.current) { focusNext.current = null; replaceRef.current.focus(); }
    else if (focusNext.current === "key" && keyRef.current) { focusNext.current = null; keyRef.current.focus(); }
    else if (focusNext.current === "setup") {
      const first = document.getElementById(`${uid}-kind-${kind}`);
      if (first) { focusNext.current = null; first.focus(); }
    }
    else if (focusNext.current === "connect") { focusNext.current = null; returnFocusRef?.current?.focus(); }
  });
  // The page's "New API connection" button: open the set-up form and put the
  // cursor on its first choice. Already connected: go to the card that's there.
  useEffect(() => {
    if (!openSignal) return;
    setResult(null);
    setErrors({});
    setSetupWanted(true);
    focusNext.current = "setup";
    if (conn?.keySaved) toast.info("Now Book It is already connected. To use another key, press Replace.");
  }, [openSignal]);

  const refreshAll = () => {
    utils.nbi.getConnection.invalidate();
    utils.nbi.listAreas.invalidate();
  };

  const test = trpc.nbi.testConnection.useMutation({
    onSuccess: (r) => { setResult({ ok: r.ok, text: r.message }); refreshAll(); },
    onError: (e) => setResult({ ok: false, text: e.message || "Couldn't test the connection. Try again." }),
  });
  // A double-click mustn't send a second test before the button disables.
  const runTest = () => {
    if (testing.current) return;
    testing.current = true;
    setResult(null);
    test.mutate(undefined, { onSettled: () => { testing.current = false; } });
  };
  const saveKey = trpc.nbi.saveKey.useMutation({
    onSuccess: (v) => {
      setApiKey("");
      setReplacing(false);
      refreshAll();
      // Check the new details straight away.
      if (v.keySaved) runTest();
    },
    onError: (e) => toast.error(e.message || "Couldn't save. Try again."),
  });
  const removeKey = trpc.nbi.removeKey.useMutation({
    onSuccess: (v) => {
      setResult(null);
      setReplacing(false);
      // The key field takes the Remove button's place: put the cursor there.
      // The form stays open even when nothing else is saved (a Dashboard key
      // has no venue ID), so the key can be pasted again.
      setSetupWanted(true);
      focusNext.current = "key";
      utils.nbi.getConnection.setData(undefined, v);
      refreshAll();
      toast.success("Key removed. The Now Book It connection is off.");
    },
    onError: (e) => toast.error(e.message || "Couldn't remove the key. Try again."),
  });
  const deleteConnection = trpc.nbi.deleteConnection.useMutation({
    onSuccess: (v) => {
      setResult(null);
      setReplacing(false);
      // Deleted means gone: the card leaves the page, and focus goes back to
      // the page's "New API connection" button.
      setSetupWanted(false);
      dropConnectParam();
      focusNext.current = "connect";
      utils.nbi.getConnection.setData(undefined, v);
      utils.nbi.invalidate();
      refreshAll();
      toast.success("Now Book It connection deleted.");
    },
    onError: (e) => toast.error(e.message || "Couldn't delete the connection. Try again."),
  });
  const confirmDelete = () => {
    if (confirm(
      "Delete the Now Book It connection?\n\n"
      + "This deletes the saved key, the venue ID, your area choices, the sync log and anything waiting to be sent. VenueFlow stops sending to Now Book It.\n\n"
      + "Bookings already in your Now Book It diary stay there (delete them in Now Book It if you need to). VenueFlow keeps a note of which events it put there, so if you connect the same venue again it won't add them twice.",
    )) deleteConnection.mutate();
  };
  // Choices show at once (held here until the server answers); a refusal
  // puts the saved value back.
  const [draft, setDraft] = useState<{ mode?: Mode; confirmedStatusId?: string | null; functionTagId?: string | null }>({});
  const clearDraft = (k: keyof typeof draft) => setDraft(d => { const n = { ...d }; delete n[k]; return n; });
  const setOptions = trpc.nbi.setOptions.useMutation({
    onSuccess: (v) => { utils.nbi.getConnection.setData(undefined, v); toast.success("Saved", { id: "nbi-options-saved" }); },
    onError: (e) => { utils.nbi.getConnection.invalidate(); toast.error(e.message || "Couldn't save. Try again.", { id: "nbi-options-saved" }); },
  });
  const setStatusMap = trpc.nbi.setStatusMap.useMutation({
    onSuccess: (v) => { utils.nbi.getConnection.setData(undefined, v); toast.success("Saved", { id: "nbi-options-saved" }); },
    onError: (e) => { utils.nbi.getConnection.invalidate(); toast.error(e.message || "Couldn't save. Try again.", { id: "nbi-options-saved" }); },
  });
  const setMode = trpc.nbi.setMode.useMutation({
    onSuccess: (v) => {
      utils.nbi.getConnection.setData(undefined, v);
      utils.nbi.existingEvents.invalidate();
      toast.success(v.mode === "preview" ? "Preview only is on. Nothing is sent to Now Book It."
        : v.mode === "live" ? (v.kind === "pos" ? "Sending for real is on. Events now go to Now Book It." : "Sending for real is on. Confirmed events now go to Now Book It.") : "The Now Book It connection is off.");
    },
    onError: (e) => { utils.nbi.getConnection.invalidate(); toast.error(e.message || "Couldn't change that. Try again."); },
  });
  // Arrow keys on a closed list change it one step at a time: wait until the
  // choice settles (or focus leaves the list) and save once.
  type OptKey = "confirmedStatusId" | "functionTagId";
  const optionTimers = useRef<Partial<Record<OptKey, ReturnType<typeof setTimeout>>>>({});
  const pendingOptions = useRef<Partial<Record<OptKey, string | null>>>({});
  const flushOption = (k: OptKey) => {
    clearTimeout(optionTimers.current[k]);
    delete optionTimers.current[k];
    if (!(k in pendingOptions.current)) return;
    const value = pendingOptions.current[k] ?? null;
    delete pendingOptions.current[k];
    setOptions.mutate({ [k]: value }, { onSettled: () => { if (!(k in pendingOptions.current)) clearDraft(k); } });
  };
  const flushRef = useRef(flushOption);
  flushRef.current = flushOption;
  useEffect(() => () => { flushRef.current("confirmedStatusId"); flushRef.current("functionTagId"); }, []);
  const chooseOption = (k: OptKey, value: string | null) => {
    setDraft(d => ({ ...d, [k]: value }));
    pendingOptions.current[k] = value;
    clearTimeout(optionTimers.current[k]);
    optionTimers.current[k] = setTimeout(() => flushRef.current(k), 800);
  };
  const chooseMode = (value: Mode) => {
    if (setMode.isPending) return;
    if (value === "live") {
      const ok = confirm(
        "Send for real?\n\n"
        + (conn?.kind === "pos"
          ? "VenueFlow will add, move and change bookings in your Now Book It diary: each event (tentative ones as Unconfirmed) goes onto its tables for its whole length under the client's name, "
          : "VenueFlow will add, move and cancel bookings in your Now Book It diary: each confirmed event goes into its area under the client's name, email and phone number, ")
        + "it moves when the event's date, time, guests or space change, and it's cancelled when the event is cancelled or deleted.\n\n"
        + "Now Book It never messages your clients about these bookings. "
        + (conn?.kind === "pos" ? "Events made before now aren't sent until you choose them under \"Send existing events\"." : "Events confirmed before now aren't sent until you choose them under \"Send existing events\"."),
      );
      if (!ok) return;
    }
    setDraft(d => ({ ...d, mode: value }));
    setMode.mutate({ mode: value, ...(value === "live" ? { confirmLive: true } : {}) }, { onSettled: () => clearDraft("mode") });
  };

  // Nothing shows while loading, so an unconnected venue never sees it flash.
  if (isLoading) return null;
  if (isError || !conn) {
    return setupWanted
      ? <div className="dante-card p-4 font-dm text-sm text-red-700">Couldn't load the Now Book It connection. Reload the page to try again.</div>
      : null;
  }
  // Not connected and not being set up: no card. The page's "New API
  // connection" button opens the set-up form.
  if (!conn.keySaved && !conn.venueId && !setupWanted) return null;
  // Being set up, nothing saved yet: Cancel closes the form again.
  const canCancelSetup = !conn.keySaved && !conn.venueId;
  const cancelSetup = () => {
    setApiKey("");
    setVenueId("");
    setErrors({});
    setResult(null);
    dropConnectParam();
    focusNext.current = "connect";
    setSetupWanted(false);
  };

  const isPos = kind === "pos";
  // Warnings for the kind of key being set up (or the one saved).
  const reach = conn.reach[kind];
  // Another kind of key needs a key of that kind.
  const kindChanged = conn.keySaved && kind !== conn.kind;
  const showKeyInput = !conn.keySaved || replacing || kindChanged;
  const venueChanged = kindChanged || (!isPos && venueId.trim() !== (conn.venueId ?? "")) || uat !== (conn.env === "uat");
  const canSave = showKeyInput ? true : venueChanged;
  const busy = saveKey.isPending || test.isPending;

  const onSave = (e: React.FormEvent) => {
    e.preventDefault();
    const next: typeof errors = {};
    const v = venueId.trim();
    const k = apiKey.trim();
    if (!isPos && !v) next.venueId = "Enter your Now Book It venue ID.";
    else if (!isPos && !VENUE_RE.test(v)) next.venueId = "Use the venue ID exactly as Now Book It shows it: letters and numbers, no spaces.";
    if (showKeyInput && !k && (!conn.keySaved || kindChanged)) next.apiKey = "Paste your Now Book It API key.";
    else if (k.length > KEY_MAX) next.apiKey = "That key is too long. Paste only the key Now Book It showed you.";
    else if (k && !KEY_RE.test(k)) next.apiKey = "Paste the whole key exactly as Now Book It showed it, with no spaces.";
    setErrors(next);
    if (next.venueId) { venueRef.current?.focus(); return; }
    if (next.apiKey) { keyRef.current?.focus(); return; }
    // Moving to another venue or system forgets what was found for this one.
    const toUat = uat ? "uat" : "production";
    if (kindChanged) {
      const ok = confirm(`Use ${isPos ? "a Function Tracker-style key (Dashboard → Integrations)" : "a key from Organisation settings → API Keys"} instead?\n\n`
        + "Your area and status choices are for the other kind of key, so you'll choose them again. Bookings already in Now Book It stay there.");
      if (!ok) return;
    } else if (!isPos && conn.venueId && (v !== conn.venueId || toUat !== conn.env)) {
      const ok = confirm(venueChangeQuestion({
        from: { venueId: conn.venueId, env: conn.env }, to: { venueId: v, env: toUat }, unsavedAreaChanges: areasDirty,
      }));
      if (!ok) return;
    }
    saveKey.mutate({ kind, venueId: isPos ? undefined : v, apiKey: k || undefined, env: toUat });
  };

  // A result just shown wins over the saved status (a network error leaves
  // the saved status as it was).
  const statusTone = result ? (result.ok ? "ok" : "bad")
    : conn.status === "ok" ? "ok" : ["not_set", "untested"].includes(conn.status) ? "neutral" : "bad";
  const mode = (draft.mode ?? conn.mode) as Mode;
  const confirmedStatusId = draft.confirmedStatusId !== undefined ? draft.confirmedStatusId : conn.confirmedStatusId;
  const functionTagId = draft.functionTagId !== undefined ? draft.functionTagId : conn.functionTagId;
  // Only statuses that mean confirmed (Now Book It's code C), plus the saved
  // one if it no longer does, so the list never shows something it isn't.
  const statusChoices = conn.statuses.filter(s => (s.code === "C" && !s.hide) || s.id === confirmedStatusId);
  const chosenMissing = !!confirmedStatusId && !conn.statuses.some(s => s.id === confirmedStatusId);
  const chosenStatus = conn.statuses.find(s => s.id === confirmedStatusId);
  const statusProblem = chosenMissing ? "missing" : chosenStatus && chosenStatus.code !== "C" ? "not_confirmed" : null;
  const suggested = conn.statuses.find(s => s.id === conn.suggestedConfirmedStatusId);
  const modeBadge = !conn.keySaved ? "Not set up" : mode === "preview" ? "Preview only" : mode === "live" ? "Sending for real" : "Off";
  // Preview stays on through a new key or a failed test, so the owner doesn't
  // have to turn it on again; say plainly that it can't do anything meanwhile.
  const previewStuck = mode === "preview" && conn.status !== "ok";

  return (
    <section aria-labelledby={`${uid}-title`} className="dante-card overflow-hidden">
      <div className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1 basis-64">
          <div className="w-10 h-10 rounded bg-[#e8f0fb] flex items-center justify-center flex-shrink-0" aria-hidden="true">
            <span className="font-bebas text-[#2f5488] text-sm tracking-wider">NBI</span>
          </div>
          <div className="min-w-0">
            <h2 id={`${uid}-title`} className="font-cormorant font-semibold text-base text-ink">Now Book It</h2>
            <p className="font-dm text-xs text-ink/70">{isPos
              ? "Puts each event into your Now Book It diary on its tables, for its whole length, using your own Now Book It key."
              : "Puts each confirmed event into the right area of your Now Book It diary as a booking, using your own Now Book It key."}</p>
          </div>
        </div>
        <span className={`flex-shrink-0 whitespace-nowrap font-dm text-[12px] font-semibold px-2.5 py-1 rounded-full ${mode === "preview" ? "bg-blue-100 text-blue-900" : mode === "live" ? "bg-green-100 text-green-900" : conn.keySaved ? "bg-stone-200 text-ink" : "bg-stone-100 text-ink/80"}`}>
          {modeBadge}
        </span>
      </div>

      <div className="border-t border-gold/20 bg-cream/40 p-4 sm:p-5 space-y-5">
        {reach.localTestServer && (
          <p className="font-dm text-[12px] text-blue-900 bg-blue-50 border border-blue-200 rounded px-3 py-2 flex gap-2">
            <Info className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span>This VenueFlow server talks to a local test copy of Now Book It, not the real one.</span>
          </p>
        )}
        {!reach.localTestServer && !reach.canReachNbi && (
          <p className="font-dm text-[12px] text-amber-950 bg-amber-50 border border-amber-300 rounded px-3 py-2 flex gap-2">
            <Info className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              {reach.reachProblem === "bad_override"
                ? `${isPos ? "NBI_POS_BASE_URL" : "NBI_PLATFORM_BASE_URL"} is set to an address VenueFlow won't use, so a connection test here won't reach Now Book It. Ask whoever runs VenueFlow to remove it.`
                : "This copy of VenueFlow can't contact Now Book It, so a connection test here won't reach it. Only the live VenueFlow server can."}
            </span>
          </p>
        )}
        {!conn.canStoreKeys && (
          <p role="alert" className="font-dm text-[13px] text-red-800 bg-red-50 border border-red-300 rounded px-3 py-2">
            VenueFlow's server isn't set up to store keys safely yet, so a key can't be saved. Ask whoever runs VenueFlow to check APP_SECRETS_KEY.
          </p>
        )}

        {/* ── 1. Connection ── */}
        <form onSubmit={onSave} noValidate className="space-y-4" aria-labelledby={`${uid}-conn`}>
          <h3 id={`${uid}-conn`} className="font-cormorant text-lg font-semibold text-ink">Connection</h3>
          <fieldset className="min-w-0 space-y-1">
            <legend className={LABEL}>Which Now Book It key do you have?</legend>
            {([
              ["pos", "From the Now Book It Dashboard → Integrations (the Function Tracker way)", "Recommended. Each event holds its tables for its whole length, with its own status (tentative ones go in as Unconfirmed)."],
              ["platform", "From Organisation settings → API Keys", "Needs your venue ID too. Confirmed events only. To hold a whole area, VenueFlow books its table join, or each of its tables (set under \"Hold whole areas\")."],
            ] as [Kind, string, string][]).map(([value, label, help]) => (
              <label key={value} htmlFor={`${uid}-kind-${value}`} className="flex items-start gap-3 min-h-[44px] py-1 cursor-pointer">
                <input id={`${uid}-kind-${value}`} type="radio" name={`${uid}-kind`} checked={kind === value} onChange={() => { setKind(value); setErrors({}); }}
                  aria-describedby={`${uid}-kind-${value}-help`} className="w-5 h-5 mt-0.5 accent-[#2f5488] flex-shrink-0" />
                <span>
                  <span className="font-dm text-sm text-ink">{label}</span>
                  <span id={`${uid}-kind-${value}-help`} className={`${HELP} block`}>{help}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className={`grid grid-cols-1 gap-4 ${isPos ? "" : "sm:grid-cols-2"}`}>
            {!isPos && (
            <div className="min-w-0">
              <label htmlFor={`${uid}-venue`} className={LABEL}>Now Book It venue ID</label>
              <input id={`${uid}-venue`} ref={venueRef} value={venueId} onChange={e => setVenueId(e.target.value)}
                autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="e.g. 1001"
                aria-invalid={!!errors.venueId} aria-describedby={`${uid}-venue-help${errors.venueId ? ` ${uid}-venue-err` : ""}`}
                className={`${FIELD} font-mono`} />
              {errors.venueId && <p id={`${uid}-venue-err`} className="font-dm text-[12px] text-red-700 mt-1">{errors.venueId}</p>}
              <p id={`${uid}-venue-help`} className={HELP}>
                The ID Now Book It uses for your venue (usually a number).
              </p>
            </div>
            )}
            <div className="min-w-0">
              {showKeyInput ? (
                <>
                  <label htmlFor={`${uid}-key`} className={LABEL}>{conn.keySaved && !kindChanged ? "New API key" : "API key"}</label>
                  <input id={`${uid}-key`} ref={keyRef} type="password" name="nbi-api-key" value={apiKey} onChange={e => setApiKey(e.target.value)}
                    autoComplete="new-password" data-1p-ignore="" data-lpignore="true" spellCheck={false} disabled={!conn.canStoreKeys}
                    aria-invalid={!!errors.apiKey} aria-describedby={`${uid}-key-help${errors.apiKey ? ` ${uid}-key-err` : ""}`}
                    className={`${FIELD} font-mono`} />
                  {errors.apiKey && <p id={`${uid}-key-err`} className="font-dm text-[12px] text-red-700 mt-1">{errors.apiKey}</p>}
                  <p id={`${uid}-key-help`} className={HELP}>Saved encrypted. VenueFlow never shows it again, only its last 4 characters.</p>
                  {replacing && !kindChanged && (
                    <button type="button" onClick={() => { focusNext.current = "replace"; setReplacing(false); setApiKey(""); setErrors({}); }}
                      className="mt-1 min-h-[44px] font-dm text-[13px] text-forest underline underline-offset-2">Keep the saved key</button>
                  )}
                </>
              ) : (
                <>
                  <p className={LABEL}>API key</p>
                  <p className="font-dm text-sm text-ink flex items-center gap-2 min-h-[44px]">
                    <KeyRound className="w-4 h-4 text-ink/60 flex-shrink-0" aria-hidden="true" />
                    <span>Key saved · ends in <span className="font-mono">{conn.apiKeyLast4}</span></span>
                  </p>
                  {conn.apiKeySetAt && <p className={HELP}>Saved {fmtWhen(conn.apiKeySetAt)}</p>}
                  <div className="flex flex-wrap gap-2 mt-1">
                    <button type="button" ref={replaceRef} onClick={() => setReplacing(true)}
                      className={`${BTN} border border-gold/50 text-ink hover:bg-gold/10`}>Replace</button>
                    <button type="button" disabled={removeKey.isPending}
                      onClick={() => { if (confirm("Remove the saved Now Book It key? The Now Book It connection turns off until you paste a key again. If you no longer need the key, delete it in Now Book It too.")) removeKey.mutate(); }}
                      className={`${BTN} border border-red-300 text-red-800 hover:bg-red-50`}>Remove</button>
                  </div>
                </>
              )}
            </div>
          </div>

          <label htmlFor={`${uid}-uat`} className="flex items-start gap-3 cursor-pointer min-h-[44px] py-1">
            <input id={`${uid}-uat`} type="checkbox" checked={uat} onChange={e => setUat(e.target.checked)}
              aria-labelledby={`${uid}-uat-name`} aria-describedby={`${uid}-uat-help`} className="w-5 h-5 mt-0.5 accent-[#2f5488] flex-shrink-0" />
            <span>
              <span id={`${uid}-uat-name`} className="font-dm text-sm text-ink">Use Now Book It's test system</span>
              <span id={`${uid}-uat-help`} className={`${HELP} block`}>For trying things out without touching your real diary. Test-system keys come from Now Book It separately.</span>
            </span>
          </label>

          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !canSave || !conn.canStoreKeys}
              className={`${BTN} bg-forest text-cream hover:bg-forest/90`}>
              {saveKey.isPending ? "Saving…" : "Save"}
            </button>
            <button type="button" onClick={runTest} disabled={busy || !conn.keySaved}
              className={`${BTN} border border-[#2f5488] text-[#2f5488] hover:bg-[#2f5488]/10`}>
              {test.isPending ? "Testing…" : "Test connection"}
            </button>
            {canCancelSetup && (
              <button type="button" onClick={cancelSetup} disabled={saveKey.isPending}
                className={`${BTN} border border-gold/50 text-ink hover:bg-gold/10`}>
                Cancel
              </button>
            )}
          </div>

          {/* Latest result, in plain words. */}
          <div ref={resultRef} tabIndex={-1} role="status" aria-live="polite" className="focus:outline-none">
            {test.isPending ? (
              <p className="font-dm text-[13px] text-ink/70">Checking with Now Book It…</p>
            ) : (result || conn.statusMessage) ? (
              <div className={`font-dm text-[13px] px-3 py-2 border rounded flex gap-2 ${statusTone === "ok" ? "bg-green-50 border-green-200 text-green-900" : statusTone === "bad" ? "bg-amber-50 border-amber-300 text-amber-950" : "bg-white border-gold/30 text-ink/80"}`}>
                {statusTone === "ok" ? <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
                  : statusTone === "bad" ? <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
                  : <Info className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />}
                <span>
                  {result?.text ?? conn.statusMessage}
                  {conn.lastTestedAt && <span className="block text-[12px] opacity-80">Checked {fmtWhen(conn.lastTestedAt)}</span>}
                </span>
              </div>
            ) : null}
          </div>
          {conn.webhooksMessage && conn.status === "ok" && (
            <p className="font-dm text-[12px] text-ink/75 max-w-prose">
              <strong className="text-ink/90">Changes made in Now Book It:</strong> {conn.webhooksMessage}
            </p>
          )}

          <details className="group border border-gold/30 rounded bg-white/60">
            <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer min-h-[44px] px-3 py-2 flex items-center justify-between gap-2 font-dm text-sm font-semibold text-ink">
              How to create your Now Book It API key
              <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180 flex-shrink-0" aria-hidden="true" />
            </summary>
            {isPos ? (
            <div className="px-3 pb-3 font-dm text-[13px] text-ink/85 space-y-2">
              <ol className="list-decimal pl-5 space-y-1">
                <li>In Now Book It, click <strong>Open Dashboard</strong>.</li>
                <li>Click <strong>Integrations</strong> on the left, then the large blue <strong>+</strong> button.</li>
                <li>For <strong>POS Vendor Name</strong>, type <strong>VenueFlow</strong>, then click <strong>Save</strong>.</li>
                <li>Click the copy icon next to the new key and paste it above.</li>
              </ol>
              <p>No blue + or POS Vendor Name? Ask Now Book It (platform.integrations@nowbookit.com) to let your venue make a POS key for VenueFlow, or use the other kind of key.</p>
              <p className="text-red-900 bg-red-50 border border-red-200 rounded px-2 py-1.5">
                <strong>Never email this key</strong> or paste it anywhere else. Anyone who has it can change your diary.
              </p>
            </div>
            ) : (
            <div className="px-3 pb-3 font-dm text-[13px] text-ink/85 space-y-2">
              <p>You need to be an organisation admin in Now Book It.</p>
              <ol className="list-decimal pl-5 space-y-1">
                <li>Click your profile icon (bottom left), then <strong>Organisation settings</strong>.</li>
                <li>Click the <strong>Settings</strong> icon (bottom left), then <strong>Integrations</strong> &rarr; <strong>API Keys</strong>.</li>
                <li>Click <strong>Issue a key</strong>, then <strong>Your own integration</strong>.</li>
                <li>Name it &ldquo;VenueFlowHQ&rdquo;, choose <strong>One venue</strong>, pick your venue, then <strong>Continue</strong>.</li>
                <li>Tick <strong>Reservations</strong> only, then <strong>Create key</strong>.</li>
                <li>Click <strong>Copy key</strong> and paste it above. Now Book It shows it only once.</li>
              </ol>
              <p className="text-red-900 bg-red-50 border border-red-200 rounded px-2 py-1.5">
                <strong>Never email this key</strong> or paste it anywhere else. Anyone who has it can change your diary.
              </p>
            </div>
            )}
          </details>
        </form>

        {/* ── 2–4 wait until a key is saved, so a fresh set-up shows only the connection ── */}
        {conn.keySaved && (<>
        {/* ── 2. Areas ── */}
        {conn.kind === "pos"
          ? <NbiPosAreas onDirtyChange={setAreasDirty} />
          : <><NbiAreaMappings keySaved={conn.keySaved} onDirtyChange={setAreasDirty} /><NbiAreaHolds /></>}

        {/* ── 3. How function bookings look in Now Book It ── */}
        {conn.kind === "pos" ? (
        <section aria-labelledby={`${uid}-opts`} className="border-t border-gold/20 pt-5 space-y-3">
          <h3 id={`${uid}-opts`} className="font-cormorant text-lg font-semibold text-ink">Status in Now Book It</h3>
          <p className="font-dm text-[12px] text-ink/70 max-w-prose">
            Every event goes in as soon as it&rsquo;s made, under the client&rsquo;s name, and changes in Now Book It when its status changes in VenueFlow. Now Book It never sends the client any messages about it.
          </p>
          {conn.posStatuses.length === 0 ? (
            <p className="font-dm text-[13px] text-ink/70">Test the connection to fill these lists from Now Book It.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {STATUS_ROWS.map(r => (
                <div key={r.key} className="min-w-0">
                  <label htmlFor={`${uid}-map-${r.key}`} className={LABEL}>{r.label}</label>
                  <select id={`${uid}-map-${r.key}`} value={conn.statusMap?.[r.key] ?? ""} disabled={setStatusMap.isPending}
                    onChange={e => setStatusMap.mutate({ [r.key]: e.target.value || null })} className={FIELD}>
                    {r.none && <option value="">{r.none}</option>}
                    {conn.posStatuses.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
                  </select>
                </div>
              ))}
            </div>
          )}
        </section>
        ) : (
        <section aria-labelledby={`${uid}-opts`} className="border-t border-gold/20 pt-5 space-y-3">
          <h3 id={`${uid}-opts`} className="font-cormorant text-lg font-semibold text-ink">Function bookings in Now Book It</h3>
          <p className="font-dm text-[12px] text-ink/70 max-w-prose">
            Only confirmed events are sent, under the client's name, email and phone number. Now Book It never sends them any messages about it.
          </p>
          {conn.statuses.length === 0 && conn.tags.length === 0 ? (
            <p className="font-dm text-[13px] text-ink/70">Test the connection to fill these lists from Now Book It.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="min-w-0">
                <label htmlFor={`${uid}-status`} className={LABEL}>Status for confirmed events</label>
                <select id={`${uid}-status`} value={confirmedStatusId ?? ""}
                  onChange={e => chooseOption("confirmedStatusId", e.target.value || null)}
                  onBlur={() => flushOption("confirmedStatusId")}
                  aria-invalid={!!statusProblem}
                  aria-describedby={`${uid}-status-help${statusProblem ? ` ${uid}-status-err` : ""}`} className={FIELD}>
                  <option value="">{suggested ? `Suggested: ${suggested.name}` : "Choose a status"}</option>
                  {chosenMissing && <option value={confirmedStatusId!}>No longer in Now Book It</option>}
                  {statusChoices.map(s => (
                    <option key={s.id} value={s.id}>{s.name}{s.code !== "C" ? " (not a confirmed status)" : ""}</option>
                  ))}
                </select>
                {statusProblem && (
                  <p id={`${uid}-status-err`} className="font-dm text-[12px] text-red-700 mt-1">
                    {statusProblem === "missing"
                      ? "The status you chose isn't in Now Book It any more. Pick another."
                      : "The status you chose doesn't mean confirmed in Now Book It. Pick another."}
                  </p>
                )}
                <p id={`${uid}-status-help`} className={HELP}>The status each event gets in your Now Book It diary. Only statuses that mean confirmed are listed.</p>
              </div>
              <div className="min-w-0">
                <label htmlFor={`${uid}-tag`} className={LABEL}>Tag for functions</label>
                <select id={`${uid}-tag`} value={functionTagId ?? ""}
                  onChange={e => chooseOption("functionTagId", e.target.value || null)}
                  onBlur={() => flushOption("functionTagId")}
                  aria-describedby={`${uid}-tag-help`} className={FIELD}>
                  <option value="">No tag</option>
                  {functionTagId && !conn.tags.some(t => t.id === functionTagId) && <option value={functionTagId}>No longer in Now Book It</option>}
                  {conn.tags.map(t => <option key={t.id} value={t.id}>{t.name}{t.group ? ` (${t.group})` : ""}</option>)}
                </select>
                <p id={`${uid}-tag-help`} className={HELP}>Helps your team spot functions in the diary.</p>
              </div>
            </div>
          )}
        </section>
        )}

        {/* ── 4. Off / Preview only ── (the rule sits above the fieldset, so it
            doesn't run through the legend) */}
        <div className="border-t border-gold/20 pt-5">
        <fieldset className="space-y-2 min-w-0">
          <legend className="font-cormorant text-lg font-semibold text-ink mb-1">What VenueFlow does with Now Book It</legend>
          {([
            ["off", "Off", "Nothing is sent to Now Book It."],
            ["preview", "Preview only", "A trial run: VenueFlow works out what it would put in Now Book It and lists it under \"What VenueFlow sent\" below, but sends nothing. It only reads from Now Book It, for example to see if there's a table."],
            ["live", "Send for real", conn.kind === "pos"
              ? "VenueFlow adds each event to your Now Book It diary on its tables for its whole length (tentative ones as Unconfirmed), moves it when the event changes and marks it cancelled when the event is cancelled."
              : "VenueFlow adds each confirmed event to your Now Book It diary in its area, moves it when the event changes and cancels it when the event is cancelled."],
          ] as [Mode, string, string][]).map(([value, label, help]) => {
            const disabled = (value === "preview" || value === "live") && conn.status !== "ok" && mode !== value;
            return (
              <label key={value} htmlFor={`${uid}-mode-${value}`}
                className={`flex items-start gap-3 min-h-[44px] py-1.5 ${disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}>
                <input id={`${uid}-mode-${value}`} type="radio" name={`${uid}-mode`} value={value} checked={mode === value} disabled={disabled}
                  onChange={() => chooseMode(value)}
                  aria-labelledby={`${uid}-mode-${value}-name`}
                  aria-describedby={`${uid}-mode-${value}-help${value === "preview" && previewStuck ? ` ${uid}-mode-warn` : ""}`}
                  className="w-5 h-5 mt-0.5 accent-[#2f5488] flex-shrink-0" />
                <span className="min-w-0">
                  <span id={`${uid}-mode-${value}-name`} className="font-dm text-sm font-semibold text-ink">{label}</span>
                  <span id={`${uid}-mode-${value}-help`} className={`${HELP} block`}>{help}</span>
                </span>
              </label>
            );
          })}
          {previewStuck && (
            <p id={`${uid}-mode-warn`} className="font-dm text-[12px] text-amber-950 bg-amber-50 border border-amber-300 rounded px-3 py-2 flex gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Preview only is on, but the connection to Now Book It isn't working right now
                {conn.status === "untested" ? " (the new details haven't been tested yet)" : ""}, so VenueFlow can't work out
                what it would send. Check the connection above. Nothing is sent either way.
              </span>
            </p>
          )}
          {conn.status !== "ok" && mode === "off" && (
            <p className="font-dm text-[12px] text-ink/70">Preview only and Send for real can be turned on once the connection test works.</p>
          )}
          {mode === "live" && conn.status !== "ok" && (
            <p role="note" className="font-dm text-[12px] text-amber-950 bg-amber-50 border border-amber-300 rounded px-3 py-2 flex gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
              <span>Sending is paused because the connection to Now Book It isn't working. Changes wait and go out once the connection test works again.</span>
            </p>
          )}
        </fieldset>
        </div>
        </>)}

        {/* ── 5. Events already confirmed, and what was sent ── */}
        {mode !== "off" && conn.keySaved && (
          <section aria-labelledby={`${uid}-existing`} className="border-t border-gold/20 pt-5 space-y-3">
            <h3 id={`${uid}-existing`} className="font-cormorant text-lg font-semibold text-ink">{conn.kind === "pos" ? "Events already made" : "Events already confirmed"}</h3>
            <NbiExistingEvents live={mode === "live"} />
          </section>
        )}
        {mode !== "off" && conn.keySaved && <NbiSyncLog />}

        {/* ── 6. Delete everything ── */}
        {(conn.keySaved || conn.venueId) && (
          <section aria-labelledby={`${uid}-delete`} className="border-t border-gold/20 pt-5 space-y-2">
            <h3 id={`${uid}-delete`} className="font-cormorant text-lg font-semibold text-ink">Delete this connection</h3>
            <p className="font-dm text-[12px] text-ink/70 max-w-prose">
              Removes the key, venue ID, area choices and sync log from VenueFlow. Bookings already in your Now Book It diary stay there.
            </p>
            <button type="button" onClick={confirmDelete} disabled={deleteConnection.isPending}
              className={`${BTN} border border-red-300 text-red-800 hover:bg-red-50`}>
              {deleteConnection.isPending ? "Deleting…" : "Delete connection"}
            </button>
          </section>
        )}
      </div>
    </section>
  );
}
