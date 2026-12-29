#!/usr/bin/env bash
# Release preflight for Goosh.
#
# Modes:
#   --release        Strict gate for a tagged release: requires --tag, all signing
#                    secrets, version/tag agreement, a non-empty CHANGELOG section,
#                    and valid Tauri/updater config. Exits non-zero on any gap.
#   --dry-run        Local/CI build-only preflight without requiring signing secrets
#                    or a tag. With --require-secrets it requires the full secret set.
#   --unsigned-check Alias for --dry-run without the secret requirement; checks that
#                    the repo is configured for an unsigned local build.
#
# Optional:
#   --tag vX.Y.Z            Verify the tag matches every version surface.
#   --root DIR              Repository root to check (default: this script's parent).
#   --require-secrets       Require all release signing secrets even in dry-run mode.
#                           Release mode and --require-secrets also require
#                           VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.
#   --require-clean         Require a clean git working tree (used by tag releases).
#   --github-output         Append mode/signed/tag/version to $GITHUB_OUTPUT.
#
# Secrets are read from the environment (never printed). Required for signed
# releases: APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY,
# APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID, WINDOWS_CERTIFICATE,
# WINDOWS_CERTIFICATE_PASSWORD, TAURI_SIGNING_PRIVATE_KEY.
# Release mode and --dry-run --require-secrets also require the desktop cloud
# sync config VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (environment or
# apps/web/.env.local); values are never printed.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=lib/sync-config.sh
. "$SCRIPT_DIR/lib/sync-config.sh"

MODE=""
TAG=""
REPO="banihas/goosh"
REQUIRE_SECRETS=0
REQUIRE_CLEAN=0
GITHUB_OUTPUT_FLAG=0

usage() {
  cat <<'EOF'
Usage: scripts/release-preflight.sh (--release | --dry-run | --unsigned-check) [options]

Modes:
  --release         Strict tagged-release gate (requires --tag and all signing secrets)
  --dry-run         Build-only preflight that tolerates missing signing secrets
  --unsigned-check  Check unsigned local build readiness (alias for --dry-run)

Options:
  --tag <vX.Y.Z>      Verify the tag matches every version surface
  --root <dir>        Repository root to check (default: repo containing this script)
  --require-secrets   Require all signing secrets (release mode always requires them)
  --require-clean     Fail if the git working tree has changes
  --github-output     Write mode/signed/tag/version to $GITHUB_OUTPUT
  -h, --help          Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --release)
      [ -z "$MODE" ] || { echo "Only one mode may be given." >&2; exit 2; }
      MODE="release"
      shift
      ;;
    --dry-run)
      [ -z "$MODE" ] || { echo "Only one mode may be given." >&2; exit 2; }
      MODE="dry-run"
      shift
      ;;
    --unsigned-check)
      [ -z "$MODE" ] || { echo "Only one mode may be given." >&2; exit 2; }
      MODE="unsigned-check"
      shift
      ;;
    --tag)
      [ $# -ge 2 ] || { echo "--tag requires vX.Y.Z" >&2; exit 2; }
      TAG="$2"
      shift 2
      ;;
    --root)
      [ $# -ge 2 ] || { echo "--root requires a directory" >&2; exit 2; }
      ROOT="$2"
      shift 2
      ;;
    --repo)
      [ $# -ge 2 ] || { echo "--repo requires owner/repo" >&2; exit 2; }
      REPO="$2"
      shift 2
      ;;
    --require-secrets)
      REQUIRE_SECRETS=1
      shift
      ;;
    --require-clean)
      REQUIRE_CLEAN=1
      shift
      ;;
    --github-output)
      GITHUB_OUTPUT_FLAG=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -z "$MODE" ]; then
  echo "release-preflight: error: choose --release, --dry-run, or --unsigned-check" >&2
  usage >&2
  exit 2
fi

fail() {
  echo "release-preflight: error: $*" >&2
  exit 1
}

info() {
  echo "release-preflight: $*"
}

[ -d "$ROOT" ] || fail "root directory does not exist: $ROOT"
ROOT="$(cd "$ROOT" && pwd)"

load_sync_config_from_env_or_file "$ROOT"

