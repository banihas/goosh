import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';

import 'pdf_metadata.dart';

const int _windowSize = 512 * 1024;

/// Reads the head and tail windows of a PDF file so large files are not loaded
/// wholly for metadata.
Future<PdfMetadata> readPdfMetadataFromPath(String path) async {
  try {
    final file = File(path);
    final length = await file.length();
    if (length == 0) return const PdfMetadata();
    final raf = await file.open();
    final builder = BytesBuilder(copy: false);
    try {
      final headLen = math.min(length, _windowSize);
      builder.add(await raf.read(headLen));
      if (length > headLen) {
        final tailLen = math.min(_windowSize, length - headLen);
        await raf.setPosition(length - tailLen);
        builder.add(await raf.read(tailLen));
      }
    } finally {
      await raf.close();
    }
    return const PdfMetadataReader().parseBytes(builder.takeBytes());
  } catch (_) {
    return const PdfMetadata();
  }
}
