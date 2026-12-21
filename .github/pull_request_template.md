## Summary

<!-- What changed and why. Link issues with "Fixes #123" when applicable. -->

## Surfaces touched

- [ ] Web (`apps/web`)
- [ ] Desktop / Tauri (`apps/desktop`)
- [ ] Rust core (`crates/goosh-core`)
- [ ] Android / Flutter (repo root)
- [ ] Sync / Supabase (`supabase/`)
- [ ] Docs / site (`README.md`, `docs/`, `site/`, `.github/`)

## Compatibility & privacy

<!--
- Does this change any local storage key, IndexedDB/SQLite schema, backup format,
  sync table/column, or Supabase migration? Existing user data must keep working.
- Does it add a network request, telemetry, or change what leaves the device?
- Did you add or change keys/secrets? They must not be committed.
-->

## Checks run

- [ ] `pnpm install --frozen-lockfile`
- [ ] `pnpm -C apps/web typecheck`
- [ ] `pnpm -C apps/web test`
- [ ] `pnpm -C apps/web build`
- [ ] `cargo fmt --all --check`
- [ ] `cargo clippy --workspace --all-targets -- -D warnings`
- [ ] `cargo test --workspace`
- [ ] `flutter analyze`
- [ ] `flutter test`
- [ ] `flutter build web` (or `flutter build apk`)
- [ ] `scripts/secret-scan.sh`

<!-- Mark checks that do not apply as N/A and explain any that were not run. -->

## Screenshots / notes

<!-- For UI changes, include before/after screenshots and note whether the real surface was verified. -->
