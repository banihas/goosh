import 'dart:convert';

import 'package:crypto/crypto.dart';

import '../../data/database.dart';
import '../extraction/extraction_types.dart';
import '../extraction/paragraph_layout.dart';
import 'narration_text_filter.dart';
import 'text_filter_settings.dart';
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
    while (j < text.length && j < limitEnd + 8 && _isClosingQuote(text[j])) {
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
///
/// With default [textFilter] every toggle is off and margins are 0, so output
/// is identical to the unfiltered pipeline. Non-default filters apply inline
/// skip rules, structural AI Filter exclusions and margins in one pipeline and
/// attach offset maps so highlights/listen-from-here still target original
/// paragraph spans.
List<TtsSegment> buildTtsSegments({
  required List<Paragraph> paragraphs,
  required Map<String, String> chapterTitlesById,
  Map<String, ParagraphLayout> layouts = const {},
  TextFilterSettings textFilter = TextFilterSettings.defaults,
}) {
  final segments = <TtsSegment>[];
  final ordered = [...paragraphs]
    ..sort((a, b) => a.orderIndex.compareTo(b.orderIndex));
  final filterActive = !textFilter.isDefault;
  for (final paragraph in ordered) {
    final kind = ParagraphKind.fromWire(paragraph.kind);
    if (kind == ParagraphKind.pagePlaceholder) continue;
    final chapterTitle = chapterTitlesById[paragraph.chapterId] ?? '';
    final content = paragraph.content;
    if (!filterActive) {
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
      continue;
    }

    final layout = layouts[paragraph.id] ?? ParagraphLayout.empty;
    if (isParagraphExcludedByAiFilters(layout, textFilter)) continue;
    final filtered = filterParagraphText(
      text: content,
      layout: layout,
      settings: textFilter,
    );
    if (filtered.isEmpty) continue;
    for (final range in splitTextOffsets(filtered.text)) {
      final text = filtered.text.substring(range.start, range.end);
      if (text.trim().isEmpty) continue;
      final ranges = filtered.originalRanges(range.start, range.end);
      if (ranges.isEmpty) continue;
      final firstOriginal = ranges.first.start;
      final lastOriginal = ranges.last.end;
      final localSpans = <TtsOffsetSpan>[];
      for (final run in filtered.runs) {
        final a = range.start > run.filteredStart
            ? range.start
            : run.filteredStart;
        final b = range.end < run.filteredEnd ? range.end : run.filteredEnd;
        if (b <= a || run.originalEnd <= run.originalStart) continue;
        final useOffset =
            (run.originalEnd - run.originalStart) ==
            (run.filteredEnd - run.filteredStart);
        final origA = useOffset
            ? run.originalStart + (a - run.filteredStart)
            : run.originalStart;
        final origB = useOffset
            ? run.originalStart + (b - run.filteredStart)
            : run.originalEnd;
        if (origB <= origA) continue;
        localSpans.add(
          TtsOffsetSpan(
            filteredStart: a - range.start,
            filteredEnd: b - range.start,
            originalStart: origA,
            originalEnd: origB,
          ),
        );
      }
      segments.add(
        TtsSegment(
          id: '${paragraph.id}:${range.start}-${range.end}',
          paragraphId: paragraph.id,
          chapterId: paragraph.chapterId,
          chapterTitle: chapterTitle,
          sourcePage: paragraph.sourcePage,
          startOffset: firstOriginal,
          endOffset: lastOriginal,
          text: text,
          offsetSpans: List.unmodifiable(localSpans),
        ),
      );
    }
  }
  return segments;
}

/// Maps a paragraph-relative original [charOffset] to a segment-local filtered
/// offset. Returns 0 for offsets at or before the segment start and
/// `text.length` for offsets at or past the segment end; returns null when a
/// filtered segment has no span covering the offset.
int? filteredOffsetForOriginalOffset(TtsSegment segment, int charOffset) {
  if (charOffset <= segment.startOffset) return 0;
  if (charOffset >= segment.endOffset) return segment.text.length;
  final text = segment.text;
  if (text.isEmpty) return 0;
  if (segment.offsetSpans.isEmpty) {
    return (charOffset - segment.startOffset).clamp(0, text.length);
  }
  for (final span in segment.offsetSpans) {
    if (span.isGap) continue;
    if (charOffset >= span.originalStart && charOffset < span.originalEnd) {
      final spanFiltered = span.filteredEnd - span.filteredStart;
      final spanOriginal = span.originalEnd - span.originalStart;
      final local = spanOriginal == spanFiltered
          ? span.filteredStart + (charOffset - span.originalStart)
          : span.filteredStart;
      return local.clamp(0, text.length);
    }
  }
  // Intersect with the next mapped span if the offset fell inside a removed
  // gap; otherwise start at the first kept span.
  for (final span in segment.offsetSpans) {
    if (span.isGap) continue;
    if (span.originalEnd > charOffset) {
      return span.filteredStart.clamp(0, text.length);
    }
  }
  return null;
}

/// Trims a segment to begin at segment-local filtered offset [localStart].
/// When [localStart] <= 0 the original segment is returned unchanged.
TtsSegment trimTtsSegmentToFilteredOffset(TtsSegment segment, int localStart) {
  final text = segment.text;
  if (text.isEmpty) return segment;
  var local = localStart.clamp(0, text.length);
  while (local < text.length &&
      (text[local] == ' ' ||
          text[local] == '\n' ||
          text[local] == '\r' ||
          text[local] == '\t')) {
    local++;
  }
  if (local <= 0) return segment;
  if (local >= text.length) return segment;

  int newStartOffset;
  List<TtsOffsetSpan> newSpans = const [];
  if (segment.offsetSpans.isEmpty) {
    newStartOffset = segment.startOffset + local;
  } else {
    int? firstMappedStart;
    final spans = <TtsOffsetSpan>[];
    for (final span in segment.offsetSpans) {
      if (span.isGap) continue;
      if (span.filteredEnd <= local) continue;
      final clampedFilteredStart = span.filteredStart < local
          ? local
          : span.filteredStart;
      final spanFiltered = span.filteredEnd - span.filteredStart;
      final spanOriginal = span.originalEnd - span.originalStart;
      final originalStart = spanOriginal == spanFiltered
          ? span.originalStart + (clampedFilteredStart - span.filteredStart)
          : span.originalStart;
      firstMappedStart ??= originalStart;
      final originalEnd = span.originalEnd;
      if (originalEnd <= originalStart) continue;
      spans.add(
        TtsOffsetSpan(
          filteredStart: clampedFilteredStart - local,
          filteredEnd: span.filteredEnd - local,
          originalStart: originalStart,
          originalEnd: originalEnd,
        ),
      );
    }
    newStartOffset = firstMappedStart ?? segment.startOffset + local;
    newSpans = List.unmodifiable(spans);
  }
  final trimmedText = text.substring(local);
  return TtsSegment(
    id: '${segment.paragraphId}:$newStartOffset-${segment.endOffset}',
    paragraphId: segment.paragraphId,
    chapterId: segment.chapterId,
    chapterTitle: segment.chapterTitle,
    sourcePage: segment.sourcePage,
    startOffset: newStartOffset,
    endOffset: segment.endOffset,
    text: trimmedText,
    offsetSpans: newSpans,
  );
}

/// Trims a segment so playback can begin at [charOffset] (paragraph-relative
/// original offset) instead of replaying earlier text in the same segment.
/// Returns null when the offset is at or before the segment start or outside it.
TtsSegment? trimTtsSegmentToOffset(TtsSegment segment, int charOffset) {
  if (charOffset <= segment.startOffset ||
      !segment.containsOriginalOffset(charOffset)) {
    return null;
  }
  final text = segment.text;
  if (text.isEmpty) return null;
  int local;
  if (segment.offsetSpans.isEmpty) {
    local = (charOffset - segment.startOffset).clamp(0, text.length);
  } else {
    local = -1;
    for (final span in segment.offsetSpans) {
      if (span.isGap) continue;
      if (charOffset >= span.originalStart && charOffset < span.originalEnd) {
        final spanFiltered = span.filteredEnd - span.filteredStart;
        final spanOriginal = span.originalEnd - span.originalStart;
        local = spanOriginal == spanFiltered
            ? span.filteredStart + (charOffset - span.originalStart)
            : span.filteredStart;
        break;
      }
    }
    if (local < 0) return null;
  }
  while (local < text.length &&
      (text[local] == ' ' ||
          text[local] == '\n' ||
          text[local] == '\r' ||
          text[local] == '\t')) {
    local++;
  }
  if (local >= text.length) return null;

  int newStartOffset;
  List<TtsOffsetSpan> newSpans = const [];
  if (segment.offsetSpans.isEmpty) {
    newStartOffset = segment.startOffset + local;
  } else {
    int? firstMappedStart;
    final spans = <TtsOffsetSpan>[];
    for (final span in segment.offsetSpans) {
      if (span.isGap) continue;
      if (span.filteredEnd <= local) continue;
      final clampedFilteredStart = span.filteredStart < local
          ? local
          : span.filteredStart;
      final spanFiltered = span.filteredEnd - span.filteredStart;
      final spanOriginal = span.originalEnd - span.originalStart;
      final originalStart = spanOriginal == spanFiltered
          ? span.originalStart + (clampedFilteredStart - span.filteredStart)
          : span.originalStart;
      firstMappedStart ??= originalStart;
      final originalEnd = span.originalEnd;
      if (originalEnd <= originalStart) continue;
      spans.add(
        TtsOffsetSpan(
          filteredStart: clampedFilteredStart - local,
          filteredEnd: span.filteredEnd - local,
          originalStart: originalStart,
          originalEnd: originalEnd,
        ),
      );
    }
    newStartOffset = firstMappedStart ?? charOffset;
    newSpans = List.unmodifiable(spans);
  }
  final trimmedText = text.substring(local);
  return TtsSegment(
    id: '${segment.paragraphId}:$newStartOffset-${segment.endOffset}',
    paragraphId: segment.paragraphId,
    chapterId: segment.chapterId,
    chapterTitle: segment.chapterTitle,
    sourcePage: segment.sourcePage,
    startOffset: newStartOffset,
    endOffset: segment.endOffset,
    text: trimmedText,
    offsetSpans: newSpans,
  );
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
