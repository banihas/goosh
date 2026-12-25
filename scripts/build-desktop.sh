#!/usr/bin/env bash
# Builds the Goosh desktop app (Tauri 2) on the current host.
#
# Usage: scripts/build-desktop.sh [--debug]
# Requires: pnpm, Node 22+, Rust 1.92+ (cargo), and host Tauri prerequisites
# (macOS: Command Line Tools; Windows: MSVC build tools + WebView2).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

pnpm --dir "$ROOT" install --frozen-lockfile
pnpm --dir "$ROOT/apps/web" build

BUILD_ARGS=(build)
if [[ "${1:-}" == "--debug" ]]; then
  BUILD_ARGS+=(--debug)
fi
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
