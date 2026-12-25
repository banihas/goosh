#!/usr/bin/env bash
# Generates the Tauri v2 static updater manifest (latest.json).
#
# Usage:
#   scripts/generate-updater-manifest.sh \
#     --version X.Y.Z --tag vX.Y.Z \
#     --notes-file release-notes-plain.txt \
#     --macos-sig dist/Goosh-macOS-arm64.app.tar.gz.sig \
#     --windows-asset Goosh-Windows-x64-setup.exe \
#     --windows-sig dist/Goosh-Windows-x64-setup.exe.sig \
#     --out dist/latest.json [--repo banihas/goosh] [--pub-date RFC3339]
set -euo pipefail

VERSION=""
TAG=""
NOTES_FILE=""
MACOS_SIG=""
WINDOWS_ASSET=""
WINDOWS_SIG=""
OUT=""
REPO="banihas/goosh"
PUB_DATE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --tag) TAG="$2"; shift 2 ;;
    --notes-file) NOTES_FILE="$2"; shift 2 ;;
    --macos-sig) MACOS_SIG="$2"; shift 2 ;;
    --windows-asset) WINDOWS_ASSET="$2"; shift 2 ;;
    --windows-sig) WINDOWS_SIG="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    --pub-date) PUB_DATE="$2"; shift 2 ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

for name in VERSION TAG NOTES_FILE MACOS_SIG WINDOWS_ASSET WINDOWS_SIG OUT; do
  if [ -z "${!name}" ]; then
    echo "Missing required option for ${name}." >&2
    exit 2
  fi
done

for file in "$NOTES_FILE" "$MACOS_SIG" "$WINDOWS_SIG"; do
  if [ ! -s "$file" ]; then
    echo "Required input file is missing or empty: ${file}" >&2
    exit 1
  fi
done

if ! printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "Version must be MAJOR.MINOR.PATCH (got: ${VERSION})." >&2
  exit 1
fi
if [ "$TAG" != "v${VERSION}" ]; then
  echo "Tag (${TAG}) must be v${VERSION} to match the manifest version." >&2
  exit 1
fi
if ! printf '%s' "$REPO" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'; then
  echo "Repo must look like owner/name (got: ${REPO})." >&2
  exit 1
fi
case "$WINDOWS_ASSET" in
  */*|*..*)
    echo "Windows updater asset must be a plain file name (got: ${WINDOWS_ASSET})." >&2
    exit 1
    ;;
esac
if [ "$(basename "$MACOS_SIG")" != "Goosh-macOS-arm64.app.tar.gz.sig" ]; then
  echo "macOS signature must be for Goosh-macOS-arm64.app.tar.gz (got: ${MACOS_SIG})." >&2
  exit 1
fi
if [ "$(basename "$WINDOWS_SIG")" != "${WINDOWS_ASSET}.sig" ]; then
  echo "Windows signature file name must be ${WINDOWS_ASSET}.sig (got: ${WINDOWS_SIG})." >&2
  exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "jq is required to generate latest.json." >&2
  exit 1
fi

if [ -z "$PUB_DATE" ]; then
  PUB_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi
if ! printf '%s' "$PUB_DATE" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'; then
  echo "Publication date must be UTC RFC3339 (YYYY-MM-DDTHH:MM:SSZ), got: ${PUB_DATE}." >&2
  exit 1
fi

MACOS_SIG_VALUE="$(tr -d '\r\n' < "$MACOS_SIG")"
WINDOWS_SIG_VALUE="$(tr -d '\r\n' < "$WINDOWS_SIG")"
for sig_label in "macOS:${MACOS_SIG_VALUE}" "Windows:${WINDOWS_SIG_VALUE}"; do
  sig_value="${sig_label#*:}"
  if ! printf '%s' "$sig_value" | grep -Eq '^[A-Za-z0-9+/]+={0,2}$'; then
    echo "The ${sig_label%%:*} updater signature is not a single base64 line." >&2
    exit 1
  fi
done
MACOS_URL="https://github.com/${REPO}/releases/download/${TAG}/Goosh-macOS-arm64.app.tar.gz"
WINDOWS_URL="https://github.com/${REPO}/releases/download/${TAG}/${WINDOWS_ASSET}"

mkdir -p "$(dirname "$OUT")"
jq -n \
  --arg version "$VERSION" \
  --rawfile notes "$NOTES_FILE" \
  --arg pub_date "$PUB_DATE" \
  --arg mac_sig "$MACOS_SIG_VALUE" \
  --arg mac_url "$MACOS_URL" \
  --arg win_sig "$WINDOWS_SIG_VALUE" \
  --arg win_url "$WINDOWS_URL" \
  '{
    version: $version,
    notes: $notes,
    pub_date: $pub_date,
    platforms: {
      "darwin-aarch64": {
        signature: $mac_sig,
        url: $mac_url
      },
      "windows-x86_64": {
        signature: $win_sig,
        url: $win_url
      }
    }
  }' > "$OUT"

# Fail early if the manifest is missing the keys the Tauri v2 updater requires.
jq -e --arg version "$VERSION" --arg mac_sig "$MACOS_SIG_VALUE" --arg win_sig "$WINDOWS_SIG_VALUE" \
  --arg mac_url "$MACOS_URL" --arg win_url "$WINDOWS_URL" '
  (.version == $version) and
  (.pub_date | type == "string" and length > 0) and
  (.platforms | keys | sort) == ["darwin-aarch64", "windows-x86_64"] and
  (.platforms["darwin-aarch64"].signature == $mac_sig) and
  (.platforms["darwin-aarch64"].url == $mac_url) and
  (.platforms["windows-x86_64"].signature == $win_sig) and
  (.platforms["windows-x86_64"].url == $win_url)
' "$OUT" >/dev/null

echo "Wrote ${OUT}"
