import 'dart:async';

import '../../data/book_repository.dart';
import '../../data/database.dart';
import 'annotation_export.dart';
import 'book_search.dart';

/// Central annotation export data builder shared by the reader export sheet,
/// Library/Settings actions, and the command palette. Reads only local SQLite
/// rows and never touches the network.
Future<AnnotationExportData> loadAnnotationExportData({
  required BookRepository repository,
  required String bookId,
  DateTime? now,
}) async {
  final book = await repository.getBook(bookId);
  final chapters = await repository.getChapters(bookId);
  final paragraphs = await repository.getParagraphs(bookId);
  final figures = await repository.getFigures(bookId);
  final highlights = await repository.getAllHighlights(bookId: bookId);
  final notes = await repository.getNotes(bookId);
  final bookmarks = await repository.getBookmarks(bookId);
  final imageHighlights = await repository.getImageHighlights(bookId);
  final reading = await repository.getReadingPosition(bookId);
  final listening = await repository.getListeningPosition(bookId);

  final chapterTitles = {for (final chapter in chapters) chapter.id: chapter.title};
  final paragraphById = {for (final paragraph in paragraphs) paragraph.id: paragraph};
  final figureById = {for (final figure in figures) figure.id: figure};

  String snippetFor(String paragraphId, int start, int end) {
    final paragraph = paragraphById[paragraphId];
    if (paragraph == null) return '';
    return searchSnippet(paragraph.content, start, end);
  }

  String chapterForParagraph(String paragraphId) {
    final paragraph = paragraphById[paragraphId];
    if (paragraph == null) return '';
    return chapterTitles[paragraph.chapterId] ?? '';
  }

  ExportPosition? position({
    required String paragraphId,
    required int charOffset,
    required double percent,
    bool finished = false,
  }) {
    if (!paragraphById.containsKey(paragraphId)) return null;
    return ExportPosition(
      chapterTitle: chapterForParagraph(paragraphId),
      paragraphId: paragraphId,
      charOffset: charOffset,
      percent: percent,
      finished: finished,
    );
  }

  final activeHighlights = highlights
      .where((highlight) => highlight.deletedAt == null)
      .toList()
    ..sort((a, b) => a.createdAt.compareTo(b.createdAt));

  return AnnotationExportData(
    bookTitle: book?.title ?? 'Untitled',
    bookAuthor: book?.author ?? '',
    exportedAt: (now ?? DateTime.now()).toUtc(),
    highlights: [
      for (final highlight in activeHighlights)
        ExportHighlight(
          id: highlight.id,
          chapterTitle: chapterTitles[highlight.chapterId] ?? '',
          paragraphId: highlight.paragraphId,
          startOffset: highlight.startOffset,
          endOffset: highlight.endOffset,
          text: snippetFor(
            highlight.paragraphId,
            highlight.startOffset,
            highlight.endOffset,
          ),
          createdAt: highlight.createdAt,
        ),
    ],
    notes: [
      for (final note in notes)
        ExportNote(
          id: note.id,
          chapterTitle: chapterTitles[note.chapterId] ?? '',
          paragraphId: note.paragraphId,
          startOffset: note.startOffset,
          endOffset: note.endOffset,
          context: snippetFor(note.paragraphId, note.startOffset, note.endOffset),
          text: note.content,
          createdAt: note.createdAt,
          updatedAt: note.updatedAt,
        ),
    ],
    bookmarks: [
      for (final bookmark in bookmarks)
        ExportBookmark(
          id: bookmark.id,
          chapterTitle: chapterTitles[bookmark.chapterId] ?? '',
          paragraphId: bookmark.paragraphId,
          charOffset: bookmark.charOffset,
          snippet: snippetFor(
            bookmark.paragraphId,
            bookmark.charOffset,
            bookmark.charOffset,
          ),
          createdAt: bookmark.createdAt,
        ),
    ],
    imageHighlights: [
      for (final highlight in imageHighlights)
        ExportImageHighlight(
          id: highlight.id,
          targetKind: highlight.targetKind,
          figureId: highlight.figureId,
          pageNumber: highlight.pageNumber,
          left: highlight.left,
          top: highlight.top,
          width: highlight.width,
          height: highlight.height,
          label: _imageHighlightLabel(highlight, figureById),
          note: highlight.note,
          createdAt: highlight.createdAt,
          updatedAt: highlight.updatedAt,
        ),
    ],
    readingPosition: reading == null
        ? null
        : position(
            paragraphId: reading.paragraphId,
            charOffset: reading.charOffset,
            percent: reading.percent,
            finished: reading.finished,
          ),
    listeningPosition: listening == null
        ? null
        : position(
            paragraphId: listening.paragraphId,
            charOffset: listening.charOffset,
            percent: listening.percent,
          ),
  );
}

String _imageHighlightLabel(
  ImageHighlight highlight,
  Map<String, Figure> figureById,
) {
  final figureId = highlight.figureId;
  if (figureId == null) return '';
  final figure = figureById[figureId];
  final label = figure?.label.trim() ?? '';
  return label.isEmpty ? 'Figure' : label;
}

/// Convenience file name for a book's annotation export.
String annotationExportFileName(String bookTitle, AnnotationExportFormat format) {
  return '${exportFileBaseName(bookTitle)}-annotations.${format.extension}';
}

/// Serializes [data] using the requested [format] and scope flags.
String serializeAnnotationExport(
  AnnotationExportData data,
  AnnotationExportFormat format, {
  bool includeHighlights = true,
  bool includeNotes = true,
  bool includeBookmarks = true,
  bool includeImageHighlights = true,
  bool includePositions = true,
}) {
  switch (format) {
    case AnnotationExportFormat.markdown:
      return buildAnnotationMarkdown(
        data,
        includeHighlights: includeHighlights,
        includeNotes: includeNotes,
        includeBookmarks: includeBookmarks,
        includeImageHighlights: includeImageHighlights,
        includePositions: includePositions,
      );
    case AnnotationExportFormat.plainText:
      return buildAnnotationPlainText(
        data,
        includeHighlights: includeHighlights,
        includeNotes: includeNotes,
        includeBookmarks: includeBookmarks,
        includeImageHighlights: includeImageHighlights,
        includePositions: includePositions,
      );
    case AnnotationExportFormat.html:
      return buildAnnotationHtml(
        data,
        includeHighlights: includeHighlights,
        includeNotes: includeNotes,
        includeBookmarks: includeBookmarks,
        includeImageHighlights: includeImageHighlights,
        includePositions: includePositions,
      );
    case AnnotationExportFormat.json:
      return buildAnnotationJson(
        data,
        includeHighlights: includeHighlights,
        includeNotes: includeNotes,
        includeBookmarks: includeBookmarks,
        includeImageHighlights: includeImageHighlights,
        includePositions: includePositions,
      );
  }
}
