#!/usr/bin/env bash
# Builds the Goosh desktop app (Tauri 2) on the current host.
#
# Usage: scripts/build-desktop.sh [--debug] [--env-file PATH]
# Requires: pnpm, Node 22+, Rust 1.92+ (cargo), and host Tauri prerequisites
# (macOS: Command Line Tools; Windows: MSVC build tools + WebView2).
#
# Optional web sync config uses the same VITE_SUPABASE_URL and
# VITE_SUPABASE_ANON_KEY as the browser build. Put them in
# apps/web/.env.local (picked up automatically) or pass --env-file PATH. Only
# VITE_* public build values are exported from the file; never commit it or use
# the Supabase service-role key.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
  cat <<'EOF'
Usage: scripts/build-desktop.sh [--debug] [--env-file PATH]

  --debug             Build a debug Tauri bundle.
  --env-file PATH     Load public VITE_* build variables from an env file
                      (for example apps/web/.env.local) before building web.
  -h, --help          Show this help.

Without TAURI_SIGNING_PRIVATE_KEY the script builds an unsigned local bundle
without updater artifacts.
EOF
}

# Strip matching surrounding quotes from an env-file value and unescape basic
# backslash-escaped quotes/backslashes. Unquoted values are returned unchanged.
unquote_env_value() {
  local value="$1" quote rest out ch next
  if [ "${#value}" -lt 2 ]; then
    printf '%s' "$value"
    return
  fi
  quote="${value:0:1}"
  if [ "$quote" != '"' ] && [ "$quote" != "'" ]; then
    printf '%s' "$value"
    return
  fi
  if [ "${value: -1}" != "$quote" ]; then
    printf '%s' "$value"
    return
  fi
  rest="${value:1:${#value}-2}"
  out=""
  while [ -n "$rest" ]; do
    ch="${rest:0:1}"
    rest="${rest:1}"
    if [ "$ch" = '\' ] && [ -n "$rest" ]; then
      next="${rest:0:1}"
      if [ "$next" = '"' ] || [ "$next" = "'" ] || [ "$next" = '\' ]; then
        out+="$next"
        rest="${rest:1}"
        continue
      fi
    fi
    out+="$ch"
  done
  printf '%s' "$out"
}

BUILD_ARGS=(build)
ENV_FILE=""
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
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in
      ''|\#*) continue ;;
    esac
    key="${line%%=*}"
    value="${line#*=}"
    value="$(unquote_env_value "$value")"
    case "$key" in
      VITE_SUPABASE_URL|VITE_SUPABASE_ANON_KEY|VITE_GOOSH_HOSTED|VITE_GOOSH_ASK_ENABLED|VITE_OPENROUTER_BASE_URL|VITE_ELEVENLABS_BASE_URL)
        export "$key=$value"
        ;;
    esac
  done < "$ENV_FILE"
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
