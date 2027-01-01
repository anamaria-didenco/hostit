/**
 * One "record a payment" form everywhere: the Record payment dialog (event
 * page and drawer), the drawer's Payments panel and the Payments page all use
 * client/src/components/RecordPaymentForm, with the checks in
 * shared/paymentForm.ts. payments.add refuses what the form refuses. The
 * database part is skipped without DATABASE_URL and cleans up after itself.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { bookings, payments } from "../drizzle/schema";
import { ymdInTz } from "../shared/automatedTasks";
import {
  PAYMENT_METHODS, PAYMENT_TYPES, parsePaymentAmount, paymentFormErrors, paymentPaidAtIso, suggestedPayment,
} from "../shared/paymentForm";

const root = path.resolve(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");

describe("payment form checks", () => {
  it("takes dollars and cents, with or without $ and commas", () => {
    expect(paymentFormErrors({ amount: "575", paidOn: "2027-03-05" })).toEqual({});
    expect(paymentFormErrors({ amount: "575.50", paidOn: "2027-03-05" })).toEqual({});
    expect(parsePaymentAmount("$1,500")).toBe(1500);
    expect(parsePaymentAmount(" 575.5 ")).toBe(575.5);
  });

  it("says what's wrong in plain words", () => {
    expect(paymentFormErrors({ amount: "", paidOn: "2027-03-05" }).amount).toBe("Enter the amount received, e.g. 575");
    expect(paymentFormErrors({ amount: "0", paidOn: "2027-03-05" }).amount).toBe("Enter the amount received, e.g. 575");
    expect(paymentFormErrors({ amount: "-20", paidOn: "2027-03-05" }).amount).toBe("Enter the amount received, e.g. 575");
    expect(paymentFormErrors({ amount: "abc", paidOn: "2027-03-05" }).amount).toBe("Enter the amount received, e.g. 575");
    expect(paymentFormErrors({ amount: "12.345", paidOn: "2027-03-05" }).amount).toBe("Use dollars and cents, e.g. 575.50");
    expect(paymentFormErrors({ amount: "1e3", paidOn: "2027-03-05" }).amount).toBe("Use dollars and cents, e.g. 575.50");
    expect(paymentFormErrors({ amount: "2000000", paidOn: "2027-03-05" }).amount).toMatch(/more than \$1,000,000/);
    expect(paymentFormErrors({ amount: "50", paidOn: "" }).paidOn).toBe("Pick the date the money came in");
    for (const bad of ["", "12.345", "0", "-1", "2000000", "abc"]) expect(parsePaymentAmount(bad), bad).toBeNull();
  });

  it("stores the chosen day as noon in New Zealand, so it can't slip a day", () => {
    const iso = paymentPaidAtIso("2027-03-05");
    expect(ymdInTz(new Date(iso).getTime())).toBe("2027-03-05");
    // 5 March is NZDT (UTC+13): noon there is 23:00 UTC the day before.
    expect(iso).toBe("2027-03-04T23:00:00.000Z");
    expect(ymdInTz(new Date(paymentPaidAtIso("2027-07-01")).getTime())).toBe("2027-07-01");
  });

  it("suggests the deposit while it's due, then the balance", () => {
    expect(suggestedPayment({ depositNzd: "500.00", depositPaid: false }, { outstanding: 4500, total: 5000 })).toEqual({ type: "deposit", amount: "500" });
    expect(suggestedPayment({ depositNzd: null, depositPaid: false }, { outstanding: 0, total: 0 })).toEqual({ type: "deposit", amount: "" });
    expect(suggestedPayment({ depositNzd: "500.00", depositPaid: true }, { outstanding: 4500, total: 5000 })).toEqual({ type: "final", amount: "4500" });
    expect(suggestedPayment({ depositRequired: false }, { outstanding: 1200.5, total: 1200.5 })).toEqual({ type: "final", amount: "1200.5" });
    expect(suggestedPayment({ depositPaid: true }, { outstanding: 0, total: 0 })).toEqual({ type: "final", amount: "" });
  });

  it("offers every type and method the server takes", () => {
    expect(PAYMENT_TYPES.map(t => t.value).sort()).toEqual(["deposit", "final", "other", "partial", "refund"]);
    expect(PAYMENT_METHODS.map(m => m.value).sort()).toEqual(["bank_transfer", "cash", "credit_card", "eftpos", "other"]);
  });
});

describe("every place that records a payment uses the one form", () => {
  it("only RecordPaymentForm calls payments.add", () => {
    const files = ["client/src/pages/Dashboard.tsx", "client/src/pages/PaymentTracker.tsx", "client/src/components/RecordPaymentDialog.tsx", "client/src/pages/EventDetail.tsx"];
    for (const f of files) expect(read(f), f).not.toMatch(/payments\.add\.useMutation/);
    expect(read("client/src/components/RecordPaymentForm.tsx")).toMatch(/payments\.add\.useMutation/);
  });

  it("the dialog, the drawer panel and the Payments page render it", () => {
    expect(read("client/src/components/RecordPaymentDialog.tsx")).toMatch(/<RecordPaymentForm /);
    expect(read("client/src/pages/PaymentTracker.tsx")).toMatch(/<RecordPaymentForm /);
    expect(read("client/src/pages/Dashboard.tsx")).toMatch(/<RecordPaymentForm bookingId=\{selectedBooking\.id\} idPrefix="drawer-pay"/);
    // The event page and the drawer header open the dialog.
    expect(read("client/src/pages/EventDetail.tsx")).toMatch(/<RecordPaymentButton /);
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const OWNER = 960000 + Math.floor(Math.random() * 9999);

function ctx(): TrpcContext {
  return {
    user: {
      id: OWNER, openId: `payform-test-${OWNER}`, email: `owner${OWNER}@example.test`, name: "Payment Test",
      loginMethod: "local", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as NonNullable<TrpcContext["user"]>,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  } as TrpcContext;
}

describe.skipIf(!HAS_DB)("payments.add takes what the form sends (DB)", () => {
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(payments).where(eq(payments.ownerId, OWNER));
    await db.delete(bookings).where(eq(bookings.ownerId, OWNER));
  });

  it("records the day chosen and refuses what the form refuses", async () => {
    const db = (await getDb())!;
    const [b] = await db.insert(bookings).values({
      ownerId: OWNER, firstName: "Pay", email: "pay@example.test", eventDate: new Date("2027-05-15T06:00:00Z"), status: "confirmed", totalNzd: "2000.00",
    } as any).returning();
    const caller = appRouter.createCaller(ctx());
    const amount = parsePaymentAmount("$1,250.50")!;
    await caller.payments.add({ bookingId: b.id, amount, type: "partial", method: "eftpos", paidAt: paymentPaidAtIso("2027-03-05"), notes: "Ref 42" });
    const [row] = await db.select().from(payments).where(eq(payments.bookingId, b.id));
    expect(Number(row.amount)).toBe(1250.5);
    expect(ymdInTz(new Date(row.paidAt).getTime())).toBe("2027-03-05");

    for (const bad of [12.345, 0, -5, 2_000_000]) {
      await expect(caller.payments.add({ bookingId: b.id, amount: bad, type: "partial", method: "cash", paidAt: paymentPaidAtIso("2027-03-05") }), String(bad)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(await db.select().from(payments).where(eq(payments.bookingId, b.id))).toHaveLength(1);
  });
});
