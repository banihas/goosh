import 'dart:typed_data';

import 'package:path/path.dart' as p;

import 'book_store_factory_io.dart'
    if (dart.library.js_interop) 'book_store_factory_web.dart'
    as platform_factory;
import 'pdf_source.dart';

/// Device-local blob storage behind the app.
///
/// Android ([IoBookStore]) keeps files under the application support
/// directory; web ([WebBookStore]) persists the same logical keys in
/// IndexedDB; tests use [MemoryBookStore]. Paths returned by [pdfPathFor] and
/// friends are device-local identifiers only — they are never synced.
abstract class BookStore {
  static Future<BookStore> forApp() => platform_factory.createBookStore();

  /// Canonical device-local identifier stored in `Books.localPdfPath`.
  String pdfPathFor(String hash) => p.posix.join('books', '$hash.pdf');

  /// Canonical device-local identifier for a cover JPEG.
  String coverPathFor(String hash) => p.posix.join('covers', '$hash.jpg');

  /// Relative device-local identifier for an extracted inline figure image.
  String figurePathFor(String hash, String figureId) =>
      p.posix.join('figures', hash, '$figureId.jpg');

  /// Relative cache path stored in `TtsCacheEntries.relativeAudioPath`.
  String relativeTtsAudioPath(String providerId, String cacheKey) =>
      p.posix.join('tts', providerId, '$cacheKey.mp3');

  /// Relative cache path stored in `TtsCacheEntries.relativeAlignmentPath`.
  String relativeTtsAlignmentPath(String providerId, String cacheKey) =>
      p.posix.join('tts', providerId, '$cacheKey.json');

  Future<void> ensureBaseDirectories();

  Future<bool> hasPdf(String hash);

  Future<bool> hasCover(String hash);

  /// Computes SHA-256 by streaming file chunks on Android or chunking an
  /// in-memory byte buffer on web.
  Future<String> hashPdfSource(
    PickedPdfFile source, {
    void Function(int processedBytes, int totalBytes)? onProgress,
  });

  /// Atomically stores the PDF for [hash]. If it already exists, the new copy
  /// is discarded and the existing location is returned.
  Future<String> storePdfSource(PickedPdfFile source, String hash);

  Future<String> storePdfBytes(Uint8List bytes, String hash);

  Future<Uint8List?> readPdfBytes(String hash);

  /// Materialises a stored PDF as a [PickedPdfFile] for the extractor/viewer
  /// (path on Android, bytes on web).
  Future<PickedPdfFile> resolvePdfSource(
    String hash, {
    required String name,
  });

  Future<String> storeCoverBytes(Uint8List bytes, String hash);

  Future<Uint8List?> readCoverBytes(String hash);

  /// Stores an extracted inline figure JPEG atomically and returns the relative
  /// path stored in the `Figures.imagePath` column.
  Future<String> storeFigureBytes(
    Uint8List bytes,
    String hash,
    String figureId,
  );

  Future<Uint8List?> readFigureBytes(String relativePath);

  Future<void> deleteFigure(String relativePath);

  Future<void> deleteFigureImagesForBook(String hash);

  /// Stores MP3 bytes atomically and returns the relative path for the cache
  /// table.
  Future<String> storeTtsAudioBytes(
    String providerId,
    String cacheKey,
    Uint8List bytes,
  );

  /// Stores an alignment JSON sidecar atomically and returns the relative
  /// path for the cache table.
  Future<String> storeTtsAlignmentBytes(
    String providerId,
    String cacheKey,
    Uint8List bytes,
  );

  Future<Uint8List?> readTtsAudioBytes(String relativePath);

  Future<String?> readTtsAlignmentJson(String relativePath);

  Future<void> deletePdf(String hash);

  Future<void> deleteCover(String hash);

  Future<void> deleteTtsFile(String relativePath);

  Future<void> deleteProviderTtsCache(String providerId);

  Future<void> clearAllTtsFiles();

  /// Absolute filesystem path for a relative blob when the platform has real
  /// files (Android); null on web/memory so callers pass bytes instead.
  Future<String?> localFilePathFor(String relativePath) async => null;
}