for required_file in \
  apps/web/package.json \
  apps/desktop/package.json \
  Cargo.toml \
  Cargo.lock \
  apps/desktop/src-tauri/Cargo.toml \
  apps/desktop/src-tauri/tauri.conf.json \
  pubspec.yaml \
  lib/config/app_info.dart \
  CHANGELOG.md; do
  [ -f "$ROOT/$required_file" ] || fail "missing expected file: $required_file (root: $ROOT)"
done

command -v jq >/dev/null 2>&1 || fail "jq is required for release preflight"
command -v node >/dev/null 2>&1 || fail "node (Node 22+) is required for release preflight"

TAURI_CONF="$ROOT/apps/desktop/src-tauri/tauri.conf.json"

web_version="$(jq -r '.version // empty' "$ROOT/apps/web/package.json")"
desktop_version="$(jq -r '.version // empty' "$ROOT/apps/desktop/package.json")"
tauri_version="$(jq -r '.version // empty' "$TAURI_CONF")"
cargo_workspace_version="$(awk -F'"' '/^[[:space:]]*version[[:space:]]*=/ { print $2; exit }' "$ROOT/Cargo.toml")"
cargo_desktop_version="$(awk -F'"' '/^[[:space:]]*version[[:space:]]*=/ { print $2; exit }' "$ROOT/apps/desktop/src-tauri/Cargo.toml")"

cargo_lock_version() {
  awk -v pkg="$1" '
    /^\[\[package\]\]/ { name = ""; version = "" }
    /^name = "/ {
      line = $0
      sub(/^name = "/, "", line)
      sub(/"$/, "", line)
      name = line
    }
    /^version = "/ {
      line = $0
      sub(/^version = "/, "", line)
      sub(/"$/, "", line)
      version = line
    }
    name == pkg && version != "" { print version; exit }
  ' "$ROOT/Cargo.lock"
}

cargo_lock_core_version="$(cargo_lock_version goosh-core)"
cargo_lock_desktop_version="$(cargo_lock_version goosh-desktop)"
pubspec_version="$(sed -n 's/^version:[[:space:]]*\([^+[:space:]]*\).*/\1/p' "$ROOT/pubspec.yaml" | head -n 1)"
pubspec_build="$(sed -n 's/^version:[[:space:]]*[^+]*+\([0-9][0-9]*\).*/\1/p' "$ROOT/pubspec.yaml" | head -n 1)"
app_info_version="$(sed -n "s/^const String kAppVersion = '\([^']*\)';.*/\1/p" "$ROOT/lib/config/app_info.dart" | head -n 1)"
app_info_build="$(sed -n "s/^const String kAppBuildNumber = '\([^']*\)';.*/\1/p" "$ROOT/lib/config/app_info.dart" | head -n 1)"

if [ -n "$TAG" ]; then
  case "$TAG" in
    v*) ;;
    *) fail "tag must look like vX.Y.Z (got: ${TAG})" ;;
  esac
  if ! printf '%s' "${TAG#v}" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
    fail "tag must look like vX.Y.Z (got: ${TAG})"
  fi
fi

if [ "$MODE" = "release" ]; then
  [ -n "$TAG" ] || fail "release mode requires --tag vX.Y.Z"
fi

if [ "$MODE" = "release" ]; then
  VERSION="${TAG#v}"
elif [ -n "$TAG" ]; then
  VERSION="${TAG#v}"
else
  VERSION="$web_version"
fi
[ -n "$VERSION" ] || fail "could not read the version from apps/web/package.json"
printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail "version is not MAJOR.MINOR.PATCH: ${VERSION}"

check_version() {
  local file="$1"
  local found="$2"
  if [ -z "$found" ]; then
    fail "could not read the version from ${file}"
  fi
  if [ "$found" != "$VERSION" ]; then
    fail "version mismatch in ${file}: expected ${VERSION}${TAG:+ from tag ${TAG}}, found ${found}"
  fi
}

check_version "apps/web/package.json" "$web_version"
check_version "apps/desktop/package.json" "$desktop_version"
check_version "apps/desktop/src-tauri/tauri.conf.json" "$tauri_version"
check_version "Cargo.toml [workspace.package]" "$cargo_workspace_version"
check_version "apps/desktop/src-tauri/Cargo.toml" "$cargo_desktop_version"
check_version "Cargo.lock (goosh-core)" "$cargo_lock_core_version"
check_version "Cargo.lock (goosh-desktop)" "$cargo_lock_desktop_version"
check_version "pubspec.yaml" "$pubspec_version"
check_version "lib/config/app_info.dart kAppVersion" "$app_info_version"

