# VenueFlow tRPC API Reference

Base URL: `https://venueflowhq.com/api/trpc`

Calling convention:
- Query: `GET /api/trpc/<router>.<procedure>?input=<urlencoded {"json": {...}}>`
- Mutation: `POST /api/trpc/<router>.<procedure>` with body `{"json": {...}}`
- Auth: `protectedProcedure` requires the session cookie issued by `POST /api/auth/local-login` (or a team access link). The owner, full-access logins and Manager/Admin team links get it only after two-step sign-in (below); a session without it is refused for them. `publicProcedure` does not need one.
- All input/output is JSON wrapped in `{"json": ...}`. Responses come back as `{"result":{"data":{"json": ...}}}`.
- Source of truth: `server/routers.ts`


## auth

- **me** `query` _(public)_
- **logout** `mutation` _(public)_

### Two-step sign-in (not tRPC)

After a correct password, `POST /api/auth/local-login` (and sign-up) answers `{ success: true, twoStep: "setup" | "verify" | null }`. With `setup` or `verify` no session is issued yet: a 10-minute `vf_two_step` cookie is set and the browser goes to `/two-step`. A team access link redirects there itself. JSON only:

- `GET /api/auth/two-step` — `{ stage, account, name, required, backupCodesLeft }`, or 401 when the pending sign-in has timed out
- `POST /api/auth/two-step/setup` — a new authenticator secret: `{ secret, otpauthUrl, qrSvg, account }` (only while none is set up; 409 otherwise)
- `POST /api/auth/two-step/confirm` `{ code }` — the app's first code: issues the session and returns `{ backupCodes }` (10, shown once)
- `POST /api/auth/two-step/verify` `{ code }` — a 6-digit app code or a backup code: issues the session; `{ usedBackupCode, backupCodesLeft }`
- `POST /api/auth/two-step/cancel` — forgets the pending sign-in

Each code works once; five wrong codes lock codes out for 15 minutes (429). A lost phone with no backup codes: the owner resets a login or link in Settings → Team; for the owner's own login run `pnpm two-step:reset owner` (or the owner's email) on the server.

## twoStep

Your own two-step sign-in, signed in. Staff logins may use all but `people` and `resetFor`.

- **status** `query` — `{ on, required, setUpAt, backupCodesLeft, account }`
- **begin** `mutation` — a QR code for a phone: `{ secret, qrSvg, account }`. The phone in use keeps working until **finish**
- **finish** `mutation` — `{ code, currentCode? }`: the new phone's code (plus a code from the current phone when one is set up). Returns `{ backupCodes }` and re-issues this browser's session
- **newBackupCodes** `mutation` — `{ code }` → `{ backupCodes }`; the old ones stop working
- **turnOff** `mutation` — `{ code }`; only where two-step isn't required (Staff)
- **signOutEverywhere** `mutation` — ends every other session of this login; this browser stays signed in
- **people** `query` _(owner)_ — `[{ kind: "login" | "team", id }]` with two-step on
- **resetFor** `mutation` _(owner)_ — `{ kind, id }`: removes that login's or link's two-step and signs it out everywhere

## venue

- **get** `query` _(public)_ — input: `z.object({ ownerId: z.number().optional() })`
- **update** `mutation` _(auth)_ — input: `z.object({ name: z.string().optional(), slug: z.string().optional(), tagline: z.string().optional(), description: z.string().optional(), address: z.string().optional(), city: z.string().optional(), phone: z.string().optional(), email: z.string().optional(), website: z.string().optional(), leadFormTitle: z.string().opti`
- **getOwn** `?` _(auth)_
- **upsert** `mutation` _(auth)_ — input: `z.object({ name: z.string().optional(), slug: z.string().optional(), tagline: z.string().optional(), description: z.string().optional(), address: z.string().optional(), city: z.string().optional(), phone: z.string().optional(), email: z.string().optional(), website: z.string().optional(), leadFormTitle: z.string().opti`
- **getBySlug** `query` _(public)_ — input: `z.object({ slug: z.string() })`
- **getDefault** `?` _(public)_
- **testEmail** `mutation` _(auth)_ — input: `z.object({ toEmail: z.string().email() })`

The older NowBookIt connection (booking widget + inbound webhook) is removed: `verifyNbi`, `listNbiServices`, `getNbiWebhookUrl` and `regenerateNbiWebhookSecret` are gone, `update`/`upsert` ignore its old `nbi*` settings, and no venue output includes them. `POST /api/webhook/nowbookit/<secret>` (not tRPC) answers `410 Gone` and imports nothing. Now Book It is the `nbi` router below.

## nbi

Now Book It platform API connection (Settings → Integrations). **Owner only** for
reads and changes (team-link and staff sessions get `FORBIDDEN`). The API key is
stored encrypted and never returned: only `apiKeyLast4`. Source: `server/nbi/router.ts`.

