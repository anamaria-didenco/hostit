import { describe, it, expect } from "vitest";
import { base32Decode, base32Encode, generateSecret, hotp, normaliseCode, otpauthUrl, stepAt, totpAt, verifyTotp } from "./totp";

// RFC 6238 appendix B, SHA-1: the secret is the ASCII "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("authenticator app codes (RFC 6238)", () => {
  it("match the RFC's test values (last 6 of the 8 digits)", () => {
    expect(RFC_SECRET).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    const at = (sec: number) => totpAt(RFC_SECRET, sec * 1000, 8);
    expect(at(59)).toBe("94287082");
    expect(at(1111111109)).toBe("07081804");
    expect(at(1234567890)).toBe("89005924");
    expect(at(2000000000)).toBe("69279037");
    expect(totpAt(RFC_SECRET, 59_000)).toBe("287082");
    // RFC 4226's HOTP values for the same key.
    expect(hotp(Buffer.from("12345678901234567890"), 0)).toBe("755224");
    expect(hotp(Buffer.from("12345678901234567890"), 9)).toBe("520489");
  });

  it("base32 goes both ways, and a new secret is 160 bits", () => {
    const buf = Buffer.from([0, 1, 2, 250, 255, 7, 9]);
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
    expect(base32Decode("gezd gnbv-gy3t")).toEqual(base32Decode("GEZDGNBVGY3T"));
    expect(() => base32Decode("0189")).toThrow();
    const s = generateSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
    expect(generateSecret()).not.toBe(s);
  });

  it("accepts the code now and one step either side, and nothing further", () => {
    const now = 1_800_000_000_000;
    const step = stepAt(now);
    const codeAt = (s: number) => hotp(base32Decode(RFC_SECRET), s);
    expect(verifyTotp(RFC_SECRET, codeAt(step), now, null)).toBe(step);
    expect(verifyTotp(RFC_SECRET, codeAt(step - 1), now, null)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, codeAt(step + 1), now, null)).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, codeAt(step - 2), now, null)).toBeNull();
    expect(verifyTotp(RFC_SECRET, codeAt(step + 2), now, null)).toBeNull();
  });

  it("a code works once: a step at or before the last one used is refused", () => {
    const now = 1_800_000_000_000;
    const step = stepAt(now);
    const code = hotp(base32Decode(RFC_SECRET), step);
    expect(verifyTotp(RFC_SECRET, code, now, step)).toBeNull();
    expect(verifyTotp(RFC_SECRET, code, now, step - 1)).toBe(step);
    // The previous step's code after the current one was used: refused.
    expect(verifyTotp(RFC_SECRET, hotp(base32Decode(RFC_SECRET), step - 1), now, step)).toBeNull();
  });

  it("takes spaces and dashes, refuses anything that isn't 6 digits", () => {
    expect(normaliseCode("123 456")).toBe("123456");
    expect(normaliseCode("123-456")).toBe("123456");
    expect(normaliseCode("12345")).toBeNull();
    expect(normaliseCode("1234567")).toBeNull();
    expect(normaliseCode("12a456")).toBeNull();
    expect(normaliseCode(123456)).toBeNull();
    expect(verifyTotp(RFC_SECRET, "abcdef", Date.now(), null)).toBeNull();
  });

  it("the QR link names VenueFlow and the account", () => {
    const url = otpauthUrl({ issuer: "VenueFlow", account: "owner@example.test", secret: RFC_SECRET });
    expect(url).toBe(`otpauth://totp/VenueFlow:owner%40example.test?secret=${RFC_SECRET}&issuer=VenueFlow&algorithm=SHA1&digits=6&period=30`);
  });
});
