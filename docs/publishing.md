# Publishing: static export vs hosted web publishing

Goosh has two publishing paths over the same explicit selection and the same
Phase 7a static-site generator:

| | Static export (free, local) | Hosted web publishing (cloud subscription / self-host) |
| --- | --- | --- |
| Where | `/publish` → **Download static site** | `/publish` → **Hosted web** |
| Output | ZIP download (web/desktop) or folder on desktop | A Goosh URL served by the `pub-site` edge function |
| Account / backend | None; works offline | Signed-in user + configured Supabase backend; on Goosh Cloud an active `sync` or `ask` entitlement; free for any authenticated user on self-hosted backends |
| Hosting | Unzip and host on any static host | Goosh serves the active version from a private Storage bucket |
| Visibility | Anyone with the exported files | Public, unlisted, password-protected, or workspace members only |
| Updates | Re-export and re-upload | New immutable versions, rollback, auto-rebuild after sync, unpublish purge |

The static export path is unchanged. Hosted publishing never renders a
different bundle: the publish payload is produced from `buildStaticSite()` and
`toPublishFilePayloads()` — the exact site shown in the local preview and ZIP.

## What gets uploaded (explicit selection only)

Publishing starts from an explicit selection of notes, documents, and/or
collections in `/publish`, with a local preview before publishing. The server
validates and stores only the generated static-site files for that selection:

