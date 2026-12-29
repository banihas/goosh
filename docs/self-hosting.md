# Self-hosting Goosh

Goosh is local-first and works with no backend. Self-hosting is only needed if
you want the optional cloud sync (account metadata, reading progress, text
highlights, cover thumbnails, non-Markdown source files, and syncable
preferences across devices). Markdown notes and non-Markdown source files
(PDF, EPUB, DOCX, HTML, text, image; up to 50 MB) sync between signed-in
devices through private per-user storage under RLS; extracted text, derived
indexes, bookmarks, collections, the reading queue, listening positions, OCR
caches, and API keys stay on the device. Cloud sync is invite-only: only
invited/admin accounts sync, invited accounts sync free, and uninvited
accounts keep working locally.

This guide covers **free self-hosting**:

1. Hosting the static web/PWA build
2. Running the optional Supabase sync backend (local or hosted)
3. Configuring email OTP, password, recovery, change email, and redirect URLs
4. Required build-time env vars for browser and desktop
5. Bring-your-own-key TTS providers
6. Privacy and security notes
7. Optional Goosh Ask (RAG) backend

Self-hosted Supabase sync is free and never requires billing. The separate paid
Goosh hosted cloud service (Goosh Sync and Goosh Ask, billed through Paddle)
runs the same schema with entitlements enabled; its operator guide is
[`docs/hosted-cloud.md`](hosted-cloud.md). The open-source default in
`supabase/` keeps hosted billing disabled (`billing_settings.hosted_mode =
false`), so applying all three migrations to your own Supabase project does not
require Paddle or a paid plan. Keep `VITE_GOOSH_HOSTED` unset/false for
self-hosted builds so the hosted Account & Billing plans stay hidden.
Self-hosters can optionally run the same Goosh Ask RAG functions with their own
AI provider key (section 7).

