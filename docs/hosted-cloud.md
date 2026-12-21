# Goosh hosted cloud (operators)

Goosh is open source under `AGPL-3.0-only`. The apps and the self-hosted
Supabase sync backend are free to run yourself. Goosh hosted cloud is the
separate paid service that funds development: it runs the same open-source
client and schema on a hosted Supabase Pro project, with Paddle as merchant of
record and entitlements enforced in Postgres.

This guide is for the operator who owns the Paddle, Supabase, and email
accounts. It covers:

1. Plans and hosted vs. self-hosted boundary
2. Hosted Supabase setup and entitlement migration
3. Paddle products, prices, webhooks, and environment variables
4. Edge function deployment and secrets
5. Email OTP delivery (Resend/SMTP)
6. Grace, cancellation, deletion, retention, and export policy
7. Client build configuration
8. Security review notes and operator runbook

Local verification uses Docker, the Supabase CLI, and mock Paddle tests; no
production credentials are needed to run it.

## 1. Plans and boundary

| Plan | Price | Entitlement tier | What it includes |
| --- | --- | --- | --- |
| Free / self-host | $0 | `free` (self-hosted bypasses billing) | Full app, unlimited books, BYO TTS keys or device voice, local storage. Sync is free only when you self-host Supabase (community support). There is no free hosted-sync tier. |
| Goosh Sync | $3.99/month or $39/year | `sync` | Hosted Supabase sync of library metadata, reading progress, highlights, cover thumbnails, and syncable preferences across devices; email one-time-code sign-in; cancel anytime. |
| Goosh Ask | $9.99/month or $99/year | `ask` | Planned with `goosh-rag`: everything in Sync plus library-wide search/ask with cited answers and an included monthly question quota. The tier, price slots, and `has_ask_access()` helper already exist so RAG can attach later. Checkout stays disabled until then. |

Hosted and self-hosted deployments use the same migrations. The difference is
one operator setting:

- `public.billing_settings.hosted_mode = false` (default): every authenticated
  user has free sync access. This is the open-source self-hosted behavior.
- `public.billing_settings.hosted_mode = true` (Goosh Cloud): sync rows and
  cover objects are only readable/writable with an effective `sync` or `ask`
  entitlement. RLS enforces this; client UI is only a convenience.

Only the hosted project flips `hosted_mode`; self-hosters never need Paddle.
The client opts into hosted billing UI with `VITE_GOOSH_HOSTED=true`; when it
is false or unset, Settings shows self-hosted sync as free and hides plans.

## 2. Hosted Supabase setup

Use a **Supabase Pro** project for the hosted service (daily backups, no
pause-on-inactivity, production support). The open-source self-host path is
documented in [`self-hosting.md`](self-hosting.md).

1. Create the project at <https://supabase.com/dashboard> and note the project
   ref, API URL, **anon/publishable** key, and service-role key. The service-role
   key is server-only and never enters client builds.
