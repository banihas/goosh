#!/usr/bin/env bash
# Verifies macOS release artifacts for a signed, notarized, stapled build.
#
# Usage:
#   scripts/verify-macos-release.sh --app path/Goosh.app --dmg path/Goosh.dmg \
#     [--identity "Developer ID Application: ..."] [--team-id TEAMID] \
#     [--updater-tar path/Goosh-macOS-arm64.app.tar.gz] [--updater-sig path/Goosh.app.tar.gz.sig]
#   scripts/verify-macos-release.sh --app ... --dmg ... --allow-unsigned-preview
#
# Signed mode runs codesign, spctl (Gatekeeper), and xcrun stapler validation on
# both the .app and the .dmg and fails closed on any failure. --allow-unsigned-preview
# only checks that the preview artifacts exist and is never used by the publish job.
set -euo pipefail

APP=""
DMG=""
IDENTITY=""
TEAM_ID=""
UPDATER_TAR=""
UPDATER_SIG=""
ALLOW_UNSIGNED_PREVIEW=0

usage() {
  cat <<'EOF'
Usage: scripts/verify-macos-release.sh --app <Goosh.app> --dmg <Goosh.dmg> [options]

Options:
  --identity <name>        Expected Developer ID Application identity substring
  --team-id <TEAMID>       Expected Apple Team ID in the code signature
  --updater-tar <path>     Updater archive to require (and its .sig)
  --updater-sig <path>     Explicit updater signature path (default: <updater-tar>.sig)
  --allow-unsigned-preview Only check preview artifact presence; skip signing checks
  -h, --help               Show this help
EOF
}

fail() {
  echo "verify-macos-release: error: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --app)
      [ $# -ge 2 ] || fail "--app requires a path"
      APP="$2"
      shift 2
      ;;
    --dmg)
      [ $# -ge 2 ] || fail "--dmg requires a path"
      DMG="$2"
      shift 2
      ;;
    --identity)
      [ $# -ge 2 ] || fail "--identity requires a value"
      IDENTITY="$2"
      shift 2
      ;;
    --team-id)
      [ $# -ge 2 ] || fail "--team-id requires a value"
      TEAM_ID="$2"
      shift 2
      ;;
    --updater-tar)
      [ $# -ge 2 ] || fail "--updater-tar requires a path"
      UPDATER_TAR="$2"
      shift 2
      ;;
    --updater-sig)
      [ $# -ge 2 ] || fail "--updater-sig requires a path"
      UPDATER_SIG="$2"
      shift 2
      ;;
    --allow-unsigned-preview)
      ALLOW_UNSIGNED_PREVIEW=1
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

[ -n "$APP" ] || fail "--app is required"
[ -n "$DMG" ] || fail "--dmg is required"
[ -d "$APP" ] || fail "app bundle not found: $APP"
[ -s "$DMG" ] || fail "DMG not found or empty: $DMG"

if [ -z "$UPDATER_SIG" ] && [ -n "$UPDATER_TAR" ]; then
  UPDATER_SIG="${UPDATER_TAR}.sig"
fi
if [ -n "$UPDATER_TAR" ]; then
  [ -s "$UPDATER_TAR" ] || fail "updater archive not found or empty: $UPDATER_TAR"
  [ -s "$UPDATER_SIG" ] || fail "updater signature not found or empty: $UPDATER_SIG"
  if ! tr -d '\r\n' < "$UPDATER_SIG" | grep -Eq '^[A-Za-z0-9+/]+={0,2}$'; then
    fail "updater signature is not a single base64 minisign signature line: $UPDATER_SIG"
  fi
fi

if [ "$ALLOW_UNSIGNED_PREVIEW" = "1" ]; then
  echo "verify-macos-release: unsigned preview artifacts present (app, dmg$( [ -n "$UPDATER_TAR" ] && printf ', updater tar+sig' )); signing NOT verified."
  exit 0
fi

for tool in codesign spctl xcrun; do
  command -v "$tool" >/dev/null 2>&1 || fail "required macOS tool not found on PATH: ${tool}"
done

RUN_OUTPUT=""
run_checked() {
  local label="$1"
  shift
  local status=0
  RUN_OUTPUT="$("$@" 2>&1)" || status=$?
  if [ "$status" -ne 0 ]; then
    {
      echo "verify-macos-release: error: ${label} failed (exit ${status}): $*"
      printf '%s\n' "$RUN_OUTPUT"
    } >&2
    exit 1
  fi
  echo "ok - ${label}"
}

require_output() {
  local label="$1"
  local pattern="$2"
  if ! printf '%s\n' "$RUN_OUTPUT" | grep -Eq -- "$pattern"; then
    {
      echo "verify-macos-release: error: ${label} did not match required pattern: ${pattern}"
      printf '%s\n' "$RUN_OUTPUT"
    } >&2
    exit 1
  fi
}

run_checked "codesign verify app (deep, strict)" codesign --verify --deep --strict --verbose=2 "$APP"
run_checked "codesign display app" codesign -dv --verbose=4 "$APP"
require_output "app code signature" 'Authority=Developer ID Application'
require_output "app hardened runtime" 'flags=0x[0-9a-fA-F]+\(runtime'
if [ -n "$IDENTITY" ]; then
  if ! printf '%s\n' "$RUN_OUTPUT" | grep -Fq -- "$IDENTITY"; then
    fail "app code signature does not contain the expected identity: ${IDENTITY}"
  fi
fi
if [ -n "$TEAM_ID" ]; then
  if ! printf '%s\n' "$RUN_OUTPUT" | grep -Fq -- "TeamIdentifier=${TEAM_ID}"; then
    fail "app code signature does not contain the expected TeamIdentifier=${TEAM_ID}"
  fi
fi

run_checked "spctl assess app" spctl -a -vv --type execute "$APP"
require_output "app Gatekeeper assessment" 'accepted'
require_output "app notarization source" 'Notarized Developer ID'
run_checked "stapler validate app" xcrun stapler validate "$APP"

run_checked "codesign verify dmg" codesign --verify --verbose=2 "$DMG"
run_checked "codesign display dmg" codesign -dv --verbose=4 "$DMG"
require_output "dmg code signature" 'Authority=Developer ID Application'
if [ -n "$IDENTITY" ]; then
  if ! printf '%s\n' "$RUN_OUTPUT" | grep -Fq -- "$IDENTITY"; then
    fail "dmg code signature does not contain the expected identity: ${IDENTITY}"
  fi
fi
if [ -n "$TEAM_ID" ]; then
  if ! printf '%s\n' "$RUN_OUTPUT" | grep -Fq -- "TeamIdentifier=${TEAM_ID}"; then
    fail "dmg code signature does not contain the expected TeamIdentifier=${TEAM_ID}"
  fi
fi
run_checked "spctl assess dmg" spctl -a -vv --type open --context context:primary-signature "$DMG"
require_output "dmg Gatekeeper assessment" 'accepted'
require_output "dmg notarization source" 'Notarized Developer ID'
run_checked "stapler validate dmg" xcrun stapler validate "$DMG"

echo "verify-macos-release: OK (signed, notarized, stapled: app + dmg${UPDATER_TAR:+, updater signature present})"
