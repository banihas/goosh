#!/usr/bin/env bash
# Tests --env-file parsing and required cloud sync config enforcement in
# scripts/build-desktop.sh without invoking pnpm, cargo, or a real build.
set -u
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$DIR/lib.sh"

unset VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY VITE_GOOSH_HOSTED VITE_GOOSH_ASK_ENABLED
unset VITE_OPENROUTER_BASE_URL VITE_ELEVENLABS_BASE_URL UNRELATED_SECRET

FAKE_BIN="$TEST_TMP/bin"
PNPM_LOG="$TEST_TMP/pnpm.log"
ENV_LOG="$TEST_TMP/env.log"
mkdir -p "$FAKE_BIN"

cat > "$FAKE_BIN/pnpm" <<'STUB'
#!/usr/bin/env bash
set -eu
if [ -n "${FAKE_PNPM_LOG:-}" ]; then
  printf 'pnpm %s\n' "$*" >> "$FAKE_PNPM_LOG"
fi
if [ -n "${FAKE_PNPM_ENV_LOG:-}" ]; then
  {
    printf 'VITE_SUPABASE_URL=%s\n' "${VITE_SUPABASE_URL-<unset>}"
    printf 'VITE_SUPABASE_ANON_KEY=%s\n' "${VITE_SUPABASE_ANON_KEY-<unset>}"
    printf 'VITE_GOOSH_HOSTED=%s\n' "${VITE_GOOSH_HOSTED-<unset>}"
    printf 'VITE_GOOSH_ASK_ENABLED=%s\n' "${VITE_GOOSH_ASK_ENABLED-<unset>}"
    printf 'VITE_OPENROUTER_BASE_URL=%s\n' "${VITE_OPENROUTER_BASE_URL-<unset>}"
    printf 'VITE_ELEVENLABS_BASE_URL=%s\n' "${VITE_ELEVENLABS_BASE_URL-<unset>}"
    printf 'UNRELATED_SECRET=%s\n' "${UNRELATED_SECRET-<unset>}"
  } >> "$FAKE_PNPM_ENV_LOG"
fi
exit 0
STUB
cat > "$FAKE_BIN/cargo-tauri" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
cat > "$FAKE_BIN/cargo" <<'STUB'
#!/usr/bin/env bash
set -eu
if [ -n "${FAKE_CARGO_LOG:-}" ]; then
  printf 'cargo %s\n' "$*" >> "$FAKE_CARGO_LOG"
fi
exit 0
STUB
chmod +x "$FAKE_BIN/pnpm" "$FAKE_BIN/cargo-tauri" "$FAKE_BIN/cargo"

expect_env_value() {
  local name="$1" file="$2" key="$3" expected="$4" line actual
  line="$(grep -m1 "^${key}=" "$file" 2>/dev/null || true)"
  if [ -z "$line" ]; then
    fail "$name" "no logged value for $key"
    return
  fi
  actual="${line#"$key="}"
  if [ "$actual" = "$expected" ]; then
    pass "$name"
  else
    fail "$name" "expected '${expected}', got '${actual}'"
  fi
}

run_build() {
  local env_file="$1"
  : > "$PNPM_LOG"
  : > "$ENV_LOG"
  expect_ok "build-desktop accepts $(basename "$env_file")" \
    env PATH="$FAKE_BIN:/usr/bin:/bin" \
    FAKE_PNPM_LOG="$PNPM_LOG" \
    FAKE_PNPM_ENV_LOG="$ENV_LOG" \
    bash "$TESTS_ROOT/scripts/build-desktop.sh" --env-file "$env_file"
}

FIXTURE_QUOTED="$TEST_TMP/quoted.env"
cat > "$FIXTURE_QUOTED" <<'ENV'
# Vercel writes double-quoted values; single quotes should work too.
VITE_SUPABASE_URL="https://quoted.supabase.co/v1"
VITE_SUPABASE_ANON_KEY='single-quoted-key'
VITE_GOOSH_HOSTED="true"
VITE_GOOSH_ASK_ENABLED=false
VITE_OPENROUTER_BASE_URL="https://example.test/a\"b\\c=d"
VITE_ELEVENLABS_BASE_URL='https://example.test/it\'s'
UNRELATED_SECRET="should-not-export"
ENV

run_build "$FIXTURE_QUOTED"
expect_file_contains "runs pnpm install" "$PNPM_LOG" "install --frozen-lockfile"
expect_file_contains "runs pnpm web build" "$PNPM_LOG" "apps/web build"
expect_env_value "strips double quotes from URL" "$ENV_LOG" VITE_SUPABASE_URL "https://quoted.supabase.co/v1"
expect_env_value "strips single quotes from anon key" "$ENV_LOG" VITE_SUPABASE_ANON_KEY "single-quoted-key"
expect_env_value "strips double quotes from hosted flag" "$ENV_LOG" VITE_GOOSH_HOSTED "true"
expect_env_value "keeps unquoted flag unchanged" "$ENV_LOG" VITE_GOOSH_ASK_ENABLED "false"
expect_env_value "unescapes quotes and backslashes" "$ENV_LOG" VITE_OPENROUTER_BASE_URL 'https://example.test/a"b\c=d'
expect_env_value "unescapes a single quote" "$ENV_LOG" VITE_ELEVENLABS_BASE_URL "https://example.test/it's"
expect_env_value "does not export unrelated keys" "$ENV_LOG" UNRELATED_SECRET "<unset>"

