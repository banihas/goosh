import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path/path.dart' as p;

import '../../data/book_repository.dart';
import '../../data/book_store.dart';
import '../../data/data_providers.dart';
import '../../data/pdf_source.dart';
import '../extraction/extraction_types.dart';
import '../extraction/pdf_extractor.dart';
import '../ocr/ocr_engine.dart';
import '../ocr/ocr_extractor.dart';

class ImportProgress {
  const ImportProgress({
    required this.stage,
    this.page = 0,
    this.pageCount = 0,
    this.bytesCopied = 0,
    this.totalBytes = 0,
    this.ocr = false,
  });

  /// One of `Copying`, `Reading pages`, `Building chapters`, `Done`.
  final String stage;
  final int page;
  final int pageCount;
  final int bytesCopied;
  final int totalBytes;

  /// True while the `Reading pages` stage runs on-device OCR.
  final bool ocr;
}

/// Cooperative cancellation token for long imports. The UI cancels the token
/// and closes immediately; the service cleans up any partial rows and blobs
/// before rethrowing [ImportCancelledException].
class ImportCancellationToken {
  bool _cancelled = false;

  bool get isCancelled => _cancelled;

  void cancel() => _cancelled = true;

  void throwIfCancelled() {
    if (_cancelled) throw const ImportCancelledException();
  }
}

class ImportCancelledException implements Exception {
  const ImportCancelledException();

  @override
  String toString() => 'Import cancelled';
}

class ImportResult {
  const ImportResult({
    required this.bookId,
    required this.title,
    required this.author,
    required this.duplicate,
    this.pageCount = 0,
  });

  final String bookId;
  final String title;
  final String author;

  /// True when the identical PDF was already in the library and the existing
  /// local copy was opened instead of importing a second copy.
  final bool duplicate;
  final int pageCount;
}

class PositionParagraph {
  const PositionParagraph({
    required this.id,
    required this.chapterId,
    required this.text,
    required this.sourcePage,
  });

  final String id;
  final String chapterId;
  final String text;
  final int sourcePage;
}

class PositionRemap {
  const PositionRemap({
    required this.chapterId,
    required this.paragraphId,
    required this.charOffset,
  });

  final String chapterId;
  final String paragraphId;
  final int charOffset;
}

/// Pure position mapping used when re-extracting a book: keep the same source
/// page when possible and choose the paragraph whose text is nearest to the
/// previous paragraph.
PositionRemap remapPosition({
  required String oldParagraphText,
  required int oldSourcePage,
  required int oldCharOffset,
  required List<PositionParagraph> newParagraphs,
}) {
  if (newParagraphs.isEmpty) {
    throw const PdfExtractionFailedException();
  }
  var candidates = newParagraphs
      .where((p) => p.sourcePage == oldSourcePage)
      .toList(growable: false);
  if (candidates.isEmpty) {
    candidates = newParagraphs;
  }
  final oldWords = _words(oldParagraphText);
  var best = candidates.first;
  var bestScore = -1.0;
  var bestLengthDelta = 1 << 30;
  for (final candidate in candidates) {
    final score = _jaccard(oldWords, _words(candidate.text));
    final lengthDelta = (candidate.text.length - oldParagraphText.length).abs();
    if (score > bestScore + 1e-9 ||
        (score >= bestScore - 1e-9 && lengthDelta < bestLengthDelta)) {
      best = candidate;
      bestScore = score;
      bestLengthDelta = lengthDelta;
    }
  }
  final offset = oldCharOffset.clamp(0, best.text.length);
  return PositionRemap(
    chapterId: best.chapterId,
    paragraphId: best.id,
    charOffset: offset,
  );
}

Set<String> _words(String text) {
  final normalized = text.toLowerCase().replaceAll(RegExp(r'[^a-z0-9\s]'), ' ');
  return normalized
      .split(RegExp(r'\s+'))
      .where((word) => word.isNotEmpty)
      .toSet();
}

double _jaccard(Set<String> a, Set<String> b) {
  if (a.isEmpty && b.isEmpty) return 1;
  if (a.isEmpty || b.isEmpty) return 0;
  var intersection = 0;
  for (final word in a) {
    if (b.contains(word)) intersection++;
  }
  final union = a.length + b.length - intersection;
  return union == 0 ? 0 : intersection / union;
}

