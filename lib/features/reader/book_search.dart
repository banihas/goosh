import 'package:flutter/foundation.dart';

import '../../data/database.dart';
import '../extraction/extraction_types.dart';

/// One case-insensitive text match inside a book paragraph.
@immutable
class BookSearchMatch {
  const BookSearchMatch({
    required this.paragraphId,
    required this.chapterId,
    required this.chapterTitle,
    required this.startOffset,
    required this.endOffset,
    required this.snippet,
  });

  final String paragraphId;
  final String chapterId;
  final String chapterTitle;
  final int startOffset;
  final int endOffset;
  final String snippet;

  @override
  bool operator ==(Object other) =>
      other is BookSearchMatch &&
      other.paragraphId == paragraphId &&
      other.startOffset == startOffset &&
      other.endOffset == endOffset;

  @override
  int get hashCode => Object.hash(paragraphId, startOffset, endOffset);
}

@immutable
class BookSearchResult {
  const BookSearchResult({
    required this.matches,
    required this.totalCount,
    required this.truncated,
  });

  const BookSearchResult.empty()
    : matches = const [],
      totalCount = 0,
      truncated = false;

  final List<BookSearchMatch> matches;
  final int totalCount;

  /// True when the match list is bounded below [totalCount].
  final bool truncated;
}

/// Searches extracted paragraph text case-insensitively. Matches are bounded
/// to [limit] while [totalCount] reports the full count.
BookSearchResult searchParagraphs({
  required List<Paragraph> paragraphs,
  required String query,
  required Map<String, String> chapterTitles,
  int limit = 100,
}) {
  final needle = query.trim().toLowerCase();
  if (needle.isEmpty || limit <= 0) return const BookSearchResult.empty();
  final matches = <BookSearchMatch>[];
  var total = 0;
  for (final paragraph in paragraphs) {
    if (ParagraphKind.fromWire(paragraph.kind) ==
        ParagraphKind.pagePlaceholder) {
      continue;
    }
    final text = paragraph.content;
    final lower = text.toLowerCase();
    var from = 0;
    while (true) {
      final index = lower.indexOf(needle, from);
      if (index < 0) break;
      final end = index + needle.length;
      total++;
      if (matches.length < limit) {
        matches.add(
          BookSearchMatch(
            paragraphId: paragraph.id,
            chapterId: paragraph.chapterId,
            chapterTitle: chapterTitles[paragraph.chapterId] ?? '',
            startOffset: index,
            endOffset: end,
            snippet: searchSnippet(text, index, end),
          ),
        );
      }
      from = end > index ? end : index + 1;
    }
  }
  return BookSearchResult(
    matches: matches,
    totalCount: total,
    truncated: total > matches.length,
  );
}

/// Builds a single-line context snippet around [start]..[end], bounded around
/// the match with ellipses when truncated.
String searchSnippet(
  String text,
  int start,
  int end, {
  int contextBefore = 36,
  int contextAfter = 64,
}) {
  final safeStart = start.clamp(0, text.length);
  final safeEnd = end.clamp(safeStart, text.length);
  final from = (safeStart - contextBefore).clamp(0, text.length);
  final to = (safeEnd + contextAfter).clamp(0, text.length);
  final body = text.substring(from, to).replaceAll(RegExp(r'\s+'), ' ').trim();
  final prefix = from > 0 ? '…' : '';
  final suffix = to < text.length ? '…' : '';
  return '$prefix$body$suffix';
}
