import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from '@shared/const';
import { initTRPC, TRPCError } from "@trpc/server";
import { afterChange } from "../jobs";
import superjson from "superjson";
import { ENQUIRY_FIELD_LABELS } from "@shared/enquiryRules";
import type { TrpcContext } from "./context";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  // A date-clash CONFLICT (server/availability.ts) carries the clash list so
  // the UI can show what's in the way and offer "Book anyway".
  errorFormatter({ shape, error }) {
    // Which input field a validation failure is about ("email"), so a form
    // can put the message at that field.
    const field = invalidField(error);
    const clashes = (error.cause as { clashes?: unknown } | undefined)?.clashes;
    if (Array.isArray(clashes)) return { ...shape, data: { ...shape.data, clashes, field } };
    const message = userFacingMessage(error);
    if (message !== shape.message) return { ...shape, message, data: { ...shape.data, stack: undefined, field } };
    return { ...shape, data: { ...shape.data, field } };
  },
});

/** A database failure's text ("Failed query: insert into leads … params: …")
 *  names tables and echoes what was submitted. It must never reach a browser —
 *  least of all a public visitor's. The full detail is still logged
 *  server-side (see the tRPC onError in _core/index.ts). */
export function isDatabaseError(error: { message: string; cause?: unknown }): boolean {
  const cause = error.cause as { name?: string; code?: unknown } | undefined;
  return /^Failed query:/i.test(error.message)
    || cause?.name === "DrizzleQueryError"
    || (typeof cause?.code === "string" && /^[0-9A-Z]{5}$/.test(cause.code));
}

// The enquiry form's own names for its fields (eventDetail is "What's the
// occasion?" on screen, invoicingNote "Invoice to"), so a message names a
// box the visitor can see.
const FIELD_LABELS: Record<string, string> = {
  firstName: "First name", lastName: "Last name", email: "Email", phone: "Phone",
  company: "Company", message: "Message", guestCount: "Guest count", eventDate: "Event date",
  // Settings → Integrations → Now Book It.
  apiKey: "API key", venueId: "Venue ID",
  ...ENQUIRY_FIELD_LABELS,
};

/** The top-level input field the first validation issue is about, if any. */
export function invalidField(error: TRPCError): string | undefined {
  if (error.code !== "BAD_REQUEST") return undefined;
  const issues = (error.cause as { issues?: { path?: PropertyKey[] }[] } | undefined)?.issues;
  const key = Array.isArray(issues) ? issues[0]?.path?.[0] : undefined;
  return typeof key === "string" && key ? key : undefined;
}

/** One readable sentence for validation and database failures; every other
 *  error keeps the message its procedure chose. */
export function userFacingMessage(error: TRPCError): string {
  if (error.code === "INTERNAL_SERVER_ERROR" && isDatabaseError(error)) {
    return "That couldn't be saved. Please check what you entered and try again.";
  }
  const issues = (error.cause as { issues?: { path?: PropertyKey[]; message?: string; code?: string; maximum?: unknown; minimum?: unknown; origin?: string }[] } | undefined)?.issues;
  if (error.code === "BAD_REQUEST" && Array.isArray(issues) && issues.length) {
    const first = issues[0];
    const key = String(first.path?.[first.path.length - 1] ?? "");
    const field = FIELD_LABELS[key] ?? (key ? key.replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase()) : "A field");
    // A number over or under its limit is not a length or a missing value.
    const isNumber = first.origin === "number" || first.origin === "bigint";
    if (first.code === "too_big" && first.maximum !== undefined) return isNumber ? `${field} must be ${first.maximum} or less.` : `${field} is too long (${first.maximum} characters at most).`;
    if (first.code === "too_small") return isNumber && first.minimum !== undefined ? `${field} must be ${first.minimum} or more.` : `${field} is required.`;
    const message = first.message ?? "is not valid";
    // No full stop after an example address ("like https://yourvenue.co.nz"): it would read as part of it.
    const lastWord = message.split(/\s+/).pop() ?? "";
    return `${field}: ${message}${/[.!?]$/.test(message) || /[.@/]/.test(lastWord) ? "" : "."}`;
  }
  return error.message;
}