2. Authenticate and link the CLI:
   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   ```
3. Apply migrations. Both migrations must be applied, in order:
   - `20261219000001_pagevoice_sync.sql` — sync tables, RLS, private
     `book-covers` bucket.
   - `20261221000001_hosted_cloud_entitlements.sql` — `billing_settings`,
     `user_entitlements`, effective-entitlement helpers, gated policies, and
     the retention purge function.
   ```sh
   supabase db push
   ```
   Never edit an applied migration; add new migrations.
4. Verify locally before pushing anywhere (tests run in a transaction and roll
   back; do not point the test script at production):
   ```sh
   supabase start
   supabase db reset --no-seed
   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
     -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
   ```
   The script proves self-hosted free sync, hosted free/cancelled/expired/
   grace-expired denial, past-due grace access, paid Sync and trialing Ask
   access, cross-user isolation, storage gating, entitlement-table write
   blocking, and the retention purge.
5. Turn on hosted mode **only** on the Goosh Cloud project, after functions
   and webhooks are deployed:
   ```sql
   update public.billing_settings set hosted_mode = true where id = true;
   ```
   Verify:
   ```sql
   select id, hosted_mode from public.billing_settings;
   ```
   Keep this setting false during initial setup if you want existing accounts to
   sync while you finish Paddle wiring; flip it when billing is ready. If you
   ever need to roll back, set it to `false` (all authenticated users regain
   self-hosted-style sync access).
6. Keep the `book-covers` bucket private. RLS on `storage.objects` confines each
   user to `<user_id>/` and applies the same `has_sync_access()` gate.

### Entitlement model

`public.user_entitlements` is keyed to `auth.users(id)` (`on delete cascade`):

| Column | Values / purpose |
| --- | --- |
| `tier` | `free`, `sync`, `ask` (`ask` includes Sync features) |
| `status` | `active`, `trialing`, `past_due`, `cancelled`, `expired` |
| `paddle_customer_id` | Unique Paddle customer link |
| `paddle_subscription_id` | Unique Paddle subscription link |
| `paddle_price_id`, `billing_interval` | `month`/`year` price mapping |
| `current_period_end` | Current paid period end from Paddle |
| `grace_until` | End of past-due grace window |
| `canceled_at` | When Paddle reported cancellation |
| `created_at`, `updated_at` | Trigger-managed timestamps |

Effective access rules (shared by RLS, the client, and webhook mapping):

- `active` or `trialing` + tier `sync`/`ask` → sync allowed.
- `past_due` + `grace_until > now()` → sync allowed until grace ends.
- `past_due` with expired/null grace, `cancelled`, `expired`, or tier `free`
  → sync rows and covers are hidden and writes are refused.
- `has_ask_access()` additionally requires tier `ask` and hosted mode.
- Self-hosted (`hosted_mode = false`): `has_sync_access()` is true for
  authenticated users; `has_ask_access()` is false (hosted tier only).

Helpers (all `security definer`, `set search_path = public, pg_temp`):

- `public.has_sync_access()` — boolean for the calling user; used in RLS
  policies on `books`, `reading_progress`, `highlights`, `user_settings`, and
  `storage.objects` for `book-covers`.
- `public.has_ask_access()` — boolean for future hosted RAG checks.
- `public.get_my_entitlement()` — JSON summary of the caller's own entitlement
  (`hosted`, `tier`, `status`, `sync_enabled`, `ask_enabled`,
  `current_period_end`, `grace_until`, `canceled_at`, `has_billing_account`).
  It never accepts a user id, so callers cannot probe others.
- `public.purge_expired_sync_data(p_retention interval default '30 days')` —
  service-role-only retention job (section 6).

RLS on `user_entitlements` lets authenticated users `select` only their own row
and blocks client writes; `billing_settings` is not client-readable. The
service role (edge functions) writes entitlement rows.

### Future goosh-rag integration

`ask` is a first-class tier now so RAG can attach without another migration or
price model change:

- The hosted RAG service should authenticate the user's Supabase JWT and check
  `select public.has_ask_access();` (or call `get_my_entitlement()` and inspect
  `ask_enabled`) before serving cited answers. Do not trust client claims.
- Keep question quota accounting in service-owned tables keyed by `auth.users`;
  entitlement gating answers "may this account use Ask", quota tables answer
  "how many questions remain". Never expose service-role keys to the client.
- When Goosh Ask launches, set `PADDLE_ASK_CHECKOUT_ENABLED=true`, create the
  Ask price IDs in Paddle, and enable the Ask buttons in
  `apps/web/src/components/AccountBilling.tsx` (they are intentionally
  disabled/"Coming soon" before RAG exists).

## 3. Paddle Billing setup

Paddle is the merchant of record and handles global VAT/sales tax calculation
and remittance. Start in the Paddle **sandbox** (`https://sandbox-api.paddle.com`)
and switch to live (`https://api.paddle.com`) when ready.

### Products and prices

Create one Paddle product with recurring prices (or two products) matching:

| Plan | Billing interval | Price | Env var for price id |
| --- | --- | --- | --- |
| Goosh Sync | monthly | $3.99 USD | `PADDLE_PRICE_SYNC_MONTHLY` |
| Goosh Sync | annual | $39.00 USD | `PADDLE_PRICE_SYNC_ANNUAL` |
| Goosh Ask | monthly | $9.99 USD | `PADDLE_PRICE_ASK_MONTHLY` |
| Goosh Ask | annual | $99.00 USD | `PADDLE_PRICE_ASK_ANNUAL` |

Copy each `pri_...` id into the edge function environment. The webhook maps a
subscription's price id to `tier: sync | ask` and `billing_interval:
month | year`. Unknown prices grant the lower `sync` tier, never `ask`, and an
existing Ask subscription keeps `ask` if an update payload omits items.

### Webhook

1. In Paddle → **Developer Tools → Notifications** (or **Destinations**), add a
   webhook destination:
   - URL: `https://<project-ref>.supabase.co/functions/v1/paddle-webhook`
   - Use the default (or `/paddle-webhook`) path; the edge function verifies the
     `Paddle-Signature` header itself.
   - Subscribe to subscription events: `subscription.created`,
     `subscription.activated`, `subscription.updated`, `subscription.trialing`,
     `subscription.past_due`, `subscription.canceled`, `subscription.paused`,
     `subscription.resumed`.
