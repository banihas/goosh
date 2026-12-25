#!/usr/bin/env bash
# Tests for scripts/verify-release-assets.sh with synthetic signed release fixtures.
set -u
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

VERIFY="$TESTS_ROOT/scripts/verify-release-assets.sh"
GEN_MANIFEST="$TESTS_ROOT/scripts/generate-updater-manifest.sh"
GEN_SUMS="$TESTS_ROOT/scripts/generate-sha256sums.sh"
PACK_WEB="$TESTS_ROOT/scripts/package-web-bundle.py"
HELPER="$TESTS_ROOT/scripts/tests/helpers/minisign-fixture.mjs"
VERSION="0.64.0"
TAG="v${VERSION}"
REPO="banihas/goosh"

BASE="$TEST_TMP/assets-base"
mkdir -p "$BASE/dist" "$BASE/status" "$BASE/webdist/assets"
node "$HELPER" generate --key-file "$BASE/key.json" --pubkey-out "$BASE/pubkey.b64"
node "$HELPER" generate --key-file "$BASE/key2.json" --pubkey-out "$BASE/pubkey2.b64"
make_config() {
  local pubkey="$1" out="$2"
  node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[2], JSON.stringify({bundle:{createUpdaterArtifacts:true},plugins:{updater:{pubkey:process.argv[1],endpoints:["https://github.com/banihas/goosh/releases/latest/download/latest.json"]}}},null,2)+"\n");' "$pubkey" "$out"
}
make_config "$(cat "$BASE/pubkey.b64")" "$BASE/config.json"
make_config "$(cat "$BASE/pubkey2.b64")" "$BASE/config2.json"

printf 'md dmg payload\n' > "$BASE/dist/Goosh-macOS-arm64.dmg"
printf 'md app zip payload\n' > "$BASE/dist/Goosh-macOS-arm64.app.zip"
printf 'md updater payload\n' > "$BASE/dist/Goosh-macOS-arm64.app.tar.gz"
printf 'win msi payload\n' > "$BASE/dist/Goosh-Windows-x64.msi"
printf 'win setup payload\n' > "$BASE/dist/Goosh-Windows-x64-setup.exe"
printf 'android apk payload\n' > "$BASE/dist/Goosh-Android.apk"
printf 'index html\n' > "$BASE/webdist/index.html"
printf 'js\n' > "$BASE/webdist/assets/app.js"
python3 "$PACK_WEB" --dist "$BASE/webdist" --out "$BASE/dist/Goosh-web.zip" >/dev/null
node "$HELPER" sign --key-file "$BASE/key.json" --asset "$BASE/dist/Goosh-macOS-arm64.app.tar.gz" --sig-out "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig"
node "$HELPER" sign --key-file "$BASE/key.json" --asset "$BASE/dist/Goosh-Windows-x64-setup.exe" --sig-out "$BASE/dist/Goosh-Windows-x64-setup.exe.sig"
printf 'Release notes for %s\n' "$VERSION" > "$BASE/notes.txt"
"$GEN_MANIFEST" --version "$VERSION" --tag "$TAG" --notes-file "$BASE/notes.txt" \
  --macos-sig "$BASE/dist/Goosh-macOS-arm64.app.tar.gz.sig" \
  --windows-asset Goosh-Windows-x64-setup.exe \
  --windows-sig "$BASE/dist/Goosh-Windows-x64-setup.exe.sig" \
  --out "$BASE/dist/latest.json" --repo "$REPO" --pub-date 2026-12-25T00:00:00Z >/dev/null
"$GEN_SUMS" "$BASE/dist" >/dev/null
printf 'signed\n' > "$BASE/status/macos.txt"
printf 'signed\n' > "$BASE/status/windows.txt"
printf 'unsigned-preview\n' > "$BASE/status/macos-preview.txt"
printf 'unsigned-preview\n' > "$BASE/status/windows-preview.txt"

verify_strict() {
  local dist="$1"; shift
  "$VERIFY" --dist "$dist" --tag "$TAG" --version "$VERSION" --repo "$REPO" --config "$BASE/config.json" \
    --macos-signing-status "$BASE/status/macos.txt" \
    --windows-signing-status "$BASE/status/windows.txt" "$@"
}

