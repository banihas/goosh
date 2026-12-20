import 'dart:convert';

import 'package:crypto/crypto.dart';

import '../../data/database.dart';
import '../extraction/extraction_types.dart';
import 'tts_models.dart';

const int kTtsMaxSegmentChars = 1200;

/// Splits text longer than [maxChars] at sentence boundaries, then word
/// boundaries. Shorter text stays whole so paragraph pauses remain natural.
List<({int start, int end})> splitTextOffsets(
  String text, {
  int maxChars = kTtsMaxSegmentChars,
}) {
  if (text.trim().isEmpty) return const [];
  if (text.length <= maxChars) {
    return [(start: 0, end: text.length)];
  }
  final result = <({int start, int end})>[];
  var cursor = 0;
  final length = text.length;
  while (cursor < length) {
    while (cursor < length && _isWhitespace(text[cursor])) {
      cursor++;
    }
    if (cursor >= length) break;
    var end = cursor + maxChars;
    if (end >= length) {
      end = length;
    } else {
      final sentenceBreak = _lastSentenceBreak(text, cursor, end);
      if (sentenceBreak != null && sentenceBreak > cursor) {
        end = sentenceBreak;
      } else {
        final wordBreak = _lastWordBreak(text, cursor, end);
        if (wordBreak != null && wordBreak > cursor) {
          end = wordBreak;
        }
      }
    }
    var trimmedEnd = end;
    while (trimmedEnd > cursor && _isWhitespace(text[trimmedEnd - 1])) {
      trimmedEnd--;
    }
    if (trimmedEnd <= cursor) {
      // No usable boundary; make forward progress up to the hard limit.
      trimmedEnd = (cursor + maxChars).clamp(cursor + 1, length);
    }
    result.add((start: cursor, end: trimmedEnd));
    cursor = trimmedEnd;
  }
  return result;
}

bool _isWhitespace(String ch) =>
    ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t' || ch == '\u00A0';

bool _isSentenceEnd(String ch) =>
    ch == '.' || ch == '!' || ch == '?' || ch == '\u2026';

bool _isClosingQuote(String ch) =>
    ch == '"' || ch == "'" || ch == '\u201D' || ch == '\u2019' || ch == ')';

int? _lastSentenceBreak(String text, int start, int limitEnd) {
  // limitEnd is exclusive maximum end; inspect characters up to limitEnd-1.
  for (var i = limitEnd - 1; i >= start; i--) {
    if (!_isSentenceEnd(text[i])) continue;
    var j = i + 1;
    while (j < text.length &&
        j < limitEnd + 8 &&
        _isClosingQuote(text[j])) {
      j++;
    }
    if (j >= text.length || _isWhitespace(text[j])) {
      return j > limitEnd ? limitEnd : j;
    }
  }
  return null;
}

int? _lastWordBreak(String text, int start, int limitEnd) {
  for (var i = limitEnd - 1; i > start; i--) {
    if (_isWhitespace(text[i])) return i;
  }
  return null;
}

/// Builds TTS segments for a book's paragraphs in reading order. Placeholder
/// paragraphs (`Page N`) are skipped because they are not document content.
List<TtsSegment> buildTtsSegments({
  required List<Paragraph> paragraphs,
  required Map<String, String> chapterTitlesById,
}) {
  final segments = <TtsSegment>[];
  final ordered = [...paragraphs]..sort((a, b) => a.orderIndex.compareTo(b.orderIndex));
  for (final paragraph in ordered) {
    final kind = ParagraphKind.fromWire(paragraph.kind);
    if (kind == ParagraphKind.pagePlaceholder) continue;
    final chapterTitle = chapterTitlesById[paragraph.chapterId] ?? '';
    final content = paragraph.content;
    for (final range in splitTextOffsets(content)) {
      final text = content.substring(range.start, range.end);
      if (text.trim().isEmpty) continue;
      segments.add(
        TtsSegment(
          id: '${paragraph.id}:${range.start}-${range.end}',
          paragraphId: paragraph.id,
          chapterId: paragraph.chapterId,
          chapterTitle: chapterTitle,
          sourcePage: paragraph.sourcePage,
          startOffset: range.start,
          endOffset: range.end,
          text: text,
        ),
      );
    }
  }
  return segments;
}

/// Cache key: SHA-256 over `v1\n<providerId>\n<modelId>\n<voiceId or "">\nmp3\n<text>`.
/// Playback speed is intentionally excluded because the player applies it.
String ttsCacheKey({
  required String providerId,
  required String modelId,
  required String? voiceId,
  required String text,
}) {
  final payload = 'v1\n$providerId\n$modelId\n${voiceId ?? ''}\nmp3\n$text';
  return sha256.convert(utf8.encode(payload)).toString();
}
