# Releasing Goosh

This is the operator guide for publishing Goosh installers and updates from
the public repository. Releases are built and published by
[`.github/workflows/release.yml`](../.github/workflows/release.yml) when a `v*`

Supported surfaces are **browser (web/PWA)** and **desktop (Tauri 2, macOS and
Windows)**. The Flutter Android sources are frozen and out of current scope: the
legacy Android job in the release workflow may still emit an artifact until a
separate archive decision, but Android is not a supported surface.
tag is pushed; no local build is required to publish.

## What the release workflow publishes

Each release attaches stable, **versionless** asset names so these URLs keep
working across releases:

| Platform | Stable asset(s) | Direct download |
| --- | --- | --- |
| macOS (Apple Silicon, macOS 13+) | `Goosh-macOS-arm64.dmg`, `Goosh-macOS-arm64.app.zip` | `https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.dmg` |
| Windows (x64) | `Goosh-Windows-x64.msi`, `Goosh-Windows-x64-setup.exe` | `https://github.com/banihas/goosh/releases/latest/download/Goosh-Windows-x64.msi` |
| Android (frozen legacy, not supported) | `Goosh-Android.apk` | `https://github.com/banihas/goosh/releases/latest/download/Goosh-Android.apk` |
| Web / self-host | `Goosh-web.zip` (contents of `apps/web/dist`) | `https://github.com/banihas/goosh/releases/latest/download/Goosh-web.zip` |
| Desktop updater bundle | `Goosh-macOS-arm64.app.tar.gz` (+ `.sig`) | `https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.app.tar.gz` |
| Desktop updater signatures | `Goosh-Windows-x64-setup.exe.sig` (a `.nsis.zip`/`.msi` variant is also published if Tauri emits it) | `https://github.com/banihas/goosh/releases/latest/download/Goosh-Windows-x64-setup.exe.sig` |
| Updater feed | `latest.json` (Tauri v2 static manifest) | `https://github.com/banihas/goosh/releases/latest/download/latest.json` |
| Checksums | `SHA256SUMS.txt` (includes `latest.json`) | `https://github.com/banihas/goosh/releases/latest/download/SHA256SUMS.txt` |

Replace `latest` with the tag (for example
`releases/download/v0.1.0/Goosh-macOS-arm64.dmg`) to pin a specific release.

The workflow builds:

- **macOS arm64** (`macos-latest`, Apple Silicon): `pnpm -C apps/desktop tauri build`
  produces the `.app`, `.dmg`, and with `bundle.createUpdaterArtifacts: true`
  the updater bundle `target/release/bundle/macos/Goosh.app.tar.gz` plus
  `Goosh.app.tar.gz.sig`. The workflow also zips the `.app` for
  `Goosh-macOS-arm64.app.zip`.
- **Windows x64** (`windows-latest`): the same Tauri build produces the WiX
  `.msi` and NSIS `-setup.exe` installers plus updater artifacts/signatures in
  `target/release/bundle/{msi,nsis}`. With the boolean
  `createUpdaterArtifacts: true`, Tauri v2 signs the raw NSIS installer
  (`*-setup.exe.sig`) and MSI (`*.msi.sig`); if a bundler version emits the
  v1-compatible `.nsis.zip`/`.msi.zip` updater bundles instead, the workflow
  collects those too and points `latest.json` at whichever bundle has a
  signature. The Windows updater extraction accepts raw `.exe`/`.msi` or the
  `.zip` forms.
- **Android (frozen legacy, not supported)** (`ubuntu-latest`, Flutter 3.50.1,
  JDK 17): the release workflow retains the existing `flutter build apk
  --release` job while the Flutter sources stay frozen in the repository.
  Signing comes from `android/key.properties` when the Android secrets are
  configured; otherwise Gradle's debug signing fallback keeps the APK
  installable. This artifact is not a supported surface.
- **Web** (`ubuntu-latest`): `pnpm -C apps/web build` packages `apps/web/dist`
  as a zip for self-hosting. No hosted Supabase URL/key or
  `VITE_GOOSH_HOSTED`/`VITE_GOOSH_ASK_ENABLED` flags are set in the release
  workflow, so downloadable test builds stay local-first with no hosted
  backend configuration baked in.

