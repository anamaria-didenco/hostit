-- Now Book It, the Function Tracker way: the older POS connection (a key
-- made in Now Book It's Dashboard -> Integrations, "POS Vendor Name"). It can
-- name the tables a booking takes, its length and its status, so a function
-- holds its whole area. Existing connections stay on the platform API.
ALTER TABLE "nbi_connections" ADD COLUMN IF NOT EXISTS "kind" varchar(10) DEFAULT 'platform' NOT NULL;--> statement-breakpoint
-- POS connection: the Now Book It status name for each VenueFlow event
-- status ({"tentative": "Unconfirmed", "confirmed": "Confirmed", ...}).
ALTER TABLE "nbi_connections" ADD COLUMN IF NOT EXISTS "statusMap" jsonb;--> statement-breakpoint
-- POS connection: the tables a space takes in an area. Empty = every table
-- of the area that is free for the event.
ALTER TABLE "nbi_area_mappings" ADD COLUMN IF NOT EXISTS "tableIds" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "nbi_area_mappings" ADD COLUMN IF NOT EXISTS "tableNames" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- Per event: notes that appear on its Now Book It booking, and tables chosen
-- for this event only (null = the tables its spaces take).
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "nbiNotes" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "nbiTableIds" jsonb;--> statement-breakpoint
-- The queue trigger also follows those two, and creation time (a POS
-- connection sends tentative events, which have no confirmedAt).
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
      OR NEW."nbiNotes" IS DISTINCT FROM OLD."nbiNotes"
      OR NEW."nbiTableIds" IS DISTINCT FROM OLD."nbiTableIds"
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
