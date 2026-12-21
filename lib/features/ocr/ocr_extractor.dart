import 'dart:typed_data';

import 'package:path/path.dart' as p;

import '../../data/pdf_source.dart';
import '../extraction/extraction_types.dart';
import '../extraction/pdf_metadata.dart';
import '../import/import_service.dart';
import '../reader/page_rasterizer.dart';
import 'ocr_engine.dart';

/// Runs fully local OCR over a scanned/image-only PDF, producing the same
/// chapters/paragraphs/TOC/cover extraction model used by text-based imports.
///
/// Rasterization is bounded per page (memory is released after each page) and
/// imports are limited to [maxOcrPages]. Cancellation is checked between pages
/// and after recognition; [ImportService] cleans up any partial assets.
class OcrExtractor {
  OcrExtractor({
    required this.rasterizer,
    required this.engine,
    PdfMetadataReader? metadataReader,
  }) : _metadataReader = metadataReader ?? const PdfMetadataReader();

  static const int maxOcrPages = 120;
  static const int ocrPageMaxWidth = 1400;
  static const int coverMaxWidth = 420;

  final PdfPageRasterizer rasterizer;
  final OcrEngine engine;
  final PdfMetadataReader _metadataReader;

  Future<OcrCapability> capability() async {
    bool available;
    try {
      available = await engine.isAvailable();
    } catch (_) {
      available = false;
    }
    if (available) {
      return OcrCapability(
        available: true,
        engineLabel: engine.label,
        note: engine.note,
        maxPages: maxOcrPages,
      );
    }
    final note = engine.id == 'unavailable'
        ? engine.note
        : '${engine.label} is not available in this browser or build. '
              'Text-based PDFs still import normally.';
    return OcrCapability(
      available: false,
      engineLabel: 'Unavailable',
      note: note,
      maxPages: maxOcrPages,
    );
  }

  Future<ExtractionResult> extractSource(
    PickedPdfFile source, {
    required String sourceFileName,
    void Function(ExtractionProgress progress)? onProgress,
    ImportCancellationToken? cancelToken,
  }) async {
    void ensureActive() => cancelToken?.throwIfCancelled();
    ensureActive();
    if (!await engine.isAvailable()) {
      throw const OcrUnavailableException();
    }
    ensureActive();

    final pageCount = await rasterizer.pageCount(source);
    if (pageCount == null || pageCount <= 0) {
      throw const PdfExtractionFailedException();
    }
    if (pageCount > maxOcrPages) {
      throw OcrPageLimitException(
        maxPages: maxOcrPages,
        pageCount: pageCount,
      );
    }

    PdfMetadata metadata = const PdfMetadata();
    final bytes = source.bytes;
    if (bytes != null) {
      try {
        metadata = await _metadataReader.readBytes(bytes);
      } catch (_) {
        metadata = const PdfMetadata();
      }
    }
    final cleanTitle = metadata.title?.trim();
    final fileBase = p.basenameWithoutExtension(sourceFileName).trim();
    final title = cleanTitle != null && cleanTitle.isNotEmpty
        ? cleanTitle
        : (fileBase.isEmpty ? 'Scanned PDF' : fileBase);
    final author = metadata.author?.trim() ?? '';

    final pageTexts = <String?>[];
    var pagesWithText = 0;
    for (var page = 1; page <= pageCount; page++) {
      ensureActive();
      onProgress?.call(
        ExtractionProgress(
          stage: 'Reading pages',
          page: page,
          pageCount: pageCount,
        ),
      );
      final rendered = await rasterizer.renderPage(
        source,
        page,
        maxWidth: ocrPageMaxWidth,
      );
      ensureActive();
      if (rendered == null) {
        pageTexts.add(null);
        continue;
      }
      OcrRecognizedPage recognized;
      try {
        recognized = await engine.recognizePage(
          rendered.jpegBytes,
          pageNumber: page,
        );
      } on ExtractionException {
        rethrow;
      } catch (_) {
        throw const OcrFailedException();
      }
      ensureActive();
      final text = recognized.text.trim();
      if (text.isEmpty) {
        pageTexts.add(null);
      } else {
        pageTexts.add(text);
        pagesWithText++;
      }
      // Yield between pages so cancellation/UI remains responsive.
      await Future<void>.delayed(Duration.zero);
    }
    ensureActive();

    if (pagesWithText == 0) {
      throw const OcrNoTextException();
    }

    onProgress?.call(
      ExtractionProgress(
        stage: 'Building chapters',
        page: pageCount,
        pageCount: pageCount,
      ),
    );

    // Page-1 cover rendering (best effort; bounded small JPEG).
    Uint8List? coverJpeg;
    try {
      final cover = await rasterizer.renderPage(
        source,
        1,
        maxWidth: coverMaxWidth,
      );
      coverJpeg = cover?.jpegBytes;
    } catch (_) {
      coverJpeg = null;
    }
    ensureActive();

    final chapters = <ExtractedChapter>[];
    final paragraphs = <ExtractedParagraph>[];
    final tocEntries = <ExtractedTocEntry>[];
    var paragraphOrder = 0;
    var tocOrder = 0;
    for (var page = 1; page <= pageCount; page++) {
      final chapterId = 'c${page.toString().padLeft(4, '0')}';
      final rawText = pageTexts[page - 1];
      final parsed = rawText == null
          ? const <String>[]
          : ocrTextToParagraphs(rawText);
      var chapterTitle = 'Page $page';
      String? headingLine;
      var bodyStart = 0;
      if (parsed.isNotEmpty) {
        final first = parsed.first;
        final firstLine = rawText!
            .split(RegExp(r'\r?\n'))
            .map((line) => line.trim())
            .firstWhere((line) => line.isNotEmpty, orElse: () => '');
        final isHeadingLike =
            first.length <= 80 &&
            first == firstLine &&
            (!_endsSentence(first) || first == first.toUpperCase());
        if (isHeadingLike) {
          chapterTitle = first;
          headingLine = first;
          bodyStart = 1;
        }
      }
      chapters.add(
        ExtractedChapter(
          id: chapterId,
          title: chapterTitle,
          orderIndex: page - 1,
          startPage: page,
        ),
      );
      final String headingParagraphId;
      if (parsed.isEmpty) {
        headingParagraphId = _paragraphId(paragraphOrder);
        paragraphs.add(
          ExtractedParagraph(
            id: headingParagraphId,
            chapterId: chapterId,
            orderIndex: paragraphOrder++,
            kind: ParagraphKind.pagePlaceholder,
            text: 'Page $page',
            sourcePage: page,
          ),
        );
      } else {
        headingParagraphId = _paragraphId(paragraphOrder);
        paragraphs.add(
          ExtractedParagraph(
            id: headingParagraphId,
            chapterId: chapterId,
            orderIndex: paragraphOrder++,
            kind: ParagraphKind.heading,
            text: headingLine ?? 'Page $page',
            sourcePage: page,
          ),
        );
        for (var i = bodyStart; i < parsed.length; i++) {
          paragraphs.add(
            ExtractedParagraph(
              id: _paragraphId(paragraphOrder),
              chapterId: chapterId,
              orderIndex: paragraphOrder++,
              kind: ParagraphKind.body,
              text: parsed[i],
              sourcePage: page,
            ),
          );
        }
      }
      tocEntries.add(
        ExtractedTocEntry(
          id: 't${(tocOrder + 1).toString().padLeft(4, '0')}',
          parentId: null,
          title: chapterTitle,
          depth: 0,
          orderIndex: tocOrder++,
          targetChapterId: chapterId,
          targetParagraphId: headingParagraphId,
        ),
      );
    }

    return ExtractionResult(
      title: title,
      author: author,
      pageCount: pageCount,
      chapters: chapters,
      paragraphs: paragraphs,
      tocEntries: tocEntries,
      coverJpeg: coverJpeg,
    );
  }