/// Orchestrates hashing, atomic copy, extraction, cover storage, persistence
/// and version reconciliation. No UI code touches files or provider HTTP.
class ImportService {
  ImportService({
    required this.repository,
    required this.store,
    required this.extractor,
    this.ocrExtractor,
  });

  final BookRepository repository;
  final BookStore store;
  final PdfExtractor extractor;

  /// Optional on-device OCR pipeline. When null (or its engine is unavailable
  /// on this platform) scanned PDFs keep the explicit unsupported recovery.
  final OcrExtractor? ocrExtractor;

  Future<OcrCapability> ocrCapability() async {
    final extractor = ocrExtractor;
    if (extractor == null) return const OcrCapability.unavailable();
    return extractor.capability();
  }

  /// Runs the OCR pipeline for scanned/image-only PDFs, then persists the
  /// extracted result through the same pipeline as text imports.
  Future<ImportResult> importWithOcr(
    PickedPdfFile source, {
    void Function(ImportProgress progress)? onProgress,
    ImportCancellationToken? cancelToken,
  }) {
    return _importSource(
      source,
      useOcr: true,
      onProgress: onProgress,
      cancelToken: cancelToken,
    );
  }

  /// Convenience for tests and local callers with a filesystem path.
  Future<ImportResult> importPath(
    String sourcePath, {
    String? sourceFileName,
    void Function(ImportProgress progress)? onProgress,
    ImportCancellationToken? cancelToken,
  }) {
    return importSource(
      PickedPdfFile(
        name: sourceFileName ?? p.basename(sourcePath),
        path: sourcePath,
      ),
      onProgress: onProgress,
      cancelToken: cancelToken,
    );
  }

  /// Convenience for in-memory PDF bytes (web picker/drop).
  Future<ImportResult> importBytes(
    Uint8List bytes, {
    required String sourceFileName,
    void Function(ImportProgress progress)? onProgress,
    ImportCancellationToken? cancelToken,
  }) {
    return importSource(
      PickedPdfFile(name: sourceFileName, bytes: bytes),
      onProgress: onProgress,
      cancelToken: cancelToken,
    );
  }

  Future<ImportResult> importSource(
    PickedPdfFile source, {
    void Function(ImportProgress progress)? onProgress,
    ImportCancellationToken? cancelToken,
  }) {
    return _importSource(
      source,
      useOcr: false,
      onProgress: onProgress,
      cancelToken: cancelToken,
    );
  }

