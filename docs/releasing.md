# Releasing Goosh

This is the operator guide for publishing Goosh installers and in-app updates
from the public repository. Releases are built and published by
[`.github/workflows/release.yml`](../.github/workflows/release.yml) when a `v*`
tag is pushed; no local build is required to publish.

Supported surfaces are **browser (web/PWA)** and **desktop (Tauri 2, macOS and
Windows)**. The Flutter Android sources are frozen and out of current scope: the
legacy Android job in the release workflow may still emit an artifact until a
separate archive decision, but Android is not a supported surface.

**Fail-closed policy (Phase 9d):** a tagged release (`v*` push, or
`workflow_dispatch` with `publish=true` from a `v*` tag) must be signed, verified,
and publishable. macOS installers require a Developer ID Application signature,
notarization, and stapled tickets verified with `codesign`, `spctl`, and
`stapler`; Windows installers require Authenticode signatures verified with
`Get-AuthenticodeSignature`; updater artifacts and `latest.json` signatures are
verified with the configured Tauri minisign pubkey; and every published asset
(including `latest.json`) is checked against `SHA256SUMS.txt` before and after
upload. If a required secret is missing or a verification fails, the workflow
stops and publishes nothing.

Unsigned local/CI development builds still work:
[`desktop-build.yml`](../.github/workflows/desktop-build.yml) builds unsigned
bundles for pull requests without secrets, and a manual `workflow_dispatch`
build-only dry run can attach clearly marked preview artifacts with
`allow_unsigned=true` (it never creates or updates a GitHub Release).

## What the release workflow publishes

Each release attaches stable, **versionless** asset names so these URLs keep
working across releases:

| Platform | Stable asset(s) | Direct download |
| --- | --- | --- |
| macOS (Apple Silicon, macOS 13+) | `Goosh-macOS-arm64.dmg`, `Goosh-macOS-arm64.app.zip` | `https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.dmg` |
| Windows (x64) | `Goosh-Windows-x64.msi`, `Goosh-Windows-x64-setup.exe` | `https://github.com/banihas/goosh/releases/latest/download/Goosh-Windows-x64.msi` |
| Android (frozen legacy, not supported) | `Goosh-Android.apk` (legacy job output only) | `https://github.com/banihas/goosh/releases/latest/download/Goosh-Android.apk` |
| Web / self-host | `Goosh-web.zip` (contents of `apps/web/dist`) | `https://github.com/banihas/goosh/releases/latest/download/Goosh-web.zip` |
| Desktop updater bundle | `Goosh-macOS-arm64.app.tar.gz` (+ `.sig`) | `https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.app.tar.gz` |
| Desktop updater signatures | `Goosh-Windows-x64-setup.exe.sig` (a `.nsis.zip`/`.msi` variant is also published if Tauri emits it) | `https://github.com/banihas/goosh/releases/latest/download/Goosh-Windows-x64-setup.exe.sig` |
| Updater feed | `latest.json` (Tauri v2 static manifest) | `https://github.com/banihas/goosh/releases/latest/download/latest.json` |
| Checksums | `SHA256SUMS.txt` (includes `latest.json`) | `https://github.com/banihas/goosh/releases/latest/download/SHA256SUMS.txt` |

Replace `latest` with the tag (for example
`releases/download/v0.64.0/Goosh-macOS-arm64.dmg`) to pin a specific release.

`release.yml` runs these jobs:

