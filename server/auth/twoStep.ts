/**
 * Two-step sign-in: after the password (or team access link), a 6-digit code
 * from an authenticator app on the person's phone.
 *
 * Who must use it:
 * - the venue owner;
 * - an extra login with full access (Settings → Team → Account logins);
 * - a team access link with the Manager or Admin role.
 * Staff logins and Staff team links may turn it on; once on, it is asked
 * for every time.
 *
 * How a sign-in goes:
 * 1. The password (or link) is right. If two-step applies, no session is
 *    issued yet: a short-lived "pending" cookie (10 minutes) says who is
 *    signing in, and the browser goes to /two-step.
 * 2. /two-step either sets the app up (first time: scan a QR code, enter a
 *    code, save 10 backup codes) or asks for a code (or a backup code).
 * 3. Only then is the real session issued, marked `mfa: true`.
 *
 * Every request then checks the session (server/_core/sdk.ts): a session
 * without the mark is refused for anyone who must use two-step or has it on,
 * so sessions from before this existed end, and turning two-step on ends
 * sessions that didn't pass it. "Sign out everywhere" and a reset by the
 * owner end sessions signed before them (sessionsValidAfter).
 *
 * Codes: each works once (the 30-second step is remembered), one step either
 * side is accepted for a phone clock a little out. Five wrong codes in a row
 * lock codes out for 15 minutes. The app's secret is sealed
 * (server/nbi/secretBox.ts); backup codes are stored only as keyed hashes.
 */
import { createHmac, hkdfSync, randomInt, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import QRCode from "qrcode";
import { and, eq } from "drizzle-orm";
import { SignJWT, jwtVerify } from "jose";
import { COOKIE_NAME } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import { mfaFactors, teamMembers, users, type MfaFactor, type User } from "../../drizzle/schema";
import { getDb } from "../db";
import { ENV } from "../_core/env";
import { getSessionCookieOptions } from "../_core/cookies";
import type { SessionPayload, SessionAccess } from "../_core/sdk";
import { open as openSealed, seal } from "../nbi/secretBox";
import { generateSecret, normaliseCode, otpauthUrl, verifyTotp } from "./totp";

export const ISSUER = "VenueFlow";
export const PENDING_COOKIE = "vf_two_step";
export const PENDING_MINUTES = 10;
/** A new phone's QR code works for this long before it must be shown again. */
export const SETUP_MINUTES = 30;
export const MAX_WRONG = 5;
export const LOCK_MINUTES = 15;
export const BACKUP_CODE_COUNT = 10;

// ─── Who ─────────────────────────────────────────────────────────────────────

/** One person who signs in: the owner or an extra login ("user", users.id),
 *  or a team access link ("team", team_members.id). */
export type TwoStepSubject = {
  type: "user" | "team";
  id: number;
  /** The workspace owner. */
  ownerId: number;
  /** Must use two-step (owner, full-access logins, Manager/Admin links). */
  required: boolean;
  /** Shown in the authenticator app under "VenueFlow". */
  account: string;
};

const MANAGER_ROLES = new Set(["manager", "admin"]);

/** Must this person use two-step? */
export function twoStepRequired(p: { kind: "owner" | "login" | "team"; isStaff?: boolean; teamRole?: string | null }): boolean {
  if (p.kind === "owner") return true;
  if (p.kind === "login") return !p.isStaff;
  return MANAGER_ROLES.has((p.teamRole ?? "staff").toLowerCase());
}

const accountName = (email: string | null | undefined, name: string | null | undefined, fallback: string) =>
  (email?.trim() || name?.trim() || fallback).slice(0, 120);

export function ownerSubject(owner: Pick<User, "id" | "email" | "name">): TwoStepSubject {
  return { type: "user", id: owner.id, ownerId: owner.id, required: true, account: accountName(owner.email, owner.name, "Owner") };
}

export function loginSubject(login: Pick<User, "id" | "email" | "name" | "isStaff">, ownerId: number): TwoStepSubject {
  return { type: "user", id: login.id, ownerId, required: twoStepRequired({ kind: "login", isStaff: login.isStaff }), account: accountName(login.email, login.name, "Login") };
}

export function teamSubject(member: { id: number; ownerId: number; email: string | null; name: string; role: string | null }): TwoStepSubject {
  return { type: "team", id: member.id, ownerId: member.ownerId, required: twoStepRequired({ kind: "team", teamRole: member.role }), account: accountName(member.email, member.name, "Team member") };
}

/** The person behind a signed-in session (owner, extra login or team link). */
export function subjectForSession(owner: Pick<User, "id" | "email" | "name">, access: Pick<SessionAccess, "loginId" | "teamMemberId" | "isStaff" | "teamRole">): Omit<TwoStepSubject, "account"> & { account?: string } {
  if (access.teamMemberId) {
    return { type: "team", id: access.teamMemberId, ownerId: owner.id, required: twoStepRequired({ kind: "team", teamRole: access.teamRole }) };
  }
  if (access.loginId) {
    return { type: "user", id: access.loginId, ownerId: owner.id, required: twoStepRequired({ kind: "login", isStaff: access.isStaff }) };
  }
  return ownerSubject(owner);
}

// ─── Storage ─────────────────────────────────────────────────────────────────

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

async function needDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TwoStepError("unavailable", "Two-step sign-in can't be checked right now. Try again in a minute.");
  return db;
}