- **getConnection** `query` _(owner)_ — mode, system (`production`/`uat`), venue id, key saved + last 4, last test result in plain words, updates (webhooks) state, chosen status and tag (`confirmedStatusProblem`: `missing` / `not_confirmed` / null), the venue's statuses and tags, `localTestServer`, `canReachNbi` (false on a copy that may not contact Now Book It: only the hosted server, `RENDER=true`, or `NBI_ALLOW_REAL_HOSTS=true` may) and `reachProblem` (why not: `bad_override` when `NBI_PLATFORM_BASE_URL` is set to an address other than this computer, `real_hosts_refused` otherwise, or null)
- **saveKey** `mutation` _(owner)_ — input: `{ venueId: string, apiKey?: string, env: "production" | "uat" }` (the key may be left out to change only the venue or system once one is saved). A venue or system change forgets the statuses, tag and areas found and turns the connection off; area choices are kept but marked `stale`
- **removeKey** `mutation` _(owner)_ — forgets the key and turns the connection off
- **deleteConnection** `mutation` _(owner)_ — deletes the whole connection: key, venue, system, area choices, statuses/tags, sync log and queue; Now Book It alerts are marked read. The record of which events are in the diary (`nbi_links`) is kept, so connecting the same venue again never adds them twice
- **testConnection** `mutation` _(owner)_ — reads statuses, tags, one availability check and the webhooks event list; writes nothing to Now Book It
- **refreshAreas** `mutation` _(owner)_ — Now Book It has no list of areas or services, so this reads statuses and tags, then availability from tomorrow 14 days at a time (party of 2 for 12 weeks, stopping past the booking horizon; party of 1 for 4 weeks, diary-only and walk-in-only tables included) and bookings from 14 days back to 13 ahead (only each booking's service and requested area, never guest details). The lists are replaced: an area or service not seen is dropped unless a space uses it (or it's held whole), which is kept with its last-seen date. Each area records which services offer it on which weekdays (`serviceDays`); an area seen only on bookings has `nameUnknown`. If the venue, system or key changes while a test or scan waits on Now Book It, its result is dropped and it returns `ok: false`
- **listAreas** `query` _(owner)_ — `connectionKey` (the venue and system now connected, e.g. `"uat:1001"`, or null), active VenueFlow spaces, the area chosen for each (with `stale: true` and `chosenFor: { env, venueId }` when it was chosen for another venue or system: never sent), and the areas/services found
- **saveMappings** `mutation` _(owner)_ — input: `{ expectedConnectionKey: string | null, rows: [{ spaceId, sectionId | null, serviceId?, keepClear, setupMinutes, packdownMinutes, includeDiaryOnlyTables }] }`; `expectedConnectionKey` is listAreas' `connectionKey` when the rows were loaded, and `CONFLICT` comes back when the venue or system changed since. Replaces only the listed spaces and stamps them with the current venue and system; needs a saved venue. `setupMinutes`/`packdownMinutes` are extra time the keep-clear check covers (stored as 0 without `keepClear`); Now Book It has no block-out
- **saveAreaHolds** `mutation` _(owner)_ — input: `{ expectedConnectionKey: string | null, holds: [{ sectionId, seats: [Capacity], join: true, joinMin }] }`. Replaces the areas held whole: a confirmed event in one of them goes in as one booking for its guests (at least `joinMin`, at most the Capacity) on the table join the owner set up in Now Book It across every table there. One booking per table (`seats` per table, no `join`) is only accepted unchanged for an area already held that way; anything else is `BAD_REQUEST`. `CONFLICT` when the venue or system changed
- **setOptions** `mutation` _(owner)_ — input: `{ confirmedStatusId?: string | null, functionTagId?: string | null }` (from the venue's own lists; the status must mean confirmed, code `C`)
- **setMode** `mutation` _(owner)_ — input: `{ mode: "off" | "preview" | "live", confirmLive?: boolean }`. `"live"` (Send for real) needs `confirmLive: true`, a passing connection test, an area for at least one space, and a confirmed status that still means confirmed. `"off"` also empties the queue
- **syncLog** `query` _(owner)_ — the latest 50 lines of what was sent, or in Preview only what would have been (`preview: true`); no client names, emails or phones
- **existingEvents** `query` _(owner)_ — confirmed events still to come and, for each, the plan (areas, guests, `sendFrom` when Now Book It doesn't take bookings that far ahead), its day and time, whether it's already sent and `canSend`. Asks Now Book It nothing
- **checkEvents** `mutation` _(owner)_ — input: `{ bookingIds: number[] }` (1–25). Works each event out against Now Book It with reads only and returns what would happen; logged as preview lines
- **sendExisting** `mutation` _(owner, Send for real only)_ — input: `{ bookingIds: number[] }` (1–25). Sends those events now. While `NBI_WRITES_DISABLED` is on, each result is `outcome: "paused"` and the events are kept queued to go out once writes are allowed
- **eventStatus** `query` _(owner)_ — input: `{ bookingId }`. One event's panel: mode, the plan per area (with the keep-clear window and what to do), what was sent (state, Now Book It reference, status, keep-clear check, a change seen in Now Book It, last refusal) and its last 8 log lines
- **checkEvent** `mutation` _(owner)_ — input: `{ bookingId }`. Reads only, in every mode: what sending would do, the booking read back from Now Book It, and the keep-clear check. Never adds, changes or cancels anything there. While sending for real, what it finds is stored on the event and raises its alert
- **sendNow** `mutation` _(owner)_ — input: `{ bookingId }`. Send for real only: sends any change now, tries again what Now Book It refused before, and puts VenueFlow's time and guests back after a change in Now Book It's diary. Sends an event confirmed before Send for real too. While `NBI_WRITES_DISABLED` is on: `ok: false`, and the event is kept queued
- **sendAgain** `mutation` _(owner, Send for real only)_ — input: `{ bookingId, linkId }`. Re-adds a booking that was cancelled in Now Book It's diary (VenueFlow never does that by itself)

What happens in the background (`server/nbi/reconcile.ts`, `jobs.ts`): every change to an event (a database trigger on `bookings`), and to a space in Settings → Spaces, queues it while the connection isn't Off; the queue is worked within seconds, and an event that keeps failing is tried once a day until it goes through. Preview only reads from Now Book It and logs "would …" lines. Send for real adds, changes, moves and cancels bookings (cancels only when the event is cancelled or deleted), never lets Now Book It message the client, and raises alerts `nbi_conflict`, `nbi_area_open`, `nbi_auth`, `nbi_move_failed`, `nbi_needs_mapping`, `nbi_changed` and `nbi_cancel_by_hand` (marked read once their problem has gone). An event confirmed before Send for real was turned on is never sent by itself: the owner sends it with `sendExisting` or `sendNow`. `bookings.pushToNbi` is the event drawer's "Send to Now Book It": it sends the event through this connection, the same as `sendNow` (owner only, Send for real only; `PRECONDITION_FAILED` otherwise). Nothing is ever sent through the older booking widget. Events that widget sent, or its webhook imported, before it was removed (`bookings.nbiBookingId` set) are left alone.

## spaces

- **list** `?` _(auth)_
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1), description: z.string().optional(), minCapacity: z.number().optional(), maxCapacity: z.number().optional(), minSpend: z.number().optional(), })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().min(1).optional(), description: z.string().optional().nullable(), minCapacity: z.number().optional().nullable(), maxCapacity: z.number().optional().nullable(), minSpend: z.number().optional().nullable(), })`

## contacts

- **list** `?` _(auth)_
- **get** `query` _(auth)_ — input: `z.object({ id: z.number() })`
- **create** `mutation` _(auth)_ — input: `z.object({ firstName: z.string().min(1), lastName: z.string().optional(), email: z.string().email(), phone: z.string().optional(), company: z.string().optional(), notes: z.string().optional(), })`

## leads

- **create** `mutation` _(auth)_ — input: `z.object({ firstName: z.string().min(1), lastName: z.string().optional(), email: z.string().email().optional().or(z.literal('')), phone: z.string().optional(), company: z.string().optional(), eventType: z.string().optional(), eventDate: z.string().optional(), guestCount: z.number().optional(), budget: z.number().option`
- **list** `query` _(auth)_ — input: `z.object({ status: z.string().optional() })`
- **get** `query` _(auth)_ — input: `z.object({ id: z.number() })`
- **submit** `mutation` _(public)_ — input: `z.object({ ownerId: z.number(), firstName: z.string().min(1), lastName: z.string().optional(), email: z.string().email(), phone: z.string().optional(), company: z.string().optional(), eventType: z.string().optional(), eventDate: z.string().optional(), guestCount: z.number().optional(), budget: z.number().optional(), me`
- **updateStatus** `mutation` _(auth)_ — input: `z.object({ id: z.number(), status: z.string(), note: z.string().optional(), })`
- **addNote** `mutation` _(auth)_ — input: `z.object({ leadId: z.number(), content: z.string().min(1) })`
- **getActivity** `query` _(auth)_ — input: `z.object({ leadId: z.number() })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), internalNotes: z.string().optional(), followUpDate: z.string().optional(), assignedTo: z.number().optional(), source: z.string().optional(), firstName: z.string().optional(), lastName: z.string().nullable().optional(), phone: z.string().nullable().optional(), email: z.string().optional(), com`
- **activity** `query` _(auth)_ — input: `z.object({ leadId: z.number() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **markRead** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **setFollowUpDate** `mutation` _(auth)_ — input: `z.object({ id: z.number(), followUpDate: z.string().nullable(), // ISO date string or null to clear })`
- **overdue** `?` _(auth)_
- **followUpsByMonth** `query` _(auth)_ — input: `z.object({ year: z.number(), month: z.number() })`
- **eventsByMonth** `query` _(auth)_ — input: `z.object({ year: z.number(), month: z.number() })`
- **bulkUpdateStatus** `mutation` _(auth)_ — input: `z.object({ ids: z.array(z.number()).min(1), status: z.string(), })`
- **bulkCreate** `mutation` _(auth)_ — input: `z.array(z.object({ firstName: z.string().min(1), lastName: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), company: z.string().optional(), eventType: z.string().optional(), eventDate: z.string().optional(), guestCount: z.number().optional(), budget: z.number().optional(), message: z.s`
- **bulkDelete** `mutation` _(auth)_ — input: `z.object({ ids: z.array(z.number()).min(1) })`
- **parseEnquiryText** `mutation` _(auth)_ — input: `z.object({ text: z.string().min(1) })`

## proposals

- **list** `?` _(auth)_
- **get** `query` _(auth)_ — input: `z.object({ id: z.number() })`
- **byLead** `query` _(auth)_ — input: `z.object({ leadId: z.number() })`
- **getByToken** `query` _(public)_ — input: `z.object({ token: z.string() })`
- **create** `mutation` _(auth)_ — input: `z.object({ leadId: z.number(), title: z.string().min(1), introMessage: z.string().optional(), eventDate: z.string().optional(), eventEndDate: z.string().optional(), guestCount: z.number().optional(), spaceName: z.string().optional(), lineItems: z.array(z.object({ description: z.string(), qty: z.number(), unitPrice: z.n`
- **send** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), title: z.string().optional(), introMessage: z.string().optional(), lineItems: z.array(z.object({ description: z.string(), qty: z.number(), unitPrice: z.number(), total: z.number(), })).optional(), subtotalNzd: z.number().optional(), taxPercent: z.number().optional(), taxNzd: z.number().option`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **saveDrinks** `mutation` _(auth)_ — input: `z.object({ proposalId: z.number(), barOption: z.enum(["bar_tab", "cash_bar", "bar_tab_then_cash", "unlimited"]), tabAmount: z.number().optional(), selectedDrinks: z.array(z.string()), customDrinks: z.array(z.object({ name: z.string(), description: z.string().optional(), price: z.number().optional(), })), })`
- **getDrinks** `query` _(auth)_ — input: `z.object({ proposalId: z.number() })`
- **getDrinksByToken** `query` _(public)_ — input: `z.object({ token: z.string() })`
- **respond** `mutation` _(public)_ — input: `z.object({ token: z.string(), action: z.enum(["accepted", "declined"]), clientMessage: z.string().optional(), })`

## bookings

- **list** `?` _(auth)_
- **ensureForLead** `mutation` _(auth)_ — input: `z.object({ leadId: z.number() })`
- **pendingSpend** `?` _(auth)_
- **recordActualSpend** `mutation` _(auth)_ — input: `z.object({ id: z.number(), actualSpend: z.number().nullable(), actualSpendNotes: z.string().optional(), })`
- **dismissSpendPrompt** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **getOrCreateBeoToken** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **revokeBeoToken** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **getById** `query` _(auth)_ — input: `z.object({ id: z.number() })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), firstName: z.string().optional(), lastName: z.string().optional(), email: z.string().optional(), eventType: z.string().optional(), eventDate: z.string().optional(), eventEndDate: z.string().nullable().optional(), guestCount: z.number().nullable().optional(), spaceName: z.string().nullable().o`
- **byMonth** `query` _(auth)_ — input: `z.object({ year: z.number(), month: z.number() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **pushToNbi** `mutation` _(owner)_ — input: `z.object({ id: z.number() })`. Sends the event through the Now Book It connection (see `nbi.sendNow`); refused unless it sends for real. Returns `{ success, platform, sent, message }`: `sent` is false when nothing was added, changed or cancelled there (the event has finished, say, or Now Book It already has it as it is)

## menu

- **listPackages** `?` _(auth)_
- **listItems** `query` _(auth)_ — input: `z.object({ packageId: z.number() })`
- **createPackage** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1), description: z.string().optional(), type: z.enum(['food', 'beverages', 'food_and_beverages']), pricePerHead: z.number().optional(), })`
- **updatePackage** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().min(1).optional(), description: z.string().optional(), type: z.enum(['food', 'beverages', 'food_and_beverages']).optional(), pricePerHead: z.number().nullable().optional(), isActive: z.boolean().optional(), })`
- **deletePackage** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **addItem** `mutation` _(auth)_ — input: `z.object({ packageId: z.number(), name: z.string().min(1), description: z.string().optional(), dietaryNotes: z.string().optional(), category: z.string().optional(), portionSize: z.string().optional(), sortOrder: z.number().optional(), })`
- **updateItem** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().min(1).optional(), description: z.string().optional(), dietaryNotes: z.string().optional(), category: z.string().optional(), portionSize: z.string().optional(), sortOrder: z.number().optional(), })`
- **deleteItem** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## barMenu

- **list** `?` _(auth)_
- **add** `mutation` _(auth)_ — input: `z.object({ category: z.string().min(1).default('General'), name: z.string().min(1), description: z.string().optional(), pricePerUnit: z.number().optional(), unit: z.string().optional(), sortOrder: z.number().optional(), })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), category: z.string().optional(), name: z.string().optional(), description: z.string().optional(), pricePerUnit: z.number().nullable().optional(), unit: z.string().optional(), isActive: z.boolean().optional(), sortOrder: z.number().optional(), })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## email

