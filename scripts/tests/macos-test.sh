#!/usr/bin/env bash
# Tests for scripts/verify-macos-release.sh and scripts/macos-release.sh using PATH shims
# (no real signing/notarization credentials needed).
set -u
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

VERIFY_MAC="$TESTS_ROOT/scripts/verify-macos-release.sh"
RELEASE_MAC="$TESTS_ROOT/scripts/macos-release.sh"
VERSION="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' "$TESTS_ROOT/apps/desktop/src-tauri/tauri.conf.json")"

unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
unset VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY

SHIMS="$TEST_TMP/macos-bin"
SHIM_LOG="$TEST_TMP/macos-shim.log"
SHIM_STATE="$TEST_TMP/macos-shim-state"
mkdir -p "$SHIMS" "$SHIM_STATE"
: > "$SHIM_LOG"
export SHIM_LOG SHIM_STATE
export PATH="$SHIMS:$PATH"

write_shims() {
  cat > "$SHIMS/security" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
echo "security ${1:-}" >> "$SHIM_LOG"
cmd="${1:-}"
last=""
for arg in "$@"; do last="$arg"; done
case "$cmd" in
  list-keychains)
    if [ "${4:-}" = "-s" ]; then
      echo "security list-keychains-set" >> "$SHIM_LOG"
      exit 0
    fi
    echo '    "/Users/test/Library/Keychains/login.keychain-db"'
    ;;
  create-keychain)
    touch "$last"
    ;;
  delete-keychain)
    rm -f "$last"
    ;;
  import)
    password=""
    keychain=""
    prev=""
    for arg in "$@"; do
      [ "$prev" = "-P" ] && password="$arg"
      [ "$prev" = "-k" ] && keychain="$arg"
      prev="$arg"
    done
    if [ -n "${SHIM_EXPECTED_P12_PASSWORD:-}" ] && [ "$password" != "$SHIM_EXPECTED_P12_PASSWORD" ]; then
      echo "security import: wrong password" >&2
      exit 1
    fi
    [ -n "$keychain" ] && touch "$keychain"
    ;;
  find-identity)
    if [ "${SHIM_NO_IDENTITY:-0}" = "1" ]; then
      echo "     0 valid identities found"
    else
      echo '  1) ABCDEF0123456789ABCDEF0123456789ABCDEF01 "Developer ID Application: Test Signer (TEAM123456)"'
    fi
    ;;
  set-keychain-settings|unlock-keychain|set-key-partition-list)
    ;;
esac
exit 0
SHIM

  cat > "$SHIMS/pnpm" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
echo "pnpm $*" >> "$SHIM_LOG"
echo "APPLE_CERTIFICATE=${APPLE_CERTIFICATE:-unset}" >> "$SHIM_LOG"
echo "APPLE_SIGNING_IDENTITY=${APPLE_SIGNING_IDENTITY:-unset}" >> "$SHIM_LOG"
echo "APPLE_ID=${APPLE_ID:-unset}" >> "$SHIM_LOG"
echo "VITE_SUPABASE_URL=${VITE_SUPABASE_URL:-unset}" >> "$SHIM_LOG"
echo "VITE_SUPABASE_ANON_KEY=${VITE_SUPABASE_ANON_KEY:-unset}" >> "$SHIM_LOG"
if [ "${SHIM_PNPM_FAIL:-0}" = "1" ]; then
  exit 1
fi
build_dir=""
prev=""
for arg in "$@"; do
  [ "$prev" = "--dir" ] && build_dir="$arg"
  prev="$arg"
done
if [ -z "$build_dir" ]; then
  echo "pnpm shim: missing --dir" >&2
  exit 2
fi
root="$(cd "$build_dir/../.." && pwd)"
bundle="$root/target/release/bundle"
mkdir -p "$bundle/macos/Goosh.app/Contents/MacOS" "$bundle/dmg"
printf 'binary\n' > "$bundle/macos/Goosh.app/Contents/MacOS/Goosh"
printf 'plist\n' > "$bundle/macos/Goosh.app/Contents/Info.plist"
printf 'dmg payload\n' > "$bundle/dmg/Goosh_test_aarch64.dmg"
config_override=0
for arg in "$@"; do
  case "$arg" in
    *createUpdaterArtifacts*false*) config_override=1 ;;
  esac
