import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'export_share_platform_io.dart'
    if (dart.library.js_interop) 'export_share_platform_web.dart'
    as platform_share;

/// Raised when the user cancels the save dialog.
class ExportSaveCancelled implements Exception {
  const ExportSaveCancelled();
}

/// Saves an exported annotation file through the platform picker: a browser
/// download on web, or the system save sheet on Android/desktop. No server
/// upload is involved.
abstract interface class ExportFileWriter {
  Future<String> save({
    required String fileName,
    required Uint8List bytes,
    required String mimeType,
  });
}

class PlatformExportFileWriter implements ExportFileWriter {
  const PlatformExportFileWriter();

  @override
  Future<String> save({
    required String fileName,
    required Uint8List bytes,
    required String mimeType,
  }) async {
    final uri = await FilePicker.saveFile(
      fileName: fileName,
      bytes: bytes,
      mimeType: mimeType,
      dialogTitle: 'Export book annotations',
    );
    if (uri == null) {
      // On web the default save mode starts an anchor download and returns no
      // URI; it only throws when the user cancels a native/save dialog.
      if (kIsWeb) return 'Downloads';
      throw const ExportSaveCancelled();
    }
    return uri.toString();
  }
}

final exportFileWriterProvider = Provider<ExportFileWriter>(
  (ref) => const PlatformExportFileWriter(),
);

/// Whether a share sheet is available for local exports: the Android share
/// chooser or, on browsers that expose it, the Web Share API.
bool get supportsExportShare =>
    (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) ||
    platform_share.supportsPlatformShare;

/// Hands local export text to the system share chooser (Android) or Web Share
/// API. No network or cloud call is made by Goosh; the user picks the
/// destination app.
abstract interface class ExportShareService {
  Future<void> shareText({required String subject, required String text});
}

class PlatformExportShareService implements ExportShareService {
  const PlatformExportShareService();

  @override
  Future<void> shareText({
    required String subject,
    required String text,
  }) async {
    await platform_share.shareTextPlatform(subject: subject, text: text);
  }
}

final exportShareServiceProvider = Provider<ExportShareService>(
  (ref) => const PlatformExportShareService(),
);
