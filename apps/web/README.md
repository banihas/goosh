# Goosh web (`apps/web`)

The supported browser (web/PWA) client for Goosh: a quiet shelved shell around
Goosh's Rosé Pine ("Margin") reading room and knowledge workspace. Local-first
storage (IndexedDB `goosh-web` v6, including the persisted local search
index), reflowed PDF chapters, Markdown notes with rendered preview,
highlights, bookmarks, Text Filter, collections and reading queue, in-book
search, library-wide `/search`, on-device OCR, and text-synced narration run
in the browser; the Tauri desktop app embeds the same build. Flutter Android/web
sources at the repository root are frozen and out of current scope; shared
behavior is pinned by the Rust core parity fixtures.

## Requirements

- Node 22+
- pnpm 12+ (workspace root `pnpm-workspace.yaml`)
- Optional: Docker + Supabase CLI for local cloud sync verification

## Commands

Run from the repository root:

```sh
pnpm install
pnpm -C apps/web dev        # local dev server
pnpm -C apps/web build      # production build (Vite + PWA service worker)
pnpm -C apps/web preview    # preview the production build
pnpm -C apps/web typecheck  # strict TypeScript check
pnpm -C apps/web test       # Vitest unit tests
```

## Runtime configuration

Copy `apps/web/.env.example` to `apps/web/.env.local` (or provide build env) and
set only what you use. Values are read at build time through Vite `VITE_*` env.
No secrets or keys are committed or bundled.

| Variable | Purpose | Default |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL for optional sync/auth | unset |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon/publishable key | unset |
| `VITE_GOOSH_HOSTED` | `true` only for the paid Goosh hosted cloud build (shows Account & Billing plans; self-hosted builds and invite-only production leave it false/unset) | unset |
| `VITE_GOOSH_ASK_ENABLED` | `true` only on a self-hosted backend running the Goosh Ask RAG edge functions (`GOOSH_RAG_ALLOW_SELF_HOSTED=true`); hosted builds follow the account's Ask entitlement | unset |
| `VITE_OPENROUTER_BASE_URL` | OpenRouter API base override | `https://openrouter.ai/api/v1` |
| `VITE_ELEVENLABS_BASE_URL` | ElevenLabs API base override | `https://api.elevenlabs.io` |

When Supabase values are absent the app stays fully local-only and Settings →
Sync & Account shows "Sync isn't configured". Provider base overrides are
useful for local mock TTS endpoints during development/verification; never put
API keys in env — TTS keys are entered in Settings → Narration and stored
encrypted per device (AES-GCM with a random browser device key where WebCrypto
is available), never synced, logged, or exported.

Quick capture (desktop global shortcut, standalone `quick-capture.html` entry
and in-app `QuickCaptureDialog`) and Obsidian vault import/export live in
`src/lib/quickCapture.ts`, `src/lib/interop/`, and
`src/components/InteropSettings.tsx`; they add no environment variables or
network calls. On the web, import reads a chosen vault ZIP with JSZip and
export downloads `goosh-vault.zip`; desktop delegates to guarded Tauri commands.
See [`docs/interop.md`](../../docs/interop.md).

Web clipping: the shared clip payload module is re-exported at
`src/lib/clip/payload.ts` from `packages/clip-format`, and the `/import` clip
receiver (`src/pages/ClipImportPage.tsx`, plus `/import/clip` for manual paste)
decodes `#clip=…` fragments locally, previews Markdown with images disabled
(no network fetch), clears the fragment from the address bar, and imports a
normal personal note. Existing `/import` file/paste/desktop-URL capture stays
available when there is no clip fragment. See
[`docs/extension.md`](../../docs/extension.md).

### Local Supabase

The migration and RLS tests live in the repository root `supabase/`:

```sh
supabase start                      # applies supabase/migrations
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rag.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/kg.sql
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/sync_invites.sql
supabase status                     # shows API URL + anon/publishable key
```

