import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { CheckCheck } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/**
 * "Mark as replied": the owner answered an enquiry outside VenueFlow — rang
 * them, emailed from their own inbox, texted, or spoke in person — and says
 * so here, so the enquiry stops saying it's waiting for a reply. The server
 * (leads.markReplied) records it the same way as an email sent from
 * VenueFlow: New moves to Contacted, the "Reply to enquiry" task ticks off,
 * the bell's "waiting for a reply" alert goes.
 *
 * The parent shows what changed (onDone gets the server's answer) and
 * refreshes what it shows.
 */

export type MarkRepliedResult = {
  lead: { id: number; status: string | null; followUpDate: Date | string | null; firstResponseAt: Date | string | null; respondedAt: Date | string | null; lastReplyAt: Date | string | null } | null;
  ticked: string[];
  followUpDate: Date | string | null;
  followUp: "set" | "cleared" | "unchanged";
  movedToContacted: boolean;
};

/**
 * What to say when saving failed. The server's own words where they were
 * written for people (not this venue's enquiry, a staff login); otherwise
 * ("Failed to fetch", "Internal server error") a sentence the owner can act on.
 */
export function markRepliedErrorText(err: { message?: string; data?: { code?: string } | null } | null | undefined): string {
  const code = err?.data?.code;
  if (err?.message && (code === "NOT_FOUND" || code === "FORBIDDEN" || code === "UNAUTHORIZED")) return err.message;
  return "Couldn't mark it as replied. Check your connection and try again.";
}

// Where the form needs room below its button (its height on a phone, plus
// the gap): there the button is scrolled up first, so the form opens below it
// with everything, Save included, on screen.
const FORM_ROOM_PX = 470;
const narrowOrTouch = () =>
  typeof window !== "undefined" && window.matchMedia?.("(max-width: 640px), (pointer: coarse)").matches;
// The nearest box that scrolls the button (the drawer, the list), else the page.
function scrollBox(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return document.body;
}

const HOW = [
  { key: "phone", label: "Phone" },
  { key: "email", label: "Email from my own inbox" },
  { key: "message", label: "Text / WhatsApp / Instagram" },
  { key: "in_person", label: "In person" },
] as const;
type How = (typeof HOW)[number]["key"];

