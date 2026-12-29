# Goosh Desktop (Tauri 2)

Desktop shell for Goosh: a Tauri 2 window that embeds the production
`apps/web` build (`apps/web/dist`) and adds a Rust backend for local SQLite
storage, OS keychain secrets, native file dialogs/drag-drop and native
text-to-speech. The web/PWA build and the browser IndexedDB/Web Speech paths
stay unchanged when `window.__TAURI_INTERNALS__` is absent.

## Layout

- `apps/desktop/package.json` — `@tauri-apps/cli` and `tauri build`/`dev` scripts.
- `apps/desktop/src-tauri/Cargo.toml` — `goosh-desktop` crate (`goosh_desktop_lib` + binary).
- `apps/desktop/src-tauri/tauri.conf.json` — identifier `com.goosh.app`, product `Goosh`, bundle targets `all` (macOS `.app` + `.dmg`; Windows `.msi` + NSIS `.exe`), asset protocol scope for cached TTS clips, window/bundle metadata.
- `apps/desktop/src-tauri/capabilities/default.json` — `core:default` and `global-shortcut:default` for the main window; `capabilities/quick-capture.json` grants only `core:default` to the standalone quick-capture window.
- `apps/desktop/src-tauri/icons/` — `.icns`, `.ico` and PNG icons generated from the Goosh app icon.
- `apps/desktop/src-tauri/src/`:
  - `db.rs` — SQLite schema (versioned in `schema_migrations`), CRUD commands and a transactional JSON op layer (`db_apply_ops`). Unit tests cover every store.
  - `state.rs` — app data/cache paths and the shared `Arc`-managed `Db` mutex.
  - `keychain.rs` — `keyring` wrapper (`com.goosh.app` service) with account validation; `#[ignore]` real keychain roundtrip test.
  - `files.rs` — native open/save dialogs via `tauri-plugin-dialog`, file reads/writes, PDF app-data store (`pdf_store_from_path`, `pdf_store_bytes`, `pdf_load`, `pdf_delete`), drag-drop path helpers, and guarded Obsidian vault folder reads/writes (`vault_list_files`, `vault_read_file`, `export_vault_folder`) that reject traversal, symlinks, hidden config folders and unsafe names.
  - `quick_capture.rs` — global quick-capture shortcut via `tauri-plugin-global-shortcut`, persisted accelerator config (`quick-capture.json` in app data), non-blocking registration status, and the always-on-top `quick-capture` window lifecycle (`quick_capture_*` commands).
  - `tts.rs` — native TTS bridge: macOS `say` WAVE clips, Windows `System.Speech` SAPI WAVE clips, identical `tts_list_voices` / `tts_synthesize` command surface.
  - `coding.rs` — restricted local Go/Rust runner for Chapter Check coding exercises: `coding_detect_toolchains`, `coding_run`, and `coding_cancel`.
  - `core_bridge.rs` — calls into the shared `crates/goosh-core` crate for text filtering, speech chunking, narration cache keys, SHA-256 content hashes, search, annotation export and backup validation.
  - `lib.rs` — Tauri command registration and state setup.

## Frontend integration (`apps/web`)

One new adapter plus small call-site edits:

