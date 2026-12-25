#!/usr/bin/env bash
# Tests for the updater manifest generator, minisign verifier, and deterministic web packager.
set -u
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

HELPER="$TESTS_ROOT/scripts/tests/helpers/minisign-fixture.mjs"
GENERATOR="$TESTS_ROOT/scripts/generate-updater-manifest.sh"
VERIFIER="$TESTS_ROOT/scripts/verify-updater-signatures.mjs"
VERSION="0.64.0"
TAG="v${VERSION}"

BASE="$TEST_TMP/manifest"
mkdir -p "$BASE/dist"
node "$HELPER" generate --key-file "$BASE/key.json" --pubkey-out "$BASE/pubkey.b64"
node "$HELPER" generate --key-file "$BASE/key2.json" --pubkey-out "$BASE/pubkey2.b64"
PUBKEY="$(cat "$BASE/pubkey.b64")"
PUBKEY2="$(cat "$BASE/pubkey2.b64")"
make_config() {
  local pubkey="$1"
  local out="$2"
  node -e '
    const fs = require("fs");
    const [pk, out] = [process.argv[1], process.argv[2]];
    fs.writeFileSync(out, JSON.stringify({
      bundle: { createUpdaterArtifacts: true },
      plugins: { updater: { pubkey: pk, endpoints: ["https://github.com/banihas/goosh/releases/latest/download/latest.json"] } }
    }, null, 2) + "\n");
  ' "$pubkey" "$out"
}
make_config "$PUBKEY" "$BASE/config.json"
make_config "$PUBKEY2" "$BASE/config2.json"

printf 'mac updater payload\n' > "$BASE/dist/Goosh-macOS-arm64.app.tar.gz"
printf 'windows setup payload\n' > "$BASE/dist/Goosh-Windows-x64-setup.exe"
node "$HELPER" sign --key-file "$BASE/key.json" --asset "$BASE/dist/Goosh-macOS-arm64.app.tar.gz" --sig-out "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig"
node "$HELPER" sign --key-file "$BASE/key.json" --asset "$BASE/dist/Goosh-Windows-x64-setup.exe" --sig-out "$BASE/dist/Goosh-Windows-x64-setup.exe.sig"
printf 'Release notes for %s\n\n- Change one\n' "$VERSION" > "$BASE/notes.txt"
: > "$BASE/empty-notes.txt"

generate_manifest() {
  "$GENERATOR" \
    --version "$VERSION" --tag "$TAG" \
    --notes-file "$BASE/notes.txt" \
    --macos-sig "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig" \
    --windows-asset Goosh-Windows-x64-setup.exe \
    --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
    --out "$BASE/dist/latest.json" \
    --repo banihas/goosh \
    --pub-date 2026-12-25T00:00:00Z
}

expect_ok "updater manifest generator writes latest.json" generate_manifest
expect_eq "latest.json version" "$(jq -r .version "$BASE/dist/latest.json")" "$VERSION"
expect_eq "latest.json darwin url" "$(jq -r '.platforms["darwin-aarch64"].url' "$BASE/dist/latest.json")" "https://github.com/banihas/goosh/releases/download/${TAG}/Goosh-macOS-arm64.app.tar.gz"
expect_eq "latest.json windows url" "$(jq -r '.platforms["windows-x86_64"].url' "$BASE/dist/latest.json")" "https://github.com/banihas/goosh/releases/download/${TAG}/Goosh-Windows-x64-setup.exe"
expect_eq "latest.json mac signature equals sig file" "$(jq -r '.platforms["darwin-aarch64"].signature' "$BASE/dist/latest.json")" "$(tr -d '\r\n' < "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig")"
expect_eq "latest.json windows signature equals sig file" "$(jq -r '.platforms["windows-x86_64"].signature' "$BASE/dist/latest.json")" "$(tr -d '\r\n' < "$BASE/dist/Goosh-Windows-x64-setup.exe.sig")"

expect_ok "minisign verifier accepts manifest + signatures" node "$VERIFIER" --config "$BASE/config.json" --manifest "$BASE/dist/latest.json" --dist "$BASE/dist"
assert_last_out_contains "verifier reports darwin-aarch64" "darwin-aarch64"
assert_last_out_contains "verifier reports windows-x86_64" "windows-x86_64"

# ---- Generator negatives ----
BADDIST="$TEST_TMP/manifest-bad"
mkdir -p "$BADDIST"
expect_fail "generator rejects tag/version mismatch" "must be v" "$GENERATOR" \
  --version "$VERSION" --tag v9.9.9 --notes-file "$BASE/notes.txt" \
  --macos-sig "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig" \
  --windows-asset Goosh-Windows-x64-setup.exe \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BADDIST/latest.json"