A final `publish` job downloads all build artifacts, renames them to the stable
asset names above, generates `latest.json` and `SHA256SUMS.txt`, and creates or
updates the GitHub Release using the built-in `GITHUB_TOKEN` (`contents: write`
only on that job, not on build jobs). Release notes are extracted from the
matching `CHANGELOG.md` section; if no section exists, the job falls back to
`gh api .../releases/generate-notes`. The publish job explicitly marks the
release as latest and `prerelease=false` (via `gh release ... --latest` and a
`PATCH` to the Releases API) so
`https://github.com/banihas/goosh/releases/latest/download/latest.json` always
resolves. Re-running a release replaces existing assets with
`gh release upload --clobber` and updates the release notes cleanly.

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
  "pub_date": "2026-12-22T00:00:00Z",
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

The URL in each platform entry points at the exact file whose `.sig` content
is used for `signature`. `latest.json` is uploaded as a release asset and
included in `SHA256SUMS.txt`. `notes` is the plain changelog extraction (the
same text used for release notes, before the Downloads/signing-status
appendix).

### Updater signing key

Generate the minisign keypair once with the Tauri CLI (a password is optional
and omitted here for simplicity):

```sh
pnpm -C apps/desktop tauri signer generate --ci \
  -w ~/.tauri/goosh-updater.key
```

The command writes `goosh-updater.key` (private, keep secret and back it up)
and `goosh-updater.key.pub` (public). Put the contents of the `.pub` file in
`apps/desktop/src-tauri/tauri.conf.json` as `plugins.updater.pubkey`. Configure
these repository secrets:

| Secret | Purpose |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | Contents of the minisign private key file (or a path to it) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Optional; only needed if the key has a password (omit/empty for a password-less key) |

The macOS and Windows build steps receive both as environment variables. If
the private key is lost, you cannot publish update signatures trusted by
existing installs; rotating the key requires shipping a new `pubkey` in a
manually installed build (and existing installs lose in-app update
verification until reinstalled). Never commit either key file or password;
`scripts/secret-scan.sh` must pass before tagging.

### macOS unsigned-build caveat

Tauri's updater minisign signature is mandatory for update integrity and is
unrelated to Apple Developer ID code signing/notarization. Unsigned or
unnotarized test builds can still check, download, and install updates in
place (the Tauri updater verifies the update archive's minisign signature
before installing), but macOS Gatekeeper may still warn when launching an
unsigned/unnotarized app or an app replaced by an update; users accept
**System Settings → Privacy & Security → Open Anyway** (or control-click
`Goosh.app` → **Open**) if prompted. Configuring the Apple Developer ID +
notarization secrets below produces a signed, notarized app with no such
warning.

### Android signing and in-place updates (frozen legacy)

Android requires every update APK to be signed with the same key as the
installed app. Use one stable **preview/release test keystore** for all
published test APKs — this is a repository test/release signing key, **not**
Play App Signing. Generate it once and back it up safely:

```sh
keytool -genkeypair -v -keystore goosh-preview-release.jks -alias goosh \
  -keyalg RSA -keysize 2048 -validity 10000
base64 -i goosh-preview-release.jks | pbcopy
```

Configure these repository secrets:

| Secret | Purpose |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64-encoded `.jks` preview/release test keystore |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Key alias (for example `goosh`) |
| `ANDROID_KEY_PASSWORD` | Key password |

When `ANDROID_KEYSTORE_BASE64` is present, the workflow decodes it to a
temporary `android/upload-keystore.jks` and writes a temporary
`android/key.properties` with the store and key credentials. Both paths are
ignored by Git (`android/.gitignore`) and removed by an `always()` cleanup step.
[`android/app/build.gradle.kts`](../android/app/build.gradle.kts) loads
`android/key.properties` when present and uses that release signing config;
when absent it falls back to Android's debug signing config so
`flutter build apk --release` still produces an installable APK. The release
notes label a debug-signed APK as a **preview / unsigned build**.

**v0.1.0 one-time reinstall caveat:** the v0.1.0 APK was published before the
stable keystore existed and was signed with an ephemeral CI debug key.
Testers who installed v0.1.0 cannot install a newer APK over it; they must
uninstall or install one new `Goosh-Android.apk` manually once. Every release
from that point on is signed with the same repository preview/release test
keystore and updates in place, both from the in-app updater and `adb install
-r`.

Never commit `android/key.properties`, keystores, `.p12`/`.pfx` files, or the
corresponding passwords. `scripts/secret-scan.sh` checks the tracked tree and
must pass before tagging.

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
- [`scripts/install-android.sh`](../scripts/install-android.sh) downloads
  `Goosh-Android.apk`, verifies SHA-256, and runs `adb install -r`.

