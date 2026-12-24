# Goosh

Goosh is an open-source, local-first PDF reading and listening app. It turns
text-based PDFs (and scanned PDFs via on-device OCR) into reflowed chapters you
can read in the browser, highlight, annotate, and listen to — with your library
kept on your own device. Optional self-hosted Supabase sync is available when
you want to move reading progress between devices; PDFs themselves are never
uploaded.

- **Web app (lead):** React + TypeScript + Vite PWA in [`apps/web`](apps/web/README.md)
- **Desktop app (macOS, Windows):** Tauri 2 shell in [`apps/desktop`](apps/desktop/README.md)
- **Android app:** Flutter client at the repository root (`lib/`, `android/`, `pubspec.yaml`)
- **Shared Rust core:** deterministic text filter, extraction, narration
  chunking, search, hash, sync diffing, and export logic in
  [`crates/goosh-core`](crates/goosh-core/README.md) (WASM in the browser, native
  in desktop)
- **Static docs site:** [`site/`](site/index.html) (plain HTML/CSS, no external
  requests)
- **Optional cloud sync schema:** [`supabase/`](supabase) migrations, RLS
  policies, private cover bucket, and hosted-cloud entitlement/billing edge
  functions

![Goosh Home on desktop](docs/images/home-wide.png)

## Download and install