export default function MarkReplied({
  leadId, firstName, showFollowUp, onDone, variant = "button", autoOpen, onAutoOpened, returnFocus, className = "",
}: {
  leadId: number;
  firstName?: string | null;
  /** Offer "Follow up in 3 days": the enquiry is New, or its follow-up date has arrived. */
  showFollowUp: boolean;
  onDone: (result: MarkRepliedResult) => void;
  /** "button": a bordered button (drawer, conversation). "quiet": a text link (quick reply). */
  variant?: "button" | "quiet";
  /** Open the form now (e.g. from "Did you reply to Tama?" after a status change). */
  autoOpen?: boolean;
  onAutoOpened?: () => void;
  /**
   * Where keyboard focus goes after a save. The button usually goes with it
   * (nothing is waiting any more), which would leave focus on the page itself.
   * Defaults to the button, if it is still there.
   */
  returnFocus?: () => HTMLElement | null | undefined;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [how, setHow] = useState<How | null>(null);
  const [note, setNote] = useState("");
  const [followUp, setFollowUp] = useState(true);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const ids = useId();
  const name = (firstName ?? "").trim();

  // On a phone, a button low on the screen would open the form above it, cut
  // off with Save out of sight: scroll the button up first, then open below
  // it. Near the end of a short drawer there's nothing left to scroll, so room
  // is added below the content while the form is open (undoPad puts it back).
  const undoPad = useRef<(() => void) | null>(null);
  const roomBelow = (el: HTMLElement) => window.innerHeight - el.getBoundingClientRect().bottom;
  const openWithRoom = (then?: () => void) => {
    const el = triggerRef.current;
    const show = () => { setOpen(true); then?.(); };
    if (!el || !narrowOrTouch() || roomBelow(el) >= FORM_ROOM_PX) {
      el?.scrollIntoView({ block: "nearest" });
      show();
      return;
    }
    el.scrollIntoView({ block: "start", behavior: "instant" as ScrollBehavior });
    const short = FORM_ROOM_PX - roomBelow(el);
    if (short > 0 && !undoPad.current) {
      const box = scrollBox(el);
      const before = box.style.paddingBottom;
      box.style.paddingBottom = `${(parseFloat(getComputedStyle(box).paddingBottom) || 0) + short}px`;
      undoPad.current = () => { box.style.paddingBottom = before; };
      el.scrollIntoView({ block: "start", behavior: "instant" as ScrollBehavior });
    }
    // Open once the scroll has landed, so the form is placed where the button now is.
    window.requestAnimationFrame(() => window.requestAnimationFrame(show));
  };
  useEffect(() => {
    if (open) return;
    undoPad.current?.();
    undoPad.current = null;
  }, [open]);
  useEffect(() => () => { undoPad.current?.(); }, []);

  // Opened for you (from a toast's button, maybe as the drawer opens): wait
  // for that click's focus moves to settle, and don't let them close it.
  const autoOpenedAt = useRef(0);
  useEffect(() => {
    if (!autoOpen) return;
    const t = window.setTimeout(() => {
      autoOpenedAt.current = Date.now();
      openWithRoom(() => { autoOpenedAt.current = Date.now(); onAutoOpened?.(); });
    }, 250);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpen]);

  // Set at once on submit: save.isPending only changes on the next render,
  // so two clicks within one frame would both get through.
  const submitting = useRef(false);
  const saved = useRef(false);
  const placeFocus = () => {
    const el = returnFocus?.() ?? (triggerRef.current?.isConnected ? triggerRef.current : null);
    el?.focus();
  };
  const save = trpc.leads.markReplied.useMutation({
    onSuccess: (res) => {
      saved.current = true;
      setOpen(false);
      setHow(null);
      setNote("");
      setFollowUp(true);
      onDone(res as MarkRepliedResult);
      // The popover hands focus on as it closes (onCloseAutoFocus); this
      // catches a close that didn't, before the next Tab starts at the top.
      window.setTimeout(() => {
        const a = document.activeElement;
        if (!a || a === document.body) placeFocus();
      }, 150);
    },
    onError: (err) => toast.error(markRepliedErrorText(err)),
    onSettled: () => { submitting.current = false; },
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!how || submitting.current) return;
    submitting.current = true;
    save.mutate({ id: leadId, via: how, note: note.trim() || undefined, followUp: showFollowUp ? followUp : true });
  };

  const trigger = variant === "quiet"
    ? "h-[30px] pointer-coarse:min-h-[44px] px-2 rounded-[4px] font-sans text-[12px] font-semibold text-primary underline underline-offset-[3px] hover:text-foreground"
    : "inline-flex items-center gap-1.5 min-h-[32px] pointer-coarse:min-h-[44px] px-2.5 rounded-sm border border-forest/40 bg-white font-bebas tracking-widest text-[11px] text-forest hover:bg-sage-tint disabled:opacity-60";

  return (
    <Popover open={open} onOpenChange={(v) => {
      if (save.isPending) return;
      if (v) openWithRoom(); else setOpen(false);
    }}>
      <PopoverTrigger asChild>
        {/* The name starts with the words on the button, so "click Mark as
            replied" works for someone using voice control (WCAG 2.5.3). */}
        <button ref={triggerRef} type="button" className={`${trigger} scroll-mt-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest ${className}`}
          aria-label={!name ? undefined : variant === "quiet" ? `Replied another way? Mark ${name} as replied` : `Mark as replied: ${name}`}>
          {variant === "quiet" ? "Replied another way?" : <><CheckCheck className="w-3.5 h-3.5" aria-hidden="true" /> MARK AS REPLIED</>}
        </button>
      </PopoverTrigger>
      {/* Below the button where there's room (openWithRoom makes room on a
          phone). Where there still isn't, it is capped to the room there is
          and scrolls, with Cancel and Save kept in view at the bottom. */}
      <PopoverContent side="bottom" align="start" sideOffset={4} collisionPadding={8} aria-labelledby={`${ids}-h`}
        className="z-[10001] w-[min(20rem,calc(100vw-2rem))] max-h-[var(--radix-popover-content-available-height,70vh)] overflow-y-auto overscroll-contain bg-white border border-stone-200 shadow-lg p-3"
        onClick={(e) => e.stopPropagation()}
        onFocusOutside={(e) => { if (Date.now() - autoOpenedAt.current < 800) e.preventDefault(); }}
        onCloseAutoFocus={(e) => {
          if (!saved.current) return;
          // Saved: the button is usually gone, so focus goes where the parent says.
          saved.current = false;
          e.preventDefault();
          window.requestAnimationFrame(placeFocus);
        }}>
        <form onSubmit={submit}>
          <p id={`${ids}-h`} className="font-bebas tracking-widest text-[11px] text-sage mb-1">MARK AS REPLIED</p>
          <fieldset>
            <legend className="font-dm text-sm text-ink mb-2">How did you reply{name ? ` to ${name}` : ""}?</legend>
            <div className="grid gap-1.5">
              {HOW.map(h => (
                <label key={h.key}
                  className={`flex items-center gap-2 min-h-[36px] pointer-coarse:min-h-[44px] px-2.5 rounded-sm border cursor-pointer font-dm text-sm transition-colors ${
                    how === h.key ? "border-forest bg-sage-tint text-ink" : "border-stone-300 text-ink hover:bg-linen"}`}>
                  <input type="radio" name={`${ids}-how`} value={h.key} checked={how === h.key}
                    onChange={() => setHow(h.key)} className="accent-forest w-4 h-4 flex-shrink-0" />
                  {h.label}
                </label>
              ))}
            </div>
          </fieldset>
          <label htmlFor={`${ids}-note`} className="block font-dm text-xs text-stone-600 mt-2 mb-1">Note (optional)</label>
          {/* One line on a phone (it scrolls, and can be pulled taller), so the whole form fits on screen. */}
          <textarea id={`${ids}-note`} value={note} onChange={e => setNote(e.target.value.slice(0, 500))} rows={2} maxLength={500}
            placeholder="e.g. Wants a quote by Friday"
            className="w-full resize-y border border-stone-300 rounded-sm px-2 py-1.5 font-dm text-sm text-ink bg-white focus:outline-none focus:border-forest max-sm:h-[44px]" />
          {showFollowUp && (
            <label className="flex items-start gap-2 mt-2 min-h-[32px] pointer-coarse:min-h-[44px] font-dm text-sm text-ink cursor-pointer">
              <input type="checkbox" checked={followUp} onChange={e => setFollowUp(e.target.checked)} className="accent-forest w-4 h-4 mt-0.5 flex-shrink-0" />
              Follow up in 3 days if I don't hear back
            </label>
          )}
          <div className="sticky bottom-0 flex items-center justify-end gap-2 mt-3 pt-2 bg-white border-t border-stone-100">
            {!how && <p id={`${ids}-hint`} className="mr-auto font-dm text-xs text-stone-600">Choose how you replied.</p>}
            <button type="button" onClick={() => setOpen(false)} disabled={save.isPending}
              className="min-h-[32px] pointer-coarse:min-h-[44px] px-3 border border-border font-bebas tracking-widest text-xs text-ink/70 hover:text-ink">
              CANCEL
            </button>
            <button type="submit" disabled={!how || save.isPending} aria-describedby={!how ? `${ids}-hint` : undefined}
              className="btn-forest min-h-[32px] pointer-coarse:min-h-[44px] px-4 font-bebas tracking-widest text-xs text-cream disabled:opacity-50">
              {save.isPending ? "SAVING…" : "SAVE"}
            </button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
