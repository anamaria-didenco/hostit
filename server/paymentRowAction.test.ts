import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { paymentRowAction } from "../client/src/lib/paymentRowAction";

const row = (over: Partial<Parameters<typeof paymentRowAction>[0]> = {}) => ({
  overdue: false, depositDue: false, toInvoice: false, invoiced: false, owed: 0, canInvoice: true, ...over,
});

describe("Payments › Bookings: the row's one action", () => {
  it("offers Send invoice for a deposit due or a bill to send while Xero is connected", () => {
    expect(paymentRowAction(row({ depositDue: true }))).toBe("send_invoice");
    expect(paymentRowAction(row({ toInvoice: true, owed: 1200 }))).toBe("send_invoice");
  });

  it("never offers Send invoice without Xero: Record payment instead", () => {
    expect(paymentRowAction(row({ depositDue: true, canInvoice: false }))).toBe("record");
    expect(paymentRowAction(row({ toInvoice: true, owed: 1200, canInvoice: false }))).toBe("record");
  });

  it("is the same either way when Xero isn't involved", () => {
    for (const canInvoice of [true, false]) {
      expect(paymentRowAction(row({ overdue: true, depositDue: true, canInvoice }))).toBe("record_overdue");
      expect(paymentRowAction(row({ invoiced: true, canInvoice }))).toBe("record");
      expect(paymentRowAction(row({ owed: 50, canInvoice }))).toBe("record");
      expect(paymentRowAction(row({ canInvoice }))).toBe("open");
    }
  });
});

describe("Payments board: Xero buttons wait for Xero", () => {
  const board = readFileSync(new URL("../client/src/pages/PaymentsBoard.tsx", import.meta.url), "utf8");

  it("uses the event drawer's rule (xero.hasConnection) for the row buttons", () => {
    expect(board).toMatch(/trpc\.xero\.hasConnection\.useQuery/);
    expect(board).toMatch(/canInvoice=\{canInvoice\}/);
    expect(board).toMatch(/paymentRowAction\(\{[^}]*canInvoice/);
  });

  it("hides the Xero invoices menu item and the invoice links without it", () => {
    const menu = board.indexOf("Xero invoices{");
    expect(menu).toBeGreaterThan(-1);
    expect(board.lastIndexOf("{canInvoice && (", menu)).toBeGreaterThan(board.lastIndexOf("</DropdownMenuItem>", menu));
    expect(board).toMatch(/return canInvoice \? \(\s*<button key=\{inv\.id\} onClick=\{onXero\}/);
  });
});
