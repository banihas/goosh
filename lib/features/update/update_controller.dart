import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path/path.dart' as p;

import '../../data/data_providers.dart';
import 'apk_installer.dart';
import 'update_download.dart';
import 'update_models.dart';
import 'update_service.dart';

final updateServiceProvider = Provider<UpdateService>((ref) {
  final service = GithubUpdateService();
  ref.onDispose(service.dispose);
  return service;
});

final apkInstallerProvider = Provider<ApkInstaller>(
  (ref) => const MethodChannelApkInstaller(),
);

final updateClockProvider = Provider<UpdateClock>((ref) => DateTime.now);

enum UpdatePhase {
  idle,
  checking,
  upToDate,
  available,
  downloading,
  installing,
  needsPermission,
  readyToInstall,
  error,
}

const Object _updateUnset = Object();

class UpdateState {
  const UpdateState({
    this.phase = UpdatePhase.idle,
    this.release,
    this.latestVersion,
    this.downloadedBytes = 0,
    this.totalBytes,
    this.apkPath,
    this.message,
    this.rateLimited = false,
    this.lastCheckedAt,
    this.skippedVersion,
  });

  final UpdatePhase phase;
  final GithubRelease? release;
  final String? latestVersion;
  final int downloadedBytes;
  final int? totalBytes;
  final String? apkPath;
  final String? message;
  final bool rateLimited;
  final DateTime? lastCheckedAt;
  final String? skippedVersion;

  bool get busy =>
      phase == UpdatePhase.checking ||
      phase == UpdatePhase.downloading ||
      phase == UpdatePhase.installing;

  bool get hasRelease => release != null;

  /// Shown on launch as a small dismissible banner until dismissed for this
  /// release version.
  bool get showBanner =>
      phase == UpdatePhase.available &&
      release != null &&
      skippedVersion != release!.version;

  UpdateState copyWith({
    UpdatePhase? phase,
    Object? release = _updateUnset,
    Object? latestVersion = _updateUnset,
    int? downloadedBytes,
    Object? totalBytes = _updateUnset,
    Object? apkPath = _updateUnset,
    Object? message = _updateUnset,
    bool? rateLimited,
    Object? lastCheckedAt = _updateUnset,
    Object? skippedVersion = _updateUnset,
  }) {
    return UpdateState(
      phase: phase ?? this.phase,
      release: identical(release, _updateUnset)
          ? this.release
          : release as GithubRelease?,
      latestVersion: identical(latestVersion, _updateUnset)
          ? this.latestVersion
          : latestVersion as String?,
      downloadedBytes: downloadedBytes ?? this.downloadedBytes,
      totalBytes: identical(totalBytes, _updateUnset)
          ? this.totalBytes
          : totalBytes as int?,
      apkPath: identical(apkPath, _updateUnset)
          ? this.apkPath
          : apkPath as String?,
      message: identical(message, _updateUnset)
          ? this.message
          : message as String?,
      rateLimited: rateLimited ?? this.rateLimited,
      lastCheckedAt: identical(lastCheckedAt, _updateUnset)
          ? this.lastCheckedAt
          : lastCheckedAt as DateTime?,
      skippedVersion: identical(skippedVersion, _updateUnset)
          ? this.skippedVersion
          : skippedVersion as String?,
    );
  }
}

class UpdateController extends Notifier<UpdateState> {
  bool _initialized = false;
  bool _cancelRequested = false;

  @override
  UpdateState build() => const UpdateState();

  /// Loads persisted update preferences and runs the silent daily launch check.
  Future<void> initialize({bool force = false}) async {
    if (_initialized && !force) return;
    _initialized = true;
    final prefs = await _loadPreferences();
    state = state.copyWith(
      lastCheckedAt: prefs.lastCheckedAt,
      skippedVersion: prefs.skippedVersion,
    );
    if (prefs.isDue(_now())) {
      await checkForUpdates(silent: true);
    }
  }

  DateTime _now() => ref.read(updateClockProvider)();

  Future<UpdatePreferences> _loadPreferences() async {
    try {
      final row = await ref.read(bookRepositoryProvider).getSettings();
      return UpdatePreferences.decode(row.updateJson);
    } catch (_) {
      return UpdatePreferences.empty;
    }
  }

  Future<void> _savePreferences(UpdatePreferences prefs) async {
    try {
      await ref.read(bookRepositoryProvider).saveUpdateJson(prefs.encode());
    } catch (_) {
      // Persisting the check cadence is best-effort; the update still works.
    }
  }