1. **`preflight`** (ubuntu-latest, `contents: read`) — decides whether the run is
   a release gate or a build-only preview, checks the tag against every version
   surface, checks the matching `CHANGELOG.md` section is non-empty, validates
   the Tauri bundle/updater config, requires all signing secrets and the
   desktop cloud sync config (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`)
   for release runs, and requires a clean git tree for tagged releases.
   Failures happen before any build job starts and name the missing
   secrets/checks without printing values.
2. **`macos`** (`macos-15`, Apple Silicon arm64) — signed release mode runs
   [`scripts/macos-release.sh`](../scripts/macos-release.sh):
   - imports `APPLE_CERTIFICATE` into a temporary keychain and deletes/restores
     it on exit (`security create-keychain`/`import`/`delete-keychain`);
   - requires `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (otherwise it
     fails before building rather than shipping a sync-less bundle) and runs
     `pnpm -C apps/desktop tauri build` with
     `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`,
     `TAURI_SIGNING_PRIVATE_KEY` (Tauri signs with the Developer ID identity
     using hardened runtime, notarizes and staples the `.app`, then creates the
     `.app.tar.gz` updater archive + `.sig` and signs the DMG);
   - explicitly notarizes and staples the `.dmg` with `xcrun notarytool submit
     --wait` + `xcrun stapler staple` (Tauri does not notarize/staple the DMG
     itself, see [tauri#15822](https://github.com/tauri-apps/tauri/issues/15822));
   - verifies the app and DMG with `codesign --verify --deep --strict`,
     `spctl -a -vv --type execute` / `--type open`, `codesign -dv` (Developer ID
     authority, TeamIdentifier, hardened runtime), and `xcrun stapler validate`
     via [`scripts/verify-macos-release.sh`](../scripts/verify-macos-release.sh);
   - requires the updater `.app.tar.gz.sig`, then collects
     `Goosh-macOS-arm64.dmg`, `Goosh-macOS-arm64.app.zip`,
     `Goosh-macOS-arm64.app.tar.gz`, its `.sig`, and `signing-status.txt`.
   The unsigned preview path is only reachable for an explicit build-only dry
   run with `allow_unsigned=true`; it labels `signing-status.txt` as
   `unsigned-preview`.
3. **`windows`** (`windows-latest`) — for a signed build, the PFX is imported
   into `Cert:\CurrentUser\My`, the code-signing certificate with private key is
   selected, and Tauri builds with a temporary `--config` setting
   `bundle.windows.certificateThumbprint`, `digestAlgorithm: "sha256"`, and
   `timestampUrl` (default `http://timestamp.digicert.com`, override with
   `WINDOWS_TIMESTAMP_URL`). Tauri/signtool signs the app binaries, MSI, and
   NSIS setup `.exe`. The workflow then runs
   [`scripts/verify-windows-release.ps1`](../scripts/verify-windows-release.ps1),
   which collects `Get-AuthenticodeSignature` metadata for the MSI and setup
   `.exe` and hands it to
   [`scripts/verify-windows-signatures.mjs`](../scripts/verify-windows-signatures.mjs)
   to require `Status -eq 'Valid'`, the imported signer thumbprint, the signer
   subject, a timestamp certificate, and a trusted signer chain. `signing-status.txt`
   is written as `signed` only after this passes. The certificate is removed
   from the temporary runner store in an `always()` cleanup step. With
   `createUpdaterArtifacts: true`, Tauri v2 emits updater signatures for the raw
   NSIS setup (`*-setup.exe.sig`) and MSI (`*.msi.sig`); if a bundler version
   emits v1-compatible `.nsis.zip`/`.msi.zip` bundles instead, the workflow
   collects those too and points `latest.json` at whichever bundle has a
   signature.
4. **`android`** (`ubuntu-latest`, Flutter 3.50.1, JDK 17) — frozen legacy
   surface, **not supported**. The workflow retains the existing legacy
   `flutter build apk --release` job while the Flutter sources stay frozen;
   `Goosh-Android.apk` may still be emitted until a separate archive decision.
   Android signing secrets remain optional; without them the APK is debug-signed
   and labelled `preview-unsigned`. Android is **not** part of the signed
   desktop release gate and does not require platform signing secrets for a
   tagged release to pass.
5. **`web`** (`ubuntu-latest`) — builds `apps/web` with all `VITE_*` variables
   removed from the environment and no `.env.local`/`.env.production.local`.
   Release web builds stay local-first: no Supabase URL/key, no
   `VITE_GOOSH_HOSTED`, no `VITE_GOOSH_ASK_ENABLED`. `scripts/package-web-bundle.py`
   packages `apps/web/dist` into a deterministic zip (sorted entries, fixed
   timestamps/permissions) so identical dist output gives identical bytes.
6. **`publish`** (ubuntu-latest, `contents: write` only on this job) — runs only
   for release mode after all build jobs succeed. It requires macOS and Windows
   `signing-status.txt` to be exactly `signed`, assembles the stable asset
   names, generates `latest.json` and `SHA256SUMS.txt`, and runs
   [`scripts/verify-release-assets.sh`](../scripts/verify-release-assets.sh)
   **before creating/updating the GitHub Release**. That verifier checks the
   required asset set and unexpected files, `SHA256SUMS.txt` completeness/sorted
   order/digests, `latest.json` version/platforms/URLs/signatures, the web zip
   contents, and cryptographic minisign signatures against the pubkey in
   `apps/desktop/src-tauri/tauri.conf.json`. After upload it downloads the
   release assets again and re-runs the same verification.

Build jobs only have `contents: read`; `publish` is the sole job with
`contents: write`, and it explicitly marks the release latest and
`prerelease=false`.

## Required GitHub secrets

Add these in **Settings → Secrets and variables → Actions**. Never commit keys,
certificates, keystores, passwords, or signed binaries; `scripts/secret-scan.sh`
checks the tracked tree (including `*.p12`, `*.pfx`, `*.pem`, `*.jks`,
`*.keystore`, and `.env*`).

| Secret | Required for release? | Purpose |
| --- | --- | --- |
| `APPLE_CERTIFICATE` | Yes | Base64-encoded Developer ID Application `.p12` (certificate + private key) |
| `APPLE_CERTIFICATE_PASSWORD` | Yes | Password chosen when exporting the `.p12` |
| `APPLE_SIGNING_IDENTITY` | Yes | Common name of the Developer ID Application identity, e.g. `Developer ID Application: Name (TEAMID)` |
| `APPLE_ID` | Yes | Apple ID email used for notarization |
| `APPLE_PASSWORD` | Yes | **App-specific password** for that Apple ID (not the Apple ID password) |
| `APPLE_TEAM_ID` | Yes | Apple Developer Team ID (10 characters) |
| `WINDOWS_CERTIFICATE` | Yes | Base64-encoded Authenticode code-signing `.pfx` including its private key |
| `WINDOWS_CERTIFICATE_PASSWORD` | Yes | Password for the `.pfx` |
| `WINDOWS_TIMESTAMP_URL` | No | Optional RFC 3161/Authenticode timestamp URL; defaults to `http://timestamp.digicert.com` |
| `TAURI_SIGNING_PRIVATE_KEY` | Yes | Tauri minisign updater private key content (or a path to the key file) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | No | Only needed if the updater key was generated with a password; omit/empty for a passwordless key |
| `VITE_SUPABASE_URL` | Yes (desktop release; repository variable or secret) | Public Supabase project URL embedded in desktop builds so account sign-in and cloud sync work |
| `VITE_SUPABASE_ANON_KEY` | Yes (desktop release; repository variable or secret) | Public Supabase anon/publishable key embedded in desktop builds (protected by RLS; never the service-role key) |
| `ANDROID_KEYSTORE_BASE64` | No (frozen legacy, not supported) | Base64 encoded preview/release test `.jks` for the legacy job; when absent the APK is debug-signed `preview-unsigned` |
| `ANDROID_KEYSTORE_PASSWORD` | No | Keystore password |
| `ANDROID_KEY_ALIAS` | No | Key alias (e.g. `goosh`) |
| `ANDROID_KEY_PASSWORD` | No | Key password |

`KEYCHAIN_PASSWORD` is not needed: `macos-release.sh` generates a random
password for the temporary keychain and removes it after the job.

`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are public build-time values
(not signing credentials). Configure them as repository **Variables** or
**Secrets** under **Settings → Secrets and variables → Actions**;
`release.yml` forwards `vars.* || secrets.*` to the preflight, macOS, and
Windows build steps. Release preflight and `scripts/macos-release.sh --signed`
fail closed when either is missing, and `scripts/build-desktop.sh` requires
both unless `--local-only` is passed. Values are never printed by the scripts.

The exact missing-secret list can be checked locally without exposing values:

```sh
scripts/release-preflight.sh --dry-run --require-secrets
```

## Obtaining and configuring credentials

### macOS: Developer ID Application + notarization

1. Join the paid Apple Developer Program (only the Account Holder can create a
   *Developer ID Application* certificate). Create a CSR from Keychain Access
   (Certificate Assistant → Request a Certificate From a Certificate
   Authority), then create a **Developer ID Application** certificate under
   [Certificates, IDs & Profiles](https://developer.apple.com/account/resources/certificates/list)
   and download it.
2. Install it in the login keychain, then export the certificate **and private
   key** from Keychain Access as a password-protected `.p12`.
3. Base64-encode the `.p12` as one line and put it in `APPLE_CERTIFICATE`:

   ```sh
   openssl base64 -A -in DeveloperIDApplication.p12 -out apple-certificate-base64.txt
   # paste the single line into the APPLE_CERTIFICATE repository secret
   ```

4. Find the identity string to put in `APPLE_SIGNING_IDENTITY`:

   ```sh
   security find-identity -v -p codesigning
   # "Developer ID Application: Your Name or Company (TEAMID)"
   ```

5. Create an **app-specific password** at [appleid.apple.com](https://appleid.apple.com)
   and put it in `APPLE_PASSWORD`; the Apple ID email goes in `APPLE_ID`, and
   the Team ID (from the Apple Developer Account page) goes in `APPLE_TEAM_ID`.
   The team must own the certificate and the app identifier `com.goosh.app`.

The app is built with `bundle.macOS.hardenedRuntime: true` and notarized;
`macos-release.sh` additionally notarizes and staples the DMG. The app's
`LSMinimumSystemVersion` is `13.0` (macOS 13+), preserved in
`apps/desktop/src-tauri/tauri.conf.json`.

### Windows: Authenticode code-signing certificate

1. Obtain a code-signing certificate (OV certificates are available to
   individuals; EV certificates no longer get an automatic SmartScreen bypass
   since 2024). A certificate exported to an exportable **`.pfx`** with its
   private key is what the current workflow supports. Hardware-token/HSM-only
   or cloud signing keys require a custom `bundle.windows.signCommand` (for
   example Azure Trusted Signing/Key Vault) and corresponding verification
   changes; the default workflow uses `signtool` with a certificate thumbprint
   from the PFX imported into `Cert:\CurrentUser\My`.
2. Base64-encode the `.pfx` as one line:

   ```sh
   openssl base64 -A -in codesign.pfx -out windows-certificate-base64.txt
   ```

   Put it in `WINDOWS_CERTIFICATE` and the export password in
   `WINDOWS_CERTIFICATE_PASSWORD`. Optionally set `WINDOWS_TIMESTAMP_URL`
   (defaults to `http://timestamp.digicert.com`).
3. The workflow imports the PFX into `Cert:\CurrentUser\My`, selects the
   code-signing certificate with its private key, reads its thumbprint, and
   passes `bundle.windows.certificateThumbprint` / `digestAlgorithm: "sha256"` /
   `timestampUrl` to Tauri in a temporary `--config`. It does not read a
   long-lived local certificate store; the runner store is ephemeral and the
   certificate is removed afterward.
4. Signing every release with the same certificate builds SmartScreen
   reputation over time; a brand-new certificate can still show SmartScreen
   warnings for early users.

### Desktop updater signing key (Tauri minisign)

The updater feed is only trusted if `plugins.updater.pubkey` in
`apps/desktop/src-tauri/tauri.conf.json` matches the private key that signs
updater artifacts. Generate the key pair once (the password is optional but
recommended for the secret; if used, also configure
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`):

```sh
pnpm -C apps/desktop tauri signer generate --ci -w ~/.tauri/goosh-updater.key
```

This writes `~/.tauri/goosh-updater.key` (private, secret) and
`~/.tauri/goosh-updater.key.pub` (public). Put the **contents** of the `.pub`
file in the repository as `plugins.updater.pubkey` (it is already configured
for this repo; changing it requires shipping a new manually installed build to
existing users). Put the contents of the private key file (or a path to it)
in `TAURI_SIGNING_PRIVATE_KEY`. Back up the private key offline in secure
storage; never commit either file. The key pair is currently unrelated to
Apple/Windows code-signing certificates.

### Android signing (frozen legacy, not supported)

Android/Flutter is frozen and out of current scope. The release workflow
retains the existing legacy `flutter build apk --release` job, so
`Goosh-Android.apk` may still be emitted to keep the old download URL from
breaking until a separate archive decision; treat it as an unsupported legacy
artifact. `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` keep working as before.
**Android signing is not part of the signed desktop release gate** — a missing
Android secret produces a debug-signed APK labelled `preview-unsigned` in the
release notes rather than failing the macOS/Windows gate. When
`ANDROID_KEYSTORE_BASE64` is present, the workflow decodes it to a temporary
`android/upload-keystore.jks` and writes `android/key.properties`; both paths
are ignored by Git and removed by an `always()` cleanup step. When absent,
`android/app/build.gradle.kts` falls back to Android's debug signing config so
the APK stays installable. Do not rely on Android as a supported or
production-signed distribution surface.

For reference, the Android preview/release test keystore (not Play App
Signing) is created with:

```sh
keytool -genkeypair -v -keystore goosh-preview-release.jks -alias goosh \
  -keyalg RSA -keysize 2048 -validity 10000
base64 -i goosh-preview-release.jks | pbcopy
```

**v0.1.0 one-time reinstall caveat:** the v0.1.0 APK was signed with an
ephemeral CI debug key, so testers who installed v0.1.0 cannot install a newer
APK over it; install one newer `Goosh-Android.apk` manually once. From then on,
APKs signed with the same preview/release test keystore update in place.

## Security, rotation, backup, and revocation

- **Never commit secrets or signed binaries.** `scripts/secret-scan.sh` must pass
  before tagging; `.gitignore` and the scan cover `.p12`, `.pfx`, `.pem`,
  `.jks`, `.keystore`, and `.env*`.
- **Least privilege:** only repository admins can read/update Actions secrets.
  Build jobs have `contents: read`; only `publish` has `contents: write`. Pin
  actions to the versions already used in the workflows and review dependency
  updates.
- **Backups:** back up the Tauri updater private key offline (two secure
  copies) and keep the `.p12`/`.pfx` export password in a password manager. A
  lost updater key means future releases cannot update existing installs.
- **Rotation — Apple certificate:** create and install the new Developer ID
  Application certificate, export a new `.p12`, update `APPLE_CERTIFICATE`,
  `APPLE_CERTIFICATE_PASSWORD`, and `APPLE_SIGNING_IDENTITY`, then run a
  build-only dry run (or a non-publishing test) and verify a signed build before
  committing the next tag. Revoke the old certificate in the Apple Developer
  portal only after the new release verifies and existing users have moved on.
  Revocation is immediate and breaks signatures for future builds with that
  certificate (already-notarized installed apps keep working).
- **Rotation — Windows certificate:** import/export the replacement PFX, update
  `WINDOWS_CERTIFICATE` and `WINDOWS_CERTIFICATE_PASSWORD`, and verify a test
  build with `Get-AuthenticodeSignature` (Status `Valid`) before tagging. Revoke
  the old certificate at the CA after rotation; signed old installers remain
  valid for verification/reputation, but new releases should use the new
  certificate.
- **Rotation — Tauri updater key:** changing the updater key is a **breaking
  update**. `plugins.updater.pubkey` is compiled into the app, so existing
  installs only trust signatures made by the old key. To rotate, generate a new
  key pair, ship a release signed with the **old** key that contains the **new**
  pubkey (or ask users to reinstall a manually built app), then switch
  `TAURI_SIGNING_PRIVATE_KEY` to the new key for subsequent releases. Keep the
  old key available until no supported install trusts it. If the private key is
  compromised, rotate immediately and tell users to reinstall; never publish a
  feed signed by a compromised key.
- **Emergency fail-closed:** removing any required secret makes tagged releases
  fail in preflight (no unsigned publish). Delete/rotate the compromised secret
  in GitHub, revoke the corresponding certificate/key at the issuer, and audit
  recent workflow runs/artifacts. Rotate secrets if they were ever printed or
  committed.
- **GitHub Actions hygiene:** secrets are masked in logs; never echo them in
  scripts. The release workflows pass secrets only through environment
  variables to the signing steps. Keep `WINDOWS_TIMESTAMP_URL` and updater key
  backups out of issue trackers and chat.

### Changing the updater signing key locally (unsupported shortcut)

There is no supported in-place rotation for existing installs; see above. For
local test builds, generate a throwaway key, sign a test artifact, and verify
with `node scripts/verify-updater-signatures.mjs --config <config> --asset
<artifact> --sig <artifact>.sig`; never use a throwaway key for a published
release.

## Local and CI builds

### Unsigned local builds (no credentials)

Unsigned development builds must work without any signing secrets:

```sh
pnpm install --frozen-lockfile
pnpm -C apps/web build
# Direct Tauri build: if TAURI_SIGNING_PRIVATE_KEY is unset it compiles/bundles
# the app and DMG, then fails at the final updater-signing step unless updater
# artifacts are disabled:
pnpm -C apps/desktop tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'
# Or use the helper, which adds that override automatically when the key is absent:
scripts/build-desktop.sh
# Explicit local-only build with no cloud sync configuration:
scripts/build-desktop.sh --local-only
```

`scripts/build-desktop.sh` requires `VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` in the environment or `apps/web/.env.local` and fails
naming missing variables otherwise; pass `--local-only` for an explicit
offline/dev bundle without cloud sync. Direct `pnpm -C apps/desktop tauri
build` embeds shell-exported or `apps/web/.env.local` values; desktop release
builds go through `release.yml`, which forwards them from repository
`vars`/`secrets` and enforces them in preflight and `macos-release.sh`.

`pnpm -C apps/desktop tauri build` without the override is still the canonical
signed-capable command; with no `TAURI_SIGNING_PRIVATE_KEY` the known behavior
is a completed app/DMG bundle followed by a failure to sign updater artifacts.
`desktop-build.yml` runs unsigned macOS/Windows bundles for PRs and main pushes
with updater artifacts disabled when no key is present.

`scripts/release-preflight.sh --dry-run` and `--unsigned-check` run the
version/changelog/Tauri/updater config checks and list missing signing secrets
and sync config without failing. `--dry-run --require-secrets` and `--release`
also require `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
`scripts/macos-release.sh --unsigned-preview --out <dir>` can also be used on
macOS to exercise the artifact collection path and label the result
`unsigned-preview`; it warns when sync config is absent and never notarizes or
claims a signed release.

### Local verification and test commands

```sh
# Preflight without secrets (build-only check)
scripts/release-preflight.sh --dry-run
scripts/release-preflight.sh --dry-run --require-secrets   # fails listing missing values

# Release-script unit/fixture tests (no secrets, no GitHub Actions needed;
# macOS shims cover codesign/spctl/xcrun/security/notarytool/stapler):
bash scripts/tests/release-tests.sh

# Shell syntax / YAML syntax checks (GitHub Actions syntax is parsed, not run):
for f in scripts/*.sh scripts/tests/*.sh scripts/tests/*/*.sh; do bash -n "$f"; done
ruby -ryaml -e 'ARGV.each { |f| YAML.parse_file(f); puts "YAML OK: #{f}" }' \
  .github/workflows/release.yml .github/workflows/ci.yml .github/workflows/desktop-build.yml

# Web checks and build
pnpm -C apps/web typecheck
pnpm -C apps/web test
pnpm -C apps/web build
python3 scripts/package-web-bundle.py --dist apps/web/dist --out /tmp/Goosh-web.zip

# Rust checks (workspace)
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

# Secret scan
scripts/secret-scan.sh
```

### Manual build-only dry run (no publish)

```sh
# With signing secrets configured: signed build, still no GitHub Release.
gh workflow run release.yml --ref main -f publish=false

# Without signing secrets: explicitly unsigned preview artifacts only.
gh workflow run release.yml --ref main -f publish=false -f allow_unsigned=true
```

`publish=false` never creates/updates a GitHub Release; `allow_unsigned=true`
is rejected when `publish=true` or on a tag push. The artifacts are attached to
the workflow run (retention 7 days) and carry `signing-status.txt` =
`unsigned-preview` (or `signed` when secrets were present); no release notes
are published for a preview.

`workflow_dispatch` with `publish=true` is accepted only from a `v*` tag ref, and
still requires the full secret set; it runs the same strict gates as a tag
push. A `v*` tag push always runs the strict release gate.

## Operator release procedure

Run these steps from an up-to-date `main` checkout with push access to the
repository.

1. **Start from an up-to-date `main`.**

   ```sh
   git checkout main
   git pull --ff-only
   ```

2. **Prepare the changelog and bump every version surface.** Add release notes
   under `## [Unreleased]`, then run:

   ```sh
   scripts/release.sh X.Y.Z --dry-run   # review the planned changes
   scripts/release.sh X.Y.Z             # writes all version surfaces + moves Unreleased notes
   ```

   The helper updates `apps/web/package.json`, `apps/desktop/package.json`,
   `Cargo.toml`, `apps/desktop/src-tauri/Cargo.toml`, `Cargo.lock`,
   `apps/desktop/src-tauri/tauri.conf.json`, `pubspec.yaml` (incrementing the
   frozen Android build number `N`), and `lib/config/app_info.dart`. Flutter/
   Android is frozen and unsupported, but those last two surfaces remain in
   sync because the retained legacy job may still emit `Goosh-Android.apk` and
   preflight/publish verify them against the tag; do not remove them from the
   bump. It moves the existing
   `[Unreleased]` notes under a new `## [X.Y.Z] - YYYY-MM-DD` heading, leaving
   `[Unreleased]` empty; an existing matching version section is left unchanged
   and must be non-empty. It never pushes or tags unless `--apply` (which
   commits the bumped files and creates the local annotated tag `vX.Y.Z`).

3. **Review `CHANGELOG.md`.** Keep Keep-a-Changelog headings (`Added`,
   `Changed`, `Fixed`, `Security`). The publish job takes release notes and
   `latest.json` `notes` from the non-empty `## [X.Y.Z]` section.

4. **Run the local checks** covering the change:

   ```sh
   pnpm install --frozen-lockfile
   pnpm -C apps/web typecheck
   pnpm -C apps/web test
   pnpm -C apps/web build
   cargo fmt --all --check
   cargo clippy --workspace --all-targets -- -D warnings
   cargo test --workspace
   scripts/secret-scan.sh
   # If changing release scripts/workflow/config:
   bash scripts/tests/release-tests.sh
   scripts/release-preflight.sh --dry-run
   ```

5. **Confirm signing readiness (operator/CI, not on a dev laptop without
   secrets).** After adding all required repository secrets, run a build-only
   dry run (`gh workflow run release.yml --ref main -f publish=false`) or
   confirm the preflight gate passes in a release run. On a machine that holds
   the credentials in its environment, `scripts/release-preflight.sh --release
   --tag vX.Y.Z --require-clean` validates the exact release gate.

6. **Commit and tag.**

   ```sh
   git add -A
   git commit -m "Release Goosh vX.Y.Z"
   git tag -a "vX.Y.Z" -m "Goosh vX.Y.Z"
   ```

   (Or run `scripts/release.sh X.Y.Z --apply` before pushing.)

7. **Push the commit and tag** (the tag push triggers the release):

   ```sh
   git push origin main
   git push origin "vX.Y.Z"
   ```

8. **Watch the workflow.** The `preflight` job fails fast with a clear list if a
   required secret is missing or the tag/version/CHANGELOG/config is wrong.

   ```sh
   gh run list --workflow=release.yml
   gh run watch
   ```

9. **Verify the release.**

   ```sh
   gh release view "vX.Y.Z"
   gh release download "vX.Y.Z" --dir /tmp/goosh-release --clobber
   (cd /tmp/goosh-release && shasum -a 256 -c SHA256SUMS.txt)
   # Verify latest.json signatures cryptographically against the configured pubkey:
   node scripts/verify-updater-signatures.mjs \
     --config apps/desktop/src-tauri/tauri.conf.json \
     --manifest /tmp/goosh-release/latest.json \
     --dist /tmp/goosh-release
   # Full asset-set/checksum/latest.json/signature check (status files are not published;
   # --allow-unsigned-preview only relaxes the status-file gate here):
   scripts/verify-release-assets.sh \
     --dist /tmp/goosh-release --tag "vX.Y.Z" --version "X.Y.Z" \
     --config apps/desktop/src-tauri/tauri.conf.json --allow-unsigned-preview
   ```

   Confirm the release page lists `Goosh-macOS-arm64.dmg`,
   `Goosh-macOS-arm64.app.zip`, `Goosh-Windows-x64.msi`,
   `Goosh-Windows-x64-setup.exe`, `Goosh-web.zip`,
   `Goosh-macOS-arm64.app.tar.gz` (+ `.sig`), the Windows updater `.sig` (and
   any `.nsis.zip`/`.msi` variant), `latest.json`, and `SHA256SUMS.txt`
   (plus `Goosh-Android.apk` only if the unsupported frozen legacy job emitted
   it). The
   workflow itself re-downloads and re-verifies the published assets in the
   `Verify published release assets` step; if that fails, investigate/delete
   the affected release before announcing it. Confirm the release is **not**
   marked prerelease and that `releases/latest/download/latest.json` resolves.

   On a Mac with the app installed from the DMG:

   ```sh
   codesign --verify --deep --strict --verbose=2 /Applications/Goosh.app
   spctl -a -vv --type execute /Applications/Goosh.app
   xcrun stapler validate /Applications/Goosh.app
   xcrun stapler validate ~/Downloads/Goosh-macOS-arm64.dmg
   ```

   Expected: `valid on disk`, `accepted` with `source=Notarized Developer ID`,
   and `The validate action worked!` for both app and DMG. On Windows:

   ```powershell
   Get-AuthenticodeSignature .\Goosh-Windows-x64-setup.exe | Format-List Status, StatusMessage, SignerCertificate, TimeStamperCertificate
   Get-AuthenticodeSignature .\Goosh-Windows-x64.msi | Format-List Status, StatusMessage, SignerCertificate, TimeStamperCertificate
   ```

   Expected: `Status : Valid` with the Goosh signing certificate and a
   timestamp certificate. Users with older installs receive the release in-app
   (desktop Settings → About → Updates) or by re-running the terminal install
   scripts. Android is frozen/unsupported and has no supported update path.

10. **Re-running a failed release.** Fix the issue, then re-run the failed jobs
    in the Actions UI or re-run the workflow on the tag ref. The publish job
    edits the existing release notes and uploads assets with `--clobber`, so
    duplicate assets do not fail the run. The final verification step downloads
    all release assets and fails if stale/unexpected assets remain on the
    release; delete stale assets before re-running if necessary.

## In-app updates and the updater feed

### Desktop (Tauri v2)

The desktop updater is configured in
[`apps/desktop/src-tauri/tauri.conf.json`](../apps/desktop/src-tauri/tauri.conf.json):

- `bundle.createUpdaterArtifacts: true` makes the Tauri bundler emit the
  updater archives and `.sig` files during `tauri build`.
- `plugins.updater.pubkey` holds the minisign public key generated for this
  repository.
- `plugins.updater.endpoints` is
  `["https://github.com/banihas/goosh/releases/latest/download/latest.json"]`.

The Rust plugins `tauri-plugin-updater` and `tauri-plugin-process` are
registered in `apps/desktop/src-tauri/src/lib.rs`; the frontend permissions
`updater:default` and `process:allow-restart` are in
`apps/desktop/src-tauri/capabilities/default.json`. The web UI uses
`@tauri-apps/plugin-updater` and `@tauri-apps/plugin-process` (loaded lazily so
browser builds and tests never touch Tauri internals). Windows updater
`installMode` is left at the Tauri default (`passive`, a small progress window).

The publish job generates `latest.json` with
[`scripts/generate-updater-manifest.sh`](../scripts/generate-updater-manifest.sh)
in the Tauri v2 static JSON format:

```json
{
  "version": "X.Y.Z",
  "notes": "changelog text for this release",
  "pub_date": "2026-12-25T00:00:00Z",
  "platforms": {
    "darwin-aarch64": {
      "signature": "<exact contents of Goosh-macOS-arm64.app.tar.gz.sig>",
      "url": "https://github.com/banihas/goosh/releases/download/vX.Y.Z/Goosh-macOS-arm64.app.tar.gz"
    },
    "windows-x86_64": {
      "signature": "<exact contents of Goosh-Windows-x64-setup.exe.sig>",
      "url": "https://github.com/banihas/goosh/releases/download/vX.Y.Z/Goosh-Windows-x64-setup.exe"
    }
  }
}
```

The URL in each platform entry points at the exact file whose `.sig` content is
used for `signature`. `latest.json` is uploaded as a release asset and included
in `SHA256SUMS.txt`. `notes` is the plain changelog extraction (before the
Downloads/signing-status appendix). `scripts/verify-updater-signatures.mjs`
checks both the minisign signature over the asset and that the manifest
signature exactly equals the `.sig` file; the publish verifier runs it before
and after upload. `--check-config` validates the pubkey box, HTTPS
`latest.json` endpoint, and `createUpdaterArtifacts: true`; preflight runs it.

### Web / PWA update behavior

Browser/PWA builds cannot self-update from GitHub Releases; the installed PWA
picks up a new build when it is redeployed/served over HTTPS (service worker
caching determines how quickly). `Goosh-web.zip` is built from `apps/web/dist`
with no hosted/Supabase/Ask flags (local-first) and packaged deterministically
by `scripts/package-web-bundle.py`; operators self-host it as described in
[`docs/self-hosting.md`](self-hosting.md). The release workflow strips all
`VITE_*` variables and refuses local `.env` files when packaging.

## Versioning

Keep one version (`MAJOR.MINOR.PATCH`) across every surface:

| File | Field / value |
| --- | --- |
| `apps/web/package.json` | `"version"` (also compiled into the web/desktop UI as `__APP_VERSION__`) |
| `apps/desktop/package.json` | `"version"` |
| `Cargo.toml` | `[workspace.package] version` (inherited by `crates/goosh-core`) |
| `apps/desktop/src-tauri/Cargo.toml` | `[package] version` |
| `Cargo.lock` | `goosh-core` and `goosh-desktop` package versions |
| `apps/desktop/src-tauri/tauri.conf.json` | `"version"` |
| `pubspec.yaml` | `version: X.Y.Z+N` (frozen Flutter surface, kept in sync) |
| `lib/config/app_info.dart` | `kAppVersion`, `kAppBuildNumber` (kept in sync) |

**Android mapping:** Flutter's `pubspec.yaml` uses `versionName+versionCode`.
Goosh maps app version `X.Y.Z` to `version: X.Y.Z+N`, where `X.Y.Z` becomes
Android `versionName` and `N` becomes `versionCode`. Each release increments
`N` monotonically so Android accepts the APK as an update. The app's Android
`applicationId` and Dart package name stay `com.pagevoice.pagevoice` /
`pagevoice` for install compatibility (see
[Technical identity](../README.md#technical-identity)).

Preflight and the publish job both verify that the tag `vX.Y.Z` matches every
manifest version above, including `lib/config/app_info.dart`, and that
`kAppBuildNumber` matches the `+N` build number in `pubspec.yaml`; they fail
before publishing on a mismatch. Preflight also requires the matching
`CHANGELOG.md` section to exist and be non-empty.

## Terminal update scripts

Every published release can also be installed or upgraded from a terminal.
Each script downloads from `releases/latest/download/`, verifies the asset
against `SHA256SUMS.txt`, and replaces/updates the existing install:

- [`scripts/install-macos.sh`](../scripts/install-macos.sh) downloads
  `Goosh-macOS-arm64.app.zip`, verifies SHA-256, extracts with `ditto`, and
  replaces `/Applications/Goosh.app` (or `--dest <dir>`). Supports
  `--version vX.Y.Z` and `--dry-run`.
- [`scripts/install-windows.ps1`](../scripts/install-windows.ps1) downloads
  `Goosh-Windows-x64-setup.exe` and runs it with `/S` (or downloads
  `Goosh-Windows-x64.msi` with `-Msi` and runs `msiexec /i ... /qn`). Supports
  `-Dest <dir>`, `-Version vX.Y.Z`, and `-DryRun`.

`scripts/install-android.sh` and `Goosh-Android.apk` remain in the tree only as
frozen legacy artifacts; Android is not a supported surface.

```sh
# macOS
curl -fsSL https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-macos.sh | bash
# Windows PowerShell
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-windows.ps1 | iex"
```

Review scripts before piping them to a shell. The terminal installers verify
SHA-256 checksums from the release; on macOS Gatekeeper verifies the stapled
Developer ID app, and on Windows Authenticode verifies the signed installer.

## Troubleshooting common signing errors

| Symptom | Cause / fix |
| --- | --- |
| `release-preflight: error: missing required release signing secrets` | Add the listed GitHub Actions repository secrets (or export them in the local shell for a signed build). Dry-run only: use `--dry-run`; workflow build-only preview: `allow_unsigned=true` with `publish=false`. |
| `version mismatch in ...` / `tag vX.Y.Z does not match` | Run `scripts/release.sh X.Y.Z` so all surfaces (web, desktop, Cargo, Cargo.lock, tauri.conf, pubspec, app_info) match the tag, then commit/tag again. |
| `CHANGELOG.md has no section` / `section ... is empty` | Add a non-empty `## [X.Y.Z] - YYYY-MM-DD` section to `CHANGELOG.md`. |
| `working tree is not clean` | Commit or stash changes before tagging; tagged releases require a clean tree. |
| `failed to import APPLE_CERTIFICATE` | Wrong `APPLE_CERTIFICATE_PASSWORD`, or the base64 is not a valid `.p12` containing a Developer ID Application certificate and private key. Re-export from Keychain Access. |
| `APPLE_SIGNING_IDENTITY not found in the imported certificate/keychain` | `APPLE_SIGNING_IDENTITY` must be the identity common name from `security find-identity -v -p codesigning`, matching the certificate in `APPLE_CERTIFICATE`. |
| `notarytool submit failed` / `status: Invalid` | Check `APPLE_ID`, `APPLE_PASSWORD` (app-specific password, not Apple ID password), `APPLE_TEAM_ID`; inspect the notarization log (`xcrun notarytool log <id> --apple-id ... --password ... --team-id ...`). Missing hardened runtime, unsigned nested code, or missing timestamp are common causes; the workflow fails closed. |
| `app bundle is not notarized/stapled after tauri build` | Tauri could not notarize/staple the app (often invalid notary credentials or a Tauri CLI behavior change). Fix credentials and re-run; the workflow will not publish an unstapled app. |
| `stapler validate` fails on the DMG/app | The ticket was not stapled. Re-run the workflow; `macos-release.sh` explicitly submits and staples the DMG and fails if `stapler validate` fails. |
| `spctl` returns `rejected` / no `Notarized Developer ID` | App/DMG is unsigned, signed with a different identity, or not notarized; verify `codesign -dv --verbose=4` shows Developer ID Application, `flags=...runtime`, and the expected TeamIdentifier. |
| `codesign --verify --deep --strict` fails | A nested binary/resource was modified after signing or signed with a different identity. Rebuild from a clean checkout and re-run the signed workflow. |
| Windows `No Windows updater signature found` / missing updater artifacts | Ensure `TAURI_SIGNING_PRIVATE_KEY` is set and `bundle.createUpdaterArtifacts` is `true`; Tauri emits `*-setup.exe.sig` / `*.msi.sig` (or v1-compatible zips). |
| Windows `Status` is `NotSigned` / `HashMismatch` / `NotTrusted` | Installers were not signed by signtool or the PFX signature is invalid/untrusted. Verify `WINDOWS_CERTIFICATE` is a code-signing cert with private key, `WINDOWS_CERTIFICATE_PASSWORD` is correct, and the timestamp server is reachable; re-run. |
| Windows `signtool` cannot find certificate / timestamp error | The imported certificate thumbprint did not match or the timestamp URL timed out. Check the import step output, use a reachable timestamp URL via `WINDOWS_TIMESTAMP_URL`, and note that non-exportable/HSM certificates need a custom `signCommand` (not the default PFX flow). |
| `latest.json ... url/signature does not match` or `verify-updater-signatures` key id mismatch | `TAURI_SIGNING_PRIVATE_KEY` does not match `plugins.updater.pubkey`, or the manifest/sig pairing is stale. Use the key matching the configured pubkey; never publish an updater feed signed by a different key. |
| `Goosh-web.zip does not contain index.html` / `unsafe or local-only path` | Build `apps/web` before packaging; do not include `.env` files or traversal/symlink paths in `apps/web/dist`. Use `python3 scripts/package-web-bundle.py`. |
| Final `Verify published release assets` fails with unexpected file | Stale extra assets exist on the GitHub Release from an earlier attempt. Delete them (or create a new tag) and re-run; the publish job refuses to leave verification red. |
| macOS unsigned local build fails at updater signing | `createUpdaterArtifacts` is `true` and `TAURI_SIGNING_PRIVATE_KEY` is unset. Use `scripts/build-desktop.sh` or pass `--config '{"bundle":{"createUpdaterArtifacts":false}}'` for local unsigned builds. |
| SmartScreen warning on a properly signed build | Expected for a new/unreputed certificate; SmartScreen reputation builds over releases. EV certificates no longer grant an instant bypass. |

## Current verification status (truthful notes)

Verified on the development host used for Phase 9d (macOS 26 arm64, no Apple
Developer ID or Windows code-signing credentials present):

- Unit/fixture tests for preflight, updater manifest/signatures, release asset
  verification, macOS code-signature/Gatekeeper/stapler verification logic,
  macOS release orchestration (PATH shims for `codesign`, `spctl`, `xcrun`,
  `security`, `notarytool`, `stapler`, `pnpm`, `ditto`), Windows Authenticode
  metadata validation, and deterministic web packaging all pass via
  `scripts/tests/release-tests.sh`.
- Shell syntax (`bash -n`), Python/Node syntax, and workflow YAML parsing pass.
- `scripts/release-preflight.sh --dry-run` passes without secrets and fails
  closed (listing missing secrets) with `--require-secrets`/`--release`.
- A local unsigned `pnpm -C apps/desktop tauri build` compiles/bundles the app
  and DMG; without `TAURI_SIGNING_PRIVATE_KEY` it fails only at the final updater
  signing step (documented above; no signed artifacts are produced).
- The updater minisign verifier was checked against real signatures generated
  by the pinned Tauri CLI in a throwaway local fixture.

**Not verified without real credentials (needs CI secrets):** actual Apple
Developer ID signing, notarization acceptance, stapling, and Gatekeeper
(`spctl`) results on a real macOS build; actual Windows Authenticode signing,
timestamping, `Get-AuthenticodeSignature` results, and SmartScreen behavior on
a real Windows build; a full tagged `release.yml` run end-to-end (including
Windows PowerShell verification on a Windows runner and the post-publish
download verification); and the published GitHub Release artifacts themselves.
No signed binaries or certificates are committed to this repository. Configure
the secrets listed above, then run a build-only dry run or a signed release to
produce and verify real signed artifacts.
