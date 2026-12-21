import 'dart:typed_data';

import '../extraction/extraction_types.dart';
import 'ocr_engine.dart';

OcrEngine createPlatformOcrEngine() => const UnavailableOcrEngine();

/// Fallback used on platforms without a bundled local OCR backend.
class UnavailableOcrEngine implements OcrEngine {
  const UnavailableOcrEngine([
    this.note =
        'On-device OCR is not available on this platform in this build. '
        'Text-based PDFs still import normally.',
  ]);

  @override
  final String note;

  @override
  String get id => 'unavailable';

  @override
  String get label => 'Unavailable';

  @override
  Future<bool> isAvailable() async => false;

  @override
  Future<OcrRecognizedPage> recognizePage(
    Uint8List imageBytes, {
    int pageNumber = 1,
    void Function(double progress)? onProgress,
  }) async {
    throw const OcrUnavailableException();
  }

  @override
  Future<void> dispose() async {}
}