FIXTURE_UNQUOTED="$TEST_TMP/unquoted.env"
printf '%s\r\n' \
  'VITE_SUPABASE_URL=https://unquoted.supabase.co' \
  'VITE_SUPABASE_ANON_KEY=abc"def'\''ghi' \
  "VITE_GOOSH_HOSTED='true'" \
  'VITE_GOOSH_ASK_ENABLED="false' \
  > "$FIXTURE_UNQUOTED"

run_build "$FIXTURE_UNQUOTED"
expect_env_value "keeps unquoted URL unchanged" "$ENV_LOG" VITE_SUPABASE_URL "https://unquoted.supabase.co"
expect_env_value "keeps interior quotes in unquoted value" "$ENV_LOG" VITE_SUPABASE_ANON_KEY "abc\"def'ghi"
expect_env_value "strips CRLF and single quotes" "$ENV_LOG" VITE_GOOSH_HOSTED "true"
expect_env_value "keeps unmatched leading quote" "$ENV_LOG" VITE_GOOSH_ASK_ENABLED '"false'
expect_env_value "leaves absent keys unset" "$ENV_LOG" VITE_OPENROUTER_BASE_URL "<unset>"

# ---- Required cloud sync config (missing vs provided) ----
reset_logs() {
  : > "$PNPM_LOG"
  : > "$ENV_LOG"
}

expect_not_in_last_out() {
  local name="$1" pattern="$2"
  if printf '%s\n' "$LAST_OUT" | grep -Fq -- "$pattern"; then
    fail "$name" "last output unexpectedly contained '${pattern}': ${LAST_OUT}"
  else
    pass "$name"
  fi
}

run_build_no_file() {
  reset_logs
  expect_ok "build-desktop accepts $1" \
    env PATH="$FAKE_BIN:/usr/bin:/bin" \
    FAKE_PNPM_LOG="$PNPM_LOG" \
    FAKE_PNPM_ENV_LOG="$ENV_LOG" \
    "${@:2}" \
    bash "$TESTS_ROOT/scripts/build-desktop.sh"
}

FIXTURE_MISSING_ANON="$TEST_TMP/missing-anon.env"
cat > "$FIXTURE_MISSING_ANON" <<'ENV'
VITE_SUPABASE_URL="https://only-url.supabase.co"
ENV
reset_logs
expect_fail "build-desktop fails when sync anon key is missing" "missing required cloud sync configuration: VITE_SUPABASE_ANON_KEY" \
  env PATH="$FAKE_BIN:/usr/bin:/bin" FAKE_PNPM_LOG="$PNPM_LOG" FAKE_PNPM_ENV_LOG="$ENV_LOG" \
  bash "$TESTS_ROOT/scripts/build-desktop.sh" --env-file "$FIXTURE_MISSING_ANON"
expect_not_in_last_out "sync failure does not print the configured URL value" "https://only-url.supabase.co"
expect_file_not_contains "failed sync check does not invoke pnpm" "$PNPM_LOG" "pnpm"

FIXTURE_MISSING_URL="$TEST_TMP/missing-url.env"
cat > "$FIXTURE_MISSING_URL" <<'ENV'
VITE_SUPABASE_ANON_KEY="only-anon-key"
ENV
reset_logs
expect_fail "build-desktop fails when sync URL is missing" "missing required cloud sync configuration: VITE_SUPABASE_URL" \
  env PATH="$FAKE_BIN:/usr/bin:/bin" FAKE_PNPM_LOG="$PNPM_LOG" FAKE_PNPM_ENV_LOG="$ENV_LOG" \
  bash "$TESTS_ROOT/scripts/build-desktop.sh" --env-file "$FIXTURE_MISSING_URL"
expect_not_in_last_out "sync failure does not print the configured anon key" "only-anon-key"

FIXTURE_BLANK="$TEST_TMP/blank-sync.env"
cat > "$FIXTURE_BLANK" <<'ENV'
VITE_SUPABASE_URL="   "
VITE_SUPABASE_ANON_KEY=
ENV
reset_logs
expect_fail "build-desktop treats blank sync values as missing" "VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY" \
  env PATH="$FAKE_BIN:/usr/bin:/bin" FAKE_PNPM_LOG="$PNPM_LOG" FAKE_PNPM_ENV_LOG="$ENV_LOG" \
  bash "$TESTS_ROOT/scripts/build-desktop.sh" --env-file "$FIXTURE_BLANK"

run_build_no_file "sync config provided through the environment" \
  VITE_SUPABASE_URL="https://env.supabase.co" VITE_SUPABASE_ANON_KEY="env-anon-key"
expect_env_value "environment URL reaches web build" "$ENV_LOG" VITE_SUPABASE_URL "https://env.supabase.co"
expect_env_value "environment anon key reaches web build" "$ENV_LOG" VITE_SUPABASE_ANON_KEY "env-anon-key"

reset_logs
expect_ok "build-desktop --local-only allows missing sync config" \
  env -u VITE_SUPABASE_URL -u VITE_SUPABASE_ANON_KEY \
  PATH="$FAKE_BIN:/usr/bin:/bin" \
  FAKE_PNPM_LOG="$PNPM_LOG" FAKE_PNPM_ENV_LOG="$ENV_LOG" \
  bash "$TESTS_ROOT/scripts/build-desktop.sh" --local-only
assert_last_out_contains "local-only warns that sync is disabled" "--local-only"
expect_env_value "local-only leaves URL unset" "$ENV_LOG" VITE_SUPABASE_URL "<unset>"
expect_env_value "local-only leaves anon key unset" "$ENV_LOG" VITE_SUPABASE_ANON_KEY "<unset>"
expect_file_contains "local-only still runs web build" "$PNPM_LOG" "apps/web build"

finish_tests "build-desktop env tests"
