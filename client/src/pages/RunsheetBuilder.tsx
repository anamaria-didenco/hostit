import React, { useState, useEffect, useRef, useCallback } from "react";
import { safeHtml, textToHtml } from "@/lib/safeHtml";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { SpacesMultiSelect } from "@/components/SpacesMultiSelect";
import { invalidateMoney } from "@/lib/invalidateMoney";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { RichTextarea } from "@/components/ui/RichTextarea";
import { beoUrl, downloadBeo } from "@/lib/beoUrl";
import { DRINK_GROUPS, DRINK_GROUP_LABEL, drinkGroupOf, groupDrinks } from "@shared/drinkGroups";
import { eventBalance, isFoodBeverageCost } from "@shared/eventBilling";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  Plus, Trash2, ArrowLeft, Printer, Clock, ChevronDown, ChevronUp, ChevronRight,
  GripVertical, Save, FileText, Leaf, Building2, Link as LinkIcon,
  UtensilsCrossed, ChefHat, User, Phone, Mail, CheckSquare, Square,
  MoveUp, MoveDown, Copy, AlertCircle, Settings2, X,
  Sparkles, LayoutGrid, Users, Share2, ExternalLink, Key, Clipboard, RefreshCw, Wine, Package,
  Eye, EyeOff, DollarSign, Download, ClipboardList, Calendar, Pencil, Camera, Heart,
  Loader2, Check, AlertTriangle, Info,
} from "lucide-react";
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors,
} from "@dnd-kit/core";
import type { DragEndEvent } from "@dnd-kit/core";
import {
  SortableContext, verticalListSortingStrategy, useSortable, arrayMove, sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { getLoginUrl } from "@/const";
import EventSpendSection from "@/components/EventSpendSection";
import { SectionHead } from "@/components/ui/section-head";
import { StatusBadge } from "@/components/ui/badge";
import { currency } from "@/lib/money";
import { groupDietaries, looksSwapped, unswap } from "@shared/dietaries";
import { catalogueDefaultQty } from "@shared/menuCatalogue";
import { isOncePerEvent } from "@shared/nowNext";
import { DEFAULT_VENUE_TZ, eventDayKey, formatEventDate } from "@shared/eventDate";
import { moveAnnouncement, moveInList } from "@shared/listOrder";
import { useFocusKeeper } from "@/hooks/useFocusKeeper";
import { checklistItemTooLong, EVENT_CHECKLIST_CATEGORIES, eventChecklistCategoryLabel } from "@shared/eventChecklistEdit";
import {
  FOOD_BILLING_OPTIONS, DRINKS_BILLING_OPTIONS, DEPOSIT_APPLIED_OPTIONS, BILLING_CUSTOM_MAX,
  foodBillingSentence, drinksBillingSentence, depositAppliedClause, billingStageLabel,
} from "@shared/billingTerms";

/**
 * A text field that grows to fit what's typed, so a long moment title or note
 * wraps onto the next line instead of being cut off mid-word. `singleLine`
 * keeps Enter from adding a line break (titles), while still wrapping.
 */
function AutoGrowField({ value, onChange, singleLine, className, ...rest }: Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "value"> & {
  value: string; onChange: (v: string) => void; singleLine?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, []);
  React.useLayoutEffect(fit, [value, fit]);
  // Re-fit when the field's width changes (window resize, phone rotation),
  // or the height measured at the old width sticks.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; fit(); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={e => onChange(singleLine ? e.target.value.replace(/\n/g, " ") : e.target.value)}
      onKeyDown={singleLine ? e => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } } : undefined}
      className={`block resize-none overflow-hidden leading-snug ${className ?? ""}`}
      {...rest}
    />
  );
}

/** The sentence for a "Custom" billing term. Saves on blur, like the note. */
function BillingCustomInput({ id, label, value, bookingId, placeholder, onSave }: {
  id: string; label: string; value: string; bookingId: unknown; placeholder: string; onSave: (v: string) => void;
}) {
  return (
    <>
      <label htmlFor={id} className="sr-only">{label}</label>
      <input
        id={id}
        defaultValue={value}
        key={`${id}-${String(bookingId ?? 'x')}-${value}`}
        maxLength={BILLING_CUSTOM_MAX}
        onBlur={e => { if (e.target.value !== value) onSave(e.target.value); }}
        placeholder={placeholder}
        className="mt-2 w-full border border-gold/50 rounded-sm px-3 min-h-[44px] text-sm font-dm bg-white focus:outline-none focus:border-forest"
      />
    </>
  );
}

/** The status chip a BEO billing step prints, shown while you pick the terms. */
function StageChip({ stage }: { stage: { label: string; settled: boolean } }) {
  return (
    <span className={`ml-1.5 align-middle font-bebas tracking-widest text-[11px] px-1.5 py-0.5 rounded ${
      stage.settled ? "bg-forest/10 text-forest" : "bg-gold/15 text-gold-deep"}`}>
      {stage.label}
    </span>
  );
}

// The grip is a keyboard control too (Space to pick up, arrows to move, Space
// to drop — dnd-kit's KeyboardSensor) and shows while focused. With nothing
// to reorder it is left out of the Tab order, where it was a dead stop.
function SortableSection({ id, label, reorderable = true, children }: { id: string; label: string; reorderable?: boolean; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    position: "relative",
    zIndex: isDragging ? 20 : "auto",
  };
  return (
    <div ref={setNodeRef} style={style} className="group/sortable">
      <div
        {...attributes}
        {...listeners}
        {...(reorderable ? { "aria-label": `Reorder ${label}` } : { tabIndex: -1, "aria-hidden": true })}
        className="absolute left-0 top-0 h-[46px] w-5 flex items-center justify-center cursor-grab active:cursor-grabbing z-10 no-print opacity-0 group-hover/sortable:opacity-100 focus-visible:opacity-100 transition-opacity"
        title="Drag to reorder"
      >
        <GripVertical className="w-3.5 h-3.5 text-ink/75" aria-hidden />
      </div>
      {children}
    </div>
  );
}

// Smooth scrolling unless the person has asked their device for reduced
// motion (an explicit `behavior: 'smooth'` ignores the CSS rule for it).
const scrollBehavior = (): ScrollBehavior =>
  (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

// The last control Tab reaches in a pop-up (the same test Radix uses).
function lastTabbable(panel: HTMLElement): HTMLElement | undefined {
  const all = Array.from(panel.querySelectorAll<HTMLElement>('*')).filter(el =>
    el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && !el.hidden
    && !(el instanceof HTMLInputElement && el.type === 'hidden'));
  return all.reverse().find(el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
}

// ── Pop-ups ────────────────────────────────────────────────────────────
// Every pop-up on this page sits on Radix Dialog, so focus moves into it and
// stays there, Escape closes it, and the page behind is hidden from screen
// readers. Each is named by its own visible heading (wrap it in
// <RsDialogTitle asChild>, and any subtitle in <RsDialogDescription asChild>)
// and keeps its own look: `overlayClassName` is the
// backdrop, `className` the panel. Radix only returns focus to its own
// trigger buttons, which these pop-ups don't use, so focus goes back here to
// whatever had it when the pop-up opened — or `returnFocus` when that has
// gone (a menu item, say).
function RsDialog({ onClose, overlayClassName, className, closeOnOutsideClick = false, closeOnEscape = true, focusDialog = false, returnFocus, role, described = false, children }: {
  onClose: () => void;
  overlayClassName: string;
  className: string;
  closeOnOutsideClick?: boolean;
  closeOnEscape?: boolean;
  /** Focus the panel itself rather than its first control — for a pop-up
   *  that can open while someone is typing, so a keystroke can't press a
   *  button by accident. */
  focusDialog?: boolean;
  returnFocus?: React.RefObject<HTMLElement | null>;
  role?: "dialog" | "alertdialog";
  /** Has an <RsDialogDescription> (its subtitle or message). */
  described?: boolean;
  children: React.ReactNode;
}) {
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const panelRef = useRef<HTMLDivElement>(null);
  return (
    <DialogPrimitive.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={overlayClassName}>
          <DialogPrimitive.Content
            ref={panelRef}
            role={role ?? "dialog"}
            aria-modal="true"
            {...(described ? {} : { "aria-describedby": undefined })}
            className={className}
            onOpenAutoFocus={focusDialog ? e => { e.preventDefault(); panelRef.current?.focus(); } : undefined}
            onCloseAutoFocus={e => {
              e.preventDefault();
              const back = opener && opener !== document.body && opener.isConnected ? opener : returnFocus?.current;
              back?.focus();
            }}
            onKeyDown={e => {
              // Radix wraps Shift+Tab only from the first control. From the
              // panel itself (where focusDialog puts focus) it went nowhere.
              if (e.key === 'Tab' && e.shiftKey && e.target === e.currentTarget) {
                const last = lastTabbable(e.currentTarget);
                if (last) { e.preventDefault(); last.focus(); }
              }
            }}
            onEscapeKeyDown={closeOnEscape ? undefined : e => e.preventDefault()}
            onPointerDownOutside={closeOnOutsideClick ? undefined : e => e.preventDefault()}
          >
            {children}
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
const RsDialogTitle = DialogPrimitive.Title;
const RsDialogDescription = DialogPrimitive.Description;

const CATEGORIES = [
  { value: "setup", label: "Setup", color: "bg-blue-100 text-blue-700" },
  { value: "guest", label: "Guest", color: "bg-purple-100 text-purple-700" },
  { value: "food", label: "Food", color: "bg-amber-100 text-amber-700" },
  { value: "beverage", label: "Beverage", color: "bg-blue-100 text-blue-700" },
  { value: "speech", label: "Speech", color: "bg-pink-100 text-pink-700" },
  { value: "entertainment", label: "Entertainment", color: "bg-indigo-100 text-indigo-700" },
  { value: "packdown", label: "Packdown", color: "bg-gray-100 text-gray-700" },
  { value: "other", label: "Other", color: "bg-cream text-ink/80" },
];

// Editorial owner tones for the run-of-day timeline — maps a timeline item's
// category to the rebrand's owner colours (Floor = blue, Kitchen = amber,
// Bar = wine, AV/other = warm grey). Presentation only.
const CATEGORY_TONE: Record<string, string> = {
  setup: "#2f5488",        // Floor
  guest: "#2f5488",        // Floor
  food: "#b07c25",         // Kitchen
  beverage: "#7a2420",     // Bar
  speech: "#6a6256",       // AV / grey
  entertainment: "#7a2420",// Bar
  packdown: "#6a6256",
  other: "#6a6256",
};
function categoryTone(cat?: string): string {
  return CATEGORY_TONE[cat ?? "other"] ?? "#6a6256";
}

// ── STAFF ROLE OWNERSHIP ─────────────────────────────────────────────
// Which team a run-of-day moment belongs to, so a role-specific runsheet
// (the kitchen's copy) can print just that team's moments. Food is the
// kitchen's; everything else — drinks, setup, guests, speeches,
// entertainment, packdown — is run by front of house (which covers the
// floor and the bar).
type StaffRole = "kitchen" | "foh";
const ROLE_OWNERS: StaffRole[] = ["kitchen", "foh"];
const CATEGORY_OWNER: Record<string, StaffRole> = {
  food: "kitchen",
  beverage: "foh",
  setup: "foh",
  guest: "foh",
  speech: "foh",
  entertainment: "foh",
  packdown: "foh",
  other: "foh",
};
function rodOwnerFor(cat?: string): StaffRole {
  return CATEGORY_OWNER[cat ?? "other"] ?? "foh";
}


const COMMON_DIETARIES = [
  "Vegetarian", "Vegan", "Gluten Free", "Dairy Free", "Nut Allergy",
  "Shellfish Allergy", "Halal", "Kosher", "Diabetic", "Low FODMAP",
];

const VENUE_SETUP_TEMPLATES = [
  { label: "Banquet", value: "Round tables of 8–10 guests. Head table at front. Dance floor centre-rear. Bar along right wall. Stage/AV at front-left." },
  { label: "Cocktail", value: "High cocktail tables scattered throughout. Bar along back wall. Small lounge area with low seating. Clear space for mingling." },
  { label: "Theatre", value: "Rows of chairs facing stage/screen. Lectern at front. AV screen centred. Registration table at entrance. No tables." },
  { label: "Boardroom", value: "Single large table, chairs around perimeter. Projector/screen at head. Water/notepads at each seat. Catering station at rear." },
  { label: "Cabaret", value: "Half-round tables facing stage. Chairs on one side only. Dance floor at front. Bar at rear. Stage with AV at front." },
];

const BAR_OPTIONS = [
  { key: "bar_tab" as const, label: "Bar Tab", description: "Set a fixed dollar amount" },
  { key: "cash_bar" as const, label: "Cash Bar", description: "Guests pay for their own drinks" },
  { key: "bar_tab_then_cash" as const, label: "Bar Tab then Cash Bar", description: "Tab runs until set amount, then guests pay" },
  { key: "unlimited" as const, label: "Unlimited Bar Tab", description: "Unlimited drinks for the event" },
];

function SpacePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [, navigate] = useLocation();
  const { data: spaces, isLoading } = trpc.spaces.list.useQuery();
  const matchesSaved = !!value && !!spaces && spaces.some((s: any) => s.name === value);
  const noSpacesYet = !isLoading && (!spaces || spaces.length === 0);
  if (noSpacesYet) {
    return (
      <div className="border border-dashed border-gold/40 bg-linen/40 px-2.5 py-2 flex items-center justify-between gap-2 no-print">
        <span className="font-dm text-xs text-ink/80">No spaces saved yet — add them in Settings → Venue → Spaces.</span>
        <button type="button" onClick={() => navigate("/dashboard?tab=settings&sub=venue")} className="font-bebas tracking-widest text-[11px] text-forest hover:underline whitespace-nowrap bg-transparent border-0 cursor-pointer">+ ADD SPACES</button>
      </div>
    );
  }
  // Several spaces can be picked for one event (a booking across two rooms).
  return <SpacesMultiSelect value={value} onChange={onChange} className="no-print" />;
}

// One-tap covers presets for a food quantity. The whole point of RB-02 is that
// "how many?" is answered by the guest count far more often than by anything
// else, so the common answers are one tap and the odd number is still typeable.
function CoversChips({ value, guests, onPick }: { value: number; guests: number; onPick: (q: number) => void }) {
  if (!guests || guests < 2) return null;
  const half = Math.ceil(guests / 2);
  const chip = (label: string, qty: number | null) => {
    const active = qty != null && Number(value) === qty;
    return (
      <button
        key={label}
        type="button"
        onClick={() => qty != null && onPick(qty)}
        aria-pressed={qty != null ? active : undefined}
        disabled={qty == null}
        className={`min-h-[44px] px-2.5 font-dm text-xs rounded-sm border transition-colors ${
          qty == null
            ? 'border-transparent text-ink/75 cursor-default'
            : active
              ? 'border-forest bg-forest/10 text-forest font-semibold'
              : 'border-gold/50 text-ink/75 hover:border-forest/40 hover:text-forest'
        }`}
      >
        {label}
      </button>
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
      {chip(`×${guests} all guests`, guests)}
      {chip(`×${half} half`, half)}
      {chip('or type a custom number', null)}
    </div>
  );
}

// A column visibility toggle. Renders as a real switch so assistive tech reads
// it as on/off rather than as a pressed button, and so "off" doesn't look like
// the column was deleted. The visual track stays small; the hit area is 44px.
function ColumnSwitch({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: () => void; hint: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onChange}
      title={hint}
      className={`inline-flex items-center gap-1.5 min-h-[44px] px-2 rounded-sm border transition-colors ${
        checked
          ? 'border-forest/40 bg-forest/5 text-forest'
          : 'border-ink/15 text-ink/75 hover:border-ink/30'
      }`}
    >
      <span
        aria-hidden
        className={`w-6 h-3.5 rounded-full flex-none relative transition-colors ${checked ? 'bg-forest' : 'bg-ink/20'}`}
      >
        <span className={`absolute top-0.5 w-2.5 h-2.5 rounded-full bg-white transition-all ${checked ? 'left-3' : 'left-0.5'}`} />
      </span>
      <span className="font-dm text-xs">{label}</span>
    </button>
  );
}

// Snap a "HH:MM" time string to the nearest 15 minutes (e.g. "14:23" → "14:30").
// Returns "" for empty input so the field can still be cleared.
function roundTimeToQuarter(value: string): string {
  if (!value) return "";
  const [hStr, mStr] = value.split(":");
  let h = Number(hStr);
  const m = Number(mStr ?? 0);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return value;
  let rounded = Math.round(m / 15) * 15;
  if (rounded === 60) { rounded = 0; h += 1; }
  if (h >= 24) h = 0;
  return `${String(h).padStart(2, "0")}:${String(rounded).padStart(2, "0")}`;
}

function catStyle(cat: string) {
  return CATEGORIES.find(c => c.value === cat)?.color ?? "bg-cream text-ink/80";
}

function addMinutes(time: string, mins: number): string {
  const [h, m] = time.split(":").map(Number);
  const total = h * 60 + m + mins;
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function formatTime12(time: string): string {
  if (!time) return "";
  const [h, m] = time.split(":").map(Number);
  const period = h >= 12 ? "pm" : "am";
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, "0")}${period}`;
}

type Item = {
  id?: number;
  time: string;
  duration: number;
  title: string;
  description?: string;
  assignedTo?: string;
  category: string;
  sortOrder: number;
  _tempId?: string;
  checked?: boolean;
  bold?: boolean;
  italic?: boolean;
  highlight?: string;
};

type Dietary = { name: string; count: number; notes?: string; names?: string[] };
const DRINK_CATEGORIES = ['Cocktails', 'Wine', 'Beer & Cider', 'Spirits', 'Bubbles / Champagne', 'Soft Drinks & Mocktails', 'Other'];

type FnbItem = {
  id?: number;
  section: 'foh' | 'kitchen';
  course?: string;
  drinkCategory?: string;
  dishName: string;
  previousDishName?: string | null;
  description?: string;
  qty: number;
  dietary?: string;
  serviceTime?: string;
  prepNotes?: string;
  platingNotes?: string;
  staffAssigned?: string;
  sortOrder: number;
  // Per-unit price (food = per-head, drink = per-drink). Optional so existing
  // items without pricing aren't penalised, but when set it feeds the
  // RUNNING TOTAL block + BEO + live link.
  unitPrice?: number | string | null;
  _tempId?: string;
};
const DEFAULT_COURSES = ['Canapes', 'Entree', 'Main', 'Dessert', 'Cheese', 'Late Night Snack', 'Breakfast', 'Morning Tea', 'Lunch', 'Afternoon Tea', 'Other'];

// Per-course colour coding for the F&B sheet. Full literal class strings so
// Tailwind keeps them (no dynamic `bg-${x}` construction). A course keeps its
// colour regardless of drag order (mapped by the course's stable index).
type CourseColour = { band: string; text: string; pencil: string; leftBorder: string; rowHover: string; expandBg: string };
const COURSE_COLOURS: CourseColour[] = [
  { band: 'bg-amber-50 border-amber-200/60',   text: 'text-amber-700',   pencil: 'text-amber-400',   leftBorder: 'border-l-amber-300',   rowHover: 'hover:bg-amber-50/40',   expandBg: 'bg-amber-50/40' },
  { band: 'bg-rose-50 border-rose-200/60',     text: 'text-rose-700',    pencil: 'text-rose-400',    leftBorder: 'border-l-rose-300',    rowHover: 'hover:bg-rose-50/40',    expandBg: 'bg-rose-50/40' },
  { band: 'bg-emerald-50 border-emerald-200/60', text: 'text-emerald-700', pencil: 'text-emerald-400', leftBorder: 'border-l-emerald-300', rowHover: 'hover:bg-emerald-50/40', expandBg: 'bg-emerald-50/40' },
  { band: 'bg-sky-50 border-sky-200/60',       text: 'text-sky-700',     pencil: 'text-sky-400',     leftBorder: 'border-l-sky-300',     rowHover: 'hover:bg-sky-50/40',     expandBg: 'bg-sky-50/40' },
  { band: 'bg-violet-50 border-violet-200/60', text: 'text-violet-700',  pencil: 'text-violet-400',  leftBorder: 'border-l-violet-300',  rowHover: 'hover:bg-violet-50/40',  expandBg: 'bg-violet-50/40' },
  { band: 'bg-teal-50 border-teal-200/60',     text: 'text-teal-700',    pencil: 'text-teal-400',    leftBorder: 'border-l-teal-300',    rowHover: 'hover:bg-teal-50/40',    expandBg: 'bg-teal-50/40' },
  { band: 'bg-orange-50 border-orange-200/60', text: 'text-orange-700',  pencil: 'text-orange-400',  leftBorder: 'border-l-orange-300',  rowHover: 'hover:bg-orange-50/40',  expandBg: 'bg-orange-50/40' },
  { band: 'bg-fuchsia-50 border-fuchsia-200/60', text: 'text-fuchsia-700', pencil: 'text-fuchsia-400', leftBorder: 'border-l-fuchsia-300', rowHover: 'hover:bg-fuchsia-50/40', expandBg: 'bg-fuchsia-50/40' },
];

type ParsedRunsheetData = {
  eventDetails?: {
    eventDate?: string;
    guestCount?: number;
    eventType?: string;
    contactName?: string;
    contactEmail?: string;
    contactPhone?: string;
    spaceName?: string;
    venueSetup?: string;
  } | null;
  dietaries?: { name: string; count: number; notes?: string }[];
  fnbItems?: { course?: string; dishName: string; qty: number; serviceTime?: string; dietary?: string }[];
  timelineItems?: any[];
};

// The independently-autosaving parts of the document. Every one of them has to
// report clean before the header may claim the runsheet is saved.
type SaveChannel = 'core' | 'doc' | 'food' | 'dietaries' | 'columns';

// The event checklist's per-item buttons: 32px with a mouse, 44px on a touch screen.
const CHECKLIST_ICON_BTN = "flex-shrink-0 inline-flex items-center justify-center w-8 h-8 pointer-coarse:w-11 pointer-coarse:h-11 rounded-sm text-ink/75 hover:text-forest hover:bg-linen transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-forest";

export default function RunsheetBuilder() {
  const [location, navigate] = useLocation();
  // A staff login is read-only server-side — every autosave would be refused,
  // so the builder opens in view-only mode (banner below, writes short-circuited).
  const { user, loading: authLoading, isStaff, isTeamMember } = useAuth();

  const params = new URLSearchParams(window.location.search);
  const runsheetId = params.get("id") ? Number(params.get("id")) : null;
  const leadId = params.get("leadId") ? Number(params.get("leadId")) : undefined;
  const bookingId = params.get("bookingId") ? Number(params.get("bookingId")) : undefined;
  const proposalIdParam = params.get("proposalId") ? Number(params.get("proposalId")) : undefined;
  const isNewMode = params.get("new") === "1";

  // Core state
  const [title, setTitle] = useState("Event Runsheet");
  const [eventDate, setEventDate] = useState("");
  const [venueName, setVenueName] = useState("");
  const [spaceName, setSpaceName] = useState("");
  const [guestCount, setGuestCount] = useState("");
  const [eventType, setEventType] = useState("");
  const [notes, setNotes] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [expandedItem, setExpandedItem] = useState<string | null>(null);
  // Which timeline row is currently having a note typed into it (so an empty
  // row shows '+ Add note' rather than a permanent grey placeholder).
  const [notingItem, setNotingItem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [sheetId, setSheetId] = useState<number | null>(runsheetId);

  // ── Save state ────────────────────────────────────────────────────────────
  // One truthful indicator for the whole document. Every section autosaves on
  // its own debounce, so "unsaved" has to mean "some section has an edit that
  // hasn't landed on the server yet" — not "the header fields changed".
  //
  // Each channel is marked dirty the moment its watched state changes and is
  // marked clean only when ITS OWN save resolves. That's the bit that makes the
  // indicator trustworthy: the header can't flip to "All changes saved" because
  // the food sheet finished while the notes debounce is still pending.
  const [dirtyChannels, setDirtyChannels] = useState<Set<SaveChannel>>(new Set());
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const markDirty = useCallback((ch: SaveChannel) => {
    setDirtyChannels(prev => (prev.has(ch) ? prev : new Set(prev).add(ch)));
  }, []);
  const markClean = useCallback((ch: SaveChannel) => {
    setDirtyChannels(prev => {
      if (!prev.has(ch)) return prev;
      const next = new Set(prev);
      next.delete(ch);
      return next;
    });
    setLastSavedAt(new Date());
  }, []);
  const isDirty = dirtyChannels.size > 0;
  const isInitialLoadRef = useRef(true);
  // True while server data is being poured into local state — see the load
  // effect. Every autosave channel checks it before claiming a change is the
  // operator's rather than the server's own data coming back.
  const hydratingRef = useRef(false);
  const [hydrationTick, setHydrationTick] = useState(0);

  // ── Edit-conflict protection ──────────────────────────────────────────────
  // Every save sends the version this page last loaded plus a random id for
  // this open page. If someone else (or this sheet in another tab) saved in
  // between, the server refuses the save instead of overwriting their work,
  // and the dialog at the bottom asks which version to keep. Autosaves pause
  // while it's open. See server/runsheetVersion.ts.
  const editorIdRef = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  const versionRef = useRef<number | null>(null);
  const [conflict, setConflict] = useState(false);
  const conflictRef = useRef(false);
  const openConflict = useCallback(() => { conflictRef.current = true; setConflict(true); }, []);
  const versioned = () => ({ expectedVersion: versionRef.current ?? undefined, editorId: editorIdRef.current });
  const noteVersion = (r: unknown) => {
    const v = (r as { version?: unknown } | undefined)?.version;
    if (typeof v === 'number') versionRef.current = Math.max(versionRef.current ?? 0, v);
  };
  const isConflict = (e: unknown) => (e as { data?: { code?: string } } | undefined)?.data?.code === 'CONFLICT';

  // The tab's title says which run sheet this is (several are often open at
  // once); the page's own title comes back on the way out.
  useEffect(() => {
    const before = document.title;
    return () => { document.title = before; };
  }, []);
  useEffect(() => {
    const name = title.trim();
    document.title = name ? `Run sheet · ${name} · VenueFlow` : 'Run sheet · VenueFlow';
  }, [title]);
  // Sent with a change this page makes to the event that also reaches this
  // sheet (the guest count), so the server counts it as this page's own save
  // instead of telling this page "someone else changed this run sheet".
  const ownSheetEditor = () => (sheetId
    ? { runsheetEditor: { runsheetId: sheetId, editorId: editorIdRef.current, expectedVersion: versionRef.current ?? undefined } }
    : {});

  // ── "NOW" indicator for live service ──────────────────────────────────────
  // Updates every 30s. Lets the timeline highlight the currently-active item
  // so staff can see at a glance "where are we right now?"
  const [currentTimeMinutes, setCurrentTimeMinutes] = useState(() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  });
  useEffect(() => {
    const tick = () => {
      const now = new Date();
      setCurrentTimeMinutes(now.getHours() * 60 + now.getMinutes());
    };
    const interval = setInterval(tick, 30_000);
    return () => clearInterval(interval);
  }, []);
  // Helper: convert "HH:MM" to minutes-since-midnight
  const timeToMinutes = (t: string): number => {
    if (!t || typeof t !== 'string') return -1;
    const [h, m] = t.split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return -1;
    return h * 60 + m;
  };
  // Whether the runsheet is for "today" (so the NOW indicator is meaningful).
  // eventDate is a calendar day ("2026-11-29"): read as a Date it is UTC
  // midnight, which west of UTC is the day before.
  const isToday = (() => {
    if (!eventDate) return false;
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    return eventDayKey(eventDate) === todayKey;
  })();

  // Keep sheetId in sync with the URL — navigate() changes the URL but doesn't
  // remount the component, so useState initial value becomes stale after redirect.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const id = p.get("id") ? Number(p.get("id")) : null;
    setSheetId(id);
  }, [location]);

  // Venue area & event times
  const [venueArea, setVenueArea] = useState<"" | "bar" | "restaurant" | "full_venue">("");
  const [eventStartTime, setEventStartTime] = useState("");
  const [eventEndTime, setEventEndTime] = useState("");

  // Contact info
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");

  // Dietaries
  const [dietaries, setDietaries] = useState<Dietary[]>([]);
  const [newDietary, setNewDietary] = useState({ name: "", count: "1", notes: "" });
  // Draft "add a guest name" input per dietary card, keyed by card index.
  const [dietNameDraft, setDietNameDraft] = useState<Record<number, string>>({});
  const [dietarySectionOpen, setDietarySectionOpen] = useState(true);

  // Costs
  type CostItem = { _id: string; label: string; qty: number; unitPrice: number; category: string };
  const [costItems, setCostItems] = useState<CostItem[]>([]);
  const [gstInclusive, setGstInclusive] = useState(false);
  const [paymentNotes, setPaymentNotes] = useState("");
  // Per-event override for the BEO's Billing Instructions paragraph. Empty
  // means "use the venue default", which is the common case.
  const [paymentInstructions, setPaymentInstructions] = useState("");

  // Drinks (runsheet-level selection)
  const [rsBarOption, setRsBarOption] = useState<"bar_tab" | "cash_bar" | "bar_tab_then_cash" | "unlimited">("cash_bar");
  const [rsTabAmount, setRsTabAmount] = useState("");
  const [rsBarNotes, setRsBarNotes] = useState("");
  // Legacy: prior versions let users tick drinks from a hard-coded menu and add
  // "custom drinks". The user has asked us to replace this with a single notes
  // field. We keep the state so existing rows aren't dropped on save, and we
  // surface them as read-only chips at the bottom of the notes panel until the
  // user clears them.
  const [rsSelectedDrinks, setRsSelectedDrinks] = useState<string[]>([]);
  const [rsCustomDrinks, setRsCustomDrinks] = useState<{ name: string; description?: string; price?: number }[]>([]);
  // Drink type picked per drink, keyed by drink name: a DRINK_GROUPS key
  // (shared/drinkGroups). Unset means work it out from the menu and name.
  const [rsDrinkTypes, setRsDrinkTypes] = useState<Record<string, string>>({});
  // Per-drink price (the single-serve / till amount), keyed by drink name.
  // Auto-filled from the catalogue where available; editable. Shown on the BEO
  // when the DRINKS "SHOW PRICES" toggle below is on.
  const [rsDrinkPrices, setRsDrinkPrices] = useState<Record<string, number>>({});
  // Menu picks and custom drinks as one list, so they can be grouped by type.
  const drinkEntries: Array<{ key: string; name: string; custom?: { name: string; description?: string; price?: number }; index: number }> = [
    ...rsSelectedDrinks.map((k, i) => ({ key: `m:${k}`, name: k, index: i })),
    ...rsCustomDrinks.map((d, i) => ({ key: `c:${i}`, name: d.name, custom: d, index: i })),
  ];
  // Independent "show drink prices on the BEO" toggle (separate from the food
  // PRICE column). Defaults ON so priced drinks appear; persisted per runsheet.
  const [showDrinkPrices, setShowDrinkPrices] = useState(true);
  // Which selected drink has its type / price editor open (one at a time).
  const [editingDrink, setEditingDrink] = useState<string | null>(null);
  const [newRsCustomDrink, setNewRsCustomDrink] = useState({ name: "", description: "" });

  // F&B
  const [fnbItems, setFnbItems] = useState<FnbItem[]>([]);
  const [fnbSaving, setFnbSaving] = useState(false);
  // Priced food from the F&B sheet, mirrored (read-only) into the Costs tab so
  // the operator doesn't have to re-enter it. Drinks are billed on consumption,
  // so they're excluded. Any item already entered by hand as a Costs-tab line
  // (same name) is skipped, so it isn't shown/counted twice — this matches the
  // BEO's billing dedup.
  const fnbCostMirror = React.useMemo(() => {
    const norm = (s: any) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const manualLabels = new Set(costItems.map(ci => norm(ci.label)).filter(Boolean));
    return fnbItems.filter(it =>
      (it.course ?? '') !== 'Drinks' &&
      Number(it.unitPrice ?? 0) > 0 &&
      !manualLabels.has(norm(it.dishName)));
  }, [fnbItems, costItems]);
  const fnbCostMirrorTotal = fnbCostMirror.reduce((s, it) => s + Number(it.qty || 0) * Number(it.unitPrice ?? 0), 0);
  const [expandedFnbIdx, setExpandedFnbIdx] = useState<number | null>(null);
  // ── Covers ────────────────────────────────────────────────────────────────
  // A dish on a 70-guest event is nearly always FOR 70 guests. Defaulting the
  // quantity to 1 is what produced Grazing Table ×45 / fries ×20 on the live
  // sheet and a BEO line with no count at all, so the guest count is the
  // default and anything else is a deliberate override.
  const guestCountNum = Number(guestCount) || 0;
  const defaultCovers = guestCountNum > 0 ? guestCountNum : 1;
  const halfCovers = guestCountNum > 0 ? Math.ceil(guestCountNum / 2) : 1;
  // Food lines that still read as a single cover on a multi-guest event. Not a
  // blocker — just something worth a second look before this prints.
  const coversToCheck = React.useMemo(() => (
    guestCountNum > 1
      // A single grazing table (or "set amount" line) is meant to be one, so it isn't flagged.
      ? fnbItems.filter(it => (it.course ?? '') !== 'Drinks' && (it.qty == null || Number(it.qty) <= 1) && !isOncePerEvent(it.dishName))
      : []
  ), [fnbItems, guestCountNum]);
  const [newFnbItem, setNewFnbItem] = useState<Partial<FnbItem>>({
    section: 'foh', course: 'Canapes', dishName: '', serviceTime: '', dietary: '', staffAssigned: '',
  });

  // Venue setup
  const [venueSetup, setVenueSetup] = useState("");
  const [setupSummary, setSetupSummary] = useState("");
  const [footerText, setFooterText] = useState("");
  // Kitchen / chef notes (mirrors bar notes) — shown on the BEO + live runsheet.
  const [kitchenNotes, setKitchenNotes] = useState("");
  const [setupSectionOpen, setSetupSectionOpen] = useState(true);

  // Proposal link
  const [linkedProposalId, setLinkedProposalId] = useState<number | undefined>(proposalIdParam);
  const [proposalSectionOpen, setProposalSectionOpen] = useState(false);

  // Floor plan link
  const [linkedFloorPlanId, setLinkedFloorPlanId] = useState<number | undefined>(undefined);

  // Section ordering and visibility (persisted to localStorage)
  // Note: 'dietary' was removed — it now lives as a sub-tab inside the F&B tab.
  const [sectionOrder, setSectionOrder] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('vfhq_rs_section_order') || '["setup"]');
      // Strip legacy 'dietary' entry so DnD model matches what's actually rendered.
      return Array.isArray(raw) ? raw.filter((s: string) => s !== 'dietary') : ['setup'];
    }
    catch { return ['setup']; }
  });
  const [hiddenSections, setHiddenSections] = useState<Set<string>>(() => {
    try {
      const s = localStorage.getItem('vfhq_rs_hidden_sections');
      return s ? new Set(JSON.parse(s)) : new Set();
    } catch { return new Set(); }
  });
  function toggleSectionHidden(id: string) {
    setHiddenSections(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      localStorage.setItem('vfhq_rs_hidden_sections', JSON.stringify([...next]));
      return next;
    });
  }
  const sectionSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  function handleSectionDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      setSectionOrder(prev => {
        const next = arrayMove(prev, prev.indexOf(String(active.id)), prev.indexOf(String(over.id)));
        localStorage.setItem('vfhq_rs_section_order', JSON.stringify(next));
        return next;
      });
    }
  }

  // Staff portal links
  const [creatingStaffLink, setCreatingStaffLink] = useState(false);
  // Two-step delete for staff portal links — revoking one kicks the whole team
  // out of the runsheet, so it shouldn't be a single mis-tap.
  const [confirmDeleteLinkId, setConfirmDeleteLinkId] = useState<number | null>(null);
  const [newStaffLinkLabel, setNewStaffLinkLabel] = useState('Staff Link');

  // Print layout
  const [printColumns, setPrintColumns] = useState<1 | 2>(1);
  // ── PRINT VIEW EDITOR ──────────────────────────────────────────────
  // Lets the user toggle which sections appear in the print view +
  // BEO PDF. Stored as a set of HIDDEN keys (so the default — empty
  // set — means "show everything"). Persisted in localStorage per
  // owner so the same operator gets the same view across runsheets.
  const PRINT_SECTIONS: { key: string; label: string; beoOnly?: boolean }[] = [
    { key: 'setup',    label: 'Venue setup' },
    { key: 'dietary',  label: 'Dietary requirements' },
    { key: 'timeline', label: 'Event timeline' },
    { key: 'notes',    label: 'Event notes' },
    { key: 'checklist',label: 'Event checklist' },
    { key: 'tableplan',label: 'Table / floor plan' },
    { key: 'food',     label: 'F&B — food' },
    { key: 'kitchen',  label: 'Kitchen — prep & production', beoOnly: true },
    { key: 'drinks',   label: 'Drinks / bar' },
    { key: 'totals',   label: 'Running totals' },
    { key: 'payment',  label: 'Payment instructions' },
    { key: 'financials', label: 'Financials (quote / min spend)', beoOnly: true },
    { key: 'footer',   label: 'Footer note / message' },
    { key: 'menus',    label: 'Linked menu PDFs (chef appendix)', beoOnly: true },
  ];
  // Which sections print is saved on the venue (beoPrintHide), so everyone
  // downloading a BEO gets the same document. The old per-browser copy is only
  // read as a starting point, and moved onto the venue the first time.
  const PRINT_PREFS_KEY = 'vf:printHide:v1';
  const printHideDirty = useRef(false);
  const [printHide, setPrintHide] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(PRINT_PREFS_KEY);
      if (!raw) return new Set();
      const arr = JSON.parse(raw);
      return new Set(Array.isArray(arr) ? arr : []);
    } catch { return new Set(); }
  });
  const [printEditorOpen, setPrintEditorOpen] = useState(false);
  // ── ROLE-SPECIFIC PRINTS ───────────────────────────────────────────
  // One-click "print the runsheet for the kitchen / floor / bar". Each
  // role prints only the sections that team needs, and the run of day is
  // filtered to that team's moments (food → kitchen, drinks → bar, the
  // rest → floor). This is a transient print — it does NOT change the
  // saved "Choose print sections" preferences, so the full Print is
  // untouched. `show` lists the in-app print sections that stay visible;
  // `owners` lists whose run-of-day rows stay visible.
  type RolePrint = { key: StaffRole; label: string; show: string[]; owners: StaffRole[] };
  const ROLE_PRINTS: RolePrint[] = [
    { key: 'kitchen', label: 'Kitchen',
      show: ['timeline', 'notes', 'food', 'dietary', 'checklist'],
      owners: ['kitchen'] },
    { key: 'foh', label: 'Front of house',
      show: ['setup', 'timeline', 'notes', 'tableplan', 'food', 'dietary', 'totals', 'payment', 'drinks', 'checklist', 'footer'],
      owners: ['kitchen', 'foh'] },
  ];
  // Non-null while a role print is on screen, so the printed page can show
  // a "KITCHEN RUNSHEET" banner naming who the copy is for.
  const [printRole, setPrintRole] = useState<RolePrint | null>(null);
  // ── BEO PREVIEW & PRINT MODAL ──────────────────────────────────────
  // Live, in-app preview of the EXACT BEO that prints, with the same
  // section toggles + an inline footer-note editor. previewNonce forces
  // the iframe to reload after a save so edits show up immediately.
  const [beoPreviewOpen, setBeoPreviewOpen] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  const resetPrintHide = () => { printHideDirty.current = true; setPrintHide(new Set()); };
  const togglePrintSection = (key: string) => { printHideDirty.current = true; setPrintHide(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  }); };
  // Drive the in-app print view: when the user fires window.print(),
  // inject a <style> tag that hides every section marked
  // [data-print-section="..."] for keys in `printHide`. Cleaned up
  // afterprint so screen view is unaffected.
  const runPrint = (role?: RolePrint) => {
    // Belt-and-braces cleanup: a previous print that was cancelled or
    // had `afterprint` swallowed can leave a stale override style in
    // the DOM, which would silently affect the next print. Remove any
    // orphan before we add a fresh one, keep a direct ref to *our*
    // node, and listen on multiple events so we don't depend on any
    // single browser firing `afterprint`.
    document.querySelectorAll('#vf-print-overrides').forEach(n => n.remove());
    const style = document.createElement('style');
    style.id = 'vf-print-overrides';
    // A role print hides every section that isn't the role's, plus every
    // run-of-day row not owned by that role — WITHOUT touching the saved
    // printHide prefs. A normal print just applies printHide.
    let selectors: string[];
    if (role) {
      const showSet = new Set(role.show);
      const ownerSet = new Set(role.owners);
      selectors = [
        ...PRINT_SECTIONS.filter(s => !showSet.has(s.key)).map(s => `[data-print-section="${s.key}"]`),
        ...ROLE_OWNERS.filter(o => !ownerSet.has(o)).map(o => `[data-rod-owner="${o}"]`),
      ];
      setPrintRole(role);
    } else {
      selectors = Array.from(printHide).map(k => `[data-print-section="${k}"]`);
      setPrintRole(null);
    }
    const rules = selectors.join(', ');
    style.textContent = rules ? `@media print { ${rules} { display: none !important; } }` : '';
    document.head.appendChild(style);
    const styleRef = style;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      styleRef.remove();
      setPrintRole(null);
      window.removeEventListener('afterprint', cleanup);
      mql?.removeEventListener?.('change', mqlListener);
      document.removeEventListener('visibilitychange', visListener);
    };
    const mql = window.matchMedia?.('print');
    const mqlListener = (e: MediaQueryListEvent) => { if (!e.matches) cleanup(); };
    const visListener = () => { if (document.visibilityState === 'visible') cleanup(); };
    window.addEventListener('afterprint', cleanup);
    mql?.addEventListener?.('change', mqlListener);
    document.addEventListener('visibilitychange', visListener);
    // Final fail-safe: even if every event source is blocked, drop
    // the override after 30s so it can't poison future prints.
    setTimeout(cleanup, 30000);
    setTimeout(() => window.print(), 0);
  };

  // ── REDESIGN: view mode, export menu + single-scroll section rail ─────
  // Edit = the wired editor (single scrollable document). Preview = the
  // read-only runsheet staff & kitchen see — reuses the server-rendered
  // BEO HTML so there's one source of truth for the printed document.
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  // Where focus goes back to when the BEO preview (opened from this menu) closes.
  const exportMenuButtonRef = useRef<HTMLButtonElement>(null);
  // Quick-jump rail replaces the six tabs: every section is always on the
  // page; the rail scrolls to it and highlights where you are.
  // Rail order MUST match page order — the rail is pinned from the top of the
  // document, so Event Details and Venue Setup are entries like anything else.
  const RUNSHEET_SECTIONS: { id: string; label: string; icon: React.ReactNode }[] = [
    { id: 'details',   label: 'Event Details', icon: <ClipboardList className="w-4 h-4" /> },
    { id: 'setup',     label: 'Venue Setup', icon: <Building2 className="w-4 h-4" /> },
    { id: 'timeline',  label: 'Run of Day', icon: <Clock className="w-4 h-4" /> },
    { id: 'fnb',       label: 'Food',       icon: <UtensilsCrossed className="w-4 h-4" /> },
    { id: 'drinks',    label: 'Drinks',     icon: <Wine className="w-4 h-4" /> },
    { id: 'checklist', label: 'Checklist',  icon: <CheckSquare className="w-4 h-4" /> },
    { id: 'tableplan', label: 'Table Plan', icon: <LayoutGrid className="w-4 h-4" /> },
    { id: 'billing',   label: 'Billing',    icon: <DollarSign className="w-4 h-4" /> },
    { id: 'costs',     label: 'Costs',      icon: <ClipboardList className="w-4 h-4" /> },
  ];
  const [activeSection, setActiveSection] = useState<string>('timeline');
  const scrollToSection = (id: string) => {
    setActiveSection(id);
    const el = document.getElementById(`rb-${id}`);
    if (el) el.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  };
  // Track which section is in view so the rail highlights correctly while
  // the user scrolls the document.
  useEffect(() => {
    if (viewMode !== 'edit') return;
    const obs = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter(e => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]) setActiveSection(visible[0].target.id.replace('rb-', ''));
      },
      { rootMargin: '-120px 0px -55% 0px', threshold: [0.1, 0.5] }
    );
    RUNSHEET_SECTIONS.forEach(s => {
      const el = document.getElementById(`rb-${s.id}`);
      if (el) obs.observe(el);
    });
    return () => obs.disconnect();
  }, [viewMode]);

  // AI F&B paste modal
  const [showFnbPaste, setShowFnbPaste] = useState(false);
  const [fnbPasteText, setFnbPasteText] = useState('');
  const [fnbParsedItems, setFnbParsedItems] = useState<any[]>([]);
  const [fnbParsedLoading, setFnbParsedLoading] = useState(false);

  // Checklist items (pre-event tasks)
  // Templates panel
  const [showTemplates, setShowTemplates] = useState(false);
  const [saveTemplateName, setSaveTemplateName] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);

  const { data: templates, refetch: refetchTemplates } = trpc.runsheetTemplates.list.useQuery();
  const createTemplateMutation = trpc.runsheetTemplates.create.useMutation({
    onSuccess: () => { toast.success('Template saved!'); refetchTemplates(); setSaveTemplateName(''); },
    onError: () => toast.error('Failed to save template'),
  });
  const deleteTemplateMutation = trpc.runsheetTemplates.delete.useMutation({
    onSuccess: () => { toast.success('Template deleted'); refetchTemplates(); },
    onError: () => toast.error('Failed to delete template'),
  });

  async function saveAsTemplate() {
    if (!saveTemplateName.trim()) { toast.error('Enter a template name'); return; }
    setSavingTemplate(true);
    try {
      await createTemplateMutation.mutateAsync({
        name: saveTemplateName.trim(),
        eventType: eventType || undefined,
        items: items.map((item, i) => ({
          time: item.time,
          duration: item.duration,
          title: item.title,
          description: item.description,
          assignedTo: item.assignedTo,
          category: item.category,
          sortOrder: i,
        })),
      });
    } finally {
      setSavingTemplate(false);
    }
  }

  function loadTemplate(template: any) {
    const templateItems = (template.items as any[]).map((item: any, i: number) => ({
      ...item,
      _tempId: `tpl-${Date.now()}-${i}`,
    }));
    setItems(templateItems);
    if (template.eventType) setEventType(template.eventType);
    toast.success(`Loaded template: ${template.name}`);
    setShowTemplates(false);
  }

  // Menu Catalogue selector state
  const [showCatalogSelector, setShowCatalogSelector] = useState(false);
  const [catalogSelectorType, setCatalogSelectorType] = useState<'food'|'drink'>('food');
  const [catalogSelectorCategoryId, setCatalogSelectorCategoryId] = useState<number|null>(null);
  // Catalogue selector cart: Map<itemId, {item, qty, categoryName}>. Stores the
  // item object + its category so the selection survives switching categories
  // (build one order across Wines + Beer + Cocktails) and still adds correctly.
  const [catalogSelectedItems, setCatalogSelectedItems] = useState<Map<number, { item: any; qty: number; categoryName: string }>>(new Map());
  const catalogPriceDollars = (it: any): number =>
    it?.priceCents != null ? Number(it.priceCents) / 100 : (it?.price != null ? Number(it.price) / 100 : 0);
  // Pickers only offer what's on the menu: items retired in Settings (e.g. by
  // a menu update) stay on file for past events but don't show here.
  const { data: catalogCategories } = trpc.menuCatalog.listCategories.useQuery(
    { type: catalogSelectorType, pickable: true },
    { enabled: showCatalogSelector }
  );
  const { data: catalogItems } = trpc.menuCatalog.listItems.useQuery(
    { categoryId: catalogSelectorCategoryId ?? undefined, availableOnly: true },
    { enabled: showCatalogSelector && catalogSelectorCategoryId !== null }
  );

  // Smart paste-import state
  const [showPasteImport, setShowPasteImport] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [smartPasteOpen, setSmartPasteOpen] = useState(false);
  const [parsedData, setParsedData] = useState<ParsedRunsheetData|null>(null);
  const [includeEventDetails, setIncludeEventDetails] = useState(true);
  const [includeDietaries, setIncludeDietaries] = useState(true);
  const [includeFnb, setIncludeFnb] = useState(true);
  const [includeTimeline, setIncludeTimeline] = useState(true);
  const [editedParsedTimeline, setEditedParsedTimeline] = useState<any[]>([]);
  const parseRunsheetMutation = trpc.menuCatalog.parseRunsheetText.useMutation({
    onSuccess: (data: any) => {
      setParsedData({
        eventDetails: data.eventDetails ?? null,
        dietaries: data.dietaries ?? [],
        fnbItems: data.fnbItems ?? [],
        timelineItems: data.timelineItems ?? [],
      });
      setEditedParsedTimeline((data.timelineItems ?? []).map((it: any, i: number) => ({ ...it, _editId: String(i) })));
    },
    onError: (err: any) => toast.error(err?.message || 'Failed to parse text — try again'),
  });

  function addCatalogItemsToFnb() {
    if (catalogSelectedItems.size === 0) return;
    const existingNames = new Set(fnbItems.map(i => i.dishName.toLowerCase().trim()));
    // Cart entries can span multiple categories — each remembers its own course.
    const entries = Array.from(catalogSelectedItems.values());
    const toAdd: FnbItem[] = entries
      .filter(e => !existingNames.has(String(e.item.name).toLowerCase().trim()))
      .map((e, i: number) => ({
        section: 'foh' as const,
        course: catalogSelectorType === 'food' ? (e.categoryName || 'Other') : 'Drinks',
        dishName: e.item.name,
        description: e.item.description ?? '',
        qty: e.qty,
        // Catalogue dietary tags (V · GFA · DFA) travel with the dish to the BEO.
        dietary: e.item.allergens ?? '',
        serviceTime: '',
        staffAssigned: '',
        sortOrder: fnbItems.length + i,
        // Carry catalogue pricing through so it shows up in the running total.
        unitPrice: catalogPriceDollars(e.item) || null,
        _tempId: `cat-${Date.now()}-${i}`,
      }));
    const skipped = entries.length - toAdd.length;
    // For drinks, also mirror the selected names into the runsheet-level
    // "drinks selection" so they appear as chips in the Drinks tab and on
    // the BEO/live runsheet drink panel.
    if (catalogSelectorType === 'drink') {
      const drinkNames = entries.map(e => e.item.name);
      setRsSelectedDrinks(prev => Array.from(new Set([...prev, ...drinkNames])));
      // Carry a per-drink price through so it's ready if the operator shows
      // prices on the BEO. Prefer glass (single-serve/till), then cents/price,
      // then bottle. Existing hand-entered prices win over the auto-fill.
      const priceMap: Record<string, number> = {};
      entries.forEach(e => {
        const it: any = e.item;
        // Catalogue items carry `price` in CENTS (createItem stores dollars
        // × 100). Reading it as dollars put an $85.00 wine on the BEO as
        // $8,500.00. catalogPriceDollars owns the cents conversion.
        const p = it?.priceGlass != null ? Number(it.priceGlass)
          : (catalogPriceDollars(it) || (it?.priceBottle != null ? Number(it.priceBottle) : 0));
        if (p != null && !isNaN(p) && p > 0) priceMap[it.name] = p;
      });
      if (Object.keys(priceMap).length) setRsDrinkPrices(prev => ({ ...priceMap, ...prev }));
    }
    setCatalogSelectedItems(new Map());
    setShowCatalogSelector(false);
    if (toAdd.length > 0) {
      const newItems = [...fnbItems, ...toAdd];
      setFnbItems(newItems);
      saveFnb(undefined, newItems);
      toast.success(`Added ${toAdd.length} ${catalogSelectorType === 'drink' ? 'drink' : 'item'}${toAdd.length > 1 ? 's' : ''}${skipped > 0 ? ` (${skipped} already present, skipped)` : ''}`);
    } else if (catalogSelectorType === 'drink' && entries.length > 0) {
      toast.success(`Added ${entries.length} drink${entries.length > 1 ? 's' : ''} to selection`);
    } else {
      toast.warning(`All selected items already in the F&B sheet — nothing added.`);
    }
  }

  function applyParsedData() {
    if (!parsedData) return;
    let applied: string[] = [];

    if (includeEventDetails && parsedData.eventDetails) {
      const ed = parsedData.eventDetails;
      if (ed.eventDate) setEventDate(ed.eventDate);
      if (ed.guestCount) setGuestCount(String(ed.guestCount));
      if (ed.eventType) setEventType(ed.eventType);
      if (ed.contactName) setContactName(ed.contactName);
      if (ed.contactEmail) setContactEmail(ed.contactEmail);
      if (ed.contactPhone) setContactPhone(ed.contactPhone);
      if (ed.spaceName) setSpaceName(ed.spaceName);
      if (ed.venueSetup) setVenueSetup(ed.venueSetup);
      applied.push('event details');
    }

    if (includeDietaries && parsedData.dietaries && parsedData.dietaries.length > 0) {
      const newDiets: Dietary[] = parsedData.dietaries.map(d => ({
        name: d.name,
        count: d.count ?? 1,
        notes: d.notes ?? '',
        names: (d as any).names ?? undefined,
      }));
      setDietaries(prev => {
        const existing = new Set(prev.map(d => d.name.toLowerCase()));
        const toAdd = newDiets.filter(d => !existing.has(d.name.toLowerCase()));
        return [...prev, ...toAdd];
      });
      applied.push(`${parsedData.dietaries.length} dietary req${parsedData.dietaries.length !== 1 ? 's' : ''}`);
    }

    if (includeFnb && parsedData.fnbItems && parsedData.fnbItems.length > 0) {
      const existingNames = new Set(fnbItems.map(i => i.dishName.toLowerCase().trim()));
      const deduped = parsedData.fnbItems.filter(fi => !existingNames.has(fi.dishName.toLowerCase().trim()));
      const newFnb: FnbItem[] = deduped.map((fi, i) => ({
        section: 'foh' as const,
        course: fi.course ?? 'Other',
        dishName: fi.dishName,
        qty: fi.qty ?? 1,
        dietary: fi.dietary ?? '',
        serviceTime: fi.serviceTime ?? '',
        staffAssigned: '',
        sortOrder: fnbItems.length + i,
        _tempId: `paste-fnb-${Date.now()}-${i}`,
      }));
      setFnbItems(prev => [...prev, ...newFnb]);
      const skippedCount = parsedData.fnbItems.length - deduped.length;
      applied.push(`${newFnb.length} F&B item${newFnb.length !== 1 ? 's' : ''}${skippedCount > 0 ? ` (${skippedCount} duplicate${skippedCount > 1 ? 's' : ''} skipped)` : ''}`);
    }

    if (includeTimeline && editedParsedTimeline.length > 0) {
      const newItems: Item[] = editedParsedTimeline.map((pi: any, i: number) => ({
        time: pi.time ?? '09:00',
        duration: pi.duration ?? 0,
        title: pi.title ?? 'Untitled',
        description: pi.description ?? '',
        assignedTo: pi.assignedTo ?? '',
        category: (pi.category ?? 'other').toLowerCase(),
        sortOrder: items.length + i,
        _tempId: `paste-${Date.now()}-${i}`,
      }));
      setItems(prev => [...prev, ...newItems]);
      applied.push(`${editedParsedTimeline.length} timeline item${editedParsedTimeline.length !== 1 ? 's' : ''}`);
    }

    setParsedData(null);
    setEditedParsedTimeline([]);
    setPasteText('');
    setShowPasteImport(false);
    if (applied.length > 0) toast.success(`Applied: ${applied.join(', ')}`);
  }

  type ChecklistItem = { id: string; text: string; checked: boolean; category: string; imageUrl?: string };
  const [checklistItems, setChecklistItems] = useState<ChecklistItem[]>([]);
  const [checklistInstance, setChecklistInstance] = useState<any>(null);
  const [newChecklistText, setNewChecklistText] = useState("");
  // What's in the add box now, for a save that answers later.
  const newChecklistTextRef = useRef("");
  newChecklistTextRef.current = newChecklistText;
  // Items on show that are still being saved (the add box and PULL BAR DRINKS
  // show them straight away). A saved list that comes back meanwhile, from
  // any change, keeps them on show until their own save answers. `removed`:
  // taken off the list before its save answered; it's removed on the server
  // once it has saved.
  const unsavedChecklistAdds = useRef(new Map<string, { item: ChecklistItem; removed: boolean }>());
  const showSavedChecklistItems = (saved: ChecklistItem[]) => {
    const unsaved = Array.from(unsavedChecklistAdds.current.values())
      .filter(u => !u.removed && !saved.some(s => s.id === u.item.id))
      .map(u => u.item);
    setChecklistItems([...saved, ...unsaved]);
  };
  // Per-item reference photo (uploaded to /api/upload-image, stored as a URL
  // in the checklist item JSON). Shown to staff in the shared checklist view.
  const checklistPhotoInputRef = useRef<HTMLInputElement>(null);
  const [pendingChecklistPhotoId, setPendingChecklistPhotoId] = useState<string | null>(null);
  const [checklistPhotoUploading, setChecklistPhotoUploading] = useState<string | null>(null);

  // ── Dirty-state tracking ──────────────────────────────────────────────
  // The 'core' channel — event identity + the timeline. Its autosave lives
  // further down (it has to persist timeline rows one by one). Marking the
  // channel dirty here rather than inside that effect means the indicator goes
  // amber on the keystroke, not when the debounce eventually fires.
  useEffect(() => {
    if (isInitialLoadRef.current) {
      isInitialLoadRef.current = false;
      return;
    }
    if (hydratingRef.current) return;
    markDirty('core');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, title, eventDate, venueName]);

  // Warn before leaving page with unsaved changes
  const skipUnloadWarningRef = useRef(false);
  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      if (skipUnloadWarningRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);

  const getOrCreateChecklist = trpc.checklists.getOrCreateForRunsheet.useMutation({
    onSuccess: (instance) => {
      if (!instance) return;
      setChecklistInstance(instance);
      const dbItems = (instance.items ?? []) as any[];
      if (dbItems.length > 0) showSavedChecklistItems(dbItems);
    },
  });

  // ─── Changing the event checklist: adding and removing items, an item's
  // words, category and photo, its place, the list's name. Each is one change
  // made on the server to the list as it is now (a whole-list save could undo
  // a tick a staff member just made from their link), and the saved list
  // comes back, their ticks included.
  const [editingChecklistItem, setEditingChecklistItem] = useState<string | null>(null);
  const [checklistEdit, setChecklistEdit] = useState<{ text: string; category: string }>({ text: "", category: "other" });
  const [renamingChecklist, setRenamingChecklist] = useState(false);
  const [checklistNameDraft, setChecklistNameDraft] = useState("");
  const [checklistMoveNote, setChecklistMoveNote] = useState("");
  // Keyboard focus after an edit closes or an item moves: back to the button
  // that started it (the row is re-drawn, and focus would drop to the top).
  const checklistFocusTargets = useRef(new Map<string, HTMLElement>());
  const checklistFocusRef = (key: string) => (el: HTMLElement | null) => { if (el) checklistFocusTargets.current.set(key, el); else checklistFocusTargets.current.delete(key); };
  const [checklistRefocus, setChecklistRefocus] = useState<string | null>(null);
  // A layout effect, declared before the focus keeper below, so the keeper
  // sees focus already placed and doesn't move it first.
  React.useLayoutEffect(() => {
    if (!checklistRefocus) return;
    const el = checklistFocusTargets.current.get(checklistRefocus);
    if (!el) return;
    el.focus();
    setChecklistRefocus(null);
  });
  const applySavedChecklist = (r: { items: unknown; name: string | null }) => {
    showSavedChecklistItems((r.items ?? []) as ChecklistItem[]);
    setChecklistInstance((inst: any) => inst ? { ...inst, name: r.name, items: r.items } : inst);
  };
  // Shows the list as it is on the server now (after a change failed, or the
  // owner comes back to this tab): staff ticks made meanwhile appear.
  const rereadChecklist = () => {
    if (sheetId) getOrCreateChecklist.mutate({ runsheetId: sheetId }, { onSuccess: inst => { if (inst) applySavedChecklist(inst); } });
  };
  // When an item leaves (removed here, or found removed on save), keyboard
  // focus goes to the row now in its place, or to the add box.
  const checklistRowsRef = useRef<HTMLDivElement>(null);
  const checklistAddRef = useRef<HTMLInputElement>(null);
  useFocusKeeper(checklistRowsRef, checklistAddRef);
  // Adding goes through sendChecklistAdditions, where each save answers on
  // its own (mutateAsync): several can be on their way at once (items typed
  // one after another, PULL BAR DRINKS meanwhile), and the callbacks given to
  // mutate() are only kept for a mutation's latest call. AI PASTE has its
  // own, so its ADDING… shows only for its own save.
  const addChecklistItemsMut = trpc.checklists.addItemsForRunsheet.useMutation();
  const addPastedChecklistItemsMut = trpc.checklists.addItemsForRunsheet.useMutation();
  const checklistAddFailed = (err: { data?: { code?: string } | null }) => err?.data?.code === "NOT_FOUND"
    ? "The checklist hasn't loaded yet"
    : "Couldn't add to the checklist";
  // Saves new items. `shown` are put on the list straight away; if the save
  // fails they leave it again. Either way the list then shows what's saved.
  // The caller says what went wrong (`removedMeanwhile`: the owner had
  // already taken the shown items off the list again).
  function sendChecklistAdditions(
    input: { runsheetId: number; items: { id: string; text: string; category: (typeof EVENT_CHECKLIST_CATEGORIES)[number] }[]; skipSameText?: boolean },
    shown: ChecklistItem[],
    then: { saved?: (r: { added: number }) => void; failed?: (err: { data?: { code?: string } | null }, removedMeanwhile: boolean) => void },
    mut: typeof addChecklistItemsMut = addChecklistItemsMut,
  ) {
    for (const item of shown) unsavedChecklistAdds.current.set(item.id, { item, removed: false });
    if (shown.length) setChecklistItems(cur => [...cur, ...shown]);
    // The shown items the owner removed while they were being saved.
    const settle = () => shown.filter(item => {
      const removed = unsavedChecklistAdds.current.get(item.id)?.removed ?? false;
      unsavedChecklistAdds.current.delete(item.id);
      return removed;
    });
    mut.mutateAsync(input).then(
      r => {
        const removed = settle();
        applySavedChecklist(removed.length ? { ...r, items: (r.items as ChecklistItem[]).filter(i => !removed.some(x => x.id === i.id)) } : r);
        for (const item of removed) removeChecklistItemMut.mutate({ runsheetId: input.runsheetId, itemId: item.id });
        then.saved?.(r);
      },
      err => {
        const removed = settle();
        setChecklistItems(cur => cur.filter(i => !shown.some(s => s.id === i.id)));
        rereadChecklist();
        then.failed?.(err, removed.length > 0);
      },
    );
  }
  const removeChecklistItemMut = trpc.checklists.removeItemForRunsheet.useMutation({
    onSuccess: r => applySavedChecklist(r),
    onError: () => { toast.error("Couldn't remove the item — please try again."); rereadChecklist(); },
  });
  const setChecklistImageMut = trpc.checklists.editItemForRunsheet.useMutation({
    onSuccess: r => applySavedChecklist(r),
    onError: (err) => { toast.error(err.data?.code === "CONFLICT" ? err.message : "Couldn't save the photo — please try again."); rereadChecklist(); },
  });
  const closeChecklistItemEdit = (itemId: string) => { setEditingChecklistItem(null); setChecklistRefocus(`edit-${itemId}`); };
  const editChecklistItemMut = trpc.checklists.editItemForRunsheet.useMutation({
    onSuccess: (r, vars) => { applySavedChecklist(r); closeChecklistItemEdit(vars.itemId); toast.success("Checklist item saved"); },
    onError: (err) => {
      if (err.data?.code === "CONFLICT") {
        // Deleted meanwhile (on another screen): show the list as it is now.
        // The focus keeper moves focus off the closed form, then off the
        // removed row once the fresh list is in.
        toast.error(err.message);
        setEditingChecklistItem(null);
        rereadChecklist();
        return;
      }
      toast.error("Couldn't save the item — please try again.");
    },
  });
  const reorderChecklistMut = trpc.checklists.reorderItemsForRunsheet.useMutation({
    onSuccess: r => applySavedChecklist(r),
    onError: () => { toast.error("Couldn't move the item — please try again."); rereadChecklist(); },
  });
  const renameChecklistMut = trpc.checklists.renameForRunsheet.useMutation({
    onSuccess: r => { applySavedChecklist(r); setRenamingChecklist(false); setChecklistRefocus("rename"); toast.success("Checklist renamed"); },
    onError: () => toast.error("Couldn't rename the checklist — please try again."),
  });
  function startChecklistItemEdit(item: { id: string; text: string; category: string }) {
    setRenamingChecklist(false);
    setChecklistEdit({ text: item.text, category: item.category || "other" });
    setEditingChecklistItem(item.id);
  }
  function saveChecklistItemEdit(item: { id: string; text: string; category: string }) {
    if (!sheetId || editChecklistItemMut.isPending) return;
    const text = checklistEdit.text.trim();
    if (!text) { toast.error("An item needs some words."); return; }
    const tooLong = checklistItemTooLong(text);
    if (tooLong) { toast.error(tooLong); return; }
    const category = checklistEdit.category !== (item.category || "other") && (EVENT_CHECKLIST_CATEGORIES as readonly string[]).includes(checklistEdit.category)
      ? checklistEdit.category as (typeof EVENT_CHECKLIST_CATEGORIES)[number] : undefined;
    editChecklistItemMut.mutate({ runsheetId: sheetId, itemId: item.id, text: text !== item.text ? text : undefined, category });
  }
  function moveChecklistItem(itemId: string, delta: -1 | 1) {
    if (!sheetId) return;
    const ids = checklistItems.map(i => i.id);
    const next = moveInList(ids, itemId, delta);
    if (next.every((id, i) => id === ids[i])) return;
    // Show the new order at once; the server's copy follows.
    setChecklistItems(next.map(id => checklistItems.find(i => i.id === id)!));
    reorderChecklistMut.mutate({ runsheetId: sheetId, ids: next });
    const pos = next.indexOf(itemId);
    setChecklistMoveNote(moveAnnouncement(checklistItems.find(i => i.id === itemId)?.text ?? "", pos + 1, next.length));
    // Stay on the same button; at the top / bottom, the other one.
    const atEnd = delta === -1 ? pos === 0 : pos === next.length - 1;
    setChecklistRefocus(`${atEnd ? (delta === -1 ? "down" : "up") : (delta === -1 ? "up" : "down")}-${itemId}`);
  }
  function saveChecklistName() {
    if (!sheetId || renameChecklistMut.isPending) return;
    const name = checklistNameDraft.trim();
    if (!name) { toast.error("Give the checklist a name."); return; }
    renameChecklistMut.mutate({ runsheetId: sheetId, name });
  }

  // ─── AI Smart Paste for Event Checklist ──────────────────────────────────
  const [showChecklistPaste, setShowChecklistPaste] = useState(false);
  // Whether the dialog is open now, for a save that answers later.
  const checklistPasteOpenRef = useRef(false);
  checklistPasteOpenRef.current = showChecklistPaste;
  const [checklistPasteText, setChecklistPasteText] = useState("");
  const [checklistParsed, setChecklistParsed] = useState<{ items: { text: string; category: string; _selected: boolean }[] } | null>(null);
  // Why the last ADD TO CHECKLIST didn't save. The dialog stays open with
  // the items, so pressing it again tries again; closed and opened again, it
  // still says so.
  const [checklistPasteError, setChecklistPasteError] = useState<string | null>(null);
  const CHECKLIST_PASTE_FAILED_TOAST = "checklist-paste-failed";
  function openChecklistPaste() {
    setShowChecklistPaste(true);
    // The dialog says the same as the message.
    toast.dismiss(CHECKLIST_PASTE_FAILED_TOAST);
  }
  const parseChecklistTextMut = trpc.menuCatalog.parseChecklistText.useMutation({
    onSuccess: (data: any) => {
      if (!data.success || !data.items?.length) { toast.error("Couldn't extract any tasks. Try clearer text."); return; }
      const map: Record<string, string> = { general: 'other', bar: 'bar', restaurant: 'staff', kitchen: 'kitchen', opening: 'setup', closing: 'setup', cleaning: 'setup' };
      const cat = map[data.category] || 'other';
      setChecklistParsed({ items: data.items.map((it: any) => ({ text: it.note ? `${it.text} — ${it.note}` : it.text, category: cat, _selected: true })) });
    },
    onError: (err: any) => toast.error(err?.message || "AI parse failed"),
  });
  const checklistCategory = (c: string) => (EVENT_CHECKLIST_CATEGORIES as readonly string[]).includes(c)
    ? c as (typeof EVENT_CHECKLIST_CATEGORIES)[number] : 'other' as const;
  function applyChecklistParsed() {
    if (!checklistParsed || addPastedChecklistItemsMut.isPending) return;
    const selected = checklistParsed.items.filter(i => i._selected && i.text.trim());
    if (selected.length === 0) { setChecklistPasteError("Select at least one item."); return; }
    const tooLong = selected.map(it => checklistItemTooLong(it.text)).find(Boolean);
    if (tooLong) { setChecklistPasteError(tooLong); return; }
    const additions = selected.map((it, i) => ({
      id: `c-${Date.now()}-${i}`,
      text: it.text.trim(),
      checked: false,
      category: it.category || 'other',
    }));
    if (checklistNotReady()) return;
    setChecklistPasteError(null);
    // The dialog closes, and the pasted text is cleared, only once the items
    // are saved: if saving fails nothing typed is lost.
    const done = () => {
      setShowChecklistPaste(false);
      setChecklistPasteText("");
      setChecklistParsed(null);
      toast.success(`Added ${additions.length} item${additions.length !== 1 ? 's' : ''} to the checklist`);
    };
    if (!sheetId) { setChecklistItems([...checklistItems, ...additions]); done(); return; }
    sendChecklistAdditions(
      { runsheetId: sheetId, items: additions.map(a => ({ id: a.id, text: a.text, category: checklistCategory(a.category) })) },
      [],
      {
        saved: done,
        failed: err => {
          const why = checklistAddFailed(err);
          setChecklistPasteError(`${why}. Nothing is lost: press ADD TO CHECKLIST to try again.`);
          // Closed while saving: the dialog's message would go unseen.
          if (!checklistPasteOpenRef.current) {
            toast.error(`${why}. The items are still in AI PASTE: open it and press ADD TO CHECKLIST to try again.`, { id: CHECKLIST_PASTE_FAILED_TOAST });
          }
        },
      },
      addPastedChecklistItemsMut,
    );
  }
  const toggleByToken = trpc.checklists.toggleItemByToken.useMutation({
    onSuccess: (data) => {
      if (data?.items) showSavedChecklistItems(data.items as any);
    },
    onError: () => { toast.error("Couldn't save the tick — please try again."); rereadChecklist(); },
  });


  // Venue settings for customisable dietaries and setup templates
  const { data: venueSettings, refetch: refetchVenueSettings } = trpc.venue.getOwn.useQuery();
  const venuePrimaryColor = (venueSettings as any)?.primaryColor ?? "#1a3a2a";
  const venueDefaultPaymentInstructions: string = ((venueSettings as any)?.paymentInstructions ?? "").toString();
  const paymentInstructionsOverridden = paymentInstructions.trim().length > 0;
  const updateVenueMutation = trpc.venue.update.useMutation({
    onSuccess: () => { toast.success('Options saved'); refetchVenueSettings(); },
    onError: () => toast.error('Failed to save options'),
  });
  const savePrintHide = trpc.venue.update.useMutation({
    onError: () => toast.error("Couldn't save your print sections. Check your connection and try again."),
  });
  const venueBeoPrintHide = (venueSettings as any)?.beoPrintHide as string | null | undefined;
  useEffect(() => {
    if (!venueSettings || printHideDirty.current) return;
    if (venueBeoPrintHide == null) {
      // Never saved on the venue yet: carry this browser's old choice over.
      if (printHide.size > 0) savePrintHide.mutate({ beoPrintHide: Array.from(printHide).join(',') });
      return;
    }
    setPrintHide(new Set(venueBeoPrintHide.split(',').map(k => k.trim()).filter(Boolean)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueSettings, venueBeoPrintHide]);
  useEffect(() => {
    if (!printHideDirty.current) return;
    const t = setTimeout(() => savePrintHide.mutate({ beoPrintHide: Array.from(printHide).join(',') }), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [printHide]);

  // Parsed dietary options from venue settings (with fallback)
  const activeDietaryOptions: string[] = (() => {
    if (venueSettings?.customDietaryOptions) {
      try {
        const parsed = JSON.parse(venueSettings.customDietaryOptions);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    return COMMON_DIETARIES;
  })();

  // Parsed setup templates from venue settings (with fallback)
  const activeSetupTemplates: { label: string; value: string }[] = (() => {
    if (venueSettings?.customSetupTemplates) {
      try {
        const parsed = JSON.parse(venueSettings.customSetupTemplates);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    return VENUE_SETUP_TEMPLATES;
  })();

  // Parsed F&B courses from venue settings (with fallback)
  const venueCourses: string[] = (() => {
    if ((venueSettings as any)?.customCourses) {
      try {
        const parsed = JSON.parse((venueSettings as any).customCourses);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    return DEFAULT_COURSES;
  })();
  // Per-runsheet ad-hoc courses the user adds via "+ NEW COURSE". These let
  // them spin up a brand-new course (e.g. "Pre-dinner Bites") for one event
  // without polluting the venue-wide course list.
  //
  // Persistence: empty courses (no items yet) are saved to localStorage keyed
  // by booking ID so they survive page reloads. Once the user adds an item to
  // a custom course, that course also appears naturally in the courses-derived-
  // from-items list, so the localStorage entry becomes redundant but harmless.
  const [extraCourses, setExtraCourses] = useState<string[]>([]);
  const courses: string[] = [...venueCourses, ...extraCourses.filter(c => !venueCourses.includes(c))];

  // Load extraCourses from localStorage on mount / when booking changes
  useEffect(() => {
    if (!bookingId) return;
    try {
      const raw = localStorage.getItem(`runsheet:${bookingId}:extraCourses`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setExtraCourses(parsed.filter(c => typeof c === 'string'));
      }
    } catch {}
  }, [bookingId]);

  // Persist extraCourses whenever they change so empty courses survive reloads
  useEffect(() => {
    if (!bookingId) return;
    try {
      if (extraCourses.length > 0) {
        localStorage.setItem(`runsheet:${bookingId}:extraCourses`, JSON.stringify(extraCourses));
      } else {
        localStorage.removeItem(`runsheet:${bookingId}:extraCourses`);
      }
    } catch {}
  }, [bookingId, extraCourses]);

  // Manual per-runsheet course order (drag-to-reorder). Empty = fall back to the
  // canonical venue course order. Persisted to localStorage like extraCourses.
  const [courseOrder, setCourseOrder] = useState<string[]>([]);
  useEffect(() => {
    if (!bookingId) return;
    try {
      const raw = localStorage.getItem(`runsheet:${bookingId}:courseOrder`);
      if (raw) { const p = JSON.parse(raw); if (Array.isArray(p)) setCourseOrder(p.filter((c) => typeof c === 'string')); }
    } catch {}
  }, [bookingId]);
  useEffect(() => {
    if (!bookingId) return;
    try {
      if (courseOrder.length > 0) localStorage.setItem(`runsheet:${bookingId}:courseOrder`, JSON.stringify(courseOrder));
      else localStorage.removeItem(`runsheet:${bookingId}:courseOrder`);
    } catch {}
  }, [bookingId, courseOrder]);

  // Colour for a course — stable to the course (by canonical index, else a
  // name hash) so a course keeps its colour when the list is reordered.
  const courseColour = (course: string): CourseColour => {
    const i = courses.indexOf(course);
    const key = i >= 0 ? i : course.split('').reduce((s, ch) => s + ch.charCodeAt(0), 0);
    return COURSE_COLOURS[key % COURSE_COLOURS.length];
  };

  // Food courses to display, in order: manual drag order first, then canonical.
  const displayedFoodCourses: string[] = [...new Set([...fnbItems.map(i => i.course ?? 'Other'), ...extraCourses])]
    .filter(course => course !== 'Drinks')
    .sort((a, b) => {
      const ao = courseOrder.indexOf(a), bo = courseOrder.indexOf(b);
      if (ao !== -1 || bo !== -1) return (ao === -1 ? 999 : ao) - (bo === -1 ? 999 : bo);
      const ai = courses.indexOf(a), bi = courses.indexOf(b);
      return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
    });

  function handleCourseDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = displayedFoodCourses.indexOf(String(active.id));
    const to = displayedFoodCourses.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    setCourseOrder(arrayMove(displayedFoodCourses, from, to));
  }

  function addNewCourse() {
    const name = prompt('New course name (e.g. "Pre-dinner Bites", "Late Night")\n\nTip: add at least one item to keep this course saved with the runsheet.');
    if (!name || !name.trim()) return;
    const trimmed = name.trim();
    if (courses.includes(trimmed)) {
      toast.error(`"${trimmed}" already exists`);
      return;
    }
    setExtraCourses(prev => [...prev, trimmed]);
  }

  // State for managing dietary options
  const [showDietaryManager, setShowDietaryManager] = useState(false);
  const [editingDietaries, setEditingDietaries] = useState<string[]>([]);
  const [newDietaryOption, setNewDietaryOption] = useState('');

  function openDietaryManager() {
    setEditingDietaries([...activeDietaryOptions]);
    setShowDietaryManager(true);
  }
  function saveDietaryOptions() {
    // Same "pending entry" rescue as setup templates — commit a typed-in
    // option if the user didn't press ADD first.
    let toSave = editingDietaries;
    const pending = newDietaryOption.trim();
    if (pending && !toSave.includes(pending)) {
      toSave = [...editingDietaries, pending];
      setEditingDietaries(toSave);
      setNewDietaryOption('');
    }
    updateVenueMutation.mutate({ customDietaryOptions: JSON.stringify(toSave) });
    setShowDietaryManager(false);
  }

  // State for managing setup templates
  const [showSetupManager, setShowSetupManager] = useState(false);
  const [editingSetups, setEditingSetups] = useState<{ label: string; value: string }[]>([]);
  const [newSetupLabel, setNewSetupLabel] = useState('');
  const [newSetupValue, setNewSetupValue] = useState('');

  function openSetupManager() {
    setEditingSetups([...activeSetupTemplates]);
    setShowSetupManager(true);
  }
  function saveSetupTemplates() {
    // Pick up any half-entered template still sitting in the ADD NEW
    // TEMPLATE fields so the user doesn't lose it by clicking SAVE without
    // first clicking ADD TEMPLATE. This was the silent failure people kept
    // hitting: type → SAVE → "saved" toast → nothing actually persists.
    let toSave = editingSetups;
    const pendingLabel = newSetupLabel.trim();
    const pendingValue = newSetupValue.trim();
    if (pendingLabel && pendingValue) {
      toSave = [...editingSetups, { label: pendingLabel, value: pendingValue }];
      setEditingSetups(toSave);
      setNewSetupLabel('');
      setNewSetupValue('');
    }
    updateVenueMutation.mutate({ customSetupTemplates: JSON.stringify(toSave) });
    setShowSetupManager(false);
  }

  // F&B sub-tab navigation (Items vs Dietaries)
  const [fnbSubTab, setFnbSubTab] = useState<'items' | 'dietaries'>('items');

  // F&B column visibility toggles
  const [showDietaryCol, setShowDietaryCol] = useState(true);
  const [showTimeCol, setShowTimeCol] = useState(true);
  const [showStaffCol, setShowStaffCol] = useState(true);
  const [showPrepPlatingCol, setShowPrepPlatingCol] = useState(true);
  const [showQtyCol, setShowQtyCol] = useState(true);
  // Per-item price on the printed BEO / Event Pack. Opt-in (default off) so
  // prices only appear when the operator chooses to show them.
  const [showPriceCol, setShowPriceCol] = useState(false);

  // Derived: dynamic grid template for F&B table (header + rows)
  const fnbGridCols = ['90px', '1fr', showQtyCol ? '50px' : null, showDietaryCol ? '80px' : null, showTimeCol ? '80px' : null, showStaffCol ? '90px' : null, showPrepPlatingCol ? '1fr' : null, '64px'].filter(Boolean).join(' ');

  // Custom item mode for F&B add form
  const [fnbCustomMode, setFnbCustomMode] = useState(false);
  const [fnbCustomName, setFnbCustomName] = useState('');
  // "Add" with no dish name: said at the field (and focus taken there), not
  // only in a toast that vanishes and leaves focus on the button.
  const [fnbNameMissing, setFnbNameMissing] = useState(false);
  const fnbCustomNameRef = useRef<HTMLInputElement>(null);
  const [fnbCustomCourse, setFnbCustomCourse] = useState('Other');
  const [fnbCustomDrinkCat, setFnbCustomDrinkCat] = useState('');

  // F&B mutations
  const saveFnbMutation = trpc.fnb.save.useMutation({
    onSuccess: (r) => { noteVersion(r); toast.success('F&B sheet saved'); },
    onError: (e) => { if (isConflict(e)) openConflict(); else toast.error('Failed to save F&B sheet'); },
  });
  // Silent variant for debounced autosave — no toast, no refetch, so the food
  // sheet persists as you type without interrupting editing or flashing toasts.
  const silentFnbSaveMutation = trpc.fnb.save.useMutation({ onSuccess: noteVersion });
  const { data: existingFnb, refetch: refetchFnb } = trpc.fnb.list.useQuery(
    { runsheetId: sheetId! },
    { enabled: !!sheetId }
  );
  // Guards for the debounced food autosave (declared here so the load effect
  // can arm them): fnbReadyRef gates autosave until the server list has loaded
  // (so we never save an empty list over real data before load); skipNext
  // suppresses the one autosave that would otherwise echo freshly-loaded data
  // straight back to the server.
  const fnbReadyRef = React.useRef(false);
  const skipNextFnbAutosaveRef = React.useRef(false);
  useEffect(() => {
    if (existingFnb) {
      setFnbItems(existingFnb.map((item: any, i: number) => ({ ...item, _tempId: String(i) })));
      fnbReadyRef.current = true;
      skipNextFnbAutosaveRef.current = true;
    }
  }, [existingFnb]);

  async function saveFnb(overrideId?: number, itemsOverride?: FnbItem[]) {
    const id = overrideId ?? sheetId;
    if (!id) return;
    setFnbSaving(true);
    const itemsToSave = itemsOverride ?? fnbItems;
    try {
      await saveFnbMutation.mutateAsync({
        ...versioned(),
        runsheetId: id,
        items: itemsToSave.map((item, i) => ({
          section: item.section,
          course: item.course,
          dishName: item.dishName,
          previousDishName: item.previousDishName ?? null,
          description: item.description,
          qty: item.qty ?? 1,
          dietary: item.dietary,
          serviceTime: item.serviceTime,
          prepNotes: item.prepNotes,
          platingNotes: item.platingNotes,
          staffAssigned: item.staffAssigned,
          sortOrder: i,
          unitPrice: item.unitPrice != null && item.unitPrice !== '' ? Number(item.unitPrice) : null,
        })),
      });
      await refetchFnb();
    } finally {
      setFnbSaving(false);
    }
  }

  // Build the food row from the "add" inputs, or null when nothing's been typed.
  // Service time falls back to the event's start time instead of staying blank.
  function buildPendingFnbItem(): FnbItem | null {
    const name = (fnbCustomMode ? fnbCustomName : newFnbItem.dishName ?? '').trim();
    if (!name) return null;
    const course = fnbCustomMode ? fnbCustomCourse : newFnbItem.course;
    return {
      section: 'foh',
      course,
      dishName: name,
      qty: newFnbItem.qty ?? defaultCovers,
      dietary: newFnbItem.dietary,
      serviceTime: (newFnbItem.serviceTime ?? '').trim() || eventStartTime || undefined,
      staffAssigned: newFnbItem.staffAssigned,
      sortOrder: fnbItems.length,
      _tempId: String(Date.now()),
      ...(course === 'Drinks' && fnbCustomDrinkCat ? { drinkCategory: fnbCustomDrinkCat } : {}),
    } as FnbItem;
  }
  function clearFnbInputs() {
    setNewFnbItem({ section: 'foh', course: 'Canapes', dishName: '', serviceTime: '', dietary: '', staffAssigned: '' });
    setFnbCustomName('');
    setFnbCustomDrinkCat('');
    if (fnbCustomMode) setFnbCustomMode(false);
  }
  function addFnbItem() {
    const item = buildPendingFnbItem();
    if (!item) { setFnbNameMissing(true); fnbCustomNameRef.current?.focus(); return; }
    setFnbNameMissing(false);
    setFnbItems(prev => [...prev, item]);
    clearFnbInputs();
  }
  // A dish typed but not yet added (no tap on "Add") was silently lost on Save.
  // Commit it first and show the row count, so nothing disappears. Returns the
  // items to persist so the save uses them without waiting on a state update.
  function flushPendingFnb(): FnbItem[] {
    const item = buildPendingFnbItem();
    if (!item) return fnbItems;
    const next = [...fnbItems, item];
    setFnbItems(next);
    clearFnbInputs();
    toast.success(`Added “${item.dishName}” before saving`);
    return next;
  }

  function updateFnbItem(idx: number, field: keyof FnbItem, value: any) {
    setFnbItems(prev => prev.map((item, i) => i === idx ? { ...item, [field]: value } : item));
  }

  function removeFnbItem(idx: number) {
    // Deleting a dish used to be instant and silent, one mis-tap from losing a
    // menu line. Keep what was removed and offer Undo (restores it in place).
    const removed = fnbItems[idx];
    setFnbItems(prev => prev.filter((_, i) => i !== idx));
    if (removed) {
      toast(`Removed "${(removed as any).dishName || 'item'}"`, {
        duration: 8000,
        action: { label: 'Undo', onClick: () => setFnbItems(prev => { const next = [...prev]; next.splice(Math.min(idx, next.length), 0, removed); return next; }) },
      });
    }
    setExpandedFnbIdx(null);
  }

  function renameCourse(oldCourse: string, newCourse: string) {
    if (!newCourse.trim()) return;
    setFnbItems(prev => prev.map(item =>
      (item.course ?? 'Other') === oldCourse ? { ...item, course: newCourse } : item
    ));
  }

  function deleteCourse(course: string) {
    if (!confirm(`Remove all items in "${course}"? This cannot be undone.`)) return;
    setFnbItems(prev => prev.filter(item => (item.course ?? 'Other') !== course));
  }

  // Queries
  // No refetch on window focus: the form holds the document while it's being
  // edited, and a focus refetch used to pour the server copy over text that
  // was still being typed (see the load effect below).
  const { data: existing, isLoading: existingLoading, isError: existingError, refetch: refetchExisting } = trpc.runsheets.get.useQuery({ id: sheetId! }, { enabled: !!sheetId, refetchOnWindowFocus: false });

  // Wait for the sheet itself, so a new checklist is named after its real
  // title (it ran before the title loaded, so every list was called "Event
  // Runsheet — Staff Checklist"). The server also corrects lists that got
  // that name.
  const checklistRequestedFor = useRef<number | null>(null);
  useEffect(() => {
    if (!sheetId || checklistInstance || !existing || (existing as any).id !== sheetId) return;
    if (checklistRequestedFor.current === sheetId) return;
    checklistRequestedFor.current = sheetId;
    const sheetTitle = (existing.title ?? "").trim();
    getOrCreateChecklist.mutate({
      runsheetId: sheetId,
      name: sheetTitle ? `${sheetTitle} — Staff Checklist` : 'Staff Checklist',
      // Items added before a new sheet was first saved start its checklist
      // (only used when the sheet has no checklist yet).
      defaultItems: checklistItems.map(i => ({ id: i.id, text: i.text, category: i.category, checked: false })),
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetId, existing]);
  // Coming back to this tab: show ticks staff made on their link meanwhile.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !checklistInstance || getOrCreateChecklist.isPending) return;
      if (unsavedChecklistAdds.current.size > 0 || addChecklistItemsMut.isPending || addPastedChecklistItemsMut.isPending
        || removeChecklistItemMut.isPending || setChecklistImageMut.isPending
        || editChecklistItemMut.isPending || reorderChecklistMut.isPending || renameChecklistMut.isPending || toggleByToken.isPending) return;
      rereadChecklist();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });
  // A runsheet opened from the "My runsheets" list (or a bookmark) has no
  // leadId in the URL but usually has one on the record — resolve the lead
  // from either so the client contact still prefills.
  const effectiveLeadId: number | undefined = leadId ?? (existing as any)?.leadId ?? undefined;
  const { data: lead } = trpc.leads.get.useQuery({ id: effectiveLeadId! }, { enabled: !!effectiveLeadId });
  const { data: leadProposals } = trpc.proposals.byLead.useQuery(
    { leadId: leadId! },
    { enabled: !!leadId }
  );
  const { data: allProposals } = trpc.proposals.list.useQuery(undefined, { enabled: !leadId });
  const { data: linkedProposal } = trpc.proposals.get.useQuery(
    { id: linkedProposalId! },
    { enabled: !!linkedProposalId }
  );
  const { data: proposalDrinks } = trpc.proposals.getDrinks.useQuery(
    { proposalId: linkedProposalId! },
    { enabled: !!linkedProposalId }
  );
  const { data: proposalQuote } = trpc.quote.get.useQuery(
    { proposalId: linkedProposalId! },
    { enabled: !!linkedProposalId }
  );

  // ── Proposal → F&B pull (shared by the PULL button and the "menu changed"
  // banner) ──────────────────────────────────────────────────────────────────
  // Build the F&B rows a pull would add: food from the quote items + the
  // proposal's line items, drinks from the proposal drinks. This is the single
  // source of truth so the button and the banner never drift apart.
  const buildProposalFnbRows = useCallback((startSort: number): FnbItem[] => {
    const qItems: any[] = (proposalQuote as any)?.items ?? [];
    const drinks: any = proposalDrinks;
    const foodRows: FnbItem[] = qItems.map((qi: any, i: number) => ({
      section: 'foh' as const, course: 'Menu',
      dishName: qi.name ?? qi.description ?? 'Menu Item',
      description: qi.description ?? '', qty: Number(qi.qty) || 1,
      dietary: '', serviceTime: '', staffAssigned: '', sortOrder: startSort + i,
      unitPrice: qi.unitPrice != null ? Number(qi.unitPrice) : (qi.priceCents != null ? Number(qi.priceCents) / 100 : null),
      _tempId: `pull-qi-${i}`,
    }));
    const drinkRows: FnbItem[] = [];
    if (drinks?.selectedDrinks) {
      try {
        const arr: string[] = typeof drinks.selectedDrinks === 'string' ? JSON.parse(drinks.selectedDrinks) : drinks.selectedDrinks;
        arr.forEach((name: string, i: number) => {
          drinkRows.push({ section: 'foh', course: 'Drinks', dishName: name, qty: 1, dietary: '', serviceTime: '', staffAssigned: '', sortOrder: startSort + foodRows.length + i, _tempId: `pull-dr-${i}` });
        });
      } catch {}
    }
    if (drinks?.customDrinks) {
      try {
        const arr: any[] = typeof drinks.customDrinks === 'string' ? JSON.parse(drinks.customDrinks) : drinks.customDrinks;
        arr.forEach((d: any, i: number) => {
          drinkRows.push({ section: 'foh', course: 'Drinks', dishName: d.name, description: d.description ?? '', qty: 1, dietary: '', serviceTime: '', staffAssigned: '', sortOrder: startSort + foodRows.length + drinkRows.length + i, _tempId: `pull-cd-${i}` });
        });
      } catch {}
    }
    const liRows: FnbItem[] = [];
    if ((linkedProposal as any)?.lineItems) {
      try {
        const li = JSON.parse((linkedProposal as any).lineItems as string ?? '[]') as any[];
        li.filter((item: any) => item.description).forEach((item: any, i: number) => {
          liRows.push({ section: 'foh', course: 'Menu', dishName: item.description, qty: Number(item.qty) || 1, dietary: '', serviceTime: '', staffAssigned: '', sortOrder: startSort + foodRows.length + drinkRows.length + i, unitPrice: item.unitPrice != null ? Number(item.unitPrice) : null, _tempId: `pull-li-${i}` });
        });
      } catch {}
    }
    return [...foodRows, ...drinkRows, ...liRows];
  }, [proposalQuote, proposalDrinks, linkedProposal]);

  const normDish = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

  // Proposal rows not already on the food sheet (matched by dish name, so a
  // second pull — or the banner — never doubles a dish that's already there).
  const pendingProposalRows = React.useMemo(() => {
    const have = new Set(fnbItems.map(it => normDish(it.dishName)).filter(Boolean));
    return buildProposalFnbRows(0).filter(r => !have.has(normDish(r.dishName)));
  }, [fnbItems, buildProposalFnbRows]);

  // Signature of the missing dishes. When it changes (the proposal's menu
  // changed), a previously dismissed banner comes back.
  const currentMenuSig = React.useMemo(
    () => pendingProposalRows.map(r => normDish(r.dishName)).sort().join('|'),
    [pendingProposalRows],
  );
  const [menuBannerDismissedSig, setMenuBannerDismissedSig] = useState<string | null>(null);
  // Only on an existing sheet with its F&B loaded: a fresh sheet is seeded from
  // the proposal directly, and we don't want a false banner while F&B loads.
  const showMenuPullBanner = !!sheetId && !!linkedProposalId && existingFnb !== undefined
    && pendingProposalRows.length > 0 && menuBannerDismissedSig !== currentMenuSig;

  // Append the missing proposal rows (dedup, don't double). Used by both the
  // banner and the PULL button.
  const pullProposalMenu = () => {
    const rows = pendingProposalRows;
    if (rows.length === 0) { toast('The food sheet already matches the proposal.'); return; }
    setFnbItems(prev => [...prev, ...rows.map((r, i) => ({ ...r, sortOrder: prev.length + i, _tempId: `pull-${Date.now()}-${i}` }))]);
    toast.success(`${rows.length} item${rows.length !== 1 ? 's' : ''} pulled from proposal`);
    setMenuBannerDismissedSig(currentMenuSig);
  };

  const { data: booking } = trpc.bookings.getById.useQuery(
    { id: bookingId! },
    { enabled: !!bookingId && !sheetId }
  );
  // If this booking already has a runsheet, redirect to edit it instead of creating a new one
  const { data: bookingRunsheets } = trpc.runsheets.list.useQuery(
    { bookingId: bookingId! },
    { enabled: !!bookingId && !sheetId }
  );
  // Both redirects below must also check the id param itself. A disabled
  // useQuery still reads the cache, and react-query keys `{ leadId: undefined }`
  // identically to `{}` — so on the plain /runsheet home page the disabled
  // "runsheets for this lead" query picked up the ALL-runsheets result and
  // bounced every visit straight into the first runsheet (as
  // `?id=…&leadId=undefined`). The "My runsheets" list was unreachable.
  useEffect(() => {
    if (!bookingId || sheetId) return;
    if (bookingRunsheets && bookingRunsheets.length > 0) {
      const existingId = bookingRunsheets[0].id;
      // Set state directly so the existing-runsheet query fires immediately —
      // wouter's useLocation only tracks pathname, so navigate() alone won't
      // re-trigger our URL-sync effect when only search params change.
      setSheetId(existingId);
      navigate(`/runsheet?id=${existingId}&bookingId=${bookingId}`, { replace: true });
    }
  }, [bookingRunsheets, sheetId, bookingId]);
  // If this lead already has a runsheet, redirect to edit it instead of creating a new one
  const { data: leadRunsheets } = trpc.runsheets.list.useQuery(
    { leadId: leadId! },
    { enabled: !!leadId && !sheetId }
  );
  useEffect(() => {
    if (!leadId || sheetId) return;
    if (leadRunsheets && leadRunsheets.length > 0) {
      const existingId = leadRunsheets[0].id;
      setSheetId(existingId);
      navigate(`/runsheet?id=${existingId}&leadId=${leadId}`, { replace: true });
    }
  }, [leadRunsheets, sheetId, leadId]);

  // All runsheets (for home screen when no specific runsheet is selected)
  const { data: allRunsheets } = trpc.runsheets.list.useQuery(
    {},
    { enabled: !sheetId && !leadId && !bookingId && !isNewMode }
  );
  // Delete from "My runsheets". The server removes the sheet's rows, food,
  // checklists and staff links with it.
  const [confirmDeleteRsId, setConfirmDeleteRsId] = useState<number | null>(null);
  const deleteRunsheetMutation = trpc.runsheets.delete.useMutation({
    onSuccess: () => { setConfirmDeleteRsId(null); utils.runsheets.list.invalidate(); toast.success("Runsheet deleted"); },
    onError: (e) => toast.error(e.message || "Couldn't delete the runsheet"),
  });

  // Effective booking ID — from URL param, or from the loaded runsheet record
  const effectiveBookingId: number | undefined = bookingId ?? (existing as any)?.bookingId ?? undefined;

  // ── How this event is billed ──────────────────────────────────────────────
  // These are TERMS (how the event is charged), stored on the booking and
  // printed on the BEO for floor staff. They are deliberately separate from the
  // Payments board statuses, which track whether the money has arrived — the
  // two were conflated, so marking drinks "Invoiced" made the BEO stop saying
  // the bar was meant to be settled on the night.
  const { data: billingBooking, isFetching: billingBookingFetching } = trpc.bookings.getById.useQuery(
    { id: effectiveBookingId! },
    { enabled: !!effectiveBookingId },
  );
  // Payments already recorded toward this event's bill (not the deposit, not
  // drinks invoices) come off the balance to collect — same as the BEO.
  const { data: paymentSummary } = trpc.payments.summary.useQuery(
    { bookingId: effectiveBookingId! },
    { enabled: !!effectiveBookingId },
  );
  const paidToDate = paymentSummary?.paidTowardEventBill ?? 0;
  // The booking the money figures read from. \`booking\` only loads while a
  // new sheet is being created (it pre-fills the form), so on a saved sheet
  // the balance used to ignore the booking total, minimum spend and deposit
  // — and disagree with the BEO, which always reads the booking.
  const moneyBooking: any = booking ?? billingBooking;
  const utilsBilling = trpc.useUtils();
  const updateBillingTerms = trpc.bookings.update.useMutation({
    onSuccess: () => {
      // Stream statuses and minimum spend drive the Payments board and money
      // tiles, not just this event — refresh them all.
      invalidateMoney(utilsBilling);
      setPreviewNonce(n => n + 1); // BEO preview reflects the change immediately
    },
    onError: () => toast.error("Couldn't save the billing terms"),
  });
  const setBillingTerm = (patch: Record<string, unknown>) => {
    if (!effectiveBookingId) return;
    updateBillingTerms.mutate({ id: effectiveBookingId, ...patch } as any);
  };
  // Guest count (pax) lives on the booking — the BEO PDF, the dashboard,
  // Payments and proposals all read it there. The builder also saves it on the
  // runsheet, but the BEO reads the BOOKING first, so a pax change made only on
  // the runsheet never reached the PDF. Mirror a typed change onto the booking
  // too. Driven from the input's onChange (not a state effect) so hydration and
  // the lead-prefill, which call setGuestCount directly, never write back and
  // can't clobber a value set elsewhere.
  const syncGuestCount = trpc.bookings.update.useMutation({
    onSuccess: () => {
      invalidateMoney(utilsBilling); // pax feeds food totals and the money tiles
      setPreviewNonce(n => n + 1); // BEO preview reflects the new pax immediately
    },
    onError: () => toast.error("Couldn't sync the guest count to the event"),
  });
  const guestCountSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // True from a keystroke until its debounced write to the event has been
  // decided, so the "numbers don't match" notice below never flashes up while
  // a change the user just typed is still on its way to the event.
  const [guestSyncPending, setGuestSyncPending] = useState(false);
  const handleGuestCountChange = (v: string) => {
    setGuestCount(v);
    if (!effectiveBookingId) return;
    setGuestSyncPending(true);
    if (guestCountSyncTimer.current) clearTimeout(guestCountSyncTimer.current);
    guestCountSyncTimer.current = setTimeout(() => {
      setGuestSyncPending(false);
      const n = Number(v);
      // Only push a real number; an empty field must not null the booking's pax.
      if (!v.trim() || !Number.isFinite(n) || n < 0) return;
      if (moneyBooking && Number(moneyBooking.guestCount ?? NaN) === n) return;
      syncGuestCount.mutate({ id: effectiveBookingId, guestCount: n, ...ownSheetEditor() } as any);
    }, 800);
  };
  // Floor plans
  const { data: floorPlansList } = trpc.floorPlans.list.useQuery(
    {},
    // Always loaded: the Table Plan picker needs it, and it used to say "No
    // floor plans yet" until you happened to scroll to that section.
    {}
  );
  const { data: linkedFloorPlan } = trpc.floorPlans.get.useQuery(
    { id: linkedFloorPlanId! },
    { enabled: !!linkedFloorPlanId }
  );
  // Staff portal links
  const { data: staffLinks, refetch: refetchStaffLinks } = trpc.staffPortal.listLinks.useQuery(
    { runsheetId: sheetId! },
    { enabled: !!sheetId }
  );
  // "Send to Now Book It" sends through the new Now Book It connection, so it
  // shows only while that sends for real (owner only).
  const canManageNbi = !authLoading && !!user && !isStaff && !isTeamMember;
  const { data: nbiConnection } = trpc.nbi.getConnection.useQuery(undefined, {
    enabled: canManageNbi, retry: false, staleTime: 60_000,
  });
  const nbiSendsForReal = canManageNbi && nbiConnection?.mode === "live";
  const pushRunsheetToNbi = trpc.bookings.pushToNbi.useMutation({
    // Nothing went out (the event has finished, say): no tick.
    onSuccess: (data) => data.sent
      ? toast.success(data.message || "Sent to Now Book It.")
      : toast.info(data.message || "Nothing was sent to Now Book It."),
    onError: (err) => toast.error(err.message || "Couldn't send to Now Book It. Try again."),
  });
  const createStaffLinkMutation = trpc.staffPortal.createLink.useMutation({
    onSuccess: () => { toast.success('Staff link created'); refetchStaffLinks(); setCreatingStaffLink(false); setNewStaffLinkLabel('Staff Link'); },
    onError: () => toast.error('Failed to create staff link'),
  });
  const deleteStaffLinkMutation = trpc.staffPortal.deleteLink.useMutation({
    onSuccess: () => { toast.success('Link deleted'); refetchStaffLinks(); },
    onError: () => toast.error('Failed to delete link'),
  });
  // ── Wedding Checklist — couple-facing share link ──────────────────────
  const { data: weddingChecklist, refetch: refetchWeddingChecklist } = trpc.weddingChecklist.getForRunsheet.useQuery(
    { runsheetId: sheetId! },
    { enabled: !!sheetId }
  );
  const createWeddingChecklistMutation = trpc.weddingChecklist.createLink.useMutation({
    onSuccess: () => { toast.success('Wedding checklist link created'); refetchWeddingChecklist(); },
    onError: () => toast.error('Failed to create link'),
  });
  const deleteWeddingChecklistMutation = trpc.weddingChecklist.deleteLink.useMutation({
    onSuccess: () => { toast.success('Link deleted'); refetchWeddingChecklist(); },
    onError: () => toast.error('Failed to delete link'),
  });
  // Used by the per-link "Email staff briefing" button — sends the runsheet
  // share link plus the freshly rendered staff PDF via the operator's SMTP.
  const emailSendMutation = trpc.email.send.useMutation();
  // ── Staff email distribution list (saved on venueSettings.staffEmails) ──
  const staffEmailsQuery = trpc.staffEmails.list.useQuery();
  const [bulkStaffPaste, setBulkStaffPaste] = useState("");
  const [showBulkStaffPaste, setShowBulkStaffPaste] = useState(false);
  const addBulkStaffMutation = trpc.staffEmails.addBulk.useMutation({
    onSuccess: (res) => {
      const added = res.added.length;
      const parts: string[] = [];
      if (added > 0) parts.push(`Added ${added} staff`);
      if (res.skippedDuplicates > 0) parts.push(`${res.skippedDuplicates} duplicate${res.skippedDuplicates !== 1 ? 's' : ''} skipped`);
      if (added === 0 && res.skippedDuplicates === 0) parts.push('No valid emails found');
      (added > 0 ? toast.success : toast.warning)(parts.join(' · '));
      setBulkStaffPaste("");
      setShowBulkStaffPaste(false);
      staffEmailsQuery.refetch();
    },
    onError: () => toast.error('Failed to add emails'),
  });
  const addStaffEmailMutation = trpc.staffEmails.add.useMutation({
    onSuccess: () => { staffEmailsQuery.refetch(); setNewStaffName(""); setNewStaffEmail(""); },
    onError: (e) => toast.error(e.message ?? 'Failed to add staff email'),
  });
  const removeStaffEmailMutation = trpc.staffEmails.remove.useMutation({
    onSuccess: () => staffEmailsQuery.refetch(),
  });
  // Which staff link the user is currently emailing (drives the modal).
  const [emailingLink, setEmailingLink] = useState<{ id: number; token: string; label: string } | null>(null);

  // Escape closes each pop-up through RsDialog (Radix), calling the same
  // setter as the pop-up's own close button.
  // Which saved emails are ticked, plus a free-text field for ad-hoc adds.
  const [selectedStaffIds, setSelectedStaffIds] = useState<Set<string>>(new Set());
  const [extraEmails, setExtraEmails] = useState("");
  // Which saved email signature to send the briefing under ("" = none).
  const [staffSigId, setStaffSigId] = useState<string>("");
  const [newStaffName, setNewStaffName] = useState("");
  const [newStaffEmail, setNewStaffEmail] = useState("");
  const [sendingStaffEmail, setSendingStaffEmail] = useState(false);
  // ── Runsheet attachments (PDFs shown on the live staff link) ──
  const addAttachmentMutation = trpc.runsheets.addAttachment.useMutation({
    onSuccess: () => utils.runsheets.get.invalidate({ id: sheetId! }),
    onError: (e) => toast.error(e.message ?? 'Upload failed'),
  });
  const removeAttachmentMutation = trpc.runsheets.removeAttachment.useMutation({
    onSuccess: () => utils.runsheets.get.invalidate({ id: sheetId! }),
  });
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const handleAttachmentUpload = async (file: File) => {
    if (!sheetId) { toast.error('Save the runsheet first'); return; }
    if (file.type !== 'application/pdf') { toast.error('PDFs only'); return; }
    if (file.size > 10 * 1024 * 1024) { toast.error('Max 10MB'); return; }
    setUploadingAttachment(true);
    const tId = toast.loading(`Uploading ${file.name}...`);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/upload-pdf', { method: 'POST', body: fd, credentials: 'include' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Upload failed' }));
        throw new Error(err.error || 'Upload failed');
      }
      const { url, name, size, contentType } = await res.json();
      await addAttachmentMutation.mutateAsync({ runsheetId: sheetId, url, name, size, contentType });
      toast.success(`${name} attached`, { id: tId });
    } catch (err: any) {
      toast.error(err?.message || 'Upload failed', { id: tId });
    } finally {
      setUploadingAttachment(false);
      if (attachmentInputRef.current) attachmentInputRef.current.value = '';
    }
  };
  // AI F&B parse mutation
  const parseFnbMutation = trpc.menuCatalog.parseFnbText.useMutation({
    onSuccess: (data: any) => {
      setFnbParsedItems((data.fnbItems ?? []).map((it: any, i: number) => ({ ...it, _editId: String(i), _selected: true })));
      setFnbParsedLoading(false);
      if (!data.success) toast.error('AI could not parse all items — review carefully');
    },
    onError: (err: any) => { toast.error(err?.message || 'Failed to parse F&B text'); setFnbParsedLoading(false); },
  });
  function runFnbParse() {
    if (!fnbPasteText.trim()) { toast.error('Paste some text first'); return; }
    setFnbParsedLoading(true);
    setFnbParsedItems([]);
    parseFnbMutation.mutate({ text: fnbPasteText, eventType: eventType || undefined, guestCount: guestCount ? Number(guestCount) : undefined });
  }
  function applyFnbParsed() {
    const toAdd: FnbItem[] = fnbParsedItems
      .filter((it: any) => it._selected)
      .map((it: any, i: number) => ({
        section: 'foh' as const,
        course: it.course ?? 'Other',
        dishName: it.dishName ?? it.name ?? '',
        description: it.description ?? '',
        qty: Number(it.qty) || 1,
        dietary: it.dietary ?? '',
        serviceTime: it.serviceTime ?? '',
        prepNotes: it.prepNotes ?? '',
        staffAssigned: '',
        // Carry the AI-parsed price through so a pasted menu (food OR drinks)
        // lands WITH prices that feed the running total — previously the parser
        // read the price but applyFnbParsed dropped it, so every item came in
        // unpriced. Drinks parse as course "Drinks"; the bar/beverage package
        // (a separate section) is untouched.
        unitPrice: it.price != null && it.price !== '' && Number(it.price) > 0 ? Number(it.price) : null,
        sortOrder: fnbItems.length + i,
        _tempId: `ai-fnb-${Date.now()}-${i}`,
      }));
    if (toAdd.length === 0) { toast.error('No items selected'); return; }
    setFnbItems(prev => [...prev, ...toAdd]);
    toast.success(`${toAdd.length} item${toAdd.length !== 1 ? 's' : ''} added to F&B sheet`);
    setShowFnbPaste(false);
    setFnbPasteText('');
    setFnbParsedItems([]);
  }
  // Which sheet the form was last filled from, and a live view of unsaved
  // channels for the load effect (it can't read state from a later render).
  const hydratedSheetRef = useRef<number | null>(null);
  const dirtyRef = useRef(dirtyChannels);
  dirtyRef.current = dirtyChannels;
  useEffect(() => {
    if (existing) {
      // Fill the form from the server the first time this sheet loads. A
      // later copy (an attachment added, "Save now") is only applied when
      // nothing is waiting to save — otherwise it would overwrite what's being
      // typed with the older server version.
      const firstLoad = hydratedSheetRef.current !== (existing as any).id;
      if (!firstLoad && (dirtyRef.current.size > 0 || coreSavingRef.current)) return;
      hydratedSheetRef.current = (existing as any).id;
      versionRef.current = (existing as any).version ?? 0;
      setTitle(existing.title);
      setEventDate(eventDayKey(existing.eventDate, DEFAULT_VENUE_TZ));
      setVenueName(existing.venueName ?? "");
      setSpaceName(existing.spaceName ?? "");
      setGuestCount(existing.guestCount ? String(existing.guestCount) : "");
      setEventType(existing.eventType ?? "");
      setNotes(existing.notes ?? "");
      setDietaries((existing.dietaries as Dietary[]) ?? []);
      setVenueSetup(existing.venueSetup ?? "");
      setSetupSummary((existing as any).setupSummary ?? "");
      setFooterText(existing.footerText ?? "");
      setKitchenNotes((existing as any).kitchenNotes ?? "");
      setLinkedProposalId((existing as any).proposalId ?? undefined);
      setLinkedFloorPlanId((existing as any).floorPlanId ?? undefined);
      setItems((existing.items ?? []).map((item: any, i: number) => ({ ...item, _tempId: String(i) })));
      // Normalise cost rows to the editor's shape. A row missing _id or label
      // (written by another path, or an older shape using name/price) used to
      // make every autosave of the sheet fail validation — notes and all.
      if ((existing as any).costItems) setCostItems(((existing as any).costItems as any[]).map((ci, i): CostItem => ({
        ...ci,
        _id: ci._id || `ci-${Date.now()}-${i}`,
        label: String(ci.label ?? ci.name ?? ''),
        qty: Number(ci.qty ?? 1) || 0,
        unitPrice: Number(ci.unitPrice ?? ci.price ?? 0) || 0,
        category: ci.category ?? '',
      })));
      setGstInclusive((existing as any).gstInclusive ?? false);
      setPaymentNotes((existing as any).paymentNotes ?? "");
      setPaymentInstructions((existing as any).paymentInstructions ?? "");
      const cols = (existing as any).fnbColumns;
      if (cols) {
        if (cols.dietary !== undefined) setShowDietaryCol(cols.dietary);
        if (cols.serviceTime !== undefined) setShowTimeCol(cols.serviceTime);
        if (cols.staff !== undefined) setShowStaffCol(cols.staff);
        if (cols.notes !== undefined) setShowPrepPlatingCol(cols.notes);
        if (cols.qty !== undefined) setShowQtyCol(cols.qty);
        if (cols.price !== undefined) setShowPriceCol(cols.price);
      }
      setVenueArea((existing as any).venueArea ?? "");
      setEventStartTime((existing as any).eventStartTime ?? "");
      setEventEndTime((existing as any).eventEndTime ?? "");
      // Null means "never edited here" — leave whatever the lead/booking
      // prefill supplied rather than blanking it.
      if ((existing as any).contactName != null) setContactName((existing as any).contactName);
      if ((existing as any).contactEmail != null) setContactEmail((existing as any).contactEmail);
      if ((existing as any).contactPhone != null) setContactPhone((existing as any).contactPhone);
      const dd = (existing as any).drinksData;
      if (dd) {
        if (dd.barOption) setRsBarOption(dd.barOption);
        if (dd.tabAmount) setRsTabAmount(String(dd.tabAmount));
        if (dd.selectedDrinks) setRsSelectedDrinks(dd.selectedDrinks);
        if (dd.customDrinks) setRsCustomDrinks(dd.customDrinks);
        if (dd.barNotes) setRsBarNotes(dd.barNotes);
        if (dd.drinkTypes) setRsDrinkTypes(dd.drinkTypes);
        if (dd.drinkPrices) setRsDrinkPrices(dd.drinkPrices);
        if (dd.showDrinkPrices !== undefined) setShowDrinkPrices(dd.showDrinkPrices);
      }
      // Everything above is SERVER data being poured into local state. The
      // autosave effects can't tell that apart from a user edit, so without
      // this they'd all mark themselves dirty and write the data straight back
      // — the header would flash "Save now" on every page load and every
      // refetch, and (now that saves are versioned) a page that only received
      // someone else's changes would save them back as its own and give that
      // person a false "changed somewhere else". Cleared by the effect just
      // before the render guards below, which runs after every autosave effect
      // in the commit that shows this data. (A timer used to clear it, but the
      // timer could fire before that commit, so the echo still happened.)
      hydratingRef.current = true;
      setHydrationTick(n => n + 1);
    }
  }, [existing]);

  // Pre-fill from lead
  const { data: spacesForPrefill } = trpc.spaces.list.useQuery(undefined, { enabled: !!leadId });
  useEffect(() => {
    if (!lead) return;
    // Prefill contact info from the lead unless this runsheet has its own
    // saved value (an edit made in the builder must survive a reload).
    const ex = (existing ?? {}) as any;
    if (!sheetId || ex.contactName == null) setContactName(`${lead.firstName} ${lead.lastName ?? ""}`.trim());
    if (!sheetId || ex.contactEmail == null) setContactEmail(lead.email ?? "");
    if (!sheetId || ex.contactPhone == null) setContactPhone(lead.phone ?? "");
    // Only seed main fields if we're creating fresh (no existing runsheet)
    if (!sheetId) {
      setTitle(`${lead.firstName} ${lead.lastName ?? ""} — ${lead.eventType ?? "Event"}`);
      setEventDate(eventDayKey(lead.eventDate, DEFAULT_VENUE_TZ));
      setGuestCount(lead.guestCount ? String(lead.guestCount) : "");
      setEventType(lead.eventType ?? "");
      // Map spaceId → space name so the venue/space dropdown is pre-selected
      if ((lead as any).spaceId && spacesForPrefill) {
        const sp = spacesForPrefill.find((s: any) => s.id === (lead as any).spaceId);
        if (sp?.name) setSpaceName(sp.name);
      }
      // Seed notes from the enquiry message + internal notes. Both are plain
      // text (the message comes from the public form), so escape them —
      // notes are rich HTML.
      const msgParts = [lead.message, (lead as any).internalNotes].filter(Boolean).map(textToHtml);
      if (msgParts.length) setNotes(msgParts.join("<br><br>"));
    }
  }, [lead, sheetId, spacesForPrefill, existing]);

  // Auto-populate from linked proposal
  useEffect(() => {
    if (linkedProposal && !sheetId) {
      if (linkedProposal.eventDate) setEventDate(eventDayKey(linkedProposal.eventDate, DEFAULT_VENUE_TZ));
      if (linkedProposal.guestCount) setGuestCount(String(linkedProposal.guestCount));
      if (linkedProposal.spaceName) setSpaceName(linkedProposal.spaceName);
    }
  }, [linkedProposal, sheetId]);

  // Auto-populate from booking
  useEffect(() => {
    if (booking && !sheetId) {
      setTitle(`${booking.firstName} ${booking.lastName ?? ''} — ${booking.eventType ?? 'Event'}`.trim());
      setEventDate(eventDayKey(booking.eventDate, DEFAULT_VENUE_TZ));
      setGuestCount(booking.guestCount ? String(booking.guestCount) : "");
      setEventType(booking.eventType ?? "");
      setContactName(`${booking.firstName} ${booking.lastName ?? ""}`.trim());
      setContactEmail(booking.email ?? "");
      if (booking.spaceName) setSpaceName(booking.spaceName);
    }
  }, [booking, sheetId]);

  // Booking-only fallback for an EXISTING runsheet's contact fields (opened
  // from "My Runsheets" or Event Detail, not the fresh-from-booking path
  // above). A runsheet linked only by bookingId (no leadId) has no lead to
  // pull from, and predates the contactName/contactEmail/contactPhone
  // columns for any runsheet created before this change — without this,
  // those always showed blank instead of the booking's own contact. Reuses
  // `billingBooking` (keyed off effectiveBookingId, not gated on !sheetId)
  // rather than adding another query.
  useEffect(() => {
    if (!sheetId || effectiveLeadId || !billingBooking) return;
    const ex = (existing ?? {}) as any;
    if (ex.contactName == null) setContactName(`${billingBooking.firstName} ${billingBooking.lastName ?? ""}`.trim());
    if (ex.contactEmail == null) setContactEmail(billingBooking.email ?? "");
  }, [sheetId, effectiveLeadId, billingBooking, existing]);

  // Auto-populate F&B from proposal quote items
  const proposalFnbSeeded = React.useRef(false);
  useEffect(() => {
    if (proposalFnbSeeded.current || sheetId) return;
    const qItems: any[] = (proposalQuote as any)?.items ?? [];
    const drinks: any = proposalDrinks;
    if (qItems.length === 0 && !drinks) return;
    proposalFnbSeeded.current = true;
    const foodRows: FnbItem[] = qItems.map((qi: any, i: number) => ({
      section: 'foh' as const,
      course: 'Menu',
      dishName: qi.name ?? qi.description ?? 'Menu Item',
      description: qi.description ?? '',
      qty: Number(qi.qty) || 1,
      dietary: '',
      serviceTime: '',
      staffAssigned: '',
      sortOrder: i,
      _tempId: `prop-qi-${i}`,
    }));
    const drinkRows: FnbItem[] = [];
    if (drinks?.selectedDrinks) {
      try {
        const arr: string[] = typeof drinks.selectedDrinks === 'string' ? JSON.parse(drinks.selectedDrinks) : drinks.selectedDrinks;
        arr.forEach((name: string, i: number) => {
          drinkRows.push({ section: 'foh', course: 'Drinks', dishName: name, qty: 1, dietary: '', serviceTime: '', staffAssigned: '', sortOrder: foodRows.length + i, _tempId: `prop-dr-${i}` });
        });
      } catch {}
    }
    const all = [...foodRows, ...drinkRows];
    if (all.length > 0) {
      setFnbItems(all);
      toast.success(`${all.length} item${all.length !== 1 ? 's' : ''} auto-populated from proposal`);
    }
  }, [proposalQuote, proposalDrinks, sheetId]);

  function seedDefaultItems(type: string) {
    const t = type.toLowerCase();
    const base: Item[] = [];
    if (t.includes("wedding") || t.includes("reception")) {
      base.push(
        { time: "14:00", duration: 0, title: "Venue setup & decoration", category: "setup", sortOrder: 0, _tempId: "s0" },
        { time: "15:00", duration: 0, title: "Staff briefing", category: "setup", sortOrder: 1, _tempId: "s1" },
        { time: "16:00", duration: 0, title: "Guest arrival & welcome drinks", category: "beverage", sortOrder: 2, _tempId: "s2" },
        { time: "16:30", duration: 0, title: "Ceremony", category: "entertainment", sortOrder: 3, _tempId: "s3" },
        { time: "17:30", duration: 0, title: "Cocktail hour", category: "beverage", sortOrder: 4, _tempId: "s4" },
        { time: "18:30", duration: 0, title: "Guests seated for dinner", category: "guest", sortOrder: 5, _tempId: "s5" },
        { time: "18:45", duration: 0, title: "Entrée service", category: "food", sortOrder: 6, _tempId: "s6" },
        { time: "19:45", duration: 0, title: "Speeches", category: "speech", sortOrder: 7, _tempId: "s7" },
        { time: "20:15", duration: 0, title: "Main course service", category: "food", sortOrder: 8, _tempId: "s8" },
        { time: "21:15", duration: 0, title: "Cake cutting", category: "entertainment", sortOrder: 9, _tempId: "s9" },
        { time: "21:45", duration: 0, title: "Dancing & bar service", category: "entertainment", sortOrder: 10, _tempId: "s10" },
        { time: "23:00", duration: 0, title: "Last drinks & farewell", category: "guest", sortOrder: 11, _tempId: "s11" },
        { time: "23:30", duration: 0, title: "Packdown & cleanup", category: "packdown", sortOrder: 12, _tempId: "s12" },
      );
    } else if (t.includes("birthday") || t.includes("party")) {
      base.push(
        { time: "17:00", duration: 0, title: "Venue setup", category: "setup", sortOrder: 0, _tempId: "s0" },
        { time: "18:00", duration: 0, title: "Guest arrival & welcome drinks", category: "beverage", sortOrder: 1, _tempId: "s1" },
        { time: "18:30", duration: 0, title: "Cocktail hour & canapes", category: "food", sortOrder: 2, _tempId: "s2" },
        { time: "20:00", duration: 0, title: "Dinner service", category: "food", sortOrder: 3, _tempId: "s3" },
        { time: "21:00", duration: 0, title: "Cake & birthday speech", category: "speech", sortOrder: 4, _tempId: "s4" },
        { time: "21:15", duration: 0, title: "Dancing & bar service", category: "entertainment", sortOrder: 5, _tempId: "s5" },
        { time: "23:00", duration: 0, title: "Last drinks & farewell", category: "guest", sortOrder: 6, _tempId: "s6" },
        { time: "23:30", duration: 0, title: "Packdown", category: "packdown", sortOrder: 7, _tempId: "s7" },
      );
    } else if (t.includes("corporate") || t.includes("conference") || t.includes("meeting")) {
      base.push(
        { time: "07:30", duration: 0, title: "Venue setup & AV check", category: "setup", sortOrder: 0, _tempId: "s0" },
        { time: "08:30", duration: 0, title: "Guest registration & coffee", category: "guest", sortOrder: 1, _tempId: "s1" },
        { time: "09:00", duration: 0, title: "Morning session", category: "entertainment", sortOrder: 2, _tempId: "s2" },
        { time: "11:00", duration: 0, title: "Morning tea", category: "food", sortOrder: 3, _tempId: "s3" },
        { time: "11:30", duration: 0, title: "Afternoon session", category: "entertainment", sortOrder: 4, _tempId: "s4" },
        { time: "13:00", duration: 0, title: "Lunch service", category: "food", sortOrder: 5, _tempId: "s5" },
        { time: "14:00", duration: 0, title: "Post-lunch session", category: "entertainment", sortOrder: 6, _tempId: "s6" },
        { time: "16:00", duration: 0, title: "Afternoon tea", category: "food", sortOrder: 7, _tempId: "s7" },
        { time: "16:30", duration: 0, title: "Networking drinks", category: "beverage", sortOrder: 8, _tempId: "s8" },
        { time: "17:30", duration: 0, title: "Packdown", category: "packdown", sortOrder: 9, _tempId: "s9" },
      );
    } else {
      base.push(
        { time: "16:00", duration: 0, title: "Venue setup", category: "setup", sortOrder: 0, _tempId: "s0" },
        { time: "17:00", duration: 0, title: "Guest arrival", category: "guest", sortOrder: 1, _tempId: "s1" },
        { time: "17:30", duration: 0, title: "Main event", category: "entertainment", sortOrder: 2, _tempId: "s2" },
        { time: "19:00", duration: 0, title: "Dinner service", category: "food", sortOrder: 3, _tempId: "s3" },
        { time: "20:00", duration: 0, title: "Bar service", category: "beverage", sortOrder: 4, _tempId: "s4" },
        { time: "21:00", duration: 0, title: "Farewell & packdown", category: "packdown", sortOrder: 5, _tempId: "s5" },
      );
    }
    setItems(base);
  }

  const utils = trpc.useUtils();
  const createMutation = trpc.runsheets.create.useMutation({
    onSuccess: (data) => {
      setSheetId(data.id);
      utils.runsheets.list.invalidate();
      toast.success("Runsheet created!");
      const qs = [`id=${data.id}`, bookingId ? `bookingId=${bookingId}` : ''].filter(Boolean).join('&');
      navigate(`/runsheet?${qs}`, { replace: true });
    },
    onError: () => toast.error("Failed to save runsheet"),
  });
  const updateMutation = trpc.runsheets.update.useMutation({
    onSuccess: (r) => { noteVersion(r); utils.runsheets.get.invalidate({ id: sheetId! }); toast.success("Saved!"); },
    onError: (e) => { if (isConflict(e)) openConflict(); else toast.error("Failed to save"); },
  });
  // Autosave. On failure the calling channel stays dirty (we simply never mark
  // it clean) so the change isn't silently lost behind a "saved" indicator.
  const silentUpdateMutation = trpc.runsheets.update.useMutation({
    onSuccess: noteVersion,
    onError: (e) => { if (isConflict(e)) openConflict(); else toast.error("Auto-save failed — click Save now"); },
  });

  // Notice someone else's save without waiting to collide with it: when
  // nothing here is waiting to save, just show their latest; otherwise ask.
  const { data: versionInfo } = trpc.runsheets.versionCheck.useQuery(
    { id: sheetId!, editorId: editorIdRef.current },
    { enabled: !!sheetId && !!existing, refetchInterval: 20_000, refetchOnWindowFocus: true },
  );
  useEffect(() => {
    if (!versionInfo || versionInfo.mine || versionRef.current == null || conflictRef.current) return;
    if (versionInfo.version <= versionRef.current) return;
    if (dirtyRef.current.size === 0 && !coreSavingRef.current) { void refetchExisting(); void refetchFnb(); }
    else openConflict();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versionInfo]);
  // No refetch after adding or deleting a row: the new row's id is written
  // back by persistTimelineItems and a deleted row is already gone locally. A
  // refetch here raced with typing and reverted it.
  const addItemMutation = trpc.runsheets.addItem.useMutation({
    onError: () => toast.error("Failed to add item"),
  });
  const updateItemMutation = trpc.runsheets.updateItem.useMutation({
    onError: () => toast.error("Failed to update item"),
  });
  const deleteItemMutation = trpc.runsheets.deleteItem.useMutation({
    onError: () => toast.error("Failed to delete item"),
  });

  // Auto-save F&B column visibility whenever it changes (only after initial load)
  const fnbColsInitialized = React.useRef(false);
  useEffect(() => {
    if (!fnbColsInitialized.current) { fnbColsInitialized.current = true; return; }
    if (!sheetId || hydratingRef.current) return;
    markDirty('columns');
    if (conflictRef.current) return;
    silentUpdateMutation.mutate({
      ...versioned(),
      id: sheetId,
      fnbColumns: { dietary: showDietaryCol, serviceTime: showTimeCol, staff: showStaffCol, notes: showPrepPlatingCol, qty: showQtyCol, price: showPriceCol },
    } as any, { onSuccess: () => markClean('columns') });
  }, [showDietaryCol, showTimeCol, showStaffCol, showPrepPlatingCol, showQtyCol, showPriceCol]);

  // Auto-save dietaries (debounced) so they persist without requiring an explicit Save click.
  // Without this, dietaries added in the builder never make it to the live/staff link.
  const dietariesInitialized = React.useRef(false);
  useEffect(() => {
    if (!dietariesInitialized.current) { dietariesInitialized.current = true; return; }
    if (!sheetId || hydratingRef.current) return;
    markDirty('dietaries');
    const t = setTimeout(() => {
      if (conflictRef.current) return;
      silentUpdateMutation.mutate({
        ...versioned(),
        id: sheetId,
        dietaries: dietaries,
      } as any, { onSuccess: () => markClean('dietaries') });
    }, 600);
    return () => clearTimeout(t);
  }, [dietaries, sheetId]);

  // Auto-save notes / drinks / payment notes / event header fields (debounced).
  // Means the user no longer has to remember to click Save after every tweak —
  // changes hit the server within ~1s and are reflected on the staff/live link.
  const autosaveInitialized = React.useRef(false);
  useEffect(() => {
    if (!autosaveInitialized.current) { autosaveInitialized.current = true; return; }
    if (isStaff) return;
    if (!sheetId || hydratingRef.current) return;
    markDirty('doc');
    const t = setTimeout(() => {
      if (conflictRef.current) return;
      silentUpdateMutation.mutate({
        ...versioned(),
        id: sheetId,
        // Use `|| null` (not undefined) so CLEARING a field persists — undefined
        // is dropped from the payload and the server keeps the old value, which
        // made deleted notes/setup/footer reappear on reload.
        notes: notes || null,
        footerText: footerText || null,
        kitchenNotes: kitchenNotes || null,
        paymentNotes: paymentNotes || null,
        paymentInstructions: paymentInstructions || null,
        spaceName: spaceName || null,
        venueArea: venueArea || null,
        eventStartTime: eventStartTime || null,
        eventEndTime: eventEndTime || null,
        contactName: contactName || null,
        contactEmail: contactEmail || null,
        contactPhone: contactPhone || null,
        guestCount: guestCount ? Number(guestCount) : undefined,
        eventType: eventType || null,
        venueSetup: venueSetup || null,
        setupSummary: setupSummary || null,
        gstInclusive,
        // Costs + linked proposal/floor plan were only persisted on an
        // explicit Save (and costs not at all on a new sheet) — edit-and-leave
        // silently dropped them. Autosave them like every other field.
        costItems: costItems.length ? costItems : null,
        proposalId: linkedProposalId,
        floorPlanId: linkedFloorPlanId ?? null,
        drinksData: { barOption: rsBarOption, tabAmount: rsTabAmount ? parseFloat(rsTabAmount) : undefined, selectedDrinks: rsSelectedDrinks, customDrinks: rsCustomDrinks, barNotes: rsBarNotes || undefined, drinkTypes: rsDrinkTypes, drinkPrices: rsDrinkPrices, showDrinkPrices },
      } as any, { onSuccess: () => markClean('doc') });
    }, 1000);
    return () => clearTimeout(t);
  }, [sheetId, notes, footerText, kitchenNotes, paymentNotes, paymentInstructions, spaceName, venueArea, eventStartTime, eventEndTime, contactName, contactEmail, contactPhone, guestCount, eventType, venueSetup, setupSummary, gstInclusive, costItems, linkedProposalId, linkedFloorPlanId, rsBarOption, rsBarNotes, rsTabAmount, rsSelectedDrinks, rsCustomDrinks, rsDrinkTypes, rsDrinkPrices, showDrinkPrices]);

  // Auto-save FOOD items (debounced) — silent (no toast, no refetch) so it
  // doesn't interrupt typing. Gated on fnbReadyRef so we never persist an empty
  // list before the server data has loaded.
  useEffect(() => {
    if (isStaff) return;
    if (!sheetId || !fnbReadyRef.current) return;
    if (skipNextFnbAutosaveRef.current) { skipNextFnbAutosaveRef.current = false; return; }
    markDirty('food');
    const t = setTimeout(() => {
      if (conflictRef.current) return;
      silentFnbSaveMutation.mutate({
        ...versioned(),
        runsheetId: sheetId,
        items: fnbItems.map((item, i) => ({
          section: item.section,
          course: item.course,
          dishName: item.dishName,
          previousDishName: item.previousDishName ?? null,
          description: item.description,
          qty: item.qty ?? 1,
          dietary: item.dietary,
          serviceTime: item.serviceTime,
          prepNotes: item.prepNotes,
          platingNotes: item.platingNotes,
          staffAssigned: item.staffAssigned,
          sortOrder: i,
          unitPrice: item.unitPrice != null && (item.unitPrice as any) !== '' ? Number(item.unitPrice) : null,
        })),
      }, { onSuccess: () => markClean('food'), onError: (e) => { if (isConflict(e)) openConflict(); else toast.error("Auto-save failed — click Save now"); } });
    }, 1200);
    return () => clearTimeout(t);
  }, [fnbItems, sheetId]);

  // Auto-save the event identity + the run-of-day timeline ('core' channel).
  // Timeline rows can't go in the field autosave above because each row is its
  // own add/update call, so they get their own debounce here. Runs a little
  // slower than the field autosave — it's a chattier write.
  const coreAutosaveInitialized = React.useRef(false);
  const coreSavingRef = React.useRef(false);
  // Set when an edit arrives while a save is already in flight. Bumping the tick
  // when that save finishes re-runs this effect with fresh state, so the edit is
  // retried rather than silently dropped with the channel stuck on "Unsaved".
  const coreRetryRef = React.useRef(false);
  const [coreRetryTick, setCoreRetryTick] = useState(0);
  useEffect(() => {
    if (!coreAutosaveInitialized.current) { coreAutosaveInitialized.current = true; return; }
    if (isStaff) return;
    if (!sheetId) return;
    if (hydratingRef.current) return;
    const t = setTimeout(() => { void persistCore(); }, 1400);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, title, eventDate, venueName, sheetId, coreRetryTick]);

  // Persist the event identity + every timeline row. Guarded against overlap so
  // a fast typist can't have two passes writing the same rows at once.
  async function persistCore() {
    if (!sheetId || conflictRef.current) return;
    if (coreSavingRef.current) { coreRetryRef.current = true; return; }
    coreSavingRef.current = true;
    try {
      await silentUpdateMutation.mutateAsync({
        ...versioned(),
        id: sheetId,
        title,
        eventDate: eventDate || null,
        venueName: venueName || undefined,
      } as any);
      await persistTimelineItems(sheetId);
      markClean('core');
    } catch {
      // Left dirty on purpose — the indicator keeps showing "Unsaved" and the
      // Save now button stays available rather than losing the edit quietly.
    } finally {
      coreSavingRef.current = false;
      if (coreRetryRef.current) { coreRetryRef.current = false; setCoreRetryTick(n => n + 1); }
    }
  }

  // Write every timeline row: new rows are created, existing rows updated.
  // Shared by the core autosave and the explicit "Save now" button so the two
  // paths can never drift apart.
  async function persistTimelineItems(id: number) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const payload = {
        time: item.time,
        duration: item.duration,
        title: item.title,
        description: item.description,
        assignedTo: item.assignedTo,
        category: item.category,
        sortOrder: i,
        bold: item.bold,
        italic: item.italic,
        highlight: item.highlight,
      };
      if (!item.id) {
        const created = await addItemMutation.mutateAsync({ runsheetId: id, ...payload });
        if (created?.id) {
          // Remember the new row's id straight away. It used to arrive only
          // with a refetch, so on a slow connection the next autosave created
          // the same row again (duplicate lines on the BEO and staff link).
          item.id = created.id;
          const tempId = item._tempId;
          setItems(prev => prev.map(r => (!r.id && (r === item || (tempId && r._tempId === tempId))) ? { ...r, id: created.id } : r));
        }
      }
      else await updateItemMutation.mutateAsync({ id: item.id, ...payload });
    }
  }

  // Auto-create a staff portal link when the runsheet loads and none exist yet
  const staffLinkAutoCreated = React.useRef(false);
  useEffect(() => {
    if (isStaff || !sheetId || staffLinkAutoCreated.current) return;
    if (staffLinks === undefined) return;
    if (staffLinks.length === 0) {
      staffLinkAutoCreated.current = true;
      createStaffLinkMutation.mutate({ runsheetId: sheetId, label: 'Staff Portal' });
    } else {
      staffLinkAutoCreated.current = true;
    }
  }, [sheetId, staffLinks]);

  async function handleSave() {
    if (isStaff) return;
    setSaving(true);
    // Rescue a half-filled food row the user typed but didn't tap "Add" on.
    const fnbToSave = flushPendingFnb();
    try {
      if (!sheetId) {
        const created = await createMutation.mutateAsync({
          title,
          leadId,
          bookingId,
          proposalId: linkedProposalId,
          floorPlanId: linkedFloorPlanId ?? null,
          costItems: costItems.length ? costItems : undefined,
          eventDate: eventDate || undefined,
          venueName: venueName || undefined,
          spaceName: spaceName || null,
          venueArea: venueArea || null,
          eventStartTime: eventStartTime || undefined,
          eventEndTime: eventEndTime || undefined,
          contactName: contactName || undefined,
          contactEmail: contactEmail || undefined,
          contactPhone: contactPhone || undefined,
          guestCount: guestCount ? Number(guestCount) : undefined,
          eventType: eventType || null,
          notes: notes || null,
          dietaries: dietaries.length ? dietaries : undefined,
          venueSetup: venueSetup || null,
          setupSummary: setupSummary || null,
          footerText: footerText || null,
          kitchenNotes: kitchenNotes || null,
          gstInclusive,
          paymentNotes: paymentNotes || null,
          paymentInstructions: paymentInstructions || null,
          drinksData: (rsBarOption || rsBarNotes || rsSelectedDrinks.length || rsCustomDrinks.length)
            ? { barOption: rsBarOption, tabAmount: rsTabAmount ? parseFloat(rsTabAmount) : undefined, selectedDrinks: rsSelectedDrinks, customDrinks: rsCustomDrinks, barNotes: rsBarNotes || undefined, drinkTypes: rsDrinkTypes, drinkPrices: rsDrinkPrices, showDrinkPrices }
            : undefined,
          items: items.map((item, i) => ({
            time: item.time,
            duration: item.duration,
            title: item.title,
            description: item.description,
            assignedTo: item.assignedTo,
            category: item.category,
            sortOrder: i,
            bold: item.bold,
            italic: item.italic,
            highlight: item.highlight,
          })),
        } as any);
        if (fnbToSave.length > 0 && created?.id) await saveFnb(created.id, fnbToSave);
      } else {
        await updateMutation.mutateAsync({
          ...versioned(),
          id: sheetId,
          fnbColumns: { dietary: showDietaryCol, serviceTime: showTimeCol, staff: showStaffCol, notes: showPrepPlatingCol, qty: showQtyCol, price: showPriceCol },
          title,
          eventDate: eventDate || null,
          venueName: venueName || undefined,
          spaceName: spaceName || null,
          venueArea: venueArea || null,
          eventStartTime: eventStartTime || null,
          eventEndTime: eventEndTime || null,
          contactName: contactName || null,
          contactEmail: contactEmail || null,
          contactPhone: contactPhone || null,
          guestCount: guestCount ? Number(guestCount) : undefined,
          eventType: eventType || null,
          notes: notes || null,
          dietaries: dietaries.length ? dietaries : undefined,
          venueSetup: venueSetup || null,
          setupSummary: setupSummary || null,
          footerText: footerText || null,
          kitchenNotes: kitchenNotes || null,
          proposalId: linkedProposalId,
          floorPlanId: linkedFloorPlanId ?? null,
          costItems: costItems.length ? costItems : null,
          drinksData: { barOption: rsBarOption, tabAmount: rsTabAmount ? parseFloat(rsTabAmount) : undefined, selectedDrinks: rsSelectedDrinks, customDrinks: rsCustomDrinks, barNotes: rsBarNotes || undefined, drinkTypes: rsDrinkTypes, drinkPrices: rsDrinkPrices, showDrinkPrices },
          gstInclusive,
          paymentNotes: paymentNotes || null,
          paymentInstructions: paymentInstructions || null,
        } as any);
        await persistTimelineItems(sheetId);
        if (fnbToSave.length > 0) await saveFnb(undefined, fnbToSave);
      }
      // "Save now" writes the whole document, so every channel is clean.
      setDirtyChannels(new Set());
      setLastSavedAt(new Date());
    } finally {
      setSaving(false);
    }
  }

  // ── Conflict dialog choices ───────────────────────────────────────────────
  const [resolvingConflict, setResolvingConflict] = useState(false);
  // Drop this page's unsaved edits and reopen the sheet as it was last saved.
  function loadLatestVersion() {
    skipUnloadWarningRef.current = true;
    window.location.reload();
  }
  // Save everything on this page over the other save.
  async function keepMyVersion() {
    if (!sheetId) return;
    setResolvingConflict(true);
    try {
      let latest;
      try {
        latest = await utils.runsheets.versionCheck.fetch({ id: sheetId, editorId: editorIdRef.current });
      } catch {
        toast.error("Couldn't reach the server — check your connection and try again.");
        return;
      }
      if (latest) versionRef.current = latest.version;
      conflictRef.current = false;
      setConflict(false);
      await handleSave();
    } catch {
      // Another save landed in between: the dialog opens again.
    } finally {
      setResolvingConflict(false);
    }
  }

  function addItem() {
    const lastItem = items[items.length - 1];
    const newTime = lastItem ? addMinutes(lastItem.time, lastItem.duration || 30) : "09:00";
    const newItem: Item = {
      time: newTime,
      duration: 0,
      title: "",
      category: "other",
      sortOrder: items.length,
      _tempId: `new-${Date.now()}`,
    };
    setItems(prev => [...prev, newItem]);
    setExpandedItem(newItem._tempId!);
  }

  function removeItem(idx: number) {
    const item = items[idx];
    if (item.id && sheetId) deleteItemMutation.mutate({ id: item.id });
    setItems(prev => prev.filter((_, i) => i !== idx));
  }

  function moveItem(idx: number, dir: 'up' | 'down') {
    const newItems = [...items];
    const targetIdx = dir === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= newItems.length) return;
    [newItems[idx], newItems[targetIdx]] = [newItems[targetIdx], newItems[idx]];
    setItems(newItems.map((item, i) => ({ ...item, sortOrder: i })));
  }

  function duplicateItem(idx: number) {
    const item = items[idx];
    const newItem: Item = {
      ...item,
      id: undefined,
      _tempId: `dup-${Date.now()}`,
      sortOrder: idx + 1,
    };
    const newItems = [...items];
    newItems.splice(idx + 1, 0, newItem);
    setItems(newItems.map((it, i) => ({ ...it, sortOrder: i })));
  }

  function updateItemField(idx: number, field: keyof Item, value: any) {
    setItems(prev => prev.map((item, i) => i === idx ? { ...item, [field]: value } : item));
  }

  function getItemKey(item: Item) {
    return item._tempId ?? String(item.id);
  }

  function addDietary() {
    if (!newDietary.name.trim()) return;
    setDietaries(prev => [...prev, {
      name: newDietary.name.trim(),
      count: Number(newDietary.count) || 1,
      notes: newDietary.notes.trim() || undefined,
    }]);
    setNewDietary({ name: "", count: "1", notes: "" });
  }

  // How many rows would merge, and how many look like the guest name and the
  // requirement were typed into each other's field. Drives the tidy-up prompt.
  const dietaryTidy = React.useMemo(() => {
    const swapped = dietaries.filter(looksSwapped).length;
    const merged = groupDietaries(dietaries.map(d => ({ ...d })));
    return { swapped, duplicates: dietaries.length - merged.length };
  }, [dietaries]);

  // Fix the two things that stop dietaries grouping: rows entered the wrong way
  // round, then rows that share a requirement. Applied to stored data on
  // request — never silently, because a guest really can be called "Olive".
  function tidyDietaries() {
    setDietaries(prev => {
      const unswapped = prev.map(d => (looksSwapped(d) ? unswap(d) : d));
      return groupDietaries(unswapped);
    });
    toast.success("Dietaries tidied — same requirement now shares one line");
  }

  function removeDietary(idx: number) {
    setDietaries(prev => prev.filter((_, i) => i !== idx));
  }

  function updateDietary(idx: number, field: keyof Dietary, value: any) {
    setDietaries(prev => prev.map((d, i) => i === idx ? { ...d, [field]: value } : d));
  }

  // Named guests per dietary. Adding/removing a name keeps the guest count in
  // sync with how many people are listed.
  function addDietaryName(idx: number, rawName: string) {
    const name = rawName.trim();
    if (!name) return;
    setDietaries(prev => prev.map((d, i) => {
      if (i !== idx) return d;
      const names = [...(d.names ?? []), name];
      return { ...d, names, count: names.length };
    }));
  }
  function removeDietaryName(idx: number, nameIdx: number) {
    setDietaries(prev => prev.map((d, i) => {
      if (i !== idx) return d;
      const names = (d.names ?? []).filter((_, n) => n !== nameIdx);
      return { ...d, names, count: names.length > 0 ? names.length : d.count };
    }));
  }

  function toggleChecklistItem(id: string) {
    if (checklistNotReady()) return;
    const updated = checklistItems.map(item => item.id === id ? { ...item, checked: !item.checked, checkedAt: !item.checked ? new Date().toISOString() : undefined } : item);
    setChecklistItems(updated);
    // Ticks go through the same one-item route as the staff link. (Every
    // saved sheet's checklist has a link; before it has loaded there's
    // nothing on the server to tick yet.)
    if (checklistInstance?.shareToken) {
      const item = checklistItems.find(i => i.id === id);
      toggleByToken.mutate({ token: checklistInstance.shareToken, itemId: id, checked: item ? !item.checked : true });
    }
  }

  // A sheet that hasn't been saved yet keeps its checklist here; it goes to
  // the server with the sheet's first save (getOrCreate's defaultItems).
  const checklistNotReady = () => {
    if (sheetId && !checklistInstance) { toast.error("The checklist hasn't loaded yet — please try again."); return true; }
    return false;
  };

  // The add box clears at once and the item shows on the list straight away,
  // so the next one can be typed while it saves.
  function addChecklistItem() {
    const text = newChecklistText.trim();
    if (!text || checklistNotReady()) return;
    const tooLong = checklistItemTooLong(text);
    if (tooLong) { toast.error(tooLong); return; }
    setNewChecklistText("");
    saveChecklistBoxItem(text);
  }
  // If the save fails, the item leaves the list and its words go back in the
  // box; if the next item is already being typed there, the message holds
  // them instead, with TRY AGAIN.
  function saveChecklistBoxItem(text: string) {
    const item = { id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text, checked: false, category: "other" };
    if (!sheetId) { setChecklistItems(cur => [...cur, item]); return; }
    sendChecklistAdditions({ runsheetId: sheetId, items: [{ id: item.id, text, category: "other" }] }, [item], {
      failed: (err, removedMeanwhile) => {
        if (removedMeanwhile) return;
        const why = checklistAddFailed(err);
        if (!newChecklistTextRef.current.trim()) {
          setNewChecklistText(text);
          toast.error(`${why}. Your words are back in the box: press ADD to try again.`);
          return;
        }
        const words = text.length > 120 ? `${text.slice(0, 120)}…` : text;
        toast.error(`${why}: “${words}”. Press TRY AGAIN to add it.`, {
          action: { label: "TRY AGAIN", onClick: () => saveChecklistBoxItem(text) },
        });
      },
    });
  }

  function removeChecklistItem(id: string) {
    if (checklistNotReady()) return;
    setChecklistItems(cur => cur.filter(item => item.id !== id));
    // Still being saved: it's removed on the server once that save is done.
    const unsaved = unsavedChecklistAdds.current.get(id);
    if (unsaved) { unsaved.removed = true; return; }
    if (sheetId) removeChecklistItemMut.mutate({ runsheetId: sheetId, itemId: id });
  }

  function setChecklistItemImage(id: string, imageUrl: string) {
    if (checklistNotReady()) return;
    setChecklistItems(checklistItems.map(item => item.id === id ? { ...item, imageUrl: imageUrl || undefined } : item));
    if (sheetId) setChecklistImageMut.mutate({ runsheetId: sheetId, itemId: id, imageUrl });
  }

  async function handleChecklistPhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    const id = pendingChecklistPhotoId;
    e.target.value = ""; // allow re-picking the same file later
    setPendingChecklistPhotoId(null);
    if (!file || !id) return;
    if (!file.type.startsWith("image/")) { toast.error("Please choose an image file (JPG, PNG…)"); return; }
    setChecklistPhotoUploading(id);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/upload-image", { method: "POST", body: fd, credentials: "include" });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || "Upload failed");
      const { url } = await res.json();
      setChecklistItemImage(id, url);
    } catch (err: any) {
      toast.error(err?.message || "Couldn't upload that photo — please try again");
    } finally {
      setChecklistPhotoUploading(null);
    }
  }

  function pullDrinksFromFnb() {
    const drinkItems = fnbItems.filter(i => i.course === 'Drinks' && i.dishName?.trim());
    if (drinkItems.length === 0) {
      toast.info('No drinks listed in the F&B sheet yet — add them there first.');
      return;
    }
    const toAdd: typeof checklistItems = [];
    for (const drink of drinkItems) {
      const text = `Stock bar: ${drink.dishName.trim()}`;
      if (checklistItems.some(ci => ci.text === text)) continue;
      toAdd.push({ id: `c-bar-${Date.now()}-${Math.random().toString(36).slice(2)}`, text, checked: false, category: 'bar' });
    }
    if (toAdd.length === 0) {
      toast.info('All drinks are already in the checklist.');
      return;
    }
    if (checklistNotReady()) return;
    const said = (n: number) => n === 0
      ? toast.info('All drinks are already in the checklist.')
      : toast.success(`Added ${n} bar stock item${n !== 1 ? 's' : ''} to the checklist`);
    if (!sheetId) { setChecklistItems([...checklistItems, ...toAdd]); said(toAdd.length); return; }
    // Shown straight away; the server skips any already on the list as it is now.
    sendChecklistAdditions(
      { runsheetId: sheetId, items: toAdd.map(a => ({ id: a.id, text: a.text, category: 'bar' as const })), skipSameText: true },
      toAdd,
      { saved: r => said(r.added), failed: err => toast.error(`${checklistAddFailed(err)}. Please press PULL BAR DRINKS again.`) },
    );
  }

  // Format event date for display
  const formattedEventDate = eventDate
    ? new Date(eventDate + "T12:00:00").toLocaleDateString("en-NZ", { weekday: "long", day: "numeric", month: "long", year: "numeric" })
    : "";

  // Declared after every autosave effect on purpose: effects run in order, so
  // in the commit that shows freshly loaded data the autosaves see
  // hydratingRef still set and skip, and only then is it cleared.
  useEffect(() => { hydratingRef.current = false; }, [hydrationTick]);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-cream flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-burgundy border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!user) {
    window.location.href = getLoginUrl();
    return null;
  }

  // A saved runsheet must finish loading before it can be edited. Autosave
  // sends every field, so typing into the still-empty form used to write
  // blanks over the real notes, costs and contact details.
  if (sheetId && existingLoading) {
    return (
      <div className="min-h-screen bg-cream flex flex-col items-center justify-center gap-3" role="status" aria-live="polite">
        <div className="w-8 h-8 border-2 border-forest border-t-transparent rounded-full animate-spin" />
        <p className="font-dm text-sm text-ink/75">Loading the runsheet…</p>
      </div>
    );
  }
  if (sheetId && (existingError || !existing)) {
    return (
      <div className="min-h-screen bg-cream flex items-center justify-center px-4">
        <div className="bg-white border border-gold/30 max-w-md w-full p-6 text-center space-y-4">
          <h1 className="font-bebas tracking-widest text-xl text-ink">{existingError ? "COULDN'T LOAD THIS RUNSHEET" : "RUNSHEET NOT FOUND"}</h1>
          <p className="font-dm text-sm text-ink/75">
            {existingError
              ? "Check your connection and try again. Nothing has been changed."
              : "It may have been deleted, or the link is wrong."}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {existingError && (
              <button onClick={() => refetchExisting()} className="font-bebas tracking-widest text-sm px-4 min-h-[44px] bg-forest text-cream hover:bg-forest/90">TRY AGAIN</button>
            )}
            <button onClick={() => navigate("/runsheet")} className="font-bebas tracking-widest text-sm px-4 min-h-[44px] border border-gold/40 text-forest hover:bg-linen">ALL RUNSHEETS</button>
          </div>
        </div>
      </div>
    );
  }

  // ── Home screen: no runsheet selected ────────────────────────────────────────
  if (!sheetId && !leadId && !bookingId && !isNewMode) {
    return (
      <div className="min-h-screen bg-cream">
        <div className="bg-forest border-b border-white/10 px-6 py-4 flex items-center justify-between sticky top-0 z-20">
          <div className="flex items-center gap-4">
            <button aria-label="Back to dashboard" onClick={() => navigate("/dashboard")} className="text-white/50 hover:text-white transition-colors p-2.5 -m-2.5 inline-flex items-center justify-center">
              <ArrowLeft className="w-5 h-5" />
            </button>
            <span className="font-bebas tracking-widest text-white text-sm">RUNSHEET BUILDER</span>
          </div>
          <button
            onClick={() => navigate("/runsheet?new=1")}
            className="font-bebas tracking-widest text-xs bg-gold text-ink px-4 py-2 flex items-center gap-1.5 hover:bg-gold/90 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> NEW RUNSHEET
          </button>
        </div>

        <div className="max-w-4xl mx-auto px-4 py-8">
          <div className="flex items-center justify-between mb-6">
            <h1 className="font-bebas tracking-widest text-2xl text-ink">MY RUNSHEETS</h1>
            <span className="font-dm text-sm text-ink/75">{(allRunsheets ?? []).length} total</span>
          </div>

          {!allRunsheets ? (
            <div className="flex items-center justify-center py-16">
              <div className="w-6 h-6 border-2 border-forest border-t-transparent rounded-full animate-spin" />
            </div>
          ) : allRunsheets.length === 0 ? (
            <div className="text-center py-20 bg-white border border-gold/20">
              <ClipboardList className="w-12 h-12 text-ink/45 mx-auto mb-4" />
              <div className="font-bebas tracking-widest text-xl text-ink/75 mb-2">NO RUNSHEETS YET</div>
              <p className="font-dm text-sm text-ink/75 mb-6">Create your first runsheet to get started.</p>
              <button
                onClick={() => navigate("/runsheet?new=1")}
                className="font-bebas tracking-widest text-sm bg-forest text-cream px-6 py-2.5 hover:bg-forest/90 transition-colors inline-flex items-center gap-2"
              >
                <Plus className="w-4 h-4" /> CREATE RUNSHEET
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {[...allRunsheets].sort((a, b) => {
                // Sort by eventDate desc, then createdAt desc
                const da = a.eventDate ? new Date(a.eventDate).getTime() : 0;
                const db_ = b.eventDate ? new Date(b.eventDate).getTime() : 0;
                return db_ - da || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
              }).map(rs => (
                <div key={rs.id} className="flex items-stretch gap-2">
                <button
                  onClick={() => navigate(`/runsheet?id=${rs.id}`)}
                  className="flex-1 min-w-0 text-left bg-white border border-gold/20 hover:border-forest/40 hover:shadow-sm transition-all px-5 py-4 flex items-center gap-4 group"
                >
                  <div className="w-1 self-stretch bg-forest/20 group-hover:bg-forest transition-colors flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="font-cormorant font-semibold text-lg text-ink leading-tight truncate">
                      {rs.title || "Untitled Runsheet"}
                    </div>
                    <div className="flex items-center gap-3 mt-1 flex-wrap">
                      {rs.eventDate && (
                        <span className="font-dm text-xs text-ink/75 flex items-center gap-1">
                          <Calendar className="w-3 h-3" />
                          {formatEventDate(rs.eventDate, { weekday: "short", day: "numeric", month: "short", year: "numeric" }, DEFAULT_VENUE_TZ)}
                        </span>
                      )}
                      {rs.eventType && (
                        <span className="font-bebas text-[11px] tracking-widest text-ink/75 border border-ink/15 px-1.5 py-0.5">
                          {rs.eventType}
                        </span>
                      )}
                      {rs.guestCount && (
                        <span className="font-dm text-xs text-ink/75">
                          {rs.guestCount} guests
                        </span>
                      )}
                      {rs.spaceName && (
                        <span className="font-dm text-xs text-ink/75">{rs.spaceName}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex-shrink-0 text-right">
                    <div className="font-bebas text-[11px] tracking-widest text-ink/75 mb-1">#{rs.id}</div>
                    <div className="font-dm text-xs text-ink/75">
                      {new Date(rs.createdAt).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric" })}
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-ink/65 group-hover:text-forest flex-shrink-0 transition-colors" />
                </button>
                {confirmDeleteRsId === rs.id ? (
                  <div className="flex flex-col sm:flex-row items-stretch gap-1 bg-white border border-[#b3261e]/40 p-1">
                    <button onClick={() => deleteRunsheetMutation.mutate({ id: rs.id })} disabled={deleteRunsheetMutation.isPending}
                      className="font-bebas tracking-widest text-xs px-3 min-h-[44px] bg-[#b3261e] text-white disabled:opacity-50">
                      {deleteRunsheetMutation.isPending ? "DELETING…" : "DELETE"}
                    </button>
                    <button onClick={() => setConfirmDeleteRsId(null)} className="font-bebas tracking-widest text-xs px-3 min-h-[44px] text-ink/75 hover:bg-linen">KEEP</button>
                  </div>
                ) : (
                  <button onClick={() => setConfirmDeleteRsId(rs.id)} aria-label={`Delete runsheet ${rs.title || rs.id}`} title="Delete this runsheet"
                    className="w-11 flex-shrink-0 inline-flex items-center justify-center bg-white border border-gold/20 text-ink/60 hover:text-[#b3261e] hover:border-[#b3261e]/40">
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const checkedCount = checklistItems.filter(i => i.checked).length;

  // ── Section readiness (drives the DocBar progress + rail status dots) ──
  const sectionReady: Record<string, boolean> = {
    details: !!eventDate && Number(guestCount) > 0,
    setup: !!(venueSetup || setupSummary),
    timeline: items.length > 0,
    fnb: fnbItems.length > 0,
    drinks: (rsSelectedDrinks.length + rsCustomDrinks.length) > 0 || !!rsBarNotes,
    checklist: checklistItems.length > 0 && checkedCount === checklistItems.length,
    tableplan: !!linkedFloorPlanId,
    billing: !!(billingBooking as any)?.billingFood || !!(billingBooking as any)?.billingDrinks || !!paymentNotes.trim(),
    costs: costItems.length > 0,
  };
  const readyCount = RUNSHEET_SECTIONS.filter(s => sectionReady[s.id]).length;

  return (
    <div className="min-h-screen bg-cream print:bg-white vf-rs-print" style={{ ['--brand' as any]: venuePrimaryColor }}>
      {/* ── Header — light cream bar (dark text reads clearly) ──────────── */}
      <nav aria-label="Runsheet toolbar" className="no-print bg-cream sticky top-0 z-50 border-b border-gold/50 h-14 flex items-center px-4 gap-3">
        <button
          onClick={() => {
            if (bookingId) navigate(`/event/${bookingId}`);
            else if (leadId) navigate("/dashboard");
            else navigate("/runsheet");
          }}
          className="min-h-[40px] max-md:min-h-[44px] text-ink/75 hover:text-forest flex items-center gap-1.5 font-dm text-xs min-h-[44px] pr-1"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden /> {bookingId ? 'Event' : 'Back'}
        </button>
        <div className="h-4 w-px bg-gold/30" />
        <span className="hidden md:block font-bebas tracking-[0.2em] text-xs text-forest flex-1 truncate">
          RUNSHEET BUILDER
        </span>
        <span className="md:hidden flex-1" />
        <div className="flex items-center gap-2">
          {/* ── Edit / Preview toggle ───────────────────────────────────── */}
          <div className="hidden sm:inline-flex items-center gap-0.5 bg-linen border border-gold/50 rounded-sm p-0.5" role="group" aria-label="View mode">
            <button
              onClick={() => setViewMode('edit')}
              aria-pressed={viewMode === 'edit'}
              className={`min-h-[40px] max-md:min-h-[44px] font-dm text-xs flex items-center gap-1.5 px-3 min-h-[40px] rounded-sm transition-colors ${
                viewMode === 'edit' ? 'bg-forest text-cream shadow-sm font-semibold' : 'text-ink/75 hover:text-forest'
              }`}
            >
              <Pencil className="w-3.5 h-3.5" aria-hidden /> Edit
            </button>
            <button
              onClick={() => { if (effectiveBookingId) setViewMode('preview'); }}
              disabled={!effectiveBookingId}
              aria-pressed={viewMode === 'preview'}
              title={effectiveBookingId ? 'Read-only runsheet staff & kitchen see' : 'Link this runsheet to an event to preview'}
              className={`min-h-[40px] max-md:min-h-[44px] font-dm text-xs flex items-center gap-1.5 px-3 min-h-[40px] rounded-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                viewMode === 'preview' ? 'bg-forest text-cream shadow-sm font-semibold' : 'text-ink/75 hover:text-forest'
              }`}
            >
              <Eye className="w-3.5 h-3.5" aria-hidden /> Preview
            </button>
          </div>

          {/* ── Consolidated Export menu ────────────────────────────────── */}
          <div className="relative">
            <button
              ref={exportMenuButtonRef}
              onClick={() => setExportMenuOpen(v => !v)}
              aria-expanded={exportMenuOpen}
              aria-haspopup="menu"
              className={`min-h-[40px] max-md:min-h-[44px] font-dm text-xs flex items-center gap-1.5 px-3 min-h-[44px] rounded-sm border transition-colors ${
                exportMenuOpen ? 'text-forest bg-linen border-gold/40' : 'text-ink/75 border-gold/50 hover:text-forest hover:bg-linen'
              }`}
              title="Print, export and share options"
            >
              <Download className="w-3.5 h-3.5" aria-hidden /> <span className="hidden sm:inline">Export</span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${exportMenuOpen ? 'rotate-180' : ''}`} />
            </button>
            {exportMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setExportMenuOpen(false)} />
                <div className="absolute right-0 top-full mt-2 z-50 bg-cream border border-gold/50 shadow-2xl rounded-sm w-64 no-print py-1.5 text-left">
                  <button
                    onClick={() => { setExportMenuOpen(false); setShowTemplates(v => !v); }}
                    className="w-full flex items-center gap-2.5 px-4 py-2 font-dm text-sm text-ink hover:bg-linen/60 transition-colors"
                  >
                    <FileText className="w-4 h-4 text-forest" /> Templates
                  </button>
                  <button
                    onClick={() => { setExportMenuOpen(false); runPrint(); }}
                    className="w-full flex items-center gap-2.5 px-4 py-2 font-dm text-sm text-ink hover:bg-linen/60 transition-colors"
                  >
                    <Printer className="w-4 h-4 text-forest" /> Print
                  </button>
                  {/* Print layout — 1 / 2 columns */}
                  <div className="flex items-center justify-between flex-wrap gap-y-2 px-4 py-2">
                    <span className="font-dm text-[13px] text-ink/80 flex items-center gap-2.5"><LayoutGrid className="w-4 h-4 text-forest" /> Layout</span>
                    <div className="inline-flex items-center bg-linen rounded-sm border border-gold/50 overflow-hidden">
                      <button
                        onClick={() => setPrintColumns(1)}
                        className={`font-bebas tracking-widest text-[11px] px-2 py-1 transition-colors ${printColumns === 1 ? 'bg-forest text-cream' : 'text-ink/80 hover:text-ink'}`}
                      >1 COL</button>
                      <button
                        onClick={() => setPrintColumns(2)}
                        className={`font-bebas tracking-widest text-[11px] px-2 py-1 transition-colors ${printColumns === 2 ? 'bg-forest text-cream' : 'text-ink/80 hover:text-ink'}`}
                      >2 COL</button>
                    </div>
                  </div>
                  <button
                    onClick={() => { setExportMenuOpen(false); setPrintEditorOpen(true); }}
                    className="w-full flex items-center justify-between gap-2.5 px-4 py-2 font-dm text-sm text-ink hover:bg-linen/60 transition-colors"
                  >
                    <span className="flex items-center gap-2.5"><Settings2 className="w-4 h-4 text-forest" /> Choose print sections</span>
                    {printHide.size > 0 && <span className="bg-forest/10 text-forest text-[11px] font-bebas px-1.5 rounded-sm">{printHide.size}</span>}
                  </button>
                  {/* Role-specific runsheets — print just one team's copy.
                      The kitchen gets food + dietary + their timeline; the
                      bar gets drinks + theirs; the floor gets the full sheet. */}
                  <div className="my-1.5 h-px bg-gold/20" />
                  <div className="px-4 pt-1 pb-0.5 font-bebas tracking-widest text-[11px] text-ink/75">PRINT FOR A TEAM</div>
                  {ROLE_PRINTS.map(role => (
                    <button
                      key={role.key}
                      onClick={() => { setExportMenuOpen(false); runPrint(role); }}
                      className="w-full flex items-center gap-2.5 px-4 py-2 font-dm text-sm text-ink hover:bg-linen/60 transition-colors"
                    >
                      {role.key === 'kitchen' ? <ChefHat className="w-4 h-4 text-forest" />
                        : <Users className="w-4 h-4 text-forest" />}
                      Print for {role.label}
                    </button>
                  ))}
                  {effectiveBookingId && (
                    <>
                      <div className="my-1.5 h-px bg-gold/20" />
                      {/* One BEO entry: the preview modal is the canonical
                          surface — it shows exactly what will download, and its
                          footer has Download PDF + Print. The old direct
                          "Download BEO PDF" duplicate was removed. */}
                      <button
                        onClick={() => { setExportMenuOpen(false); setBeoPreviewOpen(true); }}
                        className="w-full flex items-center gap-2.5 px-4 py-2 font-dm text-sm text-ink hover:bg-linen/60 transition-colors"
                      >
                        <Eye className="w-4 h-4 text-forest" /> Preview, print &amp; download BEO
                      </button>
                      {nbiSendsForReal && (
                      <button
                        onClick={() => { setExportMenuOpen(false); pushRunsheetToNbi.mutate({ id: effectiveBookingId }); }}
                        disabled={pushRunsheetToNbi.isPending}
                        className="w-full flex items-center gap-2.5 px-4 py-2 font-dm text-sm text-ink hover:bg-linen/60 transition-colors disabled:opacity-50"
                      >
                        <ExternalLink className="w-4 h-4 text-forest" /> {pushRunsheetToNbi.isPending ? 'Sending to Now Book It…' : 'Send to Now Book It'}
                      </button>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
            {/* Print-section chooser popover (opened from Export menu) */}
            {printEditorOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setPrintEditorOpen(false)} />
                <div className="absolute right-0 top-full mt-2 z-50 bg-white border border-gold/50 shadow-2xl rounded-sm w-72 no-print">
                  <div className="px-4 py-3 border-b border-gold/20 flex items-center justify-between">
                    <span className="font-bebas tracking-widest text-xs text-forest">PRINT VIEW EDITOR</span>
                    <button
                      onClick={resetPrintHide}
                      className="font-bebas tracking-widest text-[11px] text-ink/75 hover:text-forest"
                      title="Show all sections"
                    >RESET</button>
                  </div>
                  <p className="px-4 pt-2 pb-1 font-dm text-xs text-ink/80 leading-snug">
                    Tick sections to include them. Applies to the in-app print and the BEO PDF.
                  </p>
                  <div className="px-2 pb-2 max-h-80 overflow-y-auto">
                    {PRINT_SECTIONS.map(s => {
                      const checked = !printHide.has(s.key);
                      return (
                        <label key={s.key} className="flex items-start gap-2 px-2 py-1.5 hover:bg-linen/50 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePrintSection(s.key)}
                            className="mt-0.5 accent-forest"
                          />
                          <div className="flex-1">
                            <div className="font-dm text-sm text-ink leading-tight">{s.label}</div>
                            {s.beoOnly && <div className="font-dm text-xs text-ink/75">BEO PDF only</div>}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* ── Send to staff — email the runsheet link + BEO PDF ───────── */}
          {(() => {
            const staffLink = effectiveBookingId ? (staffLinks ?? []).find(l => l.token) : undefined;
            if (!staffLink) return null;
            return (
              <button
                onClick={() => {
                  setEmailingLink({ id: staffLink.id, token: staffLink.token!, label: staffLink.label ?? '' });
                  setSelectedStaffIds(new Set((staffEmailsQuery.data ?? []).map(s => s.id)));
                  setExtraEmails("");
                }}
                title="Email the runsheet link + BEO PDF to your staff"
                className="min-h-[40px] max-md:min-h-[44px] no-print font-dm text-xs flex items-center gap-1.5 px-3 min-h-[44px] rounded-sm border border-gold/50 text-ink/75 hover:text-forest hover:bg-linen transition-colors"
              >
                <Mail className="w-3.5 h-3.5" aria-hidden /> <span className="hidden sm:inline">Send to staff</span>
              </button>
            );
          })()}

          {/* ── Save state — one indicator for the whole document ─────────
              Clean: quiet confirmation text with the time, and NO button (there
              is nothing to save). Dirty: a single "Save now" that writes every
              section. Never both. State is carried by icon + words, not by hue
              alone, so it still reads without colour perception. */}
          {isStaff ? (
            <span className="no-print flex items-center gap-1.5 text-xs font-dm text-ink/75" title="Staff access is view-only">
              <Eye className="w-3.5 h-3.5" aria-hidden />
              <span className="hidden sm:inline">View only</span>
            </span>
          ) : saving ? (
            <span className="no-print flex items-center gap-1.5 text-xs font-dm text-ink/75" aria-live="polite">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
              <span className="hidden sm:inline">Saving…</span>
            </span>
          ) : isDirty ? (
            <Button
              onClick={handleSave}
              title="Save every section now"
              className="font-dm text-xs font-semibold rounded-sm px-4 min-h-[44px] flex items-center gap-1.5 transition-colors bg-forest hover:bg-[#264469] text-cream shadow-sm"
            >
              <Save className="w-3.5 h-3.5" aria-hidden />
              Save now
            </Button>
          ) : (
            <span
              className="no-print flex items-center gap-1.5 text-xs font-dm text-ink/75"
              aria-live="polite"
              title="Every section has been saved"
            >
              <Check className="w-3.5 h-3.5 text-forest" aria-hidden />
              <span className="hidden sm:inline">
                All changes saved
                {lastSavedAt ? ` · ${lastSavedAt.toLocaleTimeString('en-NZ', { hour: 'numeric', minute: '2-digit' })}` : ''}
              </span>
            </span>
          )}
        </div>
      </nav>

      {/* Staff access is read-only — writes are refused server-side, so say so
          plainly rather than letting edits look like they saved. */}
      {isStaff && (
        <div role="status" className="no-print bg-gold/15 border-b border-gold/40 px-4 sm:px-6 py-2 flex items-center gap-2 text-xs font-dm text-ink/80">
          <Eye className="w-3.5 h-3.5 flex-shrink-0" aria-hidden />
          <span>View only — you can read this run sheet but changes won't be saved.</span>
        </div>
      )}

      {/* ── DocBar — document identity strip ────────────────────────────── */}
      <div role="region" aria-label="Document details" className="no-print md:sticky top-14 z-40 bg-cream border-b border-gold/20 px-4 sm:px-6 py-2.5 flex items-center gap-3 flex-wrap">
        <h1 className="font-serif text-base sm:text-lg font-semibold text-ink truncate max-w-[40vw]">
          {title || 'Untitled runsheet'}
        </h1>
        {(eventType || sheetId) && (
          <div className="font-dm text-xs sm:text-sm text-ink/80 truncate">
            {eventType ? <span className="capitalize">{eventType}</span> : null}
            {eventType && sheetId ? ' · ' : ''}
            {sheetId ? `BEO #${sheetId}` : ''}
          </div>
        )}
        {eventDate && (
          <span className="hidden sm:inline-flex items-center gap-1.5 font-dm text-xs text-ink/75">
            <Calendar className="w-3.5 h-3.5" />
            {formatEventDate(eventDate, { weekday: 'short', day: 'numeric', month: 'short' })}
          </span>
        )}
        {guestCount && (
          <span className="hidden md:inline-flex items-center gap-1.5 font-dm text-xs text-ink/75">
            <Users className="w-3.5 h-3.5" /> {guestCount} guests
          </span>
        )}
        <div className="flex-1 min-w-[12px]" />
        {/* Covers warning — surfaced up here so it's seen before Preview or
            Export, not only when the Food section happens to be on screen. */}
        {coversToCheck.length > 0 && (
          <button
            onClick={() => scrollToSection('fnb')}
            className="no-print inline-flex items-center gap-1.5 rounded-sm border border-amber-300 bg-amber-50 px-2.5 min-h-[44px] font-dm text-xs text-amber-900 hover:bg-amber-100 transition-colors"
            title={`${coversToCheck.length} food line${coversToCheck.length !== 1 ? 's are' : ' is'} still set to 1 cover — go to the Food section`}
          >
            <AlertTriangle className="w-3.5 h-3.5 flex-none" aria-hidden />
            <span className="hidden sm:inline">Check covers ({coversToCheck.length})</span>
          </button>
        )}
        {/* Section-ready progress — quiet text only. The rail carries the same
            fact with the detail of WHICH sections are outstanding, so repeating
            it here as ambiguous dots was two meters for one number. */}
        <span className="font-dm text-xs text-ink/75 whitespace-nowrap">{readyCount} of {RUNSHEET_SECTIONS.length} sections ready</span>
      </div>

      {/* ── Templates Panel ─────────────────────────────────────────────── */}
      {showTemplates && (
        <div className="bg-forest border-b border-white/10 no-print">
          <div className="max-w-6xl mx-auto px-6 py-5">
            <div className="flex items-start gap-6">
              {/* Save current as template */}
              <div className="flex-1">
                <div className="font-bebas tracking-widest text-gold text-sm mb-3">SAVE CURRENT TIMELINE AS TEMPLATE</div>
                <div className="flex gap-2">
                  <input
                    value={saveTemplateName}
                    onChange={e => setSaveTemplateName(e.target.value)}
                    placeholder="Template name (e.g. Wedding Dinner)..."
                    className="flex-1 bg-[#2a2a2a] border border-[#444] text-white placeholder-white/30 px-3 py-2 text-sm font-dm focus:outline-none focus:border-gold"
                    onKeyDown={e => e.key === 'Enter' && saveAsTemplate()}
                  />
                  <button
                    onClick={saveAsTemplate}
                    disabled={savingTemplate || !saveTemplateName.trim()}
                    className="bg-gold hover:bg-gold/90 disabled:opacity-40 text-ink font-bebas tracking-widest text-xs px-4 py-2 flex items-center gap-1.5 transition-colors"
                  >
                    <Save className="w-3.5 h-3.5" /> {savingTemplate ? 'SAVING...' : 'SAVE'}
                  </button>
                </div>
                {items.length === 0 && (
                  <p className="text-white/30 text-xs font-dm mt-2">Add timeline items first before saving as a template.</p>
                )}
              </div>
              {/* Divider */}
              <div className="w-px bg-white/10 self-stretch" />
              {/* Saved templates */}
              <div className="flex-1">
                <div className="font-bebas tracking-widest text-gold text-sm mb-3">LOAD A SAVED TEMPLATE</div>
                {!templates || templates.length === 0 ? (
                  <p className="text-white/30 text-sm font-dm">No templates saved yet. Save your first timeline above.</p>
                ) : (
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {templates.map((tpl: any) => (
                      <div key={tpl.id} className="flex items-center gap-2 bg-[#2a2a2a] border border-white/10 px-3 py-2">
                        <div className="flex-1 min-w-0">
                          <div className="font-dm text-sm text-white truncate">{tpl.name}</div>
                          <div className="font-dm text-xs text-white/40">
                            {(tpl.items as any[]).length} items{tpl.eventType ? ` · ${tpl.eventType}` : ''}
                          </div>
                        </div>
                        <button
                          onClick={() => loadTemplate(tpl)}
                          className="font-bebas tracking-widest text-xs bg-[#8D957E] hover:bg-[#8D957E]/90 text-white px-3 py-1.5 transition-colors flex-shrink-0"
                        >
                          LOAD
                        </button>
                        <button
                          onClick={() => { if (confirm(`Delete template "${tpl.name}"?`)) deleteTemplateMutation.mutate({ id: tpl.id }); }}
                          aria-label="Delete template"
                          className="text-white/30 hover:text-red-400 transition-colors flex-shrink-0 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Smart Paste Import ─────────────────────────────────────────────
          The big card is for a new, empty sheet. Once the sheet has a run of
          day or food, it shrinks to a button so the event comes first. */}
      {viewMode === 'edit' && (items.length > 0 || fnbItems.length > 0) && !smartPasteOpen && (
        <div className="no-print max-w-6xl mx-auto px-4 sm:px-6 pt-4 flex justify-end">
          <button
            onClick={() => setSmartPasteOpen(true)}
            className="inline-flex items-center gap-2 font-dm text-sm font-semibold text-forest border border-forest/40 rounded-md px-3 min-h-[44px] hover:bg-forest/5"
          >
            <Sparkles className="w-4 h-4" aria-hidden /> Smart paste from an email or brief
          </button>
        </div>
      )}
      {viewMode === 'edit' && (smartPasteOpen || (items.length === 0 && fnbItems.length === 0)) && (
        <div className="no-print max-w-6xl mx-auto px-4 sm:px-6 pt-5">
          <div className="rounded-lg bg-[#2f5488] text-white overflow-hidden shadow-sm">
            <button
              onClick={() => setSmartPasteOpen(v => !v)}
              className="w-full flex items-center gap-4 px-4 sm:px-5 py-4 text-left hover:bg-[#264469] transition-colors"
            >
              <span className="flex-none w-10 h-10 rounded-lg bg-white/15 grid place-items-center text-[#bcd2f2]">
                <Sparkles className="w-5 h-5" />
              </span>
              <div className="flex-1 min-w-0">
                <div className="font-dm text-sm sm:text-[15px] font-bold text-white">Smart Paste Import</div>
                <div className="font-dm text-xs sm:text-[13px] text-[#bcd2f2] mt-0.5 hidden xs:block sm:block">
                  Paste a brief, email or BEO and AI fills the timeline, food, drinks and dietary in seconds.
                </div>
              </div>
              <span className="flex-none inline-flex items-center gap-2 bg-white text-[#2f5488] rounded-md px-3 sm:px-4 py-2 font-bebas tracking-widest text-xs">
                <Clipboard className="w-4 h-4" /> {smartPasteOpen ? 'CLOSE' : 'PASTE & FILL'}
              </span>
            </button>
            {smartPasteOpen && (
              <div className="px-4 sm:px-5 pb-5 pt-1">
                <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
                  <textarea
                    value={pasteText}
                    onChange={e => setPasteText(e.target.value)}
                    onPaste={e => {
                      const text = e.clipboardData.getData('text');
                      if (text) {
                        e.preventDefault();
                        const t = e.target as HTMLTextAreaElement;
                        const start = t.selectionStart ?? pasteText.length;
                        const end = t.selectionEnd ?? pasteText.length;
                        setPasteText(pasteText.slice(0, start) + text + pasteText.slice(end));
                      }
                    }}
                    placeholder={"Paste anything here — client email, booking brief, Word doc, or catering notes.\nAI will extract: event details, dietaries, F&B items, and timeline."}
                    rows={3}
                    className="flex-1 rounded-md border-0 focus:outline-none focus:ring-2 focus:ring-white/50 font-dm text-sm resize-none bg-white text-ink placeholder:text-ink/50 p-3"
                  />
                  <button
                    onClick={() => { if (pasteText.trim()) { setShowPasteImport(true); setParsedData(null); setEditedParsedTimeline([]); } }}
                    disabled={!pasteText.trim()}
                    className="font-bebas tracking-widest text-sm bg-white text-[#2f5488] px-5 py-3 sm:py-0 flex sm:flex-col items-center justify-center gap-1.5 rounded-md hover:bg-cream active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0 sm:self-stretch"
                  >
                    <Sparkles className="w-4 h-4" />
                    IMPORT
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── PREVIEW MODE: read-only runsheet (reuses server BEO HTML) ────── */}
      {viewMode === 'preview' && effectiveBookingId ? (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6">
          <div className="flex items-center gap-2 text-[11px] font-bebas tracking-widest text-forest bg-forest/5 border border-forest/15 rounded-sm px-3 py-2 mb-4">
            <Eye className="w-4 h-4" /> PREVIEW — this is the read-only runsheet your staff &amp; kitchen see
          </div>
          <iframe
            title="Runsheet preview"
            src={beoUrl(effectiveBookingId, { format: 'html', nonce: previewNonce, hide: Array.from(printHide) })}
            className="w-full bg-white border border-gold/20 rounded shadow-sm"
            style={{ height: 'calc(100vh - 220px)' }}
          />
        </div>
      ) : (
      <div className={`max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 print:px-0 print:py-4 space-y-0 ${printColumns === 2 ? 'print-cols-2' : ''}`}>

        {/* ── Print Header ────────────────────────────────────────────────── */}
        <div className="hidden print:block mb-6 pb-4 border-b-2 border-ink">
          {/* Role banner — only on a "Print for a team" copy, so the sheet
              in someone's hand says plainly who it's for. */}
          {printRole && (
            <div
              className="mb-3 px-3 py-1.5 rounded-sm font-sans text-[11px] font-extrabold uppercase tracking-[0.28em] text-white"
              style={{ backgroundColor: printRole.key === 'kitchen' ? '#b07c25' : '#2f5488' }}
            >
              {printRole.label} runsheet
            </div>
          )}
          <div className="flex items-start justify-between">
            <div>
              <div className="font-sans text-[11px] font-extrabold uppercase tracking-[0.32em] text-[var(--brand)] mb-1.5">RUNSHEET{sheetId ? ` · BEO #${sheetId}` : ""}</div>
              <div className="font-serif text-3xl font-semibold text-ink tracking-[-0.01em]">{title}</div>
            </div>
            <div className="text-right">
              <div className="font-bebas text-xs tracking-widest text-ink/75 mb-1">PREPARED BY</div>
              <div className="font-dm text-sm font-semibold">{venueName || "VenueFlowHQ"}</div>
              <div className="font-dm text-xs text-ink/80">{new Date().toLocaleDateString("en-NZ", { day: "numeric", month: "long", year: "numeric" })}</div>
            </div>
          </div>
        </div>

        {/* ── Section rail / quick-jump (replaces the six tabs) ──────────── */}
        {/* Mobile: sticky horizontal quick-jump chips */}
        {/* Sits right under the toolbar. It used to stick at 100px, under the
            (then sticky) event title bar, so the two overlapped and the page
            showed through. On a phone only the toolbar and these stick. */}
        <div className="md:hidden sticky top-14 z-30 -mx-4 sm:-mx-6 px-4 py-2 bg-cream border-b border-gold/20 flex gap-2 overflow-x-auto no-print">
          {RUNSHEET_SECTIONS.map(s => (
            <button
              key={s.id}
              onClick={() => scrollToSection(s.id)}
              className={`flex shrink-0 items-center gap-1.5 px-3 min-h-[40px] rounded-full font-bebas tracking-widest text-[11px] transition-colors ${
                activeSection === s.id ? 'bg-[#2f5488] text-white' : 'bg-forest/5 text-ink/75'
              }`}
            >
              {s.icon} {s.label}
            </button>
          ))}
        </div>

        <div className="grid md:grid-cols-[210px_minmax(0,1fr)] gap-6 lg:gap-8 items-start mt-2 print:block">
          {/* Desktop section rail + setup nudge */}
          <nav className="hidden md:block sticky top-[120px] self-start no-print space-y-4">
            <div>
              <div className="font-bebas tracking-[0.2em] text-[11px] text-forest px-2 mb-2">SECTIONS</div>
              <div className="flex flex-col gap-0.5">
                {RUNSHEET_SECTIONS.map(s => {
                  const on = activeSection === s.id;
                  const ready = sectionReady[s.id];
                  return (
                    <button
                      key={s.id}
                      onClick={() => scrollToSection(s.id)}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded-sm text-left transition-colors ${
                        on ? 'bg-forest/10 text-[#2f5488]' : 'text-ink/75 hover:text-ink hover:bg-forest/5'
                      }`}
                    >
                      <span className={on ? 'text-[#2f5488]' : 'text-ink/75'}>{s.icon}</span>
                      <span className={`flex-1 font-dm text-sm ${on ? 'font-semibold' : 'font-medium'}`}>{s.label}</span>
                      <span className={`w-1.5 h-1.5 rounded-full ${ready ? 'bg-[#2f5488]' : 'bg-gold/30'}`} />
                    </button>
                  );
                })}
              </div>
            </div>
            {/* Setup completeness nudge */}
            <div className="bg-linen/70 border border-gold/20 rounded-md p-3.5">
              <div className="flex items-center justify-between mb-2">
                <span className="font-bebas tracking-[0.2em] text-[11px] text-forest">SETUP</span>
                <span className="font-dm text-xs font-semibold text-ink/80">{readyCount}/{RUNSHEET_SECTIONS.length}</span>
              </div>
              <div className="h-1.5 rounded-full bg-gold/15 overflow-hidden">
                <div className="h-full bg-[#2f5488] transition-all" style={{ width: `${(readyCount / RUNSHEET_SECTIONS.length) * 100}%` }} />
              </div>
              {readyCount < RUNSHEET_SECTIONS.length ? (
                <div className="mt-3 flex flex-col gap-2">
                  {RUNSHEET_SECTIONS.filter(s => !sectionReady[s.id]).slice(0, 3).map(s => (
                    <button
                      key={s.id}
                      onClick={() => scrollToSection(s.id)}
                      className="min-h-[40px] max-md:min-h-[44px] flex items-center gap-2 font-dm text-xs text-ink/75 hover:text-forest text-left"
                    >
                      <span className="w-3 h-3 rounded-full border-[1.5px] border-gold/50 flex-none" />
                      Add {s.label.toLowerCase()}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="mt-3 flex items-center gap-1.5 font-dm text-xs text-forest">
                  <CheckSquare className="w-3.5 h-3.5" /> All sections ready
                </div>
              )}
            </div>
          </nav>

          {/* Document column — every section in one scroll */}
          <main id="rs-main" className="min-w-0 space-y-6">

        {/* ── Event Details Card ──────────────────────────────────────────── */}
        <section id="rb-details" className="scroll-mt-[120px] md:scroll-mt-[140px]">
        <div className="dante-card p-6 print:shadow-none print:border-0 print:mb-2 print:p-0">
          {/* Editorial event header — eyebrow + lifecycle status pill */}
          <div className="flex items-end justify-between gap-3 mb-2 no-print">
            <div className="font-sans text-[11px] font-extrabold uppercase tracking-[0.32em] text-primary">
              RUNSHEET{sheetId ? ` · BEO #${sheetId}` : ""}
            </div>
            <StatusBadge status={booking ? "confirmed" : "draft"} tone={booking ? "blue" : "grey"} label={booking ? "Confirmed" : "Draft"} />
          </div>
          {/* Editable title (venue / event name in Spectral) */}
          <div className="pb-4 no-print">
            <Input
              value={title}
              onChange={e => setTitle(e.target.value)}
              aria-label="Run sheet title"
              className="text-xl sm:text-2xl font-serif font-semibold text-ink tracking-[-0.01em] border-0 border-b-2 border-ink/15 focus-visible:border-forest rounded-none px-0 bg-transparent"
              placeholder="Event Runsheet Title"
            />
          </div>
          <SectionHead title="Event Details" className="mb-4 no-print" />

          <div>
            {/* Event details grid */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
              <div>
                <label htmlFor="rb-event-date" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DATE</label>
                <Input id="rb-event-date"
                  type="date"
                  value={eventDate}
                  onChange={e => setEventDate(e.target.value)}
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 no-print"
                />
                <div className="hidden print:block font-serif text-sm font-semibold [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]">{formattedEventDate || "—"}</div>
              </div>
              <div>
                <label htmlFor="rb-event-type" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">EVENT TYPE</label>
                <Input id="rb-event-type"
                  value={eventType}
                  onChange={e => setEventType(e.target.value)}
                  placeholder="Wedding, Birthday..."
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 no-print"
                />
                <div className="hidden print:block font-dm text-sm font-semibold">{eventType || "—"}</div>
              </div>
              {/* Full width on a phone: in a half-width column each space chip sat on its own row. */}
              <div className="col-span-2 md:col-span-1">
                <label id="rb-space-label" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">VENUE / SPACE</label>
                <div role="group" aria-labelledby="rb-space-label"><SpacePicker value={spaceName} onChange={setSpaceName} /></div>
                <div className="hidden print:block font-dm text-sm font-semibold">{spaceName || "—"}</div>
              </div>
              <div>
                <label htmlFor="rb-guests" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">GUESTS</label>
                <Input id="rb-guests"
                  type="number"
                  value={guestCount}
                  onChange={e => handleGuestCountChange(e.target.value)}
                  placeholder="0"
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 no-print font-serif [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]"
                />
                <div className="hidden print:block font-serif text-sm font-semibold [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]">{guestCount || "—"}</div>
              </div>
            </div>
            {/* The event (calendar, dashboard, Payments) and this sheet each hold a
                guest count. They normally move together, but an older sheet can
                disagree with its event and nothing said so — the calendar then
                kept showing the old number. Say so, and fix it in one click. */}
            {(() => {
              const eventPax = moneyBooking?.guestCount;
              const sheetPax = Number(guestCount);
              if (!effectiveBookingId || guestSyncPending || syncGuestCount.isPending || billingBookingFetching) return null;
              if (eventPax == null || !guestCount.toString().trim() || !Number.isFinite(sheetPax)) return null;
              if (Number(eventPax) === sheetPax) return null;
              return (
                <div role="status" className="no-print mb-4 border border-amber-300 bg-amber-50 px-3 py-2 font-dm text-xs text-ink flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>
                    <strong>Guest numbers don't match.</strong> This runsheet says {sheetPax}, but the event (calendar, dashboard, Payments) says {Number(eventPax)}.
                  </span>
                  <span className="flex gap-2">
                    <button type="button" onClick={() => syncGuestCount.mutate({ id: effectiveBookingId, guestCount: sheetPax, ...ownSheetEditor() } as any)}
                      className="font-bebas tracking-widest text-[11px] border border-forest/40 text-forest px-2 py-1 hover:bg-forest/5">
                      USE {sheetPax} EVERYWHERE
                    </button>
                    <button type="button" onClick={() => setGuestCount(String(Number(eventPax)))}
                      className="font-bebas tracking-widest text-[11px] border border-gold/40 text-ink px-2 py-1 hover:bg-gold/10">
                      USE {Number(eventPax)} EVERYWHERE
                    </button>
                  </span>
                </div>
              );
            })()}
            {/* Event time row — venue/space lives in the grid above; this is times only */}
            <div className="grid grid-cols-2 gap-4 mb-4 pt-3 border-t border-gold/20">
              <div>
                <label htmlFor="rb-start-time" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">START TIME</label>
                <Input id="rb-start-time"
                  type="time"
                  step={900}
                  value={eventStartTime}
                  onChange={e => setEventStartTime(roundTimeToQuarter(e.target.value))}
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 no-print font-serif [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]"
                />
                <div className="hidden print:block font-serif text-sm font-semibold [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]">{eventStartTime || "—"}</div>
              </div>
              <div>
                <label htmlFor="rb-end-time" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">END TIME</label>
                <Input id="rb-end-time"
                  type="time"
                  step={900}
                  value={eventEndTime}
                  onChange={e => setEventEndTime(roundTimeToQuarter(e.target.value))}
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 no-print font-serif [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]"
                />
                <div className="hidden print:block font-serif text-sm font-semibold [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]">{eventEndTime || "—"}</div>
              </div>
            </div>

            {/* Contact info row */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-gold/20">
              <div>
                <label htmlFor="rb-contact-name" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1 flex items-center gap-1"><User className="w-3 h-3" aria-hidden /> CLIENT NAME</label>
                <Input id="rb-contact-name"
                  value={contactName}
                  onChange={e => setContactName(e.target.value)}
                  placeholder="Client name..."
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 no-print"
                />
                <div className="hidden print:block font-dm text-sm">{contactName || "—"}</div>
              </div>
              <div>
                <label htmlFor="rb-contact-phone" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1 flex items-center gap-1"><Phone className="w-3 h-3" aria-hidden /> PHONE</label>
                <Input id="rb-contact-phone"
                  inputMode="tel"
                  value={contactPhone}
                  onChange={e => setContactPhone(e.target.value)}
                  placeholder="Phone number..."
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 no-print"
                />
                <div className="hidden print:block font-dm text-sm">{contactPhone || "—"}</div>
              </div>
              <div>
                <label htmlFor="rb-contact-email" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1 flex items-center gap-1"><Mail className="w-3 h-3" aria-hidden /> EMAIL</label>
                <Input id="rb-contact-email"
                  inputMode="email"
                  value={contactEmail}
                  onChange={e => setContactEmail(e.target.value)}
                  placeholder="Email address..."
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 no-print"
                />
                <div className="hidden print:block font-dm text-sm">{contactEmail || "—"}</div>
              </div>
            </div>

            {/* Deposit & balance — so staff can see what's already been paid and
                only collect the remaining balance (don't re-charge the deposit). */}
            {moneyBooking && (() => {
              const dep = Number((moneyBooking as any).depositNzd ?? 0);
              const paid = !!(moneyBooking as any).depositPaid;
              if (!(dep > 0 || paid)) return null;
              // The same balance the run sheet PDF prints (shared/eventBilling):
              // the larger of the booking total, minimum spend and the itemised
              // F&B + costs (incl. GST). No bar tab — drinks are billed on
              // consumption, on their own bill. The deposit comes off only when
              // it's applied to food or the total; by default it comes off drinks.
              const bal = eventBalance({
                fnb: fnbItems as any, costItems, gstInclusive,
                bookingTotal: (moneyBooking as any).totalNzd, minimumSpend: (moneyBooking as any).minimumSpend,
                depositAmount: dep, depositPaid: paid, depositApplied: (moneyBooking as any).billingDepositApplied,
                billingFood: (moneyBooking as any).billingFood, paidToDate,
              });
              const totalRef = bal.contractTotal;
              const balance = totalRef > 0 || bal.basis === 'contra' ? bal.balance : null;
              return (
                <div className={`mt-4 px-4 py-3 rounded border ${paid ? 'bg-forest/5 border-forest/40' : 'bg-amber-50 border-amber-300'}`}>
                  <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
                    <div>
                      <div className="font-bebas tracking-widest text-[11px] text-ink/75">DEPOSIT {paid ? '✓ PAID' : '— OUTSTANDING'}</div>
                      <div className="font-serif text-xl font-semibold text-ink leading-tight [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]">{dep > 0 ? currency(dep) : '—'}</div>
                    </div>
                    {balance != null && (() => {
                      // Three different numbers can win the max() above, and the
                      // balance means something different depending on which did.
                      // Naming the basis is what stops this figure reading as a
                      // contradiction of the Costs total further down the page.
                      const basis = bal.basis || 'itemised F&B + costs, incl. GST';
                      return (
                        <div>
                          <div className="font-bebas tracking-widest text-[11px] text-ink/75">BALANCE TO COLLECT</div>
                          <div className="font-serif text-xl font-semibold text-ink leading-tight [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]">{currency(balance)}</div>
                          <div className="font-dm text-xs text-ink/75 mt-0.5">{bal.basis === 'contra'
                            ? 'Contra event — food is not charged'
                            : <>of {currency(totalRef)} — {basis}{paid && dep > 0 && !bal.depositOffThisBill ? ' · deposit comes off the drinks bill' : ''}{bal.paidToDate > 0 ? ` · less ${currency(bal.paidToDate)} paid` : ''}</>}</div>
                        </div>
                      );
                    })()}
                    <div className={`font-dm text-xs ${paid ? 'text-forest' : 'text-amber-700'}`}>
                      {paid ? 'Deposit already received — only collect the balance, don’t re-charge it.' : 'Deposit not yet received.'}
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>

        </section>

        {/* ── Sortable Sections ────────────────────────────────────────────── */}
        <DndContext sensors={sectionSensors} collisionDetection={closestCenter} onDragEnd={handleSectionDragEnd}>
          <SortableContext items={sectionOrder} strategy={verticalListSortingStrategy}>
            {sectionOrder.map(sectionId => {
              const isHidden = hiddenSections.has(sectionId);

              if (sectionId === 'setup') return (
                <SortableSection key="setup" id="setup" label="Venue setup" reorderable={sectionOrder.length > 1}>
                  <div id="rb-setup" data-print-section="setup" className={`dante-card mb-6 scroll-mt-[120px] md:scroll-mt-[140px] print:shadow-none ${isHidden ? 'no-print' : ''}`}>
                    {/* Header */}
                    <div className="flex items-center no-print">
                      <button
                        onClick={() => !isHidden && setSetupSectionOpen(v => !v)}
                        className="flex-1 flex items-center gap-2 pl-6 pr-3 py-3 hover:bg-linen transition-colors text-left"
                      >
                        <Building2 className="w-4 h-4 text-forest flex-shrink-0" />
                        <span id="rb-setup-heading" className="font-bebas tracking-widest text-sm text-forest">VENUE SETUP</span>
                        {venueSetup && !isHidden && (() => {
                          // The setup note is rich text (stored as HTML); show it as plain words, not "<p>Long banquet…".
                          const plain = String(venueSetup).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
                          return plain ? <span className="text-xs text-ink/80 font-dm truncate max-w-[180px]">{plain.substring(0, 35)}{plain.length > 35 ? "…" : ""}</span> : null;
                        })()}
                        {isHidden && <span className="text-xs text-ink/75 font-dm italic">hidden from print</span>}
                      </button>
                      <div className="flex items-center gap-1 pr-3">
                        <button
                          onClick={() => toggleSectionHidden('setup')}
                          className="w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/65 hover:text-ink/80 hover:bg-linen transition-colors"
                          title={isHidden ? "Show Venue Setup on the runsheet" : "Hide Venue Setup from the runsheet"}
                          aria-label={isHidden ? "Show Venue Setup on the runsheet" : "Hide Venue Setup from the runsheet"}
                          aria-pressed={isHidden}
                        >
                          {isHidden ? <Eye className="w-4 h-4" aria-hidden /> : <EyeOff className="w-4 h-4" aria-hidden />}
                        </button>
                        {!isHidden && (
                          <button
                            onClick={() => setSetupSectionOpen(v => !v)}
                            className="w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/75 hover:text-ink hover:bg-linen transition-colors"
                            title={setupSectionOpen ? "Collapse Venue Setup" : "Expand Venue Setup"}
                            aria-label={setupSectionOpen ? "Collapse Venue Setup" : "Expand Venue Setup"}
                            aria-expanded={setupSectionOpen}
                          >
                            {setupSectionOpen ? <ChevronUp className="w-4 h-4" aria-hidden /> : <ChevronDown className="w-4 h-4" aria-hidden />}
                          </button>
                        )}
                      </div>
                    </div>
                    {/* Print header */}
                    <div className="hidden print:flex items-center gap-2 px-5 py-2 border-b border-gold/50 bg-[var(--brand)]">
                      <Building2 className="w-4 h-4 text-white" />
                      <span className="font-bebas tracking-widest text-sm text-white">VENUE SETUP</span>
                    </div>
                    {/* Body */}
                    {!isHidden && setupSectionOpen && (
                      <div className="px-5 pb-4 pt-2 space-y-3 no-print">
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-bebas tracking-widest text-[11px] text-ink/75">QUICK FILL TEMPLATES</span>
                          <button
                            onClick={openSetupManager}
                            className="min-h-[40px] max-md:min-h-[44px] flex items-center gap-1.5 font-dm text-xs text-forest hover:text-forest transition-colors min-h-[44px] px-1"
                          >
                            <Settings2 className="w-3.5 h-3.5" aria-hidden /> Customise
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {activeSetupTemplates.map(t => (
                            <button
                              key={t.label}
                              onClick={() => setVenueSetup(t.value)}
                              className="text-xs font-dm px-3 min-h-[44px] rounded-sm border border-forest/30 text-forest hover:bg-forest/5 transition-colors"
                            >
                              {t.label}
                            </button>
                          ))}
                        </div>
                        <div>
                          <label htmlFor="rb-setup-summary" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">SETUP SUMMARY (ONE LINE)</label>
                          <input id="rb-setup-summary"
                            value={setupSummary}
                            onChange={e => setSetupSummary(e.target.value)}
                            placeholder="One line — e.g. 'Seated · 2 × tables of 8'"
                            className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9"
                          />
                        </div>
                        <RichTextarea
                          labelledBy="rb-setup-heading"
                          value={venueSetup}
                          onChange={setVenueSetup}
                          placeholder="Describe the room layout, table arrangement, AV setup, decorations, bar position, dance floor, stage..."
                          minHeight="72px"
                          className="no-print"
                        />
                      </div>
                    )}
                    {!isHidden && venueSetup && (
                      <div className="hidden print:block px-5 py-3 font-dm text-sm vf-rich-content" dangerouslySetInnerHTML={{ __html: safeHtml(venueSetup) }} />
                    )}
                  </div>
                </SortableSection>
              );

              // Dietaries now live inside the F&B tab as a sub-tab — skip top-level rendering.
              if (sectionId === 'dietary') return null;
              // (legacy block kept below but unreachable; renderable if needed in future)
              if (false && sectionId === 'dietary') return (
                <SortableSection key="dietary" id="dietary" label="Dietary requirements" reorderable={sectionOrder.length > 1}>
                  <div className={`dante-card mb-4 print:shadow-none ${isHidden ? 'no-print' : ''}`}>
                    {/* Header */}
                    <div className="flex items-center no-print">
                      <button
                        onClick={() => !isHidden && setDietarySectionOpen(v => !v)}
                        className="flex-1 flex items-center gap-2 pl-6 pr-3 py-3 hover:bg-linen transition-colors text-left"
                      >
                        <Leaf className="w-4 h-4 text-forest flex-shrink-0" />
                        <span className="font-bebas tracking-widest text-sm text-forest">DIETARY REQUIREMENTS</span>
                        {dietaries.length > 0 && !isHidden && (
                          <span className="bg-forest text-cream text-xs font-bebas px-2 py-0.5">{dietaries.length}</span>
                        )}
                        {isHidden && <span className="text-xs text-ink/75 font-dm italic">hidden from print</span>}
                      </button>
                      <div className="flex items-center gap-1 pr-3">
                        <button
                          onClick={() => toggleSectionHidden('dietary')}
                          className="p-1.5 text-ink/65 hover:text-ink/75 transition-colors"
                          title={isHidden ? "Show section" : "Hide from runsheet"}
                        >
                          {isHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        </button>
                        {!isHidden && (
                          <button aria-label="Toggle dietary section" onClick={() => setDietarySectionOpen(v => !v)} className="p-1 text-ink/75">
                            {dietarySectionOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                          </button>
                        )}
                      </div>
                    </div>
                    {/* Print header */}
                    <div className="hidden print:flex items-center gap-2 px-5 py-2 border-b border-gold/50 bg-[var(--brand)]">
                      <Leaf className="w-4 h-4 text-white" />
                      <span className="font-bebas tracking-widest text-sm text-white">DIETARY REQUIREMENTS</span>
                    </div>
                    {/* Body */}
                    {!isHidden && dietarySectionOpen && (
                      <div className="px-5 pb-4 pt-2 space-y-4 no-print">
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-bebas tracking-widest text-[11px] text-ink/75">QUICK ADD</span>
                          <button
                            onClick={openDietaryManager}
                            className="flex items-center gap-1.5 font-dm text-xs text-forest hover:text-forest transition-colors min-h-[44px] px-1"
                          >
                            <Settings2 className="w-3.5 h-3.5" aria-hidden /> Customise options
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {activeDietaryOptions.map(d => (
                            <button
                              key={d}
                              onClick={() => {
                                if (!dietaries.find(x => x.name === d)) {
                                  setDietaries(prev => [...prev, { name: d, count: 1 }]);
                                }
                              }}
                              className={`text-xs font-bebas tracking-widest px-3 py-1.5 border transition-colors ${
                                dietaries.find(x => x.name === d)
                                  ? "bg-forest text-cream border-forest"
                                  : "border-forest/30 text-forest hover:bg-forest/5"
                              }`}
                            >
                              {d}
                            </button>
                          ))}
                        </div>
                        {(dietaryTidy.swapped > 0 || dietaryTidy.duplicates > 0) && (
                          <div className="flex items-start gap-2.5 rounded-sm border border-amber-300 bg-amber-50 px-3 py-2.5 mb-2">
                            <AlertTriangle className="w-4 h-4 text-amber-700 flex-none mt-0.5" aria-hidden />
                            <div className="flex-1 min-w-0">
                              <p className="font-dm text-[12px] text-amber-900 leading-relaxed">
                                <b className="font-semibold">These won&rsquo;t group on the BEO.</b>{' '}
                                {dietaryTidy.swapped > 0 && (
                                  <>{dietaryTidy.swapped} row{dietaryTidy.swapped !== 1 ? 's have' : ' has'} the guest&rsquo;s name where the requirement should be
                                  {dietaryTidy.duplicates > 0 ? ', and ' : '. '}</>
                                )}
                                {dietaryTidy.duplicates > 0 && (
                                  <>{dietaryTidy.duplicates} row{dietaryTidy.duplicates !== 1 ? 's repeat' : ' repeats'} a requirement already listed. </>
                                )}
                                The kitchen sees one line per guest instead of a count.
                              </p>
                            </div>
                            <button
                              onClick={tidyDietaries}
                              className="flex-none font-dm text-xs font-semibold text-amber-900 border border-amber-400 hover:bg-amber-100 rounded-sm px-2.5 min-h-[44px] transition-colors"
                            >
                              Tidy them up
                            </button>
                          </div>
                        )}
                        {dietaries.length > 0 && (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {dietaries.map((d, idx) => (
                              <div key={idx} className="border border-gold/20 bg-linen/40 p-3 group relative">
                                <button
                                  onClick={() => removeDietary(idx)}
                                  aria-label="Remove dietary requirement"
                                  className="absolute top-2 right-2 text-ink/65 hover:text-red-500 transition-colors no-print opacity-100 md:opacity-0 md:group-hover:opacity-100"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                                <div className="flex items-end gap-2 mb-2">
                                  <input
                                    type="number" min={1}
                                    value={d.count}
                                    onChange={e => updateDietary(idx, "count", Number(e.target.value))}
                                    className="font-serif text-3xl font-semibold text-forest [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em] bg-transparent border-0 focus:outline-none w-16 no-print leading-none"
                                  />
                                  <div className="hidden print:block font-serif text-3xl font-semibold text-forest [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em] leading-none">{d.count}</div>
                                  <span className="font-bebas tracking-widest text-xs text-ink/75 mb-1">GUESTS</span>
                                </div>
                                <input
                                  value={d.name}
                                  onChange={e => updateDietary(idx, "name", e.target.value)}
                                  className="font-dm text-sm font-semibold text-ink bg-transparent border-0 focus:outline-none w-full no-print"
                                />
                                <div className="hidden print:block font-dm text-sm font-semibold text-ink">{d.name}</div>
                                <input
                                  value={d.notes ?? ""}
                                  onChange={e => updateDietary(idx, "notes", e.target.value)}
                                  placeholder="Notes..."
                                  className="w-full font-dm text-xs text-ink/75 bg-transparent border-0 focus:outline-none mt-0.5 placeholder:text-ink/50 no-print"
                                />
                                {d.notes && <div className="hidden print:block font-dm text-xs text-ink/75 mt-0.5">{d.notes}</div>}
                                {/* Named guests with this dietary */}
                                <div className="mt-2 pt-2 border-t border-gold/10 no-print">
                                  {(d.names ?? []).length > 0 && (
                                    <div className="flex flex-wrap gap-1 mb-1">
                                      {(d.names ?? []).map((nm, ni) => (
                                        <span key={ni} className="inline-flex items-center gap-1 bg-white border border-gold/50 rounded-sm px-1.5 py-0.5 font-dm text-xs text-ink/80">
                                          {nm}
                                          <button aria-label="Remove name" onClick={() => removeDietaryName(idx, ni)} className="text-ink/75 hover:text-red-500"><X className="w-2.5 h-2.5" /></button>
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                  <input
                                    value={dietNameDraft[idx] ?? ""}
                                    onChange={e => setDietNameDraft(prev => ({ ...prev, [idx]: e.target.value }))}
                                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addDietaryName(idx, dietNameDraft[idx] ?? ""); setDietNameDraft(prev => ({ ...prev, [idx]: "" })); } }}
                                    placeholder="+ Add guest name"
                                    className="w-full font-dm text-xs text-ink bg-transparent border-0 focus:outline-none placeholder:text-forest"
                                  />
                                </div>
                                {(d.names ?? []).length > 0 && <div className="hidden print:block font-dm text-xs text-ink/80 mt-0.5">{(d.names ?? []).join(', ')}</div>}
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex gap-2">
                          <Input
                            value={newDietary.name}
                            onChange={e => setNewDietary(prev => ({ ...prev, name: e.target.value }))}
                            placeholder="Add requirement..."
                            className="flex-1 rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm"
                            onKeyDown={e => e.key === "Enter" && addDietary()}
                          />
                          <Input
                            type="number" min={1}
                            value={newDietary.count}
                            onChange={e => setNewDietary(prev => ({ ...prev, count: e.target.value }))}
                            placeholder="Count"
                            className="w-20 rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm"
                          />
                          <Input
                            value={newDietary.notes}
                            onChange={e => setNewDietary(prev => ({ ...prev, notes: e.target.value }))}
                            placeholder="Notes (optional)"
                            className="flex-1 rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm"
                          />
                          <Button
                            onClick={addDietary}
                            className="bg-forest hover:bg-forest/90 text-cream rounded-sm font-bebas tracking-widest text-xs gap-1"
                          >
                            <Plus className="w-3 h-3" /> ADD
                          </Button>
                        </div>
                        {dietaries.length === 0 && (
                          <div className="text-center py-3 text-ink/75 font-dm text-sm">No dietary requirements recorded</div>
                        )}
                      </div>
                    )}
                    {/* Print view */}
                    {!isHidden && dietaries.length > 0 && (
                      <div className="hidden print:block px-5 py-3">
                        <div className="flex flex-wrap gap-2">
                          {dietaries.map((d, i) => (
                            <div key={i} className="border border-gold/50 px-3 py-1.5 text-sm font-dm">
                              <span className="font-semibold">{d.count}×</span> {d.name}
                              {d.notes && <span className="text-ink/80 ml-1">— {d.notes}</span>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </SortableSection>
              );

              return null;
            })}
          </SortableContext>
        </DndContext>


        {/* ── Dietary & allergies — surfaced for safety ───────────────────── */}
        {dietaries.length > 0 && (
          <div className="no-print flex items-start gap-3 bg-[#fbecea] border border-[#eccfca] rounded-md px-4 py-3">
            <AlertCircle className="w-5 h-5 text-[#c0392b] flex-none mt-0.5" />
            <div className="flex-1 min-w-0 font-dm text-[13px] text-[#5e2018] leading-relaxed">
              <b className="text-[#c0392b] font-semibold">
                {dietaries.reduce((n, d) => n + (Number(d.count) || 1), 0)} dietary cover{dietaries.reduce((n, d) => n + (Number(d.count) || 1), 0) !== 1 ? 's' : ''}
              </b>
              {' · '}
              {dietaries.slice(0, 4).map((d, i) => (
                <span key={i}>
                  {i > 0 ? ', ' : ''}
                  <span className="font-semibold">{d.count}×</span> {d.name}
                </span>
              ))}
              {dietaries.length > 4 && <span> +{dietaries.length - 4} more</span>}
              <span className="text-[#5e2018]/70"> — brief the floor before service.</span>
            </div>
            <button
              onClick={() => { setDietarySectionOpen(true); document.getElementById('rb-fnb')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' }); }}
              className="flex-none font-dm text-xs font-semibold text-[#a13226] border border-[#eccfca] hover:bg-[#f7ddd8] rounded-sm px-2.5 min-h-[44px] transition-colors"
            >
              Manage
            </button>
          </div>
        )}

        {/* ── TIMELINE SECTION ────────────────────────────────────────────── */}
        <section id="rb-timeline" className="scroll-mt-[120px] md:scroll-mt-[140px]">
          <div data-print-section="timeline" className="dante-card border-t-0 print:shadow-none">
            {/* Timeline header */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 py-3 border-b border-gold/20 no-print">
              <div className="flex items-center gap-3">
                <h2 className="font-sans text-[11px] tracking-[0.2em] font-extrabold uppercase text-ink/75 whitespace-nowrap">EVENT TIMELINE</h2>
                {items.length > 0 && (() => {
                  const sorted = [...items].sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
                  const first = sorted[0]; const last = sorted[sorted.length - 1];
                  return (
                    <span className="font-serif text-sm text-ink/80 [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]">
                      {formatTime12(first.time)} – {formatTime12(addMinutes(last.time, last.duration))}
                    </span>
                  );
                })()}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => { setShowPasteImport(true); setParsedData(null); setPasteText(''); }}
                  className="whitespace-nowrap min-h-[40px] max-md:min-h-[44px] font-dm text-xs text-ink/80 hover:text-forest flex items-center gap-1.5 transition-colors border border-ink/20 rounded-sm px-3 min-h-[44px] hover:bg-forest/5 hover:border-forest/40"
                >
                  <FileText className="w-3.5 h-3.5" aria-hidden /> Import from text
                </button>
                <button
                  onClick={addItem}
                  className="whitespace-nowrap min-h-[40px] max-md:min-h-[44px] font-dm text-xs font-semibold text-forest hover:text-forest flex items-center gap-1.5 transition-colors border border-forest/30 rounded-sm px-3 min-h-[44px] hover:bg-forest/5"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden /> Add item
                </button>
              </div>
            </div>

            {/* Print timeline header */}
            <div className="hidden print:flex items-center gap-2 px-5 py-2 border-b border-gold/50 bg-[var(--brand)]">
              <Clock className="w-4 h-4 text-white" />
              <span className="font-bebas tracking-widest text-sm text-white">EVENT TIMELINE</span>
            </div>

            {/* Event notes — at top */}
            <div data-print-section="notes" className="px-5 py-3 border-b border-gold/20 bg-linen/30">
              <label id="rb-event-notes-label" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1.5">EVENT NOTES</label>
              <RichTextarea
                labelledBy="rb-event-notes-label"
                value={notes}
                onChange={setNotes}
                placeholder="Any additional notes for the event..."
                minHeight="56px"
                className="no-print"
              />
              {notes && <div className="hidden print:block font-dm text-sm vf-rich-content" dangerouslySetInnerHTML={{ __html: safeHtml(notes) }} />}
            </div>

            {items.length === 0 ? (
              <div className="text-center py-20 text-ink/75 font-dm text-sm">
                <Clock className="w-12 h-12 mx-auto mb-4 opacity-15" />
                <p className="mb-1">No items yet.</p>
                <p className="text-ink/75 text-xs">Click "Add Item" above to build your runsheet timeline.</p>
              </div>
            ) : (
              <div className="divide-y divide-gold/20">
                {items
                  .map((it, i) => ({ it, i }))
                  // Sort chronologically by time for display. We keep the
                  // original index `i` so updateItemField / moveItem /
                  // removeItem keep targeting the right row in state.
                  .sort((a, b) => (a.it.time ?? '').localeCompare(b.it.time ?? ''))
                  .map(({ it: item, i: idx }, pos, arr) => {
                  const key = getItemKey(item);
                  const isExpanded = expandedItem === key;
                  const isLastRow = pos === arr.length - 1;
                  const endTime = addMinutes(item.time, item.duration);
                  const catInfo = CATEGORIES.find(c => c.value === item.category);
                  const hlBg = item.highlight ? item.highlight : undefined;
                  // Live "NOW" detection — highlight the item currently in progress
                  const itemStart = timeToMinutes(item.time);
                  const itemEnd = itemStart >= 0 ? itemStart + (item.duration || 0) : -1;
                  const isNow = isToday && itemStart >= 0 && currentTimeMinutes >= itemStart && currentTimeMinutes < itemEnd;
                  const isPast = isToday && itemEnd >= 0 && currentTimeMinutes >= itemEnd;
                  return (
                    <div
                      key={key}
                      data-rod-owner={rodOwnerFor(item.category)}
                      className={`group transition-colors print:hover:bg-transparent ${
                        isNow ? 'bg-emerald-50 ring-2 ring-emerald-500 ring-inset relative z-10' :
                        isPast ? 'opacity-50 hover:opacity-100' :
                        'hover:bg-linen/50'
                      }`}
                      style={hlBg ? { backgroundColor: hlBg } : undefined}
                    >
                      {/* Main row — on a phone the move/copy/delete buttons wrap onto
                          their own line, so the title keeps the width it needs
                          (they used to squeeze it to nothing). */}
                      <div className="flex flex-wrap md:flex-nowrap items-center gap-0 print:gap-3">
                        {/* Run-of-day timeline node — a coloured dot on a vertical
                            connector line (deep blue normally, red for flagged /
                            key moments), so the run of day reads as one thread. */}
                        <div className="flex-none w-5 self-stretch flex flex-col items-center pt-[15px] no-print" aria-hidden>
                          <span className={`size-2.5 rounded-full ring-2 ring-cream flex-none ${item.highlight ? 'bg-destructive shadow-[0_0_0_1.5px_var(--destructive)]' : 'bg-primary shadow-[0_0_0_1.5px_var(--primary)]'}`} />
                          {!isLastRow && <span className="w-0.5 flex-1 min-h-3 bg-gold/25 mt-1.5" />}
                        </div>
                        {/* Time column — wider + bolder for service-time scannability */}
                        <div className={`w-[116px] flex-shrink-0 px-3 py-3 border-r border-gold/15 print:border-0 relative ${isNow ? 'bg-emerald-100' : ''}`}>
                          {isNow && (
                            <span className="no-print absolute -top-1 left-1/2 -translate-x-1/2 bg-emerald-600 text-white text-[11px] font-bebas tracking-widest px-1.5 py-0.5 rounded-sm shadow-sm">NOW</span>
                          )}
                          {/* Screen: show the 12-hour time (never clipped); native picker overlaid for editing */}
                          <div className="relative no-print">
                            <div className={`font-serif text-base font-semibold leading-tight whitespace-nowrap [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em] ${isNow ? 'text-emerald-700' : 'text-ink'}`}>{formatTime12(item.time)}</div>
                            <input
                              type="time"
                              value={item.time}
                              onChange={e => updateItemField(idx, "time", e.target.value)}
                              aria-label={`Start time for ${item.title || 'this moment'}`}
                              title="Click to set the time"
                              // The input is transparent (the styled 12-hour time
                              // shows behind it), so the native clock icon is
                              // hidden — open the picker explicitly on click so
                              // the field is actually selectable on desktop. Not
                              // on focus: the open picker swallowed Tab, so a
                              // keyboard couldn't get past the timeline. From the
                              // keyboard the field shows itself instead (type the
                              // time, or Enter for the picker); a click keeps the
                              // styled time showing, as before. The native clock
                              // button is hidden: it was an invisible extra Tab
                              // stop, and click / Enter open the picker anyway.
                              onClick={e => { try { (e.currentTarget as any).showPicker?.(); } catch {} }}
                              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); try { (e.currentTarget as any).showPicker?.(); } catch {} } }}
                              onPointerDown={e => { e.currentTarget.dataset.pointer = ''; }}
                              onBlur={e => { delete e.currentTarget.dataset.pointer; }}
                              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer bg-white text-ink font-dm text-sm rounded-sm [&:focus:not([data-pointer])]:opacity-100 [&::-webkit-calendar-picker-indicator]:hidden"
                            />
                          </div>
                          <div className="hidden print:block font-serif text-base font-semibold tracking-[-0.01em] whitespace-nowrap [font-variant-numeric:tabular-nums_lining-nums]">{formatTime12(item.time)}</div>
                          {item.duration > 0 && (
                            <div className={`text-xs font-dm no-print ${isNow ? 'text-emerald-700/70 font-semibold' : 'text-ink/75'}`}>{item.duration}m</div>
                          )}
                        </div>

                        {/* Title & description */}
                        <div className="flex-1 px-3 py-2 min-w-0">
                          <AutoGrowField
                            singleLine
                            value={item.title}
                            onChange={v => updateItemField(idx, "title", v)}
                            placeholder="Item title..."
                            aria-label="Moment title"
                            className={`w-full font-sans text-sm text-ink bg-transparent border-0 focus:outline-none no-print ${item.bold ? 'font-bold' : 'font-semibold'} ${item.italic ? 'italic' : ''}`}
                          />
                          <div className={`hidden print:block font-dm text-sm ${item.bold ? 'font-bold' : 'font-semibold'} ${item.italic ? 'italic' : ''}`}>{item.title || "—"}</div>
                          {/* The note field only takes up room when there IS a
                              note. Empty rows used to carry a permanent grey
                              "Notes / details…" line, which read as content and
                              doubled the height of every row on the page. */}
                          {(item.description || notingItem === key) ? (
                            <AutoGrowField
                              value={item.description ?? ""}
                              onChange={v => updateItemField(idx, "description", v)}
                              onBlur={() => setNotingItem(null)}
                              autoFocus={notingItem === key && !item.description}
                              placeholder="Notes / details…"
                              aria-label={`Notes for ${item.title || 'this moment'}`}
                              className="w-full font-dm text-xs text-ink/80 bg-transparent border-0 focus:outline-none placeholder:text-ink/50 mt-0.5 no-print"
                            />
                          ) : (
                            <button
                              onClick={() => setNotingItem(key)}
                              className="no-print mt-0.5 font-dm text-xs text-ink/65 opacity-0 focus:opacity-100 group-hover:opacity-100 hover:text-forest transition-opacity"
                              aria-label={`Add a note to ${item.title || 'this moment'}`}
                            >
                              + Add note
                            </button>
                          )}
                          {item.description && <div className="hidden print:block font-dm text-xs text-ink/80 mt-0.5 whitespace-normal">{item.description}</div>}
                        </div>

                        {/* Assigned to — editorial owner tag on a colour-tinted
                            chip, coloured by the moment's category owner */}
                        {item.assignedTo && (
                          <div className="px-3 py-3 hidden md:block print:block">
                            <span
                              className="inline-flex items-center gap-1 font-sans text-[11px] font-extrabold uppercase tracking-[0.1em] rounded-sm px-1.5 py-0.5 print:px-0 print:bg-transparent"
                              style={{ color: categoryTone(item.category), backgroundColor: `color-mix(in srgb, ${categoryTone(item.category)} 12%, transparent)` }}
                            >
                              <Users className="w-3 h-3" />{item.assignedTo}
                            </span>
                          </div>
                        )}


                        {/* Actions */}
                        <div className="w-full md:w-auto flex items-center justify-end gap-0.5 px-2 pb-1 md:py-3 no-print opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
                          <button
                            onClick={() => moveItem(idx, 'up')}
                            disabled={idx === 0}
                            className="w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/75 hover:text-ink hover:bg-linen disabled:opacity-20 transition-colors"
                            title={`Move "${item.title || 'this moment'}" earlier`}
                            aria-label={`Move "${item.title || 'this moment'}" earlier`}
                          >
                            <MoveUp className="w-4 h-4" aria-hidden />
                          </button>
                          <button
                            onClick={() => moveItem(idx, 'down')}
                            disabled={idx === items.length - 1}
                            className="w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/75 hover:text-ink hover:bg-linen disabled:opacity-20 transition-colors"
                            title={`Move "${item.title || 'this moment'}" later`}
                            aria-label={`Move "${item.title || 'this moment'}" later`}
                          >
                            <MoveDown className="w-4 h-4" aria-hidden />
                          </button>
                          <button
                            onClick={() => duplicateItem(idx)}
                            className="w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/75 hover:text-ink hover:bg-linen transition-colors"
                            title={`Duplicate "${item.title || 'this moment'}"`}
                            aria-label={`Duplicate "${item.title || 'this moment'}"`}
                          >
                            <Copy className="w-4 h-4" aria-hidden />
                          </button>
                          <button
                            onClick={() => setExpandedItem(isExpanded ? null : key)}
                            aria-label={isExpanded ? 'Hide details' : 'Show details'}
                            aria-expanded={isExpanded}
                            title={isExpanded ? 'Hide details' : 'Show details'}
                            className="w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/75 hover:text-ink hover:bg-linen transition-colors"
                          >
                            {isExpanded ? <ChevronUp className="w-4 h-4" aria-hidden /> : <ChevronDown className="w-4 h-4" aria-hidden />}
                          </button>
                          <button
                            onClick={() => removeItem(idx)}
                            aria-label={`Remove "${item.title || 'this moment'}"`}
                            title={`Remove "${item.title || 'this moment'}"`}
                            className="w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/75 hover:bg-[#b3261e]/10 hover:text-[#b3261e] transition-colors"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden />
                          </button>
                        </div>
                      </div>

                      {/* Expanded detail row */}
                      {isExpanded && (
                        <div className="border-t border-gold/15 px-5 py-4 space-y-4 bg-linen/30 no-print">
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                            <div>
                              <label htmlFor={`rb-item-${idx}-duration`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DURATION (MINS)</label>
                              <Input id={`rb-item-${idx}-duration`}
                                type="text"
                                inputMode="numeric"
                                value={item.duration > 0 ? String(item.duration) : ''}
                                placeholder="—"
                                onChange={e => {
                                  const raw = e.target.value.replace(/[^\d]/g, '');
                                  updateItemField(idx, "duration", raw === '' ? 0 : Number(raw));
                                }}
                                className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                              />
                            </div>
                            <div>
                              <label htmlFor={`rb-item-${idx}-category`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">CATEGORY</label>
                              <select id={`rb-item-${idx}-category`}
                                value={item.category}
                                onChange={e => updateItemField(idx, "category", e.target.value)}
                                className="w-full border border-gold/20 rounded-sm px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9"
                              >
                                {CATEGORIES.map(c => (
                                  <option key={c.value} value={c.value}>{c.label}</option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label htmlFor={`rb-item-${idx}-assigned`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">ASSIGNED TO</label>
                              <Input id={`rb-item-${idx}-assigned`}
                                value={item.assignedTo ?? ""}
                                onChange={e => updateItemField(idx, "assignedTo", e.target.value)}
                                placeholder="Staff member..."
                                className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                              />
                            </div>
                            <div>
                              <label htmlFor={`rb-item-${idx}-notes`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">NOTES</label>
                              <Input id={`rb-item-${idx}-notes`}
                                value={item.description ?? ""}
                                onChange={e => updateItemField(idx, "description", e.target.value)}
                                placeholder="Additional notes..."
                                className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                              />
                            </div>
                          </div>
                          {/* Style controls */}
                          <div className="flex items-center gap-3">
                            <span className="font-bebas tracking-widest text-[11px] text-ink/75">STYLE</span>
                            <button
                              onClick={() => updateItemField(idx, "bold", !item.bold)}
                              aria-pressed={!!item.bold}
                              className={`font-bold text-xs min-w-[44px] min-h-[44px] border rounded-sm transition-colors font-dm ${item.bold ? 'bg-ink text-white border-ink' : 'bg-white text-ink/80 border-gold/20 hover:border-ink/30'}`}
                              title="Bold" aria-label="Bold"
                            >B</button>
                            <button
                              onClick={() => updateItemField(idx, "italic", !item.italic)}
                              aria-pressed={!!item.italic}
                              className={`italic text-xs min-w-[44px] min-h-[44px] border rounded-sm transition-colors font-dm ${item.italic ? 'bg-ink text-white border-ink' : 'bg-white text-ink/80 border-gold/20 hover:border-ink/30'}`}
                              title="Italic" aria-label="Italic"
                            >I</button>
                            <span className="font-bebas tracking-widest text-[11px] text-ink/75 ml-2">HIGHLIGHT</span>
                            {[
                              { label: 'None', value: '' },
                              { label: 'Blue', value: '#e8edf6' },
                              { label: 'Amber', value: '#f7efdd' },
                              { label: 'Red', value: '#fbecea' },
                              { label: 'Cream', value: '#f4efe6' },
                            ].map(({ label, value }) => (
                              <button
                                key={label}
                                onClick={() => updateItemField(idx, "highlight", value || undefined)}
                                title={`Highlight: ${label}`}
                                aria-label={`Highlight: ${label}`}
                                aria-pressed={(item.highlight ?? '') === value}
                                className="w-11 h-11 inline-flex items-center justify-center rounded-sm hover:bg-linen transition-colors"
                              >
                                <span
                                  aria-hidden
                                  className={`w-5 h-5 border-2 rounded-full transition-all block ${(item.highlight ?? '') === value ? 'border-ink scale-110' : 'border-gold/20'}`}
                                  style={{ backgroundColor: value || '#ffffff' }}
                                />
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Footer / payment notes — editor only. The note itself prints in
                the dedicated "Print footer" at the foot of the document, so this
                whole block is no-print (its label + hint used to leak onto the
                page, and its echo double-printed the footer). */}
            <div className="px-5 py-4 border-t border-gold/20 no-print">
              <label id="rb-footer-note-label" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">FOOTER NOTE</label>
              <p className="font-dm text-xs text-ink/65 mb-2">Shown at the bottom of the runsheet — a closing note or terms. Payment terms live in Payment Notes, so they don't need repeating here.</p>
              {/* Read-only echo of the single source. Stops the same sentence
                  being typed into two fields and drifting out of step. */}
              {paymentNotes && (
                <div className="mb-2 flex items-start gap-2 rounded-sm border border-gold/20 bg-linen/40 px-3 py-2">
                  <Info className="w-3.5 h-3.5 text-ink/65 flex-none mt-0.5" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="font-bebas tracking-widest text-[11px] text-ink/75 mb-0.5">PAYMENT NOTES — ALREADY ON THE RUNSHEET</div>
                    <div className="font-dm text-xs text-ink/75 whitespace-pre-wrap">{paymentNotes}</div>
                  </div>
                  <button
                    onClick={() => scrollToSection('costs')}
                    className="flex-none font-dm text-xs text-forest hover:underline min-h-[44px] px-1"
                  >
                    Edit in Costs
                  </button>
                </div>
              )}
              <RichTextarea
                labelledBy="rb-footer-note-label"
                value={footerText}
                onChange={setFooterText}
                placeholder="e.g. Final payment of $2,400 due on the day. Thank you for choosing us!"
                minHeight="72px"
                className="no-print"
              />
              {footerText && <div className="hidden print:block font-dm text-sm text-ink/75" dangerouslySetInnerHTML={{ __html: safeHtml(footerText) }} />}
            </div>
          </div>
        </section>

        {/* ── FOOD & BEVERAGE SECTION ─────────────────────────────────────── */}
        <section id="rb-fnb" className="scroll-mt-[120px] md:scroll-mt-[140px]">
        <div data-print-section="food">
          <div className="dante-card border-t-0 print:shadow-none">
            {/* F&B unified header */}
            <div className="px-4 sm:px-5 py-3 border-b border-gold/20 no-print space-y-3">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2">
                  <UtensilsCrossed className="w-4 h-4 text-gold" />
                  <span className="font-bebas tracking-widest text-sm text-ink">FOOD</span>
                  <span className="text-xs text-ink/75 font-dm">({fnbItems.length} items)</span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={() => {
                      const name = prompt('New course name (e.g. "Petit Fours", "Coffee & Tea"):')?.trim();
                      if (!name) return;
                      setFnbItems(prev => [...prev, { section: 'foh', course: name, dishName: '', qty: defaultCovers, dietary: '', serviceTime: '', staffAssigned: '', prepNotes: '', platingNotes: '', drinkCategory: '' } as any]);
                    }}
                    className="min-h-[40px] max-md:min-h-[44px] font-dm text-xs text-ink/80 hover:text-forest flex items-center gap-1.5 transition-colors border border-ink/20 rounded-sm px-3 min-h-[44px] hover:bg-forest/5 hover:border-forest/40"
                    title="Add a new course (e.g. Petit Fours, Coffee)"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden /> Add course
                  </button>
                  <button
                    onClick={() => { setShowFnbPaste(true); setFnbPasteText(''); setFnbParsedItems([]); }}
                    className="min-h-[40px] max-md:min-h-[44px] font-dm text-xs text-ink/80 hover:text-forest flex items-center gap-1.5 transition-colors border border-ink/20 rounded-sm px-3 min-h-[44px] hover:bg-forest/5 hover:border-forest/40"
                    title="Paste a menu and let AI split it into dishes"
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden /> AI paste
                  </button>
                </div>
              </div>

              {/* Column visibility — a labelled group of real switches. These
                  choose what PRINTS, so "off" has to read as hidden, not as
                  deleted (the old strikethrough read as "removed"). */}
              <fieldset className="flex items-center gap-1.5 flex-wrap">
                <legend className="sr-only">Show columns</legend>
                <span aria-hidden className="font-bebas tracking-widest text-[11px] text-ink/75 mr-1">SHOW COLUMNS</span>
                <ColumnSwitch label="Qty" checked={showQtyCol} onChange={() => setShowQtyCol(v => !v)} hint="Show the quantity / covers column" />
                <ColumnSwitch label="Price" checked={showPriceCol} onChange={() => setShowPriceCol(v => !v)} hint="Show each item's price on the CUSTOMER event pack. Staff and kitchen copies always show prices." />
                <ColumnSwitch label="Dietary" checked={showDietaryCol} onChange={() => setShowDietaryCol(v => !v)} hint="Show the dietary flags column" />
                <ColumnSwitch label="Service time" checked={showTimeCol} onChange={() => setShowTimeCol(v => !v)} hint="Show the service time column" />
                <ColumnSwitch label="Staff" checked={showStaffCol} onChange={() => setShowStaffCol(v => !v)} hint="Show the assigned staff column" />
                <ColumnSwitch label="Notes" checked={showPrepPlatingCol} onChange={() => setShowPrepPlatingCol(v => !v)} hint="Show the prep and plating notes column" />
              </fieldset>

              {/* Covers sanity check — non-blocking. */}
              {coversToCheck.length > 0 && (
                <div className="flex items-start gap-2 rounded-sm border border-amber-300 bg-amber-50 px-3 py-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 flex-none mt-0.5" aria-hidden />
                  <p className="font-dm text-[12px] text-amber-900 leading-relaxed">
                    <b className="font-semibold">Check covers</b> — {coversToCheck.length} dish{coversToCheck.length !== 1 ? 'es are' : ' is'} still set to 1 on a {guestCountNum}-guest event
                    {coversToCheck.length <= 4 ? `: ${coversToCheck.map(it => it.dishName || 'unnamed dish').join(', ')}` : ''}.
                    {' '}Tap <span className="font-semibold">×{guestCountNum} all guests</span> on a dish if it's for the whole room.
                  </p>
                </div>
              )}
            </div>

            {/* Sub-tab nav: F&B Items vs Dietaries */}
            <div className="flex border-b border-gold/20 no-print bg-linen/40">
              <button
                onClick={() => setFnbSubTab('items')}
                className={`px-5 py-2.5 font-bebas tracking-widest text-xs transition-colors flex items-center gap-2 ${
                  fnbSubTab === 'items'
                    ? 'bg-white text-amber-700 border-b-2 border-gold -mb-px'
                    : 'text-ink/75 hover:text-ink hover:bg-white/50'
                }`}
              >
                <UtensilsCrossed className="w-3.5 h-3.5" />
                MENU & SERVICE
                <span className={`text-xs px-1.5 py-0.5 rounded-sm ${fnbSubTab === 'items' ? 'bg-gold/15 text-amber-700' : 'bg-ink/5 text-ink/75'}`}>{fnbItems.length}</span>
              </button>
              <button
                onClick={() => setFnbSubTab('dietaries')}
                className={`px-5 py-2.5 font-bebas tracking-widest text-xs transition-colors flex items-center gap-2 ${
                  fnbSubTab === 'dietaries'
                    ? 'bg-white text-amber-700 border-b-2 border-gold -mb-px'
                    : 'text-ink/75 hover:text-ink hover:bg-white/50'
                }`}
              >
                <Leaf className="w-3.5 h-3.5" />
                DIETARY REQS
                <span className={`text-xs px-1.5 py-0.5 rounded-sm ${fnbSubTab === 'dietaries' ? 'bg-gold/15 text-amber-700' : 'bg-ink/5 text-ink/75'}`}>{dietaries.length}</span>
              </button>
            </div>

            {/* Dietaries sub-tab content */}
            {fnbSubTab === 'dietaries' && (
              <div className="px-5 pt-4 pb-5 space-y-4 no-print">
                <div className="flex items-center justify-between mb-1">
                  <div>
                    <span className="font-bebas tracking-widest text-sm text-forest">DIETARY REQUIREMENTS</span>
                    <p className="font-dm text-xs text-ink/75 mt-0.5">Tag each guest's dietary needs — surfaces in BEO and on the F&B print sheet.</p>
                  </div>
                  <button
                    onClick={openDietaryManager}
                    className="flex items-center gap-1 text-[11px] font-bebas tracking-widest text-forest hover:text-forest transition-colors"
                  >
                    <Settings2 className="w-3 h-3" /> CUSTOMISE OPTIONS
                  </button>
                </div>
                <div>
                  <span className="font-bebas tracking-widest text-[11px] text-ink/75 mb-2 block">QUICK ADD</span>
                  <div className="flex flex-wrap gap-2">
                    {activeDietaryOptions.map(d => (
                      <button
                        key={d}
                        onClick={() => {
                          if (!dietaries.find(x => x.name === d)) {
                            setDietaries(prev => [...prev, { name: d, count: 1 }]);
                          }
                        }}
                        className={`text-xs font-bebas tracking-widest px-3 py-1.5 border transition-colors ${
                          dietaries.find(x => x.name === d)
                            ? "bg-forest text-cream border-forest"
                            : "border-forest/30 text-forest hover:bg-forest/5"
                        }`}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                </div>
                {dietaries.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {dietaries.map((d, idx) => (
                      <div key={idx} className="border border-gold/20 bg-linen/40 p-3 group relative">
                        <button
                          onClick={() => removeDietary(idx)}
                          aria-label="Remove dietary requirement"
                          className="absolute top-2 right-2 text-ink/65 hover:text-red-500 transition-colors opacity-100 md:opacity-0 md:group-hover:opacity-100"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                        <div className="flex items-end gap-2 mb-2">
                          <input
                            type="number" min={1}
                            value={d.count}
                            onChange={e => updateDietary(idx, "count", Number(e.target.value))}
                            aria-label={`Guests needing ${d.name || 'this requirement'}`}
                            className="font-serif text-3xl font-semibold text-forest [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em] bg-transparent border-0 focus:outline-none w-16 leading-none"
                          />
                          <span className="font-bebas tracking-widest text-xs text-ink/75 mb-1">GUESTS</span>
                        </div>
                        <input
                          value={d.name}
                          onChange={e => updateDietary(idx, "name", e.target.value)}
                          aria-label={`Dietary requirement ${idx + 1}`}
                          className="font-dm text-sm font-semibold text-ink bg-transparent border-0 focus:outline-none w-full"
                        />
                        <input
                          value={d.notes ?? ""}
                          onChange={e => updateDietary(idx, "notes", e.target.value)}
                          placeholder="Notes..."
                          aria-label={`Notes for ${d.name || 'this requirement'}`}
                          className="w-full font-dm text-xs text-ink/75 bg-transparent border-0 focus:outline-none mt-0.5 placeholder:text-ink/50"
                        />
                        {/* Named guests with this dietary — type a name + Enter to
                            build the list; the guest count follows the names. */}
                        <div className="mt-2 pt-2 border-t border-gold/10">
                          {(d.names ?? []).length > 0 && (
                            <div className="flex flex-wrap gap-1 mb-1">
                              {(d.names ?? []).map((nm, ni) => (
                                <span key={ni} className="inline-flex items-center gap-1 bg-white border border-gold/50 rounded-sm px-1.5 py-0.5 font-dm text-xs text-ink/80">
                                  {nm}
                                  <button aria-label="Remove name" onClick={() => removeDietaryName(idx, ni)} className="text-ink/75 hover:text-red-500"><X className="w-2.5 h-2.5" /></button>
                                </span>
                              ))}
                            </div>
                          )}
                          <input
                            value={dietNameDraft[idx] ?? ""}
                            onChange={e => setDietNameDraft(prev => ({ ...prev, [idx]: e.target.value }))}
                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addDietaryName(idx, dietNameDraft[idx] ?? ""); setDietNameDraft(prev => ({ ...prev, [idx]: "" })); } }}
                            placeholder="+ Add guest name"
                            aria-label={`Add a guest name for ${d.name || 'this requirement'}`}
                            className="w-full font-dm text-xs text-ink bg-transparent border-0 focus:outline-none placeholder:text-forest"
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <Input
                    value={newDietary.name}
                    onChange={e => setNewDietary(prev => ({ ...prev, name: e.target.value }))}
                    placeholder="Add requirement..."
                    aria-label="New dietary requirement"
                    className="flex-1 rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm"
                    onKeyDown={e => e.key === "Enter" && addDietary()}
                  />
                  <Input
                    type="number" min={1}
                    value={newDietary.count}
                    onChange={e => setNewDietary(prev => ({ ...prev, count: e.target.value }))}
                    placeholder="Count"
                    aria-label="Guests needing it"
                    className="w-20 rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm"
                  />
                  <Input
                    value={newDietary.notes}
                    onChange={e => setNewDietary(prev => ({ ...prev, notes: e.target.value }))}
                    placeholder="Notes (optional)"
                    aria-label="Notes for the new requirement (optional)"
                    className="flex-1 rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm"
                  />
                  <Button
                    onClick={addDietary}
                    className="bg-forest hover:bg-forest/90 text-cream rounded-sm font-bebas tracking-widest text-xs gap-1"
                  >
                    <Plus className="w-3 h-3" /> ADD
                  </Button>
                </div>
                {dietaries.length === 0 && (
                  <div className="text-center py-3 text-ink/75 font-dm text-sm">No dietary requirements recorded</div>
                )}
              </div>
            )}

            {/* Kitchen / chef notes — mirrors the Drinks/Bar notes; prints on
                the BEO and the live staff runsheet. */}
            <div className="px-5 py-4 border-t border-gold/20 no-print">
              <div id="rb-kitchen-notes-label" className="font-bebas tracking-widest text-xs text-ink/75 mb-3 flex items-center gap-1.5"><ChefHat className="w-3.5 h-3.5" aria-hidden /> KITCHEN NOTES</div>
              <Textarea
                aria-labelledby="rb-kitchen-notes-label"
                value={kitchenNotes}
                onChange={e => setKitchenNotes(e.target.value)}
                placeholder={`e.g.\n• Allergy plates to be prepped separately\n• Canapés out at 6:15, mains 7:00\n• Chef to plate desserts to order`}
                className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm font-dm min-h-[120px]"
              />
            </div>

            {/* Print F&B header */}
            <div className="hidden print:flex items-center gap-2 px-5 py-2 border-b border-gold/50 bg-[var(--brand)]">
              <UtensilsCrossed className="w-4 h-4 text-white" />
              <span className="font-bebas tracking-widest text-sm text-white">FOOD</span>
            </div>

            {/* Print: Dietary requirements summary at top of F&B sheet */}
            {dietaries.length > 0 && (
              <div className="hidden print:block px-5 py-3 border-b border-gold/50">
                <div className="font-bebas tracking-widest text-xs text-[var(--brand)] mb-2">DIETARY REQUIREMENTS</div>
                <div className="flex flex-wrap gap-2">
                  {dietaries.map((d, i) => (
                    <div key={i} className="border border-gold/50 px-3 py-1.5 text-sm font-dm">
                      <span className="font-semibold">{d.count}×</span> {d.name}
                      {d.notes && <span className="text-ink/80 ml-1">— {d.notes}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Items sub-tab wrapper */}
            <div className={fnbSubTab === 'items' ? '' : 'hidden print:block'}>

            {/* ── PROPOSAL MENU CHANGED — offer to pull in (never silent) ── */}
            {showMenuPullBanner && (
              <div className="mx-5 my-4 border border-amber-300 bg-amber-50 p-4 flex items-start gap-3 no-print">
                <AlertCircle className="w-5 h-5 text-amber-600 flex-none mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="font-bebas tracking-widest text-xs text-amber-800">PROPOSAL MENU CHANGED</div>
                  <p className="font-dm text-sm text-ink/80 mt-1">
                    The linked proposal has {pendingProposalRows.length} item{pendingProposalRows.length !== 1 ? 's' : ''} that {pendingProposalRows.length !== 1 ? "aren't" : "isn't"} on this food sheet. Pull {pendingProposalRows.length !== 1 ? 'them' : 'it'} in?
                  </p>
                  <div className="flex items-center gap-2 mt-2.5">
                    <button
                      onClick={pullProposalMenu}
                      className="font-bebas tracking-widest text-xs text-cream bg-forest hover:bg-forest/90 rounded-sm px-3 py-1.5 flex items-center gap-1.5 transition-colors"
                    >
                      <RefreshCw className="w-3 h-3" /> PULL INTO F&B SHEET
                    </button>
                    <button
                      onClick={() => setMenuBannerDismissedSig(currentMenuSig)}
                      className="font-dm text-xs text-ink/60 hover:text-ink px-2 py-1.5"
                    >
                      Not now
                    </button>
                  </div>
                </div>
                <button onClick={() => setMenuBannerDismissedSig(currentMenuSig)} aria-label="Dismiss" className="flex-none text-amber-600/70 hover:text-amber-800">
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* ── PROPOSAL F&B SUMMARY ─────────────────────────────────── */}
            {linkedProposalId && (proposalDrinks || (proposalQuote?.items && proposalQuote.items.length > 0) || (linkedProposal?.lineItems)) && (
              <div className="mx-5 my-4 border border-gold/40 bg-[#fffbf0] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-2">
                    <UtensilsCrossed className="w-3.5 h-3.5 text-gold" />
                    <span className="font-bebas tracking-widest text-xs text-[#8b6914]">FOOD & BEVERAGE FROM PROPOSAL</span>
                  </div>
                  <button
                    onClick={pullProposalMenu}
                    className="font-dm text-xs text-[#7a5a12] hover:text-forest flex items-center gap-1.5 border border-gold/40 rounded-sm px-2.5 min-h-[44px] hover:bg-forest/5 hover:border-forest/30 transition-colors"
                  >
                    <RefreshCw className="w-3 h-3" /> PULL INTO F&B SHEET
                  </button>
                </div>

                {/* Food items from line items */}
                {linkedProposal?.lineItems && (() => {
                  try {
                    const li = JSON.parse(linkedProposal.lineItems as string ?? '[]') as any[];
                    const foodItems = li.filter((item: any) => item.description);
                    if (!foodItems.length) return null;
                    return (
                      <div>
                        <div className="font-bebas tracking-widest text-[11px] text-ink/75 mb-1.5">FOOD & PRICING</div>
                        <div className="space-y-1">
                          {foodItems.map((item: any, i: number) => (
                            <div key={i} className="flex justify-between items-start text-xs font-dm">
                              <span className="text-ink/80 flex-1">
                                {item.description}
                                {item.qty > 1 ? <span className="text-ink/75 ml-1">× {item.qty}</span> : null}
                              </span>
                              <span className="font-semibold text-ink ml-3">{currency(Number(item.total ?? 0))}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  } catch { return null; }
                })()}

                {/* Quote items (hire, styling, etc.) */}
                {proposalQuote?.items && proposalQuote.items.length > 0 && (
                  <div>
                    <div className="font-bebas tracking-widest text-[11px] text-ink/75 mb-1.5">ADDITIONAL ITEMS</div>
                    <div className="space-y-1">
                      {proposalQuote.items.map((item: any) => (
                        <div key={item.id} className="flex justify-between items-start text-xs font-dm">
                          <div className="flex-1">
                            <span className="text-ink/80">{item.name}</span>
                            {item.description && <span className="text-ink/75 ml-1">— {item.description}</span>}
                            {Number(item.qty) > 1 && <span className="text-ink/75 ml-1">× {item.qty}</span>}
                          </div>
                          <span className="font-semibold text-ink ml-3">{currency((Number(item.qty) * Number(item.unitPrice)))}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Bar / Beverages */}
                {proposalDrinks && (
                  <div>
                    <div className="font-bebas tracking-widest text-[11px] text-ink/75 mb-1.5">BAR & BEVERAGES</div>
                    <div className="text-xs font-dm text-ink/80 capitalize mb-1">
                      <span className="font-semibold">{proposalDrinks.barOption?.replace(/_/g, ' ')}</span>
                      {proposalDrinks.tabAmount ? ` — Bar tab: ${currency(Number(proposalDrinks.tabAmount))}` : ''}
                    </div>
                    {(proposalDrinks.selectedDrinks as string[])?.length > 0 && (
                      <div className="flex flex-wrap gap-1 mb-1">
                        {(proposalDrinks.selectedDrinks as string[]).map(k => (
                          <span key={k} className="bg-blue-100 text-blue-800 text-xs px-2 py-0.5 font-dm border border-blue-200">
                            {k.replace(/_/g, ' ')}
                          </span>
                        ))}
                      </div>
                    )}
                    {(proposalDrinks.customDrinks as any[])?.length > 0 && (
                      <div className="space-y-0.5">
                        {(proposalDrinks.customDrinks as any[]).map((d: any, i: number) => (
                          <div key={i} className="text-xs font-dm text-ink/80 flex items-center gap-1">
                            <span className="w-1 h-1 rounded-full bg-gold inline-block flex-shrink-0" />
                            {d.name}{d.description ? ` — ${d.description}` : ''}{d.price ? ` ($${d.price})` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Guest count + dietary summary */}
                {(linkedProposal?.guestCount || linkedProposal?.spaceName) && (
                  <div className="flex gap-4 pt-1 border-t border-gold/20 text-xs font-dm text-ink/75">
                    {linkedProposal.guestCount && <span><span className="font-semibold text-ink/80">{linkedProposal.guestCount}</span> guests</span>}
                    {linkedProposal.spaceName && <span>Space: <span className="font-semibold text-ink/80">{linkedProposal.spaceName}</span></span>}
                  </div>
                )}
              </div>
            )}

            {/* No proposal linked notice */}
            {!linkedProposalId && (
              <div className="mx-5 my-3 p-3 bg-linen border border-gold/20 text-xs font-dm text-ink/80 flex items-center gap-2 no-print">
                <LinkIcon className="w-3.5 h-3.5 flex-shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">Have a proposal for this event? Link it to bring its food and drinks in.</span>
                {/* Opens the Linked Proposal panel and takes you there, rather
                    than telling you to go and find it further down the page. */}
                <button
                  type="button"
                  onClick={() => { setProposalSectionOpen(true); setTimeout(() => document.getElementById('rb-proposal')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' }), 50); }}
                  className="flex-none font-dm text-xs font-semibold text-forest border border-forest/40 rounded-sm px-3 min-h-[40px] -my-2 hover:bg-forest/5"
                >
                  Link a proposal
                </button>
              </div>
            )}

            {/* Add new item form */}
            <div className="px-5 py-4 border-b border-gold/20 bg-linen/30 no-print">
              <div className="flex items-center justify-between mb-3">
                <div className="font-bebas tracking-widest text-[11px] text-ink/75">ADD ITEM</div>
                <div className="flex gap-2 flex-wrap">
                  <button
                    onClick={() => { setFnbCustomMode(true); setFnbCustomName(''); setFnbNameMissing(false); }}
                    aria-pressed={fnbCustomMode}
                    className={`min-h-[40px] max-md:min-h-[44px] font-dm text-xs flex items-center gap-1.5 border rounded-sm px-3 min-h-[44px] transition-colors ${
                      fnbCustomMode ? 'bg-gold/20 border-gold text-ink font-semibold' : 'border-gold/20 text-ink/80 hover:bg-linen'
                    }`}
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden /> Custom item
                  </button>
                  <button
                    onClick={() => { setShowCatalogSelector(true); setCatalogSelectorCategoryId(null); setCatalogSelectedItems(new Map()); setFnbCustomMode(false); }}
                    className="min-h-[40px] max-md:min-h-[44px] font-dm text-xs font-semibold text-forest hover:text-forest flex items-center gap-1.5 border border-forest/30 rounded-sm px-3 min-h-[44px] hover:bg-forest/5 transition-colors"
                  >
                    <UtensilsCrossed className="w-3.5 h-3.5" aria-hidden /> Add from catalogue
                  </button>
                  <button
                    onClick={addNewCourse}
                    className="min-h-[40px] max-md:min-h-[44px] font-dm text-xs text-ink/75 hover:text-forest flex items-center gap-1.5 border border-gold/20 rounded-sm px-3 min-h-[44px] hover:bg-linen transition-colors"
                    title="Create a new course header for this runsheet"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden /> New course
                  </button>
                </div>
              </div>

              {fnbCustomMode ? (
                /* Custom item entry */
                <div className="space-y-3">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <label htmlFor="rb-custom-course" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">COURSE</label>
                      <select id="rb-custom-course"
                        value={fnbCustomCourse}
                        onChange={e => { setFnbCustomCourse(e.target.value); setFnbCustomDrinkCat(''); }}
                        className="w-full border border-gold/20 rounded-sm px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9"
                      >
                        {courses.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                    {fnbCustomCourse === 'Drinks' && (
                      <div>
                        <label htmlFor="rb-custom-drink-cat" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DRINK CATEGORY</label>
                        <select id="rb-custom-drink-cat"
                          value={fnbCustomDrinkCat}
                          onChange={e => setFnbCustomDrinkCat(e.target.value)}
                          className="w-full border border-gold/20 rounded-sm px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9"
                        >
                          <option value="">— select —</option>
                          {DRINK_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </div>
                    )}
                    <div>
                      <label htmlFor="rb-custom-dish-name" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DISH NAME *</label>
                      <Input
                        id="rb-custom-dish-name"
                        ref={fnbCustomNameRef}
                        value={fnbCustomName}
                        onChange={e => { setFnbCustomName(e.target.value); if (e.target.value.trim()) setFnbNameMissing(false); }}
                        placeholder="e.g. Beef Wellington"
                        aria-required="true"
                        aria-invalid={fnbNameMissing || undefined}
                        aria-describedby={fnbNameMissing ? "rb-custom-dish-name-error" : undefined}
                        className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                        onKeyDown={e => e.key === 'Enter' && addFnbItem()}
                        autoFocus
                      />
                      {fnbNameMissing && (
                        <p id="rb-custom-dish-name-error" role="alert" className="font-dm text-xs text-red-700 mt-1">Enter a dish name</p>
                      )}
                    </div>
                    <div>
                      <label htmlFor="rb-custom-service-time" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">SERVICE TIME</label>
                      <Input id="rb-custom-service-time"
                        type="time"
                        value={newFnbItem.serviceTime ?? ''}
                        onChange={e => setNewFnbItem(p => ({ ...p, serviceTime: e.target.value }))}
                        className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                      />
                    </div>
                    <div>
                      <label htmlFor="rb-new-covers-custom" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">QTY / COVERS</label>
                      <Input
                        id="rb-new-covers-custom"
                        type="number" min={1}
                        value={newFnbItem.qty ?? defaultCovers}
                        onChange={e => setNewFnbItem(p => ({ ...p, qty: Number(e.target.value) }))}
                        className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                      />
                      <CoversChips value={newFnbItem.qty ?? defaultCovers} guests={guestCountNum} onPick={q => setNewFnbItem(p => ({ ...p, qty: q }))} />
                    </div>
                  </div>
                  <div className="flex gap-3 items-end">
                    <div className="flex-1">
                      <label htmlFor="rb-custom-dietary" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DIETARY FLAGS</label>
                      <Input id="rb-custom-dietary"
                        value={newFnbItem.dietary ?? ''}
                        onChange={e => setNewFnbItem(p => ({ ...p, dietary: e.target.value }))}
                        placeholder="GF, VG, DF, NF..."
                        className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                      />
                    </div>
                    <Button
                      onClick={() => setFnbCustomMode(false)}
                      variant="outline"
                      className="rounded-sm border-gold/20 font-dm text-xs min-h-[44px] px-3"
                    >
                      Cancel
                    </Button>
                    <Button
                      onClick={addFnbItem}
                      className="bg-forest hover:bg-forest/90 text-white font-dm text-xs font-semibold rounded-sm px-4 flex items-center gap-1.5 min-h-[44px]"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden /> Add
                    </Button>
                  </div>
                </div>
              ) : (
                /* Shared time/qty fields always shown for post-catalogue add */
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  <div className="min-w-0">
                    <label htmlFor="rb-fnb-service-time" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">SERVICE TIME</label>
                    <Input id="rb-fnb-service-time"
                      type="time"
                      value={newFnbItem.serviceTime ?? ''}
                      onChange={e => setNewFnbItem(p => ({ ...p, serviceTime: e.target.value }))}
                      className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                    />
                  </div>
                  {newFnbItem.course !== 'Drinks' && (
                  <div className="min-w-0">
                    <label htmlFor="rb-new-covers" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">QTY / COVERS</label>
                    <Input
                      id="rb-new-covers"
                      type="number" min={1}
                      value={newFnbItem.qty ?? defaultCovers}
                      onChange={e => setNewFnbItem(p => ({ ...p, qty: Number(e.target.value) }))}
                      className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                    />
                    <CoversChips value={newFnbItem.qty ?? defaultCovers} guests={guestCountNum} onPick={q => setNewFnbItem(p => ({ ...p, qty: q }))} />
                  </div>
                  )}
                  <div className="flex items-end">
                    <p className="font-dm text-xs text-ink/75 pb-2">Use <b className="font-semibold">Add from catalogue</b> for saved dishes, or <b className="font-semibold">Custom item</b> for one-offs.</p>
                  </div>
                </div>
              )}
            </div>

            {/* F&B items table */}
            {fnbItems.length === 0 ? (
              <div className="text-center py-16 text-ink/75 font-dm text-sm no-print">
                <UtensilsCrossed className="w-10 h-10 mx-auto mb-3 opacity-20" />
                No items yet. Add from catalogue or use Custom Item above.
              </div>
            ) : (
              <div>
                {/* On screen the food sheet is a clean, collapsible list (each
                    dish drops down to its detail fields) — a slim identity bar.
                    In print we keep the full column header so the runsheet still
                    prints as a structured table. */}
                <div className="px-5 py-2 text-xs font-bebas tracking-widest text-white bg-gold-deep flex items-center justify-between no-print">
                  <span>MENU</span>
                  <span className="font-dm text-[11px] tracking-normal text-white">Tap a dish to expand its details</span>
                </div>
                <div className="hidden print:grid gap-2 px-5 py-1.5 text-xs font-bebas tracking-widest text-white bg-gold-deep" style={{ gridTemplateColumns: fnbGridCols }}>
                  <div>COURSE</div>
                  <div>DISH</div>
                  {showQtyCol && <div>QTY</div>}
                  {showDietaryCol && <div>DIETARY</div>}
                  {showTimeCol && <div>TIME</div>}
                  {showStaffCol && <div>STAFF</div>}
                  {showPrepPlatingCol && <div>NOTES</div>}
                  <div></div>
                </div>
                {/* Group by course — derived from actual items + any extra empty courses
                    the user added via "+ NEW COURSE" so empty headers still render */}
                {/* Drinks live in the dedicated BAR & DRINKS tab now — hide the
                    legacy "Drinks" course from the F&B sheet so the two
                    surfaces don't double up. Existing data is preserved on
                    disk but no longer rendered/edited here. */}
                <DndContext sensors={sectionSensors} collisionDetection={closestCenter} onDragEnd={handleCourseDragEnd}>
                <SortableContext items={displayedFoodCourses} strategy={verticalListSortingStrategy}>
                {displayedFoodCourses
                  .map(course => {
                    const isDrinks = course === 'Drinks';
                    const cc = courseColour(course);
                    const courseItems = fnbItems
                      .map((item, originalIdx) => ({ item, originalIdx }))
                      .filter(({ item }) => (item.course ?? 'Other') === course);
                    const drinkSubGroups = isDrinks
                      ? [...new Set(courseItems.map(({ item }) => item.drinkCategory || 'Uncategorised'))]
                      : null;
                    const renderRows = (items: typeof courseItems) => items.map(({ item, originalIdx }) => {
                      const isExpanded = expandedFnbIdx === originalIdx;
                      return (
                        <div key={item._tempId ?? originalIdx}>
                          {/* SCREEN — clean, menu-style collapsible row */}
                          <div
                            className={`no-print flex flex-wrap md:flex-nowrap items-center gap-x-3 gap-y-0.5 px-3 md:px-5 py-2 md:py-2.5 border-b border-gold/20 text-sm font-dm group transition-colors border-l-4 ${isDrinks ? 'border-l-blue-300 hover:bg-blue-50/40' : `${cc.leftBorder} ${cc.rowHover}`} ${isExpanded ? (isDrinks ? 'bg-blue-50/50' : cc.expandBg) : ''}`}
                          >
                            {/* course-colour dash */}
                            <span className={`flex-none w-4 h-0.5 rounded-full bg-current ${isDrinks ? 'text-blue-400' : cc.text}`} aria-hidden />
                            {/* dish name — editable inline */}
                            <input
                              value={item.dishName}
                              onChange={e => updateFnbItem(originalIdx, 'dishName', e.target.value)}
                              placeholder="Dish name…"
                              aria-label="Dish name"
                              className="font-semibold text-ink bg-transparent border-0 focus:outline-none focus:bg-white/70 rounded px-1 -ml-1 min-w-0 flex-1 md:flex-none md:w-[38%] min-h-[36px]"
                            />
                            {/* Phone: the dish name gets the whole first line; qty,
                                tags, price and buttons go underneath. */}
                            <span className="basis-full h-0 md:hidden" aria-hidden />
                            {/* covers — inline editable qty (kept in the collapsed row
                                so quantities can be changed without expanding the dish) */}
                            {item.course !== 'Drinks' && (
                              <span className="flex-none flex items-center gap-1 text-xs text-ink/75 font-dm" title="Quantity / covers">
                                <span aria-hidden>&times;</span>
                                <input
                                  type="number"
                                  min={1}
                                  value={item.qty || 1}
                                  onChange={e => updateFnbItem(originalIdx, 'qty', Math.max(1, Math.floor(Number(e.target.value)) || 1))}
                                  aria-label="Quantity / covers"
                                  className="min-h-[32px] w-12 text-center text-ink bg-transparent border border-transparent hover:border-gold/50 focus:border-forest focus:bg-white/70 rounded px-1 py-0.5 focus:outline-none"
                                />
                              </span>
                            )}
                            {/* description preview */}
                            {/* Phone: no room for a cut-off preview — expand the dish to read it. */}
                            {item.description
                              ? <span className="flex-1 min-w-0 truncate text-ink/75 hidden md:block">{item.description}</span>
                              : null}
                            <span className="flex-1 md:hidden" />
                            {!item.description && <span className="flex-1 hidden md:block" />}
                            {/* dietary chip */}
                            {item.dietary && <span className="flex-none bg-amber-100 text-amber-800 border border-amber-400 text-xs px-1.5 py-0.5 font-bebas tracking-widest font-bold rounded-sm">{item.dietary}</span>}
                            {/* price hint */}
                            {item.unitPrice != null && String(item.unitPrice) !== '' && (
                              <span className="flex-none text-xs text-forest font-semibold font-dm">${Number(item.unitPrice).toLocaleString('en-NZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}{item.course !== 'Drinks' ? '/head' : ''}</span>
                            )}
                            {/* actions — chevron always visible */}
                            <button onClick={() => setExpandedFnbIdx(isExpanded ? null : originalIdx)} className="flex-none -my-1 w-11 h-11 md:w-9 md:h-9 inline-flex items-center justify-center rounded-sm text-ink/75 hover:text-forest hover:bg-linen transition-colors" title={isExpanded ? 'Collapse' : 'Expand details'} aria-label={isExpanded ? 'Collapse details' : 'Expand details'} aria-expanded={isExpanded}>
                              <ChevronDown className={`w-4 h-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                            </button>
                            <button onClick={() => removeFnbItem(originalIdx)} className="flex-none -my-1 w-11 h-11 md:w-9 md:h-9 inline-flex items-center justify-center rounded-sm text-ink/75 hover:text-red-600 hover:bg-red-50 transition-colors" title="Remove item (you can undo)" aria-label="Remove item"><Trash2 className="w-4 h-4" /></button>
                          </div>
                          {/* PRINT — full static column row so the printed runsheet
                              keeps its structured table (honours the column toggles) */}
                          <div className="hidden print:grid gap-2 px-5 py-1.5 items-baseline border-b border-gold/20 text-sm font-dm border-l-4 border-l-gold/30" style={{ gridTemplateColumns: fnbGridCols }}>
                            <div className={`text-xs font-bebas tracking-widest ${isDrinks ? 'text-blue-500' : cc.text}`}>{isDrinks ? (item.drinkCategory || 'Drink') : item.course}</div>
                            <div>
                              <span className="font-semibold text-ink">{item.dishName}</span>
                              {item.description && <div className="text-xs text-ink/80">{item.description}</div>}
                            </div>
                            {showQtyCol && <div className="text-center">{item.course !== 'Drinks' && Number(item.qty) > 1 ? item.qty : ''}</div>}
                            {showDietaryCol && <div>{item.dietary && <span className="bg-amber-100 text-amber-800 border border-amber-400 text-xs px-1.5 py-0.5 font-bebas tracking-widest font-bold rounded-sm">{item.dietary}</span>}</div>}
                            {showTimeCol && <div className="text-xs text-ink/75">{item.serviceTime ? formatTime12(item.serviceTime) : ''}</div>}
                            {showStaffCol && <div className="text-xs text-ink/75">{item.staffAssigned ?? ''}</div>}
                            {showPrepPlatingCol && <div className="text-xs text-ink/75">{item.prepNotes}{item.prepNotes && item.platingNotes ? ' · ' : ''}{item.platingNotes}</div>}
                            <div></div>
                          </div>
                          {isExpanded && (
                            <div className={`px-5 py-4 border-b border-gold/20 grid grid-cols-2 md:grid-cols-4 gap-3 no-print ${isDrinks ? 'bg-blue-50/40' : 'bg-amber-50/30'}`}>
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-course`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">COURSE</label>
                                <select id={`rb-fnb-${originalIdx}-course`} value={item.course ?? 'Other'} onChange={e => updateFnbItem(originalIdx, 'course', e.target.value)} className="w-full border border-gold/20 rounded-sm px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9">
                                  {courses.map(c => <option key={c} value={c}>{c}</option>)}
                                  {!courses.includes(item.course ?? 'Other') && <option value={item.course ?? 'Other'}>{item.course ?? 'Other'}</option>}
                                </select>
                              </div>
                              {isDrinks && (
                                <div>
                                  <label htmlFor={`rb-fnb-${originalIdx}-drink-cat`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DRINK CATEGORY</label>
                                  <select id={`rb-fnb-${originalIdx}-drink-cat`} value={item.drinkCategory || ''} onChange={e => updateFnbItem(originalIdx, 'drinkCategory', e.target.value)} className="w-full border border-gold/20 rounded-sm px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9">
                                    <option value="">— No category —</option>
                                    {DRINK_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                                  </select>
                                </div>
                              )}
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-time`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">SERVICE TIME</label>
                                <input id={`rb-fnb-${originalIdx}-time`} type="time" value={item.serviceTime ?? ''} onChange={e => updateFnbItem(originalIdx, 'serviceTime', e.target.value)} className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9" />
                              </div>
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-qty`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">QTY / COVERS</label>
                                <input id={`rb-fnb-${originalIdx}-qty`} type="number" min={1} value={item.qty || 1} onChange={e => updateFnbItem(originalIdx, 'qty', Math.max(1, Math.floor(Number(e.target.value)) || 1))} className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9" />
                              </div>
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-dietary`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DIETARY / ALLERGEN</label>
                                <input id={`rb-fnb-${originalIdx}-dietary`} value={item.dietary ?? ''} onChange={e => updateFnbItem(originalIdx, 'dietary', e.target.value)} placeholder="e.g. GF, VG, Nut-free..." className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9" />
                              </div>
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-staff`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">STAFF ASSIGNED</label>
                                <input id={`rb-fnb-${originalIdx}-staff`} value={item.staffAssigned ?? ''} onChange={e => updateFnbItem(originalIdx, 'staffAssigned', e.target.value)} placeholder="Staff member..." className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9" />
                              </div>
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-prep`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">PREP NOTES</label>
                                <input id={`rb-fnb-${originalIdx}-prep`} value={item.prepNotes ?? ''} onChange={e => updateFnbItem(originalIdx, 'prepNotes', e.target.value)} placeholder="Preparation notes..." className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9" />
                              </div>
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-plating`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">PLATING NOTES</label>
                                <input id={`rb-fnb-${originalIdx}-plating`} value={item.platingNotes ?? ''} onChange={e => updateFnbItem(originalIdx, 'platingNotes', e.target.value)} placeholder="Plating / presentation..." className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9" />
                              </div>
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-price`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">UNIT PRICE (NZD)</label>
                                <input id={`rb-fnb-${originalIdx}-price`}
                                  type="number"
                                  min={0}
                                  step="0.01"
                                  value={item.unitPrice == null || item.unitPrice === '' ? '' : String(item.unitPrice)}
                                  onChange={e => updateFnbItem(originalIdx, 'unitPrice', e.target.value === '' ? null : Number(e.target.value))}
                                  placeholder="e.g. 70 per head"
                                  className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9"
                                  title="Per head for food, per drink for drinks — feeds the running total"
                                />
                                {item.unitPrice != null && item.unitPrice !== '' && Number(item.qty) > 0 && (
                                  <div className="text-xs text-ink/75 font-dm mt-0.5">
                                    {item.qty} × {currency(Number(item.unitPrice))} = <span className="text-forest font-semibold">{currency((Number(item.qty) * Number(item.unitPrice)))}</span>
                                  </div>
                                )}
                              </div>
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-description`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DESCRIPTION</label>
                                <input id={`rb-fnb-${originalIdx}-description`} value={item.description ?? ''} onChange={e => updateFnbItem(originalIdx, 'description', e.target.value)} placeholder="Dish description..." className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9" />
                              </div>
                              <div>
                                <label htmlFor={`rb-fnb-${originalIdx}-previous`} className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">CHANGED FROM (OPTIONAL)</label>
                                <input id={`rb-fnb-${originalIdx}-previous`} value={item.previousDishName ?? ''} onChange={e => updateFnbItem(originalIdx, 'previousDishName', e.target.value)} placeholder="Previous dish name..." className="w-full border border-gold/20 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-9" />
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    });
                    return (
                      <SortableSection id={course} key={course} label={`course ${course}`} reorderable={displayedFoodCourses.length > 1}>
                      <div>
                        {/* Editable course header with rename + delete. The drag
                            grip (from SortableSection) appears on hover at the left. */}
                        <div className={`pl-6 pr-5 py-1.5 flex items-center gap-2 border-b ${isDrinks ? 'bg-blue-50 border-blue-200/60' : cc.band}`}>
                          <Pencil className={`w-3 h-3 flex-shrink-0 no-print ${isDrinks ? 'text-blue-400' : cc.pencil}`} />
                          <input
                            value={course}
                            onChange={e => renameCourse(course, e.target.value)}
                            className={`bg-transparent border-0 border-b border-dashed focus:outline-none focus:border-solid font-bebas tracking-widest text-xs w-full min-w-0 ${isDrinks ? 'text-blue-700 border-blue-200 focus:border-blue-500' : `${cc.text} border-current`} print:border-none`}
                            title="Click to rename this course"
                            aria-label={`Course name: ${course}`}
                            placeholder="Course name..."
                          />
                          <span className="text-xs text-ink/75 flex-shrink-0 font-dm italic no-print">click to rename</span>
                          <button onClick={() => deleteCourse(course)} className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center no-print flex-shrink-0 text-ink/75 hover:text-red-500 transition-colors p-0.5" title={`Delete all ${course} items`}>
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                        {/* Drinks: render by sub-group; food: render directly */}
                        {isDrinks && drinkSubGroups && drinkSubGroups.length > 1 ? (
                          drinkSubGroups.map(subGroup => {
                            const subItems = courseItems.filter(({ item }) => (item.drinkCategory || 'Uncategorised') === subGroup);
                            return (
                              <div key={subGroup}>
                                <div className="px-5 py-0.5 bg-blue-50/60 border-b border-blue-100/80 flex items-center gap-2">
                                  <span className="font-bebas text-[11px] tracking-widest text-blue-500/80">{subGroup}</span>
                                </div>
                                {renderRows(subItems)}
                              </div>
                            );
                          })
                        ) : (
                          renderRows(courseItems)
                        )}
                      </div>
                      </SortableSection>
                    );
                  })}
                </SortableContext>
                </DndContext>
              </div>
            )}

            {/* Dietary summary — amber-themed so chefs can scan instantly */}
            {dietaries.length > 0 && (
              <div data-print-section="dietary" className="px-5 py-4 border-t-2 border-amber-500 bg-amber-50">
                <div className="flex items-center gap-2 mb-3">
                  <span className="text-amber-600 text-base">⚠</span>
                  <span className="font-bebas tracking-widest text-xs text-amber-800 font-bold">DIETARY REQUIREMENTS</span>
                  <span className="text-amber-700 text-xs font-dm bg-amber-100 px-2 py-0.5 rounded-sm">{dietaries.reduce((s, d) => s + d.count, 0)} guests</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {dietaries.map((d, i) => (
                    <div key={i} className="bg-white border border-amber-400 border-l-4 border-l-amber-600 px-3 py-1.5 text-sm font-dm shadow-sm">
                      <span className="font-bold text-amber-900">{d.count}×</span>
                      <span className="ml-1.5 font-semibold text-amber-900">{d.name}</span>
                      {d.notes && <span className="text-amber-700 italic ml-1.5">— {d.notes}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* ── RUNNING TOTALS (bottom of runsheet) ────────────────────────── */}
            {(() => {
              // One rule for every money figure on this page, the run sheet PDF
              // and the balance tile at the top (shared/eventBilling): the
              // larger of the booking total, minimum spend and itemised F&B
              // incl. GST, less the deposit when it comes off this bill. The
              // bar tab is a LIMIT billed on consumption — shown, never added.
              // (This block used to add the tab in, so it disagreed with both
              // the balance tile and the Costs total.)
              const bal = eventBalance({
                fnb: fnbItems as any, costItems, gstInclusive,
                bookingTotal: (moneyBooking as any)?.totalNzd, minimumSpend: (moneyBooking as any)?.minimumSpend,
                depositAmount: (moneyBooking as any)?.depositNzd, depositPaid: (moneyBooking as any)?.depositPaid,
                depositApplied: (moneyBooking as any)?.billingDepositApplied, billingFood: (moneyBooking as any)?.billingFood,
                paidToDate,
              });
              const tab = rsTabAmount ? Number(rsTabAmount) : 0;
              const dep = Number(moneyBooking?.depositNzd ?? 0);
              const minSpend = Number(moneyBooking?.minimumSpend ?? 0);
              // Same resolution as the BEO: the per-event override wins.
              const effectivePaymentInstructions = paymentInstructions.trim() || venueDefaultPaymentInstructions;
              const showBlock = minSpend > 0 || tab > 0 || dep > 0 || bal.itemisedInclGst > 0 || bal.contractTotal > 0
                || effectivePaymentInstructions.trim().length > 0;
              if (!showBlock) return null;
              const tile = "bg-white border border-gold/30 px-3 py-2";
              const lbl = "font-bebas tracking-widest text-[11px] text-ink/75";
              const fig = "font-serif text-lg font-semibold [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em] text-ink";
              const contra = bal.basis === 'contra';
              return (
                <div data-print-section="totals" className="px-5 py-4 border-t-2 border-forest/20 bg-linen/30 print:avoid-break">
                  <div className="flex items-baseline justify-between gap-2 flex-wrap mb-3">
                    <div className="font-bebas tracking-widest text-xs text-forest">WHAT IT COMES TO</div>
                    <div className="font-dm text-xs text-ink/75">Same figures as the run sheet and Costs</div>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {bal.itemisedInclGst > 0 && (
                      <div className={tile}>
                        <div className={lbl}>ITEMISED F&amp;B · INCL. GST</div>
                        <div className={fig}>{currency(bal.itemisedInclGst)}</div>
                      </div>
                    )}
                    {minSpend > 0 && !contra && (
                      <div className={tile}>
                        <div className={lbl}>MINIMUM SPEND{bal.basis === 'minimum spend' ? ' · APPLIES' : ''}</div>
                        <div className={fig}>{currency(minSpend)}</div>
                      </div>
                    )}
                    {dep > 0 && (
                      <div className={`border px-3 py-2 ${moneyBooking?.depositPaid ? 'bg-forest/5 border-forest/40' : 'bg-amber-50 border-amber-300'}`}>
                        <div className={lbl}>DEPOSIT {moneyBooking?.depositPaid ? '— PAID' : '— UNPAID'}</div>
                        <div className={fig}>{currency(dep)}</div>
                        {moneyBooking?.depositPaid && !bal.depositOffThisBill && <div className="font-dm text-xs text-ink/75">Comes off the drinks bill</div>}
                      </div>
                    )}
                    {bal.paidToDate > 0 && !contra && (
                      <div className="bg-forest/5 border border-forest/40 px-3 py-2">
                        <div className={lbl}>PAID SO FAR</div>
                        <div className={fig}>{currency(bal.paidToDate)}</div>
                        <div className="font-dm text-xs text-ink/75">Recorded payments, not the deposit</div>
                      </div>
                    )}
                    {(bal.contractTotal > 0 || contra) && (
                      <div className="bg-forest text-cream border border-forest px-3 py-2">
                        <div className="font-bebas tracking-widest text-[11px] text-cream/85">BALANCE TO COLLECT</div>
                        <div className="font-serif text-lg font-semibold [font-variant-numeric:tabular-nums_lining-nums] tracking-[-0.01em]">{currency(bal.balance)}</div>
                        <div className="font-dm text-xs text-cream/85">
                          {contra ? 'Contra — food not charged'
                            : `of ${currency(bal.contractTotal)}${bal.basis ? ` · ${bal.basis}` : ''}${bal.depositOffThisBill ? ' · less deposit' : ''}${bal.paidToDate > 0 ? ' · less payments' : ''}`}
                        </div>
                      </div>
                    )}
                  </div>
                  {tab > 0 && (
                    <p className="mt-3 font-dm text-sm text-ink/80">
                      <b className="font-semibold">Bar tab limit {currency(tab)}</b> — drinks are billed on what's poured, on their own bill, so the tab isn't added to the balance.
                    </p>
                  )}
                  {effectivePaymentInstructions.trim().length > 0 && (
                    <div data-print-section="payment" className="mt-3 bg-white border border-gold/50 px-4 py-3">
                      <div className="font-bebas tracking-widest text-[11px] text-ink/75 mb-1">PAYMENT INSTRUCTIONS</div>
                      <div className="font-dm text-sm text-ink/80 whitespace-pre-wrap">{effectivePaymentInstructions}</div>
                    </div>
                  )}
                </div>
              );
            })()}
            {/* Event Spend / profitability now lives in the merged money section
                under Costs (see #rb-costs) so all event money is in one place. */}

            </div>{/* /Items sub-tab wrapper */}
          </div>
        </div>
        </section>

        {/* ── DRINKS SECTION ──────────────────────────────────────────────── */}
        <section id="rb-drinks" className="scroll-mt-[120px] md:scroll-mt-[140px]">
          <div data-print-section="drinks" className="dante-card border-t-0">
            {/* Header */}
            <div className="flex items-center justify-between gap-x-3 gap-y-2 flex-wrap px-4 sm:px-5 py-3 border-b border-gold/20">
              <div className="flex items-center gap-2 min-w-0">
                <Wine className="w-4 h-4 text-gold flex-none" />
                <span className="font-bebas tracking-widest text-sm text-ink">DRINKS SELECTION</span>
                {rsSelectedDrinks.length + rsCustomDrinks.length > 0 && (
                  <span className="bg-forest text-white font-bebas text-xs px-2 py-0.5 tracking-widest">
                    {rsSelectedDrinks.length + rsCustomDrinks.length} SELECTED
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 no-print">
                <ColumnSwitch
                  label="Show prices"
                  checked={showDrinkPrices}
                  onChange={() => setShowDrinkPrices(v => !v)}
                  hint="Show each drink's price on the CUSTOMER event pack. Staff and kitchen copies always show prices."
                />
              </div>
            </div>

            {/* Print-only drinks summary — the editor below is no-print, so the
                printed sheet (and the bar's copy) shows a clean read-out of the
                bar arrangement, the drinks list and the notes. */}
            <div className="hidden print:block px-5 py-4 space-y-4">
              {(() => {
                const opt = BAR_OPTIONS.find(o => o.key === rsBarOption);
                return opt ? (
                  <div>
                    <div className="font-bebas tracking-widest text-[11px] text-ink/75 mb-1">BAR ARRANGEMENT</div>
                    <div className="font-dm text-sm font-semibold text-ink">
                      {opt.label}{(rsBarOption === 'bar_tab' || rsBarOption === 'bar_tab_then_cash') && rsTabAmount ? ` — $${rsTabAmount} tab` : ''}
                    </div>
                    <div className="font-dm text-xs text-ink/80">{opt.description}</div>
                  </div>
                ) : null;
              })()}
              {(rsSelectedDrinks.length + rsCustomDrinks.length) > 0 && (
                <div>
                  {groupDrinks(drinkEntries, e => e.name, e => rsDrinkTypes[e.name]).map(g => (
                    <div key={g.key} className="mb-2">
                      <div className="font-bebas tracking-widest text-[11px] text-ink/80 mb-0.5">{g.label.toUpperCase()}</div>
                      <ul className="font-dm text-sm text-ink space-y-0.5">
                        {g.items.map(e => {
                          const price = e.custom ? (rsDrinkPrices[e.name] ?? e.custom.price) : rsDrinkPrices[e.name];
                          return (
                            <li key={e.key} className="flex justify-between gap-3">
                              <span>{e.name}{e.custom?.description ? ` — ${e.custom.description}` : ''}</span>
                              {showDrinkPrices && price != null && <span className="text-ink/80">${price}</span>}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
              {rsBarNotes && (
                <div>
                  <div className="font-bebas tracking-widest text-[11px] text-ink/75 mb-1">DRINKS / BAR NOTES</div>
                  <div className="font-dm text-sm text-ink/80 whitespace-pre-wrap">{rsBarNotes}</div>
                </div>
              )}
            </div>

            <div className="px-5 py-5 space-y-6 no-print">
              {/* Bar Arrangement */}
              <div>
                <div className="font-bebas tracking-widest text-xs text-ink/75 mb-3">BAR ARRANGEMENT</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {BAR_OPTIONS.map(opt => (
                    <button
                      key={opt.key}
                      onClick={() => setRsBarOption(opt.key)}
                      className={`p-3 border-2 text-left transition-colors ${
                        rsBarOption === opt.key ? 'border-forest bg-forest/5' : 'border-gold/20 hover:border-forest/40'
                      }`}
                    >
                      <div className="font-bebas text-xs tracking-widest text-ink">{opt.label}</div>
                      <div className="font-dm text-xs text-ink/80 mt-0.5">{opt.description}</div>
                    </button>
                  ))}
                </div>
                {(rsBarOption === 'bar_tab' || rsBarOption === 'bar_tab_then_cash') && (
                  <div className="mt-3 flex items-center gap-3">
                    <label htmlFor="rb-tab-amount" className="font-bebas text-xs tracking-widest text-ink/75">TAB AMOUNT (NZD)</label>
                    <Input id="rb-tab-amount"
                      type="number"
                      value={rsTabAmount}
                      onChange={e => setRsTabAmount(e.target.value)}
                      placeholder="e.g. 1500"
                      className="rounded-sm border-2 border-gold/20 focus-visible:border-forest focus-visible:ring-0 text-sm w-36"
                    />
                  </div>
                )}
              </div>

              {/* Pick from saved drinks menu */}
              <div className="border-t border-gold/20 pt-5">
                <div className="flex items-center justify-between gap-x-3 gap-y-2 flex-wrap mb-3">
                  <div className="font-bebas tracking-widest text-xs text-ink/75">DRINKS SELECTION (FROM MENU)</div>
                  <button
                    type="button"
                    onClick={() => { setCatalogSelectorType('drink'); setCatalogSelectorCategoryId(null); setCatalogSelectedItems(new Map()); setShowCatalogSelector(true); }}
                    className="font-dm text-xs font-semibold bg-forest text-cream rounded-sm px-3 min-h-[44px] hover:bg-forest/90"
                  >
                    + Pick drinks
                  </button>
                </div>
                {rsSelectedDrinks.length === 0 && rsCustomDrinks.length === 0 ? (
                  <div className="border border-dashed border-gold/50 px-3 py-4 text-center font-dm text-xs text-ink/80">
                    No drinks selected yet. Click <span className="font-dm font-semibold text-forest">+ Pick drinks</span> to choose from your saved drinks menu.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {groupDrinks(drinkEntries, e => e.name, e => rsDrinkTypes[e.name]).map(g => (
                      <div key={g.key}>
                        <div className="font-bebas tracking-widest text-[11px] text-forest mb-1">{g.label.toUpperCase()} · {g.items.length}</div>
                        <div className="flex flex-wrap gap-1.5">
                          {g.items.map(e => {
                            const price = e.custom ? (rsDrinkPrices[e.name] ?? e.custom.price) : rsDrinkPrices[e.name];
                            return (
                              <span key={e.key} className="inline-flex flex-wrap items-center gap-1.5 max-w-full bg-cream text-ink text-sm px-2.5 py-1 font-dm border border-gold/50">
                                <span className="min-w-0 break-words">{e.name}</span>
                                {showDrinkPrices && price != null && <span className="text-ink/80 [font-variant-numeric:tabular-nums]">${price}</span>}
                                {/* The drink type and till price are tucked behind
                                    "Edit": a dropdown and an empty price box on every
                                    drink made the list hard to read, and the type is
                                    usually right (it's the heading above). */}
                                {editingDrink === e.key ? (
                                  <span className="inline-flex flex-wrap items-center gap-1.5">
                                    <select
                                      value={rsDrinkTypes[e.name] ?? ''}
                                      onChange={ev => setRsDrinkTypes(prev => { const n = { ...prev }; if (ev.target.value) n[e.name] = ev.target.value; else delete n[e.name]; return n; })}
                                      className="border border-gold/50 rounded-sm px-1 text-xs font-dm focus:outline-none focus:border-forest bg-white min-h-[40px]"
                                      title={`Drink type for ${e.name}`}
                                      aria-label={`Drink type for ${e.name}`}
                                    >
                                      <option value="">Auto: {DRINK_GROUP_LABEL[drinkGroupOf(e.name)]}</option>
                                      {DRINK_GROUPS.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
                                    </select>
                                    {showDrinkPrices && (
                                      <span className="inline-flex items-center text-xs text-ink/80">$
                                        <input type="number" min={0} step={0.5} value={price ?? ''}
                                          onChange={ev => setRsDrinkPrices(prev => { const n = { ...prev }; if (ev.target.value === '') delete n[e.name]; else n[e.name] = Number(ev.target.value); return n; })}
                                          placeholder="—" title={`Price per ${e.name} (till amount)`} aria-label={`Price per ${e.name}`}
                                          className="w-16 border border-gold/50 rounded-sm px-1 text-xs font-dm focus:outline-none focus:border-forest bg-white ml-0.5 min-h-[40px]" />
                                      </span>
                                    )}
                                    <button type="button" onClick={() => setEditingDrink(null)}
                                      className="font-dm text-xs font-semibold text-forest px-2 min-h-[40px] hover:underline">Done</button>
                                  </span>
                                ) : (
                                  <button type="button" onClick={() => setEditingDrink(e.key)}
                                    aria-label={`Edit ${e.name}${showDrinkPrices ? ' type and price' : ' type'}`}
                                    title={showDrinkPrices ? 'Change type or price' : 'Change type'}
                                    className="w-10 h-10 -my-1.5 inline-flex items-center justify-center text-ink/65 hover:text-forest rounded-sm">
                                    <Pencil className="w-3.5 h-3.5" aria-hidden />
                                  </button>
                                )}
                                <button type="button"
                                  onClick={() => e.custom ? setRsCustomDrinks(prev => prev.filter((_, j) => j !== e.index)) : setRsSelectedDrinks(prev => prev.filter(x => x !== e.name))}
                                  title={`Remove ${e.name}`} aria-label={`Remove ${e.name}`} className="w-10 h-10 -my-1.5 inline-flex items-center justify-center text-ink/75 hover:text-[#b3261e] rounded-sm text-base">×</button>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Add a custom drink (selected by us) */}
              <div className="border-t border-gold/20 pt-5">
                <div className="font-bebas tracking-widest text-xs text-ink/75 mb-2">ADD A CUSTOM DRINK</div>
                <div className="font-dm text-xs text-ink/75 mb-3">Anything not in your saved menu — bespoke cocktails, client-requested wines, signature drinks, etc.</div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="text"
                    value={newRsCustomDrink.name}
                    onChange={e => setNewRsCustomDrink((p: any) => ({ ...p, name: e.target.value }))}
                    aria-label="Custom drink name"
                    placeholder="Drink name (e.g. Signature Espresso Martini)"
                    className="sm:col-span-5 min-w-0 border border-gold/50 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-11"
                  />
                  <input
                    type="text"
                    value={newRsCustomDrink.description}
                    onChange={e => setNewRsCustomDrink((p: any) => ({ ...p, description: e.target.value }))}
                    aria-label="Custom drink description (optional)"
                    placeholder="Description (optional)"
                    className="sm:col-span-5 min-w-0 border border-gold/50 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white h-11"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newRsCustomDrink.name.trim()) return;
                      setRsCustomDrinks(prev => [...prev, {
                        name: newRsCustomDrink.name.trim(),
                        description: newRsCustomDrink.description.trim() || undefined,
                      }]);
                      setNewRsCustomDrink({ name: "", description: "" });
                    }}
                    className="sm:col-span-2 bg-forest text-cream font-dm text-xs font-semibold hover:bg-forest/90 h-11 rounded-sm"
                  >
                    + Add
                  </button>
                </div>
                {/* Custom drinks are NOT listed again here — they already
                    appear (with their type and price controls) in the selection
                    above. Two rows for one drink was the duplication. */}
                {rsCustomDrinks.length > 0 && (
                  <p className="font-dm text-xs text-ink/75 mt-3">
                    {rsCustomDrinks.length} custom drink{rsCustomDrinks.length !== 1 ? 's' : ''} added — {rsCustomDrinks.length !== 1 ? 'they appear' : 'it appears'} in the selection above.
                  </p>
                )}
              </div>

              {/* Drinks / Bar Notes */}
              <div className="border-t border-gold/20 pt-5">
                <div id="rb-bar-notes-label" className="font-bebas tracking-widest text-xs text-ink/75 mb-3">DRINKS / BAR NOTES</div>
                <Textarea
                  aria-labelledby="rb-bar-notes-label"
                  value={rsBarNotes}
                  onChange={e => setRsBarNotes(e.target.value)}
                  placeholder={`e.g. "Client will choose closer to the date"\n• Standard wine & beer package\n• Bartender to recommend cocktails on the night\n• Set up: 1× espresso martini station, 2× cocktail bartenders`}
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm font-dm min-h-[160px]"
                />
                <div className="font-dm text-xs text-ink/75 mt-1.5">Notes appear on the BEO and the live runsheet (Drinks panel).</div>
              </div>
            </div>
          </div>
        </section>

        {/* ── CHECKLIST SECTION ───────────────────────────────────────────── */}
        <section id="rb-checklist" data-print-section="checklist" className="scroll-mt-[120px] md:scroll-mt-[140px]">
          <div className="dante-card border-t-0 print:shadow-none">
            {/* Wraps on narrow screens: the buttons go under the title rather
                than over the "N of M complete" count. */}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3 border-b border-gold/20">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
                <h2 className="font-bebas tracking-widest text-ink/75 text-sm whitespace-nowrap">EVENT CHECKLIST</h2>
                <span className="font-dm text-xs text-ink/75 whitespace-nowrap">{checkedCount} of {checklistItems.length} complete</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 no-print">
                {checkedCount === checklistItems.length && checklistItems.length > 0 && (
                  <span className="font-bebas tracking-widest text-xs text-forest flex items-center gap-1 whitespace-nowrap">
                    <CheckSquare className="w-3.5 h-3.5" /> ALL DONE
                  </span>
                )}
                <button
                  onClick={openChecklistPaste}
                  className="min-h-[40px] max-md:min-h-[44px] pointer-coarse:min-h-[44px] whitespace-nowrap font-dm text-xs text-[#7a5a12] hover:text-forest flex items-center gap-1.5 transition-colors border border-gold/40 rounded-sm px-3 hover:bg-gold/5"
                  title="Paste a to-do list and AI will turn it into checklist items"
                >
                  <Sparkles className="w-3.5 h-3.5" /> AI PASTE
                </button>
                {fnbItems.some(i => i.course === 'Drinks' && i.dishName?.trim()) && (
                  <button
                    onClick={pullDrinksFromFnb}
                    className="min-h-[40px] max-md:min-h-[44px] pointer-coarse:min-h-[44px] whitespace-nowrap font-bebas tracking-widest text-xs text-ink/80 hover:text-forest flex items-center gap-1.5 transition-colors border border-ink/20 px-3 py-1 hover:bg-forest/5 hover:border-forest/40"
                    title="Add each drink from the F&B sheet as a bar stock item to tick off"
                  >
                    <Wine className="w-3.5 h-3.5" /> PULL BAR DRINKS
                  </button>
                )}
                {checklistInstance?.shareToken ? (
                  <button
                    type="button"
                    onClick={() => {
                      const url = `${window.location.origin}/staff-checklist/${checklistInstance.shareToken}`;
                      navigator.clipboard.writeText(url);
                      toast.success('Staff checklist link copied!');
                    }}
                    className="min-h-[40px] max-md:min-h-[44px] pointer-coarse:min-h-[44px] whitespace-nowrap flex items-center gap-1.5 font-bebas tracking-widest text-xs text-forest border border-forest/30 hover:bg-forest/5 px-3 py-1 transition-colors"
                  >
                    <Share2 className="w-3.5 h-3.5" /> SHARE LINK
                  </button>
                ) : sheetId && getOrCreateChecklist.isPending ? (
                  <span className="font-dm text-xs text-ink/75">Generating link…</span>
                ) : null}
              </div>
            </div>

            {/* The list's name: the title on /checklist and the staff link. */}
            {sheetId && checklistInstance && (
              <div className="px-5 py-2 border-b border-gold/20 no-print">
                {renamingChecklist ? (
                  <div
                    role="group" aria-label="Rename checklist"
                    className="flex flex-wrap items-end gap-2"
                    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setRenamingChecklist(false); setChecklistRefocus('rename'); } }}
                  >
                    <div className="flex-1 min-w-[12rem]">
                      <label htmlFor="rb-checklist-name" className="font-bebas text-[11px] tracking-widest text-ink/75 block mb-1">CHECKLIST NAME (THE STAFF LINK'S TITLE)</label>
                      <Input id="rb-checklist-name" autoFocus value={checklistNameDraft} onChange={e => setChecklistNameDraft(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveChecklistName(); } }}
                        className="rounded-sm border border-gold/30 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 pointer-coarse:h-11" />
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={saveChecklistName} aria-disabled={renameChecklistMut.isPending || undefined}
                        className="bg-forest text-white font-bebas tracking-widest text-xs px-4 min-h-[36px] pointer-coarse:min-h-[44px] rounded-sm hover:bg-forest/90 aria-disabled:opacity-50">
                        {renameChecklistMut.isPending ? 'SAVING...' : 'SAVE'}
                      </button>
                      <button type="button" onClick={() => { setRenamingChecklist(false); setChecklistRefocus('rename'); }}
                        className="border border-ink/20 font-bebas tracking-widest text-xs px-4 min-h-[36px] pointer-coarse:min-h-[44px] rounded-sm text-ink/80 hover:text-ink">
                        CANCEL
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-dm text-xs text-ink/75">Staff link title:</span>
                    <span className="font-dm text-sm text-ink break-words min-w-0">{checklistInstance.name}</span>
                    <button type="button" ref={checklistFocusRef('rename')}
                      onClick={() => { setEditingChecklistItem(null); setChecklistNameDraft(checklistInstance.name ?? ''); setRenamingChecklist(true); }}
                      aria-label={`Rename checklist: ${checklistInstance.name ?? ''}`}
                      className="inline-flex items-center gap-1 px-2 min-h-[32px] pointer-coarse:min-h-[44px] font-bebas tracking-widest text-xs text-forest hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-forest">
                      <Pencil className="w-3.5 h-3.5" aria-hidden="true" /> RENAME
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Progress bar */}
            <div className="h-1 bg-gold/20">
              <div
                className="h-1 bg-forest transition-all duration-300"
                style={{ width: checklistItems.length > 0 ? `${(checkedCount / checklistItems.length) * 100}%` : '0%' }}
              />
            </div>

            <p className="sr-only" role="status" aria-live="polite">{checklistMoveNote}</p>
            <div ref={checklistRowsRef} className="divide-y divide-gold/20">
              {checklistItems.map((item, itemIndex) => (
                <div key={item.id} className="px-5 py-3 group hover:bg-linen/50 transition-colors">
                  {editingChecklistItem === item.id ? (
                    <div
                      role="group" aria-label={`Edit item: ${item.text}`}
                      className="space-y-2 no-print"
                      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); closeChecklistItemEdit(item.id); } }}
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-[1fr_12rem] gap-2">
                        <div>
                          <label htmlFor={`rb-cl-text-${item.id}`} className="font-bebas text-[11px] tracking-widest text-ink/75 block mb-1">ITEM</label>
                          <Input id={`rb-cl-text-${item.id}`} autoFocus value={checklistEdit.text}
                            onChange={e => setChecklistEdit(v => ({ ...v, text: e.target.value }))}
                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveChecklistItemEdit(item); } }}
                            className="rounded-sm border border-gold/30 focus-visible:ring-0 focus-visible:border-forest text-sm h-9 pointer-coarse:h-11" />
                        </div>
                        <div>
                          <label htmlFor={`rb-cl-cat-${item.id}`} className="font-bebas text-[11px] tracking-widest text-ink/75 block mb-1">CATEGORY</label>
                          <select id={`rb-cl-cat-${item.id}`} value={checklistEdit.category}
                            onChange={e => setChecklistEdit(v => ({ ...v, category: e.target.value }))}
                            className="w-full h-9 pointer-coarse:h-11 border border-gold/30 rounded-sm bg-white px-2 font-dm text-sm focus:outline-none focus:border-forest">
                            {/* A category from an older template still shows as itself. */}
                            {[...EVENT_CHECKLIST_CATEGORIES, ...((EVENT_CHECKLIST_CATEGORIES as readonly string[]).includes(item.category || 'other') ? [] : [item.category])].map(c => (
                              <option key={c} value={c}>{eventChecklistCategoryLabel(c)}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => saveChecklistItemEdit(item)} aria-disabled={editChecklistItemMut.isPending || undefined}
                          className="bg-forest text-white font-bebas tracking-widest text-xs px-4 min-h-[36px] pointer-coarse:min-h-[44px] rounded-sm hover:bg-forest/90 aria-disabled:opacity-50">
                          {editChecklistItemMut.isPending ? 'SAVING...' : 'SAVE'}
                        </button>
                        <button type="button" onClick={() => closeChecklistItemEdit(item.id)}
                          className="border border-ink/20 font-bebas tracking-widest text-xs px-4 min-h-[36px] pointer-coarse:min-h-[44px] rounded-sm text-ink/80 hover:text-ink">
                          CANCEL
                        </button>
                      </div>
                    </div>
                  ) : (<>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <button
                      onClick={() => toggleChecklistItem(item.id)}
                      aria-label={`Done: ${item.text}`}
                      aria-pressed={item.checked}
                      className={`flex-shrink-0 inline-flex items-center justify-center w-8 h-8 -mx-1.5 pointer-coarse:w-11 pointer-coarse:h-11 transition-colors ${item.checked ? 'text-forest' : 'text-ink/75 hover:text-ink'}`}
                    >
                      {item.checked ? <CheckSquare className="w-5 h-5" aria-hidden="true" /> : <Square className="w-5 h-5" aria-hidden="true" />}
                    </button>
                    <span className={`flex-1 min-w-[8rem] break-words font-dm text-sm transition-colors ${item.checked ? 'line-through text-ink/75' : 'text-ink'}`}>
                      {item.text}
                    </span>
                    <span className={`font-bebas tracking-widest text-[11px] rounded-[3px] px-2 py-0.5 ${
                      item.category === 'admin' ? 'bg-accent text-primary' :
                      item.category === 'staff' ? 'bg-accent text-primary' :
                      item.category === 'setup' ? 'bg-[#f3e8d4] text-[#8a5e15]' :
                      item.category === 'bar' ? 'bg-[#f3e8d4] text-[#8a5e15]' :
                      item.category === 'kitchen' ? 'bg-[#f9e3e0] text-[#a02b1f]' :
                      item.category === 'guest' ? 'bg-accent text-primary' :
                      'bg-secondary text-muted-foreground'
                    }`}>
                      {item.category}
                    </span>
                    {/* Always shown (not only on hover), so they can be found and
                        reached by keyboard and touch. */}
                    <div className="flex items-center gap-0.5 ml-auto no-print">
                      {sheetId && checklistInstance && (<>
                        {/* aria-disabled, not disabled: the top item's Up keeps focus if it's on it. */}
                        <button type="button" ref={checklistFocusRef(`up-${item.id}`)}
                          onClick={() => { if (itemIndex > 0) moveChecklistItem(item.id, -1); }}
                          aria-label={`Move up: ${item.text}`} aria-disabled={itemIndex === 0 || undefined} title="Move up"
                          className={`${CHECKLIST_ICON_BTN} aria-disabled:opacity-40 aria-disabled:cursor-default`}>
                          <MoveUp className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <button type="button" ref={checklistFocusRef(`down-${item.id}`)}
                          onClick={() => { if (itemIndex < checklistItems.length - 1) moveChecklistItem(item.id, 1); }}
                          aria-label={`Move down: ${item.text}`} aria-disabled={itemIndex === checklistItems.length - 1 || undefined} title="Move down"
                          className={`${CHECKLIST_ICON_BTN} aria-disabled:opacity-40 aria-disabled:cursor-default`}>
                          <MoveDown className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <button type="button" ref={checklistFocusRef(`edit-${item.id}`)}
                          onClick={() => startChecklistItemEdit(item)}
                          aria-label={`Edit item: ${item.text}`} title="Edit the item and its category"
                          className={CHECKLIST_ICON_BTN}>
                          <Pencil className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </>)}
                      <button
                        type="button"
                        onClick={() => { setPendingChecklistPhotoId(item.id); checklistPhotoInputRef.current?.click(); }}
                        disabled={checklistPhotoUploading === item.id}
                        aria-label={`${item.imageUrl ? 'Replace reference photo' : 'Add a reference photo'}: ${item.text}`}
                        className={`${CHECKLIST_ICON_BTN} ${item.imageUrl ? '!text-forest' : ''}`}
                        title={item.imageUrl ? 'Replace reference photo' : 'Add a reference photo for staff'}
                      >
                        {checklistPhotoUploading === item.id
                          ? <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                          : <Camera className="w-4 h-4" aria-hidden="true" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeChecklistItem(item.id)}
                        aria-label={`Remove checklist item: ${item.text}`}
                        title="Remove item"
                        className={`${CHECKLIST_ICON_BTN} hover:!text-red-700`}
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {item.imageUrl && (
                    <div className="mt-2 ml-8 flex items-start gap-2">
                      <a href={item.imageUrl} target="_blank" rel="noopener noreferrer" title="View full size">
                        <img src={item.imageUrl} alt="Reference" className="max-h-36 w-auto rounded border border-gold/50 object-contain" />
                      </a>
                      <button
                        onClick={() => setChecklistItemImage(item.id, '')}
                        className="text-ink/75 hover:text-red-500 transition-colors"
                        title="Remove photo"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  </>)}
                </div>
              ))}
            </div>
            {/* Hidden file input shared by all checklist item photo buttons */}
            <input
              ref={checklistPhotoInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleChecklistPhotoUpload}
            />

            {/* Add checklist item */}
            <div className="px-5 py-4 border-t border-gold/20 flex gap-2 no-print">
              <Input
                ref={checklistAddRef}
                value={newChecklistText}
                onChange={e => setNewChecklistText(e.target.value)}
                aria-label="Add a checklist item"
                placeholder="Add a checklist item..."
                className="flex-1 rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm h-9"
                onKeyDown={e => e.key === 'Enter' && addChecklistItem()}
              />
              <Button
                onClick={addChecklistItem}
                className="bg-forest hover:bg-forest/90 text-white font-bebas tracking-widest text-xs rounded-sm px-4 h-9 flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> ADD
              </Button>
            </div>
          </div>
        </section>

        {/* ── TABLE PLAN SECTION ──────────────────────────────────────────── */}
        <section id="rb-tableplan" data-print-section="tableplan" className={`scroll-mt-[120px] md:scroll-mt-[140px] ${linkedFloorPlan ? '' : 'no-print'}`}>
          <div className="dante-card border-t-0 print:shadow-none">
            <div className="flex items-center justify-between px-5 py-3 border-b border-gold/20">
              <div className="flex items-center gap-2">
                <LayoutGrid className="w-4 h-4 text-gold" />
                <span className="font-bebas tracking-widest text-sm text-ink">TABLE PLAN</span>
              </div>
              {linkedFloorPlanId && (
                <a
                  href={`/floor-plan?id=${linkedFloorPlanId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bebas tracking-widest text-xs text-forest hover:underline flex items-center gap-1 no-print"
                >
                  <ExternalLink className="w-3 h-3" /> OPEN EDITOR
                </a>
              )}
            </div>
            {/* Floor plan selector */}
            <div className="px-5 py-4 border-b border-gold/20 no-print">
              <label htmlFor="rb-floor-plan" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-2">LINK A FLOOR PLAN</label>
              <select id="rb-floor-plan"
                value={linkedFloorPlanId ?? ""}
                onChange={e => setLinkedFloorPlanId(e.target.value ? Number(e.target.value) : undefined)}
                className="w-full border border-gold/20 rounded-sm px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest bg-white"
              >
                <option value="">— No floor plan linked —</option>
                {(floorPlansList ?? []).map((fp: any) => (
                  <option key={fp.id} value={fp.id}>{fp.name}</option>
                ))}
              </select>
              {!floorPlansList?.length && (
                <p className="text-xs text-ink/75 font-dm mt-2">
                  No floor plans yet.{' '}
                  <a href="/floor-plan" className="inline-flex items-center min-h-[40px] max-md:min-h-[44px] text-forest underline">Create one in Floor Plan Builder</a>.
                </p>
              )}
            </div>
            {/* Embedded floor plan viewer */}
            {linkedFloorPlan ? (
              <div className="relative" style={{ height: '520px' }}>
                <div className="absolute inset-0 flex flex-col">
                  {/* Mini toolbar */}
                  <div className="flex items-center justify-between px-4 py-2 bg-linen border-b border-gold/20 shrink-0 no-print">
                    <span className="font-bebas tracking-widest text-xs text-ink/75">{linkedFloorPlan.name}</span>
                    <div className="flex items-center gap-3">
                      {linkedFloorPlan.shareToken && (
                        <button
                          onClick={() => {
                            const url = `${window.location.origin}/floor-plan/share/${linkedFloorPlan.shareToken}`;
                            navigator.clipboard.writeText(url);
                            toast.success('Share link copied!');
                          }}
                          className="font-bebas tracking-widest text-[11px] text-ink/80 hover:text-forest flex items-center gap-1 transition-colors"
                        >
                          <Share2 className="w-3 h-3" /> COPY SHARE LINK
                        </button>
                      )}
                      <span className="text-xs font-dm text-ink/75">READ ONLY VIEW</span>
                    </div>
                  </div>
                  {/* Canvas area - render elements */}
                  <div className="flex-1 overflow-auto bg-gray-50 p-4">
                    {linkedFloorPlan.canvasData ? (
                      <div className="relative bg-white border border-gold/20 shadow-sm mx-auto" style={{ width: (linkedFloorPlan.canvasData as any).width ?? 900, height: (linkedFloorPlan.canvasData as any).height ?? 600, maxWidth: '100%' }}>
                        {linkedFloorPlan.bgImageUrl && (
                          <img src={linkedFloorPlan.bgImageUrl} alt="" className="absolute inset-0 w-full h-full object-contain" style={{ opacity: 0.3 }} />
                        )}
                        {((linkedFloorPlan.canvasData as any).elements ?? []).map((el: any) => (
                          <div
                            key={el.id}
                            className="absolute border border-gold/40 flex items-center justify-center text-center"
                            style={{
                              left: el.x, top: el.y,
                              width: el.width, height: el.height,
                              transform: `rotate(${el.rotation ?? 0}deg)`,
                              backgroundColor: el.color ? `${el.color}33` : '#f5f0e833',
                              borderColor: el.color ?? '#c9a84c',
                              fontSize: 10,
                              fontFamily: 'DM Sans, sans-serif',
                            }}
                          >
                            <span className="text-ink/80 px-1 leading-tight">{el.label ?? el.type}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="flex items-center justify-center h-full text-ink/75 font-dm text-sm">
                        No canvas data — open the editor to design your floor plan.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-16 text-ink/75">
                <LayoutGrid className="w-12 h-12 mb-3 opacity-20" />
                <p className="font-dm text-sm">Link a floor plan above to view it here.</p>
                <a href="/floor-plan" className="inline-flex items-center min-h-[40px] max-md:min-h-[44px] mt-3 font-bebas tracking-widest text-xs text-forest hover:underline flex items-center gap-1">
                  <Plus className="w-3 h-3" /> CREATE FLOOR PLAN
                </a>
              </div>
            )}
          </div>
        </section>
        {/* ── Linked Proposal (collapsible, at bottom — always shown) ───── */}
        {(() => {
          const proposalList = (leadProposals ?? allProposals ?? []) as any[];
          return (
          <div id="rb-proposal" className="dante-card mt-4 no-print scroll-mt-[120px] md:scroll-mt-[140px]">
            <button
              onClick={() => setProposalSectionOpen(v => !v)}
              aria-expanded={proposalSectionOpen}
              className="w-full flex items-center justify-between px-5 py-3 hover:bg-linen transition-colors"
            >
              <div className="flex items-center gap-2">
                <LinkIcon className="w-4 h-4 text-forest" />
                <span className="font-bebas tracking-widest text-sm text-forest">LINKED PROPOSAL</span>
                {linkedProposalId && <span className="text-xs text-forest font-dm">(data auto-populated)</span>}
              </div>
              {proposalSectionOpen ? <ChevronUp className="w-4 h-4 text-ink/75" /> : <ChevronDown className="w-4 h-4 text-ink/75" />}
            </button>
            {proposalSectionOpen && (
              <div className="px-5 pb-5 pt-2 space-y-4">
                <div>
                  <label htmlFor="rb-linked-proposal" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-2">SELECT PROPOSAL</label>
                  <select id="rb-linked-proposal"
                    value={linkedProposalId ?? ""}
                    onChange={e => setLinkedProposalId(e.target.value ? Number(e.target.value) : undefined)}
                    className="w-full border border-gold/20 rounded-sm px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest bg-white"
                  >
                    <option value="">— No linked proposal —</option>
                    {proposalList.map((p: any) => (
                      <option key={p.id} value={p.id}>{p.title} ({p.status})</option>
                    ))}
                  </select>
                </div>
                {linkedProposal && (
                  <div className="bg-linen border border-gold/20 p-4 space-y-3">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                      <div>
                        <div className="font-bebas text-[11px] text-ink/75 tracking-widest">TOTAL</div>
                        <div className="font-dm font-semibold">{currency(Number(linkedProposal.totalNzd ?? 0))}</div>
                      </div>
                      <div>
                        <div className="font-bebas text-[11px] text-ink/75 tracking-widest">GUESTS</div>
                        <div className="font-dm font-semibold">{(linkedProposal.guestCount ?? guestCount) || "—"}</div>
                      </div>
                      <div>
                        <div className="font-bebas text-[11px] text-ink/75 tracking-widest">SPACE</div>
                        <div className="font-dm font-semibold">{linkedProposal.spaceName ?? "—"}</div>
                      </div>
                      <div>
                        <div className="font-bebas text-[11px] text-ink/75 tracking-widest">STATUS</div>
                        <div className="font-dm font-semibold capitalize">{linkedProposal.status}</div>
                      </div>
                    </div>
                    {linkedProposal.lineItems && (() => {
                      try {
                        const li = JSON.parse(linkedProposal.lineItems as string ?? "[]") as any[];
                        return li.length > 0 ? (
                          <div>
                            <div className="font-bebas text-[11px] text-ink/75 tracking-widest mb-1">PRICING ITEMS</div>
                            <div className="space-y-0.5">
                              {li.map((item: any, i: number) => (
                                <div key={i} className="flex justify-between text-xs font-dm">
                                  <span className="text-ink/80">{item.description}{item.qty > 1 ? ` × ${item.qty}` : ""}</span>
                                  <span className="font-medium">{currency(Number(item.total))}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : null;
                      } catch { return null; }
                    })()}
                    {proposalDrinks && (
                      <div>
                        <div className="font-bebas text-[11px] text-ink/75 tracking-widest mb-1">BAR</div>
                        <div className="text-xs font-dm capitalize text-ink/80">
                          {proposalDrinks.barOption?.replace(/_/g, " ")}
                          {proposalDrinks.tabAmount ? ` — Tab: ${currency(Number(proposalDrinks.tabAmount))}` : ""}
                        </div>
                        {(proposalDrinks.selectedDrinks as string[])?.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {(proposalDrinks.selectedDrinks as string[]).map(k => (
                              <span key={k} className="bg-blue-100 text-blue-700 text-xs px-2 py-0.5 font-dm">{k.replace(/_/g, " ")}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    <a
                      href={`/proposal/${linkedProposal.publicToken}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-bebas tracking-widest text-forest hover:underline"
                    >
                      <FileText className="w-3 h-3" /> VIEW FULL PROPOSAL
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>
          );
        })()}

        {/* The separate "Floor plan" picker that lived here duplicated the
            Table Plan section above (same select, same links) — removed. */}

        {/* ── Staff Portal Links section ───────────────────────────────── */}
        {sheetId && (
          <div className="dante-card mt-4 no-print">
            <div className="flex items-center justify-between px-5 py-3 border-b border-gold/20">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-forest" />
                <span className="font-bebas tracking-widest text-sm text-forest">STAFF PORTAL LINKS</span>
                {staffLinks && staffLinks.length > 0 && (
                  <span className="text-xs text-forest font-dm">({staffLinks.length} link{staffLinks.length !== 1 ? 's' : ''})</span>
                )}
              </div>
            </div>
            {(
              <div className="px-5 pb-5 pt-2 space-y-4">
                <p className="text-xs font-dm text-ink/80">Generate a read-only link for staff to view the runsheet without logging in.</p>
                {/* Existing links */}
                {(staffLinks ?? []).length > 0 && (
                  <div className="space-y-2">
                    {(staffLinks ?? []).map((link: any) => {
                      const url = `${window.location.origin}/staff/${link.token}`;
                      // A link saved without a label was read out as "the
                      // null link"; name it a staff link instead.
                      const label = link.label?.trim();
                      const linkName = label || 'staff';
                      return (
                        <div key={link.id} className="flex items-center gap-2 bg-linen border border-gold/20 px-3 py-2">
                          <Key className="w-3.5 h-3.5 text-gold shrink-0" />
                          <div className="flex-1 min-w-0">
                            <div className="font-dm text-xs font-semibold text-ink truncate">{link.label}</div>
                            <div className="font-dm text-xs text-ink/75 truncate">{url}</div>
                            {link.expiresAt && (
                              <div className="font-dm text-xs text-ink/75">
                                Expires: {new Date(link.expiresAt).toLocaleDateString('en-NZ')}
                              </div>
                            )}
                          </div>
                          {/* Every one of these is a 44px target with a real
                              accessible name — they were unlabelled ~20px icons. */}
                          <button
                            onClick={() => { navigator.clipboard.writeText(url); toast.success('Link copied!'); }}
                            className="w-11 h-11 inline-flex items-center justify-center rounded-sm hover:bg-forest/5 hover:text-forest transition-colors text-ink/75"
                            title={`Copy the ${linkName} link`}
                            aria-label={`Copy the ${linkName} link`}
                          >
                            <Clipboard className="w-4 h-4" aria-hidden />
                          </button>
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="w-11 h-11 inline-flex items-center justify-center rounded-sm hover:bg-forest/5 hover:text-forest transition-colors text-ink/75"
                            title={`Open the ${linkName} link in a new tab`}
                            aria-label={`Open the ${linkName} link in a new tab`}
                          >
                            <ExternalLink className="w-4 h-4" aria-hidden />
                          </a>
                          <button
                            onClick={() => {
                              // Open the staff briefing modal pre-ticking
                              // every saved staff email by default.
                              setEmailingLink({ id: link.id, token: link.token, label: link.label });
                              const all = (staffEmailsQuery.data ?? []).map(s => s.id);
                              setSelectedStaffIds(new Set(all));
                              setExtraEmails("");
                            }}
                            className="w-11 h-11 inline-flex items-center justify-center rounded-sm hover:bg-forest/5 hover:text-forest transition-colors text-ink/75"
                            title="Email the staff briefing (runsheet link + PDF)"
                            aria-label={label ? `Email the ${label} briefing to staff` : 'Email the briefing to staff'}
                          >
                            <Mail className="w-4 h-4" aria-hidden />
                          </button>
                          {/* Delete is destructive and sat at the same size and
                              weight as Copy. It's now behind a confirm step and
                              set apart, so a mis-tap can't revoke a live link. */}
                          <span className="w-px h-6 bg-gold/25 mx-1" aria-hidden />
                          {confirmDeleteLinkId === link.id ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                onClick={() => { deleteStaffLinkMutation.mutate({ id: link.id }); setConfirmDeleteLinkId(null); }}
                                className="min-h-[44px] px-2.5 rounded-sm font-dm text-xs font-semibold bg-[#b3261e] text-white hover:bg-[#8f1e18] transition-colors"
                                aria-label={`Confirm deleting the ${linkName} link`}
                              >
                                Delete link
                              </button>
                              <button
                                onClick={() => setConfirmDeleteLinkId(null)}
                                className="min-h-[44px] px-2.5 rounded-sm font-dm text-xs text-ink/75 hover:text-ink transition-colors"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              onClick={() => setConfirmDeleteLinkId(link.id)}
                              className="w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/75 hover:bg-[#b3261e]/10 hover:text-[#b3261e] transition-colors"
                              title={`Delete the ${linkName} link`}
                              aria-label={`Delete the ${linkName} link`}
                            >
                              <Trash2 className="w-4 h-4" aria-hidden />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {/* Create new link */}
                {creatingStaffLink ? (
                  <div className="space-y-2">
                    <Input
                      value={newStaffLinkLabel}
                      onChange={e => setNewStaffLinkLabel(e.target.value)}
                      placeholder="Link label (e.g. FOH Team)"
                      className="border-gold/20 rounded-sm font-dm text-sm h-9"
                    />
                    <div className="flex gap-2">
                      <Button
                        onClick={() => createStaffLinkMutation.mutate({ runsheetId: sheetId!, label: newStaffLinkLabel })}
                        disabled={createStaffLinkMutation.isPending}
                        className="bg-forest hover:bg-forest/90 text-white font-dm text-xs font-semibold rounded-sm px-4 min-h-[44px] flex items-center gap-1.5"
                      >
                        <Share2 className="w-3.5 h-3.5" aria-hidden /> {createStaffLinkMutation.isPending ? 'Creating…' : 'Create link'}
                      </Button>
                      <Button
                        onClick={() => setCreatingStaffLink(false)}
                        variant="outline"
                        className="font-dm text-xs rounded-sm px-4 min-h-[44px]"
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => setCreatingStaffLink(true)}
                    className="min-h-[40px] max-md:min-h-[44px] font-dm text-xs font-semibold text-forest hover:text-forest flex items-center gap-1.5 border border-forest/30 rounded-sm px-3 min-h-[44px] hover:bg-forest/5 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden /> New staff link
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Wedding Checklist — send a fill-in-yourself link to the couple ──
            Only for weddings (or once a link exists): on any other event it
            was one more box to scroll past. */}
        {sheetId && (/wedding/i.test(eventType) || !!weddingChecklist) && (
          <div className="dante-card mt-4 no-print">
            <div className="flex items-center justify-between px-5 py-3 border-b border-gold/20">
              <div className="flex items-center gap-2">
                <Heart className="w-4 h-4 text-forest" />
                <span className="font-bebas tracking-widest text-sm text-forest">WEDDING CHECKLIST</span>
                {weddingChecklist?.submittedAt && (
                  <span className="text-xs font-bebas px-1.5 py-0.5 bg-forest/10 text-forest">SUBMITTED</span>
                )}
              </div>
            </div>
            <div className="px-5 pb-5 pt-2 space-y-3">
              <p className="text-xs font-dm text-ink/80">
                Send a link the couple can fill in themselves — ceremony details, music, seating, dietary requirements and a day-of contact. Saves automatically as they go.
              </p>
              {weddingChecklist ? (
                <>
                  <div className="flex items-center gap-2 bg-linen border border-gold/20 px-3 py-2">
                    <Heart className="w-3.5 h-3.5 text-gold shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="font-dm text-xs font-semibold text-ink truncate">Wedding checklist link</div>
                      <div className="font-dm text-xs text-ink/75 truncate">{`${window.location.origin}/wedding-checklist/${weddingChecklist.shareToken}`}</div>
                    </div>
                    <button
                      onClick={() => { navigator.clipboard.writeText(`${window.location.origin}/wedding-checklist/${weddingChecklist.shareToken}`); toast.success('Link copied!'); }}
                      className="p-1 hover:text-forest transition-colors text-ink/75"
                      title="Copy link"
                    >
                      <Clipboard className="w-3.5 h-3.5" />
                    </button>
                    <a
                      href={`/wedding-checklist/${weddingChecklist.shareToken}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-1 hover:text-forest transition-colors text-ink/75"
                      title="Open link"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                    <button
                      onClick={() => { if (confirm('Delete this link? The couple will no longer be able to access or update it.')) deleteWeddingChecklistMutation.mutate({ id: weddingChecklist.id }); }}
                      className="p-1 hover:text-red-500 transition-colors text-ink/75"
                      title="Delete link"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {(weddingChecklist.answers?.dietaries?.length ?? 0) > 0 && (
                    <div className="flex items-center justify-between gap-3 bg-amber-50 border border-amber-200 px-3 py-2">
                      <span className="font-dm text-xs text-amber-800">
                        The couple listed {weddingChecklist.answers!.dietaries!.length} dietary requirement{weddingChecklist.answers!.dietaries!.length !== 1 ? 's' : ''} — review before adding to the event.
                      </span>
                      <button
                        onClick={() => {
                          const incoming = weddingChecklist.answers!.dietaries!;
                          const existingNames = new Set(dietaries.map(d => d.name.toLowerCase().trim()));
                          const toAdd = incoming.filter(d => d.name.trim() && !existingNames.has(d.name.toLowerCase().trim()));
                          if (toAdd.length === 0) { toast.info('Already added — nothing new to import.'); return; }
                          setDietaries(prev => [...prev, ...toAdd]);
                          toast.success(`Added ${toAdd.length} to Dietary & Allergies`);
                        }}
                        className="font-bebas tracking-widest text-[11px] text-amber-800 border border-amber-300 px-2.5 py-1.5 hover:bg-amber-100 transition-colors shrink-0"
                      >
                        IMPORT TO EVENT
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <button
                  onClick={() => createWeddingChecklistMutation.mutate({ runsheetId: sheetId })}
                  disabled={createWeddingChecklistMutation.isPending}
                  className="font-bebas tracking-widest text-xs text-forest hover:text-forest flex items-center gap-1 border border-forest/30 px-3 py-1.5 hover:bg-forest/5 transition-colors disabled:opacity-50"
                >
                  <Plus className="w-3 h-3" /> {createWeddingChecklistMutation.isPending ? 'CREATING...' : 'CREATE WEDDING CHECKLIST LINK'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* ── ATTACHMENTS (PDFs shown on the live staff link) ───────────── */}
        {sheetId && (
          <div className="dante-card border-t-0 no-print">
            <div className="flex items-center justify-between px-5 py-3 border-b border-gold/20">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-forest" />
                <span className="font-bebas tracking-widest text-sm text-forest">ATTACHMENTS</span>
                {Array.isArray(existing?.attachments) && existing.attachments.length > 0 && (
                  <span className="font-dm text-xs text-ink/75">({existing.attachments.length})</span>
                )}
              </div>
              <span className="font-dm text-xs text-ink/75">Shown on the live staff link · PDFs only · max 10MB</span>
            </div>
            <div className="px-5 py-4 space-y-2">
              {(existing?.attachments ?? []).map((att: any) => (
                <div key={att.id} className={`flex items-center gap-3 px-3 py-2 border transition-colors group ${att.missing ? 'border-red-300 bg-red-50' : 'border-gold/20 hover:bg-linen/40'}`}>
                  <FileText className={`w-4 h-4 flex-shrink-0 ${att.missing ? 'text-red-700' : 'text-forest'}`} />
                  {att.missing ? (
                    // The row is saved but the PDF itself is no longer on the
                    // server, so staff can't open it and the live link leaves
                    // it out. Say so rather than show a link to an error page.
                    <div className="flex-1 min-w-0">
                      <p className="font-dm text-sm text-ink truncate" title={att.name}>{att.name}</p>
                      <p className="font-dm text-xs text-red-800">File missing on the server, so staff can't see it. Remove it and attach the PDF again.</p>
                    </div>
                  ) : (
                    <a href={att.url} target="_blank" rel="noopener noreferrer" className="flex-1 min-w-0 font-dm text-sm text-ink hover:text-forest truncate" title={att.name}>
                      {att.name}
                    </a>
                  )}
                  <span className="font-dm text-xs text-ink/75 flex-shrink-0">{(att.size / 1024).toFixed(0)} KB</span>
                  <button
                    onClick={() => { if (confirm(`Remove ${att.name}?`)) removeAttachmentMutation.mutate({ runsheetId: sheetId, attachmentId: att.id }); }}
                    className={`${att.missing ? 'opacity-100' : 'opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100'} transition-opacity p-1 text-ink/75 hover:text-red-500`}
                    title="Remove"
                    aria-label={`Remove ${att.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              <input
                ref={attachmentInputRef}
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) handleAttachmentUpload(f); }}
              />
              <button
                onClick={() => attachmentInputRef.current?.click()}
                disabled={uploadingAttachment}
                className="min-h-[40px] max-md:min-h-[44px] font-bebas tracking-widest text-xs text-forest hover:text-forest flex items-center gap-1 border border-forest/30 px-3 py-1.5 hover:bg-forest/5 transition-colors disabled:opacity-50"
              >
                <Plus className="w-3 h-3" /> {uploadingAttachment ? 'UPLOADING...' : 'ATTACH PDF'}
              </button>
              {(existing?.attachments ?? []).length === 0 && !uploadingAttachment && (
                <p className="font-dm text-xs text-ink/75 italic pt-1">Attach menus, maps, or any PDF — staff can download them from the live link.</p>
              )}
            </div>
          </div>
        )}

        {/* ── BILLING SECTION ─────────────────────────────────────────────
            Everything that prints in the BEO's billing area, in one place.
            It used to be scattered: the terms and payment notes were buried at
            the bottom of Costs, the deposit and minimum spend live on the event,
            and the Billing Instructions paragraph was a VENUE-WIDE setting with
            no per-event override at all — so seeing something wrong on the
            printed sheet gave you no way to work out where to change it. */}
        <section id="rb-billing" className="scroll-mt-[120px] md:scroll-mt-[140px]">
          <div className="dante-card border-t-0 no-print">
            <div className="flex items-center justify-between gap-x-3 gap-y-2 flex-wrap px-4 sm:px-5 py-3 border-b border-gold/20">
              <div className="flex items-center gap-2 min-w-0">
                <DollarSign className="w-4 h-4 text-gold flex-none" />
                <span className="font-bebas tracking-widest text-sm text-ink">BILLING</span>
              </div>
              <span className="font-dm text-xs text-ink/75">Everything here prints on the BEO</span>
            </div>
            <div className="px-4 sm:px-5 py-4 space-y-4">
            {/* How this event is billed — drives the BEO block of the same
                name. Previously that block was hardcoded prose that could
                contradict the notes right beside it. */}
            {effectiveBookingId && (
              <div className="border border-gold/50 rounded-md bg-white/70 p-3.5 space-y-3">
                <div className="flex items-baseline justify-between gap-2 flex-wrap">
                  <span className="font-bebas tracking-widest text-[11px] text-ink/75">HOW THIS EVENT IS BILLED</span>
                  <span className="font-dm text-xs text-ink/75">Prints on the BEO for your floor staff</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="min-w-0">
                    <label htmlFor="rb-billing-food" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">FOOD</label>
                    <select
                      id="rb-billing-food"
                      value={(billingBooking as any)?.billingFood ?? 'invoiced_prior'}
                      onChange={e => setBillingTerm({ billingFood: e.target.value })}
                      className="w-full border border-gold/50 rounded-sm px-2 min-h-[44px] text-sm font-dm bg-white focus:outline-none focus:border-forest"
                    >
                      {FOOD_BILLING_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                    {(billingBooking as any)?.billingFood === 'custom' && (
                      <BillingCustomInput
                        id="rb-billing-food-custom" label="How food is billed"
                        value={(billingBooking as any)?.billingFoodCustom ?? ''} bookingId={(billingBooking as any)?.id}
                        placeholder="e.g. Food is contra; client pays for the cake only"
                        onSave={v => setBillingTerm({ billingFoodCustom: v })}
                      />
                    )}
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="rb-billing-drinks" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DRINKS / BAR</label>
                    <select
                      id="rb-billing-drinks"
                      value={(billingBooking as any)?.billingDrinks ?? 'invoiced_after'}
                      onChange={e => setBillingTerm({ billingDrinks: e.target.value })}
                      className="w-full border border-gold/50 rounded-sm px-2 min-h-[44px] text-sm font-dm bg-white focus:outline-none focus:border-forest"
                    >
                      {DRINKS_BILLING_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                    {(billingBooking as any)?.billingDrinks === 'custom' && (
                      <BillingCustomInput
                        id="rb-billing-drinks-custom" label="How drinks are billed"
                        value={(billingBooking as any)?.billingDrinksCustom ?? ''} bookingId={(billingBooking as any)?.id}
                        placeholder="e.g. First $500 of drinks contra, then bar tab"
                        onSave={v => setBillingTerm({ billingDrinksCustom: v })}
                      />
                    )}
                    {/* Say it rather than doing it silently: these arrangements
                        are never invoiced ahead, so the Payments board stops
                        listing the event as one to invoice. */}
                    {['on_night', 'cash_bar', 'tab_then_cash'].includes((billingBooking as any)?.billingDrinks ?? 'invoiced_after')
                      && ((billingBooking as any)?.drinksStatus ?? 'to_invoice') === 'on_night' && (
                      <p className="font-dm text-xs text-ink/75 mt-1">Payments board shows drinks as &ldquo;On the night&rdquo;.</p>
                    )}
                  </div>
                  <div className="min-w-0 sm:col-span-2">
                    <label htmlFor="rb-billing-deposit" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">DEPOSIT</label>
                    <select
                      id="rb-billing-deposit"
                      value={(billingBooking as any)?.billingDepositApplied ?? 'drinks'}
                      onChange={e => setBillingTerm({ billingDepositApplied: e.target.value })}
                      className="w-full border border-gold/50 rounded-sm px-2 min-h-[44px] text-sm font-dm bg-white focus:outline-none focus:border-forest"
                    >
                      {DEPOSIT_APPLIED_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                </div>
                {/* Live preview of the exact sentences the BEO will print, so
                    there's no guessing what a selection actually says. */}
                <div className="rounded-sm border border-gold/20 bg-linen/50 px-3 py-2 space-y-1.5">
                  <div className="font-bebas tracking-widest text-[11px] text-ink/75">THE BEO WILL SAY</div>
                  {/* The chip as well as the sentence. Staff read the chip
                      first, and it used to come from the Payments board status
                      — so a bar settled on the night printed "TO INVOICE"
                      beside "settled on the night". Showing it here means the
                      contradiction can't be picked without being seen. */}
                  <p className="font-dm text-xs text-ink/80 leading-relaxed">
                    <b className="font-semibold">Food</b>
                    <StageChip stage={billingStageLabel('food', (billingBooking as any)?.foodStatus, (billingBooking as any)?.billingFood ?? 'invoiced_prior')} />
                    <br />{foodBillingSentence((billingBooking as any)?.billingFood ?? 'invoiced_prior', (billingBooking as any)?.billingFoodCustom)}
                  </p>
                  <p className="font-dm text-xs text-ink/80 leading-relaxed">
                    <b className="font-semibold">Drinks</b>
                    <StageChip stage={billingStageLabel('drinks', (billingBooking as any)?.drinksStatus, (billingBooking as any)?.billingDrinks ?? 'invoiced_after')} />
                    <br />{drinksBillingSentence((billingBooking as any)?.billingDrinks ?? 'invoiced_after', { barOption: rsBarOption, drinksStatus: null }, (billingBooking as any)?.billingDrinksCustom)}
                  </p>
                  <p className="font-dm text-xs text-ink/80 leading-relaxed">
                    <b className="font-semibold">Deposit —</b> {depositAppliedClause((billingBooking as any)?.billingDepositApplied ?? 'drinks')}.
                  </p>
                </div>
                <div>
                  <label htmlFor="rb-billing-note" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-1">ANYTHING ELSE FOR THIS EVENT (OPTIONAL)</label>
                  <input
                    id="rb-billing-note"
                    defaultValue={(billingBooking as any)?.billingNote ?? ''}
                    key={`bn-${(billingBooking as any)?.id ?? 'x'}-${(billingBooking as any)?.billingNote ?? ''}`}
                    onBlur={e => {
                      const v = e.target.value;
                      if (v !== (((billingBooking as any)?.billingNote) ?? '')) setBillingTerm({ billingNote: v });
                    }}
                    placeholder="e.g. Cake charged separately · AV hire invoiced with the food"
                    className="w-full border border-gold/50 rounded-sm px-3 min-h-[44px] text-sm font-dm bg-white focus:outline-none focus:border-forest"
                  />
                </div>
              </div>
            )}
            {/* Two free-text boxes whose difference used to be guesswork, so the
                same sentence got typed into both and printed twice on the BEO.
                Each is now named after the place it prints. */}
            <div>
              <div className="flex items-baseline justify-between gap-2 flex-wrap mb-1">
                <label htmlFor="rb-payment-notes" className="font-bebas tracking-widest text-[11px] text-ink/75">NOTES FOR THIS EVENT</label>
                <span className="font-dm text-xs text-ink/75">Prints as the last billing step, for your staff</span>
              </div>
              <textarea
                id="rb-payment-notes"
                value={paymentNotes}
                onChange={e => setPaymentNotes(e.target.value)}
                placeholder="e.g. Cake is being brought in — no cakeage. Balance settles at the bar."
                className="w-full border border-gold/20 rounded-sm px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest bg-white resize-none"
                rows={3}
              />
            </div>
              {/* Billing Instructions — per-event, falling back to the venue
                  default so the common case needs no typing. */}
              <div>
                <div className="flex items-baseline justify-between gap-2 flex-wrap mb-1">
                  <label htmlFor="rb-payment-instructions" className="font-bebas tracking-widest text-[11px] text-ink/75">HOW THE CLIENT PAYS</label>
                  {!paymentInstructionsOverridden && venueDefaultPaymentInstructions.trim() && (
                    <span className="font-dm text-xs text-ink/75">Using your venue default</span>
                  )}
                  {paymentInstructionsOverridden && (
                    <button
                      onClick={() => setPaymentInstructions("")}
                      className="font-dm text-xs text-forest hover:underline min-h-[44px] px-1"
                    >
                      Reset to venue default
                    </button>
                  )}
                </div>
                <textarea
                  id="rb-payment-instructions"
                  value={paymentInstructions}
                  onChange={e => setPaymentInstructions(e.target.value)}
                  placeholder={venueDefaultPaymentInstructions || "How the client pays — bank details, reference, when the balance is due."}
                  className="w-full border border-gold/20 rounded-sm px-3 py-2 text-sm font-dm focus:outline-none focus:border-forest bg-white resize-none"
                  rows={3}
                />
                <p className="font-dm text-xs text-ink/75 mt-1">
                  Bank details and reference &mdash; prints under &ldquo;How to pay&rdquo; on the BEO. Leave blank to use the venue default from Settings; anything typed here applies to this event only.
                </p>
              </div>

              {/* Deposit and minimum spend live on the EVENT, not the runsheet —
                  say so and link there, rather than showing a control that
                  writes somewhere the operator doesn't expect. */}
              {effectiveBookingId && (
                <div className="flex items-start gap-2 rounded-sm border border-gold/20 bg-linen/50 px-3 py-2">
                  <Info className="w-3.5 h-3.5 text-ink/65 flex-none mt-0.5" aria-hidden />
                  <div className="min-w-0 flex-1 font-dm text-xs text-ink/75 leading-relaxed">
                    <b className="font-semibold">Deposit and minimum spend</b> also print here, and are set on the event itself.
                  </div>
                  <a
                    href={`/event/${effectiveBookingId}`}
                    className="flex-none font-dm text-xs text-forest hover:underline min-h-[44px] px-1 inline-flex items-center"
                  >
                    Open event
                  </a>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* ── COSTS SECTION ───────────────────────────────────────────────── */}
        <section id="rb-costs" className="scroll-mt-[120px] md:scroll-mt-[140px]">
          <div className="dante-card border-t-0 no-print">
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3 border-b border-gold/20">
              <div className="flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-gold" />
                <span className="font-bebas tracking-widest text-sm text-ink">EVENT COSTS</span>
                {(costItems.length + fnbCostMirror.length) > 0 && (() => {
                  const n = costItems.length + fnbCostMirror.length;
                  return <span className="text-xs font-bebas px-1.5 py-0.5 bg-forest/10 text-ink/75">{n} item{n !== 1 ? 's' : ''}</span>;
                })()}
              </div>
              {linkedProposalId && (
                <button
                  onClick={() => {
                    const imported: CostItem[] = [];
                    // Food line items from proposal
                    if ((linkedProposal as any)?.lineItems) {
                      try {
                        const li = JSON.parse((linkedProposal as any).lineItems as string ?? '[]') as any[];
                        li.filter((i: any) => i.description).forEach((i: any, idx: number) => {
                          imported.push({ _id: `li-${Date.now()}-${idx}`, label: i.description, qty: Number(i.qty) || 1, unitPrice: Number(i.price ?? (Number(i.total) / (Number(i.qty) || 1))) || 0, category: 'Food & Beverage' });
                        });
                      } catch {}
                    }
                    // Quote items (hire, styling, etc.)
                    if ((proposalQuote as any)?.items?.length) {
                      (proposalQuote as any).items.forEach((i: any, idx: number) => {
                        imported.push({ _id: `q-${Date.now()}-${idx}`, label: i.name + (i.description ? ` — ${i.description}` : ''), qty: Number(i.qty) || 1, unitPrice: Number(i.unitPrice) || 0, category: 'Additional' });
                      });
                    }
                    // Bar tab
                    if ((proposalDrinks as any)?.tabAmount) {
                      imported.push({ _id: `bar-${Date.now()}`, label: 'Bar Tab', qty: 1, unitPrice: Number((proposalDrinks as any).tabAmount) || 0, category: 'Bar & Beverages' });
                    }
                    if (imported.length === 0) { toast.error('No cost items found in linked proposal'); return; }
                    setCostItems(prev => {
                      const existingIds = new Set(prev.map(x => x._id));
                      const newItems = imported.filter(x => !existingIds.has(x._id));
                      return [...prev, ...newItems];
                    });
                    toast.success(`${imported.length} item${imported.length !== 1 ? 's' : ''} imported from proposal`);
                  }}
                  className="font-dm text-xs text-[#7a5a12] hover:text-forest flex items-center gap-1.5 border border-gold/40 rounded-sm px-2.5 min-h-[44px] hover:bg-forest/5 hover:border-forest/30 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden /> Import from proposal
                </button>
              )}
            </div>

            {/* Phone: each cost line as a small card — the six-column table
                ran off the side of the screen. */}
            <div className="md:hidden divide-y divide-gold/20 border-b border-gold/20">
              {costItems.length === 0 && fnbCostMirror.length === 0 && (
                <p className="px-4 py-8 text-center text-ink/75 font-dm text-sm">No cost items yet — add one below{linkedProposalId ? ' or import from the linked proposal' : ''}</p>
              )}
              {fnbCostMirror.map((it, i) => (
                <div key={`m-fnbmirror-${(it as any)._tempId ?? i}`} className="px-4 py-3 bg-linen/25 font-dm">
                  <div className="flex items-start justify-between gap-3">
                    <span className="text-sm text-ink/90 min-w-0 break-words">{it.dishName || 'Menu item'}</span>
                    <span className="flex-none font-semibold text-ink text-sm">{currency((Number(it.qty || 0) * Number(it.unitPrice ?? 0)))}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-ink/75">
                    {it.qty} × {currency(Number(it.unitPrice ?? 0))} · Food &amp; Beverage · <span className="font-bebas tracking-widest text-forest">F&amp;B SHEET</span>
                  </div>
                </div>
              ))}
              {costItems.map((ci, idx) => (
                <div key={`m-${ci._id ?? idx}`} className="px-4 py-3 space-y-2 font-dm">
                  <div className="flex items-start gap-2">
                    <input
                      value={ci.label}
                      onChange={e => setCostItems(prev => prev.map((x, i) => i === idx ? { ...x, label: e.target.value } : x))}
                      placeholder="Item description..."
                      aria-label={`Description of cost item ${idx + 1}`}
                      className="flex-1 min-w-0 border border-gold/50 rounded-sm px-3 min-h-[44px] text-sm bg-white focus:outline-none focus:border-forest"
                    />
                    <button
                      onClick={() => setCostItems(prev => prev.filter((_, i) => i !== idx))}
                      aria-label={`Remove cost item${ci.label ? `: ${ci.label}` : ''}`}
                      className="flex-none w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/65 hover:bg-[#b3261e]/10 hover:text-[#b3261e]"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden />
                    </button>
                  </div>
                  <div className="grid grid-cols-[1fr_64px_88px] gap-2 items-center">
                    <select
                      aria-label={`Category for ${ci.label || `cost item ${idx + 1}`}`}
                      value={ci.category || ''}
                      onChange={e => setCostItems(prev => prev.map((x, i) => i === idx ? { ...x, category: e.target.value } : x))}
                      className="min-w-0 border border-gold/50 rounded-sm px-2 min-h-[44px] text-sm bg-white focus:outline-none focus:border-forest"
                    >
                      {!ci.category && <option value="">Uncategorised</option>}
                      {['Food & Beverage', 'Bar & Beverages', 'Venue Hire', 'AV & Tech', 'Styling & Decor', 'Staffing', 'Additional', 'Other'].map(c => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                    <input
                      type="number" min={1} inputMode="numeric"
                      aria-label={`Quantity for ${ci.label || `cost item ${idx + 1}`}`}
                      value={ci.qty}
                      onChange={e => setCostItems(prev => prev.map((x, i) => i === idx ? { ...x, qty: Number(e.target.value) || 1 } : x))}
                      className="border border-gold/50 rounded-sm px-2 min-h-[44px] text-sm text-center bg-white focus:outline-none focus:border-forest"
                    />
                    <input
                      type="number" min={0} step={0.01} inputMode="decimal"
                      aria-label={`Unit price for ${ci.label || `cost item ${idx + 1}`}`}
                      value={ci.unitPrice}
                      onChange={e => setCostItems(prev => prev.map((x, i) => i === idx ? { ...x, unitPrice: Number(e.target.value) || 0 } : x))}
                      className="border border-gold/50 rounded-sm px-2 min-h-[44px] text-sm text-right bg-white focus:outline-none focus:border-forest"
                    />
                  </div>
                  <div className="text-right text-sm font-semibold text-ink">{currency((ci.qty * ci.unitPrice))}</div>
                </div>
              ))}
            </div>

            {/* Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm font-dm">
                <thead>
                  <tr className="border-b border-gold/20 bg-linen/30">
                    <th className="text-left px-4 py-2.5 font-bebas tracking-widest text-[11px] text-ink/75">DESCRIPTION</th>
                    <th className="text-left px-4 py-2.5 font-bebas tracking-widest text-[11px] text-ink/75 w-36">CATEGORY</th>
                    <th className="text-center px-3 py-2.5 font-bebas tracking-widest text-[11px] text-ink/75 w-16">QTY</th>
                    <th className="text-right px-4 py-2.5 font-bebas tracking-widest text-[11px] text-ink/75 w-28">UNIT PRICE</th>
                    <th className="text-right px-4 py-2.5 font-bebas tracking-widest text-[11px] text-ink/75 w-28">TOTAL</th>
                    <th className="w-8 relative"><span className="sr-only">Remove</span></th>
                  </tr>
                </thead>
                <tbody>
                  {costItems.length === 0 && fnbCostMirror.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-ink/75 font-dm text-sm">
                        No cost items yet — add one below{linkedProposalId ? ' or import from the linked proposal' : ''}
                      </td>
                    </tr>
                  )}
                  {/* Priced food mirrored from the F&B sheet — read-only here;
                      edit the price/qty on the F&B sheet. */}
                  {fnbCostMirror.map((it, i) => (
                    <tr key={`fnbmirror-${(it as any)._tempId ?? i}`} className="border-b border-gold/15 bg-linen/25">
                      <td className="px-4 py-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-ink/80 font-dm text-sm truncate">{it.dishName || 'Menu item'}</span>
                          <span
                            className="flex-none font-bebas tracking-widest text-[11px] px-1.5 py-0.5 bg-forest/10 text-forest"
                            title="Priced on the Food & Beverage sheet — edit it there"
                          >F&amp;B SHEET</span>
                        </div>
                      </td>
                      <td className="px-4 py-2 text-ink/80 font-dm text-xs">Food &amp; Beverage</td>
                      <td className="px-3 py-2 text-center text-ink/80 font-dm text-sm">{it.qty}</td>
                      <td className="px-4 py-2 text-right text-ink/80 font-dm text-sm">
                        {currency(Number(it.unitPrice ?? 0))}
                      </td>
                      <td className="px-4 py-2 text-right font-semibold text-ink">
                        {currency((Number(it.qty || 0) * Number(it.unitPrice ?? 0)))}
                      </td>
                      <td className="px-2 py-2" />
                    </tr>
                  ))}
                  {costItems.map((ci, idx) => (
                    <tr key={ci._id ?? `ci-${idx}`} className="group border-b border-gold/20 hover:bg-linen/40 transition-colors">
                      <td className="px-4 py-2">
                        <input
                          value={ci.label}
                          onChange={e => setCostItems(prev => prev.map((x, i) => i === idx ? { ...x, label: e.target.value } : x))}
                          placeholder="Item description..."
                          aria-label={`Description of cost item ${idx + 1}`}
                          className="w-full bg-transparent border-0 focus:outline-none text-ink font-dm text-sm"
                        />
                      </td>
                      <td className="px-4 py-2">
                        <select
                          aria-label={`Category for ${ci.label || `cost item ${idx + 1}`}`}
                          value={ci.category || ''}
                          onChange={e => setCostItems(prev => prev.map((x, i) => i === idx ? { ...x, category: e.target.value } : x))}
                          className="w-full bg-transparent border-0 focus:outline-none text-ink/80 font-dm text-xs cursor-pointer"
                        >
                          {!ci.category && <option value="">Uncategorised</option>}
                          {['Food & Beverage', 'Bar & Beverages', 'Venue Hire', 'AV & Tech', 'Styling & Decor', 'Staffing', 'Additional', 'Other'].map(c => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="number" min={1}
                          aria-label={`Quantity for ${ci.label || `cost item ${idx + 1}`}`}
                          value={ci.qty}
                          onChange={e => setCostItems(prev => prev.map((x, i) => i === idx ? { ...x, qty: Number(e.target.value) || 1 } : x))}
                          className="w-full bg-transparent border-0 focus:outline-none text-ink text-center font-dm text-sm"
                        />
                      </td>
                      <td className="px-4 py-2">
                        <div className="flex items-center justify-end gap-1">
                          <span className="text-ink/75 text-xs">$</span>
                          <input
                            type="number" min={0} step={0.01}
                            aria-label={`Unit price for ${ci.label || `cost item ${idx + 1}`}`}
                            value={ci.unitPrice}
                            onChange={e => setCostItems(prev => prev.map((x, i) => i === idx ? { ...x, unitPrice: Number(e.target.value) || 0 } : x))}
                            className="w-20 bg-transparent border-0 focus:outline-none text-ink text-right font-dm text-sm"
                          />
                        </div>
                      </td>
                      <td className="px-4 py-2 text-right font-semibold text-ink">
                        {currency((ci.qty * ci.unitPrice))}
                      </td>
                      <td className="px-2 py-2">
                        <button
                          onClick={() => setCostItems(prev => prev.filter((_, i) => i !== idx))}
                          aria-label={`Remove cost item${ci.label ? `: ${ci.label}` : ''}`}
                          title={`Remove cost item${ci.label ? `: ${ci.label}` : ''}`}
                          className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 transition-opacity w-11 h-11 inline-flex items-center justify-center rounded-sm text-ink/75 hover:bg-[#b3261e]/10 hover:text-[#b3261e]"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Add row */}
            <div className="px-4 py-3 border-t border-gold/20">
              <button
                onClick={() => setCostItems(prev => [...prev, { _id: `new-${Date.now()}`, label: '', qty: 1, unitPrice: 0, category: 'Other' }])}
                className="min-h-[40px] max-md:min-h-[44px] font-dm text-xs font-semibold text-forest hover:text-forest flex items-center gap-1.5 border border-forest/30 rounded-sm px-3 min-h-[44px] hover:bg-forest/5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden /> Add item
              </button>
            </div>

            {/* GST toggle + payment notes */}
            <div className="px-5 py-3 border-t border-gold/20 bg-linen/20 flex flex-col gap-3">
              {/* GST toggle */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="font-bebas tracking-widest text-[11px] text-ink/75">PRICES ARE</span>
                <div className="flex rounded-sm overflow-hidden border border-gold/20">
                  <button
                    onClick={() => setGstInclusive(false)}
                    className={`min-h-[40px] max-md:min-h-[44px] font-bebas tracking-widest text-[11px] px-3 py-1.5 transition-colors ${!gstInclusive ? 'bg-forest-dark text-cream' : 'text-ink/80 hover:bg-linen'}`}
                  >GST EXCLUSIVE</button>
                  <button
                    onClick={() => setGstInclusive(true)}
                    className={`min-h-[40px] max-md:min-h-[44px] font-bebas tracking-widest text-[11px] px-3 py-1.5 transition-colors ${gstInclusive ? 'bg-forest-dark text-cream' : 'text-ink/80 hover:bg-linen'}`}
                  >GST INCLUSIVE</button>
                </div>
                <span className="font-dm text-xs text-ink/65">{gstInclusive ? 'Prices already include 15% GST' : 'GST (15%) will be added on top'}</span>
              </div>
            </div>

            {/* Totals */}
            {(costItems.length > 0 || fnbCostMirror.length > 0) && (() => {
              // Include the mirrored F&B priced food so the Costs-tab total is
              // the full client bill (food + manual cost lines), matching the BEO.
              // Only food & beverage lines go on the client's bill (the run sheet
              // and the balance use the same rule); other categories are the
              // venue's own costs. The total used to include them, so it never
              // matched the balance to collect.
              const billedCosts = costItems.filter(ci => isFoodBeverageCost(ci));
              const unbilledCosts = costItems.filter(ci => !isFoodBeverageCost(ci) && ci.qty * ci.unitPrice !== 0);
              const unbilledTotal = unbilledCosts.reduce((sum, ci) => sum + ci.qty * ci.unitPrice, 0);
              const entered = billedCosts.reduce((sum, ci) => sum + ci.qty * ci.unitPrice, 0) + fnbCostMirrorTotal;
              const subtotal = gstInclusive ? entered / 1.15 : entered;
              const gstAmt = gstInclusive ? entered - subtotal : entered * 0.15;
              const total = gstInclusive ? entered : entered + gstAmt;
              const byCategory = costItems.reduce((acc, ci) => {
                // Lines saved before categories existed have none — never print "undefined".
                const cat = ci.category || 'Uncategorised';
                acc[cat] = (acc[cat] ?? 0) + ci.qty * ci.unitPrice;
                return acc;
              }, {} as Record<string, number>);
              if (fnbCostMirrorTotal > 0) {
                byCategory['Food & Beverage'] = (byCategory['Food & Beverage'] ?? 0) + fnbCostMirrorTotal;
              }
              return (
                <div className="border-t border-gold/20 px-5 py-4 flex flex-col md:flex-row gap-6 items-start justify-between bg-linen/30">
                  {/* Category breakdown */}
                  <div className="space-y-1 md:min-w-[280px]">
                    <div className="font-bebas tracking-widest text-[11px] text-ink/75 mb-2">BY CATEGORY</div>
                    {Object.entries(byCategory).map(([cat, amt]) => (
                      <div key={cat} className="flex items-center gap-6 text-xs font-dm">
                        <span className="text-ink/75 w-36">{cat}</span>
                        <span className="text-ink font-semibold whitespace-nowrap">{currency((gstInclusive ? amt / 1.15 : amt))}<span className="font-normal text-ink/75 text-xs ml-1">ex GST</span></span>
                      </div>
                    ))}
                  </div>
                  {/* Summary */}
                  <div className="min-w-[240px] space-y-1">
                    <div className="flex justify-between text-xs font-dm text-ink/80">
                      <span>Subtotal (excl. GST)</span>
                      <span className="font-semibold">{currency(subtotal)}</span>
                    </div>
                    <div className="flex justify-between text-xs font-dm text-ink/80">
                      <span>GST (15%)</span>
                      <span>{currency(gstAmt)}</span>
                    </div>
                    <div className="flex justify-between text-sm font-dm font-bold text-ink border-t border-gold/40 pt-1.5 mt-1.5">
                      <span>On the client's bill (incl. GST)</span>
                      <span>{currency(total)}</span>
                    </div>
                    <div className="font-dm text-xs text-ink/75 pt-1">
                      Priced F&amp;B + food &amp; beverage lines. Excludes the bar tab.
                    </div>
                    {unbilledTotal !== 0 && (
                      <div className="font-dm text-xs text-ink/80 pt-2 mt-1 border-t border-dashed border-gold/40">
                        <b className="font-semibold">Not billed: {currency(unbilledTotal)}</b>{gstInclusive ? '' : ' ex GST'} — {Array.from(new Set(unbilledCosts.map(ci => ci.category || 'Uncategorised'))).join(', ')}.
                        {' '}Set a line's category to Food &amp; Beverage to put it on the bill.
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* ── PROFITABILITY (merged) — your costs vs what the client pays ──
                Revenue = priced food + cost lines + bar tab (what prints on the
                BEO). Enter your expenses here to see profit, all in one place. */}
            {effectiveBookingId && !isStaff && (() => {
              // Not for staff logins (costs and profit; budgets.* is blocked for them).
              // Use the deduped F&B mirror (not raw fnbItems) so a dish priced
              // on BOTH the F&B sheet and as a manual cost line isn't counted
              // twice — keeps REVENUE consistent with the Costs-tab total.
              const foodRevenue = fnbCostMirrorTotal;
              const costRevenue = costItems.reduce((s, ci) => s + Number(ci.qty) * Number(ci.unitPrice), 0);
              const barRevenue = rsTabAmount ? Number(rsTabAmount) : 0;
              const clientChargesTotal = foodRevenue + costRevenue + barRevenue;
              return (
                <div className="px-5 py-5 border-t border-gold/20 no-print">
                  <EventSpendSection bookingId={effectiveBookingId} revenueFromCharges={clientChargesTotal} />
                </div>
              );
            })()}
          </div>
        </section>

          </main>{/* /document column */}
        </div>{/* /section grid */}

        {/* Print footer */}
        <div className="hidden print:block mt-8 border-t-2 border-gold/40 pt-4 space-y-2">
          {footerText && (
            <div data-print-section="footer" className="font-dm text-sm text-ink/80 bg-linen/60 border border-gold/20 px-4 py-3" dangerouslySetInnerHTML={{ __html: safeHtml(footerText) }} />
          )}
          <div className="text-xs text-ink/75 font-dm text-center">
            Prepared by VenueFlowHQ — {new Date().toLocaleDateString("en-NZ", { day: "numeric", month: "long", year: "numeric" })}
          </div>
        </div>
      </div>
      )}

      {/* ── BEO PREVIEW & PRINT MODAL ────────────────────────────────────── */}
      {beoPreviewOpen && effectiveBookingId && (
        <RsDialog onClose={() => setBeoPreviewOpen(false)} returnFocus={exportMenuButtonRef} described
          overlayClassName="fixed inset-0 z-[70] bg-ink/70 backdrop-blur-sm flex flex-col no-print" className="flex-1 min-h-0 flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-3 bg-forest text-cream shadow-lg shrink-0">
            <div className="flex items-center gap-2.5">
              <Eye className="w-5 h-5 text-gold shrink-0" />
              <div>
                <RsDialogTitle asChild><div className="font-bebas tracking-widest text-sm leading-none">PREVIEW &amp; PRINT BEO</div></RsDialogTitle>
                <RsDialogDescription asChild><div className="font-dm text-xs text-cream/85 mt-0.5">This is exactly what will print. Choose what to include on the left.</div></RsDialogDescription>
              </div>
            </div>
            <button onClick={() => setBeoPreviewOpen(false)} className="text-cream/85 hover:text-gold p-1.5 transition-colors" title="Close" aria-label="Close">
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body: controls rail + live preview */}
          <div className="flex-1 flex flex-col md:flex-row min-h-0">
            {/* Controls */}
            <div className="w-full md:w-80 shrink-0 bg-white border-r border-gold/20 overflow-y-auto">
              <div className="px-4 py-3 border-b border-gold/15">
                <div className="font-bebas tracking-widest text-xs text-forest mb-1">WHAT TO INCLUDE</div>
                <p className="font-dm text-xs text-ink/75 mb-2">Untick anything you don't want on this BEO — the preview updates instantly.</p>
                {PRINT_SECTIONS.map(s => {
                  const checked = !printHide.has(s.key);
                  return (
                    <label key={s.key} className="flex items-start gap-2 px-1 py-1.5 hover:bg-linen/50 cursor-pointer rounded-sm">
                      <input type="checkbox" checked={checked} onChange={() => togglePrintSection(s.key)} className="mt-0.5 accent-forest" />
                      <span className="font-dm text-sm text-ink leading-tight">{s.label}</span>
                    </label>
                  );
                })}
                <button onClick={resetPrintHide} className="mt-2 font-bebas tracking-widest text-[11px] text-ink/75 hover:text-forest transition-colors">RESET — SHOW EVERYTHING</button>
              </div>
              {/* Footer note editor */}
              <div className="px-4 py-3">
                <div id="rb-beo-footer-label" className="font-bebas tracking-widest text-xs text-forest mb-1">FOOTER NOTE / MESSAGE</div>
                <p className="font-dm text-xs text-ink/75 mb-2">The closing note at the very bottom — payment terms, a thank-you, anything. Keep “Footer note” ticked above to show it.</p>
                <RichTextarea labelledBy="rb-beo-footer-label" value={footerText} onChange={setFooterText} placeholder="e.g. Final payment of $2,400 due on the day. Grazie!" minHeight="80px" />
                <button
                  onClick={async () => { try { await handleSave(); } catch {} setPreviewNonce(n => n + 1); }}
                  disabled={saving}
                  className="mt-2 w-full font-bebas tracking-widest text-xs bg-forest text-cream hover:bg-forest/90 disabled:opacity-50 px-3 py-2 flex items-center justify-center gap-1.5 transition-colors"
                  title="Save your changes and refresh the preview"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${saving ? 'animate-spin' : ''}`} /> {saving ? 'SAVING…' : 'SAVE & UPDATE PREVIEW'}
                </button>
              </div>
            </div>

            {/* Live preview */}
            <div className="flex-1 min-h-0 bg-ink/20 overflow-auto p-3 md:p-6 flex justify-center">
              <iframe
                id="vf-beo-frame"
                key={previewNonce}
                title="BEO preview"
                src={beoUrl(effectiveBookingId, { format: 'html', nonce: previewNonce, hide: Array.from(printHide) })}
                className="bg-white shadow-2xl w-full max-w-[820px] h-full border-0 rounded-sm"
              />
            </div>
          </div>

          {/* Footer actions */}
          <div className="flex items-center justify-between flex-wrap gap-y-2 gap-2 px-5 py-3 bg-white border-t border-gold/20 shrink-0">
            <button onClick={() => setBeoPreviewOpen(false)} className="font-bebas tracking-widest text-xs text-ink/80 hover:text-ink px-3 py-2 transition-colors">CLOSE</button>
            <div className="flex items-center gap-2">
              <button
                onClick={() => downloadBeo(effectiveBookingId, { copy: 'client' })}
                className="font-bebas tracking-widest text-xs border border-forest/30 text-forest hover:bg-forest/5 px-4 py-2 flex items-center gap-1.5 transition-colors"
                title="With prices, totals and signature lines, to send to the client"
              >
                <Download className="w-3.5 h-3.5" /> CLIENT COPY
              </button>
              <button
                onClick={() => downloadBeo(effectiveBookingId)}
                className="font-bebas tracking-widest text-xs border border-forest/30 text-forest hover:bg-forest/5 px-4 py-2 flex items-center gap-1.5 transition-colors"
                title="The event order for the team: no prices or signature lines"
              >
                <Download className="w-3.5 h-3.5" /> DOWNLOAD PDF
              </button>
              <button
                onClick={() => { const f = document.getElementById('vf-beo-frame') as HTMLIFrameElement | null; try { f?.contentWindow?.focus(); f?.contentWindow?.print(); } catch {} }}
                className="font-bebas tracking-widest text-xs bg-gold text-ink hover:bg-gold/90 px-5 py-2 flex items-center gap-1.5 transition-colors"
                title="Print this BEO"
              >
                <Printer className="w-3.5 h-3.5" /> PRINT
              </button>
            </div>
          </div>
        </RsDialog>
      )}

      {/* ── SMART PASTE IMPORT MODAL ─────────────────────────────────────── */}
      {showPasteImport && (
        <RsDialog onClose={() => setShowPasteImport(false)} described
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 no-print" className="bg-white w-full max-w-3xl max-h-[92vh] flex flex-col shadow-2xl">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-gold/50 bg-forest shrink-0">
              <div>
                <RsDialogTitle asChild><div className="font-bebas tracking-widest text-gold text-lg">SMART PASTE — IMPORT FROM TEXT</div></RsDialogTitle>
                <RsDialogDescription asChild><div className="font-dm text-white/85 text-xs mt-0.5">Paste an email, booking notes, or Word doc — AI extracts everything relevant</div></RsDialogDescription>
              </div>
              <button onClick={() => { setShowPasteImport(false); setParsedData(null); setEditedParsedTimeline([]); setPasteText(''); }} className="text-white/50 hover:text-white transition-colors" aria-label="Close">
                <span className="text-2xl leading-none" aria-hidden>&times;</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {!parsedData ? (
                <>
                  <div>
                    <label htmlFor="rb-paste-import-text" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-2">PASTE YOUR TEXT BELOW</label>
                    <textarea id="rb-paste-import-text"
                      autoFocus
                      value={pasteText}
                      onChange={e => setPasteText(e.target.value)}
                      onPaste={e => {
                        const text = e.clipboardData.getData('text');
                        if (text) {
                          e.preventDefault();
                          const t = e.target as HTMLTextAreaElement;
                          const start = t.selectionStart ?? pasteText.length;
                          const end = t.selectionEnd ?? pasteText.length;
                          setPasteText(pasteText.slice(0, start) + text + pasteText.slice(end));
                        }
                      }}
                      placeholder={`Paste anything — an email, booking notes, a client brief, a Word doc...\n\nExamples of what gets extracted:\n• Event details (date, guests, contact info, space name)\n• Dietary requirements (e.g. "5 vegetarian, 2 gluten free")\n• Menu / F&B items (courses, dishes, quantities)\n• Event timeline (6pm – Guests arrive, 7pm – Dinner service...)`}
                      rows={12}
                      className="w-full rounded-sm border border-gold/20 focus:outline-none focus:border-forest font-dm text-sm p-3 resize-none"
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <Button
                      onClick={() => parseRunsheetMutation.mutate({ text: pasteText, eventType: eventType || undefined })}
                      disabled={!pasteText.trim() || parseRunsheetMutation.isPending}
                      className="bg-forest hover:bg-forest/90 text-white font-bebas tracking-widest text-sm rounded-sm px-6 py-2.5 flex items-center gap-2"
                    >
                      {parseRunsheetMutation.isPending ? (
                        <><span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> ANALYSING...</>
                      ) : (
                        <><FileText className="w-4 h-4" /> EXTRACT WITH AI</>
                      )}
                    </Button>
                    <span className="font-dm text-xs text-ink/75">AI will extract event details, dietaries, F&B items and timeline</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <div className="font-bebas tracking-widest text-sm text-forest">REVIEW EXTRACTED DATA — CHOOSE WHAT TO APPLY</div>
                    <button onClick={() => { setParsedData(null); setEditedParsedTimeline([]); }} className="font-dm text-xs text-ink/75 hover:text-ink underline">← Back to paste</button>
                  </div>

                  {/* ── EVENT DETAILS ── */}
                  {parsedData.eventDetails && Object.values(parsedData.eventDetails).some(v => v) && (
                    <div className="border border-gold/50">
                      <div className="flex items-center gap-2 px-4 py-2.5 bg-linen border-b border-gold/20">
                        <input type="checkbox" checked={includeEventDetails} onChange={e => setIncludeEventDetails(e.target.checked)} className="accent-forest" />
                        <span className="font-bebas tracking-widest text-xs text-forest">EVENT DETAILS</span>
                        <span className="font-dm text-xs text-ink/75 ml-auto">Will overwrite existing fields</span>
                      </div>
                      <div className="p-4 grid grid-cols-2 gap-x-6 gap-y-2">
                        {parsedData.eventDetails.eventDate && <div className="font-dm text-xs"><span className="text-ink/75">Date:</span> <span className="text-ink font-medium">{parsedData.eventDetails.eventDate}</span></div>}
                        {parsedData.eventDetails.guestCount && <div className="font-dm text-xs"><span className="text-ink/75">Guests:</span> <span className="text-ink font-medium">{parsedData.eventDetails.guestCount}</span></div>}
                        {parsedData.eventDetails.eventType && <div className="font-dm text-xs"><span className="text-ink/75">Event type:</span> <span className="text-ink font-medium">{parsedData.eventDetails.eventType}</span></div>}
                        {parsedData.eventDetails.spaceName && <div className="font-dm text-xs"><span className="text-ink/75">Space:</span> <span className="text-ink font-medium">{parsedData.eventDetails.spaceName}</span></div>}
                        {parsedData.eventDetails.contactName && <div className="font-dm text-xs"><span className="text-ink/75">Contact:</span> <span className="text-ink font-medium">{parsedData.eventDetails.contactName}</span></div>}
                        {parsedData.eventDetails.contactEmail && <div className="font-dm text-xs"><span className="text-ink/75">Email:</span> <span className="text-ink font-medium">{parsedData.eventDetails.contactEmail}</span></div>}
                        {parsedData.eventDetails.contactPhone && <div className="font-dm text-xs"><span className="text-ink/75">Phone:</span> <span className="text-ink font-medium">{parsedData.eventDetails.contactPhone}</span></div>}
                        {parsedData.eventDetails.venueSetup && <div className="font-dm text-xs col-span-2"><span className="text-ink/75">Setup:</span> <span className="text-ink font-medium">{parsedData.eventDetails.venueSetup}</span></div>}
                      </div>
                    </div>
                  )}

                  {/* ── DIETARY REQUIREMENTS ── */}
                  {parsedData.dietaries && parsedData.dietaries.length > 0 && (
                    <div className="border border-gold/50">
                      <div className="flex items-center gap-2 px-4 py-2.5 bg-linen border-b border-gold/20">
                        <input type="checkbox" checked={includeDietaries} onChange={e => setIncludeDietaries(e.target.checked)} className="accent-forest" />
                        <span className="font-bebas tracking-widest text-xs text-forest">DIETARY REQUIREMENTS</span>
                        <span className="font-dm text-xs text-ink/75 ml-1">({parsedData.dietaries.length})</span>
                        <span className="font-dm text-xs text-ink/75 ml-auto">Added to existing requirements</span>
                      </div>
                      <div className="p-3 flex flex-wrap gap-2">
                        {parsedData.dietaries.map((d, i) => (
                          <div key={i} className="bg-blue-50 border border-blue-200 px-3 py-1.5 text-xs font-dm">
                            <span className="font-semibold text-blue-800">{d.name}</span>
                            <span className="text-forest ml-1">×{d.count}</span>
                            {d.notes && <span className="text-forest ml-1">({d.notes})</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* ── F&B ITEMS ── */}
                  {parsedData.fnbItems && parsedData.fnbItems.length > 0 && (
                    <div className="border border-gold/50">
                      <div className="flex items-center gap-2 px-4 py-2.5 bg-linen border-b border-gold/20">
                        <input type="checkbox" checked={includeFnb} onChange={e => setIncludeFnb(e.target.checked)} className="accent-forest" />
                        <span className="font-bebas tracking-widest text-xs text-forest">F&B ITEMS</span>
                        <span className="font-dm text-xs text-ink/75 ml-1">({parsedData.fnbItems.length})</span>
                        <span className="font-dm text-xs text-ink/75 ml-auto">Appended to F&B sheet</span>
                      </div>
                      <div className="divide-y divide-gold/10">
                        <div className="grid grid-cols-12 gap-1 px-3 py-1.5 bg-linen/60">
                          <div className="col-span-3 font-bebas text-[11px] tracking-widest text-ink/75">COURSE</div>
                          <div className="col-span-5 font-bebas text-[11px] tracking-widest text-ink/75">DISH</div>
                          <div className="col-span-2 font-bebas text-[11px] tracking-widest text-ink/75">QTY</div>
                          <div className="col-span-2 font-bebas text-[11px] tracking-widest text-ink/75">TIME</div>
                        </div>
                        {parsedData.fnbItems.map((fi, i) => (
                          <div key={i} className="grid grid-cols-12 gap-1 px-3 py-1.5 font-dm text-xs text-ink items-center">
                            <div className="col-span-3 text-ink/80">{fi.course ?? '—'}</div>
                            <div className="col-span-5 font-medium">{fi.dishName}</div>
                            <div className="col-span-2">{fi.qty}</div>
                            <div className="col-span-2 text-ink/80">{fi.serviceTime ?? '—'}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* ── TIMELINE ITEMS ── */}
                  {editedParsedTimeline.length > 0 && (
                    <div className="border border-gold/50">
                      <div className="flex items-center gap-2 px-4 py-2.5 bg-linen border-b border-gold/20">
                        <input type="checkbox" checked={includeTimeline} onChange={e => setIncludeTimeline(e.target.checked)} className="accent-forest" />
                        <span className="font-bebas tracking-widest text-xs text-forest">TIMELINE ITEMS</span>
                        <span className="font-dm text-xs text-ink/75 ml-1">({editedParsedTimeline.length})</span>
                        <span className="font-dm text-xs text-ink/75 ml-auto">Appended to timeline — click to edit</span>
                      </div>
                      <div className="divide-y divide-gold/10">
                        <div className="grid grid-cols-12 gap-1 px-3 py-1.5 bg-linen/60">
                          <div className="col-span-2 font-bebas text-[11px] tracking-widest text-ink/75">TIME</div>
                          <div className="col-span-1 font-bebas text-[11px] tracking-widest text-ink/75">MINS</div>
                          <div className="col-span-4 font-bebas text-[11px] tracking-widest text-ink/75">TITLE</div>
                          <div className="col-span-2 font-bebas text-[11px] tracking-widest text-ink/75">CATEGORY</div>
                          <div className="col-span-2 font-bebas text-[11px] tracking-widest text-ink/75">NOTES</div>
                          <div className="col-span-1"></div>
                        </div>
                        {editedParsedTimeline.map((item: any, i: number) => (
                          <div key={item._editId ?? i} className="grid grid-cols-12 gap-1 px-3 py-1.5 items-center text-sm font-dm hover:bg-linen/30 group">
                            <div className="col-span-2">
                              <input type="text" value={item.time ?? ''} onChange={e => setEditedParsedTimeline(prev => prev.map((p, j) => j === i ? { ...p, time: e.target.value } : p))}
                                className="w-full font-mono text-xs text-forest font-semibold bg-transparent border border-transparent hover:border-gold/40 focus:border-forest focus:outline-none px-1 py-0.5" placeholder="HH:MM" aria-label={`Time for ${item.title || `item ${i + 1}`}`} />
                            </div>
                            <div className="col-span-1">
                              <input type="text" inputMode="numeric" value={item.duration > 0 ? String(item.duration) : ''} onChange={e => { const raw = e.target.value.replace(/[^\d]/g, ''); setEditedParsedTimeline(prev => prev.map((p, j) => j === i ? { ...p, duration: raw === '' ? 0 : Number(raw) } : p)); }}
                                className="w-full text-xs text-ink/75 bg-transparent border border-transparent hover:border-gold/40 focus:border-forest focus:outline-none px-1 py-0.5" placeholder="—" aria-label={`Minutes for ${item.title || `item ${i + 1}`}`} />
                            </div>
                            <div className="col-span-4">
                              <input type="text" value={item.title ?? ''} onChange={e => setEditedParsedTimeline(prev => prev.map((p, j) => j === i ? { ...p, title: e.target.value } : p))}
                                className="w-full font-medium text-ink text-sm bg-transparent border border-transparent hover:border-gold/40 focus:border-forest focus:outline-none px-1 py-0.5" placeholder="Title" aria-label={`Title of item ${i + 1}`} />
                            </div>
                            <div className="col-span-2">
                              <select aria-label={`Category for ${item.title || `item ${i + 1}`}`} value={item.category ?? 'other'} onChange={e => setEditedParsedTimeline(prev => prev.map((p, j) => j === i ? { ...p, category: e.target.value } : p))}
                                className={`w-full text-[11px] font-bebas px-1 py-0.5 border border-transparent hover:border-gold/40 focus:border-forest focus:outline-none ${catStyle(String(item.category ?? 'other').toLowerCase())}`}>
                                {CATEGORIES.map(c => (
                                <option key={c.value} value={c.value}>{c.label}</option>
                              ))}
                            </select>
                          </div>
                          {/* DESCRIPTION */}
                          <div className="col-span-2">
                            <input type="text" value={item.description ?? ''} onChange={e => setEditedParsedTimeline(prev => prev.map((p, j) => j === i ? { ...p, description: e.target.value } : p))}
                              className="w-full text-xs text-ink/80 bg-transparent border border-transparent hover:border-gold/40 focus:border-forest focus:outline-none px-1 py-0.5" placeholder="Notes…" aria-label={`Notes for ${item.title || `item ${i + 1}`}`} />
                          </div>
                          {/* DELETE */}
                          <div className="col-span-1 flex justify-end">
                            <button onClick={() => setEditedParsedTimeline(prev => prev.filter((_, j) => j !== i))}
                              className="opacity-100 md:opacity-0 md:group-hover:opacity-100 text-ink/75 hover:text-red-500 transition-all p-0.5" title="Remove" aria-label={`Remove ${item.title || `item ${i + 1}`}`}>
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  )}

                  {/* No data found */}
                  {!parsedData.eventDetails && (!parsedData.dietaries || parsedData.dietaries.length === 0) && (!parsedData.fnbItems || parsedData.fnbItems.length === 0) && editedParsedTimeline.length === 0 && (
                    <div className="text-center py-10 text-ink/75 font-dm text-sm">
                      <AlertCircle className="w-8 h-8 mx-auto mb-2 opacity-30" />
                      Nothing recognisable was found. Try pasting more detailed text with dates, times, guest counts, or a menu.
                    </div>
                  )}
                </>
              )}
            </div>

            {parsedData && (
              <div className="px-6 py-4 border-t border-gold/50 flex items-center justify-between bg-linen/50 shrink-0">
                <span className="font-dm text-xs text-ink/80">Selected sections will be applied to the runsheet</span>
                <div className="flex gap-3">
                  <button onClick={() => { setShowPasteImport(false); setParsedData(null); setEditedParsedTimeline([]); setPasteText(''); }} className="font-bebas tracking-widest text-xs text-ink/80 hover:text-ink border border-ink/20 px-4 py-2">CANCEL</button>
                  <Button onClick={applyParsedData} className="bg-forest hover:bg-forest/90 text-white font-bebas tracking-widest text-sm rounded-sm px-6 py-2 flex items-center gap-2">
                    <Plus className="w-4 h-4" /> APPLY TO RUNSHEET
                  </Button>
                </div>
              </div>
            )}
        </RsDialog>
      )}

      {/* ── EDIT CONFLICT ─────────────────────────────────────────────────── */}
      {/* No Escape or click-away: closing it without a choice would leave
          saving stopped with nothing on screen to say so. It opens while
          someone may be typing, so focus goes to the dialog, not a button. */}
      {conflict && (
        <RsDialog onClose={() => {}} role="alertdialog" described closeOnEscape={false} focusDialog
          overlayClassName="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4 no-print" className="bg-white w-full max-w-md shadow-2xl">
            <div className="flex items-center gap-2 px-5 py-4 border-b border-gold/50 bg-forest">
              <AlertTriangle className="w-4 h-4 text-cream" />
              <RsDialogTitle asChild><span className="font-bebas tracking-widest text-cream">SOMEONE ELSE CHANGED THIS RUN SHEET</span></RsDialogTitle>
            </div>
            <RsDialogDescription asChild><div className="p-5 space-y-3 font-dm text-sm text-ink">
              <p>It was saved somewhere else while you had it open — by someone else, or in another tab. Saving stopped here so neither of you loses work.</p>
              <p className="text-ink/80"><strong>Load the latest</strong> to see their changes; anything you changed in the last few seconds that hasn't saved will be lost. <strong>Keep mine</strong> saves this page over theirs.</p>
            </div></RsDialogDescription>
            <div className="flex flex-col-reverse sm:flex-row gap-2 px-5 py-4 border-t border-gold/20">
              <Button variant="outline" onClick={keepMyVersion} disabled={resolvingConflict} className="flex-1 rounded-sm border-gold/40 font-bebas tracking-widest text-xs min-h-[44px]">
                {resolvingConflict ? 'SAVING…' : 'KEEP MINE'}
              </Button>
              <Button onClick={loadLatestVersion} disabled={resolvingConflict} className="flex-1 bg-forest hover:bg-forest/90 text-white rounded-sm font-bebas tracking-widest text-xs min-h-[44px]">
                LOAD THE LATEST
              </Button>
            </div>
        </RsDialog>
      )}

      {/* ── DIETARY OPTIONS MANAGER MODAL ────────────────────────────────── */}
      {showDietaryManager && (
        <RsDialog onClose={() => setShowDietaryManager(false)} described
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" className="bg-white w-full max-w-md shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gold/50 bg-forest">
              <div className="flex items-center gap-2">
                <Leaf className="w-4 h-4 text-cream" />
                <RsDialogTitle asChild><span className="font-bebas tracking-widest text-cream">MANAGE DIETARY OPTIONS</span></RsDialogTitle>
              </div>
              <button aria-label="Close" onClick={() => setShowDietaryManager(false)} className="text-cream/85 hover:text-cream transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 max-h-[60vh] overflow-y-auto">
              <RsDialogDescription asChild><p className="font-dm text-xs text-ink/80">These options appear as quick-add buttons in the Dietary Requirements section.</p></RsDialogDescription>
              <div className="space-y-2">
                {editingDietaries.map((d, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="flex-1 font-dm text-sm text-ink bg-linen px-3 py-1.5 border border-gold/50">{d}</span>
                    <button aria-label="Delete dietary" onClick={() => setEditingDietaries(prev => prev.filter((_, idx) => idx !== i))} className="text-ink/75 hover:text-red-500 transition-colors">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex gap-2 pt-1">
                <Input
                  value={newDietaryOption}
                  onChange={e => setNewDietaryOption(e.target.value)}
                  placeholder="Add new option..."
                  aria-label="New dietary option"
                  className="flex-1 rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm"
                  onKeyDown={e => {
                    if (e.key === 'Enter' && newDietaryOption.trim()) {
                      setEditingDietaries(prev => [...prev, newDietaryOption.trim()]);
                      setNewDietaryOption('');
                    }
                  }}
                />
                <Button
                  onClick={() => { if (newDietaryOption.trim()) { setEditingDietaries(prev => [...prev, newDietaryOption.trim()]); setNewDietaryOption(''); } }}
                  className="bg-forest hover:bg-forest/90 text-white rounded-sm font-bebas tracking-widest text-xs px-3 gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> ADD
                </Button>
              </div>
            </div>
            <div className="flex gap-2 px-5 py-4 border-t border-gold/20">
              <Button variant="outline" onClick={() => setShowDietaryManager(false)} className="flex-1 rounded-sm border-gold/20 font-bebas tracking-widest text-xs">CANCEL</Button>
              <Button onClick={saveDietaryOptions} disabled={updateVenueMutation.isPending} className="flex-1 bg-forest hover:bg-forest/90 text-white rounded-sm font-bebas tracking-widest text-xs">
                {updateVenueMutation.isPending ? 'SAVING...' : 'SAVE OPTIONS'}
              </Button>
            </div>
        </RsDialog>
      )}

      {/* ── SETUP TEMPLATES MANAGER MODAL ─────────────────────────────────── */}
      {showSetupManager && (
        <RsDialog onClose={() => setShowSetupManager(false)} described
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" className="bg-white w-full max-w-lg shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gold/50 bg-forest">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-cream" />
                <RsDialogTitle asChild><span className="font-bebas tracking-widest text-cream">MANAGE SETUP TEMPLATES</span></RsDialogTitle>
              </div>
              <button aria-label="Close" onClick={() => setShowSetupManager(false)} className="text-cream/85 hover:text-cream transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 max-h-[50vh] overflow-y-auto">
              <RsDialogDescription asChild><p className="font-dm text-xs text-ink/80">These templates appear as quick-fill buttons in the Venue Setup section.</p></RsDialogDescription>
              <div className="space-y-2">
                {editingSetups.map((t, i) => (
                  <div key={i} className="flex items-start gap-2 p-3 border border-gold/50 bg-linen/50">
                    <div className="flex-1 min-w-0">
                      <div className="font-bebas tracking-widest text-xs text-ink mb-1">{t.label}</div>
                      <div className="font-dm text-xs text-ink/80 truncate">{t.value}</div>
                    </div>
                    <button aria-label="Delete setup" onClick={() => setEditingSetups(prev => prev.filter((_, idx) => idx !== i))} className="text-ink/75 hover:text-red-500 transition-colors flex-shrink-0 mt-0.5">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="space-y-2 pt-1 border-t border-gold/20">
                <div className="font-bebas tracking-widest text-[11px] text-ink/75">ADD NEW TEMPLATE</div>
                <Input
                  value={newSetupLabel}
                  onChange={e => setNewSetupLabel(e.target.value)}
                  placeholder="Template name (e.g. Cocktail)"
                  aria-label="New template name"
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm"
                />
                <Textarea
                  value={newSetupValue}
                  onChange={e => setNewSetupValue(e.target.value)}
                  placeholder="Setup description..."
                  aria-label="New template setup description"
                  rows={2}
                  className="rounded-sm border border-gold/20 focus-visible:ring-0 focus-visible:border-forest text-sm"
                />
                <Button
                  onClick={() => {
                    if (newSetupLabel.trim() && newSetupValue.trim()) {
                      setEditingSetups(prev => [...prev, { label: newSetupLabel.trim(), value: newSetupValue.trim() }]);
                      setNewSetupLabel('');
                      setNewSetupValue('');
                    }
                  }}
                  className="w-full bg-gold hover:bg-gold/90 text-ink rounded-sm font-bebas tracking-widest text-xs gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> ADD TEMPLATE
                </Button>
              </div>
            </div>
            <div className="flex gap-2 px-5 py-4 border-t border-gold/20">
              <Button variant="outline" onClick={() => setShowSetupManager(false)} className="flex-1 rounded-sm border-gold/20 font-bebas tracking-widest text-xs">CANCEL</Button>
              <Button onClick={saveSetupTemplates} disabled={updateVenueMutation.isPending} className="flex-1 bg-forest hover:bg-forest/90 text-white rounded-sm font-bebas tracking-widest text-xs">
                {updateVenueMutation.isPending ? 'SAVING...' : 'SAVE TEMPLATES'}
              </Button>
            </div>
        </RsDialog>
      )}

      {/* ── MENU CATALOGUE SELECTOR MODAL ────────────────────────────────── */}
      {showCatalogSelector && (
        <RsDialog onClose={() => setShowCatalogSelector(false)} described
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 no-print" className="bg-white w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl">
            {/* Modal header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-gold/50 bg-forest">
              <div>
                <RsDialogTitle asChild><div className="font-bebas tracking-widest text-gold text-lg">ADD FROM MENU CATALOGUE</div></RsDialogTitle>
                <RsDialogDescription asChild><div className="font-dm text-white/85 text-xs mt-0.5">Pick across categories — your selection is kept until you add. Prices exclude GST.</div></RsDialogDescription>
                {gstInclusive && (
                  <div className="font-dm text-gold text-xs mt-1">This runsheet is set to &ldquo;prices include GST&rdquo; — catalogue prices don&rsquo;t, so check the Costs tab.</div>
                )}
              </div>
              <button onClick={() => setShowCatalogSelector(false)} className="text-white/50 hover:text-white transition-colors" aria-label="Close">
                <span className="text-2xl leading-none" aria-hidden>&times;</span>
              </button>
            </div>

            {/* Type selector */}
            <div className="flex border-b border-gold/50">
              {(['food', 'drink'] as const).map(t => (
                <button
                  key={t}
                  onClick={() => { setCatalogSelectorType(t); setCatalogSelectorCategoryId(null); setCatalogSelectedItems(new Map()); }}
                  className={`flex-1 py-3 font-bebas tracking-widest text-sm transition-colors ${
                    catalogSelectorType === t ? 'bg-forest text-white' : 'text-ink/80 hover:bg-linen'
                  }`}
                >
                  {t === 'food' ? '🍽 FOOD' : '🍷 DRINKS'}
                </button>
              ))}
            </div>

            <div className="flex flex-1 overflow-hidden">
              {/* Category list */}
              <div className="w-44 border-r border-gold/50 overflow-y-auto bg-linen/50">
                <div className="font-bebas tracking-widest text-[11px] text-ink/75 px-3 pt-3 pb-1">CATEGORIES</div>
                {!catalogCategories || catalogCategories.length === 0 ? (
                  <div className="px-3 py-4 text-xs font-dm text-ink/75">No categories yet. Add them in Settings → Menu Catalogue.</div>
                ) : (
                  catalogCategories.map((cat: any) => (
                    <button
                      key={cat.id}
                      onClick={() => { setCatalogSelectorCategoryId(cat.id); }}
                      className={`w-full text-left px-3 py-2.5 font-dm text-sm transition-colors border-b border-gold/20 ${
                        catalogSelectorCategoryId === cat.id ? 'bg-forest text-white' : 'hover:bg-linen text-ink'
                      }`}
                    >
                      {cat.name}
                      {cat.description && <div className={`text-xs mt-0.5 truncate ${catalogSelectorCategoryId === cat.id ? 'text-white/85' : 'text-ink/75'}`}>{cat.description}</div>}
                    </button>
                  ))
                )}
              </div>

              {/* Items list */}
              <div className="flex-1 overflow-y-auto">
                {!catalogSelectorCategoryId ? (
                  <div className="flex flex-col items-center justify-center h-full text-ink/75 font-dm text-sm">
                    <UtensilsCrossed className="w-8 h-8 mb-2 opacity-20" />
                    Select a category to browse items
                  </div>
                ) : !catalogItems || catalogItems.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-ink/75 font-dm text-sm">
                    <UtensilsCrossed className="w-8 h-8 mb-2 opacity-20" />
                    No items in this category yet
                  </div>
                ) : (
                  <div className="divide-y divide-gold/20">
                    {(() => {
                      const catName = catalogCategories?.find((c: any) => c.id === catalogSelectorCategoryId)?.name ?? 'Other';
                      const toggle = (item: any) => setCatalogSelectedItems(prev => {
                        const next = new Map(prev);
                        if (next.has(item.id)) next.delete(item.id);
                        // Food from the catalogue is for the whole room by default
                        // (a set-amount grazing table is one); drinks are counted
                        // per bottle/serve, so they stay at 1.
                        else next.set(item.id, { item, qty: catalogSelectorType === 'food' ? catalogueDefaultQty(item, defaultCovers) : 1, categoryName: catName });
                        return next;
                      });
                      const setQty = (item: any, q: number) => setCatalogSelectedItems(prev => {
                        const next = new Map(prev);
                        if (q <= 0) { next.delete(item.id); return next; }
                        next.set(item.id, { item, qty: q, categoryName: next.get(item.id)?.categoryName ?? catName });
                        return next;
                      });
                      return catalogItems.map((item: any) => {
                        const entry = catalogSelectedItems.get(item.id);
                        const isSelected = !!entry;
                        const qty = entry?.qty ?? (catalogSelectorType === 'food' ? catalogueDefaultQty(item, defaultCovers) : 1);
                        return (
                        <div
                          key={item.id}
                          className={`px-4 py-3 flex items-start gap-3 transition-colors ${
                            isSelected ? 'bg-forest/10 border-l-2 border-forest' : 'border-l-2 border-transparent hover:bg-linen'
                          }`}
                        >
                          {/* Checkbox toggle */}
                          <button
                            onClick={() => toggle(item)}
                            aria-label={`Select ${item.name}`}
                            aria-pressed={isSelected}
                            className={`mt-0.5 w-4 h-4 border-2 flex-shrink-0 flex items-center justify-center transition-colors ${
                              isSelected ? 'bg-forest border-forest' : 'border-ink/30'
                            }`}
                          >
                            {isSelected && <span className="text-white text-xs leading-none" aria-hidden>✓</span>}
                          </button>
                          {/* Item info */}
                          <div className="flex-1 min-w-0 cursor-pointer" onClick={() => toggle(item)}>
                            <div className="font-dm text-sm font-medium text-ink">{item.name}</div>
                            {item.description && <div className="font-dm text-xs text-ink/80 mt-0.5 truncate">{item.description}</div>}
                            {item.allergens && <div className="font-dm text-xs text-amber-800 mt-0.5">{item.allergens}</div>}
                          </div>
                          {/* Qty input (only when selected) */}
                          {isSelected && (
                            <div className="flex items-center gap-1 flex-shrink-0">
                              <button
                                onClick={e => { e.stopPropagation(); setQty(item, qty - 1); }}
                                aria-label={`One fewer ${item.name}`}
                                className="w-5 h-5 border border-forest/40 text-forest hover:bg-forest/10 flex items-center justify-center text-xs font-bold"
                              >-</button>
                              <input
                                type="number"
                                min={1}
                                value={qty}
                                onClick={e => e.stopPropagation()}
                                onChange={e => setQty(item, Math.max(1, parseInt(e.target.value) || 1))}
                                aria-label={`Quantity of ${item.name}`}
                                className="w-10 text-center text-xs font-dm border border-gold/20 focus:border-forest focus:outline-none py-0.5"
                              />
                              <button
                                onClick={e => { e.stopPropagation(); setQty(item, qty + 1); }}
                                aria-label={`One more ${item.name}`}
                                className="w-5 h-5 border border-forest/40 text-forest hover:bg-forest/10 flex items-center justify-center text-xs font-bold"
                              >+</button>
                            </div>
                          )}
                          {/* Price */}
                          {item.price > 0 && (
                            <div className="text-right flex-shrink-0">
                              <div className="font-dm text-sm font-semibold text-ink">${(item.price / 100).toFixed(2)}</div>
                              <div className="font-bebas text-[11px] text-ink/75 tracking-widest">{item.pricingType === 'per_person' ? 'PP' : item.unit === 'bottle' ? 'BOTTLE' : item.unit === 'table' ? 'SET' : 'EACH'}</div>
                            </div>
                          )}
                        </div>
                        );
                      });
                    })()}
                  </div>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="px-6 py-4 border-t border-gold/50 flex items-center justify-between bg-linen/50">
              <span className="font-dm text-sm text-ink/75">
                {catalogSelectedItems.size > 0
                  ? (() => {
                      const entries = Array.from(catalogSelectedItems.values());
                      const totalQty = entries.reduce((a, e) => a + e.qty, 0);
                      const g = Number(guestCount) || 0;
                      const est = entries.reduce((a, e) => {
                        const mult = e.item.pricingType === 'per_person' ? (g || e.qty) : e.qty;
                        return a + catalogPriceDollars(e.item) * mult;
                      }, 0);
                      return `${catalogSelectedItems.size} item${catalogSelectedItems.size > 1 ? 's' : ''} · ${totalQty} qty${est > 0 ? ` · ~${currency(est)} est.` : ''}`;
                    })()
                  : 'Select items to add across any category'}
              </span>
              <div className="flex gap-3">
                <button onClick={() => setShowCatalogSelector(false)} className="font-bebas tracking-widest text-xs text-ink/80 hover:text-ink border border-ink/20 px-4 py-2">CANCEL</button>
                <Button
                  onClick={addCatalogItemsToFnb}
                  disabled={catalogSelectedItems.size === 0}
                  className="bg-forest hover:bg-forest/90 disabled:opacity-40 text-white font-bebas tracking-widest text-sm rounded-sm px-6 py-2 flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" /> ADD {catalogSelectedItems.size > 0 ? catalogSelectedItems.size : ''} ITEMS
                </Button>
              </div>
            </div>
        </RsDialog>
      )}

      {/* ── AI F&B PASTE MODAL ──────────────────────────────────────────── */}
      {showFnbPaste && (
        <RsDialog onClose={() => setShowFnbPaste(false)} described
          overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 no-print" className="bg-white w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-gold/50 bg-forest">
              <div>
                <RsDialogTitle asChild><div className="font-bebas tracking-widest text-gold text-lg flex items-center gap-2">
                  <Sparkles className="w-5 h-5" aria-hidden /> AI F&B PASTE
                </div></RsDialogTitle>
                <RsDialogDescription asChild><div className="font-dm text-white/85 text-xs mt-0.5">Paste a catering brief, menu notes, or email — AI will extract the F&B items</div></RsDialogDescription>
              </div>
              <button aria-label="Close" onClick={() => setShowFnbPaste(false)} className="text-white/50 hover:text-white transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>
            {/* Body */}
            <div className="flex-1 overflow-y-auto">
              {fnbParsedItems.length === 0 ? (
                <div className="p-6 space-y-4">
                  <div>
                    <label htmlFor="rb-fnb-paste-text" className="font-bebas tracking-widest text-[11px] text-ink/75 block mb-2">PASTE CATERING TEXT</label>
                    <textarea id="rb-fnb-paste-text"
                      autoFocus
                      value={fnbPasteText}
                      onChange={e => setFnbPasteText(e.target.value)}
                      onPaste={e => {
                        const text = e.clipboardData.getData("text");
                        if (text) {
                          e.preventDefault();
                          const t = e.target as HTMLTextAreaElement;
                          const start = t.selectionStart ?? fnbPasteText.length;
                          const end = t.selectionEnd ?? fnbPasteText.length;
                          setFnbPasteText(fnbPasteText.slice(0, start) + text + fnbPasteText.slice(end));
                        }
                      }}
                      placeholder="Paste menu details, catering brief, or email here..."
                      rows={10}
                      className="w-full min-h-[220px] border border-gold/20 rounded-sm font-dm text-sm resize-none focus:outline-none focus:border-forest p-3"
                    />
                  </div>
                  <div className="flex items-center gap-3 text-xs font-dm text-ink/75">
                    <span>Guest count: <strong className="text-ink/75">{guestCount || 'not set'}</strong></span>
                    <span>•</span>
                    <span>Event type: <strong className="text-ink/75">{eventType || 'not set'}</strong></span>
                  </div>
                </div>
              ) : (
                <div className="p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="font-bebas tracking-widest text-sm text-ink">
                      {fnbParsedItems.filter((it: any) => it._selected).length} of {fnbParsedItems.length} items selected
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => setFnbParsedItems(prev => prev.map(it => ({ ...it, _selected: true })))}
                        className="font-bebas tracking-widest text-[11px] text-forest hover:underline"
                      >
                        SELECT ALL
                      </button>
                      <span className="text-ink/45">•</span>
                      <button
                        onClick={() => setFnbParsedItems(prev => prev.map(it => ({ ...it, _selected: false })))}
                        className="font-bebas tracking-widest text-[11px] text-ink/75 hover:underline"
                      >
                        DESELECT ALL
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    {fnbParsedItems.map((item: any, idx: number) => (
                      <button
                        type="button"
                        key={item._editId}
                        onClick={() => setFnbParsedItems(prev => prev.map((it, i) => i === idx ? { ...it, _selected: !it._selected } : it))}
                        aria-pressed={!!item._selected}
                        className={`w-full text-left flex items-start gap-3 px-3 py-2.5 cursor-pointer border-l-2 transition-colors ${
                          item._selected ? 'bg-forest/5 border-forest' : 'bg-white border-transparent hover:bg-linen'
                        }`}
                      >
                        <div aria-hidden className={`mt-0.5 w-4 h-4 border-2 flex-shrink-0 flex items-center justify-center transition-colors ${
                          item._selected ? 'bg-forest border-forest' : 'border-ink/30'
                        }`}>
                          {item._selected && <span className="text-white text-xs leading-none">✓</span>}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-dm text-sm font-semibold text-ink">{item.dishName}</span>
                            <span className="font-bebas text-[11px] tracking-widest text-gold bg-gold/10 px-1.5 py-0.5">{item.course}</span>
                            {item.dietary && <span className="font-dm text-xs text-blue-700 bg-blue-50 px-1.5 py-0.5">{item.dietary}</span>}
                          </div>
                          <div className="flex items-center gap-3 mt-0.5 text-xs font-dm text-ink/80">
                            {item.qty > 1 && <span>Qty: {item.qty}</span>}
                            {item.serviceTime && <span>⏰ {item.serviceTime}</span>}
                            {item.description && <span className="truncate">{item.description}</span>}
                            {item.prepNotes && <span className="italic">{item.prepNotes}</span>}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={() => { setFnbParsedItems([]); }}
                    className="font-bebas tracking-widest text-[11px] text-ink/75 hover:text-ink flex items-center gap-1"
                  >
                    ← PASTE DIFFERENT TEXT
                  </button>
                </div>
              )}
            </div>
            {/* Footer */}
            <div className="flex items-center justify-between px-6 py-4 border-t border-gold/50 bg-linen">
              <button
                onClick={() => setShowFnbPaste(false)}
                className="font-bebas tracking-widest text-sm text-ink/80 hover:text-ink transition-colors"
              >
                CANCEL
              </button>
              {fnbParsedItems.length === 0 ? (
                <Button
                  onClick={runFnbParse}
                  disabled={fnbParsedLoading || !fnbPasteText.trim()}
                  className="bg-forest hover:bg-forest/90 disabled:opacity-40 text-white font-bebas tracking-widest text-sm rounded-sm px-6 py-2 flex items-center gap-2"
                >
                  <Sparkles className="w-4 h-4" />
                  {fnbParsedLoading ? 'PARSING...' : 'PARSE WITH AI'}
                </Button>
              ) : (
                <Button
                  onClick={applyFnbParsed}
                  disabled={fnbParsedItems.filter((it: any) => it._selected).length === 0}
                  className="bg-gold hover:bg-gold/90 disabled:opacity-40 text-ink font-bebas tracking-widest text-sm rounded-sm px-6 py-2 flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" /> ADD {fnbParsedItems.filter((it: any) => it._selected).length} ITEMS TO F&B SHEET
                </Button>
              )}
            </div>
        </RsDialog>
      )}
      {showChecklistPaste && (
        <RsDialog onClose={() => setShowChecklistPaste(false)} closeOnOutsideClick
          overlayClassName="fixed inset-0 z-50 bg-ink/50 backdrop-blur-sm flex items-center justify-center p-4 no-print" className="bg-linen w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between flex-wrap gap-y-2 px-5 py-3 border-b border-gold/20">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-gold" />
                <RsDialogTitle asChild><h3 className="font-bebas tracking-widest text-sm">AI SMART PASTE — EVENT CHECKLIST</h3></RsDialogTitle>
              </div>
              <button aria-label="Close" onClick={() => setShowChecklistPaste(false)} className="text-ink/75 hover:text-ink"><X className="w-4 h-4" /></button>
            </div>
            {!checklistParsed ? (
              <>
                <div className="p-5 flex-1 overflow-auto">
                  <p className="font-dm text-sm text-ink/75 mb-3">Paste any to-do list, brief, or notes. AI will turn each task into a checklist item.</p>
                  <Textarea
                    value={checklistPasteText}
                    onChange={e => setChecklistPasteText(e.target.value)}
                    aria-label="Text to turn into checklist items"
                    placeholder={"e.g.\n- Confirm final headcount with client\n- Brief floor staff at 4pm\n- Set up bar with house pours\n- Polish glassware"}
                    className="min-h-[260px] font-dm text-sm rounded-sm border border-gold/50 focus-visible:ring-0 focus-visible:border-forest"
                  />
                </div>
                <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-gold/20">
                  <Button variant="outline" onClick={() => setShowChecklistPaste(false)} className="font-bebas tracking-widest text-xs rounded-sm">CANCEL</Button>
                  <Button
                    disabled={!checklistPasteText.trim() || parseChecklistTextMut.isPending}
                    onClick={() => parseChecklistTextMut.mutate({ text: checklistPasteText })}
                    className="bg-forest hover:bg-forest/90 text-white font-bebas tracking-widest text-xs rounded-sm flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> {parseChecklistTextMut.isPending ? 'PARSING…' : 'PARSE WITH AI'}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="p-5 flex-1 overflow-auto space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-dm text-xs text-ink/75">{checklistParsed.items.filter(i => i._selected).length} of {checklistParsed.items.length} selected</span>
                    <div className="flex gap-2">
                      <button onClick={() => setChecklistParsed(p => p && ({ ...p, items: p.items.map(i => ({ ...i, _selected: true })) }))} className="font-bebas tracking-widest text-[11px] text-ink/75 hover:text-forest">ALL</button>
                      <button onClick={() => setChecklistParsed(p => p && ({ ...p, items: p.items.map(i => ({ ...i, _selected: false })) }))} className="font-bebas tracking-widest text-[11px] text-ink/75 hover:text-forest">NONE</button>
                    </div>
                  </div>
                  <div className="divide-y divide-gold/20 border border-gold/20">
                    {checklistParsed.items.map((it, i) => (
                      <div key={i} className="flex items-center gap-2 px-3 py-2">
                        <input type="checkbox" aria-label={`Add “${it.text || `item ${i + 1}`}”`} checked={it._selected} onChange={e => setChecklistParsed(p => p && ({ ...p, items: p.items.map((x, j) => j === i ? { ...x, _selected: e.target.checked } : x) }))} />
                        <Input aria-label={`Checklist item ${i + 1}`} value={it.text} onChange={e => setChecklistParsed(p => p && ({ ...p, items: p.items.map((x, j) => j === i ? { ...x, text: e.target.value } : x) }))} className="flex-1 h-8 text-sm rounded-sm border-gold/20" />
                        <select aria-label={`Category for checklist item ${i + 1}`} value={it.category} onChange={e => setChecklistParsed(p => p && ({ ...p, items: p.items.map((x, j) => j === i ? { ...x, category: e.target.value } : x) }))} className="font-bebas text-[11px] tracking-widest border border-gold/20 px-1 py-1 bg-white">
                          {['admin','staff','setup','bar','kitchen','guest','other'].map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                        <button aria-label="Remove item" onClick={() => setChecklistParsed(p => p && ({ ...p, items: p.items.filter((_, j) => j !== i) }))} className="text-ink/75 hover:text-red-500"><Trash2 className="w-3.5 h-3.5" /></button>
                      </div>
                    ))}
                  </div>
                </div>
                {checklistPasteError && (
                  <p role="alert" className="mx-5 mb-3 font-dm text-sm text-red-800 bg-red-50 border border-red-200 px-3 py-2">{checklistPasteError}</p>
                )}
                <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-gold/20">
                  <Button variant="outline" onClick={() => { setChecklistParsed(null); setChecklistPasteError(null); }} className="font-bebas tracking-widest text-xs rounded-sm">BACK</Button>
                  <Button onClick={applyChecklistParsed} aria-disabled={addPastedChecklistItemsMut.isPending || undefined} className="bg-forest hover:bg-forest/90 text-white font-bebas tracking-widest text-xs rounded-sm aria-disabled:opacity-60">
                    {addPastedChecklistItemsMut.isPending ? 'ADDING…' : 'ADD TO CHECKLIST'}
                  </Button>
                </div>
              </>
            )}
        </RsDialog>
      )}
      {/* ── Staff email briefing modal ─────────────────────────────────── */}
      {emailingLink && (() => {
        const saved = staffEmailsQuery.data ?? [];
        const url = `${window.location.origin}/staff/${emailingLink.token}`;
        // Build the final recipient list from ticked saved emails + the
        // ad-hoc comma/semicolon/newline-separated extras field.
        const adHoc = extraEmails.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
        const picked = saved.filter(s => selectedStaffIds.has(s.id)).map(s => s.email);
        const allRecipients = Array.from(new Set([...picked, ...adHoc.map(e => e.toLowerCase())]));
        const invalidAdHoc = adHoc.filter(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
        const canSend = allRecipients.length > 0 && invalidAdHoc.length === 0 && !sendingStaffEmail;

        const sendBriefing = async () => {
          if (!canSend) return;
          setSendingStaffEmail(true);
          const tId = toast.loading(`Preparing staff briefing for ${allRecipients.length} recipient${allRecipients.length !== 1 ? 's' : ''}...`);
          try {
            // The BEO is the one canonical staff-facing document. The old
            // standalone staff-sheet PDF has been removed entirely (route
            // and file). Everything that used to point at it now points
            // here — do not reintroduce a second staff PDF.
            if (!effectiveBookingId) throw new Error('Save the runsheet against a booking first so we can generate the BEO');
            // The BEO is rendered from what's saved. Save anything still
            // waiting for autosave first, or an edit made seconds ago would
            // be missing from the copy staff receive.
            if (sheetId && (isDirty || coreSavingRef.current)) {
              toast.loading('Saving your latest changes first…', { id: tId });
              await handleSave();
            }
            const safeTitle = (title || 'Event').replace(/[^a-z0-9_\- ]/gi, '').trim() || 'Event';
            const filename = `${safeTitle} — BEO.pdf`;
            // Pull the operator's saved template (Venue Setup → Staff
            // Briefing Email). Falls back to the built-in defaults so
            // nothing breaks for venues that never customised it.
            const eventTitleStr = title || 'the event';
            const eventDateStr = formatEventDate(eventDate, { weekday: 'long', day: 'numeric', month: 'long' });
            const venueNameStr = (venueSettings as any)?.name || '';
            const fill = (s: string) => s
              .replace(/\{eventTitle\}/g, eventTitleStr)
              .replace(/\{eventDate\}/g, eventDateStr)
              .replace(/\{runsheetUrl\}/g, url)
              .replace(/\{venueName\}/g, venueNameStr);
            const defaultSubject = `Staff Briefing — ${eventTitleStr}`;
            const defaultBody = [
              `Hi team,`,
              ``,
              `Here's the briefing for ${eventTitleStr}${eventDateStr ? ` on ${eventDateStr}` : ''}.`,
              ``,
              `Live runsheet (updates as we edit): ${url}`,
              ``,
              `Full BEO is attached for printing or offline reference.`,
              ``,
              `Thanks!`,
            ].join('\n');
            const subjectTpl = ((venueSettings as any)?.staffBriefingSubject || '').trim();
            const bodyTpl = ((venueSettings as any)?.staffBriefingBody || '').trim();
            const subject = subjectTpl ? fill(subjectTpl) : defaultSubject;
            const body = bodyTpl ? fill(bodyTpl) : defaultBody;
            // The BEO is rendered and attached server-side (see email.send),
            // so the briefing can never go out with the function sheet silently
            // missing. beoHide mirrors the operator's Print-layout toggles.
            await emailSendMutation.mutateAsync({
              to: allRecipients,
              subject,
              body,
              bookingId: effectiveBookingId,
              beoAttach: [{ bookingId: effectiveBookingId, filename }],
              signatureId: staffSigId || undefined,
            });
            toast.success(`Staff briefing sent to ${allRecipients.length} recipient${allRecipients.length !== 1 ? 's' : ''}`, { id: tId });
            setEmailingLink(null);
          } catch (err: any) {
            toast.error(err?.message || 'Could not email staff', { id: tId });
          } finally {
            setSendingStaffEmail(false);
          }
        };

        return (
          <RsDialog onClose={() => { if (!sendingStaffEmail) setEmailingLink(null); }} closeOnOutsideClick={!sendingStaffEmail} closeOnEscape={!sendingStaffEmail} described
            overlayClassName="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4 no-print" className="bg-white max-w-lg w-full max-h-[90vh] overflow-y-auto rounded-sm shadow-xl">
              <div className="px-5 py-4 border-b border-gold/20 flex items-center justify-between flex-wrap gap-y-2">
                <div>
                  <RsDialogTitle asChild><h2 className="font-bebas tracking-widest text-base text-forest">EMAIL STAFF BRIEFING</h2></RsDialogTitle>
                  <RsDialogDescription asChild><p className="font-dm text-xs text-ink/80 mt-0.5">Sends the live runsheet link + BEO PDF.</p></RsDialogDescription>
                </div>
                <button onClick={() => setEmailingLink(null)} disabled={sendingStaffEmail} className="text-ink/75 hover:text-ink p-1 disabled:opacity-30" title="Close" aria-label="Close">
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Saved staff list */}
              <div className="px-5 py-4 border-b border-gold/20">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-bebas tracking-widest text-[11px] text-ink/80">SAVED STAFF ({saved.length})</span>
                  {saved.length > 0 && (
                    <div className="flex items-center gap-2 text-xs font-dm">
                      <button
                        onClick={() => setSelectedStaffIds(new Set(saved.map(s => s.id)))}
                        className="text-forest hover:underline"
                      >Select all</button>
                      <span className="text-ink/45">|</span>
                      <button
                        onClick={() => setSelectedStaffIds(new Set())}
                        className="text-ink/80 hover:underline"
                      >None</button>
                    </div>
                  )}
                </div>
                {saved.length === 0 ? (
                  <p className="font-dm text-xs text-ink/75 italic">No saved staff yet — add some below or type ad-hoc emails.</p>
                ) : (
                  <div className="space-y-1 max-h-44 overflow-y-auto">
                    {saved.map(s => {
                      const isOn = selectedStaffIds.has(s.id);
                      return (
                        <div key={s.id} className="flex items-center gap-2 group">
                          <label className="flex-1 flex items-center gap-2 cursor-pointer px-2 py-1.5 hover:bg-linen/60 rounded-sm">
                            <input
                              type="checkbox"
                              checked={isOn}
                              onChange={() => {
                                const next = new Set(selectedStaffIds);
                                if (isOn) next.delete(s.id); else next.add(s.id);
                                setSelectedStaffIds(next);
                              }}
                              className="accent-forest"
                            />
                            <span className="font-dm text-sm text-ink truncate">{s.name}</span>
                            <span className="font-dm text-xs text-ink/75 truncate">{s.email}</span>
                          </label>
                          <button
                            onClick={() => { if (confirm(`Remove ${s.email} from the staff list?`)) removeStaffEmailMutation.mutate({ id: s.id }); }}
                            className="opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity p-1 text-ink/75 hover:text-red-500"
                            title="Remove from list"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Add to saved list */}
                <div className="mt-3 pt-3 border-t border-gold/10">
                  <div className="font-bebas tracking-widest text-[11px] text-ink/75 mb-1.5">ADD TO LIST</div>
                  <div className="flex gap-2">
                    <input
                      value={newStaffName}
                      onChange={e => setNewStaffName(e.target.value)}
                      placeholder="Name"
                      aria-label="Staff member's name"
                      className="flex-1 border border-gold/50 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest"
                    />
                    <input
                      value={newStaffEmail}
                      onChange={e => setNewStaffEmail(e.target.value)}
                      placeholder="email@venue.co.nz"
                      aria-label="Staff member's email"
                      type="email"
                      className="flex-1 border border-gold/50 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest"
                    />
                    <button
                      onClick={() => addStaffEmailMutation.mutate({ name: newStaffName.trim(), email: newStaffEmail.trim() })}
                      disabled={!newStaffName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newStaffEmail.trim()) || addStaffEmailMutation.isPending}
                      className="bg-forest text-white font-bebas tracking-widest text-[11px] px-3 disabled:opacity-40"
                    >
                      {addStaffEmailMutation.isPending ? '...' : 'ADD'}
                    </button>
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <button
                      onClick={() => setShowBulkStaffPaste(v => !v)}
                      className="font-bebas tracking-widest text-[11px] text-forest hover:underline"
                    >
                      {showBulkStaffPaste ? '— HIDE BULK PASTE' : '+ PASTE A WHOLE LIST'}
                    </button>
                    {showBulkStaffPaste && (
                      <span className="font-dm text-xs text-ink/75">Paste comma/line-separated emails or "Name &lt;email&gt;" pairs.</span>
                    )}
                  </div>
                  {showBulkStaffPaste && (
                    <div className="mt-2 space-y-2">
                      <textarea
                        value={bulkStaffPaste}
                        onChange={e => setBulkStaffPaste(e.target.value)}
                        aria-label="Staff emails to add, comma or line separated"
                        placeholder={"Joe Bloggs <joe@venue.co.nz>, Sam Smith sam@venue.co.nz\nor just\njoe@venue.co.nz; sam@venue.co.nz; alex@venue.co.nz"}
                        rows={4}
                        className="w-full border border-gold/50 px-2 py-1.5 text-xs font-dm focus:outline-none focus:border-forest"
                      />
                      <div className="flex justify-end">
                        <button
                          onClick={() => addBulkStaffMutation.mutate({ text: bulkStaffPaste })}
                          disabled={!bulkStaffPaste.trim() || addBulkStaffMutation.isPending}
                          className="bg-forest text-white font-bebas tracking-widest text-[11px] px-4 py-1.5 disabled:opacity-40"
                        >
                          {addBulkStaffMutation.isPending ? 'ADDING…' : 'ADD ALL'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Ad-hoc one-off addresses */}
              <div className="px-5 py-4 border-b border-gold/20">
                <label htmlFor="rb-staff-extra-emails" className="font-bebas tracking-widest text-[11px] text-ink/80 block mb-1.5">EXTRA EMAILS (THIS SEND ONLY)</label>
                <textarea id="rb-staff-extra-emails"
                  value={extraEmails}
                  onChange={e => setExtraEmails(e.target.value)}
                  placeholder="extra1@example.com, extra2@example.com"
                  rows={2}
                  className="w-full border border-gold/50 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest"
                />
                {invalidAdHoc.length > 0 && (
                  <p className="font-dm text-xs text-red-600 mt-1">Invalid: {invalidAdHoc.join(', ')}</p>
                )}
              </div>

              {/* Signature */}
              {(() => {
                const sigs: any[] = Array.isArray((venueSettings as any)?.emailSignatures) ? (venueSettings as any).emailSignatures : [];
                if (sigs.length === 0) return null;
                return (
                  <div className="px-5 py-4 border-b border-gold/20">
                    <label htmlFor="rb-staff-signature" className="font-bebas tracking-widest text-[11px] text-ink/80 block mb-1.5">SIGNATURE (SENDER &amp; SIGN-OFF)</label>
                    <select id="rb-staff-signature"
                      value={staffSigId}
                      onChange={e => setStaffSigId(e.target.value)}
                      className="w-full border border-gold/50 px-2 py-1.5 text-sm font-dm focus:outline-none focus:border-forest bg-white"
                    >
                      <option value="">No signature</option>
                      {sigs.map((s: any) => (
                        <option key={s.id} value={s.id}>{s.label || s.fromName || 'Untitled signature'}</option>
                      ))}
                    </select>
                  </div>
                );
              })()}

              {/* Footer / send */}
              <div className="px-5 py-3 flex items-center justify-between gap-3">
                <div className="font-dm text-xs text-ink/75">
                  {allRecipients.length === 0
                    ? <span className="text-ink/75">Pick at least one recipient</span>
                    : <span><b>{allRecipients.length}</b> recipient{allRecipients.length !== 1 ? 's' : ''}</span>}
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => setEmailingLink(null)}
                    disabled={sendingStaffEmail}
                    className="font-bebas tracking-widest text-xs px-4 py-2 border border-gold/50 text-ink/75 hover:bg-linen disabled:opacity-40"
                  >CANCEL</button>
                  <button
                    onClick={sendBriefing}
                    disabled={!canSend}
                    className="bg-forest text-white font-bebas tracking-widest text-xs px-5 py-2 disabled:opacity-40"
                  >{sendingStaffEmail ? 'SENDING…' : 'SEND BRIEFING'}</button>
                </div>
              </div>
          </RsDialog>
        );
      })()}
      <style>{`
        .print-cols-2 { columns: 2; column-gap: 1.5rem; column-fill: auto; }
        .print-cols-2 .group\/sortable { break-inside: avoid; }
        @media print {
          .no-print { display: none !important; }
          body { background: white; }
          @page { margin: 1cm 1.5cm; size: A4; }
          .vf-rich-content b, .vf-rich-content strong { font-weight: bold; }
          .vf-rich-content i, .vf-rich-content em { font-style: italic; }
          .vf-rich-content u { text-decoration: underline; }
        }
      `}</style>
    </div>
  );
}