The repository is licensed under `AGPL-3.0-only`; see the
[License section](../README.md#license). Running your own unmodified copy is
free. If you modify Goosh and make it available to users over a network, you
must offer those users the corresponding modified source under the AGPL.

## 1. Host the web app (static)

Prebuilt static bundles are attached to each GitHub Release as
`Goosh-web.zip` (`https://github.com/banihas/goosh/releases/latest/download/Goosh-web.zip`);
extract it and serve the files over HTTPS. The release workflow builds it from
`apps/web/dist` with no hosted/Supabase/Ask `VITE_*` flags baked in and packages
it deterministically with `scripts/package-web-bundle.py`. Browser/PWA clients do
not self-update from GitHub Releases; they pick up a new build when you redeploy
over HTTPS (subject to service-worker caching). To build from source instead:

```sh
pnpm install --frozen-lockfile
pnpm -C apps/web build
# serve apps/web/dist over HTTPS
```

`apps/web/dist` contains the PWA shell, bundled fonts/icons/OCR/PDF.js assets,
and a service worker. Serve it over HTTPS so the service worker, clipboard,
and WebCrypto-backed key storage work. Configure an SPA fallback to
`index.html` for non-file routes (`/library`, `/reader/...`, `/import`,
`/settings`). The app uses hash-free client routing via React Router.

- **No backend:** leave `VITE_SUPABASE_*` unset. Settings → Sync shows that
  sync isn't configured; everything else works offline.
- **With sync:** set the two `VITE_*` variables below before
  `pnpm -C apps/web build`, then deploy the resulting `dist/`.

Example nginx location:

```nginx
location / {
  try_files $uri $uri/ /index.html;
}
```

Serve all assets from the same origin. The CSP/service worker precache expects
local assets; Goosh does not load fonts or brand assets from a CDN.

### Desktop app builds

The Tauri desktop app embeds the same `apps/web` build. Set the env vars in
`apps/web/.env.local` (or export them in the build shell) before building:

```sh
pnpm install --frozen-lockfile
pnpm -C apps/desktop tauri build
```

Vite bakes the values into the frontend bundle at build time. Build-time
configuration is not a secret if it only contains the Supabase URL and
anon/publishable key, but still keep `.env.local` out of Git (`*.local` is
ignored). See [`apps/desktop/README.md`](../apps/desktop/README.md) for macOS
and Windows prerequisites.

## 2. Optional Supabase sync backend

The schema, row-level security (RLS) policies, and private cover bucket live in
[`supabase/migrations/20261219000001_pagevoice_sync.sql`](../supabase/migrations/20261219000001_pagevoice_sync.sql),
the hosted-cloud entitlement tables/helpers live in
[`supabase/migrations/20261221000001_hosted_cloud_entitlements.sql`](../supabase/migrations/20261221000001_hosted_cloud_entitlements.sql),
and the optional Goosh Ask RAG schema (pgvector) lives in
[`supabase/migrations/20261222000001_rag_ask.sql`](../supabase/migrations/20261222000001_rag_ask.sql).
Cloud knowledge sync + Graph RAG schema lives in
[`20261224000001_cloud_knowledge_workspaces.sql`](../supabase/migrations/20261224000001_cloud_knowledge_workspaces.sql)
and
[`20261224000002_kg_graph_rag.sql`](../supabase/migrations/20261224000002_kg_graph_rag.sql);
see [`cloud-knowledge.md`](cloud-knowledge.md).
The invite allowlist and admin concept live in
[`20261229000001_cloud_sync_invites.sql`](../supabase/migrations/20261229000001_cloud_sync_invites.sql).
Cloud sync is invite-only in every deployment: only accounts matching an
active email in `public.sync_invites` or listed in `public.sync_admins` can
read or write sync rows. The migration seeds `nodeautomate@gmail.com` as the
bootstrap admin and the only initially allowed account. Invited/admin accounts
sync free in both self-hosted and hosted modes. In self-hosted mode
(`hosted_mode = false`, the default) there is no paid path: everyone else
stays local and sees an **Invite required** state. In hosted mode
(`hosted_mode = true`) the existing paid Sync/Ask entitlement path is preserved
in addition to invites. Syncable tables are:

- `public.books` — book metadata keyed by `(user_id, book_hash)`
- `public.reading_progress` — reading position
- `public.highlights` — text highlights
- `public.user_settings` — reader and TTS preferences JSON (`tts_json` never
  contains API keys)
- Storage bucket `book-covers` (private) at `<user_id>/<book_hash>.jpg`
- Storage bucket `book-sources` (private) at `<user_id>/<book_hash>` — original
  non-Markdown source files (PDF, EPUB, DOCX, HTML, text, image; 50 MB bucket
  limit) so another signed-in device can download and extract the same book

Each table and bucket folder is restricted to `auth.uid()` and gated by
`public.has_sync_access()` (invited/admin allowlist, plus hosted paid
entitlements when `hosted_mode = true`); anonymous access is revoked. The
`book-sources` bucket has the same `<user_id>/` folder isolation and sync-access
gating as `book-covers`, so source files are never shared across users or
served publicly. The migration filename retains its historical `pagevoice` name
for migration-history stability.

### Bootstrap your own admin/invite

The seeded admin email is the Goosh hosted deployment's captain account. For
your own self-hosted project, add your own invite before/after signing in and
promote your account to admin so Settings → Profile shows the invite panel:

```sql
insert into public.sync_invites (email) values ('you@example.com')
on conflict (email) do update set revoked_at = null, updated_at = now();
insert into public.sync_admins (user_id, email)
select id, lower(email) from auth.users where lower(email) = 'you@example.com'
on conflict (user_id) do update set email = excluded.email;
```

You can also sign in as the seeded admin if that mailbox belongs to you and
manage invites from Settings → Profile. Admin add/list/revoke actions call the
service-role-only `sync_admin_*` RPCs through the `sync-invite-list`,
`sync-invite-add`, and `sync-invite-revoke` edge functions; clients have no
direct grants on `sync_invites` or `sync_admins`.

### Local development (Docker + Supabase CLI)

```sh
supabase start                         # applies supabase/migrations to local stack
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rag.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/kg.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/sync_invites.sql
supabase status                        # prints API URL and anon/publishable key
```

Local auth emails (sign-in codes, password recovery, and email-change
confirmations) are captured by Mailpit at `http://127.0.0.1:54324`. Set
`apps/web/.env.local`:

```dotenv
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=<local anon/publishable key from `supabase status`>
```

The local templates in `supabase/config.jsonc` send the 6-digit code
(`{{ .Token }}`) for sign-in, password recovery, and email change.

### Hosted Supabase project

1. Create a project at <https://supabase.com/dashboard> and note the project
   ref, API URL, and **anon/publishable** key from **Project Settings → API**.
2. Install the Supabase CLI and authenticate:
   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   ```
3. Apply the migrations in order (`pagevoice_sync`, `hosted_cloud_entitlements`,
   `rag_ask`, `cloud_knowledge_workspaces`, `kg_graph_rag`, and later
   migrations including `cloud_sync_invites`, `book_source_files`, and
   `book_format`):
   ```sh
   supabase db push
   ```
   Alternatively paste all migration files into the dashboard SQL editor
   (or run them with `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f ...`). Leave
   `public.billing_settings.hosted_mode = false` for self-hosted mode; cloud
   sync is still invite-only through `sync_invites`/`sync_admins` (see
   "Bootstrap your own admin/invite" above). pgvector is enabled by the
   `rag_ask` migration; runtime AI provider keys are edge-function secrets only
   (section 7).
4. Confirm the migration created the tables, RLS policies, and private
   `book-covers` and `book-sources` buckets. Run the RLS verification against
   the project only if you have direct database access:
   ```sh
   psql "postgresql://postgres.<ref>:<db-password>@<host>:5432/postgres" \
     -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
   ```
5. Deploy the edge functions needed by your build (`delete-account`,
   `profile-update`, and the admin invite functions `sync-invite-list`,
   `sync-invite-add`, `sync-invite-revoke`), then configure email templates,
   password auth, and redirect URLs (next section).
6. Configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for your client
   build (section 4).

The legacy migration file lives in `supabase/migrations/` and is not renamed
automatically if you deploy changes; always add new migrations rather than
editing applied ones.

## 3. Email OTP, password, recovery, change email, and redirect URLs

Goosh keeps **email one-time codes** (`signInWithOtp` + `verifyOtp` with the
emailed 6-digit code) as the primary/default sign-in and adds optional
**password sign-in** (`signInWithPassword`) alongside it. Recovery and
change-email flows also use emailed one-time codes verified directly in Goosh,
not browser redirects.

1. In **Authentication → Providers**, enable the **Email** provider. Password
   sign-in uses the same Email provider. Set **Minimum password length** to 8
   (Goosh validates 8–72 characters). Leave **Secure password change**
   disabled unless you want the reauthentication-nonce flow; otherwise expect
   users to sign in again before changing a password.
2. In **Authentication → Email Templates**, edit all three code templates so
   they include `{{ .Token }}`. The default link-only templates do not work
   with Goosh's in-app code entry:
   - **Magic Link** — subject “Your Goosh sign-in code”; copy
     [`supabase/templates/magic_link.html`](../supabase/templates/magic_link.html).
   - **Reset Password** — subject “Reset your Goosh password”; copy
     [`supabase/templates/recovery.html`](../supabase/templates/recovery.html).
     Signed-out users request a code with “Forgot password?”, verify it with
     `verifyOtp({ type: 'recovery' })`, and then set a new password.
   - **Change Email Address** — subject “Confirm your new Goosh email”; copy
     [`supabase/templates/email_change.html`](../supabase/templates/email_change.html).
     Goosh supports both single confirmation and **Secure email change**
     (confirm codes sent to the current and new email, one at a time); if you
     disable Secure email change only the new email code is needed.

   The Magic Link template is:

   ```html
   <h2>Your Goosh sign-in code</h2>
   <p>Enter this one-time code in Goosh Settings → Sync &amp; Account:</p>
   <p style="font-size: 24px; font-weight: 700; letter-spacing: 4px;">{{ .Token }}</p>
   ```

3. Configure a production **SMTP provider** under **Authentication → Settings
   → SMTP** (local Mailpit is for development only). Set a sender address you
   control and review the email rate limit.
4. In **Authentication → URL Configuration**:
   - Set **Site URL** to your canonical HTTPS web origin (for example
     `https://goosh.example.com`).
   - Add every origin you use to **Redirect URLs**: local development
     (`http://localhost:5173`, `http://127.0.0.1:5173`) and production origins.
     The desktop app loads the bundled frontend from a Tauri origin
     (`tauri://localhost` on macOS, `http://tauri.localhost` on Windows); add
     those if you use sign-in there.
   - You can keep `enable_signup` enabled: cloud sync is invite-only, so
     uninvited accounts stay local while invited emails can sign in and sync.
     Disable signups if you prefer to create accounts manually.
5. Keep OTP length 6 and expiry reasonable (local default: 3600 seconds).
6. Deploy `delete-account`, `profile-update`, and the admin invite functions
   (`sync-invite-list`, `sync-invite-add`, `sync-invite-revoke`) with the
   Supabase CLI. `delete-account` also works on self-hosted projects; it
   cancels a Paddle subscription only when one exists.

Because the apps verify codes directly, no deep link or redirect handler is
required for sign-in, password recovery, or email change; the allow-list still
protects against open redirects if a link is ever clicked.

## 4. Build-time environment variables

### Web and desktop (Vite)

Copy the template and fill only what you use; never commit it:

```sh
cp apps/web/.env.example apps/web/.env.local
```

The desktop build embeds the same Vite web build, so it picks up
`apps/web/.env.local` automatically. `scripts/build-desktop.sh --env-file
apps/web/.env.local` also works (it safely exports only public `VITE_*` keys),
and shell-exported `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` values are
inherited by `pnpm -C apps/desktop tauri build`. `scripts/build-desktop.sh`
and signed desktop release builds require both Supabase values and fail rather
than producing a sync-less release bundle; pass `--local-only` to
`scripts/build-desktop.sh` for an explicit offline build. Never commit
`.env.local` or put server secrets in `VITE_*`.

| Variable | Required | Purpose |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | For sync only | Supabase project API URL |
| `VITE_SUPABASE_ANON_KEY` | For sync only | Supabase anon/publishable key (safe for clients; must be protected by RLS) |
| `VITE_GOOSH_HOSTED` | No | Leave `false`/unset for self-hosted builds; `true` only for the paid Goosh hosted cloud build (invite-only sync works in either mode) |
| `VITE_GOOSH_ASK_ENABLED` | No | Set `true` on a self-hosted build that runs the Goosh Ask RAG edge functions (section 7); leave `false`/unset otherwise |
| `VITE_OPENROUTER_BASE_URL` | No | Override OpenRouter endpoint default `https://openrouter.ai/api/v1` (dev/mock/proxy) |
| `VITE_ELEVENLABS_BASE_URL` | No | Override ElevenLabs endpoint default `https://api.elevenlabs.io` (dev/mock/proxy) |

When both Supabase values are absent or blank, the app runs fully local-only.
Do **not** place `SUPABASE_SERVICE_ROLE_KEY`, `PADDLE_API_KEY`,
`PADDLE_WEBHOOK_SECRET`, TTS API keys, or any other secret in these variables:
Vite embeds `VITE_*` values into the client bundle. Only the anon/publishable
key belongs in client env; Paddle and service-role keys stay in edge functions
(see [`hosted-cloud.md`](hosted-cloud.md)).

### Frozen Flutter / Android sources

The Flutter Android app and Flutter web preview are frozen and out of current
scope. Their sources remain in the repository until a separate archive
decision; do not configure, build, or document them as supported self-hosted
surfaces. Browser and desktop builds use the `VITE_*` variables above.
## 5. Bring-your-own-key TTS providers

Goosh ships no hosted narration service and does not bundle provider keys.
Readers choose a voice source in **Settings → Narration**:

- **Device voice** — offline OS/browser speech (macOS `say`, Windows SAPI,
  or Web Speech API). No key, no network.
- **OpenRouter / ElevenLabs** — the reader pastes their own provider API key in
  Settings. Keys are stored in the OS keychain (desktop) or encrypted with
  AES-GCM using a per-device key in the browser; they are
  never synced, backed up, exported, or logged.
- Only the current passage is sent to the chosen provider; the provider bills
  the reader's account directly. Optional offline cloud-audio downloads require
  an explicit confirmation before network calls.

If you operate a self-hosted proxy, point `VITE_OPENROUTER_BASE_URL` /
`VITE_ELEVENLABS_BASE_URL` (browser/desktop) during development. Do not ship shared provider keys inside a client build;
each user must supply their own key unless you run a separate server-side
proxy with its own authentication and abuse controls (out of scope for this
repository).

## 6. Privacy and security notes

- **What leaves the device:** only when the user opts in — metadata, reading
  progress, text highlights, synced preferences, cover thumbnails, and
  original non-Markdown source files (PDF, EPUB, DOCX, HTML, text, image; up to
  50 MB) to the configured Supabase project under `<user_id>/` with per-user
  RLS; the active passage to the user's chosen cloud TTS provider; and, only if
  you enable self-hosted Ask and the reader explicitly indexes a book, that
  book's extracted chunk text to your configured AI provider and the RAG tables
  in your Supabase project (section 7). Markdown notes sync inline as text, and
  another signed-in device downloads and extracts synced source files locally
  on open. Derived indexes, bookmarks, image highlights, collections, reading
  queue, listening position, OCR caches, and API keys stay on the device. Ask
  never uploads source files.
- **No telemetry:** Goosh includes no analytics or telemetry SDK and no external
  font/CDN requests.
- **Client key safety:** use the Supabase anon/publishable key; RLS isolates
  every user's rows and storage folder, and invite gating blocks uninvited
  accounts from sync data, covers, and synced knowledge. `sync_invites` and
  `sync_admins` have no client grants; admin management runs through
  admin-checked edge functions and service-role-only RPCs. Never expose the
  service-role key to clients or commit it to the repository. Rotate any
  accidentally committed secret and report it per [`SECURITY.md`](../SECURITY.md).
- **Transport:** serve the static web app and Supabase over HTTPS; configure
  allowed origins in Supabase Auth and do not widen the redirect allow-list to
  untrusted domains.
- **Database:** verify the RLS tests (`supabase/tests/rls.sql`,
  `supabase/tests/sync_invites.sql`) after migration changes; keep
  `storage.buckets` private for `book-covers` and `book-sources`, and protect
  the seeded admin from accidental revocation (the migration blocks
  revoking/deleting the last admin invite).
- **Backups/exports:** Goosh backup/export files never include PDFs or API keys.
  Treat a backup file as personal reading data when storing or sharing it.
  Export is available from Settings → Data and Settings → Account & Billing
  (or Settings → Profile on self-hosted builds, including on the free tier).
- **Hosted cloud policy:** if you operate the paid hosted service, see
  [`hosted-cloud.md`](hosted-cloud.md) for grace, cancellation, account
  deletion, retention (30-day lapsed-account purge), and security procedures.
- **Operational hygiene:** keep `.env.local`, `env/local.json`, signing keys,
  and local Supabase state out of version control. `scripts/secret-scan.sh`
  checks tracked files before you push.
- **AGPL:** if you host a modified Goosh for others, provide the corresponding
  source and preserve the license notice.

## 7. Self-hosting Goosh Ask (RAG)

Goosh Ask is optional and off by default on self-hosted deployments. When
enabled, readers can opt individual books in to indexing and search/ask across
them with cited answers. Only opted-in chunk text leaves the device for Ask;
Ask itself never uploads source files. The full endpoint contract, provider
variables, quota/limit
defaults, and privacy details are in [`docs/rag-ask.md`](rag-ask.md).

1. Apply the `20261222000001_rag_ask.sql` migration (included in step 2 above).
   It enables pgvector and creates `rag_documents`, `rag_chunks`, `rag_usage`,
   and `rag_rate_limits` with RLS.
2. Set edge-function secrets in `supabase/functions/.env` (copy from
   `.env.example`; never commit it):
   ```dotenv
   # OpenAI-compatible provider (OpenAI, gateway, or local server)
   GOOSH_AI_BASE_URL=https://api.openai.com/v1
   GOOSH_AI_API_KEY=replace-with-your-provider-key
   GOOSH_EMBEDDING_MODEL=text-embedding-3-small
   GOOSH_CHAT_MODEL=gpt-4o-mini
   GOOSH_EMBEDDING_DIM=1536
   # Self-host Ask is opt-in and bypasses the hosted Ask entitlement check for
   # authenticated users (RLS still keeps hosted_mode=false direct reads closed)
   GOOSH_RAG_ALLOW_SELF_HOSTED=true
   # Optional: monthly grounded-question quota per user (default 500)
   GOOSH_ASK_MONTHLY_QUOTA=500
   ```
   If your embedding model has a different dimension, change the
   `rag_chunks.embedding` column/casts in a new migration to match and update
   `GOOSH_EMBEDDING_DIM`.
3. Deploy the RAG edge functions (keep JWT verification on; the functions
   authenticate the Supabase user token themselves):
   ```sh
   supabase functions deploy rag-ingest rag-query rag-ask kg-ingest kg-retrieve kg-ask
   ```
   Locally, `supabase functions serve rag-ingest rag-query rag-ask kg-ingest
   kg-retrieve kg-ask --env-file supabase/functions/.env` runs them against
   your local stack. Cloud Graph RAG uses the optional `GOOSH_KG_*` env
   placeholders (extraction/community/rerank models, caps, quotas, rate limits)
   documented in `.env.example` and [`cloud-knowledge.md`](cloud-knowledge.md).
4. Keep `public.billing_settings.hosted_mode = false` for self-hosted mode.
   Cloud sync stays invite-only through `sync_invites`/`sync_admins`, while
   `VITE_GOOSH_HOSTED` stays false/unset so Paddle/plan UI stays hidden;
   `GOOSH_RAG_ALLOW_SELF_HOSTED=true` is what lets signed-in readers use Ask
   through the edge functions while RLS keeps `has_ask_access()` hosted-only.
5. Build the web client with the Ask UI enabled:
   ```sh
   VITE_SUPABASE_URL=https://<project-ref>.supabase.co \
   VITE_SUPABASE_ANON_KEY=<anon/publishable-key> \
   VITE_GOOSH_ASK_ENABLED=true \
   pnpm -C apps/web build
   ```
   Settings → Sync & Account signs readers in; the sidebar/command palette
   **Ask** entry opens per-book opt-in indexing, cloud Graph RAG per-document
   consent/index controls, search/ask with clickable citations, and quota
   display. `/retrieve` switches between **On this device** and **Cloud Graph
   RAG (subscription)**; self-hosted direct client reads of `kg_*` tables stay
   closed, while the authenticated `kg-*` edge functions handle access with the
   service role.
6. Provider costs are yours: the embedded key is a server secret and is never
   sent to clients. Set `GOOSH_ASK_MONTHLY_QUOTA`, `GOOSH_RAG_*` limits, and
   `GOOSH_AI_TIMEOUT_MS` to control spend. If you later enable billing, run
   `select public.purge_expired_sync_data();` periodically (it also purges RAG
   rows for lapsed accounts); during `hosted_mode=false` it is a no-op.

Security boundary: only `rag-ingest`, `rag-query`, `rag-ask`, `kg-ingest`,
`kg-retrieve`, and `kg-ask` (plus billing/admin functions) use the
service-role key inside the edge-function runtime; clients only hold the
Supabase anon/publishable key and their JWT. Client table reads remain blocked
in self-hosted mode because the RAG/KG RLS policies require `has_ask_access()`,
so self-hosted Ask and Cloud Graph RAG run through the authenticated edge
functions.