done
if [ "$config_override" = "0" ] && [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  printf 'updater tar payload\n' > "$bundle/macos/Goosh.app.tar.gz"
  printf 'dGVzdA==\n' > "$bundle/macos/Goosh.app.tar.gz.sig"
fi
if [ -n "${APPLE_ID:-}" ] && [ "${SHIM_NO_APP_STAPLE:-0}" != "1" ] && [ "${APPLE_SIGNING_IDENTITY:-}" != "unset" ]; then
  touch "$SHIM_STATE/app-stapled"
fi
exit 0
SHIM

  cat > "$SHIMS/ditto" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
echo "ditto $*" >> "$SHIM_LOG"
src=""
dest=""
for arg in "$@"; do
  src="$dest"
  dest="$arg"
done
mkdir -p "$(dirname "$dest")"
printf 'ditto zip of %s\n' "$src" > "$dest"
SHIM

  cat > "$SHIMS/codesign" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
echo "codesign $*" >> "$SHIM_LOG"
path=""
for arg in "$@"; do path="$arg"; done
joined=" $* "
if [[ "$joined" == *" --verify "* ]]; then
  if [ "${SHIM_CODESIGN_DMG_VERIFY_FAIL:-0}" = "1" ] && [[ "$path" == *.dmg ]]; then
    echo "codesign: DMG signature invalid" >&2
    exit 1
  fi
  rc="${SHIM_CODESIGN_VERIFY_RC:-0}"
  if [ "$rc" != "0" ]; then
    echo "codesign: verification failed" >&2
    exit "$rc"
  fi
  echo "$path: valid on disk"
  exit 0
fi
if [[ "$joined" == *" -dv "* || "$joined" == *" -d --verbose"* ]]; then
  if [ "${SHIM_CODESIGN_DV_RC:-0}" != "0" ]; then
    exit "${SHIM_CODESIGN_DV_RC}"
  fi
  signer="Test Signer"
  team="TEAM123456"
  flags="0x10000(runtime)"
  if [ "${SHIM_WRONG_TEAM:-0}" = "1" ]; then team="OTHERTEAM"; fi
  if [ "${SHIM_APP_WRONG_IDENTITY:-0}" = "1" ]; then signer="Wrong Signer"; fi
  if [[ "$path" == *.dmg ]]; then
    if [ "${SHIM_DMG_WRONG_IDENTITY:-0}" = "1" ]; then signer="Wrong Signer"; fi
    if [ "${SHIM_DMG_NO_AUTHORITY:-0}" = "1" ]; then
      echo "CodeDirectory v=20500 size=100 flags=0x0 hashes=1 location=embedded"
      echo "TeamIdentifier=${team}"
      exit 0
    fi
  else
    if [ "${SHIM_APP_NO_RUNTIME:-0}" = "1" ]; then flags="0x0"; fi
  fi
  echo "Executable=${path}/Contents/MacOS/Goosh"
  echo "CodeDirectory v=20500 size=100 flags=${flags} hashes=1 location=embedded"
  echo "Authority=Developer ID Application: ${signer} (${team})"
  echo "Authority=Developer ID Certification Authority"
  echo "Authority=Apple Root CA"
  echo "TeamIdentifier=${team}"
  exit 0
fi
exit 0
SHIM

  cat > "$SHIMS/spctl" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
echo "spctl $*" >> "$SHIM_LOG"
path=""
for arg in "$@"; do
  case "$arg" in
    *.app|*.dmg) path="$arg" ;;
  esac
