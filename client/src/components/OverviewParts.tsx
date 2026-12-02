import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { ArrowRight, Check } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { daysAwayLabel, UPCOMING_DAYS, NEEDS_GROUP_CAP, TASKS_CARD_ROWS, needLane, type EnquiryNeeds } from "@shared/needsToday";
import { LANE_INK, LANE_MARK, type Lane } from "@shared/enquiryLane";
import { statusPalette } from "@shared/statusPalette";
import { dayLabel, hhmmLabel } from "@/lib/overviewDates";
import { rowOf, type UpcomingEventRow } from "@/components/TodayPanel";
import { FOLLOW_UP_CHANGED_EVENT } from "@/components/taskParts";
import { useFocusKeeper } from "@/hooks/useFocusKeeper";

/**
 * The redesigned Overview: a summary strip, one "Needs you today" list of
 * signal rows (most urgent first, one action each), the next seven days, and a
 * Today card. Every number and row comes from the queries the Overview already
 * used (dashboard.stats, dashboard.needsAttention, dashboard.upcoming,
 * bookings.clashes, runsheets.startTimeMismatches), and the enquiries in it
 * are the Enquiries list's own rows (shared/enquiryFilters.ts), so they are
 * the same people, counted the same way, as the badge and the list's tabs.
 *
 * The signal colours are the Enquiries list's lane colours
 * (shared/enquiryLane.ts): red is late or wrong, amber is waiting on you,
 * blue is new. An event's colour is the venue's own status colour
 * (shared/statusPalette.ts), as on the Calendar and the status pills.
 */

type Tone = "red" | "amber" | "blue" | "green" | "muted";
/** Dot colour (3:1 or more) and text colour (4.5:1 or more) for each tone. */
const MARK: Record<Tone, string> = { red: LANE_MARK.red, amber: LANE_MARK.amber, blue: LANE_MARK.blue, green: LANE_MARK.green, muted: "#6b7078" };
const FG: Record<Tone, string> = { red: LANE_INK.red, amber: LANE_INK.amber, blue: LANE_INK.blue, green: LANE_INK.green, muted: "#6b7078" };

/** The Overview tone for an Enquiries lane. */
const LANE_TONE: Record<Lane, Tone> = { red: "red", amber: "amber", blue: "blue", green: "green", grey: "muted", calm: "muted" };

/** An event's colours: red when it is double-booked, else its status colour. */
type EventColour = { mark: string; ink: string; clash: boolean };
function eventColour(e: UpcomingEventRow, statusColour?: (status: string) => string | null | undefined): EventColour {
  if (e._type === "booking" && (e.row as any).clashFlaggedAt) return { mark: MARK.red, ink: FG.red, clash: true };
  const pal = statusPalette(statusColour?.(rowOf(e).status ?? "confirmed"));
  return { mark: pal.outline, ink: pal.ink, clash: false };
}

// 32px buttons for a mouse, 44px on a touch screen.
const btn = "inline-flex items-center justify-center gap-1.5 h-8 pointer-coarse:h-11 px-2.5 rounded-[6px] border-[1.5px] font-sans text-[12.5px] font-semibold whitespace-nowrap transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const btnOutline = `${btn} border-input bg-card text-foreground hover:border-primary`;
const btnPrimary = `${btn} border-primary bg-primary text-primary-foreground hover:brightness-110`;
const linkBtn = "inline-flex items-center gap-1 font-sans text-[13px] font-semibold text-primary hover:underline min-h-[32px] pointer-coarse:min-h-[44px]";

/** Section head: tracked caps title, a 1.5px hairline that fills the row, meta at right. */
/** Overview words for Now Book It alerts (server/nbi/alerts.ts). */
const NBI_SIGNALS: Record<string, string> = {
  nbi_area_open: "Bookable online",
  nbi_conflict: "Not in Now Book It",
  nbi_move_failed: "Now Book It move",
  nbi_changed: "Changed in Now Book It",
  nbi_needs_mapping: "Now Book It to-do",
  nbi_auth: "Now Book It key",
  nbi_cancel_by_hand: "Cancel in Now Book It",
};

export function OvHead({ title, meta, action, as: H = "h2" }: { title: string; meta?: React.ReactNode; action?: React.ReactNode; as?: "h2" | "h3" }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
      <H className="m-0 font-sans text-[12px] font-extrabold uppercase tracking-[0.2em] text-primary whitespace-nowrap">{title}</H>
      <span aria-hidden className="h-[1.5px] flex-1 bg-input min-w-4" />
      {meta != null && <span className="font-sans text-[12px] text-muted-foreground whitespace-nowrap tabular-nums">{meta}</span>}
      {action}
    </div>
  );
}

/** 7px dot + bold label in the signal colour (or the given colours). */
export function Sig({ tone, colour, children }: { tone?: Tone; colour?: { mark: string; ink: string }; children: React.ReactNode }) {
  const c = colour ?? { mark: MARK[tone ?? "muted"], ink: FG[tone ?? "muted"] };
  return (
    <span className="inline-flex items-center gap-1.5 font-sans text-[13px] font-bold whitespace-nowrap min-w-0" style={{ color: c.ink }}>
      <span aria-hidden className="vf-swatch w-[7px] h-[7px] rounded-full flex-shrink-0" style={{ background: c.mark }} />
      <span className="truncate">{children}</span>
    </span>
  );
}

