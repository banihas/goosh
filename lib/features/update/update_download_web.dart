import 'package:http/http.dart' as http;

import 'update_download.dart';

UpdateDownloadBackend createUpdateDownloadBackend({http.Client? client}) {
  return const WebUpdateDownloadBackend();
}

/// Flutter web builds cannot launch the Android package installer.
class WebUpdateDownloadBackend implements UpdateDownloadBackend {
  const WebUpdateDownloadBackend();

  @override
  Future<String> downloadApk({
    required Uri url,
    required String fileName,
    required void Function(int received, int? totalBytes) onProgress,
    required bool Function() isCancelled,
  }) {
    throw const UpdateDownloadException(
      'In-app updates are only available in the Goosh Android app.',
    );
  }

  @override
  Future<void> cleanupOldApks({required String keepFileName}) async {}

  @override
  void dispose() {}
}
