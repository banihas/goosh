# Releasing Goosh

This is the operator guide for publishing Goosh installers from the public
repository. Releases are built and published by
[`.github/workflows/release.yml`](../.github/workflows/release.yml) when a `v*`
tag is pushed; no local build is required to publish.

## What the release workflow publishes

Each release attaches stable, **versionless** asset names so these URLs keep
working across releases:

| Platform | Stable asset(s) | Direct download |
| --- | --- | --- |
| macOS (Apple Silicon, macOS 13+) | `Goosh-macOS-arm64.dmg`, `Goosh-macOS-arm64.app.zip` | `https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.dmg` |
| Windows (x64) | `Goosh-Windows-x64.msi`, `Goosh-Windows-x64-setup.exe` | `https://github.com/banihas/goosh/releases/latest/download/Goosh-Windows-x64.msi` |
| Android | `Goosh-Android.apk` | `https://github.com/banihas/goosh/releases/latest/download/Goosh-Android.apk` |
| Web / self-host | `Goosh-web.zip` (contents of `apps/web/dist`) | `https://github.com/banihas/goosh/releases/latest/download/Goosh-web.zip` |
| Checksums | `SHA256SUMS.txt` | `https://github.com/banihas/goosh/releases/latest/download/SHA256SUMS.txt` |

Replace `latest` with the tag (for example
`releases/download/v0.1.0/Goosh-macOS-arm64.dmg`) to pin a specific release.

The workflow builds:

- **macOS arm64** (`macos-latest`, Apple Silicon): `pnpm -C apps/desktop tauri build`
  produces the `.app` and `.dmg`; the workflow also zips the `.app`.
- **Windows x64** (`windows-latest`): the same Tauri build produces the WiX
  `.msi` and NSIS `-setup.exe` installers.
- **Android** (`ubuntu-latest`, Flutter 3.50.1, JDK 17): `flutter build apk --release`
  produces `build/app/outputs/flutter-apk/app-release.apk`. Signing comes from
  `android/key.properties` when secrets are configured; otherwise Gradle's debug
  signing fallback keeps the APK installable and the release notes label it as
  a preview/unsigned build.
- **Web** (`ubuntu-latest`): `pnpm -C apps/web build` packages `apps/web/dist`
  as a zip for self-hosting.

A final `publish` job downloads all build artifacts, renames them to the stable
asset names above, generates `SHA256SUMS.txt`, and creates or updates the
GitHub Release using the built-in `GITHUB_TOKEN` (`contents: write` only on that
job, not on build jobs). Release notes are extracted from the matching
`CHANGELOG.md` section; if no section exists, the job falls back to
`gh api .../releases/generate-notes`. Re-running a release replaces existing
assets with `gh release upload --clobber` and updates the release notes cleanly.

## Versioning

Keep one version (`MAJOR.MINOR.PATCH`) across every surface:

| File | Field / value |
| --- | --- |
| `apps/web/package.json` | `"version"` |
| `apps/desktop/package.json` | `"version"` |
| `Cargo.toml` | `[workspace.package] version` (inherited by `crates/goosh-core`) |
| `apps/desktop/src-tauri/Cargo.toml` | `[package] version` |
| `apps/desktop/src-tauri/tauri.conf.json` | `"version"` |
| `pubspec.yaml` | `version: X.Y.Z+N` |
| `lib/config/app_info.dart` | `kAppVersion`, `kAppBuildNumber` |
| `apps/web/src/pages/SettingsPage.tsx` | Version tag in Settings → About |

**Android mapping:** Flutter's `pubspec.yaml` uses `versionName+versionCode`.
Goosh maps app version `X.Y.Z` to `version: X.Y.Z+N`, where `X.Y.Z` becomes
Android `versionName` and the build number `N` becomes `versionCode`. For this
release, `version: 0.1.0+1` yields `versionName=0.1.0`, `versionCode=1`. The
app's Android `applicationId` and Dart package name stay
`com.pagevoice.pagevoice` / `pagevoice` for install compatibility (see
[Technical identity](../README.md#technical-identity)).

The publish job verifies that the tag `vX.Y.Z` matches all manifest versions
above and fails before publishing on a mismatch. Also keep the display version
assertion in `test/p2_settings_ui_test.dart` aligned when bumping the version.

## Operator release procedure

Run these steps from a clean `main` checkout with push access to the repository.

1. **Start from an up-to-date branch.**

   ```sh
   git checkout main
   git pull --ff-only
   ```

2. **Bump every version location** listed in [Versioning](#versioning) to the
   new `X.Y.Z`. For the Android build number `N`, increment it when updating an
   already published release (for example `0.1.0+1` → `0.1.1+2`). Refresh the
   lockfile after changing Cargo versions:

   ```sh
   cargo check --workspace
   ```

3. **Update `CHANGELOG.md`.** Move items from `[Unreleased]` into a new
   `## [X.Y.Z] - YYYY-MM-DD` section using Keep a Changelog headings (`Added`,
   `Changed`, `Fixed`, `Security`). The publish job takes release notes from
   this section.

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
   ```

   Check the release page lists `Goosh-macOS-arm64.dmg`,
   `Goosh-macOS-arm64.app.zip`, `Goosh-Windows-x64.msi`,
   `Goosh-Windows-x64-setup.exe`, `Goosh-Android.apk`, `Goosh-web.zip`, and
   `SHA256SUMS.txt`. Confirm
   `https://github.com/banihas/goosh/releases/latest/download/Goosh-macOS-arm64.dmg`
   resolves. Download and smoke-test at least one asset per platform available
   to you.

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

### Android (release keystore)

Generate a release keystore once and keep it backed up safely — losing it
prevents signing updates that install over existing Goosh installs:

```sh
keytool -genkeypair -v -keystore goosh-release.jks -alias goosh \
  -keyalg RSA -keysize 2048 -validity 10000
base64 -i goosh-release.jks | pbcopy
```

Configure these repository secrets:

| Secret | Purpose |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64-encoded `.jks` release keystore |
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

Never commit `android/key.properties`, keystores, `.p12`/`.pfx` files, or the
corresponding passwords. `scripts/secret-scan.sh` checks the tracked tree and
must pass before tagging.