expect_ok "valid release dist passes strict verification" verify_strict "$BASE/dist"
assert_last_out_contains "verifier reports checksummed files" "checksummed files"
assert_last_out_contains "verifier reports macos signed status" "macos signing status: signed"
assert_last_out_contains "verifier reports windows signed status" "windows signing status: signed"

# ---- Missing required assets ----
for asset in Goosh-macOS-arm64.dmg Goosh-macOS-arm64.app.zip Goosh-macOS-arm64.app.tar.gz Goosh-macOS-arm64.app.tar.gz.sig Goosh-Windows-x64.msi Goosh-Windows-x64-setup.exe Goosh-web.zip Goosh-Android.apk latest.json SHA256SUMS.txt; do
  case_dir="$TEST_TMP/assets-missing-${asset//[^A-Za-z0-9]/_}"
  cp -R "$BASE/dist" "$case_dir"
  rm -f "$case_dir/$asset"
  expect_fail "missing ${asset} fails" "required release asset is missing: ${asset}" verify_strict "$case_dir"
done

CASE="$TEST_TMP/assets-missing-windows-sig"
cp -R "$BASE/dist" "$CASE"
rm -f "$CASE/Goosh-Windows-x64-setup.exe.sig"
expect_fail "missing Windows updater signature fails" "no Windows updater signature found" verify_strict "$CASE"

# ---- Checksum coverage and digest failures ----
CASE="$TEST_TMP/assets-digest-mismatch"
cp -R "$BASE/dist" "$CASE"
printf 'tampered\n' >> "$CASE/Goosh-Android.apk"
expect_fail "modified asset fails digest verification" "digest mismatch for Goosh-Android.apk" verify_strict "$CASE"

CASE="$TEST_TMP/assets-unlisted-web"
cp -R "$BASE/dist" "$CASE"
grep -v '  Goosh-web.zip$' "$CASE/SHA256SUMS.txt" > "$CASE/SHA256SUMS.new" && mv "$CASE/SHA256SUMS.new" "$CASE/SHA256SUMS.txt"
expect_fail "SHA256SUMS missing web zip fails" "does not list Goosh-web.zip" verify_strict "$CASE"

CASE="$TEST_TMP/assets-unlisted-latest"
cp -R "$BASE/dist" "$CASE"
grep -v '  latest.json$' "$CASE/SHA256SUMS.txt" > "$CASE/SHA256SUMS.new" && mv "$CASE/SHA256SUMS.new" "$CASE/SHA256SUMS.txt"
expect_fail "SHA256SUMS missing latest.json fails" "does not list latest.json" verify_strict "$CASE"

CASE="$TEST_TMP/assets-unlisted-optional"
cp -R "$BASE/dist" "$CASE"
printf 'extra sig\n' > "$CASE/Goosh-Windows-x64.msi.sig"
expect_fail "SHA256SUMS missing an allowed optional file fails" "does not list Goosh-Windows-x64.msi.sig" verify_strict "$CASE"

CASE="$TEST_TMP/assets-unexpected-file"
cp -R "$BASE/dist" "$CASE"
printf 'stray\n' > "$CASE/notes.txt"
expect_fail "unexpected file in dist fails" "unexpected file in release dist: notes.txt" verify_strict "$CASE"

CASE="$TEST_TMP/assets-unsorted"
cp -R "$BASE/dist" "$CASE"
awk 'NR==1{a=$0;next} NR==2{print $0; print a; next} {print}' "$CASE/SHA256SUMS.txt" > "$CASE/SHA256SUMS.new" && mv "$CASE/SHA256SUMS.new" "$CASE/SHA256SUMS.txt"
expect_fail "unsorted SHA256SUMS fails" "not sorted" verify_strict "$CASE"

CASE="$TEST_TMP/assets-duplicate"
cp -R "$BASE/dist" "$CASE"
head -n 1 "$CASE/SHA256SUMS.txt" >> "$CASE/SHA256SUMS.txt"
expect_fail "duplicate SHA256SUMS entry fails" "more than once" verify_strict "$CASE"

