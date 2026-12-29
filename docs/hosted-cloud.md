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
5. Email OTP, password, recovery, and change-email delivery (Resend/SMTP)
6. Grace, cancellation, deletion, retention, and export policy
7. Client build configuration
8. Security review notes and operator runbook

Local verification uses Docker, the Supabase CLI, and mock Paddle tests; no
production credentials are needed to run it.

## 1. Plans and boundary

| Plan | Price | Entitlement tier | What it includes |
| --- | --- | --- | --- |
| Free / self-host | $0 | `free` (self-hosted bypasses billing) | Full app, unlimited books, BYO TTS keys or device voice, local storage. Cloud sync is invite-only: invited accounts sync free (managed by admins), and uninvited accounts stay local. Self-hosting Supabase is free. |
| Goosh Sync | $3.99/month or $39/year | `sync` | Hosted Supabase sync of library metadata, reading progress, highlights, cover thumbnails, non-Markdown source files (PDF/EPUB/DOCX/HTML/text/image, up to 50 MB, private per-user RLS bucket), and syncable preferences across devices; **hosted web publishing** of selected notes/documents/collections (public, unlisted, password-protected, or workspace members only) with preview, versions/rollback, automatic rebuild after sync changes, and unpublish purge; email one-time-code or password sign-in; cancel anytime. Invited accounts sync free regardless of plan. |
| Goosh Ask | $9.99/month or $99/year | `ask` | Everything in Sync (including hosted web publishing) plus library-wide semantic search and grounded, cited answers over books the reader explicitly indexes (opt-in per book), with an included monthly question quota (default 500 grounded questions/month; see [`rag-ask.md`](rag-ask.md)). |

Hosted and self-hosted deployments use the same migrations, and cloud sync is
invite-only in both:

- `public.sync_invites` is the email allowlist; `public.sync_admins` holds admin
  user ids. The migration seeds `nodeautomate@gmail.com` as the bootstrap admin
  and the only initially allowed account. Only invited/admin accounts may read
  or write sync rows, covers, and synced knowledge; uninvited accounts keep
  working locally and see an **Invite required** state enforced by RLS.
- Invited/admin accounts sync free regardless of paid entitlement.
- `public.billing_settings.hosted_mode = false` (default): self-hosted mode.
  There is no paid path; only the invite/admin allowlist grants sync.
- `public.billing_settings.hosted_mode = true` (Goosh Cloud): the existing
  paid `sync`/`ask` entitlement behavior is preserved **in addition** to
  invited/admin access (active/trialing or past-due within grace). Uninvited
  free accounts still need an invite.

Only the hosted project flips `hosted_mode`; self-hosters never need Paddle.
The client opts into hosted billing UI with `VITE_GOOSH_HOSTED=true`; when it
is false or unset, Settings hides plans and shows invite/admin sync access.
Production Goosh can therefore run `VITE_GOOSH_HOSTED=false` with invite-only
cloud sync and admin invite management in Settings → Profile.

