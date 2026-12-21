import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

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

/// Whether a native Android share sheet is available for local exports.
bool get supportsExportShare =>
    !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

/// Hands local export text to the Android system share chooser. No network or
/// cloud call is made by Goosh; the user picks the destination app.
abstract interface class ExportShareService {
  Future<void> shareText({required String subject, required String text});
}

class PlatformExportShareService implements ExportShareService {
  const PlatformExportShareService();

  static const MethodChannel _channel = MethodChannel(
    'com.pagevoice.pagevoice/share',
  );

  @override
  Future<void> shareText({
    required String subject,
    required String text,
  }) async {
    await _channel.invokeMethod<void>('shareText', <String, String>{
      'subject': subject,
      'text': text,
    });
  }
}

final exportShareServiceProvider = Provider<ExportShareService>(
  (ref) => const PlatformExportShareService(),
);