```sh
# macOS
curl -fsSL https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-macos.sh | bash
# Windows PowerShell
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-windows.ps1 | iex"
# Android over USB
curl -fsSL https://raw.githubusercontent.com/banihas/goosh/main/scripts/install-android.sh | bash
# Or direct APK + adb
curl -LO https://github.com/banihas/goosh/releases/latest/download/Goosh-Android.apk
adb install -r Goosh-Android.apk
```

Documentation includes the usual safety note: review scripts before piping
them to a shell.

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
| `pubspec.yaml` | `version: X.Y.Z+N` |
| `lib/config/app_info.dart` | `kAppVersion`, `kAppBuildNumber` (tests derive displayed version expectations from it) |

**Android mapping:** Flutter's `pubspec.yaml` uses `versionName+versionCode`.
Goosh maps app version `X.Y.Z` to `version: X.Y.Z+N`, where `X.Y.Z` becomes
Android `versionName` and the build number `N` becomes `versionCode`. For
`0.1.0`, `version: 0.1.0+1` yields `versionName=0.1.0`, `versionCode=1`. Each
new release must increment `N` monotonically (for example `0.1.0+1` →
`0.1.1+2`) so Android accepts the APK as an update. The app's Android
`applicationId` and Dart package name stay `com.pagevoice.pagevoice` /
`pagevoice` for install compatibility (see
[Technical identity](../README.md#technical-identity)).

The publish job verifies that the tag `vX.Y.Z` matches every manifest version
above, including `lib/config/app_info.dart`, and that `kAppBuildNumber`
matches the `+N` build number in `pubspec.yaml`; it fails before publishing on
a mismatch.

## Operator release procedure

Run these steps from an up-to-date `main` checkout with push access to the
repository. The routine for frequent releases is:

1. **Start from an up-to-date `main`.**

   ```sh
   git checkout main
   git pull --ff-only
   ```

2. **Prepare the changelog and bump every version surface.** Add the release
   notes under `## [Unreleased]`, then run:

   ```sh
   scripts/release.sh X.Y.Z --dry-run   # review the planned changes
   scripts/release.sh X.Y.Z             # writes all version surfaces + moves Unreleased notes
   ```

   The helper updates `apps/web/package.json`, `apps/desktop/package.json`,
   `Cargo.toml`, `apps/desktop/src-tauri/Cargo.toml`, `Cargo.lock`,
   `apps/desktop/src-tauri/tauri.conf.json`, `pubspec.yaml` (incrementing the
   build number `N`), and `lib/config/app_info.dart`. It moves the existing
   `[Unreleased]` notes under a new `## [X.Y.Z] - YYYY-MM-DD` heading, leaving
   `[Unreleased]` empty at the top; an existing matching version section is
   left unchanged. It fails when the resulting version section would be empty.
   It never pushes or tags unless you pass `--apply` (which commits the bumped
   files and creates the local annotated tag `vX.Y.Z`). Without `--apply`, it
   prints the git commit/tag/push commands.

3. **Review `CHANGELOG.md`.** Keep Keep-a-Changelog headings (`Added`,
   `Changed`, `Fixed`, `Security`). The publish job takes release notes and
   `latest.json` `notes` from the `## [X.Y.Z]` section.

4. **Run the local checks** that cover the change:

   ```sh
   pnpm install --frozen-lockfile
   pnpm -C apps/web typecheck
   pnpm -C apps/web test
   pnpm -C apps/web build
   cargo fmt --all --check
   cargo clippy --workspace --all-targets -- -D warnings
   cargo test --workspace
   flutter analyze
   flutter test
   flutter build apk --release
   scripts/secret-scan.sh
   ```

5. **Commit and tag.**

   ```sh
   git add -A
   git commit -m "Release Goosh vX.Y.Z"
   git tag -a "vX.Y.Z" -m "Goosh vX.Y.Z"
   ```

   (Or run `scripts/release.sh X.Y.Z --apply` before pushing.)

6. **Push the commit and tag** (the tag push is what triggers the release):

   ```sh
   git push origin main
   git push origin "vX.Y.Z"
   ```

7. **Watch the workflow.**

   ```sh
   gh run list --workflow=release.yml
   gh run watch
   ```

   To do a build-only dry run without publishing (for example from `main`),
   dispatch the workflow with `publish=false`:

   ```sh
   gh workflow run release.yml --ref main -f publish=false
   ```

   `workflow_dispatch` with `publish=true` only publishes when dispatched from
   a `v*` tag ref.

8. **Verify the release.**

   ```sh
   gh release view "vX.Y.Z"
   gh release download "vX.Y.Z" --pattern SHA256SUMS.txt --dir /tmp/goosh-release
   shasum -a 256 -c /tmp/goosh-release/SHA256SUMS.txt
   curl -fsSL https://github.com/banihas/goosh/releases/latest/download/latest.json | jq .
   ```

   Check the release page lists `Goosh-macOS-arm64.dmg`,
   `Goosh-macOS-arm64.app.zip`, `Goosh-Windows-x64.msi`,
   `Goosh-Windows-x64-setup.exe`, `Goosh-Android.apk`, `Goosh-web.zip`,
   `Goosh-macOS-arm64.app.tar.gz` (+ `.sig`), the Windows updater `.sig`
   (and any `.nsis.zip`/`.msi` variant), `latest.json`, and `SHA256SUMS.txt`.
   Confirm the release is **not** marked prerelease, that
   `releases/latest/download/Goosh-macOS-arm64.dmg` resolves, and that
   `latest.json` has `darwin-aarch64` and `windows-x86_64` entries whose URLs
   point at the signed assets. Download and smoke-test at least one asset per
   platform available to you, and verify `apksigner verify --print-certs` on
   `Goosh-Android.apk` matches the preview/release test keystore certificate.

   Users on existing installs then receive the release in-app (desktop
   Settings → About → Updates; Android Settings → Updates or the launch
   banner) or by re-running the terminal install scripts.

9. **Re-running a failed release.** Fix the issue, then re-run the failed jobs
   in the Actions UI or push a new tag. The publish job edits the existing
   release notes and uploads assets with `--clobber`, so duplicate assets do not
   fail the run. To rebuild from scratch for the same tag, re-run the workflow
   on that tag ref.

## Optional signing and notarization secrets

Unsigned builds always succeed when these secrets are absent; the release notes
include the appropriate unsigned/preview warning. Add secrets in
**Settings → Secrets and variables → Actions**; never commit keys, keystores,
certificates, or passwords.

### macOS (Apple Developer ID + notarization)

Create a Developer ID Application certificate and export it as a password
protected `.p12`, then base64-encode it:

```sh
base64 -i DeveloperIDApplication.p12 | pbcopy
```

Configure these repository secrets:

| Secret | Purpose |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64-encoded `.p12` signing certificate |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the `.p12` |
| `APPLE_SIGNING_IDENTITY` | Common name of the Developer ID Application identity |
| `APPLE_ID` | Apple ID email used for notarization |
| `APPLE_PASSWORD` | Apple ID app-specific password |
| `APPLE_TEAM_ID` | Apple Developer Team ID |

When `APPLE_CERTIFICATE` is present, the workflow runs the signed Tauri build
step with all six values in the environment; Tauri imports the certificate into
a temporary keychain, signs the app, and notarizes it when `APPLE_ID`,
`APPLE_PASSWORD`, and `APPLE_TEAM_ID` are set. Without `APPLE_CERTIFICATE`, the
unsigned build step runs instead.

### Windows (Authenticode)

Export your code-signing certificate (including its private key) as a `.pfx`,
then base64-encode it. Configure:

| Secret | Purpose |
| --- | --- |
| `WINDOWS_CERTIFICATE` | Base64-encoded `.pfx` code-signing certificate |
| `WINDOWS_CERTIFICATE_PASSWORD` | Password for the `.pfx` |
| `WINDOWS_TIMESTAMP_URL` | Optional RFC 3161 timestamp URL (defaults to `http://timestamp.digicert.com`) |

When `WINDOWS_CERTIFICATE` is present, the workflow imports the `.pfx` into the
runner's `Cert:\CurrentUser\My` store, reads its thumbprint, and passes a
Tauri `--config` override setting `bundle.windows.certificateThumbprint`,
`digestAlgorithm: "sha256"`, and `timestampUrl` so `signtool` signs the app and
installers. Without the secret, the unsigned build runs. Unsigned Windows
downloads may show SmartScreen; users choose **More info → Run anyway**.

### Desktop updater signing

See [Updater signing key](#updater-signing-key) above for
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. The
release workflow requires the updater signing secrets because published
updates must be signed. The standalone Desktop build workflow uses them when
present and otherwise passes a `--config` override disabling
`bundle.createUpdaterArtifacts`, so fork pull requests still build unsigned
bundles without updater artifacts.

### Android (preview/release test keystore)

See [Android signing and in-place updates](#android-signing-and-in-place-updates)
above for `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`, plus the v0.1.0 one-time
reinstall caveat.
