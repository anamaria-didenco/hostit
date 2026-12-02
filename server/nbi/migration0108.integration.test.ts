import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

/**
 * Migration 0108 was changed after some development databases had run it:
 * the area choices' "connectionKey" was added. VenueFlow's migration runner
 * (server/_core/index.ts) runs a migration again when its file changes, so
 * the current 0108, run over the first one's tables, must add the column.
 * Runs in a throwaway schema; skipped without DATABASE_URL.
 */
const HAS_DB = !!process.env.DATABASE_URL;
const d = HAS_DB ? describe : describe.skip;

// The area table as the first 0108 made it.
const FIRST_AREA_TABLE = `CREATE TABLE "nbi_area_mappings" (
  "id" serial PRIMARY KEY NOT NULL,
  "ownerId" integer NOT NULL,
  "spaceId" integer NOT NULL,
  "spaceName" varchar(255) NOT NULL,
  "sectionId" varchar(150) NOT NULL,
  "sectionName" varchar(255),
  "serviceId" varchar(150),
  "serviceName" varchar(255),
  "keepClear" boolean DEFAULT false NOT NULL,
  "setupMinutes" integer DEFAULT 0 NOT NULL,
  "packdownMinutes" integer DEFAULT 0 NOT NULL,
  "includeDiaryOnlyTables" boolean DEFAULT true NOT NULL,
  "createdAt" timestamp DEFAULT now() NOT NULL,
  "updatedAt" timestamp DEFAULT now() NOT NULL
)`;

d("migration 0108 run again over its first version", () => {
  it("adds the area choices' connectionKey, and stays harmless when run once more", async () => {
    const schema = `mig0108_${process.pid}_${Date.now()}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const statements = fs.readFileSync(path.resolve(__dirname, "../../drizzle/0108_nbi_platform.sql"), "utf8")
      .split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean);
    const columns = async () => (await client.query(
      "select column_name from information_schema.columns where table_schema = $1 and table_name = 'nbi_area_mappings'", [schema],
    )).rows.map((r: { column_name: string }) => r.column_name);
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      await client.query(FIRST_AREA_TABLE);
      expect(await columns()).not.toContain("connectionKey");
      for (const s of statements) await client.query(s);
      expect(await columns()).toContain("connectionKey");
      for (const s of statements) await client.query(s);
      expect((await columns()).filter(c => c === "connectionKey")).toHaveLength(1);
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await client.end();
    }
  });
});