2. Copy the webhook secret key into `PADDLE_WEBHOOK_SECRET`. Never commit it or
   place it in client env.
3. Deploy the webhook with JWT verification off so Paddle can reach it:
   ```sh
   supabase functions deploy paddle-webhook --no-verify-jwt
   ```
   Signature verification (HMAC-SHA256 of `<ts>:<raw body>`, 5-minute timestamp
   tolerance, constant-time compare) rejects unsigned or forged calls.

### Event mapping

| Paddle event / status | Entitlement result |
| --- | --- |
| `subscription.created` / `activated` / `updated` with `active` or `trialing` | `tier` from price, `status` `active`/`trialing`, clears grace/cancelled fields, records period end |
| `subscription.past_due` (or status `past_due`) | `status = past_due`, `grace_until = occurred_at + PADDLE_GRACE_PERIOD_DAYS` (default 7; repeated deliveries keep an active grace window) |
| `subscription.canceled` | `status = cancelled`, `canceled_at` from Paddle/event time; sync pauses immediately |
| `subscription.paused` | `status = expired`; sync pauses until resumed/active update |
| `subscription.resumed` | restores `active` (or `trialing` if reported) |
| Scheduled cancellation while still active | stays `active` in Paddle until `subscription.canceled` fires at period end |
| Unsupported events (`transaction.*`, etc.) | ignored with HTTP 200 |
| Unmapped customer with no `custom_data.user_id` or stored customer/subscription link | ignored with HTTP 202 |
| Invalid/missing signature | HTTP 401, no database writes |

The webhook upserts on `user_id` (`Prefer: resolution=merge-duplicates`), so
retries and out-of-order duplicate deliveries are idempotent. Checkout creation
stores `paddle_customer_id` early (with a `free` tier row) and also sets
`custom_data.user_id` on customers, transactions, and subscriptions so events
resolve even before the first subscription row exists.

### Subscription cancellation/renewal

- Renewals arrive as `subscription.updated` with a new
  `current_billing_period.ends_at`; access stays active.
- A failed renewal moves the subscription to `past_due`, starting the grace
  window. Updating payment in the Paddle portal returns it to `active` and
  clears `grace_until`.
- Voluntary cancellation is done in the Paddle customer portal (`Manage
  subscription` in Settings → Account & Billing). Access remains until the paid
  period ends when cancellation is scheduled for period end; then Paddle sends
  `subscription.canceled` and sync pauses.

## 4. Edge functions, secrets, and client env

Server code lives in `supabase/functions/`:

| Function | Purpose | Auth |
| --- | --- | --- |
| `paddle-webhook` | Verifies Paddle signature and maps subscription events to `user_entitlements` | Paddle signature (`--no-verify-jwt`) |
| `create-checkout` | Ensures a Paddle customer and returns a hosted checkout URL for `sync` (or `ask` when enabled) | Supabase user JWT; service role writes customer id |
| `customer-portal` | Returns a Paddle portal session URL for the signed-in user's customer | Supabase user JWT |
| `delete-account` | Cancels active subscription, removes cover objects, deletes auth user (sync rows and entitlement cascade) | Supabase user JWT |

Shared logic lives in `supabase/functions/_shared/` (`paddle.ts`,
`supabase_rest.ts`, `handlers.ts`) and is covered by the Vitest mock suite in
`apps/web/src/test/billing.test.ts` (mock Paddle API, signed webhook payloads,
checkout/portal/delete flows, no production keys).

Deploy:
```sh
supabase functions deploy paddle-webhook --no-verify-jwt
supabase functions deploy create-checkout customer-portal delete-account
```

Set secrets from [`supabase/functions/.env.example`](../supabase/functions/.env.example):
```sh
cp supabase/functions/.env.example supabase/functions/.env
# edit with real sandbox/live values; never commit .env
supabase secrets set --env-file supabase/functions/.env
```
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are
injected automatically by Supabase Edge Functions; only set them for local
tooling.

