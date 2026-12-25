#!/usr/bin/env bash
# Scans the tracked tree for committed secrets, env files, keys, and local-only
# artifacts. Reports rule + file:line only; never prints secret values.
#
# Usage: scripts/secret-scan.sh
# Exit code 0 = clean, 1 = findings.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
findings=0

report() {
  printf 'FINDING [%s] %s\n' "$1" "$2"
  findings=$((findings + 1))
}

# 1. Tracked file names that must never be committed (templates are allowed).
while IFS= read -r path; do
  [ -n "$path" ] || continue
  base="$(basename "$path")"
  case "$path" in
    .env.example|*/.env.example|env/example.json|supabase/templates/*)
      continue
      ;;
    .env|*/.env|.env.*|*/.env.*|env/*.json|*.pem|*.p12|*.pfx|*.keystore|*.jks)
      report "local-secret-file" "$path"
      ;;
    .supabase/*|supabase/.temp/*|supabase/.branches/*|node_modules/*|*/node_modules/*|target/*|*/target/*|apps/web/dist/*|apps/web/dev-dist/*)
      report "local-build-state" "$path"
      ;;
  esac
done < <(git -C "$ROOT" ls-files --cached --others --exclude-standard)

# 2. High-confidence secret patterns in tracked text files. Skill docs are
# vendored third-party references and excluded from pattern matching.
patterns=(
  '-----BEGIN ([A-Z0-9 ]+ )?PRIVATE KEY-----'
  '(^|[^A-Za-z0-9])AKIA[0-9A-Z]{16}([^A-Za-z0-9]|$)'
  'gh[pousr]_[A-Za-z0-9]{30,}'
  'sk-(or-v1-|proj-)?[A-Za-z0-9_-]{32,}'
  'sk_(live|test)_[A-Za-z0-9]{20,}'
  'sb_secret_[A-Za-z0-9_-]{20,}'
  'eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}'
  '(^|[^A-Za-z0-9])AIza[0-9A-Za-z_-]{35}([^A-Za-z0-9_-]|$)'
  'xox[baprs]-[0-9A-Za-z-]{10,}'
  '(SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_KEY)[[:space:]]*[=:][[:space:]]*["'\'']?[A-Za-z0-9._-]{20,}'
  'xi-api-key["'\'']?[[:space:]]*[:=][[:space:]]*["'\'']?[A-Za-z0-9_-]{20,}'
)

for pattern in "${patterns[@]}"; do
  matches="$(git -C "$ROOT" grep --untracked -nIE -e "$pattern" -- . \
  ':(exclude).agents' ':(exclude).claude' || true)"
  if [ -n "$matches" ]; then
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      # Only keep path:line; discard the matched line content entirely.
      IFS=: read -r path lineno _ <<< "$line"
      report "secret-pattern" "$path:$lineno"
    done <<< "$matches"
  fi
done

# 3. Confirm common local-only paths are ignored by git.
for ignored in "apps/web/.env.local" ".env" "env/local.json" "apps/web/dist/index.html" "target/debug" "node_modules/pkg"; do
  if ! git -C "$ROOT" check-ignore -q --no-index "$ignored"; then
    report "gitignore-missing" "$ignored"
  fi
done

if [ "$findings" -gt 0 ]; then
  printf 'Secret scan failed: %d finding(s).\n' "$findings"
  exit 1
fi

printf 'Secret scan passed: no tracked secrets, env files, or local-only artifacts found.\n'