if [ -z "$pubspec_build" ] || [ -z "$app_info_build" ]; then
  fail "could not read the Android build number from pubspec.yaml / lib/config/app_info.dart"
fi
if [ "$pubspec_build" != "$app_info_build" ]; then
  fail "build number mismatch: pubspec.yaml has ${pubspec_build}, lib/config/app_info.dart has ${app_info_build}"
fi

VERSION_RE="$(printf '%s' "$VERSION" | sed 's/[.]/\\./g')"
CHANGELOG_STATUS=0
awk -v vpat="$VERSION_RE" '
  function is_heading(line) {
    return line ~ ("^##[[:space:]]+\\[?" vpat "\\]?([[:space:]]|$)")
  }
  { lines[NR] = $0 }
  END {
    found = 0
    for (i = 1; i <= NR; i++) {
      if (is_heading(lines[i])) { found = i; break }
    }
    if (found == 0) exit 2
    nonempty = 0
    for (i = found + 1; i <= NR; i++) {
      if (lines[i] ~ /^##[[:space:]]/) break
      if (lines[i] ~ /[^[:space:]]/) { nonempty = 1; break }
    }
    exit(nonempty ? 0 : 3)
  }
' "$ROOT/CHANGELOG.md" || CHANGELOG_STATUS=$?
case "$CHANGELOG_STATUS" in
  0) ;;
  2) fail "CHANGELOG.md has no section for ${VERSION}; add '## [${VERSION}] - YYYY-MM-DD' before releasing" ;;
  3) fail "CHANGELOG.md section for ${VERSION} is empty; add release notes before releasing" ;;
  *) fail "could not inspect CHANGELOG.md for ${VERSION}" ;;
esac

jq -e '.bundle.active == true' "$TAURI_CONF" >/dev/null \
  || fail "Tauri config bundle.active must be true"
jq -e '
  (.bundle.targets == "all") or
  ((.bundle.targets | type) == "array" and
   (.bundle.targets | index("dmg")) != null and
   (.bundle.targets | index("msi")) != null and
   (.bundle.targets | index("nsis")) != null)
' "$TAURI_CONF" >/dev/null \
  || fail "Tauri bundle.targets must be \"all\" or include dmg, msi, and nsis"
jq -e '
  (.bundle.macOS | type) == "object" and
  (.bundle.macOS.minimumSystemVersion | type) == "string" and
  (.bundle.macOS.minimumSystemVersion | length) > 0
' "$TAURI_CONF" >/dev/null \
  || fail "Tauri bundle.macOS.minimumSystemVersion must be set (Goosh supports macOS 13+)"
jq -e '.bundle.macOS.hardenedRuntime != false' "$TAURI_CONF" >/dev/null \
  || fail "Tauri bundle.macOS.hardenedRuntime must not be disabled"
jq -e '
  (.plugins.updater.pubkey | type) == "string" and
  (.plugins.updater.pubkey | length) > 0 and
  (.plugins.updater.endpoints | type) == "array" and
  (.plugins.updater.endpoints | length) > 0
' "$TAURI_CONF" >/dev/null \
  || fail "Tauri plugins.updater.pubkey and plugins.updater.endpoints must be configured"

if ! node "$SCRIPT_DIR/verify-updater-signatures.mjs" --check-config --config "$TAURI_CONF" >/dev/null; then
  fail "Tauri updater config failed validation (pubkey/endpoints/createUpdaterArtifacts); run: node scripts/verify-updater-signatures.mjs --check-config"
fi

REQUIRED_SECRETS="APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID WINDOWS_CERTIFICATE WINDOWS_CERTIFICATE_PASSWORD TAURI_SIGNING_PRIVATE_KEY"
MISSING_SECRETS=""
for secret_name in $REQUIRED_SECRETS; do
  eval "secret_value=\${${secret_name}:-}"
  if [ -z "$secret_value" ]; then
    if [ -z "$MISSING_SECRETS" ]; then
      MISSING_SECRETS="$secret_name"
    else
      MISSING_SECRETS="${MISSING_SECRETS}