Hosted web publishing uses the same `has_sync_access()` gate on hosted
deployments (invited/admin or Sync/Ask tiers, no new plan/Paddle product).
Self-hosted deployments include it free for invited/admin workspace members.
The free local static-site export (`/publish` → **Download static site**) is
unchanged and never needs an account or backend. See
[`publishing.md`](publishing.md) for the full publishing guide.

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
   - `20261222000001_rag_ask.sql` — enables pgvector; adds RAG tables
     (`rag_documents`, `rag_chunks`, `rag_usage`, `rag_rate_limits`), RLS,
     hybrid search/quota/rate RPCs, deletion hooks, and extends the retention
     purge to RAG rows. See [`rag-ask.md`](rag-ask.md).
   - `20261224000001_cloud_knowledge_workspaces.sql` — personal workspaces and
     workspace-scoped synced knowledge tables (`synced_documents`,
     `synced_links`, `synced_annotations`, `synced_collections`,
     `synced_collection_documents`, `synced_index_meta`) with RLS.
    - `20261224000002_kg_graph_rag.sql` — server Graph RAG (`kg_*` tables,
     hybrid/community retrieval RPCs, service-role quota/rate/prune/remove
     RPCs, deletion/tombstone hooks, extended purge). See
     [`cloud-knowledge.md`](cloud-knowledge.md).
   - `20261225000001_hosted_publishing.sql` — hosted web publishing
     (`publications`, `publication_versions`, service-role-only
     `publication_secrets`/`publication_access_attempts`, the private
     `publication-sites` Storage bucket, `pub_*` RPCs, sync dirty triggers,
     storage-cleanup triggers, and extended retention purge). See
     [`publishing.md`](publishing.md).
   - `20261226000001_shared_workspaces.sql` — shared workspaces (Phase 8a):
     workspace `kind`/`created_by` and one-personal-per-owner index, role
     expansion (`owner`/`editor`/`commenter`/`viewer`), `workspace_invitations`
     (SHA-256 token hashes only, no client policies), `profiles` display names,
     collab entitlement/host helpers (`has_collab_access`,
     `workspace_host_active`), rate limits, service-role atomic workspace RPCs,
     and tightened RLS. See [`collaboration.md`](collaboration.md).
   - `20261227000001_shared_note_coediting.sql` — shared-note co-editing
     (Phase 8b): `shared_notes`, `shared_note_updates` (idempotent Yjs update
     log), `shared_note_comments`, read-only member RLS, atomic security-definer
     RPCs (create/state/list/append/compact/title/delete/comments),
     `can_access_realtime_topic`, and private `realtime.messages` policies. No
     new edge functions or secrets are required: signed-in clients call the
     RPCs with their own JWT and `p_actor_id = auth.uid()`. See
     [`collaboration.md`](collaboration.md).
   - `20261228000001_co_reading_rooms.sql` — live co-reading rooms (Phase 8c):
     `reading_rooms` (text-only reading snapshot, size/block/word checks),
     `room_invites` (SHA-256 token hashes, one active invite per room),
     `room_guests`, `room_highlights`, `room_comments` (single-level reply
     trigger, author exclusivity), `room_rate_limits`, service-role helpers
     (`room_actor_check_rate`, `room_active_guest_count`,
     `room_purge_expired`, `room_snapshot_has_block`), read-only member RLS for
     open non-expired rooms/highlights/comments while the host is active, and
     no client grants on invites/guests. Requires the two room secrets below
     and the `room-*` edge functions. See [`collaboration.md`](collaboration.md).
   - `20261229000001_cloud_sync_invites.sql` — invite-only cloud sync:
     `sync_invites` allowlist with `is_admin` seed row for
     `nodeautomate@gmail.com`, `sync_admins` keyed by `user_id`, auth
     email-change/admin-promotion trigger, invite-gated `has_sync_access()`
     (invited/admin free; hosted paid preserved; self-hosted invite-only),
     `get_my_entitlement()` sync access fields, service-role-only
     `sync_admin_list` / `sync_admin_add_invite` / `sync_admin_revoke_invite`
     RPCs with last-admin/seed protection, and purge skipping invited/admin
     accounts. See [`self-hosting.md`](self-hosting.md#bootstrap-your-own-admininvite).
   - `20261229000002_book_source_files.sql` — private `book-sources` Storage
     bucket (50 MB limit) at `<user_id>/<book_hash>` with per-user RLS and
     `has_sync_access()` gating for synced source files, plus retention purge
     cleanup for the new bucket.
   - `20261229000003_book_format.sql` — `books.format` constrained to the
     supported document formats and backfilled from `source_file_name`
     (default `pdf`), so other devices hydrate with the right extractor.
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
   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
     -v ON_ERROR_STOP=1 -f supabase/tests/rag.sql
   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
     -v ON_ERROR_STOP=1 -f supabase/tests/kg.sql
   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
     -v ON_ERROR_STOP=1 -f supabase/tests/publications.sql
   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
     -v ON_ERROR_STOP=1 -f supabase/tests/workspaces.sql
   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
     -v ON_ERROR_STOP=1 -f supabase/tests/shared_notes.sql
   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
     -v ON_ERROR_STOP=1 -f supabase/tests/sync_invites.sql
   ```
   `sync_invites.sql` proves the seeded admin, uninvited RLS denial, invite
   add/list/revoke normalization/validation, service-role-only admin RPCs,
   non-admin denial, seed/last-admin protection, admin and invite following
   auth email changes, hosted paid behavior preservation, free invited access,
   and purge skipping invited accounts. `rls.sql` proves self-hosted invited
   sync, hosted free/cancelled/expired/
   grace-expired denial, past-due grace access, paid Sync and trialing Ask
   access, cross-user isolation, storage gating, entitlement-table write
   blocking, and the retention purge. `rag.sql` proves RAG table RLS, Ask
   entitlement gating, disabled-book hiding, cross-user isolation for direct
   reads and `rag_search_chunks`, hybrid vector/keyword ranking, service-role
   quota/rate RPCs, book-deletion/tombstone hooks, account cascade, and the RAG
   retention purge. `kg.sql` proves workspace auto-provision, membership and
   entitlement gating, cross-workspace isolation, lexical+vector+graph+
   community ranking, consent/removal/prune/tombstone behavior, KG quota/rate
   RPC permissions, retention purge, account cascade, and client write
   blocking for the cloud knowledge/Graph RAG tables. `publications.sql`
   proves publication slug/version/storage-prefix constraints, member metadata
   reads vs hosted entitlement gating, client write blocking, secret/attempt
   table isolation, private Storage bucket policy, bcrypt password set/verify
   RPCs plus the 5-failures/15-minute gate rate limit, atomic activation,
   sync dirty triggers across all `synced_*` tables, storage cleanup triggers,
   cascade unpublish, account deletion, and the extended retention purge.
   `workspaces.sql` proves shared workspace kind/role migration, self-host and
   hosted host-active gating, free invited-member reads, invitation lifecycle
   (hashed tokens, expiry, revoke, single use, email binding, caps, rate
   limits), owner-only membership management with last-owner protection,
   host-lapse pause/recovery, profile display names, direct client write
   blocking, and account-deletion cascade. `rooms.sql` proves the Phase 8c
   room schema constraints/snapshot size limits, active-invite uniqueness,
   author exclusivity, highlight/comment/reply rules, read-only member RLS
   (open, non-expired rooms/highlights/comments, host-active), non-member/lapsed
   and anon/guest denial, no direct client writes, expiry/closed exclusion,
   cascade purge, rate-limit/cap helpers, and account deletion. `shared_notes.sql` proves the
   Phase 8b role matrix (owner/editor edit, commenter comment-only, viewer
   read-only, non-member/lapsed-host denial), CRDT append idempotency/paging/
   caps, compaction conflict and no-data-loss, comment threads/anchor
   validation/tombstones/rate limits, RLS cross-workspace isolation,
   direct-write blocking, realtime topic helper and `realtime.messages`
   policy checks when the local realtime schema exists, workspace cascade,
   and account deletion.
5. Turn on hosted mode **only** on the Goosh Cloud project, after functions
   and webhooks are deployed:
   ```sql
   update public.billing_settings set hosted_mode = true where id = true;
   ```
   Verify:
   ```sql
   select id, hosted_mode from public.billing_settings;
   ```
   `hosted_mode` no longer replaces the invite allowlist. Keep it false if you
   want invite/admin-only sync without paid access (the Goosh production
   deployment uses `VITE_GOOSH_HOSTED=false`); flip it when paid Sync/Ask
   entitlements should also grant hosted access. Rolling back to `false` keeps
   the invite/admin allowlist in force.
6. Keep `book-covers`, `book-sources`, and `publication-sites` buckets private.
    RLS on `storage.objects` confines cover and source-file objects to
    `<user_id>/` with the same `has_sync_access()` gate (source files are
    capped at 50 MB and converted to readable chapters on each signed-in
    device); `publication-sites` has a restrictive policy denying all
    `anon`/`authenticated` access (only edge functions with the service role
    read/write published snapshots).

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

- Invited/admin (active row in `sync_invites` matching the account's current
  auth email or `sync_admins` entry) → sync allowed free in both modes,
  regardless of entitlement/status. Admin status is keyed by `user_id` and
  follows email changes; active invites follow invited accounts' email changes.
- Hosted mode only (`hosted_mode = true`): `active`/`trialing` + tier
  `sync`/`ask`, or `past_due` with `grace_until > now()` → sync allowed.
- Hosted `past_due` with expired/null grace, `cancelled`, `expired`, or tier
  `free`, and not invited/admin → sync rows, covers, and source files are hidden
  and writes are refused; `get_my_entitlement()` reports `invite_required: true`.
- Self-hosted (`hosted_mode = false`): only invited/admin accounts have sync;
  everyone else gets the local-first invite-required state. `has_ask_access()`
  is false (hosted tier only); self-host Ask runs through the edge functions
  when `GOOSH_RAG_ALLOW_SELF_HOSTED=true` (see [`rag-ask.md`](rag-ask.md)).
- `has_ask_access()` still requires tier `ask` and hosted mode; it gates every
  RAG table's RLS policy and is re-checked by the RAG edge functions.

Helpers (all `security definer`, `set search_path = public, pg_temp`):

- `public.has_sync_access()` — boolean for the calling user (invited/admin
  allowlist, plus hosted paid entitlement when `hosted_mode = true`); used in
  RLS policies on `books`, `reading_progress`, `highlights`, `user_settings`,
  synced knowledge tables, hosted publications, and `storage.objects` for
  `book-covers` and `book-sources`.
- `public.has_ask_access()` — boolean used by the RAG RLS policies and edge
  functions to gate Ask access.
- `public.get_my_entitlement()` — JSON summary of the caller's own entitlement
  (`hosted`, `tier`, `status`, `sync_enabled`, `invite_required`, `is_admin`,
  `sync_access`, `ask_enabled`, `current_period_end`, `grace_until`,
  `canceled_at`, `has_billing_account`). It never accepts a user id, so callers
  cannot probe others.
- `public.is_sync_admin()` — boolean for the calling user's admin status.
- `public.purge_expired_sync_data(p_retention interval default '30 days')` —
  service-role-only retention job (section 6); it removes sync rows, cover and
  source-file objects, and RAG documents/chunks/usage/rate limits for lapsed
  accounts, but skips invited/admin accounts (they sync free even when a paid
  plan lapses).

RLS on `user_entitlements` lets authenticated users `select` only their own row
and blocks client writes; `billing_settings` is not client-readable. The
service role (edge functions) writes entitlement rows. `sync_invites` and
`sync_admins` have RLS enabled with no authenticated grants; invite management
RPCs are service-role-only, and edge functions authenticate the caller and
re-check admin status before invoking them.

### Goosh Ask (RAG) integration

Goosh Ask is implemented in `20261222000001_rag_ask.sql`, the
`rag-ingest`/`rag-query`/`rag-ask` edge functions, and the web Ask page. The
full API, privacy/data flow, quota, retention, provider setup, and self-host
boundary live in [`rag-ask.md`](rag-ask.md). Operator checklist:

- Authenticate the user's Supabase JWT in every function and re-check the Ask
  entitlement server-side (`user_entitlements` + `has_ask_access()` rules); never
  trust client claims or accept a user id from the body.
- Keep question quota (`rag_usage`, atomic `rag_consume_question`) and rate
  limits (`rag_rate_limits`, `rag_check_rate`) in service-owned tables;
  defaults are 500 grounded questions/month and 20/60/20 per-minute
  ingest/query/ask.
- Create the Ask price IDs in Paddle, set `PADDLE_ASK_CHECKOUT_ENABLED=true`,
  deploy the RAG functions, and set `GOOSH_AI_API_KEY` plus the provider/model
  env vars (see [`rag-ask.md`](rag-ask.md#5-provider-configuration)). Never
  expose provider or service-role keys to the client.
 - The client asks for explicit per-book consent before indexing and never sends
   PDFs; only opted-in chunk text is stored server-side.
 - Deploy `kg-ingest`, `kg-retrieve`, and `kg-ask` alongside the `rag-*`
   functions for cloud knowledge sync + server Graph RAG; set the
   `GOOSH_KG_*` provider/limit placeholders as needed. Sync metadata, note
   content, links, annotations, and collections are separate from per-document
   cloud indexing consent. Details in
   [`cloud-knowledge.md`](cloud-knowledge.md).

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
| `delete-account` | Cancels active subscription, removes cover objects, deletes auth user (sync rows and entitlement cascade); works on self-hosted projects without Paddle rows | Supabase user JWT |
| `profile-update` | Updates the caller's display name in `profiles` | Supabase user JWT |
| `sync-invite-list` | Lists cloud-sync admin emails and active invite allowlist emails | Supabase user JWT; admin checked server-side (403 otherwise) |
| `sync-invite-add` | Normalizes/validates and adds an invite email to the cloud-sync allowlist | Supabase user JWT; admin checked server-side (403 otherwise) |
| `sync-invite-revoke` | Revokes an active invite email (admin/seed emails protected) | Supabase user JWT; admin checked server-side (403 otherwise) |
| `rag-ingest` | Indexes/deletes one opted-in book's chunk text with server-side embeddings and idempotency | Supabase user JWT; Ask entitlement (or self-host flag) |
| `rag-query` | Hybrid pgvector + full-text search returning ranked snippets, anchors, and usage | Supabase user JWT; Ask entitlement (or self-host flag) |
| `rag-ask` | Grounded cited answer over retrieved chunks with monthly quota check/increment | Supabase user JWT; Ask entitlement (or self-host flag) |
 | `pub-publish` / `pub-rebuild` / `pub-update` / `pub-rollback` / `pub-list` / `pub-unpublish` | Hosted publication snapshots, immutable versions/rollback, safe metadata listing, password/visibility edits, member links, and full unpublish purge | Supabase user JWT; hosted Sync/Ask entitlement or self-host; workspace membership enforced server-side |
| `workspace-create` / `workspace-list` / `workspace-detail` / `workspace-members-list` / `workspace-invite-create` / `workspace-invite-list` / `workspace-invite-revoke` / `workspace-invite-accept` / `workspace-member-role` / `workspace-member-remove` / `workspace-update` / `workspace-delete` / `profile-update` | Shared workspaces, roles, expiring single-use invite links, and display names (Phase 8a) | Supabase user JWT; hosted create/manage requires Sync/Ask entitlement (`collab_required`) and host-active; free invited accounts can accept; owner-only management enforced server-side |
| `pub-site` | Public serving of manifest-listed active-version files with strict CSP/security headers, password gate, and signed member-link/cookie access | No Supabase JWT (`--no-verify-jwt`); visibility, HMAC tokens, and password rate limits enforced in handler |
| `kg-ingest` / `kg-retrieve` / `kg-ask` | Workspace Graph RAG indexing/removal, hybrid retrieval, and cited answers | Supabase user JWT; Ask entitlement (or self-host flag) |
| `room-create` / `room-list` / `room-invite-rotate` / `room-invite-revoke` / `room-guest-remove` / `room-close` | Live co-reading room lifecycle, active-room listing, guest link rotation/revocation, guest removal, and close/purge (Phase 8c) | Supabase user JWT (verified in handler); workspace host permission + host Sync/Ask entitlement (self-host true); `room-close` always works for host cleanup even after lapse |
| `room-join` / `room-state` | Join a room by room id (workspace members) or capability invite (guests with display name), and fetch/poll safe room state (Phase 8c) | `verify_jwt = false`: handler resolves Supabase user JWT or signed `X-Room-Guest-Token`/body guest token, then re-checks membership, live `room_guests` row, room open, and host entitlement |
| `room-highlight-create` / `room-highlight-delete` / `room-comment-create` / `room-comment-delete` | Shared highlights and single-level comments with attribution, moderation, caps, and rate limits (Phase 8c) | `verify_jwt = false`: member JWT or HMAC guest session; viewers read-only; all writes service-role via handler |

Phase 8b shared-note co-editing adds **no new edge functions**: the
`shared_*` RPCs are security-definer functions granted to `authenticated` and
`service_role`. Authenticated callers can only act as `auth.uid()` (the actor
guard rejects spoofed ids), and each RPC re-checks membership, role, and
`workspace_host_active()`. Realtime private-channel access is enforced by
policies on `realtime.messages` rather than an edge function. Existing
`workspace-*` functions remain the only shared-workspace metadata endpoints.

Phase 8c live rooms add the `room-*` functions above. Deploy the guest-facing
six (`room-join`, `room-state`, `room-highlight-create`,
`room-highlight-delete`, `room-comment-create`, `room-comment-delete`) with
`verify_jwt = false` (already configured in `supabase/config.toml`); the other
six are host/member-only and validate the Supabase JWT in the handler.
Required function secrets (placeholders in
`supabase/functions/.env.example`; never commit real values):

- `GOOSH_ROOM_TOKEN_SECRET` — HMAC-SHA256 key for guest session tokens; at
  least 32 random bytes.
- `GOOSH_ROOM_CHANNEL_SECRET` — HMAC-SHA256 key deriving the public room
  realtime channel key from the room id; use a different 32+ byte value.
- Optional limits/expiry overrides: `GOOSH_ROOM_MAX_BODY_BYTES`,
  `GOOSH_ROOM_MAX_SNAPSHOT_BYTES`, `GOOSH_ROOM_MAX_BLOCKS`,
  `GOOSH_ROOM_MAX_WORDS`, `GOOSH_ROOM_MAX_GUESTS`,
  `GOOSH_ROOM_MAX_OPEN_PER_HOST`, `GOOSH_ROOM_MAX_HIGHLIGHTS`,
  `GOOSH_ROOM_MAX_COMMENTS`, `GOOSH_ROOM_DEFAULT_TTL_HOURS`,
  `GOOSH_ROOM_MAX_TTL_HOURS`, `GOOSH_ROOM_GUEST_TOKEN_TTL_HOURS`,
  `GOOSH_ROOM_HIGHLIGHT_RATE_LIMIT`, `GOOSH_ROOM_COMMENT_RATE_LIMIT`,
  `GOOSH_ROOM_JOIN_RATE_LIMIT`, `GOOSH_ROOM_STATE_RATE_LIMIT`.

Missing/empty secrets fail closed with `not_configured`. Room realtime uses
**public** Supabase channels with topic `room:<roomId>:<channelKey>` (the key
is returned only after an authorized join/state) and carries only ephemeral
positions, presence, follow state, and change pings — never snapshots,
highlight/comment bodies, or tokens. Shared-note private channel policies and
`can_access_realtime_topic` are unchanged.

Shared logic lives in `supabase/functions/_shared/` (`paddle.ts`,
`supabase_rest.ts`, `handlers.ts`, `rag.ts`, `rag_handlers.ts`, `kg.ts`,
`kg_handlers.ts`, `publish.ts`, `publish_handlers.ts`, `publish_entry.ts`,
`room.ts`, `room_crypto.ts`, `room_snapshot.ts`, `room_rest.ts`,
`room_handlers.ts`, `room_entry.ts`, `sync_invites.ts`,
`sync_invite_handlers.ts`, `sync_invite_entry.ts`) and
is covered by the Vitest mock suites in `apps/web/src/test/billing.test.ts`
(mock Paddle API, signed webhook payloads, checkout/portal/delete flows),
`apps/web/src/test/syncInvites.test.ts` and `accountGateway.test.ts` (mock
admin/non-admin invite handlers, validation, error mapping, password/recovery/
email-change/profile gateway flows), `apps/web/src/test/rag.test.ts` and
`kgFunctions.test.ts` (mock embeddings/chat provider, chunking, ranking,
citations, quota, entitlement gating, provider errors), and
`publishFunctions.test.ts` / `hostedPublish.test.ts` (mock
auth/entitlement/REST/Storage/RPC and client gateway/auto-rebuild; no
production keys or network).

Deploy:
```sh
 supabase functions deploy paddle-webhook --no-verify-jwt
 supabase functions deploy create-checkout customer-portal delete-account
 supabase functions deploy rag-ingest rag-query rag-ask
 supabase functions deploy kg-ingest kg-retrieve kg-ask
 supabase functions deploy pub-publish pub-rebuild pub-update pub-rollback \
   pub-list pub-unpublish pub-member-link
 supabase functions deploy pub-site --no-verify-jwt
 supabase functions deploy workspace-create workspace-list workspace-detail \
   workspace-members-list workspace-invite-create workspace-invite-list \
   workspace-invite-revoke workspace-invite-accept workspace-member-role \
   workspace-member-remove workspace-update workspace-delete profile-update
 supabase functions deploy sync-invite-list sync-invite-add sync-invite-revoke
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
| `PADDLE_ASK_CHECKOUT_ENABLED` | For Ask | Set `true` now that Goosh Ask/RAG is deployed (default `false`) |
| `GOOSH_AI_BASE_URL` (or `OPENAI_BASE_URL`) | For Ask | OpenAI-compatible AI base URL (default `https://api.openai.com/v1`) |
| `GOOSH_AI_API_KEY` (or `OPENAI_API_KEY`) | For Ask | Server-only provider API key |
| `GOOSH_EMBEDDING_MODEL` / `GOOSH_CHAT_MODEL` | No | Provider model ids (defaults `text-embedding-3-small` / `gpt-4o-mini`) |
| `GOOSH_EMBEDDING_DIM` | No | pgvector dimension (default `1536`; must match `rag_chunks.embedding`) |
| `GOOSH_ASK_MONTHLY_QUOTA` | No | Grounded questions per user per UTC month (default `500`) |
| `GOOSH_RAG_ALLOW_SELF_HOSTED` | No | `false` on hosted cloud; `true` only for self-hosted Ask deployments |
| `GOOSH_RAG_*` limits/rate env | No | Size, batch, context, rate, and timeout controls listed in [`rag-ask.md`](rag-ask.md#5-provider-configuration) |
| `GOOSH_PUBLISH_TOKEN_SECRET` | For password/members publishing | HMAC-SHA256 secret signing member links and password-gate cookies; use ≥32 random bytes. Missing/empty fails closed. |
| `GOOSH_PUBLISH_MEMBER_LINK_TTL_SECONDS` / `GOOSH_PUBLISH_GATE_TTL_SECONDS` | No | Member link lifetime (default 24h) and gate cookie lifetime (default 12h). |
| `GOOSH_PUBLISH_GATE_MAX_FAILURES` / `GOOSH_PUBLISH_GATE_WINDOW_SECONDS` | No | Password gate failure limit/window (defaults 5 / 900s). |
 | `GOOSH_PUBLISH_MAX_FILES` / `GOOSH_PUBLISH_MAX_FILE_BYTES` / `GOOSH_PUBLISH_MAX_TOTAL_BYTES` / `GOOSH_PUBLISH_MAX_BODY_BYTES` / `GOOSH_PUBLISH_MAX_VERSIONS` | No | Snapshot/version limits listed in [`publishing.md`](publishing.md#configuration-edge-function-envsecrets). |
| `GOOSH_COLLAB_MAX_BODY_BYTES` / `GOOSH_COLLAB_DEFAULT_INVITE_EXPIRY_HOURS` / `GOOSH_COLLAB_MIN_INVITE_EXPIRY_HOURS` / `GOOSH_COLLAB_MAX_INVITE_EXPIRY_HOURS` | No | Shared-workspace request bound (default 16 KiB) and invite expiry bounds (default 168h / 1h..720h). No new secrets: invite tokens are random and stored only as SHA-256 hashes. |
| `GOOSH_KG_*` models/limits/rates | For Graph RAG | `kg.ts` provider/limit/rate env listed in [`cloud-knowledge.md`](cloud-knowledge.md#configuration-edge-function-envsecrets) |
| `GOOSH_SYNC_INVITE_MAX_BODY_BYTES` | No | Optional request bound for invite admin functions (default 4096 bytes); no new secrets are required for invite management. |

### Client build env (`apps/web`)

| Variable | Hosted value | Notes |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` | Public Supabase URL |
| `VITE_SUPABASE_ANON_KEY` | project anon/publishable key | Protected by RLS; safe for clients |
| `VITE_GOOSH_HOSTED` | `true` | Enables Account & Billing plans/upgrade UI. Leave false/unset for self-hosted builds and invite-only production (invite admin UI is always in Profile for admins). |
| `VITE_GOOSH_ASK_ENABLED` | `false` (unset) | Self-hosted Ask UI opt-in only; hosted Ask follows the account's Ask entitlement. |

The desktop app embeds the same Vite web build, so it can be built with the
same `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` from
`apps/web/.env.local` (or `scripts/build-desktop.sh --env-file
apps/web/.env.local`) without committing secrets. Desktop stores the Supabase
session in the OS keychain.

Never put `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`,
`SUPABASE_SERVICE_ROLE_KEY`, or SMTP credentials in `VITE_*` variables —
Vite embeds them in the client bundle. `scripts/secret-scan.sh` must pass
before shipping.

## 5. Email OTP, password, recovery, and change-email delivery

Goosh keeps the 6-digit email one-time code (`signInWithOtp` + `verifyOtp`)
as the default sign-in and adds optional password sign-in
(`signInWithPassword`), direct recovery-code verification
(`verifyOtp({ type: 'recovery' })`), and change-email confirmation codes
(`verifyOtp({ type: 'email_change' })`). No browser redirect callback is
required for these flows.

1. Create a transactional email account (for example Resend) and verify the
   sending domain (SPF/DKIM).
2. In Supabase **Authentication → Settings → SMTP** enable custom SMTP using
   the provider's SMTP credentials (Resend: host `smtp.resend.com`, port `465`
   or `587`, username `resend`, password = provider API key — stored only in
   Supabase Auth settings/secrets). Set a sender such as
   `Goosh <sign-in@your-domain>`.
3. In **Authentication → Email Templates**, update all three code templates so
   they include `{{ .Token }}`:
   - **Magic Link** — copy
     [`supabase/templates/magic_link.html`](../supabase/templates/magic_link.html);
     subject “Your Goosh sign-in code”.
   - **Reset Password** — copy
     [`supabase/templates/recovery.html`](../supabase/templates/recovery.html);
     subject “Reset your Goosh password”. Signed-out users use “Forgot
     password?” to request a code and set a new password in Goosh.
   - **Change Email Address** — copy
     [`supabase/templates/email_change.html`](../supabase/templates/email_change.html);
     subject “Confirm your new Goosh email”. Goosh handles both single
     confirmation and **Secure email change** (codes to both current and new
     emails, entered one at a time). Leave Secure email change enabled or
     disable it; either flow works.
4. Under **Authentication → Providers → Email**, set **Minimum password
   length** to 8 (Goosh validates 8–72 characters). Secure password change is
   optional; if enabled, users may need to sign in again before changing a
   password.
5. Keep email OTP length 6 and a short expiry; review auth rate limits
   (`email_sent`, `sign_in_sign_ups`, `token_verifications`) for the hosted
   project.
6. In **Authentication → URL Configuration** set the Site URL to the hosted web
   origin and allow-list production origins plus desktop Tauri origins
   (`tauri://localhost`, `http://tauri.localhost`) if used.

## 6. Grace, cancellation, deletion, retention, and export policy

**Invite-required accounts:** uninvited authenticated accounts stay fully
local-first and see an **Invite required** state in Settings → Sync/Profile.
RLS hides sync rows/covers/synced knowledge and refuses writes; local changes
keep saving and become pending for if/when an admin invites that email. An
admin can add/revoke invites under Settings → Profile; invited accounts sync
free regardless of paid plan.

**Lapsed subscription (past_due grace expired, cancelled, paused/expired):**
the app stays fully local-first and usable offline. Hosted sync is paused for
uninvited accounts: RLS hides sync rows and refuses writes, so the device keeps
saving changes locally (they stay pending and push after renewal). Invited/admin
accounts keep syncing free even if a paid entitlement lapses. The client shows
the paused or invite state under Settings → Account & Billing / Sync. No local
feature is restricted.

**Data retention window:** sync rows, cover and source-file objects, and hosted
publication rows/files for lapsed accounts are retained for **30 days** after
grace end / cancellation / expiry, so accidental lapse or resubscribe does not
lose data.
RAG documents/chunks/usage/rate limits and hosted publications for lapsed
accounts are immediately unreadable/unserved (RLS + edge gates) and use the
same 30-day retention window. After that, run the retention purge
(e.g. daily with `pg_cron`, or a scheduled operator job):
```sql
select public.purge_expired_sync_data();          -- default 30 days
-- or: select public.purge_expired_sync_data(interval '14 days');
```
It deletes sync rows, cover and source-file objects, RAG rows, and hosted
publication rows/files for lapsed uninvited accounts past the window, keeps
entitlement/billing history for accounting, leaves auth users intact, and
skips invited/admin accounts (they sync free even when a paid plan lapses). It
is a no-op in self-hosted mode and executable only by `service_role`/owner.

**Voluntary cancellation:** the reader uses `Manage subscription` in Settings
→ Account & Billing (Paddle customer portal). Subscription state is driven by
Paddle webhooks; cancellation at period end keeps sync active through the paid
period and pauses when `subscription.canceled` arrives. Resubscribing from
Account & Billing reuses the stored Paddle customer and reactivates on the
`subscription.activated`/`updated` webhook.

**Account deletion:** Settings → Profile (or Account & Billing on hosted
builds) → Delete account calls the `delete-account` edge function. It:
1. Cancels any non-cancelled Paddle subscription immediately (if Paddle
   cancellation fails, deletion stops and returns an error so a deleted user
   is never left billed).
2. Lists and deletes the user's `book-covers` storage objects.
3. Lists and deletes the user's `book-sources` source-file objects.
4. Lists and deletes `publication-sites` objects for publication rows the user
   created (and owned workspace prefixes).
5. Deletes the auth user; `ON DELETE CASCADE` removes `books`,
   `reading_progress`, `highlights`, `user_settings`, `rag_documents`,
   `rag_chunks`, `rag_usage`, `rag_rate_limits`, publications/versions/
   secrets/attempts, and the entitlement row. Storage cleanup triggers also
   remove publication object rows on publication/version cascade.

Local device data is not deleted by account deletion; the reader can remove it
from Settings → Data. Operator fallback if the function is unavailable:
1. Cancel the subscription in Paddle for the customer (`ctm_...`).
2. Delete the auth user in Supabase **Authentication → Users** (or
   `select` the id and `delete from auth.users where id = '<uuid>';`), which
   cascades sync rows and entitlement.
3. Remove storage objects under `<user_id>/` in the `book-covers` and
   `book-sources` buckets and all objects under deleted publication prefixes in
   `publication-sites` via the dashboard/Storage API or SQL.
4. Confirm no rows remain in `books`, `reading_progress`, `highlights`,
   `user_settings`, `user_entitlements`, `rag_documents`, `rag_chunks`,
   `rag_usage`, `rag_rate_limits`, `publications`, `publication_versions`,
   `publication_secrets`, `publication_access_attempts`, and
   `storage.objects`.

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

Settings now shows **Sync & Account** (email-code or password sign-in,
forgot-password code flow, cloud-sync access/invite-required state, sync
status), **Profile** (display name, change email with confirmation codes,
set/change/reset password, sign out, delete account with confirmation, and the
admin-only cloud-sync invite panel when the signed-in account is an admin), and
(on hosted builds) **Account & Billing** (current plan/status, Goosh Sync and
Goosh Ask monthly/annual upgrade buttons, Manage subscription portal, Export
data, Sign out, Delete account, and the free local/self-host statement). A
sidebar/command-palette **Ask** entry
opens library search, cited answers with reader deep links, quota usage, and
per-book opt-in indexing; accounts without Ask see an upgrade prompt. Upgrade
UI appears only when both Supabase is configured and `VITE_GOOSH_HOSTED=true`.

Flutter/Android is frozen and out of current scope; supported browser and
desktop clients enforce hosted access through the same Supabase RLS and
entitlement checks.

## 8. Security review notes

- **Secrets location:** Paddle API key, webhook secret, Supabase service-role
  key, and the AI provider key exist only in edge function secrets/auth
  settings. Client builds contain only the Supabase URL, anon/publishable key,
  hosted flag, and self-host Ask flag. `supabase/functions/.env` and
  `apps/web/.env.local` are git-ignored.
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
  Existing sync tables, synced knowledge tables, hosted publications, and
  storage policies use `has_sync_access()` while preserving owner isolation.
- **Invite-only sync isolation:** `sync_invites` and `sync_admins` have RLS
  enabled with no `anon`/`authenticated` grants. Invite list/add/revoke RPCs
  are revoked from clients and granted only to `service_role`; each RPC
  re-checks admin status for `p_actor_id`, and `sync-invite-*` handlers
  authenticate the user JWT first. Admin status is keyed by `user_id` and
  survives auth email changes; active invites follow invited emails; the
  seeded admin invite cannot be revoked/deleted (`admin_protected` /
  `last_sync_admin`). Open registration stays possible because sync is gated
  by the allowlist, not by signup.
- **Privilege hygiene:** helper functions are `security definer` with pinned
  `set search_path = public, pg_temp`; execute is revoked from `public`/`anon`;
  `purge_expired_sync_data` is revoked from authenticated clients. Paddle
  customer/transaction writes happen only through edge functions using the
  service role; webhook upserts are idempotent on `user_id`.
- **RAG isolation:** every RAG table has RLS; clients have select-only grants on
  `rag_documents`/`rag_chunks`/`rag_usage` (own rows + `has_ask_access()` +
  enabled document) and no grants on `rag_rate_limits`. Writes happen only via
  service-role edge functions after JWT verification and Ask entitlement
  checks. `rag-ingest` validates chunk count/size/body limits, requires
  `consent: true`, and embeds before mutating existing chunks. Provider and
  service-role keys never reach the client; `rag.sql` and `rag.test.ts` cover
  cross-user isolation, entitlement loss, quota/rate limits, provider errors,
  and deletion/retention.
- **No secret leakage in errors/logs:** handlers return generic error codes
  (`billing_provider_error`, `storage_error`, etc.) without echoing keys or
  raw payloads. Authorization headers and tokens are never logged.
- **Hosted-mode checklist:** confirm
  `select hosted_mode from public.billing_settings;` is `true` in production,
  the `paddle-webhook` function is deployed with `--no-verify-jwt`, the webhook
  secret matches, and the RLS tests passed on the same migrations.
- **Hosted publishing isolation:** `publications`/`publication_versions` are
   member-select + `has_sync_access()` only; writes happen solely through
   service-role edge functions after JWT/workspace/entitlement checks.
   `publication_secrets` (bcrypt hashes) and `publication_access_attempts`
   have RLS with no client policies and no client grants. The
   `publication-sites` bucket is private with a restrictive
   `storage.objects` policy; `pub-site` serves only manifest-listed
   active-version files with strict CSP/security headers, rejects traversal
   and other versions, and gates password/members content with signed
   HttpOnly cookies/member links and hashed client-key rate limits. Unpublish
   and account deletion purge all version files/rows; `publications.sql`,
   `publishFunctions.test.ts`, and `publishHostedUi.test.tsx` cover the
   boundary. See [`publishing.md`](publishing.md).
 - **Shared workspace isolation:** `workspace_invitations` has RLS with no
   client policies and no client grants; raw 256-bit tokens are returned once
   by `workspace-invite-create` and stored only as SHA-256 hex hashes. Member
   lists never include emails; profiles are fetched server-side only for the
   caller's workspace members. Direct client writes to memberships, invites,
   shared workspace metadata, and other users' profiles are blocked; all
   membership/role/invite mutations run through service-role RPCs that
   re-check ownership, host-active entitlement, caps, rate limits, and
   last-owner protection. Hosted shared workspaces pause for everyone when
   the host's entitlement lapses (personal workspaces and local libraries are
   unaffected); self-host parity is free. See
   [`collaboration.md`](collaboration.md).
 - **Room isolation (Phase 8c):** `reading_rooms`, `room_invites`,
   `room_guests`, `room_highlights`, `room_comments`, and `room_rate_limits`
   have RLS enabled. Only authenticated workspace members can `select` open,
   non-expired rooms and non-deleted highlights/comments while the host is
   active; there are no client insert/update/delete policies and no grants on
   invites/guests. Guests and anon have zero direct table access: every guest
   and write path runs through the service-role `room-*` handlers, which
   verify HMAC guest tokens against live guest rows, check membership/roles,
   enforce caps/rate limits, and purge expired or closed rooms. Snapshots are
   text-only and purged with the room row (`on delete cascade`). Required
   secrets are server-side only; no token or secret is logged or stored raw.
 - **Shared note isolation (Phase 8b):** `shared_notes`,
   `shared_note_updates`, and `shared_note_comments` are select-only for
   `authenticated` members while the host is active (live rows only); all
   mutations use the atomic RPCs with `p_actor_id` self-validation. Realtime
   topic helper `can_access_realtime_topic` and the `realtime.messages`
   select/insert policies restrict private channels to exact
   `workspace:<uuid>:note:<uuid>` topics for members of active shared
   workspaces and live notes, denying anon, non-members, cross-workspace
   topics, and lapsed hosts. The table is owned by `supabase_realtime_admin`;
   the migration does not run `alter table realtime.messages` (RLS is already
   enabled and `supautils` delegates policy management), and skips the policy
   block with a notice if the realtime schema is absent. Shared note content
   stays in shared tables/local shared caches: it is never written to
   personal `documents`, backups, personal sync payloads, or hosted
   publishing; static export includes only explicitly selected shared notes
   in isolated pages. Client cleanup purges cached shared notes, pending
   updates, Yjs IndexedDB databases, and search entries on sign-out, workspace
   list refresh, removed membership, host lapse, or note deletion. See
   [`collaboration.md`](collaboration.md).
 - **Open-source boundary:** no paid-plan code gates local reading, PDF import,
   OCR, TTS BYO keys, exports, or self-hosted sync. Static site export stays
   free; hosted publishing is free on self-hosted backends and included with
   hosted Sync/Ask without a new billing tier. Shared workspaces are included
   with hosted Sync/Ask and free on self-hosted backends; there is no new
   pricing tier. The AGPL license text and source distribution obligations are
   unchanged.

### Local verification commands

```sh
# SQL/RLS + entitlement tests (Docker + Supabase CLI)
supabase start
supabase db reset --no-seed
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rag.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/kg.sql
 psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
   -v ON_ERROR_STOP=1 -f supabase/tests/publications.sql
 psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
   -v ON_ERROR_STOP=1 -f supabase/tests/workspaces.sql
 psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
   -v ON_ERROR_STOP=1 -f supabase/tests/sync_invites.sql

# Mock Paddle billing, RAG provider, KG, publishing, workspace, and sync-invite handler tests (no production keys)
pnpm install --frozen-lockfile
pnpm -C apps/web test

# Client checks and secret scan
pnpm -C apps/web typecheck
pnpm -C apps/web build
scripts/secret-scan.sh
```
