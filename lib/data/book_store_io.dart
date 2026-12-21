import 'dart:io';
import 'dart:typed_data';

import 'package:path/path.dart' as p;

import 'book_store.dart';
import 'byte_hashing.dart';
import 'pdf_source.dart';

/// Android/IO implementation storing blobs as files under the application
/// support directory:
///
/// * `books/<sha256>.pdf`
/// * `covers/<sha256>.jpg`
/// * `tts/<providerId>/<cacheKey>.mp3` and optional `.json`
class IoBookStore extends BookStore {
  IoBookStore(this.rootPath);

  final String rootPath;

  String get booksDirectory => p.join(rootPath, 'books');
  String get coversDirectory => p.join(rootPath, 'covers');
  String get figuresDirectory => p.join(rootPath, 'figures');
  String get ttsDirectory => p.join(rootPath, 'tts');
  String get thumbnailsDirectory => p.join(rootPath, 'thumbs');

  @override
  String pdfPathFor(String hash) => p.join(booksDirectory, '$hash.pdf');

  @override
  String coverPathFor(String hash) => p.join(coversDirectory, '$hash.jpg');

  String resolveRelative(String relativePath) => p.join(rootPath, relativePath);

  String _ttsPathFor(String providerId, String cacheKey, String extension) =>
      p.join(ttsDirectory, providerId, '$cacheKey.$extension');

  @override
  Future<void> ensureBaseDirectories() async {
    await Directory(booksDirectory).create(recursive: true);
    await Directory(coversDirectory).create(recursive: true);
    await Directory(ttsDirectory).create(recursive: true);
  }

  @override
  Future<bool> hasPdf(String hash) => File(pdfPathFor(hash)).exists();

  @override
  Future<bool> hasCover(String hash) => File(coverPathFor(hash)).exists();

  @override
  Future<String> hashPdfSource(
    PickedPdfFile source, {
    void Function(int processedBytes, int totalBytes)? onProgress,
  }) async {
    final path = source.path;
    if (path != null) {
      final file = File(path);
      final total = await file.length();
      return hashByteStream(
        file.openRead(),
        totalBytes: total,
        onProgress: onProgress,
      );
    }
    final bytes = source.bytes;
    if (bytes != null) {
      return hashBytes(bytes, onProgress: onProgress);
    }
    throw ArgumentError('PickedPdfFile has neither path nor bytes');
  }

  @override
  Future<String> storePdfSource(PickedPdfFile source, String hash) async {
    final destination = pdfPathFor(hash);
    if (await File(destination).exists()) return destination;
    final sourcePath = source.path;
    final bytes = source.bytes;
    if (sourcePath != null) {
      await File(destination).parent.create(recursive: true);
      final temp = File(
        '$destination.${DateTime.now().microsecondsSinceEpoch}.tmp',
      );
      try {
        await File(sourcePath).copy(temp.path);
        await temp.rename(destination);
        return destination;
      } catch (_) {
        await _deleteIfExists(temp.path);
        rethrow;
      }
    }
    if (bytes != null) {
      await writeBytesAtomic(destination, bytes);
      return destination;
    }
    throw ArgumentError('PickedPdfFile has neither path nor bytes');
  }

  @override
  Future<String> storePdfBytes(Uint8List bytes, String hash) async {
    final destination = pdfPathFor(hash);
    if (await File(destination).exists()) return destination;
    await writeBytesAtomic(destination, bytes);
    return destination;
  }

  @override
  Future<Uint8List?> readPdfBytes(String hash) async {
    final file = File(pdfPathFor(hash));
    if (!await file.exists()) return null;
    return file.readAsBytes();
  }

  @override
  Future<PickedPdfFile> resolvePdfSource(
    String hash, {
    required String name,
  }) async {
    final path = pdfPathFor(hash);
    if (!await File(path).exists()) {
      throw StateError('PDF for $hash is not stored on this device');
    }
    return PickedPdfFile(name: name, path: path);
  }

  @override
  Future<String> storeCoverBytes(Uint8List bytes, String hash) async {
    final destination = coverPathFor(hash);
    await writeBytesAtomic(destination, bytes);
    return destination;
  }

  @override
  Future<Uint8List?> readCoverBytes(String hash) async {
    final file = File(coverPathFor(hash));
    if (!await file.exists()) return null;
    return file.readAsBytes();
  }

  @override
  Future<String> storeFigureBytes(
    Uint8List bytes,
    String hash,
    String figureId,
  ) async {
    final relative = figurePathFor(hash, figureId);
    await writeBytesAtomic(resolveRelative(relative), bytes);
    return relative;
  }

  @override
  Future<Uint8List?> readFigureBytes(String relativePath) async {
    final file = File(resolveRelative(relativePath));
    if (!await file.exists()) return null;
    return file.readAsBytes();
  }

  @override
  Future<void> deleteFigure(String relativePath) =>
      _deleteIfExists(resolveRelative(relativePath));

  @override
  Future<void> deleteFigureImagesForBook(String hash) async {
    final dir = Directory(p.join(figuresDirectory, hash));
    if (await dir.exists()) {
      await dir.delete(recursive: true);
    }
  }

  @override
  Future<String> storeThumbnailBytes(
    Uint8List bytes,
    String hash,
    int pageNumber,
  ) async {
    final relative = thumbnailPathFor(hash, pageNumber);
    await writeBytesAtomic(resolveRelative(relative), bytes);
    return relative;
  }

