#!/usr/bin/env bash
# Verifies a complete Goosh release asset directory before publishing and after
# download. Checks the required asset set, SHA256SUMS completeness/digests,
# latest.json version/URLs/signatures, and cryptographic updater signatures
# against the pubkey in tauri.conf.json.
#
# Usage:
#   scripts/verify-release-assets.sh --dist DIR --tag vX.Y.Z --version X.Y.Z \
#     [--repo owner/repo] [--config PATH] \
#     [--macos-signing-status FILE] [--windows-signing-status FILE] \
#     [--allow-unsigned-preview]
#
# Strict mode (default) requires signing status files showing "signed".
# --allow-unsigned-preview accepts "unsigned-preview" and is for local previews
# only; the release workflow never uses it.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST=""
TAG=""
VERSION=""
REPO="${GITHUB_REPOSITORY:-banihas/goosh}"
CONFIG="$SCRIPT_DIR/../apps/desktop/src-tauri/tauri.conf.json"
MACOS_STATUS=""
WINDOWS_STATUS=""
ALLOW_UNSIGNED_PREVIEW=0

usage() {
  cat <<'EOF'
Usage: scripts/verify-release-assets.sh --dist <dir> --tag <vX.Y.Z> [options]

Options:
  --version <X.Y.Z>             Expected version (default: version from --tag)
  --repo <owner/name>           GitHub repository for release URLs
  --config <path>               Tauri config with plugins.updater.pubkey
  --macos-signing-status <file> macOS signing-status.txt (must be "signed")
  --windows-signing-status <file> Windows signing-status.txt (must be "signed")
  --allow-unsigned-preview      Accept unsigned-preview status (local previews only)
  -h, --help                    Show this help
EOF
}

fail() {
  echo "verify-release-assets: error: $*" >&2
  exit 1
}

info() {
  echo "verify-release-assets: $*"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dist)
      [ $# -ge 2 ] || fail "--dist requires a directory"
      DIST="$2"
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
    --repo)
      [ $# -ge 2 ] || fail "--repo requires owner/name"
      REPO="$2"
      shift 2
      ;;
    --config)
      [ $# -ge 2 ] || fail "--config requires a path"
      CONFIG="$2"
      shift 2
      ;;
    --macos-signing-status)
      [ $# -ge 2 ] || fail "--macos-signing-status requires a file"
      MACOS_STATUS="$2"
      shift 2
      ;;
    --windows-signing-status)
      [ $# -ge 2 ] || fail "--windows-signing-status requires a file"
      WINDOWS_STATUS="$2"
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

[ -n "$DIST" ] || fail "--dist is required"
[ -d "$DIST" ] || fail "dist directory not found: $DIST"
DIST="$(cd "$DIST" && pwd)"
[ -n "$TAG" ] || fail "--tag is required"
case "$TAG" in
  v[0-9]*.[0-9]*.[0-9]*) ;;
  *) fail "tag must look like vX.Y.Z (got: ${TAG})" ;;
esac
if [ -z "$VERSION" ]; then
  VERSION="${TAG#v}"
fi
if ! printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  fail "version must be MAJOR.MINOR.PATCH (got: ${VERSION})"
fi
if [ "$TAG" != "v${VERSION}" ]; then
  fail "tag (${TAG}) must equal v${VERSION}"
fi
if ! printf '%s' "$REPO" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'; then
  fail "repo must look like owner/name (got: ${REPO})"
fi
[ -f "$CONFIG" ] || fail "Tauri config not found: $CONFIG"

for tool in jq node; do
  command -v "$tool" >/dev/null 2>&1 || fail "${tool} is required"
done
if command -v sha256sum >/dev/null 2>&1; then
  HASH_BIN="sha256sum"
elif command -v shasum >/dev/null 2>&1; then
  HASH_BIN="shasum -a 256"
else
  fail "need sha256sum or shasum on PATH"
fi
command -v unzip >/dev/null 2>&1 || fail "unzip is required to inspect Goosh-web.zip"