- **send** `mutation` _(auth)_ — input: `z.object({ to: z.string().email(), toName: z.string().optional(), subject: z.string().min(1), body: z.string().min(1), leadId: z.number().optional(), attachments: z.array(z.object({ filename: z.string(), content: z.string(), contentType: z.string(), })).optional(), })`

## templates

- **list** `?` _(auth)_
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1), subject: z.string().min(1), body: z.string().min(1), })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().min(1).optional(), subject: z.string().min(1).optional(), body: z.string().min(1).optional(), })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## quote

- **save** `mutation` _(auth)_ — input: `z.object({ proposalId: z.number(), minimumSpend: z.number().optional(), foodTotal: z.number().optional(), autoBarTab: z.boolean().default(true), notes: z.string().optional(), items: z.array(z.object({ id: z.number().optional(), type: z.string().default('custom'), name: z.string(), description: z.string().optional(), qt`
- **get** `query` _(auth)_ — input: `z.object({ proposalId: z.number() })`
- **getByToken** `query` _(public)_ — input: `z.object({ token: z.string(), proposalId: z.number() })`

## floorPlans

- **list** `query` _(auth)_ — input: `z.object({ bookingId: z.number().optional() })`
- **get** `query` _(auth)_ — input: `z.object({ id: z.number() })`
- **save** `mutation` _(auth)_ — input: `z.object({ id: z.number().optional(), bookingId: z.number().optional(), name: z.string().default('Floor Plan'), bgImageUrl: z.string().optional(), canvasData: z.any().optional(), })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **generateShareLink** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **getByToken** `query` _(public)_ — input: `z.object({ token: z.string() })`

## setupInstructions

- **list** `?` _(auth)_
- **create** `mutation` _(auth)_ — input: `z.object({ title: z.string().min(1), content: z.string().optional(), category: z.string().optional(), images: z.array(z.string()).optional() })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), title: z.string().min(1).optional(), content: z.string().nullable().optional(), category: z.string().optional(), images: z.array(z.string()).optional() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## tableSetups

