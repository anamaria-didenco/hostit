import React from "react";
import { Send, CalendarClock, Check, ArrowDown, ArrowUp } from "lucide-react";
import {
  SORT_DEFAULT_DIR, SORT_OPTIONS, VIEWS, activeCount, clearFilters, datePassedCount, describeFilters, isChipOn, isSearching,
  effectiveView, listLayout, listRows, quickChips, reviewPassedFilters, shownListKey, sortToParam, sortFromParam, todayKey, toggleChip, viewCounts, viewInfo, EMPTY_FILTERS,
  type ChipLabels, type EnquiryFilters, type EnquiryView, type KeptPlace, type ListCtx, type ListDivider, type ListLayout, type ListRow, type ListSort, type ListState, type QuickChip, type SortKey,
} from "@shared/enquiryFilters";
import { groupLane, type Lane } from "@shared/enquiryLane";
import { trpc } from "@/lib/trpc";
import { fillQuickReply, leftOutText, ownTemplates, quickReplyChoices, sendFailedText, unfilledPlaceholder, unfilledPlaceholderProblem, type QuickReplyDateState, type QuickTemplate } from "@/lib/quickReply";
import type { VenueVarData } from "@/lib/templateVars";
import { allShownSelected } from "@shared/bulkSelection";
import MovedNote from "@/components/MovedNote";
import UnfinishedForms from "@/components/UnfinishedForms";
import MarkReplied, { type MarkRepliedResult } from "@/components/MarkReplied";
import { followUpDateArrived } from "@shared/followUp";
import EnquiryRow, { ROW_GRID, ROW_GRID_SELECT, FROM_L, FROM_XL, TABLE_ONLY, CARDS_ONLY, LaneDot, fullName } from "@/components/EnquiryRow";
import { rowFocusTarget, useFocusKeeper } from "@/hooks/useFocusKeeper";

/**
 * The Enquiries list: six views (Needs reply, Follow-up due, Open, Confirmed,
 * Closed, All), each row leading with what the enquiry needs from you, sorted
 * so the most urgent rises to the top, with Reply / Nudge and an inline quick
 * reply. The rows, counts, filters and sort all come from
 * shared/enquiryFilters.ts; the state lives in useEnquiryListState.
 *
 * Layout follows the width of the Enquiries column (the @container around
 * the toolbar and this list), not the window's: a table from 768px (fewer
 * columns below 992px, Came in from 1148px), two-line cards below 768px. So
 * at 400% zoom the table turns into cards by itself.
 */

export interface EnquiryListCProps {
  /** Every enquiry, already enriched (enrichRows). */
  rows: ListRow[];
  ctx: ListCtx;
  /** The enquiries have loaded (an empty list means "none", not "not yet"). */
  loaded?: boolean;
  state: ListState;
  onViewChange: (v: EnquiryView) => void;
  onFiltersChange: (f: EnquiryFilters | ((f: EnquiryFilters) => EnquiryFilters)) => void;
  onSortChange: (s: ListSort) => void;
  venueName: string;
  /** The venue's phone, email and address, for templates that use them. */
  venue?: VenueVarData | null;
  /** The venue's own email templates (Settings › Email), offered in the quick reply. */
  templates?: readonly { id: number; name: string; subject: string; body: string }[] | null;
  statusInfo: (status: string | null | undefined) => { label: string; dot: string };
  /** Owner initials on the rows. */
  teamById?: Map<number, { name: string }>;
  onOpen: (lead: any) => void;
  /**
   * Send a quick reply. The reply stays open, with its text, until this
   * settles: it closes when the send worked and shows why when it didn't.
   */
  onSend: (args: { lead: any; subject: string; body: string }) => Promise<unknown> | void;
  sending?: boolean;
  /** The venue's email account is set up. When it isn't, the quick reply offers "Set up email" in place of Send. */
  emailReady?: boolean;
  /** Opens Settings › Email (the "Set up email" button). */
  onSetUpEmail?: () => void;
  /** "Replied another way?" in the quick reply: Mark as replied was saved. Omit to hide it. */
  onMarkedReplied?: (lead: any, result: MarkRepliedResult) => void;
  isStaff?: boolean;
  /** Reports the ids in the order shown, so the drawer can page prev/next. */
  onRowsChange?: (ids: number[]) => void;
  /** The list as shown (rows, their groups, headings), so a row whose status
      changes can be kept where it was (keptPlace). Null while not shown. */
  layoutRef?: React.MutableRefObject<ListLayout | null>;
  /** Close enquiries whose event date has passed (marks them Lost). */
  onCloseAsLost?: (ids: number[]) => void;
  closing?: boolean;
  /** "Not interested" on an unfinished form: close it as Lost. */
  onDismissPartial?: (ids: number[]) => void;
  dismissingIds?: ReadonlySet<number>;
  /** Enquiries whose status was just changed — kept in place with a "Moved to
      … · Undo" note instead of vanishing from the view they no longer match.
      `place` is where each was (keptPlace, from layoutRef). */
  movedRows?: Record<number, { from: string; to: string; place: KeptPlace }>;
  onUndoMove?: (id: number) => void;
  undoPendingId?: number | null;
  /** Names for the empty state ("No confirmed enquiries match Space: Courtyard"). */
  labels?: ChipLabels;
  /** "Select multiple": a box on each row, and a select-all box in the header. */
  selectMode?: boolean;
  selectedIds?: ReadonlySet<number>;
  onSelectedChange?: (ids: Set<number>) => void;
  /** The header's select-all box (where focus goes on "Select multiple" on a table). */
  selectAllRef?: React.Ref<HTMLInputElement>;
}

/** What the quick reply knows about an enquiry once the server has answered
 *  (leads.getQuickReplyContext): its links (a proposal link only from one
 *  still open for the client: never a draft, a declined or an expired one),
 *  and whether its date is free. */
type ReplyCtx = {
  links: Record<string, any> | null;
  proposalSent?: boolean;
  date: { state: QuickReplyDateState; summary: string | null };
};

