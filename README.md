# Goosh

Goosh is an open-source, local-first knowledge and reading app for **browser
(web/PWA)** and **desktop (Tauri 2, macOS + Windows)**. It turns text-based
PDFs (and scanned PDFs via on-device OCR) into reflowed chapters you can read,
highlight, annotate, and listen to, and it stores first-class Markdown notes
next to your books — all on your own device. Optional self-hosted Supabase sync
is available when you want to read the same books, notes, and progress on
another signed-in device: Markdown notes sync inline, and non-Markdown source
files (PDF, EPUB, DOCX, HTML, text, image) sync through a private per-user
Storage bucket under RLS. Goosh is moving toward a local-first knowledge
workspace: store documents and notes locally, then search and retrieve across
them.

Supported surfaces are browser (web/PWA) and desktop (Tauri 2, macOS + Windows).
The Flutter Android app and Flutter web preview (`lib/`, `android/`, `test/`,
`web/`, `pubspec.yaml`) are **frozen and out of current scope**: their sources
stay in the repository until a separate archive decision, but they are not
built, tested in CI, or documented as supported.

- **Browser / web (lead):** React + TypeScript + Vite PWA in [`apps/web`](apps/web/README.md)
- **Desktop app (macOS, Windows):** Tauri 2 shell in [`apps/desktop`](apps/desktop/README.md)
- **Browser extension (Chrome/Chromium/Edge MV3):** Goosh Web Clipper in
  [`apps/extension`](apps/extension) (built locally, loaded unpacked; see
  [`docs/extension.md`](docs/extension.md))
- **Shared Rust core:** deterministic text filter, extraction, narration
  chunking, search, hash, sync diffing, and export logic in
  [`crates/goosh-core`](crates/goosh-core/README.md) (WASM in the browser, native
  in desktop)
- **Static docs site:** [`site/`](site/index.html) (plain HTML/CSS, no external
  requests)
- **Optional cloud sync schema:** [`supabase/`](supabase) migrations, RLS
  policies, private cover and source-file buckets, and hosted-cloud
  entitlement/billing edge functions

![Goosh Home on desktop](docs/images/home-wide.png)

## Download and install

