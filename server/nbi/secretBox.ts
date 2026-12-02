/**
 * Secret box: encrypts integration secrets (today, the NowBookIt API key)
 * before they are stored, so a database copy or backup alone never gives
 * them away. AES-256-GCM, with the row it belongs to bound in as associated
 * data, so a sealed value copied onto another venue's row will not open.
 *
 * Master key:
 *  - APP_SECRETS_KEY (base64 of exactly 32 random bytes) when it is set;
 *  - otherwise one derived with HKDF-SHA256 from JWT_SECRET, under its own
 *    salt and info, so it is never the same bytes that sign logins.
 *
 * A sealed value records which of the two sealed it ("a" or "j"), so adding
 * APP_SECRETS_KEY later doesn't strand keys saved before it.
 *
 * Format: "v1.<kid>.<iv b64url>.<tag b64url>.<ciphertext b64url>".
 *
 * Nothing here runs at boot and nothing throws out of `open`: a value that
 * can't be read (the master key changed, or the value was damaged) comes back
 * as { ok: false }, and the caller asks the owner to paste the key again.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { ENV } from "../_core/env";

const VERSION = "v1";
const HKDF_SALT = "venueflow/secret-box/v1";
const HKDF_INFO = "integration-secrets (NowBookIt API keys)";

export type KeyId = "a" | "j";

export type SecretKeys = {
  /** APP_SECRETS_KEY as set in the environment (base64 of 32 bytes), or "". */
  appSecretsKey?: string;
  /** JWT_SECRET (the login-signing secret). */
  jwtSecret?: string;
};

export class SecretBoxConfigError extends Error {}

function decodeAppKey(raw: string): Buffer {
  const trimmed = raw.trim();
  const buf = Buffer.from(trimmed, "base64");
  // Buffer.from ignores characters it can't decode, so check it round-trips.
  const canonical = buf.toString("base64").replace(/=+$/, "");
  if (buf.length !== 32 || canonical !== trimmed.replace(/=+$/, "")) {
    throw new SecretBoxConfigError("APP_SECRETS_KEY must be the base64 of exactly 32 random bytes (for example: openssl rand -base64 32).");
  }
  return buf;
}

function resolveKeys(keys?: SecretKeys) {
  const appSecretsKey = keys?.appSecretsKey ?? process.env.APP_SECRETS_KEY ?? "";
  const jwtSecret = keys?.jwtSecret ?? ENV.cookieSecret;
  return { appSecretsKey, jwtSecret };
}

function keyFor(kid: KeyId, keys?: SecretKeys): Buffer {
  const { appSecretsKey, jwtSecret } = resolveKeys(keys);
  if (kid === "a") {
    if (!appSecretsKey.trim()) throw new SecretBoxConfigError("APP_SECRETS_KEY is not set.");
    return decodeAppKey(appSecretsKey);
  }
  if (!jwtSecret) throw new SecretBoxConfigError("JWT_SECRET is not set.");
  return Buffer.from(hkdfSync("sha256", Buffer.from(jwtSecret, "utf8"), HKDF_SALT, HKDF_INFO, 32));
}

/** The key new values are sealed with. Throws SecretBoxConfigError when
 *  APP_SECRETS_KEY is set but malformed (never silently falls back). */
export function currentKeyId(keys?: SecretKeys): KeyId {
  const { appSecretsKey } = resolveKeys(keys);
  if (appSecretsKey.trim()) {
    decodeAppKey(appSecretsKey);
    return "a";
  }
  return "j";
}

const b64u = (b: Buffer) => b.toString("base64url");

/** Encrypt `plaintext`. `context` names what it belongs to (for example
 *  "nbi-api-key:owner:12") and must be given again to open it. */
export function seal(plaintext: string, context: string, keys?: SecretKeys): string {
  const kid = currentKeyId(keys);
  const key = keyFor(kid, keys);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, kid, b64u(iv), b64u(tag), b64u(ct)].join(".");
}

export type Opened =
  | { ok: true; value: string; keyId: KeyId; /** sealed with an older key: seal it again */ stale: boolean }
  | { ok: false; reason: "malformed" | "no_key" | "wrong_key_or_damaged" };

/** Decrypt a value from `seal`. Never throws. */
export function open(sealed: string | null | undefined, context: string, keys?: SecretKeys): Opened {
  if (!sealed) return { ok: false, reason: "malformed" };
  const parts = sealed.split(".");
  if (parts.length !== 5 || parts[0] !== VERSION || (parts[1] !== "a" && parts[1] !== "j")) {
    return { ok: false, reason: "malformed" };
  }
  const kid = parts[1] as KeyId;
  let key: Buffer;
  try {
    key = keyFor(kid, keys);
  } catch {
    return { ok: false, reason: "no_key" };
  }
  try {
    const iv = Buffer.from(parts[2], "base64url");
    const tag = Buffer.from(parts[3], "base64url");
    const ct = Buffer.from(parts[4], "base64url");
    if (iv.length !== 12 || tag.length !== 16) return { ok: false, reason: "malformed" };
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(tag);
    const value = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    let stale = false;
    try { stale = currentKeyId(keys) !== kid; } catch { stale = false; }
    return { ok: true, value, keyId: kid, stale };
  } catch {
    return { ok: false, reason: "wrong_key_or_damaged" };
  }
}

/** What the owner sees when a saved key can't be read any more. */
export const UNREADABLE_KEY_MESSAGE = "VenueFlow can't read your saved key any more. Paste it again.";
