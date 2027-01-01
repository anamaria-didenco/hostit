-- Two venues must not share a slug (their public /enquire/<slug> link).
-- The unique index is added only when no duplicates exist, so this can never
-- fail on existing data. While duplicates remain, the app still refuses a new
-- one on save; a later migration can add the index once they are cleared.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "venue_settings" GROUP BY "slug" HAVING count(*) > 1
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'venue_settings_slug_unique'
  ) THEN
    CREATE UNIQUE INDEX "venue_settings_slug_unique" ON "venue_settings" ("slug");
  END IF;
END $$;
