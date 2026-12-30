# Changelog

All notable changes to Goosh are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Release notes for a tag `vX.Y.Z` are taken from the matching section below.

## [Unreleased]

## [0.68.2] - 2026-12-29

### Added

- **Spoken-line highlight and underline:** the sentence being read is highlighted
  and underlined by default in all reader themes, with a new
  **Settings → Reading → Highlight spoken line** toggle that syncs with reader
  preferences and backups.
- **Read from here:** selecting text in the PDF or text reader offers
  **Read from here**, starting narration at the sentence containing the
  selection; headings get a headphones control that starts reading there.

### Changed

- **Collapsible contents:** chapter groups are collapsed by default except the
  active chapter, search temporarily expands matching sections, and the active
  chapter expands as reading moves.

### Fixed

- **Chapter and section extraction:** HTML imports now split on the document's
  dominant heading level, preserve heading-only sections, and recover headings
  when readability rewriting removes them; text-format documents with headings
  derive nested chapter/section listings without needing re-import.

## [0.68.1] - 2026-12-29

### Fixed

- **Desktop cloud sync config:** desktop and signed release builds now require
  `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (environment,
  `apps/web/.env.local`, or `--env-file`) and fail with an actionable error
  naming missing variables instead of shipping a sync-less bundle; explicit
  `scripts/build-desktop.sh --local-only` builds remain available. Release
  preflight and `scripts/macos-release.sh --signed` enforce the same gate, and
  `.github/workflows/release.yml` passes repository `vars`/`secrets` into the
  preflight, macOS, and Windows build steps.

## [0.68.0] - 2026-12-29

### Fixed

- **Two-way Goosh Sync:** synced `books` rows now carry the document `format`
  (`20261229000003_book_format.sql` with filename backfill for legacy rows), so
  a browser-uploaded EPUB/DOCX/HTML/text/image book hydrates with the matching
  extractor on desktop instead of a PDF placeholder. Markdown books stay on the
  existing knowledge sync path.
- **Background sync:** while signed in and visible, Goosh polls for remote
  uploads/deletions about every 20 seconds, syncs immediately when the window
  becomes visible/focused or reconnects, and pauses while hidden/offline.
- **Remote deletions:** tombstones remove local documents, chapters and source
  files (including Tauri app-data source files) and clear or replace the active
  document and stale reader details when the open book disappears.

## [0.67.0] - 2026-12-28

### Added

- **Invite-only cloud sync:** server-enforced email allowlist and admin concept
  (`sync_invites`, `sync_admins`, seeded `nodeautomate@gmail.com` admin) so
  only invited/admin accounts sync library and reading data (metadata, progress,
  highlights, notes, collections, preferences, covers). Invited accounts sync
  free; hosted paid Sync/Ask access is preserved where `hosted_mode = true`.
  Uninvited accounts stay local with an **Invite required** state.
- **Admin invite panel:** Settings → Profile shows list/add/revoke invite
  emails for admins via service-role-only `sync_admin_*` RPCs and
  `sync-invite-list` / `sync-invite-add` / `sync-invite-revoke` edge functions
  with validation, normalization, email-change following, and admin-seed
  protection.
- **Profile settings and account management:** visible Profile section on
  self-hosted and hosted builds with display name, change email (confirmation
  codes, including Secure Email Change double confirmation), set/change/reset
  password, sign out, delete account with confirmation, and cloud-sync access
  state.
- **Optional password authentication:** email one-time codes remain the default;
  password sign-in, forgot-password via Supabase recovery code (`{{ .Token }}`),
  and password setup/change for OTP-only accounts are available without
  redirect callbacks.
- **Auth email templates:** repository recovery and change-email templates with
  `{{ .Token }}`, plus local Supabase config for both; desktop builds can use
  the same public `VITE_SUPABASE_*` env via `apps/web/.env.local` or
  `scripts/build-desktop.sh --env-file`.

### Changed

- **Sync access state in Settings:** Sync & Account and Profile show active
  invited/admin/paid sync or invite-required states; the sync engine pauses
  before network work for uninvited accounts and keeps local dirty data.
- **SQL verification:** existing RLS tests seed self-hosted invites and a new
  `supabase/tests/sync_invites.sql` covers invite/admin gating and email
  changes.

## [0.66.0] - 2026-12-28

### Changed

- **Primary sidebar decluttered:** the sidebar now lists only Home, Library,
  and Search; Retrieve, Publish, Workspaces, Rooms, Reading queue, Collections,
  Review, and Ask moved into a compact More menu in the sidebar footer, which
  shows an active state when one of those destinations is open.
- **Progress folded into Home:** Home now has a Progress tab alongside the
  reading workspace, while `/progress` remains directly reachable from the
  command palette and existing links.

### Fixed

- **Collapsed-rail toggle:** the sidebar collapse/expand button now sits first
  in the sidebar header, keeping it at the top of the collapsed rail.

## [0.65.0] - 2026-12-25

### Added

- **Unified knowledge workspace (browser and desktop):** the library now
  stores one document model across PDFs, notes, and imported formats, with
  local storage migrations that preserve existing libraries, highlights,
  bookmarks, reading positions, and settings. Portable backups (version 3)
  include notes and imported documents while still restoring version 1 and 2
  backups.
- **Markdown notes:** create and edit notes with a Markdown editor and safe
  rendered preview, autosave, tags, and library and command-palette entry
  points. Use **Send to note** from a highlighted passage to capture a quote
  with a source reference, and **Open source** to jump back to the cited
  paragraph.
- **Library-wide search (`/search`):** offline search across notes and PDFs
  with desktop SQLite FTS5 and a persisted browser index, grouped results,
  highlighted snippets, exact-paragraph deep links, keyboard navigation, and
  query operators (`"phrase"`, `tag:`, `format:`, `collection:`) plus filter
  controls. Shared notes appear with a Shared badge and workspace link.
- **Multi-format import and capture:** import Markdown (with frontmatter),
  plain text, HTML, EPUB, DOCX, images with on-device OCR, PDFs, and pasted
  Markdown/HTML; clip a web page on desktop with readable article extraction
  and a stored source URL. Imports run as a cancellable queue with per-item
  errors, and imported documents open in the reflowed reader with contents,
  narration controls, highlights, bookmarks, and reading-position restore.
- **Links, tags, and knowledge graph:** `[[wikilinks]]` with autocomplete,
  preview, unresolved-link note creation, and rename-aware resolution;
  backlinks with context; unlinked mentions; inline `#tags`; and a local
  entity/relation graph built with evidence links back to the source text.
