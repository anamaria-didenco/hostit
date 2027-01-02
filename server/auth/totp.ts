/**
 * Authenticator app codes (TOTP, RFC 6238): the 6-digit code Google
 * Authenticator, Microsoft Authenticator, 1Password and the like show,
 * changing every 30 seconds. HMAC-SHA1, as every one of those apps expects.
 * Pure functions, no I/O.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const STEP_SECONDS = 30;
export const DIGITS = 6;
/** Codes from one step either side are accepted: a phone clock a little out,
 *  or a code typed just as it changed. */
export const WINDOW = 1;

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("Not a base32 secret");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new secret: 20 random bytes (160 bits), base32 as the apps expect. */
export function generateSecret(): string {
  return base32Encode(randomBytes(20));
}

/** The code for one counter value (RFC 4226). */
export function hotp(secret: Buffer, counter: number, digits = DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export function stepAt(nowMs: number): number {
  return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

/** The code an app shows at a moment. */
export function totpAt(secretB32: string, nowMs: number, digits = DIGITS): string {
  return hotp(base32Decode(secretB32), stepAt(nowMs), digits);
}

/** "123 456" or "123-456" → "123456"; anything that isn't 6 digits → null. */
export function normaliseCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = input.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/**
 * The step a code is good for, or null. A code for a step at or before
 * `lastUsedStep` is refused, so each code works once (someone watching over
 * a shoulder can't reuse it).
 */
export function verifyTotp(secretB32: string, code: string, nowMs: number, lastUsedStep: number | null): number | null {
  const want = normaliseCode(code);
  if (!want) return null;
  const secret = base32Decode(secretB32);
  const now = stepAt(nowMs);
  let found: number | null = null;
  // Check every step in the window (no early exit), so timing says nothing.
  for (let s = now - WINDOW; s <= now + WINDOW; s++) {
    const got = hotp(secret, s);
    if (timingSafeEqual(Buffer.from(got), Buffer.from(want)) && found === null) found = s;
  }
  if (found === null) return null;
  if (lastUsedStep !== null && found <= lastUsedStep) return null;
  return found;
}

/** The link an authenticator app reads from the QR code. */
export function otpauthUrl(opts: { issuer: string; account: string; secret: string }): string {
  const label = `${encodeURIComponent(opts.issuer)}:${encodeURIComponent(opts.account)}`;
  const q = new URLSearchParams({ secret: opts.secret, issuer: opts.issuer, algorithm: "SHA1", digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${q.toString()}`;
}