- `src/lib/platform.ts` — Tauri detection (`__TAURI_INTERNALS__` / `isTauri`), file pickers, file-path reads, native save dialogs, OS drag-drop listener, keychain calls and native speech clip playback over the Tauri asset protocol (`convertFileSrc`).
- `src/lib/storageTauri.ts` + dispatch lines in `src/lib/storage.ts` — every storage function (`books`, `chapters`, `figures`, `positions`, `bookmarks`, `highlights`, `settings`, `audioCache`, `collections`, `collectionBooks`, `readingQueue`, sync state, wipe) uses SQLite `db_*` commands inside Tauri and the existing IndexedDB path in browsers. `openGooshDb()` returns a small transactional shim in Tauri so `restoreBackup` (which uses one IndexedDB transaction) commits through `db_apply_ops` atomically. The sync repository was refactored onto storage helpers so cloud sync also reads/writes SQLite on desktop.
- `src/lib/tts/credentials.ts` — TTS provider API keys go to the OS keychain (`tts.openrouter.apiKey`, `tts.elevenlabs.apiKey`) in Tauri; the browser keeps the AES-GCM/IndexedDB-localStorage path.
- `src/lib/sync/gateway.ts` — Supabase session storage uses the OS keychain in Tauri (`goosh.supabase.auth`).
- `src/lib/tts/systemSpeech.ts` + `src/lib/tts/engine.ts` — device narration uses the native TTS bridge in Tauri (cached WAV clips played through an `HTMLAudioElement`; sentence boundaries come from the engine's sentence/chunk loop and word progress from playback-time boundary callbacks). If `tts_list_voices` fails, the app falls back to Web Speech when the webview provides it.
- `src/pages/ImportPage.tsx` + `src/App.tsx` — "Choose a PDF" and OS drag-drop (anywhere in the window) read the file through Rust and feed the existing pdf.js import path; imported PDF bytes are copied into app data `pdfs/<bookId>.pdf` with a SHA-256 index row.
- `src/components/DataSettings.tsx`, `src/components/AnnotationExportDialog.tsx`, `src/components/CommandPalette.tsx`, `src/lib/annotations.ts` — backup restore uses the native open dialog; backup and annotation exports use the native save dialog + `fs_write_text_file` (browser keeps anchor downloads).
- `src/pages/SettingsPage.tsx` → `src/components/InteropSettings.tsx` + `QuickCaptureSettings.tsx` — Settings → Vault & Capture configures the global shortcut (validated before re-registering, reset to default, non-blocking failure notice) and runs Obsidian vault ZIP/folder interop. Desktop uses `dialog_pick_vault_folder` / `vault_list_files` / `vault_read_file` / `export_vault_folder`; web uses JSZip and a ZIP download. `apps/web/quick-capture.html` is a separate Vite entry for the standalone quick-capture window (`QuickCaptureStandalone` in `src/components/QuickCapture.tsx`).
- No new environment variables or plugins beyond `tauri-plugin-global-shortcut`; vault interop and quick capture stay offline and local.

## Storage decision

SQLite (`goosh.sqlite3`, WAL, bundled SQLite via `rusqlite`) mirrors the web
IndexedDB stores as small indexed columns plus the original JSON row in a
`data` column. Schema version 1 is recorded in `schema_migrations`; future
schema changes append migrations to `SCHEMA_MIGRATIONS`. Narration audio cache
rows store audio bytes in a SQLite BLOB (`audio_cache`) and travel over IPC as
base64; PDF bytes live in the app-data file store (`pdfs/<bookId>.pdf`) with an
index row in `pdfs` (size + `goosh-core` SHA-256) and are loaded back through
`pdf_load` for original-page rendering. Book rows never embed `pdfBytes` in
SQLite JSON (`put_book` strips it; the frontend strips it before IPC), so a
PDF is not duplicated as a large byte array. Nothing secret is stored in SQLite.

App data paths (macOS: `~/Library/Application Support/com.goosh.app/`, cache:
`~/Library/Caches/com.goosh.app/`; Windows: `%APPDATA%\com.goosh.app\`).

## PDF extraction tradeoff

PDF text extraction and OCR remain in the webview (`pdfjs-dist` /
Tesseract.js). Native `pdfium-render` needs a platform `libpdfium` dynamic
library that is not available in this Command-Line-Tools-only macOS environment
and would add a vendored binary dependency for Windows builds. Keeping pdf.js
preserves the existing extraction/OCR parity, offline assets and tests; the
desktop backend stores the original PDF bytes and applies `goosh-core` hashing.
The tradeoff is that native extraction is not faster than the webview path.

## Native coding runner (Go and Rust)

Browser builds run JavaScript, TypeScript, Python, and SQL in Web Workers; Go
and Rust require the desktop app and locally installed toolchains:

- Go 1.20+ (`go` on `PATH`, `/usr/local/go/bin`, or `~/go/bin`)
- Rust with `rustc` 1.80+ (rustup's default toolchain; `~/.cargo/bin` is also
  probed when `PATH` is minimal for a GUI launch)

Settings → Study and the Chapter Check setup sheet show which languages are
available. Missing toolchains exclude that language from generated exercises
and display an install hint.

Commands:

- `coding_detect_toolchains() -> { go: { available, version?, hint? }, rust: { available, version?, hint? } }`
- `coding_run({ request: { language: "go" | "rust", runId, code, tests: [{ testId, input }] } }) -> { language, compileError?, results, cancelled, error? }`
- `coding_cancel({ runId })` — marks an active run cancelled so its process is killed.

The command accepts only the fixed `go`/`rust` allowlist and never invokes a
shell or a user-chosen path. Sources are written into a unique temporary
directory per call; compilers run with a cleared environment (only `PATH`,
temporary `HOME`/`TMPDIR`, and on Windows the system variables needed by the
linker), offline flags such as `GOPROXY=off`, `GOSUMDB=off`,
`GOTOOLCHAIN=local`, `GOENV=off`, and temp Go caches. Compile errors are
reported separately from per-test results. Each process has a 20-second compile
limit and a 5-second per-test wall timeout, kills the child on timeout or
cancellation, caps stdout/stderr at 64 KB with a truncation flag, and always
removes the temporary directory. This is a local learning aid, not an
adversarial sandbox. Unit tests in `coding.rs` cover probing, real Go/Rust runs
(skipped only when a toolchain is absent), compile errors, missing toolchains,
timeouts, output caps, cancellation and cleanup. Notebook cells for Go/Rust
run as independent single-cell programs.

## Native TTS command contract

Both macOS and Windows expose the same commands:

- `tts_list_voices() -> [{ id, name, lang }]`
- `tts_synthesize({ request: { text, voiceId?, rate?, pitch? } }) -> { cacheKey, path, mimeType, format, cached }`

macOS runs `say -v <voice> -r <wpm> -o <file.wav> --file-format=WAVE --data-format=LEI16@22050 -- <text>`
(`rate` maps to words per minute, 180 × speed, clamped 80–400). Windows runs
PowerShell `System.Speech.Synthesis.SpeechSynthesizer.SetOutputToWaveFile`
(`rate` mapped to SAPI `-10..10`). Pitch is ignored by both system engines.
Clips are cached by the `goosh-core` v2 narration cache key under the app cache
`tts/` directory and played in the webview through the Tauri asset protocol
(`assetProtocol` enabled with scope `$APPCACHE/**`/`$APPDATA/**`). On unsupported
platforms the command returns a clear "Native speech is not available on this
platform." error and the UI reports device speech unavailable.

## Media keys / now playing

Media Session metadata/action handling stays in the web layer
(`apps/web/src/lib/tts/mediaSession.ts`), which drives the webview audio element
for cloud playback and native clip playback. OS-global macOS now-playing /
hardware media key registration is not implemented natively in this ship; the
webview's Media Session integration is used where WebKit exposes it. Documented
as a limitation.

## Prerequisites

- Node 22+ and pnpm 12+
- Rust 1.92+ (`cargo`)
- macOS: Xcode Command Line Tools (`xcode-select --install`). Full Xcode is
  not required for the arm64 build (Tauri uses `objc2` crates + CLT SDK;
  bundling uses `codesign`, `hdiutil`).
- Windows: MSVC Build Tools (Desktop development with C++), Rust
  `x86_64-pc-windows-msvc` toolchain, WebView2 runtime (the bundle uses the
  download bootstrapper mode). Tauri downloads WiX/NSIS during bundling.

## Build & run

From the repo root:

```bash
pnpm install --frozen-lockfile
pnpm -C apps/web build
pnpm -C apps/desktop tauri build
# or if cargo-tauri is installed globally: (cd apps/desktop && cargo tauri build)
# local unsigned helper (disables updater artifacts when no signing key is set):
scripts/build-desktop.sh --env-file apps/web/.env.local
# explicit local-only build without cloud sync (Settings shows Sync isn't configured):
scripts/build-desktop.sh --local-only
```

The desktop app embeds `apps/web/dist`, so it uses the same
`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` values as the browser build.
Release-capable desktop builds require both values: `scripts/build-desktop.sh`,
`scripts/macos-release.sh --signed`, and `scripts/release-preflight.sh --release`
(plus `--dry-run --require-secrets`) fail with an actionable error naming the
missing variables rather than silently producing a sync-less bundle. Values are
never printed. Provide them through shell environment, `apps/web/.env.local`
(git-ignored and picked up automatically), or `--env-file` with a public env
file. Explicit local-only builds remain possible with
`scripts/build-desktop.sh --local-only`; unsigned macOS previews
(`scripts/macos-release.sh --unsigned-preview`) warn instead of failing.

Tagged releases get both values from repository `vars` or `secrets`
(`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`), which
`.github/workflows/release.yml` forwards to preflight, macOS, and Windows build
steps. Never commit the env file or put the Supabase service-role key in
`VITE_*`: Vite embeds these values in the bundle. The Supabase session is
stored in the OS keychain on desktop; cloud sync is invite-only and invited
accounts sync free.

The Tauri CLI runs `pnpm -C ../web build` automatically before building.
Signing is optional for local development. Without `TAURI_SIGNING_PRIVATE_KEY`,
`pnpm -C apps/desktop tauri build` compiles and bundles the app and DMG, then
fails at the final updater-artifact signing step; pass
`--config '{"bundle":{"createUpdaterArtifacts":false}}'` or use
`scripts/build-desktop.sh` for an unsigned local build. Tagged releases are
built by `.github/workflows/release.yml`, which fails closed unless signing
credentials are configured.

Artifacts:

- macOS: `target/release/bundle/macos/Goosh.app` and
  `target/release/bundle/dmg/Goosh_0.1.0_*.dmg` (workspace target directory at
  the repo root when built from this workspace).
- Windows: `target\release\bundle\msi\Goosh_0.1.0_x64_en-US.msi` and
  `target\release\bundle\nsis\Goosh_0.1.0_x64-setup.exe`.

Run the production binary:

```bash
open target/release/bundle/macos/Goosh.app
```

The app loads the bundled `apps/web/dist` with no dev server. The service
worker/PWA registration still runs inside the webview but all assets are local.

### Release signing and verification

- **macOS:** `bundle.macOS.hardenedRuntime` is enabled and
  `bundle.macOS.minimumSystemVersion` is `13.0`. The release workflow runs
  `scripts/macos-release.sh --signed`, which imports the Developer ID
  Application `.p12` into a temporary keychain, lets Tauri sign the app (with
  the identity, notarizing and stapling the app before creating the updater
  archive), explicitly notarizes and staples the DMG with
  `xcrun notarytool`/`stapler` (Tauri signs the DMG but does not staple it),
  verifies both with `codesign`, `spctl`, and `stapler`
  (`scripts/verify-macos-release.sh`), and removes the keychain on exit.
- **Windows:** the workflow imports the PFX into `Cert:\CurrentUser\My`, reads
  its code-signing certificate thumbprint, and builds with a temporary Tauri
  `--config` setting `bundle.windows.certificateThumbprint`,
  `digestAlgorithm: "sha256"`, and `timestampUrl` (default
  `http://timestamp.digicert.com`) so signtool signs the app, MSI, and NSIS
  setup `.exe`. `scripts/verify-windows-release.ps1` then requires
  `Get-AuthenticodeSignature` status `Valid` with the imported signer
  thumbprint/subject, a timestamp certificate, and a trusted signer chain. A
  hardware-token/HSM or cloud signing key requires a custom
  `bundle.windows.signCommand` instead of the PFX/thumbprint flow.
- **Local checks:** `scripts/release-preflight.sh --dry-run` validates the
  version/changelog/Tauri/updater configuration without secrets;
  `bash scripts/tests/release-tests.sh` runs the signing/verification script
  fixtures. Exact required GitHub secrets, rotation guidance, and what still
  needs real CI credentials are documented in
  [`docs/releasing.md`](../../docs/releasing.md).

### Windows host steps

1. Install Visual Studio Build Tools 2022 with the "Desktop development with
   C++" workload, Rust stable (`rustup default stable-msvc`), Node 22+, pnpm,
   and WebView2 Runtime (preinstalled on Windows 11, or install Evergreen).
2. `pnpm install --frozen-lockfile`
3. `pnpm -C apps/desktop tauri build`
4. Collect `target\release\bundle\msi\*.msi` and
   `target\release\bundle\nsis\*-setup.exe`.
5. Rust unit tests on Windows: `cargo test --workspace` (the Windows SAPI
   voice parser/rate tests run cross-platform; `say` synthesis test is macOS-only).

On a Windows host without MSVC tooling the build fails at the `link.exe` step;
CI (`.github/workflows/desktop-build.yml`) runs `macos-latest` and
`windows-latest` builds.

## Verification

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --check
pnpm -C apps/web typecheck
pnpm -C apps/web test
pnpm -C apps/web build
# Optional real OS keychain roundtrip (macOS Keychain / Windows Credential Manager):
cargo test -p goosh-desktop keychain_roundtrip -- --ignored
```

## Limitations

- Windows bundles are configured and covered by the CI workflow but were not
  built or run on a Windows host in this environment.
- Native TTS uses the OS system voices only; cloud TTS (OpenRouter/ElevenLabs)
  continues to use the existing web HTTP + IndexedDB cache path (API keys stored
  in the OS keychain on desktop).
- Native PDF extraction is not enabled (see tradeoff above); pdf.js + bundled
  OCR run in the webview.
- Global hardware media keys are not registered natively; Media Session handling
  remains in the web layer.
- The webview CSP is left at Tauri's default (`null`) to keep bundled WASM/OCR
  workers and optional Supabase networking working; tighten before public
  distribution if required.

## Self-hosting and license

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in
`apps/web/.env.local` (or use `scripts/build-desktop.sh --env-file
apps/web/.env.local`) before a release-capable build to enable invite-only
cloud sync; see [`docs/self-hosting.md`](../../docs/self-hosting.md) and
[`docs/hosted-cloud.md`](../../docs/hosted-cloud.md). Self-hosted or local-only
development builds can opt out of the requirement with
`scripts/build-desktop.sh --local-only`. Never commit the env file or put
server secrets in `VITE_*`.
The bundle declares `license: AGPL-3.0-only` and includes the root `LICENSE`
via `bundle.licenseFile`; see [`LICENSE`](../../LICENSE).