CASE="$TEST_TMP/assets-malformed"
cp -R "$BASE/dist" "$CASE"
awk 'NR==1{print "deadbeef  Goosh-web.zip"; next} {print}' "$CASE/SHA256SUMS.txt" > "$CASE/SHA256SUMS.new" && mv "$CASE/SHA256SUMS.new" "$CASE/SHA256SUMS.txt"
expect_fail "malformed SHA256SUMS line fails" "malformed" verify_strict "$CASE"

# ---- latest.json checks ----
edit_latest() {
  local case_dir="$1" script="$2"
  node -e "const fs=require('fs'); const p=process.argv[1]; const j=JSON.parse(fs.readFileSync(p,'utf8')); (${script})(j); fs.writeFileSync(p, JSON.stringify(j,null,2)+'\\n');" "$case_dir/latest.json"
}

CASE="$TEST_TMP/assets-latest-version"
cp -R "$BASE/dist" "$CASE"
edit_latest "$CASE" '(j) => { j.version = "9.9.9"; }'
expect_fail "latest.json version mismatch fails" "latest.json has an invalid version" verify_strict "$CASE"

CASE="$TEST_TMP/assets-latest-notes"
cp -R "$BASE/dist" "$CASE"
edit_latest "$CASE" '(j) => { j.notes = "   "; }'
expect_fail "latest.json empty notes fails" "latest.json has an invalid version" verify_strict "$CASE"

CASE="$TEST_TMP/assets-latest-platforms"
cp -R "$BASE/dist" "$CASE"
edit_latest "$CASE" '(j) => { delete j.platforms["windows-x86_64"]; }'
expect_fail "latest.json missing platform fails" "platform set" verify_strict "$CASE"

CASE="$TEST_TMP/assets-latest-macurl"
cp -R "$BASE/dist" "$CASE"
edit_latest "$CASE" '(j) => { j.platforms["darwin-aarch64"].url = j.platforms["darwin-aarch64"].url.replace("v0.64.0", "v9.9.9"); }'
expect_fail "latest.json stale macOS url fails" "darwin-aarch64 url/signature does not match" verify_strict "$CASE"

CASE="$TEST_TMP/assets-latest-macsig"
cp -R "$BASE/dist" "$CASE"
edit_latest "$CASE" '(j) => { j.platforms["darwin-aarch64"].signature = "AAAA"; }'
expect_fail "latest.json macOS signature mismatch fails" "darwin-aarch64 url/signature does not match" verify_strict "$CASE"

CASE="$TEST_TMP/assets-latest-winurl-tag"
cp -R "$BASE/dist" "$CASE"
edit_latest "$CASE" '(j) => { j.platforms["windows-x86_64"].url = j.platforms["windows-x86_64"].url.replace("v0.64.0", "v9.9.9"); }'
expect_fail "latest.json wrong-tag Windows url fails" "windows-x86_64 url must point at" verify_strict "$CASE"

CASE="$TEST_TMP/assets-latest-winurl-traversal"
cp -R "$BASE/dist" "$CASE"
edit_latest "$CASE" '(j) => { j.platforms["windows-x86_64"].url = "https://github.com/banihas/goosh/releases/download/v0.64.0/../Goosh-Windows-x64-setup.exe"; }'
expect_fail "latest.json Windows url traversal fails" "windows-x86_64 url must point at" verify_strict "$CASE"

CASE="$TEST_TMP/assets-latest-winurl-badasset"
cp -R "$BASE/dist" "$CASE"
edit_latest "$CASE" '(j) => { j.platforms["windows-x86_64"].url = "https://github.com/banihas/goosh/releases/download/v0.64.0/evil.exe"; }'
expect_fail "latest.json Windows url unexpected asset fails" "unexpected updater asset" verify_strict "$CASE"

CASE="$TEST_TMP/assets-latest-winsig"
cp -R "$BASE/dist" "$CASE"
edit_latest "$CASE" '(j) => { j.platforms["windows-x86_64"].signature = "AAAA"; }'
expect_fail "latest.json Windows signature mismatch fails" "windows-x86_64 signature does not match" verify_strict "$CASE"

