import React from "react";
import { DollarSign, X, CheckCircle } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { currency } from "@/lib/money";
import { DialogShell, DialogShellContent } from "@/components/ui/dialog";
import RecordPaymentForm, { type PaymentPrefill, type RecordedPayment } from "@/components/RecordPaymentForm";
import { suggestedPayment } from "@shared/paymentForm";

/**
 * "Record payment" without leaving where you are: a small dialog for the
 * booked-event drawer and the Event page. Opens on the payment you most likely
 * mean (the deposit while it is unpaid, otherwise the balance as the final
 * payment), and afterwards shows what is paid and what is still owing.
 * Sits above the event drawer (z 9999) and its popovers. The form itself is
 * the shared RecordPaymentForm, as on the Payments page and the drawer.
 */

type Result = { fullyPaid: boolean; totalPaid: number; outstanding: number; hasTotal: boolean };

export function RecordPaymentDialog({ bookingId, onClose, onRecorded }: {
  bookingId: number;
  onClose: () => void;
  onRecorded?: () => void;
}) {
  const utils = trpc.useUtils();
  const { data: booking } = trpc.bookings.getById.useQuery({ id: bookingId });
  const { data: summary } = trpc.payments.summary.useQuery({ bookingId });
  const [result, setResult] = React.useState<Result | null>(null);
  const amountRef = React.useRef<HTMLInputElement>(null);
  const resultRef = React.useRef<HTMLParagraphElement>(null);

  // Deposit while it is due; otherwise the outstanding balance as the final
  // payment. Worked out once, when the event and its figures have loaded.
  const [prefill, setPrefill] = React.useState<PaymentPrefill | null>(null);
  React.useEffect(() => {
    if (prefill || !booking || !summary) return;
    setPrefill(suggestedPayment(booking as any, summary as any));
  }, [booking, summary, prefill]);

  // The form is swapped for the result card: say what happened and keep
  // keyboard focus in the dialog (it was lost to <body>).
  React.useEffect(() => { if (result) resultRef.current?.focus(); }, [result]);

  const recorded = async (p: RecordedPayment) => {
    // Fresh figures for the result card.
    const fresh = await utils.payments.summary.fetch({ bookingId });
    setResult({
      fullyPaid: p.fullyPaid,
      totalPaid: Number(fresh.totalPaid ?? 0),
      outstanding: Number(fresh.outstanding ?? 0),
      hasTotal: Number((fresh as any).total ?? 0) > 0,
    });
    onRecorded?.();
  };

  const name = booking ? `${(booking as any).firstName ?? ""} ${(booking as any).lastName ?? ""}`.trim() : "";

  // Escape closes only this, not the drawer underneath (Radix marks the key handled).
  return (
    <DialogShell onClose={onClose} className="fixed inset-0 z-[10050] flex items-end sm:items-center justify-center p-0 sm:p-4" style={{ background: "rgba(0,0,0,0.45)" }}>
      <DialogShellContent aria-labelledby="record-payment-title" initialFocus={amountRef}
        className="bg-cream border-2 border-forest w-full sm:max-w-md shadow-2xl max-h-[92vh] overflow-y-auto">
        <div className="bg-forest-dark px-5 py-3.5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="font-bebas tracking-widest text-xs text-cream opacity-80">PAYMENTS</div>
            <h2 id="record-payment-title" className="font-cormorant text-cream font-semibold text-lg leading-tight">Record payment</h2>
            {name && <p className="font-dm text-xs text-cream opacity-85 mt-0.5 truncate">{name}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="text-cream opacity-85 hover:opacity-100 p-1 -mr-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold">
            <X className="w-5 h-5" />
          </button>
        </div>
        {result ? (
          <div className="p-5 space-y-4" role="status">
            <div className="flex items-start gap-2">
              <CheckCircle className="w-5 h-5 text-green-700 flex-shrink-0 mt-0.5" />
              <p ref={resultRef} tabIndex={-1} className="font-dm text-sm text-ink">
                {result.fullyPaid ? "Recorded. This event is paid in full." : "Payment recorded."}
              </p>
            </div>
            <div className="grid grid-cols-2 border border-gold/30 divide-x divide-gold/20 text-center">
              <div className="p-3 bg-green-50/60">
                <div className="font-bebas tracking-widest text-[11px] text-green-700">PAID SO FAR</div>
                <div className="font-cormorant text-xl font-semibold text-green-700 [font-variant-numeric:tabular-nums_lining-nums]">{currency(result.totalPaid)}</div>
              </div>
              <div className={`p-3 ${result.hasTotal && result.outstanding > 0 ? "bg-red-50/60" : "bg-green-50/60"}`}>
                <div className={`font-bebas tracking-widest text-[11px] ${result.hasTotal && result.outstanding > 0 ? "text-red-600" : "text-green-700"}`}>OUTSTANDING</div>
                {result.hasTotal
                  ? <div className={`font-cormorant text-xl font-semibold [font-variant-numeric:tabular-nums_lining-nums] ${result.outstanding > 0 ? "text-red-600" : "text-green-700"}`}>{currency(result.outstanding)}</div>
                  : <div className="font-dm text-xs italic text-ink/65 py-1.5">No total set yet</div>}
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={onClose}
                className="min-h-[44px] px-5 bg-forest-dark text-cream hover:bg-forest transition-colors font-bebas tracking-widest text-xs">DONE</button>
            </div>
          </div>
        ) : (
          <div className="p-5 space-y-3">
            {summary && Number((summary as any).total ?? 0) > 0 && (
              <p className="font-dm text-xs text-ink/70">
                Paid so far {currency(Number(summary.totalPaid))} · Outstanding {currency(Number(summary.outstanding))}
              </p>
            )}
            <RecordPaymentForm bookingId={bookingId} prefill={prefill} amountRef={amountRef} onRecorded={recorded} onCancel={onClose} />
          </div>
        )}
      </DialogShellContent>
    </DialogShell>
  );
}

/** The button that opens the dialog; drop it into any header. */
export default function RecordPaymentButton({ bookingId, className, onRecorded }: {
  bookingId: number;
  className?: string;
  onRecorded?: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Record a deposit or payment that has come in"
        className={className ?? "flex items-center justify-center gap-1.5 px-3 py-2 rounded-sm border border-forest text-forest hover:bg-blue-50 transition-colors font-bebas tracking-widest text-xs"}>
        <DollarSign className="w-3.5 h-3.5" /> RECORD PAYMENT
      </button>
      {open && <RecordPaymentDialog bookingId={bookingId} onClose={() => setOpen(false)} onRecorded={onRecorded} />}
    </>
  );
}
