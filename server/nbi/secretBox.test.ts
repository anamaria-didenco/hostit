import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { currentKeyId, open, seal, SecretBoxConfigError } from "./secretBox";

const APP_KEY = randomBytes(32).toString("base64");
const OTHER_APP_KEY = randomBytes(32).toString("base64");
const JWT = "test-jwt-secret-0123456789abcdef";
const CTX = "nbi-api-key:owner:42";
const KEY = "test_key_secretbox_0001";

describe("secret box", () => {
  it("round-trips with APP_SECRETS_KEY and never stores the plain text", () => {
    const keys = { appSecretsKey: APP_KEY, jwtSecret: JWT };
    const sealed = seal(KEY, CTX, keys);
    expect(sealed.startsWith("v1.a.")).toBe(true);
    expect(sealed).not.toContain(KEY);
    expect(sealed).not.toContain(Buffer.from(KEY).toString("base64"));
    expect(open(sealed, CTX, keys)).toEqual({ ok: true, value: KEY, keyId: "a", stale: false });
  });

  it("falls back to a key derived from JWT_SECRET when APP_SECRETS_KEY is not set", () => {
    const keys = { appSecretsKey: "", jwtSecret: JWT };
    const sealed = seal(KEY, CTX, keys);
    expect(sealed.startsWith("v1.j.")).toBe(true);
    expect(open(sealed, CTX, keys)).toMatchObject({ ok: true, value: KEY, keyId: "j" });
  });

  it("uses a fresh IV every time", () => {
    const keys = { appSecretsKey: APP_KEY };
    expect(seal(KEY, CTX, keys)).not.toBe(seal(KEY, CTX, keys));
  });

  it("refuses a tampered value", () => {
    const keys = { appSecretsKey: APP_KEY };
    const sealed = seal(KEY, CTX, keys);
    const parts = sealed.split(".");
    const ct = Buffer.from(parts[4], "base64url");
    ct[0] ^= 1;
    const tampered = [...parts.slice(0, 4), ct.toString("base64url")].join(".");
    expect(open(tampered, CTX, keys)).toEqual({ ok: false, reason: "wrong_key_or_damaged" });
    const tag = Buffer.from(parts[3], "base64url");
    tag[3] ^= 0x80;
    expect(open([parts[0], parts[1], parts[2], tag.toString("base64url"), parts[4]].join("."), CTX, keys))
      .toEqual({ ok: false, reason: "wrong_key_or_damaged" });
  });

  it("refuses a value moved onto another owner's row", () => {
    const keys = { appSecretsKey: APP_KEY };
    const sealed = seal(KEY, CTX, keys);
    expect(open(sealed, "nbi-api-key:owner:43", keys)).toEqual({ ok: false, reason: "wrong_key_or_damaged" });
  });

  it("can't open with the wrong master key, and says so without throwing", () => {
    const sealed = seal(KEY, CTX, { appSecretsKey: APP_KEY });
    expect(open(sealed, CTX, { appSecretsKey: OTHER_APP_KEY })).toEqual({ ok: false, reason: "wrong_key_or_damaged" });
    const jwtSealed = seal(KEY, CTX, { appSecretsKey: "", jwtSecret: JWT });
    expect(open(jwtSealed, CTX, { appSecretsKey: "", jwtSecret: JWT + "-rotated" })).toEqual({ ok: false, reason: "wrong_key_or_damaged" });
  });

  it("a value sealed with APP_SECRETS_KEY can't be read once that key is removed", () => {
    const sealed = seal(KEY, CTX, { appSecretsKey: APP_KEY, jwtSecret: JWT });
    expect(open(sealed, CTX, { appSecretsKey: "", jwtSecret: JWT })).toEqual({ ok: false, reason: "no_key" });
  });

  it("adding APP_SECRETS_KEY later still opens older values, marked stale so they can be sealed again", () => {
    const old = seal(KEY, CTX, { appSecretsKey: "", jwtSecret: JWT });
    expect(open(old, CTX, { appSecretsKey: APP_KEY, jwtSecret: JWT })).toEqual({ ok: true, value: KEY, keyId: "j", stale: true });
  });

  it("garbage never throws", () => {
    for (const bad of [null, undefined, "", "plain", "v1.a.x.y", "v2.a.a.b.c", "v1.z.a.b.c", "v1.a.!!!.b.c"]) {
      const r = open(bad as string, CTX, { appSecretsKey: APP_KEY });
      expect(r.ok).toBe(false);
    }
  });

  it("a malformed APP_SECRETS_KEY is refused, never silently replaced", () => {
    expect(() => currentKeyId({ appSecretsKey: "too-short" })).toThrow(SecretBoxConfigError);
    expect(() => seal(KEY, CTX, { appSecretsKey: Buffer.alloc(16).toString("base64") })).toThrow(SecretBoxConfigError);
    expect(() => seal(KEY, CTX, { appSecretsKey: "not base64 at all, not 32 bytes!!!!!!!!!!!!!!" })).toThrow(SecretBoxConfigError);
  });

  it("the JWT-derived key is not the JWT secret itself", () => {
    // Sealing with a raw-JWT-as-APP-key must not open the JWT-derived value.
    const sealed = seal(KEY, CTX, { appSecretsKey: "", jwtSecret: JWT });
    const parts = sealed.split(".");
    const asAppKey = [parts[0], "a", ...parts.slice(2)].join(".");
    const rawJwt32 = Buffer.alloc(32);
    Buffer.from(JWT).copy(rawJwt32);
    expect(open(asAppKey, CTX, { appSecretsKey: rawJwt32.toString("base64") }).ok).toBe(false);
  });
});
