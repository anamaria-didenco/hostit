-- Now Book It: the Function Tracker-style (POS) key is no longer supported.
-- Now Book It only issues that key to software partners, so VenueFlow
-- connects with the organisation key alone. A connection that used a POS
-- key is deleted, as "Delete connection" would: its area choices and
-- anything waiting to be sent go with it. The record of which events were
-- put in the diary (nbi_links) and the sync log are kept.
DELETE FROM "nbi_area_mappings" WHERE "connectionKey" LIKE 'pos:%';
--> statement-breakpoint
DELETE FROM "nbi_queue" WHERE "ownerId" IN (SELECT "ownerId" FROM "nbi_connections" WHERE "kind" = 'pos');
--> statement-breakpoint
DELETE FROM "nbi_connections" WHERE "kind" = 'pos';
