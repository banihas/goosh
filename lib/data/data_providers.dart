import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../config/app_config.dart';
import '../features/extraction/pdf_extractor.dart';
import 'book_repository.dart';
import 'book_store.dart';
import 'database.dart';
import 'pdf_source.dart';

/// Overridden in `main()` and tests with the actual configuration.
final appConfigProvider = Provider<AppConfig>(
  (ref) => AppConfig.fromEnvironment(),
);

/// Overridden in `main()` and tests with an opened database.
final databaseProvider = Provider<AppDatabase>((ref) => AppDatabase.open());

/// Overridden in `main()` and tests with the resolved platform store.
final bookStoreProvider = Provider<BookStore>(
  (ref) => throw StateError('bookStoreProvider must be overridden at startup'),
);

final bookRepositoryProvider = Provider<BookRepository>(
  (ref) => BookRepository(
    db: ref.watch(databaseProvider),
    store: ref.watch(bookStoreProvider),
  ),
);

final pdfExtractorProvider = Provider<PdfExtractor>((ref) => PdfExtractor());

/// Cover JPEG bytes read from the device-local blob store (files on Android,
/// IndexedDB on web). Returns null when no cover is cached.
final bookCoverBytesProvider = FutureProvider.autoDispose
    .family<Uint8List?, String>((ref, bookId) {
      return ref.watch(bookStoreProvider).readCoverBytes(bookId);
    });

/// Extracted inline figure image bytes from the device-local blob store.
/// autoDispose keeps figure decoding scoped to the page widget that needs it.
final figureImageBytesProvider = FutureProvider.autoDispose
    .family<Uint8List?, String>((ref, relativePath) {
      return ref.watch(bookStoreProvider).readFigureBytes(relativePath);
    });

/// Stored PDF as a path (Android) or in-memory bytes (web) for the
/// original-page viewer.
final pdfSourceForBookProvider = FutureProvider.autoDispose
    .family<PickedPdfFile?, String>((ref, bookId) async {
      final store = ref.watch(bookStoreProvider);
      final repository = ref.watch(bookRepositoryProvider);
      final book = await repository.getBook(bookId);
      if (book == null || book.localPdfPath == null) return null;
      if (!await store.hasPdf(bookId)) return null;
      return store.resolvePdfSource(bookId, name: book.sourceFileName);
    });