- **Local Graph RAG retrieval (`/retrieve`):** hybrid results combine
  lexical, on-device semantic, and knowledge-graph candidates with reciprocal
  rank fusion, filters, signal ranks, related entities/notes, and graph paths.
  Semantic search uses an opt-in on-device embedding model cached locally for
  offline use (removable in settings). Optional grounded answers can use a
  user-configured local or bring-your-own OpenAI-compatible endpoint with an
  explicit Generate action, citation mapping, and device-only key storage;
  retrieval works without generating an answer.
- **Cloud knowledge sync and server Graph RAG (subscription or self-host):**
  optional workspace-scoped sync for notes, links, annotations, collections,
  and index status; separate per-document consent before any text chunks are
  sent for cloud indexing; server-side hybrid retrieval; and cited cloud Ask
  answers with quota/usage display. Unavailable, unentitled, or offline cloud
  paths fall back to local retrieval, and self-hosted deployments have parity.
- **Static site export (`/publish`):** select notes, documents, and
  collections and export a self-contained static website with rendered pages
  for every supported format, resolved wikilinks/backlinks, tags, collection
  pages, copied image assets, client-side offline search, strict CSP, and no
  remote resources. Preview in a sandboxed frame; download a ZIP on web and
  desktop or save directly to a folder on desktop. Only explicitly selected
  content is included — annotations, reading positions, study data, settings,
  backups, and keys never are.
- **Hosted web publishing:** publish the same explicit selection to a hosted
  Goosh URL with public, unlisted, password-protected, or workspace-members
  visibility; immutable versions with rollback; automatic rebuilds after sync
  changes; and unpublish that removes the published files. Password and
  members-only gates run server-side, and published payloads contain only
  generated site files.
- **Shared workspaces (`/workspaces`):** create shared workspaces, invite
  people with expiring single-use links, and manage members with owner,
  editor, commenter, and viewer roles; invitees join at `/join/:token` and
  can set a display name. Shared-workspace access requires an active host
  subscription on hosted deployments and is included for authenticated users
  when self-hosted; invited members do not need a paid plan.
- **Collaborative shared notes:** edit shared notes together with Yjs CRDTs,
  local offline persistence and merge-on-reconnect, live presence and remote
  cursors, save/connection status, and role-gated read-only editing. Comments
  support block anchors, replies, resolve/reopen, and role-based deletion.
  Materialized shared notes are searchable and can be included in static
  export.