- **list** `?` _(auth)_
- **save** `mutation` _(auth)_ — input: `z.object({ id: z.number().optional(), name: z.string().default('Table Setup'), description: z.string().optional(), canvasData: z.any().optional() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## waitlist

- **join** `mutation` _(public)_ — input: `z.object({ name: z.string().min(1), email: z.string().email(), venueName: z.string().optional(), message: z.string().optional(), })`
- **list** `?` _(auth)_

## checklists

- **listTemplates** `?` _(auth)_
- **createTemplate** `mutation` _(auth)_ — input: `z.object({ name: z.string(), description: z.string().optional(), items: z.array(z.object({ id: z.string(), text: z.string(), category: z.string().optional(), required: z.boolean().optional() })), })`
- **updateTemplate** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().optional(), description: z.string().optional(), items: z.array(z.object({ id: z.string(), text: z.string(), category: z.string().optional(), required: z.boolean().optional() })).optional(), })`
- **deleteTemplate** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **assignToBooking** `mutation` _(auth)_ — input: `z.object({ templateId: z.number(), bookingId: z.number(), name: z.string().optional(), })`
- **getForBooking** `query` _(auth)_ — input: `z.object({ bookingId: z.number() })`
- **updateInstance** `mutation` _(auth)_ — input: `z.object({ id: z.number(), items: z.array(z.object({ id: z.string(), text: z.string(), category: z.string().optional(), required: z.boolean().optional(), checked: z.boolean(), checkedAt: z.string().optional(), notes: z.string().optional() })), completedAt: z.string().optional(), })`
- **deleteInstance** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **getOrCreateForRunsheet** `mutation` _(auth)_ — input: `z.object({ runsheetId: z.number(), name: z.string().optional(), defaultItems: z.array(z.object({ id: z.string(), text: z.string(), category: z.string().optional(), checked: z.boolean() })).optional(), })`
- **getByShareToken** `query` _(public)_ — input: `z.object({ token: z.string() })`
- **toggleItemByToken** `mutation` _(public)_ — input: `z.object({ token: z.string(), itemId: z.string(), checked: z.boolean() })`
- **saveItemsForRunsheet** `mutation` _(auth)_ — input: `z.object({ runsheetId: z.number(), items: z.array(z.object({ id: z.string(), text: z.string(), category: z.string().optional(), checked: z.boolean(), checkedAt: z.string().optional(), notes: z.string().optional() })), })`

