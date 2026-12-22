import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/config/app_info.dart';
import 'package:pagevoice/features/update/update_download.dart';
import 'package:pagevoice/features/update/update_models.dart';

import 'support/fake_update.dart';
import 'support/test_harness.dart';

GithubRelease _release() {
  return GithubRelease.tryParse(<String, Object?>{
    'tag_name': 'v0.2.0',
    'name': 'Goosh v0.2.0',
    'body': 'Faster downloads and fixes.',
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

Future<void> _tapVisible(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  late TestHarness harness;
  late FakeUpdateService service;
  late StubApkInstaller installer;

  setUp(() async {
    service = FakeUpdateService();
    installer = StubApkInstaller();
    harness = await TestHarness.create(
      updateService: service,
      apkInstaller: installer,
    );
  });
  tearDown(() async {
    await harness.dispose();
  });

  Future<void> pumpSettings(WidgetTester tester) async {
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/settings',
      size: const Size(900, 1600),
      platform: TargetPlatform.android,
    );
    await tester.pumpAndSettle();
  }

  testWidgets(
    'Updater settings shows available release, progress, and opens the installer',
    (tester) async {
      await pumpSettings(tester);
      expect(find.byKey(const Key('update-current-version')), findsOneWidget);
      expect(
        find.textContaining('Current version: $kAppVersion'),
        findsOneWidget,
      );

      // The silent launch check ran first; make the manual check report v0.2.0.
      service.result = UpdateAvailable(_release());
      await _tapVisible(tester, find.byKey(const Key('update-check-button')));

      expect(find.byKey(const Key('update-available-title')), findsOneWidget);
      expect(
        tester
            .widget<Text>(find.byKey(const Key('update-available-title')))
            .data,
        'Update available: version 0.2.0',
      );
      expect(find.byKey(const Key('update-release-notes')), findsOneWidget);
      expect(
        find.textContaining('Faster downloads and fixes.'),
        findsOneWidget,
      );
      expect(find.textContaining('APK size: 2.0 KB'), findsOneWidget);

      final started = Completer<void>();
      final finish = Completer<String>();
      service.downloadHandler = (release, onProgress, isCancelled) async {
        onProgress(1024, 2048);
        started.complete();
        return finish.future;
      };
      await tester.ensureVisible(
        find.byKey(const Key('update-download-button')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('update-download-button')));
      await started.future;
      await tester.pump();

      expect(find.byKey(const Key('update-progress')), findsOneWidget);
      expect(find.byKey(const Key('update-progress-text')), findsOneWidget);
      expect(find.textContaining('50%'), findsOneWidget);
      expect(find.byKey(const Key('update-cancel-button')), findsOneWidget);

      finish.complete('/cache/goosh-updates/Goosh-Android-0.2.0.apk');
      await tester.pumpAndSettle();

      expect(installer.installedPaths, [
        '/cache/goosh-updates/Goosh-Android-0.2.0.apk',
      ]);
      expect(find.byKey(const Key('update-status')), findsOneWidget);
      expect(find.textContaining('Confirm the update'), findsOneWidget);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('missing install permission explains and opens settings', (
    tester,
  ) async {
    await pumpSettings(tester);
    service.result = UpdateAvailable(_release());
    installer.allowed = false;
    var downloadCalls = 0;
    service.downloadHandler = (release, onProgress, isCancelled) async {
      downloadCalls++;
      return '/cache/goosh-updates/Goosh-Android-0.2.0.apk';
    };

    await _tapVisible(tester, find.byKey(const Key('update-check-button')));
    await _tapVisible(tester, find.byKey(const Key('update-download-button')));

    expect(find.byKey(const Key('update-permission-button')), findsOneWidget);
    expect(find.textContaining('Install unknown apps'), findsOneWidget);
    expect(installer.permissionSettingsOpened, 1);
    expect(downloadCalls, 0);

    installer.allowed = true;
    await _tapVisible(
      tester,
      find.byKey(const Key('update-permission-button')),
    );
    expect(installer.permissionSettingsOpened, 2);
    await _tapVisible(tester, find.byKey(const Key('update-download-button')));
    expect(downloadCalls, 1);
    expect(installer.installedPaths, hasLength(1));
    await unmountPageVoiceApp(tester);
  });

  testWidgets('cancel download, error, and retry states', (tester) async {
    await pumpSettings(tester);
    service.result = UpdateAvailable(_release());
    await _tapVisible(tester, find.byKey(const Key('update-check-button')));

    var attempt = 0;
    final started = Completer<void>();
    service.downloadHandler = (release, onProgress, isCancelled) async {
      attempt++;
      if (attempt == 1) {
        started.complete();
        while (!isCancelled()) {
          await Future<void>.delayed(const Duration(milliseconds: 2));
        }
        throw const UpdateCancelledException();
      }
      if (attempt == 2) {
        throw const UpdateDownloadException('network dropped');
      }
      return '/cache/goosh-updates/Goosh-Android-0.2.0.apk';
    };

    await tester.ensureVisible(find.byKey(const Key('update-download-button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('update-download-button')));
    await started.future;
    await tester.pump();
    expect(find.byKey(const Key('update-cancel-button')), findsOneWidget);
    await tester.tap(find.byKey(const Key('update-cancel-button')));
    await tester.pumpAndSettle();
    expect(find.text('Download cancelled.'), findsOneWidget);
    expect(find.byKey(const Key('update-download-button')), findsOneWidget);

    await _tapVisible(tester, find.byKey(const Key('update-download-button')));
    expect(find.byKey(const Key('update-error')), findsOneWidget);
    expect(find.textContaining('network dropped'), findsOneWidget);
    expect(find.byKey(const Key('update-manual-link')), findsOneWidget);

    await _tapVisible(tester, find.byKey(const Key('update-download-button')));
    expect(find.textContaining('Confirm the update'), findsOneWidget);
    expect(installer.installedPaths, hasLength(1));
    await unmountPageVoiceApp(tester);
  });

  testWidgets('up-to-date and check error states show clear messages', (
    tester,
  ) async {
    await pumpSettings(tester);
    service.result = const UpdateUpToDate(
      currentVersion: '0.1.0',
      latestVersion: '0.1.0',
    );
    await _tapVisible(tester, find.byKey(const Key('update-check-button')));
    expect(find.textContaining('up to date'), findsOneWidget);

    service.result = const UpdateCheckFailed(
      'GitHub rate limit reached.',
      rateLimited: true,
    );
    await _tapVisible(tester, find.byKey(const Key('update-check-button')));
    expect(find.byKey(const Key('update-error')), findsOneWidget);
    expect(find.textContaining('rate limit'), findsOneWidget);
    expect(find.byKey(const Key('update-manual-link')), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });

  testWidgets(
    'launch banner shows an available update and dismissal persists',
    (tester) async {
      service.result = UpdateAvailable(_release());
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/',
        size: const Size(420, 900),
        platform: TargetPlatform.android,
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('update-banner')), findsOneWidget);
      expect(find.text('Update available: version 0.2.0'), findsOneWidget);

      await tester.tap(find.byKey(const Key('update-banner-dismiss')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('update-banner')), findsNothing);
      final prefs = UpdatePreferences.decode(
        (await harness.repository.getSettings()).updateJson,
      );
      expect(prefs.skippedVersion, '0.2.0');

      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('banner View opens Settings with the update section', (
    tester,
  ) async {
    service.result = UpdateAvailable(_release());
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/',
      size: const Size(420, 900),
      platform: TargetPlatform.android,
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('update-banner-view')));
    await tester.pumpAndSettle();
    expect(find.text('Settings'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('update-available-title')));
    expect(find.byKey(const Key('update-available-title')), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });
}
