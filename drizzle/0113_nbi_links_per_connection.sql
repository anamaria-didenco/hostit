-- Now Book It: one active booking link per event, link key AND connection
-- (venue and system). A POS link is always "event", so with the old index an
-- event's booking in one venue stopped it being added in another venue after
-- the owner switched to that venue's key. Links of other connections are
-- never used or sent (reconcile.ts / posReconcile.ts filter by connection
-- key), so they can stay as they are. The new index allows more than the old
-- one, so creating it can't fail on existing rows.
DROP INDEX IF EXISTS "nbi_links_active_uq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "nbi_links_active_uq" ON "nbi_links" ("ownerId", "bookingId", "connectionKey", "linkKey") WHERE "state" IN ('pending', 'live');
