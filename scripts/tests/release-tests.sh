#!/usr/bin/env bash
# Runs the release script test suite. Requires bash, node, jq, python3, unzip,
# git, and standard POSIX tools; no signing credentials or GitHub Actions needed.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
status=0

for test_file in build-desktop-test.sh preflight-test.sh manifest-test.sh verify-assets-test.sh macos-test.sh windows-test.sh; do
  printf '== %s ==\n' "$test_file"
  if ! bash "$DIR/$test_file"; then
    status=1
  fi
done

if [ "$status" -ne 0 ]; then
  printf 'release-tests: FAILED\n' >&2
  exit 1
fi
printf 'release-tests: all suites passed\n'
