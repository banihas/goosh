#!/usr/bin/env bash
# Tests for the Windows Authenticode metadata validator used by
# scripts/verify-windows-release.ps1. PowerShell itself is not required here.
set -u
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

VALIDATOR="$TESTS_ROOT/scripts/verify-windows-signatures.mjs"
THUMB="A1B2C3D4E5F60718293A4B5C6D7E8F9012345678"
GOOD="$TEST_TMP/windows-good.json"

cat > "$GOOD" <<EOF
[
  {
    "path": "release/windows/Goosh-Windows-x64.msi",
    "status": "Valid",
    "statusMessage": "Signature verified.",
    "signerSubject": "CN=Goosh Code Signing, O=Goosh",
    "signerThumbprint": "${THUMB}",
    "signerNotBefore": "2025-01-01T00:00:00.0000000Z",
    "signerNotAfter": "2027-01-01T00:00:00.0000000Z",
    "timestamperSubject": "CN=DigiCert Timestamp 2024, O=DigiCert",
    "timestamperNotAfter": "2035-01-01T00:00:00.0000000Z",
    "chainValid": true,
    "chainStatus": []
  },
  {
    "path": "release/windows/Goosh-Windows-x64-setup.exe",
    "status": "Valid",
    "statusMessage": "Signature verified.",
    "signerSubject": "CN=Goosh Code Signing, O=Goosh",
    "signerThumbprint": "${THUMB}",
    "signerNotBefore": "2025-01-01T00:00:00.0000000Z",
    "signerNotAfter": "2027-01-01T00:00:00.0000000Z",
    "timestamperSubject": "CN=DigiCert Timestamp 2024, O=DigiCert",
    "timestamperNotAfter": "2035-01-01T00:00:00.0000000Z",
    "chainValid": true,
    "chainStatus": []
  }
]
EOF

expect_ok "valid Authenticode metadata for msi+exe passes" \
  node "$VALIDATOR" --expected-thumbprint "$THUMB" --expected-subject "Goosh" --input "$GOOD"
assert_last_out_contains "validator reports msi OK" "OK release/windows/Goosh-Windows-x64.msi"
assert_last_out_contains "validator reports exe OK" "OK release/windows/Goosh-Windows-x64-setup.exe"

node -e 'const fs=require("fs"); const p=process.argv[1]; const j=JSON.parse(fs.readFileSync(p,"utf8")); fs.writeFileSync(process.argv[2], JSON.stringify(j[0]));' "$GOOD" "$TEST_TMP/windows-single-object.json"
expect_ok "single JSON object record passes" \
  node "$VALIDATOR" --expected-thumbprint "$THUMB" --expected-subject "Goosh" --input "$TEST_TMP/windows-single-object.json"

node -e 'const fs=require("fs"); const p=process.argv[1]; let s=fs.readFileSync(p,"utf8"); fs.writeFileSync(process.argv[2], s.split(process.argv[3]).join(process.argv[3].toLowerCase()));' "$GOOD" "$TEST_TMP/windows-lower-thumb.json" "$THUMB"
expect_ok "lowercase signer thumbprint is normalized" \
  node "$VALIDATOR" --expected-thumbprint "$THUMB" --expected-subject "Goosh" --input "$TEST_TMP/windows-lower-thumb.json"

expect_ok "stdin input is accepted" \
  bash -c 'cat "$1" | node "$2" --expected-thumbprint "$3" --expected-subject Goosh' _ "$GOOD" "$VALIDATOR" "$THUMB"

mutate() {
  local name="$1" script="$2"
  node -e "const fs=require('fs'); const p=process.argv[1]; const out=process.argv[2]; const j=JSON.parse(fs.readFileSync(p,'utf8')); (${script})(j); fs.writeFileSync(out, JSON.stringify(j));" "$GOOD" "$TEST_TMP/windows-${name}.json"
}

mutate not-signed '(j) => { j[0].status = "NotSigned"; j[0].statusMessage = "The file is not signed."; }'
expect_fail "NotSigned status fails" "Authenticode status is" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-not-signed.json"

mutate hash-mismatch '(j) => { j[0].status = "HashMismatch"; }'
expect_fail "HashMismatch status fails" "Authenticode status is" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-hash-mismatch.json"

mutate wrong-thumbprint '(j) => { j[1].signerThumbprint = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"; }'
expect_fail "wrong signer thumbprint fails" "signer thumbprint" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-wrong-thumbprint.json"

expect_fail "signer subject mismatch fails" "signer subject" \
  node "$VALIDATOR" --expected-thumbprint "$THUMB" --expected-subject "Someone Else" --input "$GOOD"

mutate no-subject '(j) => { j[0].signerSubject = null; }'
expect_fail "missing signer subject fails" "no signer certificate subject" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-no-subject.json"

mutate no-timestamp '(j) => { j[0].timestamperSubject = null; j[0].timestamperNotAfter = null; }'
expect_fail "unsigned timestamp fails" "not timestamped" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-no-timestamp.json"

mutate bad-timestamp '(j) => { j[0].timestamperNotAfter = "not-a-date"; }'
expect_fail "invalid timestamp expiry fails" "timestamp certificate expiry" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-bad-timestamp.json"

mutate bad-expiry '(j) => { j[0].signerNotAfter = ""; }'
expect_fail "missing signer expiry fails" "signer certificate expiry" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-bad-expiry.json"

mutate chain-broken '(j) => { j[0].chainValid = false; }'
expect_fail "broken certificate chain fails" "chain did not build" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-chain-broken.json"

mutate chain-status '(j) => { j[0].chainStatus = ["UntrustedRoot"]; }'
expect_fail "chain status errors fail" "certificate chain has errors: UntrustedRoot" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-chain-status.json"

mutate string-chain-status '(j) => { j[0].chainStatus = "NoError"; }'
expect_ok "single string chain status (PowerShell unwrapping) passes" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-string-chain-status.json"

mutate missing-chain-list '(j) => { delete j[0].chainStatus; }'
expect_fail "missing chain status list fails" "chain status list is missing" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-missing-chain-list.json"

mutate empty-array '(j) => { j.length = 0; }'
expect_fail "empty record list fails" "no files were checked" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-empty-array.json"

printf 'not json\n' > "$TEST_TMP/windows-invalid.json"
expect_fail "invalid JSON fails" "not valid JSON" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-invalid.json"

printf '' > "$TEST_TMP/windows-empty.json"
expect_fail "empty input fails" "no signature metadata" node "$VALIDATOR" --expected-thumbprint "$THUMB" --input "$TEST_TMP/windows-empty.json"

expect_fail "missing expected thumbprint fails" "must be a 40-character" node "$VALIDATOR" --input "$GOOD"
expect_fail "malformed expected thumbprint fails" "must be a 40-character" node "$VALIDATOR" --expected-thumbprint "not-a-thumbprint" --input "$GOOD"

finish_tests "windows"
