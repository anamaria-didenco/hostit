import React from "react";
import { DollarSign } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { invalidateMoney } from "@/lib/invalidateMoney";
import { ymdInTz } from "@shared/automatedTasks";
import {
  PAYMENT_METHODS, PAYMENT_TYPES, parsePaymentAmount, paymentFormErrors, paymentPaidAtIso,
  type PaymentMethod, type PaymentType,
} from "@shared/paymentForm";

/**
 * The one "record a payment" form. The Record payment dialog (event page and
 * event drawer), the drawer's Payments panel and the Payments page all use
 * it, so the fields, the checks and the wording are the same everywhere.
 * It saves through payments.add, which checks the same rules again.
 */

export type PaymentPrefill = { type?: PaymentType; amount?: string; notes?: string };
export type RecordedPayment = { fullyPaid: boolean; amount: number; type: PaymentType; notes?: string };

const FIELD = "w-full border border-stone-300 bg-white px-3 min-h-[44px] rounded-none font-dm text-sm text-ink focus:outline-none focus:border-forest";
const LABEL = "font-bebas text-xs tracking-widest text-stone-600 block mb-1";

export default function RecordPaymentForm({
  bookingId, prefill, onRecorded, onCancel, idPrefix = "rp", amountRef: outerAmountRef, className = "space-y-3",
}: {
  bookingId: number;
  /** The payment to suggest. Applied when it changes, unless someone has
   *  already started typing. */
  prefill?: PaymentPrefill | null;
  onRecorded?: (p: RecordedPayment) => void | Promise<void>;
  onCancel?: () => void;
  /** Keeps field ids unique when two forms could be on one page. */
  idPrefix?: string;
  amountRef?: React.RefObject<HTMLInputElement | null>;
  className?: string;
}) {
  const utils = trpc.useUtils();
  const [amount, setAmount] = React.useState("");
  const [type, setType] = React.useState<PaymentType>("deposit");
  const [method, setMethod] = React.useState<PaymentMethod>("bank_transfer");
  // Today in the venue's (NZ) time, not the browser's or the server's.
  const [paidOn, setPaidOn] = React.useState(() => ymdInTz(Date.now()));
  const [notes, setNotes] = React.useState("");
  const [errors, setErrors] = React.useState<{ amount?: string; paidOn?: string }>({});
  const touched = React.useRef(false);
  const ownAmountRef = React.useRef<HTMLInputElement>(null);
  const amountRef = outerAmountRef ?? ownAmountRef;
  const dateRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!prefill || touched.current) return;
    if (prefill.type) setType(prefill.type);
    setAmount(prefill.amount ?? "");
    setNotes(prefill.notes ?? "");
  }, [prefill]);

  const add = trpc.payments.add.useMutation({
    onSuccess: async (r: any, vars) => {
      invalidateMoney(utils);
      toast.success(r?.fullyPaid ? "Payment recorded. This event is now paid in full." : "Payment recorded");
      touched.current = false;
      setAmount("");
      setNotes("");
      setErrors({});
      setPaidOn(ymdInTz(Date.now()));
      await onRecorded?.({ fullyPaid: !!r?.fullyPaid, amount: vars.amount, type: vars.type as PaymentType, notes: vars.notes });
    },
    // An input check the server failed comes back as raw JSON; say it plainly.
    onError: (e) => toast.error(String(e.message ?? "").trim().startsWith("[") ? "Check the amount and the date, then try again." : e.message || "Couldn't record the payment. Try again."),
  });

  const edit = <T,>(set: (v: T) => void) => (v: T) => { touched.current = true; set(v); };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const found = paymentFormErrors({ amount, paidOn });
    setErrors(found);
    if (found.amount) { amountRef.current?.focus(); return; }
    if (found.paidOn) { dateRef.current?.focus(); return; }
    const amt = parsePaymentAmount(amount);
    if (amt === null) { setErrors({ amount: "Enter the amount received, e.g. 575" }); amountRef.current?.focus(); return; }
    add.mutate({
      bookingId,
      amount: amt,
      type,
      method,
      paidAt: paymentPaidAtIso(paidOn),
      notes: notes.trim() || undefined,
    });
  };

  const id = (f: string) => `${idPrefix}-${f}`;
  return (
    <form onSubmit={submit} className={className} noValidate aria-label="Record a payment">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={id("amount")} className={LABEL}>AMOUNT (NZD)</label>
          <input id={id("amount")} ref={amountRef} type="text" inputMode="decimal" autoComplete="off" value={amount}
            onChange={e => { edit(setAmount)(e.target.value); if (errors.amount) setErrors(x => ({ ...x, amount: undefined })); }}
            aria-invalid={errors.amount ? true : undefined} aria-describedby={errors.amount ? id("amount-error") : undefined}
            placeholder="0.00" className={FIELD} />
          {errors.amount && <p id={id("amount-error")} role="alert" className="font-dm text-xs text-red-700 mt-1">{errors.amount}</p>}
        </div>
        <div>
          <label htmlFor={id("date")} className={LABEL}>DATE RECEIVED</label>
          <input id={id("date")} ref={dateRef} type="date" value={paidOn}
            onChange={e => { edit(setPaidOn)(e.target.value); if (errors.paidOn) setErrors(x => ({ ...x, paidOn: undefined })); }}
            aria-invalid={errors.paidOn ? true : undefined} aria-describedby={errors.paidOn ? id("date-error") : undefined}
            className={FIELD} />
          {errors.paidOn && <p id={id("date-error")} role="alert" className="font-dm text-xs text-red-700 mt-1">{errors.paidOn}</p>}
        </div>
        <div>
          <label htmlFor={id("type")} className={LABEL}>TYPE</label>
          <select id={id("type")} value={type} onChange={e => edit(setType)(e.target.value as PaymentType)} className={FIELD}>
            {PAYMENT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={id("method")} className={LABEL}>METHOD</label>
          <select id={id("method")} value={method} onChange={e => edit(setMethod)(e.target.value as PaymentMethod)} className={FIELD}>
            {PAYMENT_METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </div>
      </div>
      <div>
        <label htmlFor={id("note")} className={LABEL}>NOTE (OPTIONAL)</label>
        <input id={id("note")} value={notes} maxLength={300} onChange={e => edit(setNotes)(e.target.value)} className={FIELD} placeholder="e.g. Ref: Smith wedding" />
      </div>
      <div className="flex gap-2 justify-end flex-wrap pt-1">
        {onCancel && (
          <button type="button" onClick={onCancel}
            className="min-h-[44px] px-5 border border-stone-300 text-ink/70 hover:text-ink font-bebas tracking-widest text-xs">CANCEL</button>
        )}
        <button type="submit" disabled={add.isPending}
          className="min-h-[44px] px-5 inline-flex items-center gap-1.5 bg-forest-dark text-cream hover:bg-forest transition-colors font-bebas tracking-widest text-xs disabled:opacity-50">
          <DollarSign className="w-3.5 h-3.5" aria-hidden /> {add.isPending ? "SAVING…" : "RECORD PAYMENT"}
        </button>
      </div>
    </form>
  );
}