- **Live co-reading rooms (`/rooms`):** a host starts a room from one
  document, note, or shared note with an explicit reading snapshot. Signed-in
  members and guests using a capability link and display name see presence,
  can follow the host's reading or listening position, and can share
  highlights and comments with moderation controls. Closing or expiry removes
  the room and its shared data.
- **Desktop quick capture:** a configurable system-wide shortcut
  (`Command+Shift+Space` on macOS, `Ctrl+Shift+Space` on Windows/Linux by
  default) opens a small standalone capture window with title, Markdown body,
  and tags; drafts autosave, and in-app capture is also in the command
  palette. Saved captures go into the personal library through the normal
  note, search, graph, and retrieval paths.
- **Obsidian vault interop:** from Settings → Vault & Capture, import an
  Obsidian vault (ZIP on web, folder on desktop) and export selected Markdown
  notes (ZIP on web, folder on desktop). Imports preserve frontmatter,
  aliases, tags, wikilinks, and images inlined as attachments, with skip,
  import-as-copy, or overwrite conflict policies; exports write compatible
  Markdown, frontmatter, wikilinks, and referenced images.
- **Goosh Web Clipper extension and `/import` receiver:** a Manifest V3
  extension built and loaded unpacked from `apps/extension` clips the page
  selection or a clean article to Markdown with safe frontmatter. It requests
  only `activeTab`, `scripting`, and `storage` permissions, has no host
  permissions, content scripts, background worker, or telemetry, and reads
  the active tab only when you open the popup. Save to Goosh opens
  `/import#clip=...` for an inert preview with editable title and tags,
  duplicate-as-copy protection, and import as a normal personal note; download
  `.md` and copy fallbacks are included, and `/import/clip` accepts pasted
  Markdown. Clip data stays in the URL fragment and is removed from the
  address bar after reading.
- **Release verification tooling:** release preflight now checks tag/version
  agreement across every surface, a non-empty changelog section, Tauri and
  updater configuration, workspace cleanliness, and required credentials.
  Signed release jobs verify macOS code signatures, notarization, and
  stapling, Windows Authenticode signatures, updater signature/manifest
  pairing, deterministic web-bundle contents, and `SHA256SUMS.txt` before and
  after publishing. Missing Apple/Windows signing or updater secrets fail
  closed instead of publishing unsigned artifacts; unsigned local preview
  builds remain documented separately.

### Changed

- Goosh now targets the browser/PWA and desktop (macOS/Windows) surfaces;
  Flutter/Android sources and their legacy CI path are frozen and out of
  current scope.
- Cloud features remain opt-in and entitlement-gated, and local-first use
  requires no account, backend, or network connection.

### Fixed

- At 10,000-document scale, startup and list views no longer load every
  document body; libraries and sidebar lists page with a Show more control,
  search and knowledge persistence update incrementally in the background,
  and desktop FTS5 full rebuilds no longer rescan the index per document.
  10,000-document benchmark and regression coverage were added.
- Accessibility pass for WCAG 2.2 AA targets: route titles, skip link and
  landmark structure, labelled dialogs with focus trap/restore, keyboard
  tabs and command palette semantics, visible focus rings, reduced-motion
  scrolling, accessible names for icon controls, bounded list rows, and
  contrast fixes across Rosé Pine themes. Automated axe/contrast checks and
  manual keyboard, zoom/reflow, and screen-reader checklists were added.

## [0.64.0] - 2026-12-24

### Changed

- **Player progress percentage:** the narration transport subtitle now shows chapter plus whole-book content percentage instead of a `Sentence N of M` counter, updating as sentences and chapters advance.
- **Voice source moved to More:** the provider chip is gone from the player bar; the same configured provider, voice/model, explanation, and not-configured status remain available from the More menu’s Voice source entry and dialog.

### Added

