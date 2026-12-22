import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/update/update_models.dart';

Map<String, Object?> releaseJson({
  String tag = 'v0.2.0',
  String body = 'Faster downloads and fixes.',
  bool draft = false,
  bool prerelease = false,
  List<Map<String, Object?>>? assets,
}) {
  return <String, Object?>{
    'tag_name': tag,
    'name': 'Goosh $tag',
    'body': body,
    'draft': draft,
    'prerelease': prerelease,
    'published_at': '2026-12-22T12:00:00Z',
    'html_url': 'https://github.com/banihas/goosh/releases/tag/$tag',
    'assets':
        assets ??
        <Map<String, Object?>>[
          <String, Object?>{
            'name': 'Goosh-Android.apk',
            'size': 12345678,
            'browser_download_url':
                'https://github.com/banihas/goosh/releases/download/$tag/Goosh-Android.apk',
          },
        ],
  };
}

void main() {
  group('semantic version comparison', () {
    test('orders versions with leading v, build metadata, and prereleases', () {
      expect(compareVersions('0.2.0', '0.1.0'), greaterThan(0));
      expect(compareVersions('v0.1.0', '0.1.0'), 0);
      expect(compareVersions('0.10.0', '0.9.9'), greaterThan(0));
      expect(compareVersions('1.0.0', '1.0.0+build.7'), 0);
      expect(compareVersions('1.0.0', '1.0'), 0);
      expect(compareVersions('0.2.0-beta.1', '0.2.0'), lessThan(0));
      expect(compareVersions('0.2.0-beta.2', '0.2.0-beta.1'), greaterThan(0));
      expect(compareVersions('0.2.0-beta.10', '0.2.0-beta.2'), greaterThan(0));
      expect(compareVersions('0.2.0-rc.1', '0.2.0-beta.9'), greaterThan(0));
      expect(compareVersions('not-a-version', '0.1.0'), 0);
    });

    test('detects newer versions only for valid newer candidates', () {
      expect(isNewerVersion('v0.2.0', '0.1.0'), isTrue);
      expect(isNewerVersion('0.1.0', '0.1.0'), isFalse);
      expect(isNewerVersion('0.1.0', '0.2.0'), isFalse);
      expect(isNewerVersion('0.2.0-beta.1', '0.1.0'), isTrue);
      expect(isNewerVersion('0.2.0-beta.1', '0.2.0'), isFalse);
      expect(isNewerVersion('garbage', '0.1.0'), isFalse);
      expect(isNewerVersion('0.1.0', 'garbage'), isTrue);
      expect(normalizeVersion(' v1.2.3 '), '1.2.3');
      expect(SemanticVersion.tryParse('v1.2.3')?.toString(), '1.2.3');
      expect(SemanticVersion.tryParse('1.2.3-rc.1')?.toString(), '1.2.3-rc.1');
      expect(SemanticVersion.tryParse('1.x.0'), isNull);
    });
  });

  group('GitHub release parsing', () {
    test('parses release fields and prefers the stable APK asset', () {
      final release = GithubRelease.tryParse(
        releaseJson(
          assets: <Map<String, Object?>>[
            <String, Object?>{
              'name': 'SHA256SUMS.txt',
              'size': 100,
              'browser_download_url': 'https://github.com/banihas/goosh/releases/download/v0.2.0/SHA256SUMS.txt',
            },
            <String, Object?>{
              'name': 'Goosh-Android.apk',
              'size': 22000000,
              'browser_download_url': 'https://github.com/banihas/goosh/releases/download/v0.2.0/Goosh-Android.apk',
            },
          ],
        ),
      );
      expect(release, isNotNull);
      expect(release!.version, '0.2.0');
      expect(release.isPublishedStable, isTrue);
      expect(release.body, 'Faster downloads and fixes.');
      expect(release.apkAsset?.name, 'Goosh-Android.apk');
      expect(release.apkAsset?.sizeBytes, 22000000);
      expect(
        release.apkAsset?.downloadUrl.toString(),
        'https://github.com/banihas/goosh/releases/download/v0.2.0/Goosh-Android.apk',
      );
    });

    test('falls back to any .apk asset and flags drafts/prereleases', () {
      final fallback = GithubRelease.tryParse(
        releaseJson(
          tag: 'v0.3.0',
          assets: <Map<String, Object?>>[
            <String, Object?>{
              'name': 'goosh-preview.apk',
              'size': 10,
              'browser_download_url': 'https://example.com/goosh-preview.apk',
            },
          ],
        ),
      );
      expect(fallback?.apkAsset?.name, 'goosh-preview.apk');

      final draft = GithubRelease.tryParse(releaseJson(draft: true));
      expect(draft?.isPublishedStable, isFalse);
      final prerelease = GithubRelease.tryParse(releaseJson(prerelease: true));
      expect(prerelease?.isPublishedStable, isFalse);

      expect(GithubRelease.tryParse('not a map'), isNull);
      expect(
        GithubRelease.tryParse(<String, Object?>{'name': 'no tag'}),
        isNull,
      );
      expect(GithubRelease.tryParse(jsonDecode('null')), isNull);
    });
  });

  group('update preferences', () {
    test('round-trips last check time and skipped version', () {
      final checked = DateTime.utc(2026, 12, 21, 18, 30);
      final prefs = UpdatePreferences(
        lastCheckedAt: checked,
        skippedVersion: '0.2.0',
      );
      final decoded = UpdatePreferences.decode(prefs.encode());
      expect(decoded.lastCheckedAt, checked);
      expect(decoded.skippedVersion, '0.2.0');

      final empty = UpdatePreferences.decode('{}');
      expect(empty.lastCheckedAt, isNull);
      expect(empty.skippedVersion, isNull);
      expect(UpdatePreferences.decode('not-json').lastCheckedAt, isNull);
    });

    test('is due daily and when never checked', () {
      final now = DateTime.utc(2026, 12, 22, 12);
      expect(const UpdatePreferences().isDue(now), isTrue);
      expect(
        UpdatePreferences(
          lastCheckedAt: now.subtract(const Duration(hours: 23)),
        ).isDue(now),
        isFalse,
      );
      expect(
        UpdatePreferences(
          lastCheckedAt: now.subtract(const Duration(hours: 24)),
        ).isDue(now),
        isTrue,
      );
      expect(
        UpdatePreferences(lastCheckedAt: now.add(const Duration(hours: 1)))
            .isDue(now),
        isTrue,
      );
    });
  });
}
