import { describe, it, expect, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { nbiConnections } from "../../drizzle/schema";
import { apiKeyContext, getConnectionRow, readApiKey, saveConnection, sealApiKey } from "./connection";
import { open } from "./secretBox";

/**
 * Reading a key sealed before APP_SECRETS_KEY was set seals it again with the
 * current master key, but only while the row still holds that key.
 * Throwaway owner id; skipped without DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;
const OWNER = 985000 + Math.floor(Math.random() * 9999);
const APP_KEY = Buffer.alloc(32, 7).toString("base64");
const OLD = "test_key_old_venue_aaaa";
const NEW = "test_key_new_venue_bbbb";

d("readApiKey seals an older key again only while it is still the saved one", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await (await getDb())!.delete(nbiConnections).where(eq(nbiConnections.ownerId, OWNER));
  });

  /** A row whose key was sealed before APP_SECRETS_KEY was set; returns the row as read. */
  async function rowSealedBeforeAppKey() {
    vi.stubEnv("APP_SECRETS_KEY", "");
    const row = await saveConnection(OWNER, { apiKeyEnc: sealApiKey(OWNER, OLD), apiKeyLast4: "aaaa", apiKeySetAt: new Date() });
    vi.stubEnv("APP_SECRETS_KEY", APP_KEY);
    expect(open(row.apiKeyEnc, apiKeyContext(OWNER))).toMatchObject({ ok: true, value: OLD, stale: true });
    return row;
  }
  const saved = async () => (await getConnectionRow(OWNER))?.apiKeyEnc ?? null;

  it("with nothing changed, the key is sealed again with the current master key", async () => {
    const row = await rowSealedBeforeAppKey();
    expect(await readApiKey(row)).toEqual({ key: OLD, unreadable: false });
    expect(open(await saved(), apiKeyContext(OWNER))).toMatchObject({ ok: true, value: OLD, stale: false });
  });

  it("a new key saved meanwhile isn't overwritten by the old one", async () => {
    const row = await rowSealedBeforeAppKey();
    await saveConnection(OWNER, { apiKeyEnc: sealApiKey(OWNER, NEW), apiKeyLast4: "bbbb", apiKeySetAt: new Date() });
    await readApiKey(row);
    expect(open(await saved(), apiKeyContext(OWNER))).toMatchObject({ ok: true, value: NEW });
    expect((await getConnectionRow(OWNER))?.apiKeyLast4).toBe("bbbb");
  });

  it("a key removed meanwhile stays removed, and a deleted row isn't made again", async () => {
    const row = await rowSealedBeforeAppKey();
    await saveConnection(OWNER, { apiKeyEnc: null, apiKeyLast4: null, apiKeySetAt: null });
    await readApiKey(row);
    expect(await saved()).toBeNull();

    await (await getDb())!.delete(nbiConnections).where(eq(nbiConnections.ownerId, OWNER));
    await readApiKey(row);
    expect(await getConnectionRow(OWNER)).toBeNull();
  });
});
