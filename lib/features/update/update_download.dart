/// Shared contract for downloading an APK update to local storage.
class UpdateDownloadException implements Exception {
  const UpdateDownloadException(this.message);
  final String message;

  @override
  String toString() => message;
}

class UpdateCancelledException implements Exception {
  const UpdateCancelledException();

  @override
  String toString() => 'Update download cancelled.';
}

abstract class UpdateDownloadBackend {
  /// Downloads [url] into the update cache as [fileName] and returns the local
  /// file path. Partial downloads are removed on failure or cancellation.
  Future<String> downloadApk({
    required Uri url,
    required String fileName,
    required void Function(int received, int? totalBytes) onProgress,
    required bool Function() isCancelled,
  });

  /// Removes previously downloaded APKs, keeping [keepFileName].
  Future<void> cleanupOldApks({required String keepFileName});

  /// Releases any HTTP client owned by the backend.
  void dispose() {}
}