Prebuilt installers are attached to the
[latest GitHub Release](https://github.com/banihas/goosh/releases/latest). Asset
names are stable and versionless, so these links always point at the current
release:

| Platform | Direct download | Notes |
| --- | --- | --- |
| Desktop — macOS (Apple Silicon, macOS 13+) | [`Goosh-macOS-arm64.dmg`](https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.dmg) · [`Goosh-macOS-arm64.app.zip`](https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.app.zip) | Open the `.dmg` and drag Goosh to Applications. |
| Desktop — Windows (x64) | [`Goosh-Windows-x64-setup.exe`](https://github.com/banihas/goosh/releases/latest/download/Goosh-Windows-x64-setup.exe) · [`Goosh-Windows-x64.msi`](https://github.com/banihas/goosh/releases/latest/download/Goosh-Windows-x64.msi) | Use the NSIS setup or the MSI installer. |
| Browser / self-host | [`Goosh-web.zip`](https://github.com/banihas/goosh/releases/latest/download/Goosh-web.zip) | Static `apps/web/dist` build to serve over HTTPS; see [self-hosting](docs/self-hosting.md). |

Android/Flutter is not a supported surface in this release. The Flutter sources
remain frozen in the repository pending a separate archive decision; do not
expect Android builds or update instructions.

Verify every download against
[`SHA256SUMS.txt`](https://github.com/banihas/goosh/releases/latest/download/SHA256SUMS.txt),
and browse older releases on the
[releases page](https://github.com/banihas/goosh/releases).

**Installable web app (PWA):** you can also use Goosh in a modern browser without
installing an installer — open the web app and choose **Install app** in the top
bar (or your browser's Install app / Add to Home Screen menu). Self-hosters can
serve `Goosh-web.zip` or a local `pnpm -C apps/web build` output as described in
[`docs/self-hosting.md`](docs/self-hosting.md).

**Lean test builds:** released desktop and browser test builds are local-first.
Hosted cloud sync/billing and the Goosh Ask (RAG) tier are
deferred and disabled: the release workflow bakes in no Supabase URL/key or
hosted/Ask flags, and the hosted Account & Billing UI is hidden unless a build
explicitly sets `VITE_GOOSH_HOSTED=true`.

### Updating Goosh

**In-app updates**

- **Desktop (macOS, Windows):** open **Settings → About → Updates** and choose
  **Check for updates**. When a newer signed release exists, Goosh downloads
  and installs it in place, then restarts. A quiet launch check (at most once
  per 24 hours) shows a subtle dismissible badge in the top bar when an update
  is available. The updater verifies the Tauri minisign signature from
  `latest.json` before installing.
- **Browser / PWA:** browser builds cannot self-update; a deployed web build
  picks up the latest bundle automatically, and desktop builds use GitHub
  Releases.

**Terminal updates**

Re-running these commands upgrades to the newest GitHub Release. Each script
downloads the release asset, verifies it against `SHA256SUMS.txt`, and installs
or updates in place. Review a script before piping it to a shell:

```sh
# macOS — replaces /Applications/Goosh.app (use --dest <dir> for another location)
curl -fsSL https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-macos.sh | bash

# Windows (PowerShell) — runs Goosh-Windows-x64-setup.exe /S silently; add -Msi for msiexec /qn
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-windows.ps1 | iex"
```

Scripts from a clone support `--version vX.Y.Z` and `--dry-run` (macOS) or
`-Version vX.Y.Z` and `-DryRun` (Windows). Browser users install the PWA from
the web build or serve `Goosh-web.zip`.

**macOS signed releases:** Tauri's updater always verifies a minisign signature
on the update package (separate from Apple Developer ID signing and
notarization, and it cannot be disabled). Tagged releases are gated on a
Developer ID Application signature, notarization, stapling, and Gatekeeper
verification for both the app and DMG; if the required Apple secrets are
missing, the release fails closed instead of publishing an unsigned installer.
Locally built unsigned development apps can still check, download, and install
updates, but macOS Gatekeeper may warn when they launch; use **System Settings
→ Privacy & Security → Open Anyway** if prompted.

**Signing and verification policy:** tagged `v*` releases require macOS
Developer ID signing + notarization + stapling, Windows Authenticode signing,
and Tauri updater minisign signatures. The release workflow verifies signatures,
the updater manifest (`latest.json`), and `SHA256SUMS.txt` before publishing and
fails fast with a list of missing repository secrets if credentials are absent.
Release notes report the signing status of each build. Unsigned local/CI
development builds still work (see [`apps/desktop/README.md`](apps/desktop/README.md));
a manual build-only dry run dispatched with `allow_unsigned=true` attaches
clearly marked unsigned preview artifacts to the workflow run and never creates
a GitHub Release. Android/Flutter remains a frozen legacy source tree and the
existing legacy release job, if it still emits `Goosh-Android.apk`, is
unsupported and not part of the signed desktop release gate. Signing setup,
required secrets, rotation, and verification commands are documented in
[`docs/releasing.md`](docs/releasing.md). Release assets published before this
signing gate may be unsigned; check the release notes or verify locally with
the commands in `docs/releasing.md`.

## Features

- **Markdown notes** with a first-class editor and rendered preview:
  create notes from the sidebar, Library, or command palette, edit in
  CodeMirror with debounced local autosave, preview CommonMark/GFM headings,
  emphasis, lists, task lists, blockquotes, code fences, links, images, and
  tables, tag notes, and list/open/delete them alongside books in the Library.
  Notes are stored in the same local document store as books and are included
  in backups.
- **Quick capture:** desktop registers a configurable system-wide shortcut
  (default `Cmd+Shift+Space` on macOS, `Ctrl+Shift+Space` on Windows/Linux) that
  opens a small standalone always-on-top window to capture a title, Markdown
  body, and tags offline into the personal library with the `quick-capture`
  tag. Drafts survive dismissal, `Ctrl/Cmd+Enter` saves, and shortcut
  registration failures never block launch; configure or reset the shortcut in
  **Settings → Vault & Capture**. The in-app **Quick capture** command works on
  web and desktop without the global shortcut.
- **Obsidian-compatible vault import/export** in **Settings → Vault & Capture**
  (also command palette): import a vault ZIP on web or a folder on desktop with
  YAML frontmatter (`title`, `aliases`, `tags`, dates), folders, wikilinks,
  inline `#tags`, and referenced raster images; conflict handling offers skip
  (default), import as copy, or explicit overwrite of personal Markdown notes
  (shared/cloud data is never overwritten). Export selected personal Markdown
  notes and referenced images as a portable Markdown vault (ZIP on web, a new
  `Goosh Vault` folder on desktop) that re-imports into Goosh. Hidden vault
  config (`.obsidian/`, `.trash/`), OS junk, traversal/symlink escapes,
  decompression bombs, unselected/private data, highlights/annotations/study
  data, settings, and keys are excluded. See [`docs/interop.md`](docs/interop.md).
- **Web clipping extension and `/import` receiver:** the **Goosh Web Clipper**
  Manifest V3 extension (`apps/extension`) clips the current page selection or
  a clean article view into conservative Markdown with safe frontmatter
  (title, source URL, clipped date, tags, optional author/published date). One
  click **Save to Goosh** opens `<your Goosh app>/import#clip=…` with a
  self-contained gzip+base64url payload in the URL fragment (no server;
  uncompressed `&z=0` fallback; 500k-character Markdown / 1M-character payload
  caps); **Download .md** and **Copy Markdown** are offline fallbacks. The
  extension requests only `activeTab`, `scripting`, and `storage`—no host
  permissions, content scripts, remote code, analytics, or network requests—
  and injects its extractor only when you click. `/import` reviews the clip
  (editable title/tags, inert safe preview with remote images not fetched,
  source hostname link), never overwrites a duplicate title (offers a `(2)`
  copy), clears the fragment from the address bar after reading, and imports a
  normal personal Markdown note through the existing store path so it is
  searchable, linked, backed up, and available offline. `/import/clip` and
  error states offer a manual paste-Markdown fallback. See
  [`docs/extension.md`](docs/extension.md).
- **Send to note / Open source:** send a highlighted passage from the reader
  into a new note or append it to an existing note as a blockquote with a
  stable source reference, then jump back to the passage from the note.
- **Library-wide local search** at `/search` (also in the sidebar and command
  palette): searches every stored PDF passage and Markdown note offline with
  case- and diacritic-insensitive matching, prefix terms, quoted phrases, AND
  semantics, and safe handling of query punctuation/operators. Filter by
  format, tag, or collection (including `format:`, `tag:`, and `collection:`
  query tokens), scan grouped Notes/Documents/Passages results with match
  highlighting and keyboard navigation, and jump to the exact reader passage or
  note. The browser persists a versioned MiniSearch index in IndexedDB
  (`searchIndex`); desktop uses SQLite FTS5 with BM25 ranking. In-book search
  remains available in the reader.
- **In-browser reading** with reflowed chapters, figures, paginated or
  continuous scroll, original-page view, page thumbnails, and the three Rosé
  Pine themes: Rosé Pine Moon (default), Rosé Pine, and Rosé Pine Dawn.
- **PDF import** by picker or drag-and-drop, in-book search, and coverage
  indicators.
- **Text Filter and margins** — per-book rules to skip brackets, URLs,
  superscripts/subscripts, vertical text, headers/footers/footnotes, figures,
  captions, tables/charts, and math formulas, plus top/bottom/left/right margin
  cropping. Filtered offsets stay aligned with stored highlights and narration.
- **Device/browser speech and bring-your-own-key cloud TTS** via OpenRouter or
  ElevenLabs. Device speech works offline; cloud TTS sends only the passage being
  narrated to your chosen provider using your API key. Includes word-level
  progress where timings exist, pronunciation dictionary, voice cast, pitch,
  pauses, playback speed, sleep timer, and confirmed offline audio downloads.
- **Local-first storage** — browser IndexedDB (`goosh-web`, schema v6 with
  v4→v5 and v5→v6 migrations) and desktop SQLite (`goosh.sqlite3`, versioned
  migrations).
  Library data, Markdown notes, extraction artifacts, covers, annotations, and
  narration caches stay on your device.
- **Collections, reading queue, highlights, notes, bookmarks, and exports**
  (Markdown/JSON annotation exports plus versioned backup/restore).
- **On-device OCR** for scanned PDFs: Tesseract.js in the browser and desktop
  webview. English/Latin text, first 120 pages, fully local.
- **Optional invite-only Supabase cloud sync** with email one-time-code or
  password sign-in and Profile account management: syncs the personal workspace
  (document metadata, Markdown note content, tags, links, reading progress,
  highlights/bookmarks/positions, collections, versioned index status, covers
  in a private bucket, non-Markdown source files up to 50 MB in a private
  per-user bucket, and syncable reader/TTS preferences). Extracted
  text/embeddings, reading queue, narration caches, and API keys stay
  device-local. Only invited/admin accounts sync (invited accounts sync free);
  admins manage invite emails in Settings → Profile, and everyone else keeps
  working locally with an invite-required state.
- **Goosh Ask (optional RAG search and cited answers; deferred and off in
  current test builds)** on a self-hosted backend: opt individual books in to
  indexing, then
  search and ask questions across them with grounded answers and clickable
  citations that jump back to the book, page, and section. Only opted-in chunk
  text goes to the configured OpenAI-compatible AI provider; PDFs are never
  uploaded by Ask. Includes a monthly question quota (default 500 grounded
  questions) and explicit per-book consent/removal.
- **Local static site publishing (`/publish`):** select notes, documents and
  collections, preview the generated site in a sandboxed frame, then download
  a ZIP or (on desktop) write a folder. The self-contained site includes
  static pages for every selected format, resolved wikilinks/backlinks, tags,
  collection pages, local images, client-side search and strict CSP — no
  server, account or network connection is required, and unselected content,
  highlights, annotations, settings and keys are never included.
- **Hosted web publishing (`/publish` → Hosted web; Goosh Cloud subscription
  or self-hosted backend):** publish the same explicitly selected static-site
  snapshot to a Goosh URL with public, unlisted, password-protected, or
  workspace-members-only visibility; local preview, versions and rollback,
  automatic rebuild after sync changes, short-lived member links, strict CSP /
  security headers, server-side manifest/path validation, and unpublish that
  purges all versions/files. Free local static export stays unchanged. See
  [`docs/publishing.md`](docs/publishing.md).
 - **Cloud knowledge sync + server Graph RAG (phase 6, opt-in):** per-user
   workspaces sync notes/links/annotations/collections; explicit per-document
   consent indexes extracted text for server pgvector + tsvector + graph +
   community hybrid retrieval and cited cloud Ask (`kg-ingest`, `kg-retrieve`,
   `kg-ask`). Original files never upload; local retrieval stays default and
   offline. See [`docs/cloud-knowledge.md`](docs/cloud-knowledge.md).
- **Shared workspaces (`/workspaces`; Phase 8a):** a cloud-subscribed host (or
  any authenticated user on a self-hosted backend) can create shared
  workspaces separate from their personal library, invite people with
  expiring single-use links bound to an optional email, manage owner/editor/
  commenter/viewer roles, rename, and delete. Invite links are shown once and
  stored only as SHA-256 hashes; invited free accounts can join. Hosted shared
  workspaces pause for everyone if the host's entitlement lapses, while local
  libraries stay intact. Phase 8b adds shared-note co-editing: Yjs CRDT edits
  with offline IndexedDB persistence and merge-on-reconnect, live presence and
  cursors over private Realtime channels, block-anchored comments (replies,
  resolve/reopen, tombstones), and materialized Markdown that feeds local
  search (Shared badge/deep link) and static export. Workspace members edit and
  comment; commenters comment only; viewers read only. Shared notes never enter
  personal libraries, backups, sync, or hosted publishing, and cached shared
  data is purged on sign-out/access loss. Phase 8c adds live co-reading rooms:
  an entitled host explicitly starts a room from one selected document, note,
  or shared note (a text-only reading snapshot; original files, annotations,
  and other library items are never shared), members join by room link, and
  guests join anonymously with a display name via a one-time capability link.
  Everyone sees presence, follows the host's live reading/listening position,
  and shares highlights and comments; hosts rotate/revoke guest links, remove
  guests, and close a room to purge all room data. See
  [`docs/collaboration.md`](docs/collaboration.md).
- **Desktop integration** (Tauri): native file dialogs and drag-drop, SQLite
  storage, OS keychain for API keys/sessions, native macOS/Windows text-to-speech,
  native save dialogs for backups/exports, a configurable global quick-capture
  shortcut with a standalone capture window, and guarded native vault folder
  reads/writes with symlink and traversal checks.

![Goosh Home on a narrow screen](docs/images/home-narrow.png)

## Quick start

Prerequisites: Node 22+ and pnpm 12+ for browser/desktop; Rust 1.92+ for the
desktop app and Rust workspace checks. The Rust core alone only needs Rust. No
Flutter or Android tooling is required for the supported surfaces.

### Web app

From the repository root (pnpm workspace):

```sh
pnpm install --frozen-lockfile
pnpm -C apps/web dev        # local dev server (http://localhost:5173)
pnpm -C apps/web typecheck  # strict TypeScript check
pnpm -C apps/web test       # Vitest unit tests
pnpm -C apps/web build      # production PWA build in apps/web/dist
pnpm -C apps/web preview    # preview the production build
```

The build is fully static and can be hosted anywhere over HTTPS. Copy
[`apps/web/.env.example`](apps/web/.env.example) to `apps/web/.env.local` only
if you want optional Supabase sync; leave it out for a fully local install.

### Web clipping extension

```sh
pnpm -C apps/extension typecheck
pnpm -C apps/extension test
pnpm -C apps/extension build     # loadable unpacked extension in apps/extension/dist
```

Load `apps/extension/dist` unpacked from `chrome://extensions` (Developer mode)
and set your Goosh app URL in the extension options. See
[`docs/extension.md`](docs/extension.md).

### Desktop app (Tauri 2)

macOS build (verified on macOS with Xcode Command Line Tools and Rust 1.92+):

```sh
pnpm install --frozen-lockfile
pnpm -C apps/desktop tauri build    # runs the web build, then bundles Goosh.app/.dmg
scripts/build-desktop.sh            # local unsigned helper (disables updater artifacts without a key)
```

Windows builds use the same Tauri project with MSVC Build Tools, Rust
`x86_64-pc-windows-msvc`, and WebView2; full host steps and artifact paths are
in [`apps/desktop/README.md`](apps/desktop/README.md). Evidence:
`target/release/bundle/macos/Goosh.app`, `target/release/bundle/dmg/`, and on
Windows `target\release\bundle\msi\` / `nsis\`.

### Frozen Flutter / Android sources (not in current scope)

`lib/`, `android/`, `test/`, `integration_test/`, `web/`, and `pubspec.yaml`
remain in the repository as frozen Flutter/Android sources until a separate
archive decision. They are not a supported surface: don't build, test, or
document them as current behavior, and don't add Flutter work to CI. The app
package name `pagevoice` is preserved with those sources; see
[Technical identity](#technical-identity).

### Shared Rust core

```sh
cargo test -p goosh-core
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

The committed WASM artifacts live in `apps/web/src/wasm/goosh-core/`; rebuild
instructions and parity/benchmark notes are in
[`crates/goosh-core/README.md`](crates/goosh-core/README.md).

### Docs site

`site/index.html` is static HTML/CSS with bundled fonts and no scripts or
external requests:

```sh
python3 -m http.server -d site 8000
# open http://localhost:8000
```

## Privacy, storage, and keys

- **Local by default:** no account is required and there is no telemetry. Fonts,
  icons, PDF.js workers, OCR assets, and the PWA shell are served locally.
- **Local storage and compatibility:** the browser uses IndexedDB database
  `goosh-web` (v9, migrating v4 libraries in place to the unified `documents`
  store with `documentId` anchors, v5–v8 derived search/knowledge/retrieval
  stores, and v9's lightweight `documentMeta` listing rows backfilled from
  existing documents); the desktop app uses SQLite `goosh.sqlite3` under the
  app data directory with versioned migrations. Storage keys and database names
  are kept stable so existing saved libraries, annotations, and notes keep
  working.
- **Bring your own keys:** cloud TTS keys are entered in Settings → Narration and
  stored in the OS keychain on desktop, encrypted with AES-GCM using a per-device
  key in the browser (or an obfuscated local fallback where WebCrypto is
  unavailable). Keys never enter IndexedDB/SQLite, sync payloads, backups,
  exports, or logs. Never place provider keys in env files.
- **Device speech:** macOS `say` / Windows SAPI on desktop and browser Web
  Speech where available; no network is needed.
- **Cloud TTS:** opt-in. Only the current passage is sent to OpenRouter or
  ElevenLabs using your key, and those providers bill your account directly.
  Offline downloads require an explicit confirmation before making network
  calls.
- **Optional sync:** only when you configure a Supabase project and sign in.
  Markdown notes sync inline in the knowledge sync tables. Original
  non-Markdown source files (PDF, EPUB, DOCX, HTML, text, image; up to 50 MB)
  are uploaded to the private `book-sources` bucket at
  `<user_id>/<book_hash>`, isolated per user by RLS (`auth.uid()` folder plus
  `has_sync_access()`), so another signed-in device can download and extract
  the same book. While signed in, the app pulls remote uploads and deletions
  in the background every ~20 seconds (and immediately when the window becomes
  visible/focused or reconnects), so another device's changes appear without
  pressing Sync now. Extracted text/embeddings, reading queue, caches, and API
  keys stay device-local. The Supabase anon key is a public client key; never
  put a `service_role` key in the web or desktop app.
- **Optional Ask (RAG):** nothing leaves the device for Ask unless you opt a
  book in. Indexing sends only that book's extracted chunk text (never the PDF,
  highlights, notes, positions, or keys) to the configured AI provider and the
  RAG tables; removing a book deletes its chunks. Hosted Ask requires an active
  Ask entitlement; self-hosters configure their own provider key server-side
  and enable the client with `VITE_GOOSH_ASK_ENABLED=true`.
- **Web clipping stays local:** the Goosh Web Clipper extension reads only the
  active tab when you click, requests only `activeTab`, `scripting`, and
  `storage`, and bundles no remote code, analytics, or telemetry. Clip
  payloads travel in the URL fragment (`/import#clip=…`) or as
  downloaded/pasted Markdown; the receiver decodes and previews locally, never
  executes or fetches clip content (remote images stay placeholders/links),
  clears the fragment from the address bar after reading, and stores normal
  personal notes in the existing local document store. See
  [`docs/extension.md`](docs/extension.md).

See [`docs/self-hosting.md`](docs/self-hosting.md) for the full self-hosting
guide (Supabase project setup, migrations, invite-only sync bootstrap,
email OTP/password/recovery/email-change templates, env vars for browser and
desktop, hosting, and security notes).

## Self-hosting and the paid cloud

Goosh is free to run yourself. The repository ships everything needed to build
and self-host the browser app, desktop app, and optional Supabase sync backend.
The code in this repository stays open source under AGPL-3.0-only.

> **Deferred for now:** hosted cloud sync/billing and the Goosh Ask (RAG) tier
> are not enabled or promoted in the downloadable test builds, and no hosted
> backend configuration is baked into releases. The operator code and docs
> remain in the repository for self-hosting and future hosted use.

Planned (deferred) hosted tiers: **Free / self-host** at $0 (full app, unlimited
books, BYO speech keys or device voice, local storage; cloud sync is
invite-only — invited accounts sync free and admins manage invites from
Settings → Profile; self-hosting Supabase is free); **Goosh Sync** at
$3.99/month or $39/year (hosted Supabase sync of library metadata, annotations,
positions, and settings across devices with email one-time-code or password
sign-in; cancel anytime); and **Goosh Ask** at $9.99/month or $99/year
(everything in Sync plus library-wide search and grounded, cited answers over
books you opt in to indexing, with a monthly question quota — default 500
grounded questions).
Billing is handled by Paddle as merchant of record. The repository ships the
pgvector schema, RAG edge functions, web Ask UI, operator configuration, and
local mock provider tests; self-hosters can run the same backend with their own
AI provider key, and production accounts/keys are supplied by the operator.

See [`docs/self-hosting.md`](docs/self-hosting.md),
[`docs/hosted-cloud.md`](docs/hosted-cloud.md),
[`docs/rag-ask.md`](docs/rag-ask.md), and
[`supabase/README.md`](supabase/README.md).

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/web/` | React + TypeScript + Vite web app / PWA (lead surface) |
| `apps/desktop/` | Tauri 2 desktop shell (`src-tauri/` Rust backend) and build docs |
| `apps/extension/` | Goosh Web Clipper Manifest V3 extension (load unpacked from `dist/`) |
| `packages/clip-format/` | Shared clip payload encode/decode + safe frontmatter module |
| `crates/goosh-core/` | Shared pure Rust core (WASM + native) with parity fixtures |
| `lib/`, `android/`, `test/`, `integration_test/`, `web/`, `pubspec.yaml` | Frozen Flutter/Android sources (not in current scope; kept until a separate archive decision) |
| `site/` | Static Goosh docs/marketing site |
| `supabase/` | Optional invite-only sync + knowledge + RAG migrations, RLS/entitlement/RAG/KG/invite tests, billing + RAG + KG + invite admin edge functions, local config, email templates, `profile-update`, and `delete-account` |
| `docs/` | Self-hosting guide, hosted-cloud, Goosh Ask (RAG), and Cloud Knowledge (sync + Graph RAG) operator/API guides, and README screenshots |
| `scripts/` | Desktop build helper, release preflight and version helper (`release-preflight.sh`, `release.sh`), macOS release signing/notarization/verification (`macos-release.sh`, `verify-macos-release.sh`), Windows Authenticode verification (`verify-windows-release.ps1`, `verify-windows-signatures.mjs`), release asset/updater signature verification (`verify-release-assets.sh`, `verify-updater-signatures.mjs`), updater manifest/checksum generation, deterministic web packager, terminal update installers (`install-macos.sh`, `install-windows.ps1`), release script tests (`scripts/tests/`), and secret scan |
| `.github/workflows/` | CI for web, Rust, and desktop bundles |

## Documentation

- [`PRODUCT.md`](PRODUCT.md) — product context, local-first truth, and platform
  scope (engineering/product notes).
- [`DESIGN.md`](DESIGN.md) — Margin design system and accessibility commitments
  (design/engineering notes).
- [`apps/web/README.md`](apps/web/README.md) — web architecture, env vars, OCR,
  TTS, sync, and verification notes.
- [`apps/desktop/README.md`](apps/desktop/README.md) — Tauri architecture,
  storage, native TTS contract, prerequisites, and macOS/Windows build steps.
- [`crates/goosh-core/README.md`](crates/goosh-core/README.md) — core modules,
  parity fixtures, WASM build, and benchmarks.
- [`docs/accessibility.md`](docs/accessibility.md) — WCAG 2.2 AA approach,
  automated axe/contrast coverage, Phase 9c fixes, manual keyboard/200% zoom/
  screen-reader checklist, and known limitations.
- [`docs/performance.md`](docs/performance.md) — reproducible 10k-document scale
  benchmark methodology, before/after measurements, targets, desktop FTS5
  numbers, and known limits.
- [`docs/extension.md`](docs/extension.md) — Goosh Web Clipper extension
  (permissions/privacy, clip modes, payload format, caps and bounded inflate,
  Save to Goosh fragment flow, Download/Copy fallbacks, `/import` review and
  duplicate handling, manual paste fallback, limitations) and build/load steps.
- [`docs/self-hosting.md`](docs/self-hosting.md) — self-hosting the optional
  Supabase sync backend and static builds.
 - [`docs/hosted-cloud.md`](docs/hosted-cloud.md) — operator guide for the paid
   Goosh hosted cloud: Supabase Pro, invite-only sync + entitlements, Paddle
   products/webhooks/env, edge functions, email
   OTP/password/recovery/email-change templates, grace/cancellation/deletion
   policy, and security.
- [`docs/collaboration.md`](docs/collaboration.md) — shared workspaces (Phase
  8a–8c): roles, invite-link security/lifecycle, hosting entitlement/self-host
  parity, Yjs co-editing/offline merge/compaction, private Realtime topics,
  comments and anchors, shared-note search/static export, live co-reading
  rooms (snapshot boundary, guest capability links and HMAC sessions, follow
  and listening, moderation, caps/rate limits, purge), and what remains out of
  scope.
- [`docs/rag-ask.md`](docs/rag-ask.md) — Goosh Ask (RAG) plans/quota, privacy
  and data flow, ingestion lifecycle, deletion/retention, provider setup, edge
  function API boundary, self-hosting, and testing commands.
- [`docs/releasing.md`](docs/releasing.md) — operator release procedure:
  version bumps (`scripts/release.sh`), changelog, tagging, the fail-closed
  signed release workflow, required Apple/Windows/updater secrets and how to
  obtain/rotate them, verification commands, updater feed (`latest.json`),
  checksum verification, terminal update scripts, troubleshooting, and current
  verification status.
- [`CHANGELOG.md`](CHANGELOG.md) — release notes and notable changes
  (Keep a Changelog format).
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — setup, branch/commit/PR flow, and
  required checks per surface.
- [`SECURITY.md`](SECURITY.md) — private vulnerability reporting and
  no-secrets rules.
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — Contributor Covenant 2.1.
- [`site/index.html`](site/index.html) — static project site.

## Continuous integration

Workflows run on pull requests and pushes without any secrets or env files:

- [`.github/workflows/ci.yml`](.github/workflows/ci.yml) — web (frozen install,
  typecheck, test, build, release script tests) and Rust (`fmt --check`,
  `clippy -D warnings`, workspace tests) with pinned stable toolchains and
  caches. Flutter/Android jobs are not part of CI while those sources are frozen.
- [`.github/workflows/desktop-build.yml`](.github/workflows/desktop-build.yml) —
  Tauri bundles for macOS (arm64) and Windows (x64), uploading `.app`/`.dmg` and
  `.msi`/`.exe` artifacts.
- [`.github/workflows/release.yml`](.github/workflows/release.yml) — tag-driven
  fail-closed release pipeline (`v*`) building macOS, Windows, and web artifacts
  (plus the unsupported frozen legacy Android job): preflight requires signing
  secrets, version/tag agreement, a non-empty changelog section, and valid
  Tauri/updater config; macOS builds are signed, notarized, stapled, and
  verified; Windows installers are Authenticode-signed and verified; updater
  signatures, `latest.json`, and `SHA256SUMS.txt` are verified before publishing
  and the uploaded release is re-verified; stable versionless asset names are
  preserved. Manual build-only dry runs may attach marked unsigned preview
  artifacts with `allow_unsigned=true` and never publish. See
  [`docs/releasing.md`](docs/releasing.md) for the operator procedure.

## Technical identity

Goosh was formerly named PageVoice. To preserve existing installs and saved
libraries, some internal identifiers deliberately remain unchanged:

| Identifier | Value | Why kept |
| --- | --- | --- |
| Frozen Flutter/Android identifiers | `com.pagevoice.pagevoice`, `pagevoice` | Kept with the frozen Flutter sources (not in current scope) so a future archive/restore does not break their internal identity. |
| Frozen Flutter widget/token class names | `PageVoiceApp`, `PageVoiceTokens`, `PageVoiceMark`, etc. | Kept with the frozen sources; no user-visible impact. |
| Browser IndexedDB name | `goosh-web` (already Goosh) | Stable storage key; v4→v5 and v5→v6 migrations preserve existing libraries, notes, and annotations. |
| Supabase local `project_id` | `pagevoice` | Local CLI identifier only; keeps local dev volumes stable. Deployed project name is your choice. |
| Migration filename | `20261219000001_pagevoice_sync.sql` | Applied migration history; never rename an existing migration. |

User-visible names, package manifests, desktop identifiers (`com.goosh.app`),
docs, and site copy use **Goosh**.

## License

Goosh is licensed under the **GNU Affero General Public License v3.0 only**
(`AGPL-3.0-only`). The full license text is in [`LICENSE`](LICENSE).

What this means in practice:

- You can use, study, modify, and self-host Goosh for free, including running an
  unmodified copy for yourself or your organization.
- If you modify Goosh and make it available to users over a network (or
  distribute it), you must offer those users the corresponding modified source
  code under the AGPL (including any modifications you deployed).
- The open-source client, shared core, and self-hosted sync schema remain AGPL.
  The operator code and docs for the paid hosted Goosh Cloud service live in
  this repository; production accounts/keys are supplied by the operator.
- Contributions are accepted under the same license. See
  [`CONTRIBUTING.md`](CONTRIBUTING.md).

Third-party assets retain their own licenses (for example, Literata and Atkinson
Hyperlegible under the SIL Open Font License; see the license files next to the
bundled fonts in `apps/web/public/fonts/`, `site/fonts/`, and `assets/fonts/`).
