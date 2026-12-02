-- The last time someone at the venue replied to an enquiry, by any route:
-- an email from VenueFlow, or "Mark as replied" after a phone call, a text or
-- an email from the venue's own inbox. A client email newer than this is
-- still waiting on a reply.
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "lastReplyAt" timestamp;