function initialsOf(name: string): string {
  const parts = name.replace(/&/g, " ").split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

// ── Summary strip ────────────────────────────────────────────────────────────

export interface SummaryTile {
  id: string;
  label: string;
  value: React.ReactNode;
  note: string;
  noteTone?: Tone;
}

// Literal class names (Tailwind can't see computed ones): the last tile spans
// whatever is left of its row so no empty cell shows.
const SPAN2 = ["col-span-2", "col-span-1"];
const SPAN3 = ["md:col-span-3", "md:col-span-2", "md:col-span-1"];

/**
 * One bordered row of tiles; the last is inverted (primary). Each opens what it
 * counted. A little tighter on a phone, so the Tasks card under it starts on
 * the first screen.
 */
export function OverviewSummaryStrip({ tiles, onTile, label = "Summary" }: { tiles: SummaryTile[]; onTile: (id: string) => void; label?: string }) {
  if (tiles.length === 0) return null;
  const n = tiles.length;
  return (
    <section aria-label={label}
      className="grid grid-cols-2 md:grid-cols-3 xl:grid-flow-col xl:auto-cols-fr xl:grid-cols-none gap-[1.5px] rounded-[8px] border-[1.5px] border-input bg-[#ececed] overflow-hidden">
      {tiles.map((t, i) => {
        const inv = i === n - 1;
        const span = inv ? `${SPAN2[(n - 1) % 2]} ${SPAN3[(n - 1) % 3]} xl:col-span-1` : "";
        return (
          // Named by what it shows (label, number, note), so the name is the visible words.
          <button key={t.id} type="button" onClick={() => onTile(t.id)}
            className={`text-left px-4 md:px-[18px] py-2 md:py-3.5 flex flex-col gap-0.5 md:gap-1 min-w-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-primary ${span} ${inv ? "bg-primary text-primary-foreground hover:brightness-110 focus-visible:outline-white" : "bg-card text-foreground hover:bg-accent/60"}`}>
            <span className={`font-sans text-[10px] font-extrabold uppercase tracking-[0.16em] ${inv ? "text-primary-foreground/80" : "text-muted-foreground"}`}>{t.label}<span className="sr-only">:</span></span>
            <span className="font-sans text-[22px] md:text-[26px] leading-tight font-semibold tabular-nums">{t.value}<span className="sr-only">,</span></span>
            <span className={`font-sans text-[12px] font-semibold ${inv ? "text-primary-foreground/80" : ""}`}
              style={inv ? undefined : { color: t.noteTone ? FG[t.noteTone] : "var(--muted-foreground)" }}>{t.note}</span>
          </button>
        );
      })}
    </section>
  );
}

// ── Tasks ────────────────────────────────────────────────────────────────────

export interface OverviewTasksProps {
  onOpenLead: (leadId: number) => void;
  onOpenBooking: (bookingId: number) => void;
  /** The Tasks tab. */
  onAllTasks: () => void;
  /** The Tasks tab's Overdue filter (past the 50 this card is sent). */
  onOverdueTasks: () => void;
}

/**
 * A second Mark done this soon after one is taken for the same press: the row
 * that was ticked has gone and the next one has slid under the pointer (a
 * double-click, a double tap, a held Enter). A deliberate next tick waits a
 * moment longer.
 */
const TICK_GAP_MS = 500;

// The rows switch from the narrow layout (what and when, then Done on the
// right) to four columns (signal | task | date | Mark done) by the card's own
// width (@min-[600px], a container query), not the screen's: beside the Today
// panel on a 1024-1200px screen the card is narrower than on a big phone.
// Needs you today does the same. (Literal class names: Tailwind can't see
// computed ones.)

/**
 * The Overview's Tasks card: every overdue task, most overdue first, then the
 * ones due today, each with who it is for, who it's assigned to and Mark done.
 * Its overdue count is the Overdue Tasks tile's and the Tasks tab's Overdue
 * filter's (one test: shared/taskFields.ts isTaskOverdue). It sits first in
 * the Overview's main column, straight under the summary strip, and can't be
 * hidden.
 */
export function OverviewTasks(p: OverviewTasksProps) {
  const utils = trpc.useUtils();
  // Refetched on every visit and focus, as dashboard.stats (the tile and the
  // Tasks badge) is, so the heading doesn't lag behind them.
  const { data, isError, isFetching, dataUpdatedAt, refetch } = trpc.dashboard.needsAttention.useQuery(undefined, { staleTime: 0, refetchOnWindowFocus: true });
  // Ticked off here: null while it saves, then the time the server said done.
  // It stays hidden until a fetch made after that (one that started before the
  // tick can't bring it back); from then the server's list decides, so a task
  // re-opened somewhere else comes back.
  const [ticked, setTicked] = useState<ReadonlyMap<number, number | null>>(() => new Map());
  const [expanded, setExpanded] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const allRef = useRef<HTMLButtonElement>(null);
  const lastTickAt = useRef(-Infinity);
  useFocusKeeper(listRef, allRef);

  type Item = NonNullable<typeof data>["tasks"]["overdue"][number];
  const byId = useRef(new Map<number, Item>());
  const tick = (id: number, at: number | null | undefined) => setTicked(prev => {
    const n = new Map(prev);
    if (at === undefined) n.delete(id); else n.set(id, at);
    return n;
  });
  const isTicked = (id: number) => {
    const at = ticked.get(id);
    return at !== undefined && (at === null || dataUpdatedAt <= at);
  };
  // Forget the ticks a later fetch has settled.
  useEffect(() => {
    setTicked(prev => {
      const n = new Map(prev);
      for (const [id, at] of prev) if (at !== null && dataUpdatedAt > at) n.delete(id);
      return n.size === prev.size ? prev : n;
    });
  }, [dataUpdatedAt]);

  // Everything that counts or lists tasks: this card, the tile and the Tasks
  // badge (dashboard.stats), the Tasks tab, and the enquiries (a follow-up
  // task is its enquiry's follow-up date).
  const refresh = () => {
    void utils.dashboard.needsAttention.invalidate();
    void utils.dashboard.stats.invalidate();
    void utils.tasks.list.invalidate();
    void utils.leads.list.invalidate();
  };
  const complete = trpc.tasks.complete.useMutation({
    onSuccess: (_r, vars) => {
      // Before the refetch below, so that fetch is the one that settles it.
      tick(vars.id, vars.completed ? Date.now() : undefined);
      refresh();
      const t = byId.current.get(vars.id);
      if (t?.source === "follow_up" && t.leadId != null) {
        window.dispatchEvent(new CustomEvent(FOLLOW_UP_CHANGED_EVENT, {
          detail: { leadId: t.leadId, followUpDate: vars.completed ? null : t.dueDate },
        }));
      }
      if (vars.completed) {
        toast.success("Task done", {
          description: t?.title, duration: 8000,
          action: { label: "Undo", onClick: () => complete.mutate({ id: vars.id, completed: false }) },
        });
      } else {
        toast.success("Task re-opened");
      }
    },
    onError: (e, vars) => {
      if (vars.completed) tick(vars.id, undefined);
      toast.error(e.message || "Couldn't update the task — please try again.");
    },
  });
  const markDone = (t: Item) => {
    const now = performance.now();
    if (now - lastTickAt.current < TICK_GAP_MS) return;
    lastTickAt.current = now;
    tick(t.id, null);
    complete.mutate({ id: t.id, completed: true });
  };

  // Try again: the button goes once the tasks load, so focus moves to the
  // card's heading rather than dropping to the top of the page.
  const retried = useRef<{ el: HTMLElement; fetching: boolean } | null>(null);
  const retry = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (isFetching) return;
    retried.current = { el: e.currentTarget, fetching: false };
    void refetch();
  };
  useLayoutEffect(() => {
    const r = retried.current;
    if (!r) return;
    if (isFetching) { r.fetching = true; return; }
    if (!r.fetching) return;
    retried.current = null;
    if (r.el.isConnected) return; // still failing: focus stays on Try again
    const a = document.activeElement;
    if (a && a !== document.body) return;
    const h = sectionRef.current?.querySelector<HTMLElement>("h2");
    if (h) { h.tabIndex = -1; h.focus(); }
  });

  const overdue = (data?.tasks.overdue ?? []).filter(t => !isTicked(t.id));
  const today = (data?.tasks.today ?? []).filter(t => !isTicked(t.id));
  for (const t of [...overdue, ...today]) byId.current.set(t.id, t);
  // The counts drop at once with a tick, as the rows do.
  const overdueCount = data ? Math.max(0, data.tasks.total - (data.tasks.overdue.length - overdue.length)) : 0;
  const todayCount = data ? Math.max(0, data.tasks.todayTotal - (data.tasks.today.length - today.length)) : 0;
  const rows = [...overdue.map(t => ({ t, late: true })), ...today.map(t => ({ t, late: false }))];
  const shown = expanded ? rows : rows.slice(0, TASKS_CARD_ROWS);
  const hidden = rows.length - shown.length;
  // Past the 50 of each the card is sent: they live on the Tasks tab.
  const unsentOverdue = data ? Math.max(0, overdueCount - overdue.length) : 0;
  const unsentToday = data ? Math.max(0, todayCount - today.length) : 0;

  const meta = data && (overdueCount > 0 || todayCount > 0) ? (
    <>
      {overdueCount > 0 && <span style={{ color: FG.red }} className="font-bold">{overdueCount} overdue</span>}
      {overdueCount > 0 && todayCount > 0 && " · "}
      {todayCount > 0 && <span style={{ color: FG.amber }} className="font-bold">{todayCount} due today</span>}
    </>
  ) : undefined;

  const tryAgain = (
    // Not `disabled` while it loads: that would drop focus to the page.
    <button type="button" className={`${linkBtn} aria-disabled:opacity-60`} aria-disabled={isFetching || undefined} onClick={retry}>Try again</button>
  );
  const links = (hidden > 0 || (expanded && rows.length > TASKS_CARD_ROWS) || unsentOverdue > 0 || unsentToday > 0) ? (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {(hidden > 0 || (expanded && rows.length > TASKS_CARD_ROWS)) && (
        <button type="button" aria-expanded={expanded} aria-controls="ov-tasks-list" onClick={() => setExpanded(v => !v)} className={linkBtn}>
          {expanded ? "Show fewer" : `Show ${hidden} more`}
        </button>
      )}
      {unsentOverdue > 0 && (
        <button type="button" onClick={p.onOverdueTasks} className={linkBtn}>+{unsentOverdue} more overdue in Tasks<ArrowRight className="w-3.5 h-3.5" aria-hidden /></button>
      )}
      {unsentToday > 0 && (
        <button type="button" onClick={p.onAllTasks} className={linkBtn}>+{unsentToday} more due today in Tasks<ArrowRight className="w-3.5 h-3.5" aria-hidden /></button>
      )}
    </div>
  ) : null;

  return (
    <section ref={sectionRef} aria-label="Tasks" className="@container flex flex-col gap-2 min-w-0">
      <OvHead title="Tasks" meta={meta}
        // 44px to tap on a touch screen, without making the heading 44px tall.
        action={<button ref={allRef} type="button" onClick={p.onAllTasks} className={`${linkBtn} whitespace-nowrap pointer-coarse:-my-2.5`}>All tasks</button>} />
      {!data ? (
        isError ? (
          <p role="status" className="font-sans text-[13px] text-muted-foreground m-0 py-1 flex flex-wrap items-center gap-x-2">
            Couldn't load your tasks.{tryAgain}
          </p>
        ) : (
          <p className="font-sans text-[13px] text-muted-foreground m-0 py-2">Loading…</p>
        )
      ) : rows.length === 0 && !links ? (
        <div className="rounded-[8px] border-[1.5px] border-border bg-card px-4 py-3.5">
          <p className="font-sans text-[13px] text-muted-foreground m-0">No tasks due today.</p>
        </div>
      ) : (<>
        {rows.length > 0 && (
          <ul ref={listRef} id="ov-tasks-list" className="flex flex-col gap-2 m-0 p-0 list-none">
            {shown.map(({ t, late }) => <OverviewTaskRow key={t.id} t={t} late={late} todayKey={data.todayKey} onOpenLead={p.onOpenLead} onOpenBooking={p.onOpenBooking} onDone={() => markDone(t)} />)}
          </ul>
        )}
        {links}
      </>)}
      {data && isError && (
        <p role="status" className="font-sans text-[12px] text-muted-foreground m-0 flex flex-wrap items-center gap-x-2">
          Couldn't refresh your tasks.{tryAgain}
        </p>
      )}
    </section>
  );
}

