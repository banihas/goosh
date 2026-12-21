import 'dart:async';
import 'dart:convert';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:typed_data';

import 'package:web/web.dart' as web;

import '../extraction/extraction_types.dart';
import 'ocr_engine.dart';

OcrEngine createPlatformOcrEngine() => TesseractWebOcrEngine();

/// Offline browser OCR using the bundled tesseract.js WASM engine and English
/// traineddata served from `web/ocr/`. No CDN or network call is made.
class TesseractWebOcrEngine implements OcrEngine {
  Future<JSObject>? _workerFuture;
  Future<void>? _scriptFuture;
  JSObject? _worker;
  bool _disposed = false;

  @override
  String get id => 'tesseract-web';

  @override
  String get label => 'On-device Tesseract.js (browser)';

  @override
  String get note =>
      'Runs offline in your browser with bundled Tesseract.js and English '
      'traineddata. Best for clear English/Latin-script scans; '
      'low-resolution, rotated, handwritten, or complex multi-column pages '
      'may contain recognition errors. Imports are limited to the first 120 '
      'pages.';

  bool get _runtimeSupported {
    try {
      return globalContext.has('Worker') && globalContext.has('WebAssembly');
    } catch (_) {
      return false;
    }
  }

  @override
  Future<bool> isAvailable() async {
    if (_disposed) return false;
    try {
      if (globalContext.has('Tesseract')) return true;
    } catch (_) {}
    return _runtimeSupported;
  }

  /// Loads the bundled Tesseract.js script on first OCR use instead of on
  /// every page load. The script stays same-origin under `ocr/`.
  Future<void> _ensureScript() {
    try {
      if (globalContext.has('Tesseract')) return Future<void>.value();
    } catch (_) {}
    return _scriptFuture ??= _loadScript();
  }

  Future<void> _loadScript() async {
    if (_disposed) throw const OcrFailedException();
    final completer = Completer<void>();
    try {
      final script = web.HTMLScriptElement();
      script.src = _assetUrl('ocr/tesseract.min.js');
      script.async = true;
      script.addEventListener('load', ((web.Event _) {
        if (!completer.isCompleted) completer.complete();
      }).toJS);
      script.addEventListener('error', ((web.Event _) {
        _scriptFuture = null;
        if (!completer.isCompleted) {
          completer.completeError(const OcrUnavailableException());
        }
      }).toJS);
      web.document.head?.append(script);
    } catch (_) {
      _scriptFuture = null;
      if (!completer.isCompleted) {
        completer.completeError(const OcrUnavailableException());
      }
    }
    return completer.future;
  }

  String _assetUrl(String relative) {
    try {
      final base = Uri.parse(web.document.baseURI);
      return base.resolve(relative).toString();
    } catch (_) {
      return relative;
    }
  }

  Future<JSObject> _ensureWorker() {
    final existing = _workerFuture;
    if (existing != null) return existing;
    final future = _createWorker();
    _workerFuture = future;
    return future;
  }

  Future<JSObject> _createWorker() async {
    await _ensureScript();
    if (!globalContext.has('Tesseract')) {
      throw const OcrUnavailableException();
    }
    try {
      final tesseract = globalContext['Tesseract']! as JSObject;
      final options = <String, Object?>{
        'workerPath': _assetUrl('ocr/worker.min.js'),
        'corePath': _assetUrl('ocr/tesseract-core-lstm.wasm.js'),
        'langPath': _assetUrl('ocr/'),
        'workerBlobURL': false,
        'cacheMethod': 'none',
      }.jsify();
      final promise = tesseract.callMethod<JSPromise<JSObject>>(
        'createWorker'.toJS,
        'eng'.toJS,
        1.toJS,
        options,
      );
      final worker = await promise.toDart;
      if (_disposed) {
        await _terminate(worker);
        throw const OcrFailedException();
      }
      _worker = worker;
      return worker;
    } on ExtractionException {
      _workerFuture = null;
      rethrow;
    } catch (_) {
      _workerFuture = null;
      throw const OcrFailedException();
    }
  }

  @override
  Future<OcrRecognizedPage> recognizePage(
    Uint8List imageBytes, {
    int pageNumber = 1,
    void Function(double progress)? onProgress,
  }) async {
    if (_disposed) throw const OcrFailedException();
    if (!await isAvailable()) throw const OcrUnavailableException();
    try {
      onProgress?.call(0.05);
      final worker = await _ensureWorker();
      final dataUrl = 'data:image/jpeg;base64,${base64Encode(imageBytes)}';
      final promise = worker.callMethod<JSPromise<JSObject>>(
        'recognize'.toJS,
        dataUrl.toJS,
      );
      final result = await promise.toDart;
      onProgress?.call(1.0);
      final map = result.dartify();
      if (map is Map) {
        final data = map['data'];
        if (data is Map) {
          final text = (data['text'] as String?) ?? '';
          final confidence = data['confidence'];
          return OcrRecognizedPage(
            text: text,
            confidence: confidence is num ? confidence.toDouble() : null,
          );
        }
      }
      return const OcrRecognizedPage(text: '');
    } on ExtractionException {
      rethrow;
    } catch (_) {
      _workerFuture = null;
      _worker = null;
      throw const OcrFailedException();
    }
  }

  Future<void> _terminate(JSObject worker) async {
    try {
      final result = worker.callMethod<JSAny?>('terminate'.toJS);
      if (result != null && result.isA<JSPromise<JSAny?>>()) {
        await (result as JSPromise<JSAny?>).toDart;
      }
    } catch (_) {}
  }

  @override
  Future<void> dispose() async {
    _disposed = true;
    final worker = _worker;
    _worker = null;
    _workerFuture = null;
    _scriptFuture = null;
    if (worker != null) await _terminate(worker);
  }
}