/** A value that settles: the live count is announced once typing stops. */
function useSettled<T>(value: T, ms: number): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// The column header's sort buttons. Each says which way it sorts when on.
const HEAD: { key: SortKey; label: string; cls?: string; right?: boolean }[] = [
  { key: "urgent", label: "Needs" },
  { key: "name", label: "Name" },
  { key: "status", label: "Status" },
  { key: "event", label: "Event date" },
  { key: "guests", label: "Guests", cls: FROM_L, right: true },
  { key: "space", label: "Space", cls: FROM_L },
  { key: "came", label: "Came in", cls: FROM_XL },
];
function headPhrase(key: SortKey, dir: "asc" | "desc"): string {
  const def = dir === SORT_DEFAULT_DIR[key];
  switch (key) {
    case "urgent": return "most urgent first";
    case "name": case "space": return def ? "A to Z" : "Z to A";
    case "status": return def ? "in pipeline order" : "in reverse pipeline order";
    case "event": return dir === "asc" ? "soonest first" : "latest first";
    case "guests": return dir === "desc" ? "most first" : "fewest first";
    case "came": return dir === "desc" ? "newest first" : "oldest first";
  }
}

export default function EnquiryListC(props: EnquiryListCProps) {
  const { rows: allRows, ctx, state, venueName, statusInfo, onOpen, onSend, sending, onMarkedReplied, onCloseAsLost, closing, movedRows, onUndoMove, undoPendingId } = props;
  const selectMode = !!props.selectMode;
  const selectedIds = props.selectedIds ?? NO_IDS;
  const [confirmClose, setConfirmClose] = React.useState(false);
  const [replyId, setReplyId] = React.useState<number | null>(null);
  const [tplKey, setTplKey] = React.useState<string>("");
  const [draft, setDraft] = React.useState("");
  // The text as last filled from a template (so a template change only asks
  // before replacing what was typed), and what the fill had to leave out.
  const [baseline, setBaseline] = React.useState("");
  const [leftOut, setLeftOut] = React.useState<string[]>([]);
  const [sendProblem, setSendProblem] = React.useState<string | null>(null);
  const [replyCtx, setReplyCtx] = React.useState<ReplyCtx | null>(null);
  const utils = trpc.useUtils();
  const replyReq = React.useRef(0);
  // Opening a quick reply brings it into view and, when it was opened from the
  // keyboard, puts the cursor in the reply box. A click or tap leaves focus on
  // Reply, as before.
  const replyPanelRef = React.useRef<HTMLDivElement>(null);
  const replyBoxRef = React.useRef<HTMLTextAreaElement>(null);
  const focusReplyBox = React.useRef(false);
  React.useEffect(() => {
    if (replyId == null) return;
    replyPanelRef.current?.scrollIntoView({ block: "nearest" });
    if (focusReplyBox.current) replyBoxRef.current?.focus({ preventScroll: true });
    focusReplyBox.current = false;
  }, [replyId]);

  const searching = isSearching(state);
  const view = effectiveView(state);
  const filtered = searching || activeCount(state.filters) > 0;
  const today = todayKey(ctx);
  // The list as shown right now: a key for "the same list" (view, filters,
  // search and sort).
  const listKey = shownListKey(state);
  // A just-moved row keeps its place in the list it was moved from, even though
  // its new status no longer matches it. The pin drops when the parent clears
  // the mark (undo, or any view / filter / search / sort change).
  const [pinnedMoves, setPinnedMoves] = React.useState<Map<number, string>>(new Map());
  React.useEffect(() => {
    const moved = movedRows ?? {};
    setPinnedMoves((prev) => {
      const next = new Map(prev);
      let changed = false;
      for (const id of next.keys()) if (!(id in moved)) { next.delete(id); changed = true; }
      for (const key of Object.keys(moved)) {
        const id = Number(key);
        if (!next.has(id)) { next.set(id, listKey); changed = true; }
      }
      return changed ? next : prev;
    });
  }, [movedRows, listKey]);

  const counts = React.useMemo(() => viewCounts(allRows, state.filters, state.q, ctx), [allRows, state.filters, state.q, ctx]);
  // An unsent quick reply is never hidden by a filter change: its row stays.
  const keepReply = replyId != null && draft.trim() ? replyId : null;
  const result = React.useMemo(() => {
    const keep = new Map<number, KeptPlace>();
    for (const [id, key] of pinnedMoves) if (key === listKey && movedRows?.[id]) keep.set(id, movedRows[id].place);
    return listRows(allRows, state, ctx, { alwaysInclude: keepReply != null ? [keepReply] : [], keep });
  }, [allRows, state, ctx, keepReply, pinnedMoves, listKey, movedRows]);
  const rows = result.rows;
  const dividerAt = React.useMemo(() => new Map(result.dividers.map(d => [d.at, d])), [result.dividers]);
  // A heading carries its section's colour where every row under it shares
  // one: a search's Confirmed and Closed piles, "Already happened" grey, and
  // months in Confirmed green and in Closed grey. Needs reply, Follow-up due
  // and In progress mix lanes, so their headings and months stay neutral.
  const headingLane = (d: ListDivider): Lane => {
    if (d.key === "past") return "grey";
    if (d.key === "none" || /^\d{4}-\d{2}$/.test(d.key)) return view === "confirmed" || view === "closed" ? groupLane(view) : "calm";
    return groupLane(d.key);
  };
  const passedOnly = state.filters.needs.length === 1 && state.filters.needs[0] === "passed";

  // Leaving the Date passed list (or emptying it) cancels a pending confirm.
  React.useEffect(() => { setConfirmClose(false); }, [passedOnly, rows.length]);

  const { onRowsChange, layoutRef } = props;
  const ids = React.useMemo(() => rows.map((r) => r.lead.id), [rows]);
  const orderKey = ids.join(",");
  React.useEffect(() => {
    onRowsChange?.(ids);
  }, [orderKey]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    if (layoutRef) layoutRef.current = listLayout(result);
  }, [layoutRef, result]);
  React.useEffect(() => () => { if (layoutRef) layoutRef.current = null; }, [layoutRef]);
  // Send / Cancel on a quick reply, or a row leaving the list: keep keyboard
  // focus on that row (or the next one) instead of dropping it to the page.
  // When the last one goes, the view it was on ("Needs reply 0").
  const rowsRef = React.useRef<HTMLDivElement>(null);
  const deskTabRef = React.useRef<HTMLButtonElement | null>(null);
  const gridTabRef = React.useRef<HTMLButtonElement | null>(null);
  // The active view button, whichever layout shows (the focus keeper's fallback).
  const tabRef = React.useMemo(() => ({
    get current() { return [deskTabRef.current, gridTabRef.current].find(el => !!el && el.getClientRects().length > 0) ?? null; },
  }), []);
  useFocusKeeper(rowsRef, tabRef);

  const sortValue = sortToParam(state.sort);
  const baseCounts = React.useMemo(() => viewCounts(allRows, EMPTY_FILTERS, "", ctx), [allRows, ctx]);
  const nFilters = activeCount(state.filters);
  const shownCount = counts[view] ?? 0;
  const totalCount = baseCounts[view] ?? 0;
  const summary = summaryText(view, state, shownCount, totalCount);
  // What a screen reader hears when the table's count changes (once typing stops).
  const liveText = useSettled(props.loaded === false ? "" : liveCountText(view, state, shownCount, totalCount), 500);
  const chips = quickChips(view);
  // Open enquiries left past their date get a one-line way in (unfinished
  // forms get their own section under Needs reply). The count is of the rows
  // your filters and search show: what "Review them" lists.
  const passedCount = React.useMemo(() => datePassedCount(allRows, { filters: state.filters, q: state.q }, ctx), [allRows, state.filters, state.q, ctx]);
  const pinnedOutside = React.useMemo(() => new Set(result.pinnedOutside), [result.pinnedOutside]);
  const showPassed = view === "open" && !passedOnly && passedCount > 0 && props.loaded !== false;
  // "Review them" goes away once pressed: focus moves on to "Close all N as
  // Lost" (or, for staff, the view's tab) instead of dropping to the page.
  const closeNoteId = React.useId();
  const closeAllRef = React.useRef<HTMLButtonElement>(null);
  const yesCloseRef = React.useRef<HTMLButtonElement>(null);
  const focusAfterReview = React.useRef(false);
  React.useEffect(() => {
    if (!passedOnly || !focusAfterReview.current) return;
    focusAfterReview.current = false;
    (closeAllRef.current ?? tabRef.current)?.focus();
  }, [passedOnly, tabRef]);
  // "Close all N as Lost", Cancel and "Yes, close N" take each other's place,
  // so focus follows to the button that replaced the one pressed. After "Yes",
  // it waits for the box to change once the closed enquiries leave the list:
  // then "Close all" if some are left, or the view's tab when the box has gone.
  const closeFocus = React.useRef<"yes" | "closeAll" | "closed" | null>(null);
  React.useLayoutEffect(() => {
    const want = closeFocus.current;
    if (!want) return;
    if (want !== "closed") {
      (want === "yes" ? yesCloseRef.current : closeAllRef.current)?.focus();
      closeFocus.current = null;
      return;
    }
    if (yesCloseRef.current) return;
    closeFocus.current = null;
    const active = document.activeElement;
    if (!active || active === document.body) (closeAllRef.current ?? tabRef.current)?.focus();
  });
  const reviewPassed = (
    <button type="button" onClick={() => { focusAfterReview.current = true; props.onFiltersChange(reviewPassedFilters); }}
      className="font-bold text-primary underline underline-offset-[3px] whitespace-nowrap">Review them</button>
  );
  const clearAllFilters = () => props.onFiltersChange(() => clearFilters());

  // ── Select multiple ───────────────────────────────────────────────────────
  const { onSelectedChange } = props;
  const anchorRef = React.useRef<number | null>(null);
  React.useEffect(() => { if (!selectMode) anchorRef.current = null; }, [selectMode]);
  const idsRef = React.useRef(ids);
  idsRef.current = ids;
  const selectedRef = React.useRef(selectedIds);
  selectedRef.current = selectedIds;
  const onSelect = React.useCallback((id: number, checked: boolean, shift: boolean) => {
    const next = new Set(selectedRef.current);
    const order = idsRef.current;
    const a = anchorRef.current != null ? order.indexOf(anchorRef.current) : -1;
    const b = order.indexOf(id);
    // Shift: every row shown between the last box clicked and this one.
    if (shift && a >= 0 && b >= 0) {
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) { if (checked) next.add(order[i]); else next.delete(order[i]); }
    } else if (checked) next.add(id); else next.delete(id);
    anchorRef.current = id;
    onSelectedChange?.(next);
  }, [onSelectedChange]);
  const allSelected = allShownSelected(selectedIds, ids);
  const someSelected = !allSelected && ids.some(id => selectedIds.has(id));
  const headBoxRef = React.useRef<HTMLInputElement | null>(null);
  React.useEffect(() => { if (headBoxRef.current) headBoxRef.current.indeterminate = someSelected; });
  const { selectAllRef } = props;
  const setHeadBox = React.useCallback((el: HTMLInputElement | null) => {
    headBoxRef.current = el;
    if (typeof selectAllRef === "function") selectAllRef(el);
    else if (selectAllRef) (selectAllRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
  }, [selectAllRef]);

  // ── Quick reply ───────────────────────────────────────────────────────────
  // Opening one asks the server for the enquiry's links and checks its date
  // (holds, bookings, confirmed enquiries) before anything is filled in, so a
  // reply never promises a date that's taken or carries a "[link]" cue.
  const ownList = React.useMemo(() => ownTemplates(props.templates), [props.templates]);
  const choicesFor = (group: string, c: ReplyCtx | null) =>
    quickReplyChoices(group, c?.date.state ?? "unsure", { proposalLink: !!c?.proposalSent && !!c?.links?.proposalLink });
  const fillFor = (tpl: QuickTemplate, lead: any, c: ReplyCtx | null) =>
    fillQuickReply(tpl, { ...lead, holdUntil: c?.links?.holdUntil ?? lead.holdUntil }, { name: venueName, ...(props.venue ?? {}) }, c?.links ?? null);
  const applyTemplate = (tpl: QuickTemplate | undefined, lead: any, c: ReplyCtx | null) => {
    const filled = tpl ? fillFor(tpl, lead, c) : { body: "", leftOut: [] as string[] };
    setTplKey(tpl?.key ?? "");
    setDraft(filled.body);
    setBaseline(filled.body);
    setLeftOut(filled.leftOut);
    setSendProblem(null);
  };
  const startReply = (row: ListRow) => {
    const lead = row.lead;
    const req = ++replyReq.current;
    setReplyId(lead.id);
    setReplyCtx(null);
    setTplKey(""); setDraft(""); setBaseline(""); setLeftOut([]); setSendProblem(null);
    const done = (c: ReplyCtx) => {
      if (replyReq.current !== req) return; // closed, or another reply opened
      setReplyCtx(c);
      applyTemplate(choicesFor(row.signal.group, c)[0] ?? ownList[0], lead, c);
    };
    utils.leads.getQuickReplyContext.fetch({ leadId: lead.id })
      .then((r: any) => done({ links: r?.links ?? null, proposalSent: !!r?.proposalSent, date: r?.date ?? { state: "unsure", summary: null } }))
      // No answer: no links (their lines are left out) and no promise about the date.
      .catch(() => done({ links: null, date: { state: "unsure", summary: null } }));
  };
  const closeReply = () => { replyReq.current++; setReplyId(null); setDraft(""); setReplyCtx(null); };

  // A template replaces the reply. If the reply has been typed into (it is no
  // longer the text the last template filled in), ask first.
  const pickTemplate = (lead: any, tpl: QuickTemplate) => {
    const typed = !!draft.trim() && draft !== baseline;
    if (typed && !window.confirm(`Replace what you've typed with "${tpl.name}"?`)) return;
    applyTemplate(tpl, lead, replyCtx);
  };

  const doSend = (lead: any, group: string) => {
    if (!draft.trim()) return;
    const tpl = [...choicesFor(group, replyCtx), ...ownList].find((t) => t.key === tplKey);
    const subject = tpl ? fillFor(tpl, lead, replyCtx).subject : `Your enquiry with ${venueName || "us"}`;
    // Any [ … ] cue or {{placeholder}} left in the subject or the text.
    const left = unfilledPlaceholder(`${subject}\n${draft}`);
    if (left) { setSendProblem(unfilledPlaceholderProblem(left)); return; }
    // Keep the reply open until the send has worked: if it fails, the text
    // is still there and the reason shows under it.
    const req = replyReq.current;
    setSendProblem(null);
    Promise.resolve(onSend({ lead, subject: subject || `Your enquiry with ${venueName || "us"}`, body: draft }))
      .then(() => { if (replyReq.current === req) closeReply(); })
      .catch((err: any) => { if (replyReq.current === req) setSendProblem(sendFailedText(err)); });
  };

  // Reply / Nudge: open (or close) the quick reply under the row.
  const onAction = (e: React.MouseEvent, row: ListRow) => {
    // detail 0 = Enter/Space (a click or tap has 1 or more).
    focusReplyBox.current = e.detail === 0;
    if (replyId === row.lead.id) closeReply(); else startReply(row);
  };

  // A view change closes an untouched quick reply; one with text stays open
  // (its row is kept, "Not in this view · kept while you reply").
  const pickView = (v: EnquiryView) => { props.onViewChange(v); if (keepReply == null) closeReply(); };

  const sortSelect = (cls: string) => (
    <select value={sortValue} onChange={(e) => { const s = sortFromParam(e.target.value); if (s) props.onSortChange(s); }}
      aria-label="Sort"
      className={`${cls} rounded-[6px] border-[1.5px] border-input bg-card font-sans text-[13px] font-semibold text-foreground`}>
      {SORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );

  // A header button: sort by it, or turn it round when it's already on.
  const sortBy = (key: SortKey) => {
    const on = state.sort.key === key;
    if (on && key === "urgent") return;
    const dir = on ? (state.sort.dir === "asc" ? "desc" : "asc") : SORT_DEFAULT_DIR[key];
    props.onSortChange({ key, dir });
  };

  return (
    <div className="vf-pane-scroll flex-1 min-h-0 overflow-y-auto bg-background">
      <div className="px-3 md:px-6 pt-2 @min-[768px]:pt-0.5 pb-10 flex flex-col gap-2">
        {/* View row (wide): "Matching:" while filtering or searching (each
            count is then what that view would show), the six views, the
            view's one-click shortcuts, and Sort. A filter bar popover that
            would cover a shortcut opens below this row (data-view-row,
            data-quick-chip), so the shortcut stays clickable. */}
        <div data-view-row className="hidden @min-[768px]:flex items-end gap-x-2 gap-y-1 flex-wrap border-b border-border/60">
          {filtered && <span className="pb-2.5 pr-1 font-sans text-[12.5px] font-bold text-muted-foreground">Matching:</span>}
          <div role="group" aria-label="Enquiry views" className="flex items-end flex-wrap -mb-px">
            {VIEWS.map((t) => {
              const on = view === t.id;
              return (
                // A 7px lane dot before the views that hold one lane (Open and
                // All hold every lane): the dotted tabs are the colour key. The
                // padding is 4px narrower a side than it was, so the dots
                // don't widen the row.
                <button key={t.id} ref={on ? deskTabRef : undefined} onClick={() => pickView(t.id)}
                  aria-pressed={on}
                  className={`relative px-1 @min-[1148px]:px-1.5 py-2 font-sans text-sm font-semibold whitespace-nowrap shrink-0 transition-colors border-b-2 ${on ? "text-primary border-primary" : "text-muted-foreground border-transparent hover:text-foreground"}`}>
                  {groupLane(t.id) !== "calm" && <LaneDot lane={groupLane(t.id)} size={7} className="mr-1 align-middle" />}
                  {t.label}
                  {/* Full-strength muted ink: the /70 count was 2.9:1, under AA. A 0 stays full strength too. */}
                  <span className={`ml-1.5 text-xs font-bold ${on ? "text-primary" : "text-muted-foreground"}`}>{counts[t.id] ?? 0}</span>
                </button>
              );
            })}
          </div>
          {chips.length > 0 && <span aria-hidden="true" className="self-center w-px h-5 bg-border mx-1" />}
          {chips.length > 0 && (
            <div role="group" aria-label="Shortcuts" className="self-center flex items-center gap-1.5 flex-wrap py-1">
              {chips.map(c => <QuickChipButton key={c.id} chip={c} on={isChipOn(state.filters, c)} onClick={() => props.onFiltersChange(f => toggleChip(f, c))} />)}
            </div>
          )}
          <div className="ml-auto self-center flex items-center gap-x-4 py-1">
            {/* Open view: enquiries still open after their date, beside Sort
                rather than on a line of their own. */}
            {showPassed && (
              <p data-passed-note className="inline-flex items-center gap-1.5 whitespace-nowrap font-sans text-[13px] text-foreground">
                <CalendarClock className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
                {passedText(passedCount, filtered, "long")}{"\u00a0·"}
                {reviewPassed}
              </p>
            )}
            <label className="inline-flex items-center gap-2 font-sans text-[13px] text-muted-foreground">
              <span className="@max-[1147px]:sr-only">Sort</span>
              {sortSelect("h-8 max-w-[11.5rem] px-1.5")}
            </label>
          </div>
        </div>

        {/* Narrow: all six views in a 2×3 grid (nothing off-screen), the
            shortcuts, then a summary line with Sort. "Matching:" over the
            grid while filtering or searching, as on the wide row. */}
        <div className={`${CARDS_ONLY} flex flex-col gap-2`}>
          {filtered && <p className="-mt-1 -mb-1 font-sans text-[12.5px] leading-4 font-bold text-muted-foreground">Matching:</p>}
          <div role="group" aria-label="Enquiry views" className="grid grid-cols-3 @max-[359px]:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-1.5">
            {VIEWS.map((t) => {
              const on = view === t.id;
              return (
                <button key={t.id} ref={on ? gridTabRef : undefined} onClick={() => pickView(t.id)}
                  aria-pressed={on}
                  className={`h-9 px-1 rounded-[7px] border-[1.5px] font-sans text-[13px] font-semibold whitespace-nowrap transition-colors ${on ? "bg-primary border-primary text-primary-foreground forced-colors:[forced-color-adjust:none] forced-colors:bg-[Highlight] forced-colors:text-[HighlightText]" : "bg-card border-border text-foreground"}`}>
                  {/* The lane dot, but not on the selected (navy) tab: blue on navy is 1.4:1. */}
                  {!on && groupLane(t.id) !== "calm" && <LaneDot lane={groupLane(t.id)} size={8} className="mr-1 align-middle -mt-0.5" />}
                  {t.short}<span className={`ml-1.5 text-xs font-extrabold ${on ? "text-primary-foreground" : "text-muted-foreground"}`}>{counts[t.id] ?? 0}</span>
                </button>
              );
            })}
          </div>
          {chips.length > 0 && (
            <div className="relative">
              <div role="group" aria-label="Shortcuts" className="flex items-center gap-1.5 overflow-x-auto pr-6 [scrollbar-width:none]">
                {chips.map(c => <QuickChipButton key={c.id} chip={c} big on={isChipOn(state.filters, c)} onClick={() => props.onFiltersChange(f => toggleChip(f, c))} />)}
              </div>
              <div aria-hidden="true" className="pointer-events-none absolute right-0 top-0 bottom-0 w-6 bg-gradient-to-l from-background to-transparent" />
            </div>
          )}
          <div className="flex items-center justify-between gap-3 min-h-9">
            {/* The count, and on Open how many are past their date ("Showing 22
                of 98 open · 3 matching are past their date · Review them").
                Only the count is announced as it changes. */}
            <p className={`font-sans text-[13px] text-muted-foreground min-w-0 ${showPassed ? "leading-4" : ""}`}>
              <span aria-live="polite" aria-atomic="true">{props.loaded === false ? "" : summary}</span>
              {showPassed && (
                <span data-passed-note>
                  {"\u00a0· "}{passedText(passedCount, filtered, "short")}{"\u00a0· "}{reviewPassed}
                </span>
              )}
            </p>
            <label className="inline-flex items-center gap-2 font-sans text-[13px] text-muted-foreground shrink-0">
              <span className="sr-only">Sort</span>
              {sortSelect("h-9 max-w-[11rem] px-2")}
            </label>
          </div>
        </div>

        {/* Only the date-passed ones showing: close the lot in one go, they
            can't be won any more (Lost, reason "other" with a note, so
            Reports' lost-reason split stays true). */}
        {passedOnly && rows.length > 0 && onCloseAsLost && !props.isStaff && (
          <div className="flex items-center justify-between gap-3 flex-wrap rounded-[6px] border border-border bg-card px-3.5 py-2.5">
            <p id={closeNoteId} className="font-sans text-[13px] text-foreground">
              {rows.length === 1 ? "1 enquiry" : `${rows.length} enquiries`} can't go ahead on the date asked. Close {rows.length === 1 ? "it" : "them"} as Lost to keep the pipeline honest.
            </p>
            {confirmClose ? (
              <div className="flex items-center gap-2">
                <button onClick={() => { closeFocus.current = "closeAll"; setConfirmClose(false); }} className="h-9 px-3 rounded-[6px] font-sans text-[13px] font-semibold text-muted-foreground hover:text-foreground">Cancel</button>
                {/* aria-disabled, not disabled, while closing: focus stays on
                    it until the closed enquiries leave the list. */}
                <button ref={yesCloseRef} aria-disabled={closing || undefined} aria-describedby={closeNoteId}
                  onClick={() => { if (closing) return; closeFocus.current = "closed"; onCloseAsLost(rows.map((r) => r.lead.id)); }}
                  className="h-9 px-3 rounded-[6px] font-sans text-[13px] font-bold text-white bg-primary aria-disabled:opacity-50">
                  {closing ? "Closing…" : `Yes, close ${rows.length}`}
                </button>
              </div>
            ) : (
              <button ref={closeAllRef} onClick={() => { closeFocus.current = "yes"; setConfirmClose(true); }} aria-describedby={closeNoteId}
                className="h-9 px-3 rounded-[6px] font-sans text-[13px] font-bold border-[1.5px] border-input bg-card text-foreground hover:border-primary">
                Close {rows.length === 1 ? "it" : `all ${rows.length}`} as Lost
              </button>
            )}
          </div>
        )}

        {/* A heading for the list itself (screen readers jump by headings);
            the month and pile dividers inside it are level 3. */}
        {/* All (the opening list): unfinished forms above the list, so they
            aren't buried under every enquiry. Needs reply has them below. */}
        {view === "all" && !searching && (
          <div className="mb-5 [&>section]:mt-0">
            <UnfinishedForms rows={allRows} ctx={ctx} venueName={venueName} onOpen={onOpen}
              onDismiss={props.onDismissPartial} dismissingIds={props.dismissingIds} />
          </div>
        )}
        <h2 className="sr-only">{searching ? "Search results" : viewInfo(view).label}</h2>
        {rows.length > 0 ? (
          // One bordered block with hairlines between rows. overflow:clip (not
          // hidden) rounds the corners without breaking the sticky header.
          <div className="rounded-[7px] border border-border bg-card [overflow:clip]">
            {/* Column header (table layouts): select-all in select mode, the
                sort buttons, and the count, which is also the live region. */}
            <div className={`${TABLE_ONLY} ${selectMode ? ROW_GRID_SELECT : ROW_GRID} sticky top-0 z-[2] h-8 pl-[15px] pr-3 border-b border-border bg-muted`}>
              {selectMode && (
                <label className="flex items-center justify-center h-8 cursor-pointer">
                  <input type="checkbox" ref={setHeadBox} checked={allSelected}
                    aria-label={`Select all ${ids.length} shown`}
                    onChange={(e) => onSelectedChange?.(e.target.checked ? new Set(ids) : new Set())}
                    className="w-4 h-4 accent-[var(--primary)] cursor-pointer" />
                </label>
              )}
              <div role="group" aria-label="Sort enquiries" className="contents">
                {HEAD.map(h => {
                  const on = state.sort.key === h.key;
                  const Arrow = h.key === "urgent" || state.sort.dir === "desc" ? ArrowDown : ArrowUp;
                  // The sorted column is marked by its arrow and full-strength
                  // ink, not the theme colour: in Seafoam and Retro Warm the
                  // primary is too light for small text on this muted strip.
                  return (
                    <div key={h.key} className={`${h.cls ?? ""} min-w-0 ${h.right ? "text-right" : ""}`}>
                      <button type="button" onClick={() => sortBy(h.key)}
                        aria-label={on ? `${h.label}, sorted ${headPhrase(h.key, state.sort.dir)}` : `Sort by ${h.label.toLowerCase()}`}
                        className={`inline-flex items-center gap-1 h-8 max-w-full font-sans text-[11px] font-extrabold uppercase tracking-[0.14em] whitespace-nowrap hover:text-foreground ${on ? "text-foreground" : "text-muted-foreground"}`}>
                        {h.label}
                        {on && <Arrow className="w-3 h-3 shrink-0" strokeWidth={2.6} aria-hidden="true" />}
                      </button>
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center justify-end font-sans text-[12px] font-bold tabular-nums text-muted-foreground whitespace-nowrap">
                <span aria-hidden="true">{props.loaded === false ? "" : shownCount === totalCount && !searching ? totalCount : `${shownCount} of ${totalCount}`}</span>
                <span className="sr-only" aria-live="polite" aria-atomic="true">{liveText}</span>
              </div>
            </div>

            {/* Rows: each child is one enquiry (the focus keeper counts on it). */}
            <div ref={rowsRef}>
              {rows.map((row, i) => {
                const { lead } = row;
                const replying = replyId === lead.id;
                return (
                  <EnquiryRow key={lead.id}
                    row={row} ctx={ctx} today={today} statusInfo={statusInfo} teamById={props.teamById}
                    divider={dividerAt.get(i) ?? null}
                    dividerLane={dividerAt.has(i) ? headingLane(dividerAt.get(i)!) : undefined}
                    onOpen={onOpen} onAction={onAction}
                    replying={replying} keptForReply={pinnedOutside.has(lead.id)}
                    selectMode={selectMode} selected={selectMode && selectedIds.has(lead.id)} onSelect={onSelect}>
                    {/* "Moved to … · Undo" — shown in place of the row vanishing
                        after its status was changed from the drawer. */}
                    {movedRows?.[lead.id] && (
                      <div className="pl-[15px] pr-3 pb-2" onClick={(e) => e.stopPropagation()}>
                        <MovedNote toLabel={statusInfo(movedRows[lead.id].to).label}
                          onUndo={() => onUndoMove?.(lead.id)} busy={undoPendingId === lead.id} />
                      </div>
                    )}
                    {replying && (
                      <QuickReply panelRef={replyPanelRef} boxRef={replyBoxRef} lead={lead}
                        choices={replyCtx ? choicesFor(row.signal.group, replyCtx) : []} own={ownList}
                        loading={!replyCtx} date={replyCtx?.date ?? null} leftOut={leftOut} problem={sendProblem}
                        tplKey={tplKey} draft={draft} setDraft={(t) => { setDraft(t); setSendProblem(null); }} sending={sending}
                        emailReady={props.emailReady !== false} onSetUpEmail={props.onSetUpEmail}
                        onPick={(tpl) => pickTemplate(lead, tpl)} onCancel={closeReply}
                        onOpen={() => onOpen(lead)} onSend={() => doSend(lead, row.signal.group)} tz={ctx.tz}
                        onMarkedReplied={onMarkedReplied ? (res) => { closeReply(); onMarkedReplied(lead, res); } : undefined}
                        // The form is in a popover, outside the list, so the focus
                        // keeper can't follow it: back to this row (the next one
                        // once it leaves the view), as after Send.
                        markedFocus={() => rowFocusTarget(rowsRef.current, i, tabRef.current)} />
                    )}
                  </EnquiryRow>
                );
              })}
            </div>
          </div>
        ) : (
          <>
            {/* Nothing in the list: still the rows' element (empty), so the
                focus keeper falls back to the view's tab. */}
            <div ref={rowsRef} />
            <div className="py-12 px-4 text-center font-sans text-sm text-muted-foreground">
              {props.loaded === false ? "Loading…" : searching ? (
                <p>No enquiry matches ‘{state.q.trim()}’{nFilters > 0 && result.hiddenByFilters > 0 ? " with your filters" : ""}. Search looks at names, email, phone, company, event type and space.</p>
              ) : nFilters > 0 ? (
                <>
                  <p>{EMPTY_MATCH[view]} {describeFilters(state.filters, props.labels ?? {})}.</p>
                  <button type="button" onClick={clearAllFilters} className="mt-3 h-9 px-3 rounded-[6px] border-[1.5px] border-input bg-card font-sans text-[13px] font-bold text-foreground hover:border-primary">Clear filters</button>
                </>
              ) : viewInfo(view).empty}
            </div>
          </>
        )}

        {/* While searching: matches the filters hide, one click away. */}
        {searching && nFilters > 0 && result.hiddenByFilters > 0 && (
          <p className="font-sans text-[13px] text-muted-foreground">
            {result.hiddenByFilters} more match{result.hiddenByFilters === 1 ? "es" : ""} but {result.hiddenByFilters === 1 ? "is" : "are"} hidden by your filters.{" "}
            <button type="button" onClick={clearAllFilters} className="font-bold text-primary underline underline-offset-[3px]">Show them</button>
          </p>
        )}
        {/* Needs reply: people who started the form but never sent it, each
            with Call, Email and Not interested, newest first. */}
        {view === "reply" && !searching && (
          <UnfinishedForms rows={allRows} ctx={ctx} venueName={venueName} onOpen={onOpen}
            onDismiss={props.onDismissPartial} dismissingIds={props.dismissingIds} />
        )}
      </div>
    </div>
  );
}

const NO_IDS: ReadonlySet<number> = new Set();

/** The inline quick reply under a row: template chips, the text, Send. */
function QuickReply({ panelRef, boxRef, lead, choices, own, loading, date, leftOut, problem, tplKey, draft, setDraft, sending, emailReady, onSetUpEmail, onPick, onCancel, onOpen, onSend, onMarkedReplied, markedFocus, tz }: {
  panelRef: React.Ref<HTMLDivElement>; boxRef: React.Ref<HTMLTextAreaElement>; lead: any;
  /** Our templates for this row (the first is filled in), and the venue's own. */
  choices: QuickTemplate[]; own: QuickTemplate[];
  /** Still fetching the links and checking the date. */
  loading: boolean;
  date: ReplyCtx["date"] | null;
  leftOut: string[];
  problem: string | null;
  tplKey: string; draft: string; setDraft: (s: string) => void; sending?: boolean;
  /** False: no email account yet, so "Set up email" shows in place of Send. */
  emailReady: boolean; onSetUpEmail?: () => void;
  onPick: (tpl: QuickTemplate) => void; onCancel: () => void; onOpen: () => void; onSend: () => void;
  onMarkedReplied?: (result: MarkRepliedResult) => void;
  markedFocus?: () => HTMLElement | null;
  /** The venue's time zone: "today" is the venue's, wherever the owner is. */
  tz: string;
}) {
  // Offer "Follow up in 3 days" when it's a first reply or the follow-up date has arrived.
  const followUpArrived = followUpDateArrived(lead.followUpDate, Date.now(), tz);
  const ownId = React.useId();
  const noteId = React.useId();
  const noEmailId = React.useId();
  const ownPicked = own.find((t) => t.key === tplKey);
  const dateNote = date?.state === "taken"
    ? `Heads up: ${date.summary} This reply doesn't say the date is free.`
    : date?.state === "unsure"
      ? (date.summary ? `Something else is on that day: ${date.summary} Check the space before saying the date is free.` : "We couldn't check the date, so this reply doesn't say it's free.")
      : null;
  const notes = [dateNote, leftOutText(leftOut) || null].filter(Boolean) as string[];
  return (
    <div ref={panelRef} className="border-t border-border pl-[15px] pr-3 pt-3 pb-3.5 bg-card" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-1.5 flex-wrap mb-2">
        <span className="font-sans text-[11px] font-extrabold uppercase tracking-[0.16em] text-muted-foreground mr-1">Quick reply to {lead.firstName}</span>
        {choices.map((tpl) => {
          const on = tplKey === tpl.key;
          return (
            <button key={tpl.key} type="button" aria-pressed={on} onClick={() => onPick(tpl)}
              className="min-h-[26px] px-2.5 rounded-[4px] font-sans text-[12px] font-semibold border-[1.5px] transition-colors"
              style={on ? { background: "var(--accent)", borderColor: "var(--primary)", color: "var(--primary)" } : { background: "var(--card)", borderColor: "var(--input)", color: "var(--foreground)" }}>
              {tpl.name}
            </button>
          );
        })}
        {own.length > 0 && !loading && (
          <>
            <label htmlFor={ownId} className="sr-only">Use one of your templates</label>
            <select id={ownId} value={ownPicked?.key ?? ""}
              onChange={(e) => { const t = own.find((x) => x.key === e.target.value); if (t) onPick(t); }}
              className="h-[26px] max-w-[14rem] rounded-[4px] border-[1.5px] border-input bg-card px-1.5 font-sans text-[12px] font-semibold text-foreground">
              <option value="">Your templates…</option>
              {own.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
            </select>
          </>
        )}
      </div>
      {notes.length > 0 && (
        <div id={noteId} className="mb-2 space-y-1">
          {notes.map((n) => (
            <p key={n} className="font-sans text-[12px] leading-snug text-amber-950 bg-amber-50 border border-amber-300 rounded-[4px] px-2 py-1">{n}</p>
          ))}
        </div>
      )}
      <textarea ref={boxRef} aria-label={`Reply to ${fullName(lead)}`} value={draft} onChange={(e) => setDraft(e.target.value)} rows={6}
        aria-describedby={notes.length > 0 ? noteId : undefined}
        placeholder={loading ? "Checking the date and getting this enquiry's links…" : undefined}
        aria-busy={loading || undefined}
        className="w-full resize-y rounded-[4px] border-[1.5px] px-3 py-2.5 font-sans text-[13px] leading-relaxed outline-none focus:border-primary"
        style={{ borderColor: "var(--input)", background: "var(--card)", color: "var(--foreground)" }} />
      {problem && <p role="alert" className="mt-1.5 font-sans text-[12px] font-semibold text-destructive">{problem}</p>}
      <div className="mt-2 flex items-center justify-end gap-2 flex-wrap">
        {/* Answered by phone, text or your own email instead: say so here. */}
        {onMarkedReplied && (
          <MarkReplied variant="quiet" leadId={lead.id} firstName={lead.firstName} className="mr-auto"
            showFollowUp={lead.status === "new" || followUpArrived} onDone={onMarkedReplied} returnFocus={markedFocus} />
        )}
        <button onClick={onCancel} className="h-[30px] px-3 rounded-[4px] font-sans text-[12px] font-semibold text-muted-foreground hover:text-foreground">Cancel</button>
        <button onClick={onOpen} className="h-[30px] px-3 rounded-[4px] font-sans text-[12px] font-semibold border-[1.5px]" style={{ borderColor: "var(--input)", background: "var(--card)", color: "var(--foreground)" }}>Open enquiry</button>
        {emailReady ? (
          <button onClick={onSend} disabled={sending || loading || !draft.trim()}
            className="inline-flex items-center gap-1.5 h-[30px] px-3 rounded-[4px] font-sans text-[12px] font-bold disabled:opacity-50"
            style={{ background: "var(--primary)", color: "#fff" }}>
            <Send style={{ width: 14, height: 14 }} />{sending ? "Sending…" : "Send"}
          </button>
        ) : onSetUpEmail ? (
          <button type="button" onClick={onSetUpEmail} aria-describedby={noEmailId}
            className="inline-flex items-center gap-1.5 h-[30px] px-3 rounded-[4px] font-sans text-[12px] font-bold"
            style={{ background: "var(--primary)", color: "#fff" }}>
            Set up email
          </button>
        ) : null}
      </div>
      {!emailReady && (
        <p id={noEmailId} className="mt-1.5 text-right font-sans text-[12px] text-muted-foreground">
          Your email isn't set up yet, so replies can't be sent from here.{onSetUpEmail ? "" : " It's set up in Settings › Email."}
        </p>
      )}
    </div>
  );
}

/** A one-click shortcut ("This month", "Lost this year"): navy with a tick when on. */
function QuickChipButton({ chip, on, onClick, big }: { chip: QuickChip; on: boolean; onClick: () => void; big?: boolean }) {
  return (
    <button type="button" data-quick-chip aria-pressed={on} onClick={onClick}
      className={`inline-flex items-center gap-1.5 ${big ? "h-9 px-3.5" : "h-8 px-3"} rounded-full border-[1.5px] font-sans text-[13px] font-semibold whitespace-nowrap shrink-0 transition-colors ${on ? "bg-primary border-primary text-primary-foreground forced-colors:border-[CanvasText]" : "bg-card border-input text-foreground hover:border-primary"}`}>
      {on && <Check className="w-3.5 h-3.5" strokeWidth={2.6} aria-hidden="true" />}
      {chip.label}
    </button>
  );
}

const EMPTY_MATCH: Record<EnquiryView, string> = {
  reply: "No enquiries waiting on a reply match",
  followup: "No follow-ups due match",
  open: "No open enquiries match",
  confirmed: "No confirmed enquiries match",
  closed: "No closed enquiries match",
  all: "No enquiries match",
};
const NOUN: Record<EnquiryView, string> = {
  reply: "waiting on you", followup: "follow-ups due", open: "open", confirmed: "confirmed", closed: "closed", all: "enquiries",
};
const NOUN_LONG: Record<EnquiryView, string> = {
  reply: "enquiries waiting on a reply", followup: "follow-ups due", open: "open enquiries",
  confirmed: "confirmed enquiries", closed: "closed enquiries", all: "enquiries",
};
function sortPhrase(view: EnquiryView, s: ListSort): string {
  switch (s.key) {
    case "urgent": return view === "reply" ? "longest first" : view === "followup" ? "most overdue first" : "most urgent first";
    case "event": return s.dir === "asc" ? "soonest event first" : "latest event first";
    case "came": return s.dir === "desc" ? "newest first" : "oldest first";
    case "status": return "by status";
    case "guests": return "most guests first";
    case "name": return "A–Z by name";
    case "space": return "by space";
  }
}
/**
 * The Open view's date-passed note. Long (laptop, beside Sort): "6 open
 * enquiries are past their event date", "3 matching are past their event
 * date". Short (phone, after the count): "6 are past their date", "3 matching
 * are past their date". One: "is past its".
 */
export function passedText(n: number, filtered: boolean, form: "long" | "short"): string {
  const verb = n === 1 ? "is past its" : "are past their";
  if (form === "short") return `${n}\u00a0${filtered ? "matching " : ""}${verb} date`;
  if (filtered) return `${n}\u00a0matching ${verb} event date`;
  return `${n}\u00a0open ${n === 1 ? "enquiry" : "enquiries"} ${verb} event date`;
}

/** "24 waiting on you · longest first", "Showing 27 of 98 open", "4 matches for ‘ellingham’". */
export function summaryText(view: EnquiryView, state: ListState, shown: number, total: number): string {
  if (isSearching(state)) return `${shown} match${shown === 1 ? "" : "es"} for ‘${state.q.trim()}’ · ${sortPhrase(view, state.sort)}`;
  if (activeCount(state.filters) > 0) return `Showing ${shown} of ${total} ${NOUN[view]}`;
  return `${shown} ${NOUN[view]} · ${sortPhrase(view, state.sort)}`;
}
/** "92 of 98 open enquiries shown. Sorted soonest event first." */
function liveCountText(view: EnquiryView, state: ListState, shown: number, total: number): string {
  const sorted = `Sorted ${sortPhrase(view, state.sort)}.`;
  if (isSearching(state)) return `${shown} match${shown === 1 ? "" : "es"} for ‘${state.q.trim()}’. ${sorted}`;
  return `${shown === total ? shown : `${shown} of ${total}`} ${NOUN_LONG[view]} shown. ${sorted}`;
}
