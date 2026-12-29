#!/usr/bin/env bash
# Tests for scripts/release-preflight.sh modes, version/tag checks, config checks, and secret gates.
set -u
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

PREFLIGHT="$TESTS_ROOT/scripts/release-preflight.sh"
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
unset WINDOWS_CERTIFICATE WINDOWS_CERTIFICATE_PASSWORD TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
unset VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY

VERSION="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' "$TESTS_ROOT/apps/web/package.json")"
TAG="v${VERSION}"

with_signing_secrets() {
  env \
    APPLE_CERTIFICATE=ZHVtbXk= \
    APPLE_CERTIFICATE_PASSWORD=p12-password \
    APPLE_SIGNING_IDENTITY='Developer ID Application: Test Signer (TEAM123456)' \
    APPLE_ID=test@example.com \
    APPLE_PASSWORD=app-specific-password \
    APPLE_TEAM_ID=TEAM123456 \
    WINDOWS_CERTIFICATE=ZHVtbXk= \
    WINDOWS_CERTIFICATE_PASSWORD=pfx-password \
    TAURI_SIGNING_PRIVATE_KEY=dummy-updater-key \
    "$@"
}

with_secrets() {
  with_signing_secrets \
    VITE_SUPABASE_URL="https://preflight.supabase.co" \
    VITE_SUPABASE_ANON_KEY="preflight-anon-key" \
    "$@"
}

make_repo() {
  local root="$1"
  rm -rf "$root"
  mkdir -p "$root/apps/web" "$root/apps/desktop/src-tauri" "$root/lib/config"
  cp "$TESTS_ROOT/apps/web/package.json" "$root/apps/web/package.json"
  cp "$TESTS_ROOT/apps/desktop/package.json" "$root/apps/desktop/package.json"
  cp "$TESTS_ROOT/Cargo.toml" "$root/Cargo.toml"
  cp "$TESTS_ROOT/Cargo.lock" "$root/Cargo.lock"
  cp "$TESTS_ROOT/apps/desktop/src-tauri/Cargo.toml" "$root/apps/desktop/src-tauri/Cargo.toml"
  cp "$TESTS_ROOT/apps/desktop/src-tauri/tauri.conf.json" "$root/apps/desktop/src-tauri/tauri.conf.json"
  cp "$TESTS_ROOT/pubspec.yaml" "$root/pubspec.yaml"
  cp "$TESTS_ROOT/lib/config/app_info.dart" "$root/lib/config/app_info.dart"
  cat > "$root/CHANGELOG.md" <<EOF
# Changelog

## [Unreleased]

## [${VERSION}] - 2026-12-25

### Changed

- Test release note for ${VERSION}.
EOF
}

edit_json() {
  local file="$1"
  local script="$2"
  node -e "const fs=require('fs'); const p=process.argv[1]; const j=JSON.parse(fs.readFileSync(p,'utf8')); (${script})(j); fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\\n');" "$file"
}

BASE="$TEST_TMP/preflight-base"
make_repo "$BASE"

# ---- Local/dry-run modes ----
expect_ok "dry-run passes without signing secrets" "$PREFLIGHT" --dry-run --root "$BASE"
assert_last_out_contains "dry-run reports missing secrets without failing" "signing secrets are not configured"
assert_last_out_contains "dry-run reports signed=false" "signed=false"
assert_last_out_contains "dry-run lists APPLE_CERTIFICATE" "APPLE_CERTIFICATE"

expect_ok "unsigned-check passes without signing secrets" "$PREFLIGHT" --unsigned-check --root "$BASE"
assert_last_out_contains "unsigned-check lists WINDOWS_CERTIFICATE" "WINDOWS_CERTIFICATE"
assert_last_out_contains "unsigned-check mentions TAURI_SIGNING_PRIVATE_KEY" "TAURI_SIGNING_PRIVATE_KEY"

expect_ok "dry-run accepts a matching tag without secrets" "$PREFLIGHT" --dry-run --tag "$TAG" --root "$BASE"

GH_OUT="$TEST_TMP/dry-run.out"
expect_ok "dry-run --github-output writes preview gate outputs" env GITHUB_OUTPUT="$GH_OUT" "$PREFLIGHT" --dry-run --root "$BASE" --github-output
expect_file_contains "gate output mode=preview" "$GH_OUT" "mode=preview"
expect_file_contains "gate output signed=false" "$GH_OUT" "signed=false"
expect_file_contains "gate output tag=v${VERSION}" "$GH_OUT" "tag=${TAG}"
expect_file_contains "gate output version=${VERSION}" "$GH_OUT" "version=${VERSION}"

