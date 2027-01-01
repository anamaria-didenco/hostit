import { describe, it, expect } from "vitest";
import { staffMayCall } from "./_core/trpc";

/**
 * A staff login must never reach money, settings or destructive actions —
 * including by calling the API directly. These cases encode that contract.
 */
describe("staff login permissions", () => {
  it("allows the reads a staff member needs to work a shift", () => {
    for (const path of [
      "bookings.list", "bookings.byMonth", "bookings.getById",
      "runsheets.list", "runsheets.get", "fnb.list",
      "checklists.getForBooking", "venue.get", "auth.me", "tasks.list",
    ]) {
      expect(staffMayCall(path, "query"), path).toBe(true);
    }
  });

  it("blocks sensitive reads", () => {
    for (const path of [
      "payments.overview", "payments.received", "payments.summary",
      "xero.status", "xero.invoicesForBooking",
      "reports.revenue", "dashboard.stats",
      "accountLogins.list", "proposals.list", "contacts.list", "leads.list",
      "inbox.forLead", "inbox.replyStatus", "inbox.getSettings",
      "winBack.list", "winBack.preview", "leads.getClientHistory", "leads.getTemplateLinks",
      "nbi.getConnection", "nbi.listAreas",
      // Event costs, profit and signed contracts.
      "budgets.list", "contracts.list", "contracts.get",
    ]) {
      expect(staffMayCall(path, "query"), path).toBe(false);
    }
  });

  it("blocks every mutation by default", () => {
    for (const path of [
      "bookings.update", "bookings.delete", "runsheets.update",
      "payments.add", "xero.pushInvoice", "venue.update",
      "accountLogins.create", "leads.delete",
    ]) {
      expect(staffMayCall(path, "mutation"), path).toBe(false);
    }
  });

  it("blocks a newly added procedure until it is deliberately allowed", () => {
    // Deny-by-default is the point: a future mutation is safe on arrival.
    expect(staffMayCall("somethingNew.doThing", "mutation")).toBe(false);
  });
});

describe("staff login: event costs, profit and contracts", () => {
  it("are refused through the API, not just hidden on screen", async () => {
    const { appRouter } = await import("./routers");
    const staff = appRouter.createCaller({
      user: {
        id: 987654, openId: "staff-perm-test", email: "staff@example.test", name: "Staff", loginMethod: "local",
        role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
      },
      isTeamMember: false, isStaff: true, loginId: 1, actorName: null,
      req: { protocol: "https", headers: {} }, res: { clearCookie: () => {} },
    } as any);
    await expect(staff.budgets.list({ bookingId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(staff.contracts.list({ bookingId: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(staff.contracts.get({ id: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
