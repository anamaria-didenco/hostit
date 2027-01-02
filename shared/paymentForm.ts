/**
 * The one "record a payment" form (client/src/components/RecordPaymentForm):
 * its choices, its checks and the payment it suggests. Used by the Record
 * payment dialog (event page and event drawer), the drawer's Payments panel
 * and the Payments page, which used to have three forms that checked the
 * amount differently. The server (payments.add) checks the same rules again.
 */
import { noonInTzMs } from "./automatedTasks";

export const PAYMENT_TYPES = [
  { value: "deposit", label: "Deposit" },
  { value: "partial", label: "Partial payment" },
  { value: "final", label: "Final payment" },
  { value: "refund", label: "Refund" },
  { value: "other", label: "Other" },
] as const;

export const PAYMENT_METHODS = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "eftpos", label: "EFTPOS" },
  { value: "cash", label: "Cash" },
  { value: "credit_card", label: "Credit card" },
  { value: "other", label: "Other" },
] as const;

export type PaymentType = (typeof PAYMENT_TYPES)[number]["value"];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]["value"];

/** payments.add's upper bound. */
export const PAYMENT_MAX = 1_000_000;

export const paymentTypeLabel = (v: string | null | undefined) => PAYMENT_TYPES.find(t => t.value === v)?.label ?? "Payment";
export const paymentMethodLabel = (v: string | null | undefined) => PAYMENT_METHODS.find(m => m.value === v)?.label ?? "";

/** The amount as typed, tidied: "$1,500" and " 575.5 " are fine. */
export function tidyPaymentAmount(raw: string | null | undefined): string {
  return String(raw ?? "").replace(/[$,\s]/g, "");
}

/** The amount to send, or null when it isn't a whole number of cents above zero. */
export function parsePaymentAmount(raw: string | null | undefined): number | null {
  const v = tidyPaymentAmount(raw);
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  const n = Number(v);
  return n > 0 && n <= PAYMENT_MAX ? n : null;
}

/** What's wrong with the form, by field (amount, paidOn); empty when it can be saved. */
export function paymentFormErrors(form: { amount: string; paidOn: string }): { amount?: string; paidOn?: string } {
  const errors: { amount?: string; paidOn?: string } = {};
  const raw = tidyPaymentAmount(form.amount);
  const amt = Number(raw);
  if (!raw || !Number.isFinite(amt) || amt <= 0) errors.amount = "Enter the amount received, e.g. 575";
  else if (!/^\d+(\.\d{1,2})?$/.test(raw)) errors.amount = "Use dollars and cents, e.g. 575.50";
  else if (amt > PAYMENT_MAX) errors.amount = "That's more than $1,000,000. Check the amount.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(form.paidOn ?? ""))) errors.paidOn = "Pick the date the money came in";
  return errors;
}

/** The paid-at time sent for a chosen day: noon on that day in the venue's
 *  time zone, so no time zone can move it onto the next or previous date. */
export function paymentPaidAtIso(paidOn: string): string {
  return new Date(noonInTzMs(paidOn)).toISOString();
}

/** The payment you most likely mean: the deposit while it is due, otherwise
 *  the outstanding balance as the final payment (blank with no total). */
export function suggestedPayment(
  booking: { depositNzd?: unknown; depositRequired?: boolean | null; depositPaid?: boolean | null },
  summary: { outstanding?: unknown; total?: unknown },
): { type: PaymentType; amount: string } {
  const dep = Number(booking.depositNzd ?? 0);
  const depositDue = booking.depositRequired !== false && !booking.depositPaid;
  const outstanding = Number(summary.outstanding ?? 0);
  const hasTotal = Number(summary.total ?? 0) > 0;
  if (depositDue) return { type: "deposit", amount: dep > 0 ? String(dep) : "" };
  return { type: "final", amount: hasTotal && outstanding > 0 ? String(outstanding) : "" };
}
