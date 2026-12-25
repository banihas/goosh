#!/usr/bin/env bash
# Shared helpers for the release script test suite.
set -u

TESTS_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_TMP="$(mktemp -d "${TMPDIR:-/tmp}/goosh-release-tests.XXXXXX")"
TEST_COUNT=0
TEST_FAILURES=0
LAST_OUT=""

cleanup_test_tmp() {
  rm -rf "$TEST_TMP"
}
trap cleanup_test_tmp EXIT

pass() {
  TEST_COUNT=$((TEST_COUNT + 1))
  printf 'ok - %s\n' "$1"
}

fail() {
  TEST_COUNT=$((TEST_COUNT + 1))
  TEST_FAILURES=$((TEST_FAILURES + 1))
  printf 'not ok - %s\n' "$1" >&2
  if [ -n "${2:-}" ]; then
    printf '  %s\n' "$2" >&2
  fi
}

expect_ok() {
  local name="$1"
  shift
  local out status=0
  out="$("$@" 2>&1)" || status=$?
  if [ "$status" -eq 0 ]; then
    pass "$name"
  else
    fail "$name" "exit ${status}: ${out}"
  fi
  LAST_OUT="$out"
}

expect_fail() {
  local name="$1"
  local pattern="$2"
  shift 2
  local out status=0
  out="$("$@" 2>&1)" || status=$?
  if [ "$status" -eq 0 ]; then
    fail "$name" "expected failure but exited 0: ${out}"
    LAST_OUT="$out"
    return
  fi
  if [ -n "$pattern" ] && ! printf '%s\n' "$out" | grep -Fq -- "$pattern"; then
    fail "$name" "exit ${status}, output did not contain '${pattern}': ${out}"
  else
    pass "$name"
  fi
  LAST_OUT="$out"
}

expect_eq() {
  local name="$1"
  local actual="$2"
  local expected="$3"
  if [ "$actual" = "$expected" ]; then
    pass "$name"
  else
    fail "$name" "expected '${expected}', got '${actual}'"
  fi
}

assert_last_out_contains() {
  local name="$1"
  local pattern="$2"
  if printf '%s\n' "$LAST_OUT" | grep -Fq -- "$pattern"; then
    pass "$name"
  else
    fail "$name" "last output did not contain '${pattern}': ${LAST_OUT}"
  fi
}

expect_file_contains() {
  local name="$1"
  local file="$2"
  local pattern="$3"
  if [ -f "$file" ] && grep -Fq -- "$pattern" "$file"; then
    pass "$name"
  else
    fail "$name" "${file} did not contain '${pattern}' (exists=$([ -f "$file" ] && echo yes || echo no))"
  fi
}

expect_file_not_contains() {
  local name="$1"
  local file="$2"
  local pattern="$3"
  if [ ! -f "$file" ] || ! grep -Fq -- "$pattern" "$file"; then
    pass "$name"
  else
    fail "$name" "${file} unexpectedly contained '${pattern}'"
  fi
}

expect_file_exists() {
  local name="$1"
  local file="$2"
  if [ -e "$file" ]; then
    pass "$name"
  else
    fail "$name" "expected file to exist: ${file}"
  fi
}

expect_file_absent() {
  local name="$1"
  local file="$2"
  if [ ! -e "$file" ]; then
    pass "$name"
  else
    fail "$name" "expected file to be absent: ${file}"
  fi
}

file_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{ print $1 }'
  else
    shasum -a 256 "$1" | awk '{ print $1 }'
  fi
}

finish_tests() {
  local label="${1:-tests}"
  if [ "$TEST_FAILURES" -ne 0 ]; then
    printf '%s: %d/%d checks failed\n' "$label" "$TEST_FAILURES" "$TEST_COUNT" >&2
    exit 1
  fi
  printf '%s: all %d checks passed\n' "$label" "$TEST_COUNT"
}