done
mode="${SHIM_SPCTL_MODE:-accepted}"
case "$mode" in
  rejected)
    echo "${path}: rejected" >&2
    exit 3
    ;;
  not-notarized)
    echo "${path}: accepted" >&2
    echo "source=Developer ID" >&2
    exit 0
    ;;
  *)
    echo "${path}: accepted" >&2
    echo "source=Notarized Developer ID" >&2
    echo "origin=Developer ID Application: Test Signer (TEAM123456)" >&2
    exit 0
    ;;
esac
SHIM

  cat > "$SHIMS/xcrun" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
echo "xcrun $*" >> "$SHIM_LOG"
mode="${1:-}"
action="${2:-}"
last=""
for arg in "$@"; do last="$arg"; done
case "$mode" in
  stapler)
    case "$action" in
      validate)
        if [[ "$last" == *.dmg ]]; then
          if [ -f "$SHIM_STATE/dmg-stapled" ] && [ "${SHIM_DMG_VALIDATE_FAIL:-0}" != "1" ]; then
            echo "The validate action worked!"
            exit 0
          fi
        else
          if [ -f "$SHIM_STATE/app-stapled" ] && [ "${SHIM_APP_VALIDATE_FAIL:-0}" != "1" ]; then
            echo "The validate action worked!"
            exit 0
          fi
        fi
        echo "does not have a ticket stapled" >&2
        exit 65
        ;;
      staple)
        if [ "${SHIM_STAPLE_FAIL:-0}" = "1" ]; then
          echo "stapler failed" >&2
          exit 65
        fi
        case "$last" in
          *.dmg) touch "$SHIM_STATE/dmg-stapled" ;;
          *.app) touch "$SHIM_STATE/app-stapled" ;;
        esac
        echo "The staple and validate action worked!"
        exit 0
        ;;
    esac
    ;;
  notarytool)
    if [ "${SHIM_NOTARY_RC:-0}" != "0" ]; then
      echo "notarytool transport error" >&2
      exit "$SHIM_NOTARY_RC"
    fi
    if [ "${SHIM_NOTARY_STATUS:-Accepted}" = "Invalid" ]; then
      echo '{"status":"Invalid","message":"The signature does not include a secure timestamp."}'
    else
      echo '{"status":"Accepted","id":"test-request"}'
    fi
    exit 0
    ;;
esac
exit 0
SHIM

  chmod +x "$SHIMS/security" "$SHIMS/pnpm" "$SHIMS/ditto" "$SHIMS/codesign" "$SHIMS/spctl" "$SHIMS/xcrun"
}

reset_shims() {
  rm -rf "$SHIM_STATE"
  mkdir -p "$SHIM_STATE"
  : > "$SHIM_LOG"
}

write_shims

FIXTURE="$TEST_TMP/macos-fixture"
APP="$FIXTURE/Goosh.app"
DMG="$FIXTURE/Goosh.dmg"
UPDATER="$FIXTURE/Goosh.app.tar.gz"
mkdir -p "$APP/Contents" "$FIXTURE"
printf 'dmg payload\n' > "$DMG"
printf 'updater payload\n' > "$UPDATER"
printf 'dGVzdA==\n' > "$UPDATER.sig"

fresh_tickets() {
  reset_shims
  touch "$SHIM_STATE/app-stapled" "$SHIM_STATE/dmg-stapled"
}

# ---- verify-macos-release.sh ----
fresh_tickets
expect_ok "valid signed/notarized/stapled app+dmg passes verification" \
  "$VERIFY_MAC" --app "$APP" --dmg "$DMG" \
  --identity "Developer ID Application: Test Signer" --team-id TEAM123456 \
  --updater-tar "$UPDATER" --updater-sig "$UPDATER.sig"
assert_last_out_contains "verification reports stapled app" "stapler validate app"
assert_last_out_contains "verification reports Gatekeeper app" "spctl assess app"

fresh_tickets
expect_fail "codesign verify failure fails macOS verification" "codesign verify app" \
  env SHIM_CODESIGN_VERIFY_RC=1 "$VERIFY_MAC" --app "$APP" --dmg "$DMG"

