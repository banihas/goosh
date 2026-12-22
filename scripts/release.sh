#!/usr/bin/env bash
# Bumps every Goosh version surface for a frequent release and prepares the
# CHANGELOG heading. Never pushes; with --apply it commits and creates the
# local annotated tag.
#
# Usage:
#   scripts/release.sh <X.Y.Z> [--date YYYY-MM-DD] [--dry-run] [--apply]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION=""
DATE="$(date -u +%Y-%m-%d)"
DRY_RUN=0
APPLY=0

usage() {
  cat <<'EOF'
Usage: scripts/release.sh <X.Y.Z> [options]

Updates every version surface consistently:
  apps/web/package.json, apps/desktop/package.json,
  Cargo.toml (workspace), apps/desktop/src-tauri/Cargo.toml, Cargo.lock,
  apps/desktop/src-tauri/tauri.conf.json, pubspec.yaml (X.Y.Z+N, N incremented),
  lib/config/app_info.dart, and test/p2_settings_ui_test.dart.

Also requires a matching CHANGELOG.md section heading and inserts one
(## [X.Y.Z] - YYYY-MM-DD) when missing.

Options:
  --date <YYYY-MM-DD>  Date for the inserted CHANGELOG heading (default: UTC today)
  --dry-run            Print the planned changes and next steps; write nothing
  --apply              Commit the bumped files and create the local tag vX.Y.Z
                       (never pushes)
  -h, --help           Show this help

Without --apply the script only edits files and prints the commit/tag/push
commands. The tag push triggers .github/workflows/release.yml.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --date)
      [ $# -ge 2 ] || { echo "--date requires YYYY-MM-DD" >&2; exit 2; }
      DATE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --apply)
      APPLY=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [ -n "$VERSION" ]; then
        echo "Unexpected argument: $1" >&2
        exit 2
      fi
      VERSION="$1"
      shift
      ;;
  esac
done

if [ -z "$VERSION" ]; then
  echo "Missing version." >&2
  usage >&2
  exit 2
fi
if ! printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "Version must be MAJOR.MINOR.PATCH (got: ${VERSION})." >&2
  exit 2
fi
if ! printf '%s' "$DATE" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'; then
  echo "Date must be YYYY-MM-DD (got: ${DATE})." >&2
  exit 2
fi

for required in \
  apps/web/package.json \
  apps/desktop/package.json \
  Cargo.toml \
  Cargo.lock \
  apps/desktop/src-tauri/Cargo.toml \
  apps/desktop/src-tauri/tauri.conf.json \
  pubspec.yaml \
  lib/config/app_info.dart \
  CHANGELOG.md; do
  if [ ! -f "$required" ]; then
    echo "Missing expected file: ${required}" >&2
    exit 1
  fi
done

CURRENT_BUILD="$(sed -n 's/^version:[[:space:]]*[^+]*+\([0-9][0-9]*\).*/\1/p' pubspec.yaml | head -n 1)"
if [ -z "$CURRENT_BUILD" ]; then
  echo "Could not read the build number from pubspec.yaml." >&2
  exit 1
fi
NEXT_BUILD=$((CURRENT_BUILD + 1))
NEW_PUBSPEC_VERSION="${VERSION}+${NEXT_BUILD}"

CHANGELOG_HEADING="## [${VERSION}] - ${DATE}"
HAS_CHANGELOG_SECTION=0
if grep -Eq "^##[[:space:]]+\[?${VERSION}\]?([[:space:]]|$)" CHANGELOG.md; then
  HAS_CHANGELOG_SECTION=1
fi

echo "Bumping Goosh to ${VERSION} (Android build ${NEXT_BUILD})."
if [ "$DRY_RUN" = 1 ]; then
  echo "[dry-run] Would update:"
  echo "  apps/web/package.json                  -> ${VERSION}"
  echo "  apps/desktop/package.json              -> ${VERSION}"
  echo "  Cargo.toml [workspace.package]         -> ${VERSION}"
  echo "  apps/desktop/src-tauri/Cargo.toml      -> ${VERSION}"
  echo "  Cargo.lock (goosh-core/goosh-desktop)  -> ${VERSION}"
  echo "  apps/desktop/src-tauri/tauri.conf.json -> ${VERSION}"
  echo "  pubspec.yaml                           -> ${NEW_PUBSPEC_VERSION}"
  echo "  lib/config/app_info.dart               -> ${VERSION} / build ${NEXT_BUILD}"
  echo "  test/p2_settings_ui_test.dart          -> Goosh ${VERSION}"
  if [ "$HAS_CHANGELOG_SECTION" = 1 ]; then
    echo "  CHANGELOG.md                           already has [${VERSION}]"
  else
    echo "  CHANGELOG.md                           would insert: ${CHANGELOG_HEADING}"
  fi
else
  # Slurp mode replaces only the first match per file (one version field each).
  VERSION="$VERSION" perl -0pi -e 's/"version":\s*"[^"]+"/"version": "$ENV{VERSION}"/' apps/web/package.json
  VERSION="$VERSION" perl -0pi -e 's/"version":\s*"[^"]+"/"version": "$ENV{VERSION}"/' apps/desktop/package.json
  VERSION="$VERSION" perl -0pi -e 's/^version = "[^"]+"/version = "$ENV{VERSION}"/m' Cargo.toml
  VERSION="$VERSION" perl -0pi -e 's/^version = "[^"]+"/version = "$ENV{VERSION}"/m' apps/desktop/src-tauri/Cargo.toml
  VERSION="$VERSION" perl -0pi -e 's/"version":\s*"[^"]+"/"version": "$ENV{VERSION}"/' apps/desktop/src-tauri/tauri.conf.json
  VERSION="$VERSION" perl -0pi -e 's/(name = "goosh-core"\nversion = ")[^"]+(")/${1}$ENV{VERSION}${2}/; s/(name = "goosh-desktop"\nversion = ")[^"]+(")/${1}$ENV{VERSION}${2}/' Cargo.lock
  NEW="$NEW_PUBSPEC_VERSION" perl -0pi -e 's/^version:.*$/version: $ENV{NEW}/m' pubspec.yaml
  VERSION="$VERSION" BUILD="$NEXT_BUILD" NEW="$NEW_PUBSPEC_VERSION" perl -pi -e 's/const String kAppVersion = \x27[^\x27]*\x27;/const String kAppVersion = \x27$ENV{VERSION}\x27;/; s/const String kAppBuildNumber = \x27[^\x27]*\x27;/const String kAppBuildNumber = \x27$ENV{BUILD}\x27;/; s/\(version: [^)]*\)/(version: $ENV{NEW})/' lib/config/app_info.dart
  if [ -f test/p2_settings_ui_test.dart ]; then
    VERSION="$VERSION" perl -pi -e 's/Goosh \d+\.\d+\.\d+/Goosh $ENV{VERSION}/g' test/p2_settings_ui_test.dart
  fi

  if [ "$HAS_CHANGELOG_SECTION" = 0 ]; then
    tmp="$(mktemp)"
    awk -v heading="$CHANGELOG_HEADING" '
      { lines[NR] = $0 }
      END {
        insert_at = 0
        in_unreleased = 0
        for (i = 1; i <= NR; i++) {
          if (lines[i] ~ /^##[[:space:]]+\[?Unreleased\]?([[:space:]]|$)/) {
            in_unreleased = 1
            continue
          }
          if (in_unreleased && lines[i] ~ /^##[[:space:]]/) {
            insert_at = i
            break
          }
        }
        if (insert_at == 0) {
          for (i = 1; i <= NR; i++) {
            if (lines[i] ~ /^##[[:space:]]/) {
              insert_at = i
              break
            }
          }
        }
        if (insert_at == 0) {
          for (i = 1; i <= NR; i++) print lines[i]
          if (NR > 0 && lines[NR] != "") print ""
          print heading
          print ""
          exit
        }
        for (i = 1; i <= NR; i++) {
          if (i == insert_at) {
            print heading
            print ""
          }
          print lines[i]
        }
      }
    ' CHANGELOG.md > "$tmp"
    mv "$tmp" CHANGELOG.md
    echo "Inserted CHANGELOG heading: ${CHANGELOG_HEADING}"
  else
    echo "CHANGELOG.md already has a ${VERSION} section."
  fi
fi

TOUCHED=(
  apps/web/package.json
  apps/desktop/package.json
  Cargo.toml
  Cargo.lock
  apps/desktop/src-tauri/Cargo.toml
  apps/desktop/src-tauri/tauri.conf.json
  pubspec.yaml
  lib/config/app_info.dart
  test/p2_settings_ui_test.dart
  CHANGELOG.md
)

TAG="v${VERSION}"

if [ "$DRY_RUN" = 1 ]; then
  echo
  echo "[dry-run] Next steps:"
  echo "  git add ${TOUCHED[*]}"
  echo "  git commit -m \"Release Goosh ${TAG}\""
  echo "  git tag -a \"${TAG}\" -m \"Goosh ${TAG}\""
  echo "  git push origin main"
  echo "  git push origin \"${TAG}\""
  exit 0
fi

if [ "$APPLY" = 1 ]; then
  if git rev-parse -q --verify "refs/tags/${TAG}" >/dev/null 2>&1; then
    echo "Tag ${TAG} already exists locally; refusing to overwrite." >&2
    exit 1
  fi
  git add "${TOUCHED[@]}"
  git commit -m "Release Goosh ${TAG}"
  git tag -a "${TAG}" -m "Goosh ${TAG}"
  echo
  echo "Created commit and local tag ${TAG}. Review and push with:"
  echo "  git push origin main"
  echo "  git push origin \"${TAG}\""
else
  echo
  echo "Version files updated and CHANGELOG prepared. Commit, tag, and push with:"
  echo "  git add ${TOUCHED[*]}"
  echo "  git commit -m \"Release Goosh ${TAG}\""
  echo "  git tag -a \"${TAG}\" -m \"Goosh ${TAG}\""
  echo "  git push origin main"
  echo "  git push origin \"${TAG}\""
  echo
  echo "The tag push triggers .github/workflows/release.yml; users then update in-app or via scripts/install-*."
fi
