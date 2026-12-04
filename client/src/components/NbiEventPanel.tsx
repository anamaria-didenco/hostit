import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Card, SectionHead, Signal, BTN_SM, SIG, type SigTone } from "@/components/EventDetailParts";

/**
 * One event's Now Book It panel (owner only): what is in Now Book It for it,
 * or in Preview only what would be, in plain words; whether a keep-clear
 * area can still be booked online, and what to do; and "Check with Now Book
 * It", "Send now" and "Send again". Shows nothing while the connection
 * is off. Never shows the client's details: they're on the event already.
 */

const STATUS_WORDS: Record<string, string> = {
  C: "confirmed", U: "unconfirmed", S: "seated", F: "finished", X: "cancelled", NS: "no-show", "P$": "waiting for payment",
};

type Status = { tone: SigTone; text: string };

export const nbiPanelId = (bookingId: number) => `nbi-panel-${bookingId}`;

type SendResult = { ok: boolean; message: string; lines: { outcome: string; summary: string }[] };

/** What the panel shows after "Send now" or "Send again": "Sent" only when
 *  something went to Now Book It; otherwise what the server said (nothing to
 *  send, held back, refused). A line that says the same as the heading isn't
 *  listed again under it. */
export function sendResultView(r: SendResult, sentText: string): { ok: boolean; text: string; lines: SendResult["lines"] } {
  const text = r.ok && r.lines.some(l => l.outcome === "ok") ? sentText : r.message;
  return { ok: r.ok, text, lines: r.lines.filter(l => l.summary !== text) };
}

/**
 * One line for the side panel's first view (the BEO), when this event's Now
 * Book It booking needs the owner: an area still bookable online, a booking
 * Now Book It refused, cancelled or changed, or something to fix. Nothing
 * otherwise, and nothing while the connection is off. `onOpen` shows
 * the full panel.
 */
export function NbiEventNotice({ bookingId, onOpen }: { bookingId: number; onOpen: () => void }) {
  const { data } = trpc.nbi.eventStatus.useQuery({ bookingId }, { retry: false, refetchOnWindowFocus: true });
  if (!data || data.mode === "off" || !data.plan) return null;
  const live = data.mode === "live";
  const mine = data.links.filter(l => !l.otherConnection);
  const open = data.plan.areas.find(a => a.keepClear && mine.some(l => l.linkKey === a.linkKey && l.state === "live" && l.areaOpen === true));
  const cancelled = live ? mine.find(l => l.state === "nbi_cancelled" && data.plan!.areas.some(a => a.linkKey === l.linkKey)) : undefined;
  const failed = live ? mine.find(l => l.state === "failed" && data.plan!.areas.some(a => a.linkKey === l.linkKey)) : undefined;
  const refused = live ? mine.find(l => l.state === "live" && l.refused) : undefined;
  const changed = live ? mine.find(l => l.state === "live" && l.driftNote) : undefined;
  const text = open ? `${open.sectionName} can still be booked online ${open.clearWindow}.`
    : cancelled ? `The booking in ${cancelled.sectionName} was cancelled in Now Book It.`
    : failed ? `Not in Now Book It (${failed.sectionName}).`
    : refused ? `It didn't take the latest change (${refused.sectionName}).`
    : changed ? `The booking in ${changed.sectionName} was changed in Now Book It.`
    : live && data.plan.problems.length ? "Needs a fix before Now Book It can be kept up to date."
    : null;
  if (!text) return null;
  return (
    <p className="m-0 mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-sans text-[13px] font-semibold" style={{ color: SIG.amber }}>
      <span>Now Book It: {text}</span>
      <button type="button" onClick={onOpen} aria-label="What to do about Now Book It"
        className="inline-flex items-center min-h-[32px] pointer-coarse:min-h-[44px] px-1 text-primary underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        What to do
      </button>
    </p>
  );
}

