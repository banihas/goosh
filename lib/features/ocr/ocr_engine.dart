import 'package:flutter/foundation.dart';

import 'ocr_engine_stub.dart'
    if (dart.library.js_interop) 'ocr_engine_web.dart'
    if (dart.library.io) 'ocr_engine_io.dart'
    as platform;

/// Result of recognizing one page image with a local OCR engine.
@immutable
class OcrRecognizedPage {
  const OcrRecognizedPage({required this.text, this.confidence});

  final String text;
  final double? confidence;
}

/// Availability and expectation copy shown in import/About surfaces.
@immutable
class OcrCapability {
  const OcrCapability({
    required this.available,
    required this.engineLabel,
    required this.note,
    this.maxPages = 120,
  });

  const OcrCapability.unavailable([this.note = _defaultUnavailableNote])
    : available = false,
      engineLabel = 'Unavailable',
      maxPages = 120;

  static const String _defaultUnavailableNote =
      'On-device OCR is not included in this build. Text-based PDFs still '
      'import normally.';

  final bool available;
  final String engineLabel;
  final String note;
  final int maxPages;
}

/// Platform-local OCR backend. Implementations must work fully offline and
/// never upload page images or recognized text.
abstract interface class OcrEngine {
  String get id;
  String get label;
  String get note;

  Future<bool> isAvailable();

  /// Recognizes a JPEG/PNG page image. [onProgress] reports 0..1 within a page
  /// when the backend exposes progress.
  Future<OcrRecognizedPage> recognizePage(
    Uint8List imageBytes, {
    int pageNumber = 1,
    void Function(double progress)? onProgress,
  });

  Future<void> dispose();
}

OcrEngine createPlatformOcrEngine() => platform.createPlatformOcrEngine();