type TaskRowItem = {
  id: number; title: string; daysOverdue: number; dueDay: string; dueTime: string | null;
  priority: string; assignedTo: string | null; leadId: number | null; bookingId: number | null; linkedName: string | null;
};

// An inline link in a line of text: 44px to tap on a touch screen without
// making the line taller (the padding reaches over the lines around it).
const inlineLink = "underline underline-offset-2 hover:text-foreground focus-visible:text-foreground text-left [overflow-wrap:anywhere] pointer-coarse:py-[14px] pointer-coarse:-my-[14px]";

function OverviewTaskRow({ t, late, todayKey, onOpenLead, onOpenBooking, onDone }: {
  t: TaskRowItem; late: boolean; todayKey: string;
  onOpenLead: (leadId: number) => void; onOpenBooking: (bookingId: number) => void; onDone: () => void;
}) {
  const time = t.dueTime ? hhmmLabel(t.dueTime) : "";
  const open = t.linkedName && (t.bookingId != null || t.leadId != null)
    ? () => (t.bookingId != null ? onOpenBooking(t.bookingId) : onOpenLead(t.leadId!)) : null;
  // "Follow up with Kiri Testwell", "Reply to enquiry — Kiri Testwell": the
  // name in the title is the link, so it isn't said twice. Otherwise "For …".
  const at = open ? t.title.toLowerCase().lastIndexOf(t.linkedName!.toLowerCase()) : -1;
  const link = (label: string) => <button type="button" onClick={open!} className={inlineLink}>{label}</button>;
  const title = at >= 0
    ? <>{t.title.slice(0, at)}{link(t.title.slice(at, at + t.linkedName!.length))}{t.title.slice(at + t.linkedName!.length)}</>
    : t.title;
  const bits = [
    open && at < 0 ? <>For {link(t.linkedName!)}</> : null,
    t.assignedTo ? <>Assigned to {t.assignedTo}</> : null,
    t.priority === "high" ? <>High priority</> : null,
  ].filter(Boolean);
  const day = dayLabel(t.dueDay, todayKey);
  return (
    // Narrow: what and when on the left, Done on the right. Wide: signal |
    // task | date | Mark done, as Needs you today.
    <li className="rounded-[8px] border-[1.5px] border-border bg-card px-4 py-1.5 grid items-center gap-x-3 gap-y-0.5 grid-cols-[minmax(0,1fr)_auto] @min-[600px]:py-[11px] @min-[600px]:gap-x-3.5 @min-[600px]:gap-y-0 @min-[600px]:grid-cols-[150px_minmax(0,1fr)_96px_auto]">
      <div className="col-start-1 row-start-1 @min-[600px]:col-auto @min-[600px]:row-auto flex flex-wrap @min-[600px]:flex-col gap-x-2 gap-y-[3px] min-w-0 items-baseline @min-[600px]:items-start">
        <Sig tone={late ? "red" : "amber"}>{late ? "Overdue" : "Due today"}</Sig>
        {(late || time) && (
          <span className="font-sans text-[12px] text-muted-foreground tabular-nums">
            {late ? `${t.daysOverdue} day${t.daysOverdue !== 1 ? "s" : ""}` : time}
            {late && <span className="@min-[600px]:hidden"> · {day}</span>}
          </span>
        )}
      </div>
      <div className="col-start-1 row-start-2 @min-[600px]:col-auto @min-[600px]:row-auto min-w-0">
        <span className="block font-sans text-[14.5px] leading-snug font-semibold text-foreground break-words">{title}</span>
        {bits.length > 0 && (
          <div className="font-sans text-[12px] leading-4 text-muted-foreground flex flex-wrap items-center gap-x-1.5 min-w-0">
            {bits.map((b, i) => <span key={i} className="inline-flex items-center gap-x-1.5 min-w-0"><span className="min-w-0">{b}</span>{i < bits.length - 1 && <span aria-hidden>·</span>}</span>)}
          </div>
        )}
      </div>
      <span className="hidden @min-[600px]:block font-sans text-[13.5px] font-semibold text-foreground tabular-nums">
        {late ? day : "Today"}
      </span>
      <div className="col-start-2 row-start-1 row-span-2 @min-[600px]:col-auto @min-[600px]:row-auto @min-[600px]:row-span-1 flex justify-end">
        {/* data-refocus: after a tick, the keyboard lands on the next row's Mark done. */}
        <button type="button" data-refocus aria-label={`Mark done: ${t.title}`} onClick={onDone}
          // A held Enter would tick the row that slides into its place.
          onKeyDown={(e) => { if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault(); }}
          className={late ? btnPrimary : btnOutline}>
          <Check className="w-3.5 h-3.5" aria-hidden /><span className="@min-[600px]:hidden">Done</span><span className="hidden @min-[600px]:inline">Mark done</span>
        </button>
      </div>
    </li>
  );
}

