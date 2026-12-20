import 'package:flutter/foundation.dart';

import '../extraction/paragraph_layout.dart';
import 'text_filter_settings.dart';

/// One contiguous run mapping a filtered-text range back to original paragraph
/// offsets. A zero-length original run represents a synthesized whitespace gap
/// (for example after a skipped bracket span).
@immutable
class FilteredTextRun {
  const FilteredTextRun({
    required this.filteredStart,
    required this.filteredEnd,
    required this.originalStart,
    required this.originalEnd,
  });

  final int filteredStart;
  final int filteredEnd;
  final int originalStart;
  final int originalEnd;

  bool get isGap => originalEnd <= originalStart;

  @override
  bool operator ==(Object other) =>
      other is FilteredTextRun &&
      other.filteredStart == filteredStart &&
      other.filteredEnd == filteredEnd &&
      other.originalStart == originalStart &&
      other.originalEnd == originalEnd;

  @override
  int get hashCode =>
      Object.hash(filteredStart, filteredEnd, originalStart, originalEnd);

  @override
  String toString() =>
      'FilteredTextRun(f:$filteredStart-$filteredEnd o:$originalStart-$originalEnd)';
}

/// Filtered paragraph text plus its filtered-to-original offset map.
@immutable
class FilteredParagraphText {
  const FilteredParagraphText({required this.text, required this.runs});

  final String text;
  final List<FilteredTextRun> runs;

  bool get isEmpty => text.trim().isEmpty;

  /// Original paragraph ranges corresponding to the filtered range
  /// `[filteredStart, filteredEnd)`. Skipped spans are never included.
  List<({int start, int end})> originalRanges(
    int filteredStart,
    int filteredEnd,
  ) {
    if (filteredEnd <= filteredStart || runs.isEmpty) return const [];
    final result = <({int start, int end})>[];
    for (final run in runs) {
      if (run.isGap) continue;
      final a = filteredStart < run.filteredStart
          ? run.filteredStart
          : filteredStart;
      final b = filteredEnd > run.filteredEnd ? run.filteredEnd : filteredEnd;
      if (b <= a) continue;
      final origA =
          run.originalStart + (a - run.filteredStart).clamp(0, run.originalEnd - run.originalStart);
      final origB =
          run.originalStart + (b - run.filteredStart).clamp(0, run.originalEnd - run.originalStart);
      if (origB <= origA) continue;
      if (result.isNotEmpty && result.last.end == origA) {
        result[result.length - 1] = (start: result.last.start, end: origB);
      } else {
        result.add((start: origA, end: origB));
      }
    }
    return result;
  }

  ({int start, int end})? originalRange(int filteredStart, int filteredEnd) {
    final ranges = originalRanges(filteredStart, filteredEnd);
    if (ranges.isEmpty) return null;
    return (start: ranges.first.start, end: ranges.last.end);
  }

  /// Maps a filtered offset to an original paragraph offset.
  int? originalOffsetForFiltered(int filteredOffset) {
    if (runs.isEmpty) return null;
    for (final run in runs) {
      if (filteredOffset >= run.filteredStart &&
          filteredOffset < run.filteredEnd) {
        if (run.isGap) return run.originalStart;
        final delta = filteredOffset - run.filteredStart;
        return (run.originalStart + delta).clamp(
          run.originalStart,
          run.originalEnd,
        );
      }
    }
    for (final run in runs.reversed) {
      if (!run.isGap && filteredOffset >= run.filteredEnd) {
        return run.originalEnd;
      }
    }
    return null;
  }

  /// Maps an original paragraph offset to a filtered offset. Offsets inside a
  /// skipped span advance to the next kept text; returns null when nothing
  /// remains after the offset.
  int? filteredOffsetForOriginal(int originalOffset) {
    if (runs.isEmpty) return null;
    for (final run in runs) {
      if (run.isGap) continue;
      if (originalOffset >= run.originalStart &&
          originalOffset < run.originalEnd) {
        return run.filteredStart + (originalOffset - run.originalStart);
      }
    }
    for (final run in runs) {
      if (run.isGap) continue;
      if (run.originalStart >= originalOffset) return run.filteredStart;
    }
    return null;
  }
}