| Data | Uploaded by hosted publishing? |
| --- | --- |
| Selected rendered HTML pages, `assets/site.css`, `assets/site.js`, `assets/search-index.js`, favicon, and referenced images | Yes (validated allowlist: `.html`, `.css`, `.js`, `.json`, `.svg`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.ico`, `.txt`) |
| Selected page titles, text, tags, link targets, and manifest page metadata | Yes, only as part of the generated files / manifest |
| Selected document/collection ids | Yes, as selection metadata so another synced device can rebuild (ids only) |
| Unselected notes/documents/collections | Never |
| Original PDF/EPUB/DOCX/HTML/image bytes | Never |
| Highlights, bookmarks, reading/listening positions, study data, narration caches, reading queue | Never |
| Settings, backups, API keys, provider secrets, local filesystem paths | Never |
| Password | Sent once over TLS to the edge function, bcrypt-hashed via pgcrypto, stored only in service-role-only `publication_secrets`; never returned, logged, or included in manifests |

The snapshot manifest stored in `publication_versions.manifest` contains only
file paths, byte sizes, media types, and SHA-256 hashes — never file contents.
There is no implicit whole-library publish: if nothing is selected, nothing is
published.

## Visibility

| Choice | Who can view | Behaviour |
| --- | --- | --- |
| Public — anyone with link & search engines | Anyone | Serves the active version; no noindex header. |
| Unlisted — anyone with link, hidden from search engines | Anyone with the URL | Serves as public plus `X-Robots-Tag: noindex, nofollow`; when no slug is supplied the server generates an unguessable random slug. |
| Password protected | Visitors who enter the password | Every page/asset returns a minimal password gate until a signed, HttpOnly, Secure, SameSite=Lax cookie (default 12h) scoped to that publication's URL path is present. Wrong passwords return a generic 401 gate page; the gate is rate-limited to 5 failed attempts per 15-minute window per hashed client key, then 429. Passwords must be 8–72 characters. The gate page leaks no title, filenames, manifest, or content. Changing/removing the password clears attempts. |
| Workspace members only | Holders of a short-lived signed member link | `pub-member-link` (signed-in workspace member with entitlement) issues an HMAC-SHA256 token scoped to the publication, workspace, and issuing user with a configurable TTL (default 24h). Opening the link sets an HttpOnly, Secure, SameSite=Lax cookie scoped to the publication and redirects to a clean URL; requests without a valid, unexpired token get a generic 401 "Members only" notice with no content or manifest. Unpublishing revokes all links immediately. Full workspace invite/login UI is Phase 8. |

Slugs are lowercase `[a-z0-9-]`, 1–64 characters, globally unique, and may not
be reserved words (`api`, `admin`, `auth`, `assets`, `functions`, `storage`,
`site`, `sites`, `publish`, `publications`, `publication`, `public`, `login`,
`signup`, `signout`, `settings`, `account`, `billing`, `gate`, `members`,
`password`, `draft`, `new`, `edit`, `versions`, `rollback`, `unpublish`,
`robots`, `favicon`, `index`, `search`, `__gate`). Unlisted and password
publications without an explicit slug always receive a random slug
(`s-` + 20 base36 chars).

## Security model

- **RLS / privileges:** workspace members with `has_sync_access()` (hosted
  Sync/Ask) — or any workspace member on self-hosted backends — may `select`
  `publications` and `publication_versions` metadata only. Clients have no
  insert/update/delete grants or policies; every mutation goes through JWT-
  authenticated edge functions using the service role. `publication_secrets`
  and `publication_access_attempts` are service-role-only with RLS enabled and
  no client policies. Anonymous clients cannot read tables directly.
- **Private Storage bucket:** `publication-sites` is a private bucket; objects
  live at `<workspace_id>/<publication_id>/<version>/<path>`. A restrictive
  `storage.objects` policy denies all `anon`/`authenticated` access to the
  bucket; only the service role (edge functions) reads/writes files.
- **Server-served headers:** every `pub-site` response (including gates,
  member notices, 404s, and 405s) carries a strict CSP
  (`default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`),
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `X-Frame-Options: DENY`, and private cache headers. Gate/member pages use a
  nonce-based style CSP and `form-action 'self'` only for the password form.
- **Manifest/path validation:** snapshots are validated server-side for safe
  relative POSIX paths (no `..`, absolute paths, backslashes, control
  characters, encoded separators, or unknown extensions), allowed media types
  computed server-side, exact manifest path/size/media-type agreement when a
  static manifest is supplied, `index.html` presence, duplicate rejection, and
  file/total/body size caps. `pub-site` serves only files listed in the active
  version's manifest; directory listings, other versions, and traversal
  attempts return 404. The published site's own `404.html` may be served as
  the 404 body only after visibility checks pass.
- **No secret leakage:** handlers return generic error codes; password values
  and hashes never appear in responses, manifests, or logs. Member/gate tokens
  are HMAC-SHA256 signed with `GOOSH_PUBLISH_TOKEN_SECRET` and fail closed when
  the secret is missing/empty. Cookie tokens embed only ids/expiry/type, never
  secrets.
- **Self-host parity:** `hosted_mode = false` allows authenticated users to
  publish for free; hosted Goosh Cloud requires an effective `sync` or `ask`
  entitlement (active, trialing, or past-due within grace). No new billing tier
  or Paddle product is introduced.

## Versions, rebuilds, and unpublish

- Every publish/rebuild creates an immutable `publication_versions` row and a
  new Storage version prefix; activation atomically switches
  `publications.active_version` and clears dirty (`pub_activate_version`). By
  default the latest 10 versions are retained (plus the active version);
  older versions' files and rows are pruned after a successful build.
- If upload/insert/activation fails, the new version's files/rows are removed
  and the previous active version stays live.
- **Automatic rebuild:** triggers on `synced_documents`, `synced_links`,
  `synced_annotations`, `synced_collections`, and
  `synced_collection_documents` mark the workspace's publications dirty (without
  churning `dirty_at` while already dirty). After a successful sync and when
  `/publish` loads, the client lists publications and automatically rebuilds
  dirty ones whose source selection is present locally (serialized,
  single-flight, no rebuild loop when clean). If the source docs are missing or
  metadata-only on that device, the publication stays dirty with "Needs rebuild
  on a device with the source files"; the manual **Rebuild** action works once
  the sources are available. Rebuild failures are shown non-blockingly and never
  fail sync.
- **Rollback:** switches `active_version` to an existing version of the same
  publication atomically without clearing the dirty flag (so unsynced changes
  are not silently lost). Rolling back does not create a new version.
- **Unpublish:** removes all Storage objects under
  `<workspace_id>/<publication_id>/`, deletes the publication row (cascading
  versions/secrets/attempts), and is idempotent on repeat calls. The URL
  returns 404 immediately. The delete-account edge function purges owned
  publication storage before deleting the auth user; database triggers clean
  Storage rows on publication/version cascade; the 30-day hosted retention
  purge removes publication files/rows for lapsed accounts.

## Edge functions and API

All JSON endpoints are `POST` under `https://<project-ref>.supabase.co/functions/v1`
(or a self-hosted functions URL) with `Authorization: Bearer <Supabase access
token>` except `pub-site`, which is public and has JWT verification disabled.
Errors are `{"error":"<code>"}`; no secrets/passwords are returned.

| Function | Purpose | Auth / gating |
| --- | --- | --- |
| `pub-publish` | Create a publication/version 1 or publish a new version for an existing publication (metadata/visibility/password edits allowed) | JWT; hosted `sync`/`ask` entitlement or self-host; workspace member |
| `pub-rebuild` | Rebuild an existing publication from a new snapshot, activate it, clear dirty, prune old versions | Same as `pub-publish` with `publicationId` required |
| `pub-update` | Edit title/description/slug/visibility/password without a new version | Same |
| `pub-rollback` | Switch `active_version` to an existing version | Same; version must belong to the publication |
| `pub-list` | List safe publication/version metadata in the caller's workspaces (versions, selection ids, dirty flag, public URL, `hasPassword`; never hashes/manifests/contents) | JWT + entitlement/self-host |
| `pub-unpublish` | Purge Storage objects, then delete the publication and all versions/secrets/attempts; idempotent | Same; member |
| `pub-member-link` | Issue a short-lived signed member access URL for a `members` publication | Same; member; publication must be `members` |
| `pub-site` | Public `GET`/`HEAD` site/file serving + `POST /<slug>/__gate` password gate | No Supabase JWT; visibility/token/password gate enforced server-side |

Example `pub-publish` body:

```json
{
  "title": "Field Notes",
  "description": "Selected notes",
  "slug": "field-notes",
  "visibility": "unlisted",
  "snapshot": {
    "files": [
      { "path": "index.html", "encoding": "utf8", "data": "<!doctype html>..." }
    ],
    "manifest": { "version": 1, "generator": "goosh-static-export", "files": [{ "path": "index.html", "bytes": 123, "mediaType": "text/html; charset=utf-8" }] },
    "siteTitle": "Field Notes",
    "description": "Selected notes"
  },
  "sourceDocumentIds": ["note-1"],
  "sourceCollectionIds": []
}
```

`pub-publish`/`pub-rebuild` return
`{ok:true, version, slug, publicUrl, publicPath, publication}` where
`publication` includes safe metadata, visibility, dirty/last-built times,
selection ids, `hasPassword`, and version summaries. `pub-unpublish` returns
`{ok:true, removed:true|false, publicationId}` (repeating after removal returns
`removed:false`).

Error codes: `unauthorized`, `sync_required`, `not_member`, `slug_taken`,
`invalid_snapshot` (with safe `reason`, e.g. `unsafe_path`, `manifest_mismatch`,
`disallowed_type`, `missing_index`, `too_many_files`), `too_large`,
`password_required`, `invalid_password`, `invalid_title`, `invalid_slug`,
`invalid_visibility`, `invalid_payload`, `invalid_publication`, `not_found`,
`version_not_found`, `rate_limited` (password gate 429),
`publishing_not_configured` (missing token secret), and `storage_error`.

The client wrapper lives in `apps/web/src/lib/publish/hosted.ts`
(`hostedPublishingAvailability`, `buildHostedPublishPayload`,
`SupabaseHostedPublishingGateway`, `HostedPublishingException` /
`hostedPublishingErrorMessage`), with auto-rebuild/helper logic in
`apps/web/src/lib/publish/hostedSync.ts`. The `/publish` UI adds a **Hosted
web** tab alongside the unchanged **Download static site** tab, lists
published sites (clickable/copyable URL, visibility badge, version, dirty
status), and provides Preview, Publish, Rebuild, Versions/rollback, Edit
visibility/password, Member link, and Unpublish with confirmation.

## Configuration (edge-function env/secrets)

Placeholders live in `supabase/functions/.env.example`; never commit real
values.

| Variable | Required | Purpose |
| --- | --- | --- |
| `GOOSH_PUBLISH_TOKEN_SECRET` | Yes for password/members publications | HMAC-SHA256 secret for member links and gate cookies; use at least 32 random bytes. Missing/empty fails closed (503, no content). |
| `GOOSH_PUBLISH_MEMBER_LINK_TTL_SECONDS` | No | Member link lifetime (default `86400`, 24h; 60s–30d). |
| `GOOSH_PUBLISH_GATE_TTL_SECONDS` | No | Password gate cookie lifetime (default `43200`, 12h; 60s–7d). |
| `GOOSH_PUBLISH_GATE_MAX_FAILURES` / `GOOSH_PUBLISH_GATE_WINDOW_SECONDS` | No | Password gate limit and fixed window (defaults 5 / 900s). |
| `GOOSH_PUBLISH_MAX_FILES` | No | Max files per snapshot (default 800). |
| `GOOSH_PUBLISH_MAX_FILE_BYTES` | No | Max bytes per file (default 12 MiB). |
| `GOOSH_PUBLISH_MAX_TOTAL_BYTES` | No | Max total bytes per snapshot (default 40 MiB). |
| `GOOSH_PUBLISH_MAX_BODY_BYTES` | No | Max request body bytes for publish endpoints (default 64 MiB). |
| `GOOSH_PUBLISH_MAX_VERSIONS` | No | Retained versions per publication (default 10; active version always kept). |
| `GOOSH_PUBLISH_PASSWORD_MIN_LENGTH` / `GOOSH_PUBLISH_PASSWORD_MAX_LENGTH` | No | Password bounds (defaults 8 / 72; bcrypt limit). |
| `GOOSH_PUBLISH_MAX_SOURCE_DOCUMENTS` / `GOOSH_PUBLISH_MAX_SOURCE_COLLECTIONS` | No | Selection metadata bounds (defaults 2000 / 200). |
| `GOOSH_PUBLISH_PUBLIC_BASE_URL` | No | Override published URL base (default `<SUPABASE_URL>/functions/v1/pub-site/<slug>/`). |

## Deployment and self-hosting

1. Apply migrations (the hosted-publishing migration is additive and follows
   the Phase 6 migrations):
   ```sh
   supabase db push
   ```
   Locally: `supabase db reset --no-seed`.
2. Deploy the functions:
   ```sh
   supabase functions deploy pub-publish pub-rebuild pub-update pub-rollback \
     pub-list pub-unpublish pub-member-link
   supabase functions deploy pub-site --no-verify-jwt
   ```
   `pub-site` is the only function that bypasses Supabase JWT verification; it
   enforces visibility, signed gate/member tokens, and password attempts
   itself. The JSON functions verify the user's Supabase access token inside the
   handler and must keep JWT verification enabled.
3. Set `GOOSH_PUBLISH_TOKEN_SECRET` (and any optional limits/overrides) in
   function secrets. The service-role key is injected by Supabase and stays
   server-side.
4. Self-hosters need no Paddle/billing setup: with
   `billing_settings.hosted_mode = false`, any authenticated user may publish
   through the same functions. `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY`
   configure the client; `/publish` shows the hosted tab as available once
   signed in.
5. Free permanent link: the old Phase 7a static export path remains available
   with no backend/account and is unaffected by hosted migration or functions.

## Verification

```sh
# SQL: publication constraints/RPCs/RLS/triggers/cascade/purge
supabase db reset --no-seed
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/publications.sql
psql ... -f supabase/tests/rls.sql
psql ... -f supabase/tests/rag.sql
psql ... -f supabase/tests/kg.sql

# Handler logic (mock auth/entitlement/REST/Storage/RPC, no network)
pnpm -C apps/web exec vitest run src/test/publishFunctions.test.ts

# Client gateway, payloads, auto-rebuild
pnpm -C apps/web exec vitest run src/test/hostedPublish.test.ts

# UI gating/create/preview/list/versions/edit/member link/unpublish
pnpm -C apps/web exec vitest run src/test/publishHostedUi.test.tsx src/test/publishPage.test.tsx
```

See also [`cloud-knowledge.md`](cloud-knowledge.md) for synced knowledge and
server Graph RAG, [`hosted-cloud.md`](hosted-cloud.md) for operator runbooks
and secrets, and [`rag-ask.md`](rag-ask.md) for Ask.