hash_file() {
  # shellcheck disable=SC2086
  $HASH_BIN "$1" | awk '{ print $1 }'
}

# ---------------------------------------------------------------------------
# Required assets and unexpected files
# ---------------------------------------------------------------------------
CORE_REQUIRED="Goosh-macOS-arm64.dmg Goosh-macOS-arm64.app.zip Goosh-macOS-arm64.app.tar.gz Goosh-macOS-arm64.app.tar.gz.sig Goosh-Windows-x64.msi Goosh-Windows-x64-setup.exe Goosh-web.zip Goosh-Android.apk latest.json SHA256SUMS.txt"
OPTIONAL_ALLOWED="Goosh-Windows-x64-setup.exe.sig Goosh-Windows-x64-setup.nsis.zip Goosh-Windows-x64-setup.nsis.zip.sig Goosh-Windows-x64.msi.sig Goosh-Windows-x64.msi.zip Goosh-Windows-x64.msi.zip.sig"

for asset in $CORE_REQUIRED; do
  [ -f "$DIST/$asset" ] || fail "required release asset is missing: ${asset}"
  [ -s "$DIST/$asset" ] || fail "required release asset is empty: ${asset}"
done

windows_sig_found=0
for candidate in Goosh-Windows-x64-setup.exe.sig Goosh-Windows-x64-setup.nsis.zip.sig Goosh-Windows-x64.msi.sig Goosh-Windows-x64.msi.zip.sig; do
  if [ -f "$DIST/$candidate" ]; then
    windows_sig_found=1
  fi
done
[ "$windows_sig_found" = "1" ] || fail "no Windows updater signature found (expected Goosh-Windows-x64-setup.exe.sig or a supported .zip/.msi variant)"

is_allowed_asset() {
  local name="$1" allowed
  for allowed in $CORE_REQUIRED $OPTIONAL_ALLOWED; do
    if [ "$name" = "$allowed" ]; then
      return 0
    fi
  done
  return 1
}

while IFS= read -r path; do
  [ -n "$path" ] || continue
  rel="${path#./}"
  if [ ! -f "$DIST/$rel" ]; then
    fail "unexpected non-file entry in release dist: ${rel}"
  fi
  if ! is_allowed_asset "$rel"; then
    fail "unexpected file in release dist: ${rel} (not a published Goosh release asset)"
  fi
done < <(cd "$DIST" && find . -mindepth 1 -maxdepth 1 -print | LC_ALL=C sort)

# ---------------------------------------------------------------------------
# Web zip contents
# ---------------------------------------------------------------------------
WEB_ENTRIES="$(unzip -Z1 "$DIST/Goosh-web.zip" 2>/dev/null)" || fail "Goosh-web.zip is not a readable zip archive"
if ! printf '%s\n' "$WEB_ENTRIES" | grep -qx 'index.html'; then
  fail "Goosh-web.zip does not contain index.html at the archive root"
fi
if printf '%s\n' "$WEB_ENTRIES" | grep -Eq '(^|/)\.\.(/|$)|^/|(^|/)\.env'; then
  fail "Goosh-web.zip contains an unsafe or local-only path (traversal, absolute path, or .env file)"
fi

