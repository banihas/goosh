import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image/image.dart' as img;
import 'package:pdfrx/pdfrx.dart';

import '../../data/pdf_source.dart';

/// Rasterized page image (JPEG) used for page thumbnails and image-region
/// highlighting. All rendering happens locally via pdfrx.
class RasterizedPage {
  const RasterizedPage({
    required this.jpegBytes,
    required this.width,
    required this.height,
  });

  final Uint8List jpegBytes;
  final int width;
  final int height;
}

abstract interface class PdfPageRasterizer {
  /// Number of pages in the PDF, or null when it cannot be opened.
  Future<int?> pageCount(PickedPdfFile source);

  Future<RasterizedPage?> renderPage(
    PickedPdfFile source,
    int pageNumber, {
    int maxWidth = 160,
  });
}

class PdfrxPageRasterizer implements PdfPageRasterizer {
  PdfrxPageRasterizer({Future<PdfDocument> Function(PickedPdfFile)? openDocument})
    : _openDocument = openDocument ?? _defaultOpen;

  final Future<PdfDocument> Function(PickedPdfFile) _openDocument;
  final List<MapEntry<String, Future<PdfDocument>>> _documents = [];
  bool _disposed = false;

  static Future<PdfDocument> _defaultOpen(PickedPdfFile source) {
    final bytes = source.bytes;
    if (bytes != null) {
      return PdfDocument.openData(bytes, sourceName: source.name);
    }
    final path = source.path;
    if (path != null) return PdfDocument.openFile(path);
    throw ArgumentError('PickedPdfFile has neither bytes nor path');
  }

  String _keyFor(PickedPdfFile source) {
    if (source.path != null) return 'path:${source.path}';
    return 'bytes:${source.name}:${identityHashCode(source.bytes)}';
  }

  Future<PdfDocument> _documentFor(PickedPdfFile source) async {
    final key = _keyFor(source);
    for (final entry in _documents) {
      if (entry.key == key) return entry.value;
    }
    final future = _openDocument(source);
    _documents.add(MapEntry(key, future));
    while (_documents.length > 2) {
      final evicted = _documents.removeAt(0);
      try {
        final doc = await evicted.value;
        await doc.dispose();
      } catch (_) {}
    }
    return future;
  }

  @override
  Future<int?> pageCount(PickedPdfFile source) async {
    if (_disposed) return null;
    try {
      final document = await _documentFor(source);
      return document.pages.length;
    } catch (_) {
      return null;
    }
  }

  @override
  Future<RasterizedPage?> renderPage(
    PickedPdfFile source,
    int pageNumber, {
    int maxWidth = 160,
  }) async {
    if (_disposed) return null;
    try {
      final document = await _documentFor(source);
      final pages = document.pages;
      if (pageNumber < 1 || pageNumber > pages.length) return null;
      final page = pages[pageNumber - 1];
      final pageWidth = page.width;
      final pageHeight = page.height;
      if (pageWidth <= 0 || pageHeight <= 0) return null;
      final targetWidth = maxWidth.clamp(40, 2000);
      final targetHeight = (targetWidth * pageHeight / pageWidth)
          .round()
          .clamp(40, 3000);
      final rendered = await page.render(
        fullWidth: targetWidth.toDouble(),
        fullHeight: targetHeight.toDouble(),
        width: targetWidth,
        height: targetHeight,
      );
      if (rendered == null) return null;
      try {
        final pixels = rendered.pixels;
        final image = img.Image.fromBytes(
          width: rendered.width,
          height: rendered.height,
          bytes: pixels.buffer,
          bytesOffset: pixels.offsetInBytes,
          numChannels: 4,
          order: img.ChannelOrder.bgra,
        );
        final bytes = img.encodeJpg(image, quality: 82);
        return RasterizedPage(
          jpegBytes: Uint8List.fromList(bytes),
          width: rendered.width,
          height: rendered.height,
        );
      } finally {
        rendered.dispose();
      }
    } catch (_) {
      return null;
    }
  }

  Future<void> dispose() async {
    _disposed = true;
    final docs = [..._documents];
    _documents.clear();
    for (final entry in docs) {
      try {
        final doc = await entry.value;
        await doc.dispose();
      } catch (_) {}
    }
  }
}

final pageRasterizerProvider = Provider<PdfPageRasterizer>((ref) {
  final rasterizer = PdfrxPageRasterizer();
  ref.onDispose(rasterizer.dispose);
  return rasterizer;
});