fresh_tickets
expect_fail "missing hardened runtime fails macOS verification" "hardened runtime" \
  env SHIM_APP_NO_RUNTIME=1 "$VERIFY_MAC" --app "$APP" --dmg "$DMG"

fresh_tickets
expect_fail "wrong app identity fails macOS verification" "expected identity" \
  env SHIM_APP_WRONG_IDENTITY=1 "$VERIFY_MAC" --app "$APP" --dmg "$DMG" --identity "Developer ID Application: Test Signer"

fresh_tickets
expect_fail "wrong TeamIdentifier fails macOS verification" "TeamIdentifier=TEAM123456" \
  env SHIM_WRONG_TEAM=1 "$VERIFY_MAC" --app "$APP" --dmg "$DMG" --team-id TEAM123456

fresh_tickets
expect_fail "spctl rejection fails macOS verification" "spctl assess app" \
  env SHIM_SPCTL_MODE=rejected "$VERIFY_MAC" --app "$APP" --dmg "$DMG"

fresh_tickets
expect_fail "accepted but unnotarized app fails macOS verification" "notarization source" \
  env SHIM_SPCTL_MODE=not-notarized "$VERIFY_MAC" --app "$APP" --dmg "$DMG"

fresh_tickets
rm -f "$SHIM_STATE/app-stapled"
expect_fail "unstapled app fails macOS verification" "stapler validate app" \
  "$VERIFY_MAC" --app "$APP" --dmg "$DMG"

fresh_tickets
expect_fail "unstapled dmg fails macOS verification" "stapler validate dmg" \
  env SHIM_DMG_VALIDATE_FAIL=1 "$VERIFY_MAC" --app "$APP" --dmg "$DMG"

fresh_tickets
expect_fail "dmg signed by wrong identity fails macOS verification" "dmg code signature" \
  env SHIM_DMG_WRONG_IDENTITY=1 "$VERIFY_MAC" --app "$APP" --dmg "$DMG" --identity "Developer ID Application: Test Signer"

fresh_tickets
expect_fail "unsigned dmg signature fails macOS verification" "dmg code signature" \
  env SHIM_DMG_NO_AUTHORITY=1 "$VERIFY_MAC" --app "$APP" --dmg "$DMG"

fresh_tickets
expect_fail "invalid dmg codesign signature fails macOS verification" "codesign verify dmg" \
  env SHIM_CODESIGN_DMG_VERIFY_FAIL=1 "$VERIFY_MAC" --app "$APP" --dmg "$DMG"

fresh_tickets
expect_fail "missing updater signature fails macOS verification" "updater signature not found" \
  "$VERIFY_MAC" --app "$APP" --dmg "$DMG" --updater-tar "$UPDATER" --updater-sig "$FIXTURE/missing.sig"

printf 'not base64 !!\n' > "$FIXTURE/bad.sig"
fresh_tickets
expect_fail "malformed updater signature fails macOS verification" "single base64" \
  "$VERIFY_MAC" --app "$APP" --dmg "$DMG" --updater-tar "$UPDATER" --updater-sig "$FIXTURE/bad.sig"

fresh_tickets
expect_ok "allow-unsigned-preview skips signing checks" \
  "$VERIFY_MAC" --app "$APP" --dmg "$DMG" --allow-unsigned-preview
assert_last_out_contains "preview verification says signing not verified" "signing NOT verified"

expect_fail "missing app bundle fails macOS verification" "app bundle not found" \
  "$VERIFY_MAC" --app "$FIXTURE/Missing.app" --dmg "$DMG" --allow-unsigned-preview

# ---- macos-release.sh ----
ROOT_FIXTURE="$TEST_TMP/macos-root"
mkdir -p "$ROOT_FIXTURE/apps/desktop/src-tauri"
cp "$TESTS_ROOT/apps/desktop/src-tauri/tauri.conf.json" "$ROOT_FIXTURE/apps/desktop/src-tauri/tauri.conf.json"
P12_B64="$(printf 'fake p12 bytes' | base64 | tr -d '\r\n')"