# ---------------------------------------------------------------------------
# latest.json and updater signatures
# ---------------------------------------------------------------------------
MANIFEST="$DIST/latest.json"
jq -e --arg version "$VERSION" '
  (.version == $version) and
  (.pub_date | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$")) and
  (.notes | type == "string" and (gsub("[[:space:]]"; "") | length) > 0) and
  ((.platforms | keys | sort) == ["darwin-aarch64", "windows-x86_64"])
' "$MANIFEST" >/dev/null || fail "latest.json has an invalid version, pub_date, notes, or platform set"

MACOS_URL="https://github.com/${REPO}/releases/download/${TAG}/Goosh-macOS-arm64.app.tar.gz"
MACOS_ASSET="Goosh-macOS-arm64.app.tar.gz"
[ -f "$DIST/$MACOS_ASSET.sig" ] || fail "missing macOS updater signature: ${MACOS_ASSET}.sig"
MACOS_SIG_VALUE="$(tr -d '\r\n' < "$DIST/$MACOS_ASSET.sig")"
[ -n "$MACOS_SIG_VALUE" ] || fail "macOS updater signature is empty"

jq -e --arg mac_url "$MACOS_URL" --arg mac_sig "$MACOS_SIG_VALUE" '
  (.platforms["darwin-aarch64"].url == $mac_url) and
  (.platforms["darwin-aarch64"].signature == $mac_sig)
' "$MANIFEST" >/dev/null || fail "latest.json darwin-aarch64 url/signature does not match ${MACOS_ASSET} and its .sig"

WINDOWS_URL_PREFIX="https://github.com/${REPO}/releases/download/${TAG}/"
WINDOWS_URL="$(jq -r '.platforms["windows-x86_64"].url // empty' "$MANIFEST")"
case "$WINDOWS_URL" in
  "${WINDOWS_URL_PREFIX}"*) ;;
  *) fail "latest.json windows-x86_64 url must point at ${WINDOWS_URL_PREFIX}<asset> (got: ${WINDOWS_URL})" ;;
esac
WINDOWS_ASSET="${WINDOWS_URL#${WINDOWS_URL_PREFIX}}"
[ -n "$WINDOWS_ASSET" ] || fail "latest.json windows-x86_64 url has no asset name"
case "$WINDOWS_ASSET" in
  */*|..|.)
    fail "latest.json windows-x86_64 url must point at ${WINDOWS_URL_PREFIX}<asset> (got: ${WINDOWS_URL})"
    ;;
esac
case "$WINDOWS_ASSET" in
  Goosh-Windows-x64-setup.exe|Goosh-Windows-x64-setup.nsis.zip|Goosh-Windows-x64.msi|Goosh-Windows-x64.msi.zip) ;;
  *) fail "latest.json windows-x86_64 url points at unexpected updater asset: ${WINDOWS_ASSET}" ;;
esac
[ -f "$DIST/$WINDOWS_ASSET" ] || fail "latest.json windows-x86_64 asset is missing from dist: ${WINDOWS_ASSET}"
[ -s "$DIST/$WINDOWS_ASSET.sig" ] || fail "missing Windows updater signature: ${WINDOWS_ASSET}.sig"
WINDOWS_SIG_VALUE="$(tr -d '\r\n' < "$DIST/$WINDOWS_ASSET.sig")"
jq -e --arg win_sig "$WINDOWS_SIG_VALUE" '
  (.platforms["windows-x86_64"].signature == $win_sig)
' "$MANIFEST" >/dev/null || fail "latest.json windows-x86_64 signature does not match ${WINDOWS_ASSET}.sig"

node "$SCRIPT_DIR/verify-updater-signatures.mjs" \
  --config "$CONFIG" \
  --manifest "$MANIFEST" \
  --dist "$DIST" >/dev/null || fail "updater minisign signature verification failed"

# ---------------------------------------------------------------------------
# SHA256SUMS.txt completeness and digests
# ---------------------------------------------------------------------------
SUMS="$DIST/SHA256SUMS.txt"
EXPECTED_FILES_TMP="$(mktemp "${TMPDIR:-/tmp}/goosh-expected-files.XXXXXX")"
ACTUAL_FILES_TMP="$(mktemp "${TMPDIR:-/tmp}/goosh-actual-files.XXXXXX")"
trap 'rm -f "$EXPECTED_FILES_TMP" "$ACTUAL_FILES_TMP"' EXIT

(cd "$DIST" && find . -maxdepth 1 -type f ! -name 'SHA256SUMS.txt' -print | sed 's|^\./||' | LC_ALL=C sort) > "$ACTUAL_FILES_TMP"
[ -s "$ACTUAL_FILES_TMP" ] || fail "release dist has no files to checksum"

LINE_NO=0
PREV_NAME=""
: > "$EXPECTED_FILES_TMP"
while IFS= read -r line || [ -n "$line" ]; do
  LINE_NO=$((LINE_NO + 1))
  [ -n "$line" ] || continue
  hash_part="$(printf '%s' "$line" | awk '{ print $1 }')"
  if ! printf '%s' "$hash_part" | grep -Eq '^[0-9a-f]{64}$'; then
    fail "SHA256SUMS.txt line ${LINE_NO} is malformed (expected '<sha256>  <file>')"
  fi
  name_part="$(printf '%s' "$line" | sed -E 's/^[0-9a-f]{64} [ *](.+)$/\1/')"
  if [ "$name_part" = "$line" ] || [ -z "$name_part" ]; then
    fail "SHA256SUMS.txt line ${LINE_NO} is malformed (expected two spaces and a file name)"
  fi
  case "$name_part" in
    */*|..|.) fail "SHA256SUMS.txt lists a path outside the release root: ${name_part}" ;;
  esac
  if [ "$name_part" = "SHA256SUMS.txt" ]; then
    fail "SHA256SUMS.txt must not list itself"
  fi
  if grep -Fxq -- "$name_part" "$EXPECTED_FILES_TMP"; then
    fail "SHA256SUMS.txt lists ${name_part} more than once"
  fi
  if [ -n "$PREV_NAME" ]; then
    first_sorted="$(printf '%s\n%s\n' "$PREV_NAME" "$name_part" | LC_ALL=C sort | head -n 1)"
    if [ "$first_sorted" != "$PREV_NAME" ]; then
      fail "SHA256SUMS.txt is not sorted by file name (${name_part} after ${PREV_NAME})"
    fi
  fi
  PREV_NAME="$name_part"
  [ -f "$DIST/$name_part" ] || fail "SHA256SUMS.txt lists a file that is not in dist: ${name_part}"
  printf '%s\n' "$name_part" >> "$EXPECTED_FILES_TMP"
