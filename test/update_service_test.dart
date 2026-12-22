import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pagevoice/features/update/update_download.dart';
import 'package:pagevoice/features/update/update_download_io.dart';
import 'package:pagevoice/features/update/update_models.dart';
import 'package:pagevoice/features/update/update_service.dart';

Map<String, Object?> _releaseJson({
  String tag = 'v0.2.0',
  bool draft = false,
  bool prerelease = false,
  bool includeApk = true,
}) {
  return <String, Object?>{
    'tag_name': tag,
    'name': 'Goosh $tag',
    'body': 'Release notes for $tag.',
    'draft': draft,
    'prerelease': prerelease,
    'published_at': '2026-12-22T12:00:00Z',
    'html_url': 'https://github.com/banihas/goosh/releases/tag/$tag',
    'assets': includeApk
        ? <Map<String, Object?>>[
            <String, Object?>{
              'name': 'Goosh-Android.apk',
              'size': 5000000,
              'browser_download_url':
                  'https://github.com/banihas/goosh/releases/download/$tag/Goosh-Android.apk',
            },
          ]
        : <Map<String, Object?>>[],
  };
}

GithubRelease _release({String tag = 'v0.2.0', bool includeApk = true}) {
  return GithubRelease.tryParse(
    _releaseJson(tag: tag, includeApk: includeApk),
  )!;
}