run_signed() {
  env \
    APPLE_CERTIFICATE="$P12_B64" \
    APPLE_CERTIFICATE_PASSWORD=p12pass \
    APPLE_SIGNING_IDENTITY='Developer ID Application: Test Signer (TEAM123456)' \
    APPLE_ID=test@example.com \
    APPLE_PASSWORD=app-specific-password \
    APPLE_TEAM_ID=TEAM123456 \
    TAURI_SIGNING_PRIVATE_KEY='dummy-updater-key' \
    VITE_SUPABASE_URL='https://macos-test.supabase.co' \
    VITE_SUPABASE_ANON_KEY='macos-test-anon-key' \
    SHIM_EXPECTED_P12_PASSWORD=p12pass \
    "$@"
}

run_signing_only() {
  env \
    APPLE_CERTIFICATE="$P12_B64" \
    APPLE_CERTIFICATE_PASSWORD=p12pass \
    APPLE_SIGNING_IDENTITY='Developer ID Application: Test Signer (TEAM123456)' \
    APPLE_ID=test@example.com \
    APPLE_PASSWORD=app-specific-password \
    APPLE_TEAM_ID=TEAM123456 \
    TAURI_SIGNING_PRIVATE_KEY='dummy-updater-key' \
    SHIM_EXPECTED_P12_PASSWORD=p12pass \
    "$@"
}

reset_shims
OUT_SIGNED="$TEST_TMP/macos-out-signed"
expect_ok "signed macOS release builds, notarizes, staples, verifies, collects" \
  run_signed "$RELEASE_MAC" --signed --out "$OUT_SIGNED" --root "$ROOT_FIXTURE" --version "$VERSION" --tag "v${VERSION}"
expect_file_exists "collected Goosh-macOS-arm64.dmg" "$OUT_SIGNED/Goosh-macOS-arm64.dmg"
expect_file_exists "collected Goosh-macOS-arm64.app.zip" "$OUT_SIGNED/Goosh-macOS-arm64.app.zip"
expect_file_exists "collected Goosh-macOS-arm64.app.tar.gz" "$OUT_SIGNED/Goosh-macOS-arm64.app.tar.gz"
expect_file_exists "collected Goosh-macOS-arm64.app.tar.gz.sig" "$OUT_SIGNED/Goosh-macOS-arm64.app.tar.gz.sig"
expect_file_contains "signed macOS status file" "$OUT_SIGNED/signing-status.txt" "signed"
expect_file_contains "keychain import was attempted" "$SHIM_LOG" "security import"
expect_file_contains "temporary keychain was created" "$SHIM_LOG" "security create-keychain"
expect_file_contains "temporary keychain was deleted" "$SHIM_LOG" "security delete-keychain"
expect_file_contains "keychain search list was restored" "$SHIM_LOG" "security list-keychains-set"
expect_file_contains "Tauri did not receive APPLE_CERTIFICATE" "$SHIM_LOG" "APPLE_CERTIFICATE=unset"
expect_file_contains "Tauri received APPLE_SIGNING_IDENTITY" "$SHIM_LOG" "APPLE_SIGNING_IDENTITY=Developer ID Application: Test Signer"
expect_file_contains "Tauri received sync URL" "$SHIM_LOG" "VITE_SUPABASE_URL=https://macos-test.supabase.co"
expect_file_contains "Tauri received sync anon key" "$SHIM_LOG" "VITE_SUPABASE_ANON_KEY=macos-test-anon-key"
expect_file_contains "DMG was submitted for notarization" "$SHIM_LOG" "notarytool submit"
expect_file_contains "DMG was stapled" "$SHIM_LOG" "stapler staple"
expect_file_contains "DMG was validated after stapling" "$SHIM_LOG" "stapler validate"