Prebuilt installers are attached to the
[latest GitHub Release](https://github.com/banihas/goosh/releases/latest). Asset
names are stable and versionless, so these links always point at the current
release:

| Platform | Direct download | Notes |
| --- | --- | --- |
| macOS (Apple Silicon, macOS 13+) | [`Goosh-macOS-arm64.dmg`](https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.dmg) · [`Goosh-macOS-arm64.app.zip`](https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.app.zip) | Open the `.dmg` and drag Goosh to Applications. |
| Windows (x64) | [`Goosh-Windows-x64-setup.exe`](https://github.com/banihas/goosh/releases/latest/download/Goosh-Windows-x64-setup.exe) · [`Goosh-Windows-x64.msi`](https://github.com/banihas/goosh/releases/latest/download/Goosh-Windows-x64.msi) | Use the NSIS setup or the MSI installer. |
| Android | [`Goosh-Android.apk`](https://github.com/banihas/goosh/releases/latest/download/Goosh-Android.apk) | Allow install from your browser/files app when prompted. |
| Web / self-host | [`Goosh-web.zip`](https://github.com/banihas/goosh/releases/latest/download/Goosh-web.zip) | Static `apps/web/dist` build to serve over HTTPS; see [self-hosting](docs/self-hosting.md). |

Verify every download against
[`SHA256SUMS.txt`](https://github.com/banihas/goosh/releases/latest/download/SHA256SUMS.txt),
and browse older releases on the
[releases page](https://github.com/banihas/goosh/releases).

**Installable web app (PWA):** you can also use Goosh in a modern browser without
installing an installer — open the web app and choose **Install app** in the top
bar (or your browser's Install app / Add to Home Screen menu). Self-hosters can
serve `Goosh-web.zip` or a local `pnpm -C apps/web build` output as described in
[`docs/self-hosting.md`](docs/self-hosting.md).

**Lean test builds:** released desktop, Android, and web test builds are
local-first. Hosted cloud sync/billing and the Goosh Ask (RAG) tier are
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
- **Android:** open **Settings → Updates** (or tap the dismissible "Update
  available" launch banner) and choose **Download & install**. Goosh downloads
  the APK with progress and cancel, then opens the Android package installer.
  If Android blocks installs from Goosh, the app explains why and opens
  **Settings → Install unknown apps**; allow it and retry.
- **Web / PWA:** browser builds cannot self-update; a deployed web build picks
  up the latest bundle automatically, and other platforms use GitHub Releases.

**Terminal updates**

Re-running these commands upgrades to the newest GitHub Release. Each script
downloads the release asset, verifies it against `SHA256SUMS.txt`, and installs
or updates in place. Review a script before piping it to a shell:

```sh
# macOS — replaces /Applications/Goosh.app (use --dest <dir> for another location)
curl -fsSL https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-macos.sh | bash

# Windows (PowerShell) — runs Goosh-Windows-x64-setup.exe /S silently; add -Msi for msiexec /qn
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-windows.ps1 | iex"

# Android over USB with adb (or download Goosh-Android.apk and open it on the phone)
curl -fsSL https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-android.sh | bash
# manual equivalent:
curl -LO https://github.com/banihas/goosh/releases/latest/download/Goosh-Android.apk
adb install -r Goosh-Android.apk
```

Scripts from a clone support `--version vX.Y.Z` and `--dry-run` (macOS/Android)
or `-Version vX.Y.Z` and `-DryRun` (Windows).

**Android v0.1.0 one-time reinstall:** the v0.1.0 APK was signed with an
ephemeral CI debug key, so Android cannot install a newer APK over it. Install
one current `Goosh-Android.apk` manually once (uninstall first if prompted);
every release from then on is signed with the repository's stable
preview/release test keystore (not Play App Signing) and updates in place, in
app and with `adb install -r`.

**macOS unsigned-build caveat:** Tauri's updater always verifies a minisign
signature on the update package (separate from Apple Developer ID signing and
notarization, and it cannot be disabled). Unsigned/unnotarized test builds can
still check, download, and install updates, but macOS Gatekeeper may warn when
the updated app launches; use **System Settings → Privacy & Security → Open
Anyway** if prompted. Configuring the Apple signing/notarization secrets makes
this warning disappear.

**Unsigned build warnings:** until the optional signing secrets are configured,
desktop artifacts are unsigned previews. On **macOS**, control-click `Goosh.app`
(or the app in Applications) and choose **Open**, or allow it under **System
Settings → Privacy & Security → Open Anyway**. On **Windows**, if SmartScreen
appears choose **More info → Run anyway**. Android release APKs are signed with
the repository's preview/release test keystore when the Android signing secrets
are configured, so releases update in place; without those secrets the workflow
falls back to debug signing and labels the APK as a preview/unsigned build.
Release notes report the signing status of each build, and signing setup is
documented in [`docs/releasing.md`](docs/releasing.md).

## Features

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
- **Local-first storage** — browser IndexedDB (`goosh-web`), desktop SQLite
  (`goosh.sqlite3`), and Flutter SQLite/IndexedDB stores. Library data,
  extraction artifacts, covers, annotations, and narration caches stay on your
  device.
- **Collections, reading queue, highlights, notes, bookmarks, and exports**
  (Markdown/JSON annotation exports plus versioned backup/restore).
- **On-device OCR** for scanned PDFs: Tesseract.js in the web/desktop webview and
  ML Kit on Android. English/Latin text, first 120 pages, fully local.
- **Optional self-hosted Supabase sync** with email OTP sign-in: syncs book
  metadata, reading progress, text highlights, covers (private bucket), and
  syncable reader/TTS preferences. Notes, bookmarks, image highlights,
  collections, reading queue, listening positions, OCR text, caches, and API
  keys stay device-local.
- **Goosh Ask (optional RAG search and cited answers; deferred and off in
  current test builds)** on a self-hosted backend: opt individual books in to
  indexing, then
  search and ask questions across them with grounded answers and clickable
  citations that jump back to the book, page, and section. Only opted-in chunk
  text goes to the configured OpenAI-compatible AI provider; PDFs are never
  uploaded by Ask. Includes a monthly question quota (default 500 grounded
  questions) and explicit per-book consent/removal.
- **Desktop integration** (Tauri): native file dialogs and drag-drop, SQLite
  storage, OS keychain for API keys/sessions, native macOS/Windows text-to-speech,
  and native save dialogs for backups/exports.
- **Android app** with Material UI, device `TextToSpeech`, background media
  controls, ML Kit OCR, and 48 dp targets / 200% text-scale support.

![Goosh Home on a narrow screen](docs/images/home-narrow.png)

## Quick start

Prerequisites: Node 22+ and pnpm 12+ for web/desktop; Rust 1.92+ for the desktop
app and Rust workspace checks; Flutter 3.50+ with Android tooling for the
Android app. The Rust core alone only needs Rust.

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

### Desktop app (Tauri 2)

macOS build (verified on macOS with Xcode Command Line Tools and Rust 1.92+):

```sh
pnpm install --frozen-lockfile
pnpm -C apps/desktop tauri build    # runs the web build, then bundles Goosh.app/.dmg
scripts/build-desktop.sh            # equivalent helper script
```

Windows builds use the same Tauri project with MSVC Build Tools, Rust
`x86_64-pc-windows-msvc`, and WebView2; full host steps and artifact paths are
in [`apps/desktop/README.md`](apps/desktop/README.md). Evidence:
`target/release/bundle/macos/Goosh.app`, `target/release/bundle/dmg/`, and on
Windows `target\release\bundle\msi\` / `nsis\`.

### Android app (Flutter)

From the repository root:

```sh
flutter pub get
flutter run                 # with an Android device/emulator attached
flutter analyze
flutter test
flutter build apk           # or: flutter build appbundle / flutter build web
```

Flutter 3.50.1 stable was used for verification. The app package remains
`pagevoice` internally (see [Technical identity](#technical-identity)) while the
launcher label is **Goosh**. Optional Supabase sync is configured at build time:

```sh
flutter run --dart-define=SUPABASE_URL=https://YOUR_PROJECT.supabase.co \
  --dart-define=SUPABASE_ANON_KEY=YOUR_ANON_PUBLISHABLE_KEY
# or copy env/example.json to env/local.json and pass --dart-define-from-file=env/local.json
```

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
  `goosh-web` (v2, with v1→v2 migration); the desktop app uses SQLite
  `goosh.sqlite3` under the app data directory; the Android app uses its local
  SQLite store. Storage keys and database names are kept stable so existing
  saved libraries keep working.
- **Bring your own keys:** cloud TTS keys are entered in Settings → Narration and
  stored in the OS keychain on desktop, encrypted with AES-GCM using a per-device
  key in the browser (or an obfuscated local fallback where WebCrypto is
  unavailable). Keys never enter IndexedDB/SQLite, sync payloads, backups,
  exports, or logs. Never place provider keys in env files.
- **Device speech:** macOS `say` / Windows SAPI on desktop, Android
  `TextToSpeech`, and browser Web Speech where available; no network is needed.
- **Cloud TTS:** opt-in. Only the current passage is sent to OpenRouter or
  ElevenLabs using your key, and those providers bill your account directly.
  Offline downloads require an explicit confirmation before making network
  calls.
- **Optional sync:** only when you configure a Supabase project and sign in.
  PDF files are matched by content hash and never uploaded. The Supabase anon
  key is a public client key; never put a `service_role` key in the web,
  desktop, or Android app.
- **Optional Ask (RAG):** nothing leaves the device for Ask unless you opt a
  book in. Indexing sends only that book's extracted chunk text (never the PDF,
  highlights, notes, positions, or keys) to the configured AI provider and the
  RAG tables; removing a book deletes its chunks. Hosted Ask requires an active
  Ask entitlement; self-hosters configure their own provider key server-side
  and enable the client with `VITE_GOOSH_ASK_ENABLED=true`.

See [`docs/self-hosting.md`](docs/self-hosting.md) for the full self-hosting
guide (Supabase project setup, migrations, email OTP, env vars, hosting, and
security notes).

## Self-hosting and the paid cloud

Goosh is free to run yourself. The repository ships everything needed to build
and self-host the web app, desktop app, Android app, and optional Supabase sync
backend. The code in this repository stays open source under AGPL-3.0-only.

> **Deferred for now:** hosted cloud sync/billing and the Goosh Ask (RAG) tier
> are not enabled or promoted in the downloadable test builds, and no hosted
> backend configuration is baked into releases. The operator code and docs
> remain in the repository for self-hosting and future hosted use.

Planned (deferred) hosted tiers: **Free / self-host** at $0 (full app, unlimited books, BYO
speech keys or device voice, local storage; sync by self-hosting Supabase with
community support only — there is no free hosted-sync tier); **Goosh Sync** at
$3.99/month or $39/year (hosted Supabase sync of library metadata, annotations,
positions, and settings across devices with email one-time-code sign-in; cancel
anytime); and **Goosh Ask** at $9.99/month or $99/year (everything in Sync plus
library-wide search and grounded, cited answers over books you opt in to
indexing, with a monthly question quota — default 500 grounded questions).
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
| `crates/goosh-core/` | Shared pure Rust core (WASM + native) with parity fixtures |
| `lib/`, `android/`, `test/`, `integration_test/`, `pubspec.yaml` | Flutter Android app and existing Flutter web preview (`web/`) |
| `site/` | Static Goosh docs/marketing site |
| `supabase/` | Optional sync + RAG migrations, RLS/entitlement/RAG tests, billing + RAG edge functions, local config, email template |
| `docs/` | Self-hosting guide, hosted-cloud and Goosh Ask (RAG) operator/API guides, and README screenshots |
| `scripts/` | Desktop build helper, terminal update installers (`install-macos.sh`, `install-windows.ps1`, `install-android.sh`), release version helper (`release.sh`), updater manifest generator, and secret scan |
| `.github/workflows/` | CI for web, Rust, Android, and desktop bundles |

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
- [`docs/self-hosting.md`](docs/self-hosting.md) — self-hosting the optional
  Supabase sync backend and static builds.
- [`docs/hosted-cloud.md`](docs/hosted-cloud.md) — operator guide for the paid
  Goosh hosted cloud: Supabase Pro, entitlements, Paddle products/webhooks/env,
  edge functions, email OTP, grace/cancellation/deletion policy, and security.
- [`docs/rag-ask.md`](docs/rag-ask.md) — Goosh Ask (RAG) plans/quota, privacy
  and data flow, ingestion lifecycle, deletion/retention, provider setup, edge
  function API boundary, self-hosting, and testing commands.
- [`docs/releasing.md`](docs/releasing.md) — operator release procedure:
  version bumps (`scripts/release.sh`), changelog, tagging, the release
  workflow, updater feed (`latest.json`), checksum verification, terminal
  update scripts, and Apple/Windows/Android/updater signing secrets.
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
  typecheck, test, build), Rust (`fmt --check`, `clippy -D warnings`, workspace
  tests), and Android Flutter (`analyze`, `test`, `build web`) with pinned
  stable toolchains and caches.
- [`.github/workflows/desktop-build.yml`](.github/workflows/desktop-build.yml) —
  Tauri bundles for macOS (arm64) and Windows (x64), uploading `.app`/`.dmg` and
  `.msi`/`.exe` artifacts.
- [`.github/workflows/release.yml`](.github/workflows/release.yml) — tag-driven
  release pipeline (`v*`) that builds macOS, Windows, Android, and web artifacts,
  publishes stable versionless download names with `SHA256SUMS.txt`, and creates
  or updates the GitHub Release. See
  [`docs/releasing.md`](docs/releasing.md) for the operator procedure.

## Technical identity

Goosh was formerly named PageVoice. To preserve existing installs and saved
libraries, some internal identifiers deliberately remain unchanged:

| Identifier | Value | Why kept |
| --- | --- | --- |
| Android `applicationId` / namespace | `com.pagevoice.pagevoice` | Changing it would create a new app identity and existing installs would not see updates or local data. Launcher label is **Goosh**. |
| Dart package name | `pagevoice` | Renaming would churn every Dart import; package is `publish_to: none`. |
| Flutter widget/token class names | `PageVoiceApp`, `PageVoiceTokens`, `PageVoiceMark`, etc. | Internal symbols referenced across tests and widgets; no user-visible impact. |
| Browser IndexedDB name | `goosh-web` (already Goosh) | Stable storage key; v1→v2 migration preserved. |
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