// ── Needs you today ──────────────────────────────────────────────────────────

type Clash = {
  key: string; eventDate: string; spaceName: string | null; summary: string;
  a: { bookingId: number | null; name: string; kind: string };
  b: { bookingId: number | null; name: string; kind: string } | null;
};
type Mismatch = { runsheetId: number; firstName?: string | null; lastName?: string | null; title?: string | null; eventDate: any; bookingTime: string; runsheetTime: string | null };

export interface OverviewNeedsTodayProps {
  onOpenBooking: (bookingId: number) => void;
  onOpenLead: (leadId: number) => void;
  onOpenLink: (link: string) => void;
  onGoCalendarList: () => void;
  onGoTasksOverdue: () => void;
  onGoEnquiries: (view: "reply" | "followup") => void;
  onGoDeposits: () => void;
  /**
   * List the overdue tasks (the five most overdue, then "+N more overdue
   * tasks"). The Overview passes false: its Tasks card lists them all, right
   * above. The Calendar's panel keeps them. Default true.
   */
  showTasks?: boolean;
  /**
   * Enquiries waiting on you: the Enquiries list's own Needs reply and
   * Follow-up due rows (shared/needsToday.ts needsTodayEnquiries; a brand-new
   * enquiry only once it is time to chase it). Undefined until they load.
   */
  enquiries?: EnquiryNeeds;
  /** The enquiries couldn't be loaded: the card says so instead of waiting. */
  enquiriesError?: boolean;
  onRetryEnquiries?: () => void;
  /** Double-bookings kept over the clash warning (bookings.clashes). */
  clashes?: Clash[];
  onResolveClash: (bookingId: number) => void;
  resolvingClashId: number | null;
  /** Event vs run sheet start times that disagree (runsheets.startTimeMismatches). */
  mismatches?: Mismatch[];
  onAlignStartTime: (runsheetId: number, keep: "event" | "runsheet") => void;
  aligningRunsheetId: number | null;
  /** "Sat 28 Nov" for an event date. */
  fmtDay: (d: any) => string;
  /** "6:30 pm" for "18:30". */
  fmtTime: (hhmm: string | null) => string;
}

interface Row {
  key: string;
  tone: Tone;
  signal: string;
  signalSub?: string;
  name: React.ReactNode;
  initials: string;
  sub?: React.ReactNode;
  when?: string;
  action: React.ReactNode;
  /** Where it sorts, when not by its tone (TONE_RANK). */
  rank?: number;
}

const TONE_RANK: Record<Tone, number> = { red: 0, amber: 1, blue: 2, green: 3, muted: 4 };

/**
 * "Needs you today": every thing waiting on the venue in one list, most urgent
 * first (red, then amber), each row with the one action that moves it on. On
 * the Overview its tasks are in the Tasks card instead (showTasks false).
 */
