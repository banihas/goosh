import 'package:flutter/foundation.dart';

/// Current stored extraction schema version. Opening a book whose stored
/// version differs triggers re-extraction and position remapping.
const int kExtractionVersion = 1;

/// Paragraph kinds persisted in `Paragraphs.kind`.
enum ParagraphKind {
  body('body'),
  heading('heading'),
  quote('quote'),
  listItem('listItem'),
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
  });

  final String title;
  final String author;
  final int pageCount;
  final List<ExtractedChapter> chapters;
  final List<ExtractedParagraph> paragraphs;
  final List<ExtractedTocEntry> tocEntries;

  /// 600-pixel-tall JPEG rendering of page 1, or null when rendering failed.
  final Uint8List? coverJpeg;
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
  const ScannedPdfException([
    super.message =
        "This looks like a scanned or image-only PDF. PageVoice needs "
        "text-based PDFs, and OCR isn't supported.",
  ]);
}

class InsufficientTextPdfException extends ExtractionException {
  const InsufficientTextPdfException([
    super.message =
        "This PDF doesn't contain enough selectable text to import. "
        "PageVoice supports text-based PDFs only.",
  ]);
}

class PdfExtractionFailedException extends ExtractionException {
  const PdfExtractionFailedException([
    super.message =
        "Couldn't read this PDF. It may be damaged or use an unsupported format.",
  ]);
}

class NotPdfFileException extends ExtractionException {
  const NotPdfFileException([
    super.message = 'Only PDF files can be imported into PageVoice.',
  ]);
}