# Signed release without cloud sync config must fail before any signing/build work.
reset_shims
OUT_NO_SYNC="$TEST_TMP/macos-out-no-sync"
expect_fail "signed macOS release without sync config fails before build" "missing required cloud sync configuration: VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY" \
  run_signing_only "$RELEASE_MAC" --signed --out "$OUT_NO_SYNC" --root "$ROOT_FIXTURE" --version "$VERSION"
expect_file_not_contains "sync failure does not invoke pnpm" "$SHIM_LOG" "pnpm "
expect_file_not_contains "sync failure does not create a signing keychain" "$SHIM_LOG" "security create-keychain"

# Signed release accepts sync config from apps/web/.env.local.
SYNC_ROOT_FIXTURE="$TEST_TMP/macos-sync-root"
mkdir -p "$SYNC_ROOT_FIXTURE/apps/desktop/src-tauri" "$SYNC_ROOT_FIXTURE/apps/web"
cp "$TESTS_ROOT/apps/desktop/src-tauri/tauri.conf.json" "$SYNC_ROOT_FIXTURE/apps/desktop/src-tauri/tauri.conf.json"
cat > "$SYNC_ROOT_FIXTURE/apps/web/.env.local" <<'ENV'
VITE_SUPABASE_URL="https://local-file.supabase.co"
VITE_SUPABASE_ANON_KEY='local-file-anon-key'
ENV
reset_shims
OUT_SYNC_FILE="$TEST_TMP/macos-out-sync-file"
expect_ok "signed macOS release accepts sync config from apps/web/.env.local" \
  run_signing_only "$RELEASE_MAC" --signed --out "$OUT_SYNC_FILE" --root "$SYNC_ROOT_FIXTURE" --version "$VERSION"
expect_file_contains "Tauri received sync URL from .env.local" "$SHIM_LOG" "VITE_SUPABASE_URL=https://local-file.supabase.co"
expect_file_contains "Tauri received sync anon key from .env.local" "$SHIM_LOG" "VITE_SUPABASE_ANON_KEY=local-file-anon-key"

# Rejected notarization must fail and still clean up the keychain.
reset_shims
OUT_REJECTED="$TEST_TMP/macos-out-rejected"
expect_fail "rejected DMG notarization fails closed" "notarization was not accepted" \
  run_signed env SHIM_NOTARY_STATUS=Invalid "$RELEASE_MAC" --signed --out "$OUT_REJECTED" --root "$ROOT_FIXTURE" --version "$VERSION"
expect_file_contains "keychain deleted after notarization failure" "$SHIM_LOG" "security delete-keychain"
expect_file_absent "no collected DMG after notarization failure" "$OUT_REJECTED/Goosh-macOS-arm64.dmg"

# Notary transport error must fail closed.
reset_shims
expect_fail "notarytool transport error fails closed" "notarytool submit failed" \
  run_signed env SHIM_NOTARY_RC=1 "$RELEASE_MAC" --signed --out "$TEST_TMP/macos-out-notary-rc" --root "$ROOT_FIXTURE" --version "$VERSION"

# App must already be stapled by Tauri after build.
reset_shims
expect_fail "unstapled app after Tauri build fails closed" "not notarized/stapled after tauri build" \
  run_signed env SHIM_NO_APP_STAPLE=1 "$RELEASE_MAC" --signed --out "$TEST_TMP/macos-out-no-app-staple" --root "$ROOT_FIXTURE" --version "$VERSION"

# Wrong p12 password must fail during import.
reset_shims
expect_fail "wrong certificate password fails closed" "failed to import APPLE_CERTIFICATE" \
  run_signed env SHIM_EXPECTED_P12_PASSWORD=wrong-p12pass "$RELEASE_MAC" --signed --out "$TEST_TMP/macos-out-bad-p12" --root "$ROOT_FIXTURE" --version "$VERSION"
expect_file_contains "keychain deleted after import failure" "$SHIM_LOG" "security delete-keychain"

# Identity mismatch must fail closed.
reset_shims
expect_fail "identity not present in imported certificate fails closed" "APPLE_SIGNING_IDENTITY not found" \
  run_signed env SHIM_NO_IDENTITY=1 "$RELEASE_MAC" --signed --out "$TEST_TMP/macos-out-no-identity" --root "$ROOT_FIXTURE" --version "$VERSION"