void main() {
  group('GithubUpdateService.checkForUpdate', () {
    test('returns an available update for a newer stable release', () async {
      Uri? requested;
      Map<String, String>? headers;
      final client = MockClient((request) async {
        requested = request.url;
        headers = request.headers;
        return http.Response(jsonEncode(_releaseJson()), 200);
      });
      final service = GithubUpdateService(
        client: client,
        currentVersion: '0.1.0',
      );
      final result = await service.checkForUpdate();
      expect(requested, GithubUpdateService.defaultReleaseApiUrl);
      expect(headers?['User-Agent'], 'Goosh-Android');
      expect(headers?['Accept'], 'application/vnd.github+json');
      expect(result, isA<UpdateAvailable>());
      final available = result as UpdateAvailable;
      expect(available.release.version, '0.2.0');
      expect(available.release.apkAsset?.sizeBytes, 5000000);
    });

    test('reports up to date for equal/older releases and ignores drafts/prereleases', () async {
      for (final tag in const ['v0.1.0', 'v0.0.9']) {
        final service = GithubUpdateService(
          client: MockClient(
            (_) async => http.Response(jsonEncode(_releaseJson(tag: tag)), 200),
          ),
          currentVersion: '0.1.0',
        );
        final result = await service.checkForUpdate();
        expect(result, isA<UpdateUpToDate>());
        expect((result as UpdateUpToDate).latestVersion, tag.substring(1));
      }

      for (final json in [
        _releaseJson(tag: 'v0.3.0', draft: true),
        _releaseJson(tag: 'v0.3.0', prerelease: true),
      ]) {
        final service = GithubUpdateService(
          client: MockClient((_) async => http.Response(jsonEncode(json), 200)),
          currentVersion: '0.1.0',
        );
        final result = await service.checkForUpdate();
        expect(result, isA<UpdateUpToDate>());
        expect((result as UpdateUpToDate).latestVersion, isNull);
      }
    });

    test('handles GitHub rate limits, missing releases, server errors, and bad JSON', () async {
      final rateLimited = await GithubUpdateService(
        client: MockClient(
          (_) async => http.Response(
            'rate limited',
            403,
            headers: {'x-ratelimit-remaining': '0'},
          ),
        ),
        currentVersion: '0.1.0',
      ).checkForUpdate();
      expect(rateLimited, isA<UpdateCheckFailed>());
      expect((rateLimited as UpdateCheckFailed).rateLimited, isTrue);
      expect(rateLimited.message, contains('rate limit'));

      final tooMany = await GithubUpdateService(
        client: MockClient((_) async => http.Response('', 429)),
        currentVersion: '0.1.0',
      ).checkForUpdate();
      expect((tooMany as UpdateCheckFailed).rateLimited, isTrue);

      final missing = await GithubUpdateService(
        client: MockClient((_) async => http.Response('not found', 404)),
        currentVersion: '0.1.0',
      ).checkForUpdate();
      expect(missing, isA<UpdateCheckFailed>());
      expect((missing as UpdateCheckFailed).message, contains('No published'));

      final serverError = await GithubUpdateService(
        client: MockClient((_) async => http.Response('oops', 500)),
        currentVersion: '0.1.0',
      ).checkForUpdate();
      expect((serverError as UpdateCheckFailed).message, contains('HTTP 500'));

      final badJson = await GithubUpdateService(
        client: MockClient((_) async => http.Response('{not json', 200)),
        currentVersion: '0.1.0',
      ).checkForUpdate();
      expect(badJson, isA<UpdateCheckFailed>());

      final badTag = await GithubUpdateService(
        client: MockClient(
          (_) async =>
              http.Response(jsonEncode(_releaseJson(tag: 'latest')), 200),
        ),
        currentVersion: '0.1.0',
      ).checkForUpdate();
      expect(badTag, isA<UpdateCheckFailed>());
    });

    test('handles network failures and timeouts gracefully', () async {
      final offline = await GithubUpdateService(
        client: MockClient((_) async => throw http.ClientException('offline')),
        currentVersion: '0.1.0',
      ).checkForUpdate();
      expect(offline, isA<UpdateCheckFailed>());
      expect(
        (offline as UpdateCheckFailed).message,
        contains('Could not reach'),
      );

      final slow = await GithubUpdateService(
        client: MockClient((_) async {
          await Future<void>.delayed(const Duration(milliseconds: 200));
          return http.Response('{}', 200);
        }),
        requestTimeout: const Duration(milliseconds: 20),
        currentVersion: '0.1.0',
      ).checkForUpdate();
      expect(slow, isA<UpdateCheckFailed>());
      expect((slow as UpdateCheckFailed).message, contains('too long'));
    });

    test('rejects downloading a release without an APK asset', () async {
      final service = GithubUpdateService(
        client: MockClient((_) async => http.Response('{}', 200)),
        currentVersion: '0.1.0',
      );
      expect(
        () => service.downloadApk(
          _release(includeApk: false),
          onProgress: (_, _) {},
          isCancelled: () => false,
        ),
        throwsA(isA<UpdateDownloadException>()),
      );
    });
  });

  group('IoUpdateDownloadBackend', () {
    late Directory tempDir;

    setUp(() async {
      tempDir = await Directory.systemTemp.createTemp('goosh-update-test-');
    });

    tearDown(() async {
      if (await tempDir.exists()) await tempDir.delete(recursive: true);
    });

    test('streams APK chunks with progress and cleans old downloads', () async {
      final chunks = <List<int>>[
        List<int>.filled(512, 7),
        List<int>.filled(512, 9),
      ];
      final client = MockClient.streaming((request, body) async {
        expect(request.url.path, endsWith('/Goosh-Android.apk'));
        return http.StreamedResponse(
          Stream<List<int>>.fromIterable(chunks),
          200,
          contentLength: 1024,
        );
      });
      final backend = IoUpdateDownloadBackend(
        client: client,
        directoryProvider: () async => tempDir,
      );
      final progress = <int>[];
      final path = await backend.downloadApk(
        url: Uri.parse('https://example.com/Goosh-Android.apk'),
        fileName: 'Goosh-Android-0.2.0.apk',
        onProgress: (received, total) {
          progress.add(received);
          expect(total, 1024);
        },
        isCancelled: () => false,
      );
      expect(progress, [512, 1024]);
      final file = File(path);
      expect(await file.exists(), isTrue);
      expect(await file.readAsBytes(), hasLength(1024));
      expect(await File('$path.part').exists(), isFalse);

      final oldFile = File(
        '${tempDir.path}/goosh-updates/Goosh-Android-0.1.0.apk',
      );
      final stray = File('${tempDir.path}/goosh-updates/other.apk');
      await oldFile.writeAsBytes(Uint8List(3));
      await stray.writeAsBytes(Uint8List(3));
      await backend.cleanupOldApks(keepFileName: 'Goosh-Android-0.2.0.apk');
      expect(await oldFile.exists(), isFalse);
      expect(await stray.exists(), isTrue);
      expect(await file.exists(), isTrue);
    });

    test('cancels and deletes the partial download', () async {
      final streamController = StreamController<List<int>>();
      final firstChunk = Completer<void>();
      final client = MockClient.streaming((request, body) async {
        return http.StreamedResponse(
          streamController.stream,
          200,
          contentLength: 8,
        );
      });
      final backend = IoUpdateDownloadBackend(
        client: client,
        directoryProvider: () async => tempDir,
      );
      var cancelled = false;
      final future = backend.downloadApk(
        url: Uri.parse('https://example.com/Goosh-Android.apk'),
        fileName: 'Goosh-Android-0.3.0.apk',
        onProgress: (received, total) {
          if (!firstChunk.isCompleted) firstChunk.complete();
        },
        isCancelled: () => cancelled,
      );
      streamController.add(<int>[1, 2, 3, 4]);
      await firstChunk.future;
      cancelled = true;
      streamController.add(<int>[5, 6, 7, 8]);
      await expectLater(future, throwsA(isA<UpdateCancelledException>()));
      await streamController.close();

      final downloadDir = Directory('${tempDir.path}/goosh-updates');
      final leftovers = await downloadDir
          .list()
          .where((entity) => entity.path.endsWith('.part'))
          .toList();
      expect(leftovers, isEmpty);
    });

    test('reports non-200 responses without leaving partial files', () async {
      final backend = IoUpdateDownloadBackend(
        client: MockClient.streaming(
          (request, body) async =>
              http.StreamedResponse(Stream<List<int>>.value(<int>[1]), 503),
        ),
        directoryProvider: () async => tempDir,
      );
      await expectLater(
        backend.downloadApk(
          url: Uri.parse('https://example.com/Goosh-Android.apk'),
          fileName: 'Goosh-Android-0.4.0.apk',
          onProgress: (_, _) {},
          isCancelled: () => false,
        ),
        throwsA(
          isA<UpdateDownloadException>().having(
            (error) => error.message,
            'message',
            contains('HTTP 503'),
          ),
        ),
      );
      final downloadDir = Directory('${tempDir.path}/goosh-updates');
      if (await downloadDir.exists()) {
        expect(await downloadDir.list().toList(), isEmpty);
      }
    });
  });
}