Use `VITE_SUPABASE_URL=http://127.0.0.1:54321` and the local anon/publishable
key in `apps/web/.env.local`. Local emails are captured by Mailpit at
`http://127.0.0.1:54324` (templates: "Your Goosh sign-in code", "Reset your
Goosh password", "Confirm your new Goosh email"). Cloud sync is invite-only:
the migration seeds `nodeautomate@gmail.com` as admin; see
[`docs/self-hosting.md`](../../docs/self-hosting.md#bootstrap-your-own-admininvite)
to bootstrap your own admin/invite. The desktop build reads the same
`apps/web/.env.local` (or `scripts/build-desktop.sh --env-file
apps/web/.env.local`).

Sync is push-before-pull, dirty-flag/tombstone aware, and local-dirty-wins on
conflicts. It syncs the user's personal workspace: book/document metadata,
Markdown note content, tags, links, annotations (highlights, bookmarks,
reading/listening positions), collections, versioned index status, reading
progress, PDF cover thumbnails (private `book-covers` bucket at
`<user_id>/<book_hash>.jpg`), original non-Markdown source files up to 50 MB
(private `book-sources` bucket at `<user_id>/<book_hash>` with per-user RLS and
`has_sync_access()` gating), and synced reader/TTS preferences. Extracted
text/embeddings, narration caches, reading queue, and API keys stay
device-local. Pull applies notes, links, and annotations to local storage and
refreshes search/knowledge/retrieval indexes. The first account that signs in
binds this install; a different account is refused until local data is removed.
Remote documents without local source bytes appear as metadata-only entries
(Markdown notes still open from synced source). Opening one downloads its
synced source file, runs the normal format extractor into the existing
placeholder id (preserving metadata, progress, and highlights), and then opens
the reader; missing, oversized, or unparseable files show an actionable error
with retry and import fallbacks instead of an endless loading state.

Settings → Sync & Account handles email-code sign-in (default), optional
password sign-in with a forgot-password recovery-code flow, cloud-sync access
state (active/admin/invite required), and sync status. Settings → Profile is
available on self-hosted and hosted builds and shows the signed-in email/identity
plus account actions: display name (`profile-update`/`profiles`), change email
(confirm codes from Supabase, including Secure Email Change double confirmation),
set/change/reset password, sign out, delete account with confirmation (wired to
the `delete-account` edge function), and — for admins — a Cloud sync invites
panel to list/add/revoke invite emails. Passwords are sent only to Supabase
Auth and never stored/logged by Goosh: `src/lib/sync/validation.ts`,
`SupabaseAuthGateway` in `src/lib/sync/gateway.ts`, and
`src/components/ProfileSettings.tsx` / `SyncSettings.tsx` /
`PasswordResetForm.tsx`. Settings → Account & Billing (hosted builds) shows the
current plan/status, Goosh Sync and Goosh Ask monthly/annual upgrade buttons,
the Paddle customer portal link, sign out, Delete account, and Export data.
Plans and upgrade prompts render only when `VITE_GOOSH_HOSTED=true`; local use
and invited cloud sync remain free and no billing UI appears otherwise. Cloud
sync is invite-only server-side via RLS (`has_sync_access()` on sync tables,
covers, synced knowledge, and hosted publications; admin-only invite RPCs via
`sync-invite-list`/`sync-invite-add`/`sync-invite-revoke`). Invited/admin
accounts sync free regardless of paid entitlement; hosted paid Sync/Ask
behavior is preserved when `hosted_mode = true`. Mock billing tests live in
`src/test/billing.test.ts`, invite/auth/UI tests in
`src/test/syncInvites.test.ts`, `src/test/accountGateway.test.ts`, and
`src/test/profileSettingsUi.test.tsx` — all run without production keys.
Operator setup is documented in [`docs/hosted-cloud.md`](../../docs/hosted-cloud.md).

**Ask page (`/ask`):** on hosted Ask entitlement or a self-hosted backend with
`VITE_GOOSH_ASK_ENABLED=true`, the sidebar and command palette show **Ask**.
It provides library-wide search and grounded cited answers over books the
reader explicitly opts in to indexing (consent dialog, per-book status not
indexed/queued/indexing/indexed/error, remove and re-index), quota usage
display, privacy disclosure, and clickable citations/deep links into the
reader (`/reader/<bookId>?chapter=…&paragraph=…`). Accounts without Ask see a
graceful upgrade prompt. Pure local builds make no Ask network calls. Mock
provider tests live in `src/test/rag.test.ts`; API and self-hosting docs are in
[`docs/rag-ask.md`](../../docs/rag-ask.md).

**Cloud Graph RAG (`/retrieve` mode switch + `/ask` consent panel):** on a
configured backend, signed-in Ask-entitled accounts (or self-hosted builds with
`VITE_GOOSH_ASK_ENABLED=true`) get **On this device** (default/offline) vs
**Cloud Graph RAG (subscription)** retrieval with local/global mode, graph and
community evidence, quota usage, and cited cloud Ask. `CloudIndexPanel` lists
every document format and Markdown note for explicit per-document cloud
indexing consent (status, index/retry/remove) and explains that extracted
text/chunks and Markdown source go to the workspace index and configured AI
provider; cloud indexing itself never uploads original files (cloud sync
separately uploads source files into the private per-user `book-sources`
bucket). Metadata-only documents show a clear unavailable state instead of
broken links; offline/unentitled/error states fall back to local retrieval.
Tests live in
`src/test/cloudKnowledge.test.ts`, `src/test/cloudKnowledgeUi.test.tsx`, and
`src/test/syncKnowledge.test.ts`; schema/API/self-host docs are in
[`docs/cloud-knowledge.md`](../../docs/cloud-knowledge.md).

**Static site publishing (`/publish`):** select notes, documents and
collections, optionally set a site title/description, preview the exact
generated site in a sandboxed iframe, then **Download ZIP** (web and desktop)
or **Save to folder** (desktop). The generator in `src/lib/publish/` renders
Markdown and every stored document format (PDF, EPUB, HTML, DOCX, text, image
OCR), resolves selected-document wikilinks/aliases/anchors and backlinks,
derives document + inline tags, generates tag/collection/index/404 pages, copies
content-addressed image assets, and embeds a client-side search index.
Unselected content and private local data (annotations, positions, settings,
keys) are never read into the export. Exported pages carry a strict CSP, escape
all source text, use relative links, and load no remote resources. Tests live in
`src/test/publish.test.ts` and `src/test/publishPage.test.tsx`; desktop folder
writing is guarded and tested in `apps/desktop/src-tauri/src/files.rs`.

## What is inside

- `src/styles/tokens.css` — Margin tokens ported from `DESIGN.md` and
  `lib/ui/theme.dart`: official Rosé Pine palette for Rosé Pine, Rosé Pine Moon,
  and Rosé Pine Dawn reading surfaces and app chrome, spacing, radii, motion
  (reduced-motion aware), 44 px targets.
- `src/lib/` — IndexedDB v5 persistence (`storage.ts`, migrating v4 libraries),
  pdf.js extraction and structural analysis, code detection, Text Filter,
  narration units, device/browser speech and cloud TTS (`tts/`), Supabase sync
  (`sync/`), Goosh Ask client/chunking/citations/gateway (`rag/`), Cloud Graph
  RAG gateway/ingest/availability (`cloudKnowledge/`), versioned
  backup/restore (`backup.ts`), annotation export
  (`annotations.ts`), in-book search (`bookSearch.ts`), OCR (`ocr.ts`,
  `ocrExtract.ts`), Markdown parsing and safe preview (`markdown.ts`),
  note derivation/excerpt helpers (`notes.ts`), command palette
  (`commandPalette.ts`), library/queue helpers (`library.ts`), and contrast audit.
- `src/lib/tts/` — OpenRouter and ElevenLabs clients matching the Flutter
  request shapes and error copy, 1200-char segment chunking with Text Filter
  offsets, pronunciation dictionary mapping, 180-char browser speech chunking,
  SHA-256 cache keys (provider/model/voice/speed/pitch/format/filtered + spoken
  text), IndexedDB audio cache with prefetch and per-book accounting, aligned
  sentence/word highlighting (fallback to sentence range), voice cast, device
  speech up to 3×, cloud speed up to 2×, Web Audio/HTMLAudio gapless sequential
  playback, sleep timer/repeat modes, timeline/scrubber, error recovery, and
  Media Session metadata/actions with screen wake lock.
- `src/state/store.ts` — Zustand app store (library, import queue, reader
  details, narration, speech settings/cache/offline downloads, sync, library
  prefs, collections/queue, toasts, undo delete).
- `src/components/` — shell (top bar, collapsible library sidebar, right
  context panel, persistent bottom narration transport) plus Settings IA,
  speech/narration settings, sync/account, data/backup, annotation export,
  collections/queue dialogs, in-book search, command palette and shortcut sheet.
- `src/pages/` — Home, Library, Import (with on-device OCR), Reader, Ask, Settings.
- `public/` — bundled fonts and icons, `sample.pdf`, and bundled OCR assets in
  `public/ocr/` (`tesseract.min.js`, `worker.min.js`,
  `tesseract-core-lstm.wasm.js` + wasm, `eng.traineddata.gz`).

## Chapter Check coding exercises and local runtimes

Chapter Check is offered only for substantive instructional chapters.
Front/back matter such as covers, copyright pages, tables of contents,
prefaces, indexes, and references is never studyable and is excluded from
"Everything up to here" context. Author-stated learning objectives and key
takeaways are carried into the prompt as the question blueprint, and questions
adapt to narrative material as multiple-choice, true-false, or short-answer.

When a chapter contains code or programming instruction and hands-on coding is
enabled, Chapter Check prioritizes hands-on coding exercises: at least half of
the requested questions (rounded up; 3 of 5, 4 of 8, 5 of 10) are coding and
appear first, with objective questions covering the remaining slots and
author-stated objectives. Prose-only material gets no coding questions. Allowed
coding languages come only from the code blocks or code-like passages in the
selected material, with TypeScript ranked before JavaScript when both fit and
no substitution when the material's language is unsupported locally. Coding
generation retries and repairs the exercise locally; if no valid exercise can be
produced, the check reports the error instead of silently dropping it. After a
check is submitted, every answered or unanswered question shows its solution,
explanation, and source link automatically. Settings → Study holds the single
provider URL/model/API key; the provider is only called to write questions,
give optional feedback, and review a submitted solution when explicitly
requested.

- **Runners:** JavaScript, TypeScript, Python, and SQL run locally in disposable
  Web Workers. Go and Rust are unavailable in a plain browser and only run in
  the desktop app through the restricted `coding_run` command (see
  `apps/desktop/README.md`). User code never runs in the app main thread and
  never receives the Study API key.
- **Vendored runtime assets:** `scripts/vendor-study-runtimes.mjs` copies the
  pinned Pyodide and sql.js WASM assets from `node_modules` into
  `public/study-runtimes/` during `pnpm dev`/`pnpm build` (and
  `pnpm vendor:runtimes`). The folder is gitignored and must not be committed.
  The PWA precache includes these files so offline use works once cached; the
  TypeScript compiler is a separate lazy chunk loaded only for TypeScript.
- **CodeMirror 6** is dynamically imported when a coding exercise first opens;
  a plain textarea remains available as an explicit and automatic fallback.
- **Safety limits:** each run gets a fresh namespace/database, a 5-second
  per-test timeout that terminates the worker (the desktop command kills the
  process), bounded stdout/stderr and SQL rows with truncation notices,
  cancellation, and cleanup on navigation. Network/storage browser APIs are
  disabled inside the worker before user code runs. This is a local learning
  aid, not an adversarial proctored sandbox.
- **SQL rule:** a user query runs in a freshly seeded in-memory SQLite database
  and is compared with the reference query result. Columns are matched
  case-insensitively and rows as a multiset unless the reference query has a
  top-level `ORDER BY`, in which case row order is compared directly.
- **Notebook scratchpad:** cells share one namespace for JS/TS/Python or one
  in-memory SQLite database for SQL; reactive mode reruns cells top-to-bottom
  after a short debounce and cancels stale runs. Go/Rust cells compile and run
  independently, with a note in the UI. Notebooks are not graded and are never
  sent to the provider.

## OCR bundle size and behavior

OCR uses Tesseract.js with all runtime assets served locally (no CDN/network).
Bundled OCR assets are about 9.5 MiB uncompressed (`eng.traineddata.gz` 2.9 MiB,
`tesseract-core-lstm.wasm.js` 3.8 MiB, wasm 2.8 MiB, scripts ~170 KiB) and are
precached by the PWA service worker so offline OCR works after first load. The
production precache totals roughly 15.9 MiB including the 2.3 MiB Rust core WASM
module and app shell. OCR is limited to the first 120
pages, English LSTM recognition, and runs entirely on-device; scanned framing
drops page images after recognition and leaves no partial book if cancelled or
failed. Password-protected PDFs are rejected before OCR with recovery copy.

## Cloud narration notes

Cloud narration is bring-your-own-key. Providers are catalog-driven: run Test
connection in Settings → Narration to load models/voices for OpenRouter or
ElevenLabs; catalogs are kept in memory and refreshed on demand, while selected
provider/model/voice/speed/pitch/pause/pronunciations sync as `ttsJson` (never
keys). The selected cloud voice can be previewed from Model & voice (and the
alternate Voice cast voice from its picker). Model pickers show estimated costs
with source/unit/billing caveats: OpenRouter pricing comes from its speech
pricing catalog, and ElevenLabs uses a dated published list-price table with
credit differences (catalogs are not a billing guarantee).
Cached clips live in IndexedDB (`audioCache`) with per-book size, clear, and
orphan cleanup. Offline audio download pre-synthesizes selected books or
chapters after a network/cost confirmation; playback never calls a cloud
provider while offline.

## Network and privacy

All fonts, icons, sample PDF, pdf.js worker, OCR assets, and the PWA shell are
local. The only runtime network requests are user-configured cloud TTS
(OpenRouter/ElevenLabs), optional Supabase auth/sync/storage, or links the user
explicitly opens. When optional Supabase sync is configured and the user signs
in, non-Markdown source files (up to 50 MB) are uploaded to the private
`book-sources` bucket under `<user_id>/` and protected by per-user RLS.
Extracted text/embeddings, annotations, and API keys stay local.

## Verification notes / limitations

- Unit tests cover contrast/tokens, Text Filter, extraction (including
  de-hyphenation), IndexedDB v1→v2 stores, TTS chunking/cache keys/pronunciation
  mapping/provider HTTP shapes, sync push/pull/conflicts/tombstones/account
  binding, backup validation/round-trip, command palette filtering, in-book
  search, OCR text helpers, and annotation export.
- Browser live checks run on the production build with a fresh Chrome profile:
  cloud narration against local mock OpenRouter/ElevenLabs endpoints (real
  provider credentials are never committed), OTP/password/recovery/email-change
  and sync against local Supabase,
  OCR on a generated scanned PDF, backup export/restore, collections/queue, search,
  export, Media Session, responsive 390 px, and offline reload.
- Device/browser speech availability and voices depend on the browser/OS; when
  unavailable the app shows a clear "Not configured" state.
- OCR recognition accuracy for handwriting, rotated, or complex multi-column
  scans is limited; OCR books contain text chapters only (no extracted figures).
- Synced metadata-only books hydrate by downloading their source file from the
  private `book-sources` bucket for both PDF and non-PDF formats (for example
  text, EPUB, HTML, DOCX, and images). Files uploaded before source-file sync
  existed, or larger than 50 MB, show an actionable error with an import
  fallback; annotations and progress preserved locally are retained.

## Self-hosting and license

 Static deployment and optional self-hosted Supabase setup are documented in
 [`docs/self-hosting.md`](../../docs/self-hosting.md). The paid Goosh hosted
 cloud operator guide (entitlements, Paddle billing, edge functions, policies)
 is [`docs/hosted-cloud.md`](../../docs/hosted-cloud.md). Goosh is licensed under
 `AGPL-3.0-only`; see [`LICENSE`](../../LICENSE).