# Missing signing environment must fail before doing any work.
expect_fail "signed macOS release without credentials fails" "missing required signing environment variables" \
  env -u APPLE_CERTIFICATE -u APPLE_CERTIFICATE_PASSWORD -u APPLE_SIGNING_IDENTITY -u APPLE_ID -u APPLE_PASSWORD -u APPLE_TEAM_ID -u TAURI_SIGNING_PRIVATE_KEY \
  "$RELEASE_MAC" --signed --out "$TEST_TMP/macos-out-missing" --root "$ROOT_FIXTURE" --version "$VERSION"

# Unsigned preview mode (no credentials, no updater key).
reset_shims
OUT_PREVIEW="$TEST_TMP/macos-out-preview"
expect_ok "unsigned preview builds and collects without credentials" \
  env -u APPLE_CERTIFICATE -u APPLE_CERTIFICATE_PASSWORD -u APPLE_SIGNING_IDENTITY -u APPLE_ID -u APPLE_PASSWORD -u APPLE_TEAM_ID -u TAURI_SIGNING_PRIVATE_KEY -u VITE_SUPABASE_URL -u VITE_SUPABASE_ANON_KEY \
  "$RELEASE_MAC" --unsigned-preview --out "$OUT_PREVIEW" --root "$ROOT_FIXTURE" --version "$VERSION"
assert_last_out_contains "unsigned preview warns when sync config is missing" "unsigned preview without cloud sync config"
expect_file_contains "unsigned preview status file" "$OUT_PREVIEW/signing-status.txt" "unsigned-preview"
expect_file_exists "unsigned preview collects dmg" "$OUT_PREVIEW/Goosh-macOS-arm64.dmg"
expect_file_exists "unsigned preview collects app zip" "$OUT_PREVIEW/Goosh-macOS-arm64.app.zip"
expect_file_absent "unsigned preview without updater key omits updater tar" "$OUT_PREVIEW/Goosh-macOS-arm64.app.tar.gz"
expect_file_contains "unsigned preview disables updater artifacts when key is missing" "$SHIM_LOG" "createUpdaterArtifacts"
expect_file_not_contains "unsigned preview does not create a signing keychain" "$SHIM_LOG" "security create-keychain"
expect_file_not_contains "unsigned preview does not notarize" "$SHIM_LOG" "notarytool submit"
expect_file_contains "unsigned preview unsets stale Apple identity" "$SHIM_LOG" "APPLE_SIGNING_IDENTITY=unset"

# Unsigned preview with a Tauri updater key present still marks artifacts unsigned-preview.
reset_shims
OUT_PREVIEW_KEY="$TEST_TMP/macos-out-preview-key"
expect_ok "unsigned preview with updater key collects updater artifacts but stays unsigned-preview" \
  env TAURI_SIGNING_PRIVATE_KEY=dummy-key APPLE_SIGNING_IDENTITY=stale APPLE_ID=stale \
  "$RELEASE_MAC" --unsigned-preview --out "$OUT_PREVIEW_KEY" --root "$ROOT_FIXTURE" --version "$VERSION"
expect_file_contains "unsigned preview with key status file" "$OUT_PREVIEW_KEY/signing-status.txt" "unsigned-preview"
expect_file_exists "unsigned preview with key collects updater tar" "$OUT_PREVIEW_KEY/Goosh-macOS-arm64.app.tar.gz"
expect_file_exists "unsigned preview with key collects updater sig" "$OUT_PREVIEW_KEY/Goosh-macOS-arm64.app.tar.gz.sig"
expect_file_contains "unsigned preview with key unsets stale Apple identity" "$SHIM_LOG" "APPLE_SIGNING_IDENTITY=unset"
expect_file_not_contains "unsigned preview with key does not create a signing keychain" "$SHIM_LOG" "security create-keychain"

finish_tests "macos"
