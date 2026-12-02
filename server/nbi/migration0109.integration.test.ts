import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

/**
 * Migration 0109 was changed after some development databases had run it:
 * nbi_links got "spaceIds" and "spaceNames". VenueFlow's migration runner
 * (server/_core/index.ts) runs a migration again when its file changes, so
 * the current 0109's statements for nbi_links, run over the first version's
 * table, must add them. Only those statements run here (the rest of 0109
 * puts triggers on shared tables), in a throwaway schema; skipped without
 * DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;

// nbi_links as the first 0109 made it.
const FIRST_LINKS_TABLE = `CREATE TABLE "nbi_links" (
  "id" serial PRIMARY KEY NOT NULL,
  "ownerId" integer NOT NULL,
  "bookingId" integer NOT NULL,
  "linkKey" varchar(200) NOT NULL,
  "connectionKey" varchar(120) NOT NULL,
  "sectionId" varchar(150) NOT NULL,
  "sectionName" varchar(255),
  "serviceId" varchar(150),
  "nbiReservationId" varchar(150),
  "previousReservationIds" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "toCancelIds" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "bookingRef" varchar(50),
  "refToken" varchar(40) NOT NULL,
  "state" varchar(16) DEFAULT 'pending' NOT NULL,
  "createdAt" timestamp DEFAULT now() NOT NULL,
  "updatedAt" timestamp DEFAULT now() NOT NULL
)`;

d("migration 0109 run again over its first version", () => {
  it("adds the links' spaceIds and spaceNames, filling [] for rows already there, and stays harmless when run once more", async () => {
    const schema = `mig0109_${process.pid}_${Date.now()}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const statements = fs.readFileSync(path.resolve(__dirname, "../../drizzle/0109_nbi_sync.sql"), "utf8")
      .split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean)
      .filter(s => /"nbi_links"/.test(s));
    const columns = async () => (await client.query(
      "select column_name from information_schema.columns where table_schema = $1 and table_name = 'nbi_links'", [schema],
    )).rows.map((r: { column_name: string }) => r.column_name);
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      await client.query(FIRST_LINKS_TABLE);
      await client.query(`INSERT INTO "nbi_links" ("ownerId", "bookingId", "linkKey", "connectionKey", "sectionId", "refToken") VALUES (1, 2, 'section:a', 'uat:1', 'a', 'VF#2-abcd')`);
      expect(await columns()).not.toContain("spaceIds");
      for (const s of statements) await client.query(s);
      expect(await columns()).toEqual(expect.arrayContaining(["spaceIds", "spaceNames"]));
      const { rows } = await client.query(`SELECT "spaceIds", "spaceNames" FROM "nbi_links"`);
      expect(rows).toEqual([{ spaceIds: [], spaceNames: [] }]);
      for (const s of statements) await client.query(s);
      expect((await columns()).filter(c => c === "spaceIds" || c === "spaceNames")).toHaveLength(2);
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await client.end();
    }
  });
});
