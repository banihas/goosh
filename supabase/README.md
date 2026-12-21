# Supabase (optional Goosh sync backend)

This directory holds the optional cloud-sync schema for Goosh:

- `migrations/20261219000001_pagevoice_sync.sql` — syncable tables (`books`,
  `reading_progress`, `highlights`, `user_settings`), row-level security
  policies, and the private `book-covers` storage bucket scoped per user.
- `tests/rls.sql` — RLS verification script for local/self-hosted databases.
- `templates/magic_link.html` — email OTP template containing `{{ .Token }}`.
- `config.jsonc` — local Supabase CLI configuration (keeps the historical
  local `project_id: pagevoice` so local volumes stay stable).

Quick start (Docker + Supabase CLI):

```sh
supabase start
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
supabase status
```

For hosted projects, email OTP/redirect setup, build-time env vars, and
security notes, see [`docs/self-hosting.md`](../docs/self-hosting.md).

Commit migrations and config; never commit local CLI state (`.temp/`,
`.branches/`) or files with secrets such as `functions/.env` or the
`service_role` key. Supabase is an open-source Postgres platform:
<https://supabase.com/docs/guides/local-development>.
