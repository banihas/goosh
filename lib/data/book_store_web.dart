import 'dart:typed_data';

import 'package:idb_shim/idb_browser.dart';

import 'book_store.dart';
import 'byte_hashing.dart';
import 'pdf_source.dart';

/// Browser implementation persisting device-local PDF bytes, cover JPEGs and
/// TTS blobs in IndexedDB keyed by the same logical relative paths used on
/// Android (`books/<hash>.pdf`, `covers/<hash>.jpg`, `tts/...`).
class WebBookStore extends BookStore {
  WebBookStore({IdbFactory? factory}) : _factory = factory ?? idbFactoryBrowser;

  static const String databaseName = 'pagevoice_store';
  static const String storeName = 'blobs';

  final IdbFactory _factory;
  Future<Database>? _database;

  Future<Database> _db() {
    return _database ??= _factory
        .open(
          databaseName,
          version: 1,
          onUpgradeNeeded: (event) {
            final db = event.database;
            if (!db.objectStoreNames.contains(storeName)) {
              db.createObjectStore(storeName);
            }
          },
        )
        .then((db) {
          db.onVersionChange.listen((_) => db.close());
          return db;
        });
  }

  Future<Uint8List?> _get(String key) async {
    final db = await _db();
    final txn = db.transaction(storeName, idbModeReadOnly);
    final value = await txn.objectStore(storeName).getObject(key);
    await txn.completed;
    if (value == null) return null;
    if (value is Uint8List) return value;
    if (value is List<int>) return Uint8List.fromList(value);
    if (value is List) {
      return Uint8List.fromList(value.cast<int>());
    }
    return null;
  }

  Future<void> _put(String key, Uint8List bytes) async {
    final db = await _db();
    final txn = db.transaction(storeName, idbModeReadWrite);
    await txn.objectStore(storeName).put(bytes, key);
    await txn.completed;
  }

  Future<void> _delete(String key) async {
    final db = await _db();
    final txn = db.transaction(storeName, idbModeReadWrite);
    await txn.objectStore(storeName).delete(key);
    await txn.completed;
  }

  Future<List<String>> _keysWithPrefix(String prefix) async {
    final db = await _db();
    final txn = db.transaction(storeName, idbModeReadOnly);
    final keys = await txn.objectStore(storeName).getAllKeys();
    await txn.completed;
    return [
      for (final key in keys)
        if (key is String && key.startsWith(prefix)) key,
    ];
  }

  @override
  Future<void> ensureBaseDirectories() async {
    await _db();
  }

  @override
  Future<bool> hasPdf(String hash) async =>
      await _get(pdfPathFor(hash)) != null;

  @override
  Future<bool> hasCover(String hash) async =>
      await _get(coverPathFor(hash)) != null;

  @override
  Future<String> hashPdfSource(
    PickedPdfFile source, {
    void Function(int processedBytes, int totalBytes)? onProgress,
  }) async {
    final bytes = source.bytes;
    if (bytes == null) {
      throw ArgumentError(
        'Browser imports must provide file bytes (picker/drop with data).',
      );
    }
    return hashBytes(bytes, onProgress: onProgress);
  }

  @override
  Future<String> storePdfSource(PickedPdfFile source, String hash) async {
    final bytes = source.bytes;
    if (bytes == null) {
      throw ArgumentError(
        'Browser imports must provide file bytes (picker/drop with data).',
      );
    }
    final key = pdfPathFor(hash);
    if (await _get(key) != null) return key;
    await _put(key, bytes);
    return key;
  }

  @override
  Future<String> storePdfBytes(Uint8List bytes, String hash) async {
    final key = pdfPathFor(hash);
    if (await _get(key) != null) return key;
    await _put(key, bytes);
    return key;
  }

  @override
  Future<Uint8List?> readPdfBytes(String hash) => _get(pdfPathFor(hash));

  @override
  Future<PickedPdfFile> resolvePdfSource(
    String hash, {
    required String name,
  }) async {
    final bytes = await readPdfBytes(hash);
    if (bytes == null) {
      throw StateError('PDF for $hash is not stored on this device');
    }
    return PickedPdfFile(name: name, bytes: bytes);
  }

  @override
  Future<String> storeCoverBytes(Uint8List bytes, String hash) async {
    final key = coverPathFor(hash);
    await _put(key, bytes);
    return key;
  }

  @override
  Future<Uint8List?> readCoverBytes(String hash) => _get(coverPathFor(hash));

  @override
  Future<String> storeFigureBytes(
    Uint8List bytes,
    String hash,
    String figureId,
  ) async {
    final relative = figurePathFor(hash, figureId);
    await _put(relative, bytes);
    return relative;
  }

  @override
  Future<Uint8List?> readFigureBytes(String relativePath) => _get(relativePath);

  @override
  Future<void> deleteFigure(String relativePath) => _delete(relativePath);

  @override
  Future<void> deleteFigureImagesForBook(String hash) async {
    final keys = await _keysWithPrefix('figures/$hash/');
    for (final key in keys) {
      await _delete(key);
    }
  }

  @override
  Future<String> storeTtsAudioBytes(
    String providerId,
    String cacheKey,
    Uint8List bytes,
  ) async {
    final relative = relativeTtsAudioPath(providerId, cacheKey);
    await _put(relative, bytes);
    return relative;
  }

  @override
  Future<String> storeTtsAlignmentBytes(
    String providerId,
    String cacheKey,
    Uint8List bytes,
  ) async {
    final relative = relativeTtsAlignmentPath(providerId, cacheKey);
    await _put(relative, bytes);
    return relative;
  }

  @override
  Future<Uint8List?> readTtsAudioBytes(String relativePath) =>
      _get(relativePath);

  @override
  Future<String?> readTtsAlignmentJson(String relativePath) async {
    final bytes = await _get(relativePath);
    if (bytes == null) return null;
    // Alignment sidecars are ASCII/UTF-8 JSON.
    return String.fromCharCodes(bytes);
  }

  @override
  Future<void> deletePdf(String hash) => _delete(pdfPathFor(hash));

  @override
  Future<void> deleteCover(String hash) => _delete(coverPathFor(hash));

  @override
  Future<void> deleteTtsFile(String relativePath) => _delete(relativePath);

  @override
  Future<void> deleteProviderTtsCache(String providerId) async {
    final keys = await _keysWithPrefix('tts/$providerId/');
    for (final key in keys) {
      await _delete(key);
    }
  }

  @override
  Future<void> clearAllTtsFiles() async {
    final keys = await _keysWithPrefix('tts/');
    for (final key in keys) {
      await _delete(key);
    }
  }
}