expect_fail "generator rejects non-semver version" "MAJOR.MINOR.PATCH" "$GENERATOR" \
  --version "1.2" --tag v1.2 --notes-file "$BASE/notes.txt" \
  --macos-sig "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig" \
  --windows-asset Goosh-Windows-x64-setup.exe \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BADDIST/latest.json"
expect_fail "generator rejects missing notes file" "missing or empty" "$GENERATOR" \
  --version "$VERSION" --tag "$TAG" --notes-file "$BASE/missing.txt" \
  --macos-sig "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig" \
  --windows-asset Goosh-Windows-x64-setup.exe \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BADDIST/latest.json"
expect_fail "generator rejects empty notes file" "missing or empty" "$GENERATOR" \
  --version "$VERSION" --tag "$TAG" --notes-file "$BASE/empty-notes.txt" \
  --macos-sig "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig" \
  --windows-asset Goosh-Windows-x64-setup.exe \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BADDIST/latest.json"
expect_fail "generator rejects mismatched windows asset/sig basename" "Windows signature file name" "$GENERATOR" \
  --version "$VERSION" --tag "$TAG" --notes-file "$BASE/notes.txt" \
  --macos-sig "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig" \
  --windows-asset Goosh-Windows-x64.msi \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BADDIST/latest.json"
cp "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" "$BADDIST/other.sig"
expect_fail "generator rejects mismatched macOS sig basename" "macOS signature" "$GENERATOR" \
  --version "$VERSION" --tag "$TAG" --notes-file "$BASE/notes.txt" \
  --macos-sig "$BADDIST/other.sig" \
  --windows-asset Goosh-Windows-x64-setup.exe \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BADDIST/latest.json"
printf 'not base64 !!\n' > "$BADDIST/bad.sig"
cp "$BADDIST/bad.sig" "$BADDIST/Goosh-macOS-arm64.app.tar.gz.sig"
expect_fail "generator rejects malformed signature content" "base64" "$GENERATOR" \
  --version "$VERSION" --tag "$TAG" --notes-file "$BASE/notes.txt" \
  --macos-sig "$BADDIST/Goosh-macOS-arm64.app.tar.gz.sig" \
  --windows-asset Goosh-Windows-x64-setup.exe \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BADDIST/latest.json"
expect_fail "generator rejects bad pub-date" "Publication date" "$GENERATOR" \
  --version "$VERSION" --tag "$TAG" --notes-file "$BASE/notes.txt" \
  --macos-sig "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig" \
  --windows-asset Goosh-Windows-x64-setup.exe \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BADDIST/latest.json" --pub-date "yesterday"
expect_fail "generator rejects invalid repo" "owner/name" "$GENERATOR" \
  --version "$VERSION" --tag "$TAG" --notes-file "$BASE/notes.txt" \
  --macos-sig "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig" \
  --windows-asset Goosh-Windows-x64-setup.exe \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BADDIST/latest.json" --repo not-a-repo

# ---- Verifier negatives ----
TAMPER="$TEST_TMP/manifest-tamper-asset"
cp -R "$BASE/dist" "$TAMPER"
printf 'tampered\n' >> "$TAMPER/Goosh-macOS-arm64.app.tar.gz"
expect_fail "verifier rejects tampered updater asset" "does not match" node "$VERIFIER" --config "$BASE/config.json" --manifest "$TAMPER/latest.json" --dist "$TAMPER"

HASHMISMATCH="$TEST_TMP/manifest-hash-mismatch"
cp -R "$BASE/dist" "$HASHMISMATCH"
node "$HELPER" sign --key-file "$BASE/key2.json" --asset "$HASHMISMATCH/Goosh-macOS-arm64.app.tar.gz" --sig-out "$HASHMISMATCH/Goosh-macOS-arm64.app.tar.gz.sig"
node -e 'const fs=require("fs"); const p=process.argv[1]; const j=JSON.parse(fs.readFileSync(p,"utf8")); j.platforms["darwin-aarch64"].signature=fs.readFileSync(process.argv[2],"utf8").replace(/[\r\n]/g,"").trim(); fs.writeFileSync(p, JSON.stringify(j,null,2));' "$HASHMISMATCH/latest.json" "$HASHMISMATCH/Goosh-macOS-arm64.app.tar.gz.sig"
expect_fail "verifier rejects signature from wrong key" "key id" node "$VERIFIER" --config "$BASE/config.json" --manifest "$HASHMISMATCH/latest.json" --dist "$HASHMISMATCH"

WRONGPUB="$TEST_TMP/manifest-wrong-pubkey"
cp -R "$BASE/dist" "$WRONGPUB"
expect_fail "verifier rejects wrong configured pubkey" "key id" node "$VERIFIER" --config "$BASE/config2.json" --manifest "$WRONGPUB/latest.json" --dist "$WRONGPUB"