## runsheets

- **list** `query` _(auth)_ — input: `z.object({ leadId: z.number().optional(), bookingId: z.number().optional() })`
- **get** `query` _(auth)_ — input: `z.object({ id: z.number() })`
- **create** `mutation` _(auth)_ — input: `z.object({ title: z.string(), leadId: z.number().optional(), bookingId: z.number().optional(), proposalId: z.number().optional(), eventDate: z.string().optional(), venueName: z.string().optional(), spaceName: z.string().optional(), venueArea: z.string().optional(), eventStartTime: z.string().optional(), eventEndTime: z`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), title: z.string().optional(), eventDate: z.string().optional().nullable(), venueName: z.string().optional(), spaceName: z.string().optional(), venueArea: z.string().optional(), eventStartTime: z.string().optional().nullable(), eventEndTime: z.string().optional().nullable(), guestCount: z.numb`
- **addItem** `mutation` _(auth)_ — input: `z.object({ runsheetId: z.number(), time: z.string(), duration: z.number().optional(), title: z.string(), description: z.string().nullable().optional(), assignedTo: z.string().nullable().optional(), category: z.string().optional(), sortOrder: z.number().default(0), bold: z.boolean().optional(), italic: z.boolean().optio`
- **updateItem** `mutation` _(auth)_ — input: `z.object({ id: z.number(), time: z.string().optional(), duration: z.number().optional(), title: z.string().optional(), description: z.string().nullable().optional(), assignedTo: z.string().nullable().optional(), category: z.string().optional(), sortOrder: z.number().optional(), bold: z.boolean().optional(), italic: z.b`
- **deleteItem** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## payments

- **list** `query` _(auth)_ — input: `z.object({ bookingId: z.number() })`
- **add** `mutation` _(auth)_ — input: `z.object({ bookingId: z.number(), amount: z.number().positive(), type: z.enum(['deposit', 'final', 'partial', 'refund', 'other']).default('deposit'), method: z.enum(['bank_transfer', 'cash', 'credit_card', 'eftpos', 'other']).default('bank_transfer'), paidAt: z.string(), // ISO date string notes: z.string().optional(),`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **summary** `query` _(auth)_ — input: `z.object({ bookingId: z.number() })`

## fnb

- **list** `query` _(auth)_ — input: `z.object({ runsheetId: z.number() })`
- **save** `mutation` _(auth)_ — input: `z.object({ runsheetId: z.number(), items: z.array(z.object({ id: z.number().optional(), section: z.enum(['foh', 'kitchen']), course: z.string().nullable().optional(), dishName: z.string(), description: z.string().nullable().optional(), qty: z.number().int().default(1), dietary: z.string().nullable().optional(), service`

## analytics

- **revenueByMonth** `query` _(auth)_ — input: `z.object({ year: z.number().int() })`
- **pipeline** `query` _(auth)_
- **topEventTypes** `?` _(auth)_
- **setGoal** `mutation` _(auth)_ — input: `z.object({ year: z.number().int(), month: z.number().int().min(0).max(12), targetRevenue: z.number().positive() })`
- **getGoals** `query` _(auth)_ — input: `z.object({ year: z.number().int() })`
- **sourceBreakdown** `?` _(auth)_

## expressBook

- **checkAvailability** `query` _(public)_ — input: `z.object({ date: z.string(), ownerId: z.number() })`
- **submit** `mutation` _(public)_ — input: `z.object({ ownerId: z.number(), firstName: z.string().min(1), lastName: z.string().optional(), email: z.string().email(), phone: z.string().optional(), eventType: z.string().min(1), eventDate: z.string(), guestCount: z.number().int().positive(), spaceName: z.string().optional(), selectedPackageIds: z.array(z.number()).`

## dashboard

- **stats** `?` _(auth)_

## tasks

- **list** `query` _(auth)_ — input: `z.object({ filter: z.enum(['all', 'mine', 'overdue', 'upcoming', 'completed']).optional() }).optional()`
- **create** `mutation` _(auth)_ — input: `z.object({ title: z.string().min(1), description: z.string().optional(), dueDate: z.number().optional(), linkedLeadId: z.number().optional(), linkedBookingId: z.number().optional(), assignedTo: z.string().optional(), priority: z.enum(['low', 'normal', 'high']).optional(), })`
- **complete** `mutation` _(auth)_ — input: `z.object({ id: z.number(), completed: z.boolean() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), title: z.string().optional(), description: z.string().optional(), dueDate: z.number().nullable().optional(), priority: z.enum(['low', 'normal', 'high']).optional(), linkedLeadId: z.number().nullable().optional(), linkedBookingId: z.number().nullable().optional(), })`

## taxesFees

- **list** `?` _(auth)_
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1), type: z.enum(['tax', 'fee']), rate: z.string(), rateType: z.enum(['percentage', 'flat']), appliesTo: z.enum(['all', 'food', 'beverage']), })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().optional(), type: z.enum(['tax', 'fee']).optional(), rate: z.string().optional(), rateType: z.enum(['percentage', 'flat']).optional(), appliesTo: z.enum(['all', 'food', 'beverage']).optional(), isActive: z.boolean().optional(), })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## menuSections

- **list** `?` _(auth)_
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string(), salesCategory: z.string().optional(), hasSalesTax: z.boolean().optional(), hasAdminFee: z.boolean().optional(), hasGratuity: z.boolean().optional(), applyToMin: z.boolean().optional() })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().optional(), salesCategory: z.string().optional(), hasSalesTax: z.boolean().optional(), hasAdminFee: z.boolean().optional(), hasGratuity: z.boolean().optional(), applyToMin: z.boolean().optional() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## standaloneMenuItems

