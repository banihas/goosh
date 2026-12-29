#!/usr/bin/env bash
# Builds the Goosh desktop app (Tauri 2) on the current host.
#
# Usage: scripts/build-desktop.sh [--debug] [--env-file PATH] [--local-only]
# Requires: pnpm, Node 22+, Rust 1.92+ (cargo), and host Tauri prerequisites
# (macOS: Command Line Tools; Windows: MSVC build tools + WebView2).
#
# Web sync config uses the same VITE_SUPABASE_URL and
# VITE_SUPABASE_ANON_KEY as the browser build. Put them in shell environment,
# apps/web/.env.local (picked up automatically), or pass --env-file PATH. Only
# public VITE_* values are exported from the file. Both Supabase values are
# required unless --local-only is passed; never commit env files or use the
# Supabase service-role key.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/sync-config.sh
. "$SCRIPT_DIR/lib/sync-config.sh"

usage() {
  cat <<'EOF'
Usage: scripts/build-desktop.sh [--debug] [--env-file PATH]

  --debug             Build a debug Tauri bundle.
  --env-file PATH     Load public VITE_* build variables from an env file
                      (for example apps/web/.env.local) before building web.
  --local-only        Explicitly build without requiring cloud sync config
                      (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).
  -h, --help          Show this help.

Cloud sync config is required by default so release-capable bundles can sign
in and sync; the script fails naming missing variables rather than silently
producing a sync-less bundle. Without TAURI_SIGNING_PRIVATE_KEY the script
builds an unsigned local bundle without updater artifacts.
EOF
}

BUILD_ARGS=(build)
ENV_FILE=""
LOCAL_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --debug)
      BUILD_ARGS+=(--debug)
      shift
      ;;
    --env-file)
      [ $# -ge 2 ] || { echo "--env-file requires a path" >&2; exit 2; }
      ENV_FILE="$2"
      shift 2
      ;;
    --local-only)
      LOCAL_ONLY=1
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

if [ -n "$ENV_FILE" ]; then
  if [ ! -f "$ENV_FILE" ]; then
    echo "Env file not found: $ENV_FILE" >&2
    exit 1
  fi
  load_public_vite_env_file "$ENV_FILE"
fi

load_sync_config_from_env_or_file "$ROOT"

if [ "$LOCAL_ONLY" = "1" ]; then
  echo "build-desktop: warning: --local-only: building without the cloud sync requirement; account sign-in and cloud sync are disabled in this bundle." >&2
else
  MISSING_SYNC="$(missing_sync_config_keys)"
  if [ -n "$MISSING_SYNC" ]; then
    print_sync_config_error "build-desktop" "$MISSING_SYNC"
    exit 1
  fi
fi

pnpm --dir "$ROOT" install --frozen-lockfile
pnpm --dir "$ROOT/apps/web" build

if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  # Local unsigned development builds must work without updater credentials.
  echo "No TAURI_SIGNING_PRIVATE_KEY set: building unsigned without updater artifacts." >&2
  BUILD_ARGS+=(--config '{"bundle":{"createUpdaterArtifacts":false}}')
fi

if command -v cargo-tauri >/dev/null 2>&1; then
  ( cd "$ROOT/apps/desktop" && cargo tauri "${BUILD_ARGS[@]}" )
else
  pnpm --dir "$ROOT/apps/desktop" tauri "${BUILD_ARGS[@]}"
fi
