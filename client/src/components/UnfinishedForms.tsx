import React from "react";
import { Phone, Mail, X, ChevronDown, ChevronUp } from "lucide-react";
import type { ListCtx, ListRow } from "@shared/enquiryFilters";

/**
 * Under Needs reply: people who started the website enquiry form, left a name
 * and contact details, but never sent it. Each gets its own row, newest first,
 * with Call, Email and Not interested (closes it as Lost), so they no longer
 * sit behind one grey line or get mixed in with the Open list.
 */

const SHOW_FIRST = 5;

function startedAgo(ms: number, nowMs: number): string {
  const mins = Math.max(0, Math.round((nowMs - ms) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 14) return `${days} day${days === 1 ? "" : "s"} ago`;
  const weeks = Math.round(days / 7);
  return `${weeks} weeks ago`;
}

function startedAt(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-NZ", {
    timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true,
  }).format(new Date(ms));
}

const nameOf = (l: any) => [l.firstName, l.lastName].filter(Boolean).join(" ").trim() || l.email || "Someone";

export default function UnfinishedForms({ rows, ctx, venueName, onOpen, onDismiss, dismissingIds }: {
  /** Every enquiry; this picks out the open, unfinished ones. */
  rows: readonly ListRow[];
  ctx: ListCtx;
  venueName: string;
  onOpen: (lead: any) => void;
  /** Not interested: close these as Lost. */
  onDismiss?: (ids: number[]) => void;
  dismissingIds?: ReadonlySet<number>;
}) {
  const [showAll, setShowAll] = React.useState(false);
  const headingId = React.useId();
  const partial = React.useMemo(() => {
    const at = (r: ListRow) => { const t = new Date(r.lead.createdAt as any).getTime(); return Number.isFinite(t) ? t : 0; };
    return rows.filter(r => r.signal.kind === "partial").sort((a, b) => at(b) - at(a)).map(r => ({ row: r, at: at(r) }));
  }, [rows]);
  if (partial.length === 0) return null;
  const shown = showAll ? partial : partial.slice(0, SHOW_FIRST);
  const hidden = partial.length - shown.length;
  const subject = encodeURIComponent(`Your enquiry at ${venueName || "the venue"}`);

  return (
    <section aria-labelledby={headingId} className="mt-5">
      <div className="flex items-baseline justify-between gap-3 flex-wrap mb-2">
        <h3 id={headingId} className="font-sans text-[11px] font-extrabold uppercase tracking-[0.16em] text-foreground m-0">
          Started the form, didn't send <span className="ml-1 text-muted-foreground">{partial.length}</span>
        </h3>
        <p className="font-sans text-[13px] text-muted-foreground m-0">
          They left their details but no event details. Worth a quick call or email while they're keen.
        </p>
      </div>
      <ul className="rounded-[7px] border border-border bg-card [overflow:clip] list-none m-0 p-0">
        {shown.map(({ row, at }, i) => {
          const l: any = row.lead;
          const name = nameOf(l);
          const busy = dismissingIds?.has(l.id);
          const btn = "inline-flex items-center gap-1.5 h-8 px-2.5 rounded-[5px] font-sans text-[12px] font-bold border-[1.5px] whitespace-nowrap";
          return (
            <li key={l.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 pl-[15px] pr-3 py-2.5 ${i > 0 ? "border-t border-border" : ""} ${busy ? "opacity-50" : ""}`}>
              <div className="min-w-[180px] flex-1">
                <button type="button" onClick={() => onOpen(l)}
                  className="font-sans text-[14px] font-bold text-foreground hover:text-primary hover:underline underline-offset-[3px] text-left">
                  {name}
                </button>
                {l.company && <span className="font-sans text-[13px] text-muted-foreground"> · {l.company}</span>}
                <div className="font-sans text-[12px] text-muted-foreground">
                  Started {at ? <><span className="font-semibold text-foreground">{startedAgo(at, ctx.nowMs)}</span> · {startedAt(at, ctx.tz)}</> : "—"}
                </div>
              </div>
              <div className="min-w-0 flex-1 font-sans text-[13px] text-foreground">
                {l.email && <div className="truncate">{l.email}</div>}
                {l.phone && <div className="text-muted-foreground tabular-nums">{l.phone}</div>}
              </div>
              {/* A fixed width, so the columns line up whether or not there's a phone to call. */}
              <div className="flex items-center justify-end gap-1.5 flex-wrap sm:flex-nowrap sm:w-[310px]">
                {l.phone && (
                  <a href={`tel:${String(l.phone).replace(/[^\d+]/g, "")}`} aria-label={`Call ${name}`}
                    className={`${btn} border-input bg-card text-foreground hover:border-primary`}>
                    <Phone className="w-3.5 h-3.5" aria-hidden="true" />Call
                  </a>
                )}
                {l.email && (
                  <a href={`mailto:${l.email}?subject=${subject}`} aria-label={`Email ${name}`}
                    className={`${btn} border-primary bg-primary text-primary-foreground`}>
                    <Mail className="w-3.5 h-3.5" aria-hidden="true" />Email
                  </a>
                )}
                {onDismiss && (
                  <button type="button" disabled={busy} onClick={() => onDismiss([l.id])} aria-label={`Not interested: close ${name} as Lost`}
                    title="Close as Lost"
                    className={`${btn} border-transparent text-muted-foreground hover:text-foreground disabled:cursor-wait`}>
                    <X className="w-3.5 h-3.5" aria-hidden="true" />Not interested
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {(hidden > 0 || showAll) && partial.length > SHOW_FIRST && (
        <button type="button" onClick={() => setShowAll(v => !v)} aria-expanded={showAll}
          className="mt-2 inline-flex items-center gap-1 font-sans text-[13px] font-bold text-primary underline underline-offset-[3px]">
          {showAll ? <>Show fewer <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" /></> : <>Show all {partial.length} <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" /></>}
        </button>
      )}
    </section>
  );
}