- **listBySection** `query` _(auth)_ — input: `z.object({ sectionId: z.number() })`
- **listAll** `?` _(auth)_
- **create** `mutation` _(auth)_ — input: `z.object({ sectionId: z.number(), name: z.string(), description: z.string().optional(), pricePerPerson: z.string().optional(), priceFlat: z.string().optional(), pricingType: z.enum(['per_person','flat','per_hour']).optional(), imageUrl: z.string().optional(), hasSalesTax: z.boolean().optional(), hasAdminFee: z.boolean(`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## salesCategories

- **list** `?` _(auth)_
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## quickstart

- **get** `?` _(auth)_
- **markStep** `mutation` _(auth)_ — input: `z.object({ step: z.enum(['venueDetails','contactForm','bankAccount','menu','spaces','taxesFees']), value: z.boolean() })`

## userPreferences

- **get** `?` _(auth)_
- **save** `mutation` _(auth)_ — input: `z.object({ widgetOrder: z.array(z.string()), hiddenWidgets: z.array(z.string()), widgetSizes: z.record(z.string(), z.enum(['half', 'full'])).optional(), })`

## runsheetTemplates

- **list** `?` _(auth)_
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1).max(255), description: z.string().optional(), eventType: z.string().optional(), items: z.array(z.any()), })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## menuCatalog

