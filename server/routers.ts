import { withKeyedLock } from "./keyedLock";
import { nanoid } from "nanoid";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { enforceRateLimit, getRequestIp } from "./_core/rateLimit";
import { eventFormatLabel, budgetRangeLabel } from "@shared/formFields";
import { PARTIAL_LEAD_NOTE } from "@shared/leadConstants";
import { fitFnbItems } from "@shared/fnbFit";
import { smtpTls } from "./smtpTls";
import { leadAccessToken, isValidLeadAccessToken } from "./leadToken";
import { publicBaseUrl } from "./publicUrl";
import { followUpsRouter } from "./followUpsRouter";
import { advanceAfterReply, recordVenueReply, replyFields } from "./venueReply";
import { inboxRouter } from "./inboxRouter";
import { zonedDayBoundUtc } from "@shared/tz";
import { isProposalLocked, proposalLockedMessage, proposalMoney } from "@shared/proposalTotals";
import { proposalPhotosRouter } from "./proposalPhotos";
import { LOST_REASON_KEYS, lostReasonLabel } from "@shared/lostReasons";
import { venueUpdateErrors } from "@shared/settingsValidation";
import { normaliseTaskPriority } from "@shared/taskFields";
import { CHECKLIST_ITEM_MAX_CHARS, EVENT_CHECKLIST_CATEGORIES } from "@shared/eventChecklistEdit";
import { publicVenue } from "./publicVenue";

// Fields on venueSettings that MUST NOT leak through any publicProcedure.
// SMTP creds, NBI keys + webhook secret, notification email, internal name,
// emailSignature*, autoCancelTentative, automatedTaskRules are owner-only.
const VENUE_SECRET_FIELDS = [
  "smtpHost", "smtpPort", "smtpUser", "smtpPass", "smtpFromName", "smtpFromEmail", "smtpSecure",
  "imapEnabled", "imapHost", "imapPort", "imapSecure", "imapUser", "imapPass", "imapFolder",
  "imapLastUid", "imapUidValidity", "imapLastCheckedAt", "imapLastError",
  "notificationEmail", "internalName",
  "nbiApiKey", "nbiVenueId", "nbiAccountId", "nbiServiceId", "nbiSectionId", "nbiSyncEnabled", "nbiWebhookSecret", "nbiServiceMappings",
  "automatedTaskRules", "emailSignature", "emailSignatureLogo", "emailSignatures", "autoCancelTentative",
  "alertEmailsEnabled", "alertEmailKinds", "replyOverdueEnabled", "replyOverdueHours", "followUpSequences",
  "defaultHoldDays", "holdClientReminderEnabled",
] as const;
// Anything a visitor without this venue's login gets is the allow-list in
// server/publicVenue.ts, never "the row minus these".
import {
  getVenueSettings, upsertVenueSettings,
  getEventSpaces, createEventSpace,
  getContacts, getContactById, createContact,
  getLeads, getLeadById, createLead, completePartialLead, updateLeadStatus, updateLead, markLeadLost,
  getLeadActivity, addLeadActivity,
  getProposals, getProposalById, getProposalByToken, getProposalsByLead, createProposal, updateProposal,
  getBookings, getBookingsByMonth, createBooking,
  EVENT_DATE_REQUIRED, cancelledBookingForLead, restoreClashQuery, restoreCancelledBooking,
  getDashboardStats,
  syncDepositPaidFlag, adoptRecordedDepositAmount,
} from "./db";
import { DEFAULT_VENUE_TZ, formatEventDate } from "@shared/eventDate";
import { cleanLandingPage, parseAdClickAt } from "@shared/adAttribution";

/**
 * Format a stored event timestamp into the venue's local date + time strings
 * suitable for sending to NowBookIt. NowBookIt expects naive local time, but
 * Postgres stores UTC, so we convert via Intl with the venue's timezone.
 */
function formatVenueDateTime(eventDate: Date | string, timeZone: string = "Pacific/Auckland"): { dateStr: string; timeStr: string } {
  const d = eventDate instanceof Date ? eventDate : new Date(eventDate);
  // en-CA gives YYYY-MM-DD; en-GB hour12:false gives HH:MM
  const dateStr = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const timeStr = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  return { dateStr, timeStr };
}

/** A proposal's expiry date ("YYYY-MM-DD") runs to the end of that NZ day; a
 *  full timestamp is used as given. */
function proposalExpiryInstant(value: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    // Start of the next NZ day, less 1 ms (the "end" bound drifts by up to a second).
    const [y, m, d] = value.split("-").map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    return new Date(zonedDayBoundUtc(next, "Pacific/Auckland", "start").getTime() - 1);
  }
  return new Date(value);
}

// A date string that must actually parse. Without this, "2026-13-45" (or any
// typed-in garbage) reached `new Date(...)`, became Invalid Date and surfaced
// as a 500 "Invalid time value" — on the public enquiry form that meant the
// visitor's enquiry was lost instead of getting a clear message.
const validDateString = z
  .string()
  .max(40)
  .refine((v) => v === "" || !Number.isNaN(new Date(v).getTime()), {
    message: "Please enter a valid date",
  });

// Anti-spam for the public lead-form endpoints: 5 writes / 10 min per (IP,
// ownerId), shared by leads.submit AND leads.startCapture — a bot hammering
// startCapture without ever calling submit still burns the same budget,
// rather than getting a second, unlimited quota. One write is not counted:
// the one submit that completes the caller's own still-partial lead (its
// leadToken verifies, same email, and it wins the atomic claim in
// leads.submit). That is the second half of one enquiry whose first half,
// startCapture, already counted — and it inserts nothing — so three people
// on one office connection no longer have the third refused at SUBMIT, while
// rows created per bucket stay capped at 5, and each counted startCapture
// buys at most one uncounted completion. Skipped under
// `NODE_ENV=test` because the vitest suite calls these many times from the
// same (unknown IP, ownerId 1) bucket.
async function enforceLeadRateLimit(ctx: any, ownerId: number) {
  const { getRequestIp } = await import('./_core/rateLimit');
  const ip = getRequestIp(ctx?.req);
  const key = `${ip}::${ownerId}`;
  const now = Date.now();
  const WINDOW_MS = 10 * 60 * 1000;
  const MAX = 5;
  const g: any = globalThis as any;
  if (!g.__leadSubmitRate) g.__leadSubmitRate = new Map<string, { count: number; resetAt: number }>();
  const bucket: Map<string, { count: number; resetAt: number }> = g.__leadSubmitRate;
  if (process.env.NODE_ENV === 'test') return;
  // Lazy prune: every ~100 writes, sweep expired entries; also enforce a hard
  // cap so a flood of unique IPs can't grow the map without bound.
  if (bucket.size > 5000) {
    for (const [k, v] of bucket) { if (v.resetAt < now) bucket.delete(k); }
    if (bucket.size > 10000) {
      // Hard cap: drop oldest-resetting entries to keep memory bounded.
      const sorted = [...bucket.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt);
      for (let i = 0; i < sorted.length - 5000; i++) bucket.delete(sorted[i][0]);
    }
  }
  const entry = bucket.get(key);
  if (!entry || entry.resetAt < now) {
    bucket.set(key, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    entry.count += 1;
    if (entry.count > MAX) {
      throw new Error("Too many submissions from your connection just now — please try again in a few minutes, or email the venue directly and we'll pick it up from there.");
    }
  }
}


export const appRouter = router({
  system: systemRouter,
  inbox: inboxRouter,

  auth: router({
    me: publicProcedure.query(opts => ({
      // Never send the password hash to the browser (it used to ride along in
      // the full user row — to team-link and staff sessions too).
      user: opts.ctx.user ? { ...opts.ctx.user, passwordHash: undefined } : opts.ctx.user,
      isTeamMember: opts.ctx.isTeamMember,
      isStaff: opts.ctx.isStaff,
    })),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  // ─── Venue Settings ────────────────────────────────────────────────────────
  venue: router({
    get: publicProcedure
      .input(z.object({ ownerId: z.number().optional() }))
      .query(async ({ input, ctx }) => {
        const id = input.ownerId ?? ctx.user?.id;
        if (!id) return null;
        const vs = await getVenueSettings(id);
        if (!vs) return null;
        // For unauthenticated callers, strip every sensitive field. Even authenticated
        // callers don't need these on this endpoint — there is a protected `getOwn`.
        // Since this endpoint takes an arbitrary ownerId, a stranger can fetch
        // any venue's row. For non-self callers, null out every sensitive /
        // internal field before returning (keeps the response shape so the
        // owner's own settings page — which reads the full object as "self" —
        // still type-checks). staffEmails is PII and was previously exposed.
        // Only the real venue owner login receives the full row with secrets.
        // Two cases must be stripped:
        //  - a stranger fetching an arbitrary ownerId (not self), and
        //  - a STAFF/TEAM-LINK session, which runs under the owner's id (so it
        //    looks like "self") but must never be handed stored SMTP/NBI
        //    credentials or internal config.
        // Anyone else gets only the public allow-list (server/publicVenue.ts),
        // the same as the public enquiry form and proposal page; the venue's
        // own team and staff logins get the row minus VENUE_SECRET_FIELDS.
        const isRealOwner = ctx.user?.id === id && !ctx.isTeamMember && !ctx.isStaff;
        if (isRealOwner) return vs;
        // Someone else's venue (no login, or another venue's login): only what
        // the public enquiry form shows (server/publicVenue.ts). Every other key
        // is there but null, so the response keeps its shape.
        if (ctx.user?.id !== id) {
          const blank: any = Object.fromEntries(Object.keys(vs).map(k => [k, null]));
          return { ...blank, ...publicVenue(vs) };
        }
        // This venue's own team and staff logins: everything but the stored
        // credentials, internal config and the staff email list.
        const safe: any = { ...vs };
        for (const k of VENUE_SECRET_FIELDS) safe[k] = null;
        safe.staffEmails = null; // PII — not needed by non-owner callers
        return safe;
      }),

    update: protectedProcedure
      .input(z.object({
        name: z.string().optional(),
        slug: z.string().optional(),
        tagline: z.string().optional(),
        description: z.string().optional(),
        address: z.string().optional(),
        city: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
        website: z.string().optional(),
        leadFormTitle: z.string().optional(),
        leadFormSubtitle: z.string().optional(),
        depositPercent: z.coerce.number().optional(),
        currency: z.string().optional(),
        smtpHost: z.string().optional(),
        smtpPort: z.number().optional(),
        smtpUser: z.string().optional(),
        smtpPass: z.string().optional(),
        smtpFromName: z.string().optional(),
        smtpFromEmail: z.string().optional(),
        smtpSecure: z.number().optional(),
        // New venue details fields
        internalName: z.string().optional(),
        notificationEmail: z.string().optional(),
        addressLine1: z.string().optional(),
        addressLine2: z.string().optional(),
        suburb: z.string().optional(),
        state: z.string().optional(),
        postcode: z.string().optional(),
        country: z.string().optional(),
        timezone: z.string().optional(),
        eventTimeStart: z.string().optional(),
        eventTimeEnd: z.string().optional(),
        minGroupSize: z.number().optional(),
        autoCancelTentative: z.number().optional(),
        defaultHoldDays: z.coerce.number().int().min(1).max(90).optional(),
        holdClientReminderEnabled: z.coerce.number().optional(),
        // Show money on the anonymous staff/shift portal links (0/1, default 0).
        staffPortalShowMoney: z.coerce.number().optional(),
        // Venue profile fields
        bannerImageUrl: z.string().optional(),
        venueType: z.string().optional(),
        priceCategory: z.string().optional(),
        aboutVenue: z.string().optional(),
        minEventDuration: z.string().optional(),
        maxEventDuration: z.string().optional(),
        minLeadTime: z.string().optional(),
        maxLeadTime: z.string().optional(),
        bufferTime: z.string().optional(),
        operatingHours: z.string().optional(),
        primaryColor: z.string().optional(),
        themeKey: z.string().optional(),
        brandAccentColor: z.string().optional(),
        brandFontKey: z.string().optional(),
        logoUrl: z.string().optional(),
        coverImageUrl: z.string().optional(),
        customStatuses: z.string().optional(),
        customDietaryOptions: z.string().optional(),
        customSetupTemplates: z.string().optional(),
        automatedTaskRules: z.string().optional(),
        formFont: z.string().optional(),
        formGalleryImages: z.string().optional(),
        customFormFields: z.string().optional(),
        logoScale: z.coerce.number().optional(),
        galleryPhotoHeight: z.coerce.number().optional(),
        formPageBg: z.string().optional(),
        formPageBgImage: z.string().optional(),
        formCardBg: z.string().optional(),
        formButtonColor: z.string().optional(),
        formSuccessMessage: z.string().optional(),
        enquiryAutoReplyEnabled: z.coerce.number().optional(),
        enquiryAutoReplyMessage: z.string().optional(),
        proposalAcceptEmailEnabled: z.coerce.number().optional(),
        // Per-venue custom proposal template (Settings → Brand Pack). Capped so
        // a pasted document can't bloat the row; sanitised at render time.
        proposalTemplateHtml: z.string().max(200000).optional(),
        proposalTemplateEnabled: z.coerce.number().int().min(0).max(1).optional(),
        // Enquiry form: availability on the date picker + walkthrough booking.
        showAvailabilityOnForm: z.coerce.number().int().min(0).max(1).optional(),
        walkthroughEnabled: z.coerce.number().int().min(0).max(1).optional(),
        // Stored as "2,3,4". The venue details form holds the days as a list
        // and sends the whole form, so take either shape — a list made every
        // "Save venue details" fail.
        walkthroughDays: z.union([
          z.string().regex(/^([0-6](,[0-6])*)?$/),
          z.array(z.number().int().min(0).max(6)),
        ]).transform(v => Array.isArray(v) ? Array.from(new Set(v)).sort().join(',') : v).optional(),
        walkthroughStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
        walkthroughEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
        walkthroughSlotMinutes: z.coerce.number().int().min(10).max(240).optional(),
        walkthroughDaysAhead: z.coerce.number().int().min(1).max(90).optional(),
        nbiApiKey: z.string().optional(),
        nbiVenueId: z.string().optional(),
        nbiAccountId: z.string().optional(),
        nbiServiceId: z.string().optional(),
        nbiSectionId: z.string().optional(),
        nbiSyncEnabled: z.number().optional(),
        nbiServiceMappings: z.string().optional(),
        emailSignature: z.string().optional(),
        emailSignatureLogo: z.string().optional(),
        emailSignatures: z.array(z.object({
          id: z.string(),
          label: z.string(),
          fromName: z.string(),
          replyTo: z.string().optional(),
          signature: z.string().optional(),
          signatureLogo: z.string().optional(),
          title: z.string().optional(),
          // Headshot data URL. Bounded so a stray large upload can't bloat the
          // settings row (a reasonable round photo is well under this).
          photo: z.string().max(3_000_000).optional(),
        })).optional(),
        customCourses: z.string().optional(),
        shiftSections: z.string().optional(),
        paymentInstructions: z.string().optional(),
        beoPrintHide: z.string().max(500).optional(),
        staffBriefingSubject: z.string().optional(),
        staffBriefingBody: z.string().optional(),
      }).superRefine((input, zctx) => {
        // Settings pages check these at the field; refuse them here too, so no
        // save path can store an empty venue name or a malformed address.
        for (const [key, message] of Object.entries(venueUpdateErrors(input))) {
          zctx.addIssue({ code: "custom", path: [key], message });
        }
      }))
      .mutation(async ({ input, ctx }) => {
        const data: Record<string, any> = { ...input };
        if (input.depositPercent !== undefined) data.depositPercent = input.depositPercent.toString();
        // Normalise the embed slug to a URL-safe form and keep it unique across
        // venues, so every venue owns a stable /enquire/<slug> URL that names it.
        if (typeof input.slug === "string") {
          const base = input.slug
            .toLowerCase().trim()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 60) || "venue";
          let unique = base;
          const { getDb } = await import("./db");
          const { venueSettings } = await import("../drizzle/schema");
          const { eq } = await import("drizzle-orm");
          const db = await getDb();
          if (db) {
            for (let n = 2; n < 1000; n++) {
              const clash = await db
                .select({ ownerId: venueSettings.ownerId })
                .from(venueSettings)
                .where(eq(venueSettings.slug, unique))
                .limit(1);
              if (!clash[0] || clash[0].ownerId === ctx.user.id) break;
              unique = `${base}-${n}`;
            }
          }
          data.slug = unique;
        }
        const saved = await upsertVenueSettings(ctx.user.id, data);
        // A new "before the event" rule should cover events already booked
        // now, not at the next hourly sweep.
        if (input.automatedTaskRules !== undefined) {
          const { sweepDaysBeforeEvent } = await import('./automatedTasks');
          await sweepDaysBeforeEvent(ctx.user.id);
        }
        return saved;
      }),
    getOwn: protectedProcedure.query(async ({ ctx }) => {
      const vs = await getVenueSettings(ctx.user.id);
      // A staff login runs under the owner's id but must never be handed the
      // mail, inbox or booking-system credentials. Removed (not nulled) so
      // nothing the staff screens read changes shape.
      if (vs && ctx.isStaff) {
        const safe: any = { ...vs };
        for (const k of ["smtpPass", "imapPass", "nbiApiKey", "nbiWebhookSecret"]) delete safe[k];
        return safe as typeof vs;
      }
      return vs;
    }),

    // Mark the one-screen welcome intro as seen for this account, so it only
    // ever shows once (stored per account, not per browser).
    dismissWelcome: protectedProcedure.mutation(async ({ ctx }) => {
      await upsertVenueSettings(ctx.user.id, { welcomeSeenAt: new Date() } as any);
      return { success: true };
    }),

    upsert: protectedProcedure
      .input(z.object({
        name: z.string().optional(),
        slug: z.string().optional(),
        tagline: z.string().optional(),
        description: z.string().optional(),
        address: z.string().optional(),
        city: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
        website: z.string().optional(),
        leadFormTitle: z.string().optional(),
        leadFormSubtitle: z.string().optional(),
        depositPercent: z.coerce.number().optional(),
        smtpHost: z.string().optional(),
        smtpPort: z.number().optional(),
        smtpUser: z.string().optional(),
        smtpPass: z.string().optional(),
        smtpFromName: z.string().optional(),
        smtpFromEmail: z.string().optional(),
        smtpSecure: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const data: Record<string, any> = { ...input };
        if (input.depositPercent !== undefined) data.depositPercent = input.depositPercent.toString();
        return upsertVenueSettings(ctx.user.id, data);
      }),

    getBySlug: publicProcedure
      .input(z.object({ slug: z.string() }))
      .query(async ({ input }) => {
        // Find venue by slug for the public lead form. Anything reachable here
        // is visible to the entire internet, so only the allow-listed fields
        // go back (server/publicVenue.ts).
        const { getDb } = await import("./db");
        const { venueSettings } = await import("../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) return null;
        const result = await db.select().from(venueSettings).where(eq(venueSettings.slug, input.slug)).limit(1);
        return result[0] ? publicVenue(result[0]) : null;
      }),
    getDefault: publicProcedure.query(async () => {
      // Returns the first venue (single-venue system) for use on /enquire without a slug
      const { getDb } = await import("./db");
      const { venueSettings } = await import("../drizzle/schema");
      const db = await getDb();
      if (!db) return null;
      const result = await db.select().from(venueSettings).limit(1);
      return result[0] ? publicVenue(result[0]) : null;
    }),

    testEmail: protectedProcedure
      .input(z.object({ toEmail: z.string().email() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { venueSettings } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('Database unavailable');
        const [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        if (!vs?.smtpHost || !vs?.smtpUser || !vs?.smtpPass) {
          throw new Error('SMTP not configured. Please fill in Host, Username, and Password first.');
        }
        const nodemailer = await import('nodemailer');
        const port = vs.smtpPort ?? 587;
        const secure = (vs.smtpSecure ?? 0) === 1 || port === 465;
        const transporter = nodemailer.default.createTransport({
          host: vs.smtpHost, port, secure,
          auth: { user: vs.smtpUser, pass: vs.smtpPass },
          tls: smtpTls(),
        } as any);
        await transporter.verify();
        await transporter.sendMail({
          from: `"${vs.smtpFromName ?? vs.name ?? 'VenueFlowHQ'}" <${vs.smtpFromEmail ?? vs.smtpUser}>`,
          to: input.toEmail,
          subject: 'VenueFlowHQ — Test Email',
          html: `<div style="font-family:sans-serif;max-width:500px"><div style="background:#6b98e7;color:#fff;padding:20px 24px;border-radius:8px 8px 0 0"><div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;opacity:0.8">VenueFlowHQ</div><div style="font-size:20px;font-weight:bold;margin-top:4px">Test Email</div></div><div style="background:#fff;border:1px solid #e5e7eb;border-top:none;padding:20px 24px;border-radius:0 0 8px 8px"><p style="font-size:15px">Your email notifications are working correctly.</p><p style="font-size:13px;color:#6b7280">This test was sent from <strong>${vs.smtpHost}</strong>. New enquiry notifications will be delivered to <strong>${vs.notificationEmail ?? input.toEmail}</strong>.</p></div></div>`,
          text: 'Your VenueFlowHQ email notifications are working correctly.',
        });
        return { success: true };
      }),

    verifyNbi: protectedProcedure
      .input(z.object({ accountId: z.string(), venueId: z.string() }))
      .mutation(async ({ input }) => {
        const { verifyNbiCredentials } = await import('./nowbookit');
        return verifyNbiCredentials({ accountId: input.accountId, venueId: input.venueId });
      }),

    listNbiServices: protectedProcedure
      .input(z.object({ accountId: z.string(), venueId: z.string(), date: z.string().optional() }))
      .query(async ({ input }) => {
        const { listNbiServices } = await import('./nowbookit');
        return listNbiServices({ accountId: input.accountId, venueId: input.venueId }, input.date);
      }),

    /**
     * Returns the inbound webhook URL the user should paste into NowBookIt's
     * Bookings Webhook Url field. Generates the per-venue secret on first call.
     */
    getNbiWebhookUrl: protectedProcedure.query(async ({ ctx }) => {
      // The NBI webhook secret is an integration credential — only the owner
      // (or a full-access login) manages integrations, never a team manager.
      { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
      const { getDb } = await import('./db');
      const { venueSettings } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) throw new Error('DB not available');
      let [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
      if (!vs) return { url: null, secret: null };
      let secret = vs.nbiWebhookSecret;
      if (!secret) {
        const { randomBytes } = await import('crypto');
        secret = randomBytes(24).toString('hex');
        await db.update(venueSettings).set({ nbiWebhookSecret: secret }).where(eq(venueSettings.id, vs.id));
      }
      return { url: `${publicBaseUrl()}/api/webhook/nowbookit/${secret}`, secret };
    }),

    /** Rotate the webhook secret — invalidates any URL pasted into NBI before. */
    regenerateNbiWebhookSecret: protectedProcedure.mutation(async ({ ctx }) => {
      { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
      const { getDb } = await import('./db');
      const { venueSettings } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) throw new Error('DB not available');
      const { randomBytes } = await import('crypto');
      const secret = randomBytes(24).toString('hex');
      await db.update(venueSettings).set({ nbiWebhookSecret: secret }).where(eq(venueSettings.ownerId, ctx.user.id));
      return { url: `${publicBaseUrl()}/api/webhook/nowbookit/${secret}`, secret };
    }),
  }),

  // ─── Event Spaces ──────────────────────────────────────────────────────────
  spaces: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      return getEventSpaces(ctx.user.id);
    }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import("./db");
        const { eventSpaces } = await import("../drizzle/schema");
        const { eq, and } = await import("drizzle-orm");
        const db = await getDb();
        if (!db) return;
        await db.delete(eventSpaces).where(and(eq(eventSpaces.id, input.id), eq(eventSpaces.ownerId, ctx.user.id)));
      }),

    create: protectedProcedure
      .input(z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        minCapacity: z.number().optional(),
        maxCapacity: z.number().optional(),
        minSpend: z.number().optional(),
        // Enquiry-form price guidance (shown only when showPricingOnForm).
        minSpendWeekend: z.number().min(0).optional(),
        packagesFromPp: z.number().min(0).optional(),
        showPricingOnForm: z.boolean().optional(),
        // Custom calendar colour, #RRGGBB. Omitted = automatic from the name.
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        return createEventSpace({ ownerId: ctx.user.id, ...input });
      }),
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).optional(),
        description: z.string().optional().nullable(),
        minCapacity: z.number().optional().nullable(),
        maxCapacity: z.number().optional().nullable(),
        minSpend: z.number().optional().nullable(),
        minSpendWeekend: z.number().min(0).optional().nullable(),
        packagesFromPp: z.number().min(0).optional().nullable(),
        showPricingOnForm: z.boolean().optional(),
        // Custom calendar colour, #RRGGBB; null clears it back to automatic.
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { eventSpaces } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return;
        const { id, ...fields } = input;
        // Decimal columns take strings; null clears.
        for (const k of ['minSpendWeekend', 'packagesFromPp'] as const) {
          if (fields[k] != null) (fields as any)[k] = String(fields[k]);
        }
        await db.update(eventSpaces).set(fields as any).where(and(eq(eventSpaces.id, id), eq(eventSpaces.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Contacts ──────────────────────────────────────────────────────────────
  contacts: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      return getContacts(ctx.user.id);
    }),

    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input, ctx }) => {
        return getContactById(input.id, ctx.user.id);
      }),

    create: protectedProcedure
      .input(z.object({
        firstName: z.string().min(1),
        lastName: z.string().optional(),
        email: z.string().email(),
        phone: z.string().optional(),
        company: z.string().optional(),
        notes: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        return createContact({ ownerId: ctx.user.id, ...input });
      }),
  }),

  // ─── Leads ─────────────────────────────────────────────────────────────────
  leads: router({
    create: protectedProcedure
      .input(z.object({
        firstName: z.string().min(1),
        lastName: z.string().optional(),
        email: z.string().email().optional().or(z.literal('')),
        phone: z.string().optional(),
        company: z.string().optional(),
        eventType: z.string().optional(),
        eventDate: validDateString.optional(),
        guestCount: z.number().optional(),
        budget: z.number().optional(),
        message: z.string().optional(),
        status: z.string().optional(),
        source: z.string().optional(),
        spaceName: z.string().optional(),
        // The user has seen the date-clash warning and chosen to go ahead.
        allowClash: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        // Rule: every event must have a space selected. If this lead is being
        // created already in a booked-like state, a space is required (since a
        // booking row will be auto-created downstream).
        const incomingStatus = input.status ?? "new";
        if (['booked', 'confirmed', 'tentative', 'finished'].includes(incomingStatus) && !input.spaceName?.trim()) {
          throw new Error('Please select an event space before saving this event.');
        }
        // Double-booking guard: a new event created straight into a booked or
        // held state must not silently land on a taken date/space.
        if (['booked', 'confirmed', 'tentative'].includes(incomingStatus) && input.eventDate) {
          const { findClashes, assertNoClashes } = await import('./availability');
          assertNoClashes(await findClashes(ctx.user.id, { start: new Date(input.eventDate), spaceName: input.spaceName }), input.allowClash);
        }
        const { findContactIdFor } = await import('./leadRetention');
        const created = await createLead({
          ownerId: ctx.user.id,
          contactId: await findContactIdFor(ctx.user.id, input.email, input.phone),
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email || '',
          phone: input.phone,
          company: input.company,
          eventType: input.eventType,
          eventDate: input.eventDate ? new Date(input.eventDate) : undefined,
          guestCount: input.guestCount,
          budget: input.budget?.toString() as any,
          message: input.message,
          source: input.source?.trim() || "manual",
          status: incomingStatus,
          spaceName: input.spaceName?.trim() || undefined,
        });
        if (created && incomingStatus === 'tentative') {
          const { startHoldFromStatusChange } = await import('./holds');
          await startHoldFromStatusChange(ctx.user.id, { ...created, status: 'contacted' });
        }
        if (created && !['booked', 'confirmed', 'finished'].includes(incomingStatus)) {
          const { fireTaskRules } = await import('./automatedTasks');
          await fireTaskRules(ctx.user.id, { trigger: 'on_enquiry_received', leadId: created.id });
        }
        return created;
      }),

    list: protectedProcedure
      .input(z.object({ status: z.string().optional() }))
      .query(async ({ input, ctx }) => {
        const rows = await getLeads(ctx.user.id, input.status);
        // Returning-client / possible-duplicate flags, computed on read from
        // the owner's leads + bookings (one extra query) so they're always
        // current and need no stored state.
        const { clientFlagsForOwner } = await import('./leadRetention');
        const flags = await clientFlagsForOwner(ctx.user.id, input.status ? undefined : rows);
        return rows.map(l => ({ ...l, clientFlag: flags.get(l.id) ?? null }));
      }),

    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input, ctx }) => {
        return getLeadById(input.id, ctx.user.id);
      }),

    // Public: autosaves a lead the moment the embed wizard's contact-details
    // step is complete — before the visitor has answered anything about the
    // event itself. Cold-traffic ad clicks bail on multi-step forms; without
    // this, someone who types their name and email then abandons the event
    // questions leaves no trace at all. leads.submit later completes this
    // same row (by id) instead of inserting a second one.
    startCapture: publicProcedure
      .input(z.object({
        ownerId: z.number(),
        firstName: z.string().trim().min(1).max(100),
        lastName: z.string().max(100).optional(),
        email: z.string().trim().email().max(254),
        phone: z.string().max(40).optional(),
        company: z.string().max(200).optional(),
        gclid: z.string().max(255).optional(),
        gbraid: z.string().max(255).optional(),
        wbraid: z.string().max(255).optional(),
        fbclid: z.string().max(255).optional(),
        landingPage: z.string().max(2000).optional(),
        adClickAt: z.string().max(40).optional(),
        utmSource: z.string().max(255).optional(),
        utmMedium: z.string().max(255).optional(),
        utmCampaign: z.string().max(255).optional(),
        utmTerm: z.string().max(255).optional(),
        utmContent: z.string().max(255).optional(),
        // Spam checks: a hidden field only bots fill in, and the signed
        // "form opened at" token from leads.formConfig.
        hp: z.string().max(500).optional(),
        formToken: z.string().max(80).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        await enforceLeadRateLimit(ctx, input.ownerId);
        const { isBotSubmission } = await import('./enquiryForm');
        // A bot gets a convincing "saved" and nothing is stored.
        if (isBotSubmission(input.ownerId, input.hp, input.formToken)) return { leadId: 0, leadToken: "" };
        const { findContactIdFor } = await import('./leadRetention');
        const lead = await createLead({
          ownerId: input.ownerId,
          contactId: await findContactIdFor(input.ownerId, input.email, input.phone),
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          phone: input.phone,
          company: input.company,
          status: "new",
          source: "lead_form",
          internalNotes: PARTIAL_LEAD_NOTE,
          gclid: input.gclid,
          gbraid: input.gbraid,
          wbraid: input.wbraid,
          landingPage: cleanLandingPage(input.landingPage),
          adClickAt: parseAdClickAt(input.adClickAt),
          fbclid: input.fbclid,
          utmSource: input.utmSource,
          utmMedium: input.utmMedium,
          utmCampaign: input.utmCampaign,
          utmTerm: input.utmTerm,
          utmContent: input.utmContent,
        });
        if (!lead) throw new Error("Could not save — please try again.");
        return { leadId: lead.id, leadToken: leadAccessToken(input.ownerId, lead.id) };
      }),

    // Public: submit from lead form. Rate-limited per (IP, ownerId) to prevent
    // spam/abuse since this endpoint is public and accepts ownerId from the client.
    submit: publicProcedure
      .input(z.object({
        ownerId: z.number(),
        // Set when step 1's startCapture already created this lead — this
        // completes that same row instead of inserting a second one. Absent
        // (or the row no longer exists) falls back to a normal insert, so a
        // submission is never lost over a failed or skipped autosave.
        leadId: z.number().optional(),
        // startCapture's proof that this visitor created leadId. Without a
        // valid one, leadId is ignored and a fresh lead is inserted — ids are
        // sequential, so an id alone would let anyone overwrite any enquiry.
        leadToken: z.string().max(64).optional(),
        firstName: z.string().trim().min(1).max(100),
        lastName: z.string().max(100).optional(),
        email: z.string().trim().email().max(254),
        phone: z.string().max(40).optional(),
        company: z.string().max(200).optional(),
        eventType: z.string().max(100).optional(),
        eventDate: validDateString.optional(),
        // The enquirer explicitly chose "no date yet" — kept as its own flag
        // so the board can say "Date TBC" instead of a blank.
        dateFlexible: z.boolean().optional(),
        guestCount: z.number().int().min(0).max(100000).optional(),
        // Qualifying answers: service format and a budget bracket.
        eventFormat: z.enum(['seated', 'cocktail', 'both']).optional(),
        budgetRange: z.enum(['under_5k', '5_10k', '10_20k', '20k_plus']).optional(),
        budget: z.number().min(0).max(10_000_000).optional(),
        // Event-type-specific follow-up answer (e.g. ceremony/AV/format) and,
        // for corporate enquiries only, where to send the invoice — both kept
        // separate from `message` so they stay queryable per type.
        eventDetail: z.string().max(255).optional(),
        invoicingNote: z.string().max(255).optional(),
        message: z.string().max(5000).optional(),
        source: z.string().max(100).optional(),
        // Ad-click attribution, read by the embed loader from the parent
        // page's URL at load time (the iframe can't see it — cross-origin)
        // and carried through as plain query params on the iframe src.
        gclid: z.string().max(255).optional(),
        gbraid: z.string().max(255).optional(),
        wbraid: z.string().max(255).optional(),
        fbclid: z.string().max(255).optional(),
        landingPage: z.string().max(2000).optional(),
        adClickAt: z.string().max(40).optional(),
        utmSource: z.string().max(255).optional(),
        utmMedium: z.string().max(255).optional(),
        utmCampaign: z.string().max(255).optional(),
        utmTerm: z.string().max(255).optional(),
        utmContent: z.string().max(255).optional(),
        // The event space the client picked, when the form asks for one.
        spaceId: z.number().int().positive().optional(),
        // Spam checks — see startCapture. turnstileToken only when the
        // TURNSTILE_* env vars are set.
        hp: z.string().max(500).optional(),
        formToken: z.string().max(80).optional(),
        turnstileToken: z.string().max(2048).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        // The visitor's OWN autosaved step-1 lead, when this completes one:
        // the token must match, and the row must still be an untouched
        // partial. Any enquiry staff have since worked on is left alone.
        // The token is an HMAC the server only hands out with a lead it saved
        // (startCapture), so the DB is read only for a real one.
        const claimed = input.leadId && isValidLeadAccessToken(input.ownerId, input.leadId, input.leadToken)
          ? await getLeadById(input.leadId, input.ownerId)
          : undefined;
        const partial = claimed && claimed.internalNotes === PARTIAL_LEAD_NOTE && claimed.status === "new" ? claimed : undefined;
        // Finishing it with the email it was saved with is the second half of
        // one enquiry whose first half, startCapture, already counted against
        // the rate limit. So it isn't counted again, and the timing token is
        // skipped: the venue's own page may have reloaded the form (a new
        // token) seconds before SUBMIT. That is only a provisional pass: the
        // request that actually completes the row keeps it. The row is
        // claimed atomically below (completePartialLead), so a burst of
        // submits with one token gets one free completion and the rest are
        // counted and checked like any other. This is no proof of a person:
        // startCapture lets a missing timing token through (cached pages), so
        // a script can get a partial without loading the form. It gains
        // nothing a plain submit doesn't: one completion per counted write.
        const sameEmail = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
        const finishingOwn = !!partial && sameEmail(partial.email, input.email);
        if (!finishingOwn) await enforceLeadRateLimit(ctx, input.ownerId);
        const { isBotSubmission, verifyTurnstile } = await import('./enquiryForm');
        // A bot gets a convincing success and nothing is stored or sent. The
        // honeypot always counts.
        if (isBotSubmission(input.ownerId, input.hp, input.formToken, { timingPassed: finishingOwn })) return { id: 0, leadToken: "" } as any;
        if (!(await verifyTurnstile(input.turnstileToken, getRequestIp(ctx?.req)))) {
          throw new Error("Please complete the quick security check above the button, then send again.");
        }
        // Only a space this venue actually has — never trust the id alone.
        let space: { id: number; name: string } | undefined;
        if (input.spaceId) {
          const all = await getEventSpaces(input.ownerId);
          space = all.find(s => s.id === input.spaceId);
        }

        // Link an existing client contact (matched by email or phone) so a
        // returning client's history follows them.
        const { findContactIdFor } = await import('./leadRetention');
        const leadData = {
          ownerId: input.ownerId,
          contactId: await findContactIdFor(input.ownerId, input.email, input.phone),
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          phone: input.phone,
          company: input.company,
          eventType: input.eventType,
          eventDate: input.eventDate ? new Date(input.eventDate) : undefined,
          dateFlexible: input.dateFlexible ?? false,
          eventFormat: input.eventFormat,
          budgetRange: input.budgetRange,
          eventDetail: input.eventDetail,
          invoicingNote: input.invoicingNote,
          guestCount: input.guestCount,
          budget: input.budget?.toString() as any,
          message: input.message,
          source: input.source ?? "lead_form",
          status: "new",
          gclid: input.gclid,
          gbraid: input.gbraid,
          wbraid: input.wbraid,
          landingPage: cleanLandingPage(input.landingPage),
          adClickAt: parseAdClickAt(input.adClickAt),
          fbclid: input.fbclid,
          utmSource: input.utmSource,
          utmMedium: input.utmMedium,
          utmCampaign: input.utmCampaign,
          utmTerm: input.utmTerm,
          utmContent: input.utmContent,
          ...(space ? { spaceId: space.id, spaceName: space.name } : {}),
        };

        let lead = null;
        if (partial) {
          // Completing a lead startCapture already created at step 1 —
          // update that row rather than insert a second one, and clear the
          // "Partial" marker. Only while it is still the untouched partial
          // (a staff note written meanwhile is theirs, not ours to erase),
          // and only for one request: of several racing to finish it, one
          // gets the row and the others get null.
          lead = await completePartialLead(partial.id, input.ownerId, leadData);
        }
        if (!lead && finishingOwn) {
          // Another request finished this partial between the read above and
          // here. This one gets no free pass: counted, and timing-checked.
          await enforceLeadRateLimit(ctx, input.ownerId);
          if (isBotSubmission(input.ownerId, input.hp, input.formToken)) return { id: 0, leadToken: "" } as any;
        }
        if (!lead) {
          // No leadId (or its row vanished) — startCapture never ran, or
          // failed. Either way a submission is never silently lost: insert
          // fresh, exactly as before this feature existed.
          lead = await createLead(leadData);
        }

        // Send notification email to venue owner if they have configured one
        try {
          const { getDb } = await import('./db');
          const { venueSettings } = await import('../drizzle/schema');
          const { eq } = await import('drizzle-orm');
          const db = await getDb();
          if (db) {
            const [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, input.ownerId)).limit(1);
            if (vs?.notificationEmail && vs?.smtpHost && vs?.smtpUser && vs?.smtpPass) {
              console.log(`[LeadSubmit] Sending notification to ${vs.notificationEmail} via ${vs.smtpHost}:${vs.smtpPort ?? 587}`);
              const nodemailer = await import('nodemailer');
              const port = vs.smtpPort ?? 587;
              const secure = (vs.smtpSecure ?? 0) === 1 || port === 465;
              const transporter = nodemailer.default.createTransport({
                host: vs.smtpHost,
                port,
                secure,
                auth: { user: vs.smtpUser, pass: vs.smtpPass },
                tls: smtpTls(),
              } as any);
              // Internal "new enquiry" alert — brand the sender name as
              // VenueFlowHQ so it reads as a system notification rather than a
              // bare mailbox address (which is what shows when smtpFromName is
              // blank). The From address stays the authenticated SMTP mailbox.
              const fromName = 'VenueFlowHQ';
              const fromEmail = vs.smtpFromEmail ?? vs.smtpUser;
              const clientName = [input.firstName, input.lastName].filter(Boolean).join(' ');
              // Format event date as "Saturday 12 April 2026"
              const formattedEventDate = input.eventDate
                ? (() => {
                    // input.eventDate may be either "YYYY-MM-DD" or a full ISO timestamp.
                    // For bare dates, anchor to local midnight to avoid UTC-shift; for ISO,
                    // use as-is (stored time is already meaningful).
                    // A bare "YYYY-MM-DD" parses as date-only; a timestamp is shown in NZ time.
                    return formatEventDate(String(input.eventDate), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, DEFAULT_VENUE_TZ);
                  })()
                : null;

              // Escape every attacker-controlled value before interpolating it
              // into the notification email HTML. `input.*` comes straight from
              // the public enquiry form, and the on-day rows can contain prior
              // public enquiry text.
              const { escapeHtml: esc } = await import('./sanitizeHtml');
              // Check for existing bookings/leads on the same event date
              let existingOnDayHtml = '';
              if (input.eventDate) {
                try {
                  const { bookings: bTable, leads: lTable } = await import('../drizzle/schema');
                  const { and, gte, lt } = await import('drizzle-orm');
                  // Compute the calendar day window regardless of whether input.eventDate
                  // is "YYYY-MM-DD" or a full ISO timestamp. A bare date must be
                  // anchored to local midnight (not UTC), otherwise in NZ (UTC+12/13)
                  // the window lands on the previous day and the clash check is wrong.
                  const eventD = /^\d{4}-\d{2}-\d{2}$/.test(String(input.eventDate))
                    ? new Date(String(input.eventDate) + 'T00:00:00')
                    : new Date(input.eventDate);
                  const dayStart = new Date(eventD.getFullYear(), eventD.getMonth(), eventD.getDate(), 0, 0, 0);
                  const dayEnd = new Date(eventD.getFullYear(), eventD.getMonth(), eventD.getDate(), 23, 59, 59);
                  const [existingBookings, existingLeads] = await Promise.all([
                    db.select().from(bTable).where(
                      and(eq(bTable.ownerId, input.ownerId), gte(bTable.eventDate, dayStart), lt(bTable.eventDate, dayEnd))
                    ),
                    db.select().from(lTable).where(
                      and(eq(lTable.ownerId, input.ownerId), gte(lTable.eventDate as any, dayStart), lt(lTable.eventDate as any, dayEnd))
                    ),
                  ]);
                  // Build a lookup from status key → custom label using venue's stored customStatuses
                  const customStatusLabels: Record<string, string> = {};
                  try {
                    const rawStatuses = vs.customStatuses ? JSON.parse(vs.customStatuses as string) : [];
                    for (const s of rawStatuses) customStatusLabels[s.key] = s.label;
                  } catch { /* ignore */ }
                  const statusLabel = (s: string) => customStatusLabels[s] ?? s.replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());
                  const statusColor: Record<string, string> = {
                    confirmed: '#16a34a', booked: '#16a34a',
                    negotiating: '#d97706', tentative: '#d97706',
                    proposal_sent: '#f59e0b', function_pack_sent: '#facc15',
                    new: '#6b7280', contacted: '#3b82f6',
                    cancelled: '#dc2626', lost: '#6b7280',
                  };
                  const bookingRows = existingBookings
                    .filter(b => b.status !== 'cancelled')
                    .map(b => `<tr style="border-bottom:1px solid #f3f4f6">
                      <td style="padding:5px 8px;font-size:13px">${esc(b.firstName)} ${esc(b.lastName ?? '')}</td>
                      <td style="padding:5px 8px;font-size:13px">${esc(b.eventType ?? '—')}</td>
                      <td style="padding:5px 8px;font-size:13px">${b.spaceName ? `<span style="color:#6b7280">${esc(b.spaceName)}</span>` : '—'}</td>
                      <td style="padding:5px 8px;font-size:13px">${esc(b.guestCount ?? '—')} guests</td>
                      <td style="padding:5px 8px;font-size:12px"><span style="background:${statusColor[b.status] ?? '#6b7280'};color:#fff;padding:2px 7px;border-radius:3px;font-weight:600">${esc(statusLabel(b.status))}</span></td>
                    </tr>`);
                  const leadRows = existingLeads
                    .filter((l: any) => l.id !== lead?.id && !['lost','cancelled'].includes(l.status))
                    .map((l: any) => `<tr style="border-bottom:1px solid #f3f4f6">
                      <td style="padding:5px 8px;font-size:13px">${esc(l.firstName)} ${esc(l.lastName ?? '')}</td>
                      <td style="padding:5px 8px;font-size:13px">${esc(l.eventType ?? '—')}</td>
                      <td style="padding:5px 8px;font-size:13px">${(l as any).spaceName ? `<span style="color:#6b7280">${esc((l as any).spaceName)}</span>` : '—'}</td>
                      <td style="padding:5px 8px;font-size:13px">${esc(l.guestCount ?? '—')} guests</td>
                      <td style="padding:5px 8px;font-size:12px"><span style="background:${statusColor[l.status] ?? '#6b7280'};color:#fff;padding:2px 7px;border-radius:3px;font-weight:600">${esc(statusLabel(l.status))} (enquiry)</span></td>
                    </tr>`);
                  const allRows = [...bookingRows, ...leadRows];
                  if (allRows.length > 0) {
                    existingOnDayHtml = `
                    <div style="margin-top:16px;background:#fef3c7;border:1px solid #fbbf24;border-radius:6px;padding:12px 14px">
                      <div style="font-size:12px;font-weight:700;color:#92400e;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">⚠ You Already Have ${allRows.length} Event${allRows.length > 1 ? 's' : ''} on This Day</div>
                      <table style="width:100%;border-collapse:collapse">
                        <thead><tr style="background:#fde68a">
                          <th style="padding:4px 8px;font-size:11px;text-align:left;color:#78350f">Name</th>
                          <th style="padding:4px 8px;font-size:11px;text-align:left;color:#78350f">Type</th>
                          <th style="padding:4px 8px;font-size:11px;text-align:left;color:#78350f">Space / Room</th>
                          <th style="padding:4px 8px;font-size:11px;text-align:left;color:#78350f">Guests</th>
                          <th style="padding:4px 8px;font-size:11px;text-align:left;color:#78350f">Status</th>
                        </tr></thead>
                        <tbody>${allRows.join('')}</tbody>
                      </table>
                    </div>`;
                  }
                } catch (checkErr) {
                  console.warn('[LeadSubmit] Could not check existing bookings:', checkErr);
                }
              }

              const rows = [
                input.email && `<tr><td style="padding:4px 0;color:#666;font-size:14px;width:130px">Email</td><td style="padding:4px 0;font-size:14px"><a href="mailto:${esc(input.email)}">${esc(input.email)}</a></td></tr>`,
                input.phone && `<tr><td style="padding:4px 0;color:#666;font-size:14px">Phone</td><td style="padding:4px 0;font-size:14px">${esc(input.phone)}</td></tr>`,
                input.company && `<tr><td style="padding:4px 0;color:#666;font-size:14px">Company</td><td style="padding:4px 0;font-size:14px">${esc(input.company)}</td></tr>`,
                input.eventType && `<tr><td style="padding:4px 0;color:#666;font-size:14px">Event type</td><td style="padding:4px 0;font-size:14px">${esc(input.eventType)}</td></tr>`,
                formattedEventDate && `<tr><td style="padding:4px 0;color:#666;font-size:14px">Event date</td><td style="padding:4px 0;font-size:14px;font-weight:bold;color:#2D4A3E">${esc(formattedEventDate)}</td></tr>`,
                input.guestCount && `<tr><td style="padding:4px 0;color:#666;font-size:14px">Guests</td><td style="padding:4px 0;font-size:14px">${esc(input.guestCount)}</td></tr>`,
                input.eventFormat && `<tr><td style="padding:4px 0;color:#666;font-size:14px">Format</td><td style="padding:4px 0;font-size:14px">${esc(eventFormatLabel(input.eventFormat) ?? input.eventFormat)}</td></tr>`,
                input.budgetRange && `<tr><td style="padding:4px 0;color:#666;font-size:14px">Budget</td><td style="padding:4px 0;font-size:14px;font-weight:bold;color:#2D4A3E">${esc(budgetRangeLabel(input.budgetRange) ?? input.budgetRange)}</td></tr>`,
                input.budget && `<tr><td style="padding:4px 0;color:#666;font-size:14px">Budget</td><td style="padding:4px 0;font-size:14px">$${esc(input.budget)} NZD</td></tr>`,
                input.message && `<tr><td style="padding:4px 0;color:#666;font-size:14px;vertical-align:top">Message</td><td style="padding:4px 0;font-size:14px">${esc(input.message)}</td></tr>`,
                // Where the enquiry came from — the UTM trail an embedding site
                // set (or the campaign that drove the click), so the venue can
                // see which page/ad produced it without opening the CRM.
                (() => {
                  const bits = [input.utmSource, input.utmMedium, input.utmCampaign].filter(Boolean).map(v => esc(String(v)));
                  const label = bits.join(' · ') || (input.source ? esc(String(input.source)) : (input.gclid ? 'Google Ads click' : ''));
                  return label ? `<tr><td style="padding:4px 0;color:#666;font-size:14px">Source</td><td style="padding:4px 0;font-size:14px">${label}</td></tr>` : '';
                })(),
              ].filter(Boolean).join('');
              const html = `<div style="font-family:sans-serif;max-width:520px;margin:0 auto">
  <div style="background:#6b98e7;color:#fff;padding:20px 24px;border-radius:8px 8px 0 0">
    <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;opacity:0.8">VenueFlowHQ</div>
    <div style="font-size:22px;font-weight:bold;margin-top:4px">New Enquiry Received</div>
    <div style="font-size:15px;opacity:0.9;margin-top:2px">${esc(clientName)}</div>
  </div>
  <div style="background:#fff;border:1px solid #e5e7eb;border-top:none;padding:20px 24px;border-radius:0 0 8px 8px">
    <table style="width:100%;border-collapse:collapse">${rows}</table>
    ${existingOnDayHtml}
    <div style="margin-top:16px;padding-top:16px;border-top:1px solid #f3f4f6;font-size:12px;color:#9ca3af">
      This notification was sent by VenueFlowHQ · Log in to your dashboard to respond.
    </div>
  </div>
</div>`;
              // notificationEmail may hold several addresses separated by commas
              // or semicolons (e.g. "owner@venue.nz, events@venue.nz") — send to all.
              const notifyRecipients = String(vs.notificationEmail).split(/[,;]+/).map(s => s.trim()).filter(Boolean);
              await transporter.sendMail({
                from: `"${fromName}" <${fromEmail}>`,
                replyTo: input.email || fromEmail,
                to: notifyRecipients,
                subject: `New Event Enquiry: ${clientName}`,
                html,
                text: `New Enquiry from ${clientName}\nEmail: ${input.email}\n${input.phone ? 'Phone: ' + input.phone + '\n' : ''}${input.eventType ? 'Event type: ' + input.eventType + '\n' : ''}${formattedEventDate ? 'Event date: ' + formattedEventDate + '\n' : ''}${input.guestCount ? 'Guests: ' + input.guestCount + '\n' : ''}${input.message ? 'Message: ' + input.message : ''}`,
              });
              console.log(`[LeadSubmit] Notification email sent to ${notifyRecipients.join(', ')}`);
            } else {
              const missing = [];
              if (!vs?.notificationEmail) missing.push('notificationEmail');
              if (!vs?.smtpHost) missing.push('smtpHost');
              if (!vs?.smtpUser) missing.push('smtpUser');
              if (!vs?.smtpPass) missing.push('smtpPass');
              if (missing.length) console.log(`[LeadSubmit] Notification email skipped — missing settings: ${missing.join(', ')}`);
            }
          }
        } catch (notifyErr: any) {
          console.error('[LeadSubmit] Notification email error:', notifyErr?.message ?? notifyErr);
        }

        // Auto-reply to the enquirer — a branded "we've got it" confirmation so
        // they're not left wondering whether the form worked. This is a
        // transactional confirmation the enquirer initiated by submitting (like
        // a receipt), on by default and switchable in Settings; it never blocks
        // the submit if SMTP is down. Whether it actually went out is returned
        // so the success screen doesn't tell them to check an empty inbox.
        let autoReplySent = false;
        try {
          const { getDb } = await import('./db');
          const { venueSettings } = await import('../drizzle/schema');
          const { eq } = await import('drizzle-orm');
          const db = await getDb();
          if (db && input.email) {
            const [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, input.ownerId)).limit(1);
            const autoReplyOn = (vs?.enquiryAutoReplyEnabled ?? 1) !== 0;
            if (autoReplyOn && vs?.smtpHost && vs?.smtpUser && vs?.smtpPass) {
              const { buildVenueMailer } = await import('./paymentsEmail');
              const mailer = await buildVenueMailer(input.ownerId);
              if (mailer) {
                const { escapeHtml: esc } = await import('./sanitizeHtml');
                const { DEFAULT_AUTO_REPLY_INTRO } = await import('../shared/enquiryCopy');
                const { venueBrand } = await import('@shared/brand');
                const venueName = String(vs.name ?? mailer.fromName ?? 'our venue');
                // Brand Pack: accent colour, ink-on-accent and the font pairing,
                // so the auto-reply wears the venue's branding like the proposal
                // and BEO — not a generic green serif.
                const brand = venueBrand(vs);
                const accent = brand.accent;
                const onAccent = brand.onAccent;
                const firstName = esc(input.firstName);
                const introRaw = vs.enquiryAutoReplyMessage?.trim();
                const intro = introRaw ? esc(introRaw) : DEFAULT_AUTO_REPLY_INTRO;
                const fmtDate = input.eventDate
                  ? formatEventDate(String(input.eventDate), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, DEFAULT_VENUE_TZ)
                  : null;
                // The venue logo, embedded as an inline (CID) image: logos are
                // stored as data: URLs, which Gmail/Outlook block in <img src>.
                // A dark accent gets the same whitening the proposal/BEO use.
                const logoAttachments: Array<{ filename: string; content: Buffer; contentType: string; cid: string }> = [];
                let logoHtml = '';
                const logoRaw = String(vs.logoUrl ?? '');
                const logoStyle = `max-height:46px;max-width:190px;object-fit:contain;display:block;margin-bottom:10px${onAccent === '#fff' ? ';filter:brightness(0) invert(1)' : ''}`;
                const dataM = /^data:([^;]+);base64,(.+)$/s.exec(logoRaw);
                if (dataM) {
                  logoAttachments.push({ filename: 'logo', content: Buffer.from(dataM[2], 'base64'), contentType: dataM[1], cid: 'venuelogo' });
                  logoHtml = `<img src="cid:venuelogo" alt="${esc(venueName)}" style="${logoStyle}"/>`;
                } else if (/^https?:\/\//.test(logoRaw)) {
                  logoHtml = `<img src="${esc(logoRaw)}" alt="${esc(venueName)}" style="${logoStyle}"/>`;
                }
                const details = [
                  input.eventType && `<tr><td style="padding:3px 0;color:#6b7280;font-size:14px;width:120px">Event</td><td style="padding:3px 0;font-size:14px">${esc(input.eventType)}</td></tr>`,
                  fmtDate && `<tr><td style="padding:3px 0;color:#6b7280;font-size:14px">Date</td><td style="padding:3px 0;font-size:14px;font-weight:600">${esc(fmtDate)}${input.dateFlexible ? ' (flexible)' : ''}</td></tr>`,
                  input.guestCount && `<tr><td style="padding:3px 0;color:#6b7280;font-size:14px">Guests</td><td style="padding:3px 0;font-size:14px">${esc(input.guestCount)}</td></tr>`,
                ].filter(Boolean).join('');
                const contactBits = [vs.phone && esc(vs.phone), esc(mailer.fromEmail)].filter(Boolean).join(' · ');
                const html = `<div style="font-family:${brand.sans};max-width:520px;margin:0 auto;color:#1f2430">
  <div style="background:${accent};color:${onAccent};padding:22px 26px;border-radius:10px 10px 0 0">
    ${logoHtml}
    <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;opacity:0.85;font-family:${brand.sans}">${esc(venueName)}</div>
    <div style="font-size:23px;font-weight:bold;margin-top:4px;font-family:${brand.serif}">We've got your enquiry</div>
  </div>
  <div style="background:#fffdf9;border:1px solid #ece3d2;border-top:none;padding:22px 26px;border-radius:0 0 10px 10px">
    <p style="font-size:16px;margin:0 0 12px;font-family:${brand.serif}">Hi ${firstName},</p>
    <p style="font-size:15px;line-height:1.6;margin:0 0 ${details ? '16px' : '18px'}">${intro}</p>
    ${details ? `<table style="width:100%;border-collapse:collapse;background:#f7f2e9;border-radius:8px;padding:6px 12px"><tbody>${details}</tbody></table>` : ''}
    <p style="font-size:14px;line-height:1.6;color:#4b5563;margin:18px 0 0">If anything's changed in the meantime, just reply to this email${contactBits ? ` or reach us on ${contactBits}` : ''}.</p>
    <p style="font-size:15px;margin:16px 0 0;font-family:${brand.serif}">Warm regards,<br/><strong>${esc(venueName)}</strong></p>
  </div>
</div>`;
                const text = `Hi ${input.firstName},\n\n${introRaw || DEFAULT_AUTO_REPLY_INTRO}\n\n${[input.eventType && `Event: ${input.eventType}`, fmtDate && `Date: ${fmtDate}`, input.guestCount && `Guests: ${input.guestCount}`].filter(Boolean).join('\n')}\n\nWarm regards,\n${venueName}`;
                const subject = `We've received your enquiry — ${venueName}`;
                await mailer.transporter.sendMail({
                  from: `"${mailer.fromName}" <${mailer.fromEmail}>`,
                  to: input.email,
                  replyTo: mailer.fromEmail,
                  subject,
                  html,
                  text,
                  ...(logoAttachments.length ? { attachments: logoAttachments } : {}),
                });
                autoReplySent = true;
                console.log(`[LeadSubmit] Auto-reply sent to ${input.email}`);
                // On the lead's timeline, but it isn't a reply from the team —
                // the lead still shows "needs reply".
                if (lead) {
                  await addLeadActivity({
                    leadId: lead.id,
                    ownerId: input.ownerId,
                    type: 'email',
                    content: `Automatic reply sent to ${input.email}\n\nSubject: ${subject}\n\n${text}`,
                  }, { countsAsReply: false });
                }
              }
            }
          }
        } catch (autoErr: any) {
          console.error('[LeadSubmit] Auto-reply error:', autoErr?.message ?? autoErr);
        }

        // Into the bell too. email:false — the detailed enquiry email above
        // already went to the venue.
        if (lead) {
          const { notifyVenue } = await import('./notify');
          const name = [input.firstName, input.lastName].filter(Boolean).join(' ');
          await notifyVenue(input.ownerId, {
            kind: 'new_enquiry',
            title: `New enquiry from ${name}`,
            body: [input.eventType, input.guestCount ? `${input.guestCount} guests` : null].filter(Boolean).join(' · ') || undefined,
            leadId: lead.id,
            dedupeKey: `new_enquiry:${lead.id}`,
            email: false,
          });
        }

        // Synthetic health-check pings never become real work.
        if (lead && lead.source !== 'healthcheck') {
          const { fireTaskRules } = await import('./automatedTasks');
          await fireTaskRules(input.ownerId, { trigger: 'on_enquiry_received', leadId: lead.id });
        }

        return lead ? { ...lead, leadToken: leadAccessToken(input.ownerId, lead.id), autoReplySent } : lead;
      }),

    // Public: the enquiry form's settings that the page needs before anyone
    // types — spaces (with prices only where the venue publishes them),
    // whether to show availability / walkthroughs, the optional Turnstile site
    // key, and the signed "form opened at" token the spam check uses.
    formConfig: publicProcedure
      .input(z.object({ ownerId: z.number().int().positive() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('enquiry-form-read', `${getRequestIp(ctx?.req)}::${input.ownerId}`, 120, 60_000);
        const { getPublicFormConfig } = await import('./enquiryForm');
        return getPublicFormConfig(input.ownerId);
      }),

    // Public: which dates in a month are fully booked or busy, for the date
    // picker. Dates and states only — never who booked. Respects the venue's
    // "Show availability on enquiry form" switch.
    availability: publicProcedure
      .input(z.object({
        ownerId: z.number().int().positive(),
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        spaceId: z.number().int().positive().optional(),
      }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('enquiry-form-read', `${getRequestIp(ctx?.req)}::${input.ownerId}`, 120, 60_000);
        const { getMonthAvailability } = await import('./enquiryForm');
        return getMonthAvailability(input.ownerId, input.month, input.spaceId ?? null);
      }),

    // Public: the days a client can suggest for a walkthrough on the
    // thank-you screen (the venue's walkthrough weekdays, from tomorrow).
    walkthroughOptions: publicProcedure
      .input(z.object({ ownerId: z.number().int().positive() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('enquiry-form-read', `${getRequestIp(ctx?.req)}::${input.ownerId}`, 120, 60_000);
        const { getWalkthroughRequestOptions } = await import('./enquiryForm');
        return getWalkthroughRequestOptions(input.ownerId);
      }),

    // Public: the enquirer asks for a walkthrough and says which days and
    // times suit them. It's a REQUEST — the venue confirms a real time later
    // (staff aren't always on site). Creates a task + alert, and emails the
    // client an acknowledgement when email is set up. Needs submit()'s
    // leadToken; rate-limited like submit.
    requestWalkthrough: publicProcedure
      .input(z.object({
        ownerId: z.number(),
        leadId: z.number(),
        leadToken: z.string().max(64),
        dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(10),
        timeOfDay: z.enum(['morning', 'afternoon', 'evening', 'any']),
        note: z.string().max(300).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        await enforceLeadRateLimit(ctx, input.ownerId);
        if (!isValidLeadAccessToken(input.ownerId, input.leadId, input.leadToken)) throw new Error("Enquiry not found.");
        const { requestWalkthrough } = await import('./enquiryForm');
        return requestWalkthrough(input.ownerId, input.leadId, input);
      }),

    // Legacy endpoints for enquiry-form pages loaded before walkthroughs
    // became requests: no slots are offered any more, and a "booking" from
    // an old page is recorded as a request for that time.
    walkthroughSlots: publicProcedure
      .input(z.object({ ownerId: z.number().int().positive() }))
      .query(() => ({ enabled: false, slotMinutes: 30, days: [] as Array<{ key: string; label: string; slots: Array<{ start: string; label: string; timeLabel: string }> }> })),
    bookWalkthrough: publicProcedure
      .input(z.object({
        ownerId: z.number(),
        leadId: z.number(),
        slotStart: z.string().max(40).optional(),
        slotLabel: z.string().min(1).max(60).optional(),
        leadToken: z.string().max(64),
      }))
      .mutation(async ({ input, ctx }) => {
        await enforceLeadRateLimit(ctx, input.ownerId);
        if (!isValidLeadAccessToken(input.ownerId, input.leadId, input.leadToken)) throw new Error("Enquiry not found.");
        const { requestWalkthrough } = await import('./enquiryForm');
        const r = await requestWalkthrough(input.ownerId, input.leadId, { dates: [], timeOfDay: 'any', note: input.slotLabel ? `Picked ${input.slotLabel}` : null });
        return { ok: true as const, label: r.summary, walkthroughAt: null, ics: null, emailed: r.emailed, emailNote: r.emailNote };
      }),

    // Staff confirm (or move) a walkthrough time for an enquiry, optionally
    // emailing the client a confirmation with a calendar invite.
    confirmWalkthrough: protectedProcedure
      .input(z.object({ leadId: z.number(), at: z.string().max(40), emailClient: z.boolean().default(false) }))
      .mutation(async ({ input, ctx }) => {
        const { confirmWalkthrough } = await import('./enquiryForm');
        return confirmWalkthrough(ctx.user.id, input.leadId, new Date(input.at), { emailClient: input.emailClient });
      }),

    clearWalkthrough: protectedProcedure
      .input(z.object({ leadId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { clearWalkthrough } = await import('./enquiryForm');
        return clearWalkthrough(ctx.user.id, input.leadId);
      }),

    // The venue's booked walkthroughs for a month — shown on the calendar.
    walkthroughsByMonth: protectedProcedure
      .input(z.object({ year: z.number().int(), month: z.number().int().min(1).max(12) }))
      .query(async ({ input, ctx }) => {
        const { walkthroughsForMonth } = await import('./enquiryForm');
        return walkthroughsForMonth(ctx.user.id, input.year, input.month);
      }),

    updateStatus: protectedProcedure
      .input(z.object({
        id: z.number(),
        status: z.string(),
        note: z.string().optional(),
        // The user has seen the date-clash warning and chosen to go ahead.
        allowClash: z.boolean().optional(),
        // Only used when status is 'lost' (see shared/lostReasons.ts). Both
        // optional: the venue may skip the question.
        lostReason: z.enum(LOST_REASON_KEYS).optional(),
        lostReasonNote: z.string().max(500).optional(),
        // Used when moving to booked/confirmed/tentative for an enquiry that
        // has no space yet: the space picked in the confirm step. It is saved
        // on the enquiry together with the status change (and ignored when
        // the enquiry already has a space).
        spaceName: z.string().max(200).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        // Capture the prior status so we can react to transitions (e.g. moving
        // AWAY from booked needs to cancel the linked booking — otherwise the
        // calendar keeps showing a confirmed event for a lead that's actually
        // lost/cancelled).
        const storedLead = await getLeadById(input.id, ctx.user.id);
        if (!storedLead) throw new Error('Lead not found');
        // A space picked in the confirm step stands in for the missing one:
        // every check below sees it, and it is saved once they pass.
        const suppliedSpace = input.spaceName?.trim() || '';
        const spaceToSave = suppliedSpace && !storedLead.spaceName?.trim()
          && ['booked', 'confirmed', 'tentative'].includes(input.status) ? suppliedSpace : '';
        const priorLead = spaceToSave ? { ...storedLead, spaceName: spaceToSave } : storedLead;
        const wasBooked = ['booked', 'confirmed', 'finished'].includes(priorLead.status ?? '');
        const isBooked = ['booked', 'confirmed', 'finished'].includes(input.status);

        // Rule: every event must have a space selected. Validate BEFORE
        // persisting the status change so we never leave the lead in a
        // booked-like state without a backing booking row.
        if (['booked', 'confirmed', 'tentative'].includes(input.status) && !priorLead.spaceName?.trim()) {
          throw new Error('Please set an event space on this enquiry before changing its status to ' + input.status + '.');
        }
        // Same for the date: confirming without one made an event for "now".
        if (['booked', 'confirmed'].includes(input.status) && !priorLead.eventDate) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: EVENT_DATE_REQUIRED });
        }

        // Double-booking guard: confirming or holding a date checks the
        // calendar first. A clash comes back as CONFLICT with the clash list;
        // the UI asks "Book anyway?" and resends with allowClash.
        const takesDate = ['booked', 'confirmed'].includes(input.status) ? !wasBooked
          : input.status === 'tentative' ? priorLead.status !== 'tentative' : false;
        if (takesDate && priorLead.eventDate) {
          const { findClashes, assertNoClashes } = await import('./availability');
          const { clashSpace } = await import('./holds');
          assertNoClashes(await findClashes(ctx.user.id, clashSpace(priorLead)), input.allowClash);
        }
        // Confirming a cancelled/lost enquiry again brings its cancelled event
        // back (rather than leaving it cancelled behind a "booked" enquiry).
        // The event's own date and space get the same clash check first.
        const restorable = isBooked && !wasBooked ? await cancelledBookingForLead(input.id, ctx.user.id) : null;
        if (restorable) {
          const { findClashes, assertNoClashes } = await import('./availability');
          assertNoClashes(await findClashes(ctx.user.id, restoreClashQuery(restorable)), input.allowClash);
        }

        if (spaceToSave) {
          await updateLead(input.id, ctx.user.id, { spaceName: spaceToSave });
        }

        let holdUntil: Date | null = null;
        if (input.status === 'lost') {
          // Records the reason, ends any hold and logs the activity (with the reason) too.
          await markLeadLost(ctx.user.id, input.id, input.lostReason ?? null,
            [input.lostReasonNote?.trim(), input.note?.trim()].filter(Boolean).join(' — ') || null);
        } else {
          await updateLeadStatus(input.id, ctx.user.id, input.status, undefined);
          // A lead brought back from lost no longer has a lost reason.
          if (priorLead.lostReason || priorLead.lostReasonNote) {
            await updateLead(input.id, ctx.user.id, { lostReason: null, lostReasonNote: null });
          }
          // Date holds: moving to tentative starts a hold (default length);
          // moving off it ends one.
          if (input.status === 'tentative' && priorLead.status !== 'tentative') {
            const { startHoldFromStatusChange } = await import('./holds');
            holdUntil = await startHoldFromStatusChange(ctx.user.id, priorLead);
          } else if (input.status !== 'tentative' && priorLead.status === 'tentative') {
            const { clearHoldFields } = await import('./holds');
            await clearHoldFields(ctx.user.id, [input.id]);
          }
          await addLeadActivity({
            leadId: input.id,
            ownerId: ctx.user.id,
            type: "status_change",
            content: `Status changed to ${input.status}${input.note ? ": " + input.note : ""}`,
          });
        }
        // Moving a lead on from "new" by hand counts as replying to it.
        let ticked: string[] = [];
        if (priorLead.status === 'new' && input.status !== 'new') {
          ({ ticked } = await recordVenueReply(ctx.user.id, input.id, { via: 'status' }));
        }

        // Inverse cascade: if the lead is moving AWAY from a booked-like state
        // into lost/cancelled/etc., cancel any linked booking so calendars,
        // BEOs and the events table reflect reality. We mark as 'cancelled'
        // rather than delete to preserve the audit trail and any payments.
        if (wasBooked && !isBooked) {
          const { getDb } = await import('./db');
          const { bookings } = await import('../drizzle/schema');
          const { eq, and, ne } = await import('drizzle-orm');
          const db = await getDb();
          if (db) {
            await db.update(bookings)
              .set({ status: 'cancelled' })
              .where(and(
                eq(bookings.leadId, input.id),
                eq(bookings.ownerId, ctx.user.id),
                ne(bookings.status, 'cancelled'),
              ));
          }
        }
        if (restorable) {
          await restoreCancelledBooking(restorable.id, ctx.user.id, input.status === 'finished' ? 'finished' : 'confirmed');
          await addLeadActivity({ leadId: input.id, ownerId: ctx.user.id, type: "status_change", content: "Cancelled event restored" });
          // A run sheet started from the enquiry meanwhile joins the event.
          const { linkLeadRunsheets } = await import('./runsheetLinks');
          await linkLeadRunsheets(null, ctx.user.id, input.id, restorable.id);
        }

        // When marking as booked, auto-create a booking record if one doesn't exist
        if (input.status === "booked") {
          const lead = await getLeadById(input.id, ctx.user.id);
          if (lead) {
            const existingBookings = await getBookings(ctx.user.id);
            const alreadyBooked = existingBookings.some((b: any) => b.leadId === input.id);
            if (!alreadyBooked) {
              // Rule: every event must have a space selected.
              if (!lead.spaceName?.trim()) {
                throw new Error('Please set an event space on this enquiry before marking it as booked.');
              }
              const created = await createBooking({
                ownerId: ctx.user.id,
                leadId: input.id,
                firstName: lead.firstName,
                lastName: lead.lastName ?? undefined,
                email: lead.email,
                eventType: lead.eventType ?? undefined,
                eventDate: lead.eventDate!,
                guestCount: lead.guestCount ?? undefined,
                spaceName: lead.spaceName,
                status: "confirmed",
              });
              // Push to NBI immediately so confirmed bookings created via
              // lead status changes also appear in the NBI diary.
              const newId = (created as any)?.id ?? (created as any)?.[0]?.id;
              if (newId) {
                // A run sheet already started from the enquiry belongs to
                // this event now — otherwise the event can't find it.
                const { linkLeadRunsheets } = await import('./runsheetLinks');
                await linkLeadRunsheets(null, ctx.user.id, input.id, newId);
                const { pushBookingToNbi } = await import('./nowbookit');
                await pushBookingToNbi(newId, ctx.user.id, { source: 'leads.updateStatus→booked' });
                // Event confirmed → remind the events manager to send the deposit.
                const { sendDepositPromptEmail } = await import('./depositPrompt');
                await sendDepositPromptEmail(newId, ctx.user.id, { source: 'leads.updateStatus→booked' });
              }
            }
          }
        }
        // Booked over the clash warning → flag the event and what it clashes
        // with; an event cancelled or brought back may end (or not) a clash.
        if (input.allowClash || wasBooked !== isBooked || restorable) {
          const { flagOverriddenClash, reconcileClashFlags } = await import('./doubleBookings');
          if (input.allowClash && isBooked) {
            const { getDb } = await import('./db');
            const { bookings } = await import('../drizzle/schema');
            const { eq, and, ne } = await import('drizzle-orm');
            const db = await getDb();
            const live = db ? await db.select({ id: bookings.id }).from(bookings)
              .where(and(eq(bookings.leadId, input.id), eq(bookings.ownerId, ctx.user.id), ne(bookings.status, 'cancelled'))) : [];
            for (const b of live) await flagOverriddenClash(ctx.user.id, b.id);
          }
          await reconcileClashFlags(ctx.user.id);
        }
        // Automated task rules (Settings → Automated Tasks). Includes the
        // built-in 5-day follow-up when a lead moves to "function_pack_sent"
        // (unless the venue has its own rule for that status).
        const { onLeadStatusChanged } = await import('./automatedTasks');
        const tasksCreated = await onLeadStatusChanged(ctx.user.id, input.id, priorLead.status, input.status);
        return { success: true, tasksCreated, holdUntil, ticked };
      }),

    addNote: protectedProcedure
      .input(z.object({ leadId: z.number(), content: z.string().min(1) }))
      .mutation(async ({ input, ctx }) => {
        if (!(await getLeadById(input.leadId, ctx.user.id))) throw new Error('Lead not found');
        await addLeadActivity({ leadId: input.leadId, ownerId: ctx.user.id, type: "note", content: input.content });
        return { success: true };
      }),

    /**
     * "Mark as replied": the venue answered outside VenueFlow — by phone, from
     * its own email inbox, by text / WhatsApp / Instagram, or in person. Ends
     * in the same state as an email sent from VenueFlow (venueReply.ts),
     * except that no email went out, so the "client hasn't replied" emails
     * don't start. `followUp`: check back in three days if a New enquiry (or
     * one whose follow-up date has arrived) goes quiet.
     */
    markReplied: protectedProcedure
      .input(z.object({
        id: z.number().int(),
        via: z.enum(['phone', 'email', 'message', 'in_person']),
        note: z.string().trim().max(500).optional(),
        followUp: z.boolean(),
      }))
      .mutation(async ({ input, ctx }) => {
        if (!(await getLeadById(input.id, ctx.user.id))) throw new TRPCError({ code: 'NOT_FOUND', message: 'Enquiry not found' });
        const how = {
          phone: 'Replied by phone',
          email: 'Replied by email from your own inbox',
          message: 'Replied by text, WhatsApp or Instagram',
          in_person: 'Replied in person',
        }[input.via];
        // A call is its own activity type; the rest are notes that count as a reply.
        await addLeadActivity({
          leadId: input.id, ownerId: ctx.user.id,
          type: input.via === 'phone' ? 'call' : 'note',
          content: `${how} (outside VenueFlow)${input.note ? `: ${input.note}` : ''}`,
        }, { countsAsReply: true });
        const { ticked } = await recordVenueReply(ctx.user.id, input.id, {
          via: input.via === 'email' ? 'own_email' : input.via,
        });
        const advanced = await advanceAfterReply(ctx.user.id, input.id, { followUp: input.followUp });
        return {
          lead: await replyFields(ctx.user.id, input.id),
          ticked,
          followUpDate: advanced?.followUpDate ?? null,
          followUp: advanced?.followUp ?? 'unchanged' as const,
          movedToContacted: advanced?.movedToContacted ?? false,
        };
      }),

    getActivity: protectedProcedure
      .input(z.object({ leadId: z.number() }))
      .query(async ({ input, ctx }) => {
        return getLeadActivity(input.leadId, ctx.user.id);
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        internalNotes: z.string().optional(),
        followUpDate: z.string().optional(),
        assignedTo: z.number().optional(),
        source: z.string().optional(),
        firstName: z.string().optional(),
        lastName: z.string().nullable().optional(),
        phone: z.string().nullable().optional(),
        email: z.string().optional(),
        company: z.string().nullable().optional(),
        eventType: z.string().nullable().optional(),
        eventDate: z.string().nullable().optional(),
        guestCount: z.coerce.number().nullable().optional(),
        budget: z.coerce.number().nullable().optional(),
        minimumSpend: z.coerce.number().nullable().optional(),
        message: z.string().nullable().optional(),
        spaceName: z.string().nullable().optional(),
        // The user has seen the date-clash warning and chosen to go ahead.
        allowClash: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { id, followUpDate, eventDate, minimumSpend, spaceName, allowClash, ...rest } = input;
        // Double-booking guard: moving a confirmed or held event to another
        // date or space checks the calendar first.
        if ((eventDate !== undefined && eventDate !== null) || (spaceName !== undefined && spaceName?.trim())) {
          const current = await getLeadById(id, ctx.user.id);
          if (current && ['booked', 'confirmed', 'tentative'].includes(current.status ?? '')) {
            const start = eventDate ? new Date(eventDate) : current.eventDate;
            const space = spaceName !== undefined ? spaceName : current.spaceName;
            const moved = (start?.getTime() ?? null) !== (current.eventDate?.getTime() ?? null)
              || (space ?? '').trim() !== (current.spaceName ?? '').trim();
            if (start && moved) {
              const { findClashes, assertNoClashes } = await import('./availability');
              assertNoClashes(await findClashes(ctx.user.id, {
                start, end: current.eventEndDate, spaceId: spaceName !== undefined ? null : current.spaceId,
                spaceName: space, excludeLeadId: id,
              }), allowClash);
            }
          }
        }
        // Rule: every event must have a space selected. If the lead is already
        // in a live state, block clearing the space.
        if (spaceName !== undefined && !spaceName?.trim()) {
          const existing = await getLeadById(id, ctx.user.id);
          if (existing && ['booked', 'confirmed', 'tentative', 'finished'].includes(existing.status ?? '')) {
            throw new Error('This event is live — pick a different space instead of clearing it.');
          }
        }
        // The guest count before this edit, to tell whether it changed (the
        // drawer sends every field on each save).
        const guestsBefore = rest.guestCount !== undefined
          ? (await getLeadById(id, ctx.user.id))?.guestCount ?? null
          : undefined;
        // The client's contact before this edit: run sheet copies that still
        // hold it follow the change (server/runsheetContacts.ts).
        const contactEdited = rest.firstName !== undefined || rest.lastName !== undefined || rest.email !== undefined || rest.phone !== undefined;
        const contactBefore = contactEdited ? await getLeadById(id, ctx.user.id) : undefined;
        // The space before this edit, so run sheet copies that still hold it
        // follow the change (server/runsheetSpace.ts).
        const spaceBefore = spaceName !== undefined
          ? (await getLeadById(id, ctx.user.id))?.spaceName ?? null
          : undefined;
        if (rest.firstName !== undefined && !rest.firstName.trim()) throw new Error('First name is required.');
        await updateLead(id, ctx.user.id, {
          ...rest,
          followUpDate: followUpDate ? new Date(followUpDate) : undefined,
          eventDate: eventDate ? new Date(eventDate) : eventDate === null ? null : undefined,
          minimumSpend: minimumSpend !== undefined ? (minimumSpend !== null ? String(minimumSpend) : null) : undefined,
          spaceName: spaceName !== undefined ? (spaceName?.trim() || null) : undefined,
        } as any);
        if (followUpDate) { const { trySyncFollowUpTask } = await import('./followUpTask'); await trySyncFollowUpTask(ctx.user.id, id); }
        // Once the enquiry has a live booking, the booking and its runsheets
        // carry their own copies of these fields (calendar, BEO, staff link).
        // Keep them in step — the booking→enquiry direction already does
        // this in bookings.update, but an edit made here used to leave the
        // event on its old date.
        const bookingUpdates: Record<string, unknown> = {};
        let foodRescale: import('./runsheetGuests').FoodRescale | undefined;
        // Human labels for the other records this edit also touched, so the UI
        // can say what else changed (see the `cascaded` field on the result).
        const cascaded = new Set<string>();
        let runsheetTouched = false;
        if (eventDate) bookingUpdates.eventDate = new Date(eventDate);
        if (rest.guestCount !== undefined) bookingUpdates.guestCount = rest.guestCount;
        if (spaceName !== undefined && spaceName?.trim()) bookingUpdates.spaceName = spaceName.trim();
        if (rest.eventType !== undefined && rest.eventType !== null) bookingUpdates.eventType = rest.eventType;
        if (rest.firstName !== undefined) bookingUpdates.firstName = rest.firstName;
        if (rest.lastName !== undefined) bookingUpdates.lastName = rest.lastName;
        if (rest.email !== undefined) bookingUpdates.email = rest.email;
        if (minimumSpend !== undefined) bookingUpdates.minimumSpend = minimumSpend !== null ? String(minimumSpend) : null;
        if (Object.keys(bookingUpdates).length > 0) {
          const { getDb } = await import('./db');
          const { bookings, runsheets } = await import('../drizzle/schema');
          const { eq, and, inArray, or, isNull } = await import('drizzle-orm');
          const db = await getDb();
          if (db) {
            const live = await db.select({ id: bookings.id }).from(bookings)
              .where(and(eq(bookings.leadId, id), eq(bookings.ownerId, ctx.user.id), inArray(bookings.status, ['confirmed', 'tentative'])));
            const ids = live.map(b => b.id);
            if (ids.length) {
              await db.update(bookings).set({ ...bookingUpdates, updatedAt: new Date() })
                .where(and(inArray(bookings.id, ids), eq(bookings.ownerId, ctx.user.id)));
              cascaded.add('event');
              if (bookingUpdates.eventDate || bookingUpdates.spaceName) {
                const { flagOverriddenClash, reconcileClashFlags } = await import('./doubleBookings');
                if (allowClash) for (const bid of ids) await flagOverriddenClash(ctx.user.id, bid);
                await reconcileClashFlags(ctx.user.id);
              }
            }
            const rsUpdates: Record<string, unknown> = {};
            // The date (and start time, when it has one), as bookings.update
            // does. The guest count and space follow below, separately.
            if (bookingUpdates.eventDate) {
              rsUpdates.eventDate = bookingUpdates.eventDate;
              const { startTimeOf } = await import('@shared/eventDate');
              const start = startTimeOf(bookingUpdates.eventDate as Date);
              if (start) rsUpdates.eventStartTime = start;
            }
            if (Object.keys(rsUpdates).length) {
              // Runsheets linked to the booking, or started from this enquiry
              // before a booking existed.
              const { changedElsewhere } = await import('./runsheetVersion');
              const r = await db.update(runsheets).set({ ...rsUpdates, ...changedElsewhere() })
                .where(and(eq(runsheets.ownerId, ctx.user.id), ids.length
                  ? or(inArray(runsheets.bookingId, ids), and(eq(runsheets.leadId, id), isNull(runsheets.bookingId)))
                  : and(eq(runsheets.leadId, id), isNull(runsheets.bookingId))))
                .returning({ id: runsheets.id });
              if (r.length) runsheetTouched = true;
            }
            // The space, to run sheet copies that still hold the old room
            // (match old value — server/runsheetSpace.ts). leads.update already
            // pushes space to the booking above; this reaches the run sheet.
            if (spaceName !== undefined) {
              const { syncRunsheetSpace } = await import('./runsheetSpace');
              const n = await syncRunsheetSpace(db, ctx.user.id, { leadId: id }, spaceBefore, spaceName);
              if (n > 0) runsheetTouched = true;
            }
            // Guests used to stop here: the runsheet's count was treated as
            // the kitchen's own final number, so the event and the run sheet
            // drifted apart (the kitchen cooked for the old number). It now
            // follows the event, as a run sheet edit already flows back to
            // it. The kitchen's concern is the food, and that is never
            // changed silently: lines still at the old count are reported
            // (foodRescale) for the person to update via fnb.rescaleGuests.
            const { syncRunsheetGuests } = await import('./runsheetGuests');
            foodRescale = await syncRunsheetGuests(db, ctx.user.id, { leadId: id }, guestsBefore, rest.guestCount);
            if (rest.guestCount !== undefined && guestsBefore !== rest.guestCount) runsheetTouched = true;
            // Proposals aren't auto-updated — warn when the guest count changed
            // and a proposal exists, so it isn't mistaken for current.
            if (rest.guestCount !== undefined && guestsBefore !== rest.guestCount) {
              const { proposals } = await import('../drizzle/schema');
              const [p] = await db.select({ id: proposals.id }).from(proposals)
                .where(and(eq(proposals.leadId, id), eq(proposals.ownerId, ctx.user.id))).limit(1);
              if (p) cascaded.add('proposals still show the old guests');
            }
          }
        }
        if (contactBefore) {
          const { getDb } = await import('./db');
          const db = await getDb();
          const { syncRunsheetContacts } = await import('./runsheetContacts');
          if (db) {
            const n = await syncRunsheetContacts(db, ctx.user.id, { leadId: id }, contactBefore,
              { firstName: rest.firstName, lastName: rest.lastName, email: rest.email, phone: rest.phone });
            if (n > 0) runsheetTouched = true;
          }
        }
        if (runsheetTouched) cascaded.add('run sheet');
        return { success: true, ...(foodRescale ? { foodRescale } : {}), ...(cascaded.size ? { cascaded: [...cascaded] } : {}) };
      }),

    activity: protectedProcedure
      .input(z.object({ leadId: z.number() }))
      .query(async ({ input, ctx }) => {
        return getLeadActivity(input.leadId, ctx.user.id);
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // Takes its proposals, events, runsheets, tasks, emails etc. with it,
        // in one transaction; refused if its event has payments or invoices.
        const { deleteLeadsCascade } = await import('./cascadeDelete');
        await deleteLeadsCascade(ctx.user.id, [input.id]);
        await (await import('./doubleBookings')).reconcileClashFlags(ctx.user.id);
        return { success: true };
      }),
    // Mark a lead as read (clears the unread badge)
    markRead: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { leads } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return { success: false };
        await db.update(leads)
          .set({ readAt: new Date() })
          .where(and(eq(leads.id, input.id), eq(leads.ownerId, ctx.user.id)));
        return { success: true };
      }),

    // Dedicated follow-up date setter (convenience wrapper around update)
    setFollowUpDate: protectedProcedure
      .input(z.object({
        id: z.number(),
        followUpDate: z.string().nullable(), // ISO date string or null to clear
      }))
      .mutation(async ({ input, ctx }) => {
        const { updateLead, addLeadActivity } = await import('./db');
        if (!(await getLeadById(input.id, ctx.user.id))) throw new Error('Lead not found');
        await updateLead(input.id, ctx.user.id, {
          followUpDate: input.followUpDate ? new Date(input.followUpDate) : null as any,
        });
        // The date is also a task in Tasks: create/move/remove it.
        { const { trySyncFollowUpTask } = await import('./followUpTask'); await trySyncFollowUpTask(ctx.user.id, input.id); }
        await addLeadActivity({
          leadId: input.id,
          ownerId: ctx.user.id,
          type: 'note',
          // NZ calendar day — the server runs in UTC, where a local-noon date
          // would print as the day before.
          content: input.followUpDate
            ? `Follow-up date set to ${new Date(input.followUpDate).toLocaleDateString('en-NZ', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Pacific/Auckland' })}`
            : 'Follow-up date cleared',
        });
        return { success: true };
      }),
    // Returns leads where followUpDate is in the past and status is still active
    overdue: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { leads } = await import('../drizzle/schema');
      const { eq, and, lte, isNotNull, notInArray, ne } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const now = new Date();
      const { leadDatePassed } = await import('../shared/followUp');
      const rows = await db.select().from(leads).where(
        and(
          eq(leads.ownerId, ctx.user.id),
          ne(leads.source, 'healthcheck'),
          isNotNull(leads.followUpDate),
          lte(leads.followUpDate, now),
          // 'booked' was renamed 'confirmed'; keep the old value for legacy rows.
          notInArray(leads.status, ['booked', 'confirmed', 'finished', 'lost', 'cancelled']),
        )
      ).orderBy(leads.followUpDate);
      // An enquiry whose event date has gone isn't overdue for a follow-up any more.
      return rows.filter(l => !leadDatePassed(l, now.getTime()));
    }),
    // Active leads that need a follow-up — overdue follow-up date OR gone idle in
    // their status — each tagged with the reason, most urgent first. Powers the
    // "needs follow-up" surface in the enquiries list.
    needsFollowUp: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { leads } = await import('../drizzle/schema');
      const { eq, and, ne } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [] as Array<any>;
      const rows = await db.select().from(leads).where(
        and(eq(leads.ownerId, ctx.user.id), ne(leads.source, 'healthcheck')),
      );
      const { leadFollowUpState, leadLastActivityMs } = await import('../shared/followUp');
      const nowMs = Date.now();
      return rows
        .map(l => ({ lead: l, fu: leadFollowUpState(l, nowMs) }))
        .filter(x => x.fu.needs)
        .map(x => ({ ...x.lead, followUpReason: x.fu.reason }))
        // Overdue (has a date that passed) before idle; within each, oldest first.
        .sort((a, b) => {
          if (a.followUpReason !== b.followUpReason) return a.followUpReason === 'overdue' ? -1 : 1;
          const ka = a.followUpDate ? new Date(a.followUpDate).getTime() : (leadLastActivityMs(a) ?? 0);
          const kb = b.followUpDate ? new Date(b.followUpDate).getTime() : (leadLastActivityMs(b) ?? 0);
          return ka - kb;
        });
    }),
    // Owner-triggered one-tap follow-up: email the enquirer a friendly nudge
    // (status-aware default, or a custom message) via the venue's own SMTP, and
    // schedule the next follow-up a week out so this lead leaves the
    // "needs follow-up" list. Same SMTP rules as the payment emails.
    sendFollowUp: protectedProcedure
      .input(z.object({ leadId: z.number(), message: z.string().max(2000).optional() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { leads, venueSettings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'DB not available' });
        const [lead] = await db.select().from(leads)
          .where(and(eq(leads.id, input.leadId), eq(leads.ownerId, ctx.user.id)));
        if (!lead) throw new TRPCError({ code: 'NOT_FOUND', message: 'Enquiry not found' });
        if (!lead.email) return { sent: false as const, reason: 'no_client_email' as const };
        const { buildVenueMailer } = await import('./paymentsEmail');
        const mailer = await buildVenueMailer(ctx.user.id);
        if (!mailer) return { sent: false as const, reason: 'smtp_not_configured' as const };
        const { escapeHtml: esc } = await import('./sanitizeHtml');
        const [vs] = await db.select({ name: venueSettings.name, primaryColor: venueSettings.primaryColor, notificationEmail: venueSettings.notificationEmail })
          .from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        const venueName = String(vs?.name ?? mailer.fromName);
        const accent = (vs?.primaryColor && /^#[0-9a-fA-F]{6}$/.test(vs.primaryColor)) ? vs.primaryColor : '#2D4A3E';
        const first = esc(lead.firstName ?? 'there');
        const clientName = [lead.firstName, lead.lastName].filter(Boolean).join(' ') || 'there';
        const quoted = lead.status === 'proposal_sent';
        const bodyHtml = input.message?.trim()
          ? esc(input.message.trim()).replace(/\n/g, '<br>')
          : quoted
            ? `I just wanted to follow up on the proposal we sent through${lead.eventType ? ` for your ${esc(lead.eventType)}` : ''} — have you had a chance to take a look? I'm happy to tweak anything or answer any questions.`
            : `I just wanted to check in on your enquiry${lead.eventType ? ` about a ${esc(lead.eventType)}` : ''} with us. We'd love to help make it happen — is there anything I can help with or any details you'd like to talk through?`;
        const bodyText = input.message?.trim()
          ? input.message.trim()
          : quoted
            ? `I just wanted to follow up on the proposal we sent through${lead.eventType ? ` for your ${lead.eventType}` : ''} — have you had a chance to take a look? I'm happy to tweak anything or answer any questions.`
            : `I just wanted to check in on your enquiry${lead.eventType ? ` about a ${lead.eventType}` : ''} with us. We'd love to help make it happen — is there anything I can help with?`;
        const subject = quoted ? `Following up on your proposal — ${venueName}` : `Following up on your enquiry — ${venueName}`;
        const html = `<div style="font-family:Georgia,'Times New Roman',serif;max-width:520px;margin:0 auto;color:#1f2430">
  <div style="background:${accent};color:#fff;padding:22px 26px;border-radius:10px 10px 0 0">
    <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;opacity:0.85;font-family:Arial,sans-serif">${esc(venueName)}</div>
    <div style="font-size:22px;font-weight:bold;margin-top:4px">Just checking in</div>
  </div>
  <div style="background:#fffdf9;border:1px solid #ece3d2;border-top:none;padding:22px 26px;border-radius:0 0 10px 10px">
    <p style="font-size:16px;margin:0 0 12px">Hi ${first},</p>
    <p style="font-size:15px;line-height:1.6;margin:0 0 16px">${bodyHtml}</p>
    <p style="font-size:15px;margin:16px 0 0">Warm regards,<br/><strong>${esc(venueName)}</strong></p>
  </div>
</div>`;
        const text = `Hi ${lead.firstName ?? 'there'},\n\n${bodyText}\n\nWarm regards,\n${venueName}`;
        const { leadMailHeaders, recordLeadMessage } = await import('./inbox');
        const threadHeaders = leadMailHeaders(mailer.venue, { leadId: lead.id, fromEmail: mailer.fromEmail, replyTo: mailer.fromEmail });
        // BCC the venue's notification inbox, same as email.send, so the
        // owner keeps a copy of every client email that goes out.
        const bcc = (vs?.notificationEmail || mailer.fromEmail).split(/[,;]+/).map(s => s.trim()).filter(Boolean);
        try {
          await mailer.transporter.sendMail({
            from: `"${mailer.fromName}" <${mailer.fromEmail}>`,
            to: `"${clientName}" <${lead.email}>`,
            bcc,
            subject, html, text,
            ...threadHeaders,
          });
        } catch (err) {
          console.error('[leads.sendFollowUp] send failed', err);
          return { sent: false as const, reason: 'send_failed' as const };
        }
        await recordLeadMessage({
          ownerId: ctx.user.id, leadId: lead.id, direction: 'out',
          fromEmail: mailer.fromEmail, fromName: mailer.fromName, toEmail: lead.email,
          subject, bodyText: text, messageId: threadHeaders.messageId,
        });
        // Push the next follow-up out a week so this lead clears the list.
        const nextFollowUp = new Date(Date.now() + 7 * 86_400_000);
        await db.update(leads)
          .set({ followUpDate: nextFollowUp })
          .where(and(eq(leads.id, input.leadId), eq(leads.ownerId, ctx.user.id)));
        { const { trySyncFollowUpTask } = await import('./followUpTask'); await trySyncFollowUpTask(ctx.user.id, input.leadId); }
        await recordVenueReply(ctx.user.id, input.leadId, { via: 'email', emailedClient: true });
        // Log it on the timeline (this also bumps lastActivityAt, so the lead
        // stops reading as "gone quiet").
        await addLeadActivity({
          leadId: input.leadId,
          ownerId: ctx.user.id,
          type: 'email',
          content: `Follow-up email sent to ${lead.email}\n\nSubject: ${subject}\n\n${text}`,
        });
        // Same rule as replying from the compose modal: a "new" lead you've
        // emailed is now contacted.
        let statusAdvanced = false;
        if (lead.status === 'new') {
          await updateLeadStatus(input.leadId, ctx.user.id, 'contacted');
          await addLeadActivity({
            leadId: input.leadId,
            ownerId: ctx.user.id,
            type: 'status_change',
            content: 'Status auto-advanced to contacted after follow-up email.',
          });
          statusAdvanced = true;
          const { onLeadStatusChanged } = await import('./automatedTasks');
          await onLeadStatusChanged(ctx.user.id, input.leadId, 'new', 'contacted');
        }
        return { sent: true as const, to: lead.email, nextFollowUp, statusAdvanced };
      }),
    // Returns leads with a followUpDate in the given month (for calendar display)
    followUpsByMonth: protectedProcedure
      .input(z.object({ year: z.number(), month: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { leads } = await import('../drizzle/schema');
        const { eq, and, gte, lt, isNotNull, ne } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const start = new Date(input.year, input.month - 1, 1);
        const end = new Date(input.year, input.month, 1);
        return db.select().from(leads).where(
          and(
            eq(leads.ownerId, ctx.user.id),
            ne(leads.source, 'healthcheck'),
            isNotNull(leads.followUpDate),
            gte(leads.followUpDate, start),
            lt(leads.followUpDate, end),
          )
        ).orderBy(leads.followUpDate);
      }),
    // Leads with eventDate in a given month (for calendar)
    eventsByMonth: protectedProcedure
      .input(z.object({ year: z.number(), month: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { leads } = await import('../drizzle/schema');
        const { eq, and, gte, lt, isNotNull, ne } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const start = new Date(input.year, input.month - 1, 1);
        const end = new Date(input.year, input.month, 1);
        return db.select().from(leads).where(
          and(
            eq(leads.ownerId, ctx.user.id),
            ne(leads.source, 'healthcheck'),
            isNotNull(leads.eventDate),
            gte(leads.eventDate, start),
            lt(leads.eventDate, end),
          )
        ).orderBy(leads.eventDate);
      }),
    // ── Client recognition, owners & template links ─────────────────────
    // Values for {{proposalLink}}, {{portalLink}}, {{enquiryFormLink}},
    // {{depositAmount}} and {{holdUntil}} in the compose window. Named
    // getTemplateLinks so staff logins are blocked by the "leads.get" prefix.
    getTemplateLinks: protectedProcedure
      .input(z.object({ leadId: z.number() }))
      .query(async ({ input, ctx }) => {
        const lead = await getLeadById(input.leadId, ctx.user.id);
        if (!lead) throw new TRPCError({ code: 'NOT_FOUND', message: 'Enquiry not found' });
        const { resolveTemplateLinks } = await import('./leadRetention');
        const links = await resolveTemplateLinks(ctx.user.id, lead);
        return { ...links, holdUntil: links.holdUntil ? links.holdUntil.toISOString() : null };
      }),
    // Past enquiries and bookings from the same client (email or phone).
    getClientHistory: protectedProcedure
      .input(z.object({ leadId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getClientHistory } = await import('./leadRetention');
        return getClientHistory(ctx.user.id, input.leadId);
      }),
    // Fold a duplicate enquiry into another from the same client.
    merge: protectedProcedure
      .input(z.object({ keepId: z.number(), mergeId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { mergeLeads } = await import('./leadRetention');
        return mergeLeads(ctx.user.id, input.keepId, input.mergeId);
      }),
    // Who looks after this lead: a team_members id, or null for unassigned.
    setOwner: protectedProcedure
      .input(z.object({ leadId: z.number(), teamMemberId: z.number().nullable(), notify: z.boolean().default(false) }))
      .mutation(async ({ input, ctx }) => {
        const { setLeadOwner } = await import('./leadRetention');
        return setLeadOwner(ctx.user.id, input.leadId, input.teamMemberId, input.notify);
      }),

    // Bulk update status for multiple leads
    bulkUpdateStatus: protectedProcedure
      .input(z.object({
        ids: z.array(z.number()).min(1),
        status: z.string(),
        lostReason: z.enum(LOST_REASON_KEYS).optional(),
        lostReasonNote: z.string().max(500).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb, addLeadActivity } = await import('./db');
        const { leads } = await import('../drizzle/schema');
        const { eq, and, inArray } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return { updated: 0 };
        // Rule: every event must have a space selected. For bulk transitions
        // into a live state, reject the whole batch if any selected lead is
        // missing a space — better to ask the user to fix the gaps than to
        // silently skip rows.
        if (['booked', 'confirmed', 'tentative'].includes(input.status)) {
          const rows = await db.select({ id: leads.id, spaceName: leads.spaceName })
            .from(leads)
            .where(and(inArray(leads.id, input.ids), eq(leads.ownerId, ctx.user.id)));
          const missing = rows.filter((r: any) => !r.spaceName?.trim()).map((r: any) => r.id);
          if (missing.length > 0) {
            throw new Error(`Please set an event space on ${missing.length} enquir${missing.length === 1 ? 'y' : 'ies'} before bulk-changing status to ${input.status}.`);
          }
        }
        // And a date before confirming (an event without one was made for "now").
        if (['booked', 'confirmed'].includes(input.status)) {
          const rows = await db.select({ id: leads.id, eventDate: leads.eventDate })
            .from(leads)
            .where(and(inArray(leads.id, input.ids), eq(leads.ownerId, ctx.user.id)));
          const undated = rows.filter(r => !r.eventDate).length;
          if (undated > 0) {
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: undated === 1 ? EVENT_DATE_REQUIRED : `Add the event date to ${undated} enquiries before confirming them.`,
            });
          }
        }
        // Double-booking guard: when the batch confirms or holds dates, check
        // each lead in turn (so two selected leads on the same date/space are
        // caught too) and skip the clashing ones instead of failing the batch.
        const isLost = input.status === 'lost';
        const reasonNote = isLost ? (input.lostReasonNote?.trim() || null) : null;
        let ids = input.ids;
        const skipped: { id: number; name: string; clashes: string[] }[] = [];
        const takesDate = ['booked', 'confirmed', 'tentative'].includes(input.status);
        const owned = await db.select().from(leads)
          .where(and(inArray(leads.id, input.ids), eq(leads.ownerId, ctx.user.id)));
        if (takesDate) {
          const { findClashes } = await import('./availability');
          const { clashSpace, startHoldFromStatusChange } = await import('./holds');
          ids = [];
          for (const lead of owned) {
            const already = input.status === 'tentative' ? lead.status === 'tentative' : ['booked', 'confirmed', 'finished'].includes(lead.status);
            if (!already && lead.eventDate) {
              const clashes = (await findClashes(ctx.user.id, clashSpace(lead))).filter(c => c.certainty === 'clash');
              if (clashes.length) {
                skipped.push({ id: lead.id, name: [lead.firstName, lead.lastName].filter(Boolean).join(' '), clashes: clashes.map(c => c.summary) });
                continue;
              }
            }
            // Confirming a cancelled/lost enquiry again brings its cancelled
            // event back, on its own date — clash-checked like the lead.
            const restorable = input.status !== 'tentative' && !already ? await cancelledBookingForLead(lead.id, ctx.user.id) : null;
            if (restorable) {
              const clashes = (await findClashes(ctx.user.id, restoreClashQuery(restorable))).filter(c => c.certainty === 'clash');
              if (clashes.length) {
                skipped.push({ id: lead.id, name: [lead.firstName, lead.lastName].filter(Boolean).join(' '), clashes: clashes.map(c => c.summary) });
                continue;
              }
            }
            await db.update(leads).set({ status: input.status })
              .where(and(eq(leads.id, lead.id), eq(leads.ownerId, ctx.user.id)));
            if (restorable) {
              await restoreCancelledBooking(restorable.id, ctx.user.id);
              const { linkLeadRunsheets } = await import('./runsheetLinks');
              await linkLeadRunsheets(db, ctx.user.id, lead.id, restorable.id);
            }
            if (input.status === 'tentative' && lead.status !== 'tentative') await startHoldFromStatusChange(ctx.user.id, lead);
            ids.push(lead.id);
          }
        } else {
          ids = owned.map(row => row.id);
          // Only update leads owned by this user
          await db.update(leads)
            .set({
              status: input.status,
              // Lost carries its reason; any other status clears it.
              lostReason: isLost ? (input.lostReason ?? null) : null,
              lostReasonNote: reasonNote,
              updatedAt: new Date(),
            })
            .where(and(inArray(leads.id, input.ids), eq(leads.ownerId, ctx.user.id)));
        }
        const reasonText = isLost && input.lostReason ? ` — ${lostReasonLabel(input.lostReason)}${reasonNote ? `: ${reasonNote}` : ''}` : '';
        // Leaving tentative ends any date hold.
        if (input.status !== 'tentative') {
          const { clearHoldFields } = await import('./holds');
          await clearHoldFields(ctx.user.id, owned.filter(l => l.status === 'tentative').map(l => l.id));
        }
        // Log activity for each lead (also bumps lastActivityAt)
        const changed = owned.filter(row => ids.includes(row.id));
        await Promise.all(changed.map(row =>
          addLeadActivity({
            leadId: row.id,
            ownerId: ctx.user.id,
            type: 'status_change',
            content: `Bulk status update: changed to ${input.status}${reasonText}`,
          })
        ));
        const { onLeadStatusChanged } = await import('./automatedTasks');
        const { trySyncFollowUpTask } = await import('./followUpTask');
        let ticked = 0;
        for (const row of changed) {
          // Moving a lead on from "new" counts as replying to it.
          if (row.status === 'new' && input.status !== 'new') ticked += (await recordVenueReply(ctx.user.id, row.id, { via: 'status' })).ticked.length;
          // Booked, finished, lost or cancelled: no follow-up task; back to open: one again.
          await trySyncFollowUpTask(ctx.user.id, row.id);
          await onLeadStatusChanged(ctx.user.id, row.id, row.status, input.status);
        }
        // ticked: rule tasks ticked off by the reply, for the toast.
        return { updated: changed.length, skipped, ticked };
      }),

    // Bulk import leads from CSV
    bulkCreate: protectedProcedure
      .input(z.array(z.object({
        firstName: z.string().min(1),
        lastName: z.string().optional(),
        email: z.string().optional(),
        phone: z.string().optional(),
        company: z.string().optional(),
        eventType: z.string().optional(),
        eventDate: z.string().optional(),
        guestCount: z.number().optional(),
        budget: z.number().optional(),
        message: z.string().optional(),
        status: z.string().optional(),
        source: z.string().optional(),
        internalNotes: z.string().optional(),
      })).min(1).max(500))
      .mutation(async ({ input, ctx }) => {
        const { createLead } = await import('./db');
        let imported = 0;
        const errors: string[] = [];
        for (const row of input) {
          try {
            await createLead({
              ownerId: ctx.user.id,
              firstName: row.firstName,
              lastName: row.lastName,
              email: row.email ?? '',
              phone: row.phone,
              company: row.company,
              eventType: row.eventType,
              eventDate: row.eventDate ? new Date(row.eventDate) : undefined,
              guestCount: row.guestCount,
              budget: row.budget?.toString() as any,
              message: row.message,
              internalNotes: row.internalNotes,
              source: row.source ?? "csv_import",
              status: row.status ?? "new",
            });
            imported++;
          } catch (err: any) {
            errors.push(`Row ${imported + errors.length + 1}: ${err?.message ?? 'Unknown error'}`);
          }
        }
        return { imported, errors };
      }),

    bulkDelete: protectedProcedure
      .input(z.object({ ids: z.array(z.number()).min(1) }))
      .mutation(async ({ input, ctx }) => {
        // Same cascade as a single delete, owner-scoped (another venue's ids
        // are ignored). If any selected event has money on it, nothing is
        // deleted and the message says how many to cancel instead.
        const { deleteLeadsCascade } = await import('./cascadeDelete');
        return { deleted: await deleteLeadsCascade(ctx.user.id, input.ids) };
      }),

    parseEnquiryText: protectedProcedure
      .input(z.object({ text: z.string().min(1).max(10_000) }))
      .mutation(async ({ input, ctx }) => {
        // Cap LLM spend per user — 30 parses / 5 min is plenty for real use.
        enforceRateLimit('ai:parseEnquiry', String(ctx.user.id), 30, 5 * 60_000);
        const { invokeLLM } = await import('./_core/llm');
        // Inject today's date so the LLM resolves vague dates ("13 May",
        // "next Saturday") into the next FUTURE occurrence rather than
        // defaulting to its training-cutoff year (which was giving us 2023).
        const today = new Date();
        const todayIso = today.toISOString().slice(0, 10);
        const todayYear = today.getFullYear();
        const prompt = `You are a venue event coordinator assistant. Parse the following text (an email, message, or event brief) and extract all relevant enquiry details.

Today's date is ${todayIso} (year ${todayYear}). Use this when resolving dates.

Return a JSON object with any of the following fields that are present in the text:
- "firstName": string — client's first name
- "lastName": string — client's last name
- "email": string — client's email address
- "phone": string — client's phone number
- "company": string — company or organisation name if mentioned
- "eventType": string — type of event (e.g. "Wedding", "Corporate Dinner", "Birthday", "Conference")
- "eventDate": string — ISO date format YYYY-MM-DD
- "guestCount": integer — number of guests
- "budget": number — budget in NZD if mentioned
- "spaceName": string — venue space or room name if mentioned
- "message": string — a concise 1-3 sentence summary of the enquiry capturing key details not covered by other fields

Rules:
- Only include fields that are clearly stated or strongly implied in the text
- For eventDate, convert any written date to YYYY-MM-DD format
- If the text gives a day/month but NO year, choose the NEXT future occurrence on or after today (${todayIso}). Never pick a past date unless the text explicitly states a past year.
- If a year is explicitly given (e.g. "May 2027"), use that year as-is.
- For guestCount, use the number mentioned (e.g. "80 guests" → 80)
- Do not invent or guess information not present in the text

Text to parse:
${input.text}

Return ONLY valid JSON. Example: {"firstName":"Jane","lastName":"Smith","email":"jane@example.com","eventType":"Wedding","eventDate":"${todayYear}-09-14","guestCount":80,"message":"Jane is enquiring about a Saturday wedding reception for 80 guests in September."}`;

        const response = await invokeLLM({
          messages: [
            { role: 'system', content: 'You are a helpful assistant that outputs valid JSON only.' },
            { role: 'user', content: prompt },
          ],
          response_format: { type: 'json_object' } as any,
        });
        const rawContent = response.choices?.[0]?.message?.content ?? '{}';
        try {
          const parsed = JSON.parse(typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent));
          return { success: true, data: parsed };
        } catch {
          return { success: false, data: {} };
        }
      }),
  }),
  // ─── Proposals ─────────────────────────────────────────────────────────────
  proposals: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      return getProposals(ctx.user.id);
    }),

    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input, ctx }) => {
        return getProposalById(input.id, ctx.user.id);
      }),

    byLead: protectedProcedure
      .input(z.object({ leadId: z.number() }))
      .query(async ({ input, ctx }) => {
        return getProposalsByLead(input.leadId, ctx.user.id);
      }),

    photos: proposalPhotosRouter,

    // Public: client views proposal by token
    getByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('proposal:getByToken', getRequestIp(ctx.req), 120, 60_000);
        let proposal = await getProposalByToken(input.token);
        if (!proposal) return null;
        // First open by the client: mark viewed, log it and alert the venue.
        // The venue's own login previewing the page doesn't count.
        if (proposal.status === "sent" && ctx.user?.id !== proposal.ownerId) {
          const { recordProposalViewed } = await import('./proposalResponses');
          if (await recordProposalViewed(proposal)) proposal = (await getProposalByToken(input.token)) ?? proposal;
        }
        // Also fetch venue settings for branding. Anyone with a proposal token
        // can reach this, so the page gets the public fields only.
        const venue = await getVenueSettings(proposal.ownerId);
        // Internal notes are staff-only; never hand them to the client.
        const { internalNotes: _internal, ...publicProposal } = proposal;
        const { proposalMenus } = await import('./proposalMenus');
        const menus = await proposalMenus(proposal.ownerId, proposal.lineItems);
        const { listProposalPhotos } = await import('./proposalPhotos');
        const photos = await listProposalPhotos(proposal.id);

        // When the venue has a custom branded proposal template, render it
        // server-side (sanitised, with the venue's data merged in) and hand the
        // client the finished HTML instead of the built-in layout. The raw
        // template is never shipped to the public page.
        let customHtml: string | null = null;
        const safeVenue = venue ? publicVenue(venue) : null;
        if (venue?.proposalTemplateEnabled && venue?.proposalTemplateHtml) {
          try {
            const { getDb } = await import('./db');
            const { leads: leadsTbl, proposalDrinks, quoteSettings, quoteItems } = await import('../drizzle/schema');
            const { eq } = await import('drizzle-orm');
            const { venueBrand } = await import('@shared/brand');
            const { renderProposalTemplate } = await import('./proposalTemplateRender');
            const db = await getDb();
            if (db) {
              const [leadRows, drinksRows, qSettingsRows, qItemRows] = await Promise.all([
                db.select().from(leadsTbl).where(eq(leadsTbl.id, proposal.leadId)).limit(1),
                db.select().from(proposalDrinks).where(eq(proposalDrinks.proposalId, proposal.id)).limit(1),
                db.select().from(quoteSettings).where(eq(quoteSettings.proposalId, proposal.id)).limit(1),
                db.select().from(quoteItems).where(eq(quoteItems.proposalId, proposal.id)).orderBy(quoteItems.sortOrder),
              ]);
              customHtml = renderProposalTemplate(venue.proposalTemplateHtml, {
                proposal, lead: leadRows[0] ?? null, venue, brand: venueBrand(venue), menus,
                drinks: drinksRows[0] ?? null,
                quoteData: qSettingsRows[0] ? { settings: qSettingsRows[0], items: qItemRows } : null,
                photos: photos.map((ph: any) => ({ src: `/api/proposal-photo/${input.token}/${ph.id}`, caption: ph.caption })),
              }, 'web');
            }
          } catch (err) {
            // A broken template must never take down the proposal page — fall
            // back to the built-in layout.
            console.error('[Proposal] custom template render failed:', err);
            customHtml = null;
          }
        }
        // The raw template never reaches the public page: it isn't one of the
        // public fields, and the rendered customHtml carries everything.
        return { proposal: publicProposal, venue: safeVenue, menus, photos, customHtml };
      }),

    // Live preview for the Brand Pack template editor: render the (unsaved)
    // HTML with representative sample data, in the venue's own branding.
    previewTemplate: protectedProcedure
      .input(z.object({ html: z.string().max(200000) }))
      .mutation(async ({ input, ctx }) => {
        const venue = await getVenueSettings(ctx.user.id);
        const { venueBrand } = await import('@shared/brand');
        const { renderProposalTemplate } = await import('./proposalTemplateRender');
        const sampleProposal = {
          title: "Sample Event Proposal",
          eventDate: new Date(Date.now() + 1000 * 60 * 60 * 24 * 45),
          expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 14),
          guestCount: 80,
          spaceName: "The Main Room",
          introMessage: "Thank you for considering us for your event — we'd love to host you. Here's everything we've put together.",
          termsAndConditions: "A 25% deposit secures your date. The balance is due 7 days before the event. Final numbers are confirmed 72 hours out.",
          lineItems: JSON.stringify([
            { description: "Venue hire", qty: 1, unitPrice: 2000, total: 2000 },
            { description: "Catering (per guest)", qty: 80, unitPrice: 50, total: 4000 },
          ]),
          subtotalNzd: "6000.00", taxNzd: "900.00", totalNzd: "6900.00",
          depositNzd: "1725.00", depositPercent: "25", taxPercent: "15",
          menuChoice: false,
        };
        const sampleLead = { firstName: "Jamie", lastName: "Rivera", email: "jamie@example.com", phone: "+64 21 555 0123", company: "" };
        const sampleDrinks = { barOption: "bar_tab", tabAmount: "1500", selectedDrinks: [], customDrinks: [{ name: "House Red", description: "NZ Pinot Noir" }], selectedSampleItems: [] };
        const html = renderProposalTemplate(input.html, {
          proposal: sampleProposal, lead: sampleLead, venue, brand: venueBrand(venue),
          menus: [], drinks: sampleDrinks, quoteData: null, photos: [],
        }, 'web');
        return { html };
      }),

    create: protectedProcedure
      .input(z.object({
        leadId: z.number(),
        // The same rule as update: a title of only spaces is no title.
        title: z.string().trim().min(1),
        introMessage: z.string().optional(),
        eventDate: z.string().optional(),
        eventEndDate: z.string().optional(),
        guestCount: z.number().optional(),
        spaceName: z.string().optional(),
        lineItems: z.array(z.object({
          description: z.string(),
          qty: z.number(),
          unitPrice: z.number(),
          total: z.number(),
        })).optional(),
        subtotalNzd: z.number().optional(),
        taxPercent: z.number().min(0).max(100).optional(),
        taxNzd: z.number().optional(),
        totalNzd: z.number().optional(),
        depositPercent: z.number().min(0).max(100).optional(),
        depositNzd: z.number().optional(),
        termsAndConditions: z.string().optional(),
        internalNotes: z.string().optional(),
        expiresAt: z.string().optional(),
        menuChoice: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ lead: input.leadId }, ctx.user.id);
        const token = nanoid(32);
        // With pricing lines, the money is worked out here from the lines —
        // never taken from the browser. (Defaults match the column defaults.)
        const money = input.lineItems ? proposalMoney(input.lineItems, input.taxPercent ?? 15, input.depositPercent ?? 25, input.menuChoice) : null;
        const proposal = await createProposal({
          ownerId: ctx.user.id,
          leadId: input.leadId,
          publicToken: token,
          title: input.title,
          status: "draft",
          introMessage: input.introMessage,
          eventDate: input.eventDate ? new Date(input.eventDate) : undefined,
          eventEndDate: input.eventEndDate ? new Date(input.eventEndDate) : undefined,
          guestCount: input.guestCount,
          spaceName: input.spaceName,
          lineItems: money ? JSON.stringify(money.lineItems) : undefined,
          subtotalNzd: (money ? money.subtotal : input.subtotalNzd)?.toString() as any,
          taxPercent: input.taxPercent?.toString() as any,
          taxNzd: (money ? money.tax : input.taxNzd)?.toString() as any,
          totalNzd: (money ? money.total : input.totalNzd)?.toString() as any,
          depositPercent: input.depositPercent?.toString() as any,
          depositNzd: (money ? money.deposit : input.depositNzd)?.toString() as any,
          termsAndConditions: input.termsAndConditions,
          internalNotes: input.internalNotes,
          expiresAt: input.expiresAt ? proposalExpiryInstant(input.expiresAt) : undefined,
          menuChoice: input.menuChoice === true,
        });
        return proposal;
      }),

    send: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const before = await getProposalById(input.id, ctx.user.id);
        if (!before) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposal not found' });
        if (before.status === 'accepted' || before.status === 'declined') {
          throw new TRPCError({ code: 'BAD_REQUEST', message: `This proposal was already ${before.status} by the client, so it can't be sent again. Start a new proposal instead.` });
        }
        if (before.expiresAt && new Date(before.expiresAt).getTime() < Date.now()) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: "This proposal's expiry date has passed. Set a new one before sending, or the client won't be able to accept it." });
        }
        await updateProposal(input.id, ctx.user.id, { status: "sent", sentAt: new Date() });
        const proposal = await getProposalById(input.id, ctx.user.id);
        let emailSent = false;
        let emailedTo: string | null = null;
        // Why the client did (or didn't) actually get an email. "sent" marks
        // the link as live and shareable; it must never be read as "delivered".
        let emailStatus: 'emailed' | 'not_configured' | 'no_client_email' | 'failed' = 'not_configured';
        let emailError: string | null = null;
        if (proposal) {
          const priorStatus = (await getLeadById(proposal.leadId, ctx.user.id))?.status;
          // A revised proposal for a booked or held event (a menu change, say)
          // mustn't send the enquiry back to "Proposal sent": its event stayed
          // confirmed while the enquiry looked unbooked, and leaving Tentative
          // would also release the date hold.
          const keepsStatus = ['booked', 'confirmed', 'finished', 'tentative'].includes(priorStatus ?? '');
          if (!keepsStatus) await updateLeadStatus(proposal.leadId, ctx.user.id, "proposal_sent");
          if (!keepsStatus) {
            const { onLeadStatusChanged } = await import('./automatedTasks');
            await onLeadStatusChanged(ctx.user.id, proposal.leadId, priorStatus, "proposal_sent");
          }
          // Set a follow-up a few days out so a quoted lead doesn't go cold —
          // sending a quote previously set no reminder at all. Only set one if
          // the lead doesn't already have a (future) follow-up pending.
          try {
            const { getDb } = await import('./db');
            const { leads, venueSettings } = await import('../drizzle/schema');
            const { eq } = await import('drizzle-orm');
            const db = await getDb();
            if (db) {
              const [lead] = await db.select({ followUpDate: leads.followUpDate })
                .from(leads).where(eq(leads.id, proposal.leadId)).limit(1);
              const hasFutureFollowUp = lead?.followUpDate && new Date(lead.followUpDate).getTime() > Date.now();
              if (!keepsStatus && !hasFutureFollowUp) {
                // Noon in the venue's time zone, three days on, like every date-only due date.
                const { dueAfterTrigger, VENUE_TZ } = await import('../shared/automatedTasks');
                const { FOLLOWUP_AFTER_QUOTE_DAYS } = await import('../shared/followUp');
                const [vs] = await db.select({ tz: venueSettings.timezone }).from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
                const followUpDate = new Date(dueAfterTrigger(Date.now(), FOLLOWUP_AFTER_QUOTE_DAYS, vs?.tz || VENUE_TZ));
                await db.update(leads).set({ followUpDate }).where(eq(leads.id, proposal.leadId));
                const { trySyncFollowUpTask } = await import('./followUpTask');
                await trySyncFollowUpTask(ctx.user.id, proposal.leadId);
              }
            }
          } catch (err) {
            console.error('[proposals.send] could not set follow-up date', err);
          }

          // Attempt to send email to client if SMTP configured. The send is
          // non-fatal — the proposal link is live either way — but we record
          // exactly what happened so "Sent" never silently means "delivered".
          if (proposal.publicToken) {
            try {
              const { getDb } = await import('./db');
              const { venueSettings, leads } = await import('../drizzle/schema');
              const { eq } = await import('drizzle-orm');
              const db = await getDb();
              if (db) {
                const [vs, lead] = await Promise.all([
                  db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1).then(r => r[0]),
                  db.select({ firstName: leads.firstName, lastName: leads.lastName, email: leads.email }).from(leads).where(eq(leads.id, proposal.leadId)).limit(1).then(r => r[0]),
                ]);
                const smtpReady = !!(vs?.smtpHost && vs?.smtpUser && vs?.smtpPass);
                if (!smtpReady) {
                  emailStatus = 'not_configured';
                } else if (!lead?.email) {
                  emailStatus = 'no_client_email';
                } else {
                  // SMTP is set up and we have an address — a failure here is a
                  // real delivery failure, not a config gap, so catch it on its
                  // own and mark the proposal as failed-to-email (not emailed).
                  try {
                    const nodemailer = await import('nodemailer');
                    const transporter = nodemailer.default.createTransport({
                      host: vs!.smtpHost!, port: vs!.smtpPort ?? 587,
                      secure: (vs!.smtpSecure ?? 0) === 1 || (vs!.smtpPort ?? 587) === 465,
                      auth: { user: vs!.smtpUser!, pass: vs!.smtpPass! },
                      tls: smtpTls(),
                    });
                    const proposalUrl = `${publicBaseUrl()}/proposal/${proposal.publicToken}`;
                    const fromName = vs!.smtpFromName ?? vs!.name ?? 'VenueFlowHQ';
                    const fromEmail = vs!.smtpFromEmail ?? vs!.smtpUser!;
                    const clientName = [lead.firstName, lead.lastName].filter(Boolean).join(' ');
                    const subject = `Your event proposal — ${proposal.title}`;
                    const text = `Hi ${lead.firstName},\n\nPlease find your event proposal here: ${proposalUrl}\n\nWarm regards,\n${fromName}`;
                    // With the inbox connected, replies also reach the polled
                    // mailbox; without it Reply-To stays unset (replies go to From).
                    const { leadMailHeaders, recordLeadMessage, inboxAddress } = await import('./inbox');
                    const threadHeaders = leadMailHeaders(vs, { leadId: proposal.leadId, fromEmail, replyTo: inboxAddress(vs) ? fromEmail : null });
                    await transporter.sendMail({
                      from: `"${fromName}" <${fromEmail}>`,
                      to: `"${clientName}" <${lead.email}>`,
                      subject,
                      html: `<p>Hi ${lead.firstName},</p><p>Please find your event proposal below:</p><p><a href="${proposalUrl}" style="background:#4f7942;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:bold;display:inline-block;">View Proposal</a></p><p>Or copy this link: <a href="${proposalUrl}">${proposalUrl}</a></p><p>This proposal includes pricing, details, and terms for your event. Please don't hesitate to reach out if you have any questions.</p><p>Warm regards,<br>${fromName}</p>`,
                      text,
                      ...threadHeaders,
                    });
                    emailSent = true;
                    emailStatus = 'emailed';
                    emailedTo = lead.email;
                    // Stamp the moment it actually left — null emailedAt is how
                    // every other surface tells "emailed" from "link only".
                    await updateProposal(input.id, ctx.user.id, { emailedAt: new Date() });
                    await recordLeadMessage({
                      ownerId: ctx.user.id, leadId: proposal.leadId, direction: 'out',
                      fromEmail, fromName, toEmail: lead.email, subject, bodyText: text,
                      messageId: threadHeaders.messageId,
                    });
                  } catch (sendErr: any) {
                    emailStatus = 'failed';
                    emailError = sendErr?.message ? String(sendErr.message).slice(0, 300) : 'Unknown error';
                    console.error('[ProposalSend] Email delivery failed:', sendErr);
                  }
                }
              }
            } catch (emailErr) {
              // The surrounding lookups failed (DB, settings). Treat it as a
              // send failure rather than silently claiming success.
              emailStatus = 'failed';
              emailError = (emailErr as any)?.message ? String((emailErr as any).message).slice(0, 300) : 'Unknown error';
              console.error('[ProposalSend] Email error (non-fatal):', emailErr);
            }
          }

          // One honest activity entry describing what actually happened, so the
          // owner never has to guess whether the client was emailed.
          const sentActivity =
            emailStatus === 'emailed'
              ? `Proposal "${proposal.title}" emailed to ${emailedTo}`
              : emailStatus === 'not_configured'
                ? `Proposal "${proposal.title}" marked sent — not emailed (email isn't set up). Copy the client link to send it.`
                : emailStatus === 'no_client_email'
                  ? `Proposal "${proposal.title}" marked sent — not emailed (no email address on this enquiry). Copy the client link to send it.`
                  : `Proposal "${proposal.title}" marked sent — the email failed to send${emailError ? ` (${emailError})` : ''}. Copy the client link to send it.`;
          await addLeadActivity({
            leadId: proposal.leadId,
            ownerId: ctx.user.id,
            type: "proposal_sent",
            content: sentActivity,
          });

          // Emailing a proposal is a reply. One that wasn't emailed still moved
          // the enquiry off "new", which counts as the first reply.
          if (emailSent) await recordVenueReply(ctx.user.id, proposal.leadId, { via: 'proposal', emailedClient: true });
          else if (priorStatus === 'new' && !keepsStatus) await recordVenueReply(ctx.user.id, proposal.leadId, { via: 'status' });
        }
        // emailSent is only true when the client was actually emailed — the UI
        // must not claim "sent" when SMTP isn't set up or the send failed.
        // emailStatus distinguishes why it wasn't emailed so the UI can tell
        // the owner what to do (set up email / add an address / retry).
        return { success: true, token: proposal?.publicToken, emailSent, emailedTo, emailStatus, emailError };
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        // As on create: a saved proposal's title could be cleared and saved.
        title: z.string().trim().min(1).optional(),
        introMessage: z.string().optional(),
        lineItems: z.array(z.object({
          description: z.string(),
          qty: z.number(),
          unitPrice: z.number(),
          total: z.number(),
        })).optional(),
        // Still accepted from older browsers but ignored: the money is worked
        // out here from the lines, GST % and deposit %.
        subtotalNzd: z.number().optional(),
        taxPercent: z.number().min(0).max(100).optional(),
        taxNzd: z.number().optional(),
        totalNzd: z.number().optional(),
        depositPercent: z.number().min(0).max(100).optional(),
        depositNzd: z.number().optional(),
        termsAndConditions: z.string().optional(),
        spaceName: z.string().optional(),
        guestCount: z.number().optional(),
        eventDate: z.string().optional(),
        internalNotes: z.string().optional(),
        // "" clears the expiry; a YYYY-MM-DD date runs to the end of that NZ day.
        expiresAt: z.string().optional(),
        menuChoice: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { id, lineItems, eventDate, expiresAt, subtotalNzd: _subtotal, taxPercent, taxNzd: _tax, totalNzd: _total, depositPercent, depositNzd: _deposit, ...rest } = input;
        const existing = await getProposalById(id, ctx.user.id);
        if (!existing) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposal not found' });
        // The client answered this version — it stays exactly as they saw it.
        if (isProposalLocked(existing.status)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: proposalLockedMessage(existing.status) });
        }
        // Re-total whenever the lines, GST % or deposit % change, filling in
        // whichever wasn't sent from what's saved.
        let money: ReturnType<typeof proposalMoney> | null = null;
        if (lineItems || taxPercent !== undefined || depositPercent !== undefined || rest.menuChoice !== undefined) {
          let savedLines: Array<{ description: string; qty: number; unitPrice: number; total: number }> = [];
          try {
            const parsed = JSON.parse(existing.lineItems ?? "[]");
            if (Array.isArray(parsed)) savedLines = parsed;
          } catch { /* no usable saved lines */ }
          money = proposalMoney(
            lineItems ?? savedLines,
            taxPercent ?? Number(existing.taxPercent ?? 15),
            depositPercent ?? Number(existing.depositPercent ?? 25),
            rest.menuChoice ?? existing.menuChoice,
          );
        }
        const nextExpiry = expiresAt === undefined ? undefined : expiresAt ? proposalExpiryInstant(expiresAt) : null;
        // Moving the expiry into the future re-opens an expired proposal.
        const reopen = existing.status === 'expired' && nextExpiry && nextExpiry.getTime() > Date.now();
        await updateProposal(id, ctx.user.id, {
          ...rest,
          ...(nextExpiry !== undefined ? { expiresAt: nextExpiry } : {}),
          ...(reopen ? { status: existing.viewedAt ? 'viewed' as const : 'sent' as const } : {}),
          updatedAt: new Date(),
          lineItems: lineItems && money ? JSON.stringify(money.lineItems) : undefined,
          eventDate: eventDate ? new Date(eventDate) : undefined,
          taxPercent: taxPercent?.toString() as any,
          depositPercent: depositPercent?.toString() as any,
          ...(money ? {
            subtotalNzd: money.subtotal.toString() as any,
            taxNzd: money.tax.toString() as any,
            totalNzd: money.total.toString() as any,
            depositNzd: money.deposit.toString() as any,
          } : {}),
        });
        return { success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // Takes its quote items, drinks and quote settings too, so the
        // client's link stops working. An accepted proposal is refused.
        const { deleteProposalCascade } = await import('./cascadeDelete');
        await deleteProposalCascade(ctx.user.id, input.id);
        return { success: true };
      }),

    // Save drinks selection for a proposal
    saveDrinks: protectedProcedure
      .input(z.object({
        proposalId: z.number(),
        barOption: z.enum(["bar_tab", "cash_bar", "bar_tab_then_cash", "unlimited"]),
        tabAmount: z.number().optional(),
        selectedDrinks: z.array(z.string()),
        customDrinks: z.array(z.object({
          name: z.string(),
          description: z.string().optional(),
          price: z.number().optional(),
        })),
        selectedSampleItems: z.array(z.string()).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { proposalDrinks } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB unavailable');
        // Verify proposal belongs to owner
        const proposal = await getProposalById(input.proposalId, ctx.user.id);
        if (!proposal) throw new Error('Not found');
        if (isProposalLocked(proposal.status)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: proposalLockedMessage(proposal.status) });
        }
        // Upsert
        const existing = await db.select().from(proposalDrinks)
          .where(and(eq(proposalDrinks.proposalId, input.proposalId), eq(proposalDrinks.ownerId, ctx.user.id)))
          .limit(1);
        if (existing.length > 0) {
          await db.update(proposalDrinks)
            .set({
              barOption: input.barOption,
              tabAmount: input.tabAmount?.toString() as any,
              selectedDrinks: input.selectedDrinks,
              customDrinks: input.customDrinks,
              selectedSampleItems: input.selectedSampleItems ?? [],
            })
            .where(eq(proposalDrinks.proposalId, input.proposalId));
        } else {
          await db.insert(proposalDrinks).values({
            proposalId: input.proposalId,
            ownerId: ctx.user.id,
            barOption: input.barOption,
            tabAmount: input.tabAmount?.toString() as any,
            selectedDrinks: input.selectedDrinks,
            customDrinks: input.customDrinks,
            selectedSampleItems: input.selectedSampleItems ?? [],
          });
        }
        return { success: true };
      }),
    // Get drinks selection for a proposal (protected)
    getDrinks: protectedProcedure
      .input(z.object({ proposalId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { proposalDrinks } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const rows = await db.select().from(proposalDrinks)
          .where(and(eq(proposalDrinks.proposalId, input.proposalId), eq(proposalDrinks.ownerId, ctx.user.id)))
          .limit(1);
        return rows[0] ?? null;
      }),
    // Get drinks selection by public token (for proposal view)
    getDrinksByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input }) => {
        const proposal = await getProposalByToken(input.token);
        if (!proposal) return null;
        const { getDb } = await import('./db');
        const { proposalDrinks } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const rows = await db.select().from(proposalDrinks)
          .where(eq(proposalDrinks.proposalId, proposal.id))
          .limit(1);
        return rows[0] ?? null;
      }),
    // Public: client responds to proposal. The token is the auth; the checks,
    // the booking and the venue alerts live in proposalResponses.ts.
    respond: publicProcedure
      .input(z.object({
        token: z.string(),
        action: z.enum(["accepted", "declined"]),
        clientMessage: z.string().max(2000).optional(),
        declineReason: z.string().max(2000).optional(),
        chosenMenu: z.string().max(300).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('proposal:respond', getRequestIp(ctx.req), 20, 5 * 60_000);
        const { respondToProposal } = await import('./proposalResponses');
        return respondToProposal(input);
      }),
  }),

  // ─── Bookings ──────────────────────────────────────────────────────────────
  // Titles for calendar DAYS, not events ("Robbie Williams concert day").
  dayNotes: router({
    list: protectedProcedure
      .input(z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { dayNotes } = await import('../drizzle/schema');
        const { eq, and, gte, lte } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        return db.select({ date: dayNotes.date, title: dayNotes.title }).from(dayNotes)
          .where(and(eq(dayNotes.ownerId, ctx.user.id), gte(dayNotes.date, input.from), lte(dayNotes.date, input.to)))
          .orderBy(dayNotes.date);
      }),
    /** Set a day's title; an empty title removes it. */
    set: protectedProcedure
      .input(z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        title: z.string().max(120),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { dayNotes } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const title = input.title.replace(/\s+/g, ' ').trim();
        if (!title) {
          await db.delete(dayNotes).where(and(eq(dayNotes.ownerId, ctx.user.id), eq(dayNotes.date, input.date)));
          return { date: input.date, title: null };
        }
        await db.insert(dayNotes).values({ ownerId: ctx.user.id, date: input.date, title })
          .onConflictDoUpdate({ target: [dayNotes.ownerId, dayNotes.date], set: { title, updatedAt: new Date() } });
        return { date: input.date, title };
      }),
  }),

  // ─── Global finder (Cmd/Ctrl-K and the Enquiries search) ─────────────────
  // Not on the staff denylist (they may search events), so the staff limits
  // live in searchGlobal itself: events only, no contact details.
  search: router({
    global: protectedProcedure
      .input(z.object({ q: z.string().max(100), limit: z.number().int().min(1).max(50).default(8) }))
      .query(async ({ input, ctx }) => {
        const { searchGlobal } = await import('./globalSearch');
        return searchGlobal(ctx.user.id, input.q, { staff: ctx.isStaff, limit: input.limit });
      }),
  }),

  bookings: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      return getBookings(ctx.user.id);
    }),

    /**
     * The events between two dates (inclusive, in the venue's time zone), for
     * printing their run sheets in one go. Cancelled events are left out.
     */
    forPrint: protectedProcedure
      .input(z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { venueSettings, bookings: bookingsTable } = await import('../drizzle/schema');
        const { eq, and, gte, lte, ne } = await import('drizzle-orm');
        const { zonedDayBoundUtc } = await import('@shared/tz');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [vs] = await db.select({ timezone: venueSettings.timezone }).from(venueSettings)
          .where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        const tz = vs?.timezone || 'Pacific/Auckland';
        const rows = await db.select().from(bookingsTable)
          .where(and(
            eq(bookingsTable.ownerId, ctx.user.id),
            ne(bookingsTable.status, 'cancelled'),
            gte(bookingsTable.eventDate, zonedDayBoundUtc(input.from, tz, 'start')),
            lte(bookingsTable.eventDate, zonedDayBoundUtc(input.to, tz, 'end')),
          ))
          .orderBy(bookingsTable.eventDate);
        return rows.map(b => ({
          id: b.id,
          name: [b.firstName, b.lastName].filter(Boolean).join(' ') || 'Unnamed event',
          eventDate: b.eventDate,
          eventType: b.eventType ?? null,
          spaceName: b.spaceName ?? null,
          guestCount: b.guestCount ?? null,
          status: b.status,
        }));
      }),

    /**
     * Returns the booking row for a given leadId. If the lead has status
     * "booked"/"confirmed" but no booking row exists yet (legacy leads), one
     * is auto-created so the rich event drawer can show full quick actions.
     */
    ensureForLead: protectedProcedure
      // allowClash: the user has seen the date-clash warning and chosen to go ahead.
      .input(z.object({ leadId: z.number(), allowClash: z.boolean().optional() }))
      .mutation(({ input, ctx }) => withKeyedLock(`ensureForLead:${ctx.user.id}:${input.leadId}`, async () => {
        // One at a time per enquiry: two calls arriving together (a click that reaches
        // two handlers) both saw "no event yet" and each made one — a duplicate.
        const existing = await getBookings(ctx.user.id);
        const found = existing.find((b: any) => b.leadId === input.leadId && b.status !== 'cancelled')
          ?? existing.find((b: any) => b.leadId === input.leadId);
        if (found && found.status !== 'cancelled') return found;
        const lead = await getLeadById(input.leadId, ctx.user.id);
        if (!lead) throw new Error('Lead not found');
        const leadBooked = ['booked', 'confirmed', 'finished'].includes(lead.status ?? '');
        if (found && !leadBooked) return found;
        if (!leadBooked) {
          throw new Error('Lead is not booked yet');
        }
        // The enquiry is booked but its event was cancelled (e.g. it went to
        // Lost and back): bring that event back, after the same clash check
        // as everywhere else, rather than handing back a cancelled booking.
        if (found) {
          const { findClashes, assertNoClashes } = await import('./availability');
          assertNoClashes(await findClashes(ctx.user.id, restoreClashQuery(found)), input.allowClash);
          const status = lead.status === 'finished' ? 'finished' : 'confirmed';
          await restoreCancelledBooking(found.id, ctx.user.id, status);
          const { linkLeadRunsheets } = await import('./runsheetLinks');
          await linkLeadRunsheets(null, ctx.user.id, input.leadId, found.id);
          if (input.allowClash) {
            const { flagOverriddenClash } = await import('./doubleBookings');
            await flagOverriddenClash(ctx.user.id, found.id);
          }
          return { ...found, status };
        }
        // Rule: every event must have a space selected.
        if (!lead.spaceName?.trim()) {
          throw new Error('Please set an event space on this enquiry before opening the event.');
        }
        // And a date: without one the event was made for "now" and closed
        // as finished the next day.
        if (!lead.eventDate) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: EVENT_DATE_REQUIRED });
        }
        const created = await createBooking({
          ownerId: ctx.user.id,
          leadId: input.leadId,
          firstName: lead.firstName,
          lastName: lead.lastName ?? undefined,
          email: lead.email,
          eventType: lead.eventType ?? undefined,
          eventDate: lead.eventDate,
          eventEndDate: lead.eventEndDate ?? undefined,
          guestCount: lead.guestCount ?? undefined,
          spaceName: lead.spaceName,
          status: lead.status === 'finished' ? 'finished' : 'confirmed',
        } as any);
        // A run sheet already started from the enquiry belongs to this event.
        if (created) {
          const { linkLeadRunsheets } = await import('./runsheetLinks');
          await linkLeadRunsheets(null, ctx.user.id, input.leadId, (created as any).id);
        }
        // A lead added straight in as Confirmed lands here (no status change
        // fired the rule). Keyed by lead, so a lead already confirmed via
        // updateStatus doesn't get the task twice. Past events (legacy rows
        // backfilled on open) are skipped.
        const eventAhead = !lead.eventDate || new Date(lead.eventDate).getTime() >= Date.now() - 86_400_000;
        if (created && lead.status !== 'finished' && eventAhead) {
          const { fireTaskRules } = await import('./automatedTasks');
          await fireTaskRules(ctx.user.id, { trigger: 'on_booking_confirmed', leadId: input.leadId, bookingId: (created as any).id });
        }
        return created;
      })),

    /**
     * Bookings whose event ended ≥2 days ago and have no actualSpend recorded
     * yet — surfaced as a prompt on the Overview so the user records what was
     * actually spent. Dismissible per-booking via spendPromptDismissedAt.
     */
    pendingSpend: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { bookings } = await import('../drizzle/schema');
      const { eq, inArray, and, isNull, lte, or, sql } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const cutoff = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      const rows = await db.select().from(bookings).where(and(
        eq(bookings.ownerId, ctx.user.id),
        inArray(bookings.status, ['confirmed', 'finished']),
        isNull(bookings.actualSpend),
        isNull(bookings.spendPromptDismissedAt),
        // event finished — use eventEndDate if set, otherwise eventDate
        or(
          and(sql`${bookings.eventEndDate} IS NOT NULL`, lte(bookings.eventEndDate, cutoff)),
          and(isNull(bookings.eventEndDate), lte(bookings.eventDate, cutoff)),
        )!,
      ));
      // newest events first
      rows.sort((a: any, b: any) => +new Date(b.eventDate) - +new Date(a.eventDate));
      return rows.slice(0, 10);
    }),

    recordActualSpend: protectedProcedure
      .input(z.object({
        id: z.number(),
        actualSpend: z.number().nullable(),
        actualSpendNotes: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.update(bookings).set({
          actualSpend: input.actualSpend !== null ? String(input.actualSpend) : null,
          actualSpendNotes: input.actualSpendNotes ?? null,
          actualSpendRecordedAt: new Date(),
        }).where(and(eq(bookings.id, input.id), eq(bookings.ownerId, ctx.user.id)));
        return { success: true };
      }),

    dismissSpendPrompt: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.update(bookings).set({ spendPromptDismissedAt: new Date() })
          .where(and(eq(bookings.id, input.id), eq(bookings.ownerId, ctx.user.id)));
        return { success: true };
      }),

    /** Mint (or return existing) public token used as the live event-pack URL. */
    getOrCreateBeoToken: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [row] = await db.select().from(bookings)
          .where(and(eq(bookings.id, input.id), eq(bookings.ownerId, ctx.user.id))).limit(1);
        if (!row) throw new Error('Booking not found');
        if (row.beoShareToken) return { token: row.beoShareToken };
        const { randomBytes } = await import('crypto');
        const token = randomBytes(20).toString('hex');
        await db.update(bookings).set({ beoShareToken: token })
          .where(and(eq(bookings.id, input.id), eq(bookings.ownerId, ctx.user.id)));
        return { token };
      }),

    revokeBeoToken: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.update(bookings).set({ beoShareToken: null })
          .where(and(eq(bookings.id, input.id), eq(bookings.ownerId, ctx.user.id)));
        return { success: true };
      }),

    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const result = await db.select().from(bookings)
          .where(and(eq(bookings.id, input.id), eq(bookings.ownerId, ctx.user.id)))
          .limit(1);
        return result[0] ?? null;
      }),
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        firstName: z.string().optional(),
        lastName: z.string().optional(),
        email: z.string().optional(),
        eventType: z.string().optional(),
        eventDate: z.string().optional(),
        eventEndDate: z.string().nullable().optional(),
        guestCount: z.number().nullable().optional(),
        spaceName: z.string().nullable().optional(),
        totalNzd: z.number().nullable().optional(),
        depositNzd: z.number().nullable().optional(),
        depositPaid: z.boolean().optional(),
        depositRequired: z.boolean().optional(),
        minimumSpend: z.number().nullable().optional(),
        status: z.enum(['confirmed', 'tentative', 'cancelled', 'finished']).optional(),
        notes: z.string().nullable().optional(),
        // Payments board — food/drinks workflow stream statuses.
        foodStatus: z.enum(['to_invoice', 'invoiced', 'paid', 'on_night']).optional(),
        drinksStatus: z.enum(['on_night', 'to_invoice', 'invoiced', 'paid']).nullable().optional(),
        // Billing TERMS — how the event is charged, printed on the BEO.
        // Separate from the statuses above, which track whether it's been paid.
        billingFood: z.enum(['invoiced_prior', 'on_night', 'in_minimum', 'none', 'contra', 'custom']).nullable().optional(),
        billingDrinks: z.enum(['invoiced_after', 'on_night', 'prepaid_tab', 'cash_bar', 'tab_then_cash', 'contra', 'custom']).nullable().optional(),
        // The sentence printed when food / drinks billing is "custom".
        billingFoodCustom: z.string().max(300).nullable().optional(),
        billingDrinksCustom: z.string().max(300).nullable().optional(),
        billingDepositApplied: z.enum(['drinks', 'food', 'total', 'none']).nullable().optional(),
        billingNote: z.string().nullable().optional(),
        // The user has seen the date-clash warning and chosen to go ahead.
        allowClash: z.boolean().optional(),
        // Sent by the run sheet builder when the guest count is typed there:
        // that sheet takes the new count as the builder's own save, not as
        // "changed somewhere else" (server/runsheetGuests.ts).
        runsheetEditor: z.object({ runsheetId: z.number().int(), editorId: z.string().max(64), expectedVersion: z.number().int().optional() }).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, allowClash, runsheetEditor, ...rest } = input;
        // Double-booking guard: moving a live event to a new date, time or
        // space — or bringing a cancelled one back — checks the calendar.
        if (rest.eventDate !== undefined || rest.eventEndDate !== undefined || rest.spaceName !== undefined || rest.status !== undefined) {
          const [cur] = await db.select().from(bookings)
            .where(and(eq(bookings.id, id), eq(bookings.ownerId, ctx.user.id))).limit(1);
          if (cur) {
            const start = rest.eventDate !== undefined ? new Date(rest.eventDate) : cur.eventDate;
            const end = rest.eventEndDate !== undefined ? (rest.eventEndDate ? new Date(rest.eventEndDate) : null) : cur.eventEndDate;
            const space = rest.spaceName !== undefined ? rest.spaceName : cur.spaceName;
            const finalStatus = rest.status ?? cur.status;
            const moved = start.getTime() !== cur.eventDate.getTime()
              || (end?.getTime() ?? null) !== (cur.eventEndDate?.getTime() ?? null)
              || (space ?? '').trim() !== (cur.spaceName ?? '').trim();
            const revived = cur.status === 'cancelled' && finalStatus !== 'cancelled';
            if (['confirmed', 'tentative'].includes(finalStatus) && (moved || revived)) {
              const { findClashes, assertNoClashes } = await import('./availability');
              assertNoClashes(await findClashes(ctx.user.id, {
                start, end, spaceName: space, excludeBookingId: id, excludeLeadId: cur.leadId,
              }), allowClash);
            }
          }
        }
        // Prior status, captured before the update so the deposit-prompt email
        // only fires on a real transition INTO "confirmed" (not on every save).
        let priorBookingStatus: string | null = null;
        // Rule: every event must have a space selected. Block any update that
        // would either clear the space or set the booking to a live status
        // (confirmed/tentative) while no space is set on the row.
        if (rest.spaceName !== undefined && !rest.spaceName?.trim()) {
          throw new Error('Every event must have a space — pick one instead of clearing it.');
        }
        if (rest.status === 'confirmed' || rest.status === 'tentative') {
          const [current] = await db.select({ spaceName: bookings.spaceName, status: bookings.status })
            .from(bookings)
            .where(and(eq(bookings.id, id), eq(bookings.ownerId, ctx.user.id)))
            .limit(1);
          priorBookingStatus = current?.status ?? null;
          const finalSpace = rest.spaceName !== undefined ? rest.spaceName : current?.spaceName;
          if (!finalSpace?.trim()) {
            throw new Error('Please select an event space before changing this event to ' + rest.status + '.');
          }
        }
        const updates: Record<string, unknown> = {};
        if (rest.firstName !== undefined) updates.firstName = rest.firstName;
        if (rest.lastName !== undefined) updates.lastName = rest.lastName;
        if (rest.email !== undefined) updates.email = rest.email;
        if (rest.eventType !== undefined) updates.eventType = rest.eventType;
        if (rest.eventDate !== undefined) updates.eventDate = new Date(rest.eventDate);
        if (rest.eventEndDate !== undefined) updates.eventEndDate = rest.eventEndDate ? new Date(rest.eventEndDate) : null;
        if (rest.guestCount !== undefined) updates.guestCount = rest.guestCount;
        if (rest.spaceName !== undefined) updates.spaceName = rest.spaceName;
        if (rest.totalNzd !== undefined) updates.totalNzd = rest.totalNzd !== null ? String(rest.totalNzd) : null;
        if (rest.depositNzd !== undefined) updates.depositNzd = rest.depositNzd !== null ? String(rest.depositNzd) : null;
        if (rest.depositPaid !== undefined) updates.depositPaid = rest.depositPaid;
        if (rest.depositRequired !== undefined) {
          updates.depositRequired = rest.depositRequired;
          // Marking the deposit as not required also clears the paid
          // flag so the badge can't show a stale "✓ paid" for a
          // booking the venue isn't collecting a deposit on.
          if (rest.depositRequired === false) updates.depositPaid = false;
        }
        if (rest.minimumSpend !== undefined) updates.minimumSpend = rest.minimumSpend !== null ? String(rest.minimumSpend) : null;
        if (rest.status !== undefined) updates.status = rest.status;
        if (rest.notes !== undefined) updates.notes = rest.notes;
        if (rest.foodStatus !== undefined) updates.foodStatus = rest.foodStatus;
        if (rest.drinksStatus !== undefined) updates.drinksStatus = rest.drinksStatus;
        if (rest.billingFood !== undefined) {
          updates.billingFood = rest.billingFood;
          // Same rule as drinks below: food charged on the night is not "to
          // invoice". Only the untouched default moves; an operator-advanced
          // status (invoiced/paid) is real progress and is left alone.
          if (rest.billingFood === 'on_night' && rest.foodStatus === undefined) {
            const [cur] = await db.select({ foodStatus: bookings.foodStatus })
              .from(bookings).where(and(eq(bookings.id, id), eq(bookings.ownerId, ctx.user.id))).limit(1);
            if (!cur?.foodStatus || cur.foodStatus === 'to_invoice') updates.foodStatus = 'on_night';
          }
        }
        if (rest.billingDrinks !== undefined) {
          updates.billingDrinks = rest.billingDrinks;
          // Keep the Payments board from contradicting the arrangement. Picking
          // "settled on the night" (or a cash bar) and leaving the stream on its
          // untouched default printed "To invoice" beside "settled on the
          // night" — two opposite instructions for the same money. Only the
          // untouched default is moved: a status the operator has advanced to
          // invoiced or paid is real progress and is left alone.
          const neverInvoicedAhead = ['on_night', 'cash_bar', 'tab_then_cash'].includes(rest.billingDrinks ?? '');
          if (neverInvoicedAhead && rest.drinksStatus === undefined) {
            const [cur] = await db.select({ drinksStatus: bookings.drinksStatus })
              .from(bookings).where(and(eq(bookings.id, id), eq(bookings.ownerId, ctx.user.id))).limit(1);
            if (!cur?.drinksStatus || cur.drinksStatus === 'to_invoice') updates.drinksStatus = 'on_night';
          }
        }
        if (rest.billingDepositApplied !== undefined) updates.billingDepositApplied = rest.billingDepositApplied;
        if (rest.billingNote !== undefined) updates.billingNote = rest.billingNote?.trim() || null;
        if (rest.billingFoodCustom !== undefined) updates.billingFoodCustom = rest.billingFoodCustom?.trim() || null;
        if (rest.billingDrinksCustom !== undefined) updates.billingDrinksCustom = rest.billingDrinksCustom?.trim() || null;
        // The guest count before this edit, to tell whether it changed.
        let guestsBefore: number | null | undefined;
        if (rest.guestCount !== undefined) {
          const [cur] = await db.select({ guestCount: bookings.guestCount }).from(bookings)
            .where(and(eq(bookings.id, id), eq(bookings.ownerId, ctx.user.id))).limit(1);
          guestsBefore = cur?.guestCount ?? null;
        }
        // The space before this edit, so run sheet copies that still hold it
        // follow the change (server/runsheetSpace.ts).
        let spaceBefore: string | null | undefined;
        if (rest.spaceName !== undefined) {
          const [cur] = await db.select({ spaceName: bookings.spaceName }).from(bookings)
            .where(and(eq(bookings.id, id), eq(bookings.ownerId, ctx.user.id))).limit(1);
          spaceBefore = cur?.spaceName ?? null;
        }
        // The client's contact before this edit, for run sheet copies of it.
        let contactBefore: { firstName: string | null; lastName: string | null; email: string | null; leadId: number | null } | undefined;
        if (rest.firstName !== undefined || rest.lastName !== undefined || rest.email !== undefined) {
          if (rest.firstName !== undefined && !rest.firstName.trim()) throw new Error('First name is required.');
          [contactBefore] = await db.select({ firstName: bookings.firstName, lastName: bookings.lastName, email: bookings.email, leadId: bookings.leadId })
            .from(bookings).where(and(eq(bookings.id, id), eq(bookings.ownerId, ctx.user.id))).limit(1);
        }
        await db.update(bookings).set(updates).where(and(eq(bookings.id, id), eq(bookings.ownerId, ctx.user.id)));
        // Human labels for records this edit also touched, so the UI can say
        // what else changed (and warn about what didn't follow). See part of
        // the `cascaded` field below.
        const cascaded = new Set<string>();
        let runsheetTouched = false;
        if (contactBefore) {
          const { syncRunsheetContacts } = await import('./runsheetContacts');
          const n = await syncRunsheetContacts(db, ctx.user.id, { bookingId: id, leadId: contactBefore.leadId }, contactBefore,
            { firstName: rest.firstName, lastName: rest.lastName, email: rest.email });
          if (n > 0) runsheetTouched = true;
        }
        // New guest count → the event's run sheets too (food lines at the
        // old count are reported, never changed here — see runsheetGuests.ts).
        let foodRescale: import('./runsheetGuests').FoodRescale | undefined;
        if (rest.guestCount !== undefined) {
          const { syncRunsheetGuests } = await import('./runsheetGuests');
          foodRescale = await syncRunsheetGuests(db, ctx.user.id, { bookingId: id }, guestsBefore, rest.guestCount, runsheetEditor);
          if (guestsBefore !== rest.guestCount) runsheetTouched = true;
        }
        // New space → the event's run sheets too, but only copies that still
        // hold the old room (server/runsheetSpace.ts).
        if (rest.spaceName !== undefined) {
          const { syncRunsheetSpace } = await import('./runsheetSpace');
          const n = await syncRunsheetSpace(db, ctx.user.id, { bookingId: id }, spaceBefore, rest.spaceName);
          if (n > 0) runsheetTouched = true;
        }
        // The runsheet keeps its own copy of the date (staff link, runsheet
        // header). Keep it in step so the event never shows two dates.
        if (updates.eventDate !== undefined) {
          const { runsheets } = await import('../drizzle/schema');
          const { startTimeOf } = await import('@shared/eventDate');
          // Its start time too, when the event has one — the runsheet header
          // and staff link show the runsheet's own copy.
          const start = startTimeOf(updates.eventDate as Date);
          const { changedElsewhere } = await import('./runsheetVersion');
          const r = await db.update(runsheets).set({ eventDate: updates.eventDate as Date, ...(start ? { eventStartTime: start } : {}), ...changedElsewhere() })
            .where(and(eq(runsheets.bookingId, id), eq(runsheets.ownerId, ctx.user.id))).returning({ id: runsheets.id });
          if (r.length) runsheetTouched = true;
        }
        if (runsheetTouched) cascaded.add('run sheet');
        // A cancelled event's draft invoices must not sit in Xero waiting to
        // be approved by accident. Best-effort: drafts are deleted in Xero and
        // dropped from our ledger; an approved or paid invoice is left alone
        // (it moves the GST return — void or credit it in Xero), and a Xero
        // outage never blocks the cancellation itself.
        if (rest.status === 'cancelled') {
          try {
            const { xeroInvoices } = await import('../drizzle/schema');
            const { deleteXeroDraftInvoice, isGoneFromXero } = await import('./xero');
            const invs = await db.select().from(xeroInvoices)
              .where(and(eq(xeroInvoices.bookingId, id), eq(xeroInvoices.ownerId, ctx.user.id)));
            for (const inv of invs) {
              if (inv.status === 'AUTHORISED' || inv.status === 'PAID') continue;
              try {
                if (inv.xeroInvoiceId && !isGoneFromXero(inv.status)) {
                  await deleteXeroDraftInvoice(ctx.user.id, inv.xeroInvoiceId);
                }
                await db.delete(xeroInvoices).where(eq(xeroInvoices.id, inv.id));
                console.log(`[Xero] cancelled booking ${id}: deleted draft ${inv.invoiceNumber ?? inv.xeroInvoiceId}`);
              } catch (err: any) {
                console.warn(`[Xero] cancelled booking ${id}: could not delete ${inv.invoiceNumber ?? inv.xeroInvoiceId}:`, err?.message ?? err);
              }
            }
          } catch (err: any) {
            console.warn('[Xero] cancel-cascade failed:', err?.message ?? err);
          }
        }
        // Cascade key shared fields back to the parent lead so the Events
        // table (which reads from leads.list) stays in sync with the
        // booking drawer. Without this, editing a booking's date would
        // leave the lead's date stale and the table would keep showing
        // the original (often year-off) value.
        const [bookingRow] = await db.select({ leadId: bookings.leadId })
          .from(bookings)
          .where(and(eq(bookings.id, id), eq(bookings.ownerId, ctx.user.id)))
          .limit(1);
        if (bookingRow?.leadId) {
          const { leads } = await import('../drizzle/schema');
          const leadUpdates: Record<string, unknown> = {};
          if (rest.eventDate !== undefined) leadUpdates.eventDate = new Date(rest.eventDate);
          if (rest.eventEndDate !== undefined) leadUpdates.eventEndDate = rest.eventEndDate ? new Date(rest.eventEndDate) : null;
          if (rest.guestCount !== undefined) leadUpdates.guestCount = rest.guestCount;
          if (rest.minimumSpend !== undefined) leadUpdates.minimumSpend = rest.minimumSpend !== null ? String(rest.minimumSpend) : null;
          if (rest.firstName !== undefined) leadUpdates.firstName = rest.firstName;
          if (rest.lastName !== undefined) leadUpdates.lastName = rest.lastName;
          if (rest.email !== undefined) leadUpdates.email = rest.email;
          if (rest.eventType !== undefined) leadUpdates.eventType = rest.eventType;
          // The space, so the enquiry and its table row stop showing the old
          // room (this was the weakest link in the booking→lead cascade).
          if (rest.spaceName !== undefined) leadUpdates.spaceName = rest.spaceName?.trim() || null;
          // Cascade status too: if a booking is cancelled, the lead should
          // become 'lost'; confirmed/tentative map back to booked/tentative
          // so the Events table doesn't show a "Confirmed" pill for a row
          // whose booking has actually been cancelled.
          if (rest.status !== undefined) {
            const statusMap: Record<string, string> = {
              confirmed: 'booked',
              tentative: 'tentative',
              cancelled: 'lost',
              finished: 'finished',
            };
            const mapped = statusMap[rest.status];
            if (mapped) { leadUpdates.status = mapped; leadUpdates.lastActivityAt = new Date(); }
            // A cancelled booking is a lost lead whose event was cancelled —
            // which also keeps it out of the Win back list.
            if (mapped === 'lost') {
              const { sql } = await import('drizzle-orm');
              leadUpdates.lostReason = sql`coalesce(${leads.lostReason}, 'event_cancelled')`;
            }
            else if (mapped) { leadUpdates.lostReason = null; leadUpdates.lostReasonNote = null; }
          }
          if (Object.keys(leadUpdates).length > 0) {
            leadUpdates.updatedAt = new Date();
            await db.update(leads).set(leadUpdates)
              .where(and(eq(leads.id, bookingRow.leadId), eq(leads.ownerId, ctx.user.id)));
            cascaded.add('enquiry');
          }
          // Proposals aren't auto-updated — warn when the guest count changed
          // and a proposal exists, so it isn't mistaken for current.
          if (rest.guestCount !== undefined && guestsBefore !== rest.guestCount) {
            const { proposals } = await import('../drizzle/schema');
            const [p] = await db.select({ id: proposals.id }).from(proposals)
              .where(and(eq(proposals.leadId, bookingRow.leadId), eq(proposals.ownerId, ctx.user.id))).limit(1);
            if (p) cascaded.add('proposals still show the old guests');
          }
        }
        // Re-sync depositPaid from recorded payments ONLY when the deposit
        // amount changes and the user isn't explicitly setting the flag. A
        // manual "Deposit paid" tick must stick — previously this ran on every
        // flag change and instantly reverted it to unpaid when no matching
        // payment was logged. Adding/removing a payment still re-syncs the flag
        // via the payments mutation, so the badge stays correct either way.
        if (rest.depositNzd !== undefined && rest.depositPaid === undefined) {
          await syncDepositPaidFlag(id, ctx.user.id, { allowDowngrade: true });
        }
        // Double-bookings: a save over the clash warning is remembered on both
        // events (server/doubleBookings.ts); moving or cancelling either one
        // clears flags whose clash has gone.
        if (rest.eventDate !== undefined || rest.eventEndDate !== undefined || rest.spaceName !== undefined || rest.status !== undefined) {
          const { flagOverriddenClash, reconcileClashFlags } = await import('./doubleBookings');
          if (allowClash) await flagOverriddenClash(ctx.user.id, id);
          await reconcileClashFlags(ctx.user.id);
        }
        // ── NowBookIt sync — fires when the booking transitions into 'confirmed' ──
        if (rest.status === 'confirmed') {
          const { pushBookingToNbi } = await import('./nowbookit');
          await pushBookingToNbi(id, ctx.user.id, { source: 'bookings.update' });
          // Only on a real transition into confirmed → remind the events
          // manager to send the deposit (don't re-send on every later save).
          if (priorBookingStatus !== 'confirmed') {
            const { sendDepositPromptEmail } = await import('./depositPrompt');
            await sendDepositPromptEmail(id, ctx.user.id, { source: 'bookings.update' });
            const { fireTaskRules } = await import('./automatedTasks');
            await fireTaskRules(ctx.user.id, { trigger: 'on_booking_confirmed', bookingId: id });
          }
        }
        return { success: true, ...(foodRescale ? { foodRescale } : {}), ...(cascaded.size ? { cascaded: [...cascaded] } : {}) };
      }),
    byMonth: protectedProcedure
      .input(z.object({ year: z.number(), month: z.number() }))
      .query(async ({ input, ctx }) => {
        return getBookingsByMonth(ctx.user.id, input.year, input.month);
      }),
    /** Overview "Double-bookings to resolve": upcoming flagged events, one row per clashing pair. */
    clashes: protectedProcedure
      .query(async ({ ctx }) => {
        const { listDoubleBookings } = await import('./doubleBookings');
        return listDoubleBookings(ctx.user.id);
      }),
    /** "Mark resolved": clears the double-booking flag on this event and the event(s) it clashes with. */
    resolveClash: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { resolveClash } = await import('./doubleBookings');
        return resolveClash(ctx.user.id, input.id);
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // Takes its runsheets, checklists, floor plan, contracts etc. with it,
        // in one transaction; refused if it has payments or Xero invoices.
        const { deleteBookingCascade } = await import('./cascadeDelete');
        const { getDb } = await import('./db');
        const { bookings: bookingsT, leads: leadsT } = await import('../drizzle/schema');
        const { and, eq, ne } = await import('drizzle-orm');
        const db = await getDb();
        const [before] = db
          ? await db.select({ leadId: bookingsT.leadId }).from(bookingsT)
              .where(and(eq(bookingsT.id, input.id), eq(bookingsT.ownerId, ctx.user.id))).limit(1)
          : [];
        await deleteBookingCascade(ctx.user.id, input.id);
        await (await import('./doubleBookings')).reconcileClashFlags(ctx.user.id);
        // The calendar hides an enquiry only while an event made from it exists, so
        // deleting the event brings its enquiry back onto the calendar. Say which one,
        // so the screen can tell the user (and offer to delete it too).
        let enquiry: { id: number; status: string | null } | null = null;
        if (db && before?.leadId != null) {
          const [lead] = await db.select({ id: leadsT.id, status: leadsT.status }).from(leadsT)
            .where(and(eq(leadsT.id, before.leadId), eq(leadsT.ownerId, ctx.user.id))).limit(1);
          const [other] = await db.select({ id: bookingsT.id }).from(bookingsT)
            .where(and(eq(bookingsT.leadId, before.leadId), eq(bookingsT.ownerId, ctx.user.id), ne(bookingsT.status, 'cancelled'))).limit(1);
          if (lead && !other) enquiry = { id: lead.id, status: lead.status ?? null };
        }
        return { success: true, enquiry };
      }),

    /**
     * Manually push a single booking into NowBookIt. Routes through
     * pushBookingToNbi so it benefits from the same contact/lead enrichment
     * (phone + lastName lookup) and placeholder fallbacks. Without that,
     * bookings created without a contact/lead would 400 with NBI's
     * "PostBookings requires Customer's: FirstName, LastName, Phone".
     */
    pushToNbi: protectedProcedure
      .input(z.object({ id: z.number(), force: z.boolean().optional() }))
      .mutation(async ({ input, ctx }) => {
        const { pushBookingToNbi } = await import('./nowbookit');
        const result = await pushBookingToNbi(input.id, ctx.user.id, {
          source: 'bookings.pushToNbi(manual)',
          force: input.force,
        });
        if (result.pushed) {
          return { success: true, nbiBookingId: result.nbiBookingId };
        }
        if (result.reason === 'already_pushed') {
          return { success: true, nbiBookingId: result.nbiBookingId, alreadyPushed: true };
        }
        if (result.reason?.startsWith('not_configured')) {
          throw new Error('NowBookIt is not connected. Add your Account ID and Venue ID in Settings → Integrations.');
        }
        if (result.reason === 'missing_event_date') {
          throw new Error('This booking has no event date set. Add an event date and time before pushing to NowBookIt.');
        }
        if (result.reason === 'booking_not_found') {
          throw new Error('Booking not found');
        }
        throw new Error(result.error || result.reason || 'NowBookIt rejected the booking');
      }),

    /**
     * Mark a booking as already synced in NowBookIt without actually pushing
     * it. Use when NBI returned a 409 conflict but the booking does (or will)
     * exist in NBI manually — stops VenueFlow from trying to re-push.
     * Pass an optional NBI booking id; otherwise we set a "manual-sync" tag.
     */
    markNbiSynced: protectedProcedure
      .input(z.object({ id: z.number(), nbiBookingId: z.string().optional() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const value = (input.nbiBookingId?.trim() || `manual-sync-${Date.now()}`).slice(0, 100);
        const [updated] = await db.update(bookings)
          .set({ nbiBookingId: value })
          .where(and(eq(bookings.id, input.id), eq(bookings.ownerId, ctx.user.id)))
          .returning();
        if (!updated) throw new Error('Booking not found');
        return { success: true, nbiBookingId: updated.nbiBookingId };
      }),

    /**
     * Clear the NowBookIt sync marker so the booking can be re-pushed cleanly.
     */
    clearNbiSync: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.update(bookings)
          .set({ nbiBookingId: null })
          .where(and(eq(bookings.id, input.id), eq(bookings.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Menu Packages & Items ────────────────────────────────────────────────
  menu: router({
    // List all packages for the owner
    listPackages: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { menuPackages } = await import('../drizzle/schema');
      const { eq, asc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(menuPackages)
        .where(eq(menuPackages.ownerId, ctx.user.id))
        .orderBy(asc(menuPackages.type), asc(menuPackages.name));
    }),
    // List items for a specific package
    listItems: protectedProcedure
      .input(z.object({ packageId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuItems } = await import('../drizzle/schema');
        const { eq, and, asc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        return db.select().from(menuItems)
          .where(and(eq(menuItems.packageId, input.packageId), eq(menuItems.ownerId, ctx.user.id)))
          .orderBy(asc(menuItems.sortOrder), asc(menuItems.id));
      }),
    // Create a package
    createPackage: protectedProcedure
      .input(z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        type: z.enum(['food', 'beverages', 'food_and_beverages']),
        pricePerHead: z.number().optional(),
        customPriceLabel: z.string().max(120).optional(),
        chefNotes: z.string().optional(),
        // PDF URL must come from /api/upload-pdf — same shape contract as
        // runsheet attachments so we can't be tricked into linking arbitrary URLs.
        pdfUrl: z.string().regex(/^\/uploads\/[A-Za-z0-9._-]+\.pdf$/).optional(),
        pdfName: z.string().max(255).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuPackages } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [result] = await db.insert(menuPackages).values({
          ownerId: ctx.user.id,
          name: input.name,
          description: input.description ?? null,
          type: input.type,
          pricePerHead: input.pricePerHead ? String(input.pricePerHead) : null,
          customPriceLabel: input.customPriceLabel ?? null,
          chefNotes: input.chefNotes ?? null,
          pdfUrl: input.pdfUrl ?? null,
          pdfName: input.pdfName ?? null,
        }).returning({ id: menuPackages.id });
        return { id: result.id };
      }),
    // Update a package
    updatePackage: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        type: z.enum(['food', 'beverages', 'food_and_beverages']).optional(),
        pricePerHead: z.number().nullable().optional(),
        customPriceLabel: z.string().max(120).nullable().optional(),
        chefNotes: z.string().nullable().optional(),
        pdfUrl: z.string().regex(/^\/uploads\/[A-Za-z0-9._-]+\.pdf$/).nullable().optional(),
        pdfName: z.string().max(255).nullable().optional(),
        isActive: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuPackages } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const updates: Record<string, unknown> = {};
        if (input.name !== undefined) updates.name = input.name;
        if (input.description !== undefined) updates.description = input.description;
        if (input.type !== undefined) updates.type = input.type;
        if (input.pricePerHead !== undefined) updates.pricePerHead = input.pricePerHead !== null ? String(input.pricePerHead) : null;
        if (input.customPriceLabel !== undefined) updates.customPriceLabel = input.customPriceLabel;
        if (input.chefNotes !== undefined) updates.chefNotes = input.chefNotes;
        if (input.pdfUrl !== undefined) updates.pdfUrl = input.pdfUrl;
        if (input.pdfName !== undefined) updates.pdfName = input.pdfName;
        if (input.isActive !== undefined) updates.isActive = input.isActive;
        await db.update(menuPackages).set(updates).where(and(eq(menuPackages.id, input.id), eq(menuPackages.ownerId, ctx.user.id)));
        return { success: true };
      }),
    // Delete a package
    deletePackage: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuPackages, menuItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(menuItems).where(and(eq(menuItems.packageId, input.id), eq(menuItems.ownerId, ctx.user.id)));
        await db.delete(menuPackages).where(and(eq(menuPackages.id, input.id), eq(menuPackages.ownerId, ctx.user.id)));
        return { success: true };
      }),
    // Add an item to a package
    addItem: protectedProcedure
      .input(z.object({
        packageId: z.number(),
        name: z.string().min(1),
        description: z.string().optional(),
        dietaryNotes: z.string().optional(),
        category: z.string().optional(),
        portionSize: z.string().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ menuPackage: input.packageId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { menuItems } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [result] = await db.insert(menuItems).values({
          packageId: input.packageId,
          ownerId: ctx.user.id,
          name: input.name,
          description: input.description ?? null,
          dietaryNotes: input.dietaryNotes ?? null,
          category: input.category ?? null,
          portionSize: input.portionSize ?? null,
          sortOrder: input.sortOrder ?? 0,
        }).returning({ id: menuItems.id });
        return { id: result.id };
      }),
    // Update an item
    updateItem: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        dietaryNotes: z.string().optional(),
        category: z.string().optional(),
        portionSize: z.string().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const updates: Record<string, unknown> = {};
        if (input.name !== undefined) updates.name = input.name;
        if (input.description !== undefined) updates.description = input.description;
        if (input.dietaryNotes !== undefined) updates.dietaryNotes = input.dietaryNotes;
        if (input.category !== undefined) updates.category = input.category;
        if (input.portionSize !== undefined) updates.portionSize = input.portionSize;
        if (input.sortOrder !== undefined) updates.sortOrder = input.sortOrder;
        await db.update(menuItems).set(updates).where(and(eq(menuItems.id, input.id), eq(menuItems.ownerId, ctx.user.id)));
        return { success: true };
      }),
    // Delete an item
    deleteItem: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(menuItems).where(and(eq(menuItems.id, input.id), eq(menuItems.ownerId, ctx.user.id)));
        return { success: true };
      }),
    // Bulk update or delete multiple items at once. Each entry may include any
    // subset of editable fields; `delete: true` removes the item entirely.
    // Used by the Settings → Menu UI for select-multiple bulk actions.
    bulkUpdateItems: protectedProcedure
      .input(z.object({
        items: z.array(z.object({
          id: z.number(),
          delete: z.boolean().optional(),
          name: z.string().optional(),
          description: z.string().optional(),
          dietaryNotes: z.string().optional(),
          category: z.string().optional(),
          portionSize: z.string().optional(),
          sortOrder: z.number().optional(),
        })).min(1).max(500),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        let updated = 0;
        let deleted = 0;
        for (const it of input.items) {
          const guard = and(eq(menuItems.id, it.id), eq(menuItems.ownerId, ctx.user.id));
          if (it.delete) {
            await db.delete(menuItems).where(guard);
            deleted++;
            continue;
          }
          const updates: Record<string, unknown> = {};
          if (it.name !== undefined) updates.name = it.name;
          if (it.description !== undefined) updates.description = it.description;
          if (it.dietaryNotes !== undefined) updates.dietaryNotes = it.dietaryNotes;
          if (it.category !== undefined) updates.category = it.category;
          if (it.portionSize !== undefined) updates.portionSize = it.portionSize;
          if (it.sortOrder !== undefined) updates.sortOrder = it.sortOrder;
          if (Object.keys(updates).length === 0) continue;
          await db.update(menuItems).set(updates).where(guard);
          updated++;
        }
        return { success: true, updated, deleted };
      }),
  }),
  // ─── Bar Menu Items ──────────────────────────────────────────────────────
  barMenu: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { barMenuItems } = await import('../drizzle/schema');
      const { eq, asc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(barMenuItems).where(eq(barMenuItems.ownerId, ctx.user.id)).orderBy(asc(barMenuItems.sortOrder), asc(barMenuItems.name));
    }),
    add: protectedProcedure
      .input(z.object({
        category: z.string().min(1).default('General'),
        name: z.string().min(1),
        description: z.string().optional(),
        pricePerUnit: z.number().optional(),
        unit: z.string().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { barMenuItems } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [result] = await db.insert(barMenuItems).values({
          ownerId: ctx.user.id,
          category: input.category,
          name: input.name,
          description: input.description ?? null,
          pricePerUnit: input.pricePerUnit != null ? String(input.pricePerUnit) : null,
          unit: input.unit ?? 'per drink',
          sortOrder: input.sortOrder ?? 0,
          createdAt: Date.now(),
        }).returning({ id: barMenuItems.id });
        return { id: result.id };
      }),
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        category: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        pricePerUnit: z.number().nullable().optional(),
        unit: z.string().optional(),
        isActive: z.boolean().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { barMenuItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const updates: Record<string, unknown> = {};
        if (input.category !== undefined) updates.category = input.category;
        if (input.name !== undefined) updates.name = input.name;
        if (input.description !== undefined) updates.description = input.description;
        if (input.pricePerUnit !== undefined) updates.pricePerUnit = input.pricePerUnit != null ? String(input.pricePerUnit) : null;
        if (input.unit !== undefined) updates.unit = input.unit;
        if (input.isActive !== undefined) updates.isActive = input.isActive;
        if (input.sortOrder !== undefined) updates.sortOrder = input.sortOrder;
        await db.update(barMenuItems).set(updates).where(and(eq(barMenuItems.id, input.id), eq(barMenuItems.ownerId, ctx.user.id)));
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { barMenuItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(barMenuItems).where(and(eq(barMenuItems.id, input.id), eq(barMenuItems.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),
  // ─── Email ───────────────────────────────────────────────────────────────
  email: router({
    send: protectedProcedure
      .input(z.object({
        // Either a single address (single-recipient client emails) or an
        // array of addresses (staff distribution lists from the runsheet).
        to: z.union([z.string().email(), z.array(z.string().email()).min(1)]),
        toName: z.string().optional(),
        subject: z.string().min(1),
        body: z.string().min(1),
        leadId: z.number().optional(),
        bookingId: z.number().optional(),
        attachments: z.array(z.object({
          filename: z.string(),
          content: z.string(),
          contentType: z.string(),
        })).optional(),
        // BEO PDFs to render and attach server-side. Preferred over sending
        // the PDF as a base64 `attachments` entry from the browser — the
        // server generates it directly so the briefing can never go out with
        // the BEO silently dropped (e.g. a fetch that returned an HTML page).
        beoAttach: z.array(z.object({
          bookingId: z.number(),
          filename: z.string(),
        })).optional(),
        // Operator's Print-layout section-hide list (comma-joined), so the
        // emailed BEO matches what a direct download would produce.
        beoHide: z.string().optional(),
        // Id of a saved email-signature profile (venueSettings.emailSignatures)
        // to send under. Sets the From display name + Reply-To and appends the
        // profile's signature. The authenticated SMTP account is unchanged, so
        // deliverability isn't affected — only the visible sender/reply differ.
        signatureId: z.string().optional(),
        // Attach this enquiry's proposal as a PDF, rendered server-side from its
        // public token (same document the /proposal link shows). Owner-scoped in
        // the handler. The clickable link is added to the body by the composer.
        proposalAttach: z.object({
          token: z.string().min(1).max(64),
          filename: z.string().min(1).max(200),
        }).optional(),
        // Threading for a reply to a client's email (the conversation's
        // "Reply" button): the Message-ID being answered, and its chain.
        inReplyTo: z.string().max(500).regex(/^<[^<>\s]+>$/).optional(),
        references: z.array(z.string().max(500).regex(/^<[^<>\s]+>$/)).max(30).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        // Block ephemeral team-link sessions (which mark isTeamMember=true),
        // but always allow admins — including additional account logins
        // created via Settings → Team, which resolve to the workspace owner.
        if (ctx.isTeamMember && ctx.teamRole !== 'admin') {
          throw new Error('Team members cannot send emails. Contact your venue manager.');
        }
        const { getDb } = await import('./db');
        const { venueSettings, bookings: bookingsTable } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const nodemailer = await import('nodemailer');
        const db = await getDb();
        if (!db) throw new Error('DB not available');

        // Fetch SMTP settings for this venue owner
        const [settings] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        if (!settings?.smtpHost || !settings?.smtpUser || !settings?.smtpPass) {
          throw new Error('SMTP not configured. Please add your email settings in Settings → Email.');
        }

        const transporter = nodemailer.default.createTransport({
          host: settings.smtpHost,
          port: settings.smtpPort ?? 587,
          secure: (settings.smtpSecure ?? 0) === 1 || (settings.smtpPort ?? 587) === 465,
          auth: { user: settings.smtpUser, pass: settings.smtpPass },
          tls: smtpTls(),
        });

        // Resolve the chosen signature profile (if any). The workspace has one
        // authenticated SMTP account, but the sender picks a profile whose
        // From display name, Reply-To and signature are used — so a team
        // member's email shows their name/reply address, not the owner's.
        // Profiles come from the same helper the compose modal uses (incl. the
        // older single venue signature), so the preview matches what's sent.
        const { signatureProfiles, effectiveFromName, renderSignatureHtml } = await import('../shared/emailSignatures');
        const sigProfiles = signatureProfiles(settings as any);
        const sigProfile = input.signatureId
          ? sigProfiles.find(p => p.id === input.signatureId)
          : undefined;
        // A chosen signature that no longer exists (deleted/renamed) must not
        // silently fall back to the owner's identity — surface it so the sender
        // can re-pick rather than unknowingly emailing under the wrong name.
        if (input.signatureId && !sigProfile) {
          throw new Error('That email signature no longer exists — please pick another and resend.');
        }

        const fromName = effectiveFromName(settings as any, sigProfile);
        const fromEmail = settings.smtpFromEmail || settings.smtpUser;

        // Build HTML from the message body, appending the chosen profile's
        // branded Gmail-style signature (headshot + name/title + venue logo &
        // name) when one is selected. With no profile the body is sent exactly
        // as written.
        const bodyHtml = input.body.replace(/\n/g, '<br>');
        // The signature's photo and logo ride along as inline (cid:) attachments
        // rather than data: URLs — Gmail and others routinely strip data: images
        // from a received email's body, which would blank out the headshot. A
        // cid reference to an inline part renders reliably. http(s) image URLs
        // are used as-is; only data: URLs need embedding.
        const sigInline: { filename: string; content: Buffer; contentType: string; cid: string; contentDisposition: 'inline' }[] = [];
        const toImgSrc = (raw: string, cid: string, filename: string): string | null => {
          const v = (raw ?? '').toString().trim();
          if (!v) return null;
          const m = /^data:([^;,]+);base64,(.*)$/s.exec(v);
          if (m) {
            sigInline.push({ filename, content: Buffer.from(m[2], 'base64'), contentType: m[1], cid, contentDisposition: 'inline' });
            return `cid:${cid}`;
          }
          return /^https?:\/\//i.test(v) ? v : null;
        };
        let signatureHtml = '';
        if (sigProfile) {
          const photoSrc = toImgSrc((sigProfile.photo ?? '') as string, 'sigphoto@venueflow', 'signature-photo');
          const logoSrc = toImgSrc(((sigProfile.signatureLogo || (settings as any).logoUrl) ?? '') as string, 'siglogo@venueflow', 'signature-logo');
          signatureHtml = renderSignatureHtml(sigProfile, {
            name: settings.name,
            logoUrl: (settings as any).logoUrl ?? null,
            primaryColor: (settings as any).primaryColor ?? null,
            brandAccentColor: (settings as any).brandAccentColor ?? null,
          }, { photo: photoSrc, logo: logoSrc });
        }
        const fullHtml = `<div style="font-family:sans-serif;font-size:14px;line-height:1.6;color:#1a1209">${bodyHtml}${signatureHtml}</div>`;

        // Process attachments (base64 encoded)
        const attachments: { filename: string; content: Buffer; contentType: string }[] =
          (input.attachments ?? []).map(a => ({
            filename: a.filename,
            content: Buffer.from(a.content.split(',').pop() ?? a.content, 'base64'),
            contentType: a.contentType,
          }));

        // Render any requested BEO PDFs server-side and attach them. Attach every
        // one that renders — a single bad booking must NOT drop the BEOs for a
        // whole weekly briefing. Failures are logged and reported back; only if
        // EVERY requested BEO fails do we abort (so a single-event briefing that
        // can't produce its one sheet still fails loudly rather than sending an
        // empty-handed email).
        let beoRequested = 0;
        let beoAttached = 0;
        if (input.beoAttach?.length) {
          beoRequested = input.beoAttach.length;
          const { renderBeoPdfBuffer } = await import('./beoPdf');
          for (const b of input.beoAttach) {
            try {
              const buf = await renderBeoPdfBuffer({ bookingId: b.bookingId, userId: ctx.user.id, hide: input.beoHide });
              attachments.push({ filename: b.filename, content: buf, contentType: 'application/pdf' });
              beoAttached++;
            } catch (err) {
              console.error('[email.send] BEO attach failed for booking', b.bookingId, err);
            }
          }
          if (beoAttached === 0) {
            throw new Error("Couldn't generate the BEO PDF for this briefing — please try again, or check the booking exists.");
          }
        }

        // Attach this enquiry's proposal as a PDF, rendered server-side from its
        // public token. Owner-scoped so a token can't pull another tenant's
        // proposal. If it can't render, fail loudly rather than send an email
        // that promises an attached proposal without one.
        if (input.proposalAttach) {
          const { renderProposalPdfBuffer } = await import('./proposalPdf');
          try {
            const { buffer } = await renderProposalPdfBuffer(input.proposalAttach.token, ctx.user.id);
            const fn = input.proposalAttach.filename.toLowerCase().endsWith('.pdf')
              ? input.proposalAttach.filename
              : `${input.proposalAttach.filename}.pdf`;
            attachments.push({ filename: fn, content: buffer, contentType: 'application/pdf' });
          } catch (err) {
            console.error('[email.send] proposal attach failed for token', input.proposalAttach.token, err);
            throw new Error("Couldn't attach the proposal PDF — please try again.");
          }
        }

        // BCC = the venue's notification inbox so the owner keeps a copy of
        // every outgoing message. Reply-To defaults to the same, but a chosen
        // signature profile's reply address wins so replies reach the actual
        // sender rather than the owner's inbox.
        const bccAddress = settings.notificationEmail || fromEmail;
        const replyTo = (sigProfile?.replyTo?.trim()) || bccAddress;

        // Normalise `to` for both nodemailer (which accepts arrays directly)
        // and our activity-log string. For a single named recipient we keep
        // the friendly "Name <email>" form; for arrays we just pass the
        // addresses through and skip toName (it doesn't make sense to apply
        // one display name to many recipients).
        const toForNodemailer = Array.isArray(input.to)
          ? input.to
          : (input.toName ? `"${input.toName}" <${input.to}>` : input.to);
        const toForLog = Array.isArray(input.to) ? input.to.join(', ') : input.to;
        // A single recipient is a client email (staff briefings send to a
        // list): give it a threadable Message-ID and, with the inbox
        // connected, a Reply-To that includes the polled mailbox.
        const { leadMailHeaders, recordLeadMessage } = await import('./inbox');
        const isClientEmail = !Array.isArray(input.to);
        const threadHeaders = isClientEmail
          ? leadMailHeaders(settings, { leadId: input.leadId, fromEmail, replyTo, inReplyTo: input.inReplyTo, references: input.references })
          : { replyTo };
        await transporter.sendMail({
          from: `"${fromName}" <${fromEmail}>`,
          to: toForNodemailer,
          bcc: bccAddress,
          subject: input.subject,
          html: fullHtml,
          text: input.body,
          // Inline signature images (cid:) go alongside the real attachments,
          // but are not logged as attachments below — they're part of the body.
          attachments: sigInline.length ? [...attachments, ...sigInline] : attachments,
          ...threadHeaders,
        });

        // Resolve a leadId for activity logging — accept it directly, or look
        // it up from the bookingId so emails sent from a confirmed booking
        // (where the user may only have a bookingId in scope) still log to
        // the originating enquiry's timeline.
        let activityLeadId: number | undefined = input.leadId;
        if (!activityLeadId && input.bookingId) {
          const { and } = await import('drizzle-orm');
          const [b] = await db.select({ leadId: bookingsTable.leadId })
            .from(bookingsTable)
            .where(and(eq(bookingsTable.id, input.bookingId), eq(bookingsTable.ownerId, ctx.user.id)))
            .limit(1);
          if (b?.leadId) activityLeadId = b.leadId;
        }
        if (activityLeadId && isClientEmail && 'messageId' in threadHeaders) {
          await recordLeadMessage({
            ownerId: ctx.user.id, leadId: activityLeadId, direction: 'out',
            fromEmail, fromName, toEmail: toForLog, subject: input.subject, bodyText: input.body,
            messageId: threadHeaders.messageId, inReplyTo: input.inReplyTo, references: threadHeaders.references,
            attachments: attachments.length ? attachments.map(a => ({ filename: a.filename, size: a.content.length, contentType: a.contentType })) : null,
          });
        }
        // Log as lead activity if we have a leadId (only the venue's own lead).
        // addLeadActivity also bumps lastActivityAt.
        const ownLead = activityLeadId ? await getLeadById(activityLeadId, ctx.user.id) : null;
        // A reply is an email to the client themselves — not, say, a staff
        // briefing sent from their booking.
        const recipients = (Array.isArray(input.to) ? input.to : [input.to]).map(a => a.trim().toLowerCase());
        const repliedToClient = !!(ownLead && isClientEmail && ownLead.email
          && recipients.includes(ownLead.email.trim().toLowerCase()));
        let reply: {
          lead: Awaited<ReturnType<typeof replyFields>>;
          ticked: string[];
          followUpDate: Date | null;
          followUp: 'set' | 'cleared' | 'unchanged';
          movedToContacted: boolean;
        } | null = null;
        if (activityLeadId && ownLead) {
          await addLeadActivity({
            leadId: activityLeadId,
            ownerId: ctx.user.id,
            type: 'email',
            content: `Email sent to ${toForLog}${sigProfile ? ` (signature: ${sigProfile.label || sigProfile.fromName || 'untitled'})` : ''}\n\nSubject: ${input.subject}\n\n${input.body}`,
          }, { countsAsReply: repliedToClient });
          if (repliedToClient) {
            // The reply: stamps, the bell, rule tasks (venueReply.ts). Then a
            // New enquiry moves to Contacted with a follow-up three days on,
            // and a follow-up date that has arrived moves three days on.
            const { ticked } = await recordVenueReply(ctx.user.id, activityLeadId, { via: 'email', emailedClient: true });
            const advanced = await advanceAfterReply(ctx.user.id, activityLeadId, { followUp: true });
            reply = {
              lead: await replyFields(ctx.user.id, activityLeadId),
              ticked,
              followUpDate: advanced?.followUpDate ?? null,
              followUp: advanced?.followUp ?? 'unchanged',
              movedToContacted: advanced?.movedToContacted ?? false,
            };
          }
        }
        return {
          success: true, beoRequested, beoAttached, beoFailed: beoRequested - beoAttached,
          // What the reply changed, so the screen can say so and show it at once.
          lead: reply?.lead ?? null,
          ticked: reply?.ticked ?? [],
          followUpDate: reply?.followUpDate ?? null,
          followUp: reply?.followUp ?? 'unchanged' as const,
          movedToContacted: reply?.movedToContacted ?? false,
        };
      }),

    // ─── Weekly staff runsheet digest ──────────────────────────────────────
    /**
     * Return event data for a week — creates/returns staff portal tokens so the
     * frontend can build a plain-text briefing email (matching the per-runsheet
     * "Email Staff Briefing" flow) and attach each BEO PDF client-side.
     */
    getWeekEvents: protectedProcedure
      .input(z.object({
        weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { venueSettings, bookings: bookingsTable, runsheets, staffPortalLinks } = await import('../drizzle/schema');
        const { eq, and, gte, lte } = await import('drizzle-orm');
        const cryptoMod = await import('crypto');
        const db = await getDb();
        if (!db) throw new Error('DB not available');

        const [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        const tz = vs?.timezone || 'Pacific/Auckland';
        const weekStartDate = new Date(`${input.weekStart}T00:00:00`);
        const weekEndDate = new Date(weekStartDate);
        weekEndDate.setDate(weekEndDate.getDate() + 6);
        weekEndDate.setHours(23, 59, 59, 999);

        const allBookings = await db.select().from(bookingsTable)
          .where(and(
            eq(bookingsTable.ownerId, ctx.user.id),
            gte(bookingsTable.eventDate, weekStartDate),
            lte(bookingsTable.eventDate, weekEndDate),
          ))
          .orderBy(bookingsTable.eventDate);

        const fmtLong = (d: Date) => new Intl.DateTimeFormat('en-NZ', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(d);
        const fmtTime = (d: Date) => new Intl.DateTimeFormat('en-NZ', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true }).format(d);
        const weekLabel = new Intl.DateTimeFormat('en-NZ', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' }).format(weekStartDate);

        // Always use the production public base URL — never REPLIT_DEV_DOMAIN,
        // which points at the non-running dev instance and 404s in staff emails.
        const baseUrl = (process.env.PUBLIC_BASE_URL ?? 'https://venueflowhq.com').replace(/\/$/, '');

        const events: {
          bookingId: number;
          runsheetId: number | null;
          name: string;
          dateLabel: string;
          timeLabel: string;
          guestCount: number | null;
          spaceName: string | null;
          staffPortalToken: string | null;
          staffPortalUrl: string | null;
        }[] = [];

        for (const booking of allBookings) {
          const bDate = booking.eventDate instanceof Date ? booking.eventDate : new Date(booking.eventDate as any);
          const name = [booking.firstName, booking.lastName].filter(Boolean).join(' ') || 'Unnamed Event';
          const [sheet] = await db.select().from(runsheets)
            .where(and(eq(runsheets.bookingId, booking.id), eq(runsheets.ownerId, ctx.user.id)))
            .orderBy(runsheets.createdAt).limit(1);

          let staffPortalToken: string | null = null;
          if (sheet) {
            const [existing] = await db.select().from(staffPortalLinks)
              .where(eq(staffPortalLinks.runsheetId, sheet.id)).limit(1);
            if (existing) {
              staffPortalToken = existing.token;
            } else {
              staffPortalToken = cryptoMod.randomBytes(24).toString('hex');
              await db.insert(staffPortalLinks).values({
                ownerId: ctx.user.id,
                runsheetId: sheet.id,
                token: staffPortalToken,
                label: name,
                createdAt: Date.now(),
              });
            }
          }

          events.push({
            bookingId: booking.id,
            runsheetId: sheet?.id ?? null,
            name,
            dateLabel: fmtLong(bDate),
            timeLabel: fmtTime(bDate),
            guestCount: booking.guestCount ?? null,
            spaceName: booking.spaceName ?? null,
            staffPortalToken,
            staffPortalUrl: staffPortalToken ? `${baseUrl}/staff/${staffPortalToken}` : null,
          });
        }

        return {
          events,
          weekLabel,
          venueName: vs?.name ?? '',
          staffBriefingSubject: (vs as any)?.staffBriefingSubject as string ?? null,
          staffBriefingBody: (vs as any)?.staffBriefingBody as string ?? null,
        };
      }),

    /** Generate the weekly runsheet email HTML without sending it. */
    previewWeekly: protectedProcedure
      .input(z.object({
        weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        subject: z.string().optional(),
        /** Override the intro paragraph shown under the header */
        customIntro: z.string().optional(),
        /** Append a "View live runsheet →" link to each event card */
        includeStaffLinks: z.boolean().optional(),
        /** Append a "Download BEO PDF →" link to each event card */
        includeBeoLinks: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { venueSettings, bookings: bookingsTable, runsheets, runsheetItems, fnbItems: fnbItemsTable, staffPortalLinks } = await import('../drizzle/schema');
        const { eq, and, gte, lte } = await import('drizzle-orm');
        const cryptoMod = await import('crypto');
        const db = await getDb();
        if (!db) throw new Error('DB not available');

        const [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        const tz = vs?.timezone || 'Pacific/Auckland';
        const weekStartDate = new Date(`${input.weekStart}T00:00:00`);
        const weekEndDate = new Date(weekStartDate);
        weekEndDate.setDate(weekEndDate.getDate() + 6);
        weekEndDate.setHours(23, 59, 59, 999);

        const allBookings = await db.select().from(bookingsTable)
          .where(and(
            eq(bookingsTable.ownerId, ctx.user.id),
            gte(bookingsTable.eventDate, weekStartDate),
            lte(bookingsTable.eventDate, weekEndDate),
          ))
          .orderBy(bookingsTable.eventDate);

        if (!allBookings.length) throw new Error('No events found for that week.');

        // Always use the production public base URL — never REPLIT_DEV_DOMAIN.
        const baseUrl = (process.env.PUBLIC_BASE_URL ?? 'https://venueflowhq.com').replace(/\/$/, '');

        const fmtDate = (d: Date) => new Intl.DateTimeFormat('en-NZ', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
        const fmtTime = (d: Date) => new Intl.DateTimeFormat('en-NZ', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true }).format(d);

        const byDay: Map<string, typeof allBookings> = new Map();
        for (const b of allBookings) {
          const d = b.eventDate instanceof Date ? b.eventDate : new Date(b.eventDate as any);
          const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
          if (!byDay.has(dayKey)) byDay.set(dayKey, []);
          byDay.get(dayKey)!.push(b);
        }

        let dayBlocksHtml = '';
        for (const [dayKey, dayBookings] of Array.from(byDay.entries()).sort()) {
          const dayDate = new Date(`${dayKey}T12:00:00`);
          const dayLabel = fmtDate(dayDate);
          let eventsHtml = '';
          for (const booking of dayBookings) {
            const bDate = booking.eventDate instanceof Date ? booking.eventDate : new Date(booking.eventDate as any);
            const timeLabel = fmtTime(bDate);
            const name = [booking.firstName, booking.lastName].filter(Boolean).join(' ') || 'Unnamed Event';
            const guestCount = booking.guestCount ?? '—';
            const space = booking.spaceName ?? '';
            const eventType = booking.eventType ?? '';
            const [sheet] = await db.select().from(runsheets)
              .where(and(eq(runsheets.bookingId, booking.id), eq(runsheets.ownerId, ctx.user.id)))
              .orderBy(runsheets.createdAt).limit(1);
            let timelineHtml = '';
            let fnbHtml = '';
            if (sheet) {
              const items = await db.select().from(runsheetItems).where(eq(runsheetItems.runsheetId, sheet.id)).orderBy(runsheetItems.sortOrder);
              if (items.length) {
                timelineHtml = `<tr><td colspan="2" style="padding:6px 0 2px;font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#6b7280">TIMELINE</td></tr>` +
                  items.map(it => {
                    const t = it.time ? `<span style="font-family:monospace;color:#374151;min-width:48px;display:inline-block">${it.time}</span> ` : '';
                    return `<tr><td style="padding:2px 0;font-size:13px;color:#374151" colspan="2">${t}${it.title ?? ''}${it.description ? `<span style="color:#6b7280"> — ${it.description}</span>` : ''}</td></tr>`;
                  }).join('');
              }
              const fnb = await db.select().from(fnbItemsTable).where(and(eq(fnbItemsTable.runsheetId, sheet.id), eq(fnbItemsTable.ownerId, ctx.user.id)));
              if (fnb.length) {
                const foodItems = fnb.filter(f => (f.course ?? '') !== 'Drinks');
                const drinkItems = fnb.filter(f => (f.course ?? '') === 'Drinks');
                const renderFnbRows = (items: typeof fnb) => items.map(f =>
                  `<tr><td style="padding:2px 0;font-size:13px;color:#374151">${f.qty && f.qty > 1 ? `${f.qty}× ` : ''}${f.dishName}${f.dietary ? ` <span style="font-size:11px;color:#d97706">[${f.dietary}]</span>` : ''}</td><td style="font-size:12px;color:#6b7280;text-align:right">${f.course ?? ''}</td></tr>`
                ).join('');
                if (foodItems.length) fnbHtml += `<tr><td colspan="2" style="padding:6px 0 2px;font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#6b7280">FOOD</td></tr>` + renderFnbRows(foodItems);
                if (drinkItems.length) fnbHtml += `<tr><td colspan="2" style="padding:6px 0 2px;font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#6b7280">DRINKS</td></tr>` + renderFnbRows(drinkItems);
              }
            }
            const metaRows = [
              space && `<tr><td style="font-size:12px;color:#6b7280;padding:1px 0;width:80px">Space</td><td style="font-size:12px;color:#374151">${space}</td></tr>`,
              eventType && `<tr><td style="font-size:12px;color:#6b7280;padding:1px 0">Type</td><td style="font-size:12px;color:#374151">${eventType}</td></tr>`,
              booking.notes && `<tr><td style="font-size:12px;color:#6b7280;padding:1px 0;vertical-align:top">Notes</td><td style="font-size:12px;color:#374151">${booking.notes}</td></tr>`,
            ].filter(Boolean).join('');

            // Build action links row
            const actionLinks: string[] = [];
            if (input.includeStaffLinks && sheet) {
              const [existingLink] = await db.select().from(staffPortalLinks)
                .where(eq(staffPortalLinks.runsheetId, sheet.id)).limit(1);
              const token = existingLink?.token ?? (() => {
                const t = cryptoMod.randomBytes(24).toString('hex');
                db.insert(staffPortalLinks).values({ ownerId: ctx.user.id, runsheetId: sheet.id, token: t, label: name, createdAt: Date.now() }).catch(() => {});
                return t;
              })();
              actionLinks.push(`<a href="${baseUrl}/staff/${token}" style="display:inline-block;background:#1a3a2a;color:#f5e6c8;text-decoration:none;font-size:11px;font-weight:bold;letter-spacing:1px;padding:5px 12px;border-radius:3px">VIEW LIVE RUNSHEET →</a>`);
            }
            if (input.includeBeoLinks) {
              let beoToken = (booking as any).beoShareToken as string | null;
              if (!beoToken) {
                beoToken = cryptoMod.randomBytes(16).toString('hex');
                await db.update(bookingsTable).set({ beoShareToken: beoToken }).where(eq(bookingsTable.id, booking.id));
              }
              actionLinks.push(`<a href="${baseUrl}/api/beo/public/${beoToken}" style="display:inline-block;background:#f9f5f0;color:#1a3a2a;text-decoration:none;font-size:11px;font-weight:bold;letter-spacing:1px;padding:5px 12px;border-radius:3px;border:1px solid #d4c5a9">DOWNLOAD BEO PDF →</a>`);
            }
            const actionRow = actionLinks.length
              ? `<div style="margin-top:12px;padding-top:10px;border-top:1px solid #f0ebe3;display:flex;gap:8px;flex-wrap:wrap">${actionLinks.join('')}</div>`
              : '';

            eventsHtml += `
              <div style="background:#fff;border:1px solid #e5e7eb;margin-bottom:12px;border-radius:4px;overflow:hidden">
                <div style="background:#f9f5f0;border-bottom:1px solid #e5e7eb;padding:10px 16px;display:flex;justify-content:space-between;align-items:baseline">
                  <div>
                    <span style="font-size:15px;font-weight:bold;color:#1a1209">${name}</span>
                    ${eventType ? `<span style="font-size:12px;color:#6b7280;margin-left:8px">${eventType}</span>` : ''}
                  </div>
                  <div style="text-align:right;font-size:13px;color:#374151">
                    <strong>${timeLabel}</strong> &nbsp;·&nbsp; ${guestCount} pax
                  </div>
                </div>
                <div style="padding:12px 16px">
                  <table style="width:100%;border-collapse:collapse">
                    ${metaRows}${timelineHtml}${fnbHtml}
                  </table>
                  ${!sheet ? '<p style="font-size:12px;color:#9ca3af;margin:4px 0">No runsheet found for this event.</p>' : ''}
                  ${actionRow}
                </div>
              </div>`;
          }
          dayBlocksHtml += `
            <div style="margin-bottom:24px">
              <div style="background:#1a3a2a;color:#f5e6c8;padding:8px 16px;font-size:13px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;border-radius:4px 4px 0 0">
                ${dayLabel}
              </div>
              ${eventsHtml}
            </div>`;
        }

        const venueName = vs?.name ?? 'Your Venue';
        const subject = input.subject || `Staff Runsheets — Week of ${input.weekStart}`;
        const introText = input.customIntro?.trim()
          || `${allBookings.length} event${allBookings.length !== 1 ? 's' : ''} this week. Please review your assigned shifts and reach out if anything needs clarifying.`;
        const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f7f3ee">
<div style="font-family:sans-serif;max-width:700px;margin:0 auto;background:#f7f3ee;padding:24px">
  <div style="background:#1a3a2a;color:#f5e6c8;padding:20px 24px;border-radius:8px 8px 0 0">
    <div style="font-size:11px;letter-spacing:3px;text-transform:uppercase;opacity:0.7">${venueName}</div>
    <div style="font-size:22px;font-weight:bold;margin-top:4px">Staff Runsheets</div>
    <div style="font-size:13px;opacity:0.8;margin-top:2px">Week of ${fmtDate(weekStartDate)}</div>
  </div>
  <div style="background:#fff;border:1px solid #e5e7eb;border-top:none;padding:20px 24px;border-radius:0 0 8px 8px">
    <p style="font-size:13px;color:#6b7280;margin:0 0 20px;white-space:pre-wrap">${introText}</p>
    ${dayBlocksHtml}
    <div style="border-top:1px solid #e5e7eb;margin-top:16px;padding-top:12px;font-size:11px;color:#9ca3af;text-align:center">
      Sent via VenueFlowHQ · ${venueName}
    </div>
  </div>
</div>
</body></html>`;
        return { html, subject, eventCount: allBookings.length };
      }),

    sendWeekly: protectedProcedure
      .input(z.object({
        /** Monday of the target week, YYYY-MM-DD */
        weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        /** Recipient email addresses */
        to: z.array(z.string().email()).min(1),
        /** Optional subject override */
        subject: z.string().optional(),
        /** Pre-built HTML from preview (skips HTML generation if provided) */
        html: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { venueSettings, bookings: bookingsTable, runsheets, runsheetItems, fnbItems: fnbItemsTable } = await import('../drizzle/schema');
        const { eq, and, gte, lte } = await import('drizzle-orm');
        const nodemailer = await import('nodemailer');
        const db = await getDb();
        if (!db) throw new Error('DB not available');

        const [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        if (!vs?.smtpHost || !vs?.smtpUser || !vs?.smtpPass) throw new Error('SMTP not configured — add email settings in Settings → Email.');

        // Build week date range (Mon 00:00 → Sun 23:59 in venue timezone)
        const tz = vs.timezone || 'Pacific/Auckland';
        const weekStartDate = new Date(`${input.weekStart}T00:00:00`);
        const weekEndDate = new Date(weekStartDate);
        weekEndDate.setDate(weekEndDate.getDate() + 6);
        weekEndDate.setHours(23, 59, 59, 999);

        // Fetch all bookings in the window
        const allBookings = await db.select().from(bookingsTable)
          .where(and(
            eq(bookingsTable.ownerId, ctx.user.id),
            gte(bookingsTable.eventDate, weekStartDate),
            lte(bookingsTable.eventDate, weekEndDate),
          ))
          .orderBy(bookingsTable.eventDate);

        if (!allBookings.length) throw new Error('No events found for that week.');

        // If caller passed pre-built HTML (from preview/edit step), skip HTML generation
        if (input.html) {
          const subject = input.subject || `Staff Runsheets — Week of ${input.weekStart}`;
          const transporter2 = nodemailer.default.createTransport({
            host: vs.smtpHost, port: vs.smtpPort ?? 587,
            secure: (vs.smtpSecure ?? 0) === 1 || (vs.smtpPort ?? 587) === 465,
            auth: { user: vs.smtpUser, pass: vs.smtpPass },
            tls: smtpTls(),
          } as any);
          const fromName2 = vs.smtpFromName ?? vs.name ?? 'VenueFlowHQ';
          const fromEmail2 = vs.smtpFromEmail ?? vs.smtpUser!;
          await transporter2.sendMail({
            from: `"${fromName2}" <${fromEmail2}>`,
            to: input.to,
            replyTo: vs.notificationEmail ?? fromEmail2,
            subject,
            html: input.html,
          });
          return { success: true, eventCount: allBookings.length };
        }

        // For each booking fetch its most recent runsheet + items + F&B
        const fmtDate = (d: Date) => new Intl.DateTimeFormat('en-NZ', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
        const fmtTime = (d: Date) => new Intl.DateTimeFormat('en-NZ', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true }).format(d);

        // Group bookings by calendar day
        const byDay: Map<string, typeof allBookings> = new Map();
        for (const b of allBookings) {
          const d = b.eventDate instanceof Date ? b.eventDate : new Date(b.eventDate as any);
          const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
          if (!byDay.has(dayKey)) byDay.set(dayKey, []);
          byDay.get(dayKey)!.push(b);
        }

        const dayColors = ['#1a3a2a','#2d5a3d','#1a3a2a','#2d5a3d','#1a3a2a','#2d5a3d','#1a3a2a'];
        let dayBlocksHtml = '';

        for (const [dayKey, dayBookings] of Array.from(byDay.entries()).sort()) {
          const dayDate = new Date(`${dayKey}T12:00:00`);
          const dayLabel = fmtDate(dayDate);

          let eventsHtml = '';
          for (const booking of dayBookings) {
            const bDate = booking.eventDate instanceof Date ? booking.eventDate : new Date(booking.eventDate as any);
            const timeLabel = fmtTime(bDate);
            const name = [booking.firstName, booking.lastName].filter(Boolean).join(' ') || 'Unnamed Event';
            const guestCount = booking.guestCount ?? '—';
            const space = booking.spaceName ?? '';
            const eventType = booking.eventType ?? '';

            // Load runsheet (latest one for this booking)
            const [sheet] = await db.select().from(runsheets)
              .where(and(eq(runsheets.bookingId, booking.id), eq(runsheets.ownerId, ctx.user.id)))
              .orderBy(runsheets.createdAt)
              .limit(1);

            let timelineHtml = '';
            let fnbHtml = '';

            if (sheet) {
              const items = await db.select().from(runsheetItems)
                .where(eq(runsheetItems.runsheetId, sheet.id))
                .orderBy(runsheetItems.sortOrder);
              if (items.length) {
                timelineHtml = `<tr><td colspan="2" style="padding:6px 0 2px;font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#6b7280">TIMELINE</td></tr>` +
                  items.map(it => {
                    const t = it.time ? `<span style="font-family:monospace;color:#374151;min-width:48px;display:inline-block">${it.time}</span> ` : '';
                    return `<tr><td style="padding:2px 0;font-size:13px;color:#374151" colspan="2">${t}${it.title ?? ''}${it.description ? `<span style="color:#6b7280"> — ${it.description}</span>` : ''}</td></tr>`;
                  }).join('');
              }
              // F&B items
              const fnb = await db.select().from(fnbItemsTable)
                .where(and(eq(fnbItemsTable.runsheetId, sheet.id), eq(fnbItemsTable.ownerId, ctx.user.id)));
              if (fnb.length) {
                const foodItems = fnb.filter(f => (f.course ?? '') !== 'Drinks');
                const drinkItems = fnb.filter(f => (f.course ?? '') === 'Drinks');
                const renderFnbRows = (items: typeof fnb) => items.map(f =>
                  `<tr><td style="padding:2px 0;font-size:13px;color:#374151">${f.qty && f.qty > 1 ? `${f.qty}× ` : ''}${f.dishName}${f.dietary ? ` <span style="font-size:11px;color:#d97706">[${f.dietary}]</span>` : ''}</td><td style="font-size:12px;color:#6b7280;text-align:right">${f.course ?? ''}</td></tr>`
                ).join('');
                if (foodItems.length) {
                  fnbHtml += `<tr><td colspan="2" style="padding:6px 0 2px;font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#6b7280">FOOD</td></tr>` + renderFnbRows(foodItems);
                }
                if (drinkItems.length) {
                  fnbHtml += `<tr><td colspan="2" style="padding:6px 0 2px;font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:#6b7280">DRINKS</td></tr>` + renderFnbRows(drinkItems);
                }
              }
            }

            const metaRows = [
              space && `<tr><td style="font-size:12px;color:#6b7280;padding:1px 0;width:80px">Space</td><td style="font-size:12px;color:#374151">${space}</td></tr>`,
              eventType && `<tr><td style="font-size:12px;color:#6b7280;padding:1px 0">Type</td><td style="font-size:12px;color:#374151">${eventType}</td></tr>`,
              booking.notes && `<tr><td style="font-size:12px;color:#6b7280;padding:1px 0;vertical-align:top">Notes</td><td style="font-size:12px;color:#374151">${booking.notes}</td></tr>`,
            ].filter(Boolean).join('');

            eventsHtml += `
              <div style="background:#fff;border:1px solid #e5e7eb;margin-bottom:12px;border-radius:4px;overflow:hidden">
                <div style="background:#f9f5f0;border-bottom:1px solid #e5e7eb;padding:10px 16px;display:flex;justify-content:space-between;align-items:baseline">
                  <div>
                    <span style="font-size:15px;font-weight:bold;color:#1a1209">${name}</span>
                    ${eventType ? `<span style="font-size:12px;color:#6b7280;margin-left:8px">${eventType}</span>` : ''}
                  </div>
                  <div style="text-align:right;font-size:13px;color:#374151">
                    <strong>${timeLabel}</strong> &nbsp;·&nbsp; ${guestCount} pax
                  </div>
                </div>
                <div style="padding:12px 16px">
                  <table style="width:100%;border-collapse:collapse">
                    ${metaRows}
                    ${timelineHtml}
                    ${fnbHtml}
                  </table>
                  ${!sheet ? '<p style="font-size:12px;color:#9ca3af;margin:4px 0">No runsheet found for this event.</p>' : ''}
                </div>
              </div>`;
          }

          dayBlocksHtml += `
            <div style="margin-bottom:24px">
              <div style="background:#1a3a2a;color:#f5e6c8;padding:8px 16px;font-size:13px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;border-radius:4px 4px 0 0">
                ${dayLabel}
              </div>
              ${eventsHtml}
            </div>`;
        }

        const weekStartFormatted = fmtDate(weekStartDate);
        const weekEndFormatted = fmtDate(weekEndDate);
        const venueName = vs.name ?? 'Your Venue';
        const subject = input.subject || `Staff Runsheets — Week of ${input.weekStart}`;

        const html = `
          <div style="font-family:sans-serif;max-width:700px;margin:0 auto;background:#f7f3ee;padding:24px">
            <div style="background:#1a3a2a;color:#f5e6c8;padding:20px 24px;border-radius:8px 8px 0 0">
              <div style="font-size:11px;letter-spacing:3px;text-transform:uppercase;opacity:0.7">${venueName}</div>
              <div style="font-size:22px;font-weight:bold;margin-top:4px">Staff Runsheets</div>
              <div style="font-size:13px;opacity:0.8;margin-top:2px">Week of ${weekStartFormatted}</div>
            </div>
            <div style="background:#fff;border:1px solid #e5e7eb;border-top:none;padding:20px 24px;border-radius:0 0 8px 8px">
              <p style="font-size:13px;color:#6b7280;margin:0 0 20px">
                ${allBookings.length} event${allBookings.length !== 1 ? 's' : ''} this week. Please review your assigned shifts and reach out if anything needs clarifying.
              </p>
              ${dayBlocksHtml}
              <div style="border-top:1px solid #e5e7eb;margin-top:16px;padding-top:12px;font-size:11px;color:#9ca3af;text-align:center">
                Sent via VenueFlowHQ · ${venueName}
              </div>
            </div>
          </div>`;

        const transporter = nodemailer.default.createTransport({
          host: vs.smtpHost, port: vs.smtpPort ?? 587,
          secure: (vs.smtpSecure ?? 0) === 1 || (vs.smtpPort ?? 587) === 465,
          auth: { user: vs.smtpUser, pass: vs.smtpPass },
          tls: smtpTls(),
        } as any);
        const fromName = vs.smtpFromName ?? vs.name ?? 'VenueFlowHQ';
        const fromEmail = vs.smtpFromEmail ?? vs.smtpUser!;
        await transporter.sendMail({
          from: `"${fromName}" <${fromEmail}>`,
          to: input.to,
          replyTo: vs.notificationEmail ?? fromEmail,
          subject,
          html,
          text: `Staff Runsheets — Week of ${input.weekStart}\n\n${allBookings.map(b => {
            const d = b.eventDate instanceof Date ? b.eventDate : new Date(b.eventDate as any);
            return `${fmtDate(d)} ${fmtTime(d)} — ${[b.firstName, b.lastName].filter(Boolean).join(' ')} (${b.guestCount ?? '?'} pax) — ${b.spaceName ?? ''}`;
          }).join('\n')}`,
        });
        return { success: true, eventCount: allBookings.length };
      }),
  }),

  // ─── Email Templates ──────────────────────────────────────────────────────
  templates: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { emailTemplates } = await import('../drizzle/schema');
      const { eq, desc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(emailTemplates).where(eq(emailTemplates.ownerId, ctx.user.id)).orderBy(desc(emailTemplates.createdAt));
    }),
    create: protectedProcedure
      .input(z.object({
        name: z.string().min(1),
        subject: z.string().min(1),
        body: z.string().min(1),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { emailTemplates } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(emailTemplates).values({ ...input, ownerId: ctx.user.id });
        return { success: true };
      }),
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).optional(),
        subject: z.string().min(1).optional(),
        body: z.string().min(1).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { emailTemplates } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...data } = input;
        await db.update(emailTemplates).set({ ...data, updatedAt: new Date() }).where(and(eq(emailTemplates.id, id), eq(emailTemplates.ownerId, ctx.user.id)));
        return { success: true };
      }),
    // Add the built-in starter set (shared/starterTemplates.ts), skipping any
    // the venue already has by name — safe to press twice.
    addStarters: protectedProcedure
      .mutation(async ({ ctx }) => {
        const { getDb } = await import('./db');
        const { emailTemplates } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const { STARTER_TEMPLATES } = await import('@shared/starterTemplates');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const existing = await db.select({ name: emailTemplates.name }).from(emailTemplates).where(eq(emailTemplates.ownerId, ctx.user.id));
        const have = new Set(existing.map(t => t.name.trim().toLowerCase()));
        const toAdd = STARTER_TEMPLATES.filter(t => !have.has(t.name.toLowerCase()));
        if (toAdd.length) await db.insert(emailTemplates).values(toAdd.map(t => ({ ...t, ownerId: ctx.user.id })));
        return { added: toAdd.length, skipped: STARTER_TEMPLATES.length - toAdd.length };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { emailTemplates } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(emailTemplates).where(and(eq(emailTemplates.id, input.id), eq(emailTemplates.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),
  // ─── Win back ────────────────────────────────────────────────────────────
  // Lost and gone-quiet enquiries, plus "same time next year" clients, and a
  // personalised bulk send that never emails a lead twice within 90 days.
  winBack: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { winBackCandidates, sameTimeNextYear } = await import('./leadRetention');
      const [cands, annual] = await Promise.all([winBackCandidates(ctx.user.id), sameTimeNextYear(ctx.user.id)]);
      return { ...cands, annual };
    }),
    setAnnualTypes: protectedProcedure
      .input(z.object({ types: z.array(z.string().max(100)).max(50) }))
      .mutation(async ({ input, ctx }) => {
        const { setAnnualTypes } = await import('./leadRetention');
        return setAnnualTypes(ctx.user.id, input.types);
      }),
    // The email exactly as one lead would get it.
    preview: protectedProcedure
      .input(z.object({ leadId: z.number(), subject: z.string().max(500), body: z.string().max(20000) }))
      .query(async ({ input, ctx }) => {
        const lead = await getLeadById(input.leadId, ctx.user.id);
        if (!lead) throw new TRPCError({ code: 'NOT_FOUND', message: 'Enquiry not found' });
        const { renderTemplateForLead } = await import('./leadRetention');
        const vs = await getVenueSettings(ctx.user.id);
        return renderTemplateForLead(ctx.user.id, lead, input.subject, input.body, vs);
      }),
    send: protectedProcedure
      .input(z.object({
        leadIds: z.array(z.number()).min(1).max(200),
        subject: z.string().trim().min(1).max(500),
        body: z.string().trim().min(1).max(20000),
      }))
      .mutation(async ({ input, ctx }) => {
        const { sendWinBack } = await import('./leadRetention');
        return sendWinBack(ctx.user.id, input.leadIds, input.subject, input.body);
      }),
  }),
  // ─── Quote ───────────────────────────────────────────────────────────────
  quote: router({
    save: protectedProcedure
      .input(z.object({
        proposalId: z.number(),
        minimumSpend: z.number().optional(),
        foodTotal: z.number().optional(),
        autoBarTab: z.boolean().default(true),
        notes: z.string().optional(),
        items: z.array(z.object({
          id: z.number().optional(),
          type: z.string().default('custom'),
          name: z.string(),
          description: z.string().optional(),
          qty: z.number().default(1),
          unitPrice: z.number().default(0),
          sortOrder: z.number().default(0),
        })),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ proposal: input.proposalId }, ctx.user.id);
        const proposal = await getProposalById(input.proposalId, ctx.user.id);
        if (proposal && isProposalLocked(proposal.status)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: proposalLockedMessage(proposal.status) });
        }
        const { getDb } = await import('./db');
        const { quoteSettings, quoteItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Upsert quote settings
        const existing = await db.select().from(quoteSettings)
          .where(and(eq(quoteSettings.proposalId, input.proposalId), eq(quoteSettings.ownerId, ctx.user.id)))
          .limit(1);
        if (existing.length > 0) {
          await db.update(quoteSettings)
            .set({ minimumSpend: input.minimumSpend?.toString(), foodTotal: input.foodTotal?.toString(), autoBarTab: input.autoBarTab, notes: input.notes })
            .where(eq(quoteSettings.id, existing[0].id));
        } else {
          await db.insert(quoteSettings).values({ proposalId: input.proposalId, ownerId: ctx.user.id, minimumSpend: input.minimumSpend?.toString(), foodTotal: input.foodTotal?.toString(), autoBarTab: input.autoBarTab, notes: input.notes });
        }
        // Replace all quote items for this proposal
        await db.delete(quoteItems).where(and(eq(quoteItems.proposalId, input.proposalId), eq(quoteItems.ownerId, ctx.user.id)));
        if (input.items.length > 0) {
          await db.insert(quoteItems).values(input.items.map((item, i) => ({
            proposalId: input.proposalId,
            ownerId: ctx.user.id,
            type: item.type,
            name: item.name,
            description: item.description,
            qty: item.qty.toString(),
            unitPrice: item.unitPrice.toString(),
            sortOrder: item.sortOrder ?? i,
          })));
        }
        return { success: true };
      }),
    get: protectedProcedure
      .input(z.object({ proposalId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { quoteSettings, quoteItems } = await import('../drizzle/schema');
        const { eq, and, asc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [settings] = await db.select().from(quoteSettings)
          .where(and(eq(quoteSettings.proposalId, input.proposalId), eq(quoteSettings.ownerId, ctx.user.id)))
          .limit(1);
        const items = await db.select().from(quoteItems)
          .where(and(eq(quoteItems.proposalId, input.proposalId), eq(quoteItems.ownerId, ctx.user.id)))
          .orderBy(asc(quoteItems.sortOrder));
        return { settings: settings ?? null, items };
      }),
    getByToken: publicProcedure
      .input(z.object({ token: z.string(), proposalId: z.number() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('quote:getByToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { quoteSettings, quoteItems, proposals } = await import('../drizzle/schema');
        const { eq, asc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [proposal] = await db.select().from(proposals).where(eq(proposals.publicToken, input.token)).limit(1);
        if (!proposal || proposal.id !== input.proposalId) return null;
        const [settings] = await db.select().from(quoteSettings).where(eq(quoteSettings.proposalId, input.proposalId)).limit(1);
        const items = await db.select().from(quoteItems).where(eq(quoteItems.proposalId, input.proposalId)).orderBy(asc(quoteItems.sortOrder));
        return { settings: settings ?? null, items };
      }),
  }),

  // ─── Floor Plans ────────────────────────────────────────────────────────────
  floorPlans: router({
    list: protectedProcedure
      .input(z.object({ bookingId: z.number().optional() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { floorPlans } = await import('../drizzle/schema');
        const { eq, and, desc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const conditions = [eq(floorPlans.ownerId, ctx.user.id)];
        if (input.bookingId) conditions.push(eq(floorPlans.bookingId, input.bookingId));
        return db.select().from(floorPlans).where(and(...conditions)).orderBy(desc(floorPlans.createdAt));
      }),
    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { floorPlans } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [plan] = await db.select().from(floorPlans).where(and(eq(floorPlans.id, input.id), eq(floorPlans.ownerId, ctx.user.id))).limit(1);
        return plan ?? null;
      }),
    save: protectedProcedure
      .input(z.object({
        id: z.number().optional(),
        bookingId: z.number().optional(),
        name: z.string().default('Floor Plan'),
        bgImageUrl: z.string().optional(),
        canvasData: z.any().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ booking: input.bookingId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { floorPlans } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        try {
          if (input.id) {
            await db.update(floorPlans).set({ name: input.name, bgImageUrl: input.bgImageUrl, canvasData: input.canvasData, bookingId: input.bookingId, updatedAt: new Date() }).where(and(eq(floorPlans.id, input.id), eq(floorPlans.ownerId, ctx.user.id)));
            return { id: input.id };
          } else {
            const [result] = await db.insert(floorPlans).values({ ownerId: ctx.user.id, bookingId: input.bookingId, name: input.name, bgImageUrl: input.bgImageUrl, canvasData: input.canvasData }).returning({ id: floorPlans.id });
            return { id: result.id };
          }
        } catch (err: any) {
          // Surface the real cause in the server logs and to the client so save
          // failures are diagnosable instead of a generic toast.
          console.error('[floorPlans.save] failed:', err?.message, err);
          throw new Error(`Could not save floor plan: ${err?.message || 'database error'}`);
        }
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { floorPlans } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(floorPlans).where(and(eq(floorPlans.id, input.id), eq(floorPlans.ownerId, ctx.user.id)));
        return { success: true };
      }),
    generateShareLink: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { floorPlans } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { randomBytes } = await import('crypto');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const token = randomBytes(20).toString('hex');
        await db.update(floorPlans).set({ shareToken: token }).where(and(eq(floorPlans.id, input.id), eq(floorPlans.ownerId, ctx.user.id)));
        return { token };
      }),
    getByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('floorPlan:getByToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { floorPlans } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [plan] = await db.select().from(floorPlans).where(eq(floorPlans.shareToken, input.token)).limit(1);
        return plan ?? null;
      }),
  }),

  // ─── Setup Instructions ──────────────────────────────────────────────────────
  setupInstructions: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { setupInstructions } = await import('../drizzle/schema');
      const { eq, asc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(setupInstructions).where(eq(setupInstructions.ownerId, ctx.user.id)).orderBy(asc(setupInstructions.sortOrder), asc(setupInstructions.createdAt));
    }),
    create: protectedProcedure
      .input(z.object({ title: z.string().min(1), content: z.string().optional(), category: z.string().optional(), images: z.array(z.string()).optional() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { setupInstructions } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const now = Date.now();
        await db.insert(setupInstructions).values({ ownerId: ctx.user.id, title: input.title, content: input.content ?? null, category: input.category ?? 'general', images: input.images ?? [], sortOrder: 0, createdAt: now, updatedAt: now });
        return { success: true };
      }),
    update: protectedProcedure
      .input(z.object({ id: z.number(), title: z.string().min(1).optional(), content: z.string().nullable().optional(), category: z.string().optional(), images: z.array(z.string()).optional() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { setupInstructions } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...rest } = input;
        await db.update(setupInstructions).set({ ...rest, updatedAt: Date.now() }).where(and(eq(setupInstructions.id, id), eq(setupInstructions.ownerId, ctx.user.id)));
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { setupInstructions } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(setupInstructions).where(and(eq(setupInstructions.id, input.id), eq(setupInstructions.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Table Setups ────────────────────────────────────────────────────────────
  tableSetups: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { tableSetups } = await import('../drizzle/schema');
      const { eq, desc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(tableSetups).where(eq(tableSetups.ownerId, ctx.user.id)).orderBy(desc(tableSetups.createdAt));
    }),
    save: protectedProcedure
      .input(z.object({ id: z.number().optional(), name: z.string().default('Table Setup'), description: z.string().optional(), canvasData: z.any().optional() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { tableSetups } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const now = Date.now();
        if (input.id) {
          await db.update(tableSetups).set({ name: input.name, description: input.description ?? null, canvasData: input.canvasData, updatedAt: now }).where(and(eq(tableSetups.id, input.id), eq(tableSetups.ownerId, ctx.user.id)));
          return { id: input.id };
        } else {
          const [result] = await db.insert(tableSetups).values({ ownerId: ctx.user.id, name: input.name, description: input.description ?? null, canvasData: input.canvasData, createdAt: now, updatedAt: now }).returning({ id: tableSetups.id });
          return { id: result.id };
        }
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { tableSetups } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(tableSetups).where(and(eq(tableSetups.id, input.id), eq(tableSetups.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Waitlist ────────────────────────────────────────────────────────────────
  waitlist: router({
    join: publicProcedure
      .input(z.object({
        name: z.string().min(1),
        email: z.string().email(),
        venueName: z.string().optional(),
        message: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('waitlist:join', getRequestIp(ctx.req), 10, 60_000);
        const { getDb } = await import('./db');
        const { waitlist } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(waitlist).values({
          name: input.name,
          email: input.email,
          venueName: input.venueName ?? null,
          message: input.message ?? null,
        });
        return { success: true };
      }),

    // VenueFlowHQ's own marketing waitlist — the platform admin's, never a
    // venue's. Without the role check every venue account could read every
    // signup's name and email.
    list: protectedProcedure.query(async ({ ctx }) => {
      if (ctx.user.role !== 'admin' || ctx.isTeamMember || ctx.isStaff || ctx.loginId) throw new TRPCError({ code: 'FORBIDDEN', message: 'Not available for this account' });
      const { getDb } = await import('./db');
      const { waitlist } = await import('../drizzle/schema');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(waitlist).orderBy(waitlist.createdAt);
    }),
  }),

  // ─── Checklists ─────────────────────────────────────────────────────────────
  checklists: router({
    listTemplates: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { checklistTemplates } = await import('../drizzle/schema');
      const { eq, desc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(checklistTemplates).where(eq(checklistTemplates.ownerId, ctx.user.id)).orderBy(desc(checklistTemplates.createdAt));
    }),
    createTemplate: protectedProcedure
      .input(z.object({
        name: z.string(),
        description: z.string().optional(),
        items: z.array(z.object({ id: z.string(), text: z.string().max(CHECKLIST_ITEM_MAX_CHARS), category: z.string().optional(), required: z.boolean().optional() })),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { checklistTemplates } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [result] = await db.insert(checklistTemplates).values({ ownerId: ctx.user.id, name: input.name, description: input.description, items: input.items }).returning({ id: checklistTemplates.id });
        return { id: result.id, ...input };
      }),
    updateTemplate: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().optional(),
        description: z.string().optional(),
        items: z.array(z.object({ id: z.string(), text: z.string().max(CHECKLIST_ITEM_MAX_CHARS), category: z.string().optional(), required: z.boolean().optional() })).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { checklistTemplates } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...data } = input;
        await db.update(checklistTemplates).set(data).where(and(eq(checklistTemplates.id, id), eq(checklistTemplates.ownerId, ctx.user.id)));
        return { success: true };
      }),
    deleteTemplate: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { checklistTemplates } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(checklistTemplates).where(and(eq(checklistTemplates.id, input.id), eq(checklistTemplates.ownerId, ctx.user.id)));
        return { success: true };
      }),
    assignToBooking: protectedProcedure
      .input(z.object({
        templateId: z.number(),
        bookingId: z.number(),
        name: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ booking: input.bookingId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { checklistTemplates, checklistInstances } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Scope the template read to the caller's own tenant — without the
        // ownerId filter any authenticated user could copy another venue's
        // template by guessing numeric IDs (IDOR).
        const [template] = await db.select().from(checklistTemplates)
          .where(and(eq(checklistTemplates.id, input.templateId), eq(checklistTemplates.ownerId, ctx.user.id))).limit(1);
        if (!template) throw new Error('Template not found');
        const items = ((template.items as any[]) ?? []).map(item => ({ ...item, checked: false }));
        // The template's items go onto the event's one checklist — the run
        // sheet's. With no run sheet yet they wait in a bookingId-only list,
        // which is carried over when the run sheet's checklist is first made.
        const { findEventRunsheet, getOrCreateRunsheetChecklist } = await import('./eventChecklist');
        const runsheet = await findEventRunsheet(ctx.user.id, input.bookingId);
        if (runsheet) {
          const instance = await getOrCreateRunsheetChecklist(ctx.user.id, runsheet.id, {
            bookingId: input.bookingId,
            name: runsheet.title ? `${runsheet.title} — Staff Checklist` : undefined,
            addItems: items,
          });
          return { id: instance.id };
        }
        const [result] = await db.insert(checklistInstances).values({ templateId: input.templateId, bookingId: input.bookingId, ownerId: ctx.user.id, name: input.name ?? template.name, items }).returning({ id: checklistInstances.id });
        return { id: result.id };
      }),
    // The event's checklist is its run sheet's (see server/eventChecklist.ts).
    getForBooking: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { readEventChecklist } = await import('./eventChecklist');
        return readEventChecklist(ctx.user.id, input.bookingId);
      }),
    updateInstance: protectedProcedure
      .input(z.object({
        id: z.number(),
        items: z.array(z.object({ id: z.string(), text: z.string(), category: z.string().optional(), required: z.boolean().optional(), checked: z.boolean(), checkedAt: z.string().optional(), notes: z.string().optional() })),
        completedAt: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { checklistInstances } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.update(checklistInstances)
          .set({ items: input.items, completedAt: input.completedAt ? new Date(input.completedAt) : undefined })
          .where(and(eq(checklistInstances.id, input.id), eq(checklistInstances.ownerId, ctx.user.id)));
        return { success: true };
      }),
    deleteInstance: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { checklistInstances } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(checklistInstances).where(and(eq(checklistInstances.id, input.id), eq(checklistInstances.ownerId, ctx.user.id)));
        return { success: true };
      }),

    getOrCreateForRunsheet: protectedProcedure
      .input(z.object({
        runsheetId: z.number(),
        // The event this sheet belongs to, when the sheet itself only carries
        // a leadId — stamped on the checklist so /checklist finds it.
        bookingId: z.number().optional(),
        name: z.string().optional(),
        defaultItems: z.array(z.object({ id: z.string(), text: z.string().max(CHECKLIST_ITEM_MAX_CHARS), category: z.string().optional(), checked: z.boolean() })).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ runsheet: input.runsheetId, booking: input.bookingId }, ctx.user.id);
        // Also folds in the event's old /checklist lists, once (F-29).
        const { getOrCreateRunsheetChecklist } = await import('./eventChecklist');
        return getOrCreateRunsheetChecklist(ctx.user.id, input.runsheetId, {
          bookingId: input.bookingId,
          name: input.name,
          defaultItems: input.defaultItems,
        });
      }),

    getByShareToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('checklistInstance:getByShareToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { checklistInstances } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [instance] = await db.select().from(checklistInstances).where(eq(checklistInstances.shareToken, input.token)).limit(1);
        return instance ?? null;
      }),

    toggleItemByToken: publicProcedure
      .input(z.object({ token: z.string(), itemId: z.string(), checked: z.boolean() }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('checklistInstance:toggle', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { checklistInstances } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Locked read-change-write, like the run sheet's item edits, so a
        // tick and an edit made at the same moment don't undo each other.
        return db.transaction(async (tx) => {
          const [instance] = await tx.select().from(checklistInstances).where(eq(checklistInstances.shareToken, input.token)).limit(1).for('update');
          if (!instance) throw new Error('Checklist not found');
          const items = ((instance.items as any[]) ?? []).map(item =>
            item.id === input.itemId
              ? { ...item, checked: input.checked, checkedAt: input.checked ? new Date().toISOString() : undefined }
              : item
          );
          await tx.update(checklistInstances).set({ items, updatedAt: new Date() }).where(eq(checklistInstances.id, instance.id));
          return { success: true, items };
        });
      }),

    // The run sheet's checklist, one change at a time (see changeRunsheetChecklist):
    // add items, remove one, edit one item's words / category / notes / photo,
    // put the items in a new order, or rename the list. Each returns the list
    // as saved, staff ticks included.
    addItemsForRunsheet: protectedProcedure
      .input(z.object({
        runsheetId: z.number(),
        items: z.array(z.object({
          id: z.string().min(1).max(100),
          text: z.string().trim().min(1, 'An item needs some words').max(CHECKLIST_ITEM_MAX_CHARS),
          category: z.enum(EVENT_CHECKLIST_CATEGORIES).optional(),
        })).min(1).max(1000),
        // Leave out items whose words are already on the list (PULL BAR DRINKS).
        skipSameText: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { changeRunsheetChecklist } = await import('./eventChecklist');
        const { addEventChecklistItems } = await import('@shared/eventChecklistEdit');
        let added = 0;
        const saved = await changeRunsheetChecklist(ctx.user.id, input.runsheetId, inst => {
          const r = addEventChecklistItems(
            (inst.items ?? []) as any[],
            input.items.map(i => ({ id: i.id, text: i.text, category: i.category ?? 'other', checked: false })),
            { skipSameText: input.skipSameText },
          );
          added = r.added.length;
          return { items: r.items };
        });
        return { items: saved.items, name: saved.name, added };
      }),
    removeItemForRunsheet: protectedProcedure
      .input(z.object({ runsheetId: z.number(), itemId: z.string().max(100) }))
      .mutation(async ({ input, ctx }) => {
        const { changeRunsheetChecklist } = await import('./eventChecklist');
        const { removeEventChecklistItem } = await import('@shared/eventChecklistEdit');
        const saved = await changeRunsheetChecklist(ctx.user.id, input.runsheetId, inst => ({
          items: removeEventChecklistItem((inst.items ?? []) as any[], input.itemId),
        }));
        return { items: saved.items, name: saved.name };
      }),
    editItemForRunsheet: protectedProcedure
      .input(z.object({
        runsheetId: z.number(),
        itemId: z.string().max(100),
        text: z.string().trim().min(1, 'An item needs some words').max(CHECKLIST_ITEM_MAX_CHARS).optional(),
        category: z.enum(EVENT_CHECKLIST_CATEGORIES).optional(),
        notes: z.string().max(CHECKLIST_ITEM_MAX_CHARS).optional(),
        // A photo from /api/upload-image (or "" to take it off).
        imageUrl: z.string().max(2000).regex(/^(|\/(?!\/)\S*|https:\/\/\S+)$/, 'Not a photo address').optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { changeRunsheetChecklist } = await import('./eventChecklist');
        const { editEventChecklistItem } = await import('@shared/eventChecklistEdit');
        const saved = await changeRunsheetChecklist(ctx.user.id, input.runsheetId, inst => {
          const items = editEventChecklistItem((inst.items ?? []) as any[], input.itemId, { text: input.text, category: input.category, notes: input.notes, imageUrl: input.imageUrl });
          return items ? { items } : null;
        });
        return { items: saved.items, name: saved.name };
      }),
    reorderItemsForRunsheet: protectedProcedure
      .input(z.object({ runsheetId: z.number(), ids: z.array(z.string().max(100)).max(5000) }))
      .mutation(async ({ input, ctx }) => {
        const { changeRunsheetChecklist } = await import('./eventChecklist');
        const { reorderEventChecklist } = await import('@shared/eventChecklistEdit');
        const saved = await changeRunsheetChecklist(ctx.user.id, input.runsheetId, inst => ({
          items: reorderEventChecklist((inst.items ?? []) as any[], input.ids),
        }));
        return { items: saved.items, name: saved.name };
      }),
    renameForRunsheet: protectedProcedure
      .input(z.object({ runsheetId: z.number(), name: z.string().trim().min(1, 'Give the checklist a name').max(255) }))
      .mutation(async ({ input, ctx }) => {
        const { changeRunsheetChecklist } = await import('./eventChecklist');
        const saved = await changeRunsheetChecklist(ctx.user.id, input.runsheetId, () => ({ name: input.name }));
        return { items: saved.items, name: saved.name };
      }),

    // The whole list at once. The run sheet no longer uses this (it would
    // undo a tick made on the staff link after the sheet loaded its copy):
    // it is kept for a tab still open on an older version of the page.
    saveItemsForRunsheet: protectedProcedure
      .input(z.object({
        runsheetId: z.number(),
        items: z.array(z.object({ id: z.string(), text: z.string(), category: z.string().optional(), checked: z.boolean(), checkedAt: z.string().optional(), notes: z.string().optional(), imageUrl: z.string().optional() })),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { checklistInstances } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.update(checklistInstances)
          .set({ items: input.items, updatedAt: new Date() })
          .where(and(eq(checklistInstances.runsheetId, input.runsheetId), eq(checklistInstances.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Runsheets ────────────────────────────────────────────────────────────
  runsheets: router({
    list: protectedProcedure
      .input(z.object({ leadId: z.number().optional(), bookingId: z.number().optional() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheets, bookings } = await import('../drizzle/schema');
        const { eq, and, or, isNull, inArray } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const conditions = [eq(runsheets.ownerId, ctx.user.id)];
        // An event's sheets and its enquiry's sheets are the same sheets:
        // a sheet started from the enquiry may not be linked to the event
        // yet, and one made on the event carries the enquiry only through
        // the booking. Read both ways (see server/runsheetLinks.ts).
        if (input.leadId) {
          const ofLead = db.select({ id: bookings.id }).from(bookings)
            .where(and(eq(bookings.leadId, input.leadId), eq(bookings.ownerId, ctx.user.id)));
          conditions.push(or(eq(runsheets.leadId, input.leadId), inArray(runsheets.bookingId, ofLead))!);
        }
        if (input.bookingId) {
          const [b] = await db.select({ leadId: bookings.leadId }).from(bookings)
            .where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
          conditions.push(b?.leadId
            ? or(eq(runsheets.bookingId, input.bookingId), and(eq(runsheets.leadId, b.leadId), isNull(runsheets.bookingId)))!
            : eq(runsheets.bookingId, input.bookingId));
        }
        return db.select().from(runsheets).where(and(...conditions)).orderBy(runsheets.createdAt, runsheets.id);
      }),

    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheets, runsheetItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [sheet] = await db.select().from(runsheets)
          .where(and(eq(runsheets.id, input.id), eq(runsheets.ownerId, ctx.user.id)));
        if (!sheet) return null;
        const items = await db.select().from(runsheetItems)
          .where(eq(runsheetItems.runsheetId, input.id))
          .orderBy(runsheetItems.sortOrder);
        // Each attachment says whether its PDF is still on the server, so the
        // builder can ask for a re-upload instead of showing a dead link.
        const { withFileStatus } = await import('./uploadFiles');
        return { ...sheet, attachments: withFileStatus(sheet.attachments), items };
      }),

    // The open builder polls this to notice another save (someone else, or
    // another tab) before it saves over it. See server/runsheetVersion.ts.
    versionCheck: protectedProcedure
      .input(z.object({ id: z.number(), editorId: z.string().max(64) }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheets } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [row] = await db.select({ version: runsheets.version, lastEditorId: runsheets.lastEditorId })
          .from(runsheets).where(and(eq(runsheets.id, input.id), eq(runsheets.ownerId, ctx.user.id))).limit(1);
        if (!row) return null;
        return { version: row.version, mine: row.lastEditorId === input.editorId };
      }),

    // Upcoming events whose runsheet start time disagrees with the event's own
    // start time — left over from before the two were kept in step (F-08).
    // Shown on the Overview until each one is settled.
    startTimeMismatches: protectedProcedure
      .query(async ({ ctx }) => {
        const { getDb } = await import('./db');
        const { runsheets, bookings } = await import('../drizzle/schema');
        const { eq, and, gte, ne, isNotNull } = await import('drizzle-orm');
        const { startTimeOf } = await import('@shared/eventDate');
        const db = await getDb();
        if (!db) return [];
        const rows = await db.select({
          runsheetId: runsheets.id, title: runsheets.title, runsheetTime: runsheets.eventStartTime,
          bookingId: bookings.id, eventDate: bookings.eventDate, firstName: bookings.firstName, lastName: bookings.lastName,
        }).from(runsheets)
          .innerJoin(bookings, and(eq(bookings.id, runsheets.bookingId), eq(bookings.ownerId, ctx.user.id)))
          .where(and(
            eq(runsheets.ownerId, ctx.user.id),
            isNotNull(runsheets.eventStartTime),
            ne(bookings.status, 'cancelled'),
            gte(bookings.eventDate, new Date(Date.now() - 24 * 3600_000)),
          ))
          .orderBy(bookings.eventDate);
        return rows
          .map(r => ({ ...r, bookingTime: startTimeOf(r.eventDate) }))
          .filter(r => r.runsheetTime && r.bookingTime && r.runsheetTime !== r.bookingTime);
      }),

    // Settle one of those: keep the event's start time (the runsheet takes
    // it) or the runsheet's (the event and enquiry move to it).
    alignStartTime: protectedProcedure
      .input(z.object({ runsheetId: z.number(), keep: z.enum(['event', 'runsheet']) }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheets, bookings, leads } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { startTimeOf, withStartTime } = await import('@shared/eventDate');
        const { changedElsewhere } = await import('./runsheetVersion');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [rs] = await db.select({ bookingId: runsheets.bookingId, time: runsheets.eventStartTime }).from(runsheets)
          .where(and(eq(runsheets.id, input.runsheetId), eq(runsheets.ownerId, ctx.user.id))).limit(1);
        if (!rs?.bookingId) throw new TRPCError({ code: 'NOT_FOUND', message: "This runsheet isn't linked to an event." });
        const [b] = await db.select({ eventDate: bookings.eventDate, leadId: bookings.leadId }).from(bookings)
          .where(and(eq(bookings.id, rs.bookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
        if (!b) throw new TRPCError({ code: 'NOT_FOUND', message: "This runsheet's event no longer exists." });
        const sameEvent = and(eq(runsheets.bookingId, rs.bookingId), eq(runsheets.ownerId, ctx.user.id));
        if (input.keep === 'event') {
          const time = startTimeOf(b.eventDate);
          if (!time) throw new TRPCError({ code: 'BAD_REQUEST', message: "The event has no start time to use." });
          await db.update(runsheets).set({ eventStartTime: time, updatedAt: new Date(), ...changedElsewhere() }).where(sameEvent);
          return { time };
        }
        const time = rs.time ?? '';
        const next = withStartTime(b.eventDate, time);
        if (!time || !next || startTimeOf(next) !== time) throw new TRPCError({ code: 'BAD_REQUEST', message: "The runsheet's start time isn't a valid time." });
        await db.update(bookings).set({ eventDate: next, updatedAt: new Date() })
          .where(and(eq(bookings.id, rs.bookingId), eq(bookings.ownerId, ctx.user.id)));
        await db.update(runsheets).set({ eventDate: next, eventStartTime: time, updatedAt: new Date(), ...changedElsewhere() }).where(sameEvent);
        if (b.leadId) {
          const [l] = await db.select({ eventDate: leads.eventDate }).from(leads)
            .where(and(eq(leads.id, b.leadId), eq(leads.ownerId, ctx.user.id))).limit(1);
          const leadNext = l?.eventDate ? withStartTime(l.eventDate, time) : next;
          await db.update(leads).set({ eventDate: leadNext, updatedAt: new Date() })
            .where(and(eq(leads.id, b.leadId), eq(leads.ownerId, ctx.user.id)));
        }
        return { time };
      }),

    create: protectedProcedure
      .input(z.object({
        title: z.string(),
        leadId: z.number().optional(),
        bookingId: z.number().optional(),
        proposalId: z.number().optional(),
        eventDate: z.string().optional().nullable(),
        venueName: z.string().optional(),
        // Nullable so the client can send `field || null` uniformly (cleared
        // fields persist as null instead of being silently kept).
        spaceName: z.string().optional().nullable(),
        venueArea: z.string().optional().nullable(),
        eventStartTime: z.string().optional().nullable(),
        eventEndTime: z.string().optional().nullable(),
        contactName: z.string().max(255).optional().nullable(),
        contactEmail: z.string().max(320).optional().nullable(),
        contactPhone: z.string().max(50).optional().nullable(),
        guestCount: z.number().optional(),
        eventType: z.string().optional().nullable(),
        notes: z.string().optional().nullable(),
        dietaries: z.array(z.object({ name: z.string(), count: z.number(), notes: z.string().optional(), names: z.array(z.string()).optional() })).optional(),
        venueSetup: z.string().optional().nullable(),
        setupSummary: z.string().optional().nullable(),
        footerText: z.string().optional().nullable(),
        kitchenNotes: z.string().optional().nullable(),
        gstInclusive: z.boolean().optional(),
        paymentNotes: z.string().optional().nullable(),
        paymentInstructions: z.string().optional().nullable(),
        costItems: z.array(z.object({ _id: z.string().optional(), label: z.string(), qty: z.number(), unitPrice: z.number(), category: z.string().optional() })).optional(),
        drinksData: z.object({ barOption: z.string(), tabAmount: z.number().optional(), selectedDrinks: z.array(z.string()), customDrinks: z.array(z.object({ name: z.string(), description: z.string().optional(), price: z.number().optional() })), barNotes: z.string().optional(), drinkTypes: z.record(z.string(), z.string()).optional(), drinkPrices: z.record(z.string(), z.number()).optional(), showDrinkPrices: z.boolean().optional() }).nullable().optional(),
        items: z.array(z.object({
          time: z.string(),
          duration: z.number().optional(),
          title: z.string(),
          description: z.string().optional(),
          assignedTo: z.string().optional(),
          category: z.string().optional(),
          sortOrder: z.number().default(0),
          bold: z.boolean().optional(),
          italic: z.boolean().optional(),
          highlight: z.string().optional(),
        })).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ lead: input.leadId, booking: input.bookingId, proposal: input.proposalId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { runsheets, runsheetItems } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Cryptographically-random public token (was Math.random()+Date.now(),
        // which is guessable) — matches every other share token in this file.
        const crypto = await import('crypto');
        const token = crypto.randomBytes(24).toString('hex');
        // Started from an enquiry that already has its event: link the sheet
        // to that event too, so the event page, BEO and guest edits find it
        // (see server/runsheetLinks.ts). Only when there's exactly one.
        let bookingId = input.bookingId ?? null;
        if (!bookingId && input.leadId) {
          const { singleLiveBookingId } = await import('./runsheetLinks');
          bookingId = await singleLiveBookingId(db, ctx.user.id, input.leadId);
        }
        const [result] = await db.insert(runsheets).values({
          ownerId: ctx.user.id,
          leadId: input.leadId ?? null,
          bookingId,
          title: input.title,
          eventDate: input.eventDate ? new Date(input.eventDate) : null,
          venueName: input.venueName ?? null,
          spaceName: input.spaceName ?? null,
          venueArea: input.venueArea ?? null,
          eventStartTime: input.eventStartTime ?? null,
          eventEndTime: input.eventEndTime ?? null,
          contactName: input.contactName ?? null,
          contactEmail: input.contactEmail ?? null,
          contactPhone: input.contactPhone ?? null,
          guestCount: input.guestCount ?? null,
          eventType: input.eventType ?? null,
          notes: input.notes ?? null,
          dietaries: input.dietaries ?? null,
          venueSetup: input.venueSetup ?? null,
          setupSummary: input.setupSummary ?? null,
          footerText: input.footerText ?? null,
          kitchenNotes: input.kitchenNotes ?? null,
          gstInclusive: input.gstInclusive ?? false,
          paymentNotes: input.paymentNotes ?? null,
          paymentInstructions: input.paymentInstructions ?? null,
          costItems: input.costItems ?? null,
          drinksData: input.drinksData ?? null,
          proposalId: input.proposalId ?? null,
          publicToken: token,
        }).returning({ id: runsheets.id });
        const id = result.id;
        if (input.items?.length) {
          await db.insert(runsheetItems).values(
            input.items.map((item, i) => ({
              runsheetId: id,
              ownerId: ctx.user.id,
              time: item.time,
              duration: item.duration ?? 0,
              title: item.title,
              description: item.description ?? null,
              assignedTo: item.assignedTo ?? null,
              category: item.category ?? 'other',
              sortOrder: item.sortOrder ?? i,
              bold: item.bold ?? false,
              italic: item.italic ?? false,
              highlight: item.highlight ?? null,
            }))
          );
        }
        return { id };
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        title: z.string().optional(),
        eventDate: z.string().optional().nullable(),
        venueName: z.string().optional(),
        // Nullable so clearing a field persists as null (undefined is dropped
        // from the payload and would leave the old value in place).
        spaceName: z.string().optional().nullable(),
        venueArea: z.string().optional().nullable(),
        eventStartTime: z.string().optional().nullable(),
        eventEndTime: z.string().optional().nullable(),
        contactName: z.string().max(255).optional().nullable(),
        contactEmail: z.string().max(320).optional().nullable(),
        contactPhone: z.string().max(50).optional().nullable(),
        guestCount: z.number().optional(),
        eventType: z.string().optional().nullable(),
        notes: z.string().optional().nullable(),
        dietaries: z.array(z.object({ name: z.string(), count: z.number(), notes: z.string().optional(), names: z.array(z.string()).optional() })).optional(),
        venueSetup: z.string().optional().nullable(),
        setupSummary: z.string().optional().nullable(),
        footerText: z.string().optional().nullable(),
        kitchenNotes: z.string().optional().nullable(),
        proposalId: z.number().nullable().optional(),
        floorPlanId: z.number().nullable().optional(),
        fnbColumns: z.object({ dietary: z.boolean().optional(), serviceTime: z.boolean().optional(), staff: z.boolean().optional(), notes: z.boolean().optional(), qty: z.boolean().optional(), price: z.boolean().optional() }).optional(),
        costItems: z.array(z.object({ _id: z.string().optional(), label: z.string(), qty: z.number(), unitPrice: z.number(), category: z.string().optional() })).nullable().optional(),
        drinksData: z.object({ barOption: z.string(), tabAmount: z.number().optional(), selectedDrinks: z.array(z.string()), customDrinks: z.array(z.object({ name: z.string(), description: z.string().optional(), price: z.number().optional() })), barNotes: z.string().optional(), drinkTypes: z.record(z.string(), z.string()).optional(), drinkPrices: z.record(z.string(), z.number()).optional(), showDrinkPrices: z.boolean().optional() }).nullable().optional(),
        gstInclusive: z.boolean().optional(),
        paymentNotes: z.string().optional().nullable(),
        paymentInstructions: z.string().optional().nullable(),
        // Edit-conflict protection — see server/runsheetVersion.ts.
        expectedVersion: z.number().int().optional(),
        editorId: z.string().max(64).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ proposal: input.proposalId, floorPlan: input.floorPlanId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { runsheets } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...fields } = input;
        const updateData: Record<string, any> = {};
        if (fields.title !== undefined) updateData.title = fields.title;
        if (fields.venueName !== undefined) updateData.venueName = fields.venueName;
        if (fields.spaceName !== undefined) updateData.spaceName = fields.spaceName;
        if (fields.venueArea !== undefined) updateData.venueArea = fields.venueArea;
        if (fields.eventStartTime !== undefined) updateData.eventStartTime = fields.eventStartTime;
        if (fields.eventEndTime !== undefined) updateData.eventEndTime = fields.eventEndTime;
        if (fields.contactName !== undefined) updateData.contactName = fields.contactName;
        if (fields.contactEmail !== undefined) updateData.contactEmail = fields.contactEmail;
        if (fields.contactPhone !== undefined) updateData.contactPhone = fields.contactPhone;
        if (fields.guestCount !== undefined) updateData.guestCount = fields.guestCount;
        if (fields.eventType !== undefined) updateData.eventType = fields.eventType;
        if (fields.notes !== undefined) updateData.notes = fields.notes;
        if (fields.eventDate !== undefined) updateData.eventDate = fields.eventDate ? new Date(fields.eventDate) : null;
        // Whether this save actually moves the event to another day (the
        // builder sends the date on every save, so compare with what's stored).
        let movedToDay: Date | null = null;
        if (updateData.eventDate) {
          const [before] = await db.select({ eventDate: runsheets.eventDate }).from(runsheets)
            .where(and(eq(runsheets.id, id), eq(runsheets.ownerId, ctx.user.id))).limit(1);
          const { eventDayKey, DEFAULT_VENUE_TZ: TZ } = await import('@shared/eventDate');
          if (eventDayKey(updateData.eventDate, TZ) !== eventDayKey(before?.eventDate ?? null, TZ)) movedToDay = updateData.eventDate;
        }
        if (fields.dietaries !== undefined) updateData.dietaries = fields.dietaries;
        if (fields.venueSetup !== undefined) updateData.venueSetup = fields.venueSetup;
        if (fields.setupSummary !== undefined) updateData.setupSummary = fields.setupSummary;
        if (fields.footerText !== undefined) updateData.footerText = fields.footerText;
        if (fields.kitchenNotes !== undefined) updateData.kitchenNotes = fields.kitchenNotes;
        if (fields.proposalId !== undefined) updateData.proposalId = fields.proposalId;
        if (fields.floorPlanId !== undefined) updateData.floorPlanId = fields.floorPlanId;
        if (fields.fnbColumns !== undefined) updateData.fnbColumns = fields.fnbColumns;
        if (fields.costItems !== undefined) updateData.costItems = fields.costItems;
        if (fields.drinksData !== undefined) updateData.drinksData = fields.drinksData;
        if (fields.gstInclusive !== undefined) updateData.gstInclusive = fields.gstInclusive;
        if (fields.paymentNotes !== undefined) updateData.paymentNotes = fields.paymentNotes;
        if (fields.paymentInstructions !== undefined) updateData.paymentInstructions = fields.paymentInstructions;
        // A start time that actually changed (autosave sends it every time)
        // moves the event's time on the booking and enquiry too — otherwise
        // the Event page and the runsheet showed two different start times.
        let newStartTime: string | null = null;
        if (fields.eventStartTime) {
          const [prevRs] = await db.select({ t: runsheets.eventStartTime }).from(runsheets)
            .where(and(eq(runsheets.id, id), eq(runsheets.ownerId, ctx.user.id))).limit(1);
          if ((prevRs?.t ?? '') !== fields.eventStartTime) newStartTime = fields.eventStartTime;
        }
        // What the sheet held before this save, so only values that actually
        // changed here reach the event and enquiry (autosave sends every
        // field each time).
        const [beforeShared] = await db.select({ guestCount: runsheets.guestCount, eventType: runsheets.eventType, spaceName: runsheets.spaceName })
          .from(runsheets).where(and(eq(runsheets.id, id), eq(runsheets.ownerId, ctx.user.id))).limit(1);
        updateData.updatedAt = new Date();
        // Refused (CONFLICT) when someone else saved since this builder
        // loaded the sheet, so their edits aren't overwritten.
        const { builderSave, throwSaveRefused } = await import('./runsheetVersion');
        const guarded = builderSave(input.expectedVersion, input.editorId);
        const saved = await db.update(runsheets).set({ ...updateData, ...guarded.set })
          .where(and(eq(runsheets.id, id), eq(runsheets.ownerId, ctx.user.id), guarded.guard))
          .returning({ id: runsheets.id, version: runsheets.version });
        // Nothing matched: a conflict, or the sheet is gone (deleted, or not
        // this account's) — say so, rather than showing "All changes saved".
        if (saved.length === 0) await throwSaveRefused(db, id, ctx.user.id);

        // Cascade shared event fields back to the linked booking + lead. The
        // dashboard / events table read from bookings & leads (NOT the
        // runsheet), so without this an edit here — e.g. changing the guest
        // count — would never show up on the dashboard.
        const sharedBooking: Record<string, any> = {};
        const sharedLead: Record<string, any> = {};
        // Only values changed in THIS save. Pushing whatever the sheet held let
        // a sheet with an old guest count (or no space) overwrite the event
        // whenever anything else on it was edited.
        const changed = (k: 'guestCount' | 'eventType' | 'spaceName') =>
          fields[k] !== undefined && (fields[k] ?? null) !== ((beforeShared as any)?.[k] ?? null);
        if (changed('guestCount')) { sharedBooking.guestCount = fields.guestCount; sharedLead.guestCount = fields.guestCount; }
        if (changed('eventType')) { sharedBooking.eventType = fields.eventType; sharedLead.eventType = fields.eventType; }
        if (changed('spaceName')) { sharedBooking.spaceName = fields.spaceName; sharedLead.spaceName = fields.spaceName; }
        if (movedToDay) sharedBooking._movedToDay = movedToDay;
        if (newStartTime) sharedBooking._startTime = newStartTime;
        if (Object.keys(sharedBooking).length > 0) {
          const { bookings, leads } = await import('../drizzle/schema');
          const [rs] = await db.select({ bookingId: runsheets.bookingId, leadId: runsheets.leadId })
            .from(runsheets)
            .where(and(eq(runsheets.id, id), eq(runsheets.ownerId, ctx.user.id)))
            .limit(1);
          // A sheet started from the enquiry is linked to the lead only. Once that
          // enquiry is booked the calendar shows the BOOKING, so follow the lead
          // to its booking — otherwise a pax / space / day change on the runsheet
          // reached the enquiry but never the event the calendar shows.
          let cascadeBookingId: number | null = rs?.bookingId ?? null;
          if (!cascadeBookingId && rs?.leadId) {
            const { bookings: bookingsTbl } = await import('../drizzle/schema');
            const { desc } = await import('drizzle-orm');
            const [viaLead] = await db.select({ id: bookingsTbl.id }).from(bookingsTbl)
              .where(and(eq(bookingsTbl.leadId, rs.leadId), eq(bookingsTbl.ownerId, ctx.user.id)))
              .orderBy(desc(bookingsTbl.id)).limit(1);
            cascadeBookingId = viaLead?.id ?? null;
          }
          if (cascadeBookingId) {
            const { _movedToDay, _startTime, ...bookingFields } = sharedBooking;
            if (_movedToDay || _startTime) {
              // Moving the day in the runsheet moves the event, keeping its
              // start time; a new start time moves the time on that day.
              const { dayWithTimeFrom, withStartTime } = await import('@shared/eventDate');
              const [cur] = await db.select({ eventDate: bookings.eventDate }).from(bookings)
                .where(and(eq(bookings.id, cascadeBookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
              let next = _movedToDay ? dayWithTimeFrom(_movedToDay, cur?.eventDate ?? null) : (cur?.eventDate ?? null);
              if (next && _startTime) next = withStartTime(next, _startTime);
              if (next) {
                bookingFields.eventDate = next;
                await db.update(runsheets).set({ eventDate: next })
                  .where(and(eq(runsheets.bookingId, cascadeBookingId), eq(runsheets.ownerId, ctx.user.id)));
              }
            }
            await db.update(bookings).set({ ...bookingFields, updatedAt: new Date() })
              .where(and(eq(bookings.id, cascadeBookingId), eq(bookings.ownerId, ctx.user.id)));
          }
          // The enquiry: the runsheet's own link, or its booking's.
          let leadId = rs?.leadId ?? null;
          if (!leadId && rs?.bookingId) {
            const [b] = await db.select({ leadId: bookings.leadId }).from(bookings)
              .where(and(eq(bookings.id, rs.bookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
            leadId = b?.leadId ?? null;
          }
          if (leadId) {
            // A day move reaches the enquiry too, keeping its start time —
            // otherwise the Enquiries list kept showing the old date.
            if (movedToDay || newStartTime) {
              const { dayWithTimeFrom, withStartTime } = await import('@shared/eventDate');
              const [cur] = await db.select({ eventDate: leads.eventDate }).from(leads)
                .where(and(eq(leads.id, leadId), eq(leads.ownerId, ctx.user.id))).limit(1);
              let next = movedToDay ? dayWithTimeFrom(movedToDay, cur?.eventDate ?? null) : (cur?.eventDate ?? null);
              if (next && newStartTime) next = withStartTime(next, newStartTime);
              if (next) sharedLead.eventDate = next;
            }
            if (Object.keys(sharedLead).length > 0) {
              await db.update(leads).set({ ...sharedLead, updatedAt: new Date() })
                .where(and(eq(leads.id, leadId), eq(leads.ownerId, ctx.user.id)));
            }
          }
        }
        return { success: true, version: saved[0].version };
      }),

    addItem: protectedProcedure
      .input(z.object({
        runsheetId: z.number(),
        time: z.string(),
        duration: z.number().optional(),
        title: z.string(),
        description: z.string().nullable().optional(),
        assignedTo: z.string().nullable().optional(),
        category: z.string().optional(),
        sortOrder: z.number().default(0),
        bold: z.boolean().optional(),
        italic: z.boolean().optional(),
        highlight: z.string().nullable().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ runsheet: input.runsheetId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { runsheetItems } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [result] = await db.insert(runsheetItems).values({
          runsheetId: input.runsheetId,
          ownerId: ctx.user.id,
          time: input.time,
          duration: input.duration ?? 0,
          title: input.title,
          description: input.description ?? null,
          assignedTo: input.assignedTo ?? null,
          category: input.category ?? 'other',
          sortOrder: input.sortOrder,
          bold: input.bold ?? false,
          italic: input.italic ?? false,
          highlight: input.highlight ?? null,
        }).returning({ id: runsheetItems.id });
        return { id: result.id };
      }),

    updateItem: protectedProcedure
      .input(z.object({
        id: z.number(),
        time: z.string().optional(),
        duration: z.number().optional(),
        title: z.string().optional(),
        description: z.string().nullable().optional(),
        assignedTo: z.string().nullable().optional(),
        category: z.string().optional(),
        sortOrder: z.number().optional(),
        bold: z.boolean().optional(),
        italic: z.boolean().optional(),
        highlight: z.string().nullable().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheetItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...fields } = input;
        await db.update(runsheetItems).set(fields as any)
          .where(and(eq(runsheetItems.id, id), eq(runsheetItems.ownerId, ctx.user.id)));
        return { success: true };
      }),

    deleteItem: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheetItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(runsheetItems)
          .where(and(eq(runsheetItems.id, input.id), eq(runsheetItems.ownerId, ctx.user.id)));
        return { success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // Ownership is confirmed BEFORE the child rows (timeline, F&B,
        // checklists, staff links, wedding checklist) go, in one transaction.
        const { deleteRunsheetCascade } = await import('./cascadeDelete');
        await deleteRunsheetCascade(ctx.user.id, input.id);
        return { success: true };
      }),

    // ── Attachments (PDFs shown on the runsheet + live staff link) ──
    addAttachment: protectedProcedure
      .input(z.object({
        runsheetId: z.number(),
        name: z.string().min(1).max(255),
        // url MUST be a server-issued path from /api/upload-pdf — anything
        // else would let a logged-in user save phishing/open-redirect links
        // onto the public staff portal page.
        url: z.string().regex(/^\/uploads\/[A-Za-z0-9._-]+\.pdf$/, 'Invalid attachment URL'),
        size: z.number().int().nonnegative().max(10 * 1024 * 1024),
        contentType: z.literal('application/pdf'),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheets } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { uploadExists } = await import('./uploadFiles');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [rs] = await db.select().from(runsheets)
          .where(and(eq(runsheets.id, input.runsheetId), eq(runsheets.ownerId, ctx.user.id))).limit(1);
        if (!rs) throw new Error('Runsheet not found');
        // Confirm the file actually exists on disk in /uploads — this
        // closes the loop between /api/upload-pdf and the DB record.
        if (!uploadExists(input.url)) {
          throw new Error('Attachment file not found — please re-upload');
        }
        const current = Array.isArray(rs.attachments) ? rs.attachments : [];
        const next = [...current, {
          id: Math.random().toString(36).slice(2) + Date.now().toString(36),
          name: input.name,
          url: input.url,
          size: input.size,
          contentType: input.contentType,
          uploadedAt: Date.now(),
        }];
        await db.update(runsheets).set({ attachments: next, updatedAt: new Date() })
          .where(and(eq(runsheets.id, input.runsheetId), eq(runsheets.ownerId, ctx.user.id)));
        return { attachments: next };
      }),
    removeAttachment: protectedProcedure
      .input(z.object({ runsheetId: z.number(), attachmentId: z.string() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheets } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [rs] = await db.select().from(runsheets)
          .where(and(eq(runsheets.id, input.runsheetId), eq(runsheets.ownerId, ctx.user.id))).limit(1);
        if (!rs) throw new Error('Runsheet not found');
        const current = Array.isArray(rs.attachments) ? rs.attachments : [];
        const next = current.filter(a => a.id !== input.attachmentId);
        await db.update(runsheets).set({ attachments: next, updatedAt: new Date() })
          .where(and(eq(runsheets.id, input.runsheetId), eq(runsheets.ownerId, ctx.user.id)));
        return { attachments: next };
      }),
  }),

  // ─── Payments ──────────────────────────────────────────────────────────────
  payments: router({
    list: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { payments } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        return db.select().from(payments)
          .where(and(eq(payments.bookingId, input.bookingId), eq(payments.ownerId, ctx.user.id)))
          .orderBy(payments.paidAt);
      }),
    add: protectedProcedure
      .input(z.object({
        bookingId: z.number(),
        // Money to the cent, positive, with a sane upper bound — decimal(10,2)
        // silently truncates extra precision and a typo'd amount shouldn't be
        // able to record a multi-million-dollar payment.
        amount: z.number().positive().multipleOf(0.01).max(1_000_000),
        type: z.enum(['deposit', 'final', 'partial', 'refund', 'other']).default('deposit'),
        method: z.enum(['bank_transfer', 'cash', 'credit_card', 'eftpos', 'other']).default('bank_transfer'),
        paidAt: z.string(), // ISO date string
        notes: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { payments, bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Reject an unparseable or implausibly-far-future date rather than
        // inserting Invalid Date into a NOT NULL timestamp column.
        const paidAt = new Date(input.paidAt);
        if (isNaN(paidAt.getTime())) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid payment date' });
        if (paidAt.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Payment date is too far in the future' });
        }
        // The booking must belong to the caller — otherwise a payment row can be
        // planted against another tenant's booking id (which also leaks that
        // tenant's client name/event back through the "received" log).
        const [owned] = await db.select({ id: bookings.id }).from(bookings)
          .where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id)));
        if (!owned) throw new TRPCError({ code: 'NOT_FOUND', message: 'Booking not found' });
        const [result] = await db.insert(payments).values({
          bookingId: input.bookingId,
          ownerId: ctx.user.id,
          amount: String(input.amount),
          type: input.type,
          method: input.method,
          paidAt,
          notes: input.notes,
        }).returning({ id: payments.id });
        // A deposit recorded against a booking with no deposit amount set is
        // the deposit: take the amount from what was paid. Without this the
        // flag sync below compares against $0 and never ticks, so the event
        // kept reading "Deposit pending" after the deposit came in.
        if (input.type === 'deposit') {
          await adoptRecordedDepositAmount(input.bookingId, ctx.user.id);
        }
        await syncDepositPaidFlag(input.bookingId, ctx.user.id);
        // Tell the caller whether this payment cleared the booking, so the UI
        // can say so (and the board can offer to tick the remaining chips).
        const { netPaid, covers } = await import('../shared/paymentMath');
        const [b] = await db.select({ total: bookings.totalNzd }).from(bookings)
          .where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id)));
        const pmts = await db.select({ amount: payments.amount, type: payments.type }).from(payments)
          .where(and(eq(payments.bookingId, input.bookingId), eq(payments.ownerId, ctx.user.id)));
        const fullyPaid = covers(netPaid(pmts as any), Number(b?.total ?? 0));
        return { id: result.id, success: true, fullyPaid };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { payments } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Capture bookingId before delete so we can re-sync the flag.
        const [pmt] = await db.select({ bookingId: payments.bookingId, type: payments.type })
          .from(payments)
          .where(and(eq(payments.id, input.id), eq(payments.ownerId, ctx.user.id)));
        await db.delete(payments).where(and(eq(payments.id, input.id), eq(payments.ownerId, ctx.user.id)));
        // Removing a deposit payment may legitimately make the deposit unpaid
        // again; removing any other payment must not touch a hand-ticked flag.
        if (pmt) await syncDepositPaidFlag(pmt.bookingId, ctx.user.id, { allowDowngrade: pmt.type === 'deposit' });
        return { success: true };
      }),
    // Owner-triggered: email the client their deposit request (amount + how to
    // pay + a link to track it). Sends via the venue's own SMTP; returns
    // {sent:false} with a reason when SMTP isn't set up or the client has no
    // email, so the UI can explain rather than silently fail.
    requestDeposit: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings, payments, venueSettings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [booking] = await db.select().from(bookings)
          .where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id)));
        if (!booking) throw new TRPCError({ code: 'NOT_FOUND', message: 'Booking not found' });
        if (!booking.email) return { sent: false as const, reason: 'no_client_email' as const };
        const depositNzd = Number(booking.depositNzd ?? 0);
        if (depositNzd <= 0) return { sent: false as const, reason: 'no_deposit_set' as const };
        const { buildVenueMailer, findPortalUrl, fmtNzd } = await import('./paymentsEmail');
        const mailer = await buildVenueMailer(ctx.user.id);
        if (!mailer) return { sent: false as const, reason: 'smtp_not_configured' as const };
        const [vs] = await db.select({ pi: venueSettings.paymentInstructions }).from(venueSettings)
          .where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        const portalUrl = await findPortalUrl(ctx.user.id, input.bookingId);
        const first = booking.firstName ?? 'there';
        const clientName = [booking.firstName, booking.lastName].filter(Boolean).join(' ') || 'Client';
        const instr = (vs?.pi ?? '').trim();
        const htmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const html = `<p>Hi ${htmlEsc(first)},</p>`
          + `<p>To secure your booking${booking.eventType ? ` (${htmlEsc(booking.eventType)})` : ''}, we ask for a deposit of <strong>${fmtNzd(depositNzd)}</strong>.</p>`
          + (instr ? `<p><strong>How to pay</strong><br>${htmlEsc(instr).replace(/\n/g, '<br>')}</p>` : '')
          + (portalUrl ? `<p>You can see your balance and confirm payment any time here:<br><a href="${portalUrl}">${portalUrl}</a></p>` : '')
          + `<p>Thanks so much — please reply to this email with any questions.</p>`
          + `<p>Warm regards,<br>${htmlEsc(mailer.fromName)}</p>`;
        const text = `Hi ${first},\n\nTo secure your booking, we ask for a deposit of ${fmtNzd(depositNzd)}.\n`
          + (instr ? `\nHow to pay:\n${instr}\n` : '')
          + (portalUrl ? `\nTrack your balance: ${portalUrl}\n` : '')
          + `\nWarm regards,\n${mailer.fromName}`;
        try {
          await mailer.transporter.sendMail({
            from: `"${mailer.fromName}" <${mailer.fromEmail}>`,
            to: `"${clientName}" <${booking.email}>`,
            subject: `Deposit to secure your booking — ${mailer.fromName}`,
            html, text,
          });
        } catch (err) {
          console.error('[payments.requestDeposit] send failed', err);
          return { sent: false as const, reason: 'send_failed' as const };
        }
        // Payments → Deposits lists what's been asked for and whether it's in.
        await db.update(bookings).set({ depositRequestedAt: new Date() })
          .where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id)));
        if (booking.leadId) {
          await addLeadActivity({ leadId: booking.leadId, ownerId: ctx.user.id, type: 'email', content: `Deposit request (${fmtNzd(depositNzd)}) emailed to ${booking.email}` });
        }
        return { sent: true as const, to: booking.email };
      }),
    // Owner-triggered: email the client a receipt for one recorded payment,
    // with the running balance. Same SMTP rules as above.
    sendReceipt: protectedProcedure
      .input(z.object({ paymentId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings, payments } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [pmt] = await db.select().from(payments)
          .where(and(eq(payments.id, input.paymentId), eq(payments.ownerId, ctx.user.id)));
        if (!pmt) throw new TRPCError({ code: 'NOT_FOUND', message: 'Payment not found' });
        const [booking] = await db.select().from(bookings)
          .where(and(eq(bookings.id, pmt.bookingId), eq(bookings.ownerId, ctx.user.id)));
        if (!booking) throw new TRPCError({ code: 'NOT_FOUND', message: 'Booking not found' });
        if (!booking.email) return { sent: false as const, reason: 'no_client_email' as const };
        const { buildVenueMailer, findPortalUrl, fmtNzd } = await import('./paymentsEmail');
        const { netPaid, round2 } = await import('../shared/paymentMath');
        const mailer = await buildVenueMailer(ctx.user.id);
        if (!mailer) return { sent: false as const, reason: 'smtp_not_configured' as const };
        const allPmts = await db.select().from(payments)
          .where(and(eq(payments.bookingId, pmt.bookingId), eq(payments.ownerId, ctx.user.id)));
        const net = netPaid(allPmts);
        const total = Number(booking.totalNzd ?? 0);
        const outstanding = total > 0 ? round2(Math.max(0, total - net)) : 0;
        const portalUrl = await findPortalUrl(ctx.user.id, pmt.bookingId);
        const first = booking.firstName ?? 'there';
        const clientName = [booking.firstName, booking.lastName].filter(Boolean).join(' ') || 'Client';
        const htmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const TYPE_LABEL: Record<string, string> = { deposit: 'deposit', partial: 'payment', final: 'final payment', refund: 'refund', other: 'payment' };
        const kind = TYPE_LABEL[pmt.type] ?? 'payment';
        const paidOn = new Date(pmt.paidAt).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric', timeZone: DEFAULT_VENUE_TZ });
        const amountLine = pmt.type === 'refund'
          ? `We've refunded <strong>${fmtNzd(Number(pmt.amount))}</strong> on ${paidOn}.`
          : `We've received your ${kind} of <strong>${fmtNzd(Number(pmt.amount))}</strong> on ${paidOn}. Thank you!`;
        const html = `<p>Hi ${htmlEsc(first)},</p>`
          + `<p>${amountLine}</p>`
          + (total > 0 ? `<p>Balance remaining: <strong>${fmtNzd(outstanding)}</strong>${outstanding <= 0 ? ' — you\'re all paid up.' : ''}</p>` : '')
          + (portalUrl ? `<p>Full details are on your event page:<br><a href="${portalUrl}">${portalUrl}</a></p>` : '')
          + `<p>Warm regards,<br>${htmlEsc(mailer.fromName)}</p>`;
        const text = `Hi ${first},\n\n${amountLine.replace(/<[^>]+>/g, '')}\n`
          + (total > 0 ? `\nBalance remaining: ${fmtNzd(outstanding)}\n` : '')
          + (portalUrl ? `\nYour event page: ${portalUrl}\n` : '')
          + `\nWarm regards,\n${mailer.fromName}`;
        try {
          await mailer.transporter.sendMail({
            from: `"${mailer.fromName}" <${mailer.fromEmail}>`,
            to: `"${clientName}" <${booking.email}>`,
            subject: pmt.type === 'refund' ? `Refund confirmation — ${mailer.fromName}` : `Payment received — ${mailer.fromName}`,
            html, text,
          });
        } catch (err) {
          console.error('[payments.sendReceipt] send failed', err);
          return { sent: false as const, reason: 'send_failed' as const };
        }
        return { sent: true as const, to: booking.email };
      }),
    summary: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { payments, bookings } = await import('../drizzle/schema');
        const { eq, and, sum } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return { totalPaid: 0, outstanding: 0, status: 'unpaid' as const, paidTowardEventBill: 0 };
        const [booking] = await db.select().from(bookings)
          .where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id)));
        if (!booking) return { totalPaid: 0, outstanding: 0, status: 'unpaid' as const, paidTowardEventBill: 0 };
        const pmts = await db.select().from(payments)
          .where(and(eq(payments.bookingId, input.bookingId), eq(payments.ownerId, ctx.user.id)));
        const { netPaid, derivePaymentStatus, round2 } = await import('../shared/paymentMath');
        const net = netPaid(pmts);
        const total = Number(booking.totalNzd ?? 0);
        const outstanding = total > 0 ? round2(Math.max(0, total - net)) : 0;
        const status = derivePaymentStatus({
          rows: pmts,
          total,
          depositNzd: Number(booking.depositNzd ?? 0),
          depositRequired: (booking as any).depositRequired !== false,
          depositFlagPaid: Boolean((booking as any).depositPaid),
        });
        const { paidTowardBookingBill } = await import('./eventPayments');
        // What comes off the runsheet/BEO "balance to collect" (no deposit,
        // no drinks-invoice payments) — see shared/paymentMath.
        const paidTowardEventBill = await paidTowardBookingBill(input.bookingId, ctx.user.id);
        return { totalPaid: net, outstanding, status, total, paidTowardEventBill };
      }),
    /** Every payment received across all events, for month-end reconciliation.
     *  Joined to its booking so the log reads as "who paid, for which event".
     *  Date range is on paidAt (when the money landed), not when it was keyed
     *  in — that's the figure that has to agree with the bank. */
    received: protectedProcedure
      .input(z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }).optional())
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { payments, bookings, venueSettings } = await import('../drizzle/schema');
        const { eq, and, gte, lte, desc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const clauses: any[] = [eq(payments.ownerId, ctx.user.id)];
        // Bound the range by the VENUE's calendar day, not the server's. The
        // server runs UTC, so a plain `new Date("…T00:00:00")` was a UTC midnight
        // — 12–13h off the NZ day — and mis-included payments near midnight.
        if (input?.from || input?.to) {
          const [vs] = await db.select({ timezone: venueSettings.timezone }).from(venueSettings)
            .where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
          const tz = vs?.timezone || 'Pacific/Auckland';
          const { zonedDayBoundUtc } = await import('../shared/tz');
          if (input?.from) clauses.push(gte(payments.paidAt, zonedDayBoundUtc(input.from, tz, 'start')));
          if (input?.to) clauses.push(lte(payments.paidAt, zonedDayBoundUtc(input.to, tz, 'end')));
        }
        const rows = await db.select({
          id: payments.id,
          bookingId: payments.bookingId,
          amount: payments.amount,
          type: payments.type,
          method: payments.method,
          paidAt: payments.paidAt,
          notes: payments.notes,
          source: payments.source,
          firstName: bookings.firstName,
          lastName: bookings.lastName,
          eventDate: bookings.eventDate,
          eventType: bookings.eventType,
        })
          .from(payments)
          // Scope the join to the caller's own bookings. Joining on booking id
          // alone would expose another tenant's client name / event details for
          // any payment row that happens to carry their booking id.
          .leftJoin(bookings, and(eq(bookings.id, payments.bookingId), eq(bookings.ownerId, ctx.user.id)))
          .where(and(...clauses))
          .orderBy(desc(payments.paidAt));
        return rows.map(r => ({
          id: r.id,
          bookingId: r.bookingId,
          // Refunds are stored as positive amounts with type 'refund'; signing
          // them here means the log's total is genuinely "net money received".
          amount: (r.type === 'refund' ? -1 : 1) * Number(r.amount ?? 0),
          isRefund: r.type === 'refund',
          type: r.type,
          method: r.method,
          paidAt: r.paidAt,
          notes: r.notes,
          source: r.source ?? 'manual',
          client: `${r.firstName ?? ''}${r.lastName ? ' ' + r.lastName : ''}`.trim() || 'Client',
          eventDate: r.eventDate,
          eventType: r.eventType,
        }));
      }),

    // Cross-event payments board — one row per (non-cancelled) booking with the
    // paid/outstanding numbers already computed, plus an inferred workflow
    // "stage" so the team can see at a glance who to invoice, who's paid, who's
    // still owing, and who's settling on the night. All derived from what's
    // recorded (payment ledger + deposit flag + bar option / payment notes) —
    // no extra data entry required.
    overview: protectedProcedure
      .query(async ({ ctx }) => {
        const { getDb } = await import('./db');
        const { payments, bookings, runsheets, xeroInvoices } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [] as any[];

        const { netPaid, covers, round2 } = await import('../shared/paymentMath');
        const [allBookings, allPayments, allRunsheets, allInvoices] = await Promise.all([
          db.select().from(bookings).where(eq(bookings.ownerId, ctx.user.id)),
          db.select().from(payments).where(eq(payments.ownerId, ctx.user.id)),
          db.select({ bookingId: runsheets.bookingId, drinksData: runsheets.drinksData, paymentNotes: runsheets.paymentNotes })
            .from(runsheets).where(eq(runsheets.ownerId, ctx.user.id)),
          db.select().from(xeroInvoices).where(eq(xeroInvoices.ownerId, ctx.user.id)),
        ]);

        // Invoices sent to Xero, by booking — so the board can show WHICH
        // invoices went through and where each one stands. Deleted ones are
        // gone from Xero and would only confuse; voided ones stay visible
        // (struck through in the UI) so "why was this re-sent?" has an answer.
        const invByBooking = new Map<number, any[]>();
        for (const inv of allInvoices) {
          if (inv.status === 'DELETED') continue;
          // Standalone invoices (no booking) aren't part of any booking row.
          if (inv.bookingId == null) continue;
          const arr = invByBooking.get(inv.bookingId) ?? [];
          arr.push({
            id: inv.id,
            stream: inv.stream,
            invoiceNumber: inv.invoiceNumber ?? null,
            status: inv.status ?? 'DRAFT',
            total: Number(inv.total ?? 0),
            sentBy: inv.sentBy ?? null,
            createdAt: inv.createdAt,
          });
          invByBooking.set(inv.bookingId, arr);
        }

        // Index the payment ledger and the on-the-night signals by bookingId.
        const payByBooking = new Map<number, any[]>();
        for (const p of allPayments) {
          const arr = payByBooking.get(p.bookingId) ?? [];
          arr.push(p);
          payByBooking.set(p.bookingId, arr);
        }
        const rsByBooking = new Map<number, { barOption?: string; paymentNotes?: string }>();
        for (const r of allRunsheets) {
          if (r.bookingId == null) continue;
          const existing = rsByBooking.get(r.bookingId) ?? {};
          const barOption = (r.drinksData as any)?.barOption;
          if (barOption && !existing.barOption) existing.barOption = barOption;
          if (r.paymentNotes && !existing.paymentNotes) existing.paymentNotes = r.paymentNotes;
          rsByBooking.set(r.bookingId, existing);
        }

        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        // Phrases that signal "the client settles at/after the event" rather than
        // being invoiced in advance.
        const onNightRe = /(on the (night|day)|pay(?:ing)? on the|cash on|settle(?:d)? on|on arrival|on the door)/i;

        const { streamStateFromXero, depositStateFromXero } = await import('../shared/xeroStreamState');
        return allBookings
          .filter(b => b.status !== 'cancelled')
          .map(b => {
            const pmts = payByBooking.get(b.id) ?? [];
            const net = netPaid(pmts);
            const total = Number(b.totalNzd ?? 0);
            const hasPrice = total > 0;
            // Guard the null-total case: without a price we can't say "paid in full".
            const outstanding = hasPrice ? round2(Math.max(0, total - net)) : null;
            const depAmt = Number(b.depositNzd ?? 0);
            const depositTaken = Boolean(b.depositPaid) || net > 0 || covers(net, depAmt);
            const fullyPaid = hasPrice && covers(net, total);
            const rs = rsByBooking.get(b.id) ?? {};
            const barOpt = rs.barOption ?? '';
            const onNightSignal = barOpt === 'cash_bar' || barOpt === 'bar_tab_then_cash'
              || onNightRe.test(rs.paymentNotes ?? '') || onNightRe.test(b.notes ?? '');
            const eventTs = b.eventDate ? new Date(b.eventDate as any).getTime() : null;
            const isFuture = eventTs == null || eventTs >= startOfToday;

            let stage: 'to_invoice' | 'awaiting' | 'on_the_night' | 'paid_in_full';
            if (fullyPaid) stage = 'paid_in_full';
            else if (isFuture && onNightSignal) stage = 'on_the_night';
            else if (depositTaken) stage = 'awaiting';
            else stage = 'to_invoice';

            // Food/drinks workflow streams. Food defaults to "to invoice";
            // drinks default is inferred from the bar setup when the team
            // hasn't chosen a settlement mode yet (cash-style bars settle on
            // the night, otherwise it's invoiced).
            let foodStatus = ((b as any).foodStatus as string) || 'to_invoice';
            let drinksStatus = ((b as any).drinksStatus as string | null) ?? (onNightSignal ? 'on_night' : 'to_invoice');
            // A live invoice in Xero means the stream HAS been invoiced, even if
            // the chip was never tapped (invoice raised in Xero directly, or
            // before the push began setting it). Upgrade only — paid is never
            // downgraded and nothing is ever auto-marked paid from here.
            const liveInv = invByBooking.get(b.id) ?? [];
            const liveFor = (stream: string) => liveInv.filter((i: any) => i.stream === stream && i.status !== 'VOIDED');
            const hasLive = (stream: string) => liveFor(stream).length > 0;
            // Xero first: drafts haven't reached the client, sent = invoiced,
            // all PAID = paid (shared/xeroStreamState.ts). Display only.
            const foodX = streamStateFromXero(liveInv, 'food', foodStatus);
            const drinksX = streamStateFromXero(liveInv, 'drinks', drinksStatus);
            foodStatus = foodX.status;
            drinksStatus = drinksX.status;
            const depositLive = liveFor('deposit');
            const depX = depositStateFromXero(liveInv);
            const depositXeroPaid = depX.paid;
            const depositDraft = depX.draft;
            // Contra: given in kind, so there's nothing to invoice or collect.
            // Shown as settled unless an invoice really did go out.
            const foodContra = (b as any).billingFood === 'contra';
            const drinksContra = (b as any).billingDrinks === 'contra';
            if (foodContra && (foodStatus === 'to_invoice' || foodStatus === 'on_night')) foodStatus = 'paid';
            if (drinksContra && (drinksStatus === 'to_invoice' || drinksStatus === 'on_night')) drinksStatus = 'paid';

            return {
              bookingId: b.id,
              name: `${b.firstName ?? ''}${b.lastName ? ' ' + b.lastName : ''}`.trim() || 'Client',
              eventDate: b.eventDate,
              eventType: b.eventType ?? null,
              spaceName: b.spaceName ?? null,
              guestCount: b.guestCount ?? null,
              status: b.status,
              total,
              hasPrice,
              paidToDate: net,
              outstanding: foodContra && outstanding != null ? 0 : outstanding,
              // A deposit invoice paid in Xero is a paid deposit, even when the
              // payment itself couldn't be imported (e.g. a lapsed Xero permission).
              depositNzd: depAmt > 0 ? depAmt : depositXeroPaid ? Number(depositLive.find((i: any) => i.status === 'PAID')?.total ?? 0) : depAmt,
              depositPaid: Boolean(b.depositPaid) || depositXeroPaid,
              depositPaidInXero: depositXeroPaid && !b.depositPaid,
              depositDraft,
              depositRequired: (b as any).depositRequired !== false || depositXeroPaid,
              depositRequestedAt: (b as any).depositRequestedAt ?? null,
              onNightSignal,
              stage,
              foodStatus,
              drinksStatus,
              foodContra,
              drinksContra,
              foodDraft: foodX.draft,
              drinksDraft: drinksX.draft,
              foodPaidInXero: foodX.xeroPaid,
              drinksPaidInXero: drinksX.xeroPaid,
              // true when drinks mode was inferred (not explicitly set) — the UI
              // can show it as a suggestion the team can confirm/override.
              drinksInferred: (b as any).drinksStatus == null && !hasLive('drinks'),
              invoices: (invByBooking.get(b.id) ?? []).sort((x: any, y: any) => new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime()),
            };
          });
      }),
  }),

  // ─── Xero integration ─────────────────────────────────────────────────────
  // Connection status/config + draft-invoice push. Tokens never leave the
  // server; invoices are created as DRAFTs in Xero so the operator approves
  // them there before anything reaches a client. Owner-only for anything that
  // writes — team-link sessions can view status but not connect/push.
  xero: router({
    status: protectedProcedure.query(async ({ ctx }) => {
      const { ENV } = await import('./_core/env');
      const { getDb } = await import('./db');
      const { xeroConnections } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const configured = Boolean(ENV.xeroClientId && ENV.xeroClientSecret);
      // One consistent shape for every branch — the UI reads these fields
      // unconditionally.
      const base = {
        configured,
        connected: false,
        needsOrgChoice: false,
        tenantMissing: false,
        organisations: [] as Array<{ tenantId: string; tenantName: string }>,
        tenantId: null as string | null,
        tenantName: null as string | null,
        salesAccountCode: null as string | null,
        salesAccountCodeFood: null as string | null,
        salesAccountCodeDrinks: null as string | null,
        lineAmountsInclusive: false,
        salesTaxType: null as string | null,
        // True once XERO_WEBHOOK_KEY is set — approvals in Xero then reach the
        // Payments board instantly instead of on the next sync.
        webhookConfigured: false,
      };
      const { xeroWebhookConfigured } = await import('./xeroWebhook');
      base.webhookConfigured = xeroWebhookConfigured();
      const db = await getDb();
      if (!db) return base;
      const [conn] = await db.select({
        tenantId: xeroConnections.tenantId,
        tenantName: xeroConnections.tenantName,
        salesAccountCode: xeroConnections.salesAccountCode,
        salesAccountCodeFood: xeroConnections.salesAccountCodeFood,
        salesAccountCodeDrinks: xeroConnections.salesAccountCodeDrinks,
        salesTaxType: xeroConnections.salesTaxType,
        lineAmountsInclusive: xeroConnections.lineAmountsInclusive,
      }).from(xeroConnections).where(eq(xeroConnections.ownerId, ctx.user.id)).limit(1);
      if (!conn) return base;
      // Resolve the org name LIVE. A cached name can drift out of sync with the
      // tenant actually invoiced, which is how "Bar Franco" was displayed while
      // pushes went to the demo company.
      let organisations: Array<{ tenantId: string; tenantName: string }> = [];
      let liveName: string | null = null;
      let tenantMissing = false;
      try {
        const { listXeroOrganisations } = await import('./xero');
        organisations = await listXeroOrganisations(ctx.user.id);
        const match = organisations.find(o => o.tenantId === conn.tenantId);
        liveName = match?.tenantName ?? null;
        tenantMissing = Boolean(conn.tenantId) && !match;
      } catch { /* offline/expired — fall back to the stored name below */ }
      return {
        ...base,
        ...conn,
        connected: Boolean(conn.tenantId),
        needsOrgChoice: !conn.tenantId,
        tenantMissing,
        organisations,
        tenantName: liveName ?? conn.tenantName,
      };
    }),
    organisations: protectedProcedure.query(async ({ ctx }) => {
      const { listXeroOrganisations } = await import('./xero');
      try { return await listXeroOrganisations(ctx.user.id); } catch { return []; }
    }),
    selectOrganisation: protectedProcedure
      .input(z.object({ tenantId: z.string().min(1).max(64) }))
      .mutation(async ({ input, ctx }) => {
        if (ctx.isTeamMember) throw new Error('Only the venue owner can change the Xero organisation');
        const { listXeroOrganisations } = await import('./xero');
        const orgs = await listXeroOrganisations(ctx.user.id, { fresh: true });
        const pick = orgs.find(o => o.tenantId === input.tenantId);
        if (!pick) throw new Error('That organisation is no longer authorised — reconnect Xero.');
        const { getDb } = await import('./db');
        const { xeroConnections } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Tax type is org-specific — clear the cache so it is re-read.
        await db.update(xeroConnections)
          .set({ tenantId: pick.tenantId, tenantName: pick.tenantName, salesTaxType: null, updatedAt: new Date() })
          .where(eq(xeroConnections.ownerId, ctx.user.id));
        return { success: true, tenantName: pick.tenantName };
      }),
    /** Revenue accounts from the connected org's real chart of accounts, so the
     *  sales code is chosen rather than guessed. */
    accounts: protectedProcedure.query(async ({ ctx }) => {
      try {
        const { listXeroRevenueAccounts } = await import('./xero');
        return await listXeroRevenueAccounts(ctx.user.id);
      } catch { return []; }
    }),
    disconnect: protectedProcedure.mutation(async ({ ctx }) => {
      if (ctx.isTeamMember) throw new Error('Only the venue owner can disconnect Xero');
      const { getDb } = await import('./db');
      const { xeroConnections } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) throw new Error('DB not available');
      await db.delete(xeroConnections).where(eq(xeroConnections.ownerId, ctx.user.id));
      return { success: true };
    }),
    saveMapping: protectedProcedure
      .input(z.object({
        salesAccountCode: z.string().trim().min(1).max(20).optional(),
        lineAmountsInclusive: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        if (ctx.isTeamMember) throw new Error('Only the venue owner can change Xero settings');
        const { getDb } = await import('./db');
        const { xeroConnections } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const updates: Record<string, unknown> = { updatedAt: new Date() };
        if (input.salesAccountCode !== undefined) updates.salesAccountCode = input.salesAccountCode;
        if (input.lineAmountsInclusive !== undefined) updates.lineAmountsInclusive = input.lineAmountsInclusive;
        await db.update(xeroConnections).set(updates).where(eq(xeroConnections.ownerId, ctx.user.id));
        return { success: true };
      }),
    // Payments → Invoices: the venue's EVENT invoices exactly as Xero has them
    // (status, sent, paid, due, overdue), read live. Non-event invoices in the
    // same org are never returned. `fresh` skips the one-minute cache.
    eventInvoices: protectedProcedure
      .input(z.object({ fresh: z.boolean().optional() }).optional())
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { xeroConnections } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return { connected: false as const, rows: [], error: null as string | null };
        const [conn] = await db.select({ id: xeroConnections.id, tenantId: xeroConnections.tenantId })
          .from(xeroConnections).where(eq(xeroConnections.ownerId, ctx.user.id)).limit(1);
        if (!conn?.tenantId) return { connected: false as const, rows: [], error: null as string | null };
        try {
          const { listXeroEventInvoices } = await import('./xero');
          return { connected: true as const, rows: await listXeroEventInvoices(ctx.user.id, { fresh: input?.fresh }), error: null as string | null };
        } catch (err: any) {
          console.error('[xero.eventInvoices] failed:', err?.message ?? err);
          return { connected: true as const, rows: [], error: String(err?.message ?? 'Xero didn\'t answer') };
        }
      }),
    // Payments → Received: money Xero recorded against EVENT invoices in a
    // date range (venue-local "YYYY-MM-DD", inclusive), read live.
    eventPayments: protectedProcedure
      .input(z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        fresh: z.boolean().optional(),
      }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { xeroConnections } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return { connected: false as const, rows: [], error: null as string | null };
        const [conn] = await db.select({ tenantId: xeroConnections.tenantId })
          .from(xeroConnections).where(eq(xeroConnections.ownerId, ctx.user.id)).limit(1);
        if (!conn?.tenantId) return { connected: false as const, rows: [], error: null as string | null };
        try {
          const { listXeroEventPayments } = await import('./xero');
          return { connected: true as const, rows: await listXeroEventPayments(ctx.user.id, input, { fresh: input.fresh }), error: null as string | null };
        } catch (err: any) {
          console.error('[xero.eventPayments] failed:', err?.message ?? err);
          return { connected: true as const, rows: [], error: String(err?.message ?? 'Xero didn\'t answer') };
        }
      }),
    invoicesForBooking: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { xeroInvoices } = await import('../drizzle/schema');
        const { eq, and, desc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        return db.select().from(xeroInvoices)
          .where(and(eq(xeroInvoices.bookingId, input.bookingId), eq(xeroInvoices.ownerId, ctx.user.id)))
          .orderBy(desc(xeroInvoices.createdAt));
      }),
    // Sales invoices raised straight in Xero (no "(VenueFlow #id)" reference, not
    // tracked here). They never showed in Payments or synced; each comes back with
    // the events whose client best matches the Xero contact, and a guess at which bill it is.
    unlinkedInvoices: protectedProcedure
      .input(z.object({ fresh: z.boolean().optional() }).optional())
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { xeroConnections, bookings, leads } = await import('../drizzle/schema');
        const { eq, and, ne } = await import('drizzle-orm');
        const db = await getDb();
        type Row = import('./xero').UnlinkedXeroInvoice & { suggestedBookingIds: number[]; suggestedStream: 'food' | 'drinks' | 'deposit' };
        if (!db) return { connected: false as const, rows: [] as Row[], error: null as string | null };
        const [conn] = await db.select({ tenantId: xeroConnections.tenantId })
          .from(xeroConnections).where(eq(xeroConnections.ownerId, ctx.user.id)).limit(1);
        if (!conn?.tenantId) return { connected: false as const, rows: [] as Row[], error: null as string | null };
        try {
          const { listUnlinkedXeroInvoices } = await import('./xero');
          const { suggestBookingIds, suggestStream } = await import('./xeroLink');
          const [rows, events] = await Promise.all([
            listUnlinkedXeroInvoices(ctx.user.id, { fresh: input?.fresh }),
            // The client's company is on the enquiry the event came from.
            db.select({ id: bookings.id, firstName: bookings.firstName, lastName: bookings.lastName, company: leads.company, email: bookings.email })
              .from(bookings).leftJoin(leads, eq(leads.id, bookings.leadId))
              .where(and(eq(bookings.ownerId, ctx.user.id), ne(bookings.status, 'cancelled'))),
          ]);
          return {
            connected: true as const,
            rows: rows.map(r => ({ ...r, suggestedBookingIds: suggestBookingIds(r.contactName, events), suggestedStream: suggestStream(r.reference) })) as Row[],
            error: null as string | null,
          };
        } catch (err: any) {
          console.error('[xero.unlinkedInvoices] failed:', err?.message ?? err);
          return { connected: true as const, rows: [] as Row[], error: String(err?.message ?? "Xero didn't answer") };
        }
      }),
    // Link one of those invoices to an event + bill, then import its payments.
    linkInvoice: protectedProcedure
      .input(z.object({
        xeroInvoiceId: z.string().min(1).max(64),
        bookingId: z.number().int().positive(),
        stream: z.enum(['food', 'drinks', 'deposit']),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getXeroInvoiceDetail, clearXeroEventCaches } = await import('./xero');
        const { syncXeroInvoicesForOwner } = await import('./xeroSync');
        const { linkExistingInvoice, LinkError } = await import('./xeroLink');
        try {
          return await linkExistingInvoice(ctx.user.id, { ...input, linkedBy: (ctx.isTeamMember ? ctx.actorName : ctx.user?.name) ?? null }, {
            getInvoice: getXeroInvoiceDetail,
            sync: async (ownerId, bookingId) => {
              const r = await syncXeroInvoicesForOwner(ownerId, bookingId);
              return { paymentsImported: r.paymentsImported, amountImported: r.amountImported };
            },
            clearCaches: clearXeroEventCaches,
          });
        } catch (err: any) {
          if (err instanceof LinkError) throw new TRPCError({ code: 'BAD_REQUEST', message: err.message });
          throw err;
        }
      }),
    // Invoices someone linked by hand (so they can be undone).
    linkedInvoices: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { xeroInvoices, bookings } = await import('../drizzle/schema');
      const { eq, and, like, desc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const { LINKED_MARK } = await import('./xeroLink');
      const rows = await db.select({
        id: xeroInvoices.id, invoiceNumber: xeroInvoices.invoiceNumber, status: xeroInvoices.status, total: xeroInvoices.total,
        stream: xeroInvoices.stream, bookingId: xeroInvoices.bookingId, linkedBy: xeroInvoices.sentBy,
        firstName: bookings.firstName, lastName: bookings.lastName,
      }).from(xeroInvoices)
        .leftJoin(bookings, eq(bookings.id, xeroInvoices.bookingId))
        .where(and(eq(xeroInvoices.ownerId, ctx.user.id), like(xeroInvoices.sentBy, `${LINKED_MARK}%`)))
        .orderBy(desc(xeroInvoices.createdAt));
      return rows.map(r => ({ ...r, total: Number(r.total ?? 0), bookingName: [r.firstName, r.lastName].filter(Boolean).join(' ') }));
    }),
    unlinkInvoice: protectedProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        const { clearXeroEventCaches } = await import('./xero');
        const { syncDepositPaidFlag } = await import('./db');
        const { unlinkInvoice, LinkError } = await import('./xeroLink');
        try {
          return await unlinkInvoice(ctx.user.id, input.id, {
            clearCaches: clearXeroEventCaches,
            refreshDeposit: (bookingId, ownerId, allowDowngrade) => syncDepositPaidFlag(bookingId, ownerId, { allowDowngrade }) as Promise<void>,
          });
        } catch (err: any) {
          if (err instanceof LinkError) throw new TRPCError({ code: 'BAD_REQUEST', message: err.message });
          throw err;
        }
      }),
    // The real lines of one sent draft, read back from Xero for editing.
    invoiceLines: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { xeroInvoices } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [row] = await db.select().from(xeroInvoices)
          .where(and(eq(xeroInvoices.id, input.id), eq(xeroInvoices.ownerId, ctx.user.id))).limit(1);
        if (!row?.xeroInvoiceId) throw new TRPCError({ code: 'NOT_FOUND', message: 'That invoice is no longer tracked by VenueFlow.' });
        const { getXeroInvoiceLines } = await import('./xero');
        return getXeroInvoiceLines(ctx.user.id, row.xeroInvoiceId);
      }),
    /**
     * The invoice lines this event's BEO already works out, so the Xero draft
     * opens with the real figures instead of a blank amount the operator has to
     * retype from the document they just sent the client.
     *
     * Same computation as the BEO's cost summary (shared/eventBilling), so the
     * invoice and the BEO cannot quietly disagree.
     */
    suggestedLines: protectedProcedure
      .input(z.object({ bookingId: z.number(), stream: z.enum(['food', 'drinks', 'deposit']) }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings, runsheets, fnbItems } = await import('../drizzle/schema');
        const { eq, and, isNull, desc } = await import('drizzle-orm');
        const empty = { lines: [] as Array<{ description: string; quantity: number; unitAmount: number }>, gstInclusive: false, depositOnThisStream: false, source: 'none' as const };
        const db = await getDb();
        if (!db) return empty;
        const [booking] = await db.select().from(bookings)
          .where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
        if (!booking) return empty;

        // The deposit needs no runsheet: it is one gross figure agreed up
        // front, and gstInclusive is forced true for it — $575 means the
        // client pays $575.
        if (input.stream === 'deposit') {
          const dep = Number((booking as any).depositNzd ?? 0);
          return {
            lines: dep > 0
              ? [{ description: `Deposit — ${(booking as any).firstName ?? ''} ${(booking as any).lastName ?? ''}`.trim(), quantity: 1, unitAmount: dep }]
              : [],
            gstInclusive: true,
            depositOnThisStream: false,
            source: dep > 0 ? ('beo' as const) : ('none' as const),
          };
        }

        // Same runsheet lookup as the BEO: by bookingId, then by leadId for
        // sheets created through the event drawer (bookingId stays NULL there).
        let [runsheet] = await db.select().from(runsheets)
          .where(and(eq(runsheets.bookingId, input.bookingId), eq(runsheets.ownerId, ctx.user.id))).limit(1);
        if (!runsheet && booking.leadId) {
          const [byLead] = await db.select().from(runsheets)
            .where(and(eq(runsheets.leadId, booking.leadId), eq(runsheets.ownerId, ctx.user.id), isNull(runsheets.bookingId)))
            .orderBy(desc(runsheets.updatedAt)).limit(1);
          runsheet = byLead;
        }
        if (!runsheet) return empty;

        const fnbList = await db.select().from(fnbItems)
          .where(and(eq(fnbItems.runsheetId, runsheet.id), eq(fnbItems.ownerId, ctx.user.id)));
        const costItems: any[] = Array.isArray((runsheet as any).costItems) ? (runsheet as any).costItems : [];
        const { eventFoodBillingLines, eventDrinksBillingLines } = await import('@shared/eventBilling');
        const { depositComesOffDrinks } = await import('@shared/billingTerms');

        const lines = input.stream === 'food'
          ? eventFoodBillingLines(fnbList as any, costItems)
          : eventDrinksBillingLines({
              barOption: (runsheet as any).drinksData?.barOption ?? null,
              tabAmount: (runsheet as any).drinksData?.tabAmount ?? null,
            });

        // Which invoice the deposit is deducted from, per the event's billing
        // terms — putting it on both would credit the client twice.
        const applied = (booking as any).billingDepositApplied as string | null;
        const depositOnThisStream = applied === 'none'
          ? false
          : input.stream === 'drinks'
            ? depositComesOffDrinks(applied)
            : applied === 'food' || applied === 'total';

        return {
          lines,
          // The runsheet declares whether those amounts already carry GST; the
          // modal must match it or Xero adds 15% to a gross figure. A deposit
          // is always quoted gross.
          gstInclusive: Boolean((runsheet as any).gstInclusive),
          depositOnThisStream,
          source: lines.length > 0 ? ('beo' as const) : ('none' as const),
        };
      }),
    pushInvoice: protectedProcedure
      .input(z.object({
        bookingId: z.number(),
        stream: z.enum(['food', 'drinks', 'deposit']),
        lines: z.array(z.object({
          description: z.string().trim().min(1).max(500),
          quantity: z.number().positive().max(100000),
          // Negative allowed: the "$575 deposit received" deduction line on drinks.
          unitAmount: z.number().min(-100000).max(1000000),
        })).min(1).max(100),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        // GST treatment for THIS invoice. Bar Franco's real practice is mixed
        // (per-head menus exclusive, grazing/bar gross), and Xero's
        // LineAmountTypes is invoice-level, so this is the right granularity.
        inclusive: z.boolean().optional(),
        // Set true to knowingly create a second invoice for the same stream.
        allowDuplicate: z.boolean().optional(),
        // Our xero_invoices row id to UPDATE rather than creating a new draft.
        updateInvoiceId: z.number().optional(),
        // Our xero_invoices row id of an APPROVED, unpaid invoice to replace:
        // a corrected draft is created, then the old one is voided in Xero.
        replaceInvoiceId: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        // Team members (e.g. the events manager) raise invoices too; the row
        // records who did. Read-only staff sessions can't.
        if (ctx.isStaff) throw new Error('Your login can\'t send invoices to Xero');
        const { getDb } = await import('./db');
        const { bookings, xeroInvoices } = await import('../drizzle/schema');
        const { eq, and, or, isNull, notInArray } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [booking] = await db.select().from(bookings)
          .where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
        if (!booking) throw new Error('Booking not found');
        // Updating an existing draft: resolve it first and skip the dup guard.
        let targetXeroId: string | undefined;
        if (input.updateInvoiceId !== undefined) {
          const [row] = await db.select().from(xeroInvoices)
            .where(and(eq(xeroInvoices.id, input.updateInvoiceId), eq(xeroInvoices.ownerId, ctx.user.id))).limit(1);
          if (!row?.xeroInvoiceId) throw new Error('That invoice is no longer tracked by VenueFlow.');
          targetXeroId = row.xeroInvoiceId;
        }
        // Replacing an approved invoice: it must be voidable BEFORE anything is
        // created, so a refusal (e.g. already part-paid) leaves the books alone.
        let replaceRow: { id: number; xeroInvoiceId: string; invoiceNumber: string | null } | null = null;
        if (input.replaceInvoiceId !== undefined) {
          if (input.updateInvoiceId !== undefined) throw new Error('Choose either update or replace, not both.');
          const [row] = await db.select().from(xeroInvoices)
            .where(and(eq(xeroInvoices.id, input.replaceInvoiceId), eq(xeroInvoices.ownerId, ctx.user.id), eq(xeroInvoices.bookingId, input.bookingId))).limit(1);
          if (!row?.xeroInvoiceId) throw new Error('That invoice is no longer tracked by VenueFlow.');
          if (row.stream !== input.stream) throw new Error('The replacement must be for the same invoice type.');
          const { assertInvoiceReplaceable } = await import('./xero');
          await assertInvoiceReplaceable(ctx.user.id, row.xeroInvoiceId);
          replaceRow = { id: row.id, xeroInvoiceId: row.xeroInvoiceId, invoiceNumber: row.invoiceNumber };
        }
        if (!input.allowDuplicate && input.updateInvoiceId === undefined && !replaceRow) {
          const dups = await db.select({ id: xeroInvoices.id, invoiceNumber: xeroInvoices.invoiceNumber, xeroInvoiceId: xeroInvoices.xeroInvoiceId, status: xeroInvoices.status })
            .from(xeroInvoices)
            .where(and(
              eq(xeroInvoices.bookingId, input.bookingId),
              eq(xeroInvoices.ownerId, ctx.user.id),
              eq(xeroInvoices.stream, input.stream),
              // A voided or deleted invoice does not exist any more, so it must
              // not block sending a replacement for the same stream.
              or(isNull(xeroInvoices.status), notInArray(xeroInvoices.status, ['VOIDED', 'DELETED'])),
            ));
          // Our stored statuses can be stale: acting inside Xero doesn't call
          // us back, so a row here can still say DRAFT after the operator has
          // deleted or voided it there. Before refusing, ask Xero what each
          // candidate ACTUALLY is right now — the operator who just voided one
          // must not be told to void it again. Every candidate is checked: the
          // first might be gone while a second live draft still stands.
          const { getXeroInvoiceFate, isGoneFromXero } = await import('./xero');
          for (const dup of dups) {
            let stillLive = true;
            if (dup.xeroInvoiceId) {
              const fate = await getXeroInvoiceFate(ctx.user.id, dup.xeroInvoiceId).catch(() => ({ status: null as string | null, notFound: false }));
              if (fate.notFound) {
                // Xero reports it gone (404 on the lookup) — gone cannot be a
                // duplicate. Record that so the row stops masquerading as a
                // live DRAFT in the already-sent list too.
                await db.update(xeroInvoices).set({ status: 'DELETED' }).where(eq(xeroInvoices.id, dup.id));
                stillLive = false;
              } else if (fate.status) {
                if (fate.status !== dup.status) {
                  await db.update(xeroInvoices).set({ status: fate.status }).where(eq(xeroInvoices.id, dup.id));
                }
                if (isGoneFromXero(fate.status)) stillLive = false;
              }
              // A genuine lookup failure (network/auth) keeps the block — a
              // failed call must never wave a real duplicate through.
            }
            if (stillLive) {
              throw new Error(`A ${input.stream} invoice${dup.invoiceNumber ? ` (${dup.invoiceNumber})` : ''} was already sent for this event. To correct it, press REPLACE next to it in the invoice list (or void it in Xero first), or confirm sending another.`);
            }
          }
        }
        const { createXeroDraftInvoice } = await import('./xero');
        const clientName = `${booking.firstName ?? ''}${booking.lastName ? ' ' + booking.lastName : ''}`.trim() || 'Client';
        const evDate = booking.eventDate
          ? formatEventDate(booking.eventDate as any, { day: 'numeric', month: 'short', year: 'numeric' }, DEFAULT_VENUE_TZ)
          : '';
        // Per-stream revenue account, falling back to the venue default.
        const { getDb: _g } = await import('./db');
        const { xeroConnections } = await import('../drizzle/schema');
        const [xc] = await db.select().from(xeroConnections).where(eq(xeroConnections.ownerId, ctx.user.id)).limit(1);
        const streamAccount = input.stream === 'food'
          ? (xc as any)?.salesAccountCodeFood
          : (xc as any)?.salesAccountCodeDrinks;
        const result = await createXeroDraftInvoice(ctx.user.id, {
          contactName: clientName,
          contactEmail: booking.email ?? undefined,
          // Send exactly the GST treatment the operator saw in the preview.
          // Deposits used to be forced GST-inclusive here, so "$500 excl. GST"
          // (previewed as $575) reached Xero as a $500 invoice. The modal now
          // seeds a deposit as incl. GST from the booking's gross figure; only
          // an old client that sends no choice falls back to inclusive.
          inclusive: input.inclusive ?? (input.stream === 'deposit' ? true : undefined),
          accountCode: streamAccount || undefined,
          invoiceId: targetXeroId,
          reference: `${input.stream === 'food' ? 'Food' : input.stream === 'drinks' ? 'Drinks' : 'Deposit'} — ${clientName}${evDate ? ` · ${evDate}` : ''} (VenueFlow #${booking.id})`,
          dueDate: input.dueDate,
          lines: input.lines,
        });
        if (input.updateInvoiceId !== undefined) {
          await db.update(xeroInvoices).set({
            invoiceNumber: result.invoiceNumber,
            status: result.status,
            total: String(result.total),
          }).where(and(eq(xeroInvoices.id, input.updateInvoiceId), eq(xeroInvoices.ownerId, ctx.user.id)));
        } else {
          await db.insert(xeroInvoices).values({
            ownerId: ctx.user.id,
            bookingId: input.bookingId,
            stream: input.stream,
            xeroInvoiceId: result.invoiceId,
            invoiceNumber: result.invoiceNumber,
            status: result.status,
            total: String(result.total),
            sentBy: (ctx.isTeamMember ? ctx.actorName : ctx.user?.name) ?? null,
          });
        }
        // Raising the invoice IS the "invoiced" moment for the operator, so
        // the board reflects it without a manual chip tap. Only the
        // not-yet-invoiced states move — paid is never downgraded — and the
        // deposit has no invoiced state, so its chip stays on Due until the
        // money lands.
        if (input.stream !== 'deposit') {
          const { inArray } = await import('drizzle-orm');
          const col = input.stream === 'food' ? bookings.foodStatus : bookings.drinksStatus;
          await db.update(bookings)
            .set((input.stream === 'food' ? { foodStatus: 'invoiced' } : { drinksStatus: 'invoiced' }) as any)
            .where(and(
              eq(bookings.id, input.bookingId),
              eq(bookings.ownerId, ctx.user.id),
              inArray(col, ['to_invoice', 'on_night']),
            ));
        }
        // Replace: now that the corrected draft exists, void the old invoice. If
        // that step fails the new draft is still there — say so plainly.
        let replaced: { number: string | null; voided: boolean; error?: string } | null = null;
        if (replaceRow) {
          try {
            const { voidXeroInvoice } = await import('./xero');
            await voidXeroInvoice(ctx.user.id, replaceRow.xeroInvoiceId);
            await db.update(xeroInvoices).set({ status: 'VOIDED' }).where(eq(xeroInvoices.id, replaceRow.id));
            replaced = { number: replaceRow.invoiceNumber, voided: true };
          } catch (err: any) {
            console.error('[xero.pushInvoice] created the replacement but could not void the old invoice:', err?.message ?? err);
            replaced = { number: replaceRow.invoiceNumber, voided: false, error: String(err?.message ?? 'Xero refused') };
          }
        }
        return { success: true, invoiceNumber: result.invoiceNumber, total: result.total, status: result.status, tenantName: result.tenantName, updated: input.updateInvoiceId !== undefined, replaced };
      }),
    /** Raise a standalone DRAFT invoice straight from the Payments board — not
     *  tied to a booking. Bill it to an existing enquiry (contact prefilled) or
     *  to a one-off new contact (name + email). Always a draft; the operator
     *  approves and sends it in Xero, same as every other invoice here. */
    createCustomInvoice: protectedProcedure
      .input(z.object({
        contactName: z.string().trim().min(1).max(255),
        contactEmail: z.string().trim().email().max(320).optional().or(z.literal('')),
        // Attach to this enquiry (its details were used); recorded for context.
        leadId: z.number().int().positive().optional(),
        reference: z.string().trim().max(255).optional(),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        inclusive: z.boolean().optional(),
        lines: z.array(z.object({
          description: z.string().trim().min(1).max(500),
          quantity: z.number().positive().max(100000),
          unitAmount: z.number().min(-100000).max(1000000),
        })).min(1).max(100),
      }))
      .mutation(async ({ input, ctx }) => {
        if (ctx.isStaff) throw new Error("Your login can't send invoices to Xero");
        const { getDb } = await import('./db');
        const { xeroInvoices, leads } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // If attaching to an enquiry, it must be the venue's own.
        if (input.leadId !== undefined) {
          const [lead] = await db.select({ id: leads.id }).from(leads)
            .where(and(eq(leads.id, input.leadId), eq(leads.ownerId, ctx.user.id))).limit(1);
          if (!lead) throw new Error('That enquiry no longer exists.');
        }
        const email = input.contactEmail && input.contactEmail.length ? input.contactEmail : undefined;
        const reference = input.reference?.trim() || `Invoice — ${input.contactName}`;
        const { createXeroDraftInvoice } = await import('./xero');
        const result = await createXeroDraftInvoice(ctx.user.id, {
          contactName: input.contactName,
          contactEmail: email,
          reference,
          dueDate: input.dueDate,
          inclusive: input.inclusive,
          lines: input.lines,
        });
        // Track it so it shows in the Payments → Invoices list (bookingId null =
        // standalone) and its payments mirror into Received.
        await db.insert(xeroInvoices).values({
          ownerId: ctx.user.id,
          bookingId: null,
          leadId: input.leadId ?? null,
          stream: 'custom',
          xeroInvoiceId: result.invoiceId,
          invoiceNumber: result.invoiceNumber,
          status: result.status,
          total: String(result.total),
          sentBy: (ctx.isTeamMember ? ctx.actorName : ctx.user?.name) ?? null,
        });
        return { success: true, invoiceNumber: result.invoiceNumber, total: result.total, status: result.status, tenantName: result.tenantName };
      }),
    /** Delete a DRAFT invoice in Xero and drop it from our ledger. Approved or
     *  paid invoices are refused — those must be voided/credited in Xero. */
    deleteInvoice: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        // Only DRAFTs can be deleted (approved/paid ones are refused below), so a
        // team member can clear a draft they got wrong.
        if (ctx.isStaff) throw new Error('Your login can\'t delete Xero invoices');
        const { getDb } = await import('./db');
        const { xeroInvoices } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [row] = await db.select().from(xeroInvoices)
          .where(and(eq(xeroInvoices.id, input.id), eq(xeroInvoices.ownerId, ctx.user.id))).limit(1);
        if (!row) throw new Error('Invoice not found');
        if (row.xeroInvoiceId) {
          const { deleteXeroDraftInvoice, getXeroInvoiceFate, isGoneFromXero } = await import('./xero');
          // An invoice already DELETED or VOIDED in Xero — or one Xero 404s,
          // which is a draft deleted there — has nothing left to delete.
          // Refusing left the row stuck in VenueFlow: it could not be removed
          // AND it blocked sending a replacement for the same stream. Drop our
          // tracking row and leave Xero alone.
          // Trust our own record when it already says gone: Xero cannot
          // un-delete or un-void an invoice, so there is nothing to re-check.
          const fate = isGoneFromXero(row.status)
            ? { status: row.status as string | null, notFound: false }
            : await getXeroInvoiceFate(ctx.user.id, row.xeroInvoiceId);
          if (!fate.notFound && !isGoneFromXero(fate.status)) {
            await deleteXeroDraftInvoice(ctx.user.id, row.xeroInvoiceId); // throws if approved
          }
        }
        await db.delete(xeroInvoices)
          .where(and(eq(xeroInvoices.id, input.id), eq(xeroInvoices.ownerId, ctx.user.id)));
        return { success: true };
      }),
    /** Sync every tracked invoice for this owner — used by the Payments board so
     *  reconciling in Xero shows up in VenueFlow without hunting event by
     *  event. Throttled per owner to stay well inside Xero's 60 calls/minute. */
    syncAll: protectedProcedure
      .input(z.object({ force: z.boolean().optional() }).optional())
      .mutation(async ({ input, ctx }) => {
        const g: any = globalThis as any;
        if (!g.__xeroSyncAt) g.__xeroSyncAt = new Map<number, number>();
        const last: number | undefined = g.__xeroSyncAt.get(ctx.user.id);
        if (!g.__xeroSyncErr) g.__xeroSyncErr = new Map<number, string | null>();
        if (!input?.force && last && Date.now() - last < 60_000) {
          // Throttled: still report the last problem, so the board's warning
          // doesn't vanish just because this call was skipped.
          return { skipped: true as const, statusChanges: 0, paymentsImported: 0, lastError: g.__xeroSyncErr.get(ctx.user.id) ?? null };
        }
        g.__xeroSyncAt.set(ctx.user.id, Date.now());
        const { syncXeroInvoicesForOwner } = await import('./xeroSync');
        try {
          const res = await syncXeroInvoicesForOwner(ctx.user.id);
          g.__xeroSyncErr.set(ctx.user.id, res.lastError ?? null);
          return { skipped: false as const, ...res };
        } catch (err: any) {
          g.__xeroSyncErr.set(ctx.user.id, String(err?.message ?? err));
          throw err;
        }
      }),
    // Pull current statuses from Xero for a booking's invoices; when one is
    // PAID, tick the matching food/drinks stream on the Payments board too.
    syncStatuses: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Throttle per booking, like syncAll does per owner: each call can spend
        // up to ~40 Xero detail fetches, so repeated UI taps must not be able to
        // approach the tenant rate limit.
        const g: any = globalThis as any;
        if (!g.__xeroSyncBookingAt) g.__xeroSyncBookingAt = new Map<string, number>();
        const key = `${ctx.user.id}:${input.bookingId}`;
        const last: number | undefined = g.__xeroSyncBookingAt.get(key);
        if (last && Date.now() - last < 30_000) {
          return { updated: 0, skipped: true as const, statusChanges: 0, paymentsImported: 0, amountImported: 0 };
        }
        g.__xeroSyncBookingAt.set(key, Date.now());
        const { syncXeroInvoicesForOwner } = await import('./xeroSync');
        const res = await syncXeroInvoicesForOwner(ctx.user.id, input.bookingId);
        return { updated: res.statusChanges, ...res };
      }),
  }),

  // ─── F&B Items (FOH / Kitchen) ────────────────────────────────────────────
  fnb: router({
    list: protectedProcedure
      .input(z.object({ runsheetId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { fnbItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        return db.select().from(fnbItems)
          .where(and(eq(fnbItems.runsheetId, input.runsheetId), eq(fnbItems.ownerId, ctx.user.id)))
          .orderBy(fnbItems.sortOrder, fnbItems.serviceTime);
      }),
    save: protectedProcedure
      .input(z.object({
        runsheetId: z.number(),
        items: z.array(z.object({
          id: z.number().optional(),
          section: z.enum(['foh', 'kitchen']),
          // Limits match the fnb_items columns, so a value that can't be
          // stored is rejected with a readable message before anything is
          // touched — not half-way through replacing the list.
          course: z.string().max(100).nullable().optional(),
          dishName: z.string().max(255),
          previousDishName: z.string().max(255).nullable().optional(),
          description: z.string().nullable().optional(),
          qty: z.number().int().default(1),
          dietary: z.string().max(255).nullable().optional(),
          serviceTime: z.string().max(10).nullable().optional(),
          prepNotes: z.string().nullable().optional(),
          platingNotes: z.string().nullable().optional(),
          staffAssigned: z.string().max(255).nullable().optional(),
          sortOrder: z.number().int().default(0),
          unitPrice: z.number().nullable().optional(),
        })),
        // Edit-conflict protection — see server/runsheetVersion.ts.
        expectedVersion: z.number().int().optional(),
        editorId: z.string().max(64).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ runsheet: input.runsheetId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { fnbItems, runsheets } = await import('../drizzle/schema');
        const { builderSave, throwSaveRefused } = await import('./runsheetVersion');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Replace the list in ONE transaction: if the insert fails, the delete
        // rolls back and the kitchen keeps the list it had. (Without this a
        // single bad row left the runsheet with no food at all.)
        // The food list is part of the sheet: claim the next version first, so
        // a list someone else saved in the meantime isn't replaced.
        const guarded = builderSave(input.expectedVersion, input.editorId);
        const version = await db.transaction(async (tx) => {
          const claimed = await tx.update(runsheets).set({ ...guarded.set, updatedAt: new Date() })
            .where(and(eq(runsheets.id, input.runsheetId), eq(runsheets.ownerId, ctx.user.id), guarded.guard))
            .returning({ version: runsheets.version });
          if (claimed.length === 0) await throwSaveRefused(tx, input.runsheetId, ctx.user.id);
          await tx.delete(fnbItems).where(and(eq(fnbItems.runsheetId, input.runsheetId), eq(fnbItems.ownerId, ctx.user.id)));
          if (input.items.length > 0) {
            await tx.insert(fnbItems).values(input.items.map((item, idx) => ({
              runsheetId: input.runsheetId,
              ownerId: ctx.user.id,
              section: item.section,
              course: item.course,
              dishName: item.dishName,
              previousDishName: item.previousDishName ?? null,
              description: item.description,
              qty: item.qty,
              dietary: item.dietary,
              serviceTime: item.serviceTime,
              prepNotes: item.prepNotes,
              platingNotes: item.platingNotes,
              staffAssigned: item.staffAssigned,
              sortOrder: item.sortOrder ?? idx,
              unitPrice: item.unitPrice != null ? String(item.unitPrice) : null,
            })));
          }
          return claimed[0].version;
        });
        return { success: true, version };
      }),
    // The guest count changed and the person chose to update the food too:
    // the event's food lines at exactly the old count move to the new one.
    // Offered by the toast after bookings.update / leads.update report
    // `foodRescale` — see server/runsheetGuests.ts.
    rescaleGuests: protectedProcedure
      .input(z.object({
        bookingId: z.number().int().optional(),
        leadId: z.number().int().optional(),
        from: z.number().int().min(1),
        to: z.number().int().min(1).max(100000),
      }).refine(i => i.bookingId != null || i.leadId != null, { message: 'Which event?' }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ booking: input.bookingId, lead: input.leadId }, ctx.user.id);
        const { rescaleFoodQuantities } = await import('./runsheetGuests');
        const updated = await rescaleFoodQuantities(null, ctx.user.id, { bookingId: input.bookingId, leadId: input.leadId }, input.from, input.to);
        return { updated };
      }),
  }),

  // ─── Reports ──────────────────────────────────────────────────────────────
  reports: router({
    // Send the weekly enquiry/pipeline summary immediately (for testing or an
    // on-demand send). The automatic weekly send runs on the server scheduler.
    sendEnquirySummaryNow: protectedProcedure.mutation(async ({ ctx }) => {
      const { sendEnquiryReport } = await import('./enquiryReport');
      const result = await sendEnquiryReport(ctx.user.id, { source: 'manual' });
      if (!result.sent) {
        const msg = result.reason === 'smtp_not_configured'
          ? 'Email isn\'t set up yet — add your SMTP details in Settings before sending reports.'
          : `Could not send report (${result.reason ?? 'unknown'}).`;
        throw new Error(msg);
      }
      return { success: true };
    }),
    // Conversion picture for one NZ-calendar period (shared definition in
    // shared/conversion.ts). Under `reports.` so staff logins can't read it.
    // Google Ads offline conversion upload: confirmed bookings whose enquiry
    // came from an ad click, so Google learns which clicks became bookings,
    // not just enquiries. Under `reports.` so staff logins can't read it.
    googleAdsConversions: protectedProcedure
      .input(z.object({ days: z.number().int().min(1).max(365).default(90) }).optional())
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings, leads, venueSettings } = await import('../drizzle/schema');
        const { and, eq, gte, inArray, sql } = await import('drizzle-orm');
        const { buildGoogleAdsConversionCsv } = await import('@shared/adAttribution');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const since = new Date(Date.now() - (input?.days ?? 90) * 86_400_000);
        // The time it was confirmed, not created: a tentative booking
        // confirmed weeks later converts on the day it's confirmed. Bookings
        // confirmed before 0082 fall back to when they were created.
        const confirmedAt = sql<Date>`coalesce(${bookings.confirmedAt}, ${bookings.createdAt})`.mapWith(bookings.createdAt);
        const rows = await db.select({
          bookingId: bookings.id, confirmedAt, value: bookings.totalNzd,
          gclid: leads.gclid, gbraid: leads.gbraid, wbraid: leads.wbraid, adClickAt: leads.adClickAt,
          enquiredAt: leads.createdAt,
        }).from(bookings)
          .innerJoin(leads, and(eq(leads.id, bookings.leadId), eq(leads.ownerId, ctx.user.id)))
          .where(and(eq(bookings.ownerId, ctx.user.id), inArray(bookings.status, ['confirmed', 'finished']), gte(confirmedAt, since)))
          .orderBy(confirmedAt);
        const [vs] = await db.select({ tz: venueSettings.timezone }).from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        const withClick = rows.filter(r => r.gclid || r.gbraid || r.wbraid);
        const result = buildGoogleAdsConversionCsv(withClick, vs?.tz || undefined);
        return { ...result, confirmedBookings: rows.length };
      }),
    conversion: protectedProcedure
      .input(z.object({
        preset: z.enum(['month', '3m', '12m']).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }).optional())
      .query(async ({ input, ctx }) => {
        const { buildConversionReport } = await import('./conversionReport');
        return buildConversionReport(ctx.user.id, input);
      }),
  }),

  // ─── Analytics ────────────────────────────────────────────────────────────
  analytics: router({
    revenueByMonth: protectedProcedure
      .input(z.object({ year: z.number().int() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and, gte, lt } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        // Months are NZ calendar months — the server runs in UTC, so a
        // 1 Feb 9am NZ event used to land in January.
        const { venueTimezone } = await import('./conversionReport');
        const { zonedDayBoundUtc } = await import('../shared/tz');
        const { dayKeyInTz, isImportedBooking } = await import('../shared/conversion');
        const tz = await venueTimezone(ctx.user.id);
        const start = zonedDayBoundUtc(`${input.year}-01-01`, tz, 'start');
        const end = zonedDayBoundUtc(`${input.year}-12-31`, tz, 'end');
        const rows = await db.select().from(bookings)
          .where(and(eq(bookings.ownerId, ctx.user.id), gte(bookings.eventDate, start), lt(bookings.eventDate, end)));
        const byMonth = Array.from({ length: 12 }, (_, i) => ({
          month: i + 1,
          label: new Date(Date.UTC(input.year, i, 1)).toLocaleString('en-NZ', { month: 'short', timeZone: 'UTC' }),
          revenue: 0,
          count: 0,
        }));
        for (const b of rows) {
          // NowBookIt diary imports are table bookings, not events.
          if (b.status === 'cancelled' || isImportedBooking(b)) continue;
          const m = Number(dayKeyInTz(b.eventDate, tz).slice(5, 7)) - 1;
          byMonth[m].revenue += Number(b.totalNzd ?? 0);
          byMonth[m].count += 1;
        }
        return byMonth;
      }),
    // Year-scoped funnel. Everything is counted for the ENQUIRIES received in
    // `year` (a cohort, NZ calendar), using the same rules as Reports and the
    // dashboard (shared/conversion.ts), so each stage is a subset of the one
    // before it and the conversion rate can never pass 100%.
    pipeline: protectedProcedure
      .input(z.object({ year: z.number().int() }).optional())
      .query(async ({ input, ctx }) => {
      const { loadConversionData, venueTimezone } = await import('./conversionReport');
      const { zonedDayBoundUtc } = await import('../shared/tz');
      const { enquiryCohort, isRealEnquiry, tally, conversionFunnel } = await import('../shared/conversion');
      const empty = { enquiries: 0, proposals: 0, confirmed: 0, pipeline: 0, confirmed_revenue: 0 };
      const data = await loadConversionData(ctx.user.id);
      if (!data) return empty;
      const tz = await venueTimezone(ctx.user.id);
      const year = input?.year;
      const cohort = year == null
        ? data.leads.filter(isRealEnquiry)
        : enquiryCohort(data.leads, { start: zonedDayBoundUtc(`${year}-01-01`, tz, 'start'), end: zonedDayBoundUtc(`${year}-12-31`, tz, 'end') });
      const ids = new Set(cohort.map(l => l.id));
      const t = tally(cohort, data.bookings);
      const funnel = conversionFunnel(cohort, data.proposals, [], data.bookings);
      const pipelineRevenue = data.proposals.filter(p => (p.status === 'sent' || p.status === 'viewed') && ids.has(p.leadId)).reduce((s, p) => s + Number(p.totalNzd ?? 0), 0);
      return {
        enquiries: t.enquiries,
        proposals: funnel.find(f => f.key === 'proposal_sent')?.count ?? 0,
        confirmed: t.won,
        pipeline: pipelineRevenue,
        confirmed_revenue: t.wonValue,
      };
    }),
    topEventTypes: protectedProcedure
      .input(z.object({ year: z.number().int() }).optional())
      .query(async ({ input, ctx }) => {
      const { getDb } = await import('./db');
      const { bookings } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const rows = await db.select().from(bookings).where(eq(bookings.ownerId, ctx.user.id));
      const { venueTimezone } = await import('./conversionReport');
      const { dayKeyInTz, isImportedBooking } = await import('../shared/conversion');
      const tz = await venueTimezone(ctx.user.id);
      const map: Record<string, { count: number; revenue: number }> = {};
      for (const b of rows) {
        if (b.status === 'cancelled' || isImportedBooking(b)) continue;
        if (input?.year != null && dayKeyInTz(b.eventDate, tz).slice(0, 4) !== String(input.year)) continue;
        const k = b.eventType ?? 'Other';
        if (!map[k]) map[k] = { count: 0, revenue: 0 };
        map[k].count += 1;
        map[k].revenue += Number(b.totalNzd ?? 0);
      }
      return Object.entries(map).map(([type, v]) => ({ type, ...v })).sort((a, b) => b.revenue - a.revenue).slice(0, 8);
    }),
    setGoal: protectedProcedure
      .input(z.object({ year: z.number().int(), month: z.number().int().min(0).max(12), targetRevenue: z.number().positive() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { analyticsGoals } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const existing = await db.select().from(analyticsGoals)
          .where(and(eq(analyticsGoals.ownerId, ctx.user.id), eq(analyticsGoals.year, input.year), eq(analyticsGoals.month, input.month)));
        if (existing.length > 0) {
          await db.update(analyticsGoals).set({ targetRevenue: String(input.targetRevenue) })
            .where(and(eq(analyticsGoals.ownerId, ctx.user.id), eq(analyticsGoals.year, input.year), eq(analyticsGoals.month, input.month)));
        } else {
          await db.insert(analyticsGoals).values({ ownerId: ctx.user.id, year: input.year, month: input.month, targetRevenue: String(input.targetRevenue) });
        }
        return { success: true };
      }),
    getGoals: protectedProcedure
      .input(z.object({ year: z.number().int() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { analyticsGoals } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        return db.select().from(analyticsGoals)
          .where(and(eq(analyticsGoals.ownerId, ctx.user.id), eq(analyticsGoals.year, input.year)));
      }),
    sourceBreakdown: protectedProcedure
      .input(z.object({ year: z.number().int() }).optional())
      .query(async ({ input, ctx }) => {
      const { getDb } = await import('./db');
      const { leads } = await import('../drizzle/schema');
      const { eq, and, ne } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const rows = await db.select().from(leads).where(eq(leads.ownerId, ctx.user.id));
      const { venueTimezone } = await import('./conversionReport');
      const { dayKeyInTz, isRealEnquiry } = await import('../shared/conversion');
      const tz = await venueTimezone(ctx.user.id);
      const map: Record<string, number> = {};
      for (const lead of rows) {
        if (!isRealEnquiry(lead)) continue;
        if (input?.year != null && dayKeyInTz(lead.createdAt, tz).slice(0, 4) !== String(input.year)) continue;
        const src = lead.source ?? 'Unknown';
        map[src] = (map[src] ?? 0) + 1;
      }
      return Object.entries(map)
        .map(([source, count]) => ({ source, count }))
        .sort((a, b) => b.count - a.count);
    }),
  }),

  // ─── Express Book (public enquiry form with availability) ─────────────────
  expressBook: router({
    checkAvailability: publicProcedure
      .input(z.object({ date: z.string(), ownerId: z.number() }))
      .query(async ({ input }) => {
        // Same rules as every other clash check (server/availability.ts): the
        // NZ calendar day — not the UTC one — and live date holds count too.
        // Public, so only space names go back, never who booked them.
        const { findClashes, dayBoundsFromYmd, zonedYmd } = await import('./availability');
        const parsed = new Date(input.date);
        const ymd = /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : isNaN(parsed.getTime()) ? null : zonedYmd(parsed);
        if (!ymd) return { available: true, bookedSpaces: [] as string[] };
        const midday = new Date(dayBoundsFromYmd(ymd).start.getTime() + 12 * 3600_000);
        const sameDay = await findClashes(input.ownerId, { start: midday });
        const bookedSpaces = Array.from(new Set(sameDay.map(c => c.spaceName).filter((s): s is string => !!s)));
        return { available: sameDay.length === 0, bookedSpaces };
      }),
    submit: publicProcedure
      .input(z.object({
        ownerId: z.number(),
        firstName: z.string().min(1),
        lastName: z.string().optional(),
        email: z.string().email(),
        phone: z.string().optional(),
        eventType: z.string().min(1),
        eventDate: validDateString.refine((v) => v !== "", { message: "Please enter your event date" }),
        guestCount: z.number().int().positive(),
        spaceName: z.string().optional(),
        selectedPackageIds: z.array(z.number()).optional(),
        dietaryNotes: z.string().optional(),
        budget: z.string().optional(),
        notes: z.string().optional(),
        origin: z.string().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        // Anti-spam: 5 submissions / 10 min per (IP, ownerId), mirroring
        // leads.submit. This public mutation creates a lead AND emails the
        // owner, so it needs the same flood protection.
        {
          const { getRequestIp } = await import('./_core/rateLimit');
          const ip = getRequestIp((ctx as any)?.req);
          const key = `${ip}::${input.ownerId}`;
          const now = Date.now();
          const WINDOW_MS = 10 * 60 * 1000, MAX = 5;
          const g: any = globalThis as any;
          if (!g.__expressBookRate) g.__expressBookRate = new Map<string, { count: number; resetAt: number }>();
          const bucket: Map<string, { count: number; resetAt: number }> = g.__expressBookRate;
          if (bucket.size > 5000) { for (const [k, v] of bucket) if (v.resetAt < now) bucket.delete(k); }
          if (process.env.NODE_ENV !== 'test') {
            const entry = bucket.get(key);
            if (!entry || entry.resetAt < now) bucket.set(key, { count: 1, resetAt: now + WINDOW_MS });
            else { entry.count += 1; if (entry.count > MAX) throw new Error("Too many submissions from your connection just now — please try again in a few minutes, or email the venue directly and we'll pick it up from there."); }
          }
        }
        const { getDb } = await import('./db');
        const { leads } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [result] = await db.insert(leads).values({
          ownerId: input.ownerId,
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          phone: input.phone,
          eventType: input.eventType,
          eventDate: input.eventDate ? new Date(input.eventDate) : undefined,
          guestCount: input.guestCount,
          budget: input.budget,
          message: (input.dietaryNotes ? `Dietary: ${input.dietaryNotes}\n` : '') + (input.notes ?? ''),
          internalNotes: input.spaceName ? `Space preference: ${input.spaceName}` : undefined,
          status: 'new',
          source: 'express_book',
        }).returning({ id: leads.id });
        // Notify owner
        try {
          const { notifyOwner } = await import('./_core/notification');
          await notifyOwner({
            title: `New Express Book Request — ${input.firstName} ${input.lastName ?? ''}`,
            content: `${input.eventType} on ${input.eventDate} for ${input.guestCount} guests. Email: ${input.email}`,
          });
        } catch {}
        return { success: true, leadId: result.id };
      }),
  }),

  // ─── Date holds & clash checks (server/holds.ts, server/availability.ts) ───
  holds: router({
    // Everything that clashes with this lead's date + space (definite clashes
    // first, then same-day "possible" ones). For the drawer and hold dialog.
    clashesForLead: protectedProcedure
      .input(z.object({ leadId: z.number() }))
      .query(async ({ input, ctx }) => {
        const lead = await getLeadById(input.leadId, ctx.user.id);
        if (!lead?.eventDate) return [];
        const { findClashes } = await import('./availability');
        const { clashSpace } = await import('./holds');
        return findClashes(ctx.user.id, clashSpace(lead));
      }),
    // leadId → definite clashes, for the "Date clash" chips on the list.
    clashMap: protectedProcedure.query(async ({ ctx }) => {
      const { leadClashMap } = await import('./availability');
      return leadClashMap(ctx.user.id);
    }),
    place: protectedProcedure
      .input(z.object({
        leadId: z.number(),
        // NZ calendar date the hold runs until (inclusive), "YYYY-MM-DD".
        untilDate: z.string(),
        note: z.string().max(500).optional(),
        notifyClient: z.boolean().optional(),
        allowClash: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { placeHold } = await import('./holds');
        const r = await placeHold(ctx.user.id, { leadId: input.leadId, untilYmd: input.untilDate, note: input.note, notifyClient: input.notifyClient, allowClash: input.allowClash });
        return { holdUntil: r.holdUntil, email: r.email };
      }),
    extend: protectedProcedure
      .input(z.object({ leadId: z.number(), untilDate: z.string() }))
      .mutation(async ({ input, ctx }) => {
        const { extendHold } = await import('./holds');
        return extendHold(ctx.user.id, { leadId: input.leadId, untilYmd: input.untilDate });
      }),
    release: protectedProcedure
      .input(z.object({ leadId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { releaseHold } = await import('./holds');
        const r = await releaseHold(ctx.user.id, input.leadId, 'manual');
        return { released: r.released, status: r.status };
      }),
  }),

   // ─── Dashboard ─────────────────────────────────────────────────────────────
  dashboard: router({
    stats: protectedProcedure.query(async ({ ctx }) => {
      return getDashboardStats(ctx.user.id);
    }),
    // "Since you were last here": what changed since this user last loaded the
    // dashboard. Reads the stored lastSeenAt only — the bump is markSeen below,
    // so a visit always shows what happened since the PREVIOUS visit. Blocked
    // for staff by the dashboard.* read rule in _core/trpc.ts.
    sinceLastSeen: protectedProcedure.query(async ({ ctx }) => {
      const { sinceLastSeen } = await import("./sinceLastSeen");
      return sinceLastSeen(ctx.user.id);
    }),
    // Stamp "last visited" to now, throttled server-side so rapid reloads don't
    // keep moving the mark (which would empty the feed). Returns whether it
    // actually moved, for anyone who cares.
    markSeen: protectedProcedure.mutation(async ({ ctx }) => {
      const { markDashboardSeen } = await import("./sinceLastSeen");
      return markDashboardSeen(ctx.user.id);
    }),
    /** Overview "Needs you today": what to do now, ownerId-scoped. Staff are refused by the "dashboard." prefix rule. */
    needsAttention: protectedProcedure.query(async ({ ctx }) => {
      const { getNeedsAttention } = await import('./needsAttention');
      return getNeedsAttention(ctx.user.id);
    }),
    /** Overview "Today" and "Upcoming Events": today + the next 14 days, whichever month the calendar shows. */
    upcoming: protectedProcedure.query(async ({ ctx }) => {
      const { getUpcomingEvents } = await import('./needsAttention');
      return getUpcomingEvents(ctx.user.id);
    }),
  }),
  // ─── Availability by space ───────────────────────────────────────────────
  availability: router({
    // Per-space free/busy for a date (optional inclusive range). Reuses the
    // clash logic in server/availability.ts; scoped to the owner.
    forDate: protectedProcedure
      .input(z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }))
      .query(async ({ input, ctx }) => {
        const { availabilityForDate } = await import("./availability");
        return availabilityForDate(ctx.user.id, input.date, input.dateTo);
      }),
  }),
  // ─── Tasks ────────────────────────────────────────────────────────────────
  tasks: router({
    list: protectedProcedure
      .input(z.object({
        filter: z.enum(['all', 'mine', 'overdue', 'upcoming', 'completed']).optional(),
        // Only tasks about this enquiry and/or event (either match counts) —
        // the "Tasks" section on an enquiry or event.
        leadId: z.number().optional(),
        bookingId: z.number().optional(),
      }).optional())
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { tasks } = await import('../drizzle/schema');
        const { eq, and, lte, gte, desc } = await import('drizzle-orm');
        const { myTaskName } = await import('./taskLinks');
        const db = await getDb();
        if (!db) return [];
        const now = Date.now();
        const todayEnd = new Date(); todayEnd.setHours(23, 59, 59, 999);
        const { or } = await import('drizzle-orm');
        const about = [
          input?.leadId != null ? eq(tasks.linkedLeadId, input.leadId) : undefined,
          input?.bookingId != null ? eq(tasks.linkedBookingId, input.bookingId) : undefined,
        ].filter((c): c is NonNullable<typeof c> => !!c);
        let rows = await db.select().from(tasks)
          .where(and(eq(tasks.ownerId, ctx.user.id), about.length ? or(...about) : undefined))
          .orderBy(desc(tasks.createdAt));
        const filter = input?.filter ?? 'all';
        // Overdue from the day after it was due, as the rows say ("Due today"
        // all of its day): before the start of today in the venue's zone.
        let overdueBefore = now;
        if (filter === 'overdue' || filter === 'upcoming') {
          const { venueSettings } = await import('../drizzle/schema');
          const { taskOverdueBefore } = await import('@shared/taskFields');
          const [vs] = await db.select({ tz: venueSettings.timezone }).from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
          overdueBefore = taskOverdueBefore(vs?.tz, now);
        }
        if (filter === 'overdue') rows = rows.filter(t => !t.completed && t.dueDate && t.dueDate < overdueBefore);
        else if (filter === 'upcoming') rows = rows.filter(t => !t.completed && t.dueDate && t.dueDate >= overdueBefore);
        else if (filter === 'completed') rows = rows.filter(t => t.completed);
        else if (filter === 'mine') {
          // Open tasks assigned to the signed-in person (by name, as assignedTo
          // is a name): their own login name, or the team member's name on a
          // team link.
          const me = myTaskName(ctx);
          rows = rows.filter(t => !t.completed && !!me && (t.assignedTo ?? '').trim().toLowerCase() === me);
        }
        else rows = rows.filter(t => !t.completed);
        // Client names for the "open enquiry / event" links; null when the
        // linked record no longer exists, so the list doesn't link to nothing.
        const { leads, bookings } = await import('../drizzle/schema');
        const { inArray } = await import('drizzle-orm');
        const name = (r: { firstName: string | null; lastName: string | null }) => [r.firstName, r.lastName].filter(Boolean).join(' ').trim() || 'Client';
        const leadIds = Array.from(new Set(rows.map(t => t.linkedLeadId).filter((v): v is number => v != null)));
        const bookingIds = Array.from(new Set(rows.map(t => t.linkedBookingId).filter((v): v is number => v != null)));
        const leadNames = new Map(leadIds.length
          ? (await db.select({ id: leads.id, firstName: leads.firstName, lastName: leads.lastName }).from(leads)
              .where(and(eq(leads.ownerId, ctx.user.id), inArray(leads.id, leadIds)))).map(r => [r.id, name(r)] as const)
          : []);
        const bookingNames = new Map(bookingIds.length
          ? (await db.select({ id: bookings.id, firstName: bookings.firstName, lastName: bookings.lastName }).from(bookings)
              .where(and(eq(bookings.ownerId, ctx.user.id), inArray(bookings.id, bookingIds)))).map(r => [r.id, name(r)] as const)
          : []);
        return rows.map(t => ({
          ...t,
          leadName: t.linkedLeadId != null ? leadNames.get(t.linkedLeadId) ?? null : null,
          bookingName: t.linkedBookingId != null ? bookingNames.get(t.linkedBookingId) ?? null : null,
        }));
      }),
    create: protectedProcedure
      .input(z.object({
        title: z.string().min(1),
        description: z.string().optional(),
        dueDate: z.number().optional(),
        linkedLeadId: z.number().optional(),
        linkedBookingId: z.number().optional(),
        assignedTo: z.string().max(255).optional(),
        priority: z.enum(['low', 'normal', 'high']).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ lead: input.linkedLeadId, booking: input.linkedBookingId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { tasks } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const now = Date.now();
        const result = await db.insert(tasks).values({
          ownerId: ctx.user.id,
          title: input.title,
          description: input.description,
          dueDate: input.dueDate,
          linkedLeadId: input.linkedLeadId,
          linkedBookingId: input.linkedBookingId,
          assignedTo: input.assignedTo?.trim() || null,
          priority: input.priority ?? 'normal',
          completed: false,
          createdAt: now,
          updatedAt: now,
        });
        return { success: true, id: (result as any).insertId };
      }),
    // People a task can be assigned to, and who "mine" means for this login.
    assignees: protectedProcedure.query(async ({ ctx }) => {
      const { listAssignees } = await import('./taskLinks');
      return listAssignees(ctx);
    }),
    // Enquiries and events matching a client name / email, for the "Link to" picker.
    searchLinks: protectedProcedure
      .input(z.object({ q: z.string().max(100) }))
      .query(async ({ input, ctx }) => {
        const { searchLinkTargets } = await import('./taskLinks');
        return searchLinkTargets(ctx.user.id, input.q);
      }),
    complete: protectedProcedure
      .input(z.object({ id: z.number(), completed: z.boolean() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { tasks } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [before] = await db.select().from(tasks).where(and(eq(tasks.id, input.id), eq(tasks.ownerId, ctx.user.id))).limit(1);
        await db.update(tasks).set({
          completed: input.completed,
          completedAt: input.completed ? Date.now() : null,
          updatedAt: Date.now(),
        }).where(and(eq(tasks.id, input.id), eq(tasks.ownerId, ctx.user.id)));
        // A follow-up task and its enquiry's follow-up date go together.
        if (before && before.completed !== input.completed) {
          const { clearFollowUpDateForTask, restoreFollowUpDateForTask } = await import('./followUpTask');
          if (input.completed) await clearFollowUpDateForTask(before);
          else await restoreFollowUpDateForTask(before);
        }
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { tasks } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [gone] = await db.select().from(tasks).where(and(eq(tasks.id, input.id), eq(tasks.ownerId, ctx.user.id))).limit(1);
        await db.delete(tasks).where(and(eq(tasks.id, input.id), eq(tasks.ownerId, ctx.user.id)));
        if (gone && !gone.completed) {
          const { clearFollowUpDateForTask } = await import('./followUpTask');
          await clearFollowUpDateForTask(gone);
        }
        return { success: true };
      }),
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        title: z.string().optional(),
        description: z.string().optional(),
        dueDate: z.number().nullable().optional(),
        // low / normal / high. Older tasks can hold another word ("medium");
        // it's read as normal rather than refused, so the task stays editable.
        priority: z.string().max(20).transform(normaliseTaskPriority).optional(),
        linkedLeadId: z.number().nullable().optional(),
        linkedBookingId: z.number().nullable().optional(),
        assignedTo: z.string().max(255).nullable().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ lead: input.linkedLeadId, booking: input.linkedBookingId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { tasks } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...rest } = input;
        const [before] = await db.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.ownerId, ctx.user.id))).limit(1);
        if (!before) return { success: true };
        const set: Record<string, unknown> = { ...rest, updatedAt: Date.now() };
        if (rest.assignedTo !== undefined) set.assignedTo = rest.assignedTo?.trim() || null;
        // A follow-up task is its enquiry's follow-up date: it keeps a due
        // date (clearing it is ignored) and stays attached to that enquiry
        // (re-linking turns it into an ordinary task).
        const isFollowUp = before.source === 'follow_up' && !before.completed;
        if (isFollowUp && rest.dueDate === null) delete set.dueDate;
        const relinked = isFollowUp && rest.linkedLeadId !== undefined && rest.linkedLeadId !== before.linkedLeadId;
        if (relinked) set.source = null;
        await db.update(tasks).set(set).where(and(eq(tasks.id, id), eq(tasks.ownerId, ctx.user.id)));
        if (relinked) {
          const { clearFollowUpDateForTask } = await import('./followUpTask');
          await clearFollowUpDateForTask(before);
        }
        if (isFollowUp && !relinked && typeof rest.dueDate === 'number' && rest.dueDate !== before.dueDate) {
          const { moveFollowUpDateForTask } = await import('./followUpTask');
          await moveFollowUpDateForTask({ ...before, dueDate: rest.dueDate });
        }
        return { success: true };
      }),
  }),

  // ─── Taxes & Fees ──────────────────────────────────────────────────────────
  taxesFees: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { taxesFees } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(taxesFees).where(eq(taxesFees.ownerId, ctx.user.id));
    }),
    create: protectedProcedure
      .input(z.object({
        name: z.string().min(1),
        type: z.enum(['tax', 'fee']),
        rate: z.string(),
        rateType: z.enum(['percentage', 'flat']),
        appliesTo: z.enum(['all', 'food', 'beverage']),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { taxesFees } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const result = await db.insert(taxesFees).values({ ...input, ownerId: ctx.user.id, createdAt: Date.now() });
        return { success: true, id: (result as any).insertId };
      }),
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().optional(),
        type: z.enum(['tax', 'fee']).optional(),
        rate: z.string().optional(),
        rateType: z.enum(['percentage', 'flat']).optional(),
        appliesTo: z.enum(['all', 'food', 'beverage']).optional(),
        isActive: z.boolean().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { taxesFees } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...rest } = input;
        await db.update(taxesFees).set(rest).where(and(eq(taxesFees.id, id), eq(taxesFees.ownerId, ctx.user.id)));
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { taxesFees } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(taxesFees).where(and(eq(taxesFees.id, input.id), eq(taxesFees.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Menu Sections (Perfect Venue-style) ──────────────────────────────────
  menuSections: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { menuSections } = await import('../drizzle/schema');
      const { eq, asc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(menuSections).where(eq(menuSections.ownerId, ctx.user.id)).orderBy(asc(menuSections.sortOrder));
    }),
    create: protectedProcedure
      .input(z.object({ name: z.string(), salesCategory: z.string().optional(), hasSalesTax: z.boolean().optional(), hasAdminFee: z.boolean().optional(), hasGratuity: z.boolean().optional(), applyToMin: z.boolean().optional() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuSections } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(menuSections).values({ ...input, ownerId: ctx.user.id, hasSalesTax: input.hasSalesTax ?? true, hasAdminFee: input.hasAdminFee ?? true, hasGratuity: input.hasGratuity ?? true, applyToMin: input.applyToMin ?? true, createdAt: Date.now() });
        return { success: true };
      }),
    update: protectedProcedure
      .input(z.object({ id: z.number(), name: z.string().optional(), salesCategory: z.string().optional(), hasSalesTax: z.boolean().optional(), hasAdminFee: z.boolean().optional(), hasGratuity: z.boolean().optional(), applyToMin: z.boolean().optional() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuSections } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...rest } = input;
        await db.update(menuSections).set(rest).where(and(eq(menuSections.id, id), eq(menuSections.ownerId, ctx.user.id)));
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuSections, standaloneMenuItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(standaloneMenuItems).where(and(eq(standaloneMenuItems.sectionId, input.id), eq(standaloneMenuItems.ownerId, ctx.user.id)));
        await db.delete(menuSections).where(and(eq(menuSections.id, input.id), eq(menuSections.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),
  // ─── Standalone Menu Items ────────────────────────────────────────────────
  standaloneMenuItems: router({
    listBySection: protectedProcedure
      .input(z.object({ sectionId: z.number() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { standaloneMenuItems } = await import('../drizzle/schema');
        const { eq, and, asc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        return db.select().from(standaloneMenuItems).where(and(eq(standaloneMenuItems.sectionId, input.sectionId), eq(standaloneMenuItems.ownerId, ctx.user.id))).orderBy(asc(standaloneMenuItems.sortOrder));
      }),
    listAll: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { standaloneMenuItems } = await import('../drizzle/schema');
      const { eq, asc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(standaloneMenuItems).where(eq(standaloneMenuItems.ownerId, ctx.user.id)).orderBy(asc(standaloneMenuItems.sortOrder));
    }),
    create: protectedProcedure
      .input(z.object({ sectionId: z.number(), name: z.string(), description: z.string().optional(), pricePerPerson: z.string().optional(), priceFlat: z.string().optional(), pricingType: z.enum(['per_person','flat','per_hour']).optional(), imageUrl: z.string().optional(), hasSalesTax: z.boolean().optional(), hasAdminFee: z.boolean().optional(), hasGratuity: z.boolean().optional(), applyToMin: z.boolean().optional() }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ menuSection: input.sectionId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { standaloneMenuItems } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(standaloneMenuItems).values({ ...input, ownerId: ctx.user.id, pricingType: input.pricingType ?? 'per_person', hasSalesTax: input.hasSalesTax ?? false, hasAdminFee: input.hasAdminFee ?? true, hasGratuity: input.hasGratuity ?? true, applyToMin: input.applyToMin ?? true, createdAt: Date.now() });
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { standaloneMenuItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(standaloneMenuItems).where(and(eq(standaloneMenuItems.id, input.id), eq(standaloneMenuItems.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),
  // ─── Sales Categories ─────────────────────────────────────────────────────
  salesCategories: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { salesCategories } = await import('../drizzle/schema');
      const { eq, asc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(salesCategories).where(eq(salesCategories.ownerId, ctx.user.id)).orderBy(asc(salesCategories.sortOrder));
    }),
    create: protectedProcedure
      .input(z.object({ name: z.string() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { salesCategories } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(salesCategories).values({ name: input.name, ownerId: ctx.user.id, createdAt: Date.now() });
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { salesCategories } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(salesCategories).where(and(eq(salesCategories.id, input.id), eq(salesCategories.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),
  // ─── Quickstart Progress ──────────────────────────────────────────────────
  quickstart: router({
    // What a new venue still has to set up, worked out from its real data
    // (nothing to tick by hand). The Overview shows the steps until all done.
    setupStatus: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { venueSettings, eventSpaces, menuCategoryItems } = await import('../drizzle/schema');
      const { eq, count } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return null;
      const [vs] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
      const [{ n: spaces }] = await db.select({ n: count() }).from(eventSpaces).where(eq(eventSpaces.ownerId, ctx.user.id));
      const [{ n: menuItems }] = await db.select({ n: count() }).from(menuCategoryItems).where(eq(menuCategoryItems.ownerId, ctx.user.id));
      const name = (vs?.name ?? '').trim();
      return {
        venueDetails: !!name && !['my venue', 'your venue'].includes(name.toLowerCase()),
        spaces: Number(spaces) > 0,
        menu: Number(menuItems) > 0,
        email: !!(vs?.smtpHost && vs?.smtpUser),
        notifications: !!vs?.notificationEmail,
      };
    }),
    get: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { quickstartProgress } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return null;
      const rows = await db.select().from(quickstartProgress).where(eq(quickstartProgress.ownerId, ctx.user.id));
      return rows[0] ?? null;
    }),
    markStep: protectedProcedure
      .input(z.object({ step: z.enum(['venueDetails','contactForm','bankAccount','menu','spaces','taxesFees']), value: z.boolean() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { quickstartProgress } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const existing = await db.select().from(quickstartProgress).where(eq(quickstartProgress.ownerId, ctx.user.id));
        const update: Record<string, any> = { [input.step]: input.value, updatedAt: Date.now() };
        if (existing.length > 0) {
          await db.update(quickstartProgress).set(update).where(eq(quickstartProgress.ownerId, ctx.user.id));
        } else {
          await db.insert(quickstartProgress).values({ ownerId: ctx.user.id, venueDetails: false, contactForm: false, bankAccount: false, menu: false, spaces: false, taxesFees: false, updatedAt: Date.now(), [input.step]: input.value });
        }
        return { success: true };
      }),
  }),
  // ─── User Preferences (dashboard layout) ──────────────────────────────────
  userPreferences: router({
    get: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { userPreferences } = await import('../drizzle/schema');
      const { eq } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return null;
      const rows = await db.select().from(userPreferences).where(eq(userPreferences.ownerId, ctx.user.id));
      return rows[0] ?? null;
    }),
    save: protectedProcedure
      .input(z.object({
        widgetOrder: z.array(z.string()),
        hiddenWidgets: z.array(z.string()),
        widgetSizes: z.record(z.string(), z.enum(['half', 'full'])).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { userPreferences } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const layout = { widgetOrder: input.widgetOrder, hiddenWidgets: input.hiddenWidgets, widgetSizes: input.widgetSizes ?? {} };
        const existing = await db.select().from(userPreferences).where(eq(userPreferences.ownerId, ctx.user.id));
        if (existing.length > 0) {
          await db.update(userPreferences).set({ dashboardLayout: layout }).where(eq(userPreferences.ownerId, ctx.user.id));
        } else {
          await db.insert(userPreferences).values({ ownerId: ctx.user.id, dashboardLayout: layout });
        }
        return { success: true };
      }),
  }),

  // ── Runsheet Templates ────────────────────────────────────────────────────
  runsheetTemplates: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { runsheetTemplates } = await import('../drizzle/schema');
      const { eq, desc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(runsheetTemplates)
        .where(eq(runsheetTemplates.ownerId, ctx.user.id))
        .orderBy(desc(runsheetTemplates.createdAt));
    }),

    create: protectedProcedure
      .input(z.object({
        name: z.string().min(1).max(255),
        description: z.string().optional(),
        eventType: z.string().optional(),
        items: z.array(z.any()),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheetTemplates } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const now = Date.now();
        const [result] = await db.insert(runsheetTemplates).values({
          ownerId: ctx.user.id,
          name: input.name,
          description: input.description ?? null,
          eventType: input.eventType ?? null,
          items: input.items,
          createdAt: now,
          updatedAt: now,
        }).returning({ id: runsheetTemplates.id });
        return { id: result.id, success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { runsheetTemplates } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return { success: false };
        await db.delete(runsheetTemplates)
          .where(and(eq(runsheetTemplates.id, input.id), eq(runsheetTemplates.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Menu Catalog ─────────────────────────────────────────────────────────────
  menuCatalog: router({
    // ── Categories ──
    listCategories: protectedProcedure
      // pickable: only categories with at least one item still on the menu —
      // for pickers, so a category whose items were all retired doesn't show.
      .input(z.object({ type: z.enum(['food', 'drink', 'all']).optional(), pickable: z.boolean().optional() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuCategories, menuCategoryItems } = await import('../drizzle/schema');
        const { eq, and, asc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const conditions: any[] = [eq(menuCategories.ownerId, ctx.user.id)];
        if (input.type && input.type !== 'all') conditions.push(eq(menuCategories.type, input.type as any));
        const cats = await db.select().from(menuCategories).where(and(...conditions)).orderBy(asc(menuCategories.sortOrder), asc(menuCategories.createdAt));
        if (!input.pickable) return cats;
        const live = await db.selectDistinct({ categoryId: menuCategoryItems.categoryId }).from(menuCategoryItems)
          .where(and(eq(menuCategoryItems.ownerId, ctx.user.id), eq(menuCategoryItems.available, true)));
        const liveIds = new Set(live.map(r => r.categoryId));
        return cats.filter(c => liveIds.has(c.id));
      }),
    createCategory: protectedProcedure
      .input(z.object({
        name: z.string().min(1).max(255),
        type: z.enum(['food', 'drink']),
        description: z.string().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuCategories } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(menuCategories).values({
          ownerId: ctx.user.id,
          name: input.name,
          type: input.type,
          description: input.description ?? null,
          sortOrder: input.sortOrder ?? 0,
          createdAt: Date.now(),
        });
        const rows = await db.select().from(menuCategories)
          .where(eq(menuCategories.ownerId, ctx.user.id))
          .orderBy((t: any) => t.createdAt);
        return rows[rows.length - 1];
      }),
    updateCategory: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).max(255).optional(),
        type: z.enum(['food', 'drink']).optional(),
        description: z.string().nullable().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuCategories } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...rest } = input;
        await db.update(menuCategories).set(rest as any).where(and(eq(menuCategories.id, id), eq(menuCategories.ownerId, ctx.user.id)));
        return { success: true };
      }),
    deleteCategory: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuCategories, menuCategoryItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return { success: false };
        await db.delete(menuCategoryItems).where(and(eq(menuCategoryItems.categoryId, input.id), eq(menuCategoryItems.ownerId, ctx.user.id)));
        await db.delete(menuCategories).where(and(eq(menuCategories.id, input.id), eq(menuCategories.ownerId, ctx.user.id)));
        return { success: true };
      }),
    // ── Items ──
    listItems: protectedProcedure
      // availableOnly: hide retired items (pickers). Settings lists them all.
      .input(z.object({ categoryId: z.number().optional(), type: z.enum(['food', 'drink', 'all']).optional(), availableOnly: z.boolean().optional() }))
      .query(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuCategoryItems, menuCategories } = await import('../drizzle/schema');
        const { eq, and, asc, inArray } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        if (input.categoryId) {
          const rows = await db.select().from(menuCategoryItems)
            .where(and(eq(menuCategoryItems.categoryId, input.categoryId), eq(menuCategoryItems.ownerId, ctx.user.id)))
            .orderBy(asc(menuCategoryItems.sortOrder), asc(menuCategoryItems.createdAt));
          return input.availableOnly ? rows.filter(r => r.available) : rows;
        }
        if (input.type && input.type !== 'all') {
          const cats = await db.select({ id: menuCategories.id }).from(menuCategories)
            .where(and(eq(menuCategories.ownerId, ctx.user.id), eq(menuCategories.type, input.type as any)));
          if (!cats.length) return [];
          return db.select().from(menuCategoryItems)
            .where(and(inArray(menuCategoryItems.categoryId, cats.map((c: any) => c.id)), eq(menuCategoryItems.ownerId, ctx.user.id)))
            .orderBy(asc(menuCategoryItems.sortOrder));
        }
        return db.select().from(menuCategoryItems)
          .where(eq(menuCategoryItems.ownerId, ctx.user.id))
          .orderBy(asc(menuCategoryItems.sortOrder), asc(menuCategoryItems.createdAt));
      }),
    createItem: protectedProcedure
      .input(z.object({
        categoryId: z.number(),
        name: z.string().min(1).max(255),
        description: z.string().optional(),
        pricingType: z.enum(['per_person', 'per_item']).default('per_person'),
        price: z.number().min(0).default(0),
        unit: z.string().optional(),
        available: z.boolean().default(true),
        allergens: z.string().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ menuCategory: input.categoryId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { menuCategoryItems } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(menuCategoryItems).values({
          categoryId: input.categoryId,
          ownerId: ctx.user.id,
          name: input.name,
          description: input.description ?? null,
          pricingType: input.pricingType,
          price: Math.round((input.price ?? 0) * 100),
          unit: input.unit ?? 'person',
          available: input.available ?? true,
          allergens: input.allergens ?? null,
          sortOrder: input.sortOrder ?? 0,
          createdAt: Date.now(),
        });
        return { success: true };
      }),
    updateItem: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).max(255).optional(),
        description: z.string().nullable().optional(),
        pricingType: z.enum(['per_person', 'per_item']).optional(),
        price: z.number().min(0).optional(),
        unit: z.string().optional(),
        available: z.boolean().optional(),
        allergens: z.string().nullable().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuCategoryItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, price, ...rest } = input;
        const updateData: any = { ...rest };
        if (price !== undefined) updateData.price = Math.round(price * 100);
        await db.update(menuCategoryItems).set(updateData).where(and(eq(menuCategoryItems.id, id), eq(menuCategoryItems.ownerId, ctx.user.id)));
        return { success: true };
      }),
    deleteItem: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuCategoryItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return { success: false };
        await db.delete(menuCategoryItems).where(and(eq(menuCategoryItems.id, input.id), eq(menuCategoryItems.ownerId, ctx.user.id)));
        return { success: true };
      }),
    // Bulk delete catalogue items by id. Owner-scoped per row so a client
    // can't delete another tenant's items by guessing ids.
    bulkDeleteItems: protectedProcedure
      .input(z.object({ ids: z.array(z.number()).min(1).max(500) }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuCategoryItems } = await import('../drizzle/schema');
        const { inArray, and, eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Use .returning() so we can report the true affected count rather
        // than blindly trusting the requested id list (some ids may not
        // exist or may belong to another tenant).
        const deleted = await db.delete(menuCategoryItems)
          .where(and(inArray(menuCategoryItems.id, input.ids), eq(menuCategoryItems.ownerId, ctx.user.id)))
          .returning({ id: menuCategoryItems.id });
        return { success: true, count: deleted.length };
      }),
    // Bulk update catalogue items. Apply a partial patch (categoryId/price/
    // pricingType/allergens) to many items at once — used for "move to
    // category", "set price", "mark allergen" select-multiple actions.
    bulkUpdateItems: protectedProcedure
      .input(z.object({
        ids: z.array(z.number()).min(1).max(500),
        patch: z.object({
          categoryId: z.number().optional(),
          pricingType: z.enum(['per_person', 'per_item']).optional(),
          price: z.number().min(0).optional(),
          unit: z.string().optional(),
          allergens: z.string().nullable().optional(),
          available: z.boolean().optional(),
        }),
      }))
      .mutation(async ({ input, ctx }) => {
        const { getDb } = await import('./db');
        const { menuCategoryItems, menuCategories } = await import('../drizzle/schema');
        const { inArray, and, eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // If moving items to a different category, verify that target
        // category belongs to the same owner — prevents a malicious client
        // from re-pointing their items at another tenant's category id.
        if (input.patch.categoryId !== undefined) {
          const [target] = await db.select({ id: menuCategories.id })
            .from(menuCategories)
            .where(and(eq(menuCategories.id, input.patch.categoryId), eq(menuCategories.ownerId, ctx.user.id)))
            .limit(1);
          if (!target) throw new Error('Target category not found or not owned by you');
        }
        const updates: Record<string, unknown> = {};
        if (input.patch.categoryId !== undefined) updates.categoryId = input.patch.categoryId;
        if (input.patch.pricingType !== undefined) updates.pricingType = input.patch.pricingType;
        if (input.patch.price !== undefined) updates.price = Math.round(input.patch.price * 100);
        if (input.patch.unit !== undefined) updates.unit = input.patch.unit;
        if (input.patch.allergens !== undefined) updates.allergens = input.patch.allergens;
        if (input.patch.available !== undefined) updates.available = input.patch.available;
        if (Object.keys(updates).length === 0) return { success: true, count: 0 };
        // Return real affected count via .returning() so the UI can show
        // an accurate toast if some ids didn't match.
        const updated = await db.update(menuCategoryItems).set(updates)
          .where(and(inArray(menuCategoryItems.id, input.ids), eq(menuCategoryItems.ownerId, ctx.user.id)))
          .returning({ id: menuCategoryItems.id });
        return { success: true, count: updated.length };
      }),
    bulkCreateItems: protectedProcedure
      .input(z.array(z.object({
        categoryId: z.number(),
        name: z.string().min(1),
        description: z.string().optional(),
        pricingType: z.enum(['per_person', 'per_item']).default('per_person'),
        price: z.number().min(0).default(0),
        unit: z.string().optional(),
        allergens: z.string().optional(),
      })))
      .mutation(async ({ input, ctx }) => {
        const { assertAllOwned } = await import('./ownership');
        for (const categoryId of Array.from(new Set(input.map(i => i.categoryId)))) {
          await assertAllOwned({ menuCategory: categoryId }, ctx.user.id);
        }
        const { getDb } = await import('./db');
        const { menuCategoryItems } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const now = Date.now();
        const rows = input.map((item, i) => ({
          categoryId: item.categoryId,
          ownerId: ctx.user.id,
          name: item.name,
          description: item.description ?? null,
          pricingType: item.pricingType,
          price: Math.round((item.price ?? 0) * 100),
          unit: item.unit ?? 'person',
          available: true,
          allergens: item.allergens ?? null,
          sortOrder: i,
          createdAt: now + i,
        }));
        if (rows.length > 0) await db.insert(menuCategoryItems).values(rows);
        return { success: true, count: rows.length };
      }),
    // ── AI F&B Parse ──
    parseFnbText: protectedProcedure
      .input(z.object({
        text: z.string().min(1).max(10_000),
        eventType: z.string().optional(),
        guestCount: z.number().optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('ai:parseFnb', String(ctx.user.id), 30, 5 * 60_000);
        const { invokeLLM } = await import('./_core/llm');
        const guestHint = input.guestCount ? ` The event has ${input.guestCount} guests.` : '';
        const typeHint = input.eventType ? ` Event type: ${input.eventType}.` : '';
        const prompt = `You are a professional venue event coordinator. Parse the following catering brief or menu notes and extract ALL food and beverage items into a structured list.${typeHint}${guestHint}\n\nReturn a JSON object with a single key "fnbItems" containing an array of items. Each item must have:\n- "section": either "foh" (front of house/service) or "kitchen" (kitchen prep)\n- "course": one of exactly: Canapes, Entree, Main, Dessert, Cheese, Late Night Snack, Breakfast, Morning Tea, Lunch, Afternoon Tea, Drinks, Other\n- "dishName": the name of the dish or item\n- "description": brief description if available (can be empty string)\n- "qty": quantity/portions as integer (use guest count if mentioned, else 1)\n- "dietary": dietary notes e.g. "V, GF" (can be empty string)\n- "serviceTime": time in HH:MM 24h format if mentioned (can be empty string)\n- "prepNotes": any kitchen prep notes (can be empty string)\n- "price": numeric price as a number (no $ sign), or 0 if no price is mentioned\n- "pricingType": either "per_person" or "per_item" — use "per_item" when the price is per bottle, glass, cocktail, drink, piece, each, or any single-serve unit (drinks/wines/beers/cocktails are almost always per_item); use "per_person" only when explicitly priced per person/pp/per head, or for shared platters/grazing/buffet/canape packages\n- "unit": the single-word unit such as "bottle", "glass", "piece", "each", "person" — pick the closest one mentioned, or "person" / "piece" as a sensible default\n\nRules:\n- Group items by course logically (canapes before entree, etc.)\n- If a dish has multiple dietary variants (e.g. "beef and a vegetarian option"), create separate rows\n- Infer course from context (e.g. "on arrival" = Canapes, "sit down" = Entree/Main)\n- For drinks, use course = "Drinks"\n- Do NOT create menu items for service/bar TIMINGS or milestones — phrases like "welcome drinks", "arrival drinks", "drinks on arrival", "last drinks", "last call", "bar opens", "bar closes" are timeline/service moments, NOT dishes or beverages to list; skip them entirely\n- If quantities are "per person" and guest count is known, multiply\n- ALWAYS extract the price as a number when one is present in the text, even if the price appears in the description, after a dash, or alongside the name (e.g. "$80 per bottle" → price 80)\n\nText to parse:\n${input.text}\n\nReturn ONLY valid JSON.`;
        const response = await invokeLLM({
          messages: [
            { role: 'system', content: 'You are a helpful assistant that outputs valid JSON only.' },
            { role: 'user', content: prompt },
          ],
          response_format: { type: 'json_object' } as any,
        });
        const rawContent = response.choices?.[0]?.message?.content ?? '{}';
        const raw = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent);
        try {
          const parsed = JSON.parse(raw);
          const items = Array.isArray(parsed.fnbItems) ? parsed.fnbItems : (Array.isArray(parsed) ? parsed : []);
          return { fnbItems: fitFnbItems(items.slice(0, 80)), success: true };
        } catch {
          return { fnbItems: [], success: false, error: 'Failed to parse AI response' };
        }
      }),
    // ── AI Runsheet Parse ──
    parseRunsheetText: protectedProcedure
      .input(z.object({ text: z.string().min(1).max(10_000), eventType: z.string().optional() }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('ai:parseRunsheet', String(ctx.user.id), 30, 5 * 60_000);
        const { invokeLLM } = await import('./_core/llm');
        const prompt = `You are a venue event coordinator assistant. Parse the following text and extract ALL available event information into structured sections.

Return a JSON object with any of these sections that have data in the text:
- "eventDetails": an object with any of: eventDate (ISO date YYYY-MM-DD), guestCount (integer), eventType (string e.g. "Wedding", "Corporate"), contactName (string), contactEmail (string), contactPhone (string), spaceName (string), venueSetup (string describing room/table layout)
- "dietaries": array of { name (string), count (integer), notes (string, optional), names (array of strings, optional) }\n  - "name" is the REQUIREMENT ITSELF, never a person: "Vegetarian", "Gluten free", "No seafood", "Allergic to nuts"\n  - "names" holds the GUESTS who have it: ["Anne Douglas", "Chris Boggs"]. Put a person's name here and nowhere else.\n  - GROUP guests who share a requirement into ONE entry, with count = how many guests are named.\n    So "Anne - gluten free / Tom - gluten free" is ONE entry {name:"Gluten free", count:2, names:["Anne","Tom"]}, not two.\n  - Do NOT merge requirements that are merely similar. "No pork" and "No pork or beef" stay separate entries.
- "fnbItems": array of { course (one of: Canapes, Entree, Main, Dessert, Cheese, Late Night Snack, Breakfast, Morning Tea, Lunch, Afternoon Tea, Drinks, Other), dishName (string), qty (integer), serviceTime (HH:MM 24h, optional), dietary (string, optional) }
- "timelineItems": array of { time (HH:MM 24h format), duration (integer minutes), title (string), description (string, optional), category (one of: setup, guest, food, beverage, speech, entertainment, packdown, other) }

Rules:
- Only include sections for data actually present in the text
- Use duration 0 unless the text states how long something takes; estimate times from context if missing
- For dietary counts, use the number mentioned or 1 if unspecified
- Event type context: ${input.eventType ?? 'general event'}

Text to parse:
${input.text}

Return ONLY valid JSON. Example structure:
{"eventDetails":{"eventDate":"2026-06-15","guestCount":80,"eventType":"Wedding","contactName":"Jane Smith"},"dietaries":[{"name":"Vegetarian","count":2,"names":["Jane Smith","Tom Ellis"],"notes":"one also vegan"},{"name":"Allergic to shellfish","count":1,"names":["Anne Douglas"]}],"fnbItems":[{"course":"Canapes","dishName":"Smoked salmon blini","qty":80,"serviceTime":"17:00"}],"timelineItems":[{"time":"16:00","duration":0,"title":"Venue setup","category":"setup"}]}`;
        const response = await invokeLLM({
          messages: [
            { role: 'system', content: 'You are a helpful assistant that outputs valid JSON only.' },
            { role: 'user', content: prompt },
          ],
          response_format: { type: 'json_object' } as any,
        });
        const rawContent = response.choices?.[0]?.message?.content ?? '{}';
        const raw = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent);
        try {
          const parsed = JSON.parse(raw);
          // A time written into the title ("5.15pm - Final checks") wins over
          // whatever the model guessed — NZ dot-format times are routinely
          // missed, leaving items on default sequential times.
          const { healTimelineTitles } = await import('./timeText');
          if (Array.isArray(parsed)) return { timelineItems: healTimelineTitles(parsed), fnbItems: [], dietaries: [], eventDetails: null, success: true };
          if (parsed.items || parsed.timeline) return { timelineItems: healTimelineTitles((parsed.items ?? parsed.timeline ?? []).slice(0, 60)), fnbItems: [], dietaries: [], eventDetails: null, success: true };
          return {
            eventDetails: parsed.eventDetails ?? null,
            dietaries: Array.isArray(parsed.dietaries) ? parsed.dietaries : [],
            fnbItems: fitFnbItems(Array.isArray(parsed.fnbItems) ? parsed.fnbItems.slice(0, 60) : []),
            timelineItems: Array.isArray(parsed.timelineItems) ? healTimelineTitles(parsed.timelineItems.slice(0, 60)) : [],
            success: true,
          };
        } catch {
          return { timelineItems: [], fnbItems: [], dietaries: [], eventDetails: null, success: false, error: 'Failed to parse response' };
        }
      }),
    // ── AI Checklist Parse ──
    parseChecklistText: protectedProcedure
      .input(z.object({ text: z.string().min(1).max(10_000) }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('ai:parseChecklist', String(ctx.user.id), 30, 5 * 60_000);
        const { invokeLLM } = await import('./_core/llm');
        const prompt = `You are a venue operations assistant. Convert the following pasted text (a to-do list, brief, email or notes) into a structured staff CHECKLIST.

Return a JSON object:
{
  "name": short checklist title (e.g. "Bar Opening Checklist"),
  "category": one of: general, bar, restaurant, kitchen, opening, closing, cleaning,
  "items": array of { "text": short imperative task (max ~120 chars), "note": optional clarifying detail or "" }
}

Rules:
- One row per discrete task. Split combined tasks ("wipe tables and chairs" → 2 items) only when clearly separate.
- Strip bullet characters, numbering, and emojis from the start of each task.
- Pick the most specific category from the list (default "general").
- Infer a sensible short name from the content if no title is given.
- Keep tasks in the original order.
- Max 80 items.

Text to parse:
${input.text}

Return ONLY valid JSON.`;
        const response = await invokeLLM({
          messages: [
            { role: 'system', content: 'You are a helpful assistant that outputs valid JSON only.' },
            { role: 'user', content: prompt },
          ],
          response_format: { type: 'json_object' } as any,
        });
        const rawContent = response.choices?.[0]?.message?.content ?? '{}';
        const raw = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent);
        try {
          const parsed = JSON.parse(raw);
          const items = Array.isArray(parsed.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
          const allowed = new Set(['general','bar','restaurant','kitchen','opening','closing','cleaning']);
          const cat = typeof parsed.category === 'string' && allowed.has(parsed.category) ? parsed.category : 'general';
          return {
            name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 120) : 'Pasted Checklist',
            category: cat,
            items: items.slice(0, 80).map((it: any) => ({
              text: String(it.text ?? it.title ?? '').trim().slice(0, 200),
              note: String(it.note ?? it.description ?? '').trim().slice(0, 400),
            })).filter((it: any) => it.text),
            success: true,
          };
        } catch {
          return { name: '', category: 'general', items: [], success: false, error: 'Failed to parse AI response' };
        }
      }),
  }),


  // ─── Contracts ───────────────────────────────────────────────────────────────
  contracts: router({
    list: protectedProcedure
      .input(z.object({ bookingId: z.number().optional(), leadId: z.number().optional() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { contracts } = await import('../drizzle/schema');
        const { eq, and, desc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const conditions: any[] = [eq(contracts.ownerId, ctx.user.id)];
        if (input.bookingId) conditions.push(eq(contracts.bookingId, input.bookingId));
        else if (input.leadId) conditions.push(eq(contracts.leadId, input.leadId));
        return db.select().from(contracts).where(and(...conditions)).orderBy(desc(contracts.createdAt));
      }),
    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { contracts } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const rows = await db.select().from(contracts).where(and(eq(contracts.id, input.id), eq(contracts.ownerId, ctx.user.id))).limit(1);
        if (!rows[0]) throw new TRPCError({ code: 'NOT_FOUND', message: 'Not found' });
        return rows[0];
      }),
    getByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('contract:getByToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { contracts } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const rows = await db.select().from(contracts).where(eq(contracts.token, input.token)).limit(1);
        if (!rows[0]) throw new TRPCError({ code: 'NOT_FOUND', message: 'Not found' });
        return rows[0];
      }),
    create: protectedProcedure
      .input(z.object({
        title: z.string(),
        body: z.string(),
        bookingId: z.number().optional(),
        leadId: z.number().optional(),
        clientName: z.string().optional(),
        clientEmail: z.string().optional(),
        expiresAt: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ booking: input.bookingId, lead: input.leadId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { contracts } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { nanoid: nid } = await import('nanoid');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const token = nid(32);
        const now = Date.now();
        await db.insert(contracts).values({
          ownerId: ctx.user.id,
          bookingId: input.bookingId ?? null,
          leadId: input.leadId ?? null,
          title: input.title,
          body: input.body,
          status: 'draft',
          clientName: input.clientName ?? null,
          clientEmail: input.clientEmail ?? null,
          expiresAt: input.expiresAt ?? null,
          token,
          createdAt: now,
          updatedAt: now,
        });
        const rows = await db.select().from(contracts).where(and(eq(contracts.ownerId, ctx.user.id), eq(contracts.token, token))).limit(1);
        return rows[0];
      }),
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        title: z.string().optional(),
        body: z.string().optional(),
        status: z.enum(['draft','sent','signed','declined','expired']).optional(),
        clientName: z.string().optional(),
        clientEmail: z.string().optional(),
        expiresAt: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { contracts } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const updates: any = { updatedAt: Date.now() };
        if (input.title !== undefined) updates.title = input.title;
        if (input.body !== undefined) updates.body = input.body;
        if (input.status !== undefined) updates.status = input.status;
        if (input.clientName !== undefined) updates.clientName = input.clientName;
        if (input.clientEmail !== undefined) updates.clientEmail = input.clientEmail;
        if (input.expiresAt !== undefined) updates.expiresAt = input.expiresAt;
        await db.update(contracts).set(updates).where(and(eq(contracts.id, input.id), eq(contracts.ownerId, ctx.user.id)));
        return { success: true };
      }),
    send: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { contracts } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [contract] = await db.select().from(contracts).where(and(eq(contracts.id, input.id), eq(contracts.ownerId, ctx.user.id))).limit(1);
        if (!contract) throw new TRPCError({ code: 'NOT_FOUND', message: 'Contract not found' });
        if (contract.status === 'signed') throw new TRPCError({ code: 'BAD_REQUEST', message: 'This contract is already signed.' });
        const { ensureSigningPortal, emailPortalLink, portalUrl, isContractExpired } = await import('./clientPortal');
        if (isContractExpired(contract)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This contract has passed its expiry date. Update the expiry before sending it.' });
        // The client signs inside their event's portal link — make sure there
        // is one with signing switched on, then email it if SMTP is set up.
        const token = await ensureSigningPortal(ctx.user.id, contract);
        const now = Date.now();
        await db.update(contracts).set({ status: 'sent', sentAt: contract.sentAt ?? now, updatedAt: now }).where(and(eq(contracts.id, input.id), eq(contracts.ownerId, ctx.user.id)));
        let to = contract.clientEmail;
        if (!to && contract.bookingId) {
          const { bookings } = await import('../drizzle/schema');
          const [b] = await db.select({ email: bookings.email }).from(bookings).where(and(eq(bookings.id, contract.bookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
          to = b?.email ?? null;
        }
        const outcome = await emailPortalLink(ctx.user.id, { to, clientName: contract.clientName, token, contractTitle: contract.title });
        return { success: true, link: portalUrl(token), ...outcome };
      }),
    sign: publicProcedure
      .input(z.object({ token: z.string(), signerName: z.string(), signatureData: z.string(), signerIp: z.string().optional() }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('contract:sign', getRequestIp(ctx.req), 20, 5 * 60_000);
        const { getDb } = await import('./db');
        const { contracts } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [contract] = await db.select().from(contracts).where(eq(contracts.token, input.token)).limit(1);
        if (!contract) throw new TRPCError({ code: 'NOT_FOUND', message: 'Contract not found' });
        // Fails loudly when nothing was signed (it used to report success
        // after updating zero rows). The IP is the SERVER-observed one.
        const { signContract } = await import('./clientPortal');
        return signContract({ contract, signerName: input.signerName, signerIp: getRequestIp(ctx.req) });
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { contracts } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(contracts).where(and(eq(contracts.id, input.id), eq(contracts.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Event Budgets ──────────────────────────────────────────────────────────
  budgets: router({
    list: protectedProcedure
      .input(z.object({ bookingId: z.number().optional(), leadId: z.number().optional() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { eventBudgets } = await import('../drizzle/schema');
        const { eq, and, asc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const conditions: any[] = [eq(eventBudgets.ownerId, ctx.user.id)];
        if (input.bookingId) conditions.push(eq(eventBudgets.bookingId, input.bookingId));
        else if (input.leadId) conditions.push(eq(eventBudgets.leadId, input.leadId));
        return db.select().from(eventBudgets).where(and(...conditions)).orderBy(asc(eventBudgets.sortOrder), asc(eventBudgets.createdAt));
      }),
    create: protectedProcedure
      .input(z.object({
        name: z.string(),
        category: z.string().default('other'),
        type: z.enum(['income','expense']).default('expense'),
        estimatedAmount: z.number().default(0),
        actualAmount: z.number().optional(),
        notes: z.string().optional(),
        bookingId: z.number().optional(),
        leadId: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ booking: input.bookingId, lead: input.leadId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { eventBudgets } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(eventBudgets).values({
          ownerId: ctx.user.id,
          bookingId: input.bookingId ?? null,
          leadId: input.leadId ?? null,
          name: input.name,
          category: input.category,
          type: input.type,
          estimatedAmount: input.estimatedAmount,
          actualAmount: input.actualAmount ?? 0,
          notes: input.notes ?? null,
          isPaid: false,
          sortOrder: 0,
          createdAt: Date.now(),
        });
        return { success: true };
      }),
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().optional(),
        category: z.string().optional(),
        type: z.enum(['income','expense']).optional(),
        estimatedAmount: z.number().optional(),
        actualAmount: z.number().optional(),
        notes: z.string().optional(),
        isPaid: z.boolean().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { eventBudgets } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const updates: any = {};
        if (input.name !== undefined) updates.name = input.name;
        if (input.category !== undefined) updates.category = input.category;
        if (input.type !== undefined) updates.type = input.type;
        if (input.estimatedAmount !== undefined) updates.estimatedAmount = input.estimatedAmount;
        if (input.actualAmount !== undefined) updates.actualAmount = input.actualAmount;
        if (input.notes !== undefined) updates.notes = input.notes;
        if (input.isPaid !== undefined) updates.isPaid = input.isPaid;
        if (Object.keys(updates).length > 0) {
          await db.update(eventBudgets).set(updates).where(and(eq(eventBudgets.id, input.id), eq(eventBudgets.ownerId, ctx.user.id)));
        }
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { eventBudgets } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(eventBudgets).where(and(eq(eventBudgets.id, input.id), eq(eventBudgets.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Equipment ──────────────────────────────────────────────────────────────
  equipment: router({
    listCatalog: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { equipment } = await import('../drizzle/schema');
      const { eq, asc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(equipment).where(eq(equipment.ownerId, ctx.user.id)).orderBy(asc(equipment.category), asc(equipment.name));
    }),
    createCatalog: protectedProcedure
      .input(z.object({ name: z.string(), category: z.string().default('other'), description: z.string().optional(), quantity: z.number().default(1), unit: z.string().default('item'), notes: z.string().optional() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { equipment } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(equipment).values({ ownerId: ctx.user.id, name: input.name, category: input.category, description: input.description ?? null, quantity: input.quantity, unit: input.unit, notes: input.notes ?? null, createdAt: Date.now() });
        return { success: true };
      }),
    deleteCatalog: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { equipment } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(equipment).where(and(eq(equipment.id, input.id), eq(equipment.ownerId, ctx.user.id)));
        return { success: true };
      }),
    listEvent: protectedProcedure
      .input(z.object({ bookingId: z.number().optional(), leadId: z.number().optional() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { eventEquipment } = await import('../drizzle/schema');
        const { eq, and, asc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const conditions: any[] = [eq(eventEquipment.ownerId, ctx.user.id)];
        if (input.bookingId) conditions.push(eq(eventEquipment.bookingId, input.bookingId));
        else if (input.leadId) conditions.push(eq(eventEquipment.leadId, input.leadId));
        return db.select().from(eventEquipment).where(and(...conditions)).orderBy(asc(eventEquipment.sortOrder), asc(eventEquipment.createdAt));
      }),
    addToEvent: protectedProcedure
      .input(z.object({ name: z.string(), category: z.string().default('other'), quantity: z.number().default(1), notes: z.string().optional(), providedBy: z.enum(['venue','client']).default('venue'), bookingId: z.number().optional(), leadId: z.number().optional(), equipmentId: z.number().optional() }))
      .mutation(async ({ ctx, input }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ booking: input.bookingId, lead: input.leadId, equipment: input.equipmentId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { eventEquipment } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(eventEquipment).values({ ownerId: ctx.user.id, bookingId: input.bookingId ?? null, leadId: input.leadId ?? null, equipmentId: input.equipmentId ?? null, name: input.name, category: input.category, quantity: input.quantity, notes: input.notes ?? null, providedBy: input.providedBy, status: 'needed', sortOrder: 0, createdAt: Date.now() });
        return { success: true };
      }),
    updateEvent: protectedProcedure
      .input(z.object({ id: z.number(), name: z.string().optional(), quantity: z.number().optional(), notes: z.string().optional(), providedBy: z.enum(['venue','client']).optional(), status: z.enum(['needed','confirmed','delivered','returned']).optional() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { eventEquipment } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const updates: any = {};
        if (input.name !== undefined) updates.name = input.name;
        if (input.quantity !== undefined) updates.quantity = input.quantity;
        if (input.notes !== undefined) updates.notes = input.notes;
        if (input.status !== undefined) updates.status = input.status;
        if (input.providedBy !== undefined) updates.providedBy = input.providedBy;
        if (Object.keys(updates).length > 0) {
          await db.update(eventEquipment).set(updates).where(and(eq(eventEquipment.id, input.id), eq(eventEquipment.ownerId, ctx.user.id)));
        }
        return { success: true };
      }),
    deleteEvent: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { eventEquipment } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(eventEquipment).where(and(eq(eventEquipment.id, input.id), eq(eventEquipment.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Communications ──────────────────────────────────────────────────────────
  comms: router({
    list: protectedProcedure
      .input(z.object({ bookingId: z.number().optional(), leadId: z.number().optional() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { communications } = await import('../drizzle/schema');
        const { eq, and, desc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const conditions: any[] = [eq(communications.ownerId, ctx.user.id)];
        if (input.bookingId) conditions.push(eq(communications.bookingId, input.bookingId));
        else if (input.leadId) conditions.push(eq(communications.leadId, input.leadId));
        return db.select().from(communications).where(and(...conditions)).orderBy(desc(communications.createdAt));
      }),
    create: protectedProcedure
      .input(z.object({
        type: z.enum(['note','email','call','sms','meeting']).default('note'),
        subject: z.string().optional(),
        body: z.string(),
        direction: z.enum(['inbound','outbound','internal']).default('internal'),
        contactName: z.string().optional(),
        contactEmail: z.string().optional(),
        bookingId: z.number().optional(),
        leadId: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ booking: input.bookingId, lead: input.leadId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { communications } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.insert(communications).values({
          ownerId: ctx.user.id,
          bookingId: input.bookingId ?? null,
          leadId: input.leadId ?? null,
          type: input.type,
          subject: input.subject ?? null,
          body: input.body,
          direction: input.direction,
          contactName: input.contactName ?? null,
          contactEmail: input.contactEmail ?? null,
          createdAt: Date.now(),
        });
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { communications } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(communications).where(and(eq(communications.id, input.id), eq(communications.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Seating Charts ──────────────────────────────────────────────────────────
  seating: router({
    get: protectedProcedure
      .input(z.object({ bookingId: z.number().optional(), leadId: z.number().optional() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { seatingCharts } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const conditions: any[] = [eq(seatingCharts.ownerId, ctx.user.id)];
        if (input.bookingId) conditions.push(eq(seatingCharts.bookingId, input.bookingId));
        else if (input.leadId) conditions.push(eq(seatingCharts.leadId, input.leadId));
        const rows = await db.select().from(seatingCharts).where(and(...conditions)).limit(1);
        return rows[0] ?? null;
      }),
    save: protectedProcedure
      .input(z.object({
        bookingId: z.number().optional(),
        leadId: z.number().optional(),
        canvasData: z.string(),
        guestCount: z.number().default(0),
        name: z.string().default('Seating Chart'),
      }))
      .mutation(async ({ ctx, input }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ booking: input.bookingId, lead: input.leadId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { seatingCharts } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const now = Date.now();
        const conditions: any[] = [eq(seatingCharts.ownerId, ctx.user.id)];
        if (input.bookingId) conditions.push(eq(seatingCharts.bookingId, input.bookingId));
        else if (input.leadId) conditions.push(eq(seatingCharts.leadId, input.leadId));
        const existing = await db.select().from(seatingCharts).where(and(...conditions)).limit(1);
        if (existing[0]) {
          await db.update(seatingCharts).set({ canvasData: input.canvasData, guestCount: input.guestCount, name: input.name, updatedAt: now }).where(and(eq(seatingCharts.id, existing[0].id), eq(seatingCharts.ownerId, ctx.user.id)));
        } else {
          await db.insert(seatingCharts).values({ ownerId: ctx.user.id, bookingId: input.bookingId ?? null, leadId: input.leadId ?? null, name: input.name, canvasData: input.canvasData, guestCount: input.guestCount, createdAt: now, updatedAt: now });
        }
        return { success: true };
      }),
  }),

  // ─── Client Portal ───────────────────────────────────────────────────────────
  portal: router({
    create: protectedProcedure
      .input(z.object({
        bookingId: z.number().optional(),
        leadId: z.number().optional(),
        clientName: z.string().optional(),
        clientEmail: z.string().optional(),
        permissions: z.object({
          viewProposal: z.boolean().default(true),
          viewRunsheet: z.boolean().default(false),
          // "View Payments" on the link form: the payments & balance section.
          viewBudget: z.boolean().default(true),
          approveProposal: z.boolean().default(true),
          signContract: z.boolean().default(false),
        }).default({ viewProposal: true, viewRunsheet: false, viewBudget: true, approveProposal: true, signContract: false }),
        expiresAt: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { clientPortalTokens, bookings, leads } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { nanoid: nid } = await import('nanoid');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Verify the booking/lead actually belongs to this owner BEFORE
        // minting a public portal token for it — otherwise a user could
        // create a token that exposes another tenant's booking/lead data.
        if (input.bookingId) {
          const [b] = await db.select({ id: bookings.id }).from(bookings)
            .where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
          if (!b) throw new Error('Booking not found');
        }
        if (input.leadId) {
          const [l] = await db.select({ id: leads.id }).from(leads)
            .where(and(eq(leads.id, input.leadId), eq(leads.ownerId, ctx.user.id))).limit(1);
          if (!l) throw new Error('Lead not found');
        }
        const token = nid(32);
        const now = Date.now();
        await db.insert(clientPortalTokens).values({
          ownerId: ctx.user.id,
          bookingId: input.bookingId ?? null,
          leadId: input.leadId ?? null,
          token,
          clientName: input.clientName ?? null,
          clientEmail: input.clientEmail ?? null,
          permissions: JSON.stringify(input.permissions),
          expiresAt: input.expiresAt ?? null,
          createdAt: now,
        });
        return { token };
      }),
    list: protectedProcedure
      .input(z.object({ bookingId: z.number().optional(), leadId: z.number().optional() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { clientPortalTokens } = await import('../drizzle/schema');
        const { eq, and, desc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const conditions: any[] = [eq(clientPortalTokens.ownerId, ctx.user.id)];
        if (input.bookingId) conditions.push(eq(clientPortalTokens.bookingId, input.bookingId));
        else if (input.leadId) conditions.push(eq(clientPortalTokens.leadId, input.leadId));
        return db.select().from(clientPortalTokens).where(and(...conditions)).orderBy(desc(clientPortalTokens.createdAt));
      }),
    getByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('clientPortal:getByToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { clientPortalTokens, bookings, leads, proposals, payments, venueSettings } = await import('../drizzle/schema');
        const { eq, and, ne, desc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const rows = await db.select().from(clientPortalTokens).where(eq(clientPortalTokens.token, input.token)).limit(1);
        const row = rows[0];
        // Throw NOT_FOUND so the client gets a 404 (not a 500). tRPC/react-query
        // does not retry 4xx responses, so the "Link Not Found" card shows
        // immediately instead of after several silent retries.
        if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Portal link not found or expired' });
        // Enforce expiry. expiresAt may come back as a Date (timestamp column)
        // or a number depending on the driver — normalise before comparing.
        if (row.expiresAt) {
          const expiresMs = (row.expiresAt as unknown) instanceof Date ? (row.expiresAt as unknown as Date).getTime() : Number(row.expiresAt);
          if (Number.isFinite(expiresMs) && expiresMs < Date.now()) {
            throw new TRPCError({ code: 'NOT_FOUND', message: 'Portal link not found or expired' });
          }
        }
        // Update last accessed
        await db.update(clientPortalTokens).set({ lastAccessedAt: Date.now() }).where(eq(clientPortalTokens.token, input.token));
        const { parsePermissions, portalContracts } = await import('./clientPortal');
        const permissions = parsePermissions(row.permissions);
        let booking = null, lead = null, proposal = null;
        if (row.bookingId) {
          const br = await db.select().from(bookings).where(and(eq(bookings.id, row.bookingId), eq(bookings.ownerId, row.ownerId))).limit(1);
          booking = br[0] ?? null;
        }
        // Links made from an event carry only the booking — find the enquiry
        // through it, or the proposal never shows.
        const leadId = row.leadId ?? booking?.leadId ?? null;
        if (leadId) {
          const lr = await db.select().from(leads).where(and(eq(leads.id, leadId), eq(leads.ownerId, row.ownerId))).limit(1);
          lead = lr[0] ?? null;
        }
        if (permissions.viewProposal && leadId) {
          // The most recent proposal the client has been sent (never a draft).
          const pr = await db.select().from(proposals)
            .where(and(eq(proposals.leadId, leadId), eq(proposals.ownerId, row.ownerId), ne(proposals.status, 'draft')))
            .orderBy(desc(proposals.createdAt), desc(proposals.id)).limit(1);
          proposal = pr[0] ?? null;
        }
        // Brand Pack + contact fields so the portal can wear the venue's
        // branding (same fields the wedding-checklist public link already uses —
        // none are secret). A stranger with a stolen token sees only branding.
        const [venueRow] = await db.select({
          name: venueSettings.name, logoUrl: venueSettings.logoUrl,
          primaryColor: venueSettings.primaryColor, brandAccentColor: venueSettings.brandAccentColor,
          brandFontKey: venueSettings.brandFontKey, themeKey: venueSettings.themeKey,
          tagline: venueSettings.tagline, phone: venueSettings.phone,
          email: venueSettings.email, website: venueSettings.website,
          address: venueSettings.address, city: venueSettings.city,
        }).from(venueSettings).where(eq(venueSettings.ownerId, row.ownerId)).limit(1);
        const contractList = permissions.signContract ? await portalContracts({ ownerId: row.ownerId, bookingId: row.bookingId, leadId: row.bookingId ? null : leadId }) : [];
        // Payments the venue has recorded against this booking, so the client
        // can see which deposits/payments have landed and what's still owing —
        // the whole point being "did they get my deposit?". Only meaningful once
        // there's a confirmed booking (payments hang off a booking), and only
        // the client's own money is exposed (sanitised fields, scoped to this
        // booking + its owner). Null when there is no booking yet.
        let paymentSummary: {
          total: number; totalSource: 'booking' | 'proposal' | null;
          totalPaid: number; outstanding: number; credit: number;
          depositNzd: number; depositPaid: boolean; depositRequired: boolean;
          status: 'unpaid' | 'partial' | 'deposit_paid' | 'paid_in_full';
        } | null = null;
        let clientPayments: Array<{ id: number; amount: number; type: string; method: string; paidAt: string; notes: string | null }> = [];
        // How-to-pay shown to the client only while money is still owing.
        let paymentInstructions: string | null = null;
        // The venue can switch payments off for a link ("View Payments"); then
        // neither the summary nor the rows leave the server.
        if (booking && row.bookingId && permissions.viewBudget !== false) {
          const pmts = await db.select().from(payments)
            .where(and(eq(payments.bookingId, row.bookingId), eq(payments.ownerId, row.ownerId)));
          const { netPaid, derivePaymentStatus, round2 } = await import('../shared/paymentMath');
          const net = netPaid(pmts);
          // No total on the booking yet: use the proposal the client accepted,
          // so the page doesn't read "Event total $0.00" beside it. Neither ->
          // 0, which the page shows as "To be confirmed".
          let total = Number(booking.totalNzd ?? 0);
          let totalSource: 'booking' | 'proposal' | null = total > 0 ? 'booking' : null;
          if (!(total > 0) && leadId) {
            const [accepted] = await db.select({ totalNzd: proposals.totalNzd }).from(proposals)
              .where(and(eq(proposals.leadId, leadId), eq(proposals.ownerId, row.ownerId), eq(proposals.status, 'accepted')))
              .orderBy(desc(proposals.createdAt), desc(proposals.id)).limit(1);
            const proposalTotal = Number(accepted?.totalNzd ?? 0);
            if (proposalTotal > 0) { total = proposalTotal; totalSource = 'proposal'; }
          }
          const depositNzd = Number(booking.depositNzd ?? 0);
          const depositRequired = (booking as any).depositRequired !== false;
          const outstanding = total > 0 ? round2(Math.max(0, total - net)) : 0;
          // Overpayment: money received beyond a real total, so the client sees a
          // credit rather than a silently-swallowed overpay.
          const credit = total > 0 ? round2(Math.max(0, net - total)) : 0;
          paymentSummary = {
            total, totalSource, totalPaid: net, outstanding, credit, depositNzd,
            depositPaid: Boolean((booking as any).depositPaid),
            depositRequired,
            status: derivePaymentStatus({ rows: pmts, total, depositNzd, depositRequired, depositFlagPaid: Boolean((booking as any).depositPaid) }),
          };
          clientPayments = pmts
            .sort((a, b) => new Date(a.paidAt).getTime() - new Date(b.paidAt).getTime())
            .map(p => ({
              id: p.id,
              amount: Number(p.amount),
              type: p.type,
              method: p.method,
              paidAt: new Date(p.paidAt).toISOString(),
              notes: p.notes ?? null,
            }));
          const depositDue = depositRequired && !paymentSummary.depositPaid && depositNzd > 0;
          if (outstanding > 0 || depositDue) {
            const [vs] = await db.select({ pi: venueSettings.paymentInstructions }).from(venueSettings)
              .where(eq(venueSettings.ownerId, row.ownerId)).limit(1);
            paymentInstructions = vs?.pi?.trim() || null;
          }
        }
        // Only what the client page shows — no internal notes, budgets or tokens.
        const safeBooking = booking ? {
          firstName: booking.firstName, lastName: booking.lastName, eventType: booking.eventType,
          eventDate: booking.eventDate, guestCount: booking.guestCount, spaceName: booking.spaceName,
        } : null;
        const safeLead = lead ? {
          firstName: lead.firstName, lastName: lead.lastName, eventType: lead.eventType,
          eventDate: lead.eventDate, guestCount: lead.guestCount, spaceName: lead.spaceName,
        } : null;
        const safeProposal = proposal ? (({ internalNotes: _n, ...rest }) => rest)(proposal) : null;
        // Client-confirmed details (final numbers + dietaries), for pre-fill —
        // only when there's a booking to store them against.
        const details = booking ? {
          finalGuestCount: booking.finalGuestCount ?? null,
          dietaries: (() => { try { return booking.clientDietaries ? JSON.parse(booking.clientDietaries) : []; } catch { return []; } })() as Array<{ name: string; count: number; notes?: string }>,
          notes: booking.clientDetailNotes ?? null,
          submittedAt: booking.clientDetailsSubmittedAt ? Number(booking.clientDetailsSubmittedAt) : null,
        } : null;
        // The branded "event pack" (menu + run-of-day) the venue shared, if any.
        const eventPackUrl = booking?.beoShareToken ? `/api/beo/public/${booking.beoShareToken}` : null;
        // Files the client has uploaded for this event.
        const { listPortalUploads, tokenEventScope } = await import('./portalUploads');
        const scope = tokenEventScope({ ownerId: row.ownerId, bookingId: row.bookingId, leadId: row.leadId }, booking?.leadId ?? null);
        const uploads = (permissions.uploadFiles !== false)
          ? (await listPortalUploads(scope)).map(u => ({ ...u, url: `/api/portal-upload/${row.token}/${u.id}` }))
          : [];
        return {
          token: { token: row.token, clientName: row.clientName },
          permissions, booking: safeBooking, lead: safeLead, proposal: safeProposal,
          venue: venueRow ? {
            name: venueRow.name?.trim() || null, logoUrl: venueRow.logoUrl ?? null,
            primaryColor: venueRow.primaryColor ?? null, brandAccentColor: venueRow.brandAccentColor ?? null,
            brandFontKey: venueRow.brandFontKey ?? null, themeKey: venueRow.themeKey ?? null,
            tagline: venueRow.tagline ?? null, phone: venueRow.phone ?? null,
            email: venueRow.email ?? null, website: venueRow.website ?? null,
            address: venueRow.address ?? null, city: venueRow.city ?? null,
          } : null,
          contracts: contractList,
          paymentSummary, payments: clientPayments, paymentInstructions,
          details, eventPackUrl, uploads,
        };
      }),
    // Public: sign a contract from the client's portal link. The portal token
    // is the auth; the contract must belong to that link's event.
    signContract: publicProcedure
      .input(z.object({
        token: z.string(),
        contractId: z.number(),
        signerName: z.string().min(1).max(255),
        agreed: z.literal(true),
      }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('contract:sign', getRequestIp(ctx.req), 20, 5 * 60_000);
        const { getDb } = await import('./db');
        const { clientPortalTokens, contracts } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { parsePermissions, signContract } = await import('./clientPortal');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [row] = await db.select().from(clientPortalTokens).where(eq(clientPortalTokens.token, input.token)).limit(1);
        const expiresMs = row?.expiresAt != null ? Number(row.expiresAt) : null;
        if (!row || (expiresMs != null && expiresMs < Date.now())) throw new TRPCError({ code: 'NOT_FOUND', message: 'This link has expired. Please contact the venue.' });
        if (!parsePermissions(row.permissions).signContract) throw new TRPCError({ code: 'FORBIDDEN', message: 'Contract signing isn\'t switched on for this link. Please contact the venue.' });
        const [contract] = await db.select().from(contracts).where(and(eq(contracts.id, input.contractId), eq(contracts.ownerId, row.ownerId))).limit(1);
        let belongs = false;
        if (contract) {
          if (row.bookingId) belongs = contract.bookingId === row.bookingId;
          else if (row.leadId) belongs = contract.leadId === row.leadId;
        }
        if (!contract || !belongs) throw new TRPCError({ code: 'NOT_FOUND', message: 'Contract not found' });
        return signContract({ contract, signerName: input.signerName, signerIp: getRequestIp(ctx.req) });
      }),
    // Public: the client confirms their final numbers + dietaries from the
    // portal. Saved on the booking (kept apart from the planning guestCount),
    // and the venue is told.
    submitDetails: publicProcedure
      .input(z.object({
        token: z.string(),
        finalGuestCount: z.number().int().min(0).max(100000).nullable().optional(),
        dietaries: z.array(z.object({
          name: z.string().trim().min(1).max(120),
          count: z.number().int().min(0).max(100000),
          notes: z.string().trim().max(500).optional(),
        })).max(100).optional(),
        notes: z.string().trim().max(2000).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('portal:submitDetails', getRequestIp(ctx.req), 30, 5 * 60_000);
        const { getDb } = await import('./db');
        const { clientPortalTokens, bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { parsePermissions } = await import('./clientPortal');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [row] = await db.select().from(clientPortalTokens).where(eq(clientPortalTokens.token, input.token)).limit(1);
        const expiresMs = row?.expiresAt != null ? Number(row.expiresAt) : null;
        if (!row || (expiresMs != null && expiresMs < Date.now())) throw new TRPCError({ code: 'NOT_FOUND', message: 'This link has expired. Please contact the venue.' });
        if (parsePermissions(row.permissions).submitDetails === false) throw new TRPCError({ code: 'FORBIDDEN', message: 'This link can\'t submit details. Please contact the venue.' });
        if (!row.bookingId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Your event isn\'t confirmed yet, so there\'s nowhere to save these. Please contact the venue.' });
        const [booking] = await db.select({ id: bookings.id, leadId: bookings.leadId, firstName: bookings.firstName, lastName: bookings.lastName })
          .from(bookings).where(and(eq(bookings.id, row.bookingId), eq(bookings.ownerId, row.ownerId))).limit(1);
        if (!booking) throw new TRPCError({ code: 'NOT_FOUND', message: 'Event not found' });
        const diet = (input.dietaries ?? []).map(d => ({ name: d.name.trim(), count: d.count, ...(d.notes?.trim() ? { notes: d.notes.trim() } : {}) }));
        await db.update(bookings).set({
          finalGuestCount: input.finalGuestCount ?? null,
          clientDietaries: diet.length ? JSON.stringify(diet) : null,
          clientDetailNotes: input.notes?.trim() || null,
          clientDetailsSubmittedAt: Date.now(),
          updatedAt: new Date(),
        }).where(and(eq(bookings.id, booking.id), eq(bookings.ownerId, row.ownerId)));
        const { notifyVenue, bookingLink } = await import('./notify');
        const who = row.clientName || [booking.firstName, booking.lastName].filter(Boolean).join(' ') || 'The client';
        await notifyVenue(row.ownerId, {
          kind: 'portal_details',
          title: `${who} confirmed event details`,
          body: [input.finalGuestCount != null ? `${input.finalGuestCount} guests` : null, diet.length ? `${diet.length} dietary note(s)` : null].filter(Boolean).join(' · ') || undefined,
          bookingId: booking.id, leadId: booking.leadId ?? null,
          link: bookingLink(booking.id), dedupeKey: `portal_details:${booking.id}`,
        });
        if (booking.leadId) {
          const { addLeadActivity } = await import('./db');
          await addLeadActivity({ leadId: booking.leadId, ownerId: row.ownerId, type: 'note', content: `${who} submitted final numbers / dietaries via the client portal.` }, { countsAsReply: false });
        }
        return { success: true };
      }),
    // Public: the client uploads a file (image or PDF) from the portal.
    uploadFile: publicProcedure
      .input(z.object({
        token: z.string(),
        dataUrl: z.string().max(7_000_000, 'That file is too large — keep it under about 5 MB.'),
        filename: z.string().trim().min(1).max(255),
        caption: z.string().trim().max(255).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('portal:upload', getRequestIp(ctx.req), 30, 5 * 60_000);
        const { UPLOAD_DATA_URL_RE, MAX_UPLOADS_PER_EVENT, tokenEventScope } = await import('./portalUploads');
        const m = UPLOAD_DATA_URL_RE.exec(input.dataUrl);
        if (!m) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only images (JPG, PNG, WebP, GIF, HEIC) and PDFs can be uploaded.' });
        const { getDb } = await import('./db');
        const { clientPortalTokens, bookings, portalUploads } = await import('../drizzle/schema');
        const { eq, and, sql } = await import('drizzle-orm');
        const { parsePermissions } = await import('./clientPortal');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [row] = await db.select().from(clientPortalTokens).where(eq(clientPortalTokens.token, input.token)).limit(1);
        const expiresMs = row?.expiresAt != null ? Number(row.expiresAt) : null;
        if (!row || (expiresMs != null && expiresMs < Date.now())) throw new TRPCError({ code: 'NOT_FOUND', message: 'This link has expired. Please contact the venue.' });
        if (parsePermissions(row.permissions).uploadFiles === false) throw new TRPCError({ code: 'FORBIDDEN', message: 'Uploads aren\'t switched on for this link.' });
        let leadId = row.leadId;
        if (!leadId && row.bookingId) { const [b] = await db.select({ leadId: bookings.leadId }).from(bookings).where(eq(bookings.id, row.bookingId)).limit(1); leadId = b?.leadId ?? null; }
        const scope = tokenEventScope(row, leadId);
        if (!scope.bookingId && !scope.leadId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This link has no event to attach files to.' });
        const whereCount = scope.bookingId
          ? and(eq(portalUploads.ownerId, scope.ownerId), eq(portalUploads.bookingId, scope.bookingId))
          : and(eq(portalUploads.ownerId, scope.ownerId), eq(portalUploads.leadId, scope.leadId!));
        const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(portalUploads).where(whereCount);
        if (n >= MAX_UPLOADS_PER_EVENT) throw new TRPCError({ code: 'BAD_REQUEST', message: `Up to ${MAX_UPLOADS_PER_EVENT} files can be uploaded.` });
        const data = m[2];
        const [ins] = await db.insert(portalUploads).values({
          ownerId: scope.ownerId, bookingId: scope.bookingId, leadId: scope.bookingId ? null : scope.leadId,
          filename: input.filename.trim().slice(0, 255), contentType: m[1], size: Math.floor(data.length * 3 / 4),
          data, caption: input.caption?.trim() || null, createdAt: Date.now(),
        }).returning({ id: portalUploads.id });
        const { notifyVenue, bookingLink } = await import('./notify');
        const who = row.clientName || 'The client';
        await notifyVenue(scope.ownerId, {
          kind: 'portal_upload', title: `${who} uploaded a file`, body: input.filename.trim(),
          bookingId: scope.bookingId ?? null, leadId: scope.leadId ?? null,
          link: scope.bookingId ? bookingLink(scope.bookingId) : undefined, dedupeKey: `portal_upload:${ins.id}`,
        });
        return { id: ins.id };
      }),
    // Public: the client removes a file they uploaded from the portal.
    removeUpload: publicProcedure
      .input(z.object({ token: z.string(), uploadId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('portal:removeUpload', getRequestIp(ctx.req), 60, 5 * 60_000);
        const { getDb } = await import('./db');
        const { clientPortalTokens, bookings, portalUploads } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { parsePermissions } = await import('./clientPortal');
        const { tokenEventScope } = await import('./portalUploads');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [row] = await db.select().from(clientPortalTokens).where(eq(clientPortalTokens.token, input.token)).limit(1);
        if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Link not found' });
        if (parsePermissions(row.permissions).uploadFiles === false) throw new TRPCError({ code: 'FORBIDDEN', message: 'Not allowed.' });
        let leadId = row.leadId;
        if (!leadId && row.bookingId) { const [b] = await db.select({ leadId: bookings.leadId }).from(bookings).where(eq(bookings.id, row.bookingId)).limit(1); leadId = b?.leadId ?? null; }
        const scope = tokenEventScope(row, leadId);
        const match = scope.bookingId
          ? and(eq(portalUploads.id, input.uploadId), eq(portalUploads.ownerId, scope.ownerId), eq(portalUploads.bookingId, scope.bookingId))
          : scope.leadId
            ? and(eq(portalUploads.id, input.uploadId), eq(portalUploads.ownerId, scope.ownerId), eq(portalUploads.leadId, scope.leadId))
            : null;
        if (match) await db.delete(portalUploads).where(match);
        return { success: true };
      }),
    // Staff: what the client submitted through their portal (final numbers,
    // dietaries, uploaded files) — shown on the event page.
    clientSubmission: protectedProcedure
      .input(z.object({ bookingId: z.number() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { bookings } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { listPortalUploads } = await import('./portalUploads');
        const db = await getDb();
        if (!db) return null;
        const [b] = await db.select({
          finalGuestCount: bookings.finalGuestCount, clientDietaries: bookings.clientDietaries,
          clientDetailNotes: bookings.clientDetailNotes, clientDetailsSubmittedAt: bookings.clientDetailsSubmittedAt, leadId: bookings.leadId,
        }).from(bookings).where(and(eq(bookings.id, input.bookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
        if (!b) return null;
        const uploads = await listPortalUploads({ ownerId: ctx.user.id, bookingId: input.bookingId, leadId: b.leadId ?? null });
        return {
          finalGuestCount: b.finalGuestCount ?? null,
          dietaries: (() => { try { return b.clientDietaries ? JSON.parse(b.clientDietaries) : []; } catch { return []; } })() as Array<{ name: string; count: number; notes?: string }>,
          notes: b.clientDetailNotes ?? null,
          submittedAt: b.clientDetailsSubmittedAt ? Number(b.clientDetailsSubmittedAt) : null,
          uploads,
        };
      }),
    // Staff: one uploaded file's bytes as a data URL, for viewing/downloading
    // from the event page (owner-scoped).
    uploadData: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { portalUploads } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [u] = await db.select({ filename: portalUploads.filename, contentType: portalUploads.contentType, data: portalUploads.data })
          .from(portalUploads).where(and(eq(portalUploads.id, input.id), eq(portalUploads.ownerId, ctx.user.id))).limit(1);
        if (!u) throw new TRPCError({ code: 'NOT_FOUND', message: 'File not found' });
        return { filename: u.filename, contentType: u.contentType, dataUrl: `data:${u.contentType};base64,${u.data}` };
      }),
    // Email the portal link to the client (venue's own SMTP). Reports honestly.
    emailLink: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { clientPortalTokens, bookings, leads } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const { emailPortalLink, portalUrl } = await import('./clientPortal');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [row] = await db.select().from(clientPortalTokens).where(and(eq(clientPortalTokens.id, input.id), eq(clientPortalTokens.ownerId, ctx.user.id))).limit(1);
        if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Portal link not found' });
        let to = row.clientEmail;
        if (!to && row.bookingId) {
          const [b] = await db.select({ email: bookings.email }).from(bookings).where(and(eq(bookings.id, row.bookingId), eq(bookings.ownerId, ctx.user.id))).limit(1);
          to = b?.email ?? null;
        }
        if (!to && row.leadId) {
          const [l] = await db.select({ email: leads.email }).from(leads).where(and(eq(leads.id, row.leadId), eq(leads.ownerId, ctx.user.id))).limit(1);
          to = l?.email ?? null;
        }
        const outcome = await emailPortalLink(ctx.user.id, { to, clientName: row.clientName, token: row.token });
        return { link: portalUrl(row.token), ...outcome };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { clientPortalTokens } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(clientPortalTokens).where(and(eq(clientPortalTokens.id, input.id), eq(clientPortalTokens.ownerId, ctx.user.id)));
        return { success: true };
      }),
   }),

  // ─── Staff Portal ─────────────────────────────────────────────────────────
  staffPortal: router({
    // Public: fetch runsheet data by token (no auth required)
    getByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('staffPortal:getByToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { staffPortalLinks, runsheets, runsheetItems, fnbItems } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [link] = await db.select().from(staffPortalLinks).where(eq(staffPortalLinks.token, input.token)).limit(1);
        if (!link) return null;
        if (link.expiresAt && link.expiresAt < Date.now()) return null;
        await db.update(staffPortalLinks).set({ lastAccessedAt: Date.now() }).where(eq(staffPortalLinks.id, link.id));
        const [runsheet] = await db.select().from(runsheets).where(eq(runsheets.id, link.runsheetId)).limit(1);
        if (!runsheet) return null;
        // The venue's Brand Pack (accent, font, logo, theme, tagline) so the
        // staff page can brand its header with venueBrand(), like the proposal
        // page. These aren't secret (not in VENUE_SECRET_FIELDS).
        const { venueSettings: venueSettingsTable } = await import('../drizzle/schema');
        const [venue] = await db.select({
          name: venueSettingsTable.name, logoUrl: venueSettingsTable.logoUrl, primaryColor: venueSettingsTable.primaryColor,
          brandAccentColor: venueSettingsTable.brandAccentColor, brandFontKey: venueSettingsTable.brandFontKey,
          themeKey: venueSettingsTable.themeKey, tagline: venueSettingsTable.tagline,
          staffPortalShowMoney: venueSettingsTable.staffPortalShowMoney,
        }).from(venueSettingsTable).where(eq(venueSettingsTable.ownerId, link.ownerId)).limit(1);
        // Money on this anonymous link is opt-in. Off by default, we strip
        // payment figures, F&B unit prices and billing steps server-side so
        // they never leave the building through a shared link.
        const showMoney = (venue as any)?.staffPortalShowMoney === 1;
        const items = await db.select().from(runsheetItems).where(eq(runsheetItems.runsheetId, link.runsheetId));
        const fnbRaw = await db.select().from(fnbItems).where(eq(fnbItems.runsheetId, link.runsheetId));
        const fnb = showMoney ? fnbRaw : fnbRaw.map((f: any) => ({ ...f, unitPrice: null }));
        // The run sheet's checklist, made (with a share token) if it has none.
        // Through the same locked path as the run sheet, so a staff member
        // opening the link while the owner opens the sheet can't make a second
        // list, and nothing is written when the list is already set up.
        const { getOrCreateRunsheetChecklist } = await import('./eventChecklist');
        const checklistInstance = await getOrCreateRunsheetChecklist(runsheet.ownerId, link.runsheetId, {
          name: runsheet.title ? `${runsheet.title} — Staff Checklist` : undefined,
        });
        // Contact info: the runsheet's own saved value wins (an edit made in
        // the Runsheet Builder must show up here, not the original lead's
        // stale details), then the linked lead, then the linked booking —
        // a booking-only runsheet (no leadId) has no lead to fall back to,
        // and previously showed no contact card at all.
        let contactName: string | null = (runsheet as any).contactName ?? null;
        let contactEmail: string | null = (runsheet as any).contactEmail ?? null;
        let contactPhone: string | null = (runsheet as any).contactPhone ?? null;
        if ((contactName == null || contactEmail == null || contactPhone == null) && runsheet.leadId) {
          const { leads } = await import('../drizzle/schema');
          const [lead] = await db.select().from(leads).where(eq(leads.id, runsheet.leadId)).limit(1);
          if (lead) {
            if (contactName == null) contactName = [lead.firstName, lead.lastName].filter(Boolean).join(' ');
            if (contactEmail == null) contactEmail = lead.email;
            if (contactPhone == null) contactPhone = lead.phone ?? null;
          }
        }
        // Bookings have no phone column, so only name/email can fall back here.
        if ((contactName == null || contactEmail == null) && runsheet.bookingId) {
          const { bookings } = await import('../drizzle/schema');
          const [linkedBooking] = await db.select().from(bookings).where(eq(bookings.id, runsheet.bookingId)).limit(1);
          if (linkedBooking) {
            if (contactName == null) contactName = [linkedBooking.firstName, linkedBooking.lastName].filter(Boolean).join(' ');
            if (contactEmail == null) contactEmail = linkedBooking.email;
          }
        }
        // Fetch payment records if runsheet is linked to a booking
        let paymentsData: { id: number; amount: string; type: string; method: string; paidAt: Date; notes: string | null }[] = [];
        if (runsheet.bookingId) {
          const { payments } = await import('../drizzle/schema');
          // What's been received, for collecting the balance on the night.
          // Payment notes are left out — the link needs no login.
          paymentsData = (await db.select({
            id: payments.id,
            amount: payments.amount,
            type: payments.type,
            method: payments.method,
            paidAt: payments.paidAt,
          }).from(payments).where(eq(payments.bookingId, runsheet.bookingId)).orderBy(payments.paidAt)).map(p => ({ ...p, notes: null }));
        }
        // Sanitise rich-text fields before they reach the PUBLIC staff portal,
        // which renders them via dangerouslySetInnerHTML. An operator (or a
        // compromised/mischievous team member) could otherwise store
        // <img onerror=…> etc. and run script on the app origin for anyone
        // opening the shared link.
        const { cleanRichHtml } = await import('./sanitizeHtml');
        const { staffLinkAttachments } = await import('./uploadFiles');
        // Only what the staff page shows. The link needs no login, so the
        // runsheet's cost lines, client email, linked proposal and internal
        // ids stay out of it.
        const r = runsheet;
        const safeRunsheet = {
          id: r.id, bookingId: r.bookingId, title: r.title, updatedAt: r.updatedAt,
          eventDate: r.eventDate, eventStartTime: r.eventStartTime, eventEndTime: r.eventEndTime,
          eventType: r.eventType, guestCount: r.guestCount, venueName: r.venueName, spaceName: r.spaceName,
          venueArea: r.venueArea, setupSummary: r.setupSummary, dietaries: r.dietaries, kitchenNotes: r.kitchenNotes,
          drinksData: r.drinksData, fnbColumns: r.fnbColumns,
          // PDFs the venue attached: only ones still on the server.
          attachments: staffLinkAttachments(r.attachments),
          notes: cleanRichHtml(r.notes),
          venueSetup: cleanRichHtml(r.venueSetup),
          footerText: cleanRichHtml(r.footerText),
        };
        // Billing instructions for the Now & Next phone view: the same
        // "How this event is billed" steps the BEO prints, plus how to pay.
        let billing: { steps: import('@shared/nowNext').BillingStep[]; howToPay: string | null } | null = null;
        if (runsheet.bookingId) {
          const { bookings, venueSettings } = await import('../drizzle/schema');
          const { and: andOp } = await import('drizzle-orm');
          const [bk] = await db.select().from(bookings)
            .where(andOp(eq(bookings.id, runsheet.bookingId), eq(bookings.ownerId, link.ownerId))).limit(1);
          if (bk) {
            const { eventBillingSteps } = await import('@shared/nowNext');
            const dd: any = (runsheet as any).drinksData ?? {};
            const [vs] = await db.select({ pi: venueSettings.paymentInstructions }).from(venueSettings)
              .where(eq(venueSettings.ownerId, link.ownerId)).limit(1);
            const b: any = bk;
            // One date for the event: the booking's, not the runsheet's copy.
            if (b.eventDate) (safeRunsheet as any).eventDate = b.eventDate;
            billing = {
              steps: eventBillingSteps({
                depositRequired: b.depositRequired,
                depositAmount: b.depositNzd,
                depositPaid: b.depositPaid,
                billingFood: b.billingFood,
                billingDrinks: b.billingDrinks,
                billingFoodCustom: b.billingFoodCustom,
                billingDrinksCustom: b.billingDrinksCustom,
                billingDepositApplied: b.billingDepositApplied,
                billingNote: b.billingNote,
                foodStatus: b.foodStatus,
                drinksStatus: b.drinksStatus,
                barOption: dd.barOption,
                tabAmount: dd.tabAmount,
                barNotes: dd.barNotes,
                paymentNotes: (runsheet as any).paymentNotes,
              }),
              howToPay: (((runsheet as any).paymentInstructions ?? '').toString().trim() || (vs?.pi ?? '').toString().trim()) || null,
            };
          }
        }
        return { link: { id: link.id, label: link.label }, venue: venue ?? null, runsheet: safeRunsheet, items, fnb, contactName, contactEmail, contactPhone, payments: showMoney ? paymentsData : [], checklist: checklistInstance ?? null, billing: showMoney ? billing : null, showMoney };
      }),

    // Protected: create a new staff portal link
    createLink: protectedProcedure
      .input(z.object({
        runsheetId: z.number(),
        label: z.string().optional(),
        expiresInDays: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { staffPortalLinks, runsheets } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Verify the runsheet belongs to this owner before minting a public
        // token for it. Without this a user could expose another tenant's
        // runsheet (including F&B, contacts, payments) via a guessed ID.
        const [rs] = await db.select({ id: runsheets.id }).from(runsheets)
          .where(and(eq(runsheets.id, input.runsheetId), eq(runsheets.ownerId, ctx.user.id))).limit(1);
        if (!rs) throw new Error('Runsheet not found');
        const crypto = await import('crypto');
        const token = crypto.randomBytes(32).toString('hex');
        const expiresAt = input.expiresInDays ? Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000 : null;
        const [created] = await db.insert(staffPortalLinks).values({
          ownerId: ctx.user.id,
          runsheetId: input.runsheetId,
          token,
          label: input.label ?? 'Staff Link',
          expiresAt: expiresAt ?? undefined,
          createdAt: Date.now(),
        }).returning();
        return created;
      }),

    // Protected: list all links for a runsheet
    listLinks: protectedProcedure
      .input(z.object({ runsheetId: z.number() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { staffPortalLinks } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        return db.select().from(staffPortalLinks).where(and(
          eq(staffPortalLinks.ownerId, ctx.user.id),
          eq(staffPortalLinks.runsheetId, input.runsheetId),
        ));
      }),

    // Protected: list every staff portal link for the current owner with the
    // joined runsheet info, so users can find a link even when they don't
    // remember which runsheet it was attached to.
    listAll: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { staffPortalLinks, runsheets } = await import('../drizzle/schema');
      const { eq, desc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const rows = await db
        .select({
          id: staffPortalLinks.id,
          token: staffPortalLinks.token,
          label: staffPortalLinks.label,
          createdAt: staffPortalLinks.createdAt,
          lastAccessedAt: staffPortalLinks.lastAccessedAt,
          expiresAt: staffPortalLinks.expiresAt,
          runsheetId: staffPortalLinks.runsheetId,
          runsheetTitle: runsheets.title,
          eventDate: runsheets.eventDate,
          venueName: runsheets.venueName,
          spaceName: runsheets.spaceName,
        })
        .from(staffPortalLinks)
        .leftJoin(runsheets, eq(runsheets.id, staffPortalLinks.runsheetId))
        .where(eq(staffPortalLinks.ownerId, ctx.user.id))
        .orderBy(desc(staffPortalLinks.createdAt));
      return rows;
    }),

    // Protected: delete a link
    deleteLink: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { staffPortalLinks } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(staffPortalLinks).where(and(
          eq(staffPortalLinks.id, input.id),
          eq(staffPortalLinks.ownerId, ctx.user.id),
        ));
        return { success: true };
      }),
  }),

  // ─── Furniture Inventory ──────────────────────────────────────────────────
  furnitureInventory: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { furnitureInventory } = await import('../drizzle/schema');
      const { eq, asc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(furnitureInventory)
        .where(eq(furnitureInventory.ownerId, ctx.user.id))
        .orderBy(asc(furnitureInventory.createdAt));
    }),
    create: protectedProcedure
      .input(z.object({
        name: z.string().min(1),
        type: z.string().default('rect_table'),
        color: z.string().default('#d4a574'),
        width: z.number().int().positive().default(80),
        height: z.number().int().positive().default(80),
        seats: z.number().int().positive().optional(),
        quantity: z.number().int().positive().optional(),
        notes: z.string().optional(),
        imageUrl: z.string().nullable().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { furnitureInventory } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const now = Date.now();
        const [result] = await db.insert(furnitureInventory).values({
          ownerId: ctx.user.id,
          name: input.name,
          type: input.type,
          color: input.color,
          width: input.width,
          height: input.height,
          seats: input.seats ?? null,
          quantity: input.quantity ?? null,
          notes: input.notes ?? null,
          imageUrl: input.imageUrl ?? null,
          createdAt: now,
          updatedAt: now,
        }).returning({ id: furnitureInventory.id });
        return { success: true, id: result.id };
      }),
    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().min(1).optional(),
        type: z.string().optional(),
        color: z.string().optional(),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        seats: z.number().int().positive().nullable().optional(),
        quantity: z.number().int().positive().nullable().optional(),
        notes: z.string().nullable().optional(),
        imageUrl: z.string().nullable().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { furnitureInventory } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...rest } = input;
        await db.update(furnitureInventory)
          .set({ ...rest, updatedAt: Date.now() })
          .where(and(eq(furnitureInventory.id, id), eq(furnitureInventory.ownerId, ctx.user.id)));
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { furnitureInventory } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(furnitureInventory)
          .where(and(eq(furnitureInventory.id, input.id), eq(furnitureInventory.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  // ─── Wedding Checklist (couple-facing, filled in via a public share link) ──
  weddingChecklist: router({
    // Protected: fetch (or lazily create) the link + current answers for a
    // runsheet, so the operator can copy the link and see progress inline.
    getForRunsheet: protectedProcedure
      .input(z.object({ runsheetId: z.number() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { weddingChecklists, runsheets } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [rs] = await db.select({ id: runsheets.id }).from(runsheets)
          .where(and(eq(runsheets.id, input.runsheetId), eq(runsheets.ownerId, ctx.user.id))).limit(1);
        if (!rs) throw new Error('Runsheet not found');
        const [existing] = await db.select().from(weddingChecklists)
          .where(eq(weddingChecklists.runsheetId, input.runsheetId)).limit(1);
        return existing ?? null;
      }),

    // Protected: create the share link for a runsheet (idempotent — returns
    // the existing one if already created).
    createLink: protectedProcedure
      .input(z.object({ runsheetId: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { weddingChecklists, runsheets } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [rs] = await db.select({ id: runsheets.id }).from(runsheets)
          .where(and(eq(runsheets.id, input.runsheetId), eq(runsheets.ownerId, ctx.user.id))).limit(1);
        if (!rs) throw new Error('Runsheet not found');
        const [existing] = await db.select().from(weddingChecklists)
          .where(eq(weddingChecklists.runsheetId, input.runsheetId)).limit(1);
        if (existing) return existing;
        const crypto = await import('crypto');
        const shareToken = crypto.randomBytes(24).toString('hex');
        const [created] = await db.insert(weddingChecklists).values({
          runsheetId: input.runsheetId,
          ownerId: ctx.user.id,
          shareToken,
          answers: {},
        }).returning();
        return created;
      }),

    // Protected: delete the link (couple will see "link not found" after).
    deleteLink: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { weddingChecklists } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(weddingChecklists)
          .where(and(eq(weddingChecklists.id, input.id), eq(weddingChecklists.ownerId, ctx.user.id)));
        return { success: true };
      }),

    // Public: fetch venue/event context + question set + current answers.
    getByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('weddingChecklist:getByToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { weddingChecklists, runsheets, venueSettings, leads } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [wc] = await db.select().from(weddingChecklists).where(eq(weddingChecklists.shareToken, input.token)).limit(1);
        if (!wc) return null;
        const [runsheet] = await db.select().from(runsheets).where(eq(runsheets.id, wc.runsheetId)).limit(1);
        if (!runsheet) return null;
        // Brand Pack fields (accent, font, logo, theme, tagline) ride along so
        // the client page can brand itself with venueBrand(), the same way the
        // proposal page does. None of these are secret (not in
        // VENUE_SECRET_FIELDS), so they're safe on this public link.
        const [venue] = await db.select({
          name: venueSettings.name, logoUrl: venueSettings.logoUrl, primaryColor: venueSettings.primaryColor,
          brandAccentColor: venueSettings.brandAccentColor, brandFontKey: venueSettings.brandFontKey,
          themeKey: venueSettings.themeKey, tagline: venueSettings.tagline,
        })
          .from(venueSettings).where(eq(venueSettings.ownerId, wc.ownerId)).limit(1);
        let coupleNames: string | null = null;
        if (runsheet.leadId) {
          const [lead] = await db.select({ firstName: leads.firstName, lastName: leads.lastName }).from(leads).where(eq(leads.id, runsheet.leadId)).limit(1);
          if (lead) coupleNames = [lead.firstName, lead.lastName].filter(Boolean).join(' ');
        }
        return {
          answers: wc.answers ?? {},
          submittedAt: wc.submittedAt,
          venueName: venue?.name ?? 'Your Venue',
          venue: venue ?? null,
          eventTitle: runsheet.title,
          eventType: runsheet.eventType ?? null,
          eventDate: runsheet.eventDate,
          coupleNames,
        };
      }),

    // Public: autosave answers as the couple fills the form in. Merges into
    // the existing answers object rather than requiring the whole thing each
    // time, so partial saves from a slow connection never wipe other fields.
    saveByToken: publicProcedure
      .input(z.object({
        token: z.string(),
        answers: z.object({
          ceremonyNotes: z.string().optional(),
          mustHaveMoments: z.string().optional(),
          firstDanceSong: z.string().optional(),
          processionalSong: z.string().optional(),
          doNotPlay: z.string().optional(),
          seatingNotes: z.string().optional(),
          familyNotes: z.string().optional(),
          dietaries: z.array(z.object({ name: z.string(), count: z.number(), notes: z.string().optional(), names: z.array(z.string()).optional() })).optional(),
          dayOfContactName: z.string().optional(),
          dayOfContactPhone: z.string().optional(),
          specialRequests: z.string().optional(),
        }),
      }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('weddingChecklist:saveByToken', getRequestIp(ctx.req), 60, 60_000);
        const { getDb } = await import('./db');
        const { weddingChecklists } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [wc] = await db.select().from(weddingChecklists).where(eq(weddingChecklists.shareToken, input.token)).limit(1);
        if (!wc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Link not found' });
        const merged = { ...(wc.answers ?? {}), ...input.answers };
        await db.update(weddingChecklists).set({ answers: merged, updatedAt: new Date() }).where(eq(weddingChecklists.id, wc.id));
        return { success: true };
      }),

    // Public: mark the form as submitted (shown to the operator + a gentle
    // "thanks, you're done" state for the couple; doesn't lock editing).
    submitByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('weddingChecklist:submitByToken', getRequestIp(ctx.req), 20, 60_000);
        const { getDb } = await import('./db');
        const { weddingChecklists } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [wc] = await db.select().from(weddingChecklists).where(eq(weddingChecklists.shareToken, input.token)).limit(1);
        if (!wc) throw new TRPCError({ code: 'NOT_FOUND', message: 'Link not found' });
        await db.update(weddingChecklists).set({ submittedAt: new Date(), updatedAt: new Date() }).where(eq(weddingChecklists.id, wc.id));
        return { success: true };
      }),
  }),

  // ─── Daily / Standalone Checklists ────────────────────────────────────────
  dailyChecklists: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
      const { eq, asc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const lists = await db.select().from(dailyChecklists)
        .where(eq(dailyChecklists.ownerId, ctx.user.id))
        .orderBy(asc(dailyChecklists.sortOrder), asc(dailyChecklists.createdAt));
      const itemCounts = await db.select().from(dailyChecklistItems)
        .where(eq(dailyChecklistItems.ownerId, ctx.user.id));
      return lists.map(l => ({
        ...l,
        itemCount: itemCounts.filter(i => i.checklistId === l.id).length,
        checkedCount: itemCounts.filter(i => i.checklistId === l.id && i.checked === 1).length,
      }));
    }),

    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, and, asc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [checklist] = await db.select().from(dailyChecklists)
          .where(and(eq(dailyChecklists.id, input.id), eq(dailyChecklists.ownerId, ctx.user.id))).limit(1);
        if (!checklist) return null;
        const items = await db.select().from(dailyChecklistItems)
          .where(eq(dailyChecklistItems.checklistId, input.id))
          .orderBy(asc(dailyChecklistItems.sortOrder), asc(dailyChecklistItems.id));
        return { ...checklist, items };
      }),

    getByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('checklist:getByToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems, venueSettings } = await import('../drizzle/schema');
        const { eq, asc } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [checklist] = await db.select().from(dailyChecklists)
          .where(eq(dailyChecklists.token, input.token)).limit(1);
        if (!checklist) return null;
        const items = await db.select().from(dailyChecklistItems)
          .where(eq(dailyChecklistItems.checklistId, checklist.id))
          .orderBy(asc(dailyChecklistItems.sortOrder), asc(dailyChecklistItems.id));
        const [venue] = await db.select({ logoUrl: venueSettings.logoUrl, name: venueSettings.name })
          .from(venueSettings).where(eq(venueSettings.ownerId, checklist.ownerId)).limit(1);
        return { ...checklist, items, venueLogoUrl: venue?.logoUrl ?? null, venueName: venue?.name ?? null };
      }),

    create: protectedProcedure
      .input(z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        category: z.string().optional(),
        assignedDate: z.string().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { dailyChecklists } = await import('../drizzle/schema');
        const crypto = await import('crypto');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const token = crypto.randomBytes(24).toString('hex');
        const now = Date.now();
        const [created] = await db.insert(dailyChecklists).values({
          ownerId: ctx.user.id,
          name: input.name,
          description: input.description ?? null,
          category: input.category ?? 'general',
          assignedDate: input.assignedDate ?? null,
          token,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        }).returning();
        return created;
      }),

    createWithItems: protectedProcedure
      .input(z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        category: z.string().optional(),
        assignedDate: z.string().optional(),
        items: z.array(z.object({ text: z.string().min(1), note: z.string().optional() })).max(200),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const crypto = await import('crypto');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const token = crypto.randomBytes(24).toString('hex');
        const now = Date.now();
        const created = await db.transaction(async (tx) => {
          const [cl] = await tx.insert(dailyChecklists).values({
            ownerId: ctx.user.id,
            name: input.name,
            description: input.description ?? null,
            category: input.category ?? 'general',
            assignedDate: input.assignedDate ?? null,
            token,
            sortOrder: 0,
            createdAt: now,
            updatedAt: now,
          }).returning();
          if (input.items.length > 0) {
            await tx.insert(dailyChecklistItems).values(
              input.items.map((it, i) => ({
                checklistId: cl.id,
                ownerId: ctx.user.id,
                text: it.text,
                note: it.note ?? null,
                photoUrl: null,
                sortOrder: i,
                checked: 0,
                createdAt: now + i,
              }))
            );
          }
          return cl;
        });
        return created;
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        name: z.string().trim().min(1, 'Give the checklist a name').max(255).optional(),
        // No length limit, like creating a list: a long description saved
        // then must still save when the list is renamed.
        description: z.string().optional(),
        category: z.string().max(50).optional(),
        // yyyy-mm-dd, or null to clear it.
        assignedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { dailyChecklists } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...rest } = input;
        await db.update(dailyChecklists).set({ ...rest, updatedAt: Date.now() })
          .where(and(eq(dailyChecklists.id, id), eq(dailyChecklists.ownerId, ctx.user.id)));
        return { success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        // Confirm ownership BEFORE cascading the child items, otherwise a
        // guessed ID would let one tenant wipe another tenant's checklist.
        const [own] = await db.select({ id: dailyChecklists.id }).from(dailyChecklists)
          .where(and(eq(dailyChecklists.id, input.id), eq(dailyChecklists.ownerId, ctx.user.id)))
          .limit(1);
        if (!own) return { success: true };
        await db.delete(dailyChecklistItems).where(and(
          eq(dailyChecklistItems.checklistId, input.id),
          eq(dailyChecklistItems.ownerId, ctx.user.id),
        ));
        await db.delete(dailyChecklists).where(and(eq(dailyChecklists.id, input.id), eq(dailyChecklists.ownerId, ctx.user.id)));
        return { success: true };
      }),

    duplicate: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, and, asc } = await import('drizzle-orm');
        const crypto = await import('crypto');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [original] = await db.select().from(dailyChecklists)
          .where(and(eq(dailyChecklists.id, input.id), eq(dailyChecklists.ownerId, ctx.user.id))).limit(1);
        if (!original) throw new Error('Checklist not found');
        const items = await db.select().from(dailyChecklistItems)
          .where(eq(dailyChecklistItems.checklistId, original.id))
          .orderBy(asc(dailyChecklistItems.sortOrder));
        const token = crypto.randomBytes(24).toString('hex');
        const now = Date.now();
        const [newCl] = await db.insert(dailyChecklists).values({
          ownerId: ctx.user.id,
          name: `${original.name} (Copy)`,
          description: original.description,
          category: original.category,
          assignedDate: original.assignedDate,
          token,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        }).returning();
        if (items.length > 0) {
          await db.insert(dailyChecklistItems).values(
            items.map(it => ({
              ownerId: ctx.user.id,
              checklistId: newCl.id,
              text: it.text,
              note: it.note,
              photoUrl: it.photoUrl,
              sortOrder: it.sortOrder,
              checked: 0,
              checkedBy: null,
              checkedAt: null,
              createdAt: now,
              updatedAt: now,
            }))
          );
        }
        return newCl;
      }),

    addItem: protectedProcedure
      .input(z.object({
        checklistId: z.number(),
        text: z.string().min(1),
        note: z.string().optional(),
        photoUrl: z.string().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ dailyChecklist: input.checklistId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { dailyChecklistItems } = await import('../drizzle/schema');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [item] = await db.insert(dailyChecklistItems).values({
          checklistId: input.checklistId,
          ownerId: ctx.user.id,
          text: input.text,
          note: input.note ?? null,
          photoUrl: input.photoUrl ?? null,
          sortOrder: input.sortOrder ?? 0,
          checked: 0,
          createdAt: Date.now(),
        }).returning();
        return item;
      }),

    updateItem: protectedProcedure
      .input(z.object({
        id: z.number(),
        text: z.string().optional(),
        note: z.string().optional(),
        photoUrl: z.string().optional(),
        sortOrder: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...rest } = input;
        await db.update(dailyChecklistItems).set(rest)
          .where(and(eq(dailyChecklistItems.id, id), eq(dailyChecklistItems.ownerId, ctx.user.id)));
        return { success: true };
      }),

    // Put a checklist's items in this order (the up / down buttons). Items
    // added or removed meanwhile (the staff link can add) are kept / ignored.
    reorderItems: protectedProcedure
      .input(z.object({ checklistId: z.number(), ids: z.array(z.number()).max(500) }))
      .mutation(async ({ ctx, input }) => {
        const { assertAllOwned } = await import('./ownership');
        await assertAllOwned({ dailyChecklist: input.checklistId }, ctx.user.id);
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, and, asc } = await import('drizzle-orm');
        const { applyOrder } = await import('@shared/listOrder');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.transaction(async (tx) => {
          // One reorder of a list at a time: Move down then Move up tapped
          // quickly must end in the order of the last tap. Without this the
          // second could read the rows before the first had written them,
          // skip them as already in place, and finish first.
          await tx.select({ id: dailyChecklists.id }).from(dailyChecklists)
            .where(and(eq(dailyChecklists.id, input.checklistId), eq(dailyChecklists.ownerId, ctx.user.id)))
            .for('update');
          const rows = await tx.select({ id: dailyChecklistItems.id, sortOrder: dailyChecklistItems.sortOrder })
            .from(dailyChecklistItems)
            .where(and(eq(dailyChecklistItems.checklistId, input.checklistId), eq(dailyChecklistItems.ownerId, ctx.user.id)))
            .orderBy(asc(dailyChecklistItems.sortOrder), asc(dailyChecklistItems.id));
          const order = applyOrder(rows.map(r => r.id), input.ids);
          const was = new Map(rows.map(r => [r.id, r.sortOrder]));
          for (const [i, id] of order.entries()) {
            if (was.get(id) === i) continue;
            await tx.update(dailyChecklistItems).set({ sortOrder: i })
              .where(and(eq(dailyChecklistItems.id, id), eq(dailyChecklistItems.checklistId, input.checklistId)));
          }
        });
        return { success: true };
      }),

    deleteItem: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(dailyChecklistItems)
          .where(and(eq(dailyChecklistItems.id, input.id), eq(dailyChecklistItems.ownerId, ctx.user.id)));
        return { success: true };
      }),

    addItemByToken: publicProcedure
      .input(z.object({ token: z.string(), text: z.string().min(1).max(500), note: z.string().max(2000).optional() }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('checklist:token', getRequestIp(ctx.req), 60, 60_000);
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, count } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [cl] = await db.select().from(dailyChecklists).where(eq(dailyChecklists.token, input.token)).limit(1);
        if (!cl) throw new TRPCError({ code: 'NOT_FOUND', message: 'Checklist not found' });
        const [{ total }] = await db.select({ total: count() }).from(dailyChecklistItems).where(eq(dailyChecklistItems.checklistId, cl.id));
        const [item] = await db.insert(dailyChecklistItems).values({
          checklistId: cl.id,
          ownerId: cl.ownerId,
          text: input.text.trim(),
          note: input.note?.trim() ?? null,
          sortOrder: Number(total),
          checked: 0,
          createdAt: Date.now(),
        }).returning();
        return item;
      }),

    deleteItemByToken: publicProcedure
      .input(z.object({ token: z.string(), itemId: z.number() }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('checklist:token', getRequestIp(ctx.req), 60, 60_000);
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [cl] = await db.select().from(dailyChecklists).where(eq(dailyChecklists.token, input.token)).limit(1);
        if (!cl) throw new TRPCError({ code: 'NOT_FOUND', message: 'Checklist not found' });
        await db.delete(dailyChecklistItems)
          .where(and(eq(dailyChecklistItems.id, input.itemId), eq(dailyChecklistItems.checklistId, cl.id)));
        return { success: true };
      }),

    editItemByToken: publicProcedure
      .input(z.object({ token: z.string(), itemId: z.number(), text: z.string().min(1).max(500), note: z.string().max(2000).optional() }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('checklist:token', getRequestIp(ctx.req), 60, 60_000);
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [cl] = await db.select().from(dailyChecklists).where(eq(dailyChecklists.token, input.token)).limit(1);
        if (!cl) throw new TRPCError({ code: 'NOT_FOUND', message: 'Checklist not found' });
        await db.update(dailyChecklistItems)
          .set({ text: input.text.trim(), note: input.note?.trim() ?? null })
          .where(and(eq(dailyChecklistItems.id, input.itemId), eq(dailyChecklistItems.checklistId, cl.id)));
        return { success: true };
      }),

    toggleItemByToken: publicProcedure
      .input(z.object({
        token: z.string(),
        itemId: z.number(),
        checked: z.boolean(),
        checkedBy: z.string().max(120).optional(),
      }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('checklist:token', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [cl] = await db.select().from(dailyChecklists).where(eq(dailyChecklists.token, input.token)).limit(1);
        if (!cl) throw new TRPCError({ code: 'NOT_FOUND', message: 'Checklist not found' });
        // Bind the itemId to THIS checklist — otherwise a valid token could
        // toggle arbitrary items in any other tenant's checklist by guessing
        // item IDs.
        await db.update(dailyChecklistItems).set({
          checked: input.checked ? 1 : 0,
          checkedAt: input.checked ? Date.now() : null,
          checkedBy: input.checkedBy ?? null,
        }).where(and(
          eq(dailyChecklistItems.id, input.itemId),
          eq(dailyChecklistItems.checklistId, cl.id),
        ));
        return { success: true };
      }),

    resetByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .mutation(async ({ input, ctx }) => {
        enforceRateLimit('checklist:token', getRequestIp(ctx.req), 20, 60_000);
        const { getDb } = await import('./db');
        const { dailyChecklists, dailyChecklistItems } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [cl] = await db.select().from(dailyChecklists).where(eq(dailyChecklists.token, input.token)).limit(1);
        if (!cl) throw new TRPCError({ code: 'NOT_FOUND', message: 'Checklist not found' });
        await db.update(dailyChecklistItems).set({ checked: 0, checkedAt: null, checkedBy: null })
          .where(eq(dailyChecklistItems.checklistId, cl.id));
        return { success: true };
      }),
  }),

  shiftRunsheets: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { shiftRunsheets } = await import('../drizzle/schema');
      const { eq, desc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      return db.select().from(shiftRunsheets)
        .where(eq(shiftRunsheets.ownerId, ctx.user.id))
        .orderBy(desc(shiftRunsheets.date), desc(shiftRunsheets.createdAt));
    }),

    get: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { shiftRunsheets } = await import('../drizzle/schema');
        const { and, eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [sr] = await db.select().from(shiftRunsheets)
          .where(and(eq(shiftRunsheets.id, input.id), eq(shiftRunsheets.ownerId, ctx.user.id))).limit(1);
        return sr ?? null;
      }),

    getByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('shiftRunsheet:getByToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { shiftRunsheets, dailyChecklists, dailyChecklistItems, venueSettings, runsheets, fnbItems, bookings } = await import('../drizzle/schema');
        const { eq, and, inArray, gte, lt } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [sr] = await db.select().from(shiftRunsheets).where(eq(shiftRunsheets.token, input.token)).limit(1);
        if (!sr) return null;
        // Fetch venue logo/name for header display
        const [venue] = await db.select({ logoUrl: venueSettings.logoUrl, name: venueSettings.name, shiftSections: venueSettings.shiftSections, paymentInstructions: venueSettings.paymentInstructions, primaryColor: venueSettings.primaryColor, timezone: venueSettings.timezone, staffPortalShowMoney: venueSettings.staffPortalShowMoney })
          .from(venueSettings).where(eq(venueSettings.ownerId, sr.ownerId)).limit(1);
        // Money on this anonymous link is opt-in (default off): strip F&B unit
        // prices so the shift sheet can't total up figures from a shared link.
        const showMoney = (venue as any)?.staffPortalShowMoney === 1;
        const ids = (sr.linkedChecklistIds as number[] | null) ?? [];
        let checklists: { id: number; name: string; token: string; items: any[] }[] = [];
        if (ids.length > 0) {
          const cls = await db.select().from(dailyChecklists).where(inArray(dailyChecklists.id, ids));
          const items = await db.select().from(dailyChecklistItems).where(inArray(dailyChecklistItems.checklistId, ids));
          checklists = ids
            .map(id => {
              const cl = cls.find(c => c.id === id);
              if (!cl) return null;
              return { id: cl.id, name: cl.name, token: cl.token, items: items.filter(it => it.checklistId === id).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)) };
            })
            .filter(Boolean) as any[];
        }

        // ── Event runsheets matching this shift's date — surface F&B + venue area ──
        let events: any[] = [];
        if (sr.date) {
          // Compute the day window in the venue's timezone (default Pacific/Auckland).
          // sr.date is "YYYY-MM-DD" representing a calendar day in venue's local time.
          const venueTz = (venue as any)?.timezone ?? 'Pacific/Auckland';
          // Find the UTC instant that corresponds to YYYY-MM-DD 00:00:00 in venueTz.
          const computeUtcAtVenueMidnight = (dateStr: string): Date | null => {
            const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
            if (!m) return null;
            const [, y, mo, d] = m;
            // Iteratively converge on the offset for that local date.
            let guess = new Date(`${y}-${mo}-${d}T00:00:00Z`);
            for (let i = 0; i < 3; i++) {
              const parts = new Intl.DateTimeFormat('en-US', { timeZone: venueTz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(guess);
              const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
              const localY = get('year'), localM = get('month'), localD = get('day');
              const localH = get('hour') === 24 ? 0 : get('hour');
              const localMin = get('minute'), localS = get('second');
              const localAsUtc = Date.UTC(localY, localM - 1, localD, localH, localMin, localS);
              const wantAsUtc = Date.UTC(Number(y), Number(mo) - 1, Number(d), 0, 0, 0);
              const offsetMs = localAsUtc - wantAsUtc;
              guess = new Date(guess.getTime() - offsetMs);
            }
            return guess;
          };
          const dayStart = computeUtcAtVenueMidnight(sr.date);
          const nextDay = sr.date ? new Date(new Date(sr.date + 'T00:00:00Z').getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10) : null;
          const dayEnd = nextDay ? computeUtcAtVenueMidnight(nextDay) : null;
          if (dayStart && dayEnd) {
            const dayRunsheets = await db.select().from(runsheets)
              .where(and(
                eq(runsheets.ownerId, sr.ownerId),
                gte(runsheets.eventDate, dayStart),
                lt(runsheets.eventDate, dayEnd),
              ));
            if (dayRunsheets.length > 0) {
              const rsIds = dayRunsheets.map((r: any) => r.id);
              const bookingIds = dayRunsheets.map((r: any) => r.bookingId).filter(Boolean) as number[];
              const allFnbRaw = await db.select().from(fnbItems).where(inArray(fnbItems.runsheetId, rsIds));
              const allFnb = showMoney ? allFnbRaw : allFnbRaw.map((f: any) => ({ ...f, unitPrice: null }));
              const bks = bookingIds.length > 0
                ? await db.select({ id: bookings.id, firstName: bookings.firstName, lastName: bookings.lastName, eventType: bookings.eventType, guestCount: bookings.guestCount, spaceName: bookings.spaceName }).from(bookings).where(inArray(bookings.id, bookingIds))
                : [];
              events = dayRunsheets.map((r: any) => {
                const bk = bks.find((b: any) => b.id === r.bookingId);
                const clientName = bk ? [bk.firstName, bk.lastName].filter(Boolean).join(' ').trim() : '';
                return {
                  id: r.id,
                  bookingId: r.bookingId,
                  clientName: clientName || null,
                  eventType: bk?.eventType ?? null,
                  guestCount: bk?.guestCount ?? null,
                  venueArea: r.venueArea ?? null,
                  spaceName: r.spaceName ?? bk?.spaceName ?? null,
                  eventStartTime: r.eventStartTime ?? null,
                  eventEndTime: r.eventEndTime ?? null,
                  drinksData: r.drinksData ?? null,
                  fnb: allFnb
                    .filter((f: any) => f.runsheetId === r.id)
                    .sort((a: any, b: any) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
                };
              }).sort((a, b) => (a.eventStartTime ?? '').localeCompare(b.eventStartTime ?? ''));
            }
          }
        }

        return { ...sr, checklists, events, venueLogoUrl: venue?.logoUrl ?? null, venuePrimaryColor: (venue as any)?.primaryColor ?? null, venueName: venue?.name ?? null, shiftSections: venue?.shiftSections ?? null, paymentInstructions: (venue as any)?.paymentInstructions ?? null, showMoney };
      }),

    create: protectedProcedure
      .input(z.object({
        date: z.string().optional(),
        dutyManager: z.string().optional(),
        sections: z.record(z.string(), z.string().optional()).optional(),
        specials: z.string().optional(),
        budget: z.string().optional(),
        specialNotes: z.string().optional(),
        marketFish: z.string().optional(),
        thingsToPush: z.string().optional(),
        linkedChecklistIds: z.array(z.number()).optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { shiftRunsheets } = await import('../drizzle/schema');
        const cryptoMod = await import('crypto');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const token = cryptoMod.randomBytes(24).toString('hex');
        const now = Date.now();
        const [created] = await db.insert(shiftRunsheets).values({
          ownerId: ctx.user.id,
          date: input.date ?? null,
          dutyManager: input.dutyManager ?? null,
          sections: input.sections ?? null,
          specials: input.specials ?? null,
          budget: input.budget ?? null,
          specialNotes: input.specialNotes ?? null,
          marketFish: input.marketFish ?? null,
          thingsToPush: input.thingsToPush ?? null,
          linkedChecklistIds: input.linkedChecklistIds ?? null,
          token,
          createdAt: now,
          updatedAt: now,
        }).returning();
        return created;
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        date: z.string().optional().nullable(),
        dutyManager: z.string().optional().nullable(),
        sections: z.record(z.string(), z.string().optional()).optional().nullable(),
        specials: z.string().optional().nullable(),
        budget: z.string().optional().nullable(),
        specialNotes: z.string().optional().nullable(),
        marketFish: z.string().optional().nullable(),
        thingsToPush: z.string().optional().nullable(),
        linkedChecklistIds: z.array(z.number()).optional().nullable(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { shiftRunsheets } = await import('../drizzle/schema');
        const { and, eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const { id, ...fields } = input;
        await db.update(shiftRunsheets).set({ ...fields, updatedAt: Date.now() })
          .where(and(eq(shiftRunsheets.id, id), eq(shiftRunsheets.ownerId, ctx.user.id)));
        return { success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { shiftRunsheets } = await import('../drizzle/schema');
        const { and, eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(shiftRunsheets)
          .where(and(eq(shiftRunsheets.id, input.id), eq(shiftRunsheets.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),

  team: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      const { getDb } = await import('./db');
      const { teamMembers } = await import('../drizzle/schema');
      const { eq, desc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const rows = await db.select().from(teamMembers).where(eq(teamMembers.ownerId, ctx.user.id)).orderBy(desc(teamMembers.createdAt));
      // Each access link IS a login: only the owner (and full-access logins)
      // may see them. A staff login or team-link session could otherwise
      // copy one and open a session with more access than their own.
      const { isAccountManager } = await import('./_core/trpc');
      return isAccountManager(ctx) ? rows : rows.map(r => ({ ...r, accessToken: '' }));
    }),

    create: protectedProcedure
      .input(z.object({ name: z.string().min(1), email: z.string().optional(), role: z.string().default('staff') }))
      .mutation(async ({ ctx, input }) => {
        { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
        const { getDb } = await import('./db');
        const { teamMembers } = await import('../drizzle/schema');
        const crypto = await import('crypto');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const accessToken = crypto.randomBytes(32).toString('hex');
        const [member] = await db.insert(teamMembers).values({
          ownerId: ctx.user.id,
          name: input.name,
          email: input.email ?? null,
          role: input.role,
          accessToken,
          isActive: true,
          createdAt: Date.now(),
        }).returning();
        return member;
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
        const { getDb } = await import('./db');
        const { teamMembers } = await import('../drizzle/schema');
        const { and, eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.delete(teamMembers).where(and(eq(teamMembers.id, input.id), eq(teamMembers.ownerId, ctx.user.id)));
        // Their enquiries go back to unassigned rather than pointing at nobody.
        const { leads } = await import('../drizzle/schema');
        await db.update(leads).set({ assignedTo: null }).where(and(eq(leads.assignedTo, input.id), eq(leads.ownerId, ctx.user.id)));
        return { success: true };
      }),

    getByToken: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input, ctx }) => {
        enforceRateLimit('teamMember:getByToken', getRequestIp(ctx.req), 120, 60_000);
        const { getDb } = await import('./db');
        const { teamMembers, users } = await import('../drizzle/schema');
        const { eq, and } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return null;
        const [member] = await db.select().from(teamMembers)
          .where(and(eq(teamMembers.accessToken, input.token), eq(teamMembers.isActive, true)))
          .limit(1);
        if (!member) return null;
        const [owner] = await db.select().from(users).where(eq(users.id, member.ownerId)).limit(1);
        if (!owner) return null;
        return { member, ownerOpenId: owner.openId, ownerName: owner.name };
      }),
  }),
  apiTokens: router({
    list: protectedProcedure.query(async ({ ctx }) => {
        { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
      const { getDb } = await import('./db');
      const { apiTokens } = await import('../drizzle/schema');
      const { eq, desc } = await import('drizzle-orm');
      const db = await getDb();
      if (!db) return [];
      const rows = await db.select({
        id: apiTokens.id,
        name: apiTokens.name,
        prefix: apiTokens.prefix,
        scopes: apiTokens.scopes,
        lastUsedAt: apiTokens.lastUsedAt,
        revokedAt: apiTokens.revokedAt,
        createdAt: apiTokens.createdAt,
      }).from(apiTokens).where(eq(apiTokens.ownerId, ctx.user.id)).orderBy(desc(apiTokens.createdAt));
      return rows;
    }),
    create: protectedProcedure
      .input(z.object({ name: z.string().min(1).max(120) }))
      .mutation(async ({ ctx, input }) => {
        { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
        const { getDb } = await import('./db');
        const { apiTokens } = await import('../drizzle/schema');
        const cryptoMod = await import('crypto');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const raw = cryptoMod.randomBytes(32).toString('base64url');
        const token = `vfk_${raw}`;
        const prefix = token.slice(0, 12);
        const tokenHash = cryptoMod.createHash('sha256').update(token).digest('hex');
        const [created] = await db.insert(apiTokens).values({
          ownerId: ctx.user.id,
          name: input.name,
          prefix,
          tokenHash,
          scopes: [],
          createdAt: Date.now(),
        }).returning({ id: apiTokens.id, name: apiTokens.name, prefix: apiTokens.prefix, createdAt: apiTokens.createdAt });
        return { ...created, token };
      }),
    revoke: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
        const { getDb } = await import('./db');
        const { apiTokens } = await import('../drizzle/schema');
        const { and, eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        await db.update(apiTokens).set({ revokedAt: Date.now() })
          .where(and(eq(apiTokens.id, input.id), eq(apiTokens.ownerId, ctx.user.id)));
        return { success: true };
      }),
  }),
  // ─── Staff Email Distribution List ───────────────────────────────────────
  // Stored as JSON on venueSettings.staffEmails. Used by the runsheet email
  // briefing modal so the user can tick checkboxes instead of typing every
  // staff member's address each time.
  staffEmails: router({
    list: protectedProcedure
      .query(async ({ ctx }) => {
        const { getDb } = await import('./db');
        const { venueSettings } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [] as Array<{ id: string; name: string; email: string }>;
        const [s] = await db.select({ staffEmails: venueSettings.staffEmails })
          .from(venueSettings)
          .where(eq(venueSettings.ownerId, ctx.user.id))
          .limit(1);
        const list = (s?.staffEmails as Array<{ id: string; name: string; email: string }> | null) ?? [];
        return Array.isArray(list) ? list : [];
      }),
    add: protectedProcedure
      .input(z.object({ name: z.string().min(1).max(120), email: z.string().email().max(320) }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { venueSettings } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [s] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        const existing = (s?.staffEmails as Array<{ id: string; name: string; email: string }> | null) ?? [];
        const normalizedEmail = input.email.trim().toLowerCase();
        if (existing.some(x => x.email.toLowerCase() === normalizedEmail)) {
          throw new TRPCError({ code: 'CONFLICT', message: 'That email is already on the list.' });
        }
        const next = [...existing, {
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          name: input.name.trim(),
          email: normalizedEmail,
        }];
        if (s) {
          await db.update(venueSettings).set({ staffEmails: next, updatedAt: new Date() })
            .where(eq(venueSettings.ownerId, ctx.user.id));
        } else {
          await db.insert(venueSettings).values({ ownerId: ctx.user.id, staffEmails: next });
        }
        return next;
      }),
    // Bulk-add staff from a pasted blob. We're deliberately loose with the
    // input — accept any free-form text, pull every plausible email out, and
    // try to grab a name from the same line (e.g. "Joe Bloggs <joe@x.com>"
    // or "Joe Bloggs - joe@x.com"). Duplicates (against the existing list
    // and within the paste) are dropped silently. Returns the added rows so
    // the UI can show "Added 5 staff (2 duplicates skipped)".
    addBulk: protectedProcedure
      .input(z.object({ text: z.string().min(1).max(50_000) }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { venueSettings } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [s] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        const existing = (s?.staffEmails as Array<{ id: string; name: string; email: string }> | null) ?? [];
        const existingEmails = new Set(existing.map(x => x.email.toLowerCase()));

        const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
        // Split on commas/semicolons/newlines first to keep names with their
        // emails (e.g. "Joe Bloggs <joe@x.com>, Sam Smith sam@x.com").
        const segments = input.text.split(/[\n;,]+/).map(s => s.trim()).filter(Boolean);
        const added: Array<{ id: string; name: string; email: string }> = [];
        const seenInBatch = new Set<string>();
        let skippedDuplicates = 0;
        let skippedInvalid = 0;

        for (const seg of segments) {
          const matches = seg.match(emailRe);
          if (!matches || matches.length === 0) { skippedInvalid++; continue; }
          for (const rawEmail of matches) {
            const email = rawEmail.toLowerCase();
            if (existingEmails.has(email) || seenInBatch.has(email)) { skippedDuplicates++; continue; }
            // Best-effort name extraction: strip the email + common
            // separators (< > ( ) - – | :) and trim whatever's left. Fall
            // back to the local-part of the address.
            const nameGuess = seg
              .replace(rawEmail, '')
              .replace(/[<>(),;:|\-–"]+/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            const name = (nameGuess || email.split('@')[0] || 'Staff').slice(0, 120);
            seenInBatch.add(email);
            added.push({
              id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${added.length}`,
              name,
              email,
            });
          }
        }

        if (added.length === 0) {
          return { added: [], total: existing.length, skippedDuplicates, skippedInvalid };
        }
        const next = [...existing, ...added];
        if (s) {
          await db.update(venueSettings).set({ staffEmails: next, updatedAt: new Date() })
            .where(eq(venueSettings.ownerId, ctx.user.id));
        } else {
          await db.insert(venueSettings).values({ ownerId: ctx.user.id, staffEmails: next });
        }
        return { added, total: next.length, skippedDuplicates, skippedInvalid };
      }),
    remove: protectedProcedure
      .input(z.object({ id: z.string() }))
      .mutation(async ({ ctx, input }) => {
        const { getDb } = await import('./db');
        const { venueSettings } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const [s] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ctx.user.id)).limit(1);
        const existing = (s?.staffEmails as Array<{ id: string; name: string; email: string }> | null) ?? [];
        const next = existing.filter(x => x.id !== input.id);
        await db.update(venueSettings).set({ staffEmails: next, updatedAt: new Date() })
          .where(eq(venueSettings.ownerId, ctx.user.id));
        return next;
      }),
  }),
  // ─── Account Logins ──────────────────────────────────────────────────────
  // Email/password logins that share the current user's workspace. Admin-only:
  // any user with role === 'admin' can add, remove, or reset passwords for
  // additional people who log in to the same data.
  accountLogins: router({
    list: protectedProcedure
      .query(async ({ ctx }) => {
        { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
        if (ctx.user.role !== 'admin') throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin only.' });
        const { getDb } = await import('./db');
        const { users: usersTable } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) return [];
        const rows = await db.select({
          id: usersTable.id,
          name: usersTable.name,
          email: usersTable.email,
          lastSignedIn: usersTable.lastSignedIn,
          createdAt: usersTable.createdAt,
          isStaff: usersTable.isStaff,
        }).from(usersTable).where(eq(usersTable.workspaceOwnerId, ctx.user.id));
        return rows;
      }),
    create: protectedProcedure
      .input(z.object({
        email: z.string().email().max(320),
        name: z.string().min(1).max(120),
        password: z.string().min(8).max(200),
        // Restricted staff login: upcoming events + runsheets, nothing else.
        isStaff: z.boolean().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
        if (ctx.user.role !== 'admin') throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin only.' });
        const bcrypt = await import('bcryptjs');
        const { getDb } = await import('./db');
        const { users: usersTable } = await import('../drizzle/schema');
        const { eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const normalizedEmail = input.email.trim().toLowerCase();
        const existing = await db.select().from(usersTable).where(eq(usersTable.email, normalizedEmail)).limit(1);
        if (existing[0]) throw new TRPCError({ code: 'CONFLICT', message: 'A user with that email already exists.' });
        const passwordHash = await bcrypt.hash(input.password, 10);
        // openId is the platform's unique identity key. Local-only logins
        // get a `login-<n>` prefix so they never collide with OAuth openIds.
        const openId = `login-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        const [created] = await db.insert(usersTable).values({
          openId,
          name: input.name.trim(),
          email: normalizedEmail,
          loginMethod: 'local',
          // A staff login must NOT be 'admin' — that role gates the account
          // management procedures, and a staff member who could mint logins
          // could hand themselves full access.
          role: input.isStaff ? 'user' : 'admin',
          passwordHash,
          workspaceOwnerId: ctx.user.id,
          isStaff: input.isStaff === true,
        }).returning({ id: usersTable.id, email: usersTable.email, name: usersTable.name });
        return created;
      }),
    setPassword: protectedProcedure
      .input(z.object({ id: z.number(), password: z.string().min(8).max(200) }))
      .mutation(async ({ ctx, input }) => {
        { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
        if (ctx.user.role !== 'admin') throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin only.' });
        const bcrypt = await import('bcryptjs');
        const { getDb } = await import('./db');
        const { users: usersTable } = await import('../drizzle/schema');
        const { and, eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const passwordHash = await bcrypt.hash(input.password, 10);
        // Only allow updating passwords for logins that belong to *this*
        // workspace — never another admin's people.
        const result = await db.update(usersTable).set({ passwordHash })
          .where(and(eq(usersTable.id, input.id), eq(usersTable.workspaceOwnerId, ctx.user.id)))
          .returning({ id: usersTable.id });
        if (!result[0]) throw new TRPCError({ code: 'NOT_FOUND', message: 'Login not found.' });
        return { success: true };
      }),
    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ ctx, input }) => {
        { const { assertAccountManager } = await import('./_core/trpc'); assertAccountManager(ctx); }
        if (ctx.user.role !== 'admin') throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin only.' });
        const { getDb } = await import('./db');
        const { users: usersTable } = await import('../drizzle/schema');
        const { and, eq } = await import('drizzle-orm');
        const db = await getDb();
        if (!db) throw new Error('DB not available');
        const result = await db.delete(usersTable)
          .where(and(eq(usersTable.id, input.id), eq(usersTable.workspaceOwnerId, ctx.user.id)))
          .returning({ id: usersTable.id });
        if (!result[0]) throw new TRPCError({ code: 'NOT_FOUND', message: 'Login not found.' });
        return { success: true };
      }),
  }),

  // ─── Staff notifications (the bell) ─────────────────────────────────────────
  notifications: router({
    list: protectedProcedure
      .input(z.object({ limit: z.number().int().min(1).max(100).optional() }).optional())
      .query(async ({ ctx, input }) => {
        const { listNotifications } = await import('./notify');
        return listNotifications(ctx.user.id, input?.limit ?? 30);
      }),
    unreadCount: protectedProcedure.query(async ({ ctx }) => {
      const { countUnreadNotifications } = await import('./notify');
      return countUnreadNotifications(ctx.user.id);
    }),
    // id = one alert; leadId = every alert about that enquiry (it's been
    // opened, so they've been seen); neither = mark everything read.
    markRead: protectedProcedure
      .input(z.object({ id: z.number().optional(), leadId: z.number().optional() }))
      .mutation(async ({ ctx, input }) => {
        const { markNotificationsRead } = await import('./notify');
        await markNotificationsRead(ctx.user.id, input.id, input.leadId);
        return { success: true };
      }),
  }),

  // ─── Speed-to-lead + automatic follow-ups (Settings → Follow-ups) ──────────
  followUps: followUpsRouter,
});
export type AppRouter = typeof appRouter;
