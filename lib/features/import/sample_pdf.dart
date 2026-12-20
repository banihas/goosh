import 'dart:typed_data';

import 'package:flutter/services.dart' show rootBundle;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/book_repository.dart';
import 'import_service.dart';

const String kSamplePdfAsset = 'assets/sample.pdf';
const String kSamplePdfFileName = 'PageVoice Sample.pdf';

Future<Uint8List> loadSamplePdfAsset() async {
  final data = await rootBundle.load(kSamplePdfAsset);
  return data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes);
}

/// Injectable loader used by the on-demand "Try sample PDF" action.
final samplePdfBytesLoaderProvider =
    Provider<Future<Uint8List> Function()>((ref) => loadSamplePdfAsset);

/// Seeds the bundled sample PDF for first-time installs and imports it on
/// demand. The seeded flag lives in device-local sync bookkeeping so deleting
/// the sample never resurrects it and synced settings are never touched.
class SamplePdfSeeder {
  SamplePdfSeeder({
    required this.repository,
    required this.importService,
    Future<Uint8List> Function()? loadBytes,
  }) : _loadBytes = loadBytes ?? loadSamplePdfAsset;

  final BookRepository repository;
  final ImportService importService;
  final Future<Uint8List> Function() _loadBytes;

  /// Imports the sample at most once per install. Existing libraries are
  /// marked as handled without importing. Returns null when nothing was
  /// imported; failures are swallowed so startup is never blocked.
  Future<ImportResult?> ensureSeededIfNeeded() async {
    try {
      if (await repository.hasSamplePdfSeeded()) return null;
      final existing = await repository.getAllBooks(includeDeleted: true);
      if (existing.isNotEmpty) {
        await repository.markSamplePdfSeeded();
        return null;
      }
      final bytes = await _loadBytes();
      final result = await importService.importBytes(
        bytes,
        sourceFileName: kSamplePdfFileName,
      );
      await repository.markSamplePdfSeeded();
      return result;
    } catch (_) {
      // A missing/corrupt asset or extraction failure must not block startup.
      return null;
    }
  }

  /// User-initiated import of the bundled sample. Reuses the normal import
  /// pipeline and deduplicates against an existing copy.
  Future<ImportResult> importOnDemand() async {
    final bytes = await _loadBytes();
    final result = await importService.importBytes(
      bytes,
      sourceFileName: kSamplePdfFileName,
    );
    try {
      await repository.markSamplePdfSeeded();
    } catch (_) {
      // The import itself succeeded; marking the local marker is best-effort.
    }
    return result;
  }
}