export class TwoStepError extends Error {
  constructor(public code: "unavailable" | "locked" | "wrong_code" | "no_setup" | "expired" | "not_allowed" | "already_on", message: string, public until?: Date) {
    super(message);
  }
}

const secretContext = (s: Pick<TwoStepSubject, "type" | "id">) => `two-step:${s.type}:${s.id}`;

export async function getFactor(s: Pick<TwoStepSubject, "type" | "id">, db?: Db): Promise<MfaFactor | null> {
  const conn = db ?? await needDb();
  const [row] = await conn.select().from(mfaFactors).where(and(eq(mfaFactors.subjectType, s.type), eq(mfaFactors.subjectId, s.id))).limit(1);
  return row ?? null;
}

export function isOn(f: Pick<MfaFactor, "confirmedAt" | "secretEnc"> | null | undefined): boolean {
  return !!f?.confirmedAt && !!f.secretEnc;
}

type StoredCode = { h: string; usedAt: string | null };

function readCodes(raw: unknown): StoredCode[] {
  return Array.isArray(raw) ? raw.filter((c): c is StoredCode => !!c && typeof (c as StoredCode).h === "string").map(c => ({ h: c.h, usedAt: typeof c.usedAt === "string" ? c.usedAt : null })) : [];
}

export function backupCodesLeft(f: Pick<MfaFactor, "backupCodes"> | null | undefined): number {
  return readCodes(f?.backupCodes).filter(c => !c.usedAt).length;
}

// ─── Backup codes ────────────────────────────────────────────────────────────

/** No 0/O, 1/I/L: easy to read back off paper. 32 characters, 8 per code
 *  (40 bits), shown as XXXX-XXXX. */
