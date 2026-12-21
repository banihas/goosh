import 'package:flutter/foundation.dart';

import 'paragraph_layout.dart';

/// Current stored extraction schema version. Opening a book whose stored
/// version differs triggers re-extraction and position remapping.
const int kExtractionVersion = 4;

/// Paragraph kinds persisted in `Paragraphs.kind`.
enum ParagraphKind {
  body('body'),
  heading('heading'),
  quote('quote'),
  listItem('listItem'),
  code('code'),
  pagePlaceholder('pagePlaceholder');

  const ParagraphKind(this.wireName);
  final String wireName;

  static ParagraphKind fromWire(String value) => ParagraphKind.values
      .firstWhere((k) => k.wireName == value, orElse: () => ParagraphKind.body);
}

class ExtractedChapter {
  const ExtractedChapter({
    required this.id,
    required this.title,
    required this.orderIndex,
    required this.startPage,
  });

  final String id;
  final String title;
  final int orderIndex;
  final int startPage;
}

class ExtractedParagraph {
  const ExtractedParagraph({
    required this.id,
    required this.chapterId,
    required this.orderIndex,
    required this.kind,
    required this.text,
    required this.sourcePage,
  });

  final String id;
  final String chapterId;
  final int orderIndex;
  final ParagraphKind kind;
  final String text;
  final int sourcePage;
}

class ExtractedTocEntry {
  const ExtractedTocEntry({
    required this.id,
    required this.parentId,
    required this.title,
    required this.depth,
    required this.orderIndex,
    required this.targetChapterId,
    required this.targetParagraphId,
  });

  final String id;
  final String? parentId;
  final String title;
  final int depth;
  final int orderIndex;
  final String targetChapterId;
  final String targetParagraphId;
}

/// Persisted layout/classification metadata for one extracted paragraph.
@immutable
class ExtractedParagraphLayout {
  const ExtractedParagraphLayout({
    required this.paragraphId,
    required this.layout,
  });

  final String paragraphId;
  final ParagraphLayout layout;
}

/// One extracted inline figure (raster image object or clipped vector region).
@immutable
class ExtractedFigure {
  const ExtractedFigure({
    required this.id,
    required this.chapterId,
    required this.orderIndex,
    required this.sourcePage,
    required this.left,
    required this.top,
    required this.width,
    required this.height,
    required this.intrinsicWidth,
    required this.intrinsicHeight,
    required this.kind,
    required this.label,
    this.beforeParagraphId,
    this.captionParagraphId,
    this.imageBytes,
    this.relativeImagePath,
    this.structural = const {},
  });

  final String id;
  final String chapterId;
  final int orderIndex;

  /// Paragraph before which this figure is inserted in reflowed reading order.
  final String? beforeParagraphId;
  final int sourcePage;

  /// Normalized upright page bounds (0..1, origin top-left).
  final double left;
  final double top;
  final double width;
  final double height;

  final int intrinsicWidth;
  final int intrinsicHeight;

  /// `raster` for embedded image objects, `vector` for clipped page regions.
  final String kind;
  final String label;
  final String? captionParagraphId;

  /// Encoded image bytes produced during extraction; stored device-locally.
  final Uint8List? imageBytes;

  /// Relative device-local path assigned when figure bytes are persisted.
  final String? relativeImagePath;

  final Set<StructuralCategory> structural;

  ExtractedFigure copyWith({String? relativeImagePath}) {
    return ExtractedFigure(
      id: id,
      chapterId: chapterId,
      orderIndex: orderIndex,
      beforeParagraphId: beforeParagraphId,
      sourcePage: sourcePage,
      left: left,
      top: top,
      width: width,
      height: height,
      intrinsicWidth: intrinsicWidth,
      intrinsicHeight: intrinsicHeight,
      kind: kind,
      label: label,
      captionParagraphId: captionParagraphId,
      imageBytes: imageBytes,
      relativeImagePath: relativeImagePath ?? this.relativeImagePath,
      structural: structural,
    );
  }
}

