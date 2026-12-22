import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/update/apk_installer.dart';
import 'package:pagevoice/features/update/update_controller.dart';
import 'package:pagevoice/features/update/update_download.dart';
import 'package:pagevoice/features/update/update_models.dart';

import 'support/fake_update.dart';
import 'support/test_harness.dart';

GithubRelease _release() {
  return GithubRelease.tryParse(<String, Object?>{
    'tag_name': 'v0.2.0',
    'name': 'Goosh v0.2.0',
    'body': 'Release notes.',
    'draft': false,
    'prerelease': false,
    'published_at': '2026-12-22T12:00:00Z',
    'html_url': 'https://github.com/banihas/goosh/releases/tag/v0.2.0',
    'assets': <Map<String, Object?>>[
      <String, Object?>{
        'name': 'Goosh-Android.apk',
        'size': 2048,
        'browser_download_url': 'https://github.com/banihas/goosh/releases/download/v0.2.0/Goosh-Android.apk',
      },
    ],
  })!;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late FakeUpdateService service;
  late StubApkInstaller installer;
  final harnesses = <TestHarness>[];
  final containers = <ProviderContainer>[];
  var now = DateTime.utc(2026, 12, 22, 12);

  setUp(() async {
    now = DateTime.utc(2026, 12, 22, 12);
    service = FakeUpdateService();
    installer = StubApkInstaller();
  });

  tearDown(() async {
    for (final container in containers.reversed) {
      container.dispose();
    }
    containers.clear();
    for (final harness in harnesses.reversed) {
      await harness.dispose();
    }
    harnesses.clear();
  });

  Future<TestHarness> createHarness() async {
    final harness = await TestHarness.create(
      updateService: service,
      apkInstaller: installer,
    );
    harnesses.add(harness);
    return harness;
  }

  ProviderContainer createContainer(TestHarness harness) {
    final container = ProviderContainer(
      overrides: harness.overrides(
        extra: [updateClockProvider.overrideWithValue(() => now)],
      ),
    );
    containers.add(container);
    return container;
  }

  test('silent daily check runs once, persists cadence, and respects skipped version', () async {
    service.result = UpdateAvailable(_release());
    final harness = await createHarness();
    var container = createContainer(harness);
    var controller = container.read(updateControllerProvider.notifier);
    await controller.initialize();
    expect(service.checkCalls, 1);
    var state = container.read(updateControllerProvider);
    expect(state.phase, UpdatePhase.available);
    expect(state.release?.version, '0.2.0');
    expect(state.showBanner, isTrue);
    final prefs = UpdatePreferences.decode(
      (await harnesses.last.repository.getSettings()).updateJson,
    );
    expect(prefs.lastCheckedAt, now);
    expect(prefs.skippedVersion, isNull);

    await controller.dismissBanner();
    state = container.read(updateControllerProvider);
    expect(state.skippedVersion, '0.2.0');
    expect(state.showBanner, isFalse);
    expect(
      UpdatePreferences.decode(
        (await harnesses.last.repository.getSettings()).updateJson,
      ).skippedVersion,
      '0.2.0',
    );

    // A relaunch within 24h does not hit GitHub again and restores the skip.
    service.checkCalls = 0;
    container = createContainer(harness);
    controller = container.read(updateControllerProvider.notifier);
    await controller.initialize();
    expect(service.checkCalls, 0);
    state = container.read(updateControllerProvider);
    expect(state.skippedVersion, '0.2.0');

    // After 24h the silent check runs and a newer version clears the skip.
    now = now.add(const Duration(hours: 24));
    service.result = UpdateAvailable(
      GithubRelease.tryParse(<String, Object?>{
        'tag_name': 'v0.3.0',
        'body': 'Newer release.',
        'assets': <Map<String, Object?>>[],
      })!,
    );
    await controller.initialize(force: true);
    expect(service.checkCalls, 1);
    state = container.read(updateControllerProvider);
    expect(state.release?.version, '0.3.0');
    expect(state.skippedVersion, isNull);
    expect(state.showBanner, isTrue);
  });

  test(
    'silent failures are quiet; manual checks report rate limits and errors',
    () async {
      service.result = const UpdateCheckFailed(
        'GitHub rate limit reached.',
        rateLimited: true,
      );
      final container = createContainer(await createHarness());
      final controller = container.read(updateControllerProvider.notifier);
      await controller.initialize();
      var state = container.read(updateControllerProvider);
      expect(state.phase, UpdatePhase.idle);
      expect(state.message, isNull);

      await controller.checkForUpdates();
      state = container.read(updateControllerProvider);
      expect(state.phase, UpdatePhase.error);
      expect(state.rateLimited, isTrue);
      expect(state.message, contains('rate limit'));

      service.result = const UpdateUpToDate(
        currentVersion: '0.1.0',
        latestVersion: '0.1.0',
      );
      await controller.checkForUpdates();
      state = container.read(updateControllerProvider);
      expect(state.phase, UpdatePhase.upToDate);
      expect(state.latestVersion, '0.1.0');
      expect(state.message, isNull);
    },
  );

  test(
    'downloads with progress, installs, calls cleanup, then reports ready',
    () async {
      service.result = UpdateAvailable(_release());
      final started = Completer<void>();
      final finish = Completer<String>();
      service.downloadHandler = (release, onProgress, isCancelled) async {
        onProgress(1024, 2048);
        started.complete();
        return finish.future;
      };
      final container = createContainer(await createHarness());
      final controller = container.read(updateControllerProvider.notifier);
      await controller.initialize();

      final future = controller.downloadAndInstall();
      await started.future;
      var state = container.read(updateControllerProvider);
      expect(state.phase, UpdatePhase.downloading);
      expect(state.downloadedBytes, 1024);
      expect(state.totalBytes, 2048);

      finish.complete('/cache/goosh-updates/Goosh-Android-0.2.0.apk');
      await future;
      state = container.read(updateControllerProvider);
      expect(state.phase, UpdatePhase.readyToInstall);
      expect(installer.installedPaths, [
        '/cache/goosh-updates/Goosh-Android-0.2.0.apk',
      ]);
      expect(service.cleanupKeepNames, ['Goosh-Android-0.2.0.apk']);
      expect(state.message, contains('Confirm the update'));
    },
  );

  test('requests unknown-sources permission before downloading', () async {
    service.result = UpdateAvailable(_release());
    installer.allowed = false;
    var downloadCalls = 0;
    service.downloadHandler = (release, onProgress, isCancelled) async {
      downloadCalls++;
      return '/cache/Goosh-Android-0.2.0.apk';
    };
    final container = createContainer(await createHarness());
    final controller = container.read(updateControllerProvider.notifier);
    await controller.initialize();

    await controller.downloadAndInstall();
    var state = container.read(updateControllerProvider);
    expect(state.phase, UpdatePhase.needsPermission);
    expect(installer.permissionSettingsOpened, 1);
    expect(downloadCalls, 0);
    expect(state.message, contains('Install unknown apps'));

    // After granting the permission, retry downloads and installs.
    installer.allowed = true;
    await controller.downloadAndInstall();
    state = container.read(updateControllerProvider);
    expect(state.phase, UpdatePhase.readyToInstall);
    expect(downloadCalls, 1);
    expect(installer.installedPaths, hasLength(1));
  });

  test(
    'cancels an in-flight download and returns to the available state',
    () async {
      service.result = UpdateAvailable(_release());
      final started = Completer<void>();
      service.downloadHandler = (release, onProgress, isCancelled) async {
        onProgress(256, 2048);
        started.complete();
        while (!isCancelled()) {
          await Future<void>.delayed(const Duration(milliseconds: 1));
        }
        throw const UpdateCancelledException();
      };
      final container = createContainer(await createHarness());
      final controller = container.read(updateControllerProvider.notifier);
      await controller.initialize();

      final future = controller.downloadAndInstall();
      await started.future;
      controller.cancelDownload();
      await future;
      final state = container.read(updateControllerProvider);
      expect(state.phase, UpdatePhase.available);
      expect(state.downloadedBytes, 0);
      expect(state.message, 'Download cancelled.');
      expect(installer.installedPaths, isEmpty);
    },
  );

  test('surfaces download and installer errors and allows retry', () async {
    service.result = UpdateAvailable(_release());
    var attempt = 0;
    service.downloadHandler = (release, onProgress, isCancelled) async {
      attempt++;
      if (attempt == 1) {
        throw const UpdateDownloadException('network dropped');
      }
      return '/cache/Goosh-Android-0.2.0.apk';
    };
    installer.installError = const ApkInstallException('installer unavailable');
    final container = createContainer(await createHarness());
    final controller = container.read(updateControllerProvider.notifier);
    await controller.initialize();

    await controller.downloadAndInstall();
    var state = container.read(updateControllerProvider);
    expect(state.phase, UpdatePhase.error);
    expect(state.message, 'network dropped');
    expect(state.release?.version, '0.2.0');

    await controller.downloadAndInstall();
    state = container.read(updateControllerProvider);
    expect(state.phase, UpdatePhase.error);
    expect(state.message, 'installer unavailable');
    expect(attempt, 2);

    installer.installError = null;
    await controller.downloadAndInstall();
    state = container.read(updateControllerProvider);
    expect(state.phase, UpdatePhase.readyToInstall);
    expect(attempt, 3);
  });

  test(
    'permission settings failures are shown without blocking retry',
    () async {
      service.result = UpdateAvailable(_release());
      installer.allowed = false;
      installer.permissionSettingsError = const ApkInstallException(
        'settings screen missing',
      );
      final container = createContainer(await createHarness());
      final controller = container.read(updateControllerProvider.notifier);
      await controller.initialize();
      await controller.downloadAndInstall();
      final state = container.read(updateControllerProvider);
      expect(state.phase, UpdatePhase.needsPermission);
      expect(state.message, 'settings screen missing');
    },
  );
}