const BACKUP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function newBackupCodes(n = BACKUP_CODE_COUNT): string[] {
  return Array.from({ length: n }, () => {
    let s = "";
    for (let i = 0; i < 8; i++) s += BACKUP_ALPHABET[randomInt(BACKUP_ALPHABET.length)];
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}

/** "abcd efgh" / "ABCD-EFGH" → "ABCDEFGH"; null when it can't be one. */
export function normaliseBackupCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.toUpperCase().replace(/[\s-]/g, "");
  return s.length === 8 && [...s].every(ch => BACKUP_ALPHABET.includes(ch)) ? s : null;
}

let backupKey: Buffer | null = null;
function backupHashKey(): Buffer {
  if (!backupKey) {
    backupKey = Buffer.from(hkdfSync("sha256", Buffer.from(ENV.cookieSecret || "dev-only-secret"), Buffer.from("venueflow/two-step/v1"), Buffer.from("backup-codes"), 32));
  }
  return backupKey;
}
/** For tests: forget the derived key (JWT_SECRET changed). */
export function __resetBackupKeyForTests() { backupKey = null; }

export function hashBackupCode(code: string, s: Pick<TwoStepSubject, "type" | "id">): string {
  return createHmac("sha256", backupHashKey()).update(`${s.type}:${s.id}:${code}`).digest("base64url");
}

// ─── Lockout ─────────────────────────────────────────────────────────────────

function lockedNow(f: Pick<MfaFactor, "lockedUntil">, now: Date): Date | null {
  return f.lockedUntil && f.lockedUntil.getTime() > now.getTime() ? f.lockedUntil : null;
}

const lockMessage = (until: Date) => `Too many wrong codes. Try again after ${until.toLocaleTimeString("en-NZ", { hour: "numeric", minute: "2-digit", timeZone: "Pacific/Auckland" })}.`;

async function registerWrong(db: Db, f: MfaFactor, now: Date): Promise<TwoStepError> {
  const wrong = (f.failedCount ?? 0) + 1;
  if (wrong >= MAX_WRONG) {
    const until = new Date(now.getTime() + LOCK_MINUTES * 60_000);
    await db.update(mfaFactors).set({ failedCount: 0, lockedUntil: until, updatedAt: now }).where(eq(mfaFactors.id, f.id));
    return new TwoStepError("locked", lockMessage(until), until);
  }
  await db.update(mfaFactors).set({ failedCount: wrong, updatedAt: now }).where(eq(mfaFactors.id, f.id));
  const left = MAX_WRONG - wrong;
  return new TwoStepError("wrong_code", `That code didn't work. Check the app shows ${ISSUER} and try the newest code.${left <= 2 ? ` ${left} more ${left === 1 ? "try" : "tries"} before a 15-minute wait.` : ""}`);
}

// ─── Setting up ──────────────────────────────────────────────────────────────

export type SetupStart = { secret: string; otpauthUrl: string; qrSvg: string; account: string };

/** A new secret for this person's phone, kept aside until its first code is
 *  entered (a phone already set up keeps working meanwhile). */
export async function startSetup(subject: TwoStepSubject, now = new Date()): Promise<SetupStart> {
  const db = await needDb();
  const secret = generateSecret();
  const pendingSecretEnc = seal(secret, secretContext(subject));
  await db.insert(mfaFactors).values({
    subjectType: subject.type, subjectId: subject.id, ownerId: subject.ownerId,
    pendingSecretEnc, pendingCreatedAt: now, createdAt: now, updatedAt: now,
  }).onConflictDoUpdate({
    target: [mfaFactors.subjectType, mfaFactors.subjectId],
    set: { pendingSecretEnc, pendingCreatedAt: now, updatedAt: now },
  });
  const url = otpauthUrl({ issuer: ISSUER, account: subject.account, secret });
  const qrSvg = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return { secret, otpauthUrl: url, qrSvg, account: subject.account };
}

/** The first code from the new phone: it becomes the phone in use, with a
 *  fresh set of backup codes (returned once, in clear). */
export async function confirmSetup(subject: Pick<TwoStepSubject, "type" | "id">, code: unknown, now = new Date()): Promise<{ backupCodes: string[] }> {
  const db = await needDb();
  // A wrong code is counted inside the transaction and thrown after it
  // commits (throwing inside would roll the count back).
  const out = await db.transaction(async (tx): Promise<{ backupCodes: string[] } | TwoStepError> => {
    const [f] = await tx.select().from(mfaFactors)
      .where(and(eq(mfaFactors.subjectType, subject.type), eq(mfaFactors.subjectId, subject.id))).for("update").limit(1);
    if (!f?.pendingSecretEnc || !f.pendingCreatedAt) throw new TwoStepError("no_setup", "Start setting up again: the QR code wasn't found.");
    const locked = lockedNow(f, now);
    if (locked) throw new TwoStepError("locked", lockMessage(locked), locked);
    if (now.getTime() - f.pendingCreatedAt.getTime() > SETUP_MINUTES * 60_000) {
      throw new TwoStepError("expired", "That QR code is more than 30 minutes old. Start again to get a new one.");
    }
    const opened = openSealed(f.pendingSecretEnc, secretContext(subject));
    if (!opened.ok) throw new TwoStepError("no_setup", "Start setting up again: the QR code couldn't be read.");
    const step = normaliseCode(code) ? verifyTotp(opened.value, String(code), now.getTime(), null) : null;
    if (step === null) return registerWrong(tx as unknown as Db, f, now);
    const codes = newBackupCodes();
    await tx.update(mfaFactors).set({
      secretEnc: seal(opened.value, secretContext(subject)),
      confirmedAt: now,
      lastUsedStep: step,
      backupCodes: codes.map(c => ({ h: hashBackupCode(c.replace("-", ""), subject), usedAt: null })),
      pendingSecretEnc: null, pendingCreatedAt: null,
      failedCount: 0, lockedUntil: null, updatedAt: now,
    }).where(eq(mfaFactors.id, f.id));
    return { backupCodes: codes };
  });
  if (out instanceof TwoStepError) throw out;
  return out;
}

// ─── Checking a code ─────────────────────────────────────────────────────────

export type Checked = { usedBackupCode: boolean; backupCodesLeft: number };

/** A code from the app, or one of the backup codes (each works once). */
export async function checkCode(subject: Pick<TwoStepSubject, "type" | "id">, code: unknown, now = new Date()): Promise<Checked> {
  const db = await needDb();
  const out = await db.transaction(async (tx): Promise<Checked | TwoStepError> => {
    const [f] = await tx.select().from(mfaFactors)
      .where(and(eq(mfaFactors.subjectType, subject.type), eq(mfaFactors.subjectId, subject.id))).for("update").limit(1);
    if (!f || !isOn(f)) throw new TwoStepError("no_setup", "Two-step sign-in isn't set up for this login.");
    const locked = lockedNow(f, now);
    if (locked) throw new TwoStepError("locked", lockMessage(locked), locked);
    const codes = readCodes(f.backupCodes);
    if (normaliseCode(code)) {
      const opened = openSealed(f.secretEnc, secretContext(subject));
      const step = opened.ok ? verifyTotp(opened.value, String(code), now.getTime(), f.lastUsedStep ?? null) : null;
      if (step !== null) {
        await tx.update(mfaFactors).set({ lastUsedStep: step, failedCount: 0, lockedUntil: null, updatedAt: now }).where(eq(mfaFactors.id, f.id));
        return { usedBackupCode: false, backupCodesLeft: codes.filter(c => !c.usedAt).length };
      }
    } else {
      const backup = normaliseBackupCode(code);
      if (backup) {
        const want = Buffer.from(hashBackupCode(backup, subject));
        let hit = -1;
        codes.forEach((c, i) => {
          const got = Buffer.from(c.h);
          if (!c.usedAt && got.length === want.length && timingSafeEqual(got, want) && hit < 0) hit = i;
        });
        if (hit >= 0) {
          codes[hit] = { ...codes[hit], usedAt: now.toISOString() };
          await tx.update(mfaFactors).set({ backupCodes: codes, failedCount: 0, lockedUntil: null, updatedAt: now }).where(eq(mfaFactors.id, f.id));
          return { usedBackupCode: true, backupCodesLeft: codes.filter(c => !c.usedAt).length };
        }
      }
    }
    return registerWrong(tx as unknown as Db, f, now);
  });
  if (out instanceof TwoStepError) throw out;
  return out;
}

/** New backup codes; the old ones stop working. */
export async function replaceBackupCodes(subject: Pick<TwoStepSubject, "type" | "id">, now = new Date()): Promise<string[]> {
  const db = await needDb();
  const codes = newBackupCodes();
  await db.update(mfaFactors).set({ backupCodes: codes.map(c => ({ h: hashBackupCode(c.replace("-", ""), subject), usedAt: null })), updatedAt: now })
    .where(and(eq(mfaFactors.subjectType, subject.type), eq(mfaFactors.subjectId, subject.id)));
  return codes;
}

export async function removeFactor(subject: Pick<TwoStepSubject, "type" | "id">): Promise<void> {
  const db = await needDb();
  await db.delete(mfaFactors).where(and(eq(mfaFactors.subjectType, subject.type), eq(mfaFactors.subjectId, subject.id)));
}

/** End every session this person signed in before now (whole seconds, so a
 *  session issued in the same request stays good). */
export async function endSessionsBefore(subject: Pick<TwoStepSubject, "type" | "id">, now = new Date()): Promise<Date> {
  const db = await needDb();
  const at = new Date(Math.floor(now.getTime() / 1000) * 1000);
  if (subject.type === "team") await db.update(teamMembers).set({ sessionsValidAfter: at }).where(eq(teamMembers.id, subject.id));
  else await db.update(users).set({ sessionsValidAfter: at }).where(eq(users.id, subject.id));
  return at;
}

// ─── Pending sign-in (between the password and the code) ────────────────────

type Pending = { session: SessionPayload; expiresInMs: number; subject: TwoStepSubject };

const pendingKey = () => new TextEncoder().encode(`${ENV.cookieSecret}:two-step-pending`);

export async function signPending(p: Pending, now = new Date()): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  return new SignJWT({ pts: 1, s: p.session, x: p.expiresInMs, u: p.subject })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setAudience("two-step")
    .setIssuedAt(iat)
    .setExpirationTime(iat + PENDING_MINUTES * 60)
    .sign(pendingKey());
}

