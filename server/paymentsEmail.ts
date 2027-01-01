/**
 * Shared helpers for the owner-triggered client payment emails (deposit
 * requests and payment receipts). Mirrors the SMTP setup used by the proposal
 * send so all client email goes out the same way (venue's own SMTP, never a
 * shared sender).
 */
// Imported once, up front: buildVenueMailer runs for several emails at once
// (an enquiry's venue email and auto-reply), and a module loaded on each
// call is not reliably the same stand-in that tests put in its place.
import nodemailer from "nodemailer";
import { smtpTls } from "./smtpTls";
import { publicBaseUrl } from "./publicUrl";
import { SMTP_TIMEOUTS } from "@shared/emailDelivery";
import { mailPassword } from "./mailPasswords";

/** The app's public base URL, for building client-facing links. */
export function appBaseUrl(): string {
  return publicBaseUrl();
}

/**
 * Build a nodemailer transporter from the owner's venue SMTP settings, or null
 * when SMTP isn't configured (so callers can report "not configured" instead of
 * throwing). Also returns the from name/email and the venue row.
 */
export async function buildVenueMailer(ownerId: number): Promise<
  | { transporter: any; fromName: string; fromEmail: string; venue: any }
  | null
> {
  const { getDb } = await import("./db");
  const { venueSettings } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return null;
  const [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ownerId)).limit(1);
  const smtpPass = mailPassword(vs, "smtp");
  if (!vs?.smtpHost || !vs?.smtpUser || !smtpPass) return null;
  const transporter = nodemailer.createTransport({
    host: vs.smtpHost,
    port: vs.smtpPort ?? 587,
    secure: (vs.smtpSecure ?? 0) === 1 || (vs.smtpPort ?? 587) === 465,
    auth: { user: vs.smtpUser, pass: smtpPass },
    tls: smtpTls(),
    // Short timeouts: a mail server that doesn't answer fails in seconds
    // (and is retried where the caller retries), instead of minutes.
    ...SMTP_TIMEOUTS,
  });
  // `||` not `??`: a cleared Settings field saves as "", which used to send
  // under a blank display name (inboxes then show the mailbox owner's name).
  const fromName = (vs.smtpFromName?.trim() || vs.name?.trim() || "VenueFlowHQ") as string;
  const fromEmail = (vs.smtpFromEmail?.trim() || vs.smtpUser) as string;
  // Server only: the row as stored (inboxConnected reads imapPass).
  return { transporter, fromName, fromEmail, venue: vs };
}

export const fmtNzd = (n: number): string =>
  `$${Number(n ?? 0).toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Find a live client-portal link for a booking, if one exists (for "track your
 *  balance" links in the emails). Does not create one. */
export async function findPortalUrl(ownerId: number, bookingId: number): Promise<string | null> {
  const { getDb } = await import("./db");
  const { clientPortalTokens } = await import("../drizzle/schema");
  const { eq, and, desc } = await import("drizzle-orm");
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select({ token: clientPortalTokens.token })
    .from(clientPortalTokens)
    .where(and(eq(clientPortalTokens.ownerId, ownerId), eq(clientPortalTokens.bookingId, bookingId)))
    .orderBy(desc(clientPortalTokens.createdAt))
    .limit(1);
  const base = appBaseUrl();
  return row?.token && base ? `${base}/portal/${row.token}` : null;
}