  Future<void> checkForUpdates({bool silent = false}) async {
    if (state.phase == UpdatePhase.checking ||
        state.phase == UpdatePhase.downloading ||
        state.phase == UpdatePhase.installing) {
      return;
    }
    if (!silent) {
      state = state.copyWith(
        phase: UpdatePhase.checking,
        message: null,
        rateLimited: false,
      );
    }

    UpdateCheckResult result;
    try {
      result = await ref.read(updateServiceProvider).checkForUpdate();
    } catch (error) {
      result = UpdateCheckFailed('Could not check for updates: $error');
    }
    final now = _now();
    final previous = await _loadPreferences();
    final skipped = state.skippedVersion ?? previous.skippedVersion;

    switch (result) {
      case UpdateAvailable(:final release):
        final nextSkipped = skipped == release.version ? skipped : null;
        await _savePreferences(
          UpdatePreferences(lastCheckedAt: now, skippedVersion: nextSkipped),
        );
        state = state.copyWith(
          phase: UpdatePhase.available,
          release: release,
          latestVersion: release.version,
          downloadedBytes: 0,
          totalBytes: release.apkAsset?.sizeBytes,
          apkPath: null,
          message: null,
          rateLimited: false,
          lastCheckedAt: now,
          skippedVersion: nextSkipped,
        );
      case UpdateUpToDate(:final latestVersion):
        await _savePreferences(
          UpdatePreferences(lastCheckedAt: now, skippedVersion: skipped),
        );
        state = state.copyWith(
          phase: UpdatePhase.upToDate,
          release: null,
          latestVersion: latestVersion,
          downloadedBytes: 0,
          totalBytes: null,
          apkPath: null,
          message: null,
          rateLimited: false,
          lastCheckedAt: now,
        );
      case UpdateCheckFailed(:final message, :final rateLimited):
        await _savePreferences(
          UpdatePreferences(lastCheckedAt: now, skippedVersion: skipped),
        );
        if (silent) {
          state = state.copyWith(
            phase: state.release != null ? state.phase : UpdatePhase.idle,
            message: null,
            rateLimited: false,
            lastCheckedAt: now,
          );
        } else {
          state = state.copyWith(
            phase: UpdatePhase.error,
            message: message,
            rateLimited: rateLimited,
            lastCheckedAt: now,
          );
        }
    }
  }

  /// Downloads the APK with progress and opens the Android package installer.
  Future<void> downloadAndInstall() async {
    final release = state.release;
    if (release == null) return;
    if (state.phase == UpdatePhase.downloading ||
        state.phase == UpdatePhase.installing) {
      return;
    }

    final installer = ref.read(apkInstallerProvider);
    var allowed = false;
    try {
      allowed = await installer.canRequestPackageInstalls();
    } catch (_) {
      allowed = false;
    }
    if (!allowed) {
      state = state.copyWith(
        phase: UpdatePhase.needsPermission,
        downloadedBytes: 0,
        message:
            'Android needs permission to install unknown apps before Goosh '
            'can open the installer. Allow “Install unknown apps” for Goosh '
            'in Settings, then tap Download & install again.',
      );
      await openPermissionSettings();
      return;
    }

    _cancelRequested = false;
    state = state.copyWith(
      phase: UpdatePhase.downloading,
      downloadedBytes: 0,
      totalBytes: release.apkAsset?.sizeBytes,
      apkPath: null,
      message: null,
    );

    final String path;
    try {
      path = await ref
          .read(updateServiceProvider)
          .downloadApk(
            release,
            onProgress: (received, totalBytes) {
              if (state.phase != UpdatePhase.downloading) return;
              state = state.copyWith(
                downloadedBytes: received,
                totalBytes: totalBytes ?? state.totalBytes,
              );
            },
            isCancelled: () => _cancelRequested,
          );
    } on UpdateCancelledException {
      state = state.copyWith(
        phase: UpdatePhase.available,
        downloadedBytes: 0,
        message: 'Download cancelled.',
      );
      return;
    } catch (error) {
      final message = error is UpdateDownloadException
          ? error.message
          : 'Could not download the update: $error';
      state = state.copyWith(
        phase: UpdatePhase.error,
        downloadedBytes: 0,
        message: message,
      );
      return;
    }

    state = state.copyWith(
      phase: UpdatePhase.installing,
      apkPath: path,
      message: 'Opening the Android installer…',
    );
    try {
      await ref
          .read(updateServiceProvider)
          .cleanupOldDownloads(keepFileName: p.basename(path));
    } catch (_) {
      // Cleaning up older downloads is best-effort.
    }

    try {
      await installer.installApk(path);
      state = state.copyWith(
        phase: UpdatePhase.readyToInstall,
        message:
            'Confirm the update in the Android installer. Your Goosh library '
            'stays on this device.',
      );
    } catch (error) {
      final message = error is ApkInstallException
          ? error.message
          : 'Could not open the Android installer: $error';
      state = state.copyWith(phase: UpdatePhase.error, message: message);
    }
  }

  void cancelDownload() {
    if (state.phase == UpdatePhase.downloading) {
      _cancelRequested = true;
    }
  }

  Future<void> openPermissionSettings() async {
    try {
      await ref.read(apkInstallerProvider).openInstallPermissionSettings();
    } catch (error) {
      final message = error is ApkInstallException
          ? error.message
          : 'Could not open the install permission settings.';
      state = state.copyWith(message: message);
    }
  }

  Future<void> dismissBanner() async {
    final release = state.release;
    if (release == null) return;
    state = state.copyWith(skippedVersion: release.version);
    final previous = await _loadPreferences();
    await _savePreferences(
      UpdatePreferences(
        lastCheckedAt: previous.lastCheckedAt ?? state.lastCheckedAt,
        skippedVersion: release.version,
      ),
    );
  }

  Future<void> skipVersion() => dismissBanner();
}

final updateControllerProvider =
    NotifierProvider<UpdateController, UpdateState>(UpdateController.new);