- **listCategories** `query` _(auth)_ — input: `z.object({ type: z.enum(['food', 'drink', 'all']).optional() })`
- **createCategory** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1).max(255), type: z.enum(['food', 'drink']), description: z.string().optional(), sortOrder: z.number().optional(), })`
- **updateCategory** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().min(1).max(255).optional(), type: z.enum(['food', 'drink']).optional(), description: z.string().nullable().optional(), sortOrder: z.number().optional(), })`
- **deleteCategory** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **listItems** `query` _(auth)_ — input: `z.object({ categoryId: z.number().optional(), type: z.enum(['food', 'drink', 'all']).optional() })`
- **createItem** `mutation` _(auth)_ — input: `z.object({ categoryId: z.number(), name: z.string().min(1).max(255), description: z.string().optional(), pricingType: z.enum(['per_person', 'per_item']).default('per_person'), price: z.number().min(0).default(0), unit: z.string().optional(), available: z.boolean().default(true), allergens: z.string().optional(), sortOr`
- **updateItem** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().min(1).max(255).optional(), description: z.string().nullable().optional(), pricingType: z.enum(['per_person', 'per_item']).optional(), price: z.number().min(0).optional(), unit: z.string().optional(), available: z.boolean().optional(), allergens: z.string().nullable().optiona`
- **deleteItem** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **bulkCreateItems** `mutation` _(auth)_ — input: `z.array(z.object({ categoryId: z.number(), name: z.string().min(1), description: z.string().optional(), pricingType: z.enum(['per_person', 'per_item']).default('per_person'), price: z.number().min(0).default(0), unit: z.string().optional(), allergens: z.string().optional(), }))`
- **parseFnbText** `mutation` _(auth)_ — input: `z.object({ text: z.string().min(1), eventType: z.string().optional(), guestCount: z.number().optional(), })`
- **parseRunsheetText** `mutation` _(auth)_ — input: `z.object({ text: z.string().min(1), eventType: z.string().optional() })`
- **parseChecklistText** `mutation` _(auth)_ — input: `z.object({ text: z.string().min(1) })`

## contracts

- **list** `query` _(auth)_ — input: `z.object({ bookingId: z.number().optional(), leadId: z.number().optional() })`
- **get** `query` _(auth)_ — input: `z.object({ id: z.number() })`
- **getByToken** `query` _(public)_ — input: `z.object({ token: z.string() })`
- **create** `mutation` _(auth)_ — input: `z.object({ title: z.string(), body: z.string(), bookingId: z.number().optional(), leadId: z.number().optional(), clientName: z.string().optional(), clientEmail: z.string().optional(), expiresAt: z.number().optional(), })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), title: z.string().optional(), body: z.string().optional(), status: z.enum(['draft','sent','signed','declined','expired']).optional(), clientName: z.string().optional(), clientEmail: z.string().optional(), expiresAt: z.number().optional(), })`
- **send** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **sign** `mutation` _(public)_ — input: `z.object({ token: z.string(), signerName: z.string(), signatureData: z.string(), signerIp: z.string().optional() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## budgets

- **list** `query` _(auth)_ — input: `z.object({ bookingId: z.number().optional(), leadId: z.number().optional() })`
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string(), category: z.string().default('other'), type: z.enum(['income','expense']).default('expense'), estimatedAmount: z.number().default(0), actualAmount: z.number().optional(), notes: z.string().optional(), bookingId: z.number().optional(), leadId: z.number().optional(), })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().optional(), category: z.string().optional(), type: z.enum(['income','expense']).optional(), estimatedAmount: z.number().optional(), actualAmount: z.number().optional(), notes: z.string().optional(), isPaid: z.boolean().optional(), })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## equipment

