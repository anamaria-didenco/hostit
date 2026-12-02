import React, { Fragment, useState, useMemo, useRef, useEffect, useId } from "react";
import { ymdInTz } from "@shared/automatedTasks";
import { createPortal } from "react-dom";
import { Link, useLocation } from "wouter";
import InstallAppHint from "@/components/InstallAppHint";
import { Button } from "@/components/ui/button";
import { SectionHead } from "@/components/ui/section-head";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogShell, DialogShellContent, DialogTitle, openerOfClosingDialog } from "@/components/ui/dialog";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import {
  LayoutDashboard, Users, FileText, Calendar, Settings, ChevronLeft, ChevronRight, ChevronDown, ChevronUp,
  Plus, Search, ExternalLink, MessageSquare, TrendingUp, CheckCircle, Clock, Copy,
  ChefHat, UtensilsCrossed, Wine, Trash2, Pencil, Mail, Send,
  BarChart2, DollarSign, X, MapPin, LayoutGrid, Camera, Eye, EyeOff, Grid, Image as ImageIcon, Edit2,
  ArrowUpDown, CreditCard, AlertCircle, Upload, List, Columns, MoveUp, MoveDown, Lock, Type,
  SlidersHorizontal, GripVertical, Bell, Paperclip, Download, Printer, CheckSquare,
  Link as LinkIcon, LogOut, MoreHorizontal, Ban, RotateCcw, ArrowLeft, User as UserIcon, Phone, Building2
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useFoodRescaleOffer } from "@/hooks/useFoodRescaleOffer";
import { showCascadedToast } from "@/lib/cascadedToast";
import { AccountLoginsSection } from "@/components/AccountLoginsSection";
import { fmtEventTime, combineLocalDateTime, fmtTime } from "@/lib/dateTime";
import { useAuth } from "@/_core/hooks/useAuth";
import { PrintWeekModal } from "@/components/PrintWeekModal";
import { SinceLastVisit } from "@/components/SinceLastVisit";
import { SpaceAvailability } from "@/components/SpaceAvailability";
import { useDayTitles, DayTitleText, DayTitleAddButton, DayTitleModal, ymdLocal as ymdLocalD } from "@/components/DayTitle";
import { Spinner } from "@/components/ui/spinner";
import { getLoginUrl } from "@/const";
import { toast } from "sonner";
import { substituteTemplateVars, blankTemplateVars } from "@/lib/templateVars";
import LostReasonDialog from "@/components/LostReasonDialog";
import EmailTemplatesSettings from "@/components/EmailTemplatesSettings";
import LeadClientPanel, { LeadRowBadges } from "@/components/LeadClientPanel";
import WinBackPanel from "@/components/WinBackPanel";
import CsvImportModal from "@/components/CsvImportModal";
import StatusManager, { parseCustomStatuses, getStatusClasses, getStatusCalClasses, getStatusBarClasses, getStatusDayClasses, COLOR_PRESETS, type StatusDef } from "@/components/StatusManager";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import TasksPage from "@/pages/Tasks";
import ReportsPage from "@/pages/Reports";
import PaymentsBoard from "@/pages/PaymentsBoard";
import NeedsYouToday from "@/components/NeedsYouToday";
// Kept off the OverviewParts import line further down, which other branches edit.
import { OverviewTasks } from "@/components/OverviewParts";
import EnquiryListC from "@/components/EnquiryListC";
import EnquiryFilterBar from "@/components/EnquiryFilterBar";
import EnquiryDrawerExtras from "@/components/EnquiryDrawerExtras";
import { type UpcomingEventRow } from "@/components/TodayPanel";
import XeroSettingsCard from "@/components/XeroSettingsCard";
import NowBookItConnection from "@/components/NowBookItConnection";
import NbiEventPanel, { NbiEventNotice, nbiPanelId } from "@/components/NbiEventPanel";
import FloorPlanEditor, { type CanvasData } from "@/components/FloorPlanEditor";
import EventSpendSection from "@/components/EventSpendSection";
import XeroPushModal from "@/components/XeroPushModal";
import InvoiceLauncher, { type InvoiceTarget } from "@/components/InvoiceLauncher";
import { NewInvoiceDialog } from "@/components/NewInvoiceDialog";
import { NotificationBell } from "@/components/NotificationBell";
import FollowUpSettings from "@/components/FollowUpSettings";
import { LeadResponseInfo } from "@/components/LeadResponseInfo";
import InboxSettingsCard from "@/components/InboxSettingsCard";
import LeadConversation, { ClientWroteChip, useReplyStatus, type buildReply } from "@/components/LeadConversation";
import { eventFormatLabel, budgetRangeLabel } from "@shared/formFields";
import { PARTIAL_LEAD_NOTE } from "@shared/leadConstants";
import { DEFAULT_PROPOSAL_TEMPLATE, PROPOSAL_SCALAR_TOKENS, PROPOSAL_BLOCK_TOKENS } from "@shared/proposalTemplate";
import { leadFollowUpState, leadDatePassed, followUpDateArrived, CLOSED_LEAD_STATUSES as CLOSED_FOLLOWUP_STATUSES } from "@shared/followUp";
import { awaitingVenue } from "@shared/needsReply";
import MarkReplied, { type MarkRepliedResult } from "@/components/MarkReplied";
import { replyOutcomeText } from "@shared/replyOutcome";
import { composeDraftKey, composeDraftSlot, type ComposeDraftKey } from "@shared/composeDraft";
import { allShownSelected, keepShown, selectableIds } from "@shared/bulkSelection";
import { signatureProfiles, defaultSignatureId, effectiveFromName, signatureLabel, renderSignatureHtml } from "@shared/emailSignatures";
import { contrastRatio, readableOn } from "@shared/contrast";
import { monthGridTarget, monthGridDefaultDay, inShownMonth, monthCellLabel, friendlyDay, statusWords } from "@shared/monthGrid";
import { statusBandFontSize } from "@shared/statusBandFit";
import { CalendarStatusIcon } from "@/components/CalendarStatusIcon";
import { enquirySignal } from "@shared/enquirySignal";
import { parseTaskRules, describeTaskRule, defaultDoneWhenReplied, newTaskRuleId, replaceTaskRule, taskRuleFormValues, taskRuleKey, BOOKED_STATUSES, FUNCTION_PACK_STATUS, TASK_RULE_TRIGGERS } from "@shared/automatedTasks";
import { DEFAULT_FORM_SUCCESS_MESSAGE, DEFAULT_LEAD_FORM_SUBTITLE, DEFAULT_AUTO_REPLY_INTRO } from "@shared/enquiryCopy";
import { FollowUpDateControl } from "@/components/FollowUpDateControl";
import LinkedTasks from "@/components/LinkedTasks";
import { ChecklistTemplateForm } from "@/components/ChecklistTemplateForm";
import { templateItemsFromText, templateItemsToText } from "@shared/checklistTemplate";
import { beoUrl, downloadBeo } from "@/lib/beoUrl";
import { scrollBehavior } from "@/lib/scrollBehavior";
import { formatEventDate, DEFAULT_VENUE_TZ } from "@shared/eventDate";
import BeoPreviewOverlay from "@/components/BeoPreviewOverlay";
import { currency } from "@/lib/money";
import LeadProposals from "@/components/LeadProposals";
import WalkthroughPanel from "@/components/WalkthroughPanel";
import QuickNote from "@/components/QuickNote";
import RecordPaymentButton from "@/components/RecordPaymentDialog";
import ConfirmSpaceDialog from "@/components/ConfirmSpaceDialog";
import EventNextSteps from "@/components/EventNextSteps";
import { savedToastLabel } from "@/lib/editToast";
import ProposalEmailSettings from "@/components/ProposalEmailSettings";
import { FOOD_BILLING_OPTIONS, DRINKS_BILLING_OPTIONS, DEPOSIT_APPLIED_OPTIONS, BILLING_CUSTOM_MAX } from "@shared/billingTerms";
import { ClashDialogHost, promptClashOverride, getClashes } from "@/components/ClashDialog";
import { HoldPanel, HoldTag, DateClashChip, DoubleBookedTag, holdState, fmtHoldDay } from "@/components/DateHold";
import GlobalFinder from "@/components/GlobalFinder";
import EventSearchResults from "@/components/EventSearchResults";
import MovedNote from "@/components/MovedNote";
import { useNow } from "@/hooks/useNow";
import { useEnquiryListState } from "@/hooks/useEnquiryListState";
import {
  EMPTY_FILTERS, LIST_PARAM_KEYS, activeCount, boardRows, effectiveView, enrichRows, keptPlace, listRows, shownListKey, viewCounts, viewDefaultSort,
  type EnquiryFilters, type EnquiryView, type KeptPlace, type LeadLike, type ListCtx, type ListLayout, type ListRow,
} from "@shared/enquiryFilters";
import { LaneDot } from "@/components/EnquiryRow";
import { LANE_INK, LANE_MARK, rowLane } from "@shared/enquiryLane";
import { statusPalette } from "@shared/statusPalette";
import { singleKeyShortcutAllowed, readCalendarShortcutsOn, writeCalendarShortcutsOn } from "@/lib/shortcutGuard";
import { useDashboardHistory } from "@/hooks/useDashboardHistory";

// ─── Contact Form Config ─────────────────────────────────────────────────────
import { formFieldNames, mergeFormFields, type FormFieldDef } from "@shared/formFields";
import { LockOpen } from "lucide-react";
import { smtpSettingsErrors, venueDetailsErrors } from "@shared/settingsValidation";
import { focusFirstError, useFieldErrorAria } from "@/lib/fieldErrorAria";
import { closeMenuOnEscape, onArrowChoose } from "@/lib/rovingKeys";
import { holdTyping } from "@/lib/sessionExpiry";
// Overview + Calendar redesign pieces.
import { AlertTriangle } from "lucide-react";
import { hhmmLabel } from "@/lib/overviewDates";
import { CalendarLegend, CalendarDayPanel, calSignal, calChipStyle, CalDot, CalMark, CalSig, calBtn, calBtnPrimary, calBtnSmall, calPill, CAL_TONE, type CalDayEvent, type CalDayClash } from "@/components/CalendarParts";
import { OverviewSummaryStrip, OverviewNeedsToday, OverviewNewEnquiries, OverviewToday, OverviewSetup } from "@/components/OverviewParts";
import { needsTodayEnquiries } from "@shared/needsToday";

const FORM_FONTS = [
  { key: 'inter', label: 'Modern', sub: 'Inter / Sans-serif' },
  { key: 'serif', label: 'Elegant', sub: 'Georgia / Serif' },
  { key: 'cormorant', label: 'Classic', sub: 'Cormorant Garamond' },
  { key: 'dm', label: 'Refined', sub: 'DM Serif Display' },
];

const PIPELINE_STAGES = [
  { key: "new", label: "NEW", color: "border-amber-400 bg-amber-100 text-amber-900" },
  { key: "contacted", label: "CONTACTED", color: "border-sky-400 bg-sky-100 text-sky-800" },
  { key: "proposal_sent", label: "PROPOSAL SENT", color: "border-blue-600 bg-blue-100 text-blue-900" },
  { key: "negotiating", label: "NEGOTIATING", color: "border-orange-400 bg-orange-100 text-orange-800" },
  { key: "booked", label: "CONFIRMED", color: "border-blue-500 bg-blue-100 text-blue-800" },
  { key: "lost", label: "LOST", color: "border-stone-400 bg-stone-200 text-stone-700" },
];

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

// Relative "time ago" for enquiry cards (uses lead.createdAt).
/** "18:30" → "6:30 pm". */
function fmtHhmm(hhmm: string | null | undefined): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '');
  if (!m) return hhmm ?? '';
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'am' : 'pm'}`;
}

function fmtAgo(date: any): string {
  if (!date) return "";
  const then = new Date(date).getTime();
  if (isNaN(then)) return "";
  const diff = Date.now() - then;
  if (diff < 60000) return "just now";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  const wks = Math.floor(days / 7);
  if (wks < 5) return `${wks}w ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

// Format a lead budget as a NZD figure (e.g. "$18,500"); null when absent/zero.
function fmtBudget(v: any): string | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!isFinite(n) || n === 0) return null;
  return `$${n.toLocaleString("en-NZ", { maximumFractionDigits: 0 })}`;
}

// A lead's ad-click attribution (gclid/gbraid/wbraid/fbclid/utm_*), captured
// by the embed loader off the venue's own page — never guaranteed to be
// there (most leads are organic), so every caller treats this as optional.
function adAttribution(lead: any): { label: string; clickId: string | null } | null {
  if (!lead) return null;
  if (lead.gclid) return { label: "Google Ads", clickId: lead.gclid };
  if (lead.gbraid) return { label: "Google Ads (app)", clickId: lead.gbraid };
  if (lead.wbraid) return { label: "Google Ads (web, privacy-safe)", clickId: lead.wbraid };
  if (lead.fbclid) return { label: "Meta / Facebook Ads", clickId: lead.fbclid };
  if (lead.utmSource) {
    const label = lead.utmCampaign ? `${lead.utmSource} · ${lead.utmCampaign}` : lead.utmSource;
    return { label, clickId: null };
  }
  return null;
}

// True for a lead the embed wizard autosaved after step 1 (name + email)
// that never completed step 2 — leads.submit clears this back to null the
// moment that same lead is completed, so a stale "Partial" chip never lingers
// on a lead that's since come in properly.
function isPartialLead(lead: any): boolean {
  return lead?.internalNotes === PARTIAL_LEAD_NOTE;
}

function PartialChip() {
  return (
    <span
      title="Gave a name + email but never finished the enquiry"
      className="font-bebas text-[11px] tracking-widest px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 whitespace-nowrap flex-shrink-0">
      PARTIAL
    </span>
  );
}

// A new enquiry nobody has replied to yet (no email out, no status change) —
// independent of the unread badge, which clears as soon as the lead is opened.
// "How did they find you?" choices for a manually added enquiry. Values match
// the Enquiry Source picker in the lead detail panel, so both read the same.
const MANUAL_ENQUIRY_SOURCES = ["Phone", "Walk-In", "Email", "Instagram", "Word of Mouth / Referral", "Website", "Other"];

function NeedsReplyChip() {
  return (
    <span
      title="Nobody has replied yet. Replied by phone or your own email? Use Mark as replied."
      className="font-bebas text-[11px] leading-none tracking-widest px-1.5 py-1 rounded bg-sky-100 text-sky-900 whitespace-nowrap flex-shrink-0">
      NEEDS REPLY
    </span>
  );
}

// ── Kanban Stage Customisation Dialog ─────────────────────────────────────
function KanbanSettingsDialog({
  open, onClose, allStages, currentPrefs, onSave,
}: {
  open: boolean;
  onClose: () => void;
  allStages: { key: string; label: string; color: string; swatch?: string }[];
  currentPrefs: { visible: string[]; order: string[] } | null;
  onSave: (prefs: { visible: string[]; order: string[] }) => void;
}) {
  const initialOrder = React.useMemo(() => {
    if (currentPrefs?.order?.length) {
      const ordered = currentPrefs.order.map(k => allStages.find(s => s.key === k)).filter(Boolean) as typeof allStages;
      const rest = allStages.filter(s => !currentPrefs.order.includes(s.key));
      return [...ordered, ...rest];
    }
    return allStages;
  }, [allStages, currentPrefs]);

  const [order, setOrder] = React.useState<typeof allStages>(initialOrder);
  const [visible, setVisible] = React.useState<Set<string>>(() => {
    if (currentPrefs?.visible?.length) return new Set(currentPrefs.visible);
    return new Set(allStages.map(s => s.key));
  });

  function moveUp(i: number) {
    if (i === 0) return;
    setOrder(prev => { const a = [...prev]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; return a; });
  }
  function moveDown(i: number) {
    if (i === order.length - 1) return;
    setOrder(prev => { const a = [...prev]; [a[i], a[i + 1]] = [a[i + 1], a[i]]; return a; });
  }
  function toggleVisible(key: string) {
    setVisible(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="font-inter text-base font-bold text-gray-900">Customise Pipeline Columns</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-gray-500 -mt-2 mb-3">Choose which stages to show and drag to reorder them.</p>
        <div className="space-y-1.5 max-h-80 overflow-y-auto">
          {order.map((stage, i) => (
            <div key={stage.key}
              className="flex items-center gap-2 p-2.5 rounded-lg border border-border bg-white hover:bg-gray-50 transition-colors">
              <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: stage.swatch ?? '#d4c5a9' }} />
              <span className="flex-1 font-inter text-sm font-medium text-gray-800">{stage.label}</span>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button onClick={() => moveUp(i)} disabled={i === 0}
                  className="p-0.5 text-gray-500 hover:text-gray-800 disabled:opacity-20 transition-colors">
                  <MoveUp className="w-3.5 h-3.5" />
                </button>
                <button onClick={() => moveDown(i)} disabled={i === order.length - 1}
                  className="p-0.5 text-gray-500 hover:text-gray-800 disabled:opacity-20 transition-colors">
                  <MoveDown className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => toggleVisible(stage.key)}
                  className={`ml-1 w-8 h-4 rounded-full transition-colors relative flex-shrink-0 ${visible.has(stage.key) ? 'bg-sage-green' : 'bg-gray-200'}`}>
                  <span className={`absolute top-0.5 w-3 h-3 rounded-full bg-white shadow-sm transition-transform ${visible.has(stage.key) ? 'translate-x-4' : 'translate-x-0.5'}`} />
                </button>
              </div>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2 pt-3 border-t border-border">
          <button
            onClick={() => { onSave({ visible: Array.from(visible), order: order.map(s => s.key) }); onClose(); }}
            className="flex-1 bg-sage-green text-white font-inter text-sm font-semibold py-2 rounded-lg hover:bg-sage-dark transition-colors">
            Save
          </button>
          <button
            onClick={() => { onSave({ visible: allStages.map(s => s.key), order: allStages.map(s => s.key) }); onClose(); }}
            className="font-inter text-xs text-gray-600 hover:text-gray-900 px-3 py-2">
            Reset
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}


// ── Helper: redirects the "menu" top-level tab to Settings > Menu & Catalogue ──
function MenuTabRedirect({ setTab, setSettingsSubTab }: {
  setTab: (t: "settings") => void;
  setSettingsSubTab: (t: "menu") => void;
}) {
  useEffect(() => {
    setTab("settings");
    setSettingsSubTab("menu");
  }, []);
  return null;
}

// ── API Tokens (Claude / MCP integration) ────────────────────────────────
function ApiTokensSection() {
  const [newName, setNewName] = React.useState("");
  const [newToken, setNewToken] = React.useState<string | null>(null);
  const { data: tokens, refetch } = trpc.apiTokens.list.useQuery();
  const createMutation = trpc.apiTokens.create.useMutation({
    onSuccess: (r: any) => { setNewToken(r.token); setNewName(""); refetch(); },
    onError: (e: any) => toast.error(e?.message || "Failed to create token"),
  });
  const revokeMutation = trpc.apiTokens.revoke.useMutation({
    onSuccess: () => { toast.success("Token revoked"); refetch(); },
  });
  const mcpUrl = `${typeof window !== 'undefined' ? window.location.origin : 'https://venueflowhq.com'}/mcp`;

  return (
    <div className="dante-card overflow-hidden">
      <div className="p-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded bg-[#f3eee2] flex items-center justify-center flex-shrink-0">
            <span className="font-bebas text-[#8a5f18] text-sm tracking-wider">AI</span>
          </div>
          <div>
            <div className="font-cormorant font-semibold text-base text-ink">Claude / MCP Connector</div>
            <div className="font-dm text-xs text-ink/60">Let Claude read and update your leads, bookings, runsheets and dietaries via the Model Context Protocol.</div>
          </div>
        </div>
      </div>
      <div className="border-t border-gold/20 bg-cream/40 p-5 space-y-4">
        <div>
          <div className="font-bebas text-xs tracking-widest text-sage mb-1">MCP SERVER URL</div>
          <div className="flex items-center gap-2">
            <code className="font-mono text-xs bg-white border border-gold/30 px-3 py-2 flex-1 truncate">{mcpUrl}</code>
            <button onClick={() => { navigator.clipboard.writeText(mcpUrl); toast.success("Copied"); }}
              className="font-bebas tracking-widest text-xs px-3 py-2 border border-gold/30 hover:bg-gold/10">COPY</button>
          </div>
          <p className="font-dm text-[12px] text-ink/70 mt-1">In Claude Desktop or Claude.ai, add this as a custom MCP connector with HTTP transport. Use a token below as the bearer auth header.</p>
        </div>

        <div className="border-t border-gold/20 pt-4">
          <div className="font-bebas text-xs tracking-widest text-forest mb-2">CREATE NEW TOKEN</div>
          <div className="flex items-center gap-2">
            <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. Claude Desktop" aria-label="New token name"
              className="flex-1 font-dm text-sm border border-gold/30 px-3 py-2 bg-white focus:outline-none focus:border-forest" />
            <button onClick={() => newName.trim() && createMutation.mutate({ name: newName.trim() })}
              disabled={!newName.trim() || createMutation.isPending}
              className="btn-forest font-bebas tracking-widest text-xs px-4 py-2 text-cream disabled:opacity-50">
              {createMutation.isPending ? 'CREATING…' : 'CREATE TOKEN'}
            </button>
          </div>
          {newToken && (
            <div className="mt-3 bg-amber-50 border border-amber-300 p-3">
              <div className="font-bebas text-xs tracking-widest text-amber-800 mb-1">COPY THIS TOKEN NOW — IT WON'T BE SHOWN AGAIN</div>
              <div className="flex items-center gap-2">
                <code className="font-mono text-[12px] bg-white border border-amber-300 px-2 py-1.5 flex-1 break-all">{newToken}</code>
                <button onClick={() => { navigator.clipboard.writeText(newToken); toast.success("Copied"); }}
                  className="font-bebas tracking-widest text-xs px-3 py-1.5 border border-amber-400 bg-white hover:bg-amber-100">COPY</button>
                <button onClick={() => setNewToken(null)} className="font-bebas tracking-widest text-xs px-2 py-1.5 text-amber-800 hover:underline">DISMISS</button>
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-gold/20 pt-4">
          <div className="font-bebas text-xs tracking-widest text-forest mb-2">ACTIVE TOKENS</div>
          {(!tokens || tokens.length === 0) ? (
            <div className="font-dm text-xs text-ink/70 italic">No tokens yet.</div>
          ) : (
            <div className="space-y-2">
              {tokens.map((t: any) => (
                <div key={t.id} className="flex items-center justify-between bg-white border border-gold/20 px-3 py-2">
                  <div className="min-w-0">
                    <div className="font-dm text-sm text-ink truncate">{t.name} {t.revokedAt ? <span className="text-red-600 text-xs">(revoked)</span> : null}</div>
                    <div className="font-mono text-[12px] text-ink/60">{t.prefix}…{t.lastUsedAt ? ` · last used ${new Date(t.lastUsedAt).toLocaleDateString()}` : ''}</div>
                  </div>
                  {!t.revokedAt && (
                    <button onClick={() => { if (confirm(`Revoke "${t.name}"?`)) revokeMutation.mutate({ id: t.id }); }}
                      className="font-bebas tracking-widest text-xs px-3 py-1.5 border border-red-300 text-red-700 hover:bg-red-50">REVOKE</button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Settings Sidebar (Perfect Venue style) ─────────────────────────────────
function WaitlistPanel() {
  const waitlistData = trpc.waitlist.list.useQuery();
  const entries = waitlistData.data ?? [];
  return (
    <div className="max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h1 className="font-cormorant text-3xl font-semibold text-ink">Waitlist</h1>
        <span className="font-bebas tracking-widest text-xs text-forest bg-forest/10 px-3 py-1.5 rounded">{entries.length} {entries.length === 1 ? 'ENTRY' : 'ENTRIES'}</span>
      </div>
      {waitlistData.isLoading ? (
        <div className="text-center py-16 text-gray-600 text-sm">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="text-center py-16 text-gray-600 text-sm">No waitlist entries yet.</div>
      ) : (
        <div className="bg-white border border-border rounded overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-ivory-sand">
                <th className="text-left px-4 py-3 font-bebas tracking-widest text-xs text-gray-500">Name</th>
                <th className="text-left px-4 py-3 font-bebas tracking-widest text-xs text-gray-500">Email</th>
                <th className="text-left px-4 py-3 font-bebas tracking-widest text-xs text-gray-500">Venue</th>
                <th className="text-left px-4 py-3 font-bebas tracking-widest text-xs text-gray-500">Message</th>
                <th className="text-left px-4 py-3 font-bebas tracking-widest text-xs text-gray-500">Date</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e: any, i: number) => (
                <tr key={e.id} className={`border-b border-border last:border-0 ${i % 2 === 0 ? 'bg-white' : 'bg-ivory-sand/40'}`}>
                  <td className="px-4 py-3 font-dm text-ink">{e.name}</td>
                  <td className="px-4 py-3 text-forest">
                    <a href={`mailto:${e.email}`} className="hover:underline">{e.email}</a>
                  </td>
                  <td className="px-4 py-3 text-gray-600">{e.venueName ?? '—'}</td>
                  <td className="px-4 py-3 text-gray-500 max-w-xs truncate">{e.message ?? '—'}</td>
                  <td className="px-4 py-3 text-gray-600 text-xs whitespace-nowrap">
                    {new Date(e.createdAt).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Space price guidance shown on the public enquiry form — shared by the
 *  Add and Edit space dialogs. Off by default: prices only go public when
 *  the venue switches them on. */
type SpacePricingForm = { minSpend: string; minSpendWeekend: string; packagesFromPp: string; showPricingOnForm: boolean; name: string };
function SpacePricingFields<T extends SpacePricingForm>({ form, setForm }: { form: T; setForm: (fn: (f: T) => T) => void }) {
  const money = (v: string) => `$${Number(v).toLocaleString('en-NZ')}`;
  const preview = [
    form.name || 'This space',
    form.minSpend && form.minSpendWeekend ? `minimum spend from ${money(form.minSpend)} (${money(form.minSpendWeekend)} Fri & Sat)`
      : form.minSpend ? `minimum spend ${money(form.minSpend)}`
      : form.minSpendWeekend ? `minimum spend ${money(form.minSpendWeekend)} Fri & Sat` : '',
    form.packagesFromPp ? `packages from ${money(form.packagesFromPp)} pp` : '',
  ].filter(Boolean).join(' · ');
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 items-end">
        <div>
          <label htmlFor="space-min-spend-weekend" className="font-bebas text-xs tracking-widest text-sage block mb-1">FRI &amp; SAT MIN SPEND</label>
          <Input id="space-min-spend-weekend" type="number" min={0} inputMode="decimal" value={form.minSpendWeekend}
            onChange={e => setForm(f => ({ ...f, minSpendWeekend: e.target.value }))}
            placeholder="Optional" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
        </div>
        <div>
          <label htmlFor="space-packages-from" className="font-bebas text-xs tracking-widest text-sage block mb-1">PACKAGES FROM ($PP)</label>
          <Input id="space-packages-from" type="number" min={0} inputMode="decimal" value={form.packagesFromPp}
            onChange={e => setForm(f => ({ ...f, packagesFromPp: e.target.value }))}
            placeholder="65" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
        </div>
      </div>
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input type="checkbox" checked={form.showPricingOnForm}
          onChange={e => setForm(f => ({ ...f, showPricingOnForm: e.target.checked }))}
          className="w-4 h-4 mt-0.5 accent-forest shrink-0" />
        <span>
          <span className="font-dm text-sm text-ink block">Show pricing on the enquiry form</span>
          <span className="font-dm text-xs text-stone block mt-0.5">Clients see one short line when they pick this space or enter guests, so they can self-qualify.</span>
        </span>
      </label>
      {form.showPricingOnForm && preview.includes('·') && (
        <p className="font-dm text-xs italic text-stone bg-linen px-3 py-2">{preview}</p>
      )}
    </div>
  );
}

function SettingsSidebar({ settingsSubTab, setSettingsSubTab, venueName, venueLogoUrl, isAdmin = false, canManageAccount = true }: {
  settingsSubTab: string;
  setSettingsSubTab: (t: any) => void;
  venueName?: string;
  venueLogoUrl?: string;
  // The VenueFlowHQ marketing waitlist is the platform owner's, not a venue's.
  isAdmin?: boolean;
  // Only account managers (owner / full-access login) see the owner-only
  // sub-tabs: Brand Pack, Team / Account Logins and Integrations. A manager
  // team link gets everything else.
  canManageAccount?: boolean;
}) {
  // Grouped by what you're trying to do, not in the order they were built.
  const rawGroups = [
    { label: "Your venue", items: [
      { id: "venue", label: "Venue" },
      ...(canManageAccount ? [{ id: "brand-pack", label: "Brand Pack" }] : []),
      { id: "floor-plans", label: "Floor Plans" },
      { id: "menu", label: "Menu & Catalogue" },
      { id: "taxes", label: "Taxes & Fees" },
    ]},
    { label: "Enquiries & sales", items: [
      { id: "lead-form", label: "Contact Form" },
      { id: "statuses", label: "Enquiry Statuses" },
      ...(isAdmin ? [{ id: "waitlist", label: "Waitlist" }] : []),
      { id: "templates", label: "Templates" },
      { id: "follow-ups", label: "Follow-ups" },
      { id: "automated-tasks", label: "Automated Tasks" },
    ]},
    { label: "Email & team", items: [
      { id: "email", label: "Email" },
      { id: "staff-emails", label: "BEO Email Recipients" },
      ...(canManageAccount ? [{ id: "team", label: "Team" }] : []),
    ]},
    // Billing was a static placeholder card — removed until there's real billing.
    ...(canManageAccount ? [{ label: "Account", items: [
      { id: "integrations", label: "Integrations" },
    ]}] : []),
  ];
  // Drop any group left with no items (e.g. "Account" for a manager).
  const groups = rawGroups.filter(g => g.items.length > 0);
  const items = groups.flatMap(g => g.items);
  const currentLabel = items.find(i => i.id === settingsSubTab)?.label ?? 'Settings';
  return (
    <>
      {/* Mobile: dropdown selector + external links (mirrors desktop sidebar) */}
      <div className="md:hidden border-b border-border bg-white px-4 py-3 space-y-2">
        <select
          value={settingsSubTab}
          onChange={e => setSettingsSubTab(e.target.value as any)}
          aria-label="Settings section"
          className="w-full font-inter text-sm border border-border rounded-lg px-3 py-2 bg-white text-gray-800 focus:outline-none focus:ring-2 focus:ring-sage-green/40"
        >
          {groups.map(g => (
            <optgroup key={g.label} label={g.label}>
              {g.items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </optgroup>
          ))}
        </select>
        {/* External links — these are full-page routes, not settings sub-tabs,
            so we render them as buttons rather than smuggling them into the
            <select> above. Without these, mobile users had no way to reach
            /daily-checklists at all. */}
        <InstallAppHint />
        {/* One scrolling row of chips, not a stack of big buttons: the five of them
            filled the first ~400px of every settings page on a phone, pushing the
            setting you came for below the fold. */}
        <div className="flex gap-2 overflow-x-auto -mx-1 px-1 pb-1" role="group" aria-label="Shortcuts">
          {/* Reports isn't in the phone's bottom bar — this is its way in. */}
          <a href="/dashboard?tab=reports"
            className="shrink-0 whitespace-nowrap flex items-center gap-1.5 px-3 min-h-[40px] font-inter text-sm font-medium text-sage-dark bg-sage-tint border border-sage-green/30 rounded-full hover:bg-sage-tint/80 transition-colors">
            Reports
          </a>
          <a href="/staff-links"
            className="shrink-0 whitespace-nowrap flex items-center gap-1.5 px-3 min-h-[40px] font-inter text-sm font-medium text-sage-dark bg-sage-tint border border-sage-green/30 rounded-full hover:bg-sage-tint/80 transition-colors">
            Staff Portal Links
          </a>
          <a href="/daily-checklists"
            className="shrink-0 whitespace-nowrap flex items-center gap-1.5 px-3 min-h-[40px] font-inter text-sm font-medium text-sage-dark bg-sage-tint border border-sage-green/30 rounded-full hover:bg-sage-tint/80 transition-colors">
            Daily Checklists
            <ExternalLink className="w-3.5 h-3.5 opacity-60" aria-hidden="true" />
          </a>
          <a href="/eon-report.html" target="_blank" rel="noopener noreferrer"
            className="shrink-0 whitespace-nowrap flex items-center gap-1.5 px-3 min-h-[40px] font-inter text-sm font-medium text-gray-600 bg-gray-50 border border-border rounded-full hover:bg-gray-100 transition-colors">
            EON Report
            <ExternalLink className="w-3.5 h-3.5 opacity-60" aria-hidden="true" />
          </a>
          <a href="/ordering-guide.html" target="_blank" rel="noopener noreferrer"
            className="shrink-0 whitespace-nowrap flex items-center gap-1.5 px-3 min-h-[40px] font-inter text-sm font-medium text-gray-600 bg-gray-50 border border-border rounded-full hover:bg-gray-100 transition-colors">
            Ordering Guide
            <ExternalLink className="w-3.5 h-3.5 opacity-60" aria-hidden="true" />
          </a>
        </div>
      </div>
      {/* Desktop: sidebar */}
      <aside aria-label="Settings sections" className="hidden md:flex w-52 bg-ivory-sand border-r border-border flex-shrink-0 flex-col">
        {/* Venue logo + name */}
        <div className="px-4 py-4 flex items-center gap-3 border-b border-border">
          <div className="w-10 h-10 rounded-full bg-sage-tint border border-sage-green/30 flex items-center justify-center flex-shrink-0 overflow-hidden">
            {venueLogoUrl ? (
              <img src={venueLogoUrl} alt="logo" className="w-full h-full object-cover" />
            ) : (
              <span className="font-bebas text-sage-dark text-sm">{(venueName ?? 'V').charAt(0)}</span>
            )}
          </div>
          <span className="font-dm text-sm font-semibold text-ink truncate">{venueName ?? 'Your Venue'}</span>
        </div>
        <div className="flex-1 overflow-auto py-2">
          {groups.map(g => (
            <div key={g.label} className="mb-1" role="group" aria-labelledby={`settings-group-${g.label.replace(/\W+/g, '-')}`}>
              <div id={`settings-group-${g.label.replace(/\W+/g, '-')}`} className="px-4 pt-3 pb-1 font-bebas tracking-widest text-[11px] text-ink/55">{g.label.toUpperCase()}</div>
              {g.items.map(item => (
                <button
                  key={item.id}
                  onClick={() => setSettingsSubTab(item.id as any)}
                  aria-current={settingsSubTab === item.id ? "page" : undefined}
                  className={`w-full text-left px-4 py-1.5 font-dm text-sm transition-colors ${
                    settingsSubTab === item.id
                      ? "bg-sage-tint text-sage-dark font-semibold border-l-2 border-sage-green pl-[calc(1rem-2px)]"
                      : "text-gray-600 hover:text-gray-900 hover:bg-gray-50 border-l-2 border-transparent"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ))}
          <div className="my-2 border-t border-border" />
          <div className="px-4 pt-2 pb-1 font-bebas tracking-widest text-[11px] text-ink/55">TOOLS &amp; GUIDES</div>
          <a
            href="/daily-checklists"
            className="w-full text-left px-4 py-2 font-dm text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-50 border-l-2 border-transparent flex items-center justify-between group"
          >
            Daily Checklists
            <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-60 transition-opacity" />
          </a>
          <a
            href="/staff-links"
            className="w-full text-left px-4 py-2 font-dm text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-50 border-l-2 border-transparent flex items-center justify-between group"
          >
            Staff Portal Links
            <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-60 transition-opacity" />
          </a>
          <a
            href="/eon-report.html"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full text-left px-4 py-2 font-dm text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-50 border-l-2 border-transparent flex items-center justify-between group"
          >
            EON Report
            <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-60 transition-opacity" />
          </a>
          <a
            href="/ordering-guide.html"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full text-left px-4 py-2 font-dm text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-50 border-l-2 border-transparent flex items-center justify-between group"
          >
            Ordering Guide
            <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-60 transition-opacity" />
          </a>
        </div>
      </aside>
    </>
  );
}

async function compressToDataUrl(file: File, maxW: number, maxH: number, quality = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.type === 'image/svg+xml') {
      const reader = new FileReader();
      reader.onload = e => resolve(e.target?.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
      return;
    }
    const img = new Image();
    const blobUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(blobUrl);
      const ratio = Math.min(maxW / img.width, maxH / img.height, 1);
      const w = Math.round(img.width * ratio);
      const h = Math.round(img.height * ratio);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(blobUrl); reject(new Error('Failed to load image')); };
    img.src = blobUrl;
  });
}

// Event side panel field styling. Field labels are quiet sentence-case so the
// values carry the eye; only section titles keep the tracked-caps brand style.
// The pencil gets padding (and matching negative margin, so layout doesn't
// shift) to lift its hit area from 12px to the 24px minimum.
const DRAWER_LABEL = "font-dm text-xs font-medium text-ink/60";
// A side-panel field counts as filled in when it has a real value (0 guests or
// a $0 minimum spend count as not set).
const hasDrawerValue = (v: unknown) => v !== null && v !== undefined && v !== "" && Number(v) !== 0;
const DRAWER_PENCIL = "p-1.5 -m-1.5 rounded text-ink/55 hover:text-forest hover:bg-linen";
const DRAWER_VALUE_BTN = "text-left rounded-sm hover:bg-linen/70 -mx-1 px-1 transition-colors";
// Basic shape check for a client email typed into an edit form.
const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
const BAD_EMAIL_MSG = "That email doesn't look right. Check it and try again.";

/**
 * One collapsible block of the event side panel. The header is a single
 * full-width button (title + a one-line summary shown only while collapsed +
 * chevron), so a closed section still tells you what's in it. `action` is an
 * optional small control that sits to the right of the header, outside the
 * toggle, so it doesn't open/close the section.
 */
function DrawerSection({ id, title, icon, summary, open, onToggle, action, children }: {
  id: string;
  title: string;
  icon?: React.ReactNode;
  summary?: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const panelId = `drawer-sec-${id}`;
  return (
    <section className="border border-gold/25 bg-white rounded-md overflow-hidden">
      <div className="flex items-center">
        <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={panelId}
          className="flex-1 min-w-0 flex items-center gap-2 px-3 py-2.5 text-left hover:bg-linen/60 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-forest">
          {icon && <span className="text-forest flex-shrink-0 [&>svg]:w-3.5 [&>svg]:h-3.5">{icon}</span>}
          <span className="font-bebas tracking-widest text-xs text-ink flex-shrink-0">{title}</span>
          {!open && summary ? <span className="font-dm text-xs text-ink/70 truncate min-w-0">{summary}</span> : null}
          <ChevronDown className={`ml-auto w-4 h-4 flex-shrink-0 text-ink/70 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {action ? <div className="pr-3 flex-shrink-0">{action}</div> : null}
      </div>
      {open && <div id={panelId} className="px-3 pb-3 pt-2 border-t border-gold/15">{children}</div>}
    </section>
  );
}

/** A DrawerSection for bookings; a plain headed block for enquiries, whose
 *  actions are the main thing you came for and shouldn't be tucked away. */
function SectionOrPlain({ asSection, heading, ...rest }: Omit<React.ComponentProps<typeof DrawerSection>, 'title'> & { asSection: boolean; heading: string }) {
  if (asSection) return <DrawerSection {...rest} title={heading} />;
  return (
    <div>
      <div className="font-bebas text-xs tracking-widest text-ink/70 mb-2">{heading}</div>
      {rest.children}
    </div>
  );
}

function PostEventSpendPrompt() {
  const utils = trpc.useUtils();
  const { data: pending } = trpc.bookings.pendingSpend.useQuery();
  const recordSpend = trpc.bookings.recordActualSpend.useMutation({
    onSuccess: () => { utils.bookings.pendingSpend.invalidate(); toast.success('Actual spend recorded'); },
    onError: (e) => toast.error(e.message ?? 'Failed to save'),
  });
  const dismiss = trpc.bookings.dismissSpendPrompt.useMutation({
    onSuccess: () => utils.bookings.pendingSpend.invalidate(),
  });
  const [drafts, setDrafts] = useState<Record<number, { spend: string; notes: string }>>({});
  if (!pending || pending.length === 0) return null;
  return (
    <div className="dante-card p-5 border-l-4 border-l-amber-500 bg-amber-50/40">
      <div className="flex items-start gap-3 mb-3">
        <DollarSign className="w-5 h-5 text-amber-700 flex-shrink-0 mt-0.5" />
        <div className="flex-1">
          <div className="font-cormorant text-lg font-semibold text-ink">Record actual spend</div>
          <div className="font-dm text-xs text-ink/60">
            {pending.length} {pending.length === 1 ? 'event' : 'events'} finished 2+ days ago without a final spend recorded — track what was actually paid for accurate reporting.
          </div>
        </div>
      </div>
      <div className="space-y-2">
        {pending.map((b: any) => {
          const draft = drafts[b.id] ?? { spend: '', notes: '' };
          const dateStr = b.eventDate ? new Date(b.eventDate).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
          const quoted = b.totalNzd ? Number(b.totalNzd) : null;
          return (
            <div key={b.id} className="flex flex-wrap items-center gap-2 p-3 bg-white border border-amber-200/60">
              <div className="flex-1 min-w-[180px]">
                <div className="font-dm text-sm font-medium text-ink">{b.firstName} {b.lastName ?? ''}</div>
                <div className="font-dm text-xs text-ink/70">{dateStr}{quoted ? ` · Quoted $${quoted.toLocaleString()}` : ''}</div>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-dm text-sm text-ink/60">$</span>
                <input
                  type="number"
                  inputMode="decimal"
                  placeholder="0.00"
                  aria-label={`Final spend for ${b.firstName} ${b.lastName ?? ''}`.trim()}
                  value={draft.spend}
                  onChange={e => setDrafts(d => ({ ...d, [b.id]: { ...draft, spend: e.target.value } }))}
                  className="w-28 border border-gold/30 px-2 py-1 text-sm font-dm rounded-none focus:outline-none focus:border-forest"
                />
                <input
                  type="text"
                  placeholder="Notes (optional)"
                  aria-label={`Notes for ${b.firstName} ${b.lastName ?? ''}`.trim()}
                  value={draft.notes}
                  onChange={e => setDrafts(d => ({ ...d, [b.id]: { ...draft, notes: e.target.value } }))}
                  className="w-40 border border-gold/30 px-2 py-1 text-sm font-dm rounded-none focus:outline-none focus:border-forest"
                />
                <button
                  type="button"
                  onClick={() => {
                    const num = parseFloat(draft.spend);
                    if (!isFinite(num) || num < 0) { toast.error('Enter a valid amount'); return; }
                    recordSpend.mutate({ id: b.id, actualSpend: num, actualSpendNotes: draft.notes || undefined });
                  }}
                  disabled={recordSpend.isPending}
                  className="font-bebas tracking-widest text-[11px] px-3 py-1.5 bg-forest text-cream hover:bg-forest-dark transition-colors disabled:opacity-50">
                  SAVE
                </button>
                <button
                  type="button"
                  onClick={() => dismiss.mutate({ id: b.id })}
                  title="Dismiss"
                  className="text-ink/65 hover:text-ink transition-colors p-1">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Space picker that supports selecting MULTIPLE spaces (e.g. Bar + Restaurant
 * for a full-venue event). The value is stored as a comma-joined string in the
 * existing `spaceName` field (e.g. "Restaurant, Bar"), so no schema change and
 * all existing displays keep working. Includes a one-click "Full Venue"
 * shortcut that selects every space.
 */
function SpaceMultiSelect({ value, onChange, spaces, invalid }: {
  value: string;
  onChange: (v: string) => void;
  spaces: any[];
  invalid?: boolean;
}) {
  const names: string[] = spaces.map((s: any) => s.name);
  const selected = (value || "").split(",").map(s => s.trim()).filter(Boolean);
  const toggle = (name: string) => {
    const set = new Set(selected);
    set.has(name) ? set.delete(name) : set.add(name);
    // Keep results in the configured space order so it's consistent.
    onChange(names.filter(n => set.has(n)).join(", "));
  };
  const allSelected = names.length > 0 && names.every(n => selected.includes(n));
  return (
    <div className={`border rounded-md p-2.5 bg-white ${invalid ? "border-amber-500 ring-1 ring-amber-500/30" : "border-gold/30"}`}>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {spaces.map((s: any) => (
          // The whole label is the tap target: 44px tall on a phone, 24px with a mouse.
          <label key={s.id} className="flex items-center gap-1.5 min-h-[44px] md:min-h-[24px] cursor-pointer text-xs font-dm text-ink/80 hover:text-ink">
            <input type="checkbox" checked={selected.includes(s.name)} onChange={() => toggle(s.name)} className="accent-forest w-3.5 h-3.5" />
            {s.name}
          </label>
        ))}
      </div>
      {spaces.length > 1 && (
        <button type="button" onClick={() => onChange(allSelected ? "" : names.join(", "))}
          className="mt-2 font-bebas tracking-widest text-[11px] text-forest hover:underline">
          <span aria-hidden="true">{allSelected ? "✕ " : "⛶ "}</span>{allSelected ? "CLEAR ALL" : "FULL VENUE (ALL SPACES)"}
        </button>
      )}
    </div>
  );
}

export default function Dashboard() {
  const { user, isAuthenticated, loading, isTeamMember, isStaff, error: authError, refresh: refreshAuth, logout } = useAuth();
  // Only the venue owner (or a full-access account login) manages the account —
  // its logins, team access links, integrations (Xero/NBI/API tokens) and Brand
  // Pack. A team-access-link session (manager or staff) is not an account
  // manager, matching the server's isAccountManager(). The sensitive Settings
  // sub-tabs are hidden from everyone who isn't one; the server refuses the
  // calls regardless.
  const canManageAccount = !isTeamMember && !isStaff;
  const [, setLocation] = useLocation();
  // The shell had no sign-out control at all (the only one lived in the
  // unused DashboardLayout scaffold), so on a shared or borrowed device the
  // session could only be ended by clearing cookies.
  const handleSignOut = async () => {
    try { await logout(); } catch { /* session already gone — fall through */ }
    window.location.href = "/login";
  };
  type DashTab = "overview"|"enquiries"|"pipeline"|"calendar"|"menu"|"settings"|"tasks"|"reports"|"payments";
  type SettingsSubTab = "venue"|"brand-pack"|"lead-form"|"integrations"|"menu"|"templates"|"email"|"staff-emails"|"automated-tasks"|"taxes"|"team"|"billing"|"group-settings"|"profile"|"email-settings"|"floor-plans"|"statuses"|"waitlist"|"follow-ups";
  // "expressbook" is left out on purpose: the feature is unfinished, so an
  // old ?tab=expressbook link falls back to the overview.
  // "contacts" and "expressbook" are gone: Contacts was an empty, unlinked
  // list (repeat clients show on their enquiries instead) and Express Book is
  // unfinished. Old links fall back to the overview.
  const DASH_TABS: readonly DashTab[] = ["overview","enquiries","pipeline","calendar","menu","settings","tasks","reports","payments"];
  const SETTINGS_SUB_TABS: readonly SettingsSubTab[] = ["venue","brand-pack","lead-form","integrations","menu","templates","email","staff-emails","automated-tasks","taxes","team","group-settings","floor-plans","statuses","waitlist","follow-ups"];
  // "profile" and "email-settings" are mock-ups whose buttons do nothing, so
  // they're no longer reachable by URL (?sub=profile falls back to Venue).
  const isDashTab = (v: string | null): v is DashTab => v !== null && (DASH_TABS as readonly string[]).includes(v);
  const isSettingsSubTab = (v: string | null): v is SettingsSubTab => v !== null && (SETTINGS_SUB_TABS as readonly string[]).includes(v);
  const _qp = new URLSearchParams(window.location.search);
  const _rawTab = _qp.get('tab');
  const _rawSub = _qp.get('sub');
  const _initTab: DashTab = isDashTab(_rawTab) ? (_rawTab === "pipeline" ? "enquiries" : _rawTab) : "overview";
  // (staff are redirected off restricted tabs by the effect below)
  const _initSubTab: SettingsSubTab = isSettingsSubTab(_rawSub) ? _rawSub : "venue";
  const [tab, setTab] = useState<DashTab>(_initTab);
  // A staff login can only use the calendar and tasks; anything else (including
  // a bookmarked ?tab=payments URL) lands on the calendar. The server refuses
  // the underlying data either way — this keeps the UI honest.
  useEffect(() => {
    if (isStaff && tab !== "calendar" && tab !== "tasks") setTab("calendar");
  }, [isStaff, tab]);
  // The standalone Pipeline tab was folded into Enquiries (its kanban view);
  // redirect any bookmarked ?tab=pipeline so it doesn't land on a blank screen.
  useEffect(() => {
    if (tab === "pipeline") setTab("enquiries");
  }, [tab]);
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>(_initSubTab);
  // A manager (or any non-account-manager) who lands on an owner-only sub-tab —
  // e.g. a bookmarked ?sub=integrations — is moved to Venue, so the sidebar and
  // the panel never disagree. The server refuses those calls regardless.
  useEffect(() => {
    if (!canManageAccount && (settingsSubTab === "brand-pack" || settingsSubTab === "team" || settingsSubTab === "integrations")) {
      setSettingsSubTab("venue");
    }
  }, [canManageAccount, settingsSubTab]);
  // A second URL param picks the section WITHIN a settings tab (Venue's
  // Spaces, Menu's catalogue), so a deep link like ?sub=venue&stab=spaces
  // lands on the right section instead of the tab's default.
  const _rawStab = _qp.get('stab');
  const [venueSettingsSection, setVenueSettingsSection] = useState<"details"|"profile"|"spaces">(
    _initSubTab === "venue" && (["details","profile","spaces"] as const).includes(_rawStab as any) ? _rawStab as any : "details");
  const [menuSettingsSection, setMenuSettingsSection] = useState<"packages"|"catalogue">(
    _initSubTab === "menu" && (["packages","catalogue"] as const).includes(_rawStab as any) ? _rawStab as any : "catalogue");
  const [showCatalogAiPanel, setShowCatalogAiPanel] = useState(false);
  const [catalogAiText, setCatalogAiText] = useState("");
  const [catalogPdfLoading, setCatalogPdfLoading] = useState(false);
  const extractTextFromPdf = async (file: File): Promise<string> => {
    const pdfjs: any = await import("pdfjs-dist");
    // Use the bundled worker so it works in production without external CDNs.
    const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    const buf = await file.arrayBuffer();
    const pdf = await pdfjs.getDocument({ data: buf }).promise;
    const totalPages = pdf.numPages;
    const pageCount = Math.min(totalPages, 50);
    const pages: string[] = [];
    try {
      for (let i = 1; i <= pageCount; i++) {
        const page = await pdf.getPage(i);
        try {
          const content = await page.getTextContent();
          // Group text items by approximate line (y position) so prices stay with names.
          const items = (content.items as any[]).filter(it => typeof it.str === "string");
          const lines = new Map<number, Array<{ x: number; str: string }>>();
          for (const it of items) {
            const y = Math.round((it.transform?.[5] ?? 0) * 2) / 2;
            const x = it.transform?.[4] ?? 0;
            if (!lines.has(y)) lines.set(y, []);
            lines.get(y)!.push({ x, str: it.str });
          }
          const sortedYs = [...lines.keys()].sort((a, b) => b - a);
          for (const y of sortedYs) {
            const row = lines.get(y)!.sort((a, b) => a.x - b.x).map(p => p.str).join(" ").replace(/\s+/g, " ").trim();
            if (row) pages.push(row);
          }
        } finally {
          try { page.cleanup?.(); } catch {}
        }
      }
    } finally {
      try { pdf.cleanup?.(); } catch {}
      try { await pdf.destroy?.(); } catch {}
    }
    if (totalPages > 50) {
      toast.info(`PDF has ${totalPages} pages — only the first 50 were processed.`);
    }
    return pages.join("\n");
  };
  const [catalogAiPreview, setCatalogAiPreview] = useState<Array<{ name: string; description?: string; price?: number; pricingType?: 'per_person'|'per_item'; unit?: string; allergens?: string }>>([]);
  const parseFnbForCatalog = trpc.menuCatalog.parseFnbText.useMutation();
  // Secondary enquiry actions (CSV import, bulk select) live in a "⋯" menu so
  // "Add enquiry" reads as the single primary action in the toolbar.
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!actionsMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(e.target as Node)) {
        setActionsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onClick);
    const onKey = (e: KeyboardEvent) => closeMenuOnEscape(e, actionsMenuRef.current, () => setActionsMenuOpen(false));
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onClick); document.removeEventListener('keydown', onKey); };
  }, [actionsMenuOpen]);
  // WIN BACK replaces the list with the win-back panel (lost and quiet
  // enquiries, last year's clients).
  const [showWinBack, setShowWinBack] = useState(false);
  // Enquiries whose status was just changed inline: kept in the list, marked
  // "Moved to <Status> · Undo", until the next view / filter / search / sort change.
  const [movedRows, setMovedRows] = useState<Record<number, { from: string; to: string; place: KeptPlace }>>({});
  const statusPriorRef = useRef<Record<number, string>>({});
  // Where each row was in the list when its status change was asked for, and
  // the list as shown (EnquiryListC keeps it up to date).
  const statusPlaceRef = useRef<Record<number, KeptPlace>>({});
  const enquiryLayoutRef = useRef<ListLayout | null>(null);
  const undoingRef = useRef<Set<number>>(new Set());

  // One responsive enquiry view plus an optional Board. The user toggles only
  // List ↔ Board; the List view renders as the full table on desktop and as a
  // stacked card layout on phones (the 7-column table needs ~700px and would
  // otherwise run off a ~390px screen). We track viewport width and keep
  // leadViewMode in sync so the switch is automatic, never a manual choice.
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 768
  );
  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [leadViewMode, setLeadViewMode] = useState<"list"|"table"|"kanban">(
    () => (typeof window !== "undefined" && window.innerWidth < 768) ? "list" : "table"
  );
  // Keep the responsive view matched to the viewport unless the user is on Board.
  useEffect(() => {
    setLeadViewMode(prev => prev === "kanban" ? prev : (isDesktop ? "table" : "list"));
  }, [isDesktop]);
  // The enquiry ids in the order the list shows them, so the drawer can page
  // prev/next through the same sequence.
  const [enquiryOrder, setEnquiryOrder] = useState<number[]>([]);
  const [showEventsCalendar, setShowEventsCalendar] = useState<boolean>(true);

  // ── Color-code calendar events by space, so it's easy to see *where* a booking
  // is at a glance. Hash the space name into a fixed palette of soft accents
  // (returns a CSS color string usable as borderLeftColor / a small dot).
  const SPACE_PALETTE = ['#2f5488','#996d3d','#5d804d','#a1627d','#7c6ea3','#43817b','#ae6249','#91703a','#627898','#8869a7'];
  // A space's calendar colour: the custom one the venue picked, else a stable
  // auto colour from the name. The map is filled once `spaces` has loaded.
  const autoSpaceColor = (name?: string | null) => {
    if (!name) return null;
    let h = 0; for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return SPACE_PALETTE[h % SPACE_PALETTE.length];
  };
  const spaceColorRef = useRef<Map<string, string>>(new Map());
  const spaceColor = (name?: string | null) => {
    if (!name) return null;
    return spaceColorRef.current.get(name) ?? autoSpaceColor(name);
  };
  // Calendar card colours, as the venue asked: confirmed is green, proposal sent
  // is yellow, and an enquiry whose follow-up is overdue is dark red. Other
  // statuses keep the venue's own colour.
  const CAL_FIXED_FILL: Record<string, string> = {
    booked: "bg-emerald-700 text-white",
    confirmed: "bg-emerald-700 text-white",
    proposal_sent: "bg-yellow-200 text-yellow-900",
  };
  const isOverdueLead = (lead: any) => {
    const sig = enquirySignal(lead, { nowMs: Date.now() });
    return sig.group === "followup" && sig.tone === "red";
  };
  const calCardClasses = (status: string, overdue = false) =>
    overdue ? "bg-red-800 text-white" : (CAL_FIXED_FILL[status] ?? getStatusInfo(status).calClasses);
  // A calendar card shows the colour you set for its space (tint + left bar), so
  // what you choose in Settings is what you see on the calendar. Only a colour
  // the venue has actually chosen counts; spaces without one keep the status colour.
  // An event can use several spaces; the card takes the colour of the first one
  // in its list that has a colour.
  const firstSpaceColor = (name?: string | null): string | undefined =>
    (name ?? "").split(",").map(s => s.trim()).map(n => spaceColorRef.current.get(n)).find(Boolean) || undefined;
  // A card shows its space as a soft tint of the space colour with a solid bar
  // down its left edge, and dark text. (It used to be filled solid, which with a
  // status strip on top made every card two loud colours.) Spaces the venue has
  // not coloured keep the plain status-colour card.
  const spaceCardStyle = (name?: string | null): React.CSSProperties | undefined => {
    const chosen = firstSpaceColor(name);
    if (!chosen) return undefined;
    const h = chosen.replace(/^#/, "");
    const full = h.length === 3 ? h.split("").map(c => c + c).join("") : h.slice(0, 6);
    const ok = /^[0-9a-fA-F]{6}$/.test(full);
    const [r, g, b] = ok ? [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16)) : [200, 200, 200];
    return { background: `rgba(${r}, ${g}, ${b}, 0.16)`, color: "#1f2a24", borderLeft: `4px solid ${chosen}` };
  };
  // The STATUS is its own strip in the status colour (green confirmed, yellow
  // proposal sent, dark red overdue, the venue's own colour otherwise). The body
  // is a pale tint, so the strip can never blend into the space colour. Undefined
  // when the space has no colour: the whole card is then the status colour.
  const statusBandStyle = (status: string, overdue: boolean, spaceName?: string | null): React.CSSProperties | undefined => {
    if (!firstSpaceColor(spaceName)) return undefined;
    const fill = overdue ? "#991b1b"
      : ({ proposal_sent: "#fef08a", booked: "#047857", confirmed: "#047857" } as Record<string, string>)[status]
        ?? (status === "finished" ? "#9ca3af" : (getStatusInfo(status) as any).swatch ?? "#9ca3af");
    // Dark or white text, whichever reads better (the old brightness cut-off
    // put white on the sky-blue Contacted band: 2.1:1).
    return { background: fill, color: readableOn(fill) };
  };
  const [kanbanSettingsOpen, setKanbanSettingsOpen] = useState(false);
  // Lost/cancelled are dead ends, not work — the board hides them until asked
  // (unless the user has saved their own stage choices via CUSTOMISE).
  const [showClosedStages, setShowClosedStages] = useState(false);
  const [kanbanStagePrefs, setKanbanStagePrefs] = useState<{ visible: string[]; order: string[] } | null>(null);
  // ── Events table display prefs (persisted to localStorage) ──────────────
  const EVENT_TABLE_PREFS_KEY = `vf_events_table_prefs_v1_${user?.id ?? "default"}`;
  const DEFAULT_EVENT_TABLE_PREFS = {
    sortBy: "event_date" as "event_date" | "date_booked" | "status",
    sortDir: "asc" as "asc" | "desc",
    // List view mirrors the month grid by default: show every event in the
    // month in view, past and finished included. Previously this hid past and
    // finished/lost events, so a month whose events were all finished showed
    // "No events match" while the grid clearly showed them. Filters stay
    // available as visible, one-tap toggles.
    upcomingOnly: false,
    hideStatuses: [] as string[],
  };
  const [eventTablePrefs, _setEventTablePrefs] = useState<typeof DEFAULT_EVENT_TABLE_PREFS>(() => {
    try {
      const raw = localStorage.getItem(`vf_events_table_prefs_v1_${user?.id ?? "default"}`);
      if (raw) return { ...DEFAULT_EVENT_TABLE_PREFS, ...JSON.parse(raw) };
    } catch {}
    return { ...DEFAULT_EVENT_TABLE_PREFS };
  });
  const setEventTablePrefs = React.useCallback((updates: Partial<typeof DEFAULT_EVENT_TABLE_PREFS>) => {
    _setEventTablePrefs((prev) => {
      const next = { ...prev, ...updates };
      try { localStorage.setItem(EVENT_TABLE_PREFS_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }, [EVENT_TABLE_PREFS_KEY]);
  const eventSortBy = eventTablePrefs.sortBy;
  const eventSortDir = eventTablePrefs.sortDir;
  const [eventStatusFilterOpen, setEventStatusFilterOpen] = useState(false);
  const eventStatusFilterRef = useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (!eventStatusFilterOpen) return;
    const handler = (e: MouseEvent) => {
      if (eventStatusFilterRef.current && !eventStatusFilterRef.current.contains(e.target as Node)) {
        setEventStatusFilterOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    const onKey = (e: KeyboardEvent) => closeMenuOnEscape(e, eventStatusFilterRef.current, () => setEventStatusFilterOpen(false));
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", handler); document.removeEventListener("keydown", onKey); };
  }, [eventStatusFilterOpen]);
  const [selectedLead, setSelectedLead] = useState<any>(null);
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<number>>(new Set());
  const [bulkSelectMode, setBulkSelectMode] = useState(false);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const bulkDeleteCancelRef = useRef<HTMLButtonElement>(null);
  // The floating bulk toolbar goes with the selection: after a delete (also
  // when its confirm was closed while "Deleting…"), or CLEAR. When focus was
  // on it, put it on More actions, where the selection started, not <body>.
  const bulkBarHadFocus = useRef(false);
  // Below xl the bar wraps (about 230px tall on a phone) and sat over the
  // list's last rows with no way to scroll them clear: while it's up, the
  // list stops where the bar starts.
  const enquiryContentRef = useRef<HTMLDivElement>(null);
  const [bulkBarCover, setBulkBarCover] = useState(0);
  const bulkBarRef = React.useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const measure = () => {
      const area = enquiryContentRef.current;
      const wraps = window.matchMedia('(max-width: 1279.98px)').matches;
      if (!area || !wraps) { setBulkBarCover(0); return; }
      // Usually the list scrolls inside the area, which ends where the screen does.
      // On a short screen the whole page may scroll instead, and the area then grows
      // with its padding, so measuring the area would add to the last measure on
      // every resize (a phone's address bar showing or hiding). There, measure up to
      // the bottom of what scrolls.
      let scroller: HTMLElement | null = null;
      for (let a = area.parentElement; a; a = a.parentElement) {
        const o = getComputedStyle(a).overflowY;
        if (o === 'auto' || o === 'scroll') { scroller = a; break; }
      }
      let bottom: number;
      if (scroller) {
        bottom = Math.min(scroller.getBoundingClientRect().bottom, window.innerHeight);
      } else {
        // Measured without the padding this sets: where the bar covers the whole
        // list (a small phone), the padding outgrows the area, and measuring with
        // it would add to the last measure on every resize. Taking it off can
        // pull the page's scroll back, so that is put back too.
        const padNow = area.style.paddingBottom;
        const page = document.scrollingElement;
        const scrolled = page?.scrollTop ?? 0;
        area.style.paddingBottom = '0px';
        bottom = area.getBoundingClientRect().bottom;
        area.style.paddingBottom = padNow;
        if (page && page.scrollTop !== scrolled) page.scrollTop = scrolled;
      }
      setBulkBarCover(Math.max(0, Math.round(bottom - el.getBoundingClientRect().top)));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect(); window.removeEventListener('resize', measure); setBulkBarCover(0);
      if (el.contains(document.activeElement)) bulkBarHadFocus.current = true;
    };
  }, []);
  React.useLayoutEffect(() => {
    if (!bulkBarHadFocus.current) return;
    bulkBarHadFocus.current = false;
    if (!document.activeElement || document.activeElement === document.body) document.getElementById('leads-more-actions')?.focus();
  });
  // "Select multiple" goes with its menu and More actions turns into CANCEL:
  // focus goes on to SELECT ALL (CANCEL when no rows are listed), not <body>.
  // CANCEL turns back into More actions, so focus goes there.
  // SELECT ALL is the list header's box on the table, the bar's on cards.
  const selectAllRef = useRef<HTMLInputElement>(null);
  const headerSelectAllRef = useRef<HTMLInputElement>(null);
  const bulkCancelRef = useRef<HTMLButtonElement>(null);
  const bulkModeFocus = useRef(false);
  React.useLayoutEffect(() => {
    if (!bulkModeFocus.current) return;
    bulkModeFocus.current = false;
    const shownBox = [headerSelectAllRef.current, selectAllRef.current].find(el => !!el && el.getClientRects().length > 0);
    if (bulkSelectMode) (shownBox ?? bulkCancelRef.current)?.focus();
    else document.getElementById('leads-more-actions')?.focus();
  }, [bulkSelectMode]);
  // A selection is only ever of rows on screen (enquiryOrder is what the list
  // shows): a tab, search or filter change drops the ones it takes away, so a
  // bulk Delete or Set status can't reach an enquiry that isn't shown. Win
  // back and the Board replace the list, so nothing stays selected there.
  const selectable = selectableIds(enquiryOrder, leadViewMode, showWinBack ? "winback" : "list");
  React.useEffect(() => { setSelectedLeadIds(prev => keepShown(prev, selectable)); }, [selectable]);
  const [noteText, setNoteText] = useState("");
  const [calDate, setCalDate] = useState(new Date());
  // Calendar view: month (default), week, day or list.
  // Overview calendar: the whole month (default) or start at this week.
  const [overviewShowPast, setOverviewShowPast] = useState(true);
  const [calendarView, setCalendarView] = useState<'month'|'week'|'day'|'list'>('month');
  // "Needs you today" is on the Overview; the Calendar can also show it under
  // the grid as an opt-in panel, off by default and remembered per browser.
  const [showCalendarNeeds, setShowCalendarNeeds] = useState<boolean>(() => {
    try { return localStorage.getItem('vfhq_calendar_needs') === '1'; } catch { return false; }
  });
  const toggleCalendarNeeds = () => setShowCalendarNeeds(v => {
    const next = !v;
    try { localStorage.setItem('vfhq_calendar_needs', next ? '1' : '0'); } catch { /* private mode */ }
    // On a tall calendar the panel can still start below the fold, so bring it
    // into view when it's switched on — otherwise nothing visibly happens.
    if (next) setTimeout(() => document.getElementById('calendar-needs-today')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' }), 50);
    return next;
  });
  // With the "Needs you today" panel showing, the calendar sizes to its content
  // (the whole page scrolls in <main>) so the panel sits flush under the grid.
  // Off, each view fills the pane and scrolls on its own. Applied to every view
  // root; dropping flex-1/overflow is what lets them flow at natural height
  // (a flex item with overflow-auto has min-height 0, so it would otherwise
  // collapse once the pane is no longer a fixed height).
  const calFill = showCalendarNeeds ? '' : 'flex-1 overflow-auto vf-pane-scroll';
  // Month grid keyboard: the grid is one Tab stop. The arrow keys move between
  // days (Page Up/Down a month, Home/End the ends of the week) and only the day
  // with focus has its events and add buttons in the Tab order. Enter goes into
  // the day, Escape back out to it.
  const [monthFocusDay, setMonthFocusDay] = useState<string | null>(null);
  // Week and Day open on the day selected in the month grid (the side panel's
  // day), not on whatever date the month was reached from.
  const switchCalendarView = (v: 'month' | 'week' | 'day' | 'list') => {
    if (calendarView === 'month' && v !== 'month' && v !== 'list' && monthFocusDay
      && inShownMonth(monthFocusDay, calDate.getFullYear(), calDate.getMonth())) {
      const [y, m, d] = monthFocusDay.split('-').map(Number);
      setCalDate(new Date(y, m - 1, d));
    }
    setCalendarView(v);
  };
  const monthGridRef = useRef<HTMLDivElement>(null);
  const monthGridPendingFocus = useRef<string | null>(null);
  const focusMonthDay = (ymd: string) => {
    setMonthFocusDay(ymd);
    // A next-month day drawn greyed in the last row doesn't count as on
    // screen: it has no add buttons, and Page Down would skip that month.
    const el = inShownMonth(ymd, calDate.getFullYear(), calDate.getMonth())
      ? monthGridRef.current?.querySelector<HTMLElement>(`[data-day="${ymd}"]`) : null;
    if (el) { el.focus(); return; }
    // Off this month: show that month, then focus the day once it's drawn.
    monthGridPendingFocus.current = ymd;
    const [y, m] = ymd.split('-').map(Number);
    setCalDate(new Date(y, m - 1, 1));
  };
  useEffect(() => {
    const ymd = monthGridPendingFocus.current;
    if (!ymd) return;
    const el = monthGridRef.current?.querySelector<HTMLElement>(`[data-day="${ymd}"]`);
    if (el) { monthGridPendingFocus.current = null; el.focus(); }
  });
  const onMonthGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const cell = target.closest<HTMLElement>('[role="gridcell"][data-day]');
    if (!cell) return;
    if (target === cell && (e.key === 'Enter' || e.key === ' ' || e.key === 'F2')) {
      const first = cell.querySelector<HTMLElement>('button, a[href]');
      if (first) { e.preventDefault(); first.focus(); }
      return;
    }
    if (target !== cell && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cell.focus(); return; }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    let next: string | null = null;
    if (e.key === 'Home' || e.key === 'End') {
      const days = Array.from(cell.parentElement?.querySelectorAll<HTMLElement>('[data-day]') ?? [])
        .filter(d => inShownMonth(d.dataset.day!, calDate.getFullYear(), calDate.getMonth()));
      next = (e.key === 'Home' ? days[0] : days[days.length - 1])?.dataset.day ?? null;
    } else {
      next = monthGridTarget(cell.dataset.day!, e.key);
    }
    if (!next) return;
    // stopPropagation keeps the Calendar's own ←/→ (previous/next month)
    // shortcut from firing as well.
    e.preventDefault(); e.stopPropagation();
    focusMonthDay(next);
  };
  // New-venue setup steps (worked out from real data); the card hides itself
  // once everything is done.
  const { data: setupStatus } = trpc.quickstart.setupStatus.useQuery(undefined, { enabled: !!user && !isStaff, staleTime: 60_000 });
  // Upcoming events whose runsheet start time disagrees with the event's —
  // left over from before the two were kept in step. The card hides itself
  // once each is settled.
  const { data: startTimeMismatches, refetch: refetchStartTimeMismatches } = trpc.runsheets.startTimeMismatches.useQuery(undefined, { enabled: !!user && !isStaff, staleTime: 60_000 });
  // Double-bookings kept over the clash warning — the venue's to sort out, so
  // staff (read-only) don't get the card.
  const { data: doubleBookings } = trpc.bookings.clashes.useQuery(undefined, { enabled: !!user && !isStaff, staleTime: 60_000 });
  const resolveClash = trpc.bookings.resolveClash.useMutation({
    onSuccess: (r) => {
      toast.success("Marked resolved");
      // The clash's alerts go with it: drop them from "Needs you today" now
      // (the server stops listing them once the flag is cleared), or the row
      // comes back from the alerts as soon as the pair leaves the clash list.
      const cleared = new Set(r.cleared);
      utils.dashboard.needsAttention.setData(undefined, (old) => {
        if (!old) return old;
        const items = old.alerts.items.filter(a => !(a.kind === 'double_booking' && a.bookingId != null && cleared.has(a.bookingId)));
        const gone = old.alerts.items.length - items.length;
        return gone ? { ...old, alerts: { total: Math.max(0, old.alerts.total - gone), items }, total: Math.max(0, old.total - gone) } : old;
      });
      void utils.dashboard.needsAttention.invalidate();
      void utils.bookings.invalidate();
    },
    onError: (e) => toast.error(e.message || "Couldn't mark it resolved"),
  });
  const alignStartTime = trpc.runsheets.alignStartTime.useMutation({
    onSuccess: (r) => { toast.success(`Start time set to ${fmtHhmm(r.time)}`); void refetchStartTimeMismatches(); void utils.bookings.invalidate(); void utils.leads.invalidate(); },
    onError: (e) => toast.error(e.message || "Couldn't change the start time"),
  });
  // Phone month agenda: earlier days of the current month start folded away, so
  // the list opens at today instead of a run of finished events.
  const [showPastAgenda, setShowPastAgenda] = useState(false);
  const [showJumpDate, setShowJumpDate] = useState(false);
  const calSwipeStart = useRef<{ x: number; y: number; t: number } | null>(null);

  // Calendar navigation helpers — used by toolbar buttons, keyboard, and swipe.
  const navCalendar = (dir: -1 | 1) => {
    if (calendarView === 'week') { const d = new Date(calDate); d.setDate(d.getDate() + 7 * dir); setCalDate(d); }
    else if (calendarView === 'day') { const d = new Date(calDate); d.setDate(d.getDate() + dir); setCalDate(d); }
    else setCalDate(new Date(calDate.getFullYear(), calDate.getMonth() + dir, 1));
  };
  const navCalendarToday = () => setCalDate(new Date());

  // Close any open jump-to-date popover whenever the user switches tabs (prevents
  // the overview mini-calendar and full calendar from leaking popover state into each other).
  useEffect(() => { setShowJumpDate(false); }, [tab]);

  // Keyboard shortcuts when on Calendar tab (desktop): ←/→ prev/next, T today, M/W/D/L view switch.
  // Also closes the jump-to-date popover on Escape.
  // Single keys only act on the calendar itself: never from a field, button or
  // link, never behind a dialog, drawer or pop-up, and not at all once turned
  // off (the switch sits under the tip in the jump-to-date pop-up).
  const [calShortcutsOn, setCalShortcutsOn] = useState(readCalendarShortcutsOn);
  useEffect(() => {
    if (tab !== 'calendar') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showJumpDate) { e.preventDefault(); setShowJumpDate(false); return; }
      if (!singleKeyShortcutAllowed(e, calShortcutsOn)) return;
      if (showJumpDate || showAddLead || selectedBooking) return;
      switch (e.key) {
        case 'ArrowLeft': e.preventDefault(); navCalendar(-1); break;
        case 'ArrowRight': e.preventDefault(); navCalendar(1); break;
        case 't': case 'T': e.preventDefault(); navCalendarToday(); break;
        // The same switch as the view buttons: Week and Day open on the day picked in the month.
        case 'm': case 'M': e.preventDefault(); switchCalendarView('month'); break;
        case 'w': case 'W': e.preventDefault(); switchCalendarView('week'); break;
        case 'd': case 'D': e.preventDefault(); switchCalendarView('day'); break;
        case 'l': case 'L': e.preventDefault(); switchCalendarView('list'); break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Swipe handlers for mobile calendar nav (horizontal only).
  // Skips when the touch starts inside a horizontally-scrollable ancestor (e.g. week view at min-w-[700px])
  // so that intentional content panning never triggers prev/next.
  const onCalTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0]; if (!t) return;
    let el: HTMLElement | null = e.target as HTMLElement | null;
    let scrollableAncestor = false;
    while (el && el !== e.currentTarget) {
      const cs = window.getComputedStyle(el);
      const ox = cs.overflowX;
      if ((ox === 'auto' || ox === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
        scrollableAncestor = true; break;
      }
      el = el.parentElement;
    }
    if (scrollableAncestor) { calSwipeStart.current = null; return; }
    calSwipeStart.current = { x: t.clientX, y: t.clientY, t: Date.now() };
  };
  const onCalTouchEnd = (e: React.TouchEvent) => {
    const start = calSwipeStart.current; calSwipeStart.current = null;
    if (!start) return;
    const t = e.changedTouches[0]; if (!t) return;
    const dx = t.clientX - start.x; const dy = t.clientY - start.y;
    const dt = Date.now() - start.t;
    if (dt > 600) return;
    if (Math.abs(dx) < 60) return;
    if (Math.abs(dy) > Math.abs(dx) * 0.7) return; // mostly vertical → ignore
    navCalendar(dx > 0 ? -1 : 1);
  };
  const [showAddSpace, setShowAddSpace] = useState(false);
  const [spaceForm, setSpaceForm] = useState({ name: "", description: "", minCapacity: "", maxCapacity: "", minSpend: "", minSpendWeekend: "", packagesFromPp: "", showPricingOnForm: false, color: "" });
  const [showEditSpace, setShowEditSpace] = useState(false);
  const [editingSpace, setEditingSpace] = useState<any>(null);
  const [editSpaceForm, setEditSpaceForm] = useState({ name: "", description: "", minCapacity: "", maxCapacity: "", minSpend: "", minSpendWeekend: "", packagesFromPp: "", showPricingOnForm: false, color: "" });
  const [selectedBooking, setSelectedBooking] = useState<any>(null);
  // Xero invoice modal, opened straight from the event drawer — invoicing an
  // event used to mean leaving for the Payments board and finding it again.
  const [xeroInvoiceFor, setXeroInvoiceFor] = useState<any>(null);
  // Global "Invoice" launcher: one tap from anywhere to the send modal, by
  // typing a client's name — no hunting the Payments board for the row or
  // drilling into an event drawer. Also offers a one-off (no-event) invoice.
  const [invoiceLauncherOpen, setInvoiceLauncherOpen] = useState(false);
  const [showNewInvoice, setShowNewInvoice] = useState(false);
  // Open the send-to-Xero modal for a booking, from any entry point. Carries
  // the stream to start on so the modal opens on the right invoice type.
  const openInvoiceFor = React.useCallback((b: {
    bookingId: number; name: string; eventDate: Date | string | null; depositPaid: boolean; depositNzd: number;
    initialStream?: "deposit" | "food" | "drinks";
  }) => {
    setInvoiceLauncherOpen(false);
    setXeroInvoiceFor(b);
  }, []);
  // Event drawer accessibility: close on Escape, trap Tab focus inside the
  // panel, hide the rest of the app from assistive tech while it's open, and
  // return focus to whatever opened it (keyed on the booking id so inline
  // edits don't steal focus).
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const showEmailModalRef = useRef(false);
  // Phone: the drawer's close (X) sits right on top of the top bar's Sign out,
  // so the second tap of a double tap on X signed the user out. Sign out
  // ignores taps for a moment after a drawer closes.
  const drawerClosedAt = useRef(0);
  useEffect(() => {
    if (!selectedBooking) return;
    return () => { drawerClosedAt.current = Date.now(); };
  }, [selectedBooking?.id]);
  // The panel's header is sticky: keep Tab / Shift+Tab from scrolling the
  // focused control in underneath it.
  const drawerHeaderRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const panel = drawerRef.current, header = drawerHeaderRef.current;
    if (!panel || !header) return;
    const fit = () => { panel.style.scrollPaddingTop = `${header.offsetHeight + 8}px`; };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(header);
    return () => ro.disconnect();
  }, [selectedBooking?.id]);
  useEffect(() => {
    if (!selectedBooking) return;
    const focused = document.activeElement as HTMLElement | null;
    // Opened from a pop-up as it closes (a lead picked in the Ctrl+K finder):
    // give focus back to what opened that pop-up.
    const previouslyFocused = openerOfClosingDialog(focused) ?? focused;
    const appRoot = document.getElementById("root");
    appRoot?.setAttribute("inert", "");

    const getFocusable = () => {
      const root = drawerRef.current;
      if (!root) return [];
      return Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter(el => el.offsetParent !== null);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // The email composer opened over the panel: leave the panel alone.
        if (showEmailModalRef.current) return;
        // An open dropdown/popover inside the panel handles its own Escape
        // (Radix marks it defaultPrevented); an open inline field edit is
        // cancelled. Only a bare Escape closes the whole panel — otherwise
        // backing out of one field threw the whole panel away.
        if (e.defaultPrevented) return;
        if (drawerEditRef.current) { setDrawerEdit(null); return; }
        setSelectedBooking(null);
        return;
      }
      if (e.key !== "Tab") return;
      // A pop-up opened over the panel (Why lost?, Record payment, Compose…)
      // keeps Tab to itself: the panel's loop only runs while focus is in it.
      const active = document.activeElement;
      if (active && active !== document.body && !drawerRef.current?.contains(active)) return;
      const focusable = getFocusable();
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      // On open the panel itself has focus: Shift+Tab from there wraps too.
      if (e.shiftKey && (active === first || active === drawerRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const t = setTimeout(() => drawerRef.current?.focus(), 0);
    return () => {
      document.removeEventListener("keydown", onKey);
      clearTimeout(t);
      appRoot?.removeAttribute("inert");
      // Opened from a link (?leadId=) or from a row that has since gone: land
      // on the page's main area rather than dropping focus to <body>.
      if (previouslyFocused?.isConnected && previouslyFocused !== document.body) previouslyFocused.focus?.();
      else document.getElementById("vf-main")?.focus({ preventScroll: true });
    };
  }, [selectedBooking?.id]);
  const [quickCreateDate, setQuickCreateDate] = useState<string | null>(null);
  const [quickCreateForm, setQuickCreateForm] = useState({ firstName: '', lastName: '', eventType: '', eventTime: '', guestCount: '', notes: '', status: 'new' as 'new' | 'contacted' | 'booked', spaceName: '' });
  const quickCreateFormId = useId();
  const [quickCreateSpaceError, setQuickCreateSpaceError] = useState(false);
  const [widgetEditMode, setWidgetEditMode] = useState(false);
  const [widgetOrder, setWidgetOrder] = useState<string[]>(["stats", "calendar", "enquiries"]);
  const [hiddenWidgets, setHiddenWidgets] = useState<Set<string>>(new Set());
  const [showStatsCustomize, setShowStatsCustomize] = useState(false);
  const [hiddenStats, setHiddenStats] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem('vfhq_hidden_stats') ?? '[]')); } catch { return new Set(); }
  });
  // Where the Overview tiles send you: a one-shot filter for Tasks / Payments,
  // dropped again when you leave that tab so the sidebar link opens it plain.
  const [tasksOpenFilter, setTasksOpenFilter] = useState<"overdue" | undefined>(undefined);
  const [paymentsOpenFilter, setPaymentsOpenFilter] = useState<"deposits_due" | "no_total" | undefined>(undefined);
  useEffect(() => {
    if (tab !== "tasks") setTasksOpenFilter(undefined);
    if (tab !== "payments") setPaymentsOpenFilter(undefined);
  }, [tab]);
  const [widgetSizes, setWidgetSizes] = useState<Record<string, 'half' | 'full'>>({});
  const [collapsedInboxSections, setCollapsedInboxSections] = useState<Set<string>>(new Set());
  const [showAddLead, setShowAddLead] = useState(false);
  const [spendSectionOpen, setSpendSectionOpen] = useState(false);
  const [showCsvImport, setShowCsvImport] = useState(false);
  const [enquiryPasteText, setEnquiryPasteText] = useState('');
  const [enquiryParsing, setEnquiryParsing] = useState(false);
  // Remember the last Add-Enquiry entry mode (Smart Paste vs the form) per
  // browser, instead of always defaulting back to Smart Paste.
  // Manual entry is the default: it always works. Smart paste needs an AI key on
  // the server, which not every venue has set up, so it only opens by default
  // for someone who picked it themselves (the choice is remembered).
  const [enquiryPasteMode, setEnquiryPasteMode] = useState<boolean>(() => {
    try { return localStorage.getItem('vfhq_enquiry_paste_mode') === '1'; } catch { return false; }
  });
  const chooseEnquiryMode = (paste: boolean) => {
    setEnquiryPasteMode(paste);
    try { localStorage.setItem('vfhq_enquiry_paste_mode', paste ? '1' : '0'); } catch { /* private mode */ }
  };
  const [addEnquiryForm, setAddEnquiryForm] = useState({ firstName: '', lastName: '', email: '', phone: '', company: '', eventType: '', eventDate: '', eventTime: '', guestCount: '', budget: '', message: '', status: 'new' as string, spaceName: '', source: '' });
  const addEnquiryFormId = useId();
  const [addEnquirySpaceError, setAddEnquirySpaceError] = useState(false);
  const addEnquiryNeedsSpace = ['booked', 'confirmed', 'tentative', 'finished'].includes(addEnquiryForm.status);
  // Single, deterministic entry point for adding an enquiry. Always opens on a
  // fresh "new" enquiry in Smart-paste mode, so every "Add enquiry" button
  // behaves identically (no stale status carried over from a previous open).
  const openAddEnquiry = React.useCallback(() => {
    setAddEnquiryForm(f => ({ ...f, status: 'new' }));
    // Keep whichever mode the user last chose (remembered), rather than forcing paste.
    setShowAddLead(true);
  }, []);

  const utils = trpc.useUtils();

  const { data: stats } = trpc.dashboard.stats.useQuery(undefined, { enabled: !!user?.id });
  const { data: allLeads, refetch: refetchLeads, isError: leadsError } = trpc.leads.list.useQuery(
    // Always the full list: status filters are applied client-side (below).
    // Fetching only the filtered status made the tab counts, the search and a
    // just-moved row all lose every enquiry outside the chosen status.
    {},
    { enabled: !!user?.id, refetchInterval: 30_000 }
  );
  // leadId → date clashes with a booking or hold, for the "Date clash" chips.
  const { data: clashMap } = trpc.holds.clashMap.useQuery(undefined, { enabled: !!user?.id && !isStaff, refetchInterval: 60_000 });

  // One-tap follow-up: email the enquirer a nudge and push the next follow-up
  // out a week (so the lead leaves the "needs follow-up" list).
  const sendFollowUp = trpc.leads.sendFollowUp.useMutation({
    onSuccess: (res: any, vars) => {
      if (res?.sent) {
        const next = res.nextFollowUp ? new Date(res.nextFollowUp).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' }) : null;
        toast.success(`Follow-up sent to ${res.to} and logged on the enquiry.${next ? ` Next follow-up: ${next}.` : ''}`);
        refetchLeads();
        utils.dashboard.invalidate();
        utils.followUps.leadStatus.invalidate();
        utils.inbox.invalidate();
        utils.leads.getActivity.invalidate({ leadId: vars.leadId });
        const patch = (prev: any) => prev && prev.id === vars.leadId
          ? { ...prev, followUpDate: res.nextFollowUp ?? prev.followUpDate, lastActivityAt: new Date(), ...(res.statusAdvanced ? { status: 'contacted', respondedAt: prev.respondedAt ?? new Date() } : {}) }
          : prev;
        setSelectedLead(patch);
        setSelectedBooking((prev: any) => prev?._isLead ? patch(prev) : prev);
      } else {
        toast.error(
          res?.reason === 'smtp_not_configured' ? 'Set up your email (SMTP) in Settings first, then you can send follow-ups.'
          : res?.reason === 'no_client_email' ? 'This enquiry has no email address on file.'
          : 'Could not send the follow-up — please try again.'
        );
      }
    },
    onError: () => toast.error('Could not send the follow-up — please try again.'),
  });

  // ── In-app new enquiry notifications ──────────────────────────────────────
  const knownMaxLeadId = useRef<number | null>(null);
  const notifPermission = useRef<string>("default");
  useEffect(() => {
    if (typeof Notification !== "undefined") {
      notifPermission.current = Notification.permission;
      if (Notification.permission === "default") {
        Notification.requestPermission().then(p => { notifPermission.current = p; });
      }
    }
  }, []);
  useEffect(() => {
    if (!allLeads || allLeads.length === 0) return;
    const safeLeads = allLeads.filter((l: any) => l && l.id != null);
    if (safeLeads.length === 0) return;
    const maxId = Math.max(...safeLeads.map((l: any) => l.id));
    if (knownMaxLeadId.current === null) {
      knownMaxLeadId.current = maxId;
      return;
    }
    if (maxId > knownMaxLeadId.current) {
      const newest = safeLeads.find((l: any) => l.id === maxId);
      const name = [newest?.firstName, newest?.lastName].filter(Boolean).join(" ") || "Someone";
      toast.success(`New enquiry from ${name}!`, {
        description: newest?.email ?? "",
        duration: 8000,
        action: { label: "View", onClick: () => setSelectedLead(newest) },
      });
      if (notifPermission.current === "granted") {
        new Notification("New Enquiry — VenueFlow", {
          body: `${name}${newest?.email ? " · " + newest.email : ""}`,
          icon: "/logo-icon.png",
        });
      }
      knownMaxLeadId.current = maxId;
    }
  }, [allLeads]);
  // Auto-open a lead drawer when ?leadId=N is in the URL (e.g. from Event → View Enquiry)
  const leadIdParamApplied = useRef(false);
  useEffect(() => {
    if (leadIdParamApplied.current) return;
    if (!allLeads || allLeads.length === 0) return;
    const qp = new URLSearchParams(window.location.search);
    const idStr = qp.get('leadId');
    if (!idStr) { leadIdParamApplied.current = true; return; }
    const id = parseInt(idStr, 10);
    const lead = allLeads.find((l: any) => l && l.id === id);
    // Open it the way this view opens enquiries: the table (the desktop
    // default) uses the drawer, so setting selectedLead alone showed nothing.
    if (lead) {
      // An explicit ?tab= (a record opened over the Calendar, say) stays put.
      if (!qp.get('tab')) setTab("enquiries");
      openEventDrawer({ ...lead, _isLead: true });
    }
    leadIdParamApplied.current = true;
  }, [allLeads]);
  // Alerts bell: open an alert's link in place. Enquiry links open that
  // enquiry (drawer on desktop, detail on mobile); anything else navigates.
  const openAlertLink = async (link: string) => {
    const url = new URL(link, window.location.origin);
    const leadId = Number(url.searchParams.get("leadId"));
    if (url.pathname !== "/dashboard" || !leadId) { setLocation(`${url.pathname}${url.search}`); return; }
    setTab("enquiries");
    const lead = allLeads?.find((l: any) => l && l.id === leadId) ?? await utils.leads.get.fetch({ id: leadId }).catch(() => null);
    if (!lead) { toast.error("That enquiry no longer exists."); return; }
    if (leadViewMode === "list") selectLead(lead); else openEventDrawer({ ...lead, _isLead: true });
  };
  // Jump to a filtered enquiries / calendar view, open an event, or run a tile
  // action. Shared by the Overview tiles and the calendar's "Needs you today"
  // panel, so they live at component scope rather than inside the Overview body.
  // Lands on exactly the list a tile or badge counted: that view, with its own
  // sort, no search and only the filters given (shared/enquiryFilters.ts).
  // The list itself, not the Board or Win back.
  const toEnquiryList = () => {
    setShowWinBack(false); setLeadViewMode(prev => prev === "kanban" ? (isDesktop ? "table" : "list") : prev);
  };
  const showEnquiries = (o: { view: EnquiryView; filters?: Partial<EnquiryFilters> }) => {
    toEnquiryList(); setSelectedLead(null);
    enquiryList.showEnquiries(o);
  };
  // The Enquiries item in the sidebar and bottom nav carries the Needs reply
  // badge, so it opens the list that number counts ("24" → Needs reply 24),
  // with nothing filtered, even after a filtered list earlier in the session.
  // A filtered list you left for another tab is still one Back away. An open
  // enquiry stays open (closing it here would step Back, onto the old list).
  const openEnquiriesNav = () => {
    toEnquiryList();
    enquiryList.openFromNav();
  };
  const navTo = (id: string) => { if (id === "enquiries") openEnquiriesNav(); else setTab(id as any); };
  const showCalendarList = () => { setCalDate(new Date()); setCalendarView('list'); setEventTablePrefs({ upcomingOnly: true }); setTab('calendar'); };
  const openBookingById = async (id: number) => {
    const b = await utils.bookings.getById.fetch({ id }).catch(() => null);
    if (!b) { toast.error("That event no longer exists."); return; }
    openEventDrawer({ ...b, _type: 'booking' });
  };
  const tileAction = (id: string) => {
    switch (id) {
      case 'needs_followup': return showEnquiries({ view: 'followup' });
      case 'overdue_tasks': setTasksOpenFilter('overdue'); return setTab('tasks');
      case 'deposits_due': setPaymentsOpenFilter('deposits_due'); return setTab('payments');
      case 'active_enquiries': return showEnquiries({ view: 'open' });
      case 'upcoming_events': return showCalendarList();
      case 'proposals_sent': return showEnquiries({ view: 'open', filters: { status: ['proposal_sent'] } });
      // Revenue with bookings missing a total opens exactly those bookings, so
      // the number can be fixed rather than trusted.
      case 'revenue_month':
        if ((stats?.bookingsMissingTotal ?? 0) > 0) { setPaymentsOpenFilter('no_total'); return setTab('payments'); }
        return setTab('reports');
      case 'conversion_rate': return setTab('reports');
    }
  };
  const { data: selectedLeadActivity } = trpc.leads.getActivity.useQuery(
    { leadId: selectedLead?.id ?? 0 },
    { enabled: !!selectedLead?.id }
  );
  const { data: selectedLeadRunsheets } = trpc.runsheets.list.useQuery(
    { leadId: selectedLead?.id ?? 0 },
    { enabled: !!selectedLead?.id }
  );
  const drawerLeadId = selectedBooking?._isLead ? selectedBooking.id : null;
  // The enquiry's status as the server has it (the drawer flips its own copy
  // the moment you pick one, before the change has actually gone through).
  const drawerLeadServerStatus: string | undefined = drawerLeadId
    ? (allLeads ?? []).find((l: any) => l?.id === drawerLeadId)?.status : undefined;
  // The open drawer holds its own copy of the enquiry. A reply (sent from the
  // list or the composer, Mark as replied, a bulk change, another tab) changes
  // these on the server, so take them from the list when it brings newer data
  // (bookings do the same with the calendar's data). A list fetched before a
  // change, or a status change still saving, never undoes what's shown.
  useEffect(() => {
    if (!drawerLeadId) return;
    const fresh: any = (allLeads ?? []).find((l: any) => l?.id === drawerLeadId);
    if (!fresh) return;
    const statusSaving = updateStatusMut.isPending && (updateStatusMut.variables as any)?.id === drawerLeadId;
    const keys = ['followUpDate', 'respondedAt', 'firstResponseAt', 'lastReplyAt', 'updatedAt', ...(statusSaving ? [] : ['status'])];
    setSelectedBooking((prev: any) => {
      if (!prev?._isLead || prev.id !== drawerLeadId) return prev;
      const ms = (v: any) => (v ? new Date(v).getTime() : NaN);
      if (ms(fresh.updatedAt) <= ms(prev.updatedAt)) return prev;
      if (keys.every(k => String(fresh[k] ?? '') === String(prev[k] ?? ''))) return prev;
      return { ...prev, ...Object.fromEntries(keys.map(k => [k, fresh[k] ?? null])) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allLeads]);
  // Opening an enquiry (list, board or drawer) means its alerts have been
  // seen — clear them so the bell only counts what still needs a look.
  const openedLeadId: number | null = selectedLead?.id ?? drawerLeadId ?? selectedBooking?.leadId ?? null;
  const utilsAlerts = trpc.useUtils();
  const markLeadAlertsRead = trpc.notifications.markRead.useMutation({
    onSuccess: () => {
      utilsAlerts.notifications.unreadCount.invalidate();
      utilsAlerts.notifications.list.invalidate();
    },
  });
  useEffect(() => {
    if (openedLeadId && !isStaff) markLeadAlertsRead.mutate({ leadId: openedLeadId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedLeadId]);
  const drawerBookingIdForRs = selectedBooking && !selectedBooking._isLead ? selectedBooking.id : null;
  const { data: drawerLeadRunsheets, refetch: refetchDrawerRunsheets } = trpc.runsheets.list.useQuery(
    { leadId: drawerLeadId ?? 0 },
    { enabled: !!drawerLeadId }
  );
  // Confirmed bookings link their runsheet by bookingId — fetch it too so the
  // event overview (menu / run of day / dietaries) shows for bookings, not just
  // enquiries.
  const { data: drawerBookingRunsheets } = trpc.runsheets.list.useQuery(
    { bookingId: drawerBookingIdForRs ?? 0 },
    { enabled: !!drawerBookingIdForRs }
  );
  const drawerRunsheets = selectedBooking?._isLead ? drawerLeadRunsheets : drawerBookingRunsheets;
  const drawerRunsheetId = drawerRunsheets && drawerRunsheets.length > 0
    ? drawerRunsheets[drawerRunsheets.length - 1].id : null;
  const { data: drawerFnbItems } = trpc.fnb.list.useQuery(
    { runsheetId: drawerRunsheetId! },
    { enabled: !!drawerRunsheetId }
  );
  // Full runsheet (row + timeline items) for the drawer's event overview:
  // dietaries, set-up note and run-of-day timings.
  const { data: drawerRunsheetFull } = trpc.runsheets.get.useQuery(
    { id: drawerRunsheetId! },
    { enabled: !!drawerRunsheetId }
  );
  // Inline payments sub-view state (for bookings only — not leads)
  const [drawerPaymentsOpen, setDrawerPaymentsOpen] = React.useState(false);
  // Two-tier event drawer: the quick view (details + Edit/Cancel/Delete) is
  // always shown; the heavier management blocks (financials, billing terms,
  // the document/plan launchpad, spend) live behind a "More" disclosure so the
  // panel isn't a 3-screen wall on open. Reset to collapsed each time a
  // different event opens.
  // Which blocks of the panel are expanded. Remembered between events and
  // visits, so if you only ever want Details + the run of day, that's what
  // opens every time. Details is open on first use.
  const DRAWER_SECTIONS_KEY = 'vf:drawerSections:v1';
  const [drawerSections, setDrawerSections] = React.useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('vf:drawerSections:v1');
      if (raw) { const p = JSON.parse(raw); if (p && typeof p === 'object') return p; }
    } catch { /* fall through to defaults */ }
    return { details: true };
  });
  const DRAWER_SECTION_IDS = ['details', 'overview', 'money', 'plan', 'notes', 'spend'];
  const saveDrawerSections = (next: Record<string, boolean>) => {
    try { localStorage.setItem(DRAWER_SECTIONS_KEY, JSON.stringify(next)); } catch { /* private mode etc. */ }
    return next;
  };
  const toggleDrawerSection = (id: string) => setDrawerSections(prev => saveDrawerSections({ ...prev, [id]: !prev[id] }));
  const secOpen = (id: string) => !!drawerSections[id];
  // Undated enquiries whose auto-opened DETAILS the user collapsed.
  const [detailsClosedFor, setDetailsClosedFor] = useState<Set<number>>(new Set());
  const allDrawerSectionsOpen = DRAWER_SECTION_IDS.every(id => !!drawerSections[id]);
  const setAllDrawerSections = (open: boolean) => setDrawerSections(saveDrawerSections(Object.fromEntries(DRAWER_SECTION_IDS.map(id => [id, open]))));
  // Fullscreen-ish BEO preview layered over the side panel.
  const [beoPreview, setBeoPreview] = React.useState<{ id: number; name: string } | null>(null);
  // A booking's side panel opens on its BEO: the quickest way to read an
  // event. "Status, payments & more" switches to the editable details.
  const [drawerView, setDrawerView] = React.useState<'beo' | 'details'>('beo');
  // "Set deposit" from Next steps: switch to the details view, open Financials
  // and bring it into view.
  const openDrawerFinancials = () => {
    setDrawerView('details');
    setDrawerSections(prev => saveDrawerSections({ ...prev, money: true }));
    window.setTimeout(() => {
      document.getElementById('drawer-sec-money')?.closest('section')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    }, 120);
  };
  const [drawerBeoNonce, setDrawerBeoNonce] = React.useState(0);
  const [drawerBeoLoaded, setDrawerBeoLoaded] = React.useState(false);
  const [drawerShowEnd, setDrawerShowEnd] = React.useState(false);
  // Empty fields stay off the details view; "+ Field" brings one back to fill in.
  const [drawerAddFields, setDrawerAddFields] = React.useState<Set<string>>(new Set());
  React.useEffect(() => {
    setDrawerView('beo');
    setDrawerBeoNonce(Date.now());
    setDrawerBeoLoaded(false);
    setDrawerShowEnd(false);
    setDrawerAddFields(new Set());
  }, [selectedBooking?.id, selectedBooking?._isLead]);
  React.useEffect(() => { setDrawerPaymentsOpen(false); }, [selectedBooking?.id, selectedBooking?._isLead]);
  const drawerBookingId = !selectedBooking?._isLead ? selectedBooking?.id ?? null : null;
  const { data: drawerPayments, refetch: refetchDrawerPayments } = trpc.payments.list.useQuery(
    { bookingId: drawerBookingId! },
    { enabled: !!drawerBookingId && drawerPaymentsOpen }
  );
  const { data: drawerPaymentSummary, refetch: refetchDrawerPaymentSummary } = trpc.payments.summary.useQuery(
    { bookingId: drawerBookingId! },
    { enabled: !!drawerBookingId && drawerPaymentsOpen }
  );
  const refreshDrawerPayments = async () => {
    await Promise.all([refetchDrawerPayments(), refetchDrawerPaymentSummary()]);
    // A payment recorded (or removed) here changes far more than this panel:
    // the Payments board rows/totals (payments.overview) and the Overview
    // money tiles — Revenue This Month, Deposits Due (dashboard.stats) — and
    // recording a deposit can tick depositPaid server-side. Invalidate the
    // same surfaces the Record-payment dialog does, so the board and home
    // tiles update with the drawer instead of going stale until a hard
    // refresh. (bookings.invalidate covers byMonth too.)
    void utils.payments.invalidate();
    void utils.bookings.invalidate();
    void utils.dashboard.invalidate();
  };
  const addDrawerPaymentMutation = trpc.payments.add.useMutation({
    onSuccess: async () => { toast.success('Payment recorded'); await refreshDrawerPayments(); setDrawerNewPayment({ amount: '', type: 'deposit', method: 'bank_transfer', paidAt: ymdInTz(Date.now()), notes: '' }); },
    onError: () => toast.error('Failed to record payment'),
  });
  const deleteDrawerPaymentMutation = trpc.payments.delete.useMutation({
    onSuccess: async () => { toast.success('Payment removed'); await refreshDrawerPayments(); },
    onError: () => toast.error('Failed to remove payment'),
  });
  const [drawerNewPayment, setDrawerNewPayment] = React.useState({ amount: '', type: 'deposit', method: 'bank_transfer', paidAt: ymdInTz(Date.now()), notes: '' });
  const { data: venueSettings, refetch: refetchSettings, isFetched: venueSettingsFetched, isError: venueSettingsError, isFetching: venueSettingsFetching } = trpc.venue.get.useQuery(
    { ownerId: user?.id },
    { enabled: !!user?.id }
  );
  const customStatusDefs = React.useMemo(() => parseCustomStatuses((venueSettings as any)?.customStatuses), [venueSettings]);

  // Give each tab its own browser-tab title so history, bookmarks and screen
  // readers can tell Payments from Settings. Without this every screen shared
  // the generic marketing <title> from index.html.
  useEffect(() => {
    const TAB_TITLES: Record<DashTab, string> = {
      overview: "Dashboard",
      enquiries: "Enquiries",
      pipeline: "Pipeline",
      calendar: "Calendar",
      menu: "Menu",
      settings: "Settings",
      tasks: "Tasks",
      reports: "Reports",
      payments: "Payments",
    };
    // Settings has 15 sections under one tab: name the section too, so a
    // screen-reader user hears which one opened (the h1 changes silently).
    const SETTINGS_TITLES: Partial<Record<SettingsSubTab, string>> = {
      venue: "Venue", "brand-pack": "Brand Pack", "floor-plans": "Floor Plans", menu: "Menu & Catalogue",
      taxes: "Taxes & Fees", "lead-form": "Contact Form", statuses: "Enquiry Statuses", waitlist: "Waitlist",
      templates: "Templates", "follow-ups": "Follow-ups", "automated-tasks": "Automated Tasks", email: "Email",
      "staff-emails": "BEO Email Recipients", team: "Team", integrations: "Integrations",
    };
    const tabLabel = TAB_TITLES[tab] ?? "Dashboard";
    const subLabel = tab === "settings" ? SETTINGS_TITLES[settingsSubTab] : undefined;
    const label = subLabel ? `${subLabel} · ${tabLabel}` : tabLabel;
    const venueName = (venueSettings as any)?.name;
    document.title = venueName ? `${label} · ${venueName} · VenueFlow` : `${label} · VenueFlow`;
  }, [tab, settingsSubTab, venueSettings]);

  const pipelineStages = React.useMemo(() => {
    return customStatusDefs.map(d => {
      const preset = COLOR_PRESETS.find(c => c.id === d.colorId) ?? COLOR_PRESETS[0];
      return {
        key: d.key,
        label: d.label,
        color: preset.classes,
        swatch: preset.swatch,
        calClasses: preset.calClasses,
        barClasses: preset.barClasses,
        dayClasses: preset.dayClasses,
      };
    });
  }, [customStatusDefs]);

  const getStatusInfo = React.useCallback((key: string) => {
    // 'confirmed' (booking status enum) should display identically to 'booked' (lead status)
    const lookupKey = key === 'confirmed' ? 'booked' : key;
    const s = pipelineStages.find(p => p.key === lookupKey);
    if (s) return s;
    // Canonical lifecycle key not in the venue's saved statuses → derive from the venue's own custom status for that key.
    const ownDef = customStatusDefs.find(d => d.key === lookupKey);
    if (ownDef) {
      const preset = COLOR_PRESETS.find(c => c.id === ownDef.colorId) ?? COLOR_PRESETS[0];
      return {
        key,
        label: (key ?? '').replace(/_/g, ' ').toUpperCase(),
        color: preset.classes,
        swatch: preset.swatch,
        calClasses: preset.calClasses,
        barClasses: preset.barClasses,
        dayClasses: preset.dayClasses,
      };
    }
    return {
      key,
      label: (key ?? '').replace(/_/g, ' ').toUpperCase(),
      color: "border-gray-400 bg-gray-100 text-gray-700",
      swatch: "#9ca3af",
      calClasses: "bg-gray-300 text-gray-800",
      barClasses: "bg-gray-300",
      dayClasses: "border-l-4 border-gray-400 bg-gray-50",
    };
  }, [pipelineStages, customStatusDefs]);

  const saveKanbanPrefs = React.useCallback((prefs: { visible: string[]; order: string[] }) => {
    const key = `kanban_stage_prefs_${user?.id ?? "default"}`;
    localStorage.setItem(key, JSON.stringify(prefs));
    setKanbanStagePrefs(prefs);
  }, [user?.id]);

  const kanbanStages = React.useMemo(() => {
    if (!kanbanStagePrefs) return showClosedStages ? pipelineStages : pipelineStages.filter(s => s.key !== 'lost' && s.key !== 'cancelled');
    const { visible, order } = kanbanStagePrefs;
    const ordered = order.length > 0
      ? order.map(k => pipelineStages.find(s => s.key === k)).filter(Boolean) as typeof pipelineStages
      : pipelineStages;
    return ordered.filter(s => !visible.length || visible.includes(s.key));
  }, [pipelineStages, kanbanStagePrefs, showClosedStages]);

  const { data: spaces, refetch: refetchSpaces, isFetched: spacesFetched } = trpc.spaces.list.useQuery(undefined, { enabled: !!user?.id });
  // Keep the name→custom-colour map current so spaceColor() (defined earlier)
  // picks up the venue's chosen colours.
  spaceColorRef.current = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const s of (spaces ?? [])) if ((s as any)?.name && (s as any)?.color) m.set((s as any).name, (s as any).color);
    return m;
  }, [spaces]);
  // Cancelled events stay in your records but come off the calendar (the date is
  // freed). "Show cancelled" brings them back, e.g. to find one to restore.
  const [showCancelledOnCal, setShowCancelledOnCal] = useState(false);
  // One calendar signal per event (CalendarParts): the venue's own status
  // colour, as the Enquiries pills show it, or red when double-booked or when
  // the Enquiries list puts the enquiry in its red lane (leadLaneById).
  const calSignalOf = (ev: any, isLead: boolean) => {
    const lane = isLead ? leadLaneById.get(ev.id) : undefined;
    return calSignal(ev, {
      isLead, overdue: isLead && (lane ? lane.lane === 'red' : isOverdueLead(ev)),
      lateLabel: lane?.lane === 'red' ? lane.text : undefined,
      statusLabel: statusWords(getStatusInfo(ev.status).label),
      statusColour: getStatusInfo(ev.status)?.swatch ?? '#8a8073',
    });
  };
  // An event's words in the Week, Day and List views. A held date says until
  // when; if the list also marks it red (a date clash), the red words lead,
  // so the reason for the red is never the colour alone.
  const calWords = (ev: any, sig: ReturnType<typeof calSignal>, held: boolean) =>
    !held ? sig.label : sig.red ? `${sig.label} · on hold to ${fmtHoldDay(ev.holdUntil)}` : `On hold · to ${fmtHoldDay(ev.holdUntil)}`;
  // The legend: the statuses the calendar can show (lost enquiries never are;
  // cancelled only while "Show cancelled" is on), and the spaces whose colour
  // the venue chose (an event's left edge).
  const calLegendStatuses = pipelineStages
    .filter(st => st.key !== 'lost' && (showCancelledOnCal || st.key !== 'cancelled'))
    .map(st => ({ key: st.key, label: statusWords(st.label), colour: st.swatch ?? '#8a8073' }));
  const calLegendSpaces = (spaces ?? [])
    .filter((sp: any) => sp?.isActive !== false && sp?.name && spaceColorRef.current.get(sp.name))
    .map((sp: any) => ({ name: String(sp.name), colour: spaceColorRef.current.get(sp.name)! }));
  const dropCancelled = React.useCallback(
    (rows: any) => (showCancelledOnCal || !Array.isArray(rows) ? rows : rows.filter((r: any) => r?.status !== 'cancelled')),
    [showCancelledOnCal],
  );
  const { data: monthBookings, isError: monthBookingsError, refetch: refetchMonthBookings } = trpc.bookings.byMonth.useQuery(
    { year: calDate.getFullYear(), month: calDate.getMonth() + 1 },
    { enabled: !!user?.id, select: dropCancelled }
  );
  const { data: monthLeadEvents, refetch: refetchMonthLeadEvents } = trpc.leads.eventsByMonth.useQuery(
    { year: calDate.getFullYear(), month: calDate.getMonth() + 1 },
    { enabled: !!user?.id, select: dropCancelled }
  );
  // Walkthroughs staff have confirmed (requests have no time yet) — month view chips.
  const { data: monthWalkthroughs } = trpc.leads.walkthroughsByMonth.useQuery(
    { year: calDate.getFullYear(), month: calDate.getMonth() + 1 },
    { enabled: !!user?.id && tab === 'calendar' && calendarView === 'month' }
  );
  // Adjacent month data for week/day view (handles month boundaries)
  const adjNextMonthDate = new Date(calDate.getFullYear(), calDate.getMonth() + 1, 1);
  const adjPrevMonthDate = new Date(calDate.getFullYear(), calDate.getMonth() - 1, 1);
  const { data: adjMonthBookings } = trpc.bookings.byMonth.useQuery(
    { year: adjNextMonthDate.getFullYear(), month: adjNextMonthDate.getMonth() + 1 },
    { enabled: !!user?.id, select: dropCancelled }
  );
  const { data: adjMonthLeadEvents } = trpc.leads.eventsByMonth.useQuery(
    { year: adjNextMonthDate.getFullYear(), month: adjNextMonthDate.getMonth() + 1 },
    { enabled: !!user?.id, select: dropCancelled }
  );
  const { data: adjPrevMonthBookings } = trpc.bookings.byMonth.useQuery(
    { year: adjPrevMonthDate.getFullYear(), month: adjPrevMonthDate.getMonth() + 1 },
    { enabled: !!user?.id && calendarView === 'week', select: dropCancelled }
  );
  const { data: adjPrevMonthLeadEvents } = trpc.leads.eventsByMonth.useQuery(
    { year: adjPrevMonthDate.getFullYear(), month: adjPrevMonthDate.getMonth() + 1 },
    { enabled: !!user?.id && calendarView === 'week', select: dropCancelled }
  );
  // The open event panel holds its own copy of the booking. Some fields
  // change on the server as a side effect — the double-booked flag (saving
  // over a clash, moving off one, "Mark resolved") and the deposit (recording
  // a deposit payment) — so take those from the calendar data when it lands.
  useEffect(() => {
    if (!selectedBooking || selectedBooking._isLead) return;
    const fresh: any = [...(monthBookings ?? []), ...(adjMonthBookings ?? []), ...(adjPrevMonthBookings ?? [])]
      .find((b: any) => b?.id === selectedBooking.id);
    if (!fresh) return;
    const keys = ['clashFlaggedAt', 'depositPaid', 'depositNzd'] as const;
    if (keys.some(k => String(fresh[k] ?? '') !== String(selectedBooking[k] ?? ''))) {
      const patch = Object.fromEntries(keys.map(k => [k, fresh[k]]));
      setSelectedBooking((prev: any) => prev && !prev._isLead && prev.id === fresh.id ? { ...prev, ...patch } : prev);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthBookings, adjMonthBookings, adjPrevMonthBookings, selectedBooking?.id]);
  // Titles for days, not events ("Robbie Williams concert day"). Staff see
  // them; only the venue's own logins can add or change them.
  const dayTitles = useDayTitles(calDate, !!user?.id);
  const [editingDayTitle, setEditingDayTitle] = React.useState<string | null>(null);
  const editDayTitle = isStaff ? undefined : (dateStr: string) => setEditingDayTitle(dateStr);


  // ── Widget layout preferences ──────────────────────────────────────────
  const { data: userPrefs } = trpc.userPreferences.get.useQuery(undefined, {
    enabled: !!user?.id,
  });
  // Load saved layout when prefs arrive
  const prefsLoaded = useRef(false);
  const suppressStatusToast = useRef(false);
  useEffect(() => {
    if (userPrefs && !prefsLoaded.current) {
      prefsLoaded.current = true;
      const layout = userPrefs.dashboardLayout as any;
      if (layout?.widgetOrder?.length) setWidgetOrder(layout.widgetOrder);
      if (layout?.hiddenWidgets?.length) setHiddenWidgets(new Set(layout.hiddenWidgets));
      if (layout?.widgetSizes) setWidgetSizes(layout.widgetSizes);
    }
  }, [userPrefs]);
  const saveLayout = trpc.userPreferences.save.useMutation();

  function handleWidgetOrderChange(newOrder: string[]) {
    setWidgetOrder(newOrder);
    saveLayout.mutate({ widgetOrder: newOrder, hiddenWidgets: Array.from(hiddenWidgets), widgetSizes });
  }
  function handleToggleHidden(id: string) {
    setHiddenWidgets(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      saveLayout.mutate({ widgetOrder: widgetOrder, hiddenWidgets: Array.from(next), widgetSizes });
      return next;
    });
  }
  function handleToggleWidgetSize(id: string) {
    setWidgetSizes(prev => {
      const current = prev[id] ?? 'half';
      const next = { ...prev, [id]: current === 'half' ? 'full' as const : 'half' as const };
      saveLayout.mutate({ widgetOrder, hiddenWidgets: Array.from(hiddenWidgets), widgetSizes: next });
      return next;
    });
  }

  // A guest change reaches the run sheet; offer to update its food too.
  const offerFoodRescale = useFoodRescaleOffer();
  // Set by a calendar drag-and-drop, which really is a reschedule; every other
  // date change says what it changed ("Date saved").
  const dragRescheduleRef = useRef(false);
  const rescheduleLead = trpc.leads.update.useMutation({
    onSuccess: (data, vars) => {
      refetchLeads();
      utils.leads.eventsByMonth.invalidate();
      utils.bookings.byMonth.invalidate();
      utils.bookings.clashes.invalidate();
      utils.dashboard.invalidate();
      if (vars.guestCount !== undefined && offerFoodRescale(data, { leadId: vars.id })) return;
      // Also used for the drawer's inline field edits, not only date moves.
      const dragged = dragRescheduleRef.current;
      dragRescheduleRef.current = false;
      toast.success(dragged ? "Event rescheduled" : (savedToastLabel(vars) ?? "Saved"));
      showCascadedToast(data);
    },
    onError: (err, vars) => {
      const wasDrag = dragRescheduleRef.current;
      dragRescheduleRef.current = false;
      // Date clash → "Book anyway?" (resends with allowClash), not a dead end.
      if (promptClashOverride(err, () => { dragRescheduleRef.current = wasDrag; rescheduleLead.mutate({ ...vars, allowClash: true }); }, { confirmLabel: "Move anyway" })) return;
      toast.error(vars.eventDate !== undefined ? "Failed to reschedule" : "Failed to save change");
    },
  });
  const rescheduleBooking = trpc.bookings.update.useMutation({
    // Booking edits cascade to the parent lead on the server, so we also
    // need to refresh the lead-driven queries (events table, calendar
    // enquiry layer, dashboard tiles) — otherwise the table keeps the
    // stale row even after a successful save.
    onSuccess: (data, vars) => {
      utils.bookings.list.invalidate();
      utils.bookings.byMonth.invalidate();
      utils.bookings.clashes.invalidate();
      utils.leads.list.invalidate();
      utils.leads.eventsByMonth.invalidate();
      utils.dashboard.invalidate();
      utils.payments.overview.invalidate();
      refetchLeads();
      // This mutation is reused for reschedules, deposit toggles, status
      // changes and inline field edits — so tailor the toast to what actually
      // changed rather than always saying "Event rescheduled".
      const v = (vars ?? {}) as any;
      let msg = savedToastLabel(v) ?? "Event updated";
      const dragged = dragRescheduleRef.current;
      dragRescheduleRef.current = false;
      if (dragged) msg = "Event rescheduled";
      else if (v.depositPaid !== undefined) msg = v.depositPaid ? "Deposit marked as paid" : "Deposit marked as pending";
      else if (v.depositRequired !== undefined) msg = v.depositRequired ? "Deposit now required" : "Marked as no deposit needed";
      else if (v.status !== undefined) msg = "Status updated";
      if (!(v.guestCount !== undefined && offerFoodRescale(data, { bookingId: v.id }))) { toast.success(msg); showCascadedToast(data); }
      // A save that went through after "Book anyway" — the inline editor had
      // rolled its optimistic value back, so put the saved one back in place.
      if (v.allowClash) {
        const { id: _id, allowClash: _a, ...fields } = v;
        setSelectedBooking((prev: any) => prev && !prev._isLead && prev.id === v.id ? { ...prev, ...fields } : prev);
      }
    },
    onError: (err, vars) => {
      const wasDrag = dragRescheduleRef.current;
      dragRescheduleRef.current = false;
      if (promptClashOverride(err, () => { dragRescheduleRef.current = wasDrag; rescheduleBooking.mutate({ ...vars, allowClash: true }); }, { confirmLabel: "Save anyway" })) return;
      toast.error("Failed to save change");
    },
  });
  const [dragOverDate, setDragOverDate] = useState<string | null>(null);
  function handleEventDrop(payload: { id: number; type: 'lead'|'booking'; eventDate: string }, newDateStr: string) {
    if (!payload || !newDateStr) return;
    const orig = new Date(payload.eventDate);
    let newIso: string;
    if (isNaN(orig.getTime())) {
      newIso = newDateStr;
    } else {
      // Date-only ("timeless") events: UTC midnight with zero seconds/ms — keep
      // them date-only so we don't conjure a fake time on reschedule.
      const isTimeless = orig.getUTCHours() === 0 && orig.getUTCMinutes() === 0
        && orig.getUTCSeconds() === 0 && orig.getUTCMilliseconds() === 0;
      if (isTimeless) {
        newIso = newDateStr;
      } else {
        // Timed events: preserve local time-of-day on the new date.
        const hh = String(orig.getHours()).padStart(2, '0');
        const mm = String(orig.getMinutes()).padStart(2, '0');
        const ss = String(orig.getSeconds()).padStart(2, '0');
        const ms = String(orig.getMilliseconds()).padStart(3, '0');
        newIso = new Date(`${newDateStr}T${hh}:${mm}:${ss}.${ms}`).toISOString();
        // Reapply the 1ms midnight-collision guard from combineLocalDateTime.
        if (newIso.endsWith('T00:00:00.000Z')) {
          newIso = new Date(`${newDateStr}T${hh}:${mm}:${ss}.001`).toISOString();
        }
      }
    }
    dragRescheduleRef.current = true;
    if (payload.type === 'booking') {
      rescheduleBooking.mutate({ id: payload.id, eventDate: newIso });
    } else {
      rescheduleLead.mutate({ id: payload.id, eventDate: newIso });
    }
  }

  const updateLeadSource = trpc.leads.update.useMutation({
    onSuccess: (_data, vars) => {
      refetchLeads();
      setSelectedLead((prev: any) => prev ? { ...prev, source: vars.source } : prev);
      setSelectedBooking((prev: any) => prev && prev._isLead && prev.id === vars.id ? { ...prev, source: vars.source } : prev);
      toast.success("Source updated");
    },
    onError: () => toast.error("Failed to update source"),
  });

  const [editingEventDetails, setEditingEventDetails] = useState(false);
  const [eventDetailForm, setEventDetailForm] = useState<any>({});
  // Inline edit state for the booking slide-out panel: only one field at a time.
  // `value` is held as a string while editing (forms only deal in strings) and
  // coerced to the right type at save.
  // `last` is the second box of the Name editor (last name).
  const [drawerEdit, setDrawerEdit] = useState<{ field: string; value: string; last?: string } | null>(null);
  const drawerEditRef = useRef(drawerEdit);
  drawerEditRef.current = drawerEdit;
  // A malformed email is reported at the field (it was only a toast).
  const [drawerEmailError, setDrawerEmailError] = useState(false);
  useEffect(() => { if (drawerEdit?.field !== "email") setDrawerEmailError(false); }, [drawerEdit?.field]);
  // Enter saves / Escape cancels on every inline field editor in the panel.
  const drawerEditKeys = (field: string) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); saveDrawerField(field, e.currentTarget.value); }
  };
  function saveDrawerField(field: string, raw: string) {
    if (!selectedBooking) return;
    // Email and eventDate are non-nullable on the server schemas — silently
    // ignore "clear to empty" attempts rather than firing a request that will
    // fail validation and leave the optimistic state out of sync.
    if ((field === "email" || field === "eventDate") && raw.trim() === "") {
      setDrawerEdit(null);
      return;
    }
    // A malformed email stays open in the editor to fix.
    if (field === "email" && !looksLikeEmail(raw)) {
      setDrawerEmailError(true);
      document.getElementById("drawer-email-input")?.focus();
      return;
    }
    let mutValue: any = raw;
    if (field === "guestCount") mutValue = raw === "" ? null : Number(raw);
    else if (field === "totalNzd" || field === "depositNzd" || field === "minimumSpend") mutValue = raw === "" ? null : Number(raw);
    else if (field === "eventDate" || field === "eventEndDate") {
      if (raw === "") mutValue = null;
      else {
        // A real time that lands exactly on UTC midnight (1:00 pm in NZ
        // summer) gets +1ms, so it isn't mistaken for a date-only value.
        const t = new Date(raw).getTime();
        const iso = new Date(t).toISOString();
        mutValue = raw.includes("T") && iso.endsWith("T00:00:00.000Z") ? new Date(t + 1).toISOString() : iso;
      }
    }
    else if (field === "spaceName") mutValue = raw === "" ? null : raw;
    else if (field === "phone" || field === "company") mutValue = raw.trim() === "" ? null : raw.trim();
    else if (field === "email") mutValue = raw.trim();
    else mutValue = raw; // any other string field
    // Optimistic local update — keep the prior value so we can roll back if the
    // server rejects the mutation.
    const prevValue = (selectedBooking as any)[field];
    setSelectedBooking((prev: any) => prev ? { ...prev, [field]: field === "eventDate" ? mutValue : mutValue } : prev);
    const onErr = (err: unknown) => {
      setSelectedBooking((prev: any) => (prev && prev.id === selectedBooking.id) ? { ...prev, [field]: prevValue } : prev);
      // A date clash opens the "already taken" dialog instead (hook-level onError).
      if (!getClashes(err)) toast.error("Failed to save change — reverted");
    };
    if (selectedBooking._isLead) {
      rescheduleLead.mutate({ id: selectedBooking.id, [field]: mutValue } as any, { onError: onErr });
    } else if (field === "phone" || field === "company") {
      // Bookings have no phone/company of their own: they live on the enquiry.
      if (!selectedBooking.leadId) { setDrawerEdit(null); return; }
      rescheduleLead.mutate({ id: selectedBooking.leadId, [field]: mutValue } as any, { onError: onErr });
    } else {
      rescheduleBooking.mutate({ id: selectedBooking.id, [field]: mutValue } as any, { onError: onErr });
    }
    setDrawerEdit(null);
  }
  // The client's name, from the drawer's Name editor. Saved on the enquiry
  // (or the booking), which carries it to the other and to the run sheet.
  function saveDrawerName(first: string, last: string) {
    if (!selectedBooking) return;
    const firstName = first.trim(), lastName = last.trim();
    if (!firstName) { toast.error("First name is required."); return; }
    const prev = { firstName: selectedBooking.firstName, lastName: selectedBooking.lastName };
    const id = selectedBooking.id;
    setSelectedBooking((p: any) => p ? { ...p, firstName, lastName } : p);
    // (The mutation's own onError says it failed.)
    const onError = () => setSelectedBooking((p: any) => (p && p.id === id) ? { ...p, ...prev } : p);
    if (selectedBooking._isLead) rescheduleLead.mutate({ id, firstName, lastName: lastName || null }, { onError });
    else rescheduleBooking.mutate({ id, firstName, lastName }, { onError });
    setDrawerEdit(null);
  }
  // Phone and company in the drawer: the enquiry's own, or (for a booking,
  // which has neither) its enquiry's. Undefined when there's no enquiry.
  function drawerContact(field: "phone" | "company"): string | null | undefined {
    if (!selectedBooking) return undefined;
    if (selectedBooking._isLead || field in selectedBooking) return selectedBooking[field] ?? null;
    const lead = selectedBooking.leadId ? (allLeads ?? []).find((l: any) => l && l.id === selectedBooking.leadId) : null;
    return lead ? ((lead as any)[field] ?? null) : undefined;
  }
  // ISO datetime → value for <input type="datetime-local"> (yyyy-MM-ddTHH:mm in LOCAL time).
  // The drawer's date editor value: "YYYY-MM-DD", plus "THH:mm" only when the
  // event has a real time — a date-only event must not come back as 1:00 pm.
  function toDrawerDateValue(iso: string | null | undefined): string {
    const full = toDatetimeLocal(iso);
    if (!full) return "";
    return fmtEventTime(iso) ? full : localYmd(iso!);
  }
  // Finished events: an outline, not a filled block. The past should be the
  // quietest thing on a calendar, not compete with what's coming up.
  const PAST_CHIP = 'bg-transparent border border-border text-muted-foreground';
  // A short status word for month-view chips, so status isn't colour alone.
  // Confirmed is the default and gets none.
  function monthChipTag(ev: any): string {
    if (ev._kind === 'lead') return 'ENQ';
    if (ev.status === 'tentative') return 'TBC';
    if (ev.status === 'finished') return 'FINISHED';
    if (ev.status === 'cancelled') return 'CXL';
    return '';
  }
  // Open the enquiry's Event details form (list view) — the EDIT button, and
  // "Add a date" next to Hold this date.
  function startLeadDetailsEdit(lead: any) {
    setEventDetailForm({
      firstName: lead.firstName ?? '',
      lastName: lead.lastName ?? '',
      email: lead.email ?? '',
      phone: lead.phone ?? '',
      company: lead.company ?? '',
      eventType: lead.eventType ?? '',
      // Local date: toISOString() gave the UTC date, a day early for a morning event in NZ.
      eventDate: lead.eventDate ? localYmd(lead.eventDate) : '',
      guestCount: lead.guestCount ?? '',
      budget: lead.budget ?? '',
    });
    setEditingEventDetails(true);
  }
  // Save the list panel's EVENT DETAILS form (the top SAVE on desktop, the
  // sticky bar at the bottom of the form on a phone).
  function saveLeadDetailsEdit(lead: any) {
    const firstName = String(eventDetailForm.firstName ?? '').trim();
    const email = String(eventDetailForm.email ?? '').trim();
    if (!firstName) { toast.error("First name is required."); return; }
    if (email && !looksLikeEmail(email)) { toast.error(BAD_EMAIL_MSG); return; }
    updateLeadDetails.mutate({
      id: lead.id,
      firstName,
      lastName: String(eventDetailForm.lastName ?? '').trim() || null,
      email: email || undefined,
      phone: String(eventDetailForm.phone ?? '').trim() || null,
      company: String(eventDetailForm.company ?? '').trim() || null,
      eventType: eventDetailForm.eventType || null,
      // Keep the event's time when only the day changes; a date-only
      // value used to wipe it.
      eventDate: eventDetailForm.eventDate
        ? (combineLocalDateTime(eventDetailForm.eventDate, lead.eventDate && fmtEventTime(lead.eventDate)
            ? (() => { const d = new Date(lead.eventDate); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; })()
            : null) ?? eventDetailForm.eventDate)
        : null,
      guestCount: eventDetailForm.guestCount !== '' ? Number(eventDetailForm.guestCount) : null,
      budget: eventDetailForm.budget !== '' ? Number(eventDetailForm.budget) : null,
    });
  }
  // The calendar date as the venue sees it. Date-only events are stored at UTC
  // midnight, which is already that date; timed ones are read in local time.
  function localYmd(iso: string | Date): string {
    const d = new Date(iso);
    if (!fmtEventTime(d)) return d.toISOString().slice(0, 10);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function toDatetimeLocal(iso: string | null | undefined): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  // ISO datetime → "HH:MM" in LOCAL time (for <input type="time">).
  function toTimeLocal(iso: string | null | undefined): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    // A date-only event has no time: show an empty box, not "1:00 pm" (UTC
    // midnight read in NZ time).
    if (!fmtEventTime(d)) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  // Combine an existing ISO date (or a fallback date) with an "HH:MM" string
  // and return a new datetime-local value (yyyy-MM-ddTHH:mm) ready for save.
  // If no base date is available we anchor to the existing start date.
  function combineDateAndTime(baseIso: string | null | undefined, hhmm: string, fallbackIso?: string | null): string {
    const anchor = baseIso || fallbackIso;
    if (!anchor || !hhmm) return "";
    if (isNaN(new Date(anchor).getTime())) return "";
    // Start from the event's calendar day (a date-only value is UTC midnight).
    const d = new Date(`${localYmd(anchor)}T00:00:00`);
    const [hStr, mStr] = hhmm.split(":");
    const h = Number(hStr); const m = Number(mStr);
    if (Number.isNaN(h) || Number.isNaN(m)) return "";
    d.setHours(h, m, 0, 0);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const updateLeadDetails = trpc.leads.update.useMutation({
    onSuccess: (data, vars) => {
      refetchLeads();
      // Fields left out of the save (undefined) keep their shown value.
      const saved = Object.fromEntries(Object.entries(vars).filter(([, v]) => v !== undefined));
      setSelectedLead((prev: any) => prev ? { ...prev, ...saved } : prev);
      setEditingEventDetails(false);
      if (vars.guestCount !== undefined && offerFoodRescale(data, { leadId: vars.id })) return;
      toast.success("Event details saved");
      showCascadedToast(data);
    },
    onError: (err, vars) => {
      if (promptClashOverride(err, () => updateLeadDetails.mutate({ ...vars, allowClash: true }), { confirmLabel: "Save anyway" })) return;
      toast.error("Failed to save event details");
    },
  });
  const updateStatusMut = trpc.leads.updateStatus.useMutation({
    onSuccess: (data, variables) => {
      // Keep the row where it is, marked "Moved to … · Undo" (or drop the mark
      // when this change WAS the undo). See movedRows.
      const wasUndo = undoingRef.current.delete(variables.id);
      const from = statusPriorRef.current[variables.id];
      delete statusPriorRef.current[variables.id];
      setMovedRows(prev => {
        if (wasUndo) { if (!prev[variables.id]) return prev; const { [variables.id]: _gone, ...rest } = prev; return rest; }
        // Only a row that was on screen can stay on screen.
        const place = prev[variables.id]?.place ?? statusPlaceRef.current[variables.id];
        if (!from || from === variables.status || !place) return prev;
        return { ...prev, [variables.id]: { from: prev[variables.id]?.from ?? from, to: variables.status, place } };
      });
      refetchLeads();
      utils.bookings.clashes.invalidate();
      setSelectedLead((prev: any) => prev && prev.id === variables.id ? { ...prev, status: variables.status, respondedAt: prev.respondedAt ?? new Date(), lastActivityAt: new Date() } : prev);
      // Moving to/from "tentative" starts/ends a date hold on the server.
      const holdPatch = { holdUntil: data?.holdUntil ?? null, ...(data?.holdUntil ? {} : { holdNote: null }) };
      setSelectedLead((prev: any) => prev && prev.id === variables.id ? { ...prev, ...holdPatch } : prev);
      setSelectedBooking((prev: any) => prev && prev._isLead && prev.id === variables.id ? { ...prev, ...holdPatch } : prev);
      utils.holds.invalidate();
      if (selectedLead?.id === variables.id) utils.leads.getActivity.invalidate({ leadId: selectedLead.id });
      // Status changes (especially → 'booked') affect bookings list, calendar, and dashboard tiles.
      utils.bookings.invalidate();
      utils.dashboard.invalidate();
      utils.leads.eventsByMonth.invalidate();
      utils.followUps.leadStatus.invalidate({ leadId: variables.id });
      // Moving off New is a reply: rule tasks may tick off, alerts go, and
      // the conversation's "Awaiting your reply" reads inbox.replyStatus.
      utils.tasks.invalidate();
      utils.notifications.invalidate();
      utils.inbox.replyStatus.invalidate();
      if (suppressStatusToast.current) {
        suppressStatusToast.current = false;
        return;
      }
      // Automated task rules (Settings → Automated Tasks) report what they made.
      const made = (data as any)?.tasksCreated ?? 0;
      const base = made > 0 ? `Status updated — ${made} task${made === 1 ? '' : 's'} added to your Tasks.` : "Status updated.";
      const text = replyOutcomeText(base, { ticked: (data as any)?.ticked ?? [] });
      // A status change doesn't answer the client's email, so ask. Not when
      // it moved the enquiry off New: that counts as the reply (the server
      // recorded it), so nothing would be left to mark.
      const l: any = (allLeads ?? []).find((x: any) => x?.id === variables.id);
      const rs = replyStatus.get(variables.id);
      const priorStatus = from ?? l?.status;
      if (l && priorStatus !== 'new' && awaitingVenue({ ...l, status: variables.status }, rs?.direction === 'in' ? rs.at : null, { partial: isPartialLead(l) }) === 'client_wrote') {
        const first = (l.firstName ?? '').trim() || 'them';
        toast.success(`${/[.!?]$/.test(text) ? text : `${text}.`} Did you reply to ${first}?`, {
          action: { label: 'Mark as replied', onClick: () => askMarkReplied(l) },
          duration: 12000,
        });
      } else {
        toast.success(text);
      }
    },
    onError: (err, variables) => {
      suppressStatusToast.current = false;
      undoingRef.current.delete(variables.id);
      if (getClashes(err)) {
        // Undo the optimistic status flip, then ask "Book anyway?".
        const prior = (allLeads ?? []).find((l: any) => l.id === variables.id)?.status;
        if (prior) {
          setSelectedBooking((prev: any) => prev && prev._isLead && prev.id === variables.id ? { ...prev, status: prior } : prev);
          setSelectedLead((prev: any) => prev && prev.id === variables.id ? { ...prev, status: prior } : prev);
        }
        promptClashOverride(err, () => {
          updateStatus.mutate({ ...variables, allowClash: true });
          setSelectedBooking((prev: any) => prev && prev._isLead && prev.id === variables.id ? { ...prev, status: variables.status } : prev);
        }, { confirmLabel: variables.status === 'tentative' ? 'Hold anyway' : 'Book anyway' });
      }
    },
  });
  const bulkUpdateStatusMut = trpc.leads.bulkUpdateStatus.useMutation({
    onSuccess: (data) => {
      refetchLeads();
      // Moving enquiries off New is a reply: rule tasks tick off, alerts go.
      utils.tasks.invalidate();
      utils.notifications.invalidate();
      utils.inbox.replyStatus.invalidate();
      utils.dashboard.invalidate();
      setSelectedLeadIds(new Set());
      setBulkSelectMode(false);
      utils.holds.invalidate();
      const tickedN = (data as any).ticked ?? 0;
      toast.success(`${data.updated} lead${data.updated === 1 ? '' : 's'} updated${tickedN ? ` · ${tickedN} task${tickedN === 1 ? '' : 's'} ticked off` : ''}`);
      // Clashing leads are skipped, not failed — say which and why.
      const skipped = (data as any).skipped as { id: number; name: string; clashes: string[] }[] | undefined;
      if (skipped?.length) {
        toast.warning(`${skipped.length} skipped — the date is already taken`, {
          description: <div className="space-y-1">{skipped.map(s => <div key={s.id}>{s.name} — {s.clashes[0]}</div>)}</div>,
          duration: 12000,
        });
      }
    },
    onError: (err) => toast.error(err.message || 'Bulk update failed'),
  });
  // Every move to Lost — status select, drawer, pipeline buttons, bulk bar,
  // "cancel enquiry" — goes through these two wrappers, which first ask why
  // (LostReasonDialog). Skip still marks it lost; cancel leaves it as it was.
  type UpdateStatusVars = Parameters<typeof updateStatusMut.mutate>[0];
  const [lostPrompt, setLostPrompt] = useState<null | { single?: UpdateStatusVars; bulkIds?: number[]; name?: string; prior?: string }>(null);
  // Moving an enquiry with no space to Booked / Confirmed / Tentative asks for
  // the space right there (ConfirmSpaceDialog), then carries on with the change.
  const [spacePrompt, setSpacePrompt] = useState<null | { vars: UpdateStatusVars; name?: string; prior?: string }>(null);
  // Read by the drawer's Status menu as it closes: when picking a status opened
  // one of these, the menu must not pull focus back to itself (behind the pop-up).
  const statusPromptOpenRef = useRef(false);
  statusPromptOpenRef.current = !!(lostPrompt || spacePrompt);
  const updateStatus = {
    ...updateStatusMut,
    mutate: (vars: UpdateStatusVars, callOpts?: Parameters<typeof updateStatusMut.mutate>[1]) => {
      const priorStatus: string | undefined = (allLeads ?? []).find((x: any) => x?.id === vars.id)?.status;
      if (priorStatus) statusPriorRef.current[vars.id] = priorStatus;
      // Where the row is in the list as shown (its group, the rows beside it),
      // so it can stay there ("Moved to … · Undo").
      const place = keptPlace(enquiryLayoutRef.current, vars.id);
      if (place) statusPlaceRef.current[vars.id] = place;
      if (vars.status === 'lost' && vars.lostReason === undefined) {
        const l: any = (allLeads ?? []).find((x: any) => x?.id === vars.id);
        setLostPrompt({ single: vars, name: l ? `${l.firstName ?? ''} ${l.lastName ?? ''}`.trim() : undefined, prior: l?.status });
        return;
      }
      // Confirming an enquiry with no space asks for one inline, rather than
      // failing with a toast (the server also accepts spaceName here).
      if (['booked', 'confirmed', 'tentative'].includes(vars.status) && vars.spaceName === undefined) {
        const l: any = (allLeads ?? []).find((x: any) => x?.id === vars.id);
        // The open panel may hold a fresher copy than the list.
        const open: any = [selectedBooking, selectedLead].find((x: any) => x && x.id === vars.id && (x._isLead || x === selectedLead));
        const space = (open?.spaceName ?? l?.spaceName ?? '').toString().trim();
        if ((l || open) && !space) {
          const src = open ?? l;
          setSpacePrompt({ vars, name: `${src.firstName ?? ''} ${src.lastName ?? ''}`.trim() || undefined, prior: l?.status ?? src.status });
          return;
        }
      }
      updateStatusMut.mutate(vars, callOpts);
    },
  };
  // Undo for a row marked "Moved to …": the same server path as any status
  // change (holds/bookings are created or cancelled there), so a refusal comes
  // back as an error and is shown, and the mark stays.
  const undoMove = (leadId: number) => {
    const m = movedRows[leadId];
    if (!m) return;
    undoingRef.current.add(leadId);
    updateStatus.mutate({ id: leadId, status: m.from as any }, {
      onError: (err: any) => { if (!getClashes(err)) toast.error(err?.message || "Couldn't undo that status change"); },
    });
  };
  const confirmSpace = (spaceName: string) => {
    const p = spacePrompt;
    setSpacePrompt(null);
    if (!p) return;
    const patch = (prev: any) => prev && prev.id === p.vars.id ? { ...prev, spaceName } : prev;
    setSelectedLead(patch);
    setSelectedBooking((prev: any) => prev?._isLead ? patch(prev) : prev);
    updateStatusMut.mutate({ ...p.vars, spaceName });
  };
  const cancelSpace = () => {
    const p = spacePrompt;
    setSpacePrompt(null);
    // Undo any optimistic status the caller already showed.
    if (p?.prior) {
      const undo = (prev: any) => prev && prev.id === p.vars.id && prev.status === p.vars.status ? { ...prev, status: p.prior } : prev;
      setSelectedLead(undo);
      setSelectedBooking((prev: any) => prev?._isLead ? undo(prev) : prev);
    }
  };
  const bulkUpdateStatus = {
    ...bulkUpdateStatusMut,
    mutate: (vars: Parameters<typeof bulkUpdateStatusMut.mutate>[0]) => {
      if (vars.status === 'lost' && vars.lostReason === undefined) { setLostPrompt({ bulkIds: vars.ids }); return; }
      bulkUpdateStatusMut.mutate(vars);
    },
  };
  const confirmLost = (reason: string | null, note: string | null) => {
    const p = lostPrompt;
    setLostPrompt(null);
    if (!p) return;
    const extra = { lostReason: (reason ?? undefined) as any, lostReasonNote: note ?? undefined };
    if (p.single) updateStatusMut.mutate({ ...p.single, ...extra });
    else if (p.bulkIds) bulkUpdateStatusMut.mutate({ ids: p.bulkIds, status: 'lost', ...extra });
  };
  const cancelLost = () => {
    const p = lostPrompt;
    setLostPrompt(null);
    undoingRef.current.clear();
    // Undo any optimistic "lost" the caller already showed.
    if (p?.single && p.prior) {
      const undo = (prev: any) => prev && prev.id === p.single!.id && prev.status === 'lost' ? { ...prev, status: p.prior } : prev;
      setSelectedLead(undo);
      setSelectedBooking((prev: any) => prev?._isLead ? undo(prev) : prev);
    }
  };
  const bulkDelete = trpc.leads.bulkDelete.useMutation({
    onSuccess: (data) => {
      utils.leads.list.invalidate();
      setSelectedLeadIds(new Set());
      setBulkSelectMode(false);
      setShowBulkDeleteConfirm(false);
      toast.success(`${data.deleted} enquir${data.deleted === 1 ? 'y' : 'ies'} deleted`);
    },
    onError: (err) => toast.error(err.message || 'Delete failed'),
  });
  const addNote = trpc.leads.addNote.useMutation({
    onSuccess: () => {
      setNoteText("");
      utils.leads.getActivity.invalidate({ leadId: selectedLead?.id });
      if (selectedLead?.status === 'new') {
        suppressStatusToast.current = true;
        updateStatus.mutate({ id: selectedLead.id, status: 'contacted' });
        setSelectedLead((prev: any) => prev ? { ...prev, status: 'contacted' } : prev);
        toast.success("Note added! Enquiry moved to Events.");
      } else {
        toast.success("Note added");
      }
    },
  });
  const createRunsheet = trpc.runsheets.create.useMutation({
    onSuccess: (data, variables) => {
      toast.success('Runsheet created!');
      utils.runsheets.list.invalidate();
      const leadParam = variables.leadId ? `&leadId=${variables.leadId}` : '';
      setLocation(`/runsheet?id=${data.id}${leadParam}`);
    },
    onError: () => toast.error('Failed to create runsheet'),
  });
  const ensureBookingForLead = trpc.bookings.ensureForLead.useMutation({
    onSuccess: (booking: any) => {
      if (booking) {
        setSelectedBooking(booking);
        utils.bookings.list.invalidate();
        utils.bookings.byMonth.invalidate();
        utils.leads.eventsByMonth.invalidate();
      }
    },
    onError: (err: any) => toast.error(err?.message || 'Failed to open event'),
  });
  /**
   * Open the rich event drawer for any calendar item. If the item is a real
   * booking, just show it. If it's a lead with status booked/confirmed/finished,
   * resolve (or auto-create) the matching booking row so the drawer renders the
   * full quick-actions set (OPEN EVENT, BEO PDF, FLOOR PLAN, etc.). Otherwise
   * fall back to the lead drawer.
   */
  // Open an enquiry from somewhere other than its row (client history, Win
  // back, after a merge): the drawer if one is in use, else the list detail.
  function openLeadById(id: number) {
    const l: any = (allLeads ?? []).find((x: any) => x?.id === id);
    if (!l) { refetchLeads(); toast("That enquiry isn't loaded yet. Try again in a moment."); return; }
    if (leadViewMode === "list" && !selectedBooking && !showWinBack) { selectLead(l); return; }
    openEventDrawer({ ...l, _isLead: true });
  }
  function openEventDrawer(item: any) {
    if (!item) return;
    setDrawerPaymentsOpen(false);
    // Clear any half-finished inline edit from a previously-open event so the
    // next drawer doesn't show a stale field value.
    setDrawerEdit(null);
    const isBookingType = item._type === 'booking' || (!('_type' in item) && 'leadId' in item && !item._isLead);
    if (isBookingType) { setSelectedBooking(item); return; }
    if (['booked', 'confirmed', 'finished'].includes(item.status)) {
      setSelectedBooking({ ...item, _isLead: true });
      // A click that reaches two handlers must not ask for the event twice.
      if (!ensureBookingForLead.isPending) ensureBookingForLead.mutate({ leadId: item.id });
      return;
    }
    setSelectedBooking({ ...item, _isLead: true });
  }
  const deleteBooking = trpc.bookings.delete.useMutation({
    onSuccess: (data: any) => {
      setSelectedBooking(null);
      utils.bookings.list.invalidate();
      utils.bookings.byMonth.invalidate();
      utils.leads.eventsByMonth.invalidate();
      utils.dashboard.stats.invalidate();
      const enquiry = data?.enquiry;
      if (enquiry && enquiry.status !== 'lost') {
        // The enquiry this event came from is still on the calendar for that date
        // (as an enquiry). Without this the delete looks like it did nothing.
        // A booked enquiry brings its event back when it's opened from the calendar,
        // so for those the message stays until it's dismissed.
        const bringsItBack = ['booked', 'confirmed', 'finished'].includes(enquiry.status ?? '');
        toast.success('Event deleted', {
          description: bringsItBack
            ? 'Its enquiry is still marked Booked, so it stays on the calendar, and opening it brings the event back. Delete the enquiry too to remove it for good.'
            : 'Its enquiry is still in Enquiries, so it still shows on the calendar for that date.',
          duration: bringsItBack ? Infinity : 12000,
          closeButton: bringsItBack,
          action: { label: 'Delete enquiry too', onClick: () => deleteLead.mutate({ id: enquiry.id }) },
        });
      } else {
        toast.success('Event deleted');
      }
    },
    onError: (err: any) => toast.error(err?.message || 'Failed to delete event'),
  });
  const deleteLead = trpc.leads.delete.useMutation({
    onSuccess: () => {
      utils.leads.list.invalidate();
      utils.leads.eventsByMonth.invalidate();
      utils.bookings.byMonth.invalidate();
      utils.dashboard.stats.invalidate();
      setSelectedLead(null);
      setSelectedBooking(null);
      toast.success("Record deleted");
    },
    onError: (err: any) => toast.error(err?.message || "Failed to delete record"),
  });
  const markRead = trpc.leads.markRead.useMutation({
    onSuccess: (_data, vars) => {
      // Update the local lead list so the badge count drops immediately
      utils.leads.list.invalidate();
    },
  });

  // Helper: open an enquiry and mark it as read. Every entry point (list rows,
  // client history, alerts, win-back) now opens the one shared enquiry drawer,
  // so an enquiry looks and behaves the same however you reach it.
  function selectLead(lead: any) {
    setEditingEventDetails(false);
    if (lead && !lead.readAt) {
      markRead.mutate({ id: lead.id });
    }
    openEventDrawer({ ...lead, _isLead: true });
  }

  // ── Browser history (Back/Forward through tabs and records) + Cmd/Ctrl-K finder ──
  const [finderOpen, setFinderOpen] = useState(false);
  const openLeadFromUrlOrFinder = async (id: number): Promise<boolean> => {
    const lead: any = (allLeads ?? []).find((l: any) => l && l.id === id) ?? await utils.leads.get.fetch({ id }).catch(() => null);
    if (!lead) { toast.error("That enquiry no longer exists."); return false; }
    openEventDrawer({ ...lead, _isLead: true });
    return true;
  };
  const openBookingFromUrl = async (id: number): Promise<boolean> => {
    const b: any = await utils.bookings.getById.fetch({ id }).catch(() => null);
    if (!b) { toast.error("That event no longer exists."); return false; }
    openEventDrawer(b);
    return true;
  };
  useDashboardHistory<DashTab>({
    tab,
    setTab,
    normalizeTab: raw => !isDashTab(raw) ? null : raw === "pipeline" ? "enquiries" : isStaff && raw !== "calendar" && raw !== "tasks" ? "calendar" : raw,
    isTabAllowed: t => t !== "pipeline" && (!isStaff || t === "calendar" || t === "tasks"),
    drawer: selectedBooking
      ? { kind: selectedBooking._isLead ? "lead" : "booking", id: selectedBooking.id }
      : selectedLead ? { kind: "lead", id: selectedLead.id } : null,
    closeDrawer: () => { setSelectedBooking(null); setSelectedLead(null); },
    openLead: openLeadFromUrlOrFinder,
    openBooking: openBookingFromUrl,
    leadsLoaded: !!allLeads,
    tabParams: { tab: "enquiries", keys: LIST_PARAM_KEYS },
  });

  const parseEnquiryMutation = trpc.leads.parseEnquiryText.useMutation({
    onSuccess: (result) => {
      if (result.success && result.data) {
        const d = result.data as any;
        setAddEnquiryForm(f => ({
          ...f,
          firstName: d.firstName ?? f.firstName,
          lastName: d.lastName ?? f.lastName,
          email: d.email ?? f.email,
          phone: d.phone ?? f.phone,
          company: d.company ?? f.company,
          eventType: d.eventType ?? f.eventType,
          eventDate: d.eventDate ?? f.eventDate,
          guestCount: d.guestCount ? String(d.guestCount) : f.guestCount,
          budget: d.budget ? String(d.budget) : f.budget,
          message: d.message ?? f.message,
        }));
        setEnquiryPasteMode(false);
        toast.success('Details extracted — review and confirm below');
      } else {
        toast.error('Could not extract details — try adding manually');
      }
      setEnquiryParsing(false);
    },
    onError: (err: any) => { toast.error(err?.message || 'Failed to parse text'); setEnquiryParsing(false); },
  });

  const createEnquiry = trpc.leads.create.useMutation({
    onSuccess: (created: any, vars: any) => {
      // Mirror the calendar quick-create: if the user added the enquiry
      // already marked as Booked/Confirmed, materialise a booking row so
      // it actually becomes a real event (calendar, BEO, runsheet).
      // Without this, "Add Enquiry → Booked" left the row stuck as an
      // enquiry forever even though the status said booked.
      if (vars?.status === 'booked' && created?.id) {
        ensureBookingForLead.mutate({ leadId: created.id });
      }
      refetchLeads();
      utils.bookings.byMonth.invalidate();
      utils.leads.eventsByMonth.invalidate();
      setShowAddLead(false);
      setAddEnquiryForm({ firstName: '', lastName: '', email: '', phone: '', company: '', eventType: '', eventDate: '', eventTime: '', guestCount: '', budget: '', message: '', status: 'new', spaceName: '', source: '' });
      setEnquiryPasteText('');
      // Keep the entry mode the user chose (handled by chooseEnquiryMode).
      // Open the new enquiry so they land on it instead of an empty list. A
      // booked one becomes an event via ensureBookingForLead above, so leave it.
      if (created?.id && vars?.status !== 'booked') {
        if (leadViewMode === "list") selectLead(created); else openEventDrawer({ ...created, _isLead: true });
      }
      toast.success(vars?.status === 'booked' ? 'Confirmed event added!' : 'Added successfully!');
    },
    onError: (err, vars) => {
      if (promptClashOverride(err, () => createEnquiry.mutate({ ...vars, allowClash: true }))) return;
      toast.error('Failed to add record');
    },
  });
  const createEnquiryFromCalendar = trpc.leads.create.useMutation({
    onSuccess: (created: any, vars: any) => {
      // If user picked "Confirmed", materialise a real booking row so it's
      // a true Event (not a pending enquiry) — server already sets the lead's
      // status to 'booked'; we just need the matching booking record so it
      // shows on the calendar and BEO/Runsheet are unlocked.
      if (vars?.status === 'booked' && created?.id) {
        ensureBookingForLead.mutate({ leadId: created.id });
      }
      refetchLeads();
      refetchMonthLeadEvents();
      utils.bookings.byMonth.invalidate();
      setQuickCreateDate(null);
      setQuickCreateForm({ firstName: '', lastName: '', eventType: '', eventTime: '', guestCount: '', notes: '', status: 'new', spaceName: '' });
      toast.success(vars?.status === 'booked' ? 'Confirmed event added!' : 'Event added to calendar!');
    },
    onError: (err, vars) => {
      if (promptClashOverride(err, () => createEnquiryFromCalendar.mutate({ ...vars, allowClash: true }))) return;
      toast.error('Failed to create event');
    },
  });
  const updateSettings = trpc.venue.update.useMutation({
    onSuccess: () => { refetchSettings(); utils.quickstart.setupStatus.invalidate(); toast.success("Settings saved!"); },
    onError: (err) => toast.error(err.message || "Failed to save settings"),
  });
  const testEmailMutation = trpc.venue.testEmail.useMutation({
    onSuccess: () => toast.success("Test email sent! Check your inbox."),
    onError: (err) => toast.error(err.message || "Failed to send test email"),
  });
  // Live preview for the branded proposal-template editor (Brand Pack).
  const [proposalTemplatePreview, setProposalTemplatePreview] = useState<string | null>(null);
  const previewProposalTemplate = trpc.proposals.previewTemplate.useMutation({
    onSuccess: (r) => setProposalTemplatePreview(r.html),
    onError: (err) => toast.error(err.message || "Couldn't build the preview"),
  });
  const [nbiServiceList, setNbiServiceList] = useState<{ id: string; name: string; serviceType: string; duration: number; sections?: { id: string; name: string }[] }[]>([]);
  // Stores the selected service NAME (not ID — NBI IDs have a random prefix that changes each API call)
  const [nbiSelectedServiceId, setNbiSelectedServiceId] = useState<string>('');
  // Space → service mappings UI state
  const [nbiMappings, setNbiMappings] = useState<{ spaceName: string; serviceId: string; sectionId: string }[]>(() => {
    try { return JSON.parse((venueSettings as any)?.nbiServiceMappings ?? '[]'); } catch { return []; }
  });
  // Re-sync when venueSettings loads
  React.useEffect(() => {
    if ((venueSettings as any)?.nbiServiceMappings) {
      try { setNbiMappings(JSON.parse((venueSettings as any).nbiServiceMappings)); } catch {}
    }
  }, [(venueSettings as any)?.nbiServiceMappings]);
  // Auto-load NBI services when integrations tab opens with saved credentials
  const nbiAccountIdSaved = (venueSettings as any)?.nbiAccountId as string | undefined;
  const nbiVenueIdSaved = (venueSettings as any)?.nbiVenueId as string | undefined;
  const { data: nbiServicesAuto } = trpc.venue.listNbiServices.useQuery(
    { accountId: nbiAccountIdSaved ?? '', venueId: nbiVenueIdSaved ?? '' },
    { enabled: !!nbiAccountIdSaved && !!nbiVenueIdSaved, staleTime: 60_000 * 5 },
  );
  useEffect(() => {
    if (nbiServicesAuto && nbiServicesAuto.length && nbiServiceList.length === 0) {
      setNbiServiceList(nbiServicesAuto as any);
    }
  }, [nbiServicesAuto]);

  const verifyNbiMutation = trpc.venue.verifyNbi.useMutation({
    onSuccess: async (data) => {
      if (!data.valid) {
        toast.error(`NowBookIt connection failed: ${data.error ?? 'Unknown error'}`);
        return;
      }
      const svc = (data as any).services ?? [];
      setNbiServiceList(svc);
      // ── Auto-save credentials + enable auto-sync as soon as the test passes.
      // This removes a footgun where users clicked TEST CONNECTION, saw the
      // success toast, and assumed the integration was live — without ever
      // hitting SAVE or the toggle. Critically, we await the save and only
      // claim "auto-sync ON" once the DB write succeeded.
      const accountId = (document.getElementById('nbi-account-id') as HTMLInputElement)?.value || '';
      const venueId = (document.getElementById('nbi-venue-id') as HTMLInputElement)?.value || '';
      const serviceId = (document.getElementById('nbi-service-id') as HTMLSelectElement)?.value || '';
      const sectionId = (document.getElementById('nbi-section-id') as HTMLSelectElement)?.value || '';
      if (!accountId || !venueId) {
        toast.success(`Verified${svc.length ? ` · ${svc.length} service${svc.length === 1 ? '' : 's'}` : ''} — but no Account/Venue ID to save.`);
        return;
      }
      try {
        await updateSettings.mutateAsync({
          nbiAccountId: accountId,
          nbiVenueId: venueId,
          nbiServiceId: serviceId || undefined,
          nbiSectionId: sectionId || undefined,
          nbiSyncEnabled: 1,
        });
        toast.success(`Connected — auto-sync ON${svc.length ? ` · ${svc.length} service${svc.length === 1 ? '' : 's'}` : ''}.`);
      } catch (e: any) {
        toast.error(`Verified, but couldn't save settings: ${e?.message ?? 'Unknown error'}. Please click SAVE manually.`);
      }
    },
    onError: (err) => toast.error(err.message || "Failed to verify NowBookIt credentials"),
  });
  // Inbound webhook URL (NBI → VFHQ). Generated lazily server-side.
  const { data: nbiWebhook, refetch: refetchNbiWebhook } = trpc.venue.getNbiWebhookUrl.useQuery(
    undefined,
    { enabled: !!nbiAccountIdSaved && !!nbiVenueIdSaved, staleTime: Infinity },
  );
  const regenWebhookMutation = trpc.venue.regenerateNbiWebhookSecret.useMutation({
    onSuccess: () => { refetchNbiWebhook(); toast.success('Webhook URL regenerated — paste the new one into NowBookIt.'); },
    onError: (err) => toast.error(err.message || 'Failed to regenerate webhook'),
  });
  const pushToNbiMutation = trpc.bookings.pushToNbi.useMutation({
    onSuccess: (data) => {
      if ("platform" in data && data.platform) {
        // The new connection sends for real: it sent (or checked) this event.
        toast.success(data.message || "Sent to Now Book It.");
      } else if (data.alreadyPushed) {
        toast.success(data.nbiBookingId ? `Already in NowBookIt (#${data.nbiBookingId})` : "Already in Now Book It (sent by the new connection)");
      } else {
        toast.success(`Pushed to NowBookIt${data.nbiBookingId ? ` (#${data.nbiBookingId})` : ''}!`);
      }
      utils.bookings.list.invalidate();
      utils.bookings.byMonth.invalidate();
      utils.nbi.eventStatus.invalidate();
    },
    onError: (err) => toast.error(err.message || "Failed to push to NowBookIt"),
  });
  const markNbiSyncedMutation = trpc.bookings.markNbiSynced.useMutation({
    onSuccess: () => {
      toast.success("Marked as synced in NowBookIt — VenueFlow will stop trying to re-push.");
      utils.bookings.list.invalidate();
      utils.bookings.byMonth.invalidate();
    },
    onError: (err) => toast.error(err.message || "Failed to update sync status"),
  });
  const clearNbiSyncMutation = trpc.bookings.clearNbiSync.useMutation({
    onSuccess: () => {
      toast.success("Cleared NowBookIt sync — you can push again.");
      utils.bookings.list.invalidate();
      utils.bookings.byMonth.invalidate();
    },
    onError: (err) => toast.error(err.message || "Failed to clear sync"),
  });
  const createSpace = trpc.spaces.create.useMutation({
    onSuccess: () => { refetchSpaces(); utils.quickstart.setupStatus.invalidate(); setShowAddSpace(false); setSpaceForm({ name: "", description: "", minCapacity: "", maxCapacity: "", minSpend: "", minSpendWeekend: "", packagesFromPp: "", showPricingOnForm: false, color: "" }); toast.success("Space added!"); },
  });
  const updateSpace = trpc.spaces.update.useMutation({
    onSuccess: () => { refetchSpaces(); setShowEditSpace(false); setEditingSpace(null); toast.success("Space updated!"); },
  });
  const deleteSpace = trpc.spaces.delete.useMutation({
    onSuccess: () => { refetchSpaces(); toast.success("Space deleted!"); },
  });
  const getBeoTokenMutation = trpc.bookings.getOrCreateBeoToken.useMutation();

  // Menu packages
  const { data: menuPackages, refetch: refetchMenuPackages } = trpc.menu.listPackages.useQuery(undefined, { enabled: !!user?.id });
  const [menuForm, setMenuForm] = useState({ name: "", type: "food" as "food"|"beverages"|"food_and_beverages", description: "", pricePerHead: "", customPriceLabel: "", chefNotes: "", pdfUrl: "", pdfName: "" });
  const [menuPdfUploading, setMenuPdfUploading] = useState(false);
  const [showMenuForm, setShowMenuForm] = useState(false);
  const [editingPackageId, setEditingPackageId] = useState<number|null>(null);

  // Email compose state
  const [showEmailModal, setShowEmailModal] = useState(false);
  showEmailModalRef.current = showEmailModal;
  const [emailForm, setEmailForm] = useState({ subject: "", body: "" });
  // Set when the composer was opened from a client's email ("Reply"), so the
  // send threads under it (In-Reply-To / References). Cleared on close.
  const [emailThread, setEmailThread] = useState<{ inReplyTo: string; references: string[] } | null>(null);
  useEffect(() => { if (!showEmailModal) setEmailThread(null); }, [showEmailModal]);
  const replyStatus = useReplyStatus(isAuthenticated && !isStaff);
  const openEmailReply = (lead: { firstName?: string | null }, reply: ReturnType<typeof buildReply>) => {
    setEmailForm({ subject: reply.subject, body: `Hi ${lead.firstName ?? ''},\n\n` });
    setEmailThread({ inReplyTo: reply.inReplyTo, references: reply.references });
    setShowEmailModal(true);
  };
  const [emailAttachments, setEmailAttachments] = useState<Array<{ filename: string; content: string; contentType: string }>>([]);
  // Signature profile for the compose modal ('' = none). Every new email
  // starts on the venue's default (first) signature — the modal shows exactly
  // which one is added, and email.send appends that same profile.
  const [emailSigId, setEmailSigId] = useState('');
  useEffect(() => {
    if (showEmailModal) setEmailSigId(defaultSignatureId(venueSettings as any) ?? '');
  }, [showEmailModal]);
  // One-click "Attach proposal": when set, the reply carries this enquiry's
  // proposal as a PDF (server renders it from the token) AND its clickable link
  // is dropped into the body. Cleared whenever the modal closes.
  const [proposalAttached, setProposalAttached] = useState<{ token: string; filename: string } | null>(null);
  useEffect(() => { if (!showEmailModal) setProposalAttached(null); }, [showEmailModal]);
  // Email Templates
  const { data: emailTemplates } = trpc.templates.list.useQuery(undefined, { enabled: isAuthenticated });
  // One-click templates in the compose window: links ({{proposalLink}} etc.)
  // come from the server; `pickedTemplate` remembers which one was used and
  // which of its variables came out blank for this enquiry.
  const [pickedTemplate, setPickedTemplate] = useState<{ id: number; blanks: string[] } | null>(null);
  const { data: composeLinks } = trpc.leads.getTemplateLinks.useQuery(
    { leadId: selectedLead?.id ?? 0 },
    { enabled: showEmailModal && !!selectedLead?.id },
  );
  useEffect(() => { if (!showEmailModal) setPickedTemplate(null); }, [showEmailModal]);
  // Typed text in the composer is not thrown away. Closing it without sending
  // (Escape, the close button, Cancel) keeps the draft for that enquiry (and the
  // email thread it replies in), and it comes back the next time the composer
  // opens for it; a template only replaces typed text after asking. Escape used
  // to reset it to the template. Kept per enquiry and thread, not per email
  // address: one client's two events must not swap drafts, and a reply and a
  // new email each keep their own (shared/composeDraft.ts).
  const composeDrafts = useRef(new Map<string, { subject: string; body: string }>());
  const composeBaseline = useRef(""); // the body as opened, or as last filled from a template
  const composeTo = useRef<ComposeDraftKey>(composeDraftKey(null, null));
  const composeWasOpen = useRef(false);
  const composeTyped = () => !!emailForm.body.trim() && emailForm.body !== composeBaseline.current;
  // A kept draft is typing to keep if the session ends (see lib/sessionExpiry).
  useEffect(() => holdTyping("compose-draft", () => composeDrafts.current.size > 0), []);
  useEffect(() => {
    if (showEmailModal) {
      composeWasOpen.current = true;
      composeTo.current = composeDraftKey(selectedLead?.id, emailThread);
      composeBaseline.current = emailForm.body;
      const slot = composeDraftSlot(composeTo.current);
      const d = slot ? composeDrafts.current.get(slot) : undefined;
      if (d) {
        // Opened with Reply: the typed text comes back, under the reply's subject (it is sent in that thread).
        setEmailForm({ subject: emailThread ? emailForm.subject : d.subject, body: d.body });
        toast.info(`Your unsent email${selectedLead?.firstName ? ` to ${selectedLead.firstName}` : ""} is back.`);
      }
    } else if (composeWasOpen.current) {
      composeWasOpen.current = false;
      const slot = composeDraftSlot(composeTo.current);
      if (slot && composeTyped()) composeDrafts.current.set(slot, { subject: emailForm.subject, body: emailForm.body });
      else if (slot) composeDrafts.current.delete(slot);
    }
  }, [showEmailModal]);
  const addStarterTemplates = trpc.templates.addStarters.useMutation({
    onSuccess: (r) => { utils.templates.list.invalidate(); toast.success(r.added > 0 ? `Added ${r.added} starter templates` : 'You already have the starter templates'); },
    onError: (e) => toast.error(e.message || "Couldn't add the starter templates"),
  });
  // ── Weekly runsheet email ─────────────────────────────────────────────────
  const [showWeeklyModal, setShowWeeklyModal] = React.useState(false);
  const [showPrintWeek, setShowPrintWeek] = React.useState(false);
  const getMondayOfWeek = () => {
    const d = new Date();
    const day = d.getDay();
    d.setDate(d.getDate() - (day === 0 ? 6 : day - 1));
    // Format from LOCAL date parts, not toISOString() (UTC) — in NZ (UTC+12/13)
    // the UTC date is the previous day before ~noon, which defaulted the weekly
    // briefing to Sunday instead of Monday.
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const [weeklyWeekStart, setWeeklyWeekStart] = React.useState(getMondayOfWeek);
  const [weeklySelectedStaff, setWeeklySelectedStaff] = React.useState<Set<string>>(new Set());
  const [weeklySubject, setWeeklySubject] = React.useState('');
  const [weeklyBody, setWeeklyBody] = React.useState('');
  const [weeklyAttachBeos, setWeeklyAttachBeos] = React.useState(true);
  const [weeklyEventsData, setWeeklyEventsData] = React.useState<any>(null);
  const [weeklySending, setWeeklySending] = React.useState(false);
  const [weeklyExtraEmails, setWeeklyExtraEmails] = React.useState('');
  const [weeklySigId, setWeeklySigId] = React.useState('');
  const [weeklyNewStaffName, setWeeklyNewStaffName] = React.useState('');
  const [weeklyNewStaffEmail, setWeeklyNewStaffEmail] = React.useState('');

  // Escape-to-close for the custom modal/drawer overlays. Each mirrors the
  // setter the modal's own close button calls; the hook only binds while open.
  // (The weekly briefing and bulk delete modals close on Escape through their Radix shells.)
  const closeWeeklyModal = () => {
    setShowWeeklyModal(false);
    setWeeklyEventsData(null);
    setWeeklySubject('');
    setWeeklyBody('');
    setWeeklyExtraEmails('');
  };

  // ── Saved BEO / briefing email recipients (Settings → BEO Email Recipients) ──
  const staffEmailList = trpc.staffEmails.list.useQuery(undefined, { enabled: settingsSubTab === "staff-emails" });
  const [newStaffName, setNewStaffName] = React.useState("");
  const [newStaffEmail, setNewStaffEmail] = React.useState("");
  const [staffBulkText, setStaffBulkText] = React.useState("");
  const [staffBulkOpen, setStaffBulkOpen] = React.useState(false);
  const addStaffEmailMut = trpc.staffEmails.add.useMutation({
    onSuccess: () => { staffEmailList.refetch(); setNewStaffName(""); setNewStaffEmail(""); toast.success("Recipient added"); },
    onError: (e: any) => toast.error(e.message || "Could not add recipient"),
  });
  const addStaffBulkMut = trpc.staffEmails.addBulk.useMutation({
    onSuccess: (r: any) => {
      staffEmailList.refetch();
      setStaffBulkText(""); setStaffBulkOpen(false);
      const bits = [`Added ${r.added.length}`];
      if (r.skippedDuplicates) bits.push(`${r.skippedDuplicates} duplicate${r.skippedDuplicates !== 1 ? 's' : ''} skipped`);
      toast.success(bits.join(" · "));
    },
    onError: (e: any) => toast.error(e.message || "Could not import"),
  });
  const removeStaffEmailMut = trpc.staffEmails.remove.useMutation({
    onSuccess: () => { staffEmailList.refetch(); toast.success("Recipient removed"); },
    onError: (e: any) => toast.error(e.message || "Could not remove"),
  });

  const staffEmailsForWeekly = trpc.staffEmails.list.useQuery(undefined, { enabled: showWeeklyModal });
  React.useEffect(() => {
    if (staffEmailsForWeekly.data && showWeeklyModal) {
      setWeeklySelectedStaff(new Set((staffEmailsForWeekly.data as any[]).map((s: any) => s.email)));
    }
  }, [staffEmailsForWeekly.data, showWeeklyModal]);
  const addStaffForWeeklyMutation = trpc.staffEmails.add.useMutation({
    onSuccess: () => { staffEmailsForWeekly.refetch(); setWeeklyNewStaffName(''); setWeeklyNewStaffEmail(''); },
    onError: (e: any) => toast.error(e.message || 'Could not add staff member'),
  });

  const getWeekEventsMutation = trpc.email.getWeekEvents.useMutation({
    onSuccess: (data: any) => {
      setWeeklyEventsData(data);
      // Auto-build subject + body matching the single-event briefing format
      const events: any[] = data.events ?? [];
      const weekLabel: string = data.weekLabel ?? weeklyWeekStart;
      const venueName: string = data.venueName ?? '';
      // Subject: use venue template or default
      if (!weeklySubject) {
        setWeeklySubject(data.staffBriefingSubject
          ? data.staffBriefingSubject.replace(/\{venueName\}/g, venueName).replace(/\{eventDate\}/g, weekLabel).replace(/\{eventTitle\}/g, 'Weekly Runsheets')
          : `Staff Briefing — Week of ${weekLabel}`);
      }
      // Body: one section per event, matching briefing style
      const lines: string[] = [
        'Hi team,',
        '',
        `Here are the runsheets for the week of ${weekLabel}:`,
        '',
      ];
      for (const ev of events) {
        lines.push(`── ${ev.name} · ${ev.dateLabel} · ${ev.timeLabel}${ev.guestCount ? ` · ${ev.guestCount} pax` : ''}${ev.spaceName ? ` · ${ev.spaceName}` : ''}`);
        // Build the live link from the CURRENT origin (venueflowhq.com) — never the
        // server's REPLIT_DEV_DOMAIN, which points at the non-running dev instance.
        if (ev.staffPortalToken) lines.push(`Live runsheet (updates as we edit): ${window.location.origin}/staff/${ev.staffPortalToken}`);
        lines.push('');
      }
      lines.push('BEO PDFs for all events are attached for printing or offline reference.');
      lines.push('');
      lines.push('Thanks!');
      setWeeklyBody(lines.join('\n'));
    },
    onError: (e: any) => toast.error(e.message || 'No events found for that week'),
  });

  const loadWeeklyEvents = () => {
    setWeeklyEventsData(null);
    setWeeklySubject('');
    setWeeklyBody('');
    getWeekEventsMutation.mutate({ weekStart: weeklyWeekStart });
  };

  const emailSendForWeekly = trpc.email.send.useMutation({
    onError: (e: any) => toast.error(e.message || 'Failed to send'),
  });

  const doSendWeeklyBriefing = async () => {
    const adHoc = weeklyExtraEmails.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
    const recipients = Array.from(new Set([...Array.from(weeklySelectedStaff), ...adHoc.map(e => e.toLowerCase())]));
    const invalidAdHoc = adHoc.filter(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
    if (invalidAdHoc.length) { toast.error(`Invalid emails: ${invalidAdHoc.join(', ')}`); return; }
    if (!recipients.length) { toast.error('Select at least one recipient'); return; }
    const events: any[] = weeklyEventsData?.events ?? [];
    if (!events.length) { toast.error('No events loaded'); return; }
    setWeeklySending(true);
    const tId = toast.loading(`Preparing briefing for ${recipients.length} recipient${recipients.length !== 1 ? 's' : ''}…`);
    try {
      // BEOs are rendered and attached server-side (see email.send) so the
      // weekly briefing can never go out with the function sheets silently
      // dropped, which used to happen when a browser fetch of the BEO came
      // back as an HTML fallback instead of a PDF.
      const beoAttach = weeklyAttachBeos
        ? events
            .filter(ev => ev.bookingId != null)
            .map(ev => ({
              bookingId: ev.bookingId,
              filename: `${String(ev.name ?? '').replace(/[^a-z0-9_\- ]/gi, '').trim() || 'Event'} — BEO.pdf`,
            }))
        : [];
      const res: any = await emailSendForWeekly.mutateAsync({
        to: recipients,
        subject: weeklySubject,
        body: weeklyBody,
        beoAttach: beoAttach.length ? beoAttach : undefined,
        signatureId: weeklySigId || undefined,
      });
      // Report the count the SERVER actually attached (a BEO that fails to render
      // is skipped, not silently assumed attached).
      const attached = res?.beoAttached ?? beoAttach.length;
      const failed = res?.beoFailed ?? 0;
      toast.success(
        `Briefing sent — ${events.length} event${events.length !== 1 ? 's' : ''}, ${attached} BEO${attached !== 1 ? 's' : ''} attached${failed ? ` (${failed} couldn't be generated)` : ''}`,
        { id: tId },
      );
      setShowWeeklyModal(false);
      setWeeklyEventsData(null);
      setWeeklySubject('');
      setWeeklyBody('');
      setWeeklyExtraEmails('');
    } catch (err: any) {
      toast.error(err?.message || 'Send failed', { id: tId });
    } finally {
      setWeeklySending(false);
    }
  };

  // "No follow-up" on the toast after a reply: take the date (and its task) off.
  const clearReplyFollowUp = trpc.leads.setFollowUpDate.useMutation({
    onSuccess: (_res, vars) => {
      const patch = (prev: any) => prev && prev.id === vars.id ? { ...prev, followUpDate: null } : prev;
      setSelectedBooking((prev: any) => prev?._isLead ? patch(prev) : prev);
      setSelectedLead(patch);
      utils.tasks.invalidate();
      utils.dashboard.invalidate();
      utils.leads.getActivity.invalidate({ leadId: vars.id });
      utils.followUps.leadStatus.invalidate();
      refetchLeads();
      toast.success("No follow-up. The date and its task are gone.");
    },
    onError: () => toast.error("Couldn't remove the follow-up. Please try again."),
  });
  // An enquiry whose "Mark as replied" should open as soon as its drawer shows
  // (from "Did you reply to Tama?" after a status change).
  const [markRepliedFor, setMarkRepliedFor] = useState<number | null>(null);
  // Once that drawer has shown and then closed or moved to another enquiry,
  // forget it, so the form never opens by itself later on.
  const markArmedShown = useRef(false);
  useEffect(() => {
    if (markRepliedFor == null) { markArmedShown.current = false; return; }
    if (drawerLeadId === markRepliedFor) markArmedShown.current = true;
    else if (markArmedShown.current) { markArmedShown.current = false; setMarkRepliedFor(null); }
  }, [drawerLeadId, markRepliedFor]);
  // Read when the toast's button is pressed, not when the toast was made: the
  // drawer may have been closed (or another opened) since.
  const markRepliedLatest = useRef({ selectedBooking, allLeads });
  markRepliedLatest.current = { selectedBooking, allLeads };
  const askMarkReplied = (lead: any) => {
    const { selectedBooking: open, allLeads: list } = markRepliedLatest.current;
    if (!(open?._isLead && open.id === lead.id)) {
      const fresh = (list ?? []).find((l: any) => l?.id === lead.id) ?? lead;
      openEventDrawer({ ...fresh, _isLead: true });
    }
    setMarkRepliedFor(lead.id);
  };
  /**
   * The open enquiry's reply state, worked out once for the drawer's two
   * places (the follow-up row, the conversation header) so they agree. One
   * Mark as replied per drawer: in the follow-up row when it shows, else in
   * the conversation header. "Arrived" is today or earlier in the venue's
   * time zone, wherever the owner is.
   */
  const drawerReplyState = (lead: any) => {
    const rs = replyStatus.get(lead.id);
    const wroteAt = rs?.direction === 'in' ? rs.at : null;
    const awaiting = awaitingVenue(lead, wroteAt, { partial: isPartialLead(lead) });
    const followUpArrived = followUpDateArrived(lead.followUpDate, Date.now(), venueTz);
    const rowShown = !CLOSED_FOLLOWUP_STATUSES.includes(lead.status) && !isStaff;
    return {
      wroteAt, awaiting, followUpArrived,
      markInRow: rowShown && (!!awaiting || followUpArrived),
      showFollowUp: lead.status === 'new' || followUpArrived,
    };
  };
  // After Mark as replied in the drawer its button goes: focus the follow-up
  // date (or the status) rather than leaving it on the page.
  const drawerReplyFocus = () =>
    document.querySelector<HTMLElement>('[data-followup-row] button') ?? document.getElementById('drawer-status');
  /**
   * After a reply (an email to the client from VenueFlow, or Mark as
   * replied): say what changed, from the server's answer, and show it at once
   * — the open drawer, the list, the Overview, Tasks and the bell.
   */
  const afterReply = (leadId: number, res: Omit<MarkRepliedResult, 'lead'> & { lead: MarkRepliedResult['lead'] | null }, lead: string) => {
    const fresh = res.lead;
    if (fresh) {
      const patch = {
        status: fresh.status, followUpDate: fresh.followUpDate, firstResponseAt: fresh.firstResponseAt,
        respondedAt: fresh.respondedAt, lastReplyAt: fresh.lastReplyAt,
      };
      setSelectedBooking((prev: any) => prev && prev._isLead && prev.id === leadId ? { ...prev, ...patch } : prev);
      setSelectedLead((prev: any) => prev && prev.id === leadId ? { ...prev, ...patch } : prev);
    }
    toast.success(replyOutcomeText(lead, res, { timeZone: venueTz }), res.followUp === 'set' ? {
      action: { label: 'No follow-up', onClick: () => clearReplyFollowUp.mutate({ id: leadId, followUpDate: null }) },
      duration: 12000,
    } : undefined);
    utils.tasks.invalidate();
    utils.notifications.invalidate();
    utils.dashboard.invalidate();
    utils.inbox.invalidate();
    utils.leads.getActivity.invalidate({ leadId });
    utils.followUps.leadStatus.invalidate();
    refetchLeads();
  };
  const sendEmail = trpc.email.send.useMutation({
    onSuccess: (data, vars) => {
      utils.followUps.leadStatus.invalidate();
      setShowEmailModal(false);
      setEmailForm({ subject: "", body: "" });
      setEmailAttachments([]);
      // A reply to the client: the server says what it moved on (status,
      // follow-up, ticked tasks). Anything else (a staff briefing): just sent.
      if (data?.lead) {
        const first = ((allLeads ?? []).find((l: any) => l?.id === data.lead!.id)?.firstName ?? vars.toName?.split(' ')[0] ?? '').trim();
        afterReply(data.lead.id, data, first ? `Sent to ${first}.` : 'Email sent.');
        return;
      }
      toast.success('Email sent.');
      if (selectedLead) utils.leads.getActivity.invalidate({ leadId: selectedLead.id });
      utils.inbox.invalidate();
      refetchLeads();
    },
    onError: (err) => toast.error(err.message || "Failed to send email"),
  });

  const createMenuPackage = trpc.menu.createPackage.useMutation({
    onSuccess: () => { refetchMenuPackages(); setShowMenuForm(false); setMenuForm({ name: "", type: "food", description: "", pricePerHead: "", customPriceLabel: "", chefNotes: "", pdfUrl: "", pdfName: "" }); toast.success("Menu package added!"); },
    onError: () => toast.error("Failed to add menu package"),
  });
  const updateMenuPackage = trpc.menu.updatePackage.useMutation({
    onSuccess: () => { refetchMenuPackages(); setEditingPackageId(null); setShowMenuForm(false); setMenuForm({ name: "", type: "food", description: "", pricePerHead: "", customPriceLabel: "", chefNotes: "", pdfUrl: "", pdfName: "" }); toast.success("Package updated!"); },
    onError: () => toast.error("Failed to update package"),
  });
  const deleteMenuPackage = trpc.menu.deletePackage.useMutation({
    onSuccess: () => { refetchMenuPackages(); toast.success("Package deleted"); },
    onError: () => toast.error("Failed to delete package"),
  });

  // Checklist templates
  const { data: checklistTemplates, refetch: refetchChecklistTemplates } = trpc.checklists.listTemplates.useQuery(undefined, { enabled: isAuthenticated });
  const createChecklistTemplate = trpc.checklists.createTemplate.useMutation({
    onSuccess: () => { refetchChecklistTemplates(); setShowChecklistForm(false); setChecklistForm({ name: "", description: "", items: "" }); toast.success("Checklist template saved!"); },
    onError: () => toast.error("Failed to save checklist template"),
  });
  const deleteChecklistTemplate = trpc.checklists.deleteTemplate.useMutation({
    onSuccess: () => { refetchChecklistTemplates(); toast.success("Template deleted"); },
    onError: () => toast.error("Failed to delete template"),
  });
  const [showChecklistForm, setShowChecklistForm] = useState(false);
  const [checklistForm, setChecklistForm] = useState({ name: "", description: "", items: "" });
  // Editing a template in place; after Save / Cancel focus goes back to its Edit button.
  const [editingTemplateId, setEditingTemplateId] = useState<number | null>(null);
  const templateEditButtons = useRef(new Map<number, HTMLButtonElement>());
  const [refocusTemplate, setRefocusTemplate] = useState<number | null>(null);
  useEffect(() => {
    if (refocusTemplate == null || editingTemplateId != null) return;
    templateEditButtons.current.get(refocusTemplate)?.focus();
    setRefocusTemplate(null);
  }, [refocusTemplate, editingTemplateId, checklistTemplates]);
  const closeTemplateEdit = (id: number) => { setEditingTemplateId(null); setRefocusTemplate(id); };
  const updateChecklistTemplate = trpc.checklists.updateTemplate.useMutation({
    onSuccess: async (_r, vars) => { await refetchChecklistTemplates(); closeTemplateEdit(vars.id); toast.success("Template saved"); },
    onError: () => toast.error("Couldn't save the template — please try again."),
  });

  // Menu Sections & Sales Categories (for Settings > Menu)
  const { data: menuSectionsList, refetch: refetchMenuSections } = trpc.menuSections.list.useQuery(undefined, { enabled: !!user?.id && settingsSubTab === 'menu' && menuSettingsSection === 'packages' });
  const { data: salesCategoriesList, refetch: refetchSalesCategories } = trpc.salesCategories.list.useQuery(undefined, { enabled: !!user?.id && settingsSubTab === 'menu' && menuSettingsSection === 'packages' });
  const [menuSettingsTab, setMenuSettingsTab] = useState<'sections'|'categories'|'items'>('sections');
  const [showSectionForm, setShowSectionForm] = useState(false);
  const [sectionForm, setSectionForm] = useState({ name: '', salesCategory: '', hasSalesTax: true, hasAdminFee: true, hasGratuity: true, applyToMin: true });
  const [showCategoryForm, setShowCategoryForm] = useState(false);
  const [categoryForm, setCategoryForm] = useState({ name: '' });
  const createMenuSection = trpc.menuSections.create.useMutation({ onSuccess: () => { refetchMenuSections(); setShowSectionForm(false); setSectionForm({ name: '', salesCategory: '', hasSalesTax: true, hasAdminFee: true, hasGratuity: true, applyToMin: true }); toast.success('Section added!'); } });
  const deleteMenuSection = trpc.menuSections.delete.useMutation({ onSuccess: () => { refetchMenuSections(); toast.success('Section deleted'); } });
  const createSalesCategory = trpc.salesCategories.create.useMutation({ onSuccess: () => { refetchSalesCategories(); setShowCategoryForm(false); setCategoryForm({ name: '' }); toast.success('Category added!'); } });
  const deleteSalesCategory = trpc.salesCategories.delete.useMutation({ onSuccess: () => { refetchSalesCategories(); toast.success('Category deleted'); } });

  // Menu Catalogue state
  const { data: catalogCategories, refetch: refetchCatalogCategories } = trpc.menuCatalog.listCategories.useQuery({ type: 'all' }, { enabled: !!user?.id && settingsSubTab === 'menu' && menuSettingsSection === 'catalogue' });
  const [catalogActiveType, setCatalogActiveType] = useState<'food'|'drink'>('food');
  const [catalogActiveCategoryId, setCatalogActiveCategoryId] = useState<number|null>(null);
  const { data: catalogItems, refetch: refetchCatalogItems } = trpc.menuCatalog.listItems.useQuery(
    { categoryId: catalogActiveCategoryId ?? undefined },
    { enabled: !!user?.id && settingsSubTab === 'menu' && menuSettingsSection === 'catalogue' && catalogActiveCategoryId !== null }
  );
  const [showCatalogCategoryForm, setShowCatalogCategoryForm] = useState(false);
  const [catalogCategoryForm, setCatalogCategoryForm] = useState({ name: '', type: 'food' as 'food'|'drink', description: '' });
  const [showCatalogItemForm, setShowCatalogItemForm] = useState(false);
  const [editingCatalogItemId, setEditingCatalogItemId] = useState<number|null>(null);
  const [catalogItemForm, setCatalogItemForm] = useState({ name: '', description: '', pricingType: 'per_person' as 'per_person'|'per_item', price: '', unit: 'person', allergens: '' });
  const [catalogCsvText, setCatalogCsvText] = useState('');
  const [showCatalogCsvImport, setShowCatalogCsvImport] = useState(false);
  const [catalogGuestCount, setCatalogGuestCount] = useState('');
  const duplicateCatalogItem = trpc.menuCatalog.createItem.useMutation({
    onSuccess: () => { refetchCatalogItems(); toast.success('Item duplicated!'); }
  });

  // Automated task rules
  const [showAddTaskRule, setShowAddTaskRule] = useState(false);
  const [taskRuleForm, setTaskRuleForm] = useState({ name: '', trigger: 'days_before_event', daysOffset: '3', priority: 'medium', status: '', doneWhenReplied: false });
  // Set while the Add Rule pop-up is editing an existing rule (its run key and place).
  const [editingTaskRule, setEditingTaskRule] = useState<{ key: string | null; index: number } | null>(null);

  // Team members
  const [showTeamForm, setShowTeamForm] = useState(false);
  const [teamForm, setTeamForm] = useState({ name: '', email: '', role: 'staff' });
  const { data: teamList, refetch: refetchTeam } = trpc.team.list.useQuery(undefined, { enabled: !!user?.id && !isStaff });
  const teamById = useMemo(() => new Map<number, { name: string }>((teamList ?? []).map((m: any) => [m.id, m])), [teamList]);
  const createTeamMember = trpc.team.create.useMutation({ onSuccess: () => { refetchTeam(); setTeamForm({ name: '', email: '', role: 'staff' }); setShowTeamForm(false); toast.success('Team member added!'); } });
  const deleteTeamMember = trpc.team.delete.useMutation({ onSuccess: () => { refetchTeam(); toast.success('Team member removed'); } });

  const createCatalogCategory = trpc.menuCatalog.createCategory.useMutation({
    onSuccess: () => { refetchCatalogCategories(); setShowCatalogCategoryForm(false); setCatalogCategoryForm({ name: '', type: 'food', description: '' }); toast.success('Category created!'); }
  });
  const deleteCatalogCategory = trpc.menuCatalog.deleteCategory.useMutation({
    onSuccess: () => { refetchCatalogCategories(); setCatalogActiveCategoryId(null); toast.success('Category deleted'); }
  });
  const createCatalogItem = trpc.menuCatalog.createItem.useMutation({
    onSuccess: () => { refetchCatalogItems(); utils.quickstart.setupStatus.invalidate(); setShowCatalogItemForm(false); setEditingCatalogItemId(null); setCatalogItemForm({ name: '', description: '', pricingType: 'per_person', price: '', unit: 'person', allergens: '' }); toast.success('Item added!'); }
  });
  // On/off the menu without deleting: past events keep showing what was sold.
  const toggleCatalogItemAvailable = trpc.menuCatalog.updateItem.useMutation({
    onSuccess: () => refetchCatalogItems(),
    onError: () => toast.error("Couldn't update that item"),
  });
  const togglePackageActive = trpc.menu.updatePackage.useMutation({
    onSuccess: () => refetchMenuPackages(),
    onError: () => toast.error("Couldn't update that package"),
  });
  const updateCatalogItem = trpc.menuCatalog.updateItem.useMutation({
    onSuccess: () => { refetchCatalogItems(); setShowCatalogItemForm(false); setEditingCatalogItemId(null); setCatalogItemForm({ name: '', description: '', pricingType: 'per_person', price: '', unit: 'person', allergens: '' }); toast.success('Item updated!'); }
  });
  const deleteCatalogItem = trpc.menuCatalog.deleteItem.useMutation({
    onSuccess: () => { refetchCatalogItems(); toast.success('Item deleted'); }
  });
  const bulkCreateCatalogItems = trpc.menuCatalog.bulkCreateItems.useMutation({
    onSuccess: (data) => { refetchCatalogItems(); utils.quickstart.setupStatus.invalidate(); setShowCatalogCsvImport(false); setCatalogCsvText(''); toast.success(`Imported ${data.count} items!`); }
  });
  // Bulk select / edit / delete state for the catalogue items list. The set
  // is reset whenever the active category changes so selections never leak
  // across categories.
  const [catalogSelectedIds, setCatalogSelectedIds] = useState<Set<number>>(new Set());
  React.useEffect(() => { setCatalogSelectedIds(new Set()); }, [catalogActiveCategoryId]);
  const toggleCatalogSelected = (id: number) => setCatalogSelectedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const bulkDeleteCatalogItems = trpc.menuCatalog.bulkDeleteItems.useMutation({
    onSuccess: (d) => { refetchCatalogItems(); setCatalogSelectedIds(new Set()); toast.success(`Deleted ${d.count} item${d.count !== 1 ? 's' : ''}`); },
    onError: () => toast.error('Bulk delete failed'),
  });
  const bulkUpdateCatalogItems = trpc.menuCatalog.bulkUpdateItems.useMutation({
    onSuccess: (d) => { refetchCatalogItems(); setCatalogSelectedIds(new Set()); toast.success(`Updated ${d.count} item${d.count !== 1 ? 's' : ''}`); },
    onError: () => toast.error('Bulk update failed'),
  });

  // ── Floor Plans state ──────────────────────────────────────────────────
  const [editingFloorPlan, setEditingFloorPlan] = useState<any>(null); // null = list view, object = editor
  const { data: floorPlansList, refetch: refetchFloorPlans } = trpc.floorPlans.list.useQuery(
    {},
    { enabled: !!user?.id && settingsSubTab === 'floor-plans' }
  );
  const saveFloorPlan = trpc.floorPlans.save.useMutation({
    onSuccess: (result) => {
      refetchFloorPlans();
      // Update the editing plan with the returned id (for new plans)
      if (result?.id) {
        setEditingFloorPlan((prev: any) => ({ ...prev, id: result.id }));
      }
      toast.success('Floor plan saved!');
    },
    onError: (e: any) => toast.error(e?.message ? `Save failed: ${e.message}` : 'Failed to save floor plan'),
  });
  const deleteFloorPlan = trpc.floorPlans.delete.useMutation({
    onSuccess: () => { refetchFloorPlans(); toast.success('Floor plan deleted'); },
    onError: () => toast.error('Failed to delete floor plan'),
  });

  // Furniture inventory
  const { data: furnitureInventory, refetch: refetchFurnitureInventory } = trpc.furnitureInventory.list.useQuery(
    undefined, { enabled: !!user?.id && settingsSubTab === 'floor-plans' }
  );
  const [showInvForm, setShowInvForm] = useState(false);
  const [editingInvId, setEditingInvId] = useState<number | null>(null);
  const [invForm, setInvForm] = useState({ name: '', type: 'rect_table', color: '#d4a574', width: 120, height: 60, seats: '', quantity: '', notes: '', imageUrl: '' });
  const createFurniture = trpc.furnitureInventory.create.useMutation({
    onSuccess: () => { refetchFurnitureInventory(); setShowInvForm(false); setEditingInvId(null); setInvForm({ name: '', type: 'rect_table', color: '#d4a574', width: 120, height: 60, seats: '', quantity: '', notes: '', imageUrl: '' }); toast.success('Item added'); },
    onError: () => toast.error('Failed to add item'),
  });
  const updateFurniture = trpc.furnitureInventory.update.useMutation({
    onSuccess: () => { refetchFurnitureInventory(); setEditingInvId(null); setShowInvForm(false); setInvForm({ name: '', type: 'rect_table', color: '#d4a574', width: 120, height: 60, seats: '', quantity: '', notes: '', imageUrl: '' }); toast.success('Item updated'); },
    onError: () => toast.error('Failed to update item'),
  });
  const deleteFurniture = trpc.furnitureInventory.delete.useMutation({
    onSuccess: () => { refetchFurnitureInventory(); toast.success('Item removed'); },
    onError: () => toast.error('Failed to remove item'),
  });
  const handleSaveFurniture = () => {
    if (!invForm.name.trim()) { toast.error('Name is required'); return; }
    const payload = { name: invForm.name.trim(), type: invForm.type, color: invForm.color, width: invForm.width, height: invForm.height, seats: invForm.seats ? parseInt(invForm.seats) : undefined, quantity: invForm.quantity ? parseInt(invForm.quantity) : undefined, notes: invForm.notes || undefined, imageUrl: invForm.imageUrl || null };
    if (editingInvId) { updateFurniture.mutate({ id: editingInvId, ...payload }); } else { createFurniture.mutate(payload); }
  };

  const [settingsForm, setSettingsForm] = useState<any>(null);
  // Typos caught at the field before saving (an empty venue name, a malformed
  // website, notification email or mail server used to save with "Settings saved!").
  const VENUE_DETAIL_FIELDS = ["vs-venue-name", "vs-website", "vs-notification-email"] as const;
  const SMTP_FIELDS = ["smtpHost", "smtpPort", "smtpFromEmail"] as const;
  const [venueErrors, setVenueErrors] = useState<Record<string, string>>({});
  const [smtpErrors, setSmtpErrors] = useState<Record<string, string>>({});
  const smtpFormRef = useRef<HTMLFormElement | null>(null);
  useFieldErrorAria(venueErrors, VENUE_DETAIL_FIELDS);
  useFieldErrorAria(smtpErrors, SMTP_FIELDS, smtpFormRef);
  // Once a field has been flagged, its message goes as soon as it is fixed.
  useEffect(() => {
    if (!settingsForm || !Object.keys(venueErrors).length) return;
    const now = venueDetailsErrors(settingsForm);
    setVenueErrors(prev => Object.fromEntries(Object.keys(prev).filter(k => now[k]).map(k => [k, now[k]])));
  }, [settingsForm?.name, settingsForm?.website, settingsForm?.notificationEmail]);
  // Embed customiser (Settings → enquiry form): per-embed font/colour overrides
  const [embedAccent, setEmbedAccent] = useState("");   // hex w/o # — "" = use saved branding
  const [embedFont, setEmbedFont] = useState("");        // Google Font family — "" = use saved
  const [embedHeight, setEmbedHeight] = useState("640");
  // Max width of the embedded form: "" = the default 520px cap; a number = px;
  // "none"/"full" = full-bleed (fills the container the venue mounts it in).
  const [embedMaxWidth, setEmbedMaxWidth] = useState("");
  // Embed SDK v1 controls — the one-line <script> snippet is the default;
  // the legacy hand-pasted <iframe> stays available for existing customers.
  const [embedSnippetTab, setEmbedSnippetTab] = useState<"script" | "iframe">("script");
  const [embedLayout, setEmbedLayout] = useState<"" | "compact">("");
  // Script-tag only — the legacy <iframe> fallback has no loader JS to build
  // a bubble launcher, so it can only ever sit inline where it's pasted.
  const [embedPlacement, setEmbedPlacement] = useState<"" | "floating">("");
  const [embedPrefillEventType, setEmbedPrefillEventType] = useState("");
  const [embedGadsLabel, setEmbedGadsLabel] = useState("");   // "AW-XXXXXXX/yyyy"
  const [formFields, setFormFields] = useState<FormFieldDef[] | null>(null);
  const [galleryDragIdx, setGalleryDragIdx] = useState<number | null>(null);
  const [galleryDragOverIdx, setGalleryDragOverIdx] = useState<number | null>(null);
  const [newCustomFieldLabel, setNewCustomFieldLabel] = useState('');
  const [newCustomFieldType, setNewCustomFieldType] = useState<FormFieldDef['type']>('text');

  useEffect(() => {
    if (settingsSubTab === 'lead-form' && settingsForm && formFields === null) {
      // Merge with the defaults so fields added after this venue first saved
      // its form (Company, Preferred Time) show up here to be configured.
      let parsed: unknown = null;
      if (settingsForm.customFormFields) {
        try { parsed = JSON.parse(settingsForm.customFormFields); } catch {}
      }
      setFormFields(mergeFormFields(parsed));
    }
  }, [settingsSubTab, settingsForm, formFields]);

  // Seed the settings form once the venue row has been fetched. A brand-new
  // account has NO venue_settings row yet (the query resolves to null), and
  // waiting for a truthy row meant the whole Venue / Contact Form / Brand
  // Pack settings area rendered blank forever — with no way to create the row
  // it was waiting for. Seed from defaults in that case.
  useMemo(() => {
    if (!settingsForm && venueSettingsFetched) {
      const vs = (venueSettings ?? {}) as any;
      setSettingsForm({
        name: vs?.name ?? "",
        tagline: vs?.tagline ?? "",
        description: vs?.description ?? "",
        address: vs?.address ?? "",
        city: vs?.city ?? "",
        phone: vs?.phone ?? "",
        email: vs?.email ?? "",
        website: vs?.website ?? "",
        leadFormTitle: vs?.leadFormTitle ?? "Book Your Event",
        leadFormSubtitle: vs?.leadFormSubtitle ?? "",
        depositPercent: vs?.depositPercent ?? "25",
        slug: vs?.slug ?? "",
        // New venue details fields
        internalName: vs?.internalName ?? "",
        notificationEmail: vs?.notificationEmail ?? "",
        addressLine1: vs?.addressLine1 ?? "",
        addressLine2: vs?.addressLine2 ?? "",
        suburb: vs?.suburb ?? "",
        state: vs?.state ?? "",
        postcode: vs?.postcode ?? "",
        country: vs?.country ?? "New Zealand",
        timezone: vs?.timezone ?? "Pacific/Auckland",
        eventTimeStart: vs?.eventTimeStart ?? "08:00",
        eventTimeEnd: vs?.eventTimeEnd ?? "22:00",
        minGroupSize: vs?.minGroupSize ?? 0,
        autoCancelTentative: vs?.autoCancelTentative ?? 1,
        defaultHoldDays: vs?.defaultHoldDays ?? 7,
        holdClientReminderEnabled: vs?.holdClientReminderEnabled ?? 0,
        // Venue profile fields
        bannerImageUrl: vs?.bannerImageUrl ?? "",
        venueType: vs?.venueType ?? "",
        priceCategory: vs?.priceCategory ?? "$$$",
        aboutVenue: vs?.aboutVenue ?? "",
        minEventDuration: vs?.minEventDuration ?? "1 hour",
        maxEventDuration: vs?.maxEventDuration ?? "6 hours",
        minLeadTime: vs?.minLeadTime ?? "1 week",
        maxLeadTime: vs?.maxLeadTime ?? "6 months",
        bufferTime: vs?.bufferTime ?? "30 minutes",
        primaryColor: vs?.primaryColor ?? "#2D4A3E",
        themeKey: vs?.themeKey ?? "sage",
        brandAccentColor: vs?.brandAccentColor ?? "",
        brandFontKey: vs?.brandFontKey ?? "editorial",
        proposalTemplateHtml: (vs as any)?.proposalTemplateHtml ?? "",
        proposalTemplateEnabled: (vs as any)?.proposalTemplateEnabled ?? 0,
        logoUrl: vs?.logoUrl ?? "",
        coverImageUrl: vs?.coverImageUrl ?? "",
        formFont: vs?.formFont ?? "inter",
        formGalleryImages: vs?.formGalleryImages ?? "[]",
        logoScale: vs?.logoScale ?? 100,
        galleryPhotoHeight: vs?.galleryPhotoHeight ?? 128,
        formPageBg: (vs as any)?.formPageBg ?? "#f8f5f0",
        formPageBgImage: (vs as any)?.formPageBgImage ?? "",
        formCardBg: (vs as any)?.formCardBg ?? "#ffffff",
        formButtonColor: (vs as any)?.formButtonColor ?? "",
        formSuccessMessage: (vs as any)?.formSuccessMessage ?? "",
        enquiryAutoReplyEnabled: ((vs as any)?.enquiryAutoReplyEnabled ?? 1) !== 0,
        enquiryAutoReplyMessage: (vs as any)?.enquiryAutoReplyMessage ?? "",
        showAvailabilityOnForm: ((vs as any)?.showAvailabilityOnForm ?? 1) !== 0,
        walkthroughEnabled: ((vs as any)?.walkthroughEnabled ?? 1) !== 0,
        walkthroughDays: String((vs as any)?.walkthroughDays ?? "2,3,4,5,6").split(",").filter(Boolean).map(Number),
        walkthroughStart: (vs as any)?.walkthroughStart ?? "10:00",
        walkthroughEnd: (vs as any)?.walkthroughEnd ?? "16:00",
        walkthroughSlotMinutes: (vs as any)?.walkthroughSlotMinutes ?? 30,
        walkthroughDaysAhead: (vs as any)?.walkthroughDaysAhead ?? 14,
        operatingHours: vs?.operatingHours ?? JSON.stringify([
          { day: "Sunday", enabled: true, start: "08:00", end: "22:00" },
          { day: "Monday", enabled: true, start: "08:00", end: "22:00" },
          { day: "Tuesday", enabled: true, start: "08:00", end: "22:00" },
          { day: "Wednesday", enabled: true, start: "08:00", end: "22:00" },
          { day: "Thursday", enabled: true, start: "08:00", end: "22:00" },
          { day: "Friday", enabled: true, start: "08:00", end: "22:00" },
          { day: "Saturday", enabled: true, start: "08:00", end: "22:00" },
        ]),
        emailSignature: vs?.emailSignature ?? "",
        emailSignatureLogo: (vs as any)?.emailSignatureLogo ?? "",
        emailSignatures: Array.isArray((vs as any)?.emailSignatures) ? (vs as any).emailSignatures : [],
        paymentInstructions: (vs as any)?.paymentInstructions ?? "",
        staffPortalShowMoney: (vs as any)?.staffPortalShowMoney ?? 0,
        staffBriefingSubject: (vs as any)?.staffBriefingSubject ?? "",
        staffBriefingBody: (vs as any)?.staffBriefingBody ?? "",
        customCourses: (() => {
          if (vs?.customCourses) {
            try {
              const arr = JSON.parse(vs.customCourses);
              if (Array.isArray(arr)) return arr.join('\n');
            } catch {}
            return vs.customCourses;
          }
          return '';
        })(),
      });
    }
   }, [venueSettings, venueSettingsFetched]);

  // Apply colour theme from venue settings
  useEffect(() => {
    const themeKey = (venueSettings as any)?.themeKey ?? 'sage';
    document.documentElement.setAttribute('data-theme', themeKey);
  }, [venueSettings]);

  // Load kanban stage prefs from localStorage once user is known
  useEffect(() => {
    if (!user?.id) return;
    try {
      const raw = localStorage.getItem(`kanban_stage_prefs_${user.id}`);
      if (raw) setKanbanStagePrefs(JSON.parse(raw));
    } catch { /* ignore */ }
  }, [user?.id]);

  // Filter out any null/undefined entries defensively — a single bad row from
  // the API would otherwise crash every downstream `.map(l => l.id)` and
  // break the whole dashboard render.
  const allEnquiries = React.useMemo(
    () => (allLeads ?? []).filter((l: any) => l && typeof l === 'object' && l.id != null),
    [allLeads],
  );

  // ── The Enquiries list's rows and counts, worked out once ─────────────────
  // The sidebar badge, the Overview tiles and cards, Today, and the list's own
  // tabs all count from these, so they always agree (shared/enquiryFilters.ts).
  const listNowMs = useNow(60_000);
  const venueTz = (venueSettings as any)?.timezone || DEFAULT_VENUE_TZ;
  const listCtx = React.useMemo<ListCtx>(() => ({
    nowMs: listNowMs,
    tz: venueTz,
    statusOrder: pipelineStages.map(st => st.key),
    spaceNames: new Map((spaces ?? []).filter((sp: any) => sp?.id != null).map((sp: any) => [Number(sp.id), String(sp.name ?? '')])),
  }), [listNowMs, venueTz, pipelineStages, spaces]);
  const enquiryRows = React.useMemo(
    () => enrichRows(allEnquiries as LeadLike[], { ...listCtx, replyStatus: replyStatus as any, clashMap: clashMap as any, isPartial: isPartialLead }),
    [allEnquiries, listCtx, replyStatus, clashMap],
  );
  // New enquiries for the top of the Overview: not answered yet, newest first.
  const newEnquiryRows = React.useMemo(() => enquiryRows
    .filter(r => r.lead.status === 'new')
    .sort((a, b) => new Date(b.lead.createdAt ?? 0).getTime() - new Date(a.lead.createdAt ?? 0).getTime())
    .map(r => {
      const l: any = r.lead;
      const space = l.spaceId != null ? listCtx.spaceNames?.get(Number(l.spaceId)) : '';
      return {
        id: Number(l.id),
        name: [l.firstName, l.lastName].filter(Boolean).join(' ') || l.email || 'Enquiry',
        what: [l.eventType || 'Event', space].filter(Boolean).join(' · '),
        eventDate: l.eventDate ?? null,
        guests: l.guestCount ?? null,
        createdAt: l.createdAt ?? null,
      };
    }), [enquiryRows, listCtx]);
  const baseCounts = React.useMemo(() => viewCounts(enquiryRows, EMPTY_FILTERS, "", listCtx), [enquiryRows, listCtx]);
  const baseCountsRef = useRef(baseCounts);
  baseCountsRef.current = baseCounts;
  const listAllowedRef = useRef({ statuses: [] as string[], spaceIds: [] as number[] });
  listAllowedRef.current = { statuses: pipelineStages.map(st => st.key), spaceIds: (spaces ?? []).map((sp: any) => Number(sp.id)) };
  const enquiryList = useEnquiryListState({
    tab,
    setTab: setTab as (t: "enquiries") => void,
    ready: !!allLeads && venueSettingsFetched && spacesFetched,
    getCounts: () => baseCountsRef.current,
    getAllowed: () => listAllowedRef.current,
  });
  const listState = enquiryList.state;
  // A just-moved row ("Moved to … · Undo") stays only until the list changes:
  // another view, filter, search or sort (shownListKey), the Board or WIN BACK.
  const keptListKey = shownListKey(listState);
  useEffect(() => {
    setMovedRows(prev => Object.keys(prev).length ? {} : prev);
  }, [tab, listState.view, keptListKey, leadViewMode, showWinBack]);
  // The badge number: everyone waiting on a reply (Needs reply), not just
  // status New. Definitions: shared/needsToday.ts.
  const replyCount = allLeads ? baseCounts.reply : null;
  // The badge itself: the count, capped, or a dash until the enquiries load
  // (never a number from somewhere else that then jumps).
  const replyBadge = (cap: number) => replyCount === null
    ? <span aria-hidden="true">–</span>
    : <>{replyCount > cap ? `${cap}+` : replyCount}<span className="sr-only"> waiting on a reply</span></>;
  // The Tasks badge: overdue tasks, the Overdue Tasks tile's number and the
  // Tasks tab's Overdue filter (dashboard.stats). Shown only when there are
  // some; staff logins can't read the stats, so they get none.
  const navOverdueTasks = stats?.overdueTasks ?? 0;
  const tasksBadge = (cap: number) =>
    <>{navOverdueTasks > cap ? `${cap}+` : navOverdueTasks}<span className="sr-only"> overdue task{navOverdueTasks === 1 ? "" : "s"}</span></>;
  // How many the list shows with the current view, filters and search.
  const listShownCount = React.useMemo(
    () => viewCounts(enquiryRows, listState.filters, listState.q, listCtx)[effectiveView(listState)],
    [enquiryRows, listState, listCtx],
  );
  // "Needs you today" (Overview and the Calendar panel): the list's own Needs
  // reply and Follow-up due rows, in the list's order (red rows first), with
  // each row's lane and words, so they are the people the tabs list. A
  // brand-new enquiry only once it is time to chase it (the server's reply
  // hours, as before): inside them it isn't waiting on anything yet.
  // Worked out only while a "Needs you today" is on screen (the Overview, or
  // the Calendar with its panel open): the query is several database reads,
  // refetched on every focus, and the card shares it (one fetch).
  const needsTodayShown = !!user && !isStaff && (tab === 'overview' || (tab === 'calendar' && showCalendarNeeds));
  const { data: needsAttention, isError: needsAttentionError, refetch: refetchNeedsAttention } = trpc.dashboard.needsAttention.useQuery(undefined, { enabled: needsTodayShown, staleTime: 15_000, refetchOnWindowFocus: true });
  // On the Overview an enquiry's follow-up shows once: as its "Follow up
  // with …" task in the Tasks card, not again here. The Calendar's panel
  // lists the tasks itself, so it keeps both.
  const followUpsAsTasks = tab === 'overview';
  const needsEnquiries = React.useMemo(
    () => (needsTodayShown && allLeads && needsAttention ? needsTodayEnquiries(enquiryRows, listCtx, {
      overdueIds: new Set(needsAttention.enquiries.replyOverdueIds),
      pendingIds: new Set(needsAttention.enquiries.replyPendingIds),
    }, followUpsAsTasks ? new Set(needsAttention.tasks.followUpTaskLeadIds) : undefined) : undefined),
    [needsTodayShown, allLeads, needsAttention, enquiryRows, listCtx, followUpsAsTasks],
  );
  // Either query failed: the card says so where the enquiry rows would be.
  const needsEnquiriesError = !needsEnquiries && (!!leadsError || needsAttentionError);
  const retryNeedsEnquiries = () => { void refetchLeads(); void refetchNeedsAttention(); };
  // Each enquiry's lane on the list, for the calendar: an enquiry the list
  // marks red (late or wrong) is red on the calendar too, in the same words.
  const leadLaneById = React.useMemo(
    () => new Map(enquiryRows.map(r => [Number(r.lead.id), rowLane(r, listCtx)] as const)),
    [enquiryRows, listCtx],
  );
  // The Board: every enquiry the search and filters (not Status) let through.
  const boardRowById = React.useMemo(() => {
    const m = new Map<number, ListRow>();
    if (leadViewMode !== "kanban") return m;
    for (const r of boardRows(enquiryRows, listState, listCtx)) m.set(r.lead.id, r);
    return m;
  }, [leadViewMode, enquiryRows, listState, listCtx]);
  const boardNarrowed = !!listState.q.trim() || activeCount({ ...listState.filters, status: [] }) > 0;
  // Matches in columns the Board isn't showing (Lost and Cancelled, unless shown).
  const boardHidden = React.useMemo(() => {
    const shownKeys = new Set(kanbanStages.map(st => st.key));
    const byStage = new Map<string, number>();
    for (const r of boardRowById.values()) {
      const k = String(r.lead.status ?? '');
      if (!shownKeys.has(k)) byStage.set(k, (byStage.get(k) ?? 0) + 1);
    }
    const labels = Array.from(byStage.keys()).map(k => getStatusInfo(k).label);
    return { total: Array.from(byStage.values()).reduce((a, b) => a + b, 0), labels };
  }, [boardRowById, kanbanStages]); // eslint-disable-line react-hooks/exhaustive-deps
  const boardShownCount = boardRowById.size - boardHidden.total;

  // Calendar
  const year = calDate.getFullYear();
  const month = calDate.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDay = new Date(year, month, 1).getDay();
  const safeMonthBookings = (monthBookings ?? []).filter(Boolean).filter((b: any) => b && b.id != null && b.eventDate);
  const safeMonthLeadEvents = (monthLeadEvents ?? []).filter(Boolean).filter((l: any) => l && l.id != null && l.eventDate);
  const bookingDays = new Set(safeMonthBookings.map((b: any) => new Date(b.eventDate).getDate()));
  const leadEventDays = new Set((monthLeadEvents ?? []).filter(Boolean).map((l: any) => new Date(l.eventDate).getDate()));
  // Deduplicate: leads that already have a booking record should not show as separate lead cards
  const bookedLeadIds = new Set((monthBookings ?? []).filter(Boolean).map((b: any) => b.leadId).filter(Boolean));

  const leadFormUrl = venueSettings?.slug
    ? `${window.location.origin}/enquire/${venueSettings.slug}`
    : `${window.location.origin}/enquire`;

  // A bare spinner announces nothing and, on a slow connection, reads as a
  // blank screen. Say what is happening, and say it in the accessibility tree.
  if (loading) return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-3">
        <Spinner className="size-8 text-forest/40" aria-hidden />
        <p className="font-inter text-sm text-gray-600">Loading your dashboard…</p>
      </div>
    </div>
  );

  // An unreachable server is NOT the same as a signed-out session. Telling
  // someone to sign in when the API is down sends them to re-enter a password
  // that will also fail, and leaves them thinking their account is broken.
  if (authError) return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
      <div className="bg-white rounded-2xl shadow-lg border border-gray-200 p-8 text-center max-w-sm w-full" role="alert">
        <div className="flex items-center justify-center mb-4">
          <img src="/logo-full.png" alt="VenueFlow" className="h-9 w-auto" />
        </div>
        <h2 className="font-inter text-xl text-gray-900 font-bold mb-2">Can&rsquo;t reach the server</h2>
        <p className="font-inter text-gray-600 text-sm mb-6">
          You&rsquo;re still signed in — we just can&rsquo;t load your data right now.
          Check your connection and try again.
        </p>
        <button onClick={() => refreshAuth()} className="btn-forest w-full text-sm py-3 text-white">
          Try again
        </button>
      </div>
    </div>
  );

  if (!isAuthenticated) return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center">
      <div className="bg-white rounded-2xl shadow-lg border border-gray-200 p-8 text-center max-w-sm w-full mx-4">
        <div className="mb-8">
          <div className="flex items-center justify-center mb-4">
            <img src="/logo-full.png" alt="VenueFlow" className="h-9 w-auto" />
          </div>
          <p className="text-xs font-semibold text-blue-600 uppercase tracking-wider">Event CRM for NZ Venues</p>
        </div>
        <h2 className="font-inter text-2xl text-gray-900 font-700 mb-2" style={{ fontWeight: 700, letterSpacing: '-0.02em' }}>Sign in to your dashboard</h2>
        <p className="font-inter text-gray-500 text-sm mb-8">Manage event enquiries, build proposals, and track bookings — all in one place.</p>
        <a href={getLoginUrl()} className="btn-forest w-full text-sm py-3 text-white inline-flex items-center justify-center">
          Sign In
        </a>
        <div className="mt-6 border-t border-gray-100 pt-6">
          <p className="font-inter text-xs text-gray-600 mb-3">Looking to enquire about an event?</p>
          <Link href="/enquire" className="btn-terra-outline w-full text-xs py-2.5 inline-flex items-center justify-center">
            Submit an Enquiry
          </Link>
        </div>
      </div>
    </div>
  );


  // The Overview calendar looks ahead on the current month (see below).
  const isCurrentCalMonth = year === new Date().getFullYear() && month === new Date().getMonth();
  const overviewRolling = isCurrentCalMonth && !overviewShowPast;
  const monthCalendarCard = (
                  <div className="lg:col-span-2 dante-card overflow-hidden flex flex-col">
                  <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-border flex-shrink-0 relative">
                    <button aria-label="Previous month" onClick={() => setCalDate(new Date(year, month - 1, 1))} className="p-1.5 hover:bg-linen transition-colors text-sage"><ChevronLeft className="w-4 h-4" /></button>
                    <button aria-label="Next month" onClick={() => setCalDate(new Date(year, month + 1, 1))} className="p-1.5 hover:bg-linen transition-colors text-sage"><ChevronRight className="w-4 h-4" /></button>
                    <div className="flex-1 min-w-[6rem] relative">
                      <Popover open={showJumpDate} onOpenChange={setShowJumpDate}>
                        <PopoverTrigger asChild>
                          <button
                            type="button"
                            title="Click to jump to a different month"
                            className="font-cormorant text-lg font-semibold text-ink hover:text-forest transition-colors flex items-center gap-1.5 max-w-full">
                            <span className="truncate">{MONTHS[month]} {year}</span>
                            <ChevronDown className={`w-4 h-4 flex-shrink-0 transition-transform ${showJumpDate ? 'rotate-180' : ''}`} />
                          </button>
                        </PopoverTrigger>
                        <PopoverContent align="start" sideOffset={8} aria-label="Jump to date" className="w-72 bg-white border border-gold/30 shadow-xl p-3">
                          <div className="flex items-center justify-between mb-3">
                            <button aria-label="Previous year" onClick={() => setCalDate(new Date(year - 1, month, 1))}
                              className="p-1.5 hover:bg-linen border border-gold/20 text-forest"><ChevronLeft className="w-4 h-4" /></button>
                            <span className="font-cormorant text-lg font-semibold text-ink">{year}</span>
                            <button aria-label="Next year" onClick={() => setCalDate(new Date(year + 1, month, 1))}
                              className="p-1.5 hover:bg-linen border border-gold/20 text-forest"><ChevronRight className="w-4 h-4" /></button>
                          </div>
                          <div className="grid grid-cols-3 gap-1 mb-3">
                            {MONTHS.map((m, i) => {
                              const isCurrent = i === month;
                              const isThisMonth = i === new Date().getMonth() && year === new Date().getFullYear();
                              return (
                                <button key={m}
                                  onClick={() => { setCalDate(new Date(year, i, 1)); setShowJumpDate(false); }}
                                  className={`font-bebas tracking-widest text-xs py-2 border transition-colors ${
                                    isCurrent ? 'bg-forest-dark text-cream border-forest-dark'
                                    : isThisMonth ? 'border-gold text-forest hover:bg-linen'
                                    : 'border-gold/20 text-ink/70 hover:bg-linen'
                                  }`}>{m.slice(0, 3).toUpperCase()}</button>
                              );
                            })}
                          </div>
                          <div className="flex gap-2 pt-2 border-t border-gold/15">
                            <button onClick={() => { setCalDate(new Date()); setShowJumpDate(false); }}
                              className="flex-1 font-bebas tracking-widest text-xs py-2 border border-gold/30 text-ink/80 hover:bg-linen">TODAY</button>
                            <input type="date" aria-label="Jump to date" defaultValue={`${year}-${String(month+1).padStart(2,'0')}-${String(calDate.getDate()).padStart(2,'0')}`}
                              onChange={e => { if (e.target.value) { setCalDate(new Date(e.target.value)); setShowJumpDate(false); } }}
                              className="flex-1 font-dm text-xs px-2 py-1.5 border border-gold/30 text-ink/80 focus:outline-none focus:border-gold" />
                          </div>
                        </PopoverContent>
                      </Popover>
                    </div>
                    {isCurrentCalMonth && (
                      <button onClick={() => setOverviewShowPast(v => !v)} aria-pressed={overviewShowPast}
                        title={overviewShowPast ? "Start at this week" : "Show the weeks already gone this month"}
                        className="hidden sm:inline-flex flex-shrink-0 whitespace-nowrap font-sans text-xs font-semibold px-2 sm:px-3 py-1.5 text-sage hover:text-ink transition-colors">
                        {overviewShowPast ? "From this week" : "Earlier weeks"}
                      </button>
                    )}
                    <button onClick={() => setCalDate(new Date())} className="vf-btn vf-btn-secondary">TODAY</button>
                    <button onClick={() => setShowPrintWeek(true)} title="Print every event's run sheet for a week, in one PDF" aria-label="Print week: every run sheet for a week"
                      className="vf-btn vf-btn-secondary"><Printer className="w-3.5 h-3.5" /><span className="hidden sm:inline">PRINT WEEK</span></button>
                    <button onClick={() => setTab('calendar' as any)} className="vf-btn vf-btn-secondary"><span className="hidden sm:inline">FULL </span>VIEW</button>
                  </div>
                  <div className="grid grid-cols-7 border-b border-border flex-shrink-0">
                    {["MON","TUE","WED","THU","FRI","SAT","SUN"].map(d => (
                      <div key={d} className={`text-center font-bebas tracking-widest text-xs py-2 border-r border-border last:border-r-0 ${
                        d === 'SAT' || d === 'SUN' ? 'text-forest bg-linen/40' : 'text-sage'
                      }`}>{d}</div>
                    ))}
                  </div>
                  <div className="overflow-auto" style={{ minHeight: 340 }}>
                    {(() => {
                      const firstDayOfMonth = new Date(year, month, 1).getDay();
                      const mondayOffset = (firstDayOfMonth + 6) % 7;
                      const totalCells = Math.ceil((mondayOffset + daysInMonth) / 7) * 7;
                      const nxtYear = adjNextMonthDate.getFullYear();
                      const nxtMonth = adjNextMonthDate.getMonth();
                      const adjBLIds = new Set((adjMonthBookings ?? []).filter(Boolean).map((b: any) => b.leadId).filter(Boolean));
                      // Only this month and next are loaded, so the window stops at
                      // the end of next month (never a made-up "32 Dec").
                      const daysInNextMonth = new Date(nxtYear, nxtMonth + 1, 0).getDate();
                      const cellAt = (i: number) => {
                        const dayNum = i - mondayOffset + 1;
                        if (dayNum >= 1 && dayNum <= daysInMonth) return { day: dayNum, isOverflow: false };
                        if (dayNum > daysInMonth && dayNum - daysInMonth <= daysInNextMonth) return { day: dayNum - daysInMonth, isOverflow: true };
                        return null;
                      };
                      // On the current month the Overview looks ahead: it starts at
                      // this week and runs five weeks on (into next month), instead
                      // of opening on weeks that are already over.
                      const startCell = overviewRolling ? Math.floor((mondayOffset + new Date().getDate() - 1) / 7) * 7 : 0;
                      const cellCount = overviewRolling ? 35 : totalCells;
                      const cells = Array.from({ length: cellCount }, (_, k) => cellAt(startCell + k));
                      const weeks = [];
                      for (let i = 0; i < cells.length; i += 7) {
                        const wk = cells.slice(i, i + 7);
                        if (wk.some(Boolean)) weeks.push(wk); // drop weeks past the loaded range
                      }
                      const numWeeks = weeks.length;
                      return weeks.map((week, wi) => (
                        <div key={wi} className="grid grid-cols-7 border-b border-border last:border-b-0" style={{ minHeight: `${Math.floor(340 / numWeeks)}px` }}>
                          {week.map((cell, di) => {
                            if (!cell) return <div key={di} className="border-r border-border last:border-r-0 bg-linen/20" />;
                            const { day, isOverflow } = cell;
                            // In the look-ahead view next month's days are real,
                            // usable days, not greyed-out spill-over.
                            const muted = isOverflow && !overviewRolling;
                            const cellYear = isOverflow ? nxtYear : year;
                            const cellMonth = isOverflow ? nxtMonth : month;
                            const isToday = new Date().getDate() === day && new Date().getMonth() === cellMonth && new Date().getFullYear() === cellYear;
                            const isPastDay = new Date(cellYear, cellMonth, day, 23, 59, 59).getTime() < Date.now();
                            const isWeekend = di >= 5;
                            const dayBookings = isOverflow
                              ? (adjMonthBookings ?? []).filter(Boolean).filter((b: any) => new Date(b.eventDate).getDate() === day)
                              : (monthBookings ?? []).filter(Boolean).filter((b: any) => new Date(b.eventDate).getDate() === day);
                            const dayLeads = isOverflow
                              ? (adjMonthLeadEvents ?? []).filter(Boolean).filter((l: any) => new Date(l.eventDate).getDate() === day && !adjBLIds.has(l.id) && l.status !== 'lost')
                              : (monthLeadEvents ?? []).filter(Boolean).filter((l: any) => new Date(l.eventDate).getDate() === day && !bookedLeadIds.has(l.id) && l.status !== 'lost');
                            const dateStr = `${cellYear}-${String(cellMonth+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
                            return (
                              <div key={di}
                                aria-current={isToday ? "date" : undefined}
                                className={`group border-r border-border last:border-r-0 flex flex-col p-1.5 gap-0.5 min-h-[56px] ${
                                  muted || isPastDay ? 'bg-linen/40' : isWeekend ? 'bg-linen/20' : 'bg-white'
                                } ${isToday ? 'ring-2 ring-inset ring-forest' : ''} ${dragOverDate === dateStr ? 'bg-forest/10 ring-2 ring-inset ring-forest/40' : ''} ${!muted ? 'hover:bg-linen/30 transition-colors' : ''}`}
                                onDragOver={!muted ? (e) => { e.preventDefault(); setDragOverDate(dateStr); } : undefined}
                                onDragLeave={!muted ? () => setDragOverDate(prev => prev === dateStr ? null : prev) : undefined}
                                onDrop={!muted ? (e) => {
                                  e.preventDefault(); setDragOverDate(null);
                                  try { const data = JSON.parse(e.dataTransfer.getData('application/json')); handleEventDrop(data, dateStr); } catch {}
                                } : undefined}
                              >
                                <div className="flex items-center justify-between mb-0.5">
                                  <span aria-hidden={muted ? true : undefined} className={`font-serif text-sm leading-none [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em] ${
                                    isToday ? 'vf-today w-7 h-7 bg-primary text-primary-foreground font-semibold rounded-full inline-flex items-center justify-center' : muted || isPastDay ? 'text-muted-foreground font-medium' : isWeekend ? 'text-primary font-semibold' : 'text-foreground/70 font-medium'
                                  }`}>{day}{day === 1 && isOverflow && overviewRolling ? <span className="hidden sm:inline"> {adjNextMonthDate.toLocaleDateString('en-NZ', { month: 'short' })}</span> : null}</span>
                                  {!muted && (
                                    <span className="flex items-center">
                                    {editDayTitle && !dayTitles.get(dateStr) && (
                                      <DayTitleAddButton dateLabel={new Date(cellYear, cellMonth, day).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })} onClick={() => editDayTitle(dateStr)} />
                                    )}
                                    <button
                                      onClick={() => { setQuickCreateDate(dateStr); setQuickCreateForm({ firstName: '', lastName: '', eventType: '', eventTime: '', guestCount: '', notes: '', status: 'new', spaceName: '' }); }}
                                      className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:[@media(hover:none)]:opacity-100 transition-opacity p-1.5 hover:bg-linen rounded focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-forest"
                                      aria-label={`Add event on ${new Date(cellYear, cellMonth, day).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })}`}
                                      title="Add event">
                                      <Plus className="w-3 h-3 text-forest" />
                                    </button>
                                    </span>
                                  )}
                                </div>
                                <DayTitleText title={dayTitles.get(dateStr)} onEdit={editDayTitle ? () => editDayTitle(dateStr) : undefined} className="mb-0.5" />
                                {dayBookings.slice(0, 2).map((b: any) => (
                                  <button key={b.id}
                                    draggable
                                    onDragStart={(e) => { e.dataTransfer.setData('application/json', JSON.stringify({ id: b.id, type: 'booking', eventDate: b.eventDate })); e.dataTransfer.effectAllowed = 'move'; }}
                                    onClick={() => { setSelectedBooking(b); }}
                                    style={spaceCardStyle(b.spaceName)}
                                    className={`w-full text-left rounded font-dm ${b.status === 'finished' ? PAST_CHIP : calCardClasses(b.status)} hover:opacity-80 transition-opacity cursor-move min-h-[18px] px-1 py-0.5 sm:px-1.5 sm:py-0.5 sm:text-[12px] sm:leading-snug`}
                                    title={`${b.firstName} ${b.lastName ?? ''} — ${b.eventType ?? 'Event'}${b.guestCount ? ` — ${b.guestCount} guests` : ''}${b.spaceName ? ` — ${b.spaceName}` : ''}`}>
                                    <div className="sm:hidden truncate font-semibold text-[12px] leading-snug">{b.firstName} {b.lastName}</div>
                                    <div className="hidden sm:block">
                                      <div className="font-semibold truncate">{b.firstName} {b.lastName}</div>
                                      {(b.guestCount || b.spaceName) && (
                                        <div className="opacity-95 truncate text-[12px] font-semibold">{b.guestCount ? `${b.guestCount} pax` : ''}{b.guestCount && b.spaceName ? ' · ' : ''}{b.spaceName ?? ''}</div>
                                      )}
                                      {/* The status wraps only at spaces: on a narrow chip its text shrinks (11px down to 7px) and the side padding drops to 2px, just enough for the longest word to fit (shared/statusBandFit.ts). A word that still can't fit (wider letter spacing set by the user, a very long custom status) breaks rather than being hidden under the next day. */}
                                      <div style={statusBandStyle(b.status, false, b.spaceName)} className={`@container font-bebas !tracking-normal text-[10px] leading-[14px] mt-0.5 ${statusBandStyle(b.status, false, b.spaceName) ? '-mx-1.5 -mb-0.5 py-0.5 rounded-b border-t-2 border-white' : 'opacity-95'}`}><span className={`block px-[var(--bp)] [overflow-wrap:break-word] ${statusBandStyle(b.status, false, b.spaceName) ? '[--bp:4px] @max-[76px]:[--bp:2px]' : '[--bp:0px]'}`} style={{ fontSize: statusBandFontSize(getStatusInfo(b.status).label, '2 * var(--bp)') }}>{getStatusInfo(b.status).label.toUpperCase()}</span></div>
                                    </div>
                                    {statusBandStyle(b.status, false, b.spaceName) && <div aria-hidden="true" style={statusBandStyle(b.status, false, b.spaceName)} className="sm:hidden h-2 -mx-1 -mb-0.5 mt-0.5 rounded-b border-t-2 border-white" />}
                                  </button>
                                ))}
                                {dayLeads.slice(0, 1).map((l: any) => (
                                  <button key={l.id}
                                    draggable
                                    onDragStart={(e) => { e.dataTransfer.setData('application/json', JSON.stringify({ id: l.id, type: 'lead', eventDate: l.eventDate })); e.dataTransfer.effectAllowed = 'move'; }}
                                    onClick={() => { openEventDrawer({ ...l, _isLead: true }); }}
                                    style={spaceCardStyle(l.spaceName)}
                                    className={`w-full text-left rounded font-dm ${calCardClasses(l.status, isOverdueLead(l))} hover:opacity-80 transition-opacity cursor-move min-h-[18px] px-1 py-0.5 sm:px-1.5 sm:py-0.5 sm:text-[12px] sm:leading-snug`}
                                    title={`${l.firstName} ${l.lastName ?? ''} — ${l.eventType ?? 'Enquiry'}${l.guestCount ? ` — ${l.guestCount} guests` : ''}`}>
                                    <div className="sm:hidden truncate font-semibold text-[12px] leading-snug">{l.firstName} {l.lastName}</div>
                                    <div className="hidden sm:block">
                                      <div className="font-semibold truncate">{l.firstName} {l.lastName}</div>
                                      {l.guestCount && (
                                        <div className="opacity-95 truncate text-[12px]">{l.guestCount} pax</div>
                                      )}
                                      <div style={statusBandStyle(l.status, isOverdueLead(l), l.spaceName)} className={`@container font-bebas !tracking-normal text-[10px] leading-[14px] mt-0.5 ${statusBandStyle(l.status, isOverdueLead(l), l.spaceName) ? '-mx-1.5 -mb-0.5 py-0.5 rounded-b border-t-2 border-white' : 'opacity-95'}`}><span className={`block px-[var(--bp)] [overflow-wrap:break-word] ${statusBandStyle(l.status, isOverdueLead(l), l.spaceName) ? '[--bp:4px] @max-[76px]:[--bp:2px]' : '[--bp:0px]'}`} style={{ fontSize: statusBandFontSize(getStatusInfo(l.status).label, '2 * var(--bp)') }}>{getStatusInfo(l.status).label.toUpperCase()}</span></div>
                                    </div>
                                    {statusBandStyle(l.status, isOverdueLead(l), l.spaceName) && <div aria-hidden="true" style={statusBandStyle(l.status, isOverdueLead(l), l.spaceName)} className="sm:hidden h-2 -mx-1 -mb-0.5 mt-0.5 rounded-b border-t-2 border-white" />}
                                  </button>
                                ))}
                                {(dayBookings.length + dayLeads.length) > 3 && (
                                  <span className="font-dm text-[12px] text-sage px-1">+{dayBookings.length + dayLeads.length - 3} more</span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ));
                    })()}
                  </div>
                </div>
    );

  // Side-panel Cancel / Delete. Cancel is non-destructive (booking → Cancelled,
  // enquiry → Lost; the record is kept and the date freed); Delete is for good.
  const cancelSelectedEvent = () => {
    if (!selectedBooking) return;
    const name = `${selectedBooking.firstName ?? ''} ${selectedBooking.lastName ?? ''}`.trim() || 'this event';
    if (selectedBooking._isLead) {
      if (confirm(`Cancel the enquiry from ${name}? It'll be marked Lost and leave the calendar — you can set it back from the status dropdown anytime.`)) {
        updateStatus.mutate({ id: selectedBooking.id, status: 'lost' as any });
        setSelectedBooking((prev: any) => prev ? { ...prev, status: 'lost' } : prev);
        utils.leads.eventsByMonth.invalidate();
      }
    } else {
      if (selectedBooking.status === 'cancelled') { toast('This event is already cancelled.'); return; }
      if (confirm(`Cancel the event for ${name}? It'll be marked Cancelled and the date freed, but kept in your records. You can restore it from the status dropdown.\n\nAny DRAFT Xero invoices for it will be deleted (approved or paid ones are left alone) and won't come back if you restore it.`)) {
        rescheduleBooking.mutate({ id: selectedBooking.id, status: 'cancelled' as any });
        setSelectedBooking((prev: any) => prev ? { ...prev, status: 'cancelled' } : prev);
        utils.bookings.byMonth.invalidate();
        utils.bookings.list.invalidate();
      }
    }
  };
  const deleteSelectedEvent = () => {
    if (!selectedBooking) return;
    const name = `${selectedBooking.firstName ?? ''} ${selectedBooking.lastName ?? ''}`.trim() || 'this event';
    if (selectedBooking._isLead) {
      if (confirm(`Delete enquiry from ${name}? This cannot be undone.`)) deleteLead.mutate({ id: selectedBooking.id });
    } else {
      if (confirm(`Delete event for ${name}? This cannot be undone.`)) deleteBooking.mutate({ id: selectedBooking.id });
    }
  };

  return (
    <div className="h-screen bg-background font-inter flex flex-col md:flex-row overflow-hidden">
      <a href="#vf-main" className="skip-link">Skip to content</a>
      <GlobalFinder open={finderOpen} onOpenChange={setFinderOpen} isStaff={isStaff} stages={pipelineStages}
        onOpenLead={id => { void openLeadFromUrlOrFinder(id); }} onOpenEvent={id => setLocation(`/event/${id}`)} />
      {/* ── TOP NAVIGATION BAR (mobile only — desktop uses the sidebar) ──────── */}
      <nav aria-label="Top bar" className="md:hidden bg-white sticky top-0 z-50 border-b border-border h-14 flex items-center px-3" style={{ boxShadow: '0 1px 0 oklch(0.850 0.025 68)' }}>
        {/* Logo */}
        <button onClick={() => setTab("overview" as any)} className="flex items-center pr-3 border-r border-border mr-2 flex-shrink-0 focus:outline-none">
          <img src="/logo-full.png" alt="VenueFlow" className="h-6 w-auto" />
        </button>
        {/* Primary nav tabs — hidden on mobile (shown in bottom bar instead) */}
        <div className="hidden md:flex items-center">
          {[
            { id: "overview", label: "Home" },
            { id: "enquiries", label: "Enquiries" },
            { id: "tasks", label: "Tasks" },
            { id: "reports", label: "Reports" },
          ].map(item => (
            <button
              key={item.id}
              onClick={() => navTo(item.id)}
              className={`h-14 px-4 font-inter text-sm transition-colors border-b-2 flex-shrink-0 relative ${
                tab === item.id
                  ? "text-primary border-primary font-semibold"
                  : "text-muted-foreground border-transparent hover:text-foreground hover:border-input"
              }`}
            >
              {item.label}
              {item.id === "enquiries" && replyCount !== 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 bg-red-700 text-white text-[11px] font-bold rounded-full flex items-center justify-center px-1 leading-none">
                  {replyBadge(99)}
                </span>
              )}
              {item.id === "tasks" && navOverdueTasks > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 bg-red-700 text-white text-[11px] font-bold rounded-full flex items-center justify-center px-1 leading-none">
                  {tasksBadge(99)}
                </span>
              )}
            </button>
          ))}
          {/* Settings */}
          <button
            onClick={() => setTab("settings" as any)}
            className={`h-14 px-4 font-inter text-sm transition-colors border-b-2 flex-shrink-0 ${
              tab === "settings"
                ? "text-primary border-primary font-semibold"
                : "text-muted-foreground border-transparent hover:text-foreground hover:border-input"
            }`}
          >
            Settings
          </button>
        </div>
        {/* Mobile: current tab label */}
        {/* The name only shows where it fits whole (420px+); on narrower phones the
            bottom tab bar and the page title already say where you are, and a
            cut-off "Enquir…" helped no one. The empty box still pushes the
            buttons to the right edge. */}
        <div className="md:hidden flex-1 min-w-0 text-center">
          <span className="hidden min-[420px]:block truncate font-inter text-sm font-semibold text-sage-dark">
            {tab === "overview" ? "Home" : tab === "enquiries" ? "Enquiries" : tab === "calendar" ? "Calendar" : tab === "payments" ? "Payments" : tab === "tasks" ? "Tasks" : tab === "reports" ? "Reports" : "Settings"}
          </span>
        </div>
        {/* Spacer (desktop only) */}
        <div className="hidden md:flex flex-1" />
        {/* Right: venue name + avatar */}
        <div className="flex items-center gap-1 md:gap-3 flex-shrink-0">
          {/* Alerts bell — one instance per viewport so browser alerts never double. Staff logins can't read alerts. */}
          <button onClick={() => setFinderOpen(true)} aria-label="Find an enquiry or event" title="Find"
            className="md:hidden w-8 h-8 flex items-center justify-center rounded-full hover:bg-gray-100 transition-colors">
            <Search className="w-4 h-4 text-gray-500" aria-hidden="true" />
          </button>
          {!isStaff && (
            <button onClick={() => setInvoiceLauncherOpen(true)} aria-label="Send an invoice" title="Invoice"
              className="md:hidden w-8 h-8 flex items-center justify-center rounded-full hover:bg-gray-100 transition-colors">
              <FileText className="w-4 h-4 text-gray-500" aria-hidden="true" />
            </button>
          )}
          {!isStaff && !isDesktop && <NotificationBell variant="light" onOpenLink={openAlertLink} side="bottom" align="end" />}
          {/* Hidden only on the very narrowest phones, where it would push Sign out off-screen. */}
          <div className="hidden min-[340px]:block"><ThemeSwitcher /></div>
          <span className="font-inter text-stormy text-sm hidden md:block">{venueSettings?.name ?? "Your Venue"}</span>
          {/* Initial badge: decoration only, so it is dropped on phones where the
              six controls left no room and Sign out ended up off-screen. */}
          <div className="hidden md:flex w-8 h-8 rounded-full bg-sage-green items-center justify-center font-inter text-white text-sm font-semibold">
            {(user?.name ?? "U").charAt(0).toUpperCase()}
          </div>
          <button onClick={() => { if (Date.now() - drawerClosedAt.current > 800) void handleSignOut(); }} aria-label="Sign out" title="Sign out"
            className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-gray-100 transition-colors">
            <LogOut className="w-4 h-4 text-gray-500" aria-hidden="true" />
          </button>
        </div>
      </nav>

      {/* The tab bar comes straight after the top bar in the page, so Tab
          reaches it in a few presses instead of after the whole page (CSS
          still pins it to the bottom of the screen). */}
      {/* ── MOBILE BOTTOM TAB BAR (hidden on md+) ─────────────────────── */}
      <nav aria-label="Primary" className="md:hidden fixed bottom-0 left-0 right-0 z-50 bg-white border-t border-border flex items-stretch h-16 box-content safe-area-inset-bottom" style={{ boxShadow: '0 -1px 0 oklch(0.850 0.025 68)' }}>
        {(isStaff ? [
          { id: "calendar", label: "Calendar", icon: <Calendar className="w-5 h-5" /> },
          { id: "tasks", label: "Tasks", icon: <CheckCircle className="w-5 h-5" /> },
        ] : [
          { id: "overview", label: "Home", icon: <LayoutDashboard className="w-5 h-5" /> },
          { id: "enquiries", label: "Enquiries", icon: <MessageSquare className="w-5 h-5" /> },
          // The calendar is what a manager checks on shift — phones had no
          // way to reach it. Daily Checklists moved to More (with Reports).
          { id: "calendar", label: "Calendar", icon: <Calendar className="w-5 h-5" /> },
          // Payments was only reachable via More on a phone.
          { id: "payments", label: "Payments", icon: <DollarSign className="w-5 h-5" /> },
          { id: "tasks", label: "Tasks", icon: <CheckCircle className="w-5 h-5" /> },
          { id: "settings", label: "More", icon: <Settings className="w-5 h-5" /> },
        ]).map(item => {
          // Active = primary blue (~7.5:1 on white); idle = warm muted-foreground
          // #6a6256 (~5:1, clears the 4.5:1 small-text minimum) — one language
          // with the sidebar and top tabs. A short top bar marks the active tab,
          // mirroring the top strip's underline.
          const isActive = tab === item.id;
          const baseClass = `flex-1 flex flex-col items-center justify-center gap-0.5 relative transition-colors ${
            isActive ? "text-primary" : "text-muted-foreground hover:text-foreground"
          }`;
          const indicator = isActive ? (
            <span className="absolute top-0 left-1/2 -translate-x-1/2 h-0.5 w-8 bg-primary rounded-full" aria-hidden="true" />
          ) : null;
          if ((item as any).href) {
            return (
              <a key={item.id} href={(item as any).href} className={baseClass}>
                {indicator}
                {item.icon}
                <span className="text-[12px] font-inter font-medium leading-none">{item.label}</span>
              </a>
            );
          }
          return (
            <button
              key={item.id}
              onClick={() => navTo(item.id)}
              aria-current={tab === item.id ? "page" : undefined}
              className={baseClass}
            >
              {indicator}
              {item.icon}
              <span className="text-[12px] font-inter font-medium leading-none">{item.label}</span>
              {item.id === "enquiries" && replyCount !== 0 && (
                <span className="absolute top-1.5 right-[calc(50%-14px)] min-w-[16px] h-4 bg-red-700 text-white text-[11px] font-bold rounded-full flex items-center justify-center px-1 leading-none">
                  {/* The same number as the Needs reply tab ("24"), not "9+";
                      red-700, as white on red-500 was 3.8:1. */}
                  {replyBadge(99)}
                </span>
              )}
              {item.id === "tasks" && navOverdueTasks > 0 && (
                <span className="absolute top-1.5 right-[calc(50%-14px)] min-w-[16px] h-4 bg-red-700 text-white text-[11px] font-bold rounded-full flex items-center justify-center px-1 leading-none">
                  {tasksBadge(99)}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* ── DESKTOP SIDEBAR (deep-blue editorial) ───────────────────────────── */}
      <aside aria-label="Main sidebar" className="vf-sidebar hidden md:flex w-[236px] flex-shrink-0 flex-col h-full text-[#eef2f8]" style={{ background: '#2f5488' }}>
        {/* Logo */}
        <div className="h-[62px] flex items-center px-[18px] border-b" style={{ borderColor: 'rgba(255,255,255,0.10)' }}>
          <button onClick={() => setTab("overview" as any)} aria-label="VenueFlow — go to dashboard" className="flex items-center focus:outline-none">
            <img src="/venueflow-logo-white.png" alt="VenueFlow" className="h-7 w-auto" />
          </button>
          <button onClick={() => setFinderOpen(true)} aria-label="Find an enquiry or event (Ctrl or Cmd + K)" title="Find (Ctrl/Cmd + K)"
            className="ml-auto w-8 h-8 flex items-center justify-center rounded-md hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white transition-colors">
            <Search className="w-4 h-4" aria-hidden="true" style={{ color: '#d6deea' }} />
          </button>
        </div>
        {/* Nav */}
        <nav aria-label="Main" className="flex-1 p-3 flex flex-col gap-0.5 overflow-y-auto">
          {/* Always-there way to invoice: type a client's name and go straight
              to the send modal, or raise a one-off. Owners only. */}
          {!isStaff && (
            <button onClick={() => setInvoiceLauncherOpen(true)}
              aria-label="Send an invoice"
              className="mb-2 flex items-center justify-center gap-2 px-3 py-2.5 rounded-md font-bebas tracking-widest text-sm text-[#2f5488] bg-white hover:bg-[#f3f6fb] transition-colors">
              <FileText className="w-4 h-4" aria-hidden="true" /> INVOICE
            </button>
          )}
          {(isStaff
            ? [
                // Staff login: upcoming events + runsheets only. The server
                // blocks the rest regardless, this just avoids dead ends.
                { id: "calendar", label: "Calendar", icon: <Calendar className="w-[17px] h-[17px]" /> },
                { id: "tasks",    label: "Tasks",    icon: <CheckSquare className="w-[17px] h-[17px]" /> },
              ]
            : [
            { id: "overview",  label: "Dashboard", icon: <LayoutDashboard className="w-[17px] h-[17px]" /> },
            { id: "enquiries", label: "Enquiries", icon: <Mail className="w-[17px] h-[17px]" /> },
            { id: "calendar",  label: "Calendar",  icon: <Calendar className="w-[17px] h-[17px]" /> },
            { id: "payments",  label: "Payments",  icon: <DollarSign className="w-[17px] h-[17px]" /> },
            { id: "tasks",     label: "Tasks",     icon: <CheckSquare className="w-[17px] h-[17px]" /> },
            { id: "reports",   label: "Reports",   icon: <BarChart2 className="w-[17px] h-[17px]" /> },
            { id: "settings",  label: "Settings",  icon: <Settings className="w-[17px] h-[17px]" /> },
          ]).map(item => {
            const active = tab === item.id;
            return (
              <button key={item.id} onClick={() => navTo(item.id)} aria-current={active ? "page" : undefined}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-md text-sm transition-colors ${active ? "font-bold text-white" : "font-medium text-[#d6deea] hover:text-white hover:bg-white/[0.08]"}`}
                style={active ? { background: "rgba(255,255,255,0.14)" } : undefined}>
                <span className="grid place-items-center" aria-hidden="true" style={{ opacity: active ? 1 : 0.85 }}>{item.icon}</span>
                <span className="flex-1 text-left">{item.label}</span>
                {item.id === "enquiries" && replyCount !== 0 && (
                  <span className="text-[12px] font-bold px-1.5 py-px rounded-[3px] text-white" style={{ background: "rgba(0,0,0,0.22)" }}>{replyBadge(99)}</span>
                )}
                {/* Overdue is late: red (white on red-700 is 6:1). */}
                {item.id === "tasks" && navOverdueTasks > 0 && (
                  <span className="text-[12px] font-bold px-1.5 py-px rounded-[3px] text-white bg-red-700">{tasksBadge(99)}</span>
                )}
              </button>
            );
          })}
        </nav>
        {/* Footer — controls + user */}
        <div className="p-3 border-t flex flex-col gap-1.5" style={{ borderColor: 'rgba(255,255,255,0.10)' }}>
          <div className="flex items-center gap-1 px-1">
            {!isStaff && isDesktop && <NotificationBell variant="sidebar" onOpenLink={openAlertLink} side="right" align="end" />}
            <ThemeSwitcher />
          </div>
          <div className="flex items-center gap-2.5 px-1 py-1">
            <span className="w-[34px] h-[34px] rounded-full grid place-items-center font-serif font-semibold text-[14px] text-white flex-shrink-0" style={{ background: 'rgba(255,255,255,0.14)' }}>
              {(user?.name ?? "U").charAt(0).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold text-white truncate">{user?.name ?? "User"}</div>
              <div className="text-[12px] truncate" style={{ color: '#d6deea' }}>{venueSettings?.name ?? "Your Venue"}</div>
            </div>
            <button onClick={handleSignOut} aria-label="Sign out" title="Sign out"
              className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-white/10 transition-colors flex-shrink-0">
              <LogOut className="w-4 h-4" aria-hidden="true" style={{ color: '#d6deea' }} />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex flex-1 overflow-hidden">
        {/* Desktop nav lives in the sidebar; mobile uses the top + bottom bars */}

        {/* Main Content */}
        <main id="vf-main" tabIndex={-1} className={`flex-1 pb-mobile-nav ${tab === "enquiries" ? "overflow-hidden" : "overflow-auto"}`}>

          {/* ── OVERVIEW ─────────────────────────────────────────────────────── */}
          {tab === "overview" && (() => {
            // The action tiles come first, the vanity numbers sit in a collapsed
            // "Performance" row. Every count below is the one the list it opens
            // shows (definitions: shared/needsToday.ts).
            // Counted from the same rows as the list: each tile opens exactly the
            // view it counts. A dash until the enquiries load, never the
            // server's older rule flashing first.
            const listLoaded = !!allLeads;
            const openEnquiryCount = baseCounts.open;
            const followUpTileCount = listLoaded ? baseCounts.followup : 0;
            const atProposalSent = allEnquiries.filter((l: any) => l.status === 'proposal_sent').length;
            const overdueTaskCount = stats?.overdueTasks ?? 0;
            const depositsDueCount = stats?.depositsDue ?? 0;
            // Never show a confident $0 when the real problem is missing totals.
            const missingTotals = stats?.bookingsMissingTotal ?? 0;
            const revenueRounded = Math.round(stats?.revenueThisMonth ?? 0);
            const revenueValue = revenueRounded === 0 && missingTotals > 0 ? "—" : `$${revenueRounded.toLocaleString()}`;
            const allStats = [
              { id: "needs_followup", label: "Needs Follow-up", value: listLoaded ? followUpTileCount : "–", sub: followUpTileCount > 0 ? "due or gone quiet" : "all caught up", icon: <Bell className={`w-5 h-5 ${followUpTileCount > 0 ? 'text-gold-deep' : 'text-muted-foreground/40'}`} />, alert: followUpTileCount > 0 ? 'warn' as const : undefined },
              { id: "overdue_tasks", label: "Overdue Tasks", value: overdueTaskCount, sub: overdueTaskCount > 0 ? "action required" : "all clear", icon: <AlertCircle className={`w-5 h-5 ${overdueTaskCount > 0 ? 'text-destructive' : 'text-muted-foreground/40'}`} />, alert: overdueTaskCount > 0 ? 'danger' as const : undefined },
              { id: "deposits_due", label: "Deposits Due", value: depositsDueCount, sub: depositsDueCount > 0 ? "confirmed, unpaid" : "all received", icon: <DollarSign className={`w-5 h-5 ${depositsDueCount > 0 ? 'text-gold-deep' : 'text-muted-foreground/40'}`} />, alert: depositsDueCount > 0 ? 'warn' as const : undefined },
              { id: "active_enquiries", label: "Open Enquiries", value: listLoaded ? openEnquiryCount : "–", sub: listLoaded ? `${baseCounts.reply} need${baseCounts.reply === 1 ? "s" : ""} a reply` : "", icon: <MessageSquare className="w-5 h-5 text-primary" /> },
              { id: "upcoming_events", label: "Upcoming Events", value: stats?.upcomingEvents ?? 0, sub: "next 30 days", icon: <Calendar className="w-5 h-5 text-primary" /> },
              { id: "revenue_month", label: "Revenue This Month", value: revenueValue, sub: missingTotals > 0 ? `${missingTotals} booking${missingTotals === 1 ? "" : "s"} not counted — no total` : "confirmed bookings", icon: <DollarSign className="w-5 h-5 text-gold-deep" />, alert: missingTotals > 0 ? 'warn' as const : undefined },
              { id: "proposals_sent", label: "Proposals Sent", value: stats?.proposalsSent ?? 0, sub: listLoaded ? `${atProposalSent} enquir${atProposalSent === 1 ? "y" : "ies"} at Proposal Sent` : "sent, viewed or accepted", icon: <FileText className="w-5 h-5 text-primary" />, perf: true },
              { id: "conversion_rate", label: "Conversion Rate", value: `${stats?.conversionRate ?? 0}%`, sub: "of last 12 months' enquiries", icon: <TrendingUp className="w-5 h-5 text-primary" />, perf: true },
            ];
            // Land on exactly the records a tile counted: clear the date, owner,
            // search and status filters the list may have been left with.
            // Open an event/enquiry from the Today, Upcoming and Needs-you panels in the drawer.
            const openOverviewEvent = (e: UpcomingEventRow) => {
              if (e._type === 'booking') { openEventDrawer({ ...(e.row as any), _type: 'booking' }); return; }
              const full = allLeads?.find((l: any) => l.id === e.id) ?? e.row;
              openEventDrawer({ ...(full as any), _isLead: true });
            };
            // Summary strip: the tiles are the same counts, each still opens
            // exactly the records it counted. The last one is the inverted cell.
            const toTile = (s: (typeof allStats)[number]) => {
              const alert = (s as any).alert as 'danger' | 'warn' | undefined;
              return { id: s.id, label: s.label, value: s.value, note: s.sub, noteTone: alert === 'danger' ? 'red' as const : alert === 'warn' ? 'amber' as const : undefined };
            };
            const visibleStats = allStats.filter(s => !hiddenStats.has(s.id));
            const actionStats = visibleStats.filter(s => !(s as any).perf);
            const perfStats = visibleStats.filter(s => (s as any).perf);
            const setupSteps = [
              { key: 'venueDetails', label: 'Name your venue', sub: 'Venue → Details', go: () => { setTab('settings'); setSettingsSubTab('venue'); setVenueSettingsSection('details'); } },
              { key: 'spaces', label: 'Add your spaces', sub: 'Venue → Spaces', go: () => { setTab('settings'); setSettingsSubTab('venue'); setVenueSettingsSection('spaces'); } },
              { key: 'menu', label: 'Add your menu', sub: 'Menu & Catalogue', go: () => { setTab('settings'); setSettingsSubTab('menu'); setMenuSettingsSection('catalogue'); } },
              { key: 'email', label: 'Connect your email', sub: 'Email — so replies and proposals send from you', go: () => { setTab('settings'); setSettingsSubTab('email'); } },
              { key: 'notifications', label: 'Where should new enquiries be sent?', sub: 'Venue → notification email', go: () => { setTab('settings'); setSettingsSubTab('venue'); setVenueSettingsSection('details'); } },
            ];
            const setupTodo = setupStatus ? setupSteps.filter(st => !(setupStatus as any)[st.key]) : [];
            // The Performance row (the vanity numbers, collapsed). Wider
            // screens have it under the summary strip; a phone has it under
            // the Tasks card, so the card starts on the first screen. Both are
            // rendered and CSS shows one, so the Tasks card itself has one
            // place and keeps its state when the window or phone turns.
            const perfRow = (where: string) => perfStats.length > 0 && (
              <details className={`group -mt-2 ${where}`}>
                <summary className="cursor-pointer select-none list-none inline-flex items-center gap-1.5 min-h-[40px] font-sans text-[11px] font-extrabold uppercase tracking-[0.16em] text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" aria-hidden /> Performance
                  <span className="font-semibold normal-case tracking-normal tabular-nums">{perfStats.map(s => `${s.label} ${s.value}`).join(' · ')}</span>
                </summary>
                <div className="mt-1">
                  <OverviewSummaryStrip label="Performance" tiles={perfStats.map(toTile)} onTile={tileAction} />
                </div>
              </details>
            );
            const overviewTasksCard = isStaff ? null : (
              <OverviewTasks
                onOpenLead={(id) => { void openAlertLink(`/dashboard?tab=enquiries&leadId=${id}`); }}
                onOpenBooking={openBookingById}
                onAllTasks={() => setTab('tasks')}
                onOverdueTasks={() => tileAction('overdue_tasks')}
              />
            );
            return (
            <div className="px-4 md:px-8 pt-5 md:pt-7 pb-10 flex flex-col gap-5">
              {/* The page heading is for screen readers; the summary strip leads. */}
              <h1 className="sr-only">Overview</h1>
              <div className="flex flex-wrap items-center justify-end gap-2">
                  <Popover open={showStatsCustomize} onOpenChange={setShowStatsCustomize}>
                    <PopoverTrigger asChild>
                      <button className={calBtn}>
                        <Settings className="w-3.5 h-3.5" aria-hidden /> Customise
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" sideOffset={4} aria-label="Customise overview: show or hide cards" className="bg-card border-[1.5px] border-border rounded-[8px] shadow-lg p-3 w-56 font-sans">
                      <div className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-muted-foreground mb-2">Show / hide numbers</div>
                      {allStats.map(s => (
                        <label key={s.id} className="flex items-center gap-2 py-1 px-1 rounded-[4px] cursor-pointer hover:bg-accent">
                          <input type="checkbox" checked={!hiddenStats.has(s.id)} onChange={() => {
                            setHiddenStats(prev => {
                              const next = new Set(prev);
                              if (next.has(s.id)) next.delete(s.id); else next.add(s.id);
                              localStorage.setItem('vfhq_hidden_stats', JSON.stringify([...next]));
                              return next;
                            });
                          }} className="w-3.5 h-3.5 accent-primary" />
                          <span className="text-[13px] text-foreground">{s.label}</span>
                        </label>
                      ))}
                    </PopoverContent>
                  </Popover>
                <button
                    onClick={() => { setAddEnquiryForm(f => ({ ...f })); setShowAddLead(true); }}
                    className={calBtnPrimary}>
                    <Plus className="w-4 h-4" strokeWidth={2.4} aria-hidden /> Add enquiry
                  </button>
              </div>


              {/* Summary strip — action counts first; each opens exactly the
                  records it counted. The vanity numbers wait in a collapsed row. */}
              <OverviewSummaryStrip tiles={actionStats.map(toTile)} onTile={tileAction} />
              {perfRow('hidden md:block')}

              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-6 items-start">
                <div className="flex flex-col gap-7 min-w-0">
                  {/* Tasks first, straight under the summary strip and above
                      any calendar: every overdue task and today's, each with
                      Mark done. It can't be hidden. (On a phone the
                      Performance row comes after it, so it starts on the
                      first screen.) */}
                  {overviewTasksCard}
                  {perfRow('md:hidden')}
                  {/* Needs you today — clashes, replies and follow-ups,
                      deposits, missing run sheets, start times to check. Its
                      overdue tasks are in the Tasks card above. */}
                  {!isStaff && (
                    <OverviewNeedsToday
                      showTasks={false}
                      onOpenBooking={openBookingById}
                      onOpenLead={(id) => { void openAlertLink(`/dashboard?tab=enquiries&leadId=${id}`); }}
                      onOpenLink={(link) => { void openAlertLink(link); }}
                      onGoCalendarList={showCalendarList}
                      onGoTasksOverdue={() => tileAction('overdue_tasks')}
                      onGoEnquiries={(view) => showEnquiries({ view })}
                      onGoDeposits={() => tileAction('deposits_due')}
                      enquiries={needsEnquiries}
                      enquiriesError={needsEnquiriesError}
                      onRetryEnquiries={retryNeedsEnquiries}
                      clashes={doubleBookings}
                      onResolveClash={(id) => resolveClash.mutate({ id })}
                      resolvingClashId={resolveClash.isPending ? (resolveClash.variables?.id ?? null) : null}
                      mismatches={startTimeMismatches}
                      onAlignStartTime={(runsheetId, keep) => alignStartTime.mutate({ runsheetId, keep })}
                      aligningRunsheetId={alignStartTime.isPending ? (alignStartTime.variables?.runsheetId ?? null) : null}
                      fmtDay={(d) => formatEventDate(d, { weekday: 'short', day: 'numeric', month: 'short' })}
                      fmtTime={fmtHhmm}
                    />
                  )}
                  {/* New enquiries: not answered yet, newest first. */}
                  {!isStaff && (
                    <OverviewNewEnquiries
                      rows={newEnquiryRows.slice(0, 6)}
                      total={newEnquiryRows.length}
                      loading={!allLeads}
                      tz={venueTz}
                      nowMs={listNowMs}
                      onOpen={(id) => { void openAlertLink(`/dashboard?tab=enquiries&leadId=${id}`); }}
                      onViewAll={() => showEnquiries({ view: 'all', filters: { status: ['new'] } })}
                    />
                  )}
                  {/* The full month calendar, below what needs you today. */}
                  {monthCalendarCard}
                </div>

                <aside aria-label="At a glance" className="flex flex-col gap-5 min-w-0">
                  {!isStaff && (
                    <OverviewToday
                      onOpenEvent={openOverviewEvent}
                      onCalendar={() => setTab('calendar')}
                      newEnquiries={replyCount ?? 0}
                      onNewEnquiries={() => showEnquiries({ view: 'reply' })}
                      statusLabel={(st) => statusWords(getStatusInfo(st).label)}
                      statusColour={(st) => getStatusInfo(st)?.swatch ?? '#8a8073'}
                    />
                  )}
                  {/* Setup steps for a new venue — hidden once everything is done. */}
                  <OverviewSetup total={setupSteps.length} todo={setupTodo} />
                  {/* What changed since this user last loaded the dashboard (non-staff). */}
                  {!isStaff && <SinceLastVisit />}
                </aside>
              </div>

              {/* ── Record Actual Spend — collapsible, bottom of overview ─────── */}
              <div className="rounded-[8px] border-[1.5px] border-border bg-card overflow-hidden">
                <button
                  onClick={() => setSpendSectionOpen(v => !v)}
                  aria-expanded={spendSectionOpen}
                  aria-controls="record-actual-spend-content"
                  className="w-full flex items-center justify-between gap-3 px-4 md:px-[18px] min-h-[48px] text-left hover:bg-accent/40 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <DollarSign className="w-4 h-4 text-primary" aria-hidden />
                    <span className="font-sans text-[12px] font-extrabold uppercase tracking-[0.2em] text-primary">Record actual spend</span>
                  </span>
                  <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform duration-200 ${spendSectionOpen ? 'rotate-180' : ''}`} aria-hidden />
                </button>
                {spendSectionOpen && (
                  <div id="record-actual-spend-content" className="border-t-[1.5px] border-border">
                    <PostEventSpendPrompt />
                  </div>
                )}
              </div>
            </div>
            );
          })()}
          {/* ── ENQUIRIES INBOX ──────────────────────────────────────────────────── */}
          {tab === "enquiries" && (
            <div className="vf-pane flex h-full overflow-hidden">

              {/* ── MAIN ENQUIRIES COLUMN ──────────────────────────────────── */}
              {/* A container: the toolbar and the list follow this column's own
                  width, not the window's, so at 400% zoom the table becomes
                  cards and the filter buttons become one Filters button. */}
              <div className="vf-pane @container flex flex-col flex-1 min-w-0 overflow-hidden">

              {/* ── TOP TOOLBAR ──────────────────────────────────────────────── */}
              <div className="flex-shrink-0 bg-white border-b border-gold/15">
                {/* Row 1: Sub-tabs + view modes + actions */}
                <div className="flex items-center gap-2 px-3 md:px-4 py-3 flex-wrap gap-y-2">
                  {/* Heading + status-filter tabs. One row replaces the old
                      NEW/ALL segmented control AND the sub-sidebar's "View
                      Enquiries / View Quotes" presets — a single place to
                      slice the list. */}
                  <div className="flex items-center gap-2.5 flex-wrap gap-y-1.5">
                    {/* One name for the screen whichever view is on — it used to
                        flip to "Pipeline" on the board while the nav still said
                        "Events"/"Enquiries". The List/Board toggle says which
                        view this is. */}
                    <h1 className="font-cormorant text-[26px] md:text-3xl font-semibold text-ink mr-1">Enquiries</h1>
                    {/* Win-back toggle — the enquiry statuses now live in the
                        list's own view tabs (Needs reply / Follow-up due /
                        Confirmed / All), so the one thing left here is the
                        separate Win-back panel for lost and quiet enquiries. */}
                    {/* On a phone it lives in the ⋯ menu instead (unless it is on). */}
                    {leadViewMode !== "kanban" && (
                      <button onClick={() => { setShowWinBack(v => !v); setSelectedLead(null); }}
                        aria-pressed={showWinBack}
                        title="Lost and quiet enquiries, and last year's clients, to invite back"
                        className={`vf-btn vf-btn-secondary ${showWinBack ? "" : "max-md:hidden!"}`}>
                        <RotateCcw className="w-3.5 h-3.5" /> {showWinBack ? "ENQUIRIES" : "WIN BACK"}
                      </button>
                    )}
                  </div>

                  {/* View toggle: one responsive List (table on desktop, cards
                      on mobile) ↔ Board (kanban). */}
                  <div role="group" aria-label="Enquiries view" className="flex border border-gold/30 rounded-lg overflow-hidden">
                    {/* Narrow: icons only (40×36), named by aria-label. */}
                    <button onClick={() => { setLeadViewMode(isDesktop ? "table" : "list"); setSelectedLead(null); }}
                      title="List view" aria-label="List view" aria-pressed={leadViewMode !== "kanban"}
                      className={`flex items-center justify-center gap-1.5 min-w-10 px-3 @max-[719px]:px-0 py-2 min-h-[36px] font-bebas tracking-widest text-xs transition-colors ${leadViewMode !== "kanban" ? "bg-forest text-cream forced-colors:[forced-color-adjust:none] forced-colors:bg-[Highlight]! forced-colors:text-[HighlightText]!" : "text-ink/70 hover:bg-linen hover:text-ink"}`}>
                      <List className="w-3.5 h-3.5 @max-[719px]:w-4 @max-[719px]:h-4" aria-hidden="true" /> <span className="@max-[719px]:hidden">LIST</span>
                    </button>
                    <button onClick={() => { setLeadViewMode("kanban"); setSelectedLead(null); }}
                      title="Board view" aria-label="Board view" aria-pressed={leadViewMode === "kanban"}
                      className={`flex items-center justify-center gap-1.5 min-w-10 px-3 @max-[719px]:px-0 py-2 min-h-[36px] font-bebas tracking-widest text-xs transition-colors ${leadViewMode === "kanban" ? "bg-forest text-cream forced-colors:[forced-color-adjust:none] forced-colors:bg-[Highlight]! forced-colors:text-[HighlightText]!" : "text-ink/70 hover:bg-linen hover:text-ink"}`}>
                      <Columns className="w-3.5 h-3.5 @max-[719px]:w-4 @max-[719px]:h-4" aria-hidden="true" /> <span className="@max-[719px]:hidden">BOARD</span>
                    </button>
                  </div>

                  {/* Actions — one primary (Add enquiry); secondary actions
                      (CSV import, bulk select) tucked into a "⋯" menu so the
                      toolbar reads clearly. */}
                  <div className="ml-auto flex items-center gap-2">
                    <button onClick={openAddEnquiry} aria-label="Add enquiry"
                      className="vf-btn vf-btn-primary">
                      {/* Short label on phones so the view toggle and the
                          primary action share one row instead of two. */}
                      <Plus className="w-3.5 h-3.5" /> <span className="sm:hidden">ADD</span><span className="hidden sm:inline">ADD ENQUIRY</span>
                    </button>
                    {leadViewMode === "kanban" && !kanbanStagePrefs && (() => {
                      const closedCount = allEnquiries.filter((l: any) => l.status === 'lost' || l.status === 'cancelled').length;
                      if (closedCount === 0) return null;
                      return (
                        <button onClick={() => setShowClosedStages(v => !v)} aria-pressed={showClosedStages}
                          className="vf-btn vf-btn-secondary">
                          {showClosedStages ? "HIDE LOST" : `SHOW LOST (${closedCount})`}
                        </button>
                      );
                    })()}
                    {leadViewMode === "kanban" && (
                      <button onClick={() => setKanbanSettingsOpen(true)}
                        className="vf-btn vf-btn-secondary">
                        <SlidersHorizontal className="w-3.5 h-3.5" /> CUSTOMISE
                      </button>
                    )}
                    {bulkSelectMode && leadViewMode !== "kanban" ? (
                      <button ref={bulkCancelRef} onClick={() => { bulkModeFocus.current = true; setBulkSelectMode(false); setSelectedLeadIds(new Set()); }}
                        className="font-bebas text-xs tracking-widest px-2.5 py-1.5 border rounded-lg transition-colors bg-forest text-cream border-forest">
                        CANCEL
                      </button>
                    ) : (
                      <div className="relative" ref={actionsMenuRef}>
                        <button id="leads-more-actions" onClick={() => setActionsMenuOpen(o => !o)}
                          title="More actions" aria-label="More actions" aria-expanded={actionsMenuOpen} aria-controls="enquiry-more-actions"
                          className={`h-8 w-8 flex items-center justify-center border rounded-lg transition-colors ${actionsMenuOpen ? 'border-gold text-ink bg-gold/5' : 'border-gold/30 text-ink/60 hover:border-gold hover:text-ink'}`}>
                          <MoreHorizontal className="w-4 h-4" />
                        </button>
                        {actionsMenuOpen && (
                          <div id="enquiry-more-actions" className="absolute right-0 z-50 mt-1 w-48 bg-white border border-gray-200 rounded-lg shadow-lg p-1.5">
                            {leadViewMode !== "kanban" && !showWinBack && (
                              <button onClick={() => { setShowWinBack(true); setSelectedLead(null); setActionsMenuOpen(false); }}
                                className="md:hidden w-full flex items-center gap-2 px-2 py-2 rounded hover:bg-linen/50 text-left text-xs font-inter text-ink">
                                <RotateCcw className="w-3.5 h-3.5 text-ink/60" /> Win back lost and quiet enquiries
                              </button>
                            )}
                            <button onClick={() => { setShowCsvImport(true); setActionsMenuOpen(false); }}
                              className="w-full flex items-center gap-2 px-2 py-2 rounded hover:bg-linen/50 text-left text-xs font-inter text-ink">
                              <Upload className="w-3.5 h-3.5 text-ink/60" /> Import from CSV
                            </button>
                            {leadViewMode !== "kanban" && (
                              <button onClick={() => { bulkModeFocus.current = true; setBulkSelectMode(true); setSelectedLeadIds(new Set()); setActionsMenuOpen(false); }}
                                className="w-full flex items-center gap-2 px-2 py-2 rounded hover:bg-linen/50 text-left text-xs font-inter text-ink">
                                <CheckSquare className="w-3.5 h-3.5 text-ink/60" /> Select multiple
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Row 2: search and filters (not in Win back). Each filter you
                    pick stays on screen as a chip with its own ×. The Board
                    has the same row without Status (its columns are the
                    statuses). */}
                {(leadViewMode === "kanban" || !showWinBack) && (
                  <EnquiryFilterBar
                    mode={leadViewMode === "kanban" ? "board" : "list"}
                    rows={enquiryRows}
                    ctx={listCtx}
                    state={listState}
                    onFiltersChange={enquiryList.setFilters}
                    onQChange={enquiryList.setQ}
                    statuses={pipelineStages}
                    spaces={(spaces ?? []).filter((sp: any) => sp?.id != null).map((sp: any) => ({ id: Number(sp.id), name: String(sp.name ?? '') }))}
                    team={(teamList ?? []).map((m: any) => ({ id: Number(m.id), name: String(m.name ?? '') }))}
                    shownCount={leadViewMode === "kanban" ? boardShownCount : listShownCount}
                  />
                )}
                {listState.q.trim() && !isStaff && leadViewMode !== "kanban" && !showWinBack && (
                  <EventSearchResults query={listState.q} onOpenEvent={id => setLocation(`/event/${id}`)} />
                )}
                {/* Bulk select all bar: selects the rows the list shows (its own
                    tabs filter them too), not the wider filteredLeads. */}
                {/* Cards only: on the table the header's box selects all. */}
                {bulkSelectMode && !showWinBack && leadViewMode !== "kanban" && enquiryOrder.length > 0 && (
                  <div className="@min-[768px]:hidden flex items-center gap-2 px-4 py-2 bg-linen border-t border-gold/10">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" ref={selectAllRef}
                        checked={allShownSelected(selectedLeadIds, enquiryOrder)}
                        onChange={(e) => setSelectedLeadIds(e.target.checked ? new Set(enquiryOrder) : new Set())}
                        className="w-4 h-4 accent-forest cursor-pointer" />
                      <span className="font-bebas text-xs tracking-widest text-ink/70">
                        {selectedLeadIds.size > 0 ? `${selectedLeadIds.size} SELECTED` : 'SELECT ALL'}
                      </span>
                    </label>
                  </div>
                )}
              </div>

              {/* ── CONTENT AREA ──────────────────────────────────────────────── */}
              <div ref={enquiryContentRef} className="flex flex-1 overflow-hidden" style={bulkBarCover ? { paddingBottom: bulkBarCover } : undefined}>

                {/* ── WIN BACK ──────────────────────────────────────── */}
                {showWinBack && leadViewMode !== "kanban" && (
                  <WinBackPanel onOpenLead={openLeadById} />
                )}

                {/* ── ENQUIRY LIST (Option C) — signal-first rows, replaces the
                       old table + phone list; Board (kanban) is the alternative view ── */}
                {leadViewMode !== "kanban" && !showWinBack && (
                  leadsError ? (
                    <div className="flex-1 p-8 text-center">
                      <AlertCircle className="w-8 h-8 text-red-500/70 mx-auto mb-2" />
                      <p className="font-dm text-ink text-sm mb-3">Couldn't load enquiries.</p>
                      <button onClick={() => refetchLeads()} className="font-bebas tracking-widest text-xs px-4 py-2 rounded-md bg-forest text-cream hover:opacity-90">RETRY</button>
                    </div>
                  ) : (
                    <EnquiryListC
                      rows={enquiryRows}
                      ctx={listCtx}
                      loaded={!!allLeads}
                      state={listState}
                      onViewChange={enquiryList.setView}
                      onFiltersChange={enquiryList.setFilters}
                      onSortChange={enquiryList.setSort}
                      venueName={(venueSettings as any)?.name ?? 'the venue'}
                      isStaff={isStaff}
                      // getStatusInfo maps the retired 'booked'/'confirmed' keys to one label,
                      // so a confirmed enquiry reads "Confirmed", not raw "confirmed".
                      statusInfo={(st: any) => { const s = getStatusInfo(String(st ?? '')); return { label: s?.label ?? String(st ?? '').replace(/_/g, ' '), dot: s?.swatch ?? '#8a8073' }; }}
                      onOpen={(lead: any) => { if (lead && !lead.readAt) markRead.mutate({ id: lead.id }); openEventDrawer({ ...lead, _isLead: true }); }}
                      onSend={({ lead, subject, body }: any) => {
                        if (!lead.email) { toast.error('No email on file for this enquiry.'); return; }
                        sendEmail.mutate({ to: lead.email, toName: `${lead.firstName ?? ''} ${lead.lastName ?? ''}`.trim() || undefined, subject, body, leadId: lead.id });
                      }}
                      sending={sendEmail.isPending}
                      onMarkedReplied={isStaff ? undefined : (lead: any, res: MarkRepliedResult) => afterReply(lead.id, res, `Marked ${(lead.firstName ?? '').trim() || 'the enquiry'} as replied.`)}
                      onRowsChange={setEnquiryOrder}
                      layoutRef={enquiryLayoutRef}
                      // Keep a just-moved row in place with "Moved to … · Undo"
                      // instead of it vanishing from the tab it no longer matches.
                      movedRows={movedRows}
                      onUndoMove={undoMove}
                      undoPendingId={updateStatusMut.isPending ? ((updateStatusMut.variables as any)?.id ?? null) : null}
                      // Enquiries left open past their date: close them in one go
                      // (reason recorded, so Reports' lost-reason split stays true).
                      onCloseAsLost={(ids: number[]) => bulkUpdateStatusMut.mutate({ ids, status: 'lost', lostReason: 'other', lostReasonNote: 'Event date passed without a booking' })}
                      closing={bulkUpdateStatusMut.isPending}
                      labels={{
                        status: (k: string) => getStatusInfo(k).label,
                        space: (id: number) => (spaces ?? []).find((sp: any) => Number(sp?.id) === id)?.name,
                        owner: (id: number) => teamById.get(id)?.name,
                      }}
                      teamById={teamById}
                      // Select multiple: a box on each row; on the table the
                      // header's box is SELECT ALL.
                      selectMode={bulkSelectMode}
                      selectedIds={selectedLeadIds}
                      onSelectedChange={setSelectedLeadIds}
                      selectAllRef={headerSelectAllRef}
                    />
                  )
                )}

                {/* ── KANBAN VIEW ──────────────────────────────────────── */}
                {leadViewMode === "kanban" && (
                  <div className="relative flex-1 min-h-0 flex flex-col">
                  {/* Edge fade: with 7 stages only ~4 fit on a laptop, and
                      Confirmed/Lost sat off-screen with nothing hinting they
                      exist. The fade sits over the 24px right padding. */}
                  <div aria-hidden="true" className="pointer-events-none absolute right-0 top-0 bottom-0 w-6 z-10 bg-gradient-to-l from-background to-transparent" />
                  {/* A search reaches every status: say when some of what it
                      found is in a column that isn't showing. */}
                  {listState.q.trim() && boardHidden.total > 0 && (
                    <p className="px-6 pt-3 font-sans text-[13px] text-muted-foreground bg-background">
                      {boardHidden.total} match{boardHidden.total === 1 ? '' : 'es'} in {boardHidden.labels.join(' and ')}{' · '}
                      {kanbanStagePrefs ? (
                        <button type="button" onClick={() => setKanbanSettingsOpen(true)} className="font-bold text-primary underline underline-offset-[3px]">Show columns</button>
                      ) : (
                        <button type="button" onClick={() => setShowClosedStages(true)} className="font-bold text-primary underline underline-offset-[3px]">Show lost</button>
                      )}
                    </p>
                  )}
                  <div className="flex-1 overflow-x-auto px-6 py-5 bg-background">
                    <div className="flex gap-5 min-w-max h-full">
                      {kanbanStages.map(stage => {
                        // The board shows the whole pipeline grouped by stage,
                        // not the list's views: only the search and the filters
                        // in the row above narrow it (boardRowById), so its
                        // column counts and totals are of what is shown.
                        // "Needs you first": overdue follow-ups, then upcoming events by
                        // date, then undated, then past; newest enquiry breaks ties.
                        const nowTs = Date.now();
                        const needsYou = (l: any) => leadFollowUpState(l, nowTs).reason === 'overdue';
                        const stageLeads = allEnquiries.filter((l: any) => l.status === stage.key && boardRowById.has(l.id)).sort((a: any, b: any) => {
                          const oa = needsYou(a) ? 0 : 1, ob = needsYou(b) ? 0 : 1;
                          if (oa !== ob) return oa - ob;
                          // upcoming (soonest first) → undated → already past
                          const rank = (l: any) => !l.eventDate ? 1 : new Date(l.eventDate).getTime() >= nowTs - 86400000 ? 0 : 2;
                          const ra = rank(a), rb = rank(b);
                          if (ra !== rb) return ra - rb;
                          if (ra === 0) { const d = new Date(a.eventDate).getTime() - new Date(b.eventDate).getTime(); if (d) return d; }
                          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
                        });
                        // The stage's colours, derived from its colour in Settings >
                        // Statuses and clamped for contrast (the same as the list's pills).
                        const pal = statusPalette((stage as any).swatch ?? '#2f5488');
                        // How many cards in the column are late (the red lane).
                        const lateCount = stageLeads.reduce((n: number, l: any) => { const r = boardRowById.get(l.id); return n + (r && rowLane(r, listCtx).lane === 'red' ? 1 : 0); }, 0);
                        const stageTotal = stageLeads.reduce((s: number, l: any) => s + (Number(l.budget) || 0), 0);
                        const stageTotalLabel = stageTotal > 0 ? `$${(stageTotal / 1000).toFixed(1)}k` : null;
                        const stageHeadingId = `kanban-stage-${String(stage.key).replace(/[^a-z0-9_-]/gi, '_')}`;
                        return (
                          // Each column is a group named by its stage, so a card's
                          // stage is known to screen readers too (it was a flat run).
                          <div key={stage.key} role="group" aria-labelledby={stageHeadingId} className="w-72 flex-shrink-0 flex flex-col min-w-0">
                            {/* Column header: a block in the stage's tint, its words in
                                the stage's dark ink (the raw swatch colours only hit ~2:1
                                as text on cream), a 3px rule underneath in its outline
                                colour (a border, so forced colours keep it), the late
                                count in red, and the serif total. min-h keeps every
                                header the same height, with or without a total. */}
                            <div className="flex items-center gap-2 pl-2.5 pr-3 mb-3 flex-shrink-0 min-h-[36px] rounded-[6px]"
                              style={{ background: pal.tint, color: pal.ink, borderBottom: `3px solid ${pal.outline}` }}>
                              <span id={stageHeadingId} role="heading" aria-level={2} className="font-sans text-[11px] font-extrabold uppercase tracking-[0.16em]">{stage.label}</span>
                              <span className="font-sans text-[12px] font-bold"><span className="sr-only">, </span>{stageLeads.length}<span className="sr-only"> {stageLeads.length === 1 ? 'enquiry' : 'enquiries'}</span></span>
                              {lateCount > 0 && (
                                <span className="inline-flex items-center gap-1 font-sans text-[11.5px] font-bold whitespace-nowrap" style={{ color: LANE_INK.red }}>
                                  <LaneDot lane="red" size={7} />{lateCount} late
                                </span>
                              )}
                              <span className="flex-1" />
                              {stageTotalLabel && (
                                <span className="font-serif text-[13px] font-semibold [font-variant-numeric:tabular-nums_lining-nums]">{stageTotalLabel}</span>
                              )}
                            </div>
                            {/* Cards */}
                            <div className="flex flex-col gap-2.5 overflow-y-auto flex-1 pb-2">
                              {stageLeads.map((lead: any) => {
                                const value = fmtBudget(lead.budget);
                                // The same lane and words as the list's Needs column.
                                const boardRow = boardRowById.get(lead.id);
                                const needs = boardRow ? rowLane(boardRow, listCtx) : null;
                                // The lane as a 5px left edge (a border, so forced colours
                                // keep it; it keeps its colour on hover); calm cards keep
                                // the plain edge. The padding gives back the extra width.
                                const edge = needs && needs.lane !== 'calm' ? LANE_MARK[needs.lane] : null;
                                return (
                                  <button key={lead.id}
                                    onClick={() => openEventDrawer({ ...lead, _isLead: true })}
                                    style={edge ? { borderLeft: `5px solid ${edge}`, paddingLeft: 10 } : undefined}
                                    className="group w-full shrink-0 text-left bg-cream rounded-[8px] p-[13px] flex flex-col gap-[9px] border-[1.5px] border-[#e6dccb] shadow-[var(--shadow-card)] hover:border-[#6e665c] hover:shadow-[var(--shadow-card-hover)] transition-all">
                                    {/* Name + type + BEO */}
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="min-w-0">
                                        <div className="font-serif text-[16px] font-semibold text-ink leading-[1.2] tracking-[-0.01em] truncate">
                                          {lead.firstName}{lead.lastName ? ` ${lead.lastName}` : ''}
                                        </div>
                                        {lead.eventType && (
                                          <div className="font-sans text-[11.5px] font-semibold uppercase tracking-[0.04em] mt-1 truncate" style={{ color: '#6e665c' }}>{lead.eventType}</div>
                                        )}
                                        <div className="mt-1 empty:hidden"><LeadRowBadges lead={lead} teamById={teamById} /></div>
                                      </div>
                                      {lead.status === 'booked' && (
                                        <span className="font-sans text-[11px] font-extrabold uppercase tracking-[0.1em] px-2 py-[3px] rounded-[3px] flex-shrink-0" style={{ background: '#e8edf6', color: '#2f5488' }}>BEO</span>
                                      )}
                                    </div>
                                    {/* Meta — date + guests */}
                                    {(lead.eventDate || lead.guestCount) && (
                                      <div className="flex items-center gap-3 text-[12px]" style={{ color: '#6a6256' }}>
                                        {lead.eventDate && (
                                          <span className="inline-flex items-center gap-1">
                                            <Calendar className="w-[13px] h-[13px]" />
                                            {new Date(lead.eventDate).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" })}
                                          </span>
                                        )}
                                        {lead.guestCount ? (
                                          <span className="inline-flex items-center gap-1">
                                            <Users className="w-[13px] h-[13px]" />
                                            {lead.guestCount}
                                          </span>
                                        ) : null}
                                      </div>
                                    )}
                                    {/* Footer — value (only when there is one), then what the
                                        enquiry needs, in the list's words ("Waiting 6d 13h"),
                                        so the Board and the list never disagree. */}
                                    <div className="flex items-baseline justify-between gap-2 pt-[9px]" style={{ borderTop: '1px solid #eee6d8' }}>
                                      <span className="font-serif text-[18px] font-semibold text-ink [font-variant-numeric:tabular-nums_lining-nums]">{value ?? ''}</span>
                                      {needs && (
                                        <span className="inline-flex items-center gap-1.5 min-w-0 text-right text-[12px] font-bold" style={{ color: LANE_INK[needs.lane] }}>
                                          <LaneDot lane={needs.lane} size={8} />{needs.text}
                                        </span>
                                      )}
                                    </div>
                                  </button>
                                );
                              })}
                              {stageLeads.length === 0 && (
                                <div className="shrink-0 rounded-lg border border-dashed border-[#e6dccb] p-5 text-center">
                                  <p className="font-sans text-[12px]" style={{ color: '#7e7466' }}>{boardNarrowed ? 'No matches' : 'No leads'}</p>
                                </div>
                              )}
                              <button
                                onClick={() => setShowAddLead(true)}
                                className="w-full shrink-0 py-2 rounded-lg border border-dashed border-[#e6dccb] text-[12px] text-[#7e7466] hover:border-sage-green hover:text-sage-green transition-colors flex items-center justify-center gap-1">
                                <Plus className="w-3 h-3" /> Add
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  </div>
                )}

              </div>{/* ── End content area ────────────────────────────────────── */}

              {/* Floating Bulk Action Toolbar */}
              {bulkSelectMode && selectedLeadIds.size > 0 && (
                // It is as wide as its buttons and never wider than the screen,
                // wrapping when they don't fit, at every width. (Placed at 50%,
                // it used to get only half the window on a laptop, so LOST sat
                // on top of CLEAR.) On phones it sits above the tab bar.
                <div ref={bulkBarRef} data-toast-clear className="fixed bottom-6 max-md:bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-50 flex flex-wrap w-max max-w-[calc(100vw-2rem)] items-center gap-3 gap-y-2 bg-ink text-cream px-5 py-3 shadow-2xl border border-gold/30">
                  <span className="font-bebas tracking-widest text-sm text-gold">{selectedLeadIds.size} LEAD{selectedLeadIds.size !== 1 ? 'S' : ''}</span>
                  <span className="text-cream/30">|</span>
                  <span className="font-bebas tracking-widest text-xs text-cream/70">SET STATUS:</span>
                  {/* aria-disabled, not disabled, while it saves: focus stays on the
                      button, so it can move to More actions when the bar goes. */}
                  <div className={`flex flex-wrap items-center gap-1.5 ${bulkUpdateStatus.isPending ? 'opacity-50' : ''}`}>
                    {pipelineStages.map(s => (
                      <button key={s.key}
                        onClick={() => {
                          if (bulkUpdateStatus.isPending) return;
                          if (['booked','confirmed','tentative'].includes(s.key)) {
                            const ids = Array.from(selectedLeadIds);
                            const missing = (allLeads ?? []).filter((l: any) => ids.includes(l.id) && !l.spaceName?.trim()).length;
                            if (missing > 0) {
                              toast.error(`${missing} of these enquiries have no space set — fix those first.`);
                              return;
                            }
                          }
                          bulkUpdateStatus.mutate({ ids: Array.from(selectedLeadIds), status: s.key as any });
                        }}
                        aria-disabled={bulkUpdateStatus.isPending || undefined}
                        className={`font-bebas text-xs tracking-widest px-2.5 py-1.5 border transition-colors hover:bg-gold hover:text-ink hover:border-gold disabled:opacity-50`}
                        style={{ borderColor: s.swatch ?? '#d4c5a9', color: contrastRatio(s.swatch ?? '#d4c5a9', '#211d18') >= 4.5 ? (s.swatch ?? '#d4c5a9') : '#fffdf9' }}>
                        {s.label}
                      </button>
                    ))}
                  </div>
                  <button onClick={() => { setSelectedLeadIds(new Set()); setBulkSelectMode(false); }}
                    className="ml-2 text-cream/50 hover:text-cream font-bebas text-xs tracking-widest">
                    CLEAR
                  </button>
                  <span className="text-cream/30">|</span>
                  <button
                    onClick={() => setShowBulkDeleteConfirm(true)}
                    className="font-bebas text-xs tracking-widest px-2.5 py-1.5 border border-red-400/50 text-red-400 hover:bg-red-500 hover:text-white hover:border-red-500 transition-colors">
                    DELETE
                  </button>
                </div>
              )}

              {/* Kanban Stage Customisation Dialog */}
              {kanbanSettingsOpen && (
                <KanbanSettingsDialog
                  open={kanbanSettingsOpen}
                  onClose={() => setKanbanSettingsOpen(false)}
                  allStages={pipelineStages}
                  currentPrefs={kanbanStagePrefs}
                  onSave={saveKanbanPrefs}
                />
              )}
              {/* Kanban Lead Quick-View Modal */}
              </div>
            </div>
          )}

          {/* ── EMAIL COMPOSE MODAL ───────────────────────────────────────── */}
          {/* Portalled to <body>: the event drawer makes #root inert while it is
              open, and the composer can now open over the drawer. */}
          {showEmailModal && selectedLead && (
            <DialogShell onClose={() => setShowEmailModal(false)} className="fixed inset-0 z-[10040] flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.5)' }}>
              <DialogShellContent closeOnOutsideClick={false} aria-label="Compose email" className="bg-cream border-2 border-forest w-full max-w-lg max-h-[95vh] overflow-y-auto shadow-2xl">
                <div className="bg-forest text-cream px-6 py-4 flex items-center justify-between">
                  <div>
                    <div className="font-bebas tracking-widest text-sm">COMPOSE EMAIL</div>
                    <div className="font-dm text-xs text-cream opacity-80">To: {selectedLead.firstName} {selectedLead.lastName} &lt;{selectedLead.email}&gt;</div>
                    {emailThread && <div className="font-dm text-xs text-cream opacity-80 mt-0.5">Replying in the same email thread</div>}
                    <div className="font-dm text-xs text-cream opacity-80">
                      From: {effectiveFromName(venueSettings as any, signatureProfiles(venueSettings as any).find(p => p.id === emailSigId))}
                      {((venueSettings as any)?.smtpFromEmail || (venueSettings as any)?.smtpUser) ? ` <${(venueSettings as any)?.smtpFromEmail || (venueSettings as any)?.smtpUser}>` : ''}
                    </div>
                  </div>
                  <button onClick={() => setShowEmailModal(false)} aria-label="Close" className="text-cream opacity-70 hover:opacity-100 text-xl leading-none">&times;</button>
                </div>
                <div className="p-6 space-y-4">
                  {/* Template picker — one click fills subject and body with this
                      enquiry's details and links; both stay editable. */}
                  <div>
                    <div className="font-bebas text-xs tracking-widest text-stone-600 mb-1.5">TEMPLATES</div>
                    {(emailTemplates ?? []).length > 0 ? (
                      <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto" role="group" aria-label="Email templates">
                        {(emailTemplates ?? []).map((t: any) => (
                          <button
                            key={t.id}
                            type="button"
                            aria-pressed={pickedTemplate?.id === t.id}
                            title={t.subject}
                            onClick={async () => {
                              if (composeTyped() && !window.confirm(`Replace what you've typed with the "${t.name}" template?`)) return;
                              // The drawer opens this modal with a cut-down lead (name +
                              // email), so fill the rest from the loaded enquiry.
                              const full: any = (allLeads ?? []).find((x: any) => x?.id === selectedLead?.id);
                              const lead = { ...(full ?? {}), ...(selectedLead ?? {}) };
                              const venue = venueSettings ?? {};
                              let links: any = composeLinks;
                              if (!links && selectedLead?.id) {
                                try { links = await utils.leads.getTemplateLinks.fetch({ leadId: selectedLead.id }); } catch { links = undefined; }
                              }
                              const leadVars = { ...lead, holdUntil: links?.holdUntil ?? (lead as any).holdUntil };
                              const body = substituteTemplateVars(t.body, leadVars, venue, links);
                              composeBaseline.current = body;
                              setEmailForm({
                                subject: substituteTemplateVars(t.subject, leadVars, venue, links),
                                body,
                              });
                              setPickedTemplate({ id: t.id, blanks: blankTemplateVars(`${t.subject}\n${t.body}`, leadVars, venue, links) });
                            }}
                            className={`font-dm text-xs px-2.5 py-1 rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-forest ${pickedTemplate?.id === t.id ? "bg-forest-dark text-cream border-forest" : "bg-white text-ink border-stone-300 hover:border-forest"}`}
                          >
                            {t.name}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-dm text-xs text-stone-600">No templates yet.</span>
                        <button type="button" onClick={() => addStarterTemplates.mutate()} disabled={addStarterTemplates.isPending}
                          className="font-bebas tracking-widest text-xs text-forest border border-forest px-2 py-1 hover:bg-linen disabled:opacity-50">
                          {addStarterTemplates.isPending ? 'ADDING…' : 'ADD STARTER TEMPLATES'}
                        </button>
                      </div>
                    )}
                    {pickedTemplate && pickedTemplate.blanks.length > 0 && (
                      <p className="mt-1.5 font-dm text-xs text-amber-950 bg-amber-50 border border-amber-300 px-2 py-1">
                        This enquiry has nothing for {pickedTemplate.blanks.join(", ")} yet, so {pickedTemplate.blanks.length === 1 ? "it was" : "they were"} left blank. Check the wording before sending.
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="compose-subject" className="font-bebas text-xs tracking-widest text-sage block mb-1">SUBJECT</label>
                    <input id="compose-subject"
                      value={emailForm.subject}
                      onChange={e => setEmailForm(f => ({ ...f, subject: e.target.value }))}
                      className="w-full border border-border px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-forest"
                      placeholder="Email subject"
                    />
                  </div>
                  <div>
                    <label htmlFor="compose-message" className="font-bebas text-xs tracking-widest text-sage block mb-1">MESSAGE</label>
                    <textarea id="compose-message"
                      value={emailForm.body}
                      onChange={e => setEmailForm(f => ({ ...f, body: e.target.value }))}
                      rows={8}
                      autoFocus
                      onFocus={e => { const el = e.currentTarget; if (el.selectionStart === 0 && el.selectionEnd === 0) el.setSelectionRange(el.value.length, el.value.length); }}
                      className="w-full border border-border px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-forest resize-none"
                      placeholder="Write your message here..."
                    />
                    {/* Signature — the exact profile email.send appends (same
                        shared helper), defaulting to the venue's first one. */}
                    {(() => {
                      const sigs = signatureProfiles(venueSettings as any);
                      if (sigs.length === 0) return null;
                      const chosen = sigs.find(p => p.id === emailSigId);
                      return (
                        <div className="mt-2 border-t border-dashed border-stone-300 pt-2">
                          <div className="flex items-center gap-2 mb-1.5">
                            <label htmlFor="compose-signature" className="font-bebas text-xs tracking-widest text-sage flex-shrink-0">SIGNATURE</label>
                            <select id="compose-signature" value={emailSigId} onChange={e => setEmailSigId(e.target.value)}
                              className="flex-1 min-w-0 border border-border px-2 py-1 font-dm text-sm text-ink bg-white focus:outline-none focus:border-forest">
                              {sigs.map(s => <option key={s.id} value={s.id}>{signatureLabel(s)}</option>)}
                              <option value="">No signature</option>
                            </select>
                          </div>
                          {chosen ? (() => {
                            // Exactly what email.send renders (same shared helper),
                            // using the data: URLs directly for the browser preview.
                            const html = renderSignatureHtml(chosen, {
                              name: (venueSettings as any)?.name,
                              logoUrl: (venueSettings as any)?.logoUrl,
                              primaryColor: (venueSettings as any)?.primaryColor,
                              brandAccentColor: (venueSettings as any)?.brandAccentColor,
                            });
                            return html
                              ? <div aria-label="Signature preview" className="bg-white border border-stone-200 px-3 py-2 overflow-x-auto" dangerouslySetInnerHTML={{ __html: html }} />
                              : <p className="font-dm text-xs text-stone-600 italic">This signature is empty — only the sender name is used.</p>;
                          })() : (
                            <p className="font-dm text-xs text-stone-600">Sent without a signature.</p>
                          )}
                        </div>
                      );
                    })()}
                    {/* Inline variable hint — shows which {{vars}} are still unreplaced */}
                    {emailForm.body && /\{\{\w+\}\}/.test(emailForm.body) && (
                      <div className="mt-1 px-2 py-1 bg-gold/10 border border-gold/30 font-dm text-xs text-amber-800 flex items-start gap-1.5">
                        <span className="flex-shrink-0 font-bold">!</span>
                        <span>
                          Some variables could not be substituted automatically:{" "}
                          {Array.from(emailForm.body.matchAll(/\{\{(\w+)\}\}/g)).map(m => m[0]).filter((v, i, a) => a.indexOf(v) === i).join(", ")}.
                          {" "}Please replace them manually before sending.
                        </span>
                      </div>
                    )}
                  </div>
                  {/* Attachments */}
                  <div>
                    <div className="flex items-center justify-between mb-1 gap-2 flex-wrap">
                      <label className="font-bebas text-xs tracking-widest text-sage">ATTACHMENTS</label>
                      <div className="flex items-center gap-3">
                        {/* One tap: drop this enquiry's proposal link into the
                            email AND attach it as a PDF (rendered server-side). */}
                        <button
                          type="button"
                          onClick={() => {
                            const link = (composeLinks as any)?.proposalLink as string | null | undefined;
                            if (!link) { toast.error("No proposal for this enquiry yet — build one, then attach it."); return; }
                            const token = link.split('/proposal/')[1]?.split(/[/?#]/)[0];
                            if (!token) { toast.error("Couldn't read the proposal link — reopen this reply and try again."); return; }
                            const who = `${selectedLead.firstName ?? ''} ${selectedLead.lastName ?? ''}`.trim();
                            setProposalAttached({ token, filename: `Proposal${who ? ' - ' + who : ''}` });
                            setEmailForm(f => f.body.includes(link) ? f : { ...f, body: `${f.body}${f.body.trim() ? '\n\n' : ''}View your proposal: ${link}` });
                            toast.success('Proposal added — link in the email, PDF attached');
                          }}
                          className="font-bebas tracking-widest text-[11px] text-forest hover:text-gold transition-colors flex items-center gap-1">
                          <FileText className="w-3 h-3" /> ATTACH PROPOSAL
                        </button>
                        <label className="font-bebas tracking-widest text-[11px] text-forest cursor-pointer hover:text-gold transition-colors flex items-center gap-1">
                          <Paperclip className="w-3 h-3" /> ATTACH FILE
                          <input
                            type="file"
                            multiple
                            className="sr-only"
                            onChange={async e => {
                              const files = Array.from(e.target.files ?? []);
                              const loaded = await Promise.all(files.map(f => new Promise<{ filename: string; content: string; contentType: string }>(resolve => {
                                const reader = new FileReader();
                                reader.onload = () => resolve({ filename: f.name, content: reader.result as string, contentType: f.type || 'application/octet-stream' });
                                reader.readAsDataURL(f);
                              })));
                              setEmailAttachments(prev => [...prev, ...loaded]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        {/* The hidden picker can't say what was chosen: announce it. */}
                        <span className="sr-only" aria-live="polite">
                          {emailAttachments.length > 0 ? `Attached: ${emailAttachments.map(a => a.filename).join(', ')}` : ''}
                        </span>
                      </div>
                    </div>
                    {proposalAttached && (
                      <div className="flex items-center justify-between bg-forest/5 border border-forest/25 px-3 py-1.5 text-xs font-dm mb-1">
                        <span className="truncate text-ink/75 flex items-center gap-1.5"><FileText className="w-3 h-3 text-forest flex-shrink-0" /> Proposal — link in the email + PDF attached</span>
                        <button aria-label="Remove proposal" onClick={() => setProposalAttached(null)} className="text-sage hover:text-tomato ml-2 flex-shrink-0 transition-colors">
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                    {emailAttachments.length > 0 && (
                      <div className="space-y-1">
                        {emailAttachments.map((att, i) => (
                          <div key={i} className="flex items-center justify-between bg-linen border border-gold/20 px-3 py-1.5 text-xs font-dm">
                            <span className="truncate text-ink/70">{att.filename}</span>
                            <button aria-label="Remove attachment" onClick={() => setEmailAttachments(prev => prev.filter((_, j) => j !== i))} className="text-sage hover:text-tomato ml-2 flex-shrink-0 transition-colors">
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {/* Send stays disabled until both are filled: say so, rather than
                      leave a faded button with no reason. */}
                  {(!emailForm.subject || !emailForm.body) && (
                    <p id="compose-send-hint" className="font-dm text-xs text-stone-600 text-right">
                      {!emailForm.subject && !emailForm.body ? "Add a subject and a message to send."
                        : !emailForm.subject ? "Add a subject to send." : "Add a message to send."}
                    </p>
                  )}
                  <div className="flex gap-3 justify-end pt-2">
                    <button onClick={() => { setShowEmailModal(false); setEmailAttachments([]); }}
                      className="border border-border font-bebas tracking-widest text-xs px-5 py-2 text-ink/60 hover:text-ink transition-colors">
                      CANCEL
                    </button>
                    <button
                      onClick={() => sendEmail.mutate({
                        to: selectedLead.email!,
                        toName: `${selectedLead.firstName} ${selectedLead.lastName}`,
                        subject: emailForm.subject,
                        body: emailForm.body,
                        leadId: selectedLead.id,
                        bookingId: (selectedLead as any)._fromBookingId,
                        attachments: emailAttachments.length > 0 ? emailAttachments : undefined,
                        proposalAttach: proposalAttached ?? undefined,
                        inReplyTo: emailThread?.inReplyTo,
                        references: emailThread?.references,
                        signatureId: emailSigId || undefined,
                      })}
                      disabled={sendEmail.isPending || !emailForm.subject || !emailForm.body}
                      aria-describedby={!emailForm.subject || !emailForm.body ? "compose-send-hint" : undefined}
                      className="btn-forest font-bebas tracking-widest text-xs px-5 py-2 text-cream flex items-center gap-2 disabled:opacity-50">
                      <Send className="w-3 h-3" />
                      {sendEmail.isPending ? 'SENDING...' : `SEND EMAIL${emailAttachments.length > 0 ? ` (+${emailAttachments.length})` : ''}`}
                    </button>
                  </div>
                </div>
              </DialogShellContent>
            </DialogShell>
          )}
          {/* end EMAIL MODAL */}

          {/* ── PIPELINE ─────────────────────────────────────────────────────── */}
          {/* The standalone "Pipeline" tab was a worse duplicate of the
              Enquiries board (clicking a card just jumped to Enquiries anyway).
              Removed — the Enquiries tab's kanban view is the single board, and
              the stat tile / QUOTED chip link into it. */}

          {/* ── CALENDAR ─────────────────────────────────────────────────────── */}
          {tab === "calendar" && (
            <div className={`vf-pane flex flex-col ${showCalendarNeeds ? '' : 'h-full overflow-hidden'}`}>
              {/* Page header: an eyebrow, then the period in view as the <h1>
                  (it is also the jump-to-date control). A restricted staff
                  account lands on this tab, so the heading has to be there. */}
              <div className="flex flex-wrap items-end justify-between gap-3 px-3 md:px-8 pt-5 md:pt-7 pb-1 bg-background flex-shrink-0">
                <div className="flex flex-col gap-1.5 min-w-0">
                  <span aria-hidden="true" className="font-sans text-[11px] font-extrabold uppercase tracking-[0.18em] text-muted-foreground">Calendar</span>
                  <h1 className="m-0 font-sans text-[24px] md:text-[30px] font-semibold tracking-[-0.015em] text-foreground leading-tight min-w-0">
                    <span className="sr-only">Calendar, </span>
                    <Popover open={showJumpDate} onOpenChange={setShowJumpDate}>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          title="Click to jump to a different month"
                          className="inline-flex items-center gap-1.5 max-w-full text-left hover:text-primary transition-colors rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                          <span className="truncate">
                            {calendarView === 'week' ? (() => {
                              const dow = (calDate.getDay() + 6) % 7;
                              const ws = new Date(calDate); ws.setDate(calDate.getDate() - dow);
                              const we = new Date(ws); we.setDate(ws.getDate() + 6);
                              return `${ws.toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })} – ${we.toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })}`;
                            })() : calendarView === 'day'
                              ? calDate.toLocaleDateString('en-NZ', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
                              : `${MONTHS[month]} ${year}`}
                          </span>
                          <ChevronDown className={`w-5 h-5 flex-shrink-0 text-muted-foreground transition-transform ${showJumpDate ? 'rotate-180' : ''}`} aria-hidden />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent id="cal-jump-popover" align="start" sideOffset={8} aria-label="Jump to date" className="w-72 bg-card border-[1.5px] border-border rounded-[8px] shadow-lg p-3 font-sans">
                        {/* Year stepper */}
                        <div className="flex items-center justify-between mb-3">
                          <button aria-label="Previous year" onClick={() => setCalDate(new Date(year - 1, month, 1))}
                            className="w-8 h-8 grid place-items-center rounded-[6px] border-[1.5px] border-input hover:border-primary text-foreground"><ChevronLeft className="w-4 h-4" /></button>
                          <span className="text-[16px] font-semibold tabular-nums text-foreground">{year}</span>
                          <button aria-label="Next year" onClick={() => setCalDate(new Date(year + 1, month, 1))}
                            className="w-8 h-8 grid place-items-center rounded-[6px] border-[1.5px] border-input hover:border-primary text-foreground"><ChevronRight className="w-4 h-4" /></button>
                        </div>
                        {/* Month grid */}
                        <div className="grid grid-cols-3 gap-1 mb-3">
                          {MONTHS.map((m, i) => {
                            const isCurrent = i === month;
                            const isThisMonth = i === new Date().getMonth() && year === new Date().getFullYear();
                            return (
                              <button key={m}
                                onClick={() => { setCalDate(new Date(year, i, 1)); setShowJumpDate(false); }}
                                aria-current={isCurrent ? "true" : undefined}
                                className={`text-[13px] font-semibold py-2 rounded-[6px] border-[1.5px] transition-colors ${
                                  isCurrent ? 'bg-primary text-primary-foreground border-primary'
                                  : isThisMonth ? 'border-primary text-primary hover:bg-accent'
                                  : 'border-input text-foreground hover:bg-accent'
                                }`}>{m.slice(0, 3)}</button>
                            );
                          })}
                        </div>
                        {/* Quick actions */}
                        <div className="flex gap-2 pt-2 border-t border-border">
                          <button onClick={() => { navCalendarToday(); setShowJumpDate(false); }}
                            className="flex-1 text-[13px] font-semibold h-8 rounded-[6px] border-[1.5px] border-input text-foreground hover:border-primary">Today</button>
                          <input type="date" aria-label="Jump to date" defaultValue={`${year}-${String(month+1).padStart(2,'0')}-${String(calDate.getDate()).padStart(2,'0')}`}
                            onChange={e => { if (e.target.value) { setCalDate(new Date(e.target.value)); setShowJumpDate(false); } }}
                            className="flex-1 text-[13px] px-2 h-8 rounded-[6px] border-[1.5px] border-input text-foreground focus:outline-none focus:border-primary" />
                        </div>
                        <p className="hidden md:block text-[12px] text-muted-foreground mt-3 leading-snug">
                          Tip: use <kbd className="px-1 border border-border rounded-[3px] bg-background">←</kbd> <kbd className="px-1 border border-border rounded-[3px] bg-background">→</kbd> to navigate, <kbd className="px-1 border border-border rounded-[3px] bg-background">T</kbd> for today, <kbd className="px-1 border border-border rounded-[3px] bg-background">M/W/D/L</kbd> to switch views.
                        </p>
                        {/* Off for speech input and anyone who sets keys off by accident; kept per browser. */}
                        <label className="hidden md:flex items-center gap-2 mt-2 text-[12px] text-foreground cursor-pointer">
                          <input type="checkbox" checked={calShortcutsOn}
                            onChange={e => { setCalShortcutsOn(e.target.checked); writeCalendarShortcutsOn(e.target.checked); }}
                            className="accent-primary w-3.5 h-3.5" />
                          Single-key shortcuts on
                        </label>
                      </PopoverContent>
                    </Popover>
                  </h1>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button onClick={() => setShowPrintWeek(true)}
                    title="Print every event's run sheet for a week, in one PDF"
                    aria-label="Print week: every run sheet for a week"
                    className={calBtn}>
                    <Printer className="w-3.5 h-3.5" aria-hidden /> <span className="hidden sm:inline">Print week</span>
                  </button>
                  {/* Staff are read-only server-side, so hide create. */}
                  {!isStaff && (
                    <button onClick={() => setShowAddLead(true)} className={calBtnPrimary}>
                      <Plus className="w-4 h-4" strokeWidth={2.4} aria-hidden /> <span className="hidden sm:inline">Add enquiry</span><span className="sm:hidden">Add</span>
                    </button>
                  )}
                </div>
              </div>
              {monthBookingsError && (
                <div role="alert" className="mx-3 md:mx-8 mt-3 flex items-center gap-3 rounded-[8px] border-[1.5px] px-3.5 py-2.5"
                  style={{ background: '#fbecea', borderColor: '#f0c7c2', color: '#c0392b' }}>
                  <AlertTriangle className="w-[18px] h-[18px] flex-shrink-0" aria-hidden />
                  <span className="font-sans text-[13px] font-semibold text-foreground flex-1">Couldn't load calendar events.</span>
                  <button onClick={() => refetchMonthBookings()} className={calBtnSmall}>Retry</button>
                </div>
              )}
              {/* Calendar toolbar: navigation, the view switch, filters, legend. */}
              <div className="bg-background flex-shrink-0">
                <div className="flex flex-wrap items-center gap-2.5 px-3 md:px-8 py-3">
                  {/* Desktop prev/next/today */}
                  <div className="hidden md:flex">
                    <button onClick={() => navCalendar(-1)} aria-label="Previous" title="Previous (←)"
                      className={`${calBtn} !px-2.5 !rounded-r-none`}><ChevronLeft className="w-4 h-4" aria-hidden /></button>
                    <button onClick={() => navCalendar(1)} aria-label="Next" title="Next (→)"
                      className={`${calBtn} !px-2.5 !rounded-l-none -ml-[1.5px]`}><ChevronRight className="w-4 h-4" aria-hidden /></button>
                  </div>
                  <button onClick={navCalendarToday} title="Today (T)" className={`${calBtn} hidden! md:inline-flex!`}>Today</button>
                  {/* Desktop view switcher */}
                  <div role="group" aria-label="Calendar view" className="hidden md:flex rounded-[6px] border-[1.5px] border-input bg-card overflow-hidden">
                    {(["month","week","day","list"] as const).map(v => (
                      <button key={v}
                        onClick={() => switchCalendarView(v)} aria-pressed={calendarView === v}
                        className={`font-sans text-[13px] font-semibold px-3.5 h-[35px] capitalize transition-colors ${
                          calendarView === v ? 'bg-primary text-primary-foreground forced-colors:[forced-color-adjust:none] forced-colors:bg-[Highlight]! forced-colors:text-[HighlightText]!' : 'text-foreground hover:bg-accent'
                        }`}>{v}</button>
                    ))}
                  </div>
                  <span aria-hidden className="hidden md:block w-[1.5px] h-6 bg-input mx-1" />
                  <button onClick={() => setShowCancelledOnCal(v => !v)} aria-pressed={showCancelledOnCal}
                    aria-label={showCancelledOnCal ? "Hide cancelled events" : "Show cancelled events"}
                    title="Cancelled events are hidden from the calendar. Show them to find one to restore."
                    className={calPill(showCancelledOnCal)}>
                    <span aria-hidden="true">{showCancelledOnCal ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}</span>
                    <span className="hidden sm:inline">{showCancelledOnCal ? "Showing cancelled" : "Show cancelled"}</span>
                  </button>
                  <button onClick={toggleCalendarNeeds}
                    aria-pressed={showCalendarNeeds}
                    title={showCalendarNeeds ? "Hide the 'Needs you today' panel below the calendar" : "Show the 'Needs you today' panel below the calendar"}
                    className={calPill(showCalendarNeeds)}>
                    <Bell className="w-3.5 h-3.5" aria-hidden /> <span className="hidden sm:inline">Needs you today</span>
                  </button>
                  <button onClick={() => setTab('enquiries')} className={`${calPill(false)} hidden! sm:inline-flex!`} title="Go to enquiries list">
                    <List className="w-3.5 h-3.5" aria-hidden /> Enquiries
                  </button>
                  <SpaceAvailability />
                  {/* min-w-0: when the legend is wider than what's left of the
                      row it takes a row of its own and is never wider than
                      the pane (which clips), whatever the screen. */}
                  <div className="w-full min-w-0 lg:w-auto lg:ml-auto">
                    <CalendarLegend statuses={calLegendStatuses} spaces={calLegendSpaces} />
                  </div>
                </div>
                {/* Mobile: big tap-friendly nav controls */}
                <div className="md:hidden flex items-center gap-2 px-3 pb-3">
                  <button onClick={() => navCalendar(-1)} aria-label="Previous"
                    className={`${calBtn} flex-1 !h-11`}><ChevronLeft className="w-5 h-5" aria-hidden /></button>
                  <button onClick={navCalendarToday}
                    className={`${calBtn} flex-1 !h-11`}>Today</button>
                  <button onClick={() => navCalendar(1)} aria-label="Next"
                    className={`${calBtn} flex-1 !h-11`}><ChevronRight className="w-5 h-5" aria-hidden /></button>
                </div>
                {/* Mobile: view switcher full-width */}
                <div role="group" aria-label="Calendar view" className="md:hidden grid grid-cols-4 mx-3 mb-3 rounded-[6px] border-[1.5px] border-input bg-card overflow-hidden">
                  {(["month","week","day","list"] as const).map(v => (
                    <button key={v}
                      onClick={() => switchCalendarView(v)} aria-pressed={calendarView === v}
                      className={`font-sans text-[13px] font-semibold h-10 capitalize transition-colors ${
                        calendarView === v ? 'bg-primary text-primary-foreground forced-colors:[forced-color-adjust:none] forced-colors:bg-[Highlight]! forced-colors:text-[HighlightText]!' : 'text-foreground hover:bg-accent'
                      }`}>{v}</button>
                  ))}
                </div>
              </div>
              {/* Swipe-enabled views wrapper (mobile gestures, desktop unaffected) */}
              <div className={`vf-pane-scroll flex flex-col ${showCalendarNeeds ? '' : 'flex-1 overflow-hidden'}`} onTouchStart={onCalTouchStart} onTouchEnd={onCalTouchEnd}>

              {/* Month View — desktop grid, with the selected day beside it */}
              {calendarView === "month" && (() => {
                // Build weeks array (Mon-Sun)
                const firstDayOfMonth = new Date(year, month, 1).getDay(); // 0=Sun
                const mondayOffset = (firstDayOfMonth + 6) % 7; // offset from Monday
                const totalCells = Math.ceil((mondayOffset + daysInMonth) / 7) * 7;
                const nextYear = adjNextMonthDate.getFullYear();
                const nextMonth = adjNextMonthDate.getMonth();
                const adjBookedLeadIds = new Set((adjMonthBookings ?? []).filter(Boolean).map((b: any) => b.leadId).filter(Boolean));
                // Each cell: { day, isOverflow } — overflow = belongs to next month
                const cells = Array.from({ length: totalCells }, (_, i) => {
                  const dayNum = i - mondayOffset + 1;
                  if (dayNum >= 1 && dayNum <= daysInMonth) return { day: dayNum, isOverflow: false };
                  if (dayNum > daysInMonth) return { day: dayNum - daysInMonth, isOverflow: true };
                  return null; // leading blank (prev month)
                });
                const weeks = [];
                for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
                // The one day in the Tab order (see onMonthGridKeyDown). It is
                // also the selected day the side panel shows.
                const shownDays = cells.filter(Boolean).map(c => {
                  const y = c!.isOverflow ? nextYear : year, m = c!.isOverflow ? nextMonth : month;
                  return `${y}-${String(m + 1).padStart(2, '0')}-${String(c!.day).padStart(2, '0')}`;
                });
                const todayYmd = ymdLocalD(new Date());
                const activeDay = monthFocusDay && shownDays.includes(monthFocusDay) ? monthFocusDay : monthGridDefaultDay(year, month, todayYmd);
                const eventsOn = (day: number, isOverflow: boolean) => ({
                  dayBookings: isOverflow
                    ? (adjMonthBookings ?? []).filter(Boolean).filter((b: any) => new Date(b.eventDate).getDate() === day)
                    : (monthBookings ?? []).filter(Boolean).filter((b: any) => new Date(b.eventDate).getDate() === day),
                  dayLeads: isOverflow
                    ? (adjMonthLeadEvents ?? []).filter(Boolean).filter((l: any) => new Date(l.eventDate).getDate() === day && !adjBookedLeadIds.has(l.id) && l.status !== 'lost')
                    : (monthLeadEvents ?? []).filter(Boolean).filter((l: any) => new Date(l.eventDate).getDate() === day && !bookedLeadIds.has(l.id) && l.status !== 'lost'),
                });
                // One signal per event: the colour says what it means (legend).
                const signalOf = calSignalOf;
                const sortedEvents = (dayBookings: any[], dayLeads: any[]) => [
                  ...dayBookings.map((b: any) => ({ ...b, _kind: 'booking' as const })),
                  ...dayLeads.map((l: any) => ({ ...l, _kind: 'lead' as const })),
                ].sort((a: any, z: any) => String(a.startTime ?? a.eventTime ?? '').localeCompare(String(z.startTime ?? z.eventTime ?? '')));

                // ── Selected-day panel data ──
                const [selY, selM, selD] = activeDay.split('-').map(Number);
                const selOverflow = !(selY === year && selM - 1 === month);
                const selSet = eventsOn(selD, selOverflow);
                const selEvents: CalDayEvent[] = sortedEvents(selSet.dayBookings, selSet.dayLeads).map((ev: any) => {
                  const isLead = ev._kind === 'lead';
                  const t = ev.startTime ?? ev.eventTime ?? null;
                  return { ev, isLead, sig: signalOf(ev, isLead), time: t ? (hhmmLabel(String(t)) || String(t)) : null };
                });
                // Clashes on that day, from the same double-booking check the
                // Overview uses (staff can't load it; they get the flag alone).
                const selClashes: CalDayClash[] = (doubleBookings ?? [])
                  .filter(pair => ymdLocalD(new Date(pair.eventDate)) === activeDay)
                  .map(pair => ({ key: pair.key, spaceName: pair.spaceName, summary: pair.summary, aName: pair.a.name, bName: pair.b?.name ?? null, bookingId: pair.a.bookingId }));
                const selFlagged = selSet.dayBookings.filter((b: any) => b.clashFlaggedAt && b.status !== 'cancelled').length;
                const selDate = new Date(selY, selM - 1, selD);
                return (
              <div className={`hidden md:flex items-start gap-5 px-3 md:px-8 pt-1 pb-6 ${calFill}`}>
              <div ref={monthGridRef} role="grid" aria-label={new Date(year, month, 1).toLocaleDateString('en-NZ', { month: 'long', year: 'numeric' })} onKeyDown={onMonthGridKeyDown}
                className="flex-1 min-w-0 rounded-[8px] border-[1.5px] border-border bg-card overflow-hidden" style={{ minHeight: '600px' }}>
                {/* Day headers, Mon to Sun */}
                <div role="row" className="grid grid-cols-7 border-b-[1.5px] border-input">
                  {["MON","TUE","WED","THU","FRI","SAT","SUN"].map((d, i) => (
                    <div key={d} role="columnheader" aria-label={["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"][i]}
                      className="px-2 py-2 font-sans text-[11px] font-extrabold uppercase tracking-[0.16em] text-muted-foreground border-r-[1.5px] border-[#ececed] last:border-r-0">{d}</div>
                  ))}
                </div>
                {weeks.map((week, wi) => (
                    <div key={wi} role="row" className="grid grid-cols-7 border-b-[1.5px] border-[#ececed] last:border-b-0 min-h-[96px] sm:min-h-[118px]">
                      {week.map((cell, di) => {
                        if (!cell) return <div key={di} role="gridcell" className="border-r-[1.5px] border-[#ececed] last:border-r-0 bg-[#fafafb]" />;
                        const { day, isOverflow } = cell;
                        const cellYear = isOverflow ? nextYear : year;
                        const cellMonth = isOverflow ? nextMonth : month;
                        const isToday = new Date().getDate() === day && new Date().getMonth() === cellMonth && new Date().getFullYear() === cellYear;
                        const isWeekend = di >= 5;
                        const { dayBookings, dayLeads } = eventsOn(day, isOverflow);
                        const dateStr = `${cellYear}-${String(cellMonth+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
                        const isActive = dateStr === activeDay;
                        // Controls inside a day are only in the Tab order on the focused day.
                        const innerTab = isActive ? 0 : -1;
                        const cellLabel = monthCellLabel({
                          ymd: dateStr, isToday, title: dayTitles.get(dateStr),
                          events: [
                            ...dayBookings.map((b: any) => ({ name: [b.firstName, b.lastName].filter(Boolean).join(' '), status: statusWords(getStatusInfo(b.status).label) })),
                            ...dayLeads.map((l: any) => ({ name: [l.firstName, l.lastName].filter(Boolean).join(' '), status: statusWords(getStatusInfo(l.status).label) })),
                          ],
                        });
                        const dragOver = dragOverDate === dateStr;
                        return (
                          <div key={di}
                            role="gridcell"
                            data-day={dateStr}
                            tabIndex={isActive ? 0 : -1}
                            aria-label={cellLabel}
                            aria-current={isToday ? "date" : undefined}
                            aria-selected={isActive}
                            onFocus={() => setMonthFocusDay(dateStr)}
                            // A click on the day's background doesn't take focus (only
                            // its buttons do), but it does select the day for the panel.
                            onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('button, a')) e.preventDefault(); }}
                            onClick={() => setMonthFocusDay(dateStr)}
                            className="group focus-visible:!outline-offset-[-2px] border-r-[1.5px] border-[#ececed] last:border-r-0 p-1.5 flex flex-col gap-1 min-w-0 cursor-default"
                            style={{
                              background: dragOver ? 'rgba(47,84,136,0.10)' : isToday ? 'var(--accent)' : isWeekend || isOverflow ? '#fafafb' : 'var(--card)',
                              boxShadow: isActive ? 'inset 0 0 0 2px var(--primary)' : dragOver ? 'inset 0 0 0 2px rgba(47,84,136,0.4)' : undefined,
                            }}
                            onDragOver={!isOverflow ? (e) => { e.preventDefault(); setDragOverDate(dateStr); } : undefined}
                            onDragLeave={!isOverflow ? () => setDragOverDate(prev => prev === dateStr ? null : prev) : undefined}
                            onDrop={!isOverflow ? (e) => {
                              e.preventDefault(); setDragOverDate(null);
                              try { const data = JSON.parse(e.dataTransfer.getData('application/json')); handleEventDrop(data, dateStr); } catch {}
                            } : undefined}>
                            <div className="flex items-center justify-between">
                            <span aria-hidden={isOverflow ? true : undefined}
                              className={`w-6 h-6 rounded-full inline-flex items-center justify-center font-sans text-[12.5px] font-bold tabular-nums leading-none ${
                              isToday ? 'vf-today bg-primary text-primary-foreground' : isOverflow ? 'text-muted-foreground' : 'text-foreground'
                            }`}>{day}</span>
                            {editDayTitle && !isOverflow && !dayTitles.get(dateStr) && (
                              <DayTitleAddButton tabIndex={innerTab} dateLabel={new Date(cellYear, cellMonth, day).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })} onClick={() => editDayTitle(dateStr)} />
                            )}
                            </div>
                            <DayTitleText tabIndex={innerTab} title={dayTitles.get(dateStr)} onEdit={editDayTitle ? () => editDayTitle(dateStr) : undefined} className="mb-0.5" />
                            {/* Event chips — bookings + live enquiries, sorted by start
                                time. At most MONTH_CHIP_CAP one-line chips, each a single
                                status dot + name (red-tinted when double-booked); the rest
                                collapse into "+N more" that opens the Day view. */}
                            {(() => {
                              const MONTH_CHIP_CAP = 3;
                              const dayEvents = sortedEvents(dayBookings, dayLeads);
                              const shown = dayEvents.slice(0, MONTH_CHIP_CAP);
                              const extra = dayEvents.length - shown.length;
                              return (
                                <>
                                  {shown.map((ev: any) => {
                                    const isLead = ev._kind === 'lead';
                                    const isHold = isLead && holdState(ev) === 'held';
                                    const time = ev.startTime ?? ev.eventTime ?? null;
                                    const sig = signalOf(ev, isLead);
                                    const statusText = statusWords(getStatusInfo(ev.status).label);
                                    return (
                                      <div key={`${ev._kind}-${ev.id}`} className="relative group/card w-full min-w-0">
                                        <button
                                          tabIndex={innerTab}
                                          draggable
                                          onDragStart={(e) => { e.dataTransfer.setData('application/json', JSON.stringify({ id: ev.id, type: ev._kind, eventDate: ev.eventDate })); e.dataTransfer.effectAllowed = 'move'; }}
                                          onClick={() => isLead ? openEventDrawer({ ...ev, _isLead: true }) : setSelectedBooking(ev)}
                                          style={calChipStyle(sig, firstSpaceColor(ev.spaceName))}
                                          className={`w-full text-left rounded-[4px] border-[1.5px] font-sans hover:border-primary transition-colors cursor-move h-6 px-1.5 flex items-center gap-1.5 min-w-0 ${ev.status === 'cancelled' ? 'line-through' : ''}`}
                                          title={`${isHold ? `HOLD until ${fmtHoldDay(ev.holdUntil)} — ` : ''}${!isLead && ev.clashFlaggedAt ? 'DOUBLE-BOOKED — ' : ''}${ev.firstName} ${ev.lastName ?? ''} — ${ev.eventType ?? (isLead ? 'Enquiry' : 'Event')}${ev.guestCount ? ` — ${ev.guestCount} guests` : ''}${ev.spaceName ? ` — ${ev.spaceName}` : ''}${time ? ` — ${time}` : ''} (${getStatusInfo(ev.status).label})`}>
                                          {/* The status's shape in its colour (a warning sign when red), so
                                              it isn't colour alone; a held date's chip is also dashed. */}
                                          <CalMark sig={sig} />
                                          {time && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground leading-none">{time}</span>}
                                          <span className="truncate font-semibold text-[11.5px] leading-none">{[ev.firstName, ev.lastName].filter(Boolean).join(' ')}</span>
                                          <span className="sr-only">{`, ${sig.label}${sig.label !== statusText ? ` (${statusText})` : ''}${!isLead && ev.clashFlaggedAt && sig.label !== 'Double-booked' ? ', double-booked' : ''}${isHold && sig.label !== 'On hold' ? ', date on hold' : ''}, ${ev.eventType ?? (isLead ? 'Enquiry' : 'Event')}${ev.guestCount ? `, ${ev.guestCount} guests` : ''}${ev.spaceName ? `, ${ev.spaceName}` : ''}, ${friendlyDay(dateStr)}`}</span>
                                        </button>
                                      </div>
                                    );
                                  })}
                                  {extra > 0 && (
                                    <button
                                      tabIndex={innerTab}
                                      onClick={() => { setCalDate(new Date(cellYear, cellMonth, day)); setCalendarView('day'); }}
                                      className="w-full text-left font-sans font-semibold text-[12px] text-primary hover:underline px-1.5 h-6 flex items-center"
                                      title={`View all ${dayEvents.length} events on this day`}>
                                      +{extra} more
                                    </button>
                                  )}
                                </>
                              );
                            })()}
                            {/* Walkthroughs booked from the enquiry form — a quiet
                                dashed chip, so they read as appointments, not events. */}
                            {!isOverflow && (monthWalkthroughs ?? []).filter((w: any) => w.walkthroughAt && new Date(w.walkthroughAt).getDate() === day).map((w: any) => (
                              <button key={`wt-${w.id}`}
                                tabIndex={innerTab}
                                onClick={() => { const l = (allLeads ?? []).find((x: any) => x?.id === w.id); if (l) openEventDrawer({ ...l, _isLead: true }); }}
                                className="w-full text-left rounded-[4px] h-6 px-1.5 flex items-center gap-1.5 border-[1.5px] border-dashed border-input bg-card text-foreground hover:border-primary transition-colors min-w-0"
                                title={`Walkthrough — ${w.firstName} ${w.lastName ?? ''} — ${w.walkthroughSlot ?? ''}`}>
                                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground leading-none">{new Date(w.walkthroughAt).toLocaleTimeString('en-NZ', { hour: 'numeric', minute: '2-digit' }).replace(' ', '')}</span>
                                <span className="truncate font-semibold text-[11.5px] leading-none">Walkthrough · {w.firstName} {w.lastName ? w.lastName[0] + '.' : ''}</span>
                              </button>
                            ))}
                            {/* Add enquiry on this day — opens the dated quick-create
                                form (a plus, not a pencil), so a date-first click
                                lands on a manual form for the day you picked rather
                                than the paste-an-email modal. */}
                            {!isOverflow && (
                              <button
                                tabIndex={innerTab}
                                onClick={() => setQuickCreateDate(dateStr)}
                                aria-label={`Add enquiry on ${friendlyDay(dateStr)}`}
                                className="self-start mt-auto text-primary/70 hover:text-primary transition-all w-11 h-11 -ml-2 -mb-2 inline-flex items-center justify-center pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-visible:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                                title="Add enquiry on this day">
                                <Plus className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                ))}
              </div>
              {/* The selected day: its bookings, any clash, a way into each one. */}
              <div className="hidden lg:block w-[300px] flex-shrink-0 sticky top-0">
                <CalendarDayPanel
                  dayLabel={selDate.toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'long' })}
                  isToday={activeDay === todayYmd}
                  events={selEvents}
                  clashes={selClashes}
                  flaggedOnly={selFlagged}
                  onOpen={(e) => e.isLead ? openEventDrawer({ ...e.ev, _isLead: true }) : setSelectedBooking(e.ev)}
                  onResolve={!isStaff ? (id) => resolveClash.mutate({ id }) : undefined}
                  resolvingId={resolveClash.isPending ? (resolveClash.variables?.id ?? null) : null}
                  onDayView={() => { setCalDate(selDate); setCalendarView('day'); }}
                  onAdd={!isStaff && !selOverflow ? () => setQuickCreateDate(activeDay) : undefined}
                />
              </div>
              </div>
                );
              })()}
              {/* Month View — mobile agenda (grouped by day, only days with events) */}
              {calendarView === "month" && (
                <div className={`md:hidden ${calFill} p-3 space-y-3`}>
                  {(() => {
                    const allEvents = [
                      ...((monthBookings ?? []).filter(Boolean) as any[]).map((b: any) => ({ ...b, _kind: 'booking' as const })),
                      ...((monthLeadEvents ?? []).filter(Boolean) as any[]).filter((l: any) => !bookedLeadIds.has(l.id) && l.status !== 'lost').map((l: any) => ({ ...l, _kind: 'lead' as const })),
                    ].filter(e => e.eventDate)
                      .sort((a: any, b: any) => new Date(a.eventDate).getTime() - new Date(b.eventDate).getTime());
                    const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
                    const titledDays = Array.from(dayTitles.keys()).filter(k => k.startsWith(monthPrefix));
                    if (allEvents.length === 0 && titledDays.length === 0) {
                      return (
                        <div className="rounded-[8px] border-[1.5px] border-dashed border-input p-8 text-center bg-card">
                          <Calendar className="w-8 h-8 text-muted-foreground/50 mx-auto mb-2" aria-hidden />
                          <p className="font-sans text-[14px] text-muted-foreground m-0">No events in {MONTHS[month]}</p>
                          <button onClick={() => setShowAddLead(true)} className={`${calBtn} mt-3`}><Plus className="w-3.5 h-3.5" aria-hidden /> Add enquiry</button>
                        </div>
                      );
                    }
                    // Group by yyyy-mm-dd
                    const grouped: Record<string, any[]> = {};
                    allEvents.forEach((e: any) => {
                      const d = new Date(e.eventDate);
                      const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
                      (grouped[key] ||= []).push(e);
                    });
                    // A titled day shows even with no events on it.
                    titledDays.forEach(k => { grouped[k] ||= []; });
                    const todayKey = (() => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,'0')}-${String(t.getDate()).padStart(2,'0')}`; })();
                    const days = Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b));
                    // In the current month, days before today fold behind one button.
                    const isCurrentMonth = todayKey.startsWith(monthPrefix);
                    const pastDays = isCurrentMonth ? days.filter(([k]) => k < todayKey) : [];
                    const pastEvents = pastDays.reduce((n, [, evs]) => n + evs.length, 0);
                    const visibleDays = pastDays.length && !showPastAgenda ? days.filter(([k]) => k >= todayKey) : days;
                    const pastToggle = pastDays.length > 0 ? (
                      <button key="past-toggle" type="button" onClick={() => setShowPastAgenda(v => !v)}
                        className="w-full min-h-[44px] rounded-[8px] font-sans text-[13px] font-semibold text-primary border-[1.5px] border-dashed border-input bg-card hover:border-primary">
                        {showPastAgenda ? 'Hide earlier days' : `Show ${pastDays.length} earlier day${pastDays.length !== 1 ? 's' : ''} · ${pastEvents} event${pastEvents !== 1 ? 's' : ''}`}
                      </button>
                    ) : null;
                    if (visibleDays.length === 0) return [pastToggle, (
                      <p key="none-ahead" className="font-sans text-[14px] text-muted-foreground text-center py-6 m-0">Nothing else on this month.</p>
                    )];
                    return [pastToggle, ...visibleDays.map(([key, events]) => {
                      const d = new Date(key + 'T00:00:00');
                      const isToday = key === todayKey;
                      return (
                        <div key={key} className="bg-card rounded-[8px] border-[1.5px] border-border overflow-hidden">
                          <div className="px-3.5 py-2 border-b-[1.5px] border-[#ececed] flex items-center justify-between"
                            style={isToday ? { background: 'var(--accent)' } : undefined}>
                            <div className={`font-sans text-[12px] uppercase tracking-[0.06em] ${isToday ? 'font-extrabold text-primary' : 'font-bold text-muted-foreground'}`}>
                              {d.toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' })}
                              {isToday && <span> · Today</span>}
                            </div>
                            <div className="font-sans text-[12px] text-muted-foreground tabular-nums">{events.length} event{events.length !== 1 ? 's' : ''}</div>
                          </div>
                          {dayTitles.get(key) && (
                            <div className="px-3 pt-1.5 pb-1"><DayTitleText title={dayTitles.get(key)} onEdit={editDayTitle ? () => editDayTitle(key) : undefined} className="!text-xs" /></div>
                          )}
                          <div className="divide-y-[1.5px] divide-[#ececed]">
                            {events.map((e: any) => (
                              <button key={`${e._kind}-${e.id}`}
                                onClick={() => e._kind === 'booking' ? setSelectedBooking(e) : openEventDrawer({ ...e, _isLead: true })}
                                className="w-full flex flex-col gap-1 px-3.5 py-3 text-left hover:bg-accent/40 active:bg-accent/60 transition-colors"
                                style={calSignalOf(e, e._kind === 'lead').red ? { background: CAL_TONE.red.bg } : undefined}>
                                <span className="flex items-baseline justify-between gap-2 min-w-0">
                                  <span className="font-sans font-semibold text-[15px] text-foreground truncate">{e.firstName} {e.lastName}</span>
                                  {e.guestCount ? <span className="font-sans text-[13px] font-semibold tabular-nums text-foreground flex-shrink-0">{e.guestCount}<span className="sr-only"> guests</span></span> : null}
                                </span>
                                <span className="font-sans text-[12px] text-muted-foreground truncate">
                                  {e.eventType ?? (e._kind === 'lead' ? 'Enquiry' : 'Event')}
                                  {fmtEventTime(e.eventDate) && ` · ${fmtEventTime(e.eventDate)}`}
                                  {e.spaceName ? ` · ${e.spaceName}` : ''}
                                </span>
                                {(() => {
                                  const isLead = e._kind === 'lead';
                                  const sig = calSignalOf(e, isLead);
                                  return <CalSig sig={sig}>{calWords(e, sig, isLead && holdState(e) === 'held')}</CalSig>;
                                })()}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })];
                  })()}
                </div>
              )}

              {/* List View */}
              {calendarView === "list" && (
              <div className={`${calFill} px-3 md:px-8 pt-1 pb-6`}>
                <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
                  <h2 className="m-0 font-sans text-[12px] font-extrabold uppercase tracking-[0.2em] text-primary">All enquiries — {MONTHS[month]} {year}</h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => setShowWeeklyModal(true)}
                      className="h-8 px-3 text-xs font-bebas tracking-widest rounded-lg border border-forest/40 bg-forest/5 text-forest hover:bg-forest/10 flex items-center gap-1.5 transition-colors"
                      title="Email this week's runsheets to staff"
                    >
                      <Mail className="w-3 h-3" /> SEND WEEK TO STAFF
                    </button>
                    <button
                      onClick={() => setShowPrintWeek(true)}
                      className="h-8 px-3 text-xs font-bebas tracking-widest rounded-lg border border-forest/40 bg-forest/5 text-forest hover:bg-forest/10 flex items-center gap-1.5 transition-colors"
                      title="Print every event's run sheet for a week, in one PDF"
                    >
                      <Printer className="w-3 h-3" /> PRINT WEEK
                    </button>
                    {/* Upcoming-only toggle */}
                    <button
                      onClick={() => setEventTablePrefs({ upcomingOnly: !eventTablePrefs.upcomingOnly })}
                      aria-pressed={eventTablePrefs.upcomingOnly}
                      className={`h-8 px-3 text-xs font-inter rounded-lg border flex items-center gap-1.5 transition-colors ${eventTablePrefs.upcomingOnly ? "border-sage-green bg-sage-green/10 text-sage-dark font-semibold" : "border-gray-200 bg-white text-gray-500 hover:bg-gray-50"}`}
                      title="Show only upcoming events (today and future)"
                    >
                      Upcoming
                    </button>
                    {/* Status filter dropdown */}
                    <div className="relative" ref={eventStatusFilterRef}>
                      <button
                        type="button"
                        onClick={() => setEventStatusFilterOpen(o => !o)}
                        aria-expanded={eventStatusFilterOpen} aria-controls="calendar-list-status-filter"
                        className={`h-8 px-3 text-xs font-inter rounded-lg border flex items-center gap-1.5 transition-colors ${eventTablePrefs.hideStatuses.length > 0 ? "border-sage-green bg-sage-green/10 text-sage-dark" : "border-gray-200 bg-white text-gray-500 hover:bg-gray-50"}`}
                        title="Filter by status"
                      >
                        <SlidersHorizontal className="w-3 h-3" />
                        Status
                        {eventTablePrefs.hideStatuses.length > 0 && (
                          <span className="bg-sage-green text-white text-[11px] font-bold rounded-full w-4 h-4 flex items-center justify-center leading-none">
                            {eventTablePrefs.hideStatuses.length}
                          </span>
                        )}
                        <ChevronDown className="w-3 h-3 opacity-60" />
                      </button>
                      {eventStatusFilterOpen && (
                        <div id="calendar-list-status-filter" role="group" aria-label="Hide statuses" className="absolute right-0 z-50 mt-1 w-56 bg-white border border-gray-200 rounded-lg shadow-lg p-1.5 max-h-[60vh] overflow-y-auto">
                          <div className="flex items-center justify-between px-2 py-1 border-b border-gray-100 mb-1">
                            <span className="font-bebas tracking-widest text-[11px] text-ink/65">HIDE STATUSES</span>
                            {eventTablePrefs.hideStatuses.length > 0 && (
                              <button
                                onClick={() => setEventTablePrefs({ hideStatuses: [] })}
                                className="text-[12px] font-dm text-forest hover:underline">
                                SHOW ALL
                              </button>
                            )}
                          </div>
                          {[...pipelineStages, ...(["confirmed","tentative","cancelled","finished"].filter(k => !pipelineStages.find(s => s.key === k)).map(k => ({ key: k, label: k.charAt(0).toUpperCase() + k.slice(1) })))].map(s => (
                            <label key={s.key} className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-linen/40 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={eventTablePrefs.hideStatuses.includes(s.key)}
                                onChange={() => setEventTablePrefs({
                                  hideStatuses: eventTablePrefs.hideStatuses.includes(s.key)
                                    ? eventTablePrefs.hideStatuses.filter(k => k !== s.key)
                                    : [...eventTablePrefs.hideStatuses, s.key]
                                })}
                                className="cursor-pointer"
                              />
                              <span className="text-xs font-inter text-ink">{s.label}</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                    <Select value={eventSortBy} onValueChange={(v: any) => setEventTablePrefs({ sortBy: v })}>
                      <SelectTrigger aria-label="Sort events by" className="h-8 text-xs font-inter border-gray-200 rounded-lg w-36">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="event_date" className="font-inter text-xs">Event Date</SelectItem>
                        <SelectItem value="date_booked" className="font-inter text-xs">Date Booked</SelectItem>
                        <SelectItem value="status" className="font-inter text-xs">Status</SelectItem>
                      </SelectContent>
                    </Select>
                    <button
                      onClick={() => setEventTablePrefs({ sortDir: eventSortDir === 'asc' ? 'desc' : 'asc' })}
                      aria-label={eventSortDir === 'asc' ? 'Sorted ascending: sort descending' : 'Sorted descending: sort ascending'}
                      className="h-8 w-8 flex items-center justify-center border border-gray-200 rounded-lg bg-white hover:bg-gray-50 transition-colors"
                      title={eventSortDir === 'asc' ? 'Ascending' : 'Descending'}
                    >
                      <ArrowUpDown className="w-3.5 h-3.5 text-gray-500" />
                    </button>
                    <button
                      onClick={() => {
                        const rows = [
                          ...(monthBookings ?? []).filter(Boolean).map((b: any) => ({ ...b, _type: 'booking' })),
                          ...(monthLeadEvents ?? []).filter(Boolean).filter((l: any) => !bookedLeadIds.has(l.id)).map((l: any) => ({ ...l, _type: 'lead' })),
                        ].sort((a: any, b: any) => new Date(a.eventDate).getTime() - new Date(b.eventDate).getTime());
                        const header = ['Type','First Name','Last Name','Email','Phone','Event Type','Event Date','Guests','Status','Company','Space','Notes','Created','Ad Source','Click ID','UTM Campaign'];
                        const csvRows = [header, ...rows.map((r: any) => {
                          const attribution = adAttribution(r);
                          const clickId = r.gclid || r.gbraid || r.wbraid || r.fbclid || '';
                          return [
                            r._type === 'booking' ? 'Booking' : 'Enquiry',
                            r.firstName ?? '',
                            r.lastName ?? '',
                            r.email ?? '',
                            r.phone ?? '',
                            r.eventType ?? '',
                            r.eventDate ? new Date(r.eventDate).toLocaleDateString('en-NZ') : '',
                            r.guestCount ?? '',
                            r.status ?? '',
                            r.company ?? '',
                            r.space ?? '',
                            (r.notes ?? r.message ?? '').replace(/[\r\n,]/g, ' '),
                            r.createdAt ? new Date(r.createdAt).toLocaleDateString('en-NZ') : '',
                            attribution?.label ?? '',
                            clickId,
                            r.utmCampaign ?? '',
                          ];
                        })];
                        const csv = csvRows.map(row => row.map((c: any) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
                        const blob = new Blob([csv], { type: 'text/csv' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `VenueFlow-Events-${MONTHS[month]}-${year}.csv`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="h-8 w-8 flex items-center justify-center border border-gray-200 rounded-lg bg-white hover:bg-gray-50 transition-colors"
                      title="Export to CSV"
                    >
                      <Download className="w-3.5 h-3.5 text-gray-500" />
                    </button>
                    <button onClick={openAddEnquiry} className="flex items-center gap-1.5 font-inter text-xs font-semibold px-3 py-1.5 bg-sage-green text-white rounded-lg hover:bg-sage-dark transition-colors">
                      <Plus className="w-3.5 h-3.5" /> Add enquiry
                    </button>
                  </div>
                </div>
                {(monthBookings ?? []).filter(Boolean).length === 0 && (monthLeadEvents ?? []).filter(Boolean).length === 0 ? (
                  <div className="border border-dashed border-sage-green/20 rounded-xl p-8 text-center">
                    <Calendar className="w-10 h-10 text-sage-green/30 mx-auto mb-3" />
                    <p className="font-inter text-sm text-gray-600">No events this month</p>
                    <button onClick={openAddEnquiry} className="mt-3 font-inter text-xs font-semibold px-4 py-2 bg-sage-green text-white rounded-lg hover:bg-sage-dark transition-colors">Add enquiry</button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {/* Filtered-empty hint (data exists but filters hide everything) */}
                    {(() => {
                      const todayStart = new Date(); todayStart.setHours(0,0,0,0);
                      const all = [
                        ...(monthBookings ?? []).filter(Boolean).map((b: any) => ({ ...b, _type: 'booking' })),
                        ...(monthLeadEvents ?? []).filter(Boolean).filter((l: any) => !bookedLeadIds.has(l.id)).map((l: any) => ({ ...l, _type: 'lead' })),
                      ];
                      const filtered = all
                        .filter((item: any) => !eventTablePrefs.hideStatuses.includes(item.status))
                        .filter((item: any) => !eventTablePrefs.upcomingOnly || new Date(item.eventDate) >= todayStart);
                      if (all.length > 0 && filtered.length === 0) {
                        return (
                          <div className="border border-dashed border-sage-green/20 rounded-xl p-8 text-center">
                            <SlidersHorizontal className="w-8 h-8 text-sage-green/30 mx-auto mb-3" />
                            <p className="font-inter text-sm text-gray-600">No events match your current filters</p>
                            <button
                              onClick={() => setEventTablePrefs({ ...DEFAULT_EVENT_TABLE_PREFS, hideStatuses: [] })}
                              className="mt-3 font-inter text-xs font-semibold px-4 py-2 border border-sage-green text-sage-dark rounded-lg hover:bg-sage-green/10 transition-colors"
                            >
                              Clear Filters
                            </button>
                          </div>
                        );
                      }
                      return null;
                    })()}
                    {(() => {
                      const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
                      const list = [
                        ...(monthBookings ?? []).filter(Boolean).map((b: any) => ({ ...b, _type: 'booking' })),
                        ...(monthLeadEvents ?? []).filter(Boolean).filter((l: any) => !bookedLeadIds.has(l.id)).map((l: any) => ({ ...l, _type: 'lead' })),
                      ]
                        // status hide filter — normalise "confirmed" → "confirmed" (bookings) as-is
                        .filter((item: any) => !eventTablePrefs.hideStatuses.includes(item.status))
                        // upcoming only filter
                        .filter((item: any) => !eventTablePrefs.upcomingOnly || new Date(item.eventDate) >= todayStart)
                        .sort((a: any, b: any) => {
                          let cmp = 0;
                          if (eventSortBy === 'event_date') {
                            cmp = new Date(a.eventDate).getTime() - new Date(b.eventDate).getTime();
                          } else if (eventSortBy === 'date_booked') {
                            cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
                          } else if (eventSortBy === 'status') {
                            const ord = ['confirmed','booked','tentative','proposal_sent','negotiating','contacted','new','lost','cancelled'];
                            cmp = (ord.indexOf(a.status) ?? 99) - (ord.indexOf(b.status) ?? 99);
                          }
                          return eventSortDir === 'asc' ? cmp : -cmp;
                        });
                      if (list.length === 0) return null;
                      const GRID = '1.6fr 1.3fr 1.4fr 0.6fr 1.1fr auto';
                      return (
                        <>
                          {/* Column header — desktop only */}
                          <div className="hidden lg:grid items-center gap-3 px-4 pb-1" style={{ gridTemplateColumns: GRID }}>
                            <span className="font-bebas tracking-widest text-[11px] text-ink/60">NAME</span>
                            <span className="font-bebas tracking-widest text-[11px] text-ink/60">EVENT TYPE</span>
                            <span className="font-bebas tracking-widest text-[11px] text-ink/60">EVENT DATE</span>
                            <span className="font-bebas tracking-widest text-[11px] text-ink/60">GUESTS</span>
                            <span className="font-bebas tracking-widest text-[11px] text-ink/60">STATUS</span>
                            <span></span>
                          </div>
                          {list.map((item: any) => {
                            const si = getStatusInfo(item.status);
                            return (
                              <div key={item.id}
                                className="rounded-xl px-4 py-3 transition-all hover:brightness-95 flex flex-col gap-1.5 lg:grid lg:items-center lg:gap-3"
                                style={{ backgroundColor: (si.swatch ?? '#d4c5a9') + '26', borderLeft: `4px solid ${si.swatch ?? '#d4c5a9'}`, gridTemplateColumns: GRID }}>
                                {/* Name */}
                                <div className="font-cormorant font-semibold text-base text-ink truncate min-w-0">{item.firstName} {item.lastName}</div>
                                {/* Event type */}
                                <div className="font-dm text-xs text-ink/75 truncate min-w-0">
                                  <span className="lg:hidden font-bebas tracking-widest text-[11px] text-ink/65 mr-1">TYPE</span>
                                  {item.eventType || (item._type === 'booking' ? 'Event' : 'Enquiry')}
                                </div>
                                {/* Date */}
                                <div className="font-dm text-xs text-ink/75 whitespace-nowrap">
                                  {new Date(item.eventDate).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })}{fmtEventTime(item.eventDate) ? ` · ${fmtEventTime(item.eventDate)}` : ''}
                                </div>
                                {/* Guests */}
                                <div className="font-dm text-xs text-ink/75">
                                  <span className="lg:hidden font-bebas tracking-widest text-[11px] text-ink/65 mr-1">GUESTS</span>
                                  {item.guestCount ?? '—'}
                                </div>
                                {/* Status (+ deposit for bookings) */}
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {(() => {
                                    const isLead = item._type === 'lead';
                                    const sig = calSignalOf(item, isLead);
                                    return <CalSig sig={sig}>{calWords(item, sig, isLead && holdState(item) === 'held')}</CalSig>;
                                  })()}
                                  {item._type === 'booking' && item.depositRequired !== false && (
                                    <span className="font-sans text-[12px] text-muted-foreground">{item.depositPaid ? '· Deposit paid' : '· Deposit pending'}</span>
                                  )}
                                </div>
                                {/* Actions */}
                                <div className="flex gap-1 lg:justify-end items-center" onClick={e => e.stopPropagation()}>
                                  {item._type === 'booking' ? (
                                    <>
                                      <button onClick={() => setLocation(`/event/${item.id}`)} aria-label={`Open ${item.firstName ?? ''} ${item.lastName ?? ''}`.trim()} className="font-bebas tracking-widest text-xs border border-ink/30 text-ink px-2 py-1 rounded hover:bg-ink/10 transition-all">OPEN</button>
                                      <button onClick={() => setLocation(`/runsheet?bookingId=${item.id}`)} aria-label={`Runsheet for ${item.firstName ?? ''} ${item.lastName ?? ''}`.trim()} className="font-bebas tracking-widest text-xs border border-ink/30 text-ink px-2 py-1 rounded hover:bg-ink/10 transition-all flex items-center gap-1"><Clock className="w-3 h-3" /> RUNSHEET</button>
                                    </>
                                  ) : (
                                    <button onClick={() => { setSelectedLead(item); setTab('enquiries'); }} aria-label={`View ${item.firstName ?? ''} ${item.lastName ?? ''}`.trim()} className="font-bebas tracking-widest text-xs border border-ink/30 text-ink px-2 py-1 rounded hover:bg-ink/10 transition-all">VIEW</button>
                                  )}
                                  <button
                                    onClick={() => {
                                      const label = item._type === 'booking' ? 'event' : 'enquiry';
                                      if (confirm(`Delete ${label} for ${item.firstName} ${item.lastName ?? ''}?`)) {
                                        if (item._type === 'booking') deleteBooking.mutate({ id: item.id });
                                        else deleteLead.mutate({ id: item.id });
                                      }
                                    }}
                                    className="p-1.5 text-red-600 hover:text-red-800 hover:bg-red-100/60 rounded transition-colors"
                                    aria-label={`Delete ${item._type === 'booking' ? 'event' : 'enquiry'} for ${item.firstName ?? ''} ${item.lastName ?? ''}`.trim()}
                                    title={`Delete ${item._type === 'booking' ? 'event' : 'enquiry'}`}>
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </>
                      );
                    })()}
                  </div>
                )}
              </div>
              )}

              {/* ── WEEK VIEW ───────────────────────────────────────────────────── */}

              {calendarView === "week" && (() => {
                // Monday of current week
                const dow = (calDate.getDay() + 6) % 7;
                const weekStart = new Date(calDate);
                weekStart.setDate(calDate.getDate() - dow);
                weekStart.setHours(0,0,0,0);
                const days = Array.from({ length: 7 }, (_, i) => {
                  const d = new Date(weekStart);
                  d.setDate(weekStart.getDate() + i);
                  return d;
                });
                const todayStr = new Date().toDateString();
                // One signal per event, the same as the month grid and legend.
                const signalOf = calSignalOf;
                // Combine prev + current + next month for full week boundary support
                const allBookings: any[] = [...(adjPrevMonthBookings ?? []).filter(Boolean), ...(monthBookings ?? []).filter(Boolean), ...(adjMonthBookings ?? []).filter(Boolean)];
                const allBookedLeadIds = new Set(allBookings.map((b: any) => b.leadId).filter(Boolean));
                const allLeads: any[] = [...(adjPrevMonthLeadEvents ?? []).filter(Boolean), ...(monthLeadEvents ?? []).filter(Boolean), ...(adjMonthLeadEvents ?? []).filter(Boolean)].filter((l: any) => !allBookedLeadIds.has(l.id) && l.status !== 'lost');
                const weekCard = (ev: any, isLead: boolean, onClick: () => void) => {
                  const sig = signalOf(ev, isLead);
                  const isHeld = isLead && holdState(ev) === 'held';
                  return (
                    <button key={`${isLead ? 'l' : 'b'}-${ev.id}`}
                      onClick={onClick}
                      style={calChipStyle(sig, firstSpaceColor(ev.spaceName))}
                      className="w-full text-left rounded-[4px] border-[1.5px] px-2 py-1.5 font-sans text-[12px] leading-snug hover:border-primary transition-colors flex flex-col gap-0.5 min-w-0">
                      <span className={`font-semibold truncate ${ev.status === 'cancelled' ? 'line-through' : ''}`}>{ev.firstName} {ev.lastName}</span>
                      {ev.eventType && <span className="text-muted-foreground truncate">{ev.eventType}</span>}
                      {!isLead && ev.startTime && <span className="text-muted-foreground tabular-nums">{ev.startTime}{ev.endTime ? ` – ${ev.endTime}` : ''}</span>}
                      {ev.guestCount && <span className="text-muted-foreground tabular-nums">{ev.guestCount} guests</span>}
                      <span className="mt-0.5 inline-flex items-center gap-1.5 font-bold text-[11.5px] min-w-0" style={{ color: sig.ink }}>
                        <CalDot sig={sig} />
                        <span className="truncate">{isHeld && sig.red ? sig.label : calWords(ev, sig, isHeld)}</span>
                      </span>
                      {/* A narrow card: a held date that is also red gets its hold on a line of its own. */}
                      {isHeld && sig.red && <span className="text-muted-foreground break-words">On hold to {fmtHoldDay(ev.holdUntil)}</span>}
                    </button>
                  );
                };
                return (
                <div className={`${calFill || ''} px-3 md:px-8 pt-1 pb-6`}>
                  <div className="md:min-w-0 min-w-[700px] rounded-[8px] border-[1.5px] border-border bg-card overflow-hidden">
                  {/* Day column headers */}
                  <div className="grid grid-cols-7 border-b-[1.5px] border-input sticky top-0 bg-card z-10">
                    {days.map((d, i) => {
                      const isToday = d.toDateString() === todayStr;
                      return (
                        <button
                          key={i}
                          onClick={() => { setCalDate(d); setCalendarView('day'); }}
                          className="text-center py-2 border-r-[1.5px] border-[#ececed] last:border-r-0 hover:bg-accent/60 transition-colors w-full"
                          style={isToday ? { background: 'var(--accent)' } : undefined}
                          title={d.toLocaleDateString('en-NZ', { weekday: 'long', day: 'numeric', month: 'long' })}>
                          <div className="font-sans text-[11px] font-extrabold uppercase tracking-[0.16em] text-muted-foreground">
                            {['MON','TUE','WED','THU','FRI','SAT','SUN'][i]}
                          </div>
                          <div className={`font-sans text-[15px] font-bold leading-tight tabular-nums mt-0.5 ${
                            isToday ? 'text-primary-foreground bg-primary rounded-full w-7 h-7 flex items-center justify-center mx-auto' : 'text-foreground'
                          }`}>
                            {d.getDate()}
                          </div>
                          {dayTitles.get(ymdLocalD(d)) && (
                            <div className="px-1 mt-0.5"><DayTitleText title={dayTitles.get(ymdLocalD(d))} className="text-center" /></div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {/* Event cells */}
                  <div className="grid grid-cols-7 min-h-[calc(100vh-18rem)]">
                    {days.map((d, i) => {
                      const isToday = d.toDateString() === todayStr;
                      const isWeekend = i >= 5;
                      const ds = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
                      const dayBookings = allBookings.filter((b: any) => {
                        if (!b.eventDate) return false;
                        const bd = new Date(b.eventDate);
                        return bd.getFullYear() === d.getFullYear() && bd.getMonth() === d.getMonth() && bd.getDate() === d.getDate();
                      });
                      const dayLeads = allLeads.filter((l: any) => {
                        if (!l.eventDate) return false;
                        const ld = new Date(l.eventDate);
                        return ld.getFullYear() === d.getFullYear() && ld.getMonth() === d.getMonth() && ld.getDate() === d.getDate();
                      });
                      return (
                        <div key={i} className="border-r-[1.5px] border-[#ececed] last:border-r-0 p-1.5 flex flex-col gap-1.5 min-h-[140px] min-w-0"
                          style={{ background: isToday ? 'var(--accent)' : isWeekend ? '#fafafb' : 'var(--card)' }}>
                          {dayBookings.map((b: any) => weekCard(b, false, () => setSelectedBooking(b)))}
                          {dayLeads.map((l: any) => weekCard(l, true, () => openEventDrawer({ ...l, _isLead: true })))}
                          {dayBookings.length === 0 && dayLeads.length === 0 && (
                            <button
                              onClick={() => setQuickCreateDate(ds)}
                              className="text-primary/70 hover:text-primary transition-colors self-start mt-1 p-1.5 -m-1.5 rounded focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
                              aria-label={`Add enquiry on ${d.toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })}`}
                              title="Add enquiry">
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  </div>
                </div>
                );
              })()}
              {/* ── DAY VIEW ────────────────────────────────────────────────────── */}
              {calendarView === "day" && (() => {
                const todayStr = new Date().toDateString();
                const isToday = calDate.toDateString() === todayStr;
                // One signal per event, the same as the month grid and legend.
                const signalOf = calSignalOf;
                const allBookings: any[] = [...(monthBookings ?? []).filter(Boolean), ...(adjMonthBookings ?? []).filter(Boolean)];
                const allLeads: any[] = [...(monthLeadEvents ?? []).filter(Boolean), ...(adjMonthLeadEvents ?? []).filter(Boolean)];
                const dayBookings = allBookings.filter((b: any) => {
                  if (!b.eventDate) return false;
                  const bd = new Date(b.eventDate);
                  return bd.getFullYear() === calDate.getFullYear() && bd.getMonth() === calDate.getMonth() && bd.getDate() === calDate.getDate();
                });
                const dayLeads = allLeads.filter((l: any) => {
                  if (!l.eventDate) return false;
                  const ld = new Date(l.eventDate);
                  return ld.getFullYear() === calDate.getFullYear() && ld.getMonth() === calDate.getMonth() && ld.getDate() === calDate.getDate();
                });
                const ds = `${calDate.getFullYear()}-${String(calDate.getMonth()+1).padStart(2,'0')}-${String(calDate.getDate()).padStart(2,'0')}`;
                const totalEvents = dayBookings.length + dayLeads.length;
                // Clashes that day, from the same double-booking check the Overview uses.
                const dayClashes = (doubleBookings ?? []).filter(pair => ymdLocalD(new Date(pair.eventDate)) === ds);
                const dayRow = (ev: any, isLead: boolean, onClick: () => void) => {
                  const sig = signalOf(ev, isLead);
                  const isHeld = isLead && holdState(ev) === 'held';
                  return (
                    <button key={`${isLead ? 'l' : 'b'}-${ev.id}`}
                      onClick={onClick}
                      className="w-full text-left rounded-[8px] border-[1.5px] px-4 py-3 hover:border-primary transition-colors grid gap-3 md:gap-4 items-center grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[150px_minmax(0,1fr)_auto]"
                      style={sig.red ? { background: CAL_TONE.red.bg, borderColor: CAL_TONE.red.border } : { background: 'var(--card)', borderColor: 'var(--border)', ...(isHeld ? { borderStyle: 'dashed', borderColor: sig.mark } : {}) }}>
                      <span className="hidden md:flex flex-col gap-[3px] min-w-0">
                        <CalSig sig={sig}>{isHeld && !sig.red ? 'On hold' : sig.label}</CalSig>
                        {isHeld && <span className="font-sans text-[12px] text-muted-foreground">{sig.red ? 'On hold to' : 'to'} {fmtHoldDay(ev.holdUntil)}</span>}
                      </span>
                      <span className="min-w-0">
                        <span className="flex items-center gap-2 flex-wrap">
                          <span className={`font-sans text-[15px] font-semibold text-foreground ${ev.status === 'cancelled' ? 'line-through' : ''}`}>{ev.firstName} {ev.lastName}</span>
                        </span>
                        <span className="flex items-center gap-x-3 gap-y-0.5 mt-0.5 font-sans text-[13px] text-muted-foreground flex-wrap">
                          {!isLead && ev.startTime && <span className="tabular-nums font-semibold text-foreground">{ev.startTime}{ev.endTime ? ` – ${ev.endTime}` : ''}</span>}
                          {ev.eventType && <span>{ev.eventType}</span>}
                          {ev.spaceName && <span>{ev.spaceName}</span>}
                        </span>
                        <span className="md:hidden mt-1 flex"><CalSig sig={sig}>{calWords(ev, sig, isHeld)}</CalSig></span>
                      </span>
                      <span className="font-sans text-[15px] font-semibold tabular-nums text-foreground">{ev.guestCount ? <>{ev.guestCount}<span className="sr-only"> guests</span></> : ''}</span>
                    </button>
                  );
                };
                return (
                <div className={`${calFill} px-3 md:px-8 pt-1 pb-6`}>
                  <div className="max-w-3xl mx-auto flex flex-col gap-4">
                    {/* Day header */}
                    <div className="flex items-center gap-4 pb-4 border-b-[1.5px] border-input">
                      <div className={`w-14 h-14 rounded-full grid place-items-center font-sans text-[26px] font-semibold tabular-nums flex-shrink-0 ${isToday ? 'bg-primary text-primary-foreground' : 'bg-card border-[1.5px] border-border text-foreground'}`}>
                        {calDate.getDate()}
                      </div>
                      <div className="min-w-0">
                        <div className="font-sans text-[11px] font-extrabold uppercase tracking-[0.18em] text-muted-foreground">
                          {calDate.toLocaleDateString('en-NZ', { weekday: 'long' })}{isToday ? ' · Today' : ''}
                        </div>
                        <div className="font-sans text-[20px] font-semibold text-foreground">
                          {calDate.toLocaleDateString('en-NZ', { month: 'long', year: 'numeric' })}
                        </div>
                        {dayTitles.get(ds) ? (
                          <DayTitleText title={dayTitles.get(ds)} onEdit={editDayTitle ? () => editDayTitle(ds) : undefined} className="!text-sm mt-1" />
                        ) : editDayTitle ? (
                          <button onClick={() => editDayTitle(ds)} className="mt-1 font-sans text-[12px] font-semibold text-primary hover:underline min-h-[32px]">+ Add a title for this day</button>
                        ) : null}
                      </div>
                      <div className="ml-auto flex items-center gap-4">
                        <div className="text-right">
                          <div className="font-sans text-[26px] font-semibold tabular-nums text-foreground leading-tight">{totalEvents}</div>
                          <div className="font-sans text-[10px] font-extrabold uppercase tracking-[0.16em] text-muted-foreground">Event{totalEvents !== 1 ? 's' : ''}</div>
                        </div>
                        <button
                          onClick={() => { setAddEnquiryForm(f => ({ ...f, eventDate: ds })); setShowAddLead(true); }}
                          className={calBtnPrimary}>
                          <Plus className="w-4 h-4" strokeWidth={2.4} aria-hidden /> Add enquiry
                        </button>
                      </div>
                    </div>

                    {/* Clash callouts */}
                    {dayClashes.map(pair => {
                      const busy = resolveClash.isPending && resolveClash.variables?.id === pair.a.bookingId;
                      return (
                        <div key={pair.key} role="note" className="flex gap-3 rounded-[8px] border-[1.5px] px-3.5 py-3"
                          style={{ background: CAL_TONE.red.bg, borderColor: CAL_TONE.red.border, color: CAL_TONE.red.fg }}>
                          <AlertTriangle className="w-[18px] h-[18px] flex-shrink-0 mt-px" strokeWidth={2} aria-hidden />
                          <div className="min-w-0 flex-1">
                            <div className="font-sans text-[14px] font-bold">{pair.b ? `Double-booked${pair.spaceName ? ` in ${pair.spaceName}` : ''}` : 'Flagged as double-booked'}</div>
                            <div className="font-sans text-[13px] text-foreground mt-0.5">
                              {pair.b ? `${pair.a.name} and ${pair.b.name} share this date and space. Move one, or mark it resolved once it's sorted.` : `${pair.a.name}: ${pair.summary}`}
                            </div>
                          </div>
                          {!isStaff && pair.a.bookingId != null && (
                            <button disabled={busy} onClick={() => resolveClash.mutate({ id: pair.a.bookingId! })} className={`${calBtnSmall} self-center`}>
                              {busy ? 'Saving…' : 'Mark resolved'}
                            </button>
                          )}
                        </div>
                      );
                    })}

                    {/* Events */}
                    {totalEvents === 0 ? (
                      <div className="text-center py-14 rounded-[8px] border-[1.5px] border-dashed border-input bg-card">
                        <div className="font-sans text-[20px] font-semibold text-foreground mb-1">Nothing booked</div>
                        <p className="font-sans text-[13px] text-muted-foreground m-0">Nothing scheduled for this day.</p>
                        <button
                          onClick={() => setQuickCreateDate(ds)}
                          className={`${calBtn} mt-4`}>
                          <Plus className="w-3.5 h-3.5" aria-hidden /> Add an enquiry
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {dayBookings.map((b: any) => dayRow(b, false, () => setSelectedBooking(b)))}
                        {dayLeads.map((l: any) => dayRow(l, true, () => openEventDrawer({ ...l, _isLead: true })))}
                      </div>
                    )}
                  </div>
                </div>
                );
              })()}
              <div className="dante-card p-6 max-w-2xl hidden">
                <div className="flex items-center justify-between mb-4">
                  <button aria-label="Previous month" onClick={() => setCalDate(new Date(year, month - 1, 1))} className="p-2 hover:bg-linen transition-colors text-forest">
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <div className="font-cormorant text-2xl font-semibold text-ink">{MONTHS[month]} {year}</div>
                  <button aria-label="Next month" onClick={() => setCalDate(new Date(year, month + 1, 1))} className="p-2 hover:bg-linen transition-colors text-forest">
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </div>
                <div className="grid grid-cols-7 mb-2">
                  {["SUN","MON","TUE","WED","THU","FRI","SAT"].map(d => (
                    <div key={d} className="text-center font-bebas text-xs tracking-widest text-ink/60 py-2">{d}</div>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {[...Array(firstDay)].map((_, i) => <div key={`e-${i}`} />)}
                  {[...Array(daysInMonth)].map((_, i) => {
                    const day = i + 1;
                    const hasBooking = bookingDays.has(day);
                    const hasLeadEvent = leadEventDays.has(day);
                    const isToday = new Date().getDate() === day && new Date().getMonth() === month && new Date().getFullYear() === year;
                    // Find bookings and lead events for this day
                    const dayBookings = (monthBookings ?? []).filter(Boolean).filter((b: any) => new Date(b.eventDate).getDate() === day);
                    const dayLeads = (monthLeadEvents ?? []).filter(Boolean).filter((l: any) => new Date(l.eventDate).getDate() === day && !bookedLeadIds.has(l.id) && l.status !== 'lost');
                    const bgClass = hasBooking
                      ? "bg-forest/10 border-forest"
                      : hasLeadEvent
                      ? "bg-rose-50 border-rose-400"
                      : isToday
                      ? "border-gold bg-gold/5"
                      : "border-transparent hover:bg-linen";
                    const textClass = hasBooking
                      ? "text-forest font-bold"
                      : hasLeadEvent
                      ? "text-rose-700 font-semibold"
                      : isToday
                      ? "text-ink font-semibold"
                      : "text-foreground";
                    const isClickable = hasBooking || hasLeadEvent;
                    return (
                      <div
                        key={day}
                        title={dayBookings.length > 0
                          ? dayBookings.map((b: any) => `${b.firstName} ${b.lastName ?? ''} — ${b.eventType ?? 'Event'} (${b.status})`).join('\n')
                          : dayLeads.length > 0
                          ? dayLeads.map((l: any) => `${l.firstName} ${l.lastName ?? ''} — ${l.eventType ?? 'Enquiry'} (${l.status})`).join('\n')
                          : undefined}
                        onClick={() => {
                          if (dayBookings.length > 0) {
                            // scroll to booking in the list below
                            document.getElementById(`booking-${dayBookings[0].id}`)?.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
                          } else if (dayLeads.length > 0) {
                            setSelectedLead(dayLeads[0]);
                            setTab('enquiries');
                          }
                        }}
                        className={`relative min-h-[52px] flex flex-col p-1 text-sm font-dm border transition-colors ${bgClass} ${isClickable ? 'cursor-pointer' : ''}`}
                      >
                        <span className={`${textClass} text-xs leading-none mb-0.5`}>{day}</span>
                        {dayBookings.slice(0, 2).map((b: any) => (
                          <div key={b.id} className="text-[12px] leading-tight font-dm text-forest bg-forest/10 px-0.5 rounded truncate w-full">
                            {b.firstName} {b.lastName ? b.lastName[0] + '.' : ''}
                          </div>
                        ))}
                        {dayLeads.slice(0, 1).map((l: any) => (
                          <div key={l.id} className="text-[12px] leading-tight font-dm text-rose-700 bg-rose-50 px-0.5 rounded truncate w-full">
                            {l.firstName} {l.lastName ? l.lastName[0] + '.' : ''}
                          </div>
                        ))}
                        {(dayBookings.length + dayLeads.length) > 2 && (
                          <div className="text-[12px] text-ink/65">+{dayBookings.length + dayLeads.length - 2} more</div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center gap-4 mt-4 pt-4 border-t border-gold/15 text-xs font-dm flex-wrap">
                  <div className="flex items-center gap-1.5"><div className="w-3 h-3 bg-forest/10 border border-forest" /><span>Booking</span></div>
                  <div className="flex items-center gap-1.5"><div className="w-3 h-3 bg-rose-50 border border-rose-400" /><span>Enquiry / Lead</span></div>
                  <div className="flex items-center gap-1.5"><div className="w-3 h-3 bg-gold/10 border border-gold" /><span>Follow-Up</span></div>
                  <div className="flex items-center gap-1.5"><div className="w-3 h-3 bg-gold/5 border border-gold" /><span>Today</span></div>
                </div>
              </div>

              </div>{/* end swipe wrapper */}
            </div>
          )}

          {/* "Needs you today" — opt-in, flush under the calendar grid (toggled
              from the toolbar, off by default). When it's on, the calendar pane
              sizes to its content and the whole page scrolls in <main>, so this
              sits directly beneath the grid rather than a screen below it. The
              same list as the Overview's; with nothing to do it says "All
              clear", since it was asked for. */}
          {tab === "calendar" && showCalendarNeeds && !isStaff && (
            <div id="calendar-needs-today" className="px-3 md:px-8 pt-5 pb-8 bg-background border-t-[1.5px] border-border">
              <OverviewNeedsToday
                onOpenBooking={openBookingById}
                onOpenLead={(id) => { void openAlertLink(`/dashboard?tab=enquiries&leadId=${id}`); }}
                onOpenLink={(link) => { void openAlertLink(link); }}
                onGoCalendarList={showCalendarList}
                onGoTasksOverdue={() => tileAction('overdue_tasks')}
                onGoEnquiries={(view) => showEnquiries({ view })}
                onGoDeposits={() => tileAction('deposits_due')}
                enquiries={needsEnquiries}
                enquiriesError={needsEnquiriesError}
                onRetryEnquiries={retryNeedsEnquiries}
                clashes={doubleBookings}
                onResolveClash={(id) => resolveClash.mutate({ id })}
                resolvingClashId={resolveClash.isPending ? (resolveClash.variables?.id ?? null) : null}
                mismatches={startTimeMismatches}
                onAlignStartTime={(runsheetId, keep) => alignStartTime.mutate({ runsheetId, keep })}
                aligningRunsheetId={alignStartTime.isPending ? (alignStartTime.variables?.runsheetId ?? null) : null}
                fmtDay={(d) => formatEventDate(d, { weekday: 'short', day: 'numeric', month: 'short' })}
                fmtTime={fmtHhmm}
              />
            </div>
          )}

          {/* ── MENU tab: redirect to Settings > Menu & Catalogue ─────────── */}
          {tab === "menu" && <MenuTabRedirect setTab={setTab} setSettingsSubTab={setSettingsSubTab} />}

          {/* ── TASKS ─────────────────────────────────────────────────────── */}
          {tab === "tasks" && (
            <div className="flex-1">
              <TasksPage initialFilter={tasksOpenFilter} />
            </div>
          )}

          {/* ── REPORTS ─────────────────────────────────────────────────────── */}
          {tab === "reports" && (
            <div className="flex-1">
              <ReportsPage />
            </div>
          )}

          {/* ── PAYMENTS ────────────────────────────────────────────────────── */}
          {tab === "payments" && (
            <div className="flex-1">
              <PaymentsBoard initialFilter={paymentsOpenFilter} />
            </div>
          )}


          {/* ── SETTINGS ─────────────────────────────────────────────────────── */}
          {tab === "settings" && (
            <div className="flex flex-col md:flex-row" style={{ minHeight: 'calc(100vh - 3.5rem)' }}>
              {/* Settings sidebar — like Perfect Venue */}
              <SettingsSidebar settingsSubTab={settingsSubTab} setSettingsSubTab={setSettingsSubTab} venueName={venueSettings?.name ?? user?.name ?? 'Your Venue'} isAdmin={user?.role === 'admin'} canManageAccount={canManageAccount} />
              <div className="flex-1 overflow-auto p-4 md:p-8">

              {/* ── VENUE (unified: Details + Profile + Spaces) ─────── */}
              {settingsSubTab === "venue" && (
              <div className="max-w-3xl mx-auto">
              <h1 className="font-cormorant text-3xl font-semibold text-ink mb-4">Venue Settings</h1>

              {/* Section tabs */}
              <div className="flex gap-0 mb-6 border-b border-gold/20 overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0">
                {([
                  { id: 'details', label: 'Basic Details' },
                  { id: 'profile', label: 'Profile & Branding' },
                  { id: 'spaces', label: 'Spaces' },
                ] as const).map(s => (
                  <button key={s.id} onClick={() => setVenueSettingsSection(s.id)} aria-pressed={venueSettingsSection === s.id}
                    className={`font-bebas tracking-widest text-sm px-4 md:px-5 py-2.5 border-b-2 transition-colors flex-shrink-0 whitespace-nowrap ${
                      venueSettingsSection === s.id ? 'border-forest text-forest' : 'border-transparent text-ink/65 hover:text-ink/70'
                    }`}>
                    {s.label}
                  </button>
                ))}
              </div>

              {/* ── BASIC DETAILS SECTION ── */}
              {venueSettingsSection === "details" && settingsForm && (
                <form onSubmit={e => {
                  e.preventDefault();
                  const errors = venueDetailsErrors(settingsForm);
                  setVenueErrors(errors);
                  if (Object.keys(errors).length) { focusFirstError(errors, VENUE_DETAIL_FIELDS); return; }
                  updateSettings.mutate(settingsForm);
                }} className="space-y-6">

                  {/* ── Venue Details ── */}
                  <div className="dante-card p-4 md:p-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-4">VENUE DETAILS</h2>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="md:col-span-2">
                        <label htmlFor="vs-venue-name" className="font-bebas text-xs tracking-widest text-sage block mb-1">VENUE NAME <span className="text-red-700">*</span></label>
                        <Input id="vs-venue-name" autoComplete="organization" value={settingsForm.name} onChange={e => setSettingsForm((f: any) => ({ ...f, name: e.target.value }))}
                          className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                        {venueErrors["vs-venue-name"] && <p id="vs-venue-name-error" className="font-dm text-xs text-red-700 mt-1">{venueErrors["vs-venue-name"]}</p>}
                      </div>
                      <div className="md:col-span-2">
                        <label htmlFor="vs-internal-name" className="font-bebas text-xs tracking-widest text-sage block mb-1">INTERNAL NAME <span className="text-ink/65 font-dm normal-case text-xs">(e.g. Westside or location)</span></label>
                        <Input id="vs-internal-name" value={settingsForm.internalName} onChange={e => setSettingsForm((f: any) => ({ ...f, internalName: e.target.value }))}
                          placeholder="Westside" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                      <div className="md:col-span-2">
                        <label htmlFor="vs-website" className="font-bebas text-xs tracking-widest text-sage block mb-1">WEBSITE</label>
                        <Input id="vs-website" inputMode="url" autoComplete="url" value={settingsForm.website} onChange={e => setSettingsForm((f: any) => ({ ...f, website: e.target.value }))}
                          placeholder="https://yourvenue.co.nz" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                        {venueErrors["vs-website"] && <p id="vs-website-error" className="font-dm text-xs text-red-700 mt-1">{venueErrors["vs-website"]}</p>}
                      </div>
                      <div className="md:col-span-2">
                        <label htmlFor="vs-notification-email" className="font-bebas text-xs tracking-widest text-sage block mb-1">NOTIFICATION EMAIL</label>
                        <Input id="vs-notification-email" type="text" inputMode="email" value={settingsForm.notificationEmail} onChange={e => setSettingsForm((f: any) => ({ ...f, notificationEmail: e.target.value }))}
                          placeholder="events@yourvenue.co.nz, manager@yourvenue.co.nz" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                        {venueErrors["vs-notification-email"] && <p id="vs-notification-email-error" className="font-dm text-xs text-red-700 mt-1">{venueErrors["vs-notification-email"]}</p>}
                        <p className="font-dm text-xs text-sage/60 mt-1">Where new enquiry notifications are sent. Add multiple addresses separated by commas — every address gets a copy. Requires SMTP configured in Settings → Email.</p>
                      </div>
                    </div>
                  </div>

                  {/* ── Venue Address ── */}
                  <div className="dante-card p-4 md:p-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-4">VENUE ADDRESS</h2>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="md:col-span-2">
                        <label htmlFor="vs-address1" className="font-bebas text-xs tracking-widest text-sage block mb-1">ADDRESS LINE 1</label>
                        <Input id="vs-address1" autoComplete="address-line1" value={settingsForm.addressLine1} onChange={e => setSettingsForm((f: any) => ({ ...f, addressLine1: e.target.value }))}
                          placeholder="166 Cashel Street" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                      <div className="md:col-span-2">
                        <label htmlFor="vs-address2" className="font-bebas text-xs tracking-widest text-sage block mb-1">ADDRESS LINE 2</label>
                        <Input id="vs-address2" autoComplete="address-line2" value={settingsForm.addressLine2} onChange={e => setSettingsForm((f: any) => ({ ...f, addressLine2: e.target.value }))}
                          placeholder="Christchurch Central City" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                      <div>
                        <label htmlFor="vs-suburb" className="font-bebas text-xs tracking-widest text-sage block mb-1">SUBURB / CITY</label>
                        <Input id="vs-suburb" autoComplete="address-level2" value={settingsForm.suburb} onChange={e => setSettingsForm((f: any) => ({ ...f, suburb: e.target.value }))}
                          placeholder="Christchurch" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                      <div>
                        <label htmlFor="vs-state" className="font-bebas text-xs tracking-widest text-sage block mb-1">STATE / REGION</label>
                        <Input id="vs-state" autoComplete="address-level1" value={settingsForm.state} onChange={e => setSettingsForm((f: any) => ({ ...f, state: e.target.value }))}
                          placeholder="Canterbury" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                      <div>
                        <label htmlFor="vs-postcode" className="font-bebas text-xs tracking-widest text-sage block mb-1">POSTCODE</label>
                        <Input id="vs-postcode" inputMode="numeric" autoComplete="postal-code" value={settingsForm.postcode} onChange={e => setSettingsForm((f: any) => ({ ...f, postcode: e.target.value }))}
                          placeholder="8011" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                      <div>
                        <label htmlFor="vs-country" className="font-bebas text-xs tracking-widest text-sage block mb-1">COUNTRY</label>
                        <Input id="vs-country" autoComplete="country-name" value={settingsForm.country} onChange={e => setSettingsForm((f: any) => ({ ...f, country: e.target.value }))}
                          placeholder="New Zealand" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                    </div>
                  </div>

                  {/* ── Event Settings ── */}
                  <div className="dante-card p-4 md:p-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-4">EVENT SETTINGS</h2>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="vs-timezone" className="font-bebas text-xs tracking-widest text-sage block mb-1">TIME ZONE</label>
                        <select id="vs-timezone" value={settingsForm.timezone} onChange={e => setSettingsForm((f: any) => ({ ...f, timezone: e.target.value }))}
                          className="w-full border border-gold/30 px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-gold">
                          {["Pacific/Auckland","Pacific/Chatham","Australia/Sydney","Australia/Melbourne","Australia/Brisbane","UTC"].map(tz => (
                            <option key={tz} value={tz}>{tz.replace("_"," ")}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="vs-currency" className="font-bebas text-xs tracking-widest text-sage block mb-1">CURRENCY</label>
                        <select id="vs-currency" value={settingsForm.currency ?? "NZD"} onChange={e => setSettingsForm((f: any) => ({ ...f, currency: e.target.value }))}
                          className="w-full border border-gold/30 px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-gold">
                          {["NZD","AUD","USD","GBP","EUR"].map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="vs-event-start" className="font-bebas text-xs tracking-widest text-sage block mb-1">EVENT TIME START</label>
                        <Input id="vs-event-start" type="time" value={settingsForm.eventTimeStart} onChange={e => setSettingsForm((f: any) => ({ ...f, eventTimeStart: e.target.value }))}
                          className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                      <div>
                        <label htmlFor="vs-event-end" className="font-bebas text-xs tracking-widest text-sage block mb-1">EVENT TIME END</label>
                        <Input id="vs-event-end" type="time" value={settingsForm.eventTimeEnd} onChange={e => setSettingsForm((f: any) => ({ ...f, eventTimeEnd: e.target.value }))}
                          className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                      <div>
                        <label htmlFor="vs-min-group" className="font-bebas text-xs tracking-widest text-sage block mb-1">MINIMUM GROUP SIZE</label>
                        <Input id="vs-min-group" type="number" min={0} value={settingsForm.minGroupSize} onChange={e => setSettingsForm((f: any) => ({ ...f, minGroupSize: parseInt(e.target.value) || 0 }))}
                          className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                      </div>
                      {/* pt-6 only makes sense next to a field that has a label
                          above it — in the single-column phone layout it was
                          just a gap. */}
                      <div aria-hidden="true" className="hidden md:block" />
                      {/* ── Date holds ── */}
                      <div className="md:col-span-2 border-t border-gold pt-4 mt-2">
                        <h3 className="font-bebas text-xs tracking-widest text-sage mb-1">DATE HOLDS</h3>
                        <p className="font-dm text-xs text-stone-600 mb-3">Hold a date for an enquiry from its panel. Holds show on the calendar and warn anyone booking the same space that day. You get an alert the day before a hold ends.</p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="vs-default-hold-days" className="font-bebas text-xs tracking-widest text-sage block mb-1">DEFAULT HOLD LENGTH (DAYS)</label>
                            <Input id="vs-default-hold-days" type="number" min={1} max={90} value={settingsForm.defaultHoldDays ?? 7}
                              onChange={e => setSettingsForm((f: any) => ({ ...f, defaultHoldDays: Math.min(90, Math.max(1, parseInt(e.target.value) || 7)) }))}
                              className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                          </div>
                          <div className="space-y-3 md:pt-1">
                            <div className="flex items-start gap-3">
                              <input type="checkbox" id="autoCancelTentative" checked={settingsForm.autoCancelTentative === 1}
                                onChange={e => setSettingsForm((f: any) => ({ ...f, autoCancelTentative: e.target.checked ? 1 : 0 }))}
                                aria-describedby="autoCancelTentative-help"
                                className="w-5 h-5 mt-0.5 flex-none accent-forest" />
                              <div>
                                <label htmlFor="autoCancelTentative" className="font-dm text-sm text-ink">Release holds automatically when they end</label>
                                <p id="autoCancelTentative-help" className="font-dm text-xs text-stone-600 mt-0.5">The date is freed and the enquiry goes back to the status it had before. Off: holds stay on the calendar and you're told they've lapsed.</p>
                              </div>
                            </div>
                            <div className="flex items-start gap-3">
                              <input type="checkbox" id="holdClientReminderEnabled" checked={settingsForm.holdClientReminderEnabled === 1}
                                onChange={e => setSettingsForm((f: any) => ({ ...f, holdClientReminderEnabled: e.target.checked ? 1 : 0 }))}
                                aria-describedby="holdClientReminderEnabled-help"
                                className="w-5 h-5 mt-0.5 flex-none accent-forest" />
                              <div>
                                <label htmlFor="holdClientReminderEnabled" className="font-dm text-sm text-ink">Remind clients before a hold expires</label>
                                <p id="holdClientReminderEnabled-help" className="font-dm text-xs text-stone-600 mt-0.5">Emails the client the day before their hold ends, asking if they'd like to go ahead. Needs your email (SMTP) set up in Settings → Email.</p>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="md:col-span-2">
                        <label htmlFor="vs-payment-instructions" className="font-bebas text-xs tracking-widest text-sage block mb-1">PAYMENT INSTRUCTIONS</label>
                        <Textarea
                          id="vs-payment-instructions"
                          value={settingsForm.paymentInstructions ?? ""}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, paymentInstructions: e.target.value }))}
                          placeholder={"How clients pay you. e.g.\nBank transfer to 12-3456-7890123-00\nReference: <event date + surname>\nDeposit due to confirm; balance by event day."}
                          rows={4}
                          className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold resize-none text-sm" />
                        <p className="font-dm text-xs text-sage/60 mt-1">Shown under running totals on every runsheet, the live staff link, and the BEO PDF.</p>
                      </div>
                      <div className="md:col-span-2">
                        <div className="flex items-start gap-3">
                          <input type="checkbox" id="staffPortalShowMoney" checked={settingsForm.staffPortalShowMoney === 1}
                            onChange={e => setSettingsForm((f: any) => ({ ...f, staffPortalShowMoney: e.target.checked ? 1 : 0 }))}
                            aria-describedby="staffPortalShowMoney-help"
                            className="w-5 h-5 mt-0.5 flex-none accent-forest" />
                          <div>
                            <label htmlFor="staffPortalShowMoney" className="font-dm text-sm text-ink">Show money on the staff link</label>
                            <p id="staffPortalShowMoney-help" className="font-dm text-xs text-stone-600 mt-0.5">Lets the live staff &amp; shift links show payments received, F&amp;B prices and running totals — handy for collecting the balance on the night. Off by default, since anyone with the link can open it.</p>
                          </div>
                        </div>
                      </div>
                      <div className="md:col-span-2 border-t border-gold/20 pt-4 mt-2">
                        <label htmlFor="vs-staff-briefing-subject" className="font-bebas text-xs tracking-widest text-sage block mb-1">STAFF BRIEFING EMAIL — SUBJECT</label>
                        <Input
                          id="vs-staff-briefing-subject"
                          value={settingsForm.staffBriefingSubject ?? ""}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, staffBriefingSubject: e.target.value }))}
                          placeholder="Staff Briefing — {eventTitle}"
                          className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold text-sm" />
                      </div>
                      <div className="md:col-span-2">
                        <label htmlFor="vs-staff-briefing-body" className="font-bebas text-xs tracking-widest text-sage block mb-1">STAFF BRIEFING EMAIL — BODY</label>
                        <Textarea
                          id="vs-staff-briefing-body"
                          value={settingsForm.staffBriefingBody ?? ""}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, staffBriefingBody: e.target.value }))}
                          placeholder={"Hi team,\n\nHere's the briefing for {eventTitle} on {eventDate}.\n\nLive runsheet (updates as we edit): {runsheetUrl}\n\nFull BEO is attached for printing or offline reference.\n\nThanks!"}
                          rows={8}
                          className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold resize-none text-sm font-dm" />
                        <p className="font-dm text-xs text-sage/60 mt-1">
                          Used when you bulk-email staff from a runsheet. Leave blank to use the default wording. Placeholders: <code className="bg-linen px-1">{`{eventTitle}`}</code> <code className="bg-linen px-1">{`{eventDate}`}</code> <code className="bg-linen px-1">{`{runsheetUrl}`}</code> <code className="bg-linen px-1">{`{venueName}`}</code>
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* ── Theme Colour Scheme ── */}
                  <div className="dante-card p-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-4">COLOUR SCHEME</h2>
                    <p className="font-dm text-sm text-ink/60 mb-4">Choose a colour palette for your VenueFlowHQ workspace. This applies across the dashboard, runsheets, and public forms.</p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      {[
                        { key: 'sage', label: 'Sage Green', swatches: ['#2D4A3E','#C9A84C','#F5F0E8','#1a2e27'] },
                        { key: 'forest', label: 'Deep Forest', swatches: ['#1B3A2D','#D4AF37','#FAF7F0','#0d1f18'] },
                        { key: 'dusty-merlot', label: 'Dusty Merlot', swatches: ['#62202F','#C9DAA8','#FBF7E8','#3d1320'] },
                        { key: 'brique', label: 'Brique', swatches: ['#741D28','#B9AC39','#FFD2D9','#4a1219'] },
                        { key: 'charcoal', label: 'Charcoal', swatches: ['#1C1C1E','#C9A84C','#F5F0E8','#0a0a0b'] },
                        { key: 'blush', label: 'Blush & Olive', swatches: ['#FF88BE','#B9AC39','#FFF5F8','#cc6699'] },
                      ].map(theme => (
                        <button
                          key={theme.key}
                          type="button"
                          onClick={() => setSettingsForm((f: any) => ({ ...f, themeKey: theme.key }))}
                          className={`p-3 border-2 transition-all text-left ${
                            settingsForm.themeKey === theme.key
                              ? 'border-forest bg-forest/5'
                              : 'border-gold/20 hover:border-gold/50'
                          }`}
                        >
                          <div className="flex gap-1 mb-2">
                            {theme.swatches.map((c, i) => (
                              <div key={i} className="h-5 flex-1 rounded-sm" style={{ backgroundColor: c }} />
                            ))}
                          </div>
                          <span className="font-bebas text-xs tracking-widest text-ink">{theme.label}</span>
                          {settingsForm.themeKey === theme.key && (
                            <span className="ml-2 font-bebas text-xs text-forest">✓ ACTIVE</span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button type="submit" disabled={updateSettings.isPending}
                    className="btn-forest font-bebas tracking-widest text-sm px-8 py-3 text-cream disabled:opacity-50">
                    {updateSettings.isPending ? "SAVING..." : "SAVE VENUE DETAILS"}
                  </button>
                </form>
              )}

              {/* ── PROFILE & BRANDING SECTION ── */}
              {venueSettingsSection === "profile" && settingsForm && (
                <form onSubmit={e => {
                  e.preventDefault();
                  // This saves the whole venue form, Basic Details included, so check those too
                  // and take the owner to the field that needs fixing.
                  const errors = venueDetailsErrors(settingsForm);
                  if (Object.keys(errors).length) {
                    setVenueErrors(errors);
                    setVenueSettingsSection("details");
                    toast.error("Not saved. Something in Basic Details needs fixing first.", { id: "venue-details-invalid", duration: 4000 });
                    setTimeout(() => focusFirstError(errors, VENUE_DETAIL_FIELDS), 0);
                    return;
                  }
                  updateSettings.mutate(settingsForm);
                }} className="space-y-6">

                  {/* ── Banner Image ── */}
                  <div className="dante-card p-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-4">VENUE PROFILE BANNER</h2>
                    <div className="border border-dashed border-gold/30 rounded p-4 text-center bg-linen/30">
                      {settingsForm.bannerImageUrl ? (
                        <div className="relative">
                          <img src={settingsForm.bannerImageUrl} alt="Banner" className="w-full h-48 object-cover rounded"
                            onError={e => {
                              (e.target as HTMLImageElement).style.display = 'none';
                              toast.error("Banner image could not be loaded. Please upload a new image.");
                            }} />
                          <button type="button" aria-label="Remove banner image" onClick={() => {
                            setSettingsForm((f: any) => ({ ...f, bannerImageUrl: "" }));
                            updateSettings.mutate({ bannerImageUrl: "" });
                          }}
                            className="absolute top-2 right-2 bg-white/80 rounded-full p-1 text-ink/60 hover:text-tomato">
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      ) : (
                        <label className="cursor-pointer block">
                          <input type="file" accept="image/*" className="sr-only" onChange={async e => {
                            const file = e.target.files?.[0]; if (!file) return;
                            try {
                              const dataUrl = await compressToDataUrl(file, 1600, 800, 0.80);
                              setSettingsForm((f: any) => ({ ...f, bannerImageUrl: dataUrl }));
                              updateSettings.mutate({ bannerImageUrl: dataUrl });
                            } catch {
                              toast.error("Banner upload failed. Please check your connection and try again.");
                            }
                          }} />
                          <div className="py-8">
                            <ImageIcon className="w-8 h-8 text-gold/40 mx-auto mb-2" />
                            <p className="font-dm text-sm text-sage">Click to upload banner image</p>
                            <p className="font-dm text-xs text-sage/60">Recommended: 1920 × 1080px or wider</p>
                          </div>
                        </label>
                      )}
                    </div>
                    {settingsForm.bannerImageUrl && (
                      <p className="font-dm text-xs text-sage/60 mt-2">Banner image saved. Use the × button to remove it.</p>
                    )}
                  </div>

                  {/* ── Venue Description ── */}
                  <div className="dante-card p-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-4">VENUE DESCRIPTION</h2>
                    <div className="space-y-4">
                      <div>
                        <label htmlFor="set-venue-type" className="font-bebas text-xs tracking-widest text-sage block mb-1">VENUE TYPE</label>
                        <select id="set-venue-type" value={settingsForm.venueType} onChange={e => setSettingsForm((f: any) => ({ ...f, venueType: e.target.value }))}
                          className="w-full border border-gold/30 px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-gold">
                          <option value="">None</option>
                          {["Restaurant","Bar","Function Venue","Hotel","Rooftop","Garden","Winery","Brewery","Private Dining Room","Conference Centre","Other"].map(t => (
                            <option key={t} value={t}>{t}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label id="set-price-category" className="font-bebas text-xs tracking-widest text-sage block mb-2">PRICE CATEGORY</label>
                        <div className="flex gap-4" role="radiogroup" aria-labelledby="set-price-category">
                          {["$$","$$$","$$$$"].map(p => (
                            <label key={p} className="flex items-center gap-2 cursor-pointer">
                              <input type="radio" name="priceCategory" value={p} checked={settingsForm.priceCategory === p}
                                onChange={() => setSettingsForm((f: any) => ({ ...f, priceCategory: p }))}
                                className="accent-forest" />
                              <span className="font-dm text-sm text-ink">{p}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                      <div>
                        <label htmlFor="set-about-venue" className="font-bebas text-xs tracking-widest text-sage block mb-1">ABOUT YOUR VENUE</label>
                        <Textarea id="set-about-venue" value={settingsForm.aboutVenue} onChange={e => setSettingsForm((f: any) => ({ ...f, aboutVenue: e.target.value }))}
                          placeholder="Describe your venue..." rows={4}
                          className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold resize-none text-sm" />
                      </div>
                    </div>
                  </div>

                  {/* ── Availability Settings ── */}
                  <div className="dante-card p-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-4">AVAILABILITY SETTINGS</h2>
                    <div className="space-y-4">
                      <div>
                        <label id="set-event-duration" className="font-bebas text-xs tracking-widest text-sage block mb-2">EVENT DURATION</label>
                        <div className="grid grid-cols-2 gap-3" role="group" aria-labelledby="set-event-duration">
                          <div>
                            <label htmlFor="set-min-duration" className="font-dm text-xs text-sage/70 block mb-1">Minimum Duration</label>
                            <select id="set-min-duration" value={settingsForm.minEventDuration} onChange={e => setSettingsForm((f: any) => ({ ...f, minEventDuration: e.target.value }))}
                              className="w-full border border-gold/30 px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-gold">
                              {["30 minutes","1 hour","2 hours","3 hours","4 hours"].map(d => <option key={d} value={d}>{d}</option>)}
                            </select>
                          </div>
                          <div>
                            <label htmlFor="set-max-duration" className="font-dm text-xs text-sage/70 block mb-1">Maximum Duration</label>
                            <select id="set-max-duration" value={settingsForm.maxEventDuration} onChange={e => setSettingsForm((f: any) => ({ ...f, maxEventDuration: e.target.value }))}
                              className="w-full border border-gold/30 px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-gold">
                              {["2 hours","3 hours","4 hours","6 hours","8 hours","10 hours","12 hours","No limit"].map(d => <option key={d} value={d}>{d}</option>)}
                            </select>
                          </div>
                        </div>
                      </div>
                      <div>
                        <label id="set-lead-time" className="font-bebas text-xs tracking-widest text-sage block mb-2">LEAD TIME</label>
                        <p className="font-dm text-xs text-sage/60 mb-2">To maximise your inquiries, we recommend your lead time be as short as possible.</p>
                        <div className="grid grid-cols-2 gap-3" role="group" aria-labelledby="set-lead-time">
                          <div>
                            <label htmlFor="set-min-lead" className="font-dm text-xs text-sage/70 block mb-1">Minimum Lead Time</label>
                            <select id="set-min-lead" value={settingsForm.minLeadTime} onChange={e => setSettingsForm((f: any) => ({ ...f, minLeadTime: e.target.value }))}
                              className="w-full border border-gold/30 px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-gold">
                              {["Same day","1 day","2 days","3 days","1 week","2 weeks","1 month"].map(d => <option key={d} value={d}>{d}</option>)}
                            </select>
                          </div>
                          <div>
                            <label htmlFor="set-max-lead" className="font-dm text-xs text-sage/70 block mb-1">Maximum Lead Time</label>
                            <select id="set-max-lead" value={settingsForm.maxLeadTime} onChange={e => setSettingsForm((f: any) => ({ ...f, maxLeadTime: e.target.value }))}
                              className="w-full border border-gold/30 px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-gold">
                              {["1 month","2 months","3 months","6 months","1 year","2 years"].map(d => <option key={d} value={d}>{d}</option>)}
                            </select>
                          </div>
                        </div>
                      </div>
                      <div>
                        <label htmlFor="set-buffer-time" className="font-bebas text-xs tracking-widest text-sage block mb-2">BUFFER TIME</label>
                        <select id="set-buffer-time" value={settingsForm.bufferTime} onChange={e => setSettingsForm((f: any) => ({ ...f, bufferTime: e.target.value }))}
                          className="w-48 border border-gold/30 px-3 py-2 font-dm text-sm text-ink bg-white focus:outline-none focus:border-gold">
                          {["None","15 minutes","30 minutes","45 minutes","1 hour","2 hours"].map(d => <option key={d} value={d}>{d}</option>)}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* ── Operating Hours ── */}
                  <div className="dante-card p-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-4">OPERATING HOURS</h2>
                    <div className="space-y-3">
                      {(() => {
                        let hours: any[] = [];
                        try { hours = JSON.parse(settingsForm.operatingHours); } catch { hours = []; }
                        return hours.map((h: any, i: number) => (
                          <div key={h.day} className="flex items-center gap-4">
                            <div className="flex items-center gap-2 w-32">
                              <input type="checkbox" checked={h.enabled} id={`oh2-${i}`}
                                onChange={e => {
                                  const updated = [...hours]; updated[i] = { ...h, enabled: e.target.checked };
                                  setSettingsForm((f: any) => ({ ...f, operatingHours: JSON.stringify(updated) }));
                                }} className="w-4 h-4 accent-forest" />
                              <label htmlFor={`oh2-${i}`} className="font-dm text-sm text-ink">{h.day}</label>
                            </div>
                            <div className="flex items-center gap-2">
                              <div>
                                <label htmlFor={`oh2-${i}-start`} className="font-dm text-xs text-sage/60 block">Start Time</label>
                                <Input id={`oh2-${i}-start`} aria-label={`${h.day} start time`} type="time" value={h.start} disabled={!h.enabled}
                                  onChange={e => {
                                    const updated = [...hours]; updated[i] = { ...h, start: e.target.value };
                                    setSettingsForm((f: any) => ({ ...f, operatingHours: JSON.stringify(updated) }));
                                  }}
                                  className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold w-32 disabled:opacity-40" />
                              </div>
                              <div>
                                <label htmlFor={`oh2-${i}-end`} className="font-dm text-xs text-sage/60 block">End Time</label>
                                <Input id={`oh2-${i}-end`} aria-label={`${h.day} end time`} type="time" value={h.end} disabled={!h.enabled}
                                  onChange={e => {
                                    const updated = [...hours]; updated[i] = { ...h, end: e.target.value };
                                    setSettingsForm((f: any) => ({ ...f, operatingHours: JSON.stringify(updated) }));
                                  }}
                                  className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold w-32 disabled:opacity-40" />
                              </div>
                            </div>
                          </div>
                        ));
                      })()}
                    </div>
                  </div>

                  <button type="submit" disabled={updateSettings.isPending}
                    className="btn-forest font-bebas tracking-widest text-sm px-8 py-3 text-cream disabled:opacity-50">
                    {updateSettings.isPending ? "SAVING..." : "SAVE VENUE PROFILE"}
                  </button>
                </form>
              )}

              {/* ── SPACES SECTION ── */}
              {venueSettingsSection === "spaces" && (
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h2 className="font-cormorant text-xl font-semibold text-ink">Event Spaces</h2>
                  <button onClick={() => setShowAddSpace(true)} className="btn-forest font-bebas tracking-widest text-xs px-4 py-2 text-cream flex items-center gap-1">
                    <Plus className="w-3 h-3" /> ADD SPACE
                  </button>
                </div>
                {(spaces ?? []).length === 0 ? (
                  <div className="border border-dashed border-gold/20 p-6 text-center">
                    <p className="font-dm text-sage text-sm">No spaces added yet. Add your event rooms or areas.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {(spaces ?? []).map((s: any) => (
                      <div key={s.id} className="dante-card p-4 flex items-center justify-between">
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="w-3.5 h-3.5 rounded-sm flex-shrink-0 border border-black/10" aria-hidden
                            title={s.color ? "Custom calendar colour" : "Automatic calendar colour"}
                            style={{ background: spaceColor(s.name) ?? '#c9a84c' }} />
                          <div className="min-w-0">
                          <div className="font-cormorant font-semibold text-base text-ink">{s.name}</div>
                          <div className="font-dm text-xs text-ink/60">
                            {s.minCapacity && s.maxCapacity ? `${s.minCapacity}–${s.maxCapacity} guests` : s.maxCapacity ? `Up to ${s.maxCapacity} guests` : ""}
                            {Number(s.minSpend) > 0 ? ` · Min spend $${Number(s.minSpend).toLocaleString()}` : ""}
                            {Number(s.minSpendWeekend) > 0 ? ` · Fri & Sat $${Number(s.minSpendWeekend).toLocaleString()}` : ""}
                            {Number(s.packagesFromPp) > 0 ? ` · From $${Number(s.packagesFromPp).toLocaleString()} pp` : ""}
                            {s.showPricingOnForm ? " · Pricing shown on enquiry form" : ""}
                          </div>
                          {s.description && <div className="font-dm text-xs text-ink/60 mt-0.5">{s.description}</div>}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => { setEditingSpace(s); setEditSpaceForm({ name: s.name, description: s.description ?? '', minCapacity: s.minCapacity ? String(s.minCapacity) : '', maxCapacity: s.maxCapacity ? String(s.maxCapacity) : '', minSpend: s.minSpend ? String(s.minSpend) : '', minSpendWeekend: s.minSpendWeekend ? String(Number(s.minSpendWeekend)) : '', packagesFromPp: s.packagesFromPp ? String(Number(s.packagesFromPp)) : '', showPricingOnForm: !!s.showPricingOnForm, color: s.color ?? '' }); setShowEditSpace(true); }}
                            className="text-sage hover:text-forest-dark p-1"
                            title="Edit space"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => { if (confirm(`Delete "${s.name}"?`)) deleteSpace.mutate({ id: s.id }); }}
                            className="text-red-400 hover:text-red-600 p-1"
                            title="Delete space"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              )}

              </div>
              )}

              {/* ── EMAIL SUB-TAB ────────────────────────────── */}
              {settingsSubTab === "email" && (
              <div className="max-w-3xl mx-auto">
              <h1 className="font-cormorant text-3xl font-semibold text-ink mb-6">Email</h1>
              {/* Email / SMTP Settings */}
              <div className="border-gold/20">
                <h2 className="font-cormorant text-xl font-semibold text-ink mb-1">Email Notifications</h2>
                <p className="font-dm text-xs text-sage mb-4">When a new enquiry is submitted, VenueFlow emails you the details. Configure SMTP below so it can send on your behalf.</p>

                {/* Config status */}
                {(() => {
                  const missing = [];
                  if (!venueSettings?.smtpHost) missing.push('SMTP Host');
                  if (!venueSettings?.smtpUser) missing.push('Username');
                  if (!venueSettings?.smtpPass) missing.push('Password');
                  if (!venueSettings?.notificationEmail) missing.push('Notification Email (in Venue tab)');
                  const allGood = missing.length === 0;
                  return (
                    <div className={`flex items-start gap-3 p-3 mb-5 rounded border ${allGood ? 'bg-green-50 border-green-200' : 'bg-amber-50 border-amber-200'}`}>
                      <div className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${allGood ? 'bg-green-500' : 'bg-amber-400'}`} />
                      <div>
                        <p className={`font-dm text-sm font-medium ${allGood ? 'text-green-800' : 'text-amber-800'}`}>
                          {allGood ? 'Email notifications are configured' : 'Email notifications not yet configured'}
                        </p>
                        {!allGood && <p className="font-dm text-xs text-amber-700 mt-0.5">Missing: {missing.join(', ')}</p>}
                      </div>
                    </div>
                  );
                })()}

                {/* Google Workspace recommended setup */}
                <div className="bg-blue-50 border border-blue-200 rounded p-4 mb-5">
                  <p className="font-dm text-sm font-semibold text-blue-900 mb-1">📧 Recommended: Google Workspace / Gmail</p>
                  <p className="font-dm text-xs text-blue-800 mb-3">If your email is on Google Workspace or Gmail, sending through Google's servers guarantees delivery to your inbox — no spam filtering.</p>
                  <ol className="font-dm text-xs text-blue-800 space-y-1.5 list-decimal list-inside">
                    <li>Go to <strong>myaccount.google.com</strong> → Security → 2-Step Verification (enable if not already on)</li>
                    <li>Search for <strong>"App passwords"</strong> on that page → Create one called "VenueFlow"</li>
                    <li>Copy the 16-character password Google gives you</li>
                    <li>Fill in the fields below using the values in the grey box, paste the App Password in the password field</li>
                  </ol>
                  <div className="mt-3 bg-blue-100 rounded p-3 font-mono text-xs text-blue-900 space-y-1">
                    <div><span className="text-blue-700">SMTP Host:</span> smtp.gmail.com</div>
                    <div><span className="text-blue-700">Port:</span> 587</div>
                    <div><span className="text-blue-700">Username:</span> {venueSettings?.smtpUser || "you@yourvenue.co.nz"}</div>
                    <div><span className="text-blue-700">Password:</span> [16-char App Password from Google]</div>
                  </div>
                </div>

                <form ref={smtpFormRef} onInput={e => {
                  const name = (e.target as HTMLInputElement).name;
                  if (smtpErrors[name]) setSmtpErrors(({ [name]: _fixed, ...rest }) => rest);
                }} onSubmit={e => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  const errors = smtpSettingsErrors({ smtpHost: fd.get('smtpHost') as string, smtpPort: fd.get('smtpPort') as string, smtpFromEmail: fd.get('smtpFromEmail') as string });
                  setSmtpErrors(errors);
                  if (Object.keys(errors).length) { focusFirstError(errors, SMTP_FIELDS, smtpFormRef); return; }
                  updateSettings.mutate({
                    smtpHost: fd.get('smtpHost') as string || undefined,
                    smtpPort: fd.get('smtpPort') ? parseInt(fd.get('smtpPort') as string) : undefined,
                    smtpUser: fd.get('smtpUser') as string || undefined,
                    smtpPass: fd.get('smtpPass') as string || undefined,
                    smtpFromName: fd.get('smtpFromName') as string || undefined,
                    smtpFromEmail: fd.get('smtpFromEmail') as string || undefined,
                    smtpSecure: fd.get('smtpSecure') === 'on' ? 1 : 0,
                  });
                }} className="grid md:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="smtp-host" className="font-bebas text-xs tracking-widest text-sage block mb-1">SMTP HOST</label>
                    <Input id="smtp-host" name="smtpHost" defaultValue={venueSettings?.smtpHost ?? ''} placeholder="smtp.gmail.com"
                      className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                    {smtpErrors.smtpHost && <p id="smtpHost-error" className="font-dm text-xs text-red-700 mt-1">{smtpErrors.smtpHost}</p>}
                  </div>
                  <div>
                    <label htmlFor="smtp-port" className="font-bebas text-xs tracking-widest text-sage block mb-1">SMTP PORT</label>
                    <Input id="smtp-port" name="smtpPort" type="number" defaultValue={venueSettings?.smtpPort ?? 587} placeholder="587"
                      className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                    {smtpErrors.smtpPort && <p id="smtpPort-error" className="font-dm text-xs text-red-700 mt-1">{smtpErrors.smtpPort}</p>}
                  </div>
                  <div>
                    <label htmlFor="smtp-user" className="font-bebas text-xs tracking-widest text-sage block mb-1">USERNAME (your Google Workspace email)</label>
                    <Input id="smtp-user" name="smtpUser" inputMode="email" autoComplete="off" defaultValue={venueSettings?.smtpUser ?? ''} placeholder="you@yourvenue.co.nz"
                      className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                  </div>
                  <div>
                    <label htmlFor="smtp-pass" className="font-bebas text-xs tracking-widest text-sage block mb-1">PASSWORD (Google App Password — 16 chars)</label>
                    <Input id="smtp-pass" name="smtpPass" type="password" autoComplete="new-password" defaultValue={venueSettings?.smtpPass ?? ''} placeholder="xxxx xxxx xxxx xxxx"
                      className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                  </div>
                  <div>
                    <label htmlFor="smtp-from-name" className="font-bebas text-xs tracking-widest text-sage block mb-1">FROM NAME (shown in inbox)</label>
                    <Input id="smtp-from-name" name="smtpFromName" defaultValue={venueSettings?.smtpFromName ?? ''} placeholder="Your Venue Events"
                      className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                  </div>
                  <div>
                    <label htmlFor="smtp-from-email" className="font-bebas text-xs tracking-widest text-sage block mb-1">FROM EMAIL ADDRESS</label>
                    <Input id="smtp-from-email" name="smtpFromEmail" inputMode="email" defaultValue={venueSettings?.smtpFromEmail ?? ''} placeholder="you@yourvenue.co.nz"
                      className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                    {smtpErrors.smtpFromEmail && <p id="smtpFromEmail-error" className="font-dm text-xs text-red-700 mt-1">{smtpErrors.smtpFromEmail}</p>}
                  </div>
                  <div className="md:col-span-2 flex items-center gap-3">
                    <input type="checkbox" name="smtpSecure" id="smtpSecure" defaultChecked={(venueSettings?.smtpSecure ?? 0) === 1}
                      className="w-4 h-4 accent-forest" />
                    <label htmlFor="smtpSecure" className="font-dm text-sm text-ink">Use SSL (port 465) — leave unchecked for STARTTLS (port 587, recommended for Gmail)</label>
                  </div>
                  <div className="md:col-span-2 flex flex-wrap items-center gap-3">
                    <button type="submit" disabled={updateSettings.isPending}
                      className="btn-forest font-bebas tracking-widest text-sm px-8 py-3 text-cream disabled:opacity-50">
                      {updateSettings.isPending ? "SAVING..." : "SAVE EMAIL SETTINGS"}
                    </button>
                    <button type="button" disabled={testEmailMutation.isPending}
                      onClick={() => {
                        const email = venueSettings?.notificationEmail || venueSettings?.smtpUser;
                        if (!email) { toast.error("Set a Notification Email in Venue Settings first"); return; }
                        testEmailMutation.mutate({ toEmail: email });
                      }}
                      className="font-bebas tracking-widest text-sm px-6 py-3 border border-gold/40 text-ink hover:bg-gold/10 transition-colors disabled:opacity-50">
                      {testEmailMutation.isPending ? "SENDING..." : "SEND TEST EMAIL"}
                    </button>
                    <p className="font-dm text-xs text-sage/60 w-full md:w-auto">Save first, then send a test to confirm delivery.</p>
                  </div>
                </form>
              </div>

              {/* ── Email inbox (client replies → enquiry timeline) ──────── */}
              <InboxSettingsCard />
              <ProposalEmailSettings />

              {/* ── Email Signatures ────────────────────────────────────── */}
              <div className="mt-8">
                <h2 className="font-cormorant text-xl font-semibold text-ink mb-1">Email Signatures</h2>
                <p className="font-dm text-xs text-sage mb-4">
                  Create one signature per person or team. When you send an email you pick which one to use — it sets the
                  sender name, the reply-to address and the sign-off. Emails still send through your connected email account.
                </p>
                <div className="space-y-5">
                  {(settingsForm?.emailSignatures ?? []).map((sig: any, idx: number) => {
                    const patch = (changes: any) => setSettingsForm((f: any) => ({
                      ...f,
                      emailSignatures: (f.emailSignatures ?? []).map((s: any, i: number) => i === idx ? { ...s, ...changes } : s),
                    }));
                    return (
                      <div key={sig.id ?? idx} className="border border-gold/25 bg-white p-4 space-y-3">
                        <div className="flex items-center justify-between gap-3">
                          <input
                            value={sig.label ?? ""}
                            onChange={e => patch({ label: e.target.value })}
                            placeholder="Name this signature (e.g. Ana-Maria, Events Team)"
                            aria-label="Signature name"
                            className="flex-1 min-w-0 rounded-none border border-gold/30 focus:outline-none focus:border-gold font-dm text-sm font-semibold px-3 py-2 bg-white"
                          />
                          <button
                            type="button"
                            onClick={() => setSettingsForm((f: any) => ({ ...f, emailSignatures: (f.emailSignatures ?? []).filter((_: any, i: number) => i !== idx) }))}
                            className="flex-none text-ink/65 hover:text-red-500 transition-colors"
                            title="Remove this signature"
                          ><Trash2 className="w-4 h-4" /></button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <p className="font-bebas tracking-widest text-[11px] text-sage mb-1">SENDER NAME (shown on the email)</p>
                            <input
                              value={sig.fromName ?? ""}
                              aria-label="Sender name (shown on the email)"
                              onChange={e => patch({ fromName: e.target.value })}
                              placeholder="e.g. Alex at Your Venue"
                              className="w-full rounded-none border border-gold/30 focus:outline-none focus:border-gold font-dm text-sm px-3 py-2 bg-white"
                            />
                          </div>
                          <div>
                            <p className="font-bebas tracking-widest text-[11px] text-sage mb-1">REPLY-TO EMAIL (where replies go)</p>
                            <input
                              type="email"
                              value={sig.replyTo ?? ""}
                              aria-label="Reply-to email (where replies go)"
                              onChange={e => patch({ replyTo: e.target.value })}
                              placeholder="e.g. events@yourvenue.co.nz"
                              className="w-full rounded-none border border-gold/30 focus:outline-none focus:border-gold font-dm text-sm px-3 py-2 bg-white"
                            />
                          </div>
                        </div>
                        <div>
                          <p className="font-bebas tracking-widest text-[11px] text-sage mb-1">JOB TITLE (shown under the name)</p>
                          <input
                            value={sig.title ?? ""}
                            aria-label="Job title (shown under the name)"
                            onChange={e => patch({ title: e.target.value })}
                            placeholder="e.g. Events Manager"
                            className="w-full rounded-none border border-gold/30 focus:outline-none focus:border-gold font-dm text-sm px-3 py-2 bg-white"
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <p className="font-bebas tracking-widest text-[11px] text-sage mb-1">PHOTO OF THE PERSON</p>
                            <div className="flex items-center gap-3">
                              {sig.photo && (
                                <div className="relative flex-shrink-0">
                                  <img src={sig.photo} alt="Signature headshot" className="h-14 w-14 rounded-full object-cover border border-gold/20" />
                                  <button
                                    type="button"
                                    onClick={() => patch({ photo: "" })}
                                    className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-red-500 text-white text-[11px] flex items-center justify-center leading-none hover:bg-red-600"
                                  >✕</button>
                                </div>
                              )}
                              <label className="border border-dashed border-gold/40 px-4 py-2.5 cursor-pointer hover:bg-gold/5 transition-colors flex items-center gap-2">
                                <span className="font-bebas tracking-widest text-xs text-sage">{sig.photo ? "CHANGE PHOTO" : "UPLOAD PHOTO"}</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  aria-label={sig.photo ? "Change signature photo" : "Upload signature photo"}
                                  className="sr-only"
                                  onChange={e => {
                                    const file = e.target.files?.[0];
                                    if (!file) return;
                                    const reader = new FileReader();
                                    reader.onload = () => patch({ photo: reader.result as string });
                                    reader.readAsDataURL(file);
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            </div>
                          </div>
                          <div>
                            <p className="font-bebas tracking-widest text-[11px] text-sage mb-1">LOGO (venue / brand)</p>
                            <div className="flex items-center gap-3">
                              {sig.signatureLogo && (
                                <div className="relative flex-shrink-0">
                                  <img src={sig.signatureLogo} alt="Signature logo" className="h-14 w-auto object-contain border border-gold/20 bg-white p-1" />
                                  <button
                                    type="button"
                                    onClick={() => patch({ signatureLogo: "" })}
                                    className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-red-500 text-white text-[11px] flex items-center justify-center leading-none hover:bg-red-600"
                                  >✕</button>
                                </div>
                              )}
                              <label className="border border-dashed border-gold/40 px-4 py-2.5 cursor-pointer hover:bg-gold/5 transition-colors flex items-center gap-2">
                                <span className="font-bebas tracking-widest text-xs text-sage">{sig.signatureLogo ? "CHANGE LOGO" : "UPLOAD LOGO"}</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  aria-label={sig.signatureLogo ? "Change signature logo" : "Upload signature logo"}
                                  className="sr-only"
                                  onChange={e => {
                                    const file = e.target.files?.[0];
                                    if (!file) return;
                                    const reader = new FileReader();
                                    reader.onload = () => patch({ signatureLogo: reader.result as string });
                                    reader.readAsDataURL(file);
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            </div>
                            <p className="font-dm text-[11px] text-ink/45 mt-1">Leave blank to use your venue logo automatically.</p>
                          </div>
                        </div>
                        <div>
                          <p className="font-bebas tracking-widest text-[11px] text-sage mb-1">SIGN-OFF TEXT</p>
                          <Textarea
                            value={sig.signature ?? ""}
                            aria-label="Sign-off text"
                            onChange={e => patch({ signature: e.target.value })}
                            rows={4}
                            placeholder={`e.g.\n\nKind regards,\nAlex Smith\nYour Venue Events\nph: 03 123 4567 | www.yourvenue.co.nz`}
                            className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold font-dm text-sm resize-none"
                          />
                        </div>
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => setSettingsForm((f: any) => ({
                      ...f,
                      emailSignatures: [
                        ...(f.emailSignatures ?? []),
                        { id: `sig-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, label: "", fromName: "", replyTo: "", signature: "", signatureLogo: "", title: "", photo: "" },
                      ],
                    }))}
                    className="border border-dashed border-gold/40 px-4 py-2.5 cursor-pointer hover:bg-gold/5 transition-colors flex items-center gap-2 font-bebas tracking-widest text-xs text-sage"
                  >
                    <Plus className="w-3.5 h-3.5" /> ADD SIGNATURE
                  </button>

                  <div>
                    <button
                      type="button"
                      onClick={() => updateSettings.mutate({ emailSignatures: (settingsForm?.emailSignatures ?? []).filter((s: any) => (s.label ?? "").trim() || (s.fromName ?? "").trim()) })}
                      disabled={updateSettings.isPending}
                      className="btn-forest font-bebas tracking-widest text-sm px-8 py-3 text-cream disabled:opacity-50"
                    >
                      {updateSettings.isPending ? "SAVING..." : "SAVE SIGNATURES"}
                    </button>
                  </div>
                </div>
              </div>

              {/* Email Templates — create, edit, delete, starter set */}
              <EmailTemplatesSettings />
              </div>
              )}

              {/* ── PROPOSAL/TEMPLATES SUB-TAB ────────────────── */}
              {settingsSubTab === "templates" && (
              <div>
              <h1 className="font-cormorant text-3xl font-semibold text-ink mb-6">Templates</h1>
              <div className="mt-0">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="font-cormorant text-xl font-semibold text-ink">Checklist Templates</h2>
                  <button onClick={() => setShowChecklistForm(v => !v)}
                    className="btn-forest font-bebas tracking-widest text-xs px-4 py-2 text-cream flex items-center gap-1">
                    <Plus className="w-3 h-3" /> {showChecklistForm ? 'CANCEL' : 'NEW TEMPLATE'}
                  </button>
                </div>
                <p className="font-dm text-xs text-sage mb-4">Create reusable event-day checklists. Assign them to bookings to generate event-specific task lists for your staff.</p>

                {showChecklistForm && (
                  <ChecklistTemplateForm
                    initial={checklistForm}
                    submitLabel="SAVE TEMPLATE"
                    pendingLabel="SAVING..."
                    pending={createChecklistTemplate.isPending}
                    onSubmit={v => {
                      setChecklistForm(v);
                      createChecklistTemplate.mutate({ name: v.name, description: v.description || undefined, items: templateItemsFromText(v.items) });
                    }}
                  />
                )}

                {(checklistTemplates ?? []).length === 0 && !showChecklistForm ? (
                  <div className="border border-dashed border-gold/20 p-6 text-center">
                    <p className="font-dm text-sage text-sm">No checklist templates yet. Create one to assign to bookings.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {(checklistTemplates ?? []).map((t: any) => {
                      const items = Array.isArray(t.items) ? t.items : [];
                      if (editingTemplateId === t.id) {
                        return (
                          <ChecklistTemplateForm
                            key={t.id}
                            heading={`Edit template: ${t.name}`}
                            initial={{ name: t.name ?? "", description: t.description ?? "", items: templateItemsToText(items) }}
                            submitLabel="SAVE"
                            pendingLabel="SAVING..."
                            pending={updateChecklistTemplate.isPending}
                            onSubmit={v => updateChecklistTemplate.mutate({ id: t.id, name: v.name, description: v.description, items: templateItemsFromText(v.items, items) })}
                            onCancel={() => closeTemplateEdit(t.id)}
                            autoFocus
                            className="dante-card p-4"
                          />
                        );
                      }
                      return (
                        <div key={t.id} className="dante-card p-4">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-cormorant font-semibold text-base text-ink">{t.name}</div>
                              {t.description && <div className="font-dm text-xs text-ink/60 mt-0.5">{t.description}</div>}
                              <div className="font-dm text-xs text-sage mt-1">{items.length} item{items.length !== 1 ? 's' : ''}</div>
                              <div className="mt-2 space-y-1">
                                {items.slice(0, 5).map((item: any, i: number) => (
                                  <div key={i} className="flex items-center gap-2">
                                    <div className="w-3.5 h-3.5 border border-sage/40 flex-shrink-0" />
                                    <span className="font-dm text-xs text-ink/70">{item.text}</span>
                                  </div>
                                ))}
                                {items.length > 5 && <div className="font-dm text-xs text-sage">+{items.length - 5} more items...</div>}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 flex-shrink-0">
                              <button type="button" aria-label={`Edit template: ${t.name}`} title="Edit template"
                                ref={el => { if (el) templateEditButtons.current.set(t.id, el); else templateEditButtons.current.delete(t.id); }}
                                onClick={() => setEditingTemplateId(t.id)}
                                className="inline-flex items-center justify-center w-8 h-8 pointer-coarse:w-11 pointer-coarse:h-11 rounded text-forest hover:bg-linen focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-forest">
                                <Pencil className="w-4 h-4" aria-hidden="true" />
                              </button>
                              <button type="button" aria-label={`Delete template: ${t.name}`} title="Delete template" onClick={() => { if (confirm(`Delete the template "${t.name}"?`)) deleteChecklistTemplate.mutate({ id: t.id }); }}
                                className="inline-flex items-center justify-center w-8 h-8 pointer-coarse:w-11 pointer-coarse:h-11 rounded text-stone-600 hover:text-tomato hover:bg-red-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-forest">
                                <Trash2 className="w-4 h-4" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              </div>
              )}

              {/* ── MENU SUB-TAB (Menus & Floor Plans) ──────────── */}
              {settingsSubTab === "lead-form" && (
              <div className="max-w-3xl mx-auto">
                <div className="flex items-center justify-between mb-4">
                  <h1 className="font-cormorant text-3xl font-semibold text-ink">Contact Form</h1>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => { navigator.clipboard.writeText(`${window.location.origin}/enquire/${venueSettings?.slug || ''}`); toast.success('Form link copied!'); }}
                      className="flex items-center gap-2 border border-gold/30 text-ink text-sm px-4 py-2 hover:bg-gold/10 font-bebas tracking-widest">
                      <Copy className="w-4 h-4" /> COPY LINK
                    </button>
                    <a href={`/enquire/${venueSettings?.slug || ''}`} target="_blank" rel="noopener noreferrer"
                      className="btn-forest font-bebas tracking-widest text-xs px-4 py-2 text-cream flex items-center gap-1.5">
                      <ExternalLink className="w-3.5 h-3.5" /> OPEN FORM
                    </a>
                  </div>
                </div>
                {/* Form address (slug) — the venue owns this, so their embed
                    URL names them instead of falling back to a bare
                    /enquire?embed=1. Saved on its own so it's set before the
                    embed code below can appear. */}
                {settingsForm && (
                  <div className="dante-card p-4 md:p-6 mb-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-1">FORM ADDRESS</h2>
                    <p className="font-dm text-xs text-ink/60 mb-3">Your enquiry form's public web address. It names your venue in the link and the embed code below.</p>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-dm text-sm text-ink/60 whitespace-nowrap">{window.location.origin}/enquire/</span>
                      <input
                        value={settingsForm.slug ?? ''}
                        onChange={e => setSettingsForm((f: any) => ({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '') }))}
                        aria-label="Form address slug"
                        placeholder={(settingsForm.name || venueSettings?.name || 'your-venue').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}
                        className="flex-1 min-w-[160px] rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-forest text-sm px-2 py-1.5 font-mono" />
                      <Button
                        type="button"
                        disabled={updateSettings.isPending}
                        onClick={async () => {
                          const fallback = (settingsForm.name || venueSettings?.name || 'venue').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
                          const slug = (settingsForm.slug ?? '').trim() || fallback;
                          try {
                            await updateSettings.mutateAsync({ slug });
                            await refetchSettings();
                            toast.success('Form address saved');
                          } catch (err: any) {
                            toast.error(err?.message ?? 'Could not save the form address');
                          }
                        }}
                        className="bg-forest hover:bg-forest/90 text-white font-bebas tracking-widest text-xs rounded-none px-4">
                        Save
                      </Button>
                    </div>
                  </div>
                )}
                {/* Embed code + customiser — one-line <script> (recommended) or the
                    legacy <iframe> snippet, kept working for existing customers. */}
                {venueSettings?.slug && (() => {
                  const esc = (s: string) => s.replace(/"/g, "&quot;");
                  const cleanHex = embedAccent.replace(/^#/, "").trim();
                  const accentValid = /^[0-9a-fA-F]{3,8}$/.test(cleanHex);
                  const h = parseInt(embedHeight) || 640;
                  const FONTS = ["", "Inter", "Lora", "Montserrat", "Playfair Display", "Poppins", "Roboto", "Cormorant Garamond", "DM Sans", "Open Sans"];
                  // Max-width: raw value for the script's data-max-width, and a
                  // resolved CSS length for the legacy iframe's inline style.
                  const mwRaw = embedMaxWidth.trim();
                  const mwCss = !mwRaw ? "520px"
                    : (mwRaw === "none" || mwRaw === "full" || mwRaw === "0") ? "none"
                    : /^\d+$/.test(mwRaw) ? `${mwRaw}px` : mwRaw;

                  // Legacy iframe snippet — unchanged, still works for anyone who
                  // already has it pasted in.
                  const params = new URLSearchParams({ embed: "1" });
                  if (accentValid) params.set("accent", cleanHex);
                  if (embedFont.trim()) params.set("font", embedFont.trim());
                  const embedUrl = `${window.location.origin}/enquire/${venueSettings.slug}?${params.toString()}`;
                  const iframeCode = `<iframe id="vf-enquiry"\n  src="${embedUrl}"\n  width="100%"\n  height="${h}"\n  frameborder="0"\n  style="border:none;max-width:${mwCss};"\n  title="Event Enquiry Form"></iframe>\n<script>\n  window.addEventListener('message', function (e) {\n    if (e.data && e.data.type === 'vf-embed-height' && e.data.height) {\n      var f = document.getElementById('vf-enquiry');\n      if (f) f.style.height = e.data.height + 'px';\n    }\n  });\n</script>`;

                  // Recommended: one <script> tag. embed.js builds the iframe,
                  // wires resize + conversion tracking, and captures gclid/UTM
                  // params off the venue's own page — none of that needs a
                  // second snippet or any manual wiring.
                  const scriptAttrs = [`data-venue="${esc(venueSettings.slug)}"`];
                  if (accentValid) scriptAttrs.push(`data-accent="${cleanHex}"`);
                  if (embedFont.trim()) scriptAttrs.push(`data-font="${esc(embedFont.trim())}"`);
                  if (h !== 640) scriptAttrs.push(`data-height="${h}"`);
                  if (mwRaw) scriptAttrs.push(`data-max-width="${esc(mwRaw)}"`);
                  if (embedLayout) scriptAttrs.push(`data-layout="${embedLayout}"`);
                  if (embedPlacement) scriptAttrs.push(`data-placement="${embedPlacement}"`);
                  if (embedPrefillEventType.trim()) scriptAttrs.push(`data-event-type="${esc(embedPrefillEventType.trim())}"`);
                  if (embedGadsLabel.trim()) scriptAttrs.push(`data-gads-label="${esc(embedGadsLabel.trim())}"`);
                  const scriptCode = `<script src="${window.location.origin}/embed.js"\n  ${scriptAttrs.join('\n  ')}></script>`;

                  const activeCode = embedSnippetTab === "script" ? scriptCode : iframeCode;
                  return (
                    <div className="mb-6 bg-sage-tint border border-sage-green/20 rounded-xl p-4">
                      <div className="flex items-center justify-between mb-3">
                        <div>
                          <p className="font-inter font-semibold text-sm text-gray-900">Embed on your website</p>
                          <p className="font-inter text-xs text-gray-700 mt-0.5">Customise the look, then copy the code into your website HTML.</p>
                        </div>
                        <button
                          onClick={() => { navigator.clipboard.writeText(activeCode); toast.success('Embed code copied!'); }}
                          className="flex items-center gap-1.5 font-inter text-xs font-semibold px-3 py-2 bg-sage-green text-white rounded-lg hover:bg-sage-dark transition-colors flex-shrink-0 ml-4">
                          <Copy className="w-3.5 h-3.5" /> Copy Code
                        </button>
                      </div>

                      {/* Snippet tab */}
                      <div className="flex gap-1 mb-3">
                        <button type="button" onClick={() => setEmbedSnippetTab("script")} aria-pressed={embedSnippetTab === "script"}
                          className={`font-inter text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors ${embedSnippetTab === "script" ? "bg-sage-green text-white" : "bg-white text-gray-500 border border-border hover:bg-sage-tint"}`}>
                          One line (recommended)
                        </button>
                        <button type="button" onClick={() => setEmbedSnippetTab("iframe")} aria-pressed={embedSnippetTab === "iframe"}
                          className={`font-inter text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors ${embedSnippetTab === "iframe" ? "bg-sage-green text-white" : "bg-white text-gray-500 border border-border hover:bg-sage-tint"}`}>
                          Advanced (iframe)
                        </button>
                      </div>

                      {/* Customiser controls */}
                      <div className="grid grid-cols-3 gap-3 mb-3">
                        <div>
                          <label htmlFor="embed-accent" className="font-bebas tracking-widest text-[11px] text-gray-700 block mb-1">ACCENT COLOUR</label>
                          <div className="flex items-center gap-1.5">
                            <input id="embed-accent" type="color" value={accentValid ? `#${cleanHex}` : (venueSettings?.primaryColor || "#2D4A3E")}
                              aria-label="Accent colour"
                              onChange={e => setEmbedAccent(e.target.value.replace(/^#/, ""))}
                              className="w-8 h-8 border border-border rounded cursor-pointer flex-shrink-0" />
                            <input type="text" value={embedAccent} onChange={e => setEmbedAccent(e.target.value)}
                              aria-label="Accent colour hex value"
                              placeholder="(saved)" className="w-full border border-border rounded px-2 py-1 text-xs font-mono focus:outline-none focus:border-sage-green" />
                          </div>
                        </div>
                        <div>
                          <label htmlFor="embed-font" className="font-bebas tracking-widest text-[11px] text-gray-700 block mb-1">FONT</label>
                          <select id="embed-font" value={embedFont} onChange={e => setEmbedFont(e.target.value)}
                            aria-label="Font"
                            className="w-full border border-border rounded px-2 py-1.5 text-xs bg-white focus:outline-none focus:border-sage-green">
                            {FONTS.map(f => <option key={f} value={f}>{f || "Default (saved)"}</option>)}
                          </select>
                        </div>
                        <div>
                          <label htmlFor="embed-height" className="font-bebas tracking-widest text-[11px] text-gray-700 block mb-1">START HEIGHT</label>
                          <input id="embed-height" type="number" value={embedHeight} onChange={e => setEmbedHeight(e.target.value)} min={300}
                            aria-label="Start height in pixels"
                            className="w-full border border-border rounded px-2 py-1.5 text-xs focus:outline-none focus:border-sage-green" />
                        </div>
                        <div>
                          <label htmlFor="embed-max-width" className="font-bebas tracking-widest text-[11px] text-gray-700 block mb-1">MAX WIDTH</label>
                          <input id="embed-max-width" type="text" value={embedMaxWidth} onChange={e => setEmbedMaxWidth(e.target.value.replace(/[^0-9a-z]/gi, ""))}
                            aria-label="Max width in pixels, or none for full width"
                            placeholder="520 · none = full"
                            className="w-full border border-border rounded px-2 py-1.5 text-xs focus:outline-none focus:border-sage-green" />
                        </div>
                      </div>

                      {embedSnippetTab === "script" && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3">
                          <div>
                            <label htmlFor="embed-layout" className="font-bebas tracking-widest text-[11px] text-gray-700 block mb-1">LAYOUT</label>
                            <select id="embed-layout" value={embedLayout} onChange={e => setEmbedLayout(e.target.value as "" | "compact")}
                              aria-label="Layout"
                              className="w-full border border-border rounded px-2 py-1.5 text-xs bg-white focus:outline-none focus:border-sage-green">
                              <option value="">3 steps (default)</option>
                              <option value="compact">Compact — one scrolling form</option>
                            </select>
                          </div>
                          <div>
                            <label htmlFor="embed-placement" className="font-bebas tracking-widest text-[11px] text-gray-700 block mb-1">PLACEMENT</label>
                            <select id="embed-placement" value={embedPlacement} onChange={e => setEmbedPlacement(e.target.value as "" | "floating")}
                              aria-label="Placement"
                              className="w-full border border-border rounded px-2 py-1.5 text-xs bg-white focus:outline-none focus:border-sage-green">
                              <option value="">Inline (default)</option>
                              <option value="floating">Floating bubble</option>
                            </select>
                          </div>
                          <div>
                            <label htmlFor="embed-prefill" className="font-bebas tracking-widest text-[11px] text-gray-700 block mb-1">PREFILL EVENT TYPE</label>
                            <input id="embed-prefill" type="text" value={embedPrefillEventType} onChange={e => setEmbedPrefillEventType(e.target.value)}
                              aria-label="Prefill event type"
                              placeholder="e.g. Christmas Party" className="w-full border border-border rounded px-2 py-1.5 text-xs focus:outline-none focus:border-sage-green" />
                          </div>
                          <div>
                            <label htmlFor="embed-gads-label" className="font-bebas tracking-widest text-[11px] text-gray-700 block mb-1">GOOGLE ADS LABEL</label>
                            <input id="embed-gads-label" type="text" value={embedGadsLabel} onChange={e => setEmbedGadsLabel(e.target.value)}
                              aria-label="Google Ads label (the conversion label)"
                              placeholder="AW-XXXXXXX/yyyy" className="w-full border border-border rounded px-2 py-1.5 text-xs font-mono focus:outline-none focus:border-sage-green" />
                          </div>
                        </div>
                      )}

                      <pre className="bg-white border border-border rounded-lg p-3 text-xs font-mono text-gray-700 overflow-x-auto whitespace-pre-wrap break-all select-all">{activeCode}</pre>

                      {embedSnippetTab === "script" ? (
                        <div className="mt-2 space-y-1">
                          <p className="font-inter text-[12px] text-gray-600">
                            This one tag builds the form, auto-resizes it, and captures which ad (Google, Facebook, or a utm_ link) sent the enquiry — stored on the lead automatically, no setup needed.
                          </p>
                          <p className="font-inter text-[12px] text-gray-600">
                            Run Google Ads? Paste your conversion label above (Google Ads → Goals → Conversions → your action → "Use Google tag") and every submission reports as a conversion automatically — as long as your site already has the Google tag (gtag.js) installed.
                          </p>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2 mt-2">
                          <a href={embedUrl} target="_blank" rel="noopener noreferrer"
                            className="font-inter text-xs text-sage-dark hover:underline flex items-center gap-1">
                            <ExternalLink className="w-3 h-3" /> Preview this embed
                          </a>
                          <span className="text-gray-300">·</span>
                          <span className="font-inter text-[12px] text-gray-600">The iframe auto-resizes to fit each step (the script below handles it). Leave colour/font blank to use saved branding.</span>
                        </div>
                      )}
                    </div>
                  );
                })()}

              {settingsForm && (
              <form onSubmit={e => {
                e.preventDefault();
                updateSettings.mutate({
                  logoUrl: settingsForm.logoUrl,
                  primaryColor: settingsForm.primaryColor,
                  formFont: settingsForm.formFont,
                  formGalleryImages: settingsForm.formGalleryImages,
                  leadFormTitle: settingsForm.leadFormTitle,
                  leadFormSubtitle: settingsForm.leadFormSubtitle,
                  logoScale: settingsForm.logoScale,
                  galleryPhotoHeight: settingsForm.galleryPhotoHeight,
                  formPageBg: settingsForm.formPageBg,
                  formPageBgImage: settingsForm.formPageBgImage || undefined,
                  formCardBg: settingsForm.formCardBg,
                  formButtonColor: settingsForm.formButtonColor || undefined,
                  formSuccessMessage: settingsForm.formSuccessMessage || undefined,
                  enquiryAutoReplyEnabled: settingsForm.enquiryAutoReplyEnabled ? 1 : 0,
                  enquiryAutoReplyMessage: settingsForm.enquiryAutoReplyMessage || undefined,
                  showAvailabilityOnForm: settingsForm.showAvailabilityOnForm ? 1 : 0,
                  walkthroughEnabled: settingsForm.walkthroughEnabled ? 1 : 0,
                  walkthroughDays: [...(settingsForm.walkthroughDays ?? [])].sort().join(","),
                  walkthroughStart: settingsForm.walkthroughStart,
                  walkthroughEnd: settingsForm.walkthroughEnd,
                  walkthroughSlotMinutes: Number(settingsForm.walkthroughSlotMinutes) || 30,
                  walkthroughDaysAhead: Number(settingsForm.walkthroughDaysAhead) || 14,
                  ...(formFields ? { customFormFields: JSON.stringify(formFields) } : {}),
                });
              }} className="space-y-4">

                {/* ── BRANDING ── */}
                <div className="dante-card p-5 space-y-5">
                  <h2 className="font-bebas text-xs tracking-widest text-sage">BRANDING</h2>

                  {/* Logo */}
                  <div className="space-y-3">
                    <div className="flex items-start gap-4">
                      <div className="w-24 h-24 rounded border-2 border-dashed border-gold/40 flex items-center justify-center overflow-hidden bg-gray-50 flex-shrink-0" style={{ padding: '4px' }}>
                        {settingsForm.logoUrl ? (
                          <img src={settingsForm.logoUrl} alt="logo" style={{ width: `${settingsForm.logoScale ?? 100}%`, height: `${settingsForm.logoScale ?? 100}%`, objectFit: 'contain' }} />
                        ) : (
                          <span className="text-[12px] text-gray-600 text-center px-1">No logo</span>
                        )}
                      </div>
                      <div className="flex-1">
                        <label className="font-bebas text-xs tracking-widest text-sage block mb-1">LOGO</label>
                        <input type="file" accept="image/*"
                          aria-label="Upload logo"
                          onChange={async e => {
                            const file = e.target.files?.[0]; if (!file) return;
                            try {
                              const dataUrl = await compressToDataUrl(file, 400, 400, 0.90);
                              setSettingsForm((f: any) => ({ ...f, logoUrl: dataUrl }));
                              toast.success('Logo uploaded!');
                            } catch { toast.error('Logo upload failed.'); }
                          }}
                          className="block w-full text-sm text-gray-500 file:mr-3 file:py-1.5 file:px-3 file:border file:border-gold/30 file:text-xs file:font-bebas file:tracking-widest file:bg-transparent file:text-ink hover:file:bg-gold/10 cursor-pointer" />
                        <p className="font-dm text-xs text-ink/60 mt-1">PNG, JPG or SVG. Recommended: square format.</p>
                        {settingsForm.logoUrl && (
                          <button type="button" onClick={() => setSettingsForm((f: any) => ({ ...f, logoUrl: '' }))}
                            className="mt-1 font-dm text-xs text-red-400 hover:text-red-600">Remove logo</button>
                        )}
                      </div>
                    </div>
                    {settingsForm.logoUrl && (
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label htmlFor="form-logo-size" className="font-bebas text-xs tracking-widest text-sage">LOGO SIZE</label>
                          <span className="font-dm text-xs text-ink/70">{settingsForm.logoScale ?? 100}%</span>
                        </div>
                        <input id="form-logo-size" type="range" min={30} max={200} step={5}
                          aria-label="Logo size percentage"
                          value={settingsForm.logoScale ?? 100}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, logoScale: Number(e.target.value) }))}
                          className="w-full accent-sage-green" />
                        <div className="flex justify-between font-dm text-[12px] text-ink/65 mt-0.5">
                          <span>Smaller</span><span>Larger</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Colour + Font row */}
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="form-header-colour" className="font-bebas text-xs tracking-widest text-sage block mb-2">HEADER COLOUR</label>
                      <div className="flex items-center gap-2">
                        <input id="form-header-colour" type="color" value={settingsForm.primaryColor ?? '#2D4A3E'}
                          aria-label="Header colour"
                          onChange={e => setSettingsForm((f: any) => ({ ...f, primaryColor: e.target.value }))}
                          className="w-10 h-10 rounded border border-gold/30 cursor-pointer p-0.5" />
                        <Input value={settingsForm.primaryColor ?? '#2D4A3E'}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, primaryColor: e.target.value }))}
                          aria-label="Header colour hex value"
                          placeholder="#2D4A3E" className="w-28 rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold font-mono text-sm" />
                      </div>
                    </div>
                    <div>
                      <label className="font-bebas text-xs tracking-widest text-sage block mb-2 flex items-center gap-1"><Type className="w-3 h-3" /> FONT</label>
                      <div className="grid grid-cols-2 gap-2">
                        {FORM_FONTS.map(font => (
                          <button key={font.key} type="button"
                            onClick={() => setSettingsForm((f: any) => ({ ...f, formFont: font.key }))}
                            className={`text-left px-3 py-2 border text-xs transition-colors ${(settingsForm.formFont ?? 'inter') === font.key ? 'border-forest bg-forest/5 text-forest' : 'border-gold/30 hover:border-gold/60'}`}>
                            <div className="font-dm font-semibold">{font.label}</div>
                            <div className="text-ink/65">{font.sub}</div>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Live preview */}
                  <div className="border border-gold/20 overflow-hidden rounded">
                    <div className="px-6 py-5 text-center" style={{ backgroundColor: settingsForm.primaryColor ?? '#2D4A3E' }}>
                      {settingsForm.logoUrl && (
                        <div className="flex justify-center mb-2">
                          <img src={settingsForm.logoUrl} alt="logo" style={{ height: `${Math.round((settingsForm.logoScale ?? 100) * 0.4)}px`, width: 'auto', objectFit: 'contain', maxWidth: '100%' }} />
                        </div>
                      )}
                      <div className="text-base font-bold text-white">{venueSettings?.name ?? 'Your Venue'}</div>
                      <div className="text-sm text-white mt-0.5">{settingsForm.leadFormTitle || 'Book Your Event'}</div>
                    </div>
                    <div className="bg-gray-50 py-1.5 text-center text-[11px] text-gray-600 font-bebas tracking-widest">HEADER PREVIEW</div>
                  </div>
                </div>

                {/* ── BACKGROUND & COLOURS ── */}
                <div className="dante-card p-5 space-y-5">
                  <h2 className="font-bebas text-xs tracking-widest text-sage">BACKGROUND &amp; COLOURS</h2>

                  <div className="grid grid-cols-2 gap-4">
                    {/* Page background colour */}
                    <div>
                      <label htmlFor="form-page-bg" className="font-bebas text-xs tracking-widest text-sage block mb-2">PAGE BACKGROUND</label>
                      <div className="flex items-center gap-2">
                        <input id="form-page-bg" type="color" value={settingsForm.formPageBg ?? '#f8f5f0'}
                          aria-label="Page background colour"
                          onChange={e => setSettingsForm((f: any) => ({ ...f, formPageBg: e.target.value }))}
                          className="w-10 h-10 rounded border border-gold/30 cursor-pointer p-0.5" />
                        <Input value={settingsForm.formPageBg ?? '#f8f5f0'}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, formPageBg: e.target.value }))}
                          aria-label="Page background hex value"
                          placeholder="#f8f5f0" className="w-28 rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold font-mono text-sm" />
                      </div>
                      <p className="font-dm text-[12px] text-ink/65 mt-1">Colour behind the form</p>
                    </div>

                    {/* Form card background colour */}
                    <div>
                      <label htmlFor="form-card-bg" className="font-bebas text-xs tracking-widest text-sage block mb-2">FORM CARD BACKGROUND</label>
                      <div className="flex items-center gap-2">
                        <input id="form-card-bg" type="color" value={settingsForm.formCardBg ?? '#ffffff'}
                          aria-label="Form card background colour"
                          onChange={e => setSettingsForm((f: any) => ({ ...f, formCardBg: e.target.value }))}
                          className="w-10 h-10 rounded border border-gold/30 cursor-pointer p-0.5" />
                        <Input value={settingsForm.formCardBg ?? '#ffffff'}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, formCardBg: e.target.value }))}
                          aria-label="Form card background hex value"
                          placeholder="#ffffff" className="w-28 rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold font-mono text-sm" />
                      </div>
                      <p className="font-dm text-[12px] text-ink/65 mt-1">Colour of the form panels</p>
                    </div>

                    {/* Button colour */}
                    <div>
                      <label htmlFor="form-button-colour" className="font-bebas text-xs tracking-widest text-sage block mb-2">BUTTON COLOUR <span className="font-dm text-[11px] tracking-normal normal-case text-ink/65">(optional — defaults to header colour)</span></label>
                      <div className="flex items-center gap-2">
                        <input id="form-button-colour" type="color" value={settingsForm.formButtonColor || settingsForm.primaryColor || '#2D4A3E'}
                          aria-label="Button colour"
                          onChange={e => setSettingsForm((f: any) => ({ ...f, formButtonColor: e.target.value }))}
                          className="w-10 h-10 rounded border border-gold/30 cursor-pointer p-0.5" />
                        <Input value={settingsForm.formButtonColor ?? ''}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, formButtonColor: e.target.value }))}
                          aria-label="Button colour hex value"
                          placeholder="Same as header colour" className="flex-1 rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold font-mono text-sm" />
                        {settingsForm.formButtonColor && (
                          <button type="button" onClick={() => setSettingsForm((f: any) => ({ ...f, formButtonColor: '' }))}
                            className="font-dm text-xs text-red-400 hover:text-red-600 whitespace-nowrap">Reset</button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Background image */}
                  <div>
                    <label className="font-bebas text-xs tracking-widest text-sage block mb-2">BACKGROUND IMAGE <span className="font-dm text-[11px] tracking-normal normal-case text-ink/65">(optional — shows behind the form)</span></label>
                    {settingsForm.formPageBgImage ? (
                      <div className="flex items-start gap-3">
                        <div className="w-32 h-20 rounded border border-gold/20 overflow-hidden flex-shrink-0">
                          <img src={settingsForm.formPageBgImage} alt="bg" className="w-full h-full object-cover" />
                        </div>
                        <div className="space-y-1">
                          <p className="font-dm text-xs text-ink/60">Background image set</p>
                          <button type="button" onClick={() => setSettingsForm((f: any) => ({ ...f, formPageBgImage: '' }))}
                            className="font-dm text-xs text-red-400 hover:text-red-600">Remove image</button>
                        </div>
                      </div>
                    ) : (
                      <label className="flex items-center gap-3 border border-dashed border-gold/30 p-3 cursor-pointer hover:border-gold/60 hover:bg-gold/5 transition-colors rounded">
                        <Upload className="w-4 h-4 text-ink/65 flex-shrink-0" />
                        <span className="font-dm text-xs text-ink/60">Upload a background image (JPG, PNG)</span>
                        <input type="file" accept="image/*" className="sr-only"
                          onChange={async e => {
                            const file = e.target.files?.[0]; if (!file) return;
                            try {
                              const dataUrl = await compressToDataUrl(file, 1920, 1080, 0.82);
                              setSettingsForm((f: any) => ({ ...f, formPageBgImage: dataUrl }));
                              toast.success('Background image uploaded!');
                            } catch { toast.error('Image upload failed.'); }
                          }} />
                      </label>
                    )}
                    <p className="font-dm text-[12px] text-ink/65 mt-1">When set, the background image overlays your page background colour. The form cards sit on top.</p>
                  </div>

                  {/* Live preview of bg */}
                  <div className="border border-gold/20 rounded overflow-hidden">
                    <div className="relative py-4 px-4"
                      style={{
                        backgroundColor: settingsForm.formPageBg ?? '#f8f5f0',
                        backgroundImage: settingsForm.formPageBgImage ? `url(${settingsForm.formPageBgImage})` : undefined,
                        backgroundSize: 'cover', backgroundPosition: 'center',
                      }}>
                      <div className="rounded border border-gray-100 p-3 shadow-sm text-center text-xs text-gray-500"
                        style={{ backgroundColor: settingsForm.formCardBg ?? '#ffffff' }}>
                        Form panel preview
                      </div>
                      <div className="mt-2 mx-auto w-fit">
                        <div className="rounded-sm text-white text-[12px] font-bold px-4 py-1.5"
                          style={{ backgroundColor: settingsForm.formButtonColor || settingsForm.primaryColor || '#2D4A3E' }}>
                          SUBMIT ENQUIRY
                        </div>
                      </div>
                    </div>
                    <div className="bg-gray-50 py-1.5 text-center text-[11px] text-gray-600 font-bebas tracking-widest">BACKGROUND PREVIEW</div>
                  </div>
                </div>

                {/* ── SUCCESS MESSAGE ── */}
                <div className="dante-card p-5 space-y-3">
                  <h2 className="font-bebas text-xs tracking-widest text-sage">SUCCESS MESSAGE</h2>
                  <p className="font-dm text-xs text-ink/70">Shown after the form is submitted. Use <code className="bg-gray-100 px-1 py-0.5 rounded text-[12px]">&#123;venueName&#125;</code> to insert your venue name.</p>
                  <Textarea
                    value={settingsForm.formSuccessMessage ?? ''}
                    onChange={e => setSettingsForm((f: any) => ({ ...f, formSuccessMessage: e.target.value }))}
                    aria-label="Success message"
                    placeholder={DEFAULT_FORM_SUCCESS_MESSAGE}
                    rows={3}
                    className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold font-dm text-sm resize-none" />
                </div>

                {/* ── AUTO-REPLY TO ENQUIRER ── */}
                <div className="dante-card p-5 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 id="autoreply-heading" className="font-bebas text-xs tracking-widest text-sage">AUTO-REPLY TO ENQUIRER</h2>
                      <p className="font-dm text-xs text-ink/70 mt-1">Email the enquirer a branded “we’ve got it” confirmation the moment they submit, so they’re not left wondering. Needs your SMTP set up above.</p>
                    </div>
                    <label className="flex items-center gap-2 shrink-0 cursor-pointer">
                      {/* Named after the feature ("ON" alone said nothing), keeping the visible word. */}
                      <input type="checkbox" checked={!!settingsForm.enquiryAutoReplyEnabled}
                        onChange={e => setSettingsForm((f: any) => ({ ...f, enquiryAutoReplyEnabled: e.target.checked }))}
                        aria-labelledby="autoreply-heading autoreply-state"
                        className="w-4 h-4 accent-forest" />
                      <span id="autoreply-state" className="font-bebas text-xs tracking-widest text-ink/70">{settingsForm.enquiryAutoReplyEnabled ? 'ON' : 'OFF'}</span>
                    </label>
                  </div>
                  {settingsForm.enquiryAutoReplyEnabled && (
                    <Textarea
                      value={settingsForm.enquiryAutoReplyMessage ?? ''}
                      onChange={e => setSettingsForm((f: any) => ({ ...f, enquiryAutoReplyMessage: e.target.value }))}
                      aria-label="Auto-reply message"
                      placeholder={DEFAULT_AUTO_REPLY_INTRO}
                      rows={3}
                      className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold font-dm text-sm resize-none" />
                  )}
                </div>

                {/* ── AVAILABILITY & WALKTHROUGHS ── */}
                <div className="dante-card p-5 space-y-4">
                  <h2 className="font-bebas text-xs tracking-widest text-sage">AVAILABILITY &amp; WALKTHROUGHS</h2>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-dm text-sm text-ink">Show availability on enquiry form</div>
                      <p className="font-dm text-xs text-stone mt-0.5">Booked dates are crossed out on the date picker and busy ones get a small dot. Clients only see dates — never who&rsquo;s booked. Uses confirmed events.</p>
                    </div>
                    <label className="flex items-center gap-2 shrink-0 cursor-pointer">
                      <input type="checkbox" checked={!!settingsForm.showAvailabilityOnForm}
                        onChange={e => setSettingsForm((f: any) => ({ ...f, showAvailabilityOnForm: e.target.checked }))}
                        aria-label="Show availability on enquiry form"
                        className="w-4 h-4 accent-forest" />
                      <span className="font-bebas text-xs tracking-widest text-ink">{settingsForm.showAvailabilityOnForm ? 'ON' : 'OFF'}</span>
                    </label>
                  </div>

                  <div className="border-t border-gold pt-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="font-dm text-sm text-ink">Walkthrough requests</div>
                        <p className="font-dm text-xs text-stone mt-0.5">After sending an enquiry, clients can ask for a walkthrough and say which days and time of day suit them. Nothing is booked automatically: you get a task and an alert, then confirm a time from the enquiry once you know someone's on site (and can email the client a calendar invite).</p>
                      </div>
                      <label className="flex items-center gap-2 shrink-0 cursor-pointer">
                        <input type="checkbox" checked={!!settingsForm.walkthroughEnabled}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, walkthroughEnabled: e.target.checked }))}
                          aria-label="Walkthrough requests"
                          className="w-4 h-4 accent-forest" />
                        <span className="font-bebas text-xs tracking-widest text-ink">{settingsForm.walkthroughEnabled ? 'ON' : 'OFF'}</span>
                      </label>
                    </div>
                    {settingsForm.walkthroughEnabled && (
                      <div className="space-y-3">
                        <div>
                          <div id="wt-days-label" className="font-bebas text-xs tracking-widest text-sage mb-1.5">DAYS CLIENTS CAN SUGGEST</div>
                          <div role="group" aria-labelledby="wt-days-label" className="flex flex-wrap gap-1.5">
                            {[1, 2, 3, 4, 5, 6, 0].map(d => {
                              const on = (settingsForm.walkthroughDays ?? []).includes(d);
                              return (
                                <button key={d} type="button" aria-pressed={on}
                                  onClick={() => setSettingsForm((f: any) => ({ ...f, walkthroughDays: on ? (f.walkthroughDays ?? []).filter((x: number) => x !== d) : [...(f.walkthroughDays ?? []), d] }))}
                                  className={`w-12 py-1.5 border font-dm text-xs transition-colors ${on ? 'bg-forest text-cream border-forest' : 'bg-white text-ink border-gold hover:bg-linen'}`}>
                                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-3 max-w-sm">
                          <div>
                            <label htmlFor="wt-slot" className="font-bebas text-xs tracking-widest text-sage block mb-1">LENGTH</label>
                            <select id="wt-slot" value={settingsForm.walkthroughSlotMinutes ?? 30}
                              onChange={e => setSettingsForm((f: any) => ({ ...f, walkthroughSlotMinutes: Number(e.target.value) }))}
                              className="w-full h-9 px-2 bg-white rounded-none border border-gold/30 font-dm text-sm">
                              {[15, 20, 30, 45, 60].map(m => <option key={m} value={m}>{m} min</option>)}
                            </select>
                          </div>
                          <div>
                            <label htmlFor="wt-ahead" className="font-bebas text-xs tracking-widest text-sage block mb-1">UP TO</label>
                            <select id="wt-ahead" value={settingsForm.walkthroughDaysAhead ?? 14}
                              onChange={e => setSettingsForm((f: any) => ({ ...f, walkthroughDaysAhead: Number(e.target.value) }))}
                              className="w-full h-9 px-2 bg-white rounded-none border border-gold/30 font-dm text-sm">
                              {[7, 14, 21, 28, 42, 60].map(d => <option key={d} value={d}>{d} days ahead</option>)}
                            </select>
                          </div>
                        </div>
                        {(settingsForm.walkthroughDays ?? []).length === 0 && (
                          <p className="font-dm text-xs text-tomato">Pick at least one day, or turn walkthroughs off.</p>
                        )}
                        <p className="font-dm text-xs text-stone">Clients can suggest days from tomorrow onwards. Length is used for the calendar invite when you confirm a time.</p>
                      </div>
                    )}
                  </div>
                </div>

                {/* ── PHOTOS ── */}
                <div className="dante-card p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-bebas text-xs tracking-widest text-sage">PHOTOS</h2>
                    <span className="font-dm text-xs text-ink/60">
                      {(() => { try { return JSON.parse(settingsForm.formGalleryImages || '[]').length; } catch { return 0; } })()} / 6 photos
                    </span>
                  </div>
                  <p className="font-dm text-xs text-ink/70">Photos display as a gallery strip on your public contact form.</p>

                  {/* Photo height slider */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label htmlFor="form-photo-height" className="font-bebas text-xs tracking-widest text-sage">PHOTO HEIGHT</label>
                      <span className="font-dm text-xs text-ink/70">{settingsForm.galleryPhotoHeight ?? 128}px</span>
                    </div>
                    <input id="form-photo-height" type="range" min={60} max={320} step={8}
                      aria-label="Photo height in pixels"
                      value={settingsForm.galleryPhotoHeight ?? 128}
                      onChange={e => setSettingsForm((f: any) => ({ ...f, galleryPhotoHeight: Number(e.target.value) }))}
                      className="w-full accent-sage-green" />
                    <div className="flex justify-between font-dm text-[12px] text-ink/65 mt-0.5">
                      <span>Shorter</span><span>Taller</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap justify-center gap-3">
                    {(() => {
                      let imgs: string[] = [];
                      try { imgs = JSON.parse(settingsForm.formGalleryImages || '[]'); } catch {}
                      const ph = settingsForm.galleryPhotoHeight ?? 128;
                      const tileW = 140;
                      const reorder = (from: number, to: number) => {
                        const next = [...imgs];
                        const [moved] = next.splice(from, 1);
                        next.splice(to, 0, moved);
                        setSettingsForm((f: any) => ({ ...f, formGalleryImages: JSON.stringify(next) }));
                      };
                      return [
                        ...imgs.map((url, i) => (
                          <div
                            key={url + i}
                            draggable
                            onDragStart={() => setGalleryDragIdx(i)}
                            onDragOver={e => { e.preventDefault(); setGalleryDragOverIdx(i); }}
                            onDrop={e => {
                              e.preventDefault();
                              if (galleryDragIdx !== null && galleryDragIdx !== i) reorder(galleryDragIdx, i);
                              setGalleryDragIdx(null); setGalleryDragOverIdx(null);
                            }}
                            onDragEnd={() => { setGalleryDragIdx(null); setGalleryDragOverIdx(null); }}
                            className={`relative group bg-gray-100 overflow-hidden border-2 cursor-grab active:cursor-grabbing transition-all flex-shrink-0 ${
                              galleryDragOverIdx === i && galleryDragIdx !== i
                                ? "border-sage-green scale-105 shadow-lg"
                                : galleryDragIdx === i
                                  ? "border-gold/40 opacity-50"
                                  : "border-gold/20"
                            }`}
                            style={{ width: `${tileW}px`, height: `${ph}px` }}
                          >
                            <img src={url} alt={`Gallery ${i + 1}`} className="w-full h-full object-cover pointer-events-none" />
                            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors pointer-events-none" />
                            <div className="absolute top-1 left-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity pointer-events-none">
                              <GripVertical className="w-3.5 h-3.5 text-white drop-shadow" />
                            </div>
                            <button type="button"
                              aria-label="Remove image"
                              onClick={() => {
                                const newImgs = imgs.filter((_, j) => j !== i);
                                setSettingsForm((f: any) => ({ ...f, formGalleryImages: JSON.stringify(newImgs) }));
                              }}
                              className="absolute top-1 right-1 bg-black/60 text-white rounded-full p-0.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:[@media(hover:none)]:opacity-100 transition-opacity">
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        )),
                        imgs.length < 6 ? (
                          <label key="add" className="bg-gray-50 border-2 border-dashed border-gold/30 flex flex-col items-center justify-center cursor-pointer hover:border-gold/60 hover:bg-gold/5 transition-colors flex-shrink-0" style={{ width: `${tileW}px`, height: `${ph}px` }}>
                            <Upload className="w-5 h-5 text-ink/65 mb-1" />
                            <span className="font-dm text-xs text-ink/60">Upload photo</span>
                            <input type="file" accept="image/*" className="sr-only"
                              onChange={async e => {
                                const file = e.target.files?.[0]; if (!file) return;
                                try {
                                  const dataUrl = await compressToDataUrl(file, 1200, 900, 0.82);
                                  const current: string[] = (() => { try { return JSON.parse(settingsForm.formGalleryImages || '[]'); } catch { return []; } })();
                                  setSettingsForm((f: any) => ({ ...f, formGalleryImages: JSON.stringify([...current, dataUrl]) }));
                                  toast.success('Photo added!');
                                } catch { toast.error('Photo upload failed.'); }
                              }} />
                          </label>
                        ) : null,
                      ];
                    })()}
                  </div>
                </div>

                {/* ── CONTENT ── */}
                <div className="dante-card p-5 space-y-4">
                  <h2 className="font-bebas text-xs tracking-widest text-sage">FORM CONTENT</h2>
                  <div>
                    <label htmlFor="form-title" className="font-bebas text-xs tracking-widest text-sage block mb-1">FORM TITLE</label>
                    <Input id="form-title" value={settingsForm.leadFormTitle ?? ''} onChange={e => setSettingsForm((f: any) => ({ ...f, leadFormTitle: e.target.value }))}
                      placeholder="Book Your Event" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                  </div>
                  <div>
                    <label htmlFor="form-subtitle" className="font-bebas text-xs tracking-widest text-sage block mb-1">FORM SUBTITLE</label>
                    <Textarea id="form-subtitle" value={settingsForm.leadFormSubtitle ?? ''} onChange={e => setSettingsForm((f: any) => ({ ...f, leadFormSubtitle: e.target.value }))}
                      placeholder={DEFAULT_LEAD_FORM_SUBTITLE}
                      rows={2} className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold resize-none text-sm" />
                  </div>
                </div>

                {/* ── FORM FIELDS ── */}
                <div className="dante-card p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="font-bebas text-xs tracking-widest text-sage">FORM FIELDS</h2>
                    <span className="font-dm text-xs text-ink/60">Toggle visibility, required, and labels</span>
                  </div>
                  {formFields && (
                    <div className="border border-gold/20 divide-y divide-gold/10">
                      {/* Header */}
                      <div className="grid grid-cols-12 gap-2 px-3 py-1.5 bg-linen">
                        <div className="col-span-1 font-bebas text-[11px] tracking-widest text-ink/70">VIS</div>
                        <div className="col-span-1 font-bebas text-[11px] tracking-widest text-ink/70">REQ</div>
                        <div className="col-span-5 font-bebas text-[11px] tracking-widest text-ink/70">LABEL</div>
                        <div className="col-span-2 font-bebas text-[11px] tracking-widest text-ink/70">TYPE</div>
                        <div className="col-span-3"></div>
                      </div>
                      {formFields.map((field, i, all) => {
                        // Each switch says which field it changes and whether it is on: there were
                        // 15 identical "Toggle field visibility" buttons with no state.
                        const { name: fieldName, labelBox } = formFieldNames(all)[i];
                        return (
                        <div key={field.id} data-form-field={field.id} className={`grid grid-cols-12 gap-2 px-3 py-2 items-center text-sm ${!field.visible ? 'opacity-50' : ''}`}>
                          {/* Visible toggle */}
                          <div className="col-span-1">
                            <button type="button" role="switch" aria-checked={field.visible} aria-label={`Show ${fieldName} on form`}
                              title={field.visible ? 'Shown on the form' : 'Hidden from the form'}
                              onClick={() => setFormFields(prev => prev ? prev.map((f, j) => j === i ? { ...f, visible: !f.visible } : f) : prev)}
                              className={`inline-flex items-center justify-center w-7 h-7 -ml-1.5 ${field.visible ? 'text-forest' : 'text-ink/65'} hover:opacity-80 transition-colors`}>
                              {field.visible ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                            </button>
                          </div>
                          {/* Required toggle: a closed lock when required, an open one when not (it was colour alone). */}
                          <div className="col-span-1">
                            <button type="button" role="switch" aria-checked={field.required} aria-label={`${fieldName} required`}
                              title={field.required ? 'Required' : 'Optional'}
                              disabled={field.id === 'firstName' || field.id === 'email'}
                              onClick={() => setFormFields(prev => prev ? prev.map((f, j) => j === i ? { ...f, required: !f.required } : f) : prev)}
                              className={`inline-flex items-center justify-center w-7 h-7 -ml-1.5 ${field.required ? 'text-amber-700' : 'text-ink/65'} hover:opacity-80 transition-colors disabled:opacity-30 disabled:cursor-not-allowed`}>
                              {field.required ? <Lock className="w-3.5 h-3.5" /> : <LockOpen className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                          {/* Label */}
                          <div className="col-span-5">
                            <input type="text" value={field.label}
                              aria-label={labelBox}
                              onChange={e => setFormFields(prev => prev ? prev.map((f, j) => j === i ? { ...f, label: e.target.value } : f) : prev)}
                              className="w-full text-sm font-dm text-ink bg-transparent border border-transparent hover:border-gold/40 focus:border-forest focus:outline-none px-1 py-0.5 rounded-sm" />
                          </div>
                          {/* Type badge */}
                          <div className="col-span-2">
                            <span className="font-bebas text-[11px] tracking-wide text-ink/65 bg-linen px-1.5 py-0.5">{field.type}</span>
                          </div>
                          {/* Actions */}
                          <div className="col-span-3 flex items-center gap-1 justify-end">
                            <button type="button" disabled={i === 0}
                              aria-label={`Move ${fieldName} up`}
                              onClick={() => setFormFields(prev => { if (!prev) return prev; const a = [...prev]; [a[i-1], a[i]] = [a[i], a[i-1]]; return a; })}
                              className="text-ink/65 hover:text-ink transition-colors disabled:opacity-20 disabled:cursor-not-allowed p-[5px]">
                              <MoveUp className="w-3.5 h-3.5" />
                            </button>
                            <button type="button" disabled={i === formFields.length - 1}
                              aria-label={`Move ${fieldName} down`}
                              onClick={() => setFormFields(prev => { if (!prev) return prev; const a = [...prev]; [a[i], a[i+1]] = [a[i+1], a[i]]; return a; })}
                              className="text-ink/65 hover:text-ink transition-colors disabled:opacity-20 disabled:cursor-not-allowed p-[5px]">
                              <MoveDown className="w-3.5 h-3.5" />
                            </button>
                            {!field.isDefault && (
                              <button type="button"
                                aria-label={`Delete ${fieldName}`}
                                onClick={e => {
                                  // Focus goes to the next field, else the one before, else adding a field (it fell to the page).
                                  const card = e.currentTarget.closest('.dante-card');
                                  const next = all[i + 1] ?? all[i - 1];
                                  setFormFields(prev => prev ? prev.filter((_, j) => j !== i) : prev);
                                  requestAnimationFrame(() => card?.querySelector<HTMLElement>(next ? `[data-form-field="${CSS.escape(next.id)}"] button` : 'input[aria-label="New field label"]')?.focus());
                                }}
                                className="text-ink/65 hover:text-red-500 transition-colors p-[5px]">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  )}
                  {/* Add custom field */}
                  <div className="flex items-center gap-2 pt-1">
                    <Input value={newCustomFieldLabel} onChange={e => setNewCustomFieldLabel(e.target.value)}
                      aria-label="New field label"
                      placeholder="New field label..."
                      className="flex-1 rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-forest text-sm" />
                    <select value={newCustomFieldType} onChange={e => setNewCustomFieldType(e.target.value as FormFieldDef['type'])}
                      aria-label="New field type"
                      className="border border-gold/30 text-sm font-dm px-2 py-2 focus:outline-none focus:border-forest">
                      <option value="text">Text</option>
                      <option value="number">Number</option>
                      <option value="date">Date</option>
                      <option value="textarea">Paragraph</option>
                    </select>
                    <Button type="button"
                      onClick={() => {
                        if (!newCustomFieldLabel.trim()) return;
                        const newField: FormFieldDef = {
                          id: `custom_${Date.now()}`,
                          label: newCustomFieldLabel.trim(),
                          type: newCustomFieldType,
                          required: false,
                          visible: true,
                          isDefault: false,
                        };
                        setFormFields(prev => prev ? [...prev, newField] : [newField]);
                        setNewCustomFieldLabel('');
                      }}
                      className="bg-forest hover:bg-forest/90 text-white font-bebas tracking-widest text-xs rounded-none px-3 gap-1">
                      <Plus className="w-3.5 h-3.5" /> ADD
                    </Button>
                  </div>
                </div>

                <button type="submit" disabled={updateSettings.isPending}
                  className="btn-forest font-bebas tracking-widest text-sm px-8 py-3 text-cream disabled:opacity-50">
                  {updateSettings.isPending ? 'SAVING...' : 'SAVE CHANGES'}
                </button>
              </form>
              )}
              </div>
              )}

              {/* ── MENU SUB-TAB (Menus & Floor Plans) ──────────── */}
              {settingsSubTab === "integrations" && canManageAccount && (() => {
                const nbiConnected = !!(venueSettings as any)?.nbiAccountId && !!(venueSettings as any)?.nbiVenueId;
                const nbiEnabled = (venueSettings as any)?.nbiSyncEnabled === 1;
                return (
                <div className="max-w-3xl mx-auto">
                <h1 className="font-cormorant text-3xl font-semibold text-ink mb-2">Integrations</h1>
                <p className="font-dm text-sm text-ink/70 mb-6">Connect VenueFlowHQ with your other tools. When a booking is confirmed, synced integrations update automatically.</p>
                <div className="space-y-4">

                  {/* ── Claude / MCP ── (API tokens act as the owner) */}
                  {!isTeamMember && <ApiTokensSection />}

                  {/* ── Now Book It: new connection (platform API, owner only) ── */}
                  <NowBookItConnection widgetVenueId={(venueSettings as any)?.nbiVenueId ?? null} />

                  {/* ── NowBookIt: older connection (public booking widget), kept as it was ── */}
                  <details className="group" id="nbi-older-connection">
                    <summary className="dante-card list-none [&::-webkit-details-marker]:hidden cursor-pointer min-h-[44px] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                      <span className="font-cormorant font-semibold text-base text-ink">Older connection (booking widget)</span>
                      <span className="flex items-center gap-2 font-dm text-[12px] text-ink/70">
                        {nbiConnected ? (nbiEnabled ? "On: confirmed bookings go through the booking widget" : "Paused") : "Not set up"}
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" aria-hidden="true" />
                      </span>
                    </summary>
                  <div className="dante-card overflow-hidden mt-2">
                    <div className="p-4 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded bg-[#e8f0fb] flex items-center justify-center flex-shrink-0">
                          <span className="font-bebas text-[#2f5488] text-sm tracking-wider">NBI</span>
                        </div>
                        <div>
                          <div className="font-cormorant font-semibold text-base text-ink flex items-center gap-2">
                            NowBookIt
                            {nbiConnected && nbiEnabled && (
                              <span className="inline-flex items-center gap-1 font-dm text-[12px] font-semibold bg-green-100 text-green-700 px-2 py-0.5 rounded-full">
                                <span className="w-1.5 h-1.5 rounded-full bg-green-500 inline-block" />CONNECTED
                              </span>
                            )}
                            {nbiConnected && !nbiEnabled && (
                              <span className="inline-flex items-center gap-1 font-dm text-[12px] font-semibold bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">PAUSED</span>
                            )}
                          </div>
                          <div className="font-dm text-xs text-ink/60">When a booking is confirmed, it's automatically created in your NowBookIt diary so tables can't be double-booked.</div>
                        </div>
                      </div>
                    </div>
                    <div className="border-t border-gold/20 bg-cream/40 p-5 space-y-4">
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="nbi-account-id" className="font-bebas text-xs tracking-widest text-sage block mb-1">ACCOUNT ID</label>
                          <input
                            type="text"
                            id="nbi-account-id"
                            defaultValue={(venueSettings as any)?.nbiAccountId ?? ''}
                            placeholder="e.g. e9d59bc3-73d5-4e64-a6e7-32a753b7dd3a"
                            className="w-full font-dm text-sm border border-gold/30 rounded px-3 py-2 bg-white focus:outline-none focus:border-forest font-mono"
                          />
                        </div>
                        <div>
                          <label htmlFor="nbi-venue-id" className="font-bebas text-xs tracking-widest text-sage block mb-1">VENUE ID</label>
                          <input
                            type="text"
                            id="nbi-venue-id"
                            defaultValue={(venueSettings as any)?.nbiVenueId ?? ''}
                            placeholder="e.g. 12388"
                            className="w-full font-dm text-sm border border-gold/30 rounded px-3 py-2 bg-white focus:outline-none focus:border-forest font-mono"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="nbi-service-id" className="font-bebas text-xs tracking-widest text-sage block mb-1">DEFAULT SERVICE</label>
                          <select
                            id="nbi-service-id"
                            defaultValue={(venueSettings as any)?.nbiServiceId ?? ''}
                            onChange={(e) => {
                              // Reset section when service changes — sections are per-service.
                              const sectionEl = document.getElementById('nbi-section-id') as HTMLSelectElement | null;
                              if (sectionEl) sectionEl.value = '';
                              // Force a re-render of the section list by updating local state.
                              setNbiSelectedServiceId(e.target.value);
                            }}
                            className="w-full font-dm text-sm border border-gold/30 rounded px-3 py-2 bg-white focus:outline-none focus:border-forest"
                          >
                            <option value="">Auto-pick first available</option>
                            {(nbiServiceList ?? []).map((s: any) => (
                              <option key={s.id} value={s.name}>{s.name}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label htmlFor="nbi-section-id" className="font-bebas text-xs tracking-widest text-sage block mb-1">SECTION / AREA</label>
                          <select
                            id="nbi-section-id"
                            defaultValue={(venueSettings as any)?.nbiSectionId ?? 'all'}
                            className="w-full font-dm text-sm border border-gold/30 rounded px-3 py-2 bg-white focus:outline-none focus:border-forest"
                          >
                            <option value="all">Whole Area (all sections) — recommended for large groups</option>
                            {(() => {
                              const selectedSvcName = nbiSelectedServiceId || (venueSettings as any)?.nbiServiceId || '';
                              const svc = (nbiServiceList ?? []).find((s: any) => s.name === selectedSvcName) || (nbiServiceList ?? [])[0];
                              return ((svc?.sections ?? []) as any[]).map((sec: any) => (
                                <option key={sec.id} value={sec.id}>{sec.name}</option>
                              ));
                            })()}
                          </select>
                        </div>
                      </div>
                      <p className="font-dm text-[12px] text-ink/70 -mt-2">Pick the service (e.g. <em>Drinks &amp; Snacks</em>) and the section/area where bookings land. Use <strong>Whole Area</strong> for large groups — individual sections have pax caps that reject 50+ person bookings.</p>

                      {/* ── Space → NBI Service mappings ──────────────────── */}
                      <div className="border border-gold/20 bg-linen/30 p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="font-bebas tracking-widest text-xs text-forest">SPACE → SERVICE ROUTING</div>
                            <p className="font-dm text-[12px] text-ink/70 mt-0.5">Override the default service per space — e.g. Restaurant bookings → Restaurant service, Bar → Drinks &amp; Snacks. Space name matching is partial (case-insensitive).</p>
                          </div>
                          <button
                            onClick={() => setNbiMappings(prev => [...prev, { spaceName: '', serviceId: '', sectionId: 'all' }])}
                            className="font-bebas tracking-widest text-xs text-forest border border-forest/30 px-3 py-1.5 hover:bg-forest/5 flex items-center gap-1 whitespace-nowrap"
                          >
                            <Plus className="w-3 h-3" /> ADD SPACE
                          </button>
                        </div>
                        {nbiMappings.length === 0 && (
                          <p className="font-dm text-xs text-ink/60 text-center py-2">No space mappings — all bookings use the default service above.</p>
                        )}
                        {nbiMappings.map((m, i) => (
                          <div key={i} className="grid grid-cols-12 gap-2 items-center">
                            <input
                              value={m.spaceName}
                              aria-label={`Space name, mapping ${i + 1}`}
                              onChange={e => setNbiMappings(prev => prev.map((x, j) => j === i ? { ...x, spaceName: e.target.value } : x))}
                              placeholder="Space name (e.g. Restaurant)"
                              className="col-span-4 border border-gold/30 bg-white text-xs px-2 py-1.5 focus:outline-none focus:border-forest font-dm"
                            />
                            <select
                              value={m.serviceId}
                              onChange={e => setNbiMappings(prev => prev.map((x, j) => j === i ? { ...x, serviceId: e.target.value } : x))}
                              aria-label={`NBI service for ${m.spaceName || "this space"}`}
                              className="col-span-4 border border-gold/30 bg-white text-xs px-2 py-1.5 focus:outline-none focus:border-forest font-dm"
                            >
                              <option value="">— pick NBI service —</option>
                              {(nbiServiceList ?? []).map((s: any) => (
                                <option key={s.id} value={s.name}>{s.name}</option>
                              ))}
                            </select>
                            <select
                              value={m.sectionId}
                              onChange={e => setNbiMappings(prev => prev.map((x, j) => j === i ? { ...x, sectionId: e.target.value } : x))}
                              aria-label={`NBI section for ${m.spaceName || "this space"}`}
                              className="col-span-3 border border-gold/30 bg-white text-xs px-2 py-1.5 focus:outline-none focus:border-forest font-dm"
                            >
                              <option value="all">Whole Area</option>
                              {(() => {
                                const svc = (nbiServiceList ?? []).find((s: any) => s.name === m.serviceId);
                                return ((svc?.sections ?? []) as any[]).map((sec: any) => (
                                  <option key={sec.id} value={sec.id}>{sec.name}</option>
                                ));
                              })()}
                            </select>
                            <button aria-label="Remove mapping" onClick={() => setNbiMappings(prev => prev.filter((_, j) => j !== i))} className="col-span-1 flex justify-center text-red-400 hover:text-red-600">
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                        {nbiMappings.length > 0 && (
                          <button
                            onClick={() => {
                              const accountId = (document.getElementById('nbi-account-id') as HTMLInputElement)?.value || (venueSettings as any)?.nbiAccountId || '';
                              const venueId = (document.getElementById('nbi-venue-id') as HTMLInputElement)?.value || (venueSettings as any)?.nbiVenueId || '';
                              const serviceId = (document.getElementById('nbi-service-id') as HTMLSelectElement)?.value || '';
                              const sectionId = (document.getElementById('nbi-section-id') as HTMLSelectElement)?.value || 'all';
                              updateSettings.mutate({
                                nbiAccountId: accountId || undefined,
                                nbiVenueId: venueId || undefined,
                                nbiServiceId: serviceId || undefined,
                                nbiSectionId: sectionId || undefined,
                                nbiServiceMappings: JSON.stringify(nbiMappings),
                              }, { onSuccess: () => toast.success('Space mappings saved') });
                            }}
                            className="w-full bg-forest hover:bg-forest/90 text-cream font-bebas tracking-widest text-xs py-2 transition-colors"
                          >
                            SAVE SPACE MAPPINGS
                          </button>
                        )}
                      </div>

                      {/* Direction header — makes it obvious which way bookings flow */}
                      <div className="border-t border-gold/20 pt-3 mt-1">
                        <div className="font-bebas text-xs tracking-widest text-forest mb-2">VENUEFLOW → NOWBOOKIT (push bookings out)</div>
                      </div>

                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-3 cursor-pointer select-none">
                          <div
                            className={`relative w-10 h-5 rounded-full transition-colors ${nbiEnabled ? 'bg-forest' : 'bg-stone-300'}`}
                            onClick={() => {
                              const accountId = (document.getElementById('nbi-account-id') as HTMLInputElement)?.value || (venueSettings as any)?.nbiAccountId || '';
                              const venueId = (document.getElementById('nbi-venue-id') as HTMLInputElement)?.value || (venueSettings as any)?.nbiVenueId || '';
                              if (!accountId || !venueId) { toast.error('Enter your Account ID and Venue ID first'); return; }
                              const serviceId = (document.getElementById('nbi-service-id') as HTMLSelectElement)?.value || '';
                              const sectionId = (document.getElementById('nbi-section-id') as HTMLSelectElement)?.value || '';
                              updateSettings.mutate({ nbiAccountId: accountId, nbiVenueId: venueId, nbiServiceId: serviceId, nbiSectionId: sectionId || undefined, nbiSyncEnabled: nbiEnabled ? 0 : 1, nbiServiceMappings: JSON.stringify(nbiMappings) });
                            }}
                          >
                            <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${nbiEnabled ? 'translate-x-5' : 'translate-x-0.5'}`} />
                          </div>
                          <span className="font-dm text-sm text-ink">{nbiEnabled ? 'Auto-sync on — confirmed bookings push to NowBookIt' : 'Auto-sync off (you can still push manually from each booking)'}</span>
                        </label>
                        <div className="flex gap-2">
                          <button
                            onClick={() => {
                              const accountId = (document.getElementById('nbi-account-id') as HTMLInputElement)?.value;
                              const venueId = (document.getElementById('nbi-venue-id') as HTMLInputElement)?.value;
                              if (!accountId || !venueId) { toast.error('Enter your Account ID and Venue ID first'); return; }
                              verifyNbiMutation.mutate({ accountId, venueId });
                            }}
                            disabled={verifyNbiMutation.isPending}
                            className="font-bebas tracking-widest text-xs px-4 py-2 border border-[#2f5488] text-[#2f5488] hover:bg-[#2f5488]/10 rounded disabled:opacity-50"
                          >
                            {verifyNbiMutation.isPending ? 'TESTING…' : 'TEST CONNECTION'}
                          </button>
                          <button
                            onClick={() => {
                              const accountId = (document.getElementById('nbi-account-id') as HTMLInputElement)?.value;
                              const venueId = (document.getElementById('nbi-venue-id') as HTMLInputElement)?.value;
                              const serviceId = (document.getElementById('nbi-service-id') as HTMLSelectElement)?.value;
                              const sectionId = (document.getElementById('nbi-section-id') as HTMLSelectElement)?.value;
                              updateSettings.mutate({ nbiAccountId: accountId || undefined, nbiVenueId: venueId || undefined, nbiServiceId: serviceId || undefined, nbiSectionId: sectionId || undefined, nbiServiceMappings: JSON.stringify(nbiMappings) });
                            }}
                            disabled={updateSettings.isPending}
                            className="font-bebas tracking-widest text-xs px-4 py-2 bg-forest text-cream hover:bg-forest/90 rounded disabled:opacity-50"
                          >
                            {updateSettings.isPending ? 'SAVING…' : 'SAVE'}
                          </button>
                        </div>
                      </div>
                      <div className="bg-blue-50 border border-blue-200/50 rounded p-3 text-xs font-dm text-ink/60 leading-relaxed">
                        <strong className="text-ink/80">No API key needed.</strong> VenueFlow uses NowBookIt's public booking endpoint — the same one a customer hits when they book through your widget. Find your <strong>Account ID</strong> and <strong>Venue ID</strong> in your NowBookIt booking widget URL: <code className="bg-white/70 px-1 rounded text-[12px]">bookings.nowbookit.com/?accountid=<strong>&lt;ACCOUNT_ID&gt;</strong>&amp;venueid=<strong>&lt;VENUE_ID&gt;</strong></code>. Once connected, confirmed VenueFlow bookings appear in your NowBookIt diary automatically. You can also push individual bookings manually from each booking's side panel.
                      </div>

                      {/* ── Inbound webhook (NBI → VFHQ) ── */}
                      {nbiConnected && (
                        <div className="border-t border-gold/20 pt-4 mt-2">
                          <div className="font-bebas text-xs tracking-widest text-sage mb-2">NOWBOOKIT → VENUEFLOW (pull bookings in)</div>
                          <label htmlFor="nbi-webhook-url" className="font-bebas text-[11px] tracking-widest text-ink/60 block mb-1">INBOUND WEBHOOK URL</label>
                          <p className="font-dm text-[12px] text-ink/60 mb-2 leading-relaxed">
                            <strong className="text-ink/80">Only needed for the reverse direction.</strong> Paste this URL into NowBookIt → <strong>Integrations → Add API Key Integration → Bookings tab</strong>, then enable <em>Bookings Webhooks</em>. Bookings made <em>directly in NowBookIt</em> will then appear in VenueFlow automatically.
                            <br />
                            <span className="text-ink/70">Bookings made in VenueFlow already push to NowBookIt via the auto-sync toggle above — you don't need this URL for that.</span>
                          </p>
                          <div className="flex gap-2">
                            <input id="nbi-webhook-url"
                              type="text"
                              readOnly
                              value={nbiWebhook?.url ?? 'Loading…'}
                              onFocus={(e) => e.currentTarget.select()}
                              className="flex-1 font-mono text-[12px] border border-gold/30 rounded px-3 py-2 bg-white text-ink/80 focus:outline-none focus:border-forest"
                            />
                            <button
                              onClick={() => {
                                if (!nbiWebhook?.url) return;
                                navigator.clipboard.writeText(nbiWebhook.url);
                                toast.success('Webhook URL copied');
                              }}
                              className="font-bebas tracking-widest text-xs px-3 py-2 border border-[#2f5488] text-[#2f5488] hover:bg-[#2f5488]/10 rounded"
                            >COPY</button>
                            <button
                              onClick={() => {
                                if (!confirm('Regenerate the webhook URL? The current one will stop working until you paste the new one into NowBookIt.')) return;
                                regenWebhookMutation.mutate();
                              }}
                              disabled={regenWebhookMutation.isPending}
                              className="font-bebas tracking-widest text-xs px-3 py-2 border border-gold/30 text-ink/70 hover:bg-gold/10 rounded disabled:opacity-50"
                            >{regenWebhookMutation.isPending ? '…' : 'ROTATE'}</button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                  </details>

                  {/* ── Xero (live) ── */}
                  <XeroSettingsCard />

                  {/* ── Placeholder integrations ── */}
                  {/* Hidden until built: these cards only fire toast.info('coming soon')
                      and read as half-finished scaffolding. Gated behind `false`
                      so they don't render; re-enable when the integrations ship. */}
                  {false && [{name:'Google Calendar',desc:'Sync bookings to your Google Calendar automatically.',icon:'📅'},{name:'Xero',desc:'Export invoices and payments to Xero accounting.',icon:'💼'},{name:'Mailchimp',desc:'Add new contacts to your Mailchimp mailing list.',icon:'📧'},{name:'Zapier',desc:'Connect VenueFlowHQ to 5,000+ apps via Zapier webhooks.',icon:'⚡'}].map(i => (
                    <div key={i.name} className="dante-card p-4 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <span className="text-2xl">{i.icon}</span>
                        <div>
                          <div className="font-cormorant font-semibold text-base text-ink">{i.name}</div>
                          <div className="font-dm text-xs text-ink/60">{i.desc}</div>
                        </div>
                      </div>
                      <button onClick={() => toast.info('Integration coming soon')} className="font-bebas tracking-widest text-xs px-4 py-2 border border-gold/30 text-ink hover:bg-gold/10">COMING SOON</button>
                    </div>
                  ))}
                </div>
                </div>
                );
              })()}

              {/* ── TAXES & FEES SUB-TAB ───────────────────────── */}
              {settingsSubTab === "taxes" && (
              <div className="max-w-3xl mx-auto">
              <h1 className="font-cormorant text-3xl font-semibold text-ink mb-6">Taxes & Fees</h1>
              <div className="dante-card p-5">
                <p className="font-dm text-sm text-ink/70 mb-4">Proposals, run sheets and Xero invoices use New Zealand GST at 15%. It's set for you and can't be changed here.</p>
                <div className="space-y-3">
                  <div className="flex items-center justify-between py-3 border-b border-gold/10">
                    <div>
                      <div className="font-cormorant font-semibold text-ink">GST (New Zealand)</div>
                      <div className="font-dm text-xs text-ink/60">15% applied to all taxable items</div>
                    </div>
                    <span className="font-bebas text-sm text-forest bg-forest/10 px-3 py-1">15%</span>
                  </div>
                  {/* Hidden until built: custom service fees only fire
                      toast.info('coming soon'). Gated behind `false` so the row
                      doesn't read as half-finished; re-enable when implemented. */}
                  {false && (
                  <div className="flex items-center justify-between py-3">
                    <div>
                      <div className="font-cormorant font-semibold text-ink">Service Fee</div>
                      <div className="font-dm text-xs text-ink/60">Optional service charge added to proposals</div>
                    </div>
                    <button onClick={() => toast.info('Custom fees coming soon')} className="font-bebas tracking-widest text-xs px-3 py-1 border border-gold/30 text-ink hover:bg-gold/10">CONFIGURE</button>
                  </div>
                  )}
                </div>
              </div>
              </div>
              )}

              {/* ── BEO EMAIL RECIPIENTS SUB-TAB ───────────────────────────── */}
              {settingsSubTab === "brand-pack" && canManageAccount && settingsForm && (() => {
                // Curated serif+sans pairings — keys MUST match BRAND_FONT_PAIRS
                // in server/beoPdf.ts so the on-screen picker matches the PDF.
                const FONT_PAIRS = [
                  { key: "editorial", label: "Editorial", serif: "'Spectral',Georgia,serif", sans: "'Hanken Grotesk',Arial,sans-serif", link: "https://fonts.googleapis.com/css2?family=Spectral:ital,wght@0,400;0,500;0,600;0,700;1,400;1,500&family=Hanken+Grotesk:wght@400;500;600;700;800&display=swap" },
                  { key: "classic", label: "Classic", serif: "'Playfair Display',Georgia,serif", sans: "'Source Sans 3',Arial,sans-serif", link: "https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;0,600;0,700;1,400;1,500&family=Source+Sans+3:wght@400;500;600;700&display=swap" },
                  { key: "modern", label: "Modern", serif: "'Fraunces',Georgia,serif", sans: "'Inter',Arial,sans-serif", link: "https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400;0,9..144,600;1,9..144,400;1,9..144,500&family=Inter:wght@400;500;600;700&display=swap" },
                  { key: "elegant", label: "Elegant", serif: "'Cormorant Garamond',Georgia,serif", sans: "'Montserrat',Arial,sans-serif", link: "https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;0,700;1,500;1,600&family=Montserrat:wght@400;500;600;700&display=swap" },
                  { key: "clean", label: "Clean", serif: "'DM Serif Display',Georgia,serif", sans: "'DM Sans',Arial,sans-serif", link: "https://fonts.googleapis.com/css2?family=DM+Serif+Display:ital@0;1&family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,600;9..40,700&display=swap" },
                ];
                const hex = String(settingsForm.brandAccentColor || "");
                const accent = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex) ? hex : "#2f5488";
                const pair = FONT_PAIRS.find(p => p.key === (settingsForm.brandFontKey || "editorial")) ?? FONT_PAIRS[0];
                const onAccent = (() => {
                  const h = accent.replace(/^#/, "");
                  const f = h.length === 3 ? h.split("").map(c => c + c).join("") : h;
                  const r = parseInt(f.slice(0, 2), 16), g = parseInt(f.slice(2, 4), 16), b = parseInt(f.slice(4, 6), 16);
                  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62 ? "#16140f" : "#fff";
                })();
                const isDefault = !settingsForm.brandAccentColor && (settingsForm.brandFontKey || "editorial") === "editorial";
                return (
                <div className="max-w-3xl mx-auto">
                  {/* Load the selected pairing so the preview shows real fonts */}
                  <link rel="stylesheet" href={pair.link} />
                  <div className="flex items-center justify-between mb-2">
                    <h1 className="font-cormorant text-3xl font-semibold text-ink">Brand Pack</h1>
                    <button
                      onClick={() => updateSettings.mutate({
                        logoUrl: settingsForm.logoUrl,
                        logoScale: settingsForm.logoScale,
                        brandAccentColor: settingsForm.brandAccentColor || "",
                        brandFontKey: settingsForm.brandFontKey || "editorial",
                        proposalTemplateHtml: settingsForm.proposalTemplateHtml || "",
                        proposalTemplateEnabled: settingsForm.proposalTemplateEnabled ? 1 : 0,
                      })}
                      disabled={updateSettings.isPending}
                      className="btn-forest font-bebas tracking-widest text-xs px-5 py-2 text-cream disabled:opacity-40"
                    >
                      {updateSettings.isPending ? "SAVING…" : "SAVE BRAND PACK"}
                    </button>
                  </div>
                  <div className="dante-card p-5 mb-4">
                    <p className="font-dm text-sm text-ink/60">
                      Your logo, colour and fonts, applied to every BEO and customer Event Pack. The VenueFlow layout stays exactly the same — it just wears your branding. Leave everything untouched to keep the classic editorial navy.
                    </p>
                  </div>

                  {/* Logo */}
                  <div className="dante-card p-5 mb-4 space-y-4">
                    <h2 className="font-bebas tracking-widest text-base text-ink">LOGO</h2>
                    <div className="flex items-start gap-4">
                      <div className="w-24 h-24 rounded border-2 border-dashed border-gold/40 flex items-center justify-center overflow-hidden bg-gray-50 flex-shrink-0" style={{ padding: "4px" }}>
                        {settingsForm.logoUrl ? (
                          <img src={settingsForm.logoUrl} alt="logo" style={{ width: `${settingsForm.logoScale ?? 100}%`, height: `${settingsForm.logoScale ?? 100}%`, objectFit: "contain" }} />
                        ) : (
                          <span className="text-[12px] text-gray-600 text-center px-1">No logo</span>
                        )}
                      </div>
                      <div className="flex-1">
                        <input type="file" accept="image/*"
                          onChange={async e => {
                            const file = e.target.files?.[0]; if (!file) return;
                            try {
                              const dataUrl = await compressToDataUrl(file, 400, 400, 0.90);
                              setSettingsForm((f: any) => ({ ...f, logoUrl: dataUrl }));
                              toast.success("Logo uploaded — save to apply.");
                            } catch { toast.error("Logo upload failed."); }
                          }}
                          aria-label="Upload venue logo" className="block w-full text-sm text-gray-500 file:mr-3 file:py-1.5 file:px-3 file:border file:border-gold/30 file:text-xs file:font-bebas file:tracking-widest file:bg-transparent file:text-ink hover:file:bg-gold/10 cursor-pointer" />
                        <p className="font-dm text-xs text-ink/60 mt-1">PNG or JPG. It sits at the top of page 1. This is the same logo used on your contact form.</p>
                        {settingsForm.logoUrl && (
                          <button type="button" onClick={() => setSettingsForm((f: any) => ({ ...f, logoUrl: "" }))}
                            className="mt-1 font-dm text-xs text-red-400 hover:text-red-600">Remove logo</button>
                        )}
                      </div>
                    </div>
                    {settingsForm.logoUrl && (
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label htmlFor="brand-logo-size" className="font-bebas text-xs tracking-widest text-sage">LOGO SIZE</label>
                          <span className="font-dm text-xs text-ink/70">{settingsForm.logoScale ?? 100}%</span>
                        </div>
                        <input id="brand-logo-size" type="range" min={30} max={200} step={5}
                          aria-label="Logo size percentage"
                          value={settingsForm.logoScale ?? 100}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, logoScale: Number(e.target.value) }))}
                          className="w-full accent-sage-green" />
                      </div>
                    )}
                  </div>

                  {/* Accent colour */}
                  <div className="dante-card p-5 mb-4 space-y-3">
                    <h2 className="font-bebas tracking-widest text-base text-ink">ACCENT COLOUR</h2>
                    <p className="font-dm text-xs text-ink/60">Recolours the header rule, status pill, guest count, timeline dots and the balance bar. Text on the colour stays readable automatically.</p>
                    <div className="flex items-center gap-2">
                      <input type="color" value={accent} aria-label="Accent colour"
                        onChange={e => setSettingsForm((f: any) => ({ ...f, brandAccentColor: e.target.value }))}
                        className="w-10 h-10 rounded border border-gold/30 cursor-pointer p-0.5" />
                      <Input value={settingsForm.brandAccentColor ?? ""}
                        onChange={e => setSettingsForm((f: any) => ({ ...f, brandAccentColor: e.target.value }))}
                        aria-label="Accent colour hex value"
                        placeholder="#2f5488" className="w-32 rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold font-mono text-sm" />
                      {settingsForm.brandAccentColor && (
                        <button type="button" onClick={() => setSettingsForm((f: any) => ({ ...f, brandAccentColor: "" }))}
                          className="font-dm text-xs text-ink/60 hover:text-ink/70">Reset to navy</button>
                      )}
                    </div>
                  </div>

                  {/* Font pairing */}
                  <div className="dante-card p-5 mb-4 space-y-3">
                    <h2 className="font-bebas tracking-widest text-base text-ink flex items-center gap-1"><Type className="w-4 h-4" /> FONTS</h2>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {FONT_PAIRS.map(p => (
                        <button key={p.key} type="button"
                          onClick={() => setSettingsForm((f: any) => ({ ...f, brandFontKey: p.key }))}
                          className={`text-left border rounded-lg p-3 transition-colors ${ (settingsForm.brandFontKey || "editorial") === p.key ? "border-forest bg-forest/5" : "border-gold/25 hover:border-gold/50" }`}>
                          <link rel="stylesheet" href={p.link} />
                          <div style={{ fontFamily: p.serif }} className="text-lg text-ink leading-tight">Aa</div>
                          <div className="font-bebas tracking-widest text-[11px] text-ink/70 mt-1">{p.label}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Live preview */}
                  <div className="dante-card p-5 mb-4">
                    <h2 className="font-bebas tracking-widest text-base text-ink mb-3">PREVIEW</h2>
                    <div style={{ fontFamily: pair.sans, background: "#fffdf9", border: "1px solid #e3ddd0", borderRadius: 8, padding: "18px 20px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", borderBottom: `2.5px solid ${accent}`, paddingBottom: 8 }}>
                        <div>
                          {settingsForm.logoUrl && (
                            <img src={settingsForm.logoUrl} alt="" style={{ maxHeight: 40, maxWidth: 160, objectFit: "contain", marginBottom: 6, display: "block" }} />
                          )}
                          <div style={{ fontSize: 10, letterSpacing: ".3em", fontWeight: 700, color: accent, textTransform: "uppercase" }}>Event Pack</div>
                          <div style={{ fontFamily: pair.serif, fontSize: 24, fontWeight: 600, color: "#16140f", lineHeight: 1.05, marginTop: 4 }}>{settingsForm.name || "Your Venue"}</div>
                          <div style={{ fontSize: 12, color: "#6a6256", marginTop: 2 }}>Wedding · Jenna & Partner</div>
                        </div>
                        <div style={{ textAlign: "right" }}>
                          <div style={{ fontFamily: pair.serif, fontSize: 20, fontWeight: 600, color: "#16140f" }}>BEO #35</div>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 5, marginTop: 6, background: accent, color: onAccent, fontSize: 9, fontWeight: 700, letterSpacing: ".14em", padding: "4px 9px", borderRadius: 3, textTransform: "uppercase" }}>
                            <span style={{ width: 5, height: 5, borderRadius: "50%", background: onAccent, opacity: 0.55 }} />Confirmed
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: accent, color: onAccent, marginTop: 10, borderRadius: 5, padding: "8px 12px" }}>
                        <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".04em" }}>Balance to collect</span>
                        <span style={{ fontFamily: pair.serif, fontSize: 15, fontWeight: 600 }}>$8,872.25</span>
                      </div>
                    </div>
                    {isDefault && <p className="font-dm text-xs text-ink/60 mt-2">Currently showing the VenueFlow default (editorial navy + Spectral). Pick a colour or font above to make it yours.</p>}
                  </div>

                  {/* Branded proposal template (custom HTML) */}
                  <div className="dante-card p-5 mb-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <h2 id="branded-proposal-heading" className="font-bebas tracking-widest text-base text-ink">BRANDED PROPOSAL (HTML)</h2>
                      <label className="flex items-center gap-2 cursor-pointer select-none">
                        <input type="checkbox"
                          checked={!!settingsForm.proposalTemplateEnabled}
                          onChange={e => setSettingsForm((f: any) => ({ ...f, proposalTemplateEnabled: e.target.checked ? 1 : 0 }))}
                          aria-labelledby="branded-proposal-heading branded-proposal-state"
                          className="w-4 h-4 accent-sage-green" />
                        <span id="branded-proposal-state" className="font-bebas text-xs tracking-widest text-ink/80">{settingsForm.proposalTemplateEnabled ? "ON" : "OFF"}</span>
                      </label>
                    </div>
                    <p className="font-dm text-xs text-ink/60">
                      Paste your own HTML proposal design and it's used for every proposal — the client page and the PDF — with each booking's details filled in. Leave this OFF to keep the built-in layout. Use <span className="font-mono">inline styles</span> (like an email); <span className="font-mono">&lt;script&gt;</span>, <span className="font-mono">&lt;style&gt;</span> blocks and external stylesheets are removed on save for safety. Drop in the tokens below — single values like <span className="font-mono">{"{{clientName}}"}</span>, and ready-made branded blocks like <span className="font-mono">{"{{pricing}}"}</span>.
                    </p>

                    <div className="flex flex-wrap gap-2">
                      <button type="button"
                        onClick={() => setSettingsForm((f: any) => ({ ...f, proposalTemplateHtml: DEFAULT_PROPOSAL_TEMPLATE, proposalTemplateEnabled: 1 }))}
                        className="font-bebas tracking-widest text-xs px-4 py-2 border border-gold/40 text-ink hover:bg-gold/10">
                        LOAD STARTER TEMPLATE
                      </button>
                      <button type="button"
                        onClick={() => previewProposalTemplate.mutate({ html: settingsForm.proposalTemplateHtml || DEFAULT_PROPOSAL_TEMPLATE })}
                        disabled={previewProposalTemplate.isPending}
                        className="btn-forest font-bebas tracking-widest text-xs px-4 py-2 text-cream disabled:opacity-40">
                        {previewProposalTemplate.isPending ? "BUILDING…" : "PREVIEW WITH SAMPLE DATA"}
                      </button>
                      <button type="button"
                        onClick={() => {
                          // Open the tab synchronously (inside the click) so pop-up
                          // blockers don't stop it, then fill it once the server
                          // returns the rendered page — exactly what the client sees.
                          const w = window.open("", "_blank");
                          if (w) w.document.write('<!doctype html><title>Loading preview…</title><body style="font-family:system-ui,sans-serif;padding:40px;color:#555">Building your client preview…</body>');
                          previewProposalTemplate.mutate(
                            { html: settingsForm.proposalTemplateHtml || DEFAULT_PROPOSAL_TEMPLATE },
                            {
                              onSuccess: (r) => { if (w) { w.document.open(); w.document.write(r.html); w.document.close(); } },
                              onError: () => { if (w) w.close(); },
                            },
                          );
                          if (!w) toast.error("Allow pop-ups to open the full client preview.");
                        }}
                        disabled={previewProposalTemplate.isPending}
                        className="font-bebas tracking-widest text-xs px-4 py-2 border border-gold/40 text-ink hover:bg-gold/10 disabled:opacity-40 inline-flex items-center gap-1">
                        OPEN CLIENT VIEW <ExternalLink className="w-3 h-3" />
                      </button>
                      {settingsForm.proposalTemplateHtml && (
                        <button type="button"
                          onClick={() => setSettingsForm((f: any) => ({ ...f, proposalTemplateHtml: "" }))}
                          className="font-dm text-xs text-red-400 hover:text-red-600 self-center">Clear template</button>
                      )}
                    </div>

                    <textarea
                      aria-label="Branded proposal HTML"
                      value={settingsForm.proposalTemplateHtml ?? ""}
                      onChange={e => setSettingsForm((f: any) => ({ ...f, proposalTemplateHtml: e.target.value }))}
                      spellCheck={false}
                      placeholder="Paste your branded proposal HTML here, or click “Load starter template”."
                      className="w-full h-64 border border-gold/30 rounded p-3 font-mono text-xs leading-relaxed focus:outline-none focus:border-gold resize-y"
                    />

                    <div className="grid sm:grid-cols-2 gap-4">
                      <div>
                        <div className="font-bebas text-xs tracking-widest text-sage mb-1">VALUE TOKENS</div>
                        <div className="flex flex-wrap gap-1">
                          {PROPOSAL_SCALAR_TOKENS.map(t => (
                            <code key={t.token} title={t.label} className="text-[11px] bg-gold/10 border border-gold/20 rounded px-1.5 py-0.5 text-ink/80">{t.token}</code>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="font-bebas text-xs tracking-widest text-sage mb-1">BRANDED BLOCKS</div>
                        <div className="flex flex-wrap gap-1">
                          {PROPOSAL_BLOCK_TOKENS.map(t => (
                            <code key={t.token} title={t.label} className="text-[11px] bg-forest/10 border border-forest/20 rounded px-1.5 py-0.5 text-ink/80">{t.token}</code>
                          ))}
                        </div>
                      </div>
                    </div>

                    {proposalTemplatePreview != null && (
                      <div>
                        <div className="font-bebas text-xs tracking-widest text-sage mb-1">PREVIEW (SAMPLE DATA)</div>
                        <iframe title="Proposal template preview" sandbox="allow-same-origin"
                          srcDoc={proposalTemplatePreview}
                          className="w-full h-[480px] border border-gold/30 rounded bg-white" />
                      </div>
                    )}
                  </div>
                </div>
                );
              })()}

              {settingsSubTab === "staff-emails" && (() => {
                const list = (staffEmailList.data as Array<{ id: string; name: string; email: string }> | undefined) ?? [];
                const emailValid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(newStaffEmail.trim());
                return (
                <div className="max-w-3xl mx-auto">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-2">
                    <h1 className="font-cormorant text-3xl font-semibold text-ink">BEO Email Recipients</h1>
                    <span className="font-bebas tracking-widest text-xs text-ink/70 whitespace-nowrap">{list.length} saved</span>
                  </div>
                  <div className="dante-card p-5 mb-4">
                    <p className="font-dm text-sm text-ink/60">
                      The saved staff you can tick when emailing a BEO / runsheet briefing (and the weekly report). Add people once here, then just check them off each time. Remove anyone who's left the team so they stop receiving event details.
                    </p>
                  </div>

                  {/* Add a single recipient */}
                  <div className="dante-card p-5 mb-4">
                    <h2 className="font-bebas tracking-widest text-base text-ink mb-4">ADD RECIPIENT</h2>
                    <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
                      <div className="flex-1">
                        <label htmlFor="beo-recipient-name" className="font-bebas tracking-widest text-[11px] text-ink/65 block mb-1">NAME</label>
                        <input id="beo-recipient-name" value={newStaffName} onChange={e => setNewStaffName(e.target.value)} className="w-full border border-gold/30 px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest" placeholder="e.g. Sarah Jones" />
                      </div>
                      <div className="flex-1">
                        <label htmlFor="beo-recipient-email" className="font-bebas tracking-widest text-[11px] text-ink/65 block mb-1">EMAIL</label>
                        <input id="beo-recipient-email" value={newStaffEmail} onChange={e => setNewStaffEmail(e.target.value)} type="email" className="w-full border border-gold/30 px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest" placeholder="sarah@venue.co.nz"
                          onKeyDown={e => { if (e.key === 'Enter' && newStaffName.trim() && emailValid) addStaffEmailMut.mutate({ name: newStaffName.trim(), email: newStaffEmail.trim() }); }} />
                      </div>
                      <button
                        onClick={() => addStaffEmailMut.mutate({ name: newStaffName.trim(), email: newStaffEmail.trim() })}
                        disabled={!newStaffName.trim() || !emailValid || addStaffEmailMut.isPending}
                        className="btn-forest font-bebas tracking-widest text-xs px-4 py-2 text-cream flex items-center justify-center gap-1 disabled:opacity-40 shrink-0"
                      >
                        <Plus className="w-3 h-3" /> {addStaffEmailMut.isPending ? 'ADDING…' : 'ADD'}
                      </button>
                    </div>
                    <button onClick={() => setStaffBulkOpen(v => !v)} className="font-bebas tracking-widest text-[11px] text-forest hover:underline mt-3">
                      {staffBulkOpen ? '− PASTE MULTIPLE' : '+ PASTE MULTIPLE'}
                    </button>
                    {staffBulkOpen && (
                      <div className="mt-2 space-y-2">
                        <textarea value={staffBulkText} onChange={e => setStaffBulkText(e.target.value)} rows={4} aria-label="Paste multiple recipients" className="w-full border border-gold/30 px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest resize-y" placeholder={"Paste names + emails — one per line, or comma-separated.\nSarah Jones <sarah@venue.co.nz>\nJoe Bloggs, joe@venue.co.nz"} />
                        <button
                          onClick={() => { if (staffBulkText.trim()) addStaffBulkMut.mutate({ text: staffBulkText }); }}
                          disabled={!staffBulkText.trim() || addStaffBulkMut.isPending}
                          className="font-bebas tracking-widest text-xs px-4 py-2 border border-forest/30 text-forest hover:bg-forest/5 disabled:opacity-40"
                        >
                          {addStaffBulkMut.isPending ? 'IMPORTING…' : 'IMPORT LIST'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Saved recipients */}
                  <div className="dante-card overflow-hidden">
                    <div className="px-5 py-3 border-b border-gold/20 flex items-center gap-2">
                      <Mail className="w-4 h-4 text-forest" />
                      <span className="font-bebas tracking-widest text-sm text-ink">SAVED RECIPIENTS</span>
                    </div>
                    {staffEmailList.isLoading ? (
                      <div className="px-5 py-8 text-center font-dm text-sm text-ink/65">Loading…</div>
                    ) : list.length === 0 ? (
                      <div className="px-5 py-10 text-center font-dm text-sm text-ink/65">
                        No recipients saved yet. Add your team above, or save people as you email BEOs from a runsheet.
                      </div>
                    ) : (
                      <div className="divide-y divide-gold/15">
                        {list.map(s => (
                          <div key={s.id} className="px-5 py-3 flex items-center gap-3 group">
                            <div className="w-8 h-8 rounded-full bg-forest/10 text-forest grid place-items-center font-bebas text-xs shrink-0">
                              {(s.name || s.email).slice(0, 2).toUpperCase()}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="font-dm text-sm font-medium text-ink truncate">{s.name}</div>
                              <div className="font-dm text-xs text-ink/70 truncate">{s.email}</div>
                            </div>
                            <button
                              onClick={() => { if (confirm(`Remove ${s.name} (${s.email}) from your BEO recipients?`)) removeStaffEmailMut.mutate({ id: s.id }); }}
                              disabled={removeStaffEmailMut.isPending}
                              className="p-1.5 text-ink/65 hover:text-red-600 transition-colors shrink-0 disabled:opacity-40"
                              title="Remove recipient"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                );
              })()}

              {/* ── TEAM SUB-TAB ───────────────────────────────── */}
              {settingsSubTab === "team" && canManageAccount && (() => {
                const ROLES = [{ value: 'staff', label: 'Staff' }, { value: 'manager', label: 'Manager' }, { value: 'admin', label: 'Admin' }];
                const getAccessLink = (token: string) => `${window.location.origin}/api/team-login/${token}`;
                // Logins and access links are managed by the owner only — the
                // server refuses these for a team-link session.
                if (isTeamMember) return (
                  <div className="max-w-3xl mx-auto">
                    <h1 className="font-cormorant text-3xl font-semibold text-ink mb-4">Team</h1>
                    <div className="dante-card p-5">
                      <p className="font-dm text-sm text-ink/70">Only the venue owner can add or remove logins and team access links.</p>
                    </div>
                  </div>
                );
                return (
                <div className="max-w-3xl mx-auto">
                  {/* The page's h1 comes first so the outline reads Team > Account logins,
                      Team access links (the Account logins h2 used to come before any h1). */}
                  <h1 className="sr-only">Team</h1>
                  <AccountLoginsSection />
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-6">
                    <h2 className="font-cormorant text-3xl font-semibold text-ink">Team Access Links</h2>
                    <button onClick={() => setShowTeamForm(true)} className="btn-forest font-bebas tracking-widest text-xs px-4 py-2 text-cream flex items-center gap-1 shrink-0 whitespace-nowrap">
                      <Plus className="w-3 h-3" /> ADD MEMBER
                    </button>
                  </div>
                  <div className="dante-card p-5 mb-4">
                    <p className="font-dm text-sm text-ink/60">Each team member gets a unique login link. When they click it, they're signed in to your venue dashboard. You can revoke access at any time by removing them.</p>
                  </div>
                  {showTeamForm && (
                    <div className="dante-card p-5 mb-4">
                      <h2 className="font-bebas tracking-widest text-base text-ink mb-4">ADD TEAM MEMBER</h2>
                      <div className="space-y-3">
                        <div>
                          <label htmlFor="team-member-name" className="font-bebas tracking-widest text-[11px] text-ink/65 block mb-1">NAME *</label>
                          <input id="team-member-name" value={teamForm.name} onChange={e => setTeamForm(p => ({ ...p, name: e.target.value }))} className="w-full border border-gold/30 px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest" placeholder="e.g. Sarah Jones" />
                        </div>
                        <div>
                          <label htmlFor="team-member-email" className="font-bebas tracking-widest text-[11px] text-ink/65 block mb-1">EMAIL (OPTIONAL)</label>
                          <input id="team-member-email" value={teamForm.email} onChange={e => setTeamForm(p => ({ ...p, email: e.target.value }))} className="w-full border border-gold/30 px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest" placeholder="sarah@venue.co.nz" />
                        </div>
                        <div>
                          <label htmlFor="team-member-role" className="font-bebas tracking-widest text-[11px] text-ink/65 block mb-1">ROLE</label>
                          <select id="team-member-role" value={teamForm.role} onChange={e => setTeamForm(p => ({ ...p, role: e.target.value }))} className="w-full border border-gold/30 px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest bg-white">
                            {ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                          </select>
                        </div>
                        <div className="flex gap-2 pt-1">
                          <button onClick={() => { if (teamForm.name.trim()) createTeamMember.mutate({ name: teamForm.name.trim(), email: teamForm.email || undefined, role: teamForm.role }); }} disabled={!teamForm.name.trim() || createTeamMember.isPending} className="btn-forest text-cream font-bebas tracking-widest text-xs px-5 py-2 disabled:opacity-50">
                            {createTeamMember.isPending ? 'ADDING...' : 'ADD MEMBER'}
                          </button>
                          <button onClick={() => setShowTeamForm(false)} className="font-bebas tracking-widest text-xs px-5 py-2 border border-gold/30 text-ink/60 hover:bg-linen transition-colors">CANCEL</button>
                        </div>
                      </div>
                    </div>
                  )}
                  {!teamList || teamList.length === 0 ? (
                    <div className="dante-card p-8 text-center">
                      <p className="font-dm text-sage text-sm">No team members yet. Add staff so they can access the dashboard with their own login link.</p>
                    </div>
                  ) : (
                    <div className="dante-card divide-y divide-gold/20">
                      {teamList.map((member: any) => {
                        const link = getAccessLink(member.accessToken);
                        return (
                          <div key={member.id} className="p-4 flex items-center justify-between gap-4">
                            <div className="flex-1 min-w-0">
                              <div className="font-dm text-sm font-semibold text-ink">{member.name}</div>
                              <div className="flex items-center gap-2 mt-0.5">
                                <span className="font-bebas tracking-widest text-[11px] px-1.5 py-0.5 bg-linen text-ink/60">{member.role.toUpperCase()}</span>
                                {member.email && <span className="font-dm text-xs text-ink/60 truncate">{member.email}</span>}
                                {member.lastAccessedAt && <span className="font-dm text-xs text-ink/65">Last login: {new Date(member.lastAccessedAt).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })}</span>}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                onClick={() => { navigator.clipboard.writeText(link); toast.success('Login link copied!'); }}
                                className="font-bebas tracking-widest text-xs px-3 py-1.5 border border-forest/30 text-forest hover:bg-forest/5 transition-colors flex items-center gap-1"
                              >
                                COPY LINK
                              </button>
                              <button
                                onClick={() => { if (confirm(`Remove ${member.name}? Their login link will stop working.`)) deleteTeamMember.mutate({ id: member.id }); }}
                                className="font-bebas tracking-widest text-xs px-3 py-1.5 border border-red-200 text-red-400 hover:bg-red-50 transition-colors"
                              >
                                REMOVE
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                );
              })()}



              {/* ── AUTOMATED TASKS ─────────────────────────────── */}
              {settingsSubTab === "automated-tasks" && (() => {
                // Saved as-is (raw) so deleting one rule never rewrites the
                // others; parsed per row for the plain-language "When" column.
                const taskRules: any[] = (() => {
                  try { const v = JSON.parse((venueSettings as any)?.automatedTaskRules || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
                })();
                const statusLabel = (key: string) => pipelineStages.find(s => s.key === key)?.label ?? key.replace(/_/g, ' ');
                const saveRules = (rules: typeof taskRules) => {
                  updateSettings.mutate({ automatedTaskRules: JSON.stringify(rules) }, { onSuccess: () => utils.tasks.invalidate() });
                };
                const hasPackStatus = pipelineStages.some(s => s.key === FUNCTION_PACK_STATUS);
                const packRuleOverridden = parseTaskRules(taskRules).some(r => r.trigger === 'on_status_change' && r.status === FUNCTION_PACK_STATUS);
                return (
                <div className="max-w-3xl mx-auto">
                  <div className="flex items-center justify-between mb-6">
                    <h1 className="font-cormorant text-3xl font-semibold text-ink">Automated Tasks</h1>
                  </div>
                  <p className="font-dm text-sm text-stone-700 mb-1">When something happens on an enquiry or booking, a task is added to your Tasks list, linked to it.</p>
                  <p className="font-dm text-sm text-stone-700 mb-4">Each rule makes its task once per enquiry or booking — moving a lead back and forth won't double up.</p>
                  {hasPackStatus && !packRuleOverridden && (
                    <p className="font-dm text-xs text-stone-600 mb-4">Built in: moving an enquiry to {statusLabel(FUNCTION_PACK_STATUS)} adds a "Follow up" task due 5 days later. Add your own rule for that status to replace it.</p>
                  )}
                  <div className="bg-white border border-gray-200 rounded">
                    <div className="flex items-center justify-between p-4 border-b border-gray-200">
                      <h2 className="font-semibold text-gray-800">Task Rules</h2>
                      <button onClick={() => { setEditingTaskRule(null); setTaskRuleForm({ name: '', trigger: 'days_before_event', daysOffset: '3', priority: 'medium', status: '', doneWhenReplied: false }); setShowAddTaskRule(true); }} className="btn-forest text-cream text-xs font-bebas tracking-widest px-4 py-2">Add Rule</button>
                    </div>
                    {taskRules.length === 0 ? (
                      <div className="p-8 text-center">
                        <p className="font-dm text-sm text-ink/65">No automated task rules yet. Add one to get started.</p>
                      </div>
                    ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full">
                      <thead>
                        <tr className="border-b border-gray-100">
                          <th className="text-left p-3 text-xs font-medium text-gray-600">Task</th>
                          <th className="text-left p-3 text-xs font-medium text-gray-600">When</th>
                          <th className="text-left p-3 text-xs font-medium text-gray-600">Priority</th>
                          <th className="p-3"><span className="sr-only">Actions</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {taskRules.map((row, i) => {
                          const parsed = parseTaskRules([row])[0];
                          // Keyed by the key the rule runs under: a rule saved before
                          // ids keeps it as its id when edited, so its row (and the
                          // Edit button focus returns to) stays the same.
                          const ruleKey = taskRuleKey(row);
                          const ruleBtn = "inline-flex items-center justify-center w-8 h-8 pointer-coarse:w-11 pointer-coarse:h-11 rounded focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-forest";
                          return (
                          <tr key={ruleKey ?? i} className="border-b border-gray-50 hover:bg-gray-50">
                            <td className="p-3 text-sm text-gray-700">{row.name}</td>
                            <td className="p-3 text-sm text-gray-600">
                              {parsed ? describeTaskRule(parsed, statusLabel) : <span className="text-red-700">Can't run — edit or delete this rule</span>}
                            </td>
                            <td className="p-3 text-sm text-gray-600 capitalize">{row.priority === 'normal' ? 'medium' : row.priority}</td>
                            <td className="p-3 text-right whitespace-nowrap">
                              <button aria-label={`Edit rule: ${row.name}`} title="Edit rule"
                                onClick={() => { setEditingTaskRule({ key: ruleKey, index: i }); setTaskRuleForm(taskRuleFormValues(row)); setShowAddTaskRule(true); }}
                                className={`${ruleBtn} text-forest hover:bg-linen`}><Pencil className="w-4 h-4" aria-hidden="true" /></button>
                              <button aria-label={`Delete rule ${row.name}`} title="Delete rule" onClick={() => { const next = taskRules.filter((_, j) => j !== i); saveRules(next); }} className={`${ruleBtn} text-red-700 hover:bg-red-50`}><Trash2 className="w-4 h-4" aria-hidden="true" /></button>
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    </div>
                    )}
                  </div>
                </div>
                );
              })()}

              {/* Group Settings tab removed — panel was non-functional placeholder UI */}
              {false && settingsSubTab === ("group-settings" as any) && (
              <div className="max-w-3xl mx-auto space-y-6">
                <h1 className="font-cormorant text-3xl font-semibold text-ink">Group Settings</h1>
                {/* Automated Reminder Emails */}
                <div className="bg-white border border-gray-200 rounded">
                  <div className="flex items-center justify-between p-4 border-b border-gray-200">
                    <h2 className="font-semibold text-gray-800">Automated Reminder Emails</h2>
                    <button className="btn-forest text-cream text-xs font-bebas tracking-widest px-4 py-2">Add</button>
                  </div>
                  <table className="w-full">
                    <thead><tr className="border-b border-gray-100">
                      <th className="text-left p-3 text-xs font-medium text-gray-500">Name</th>
                      <th className="text-left p-3 text-xs font-medium text-gray-500">Send When</th>
                      <th className="text-left p-3 text-xs font-medium text-gray-500">Event Types</th>
                      <th className="p-3"></th>
                    </tr></thead>
                    <tbody>
                      {[{name:'Final Guest Count Reminder',when:'Off',type:'All Events'},{name:'Post-Event Feedback and Thank You',when:'Off',type:'All Events'},{name:'Remaining Balance Reminder',when:'Off',type:'All Events'}].map((row,i) => (
                        <tr key={i} className="border-b border-gray-50 hover:bg-gray-50">
                          <td className="p-3 text-sm text-gray-700">{row.name}</td>
                          <td className="p-3 text-sm text-gray-500">{row.when}</td>
                          <td className="p-3 text-sm text-gray-500">{row.type}</td>
                          <td className="p-3 text-right"><button aria-label="Delete" className="text-red-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {/* Template Emails */}
                <div className="bg-white border border-gray-200 rounded">
                  <div className="flex items-center justify-between flex-wrap gap-y-2 p-4 border-b border-gray-200">
                    <h2 className="font-semibold text-gray-800">Template Emails</h2>
                    <button className="btn-forest text-cream text-xs font-bebas tracking-widest px-4 py-2">Add</button>
                  </div>
                  <div className="p-3 text-xs text-gray-600 border-b border-gray-100">Name</div>
                  {['Available - Pay Deposit','Available - Select Menu Items','Lead Follow Up','New Event Software Email','Not Available','Proposal Sent Follow Up'].map((name,i) => (
                    <div key={i} className="flex items-center justify-between flex-wrap gap-y-2 p-3 border-b border-gray-50 hover:bg-gray-50">
                      <span className="text-sm text-gray-700">{name}</span>
                      <button aria-label="Delete" className="text-red-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
                    </div>
                  ))}
                </div>
                {/* Attachment Library */}
                <div className="bg-white border border-gray-200 rounded">
                  <div className="flex items-center justify-between p-4 border-b border-gray-200">
                    <h2 className="font-semibold text-gray-800">Attachment Library</h2>
                    <button className="btn-forest text-cream text-xs font-bebas tracking-widest px-4 py-2">Add</button>
                  </div>
                  <table className="w-full">
                    <thead><tr className="border-b border-gray-100">
                      <th className="text-left p-3 text-xs font-medium text-gray-500">Name</th>
                      <th className="text-left p-3 text-xs font-medium text-gray-500">Date Added</th>
                      <th className="text-left p-3 text-xs font-medium text-gray-500">Size</th>
                    </tr></thead>
                    <tbody><tr><td colSpan={3} className="p-6 text-center text-sm text-gray-600">No attachments yet</td></tr></tbody>
                  </table>
                </div>
                {/* Reporting Settings */}
                <div className="bg-white border border-gray-200 rounded p-4">
                  <h2 className="font-semibold text-gray-800 mb-4">Reporting Settings</h2>
                  <label htmlFor="set-revenue-basis" className="block text-xs text-gray-500 mb-1">Revenue projections based on</label>
                  <select id="set-revenue-basis" className="w-full border border-gray-200 rounded p-2 text-sm text-gray-700">
                    <option>Grand Total</option>
                    <option>Subtotal</option>
                  </select>
                  <p className="text-xs text-gray-600 mt-2">Choose whether to calculate revenue projections based on the grand total or subtotal.</p>
                </div>
                {/* Event Types */}
                <div className="bg-white border border-gray-200 rounded">
                  <div className="flex items-center justify-between flex-wrap gap-y-2 p-4 border-b border-gray-200">
                    <h2 className="font-semibold text-gray-800">Event Types</h2>
                    <button className="btn-forest text-cream text-xs font-bebas tracking-widest px-4 py-2">Add</button>
                  </div>
                  {['Anniversary','Birthday','Catering','Corporate','Engagement','Graduation','Happy Hour','Holiday Party','Large Group','Non Profit','Rehearsal Dinner','Wedding'].map((type,i) => (
                    <div key={i} className="flex items-center justify-between p-3 border-b border-gray-50 hover:bg-gray-50">
                      <span className="text-sm text-gray-700">{type}</span>
                      <button aria-label="Delete" className="text-red-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
                    </div>
                  ))}
                </div>
              </div>
              )}



              {/* ── GROUP CONTACT FORM ──────────────────────────── */}

              {/* ── FLOOR PLANS ─────────────────────────────────── */}
              {settingsSubTab === "floor-plans" && (
              <div className="h-full flex flex-col" style={{ minHeight: 0 }}>
                {editingFloorPlan ? (
                  /* ── Editor view ── */
                  <div className="flex flex-col" style={{ height: 'calc(100vh - 180px)', minHeight: 500 }}>
                    <div className="flex items-center gap-3 mb-3 flex-shrink-0">
                      <button
                        onClick={() => setEditingFloorPlan(null)}
                        className="flex items-center gap-1 text-xs font-bebas tracking-widest text-ink/70 hover:text-ink transition-colors"
                      >
                        <ChevronLeft className="w-3 h-3" /> BACK TO FLOOR PLANS
                      </button>
                    </div>
                    <div className="flex-1 border border-border rounded overflow-hidden" style={{ minHeight: 0 }}>
                      <FloorPlanEditor
                        key={editingFloorPlan.id ?? 'new'}
                        initialData={editingFloorPlan.canvasData ?? undefined}
                        name={editingFloorPlan.name ?? 'Floor Plan'}
                        bgImageUrl={editingFloorPlan.bgImageUrl ?? undefined}
                        isSaving={saveFloorPlan.isPending}
                        planId={editingFloorPlan.id ?? undefined}
                        shareToken={editingFloorPlan.shareToken ?? undefined}
                        onShareTokenGenerated={(token: string) => {
                          setEditingFloorPlan((prev: any) => ({ ...prev, shareToken: token }));
                          refetchFloorPlans();
                        }}
                        onSave={(canvasData: CanvasData, name: string, bgImageUrl?: string) => {
                          saveFloorPlan.mutate({
                            id: editingFloorPlan.id ?? undefined,
                            name,
                            canvasData,
                            bgImageUrl,
                          });
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  /* ── List view ── */
                  <div>
                    <div className="flex items-center justify-between mb-6">
                      <div>
                        <h1 className="font-cormorant text-3xl font-semibold text-ink">Floor Plans</h1>
                        <p className="font-dm text-sm text-ink/70 mt-1">Create and manage floor plan templates for your event spaces.</p>
                      </div>
                      <button
                        onClick={() => setEditingFloorPlan({ id: null, name: 'New Floor Plan', canvasData: null })}
                        className="btn-forest text-cream text-xs font-bebas tracking-widest px-4 py-2 flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" /> NEW FLOOR PLAN
                      </button>
                    </div>

                    {/* Info banner */}
                    <div className="bg-burgundy/5 border border-burgundy/20 rounded p-4 mb-6 flex items-start gap-3">
                      <Grid className="w-5 h-5 text-burgundy flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="font-dm text-sm text-ink font-medium">Interactive Floor Plan Builder</p>
                        <p className="font-dm text-xs text-ink/60 mt-1">Drag and drop tables, chairs, stages, bars, and more onto the canvas. Assign seat counts, rotate elements, and save templates to reuse across events.</p>
                      </div>
                    </div>

                    {/* ── Furniture Inventory ── */}
                    <div className="bg-white border border-gray-200 rounded mb-8">
                      <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
                        <div>
                          <h2 className="font-semibold text-gray-800 text-sm">Furniture Inventory</h2>
                          <p className="font-dm text-xs text-gray-600 mt-0.5">Define your actual tables and chairs — colours, sizes, quantities. These appear in the floor plan builder so you place real items.</p>
                        </div>
                        {!showInvForm && !editingInvId && (
                          <button
                            onClick={() => { setShowInvForm(true); setEditingInvId(null); setInvForm({ name: '', type: 'rect_table', color: '#d4a574', width: 120, height: 60, seats: '', quantity: '', notes: '', imageUrl: '' }); }}
                            className="flex items-center gap-1.5 bg-ink text-cream font-bebas tracking-widest text-xs px-4 py-2 hover:bg-ink/80 transition-colors"
                          >
                            <Plus className="w-3 h-3" /> ADD ITEM
                          </button>
                        )}
                      </div>

                      {/* Add / Edit form */}
                      {(showInvForm || editingInvId) && (
                        <div className="p-5 border-b border-gray-100 bg-gray-50">
                          <h3 className="font-bebas tracking-widest text-xs text-gray-500 mb-3">{editingInvId ? 'EDIT ITEM' : 'NEW INVENTORY ITEM'}</h3>
                          <div className="grid grid-cols-2 gap-3 mb-3">
                            <div className="col-span-2">
                              <label htmlFor="inv-name" className="font-bebas text-xs tracking-widest text-gray-500 block mb-1">NAME *</label>
                              <input id="inv-name" value={invForm.name} onChange={e => setInvForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Round Table — White Linen"
                                className="w-full border border-gray-200 px-3 py-1.5 text-sm font-dm focus:outline-none focus:border-burgundy" />
                            </div>
                            <div>
                              <label htmlFor="inv-shape" className="font-bebas text-xs tracking-widest text-gray-500 block mb-1">SHAPE</label>
                              <select id="inv-shape" value={invForm.type} onChange={e => { const t = e.target.value; const defs: Record<string,{w:number,h:number}> = {round_table:{w:80,h:80},rect_table:{w:120,h:60},chair:{w:30,h:30},bar:{w:160,h:50},stage:{w:200,h:80},dance_floor:{w:200,h:200},dj_booth:{w:80,h:60},buffet:{w:160,h:50},gift_table:{w:100,h:50},entrance:{w:60,h:20}}; const d = defs[t] ?? {w:80,h:60}; setInvForm(f => ({ ...f, type: t, width: d.w, height: d.h })); }}
                                className="w-full border border-gray-200 px-3 py-1.5 text-sm font-dm focus:outline-none focus:border-burgundy bg-white">
                                <option value="round_table">Round Table</option>
                                <option value="rect_table">Rect Table</option>
                                <option value="chair">Chair</option>
                                <option value="bar">Bar</option>
                                <option value="stage">Stage</option>
                                <option value="dance_floor">Dance Floor</option>
                                <option value="dj_booth">DJ Booth</option>
                                <option value="buffet">Buffet Table</option>
                                <option value="gift_table">Gift Table</option>
                                <option value="entrance">Entrance</option>
                              </select>
                            </div>
                            <div>
                              <label htmlFor="inv-colour" className="font-bebas text-xs tracking-widest text-gray-500 block mb-1">COLOUR</label>
                              <div className="flex items-center gap-2">
                                <input id="inv-colour" type="color" value={invForm.color} onChange={e => setInvForm(f => ({ ...f, color: e.target.value }))}
                                  className="w-10 h-8 border border-gray-200 rounded cursor-pointer flex-shrink-0" />
                                <div style={{ width: 32, height: 32, backgroundColor: invForm.color, borderRadius: invForm.type === 'round_table' ? '50%' : 2, border: '1.5px solid rgba(0,0,0,0.15)', flexShrink: 0 }} />
                                <span className="font-dm text-xs text-gray-600">{invForm.color}</span>
                              </div>
                            </div>
                            <div>
                              <label htmlFor="inv-width" className="font-bebas text-xs tracking-widest text-gray-500 block mb-1">WIDTH (px)</label>
                              <input id="inv-width" type="number" min="20" value={invForm.width} onChange={e => setInvForm(f => ({ ...f, width: parseInt(e.target.value) || 20 }))}
                                className="w-full border border-gray-200 px-3 py-1.5 text-sm font-dm focus:outline-none focus:border-burgundy" />
                            </div>
                            <div>
                              <label htmlFor="inv-height" className="font-bebas text-xs tracking-widest text-gray-500 block mb-1">HEIGHT (px)</label>
                              <input id="inv-height" type="number" min="20" value={invForm.height} onChange={e => setInvForm(f => ({ ...f, height: parseInt(e.target.value) || 20 }))}
                                className="w-full border border-gray-200 px-3 py-1.5 text-sm font-dm focus:outline-none focus:border-burgundy" />
                            </div>
                            <div>
                              <label htmlFor="inv-seats" className="font-bebas text-xs tracking-widest text-gray-500 block mb-1">SEATS</label>
                              <input id="inv-seats" type="number" min="1" value={invForm.seats} placeholder="–" onChange={e => setInvForm(f => ({ ...f, seats: e.target.value }))}
                                className="w-full border border-gray-200 px-3 py-1.5 text-sm font-dm focus:outline-none focus:border-burgundy" />
                            </div>
                            <div>
                              <label htmlFor="inv-qty" className="font-bebas text-xs tracking-widest text-gray-500 block mb-1">QTY OWNED</label>
                              <input id="inv-qty" type="number" min="1" value={invForm.quantity} placeholder="–" onChange={e => setInvForm(f => ({ ...f, quantity: e.target.value }))}
                                className="w-full border border-gray-200 px-3 py-1.5 text-sm font-dm focus:outline-none focus:border-burgundy" />
                            </div>
                            <div className="col-span-2">
                              <label htmlFor="inv-notes" className="font-bebas text-xs tracking-widest text-gray-500 block mb-1">NOTES</label>
                              <input id="inv-notes" value={invForm.notes} placeholder="e.g. Stored in back room" onChange={e => setInvForm(f => ({ ...f, notes: e.target.value }))}
                                className="w-full border border-gray-200 px-3 py-1.5 text-sm font-dm focus:outline-none focus:border-burgundy" />
                            </div>
                            <div className="col-span-2">
                              <label className="font-bebas text-xs tracking-widest text-gray-500 block mb-1">IMAGE <span className="normal-case font-dm text-gray-500">(PNG — optional)</span></label>
                              <div className="flex items-center gap-3">
                                {invForm.imageUrl ? (
                                  <div className="relative flex-shrink-0">
                                    <img src={invForm.imageUrl} alt="" className="w-12 h-12 object-contain border border-gray-200 rounded bg-gray-50" />
                                    <button type="button" aria-label="Remove image" onClick={() => setInvForm(f => ({ ...f, imageUrl: '' }))}
                                      className="absolute -top-1.5 -right-1.5 bg-white border border-gray-300 rounded-full w-4 h-4 flex items-center justify-center text-gray-600 hover:text-red-500">
                                      <X className="w-2.5 h-2.5" />
                                    </button>
                                  </div>
                                ) : (
                                  <div className="w-12 h-12 border border-dashed border-gray-300 rounded flex items-center justify-center text-gray-500 text-[12px] flex-shrink-0">none</div>
                                )}
                                <label className="cursor-pointer border border-dashed border-burgundy/40 hover:border-burgundy hover:bg-burgundy/5 px-3 py-1.5 rounded text-xs font-bebas tracking-wider text-gray-500 flex items-center gap-1.5 transition-colors">
                                  <Upload className="w-3 h-3" /> UPLOAD PNG
                                  <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={e => {
                                    const file = e.target.files?.[0]; if (!file) return;
                                    const img = new Image();
                                    const url = URL.createObjectURL(file);
                                    img.onload = () => {
                                      const MAX = 400;
                                      const scale = Math.min(1, MAX / Math.max(img.width, img.height));
                                      const c = document.createElement('canvas');
                                      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
                                      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
                                      setInvForm(f => ({ ...f, imageUrl: c.toDataURL('image/png') }));
                                      URL.revokeObjectURL(url);
                                    };
                                    img.onerror = () => { URL.revokeObjectURL(url); toast.error('Could not read image'); };
                                    img.src = url;
                                  }} />
                                </label>
                              </div>
                              <p className="font-dm text-[12px] text-gray-600 mt-1">Shows in this list and on the floor plan when placed. Transparent PNGs look best.</p>
                            </div>
                          </div>
                          <div className="flex gap-2">
                            <button onClick={() => { setShowInvForm(false); setEditingInvId(null); }} className="border border-gray-200 font-bebas tracking-widest text-xs px-4 py-2 text-gray-500 hover:text-gray-700 transition-colors">CANCEL</button>
                            <button onClick={handleSaveFurniture} disabled={createFurniture.isPending || updateFurniture.isPending}
                              className="bg-burgundy text-cream font-bebas tracking-widest text-xs px-6 py-2 hover:bg-burgundy/90 transition-colors disabled:opacity-50">
                              {createFurniture.isPending || updateFurniture.isPending ? 'SAVING...' : 'SAVE ITEM'}
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Inventory list */}
                      {!furnitureInventory || furnitureInventory.length === 0 ? (
                        <div className="p-8 text-center text-gray-600">
                          <p className="font-dm text-sm">No furniture items yet.</p>
                          <p className="font-dm text-xs mt-1">Add your tables and chairs to use them when building floor plans.</p>
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[600px]">
                          <thead>
                            <tr className="border-b border-gray-50">
                              <th className="text-left p-3 pl-5 text-xs font-medium text-gray-600 font-bebas tracking-widest">ITEM</th>
                              <th className="text-left p-3 text-xs font-medium text-gray-600 font-bebas tracking-widest">SHAPE</th>
                              <th className="text-left p-3 text-xs font-medium text-gray-600 font-bebas tracking-widest">SIZE</th>
                              <th className="text-left p-3 text-xs font-medium text-gray-600 font-bebas tracking-widest">SEATS</th>
                              <th className="text-left p-3 text-xs font-medium text-gray-600 font-bebas tracking-widest">QTY</th>
                              <th className="p-3"></th>
                            </tr>
                          </thead>
                          <tbody>
                            {(furnitureInventory as any[]).map((item) => (
                              <tr key={item.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                                <td className="p-3 pl-5">
                                  <div className="flex items-center gap-3">
                                    {item.imageUrl
                                      ? <img src={item.imageUrl} alt="" style={{ width: 32, height: 32, objectFit: 'contain', flexShrink: 0 }} className="rounded bg-gray-50 border border-gray-100" />
                                      : <div style={{ width: 28, height: 28, backgroundColor: item.color, borderRadius: item.type === 'round_table' ? '50%' : 2, border: '1.5px solid rgba(0,0,0,0.15)', flexShrink: 0 }} />}
                                    <div>
                                      <p className="font-dm text-sm text-gray-800 font-medium">{item.name}</p>
                                      {item.notes && <p className="font-dm text-xs text-gray-600 italic">{item.notes}</p>}
                                    </div>
                                  </div>
                                </td>
                                <td className="p-3 font-dm text-sm text-gray-500">{item.type.replace('_', ' ')}</td>
                                <td className="p-3 font-dm text-sm text-gray-500">{item.width}×{item.height}</td>
                                <td className="p-3 font-dm text-sm text-gray-500">{item.seats ?? '—'}</td>
                                <td className="p-3 font-dm text-sm text-gray-500">{item.quantity ?? '—'}</td>
                                <td className="p-3 text-right">
                                  <div className="flex items-center justify-end gap-2">
                                    <button aria-label="Edit item" onClick={() => { setEditingInvId(item.id); setShowInvForm(false); setInvForm({ name: item.name, type: item.type, color: item.color, width: item.width, height: item.height, seats: item.seats?.toString() ?? '', quantity: item.quantity?.toString() ?? '', notes: item.notes ?? '', imageUrl: item.imageUrl ?? '' }); }}
                                      className="text-gray-600 hover:text-gray-900 transition-colors"><Pencil className="w-3.5 h-3.5" /></button>
                                    <button aria-label="Delete item" onClick={() => { if (confirm(`Remove "${item.name}"?`)) deleteFurniture.mutate({ id: item.id }); }}
                                      className="text-red-300 hover:text-red-500 transition-colors"><Trash2 className="w-3.5 h-3.5" /></button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        </div>
                      )}
                    </div>

                    {/* Floor plans grid */}
                    {(floorPlansList ?? []).length === 0 ? (
                      <div className="bg-white border border-gray-200 rounded p-12 text-center">
                        <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                          <Grid className="w-8 h-8 text-gray-400" />
                        </div>
                        <h3 className="font-cormorant text-xl font-semibold text-gray-700 mb-2">No Floor Plans Yet</h3>
                        <p className="text-sm text-gray-600 mb-6 max-w-sm mx-auto">Create interactive floor plans for your event spaces. Drag and drop tables, chairs, and other elements to design your layouts.</p>
                        <button
                          onClick={() => setEditingFloorPlan({ id: null, name: 'New Floor Plan', canvasData: null })}
                          className="btn-forest text-cream text-xs font-bebas tracking-widest px-6 py-2"
                        >
                          CREATE FIRST FLOOR PLAN
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-4">
                        {(floorPlansList ?? []).map((plan: any) => (
                          <div key={plan.id} className="bg-white border border-gray-200 rounded overflow-hidden hover:border-burgundy/30 transition-colors group">
                            {/* Preview thumbnail */}
                            <div
                              className="h-36 bg-gray-50 border-b border-gray-100 flex items-center justify-center cursor-pointer relative"
                              onClick={() => setEditingFloorPlan(plan)}
                            >
                              {plan.canvasData?.elements?.length > 0 ? (
                                <div className="relative" style={{ transform: 'scale(0.18)', transformOrigin: 'center center', width: plan.canvasData.width, height: plan.canvasData.height, pointerEvents: 'none' }}>
                                  {plan.canvasData.elements.map((el: any) => (
                                    <div key={el.id} style={{
                                      position: 'absolute', left: el.x, top: el.y, width: el.width, height: el.height,
                                      backgroundColor: el.color ?? '#888',
                                      borderRadius: el.type?.includes('round') || el.type === 'chair' || el.type === 'plant' || el.type === 'pillar' ? '50%' : '3px',
                                      transform: `rotate(${el.rotation}deg)`,
                                      transformOrigin: 'center center',
                                    }} />
                                  ))}
                                </div>
                              ) : (
                                <Grid className="w-10 h-10 text-gray-300" />
                              )}
                              <div className="absolute inset-0 bg-burgundy/0 group-hover:bg-burgundy/5 transition-colors flex items-center justify-center">
                                <span className="opacity-100 md:opacity-0 md:group-hover:opacity-100 font-bebas tracking-widest text-xs text-burgundy bg-white/90 px-3 py-1 rounded transition-opacity">EDIT</span>
                              </div>
                            </div>
                            <div className="p-3 flex items-center justify-between">
                              <div>
                                <p className="font-dm text-sm font-semibold text-ink">{plan.name}</p>
                                <p className="font-dm text-xs text-ink/60">
                                  {plan.canvasData?.elements?.filter((e: any) => e.type?.includes('table')).length ?? 0} tables ·
                                  {' '}{plan.canvasData?.elements?.reduce((s: number, e: any) => s + (e.seats ?? 0), 0) ?? 0} seats
                                </p>
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => setEditingFloorPlan(plan)}
                                  className="p-1.5 text-ink/65 hover:text-ink transition-colors"
                                  title="Edit"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => { if (confirm('Delete this floor plan?')) deleteFloorPlan.mutate({ id: plan.id }); }}
                                  className="p-1.5 text-ink/65 hover:text-red-500 transition-colors"
                                  title="Delete"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
              )}

              {/* ── MENU & CATALOGUE ─────────────────────────────── */}
              {settingsSubTab === "menu" && (
              <div className="max-w-5xl mx-auto">
                <h1 className="font-cormorant text-3xl font-semibold text-ink mb-2">Menu</h1>
                <p className="font-dm text-sm text-ink/60 mb-6">Build your food &amp; beverage menu. Create custom categories under Food and Beverages, then add items inside each — by hand, by pasting CSV, or by letting AI parse a description for you.</p>

                {/* ── Runsheet F&B Courses (moved here from Venue Settings) ── */}
                {settingsForm && (
                  <div className="dante-card p-6 mb-6">
                    <h2 className="font-bebas text-xs tracking-widest text-sage mb-1">RUNSHEET F&amp;B COURSES</h2>
                    <p className="font-dm text-xs text-ink/70 mb-3">Customise the course headers used inside Runsheet Builder (one per line). Leave blank to use defaults.</p>
                    <textarea
                      rows={6}
                      aria-label="Runsheet F&B courses, one per line"
                      value={settingsForm.customCourses || ''}
                      onChange={e => {
                        setSettingsForm((f: any) => ({ ...f, customCourses: e.target.value }));
                      }}
                      placeholder={'Canapes\nEntree\nMain\nDessert\nCheese\nDrinks\nOther'}
                      className="w-full border border-gold/20 rounded-sm px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest bg-white resize-y"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const raw = settingsForm.customCourses ?? '';
                        const lines = raw.split('\n').map((s: string) => s.trim()).filter(Boolean);
                        updateSettings.mutate({ customCourses: JSON.stringify(lines) });
                      }}
                      disabled={updateSettings.isPending}
                      className="mt-3 btn-forest font-bebas tracking-widest text-xs px-5 py-2 text-cream disabled:opacity-50">
                      {updateSettings.isPending ? 'SAVING…' : 'SAVE COURSES'}
                    </button>
                  </div>
                )}

                {/* ── PACKAGES TAB ── */}
                {/* ── CATALOGUE TAB ── */}
                {menuSettingsSection === 'catalogue' && (<div>
                <p className="font-dm text-sm text-ink/70 mb-6">Build your food and drink catalogue. Items can be selected when building proposals and runsheets. Prices exclude GST. Hide an item to take it off the menu without losing it from past events.</p>

                {/* Type tabs */}
                <div className="flex gap-0 mb-6 border-b border-gold/20">
                  {(['food','drink'] as const).map(t => (
                    <button key={t} onClick={() => { setCatalogActiveType(t); setCatalogActiveCategoryId(null); }} aria-pressed={catalogActiveType === t}
                      className={`font-bebas tracking-widest text-sm px-6 py-2.5 border-b-2 transition-colors ${
                        catalogActiveType === t ? 'border-forest text-forest' : 'border-transparent text-ink/65 hover:text-ink/70'
                      }`}>
                      {t === 'food' ? '🍽 FOOD' : '🍷 BEVERAGES'}
                    </button>
                  ))}
                </div>

                <div className="flex flex-col md:flex-row gap-4">
                  {/* Left: Category list */}
                  <div className="w-full md:w-56 flex-shrink-0">
                    <div className="bg-white border border-gold/20 rounded">
                      <div className="flex items-center justify-between flex-wrap gap-y-2 px-3 py-2.5 border-b border-gold/10">
                        <span className="font-bebas tracking-widest text-xs text-ink/70">CATEGORIES</span>
                        <button aria-label="Add category" onClick={() => { setCatalogCategoryForm({ name: '', type: catalogActiveType, description: '' }); setShowCatalogCategoryForm(true); }}
                          className="text-forest hover:text-forest-dark"><Plus className="w-4 h-4" /></button>
                      </div>
                      {showCatalogCategoryForm && (
                        <form onSubmit={e => { e.preventDefault(); createCatalogCategory.mutate({ name: catalogCategoryForm.name, type: catalogActiveType, description: catalogCategoryForm.description || undefined }); }}
                          className="p-3 border-b border-gold/10 bg-linen/40 space-y-2">
                          <Input required aria-label="Category name" value={catalogCategoryForm.name} onChange={e => setCatalogCategoryForm(f => ({ ...f, name: e.target.value }))}
                            placeholder={catalogActiveType === 'food' ? 'e.g. Canapés, Grazing, Shared Plates…' : 'e.g. Wines, Cocktails, Beer, Non-Alcoholic…'}
                            className="rounded-none border border-gold/30 text-sm h-8" />
                          <div className="flex gap-1.5">
                            <button type="submit" disabled={createCatalogCategory.isPending} className="btn-forest text-cream font-bebas tracking-widest text-xs px-3 py-1">ADD</button>
                            <button type="button" onClick={() => setShowCatalogCategoryForm(false)} className="border border-gray-300 text-gray-500 text-xs px-3 py-1">Cancel</button>
                          </div>
                        </form>
                      )}
                      <div className="divide-y divide-gold/10">
                        {(catalogCategories ?? []).filter((c: any) => c.type === catalogActiveType).length === 0 && !showCatalogCategoryForm && (
                          <p className="p-4 text-xs text-center text-ink/65">No categories yet</p>
                        )}
                        {(catalogCategories ?? []).filter((c: any) => c.type === catalogActiveType).map((cat: any) => (
                          <div key={cat.id}
                            className={`flex items-center justify-between px-3 py-2.5 cursor-pointer transition-colors group ${
                              catalogActiveCategoryId === cat.id ? 'bg-forest/8 border-l-2 border-forest' : 'hover:bg-linen/60'
                            }`}
                            onClick={() => setCatalogActiveCategoryId(cat.id)}>
                            <span className={`font-dm text-sm truncate ${ catalogActiveCategoryId === cat.id ? 'text-forest font-semibold' : 'text-ink/70' }`}>{cat.name}</span>
                            <button aria-label="Delete category" onClick={e => { e.stopPropagation(); if (confirm(`Delete "${cat.name}" and all its items?`)) deleteCatalogCategory.mutate({ id: cat.id }); }}
                              className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:[@media(hover:none)]:opacity-100 text-red-400 hover:text-red-600 transition-opacity">
                              <Trash2 className="w-3.5 h-3.5" /></button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Right: Items panel */}
                  <div className="flex-1 min-w-0">
                    {catalogActiveCategoryId === null ? (
                      <div className="bg-white border border-gold/20 rounded flex items-center justify-center h-48">
                        <p className="font-dm text-sm text-ink/65">Select a category to view and manage its items</p>
                      </div>
                    ) : (
                      <div className="bg-white border border-gold/20 rounded">
                        <div className="flex items-center justify-between px-4 py-3 border-b border-gold/10">
                          <span className="font-bebas tracking-widest text-xs text-ink/70">
                            {(catalogCategories ?? []).find((c: any) => c.id === catalogActiveCategoryId)?.name?.toUpperCase() ?? 'ITEMS'}
                          </span>
                          <div className="flex items-center gap-2">
                            <div className="flex items-center gap-1.5 border border-gold/30 px-2 py-1">
                              <Users className="w-3 h-3 text-sage" />
                              <input
                                type="number"
                                min="1"
                                value={catalogGuestCount}
                                onChange={e => setCatalogGuestCount(e.target.value)}
                                placeholder="Guests"
                                aria-label="Guests"
                                className="w-16 font-dm text-xs text-ink bg-transparent outline-none placeholder:text-ink/65"
                              />
                            </div>
                            <button onClick={() => { setShowCatalogAiPanel(v => !v); setShowCatalogCsvImport(false); }}
                              className={`font-bebas tracking-widest text-xs px-3 py-1.5 transition-colors border ${showCatalogAiPanel ? 'bg-forest text-cream border-forest' : 'border-forest/40 text-forest hover:bg-forest/10'}`}>✨ AI ADD</button>
                            <label className={`font-bebas tracking-widest text-xs px-3 py-1.5 transition-colors border cursor-pointer ${catalogPdfLoading ? 'bg-forest/40 text-cream border-forest cursor-wait' : 'border-forest/40 text-forest hover:bg-forest/10'}`}>
                              {catalogPdfLoading ? 'READING…' : '📄 UPLOAD PDF'}
                              <input type="file" accept="application/pdf,.pdf" className="sr-only" disabled={catalogPdfLoading}
                                onChange={async e => {
                                  const file = e.target.files?.[0];
                                  e.target.value = "";
                                  if (!file || !catalogActiveCategoryId) return;
                                  if (file.size > 25 * 1024 * 1024) { toast.error("PDF is too large (max 25 MB)"); return; }
                                  setCatalogPdfLoading(true);
                                  try {
                                    const text = await extractTextFromPdf(file);
                                    if (!text.trim()) { toast.error("Couldn't read any text from that PDF — it may be scanned/image-only."); return; }
                                    setShowCatalogAiPanel(true);
                                    setShowCatalogCsvImport(false);
                                    setCatalogAiText(text);
                                    const res = await parseFnbForCatalog.mutateAsync({ text });
                                    const isBeverageCategory = catalogActiveType !== 'food';
                                    const parsed = (res.fnbItems ?? []).map((x: any) => {
                                      const raw = String(x.dishName ?? x.name ?? '').trim();
                                      const priceMatch = raw.match(/\$?\s*(\d+(?:\.\d+)?)/);
                                      const cleanName = raw.replace(/[-–—:|]?\s*\$?\s*\d+(?:\.\d+)?\s*(?:pp|per\s*person|per\s*item|each|per\s*bottle|per\s*glass)?\s*$/i, '').trim() || raw;
                                      const desc = String(x.description ?? '').trim();
                                      const aiPrice = typeof x.price === 'number' ? x.price : (typeof x.price === 'string' ? parseFloat(x.price) : NaN);
                                      const descPriceMatch = !priceMatch ? desc.match(/\$?\s*(\d+(?:\.\d+)?)/) : null;
                                      const fallbackPriceStr = priceMatch?.[1] ?? descPriceMatch?.[1];
                                      const price = Number.isFinite(aiPrice) && aiPrice > 0 ? aiPrice : (fallbackPriceStr ? parseFloat(fallbackPriceStr) : 0);
                                      const lower = (raw + ' ' + desc).toLowerCase();
                                      const aiPricingType = x.pricingType === 'per_item' || x.pricingType === 'per_person' ? x.pricingType : null;
                                      const keywordPerItem = /(\bper\s*item\b|\beach\b|\bpiece\b|\bbottle\b|\bglass\b|\bcocktail\b|\bdrink\b|\bcan\b|\btap\b|\bpint\b|\bschooner\b)/.test(lower);
                                      const pricingType: 'per_person'|'per_item' = aiPricingType ?? (keywordPerItem ? 'per_item' : (isBeverageCategory ? 'per_item' : 'per_person'));
                                      const unit = (typeof x.unit === 'string' && x.unit.trim()) ? x.unit.trim() : (pricingType === 'per_item' ? 'piece' : 'person');
                                      return { name: cleanName, description: desc || undefined, price, pricingType, unit, allergens: x.dietary || undefined };
                                    }).filter((x: any) => x.name);
                                    setCatalogAiPreview(parsed);
                                    if (!parsed.length) toast.error("AI couldn't find any items in that PDF");
                                    else toast.success(`Found ${parsed.length} items — review and confirm below`);
                                  } catch (err: any) {
                                    toast.error('PDF parse failed: ' + (err?.message ?? 'unknown error'));
                                  } finally {
                                    setCatalogPdfLoading(false);
                                  }
                                }} />
                            </label>
                            <button onClick={() => { setShowCatalogCsvImport(v => !v); setShowCatalogAiPanel(false); }}
                              className="border border-gold/30 text-ink/60 font-bebas tracking-widest text-xs px-3 py-1.5 hover:border-forest hover:text-forest transition-colors">CSV / PASTE</button>
                            <button onClick={() => { setEditingCatalogItemId(null); setCatalogItemForm({ name: '', description: '', pricingType: 'per_person', price: '', unit: 'person', allergens: '' }); setShowCatalogItemForm(true); }}
                              className="btn-forest text-cream font-bebas tracking-widest text-xs px-3 py-1.5">+ ADD ITEM</button>
                          </div>
                        </div>

                        {/* AI smart-add panel */}
                        {showCatalogAiPanel && (
                          <div className="p-4 border-b border-gold/10 bg-forest/5 space-y-3">
                            <div>
                              <p className="font-dm text-xs text-ink/70 mb-1"><span className="font-semibold text-forest">✨ AI Smart Add</span> — paste anything: a menu PDF excerpt, a supplier list, an email, even a rough description. AI will extract items into the current category.</p>
                              <p className="font-dm text-[12px] text-ink/60">Adding to <span className="font-semibold text-ink/70">{(catalogCategories ?? []).find((c: any) => c.id === catalogActiveCategoryId)?.name ?? '—'}</span></p>
                            </div>
                            <Textarea value={catalogAiText} onChange={e => setCatalogAiText(e.target.value)} aria-label="Text for AI Smart Add"
                              placeholder={catalogActiveType === 'food'
                                ? "e.g.\n• Smoked salmon blini with creme fraiche - $8.50pp\n• Pork belly bao buns - $9 each\n• Vegetarian arancini, pea & mint - $6.50pp (V, GF available)\n\n…or just paste a whole menu and let AI sort it out."
                                : "e.g.\nNZ Pinot Noir 2022 - $14 per glass / $65 per bottle\nLocal IPA on tap - $12\nEspresso Martini cocktail - $18\nHouse-made lemonade (non-alc) - $7"}
                              className="rounded-none border border-forest/30 text-sm h-32" />
                            {catalogAiPreview.length > 0 && (
                              <div className="bg-white border border-forest/30 rounded p-2 max-h-56 overflow-auto">
                                <p className="font-bebas tracking-widest text-[11px] text-forest mb-2 px-1">PREVIEW · {catalogAiPreview.length} ITEMS — review then confirm</p>
                                <div className="divide-y divide-gold/10">
                                  {catalogAiPreview.map((it, i) => (
                                    <div key={i} className="flex items-center justify-between gap-2 px-1 py-1.5">
                                      <div className="min-w-0 flex-1">
                                        <div className="font-dm text-sm text-ink truncate">{it.name}</div>
                                        {it.description && <div className="font-dm text-[12px] text-ink/70 truncate">{it.description}</div>}
                                      </div>
                                      <span className="font-dm text-xs text-ink/70 whitespace-nowrap">${(it.price ?? 0).toFixed(2)} <span className="text-ink/65">/ {it.unit ?? (it.pricingType === 'per_item' ? 'item' : 'person')}</span></span>
                                      <button aria-label="Remove item" onClick={() => setCatalogAiPreview(p => p.filter((_, j) => j !== i))} className="text-red-400 hover:text-red-600"><Trash2 className="w-3.5 h-3.5" /></button>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                            <div className="flex gap-2 flex-wrap">
                              {catalogAiPreview.length === 0 ? (
                                <button onClick={async () => {
                                  if (!catalogAiText.trim() || !catalogActiveCategoryId) return;
                                  try {
                                    const res = await parseFnbForCatalog.mutateAsync({ text: catalogAiText });
                                    const isBeverageCategory = catalogActiveType !== 'food';
                                    const parsed = (res.fnbItems ?? []).map((x: any) => {
                                      const raw = String(x.dishName ?? x.name ?? '').trim();
                                      const priceMatch = raw.match(/\$?\s*(\d+(?:\.\d+)?)/);
                                      const cleanName = raw.replace(/[-–—:|]?\s*\$?\s*\d+(?:\.\d+)?\s*(?:pp|per\s*person|per\s*item|each|per\s*bottle|per\s*glass)?\s*$/i, '').trim() || raw;
                                      const desc = String(x.description ?? '').trim();
                                      // Prefer AI-supplied price; fall back to scraping the name/description.
                                      const aiPrice = typeof x.price === 'number' ? x.price : (typeof x.price === 'string' ? parseFloat(x.price) : NaN);
                                      const descPriceMatch = !priceMatch ? desc.match(/\$?\s*(\d+(?:\.\d+)?)/) : null;
                                      const fallbackPriceStr = priceMatch?.[1] ?? descPriceMatch?.[1];
                                      const price = Number.isFinite(aiPrice) && aiPrice > 0
                                        ? aiPrice
                                        : (fallbackPriceStr ? parseFloat(fallbackPriceStr) : 0);
                                      // Prefer AI-supplied pricingType; fall back to keyword check; default to per_item for drinks.
                                      const lower = (raw + ' ' + desc).toLowerCase();
                                      const aiPricingType = x.pricingType === 'per_item' || x.pricingType === 'per_person' ? x.pricingType : null;
                                      const keywordPerItem = /(\bper\s*item\b|\beach\b|\bpiece\b|\bbottle\b|\bglass\b|\bcocktail\b|\bdrink\b|\bcan\b|\btap\b|\bpint\b|\bschooner\b)/.test(lower);
                                      const pricingType: 'per_person'|'per_item' = aiPricingType
                                        ?? (keywordPerItem ? 'per_item' : (isBeverageCategory ? 'per_item' : 'per_person'));
                                      const unit = (typeof x.unit === 'string' && x.unit.trim()) ? x.unit.trim() : (pricingType === 'per_item' ? 'piece' : 'person');
                                      return { name: cleanName, description: desc || undefined, price, pricingType, unit, allergens: x.dietary || undefined };
                                    }).filter((x: any) => x.name);
                                    setCatalogAiPreview(parsed);
                                    if (!parsed.length) toast.error("AI couldn't find any items in that text");
                                  } catch (err: any) {
                                    toast.error('AI parse failed: ' + (err?.message ?? 'unknown error'));
                                  }
                                }} disabled={parseFnbForCatalog.isPending || !catalogAiText.trim() || !catalogActiveCategoryId}
                                  className="btn-forest text-cream font-bebas tracking-widest text-xs px-4 py-1.5">{parseFnbForCatalog.isPending ? 'PARSING…' : '✨ PARSE WITH AI'}</button>
                              ) : (
                                <>
                                  <button onClick={() => {
                                    if (!catalogActiveCategoryId) return;
                                    const rows = catalogAiPreview.map(it => ({ categoryId: catalogActiveCategoryId, name: it.name, description: it.description, pricingType: it.pricingType ?? 'per_person', price: it.price ?? 0, unit: it.unit ?? (it.pricingType === 'per_item' ? 'piece' : 'person'), allergens: it.allergens }));
                                    bulkCreateCatalogItems.mutate(rows, { onSuccess: () => { setCatalogAiPreview([]); setCatalogAiText(''); setShowCatalogAiPanel(false); } });
                                  }} disabled={bulkCreateCatalogItems.isPending}
                                    className="btn-forest text-cream font-bebas tracking-widest text-xs px-4 py-1.5">ADD {catalogAiPreview.length} ITEMS</button>
                                  <button onClick={() => setCatalogAiPreview([])}
                                    className="border border-gold/30 text-ink/60 font-bebas tracking-widest text-xs px-3 py-1.5">RE-PARSE</button>
                                </>
                              )}
                              <button onClick={() => { setShowCatalogAiPanel(false); setCatalogAiText(''); setCatalogAiPreview([]); }}
                                className="border border-gray-300 text-gray-500 text-xs px-3 py-1.5">Cancel</button>
                            </div>
                          </div>
                        )}

                        {/* CSV Import panel */}
                        {showCatalogCsvImport && (
                          <div className="p-4 border-b border-gold/10 bg-linen/40 space-y-3">
                            <p className="font-dm text-xs text-ink/60">Paste CSV data below. Format: <code className="bg-gold/10 px-1">name, description, pricing_type (per_person/per_item), price, unit, allergens</code></p>
                            <Textarea value={catalogCsvText} onChange={e => setCatalogCsvText(e.target.value)} aria-label="CSV data"
                              placeholder="Smoked Salmon Blini, Served with crème fraîche, per_person, 8.50, person, gluten\nVegetable Spring Roll, Crispy and golden, per_item, 3.00, piece,"
                              className="rounded-none border border-gold/30 font-mono text-xs h-28" />
                            <div className="flex gap-2">
                              <button onClick={() => {
                                const rows = catalogCsvText.trim().split('\n').filter(Boolean).map(line => {
                                  const [name, description, pricingType, price, unit, allergens] = line.split(',').map(s => s.trim());
                                  return { categoryId: catalogActiveCategoryId!, name: name || '', description: description || undefined,
                                    pricingType: (pricingType === 'per_item' ? 'per_item' : 'per_person') as 'per_person'|'per_item',
                                    price: parseFloat(price) || 0, unit: unit || 'person', allergens: allergens || undefined };
                                }).filter(r => r.name);
                                if (rows.length) bulkCreateCatalogItems.mutate(rows);
                              }} disabled={bulkCreateCatalogItems.isPending || !catalogCsvText.trim()}
                                className="btn-forest text-cream font-bebas tracking-widest text-xs px-4 py-1.5">IMPORT {catalogCsvText.trim().split('\n').filter(Boolean).length} ROWS</button>
                              <button onClick={() => { setShowCatalogCsvImport(false); setCatalogCsvText(''); }} className="border border-gray-300 text-gray-500 text-xs px-3 py-1.5">Cancel</button>
                            </div>
                          </div>
                        )}

                        {/* Add/Edit item form */}
                        {showCatalogItemForm && (
                          <form onSubmit={e => { e.preventDefault();
                            const data = { name: catalogItemForm.name, description: catalogItemForm.description || undefined,
                              pricingType: catalogItemForm.pricingType, price: parseFloat(catalogItemForm.price) || 0,
                              unit: catalogItemForm.unit || 'person', allergens: catalogItemForm.allergens || undefined };
                            if (editingCatalogItemId) updateCatalogItem.mutate({ id: editingCatalogItemId, ...data });
                            else createCatalogItem.mutate({ categoryId: catalogActiveCategoryId!, ...data });
                          }} className="p-4 border-b border-gold/10 bg-linen/30 space-y-3">
                            <div className="grid grid-cols-2 gap-3">
                              <div>
                                <label htmlFor="cat-item-name" className="font-bebas text-xs tracking-widest text-sage block mb-1">ITEM NAME *</label>
                                <Input id="cat-item-name" required value={catalogItemForm.name} onChange={e => setCatalogItemForm(f => ({ ...f, name: e.target.value }))}
                                  placeholder="e.g. Smoked Salmon Blini" className="rounded-none border border-gold/30 text-sm h-9" />
                              </div>
                              <div>
                                <label htmlFor="cat-item-price" className="font-bebas text-xs tracking-widest text-sage block mb-1">PRICE (NZD, EXCL. GST)</label>
                                <Input id="cat-item-price" type="number" step="0.01" value={catalogItemForm.price} onChange={e => setCatalogItemForm(f => ({ ...f, price: e.target.value }))}
                                  placeholder="8.50" className="rounded-none border border-gold/30 text-sm h-9" />
                              </div>
                            </div>
                            <div>
                              <label htmlFor="cat-item-description" className="font-bebas text-xs tracking-widest text-sage block mb-1">DESCRIPTION</label>
                              <Input id="cat-item-description" value={catalogItemForm.description} onChange={e => setCatalogItemForm(f => ({ ...f, description: e.target.value }))}
                                placeholder="Optional description" className="rounded-none border border-gold/30 text-sm h-9" />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                              <div>
                                <label className="font-bebas text-xs tracking-widest text-sage block mb-1">PRICING TYPE</label>
                                <div className="flex">
                                  <button type="button" onClick={() => setCatalogItemForm(f => ({ ...f, pricingType: 'per_person', unit: 'person' }))}
                                    className={`flex-1 font-bebas tracking-widest text-xs py-2 border transition-colors ${
                                      catalogItemForm.pricingType === 'per_person' ? 'bg-forest text-cream border-forest' : 'border-gold/30 text-ink/70 hover:border-forest'
                                    }`}>PER PERSON</button>
                                  <button type="button" onClick={() => setCatalogItemForm(f => ({ ...f, pricingType: 'per_item', unit: 'piece' }))}
                                    className={`flex-1 font-bebas tracking-widest text-xs py-2 border border-l-0 transition-colors ${
                                      catalogItemForm.pricingType === 'per_item' ? 'bg-forest text-cream border-forest' : 'border-gold/30 text-ink/70 hover:border-forest'
                                    }`}>PER ITEM</button>
                                </div>
                              </div>
                              <div>
                                <label htmlFor="cat-item-unit" className="font-bebas text-xs tracking-widest text-sage block mb-1">UNIT LABEL</label>
                                <Input id="cat-item-unit" value={catalogItemForm.unit} onChange={e => setCatalogItemForm(f => ({ ...f, unit: e.target.value }))}
                                  placeholder={catalogItemForm.pricingType === 'per_person' ? 'person' : 'piece'}
                                  className="rounded-none border border-gold/30 text-sm h-9" />
                              </div>
                            </div>
                            <div>
                              <label htmlFor="cat-item-allergens" className="font-bebas text-xs tracking-widest text-sage block mb-1">DIETARY &amp; ALLERGENS</label>
                              <Input id="cat-item-allergens" value={catalogItemForm.allergens} onChange={e => setCatalogItemForm(f => ({ ...f, allergens: e.target.value }))}
                                placeholder="e.g. V · GFA · DFA, contains nuts" className="rounded-none border border-gold/30 text-sm h-9" />
                            </div>
                            <div className="flex gap-2">
                              <button type="submit" disabled={createCatalogItem.isPending || updateCatalogItem.isPending}
                                className="btn-forest text-cream font-bebas tracking-widest text-xs px-4 py-2">{editingCatalogItemId ? 'UPDATE' : 'ADD ITEM'}</button>
                              <button type="button" onClick={() => { setShowCatalogItemForm(false); setEditingCatalogItemId(null); }}
                                className="border border-gray-300 text-gray-500 text-xs px-3 py-2">Cancel</button>
                            </div>
                          </form>
                        )}

                        {/* Items list */}
                        {(() => {
                          // Items still on the menu first; hidden ones underneath.
                          const items = [...(catalogItems ?? [])].sort((a: any, b: any) => Number(b.available) - Number(a.available));
                          const guests = parseInt(catalogGuestCount) || 0;
                          const totalCost = items.reduce((sum: number, item: any) => {
                            if (item.price <= 0) return sum;
                            return sum + (item.pricingType === 'per_person' ? (item.price / 100) * guests : item.price / 100);
                          }, 0);
                          const selectedCount = catalogSelectedIds.size;
                          const allSelected = items.length > 0 && items.every((i: any) => catalogSelectedIds.has(i.id));
                          return (
                          <div>
                            {/* Bulk action bar — appears whenever 1+ rows are selected. */}
                            {selectedCount > 0 && (
                              <div className="flex items-center justify-between flex-wrap gap-y-2 px-4 py-2.5 bg-forest/10 border-b border-forest/20">
                                <span className="font-bebas tracking-widest text-xs text-forest">
                                  {selectedCount} SELECTED
                                </span>
                                <div className="flex items-center gap-2">
                                  <button
                                    onClick={() => bulkUpdateCatalogItems.mutate({ ids: Array.from(catalogSelectedIds), patch: { pricingType: 'per_person' } })}
                                    disabled={bulkUpdateCatalogItems.isPending}
                                    className="font-bebas tracking-widest text-[11px] px-2.5 py-1 border border-forest/40 text-forest hover:bg-forest/15">
                                    SET PER PERSON
                                  </button>
                                  <button
                                    onClick={() => bulkUpdateCatalogItems.mutate({ ids: Array.from(catalogSelectedIds), patch: { pricingType: 'per_item' } })}
                                    disabled={bulkUpdateCatalogItems.isPending}
                                    className="font-bebas tracking-widest text-[11px] px-2.5 py-1 border border-forest/40 text-forest hover:bg-forest/15">
                                    SET PER ITEM
                                  </button>
                                  <button
                                    onClick={() => {
                                      const raw = window.prompt('Set price for all selected items (in dollars, e.g. 12.50). Leave blank to cancel.');
                                      if (!raw) return;
                                      const n = Number(raw);
                                      if (!Number.isFinite(n) || n < 0) { toast.error('Invalid price'); return; }
                                      bulkUpdateCatalogItems.mutate({ ids: Array.from(catalogSelectedIds), patch: { price: n } });
                                    }}
                                    disabled={bulkUpdateCatalogItems.isPending}
                                    className="font-bebas tracking-widest text-[11px] px-2.5 py-1 border border-forest/40 text-forest hover:bg-forest/15">
                                    SET PRICE…
                                  </button>
                                  <button
                                    onClick={() => {
                                      const target = (catalogCategories ?? []).filter((c: any) => c.type === catalogActiveType && c.id !== catalogActiveCategoryId);
                                      if (target.length === 0) { toast.error('No other categories to move to'); return; }
                                      const choice = window.prompt(`Move ${selectedCount} item${selectedCount !== 1 ? 's' : ''} to which category?\n\n${target.map((c: any, i: number) => `${i + 1}. ${c.name}`).join('\n')}\n\nEnter a number:`);
                                      if (!choice) return;
                                      const idx = parseInt(choice, 10) - 1;
                                      if (Number.isNaN(idx) || idx < 0 || idx >= target.length) { toast.error('Invalid choice'); return; }
                                      bulkUpdateCatalogItems.mutate({ ids: Array.from(catalogSelectedIds), patch: { categoryId: target[idx].id } });
                                    }}
                                    disabled={bulkUpdateCatalogItems.isPending}
                                    className="font-bebas tracking-widest text-[11px] px-2.5 py-1 border border-forest/40 text-forest hover:bg-forest/15">
                                    MOVE TO…
                                  </button>
                                  <button
                                    onClick={() => {
                                      if (!confirm(`Delete ${selectedCount} item${selectedCount !== 1 ? 's' : ''}? This cannot be undone.`)) return;
                                      bulkDeleteCatalogItems.mutate({ ids: Array.from(catalogSelectedIds) });
                                    }}
                                    disabled={bulkDeleteCatalogItems.isPending}
                                    className="font-bebas tracking-widest text-[11px] px-2.5 py-1 border border-red-400 text-red-600 hover:bg-red-50">
                                    DELETE
                                  </button>
                                  <button
                                    onClick={() => setCatalogSelectedIds(new Set())}
                                    className="font-bebas tracking-widest text-[11px] px-2 py-1 text-ink/65 hover:text-ink/70">
                                    CLEAR
                                  </button>
                                </div>
                              </div>
                            )}
                            {/* Select-all row */}
                            {items.length > 0 && (
                              <div className="flex items-center gap-2 px-4 py-2 border-b border-gold/10 bg-linen/30">
                                <input
                                  type="checkbox"
                                  aria-label="Select all items"
                                  checked={allSelected}
                                  onChange={() => {
                                    setCatalogSelectedIds(allSelected ? new Set() : new Set(items.map((i: any) => i.id)));
                                  }}
                                  className="cursor-pointer"
                                />
                                <span className="font-bebas tracking-widest text-[11px] text-ink/65">{allSelected ? 'DESELECT ALL' : 'SELECT ALL'}</span>
                              </div>
                            )}
                            <div className="divide-y divide-gold/10">
                              {items.length === 0 && !showCatalogItemForm && (
                                <p className="p-6 text-center text-sm text-ink/65">No items yet. Click + Add Item to get started, or use CSV Import.</p>
                              )}
                              {items.map((item: any) => {
                                const unitPrice = item.price / 100;
                                const lineTotal = item.price > 0 && guests > 0
                                  ? (item.pricingType === 'per_person' ? unitPrice * guests : unitPrice)
                                  : null;
                                const isSelected = catalogSelectedIds.has(item.id);
                                return (
                                <div key={item.id} className={`flex flex-wrap md:flex-nowrap items-start justify-between gap-y-2 px-4 py-3 group ${isSelected ? 'bg-forest/5' : 'hover:bg-linen/30'} ${item.available ? '' : 'bg-stone-50'}`}>
                                  <input
                                    type="checkbox"
                                    aria-label={`Select ${item.name}`}
                                    checked={isSelected}
                                    onChange={() => toggleCatalogSelected(item.id)}
                                    className="mt-1 mr-3 cursor-pointer flex-shrink-0"
                                  />
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className={`font-dm text-sm font-medium ${item.available ? 'text-ink' : 'text-stone-500 line-through'}`}>{item.name}</span>
                                      {!item.available && <span className="font-bebas tracking-widest text-[11px] px-1.5 py-0.5 bg-stone-200 text-stone-700">NOT ON MENU</span>}
                                      <span className={`font-bebas tracking-widest text-[11px] px-1.5 py-0.5 ${
                                        item.pricingType === 'per_person' ? 'bg-forest/10 text-forest' : 'bg-gold/15 text-amber-700'
                                      }`}>{item.pricingType === 'per_person' ? 'PER PERSON' : 'PER ITEM'}</span>
                                      {item.allergens && <span className="font-dm text-[12px] text-red-500 bg-red-50 px-1.5 py-0.5 rounded">{item.allergens}</span>}
                                    </div>
                                    {item.description && <p className="font-dm text-xs text-ink/70 mt-0.5 truncate">{item.description}</p>}
                                  </div>
                                  <div className="flex items-center justify-end gap-3 md:ml-3 flex-shrink-0 w-full md:w-auto">
                                    <button
                                      type="button"
                                      aria-pressed={item.available}
                                      aria-label={`${item.name}: ${item.available ? 'on the menu — click to hide from pickers' : 'hidden — click to put back on the menu'}`}
                                      title={item.available ? 'Shown in proposal and runsheet pickers' : 'Hidden from pickers; past events still show it'}
                                      onClick={() => toggleCatalogItemAvailable.mutate({ id: item.id, available: !item.available })}
                                      disabled={toggleCatalogItemAvailable.isPending}
                                      className={`font-bebas tracking-widest text-[11px] px-2 py-1 border transition-colors ${item.available ? 'border-forest text-forest hover:bg-emerald-50' : 'border-stone-400 text-stone-600 hover:bg-stone-100'}`}>
                                      {item.available ? 'ON MENU' : 'HIDDEN'}
                                    </button>
                                    {item.price > 0 && (
                                      <div className="text-right">
                                        <div className="font-dm text-sm font-semibold text-ink">
                                          ${unitPrice.toFixed(2)}
                                          <span className="text-xs text-ink/60 font-normal"> /{item.unit ?? (item.pricingType === 'per_person' ? 'person' : 'item')}</span>
                                        </div>
                                        {lineTotal !== null && (
                                          <div className="font-bebas text-xs tracking-widest text-forest">
                                            = ${lineTotal.toFixed(2)} {item.pricingType === 'per_person' ? `× ${guests}` : ''}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                    <button
                                      onClick={() => duplicateCatalogItem.mutate({
                                        categoryId: catalogActiveCategoryId!,
                                        name: `${item.name} (copy)`,
                                        description: item.description ?? undefined,
                                        pricingType: item.pricingType,
                                        price: item.price / 100,
                                        unit: item.unit ?? 'person',
                                        allergens: item.allergens ?? undefined,
                                      })}
                                      title="Duplicate item"
                                      className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:[@media(hover:none)]:opacity-100 text-sage hover:text-ink transition-opacity">
                                      <Copy className="w-3.5 h-3.5" /></button>
                                    <button aria-label="Edit item" onClick={() => {
                                      setEditingCatalogItemId(item.id);
                                      setCatalogItemForm({ name: item.name, description: item.description ?? '', pricingType: item.pricingType, price: item.price > 0 ? String(item.price / 100) : '', unit: item.unit ?? 'person', allergens: item.allergens ?? '' });
                                      setShowCatalogItemForm(true);
                                    }} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:[@media(hover:none)]:opacity-100 text-blue-400 hover:text-blue-600 transition-opacity">
                                      <Edit2 className="w-3.5 h-3.5" /></button>
                                    <button aria-label="Delete item" onClick={() => { if (confirm(`Delete "${item.name}"?`)) deleteCatalogItem.mutate({ id: item.id }); }}
                                      className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:[@media(hover:none)]:opacity-100 text-red-400 hover:text-red-600 transition-opacity">
                                      <Trash2 className="w-3.5 h-3.5" /></button>
                                  </div>
                                </div>
                                );
                              })}
                            </div>
                            {/* Running total */}
                            {guests > 0 && items.some((i: any) => i.price > 0) && (
                              <div className="flex items-center justify-between px-4 py-3 bg-linen/50 border-t border-gold/20">
                                <div>
                                  <span className="font-bebas tracking-widest text-xs text-ink/70">ESTIMATED TOTAL</span>
                                  <span className="font-dm text-xs text-ink/60 ml-2">({guests} guest{guests !== 1 ? 's' : ''})</span>
                                </div>
                                <span className="font-cormorant text-2xl font-semibold text-ink">${totalCost.toFixed(2)}</span>
                              </div>
                            )}
                          </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                </div>
                </div>)}

              </div>
              )}

              {settingsSubTab === "statuses" && (
              <div className="max-w-2xl mx-auto">
                <h1 className="font-cormorant text-3xl font-semibold text-ink mb-2">Enquiry Statuses</h1>
                <p className="text-sm text-gray-500 mb-6">Define the pipeline stages your enquiries move through. Rename, reorder, add or remove stages to match your workflow.</p>
                <div className="bg-white border border-gray-200 rounded-xl p-6">
                  <StatusManager
                    venueSettings={venueSettings as any}
                    onSaved={() => refetchSettings()}
                    loadFailed={venueSettingsError && !venueSettingsFetching}
                    onRetry={() => refetchSettings()}
                  />
                </div>
              </div>
              )}


              {settingsSubTab === "waitlist" && user?.role === 'admin' && <WaitlistPanel />}
              {settingsSubTab === "follow-ups" && (
                <FollowUpSettings onOpenEmailSettings={() => setSettingsSubTab("email")} onOpenVenueSettings={() => setSettingsSubTab("venue")} />
              )}

              </div>
            </div>
          )}
        </main>

        <ClashDialogHost />
        <XeroPushModal
          open={xeroInvoiceFor !== null}
          onClose={() => setXeroInvoiceFor(null)}
          booking={xeroInvoiceFor}
          initialStream={xeroInvoiceFor?.initialStream ?? (xeroInvoiceFor && !xeroInvoiceFor.depositPaid && xeroInvoiceFor.depositNzd > 0 ? "deposit" : "food")}
        />
        {invoiceLauncherOpen && (
          <InvoiceLauncher
            onClose={() => setInvoiceLauncherOpen(false)}
            onPickEvent={(t: InvoiceTarget) => openInvoiceFor(t)}
            onOneOff={() => { setInvoiceLauncherOpen(false); setShowNewInvoice(true); }}
          />
        )}
        {showNewInvoice && (
          <NewInvoiceDialog
            onClose={() => setShowNewInvoice(false)}
            onCreated={() => { utils.payments.overview.invalidate(); utils.xero.eventInvoices.invalidate(); }}
          />
        )}
      </div>

      {/* ── BOOKING SLIDE-OUT PANEL ─────────────────────────────────────── */}
      {selectedBooking && createPortal(
        <div className="fixed inset-0 z-[9999] flex">
          {/* Backdrop */}
          <div className="hidden md:flex flex-1 bg-black/40" onClick={() => setSelectedBooking(null)} aria-hidden="true" />
          {/* Drawer */}
          <div
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="event-drawer-title"
            tabIndex={-1}
            className={`w-full md:max-w-[760px] ${!selectedBooking._isLead && drawerView === 'beo' ? 'overflow-hidden' : 'overflow-y-auto'} bg-cream md:border-l border-gold/20 flex flex-col h-full shadow-2xl outline-none`}
          >
            {/* Header — sticky, so the name, the when/who summary and the close
                button stay in view however far down the panel you scroll. */}
            <div ref={drawerHeaderRef} className="sticky top-0 z-10 flex-shrink-0 bg-forest-dark px-4 md:px-5 py-4 flex items-start justify-between gap-3 shadow-sm">
              <div className="min-w-0">
                {/* text-cream/NN opacity modifiers don't compile in this theme
                    (they fall back to dark ink on navy) — use opacity-* instead. */}
                <div className="flex items-center gap-2 flex-wrap mb-0.5">
                  <span className="font-bebas tracking-widest text-xs text-cream opacity-75">
                    {selectedBooking._isLead && !['confirmed','booked','finished'].includes(selectedBooking.status) ? 'ENQUIRY' : 'BOOKING'}
                  </span>
                  {!selectedBooking._isLead && <DoubleBookedTag flaggedAt={selectedBooking.clashFlaggedAt} />}
                </div>
                <h2 id="event-drawer-title" className="font-cormorant text-cream font-semibold text-xl leading-tight">{selectedBooking.firstName} {selectedBooking.lastName}</h2>
                {(() => {
                  const bits = [
                    selectedBooking.eventDate ? new Date(selectedBooking.eventDate).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : null,
                    fmtEventTime(selectedBooking.eventDate) || null,
                    selectedBooking.guestCount ? `${selectedBooking.guestCount} guests` : null,
                    selectedBooking.eventType || null,
                  ].filter(Boolean);
                  return bits.length > 0
                    ? <p className="font-dm text-sm text-cream opacity-90 mt-1 [font-variant-numeric:tabular-nums_lining-nums]">{bits.join(' · ')}</p>
                    : null;
                })()}
              </div>
              <div className="flex-shrink-0 flex items-center gap-1.5 -mt-0.5">
                {/* Page through the enquiry list without closing the drawer —
                    same order the list shows (longest wait first, etc.). */}
                {selectedBooking._isLead && (() => {
                  const idx = enquiryOrder.indexOf(selectedBooking.id);
                  if (idx < 0 || enquiryOrder.length < 2) return null;
                  const go = (d: number) => {
                    const nextId = enquiryOrder[(idx + d + enquiryOrder.length) % enquiryOrder.length];
                    const l = (allLeads ?? []).find((x: any) => x && x.id === nextId);
                    if (l) { if (!l.readAt) markRead.mutate({ id: l.id }); openEventDrawer({ ...l, _isLead: true }); }
                  };
                  const btn = "w-7 h-7 grid place-items-center rounded-sm text-cream opacity-85 hover:opacity-100 hover:bg-forest focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold";
                  return (
                    <>
                      <button onClick={() => go(-1)} aria-label="Previous enquiry" className={btn}><ChevronUp className="w-4 h-4" /></button>
                      <button onClick={() => go(1)} aria-label="Next enquiry" className={btn}><ChevronDown className="w-4 h-4" /></button>
                      <span className="font-dm text-xs text-cream opacity-75 ml-0.5 mr-1 whitespace-nowrap [font-variant-numeric:tabular-nums]">{idx + 1} of {enquiryOrder.length}</span>
                    </>
                  );
                })()}
                <button onClick={() => setSelectedBooking(null)} aria-label="Close details"
                  className="text-cream opacity-85 hover:opacity-100 hover:bg-forest rounded-sm p-1.5 -mr-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            {!selectedBooking._isLead && drawerView === 'beo' ? (
              <>
                {!isStaff && (
                  <div className="flex-shrink-0 px-4 md:px-5 pt-3 bg-cream empty:hidden">
                    <EventNextSteps key={`ns-b${selectedBooking.id}`} bookingId={selectedBooking.id}
                      onOpenRunsheet={(bid) => { setSelectedBooking(null); setLocation(`/runsheet?bookingId=${bid}`); }}
                      onOpenSettings={() => { setSelectedBooking(null); setTab("settings"); setSettingsSubTab("email"); }}
                      onSetDeposit={openDrawerFinancials} />
                  </div>
                )}
                {/* Now Book It needs the owner (owner only; nothing while it's off). */}
                {canManageAccount && (
                  <div className="flex-shrink-0 px-4 md:px-5 pt-2 bg-cream empty:hidden">
                    <NbiEventNotice bookingId={selectedBooking.id} onOpen={() => {
                      const id = selectedBooking.id;
                      setDrawerView('details');
                      window.setTimeout(() => {
                        const el = document.getElementById(nbiPanelId(id));
                        el?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
                        el?.focus({ preventScroll: true });
                      }, 120);
                    }} />
                  </div>
                )}
                {/* Two jobs only: change it, or take the PDF. Everything else
                    (status, payments, Xero, cancel) is one tap further in. */}
                <div className="flex-shrink-0 px-4 md:px-5 py-3 flex items-center gap-2 flex-wrap border-b border-gold bg-cream">
                  <button
                    onClick={() => { const id = selectedBooking.id; setSelectedBooking(null); setLocation(`/runsheet?bookingId=${id}`); }}
                    title="Change anything on the BEO: times, food, drinks, dietaries, notes"
                    className="flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-sm bg-forest-dark text-cream hover:bg-forest transition-colors font-bebas tracking-widest text-sm">
                    <Edit2 className="w-4 h-4" /> EDIT
                  </button>
                  <button
                    onClick={() => downloadBeo(selectedBooking.id)}
                    title="Download the BEO as a PDF"
                    className="flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-sm border border-forest text-forest hover:bg-blue-50 transition-colors font-bebas tracking-widest text-sm">
                    <Download className="w-4 h-4" /> PDF
                  </button>
                  {!isStaff && (
                    <RecordPaymentButton bookingId={selectedBooking.id}
                      className="flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-sm border border-forest text-forest hover:bg-blue-50 transition-colors font-bebas tracking-widest text-sm" />
                  )}
                  {!isStaff && (
                    <button
                      onClick={() => openInvoiceFor({
                        bookingId: selectedBooking.id,
                        name: `${selectedBooking.firstName ?? ''}${selectedBooking.lastName ? ' ' + selectedBooking.lastName : ''}`.trim() || 'Event',
                        eventDate: selectedBooking.eventDate ?? null,
                        depositPaid: Boolean(selectedBooking.depositPaid),
                        depositNzd: Number(selectedBooking.depositNzd ?? 0),
                      })}
                      title="Send a deposit, food or drinks invoice to Xero as a draft"
                      className="flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-sm border border-forest text-forest hover:bg-blue-50 transition-colors font-bebas tracking-widest text-sm">
                      <DollarSign className="w-4 h-4" /> INVOICE
                    </button>
                  )}
                  <button
                    onClick={() => setDrawerView('details')}
                    className="ml-auto font-dm text-sm font-semibold text-forest underline underline-offset-4 hover:no-underline px-1 py-2">
                    Status, payments &amp; more
                  </button>
                </div>
                <div className="relative flex-1 min-h-0 bg-linen">
                  {!drawerBeoLoaded && (
                    <p className="absolute inset-0 flex items-center justify-center font-dm text-sm text-ink" role="status">Loading the BEO…</p>
                  )}
                  <iframe
                    key={`${selectedBooking.id}-${drawerBeoNonce}`}
                    title={`BEO for ${`${selectedBooking.firstName ?? ''} ${selectedBooking.lastName ?? ''}`.trim() || 'this event'}`}
                    src={beoUrl(selectedBooking.id, { format: 'html', nonce: drawerBeoNonce })}
                    onLoad={() => setDrawerBeoLoaded(true)}
                    className={`absolute inset-0 w-full h-full border-0 bg-cream transition-opacity ${drawerBeoLoaded ? 'opacity-100' : 'opacity-0'}`}
                  />
                </div>
              </>
            ) : (
            <>
            {/* Body */}
            <div className="p-4 md:p-5 space-y-3.5 flex-1">
              {/* Quick access (bookings): the three things you actually open an
                  event for — read the BEO, see the run sheet, edit it all —
                  one tap each, without going into the event first. Cancel and
                  Delete live in the "⋯" menu beside the status. */}
              {!selectedBooking._isLead && (
                <div className="flex items-stretch gap-2 flex-wrap">
                  <button
                    onClick={() => setDrawerView('beo')}
                    title="Back to the BEO"
                    className="flex-auto whitespace-nowrap flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2.5 rounded-sm bg-forest-dark text-cream hover:bg-forest transition-colors font-bebas tracking-wider sm:tracking-widest text-xs">
                    <ArrowLeft className="w-3.5 h-3.5" /> BACK TO BEO
                  </button>
                  {/* EDIT means the runsheet builder everywhere in this panel. */}
                  <button
                    onClick={() => { const id = selectedBooking.id; setSelectedBooking(null); setLocation(`/runsheet?bookingId=${id}`); }}
                    title="Change anything on the BEO: times, food, drinks, dietaries, notes"
                    className="flex-auto whitespace-nowrap flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2.5 rounded-sm border border-forest/40 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs">
                    <Edit2 className="w-3.5 h-3.5" /> EDIT
                  </button>
                  <button
                    onClick={() => { const id = selectedBooking.id; setSelectedBooking(null); setLocation(`/event/${id}`); }}
                    title="Open the event page: floor plan, checklists, documents"
                    className="flex-auto whitespace-nowrap flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2.5 rounded-sm border border-forest/40 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-wide sm:tracking-widest text-xs">
                    <ExternalLink className="hidden sm:block w-3.5 h-3.5" /> EVENT PAGE
                  </button>
                  {!isStaff && (
                    <RecordPaymentButton bookingId={selectedBooking.id}
                      className="flex-auto whitespace-nowrap flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2.5 rounded-sm border border-forest/40 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-wide sm:tracking-widest text-xs" />
                  )}
                  {!isStaff && (
                    <button
                      onClick={() => openInvoiceFor({
                        bookingId: selectedBooking.id,
                        name: `${selectedBooking.firstName ?? ''}${selectedBooking.lastName ? ' ' + selectedBooking.lastName : ''}`.trim() || 'Event',
                        eventDate: selectedBooking.eventDate ?? null,
                        depositPaid: Boolean(selectedBooking.depositPaid),
                        depositNzd: Number(selectedBooking.depositNzd ?? 0),
                      })}
                      title="Send a deposit, food or drinks invoice to Xero as a draft"
                      className="flex-auto whitespace-nowrap flex items-center justify-center gap-1.5 px-2 sm:px-3 py-2.5 rounded-sm border border-forest/40 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-wide sm:tracking-widest text-xs">
                      <DollarSign className="w-3.5 h-3.5" /> INVOICE
                    </button>
                  )}
                </div>
              )}
              {/* Status control + event type on one line. The coloured status
                  already shows as the dropdown's value, so the old standalone
                  status badge was redundant and has been removed. */}
              <div className="flex items-center gap-2">
                <label htmlFor="drawer-status" className={`${DRAWER_LABEL} flex-shrink-0`}>Status</label>
                <Select
                  value={selectedBooking.status ?? ''}
                  onValueChange={(newStatus) => {
                    const prevStatus = selectedBooking.status;
                    if (newStatus === prevStatus) return;
                    // Rule: every event must have a space selected before it
                    // can move into a live state (booked/confirmed/tentative).
                    // (An enquiry with no space is asked for one by the status
                    // change itself; a real event needs it filled in first.)
                    if (!selectedBooking._isLead && ['booked', 'confirmed', 'tentative'].includes(newStatus) && !selectedBooking.spaceName?.trim()) {
                      setDrawerAddFields(prev => new Set(prev).add('space'));
                      toast.error('Pick a space first. The Space field is now showing under Details.');
                      return;
                    }
                    if (selectedBooking._isLead) {
                      // Lead row → use leads.updateStatus (also auto-creates a booking when → booked)
                      updateStatus.mutate({ id: selectedBooking.id, status: newStatus as any });
                      setSelectedBooking((prev: any) => prev ? { ...prev, status: newStatus } : prev);
                      utils.leads.eventsByMonth.invalidate();
                    } else {
                      // Real booking row — bookings.update only accepts confirmed/tentative/cancelled/finished
                      const allowed = ['confirmed','tentative','cancelled','finished'];
                      if (!allowed.includes(newStatus)) { toast.error('Use the enquiry pipeline for that status'); return; }
                      rescheduleBooking.mutate({ id: selectedBooking.id, status: newStatus as any });
                      setSelectedBooking((prev: any) => prev ? { ...prev, status: newStatus } : prev);
                      utils.bookings.byMonth.invalidate();
                      utils.bookings.list.invalidate();
                    }
                  }}
                >
                  <SelectTrigger id="drawer-status" className="h-8 text-xs rounded-sm border-gold/30 flex-1">
                    <SelectValue placeholder="Set status" />
                  </SelectTrigger>
                  <SelectContent onCloseAutoFocus={e => { if (statusPromptOpenRef.current) e.preventDefault(); }}>
                    {selectedBooking._isLead
                      ? pipelineStages.map(s => (
                          <SelectItem key={s.key} value={s.key} className="text-xs">{s.label}</SelectItem>
                        ))
                      : (
                        <>
                          <SelectItem value="confirmed" className="text-xs">Confirmed</SelectItem>
                          <SelectItem value="tentative" className="text-xs">Tentative</SelectItem>
                          <SelectItem value="cancelled" className="text-xs">Cancelled</SelectItem>
                          <SelectItem value="finished" className="text-xs">Finished</SelectItem>
                        </>
                      )}
                  </SelectContent>
                </Select>
                {!isStaff && (
                  <Popover>
                    <PopoverTrigger asChild>
                      <button aria-label="More actions: cancel or delete" title="Cancel or delete"
                        className="h-8 w-8 flex-shrink-0 flex items-center justify-center border border-gold/30 rounded-sm text-ink/70 hover:bg-linen hover:text-ink transition-colors">
                        <MoreHorizontal className="w-4 h-4" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" sideOffset={4} aria-label="More actions: cancel or delete" className="z-[10001] w-60 bg-white border border-border shadow-lg p-1.5">
                      <button onClick={cancelSelectedEvent}
                        className="w-full flex items-start gap-2 px-2 py-2 rounded hover:bg-amber-50 text-left">
                        <Ban className="w-3.5 h-3.5 mt-0.5 text-amber-800 flex-shrink-0" />
                        <span>
                          <span className="block font-bebas tracking-widest text-xs text-amber-900">{selectedBooking._isLead ? 'CANCEL ENQUIRY' : 'CANCEL EVENT'}</span>
                          <span className="block font-dm text-[12px] text-ink/70 leading-snug">{selectedBooking._isLead ? 'Marks it Lost. Keeps the record.' : 'Frees the date. Keeps the record.'}</span>
                        </span>
                      </button>
                      <button onClick={deleteSelectedEvent}
                        className="w-full flex items-start gap-2 px-2 py-2 rounded hover:bg-red-50 text-left">
                        <Trash2 className="w-3.5 h-3.5 mt-0.5 text-red-700 flex-shrink-0" />
                        <span>
                          <span className="block font-bebas tracking-widest text-xs text-red-700">DELETE PERMANENTLY</span>
                          <span className="block font-dm text-[12px] text-ink/70 leading-snug">Removes it for good.</span>
                        </span>
                      </button>
                    </PopoverContent>
                  </Popover>
                )}
              </div>
              {/* Worth quoting? + Event facts band + Quote estimate (enquiries) —
                  a fast, honest read on fit and a rough price, from real space
                  capacity / minimum-spend and menu per-head pricing. */}
              {selectedBooking._isLead && !isStaff && (() => {
                const L = selectedBooking;
                const sp = (spaces ?? []).find((s: any) => (L.spaceId && s.id === L.spaceId) || (L.spaceName && s.name === L.spaceName)) ?? null;
                const space = sp ? {
                  name: sp.name,
                  minCapacity: sp.minCapacity,
                  maxCapacity: sp.maxCapacity,
                  minSpend: sp.minSpend != null ? Number(sp.minSpend) : null,
                  minSpendWeekend: sp.minSpendWeekend != null ? Number(sp.minSpendWeekend) : null,
                } : null;
                const day = L.eventDate ? new Date(L.eventDate).getDay() : null; // 5 Fri, 6 Sat
                const returningCount = (allLeads ?? []).filter((x: any) =>
                  x && x.email && L.email && String(x.email).toLowerCase() === String(L.email).toLowerCase() &&
                  x.id !== L.id && ["booked", "confirmed", "finished"].includes(x.status)).length;
                const packages = (menuPackages ?? []).map((p: any) => ({
                  id: p.id, name: p.name,
                  pricePerHead: p.pricePerHead != null ? Number(p.pricePerHead) : null,
                  customPriceLabel: p.customPriceLabel,
                }));
                return (
                  <EnquiryDrawerExtras
                    lead={L} space={space} spaceLabel={L.spaceName ?? null}
                    hasClash={(clashMap?.[L.id]?.length ?? 0) > 0}
                    isWeekend={day === 5 || day === 6}
                    returningCount={returningCount}
                    packages={packages}
                    taxPercent={(venueSettings as any)?.taxPercent != null ? Number((venueSettings as any).taxPercent) : null}
                  />
                );
              })()}
              {/* Notes without leaving the drawer: type, Add, and the latest
                  activity underneath. */}
              {!isStaff && (selectedBooking._isLead || selectedBooking.leadId) && (
                <QuickNote leadId={selectedBooking._isLead ? selectedBooking.id : selectedBooking.leadId} />
              )}
              {/* What to do now that it's an event. */}
              {!isStaff && ((!selectedBooking._isLead) || ["booked", "confirmed"].includes(drawerLeadServerStatus ?? "")) && (
                <EventNextSteps
                  key={selectedBooking._isLead ? `ns-l${selectedBooking.id}` : `ns-b${selectedBooking.id}`}
                  bookingId={selectedBooking._isLead ? null : selectedBooking.id}
                  leadId={selectedBooking._isLead ? selectedBooking.id : null}
                  leadStatus={selectedBooking._isLead ? drawerLeadServerStatus : selectedBooking.status}
                  onOpenRunsheet={(bid) => { setSelectedBooking(null); setLocation(`/runsheet?bookingId=${bid}`); }}
                  onOpenSettings={() => { setSelectedBooking(null); setTab("settings"); setSettingsSubTab("email"); }}
                  // Financials only renders for a booking; an enquiry's drawer
                  // keeps the old explanatory text rather than a button that goes nowhere.
                  onSetDeposit={selectedBooking._isLead ? undefined : openDrawerFinancials} />
              )}
              {/* Speed-to-lead + automatic follow-ups for this enquiry. */}
              {selectedBooking._isLead && !isStaff && (
                <LeadResponseInfo leadId={selectedBooking.id} readOnly={isTeamMember}
                  onOpenSettings={() => { setSelectedBooking(null); setTab("settings"); setSettingsSubTab("follow-ups"); }} />
              )}
              {/* Enquiry follow-up: when to chase next, plus whether the
                  enquiry is waiting on a reply (separate from the unread
                  badge) and "Mark as replied" for a reply made elsewhere. */}
              {selectedBooking._isLead && !CLOSED_FOLLOWUP_STATUSES.includes(selectedBooking.status) && !isStaff && (() => {
                // A follow-up date that has arrived (today or before): replying is that follow-up.
                const { wroteAt, awaiting, markInRow, showFollowUp } = drawerReplyState(selectedBooking);
                return (
                  <div data-followup-row className="flex items-center gap-2 flex-wrap">
                    <span className={`${DRAWER_LABEL} flex-shrink-0`}>Follow-up</span>
                    <FollowUpDateControl
                      leadId={selectedBooking.id}
                      value={selectedBooking.followUpDate}
                      onChanged={next => setSelectedBooking((prev: any) => prev && prev._isLead && prev.id === selectedBooking.id ? { ...prev, followUpDate: next } : prev)}
                    />
                    {awaiting === 'first_reply' && <NeedsReplyChip />}
                    {awaiting === 'client_wrote' && wroteAt && <ClientWroteChip at={wroteAt} name={selectedBooking.firstName} />}
                    {markInRow && (
                      <MarkReplied leadId={selectedBooking.id} firstName={selectedBooking.firstName}
                        showFollowUp={showFollowUp}
                        autoOpen={markRepliedFor === selectedBooking.id} onAutoOpened={() => setMarkRepliedFor(null)}
                        returnFocus={drawerReplyFocus}
                        onDone={res => afterReply(selectedBooking.id, res, 'Marked as replied.')} />
                    )}
                  </div>
                );
              })()}
              {/* Date hold (enquiries): hold / held-until / extend / release,
                  plus a "Date clash" warning when the date + space is taken. */}
              {selectedBooking._isLead && !isStaff && (
                <HoldPanel
                  key={selectedBooking.id}
                  lead={selectedBooking}
                  defaultHoldDays={(venueSettings as any)?.defaultHoldDays}
                  onChanged={(patch) => {
                    setSelectedBooking((prev: any) => prev && prev._isLead && prev.id === selectedBooking.id ? { ...prev, ...patch } : prev);
                    refetchLeads();
                  }}
                  onAddDate={() => {
                    // The date editor lives in DETAILS — open it there.
                    setDrawerSections(prev => ({ ...prev, details: true }));
                    setDrawerEdit({ field: "eventDate", value: "" });
                  }}
                />
              )}
              {/* Owner, returning-client / duplicate flags, client history, merge. */}
              {!isStaff && (selectedBooking._isLead || selectedBooking.leadId) && (
                <LeadClientPanel key={`${selectedBooking._isLead ? 'l' : 'b'}${selectedBooking.id}`}
                  leadId={selectedBooking._isLead ? selectedBooking.id : selectedBooking.leadId}
                  isLead={!!selectedBooking._isLead}
                  assignedTo={selectedBooking._isLead ? selectedBooking.assignedTo : null}
                  onOpenLead={openLeadById} onMerged={openLeadById}
                  onOwnerChanged={v => setSelectedBooking((prev: any) => prev ? { ...prev, assignedTo: v } : prev)} />
              )}
              {!isStaff && <LinkedTasks leadId={selectedBooking._isLead ? selectedBooking.id : selectedBooking.leadId} bookingId={selectedBooking._isLead ? null : selectedBooking.id} className="mb-4" />}
              {/* Key Details — every row is click-to-edit. Pencil reveals an
                  inline input; Save commits via bookings.update or leads.update,
                  Cancel/Esc/blur reverts.
                  Laid out two-up: as a single full-width stack every field cost
                  a whole row, so the panel needed scrolling before you reached
                  anything useful. */}
              {/* Expand/collapse every block at once. */}
              <div className="flex justify-end">
                <button onClick={() => setAllDrawerSections(!allDrawerSectionsOpen)}
                  className="font-bebas tracking-widest text-[11px] text-ink/70 hover:text-ink hover:underline underline-offset-2">
                  {allDrawerSectionsOpen ? 'COLLAPSE ALL' : 'EXPAND ALL'}
                </button>
              </div>
              <DrawerSection id="details" title="DETAILS" icon={<Calendar />}
                summary={[
                  selectedBooking.eventDate ? new Date(selectedBooking.eventDate).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' }) : 'No date yet',
                  selectedBooking.startTime ?? selectedBooking.eventTime ?? null,
                  selectedBooking.guestCount ? `${selectedBooking.guestCount} guests` : null,
                  selectedBooking.spaceName ?? null,
                ].filter(Boolean).join(' · ')}
                // An enquiry with no date shows DETAILS open, so "Add a date"
                // is in view instead of behind a collapsed section.
                open={secOpen('details') || (!selectedBooking.eventDate && !detailsClosedFor.has(selectedBooking.id))}
                onToggle={() => {
                  if (!selectedBooking.eventDate && !secOpen('details')) {
                    // Collapsing the auto-opened section: remember it for this enquiry only.
                    setDetailsClosedFor(prev => { const n = new Set(prev); n.has(selectedBooking.id) ? n.delete(selectedBooking.id) : n.add(selectedBooking.id); return n; });
                    return;
                  }
                  toggleDrawerSection('details');
                }}>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3">
                {/* DATE — always shown: it's the one detail every enquiry needs,
                    and a no-date enquiry (client said "flexible") used to hide
                    it behind a small "+ Date" link at the bottom. */}
                <div className="flex items-start gap-3">
                  <Calendar className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <div className={DRAWER_LABEL}>Date</div>
                      {drawerEdit?.field !== "eventDate" && (
                        <button onClick={() => setDrawerEdit({ field: "eventDate", value: toDrawerDateValue(selectedBooking.eventDate) })}
                          className={DRAWER_PENCIL} aria-label="Edit date">
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    {drawerEdit?.field === "eventDate" ? (() => {
                      // Date and time as two boxes. A single date-and-time box
                      // has no value until BOTH are filled, so picking just a
                      // date (an enquiry that never had one) and pressing Save
                      // saved nothing at all. The time is optional.
                      const [dPart = "", tPart = ""] = (drawerEdit.value || "").split("T");
                      const setParts = (d: string, t: string) => setDrawerEdit({ field: "eventDate", value: t ? `${d}T${t}` : d });
                      const save = () => {
                        if (!dPart) { toast.error("Pick a date first"); return; }
                        saveDrawerField("eventDate", combineLocalDateTime(dPart, tPart.slice(0, 5)) ?? dPart);
                      };
                      return (
                      <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                        <Input type="date" value={dPart} aria-label="Event date"
                          onChange={e => setParts(e.target.value, tPart.slice(0, 5))}
                          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); save(); } else if (e.key === "Escape") setDrawerEdit(null); }}
                          className="h-10 text-sm w-auto" autoFocus />
                        <Input type="time" value={tPart.slice(0, 5)} aria-label="Start time (optional)"
                          onChange={e => setParts(dPart, e.target.value)}
                          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); save(); } else if (e.key === "Escape") setDrawerEdit(null); }}
                          className="h-10 text-sm w-[124px]" />
                        <button onClick={save}
                          className="px-3 min-h-[40px] rounded-sm bg-forest text-cream text-xs font-semibold">Save</button>
                        <button onClick={() => setDrawerEdit(null)}
                          className="px-3 min-h-[40px] rounded-sm border border-ink/20 text-xs">Cancel</button>
                      </div>
                      );
                    })() : (
                      <>
                        <button type="button" tabIndex={-1}
                          onClick={() => setDrawerEdit({ field: "eventDate", value: toDrawerDateValue(selectedBooking.eventDate) })}
                          className={`${DRAWER_VALUE_BTN} font-dm text-sm text-ink`}>
                          {selectedBooking.eventDate ? new Date(selectedBooking.eventDate).toLocaleDateString("en-NZ", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : '—'}
                        </button>
                        {!selectedBooking.eventDate && (
                          <div className="flex flex-wrap items-center gap-2 mt-1">
                            {(selectedBooking as any).dateFlexible && (
                              <span className="font-bebas tracking-widest text-[11px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">DATE TBC</span>
                            )}
                            <button type="button" onClick={() => setDrawerEdit({ field: "eventDate", value: "" })}
                              className="font-dm text-xs font-semibold text-forest border border-forest/40 rounded-sm px-3 min-h-[40px] hover:bg-forest/5">
                              Add a date
                            </button>
                          </div>
                        )}
                        {/* Always-on inline START / END time editors — change saves immediately.
                            The DATE cell is half the panel wide, so two 90px time
                            inputs side by side were crushed to ~30px each (the
                            browser showed a sliver of "--:--"). Let them wrap and
                            never shrink. */}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1">
                          <div className="flex items-center gap-1.5 flex-shrink-0">
                            <span className={DRAWER_LABEL}>Start</span>
                            <Input
                              type="time"
                              aria-label="Event start time"
                              value={toTimeLocal(selectedBooking.eventDate)}
                              disabled={!selectedBooking.eventDate}
                              onChange={e => {
                                const combined = combineDateAndTime(selectedBooking.eventDate, e.target.value);
                                if (combined) saveDrawerField("eventDate", combined);
                              }}
                              className="h-7 text-xs px-2 w-[124px] flex-shrink-0"
                            />
                          </div>
                          {(selectedBooking.eventEndDate || drawerShowEnd) ? (
                          <div className="flex items-center gap-1.5 flex-shrink-0">
                            <span className={DRAWER_LABEL}>End</span>
                            <Input
                              type="time"
                              aria-label="Event end time"
                              value={toTimeLocal(selectedBooking.eventEndDate)}
                              disabled={!selectedBooking.eventDate}
                              onChange={e => {
                                if (!e.target.value) {
                                  saveDrawerField("eventEndDate", "");
                                  return;
                                }
                                const combined = combineDateAndTime(selectedBooking.eventEndDate, e.target.value, selectedBooking.eventDate);
                                if (combined) saveDrawerField("eventEndDate", combined);
                              }}
                              className="h-7 text-xs px-2 w-[124px] flex-shrink-0"
                            />
                          </div>
                          ) : selectedBooking.eventDate ? (
                            // No end time set: keep it off the panel, one tap to add.
                            <button type="button" onClick={() => setDrawerShowEnd(true)}
                              className="font-dm text-xs font-semibold text-forest underline underline-offset-2 hover:no-underline">
                              + End time
                            </button>
                          ) : null}
                        </div>
                      </>
                    )}
                  </div>
                </div>
                {/* GUESTS */}
                {(hasDrawerValue(selectedBooking.guestCount) || drawerEdit?.field === "guestCount") && (
                <div className="flex items-start gap-3">
                  <Users className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <div className={DRAWER_LABEL}>Guests</div>
                      {drawerEdit?.field !== "guestCount" && (
                        <button onClick={() => setDrawerEdit({ field: "guestCount", value: selectedBooking.guestCount?.toString() ?? "" })}
                          className={DRAWER_PENCIL} aria-label="Edit guests">
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    {drawerEdit?.field === "guestCount" ? (
                      <div className="flex items-center gap-1 mt-1">
                        <Input type="number" min="0" value={drawerEdit.value} aria-label="Guests"
                          onChange={e => setDrawerEdit({ field: "guestCount", value: e.target.value })}
                          onKeyDown={drawerEditKeys("guestCount")}
                          className="h-8 text-xs w-24" autoFocus />
                        <button onClick={() => saveDrawerField("guestCount", drawerEdit.value)}
                          className="px-2.5 py-1 rounded-sm bg-forest text-cream text-xs">Save</button>
                        <button onClick={() => setDrawerEdit(null)}
                          className="px-2.5 py-1 rounded-sm border border-ink/20 text-xs">Cancel</button>
                      </div>
                    ) : (
                      <button type="button" tabIndex={-1}
                        onClick={() => setDrawerEdit({ field: "guestCount", value: selectedBooking.guestCount?.toString() ?? "" })}
                        className={`${DRAWER_VALUE_BTN} font-dm text-sm text-ink`}>{selectedBooking.guestCount}</button>
                    )}
                  </div>
                </div>
                )}
                {/* MINIMUM SPEND — hidden when empty unless editing */}
                {(hasDrawerValue(selectedBooking.minimumSpend) || drawerEdit?.field === "minimumSpend") && (
                <div className="flex items-start gap-3">
                  <DollarSign className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <div className={DRAWER_LABEL}>Minimum spend</div>
                      {drawerEdit?.field !== "minimumSpend" && (
                        <button onClick={() => setDrawerEdit({ field: "minimumSpend", value: selectedBooking.minimumSpend != null ? String(selectedBooking.minimumSpend) : "" })}
                          className={DRAWER_PENCIL} aria-label="Edit minimum spend">
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    {drawerEdit?.field === "minimumSpend" ? (
                      <div className="flex items-center gap-1 mt-1">
                        <Input type="number" min="0" step="0.01" value={drawerEdit.value} aria-label="Minimum spend"
                          onChange={e => setDrawerEdit({ field: "minimumSpend", value: e.target.value })}
                          onKeyDown={drawerEditKeys("minimumSpend")}
                          placeholder="e.g. 2500" className="h-8 text-xs flex-1 min-w-[7rem]" autoFocus />
                        <button onClick={() => saveDrawerField("minimumSpend", drawerEdit.value)}
                          className="px-2.5 py-1 rounded-sm bg-forest text-cream text-xs">Save</button>
                        <button onClick={() => setDrawerEdit(null)}
                          className="px-2.5 py-1 rounded-sm border border-ink/20 text-xs">Cancel</button>
                      </div>
                    ) : (
                      <button type="button" tabIndex={-1}
                        onClick={() => setDrawerEdit({ field: "minimumSpend", value: selectedBooking.minimumSpend != null ? String(selectedBooking.minimumSpend) : "" })}
                        className={`${DRAWER_VALUE_BTN} font-dm text-sm text-ink`}>
                        {currency(Number(selectedBooking.minimumSpend))}
                      </button>
                    )}
                  </div>
                </div>
                )}
                {/* SPACE — shown for both leads and bookings. Leads must be
                    able to pick a space too, otherwise the "set status to
                    Tentative/Confirmed" path is blocked with no way to fix
                    it from the side drawer. leads.update accepts spaceName,
                    so saveDrawerField handles both paths automatically. */}
                {(selectedBooking.spaceName?.trim() || drawerAddFields.has('space')) && (
                <div className="flex items-start gap-3 sm:col-span-2">
                  <MapPin className={`w-4 h-4 mt-0.5 flex-shrink-0 ${!selectedBooking.spaceName?.trim() ? 'text-amber-600' : 'text-gold'}`} />
                  <div className="flex-1 min-w-0">
                    <div className={`${DRAWER_LABEL} mb-1`}>Space {!selectedBooking.spaceName?.trim() && <span className="text-amber-700">— needed before you can confirm</span>}</div>
                    {/* Always-on space picker (no click-to-edit dance) so the
                        user can never get stuck unable to set one. */}
                    {spaces && spaces.length > 0 ? (
                      <SpaceMultiSelect
                        value={selectedBooking.spaceName || ""}
                        onChange={(v) => saveDrawerField("spaceName", v)}
                        spaces={spaces}
                        invalid={!selectedBooking.spaceName?.trim()}
                      />
                    ) : (
                      selectedBooking.spaceName?.trim()
                        ? <div className="font-dm text-sm text-ink">{selectedBooking.spaceName}</div>
                        : <div className="text-xs text-ink/60 italic">No spaces yet — add one in Settings → Spaces</div>
                    )}
                  </div>
                </div>
                )}
                {/* WALKTHROUGH — requested by the client on the enquiry form;
                    staff confirm a real time once someone's on site. */}
                {selectedBooking._isLead && !isStaff && (
                  <div className="flex items-start gap-3 sm:col-span-2">
                    <Calendar className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
                    <div className="flex-1 min-w-0">
                      <WalkthroughPanel lead={selectedBooking} labelClassName={`${DRAWER_LABEL} mb-1`}
                        onChanged={patch => setSelectedBooking((prev: any) => prev && prev._isLead && prev.id === selectedBooking.id ? { ...prev, ...patch } : prev)} />
                    </div>
                  </div>
                )}
                {/* NAME — the client's first and last name. Saved on the
                    enquiry/booking, which carries it to the other and to
                    run sheets still showing the old name. */}
                <div className="flex items-start gap-3 sm:col-span-2">
                  <UserIcon className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <div className={DRAWER_LABEL}>Name</div>
                      {drawerEdit?.field !== "name" && !isStaff && (
                        <button onClick={() => setDrawerEdit({ field: "name", value: selectedBooking.firstName ?? "", last: selectedBooking.lastName ?? "" })}
                          className={DRAWER_PENCIL} aria-label="Edit name">
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    {drawerEdit?.field === "name" ? (
                      <div className="flex flex-wrap items-center gap-1 mt-1">
                        <Input value={drawerEdit.value} aria-label="First name" placeholder="First name"
                          onChange={e => setDrawerEdit({ ...drawerEdit, value: e.target.value })}
                          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); saveDrawerName(drawerEdit.value, drawerEdit.last ?? ""); } }}
                          className="h-8 text-xs flex-1 min-w-[7rem]" autoFocus />
                        <Input value={drawerEdit.last ?? ""} aria-label="Last name" placeholder="Last name"
                          onChange={e => setDrawerEdit({ ...drawerEdit, last: e.target.value })}
                          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); saveDrawerName(drawerEdit.value, drawerEdit.last ?? ""); } }}
                          className="h-8 text-xs flex-1 min-w-[7rem]" />
                        <button onClick={() => saveDrawerName(drawerEdit.value, drawerEdit.last ?? "")}
                          className="px-2.5 py-1 rounded-sm bg-forest text-cream text-xs">Save</button>
                        <button onClick={() => setDrawerEdit(null)}
                          className="px-2.5 py-1 rounded-sm border border-ink/20 text-xs">Cancel</button>
                      </div>
                    ) : isStaff ? (
                      <div className="font-dm text-sm text-ink">{`${selectedBooking.firstName ?? ""} ${selectedBooking.lastName ?? ""}`.trim() || "—"}</div>
                    ) : (
                      <button type="button" tabIndex={-1}
                        onClick={() => setDrawerEdit({ field: "name", value: selectedBooking.firstName ?? "", last: selectedBooking.lastName ?? "" })}
                        className={`${DRAWER_VALUE_BTN} font-dm text-sm text-ink`}>
                        {`${selectedBooking.firstName ?? ""} ${selectedBooking.lastName ?? ""}`.trim() || "—"}
                      </button>
                    )}
                  </div>
                </div>
                {/* EMAIL */}
                {(selectedBooking.email || drawerEdit?.field === "email") && (
                <div className="flex items-start gap-3 sm:col-span-2">
                  <Mail className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <div className={DRAWER_LABEL}>Email</div>
                      {drawerEdit?.field !== "email" && !isStaff && (
                        <button onClick={() => setDrawerEdit({ field: "email", value: selectedBooking.email ?? "" })}
                          className={DRAWER_PENCIL} aria-label="Edit email">
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    {drawerEdit?.field === "email" ? (
                      <>
                      <div className="flex items-center gap-1 mt-1">
                        <Input id="drawer-email-input" type="email" value={drawerEdit.value} aria-label="Email"
                          aria-invalid={drawerEmailError || undefined}
                          aria-describedby={drawerEmailError ? "drawer-email-error" : undefined}
                          onChange={e => { setDrawerEdit({ field: "email", value: e.target.value }); setDrawerEmailError(false); }}
                          onKeyDown={drawerEditKeys("email")}
                          className="h-8 text-xs flex-1" autoFocus />
                        <button onClick={() => saveDrawerField("email", drawerEdit.value)}
                          className="px-2.5 py-1 rounded-sm bg-forest text-cream text-xs">Save</button>
                        <button onClick={() => setDrawerEdit(null)}
                          className="px-2.5 py-1 rounded-sm border border-ink/20 text-xs">Cancel</button>
                      </div>
                      {drawerEmailError && <p id="drawer-email-error" role="alert" className="font-dm text-xs text-red-700 mt-1">{BAD_EMAIL_MSG}</p>}
                      </>
                    ) : (
                      <a href={`mailto:${selectedBooking.email}`}
                        className="block font-dm text-sm text-forest underline decoration-forest/30 underline-offset-2 hover:decoration-forest truncate">
                        {selectedBooking.email}
                      </a>
                    )}
                  </div>
                </div>
                )}
                {/* PHONE / COMPANY — on the enquiry (a booking shows and
                    edits its enquiry's). Hidden when empty unless editing. */}
                {([
                  { field: "phone" as const, label: "Phone", icon: Phone, type: "tel" },
                  { field: "company" as const, label: "Company", icon: Building2, type: "text" },
                ]).map(({ field, label, icon: Icon, type }) => {
                  const value = drawerContact(field);
                  if (value === undefined || (!value && drawerEdit?.field !== field)) return null;
                  const start = () => setDrawerEdit({ field, value: value ?? "" });
                  return (
                    <div key={field} className="flex items-start gap-3">
                      <Icon className="w-4 h-4 text-gold mt-0.5 flex-shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between">
                          <div className={DRAWER_LABEL}>{label}</div>
                          {drawerEdit?.field !== field && !isStaff && (
                            <button onClick={start} className={DRAWER_PENCIL} aria-label={`Edit ${label.toLowerCase()}`}>
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                        {drawerEdit?.field === field ? (
                          <div className="flex items-center gap-1 mt-1">
                            <Input type={type} value={drawerEdit.value} aria-label={label}
                              onChange={e => setDrawerEdit({ field, value: e.target.value })}
                              onKeyDown={drawerEditKeys(field)}
                              className="h-8 text-xs flex-1 min-w-[7rem]" autoFocus />
                            <button onClick={() => saveDrawerField(field, drawerEdit.value)}
                              className="px-2.5 py-1 rounded-sm bg-forest text-cream text-xs">Save</button>
                            <button onClick={() => setDrawerEdit(null)}
                              className="px-2.5 py-1 rounded-sm border border-ink/20 text-xs">Cancel</button>
                          </div>
                        ) : field === "phone" ? (
                          <a href={`tel:${value}`}
                            className="block font-dm text-sm text-forest underline decoration-forest/30 underline-offset-2 hover:decoration-forest truncate">
                            {value}
                          </a>
                        ) : isStaff ? (
                          <div className="font-dm text-sm text-ink truncate">{value}</div>
                        ) : (
                          <button type="button" tabIndex={-1} onClick={start}
                            className={`${DRAWER_VALUE_BTN} font-dm text-sm text-ink max-w-full truncate`}>{value}</button>
                        )}
                      </div>
                    </div>
                  );
                })}
                {/* Fields not filled in yet: one "+" each, nothing else. */}
                {(() => {
                  const missing: Array<[string, () => void]> = [];
                  if (!hasDrawerValue(selectedBooking.guestCount) && drawerEdit?.field !== "guestCount") missing.push(["Guests", () => setDrawerEdit({ field: "guestCount", value: "" })]);
                  if (!selectedBooking.spaceName?.trim() && !drawerAddFields.has('space')) missing.push(["Space", () => setDrawerAddFields(prev => new Set(prev).add('space'))]);
                  if (!hasDrawerValue(selectedBooking.minimumSpend) && drawerEdit?.field !== "minimumSpend") missing.push(["Minimum spend", () => setDrawerEdit({ field: "minimumSpend", value: "" })]);
                  if (!selectedBooking.email && drawerEdit?.field !== "email" && !isStaff) missing.push(["Email", () => setDrawerEdit({ field: "email", value: "" })]);
                  for (const [field, label] of [["phone", "Phone"], ["company", "Company"]] as const) {
                    if (!isStaff && drawerContact(field) === null && drawerEdit?.field !== field) missing.push([label, () => setDrawerEdit({ field, value: "" })]);
                  }
                  return missing.length > 0 ? (
                    <div className="sm:col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 border-t border-gold/20">
                      <span className={DRAWER_LABEL}>Add</span>
                      {missing.map(([label, onAdd]) => (
                        <button key={label} type="button" onClick={onAdd}
                          className="font-dm text-xs font-semibold text-forest underline underline-offset-2 hover:no-underline py-1">
                          + {label}
                        </button>
                      ))}
                    </div>
                  ) : null;
                })()}
              </div>
              </DrawerSection>
              {/* Enquiry source — leads only. Where the enquiry came from, plus
                  any ad-click attribution. Mirrors the old list-view panel so an
                  enquiry looks the same however you open it. */}
              {selectedBooking._isLead && !isStaff && (
                <div className="border border-gold/30 bg-white p-3">
                  <h3 id="drawer-source-heading" className="font-bebas tracking-widest text-xs text-ink/70 mb-2">ENQUIRY SOURCE</h3>
                  <Select
                    value={selectedBooking.source ?? ""}
                    onValueChange={(v) => updateLeadSource.mutate({ id: selectedBooking.id, source: v })}
                  >
                    <SelectTrigger aria-labelledby="drawer-source-heading" className="rounded-none border border-gold/30 focus:ring-0 font-dm text-sm">
                      <SelectValue placeholder="Select source…" />
                    </SelectTrigger>
                    <SelectContent>
                      {["Phone","Email","Instagram","Facebook","Google Search","Website","Word of Mouth / Referral","Walk-In","Event Directory","Previous Client","lead_form","express_book","Other"].map(s => (
                        <SelectItem key={s} value={s}>{s === "lead_form" ? "Lead Form" : s === "express_book" ? "Express Book" : s}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {(() => {
                    const attribution = adAttribution(selectedBooking);
                    if (!attribution) return null;
                    return (
                      <div className="mt-3 pt-3 border-t border-gold/20">
                        <div className="font-bebas text-[11px] tracking-widest text-ink/50 mb-1">AD CLICK ATTRIBUTION</div>
                        <div className="font-dm text-sm text-foreground">{attribution.label}</div>
                        {attribution.clickId && (
                          <div className="font-dm text-[12px] text-ink/60 mt-0.5 break-all">{attribution.clickId}</div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
              {/* Financials + billing terms — bookings only, one collapsible block. */}
              {!selectedBooking._isLead && (
              <DrawerSection id="money" title="FINANCIALS & BILLING" icon={<DollarSign />}
                summary={isStaff ? undefined : `${Number(selectedBooking.totalNzd ?? 0) > 0 ? `Total ${currency(Number(selectedBooking.totalNzd))}` : 'No total set'} · Deposit ${selectedBooking.depositRequired === false ? 'not needed' : selectedBooking.depositPaid ? 'paid' : 'pending'}`}
                open={secOpen('money')} onToggle={() => toggleDrawerSection('money')}>
              <div className="space-y-3">
              {/* Financials — bookings only. Total/Deposit are click-to-edit;
                  the deposit-paid badge toggles on click. */}
              {!selectedBooking._isLead && !isStaff && (
                <div className="bg-forest-dark/5 p-3 rounded-sm space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    {([
                      { field: 'totalNzd', label: 'Total' },
                      { field: 'depositNzd', label: 'Deposit' },
                    ] as const).map(({ field, label }) => {
                      const raw = (selectedBooking as any)[field];
                      const startEdit = () => setDrawerEdit({ field, value: raw != null ? String(raw) : "" });
                      return (
                        <div key={field}>
                          <div className="flex items-center justify-between">
                            <div className={DRAWER_LABEL}>{label}</div>
                            {drawerEdit?.field !== field && (
                              <button onClick={startEdit} className={DRAWER_PENCIL} aria-label={`Edit ${label.toLowerCase()}`}>
                                <Pencil className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                          {drawerEdit?.field === field ? (
                            <div className="flex items-center gap-1 mt-1 flex-wrap">
                              <Input type="number" min="0" step="0.01" value={drawerEdit.value} aria-label={label}
                                onChange={e => setDrawerEdit({ field, value: e.target.value })}
                                onKeyDown={drawerEditKeys(field)}
                                className="h-8 text-sm w-28" autoFocus />
                              <button onClick={() => saveDrawerField(field, drawerEdit.value)}
                                className="px-2.5 py-1 rounded-sm bg-forest text-cream text-xs">Save</button>
                              <button onClick={() => setDrawerEdit(null)}
                                className="px-2.5 py-1 rounded-sm border border-ink/20 text-xs">Cancel</button>
                            </div>
                          ) : (
                            field === 'totalNzd' && !(Number(raw ?? 0) > 0) ? (
                              <button type="button" tabIndex={-1} onClick={startEdit}
                                className={`${DRAWER_VALUE_BTN} font-dm text-sm italic text-ink/55 py-1.5`}>
                                No total set
                              </button>
                            ) : (
                            <button type="button" tabIndex={-1} onClick={startEdit}
                              className={`${DRAWER_VALUE_BTN} font-cormorant text-2xl font-semibold text-ink [font-variant-numeric:tabular-nums_lining-nums]`}>
                              {currency(Number(raw ?? 0))}
                            </button>
                            )
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {/* Deposit state as one three-way switch. "Not needed" covers
                      mates rates / internal events, so the panel stops nagging
                      about a deposit nobody was ever going to collect. */}
                  {(() => {
                    const depositState: 'none' | 'pending' | 'paid' =
                      selectedBooking.depositRequired === false ? 'none' : selectedBooking.depositPaid ? 'paid' : 'pending';
                    const setDepositState = (next: 'none' | 'pending' | 'paid') => {
                      if (next === depositState) return;
                      const patch = next === 'none'
                        ? { depositRequired: false, depositPaid: false }
                        : { depositRequired: true, depositPaid: next === 'paid' };
                      setSelectedBooking((prev: any) => prev ? { ...prev, ...patch } : prev);
                      rescheduleBooking.mutate({ id: selectedBooking.id, ...patch } as any);
                    };
                    const opts = [
                      { key: 'none', label: 'Not needed', on: 'bg-white text-ink border-ink/30' },
                      { key: 'pending', label: 'Pending', on: 'bg-amber-50 text-amber-800 border-amber-400' },
                      { key: 'paid', label: 'Paid', on: 'bg-forest text-cream border-forest' },
                    ] as const;
                    return (
                      <div>
                        <div id="drawer-deposit-state" className={`${DRAWER_LABEL} mb-1.5`}>Deposit status</div>
                        <div role="radiogroup" aria-labelledby="drawer-deposit-state" className="grid grid-cols-3 gap-1.5">
                          {opts.map(o => {
                            const on = depositState === o.key;
                            return (
                              <button key={o.key} type="button" role="radio" aria-checked={on}
                                onClick={() => setDepositState(o.key)}
                                className={`min-h-[36px] px-2 rounded-sm border font-dm text-xs font-medium transition-colors ${on ? `${o.on} shadow-sm` : 'bg-transparent text-ink/70 border-gold/30 hover:bg-white hover:text-ink'}`}>
                                {o.key === 'paid' && on ? '✓ ' : ''}{o.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
              {/* ── How this event is billed ─────────────────────────────
                  These are TERMS (how it's charged), not progress. They print
                  on the BEO for floor staff, so they're editable from the event
                  itself and not only from inside the runsheet. */}
              {/* Shown to EVERYONE including staff logins — floor staff need to
                  know whether to charge food on the night, which is the whole
                  point of the block. Staff see it read-only: their mutations are
                  refused server-side, so an editable control would just fail. */}
              {!selectedBooking._isLead && (
                <div>
                  <div className={`${DRAWER_LABEL} mb-2`}>How this event is billed</div>
                  <div className="space-y-2">
                    {([
                      { key: 'billingFood', label: 'Food', opts: FOOD_BILLING_OPTIONS, fallback: 'invoiced_prior' },
                      { key: 'billingDrinks', label: 'Drinks / bar', opts: DRINKS_BILLING_OPTIONS, fallback: 'invoiced_after' },
                      { key: 'billingDepositApplied', label: 'Deposit', opts: DEPOSIT_APPLIED_OPTIONS, fallback: 'drinks' },
                    ] as const).map(row => {
                      const current = (selectedBooking as any)[row.key] ?? row.fallback;
                      const chosen = row.opts.find(o => o.value === current) ?? row.opts[0];
                      // "Custom" prints a sentence written for this event.
                      const customKey = row.key === 'billingFood' ? 'billingFoodCustom' : row.key === 'billingDrinks' ? 'billingDrinksCustom' : null;
                      const customText: string = customKey ? ((selectedBooking as any)[customKey] ?? '') : '';
                      return (
                        <Fragment key={row.key}>
                        <div className="flex items-center gap-3">
                          <label htmlFor={isStaff ? undefined : `drawer-${row.key}`} className="font-dm text-xs text-ink/60 w-24 flex-none">{row.label}</label>
                          {isStaff ? (
                            <span className="flex-1 min-w-0 font-dm text-sm text-ink">{chosen.label}</span>
                          ) : (
                            <select
                              id={`drawer-${row.key}`}
                              value={current}
                              onChange={e => {
                                const v = e.target.value;
                                setSelectedBooking((prev: any) => prev ? { ...prev, [row.key]: v } : prev);
                                rescheduleBooking.mutate({ id: selectedBooking.id, [row.key]: v } as any);
                              }}
                              className="flex-1 min-w-0 border border-gold/25 rounded-sm px-2 min-h-[44px] text-sm font-dm bg-white focus:outline-none focus:border-forest"
                            >
                              {row.opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          )}
                        </div>
                        {customKey && current === 'custom' && (
                          isStaff ? (
                            customText.trim() ? <p className="font-dm text-sm text-ink pl-[108px]">{customText}</p> : null
                          ) : (
                            <input
                              aria-label={`How ${row.label.toLowerCase()} is billed`}
                              defaultValue={customText}
                              key={`${customKey}-${selectedBooking.id}-${customText}`}
                              maxLength={BILLING_CUSTOM_MAX}
                              onBlur={e => {
                                const v = e.target.value;
                                if (v === customText) return;
                                setSelectedBooking((prev: any) => prev ? { ...prev, [customKey]: v } : prev);
                                rescheduleBooking.mutate({ id: selectedBooking.id, [customKey]: v } as any);
                              }}
                              placeholder={row.key === 'billingFood' ? 'e.g. Food is contra; client pays for the cake only' : 'e.g. First $500 of drinks contra, then bar tab'}
                              className="w-full border border-gold/25 rounded-sm px-3 min-h-[44px] text-sm font-dm bg-white focus:outline-none focus:border-forest"
                            />
                          )
                        )}
                        </Fragment>
                      );
                    })}
                    <p className="font-dm text-[12px] text-ink/45 leading-relaxed pt-0.5">
                      {isStaff
                        ? 'This is how the event is charged — it also prints on the BEO.'
                        : 'Prints on the BEO under \u201cHow this event is billed\u201d.'}
                    </p>
                  </div>
                </div>
              )}

              </div>
              </DrawerSection>
              )}

              {/* Quick Actions — a lead's actions (open enquiry, create proposal)
                  are primary, so they always show; a booking's launchpad is
                  secondary and lives behind the "More" disclosure. */}
              <SectionOrPlain asSection={!selectedBooking._isLead} id="plan"
                heading={selectedBooking._isLead ? 'QUICK ACTIONS' : 'PLAN, DOCUMENTS & PAYMENTS'} icon={<FileText />}
                open={secOpen('plan')} onToggle={() => toggleDrawerSection('plan')}>
                <div className="grid grid-cols-2 gap-2">
                  {selectedBooking._isLead ? (
                    <>
                      {/* Staff are read-only server-side, so hide create. */}
                      {!isStaff && (
                      <button onClick={() => { setSelectedBooking(null); setLocation(`/proposals/new?leadId=${selectedBooking.id}`); }}
                        className="flex items-center gap-2 px-3 py-2 bg-forest-dark text-cream hover:bg-forest transition-colors font-bebas tracking-widest text-xs">
                        <FileText className="w-3 h-3 text-gold" /> CREATE PROPOSAL
                      </button>
                      )}
                      {drawerLeadRunsheets && drawerLeadRunsheets.length > 0 ? (
                        <button onClick={() => { setSelectedBooking(null); setLocation(`/runsheet?id=${drawerLeadRunsheets[drawerLeadRunsheets.length - 1].id}&leadId=${selectedBooking.id}`); }}
                          className="flex items-center gap-2 px-3 py-2 bg-forest-dark text-cream hover:bg-forest transition-colors font-bebas tracking-widest text-xs">
                          <Clock className="w-3 h-3 text-gold" /> {isStaff ? 'VIEW RUNSHEET' : 'EDIT RUNSHEET'}
                        </button>
                      ) : !isStaff && ['booked','confirmed'].includes(selectedBooking.status) ? (
                        <button
                          onClick={() => {
                            createRunsheet.mutate({
                              title: `${selectedBooking.firstName ?? ''}${selectedBooking.lastName ? ' ' + selectedBooking.lastName : ''}${selectedBooking.eventType ? ' — ' + selectedBooking.eventType : ''}`.trim() || 'Untitled Runsheet',
                              leadId: selectedBooking.id,
                              eventDate: selectedBooking.eventDate ?? undefined,
                              guestCount: selectedBooking.guestCount ?? undefined,
                              venueName: (venueSettings as any)?.name ?? undefined,
                            });
                          }}
                          disabled={createRunsheet.isPending}
                          className="flex items-center gap-2 px-3 py-2 border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs disabled:opacity-50">
                          <Clock className="w-3 h-3" /> {createRunsheet.isPending ? 'CREATING...' : 'GENERATE RUNSHEET'}
                        </button>
                      ) : (
                        <button onClick={() => { setSelectedBooking(null); setLocation(`/runsheet?leadId=${selectedBooking.id}`); }}
                          className="flex items-center gap-2 px-3 py-2 border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs">
                          <Clock className="w-3 h-3" /> RUNSHEET
                        </button>
                      )}
                      {selectedBooking.email && !isTeamMember && (
                        <button
                          onClick={() => {
                            // Synthesise a lead-shape so the email modal (which expects selectedLead)
                            // renders. Carry the booking id forward so the server can log this email
                            // back to the originating enquiry's activity timeline.
                            setSelectedLead({
                              id: selectedBooking._isLead ? selectedBooking.id : (selectedBooking.leadId ?? undefined),
                              _fromBookingId: selectedBooking._isLead ? undefined : selectedBooking.id,
                              firstName: selectedBooking.firstName,
                              lastName: selectedBooking.lastName,
                              email: selectedBooking.email,
                            } as any);
                            setEmailForm({ subject: `Re: Your event enquiry — ${selectedBooking.eventType || 'Event'}`, body: `Hi ${selectedBooking.firstName},\n\nThank you for your enquiry. ` });
                            // The composer opens over the drawer, so you land back on this record.
                            setShowEmailModal(true);
                          }}
                          className="flex items-center gap-2 px-3 py-2 border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs">
                          <Mail className="w-3 h-3" /> EMAIL
                        </button>
                      )}
                      {/* The "DELETE ENQUIRY" button that used to sit here was
                          removed — the DELETE button in the top action row
                          replaces it. */}
                    </>
                  ) : (
                    <>
                      {/* The old "OPEN EVENT" primary lived here, but the EDIT
                          button at the top of the drawer already opens the full
                          event page — so it was dropped to avoid two buttons for
                          one action. */}
                      {/* Plan */}
                      <div className="col-span-2 font-bebas text-[11px] tracking-widest text-ink/70 mt-1">PLAN</div>
                      <button onClick={() => { setSelectedBooking(null); setLocation(`/floor-plan?bookingId=${selectedBooking.id}`); }}
                        className="flex items-center gap-2 px-3 py-2 rounded-sm border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs">
                        <LayoutGrid className="w-3 h-3" /> FLOOR PLAN
                      </button>
                      <button onClick={() => { setSelectedBooking(null); setLocation(`/checklist?bookingId=${selectedBooking.id}`); }}
                        className="flex items-center gap-2 px-3 py-2 rounded-sm border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs">
                        <CheckCircle className="w-3 h-3" /> CHECKLIST
                      </button>

                      {/* Documents */}
                      <div className="col-span-2 font-bebas text-[11px] tracking-widest text-ink/70 mt-1">DOCUMENTS</div>
                      <button onClick={() => downloadBeo(selectedBooking.id)}
                        title="The event order for the team: no prices or signature lines"
                        className="flex items-center gap-2 px-3 py-2 rounded-sm border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs">
                        <Printer className="w-3 h-3" /> BEO PDF
                      </button>
                      <button onClick={() => downloadBeo(selectedBooking.id, { copy: 'client' })}
                        title="The event order with prices, totals and signature lines, to send to the client"
                        className="flex items-center gap-2 px-3 py-2 rounded-sm border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs">
                        <Printer className="w-3 h-3" /> CLIENT COPY
                      </button>
                      {!isStaff && (
                      <button
                        onClick={async () => {
                          try {
                            const { token } = await getBeoTokenMutation.mutateAsync({ id: selectedBooking.id });
                            const url = `${window.location.origin}/api/beo/public/${token}`;
                            await navigator.clipboard.writeText(url);
                            toast.success('Live event pack link copied to clipboard');
                          } catch (e: any) { toast.error(e.message ?? 'Failed to create link'); }
                        }}
                        className="flex items-center gap-2 px-3 py-2 rounded-sm border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs">
                        <LinkIcon className="w-3 h-3" /> PACK LINK
                      </button>
                      )}

                      {/* Money */}
                      <div className={`col-span-2 font-bebas text-[11px] tracking-widest text-ink/70 mt-1 ${isStaff ? "hidden" : ""}`}>MONEY</div>
                      <button onClick={() => { setSelectedBooking(null); setLocation(`/event/${selectedBooking.id}?tab=budget`); }}
                        className={`flex items-center gap-2 px-3 py-2 rounded-sm border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs ${isStaff ? "hidden" : ""}`}>
                        <TrendingUp className="w-3 h-3" /> SPEND
                      </button>
                      {!selectedBooking._isLead && (
                        <button onClick={() => setXeroInvoiceFor({
                            bookingId: selectedBooking.id,
                            name: `${selectedBooking.firstName ?? ''}${selectedBooking.lastName ? ' ' + selectedBooking.lastName : ''}`.trim() || 'Event',
                            eventDate: selectedBooking.eventDate ?? null,
                            depositPaid: Boolean(selectedBooking.depositPaid),
                            depositNzd: Number(selectedBooking.depositNzd ?? 0),
                          })}
                          className={`flex items-center gap-2 px-3 py-2 rounded-sm border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs ${isStaff ? "hidden" : ""}`}
                          title="Send a deposit, food or drinks invoice to Xero as a draft">
                          <DollarSign className="w-3 h-3" /> INVOICE
                        </button>
                      )}
                      <button onClick={() => setDrawerPaymentsOpen(v => !v)}
                        hidden={isStaff}
                        className={`flex items-center gap-2 px-3 py-2 rounded-sm transition-colors font-bebas tracking-widest text-xs ${drawerPaymentsOpen ? 'border border-forest text-forest bg-forest/10' : 'border border-forest/30 text-forest hover:bg-forest/10'}`}>
                        <DollarSign className="w-3 h-3" /> PAYMENTS {drawerPaymentsOpen ? '▲' : '▼'}
                      </button>

                      {/* Sync — staff are read-only server-side, so hide it. */}
                      {!isStaff && (venueSettings as any)?.nbiAccountId && (venueSettings as any)?.nbiVenueId && (
                        <>
                          <div className="col-span-2 font-bebas text-[11px] tracking-widest text-ink/70 mt-1">SYNC</div>
                          <button
                            onClick={() => pushToNbiMutation.mutate({ id: selectedBooking.id, force: !!selectedBooking.nbiBookingId })}
                            disabled={pushToNbiMutation.isPending}
                            className="col-span-2 flex items-center gap-2 px-3 py-2 rounded-sm border border-forest/30 text-forest hover:bg-forest/10 transition-colors font-bebas tracking-widest text-xs disabled:opacity-50">
                            <span className="font-bebas text-[11px] tracking-wider">NBI</span>
                            {pushToNbiMutation.isPending
                              ? 'PUSHING…'
                              : selectedBooking.nbiBookingId
                              ? `IN NOWBOOKIT (#${selectedBooking.nbiBookingId}) — RE-PUSH`
                              : 'PUSH TO NOWBOOKIT'}
                          </button>
                          {!selectedBooking.nbiBookingId ? (
                            <button
                              onClick={() => {
                                const ref = prompt(
                                  "If this booking already exists in NowBookIt, paste its NBI booking id (or leave blank to just mark it synced).\n\nThis stops VenueFlow from trying to push it again.",
                                  ""
                                );
                                if (ref === null) return;
                                markNbiSyncedMutation.mutate({ id: selectedBooking.id, nbiBookingId: ref || undefined });
                              }}
                              disabled={markNbiSyncedMutation.isPending}
                              className="col-span-2 flex items-center gap-2 px-3 py-2 rounded-sm border border-ink/20 text-ink/55 hover:bg-ink/5 transition-colors font-bebas tracking-widest text-xs disabled:opacity-50">
                              {markNbiSyncedMutation.isPending ? 'MARKING…' : 'MARK AS ALREADY SYNCED IN NBI'}
                            </button>
                          ) : (
                            <button
                              onClick={() => {
                                if (confirm("Clear the NowBookIt sync marker for this booking? You'll be able to push it again, but if NBI already has it you may get a 409 conflict.")) {
                                  clearNbiSyncMutation.mutate({ id: selectedBooking.id });
                                }
                              }}
                              disabled={clearNbiSyncMutation.isPending}
                              className="col-span-2 flex items-center gap-2 px-3 py-2 rounded-sm border border-ink/20 text-ink/55 hover:bg-ink/5 transition-colors font-bebas tracking-widest text-xs disabled:opacity-50">
                              {clearNbiSyncMutation.isPending ? 'CLEARING…' : 'CLEAR NBI SYNC'}
                            </button>
                          )}
                        </>
                      )}

                    </>
                  )}
                </div>
                {selectedBooking._isLead && !isStaff && <LeadProposals leadId={selectedBooking.id} compact onNavigate={() => setSelectedBooking(null)} />}
              </SectionOrPlain>
              {/* Now Book It (owner only; nothing while the new connection is off). */}
              {!selectedBooking._isLead && canManageAccount && (
                <div className="mt-3"><NbiEventPanel bookingId={selectedBooking.id} /></div>
              )}
              {selectedBooking._isLead && !isStaff && (
                <LeadConversation leadId={selectedBooking.id} clientFirstName={selectedBooking.firstName}
                  // Only when the follow-up row isn't already showing one (a
                  // booked enquiry whose client wrote, say): one per drawer.
                  markReplied={drawerReplyState(selectedBooking).markInRow ? undefined : (
                    <MarkReplied leadId={selectedBooking.id} firstName={selectedBooking.firstName}
                      showFollowUp={drawerReplyState(selectedBooking).showFollowUp}
                      returnFocus={drawerReplyFocus}
                      onDone={res => afterReply(selectedBooking.id, res, 'Marked as replied.')} />
                  )}
                  onReply={selectedBooking.email && !isTeamMember ? (_m, reply) => {
                    // Same hand-off as the drawer's EMAIL button: the composer works on selectedLead.
                    setSelectedLead({ id: selectedBooking.id, firstName: selectedBooking.firstName, lastName: selectedBooking.lastName, email: selectedBooking.email } as any);
                    openEmailReply(selectedBooking, reply);
                  } : undefined} />
              )}
              {/* ── Inline Payments Panel (bookings only) ─────────────────── */}
              {drawerPaymentsOpen && !selectedBooking._isLead && (
                <div className="border border-gold/30 bg-linen/30 overflow-hidden">
                  <div className="bg-forest-dark px-4 py-2.5 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <DollarSign className="w-3.5 h-3.5 text-gold" />
                      <span className="font-bebas tracking-widest text-sm text-cream">PAYMENTS</span>
                    </div>
                    <button aria-label="Close payments panel" onClick={() => setDrawerPaymentsOpen(false)} className="text-cream/50 hover:text-cream"><X className="w-4 h-4" /></button>
                  </div>
                  {drawerPaymentSummary && (() => {
                    // No total → nothing to be outstanding against; "$0.00"
                    // there read as "settled".
                    const hasTotal = Number(drawerPaymentSummary.total ?? 0) > 0;
                    const noTotal = <div className="font-dm text-xs sm:text-sm italic text-ink/55 py-1">No total set</div>;
                    return (
                    <div className="grid grid-cols-3 border-b border-gold/20 divide-x divide-gold/20">
                      <div className="px-2 py-3 sm:p-3 text-center min-w-0">
                        <div className="font-bebas tracking-widest text-[11px] text-ink/70">TOTAL VALUE</div>
                        {hasTotal
                          ? <div className="font-cormorant text-base sm:text-lg font-semibold text-ink [font-variant-numeric:tabular-nums_lining-nums] break-words">{currency(Number(drawerPaymentSummary.total))}</div>
                          : noTotal}
                      </div>
                      <div className="px-2 py-3 sm:p-3 text-center bg-green-50/60 min-w-0">
                        <div className="font-bebas tracking-widest text-[11px] text-green-700">PAID</div>
                        <div className="font-cormorant text-base sm:text-lg font-semibold text-green-700 [font-variant-numeric:tabular-nums_lining-nums] break-words">{currency(Number(drawerPaymentSummary.totalPaid))}</div>
                      </div>
                      <div className={`px-2 py-3 sm:p-3 text-center min-w-0 ${!hasTotal ? '' : drawerPaymentSummary.outstanding > 0 ? 'bg-red-50/60' : 'bg-green-50/60'}`}>
                        <div className={`font-bebas tracking-widest text-[11px] ${!hasTotal ? 'text-ink/70' : drawerPaymentSummary.outstanding > 0 ? 'text-red-600' : 'text-green-700'}`}>OUTSTANDING</div>
                        {hasTotal
                          ? <div className={`font-cormorant text-base sm:text-lg font-semibold [font-variant-numeric:tabular-nums_lining-nums] break-words ${drawerPaymentSummary.outstanding > 0 ? 'text-red-600' : 'text-green-700'}`}>{currency(Number(drawerPaymentSummary.outstanding))}</div>
                          : noTotal}
                      </div>
                    </div>
                    );
                  })()}
                  {/* Payment history */}
                  {drawerPayments && drawerPayments.length > 0 && (
                    <div className="divide-y divide-gold/10 max-h-40 overflow-y-auto">
                      {drawerPayments.map((p: any) => (
                        <div key={p.id} className="flex items-center justify-between px-4 py-2 group">
                          <div>
                            <span className="font-bebas tracking-widest text-xs text-forest capitalize">{p.type.replace(/_/g, ' ')}</span>
                            <span className="font-dm text-xs text-ink/70 ml-2">{p.method?.replace(/_/g, ' ')}</span>
                            {p.notes && <div className="font-dm text-[12px] text-ink/60">{p.notes}</div>}
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="text-right">
                              <div className="font-cormorant font-semibold text-sm text-ink">{currency(Number(p.amount))}</div>
                              <div className="font-dm text-[12px] text-ink/65">{new Date(p.paidAt).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })}</div>
                            </div>
                            <button aria-label="Remove payment" onClick={() => { if (confirm('Remove this payment?')) deleteDrawerPaymentMutation.mutate({ id: p.id }); }} className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 md:[@media(hover:none)]:opacity-100 text-red-400 hover:text-red-600 transition-opacity">
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {(!drawerPayments || drawerPayments.length === 0) && (
                    <div className="px-4 py-4 text-center font-dm text-xs text-ink/60">No payments recorded yet</div>
                  )}
                  {/* Add payment form */}
                  <div className="border-t border-gold/20 bg-white/50 p-4 space-y-2">
                    <div className="font-bebas tracking-widest text-[11px] text-ink/70 mb-2">RECORD PAYMENT</div>
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        type="number" step="0.01" min="0"
                        value={drawerNewPayment.amount}
                        onChange={e => setDrawerNewPayment(p => ({ ...p, amount: e.target.value }))}
                        placeholder="Amount (NZD)"
                        aria-label="Amount (NZD)"
                        className="text-xs rounded-sm border-gold/30 focus-visible:ring-0 focus-visible:border-forest h-8"
                      />
                      <Input
                        type="date"
                        value={drawerNewPayment.paidAt}
                        onChange={e => setDrawerNewPayment(p => ({ ...p, paidAt: e.target.value }))}
                        aria-label="Date received"
                        className="text-xs rounded-sm border-gold/30 focus-visible:ring-0 focus-visible:border-forest h-8"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <select value={drawerNewPayment.type} onChange={e => setDrawerNewPayment(p => ({ ...p, type: e.target.value }))} aria-label="Payment type"
                        className="border border-gold/30 bg-white text-xs px-2 py-1.5 h-8 focus:outline-none focus:border-forest">
                        <option value="deposit">Deposit</option>
                        <option value="partial">Partial</option>
                        <option value="final">Final</option>
                        <option value="refund">Refund</option>
                        <option value="other">Other</option>
                      </select>
                      <select value={drawerNewPayment.method} onChange={e => setDrawerNewPayment(p => ({ ...p, method: e.target.value }))} aria-label="Payment method"
                        className="border border-gold/30 bg-white text-xs px-2 py-1.5 h-8 focus:outline-none focus:border-forest">
                        <option value="bank_transfer">Bank Transfer</option>
                        <option value="eftpos">EFTPOS</option>
                        <option value="cash">Cash</option>
                        <option value="credit_card">Credit Card</option>
                        <option value="other">Other</option>
                      </select>
                    </div>
                    <Input
                      value={drawerNewPayment.notes}
                      onChange={e => setDrawerNewPayment(p => ({ ...p, notes: e.target.value }))}
                      placeholder="Notes (optional)"
                      aria-label="Payment notes"
                      className="text-xs rounded-sm border-gold/30 focus-visible:ring-0 focus-visible:border-forest h-8"
                    />
                    <button
                      disabled={!drawerNewPayment.amount || addDrawerPaymentMutation.isPending}
                      onClick={() => {
                        if (!drawerBookingId || !drawerNewPayment.amount) return;
                        addDrawerPaymentMutation.mutate({
                          bookingId: drawerBookingId,
                          amount: parseFloat(drawerNewPayment.amount),
                          type: drawerNewPayment.type as any,
                          method: drawerNewPayment.method as any,
                          paidAt: drawerNewPayment.paidAt,
                          notes: drawerNewPayment.notes || undefined,
                        });
                      }}
                      className="w-full bg-forest hover:bg-forest/90 text-cream font-bebas tracking-widest text-xs py-2 transition-colors disabled:opacity-40">
                      {addDrawerPaymentMutation.isPending ? 'SAVING...' : '+ RECORD PAYMENT'}
                    </button>
                  </div>
                </div>
              )}

              {/* ── Runsheet F&B summary (lead drawer) ────────────────────── */}
              {/* Event overview — a quick read of what the event actually IS
                  (menu, run of day, dietaries, set-up) pulled from the linked
                  runsheet, so you don't have to open the full runsheet. Shows
                  for both confirmed bookings and enquiries. */}
              {drawerRunsheetId && (() => {
                const fnb = (drawerFnbItems as any[]) ?? [];
                const foodItems = fnb.filter(i => i.course !== 'Drinks' && i.dishName?.trim());
                const drinkItems = fnb.filter(i => i.course === 'Drinks' && i.dishName?.trim());
                const courses = [...new Set(foodItems.map((i: any) => i.course).filter(Boolean))];
                const timeline = (((drawerRunsheetFull as any)?.items) ?? []).filter((t: any) => (t.title ?? '').toString().trim());
                const dietaries = (((drawerRunsheetFull as any)?.dietaries) ?? []).filter((d: any) => (d?.name ?? '').toString().trim());
                const setupText = String((drawerRunsheetFull as any)?.venueSetup ?? '')
                  .replace(/<[^>]+>/g, ' ')
                  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
                  .replace(/\s+/g, ' ').trim();
                const isSevere = (n: string) => /anaphyla|allerg|severe|coeliac|celiac/i.test(String(n || ''));
                const hasAny = foodItems.length || drinkItems.length || timeline.length || dietaries.length || setupText;
                if (!hasAny) return null;
                const editHref = selectedBooking._isLead
                  ? `/runsheet?id=${drawerRunsheetId}&leadId=${selectedBooking.id}`
                  : `/runsheet?id=${drawerRunsheetId}&bookingId=${selectedBooking.id}`;
                return (
                  <DrawerSection id="overview" title="EVENT OVERVIEW" icon={<UtensilsCrossed />}
                    summary={[
                      timeline.length ? `${timeline.length} run of day` : null,
                      foodItems.length ? `${foodItems.length} dishes` : null,
                      dietaries.length ? `${dietaries.length} dietary` : null,
                      setupText ? 'set-up' : null,
                    ].filter(Boolean).join(' · ')}
                    open={secOpen('overview')} onToggle={() => toggleDrawerSection('overview')}
                    action={<button onClick={() => setLocation(editHref)} className="font-bebas tracking-widest text-[11px] text-forest hover:underline">EDIT →</button>}>
                    <div className="divide-y divide-gold/10 -mx-3 -mt-2">
                      {/* Run of day */}
                      {timeline.length > 0 && (
                        <div className="px-4 py-2">
                          <div className="font-bebas tracking-widest text-[11px] text-forest mb-1 flex items-center gap-1"><Clock className="w-3 h-3" /> RUN OF DAY</div>
                          <div className="space-y-0.5">
                            {timeline.map((t: any, idx: number) => (
                              <div key={idx} className="flex items-baseline gap-2">
                                {/* Same clock as the BEO and the rest of the app ("5:30 pm"), not raw 24h. */}
                                {t.time && <span className="font-dm text-xs text-ink/70 tabular-nums flex-shrink-0 w-16">{fmtTime(t.time) || t.time}</span>}
                                <span className="font-dm text-xs text-ink">{t.title}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {/* Food by course */}
                      {courses.map(course => {
                        const items = foodItems.filter((i: any) => i.course === course);
                        return (
                          <div key={course} className="px-4 py-2">
                            <div className="font-bebas tracking-widest text-[11px] text-forest mb-1">{course}</div>
                            <div className="space-y-0.5">
                              {items.map((item: any, idx: number) => (
                                <div key={idx} className="flex items-center justify-between">
                                  <span className="font-dm text-xs text-ink">{item.dishName}{item.dietary ? <span className="text-ink/60 ml-1">({item.dietary})</span> : null}</span>
                                  {item.qty > 1 && <span className="font-dm text-[12px] text-ink/60">×{item.qty}</span>}
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                      {/* Drinks */}
                      {drinkItems.length > 0 && (
                        <div className="px-4 py-2">
                          <div className="font-bebas tracking-widest text-[11px] text-forest mb-1">DRINKS</div>
                          <div className="flex flex-wrap gap-1">
                            {drinkItems.map((item: any, idx: number) => (
                              <span key={idx} className="bg-cream border border-gold/30 font-dm text-[12px] px-2 py-0.5 text-ink/70">{item.dishName}</span>
                            ))}
                          </div>
                        </div>
                      )}
                      {/* Dietaries & allergies */}
                      {dietaries.length > 0 && (
                        <div className="px-4 py-2">
                          <div className="font-bebas tracking-widest text-[11px] text-red-600 mb-1 flex items-center gap-1"><AlertCircle className="w-3 h-3" /> DIETARY & ALLERGIES</div>
                          <div className="space-y-1">
                            {dietaries.map((d: any, idx: number) => (
                              <div key={idx} className="flex items-start gap-2">
                                <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 mt-1.5 ${isSevere(d.name) ? 'bg-red-500' : 'bg-amber-500'}`} />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    {d.count > 1 && <span className="font-dm text-[12px] text-ink/70 tabular-nums">×{d.count}</span>}
                                    <span className="font-dm text-xs text-ink font-medium">{d.name}</span>
                                    {isSevere(d.name) && <span className="font-bebas tracking-widest text-[11px] text-red-600">SEVERE</span>}
                                  </div>
                                  {d.notes && <div className="font-dm text-[12px] text-ink/70 leading-snug">{d.notes}</div>}
                                  {Array.isArray(d.names) && d.names.length > 0 && (
                                    <div className="font-dm text-[12px] text-ink/60 leading-snug">{d.names.join(' · ')}</div>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {/* Set-up */}
                      {setupText && (
                        <div className="px-4 py-2">
                          <div className="font-bebas tracking-widest text-[11px] text-forest mb-1">SET-UP</div>
                          <div className="font-dm text-xs text-ink/70 leading-relaxed">{setupText}</div>
                        </div>
                      )}
                    </div>
                  </DrawerSection>
                );
              })()}

              {selectedBooking.notes && (
                <DrawerSection id="notes" title="NOTES" icon={<FileText />}
                  summary={String(selectedBooking.notes).replace(/\s+/g, ' ').trim().slice(0, 80)}
                  open={secOpen('notes')} onToggle={() => toggleDrawerSection('notes')}>
                  <div className="font-dm text-sm text-ink/80 whitespace-pre-wrap">{selectedBooking.notes}</div>
                </DrawerSection>
              )}
              {/* Event Spend — bookings only */}
              {!selectedBooking._isLead && (
                <DrawerSection id="spend" title="EVENT SPEND" icon={<TrendingUp />}
                  open={secOpen('spend')} onToggle={() => toggleDrawerSection('spend')}>
                  <EventSpendSection bookingId={selectedBooking.id} hideHeading />
                </DrawerSection>
              )}
            </div>
            </>
            )}
          </div>
        </div>
      , document.body)}

      {/* BEO preview — layered over the side panel (z above it). */}
      {beoPreview && createPortal(
        <BeoPreviewOverlay bookingId={beoPreview.id} name={beoPreview.name} onClose={() => setBeoPreview(null)} />,
        document.body)}

      {/* Add Task Rule Modal */}
      <Dialog open={showAddTaskRule} onOpenChange={setShowAddTaskRule}>
        <DialogContent className="max-w-md rounded-none border border-gold/30">
          <DialogHeader>
            <div className="bg-forest-dark -mx-6 -mt-6 p-5 mb-4">
              <DialogTitle className="font-cormorant text-xl text-cream font-semibold">{editingTaskRule ? 'Edit Task Rule' : 'Add Task Rule'}</DialogTitle>
            </div>
          </DialogHeader>
          <form onSubmit={e => {
            e.preventDefault();
            if (!taskRuleForm.name.trim()) return;
            if (taskRuleForm.trigger === 'on_status_change' && !taskRuleForm.status) { toast.error('Pick which status starts this rule.'); return; }
            const existing: any[] = (() => { try { const v = JSON.parse((venueSettings as any)?.automatedTaskRules || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })();
            const days = Math.min(365, Math.max(0, parseInt(taskRuleForm.daysOffset || '0', 10) || 0));
            const rule = {
              name: taskRuleForm.name.trim(),
              trigger: taskRuleForm.trigger,
              daysOffset: String(days),
              priority: taskRuleForm.priority,
              ...(taskRuleForm.trigger === 'on_status_change' ? { status: taskRuleForm.status } : {}),
              // Only new-enquiry rules offer it; the rest stay off (parseTaskRules).
              ...(taskRuleForm.trigger === 'on_enquiry_received' ? { doneWhenReplied: taskRuleForm.doneWhenReplied } : {}),
            };
            // Editing keeps the rule's id, so it doesn't make a second task for an
            // enquiry or booking it already made one for.
            const next = editingTaskRule ? replaceTaskRule(existing, editingTaskRule, rule) : [...existing, { id: newTaskRuleId(), ...rule }];
            if (!next) { toast.error('That rule was changed or deleted meanwhile. Close this and try again.'); return; }
            const edited = !!editingTaskRule;
            updateSettings.mutate({ automatedTaskRules: JSON.stringify(next) }, { onSuccess: () => { refetchSettings(); utils.tasks.invalidate(); setShowAddTaskRule(false); setEditingTaskRule(null); toast.success(edited ? 'Task rule saved.' : 'Task rule added.'); } });
          }} className="space-y-3">
            <div>
              <label htmlFor="task-rule-name" className="font-bebas text-xs tracking-widest text-sage block mb-1">TASK NAME *</label>
              <Input id="task-rule-name" required value={taskRuleForm.name} onChange={e => setTaskRuleForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Confirm final guest numbers" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
            </div>
            <div>
              <label htmlFor="task-rule-trigger" className="font-bebas text-xs tracking-widest text-sage block mb-1">WHEN</label>
              <select id="task-rule-trigger" value={taskRuleForm.trigger} onChange={e => setTaskRuleForm(f => ({ ...f, trigger: e.target.value, daysOffset: e.target.value === 'days_before_event' ? '3' : '0', doneWhenReplied: defaultDoneWhenReplied(e.target.value) }))} className="w-full border border-gold/30 bg-white text-sm px-3 py-2 focus:outline-none focus:border-gold">
                {TASK_RULE_TRIGGERS.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </div>
            {taskRuleForm.trigger === 'on_status_change' && (
              <div>
                <label htmlFor="task-rule-status" className="font-bebas text-xs tracking-widest text-sage block mb-1">STATUS</label>
                <select id="task-rule-status" value={taskRuleForm.status} onChange={e => setTaskRuleForm(f => ({ ...f, status: e.target.value }))} className="w-full border border-gold/30 bg-white text-sm px-3 py-2 focus:outline-none focus:border-gold">
                  <option value="">Pick a status…</option>
                  {/* New is covered by "new enquiry"; confirmed statuses by "booking is confirmed". */}
                  {pipelineStages.filter(s => s.key !== 'new' && !BOOKED_STATUSES.includes(s.key)).map(s => (
                    <option key={s.key} value={s.key}>{s.label}</option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label htmlFor="task-rule-days" className="font-bebas text-xs tracking-widest text-sage block mb-1">
                {taskRuleForm.trigger === 'days_before_event' ? 'DAYS BEFORE THE EVENT' : 'DUE (DAYS LATER)'}
              </label>
              <Input id="task-rule-days" type="number" min="0" max="365" value={taskRuleForm.daysOffset} onChange={e => setTaskRuleForm(f => ({ ...f, daysOffset: e.target.value }))} aria-describedby="task-rule-days-hint" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
              <p id="task-rule-days-hint" className="font-dm text-xs text-stone-600 mt-1">
                {taskRuleForm.trigger === 'days_before_event'
                  ? 'For confirmed bookings. The task appears in your list a week before it’s due.'
                  : '0 means due the same day.'}
              </p>
            </div>
            {taskRuleForm.trigger === 'on_enquiry_received' && (
              <label className="flex items-start gap-2 min-h-[32px] pointer-coarse:min-h-[44px] font-dm text-sm text-ink cursor-pointer">
                <input id="task-rule-done-when-replied" type="checkbox" checked={taskRuleForm.doneWhenReplied}
                  onChange={e => setTaskRuleForm(f => ({ ...f, doneWhenReplied: e.target.checked }))}
                  aria-describedby="task-rule-done-when-replied-hint" className="accent-forest w-4 h-4 mt-0.5 flex-shrink-0" />
                <span>
                  Tick this off by itself once you've replied
                  <span id="task-rule-done-when-replied-hint" className="block font-dm text-xs text-stone-600 mt-0.5">
                    An email from VenueFlow, Mark as replied, or moving the enquiry off New.
                  </span>
                </span>
              </label>
            )}
            <div>
              <label htmlFor="task-rule-priority" className="font-bebas text-xs tracking-widest text-sage block mb-1">PRIORITY</label>
              <select id="task-rule-priority" value={taskRuleForm.priority} onChange={e => setTaskRuleForm(f => ({ ...f, priority: e.target.value }))} className="w-full border border-gold/30 bg-white text-sm px-3 py-2 focus:outline-none focus:border-gold">
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </div>
            <button type="submit" disabled={updateSettings.isPending} className="btn-forest w-full font-bebas tracking-widest text-sm py-3 text-cream disabled:opacity-50">
              {updateSettings.isPending ? 'SAVING...' : editingTaskRule ? 'SAVE RULE' : 'ADD RULE'}
            </button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add Space Modal */}
      <Dialog open={showAddSpace} onOpenChange={setShowAddSpace}>
        <DialogContent className="max-w-md rounded-none border border-gold/30">
          <DialogHeader>
            <div className="bg-forest-dark -mx-6 -mt-6 p-5 mb-4">
              <DialogTitle className="font-cormorant text-xl text-cream font-semibold">Add Event Space</DialogTitle>
            </div>
          </DialogHeader>
          <form onSubmit={e => { e.preventDefault(); createSpace.mutate({ name: spaceForm.name, description: spaceForm.description || undefined, minCapacity: spaceForm.minCapacity ? parseInt(spaceForm.minCapacity) : undefined, maxCapacity: spaceForm.maxCapacity ? parseInt(spaceForm.maxCapacity) : undefined, minSpend: spaceForm.minSpend ? parseFloat(spaceForm.minSpend) : undefined, minSpendWeekend: spaceForm.minSpendWeekend ? parseFloat(spaceForm.minSpendWeekend) : undefined, packagesFromPp: spaceForm.packagesFromPp ? parseFloat(spaceForm.packagesFromPp) : undefined, showPricingOnForm: spaceForm.showPricingOnForm, color: spaceForm.color || undefined }); }} className="space-y-3">
            <div>
              <label htmlFor="space-name" className="font-bebas text-xs tracking-widest text-sage block mb-1">SPACE NAME *</label>
              <Input id="space-name" required value={spaceForm.name} onChange={e => setSpaceForm(f => ({ ...f, name: e.target.value }))}
                placeholder="e.g. The Main Dining Room" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="space-min-capacity" className="font-bebas text-xs tracking-widest text-sage block mb-1">MIN CAPACITY</label>
                <Input id="space-min-capacity" type="number" value={spaceForm.minCapacity} onChange={e => setSpaceForm(f => ({ ...f, minCapacity: e.target.value }))}
                  placeholder="e.g. 20" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
              </div>
              <div>
                <label htmlFor="space-max-capacity" className="font-bebas text-xs tracking-widest text-sage block mb-1">MAX CAPACITY</label>
                <Input id="space-max-capacity" type="number" value={spaceForm.maxCapacity} onChange={e => setSpaceForm(f => ({ ...f, maxCapacity: e.target.value }))}
                  placeholder="e.g. 120" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
              </div>
            </div>
            <div>
              <label htmlFor="space-min-spend" className="font-bebas text-xs tracking-widest text-sage block mb-1">MIN SPEND (NZD)</label>
              <Input id="space-min-spend" type="number" value={spaceForm.minSpend} onChange={e => setSpaceForm(f => ({ ...f, minSpend: e.target.value }))}
                placeholder="e.g. 2000" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
            </div>
            <SpacePricingFields form={spaceForm} setForm={setSpaceForm} />
            <div>
              <label htmlFor="space-colour" className="font-bebas text-xs tracking-widest text-sage block mb-1">CALENDAR COLOUR</label>
              <div className="flex items-center gap-2.5">
                <input id="space-colour" type="color" aria-label="Calendar colour for this space"
                  value={spaceForm.color || autoSpaceColor(spaceForm.name) || '#2f5488'}
                  onChange={e => setSpaceForm(f => ({ ...f, color: e.target.value }))}
                  className="w-10 h-9 p-0.5 border border-gold/30 rounded cursor-pointer bg-white" />
                <span className="font-dm text-xs text-ink/70">{spaceForm.color || "Automatic (from the name)"}</span>
                {spaceForm.color && (
                  <button type="button" onClick={() => setSpaceForm(f => ({ ...f, color: "" }))}
                    className="font-dm text-xs text-forest underline underline-offset-2 ml-auto">Reset to automatic</button>
                )}
              </div>
              <p className="font-dm text-xs text-sage/60 mt-1">Colour-codes this space's events on the calendar.</p>
            </div>
            <div>
              <label htmlFor="space-description" className="font-bebas text-xs tracking-widest text-sage block mb-1">DESCRIPTION</label>
              <Textarea id="space-description" value={spaceForm.description} onChange={e => setSpaceForm(f => ({ ...f, description: e.target.value }))}
                rows={2} className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold resize-none text-sm" />
            </div>
            <button type="submit" disabled={createSpace.isPending}
              className="btn-forest w-full font-bebas tracking-widest text-sm py-3 text-cream disabled:opacity-50">
              {createSpace.isPending ? "ADDING..." : "ADD SPACE"}
            </button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Space Modal */}
      <Dialog open={showEditSpace} onOpenChange={setShowEditSpace}>
        <DialogContent className="max-w-md rounded-none border border-gold/30">
          <DialogHeader>
            <div className="bg-forest-dark -mx-6 -mt-6 p-5 mb-4">
              <DialogTitle className="font-cormorant text-xl text-cream font-semibold">Edit Event Space</DialogTitle>
            </div>
          </DialogHeader>
          <form onSubmit={e => { e.preventDefault(); if (!editingSpace) return; updateSpace.mutate({ id: editingSpace.id, name: editSpaceForm.name, description: editSpaceForm.description || null, minCapacity: editSpaceForm.minCapacity ? parseInt(editSpaceForm.minCapacity) : null, maxCapacity: editSpaceForm.maxCapacity ? parseInt(editSpaceForm.maxCapacity) : null, minSpend: editSpaceForm.minSpend ? parseFloat(editSpaceForm.minSpend) : null, minSpendWeekend: editSpaceForm.minSpendWeekend ? parseFloat(editSpaceForm.minSpendWeekend) : null, packagesFromPp: editSpaceForm.packagesFromPp ? parseFloat(editSpaceForm.packagesFromPp) : null, showPricingOnForm: editSpaceForm.showPricingOnForm, color: editSpaceForm.color || null }); }} className="space-y-3">
            <div>
              <label htmlFor="edit-space-name" className="font-bebas text-xs tracking-widest text-sage block mb-1">SPACE NAME *</label>
              <Input id="edit-space-name" required value={editSpaceForm.name} onChange={e => setEditSpaceForm(f => ({ ...f, name: e.target.value }))}
                placeholder="The Main Dining Room" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="edit-space-min-capacity" className="font-bebas text-xs tracking-widest text-sage block mb-1">MIN CAPACITY</label>
                <Input id="edit-space-min-capacity" type="number" value={editSpaceForm.minCapacity} onChange={e => setEditSpaceForm(f => ({ ...f, minCapacity: e.target.value }))}
                  placeholder="20" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
              </div>
              <div>
                <label htmlFor="edit-space-max-capacity" className="font-bebas text-xs tracking-widest text-sage block mb-1">MAX CAPACITY</label>
                <Input id="edit-space-max-capacity" type="number" value={editSpaceForm.maxCapacity} onChange={e => setEditSpaceForm(f => ({ ...f, maxCapacity: e.target.value }))}
                  placeholder="120" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
              </div>
            </div>
            <div>
              <label htmlFor="edit-space-min-spend" className="font-bebas text-xs tracking-widest text-sage block mb-1">MIN SPEND (NZD)</label>
              <Input id="edit-space-min-spend" type="number" value={editSpaceForm.minSpend} onChange={e => setEditSpaceForm(f => ({ ...f, minSpend: e.target.value }))}
                placeholder="2000" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
            </div>
            <SpacePricingFields form={editSpaceForm} setForm={setEditSpaceForm} />
            <div>
              <label htmlFor="edit-space-colour" className="font-bebas text-xs tracking-widest text-sage block mb-1">CALENDAR COLOUR</label>
              <div className="flex items-center gap-2.5">
                <input id="edit-space-colour" type="color" aria-label="Calendar colour for this space"
                  value={editSpaceForm.color || autoSpaceColor(editSpaceForm.name) || '#2f5488'}
                  onChange={e => setEditSpaceForm(f => ({ ...f, color: e.target.value }))}
                  className="w-10 h-9 p-0.5 border border-gold/30 rounded cursor-pointer bg-white" />
                <span className="font-dm text-xs text-ink/70">{editSpaceForm.color || "Automatic (from the name)"}</span>
                {editSpaceForm.color && (
                  <button type="button" onClick={() => setEditSpaceForm(f => ({ ...f, color: "" }))}
                    className="font-dm text-xs text-forest underline underline-offset-2 ml-auto">Reset to automatic</button>
                )}
              </div>
              <p className="font-dm text-xs text-sage/60 mt-1">Colour-codes this space's events on the calendar.</p>
            </div>
            <div>
              <label htmlFor="edit-space-description" className="font-bebas text-xs tracking-widest text-sage block mb-1">DESCRIPTION</label>
              <Textarea id="edit-space-description" value={editSpaceForm.description} onChange={e => setEditSpaceForm(f => ({ ...f, description: e.target.value }))}
                rows={2} className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold resize-none text-sm" />
            </div>
            <button type="submit" disabled={updateSpace.isPending}
              className="btn-forest w-full font-bebas tracking-widest text-sm py-3 text-cream disabled:opacity-50">
              {updateSpace.isPending ? "SAVING..." : "SAVE CHANGES"}
            </button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Quick Create Event from Mini Calendar */}
      <Dialog open={!!quickCreateDate} onOpenChange={(open) => { if (!open) { setQuickCreateDate(null); setQuickCreateSpaceError(false); } }}>
        <DialogContent className="max-w-md rounded-2xl border border-gray-200 shadow-xl">
          <DialogHeader>
            <div className="bg-sage-green -mx-6 -mt-6 px-6 py-4 mb-4 rounded-t-2xl">
              <DialogTitle className="font-inter text-lg text-white font-semibold">
                Add enquiry
              </DialogTitle>
              {quickCreateDate && (
                <p className="font-inter text-sm text-white/80 mt-0.5">
                  {new Date(quickCreateDate + 'T12:00:00').toLocaleDateString('en-NZ', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                </p>
              )}
            </div>
          </DialogHeader>
          <form onSubmit={e => {
            e.preventDefault();
            if (!quickCreateDate) return;
            if (!quickCreateForm.spaceName.trim()) { setQuickCreateSpaceError(true); toast.error('Please pick an event space.'); return; }
            setQuickCreateSpaceError(false);
            createEnquiryFromCalendar.mutate({
              firstName: quickCreateForm.firstName,
              lastName: quickCreateForm.lastName || undefined,
              eventType: quickCreateForm.eventType || undefined,
              eventDate: combineLocalDateTime(quickCreateDate, quickCreateForm.eventTime),
              guestCount: quickCreateForm.guestCount ? parseInt(quickCreateForm.guestCount) : undefined,
              message: quickCreateForm.notes || undefined,
              status: quickCreateForm.status,
              source: 'manual',
              spaceName: quickCreateForm.spaceName,
            });
          }} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${quickCreateFormId}-firstName`} className="font-inter text-xs font-medium text-gray-500 block mb-1">First Name *</label>
                <Input id={`${quickCreateFormId}-firstName`} required value={quickCreateForm.firstName}
                  onChange={e => setQuickCreateForm(f => ({ ...f, firstName: e.target.value }))}
                  placeholder="First name" className="rounded-xl border-[#6a7282] text-sm" />
              </div>
              <div>
                <label htmlFor={`${quickCreateFormId}-lastName`} className="font-inter text-xs font-medium text-gray-500 block mb-1">Last Name</label>
                <Input id={`${quickCreateFormId}-lastName`} value={quickCreateForm.lastName}
                  onChange={e => setQuickCreateForm(f => ({ ...f, lastName: e.target.value }))}
                  placeholder="Last name" className="rounded-xl border-[#6a7282] text-sm" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${quickCreateFormId}-eventType`} className="font-inter text-xs font-medium text-gray-500 block mb-1">Event Type</label>
                <Input id={`${quickCreateFormId}-eventType`} value={quickCreateForm.eventType}
                  onChange={e => setQuickCreateForm(f => ({ ...f, eventType: e.target.value }))}
                  placeholder="e.g. Wedding" className="rounded-xl border-[#6a7282] text-sm" />
              </div>
              <div>
                <label htmlFor={`${quickCreateFormId}-eventTime`} className="font-inter text-xs font-medium text-gray-500 block mb-1">Event Time</label>
                <Input id={`${quickCreateFormId}-eventTime`} type="time" value={quickCreateForm.eventTime}
                  onChange={e => setQuickCreateForm(f => ({ ...f, eventTime: e.target.value }))}
                  className="rounded-xl border-[#6a7282] text-sm" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${quickCreateFormId}-guestCount`} className="font-inter text-xs font-medium text-gray-500 block mb-1">Guest Count</label>
                <Input id={`${quickCreateFormId}-guestCount`} type="number" value={quickCreateForm.guestCount}
                  onChange={e => setQuickCreateForm(f => ({ ...f, guestCount: e.target.value }))}
                  placeholder="e.g. 80" className="rounded-xl border-[#6a7282] text-sm" />
              </div>
              <div>
                <label htmlFor={`${quickCreateFormId}-status`} className="font-inter text-xs font-medium text-gray-500 block mb-1">Status</label>
                <Select value={quickCreateForm.status} onValueChange={v => setQuickCreateForm(f => ({ ...f, status: v as any }))}>
                  <SelectTrigger id={`${quickCreateFormId}-status`} className="rounded-xl border-[#6a7282] text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="new">New Enquiry</SelectItem>
                    <SelectItem value="contacted">Contacted</SelectItem>
                    <SelectItem value="booked">Confirmed</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <fieldset>
              <legend className="font-inter text-xs font-medium text-gray-500 block mb-1">Space <span className="text-red-700">*</span></legend>
              {spaces && spaces.length > 0 ? (
                <SpaceMultiSelect value={quickCreateForm.spaceName}
                  onChange={v => { setQuickCreateForm(f => ({ ...f, spaceName: v })); if (v.trim()) setQuickCreateSpaceError(false); }}
                  spaces={spaces} invalid={quickCreateSpaceError} />
              ) : (
                <Input value={quickCreateForm.spaceName} aria-label="Space"
                  onChange={e => { setQuickCreateForm(f => ({ ...f, spaceName: e.target.value })); if (e.target.value.trim()) setQuickCreateSpaceError(false); }}
                  placeholder="e.g. Main Room — add spaces in Settings → Venue → Spaces"
                  aria-invalid={quickCreateSpaceError}
                  className="rounded-xl border-[#6a7282] text-sm" />
              )}
              {quickCreateSpaceError && (
                <p role="alert" className="font-inter text-xs text-red-600 mt-1">Please pick an event space.</p>
              )}
            </fieldset>
            <div>
              <label htmlFor={`${quickCreateFormId}-notes`} className="font-inter text-xs font-medium text-gray-500 block mb-1">Notes</label>
              <textarea id={`${quickCreateFormId}-notes`} value={quickCreateForm.notes}
                onChange={e => setQuickCreateForm(f => ({ ...f, notes: e.target.value }))}
                rows={2} placeholder="Any additional details..."
                className="w-full rounded-xl border border-[#6a7282] px-3 py-2 text-sm font-inter focus:outline-none focus:ring-1 focus:ring-sage-green/40 resize-none" />
            </div>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={() => setQuickCreateDate(null)}
                className="flex-1 py-2.5 rounded-xl border border-gray-200 font-inter text-sm text-gray-600 hover:bg-gray-50 transition-colors">
                Cancel
              </button>
              <button type="submit" disabled={createEnquiryFromCalendar.isPending}
                className="flex-1 py-2.5 rounded-xl bg-sage-green text-white font-inter text-sm font-medium hover:bg-sage-dark transition-colors disabled:opacity-50">
                {createEnquiryFromCalendar.isPending ? 'Adding...' : 'Add enquiry'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Bulk Delete Confirmation */}
      {lostPrompt && (
        <LostReasonDialog count={lostPrompt.bulkIds?.length} name={lostPrompt.name} onConfirm={confirmLost} onCancel={cancelLost}
          returnFocus={() => document.getElementById(lostPrompt.bulkIds ? 'leads-more-actions' : 'drawer-status')} />
      )}
      {spacePrompt && (
        <ConfirmSpaceDialog name={spacePrompt.name} spaces={spaces as any}
          statusLabel={pipelineStages.find(s => s.key === spacePrompt.vars.status)?.label ?? spacePrompt.vars.status}
          onConfirm={confirmSpace} onCancel={cancelSpace} returnFocus={() => document.getElementById('drawer-status')} />
      )}

      {/* Opens on Cancel, the safe choice. After the delete, the toolbar that
          opened it has gone: focus goes to More actions, where it started. */}
      {showBulkDeleteConfirm && (
        <DialogShell onClose={() => setShowBulkDeleteConfirm(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <DialogShellContent closeOnOutsideClick={false} aria-labelledby="bulk-delete-title" initialFocus={bulkDeleteCancelRef}
            returnFocus={() => document.getElementById('leads-more-actions')} className="bg-white rounded-xl shadow-2xl w-full max-w-sm p-6">
            <h3 id="bulk-delete-title" className="text-lg font-semibold text-gray-900 mb-2">Delete {selectedLeadIds.size} record{selectedLeadIds.size === 1 ? '' : 's'}?</h3>
            <p className="text-sm text-gray-500 mb-6">This will permanently remove the selected records and all their activity history. This cannot be undone.</p>
            <div className="flex gap-3 justify-end">
              <button
                ref={bulkDeleteCancelRef}
                onClick={() => setShowBulkDeleteConfirm(false)}
                className="px-4 py-2 text-sm text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                onClick={() => { if (!bulkDelete.isPending) bulkDelete.mutate({ ids: Array.from(selectedLeadIds) }); }}
                aria-disabled={bulkDelete.isPending || undefined}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg aria-disabled:opacity-50 aria-disabled:pointer-events-none transition-colors"
              >
                {bulkDelete.isPending ? 'Deleting…' : `Delete ${selectedLeadIds.size}`}
              </button>
            </div>
          </DialogShellContent>
        </DialogShell>
      )}

      {/* CSV Import Modal */}
      {showCsvImport && (
        <CsvImportModal
          onClose={() => setShowCsvImport(false)}
          onImported={() => { refetchLeads(); utils.bookings.invalidate(); utils.dashboard.invalidate(); utils.leads.invalidate(); }}
        />
      )}

      {/* ── Weekly Staff Runsheets Modal ───────────────────────────────────── */}
      <PrintWeekModal open={showPrintWeek} onClose={() => setShowPrintWeek(false)} initialDate={calDate} />
      <DayTitleModal date={editingDayTitle} current={editingDayTitle ? dayTitles.get(editingDayTitle) : undefined} onClose={() => setEditingDayTitle(null)} />
      {showWeeklyModal && (
        <DialogShell onClose={closeWeeklyModal} className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 backdrop-blur-sm p-4">
          <DialogShellContent closeOnOutsideClick={false} aria-label="Email staff briefing, weekly" className="bg-white w-full max-w-lg shadow-2xl flex flex-col" style={{ maxHeight: '92vh' }}>
            {/* Header */}
            <div className="bg-forest px-5 py-4 flex items-center justify-between flex-shrink-0">
              <div>
                <div className="font-bebas tracking-widest text-cream text-base">EMAIL STAFF BRIEFING — WEEKLY</div>
                <p className="font-dm text-cream/80 text-xs mt-0.5">Sends live runsheet links + BEO PDFs for the whole week</p>
              </div>
              <button aria-label="Close" onClick={() => { setShowWeeklyModal(false); setWeeklyEventsData(null); setWeeklySubject(''); setWeeklyBody(''); setWeeklyExtraEmails(''); }}
                className="text-cream/60 hover:text-cream transition-colors ml-4 flex-shrink-0">
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="overflow-y-auto flex-1 p-5 space-y-5">

              {/* Week picker + load button */}
              <div>
                <label htmlFor="weekly-week-start" className="font-bebas tracking-widest text-[11px] text-ink/70 block mb-1">WEEK STARTING (MONDAY)</label>
                <div className="flex gap-2">
                  <input id="weekly-week-start" type="date" value={weeklyWeekStart}
                    onChange={e => { setWeeklyWeekStart(e.target.value); setWeeklyEventsData(null); setWeeklySubject(''); setWeeklyBody(''); }}
                    className="flex-1 border border-gold/30 px-3 py-2 font-dm text-sm focus:outline-none focus:border-forest" />
                  <button
                    onClick={loadWeeklyEvents}
                    disabled={getWeekEventsMutation.isPending}
                    className="font-bebas tracking-widest text-xs px-4 py-2 bg-forest text-cream hover:bg-forest/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex-shrink-0"
                  >
                    {getWeekEventsMutation.isPending ? 'LOADING…' : weeklyEventsData ? '↻ RELOAD' : 'LOAD EVENTS'}
                  </button>
                </div>
              </div>

              {/* Events summary */}
              {weeklyEventsData && (
                <div>
                  <div className="font-bebas tracking-widest text-[11px] text-ink/70 mb-1.5">
                    EVENTS THIS WEEK ({(weeklyEventsData.events as any[]).length})
                  </div>
                  {(weeklyEventsData.events as any[]).length === 0 ? (
                    <p className="font-dm text-xs text-red-500 py-2">No events found for this week</p>
                  ) : (
                    <div className="space-y-1.5">
                      {(weeklyEventsData.events as any[]).map((ev: any, evIdx: number) => (
                        <div key={ev.bookingId ?? ev.staffPortalToken ?? `${ev.name ?? 'event'}-${evIdx}`} className="flex items-start gap-2 px-3 py-2 bg-linen/50 border border-gold/20 rounded-sm">
                          <div className="flex-1 min-w-0">
                            <div className="font-cormorant font-semibold text-sm text-ink">{ev.name}</div>
                            <div className="font-dm text-xs text-ink/70">{ev.dateLabel} · {ev.timeLabel}{ev.guestCount ? ` · ${ev.guestCount} pax` : ''}{ev.spaceName ? ` · ${ev.spaceName}` : ''}</div>
                          </div>
                          <div className="flex gap-1 flex-shrink-0">
                            {ev.staffPortalToken && <span className="font-bebas text-[11px] tracking-widest px-1.5 py-0.5 bg-forest/10 text-forest border border-forest/20">LIVE LINK ✓</span>}
                            {ev.bookingId != null && <span className="font-bebas text-[11px] tracking-widest px-1.5 py-0.5 bg-gold/10 text-amber-700 border border-gold/30">BEO ✓</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Subject */}
              <div>
                <label htmlFor="weekly-subject" className="font-bebas tracking-widest text-[11px] text-ink/70 block mb-1">SUBJECT</label>
                <input id="weekly-subject" type="text" value={weeklySubject} onChange={e => setWeeklySubject(e.target.value)}
                  placeholder="Staff Briefing — Weekly Runsheets"
                  className="w-full border border-gold/30 px-3 py-2 font-dm text-sm focus:outline-none focus:border-forest" />
              </div>

              {/* Body */}
              <div>
                <label htmlFor="weekly-body" className="font-bebas tracking-widest text-[11px] text-ink/70 block mb-1">EMAIL BODY</label>
                <textarea id="weekly-body" rows={12} value={weeklyBody} onChange={e => setWeeklyBody(e.target.value)}
                  className="w-full border border-gold/30 px-3 py-2 font-dm text-sm focus:outline-none focus:border-forest resize-y"
                  placeholder="Email body will auto-fill once events are loaded…" />
              </div>

              {/* Signature */}
              {(() => {
                const sigs: any[] = Array.isArray((venueSettings as any)?.emailSignatures) ? (venueSettings as any).emailSignatures : [];
                if (sigs.length === 0) return null;
                return (
                  <div>
                    <label htmlFor="weekly-signature" className="font-bebas tracking-widest text-[11px] text-ink/70 block mb-1">SIGNATURE (SENDER &amp; SIGN-OFF)</label>
                    <select
                      id="weekly-signature"
                      value={weeklySigId}
                      onChange={e => setWeeklySigId(e.target.value)}
                      className="w-full border border-gold/30 px-3 py-2 font-dm text-sm focus:outline-none focus:border-forest bg-white"
                    >
                      <option value="">No signature</option>
                      {sigs.map((s: any) => (
                        <option key={s.id} value={s.id}>{s.label || s.fromName || 'Untitled signature'}</option>
                      ))}
                    </select>
                  </div>
                );
              })()}

              {/* Attach BEOs */}
              <div>
                <label className="font-bebas tracking-widest text-[11px] text-ink/70 block mb-1.5">ATTACHMENTS</label>
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input type="checkbox" checked={weeklyAttachBeos} onChange={e => setWeeklyAttachBeos(e.target.checked)} className="accent-forest w-4 h-4 mt-0.5 flex-shrink-0" />
                  <div>
                    <span className="font-dm text-sm text-ink">Attach BEO PDF for each event</span>
                    {weeklyEventsData && (weeklyEventsData.events as any[]).length > 0 && (
                      <div className="font-dm text-xs text-ink/60 mt-0.5">
                        {(weeklyEventsData.events as any[]).map((ev: any) => ev.name).join(', ')} — BEO.pdf
                      </div>
                    )}
                  </div>
                </label>
              </div>

              {/* Recipients — saved staff */}
              <div className="border border-gold/20">
                <div className="flex items-center justify-between px-3 py-2 border-b border-gold/20 bg-linen/30">
                  <span className="font-bebas tracking-widest text-[11px] text-ink/70">SAVED STAFF ({(staffEmailsForWeekly.data as any[] ?? []).length})</span>
                  <div className="flex items-center gap-2 text-[12px] font-dm">
                    <button onClick={() => setWeeklySelectedStaff(new Set((staffEmailsForWeekly.data as any[] ?? []).map((s: any) => s.email)))}
                      className="text-forest hover:underline">Select all</button>
                    <span className="text-ink/20">|</span>
                    <button onClick={() => setWeeklySelectedStaff(new Set())}
                      className="text-ink/70 hover:underline">None</button>
                  </div>
                </div>
                {staffEmailsForWeekly.isLoading ? (
                  <p className="font-dm text-xs text-ink/60 px-3 py-2">Loading…</p>
                ) : (staffEmailsForWeekly.data as any[] ?? []).length === 0 ? (
                  <p className="font-dm text-xs text-ink/60 italic px-3 py-2">No staff saved yet — add one below.</p>
                ) : (
                  <div className="space-y-0.5 max-h-36 overflow-y-auto p-2">
                    {(staffEmailsForWeekly.data as any[] ?? []).map((s: any) => (
                      <label key={s.id} className="flex items-center gap-2 px-1 py-1 hover:bg-linen/60 cursor-pointer">
                        <input type="checkbox" checked={weeklySelectedStaff.has(s.email)}
                          onChange={e => { const next = new Set(weeklySelectedStaff); e.target.checked ? next.add(s.email) : next.delete(s.email); setWeeklySelectedStaff(next); }}
                          className="accent-forest" />
                        <span className="font-dm text-sm text-ink">{s.name}</span>
                        <span className="font-dm text-xs text-ink/60">{s.email}</span>
                      </label>
                    ))}
                  </div>
                )}
                {/* Add to saved list */}
                <div className="border-t border-gold/20 px-3 py-2.5 space-y-2">
                  <label htmlFor="weekly-new-staff-name" className="block font-bebas tracking-widest text-[11px] text-ink/65">ADD TO LIST</label>
                  <div className="flex gap-1.5">
                    <input id="weekly-new-staff-name" aria-label="Add to list: name" value={weeklyNewStaffName} onChange={e => setWeeklyNewStaffName(e.target.value)}
                      placeholder="Name" className="flex-1 border border-gold/30 px-2 py-1.5 text-xs font-dm focus:outline-none focus:border-forest" />
                    <input aria-label="Add to list: email" value={weeklyNewStaffEmail} onChange={e => setWeeklyNewStaffEmail(e.target.value)}
                      placeholder="email@venue.co.nz" type="email"
                      className="flex-1 border border-gold/30 px-2 py-1.5 text-xs font-dm focus:outline-none focus:border-forest" />
                    <button
                      onClick={() => {
                        if (!weeklyNewStaffName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(weeklyNewStaffEmail.trim())) return;
                        addStaffForWeeklyMutation.mutate({ name: weeklyNewStaffName.trim(), email: weeklyNewStaffEmail.trim() });
                      }}
                      disabled={!weeklyNewStaffName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(weeklyNewStaffEmail.trim())}
                      className="bg-forest text-cream font-bebas tracking-widest text-[11px] px-3 disabled:opacity-40"
                    >ADD</button>
                  </div>
                </div>
              </div>

              {/* Extra ad-hoc emails */}
              <div>
                <label htmlFor="weekly-extra-emails" className="font-bebas tracking-widest text-[11px] text-ink/70 block mb-1">EXTRA EMAILS <span className="normal-case font-dm text-ink/65">(this send only)</span></label>
                <textarea id="weekly-extra-emails" value={weeklyExtraEmails} onChange={e => setWeeklyExtraEmails(e.target.value)}
                  placeholder="extra1@example.com, extra2@example.com"
                  rows={2}
                  className="w-full border border-gold/30 px-3 py-2 font-dm text-sm focus:outline-none focus:border-forest resize-none" />
                {weeklyExtraEmails.split(/[,;\n]/).map(s => s.trim()).filter(Boolean).filter(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).length > 0 && (
                  <p className="font-dm text-[12px] text-red-600 mt-1">
                    Invalid: {weeklyExtraEmails.split(/[,;\n]/).map(s => s.trim()).filter(Boolean).filter(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).join(', ')}
                  </p>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="px-5 py-3 flex items-center justify-between gap-3 border-t border-gold/20 flex-shrink-0">
              {(() => {
                const adHoc = weeklyExtraEmails.split(/[,;\n]/).map((s: string) => s.trim()).filter(Boolean);
                const totalR = weeklySelectedStaff.size + adHoc.length;
                return (
                  <div className="font-dm text-xs text-ink/60">
                    {totalR === 0
                      ? <span className="text-ink/65">Pick at least one recipient</span>
                      : <span><b>{totalR}</b> recipient{totalR !== 1 ? 's' : ''}{weeklyEventsData ? `, ${(weeklyEventsData.events as any[]).length} event${(weeklyEventsData.events as any[]).length !== 1 ? 's' : ''}` : ''}</span>}
                  </div>
                );
              })()}
              <div className="flex gap-2">
                <button onClick={() => { setShowWeeklyModal(false); setWeeklyEventsData(null); setWeeklySubject(''); setWeeklyBody(''); setWeeklyExtraEmails(''); }}
                  disabled={weeklySending}
                  className="font-bebas tracking-widest text-xs px-4 py-2 border border-ink/20 text-ink/70 hover:text-ink hover:bg-ink/5 transition-colors disabled:opacity-40">CANCEL</button>
                <button
                  disabled={weeklySelectedStaff.size === 0 || weeklySending || !weeklyEventsData || (weeklyEventsData.events as any[]).length === 0}
                  onClick={doSendWeeklyBriefing}
                  className="font-bebas tracking-widest text-xs px-5 py-2 bg-forest text-cream hover:bg-forest/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-1.5"
                >
                  <Mail className="w-3.5 h-3.5" />
                  {weeklySending ? 'SENDING…' : 'SEND BRIEFING'}
                </button>
              </div>
            </div>
          </DialogShellContent>
        </DialogShell>
      )}

      {/* Add Enquiry Modal */}
      <Dialog open={showAddLead} onOpenChange={open => { setShowAddLead(open); if (!open) { setEnquiryPasteText(''); setAddEnquirySpaceError(false); } }}>
        <DialogContent className="max-w-lg rounded-none border border-gold/30 max-h-[92vh] overflow-y-auto">
          <DialogHeader>
            <div className="bg-forest-dark -mx-6 -mt-6 p-5 mb-4">
              <DialogTitle className="font-cormorant text-xl text-cream font-semibold">Add enquiry</DialogTitle>
              <p className="font-dm text-white/75 text-xs mt-1">Paste an email or brief to auto-fill, or enter details manually.</p>
            </div>
          </DialogHeader>

          {/* Mode switch — makes the two ways to add explicit, instead of
              hiding "manual" behind a button inside the paste panel. */}
          <div role="tablist" aria-label="How to add this enquiry" onKeyDown={onArrowChoose} className="flex bg-muted rounded-lg p-0.5 gap-0.5 mb-3">
            <button type="button" role="tab" aria-selected={enquiryPasteMode} onClick={() => chooseEnquiryMode(true)}
              id={`${addEnquiryFormId}-tab-paste`} aria-controls={enquiryPasteMode ? `${addEnquiryFormId}-panel-paste` : undefined} tabIndex={enquiryPasteMode ? 0 : -1}
              className={`flex-1 font-bebas tracking-widest text-xs py-2 rounded-md transition-colors ${enquiryPasteMode ? "bg-white text-ink shadow-sm" : "text-ink/60 hover:text-ink"}`}>
              SMART PASTE
            </button>
            <button type="button" role="tab" aria-selected={!enquiryPasteMode} onClick={() => chooseEnquiryMode(false)}
              id={`${addEnquiryFormId}-tab-manual`} aria-controls={!enquiryPasteMode ? `${addEnquiryFormId}-panel-manual` : undefined} tabIndex={!enquiryPasteMode ? 0 : -1}
              className={`flex-1 font-bebas tracking-widest text-xs py-2 rounded-md transition-colors ${!enquiryPasteMode ? "bg-white text-ink shadow-sm" : "text-ink/60 hover:text-ink"}`}>
              ENTER MANUALLY
            </button>
          </div>

          {/* ── Smart Paste panel ── */}
          {enquiryPasteMode ? (
            <div className="space-y-3" role="tabpanel" id={`${addEnquiryFormId}-panel-paste`} aria-labelledby={`${addEnquiryFormId}-tab-paste`}>
              <div className="bg-forest/5 border border-forest/20 p-3 sm:p-4">
                {/* The tab above and the dialog subtitle already say this on a
                    phone, so the in-panel title only shows from sm up; it stays
                    in the DOM as the textarea's accessible name. */}
                <div className="hidden sm:flex items-center gap-2 mb-2">
                  <span id={`${addEnquiryFormId}-smart-paste`} className="font-bebas tracking-widest text-xs text-forest">SMART PASTE</span>
                  <span className="font-dm text-xs text-ink/60 ml-1">— paste a client email, booking request, or any text</span>
                </div>
                <span id={`${addEnquiryFormId}-smart-paste-sm`} className="sr-only sm:hidden">Smart paste: paste a client email, booking request, or any text</span>
                <textarea
                  autoFocus
                  rows={5}
                  aria-labelledby={`${addEnquiryFormId}-smart-paste ${addEnquiryFormId}-smart-paste-sm`}
                  value={enquiryPasteText}
                  onPaste={e => {
                    const text = e.clipboardData.getData('text');
                    e.preventDefault();
                    setEnquiryPasteText(text);
                  }}
                  onChange={e => setEnquiryPasteText(e.target.value)}
                  placeholder={"Paste a client email, message or booking request here...\n\nExamples:\n• \"Hi, I'm looking to book a wedding for 80 guests on 14 September...\"\n• A forwarded email from a client\n• A booking brief or inquiry form response"}
                  className="w-full font-dm text-sm text-ink bg-white border border-gold/30 focus:outline-none focus:border-forest resize-none p-3 placeholder:text-ink/65"
                  style={{ minHeight: 140 }}
                />
                <div className="mt-3">
                  <button
                    type="button"
                    disabled={!enquiryPasteText.trim() || enquiryParsing}
                    onClick={() => {
                      setEnquiryParsing(true);
                      parseEnquiryMutation.mutate({ text: enquiryPasteText });
                    }}
                    className="w-full bg-forest hover:bg-forest/90 text-white font-bebas tracking-widest text-sm py-2.5 disabled:opacity-40 transition-colors flex items-center justify-center gap-2"
                  >
                    {enquiryParsing ? (
                      <><span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full" /> EXTRACTING...</>
                    ) : (
                      'EXTRACT DETAILS WITH AI'
                    )}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <form role="tabpanel" id={`${addEnquiryFormId}-panel-manual`} aria-labelledby={`${addEnquiryFormId}-tab-manual`} onSubmit={e => {
              e.preventDefault();
              if (createEnquiry.isPending) return;
              // A space is only needed once it's a live event (the server
              // enforces the same rule); an enquiry can be logged without one.
              if (addEnquiryNeedsSpace && !addEnquiryForm.spaceName.trim()) { setAddEnquirySpaceError(true); toast.error('Pick an event space — confirmed events need one.'); return; }
              setAddEnquirySpaceError(false);
              createEnquiry.mutate({
                firstName: addEnquiryForm.firstName,
                lastName: addEnquiryForm.lastName || undefined,
                email: addEnquiryForm.email || undefined,
                phone: addEnquiryForm.phone || undefined,
                company: addEnquiryForm.company || undefined,
                eventType: addEnquiryForm.eventType || undefined,
                eventDate: combineLocalDateTime(addEnquiryForm.eventDate, addEnquiryForm.eventTime),
                guestCount: addEnquiryForm.guestCount ? parseInt(addEnquiryForm.guestCount) : undefined,
                budget: addEnquiryForm.budget ? parseFloat(addEnquiryForm.budget) : undefined,
                message: addEnquiryForm.message || undefined,
                status: addEnquiryForm.status,
                source: addEnquiryForm.source || 'manual',
                spaceName: addEnquiryForm.spaceName.trim() || undefined,
              });
            }} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${addEnquiryFormId}-firstName`} className="font-bebas text-xs tracking-widest text-sage block mb-1">FIRST NAME *</label>
                  <Input id={`${addEnquiryFormId}-firstName`} required value={addEnquiryForm.firstName} onChange={e => setAddEnquiryForm(f => ({ ...f, firstName: e.target.value }))}
                    placeholder="Jane" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
                <div>
                  <label htmlFor={`${addEnquiryFormId}-lastName`} className="font-bebas text-xs tracking-widest text-sage block mb-1">LAST NAME</label>
                  <Input id={`${addEnquiryFormId}-lastName`} value={addEnquiryForm.lastName} onChange={e => setAddEnquiryForm(f => ({ ...f, lastName: e.target.value }))}
                    placeholder="Smith" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${addEnquiryFormId}-email`} className="font-bebas text-xs tracking-widest text-sage block mb-1">EMAIL</label>
                  <Input id={`${addEnquiryFormId}-email`} type="email" value={addEnquiryForm.email} onChange={e => setAddEnquiryForm(f => ({ ...f, email: e.target.value }))}
                    placeholder="jane@example.com" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
                <div>
                  <label htmlFor={`${addEnquiryFormId}-phone`} className="font-bebas text-xs tracking-widest text-sage block mb-1">PHONE</label>
                  <Input id={`${addEnquiryFormId}-phone`} type="tel" value={addEnquiryForm.phone} onChange={e => setAddEnquiryForm(f => ({ ...f, phone: e.target.value }))}
                    placeholder="021 000 0000" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${addEnquiryFormId}-company`} className="font-bebas text-xs tracking-widest text-sage block mb-1">COMPANY</label>
                  <Input id={`${addEnquiryFormId}-company`} value={addEnquiryForm.company} onChange={e => setAddEnquiryForm(f => ({ ...f, company: e.target.value }))}
                    placeholder="Acme Ltd" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
                <div>
                  <label htmlFor={`${addEnquiryFormId}-eventType`} className="font-bebas text-xs tracking-widest text-sage block mb-1">EVENT TYPE</label>
                  <Input id={`${addEnquiryFormId}-eventType`} value={addEnquiryForm.eventType} onChange={e => setAddEnquiryForm(f => ({ ...f, eventType: e.target.value }))}
                    placeholder="Wedding, Birthday, Corporate..." className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${addEnquiryFormId}-eventDate`} className="font-bebas text-xs tracking-widest text-sage block mb-1">EVENT DATE</label>
                  <Input id={`${addEnquiryFormId}-eventDate`} type="date" value={addEnquiryForm.eventDate} onChange={e => setAddEnquiryForm(f => ({ ...f, eventDate: e.target.value }))}
                    className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
                <div>
                  <label htmlFor={`${addEnquiryFormId}-eventTime`} className="font-bebas text-xs tracking-widest text-sage block mb-1">EVENT TIME</label>
                  <Input id={`${addEnquiryFormId}-eventTime`} type="time" value={addEnquiryForm.eventTime} onChange={e => setAddEnquiryForm(f => ({ ...f, eventTime: e.target.value }))}
                    className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
                <div>
                  <label htmlFor={`${addEnquiryFormId}-guestCount`} className="font-bebas text-xs tracking-widest text-sage block mb-1">GUEST COUNT</label>
                  <Input id={`${addEnquiryFormId}-guestCount`} type="number" value={addEnquiryForm.guestCount} onChange={e => setAddEnquiryForm(f => ({ ...f, guestCount: e.target.value }))}
                    placeholder="50" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${addEnquiryFormId}-budget`} className="font-bebas text-xs tracking-widest text-sage block mb-1">BUDGET (NZD)</label>
                  <Input id={`${addEnquiryFormId}-budget`} type="number" value={addEnquiryForm.budget} onChange={e => setAddEnquiryForm(f => ({ ...f, budget: e.target.value }))}
                    placeholder="5000" className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                </div>
                <div>
                  <label htmlFor={`${addEnquiryFormId}-status`} className="font-bebas text-xs tracking-widest text-sage block mb-1">STATUS</label>
                  <Select value={addEnquiryForm.status} onValueChange={v => setAddEnquiryForm(f => ({ ...f, status: v as any }))}>
                    <SelectTrigger id={`${addEnquiryFormId}-status`} className="rounded-none border border-gold/30 text-xs font-bebas tracking-widest focus:ring-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {pipelineStages.map(s => (
                        <SelectItem key={s.key} value={s.key} className="font-bebas text-xs tracking-widest">{s.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <label htmlFor={`${addEnquiryFormId}-source`} className="font-bebas text-xs tracking-widest text-sage block mb-1">HOW DID THEY FIND YOU?</label>
                <select id={`${addEnquiryFormId}-source`} value={addEnquiryForm.source}
                  onChange={e => setAddEnquiryForm(f => ({ ...f, source: e.target.value }))}
                  className="w-full h-9 rounded-none border border-gold/30 bg-white px-3 font-dm text-sm text-ink focus:outline-none focus:border-gold">
                  <option value="">Not sure / skip</option>
                  {MANUAL_ENQUIRY_SOURCES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <fieldset>
                <legend className="font-bebas text-xs tracking-widest text-sage block mb-1">
                  SPACE {addEnquiryNeedsSpace
                    ? <span className="text-red-700">*</span>
                    : <span className="font-dm normal-case tracking-normal text-xs text-stone-600">(optional — you can pick one later)</span>}
                </legend>
                {spaces && spaces.length > 0 ? (
                  <SpaceMultiSelect value={addEnquiryForm.spaceName}
                    onChange={v => { setAddEnquiryForm(f => ({ ...f, spaceName: v })); if (v.trim()) setAddEnquirySpaceError(false); }}
                    spaces={spaces} invalid={addEnquirySpaceError} />
                ) : (
                  <Input value={addEnquiryForm.spaceName} aria-label="Space"
                    onChange={e => { setAddEnquiryForm(f => ({ ...f, spaceName: e.target.value })); if (e.target.value.trim()) setAddEnquirySpaceError(false); }}
                    placeholder="e.g. Main Room — add spaces in Settings → Venue → Spaces"
                    aria-invalid={addEnquirySpaceError}
                    className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold" />
                )}
                {addEnquirySpaceError && addEnquiryNeedsSpace && (
                  <p role="alert" className="font-dm text-xs text-red-600 mt-1">Confirmed events need a space — pick one, or save it as an enquiry for now.</p>
                )}
              </fieldset>
              <div>
                <label htmlFor={`${addEnquiryFormId}-message`} className="font-bebas text-xs tracking-widest text-sage block mb-1">NOTES</label>
                <Textarea id={`${addEnquiryFormId}-message`} value={addEnquiryForm.message} onChange={e => setAddEnquiryForm(f => ({ ...f, message: e.target.value }))}
                  rows={2} placeholder="Any additional details..." className="rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold resize-none text-sm" />
              </div>
              {/* aria-disabled, not disabled: focus stays here while it saves, so
                  the new enquiry's panel gives it back to ADD ENQUIRY on close. */}
              <button type="submit" aria-disabled={createEnquiry.isPending || undefined}
                className="btn-forest w-full font-bebas tracking-widest text-sm py-3 text-cream aria-disabled:opacity-50 aria-disabled:pointer-events-none">
                {createEnquiry.isPending ? 'ADDING...' : 'ADD ENQUIRY'}
              </button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
