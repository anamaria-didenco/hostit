# Deploying VenueFlowHQ off Replit → Render

This app is a standard **Node (Express) + Vite client + Postgres** app. It needs:
a Node host, a Postgres database, and a custom domain. The repo ships a
`render.yaml` Blueprint so Render can create all of that from GitHub.

`npm run build` → `vite build` (client) + esbuild the server to `dist/index.js`.
`npm start` → `node dist/index.js`. The server reads `PORT` (Render sets it) and
runs DB migrations automatically on boot. **Push to `main` → Render auto-deploys.**

## What lives where (important)
- **SMTP (email), NowBookIt keys, venue settings** live in the **database**
  (`venue_settings` and `nbi_connections` tables), NOT in env vars — so they come
  across automatically when you migrate the data. Nothing to re-enter.
  - The NowBookIt API key is stored **encrypted** (`server/nbi/secretBox.ts`).
    The encryption key comes from `APP_SECRETS_KEY` if it is set, otherwise
    from `JWT_SECRET`. Move the database together with the same `JWT_SECRET`
    (and `APP_SECRETS_KEY`, if set), or the owner will be asked to paste the
    NowBookIt key again.
  - The older NowBookIt connection (the booking widget and its inbound webhook)
    is removed. Migration 0110 turned it off and cleared its key and webhook
    secret; its other `venue_settings."nbi*"` columns stay but nothing reads
    them. Its webhook address, `/api/webhook/nowbookit/<secret>`, now answers
    `410 Gone` and imports nothing. If it is still set in NowBookIt
    (Integrations → Bookings tab → Bookings Webhook Url), remove it there.
- **Login** is self-contained password auth (no Replit needed): set `ADMIN_PASSWORD`.
- **Only the AI "paste-to-parse" helpers** used Replit's built-in proxy
  (`BUILT_IN_FORGE_*`). Core app works without them; to keep the AI helpers,
  set a real OpenAI key (`AI_INTEGRATIONS_OPENAI_API_KEY` + `_BASE_URL`).

## Database changes (migrations)
- Each change is a hand-written SQL file in `drizzle/` (named with the next
  free number) plus a matching entry in `drizzle/meta/_journal.json`, and the
  same change in `drizzle/schema.ts`. Make it safe to run on live data (guard
  anything that could fail on existing rows).
- The server applies new migrations on boot; CI builds its test database with
  `pnpm exec drizzle-kit migrate`.
- Don't run `drizzle-kit generate` or `drizzle-kit push`: the snapshots in
  `drizzle/meta` stop at 0031, so generate would write one huge migration
  re-creating everything since then.

## Environment variables
| Variable | Required? | Value |
|---|---|---|
| `DATABASE_URL` | ✅ (auto) | Provided by the Render database (wired in `render.yaml`) |
| `JWT_SECRET` | ✅ (auto) | Render generates it. Signs login sessions. |
| `ADMIN_PASSWORD` | ✅ **you set** | Your login password for the app |
| `NODE_ENV` | ✅ (auto) | `production` |
| `PUBLIC_BASE_URL` | recommended | `https://venueflowhq.com` |
| `REPORT_EMAIL` | optional | `anamaria@barfranco.nz` (weekly report). Used only for the platform owner's venue (Bar Franco) when it has no notification email; other venues' reports go to their own notification email or aren't sent. |
| `DEPOSIT_PROMPT_EMAIL` | optional | `anamaria@barfranco.nz` (deposit reminder). Used only for the platform owner's venue; other venues use their own notification email. |
| `REPORT_WEEKDAY` / `REPORT_HOUR` | optional | default Mon / 08, in each venue's own time zone |
| `DISABLE_BACKGROUND_JOBS` | leave unset on Render | `true` stops every background job on this server: follow-ups, reply alerts, hold expiry, inbox checks, the weekly report and the Xero sync. Use it for a test copy that must not email anyone or touch Xero. |
| `AI_INTEGRATIONS_OPENAI_API_KEY` + `_BASE_URL` | only for AI helpers | your OpenAI key + `https://api.openai.com/v1` |
| `NBI_ALLOW_REAL_HOSTS` | leave unset on Render | VenueFlow only contacts Now Book It's platform API (live or test system) from the hosted server, where Render sets `RENDER=true`. Any other copy (a laptop, a local test server, even with `NODE_ENV=production`) refuses, unless this is `true`. For trying things out locally, run `pnpm nbi:fake` and set `NBI_PLATFORM_BASE_URL=http://127.0.0.1:5491` instead. |
| `NBI_WRITES_DISABLED` | leave unset | Emergency stop: `true` makes this server only read from Now Book It. Nothing is added, changed or cancelled there, whatever the owner chose; what would have been sent is logged as a preview instead. Unset it to carry on (events changed meanwhile, and ones the owner chose to send, go out then; others on the next daily check). |
| `APP_SECRETS_KEY` | optional | Encrypts saved integration keys (the NowBookIt API key) and the venues' mailbox passwords (outgoing email and inbox). Base64 of 32 random bytes: `openssl rand -base64 32`. Set it once by hand and **never change or regenerate it**: keys and passwords saved under it can't be read without it (each venue would have to enter them again). Not set = a key derived from `JWT_SECRET` is used, so rotating `JWT_SECRET` has the same effect. |

## Step-by-step
1. **Create a Render account** at render.com (sign in with GitHub).
2. **New → Blueprint** → pick the `anamaria-didenco/hostit` repo → Render reads
   `render.yaml` and proposes the web service + Postgres database. Click **Apply**.
3. When it asks, **set `ADMIN_PASSWORD`** (your app login password). Optionally
   add the OpenAI key if you want the AI helpers.
4. Wait for the first build/deploy to finish (a few minutes). It'll be live at a
   temporary `*.onrender.com` URL.
5. **Migrate the data** (Replit Postgres → Render Postgres):
   - In Replit: open the Database tool → copy the Postgres connection string.
   - In Render: open the `venueflowhq-db` → copy its **External** connection string.
   - From a terminal (or ask Claude to run it):
     ```bash
     pg_dump "<REPLIT_DATABASE_URL>" --no-owner --no-privileges -Fc -f vf.dump
     pg_restore --no-owner --no-privileges -d "<RENDER_EXTERNAL_DATABASE_URL>" vf.dump
     ```
   - This copies every event, booking, enquiry, runsheet, setting, etc.
6. **Point the domain**: in Render → the web service → Settings → Custom Domains →
   add `venueflowhq.com` (and `www`). Render shows the DNS records to set at your
   domain registrar. Add them; once verified + SSL issues, the site is live on Render.
7. **Turn off the Replit deployment** once you've confirmed Render is serving
   venueflowhq.com correctly.

## After cutover
- The weekly enquiry report now fires reliably (Render starter is always-on).
- Future changes: push to `main` → Render auto-deploys. No more "republish."