export async function readPending(req: Request): Promise<Pending | null> {
  const raw = parseCookie(req.headers.cookie, PENDING_COOKIE);
  if (!raw) return null;
  try {
    const { payload } = await jwtVerify(raw, pendingKey(), { algorithms: ["HS256"], audience: "two-step" });
    const p = payload as { pts?: unknown; s?: SessionPayload; x?: unknown; u?: TwoStepSubject };
    if (p.pts !== 1 || !p.s?.openId || !p.u || (p.u.type !== "user" && p.u.type !== "team") || typeof p.u.id !== "number") return null;
    return { session: p.s, expiresInMs: typeof p.x === "number" ? p.x : 0, subject: p.u };
  } catch {
    return null;
  }
}

function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function clearPending(req: Request, res: Response) {
  res.clearCookie(PENDING_COOKIE, getSessionCookieOptions(req));
}

/** The real session cookie. */
export async function issueSession(req: Request, res: Response, session: SessionPayload, expiresInMs: number, mfa: boolean): Promise<void> {
  const { sdk } = await import("../_core/sdk");
  const token = await sdk.signSession({ ...session, mfa: mfa || undefined }, { expiresInMs });
  res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(req), maxAge: expiresInMs });
  clearPending(req, res);
}

export type TwoStepStage = "setup" | "verify";