/// Returns true when the AI Filter (PDF) toggles exclude this paragraph from
/// narration. Toggles are independent: each category is checked separately.
bool isParagraphExcludedByAiFilters(
  ParagraphLayout layout,
  TextFilterSettings settings,
) {
  if (layout.structural.isEmpty) return false;
  bool on(StructuralCategory category, bool enabled) =>
      enabled && layout.hasCategory(category);
  return on(
        StructuralCategory.headerFooterFootnote,
        settings.skipHeadersFootersFootnotes,
      ) ||
      on(StructuralCategory.figureImage, settings.skipFiguresImages) ||
      on(StructuralCategory.figureCaption, settings.skipFigureCaptions) ||
      on(
        StructuralCategory.tableChartGraph,
        settings.skipTablesChartsGraphs,
      ) ||
      on(
        StructuralCategory.tableChartGraphCaption,
        settings.skipTableChartGraphCaptions,
      ) ||
      on(StructuralCategory.mathFormula, settings.skipMathFormulas);
}

/// Filters one paragraph's text for narration according to [settings] and its
/// persisted [layout]. Inline skip filters and margins are applied in one
/// deterministic pass; excluded ranges are removed before whitespace
/// normalization so no doubled gaps or orphaned punctuation remain.
FilteredParagraphText filterParagraphText({
  required String text,
  required ParagraphLayout layout,
  required TextFilterSettings settings,
}) {
  if (text.isEmpty) {
    return const FilteredParagraphText(text: '', runs: []);
  }
  final exclusions = <({int start, int end})>[];

  void addRange(int start, int end) {
    final a = start.clamp(0, text.length);
    final b = end.clamp(0, text.length);
    if (b > a) exclusions.add((start: a, end: b));
  }

  // Bracket groups: match nested pairs, keep unmatched delimiters safely.
  if (settings.skipRoundBrackets ||
      settings.skipSquareBrackets ||
      settings.skipCurlyBrackets) {
    final enabledOpen = <String>{
      if (settings.skipRoundBrackets) '(',
      if (settings.skipSquareBrackets) '[',
      if (settings.skipCurlyBrackets) '{',
    };
    final pairs = const {'(': ')', '[': ']', '{': '}'};
    final closes = const {')': '(', ']': '[', '}': '{'};
    final stack = <({String open, int index})>[];
    for (var i = 0; i < text.length; i++) {
      final ch = text[i];
      if (pairs.containsKey(ch)) {
        stack.add((open: ch, index: i));
      } else if (closes.containsKey(ch)) {
        final wanted = closes[ch]!;
        var match = -1;
        for (var s = stack.length - 1; s >= 0; s--) {
          if (stack[s].open == wanted) {
            match = s;
            break;
          }
        }
        if (match >= 0) {
          final open = stack[match];
          // Unmatched opens between this pair and the close are discarded.
          stack.removeRange(match, stack.length);
          if (enabledOpen.contains(open.open)) {
            addRange(open.index, i + 1);
          }
        }
      }
    }
  }

  // URLs: skip complete http(s)/www URLs without swallowing adjacent words or
  // trailing sentence punctuation.
  if (settings.skipUrls) {
    final urlPattern = RegExp(
      r"(?:(?:https?://)|(?:www\.))[^\s<>'()\[\]{}]+",
      caseSensitive: false,
    );
    for (final match in urlPattern.allMatches(text)) {
      var start = match.start;
      var end = match.end;
      while (end > start && '.,;:!?'.contains(text[end - 1])) {
        end--;
      }
      final candidate = text.substring(start, end);
      final lower = candidate.toLowerCase();
      final hasHost =
          (lower.startsWith('http://') && candidate.length > 7) ||
          (lower.startsWith('https://') && candidate.length > 8) ||
          (lower.startsWith('www.') && candidate.length > 4);
      if (hasHost) addRange(start, end);
    }
  }

  // Superscripts and subscripts from extracted geometry metadata.
  if (settings.skipSuperscriptsSubscripts) {
    for (final run in layout.superSubRuns) {
      addRange(run.start, run.end);
    }
    for (var i = 0; i < text.length; i++) {
      final code = text.codeUnitAt(i);
      if (_isUnicodeSuperSubscript(code)) addRange(i, i + 1);
    }
  }

  // Vertically oriented/rotated text spans.
  if (settings.skipVerticalText) {
    if (layout.vertical) {
      addRange(0, text.length);
    }
    for (final run in layout.verticalRuns) {
      addRange(run.start, run.end);
    }
  }

  // Custom page margins (percent of page dimensions, normalized 0..1 upright
  // coordinates). Excludes spans whose center falls outside the inner rect.
  if (settings.hasMargins) {
    final innerLeft = settings.marginLeft / 100;
    final innerRight = 1 - settings.marginRight / 100;
    final innerTop = settings.marginTop / 100;
    final innerBottom = 1 - settings.marginBottom / 100;
    bool inside(double x, double y) =>
        x >= innerLeft && x <= innerRight && y >= innerTop && y <= innerBottom;
    if (layout.spans.isNotEmpty) {
      for (final span in layout.spans) {
        if (!inside(span.centerX, span.centerY)) {
          addRange(span.start, span.end);
        }
      }
    } else if (layout.bounds != null && layout.bounds!.length >= 4) {
      final cx = (layout.bounds![0] + layout.bounds![2]) / 2;
      final cy = (layout.bounds![1] + layout.bounds![3]) / 2;
      if (!inside(cx, cy)) addRange(0, text.length);
    }
  }

  if (exclusions.isEmpty) {
    return FilteredParagraphText(
      text: text,
      runs: [
        FilteredTextRun(
          filteredStart: 0,
          filteredEnd: text.length,
          originalStart: 0,
          originalEnd: text.length,
        ),
      ],
    );
  }

  // Merge exclusions.
  exclusions.sort((a, b) => a.start.compareTo(b.start));
  final merged = <({int start, int end})>[];
  for (final range in exclusions) {
    if (merged.isNotEmpty && range.start <= merged.last.end) {
      if (range.end > merged.last.end) {
        merged[merged.length - 1] = (
          start: merged.last.start,
          end: range.end,
        );
      }
    } else {
      merged.add(range);
    }
  }

  final chars = <String>[];
  final charStarts = <int>[];
  final charEnds = <int>[];
  var exclusionIndex = 0;

  bool isExcluded(int index) {
    while (exclusionIndex < merged.length &&
        index >= merged[exclusionIndex].end) {
      exclusionIndex++;
    }
    return exclusionIndex < merged.length &&
        index >= merged[exclusionIndex].start;
  }

  for (var i = 0; i < text.length; i++) {
    if (isExcluded(i)) continue;
    final ch = text[i];
    if (_isWhitespace(ch)) {
      if (chars.isNotEmpty && chars.last != ' ') {
        chars.add(' ');
        charStarts.add(i);
        charEnds.add(i);
      }
    } else {
      chars.add(ch);
      charStarts.add(i);
      charEnds.add(i + 1);
    }
  }
  // Trim trailing whitespace and drop spaces before punctuation that follows a
  // removed span (e.g. "word (skipped) ." -> "word.").
  while (chars.isNotEmpty && chars.last == ' ') {
    chars.removeLast();
    charStarts.removeLast();
    charEnds.removeLast();
  }
  for (var i = 0; i + 1 < chars.length;) {
    if (chars[i] == ' ' && '.,;:!?)]}%'.contains(chars[i + 1])) {
      chars.removeAt(i);
      charStarts.removeAt(i);
      charEnds.removeAt(i);
    } else {
      i++;
    }
  }

  final filtered = chars.join();
  final runs = <FilteredTextRun>[];
  var index = 0;
  while (index < chars.length) {
    final os = charStarts[index];
    final oe = charEnds[index];
    var end = index + 1;
    if (oe > os) {
      while (end < chars.length &&
          charEnds[end] > charStarts[end] &&
          charStarts[end] == charEnds[end - 1]) {
        end++;
      }
    }
    runs.add(
      FilteredTextRun(
        filteredStart: index,
        filteredEnd: end,
        originalStart: os,
        originalEnd: charEnds[end - 1],
      ),
    );
    index = end;
  }
  return FilteredParagraphText(text: filtered, runs: runs);
}

bool _isWhitespace(String ch) =>
    ch == ' ' ||
    ch == '\n' ||
    ch == '\r' ||
    ch == '\t' ||
    ch == '\u00A0' ||
    ch == '\u2003' ||
    ch == '\u2009';

bool _isUnicodeSuperSubscript(int code) {
  return (code >= 0x2070 && code <= 0x2079) || // ⁰..⁹
      (code >= 0x2080 && code <= 0x2089) || // ₀..₉
      const {
        0x00B2, 0x00B3, 0x00B9, // ² ³ ¹
        0x207A, 0x207B, 0x207C, 0x207D, 0x207E, 0x207F, // ⁺⁻⁼⁽⁾ⁿ
        0x208A, 0x208B, 0x208C, 0x208D, 0x208E, // ₊₋₌₍₎
        0x2090, 0x2091, 0x2092, 0x2093, 0x2095, 0x2096, 0x2097,
        0x2098, 0x2099, 0x209A, 0x209B, 0x209C, // ₐₑₒₓₕₖₗₘₙₚₛₜ
      }.contains(code);
}