export function OverviewNeedsToday(p: OverviewNeedsTodayProps) {
  const [, setLocation] = useLocation();
  const utils = trpc.useUtils();
  const { data, isError, refetch } = trpc.dashboard.needsAttention.useQuery(undefined, { staleTime: 15_000, refetchOnWindowFocus: true });
  const [doneIds, setDoneIds] = useState<Set<number>>(new Set());
  const complete = trpc.tasks.complete.useMutation({
    onSuccess: () => {
      void utils.dashboard.needsAttention.invalidate();
      void utils.dashboard.stats.invalidate();
      void utils.tasks.list.invalidate();
    },
    onError: (e, vars) => {
      setDoneIds(prev => { const n = new Set(prev); n.delete(vars.id); return n; });
      toast.error(e.message || "Couldn't complete that task");
    },
  });
  const markRead = trpc.notifications.markRead.useMutation({
    onSuccess: () => { void utils.notifications.unreadCount.invalidate(); void utils.notifications.list.invalidate(); void utils.dashboard.needsAttention.invalidate(); },
  });

  const rows: Row[] = [];
  const nameBtn = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className="max-w-full truncate text-left font-sans text-[14.5px] font-semibold text-foreground hover:underline focus-visible:underline min-h-6">{label}</button>
  );

  // Double-bookings — red.
  for (const pair of p.clashes ?? []) {
    const busy = p.resolvingClashId != null && p.resolvingClashId === pair.a.bookingId;
    const side = (x: NonNullable<Clash["b"]>) => x.bookingId
      ? <button type="button" onClick={() => setLocation(`/event/${x.bookingId}`)} className="font-sans text-[14.5px] font-semibold text-foreground hover:underline text-left min-h-6">{x.name}</button>
      : <span className="font-sans text-[14.5px] font-semibold text-foreground">{x.name} <span className="font-normal text-muted-foreground">({x.kind === "hold" ? "date on hold" : "enquiry"})</span></span>;
    rows.push({
      key: `clash-${pair.key}`, tone: "red", signal: pair.b ? "Double-booked" : "Clash flagged",
      signalSub: pair.spaceName ?? undefined,
      initials: initialsOf(pair.a.name),
      name: <span className="flex flex-wrap items-baseline gap-x-1.5 min-w-0">{side(pair.a)}{pair.b && <><span className="font-sans text-[12px] text-muted-foreground">and</span>{side(pair.b)}</>}</span>,
      sub: pair.b ? "Same date and space. Move one, or mark it resolved once it's sorted." : pair.summary,
      when: p.fmtDay(pair.eventDate),
      action: (
        <button type="button" disabled={busy} onClick={() => pair.a.bookingId && p.onResolveClash(pair.a.bookingId)} className={btnPrimary}>
          {busy ? "Saving…" : "Mark resolved"}
        </button>
      ),
    });
  }

  const showTasks = p.showTasks !== false;
  if (data && showTasks) {
    const { tasks } = data;
    // Overdue tasks — red.
    for (const t of tasks.items.filter(t => !doneIds.has(t.id))) {
      rows.push({
        key: `task-${t.id}`, tone: "red", signal: "Task overdue", signalSub: `${t.daysOverdue} day${t.daysOverdue !== 1 ? "s" : ""}`,
        initials: initialsOf(t.linkedName ?? t.title),
        name: <span className="block truncate font-sans text-[14.5px] font-semibold text-foreground">{t.title}</span>,
        sub: t.linkedName ? <>For <button type="button"
          onClick={() => (t.bookingId ? p.onOpenBooking(t.bookingId) : t.leadId ? p.onOpenLead(t.leadId) : undefined)}
          className="underline hover:text-foreground">{t.linkedName}</button></> : undefined,
        when: dayLabel(t.dueDay, data.todayKey),
        action: (
          <button type="button" aria-label={`Mark done: ${t.title}`} disabled={complete.isPending}
            onClick={() => { setDoneIds(prev => new Set(prev).add(t.id)); complete.mutate({ id: t.id, completed: true }); }}
            className={btnPrimary}>
            <Check className="w-3.5 h-3.5" aria-hidden />Mark done
          </button>
        ),
      });
    }
  }

  // Enquiries waiting on you, as the Enquiries list shows them: Needs reply
  // (a first reply once it is overdue, or the client wrote back), then
  // Follow-up due. Each keeps its lane colour and the words on its row. Each
  // group comes red rows first (needsTodayEnquiries), so the cap below never
  // hides a red row behind an amber one.
  const shownReply = (p.enquiries?.reply ?? []).slice(0, NEEDS_GROUP_CAP);
  const shownFollowup = (p.enquiries?.followup ?? []).slice(0, NEEDS_GROUP_CAP);
  for (const [group, list] of [["reply", shownReply], ["followup", shownFollowup]] as const) {
    for (const l of list) {
      // A brand-new enquiry listed for a reason its list row doesn't show (the
      // list shows it blue, "new") says why: red "Reply overdue" with how long
      // the first reply has waited, as it always was here, or its follow-up
      // date. A red lane (a date clash) keeps its own words.
      const tone = LANE_TONE[needLane(l)];
      const reply = group === "reply";
      rows.push({
        key: `lead-${l.leadId}`, tone,
        signal: l.due?.text ?? l.text, signalSub: l.due ? l.due.sub : l.sub,
        // Someone waiting on a reply comes straight after the red rows, before
        // the other amber ones: it is the venue's to answer today.
        rank: reply && tone !== "red" ? 0.5 : undefined,
        initials: initialsOf(l.name),
        name: nameBtn(l.name, () => p.onOpenLead(l.leadId)),
        sub: l.eventType ?? undefined,
        action: (
          <button type="button" onClick={() => p.onOpenLead(l.leadId)} aria-label={`${reply ? "Reply to" : "Follow up with"} ${l.name}`}
            className={tone === "red" ? btnPrimary : btnOutline}>{reply ? "Reply" : "Follow up"}</button>
        ),
      });
    }
  }

  if (data) {
    const { tonight, deposits, runsheets, alerts } = data;
    // Alerts still worth a look: a double-booking is red, the rest amber.
    // A double-booking already listed from the clash check isn't listed twice.
    const clashBookingIds = new Set((p.clashes ?? []).flatMap(c => [c.a.bookingId, c.b?.bookingId]).filter((v): v is number => v != null));
    for (const a of alerts.items) {
      if (a.kind === "double_booking" && a.bookingId != null && clashBookingIds.has(a.bookingId)) continue;
      rows.push({
        key: `alert-${a.id}`, tone: a.kind === "double_booking" || a.kind === "nbi_auth" ? "red" : "amber",
        signal: a.kind === "double_booking" ? "Double-booked" : a.kind === "hold_expiring" ? "Hold expiring"
          : NBI_SIGNALS[a.kind] ?? "Check proposal",
        // Now Book It alerts start with all sorts of words: "NB" says whose they are.
        initials: a.kind.startsWith("nbi_") ? "NB" : initialsOf(a.title),
        name: <span className="block truncate font-sans text-[14.5px] font-semibold text-foreground">{a.title}</span>,
        action: a.link ? (
          <button type="button" onClick={() => { markRead.mutate({ id: a.id }); p.onOpenLink(a.link!); }}
            className={a.kind === "double_booking" ? btnPrimary : btnOutline}>Open</button>
        ) : <span />,
      });
    }
    // Events today with no run sheet — amber.
    for (const e of tonight.items.filter(e => !e.hasRunSheet)) {
      rows.push({
        key: `tonight-${e.bookingId}`, tone: "amber", signal: "No run sheet", signalSub: "today",
        initials: initialsOf(e.name),
        name: nameBtn(e.name, () => p.onOpenBooking(e.bookingId)),
        sub: [e.eventType, e.spaceName, e.guestCount ? `${e.guestCount} guests` : null, e.startTime ? hhmmLabel(e.startTime) : null].filter(Boolean).join(" · ") || undefined,
        when: "Today",
        action: <button type="button" onClick={() => setLocation(`/runsheet?bookingId=${e.bookingId}`)} className={btnOutline}>Create run sheet</button>,
      });
    }
    // Deposits due in the next 21 days — amber.
    for (const d of deposits.items) {
      rows.push({
        key: `dep-${d.bookingId}`, tone: "amber", signal: "Deposit due",
        signalSub: d.amount > 0 ? `$${d.amount.toLocaleString("en-NZ")}${d.requested ? " · asked for" : ""}` : "amount not set",
        initials: initialsOf(d.name),
        name: nameBtn(d.name, () => setLocation(`/payments?bookingId=${d.bookingId}&from=overview`)),
        sub: `Event ${daysAwayLabel(d.daysAway)}`,
        when: dayLabel(d.dayKey),
        action: <button type="button" onClick={() => setLocation(`/payments?bookingId=${d.bookingId}&from=overview`)} className={btnOutline}>Payments</button>,
      });
    }
    // Confirmed events in the next 7 days with no run sheet — amber.
    for (const r of runsheets.items) {
      rows.push({
        key: `rs-${r.bookingId}`, tone: "amber", signal: "No run sheet", signalSub: daysAwayLabel(r.daysAway),
        initials: initialsOf(r.name),
        name: nameBtn(r.name, () => p.onOpenBooking(r.bookingId)),
        sub: [r.spaceName, r.startTime ? hhmmLabel(r.startTime) : null].filter(Boolean).join(" · ") || undefined,
        when: dayLabel(r.dayKey),
        action: <button type="button" onClick={() => setLocation(`/runsheet?bookingId=${r.bookingId}`)} className={btnOutline}>Create run sheet</button>,
      });
    }
  }

  // Start times that disagree — amber; the choice is which time to keep.
  for (const m of p.mismatches ?? []) {
    const who = [m.firstName, m.lastName].filter(Boolean).join(" ") || m.title || "Event";
    const busy = p.aligningRunsheetId === m.runsheetId;
    rows.push({
      key: `time-${m.runsheetId}`, tone: "amber", signal: "Start times differ",
      initials: initialsOf(who),
      name: nameBtn(who, () => setLocation(`/runsheet?id=${m.runsheetId}`)),
      sub: `Event ${p.fmtTime(m.bookingTime)}, run sheet ${p.fmtTime(m.runsheetTime)}. Pick one and both will match.`,
      when: p.fmtDay(m.eventDate),
      action: (
        <span className="flex gap-1.5">
          <button type="button" disabled={busy} onClick={() => p.onAlignStartTime(m.runsheetId, "event")}
            aria-label={`Use ${p.fmtTime(m.bookingTime)} (the event's time) for ${who}`} className={btnOutline}>Use {p.fmtTime(m.bookingTime)}</button>
          <button type="button" disabled={busy} onClick={() => p.onAlignStartTime(m.runsheetId, "runsheet")}
            aria-label={`Use ${p.fmtTime(m.runsheetTime)} (the run sheet's time) for ${who}`} className={btnOutline}>Use {p.fmtTime(m.runsheetTime)}</button>
        </span>
      ),
    });
  }

  // Stable sort: red, then replies, then amber; within a group the most-urgent order holds.
  const rankOf = (r: Row) => r.rank ?? TONE_RANK[r.tone];
  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => rankOf(a.r) - rankOf(b.r) || a.i - b.i).map(x => x.r);
  const urgent = sorted.filter(r => r.tone === "red").length;

  // What's past the five-per-group cap, and where it lives.
  const more: { n: number; label: string; go?: () => void }[] = [];
  if (p.enquiries) {
    // The list's Needs reply and Follow-up due rows, less (on the Overview)
    // the follow-ups the Tasks card lists as their tasks.
    more.push(
      { n: p.enquiries.reply.length - shownReply.length, label: "waiting on a reply", go: () => p.onGoEnquiries("reply") },
      { n: p.enquiries.followup.length - shownFollowup.length, label: "follow-ups due", go: () => p.onGoEnquiries("followup") },
    );
  }
  if (data) {
    const { tonight, tasks, deposits, runsheets, alerts } = data;
    more.push(
      // Events today past the cap aren't checked for a run sheet here.
      { n: tonight.total - tonight.items.length, label: "events today", go: p.onGoCalendarList },
      { n: showTasks ? tasks.total - tasks.items.length : 0, label: "overdue tasks", go: p.onGoTasksOverdue },
      { n: deposits.total - deposits.items.length, label: "deposits due", go: p.onGoDeposits },
      { n: runsheets.total - runsheets.items.length, label: "events without a run sheet", go: p.onGoCalendarList },
      { n: alerts.total - alerts.items.length, label: "in the alerts bell" },
    );
  }
  const moreShown = more.filter(m => m.n > 0);

  // A part that couldn't load says so, rather than "Loading…" for ever or an
  // "All clear" that may not be true.
  const listFailed = isError && !data;
  const enquiriesFailed = !p.enquiries && !!p.enquiriesError;
  const loading = sorted.length === 0 && ((!data && !listFailed) || (!p.enquiries && !enquiriesFailed));
  // Tasks not listed here (the Overview's Tasks card has them) that are overdue or due today.
  const tasksElsewhere = !showTasks && !!data && data.tasks.total + data.tasks.todayTotal > 0;
  const failed = listFailed || enquiriesFailed ? (
    <p role="status" className="font-sans text-[13px] text-muted-foreground m-0 py-1 flex flex-wrap items-center gap-x-2">
      {listFailed ? "Couldn't load this list." : "Couldn't load the enquiries for this list."}
      <button type="button" className={linkBtn} onClick={() => { if (listFailed) void refetch(); if (enquiriesFailed) p.onRetryEnquiries?.(); }}>Try again</button>
    </p>
  ) : null;

  return (
    <section aria-label="Needs you today" className="@container flex flex-col gap-2.5 min-w-0">
      <OvHead title="Needs you today" meta={sorted.length ? (urgent ? `${urgent} urgent · most urgent first` : "Most urgent first") : undefined} />
      {loading ? (
        <p className="font-sans text-[13px] text-muted-foreground m-0 py-2">Loading…</p>
      ) : sorted.length === 0 ? (failed ?? (tasksElsewhere ? (
        // The Tasks card above still lists overdue or due-today tasks: not "All clear".
        <div className="rounded-[8px] border-[1.5px] border-border bg-card px-4 py-3.5">
          <p className="font-sans text-[13px] text-muted-foreground m-0">Nothing else needs you today.</p>
        </div>
      ) : (
        <div className="rounded-[8px] border-[1.5px] border-border bg-card px-4 py-3.5">
          <Sig tone="green">All clear</Sig>
          <p className="font-sans text-[13px] text-muted-foreground m-0 mt-1">Nothing is waiting on you right now.</p>
        </div>
      ))
      ) : (<>
        <ul className="flex flex-col gap-2 m-0 p-0 list-none">
          {sorted.map(r => (
            // Four columns once the card is wide enough (its width, not the
            // screen's: see the Tasks card's rows).
            <li key={r.key}
              className="rounded-[8px] border-[1.5px] border-border bg-card px-4 py-[11px] flex flex-col gap-2 @min-[600px]:grid @min-[600px]:items-center @min-[600px]:gap-3.5 @min-[600px]:grid-cols-[150px_minmax(0,1fr)_96px_auto]">
              <div className="flex @min-[600px]:flex-col gap-x-2 gap-y-[3px] min-w-0 items-baseline @min-[600px]:items-start">
                <Sig tone={r.tone}>{r.signal}</Sig>
                {r.signalSub && <span className="font-sans text-[12px] text-muted-foreground truncate tabular-nums">{r.signalSub}</span>}
              </div>
              <div className="flex items-center gap-2.5 min-w-0">
                <span aria-hidden className="hidden sm:flex w-8 h-8 rounded-full bg-accent text-primary font-sans text-[12px] font-bold items-center justify-center flex-shrink-0">{r.initials}</span>
                <div className="min-w-0 flex-1">
                  {r.name}
                  {r.sub && <div className="font-sans text-[12px] text-muted-foreground break-words @min-[600px]:truncate">{r.sub}</div>}
                </div>
              </div>
              <span className="font-sans text-[13.5px] font-semibold text-foreground whitespace-nowrap tabular-nums">{r.when ?? ""}</span>
              <div className="flex @min-[600px]:justify-end">{r.action}</div>
            </li>
          ))}
        </ul>
        {failed}
      </>)}
      {moreShown.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {moreShown.map(m => m.go
            ? <button key={m.label} type="button" onClick={m.go} className={linkBtn}>+{m.n} more {m.label}<ArrowRight className="w-3.5 h-3.5" aria-hidden /></button>
            : <span key={m.label} className="font-sans text-[13px] text-muted-foreground min-h-[32px] inline-flex items-center">+{m.n} more {m.label}</span>)}
        </div>
      )}
    </section>
  );
}

