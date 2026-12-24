# Contributing to Goosh

Thanks for helping improve Goosh. Goosh is licensed under
[AGPL-3.0-only](LICENSE); by contributing you agree your contributions are
licensed under the same terms.

Goosh is a local-first knowledge and reading app for **browser (web/PWA)**
and **desktop (Tauri 2, macOS + Windows)**. The Flutter Android app and Flutter
web preview are frozen and out of current scope: their sources and tests stay
in the repository until a separate archive decision, but they are not built,
tested, or documented as supported surfaces.

## Ground rules

- Be respectful; see [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
- Never commit secrets, `.env` files, provider API keys, service-role keys, or
  local user data. Run `scripts/secret-scan.sh` before opening a PR.
- Preserve local user data compatibility. Do not rename IndexedDB/SQLite
  database names, backup format identifiers, sync table/column names, or
  existing Supabase migration files. Schema changes go through migration
  transactions that preserve existing libraries and annotations. See
  [Technical identity](README.md#technical-identity) for internal names that
  intentionally remain `pagevoice`.
- Keep the local-first contract: PDFs, Markdown notes, bookmarks, collections,
  queue, listening positions, caches, and API keys stay on device unless the
  user opts into a cloud feature. No telemetry.
- Follow the Margin design system in [`DESIGN.md`](DESIGN.md) and keep web tokens
  in sync with `apps/web/src/styles/tokens.css` and `lib/ui/theme.dart`.
- Product and engineering notes live in [`PRODUCT.md`](PRODUCT.md) and
  [`DESIGN.md`](DESIGN.md). They describe current behavior; update them when a
  change makes them wrong.
- Effectful web service code follows the conventions in
  [`docs/effect.md`](docs/effect.md): Effect workflows behind promise adapters,
  thin React boundaries, typed failures, scoped resources, and schema checks
  at untrusted JSON boundaries.
- The repository includes local agent skills under `.agents/skills/` (pinned in
  `skills-lock.json`), including modern web guidance for HTML/CSS work. Use
  them if your tooling supports skills, but do not commit scratch output.

## Development setup

See the [README quick start](README.md#quick-start) for prerequisites. In
short:

| Surface | Requirements | Setup |
| --- | --- | --- |
| Web (`apps/web`) | Node 22+, pnpm 12+ | `pnpm install --frozen-lockfile` |
| Desktop (`apps/desktop`) | Node/pnpm, Rust 1.92+, macOS CLT or Windows MSVC + WebView2 | `pnpm install --frozen-lockfile` |
| Rust core (`crates/goosh-core`) | Rust stable | workspace Cargo |
| Frozen Flutter/Android sources (repo root) | Not in current scope | Not built or tested in CI; kept in the repository pending a separate archive decision |
| Docs site (`site/`) | none | open `site/index.html` or serve the directory |

Optional local sync uses Supabase CLI + Docker:
`supabase start` from the repository root applies
`supabase/migrations/20261219000001_pagevoice_sync.sql`; see
[`docs/self-hosting.md`](docs/self-hosting.md) and
[`apps/web/README.md`](apps/web/README.md#local-supabase).

## Branch, commit, and PR flow

1. Fork the repository (or create a branch if you have write access) from
   `main`.
2. Keep branches focused: `fix/...`, `feat/...`, `docs/...`, or similar.
3. Write small commits with imperative subjects (for example,
   `Fix OCR cancel leaving a partial book`). Explain the why in the body when
   it is not obvious from the diff.
4. Rebase on the latest `main` before opening a PR; do not force-push shared
   branches you do not own.
5. Open a pull request using the template. Describe user-visible behavior,
   surfaces touched, storage/sync compatibility impact, and the checks you ran.
6. Never push secrets or generated local output. If a secret is accidentally
   committed, treat it as compromised, rotate it, and report it privately per
   [`SECURITY.md`](SECURITY.md).

## Required checks per surface

Run the checks that cover what you changed. CI runs the same non-secret checks.

The repository uses Git's SHA-256 object format (64-hex commit IDs). Workflows
must use `actions/checkout@v7` (or at least v6.0.3, which added SHA-256
support); older versions fail during checkout. Audit any new action for
hard-coded 40-hex SHA assumptions before adding it.

### Web / desktop frontend (`apps/web`)

```sh
pnpm install --frozen-lockfile
pnpm -C apps/web typecheck
pnpm -C apps/web test
pnpm -C apps/web build
```

### Rust core and Tauri backend (workspace)

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
# Optional WASM feature parity check:
cargo clippy --workspace --all-targets --features goosh-core/wasm -- -D warnings
```

Desktop bundles are built by `.github/workflows/desktop-build.yml` on macOS and
Windows. If you change Tauri code or config, also run
`pnpm -C apps/desktop tauri build` on your host (macOS verified; Windows steps
in [`apps/desktop/README.md`](apps/desktop/README.md)). Do not run release
bundles just to validate docs or web-only changes.

### Frozen Flutter / Android sources (not in current scope)

The Flutter Android client and Flutter web preview under `lib/`, `android/`,
`test/`, `web/`, and `pubspec.yaml` are frozen and are not a supported surface.
They stay in the repository until a separate archive decision; CI does not run
Flutter or Android jobs. Do not add Android/Flutter work to product docs, the
site, or CI. If you do make an explicitly approved Flutter change, verify it
against the accessibility and text-scale expectations in [`DESIGN.md`](DESIGN.md)
on a machine with Flutter installed.
### Docs site (`site/`)

```sh
# Static check: valid HTML, no external scripts/trackers, links resolve.
python3 -m http.server -d site 8000   # then open http://localhost:8000
```

Keep `site/index.html` self-contained: no scripts, no external fonts/assets, and
no tracking.

### Secret and hygiene scan

```sh
scripts/secret-scan.sh
```

This scans tracked files for committed credentials/private keys and checks that
local env/build outputs stay ignored. It never prints secret values.

## Adding dependencies and assets

- Prefer existing libraries and local assets. Everything needed at runtime
  (fonts, icons, PDF.js workers, OCR models/WASM, sample PDF) must be bundled
  locally; no runtime CDN fetch.
- Update `pnpm-lock.yaml` / `Cargo.lock` / `pubspec.lock` with the matching
  toolchain when you add dependencies.
- New fonts or third-party assets must include their license file and be noted
  in README/DESIGN where relevant.
- Do not change the bundled OCR asset set casually; the PWA precache budget and
  offline guarantees depend on it.
