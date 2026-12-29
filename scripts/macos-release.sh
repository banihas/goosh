#!/usr/bin/env bash
# Builds, signs, notarizes, staples, verifies, and collects macOS release artifacts.
#
# Modes:
#   --signed            Release mode: imports the Developer ID Application certificate
#                       into a temporary keychain, runs Tauri (which signs, notarizes,
#                       and staples the .app before creating the updater tar), then
#                       notarizes+staples the DMG explicitly, verifies app+DMG with
#                       codesign/spctl/stapler, and collects stable asset names.
#   --unsigned-preview  Build-only dry-run mode for missing signing secrets. Never
#                       used by a tagged release publish. Marks signing-status.txt
#                       as "unsigned-preview".
#
# Usage:
#   scripts/macos-release.sh (--signed | --unsigned-preview) --out DIR [--root DIR]
#     [--tag vX.Y.Z] [--version X.Y.Z] [--skip-build]
#
# Signed releases require VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in the
# environment or apps/web/.env.local so the bundle embeds cloud sync config.
# Unsigned previews warn when they are absent.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=lib/sync-config.sh
. "$SCRIPT_DIR/lib/sync-config.sh"
MODE=""
OUT=""
TAG=""
VERSION=""
SKIP_BUILD=0

usage() {
  cat <<'EOF'
Usage: scripts/macos-release.sh (--signed | --unsigned-preview) --out <dir> [options]

Options:
  --root <dir>        Repository root (default: repo containing this script)
  --tag <vX.Y.Z>      Expected release tag (default: v<manifest version>)
  --version <X.Y.Z>   Expected version (default: tauri.conf.json version)
  --skip-build        Reuse existing bundle output (for shims/tests)
  -h, --help          Show this help
EOF
}

