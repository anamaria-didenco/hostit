import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";

/**
 * The weekly report and the Xero sync run through the jobs runner
 * (server/jobs.ts), so DISABLE_BACKGROUND_JOBS stops them, and the report is
 * claimed in the database before it is sent, so a restart (or two servers)
 * inside the hour can't send it twice. SMTP is a stub that records mail.
 */
const mail = vi.hoisted(() => ({ sent: [] as any[], fail: false }));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      sendMail: async (m: any) => {
        if (mail.fail) throw new Error("mail server down");
        mail.sent.push(m);
        return { messageId: "test" };
      },
    }),
  },
}));

import { localClock, reportDue, runWeeklyReports } from "./enquiryReport";
import { zonedTimeToUtcMs } from "../shared/businessHours";
import { getDb } from "./db";
import { dataUpdates, venueSettings } from "../drizzle/schema";

const root = path.resolve(import.meta.dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

describe("the weekly report and Xero sync are background jobs", () => {
  it("are registered with the jobs runner, not started on timers of their own", () => {
    const index = read("server/_core/index.ts");
    expect(index).not.toMatch(/startEnquiryReportScheduler|startXeroSyncScheduler/);
    const jobs = read("server/backgroundJobs.ts");
    expect(jobs).toContain("registerEnquiryReportJob()");
    expect(jobs).toContain("registerXeroSyncJob()");
    for (const f of ["server/enquiryReport.ts", "server/xeroSync.ts"]) {
      expect(read(f), f).not.toMatch(/setInterval|setTimeout/);
    }
    expect(read("server/enquiryReport.ts")).toContain(`registerJob("weekly-report"`);
    expect(read("server/xeroSync.ts")).toContain(`registerJob("xero-sync"`);
  });

  it("the report's hour is the venue's own", () => {
    // Monday 4 Oct 2027, 8:10am in Perth is 1:10pm in Auckland.
    const at = new Date(zonedTimeToUtcMs(2027, 10, 4, 8 * 60 + 10, "Australia/Perth"));
    expect(localClock(at, "Australia/Perth")).toEqual({ weekday: "mon", hour: 8, ymd: "2027-10-04" });
    expect(reportDue(at, "Australia/Perth")).toEqual({ due: true, ymd: "2027-10-04" });
    expect(reportDue(at, "Pacific/Auckland").due).toBe(false);
    expect(reportDue(at, "Not/AZone").due).toBe(false);
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 980000 + Math.floor(Math.random() * 9999);

d("the weekly report is sent once (DB)", () => {
  const monday8 = new Date(zonedTimeToUtcMs(2027, 10, 4, 8 * 60 + 5, "Pacific/Auckland"));
  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({
      id: OWNER as any, ownerId: OWNER, name: "Report Venue", slug: `report-${OWNER}`, timezone: "Pacific/Auckland",
      smtpHost: "smtp.example.test", smtpUser: "events@example.test", smtpPass: "not-a-real-password",
      notificationEmail: "owner@example.test",
    } as any);
  });
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(dataUpdates).where(eq(dataUpdates.ownerId, OWNER));
    await db.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });

  it("sends nothing outside the hour", async () => {
    mail.sent.length = 0;
    const sunday = new Date(monday8.getTime() - 24 * 3_600_000);
    expect((await runWeeklyReports(sunday, { ownerIds: [OWNER] })).sent).toEqual([]);
    expect(mail.sent).toHaveLength(0);
  });

  it("a failed send is tried again; a sent one never twice, even after a restart", async () => {
    mail.sent.length = 0;
    mail.fail = true;
    expect((await runWeeklyReports(monday8, { ownerIds: [OWNER] })).sent).toEqual([]);
    const db = (await getDb())!;
    const row = async () => (await db.select().from(dataUpdates)
      .where(and(eq(dataUpdates.ownerId, OWNER), eq(dataUpdates.key, "weekly_report:2027-10-04"))))[0];
    expect((await row()).summary).toMatchObject({ state: "failed" });

    mail.fail = false;
    expect((await runWeeklyReports(new Date(monday8.getTime() + 15 * 60_000), { ownerIds: [OWNER] })).sent).toEqual([OWNER]);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toEqual(["owner@example.test"]);
    expect((await row()).summary).toMatchObject({ state: "sent" });

    // A redeploy later in the same hour: nothing in memory, the row says "sent".
    vi.resetModules();
    const again = await import("./enquiryReport");
    expect((await again.runWeeklyReports(new Date(monday8.getTime() + 30 * 60_000), { ownerIds: [OWNER] })).sent).toEqual([]);
    expect(mail.sent).toHaveLength(1);
  });

  it("two servers at once send it only once", async () => {
    mail.sent.length = 0;
    const nextMonday = new Date(monday8.getTime() + 7 * 24 * 3_600_000);
    const [a, b] = await Promise.all([
      runWeeklyReports(nextMonday, { ownerIds: [OWNER] }),
      runWeeklyReports(nextMonday, { ownerIds: [OWNER] }),
    ]);
    expect([...a.sent, ...b.sent]).toEqual([OWNER]);
    expect(mail.sent).toHaveLength(1);
  });
});
