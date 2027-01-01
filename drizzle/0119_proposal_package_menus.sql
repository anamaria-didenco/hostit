-- Sent proposals keep the menus they went out with. One new, empty column;
-- nothing existing is changed, so this can't fail on data.
--   proposals."packageMenus": for a proposal that has gone out, what each
--     of its menu packages showed the client (description and menu), saved
--     just before a package is edited in Settings. Null until then.
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "packageMenus" json;
