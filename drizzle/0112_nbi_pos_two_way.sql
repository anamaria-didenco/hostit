-- Now Book It POS connection, two-way: a booking moved in Now Book It moves
-- the event in VenueFlow. Now Book It calls VenueFlow's address (with an
-- unguessable token, stored sealed, and its hash to find the owner) when a
-- booking changes, and VenueFlow also asks for changes every 10 minutes
-- from posPolledAt.
ALTER TABLE "nbi_connections" ADD COLUMN IF NOT EXISTS "posHookTokenEnc" text;--> statement-breakpoint
ALTER TABLE "nbi_connections" ADD COLUMN IF NOT EXISTS "posHookTokenHash" varchar(64);--> statement-breakpoint
ALTER TABLE "nbi_connections" ADD COLUMN IF NOT EXISTS "posPolledAt" timestamp;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "nbi_connections_pos_hook_uq" ON "nbi_connections" ("posHookTokenHash") WHERE "posHookTokenHash" IS NOT NULL;