SIGMISMATCH="$TEST_TMP/manifest-signature-mismatch"
cp -R "$BASE/dist" "$SIGMISMATCH"
node -e 'const fs=require("fs"); const p=process.argv[1]; const j=JSON.parse(fs.readFileSync(p,"utf8")); j.platforms["darwin-aarch64"].signature="AAAA"; fs.writeFileSync(p, JSON.stringify(j,null,2));' "$SIGMISMATCH/latest.json"
expect_fail "verifier rejects manifest signature not matching .sig" "does not exactly match" node "$VERIFIER" --config "$BASE/config.json" --manifest "$SIGMISMATCH/latest.json" --dist "$SIGMISMATCH"

BADCFG_ARTIFACTS="$TEST_TMP/manifest-no-updater-artifacts.json"
printf '{"bundle":{"createUpdaterArtifacts":false},"plugins":{"updater":{"pubkey":"%s","endpoints":["https://github.com/banihas/goosh/releases/latest/download/latest.json"]}}}\n' "$PUBKEY" > "$BADCFG_ARTIFACTS"
expect_fail "check-config rejects createUpdaterArtifacts=false" "createUpdaterArtifacts" node "$VERIFIER" --config "$BADCFG_ARTIFACTS" --check-config
BADCFG_HTTP="$TEST_TMP/manifest-http-endpoint.json"
printf '{"bundle":{"createUpdaterArtifacts":true},"plugins":{"updater":{"pubkey":"%s","endpoints":["http://example.com/latest.json"]}}}\n' "$PUBKEY" > "$BADCFG_HTTP"
expect_fail "check-config rejects non-https endpoint" "https://" node "$VERIFIER" --config "$BADCFG_HTTP" --check-config
printf '{"bundle":{"createUpdaterArtifacts":true},"plugins":{"updater":{"pubkey":"bm90LWEta2V5","endpoints":["https://github.com/banihas/goosh/releases/latest/download/latest.json"]}}}\n' > "$TEST_TMP/bad-pubkey-config.json"
expect_fail "check-config rejects malformed pubkey" "public key" node "$VERIFIER" --config "$TEST_TMP/bad-pubkey-config.json" --check-config

# Legacy (non-prehashed) minisign signatures remain accepted for old fixtures.
printf 'legacy payload\n' > "$BASE/legacy.bin"
node "$HELPER" sign --key-file "$BASE/key.json" --asset "$BASE/legacy.bin" --sig-out "$BASE/legacy.bin.sig" --legacy
expect_ok "verifier accepts legacy Ed25519 minisign signature" node "$VERIFIER" --config "$BASE/config.json" --asset "$BASE/legacy.bin" --sig "$BASE/legacy.bin.sig"

# ---- Deterministic web zip packaging ----
WEBDIST="$BASE/webdist"
mkdir -p "$WEBDIST/assets" "$WEBDIST/icons"
printf '<!doctype html><title>Goosh</title>\n' > "$WEBDIST/index.html"
printf 'console.log("goosh");\n' > "$WEBDIST/assets/app.js"
printf 'icon\n' > "$WEBDIST/icons/icon.svg"
touch -t 202001010000 "$WEBDIST/index.html"
touch -t 202406010000 "$WEBDIST/assets/app.js"
PUBLISHER="$TESTS_ROOT/scripts/package-web-bundle.py"
expect_ok "web packager creates Goosh-web.zip" python3 "$PUBLISHER" --dist "$WEBDIST" --out "$BASE/web1.zip"
sleep 1
expect_ok "web packager creates identical second zip" python3 "$PUBLISHER" --dist "$WEBDIST" --out "$BASE/web2.zip"
expect_eq "web zip bytes are reproducible across runs" "$(file_sha256 "$BASE/web1.zip")" "$(file_sha256 "$BASE/web2.zip")"
expect_eq "web zip contains sorted entries" "$(unzip -Z1 "$BASE/web1.zip" | LC_ALL=C sort | tr '\n' ',')" "$(unzip -Z1 "$BASE/web1.zip" | tr '\n' ',')"
if unzip -Z1 "$BASE/web1.zip" | grep -qx 'index.html'; then pass "web zip has index.html at root"; else fail "web zip has index.html at root"; fi
EMPTYWEBDIST="$BASE/webdist-empty"
mkdir -p "$EMPTYWEBDIST"
printf 'x\n' > "$EMPTYWEBDIST/other.txt"
expect_fail "web packager rejects dist without index.html" "index.html" python3 "$PUBLISHER" --dist "$EMPTYWEBDIST" --out "$BASE/empty.zip"
LINKWEBDIST="$BASE/webdist-link"
mkdir -p "$LINKWEBDIST"
printf 'x\n' > "$LINKWEBDIST/index.html"
ln -s "$LINKWEBDIST/index.html" "$LINKWEBDIST/link.html"
expect_fail "web packager rejects symlinks in dist" "symlink" python3 "$PUBLISHER" --dist "$LINKWEBDIST" --out "$BASE/link.zip"

finish_tests "manifest+web"