/**
 * After a correct password or link: either the real session (two-step
 * doesn't apply), or the pending cookie and the stage /two-step must show.
 */
export async function beginSignIn(req: Request, res: Response, p: Pending): Promise<TwoStepStage | null> {
  const factor = await getFactor(p.subject);
  const on = isOn(factor);
  if (!on && !p.subject.required) {
    await issueSession(req, res, p.session, p.expiresInMs, false);
    return null;
  }
  // No session from before stays on this browser while the code is asked for.
  res.clearCookie(COOKIE_NAME, getSessionCookieOptions(req));
  res.cookie(PENDING_COOKIE, await signPending(p), { ...getSessionCookieOptions(req), maxAge: PENDING_MINUTES * 60_000 });
  return on ? "verify" : "setup";
}

// ─── Every request ───────────────────────────────────────────────────────────

/**
 * Refuses a session that should have passed two-step and didn't, or that was
 * signed before "sign out everywhere" (or a reset). Called by
 * sdk.authenticateWithAccess after the login or link itself was re-checked.
 */
export async function enforceTwoStep(
  owner: User,
  access: SessionAccess & { sessionsValidAfter?: Date | null },
  session: { mfa: boolean; iat: number | null },
): Promise<void> {
  // The password-only owner on a computer with no database (local dev).
  if (!owner.id) return;
  const validAfter = access.teamMemberId || access.loginId ? access.sessionsValidAfter ?? null : owner.sessionsValidAfter ?? null;
  if (validAfter && (session.iat ?? 0) * 1000 < validAfter.getTime()) {
    throw ForbiddenError("Signed out everywhere — sign in again");
  }
  if (session.mfa) return;
  const subject = subjectForSession(owner, access);
  if (subject.required) throw ForbiddenError("Two-step sign-in needed — sign in again");
  // Optional for this person: refused only if they turned it on.
  if (isOn(await getFactor(subject))) throw ForbiddenError("Two-step sign-in needed — sign in again");
}
