-- Now Book It's platform API (Bearer key, one per venue). One connection row
-- per owner, and the owner's choice of Now Book It area ("section") for each
-- VenueFlow space. The older booking-widget settings ("nbi*" columns on
-- venue_settings) are left exactly as they are.
-- The API key is stored only encrypted (server/nbi/secretBox.ts), with its
-- last 4 characters kept so the owner can tell which key is saved.
CREATE TABLE IF NOT EXISTS "nbi_connections" (
  "id" serial PRIMARY KEY NOT NULL,
  "ownerId" integer NOT NULL,
  "mode" varchar(10) DEFAULT 'off' NOT NULL,
  "env" varchar(12) DEFAULT 'production' NOT NULL,
  "venueId" varchar(100),
  "apiKeyEnc" text,
  "apiKeyLast4" varchar(8),
  "apiKeySetAt" timestamp,
  "status" varchar(20) DEFAULT 'not_set' NOT NULL,
  "statusMessage" varchar(500),
  "lastTestedAt" timestamp,
  "webhooksStatus" varchar(20),
  "confirmedStatusId" varchar(150),
  "functionTagId" varchar(150),
  "catalog" jsonb,
  "catalogFetchedAt" timestamp,
  "createdAt" timestamp DEFAULT now() NOT NULL,
  "updatedAt" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "nbi_connections_owner_uq" ON "nbi_connections" ("ownerId");--> statement-breakpoint
-- Spaces are linked to events by name (bookings."spaceName"), so the row
-- keeps the space's id and its name when it was mapped. "connectionKey" is
-- the Now Book It system and venue the area was chosen for ("uat:1001"); a
-- row chosen for another venue or system is shown to the owner to check and
-- is never sent.
CREATE TABLE IF NOT EXISTS "nbi_area_mappings" (
  "id" serial PRIMARY KEY NOT NULL,
  "ownerId" integer NOT NULL,
  "spaceId" integer NOT NULL,
  "spaceName" varchar(255) NOT NULL,
  "connectionKey" varchar(120),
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
);--> statement-breakpoint
-- A development database that ran the first version of this migration has
-- the table without "connectionKey"; the migration runner runs this file
-- again because it changed, and this adds the column there.
ALTER TABLE "nbi_area_mappings" ADD COLUMN IF NOT EXISTS "connectionKey" varchar(120);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "nbi_area_mappings_space_section_uq" ON "nbi_area_mappings" ("ownerId", "spaceId", "sectionId");
