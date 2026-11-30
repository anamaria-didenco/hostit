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

const HOW = [
  { key: "phone", label: "Phone" },
  { key: "email", label: "Email from my own inbox" },
  { key: "message", label: "Text / WhatsApp / Instagram" },
  { key: "in_person", label: "In person" },
] as const;
type How = (typeof HOW)[number]["key"];

export default function MarkReplied({
  leadId, firstName, showFollowUp, onDone, variant = "button", autoOpen, onAutoOpened, className = "",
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
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [how, setHow] = useState<How | null>(null);
  const [note, setNote] = useState("");
  const [followUp, setFollowUp] = useState(true);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const ids = useId();
  const name = (firstName ?? "").trim();

  // Opened for you (from a toast's button, maybe as the drawer opens): wait
  // for that click's focus moves to settle, and don't let them close it.
  const autoOpenedAt = useRef(0);
  useEffect(() => {
    if (!autoOpen) return;
    const t = window.setTimeout(() => {
      triggerRef.current?.scrollIntoView({ block: "nearest" });
      autoOpenedAt.current = Date.now();
      setOpen(true);
      onAutoOpened?.();
    }, 250);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpen]);

  const save = trpc.leads.markReplied.useMutation({
    onSuccess: (res) => {
      setOpen(false);
      setHow(null);
      setNote("");
      setFollowUp(true);
      onDone(res as MarkRepliedResult);
    },
    onError: (err) => toast.error(err.message || "Couldn't mark it as replied. Please try again."),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!how || save.isPending) return;
    save.mutate({ id: leadId, via: how, note: note.trim() || undefined, followUp: showFollowUp ? followUp : true });
  };

  const trigger = variant === "quiet"
    ? "h-[30px] pointer-coarse:min-h-[44px] px-2 rounded-[4px] font-sans text-[12px] font-semibold text-primary underline underline-offset-[3px] hover:text-foreground"
    : "inline-flex items-center gap-1.5 min-h-[32px] pointer-coarse:min-h-[44px] px-2.5 rounded-sm border border-forest/40 bg-white font-bebas tracking-widest text-[11px] text-forest hover:bg-sage-tint disabled:opacity-60";

  return (
    <Popover open={open} onOpenChange={(v) => { if (!save.isPending) setOpen(v); }}>
      <PopoverTrigger asChild>
        <button ref={triggerRef} type="button" className={`${trigger} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest ${className}`}
          aria-label={name ? `Mark ${name}'s enquiry as replied` : "Mark as replied"}>
          {variant === "quiet" ? "Replied another way?" : <><CheckCheck className="w-3.5 h-3.5" aria-hidden="true" /> MARK AS REPLIED</>}
        </button>
      </PopoverTrigger>
      {/* On a phone the button can sit mid-screen with room for neither the
          whole form above nor below it: cap it to the room there is and let
          it scroll, so How did you reply? is never off-screen. */}
      <PopoverContent align="start" sideOffset={4} collisionPadding={8} aria-labelledby={`${ids}-h`}
        className="z-[10001] w-[min(20rem,calc(100vw-2rem))] max-h-[var(--radix-popover-content-available-height,70vh)] overflow-y-auto overscroll-contain bg-white border border-stone-200 shadow-lg p-3"
        onClick={(e) => e.stopPropagation()}
        onFocusOutside={(e) => { if (Date.now() - autoOpenedAt.current < 800) e.preventDefault(); }}>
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
          <label htmlFor={`${ids}-note`} className="block font-dm text-xs text-stone-600 mt-3 mb-1">Note (optional)</label>
          <textarea id={`${ids}-note`} value={note} onChange={e => setNote(e.target.value.slice(0, 500))} rows={2} maxLength={500}
            placeholder="e.g. Wants a quote by Friday"
            className="w-full resize-y border border-stone-300 rounded-sm px-2 py-1.5 font-dm text-sm text-ink bg-white focus:outline-none focus:border-forest" />
          {showFollowUp && (
            <label className="flex items-start gap-2 mt-2 min-h-[32px] pointer-coarse:min-h-[44px] font-dm text-sm text-ink cursor-pointer">
              <input type="checkbox" checked={followUp} onChange={e => setFollowUp(e.target.checked)} className="accent-forest w-4 h-4 mt-0.5 flex-shrink-0" />
              Follow up in 3 days if I don't hear back
            </label>
          )}
          {!how && <p id={`${ids}-hint`} className="font-dm text-xs text-stone-600 mt-2">Choose how you replied.</p>}
          <div className="flex justify-end gap-2 mt-3">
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