  @override
  Future<Uint8List?> readThumbnailBytes(String hash, int pageNumber) async {
    final file = File(resolveRelative(thumbnailPathFor(hash, pageNumber)));
    if (!await file.exists()) return null;
    return file.readAsBytes();
  }

  @override
  Future<void> deleteThumbnail(String hash, int pageNumber) =>
      _deleteIfExists(resolveRelative(thumbnailPathFor(hash, pageNumber)));

  @override
  Future<void> deleteThumbnailsForBook(String hash) async {
    final dir = Directory(p.join(thumbnailsDirectory, hash));
    if (await dir.exists()) {
      await dir.delete(recursive: true);
    }
  }

  @override
  Future<void> clearAllThumbnails() async {
    final dir = Directory(thumbnailsDirectory);
    if (await dir.exists()) {
      await dir.delete(recursive: true);
    }
    await Directory(thumbnailsDirectory).create(recursive: true);
  }

  @override
  Future<String> storeTtsAudioBytes(
    String providerId,
    String cacheKey,
    Uint8List bytes,
  ) async {
    final destination = _ttsPathFor(providerId, cacheKey, 'mp3');
    await writeBytesAtomic(destination, bytes);
    return relativeTtsAudioPath(providerId, cacheKey);
  }

  @override
  Future<String> storeTtsAlignmentBytes(
    String providerId,
    String cacheKey,
    Uint8List bytes,
  ) async {
    final destination = _ttsPathFor(providerId, cacheKey, 'json');
    await writeBytesAtomic(destination, bytes);
    return relativeTtsAlignmentPath(providerId, cacheKey);
  }

  @override
  Future<Uint8List?> readTtsAudioBytes(String relativePath) async {
    final file = File(resolveRelative(relativePath));
    if (!await file.exists()) return null;
    return file.readAsBytes();
  }

  @override
  Future<String?> readTtsAlignmentJson(String relativePath) async {
    final file = File(resolveRelative(relativePath));
    if (!await file.exists()) return null;
    return file.readAsString();
  }

  @override
  Future<String?> localFilePathFor(String relativePath) async =>
      resolveRelative(relativePath);

  @override
  Future<void> deletePdf(String hash) => _deleteIfExists(pdfPathFor(hash));

  @override
  Future<void> deleteCover(String hash) => _deleteIfExists(coverPathFor(hash));

  @override
  Future<void> deleteTtsFile(String relativePath) =>
      _deleteIfExists(resolveRelative(relativePath));

  @override
  Future<void> deleteProviderTtsCache(String providerId) async {
    final dir = Directory(p.join(ttsDirectory, providerId));
    if (await dir.exists()) {
      await dir.delete(recursive: true);
    }
  }

  @override
  Future<void> clearAllTtsFiles() async {
    final dir = Directory(ttsDirectory);
    if (await dir.exists()) {
      await dir.delete(recursive: true);
    }
    await Directory(ttsDirectory).create(recursive: true);
  }

  @override
  Future<bool> hasTtsFile(String relativePath) =>
      File(resolveRelative(relativePath)).exists();

  @override
  Future<int> deleteUnreferencedTtsFiles(Set<String> referencedPaths) async {
    final dir = Directory(ttsDirectory);
    if (!await dir.exists()) return 0;
    var removed = 0;
    await for (final entity in dir.list(recursive: true, followLinks: false)) {
      if (entity is! File) continue;
      final relative = p.posix.joinAll(
        p.split(p.relative(entity.path, from: rootPath)),
      );
      if (referencedPaths.contains(relative)) continue;
      try {
        await entity.delete();
        removed++;
      } catch (_) {}
    }
    return removed;
  }

  @override
  Future<void> clearAllBlobs() async {
    for (final dir in [
      booksDirectory,
      coversDirectory,
      figuresDirectory,
      ttsDirectory,
      thumbnailsDirectory,
    ]) {
      final directory = Directory(dir);
      if (await directory.exists()) {
        await directory.delete(recursive: true);
      }
    }
    await ensureBaseDirectories();
  }

  @override
  Future<Map<String, int>> usageBytes() async {
    Future<int> dirSize(String path) async {
      final dir = Directory(path);
      if (!await dir.exists()) return 0;
      var total = 0;
      await for (final entity in dir.list(
        recursive: true,
        followLinks: false,
      )) {
        if (entity is File) {
          try {
            total += await entity.length();
          } catch (_) {}
        }
      }
      return total;
    }

    return {
      'books': await dirSize(booksDirectory),
      'covers': await dirSize(coversDirectory),
      'figures': await dirSize(figuresDirectory),
      'tts': await dirSize(ttsDirectory),
      'thumbnails': await dirSize(thumbnailsDirectory),
    };
  }

  Future<void> writeBytesAtomic(String destination, Uint8List bytes) async {
    final destFile = File(destination);
    await destFile.parent.create(recursive: true);
    final temp = File(
      '$destination.${DateTime.now().microsecondsSinceEpoch}.tmp',
    );
    try {
      await temp.writeAsBytes(bytes, flush: true);
      await temp.rename(destination);
    } catch (_) {
      await _deleteIfExists(temp.path);
      rethrow;
    }
  }

  Future<void> _deleteIfExists(String path) async {
    final file = File(path);
    if (await file.exists()) {
      await file.delete();
    }
  }
}
