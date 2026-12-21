import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:google_mlkit_text_recognition/google_mlkit_text_recognition.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../extraction/extraction_types.dart';
import 'ocr_engine.dart';

OcrEngine createPlatformOcrEngine() => MlKitAndroidOcrEngine();

/// Android on-device ML Kit Latin text recognizer (bundled model, no network).
class MlKitAndroidOcrEngine implements OcrEngine {
  TextRecognizer? _recognizer;
  int _tempCounter = 0;

  @override
  String get id => 'mlkit-text-recognition';

  @override
  String get label => 'On-device ML Kit (Android)';

  @override
  String get note =>
      'Uses the bundled on-device ML Kit Latin text recognizer. Works offline '
      'for English and Latin-script text; low-resolution, rotated, '
      'handwritten, or complex multi-column scans may contain recognition '
      'errors. Imports are limited to the first 120 pages.';

  @override
  Future<bool> isAvailable() async {
    if (kIsWeb) return false;
    return defaultTargetPlatform == TargetPlatform.android;
  }

  TextRecognizer _ensureRecognizer() {
    return _recognizer ??= TextRecognizer(
      script: TextRecognitionScript.latin,
    );
  }

  @override
  Future<OcrRecognizedPage> recognizePage(
    Uint8List imageBytes, {
    int pageNumber = 1,
    void Function(double progress)? onProgress,
  }) async {
    if (!await isAvailable()) throw const OcrUnavailableException();
    final directory = await getTemporaryDirectory();
    final file = File(
      p.join(
        directory.path,
        'goosh_ocr_${DateTime.now().microsecondsSinceEpoch}_'
        '${_tempCounter++}_$pageNumber.jpg',
      ),
    );
    try {
      onProgress?.call(0.1);
      await file.writeAsBytes(imageBytes, flush: true);
      final input = InputImage.fromFilePath(file.path);
      final recognized = await _ensureRecognizer().processImage(input);
      onProgress?.call(1.0);
      return OcrRecognizedPage(text: recognized.text);
    } on ExtractionException {
      rethrow;
    } catch (_) {
      throw const OcrFailedException();
    } finally {
      try {
        if (await file.exists()) await file.delete();
      } catch (_) {}
    }
  }

  @override
  Future<void> dispose() async {
    final recognizer = _recognizer;
    _recognizer = null;
    if (recognizer != null) {
      try {
        await recognizer.close();
      } catch (_) {}
    }
  }
}