- **Study progress dashboard (`/progress`):** a gamified progress page driven only by real study data — level and XP with milestones, current and longest streak, active days, a 26-week activity heatmap, solved/mastery donut with per-language split, per-book and per-chapter mastery, skill bars, recent activity, and a Review-due call to action, with an empty state for new readers.
- **Study target picker and in-book exercises:** the Chapter Check dialog now lets you pick any chapter or section as the study target (plus "everything up to here" for that target), detects in-book exercises and problems as the primary question source, and uses existing book solutions as reference answers and explanations.
- **Spaced review foundation (web and desktop):** submitting a Chapter Check now adds its questions to a local spaced-repetition queue with an SM-2-style scheduler, a `/review` session (multiple choice, true/false, written answers, and coding workspace with test suggestions), rating Again/Hard/Good/Easy, session summary, and empty/caught-up states. Home, the sidebar, and the command palette link to the queue. Review cards and events live in IndexedDB/SQLite, cascade with book deletion, and are included in backup version 2 (version 1 backups still restore).
- **Contents search:** the docked and narrow Contents views now have a labelled search field with clear button and result count, case- and diacritic-insensitive filtering that preserves nesting and navigation, Escape-to-clear focus handling, and an empty state.

### Fixed

- **Study question fallback:** when coding exercises cannot be generated or validated, a Chapter Check no longer fails — it adapts to multiple choice, true/false, short-answer, and long-answer questions, with rubric-based reference answers.

## [0.63.0] - 2026-12-24

### Added

- **Zen mode:** distraction-free full-screen reading hides the app top bar, library rail, bottom player, reader toolbar, and page/chapter chrome across all Rosé Pine themes and widths. Enter from the reader toolbar or `F`; exit with Esc, the visible Exit Zen control, or the command palette. Keyboard, page-turn keys, horizontal wheel, and swipe navigation stay active.
- **Chapter Check coding workspace:** each coding exercise is a single editor (no Code/Notebook tabs or plain-text toggle) with Run, Submit, Format, Reset, Previous/Next, visible expected output, an inline Your work / Solution toggle after submission, and a solved status that clears when the code changes. SQL exercises can preview tables, column types, row counts, and sample rows with the raw schema collapsed behind Show database schema. Format supports Prettier for JavaScript/TypeScript, sql-formatter for SQLite SQL, Ruff WASM for Python, and native gofmt/rustfmt on desktop.
- **Effect service layer:** added `effect` 4.2.2 and a shared `src/lib/effect/` runtime with typed failures, Schema helpers, retry schedules, and abort/fiber adapters (documented in `docs/effect.md`). The Study provider, question generation, and coding runner/SQL-inspection/formatting services now run on Effect with scoped worker lifecycles, interruption, timeouts, and bounded concurrency, keeping existing promise APIs at the React boundary.

### Changed

- **Book side drawer removed:** the persistent right-hand Book context panel and its reserved column are gone on every route, giving the reading and library surface the full width.
- **Contents never covers the reading sheet:** Contents docks in-flow beside the page when the container is wide enough and opens as a dedicated full-width view on narrow widths. Pinned Contents stays coordinated with the in-flow panel, and bookmarks/highlights/export remain available in Contents.
- **Python exercises on desktop use uv:** Python coding exercises run in a uv-managed environment in a sanitized temporary directory with timeouts, output caps, cancellation, and cleanup, falling back to the bundled Pyodide sandbox when uv is unavailable.

### Fixed

- **Study exercise language:** coding exercises are only offered in languages evidenced by the chapter's code blocks (TypeScript preferred over JavaScript), so TypeScript material no longer receives Python exercises.
- **Coding prioritization and solutions:** code-bearing chapters prioritize hands-on coding exercises (at least half of the check when requested), coding exercises appear first, and every submitted question now shows its solution — correct answer, explanation, common mistake, reference answer or reference solution, and source link.
- **Study provider copy:** the Chapter Check launcher no longer claims questions stay on-device; the setup dialog names the configured Study LLM provider, model, and endpoint.
- **Reader paged navigation:** horizontal wheel and touch swipe turn pages in single and two-page layouts without interrupting normal vertical reading.

## [0.62.0] - 2026-12-23

### Changed

- **Rosé Pine Moon is the default theme.** Fresh installs now start with Rosé Pine Moon across the reading surface and app chrome; Rosé Pine and Rosé Pine Dawn remain selectable.
- **Contents study entry:** replaced every per-entry Study/Up-to-here button with one Study action in the Contents header for the current chapter, opening the Chapter Check setup with This chapter or Everything up to here. Front matter keeps the action disabled with a clear explanation.

### Fixed

- **Library sidebar hover actions:** Play and More now sit in reserved trailing space so they no longer cover long titles, authors, or reading status, in expanded and collapsed states.
- **Chapter Check material quality:** front matter and non-instructional sections no longer show a check card or contribute questions; author-stated learning objectives and key takeaways are prioritized; code-bearing material is sampled first, TypeScript is preferred over JavaScript when both are present, and coding exercises now reach the workspace reliably or report that coding is unavailable.

