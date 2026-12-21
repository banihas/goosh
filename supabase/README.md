# Supabase (optional Goosh sync backend)

This directory holds the optional cloud-sync schema for Goosh. Self-hosted
sync is free and needs no billing configuration; the paid Goosh hosted cloud
service runs the same migrations with `billing_settings.hosted_mode = true`.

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
- `functions/` — Supabase Edge Functions for hosted billing and Goosh Ask:
  `paddle-webhook` (signature-verified Paddle subscription events),
  `create-checkout`, `customer-portal`, `delete-account`, `rag-ingest`,
  `rag-query`, `rag-ask`, plus shared modules in `_shared/` (`rag.ts`,
  `rag_handlers.ts`). `functions/.env.example` lists placeholder billing and
  AI-provider env vars; real keys are never committed.
- `tests/rls.sql` — RLS and entitlement verification script for local
  self-hosted and hosted modes (free, paid Sync, trialing Ask, past-due grace,
  grace-expired, cancelled, expired, cross-user isolation, storage gating,
  client write blocking, retention purge).
- `tests/rag.sql` — RAG RLS/entitlement/isolation/ranking/quota/rate-limit/
  deletion/purge verification script (runs after `db reset --no-seed`; rolls
  back).
- `templates/magic_link.html` — email OTP template containing `{{ .Token }}`.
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
supabase status
```

For open-source self-hosting, email OTP/redirect setup, build-time env vars,
and security notes, see [`docs/self-hosting.md`](../docs/self-hosting.md).
For the paid hosted service (Supabase Pro, Paddle products/webhooks/env,
Resend/SMTP OTP, deploying edge functions, grace/cancellation/deletion policy,
and the security review), see
[`docs/hosted-cloud.md`](../docs/hosted-cloud.md).

Goosh Ask (RAG) has its own API/operator guide in
[`docs/rag-ask.md`](../docs/rag-ask.md): plans/quota, privacy/data flow,
provider env, ingestion lifecycle, deletion/retention, self-hosting, and the
edge-function API boundary.

Mock billing and RAG-provider tests run without production keys:
`pnpm install --frozen-lockfile && pnpm -C apps/web test`
(`apps/web/src/test/billing.test.ts`, `apps/web/src/test/rag.test.ts`).

Commit migrations and config; never commit local CLI state (`.temp/`,
`.branches/`) or files with secrets such as `functions/.env`, Paddle keys, or
the `service_role` key. Supabase is an open-source Postgres platform:
<https://supabase.com/docs/guides/local-development>.
