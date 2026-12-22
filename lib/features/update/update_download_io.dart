import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import 'update_download.dart';

typedef UpdateDirectoryProvider = Future<Directory> Function();

UpdateDownloadBackend createUpdateDownloadBackend({http.Client? client}) {
  return IoUpdateDownloadBackend(client: client);
}

class IoUpdateDownloadBackend implements UpdateDownloadBackend {
  IoUpdateDownloadBackend({
    http.Client? client,
    UpdateDirectoryProvider? directoryProvider,
  }) : _client = client ?? http.Client(),
       _ownsClient = client == null,
       _directoryProvider = directoryProvider ?? getTemporaryDirectory;

  final http.Client _client;
  final bool _ownsClient;
  final UpdateDirectoryProvider _directoryProvider;

  Future<Directory> _downloadDirectory() async {
    final base = await _directoryProvider();
    final directory = Directory(p.join(base.path, 'goosh-updates'));
    await directory.create(recursive: true);
    return directory;
  }

  @override
  Future<String> downloadApk({
    required Uri url,
    required String fileName,
    required void Function(int received, int? totalBytes) onProgress,
    required bool Function() isCancelled,
  }) async {
    final directory = await _downloadDirectory();
    final target = File(p.join(directory.path, fileName));
    final partial = File('${target.path}.part');
    if (await partial.exists()) {
      try {
        await partial.delete();
      } catch (_) {}
    }

    final request = http.Request('GET', url)
      ..headers['User-Agent'] = 'Goosh-Android';

    http.StreamedResponse response;
    try {
      response = await _client.send(request);
    } catch (error) {
      throw UpdateDownloadException(
        'Could not download the update. Check your connection and try again ($error).',
      );
    }
    if (response.statusCode != 200) {
      throw UpdateDownloadException(
        'The APK download failed (HTTP ${response.statusCode}). Try again later.',
      );
    }

    final contentLength = response.contentLength;
    final totalBytes = contentLength != null && contentLength > 0
        ? contentLength
        : null;
    final sink = partial.openWrite();
    var received = 0;
    try {
      await for (final chunk in response.stream) {
        if (isCancelled()) {
          throw const UpdateCancelledException();
        }
        sink.add(chunk);
        received += chunk.length;
        onProgress(received, totalBytes);
      }
      await sink.flush();
      await sink.close();
      if (await target.exists()) await target.delete();
      await partial.rename(target.path);
      return target.path;
    } on UpdateCancelledException {
      try {
        await sink.close();
      } catch (_) {}
      try {
        if (await partial.exists()) await partial.delete();
      } catch (_) {}
      rethrow;
    } catch (error) {
      try {
        await sink.close();
      } catch (_) {}
      try {
        if (await partial.exists()) await partial.delete();
      } catch (_) {}
      if (error is UpdateDownloadException) rethrow;
      throw UpdateDownloadException(
        'Could not save the downloaded update. Check free storage and try again ($error).',
      );
    }
  }

  @override
  Future<void> cleanupOldApks({required String keepFileName}) async {
    try {
      final directory = await _downloadDirectory();
      await for (final entity in directory.list()) {
        if (entity is! File) continue;
        final name = p.basename(entity.path);
        if (name == keepFileName) continue;
        final isApk =
            name.startsWith('Goosh-Android-') && name.endsWith('.apk');
        final isPart = name.endsWith('.apk.part');
        if (!isApk && !isPart) continue;
        try {
          await entity.delete();
        } catch (_) {}
      }
    } catch (_) {
      // Cleanup is best-effort and must never block an update.
    }
  }

  @override
  void dispose() {
    if (_ownsClient) _client.close();
  }
}
