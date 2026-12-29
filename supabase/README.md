# Supabase (optional Goosh sync backend)

This directory holds the optional cloud-sync schema for Goosh. Self-hosted
sync is free and never requires billing, and cloud sync is invite-only: only
invited/admin accounts sync (the migration seeds `nodeautomate@gmail.com` as
the bootstrap admin). The paid Goosh hosted cloud service runs the same
migrations with `billing_settings.hosted_mode = true`, preserving paid
Sync/Ask access alongside the invite allowlist.

- `migrations/20261219000001_pagevoice_sync.sql` — syncable tables (`books`,
  `reading_progress`, `highlights`, `user_settings`), row-level security
  policies, and the private `book-covers` storage bucket scoped per user.
- `migrations/20261221000001_hosted_cloud_entitlements.sql` — hosted-cloud
  entitlement tables (`billing_settings`, `user_entitlements`),
  effective-entitlement helpers (`has_sync_access()`, `has_ask_access()`,
  `get_my_entitlement()`), entitlement-gated policies on sync tables/covers,
  and the 30-day lapsed-account purge function. Default `hosted_mode = false`
  keeps self-hosted sync free and open.
- `migrations/20261222000001_rag_ask.sql` — Goosh Ask (RAG): enables pgvector
  and creates `rag_documents`, `rag_chunks`, `rag_usage`, `rag_rate_limits`
  with RLS, hybrid `rag_search_chunks`, service-role quota/rate RPCs, book
  deletion/tombstone cleanup triggers, and extends the retention purge to RAG
  rows.
- `migrations/20261224000001_cloud_knowledge_workspaces.sql` — personal
  `workspaces`/`workspace_members` auto-provisioned per auth user plus
  workspace-scoped knowledge sync tables (`synced_documents`, `synced_links`,
  `synced_annotations`, `synced_collections`,
  `synced_collection_documents`, `synced_index_meta`), RLS, and
  `ensure_personal_workspace()`.
- `migrations/20261224000002_kg_graph_rag.sql` — server Graph RAG schema
  (`kg_documents`, `kg_chunks` with tsvector + pgvector, entities/relations/
  mentions/evidence, communities/members, index meta, usage, rate limits),
  hybrid/community retrieval RPCs, service-role quota/rate/prune/remove RPCs,
  deletion/tombstone cleanup triggers, and extended retention purge. See
  [`docs/cloud-knowledge.md`](../docs/cloud-knowledge.md).
- `migrations/20261225000001_hosted_publishing.sql` — hosted web publishing:
  `publications`, immutable `publication_versions`, service-role-only
  `publication_secrets` (bcrypt) and `publication_access_attempts`, private
  `publication-sites` Storage bucket with restrictive policy, `pub_*` RPCs,
  sync dirty triggers, storage cleanup triggers, and extended retention purge.
  See [`docs/publishing.md`](../docs/publishing.md).
- `migrations/20261226000001_shared_workspaces.sql` — Phase 8a shared
  workspaces: `workspaces.kind`/`created_by` + one-personal-per-owner index,
  role expansion (`owner`/`editor`/`commenter`/`viewer`),
  `workspace_invitations` (SHA-256 token hashes only, no client policies),
  `profiles` display names, collab rate limits, `has_collab_access()` /
  `workspace_host_active()` helpers, service-role atomic workspace RPCs, and
  tightened RLS. See [`docs/collaboration.md`](../docs/collaboration.md).
- `migrations/20261229000001_cloud_sync_invites.sql` — invite-only cloud
  sync: `sync_invites` allowlist (`is_admin` seed row for
  `nodeautomate@gmail.com`), `sync_admins` (keyed by `user_id` so admin access
  survives email changes), auth email-change/admin-promotion trigger,
  `has_sync_access()` invite gating (invited/admin free; hosted paid Sync/Ask
  behavior preserved; self-hosted invite-only), `get_my_entitlement()` sync
  access fields (`invite_required`, `is_admin`, `sync_access`), service-role
  invite-management RPCs (`sync_admin_list`, `sync_admin_add_invite`,
  `sync_admin_revoke_invite`), last-admin/seed protection, and purge skipping
  invited/admin accounts. See [`docs/self-hosting.md`](../docs/self-hosting.md)
  and [`docs/hosted-cloud.md`](../docs/hosted-cloud.md).
- `migrations/20261229000002_book_source_files.sql` — private per-user
  `book-sources` Storage bucket (50 MB limit) at `<user_id>/<book_hash>` for
  synced non-Markdown source files, with the same `auth.uid()` folder
  isolation and `has_sync_access()` gating as `book-covers`, plus retention
  purge cleanup for the new bucket.
- `migrations/20261229000003_book_format.sql` — `books.format` document format
  column constrained to the supported formats, backfilled from
  `source_file_name` (legacy rows default to `pdf`).
