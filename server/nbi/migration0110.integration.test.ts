import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

/**
 * Migration 0110 switches the older Now Book It connection off: its switch
 * goes to 0 and its key and webhook secret are cleared. Nothing else changes:
 * no column is dropped, the other old settings stay, and bookings (including
 * ones it sent or imported, with their "nbiBookingId") are left as they are.
 * Run twice, the second run changes nothing. Runs in a throwaway schema with
 * just the columns it touches; skipped without DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;

const SQL = fs.readFileSync(path.resolve(__dirname, "../../drizzle/0110_nbi_old_connection_off.sql"), "utf8");

d("migration 0110: the older Now Book It connection off", () => {
  it("clears the switch, key and webhook secret, keeps everything else, and is safe to run again", async () => {
    // Statements only (comments may mention what it doesn't do).
    expect(SQL.replace(/--.*$/gm, "")).not.toMatch(/\b(DROP|DELETE|ALTER|TRUNCATE|INSERT)\b/i);
    const schema = `mig0110_${process.pid}_${Date.now()}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const statements = SQL.split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean);
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      await client.query(`CREATE TABLE "venue_settings" (
        "id" serial PRIMARY KEY, "ownerId" integer NOT NULL, "name" varchar(255),
        "nbiApiKey" text, "nbiVenueId" varchar(100), "nbiAccountId" varchar(100), "nbiServiceId" varchar(100),
        "nbiSectionId" varchar(100), "nbiSyncEnabled" integer DEFAULT 0, "nbiServiceMappings" text, "nbiWebhookSecret" varchar(64)
      )`);
      await client.query(`CREATE TABLE "bookings" ("id" serial PRIMARY KEY, "ownerId" integer NOT NULL, "eventType" varchar(255), "nbiBookingId" varchar(100))`);
      await client.query(`INSERT INTO "venue_settings" ("ownerId", "name", "nbiApiKey", "nbiVenueId", "nbiAccountId", "nbiServiceId", "nbiSectionId", "nbiSyncEnabled", "nbiServiceMappings", "nbiWebhookSecret") VALUES
        (1, 'On', 'test_key_1', '9999', 'acct_test_1', 'Dinner', 'all', 1, '[]', 'whtest_secret_1'),
        (2, 'Paused', NULL, '8888', 'acct_test_2', NULL, NULL, 0, NULL, 'whtest_secret_2'),
        (3, 'Never set up', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)`);
      await client.query(`INSERT INTO "bookings" ("ownerId", "eventType", "nbiBookingId") VALUES
        (1, 'Birthday dinner', '77001'), (1, 'Booking (from NowBookIt)', '88002'), (2, 'Wedding', NULL)`);
      const bookingsBefore = (await client.query(`SELECT * FROM "bookings" ORDER BY "id"`)).rows;

      let changed = 0;
      for (const s of statements) changed += (await client.query(s)).rowCount ?? 0;
      expect(changed).toBe(3);
      const { rows } = await client.query(`SELECT * FROM "venue_settings" ORDER BY "ownerId"`);
      expect(rows).toEqual([
        { id: 1, ownerId: 1, name: "On", nbiApiKey: null, nbiVenueId: "9999", nbiAccountId: "acct_test_1", nbiServiceId: "Dinner", nbiSectionId: "all", nbiSyncEnabled: 0, nbiServiceMappings: "[]", nbiWebhookSecret: null },
        { id: 2, ownerId: 2, name: "Paused", nbiApiKey: null, nbiVenueId: "8888", nbiAccountId: "acct_test_2", nbiServiceId: null, nbiSectionId: null, nbiSyncEnabled: 0, nbiServiceMappings: null, nbiWebhookSecret: null },
        { id: 3, ownerId: 3, name: "Never set up", nbiApiKey: null, nbiVenueId: null, nbiAccountId: null, nbiServiceId: null, nbiSectionId: null, nbiSyncEnabled: 0, nbiServiceMappings: null, nbiWebhookSecret: null },
      ]);
      expect((await client.query(`SELECT * FROM "bookings" ORDER BY "id"`)).rows).toEqual(bookingsBefore);

      // Again: nothing left to change.
      let again = 0;
      for (const s of statements) again += (await client.query(s)).rowCount ?? 0;
      expect(again).toBe(0);
      expect((await client.query(`SELECT * FROM "venue_settings" ORDER BY "ownerId"`)).rows).toEqual(rows);
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await client.end();
    }
  });
});