### Added

- **Study from Contents (web and desktop):** every contents entry now has an
  accessible Study action for that chapter, plus an Everything up to here
  action when earlier chapters exist. Both open the Chapter Check setup with
  the target chapter and scope already selected, without navigating away from
  the current page; the chapter-end Check yourself card still works.

### Changed

- **Rosé Pine themes:** Goosh now ships the three official Rosé Pine themes —
  Rosé Pine (default), Rosé Pine Moon, and Rosé Pine Dawn — across the reading
  surface and app chrome (web, desktop shell, and Flutter client). The separate
  dark/light chrome toggle is removed because the selected theme now styles
  both. Legacy persisted, synced, backup, and imported values migrate
  gracefully (`night` → Rosé Pine; `paper`/`sepia` → Rosé Pine Dawn) without
  losing reading positions or other settings, and every theme pairing is
  covered by WCAG AA contrast checks.

### Fixed

- **Long Chapter Check scopes:** "Everything up to here" now samples every
  chapter in scope within the length limit in reading order, asks for questions
  in bounded chapter-grouped calls, isolates coding exercises from objective
  questions, retries once with a shorter request when output is short, and
  accepts either short citation ids or known real paragraph ids. Long PDFs no
  longer fail with "The provider did not return enough usable questions."

## [0.5.0] - 2026-12-23

### Added

- **Chapter Check hands-on coding (web and desktop):** chapters whose material
  contains code can mix in LeetCode-style coding exercises in JavaScript,
  TypeScript, Python, Go, Rust, or SQL. Each exercise opens a split workspace
  with a lazy-loaded CodeMirror 6 editor, public sample tests, a Marimo-like
  notebook scratchpad (shared JS/TS/Python namespace or one in-memory SQLite
  database, optional reactive reruns), and persisted drafts that survive
  reload. Reference solutions are validated locally before an exercise is shown;
  failed references get one model repair and are otherwise replaced by an
  objective question. Submission runs public and hidden tests locally, records
  per-question results, and offers opt-in explanations and AI reviews. Browser
  builds run JS/TS/Python/SQL in disposable Web Workers with vendored Pyodide
  and sql.js assets; desktop builds add Go/Rust through a restricted local
  toolchain command. Settings → Study shows runner availability, and none of the
  runners receive the Study API key.
- **Cloud voice preview and model costs:** Settings → Narration previews the
  selected OpenRouter or ElevenLabs model voice (the alternate Voice cast
  voice preview also works for both providers), and shows each speech model's
  estimated price with its source, unit, and billing caveat. OpenRouter prices
  come from its speech pricing catalog; ElevenLabs uses a dated published list
  price table with credit differences.

### Fixed

- **PDF import latency:** imports no longer stall for 2.5 seconds per PDF.js
  image object that resolves in the document-wide object store, and page text
  extraction now runs with bounded concurrency. Scanned PDFs are rejected
  before image/cover work, covers are JPEG-encoded off the main thread, and
  IndexedDB book-detail writes are pipelined in one transaction.

## [0.4.0] - 2026-12-23

### Added

- **Chapter Check foundation (web and desktop):** Settings → Study accepts an
  OpenAI-compatible provider URL, model, and device-local encrypted API key.
  At the end of every chapter the reader offers a "Check yourself" card for
  this chapter or everything up to here, with 5, 8, or 10 generated questions
  mixing multiple choice, true/false, and short answer. Attempts save locally
  and resume after reload; objective questions grade locally, results can
  request explanations and short-answer feedback with source links and deep
  links back to the cited paragraph.

## [0.3.0] - 2026-12-22

### Added

- **Voice previews in Settings:** listen to a short sample of the selected
  Device speech voice and the alternate Voice cast voice before starting
  playback.

### Changed

- **Calmer web and desktop UI pass:** decluttered the Home and Library
  screens, reduced reader toolbar actions with overflow menu, collapsed the
  right context rail by default, and removed heavy gradients, nested cards,
  and glow effects in favor of the Ink & Chalk token system with stronger
  contrast, spacing, and typography.

### Fixed

- Right "Book context" panel no longer scrolls horizontally and its
  collapse/expand chevrons point the correct way.
- Library filter chips no longer duplicate sidebar navigation actions
  (Collections, Reading queue).
- "Install app" is hidden inside the desktop app and shown only in the browser
  version.