- `functions/` — Supabase Edge Functions for hosted billing, Goosh Ask, Cloud
  Graph RAG, hosted publishing, and shared workspaces: `paddle-webhook`
  (signature-verified Paddle subscription events), `create-checkout`,
  `customer-portal`, `delete-account`, `rag-ingest`, `rag-query`, `rag-ask`,
  `kg-ingest`, `kg-retrieve`, `kg-ask`, `pub-publish`, `pub-rebuild`,
  `pub-update`, `pub-rollback`, `pub-list`, `pub-unpublish`, `pub-member-link`,
  public `pub-site` (deployed with `--no-verify-jwt`), and the Phase 8a
  `workspace-create`, `workspace-list`, `workspace-detail`,
  `workspace-members-list`, `workspace-invite-create`, `workspace-invite-list`,
  `workspace-invite-revoke`, `workspace-invite-accept`,
  `workspace-member-role`, `workspace-member-remove`, `workspace-update`,
  `workspace-delete`, and `profile-update` functions, plus the invite-only
  cloud sync admin functions `sync-invite-list`, `sync-invite-add`, and
  `sync-invite-revoke` (shared modules `sync_invites.ts`,
  `sync_invite_handlers.ts`, `sync_invite_entry.ts`), and shared modules in
  `_shared/` (`rag.ts`, `rag_handlers.ts`, `kg.ts`, `kg_handlers.ts`,
  `publish.ts`, `publish_handlers.ts`, `publish_entry.ts`, `workspace.ts`,
  `workspace_handlers.ts`, `workspace_entry.ts`). `functions/.env.example`
  lists placeholder billing, AI-provider, `GOOSH_PUBLISH_*`, and
  `GOOSH_COLLAB_*` env vars; real keys are never committed.
- `tests/rls.sql` — RLS and entitlement verification script for local
  self-hosted and hosted modes (free, paid Sync, trialing Ask, past-due grace,
  grace-expired, cancelled, expired, cross-user isolation, storage gating,
  client write blocking, retention purge).
- `tests/rag.sql` — RAG RLS/entitlement/isolation/ranking/quota/rate-limit/
  deletion/purge verification script (runs after `db reset --no-seed`; rolls
  back).
- `tests/kg.sql` — workspace auto-provision, membership/entitlement gating,
  cross-workspace isolation, hybrid lexical+vector+graph+community ranking,
  consent/removal/prune/tombstone cleanup, quota/rate RPC permissions,
  retention purge, account cascade, and client write-blocking verification
  (runs after `db reset --no-seed`; rolls back).
 - `tests/publications.sql` — publication/slug/version constraints, self-host
   and hosted entitlement metadata RLS, cross-workspace isolation, client write
   and secrets/attempts blocking, private bucket policy, password hash/verify +
   5-failures/15-min rate-limit RPCs, atomic activation, sync dirty triggers,
   storage cleanup/cascade, retention purge, and account deletion verification
   (runs after `db reset --no-seed`; rolls back).
- `tests/workspaces.sql` — shared workspace kind/role migration, self-host
   and hosted host-active entitlement matrix, free invited-member reads vs
   non-member isolation, direct client write blocking, invitation hash/single-
   use/expiry/email/cap/rate lifecycle, owner-only role/remove/rename/delete,
   last-owner and primary-owner rules, profiles, host-lapse pause/recovery, and
   account-deletion cascade (runs after `db reset --no-seed`; rolls back).
- `tests/sync_invites.sql` — invite-only sync allowlist/admin verification:
  seeded admin, uninvited RLS denial across sync tables/covers/synced notes,
  invite add/revoke/normalization/validation, service-role-only admin RPCs,
  non-admin denial, seed/last-admin protection, admin and invite following
  auth email changes, hosted paid behavior preservation, free invited access,
  and purge skipping invited accounts (runs after `db reset --no-seed`; rolls
  back).
- `templates/magic_link.html` — email OTP sign-in template containing
  `{{ .Token }}`.
- `templates/recovery.html` — password-reset recovery code template containing
  `{{ .Token }}` (verify in the app; no redirect callback needed).
- `templates/email_change.html` — change-email confirmation code template
  containing `{{ .Token }}` (works with single or double confirmation).
- `config.jsonc` — local Supabase CLI configuration (keeps the historical
  local `project_id: pagevoice` so local volumes stay stable).

Quick start (Docker + Supabase CLI):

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
 supabase status
```

For open-source self-hosting, invite-only sync/admin bootstrap, email
OTP/password/recovery/email-change setup, build-time env vars for browser and
desktop, and security notes, see [`docs/self-hosting.md`](../docs/self-hosting.md).
For the paid hosted service (Supabase Pro, Paddle products/webhooks/env,
Resend/SMTP OTP, deploying edge functions, grace/cancellation/deletion policy,
and the security review), see
[`docs/hosted-cloud.md`](../docs/hosted-cloud.md).

Goosh Ask (RAG) has its own API/operator guide in
[`docs/rag-ask.md`](../docs/rag-ask.md): plans/quota, privacy/data flow,
provider env, ingestion lifecycle, deletion/retention, self-hosting, and the
edge-function API boundary. Cloud knowledge sync + server Graph RAG (workspaces,
synced notes/links/annotations, `kg_*` schema/RPCs/functions, consent UI and
 self-host parity) is documented in
[`docs/cloud-knowledge.md`](../docs/cloud-knowledge.md). Shared workspaces,
roles, invite links, and member management (Phase 8a) are documented in
[`docs/collaboration.md`](../docs/collaboration.md).

Mock billing and RAG-provider tests run without production keys:
`pnpm install --frozen-lockfile && pnpm -C apps/web test`
(`apps/web/src/test/billing.test.ts`, `apps/web/src/test/rag.test.ts`).

Commit migrations and config; never commit local CLI state (`.temp/`,
`.branches/`) or files with secrets such as `functions/.env`, Paddle keys, or
the `service_role` key. Supabase is an open-source Postgres platform:
<https://supabase.com/docs/guides/local-development>.
