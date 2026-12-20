import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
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
    if (uri == null) throw const ExportSaveCancelled();
    return uri.toString();
  }
}

final exportFileWriterProvider = Provider<ExportFileWriter>(
  (ref) => const PlatformExportFileWriter(),
);