- Improved contrast for placeholder and next-section text, and corrected
  settings heading order.

## [0.2.0] - 2026-12-22

### Added

- **Desktop in-app updates (Tauri):** Settings → About → Updates shows the
  current version, checks the signed `latest.json` GitHub Releases feed,
  displays update notes and download progress, installs in place, and restarts
  via the Tauri updater/process plugins. A quiet launch check (at most once per
  24 hours) shows a subtle dismissible badge when an update is available.
- **Android in-app updates (Flutter):** Settings → Updates (and a dismissible
  "Update available" launch banner from a daily silent check) compares the
  running version with the latest stable GitHub Release, shows release notes
  and APK size, downloads with progress/cancel, and opens the Android package
  installer through a FileProvider MethodChannel. Missing "Install unknown
  apps" permission is explained and opens the system settings screen.
- **Terminal update scripts:** `scripts/install-macos.sh`,
  `scripts/install-windows.ps1`, and `scripts/install-android.sh` download the
  latest release asset, verify `SHA256SUMS.txt`, and install/upgrade in place.
- **Release pipeline:** Tauri updater artifacts (`Goosh-macOS-arm64.app.tar.gz`
  plus `.sig`, Windows installer `.sig`, and `latest.json` in the Tauri v2
  static manifest format), stable Android preview/release test signing key for
  in-place APK updates, `scripts/release.sh <version>` for consistent version
  bumps across every surface, and publish-time validation of
  `lib/config/app_info.dart`.
- **Docs:** README, release guide, and site download section now cover in-app
  and terminal updates, updater signing secrets, the Android v0.1.0 one-time
  reinstall caveat, and the macOS unsigned-build updater caveat.

### Changed

- Downloadable test builds stay lean and local-first: no hosted Supabase URL,
  hosted-cloud, or Ask/RAG build flags are set, and the hosted Account &
  Billing settings tab is only shown when `VITE_GOOSH_HOSTED=true`.
- Desktop Settings → About displays the version compiled from
  `apps/web/package.json` instead of a hard-coded string.

### Fixed

- Published Android APKs share one stable signing identity so new releases
  install over previous ones (testers on the v0.1.0 debug-signed APK install
  once manually first).

## [0.1.0] - 2026-12-21

First public release of Goosh.

### Added

- **Web app / PWA** (`apps/web`): React + TypeScript + Vite reading room with
  reflowed chapters, paginated and continuous layouts, original-page view, page
  thumbnails, Paper/Sepia/Night themes, in-book search, and installable PWA
  support.
- **Desktop app** (`apps/desktop`): Tauri 2 shell for macOS (Apple Silicon) and
  Windows with embedded web build, local SQLite storage, OS keychain for API
  keys and sessions, native file dialogs and drag-drop, and native system speech.
- **Android app** (Flutter): Material UI client with device `TextToSpeech`,
  background media controls, ML Kit on-device OCR, local SQLite storage, and
  large-text / 48 dp accessibility support.
- **Shared Rust core** (`crates/goosh-core`): deterministic text filtering,
  extraction, narration chunking, search, hashing, sync diffing, and export
  formatting, compiled to WASM for web/desktop and native for desktop.
- **Reading and listening tools:** highlights, notes, bookmarks, image
  highlights, collections, reading queue, Text Filter and margins, device and
  bring-your-own-key cloud narration (ElevenLabs / OpenRouter), pronunciation
  dictionary, voice cast, offline audio downloads, on-device OCR for scanned
  PDFs, and versioned backup/restore.
- **Optional sync and Goosh Ask:** self-hosted Supabase sync with email OTP
  sign-in (PDFs are matched by content hash and never uploaded), plus opt-in
  per-book RAG search and cited answers on a self-hosted backend.
- **Downloads and releases:** `v*` tag release workflow publishing stable,
  versionless installers for macOS (`.dmg` and `.app.zip`), Windows (`.msi` and
  NSIS `.exe`), Android (`.apk`), and self-hosted web (`Goosh-web.zip`), with
  `SHA256SUMS.txt` and optional signing/notarization secrets.
- **Documentation:** README download/install section, docs site Download
  section, and [`docs/releasing.md`](docs/releasing.md) operator release guide.

### Security

- No telemetry; local-first storage by default. Provider API keys stay in
  platform secure storage and are excluded from sync, backups, exports, and
  logs. Cloud narration and Goosh Ask are opt-in, and PDFs are never uploaded.
