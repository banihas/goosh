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

MODE=()
if [[ "${1:-}" == "--debug" ]]; then
  MODE=(--debug)
fi

if command -v cargo-tauri >/dev/null 2>&1; then
  ( cd "$ROOT/apps/desktop" && cargo tauri build "${MODE[@]}" )
else
  pnpm --dir "$ROOT/apps/desktop" tauri build "${MODE[@]}"
fi
