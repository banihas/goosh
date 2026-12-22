#!/usr/bin/env bash
# Downloads the latest (or pinned) Goosh macOS release, verifies it against
# SHA256SUMS.txt, and installs or upgrades Goosh.app in place.
#
# Usage:
#   scripts/install-macos.sh [--dest <dir>] [--version vX.Y.Z] [--dry-run]
#
# Default destination is /Applications (Goosh.app). Use --dest for a safe
# alternate location or test install.
set -euo pipefail

REPO_URL="https://github.com/banihas/goosh"
ASSET="Goosh-macOS-arm64.app.zip"
VERSION=""
DEST="/Applications"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: scripts/install-macos.sh [options]

Downloads the latest Goosh macOS (Apple Silicon) build from GitHub Releases,
verifies its SHA-256 checksum, and installs or upgrades Goosh.app.

Options:
  --dest <dir>       Install Goosh.app into <dir> (default: /Applications)
  --version <tag>    Install a specific release tag (for example v0.1.0)
  --dry-run          Print what would be downloaded/installed and exit
  -h, --help         Show this help

Stable asset: Goosh-macOS-arm64.app.zip (also Goosh-macOS-arm64.dmg for manual
installs). Re-run this script any time to upgrade to the newest release.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dest)
      [ $# -ge 2 ] || { echo "--dest requires a directory" >&2; exit 2; }
      DEST="$2"
      shift 2
      ;;
    --version)
      [ $# -ge 2 ] || { echo "--version requires a tag" >&2; exit 2; }
      VERSION="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -n "$VERSION" ]; then
  RELEASE_BASE="${REPO_URL}/releases/download/${VERSION}"
else
  RELEASE_BASE="${REPO_URL}/releases/latest/download"
fi

if [ "$DRY_RUN" = 1 ]; then
  echo "Release base: ${RELEASE_BASE}"
  echo "Would download: ${RELEASE_BASE}/SHA256SUMS.txt"
  echo "Would download: ${RELEASE_BASE}/${ASSET}"
  echo "Would verify SHA-256 of ${ASSET} against SHA256SUMS.txt"
  echo "Would install: ${DEST%/}/Goosh.app"
  exit 0
fi

if [ "$(uname -s)" != "Darwin" ]; then
  echo "This installer is for macOS. On Windows use scripts/install-windows.ps1." >&2
  exit 1
fi

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    echo "No SHA-256 tool found (need shasum or sha256sum)." >&2
    exit 1
  fi
}

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/goosh-install.XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "Downloading Goosh (${RELEASE_BASE})..."
curl -fsSL --retry 2 "${RELEASE_BASE}/SHA256SUMS.txt" -o "$TMP_DIR/SHA256SUMS.txt"
curl -fsSL --retry 2 "${RELEASE_BASE}/${ASSET}" -o "$TMP_DIR/${ASSET}"

EXPECTED="$(awk -v asset="$ASSET" '{ name=$2; sub(/^\*/, "", name); if (name == asset) { print $1; exit } }' "$TMP_DIR/SHA256SUMS.txt")"
if [ -z "$EXPECTED" ]; then
  echo "SHA256SUMS.txt does not list ${ASSET}." >&2
  exit 1
fi
ACTUAL="$(sha256_file "$TMP_DIR/${ASSET}")"
if [ "$ACTUAL" != "$EXPECTED" ]; then
  echo "Checksum mismatch for ${ASSET}!" >&2
  echo "  expected: ${EXPECTED}" >&2
  echo "  actual:   ${ACTUAL}" >&2
  exit 1
fi
echo "Verified SHA-256: ${ACTUAL}"

mkdir -p "$TMP_DIR/extract"
ditto -x -k "$TMP_DIR/${ASSET}" "$TMP_DIR/extract"
SRC_APP="$TMP_DIR/extract/Goosh.app"
if [ ! -d "$SRC_APP" ]; then
  # Some archives nest Goosh.app one level deeper; find it safely in the temp dir.
  SRC_APP="$(find "$TMP_DIR/extract" -maxdepth 3 -type d -name 'Goosh.app' | head -n 1 || true)"
fi
if [ -z "$SRC_APP" ] || [ ! -d "$SRC_APP" ]; then
  echo "The downloaded archive did not contain Goosh.app." >&2
  exit 1
fi

DEST="${DEST%/}"
TARGET="${DEST}/Goosh.app"
OSASCRIPT_BIN="$(command -v osascript || true)"

if [ "$DEST" = "/Applications" ] && [ -d "$TARGET" ] && [ -n "$OSASCRIPT_BIN" ]; then
  # Best-effort graceful quit before replacing the app bundle.
  "$OSASCRIPT_BIN" -e 'tell application "Goosh" to quit' >/dev/null 2>&1 || true
  sleep 1
fi

if [ -e "$DEST" ] && [ ! -w "$DEST" ]; then
  echo "Cannot write to ${DEST}. Re-run with sudo or choose --dest <dir>." >&2
  exit 1
fi
mkdir -p "$DEST"

BACKUP=""
if [ -d "$TARGET" ]; then
  BACKUP="${DEST}/.Goosh.app.backup.$$"
  rm -rf "$BACKUP"
  mv "$TARGET" "$BACKUP"
fi

if ! ditto "$SRC_APP" "$TARGET"; then
  echo "Install failed; restoring previous Goosh.app if present." >&2
  rm -rf "$TARGET"
  if [ -n "$BACKUP" ] && [ -d "$BACKUP" ]; then
    mv "$BACKUP" "$TARGET"
  fi
  exit 1
fi

if [ -n "$BACKUP" ]; then
  rm -rf "$BACKUP"
fi

echo "Installed Goosh to ${TARGET}."
echo "Re-run this script any time to update to the latest release."
