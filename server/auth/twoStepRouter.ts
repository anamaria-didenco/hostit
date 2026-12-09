/**
 * Two-step sign-in from inside VenueFlow (signed in): your own status, a new
 * phone, new backup codes, turning it off where it isn't required, signing
 * out everywhere, and — for the owner — resetting someone else's when they
 * lose their phone. Signing in itself is server/auth/twoStepRoutes.ts.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { parse as parseCookies } from "cookie";
import { COOKIE_NAME } from "@shared/const";
import { mfaFactors, teamMembers, users } from "../../drizzle/schema";
import { getDb } from "../db";
import { sdk, type SessionPayload } from "../_core/sdk";
import { assertAccountManager, protectedProcedure, router } from "../_core/trpc";
import type { TrpcContext } from "../_core/context";
import {
  backupCodesLeft, checkCode, confirmSetup, endSessionsBefore, getFactor, isOn, issueSession, removeFactor, replaceBackupCodes,
  startSetup, subjectForSession, TwoStepError, type TwoStepSubject,
} from "./twoStep";

type Ctx = TrpcContext & { user: NonNullable<TrpcContext["user"]> };

function toTrpc(e: unknown): never {
  if (e instanceof TwoStepError) {
    throw new TRPCError({
      code: e.code === "locked" ? "TOO_MANY_REQUESTS" : e.code === "unavailable" ? "INTERNAL_SERVER_ERROR" : "BAD_REQUEST",
      message: e.message,
    });
  }
  throw e;
}

/** Who this session is, with the name the authenticator app shows. */
async function me(ctx: Ctx): Promise<TwoStepSubject> {
  const access = { loginId: ctx.loginId ?? null, teamMemberId: ctx.teamMemberId ?? null, isStaff: ctx.isStaff, teamRole: ctx.teamRole ?? null };
  const base = subjectForSession(ctx.user, access);
  if (base.account) {
    // The password-only owner has no email: the app shows the venue's name.
    if (!ctx.user.email) {
      const { getVenueSettings } = await import("../db");
      const venueName = (await getVenueSettings(ctx.user.id).catch(() => null))?.name?.trim();
      if (venueName) return { ...base, account: venueName.slice(0, 120) } as TwoStepSubject;
    }
    return base as TwoStepSubject;
  }
  const db = await getDb();
  let account = ctx.actorName ?? "VenueFlow";
  if (db && base.type === "team") {
    const [m] = await db.select({ email: teamMembers.email, name: teamMembers.name }).from(teamMembers).where(eq(teamMembers.id, base.id)).limit(1);
    account = m?.email || m?.name || account;
  } else if (db) {
    const [u] = await db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, base.id)).limit(1);
    account = u?.email || u?.name || account;
  }
  return { ...base, account: account.slice(0, 120) };
}

/** This browser's session again, newly signed (after two-step was turned on
 *  here, or after "sign out everywhere"), keeping how long it had left. */
async function reissue(ctx: Ctx, mfa: boolean): Promise<void> {
  const raw = parseCookies(ctx.req.headers.cookie ?? "")[COOKIE_NAME];
  const s = await sdk.verifySession(raw);
  if (!s) return;
  const payload: SessionPayload = {
    openId: s.openId, appId: s.appId, name: s.name,
    ...(s.isTeamMember ? { isTeamMember: true } : {}),
    ...(s.isStaff ? { isStaff: true } : {}),
    ...(s.loginId ? { loginId: s.loginId } : {}),
    ...(s.teamMemberId ? { teamMemberId: s.teamMemberId } : {}),
  };
  const left = s.exp ? s.exp * 1000 - Date.now() : 30 * 24 * 3600_000;
  await issueSession(ctx.req, ctx.res, payload, Math.max(60_000, left), mfa || s.mfa);
}

const code = z.string().trim().min(6, "Enter the code.").max(20, "Enter the code.");

