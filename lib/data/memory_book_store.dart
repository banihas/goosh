import 'dart:typed_data';

import 'book_store.dart';
import 'byte_hashing.dart';
import 'pdf_source.dart';

/// In-memory store used by VM tests and as a pure-Dart reference
/// implementation of [BookStore]'s logical key layout.
class MemoryBookStore extends BookStore {
  final Map<String, Uint8List> blobs = <String, Uint8List>{};

  @override
  Future<void> ensureBaseDirectories() async {}

  @override
  Future<bool> hasPdf(String hash) async =>
      blobs.containsKey(pdfPathFor(hash));

  @override
  Future<bool> hasCover(String hash) async =>
      blobs.containsKey(coverPathFor(hash));

  @override
  Future<String> hashPdfSource(
    PickedPdfFile source, {
    void Function(int processedBytes, int totalBytes)? onProgress,
  }) async {
    final bytes = source.bytes;
    if (bytes == null) {
      throw ArgumentError(
        'MemoryBookStore requires PickedPdfFile.bytes (no filesystem access).',
      );
    }
    return hashBytes(bytes, onProgress: onProgress);
  }

  @override
  Future<String> storePdfSource(PickedPdfFile source, String hash) async {
    final bytes = source.bytes;
    if (bytes == null) {
      throw ArgumentError(
        'MemoryBookStore requires PickedPdfFile.bytes (no filesystem access).',
      );
    }
    return storePdfBytes(bytes, hash);
  }

  @override
  Future<String> storePdfBytes(Uint8List bytes, String hash) async {
    final key = pdfPathFor(hash);
    if (!blobs.containsKey(key)) {
      blobs[key] = Uint8List.fromList(bytes);
    }
    return key;
  }

  @override
  Future<Uint8List?> readPdfBytes(String hash) async =>
      blobs[pdfPathFor(hash)];

  @override
  Future<PickedPdfFile> resolvePdfSource(
    String hash, {
    required String name,
  }) async {
    final bytes = blobs[pdfPathFor(hash)];
    if (bytes == null) {
      throw StateError('PDF for $hash is not stored in memory');
    }
    return PickedPdfFile(name: name, bytes: bytes);
  }

  @override
  Future<String> storeCoverBytes(Uint8List bytes, String hash) async {
    final key = coverPathFor(hash);
    blobs[key] = Uint8List.fromList(bytes);
    return key;
  }

  @override
  Future<Uint8List?> readCoverBytes(String hash) async =>
      blobs[coverPathFor(hash)];

  @override
  Future<String> storeFigureBytes(
    Uint8List bytes,
    String hash,
    String figureId,
  ) async {
    final relative = figurePathFor(hash, figureId);
    blobs[relative] = Uint8List.fromList(bytes);
    return relative;
  }

  @override
  Future<Uint8List?> readFigureBytes(String relativePath) async =>
      blobs[relativePath];

  @override
  Future<void> deleteFigure(String relativePath) async =>
      blobs.remove(relativePath);

  @override
  Future<void> deleteFigureImagesForBook(String hash) async {
    final prefix = 'figures/$hash/';
    blobs.removeWhere((key, _) => key.startsWith(prefix));
  }

  @override
  Future<String> storeThumbnailBytes(
    Uint8List bytes,
    String hash,
    int pageNumber,
  ) async {
    final relative = thumbnailPathFor(hash, pageNumber);
    blobs[relative] = Uint8List.fromList(bytes);
    return relative;
  }

  @override
  Future<Uint8List?> readThumbnailBytes(String hash, int pageNumber) async =>
      blobs[thumbnailPathFor(hash, pageNumber)];

  @override
  Future<void> deleteThumbnail(String hash, int pageNumber) async =>
      blobs.remove(thumbnailPathFor(hash, pageNumber));

  @override
  Future<void> deleteThumbnailsForBook(String hash) async {
    final prefix = 'thumbs/$hash/';
    blobs.removeWhere((key, _) => key.startsWith(prefix));
  }

  @override
  Future<void> clearAllThumbnails() async {
    blobs.removeWhere((key, _) => key.startsWith('thumbs/'));
  }

  @override
  Future<String> storeTtsAudioBytes(
    String providerId,
    String cacheKey,
    Uint8List bytes,
  ) async {
    final relative = relativeTtsAudioPath(providerId, cacheKey);
    blobs[relative] = Uint8List.fromList(bytes);
    return relative;
  }

  @override
  Future<String> storeTtsAlignmentBytes(
    String providerId,
    String cacheKey,
    Uint8List bytes,
  ) async {
    final relative = relativeTtsAlignmentPath(providerId, cacheKey);
    blobs[relative] = Uint8List.fromList(bytes);
    return relative;
  }

  @override
  Future<Uint8List?> readTtsAudioBytes(String relativePath) async =>
      blobs[relativePath];

  @override
  Future<String?> readTtsAlignmentJson(String relativePath) async {
    final bytes = blobs[relativePath];
    if (bytes == null) return null;
    return String.fromCharCodes(bytes);
  }

  @override
  Future<void> deletePdf(String hash) async => blobs.remove(pdfPathFor(hash));

  @override
  Future<void> deleteCover(String hash) async =>
      blobs.remove(coverPathFor(hash));

  @override
  Future<void> deleteTtsFile(String relativePath) async =>
      blobs.remove(relativePath);

  @override
  Future<void> deleteProviderTtsCache(String providerId) async {
    blobs.removeWhere((key, _) => key.startsWith('tts/$providerId/'));
  }

  @override
  Future<void> clearAllTtsFiles() async {
    blobs.removeWhere((key, _) => key.startsWith('tts/'));
  }

  @override
  Future<bool> hasTtsFile(String relativePath) async =>
      blobs.containsKey(relativePath);

  @override
  Future<int> deleteUnreferencedTtsFiles(Set<String> referencedPaths) async {
    final orphans = blobs.keys
        .where(
          (key) => key.startsWith('tts/') && !referencedPaths.contains(key),
        )
        .toList();
    for (final key in orphans) {
      blobs.remove(key);
    }
    return orphans.length;
  }

  @override
  Future<void> clearAllBlobs() async {
    blobs.clear();
  }

  @override
  Future<Map<String, int>> usageBytes() async {
    int sum(String prefix) => blobs.entries
        .where((entry) => entry.key.startsWith(prefix))
        .fold<int>(0, (total, entry) => total + entry.value.length);
    return {
      'books': sum('books/'),
      'covers': sum('covers/'),
      'figures': sum('figures/'),
      'tts': sum('tts/'),
      'thumbnails': sum('thumbs/'),
    };
  }
}
