import { useId } from "react";
import { Link } from "wouter";
import { RefreshCw } from "lucide-react";
import { trpc } from "@/lib/trpc";

/**
 * Settings → Integrations → Now Book It → the latest 50 lines of what
 * VenueFlow sent to Now Book It, or in Preview only what it would have sent.
 * No client names, emails or phones: each line links to its event.
 */

const BTN = "inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 font-bebas tracking-widest text-xs rounded disabled:opacity-50";

const OUTCOME: Record<string, { text: string; cls: string }> = {
  ok: { text: "Done", cls: "bg-green-100 text-green-900" },
  would: { text: "Preview", cls: "bg-blue-100 text-blue-900" },
  failed: { text: "Not done", cls: "bg-amber-100 text-amber-950" },
  info: { text: "Note", cls: "bg-stone-200 text-ink" },
};

export default function NbiSyncLog() {
  const uid = useId();
  const { data, isLoading, isError, refetch, isFetching } = trpc.nbi.syncLog.useQuery(undefined, { refetchInterval: 30_000 });
  return (
    <section aria-labelledby={`${uid}-h`} className="border-t border-gold/20 pt-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${uid}-h`} className="font-cormorant text-lg font-semibold text-ink">What VenueFlow sent</h3>
        <button type="button" onClick={() => refetch()} disabled={isFetching}
          className={`${BTN} border border-gold/50 text-ink hover:bg-gold/10`}>
          <RefreshCw className={`w-4 h-4 ${isFetching ? "animate-spin motion-reduce:animate-none" : ""}`} aria-hidden="true" />
          {isFetching ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <p className="font-dm text-[12px] text-ink/70 max-w-prose">
        The latest 50 things VenueFlow did with Now Book It. While Preview only is on, lines marked "Preview" say what VenueFlow would have done; nothing was sent.
      </p>
      {isLoading ? (
        <p className="font-dm text-[13px] text-ink/70">Loading…</p>
      ) : isError ? (
        <p className="font-dm text-[13px] text-red-700">Couldn't load the log. Try Refresh.</p>
      ) : !data || data.length === 0 ? (
        <p className="font-dm text-[13px] text-ink/70">Nothing yet. Lines appear here when an event that goes to Now Book It changes, or when you check or send events.</p>
      ) : (
        <ol className="m-0 p-0 list-none divide-y divide-gold/20 border border-gold/30 rounded bg-white/60" aria-label="Latest Now Book It activity, newest first">
          {data.map(r => {
            const o = OUTCOME[r.outcome] ?? OUTCOME.info;
            return (
              <li key={r.id} className="px-3 py-2 font-dm text-[13px] text-ink flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3 min-w-0">
                <span className="flex items-center gap-2 flex-shrink-0 sm:w-[11.5rem]">
                  <span className="text-[12px] text-ink/70 tabular-nums">{new Date(r.at).toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
                  <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded ${o.cls}`}>{r.preview && r.outcome !== "would" ? "Preview" : o.text}</span>
                </span>
                <span className="min-w-0 break-words flex-1">{r.summary}</span>
                {r.bookingId ? (
                  <Link href={`/event/${r.bookingId}`} className="flex-shrink-0 inline-flex items-center min-h-[44px] sm:min-h-0 text-[12px] text-forest underline underline-offset-2">
                    Open event<span className="sr-only"> {r.bookingId}</span>
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
