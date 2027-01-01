import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { trpc } from "@/lib/trpc";

/**
 * Settings → Integrations → Now Book It → "Send existing events".
 * Events confirmed before sending was turned on aren't sent by themselves.
 * The owner ticks them, presses "Check with Now Book It" (reads only, sends
 * nothing), and, once sending for real, "Send".
 */

const BTN = "inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 font-bebas tracking-widest text-xs rounded disabled:opacity-50";
const MAX = 25;

type Result = { bookingId: number; outcome: string; message: string | null; lines: { outcome: string; summary: string }[] };

export default function NbiExistingEvents({ live }: { live: boolean }) {
  const uid = useId();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const { data, isLoading, isError, refetch } = trpc.nbi.existingEvents.useQuery(undefined, { enabled: open });
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [results, setResults] = useState<{ kind: "check" | "send"; list: Result[] } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (results) resultRef.current?.focus(); }, [results]);

  const after = (kind: "check" | "send") => (r: { results: Result[] }) => {
    setResults({ kind, list: r.results });
    if (kind === "send") setPicked(new Set());
    refetch();
    utils.nbi.syncLog.invalidate();
  };
  const check = trpc.nbi.checkEvents.useMutation({ onSuccess: after("check"), onError: (e) => setResults({ kind: "check", list: [{ bookingId: 0, outcome: "error", message: e.message, lines: [] }] }) });
  const send = trpc.nbi.sendExisting.useMutation({ onSuccess: after("send"), onError: (e) => setResults({ kind: "send", list: [{ bookingId: 0, outcome: "error", message: e.message, lines: [] }] }) });
  const busy = check.isPending || send.isPending;

  const events = data?.events ?? [];
  const sendable = events.filter(e => e.canSend);
  const toggle = (id: number, on: boolean) => setPicked(p => {
    const n = new Set(p);
    if (on && n.size < MAX) n.add(id); else n.delete(id);
    return n;
  });
  const nameOf = (id: number) => events.find(e => e.bookingId === id)?.name ?? "Event";
  const ids = [...picked];

  return (
    <details className="group border border-gold/30 rounded bg-white/60" open={open} onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer min-h-[44px] px-3 py-2 flex items-center justify-between gap-2 font-dm text-sm font-semibold text-ink">
        Send existing events
        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180 flex-shrink-0" aria-hidden="true" />
      </summary>
      <div className="px-3 pb-3 space-y-3">
        <p id={`${uid}-help`} className="font-dm text-[12px] text-ink/75 max-w-prose">
          Events still to come that go to Now Book It. Ones from before sending was turned on aren't sent by themselves: tick the ones to send.
          One further ahead than Now Book It takes bookings waits, and is sent when Now Book It takes it.
          "Check with Now Book It" asks whether there's room and sends nothing.{live ? "" : " To send them, turn on \"Send for real\" above."} Up to {MAX} at a time.
        </p>
        {isLoading ? (
          <p className="font-dm text-[13px] text-ink/70">Loading events…</p>
        ) : isError ? (
          <p className="font-dm text-[13px] text-red-700">Couldn't load the events. Close and open this again.</p>
        ) : data && !data.ready ? (
          <p className="font-dm text-[13px] text-amber-950">{data.message}</p>
        ) : events.length === 0 ? (
          <p className="font-dm text-[13px] text-ink/70">No events still to come to send.</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || sendable.length === 0}
                onClick={() => setPicked(new Set(sendable.slice(0, MAX).map(e => e.bookingId)))}
                className={`${BTN} border border-gold/50 text-ink hover:bg-gold/10`}>
                Tick all not yet sent{sendable.length > MAX ? ` (first ${MAX})` : ""}
              </button>
              {picked.size > 0 && (
                <button type="button" disabled={busy} onClick={() => setPicked(new Set())}
                  className={`${BTN} border border-gold/50 text-ink hover:bg-gold/10`}>Untick all</button>
              )}
            </div>
            <fieldset className="min-w-0">
              <legend className="sr-only">Events to check or send</legend>
              <ul className="m-0 p-0 list-none divide-y divide-gold/20 border border-gold/30 rounded bg-white">
                {events.map(e => {
                  const id = `${uid}-ev-${e.bookingId}`;
                  const state = e.sent > 0 ? "Already in Now Book It." : e.canSend
                    ? e.areas.map(a => a.sendFrom ? `${a.sectionName}: from ${a.sendFrom}` : `${a.sectionName}: ${a.partySize} guests`).join(", ")
                    : e.message;
                  return (
                    <li key={e.bookingId} className="px-3 py-2">
                      <label htmlFor={id} className={`flex items-start gap-3 min-h-[44px] ${e.canSend ? "cursor-pointer" : "cursor-default"}`}>
                        <input id={id} type="checkbox" className="w-5 h-5 mt-0.5 accent-primary flex-shrink-0"
                          checked={picked.has(e.bookingId)} disabled={!e.canSend || busy || (!picked.has(e.bookingId) && picked.size >= MAX)}
                          onChange={ev => toggle(e.bookingId, ev.target.checked)}
                          aria-describedby={`${id}-state`} />
                        <span className="min-w-0 font-dm">
                          <span className="block text-sm text-ink font-semibold break-words">
                            {e.name}{e.eventType ? ` · ${e.eventType}` : ""}
                          </span>
                          <span className="block text-[12px] text-ink/70">{[e.day, e.time, e.spaceName].filter(Boolean).join(" · ")}</span>
                          <span id={`${id}-state`} className={`block text-[12px] ${e.canSend ? "text-ink/80" : "text-ink/70"}`}>{state}</span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </fieldset>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || ids.length === 0} onClick={() => { setResults(null); check.mutate({ bookingIds: ids }); }}
                className={`${BTN} border border-primary text-primary hover:bg-primary/10 hover:text-primary-dark`}>
                {check.isPending ? "Checking…" : `Check ${ids.length || ""} with Now Book It`.replace("  ", " ")}
              </button>
              {live && (
                <button type="button" disabled={busy || ids.length === 0}
                  onClick={() => {
                    if (!confirm(`Send ${ids.length} event${ids.length === 1 ? "" : "s"} to your Now Book It diary now?\n\n${ids.map(nameOf).join("\n")}`)) return;
                    setResults(null);
                    send.mutate({ bookingIds: ids });
                  }}
                  className={`${BTN} bg-forest text-cream hover:bg-forest/90`}>
                  {send.isPending ? "Sending…" : `Send ${ids.length || ""} to Now Book It`.replace("  ", " ")}
                </button>
              )}
            </div>
          </>
        )}
        <div ref={resultRef} tabIndex={-1} role="status" aria-live="polite" className="focus:outline-none">
          {results && (
            <div className="font-dm text-[13px] border border-gold/30 rounded bg-white px-3 py-2 space-y-2">
              <p className="m-0 font-semibold text-ink">
                {results.kind === "check" ? "What Now Book It said (nothing was sent):" : results.list.every(r => r.outcome === "done") ? "Sent:" : "What happened:"}
              </p>
              <ul className="m-0 p-0 list-none space-y-1.5">
                {results.list.map((r, i) => (
                  <li key={`${r.bookingId}-${i}`}>
                    {r.bookingId ? <span className="font-semibold">{nameOf(r.bookingId)}: </span> : null}
                    {r.lines.length ? r.lines.map(l => l.summary).join(" ") : (r.message ?? (r.outcome === "done" ? "Nothing to change." : "Couldn't do it just now."))}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </details>
  );
}