  static String _paragraphId(int index) =>
      'p${(index + 1).toString().padLeft(6, '0')}';
}

/// Converts raw OCR text into readable paragraph-sized blocks. Preserves blank
/// lines, joins wrap-continued lines, rejoins hyphenated line breaks, and
/// flushes on terminal punctuation or short all-caps headings.
List<String> ocrTextToParagraphs(String rawText) {
  final normalized = rawText.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  final lines = normalized.split('\n');
  final paragraphs = <String>[];
  final buffer = StringBuffer();

  void flush() {
    final text = buffer.toString().replaceAll(RegExp(r'\s+'), ' ').trim();
    if (text.isNotEmpty) paragraphs.add(text);
    buffer.clear();
  }

  for (final rawLine in lines) {
    final line = rawLine.replaceAll(RegExp(r'\s+'), ' ').trim();
    if (line.isEmpty) {
      flush();
      continue;
    }
    if (buffer.isNotEmpty) {
      final previous = buffer.toString();
      if (previous.endsWith('-') &&
          previous.length > 1 &&
          !previous.endsWith(' -')) {
        buffer.clear();
        buffer.write(previous.substring(0, previous.length - 1));
        buffer.write(line);
      } else {
        buffer.write(' ');
        buffer.write(line);
      }
    } else {
      buffer.write(line);
    }
    final looksHeading =
        line.length <= 60 &&
        RegExp(r'[A-Za-z]').hasMatch(line) &&
        line == line.toUpperCase();
    if (_endsSentence(line) || looksHeading) {
      flush();
    }
  }
  flush();
  return paragraphs;
}

bool _endsSentence(String line) {
  var text = line.trimRight();
  while (text.isNotEmpty) {
    final c = text.codeUnitAt(text.length - 1);
    if (c == 0x22 || c == 0x27 || c == 0x29 || c == 0x5D) {
      text = text.substring(0, text.length - 1);
    } else {
      break;
    }
  }
  if (text.isEmpty) return false;
  final c = text.codeUnitAt(text.length - 1);
  return c == 0x2E || c == 0x21 || c == 0x3F;
}
