#!/usr/bin/env bash
# Bumps every Goosh version surface for a frequent release and moves the
# [Unreleased] CHANGELOG entries under the new version heading. Never pushes;
# with --apply it commits and creates the local annotated tag.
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
  lib/config/app_info.dart.

Moves the existing CHANGELOG.md [Unreleased] section notes under a new
## [X.Y.Z] - YYYY-MM-DD heading, leaving [Unreleased] empty at the top. If a
matching version heading already exists, its content is left unchanged. Fails
when the resulting version section would be empty.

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

# Flutter/Android is frozen and unsupported, but the release workflow retains
# its legacy APK job and release preflight/publish verify pubspec.yaml and
# lib/config/app_info.dart against the tag. Keep these surfaces in sync.
CURRENT_BUILD="$(sed -n 's/^version:[[:space:]]*[^+]*+\([0-9][0-9]*\).*/\1/p' pubspec.yaml | head -n 1)"
if [ -z "$CURRENT_BUILD" ]; then
  echo "Could not read the build number from pubspec.yaml." >&2
  exit 1
fi
NEXT_BUILD=$((CURRENT_BUILD + 1))
NEW_PUBSPEC_VERSION="${VERSION}+${NEXT_BUILD}"

VERSION_RE="$(printf '%s' "$VERSION" | sed 's/[.]/\\./g')"
CHANGELOG_HEADING="## [${VERSION}] - ${DATE}"
HAS_CHANGELOG_SECTION=0
if grep -Eq "^##[[:space:]]+\[?${VERSION_RE}\]?([[:space:]]|$)" CHANGELOG.md; then
  HAS_CHANGELOG_SECTION=1
fi

CHANGELOG_TMP="$(mktemp)"
trap 'rm -f "$CHANGELOG_TMP"' EXIT

if [ "$HAS_CHANGELOG_SECTION" = 1 ]; then
  CHANGELOG_STATUS=0
  awk -v vpat="$VERSION_RE" '
    function is_version(line) {
      return line ~ ("^##[[:space:]]+\\[?" vpat "\\]?([[:space:]]|$)")
    }
    { lines[NR] = $0 }
    END {
      found = 0
      for (i = 1; i <= NR; i++) {
        if (is_version(lines[i])) {
          found = i
          break
        }
      }
      nonempty = 0
      for (i = found + 1; found > 0 && i <= NR; i++) {
        if (lines[i] ~ /^##[[:space:]]/) break
        if (lines[i] ~ /[^[:space:]]/) {
          nonempty = 1
          break
        }
      }
      exit(nonempty ? 0 : 3)
    }
  ' CHANGELOG.md || CHANGELOG_STATUS=$?
  if [ "$CHANGELOG_STATUS" != 0 ]; then
    echo "CHANGELOG.md section for ${VERSION} is empty; add release notes before releasing." >&2
    exit 1
  fi
else
  CHANGELOG_STATUS=0
  awk -v heading="$CHANGELOG_HEADING" '
    { lines[NR] = $0 }
    END {
      unrel = 0
      for (i = 1; i <= NR; i++) {
        if (lines[i] ~ /^##[[:space:]]+\[?Unreleased\]?([[:space:]]|$)/) {
          unrel = i
          break
        }
      }
      if (unrel == 0) exit 2
      end = NR + 1
      for (i = unrel + 1; i <= NR; i++) {
        if (lines[i] ~ /^##[[:space:]]/) {
          end = i
          break
        }
      }
      first = 0
      last = 0
      for (i = unrel + 1; i < end; i++) {
        if (lines[i] ~ /[^[:space:]]/) {
          if (first == 0) first = i
          last = i
        }
      }
      if (first == 0) exit 3
      for (i = 1; i <= unrel; i++) print lines[i]
      print ""
      print heading
      print ""
      for (i = first; i <= last; i++) print lines[i]
      if (end <= NR) {
        print ""
        for (i = end; i <= NR; i++) print lines[i]
      }
    }
  ' CHANGELOG.md > "$CHANGELOG_TMP" || CHANGELOG_STATUS=$?
  case "$CHANGELOG_STATUS" in
    0) ;;
    2)
      echo "CHANGELOG.md has no [Unreleased] section to move under ${CHANGELOG_HEADING}." >&2
      exit 1
      ;;
    3)
      echo "CHANGELOG.md [Unreleased] section is empty; add release notes before releasing." >&2
      exit 1
      ;;
    *)
      echo "Could not prepare CHANGELOG.md." >&2
      exit 1
      ;;
  esac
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
  if [ "$HAS_CHANGELOG_SECTION" = 1 ]; then
    echo "  CHANGELOG.md                           already has [${VERSION}]"
  else
    echo "  CHANGELOG.md                           would move [Unreleased] notes under: ${CHANGELOG_HEADING}"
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

  if [ "$HAS_CHANGELOG_SECTION" = 0 ]; then
    mv "$CHANGELOG_TMP" CHANGELOG.md
    echo "Moved [Unreleased] notes under: ${CHANGELOG_HEADING}"
  else
    echo "CHANGELOG.md already has a ${VERSION} section; left unchanged."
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