  Future<ImportResult> _importSource(
    PickedPdfFile source, {
    required bool useOcr,
    void Function(ImportProgress progress)? onProgress,
    ImportCancellationToken? cancelToken,
  }) async {
    void ensureActive() => cancelToken?.throwIfCancelled();
    ensureActive();
    final effectiveName = source.name;
    if (p.extension(effectiveName).toLowerCase() != '.pdf') {
      throw const NotPdfFileException();
    }
    if (source.path == null && source.bytes == null) {
      throw const PdfExtractionFailedException();
    }

    ensureActive();
    onProgress?.call(const ImportProgress(stage: 'Copying'));
    var totalBytes = source.bytes?.length ?? 0;
    final hash = await store.hashPdfSource(
      source,
      onProgress: (processed, total) {
        ensureActive();
        if (total > 0) totalBytes = total;
        onProgress?.call(
          ImportProgress(
            stage: 'Copying',
            bytesCopied: processed,
            totalBytes: totalBytes,
          ),
        );
      },
    );
    ensureActive();

    final existing = await repository.getBook(hash);
    final hadPdf = await store.hasPdf(hash);
    if (existing != null &&
        existing.deletedAt == null &&
        hadPdf &&
        existing.localPdfPath != null) {
      // Duplicate import: discard the new copy and open the existing book.
      ensureActive();
      onProgress?.call(const ImportProgress(stage: 'Done'));
      return ImportResult(
        bookId: hash,
        title: existing.title,
        author: existing.author,
        duplicate: true,
        pageCount: existing.pageCount,
      );
    }

    ensureActive();
    final copiedPath = await store.storePdfSource(source, hash);
    final createdCopy = !hadPdf;
    var coverPathSet = false;
    var persisted = false;

    try {
      ensureActive();
      final storedSource = await store.resolvePdfSource(
        hash,
        name: effectiveName,
      );
      final ExtractionResult result;
      if (useOcr) {
        final ocr = ocrExtractor;
        if (ocr == null) throw const OcrUnavailableException();
        final capability = await ocr.capability();
        if (!capability.available) {
          throw OcrUnavailableException(capability.note);
        }
        ensureActive();
        result = await ocr.extractSource(
          storedSource,
          sourceFileName: effectiveName,
          cancelToken: cancelToken,
          onProgress: (progress) {
            ensureActive();
            onProgress?.call(
              ImportProgress(
                stage: progress.stage,
                page: progress.page,
                pageCount: progress.pageCount,
                bytesCopied: totalBytes,
                totalBytes: totalBytes,
                ocr: true,
              ),
            );
          },
        );
      } else {
        result = await extractor.extractSource(
          storedSource,
          sourceFileName: effectiveName,
          onProgress: (progress) {
            ensureActive();
            onProgress?.call(
              ImportProgress(
                stage: progress.stage,
                page: progress.page,
                pageCount: progress.pageCount,
                bytesCopied: progress.stage == 'Reading pages' ? totalBytes : 0,
                totalBytes: totalBytes,
              ),
            );
          },
        );
      }
      ensureActive();

      String? coverPath;
      final coverBytes = result.coverJpeg;
      if (coverBytes != null) {
        coverPath = await store.storeCoverBytes(coverBytes, hash);
        coverPathSet = true;
      } else {
        await store.deleteCover(hash);
        coverPath = null;
      }

      ensureActive();
      final persistedResult = await _storeFigures(
        result,
        hash,
        ensureActive: ensureActive,
      );
      ensureActive();
      await repository.persistExtraction(
        hash: hash,
        result: persistedResult,
        sourceFileName: effectiveName,
        localPdfPath: copiedPath,
        coverPath: coverPath,
        extractionVersion: kExtractionVersion,
      );
      persisted = true;
      ensureActive();

      onProgress?.call(
        ImportProgress(
          stage: 'Done',
          page: result.pageCount,
          pageCount: result.pageCount,
          bytesCopied: totalBytes,
          totalBytes: totalBytes,
        ),
      );
      return ImportResult(
        bookId: hash,
        title: result.title,
        author: result.author,
        duplicate: false,
        pageCount: result.pageCount,
      );
    } on ImportCancelledException {
      await _cleanupCancelledImport(
        hash: hash,
        createdCopy: createdCopy,
        hadExistingRow: existing != null,
        persisted: persisted,
        coverTouched: coverPathSet,
      );
      rethrow;
    } catch (_) {
      // Do not leave orphaned assets when extraction or persistence rejects.
      if (createdCopy && (existing == null || existing.localPdfPath == null)) {
        await store.deletePdf(hash);
      }
      if (coverPathSet) {
        await store.deleteCover(hash);
      }
      await store.deleteFigureImagesForBook(hash);
      // The extractor may wrap a cancellation thrown from its progress
      // callback; report cancellation distinctly once cleanup has run.
      if (cancelToken?.isCancelled ?? false) {
        throw const ImportCancelledException();
      }
      rethrow;
    }
  }

  Future<void> _cleanupCancelledImport({
    required String hash,
    required bool createdCopy,
    required bool hadExistingRow,
    required bool persisted,
    required bool coverTouched,
  }) async {
    try {
      if (persisted) {
        if (hadExistingRow) {
          await repository.removeLocalBookData(hash);
        } else {
          await repository.purgeLocalBook(hash);
        }
        return;
      }
      if (createdCopy) await store.deletePdf(hash);
      if (coverTouched) await store.deleteCover(hash);
      await store.deleteFigureImagesForBook(hash);
    } catch (_) {
      // Cleanup is best-effort; the original cancellation still wins.
    }
  }

