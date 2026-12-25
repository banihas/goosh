# Changelog

All notable changes to Goosh are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Release notes for a tag `vX.Y.Z` are taken from the matching section below.

## [Unreleased]

### Added

- **Local static site publishing (`/publish`):** select notes, documents, and collections and export a self-contained static website with rendered pages for every supported format, resolved wikilinks/backlinks, tags, collection pages, copied image assets, client-side offline search, strict CSP and no remote resources. Preview the generated site in a sandboxed frame; download a ZIP on web and desktop or save directly to a folder on desktop. Only explicitly selected content is included — annotations, reading positions, study data, settings, backups and keys never are.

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
