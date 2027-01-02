/**
 * Mailbox passwords are stored sealed, never go to the browser, and every
 * sender opens them through one helper. Passwords saved as plain text before
 * still work and are sealed at the next save. The DB part is skipped without
 * DATABASE_URL and cleans up after itself.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { getDb } from "./db";
import { venueSettings } from "../drizzle/schema";
import {
  isSealedMailPassword, mailPassword, openMailPassword, resealedMailPassword, sealMailPassword, withoutMailPasswords,
} from "./mailPasswords";
import { venueInboxConfig } from "./inbox";
import { buildVenueMailer } from "./paymentsEmail";
import { seal } from "./nbi/secretBox";

const PLAIN = "abcd efgh ijkl mnop";

describe("mail password sealing", () => {
  it("seals and opens, bound to the venue and to which password it is", () => {
    const sealed = sealMailPassword(PLAIN, 41, "smtp");
    expect(sealed).not.toContain("abcd");
    expect(isSealedMailPassword(sealed)).toBe(true);
    expect(openMailPassword(sealed, 41, "smtp")).toBe(PLAIN);
    // Copied to another venue's row, or used as the other password: won't open.
    expect(openMailPassword(sealed, 42, "smtp")).toBeNull();
    expect(openMailPassword(sealed, 41, "imap")).toBeNull();
  });

  it("reads a password saved as plain text before sealing", () => {
    expect(isSealedMailPassword(PLAIN)).toBe(false);
    expect(openMailPassword(PLAIN, 41, "smtp")).toBe(PLAIN);
    expect(mailPassword({ ownerId: 41, smtpPass: PLAIN }, "smtp")).toBe(PLAIN);
    expect(mailPassword({ ownerId: 41, imapPass: null }, "imap")).toBeNull();
    expect(mailPassword(null, "smtp")).toBeNull();
  });

  it("re-seals plain text, and leaves a current sealed value alone", () => {
    const again = resealedMailPassword(PLAIN, 41, "imap");
    expect(isSealedMailPassword(again)).toBe(true);
    expect(openMailPassword(again, 41, "imap")).toBe(PLAIN);
    expect(resealedMailPassword(again, 41, "imap")).toBeNull();
    expect(resealedMailPassword(null, 41, "imap")).toBeNull();
  });

  it("the browser copy has no passwords, only whether each is saved", () => {
    const row = withoutMailPasswords({ ownerId: 41, name: "V", smtpPass: "x", imapPass: null });
    expect(row).toEqual({ ownerId: 41, name: "V", smtpPasswordSet: true, imapPasswordSet: false });
  });

  it("a password sealed under a key that has since changed shows as not saved", () => {
    const other = seal(PLAIN, "mail-password:smtp:owner:41", { jwtSecret: "a-different-secret-for-this-test" });
    const row = withoutMailPasswords({ ownerId: 41, smtpPass: other, imapPass: sealMailPassword(PLAIN, 41, "imap") });
    expect(row).toEqual({ ownerId: 41, smtpPasswordSet: false, imapPasswordSet: true });
  });

  it("the inbox poller opens a sealed IMAP password", () => {
    const cfg = venueInboxConfig({ ownerId: 41, imapHost: "imap.example.test", imapUser: "u@example.test", imapPass: sealMailPassword(PLAIN, 41, "imap") });
    expect(cfg.pass).toBe(PLAIN);
    expect(venueInboxConfig({ ownerId: 41, imapPass: PLAIN }).pass).toBe(PLAIN);
  });
});

const HAS_DB = !!process.env.DATABASE_URL;
const OWNER = 975000 + Math.floor(Math.random() * 9999);

function ctxFor(flags: Partial<Pick<TrpcContext, "isTeamMember" | "isStaff">> = {}): TrpcContext {
  return {
    user: {
      id: OWNER, openId: `mail-pass-${OWNER}`, email: "owner@example.test", name: "Owner",
      loginMethod: "local", role: "admin", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date(),
    } as NonNullable<TrpcContext["user"]>,
    isTeamMember: flags.isTeamMember ?? false,
    isStaff: flags.isStaff ?? false,
    actorName: null,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  } as TrpcContext;
}

describe.skipIf(!HAS_DB)("mail passwords in the database", () => {
  const owner = appRouter.createCaller(ctxFor());
  const stored = async () => {
    const [vs] = await (await getDb())!.select().from(venueSettings).where(eq(venueSettings.ownerId, OWNER));
    return vs;
  };

  beforeAll(async () => {
    // Saved before sealing: plain text in both columns.
    await (await getDb())!.insert(venueSettings).values({
      ownerId: OWNER, name: "Mail Password Venue", slug: `mail-pass-${OWNER}`,
      smtpHost: "smtp.example.test", smtpPort: 587, smtpUser: "events@example.test", smtpPass: "old-plain-smtp",
      imapHost: "imap.example.test", imapUser: "events@example.test", imapPass: "old-plain-imap",
    });
  });
  afterAll(async () => {
    await (await getDb())!.delete(venueSettings).where(eq(venueSettings.ownerId, OWNER));
  });

  it("a plain-text password saved before still sends", async () => {
    const mailer = await buildVenueMailer(OWNER);
    expect(mailer?.transporter.options.auth.pass).toBe("old-plain-smtp");
  });

  it("no venue read hands the password to the browser, for any login", async () => {
    for (const ctx of [ctxFor(), ctxFor({ isTeamMember: true }), ctxFor({ isStaff: true })]) {
      const caller = appRouter.createCaller(ctx);
      for (const out of [await caller.venue.getOwn().catch(() => null), await caller.venue.get({})]) {
        const json = JSON.stringify(out);
        expect(json).not.toContain("old-plain-smtp");
        expect(json).not.toContain("old-plain-imap");
      }
    }
    const own: any = await owner.venue.getOwn();
    expect(own.smtpPasswordSet).toBe(true);
    expect(own.imapPasswordSet).toBe(true);
  });

  it("any save re-seals the old plain-text passwords; a blank password keeps the saved one", async () => {
    const saved: any = await owner.venue.update({ tagline: "unrelated save", smtpPass: "" });
    expect(JSON.stringify(saved)).not.toContain("old-plain");
    expect(saved.smtpPasswordSet).toBe(true);
    const vs = await stored();
    expect(isSealedMailPassword(vs.smtpPass)).toBe(true);
    expect(isSealedMailPassword(vs.imapPass)).toBe(true);
    expect(openMailPassword(vs.smtpPass, OWNER, "smtp")).toBe("old-plain-smtp");
    expect(openMailPassword(vs.imapPass, OWNER, "imap")).toBe("old-plain-imap");
    expect((await buildVenueMailer(OWNER))?.transporter.options.auth.pass).toBe("old-plain-smtp");
  });

  it("a new password is stored sealed and used for sending", async () => {
    const saved: any = await owner.venue.update({ smtpPass: "brand-new-app-password" });
    expect(JSON.stringify(saved)).not.toContain("brand-new-app-password");
    const vs = await stored();
    expect(vs.smtpPass).not.toContain("brand-new");
    expect(openMailPassword(vs.smtpPass, OWNER, "smtp")).toBe("brand-new-app-password");
    expect((await buildVenueMailer(OWNER))?.transporter.options.auth.pass).toBe("brand-new-app-password");
    // Left blank on the next save: still the same password.
    await owner.venue.update({ smtpHost: "smtp.example.test" });
    expect(openMailPassword((await stored()).smtpPass, OWNER, "smtp")).toBe("brand-new-app-password");
  });

  it("the inbox 'same login as outgoing email' option uses the opened SMTP password", async () => {
    await owner.inbox.saveSettings({ enabled: true, host: "imap.example.test", port: 993, secure: true, user: "events@example.test", useSmtpPassword: true, folder: "INBOX" });
    const vs = await stored();
    expect(isSealedMailPassword(vs.imapPass)).toBe(true);
    expect(openMailPassword(vs.imapPass, OWNER, "imap")).toBe("brand-new-app-password");
  });
});