@immutable
class ExtractionResult {
  const ExtractionResult({
    required this.title,
    required this.author,
    required this.pageCount,
    required this.chapters,
    required this.paragraphs,
    required this.tocEntries,
    required this.coverJpeg,
    this.paragraphLayouts = const [],
    this.figures = const [],
  });

  final String title;
  final String author;
  final int pageCount;
  final List<ExtractedChapter> chapters;
  final List<ExtractedParagraph> paragraphs;
  final List<ExtractedTocEntry> tocEntries;

  /// 600-pixel-tall JPEG rendering of page 1, or null when rendering failed.
  final Uint8List? coverJpeg;

  /// Layout metadata for paragraphs with geometry/classification evidence.
  final List<ExtractedParagraphLayout> paragraphLayouts;

  /// Inline figures in reading order (device-local assets, never synced).
  final List<ExtractedFigure> figures;
}

/// Progress reported while a PDF is extracted.
class ExtractionProgress {
  const ExtractionProgress({
    required this.stage,
    required this.page,
    required this.pageCount,
  });

  final String stage;
  final int page;
  final int pageCount;
}

sealed class ExtractionException implements Exception {
  const ExtractionException(this.message);

  /// User-facing message shown in the import error dialog.
  final String message;

  @override
  String toString() => '$runtimeType: $message';
}

class PasswordProtectedPdfException extends ExtractionException {
  const PasswordProtectedPdfException([
    super.message =
        "This PDF is password-protected. Remove its password and try again.",
  ]);
}

class ScannedPdfException extends ExtractionException {
  const ScannedPdfException({
    this.pageCount,
    String message =
        "This looks like a scanned or image-only PDF. You can read it with "
        "on-device OCR when available, or choose a text-based PDF.",
  }) : super(message);

  final int? pageCount;
}

class InsufficientTextPdfException extends ExtractionException {
  const InsufficientTextPdfException({
    this.pageCount,
    String message =
        "This PDF doesn't contain enough selectable text to import. You can "
        "try on-device OCR when available, or choose a text-based PDF.",
  }) : super(message);

  final int? pageCount;
}

/// Raised when no local OCR engine is available on this platform/build.
class OcrUnavailableException extends ExtractionException {
  const OcrUnavailableException([
    super.message =
        "On-device OCR isn't available in this build or browser. Text-based "
        "PDFs still import normally.",
  ]);
}

/// Raised when a scanned PDF exceeds the bounded local OCR page limit.
class OcrPageLimitException extends ExtractionException {
  const OcrPageLimitException({required this.maxPages, this.pageCount})
    : super(
        'This scanned PDF has ${pageCount ?? 'more than $maxPages'} pages. '
        'On-device OCR is limited to the first $maxPages pages to keep '
        'memory and processing bounded.',
      );

  final int maxPages;
  final int? pageCount;
}

/// Raised when a page cannot be rasterized or the local OCR engine fails.
class OcrFailedException extends ExtractionException {
  const OcrFailedException([
    super.message =
        "On-device OCR couldn't read this PDF. Try a clearer scan, retry, or "
        "choose another file.",
  ]);
}

/// Raised when OCR runs but no readable text is found in any page.
class OcrNoTextException extends ExtractionException {
  const OcrNoTextException([
    super.message =
        "On-device OCR couldn't find readable text in this PDF. Try a clearer, "
        "upright scan or choose another file.",
  ]);
}

class PdfExtractionFailedException extends ExtractionException {
  const PdfExtractionFailedException([
    super.message = "Couldn't read this PDF. It may be damaged or use an unsupported format.",
  ]);
}

class NotPdfFileException extends ExtractionException {
  const NotPdfFileException([
    super.message = 'Only PDF files can be imported into Goosh.',
  ]);
}