| Variable | Required | Purpose |
| --- | --- | --- |
| `PADDLE_API_KEY` | Yes | Paddle Billing API key (server-only; use a least-privilege key for customers/transactions/subscriptions) |
| `PADDLE_API_BASE_URL` | No | `https://api.paddle.com` (default) or `https://sandbox-api.paddle.com` |
| `PADDLE_WEBHOOK_SECRET` | Yes | Webhook signing secret for signature verification |
| `PADDLE_PRICE_SYNC_MONTHLY` | Yes | Sync monthly price id |
| `PADDLE_PRICE_SYNC_ANNUAL` | Yes | Sync annual price id |
| `PADDLE_PRICE_ASK_MONTHLY` | For Ask | Ask monthly price id |
| `PADDLE_PRICE_ASK_ANNUAL` | For Ask | Ask annual price id |
| `PADDLE_GRACE_PERIOD_DAYS` | No | Past-due grace days (default `7`) |
| `PADDLE_CHECKOUT_SUCCESS_URL` | Yes in prod | Where Paddle returns after checkout (for example `https://app.example.com/settings?section=account`) |
| `PADDLE_ASK_CHECKOUT_ENABLED` | No | `false` (default) until Goosh Ask/RAG ships |

### Client build env (`apps/web`)

| Variable | Hosted value | Notes |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` | Public Supabase URL |
| `VITE_SUPABASE_ANON_KEY` | project anon/publishable key | Protected by RLS; safe for clients |
| `VITE_GOOSH_HOSTED` | `true` | Enables Account & Billing plans/upgrade UI. Leave false/unset for self-hosted builds. |

Never put `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`,
`SUPABASE_SERVICE_ROLE_KEY`, or SMTP credentials in `VITE_*` variables —
Vite embeds them in the client bundle. `scripts/secret-scan.sh` must pass
before shipping.

## 5. Email OTP delivery

Goosh signs in with a 6-digit email one-time code (`signInWithOtp` +
`verifyOtp`), not a redirect.

1. Create a transactional email account (for example Resend) and verify the
   sending domain (SPF/DKIM).
2. In Supabase **Authentication → Settings → SMTP** enable custom SMTP using
   the provider's SMTP credentials (Resend: host `smtp.resend.com`, port `465`
   or `587`, username `resend`, password = provider API key — stored only in
   Supabase Auth settings/secrets). Set a sender such as
   `Goosh <sign-in@your-domain>`.
3. In **Authentication → Email Templates → Magic Link**, paste wording from
   [`supabase/templates/magic_link.html`](../supabase/templates/magic_link.html)
   so the template includes `{{ .Token }}`. Subject: “Your Goosh sign-in code”.
4. Keep email OTP length 6 and a short expiry; review auth rate limits
   (`email_sent`, `sign_in_sign_ups`, `token_verifications`) for the hosted
   project.
5. In **Authentication → URL Configuration** set the Site URL to the hosted web
   origin and allow-list production origins plus desktop Tauri origins
   (`tauri://localhost`, `http://tauri.localhost`) if used.

## 6. Grace, cancellation, deletion, retention, and export policy

**Lapsed subscription (past_due grace expired, cancelled, paused/expired):**
the app stays fully local-first and usable offline. Hosted sync is paused:
RLS hides sync rows and refuses writes, so the device keeps saving changes
locally (they stay pending and push after renewal). The client shows the paused
state and renewal prompt under Settings → Account & Billing. No local feature
is restricted.

**Data retention window:** sync rows and cover objects for lapsed accounts are
retained for **30 days** after grace end / cancellation / expiry, so accidental
lapse or resubscribe does not lose data. After that, run the retention purge
(e.g. daily with `pg_cron`, or a scheduled operator job):
```sql
select public.purge_expired_sync_data();          -- default 30 days
-- or: select public.purge_expired_sync_data(interval '14 days');
```
It deletes sync rows and cover objects for lapsed accounts past the window,
keeps entitlement/billing history for accounting, and leaves auth users intact.
It is a no-op in self-hosted mode and executable only by `service_role`/owner.

**Voluntary cancellation:** the reader uses `Manage subscription` in Settings
→ Account & Billing (Paddle customer portal). Subscription state is driven by
Paddle webhooks; cancellation at period end keeps sync active through the paid
period and pauses when `subscription.canceled` arrives. Resubscribing from
Account & Billing reuses the stored Paddle customer and reactivates on the
`subscription.activated`/`updated` webhook.

**Account deletion:** Settings → Account & Billing → Delete account calls the
`delete-account` edge function. It:
1. Cancels any non-cancelled Paddle subscription immediately (if Paddle
   cancellation fails, deletion stops and returns an error so a deleted user
   is never left billed).
2. Lists and deletes the user's `book-covers` storage objects.
3. Deletes the auth user; `ON DELETE CASCADE` removes `books`,
   `reading_progress`, `highlights`, `user_settings`, and the entitlement row.

