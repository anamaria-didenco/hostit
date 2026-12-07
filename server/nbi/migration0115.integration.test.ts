import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

/**
 * Migration 0115 deletes any Now Book It connection that used the older POS
 * key, the way "Delete connection" does: its area choices and queued work go
 * too. Organisation-key connections, their areas and queue, the diary links
 * and the sync log are left alone. Run twice, the second run changes nothing.
 * Runs in a throwaway schema with just the columns it touches; skipped
 * without DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;

const SQL = fs.readFileSync(path.resolve(__dirname, "../../drizzle/0115_nbi_drop_pos_connections.sql"), "utf8");

d("migration 0115: POS-key connections removed", () => {
  it("deletes only the POS connection and its areas and queue, and is safe to run again", async () => {
    expect(SQL.replace(/--.*$/gm, "")).not.toMatch(/\b(DROP|ALTER|TRUNCATE|INSERT|UPDATE)\b/i);
    const schema = `mig0115_${process.pid}_${Date.now()}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const statements = SQL.split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean);
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      await client.query(`CREATE TABLE "nbi_connections" ("id" serial PRIMARY KEY, "ownerId" integer NOT NULL, "kind" varchar(10) DEFAULT 'platform' NOT NULL, "venueId" varchar(100))`);
      await client.query(`CREATE TABLE "nbi_area_mappings" ("id" serial PRIMARY KEY, "ownerId" integer NOT NULL, "connectionKey" varchar(120), "sectionId" varchar(150) NOT NULL)`);
      await client.query(`CREATE TABLE "nbi_queue" ("id" serial PRIMARY KEY, "ownerId" integer NOT NULL, "bookingId" integer NOT NULL)`);
      await client.query(`CREATE TABLE "nbi_links" ("id" serial PRIMARY KEY, "ownerId" integer NOT NULL, "bookingId" integer NOT NULL)`);
      await client.query(`CREATE TABLE "nbi_sync_log" ("id" serial PRIMARY KEY, "ownerId" integer NOT NULL, "message" text)`);
      await client.query(`INSERT INTO "nbi_connections" ("ownerId", "kind", "venueId") VALUES (1, 'platform', '1001'), (2, 'pos', 'pos_venue_test')`);
      await client.query(`INSERT INTO "nbi_area_mappings" ("ownerId", "connectionKey", "sectionId") VALUES
        (1, 'production:1001', 'section_main'), (2, 'pos:production:pos_venue_test', 'Main'), (2, 'pos:uat:pos_venue_test', 'Patio')`);
      await client.query(`INSERT INTO "nbi_queue" ("ownerId", "bookingId") VALUES (1, 10), (2, 20), (2, 21)`);
      await client.query(`INSERT INTO "nbi_links" ("ownerId", "bookingId") VALUES (1, 10), (2, 20)`);
      await client.query(`INSERT INTO "nbi_sync_log" ("ownerId", "message") VALUES (1, 'sent'), (2, 'sent')`);

      let changed = 0;
      for (const s of statements) changed += (await client.query(s)).rowCount ?? 0;
      expect(changed).toBe(5);
      expect((await client.query(`SELECT "ownerId", "kind" FROM "nbi_connections" ORDER BY "id"`)).rows).toEqual([{ ownerId: 1, kind: "platform" }]);
      expect((await client.query(`SELECT "ownerId", "sectionId" FROM "nbi_area_mappings" ORDER BY "id"`)).rows).toEqual([{ ownerId: 1, sectionId: "section_main" }]);
      expect((await client.query(`SELECT "ownerId", "bookingId" FROM "nbi_queue" ORDER BY "id"`)).rows).toEqual([{ ownerId: 1, bookingId: 10 }]);
      expect((await client.query(`SELECT count(*)::int AS n FROM "nbi_links"`)).rows[0].n).toBe(2);
      expect((await client.query(`SELECT count(*)::int AS n FROM "nbi_sync_log"`)).rows[0].n).toBe(2);

      let again = 0;
      for (const s of statements) again += (await client.query(s)).rowCount ?? 0;
      expect(again).toBe(0);
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await client.end();
    }
  });
});
