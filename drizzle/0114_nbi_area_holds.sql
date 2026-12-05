-- Now Book It, organisation key: areas set to "hold every table". By area
-- id: the seats at each of the area's tables (one booking each, so the whole
-- area is the function's), and how long Now Book It makes a booking there
-- (learned from the first one; an event longer than that gets more rounds).
-- Null: no area is held whole. Cleared when the venue or system changes.
ALTER TABLE "nbi_connections" ADD COLUMN IF NOT EXISTS "areaHolds" jsonb;
