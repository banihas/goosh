import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import '../../config/app_info.dart';
import 'update_download.dart';
import 'update_download_factory.dart';
import 'update_models.dart';

typedef UpdateClock = DateTime Function();

abstract class UpdateService {
  Future<UpdateCheckResult> checkForUpdate();

  Future<String> downloadApk(
    GithubRelease release, {
    required void Function(int received, int? totalBytes) onProgress,
    required bool Function() isCancelled,
  });

  Future<void> cleanupOldDownloads({required String keepFileName});
}

/// Queries the public GitHub Releases API (no auth) and downloads the APK
/// attached to the latest stable release.
class GithubUpdateService implements UpdateService {
  GithubUpdateService({
    http.Client? client,
    Uri? apiUrl,
    this.currentVersion = kAppVersion,
    UpdateDownloadBackend? downloadBackend,
    UpdateClock? clock,
    this.requestTimeout = const Duration(seconds: 20),
  }) : apiUrl = apiUrl ?? defaultReleaseApiUrl,
       _client = client ?? http.Client(),
       _ownsClient = client == null,
       _downloadBackend = downloadBackend ?? createUpdateDownloadBackend(),
       _clock = clock ?? DateTime.now;

  static final Uri defaultReleaseApiUrl = Uri.parse(
    'https://api.github.com/repos/banihas/goosh/releases/latest',
  );

  final Uri apiUrl;
  final String currentVersion;
  final Duration requestTimeout;
  final http.Client _client;
  final bool _ownsClient;
  final UpdateDownloadBackend _downloadBackend;
  final UpdateClock _clock;

  @override
  Future<UpdateCheckResult> checkForUpdate() async {
    http.Response response;
    try {
      response = await _client
          .get(
            apiUrl,
            headers: const <String, String>{
              'Accept': 'application/vnd.github+json',
              'User-Agent': 'Goosh-Android',
            },
          )
          .timeout(requestTimeout);
    } on TimeoutException {
      return const UpdateCheckFailed(
        'GitHub took too long to respond. Check your connection and try again.',
      );
    } on http.ClientException {
      return const UpdateCheckFailed(
        'Could not reach GitHub. Check your internet connection and try again.',
      );
    } catch (_) {
      return const UpdateCheckFailed(
        'Could not reach GitHub. Check your internet connection and try again.',
      );
    }

    if (response.statusCode == 403 || response.statusCode == 429) {
      final remaining = response.headers['x-ratelimit-remaining'];
      if (response.statusCode == 429 || remaining == '0') {
        return const UpdateCheckFailed(
          'GitHub rate limit reached. Try again in a little while, or download '
          'the APK directly from the GitHub Releases page.',
          rateLimited: true,
        );
      }
    }
    if (response.statusCode == 404) {
      return const UpdateCheckFailed(
        'No published Goosh release was found yet.',
      );
    }
    if (response.statusCode != 200) {
      return UpdateCheckFailed(
        'GitHub returned HTTP ${response.statusCode}. Try again later.',
      );
    }

    Object? decoded;
    try {
      decoded = jsonDecode(response.body);
    } catch (_) {
      return const UpdateCheckFailed(
        'GitHub returned an unreadable update response. Try again later.',
      );
    }
    final release = GithubRelease.tryParse(decoded);
    if (release == null) {
      return const UpdateCheckFailed(
        'GitHub returned an unreadable update response. Try again later.',
      );
    }
    // Drafts and prereleases are never offered as in-app updates.
    if (!release.isPublishedStable) {
      return UpdateUpToDate(currentVersion: currentVersion);
    }
    final remote = release.semanticVersion;
    if (remote == null) {
      return const UpdateCheckFailed(
        'The latest release has an invalid version tag.',
      );
    }
    final local = SemanticVersion.tryParse(currentVersion);
    if (local == null || remote.isNewerThan(local)) {
      return UpdateAvailable(release);
    }
    return UpdateUpToDate(
      currentVersion: currentVersion,
      latestVersion: release.version,
    );
  }

  @override
  Future<String> downloadApk(
    GithubRelease release, {
    required void Function(int received, int? totalBytes) onProgress,
    required bool Function() isCancelled,
  }) {
    final asset = release.apkAsset;
    if (asset == null) {
      return Future<String>.error(
        const UpdateDownloadException(
          'This release does not include an Android APK to install.',
        ),
      );
    }
    final fileName = 'Goosh-Android-${release.version}.apk';
    return _downloadBackend.downloadApk(
      url: asset.downloadUrl,
      fileName: fileName,
      onProgress: onProgress,
      isCancelled: isCancelled,
    );
  }

  @override
  Future<void> cleanupOldDownloads({required String keepFileName}) {
    return _downloadBackend.cleanupOldApks(keepFileName: keepFileName);
  }

  DateTime now() => _clock();

  void dispose() {
    if (_ownsClient) _client.close();
    _downloadBackend.dispose();
  }
}
