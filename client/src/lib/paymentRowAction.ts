/**
 * The one action a Payments › Bookings row offers: the next thing to do.
 * "Send invoice" sends a draft to Xero, so it's only offered once Xero is
 * connected (the rule the event drawer's INVOICE buttons use). Without it,
 * a deposit due or a bill to send offers Record payment instead, never a
 * button that opens "Xero isn't connected yet".
 */
export type PaymentRowAction = "record_overdue" | "send_invoice" | "record" | "open";

export function paymentRowAction(row: {
  /** Money still owed after the event. */
  overdue: boolean;
  depositDue: boolean;
  /** Food or drinks still to invoice. */
  toInvoice: boolean;
  /** Food or drinks invoiced and waiting. */
  invoiced: boolean;
  owed: number;
  /** Xero is connected, so invoices can be sent from here. */
  canInvoice: boolean;
}): PaymentRowAction {
  if (row.overdue) return "record_overdue";
  if (row.depositDue || row.toInvoice) return row.canInvoice ? "send_invoice" : "record";
  if (row.invoiced || row.owed > 0) return "record";
  return "open";
}