// ── Next seven days ──────────────────────────────────────────────────────────

function eventTone(e: UpcomingEventRow): Tone {
  const st = rowOf(e).status ?? "";
  if (e._type === "booking" && (e.row as any).clashFlaggedAt) return "red";
  if (st === "tentative") return "amber";
  if (st === "confirmed" || st === "booked" || st === "finished") return "green";
  return "blue";
}

function addDaysKey(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** Today and the six days after it, one column each (venue time). */
export function OverviewWeekStrip({ onOpenEvent, onSeeAll }: { onOpenEvent: (e: UpcomingEventRow) => void; onSeeAll: () => void }) {
  const { data } = trpc.dashboard.upcoming.useQuery(undefined, { staleTime: 15_000, refetchOnWindowFocus: true });
  const todayKey = data?.todayKey;
  const keys = todayKey ? Array.from({ length: 7 }, (_, i) => addDaysKey(todayKey, i)) : [];
  const events = (data?.events ?? []).filter(e => keys.includes(e.dayKey));
  const range = keys.length ? `${dayLabel(keys[0]).replace(/^\w+\s/, "")} – ${dayLabel(keys[6]).replace(/^\w+\s/, "")}` : "";
  return (
    <section aria-label="Next 7 days" className="flex flex-col gap-2.5 min-w-0">
      <OvHead title="Next 7 days" meta={data ? `${range} · ${events.length} event${events.length !== 1 ? "s" : ""}` : undefined}
        action={<button type="button" onClick={onSeeAll} aria-label="View all upcoming events in the calendar list" className={`${linkBtn} whitespace-nowrap`}>View all</button>} />
      {!data ? (
        <p className="font-sans text-[13px] text-muted-foreground m-0 py-2">Loading…</p>
      ) : (
        <div className="rounded-[8px] border-[1.5px] border-border bg-card overflow-x-auto">
          <div className="grid grid-cols-7 min-w-[760px]">
            {keys.map((k, i) => {
              const dayEvents = events.filter(e => e.dayKey === k);
              const isToday = i === 0;
              const [wd, dd] = dayLabel(k).split(" ");
              return (
                <div key={k} className="flex flex-col gap-1.5 p-2.5 min-h-[150px] border-r-[1.5px] border-[#ececed] last:border-r-0 min-w-0"
                  style={isToday ? { background: "var(--accent)" } : undefined}>
                  <h3 className={`m-0 font-sans text-[12px] tracking-[0.06em] uppercase ${isToday ? "font-extrabold text-primary" : "font-bold text-muted-foreground"}`}>
                    {wd} {dd}{isToday ? " · Today" : ""}
                  </h3>
                  {dayEvents.length === 0 ? (
                    <span className="font-sans text-[11.5px] text-muted-foreground">Nothing booked</span>
                  ) : dayEvents.map(e => {
                    const r = rowOf(e);
                    const tone = eventTone(e);
                    return (
                      <button key={`${e._type}-${e.id}`} type="button" onClick={() => onOpenEvent(e)}
                        className="text-left bg-card rounded-[4px] border-[1.5px] border-border px-[7px] py-[5px] hover:border-primary transition-colors min-w-0"
                        style={{ borderLeft: `3px solid ${FG[tone]}` }}>
                        <span className="block font-sans text-[12px] font-semibold leading-tight text-foreground break-words">{e.name || r.eventType || "Event"}</span>
                        <span className="block font-sans text-[11px] text-muted-foreground tabular-nums truncate">
                          {[e.startTime ? hhmmLabel(e.startTime) : null, r.guestCount ? `${r.guestCount} guests` : null].filter(Boolean).join(" · ") || r.status || ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {data && (data.events ?? []).some(e => !keys.includes(e.dayKey)) && (
        <button type="button" onClick={onSeeAll} className={`${linkBtn} self-start`}>
          More in the next {UPCOMING_DAYS} days<ArrowRight className="w-3.5 h-3.5" aria-hidden />
        </button>
      )}
    </section>
  );
}

// ── Today card ───────────────────────────────────────────────────────────────

/** Today's events (venue time), each with its status and whether it's ready. */
export function OverviewToday(p: {
  onOpenEvent: (e: UpcomingEventRow) => void;
  onCalendar: () => void;
  newEnquiries: number;
  onNewEnquiries: () => void;
  statusLabel: (status: string) => string;
  /** The venue's colour for a status (Settings > Statuses). */
  statusColour?: (status: string) => string | null | undefined;
}) {
  const { data } = trpc.dashboard.upcoming.useQuery(undefined, { staleTime: 15_000, refetchOnWindowFocus: true });
  const todays = (data?.events ?? []).filter(e => e.dayKey === data?.todayKey);
  return (
    <section aria-label="Today" className="rounded-[8px] border-[1.5px] border-border bg-card px-4 md:px-[18px] py-4">
      <OvHead title="Today" meta={todays.length ? `${todays.length} event${todays.length !== 1 ? "s" : ""}` : undefined} />
      {!data ? (
        <p className="font-sans text-[13px] text-muted-foreground m-0 pt-3">Loading…</p>
      ) : todays.length === 0 ? (
        <p className="font-sans text-[13px] text-muted-foreground m-0 pt-3">No events today.</p>
      ) : (
        <ul className="m-0 p-0 list-none">
          {todays.map(e => {
            const r = rowOf(e);
            const colour = eventColour(e, p.statusColour);
            const ready = e._type === "booking" && (r.status === "confirmed" || r.status === "booked")
              ? [e.hasRunSheet ? "Run sheet ready" : "No run sheet", e.deposit === "paid" ? "deposit paid" : e.deposit === "due" ? "deposit due" : null].filter(Boolean).join(" · ")
              : "";
            return (
              <li key={`${e._type}-${e.id}`} className="border-b-[1.5px] border-[#ececed] last:border-b-0">
                <button type="button" onClick={() => p.onOpenEvent(e)}
                  className="w-full text-left grid grid-cols-[64px_minmax(0,1fr)] gap-2.5 py-3 hover:bg-accent/40 rounded-[4px]">
                  <span className="font-sans text-[13px] font-bold tabular-nums text-foreground">{hhmmLabel(e.startTime) || "—"}</span>
                  <span className="min-w-0">
                    <span className="block font-sans text-[14px] font-semibold text-foreground truncate">{e.name}</span>
                    <span className="block font-sans text-[12px] text-muted-foreground truncate">
                      {[r.guestCount ? `${r.guestCount} guests` : null, r.spaceName, r.eventType].filter(Boolean).join(" · ")}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1.5">
                      <Sig colour={colour}>{colour.clash ? "Double-booked" : p.statusLabel(r.status ?? "confirmed")}</Sig>
                      {ready && <span className="font-sans text-[12px] text-muted-foreground">{ready}</span>}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-col items-start mt-2">
        <button type="button" onClick={p.onCalendar} className={linkBtn}>Open the calendar<ArrowRight className="w-3.5 h-3.5" aria-hidden /></button>
        {p.newEnquiries > 0 && (
          <button type="button" onClick={p.onNewEnquiries} className={linkBtn}>
            {p.newEnquiries} enquir{p.newEnquiries === 1 ? "y" : "ies"} waiting on a reply<ArrowRight className="w-3.5 h-3.5" aria-hidden />
          </button>
        )}
      </div>
    </section>
  );
}

// ── Setup progress ───────────────────────────────────────────────────────────

/** Setup steps for a new venue: a progress bar and the steps still to do. */
export function OverviewSetup({ total, todo }: { total: number; todo: { key: string; label: string; sub: string; go: () => void }[] }) {
  if (todo.length === 0) return null;
  const done = total - todo.length;
  return (
    <section aria-label="Set up your venue" className="rounded-[8px] border-[1.5px] border-border bg-card px-4 md:px-[18px] py-4 flex flex-col gap-2.5">
      <OvHead title="Set up your venue" meta={`${done} of ${total} done`} />
      <div className="h-1.5 rounded-[3px] bg-[#ececed] overflow-hidden" role="progressbar" aria-label="Setup progress"
        aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <div className="h-full bg-primary" style={{ width: `${Math.round((done / Math.max(1, total)) * 100)}%` }} />
      </div>
      <ul className="m-0 p-0 list-none flex flex-col">
        {todo.map(st => (
          <li key={st.key} className="flex items-center justify-between gap-3 py-1.5">
            <span className="min-w-0">
              <span className="block font-sans text-[13.5px] font-semibold text-foreground">{st.label}</span>
              <span className="block font-sans text-[12px] text-muted-foreground">{st.sub}</span>
            </span>
            <button type="button" onClick={st.go} aria-label={`Set up: ${st.label}`} className={btnOutline}>Set up</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── New enquiries ────────────────────────────────────────────────────────────

export interface NewEnquiryRow {
  id: number;
  name: string;
  what: string;
  eventDate?: Date | string | null;
  guests?: number | null;
  createdAt?: Date | string | null;
}

function cameInLabel(createdAt: Date | string | null | undefined, nowMs: number): string {
  if (!createdAt) return "New";
  const mins = Math.max(0, Math.round((nowMs - new Date(createdAt).getTime()) / 60000));
  if (mins < 60) return `New · ${Math.max(1, mins)}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `New · ${hrs}h`;
  return `New · ${Math.round(hrs / 24)}d`;
}

/**
 * The top of the Overview: enquiries nobody has answered yet, newest first,
 * each one click from its reply box.
 */
export function OverviewNewEnquiries(p: {
  rows: NewEnquiryRow[];
  total: number;
  loading: boolean;
  tz: string;
  nowMs: number;
  onOpen: (id: number) => void;
  onViewAll: () => void;
}) {
  const fmtDate = (d: Date | string) => new Date(d).toLocaleDateString("en-NZ", { timeZone: p.tz, weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const fmtTime = (d: Date | string) => new Date(d).toLocaleTimeString("en-NZ", { timeZone: p.tz, hour: "numeric", minute: "2-digit" });
  return (
    <section aria-label="New enquiries" className="flex flex-col gap-2.5">
      <OvHead
        title="New enquiries"
        meta={p.loading ? "Loading…" : p.total === 0 ? "All answered" : `${p.total} waiting`}
        action={p.total > 0 ? <button type="button" onClick={p.onViewAll} className={linkBtn}>View all<ArrowRight className="w-3.5 h-3.5" aria-hidden /></button> : undefined}
      />
      {!p.loading && p.rows.length === 0 && (
        <div className="rounded-[8px] border-[1.5px] border-border bg-card px-4 py-3.5 font-sans text-[13px] text-muted-foreground">
          No new enquiries. New ones show up here as soon as they come in.
        </div>
      )}
      {p.rows.length > 0 && (
        <ul className="m-0 p-0 list-none flex flex-col gap-2">
          {p.rows.map((r) => (
            <li key={r.id} className="grid items-center gap-x-3.5 gap-y-1 px-4 py-2.5 rounded-[8px] border-[1.5px] border-border bg-card grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[104px_minmax(0,1.6fr)_minmax(0,1fr)_56px_auto]">
              <span className="hidden md:inline-flex"><Sig tone="blue">{cameInLabel(r.createdAt, p.nowMs)}</Sig></span>
              <div className="flex items-center gap-2.5 min-w-0">
                <span aria-hidden className="w-8 h-8 rounded-full bg-accent text-primary font-sans text-[12px] font-bold flex items-center justify-center flex-shrink-0">{initialsOf(r.name)}</span>
                <div className="min-w-0">
                  <button type="button" onClick={() => p.onOpen(r.id)} className="block max-w-full truncate text-left font-sans text-[15px] font-bold text-foreground hover:underline">{r.name}</button>
                  <div className="font-sans text-[12px] text-muted-foreground truncate">
                    <span className="md:hidden font-bold text-primary">{cameInLabel(r.createdAt, p.nowMs)} · </span>
                    {r.what}
                    <span className="md:hidden">{r.eventDate ? ` · ${fmtDate(r.eventDate)}` : ""}{r.guests ? ` · ${r.guests} guests` : ""}</span>
                  </div>
                </div>
              </div>
              <div className="hidden md:block min-w-0">
                <div className="font-sans text-[14px] font-semibold text-foreground truncate tabular-nums">{r.eventDate ? fmtDate(r.eventDate) : "No date yet"}</div>
                {r.eventDate && <div className="font-sans text-[12px] text-muted-foreground tabular-nums">{fmtTime(r.eventDate)}</div>}
              </div>
              <span className="hidden md:block font-sans text-[17px] font-semibold text-foreground tabular-nums" aria-label={r.guests ? `${r.guests} guests` : "Guests not given"}>{r.guests || "—"}</span>
              <button type="button" onClick={() => p.onOpen(r.id)} aria-label={`Reply to ${r.name}`} className={btnPrimary}>Reply</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
