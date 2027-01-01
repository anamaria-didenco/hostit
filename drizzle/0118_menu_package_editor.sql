-- Menu packages get an editor in Settings › Menu & Catalogue. Three new,
-- empty columns; nothing existing is changed, so this can't fail on data.
--   menu_packages."previousLines": the pricing-line texts a package had
--     before a rename, so proposals sent with the old name still match it.
--   menu_packages."archivedAt": set when a package is deleted. The row is
--     kept (hidden and off new proposals) so proposals and BEOs that use it
--     still show it as sold.
--   menu_items."catalogueItemId": which Menu & Catalogue item a package's
--     item was picked from. Rows from before stay as they are (null).
ALTER TABLE "menu_packages" ADD COLUMN IF NOT EXISTS "previousLines" json;
--> statement-breakpoint
ALTER TABLE "menu_packages" ADD COLUMN IF NOT EXISTS "archivedAt" timestamp;
--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN IF NOT EXISTS "catalogueItemId" integer;
