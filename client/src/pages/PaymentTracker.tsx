import { useEffect, useRef, useState } from "react";
import { fmtDate } from "@/lib/dateTime";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { invalidateMoney } from "@/lib/invalidateMoney";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/badge";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { toast } from "sonner";
import { ArrowLeft, Plus, Trash2, Send, Mail } from "lucide-react";
import { getLoginUrl } from "@/const";
import { currency } from "@/lib/money";
import NoTotalSet from "@/components/NoTotalSet";
import BookingInvoices from "@/components/BookingInvoices";
import { pageTitle } from "@shared/pageTitle";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import RecordPaymentForm, { type PaymentPrefill, type RecordedPayment } from "@/components/RecordPaymentForm";
import { paymentMethodLabel, paymentTypeLabel } from "@shared/paymentForm";


export default function PaymentTracker() {
  const [, navigate] = useLocation();
  const { user, loading: authLoading } = useAuth();
  const confirm = useConfirm();

  const params = new URLSearchParams(window.location.search);
  const bookingId = params.get("bookingId") ? Number(params.get("bookingId")) : null;
  // Where "back" goes: the payments board that linked here, otherwise the event.
  const cameFromBoard = params.get("from") === "board";
  const cameFromOverview = params.get("from") === "overview";
  const backTarget = cameFromBoard ? "/dashboard?tab=payments" : cameFromOverview ? "/dashboard" : bookingId ? `/event/${bookingId}` : "/";
  const backLabel = cameFromBoard ? "BACK TO PAYMENTS" : cameFromOverview ? "BACK TO OVERVIEW" : bookingId ? "BACK TO EVENT" : "BACK";

  // Arriving from the board's RECORD button (or a "record it" prompt) means
  // you came here to record a payment — open the form straight away.
  const autoOpen = params.get("record") === "1" || cameFromBoard;
  // The suggested payment for the shared form (it won't overwrite typing).
  const [prefill, setPrefill] = useState<PaymentPrefill | null>(null);
  const [adding, setAdding] = useState(autoOpen);
  const amountRef = useRef<HTMLInputElement>(null);
  const prefilled = useRef(false);
  // Notes of payments recorded in this visit (the list refetch can lag the
  // prefill), so a just-paid invoice isn't suggested again.
  const recordedThisVisit = useRef("");

  const utils = trpc.useUtils();
  const { data: booking } = trpc.bookings.getById.useQuery(
    { id: bookingId! },
    { enabled: !!bookingId }
  );
  const { data: payments, refetch } = trpc.payments.list.useQuery(
    { bookingId: bookingId! },
    { enabled: !!bookingId }
  );
  const { data: summary, refetch: refetchSummary } = trpc.payments.summary.useQuery(
    { bookingId: bookingId! },
    { enabled: !!bookingId }
  );
  // The booking's Xero invoices (shared cache with the list further down):
  // what's actually been billed is the best guess at what's being paid.
  const { data: xeroInvoices, isFetched: invoicesFetched } = trpc.xero.invoicesForBooking.useQuery(
    { bookingId: bookingId! },
    { enabled: !!bookingId }
  );

  const refreshAll = async () => {
    await Promise.all([refetch(), refetchSummary()]);
    // Booking row's depositPaid flag is auto-synced server-side — refresh
    // any cached view of it so EventDetail/Dashboard pick up the change.
    // A recorded/removed payment moves money on every screen (board, tiles,
    // Reports, Xero panels), so refresh all of them, not just this booking.
    invalidateMoney(utils);
  };

  // Prefill what you're most likely recording: the deposit while it's due,
  // otherwise the outstanding balance as the final payment. Used to always
  // open on a blank "Deposit" — even after the deposit was paid, and a
  // payment saved as Deposit counts toward the deposit.
  //
  // Without a deposit amount or a total, the unpaid invoice that went out to
  // the client is the best guess: amount, type and its number filled in (it
  // used to open blank on "Deposit" while Food INV-0351 was what was owed).
  useEffect(() => {
    // Wait for the invoices too (fetched, even if that failed — then they're skipped).
    if (prefilled.current || !booking || !summary || !invoicesFetched) return;
    prefilled.current = true;
    const b: any = booking;
    const dep = Number(b.depositNzd ?? 0);
    const depositDue = b.depositRequired !== false && !b.depositPaid;
    const outstanding = Number(summary.outstanding ?? 0);
    const hasTotal = Number(summary.total ?? 0) > 0;
    // Sent (not draft, not paid, not voided) invoices, deposit first, then oldest.
    const order: Record<string, number> = { deposit: 0, food: 1, drinks: 2 };
    const unpaid = ((xeroInvoices ?? []) as any[])
      .filter(i => ["AUTHORISED", "SUBMITTED"].includes(String(i.status ?? "")) && Number(i.total ?? 0) > 0)
      .sort((x, y) => (order[x.stream] ?? 9) - (order[y.stream] ?? 9) || new Date(x.createdAt).getTime() - new Date(y.createdAt).getTime());
    // Skip an invoice already recorded here (its number is in a payment's
    // notes) — Xero still says AUTHORISED until the next sync.
    const recordedNotes = ((payments ?? []) as any[]).map(pm => String(pm.notes ?? "")).join(" ") + " " + recordedThisVisit.current;
    const inv = unpaid.find(i => (i.stream === "deposit" ? depositDue : true)
      && !(i.invoiceNumber && recordedNotes.includes(String(i.invoiceNumber))));
    // With a total set, never suggest more than what's still outstanding.
    const useInv = inv && (!hasTotal || outstanding > 0);
    // (The form itself never overwrites what someone has started typing.)
    setPrefill((() => {
      if (depositDue && dep > 0) return { type: "deposit", amount: String(dep) };
      if (inv && useInv) {
        const amt = hasTotal ? Math.min(Number(inv.total), outstanding) : Number(inv.total);
        const type = inv.stream === "deposit" ? "deposit" : hasTotal && outstanding > 0 && amt >= outstanding ? "final" : "partial";
        const label = inv.stream === "deposit" ? "Deposit" : inv.stream === "food" ? "Food" : "Drinks";
        return { type, amount: String(amt), notes: `${inv.invoiceNumber ?? "Xero invoice"} (${label})` };
      }
      return depositDue
        ? { type: "deposit", amount: "" }
        : { type: hasTotal && outstanding > 0 ? "final" : "partial", amount: hasTotal && outstanding > 0 ? String(outstanding) : "" };
    })() as PaymentPrefill);
  }, [booking, summary, xeroInvoices, invoicesFetched, payments]);

  // With no total set, what's been invoiced is the next best figure to show.
  const invoicedSoFar = ((xeroInvoices ?? []) as any[])
    // Sent invoices only: drafts and ones awaiting approval haven't been billed.
    .filter(i => ["AUTHORISED", "PAID"].includes(String(i.status ?? "")))
    .reduce((sum, i) => sum + Number(i.total ?? 0), 0);

  // After the shared form has saved (and refreshed the money figures).
  const onRecorded = async (p: RecordedPayment) => {
    recordedThisVisit.current += ` ${String(p.notes ?? "")}`;
    setAdding(false);
    // Re-run the prefill against the refreshed totals for the next payment.
    prefilled.current = false;
    setPrefill(null);
    await refreshAll();
  };

  const deleteMutation = trpc.payments.delete.useMutation({
    onSuccess: async () => {
      toast.success("Payment removed");
      await refreshAll();
    },
    onError: () => toast.error("Failed to remove payment"),
  });

  // Owner-triggered client emails. Both return {sent, reason} rather than
  // throwing when SMTP/email isn't set up, so map the reason to a clear toast.
  const emailReason = (reason?: string) => {
    switch (reason) {
      case "smtp_not_configured": return "Set up email (SMTP) in Settings first";
      case "no_client_email": return "This booking has no client email on file";
      case "no_deposit_set": return "Set a deposit amount on the booking first";
      case "send_failed": return "Couldn't send the email — please try again";
      default: return "Couldn't send the email";
    }
  };
  const requestDeposit = trpc.payments.requestDeposit.useMutation({
    onSuccess: (d: any) => d?.sent ? toast.success(`Deposit request emailed to ${d.to}`) : toast.error(emailReason(d?.reason)),
    onError: () => toast.error("Couldn't send the deposit request"),
  });
  const sendReceipt = trpc.payments.sendReceipt.useMutation({
    onSuccess: (d: any) => d?.sent ? toast.success(`Receipt emailed to ${d.to}`) : toast.error(emailReason(d?.reason)),
    onError: () => toast.error("Couldn't send the receipt"),
  });

  useDocumentTitle(booking ? pageTitle(["Payments", `${booking.firstName ?? ""} ${booking.lastName ?? ""}`]) : null);

  if (authLoading) return null;
  if (!user) { window.location.href = getLoginUrl(); return null; }
  if (!bookingId) return (
    <div role="main" className="min-h-screen bg-cream flex items-center justify-center">
      <div className="text-center">
        <h1 className="font-dm text-base text-ink/60 mb-4">No booking selected.</h1>
        <Button onClick={() => navigate("/dashboard")} className="bg-burgundy text-cream rounded-none font-bebas tracking-widest">
          Back to Dashboard
        </Button>
      </div>
    </div>
  );

  const fmtNZD = (n: number) => currency(n);
  const hasTotal = Number(summary?.total ?? 0) > 0;

  return (
    <div role="main" className="min-h-screen bg-cream">
      {/* Header */}
      {/* Header. text-cream/NN opacity classes don't compile in this theme —
          they fell back to dark ink on this dark bar, so the back button and
          the client name were invisible. Use text-cream + opacity-* instead. */}
      {/* Brand blue, like the app's sidebar, so this reads as part of VenueFlow. */}
      <div className="bg-forest border-b border-black/10 px-4 md:px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3 md:gap-4 min-w-0">
          <button
            onClick={() => navigate(backTarget)}
            aria-label={backLabel.toLowerCase().replace(/^\w/, c => c.toUpperCase())}
            className="text-cream opacity-80 hover:opacity-100 transition-opacity flex items-center gap-1.5 flex-shrink-0 rounded-sm px-1 py-1 -mx-1"
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            <span className="font-bebas tracking-widest text-xs hidden sm:inline">
              {backLabel}
            </span>
          </button>
          <div className="w-px h-4 bg-cream opacity-25 flex-shrink-0" aria-hidden="true" />
          <h1 className="min-w-0 flex items-baseline gap-2">
            <span className="font-bebas tracking-widest text-cream opacity-85 text-sm flex-shrink-0">PAYMENTS</span>
            {booking && (
              <span className="font-dm text-sm text-cream truncate">
                {booking.firstName} {booking.lastName}
                {booking.eventDate && <span className="opacity-75"> · {fmtDate(booking.eventDate)}</span>}
              </span>
            )}
          </h1>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-4 md:px-6 py-6 md:py-8 space-y-6">
        {/* Summary */}
        {summary && (
          <div className="bg-white border border-border p-6">
            <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
              <h2 className="font-bebas tracking-widest text-ink text-lg">PAYMENT SUMMARY</h2>
              <div className="flex items-center gap-2">
                {booking && Number((booking as any).depositNzd ?? 0) > 0 && !(booking as any).depositPaid && (
                  <Button
                    onClick={() => requestDeposit.mutate({ bookingId: bookingId! })}
                    disabled={requestDeposit.isPending}
                    variant="outline"
                    className="rounded-none font-bebas tracking-widest text-xs border-2 border-burgundy/40 text-burgundy hover:bg-burgundy/5 flex items-center gap-1.5"
                    title="Email the client their deposit request with payment instructions"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    {requestDeposit.isPending ? "SENDING…" : "REQUEST DEPOSIT"}
                  </Button>
                )}
                <StatusBadge status={summary.status} />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
              <div className="text-center p-4 bg-cream">
                <div className="font-bebas tracking-widest text-xs text-ink/70 mb-1">TOTAL BOOKING VALUE</div>
                {hasTotal
                  ? <div className="font-cormorant text-2xl font-semibold text-ink">{fmtNZD(summary.total ?? 0)}</div>
                  : <NoTotalSet className="font-dm text-sm italic text-ink/55 py-1.5" />}
                {!hasTotal && invoicedSoFar > 0 && (
                  <div className="font-dm text-xs text-ink/70 mt-1">Invoiced in Xero so far: {fmtNZD(invoicedSoFar)}</div>
                )}
              </div>
              <div className="text-center p-4 bg-green-50">
                <div className="font-bebas tracking-widest text-xs text-green-700 mb-1">TOTAL PAID</div>
                <div className="font-cormorant text-2xl font-semibold text-green-700">{fmtNZD(summary.totalPaid)}</div>
              </div>
              <div className={`text-center p-4 ${!hasTotal ? "bg-cream" : summary.outstanding > 0 ? "bg-red-50" : "bg-green-50"}`}>
                <div className={`font-bebas tracking-widest text-xs mb-1 ${!hasTotal ? "text-ink/70" : summary.outstanding > 0 ? "text-red-700" : "text-green-700"}`}>
                  OUTSTANDING
                </div>
                {hasTotal ? (
                  <div className={`font-cormorant text-2xl font-semibold ${summary.outstanding > 0 ? "text-red-700" : "text-green-700"}`}>
                    {fmtNZD(summary.outstanding)}
                  </div>
                ) : <NoTotalSet className="font-dm text-sm italic text-ink/55 py-1.5" />}
              </div>
            </div>
{((summary.total ?? 0) > 0) && (
              <div className="mt-4">
                <div
                  role="progressbar"
                  aria-valuenow={Math.round(Math.min(100, (summary.totalPaid / (summary.total ?? 1)) * 100))}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`${Math.round(Math.min(100, (summary.totalPaid / (summary.total ?? 1)) * 100))}% paid`}
                  className="h-2 bg-cream border border-border rounded-none overflow-hidden"
                >
                  <div
                    className="h-full bg-green-500 transition-all"
                    style={{ width: `${Math.min(100, (summary.totalPaid / (summary.total ?? 1)) * 100)}%` }}
                  />
                </div>
                <div className="text-xs font-dm text-ink/70 mt-1 text-right">
                  {Math.round((summary.totalPaid / (summary.total ?? 1)) * 100)}% paid
                </div>
              </div>
            )}
          </div>
        )}

        {/* Add payment */}
        <div className="bg-white border border-border">
          <button
            onClick={() => setAdding(v => !v)}
            aria-expanded={adding}
            aria-controls="record-payment-form"
            className="w-full flex items-center justify-between px-5 py-3 hover:bg-linen transition-colors"
          >
            <div className="flex items-center gap-2">
              <Plus className={`w-4 h-4 text-burgundy transition-transform ${adding ? "rotate-45" : ""}`} aria-hidden="true" />
              {/* Not also "RECORD PAYMENT": that is the submit button below, and a
                  keyboard user reaching this toggle first collapsed the form. */}
              <span className="font-bebas tracking-widest text-sm text-burgundy">ADD A PAYMENT</span>
            </div>
          </button>
          {adding && (
            <div id="record-payment-form" className="border-t border-border p-4 md:p-5">
              <RecordPaymentForm bookingId={bookingId} prefill={prefill} amountRef={amountRef} idPrefix="pay"
                onRecorded={onRecorded} onCancel={() => setAdding(false)} />
            </div>
          )}
        </div>

        {/* Invoices already sent through to Xero for this event */}
        {bookingId ? <BookingInvoices bookingId={bookingId} /> : null}

        {/* Payment history */}
        <div className="bg-white border border-border">
          <div className="px-5 py-3 border-b border-border">
            <h3 className="font-bebas tracking-widest text-sm text-ink/70">PAYMENT HISTORY</h3>
          </div>
          {!payments || payments.length === 0 ? (
            <div className="text-center py-10 text-ink/65 font-dm text-sm">
              No payments recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-border">
              {payments.map((p: any) => (
                <div key={p.id} className="flex items-center justify-between px-5 py-3">
                  <div className="flex items-center gap-4">
                    <div className={`w-2 h-2 rounded-full ${p.type === "refund" ? "bg-red-500" : "bg-green-500"}`} />
                    <div>
                      <div className="font-dm text-sm font-medium text-ink">
                        {p.type === "refund" ? "−" : "+"}{fmtNZD(Number(p.amount))}
                      </div>
                      <div className="text-xs text-ink/70 font-dm">
                        {paymentTypeLabel(p.type)} ·{" "}
                        {paymentMethodLabel(p.method)} ·{" "}
                        {fmtDate(p.paidAt)}
                      </div>
                      {p.notes && <div className="text-xs text-ink/65 font-dm mt-0.5">{p.notes}</div>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => sendReceipt.mutate({ paymentId: p.id })}
                      disabled={sendReceipt.isPending}
                      aria-label={`Email the client a receipt for this ${paymentTypeLabel(p.type).toLowerCase()}`}
                      title="Email the client a receipt for this payment"
                      className="p-1.5 text-ink/65 hover:text-forest transition-colors disabled:opacity-50"
                    >
                      <Mail className="w-4 h-4" aria-hidden="true" />
                    </button>
                    <button
                      onClick={async () => {
                        if (await confirm({
                          title: "Remove this payment?",
                          description: "This can't be undone.",
                          confirmLabel: "Remove",
                          tone: "destructive",
                        })) deleteMutation.mutate({ id: p.id });
                      }}
                      aria-label={`Remove ${fmtNZD(Number(p.amount))} ${paymentTypeLabel(p.type).toLowerCase()}`}
                      className="p-1.5 text-ink/65 hover:text-red-500 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