# ---- Secret gates ----
expect_fail "dry-run --require-secrets fails without secrets" "missing required release signing secrets" "$PREFLIGHT" --dry-run --require-secrets --root "$BASE"
assert_last_out_contains "missing secret list names APPLE_CERTIFICATE" "APPLE_CERTIFICATE"
assert_last_out_contains "missing secret list names WINDOWS_CERTIFICATE" "WINDOWS_CERTIFICATE"
assert_last_out_contains "missing secret list names TAURI_SIGNING_PRIVATE_KEY" "TAURI_SIGNING_PRIVATE_KEY"
assert_last_out_contains "missing secret error points to docs/releasing.md" "docs/releasing.md"

expect_fail "release mode without secrets fails closed" "missing required release signing secrets" "$PREFLIGHT" --release --tag "$TAG" --root "$BASE"
assert_last_out_contains "release failure explains where to configure secrets" "Settings -> Secrets and variables -> Actions"

# ---- Desktop cloud sync config gate ----
expect_ok "dry-run with signing secrets passes without sync config" with_signing_secrets "$PREFLIGHT" --dry-run --root "$BASE"
assert_last_out_contains "dry-run notes missing desktop sync config" "desktop cloud sync config is not set"

expect_fail "dry-run --require-secrets fails without sync config" "missing required cloud sync configuration: VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY" with_signing_secrets "$PREFLIGHT" --dry-run --require-secrets --root "$BASE"
assert_last_out_contains "sync failure names VITE_SUPABASE_URL" "VITE_SUPABASE_URL"
assert_last_out_contains "sync failure names VITE_SUPABASE_ANON_KEY" "VITE_SUPABASE_ANON_KEY"

expect_fail "release mode fails without sync config" "missing required cloud sync configuration" with_signing_secrets "$PREFLIGHT" --release --tag "$TAG" --root "$BASE"

SYNC_URL_VALUE="https://sync-secret-marker.supabase.co"
expect_fail "release mode fails when only the sync URL is provided" "missing required cloud sync configuration: VITE_SUPABASE_ANON_KEY" \
  with_signing_secrets env VITE_SUPABASE_URL="$SYNC_URL_VALUE" "$PREFLIGHT" --release --tag "$TAG" --root "$BASE"
if printf '%s\n' "$LAST_OUT" | grep -Fq -- "$SYNC_URL_VALUE"; then
  fail "sync failure never prints configured values" "output leaked URL value"
else
  pass "sync failure never prints configured values"
fi

SYNC_FILE_CASE="$TEST_TMP/preflight-sync-env-file"
make_repo "$SYNC_FILE_CASE"
mkdir -p "$SYNC_FILE_CASE/apps/web"
cat > "$SYNC_FILE_CASE/apps/web/.env.local" <<'ENV'
VITE_SUPABASE_URL="https://local-file.supabase.co"
VITE_SUPABASE_ANON_KEY='local-file-anon-key'
ENV
expect_ok "release mode accepts sync config from apps/web/.env.local" \
  with_signing_secrets "$PREFLIGHT" --release --tag "$TAG" --root "$SYNC_FILE_CASE"

expect_ok "release mode passes with all secrets and matching tag" with_secrets "$PREFLIGHT" --release --tag "$TAG" --root "$BASE"
assert_last_out_contains "release preflight reports signed=true" "signed=true"

GH_RELEASE="$TEST_TMP/release.out"
expect_ok "release --github-output writes release gate outputs" with_secrets env GITHUB_OUTPUT="$GH_RELEASE" "$PREFLIGHT" --release --tag "$TAG" --root "$BASE" --github-output
expect_file_contains "release gate output mode=release" "$GH_RELEASE" "mode=release"
expect_file_contains "release gate output signed=true" "$GH_RELEASE" "signed=true"
expect_file_contains "release gate output tag=${TAG}" "$GH_RELEASE" "tag=${TAG}"

expect_fail "release mode requires --tag" "--tag" with_secrets "$PREFLIGHT" --release --root "$BASE"
expect_fail "malformed tag fails" "tag must look like vX.Y.Z" "$PREFLIGHT" --dry-run --tag "0.64.0" --root "$BASE"
expect_fail "tag mismatch fails" "version mismatch in apps/web/package.json" "$PREFLIGHT" --dry-run --tag v9.9.9 --root "$BASE"
assert_last_out_contains "tag mismatch names expected version from tag" "expected 9.9.9 from tag v9.9.9"