done < "$SUMS"

while IFS= read -r actual_name; do
  [ -n "$actual_name" ] || continue
  if ! grep -Fxq -- "$actual_name" "$EXPECTED_FILES_TMP"; then
    fail "SHA256SUMS.txt does not list ${actual_name}"
  fi
done < "$ACTUAL_FILES_TMP"

while IFS= read -r line || [ -n "$line" ]; do
  [ -n "$line" ] || continue
  expected_hash="$(printf '%s' "$line" | awk '{ print $1 }')"
  name_part="$(printf '%s' "$line" | sed -E 's/^[0-9a-f]{64} [ *](.+)$/\1/')"
  actual_hash="$(hash_file "$DIST/$name_part")"
  if [ "$actual_hash" != "$expected_hash" ]; then
    fail "SHA256SUMS.txt digest mismatch for ${name_part}: expected ${expected_hash}, got ${actual_hash}"
  fi
done < "$SUMS"

# ---------------------------------------------------------------------------
# Signing status
# ---------------------------------------------------------------------------
check_signing_status() {
  local label="$1" file="$2"
  if [ -z "$file" ]; then
    if [ "$ALLOW_UNSIGNED_PREVIEW" = "1" ]; then
      info "WARNING: ${label} signing status not provided (preview mode)"
      return 0
    fi
    fail "missing --${label}-signing-status file (required in strict release mode)"
  fi
  [ -f "$file" ] || fail "${label} signing status file not found: ${file}"
  local value
  value="$(tr -d '\r\n' < "$file")"
  if [ "$value" = "signed" ]; then
    info "${label} signing status: signed"
    return 0
  fi
  if [ "$ALLOW_UNSIGNED_PREVIEW" = "1" ]; then
    case "$value" in
      unsigned-preview|preview-unsigned)
        info "WARNING: ${label} signing status is ${value} (accepted only in preview mode)"
        return 0
        ;;
    esac
  fi
  fail "${label} signing status is '${value}', refusing to treat artifacts as a publishable signed release"
}

check_signing_status "macos" "$MACOS_STATUS"
check_signing_status "windows" "$WINDOWS_STATUS"

info "OK (version ${VERSION}, tag ${TAG}, repo ${REPO}, $(wc -l < "$SUMS" | tr -d ' ') checksummed files, updater signatures verified)"