${secret_name}"
    fi
  fi
done

secret_hint() {
  case "$1" in
    APPLE_CERTIFICATE) echo "base64-encoded Developer ID Application .p12 certificate" ;;
    APPLE_CERTIFICATE_PASSWORD) echo "password chosen when exporting that .p12" ;;
    APPLE_SIGNING_IDENTITY) echo "Developer ID Application identity common name (security find-identity -v -p codesigning)" ;;
    APPLE_ID) echo "Apple ID email used for notarization" ;;
    APPLE_PASSWORD) echo "app-specific password for that Apple ID (not the Apple ID password)" ;;
    APPLE_TEAM_ID) echo "Apple Developer Team ID" ;;
    WINDOWS_CERTIFICATE) echo "base64-encoded Authenticode code-signing .pfx (with private key)" ;;
    WINDOWS_CERTIFICATE_PASSWORD) echo "password for that .pfx" ;;
    TAURI_SIGNING_PRIVATE_KEY) echo "Tauri minisign updater private key content (or file path) matching plugins.updater.pubkey" ;;
    *) echo "" ;;
  esac
}

print_missing_secrets() {
  local name hint
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    hint="$(secret_hint "$name")"
    if [ -n "$hint" ]; then
      printf '  - %s (%s)\n' "$name" "$hint"
    else
      printf '  - %s\n' "$name"
    fi
  done <<EOF
$MISSING_SECRETS
EOF
}

if [ -n "$MISSING_SECRETS" ]; then
  if [ "$MODE" = "release" ] || [ "$REQUIRE_SECRETS" = "1" ]; then
    {
      echo "release-preflight: error: missing required release signing secrets:"
      print_missing_secrets
      echo "Configure them in GitHub repository Settings -> Secrets and variables -> Actions,"
      echo "or export them locally for a signed build. Never commit keys or certificates."
      echo "See docs/releasing.md for how to obtain each value and for rotation guidance."
    } >&2
    exit 1
  fi
  info "signing secrets are not configured; this build will be UNSIGNED (build-only/dry-run):"
  print_missing_secrets
fi

SIGNED="true"
if [ -n "$MISSING_SECRETS" ]; then
  SIGNED="false"
fi

if [ "$MODE" = "release" ] && [ "$SIGNED" != "true" ]; then
  fail "release mode requires all signing secrets"
fi

if [ "$MODE" = "release" ] || [ "$REQUIRE_SECRETS" = "1" ]; then
  MISSING_SYNC="$(missing_sync_config_keys)"
  if [ -n "$MISSING_SYNC" ]; then
    print_sync_config_error "release-preflight" "$MISSING_SYNC"
    exit 1
  fi
else
  MISSING_SYNC="$(missing_sync_config_keys)"
  if [ -n "$MISSING_SYNC" ]; then
    info "desktop cloud sync config is not set (${MISSING_SYNC}); this local-only build will not offer account sign-in or sync"
  fi
fi

if [ "$REQUIRE_CLEAN" = "1" ]; then
  if git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    dirty="$(git -C "$ROOT" status --porcelain)"
    if [ -n "$dirty" ]; then
      {
        echo "release-preflight: error: working tree is not clean:"
        printf '%s\n' "$dirty" | sed 's/^/  /'
      } >&2
      exit 1
    fi
  else
    fail "--require-clean requires ${ROOT} to be a git worktree"
  fi
fi

if [ -z "$TAG" ]; then
  TAG="v${VERSION}"
fi

if [ "$GITHUB_OUTPUT_FLAG" = "1" ]; then
  [ -n "${GITHUB_OUTPUT:-}" ] || fail "--github-output requires GITHUB_OUTPUT to be set"
  out_mode="preview"
  if [ "$MODE" = "release" ]; then
    out_mode="release"
  fi
  {
    echo "mode=${out_mode}"
    echo "signed=${SIGNED}"
    echo "tag=${TAG}"
    echo "version=${VERSION}"
  } >> "$GITHUB_OUTPUT"
fi

info "OK (mode=${MODE}, version=${VERSION}, tag=${TAG}, signed=${SIGNED}, repo=${REPO})"
