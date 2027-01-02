import {
  integer, pgEnum, pgTable, text, timestamp,
  varchar, decimal, boolean, bigint, json, jsonb, serial, uniqueIndex, index
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ─── Enums ────────────────────────────────────────────────────────────────────
export const userRoleEnum = pgEnum("user_role", ["user", "admin"]);
export const leadStatusEnum = pgEnum("lead_status", ["new", "contacted", "proposal_sent", "negotiating", "booked", "lost", "cancelled"]);
export const proposalStatusEnum = pgEnum("proposal_status", ["draft", "sent", "viewed", "accepted", "declined", "expired"]);
export const bookingStatusEnum = pgEnum("booking_status", ["confirmed", "tentative", "cancelled", "finished"]);
export const leadActivityTypeEnum = pgEnum("lead_activity_type", ["note", "status_change", "proposal_sent", "email", "call", "booking_created"]);
export const menuPackageTypeEnum = pgEnum("menu_package_type", ["food", "beverages", "food_and_beverages"]);
export const paymentTypeEnum = pgEnum("payment_type", ["deposit", "final", "partial", "refund", "other"]);
export const paymentMethodEnum = pgEnum("payment_method", ["bank_transfer", "cash", "credit_card", "eftpos", "other"]);
export const fnbSectionEnum = pgEnum("fnb_section", ["foh", "kitchen"]);
export const barOptionEnum = pgEnum("bar_option", ["bar_tab", "cash_bar", "bar_tab_then_cash", "unlimited"]);
export const communicationTypeEnum = pgEnum("communication_type", ["note", "email", "call", "sms", "meeting"]);
export const communicationDirectionEnum = pgEnum("communication_direction", ["inbound", "outbound", "internal"]);
export const contractStatusEnum = pgEnum("contract_status", ["draft", "sent", "signed", "declined", "expired"]);
export const eventBudgetTypeEnum = pgEnum("event_budget_type", ["income", "expense"]);
export const equipmentStatusEnum = pgEnum("equipment_status", ["needed", "confirmed", "delivered", "returned"]);
export const menuCategoryTypeEnum = pgEnum("menu_category_type", ["food", "drink"]);
export const menuItemPricingTypeEnum = pgEnum("menu_item_pricing_type", ["per_person", "per_item"]);

// ─── Users (venue staff / owners) ────────────────────────────────────────────
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: userRoleEnum("role").default("user").notNull(),
  // bcrypt hash for users created via the Account Logins admin UI. NULL for
  // OAuth users and the original ADMIN_PASSWORD bootstrap user.
  passwordHash: text("passwordHash"),
  // If set, this user is an additional login for another user's workspace —
  // when they sign in, the session is issued for the workspaceOwner so all
  // data scoping (which uses ctx.user.id) keeps working transparently.
  workspaceOwnerId: integer("workspaceOwnerId"),
  // Restricted login: sees upcoming events and runsheets, but no financials,
  // payments, settings or destructive actions. Enforced server-side in
  // _core/trpc.ts, not just hidden in the UI.
  isStaff: boolean("isStaff").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
  // When this user last loaded their dashboard (epoch ms). Drives the
  // "Since you were last here" feed (dashboard.sinceLastSeen). Null until the
  // first visit is recorded — treated as "nothing new yet". Migration 0097.
  lastSeenAt: bigint("lastSeenAt", { mode: "number" }),
  // Sessions signed before this are refused: "Sign out everywhere", or the
  // owner resetting this login's two-step sign-in. Migration 0120.
  sessionsValidAfter: timestamp("sessionsValidAfter"),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// ─── Venue Settings (single venue per account) ───────────────────────────────
export const venueSettings = pgTable("venue_settings", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  name: varchar("name", { length: 255 }).notNull().default("My Venue"),
  // Unique per venue: checked on save, and a unique index where the data allowed it (migration 0116).
  slug: varchar("slug", { length: 100 }).notNull().default("my-venue"),
  tagline: text("tagline"),
  description: text("description"),
  address: text("address"),
  city: varchar("city", { length: 100 }),
  phone: varchar("phone", { length: 50 }),
  email: varchar("email", { length: 320 }),
  website: varchar("website", { length: 500 }),
  logoUrl: text("logoUrl"),
  coverImageUrl: text("coverImageUrl"),
  primaryColor: varchar("primaryColor", { length: 20 }).default("#C8102E"),
  themeKey: varchar("themeKey", { length: 50 }).default("sage"),
  // ─── Brand Pack (BEO / Event Pack document branding) ───────────────────────
  // The venue's document accent colour. NULL = fall back to the editorial navy
  // so existing documents are unchanged until a venue opts in via the Brand
  // Pack settings panel.
  brandAccentColor: varchar("brandAccentColor", { length: 20 }),
  // Selected font pairing key (see BRAND_FONT_PAIRS in server/beoPdf.ts).
  // NULL = "editorial" (Spectral + Hanken Grotesk), the current default.
  brandFontKey: varchar("brandFontKey", { length: 50 }),
  leadFormTitle: varchar("leadFormTitle", { length: 255 }).default("Book Your Event"),
  leadFormSubtitle: text("leadFormSubtitle"),
  depositPercent: decimal("depositPercent", { precision: 5, scale: 2 }).default("25.00"),
  currency: varchar("currency", { length: 10 }).default("NZD"),
  smtpHost: varchar("smtpHost", { length: 255 }),
  smtpPort: integer("smtpPort").default(587),
  smtpUser: varchar("smtpUser", { length: 320 }),
  smtpPass: text("smtpPass"),
  smtpFromName: varchar("smtpFromName", { length: 255 }),
  smtpFromEmail: varchar("smtpFromEmail", { length: 320 }),
  smtpSecure: integer("smtpSecure").default(0),
  // ─── Email inbox (IMAP) ────────────────────────────────────────────────────
  // Read-only connection to the venue's mailbox so client replies land on the
  // enquiry timeline (server/inbox.ts polls it). imapPass is never returned to
  // the browser — see getVenueSettings / VENUE_SECRET_FIELDS. imapLastUid +
  // imapUidValidity are the poll cursor; reset whenever the account changes.
  imapEnabled: integer("imapEnabled").default(0),
  imapHost: varchar("imapHost", { length: 255 }),
  imapPort: integer("imapPort").default(993),
  imapSecure: integer("imapSecure").default(1),
  imapUser: varchar("imapUser", { length: 320 }),
  imapPass: text("imapPass"),
  imapFolder: varchar("imapFolder", { length: 255 }).default("INBOX"),
  imapLastUid: bigint("imapLastUid", { mode: "number" }),
  imapUidValidity: bigint("imapUidValidity", { mode: "number" }),
  imapLastCheckedAt: timestamp("imapLastCheckedAt"),
  imapLastError: text("imapLastError"),
  internalName: varchar("internalName", { length: 255 }),
  notificationEmail: varchar("notificationEmail", { length: 320 }),
  addressLine1: varchar("addressLine1", { length: 500 }),
  addressLine2: varchar("addressLine2", { length: 500 }),
  suburb: varchar("suburb", { length: 100 }),
  state: varchar("state", { length: 100 }),
  postcode: varchar("postcode", { length: 20 }),
  country: varchar("country", { length: 100 }).default("New Zealand"),
  timezone: varchar("timezone", { length: 100 }).default("Pacific/Auckland"),
  eventTimeStart: varchar("eventTimeStart", { length: 10 }).default("08:00"),
  eventTimeEnd: varchar("eventTimeEnd", { length: 10 }).default("22:00"),
  minGroupSize: integer("minGroupSize").default(0),
  // Date holds: when a hold reaches its expiry and this is on, the hold job
  // releases it (status back to what it was, date freed). Off = the venue is
  // only told the hold has lapsed.
  autoCancelTentative: integer("autoCancelTentative").default(1),
  // Default length of a new date hold, in days (the hold dialog can change it).
  defaultHoldDays: integer("defaultHoldDays").default(7),
  // Email the client a day before their hold expires. Off by default.
  holdClientReminderEnabled: integer("holdClientReminderEnabled").default(0),
  // Show money (payments received, F&B unit prices, how-it's-billed steps) on
  // the anonymous staff/shift portal links. Off by default so a shared link
  // never leaks payment figures; a venue opts in to collect balances on the
  // night (migration 0101).
  staffPortalShowMoney: integer("staffPortalShowMoney").default(0),
  bannerImageUrl: text("bannerImageUrl"),
  venueType: varchar("venueType", { length: 100 }),
  priceCategory: varchar("priceCategory", { length: 10 }).default("$$$"),
  aboutVenue: text("aboutVenue"),
  minEventDuration: varchar("minEventDuration", { length: 20 }).default("1 hour"),
  maxEventDuration: varchar("maxEventDuration", { length: 20 }).default("6 hours"),
  minLeadTime: varchar("minLeadTime", { length: 20 }).default("1 week"),
  maxLeadTime: varchar("maxLeadTime", { length: 20 }).default("6 months"),
  bufferTime: varchar("bufferTime", { length: 20 }).default("30 minutes"),
  operatingHours: text("operatingHours"),
  customStatuses: text("customStatuses"),
  customDietaryOptions: text("customDietaryOptions"),
  customSetupTemplates: text("customSetupTemplates"),
  automatedTaskRules: text("automatedTaskRules"),
  formFont: varchar("formFont", { length: 50 }).default("inter"),
  formGalleryImages: text("formGalleryImages"),
  customFormFields: text("customFormFields"),
  logoScale: integer("logoScale").default(100),
  galleryPhotoHeight: integer("galleryPhotoHeight").default(128),
  formPageBg: varchar("formPageBg", { length: 20 }).default("#f8f5f0"),
  formPageBgImage: text("formPageBgImage"),
  formCardBg: varchar("formCardBg", { length: 20 }).default("#ffffff"),
  formButtonColor: varchar("formButtonColor", { length: 20 }),
  formSuccessMessage: text("formSuccessMessage"),
  // Auto-reply sent to the enquirer the moment they submit the form (needs
  // SMTP configured). On by default; the message is an optional custom intro
  // line that replaces the default "thanks, we'll be in touch" copy.
  enquiryAutoReplyEnabled: integer("enquiryAutoReplyEnabled").default(1),
  enquiryAutoReplyMessage: text("enquiryAutoReplyMessage"),
  // Confirmation email to the client when they accept a proposal online
  // (needs SMTP). On by default — it answers the client's own action.
  proposalAcceptEmailEnabled: integer("proposalAcceptEmailEnabled").default(1),
  // Optional per-venue custom HTML for the proposal document — pasted/edited in
  // Settings → Brand Pack. When enabled, the client proposal page and the PDF
  // render this branded HTML (with {{token}} and {{block}} substitution)
  // instead of the built-in layout. Null/off = the built-in layout (migration
  // 0103). Scalars are HTML-escaped and the HTML is sanitised before the
  // venue's data is merged in, so a pasted template can't inject script.
  proposalTemplateHtml: text("proposalTemplateHtml"),
  proposalTemplateEnabled: integer("proposalTemplateEnabled").default(0),
  // Enquiry form shows booked / busy dates on its date picker (dates and
  // states only — never who booked). On by default.
  showAvailabilityOnForm: integer("showAvailabilityOnForm").default(1),
  // Walkthroughs the enquirer can book on the thank-you screen. Slots are
  // generated server-side in Pacific/Auckland from these settings, minus
  // other walkthroughs and times an event is running.
  //   walkthroughDays: comma-separated JS weekdays (0 = Sun … 6 = Sat)
  walkthroughEnabled: integer("walkthroughEnabled").default(1),
  walkthroughDays: varchar("walkthroughDays", { length: 20 }).default("2,3,4,5,6"),
  walkthroughStart: varchar("walkthroughStart", { length: 5 }).default("10:00"),
  walkthroughEnd: varchar("walkthroughEnd", { length: 5 }).default("16:00"),
  walkthroughSlotMinutes: integer("walkthroughSlotMinutes").default(30),
  walkthroughDaysAhead: integer("walkthroughDaysAhead").default(14),
  // The older Now Book It connection (booking widget + inbound webhook),
  // removed. Nothing reads these any more and they are never sent to the
  // browser; migration 0110 cleared the key, webhook secret and switch.
  // Kept (not dropped) so no data is lost. The new connection is
  // nbi_connections below.
  nbiApiKey: text("nbiApiKey"),
  nbiVenueId: varchar("nbiVenueId", { length: 100 }),
  nbiAccountId: varchar("nbiAccountId", { length: 100 }),
  nbiServiceId: varchar("nbiServiceId", { length: 100 }),
  // NBI section/area to drop bookings into (e.g. "Bar Area Level 1"). Optional —
  // if null we fall back to NBI's first available section for the picked service.
  nbiSectionId: varchar("nbiSectionId", { length: 100 }),
  nbiSyncEnabled: integer("nbiSyncEnabled").default(0),
  // JSON array of space-to-service mappings so different venue spaces push
  // to the correct NBI service/section.
  // Shape: [{ spaceName: string, serviceId: string, sectionId: string }]
  nbiServiceMappings: text("nbiServiceMappings"),
  // Was the secret in the old inbound webhook's address
  // (/api/webhook/nowbookit/<secret>), which now answers 410 Gone.
  nbiWebhookSecret: varchar("nbiWebhookSecret", { length: 64 }),
  emailSignature: text("emailSignature"),
  emailSignatureLogo: text("emailSignatureLogo"),
  // Saved email-signature profiles the sender picks from when composing. Each:
  // { id, label, fromName, replyTo?, signature?, signatureLogo? }. Keeps the
  // venue's single authenticated SMTP account, but lets the From display name,
  // Reply-To address and appended signature vary per sender/team member.
  emailSignatures: jsonb("emailSignatures"),
  customCourses: text("customCourses"),
  shiftSections: text("shiftSections"),
  // Saved staff email distribution list — used by the runsheet "email staff
  // briefing" modal. Shape: Array<{ id: string, name: string, email: string }>.
  staffEmails: jsonb("staffEmails"),
  // Free-text "how to pay" message — shown on the runsheet running-total
  // block, the live staff shift link, and the BEO PDF so everyone sees the
  // same instructions (e.g. "Bank transfer to 12-3456-7890123-00 by event date").
  paymentInstructions: text("paymentInstructions"),
  // BEO sections the venue has switched off in "Choose print sections"
  // (comma-separated keys, e.g. "financials,menus"). Stored on the venue, not
  // in one browser, so everyone who downloads a BEO gets the same document.
  beoPrintHide: text("beoPrintHide"),
  // Editable template for the bulk "Email staff briefing" send from the
  // runsheet. Body supports {eventTitle}, {eventDate}, {runsheetUrl},
  // {venueName} placeholders. Null = fall back to the built-in default.
  staffBriefingSubject: text("staffBriefingSubject"),
  staffBriefingBody: text("staffBriefingBody"),
  // Venue alerts (the bell). Email copies go to notificationEmail unless
  // switched off here; alertEmailKinds is { [kind]: false } for kinds muted
  // individually (missing = emailed).
  alertEmailsEnabled: integer("alertEmailsEnabled").default(1),
  alertEmailKinds: jsonb("alertEmailKinds"),
  // Alert when a new enquiry has had no reply for N business hours.
  replyOverdueEnabled: integer("replyOverdueEnabled").default(1),
  replyOverdueHours: integer("replyOverdueHours").default(2),
  // Automatic client follow-up emails, keyed by sequence (see
  // shared/followUpSequences.ts). Null = every sequence off, built-in wording.
  followUpSequences: jsonb("followUpSequences"),
  // JSON array of event types that recur yearly (e.g. ["Birthday",
  // "Christmas party"]) for the "Same time next year" win-back list. Null =
  // the built-in defaults in shared/winBack.ts.
  winBackAnnualTypes: text("winBackAnnualTypes"),
  // When the one-screen "welcome to VenueFlowHQ" intro was dismissed, per
  // account. Null = never seen (a brand-new self-serve signup), so it shows
  // once and then stays dismissed.
  welcomeSeenAt: timestamp("welcomeSeenAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});

export type VenueSettings = typeof venueSettings.$inferSelect;

// ─── Event Spaces (rooms within the venue) ───────────────────────────────────
export const eventSpaces = pgTable("event_spaces", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  minCapacity: integer("minCapacity"),
  maxCapacity: integer("maxCapacity"),
  minSpend: decimal("minSpend", { precision: 10, scale: 2 }),
  // Price guidance for the enquiry form: an optional higher Fri/Sat minimum
  // and a "packages from $X per person". Only shown publicly when
  // showPricingOnForm is on — off by default, so nothing leaks unasked.
  minSpendWeekend: decimal("minSpendWeekend", { precision: 10, scale: 2 }),
  packagesFromPp: decimal("packagesFromPp", { precision: 10, scale: 2 }),
  showPricingOnForm: boolean("showPricingOnForm").default(false).notNull(),
  // Custom calendar colour, as #RRGGBB. Null = pick one automatically from the
  // space name (migration 0102).
  color: varchar("color", { length: 9 }),
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type EventSpace = typeof eventSpaces.$inferSelect;

// ─── Contacts (client CRM) ───────────────────────────────────────────────────
export const contacts = pgTable("contacts", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  firstName: varchar("firstName", { length: 100 }).notNull(),
  lastName: varchar("lastName", { length: 100 }),
  email: varchar("email", { length: 320 }).notNull(),
  phone: varchar("phone", { length: 50 }),
  company: varchar("company", { length: 255 }),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});

export type Contact = typeof contacts.$inferSelect;
export type InsertContact = typeof contacts.$inferInsert;

// ─── Leads (event enquiries) ─────────────────────────────────────────────────
export const leads = pgTable("leads", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  contactId: integer("contactId"),
  firstName: varchar("firstName", { length: 100 }).notNull(),
  lastName: varchar("lastName", { length: 100 }),
  email: varchar("email", { length: 320 }).notNull(),
  phone: varchar("phone", { length: 50 }),
  company: varchar("company", { length: 255 }),
  eventType: varchar("eventType", { length: 100 }),
  eventDate: timestamp("eventDate"),
  eventEndDate: timestamp("eventEndDate"),
  // The client chose "no date yet" on the enquiry form — a deliberate answer,
  // distinct from simply leaving the date blank. Shown as "Date TBC".
  dateFlexible: boolean("dateFlexible").default(false),
  guestCount: integer("guestCount"),
  // Qualifying answers from the enquiry form: seated/cocktail/both, and a
  // budget BRACKET (under_5k · 5_10k · 10_20k · 20k_plus). The bracket is the
  // qualifier — big budgets aren't scared of the question, small ones
  // self-select out — while the legacy free-number `budget` stays for old data.
  eventFormat: varchar("eventFormat", { length: 20 }),
  budgetRange: varchar("budgetRange", { length: 20 }),
  // The enquiry form's event-type-specific follow-up answer (e.g. "On site
  // too" for a wedding's ceremony question, or free text for "Something
  // else") — kept separate from `message` so it stays queryable per type.
  eventDetail: varchar("eventDetail", { length: 255 }),
  // Corporate enquiries only: where to send the invoice (accounts email or
  // PO number), separate from `message` for the same reason as eventDetail.
  invoicingNote: varchar("invoicingNote", { length: 255 }),
  // Walkthroughs are requested, then confirmed by the venue. The request is
  // what the client asked for on the thank-you screen ("Tue 14 Oct or Thu 16
  // Oct · Morning"); walkthroughAt + walkthroughSlot (its label, e.g. "Tue 14
  // Oct, 10:30am") are only set once staff confirm a real time.
  walkthroughRequest: text("walkthroughRequest"),
  walkthroughRequestedAt: timestamp("walkthroughRequestedAt"),
  walkthroughSlot: varchar("walkthroughSlot", { length: 60 }),
  walkthroughAt: timestamp("walkthroughAt"),
  spaceId: integer("spaceId"),
  spaceName: varchar("spaceName", { length: 255 }),
  budget: decimal("budget", { precision: 10, scale: 2 }),
  minimumSpend: decimal("minimumSpend", { precision: 10, scale: 2 }),
  message: text("message"),
  status: text("status").default("new").notNull(),
  assignedTo: integer("assignedTo"),
  source: varchar("source", { length: 100 }).default("lead_form"),
  // Ad-click attribution, captured by the embed loader (embed.js) from the
  // PARENT page's URL at load time — the iframe itself can't see it,
  // cross-origin. Lets a venue answer "did this enquiry come from an ad,
  // and which one?" even if they never wire up conversion tracking.
  gclid: varchar("gclid", { length: 255 }),
  gbraid: varchar("gbraid", { length: 255 }),
  wbraid: varchar("wbraid", { length: 255 }),
  // Where the ad click landed on the venue's site (origin + path only) and
  // when, passed in by the venue's page. Used for the Google Ads booking
  // conversion export (shared/adAttribution.ts).
  landingPage: varchar("landingPage", { length: 500 }),
  adClickAt: timestamp("adClickAt"),
  fbclid: varchar("fbclid", { length: 255 }),
  utmSource: varchar("utmSource", { length: 255 }),
  utmMedium: varchar("utmMedium", { length: 255 }),
  utmCampaign: varchar("utmCampaign", { length: 255 }),
  utmTerm: varchar("utmTerm", { length: 255 }),
  utmContent: varchar("utmContent", { length: 255 }),
  internalNotes: text("internalNotes"),
  followUpDate: timestamp("followUpDate"),
  // Date hold: the lead "holds" its date and space while status is
  // `tentative` and holdUntil is in the future. statusBeforeHold is what the
  // lead goes back to when the hold is released; holdReminderSentAt stops the
  // expiry job emailing the client twice for the same hold.
  holdUntil: timestamp("holdUntil"),
  holdNote: text("holdNote"),
  statusBeforeHold: text("statusBeforeHold"),
  holdReminderSentAt: timestamp("holdReminderSentAt"),
  readAt: timestamp("readAt"),
  // Speed-to-lead: the first time staff responded (an email sent from the
  // app, a proposal sent, or a manual status change away from "new").
  // Automated emails never set it.
  firstResponseAt: timestamp("firstResponseAt"),
  // The last time the client emailed us (set by two-way email). Automatic
  // follow-ups stop once the client has replied after a step's trigger.
  lastInboundAt: timestamp("lastInboundAt"),
  // The last email staff sent this client from the app (not automated ones).
  lastStaffEmailAt: timestamp("lastStaffEmailAt"),
  // The last time someone at the venue replied, by any route: an email from
  // VenueFlow, a proposal, or "Mark as replied" after a phone call or an email
  // from their own inbox (server/venueReply.ts). A client email newer than
  // this and the venue's latest email is still waiting on a reply
  // (clientWaitingSince in shared/needsReply.ts). Separate from
  // lastStaffEmailAt, which starts the "client hasn't replied" emails and
  // must not be set by a phone call.
  lastReplyAt: timestamp("lastReplyAt"),
  // "Stop automatic follow-ups for this lead" from the lead drawer.
  followUpsPaused: boolean("followUpsPaused").default(false).notNull(),
  // Bumped whenever something happens on the lead (an activity is logged, its
  // status changes, an email goes out). Drives "gone quiet" — updatedAt was
  // never touched after creation, so it couldn't.
  lastActivityAt: timestamp("lastActivityAt").defaultNow(),
  // First time the venue replied (outbound email, call or status change).
  // Null on a new enquiry nobody has answered yet — see shared/needsReply.ts.
  respondedAt: timestamp("respondedAt"),
  // Why the enquiry was lost — one of LOST_REASONS in shared/lostReasons.ts
  // (price, date_unavailable, …), plus an optional free-text note. Cleared
  // when the lead moves back out of `lost`.
  lostReason: varchar("lostReason", { length: 40 }),
  lostReasonNote: text("lostReasonNote"),
  // Last time a win-back email went to this lead. A lead is never sent
  // another win-back within 90 days of this.
  lastWinBackAt: timestamp("lastWinBackAt"),
  // A step-1 (partial) enquiry only: the last "still here" ping from the
  // visitor's open form on step 2 (leads.touchPartial). The Unfinished alert
  // counts its 20 minutes from this, capped (shared/enquiryTiming.ts). Never
  // touches updatedAt or lastActivityAt, which "gone quiet" reads.
  partialSeenAt: timestamp("partialSeenAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});

export type Lead = typeof leads.$inferSelect;
export type InsertLead = typeof leads.$inferInsert;

// ─── Proposals ───────────────────────────────────────────────────────────────
export const proposals = pgTable("proposals", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  leadId: integer("leadId").notNull(),
  contactId: integer("contactId"),
  publicToken: varchar("publicToken", { length: 64 }).notNull().unique(),
  title: varchar("title", { length: 255 }).notNull(),
  status: proposalStatusEnum("status").default("draft").notNull(),
  eventDate: timestamp("eventDate"),
  eventEndDate: timestamp("eventEndDate"),
  guestCount: integer("guestCount"),
  spaceName: varchar("spaceName", { length: 255 }),
  subtotalNzd: decimal("subtotalNzd", { precision: 10, scale: 2 }),
  taxPercent: decimal("taxPercent", { precision: 5, scale: 2 }).default("15.00"),
  taxNzd: decimal("taxNzd", { precision: 10, scale: 2 }),
  totalNzd: decimal("totalNzd", { precision: 10, scale: 2 }),
  depositPercent: decimal("depositPercent", { precision: 5, scale: 2 }).default("25.00"),
  depositNzd: decimal("depositNzd", { precision: 10, scale: 2 }),
  introMessage: text("introMessage"),
  lineItems: text("lineItems"),
  termsAndConditions: text("termsAndConditions"),
  internalNotes: text("internalNotes"),
  sentAt: timestamp("sentAt"),
  // When the proposal was actually emailed to the client. Null means it was
  // marked "sent" (the link is live) but no email went out — SMTP wasn't set
  // up, the lead had no email, or the send failed. "Sent" must not imply
  // "delivered" (migration 0100).
  emailedAt: timestamp("emailedAt"),
  viewedAt: timestamp("viewedAt"),
  respondedAt: timestamp("respondedAt"),
  expiresAt: timestamp("expiresAt"),
  clientMessage: text("clientMessage"),
  // Optional "why" the client gave when declining on the public proposal page.
  declineReason: text("declineReason"),
  // Menu packages offered as a choice, not added together (migration 0091).
  menuChoice: boolean("menuChoice").default(false).notNull(),
  // For a proposal that has gone out, what each of its menu package lines
  // showed: the package it stood for then (null: none), its description, the
  // client's menu, the kitchen's menu and the price. Taken when it's sent,
  // saved or accepted, and before any package change in Settings, so the
  // client's page, PDF and BEO keep what was sent. Sending again refreshes it
  // (server/proposalMenus.ts, shared/proposalPackages.ts, migration 0119).
  packageMenus: json("packageMenus").$type<Array<{
    line: string; packageId?: number | null; description: string | null; menu: string | null;
    kitchenMenu?: string | null; pricePerHead?: string | null; customPriceLabel?: string | null;
  }>>(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => ({
  // Migration 0086.
  leadIdx: index("proposals_lead_idx").on(t.leadId),
}));

export type Proposal = typeof proposals.$inferSelect;

// Photos on a proposal (migration 0092). Kept in the database because the
// server's disk doesn't survive a deploy; resized in the browser first.
export const proposalPhotos = pgTable("proposal_photos", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  proposalId: integer("proposalId").notNull(),
  contentType: varchar("contentType", { length: 50 }).notNull(),
  data: text("data").notNull(), // base64
  caption: varchar("caption", { length: 255 }),
  sortOrder: integer("sortOrder").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  proposalIdx: index("proposal_photos_proposal_idx").on(t.proposalId),
}));
export type InsertProposal = typeof proposals.$inferInsert;

// ─── Bookings (confirmed events) ─────────────────────────────────────────────
export const bookings = pgTable("bookings", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  leadId: integer("leadId"),
  proposalId: integer("proposalId"),
  contactId: integer("contactId"),
  firstName: varchar("firstName", { length: 100 }).notNull(),
  lastName: varchar("lastName", { length: 100 }),
  email: varchar("email", { length: 320 }).notNull(),
  eventType: varchar("eventType", { length: 100 }),
  eventDate: timestamp("eventDate").notNull(),
  eventEndDate: timestamp("eventEndDate"),
  guestCount: integer("guestCount"),
  spaceName: varchar("spaceName", { length: 255 }),
  totalNzd: decimal("totalNzd", { precision: 10, scale: 2 }),
  depositNzd: decimal("depositNzd", { precision: 10, scale: 2 }),
  depositPaid: boolean("depositPaid").default(false).notNull(),
  // Last time a deposit request was emailed to the client from VenueFlow
  // (payments.requestDeposit) — drives Payments → Deposits. Xero deposit
  // invoices are tracked in xero_invoices instead.
  depositRequestedAt: timestamp("depositRequestedAt"),
  // When false, this booking does not require a deposit at all — the
  // pending warning is hidden and syncDepositPaidFlag won't flip the
  // paid flag from incoming payments. Default true preserves prior
  // behaviour for existing rows.
  depositRequired: boolean("depositRequired").default(true).notNull(),
  minimumSpend: decimal("minimumSpend", { precision: 10, scale: 2 }),
  // Payment-workflow tracking for the Payments board. Bar Franco's terms run
  // two separate money streams per event on top of the deposit: food is
  // invoiced/paid before the event, drinks settle on the night or by invoice
  // (with the deposit deducted off the drinks bill). These track where each
  // stream is at so the team can see who to invoice / who's paid at a glance.
  //   foodStatus:   'to_invoice' | 'invoiced' | 'paid'
  //   drinksStatus: 'on_night' | 'to_invoice' | 'invoiced' | 'paid'  (null → inferred from bar option)
  foodStatus: varchar("foodStatus", { length: 20 }).default("to_invoice").notNull(),
  drinksStatus: varchar("drinksStatus", { length: 20 }),
  // ── Billing TERMS, as distinct from the payment PROGRESS above ──────────
  // The statuses above answer "has the money arrived yet". These answer "how
  // is this event supposed to be charged", which is a decision made up front
  // and printed on the BEO for floor staff.
  //
  // They had to be separated: once drinksStatus was moved to 'invoiced', the
  // BEO could no longer tell anyone the bar was meant to be settled on the
  // night, so it printed the opposite of the payment note beside it.
  //   billingFood:           'invoiced_prior' | 'on_night' | 'in_minimum' | 'none' | 'contra' | 'custom'
  //   billingDrinks:         'invoiced_after' | 'on_night' | 'prepaid_tab' | 'cash_bar' | 'tab_then_cash' | 'contra' | 'custom'
  //   billingDepositApplied: 'drinks' | 'food' | 'total' | 'none'
  // Null means "not chosen yet" and falls back to the previous hardcoded
  // wording, so existing events read exactly as they did before.
  billingFood: varchar("billingFood", { length: 24 }),
  billingDrinks: varchar("billingDrinks", { length: 24 }),
  billingDepositApplied: varchar("billingDepositApplied", { length: 16 }),
  // The sentence printed when food / drinks billing is 'custom'.
  billingFoodCustom: text("billingFoodCustom"),
  billingDrinksCustom: text("billingDrinksCustom"),
  // One optional sentence for the event that fits none of the presets.
  billingNote: text("billingNote"),
  status: bookingStatusEnum("status").default("confirmed").notNull(),
  // First time the booking became confirmed. Set by a database trigger
  // (migration 0082) so every way of confirming a booking records it.
  confirmedAt: timestamp("confirmedAt"),
  notes: text("notes"),
  // Set by the older Now Book It connection (removed) on events its widget
  // sent or its webhook imported. Kept: the new connection leaves those
  // events alone (server/nbi/plan.ts, "legacy").
  nbiBookingId: varchar("nbiBookingId", { length: 100 }),
  // Now Book It POS connection (migration 0111): notes that appear on this
  // event's booking there, and tables chosen for this event only (null = the
  // tables its spaces take, Settings → Integrations → Now Book It).
  nbiNotes: text("nbiNotes"),
  nbiTableIds: jsonb("nbiTableIds").$type<string[] | null>(),
  // From the Overview's old "Record actual spend" prompt (removed). No screen
  // reads or writes these now; kept so the figures already typed stay saved.
  actualSpend: decimal("actualSpend", { precision: 10, scale: 2 }),
  actualSpendNotes: text("actualSpendNotes"),
  actualSpendRecordedAt: timestamp("actualSpendRecordedAt"),
  spendPromptDismissedAt: timestamp("spendPromptDismissedAt"),
  beoShareToken: varchar("beoShareToken", { length: 64 }).unique(),
  // Set when a client accepted a proposal for a date/space that was already
  // taken. The public accept is never blocked; the venue is alerted instead.
  clashFlaggedAt: timestamp("clashFlaggedAt"),
  // Details the client confirms from their portal (migration 0105): the
  // guaranteed final guest count, dietaries (JSON [{name,count,notes}]), a free
  // note, and when they submitted. Kept separate from the planning guestCount.
  finalGuestCount: integer("finalGuestCount"),
  clientDietaries: text("clientDietaries"),
  clientDetailNotes: text("clientDetailNotes"),
  clientDetailsSubmittedAt: bigint("clientDetailsSubmittedAt", { mode: "number" }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => ({
  // Migration 0085.
  ownerIdx: index("bookings_owner_idx").on(t.ownerId),
  leadIdx: index("bookings_lead_idx").on(t.leadId),
}));

export type Booking = typeof bookings.$inferSelect;
export type InsertBooking = typeof bookings.$inferInsert;

// ─── Lead Activity Log ────────────────────────────────────────────────────────
export const leadActivity = pgTable("lead_activity", {
  id: serial("id").primaryKey(),
  leadId: integer("leadId").notNull(),
  ownerId: integer("ownerId").notNull(),
  type: leadActivityTypeEnum("type").notNull(),
  content: text("content"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  leadIdx: index("lead_activity_lead_idx").on(t.leadId), // migration 0085
}));

export type LeadActivity = typeof leadActivity.$inferSelect;

// ─── Menu Packages ────────────────────────────────────────────────────────────
export const menuPackages = pgTable("menu_packages", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  type: menuPackageTypeEnum("type").default("food").notNull(),
  pricePerHead: decimal("pricePerHead", { precision: 10, scale: 2 }),
  // Optional free-text price override (e.g. "$1500 flat" or "POA"). When set,
  // it is shown instead of the per-head price in displays.
  customPriceLabel: varchar("customPriceLabel", { length: 120 }),
  // Long-form plain-text body used by chefs/staff — e.g. the full set menu
  // formatted with line breaks. Kept as plain text on purpose so paste from
  // Word/Google Docs is preserved verbatim.
  chefNotes: text("chefNotes"),
  // Optional staff-accessible PDF (e.g. printable menu). Path returned by
  // /api/upload-pdf — always shaped like "/uploads/<name>.pdf".
  pdfUrl: varchar("pdfUrl", { length: 500 }),
  pdfName: varchar("pdfName", { length: 255 }),
  isActive: boolean("isActive").default(true).notNull(),
  // Pricing-line texts this package had before a rename or a change of kind
  // (shared/proposalPackages.ts packageLines), so old proposals still match it.
  previousLines: json("previousLines").$type<string[]>(),
  // Set when the package is deleted in Settings: hidden there and off new
  // proposals, but kept so proposals and BEOs that have it still show it.
  archivedAt: timestamp("archivedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type MenuPackage = typeof menuPackages.$inferSelect;
export type InsertMenuPackage = typeof menuPackages.$inferInsert;

// ─── Menu Items ───────────────────────────────────────────────────────────────
export const menuItems = pgTable("menu_items", {
  id: serial("id").primaryKey(),
  packageId: integer("packageId").notNull(),
  ownerId: integer("ownerId").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  dietaryNotes: varchar("dietaryNotes", { length: 255 }),
  category: varchar("category", { length: 100 }),
  portionSize: varchar("portionSize", { length: 100 }),
  sortOrder: integer("sortOrder").default(0).notNull(),
  // The Menu & Catalogue item (menu_category_items.id) this was picked from
  // in the package editor. Null on rows from before the editor.
  catalogueItemId: integer("catalogueItemId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
export type MenuItem = typeof menuItems.$inferSelect;
export type InsertMenuItem = typeof menuItems.$inferInsert;

// ─── Email Templates ──────────────────────────────────────────────────────────
export const emailTemplates = pgTable("email_templates", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  subject: varchar("subject", { length: 500 }).notNull(),
  body: text("body").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type EmailTemplate = typeof emailTemplates.$inferSelect;
export type InsertEmailTemplate = typeof emailTemplates.$inferInsert;

// ─── Runsheets ────────────────────────────────────────────────────────────────
export const runsheets = pgTable("runsheets", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  leadId: integer("leadId"),
  bookingId: integer("bookingId"),
  title: varchar("title", { length: 255 }).notNull(),
  eventDate: timestamp("eventDate"),
  venueName: varchar("venueName", { length: 255 }),
  spaceName: varchar("spaceName", { length: 255 }),
  guestCount: integer("guestCount"),
  eventType: varchar("eventType", { length: 100 }),
  notes: text("notes"),
  dietaries: json("dietaries").$type<{ name: string; count: number; notes?: string }[]>(),
  venueSetup: text("venueSetup"),
  // Concise structured setup line for the BEO booking band, e.g.
  // "Seated · 2 × tables of 8" — complements the rich-text venueSetup.
  setupSummary: varchar("setupSummary", { length: 255 }),
  footerText: text("footerText"),
  // Free-text kitchen/chef notes (mirrors the bar notes in drinksData) — shown
  // on the BEO and the live staff runsheet.
  kitchenNotes: text("kitchenNotes"),
  proposalId: integer("proposalId"),
  floorPlanId: integer("floorPlanId"),
  costItems: json("costItems").$type<{ _id?: string; label: string; qty: number; unitPrice: number; category?: string }[]>(),
  fnbColumns: json("fnbColumns").$type<{ dietary?: boolean; serviceTime?: boolean; staff?: boolean; notes?: boolean; qty?: boolean; price?: boolean }>(),
  drinksData: json("drinksData").$type<{ barOption: string; tabAmount?: number; selectedDrinks: string[]; customDrinks: { name: string; description?: string; price?: number }[]; barNotes?: string; drinkTypes?: Record<string, string>; drinkPrices?: Record<string, number>; showDrinkPrices?: boolean }>(),
  gstInclusive: boolean("gstInclusive").default(false),
  paymentNotes: text("paymentNotes"),
  // Per-event override for the "Billing Instructions" paragraph on the BEO.
  // That text was venue-wide (venue_settings.paymentInstructions) with no way
  // to vary it for one event, so an event with different payment arrangements
  // printed the house default and there was nowhere to correct it.
  // Null = fall back to the venue default.
  paymentInstructions: text("paymentInstructions"),
  venueArea: varchar("venueArea", { length: 50 }),
  eventStartTime: varchar("eventStartTime", { length: 10 }),
  eventEndTime: varchar("eventEndTime", { length: 10 }),
  // Client contact shown in the builder's Event Details. These were UI-only
  // state: the inputs were editable and the header said "All changes saved",
  // but nothing was written anywhere and a reload emptied them. Null = fall
  // back to the linked lead / booking's contact.
  contactName: varchar("contactName", { length: 255 }),
  contactEmail: varchar("contactEmail", { length: 320 }),
  contactPhone: varchar("contactPhone", { length: 50 }),
  publicToken: varchar("publicToken", { length: 64 }).unique(),
  attachments: json("attachments").$type<{ id: string; name: string; url: string; size: number; contentType: string; uploadedAt: number }[]>(),
  // Edit-conflict protection (migration 0087): bumped by every save of the
  // sheet; lastEditorId is the open builder that saved last. See
  // runsheets.update.
  version: integer("version").default(0).notNull(),
  lastEditorId: varchar("lastEditorId", { length: 64 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => ({
  // Migration 0086.
  bookingIdx: index("runsheets_booking_idx").on(t.bookingId),
  leadIdx: index("runsheets_lead_idx").on(t.leadId),
}));
export type Runsheet = typeof runsheets.$inferSelect;
export type InsertRunsheet = typeof runsheets.$inferInsert;

// ─── Runsheet Items ───────────────────────────────────────────────────────────
export const runsheetItems = pgTable("runsheet_items", {
  id: serial("id").primaryKey(),
  runsheetId: integer("runsheetId").notNull(),
  ownerId: integer("ownerId").notNull().default(0),
  time: varchar("time", { length: 10 }).notNull(),
  duration: integer("duration").default(0),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  assignedTo: varchar("assignedTo", { length: 255 }),
  category: varchar("category", { length: 50 }).default("other").notNull(),
  sortOrder: integer("sortOrder").default(0).notNull(),
  bold: boolean("bold").default(false),
  italic: boolean("italic").default(false),
  highlight: varchar("highlight", { length: 50 }),
}, (t) => ({
  runsheetIdx: index("runsheet_items_runsheet_idx").on(t.runsheetId), // migration 0085
}));
export type RunsheetItem = typeof runsheetItems.$inferSelect;
export type InsertRunsheetItem = typeof runsheetItems.$inferInsert;

// ─── Proposal Drinks ──────────────────────────────────────────────────────────
export const proposalDrinks = pgTable("proposal_drinks", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposalId").notNull().unique(),
  ownerId: integer("ownerId").notNull(),
  barOption: barOptionEnum("barOption").default("cash_bar").notNull(),
  tabAmount: decimal("tabAmount", { precision: 10, scale: 2 }),
  selectedDrinks: json("selectedDrinks").$type<string[]>().notNull(),
  customDrinks: json("customDrinks").$type<{ name: string; description?: string; price?: number }[]>().notNull(),
  selectedSampleItems: json("selectedSampleItems").$type<string[]>().default([]),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type ProposalDrinks = typeof proposalDrinks.$inferSelect;
export type InsertProposalDrinks = typeof proposalDrinks.$inferInsert;

// ─── Quote Items ──────────────────────────────────────────────────────────────
export const quoteItems = pgTable("quote_items", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposalId").notNull(),
  ownerId: integer("ownerId").notNull(),
  type: varchar("type", { length: 50 }).default("custom").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  qty: decimal("qty", { precision: 10, scale: 2 }).default("1").notNull(),
  unitPrice: decimal("unitPrice", { precision: 10, scale: 2 }).default("0").notNull(),
  sortOrder: integer("sortOrder").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type QuoteItem = typeof quoteItems.$inferSelect;
export type InsertQuoteItem = typeof quoteItems.$inferInsert;

// ─── Quote Settings (per proposal) ───────────────────────────────────────────
export const quoteSettings = pgTable("quote_settings", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposalId").notNull().unique(),
  ownerId: integer("ownerId").notNull(),
  minimumSpend: decimal("minimumSpend", { precision: 10, scale: 2 }),
  foodTotal: decimal("foodTotal", { precision: 10, scale: 2 }),
  autoBarTab: boolean("autoBarTab").default(true).notNull(),
  notes: text("notes"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type QuoteSettings = typeof quoteSettings.$inferSelect;

// ─── Floor Plans ──────────────────────────────────────────────────────────────
export const floorPlans = pgTable("floor_plans", {
  id: serial("id").primaryKey(),
  bookingId: integer("bookingId"),
  ownerId: integer("ownerId").notNull(),
  name: varchar("name", { length: 255 }).default("Floor Plan").notNull(),
  bgImageUrl: text("bgImageUrl"),
  shareToken: varchar("shareToken", { length: 100 }),
  canvasData: json("canvasData").$type<{
    width: number; height: number;
    elements: Array<{
      id: string; type: string; x: number; y: number;
      width: number; height: number; rotation: number;
      label?: string; color?: string;
    }>;
  }>(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type FloorPlan = typeof floorPlans.$inferSelect;

// ─── Furniture Inventory ───────────────────────────────────────────────────────
export const furnitureInventory = pgTable("furniture_inventory", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  type: varchar("type", { length: 50 }).notNull().default("rect_table"),
  color: varchar("color", { length: 20 }).notNull().default("#d4a574"),
  width: integer("width").notNull().default(80),
  height: integer("height").notNull().default(80),
  seats: integer("seats"),
  quantity: integer("quantity"),
  notes: text("notes"),
  imageUrl: text("image_url"),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type FurnitureItem = typeof furnitureInventory.$inferSelect;
export type InsertFurnitureItem = typeof furnitureInventory.$inferInsert;

// ─── Checklist Templates ──────────────────────────────────────────────────────
export const checklistTemplates = pgTable("checklist_templates", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  items: json("items").$type<Array<{ id: string; text: string; category?: string; required?: boolean; imageUrl?: string }>>().notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type ChecklistTemplate = typeof checklistTemplates.$inferSelect;

// ─── Checklist Instances (assigned to bookings) ───────────────────────────────
export const checklistInstances = pgTable("checklist_instances", {
  id: serial("id").primaryKey(),
  templateId: integer("templateId"),
  bookingId: integer("bookingId"),
  runsheetId: integer("runsheetId"),
  ownerId: integer("ownerId").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  items: json("items").$type<Array<{ id: string; text: string; category?: string; required?: boolean; checked: boolean; checkedAt?: string; notes?: string; imageUrl?: string }>>().notNull(),
  shareToken: varchar("shareToken", { length: 64 }),
  completedAt: timestamp("completedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type ChecklistInstance = typeof checklistInstances.$inferSelect;

// ─── Wedding Checklist (couple-facing, filled in via a public share link) ─────
// One per runsheet. `answers` is a free-form questionnaire response — the
// question set itself is defined in the client, not the DB, so it can evolve
// without a migration. The `dietaries` shape intentionally matches
// runsheets.dietaries so an operator can review + import it with one click
// rather than trusting unverified guest input straight into a safety field.
export const weddingChecklists = pgTable("wedding_checklists", {
  id: serial("id").primaryKey(),
  runsheetId: integer("runsheetId").notNull(),
  ownerId: integer("ownerId").notNull(),
  shareToken: varchar("shareToken", { length: 64 }).notNull().unique(),
  answers: json("answers").$type<{
    ceremonyNotes?: string;
    mustHaveMoments?: string;
    firstDanceSong?: string;
    processionalSong?: string;
    doNotPlay?: string;
    seatingNotes?: string;
    familyNotes?: string;
    dietaries?: { name: string; count: number; notes?: string }[];
    dayOfContactName?: string;
    dayOfContactPhone?: string;
    specialRequests?: string;
  }>().default({}),
  submittedAt: timestamp("submittedAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type WeddingChecklist = typeof weddingChecklists.$inferSelect;

// ─── Payments ─────────────────────────────────────────────────────────────────
export const payments = pgTable("payments", {
  id: serial("id").primaryKey(),
  bookingId: integer("bookingId").notNull(),
  ownerId: integer("ownerId").notNull(),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  type: paymentTypeEnum("type").default("deposit").notNull(),
  method: paymentMethodEnum("method").default("bank_transfer").notNull(),
  paidAt: timestamp("paidAt").notNull(),
  notes: text("notes"),
  // Provenance. 'manual' = keyed in by the team; 'xero' = imported when the
  // invoice was reconciled in Xero. xeroPaymentId is Xero's own payment GUID
  // and is what keeps repeat syncs idempotent.
  source: varchar("source", { length: 20 }).default("manual").notNull(),
  xeroPaymentId: varchar("xeroPaymentId", { length: 64 }),
  // Which Xero invoice this imported payment came from — lets a void/delete of
  // that invoice in Xero reverse the mirrored payment. Null for manual rows.
  xeroInvoiceId: varchar("xeroInvoiceId", { length: 64 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  // One ledger row per Xero payment per owner — makes the Xero import idempotent
  // at the DB level so concurrent syncs can't double-count the same payment.
  xeroPaymentUnique: uniqueIndex("payments_owner_xeropayment_uq")
    .on(t.ownerId, t.xeroPaymentId)
    .where(sql`${t.xeroPaymentId} IS NOT NULL`),
  bookingIdx: index("payments_booking_idx").on(t.bookingId), // migration 0085
}));
export type Payment = typeof payments.$inferSelect;
export type InsertPayment = typeof payments.$inferInsert;

// ─── Xero integration ────────────────────────────────────────────────────────
// One row per venue owner holding the OAuth tokens for their Xero org plus the
// account-mapping config. Tokens are secrets: never return this row (or any of
// its token fields) through tRPC — status endpoints must project safe fields.
export const xeroConnections = pgTable("xero_connections", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull().unique(),
  tenantId: varchar("tenantId", { length: 64 }),
  tenantName: varchar("tenantName", { length: 255 }),
  accessToken: text("accessToken"),
  refreshToken: text("refreshToken"),
  expiresAt: timestamp("expiresAt"),
  // Mapping config: Xero sales account code for invoice lines, and whether
  // line amounts are GST-inclusive (Bar Franco quotes most things inclusive).
  salesAccountCode: varchar("salesAccountCode", { length: 20 }).default("200"),
  // The org's actual GST-on-income tax type, read from Xero's /TaxRates on
  // first use. Never hardcode: OUTPUT is the legacy 12.5% rate and picking it
  // silently produces wrong GST. Null until resolved.
  salesTaxType: varchar("salesTaxType", { length: 20 }),
  // Optional per-stream revenue codes — venues often track food and beverage
  // against different accounts. Fall back to salesAccountCode when unset.
  salesAccountCodeFood: varchar("salesAccountCodeFood", { length: 20 }),
  salesAccountCodeDrinks: varchar("salesAccountCodeDrinks", { length: 20 }),
  lineAmountsInclusive: boolean("lineAmountsInclusive").default(true).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});

// Ledger of invoices pushed to Xero, so the UI can show sent/paid state and
// prevent accidental duplicates per booking+stream.
export const xeroInvoices = pgTable("xero_invoices", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  // Null for a standalone invoice raised straight from the Payments board
  // (not tied to a booking) — migration 0104.
  bookingId: integer("bookingId"),
  // Optional enquiry this standalone invoice was billed to (its contact details
  // were used). Null for booking invoices and for a one-off new contact.
  leadId: integer("leadId"),
  stream: varchar("stream", { length: 10 }).notNull(), // 'food' | 'drinks' | 'deposit' | 'custom'
  xeroInvoiceId: varchar("xeroInvoiceId", { length: 64 }),
  invoiceNumber: varchar("invoiceNumber", { length: 50 }),
  status: varchar("status", { length: 20 }), // DRAFT | AUTHORISED | PAID | VOIDED
  total: decimal("total", { precision: 10, scale: 2 }),
  // Who raised it in VenueFlow (a team member's name, or the owner's) — so
  // "which invoices did she send?" has an answer. Null on older rows.
  sentBy: varchar("sentBy", { length: 120 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  // One tracking row per Xero invoice per owner, so a failed-then-retried push
  // can't leave two rows for the same invoice (which the sync would then
  // process twice).
  xeroInvoiceUnique: uniqueIndex("xero_invoices_owner_invoice_uq")
    .on(t.ownerId, t.xeroInvoiceId)
    .where(sql`${t.xeroInvoiceId} IS NOT NULL`),
}));

export type XeroConnection = typeof xeroConnections.$inferSelect;
export type XeroInvoice = typeof xeroInvoices.$inferSelect;

// ─── FOH/Kitchen F&B Items (linked to runsheets) ─────────────────────────────
export const fnbItems = pgTable("fnb_items", {
  id: serial("id").primaryKey(),
  runsheetId: integer("runsheetId").notNull(),
  ownerId: integer("ownerId").notNull(),
  section: fnbSectionEnum("section").default("foh").notNull(),
  course: varchar("course", { length: 100 }),
  dishName: varchar("dishName", { length: 255 }).notNull(),
  // Old dish name when an item was swapped — drives the BEO "Menu Changes"
  // strip + inline CHANGED tag. Null = unchanged.
  previousDishName: varchar("previousDishName", { length: 255 }),
  description: text("description"),
  qty: integer("qty").default(1).notNull(),
  dietary: varchar("dietary", { length: 255 }),
  serviceTime: varchar("serviceTime", { length: 10 }),
  prepNotes: text("prepNotes"),
  platingNotes: text("platingNotes"),
  staffAssigned: varchar("staffAssigned", { length: 255 }),
  sortOrder: integer("sortOrder").default(0).notNull(),
  unitPrice: decimal("unitPrice", { precision: 10, scale: 2 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  runsheetIdx: index("fnb_items_runsheet_idx").on(t.runsheetId), // migration 0085
}));
export type FnbItem = typeof fnbItems.$inferSelect;
export type InsertFnbItem = typeof fnbItems.$inferInsert;

// ─── Analytics Goals ──────────────────────────────────────────────────────────
export const analyticsGoals = pgTable("analytics_goals", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  targetRevenue: decimal("targetRevenue", { precision: 10, scale: 2 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type AnalyticsGoal = typeof analyticsGoals.$inferSelect;

// ─── Bar Menu Items ────────────────────────────────────────────────────────
export const barMenuItems = pgTable("bar_menu_items", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  category: varchar("category", { length: 100 }).notNull().default("General"),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  pricePerUnit: decimal("price_per_unit", { precision: 10, scale: 2 }),
  unit: varchar("unit", { length: 50 }).default("per drink"),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type BarMenuItem = typeof barMenuItems.$inferSelect;
export type InsertBarMenuItem = typeof barMenuItems.$inferInsert;

// ─── User Preferences (dashboard layout, widget order/visibility) ─────────────
export const userPreferences = pgTable("user_preferences", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull().unique(),
  dashboardLayout: json("dashboardLayout").$type<{
    widgetOrder: string[];
    hiddenWidgets: string[];
  }>(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});
export type UserPreferences = typeof userPreferences.$inferSelect;

// ─── Tasks ────────────────────────────────────────────────────────────────────
export const tasks = pgTable("tasks", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description"),
  dueDate: bigint("due_date", { mode: "number" }),
  completed: boolean("completed").notNull().default(false),
  completedAt: bigint("completed_at", { mode: "number" }),
  linkedLeadId: integer("linked_lead_id"),
  linkedBookingId: integer("linked_booking_id"),
  assignedTo: varchar("assigned_to", { length: 255 }),
  priority: varchar("priority", { length: 20 }).default("normal"),
  // 'follow_up' = made from an enquiry's follow-up date (server/followUpTask.ts).
  source: varchar("source", { length: 30 }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type Task = typeof tasks.$inferSelect;
export type InsertTask = typeof tasks.$inferInsert;

// One row per (automated task rule × lead/booking) that has fired, so a rule
// creates its task once per subject even if the trigger happens again (e.g. a
// lead bounced back into the same status). See server/automatedTasks.ts.
export const automatedTaskRuns = pgTable("automated_task_runs", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  ruleKey: varchar("ruleKey", { length: 160 }).notNull(),
  subjectKey: varchar("subjectKey", { length: 60 }).notNull(),
  taskId: integer("taskId"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

// ─── Taxes & Fees ─────────────────────────────────────────────────────────────
export const taxesFees = pgTable("taxes_fees", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 100 }).notNull(),
  type: varchar("type", { length: 20 }).notNull().default("tax"),
  rate: varchar("rate", { length: 20 }).notNull(),
  rateType: varchar("rate_type", { length: 20 }).notNull().default("percentage"),
  appliesTo: varchar("applies_to", { length: 50 }).notNull().default("all"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type TaxFee = typeof taxesFees.$inferSelect;
export type InsertTaxFee = typeof taxesFees.$inferInsert;

// ─── Menu Sections (Perfect Venue-style) ──────────────────────────────────────
export const menuSections = pgTable("menu_sections", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  hasSalesTax: boolean("has_sales_tax").notNull().default(true),
  hasAdminFee: boolean("has_admin_fee").notNull().default(true),
  hasGratuity: boolean("has_gratuity").notNull().default(true),
  applyToMin: boolean("apply_to_min").notNull().default(true),
  salesCategory: varchar("sales_category", { length: 100 }).default("Food"),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type MenuSection = typeof menuSections.$inferSelect;
export type InsertMenuSection = typeof menuSections.$inferInsert;

// ─── Standalone Menu Items (per section) ─────────────────────────────────────
export const standaloneMenuItems = pgTable("standalone_menu_items", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  sectionId: integer("section_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  pricePerPerson: varchar("price_per_person", { length: 20 }),
  priceFlat: varchar("price_flat", { length: 20 }),
  pricingType: varchar("pricing_type", { length: 20 }).notNull().default("per_person"),
  imageUrl: text("image_url"),
  hasSalesTax: boolean("has_sales_tax").notNull().default(false),
  hasAdminFee: boolean("has_admin_fee").notNull().default(true),
  hasGratuity: boolean("has_gratuity").notNull().default(true),
  applyToMin: boolean("apply_to_min").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type StandaloneMenuItem = typeof standaloneMenuItems.$inferSelect;
export type InsertStandaloneMenuItem = typeof standaloneMenuItems.$inferInsert;

// ─── Sales Categories ─────────────────────────────────────────────────────────
export const salesCategories = pgTable("sales_categories", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 100 }).notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type SalesCategory = typeof salesCategories.$inferSelect;
export type InsertSalesCategory = typeof salesCategories.$inferInsert;

// ─── Quickstart Progress ──────────────────────────────────────────────────────
export const quickstartProgress = pgTable("quickstart_progress", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull().unique(),
  venueDetails: boolean("venue_details").notNull().default(false),
  contactForm: boolean("contact_form").notNull().default(false),
  bankAccount: boolean("bank_account").notNull().default(false),
  menu: boolean("menu").notNull().default(false),
  spaces: boolean("spaces").notNull().default(false),
  taxesFees: boolean("taxes_fees").notNull().default(false),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type QuickstartProgress = typeof quickstartProgress.$inferSelect;

// ─── Runsheet Templates ───────────────────────────────────────────────────────
export const runsheetTemplates = pgTable("runsheet_templates", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  eventType: varchar("event_type", { length: 100 }),
  items: json("items").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type RunsheetTemplate = typeof runsheetTemplates.$inferSelect;
export type InsertRunsheetTemplate = typeof runsheetTemplates.$inferInsert;

// ─── Menu Categories ──────────────────────────────────────────────────────────
export const menuCategories = pgTable("menu_categories", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  type: menuCategoryTypeEnum("type").notNull().default("food"),
  description: text("description"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type MenuCategory = typeof menuCategories.$inferSelect;
export type InsertMenuCategory = typeof menuCategories.$inferInsert;

// ─── Menu Category Items ──────────────────────────────────────────────────────
export const menuCategoryItems = pgTable("menu_category_items", {
  id: serial("id").primaryKey(),
  categoryId: integer("category_id").notNull(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  pricingType: menuItemPricingTypeEnum("pricing_type").notNull().default("per_person"),
  price: integer("price").notNull().default(0),
  unit: varchar("unit", { length: 50 }).default("person"),
  available: boolean("available").notNull().default(true),
  allergens: varchar("allergens", { length: 500 }),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type MenuCategoryItem = typeof menuCategoryItems.$inferSelect;
export type InsertMenuCategoryItem = typeof menuCategoryItems.$inferInsert;

// ─── One-off data updates ─────────────────────────────────────────────────────
// "Already applied" marker per venue for boot-time data updates (e.g. the
// Event menus 2026 catalogue refresh), so each runs exactly once.
export const dataUpdates = pgTable("data_updates", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  key: varchar("key", { length: 100 }).notNull(),
  summary: json("summary"),
  appliedAt: timestamp("appliedAt").defaultNow().notNull(),
}, (t) => ({
  ownerKeyUnique: uniqueIndex("data_updates_owner_key_idx").on(t.ownerId, t.key),
}));

// ─── Day titles ───────────────────────────────────────────────────────────────
// A name for a calendar DAY rather than an event ("Robbie Williams concert
// day", "Christmas Eve"), shown under the date. One per venue per date.
export const dayNotes = pgTable("day_notes", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  /** The calendar date, YYYY-MM-DD — a day, not an instant, so no time zone. */
  date: varchar("date", { length: 10 }).notNull(),
  title: varchar("title", { length: 120 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => ({
  ownerDateUnique: uniqueIndex("day_notes_owner_date_idx").on(t.ownerId, t.date),
}));

// ─── Contracts ────────────────────────────────────────────────────────────────
export const contracts = pgTable("contracts", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  bookingId: integer("booking_id"),
  leadId: integer("lead_id"),
  title: varchar("title", { length: 255 }).notNull(),
  body: text("body").notNull(),
  status: contractStatusEnum("status").notNull().default("draft"),
  clientName: varchar("client_name", { length: 255 }),
  clientEmail: varchar("client_email", { length: 255 }),
  signedAt: bigint("signed_at", { mode: "number" }),
  signatureData: text("signature_data"),
  signerIp: varchar("signer_ip", { length: 100 }),
  signerName: varchar("signer_name", { length: 255 }),
  sentAt: bigint("sent_at", { mode: "number" }),
  expiresAt: bigint("expires_at", { mode: "number" }),
  token: varchar("token", { length: 100 }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type Contract = typeof contracts.$inferSelect;
export type InsertContract = typeof contracts.$inferInsert;

// ─── Event Budgets ────────────────────────────────────────────────────────────
export const eventBudgets = pgTable("event_budgets", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  bookingId: integer("booking_id"),
  leadId: integer("lead_id"),
  name: varchar("name", { length: 255 }).notNull(),
  category: varchar("category", { length: 100 }).notNull().default("other"),
  type: eventBudgetTypeEnum("type").notNull().default("expense"),
  estimatedAmount: integer("estimated_amount").notNull().default(0),
  actualAmount: integer("actual_amount").default(0),
  notes: text("notes"),
  isPaid: boolean("is_paid").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type EventBudget = typeof eventBudgets.$inferSelect;
export type InsertEventBudget = typeof eventBudgets.$inferInsert;

// ─── Equipment / Inventory ────────────────────────────────────────────────────
// event_equipment was the event page's Equipment tab (removed). Nothing reads
// or writes it now except lead merges and deletes; kept so saved rows stay.
export const equipment = pgTable("equipment", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  category: varchar("category", { length: 100 }).notNull().default("other"),
  description: text("description"),
  quantity: integer("quantity").notNull().default(1),
  unit: varchar("unit", { length: 50 }).default("item"),
  notes: text("notes"),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type Equipment = typeof equipment.$inferSelect;
export type InsertEquipment = typeof equipment.$inferInsert;

// ─── Event Equipment Assignments ──────────────────────────────────────────────
export const eventEquipment = pgTable("event_equipment", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  bookingId: integer("booking_id"),
  leadId: integer("lead_id"),
  equipmentId: integer("equipment_id"),
  name: varchar("name", { length: 255 }).notNull(),
  category: varchar("category", { length: 100 }).notNull().default("other"),
  quantity: integer("quantity").notNull().default(1),
  notes: text("notes"),
  providedBy: varchar("provided_by", { length: 50 }).notNull().default("venue"),
  status: equipmentStatusEnum("status").notNull().default("needed"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type EventEquipmentItem = typeof eventEquipment.$inferSelect;
export type InsertEventEquipmentItem = typeof eventEquipment.$inferInsert;

// ─── Communications / Notes ───────────────────────────────────────────────────
// The event page's Comms log tab (removed). Kept so saved entries stay.
export const communications = pgTable("communications", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  bookingId: integer("booking_id"),
  leadId: integer("lead_id"),
  type: communicationTypeEnum("type").notNull().default("note"),
  subject: varchar("subject", { length: 255 }),
  body: text("body").notNull(),
  direction: communicationDirectionEnum("direction").notNull().default("internal"),
  contactName: varchar("contact_name", { length: 255 }),
  contactEmail: varchar("contact_email", { length: 255 }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type Communication = typeof communications.$inferSelect;
export type InsertCommunication = typeof communications.$inferInsert;

// ─── Seating Charts ───────────────────────────────────────────────────────────
// The event page's Seating tab (removed; the floor plan does this job). Kept
// so saved charts stay.
export const seatingCharts = pgTable("seating_charts", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  bookingId: integer("booking_id"),
  leadId: integer("lead_id"),
  name: varchar("name", { length: 255 }).notNull().default("Seating Chart"),
  canvasData: text("canvas_data"),
  guestCount: integer("guest_count").notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type SeatingChart = typeof seatingCharts.$inferSelect;
export type InsertSeatingChart = typeof seatingCharts.$inferInsert;

// ─── Client Portal Tokens ─────────────────────────────────────────────────────
export const clientPortalTokens = pgTable("client_portal_tokens", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  bookingId: integer("booking_id"),
  leadId: integer("lead_id"),
  token: varchar("token", { length: 100 }).notNull(),
  clientName: varchar("client_name", { length: 255 }),
  clientEmail: varchar("client_email", { length: 255 }),
  permissions: text("permissions"),
  expiresAt: bigint("expires_at", { mode: "number" }),
  lastAccessedAt: bigint("last_accessed_at", { mode: "number" }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type ClientPortalToken = typeof clientPortalTokens.$inferSelect;
export type InsertClientPortalToken = typeof clientPortalTokens.$inferInsert;

// ─── Client Portal Uploads ────────────────────────────────────────────────────
// Files a client uploads from their portal (inspiration, floor-plan notes,
// documents). Stored as base64 in the DB like proposal photos; served only via
// the portal token (migration 0105).
export const portalUploads = pgTable("portal_uploads", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  bookingId: integer("booking_id"),
  leadId: integer("lead_id"),
  filename: varchar("filename", { length: 255 }).notNull(),
  contentType: varchar("content_type", { length: 100 }).notNull(),
  size: integer("size").notNull(),
  data: text("data").notNull(), // base64
  caption: varchar("caption", { length: 255 }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
}, (t) => ({
  bookingIdx: index("portal_uploads_booking_idx").on(t.bookingId),
  leadIdx: index("portal_uploads_lead_idx").on(t.leadId),
}));
export type PortalUpload = typeof portalUploads.$inferSelect;

// ─── Setup Instructions ───────────────────────────────────────────────────────
export const setupInstructions = pgTable("setup_instructions", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  content: text("content"),
  images: json("images").$type<string[]>().default([]),
  category: varchar("category", { length: 100 }).default("general"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type SetupInstruction = typeof setupInstructions.$inferSelect;
export type InsertSetupInstruction = typeof setupInstructions.$inferInsert;

// ─── Table Setups ─────────────────────────────────────────────────────────────
export const tableSetups = pgTable("table_setups", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 255 }).notNull().default("Table Setup"),
  description: text("description"),
  canvasData: json("canvas_data").$type<{
    width: number;
    height: number;
    elements: Array<{
      id: string; type: string; x: number; y: number;
      width: number; height: number; rotation: number;
      label?: string; color?: string;
    }>;
  }>(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type TableSetup = typeof tableSetups.$inferSelect;
export type InsertTableSetup = typeof tableSetups.$inferInsert;

// ─── Staff Portal Links ───────────────────────────────────────────────────────
export const staffPortalLinks = pgTable("staff_portal_links", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  runsheetId: integer("runsheet_id").notNull(),
  token: varchar("token", { length: 64 }).notNull().unique(),
  label: varchar("label", { length: 255 }),
  expiresAt: bigint("expires_at", { mode: "number" }),
  lastAccessedAt: bigint("last_accessed_at", { mode: "number" }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type StaffPortalLink = typeof staffPortalLinks.$inferSelect;
export type InsertStaffPortalLink = typeof staffPortalLinks.$inferInsert;

// ─── Waitlist ─────────────────────────────────────────────────────────────────
export const waitlist = pgTable("waitlist", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  email: varchar("email", { length: 255 }).notNull(),
  venueName: varchar("venue_name", { length: 255 }),
  message: text("message"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});
export type Waitlist = typeof waitlist.$inferSelect;
export type InsertWaitlist = typeof waitlist.$inferInsert;

// ─── Daily / Standalone Checklists ───────────────────────────────────────────
export const dailyChecklists = pgTable("daily_checklists", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  category: varchar("category", { length: 50 }).default("general"),
  token: varchar("token", { length: 64 }).notNull().unique(),
  assignedDate: varchar("assigned_date", { length: 10 }),
  sortOrder: integer("sort_order").default(0),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type DailyChecklist = typeof dailyChecklists.$inferSelect;

export const shiftRunsheets = pgTable("shift_runsheets", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  date: varchar("date", { length: 10 }),
  dutyManager: text("duty_manager"),
  sections: jsonb("sections"),
  specials: text("specials"),
  budget: text("budget"),
  specialNotes: text("special_notes"),
  marketFish: text("market_fish"),
  thingsToPush: text("things_to_push"),
  linkedChecklistIds: json("linked_checklist_ids"),
  token: varchar("token", { length: 64 }).notNull().unique(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});
export type ShiftRunsheet = typeof shiftRunsheets.$inferSelect;

export const dailyChecklistItems = pgTable("daily_checklist_items", {
  id: serial("id").primaryKey(),
  checklistId: integer("checklist_id").notNull(),
  ownerId: integer("owner_id").notNull(),
  text: text("text").notNull(),
  photoUrl: text("photo_url"),
  note: text("note"),
  sortOrder: integer("sort_order").default(0),
  checked: integer("checked").default(0),
  checkedAt: bigint("checked_at", { mode: "number" }),
  checkedBy: varchar("checked_by", { length: 255 }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type DailyChecklistItem = typeof dailyChecklistItems.$inferSelect;

// ─── Team Members ─────────────────────────────────────────────────────────────
export const teamMembers = pgTable("team_members", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  email: varchar("email", { length: 320 }),
  role: varchar("role", { length: 50 }).notNull().default("staff"),
  accessToken: varchar("access_token", { length: 128 }).notNull().unique(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  lastAccessedAt: bigint("last_accessed_at", { mode: "number" }),
  // Sessions from this link signed before this are refused (0120).
  sessionsValidAfter: timestamp("sessions_valid_after"),
});
export type TeamMember = typeof teamMembers.$inferSelect;

// ─── Two-step sign-in (0120) ─────────────────────────────────────────────────
// An authenticator app code after the password, one row per person who signs
// in: "user" (the owner or an extra login, users.id) or "team" (a team access
// link, team_members.id). server/auth/twoStep.ts.
export const mfaFactors = pgTable("mfa_factors", {
  id: serial("id").primaryKey(),
  subjectType: varchar("subjectType", { length: 10 }).notNull(),
  subjectId: integer("subjectId").notNull(),
  // The workspace owner it belongs to (for listing and clean-up).
  ownerId: integer("ownerId").notNull(),
  // The app's secret, sealed (secretBox). Null until set up.
  secretEnc: text("secretEnc"),
  // When the person first proved the app works; null = not set up yet.
  confirmedAt: timestamp("confirmedAt"),
  // The last 30-second step a code was accepted for: a code works once.
  lastUsedStep: bigint("lastUsedStep", { mode: "number" }),
  // One-time backup codes, as keyed hashes: [{ h, usedAt }].
  backupCodes: jsonb("backupCodes"),
  // A new phone being set up, until its first code is entered.
  pendingSecretEnc: text("pendingSecretEnc"),
  pendingCreatedAt: timestamp("pendingCreatedAt"),
  // Wrong codes in a row; 5 locks codes out for 15 minutes.
  failedCount: integer("failedCount").default(0).notNull(),
  lockedUntil: timestamp("lockedUntil"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => ({
  subjectUnique: uniqueIndex("mfa_factors_subject_uq").on(t.subjectType, t.subjectId),
  ownerIdx: index("mfa_factors_owner_idx").on(t.ownerId),
}));
export type MfaFactor = typeof mfaFactors.$inferSelect;
export type InsertTeamMember = typeof teamMembers.$inferInsert;

// ─── API Tokens (for MCP / Claude / external integrations) ───────────────────
export const apiTokens = pgTable("api_tokens", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  name: varchar("name", { length: 120 }).notNull(),
  prefix: varchar("prefix", { length: 12 }).notNull(),
  tokenHash: varchar("token_hash", { length: 128 }).notNull().unique(),
  scopes: json("scopes").$type<string[]>().default([]),
  lastUsedAt: bigint("last_used_at", { mode: "number" }),
  revokedAt: bigint("revoked_at", { mode: "number" }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
export type ApiToken = typeof apiTokens.$inferSelect;

// ─── Staff notifications ─────────────────────────────────────────────────────
// What the venue needs to know about, as it happens: a client opened, accepted
// or declined a proposal, an enquiry has waited too long for a reply, a hold is
// about to lapse, a client replied. Written by server/notify.ts (which also
// emails the venue's notificationEmail) and shown in the app's bell.
export const venueNotifications = pgTable("venue_notifications", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  // Machine-readable kind, e.g. "proposal_viewed", "reply_overdue".
  kind: varchar("kind", { length: 40 }).notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  body: text("body"),
  leadId: integer("leadId"),
  bookingId: integer("bookingId"),
  // In-app path to open, e.g. "/dashboard?tab=leads&lead=12".
  link: varchar("link", { length: 500 }),
  // Optional "only ever once" key (e.g. "reply_overdue:lead:12"), so
  // scheduled jobs can re-run safely without repeating an alert.
  dedupeKey: varchar("dedupeKey", { length: 160 }),
  readAt: timestamp("readAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  // The alert's email, retried until the venue's mail server takes it
  // (shared/emailDelivery.ts). emailStatus is null when no email is wanted
  // (email: false) and on alerts from before retries existed.
  emailStatus: varchar("emailStatus", { length: 12 }),
  emailAttempts: integer("emailAttempts").default(0).notNull(),
  // When the next try is due; while "sending", when that run's claim ends.
  emailNextAt: timestamp("emailNextAt"),
  emailLastError: varchar("emailLastError", { length: 500 }),
  emailedAt: timestamp("emailedAt"),
}, (t) => ({
  dedupeUnique: uniqueIndex("venue_notifications_owner_dedupe_uq")
    .on(t.ownerId, t.dedupeKey)
    .where(sql`${t.dedupeKey} IS NOT NULL`),
  emailDue: index("venue_notifications_email_due_idx")
    .on(t.emailNextAt)
    .where(sql`${t.emailStatus} IN ('pending', 'sending')`),
}));
export type VenueNotification = typeof venueNotifications.$inferSelect;

// ─── Automatic follow-up sends ───────────────────────────────────────────────
// One row per automatic follow-up email that went out (server/followUpSequences.ts).
// The unique index is the "never send twice" guarantee: a job claims the row
// before sending and removes it again if the send fails. refId is the
// proposal id for proposal sequences (0 otherwise).
export const leadSequenceSends = pgTable("lead_sequence_sends", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  leadId: integer("leadId").notNull(),
  sequenceKey: varchar("sequenceKey", { length: 40 }).notNull(),
  step: integer("step").default(1).notNull(),
  refId: integer("refId").default(0).notNull(),
  toEmail: varchar("toEmail", { length: 320 }),
  subject: varchar("subject", { length: 255 }),
  sentAt: timestamp("sentAt").defaultNow().notNull(),
}, (t) => ({
  sendUnique: uniqueIndex("lead_sequence_sends_uq").on(t.leadId, t.sequenceKey, t.step, t.refId),
}));
export type LeadSequenceSend = typeof leadSequenceSends.$inferSelect;

// ─── A finished enquiry's two emails ─────────────────────────────────────────
// The New Event Enquiry email to the venue (kind "venue") and the visitor's
// "we've got your enquiry" confirmation (kind "auto_reply"). leads.submit
// queues them once the lead is saved and answers the visitor straight away;
// they are sent after that and retried with growing gaps
// (shared/emailDelivery.ts). One row per lead and kind: the unique index
// means a retried or repeated SUBMIT can never queue a second email.
export const enquiryEmails = pgTable("enquiry_emails", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  leadId: integer("leadId").notNull(),
  kind: varchar("kind", { length: 20 }).notNull(),
  // pending | sending | sent | failed | skipped (EmailDeliveryStatus).
  status: varchar("status", { length: 12 }).default("pending").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  // When the next try is due; while "sending", when that run's claim ends.
  nextAttemptAt: timestamp("nextAttemptAt").defaultNow().notNull(),
  // The mail server's reply on the last failure (describeSmtpError): codes
  // and its own words, never the email or any address.
  lastError: varchar("lastError", { length: 500 }),
  sentAt: timestamp("sentAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => ({
  leadKindUnique: uniqueIndex("enquiry_emails_lead_kind_uq").on(t.leadId, t.kind),
  due: index("enquiry_emails_due_idx")
    .on(t.nextAttemptAt)
    .where(sql`${t.status} IN ('pending', 'sending')`),
}));
export type EnquiryEmail = typeof enquiryEmails.$inferSelect;
export type InsertEnquiryEmail = typeof enquiryEmails.$inferInsert;
// ─── Lead conversation (emails in and out) ───────────────────────────────────
// Every client email we send about an enquiry ("out") and every reply matched
// back to it from the venue's inbox ("in"), so the enquiry shows the whole
// conversation. Unique on (ownerId, messageId) so re-polling is idempotent.
// Inbound content is attacker-controlled: the app renders bodyText only;
// bodyHtml is kept sanitised (cleanRichHtml) and is never rendered raw.
export const leadMessages = pgTable("lead_messages", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  leadId: integer("leadId").notNull(),
  direction: varchar("direction", { length: 3 }).notNull(), // "in" | "out"
  fromEmail: varchar("fromEmail", { length: 320 }),
  fromName: varchar("fromName", { length: 255 }),
  toEmail: text("toEmail"),
  subject: varchar("subject", { length: 500 }),
  // The new text of the message, with quoted history trimmed where we can.
  bodyText: text("bodyText"),
  // The whole plain-text body (quoted history included), capped.
  fullText: text("fullText"),
  bodyHtml: text("bodyHtml"),
  // [{ filename, size, contentType }] — names only, the files aren't stored.
  attachments: jsonb("attachments"),
  messageId: varchar("messageId", { length: 500 }).notNull(),
  inReplyTo: varchar("inReplyTo", { length: 500 }),
  references: text("references"),
  receivedAt: timestamp("receivedAt").defaultNow().notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (t) => ({
  ownerMessageUnique: uniqueIndex("lead_messages_owner_message_uq").on(t.ownerId, t.messageId),
}));
export type LeadMessage = typeof leadMessages.$inferSelect;

// ─── Now Book It platform API (migration 0108) ───────────────────────────────
// One row per owner. The API key is stored only encrypted (apiKeyEnc, see
// server/nbi/secretBox.ts) and is never returned to the browser; apiKeyLast4
// lets the owner tell which key is saved. The older booking-widget settings
// (venue_settings."nbi*") belonged to the removed connection.
export const nbiConnections = pgTable("nbi_connections", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  // Always "platform": the organisation key (venue ID + key from Now Book
  // It's Organisation settings). The older POS key option was removed in
  // 0115; statusMap, posHookTokenEnc, posHookTokenHash and posPolledAt are
  // left over from it and no longer read or written.
  kind: varchar("kind", { length: 10 }).default("platform").notNull(),
  statusMap: jsonb("statusMap"),
  posHookTokenEnc: text("posHookTokenEnc"),
  posHookTokenHash: varchar("posHookTokenHash", { length: 64 }),
  posPolledAt: timestamp("posPolledAt"),
  // Areas held whole (0114), by area id (plan.ts AreaHold): a table join,
  // { seats: [Capacity], joinMin, join: true, minutes }, or, saved before
  // joins were the only way, one booking per table { seats, minutes }.
  areaHolds: jsonb("areaHolds"),
  // off | preview (works out what it would send, sends nothing) | live.
  mode: varchar("mode", { length: 10 }).default("off").notNull(),
  // production | uat (Now Book It's test system).
  env: varchar("env", { length: 12 }).default("production").notNull(),
  venueId: varchar("venueId", { length: 100 }),
  apiKeyEnc: text("apiKeyEnc"),
  apiKeyLast4: varchar("apiKeyLast4", { length: 8 }),
  apiKeySetAt: timestamp("apiKeySetAt"),
  // not_set | untested | ok | auth_failed | not_found | unreachable | error | key_unreadable
  status: varchar("status", { length: 20 }).default("not_set").notNull(),
  // The last test's result in plain words for the owner. No key, no guest data.
  statusMessage: varchar("statusMessage", { length: 500 }),
  lastTestedAt: timestamp("lastTestedAt"),
  // What the last test learned about Now Book It's updates (webhooks):
  // on | off (not switched on for the organisation yet) | no_permission | unknown.
  webhooksStatus: varchar("webhooksStatus", { length: 20 }),
  // The venue's own status id used for confirmed events (e.g. "status_confirmed").
  confirmedStatusId: varchar("confirmedStatusId", { length: 150 }),
  // The venue's tag id put on function bookings, if the owner picks one.
  functionTagId: varchar("functionTagId", { length: 150 }),
  // Areas, services, statuses and tags last read from Now Book It (NbiCatalog).
  catalog: jsonb("catalog"),
  catalogFetchedAt: timestamp("catalogFetchedAt"),
  // How many days ahead Now Book It takes bookings at this venue, as last
  // found out (migration 0109). An event further ahead waits until then.
  horizonDays: integer("horizonDays"),
  horizonCheckedAt: timestamp("horizonCheckedAt"),
  // When "Send for real" was last turned on.
  liveSince: timestamp("liveSince"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => ({
  ownerUnique: uniqueIndex("nbi_connections_owner_uq").on(t.ownerId),
}));
export type NbiConnection = typeof nbiConnections.$inferSelect;

// Which Now Book It area (section) each VenueFlow space goes to. Events name
// their spaces as text (bookings.spaceName), so the space's id and its name
// at the time it was mapped are both kept.
export const nbiAreaMappings = pgTable("nbi_area_mappings", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  spaceId: integer("spaceId").notNull(),
  spaceName: varchar("spaceName", { length: 255 }).notNull(),
  // The Now Book It system and venue this area was chosen for
  // (nbiConnectionKey: "uat:1001"). A row whose key isn't the connection's
  // current one belongs to another venue or system: the owner is asked to
  // check it, and it must never be sent.
  connectionKey: varchar("connectionKey", { length: 120 }),
  sectionId: varchar("sectionId", { length: 150 }).notNull(),
  sectionName: varchar("sectionName", { length: 255 }),
  // Null = any service that offers this area at the event's time.
  serviceId: varchar("serviceId", { length: 150 }),
  serviceName: varchar("serviceName", { length: 255 }),
  // The area should stay clear of other bookings for the whole event.
  // Now Book It can't block out an area, so VenueFlow only checks it and
  // tells the owner when guests can still book it online.
  keepClear: boolean("keepClear").default(false).notNull(),
  // Extra minutes before and after the event that the keep-clear check also
  // covers. Always 0 when keepClear is off. Not sent to Now Book It: a
  // booking's length there is set by its service.
  setupMinutes: integer("setupMinutes").default(0).notNull(),
  packdownMinutes: integer("packdownMinutes").default(0).notNull(),
  includeDiaryOnlyTables: boolean("includeDiaryOnlyTables").default(true).notNull(),
  // POS connection (0111): the tables this space takes in the area, and
  // their names. Empty = every table of the area free for the event.
  tableIds: jsonb("tableIds").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
  tableNames: jsonb("tableNames").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => ({
  spaceSectionUnique: uniqueIndex("nbi_area_mappings_space_section_uq").on(t.ownerId, t.spaceId, t.sectionId),
}));
export type NbiAreaMapping = typeof nbiAreaMappings.$inferSelect;

// ─── Sending events to Now Book It (migration 0109) ──────────────────────────
// One row per event and Now Book It area. Written before VenueFlow asks Now
// Book It to create anything (state "pending"), so a create whose answer was
// lost is looked up by its reference before it is tried again. No foreign
// key to bookings: a deleted event's booking still has to be cancelled.
export const nbiLinks = pgTable("nbi_links", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  bookingId: integer("bookingId").notNull(),
  // "section:<sectionId>": one per event and area.
  linkKey: varchar("linkKey", { length: 200 }).notNull(),
  // The Now Book It system and venue it was sent to ("uat:1001").
  connectionKey: varchar("connectionKey", { length: 120 }).notNull(),
  sectionId: varchar("sectionId", { length: 150 }).notNull(),
  sectionName: varchar("sectionName", { length: 255 }),
  serviceId: varchar("serviceId", { length: 150 }),
  nbiReservationId: varchar("nbiReservationId", { length: 150 }),
  // The event's spaces this booking was sent for, and their names then: an
  // area the event left is told apart from a space renamed, deleted or
  // unlinked in Settings (which holds the event's changes back).
  spaceIds: jsonb("spaceIds").$type<number[]>().default(sql`'[]'::jsonb`).notNull(),
  spaceNames: jsonb("spaceNames").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
  // Ids this booking had before a date move (Now Book It gives a new id).
  previousReservationIds: jsonb("previousReservationIds").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
  // Replaced reservations VenueFlow still has to cancel (a move that had to
  // add the new one first).
  toCancelIds: jsonb("toCancelIds").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
  // The reference Now Book It shows the venue.
  bookingRef: varchar("bookingRef", { length: 50 }),
  // "VF#<event>-<4 letters>", kept in the booking's notes.
  refToken: varchar("refToken", { length: 40 }).notNull(),
  // A create that was sent but whose answer never came: look for this
  // reference on this date before sending another.
  pendingRefToken: varchar("pendingRefToken", { length: 40 }),
  pendingRefDate: varchar("pendingRefDate", { length: 10 }),
  // What that create asked for, so a booking found later is recorded exactly.
  pendingSent: jsonb("pendingSent"),
  // pending | live | failed | nbi_cancelled | cancelled
  state: varchar("state", { length: 16 }).default("pending").notNull(),
  // What VenueFlow last sent (server/nbi/plan.ts SentFields) and its hash.
  sent: jsonb("sent"),
  sentHash: varchar("sentHash", { length: 64 }),
  // The plan Now Book It last refused for this booking: not tried again
  // until the event changes (or the owner presses "Send now").
  refusedHash: varchar("refusedHash", { length: 64 }),
  // What Now Book It last showed for it.
  observed: jsonb("observed"),
  // Set when the booking was changed in Now Book It's diary.
  driftNote: varchar("driftNote", { length: 500 }),
  // Venue-local date from which Now Book It takes bookings for this event.
  sendFrom: varchar("sendFrom", { length: 10 }),
  // Keep-clear check: can online guests still book this area during the event?
  areaOpen: boolean("areaOpen"),
  areaCheckedAt: timestamp("areaCheckedAt"),
  areaNote: varchar("areaNote", { length: 300 }),
  attempts: integer("attempts").default(0).notNull(),
  nextAttemptAt: timestamp("nextAttemptAt"),
  lastError: varchar("lastError", { length: 500 }),
  lastErrorKind: varchar("lastErrorKind", { length: 30 }),
  // Now Book It's reference for the last failure (absent on some answers).
  requestId: varchar("requestId", { length: 100 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
}, (t) => ({
  // One active link per event, link key and connection (0113).
  activeUnique: uniqueIndex("nbi_links_active_uq").on(t.ownerId, t.bookingId, t.connectionKey, t.linkKey)
    .where(sql`${t.state} IN ('pending', 'live')`),
  bookingIdx: index("nbi_links_booking_idx").on(t.ownerId, t.bookingId),
  reservationIdx: index("nbi_links_reservation_idx").on(t.ownerId, t.nbiReservationId),
}));
export type NbiLink = typeof nbiLinks.$inferSelect;

// Events to work out again (filled by the bookings trigger in 0109 and by
// code). A change while one is being worked on bumps `version`, so finishing
// only deletes the row if nothing changed meanwhile.
export const nbiQueue = pgTable("nbi_queue", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  bookingId: integer("bookingId").notNull(),
  reason: varchar("reason", { length: 40 }),
  version: integer("version").default(1).notNull(),
  requestedAt: timestamp("requestedAt").defaultNow().notNull(),
  attempts: integer("attempts").default(0).notNull(),
  nextAttemptAt: timestamp("nextAttemptAt").defaultNow().notNull(),
  leaseUntil: timestamp("leaseUntil"),
}, (t) => ({
  bookingUnique: uniqueIndex("nbi_queue_booking_uq").on(t.ownerId, t.bookingId),
  dueIdx: index("nbi_queue_due_idx").on(t.nextAttemptAt),
}));
export type NbiQueueRow = typeof nbiQueue.$inferSelect;

// What VenueFlow did with Now Book It, or (Preview only) would have done.
// No guest names, emails or phone numbers.
export const nbiSyncLog = pgTable("nbi_sync_log", {
  id: serial("id").primaryKey(),
  ownerId: integer("ownerId").notNull(),
  bookingId: integer("bookingId"),
  linkId: integer("linkId"),
  // create | update | move | cancel | adopt | check | wait | skip | refused | error
  action: varchar("action", { length: 20 }).notNull(),
  // ok | would | failed | info
  outcome: varchar("outcome", { length: 12 }).notNull(),
  preview: boolean("preview").default(false).notNull(),
  httpStatus: integer("httpStatus"),
  requestId: varchar("requestId", { length: 100 }),
  summary: varchar("summary", { length: 500 }).notNull(),
  // Preview only: the plan this line describes, so an unchanged plan isn't
  // logged again on every pass.
  planHash: varchar("planHash", { length: 64 }),
  at: timestamp("at").defaultNow().notNull(),
}, (t) => ({
  ownerAtIdx: index("nbi_sync_log_owner_at_idx").on(t.ownerId, t.at),
}));
export type NbiSyncLogRow = typeof nbiSyncLog.$inferSelect;
