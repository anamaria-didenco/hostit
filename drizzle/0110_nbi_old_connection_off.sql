-- The older Now Book It connection (the booking widget and its inbound
-- webhook) is removed. Its switch goes off and its stored key and webhook
-- secret are cleared, so nothing can use them again. The columns stay (no
-- DROP COLUMN), as do the account and venue ids, the service choices and every
-- booking, including ones it sent or imported earlier (bookings."nbiBookingId"
-- keeps the new connection from sending those again). Safe to run more than
-- once.
UPDATE "venue_settings" SET "nbiSyncEnabled" = 0, "nbiApiKey" = NULL, "nbiWebhookSecret" = NULL
WHERE "nbiSyncEnabled" IS DISTINCT FROM 0 OR "nbiApiKey" IS NOT NULL OR "nbiWebhookSecret" IS NOT NULL;