fail() {
  echo "macos-release: error: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --signed)
      [ -z "$MODE" ] || fail "choose only one of --signed / --unsigned-preview"
      MODE="signed"
      shift
      ;;
    --unsigned-preview)
      [ -z "$MODE" ] || fail "choose only one of --signed / --unsigned-preview"
      MODE="unsigned-preview"
      shift
      ;;
    --out)
      [ $# -ge 2 ] || fail "--out requires a directory"
      OUT="$2"
      shift 2
      ;;
    --root)
      [ $# -ge 2 ] || fail "--root requires a directory"
      ROOT="$2"
      shift 2
      ;;
    --tag)
      [ $# -ge 2 ] || fail "--tag requires vX.Y.Z"
      TAG="$2"
      shift 2
      ;;
    --version)
      [ $# -ge 2 ] || fail "--version requires X.Y.Z"
      VERSION="$2"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "unknown argument: $1"
      ;;
  esac
done

[ -n "$MODE" ] || fail "choose --signed or --unsigned-preview"
[ -n "$OUT" ] || fail "--out is required"
[ -d "$ROOT" ] || fail "root directory not found: $ROOT"
ROOT="$(cd "$ROOT" && pwd)"
case "$OUT" in
  /*) ;;
  *) OUT="$ROOT/$OUT" ;;
esac

TAURI_CONF="$ROOT/apps/desktop/src-tauri/tauri.conf.json"
[ -f "$TAURI_CONF" ] || fail "missing Tauri config: $TAURI_CONF"
if [ -z "$VERSION" ]; then
  VERSION="$(node -e 'const fs = require("fs"); const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(c.version || "");' "$TAURI_CONF" 2>/dev/null || true)"
fi
[ -n "$VERSION" ] || fail "could not determine version from ${TAURI_CONF}"
if [ -z "$TAG" ]; then
  TAG="v${VERSION}"
fi
if [ "${TAG#v}" != "$VERSION" ]; then
  fail "tag ${TAG} does not match version ${VERSION}"
fi

load_sync_config_from_env_or_file "$ROOT"

if [ "$MODE" = "signed" ]; then
  REQUIRED_VARS="APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID TAURI_SIGNING_PRIVATE_KEY"
  MISSING_VARS=""
  for name in $REQUIRED_VARS; do
    eval "value=\${${name}:-}"
    if [ -z "$value" ]; then
      MISSING_VARS="${MISSING_VARS} ${name}"
    fi
  done
  if [ -n "$MISSING_VARS" ]; then
    fail "missing required signing environment variables:${MISSING_VARS}"
  fi
  MISSING_SYNC="$(missing_sync_config_keys)"
  if [ -n "$MISSING_SYNC" ]; then
    print_sync_config_error "macos-release" "$MISSING_SYNC"
    exit 1
  fi
  for tool in security codesign spctl xcrun ditto pnpm node; do
    command -v "$tool" >/dev/null 2>&1 || fail "required tool not found on PATH: ${tool}"
  done
  if ! command -v openssl >/dev/null 2>&1; then
    fail "openssl is required to generate the temporary keychain password"
  fi
else
  MISSING_SYNC="$(missing_sync_config_keys)"
  if [ -n "$MISSING_SYNC" ]; then
    echo "macos-release: warning: unsigned preview without cloud sync config (${MISSING_SYNC}); account sign-in and cloud sync will be unavailable in this preview bundle." >&2
  fi
  for tool in ditto pnpm node; do
    command -v "$tool" >/dev/null 2>&1 || fail "required tool not found on PATH: ${tool}"
  done
fi

mkdir -p "$OUT"

WORK="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/goosh-macos-release.XXXXXX")"
KEYCHAIN="$WORK/goosh-signing.keychain-db"
P12="$WORK/certificate.p12"
KEYCHAIN_CREATED=0
ORIG_KEYCHAINS=()

cleanup() {
  local rc=$?
  set +e
  if [ "$KEYCHAIN_CREATED" = "1" ] && command -v security >/dev/null 2>&1; then
    security delete-keychain "$KEYCHAIN" >/dev/null 2>&1
  fi
  if [ "$KEYCHAIN_CREATED" = "1" ] && command -v security >/dev/null 2>&1; then
    if [ "${#ORIG_KEYCHAINS[@]}" -gt 0 ]; then
      security list-keychains -d user -s "${ORIG_KEYCHAINS[@]}" >/dev/null 2>&1
    fi
  fi
  rm -rf "$WORK"
  exit "$rc"
}
trap cleanup EXIT

if [ "$MODE" = "signed" ]; then
  while IFS= read -r keychain_entry; do
    keychain_entry="$(printf '%s' "$keychain_entry" | sed -e 's/^[[:space:]]*//' -e 's/^"//' -e 's/"$//')"
    [ -n "$keychain_entry" ] || continue
    ORIG_KEYCHAINS+=("$keychain_entry")
  done < <(security list-keychains -d user 2>/dev/null || true)

  KEYCHAIN_PASSWORD="$(openssl rand -hex 24)"
  security create-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN" >/dev/null
  KEYCHAIN_CREATED=1
  security set-keychain-settings -lut 21600 "$KEYCHAIN" >/dev/null
  security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN" >/dev/null

  if ! printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$P12" 2>/dev/null; then
    fail "APPLE_CERTIFICATE is not valid base64"
  fi
  if [ ! -s "$P12" ]; then
    fail "APPLE_CERTIFICATE decoded to an empty file"
  fi
  if ! security import "$P12" -k "$KEYCHAIN" -P "$APPLE_CERTIFICATE_PASSWORD" \
      -T /usr/bin/codesign -T /usr/bin/security -T /usr/bin/productbuild -T /usr/bin/productsign >/dev/null; then
    fail "failed to import APPLE_CERTIFICATE into the temporary keychain (check APPLE_CERTIFICATE_PASSWORD)"
  fi
  rm -f "$P12"
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KEYCHAIN_PASSWORD" "$KEYCHAIN" >/dev/null
  if [ "${#ORIG_KEYCHAINS[@]}" -gt 0 ]; then
    security list-keychains -d user -s "$KEYCHAIN" "${ORIG_KEYCHAINS[@]}" >/dev/null
  else
    security list-keychains -d user -s "$KEYCHAIN" >/dev/null
  fi

  IDENTITY_LIST="$(security find-identity -v -p codesigning "$KEYCHAIN" 2>&1 || true)"
  if ! printf '%s\n' "$IDENTITY_LIST" | grep -Fq -- "$APPLE_SIGNING_IDENTITY"; then
    {
      echo "macos-release: error: APPLE_SIGNING_IDENTITY not found in the imported certificate/keychain."
      echo "Expected identity substring: ${APPLE_SIGNING_IDENTITY}"
      echo "Available code-signing identities:"
      printf '%s\n' "$IDENTITY_LIST"
    } >&2
    exit 1
  fi

  # Tauri reads APPLE_SIGNING_IDENTITY from the temporary keychain and uses
  # APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID to notarize+staple the app before it
  # creates the updater archive. Do not pass APPLE_CERTIFICATE here (Tauri would
  # create a second keychain).
  unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
else
  unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
fi

if [ -z "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" ]; then
  unset TAURI_SIGNING_PRIVATE_KEY_PASSWORD || true
fi
export CI=true

clean_previous_bundles() {
  local base
  for base in "$ROOT/target" "$ROOT/apps/desktop/src-tauri/target"; do
    [ -d "$base/release/bundle" ] || continue
    rm -rf "$base/release/bundle/macos/Goosh.app"
    find "$base/release/bundle/macos" -maxdepth 1 -type f \( -name '*.app.tar.gz' -o -name '*.app.tar.gz.sig' \) -delete 2>/dev/null || true
    find "$base/release/bundle/dmg" -maxdepth 1 -type f -name '*.dmg' -delete 2>/dev/null || true
  done
}

if [ "$SKIP_BUILD" != "1" ]; then
  clean_previous_bundles
  echo "macos-release: building Goosh ${VERSION} (${MODE})..."
  if [ "$MODE" = "unsigned-preview" ] && [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
    if ! pnpm --dir "$ROOT/apps/desktop" tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'; then
      fail "tauri build failed (unsigned preview)"
    fi
  else
    if ! pnpm --dir "$ROOT/apps/desktop" tauri build; then
      fail "tauri build failed (${MODE})"
    fi
  fi
fi

find_artifact() {
  local kind="$1"
  local base path
  for base in "$ROOT/target" "$ROOT/apps/desktop/src-tauri/target"; do
    [ -d "$base/release/bundle" ] || continue
    case "$kind" in
      app)
        path="$(find "$base/release/bundle/macos" -maxdepth 1 -type d -name 'Goosh.app' 2>/dev/null | head -n 1 || true)"
        ;;
      dmg)
        path="$(find "$base/release/bundle/dmg" -maxdepth 1 -type f -name '*.dmg' 2>/dev/null | head -n 1 || true)"
        ;;
      updater_tar)
        path="$(find "$base/release/bundle/macos" -maxdepth 1 -type f -name '*.app.tar.gz' 2>/dev/null | head -n 1 || true)"
        ;;
      *)
        path=""
        ;;
    esac
    if [ -n "$path" ]; then
      printf '%s\n' "$path"
      return 0
    fi
  done
  return 0
}