export const twoStepRouter = router({
  status: protectedProcedure.query(async ({ ctx }) => {
    const subject = await me(ctx);
    const f = await getFactor(subject).catch(() => null);
    return {
      on: isOn(f),
      required: subject.required,
      setUpAt: f?.confirmedAt ?? null,
      backupCodesLeft: isOn(f) ? backupCodesLeft(f) : 0,
      account: subject.account,
    };
  }),

  /** A QR code for a phone: turning two-step on, or moving it to a new
   *  phone (the old one keeps working until the new one's code is in). */
  begin: protectedProcedure.mutation(async ({ ctx }) => {
    try {
      const s = await startSetup(await me(ctx));
      return { secret: s.secret, qrSvg: s.qrSvg, account: s.account };
    } catch (e) { toTrpc(e); }
  }),

  /** The new phone's first code. Moving phones also needs a code from the
   *  current one (or a backup code), so a session left open on someone
   *  else's computer can't move it to their phone. */
  finish: protectedProcedure
    .input(z.object({ code, currentCode: code.optional() }))
    .mutation(async ({ ctx, input }) => {
      const subject = await me(ctx);
      try {
        const f = await getFactor(subject);
        if (isOn(f)) {
          if (!input.currentCode) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a code from your current app (or a backup code) too." });
          await checkCode(subject, input.currentCode);
        }
        const { backupCodes } = await confirmSetup(subject, input.code);
        // This browser has now passed two-step.
        await reissue(ctx, true);
        return { backupCodes };
      } catch (e) { toTrpc(e); }
    }),

  newBackupCodes: protectedProcedure
    .input(z.object({ code }))
    .mutation(async ({ ctx, input }) => {
      const subject = await me(ctx);
      try {
        await checkCode(subject, input.code);
        return { backupCodes: await replaceBackupCodes(subject) };
      } catch (e) { toTrpc(e); }
    }),

  /** Only where it isn't required (Staff logins and Staff links). */
  turnOff: protectedProcedure
    .input(z.object({ code }))
    .mutation(async ({ ctx, input }) => {
      const subject = await me(ctx);
      if (subject.required) throw new TRPCError({ code: "FORBIDDEN", message: "Two-step sign-in can't be turned off for this login." });
      try {
        await checkCode(subject, input.code);
        await removeFactor(subject);
        return { success: true };
      } catch (e) { toTrpc(e); }
    }),

  /** Ends every other session of this login (phones, other computers);
   *  this browser stays signed in. */
  signOutEverywhere: protectedProcedure.mutation(async ({ ctx }) => {
    const subject = await me(ctx);
    try {
      await endSessionsBefore(subject);
      await reissue(ctx, false);
      return { success: true };
    } catch (e) { toTrpc(e); }
  }),

  /** Owner: who has two-step on, for Settings → Team. */
  people: protectedProcedure.query(async ({ ctx }) => {
    assertAccountManager(ctx);
    const db = await getDb();
    if (!db) return [];
    const rows = await db.select({ subjectType: mfaFactors.subjectType, subjectId: mfaFactors.subjectId, confirmedAt: mfaFactors.confirmedAt, secretEnc: mfaFactors.secretEnc })
      .from(mfaFactors).where(eq(mfaFactors.ownerId, ctx.user.id));
    return rows.filter(r => isOn(r)).map(r => ({ kind: r.subjectType === "team" ? "team" as const : "login" as const, id: r.subjectId }));
  }),

  /** Owner: someone lost their phone. Their two-step is removed and every
   *  session they have ends; they set it up again at their next sign-in. */
  resetFor: protectedProcedure
    .input(z.object({ kind: z.enum(["login", "team"]), id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      assertAccountManager(ctx);
      if (ctx.user.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Admin only." });
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      if (input.kind === "login") {
        const [row] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, input.id), eq(users.workspaceOwnerId, ctx.user.id))).limit(1);
        if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Login not found." });
        if (ctx.loginId === row.id) throw new TRPCError({ code: "BAD_REQUEST", message: "To change your own phone, use Two-step sign-in in the menu." });
      } else {
        const [row] = await db.select({ id: teamMembers.id }).from(teamMembers).where(and(eq(teamMembers.id, input.id), eq(teamMembers.ownerId, ctx.user.id))).limit(1);
        if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Team member not found." });
      }
      const subject = { type: input.kind === "team" ? "team" as const : "user" as const, id: input.id };
      await removeFactor(subject);
      await endSessionsBefore(subject);
      return { success: true };
    }),
});
