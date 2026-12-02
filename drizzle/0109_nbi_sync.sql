-- Sending confirmed events to Now Book It (platform API).
--
-- nbi_links: one row per event and Now Book It area. The row is written
-- before VenueFlow asks Now Book It to create anything, so a create whose
-- answer was lost is looked up (by the "VF#" reference in its notes) before
-- it is ever tried again. Only one pending or live row per event and area
-- can exist (partial unique index), which also stops two workers creating
-- the same booking twice.
-- States: pending (wanted, not confirmed by Now Book It yet, or waiting
-- until Now Book It takes bookings that far ahead), live, failed (Now Book
-- It refused it; retried only when the event changes), nbi_cancelled
-- (cancelled in Now Book It's diary: never sent again until the owner says
-- so), cancelled (VenueFlow cancelled it, or the owner released it).
CREATE TABLE IF NOT EXISTS "nbi_links" (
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
  "pendingRefToken" varchar(40),
  "pendingRefDate" varchar(10),
  "pendingSent" jsonb,
  "state" varchar(16) DEFAULT 'pending' NOT NULL,
  "sent" jsonb,
  "sentHash" varchar(64),
  "refusedHash" varchar(64),
  "observed" jsonb,
  "driftNote" varchar(500),
  "sendFrom" varchar(10),
  "areaOpen" boolean,
  "areaCheckedAt" timestamp,
  "areaNote" varchar(300),
  "attempts" integer DEFAULT 0 NOT NULL,
  "nextAttemptAt" timestamp,
  "lastError" varchar(500),
  "lastErrorKind" varchar(30),
  "requestId" varchar(100),
  "createdAt" timestamp DEFAULT now() NOT NULL,
  "updatedAt" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "nbi_links_active_uq" ON "nbi_links" ("ownerId", "bookingId", "linkKey") WHERE "state" IN ('pending', 'live');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "nbi_links_booking_idx" ON "nbi_links" ("ownerId", "bookingId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "nbi_links_reservation_idx" ON "nbi_links" ("ownerId", "nbiReservationId");--> statement-breakpoint
-- Events waiting to be worked out again. One row per event; a change while
-- it is being worked on bumps "version", so finishing deletes the row only
-- if nothing changed meanwhile (the change is then worked out again).
CREATE TABLE IF NOT EXISTS "nbi_queue" (
  "id" serial PRIMARY KEY NOT NULL,
  "ownerId" integer NOT NULL,
  "bookingId" integer NOT NULL,
  "reason" varchar(40),
  "version" integer DEFAULT 1 NOT NULL,
  "requestedAt" timestamp DEFAULT now() NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "nextAttemptAt" timestamp DEFAULT now() NOT NULL,
  "leaseUntil" timestamp
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "nbi_queue_booking_uq" ON "nbi_queue" ("ownerId", "bookingId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "nbi_queue_due_idx" ON "nbi_queue" ("nextAttemptAt");--> statement-breakpoint
-- What VenueFlow did with Now Book It, or in Preview only what it would
-- have done. No guest names, emails or phone numbers.
CREATE TABLE IF NOT EXISTS "nbi_sync_log" (
  "id" serial PRIMARY KEY NOT NULL,
  "ownerId" integer NOT NULL,
  "bookingId" integer,
  "linkId" integer,
  "action" varchar(20) NOT NULL,
  "outcome" varchar(12) NOT NULL,
  "preview" boolean DEFAULT false NOT NULL,
  "httpStatus" integer,
  "requestId" varchar(100),
  "summary" varchar(500) NOT NULL,
  "planHash" varchar(64),
  "at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "nbi_sync_log_owner_at_idx" ON "nbi_sync_log" ("ownerId", "at");--> statement-breakpoint
-- How far ahead Now Book It takes bookings at this venue, as last found
-- out, and when sending for real was turned on.
ALTER TABLE "nbi_connections" ADD COLUMN IF NOT EXISTS "horizonDays" integer;--> statement-breakpoint
ALTER TABLE "nbi_connections" ADD COLUMN IF NOT EXISTS "horizonCheckedAt" timestamp;--> statement-breakpoint
ALTER TABLE "nbi_connections" ADD COLUMN IF NOT EXISTS "liveSince" timestamp;--> statement-breakpoint
-- Every change to an event that could change what Now Book It should have
-- queues it, however it was made (screens, bulk changes, the client portal,
-- proposals, Claude, deletes). Only when the owner's Now Book It connection
-- is in Preview only or Send for real; with it Off (or no connection) this
-- does nothing.
CREATE OR REPLACE FUNCTION vf_nbi_enqueue_booking() RETURNS trigger AS $$
DECLARE
  o integer;
  b integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    o := OLD."ownerId"; b := OLD."id";
  ELSE
    o := NEW."ownerId"; b := NEW."id";
    IF TG_OP = 'UPDATE' AND NOT (
      NEW."status" IS DISTINCT FROM OLD."status"
      OR NEW."eventDate" IS DISTINCT FROM OLD."eventDate"
      OR NEW."eventEndDate" IS DISTINCT FROM OLD."eventEndDate"
      OR NEW."spaceName" IS DISTINCT FROM OLD."spaceName"
      OR NEW."guestCount" IS DISTINCT FROM OLD."guestCount"
      OR NEW."finalGuestCount" IS DISTINCT FROM OLD."finalGuestCount"
      OR NEW."firstName" IS DISTINCT FROM OLD."firstName"
      OR NEW."lastName" IS DISTINCT FROM OLD."lastName"
      OR NEW."email" IS DISTINCT FROM OLD."email"
      OR NEW."eventType" IS DISTINCT FROM OLD."eventType"
      OR NEW."contactId" IS DISTINCT FROM OLD."contactId"
      OR NEW."leadId" IS DISTINCT FROM OLD."leadId"
      OR NEW."nbiBookingId" IS DISTINCT FROM OLD."nbiBookingId"
    ) THEN
      RETURN NULL;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM "nbi_connections" c WHERE c."ownerId" = o AND c."mode" <> 'off') THEN
    -- Timestamps hold UTC, like the rest of the schema.
    INSERT INTO "nbi_queue" ("ownerId", "bookingId", "reason", "requestedAt", "nextAttemptAt")
    VALUES (o, b, lower(TG_OP), (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("ownerId", "bookingId") DO UPDATE SET
      "version" = "nbi_queue"."version" + 1,
      "reason" = EXCLUDED."reason",
      "requestedAt" = EXCLUDED."requestedAt",
      "nextAttemptAt" = EXCLUDED."nextAttemptAt",
      "attempts" = 0;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_nbi_enqueue" ON "bookings";
--> statement-breakpoint
CREATE TRIGGER "bookings_nbi_enqueue" AFTER INSERT OR UPDATE OR DELETE ON "bookings"
  FOR EACH ROW EXECUTE FUNCTION vf_nbi_enqueue_booking();