APP="$(find_artifact app)"
DMG="$(find_artifact dmg)"
UPDATER_TAR="$(find_artifact updater_tar)"
[ -n "$APP" ] && [ -d "$APP" ] || fail "no macOS .app bundle found under target"
[ -n "$DMG" ] && [ -s "$DMG" ] || fail "no macOS .dmg bundle found under target"

if [ "$MODE" = "signed" ]; then
  [ -n "$UPDATER_TAR" ] && [ -s "$UPDATER_TAR" ] || fail "no macOS updater archive (*.app.tar.gz) found under target; TAURI_SIGNING_PRIVATE_KEY must be set"
  [ -s "${UPDATER_TAR}.sig" ] || fail "no macOS updater signature found at ${UPDATER_TAR}.sig"

  if ! xcrun stapler validate "$APP" >/dev/null 2>&1; then
    fail "app bundle is not notarized/stapled after tauri build; Tauri must notarize the app before creating the updater tar (check APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID and Tauri CLI version)"
  fi

  if xcrun stapler validate "$DMG" >/dev/null 2>&1; then
    echo "macos-release: DMG already has a stapled notarization ticket"
  else
    echo "macos-release: submitting DMG to Apple notary service..."
    NOTARY_STATUS=0
    NOTARY_RESULT="$(xcrun notarytool submit "$DMG" \
      --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID" \
      --wait --timeout 30m --output-format json 2>&1)" || NOTARY_STATUS=$?
    if [ "$NOTARY_STATUS" -ne 0 ]; then
      printf '%s\n' "$NOTARY_RESULT" >&2
      fail "notarytool submit failed for the DMG (exit ${NOTARY_STATUS})"
    fi
    NOTARY_STATE="$(printf '%s\n' "$NOTARY_RESULT" | grep -m 1 '"status"' | sed -E 's/.*"status"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/')"
    if [ "$NOTARY_STATE" != "Accepted" ]; then
      printf '%s\n' "$NOTARY_RESULT" >&2
      fail "DMG notarization was not accepted (status: ${NOTARY_STATE:-unknown})"
    fi
    if ! xcrun stapler staple "$DMG"; then
      fail "stapler staple failed for the DMG"
    fi
    if ! xcrun stapler validate "$DMG"; then
      fail "stapler validate failed for the DMG after stapling"
    fi
    echo "macos-release: DMG notarized and stapled"
  fi

  "$SCRIPT_DIR/verify-macos-release.sh" \
    --app "$APP" \
    --dmg "$DMG" \
    --identity "$APPLE_SIGNING_IDENTITY" \
    --team-id "$APPLE_TEAM_ID" \
    --updater-tar "$UPDATER_TAR" \
    --updater-sig "${UPDATER_TAR}.sig"