export const router = t.router;

/** After a successful change, background work that follows changes (the Now
 *  Book It queue, server/nbi/jobs.ts) may start at once instead of at its
 *  next tick. Does nothing unless background jobs run (never in tests). */
const afterChangeHook = t.middleware(async ({ type, next }) => {
  const result = await next();
  if (type === "mutation" && result.ok) afterChange();
  return result;
});

export const publicProcedure = t.procedure.use(afterChangeHook);

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

/**
 * Staff logins are restricted to viewing events and runsheets. Enforcement
 * lives here rather than in each router so nothing can be reached by calling
 * the API directly — hiding buttons in the UI is not a permission model.
 *
 * The rule is deny-by-default for anything that changes data, plus an explicit
 * denylist for sensitive *reads*. Written this way round because a new
 * procedure added later is then blocked for staff until someone deliberately
 * opens it, rather than silently exposed.
 */
const STAFF_BLOCKED_READ_PREFIXES = [
  "payments.",       // money in/out
  "xero.",           // accounting + invoices
  "accountLogins.",  // could mint themselves an owner login
  "reports.",        // revenue reporting
  "dashboard.",      // revenue tiles
  "analytics.",      // revenue + conversion analytics
  "proposals.",      // pricing sent to clients
  "quote",           // quote settings/items — pricing
  "contacts.",       // full client contact book
  "leads.list",      // enquiry pipeline incl. budgets
  "leads.get",
  "notifications.",  // alerts name clients and quote values
  "followUps.",      // client email wording + per-lead response times
  "inbox.",          // client email conversations + mailbox settings
  "holds.",          // date holds and clash checks name enquiries
  "winBack.",        // lost/quiet client lists with contact details
  "team.",           // team access links are logins in their own right
  "apiTokens.",      // API tokens act as the owner
  "portal.",         // client portal links show the client's money
  "tasks.searchLinks", // client names + emails, only needed to create/edit tasks
  "nbi.",            // Now Book It connection: venue id, key status, sync settings
  "budgets.",        // event budget plan, supplier spend and profit
  "contracts.",      // signed contracts: client details, signatures, signer IP
];
/** Mutations a staff login MAY perform: only looking after its own
 *  two-step sign-in (server/auth/twoStepRouter.ts) — everything else is
 *  read-only by choice. */
const STAFF_ALLOWED_MUTATIONS: string[] = [
  "twoStep.begin", "twoStep.finish", "twoStep.newBackupCodes", "twoStep.turnOff", "twoStep.signOutEverywhere",
];

export function staffMayCall(path: string, type: "query" | "mutation" | "subscription"): boolean {
  if (type !== "query") return STAFF_ALLOWED_MUTATIONS.includes(path);
  return !STAFF_BLOCKED_READ_PREFIXES.some(p => path.startsWith(p));
}

const restrictStaff = t.middleware(async opts => {
  const { ctx, next, path, type } = opts;
  if (ctx.isStaff && !staffMayCall(path, type)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This is a staff login — it can view events and runsheets only.",
    });
  }
  return next();
});

export const protectedProcedure = t.procedure.use(afterChangeHook).use(requireUser).use(restrictStaff);

/** The venue owner, or an extra login with full access — not a staff login
 *  and not a team-access-link session. Only they manage who can sign in. */
export function isAccountManager(ctx: { isStaff: boolean; isTeamMember: boolean }): boolean {
  return !ctx.isStaff && !ctx.isTeamMember;
}

export function assertAccountManager(ctx: { isStaff: boolean; isTeamMember: boolean }): void {
  if (!isAccountManager(ctx)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Only the venue owner can manage logins, team links and API tokens." });
  }
}

export const adminProcedure = t.procedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;

    if (!ctx.user || ctx.user.role !== 'admin') {
      throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }

    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
      },
    });
  }),
);
