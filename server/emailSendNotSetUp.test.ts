/**
 * email.send from a venue that hasn't set up its email account: a plain
 * PRECONDITION_FAILED the quick reply can show, not a 500 server error, and
 * nothing recorded as sent. DB-backed (skipped without DATABASE_URL);
 * nodemailer is stubbed and must not be reached.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const { transports } = vi.hoisted(() => ({ transports: [] as unknown[] }));
vi.mock("nodemailer", () => ({
  default: { createTransport: (opts: unknown) => { transports.push(opts); return { sendMail: async () => ({ messageId: "never" }) }; } },
}));

import { appRouter } from "./routers";
import { getDb } from "./db";
import { leadActivity, leads, venueSettings } from "../drizzle/schema";
import { EMAIL_NOT_SET_UP } from "@shared/emailDelivery";
import type { TrpcContext } from "./_core/context";

const hasDb = !!process.env.DATABASE_URL;
const OWNER = 972_000 + Math.floor(Math.random() * 9_000);

function caller() {
  const ctx: TrpcContext = {
    user: {
      id: OWNER, openId: `email-not-set-up-${OWNER}`, email: "owner@example.test", name: "Owner Example",
      loginMethod: "password", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as any,
    isTeamMember: false,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
  return appRouter.createCaller(ctx);
}

describe.skipIf(!hasDb)("email.send without an email account", () => {
  let leadId = 0;
  beforeAll(async () => {
    const db = (await getDb())!;
    await db.insert(venueSettings).values({ id: OWNER as any, ownerId: OWNER, name: "No Email Venue", slug: `no-email-${OWNER}` });
    const [lead] = await db.insert(leads).values({ ownerId: OWNER, firstName: "Sam", email: "sam@example.test", status: "contacted" }).returning();
    leadId = lead.id;
  });
  afterAll(async () => {
    const db = (await getDb())!;
    await db.delete(leadActivity).where(eq(leadActivity.ownerId, OWNER));
    await db.delete(leads).where(eq(leads.ownerId, OWNER));
    await db.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });

  it("says email isn't set up, as a precondition, and sends nothing", async () => {
    await expect(caller().email.send({ to: "sam@example.test", subject: "Hello", body: "Hi Sam", leadId }))
      .rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: EMAIL_NOT_SET_UP });
    expect(transports).toHaveLength(0);
    const db = (await getDb())!;
    const activity = await db.select().from(leadActivity).where(eq(leadActivity.leadId, leadId));
    expect(activity.filter(a => a.type === "email")).toHaveLength(0);
  });
});