export default function NbiEventPanel({ bookingId }: { bookingId: number }) {
  const utils = trpc.useUtils();
  const uid = useId();
  const { data, isLoading, isError } = trpc.nbi.eventStatus.useQuery({ bookingId }, { retry: false, refetchOnWindowFocus: true });
  const [result, setResult] = useState<{ ok: boolean; text: string; lines: { outcome: string; summary: string }[] } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (result) resultRef.current?.focus(); }, [result]);

  const refresh = () => {
    utils.nbi.eventStatus.invalidate({ bookingId });
    utils.nbi.syncLog.invalidate();
  };
  const check = trpc.nbi.checkEvent.useMutation({
    onSuccess: (r) => {
      setResult({
        ok: r.outcome === "done",
        text: r.outcome === "done" ? "Checked with Now Book It. Nothing was changed there." : r.outcome === "retry" ? "Now Book It didn't answer just now. Try again in a minute." : (r.message ?? "Couldn't check just now."),
        lines: r.lines,
      });
      refresh();
    },
    onError: (e) => setResult({ ok: false, text: e.message || "Couldn't check with Now Book It. Try again.", lines: [] }),
  });
  const sendNow = trpc.nbi.sendNow.useMutation({
    onSuccess: (r) => { setResult(sendResultView(r, "Sent to Now Book It.")); refresh(); },
    onError: (e) => setResult({ ok: false, text: e.message || "Couldn't send. Try again.", lines: [] }),
  });
  const sendAgain = trpc.nbi.sendAgain.useMutation({
    onSuccess: (r) => { setResult(sendResultView(r, "Sent to Now Book It again.")); refresh(); },
    onError: (e) => { toast.error(e.message || "Couldn't send it again. Try again."); refresh(); },
  });
  const busy = check.isPending || sendNow.isPending || sendAgain.isPending;

  if (isLoading || isError || !data || data.mode === "off") return null;
  const live = data.mode === "live";
  const plan = data.plan;
  const links = data.links;
  const current = (key: string) => links.filter(l => l.linkKey === key && !l.otherConnection && l.state !== "cancelled").at(-1);

  const statusOf = (area: NonNullable<typeof plan>["areas"][number]): Status => {
    const l = current(area.linkKey);
    if (l?.state === "live") {
      const word = l.status ? STATUS_WORDS[l.status] ?? null : null;
      return { tone: "green", text: `In Now Book It: ${l.partySize ?? area.partySize} guests at ${l.time ?? area.time}${l.bookingRef ? `, ref ${l.bookingRef}` : ""}${word ? `, ${word}` : ""}` };
    }
    if (l?.state === "nbi_cancelled") {
      // Not found moved within two weeks either side; it may have gone further.
      const maybeMoved = live && /moved to another day/.test(l.driftNote ?? "") ? " If it was moved to another day there, cancel the moved one in Now Book It first." : "";
      return { tone: "amber", text: live ? `Cancelled in Now Book It. VenueFlow won't add it again unless you press Send again.${maybeMoved}` : "Cancelled in Now Book It. VenueFlow won't add it again by itself." };
    }
    if (l?.state === "failed") return { tone: "red", text: `Not in Now Book It: ${l.lastError ?? "Now Book It refused it."}` };
    if (l?.state === "pending" && l.sendFrom) return { tone: "gray", text: `Will be sent from ${l.sendFrom} (Now Book It doesn't take bookings that far ahead yet).` };
    if (l?.state === "pending" && l.waitingForAnswer) return { tone: "amber", text: "Sent; VenueFlow is checking that Now Book It has it." };
    if (l?.state === "pending") return { tone: "gray", text: "Waiting to be sent." };
    if (area.sendFrom) return { tone: "gray", text: `${live ? "Will be sent" : "Would be sent"} from ${area.sendFrom} (Now Book It doesn't take bookings that far ahead yet).` };
    return live
      ? { tone: "gray", text: `Not sent yet: ${area.partySize} guests at ${area.time}.` }
      : { tone: "blue", text: `Would be added: ${area.partySize} guests at ${area.time}, ${area.day}.` };
  };

  const planKeys = new Set(plan?.areas.map(a => a.linkKey) ?? []);
  const others = links.filter(l => !planKeys.has(l.linkKey) && (l.state === "live" || l.state === "pending" || l.otherConnection));
  const cancelledInNbi = links.filter(l => l.state === "nbi_cancelled" && !l.otherConnection);

  return (
    <Card className="px-[18px] py-4 scroll-mt-4 focus:outline-none" aria-label="Now Book It" role="region" id={nbiPanelId(bookingId)} tabIndex={-1}>
      <SectionHead title="Now Book It" meta={live ? "Sending" : "Preview only"} />
      {!live && (
        <p className="font-sans text-[12.5px] text-muted-foreground mb-2">
          Preview only: this shows what VenueFlow would put in Now Book It. Nothing is sent until you choose "Send for real" in Settings.
        </p>
      )}
      {!data.ready && data.message && (
        <p role="note" className="font-sans text-[13px] mb-2" style={{ color: SIG.amber }}>{data.message}</p>
      )}

      {plan && plan.areas.length > 0 && (
        <ul className="m-0 p-0 list-none space-y-2.5" aria-label="Now Book It areas for this event">
          {plan.areas.map(area => {
            const st = statusOf(area);
            const l = current(area.linkKey);
            return (
              <li key={area.linkKey} className="font-sans">
                <div className="text-[14px] font-semibold text-foreground">
                  {area.sectionName}
                  {"holdLabel" in area && area.holdLabel ? <span className="font-normal text-muted-foreground"> · {area.holdLabel}</span> : null}
                </div>
                <Signal tone={st.tone} className="!whitespace-normal !font-semibold !text-[13px]">{st.text}</Signal>
                {data.pos && l?.areaNote && (l.state === "live" || l.state === "pending") && (
                  <p className="text-[12.5px] mt-1 text-muted-foreground">{l.areaNote}</p>
                )}
                {l?.state === "live" && l.refused && live && (
                  <p className="text-[13px] mt-1" style={{ color: SIG.amber }}>Not changed: {l.lastError ?? "Now Book It refused the change."}</p>
                )}
                {l?.driftNote && l.state === "live" && (
                  <p className="text-[13px] mt-1" style={{ color: SIG.amber }}>{l.driftNote} VenueFlow hasn't changed the event.{live ? " Press \"Send now\" to put VenueFlow's version back." : ""}</p>
                )}
                {l?.state === "nbi_cancelled" && live && (
                  <button type="button" disabled={busy} className={`${BTN_SM} mt-1.5`}
                    onClick={() => { setResult(null); sendAgain.mutate({ bookingId, linkId: l.id }); }}>
                    Send again
                  </button>
                )}
                {area.keepClear && l?.areaOpen === true && (
                  <div className="mt-1.5">
                    <Signal tone="amber" className="!whitespace-normal !text-[13px]">Still bookable online {area.clearWindow}: block it out in Now Book It</Signal>
                    <details className="mt-1 group">
                      <summary className="cursor-pointer min-h-[32px] pointer-coarse:min-h-[44px] inline-flex items-center text-[13px] font-semibold text-primary underline underline-offset-2">What to do</summary>
                      <p className="text-[13px] text-foreground whitespace-pre-line mt-1">{area.whatToDo}</p>
                    </details>
                  </div>
                )}
                {area.keepClear && l?.areaOpen === false && (
                  <p className="text-[12.5px] mt-1" style={{ color: SIG.green }}>Closed to online bookings {area.clearWindow}.</p>
                )}
                {area.keepClear && l?.state === "live" && l.areaOpen == null && (
                  <p className="text-[12.5px] mt-1 text-muted-foreground">Keep clear: not checked yet.</p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* Not said twice when it is also the thing to fix. */}
      {plan && (plan.areas.length === 0 || plan.kind !== "send") && !plan.problems.includes(plan.message) && (
        <p className="font-sans text-[13px] text-foreground">{plan.message}</p>
      )}
      {plan && plan.problems.length > 0 && (
        <ul className="m-0 mt-2 pl-4 list-disc font-sans text-[13px]" style={{ color: SIG.amber }} aria-label="To fix">
          {plan.problems.map(p => <li key={p}>{p}</li>)}
        </ul>
      )}
      {plan?.held && live && (
        <p className="font-sans text-[13px] mt-1 font-semibold" style={{ color: SIG.amber }}>VenueFlow isn't changing this event's Now Book It bookings until this is fixed.</p>
      )}
      {plan && plan.warnings.length > 0 && (
        <ul className="m-0 mt-2 pl-4 list-disc font-sans text-[12.5px] text-muted-foreground" aria-label="Notes">
          {plan.warnings.map(w => <li key={w}>{w}</li>)}
        </ul>
      )}
      {data.pos && <NbiPosEventFields bookingId={bookingId} pos={data.pos} onSaved={refresh} />}
      {others.length > 0 && (
        <ul className="m-0 mt-2 p-0 list-none font-sans text-[12.5px] text-muted-foreground" aria-label="Other Now Book It bookings">
          {others.map(l => (
            <li key={l.id}>
              {l.otherConnection
                ? `${l.sectionName}: sent to a different Now Book It venue or system before${l.bookingRef ? ` (ref ${l.bookingRef})` : ""}. VenueFlow leaves it alone.`
                : `${l.sectionName}: in Now Book It${l.bookingRef ? ` (ref ${l.bookingRef})` : ""}, left as it is.${l.lastError && live ? ` ${l.lastError}` : ""}`}
            </li>
          ))}
        </ul>
      )}
      {cancelledInNbi.filter(l => !planKeys.has(l.linkKey)).length > 0 && live && (
        <p className="font-sans text-[12.5px] mt-2 text-muted-foreground">A booking for this event was cancelled in Now Book It.</p>
      )}

      <div className="flex flex-wrap gap-2 mt-3">
        <button type="button" disabled={busy} className={BTN_SM} aria-describedby={`${uid}-check-help`}
          onClick={() => { setResult(null); check.mutate({ bookingId }); }}>
          {check.isPending ? "Checking…" : "Check with Now Book It"}
        </button>
        {live && (
          <button type="button" disabled={busy} className={BTN_SM}
            onClick={() => { setResult(null); sendNow.mutate({ bookingId }); }}>
            {sendNow.isPending ? "Sending…" : "Send now"}
          </button>
        )}
      </div>
      <p id={`${uid}-check-help`} className="font-sans text-[12px] text-muted-foreground mt-1">
        {live && data.pos
          ? "Check shows what sending would do, without changing anything in Now Book It. Send now sends any change straight away."
          : live
          ? "Check asks Now Book It how this event stands, including whether its keep-clear areas can still be booked online. It never changes anything in Now Book It. Send now sends any change straight away."
          : "Check asks Now Book It whether there's room, without sending anything."}
      </p>

      <div ref={resultRef} tabIndex={-1} role="status" aria-live="polite" className="focus:outline-none mt-2">
        {result && (
          <div className="font-sans text-[13px] rounded-[6px] border-[1.5px] px-3 py-2"
            style={result.ok ? { borderColor: "#cfe0d4", background: "#eef6f0" } : { borderColor: "#e9d7b3", background: "#f7efdd" }}>
            <p className="m-0 font-semibold" style={{ color: result.ok ? SIG.green : SIG.amber }}>{result.text}</p>
            {result.lines.length > 0 && (
              <ul className="m-0 mt-1 pl-4 list-disc text-foreground">
                {result.lines.map((l, i) => <li key={i}>{l.summary}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>

      {data.log.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer min-h-[32px] pointer-coarse:min-h-[44px] inline-flex items-center font-sans text-[13px] font-semibold text-primary">Recent activity</summary>
          <ul className="m-0 mt-1 p-0 list-none font-sans text-[12.5px] space-y-1">
            {data.log.map(r => (
              <li key={r.id}>
                <span className="text-muted-foreground tabular-nums">{new Date(r.at).toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
                {" · "}{r.preview ? "Preview: " : ""}{r.summary}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

type PosFields = { notes: string; tableIds: string[] | null; sections: { sectionId: string; sectionName: string; tables: { id: string; name: string; capacity: number | null }[] }[] };

/** POS key (the Function Tracker way): notes that appear on this event's
 *  Now Book It booking, and tables for this event only. */
function NbiPosEventFields({ bookingId, pos, onSaved }: { bookingId: number; pos: PosFields; onSaved: () => void }) {
  const uid = useId();
  const [notes, setNotes] = useState(pos.notes);
  const [own, setOwn] = useState(pos.tableIds !== null);
  const [tables, setTables] = useState<string[]>(pos.tableIds ?? []);
  useEffect(() => { setNotes(pos.notes); setOwn(pos.tableIds !== null); setTables(pos.tableIds ?? []); }, [pos.notes, JSON.stringify(pos.tableIds)]);
  const save = trpc.nbi.setEventNbi.useMutation({
    onSuccess: () => { toast.success("Saved. Now Book It is updated with it."); onSaved(); },
    onError: (e) => toast.error(e.message || "Couldn't save. Try again."),
  });
  const dirty = notes !== pos.notes || own !== (pos.tableIds !== null) || (own && JSON.stringify([...tables].sort()) !== JSON.stringify([...(pos.tableIds ?? [])].sort()));
  const onSave = () => {
    if (own && tables.length === 0) { toast.error("Pick at least one table, or use its spaces' tables."); return; }
    save.mutate({ bookingId, notes: notes.trim() ? notes : null, tableIds: own ? tables : null });
  };
  return (
    <div className="mt-3 pt-3 border-t border-border space-y-2 font-sans">
      <div>
        <label htmlFor={`${uid}-notes`} className="block text-[13px] font-semibold text-foreground">Now Book It notes</label>
        <textarea id={`${uid}-notes`} value={notes} onChange={e => setNotes(e.target.value)} maxLength={600} rows={2}
          aria-describedby={`${uid}-notes-help`}
          className="mt-1 w-full min-h-[44px] rounded-[6px] border border-border bg-background px-2.5 py-2 text-[13px] text-foreground" />
        <p id={`${uid}-notes-help`} className="text-[12px] text-muted-foreground">Shown on the booking in Now Book It, for the floor team.</p>
      </div>
      <fieldset className="min-w-0">
        <legend className="text-[13px] font-semibold text-foreground">Tables</legend>
        <label className="flex items-center gap-2 min-h-[44px] text-[13px] cursor-pointer">
          <input type="radio" name={`${uid}-tables`} checked={!own} onChange={() => setOwn(false)} className="w-4 h-4" />
          Its spaces&rsquo; tables (Settings → Integrations → Now Book It)
        </label>
        <label className="flex items-center gap-2 min-h-[44px] text-[13px] cursor-pointer">
          <input type="radio" name={`${uid}-tables`} checked={own} onChange={() => setOwn(true)} className="w-4 h-4" />
          Choose tables for this event
        </label>
        {own && (pos.sections.length === 0 ? (
          <p className="text-[12.5px] text-muted-foreground">No tables yet: refresh the areas in Settings → Integrations → Now Book It.</p>
        ) : pos.sections.map(sec => (
          <div key={sec.sectionId} className="mt-1">
            <p className="text-[12.5px] font-semibold text-muted-foreground m-0">{sec.sectionName}</p>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-x-2">
              {sec.tables.map(t => (
                <label key={t.id} className="flex items-center gap-2 min-h-[44px] text-[13px] cursor-pointer">
                  <input type="checkbox" checked={tables.includes(t.id)} className="w-4 h-4"
                    onChange={e => setTables(cur => e.target.checked ? [...new Set([...cur, t.id])] : cur.filter(x => x !== t.id))} />
                  {t.name}
                </label>
              ))}
            </div>
          </div>
        )))}
      </fieldset>
      <button type="button" disabled={!dirty || save.isPending} onClick={onSave} className={BTN_SM}>
        {save.isPending ? "Saving…" : "Save notes and tables"}
      </button>
    </div>
  );
}