- **listCatalog** `?` _(auth)_
- **createCatalog** `mutation` _(auth)_ — input: `z.object({ name: z.string(), category: z.string().default('other'), description: z.string().optional(), quantity: z.number().default(1), unit: z.string().default('item'), notes: z.string().optional() })`
- **deleteCatalog** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **listEvent** `query` _(auth)_ — input: `z.object({ bookingId: z.number().optional(), leadId: z.number().optional() })`
- **addToEvent** `mutation` _(auth)_ — input: `z.object({ name: z.string(), category: z.string().default('other'), quantity: z.number().default(1), notes: z.string().optional(), providedBy: z.enum(['venue','client']).default('venue'), bookingId: z.number().optional(), leadId: z.number().optional(), equipmentId: z.number().optional() })`
- **updateEvent** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().optional(), quantity: z.number().optional(), notes: z.string().optional(), providedBy: z.enum(['venue','client']).optional(), status: z.enum(['needed','confirmed','delivered','returned']).optional() })`
- **deleteEvent** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## comms

- **list** `query` _(auth)_ — input: `z.object({ bookingId: z.number().optional(), leadId: z.number().optional() })`
- **create** `mutation` _(auth)_ — input: `z.object({ type: z.enum(['note','email','call','sms','meeting']).default('note'), subject: z.string().optional(), body: z.string(), direction: z.enum(['inbound','outbound','internal']).default('internal'), contactName: z.string().optional(), contactEmail: z.string().optional(), bookingId: z.number().optional(), leadId:`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## seating

- **get** `query` _(auth)_ — input: `z.object({ bookingId: z.number().optional(), leadId: z.number().optional() })`
- **save** `mutation` _(auth)_ — input: `z.object({ bookingId: z.number().optional(), leadId: z.number().optional(), canvasData: z.string(), guestCount: z.number().default(0), name: z.string().default('Seating Chart'), })`

## portal

- **create** `mutation` _(auth)_ — input: `z.object({ bookingId: z.number().optional(), leadId: z.number().optional(), clientName: z.string().optional(), clientEmail: z.string().optional(), permissions: z.object({ viewProposal: z.boolean().default(true), viewRunsheet: z.boolean().default(false), viewBudget: z.boolean().default(false), approveProposal: z.boolean`
- **list** `query` _(auth)_ — input: `z.object({ bookingId: z.number().optional(), leadId: z.number().optional() })`
- **getByToken** `query` _(public)_ — input: `z.object({ token: z.string() })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## staffPortal

- **getByToken** `query` _(public)_ — input: `z.object({ token: z.string() })`
- **createLink** `mutation` _(auth)_ — input: `z.object({ runsheetId: z.number(), label: z.string().optional(), expiresInDays: z.number().optional(), })`
- **listLinks** `query` _(auth)_ — input: `z.object({ runsheetId: z.number() })`
- **listAll** `?` _(auth)_
- **deleteLink** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## furnitureInventory

- **list** `?` _(auth)_
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1), type: z.string().default('rect_table'), color: z.string().default('#d4a574'), width: z.number().int().positive().default(80), height: z.number().int().positive().default(80), seats: z.number().int().positive().optional(), quantity: z.number().int().positive().optional(), notes: z.str`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().min(1).optional(), type: z.string().optional(), color: z.string().optional(), width: z.number().int().positive().optional(), height: z.number().int().positive().optional(), seats: z.number().int().positive().nullable().optional(), quantity: z.number().int().positive().nullabl`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## dailyChecklists

- **list** `?` _(auth)_
- **get** `query` _(auth)_ — input: `z.object({ id: z.number() })`
- **getByToken** `query` _(public)_ — input: `z.object({ token: z.string() })`
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1), description: z.string().optional(), category: z.string().optional(), assignedDate: z.string().optional(), })`
- **createWithItems** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1), description: z.string().optional(), category: z.string().optional(), assignedDate: z.string().optional(), items: z.array(z.object({ text: z.string().min(1), note: z.string().optional() })).max(200), })`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), name: z.string().optional(), description: z.string().optional(), category: z.string().optional(), assignedDate: z.string().nullable().optional(), })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **duplicate** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **addItem** `mutation` _(auth)_ — input: `z.object({ checklistId: z.number(), text: z.string().min(1), note: z.string().optional(), photoUrl: z.string().optional(), sortOrder: z.number().optional(), })`
- **updateItem** `mutation` _(auth)_ — input: `z.object({ id: z.number(), text: z.string().optional(), note: z.string().optional(), photoUrl: z.string().optional(), sortOrder: z.number().optional(), })`
- **deleteItem** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **addItemByToken** `mutation` _(public)_ — input: `z.object({ token: z.string(), text: z.string().min(1), note: z.string().optional() })`
- **deleteItemByToken** `mutation` _(public)_ — input: `z.object({ token: z.string(), itemId: z.number() })`
- **editItemByToken** `mutation` _(public)_ — input: `z.object({ token: z.string(), itemId: z.number(), text: z.string().min(1), note: z.string().optional() })`
- **toggleItemByToken** `mutation` _(public)_ — input: `z.object({ token: z.string(), itemId: z.number(), checked: z.boolean(), checkedBy: z.string().optional(), })`
- **resetByToken** `mutation` _(public)_ — input: `z.object({ token: z.string() })`

## shiftRunsheets

- **list** `?` _(auth)_
- **get** `query` _(auth)_ — input: `z.object({ id: z.number() })`
- **getByToken** `query` _(public)_ — input: `z.object({ token: z.string() })`
- **create** `mutation` _(auth)_ — input: `z.object({ date: z.string().optional(), dutyManager: z.string().optional(), sections: z.record(z.string(), z.string().optional()).optional(), specials: z.string().optional(), budget: z.string().optional(), specialNotes: z.string().optional(), marketFish: z.string().optional(), thingsToPush: z.string().optional(), linke`
- **update** `mutation` _(auth)_ — input: `z.object({ id: z.number(), date: z.string().optional().nullable(), dutyManager: z.string().optional().nullable(), sections: z.record(z.string(), z.string().optional()).optional().nullable(), specials: z.string().optional().nullable(), budget: z.string().optional().nullable(), specialNotes: z.string().optional().nullabl`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`

## team

- **list** `?` _(auth)_
- **create** `mutation` _(auth)_ — input: `z.object({ name: z.string().min(1), email: z.string().optional(), role: z.string().default('staff') })`
- **delete** `mutation` _(auth)_ — input: `z.object({ id: z.number() })`
- **getByToken** `query` _(public)_ — input: `z.object({ token: z.string() })`