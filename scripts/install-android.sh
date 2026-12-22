#!/usr/bin/env bash
# Downloads the latest (or pinned) Goosh Android APK, verifies it against
# SHA256SUMS.txt, and installs/updates it over USB with `adb install -r`.
#
# Usage:
#   scripts/install-android.sh [--version vX.Y.Z] [--dry-run]
set -euo pipefail

REPO_URL="https://github.com/banihas/goosh"
ASSET="Goosh-Android.apk"
VERSION=""
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: scripts/install-android.sh [options]

Downloads Goosh-Android.apk from GitHub Releases, verifies its SHA-256
checksum, and runs `adb install -r` so an existing install updates in place.

Options:
  --version <tag>    Install a specific release tag (for example v0.1.0)
  --dry-run          Print what would be downloaded/installed and exit
  -h, --help         Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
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
  echo "Would verify SHA-256 and run: adb install -r ${ASSET}"
  exit 0
fi

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/goosh-android.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading Goosh Android APK (${RELEASE_BASE})..."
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

ADB="$(command -v adb || true)"
if [ -z "$ADB" ] && [ -n "${ANDROID_HOME:-}" ] && [ -x "${ANDROID_HOME}/platform-tools/adb" ]; then
  ADB="${ANDROID_HOME}/platform-tools/adb"
fi
if [ -z "$ADB" ]; then
  echo "adb was not found on PATH. Install Android platform-tools, or copy the APK to your phone and open it there:" >&2
  echo "  ${RELEASE_BASE}/${ASSET}" >&2
  exit 1
fi

"$ADB" install -r "$TMP_DIR/${ASSET}"
echo "Goosh updated on the connected Android device."