CASE="$TEST_TMP/assets-latest-winsig-crypto"
cp -R "$BASE/dist" "$CASE"
node "$HELPER" sign --key-file "$BASE/key2.json" --asset "$CASE/Goosh-Windows-x64-setup.exe" --sig-out "$CASE/Goosh-Windows-x64-setup.exe.sig"
node -e 'const fs=require("fs"); const p=process.argv[1]; const j=JSON.parse(fs.readFileSync(p,"utf8")); j.platforms["windows-x86_64"].signature=fs.readFileSync(process.argv[2],"utf8").replace(/[\r\n]/g,"").trim(); fs.writeFileSync(p, JSON.stringify(j,null,2));' "$CASE/latest.json" "$CASE/Goosh-Windows-x64-setup.exe.sig"
expect_fail "latest.json Windows signature from wrong key fails" "key id" verify_strict "$CASE"

# ---- Web zip checks ----
CASE="$TEST_TMP/assets-web-noindex"
cp -R "$BASE/dist" "$CASE"
python3 - "$CASE/Goosh-web.zip" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("foo.txt", "x")
PY
"$GEN_SUMS" "$CASE" >/dev/null
expect_fail "web zip without index.html fails" "does not contain index.html" verify_strict "$CASE"

CASE="$TEST_TMP/assets-web-dotenv"
cp -R "$BASE/dist" "$CASE"
WEBDOT="$TEST_TMP/webdot"
mkdir -p "$WEBDOT"
printf 'index\n' > "$WEBDOT/index.html"
printf 'SECRET=1\n' > "$WEBDOT/.env"
python3 "$PACK_WEB" --dist "$WEBDOT" --out "$CASE/Goosh-web.zip" >/dev/null
"$GEN_SUMS" "$CASE" >/dev/null
expect_fail "web zip with .env fails" "unsafe or local-only path" verify_strict "$CASE"

# ---- Signing status gates ----
CASE="$TEST_TMP/assets-status-unsigned"
cp -R "$BASE/dist" "$CASE"
expect_fail "unsigned-preview status fails strict verification" "refusing to treat artifacts as a publishable signed release" \
  "$VERIFY" --dist "$CASE" --tag "$TAG" --version "$VERSION" --repo "$REPO" --config "$BASE/config.json" \
  --macos-signing-status "$BASE/status/macos-preview.txt" --windows-signing-status "$BASE/status/windows.txt"
expect_ok "unsigned-preview status is accepted only with --allow-unsigned-preview" \
  "$VERIFY" --dist "$CASE" --tag "$TAG" --version "$VERSION" --repo "$REPO" --config "$BASE/config.json" \
  --macos-signing-status "$BASE/status/macos-preview.txt" --windows-signing-status "$BASE/status/windows-preview.txt" --allow-unsigned-preview

expect_fail "missing signing status files fail strict verification" "missing --macos-signing-status" \
  "$VERIFY" --dist "$BASE/dist" --tag "$TAG" --version "$VERSION" --repo "$REPO" --config "$BASE/config.json"
expect_ok "preview mode allows omitted signing status files" \
  "$VERIFY" --dist "$BASE/dist" --tag "$TAG" --version "$VERSION" --repo "$REPO" --config "$BASE/config.json" --allow-unsigned-preview

# ---- Wrong pubkey / config ----
expect_fail "manifest signatures verified against configured pubkey" "key id" \
  "$VERIFY" --dist "$BASE/dist" --tag "$TAG" --version "$VERSION" --repo "$REPO" --config "$BASE/config2.json" \
  --macos-signing-status "$BASE/status/macos.txt" --windows-signing-status "$BASE/status/windows.txt"

expect_fail "wrong tag argument fails" "tag (v9.9.9) must equal v0.64.0" \
  "$VERIFY" --dist "$BASE/dist" --tag v9.9.9 --version "$VERSION" --repo "$REPO" --config "$BASE/config.json"

finish_tests "verify-assets"