# ---- Version surface mismatches ----
CASE="$TEST_TMP/preflight-tauri-version"
make_repo "$CASE"
edit_json "$CASE/apps/desktop/src-tauri/tauri.conf.json" '(j) => { j.version = "9.9.9"; }'
expect_fail "tauri.conf.json version mismatch fails" "apps/desktop/src-tauri/tauri.conf.json" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-web-version"
make_repo "$CASE"
edit_json "$CASE/apps/web/package.json" '(j) => { j.version = "9.9.9"; }'
expect_fail "web package version mismatch fails" "version mismatch in apps/desktop/package.json" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-cargo-lock"
make_repo "$CASE"
node -e 'const fs=require("fs"); const p=process.argv[1]; let s=fs.readFileSync(p,"utf8"); s=s.replace(/(name = "goosh-core"\nversion = ")[^"]+/, "$19.9.9"); fs.writeFileSync(p,s);' "$CASE/Cargo.lock"
expect_fail "Cargo.lock goosh-core mismatch fails" "Cargo.lock (goosh-core)" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-pubspec"
make_repo "$CASE"
node -e 'const fs=require("fs"); const p=process.argv[1]; let s=fs.readFileSync(p,"utf8"); s=s.replace(/^version: .*$/m, "version: 9.9.9+99"); fs.writeFileSync(p,s);' "$CASE/pubspec.yaml"
expect_fail "pubspec version mismatch fails" "pubspec.yaml" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-build-number"
make_repo "$CASE"
node -e 'const fs=require("fs"); const p=process.argv[1]; let s=fs.readFileSync(p,"utf8"); s=s.replace(/const String kAppBuildNumber = \x27[^\x27]*\x27;/, "const String kAppBuildNumber = \x27999\x27;"); fs.writeFileSync(p,s);' "$CASE/lib/config/app_info.dart"
expect_fail "Android build number mismatch fails" "build number mismatch" "$PREFLIGHT" --dry-run --root "$CASE"

# ---- CHANGELOG gates ----
CASE="$TEST_TMP/preflight-changelog-missing"
make_repo "$CASE"
printf '# Changelog\n\n## [Unreleased]\n' > "$CASE/CHANGELOG.md"
expect_fail "missing CHANGELOG section fails" "CHANGELOG.md has no section" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-changelog-empty"
make_repo "$CASE"
printf '# Changelog\n\n## [Unreleased]\n\n## [%s] - 2026-12-25\n\n## [0.0.1] - 2020-01-01\n\nOld.\n' "$VERSION" > "$CASE/CHANGELOG.md"
expect_fail "empty CHANGELOG section fails" "CHANGELOG.md section for" "$PREFLIGHT" --dry-run --root "$CASE"

# ---- Tauri/updater config gates ----
CASE="$TEST_TMP/preflight-pubkey"
make_repo "$CASE"
edit_json "$CASE/apps/desktop/src-tauri/tauri.conf.json" '(j) => { j.plugins.updater.pubkey = ""; }'
expect_fail "empty updater pubkey fails" "pubkey" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-endpoints"
make_repo "$CASE"
edit_json "$CASE/apps/desktop/src-tauri/tauri.conf.json" '(j) => { j.plugins.updater.endpoints = ["http://insecure.example/latest.json"]; }'
expect_fail "non-https updater endpoint fails" "https://" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-updater-artifacts"
make_repo "$CASE"
edit_json "$CASE/apps/desktop/src-tauri/tauri.conf.json" '(j) => { j.bundle.createUpdaterArtifacts = false; }'
expect_fail "createUpdaterArtifacts=false fails" "createUpdaterArtifacts" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-targets"
make_repo "$CASE"
edit_json "$CASE/apps/desktop/src-tauri/tauri.conf.json" '(j) => { j.bundle.targets = "dmg"; }'
expect_fail "bundle targets missing msi/nsis fails" "bundle.targets" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-hardened"
make_repo "$CASE"
edit_json "$CASE/apps/desktop/src-tauri/tauri.conf.json" '(j) => { j.bundle.macOS.hardenedRuntime = false; }'
expect_fail "hardenedRuntime=false fails" "hardenedRuntime" "$PREFLIGHT" --dry-run --root "$CASE"

CASE="$TEST_TMP/preflight-min-os"
make_repo "$CASE"
edit_json "$CASE/apps/desktop/src-tauri/tauri.conf.json" '(j) => { delete j.bundle.macOS.minimumSystemVersion; }'
expect_fail "missing minimumSystemVersion fails" "minimumSystemVersion" "$PREFLIGHT" --dry-run --root "$CASE"

# ---- Working tree check ----
CASE="$TEST_TMP/preflight-clean-nongit"
make_repo "$CASE"
expect_fail "--require-clean fails outside a git worktree" "requires" with_secrets "$PREFLIGHT" --release --tag "$TAG" --root "$CASE" --require-clean

CASE="$TEST_TMP/preflight-clean-git"
make_repo "$CASE"
git -C "$CASE" init -q
git -C "$CASE" add -A
git -C "$CASE" -c user.email=test@example.com -c user.name=Test commit -q -m "fixture"
expect_ok "clean git worktree passes --require-clean" with_secrets "$PREFLIGHT" --release --tag "$TAG" --root "$CASE" --require-clean
printf '\nDirty note.\n' >> "$CASE/CHANGELOG.md"
expect_fail "dirty git worktree fails --require-clean" "working tree is not clean" with_secrets "$PREFLIGHT" --release --tag "$TAG" --root "$CASE" --require-clean

finish_tests "preflight"