  /// Re-extracts a book whose stored extraction version differs from
  /// [kExtractionVersion] and maps the previous reading position by source page
  /// and nearest paragraph text instead of resetting to the start.
  Future<bool> reconcileExtractionIfNeeded(String bookId) async {
    final book = await repository.getBook(bookId);
    if (book == null || book.localPdfPath == null) return false;
    if (book.extractionVersion == kExtractionVersion) return false;
    if (!await store.hasPdf(bookId)) return false;

    final oldPosition = await repository.getReadingPosition(bookId);
    String? oldText;
    int? oldSourcePage;
    if (oldPosition != null) {
      final oldParagraphs = await repository.getParagraphs(bookId);
      for (final paragraph in oldParagraphs) {
        if (paragraph.id == oldPosition.paragraphId) {
          oldText = paragraph.content;
          oldSourcePage = paragraph.sourcePage;
          break;
        }
      }
    }

    final source = await store.resolvePdfSource(
      bookId,
      name: book.sourceFileName,
    );
    final result = await extractor.extractSource(
      source,
      sourceFileName: book.sourceFileName,
    );
    String? coverPath = book.coverPath;
    if (result.coverJpeg != null) {
      coverPath = await store.storeCoverBytes(result.coverJpeg!, bookId);
    }
    final persistedResult = await _storeFigures(result, bookId);
    await repository.persistExtraction(
      hash: bookId,
      result: persistedResult,
      sourceFileName: book.sourceFileName,
      localPdfPath: book.localPdfPath!,
      coverPath: coverPath,
      extractionVersion: kExtractionVersion,
    );
    // Re-extraction refreshes content extraction, never the reader's edited
    // title/author metadata.
    if (book.title.trim().isNotEmpty &&
        (book.title != result.title || book.author != result.author)) {
      await repository.updateBookMetadata(
        bookId: bookId,
        title: book.title,
        author: book.author,
      );
    }

    if (oldPosition != null && oldText != null) {
      final remapped = remapPosition(
        oldParagraphText: oldText,
        oldSourcePage: oldSourcePage ?? 1,
        oldCharOffset: oldPosition.charOffset,
        newParagraphs: [
          for (final paragraph in result.paragraphs)
            PositionParagraph(
              id: paragraph.id,
              chapterId: paragraph.chapterId,
              text: paragraph.text,
              sourcePage: paragraph.sourcePage,
            ),
        ],
      );
      await repository.saveReadingPosition(
        bookId: bookId,
        chapterId: remapped.chapterId,
        paragraphId: remapped.paragraphId,
        charOffset: remapped.charOffset,
        percent: oldPosition.percent,
        finished: oldPosition.finished,
      );
    }
    return true;
  }

  /// Persists extracted figure bytes in the device-local store and returns a
  /// result whose figures carry their relative image paths. Assets are never
  /// uploaded to Supabase.
  Future<ExtractionResult> _storeFigures(
    ExtractionResult result,
    String hash, {
    void Function()? ensureActive,
  }) async {
    await store.deleteFigureImagesForBook(hash);
    if (result.figures.isEmpty) return result;
    final figures = <ExtractedFigure>[];
    for (final figure in result.figures) {
      ensureActive?.call();
      final bytes = figure.imageBytes;
      if (bytes == null || bytes.isEmpty) {
        figures.add(figure);
        continue;
      }
      final relative = await store.storeFigureBytes(bytes, hash, figure.id);
      figures.add(figure.copyWith(relativeImagePath: relative));
    }
    return ExtractionResult(
      title: result.title,
      author: result.author,
      pageCount: result.pageCount,
      chapters: result.chapters,
      paragraphs: result.paragraphs,
      tocEntries: result.tocEntries,
      coverJpeg: result.coverJpeg,
      paragraphLayouts: result.paragraphLayouts,
      figures: figures,
    );
  }

  /// Computes whole-book progress from a paragraph's global order index.
  static double progressPercent(int orderIndex, int totalParagraphs) {
    if (totalParagraphs <= 0) return 0;
    return ((orderIndex + 1) / totalParagraphs).clamp(0.0, 1.0);
  }
}

final importServiceProvider = Provider<ImportService>(
  (ref) => ImportService(
    repository: ref.watch(bookRepositoryProvider),
    store: ref.watch(bookStoreProvider),
    extractor: ref.watch(pdfExtractorProvider),
  ),
);
