#!/usr/bin/env bash
# Writes a deterministic SHA256SUMS.txt for every top-level file in a release
# directory (excluding SHA256SUMS.txt itself).
#
# Usage: scripts/generate-sha256sums.sh <dist-dir>
set -euo pipefail

DIST="${1:-}"
if [ -z "$DIST" ] || [ "$DIST" = "-h" ] || [ "$DIST" = "--help" ]; then
  echo "Usage: scripts/generate-sha256sums.sh <dist-dir>" >&2
  [ -n "$DIST" ] && exit 0
  exit 2
fi
if [ ! -d "$DIST" ]; then
  echo "generate-sha256sums: directory not found: ${DIST}" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  HASH_BIN="sha256sum"
elif command -v shasum >/dev/null 2>&1; then
  HASH_BIN="shasum -a 256"
else
  echo "generate-sha256sums: need sha256sum or shasum on PATH" >&2
  exit 1
fi

DIST="$(cd "$DIST" && pwd)"
TMP="$DIST/.SHA256SUMS.tmp.$$"
trap 'rm -f "$TMP"' EXIT

file_count=0
: > "$TMP"
while IFS= read -r name; do
  [ -n "$name" ] || continue
  if [ ! -f "$DIST/$name" ]; then
    echo "generate-sha256sums: skipping non-regular entry: ${name}" >&2
    continue
  fi
  # shellcheck disable=SC2086
  (cd "$DIST" && $HASH_BIN "$name") >> "$TMP"
  file_count=$((file_count + 1))
done < <(cd "$DIST" && find . -maxdepth 1 -type f ! -name 'SHA256SUMS.txt' ! -name '.SHA256SUMS.tmp.*' -print | sed 's|^\./||' | LC_ALL=C sort)

if [ "$file_count" -eq 0 ]; then
  echo "generate-sha256sums: no files found to checksum in ${DIST}" >&2
  exit 1
fi

mv "$TMP" "$DIST/SHA256SUMS.txt"
trap - EXIT
echo "Wrote ${DIST}/SHA256SUMS.txt (${file_count} files)"