Local device data is not deleted by account deletion; the reader can remove it
from Settings → Data. Operator fallback if the function is unavailable:
1. Cancel the subscription in Paddle for the customer (`ctm_...`).
2. Delete the auth user in Supabase **Authentication → Users** (or
   `select` the id and `delete from auth.users where id = '<uuid>';`), which
   cascades sync rows and entitlement.
3. Remove storage objects under `<user_id>/` in the `book-covers` bucket via
   the dashboard/Storage API or SQL.
4. Confirm no rows remain in `books`, `reading_progress`, `highlights`,
   `user_settings`, `user_entitlements`, and `storage.objects`.

**Data export:** Settings → Account & Billing → Export data (and Settings →
Data → Back up library) downloads the existing versioned JSON backup (library
metadata, reading progress, highlights, notes, bookmarks, collections, queue,
settings). It never includes PDFs, narration caches, or API keys, and works
without billing. Encourage readers to export before deleting an account; the
export is available on every tier.

## 7. Hosted client build and deployment

```sh
pnpm install --frozen-lockfile
VITE_SUPABASE_URL=https://<project-ref>.supabase.co \
VITE_SUPABASE_ANON_KEY=<anon/publishable-key> \
VITE_GOOSH_HOSTED=true \
pnpm -C apps/web build
# deploy apps/web/dist as static HTTPS files with an SPA fallback to index.html
```

Settings now shows **Sync & Account** (OTP sign-in, sync status) and **Account &
Billing** (current plan/status, Goosh Sync monthly/annual upgrade buttons,
Goosh Ask “Coming soon”, Manage subscription portal, Export data, Sign out,
Delete account, and the free local/self-host statement). Upgrade UI appears
only when both Supabase is configured and `VITE_GOOSH_HOSTED=true`.

The Flutter Android client continues to work against self-hosted/free mode; it
does not yet expose hosted checkout and relies on server RLS for enforcement if
pointed at a hosted project.

## 8. Security review notes

- **Secrets location:** Paddle API key, webhook secret, and Supabase
  service-role key exist only in edge function secrets/auth settings. Client
  builds contain only the Supabase URL, anon/publishable key, and the hosted
  flag. `supabase/functions/.env` and `apps/web/.env.local` are git-ignored.
- **Webhook verification:** every webhook verifies HMAC-SHA256
  `ts:rawBody` against `PADDLE_WEBHOOK_SECRET` with a 300-second timestamp
  tolerance and constant-time compare; raw body is used before JSON parsing.
  Invalid signatures return 401 before any storage call.
- **Server-side user identity:** `create-checkout`, `customer-portal`, and
  `delete-account` verify the caller's Supabase access token against
  `/auth/v1/user`; they never accept a user id from the request body.
- **RLS everywhere new:** `billing_settings` and `user_entitlements` have RLS
  enabled; authenticated users can only select their own entitlement row and
  cannot insert/update/delete; `billing_settings` is not readable by clients.
  Existing sync tables and storage policies add `has_sync_access()` in hosted
  mode while preserving owner isolation.
- **Privilege hygiene:** helper functions are `security definer` with pinned
  `set search_path = public, pg_temp`; execute is revoked from `public`/`anon`;
  `purge_expired_sync_data` is revoked from authenticated clients. Paddle
  customer/transaction writes happen only through edge functions using the
  service role; webhook upserts are idempotent on `user_id`.
- **No secret leakage in errors/logs:** handlers return generic error codes
  (`billing_provider_error`, `storage_error`, etc.) without echoing keys or
  raw payloads. Authorization headers and tokens are never logged.
- **Hosted-mode checklist:** confirm
  `select hosted_mode from public.billing_settings;` is `true` in production,
  the `paddle-webhook` function is deployed with `--no-verify-jwt`, the webhook
  secret matches, and the RLS tests passed on the same migrations.
- **Open-source boundary:** no paid-plan code gates local reading, PDF import,
  OCR, TTS BYO keys, exports, or self-hosted sync. The AGPL license text and
  source distribution obligations are unchanged.

### Local verification commands

```sh
# SQL/RLS + entitlement tests (Docker + Supabase CLI)
supabase start
supabase db reset --no-seed
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql

# Mock Paddle / webhook / checkout / portal / delete tests (no production keys)
pnpm install --frozen-lockfile
pnpm -C apps/web test

# Client checks and secret scan
pnpm -C apps/web typecheck
pnpm -C apps/web build
scripts/secret-scan.sh
```