else
  if [ -n "$UPDATER_TAR" ] && [ ! -s "${UPDATER_TAR}.sig" ]; then
    echo "macos-release: ignoring unsigned/stale updater archive without signature: ${UPDATER_TAR}" >&2
    UPDATER_TAR=""
  fi
  if [ -n "$UPDATER_TAR" ]; then
    "$SCRIPT_DIR/verify-macos-release.sh" --app "$APP" --dmg "$DMG" --updater-tar "$UPDATER_TAR" --updater-sig "${UPDATER_TAR}.sig" --allow-unsigned-preview
  else
    "$SCRIPT_DIR/verify-macos-release.sh" --app "$APP" --dmg "$DMG" --allow-unsigned-preview
  fi
fi

rm -f "$OUT/Goosh-macOS-arm64.dmg" "$OUT/Goosh-macOS-arm64.app.zip" "$OUT/Goosh-macOS-arm64.app.tar.gz" "$OUT/Goosh-macOS-arm64.app.tar.gz.sig" "$OUT/signing-status.txt"
cp "$DMG" "$OUT/Goosh-macOS-arm64.dmg"
( cd "$(dirname "$APP")" && ditto -c -k --sequesterRsrc --keepParent "$(basename "$APP")" "$OUT/Goosh-macOS-arm64.app.zip" )
if [ -n "$UPDATER_TAR" ]; then
  cp "$UPDATER_TAR" "$OUT/Goosh-macOS-arm64.app.tar.gz"
  cp "${UPDATER_TAR}.sig" "$OUT/Goosh-macOS-arm64.app.tar.gz.sig"
fi
if [ "$MODE" = "signed" ]; then
  printf 'signed\n' > "$OUT/signing-status.txt"
else
  printf 'unsigned-preview\n' > "$OUT/signing-status.txt"
fi

echo "macos-release: collected artifacts in ${OUT}"
ls -la "$OUT"
