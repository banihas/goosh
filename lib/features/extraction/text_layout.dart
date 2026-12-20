import 'dart:math' as math;

import 'code_detection.dart';
import 'extraction_types.dart';
import 'paragraph_layout.dart';

/// A word-like fragment in upright page coordinates (origin top-left, y grows
/// downwards), independent of the PDF backend.
class LayoutFragment {
  const LayoutFragment({
    required this.text,
    required this.left,
    required this.top,
    required this.right,
    required this.bottom,
    this.vertical = false,
  });

  final String text;
  final double left;
  final double top;
  final double right;
  final double bottom;

  /// True when extraction detected vertically oriented/rotated text.
  final bool vertical;

  double get width => right - left;
  double get height => bottom - top;
  double get centerX => (left + right) / 2;
  double get centerY => (top + bottom) / 2;

  LayoutFragment copyWith({
    double? left,
    double? top,
    double? right,
    double? bottom,
    bool? vertical,
  }) {
    return LayoutFragment(
      text: text,
      left: left ?? this.left,
      top: top ?? this.top,
      right: right ?? this.right,
      bottom: bottom ?? this.bottom,
      vertical: vertical ?? this.vertical,
    );
  }
}

/// One visual line of text after vertical-overlap grouping.
class LayoutLine {
  const LayoutLine({
    required this.text,
    required this.left,
    required this.top,
    required this.right,
    required this.bottom,
    required this.column,
    this.wideGaps = 0,
    this.superSubRuns = const [],
    this.verticalRuns = const [],
  });

  final String text;
  final double left;
  final double top;
  final double right;
  final double bottom;

  /// 0 for full-width or left-column lines, 1 for right-column lines.
  final int column;

  /// Number of large horizontal gaps between fragments on this line (table or
  /// column-aligned content evidence).
  final int wideGaps;

  /// Superscript/subscript character runs relative to [text].
  final List<LayoutRunFlag> superSubRuns;

  /// Vertical/rotated text runs relative to [text].
  final List<LayoutRunFlag> verticalRuns;

  double get width => right - left;
  double get height => bottom - top;
}

/// A page-coordinate span of a paragraph block with its text offsets.
class LayoutBlockSpan {
  const LayoutBlockSpan({
    required this.start,
    required this.end,
    required this.left,
    required this.top,
    required this.right,
    required this.bottom,
  });

  final int start;
  final int end;
  final double left;
  final double top;
  final double right;
  final double bottom;
}

class LayoutBlock {
  const LayoutBlock({
    required this.text,
    required this.kind,
    required this.top,
    required this.bottom,
    this.left = 0,
    this.right = 0,
    this.spans = const [],
    this.superSubRuns = const [],
    this.verticalRuns = const [],
    this.fontSize = 0,
    this.wideGapLines = 0,
    this.lineCount = 0,
    this.column = 0,
    this.vertical = false,
  });

  final String text;
  final ParagraphKind kind;
  final double top;
  final double bottom;
  final double left;
  final double right;
  final List<LayoutBlockSpan> spans;
  final List<LayoutRunFlag> superSubRuns;
  final List<LayoutRunFlag> verticalRuns;
  final double fontSize;
  final int wideGapLines;
  final int lineCount;
  final int column;
  final bool vertical;

  double get centerY => (top + bottom) / 2;
}

class PageLayoutInput {
  const PageLayoutInput({
    required this.pageNumber,
    required this.width,
    required this.height,
    required this.fragments,
  });

  final int pageNumber;
  final double width;
  final double height;
  final List<LayoutFragment> fragments;
}

class LayoutPage {
  const LayoutPage({
    required this.pageNumber,
    required this.width,
    required this.height,
    required this.lines,
    required this.blocks,
    required this.hadText,
  });

  final int pageNumber;
  final double width;
  final double height;

  /// Lines remaining after running header/footer removal.
  final List<LayoutLine> lines;
  final List<LayoutBlock> blocks;

  /// Whether the page had any non-whitespace text at all.
  final bool hadText;
}

class LayoutDocument {
  const LayoutDocument({
    required this.pages,
    required this.medianLineHeight,
    required this.medianLineSpacing,
  });

  final List<LayoutPage> pages;
  final double medianLineHeight;
  final double medianLineSpacing;

  Iterable<LayoutBlock> get headingBlocks sync* {
    for (final page in pages) {
      for (final block in page.blocks) {
        if (block.kind == ParagraphKind.heading) yield block;
      }
    }
  }
}

/// Pure reading-order layout for extracted PDF text.
///
/// * [normalizeRect] converts PDF coordinates (origin bottom-left, y up) into
///   upright display coordinates, applying page rotation.
/// * [groupLines] groups words into lines by vertical overlap and detects a
///   clean two-column gutter (no fragment crossing the central band and at
///   least three lines on each side); two-column pages read left then right.
/// * [layoutDocument] removes running headers/footers, detects headings and
///   joins lines into paragraphs with dehyphenation.
class TextLayout {
  const TextLayout._();

  /// Converts a PDF rectangle (left, [pdfTop] > [pdfBottom], right) on a page
  /// of [pageWidth] x [pageHeight] into an upright [LayoutFragment].
  ///
  /// [quarterTurnsClockwise] is 0, 1, 2 or 3 (matching page rotation 0/90/180/270
  /// clockwise).
  static LayoutFragment normalizeRect({
    required String text,
    required double left,
    required double pdfTop,
    required double right,
    required double pdfBottom,
    required double pageWidth,
    required double pageHeight,
    required int quarterTurnsClockwise,
  }) {
    // Top-left coordinates before rotation.
    var x = left;
    var y = pageHeight - pdfTop;
    var w = right - left;
    var h = pdfTop - pdfBottom;
    switch (quarterTurnsClockwise % 4) {
      case 1:
        final nx = pageHeight - (y + h);
        final ny = x;
        x = nx;
        y = ny;
        final nw = h;
        h = w;
        w = nw;
      case 2:
        x = pageWidth - x - w;
        y = pageHeight - y - h;
      case 3:
        final nx = y;
        final ny = pageWidth - x - w;
        x = nx;
        y = ny;
        final nw = h;
        h = w;
        w = nw;
      default:
        break;
    }
    return LayoutFragment(
      text: text,
      left: x,
      top: y,
      right: x + w,
      bottom: y + h,
    );
  }

  static bool _crossesCentralBand(LayoutFragment f, double pageWidth) {
    final bandLeft = pageWidth * 0.4;
    final bandRight = pageWidth * 0.6;
    return f.left < bandRight && f.right > bandLeft;
  }

  /// Groups fragments of a single page into reading-order lines.
  static List<LayoutLine> groupLines(
    List<LayoutFragment> fragments,
    double pageWidth,
  ) {
    final words = fragments
        .where((f) => f.text.trim().isNotEmpty)
        .toList(growable: false);
    if (words.isEmpty) return const [];

    final heights = <double>[
      for (final word in words)
        if (word.height > 0) word.height,
    ]..sort();
    final medianHeight = heights.isEmpty
        ? 0.0
        : (heights.length.isOdd
              ? heights[heights.length ~/ 2]
              : (heights[heights.length ~/ 2 - 1] +
                        heights[heights.length ~/ 2]) /
                    2);
    final cleanGutter = words.every((f) => !_crossesCentralBand(f, pageWidth));
    if (cleanGutter) {
      final leftWords = <LayoutFragment>[];
      final rightWords = <LayoutFragment>[];
      for (final word in words) {
        if (word.centerX < pageWidth / 2) {
          leftWords.add(word);
        } else {
          rightWords.add(word);
        }
      }
      final leftLines = _groupColumn(
        leftWords,
        column: 0,
        pageWidth: pageWidth,
        medianHeight: medianHeight,
      );
      final rightLines = _groupColumn(
        rightWords,
        column: 1,
        pageWidth: pageWidth,
        medianHeight: medianHeight,
      );
      if (leftLines.length >= 3 && rightLines.length >= 3) {
        return [...leftLines, ...rightLines];
      }
    }
    return _groupColumn(
      words,
      column: 0,
      pageWidth: pageWidth,
      medianHeight: medianHeight,
    );
  }

  static List<_LineAccumulator> _accumulateGroups(
    List<LayoutFragment> words, {
    required double pageWidth,
  }) {
    final sorted = [...words]..sort((a, b) {
      final byCenter = a.centerY.compareTo(b.centerY);
      if (byCenter != 0) return byCenter;
      return a.left.compareTo(b.left);
    });
    final groups = <_LineAccumulator>[];
    for (final word in sorted) {
      _LineAccumulator? best;
      var bestOverlap = 0.0;
      for (final group in groups) {
        final overlap = group.verticalOverlap(word);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          best = group;
        }
      }
      final minHeight = word.height <= 0 ? 1.0 : word.height;
      if (best != null && bestOverlap >= 0.45 * minHeight) {
        best.add(word);
      } else {
        groups.add(_LineAccumulator(word, pageWidth: pageWidth));
      }
    }
    return groups;
  }

  static List<LayoutLine> _groupColumn(
    List<LayoutFragment> words, {
    required int column,
    required double pageWidth,
    double medianHeight = 0,
  }) {
    if (words.isEmpty) return const [];
    List<_LineAccumulator> groups;
    if (medianHeight > 0) {
      final large = <LayoutFragment>[];
      final small = <LayoutFragment>[];
      for (final word in words) {
        if (word.height > 0 && word.height < 0.8 * medianHeight) {
          small.add(word);
        } else {
          large.add(word);
        }
      }
      if (large.isNotEmpty && small.isNotEmpty) {
        groups = _accumulateGroups(large, pageWidth: pageWidth);
        final leftovers = <LayoutFragment>[];
        for (final word in small) {
          _LineAccumulator? best;
          var bestDistance = double.infinity;
          for (final group in groups) {
            final groupHeight = (group.bottom - group.top).abs();
            final groupCenterY = (group.top + group.bottom) / 2;
            final dy = (word.centerY - groupCenterY).abs();
            final tolerance = math.max(groupHeight, medianHeight) * 0.9;
            if (dy > tolerance) continue;
            final reach = math.max(groupHeight, medianHeight) * 4;
            if (word.left > group.right + reach ||
                word.right < group.left - reach) {
              continue;
            }
            if (dy < bestDistance) {
              bestDistance = dy;
              best = group;
            }
          }
          if (best != null) {
            best.add(word);
          } else {
            leftovers.add(word);
          }
        }
        if (leftovers.isNotEmpty) {
          groups.addAll(_accumulateGroups(leftovers, pageWidth: pageWidth));
        }
      } else {
        groups = _accumulateGroups(words, pageWidth: pageWidth);
      }
    } else {
      groups = _accumulateGroups(words, pageWidth: pageWidth);
    }

    final lines = groups.map((g) => g.toLine(column)).toList();
    lines.sort((a, b) {
      final byTop = a.top.compareTo(b.top);
      if (byTop != 0) return byTop;
      return a.left.compareTo(b.left);
    });
    return lines;
  }

  static String _normalizeRunningText(String text) {
    return text
        .toLowerCase()
        .replaceAll(RegExp(r'\d+'), '#')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();
  }

  /// Removes running headers/footers: a normalised line lying in the top or
  /// bottom 10% of the page that repeats on at least 60% of pages, for
  /// documents of five or more pages.
  static Map<int, List<LayoutLine>> removeRunningHeadersFooters({
    required Map<int, List<LayoutLine>> linesByPage,
    required Map<int, double> pageHeights,
    required int pageCount,
  }) {
    if (pageCount < 5) return linesByPage;
    final counts = <String, Set<int>>{};
    linesByPage.forEach((pageNumber, lines) {
      final height = pageHeights[pageNumber] ?? 0;
      if (height <= 0) return;
      for (final line in lines) {
        if (!_inHeaderFooterBand(line, height)) continue;
        final key = _normalizeRunningText(line.text);
        if (key.isEmpty) continue;
        counts.putIfAbsent(key, () => <int>{}).add(pageNumber);
      }
    });
    final repeated = counts.entries
        .where((e) => e.value.length >= pageCount * 0.6)
        .map((e) => e.key)
        .toSet();
    if (repeated.isEmpty) return linesByPage;

    final result = <int, List<LayoutLine>>{};
    linesByPage.forEach((pageNumber, lines) {
      final height = pageHeights[pageNumber] ?? 0;
      result[pageNumber] = lines.where((line) {
        if (!_inHeaderFooterBand(line, height)) return true;
        return !repeated.contains(_normalizeRunningText(line.text));
      }).toList();
    });
    return result;
  }

  static bool _inHeaderFooterBand(LayoutLine line, double pageHeight) {
    if (pageHeight <= 0) return false;
    return line.bottom <= pageHeight * 0.10 || line.top >= pageHeight * 0.90;
  }

  static double _median(List<double> values) {
    if (values.isEmpty) return 0;
    final sorted = [...values]..sort();
    final mid = sorted.length ~/ 2;
    if (sorted.length.isOdd) return sorted[mid];
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  /// Estimates the line's font size from its glyph bounding-box height.
  ///
  /// PDF character boxes are tight around ink: a line with descenders is about
  /// 0.93em tall, an ascender-only line about 0.76em, and an x-height line
  /// about 0.54em. Normalising keeps heading detection stable across mixed
  /// glyph coverage.
  static double estimatedFontSize(LayoutLine line) {
    if (line.height <= 0) return 0;
    var hasDescender = false;
    var hasAscender = false;
    for (final rune in line.text.runes) {
      final ch = String.fromCharCode(rune);
      if (rune >= 0x61 && rune <= 0x7A) {
        // Only lowercase letters descend; an uppercase G must not count as g.
        if (const {'g', 'j', 'p', 'q', 'y'}.contains(ch)) {
          hasDescender = true;
          break;
        }
        if (const {'b', 'd', 'f', 'h', 'k', 'l', 't'}.contains(ch)) {
          hasAscender = true;
        }
      } else if (rune >= 0x41 && rune <= 0x5A) {
        hasAscender = true;
      } else if (rune >= 0x30 && rune <= 0x39) {
        hasAscender = true;
      } else if (const {',', ';', '(', ')', '[', ']', '{', '}'}
          .contains(ch)) {
        hasDescender = true;
      } else if (const {'!', '?'}.contains(ch)) {
        hasAscender = true;
      }
    }
    final coverage = hasDescender ? 0.93 : (hasAscender ? 0.76 : 0.54);
    return line.height / coverage;
  }

  /// Whether a line is a detected heading given the median body line height.
  static bool isHeadingLine(LayoutLine line, double medianLineHeight) {
    if (medianLineHeight <= 0) return false;
    final trimmed = line.text.trim();
    if (trimmed.isEmpty) return false;
    if (trimmed.length > 120) return false;
    if (trimmed.endsWith('.')) return false;
    return estimatedFontSize(line) >= 1.25 * medianLineHeight;
  }

  /// Full deterministic layout pipeline for a document.
  static LayoutDocument layoutDocument(List<PageLayoutInput> inputs) {
    final pageHeights = <int, double>{
      for (final input in inputs) input.pageNumber: input.height,
    };
    final rawLines = <int, List<LayoutLine>>{};
    final hadText = <int, bool>{};
    for (final input in inputs) {
      final words = input.fragments
          .where((f) => f.text.trim().isNotEmpty)
          .toList(growable: false);
      hadText[input.pageNumber] = words.isNotEmpty;
      rawLines[input.pageNumber] = groupLines(words, input.width);
    }

    final cleaned = removeRunningHeadersFooters(
      linesByPage: rawLines,
      pageHeights: pageHeights,
      pageCount: inputs.length,
    );

    final heights = <double>[];
    final spacings = <double>[];
    for (final lines in cleaned.values) {
      for (final line in lines) {
        final size = estimatedFontSize(line);
        if (size > 0) heights.add(size);
      }
      for (var i = 1; i < lines.length; i++) {
        final prev = lines[i - 1];
        final next = lines[i];
        if (prev.column != next.column) continue;
        final delta = next.top - prev.top;
        if (delta > 0) spacings.add(delta);
      }
    }
    final medianLineHeight = _median(heights);
    final medianLineSpacing = spacings.isEmpty ? 0.0 : _median(spacings);

    final pages = <LayoutPage>[];
    for (final input in inputs) {
      final lines = cleaned[input.pageNumber] ?? const <LayoutLine>[];
      final blocks = _buildBlocks(
        lines,
        medianLineHeight: medianLineHeight,
        medianLineSpacing: medianLineSpacing,
      );
      pages.add(
        LayoutPage(
          pageNumber: input.pageNumber,
          width: input.width,
          height: input.height,
          lines: lines,
          blocks: blocks,
          hadText: hadText[input.pageNumber] ?? false,
        ),
      );
    }
    return LayoutDocument(
      pages: pages,
      medianLineHeight: medianLineHeight,
      medianLineSpacing: medianLineSpacing,
    );
  }

  static bool _endsSentence(String text) {
    var t = text.trimRight();
    const closers = '"\u201D\u2019\')\u00BB';
    while (t.isNotEmpty && closers.contains(t[t.length - 1])) {
      t = t.substring(0, t.length - 1).trimRight();
    }
    if (t.isEmpty) return false;
    final last = t[t.length - 1];
    return last == '.' || last == '!' || last == '?' || last == '\u2026';
  }

  static bool _startsUppercase(String text) {
    for (final rune in text.trimLeft().runes) {
      final ch = String.fromCharCode(rune);
      if (ch.toLowerCase() == ch.toUpperCase()) continue; // not a cased letter
      return ch == ch.toUpperCase();
    }
    return false;
  }

  static bool _startsLowercaseLetter(String text) {
    for (final rune in text.trimLeft().runes) {
      final ch = String.fromCharCode(rune);
      if (ch.toLowerCase() == ch.toUpperCase()) continue;
      return ch == ch.toLowerCase();
    }
    return false;
  }

  static final _listPattern = RegExp(r'^(\u2022|\u25AA|\u25E6|\u2023|\*|-|\u2013|\d+[.)])\s+');

  static ParagraphKind _bodyKind(String text) {
    final trimmed = text.trimLeft();
    if (_listPattern.hasMatch(trimmed)) return ParagraphKind.listItem;
    if (trimmed.startsWith('\u201C') ||
        trimmed.startsWith('"') ||
        trimmed.startsWith('\u2018') ||
        trimmed.startsWith('\u00AB')) {
      return ParagraphKind.quote;
    }
    return ParagraphKind.body;
  }

  static List<LayoutBlock> _buildBlocks(
    List<LayoutLine> lines, {
    required double medianLineHeight,
    required double medianLineSpacing,
  }) {
    if (lines.isEmpty) return const [];
    final blocks = <LayoutBlock>[];

    // Accumulates one non-heading paragraph.
    StringBuffer? buffer;
    double? paraTop;
    double? paraBottom;
    double? paraLineHeight;
    int paraColumn = 0;
    LayoutLine? previousLine;
    var paraLeft = 0.0;
    var paraRight = 0.0;
    var paraFontSum = 0.0;
    var paraFontCount = 0;
    var paraWideGapLines = 0;
    var paraLineCount = 0;
    var paraAllVertical = true;
    final paraSpans = <LayoutBlockSpan>[];
    final paraSuperSub = <LayoutRunFlag>[];
    final paraVerticalRuns = <LayoutRunFlag>[];

    void clipRunsToLength(List<LayoutRunFlag> runs, int length) {
      for (var i = runs.length - 1; i >= 0; i--) {
        final run = runs[i];
        if (run.start >= length) {
          runs.removeAt(i);
        } else if (run.end > length) {
          runs[i] = LayoutRunFlag(
            start: run.start,
            end: length,
            kind: run.kind,
          );
        }
      }
    }

    void flush() {
      final buf = buffer;
      if (buf == null) return;
      final text = buf.toString().trim();
      if (text.isNotEmpty) {
        blocks.add(
          LayoutBlock(
            text: text,
            kind: _bodyKind(text),
            top: paraTop ?? 0,
            bottom: paraBottom ?? 0,
            left: paraLeft,
            right: paraRight,
            spans: List<LayoutBlockSpan>.unmodifiable(paraSpans),
            superSubRuns: List<LayoutRunFlag>.unmodifiable(paraSuperSub),
            verticalRuns: List<LayoutRunFlag>.unmodifiable(paraVerticalRuns),
            fontSize: paraFontCount > 0 ? paraFontSum / paraFontCount : 0,
            wideGapLines: paraWideGapLines,
            lineCount: paraLineCount,
            column: paraColumn,
            vertical: paraAllVertical && paraVerticalRuns.isNotEmpty,
          ),
        );
      }
      buffer = null;
      paraTop = null;
      paraBottom = null;
      paraLineHeight = null;
      previousLine = null;
      paraSpans.clear();
      paraSuperSub.clear();
      paraVerticalRuns.clear();
      paraWideGapLines = 0;
      paraLineCount = 0;
      paraFontSum = 0;
      paraFontCount = 0;
      paraAllVertical = true;
    }

    void appendLineMetadata(
      LayoutLine line,
      String trimmed, {
      required int startOffset,
    }) {
      final lead = line.text.indexOf(trimmed);
      final offsetBase = lead < 0 ? 0 : lead;
      final lineEnd = startOffset + trimmed.length;
      paraSpans.add(
        LayoutBlockSpan(
          start: startOffset,
          end: lineEnd,
          left: line.left,
          top: line.top,
          right: line.right,
          bottom: line.bottom,
        ),
      );
      void mapRuns(List<LayoutRunFlag> source, List<LayoutRunFlag> target) {
        for (final run in source) {
          final rs = (run.start - offsetBase).clamp(0, trimmed.length);
          final re = (run.end - offsetBase).clamp(0, trimmed.length);
          if (re > rs) {
            target.add(
              LayoutRunFlag(
                start: startOffset + rs,
                end: startOffset + re,
                kind: run.kind,
              ),
            );
          }
        }
      }

      mapRuns(line.superSubRuns, paraSuperSub);
      mapRuns(line.verticalRuns, paraVerticalRuns);
      if (line.wideGaps > 0) paraWideGapLines++;
      paraLineCount++;
      paraAllVertical =
          paraAllVertical &&
          line.verticalRuns.isNotEmpty &&
          line.verticalRuns.first.start <= offsetBase &&
          line.verticalRuns.last.end >= offsetBase + trimmed.length;
      paraLeft = paraLineCount == 1 ? line.left : math.min(paraLeft, line.left);
      paraRight =
          paraLineCount == 1 ? line.right : math.max(paraRight, line.right);
      paraFontSum += estimatedFontSize(line);
      paraFontCount++;
    }

    // Per-column left margin baseline used to reconstruct code indentation
    // from PDF glyph positions (pdfrx does not expose leading spaces).
    final minLeftByColumn = <int, double>{};
    for (final line in lines) {
      if (line.text.trim().isEmpty) continue;
      final existing = minLeftByColumn[line.column];
      if (existing == null || line.left < existing) {
        minLeftByColumn[line.column] = line.left;
      }
    }

    bool isIndentedLine(LayoutLine line) {
      final base = minLeftByColumn[line.column] ?? line.left;
      final threshold = math.max(
        5.0,
        math.max(line.height, 5.0) * 0.55,
      );
      return line.left - base > threshold;
    }

    bool isCodeGroupMember(
      LayoutLine candidate, {
      required int column,
      required bool hasNonComment,
    }) {
      if (candidate.column != column) return false;
      final text = candidate.text.trim();
      if (text.isEmpty) return false;
      if (isHeadingLine(candidate, medianLineHeight)) return false;
      final indented = isIndentedLine(candidate);
      if (CodeDetection.isLikelyCodeLine(text, indented: indented)) {
        return true;
      }
      if (CodeDetection.isCommentLine(text)) return true;
      if (hasNonComment) {
        if (RegExp(r'^[}\]\)]+[;,)]*$').hasMatch(text)) return true;
        final score = CodeDetection.lineScore(text, indented: true);
        final continuation = RegExp(
          r'^[A-Za-z_][\w.\[\],()=:+\-*/% ]*$',
        ).hasMatch(text);
        if (score >= 1.5 && continuation && !RegExp(r'[.!?]$').hasMatch(text)) {
          return true;
        }
      }
      return false;
    }

    LayoutBlock buildCodeBlock(List<LayoutLine> group) {
      final column = group.first.column;
      final referenceLeft = minLeftByColumn[column] ?? group.first.left;
      var fontSum = 0.0;
      var fontCount = 0;
      for (final line in group) {
        final size = estimatedFontSize(line);
        if (size > 0) {
          fontSum += size;
          fontCount++;
        }
      }
      final fontSize = fontCount > 0
          ? fontSum / fontCount
          : (group.first.height > 0 ? group.first.height / 0.8 : 10.0);
      final indentThreshold = math.max(4.0, fontSize * 0.5);
      // Normalize PDF x-offsets into consistent indentation levels (4 spaces
      // per level) using the smallest positive offset in the group.
      var minPositiveDelta = double.infinity;
      for (final line in group) {
        if (line.text.trim().isEmpty) continue;
        final delta = line.left - referenceLeft;
        if (delta > indentThreshold && delta < minPositiveDelta) {
          minPositiveDelta = delta;
        }
      }
      final buffer = StringBuffer();
      final spans = <LayoutBlockSpan>[];
      var offset = 0;
      var blockLeft = double.infinity;
      var blockRight = 0.0;
      for (final line in group) {
        final trimmed = line.text.trim();
        if (trimmed.isEmpty) continue;
        if (buffer.isNotEmpty) {
          buffer.write('\n');
          offset += 1;
        }
        final lineStart = offset;
        final delta = line.left - referenceLeft;
        var indentSpaces = 0;
        if (delta > indentThreshold && minPositiveDelta.isFinite) {
          final level = (delta / minPositiveDelta).round().clamp(1, 10);
          indentSpaces = level * 4;
        }
        final prefix = ' ' * indentSpaces;
        buffer
          ..write(prefix)
          ..write(trimmed);
        offset += prefix.length + trimmed.length;
        spans.add(
          LayoutBlockSpan(
            start: lineStart,
            end: offset,
            left: line.left,
            top: line.top,
            right: line.right,
            bottom: line.bottom,
          ),
        );
        blockLeft = math.min(blockLeft, line.left);
        blockRight = math.max(blockRight, line.right);
      }
      return LayoutBlock(
        text: buffer.toString(),
        kind: ParagraphKind.code,
        top: group.first.top,
        bottom: group.last.bottom,
        left: blockLeft.isFinite ? blockLeft : group.first.left,
        right: blockRight,
        spans: List<LayoutBlockSpan>.unmodifiable(spans),
        fontSize: fontSize,
        wideGapLines: 0,
        lineCount: group.length,
        column: column,
        vertical: false,
      );
    }

    var lineIndex = 0;
    while (lineIndex < lines.length) {
      final line = lines[lineIndex];
      final trimmed = line.text.trim();
      if (trimmed.isEmpty) {
        lineIndex++;
        continue;
      }

      if (isHeadingLine(line, medianLineHeight)) {
        flush();
        final lead = line.text.indexOf(trimmed);
        final offsetBase = lead < 0 ? 0 : lead;
        final superSub = <LayoutRunFlag>[];
        final verticalRuns = <LayoutRunFlag>[];
        for (final run in line.superSubRuns) {
          final rs = (run.start - offsetBase).clamp(0, trimmed.length);
          final re = (run.end - offsetBase).clamp(0, trimmed.length);
          if (re > rs) {
            superSub.add(
              LayoutRunFlag(start: rs, end: re, kind: run.kind),
            );
          }
        }
        for (final run in line.verticalRuns) {
          final rs = (run.start - offsetBase).clamp(0, trimmed.length);
          final re = (run.end - offsetBase).clamp(0, trimmed.length);
          if (re > rs) {
            verticalRuns.add(
              LayoutRunFlag(start: rs, end: re, kind: run.kind),
            );
          }
        }
        blocks.add(
          LayoutBlock(
            text: trimmed,
            kind: ParagraphKind.heading,
            top: line.top,
            bottom: line.bottom,
            left: line.left,
            right: line.right,
            spans: [
              LayoutBlockSpan(
                start: 0,
                end: trimmed.length,
                left: line.left,
                top: line.top,
                right: line.right,
                bottom: line.bottom,
              ),
            ],
            superSubRuns: superSub,
            verticalRuns: verticalRuns,
            fontSize: estimatedFontSize(line),
            wideGapLines: line.wideGaps > 0 ? 1 : 0,
            lineCount: 1,
            column: line.column,
            vertical: verticalRuns.isNotEmpty,
          ),
        );
        lineIndex++;
        continue;
      }

      // Contiguous code lines form one distinct block that preserves line
      // breaks and layout-derived indentation instead of joining as prose.
      final firstIndented = isIndentedLine(line);
      final firstIsCodeOrComment =
          CodeDetection.isLikelyCodeLine(trimmed, indented: firstIndented) ||
          CodeDetection.isCommentLine(trimmed);
      if (firstIsCodeOrComment) {
        final group = <LayoutLine>[line];
        final samples = <CodeLineInfo>[
          CodeLineInfo(text: trimmed, indented: firstIndented),
        ];
        var hasNonComment = !CodeDetection.isCommentLine(trimmed);
        var cursor = lineIndex + 1;
        while (cursor < lines.length) {
          final candidate = lines[cursor];
          final candidateText = candidate.text.trim();
          if (candidateText.isEmpty) break;
          if (!isCodeGroupMember(
            candidate,
            column: line.column,
            hasNonComment: hasNonComment,
          )) {
            break;
          }
          group.add(candidate);
          samples.add(
            CodeLineInfo(
              text: candidateText,
              indented: isIndentedLine(candidate),
            ),
          );
          if (!CodeDetection.isCommentLine(candidateText)) {
            hasNonComment = true;
          }
          cursor++;
        }
        if (CodeDetection.isLikelyCodeBlock(samples)) {
          flush();
          blocks.add(buildCodeBlock(group));
          previousLine = null;
          lineIndex = cursor;
          continue;
        }
      }

      final lineFontHeight = estimatedFontSize(line);
      var startNew = buffer == null;
      if (!startNew && previousLine != null) {
        if (line.column != paraColumn) {
          startNew = true;
        } else if (previousLine!.bottom - line.top > line.height * 0.5) {
          // Lines out of top-to-bottom order do not join.
          startNew = true;
        } else {
          final gap = line.top - previousLine!.bottom;
          if (medianLineSpacing > 0 && gap > 0.6 * medianLineSpacing) {
            startNew = true;
          }
          final prevHeight = paraLineHeight ?? 0;
          if (prevHeight > 0 &&
              (lineFontHeight - prevHeight).abs() / prevHeight > 0.2) {
            startNew = true;
          }
          if (!startNew &&
              _endsSentence(previousLine!.text) &&
              _startsUppercase(line.text)) {
            startNew = true;
          }
          if (!startNew && _listPattern.hasMatch(trimmed)) {
            startNew = true;
          }
        }
      }

      if (startNew) {
        flush();
        buffer = StringBuffer(trimmed);
        paraTop = line.top;
        paraBottom = line.bottom;
        paraLineHeight = lineFontHeight;
        paraColumn = line.column;
        appendLineMetadata(line, trimmed, startOffset: 0);
      } else {
        final prevText = buffer.toString();
        final hyphenJoin =
            (prevText.endsWith('-') ||
                prevText.endsWith('\u2010') ||
                prevText.endsWith('\u00AD')) &&
            _startsLowercaseLetter(trimmed);
        int startOffset;
        if (hyphenJoin) {
          final cut = prevText.substring(0, prevText.length - 1);
          buffer!
            ..clear()
            ..write(cut)
            ..write(trimmed);
          startOffset = cut.length;
          final cutLength = cut.length;
          clipRunsToLength(paraVerticalRuns, cutLength);
          clipRunsToLength(paraSuperSub, cutLength);
          if (paraSpans.isNotEmpty) {
            final last = paraSpans.removeLast();
            paraSpans.add(
              LayoutBlockSpan(
                start: last.start,
                end: math.min(last.end, cutLength),
                left: last.left,
                top: last.top,
                right: last.right,
                bottom: last.bottom,
              ),
            );
          }
        } else {
          buffer!
            ..write(' ')
            ..write(trimmed);
          startOffset = prevText.length + 1;
        }
        appendLineMetadata(line, trimmed, startOffset: startOffset);
        // Keep paraLineHeight as an average of estimated body line heights.
        paraLineHeight = (paraLineHeight! + lineFontHeight) / 2;
        paraBottom = line.bottom;
      }
      previousLine = line;
      lineIndex++;
    }
    flush();
    return blocks;
  }

  /// Pure helper used by tests: layout a single page with default document
  /// statistics (no cross-page header/footer removal).
  static LayoutPage layoutSinglePage(PageLayoutInput input) {
    return layoutDocument([input]).pages.first;
  }

  /// Median helper exposed for callers that need page-level statistics.
  static double medianOf(List<double> values) => math.max(0, _median(values));
}

class _LineAccumulator {
  _LineAccumulator(LayoutFragment first, {required this.pageWidth}) {
    fragments.add(first);
    left = first.left;
    right = first.right;
    top = first.top;
    bottom = first.bottom;
  }

  final double pageWidth;
  final List<LayoutFragment> fragments = [];
  late double left;
  late double right;
  late double top;
  late double bottom;

  double verticalOverlap(LayoutFragment f) {
    final overlap = math.min(bottom, f.bottom) - math.max(top, f.top);
    return overlap;
  }

  void add(LayoutFragment f) {
    fragments.add(f);
    left = math.min(left, f.left);
    right = math.max(right, f.right);
    top = math.min(top, f.top);
    bottom = math.max(bottom, f.bottom);
  }

  LayoutLine toLine(int column) {
    final sorted = [...fragments]..sort((a, b) => a.left.compareTo(b.left));
    final textBuffer = StringBuffer();
    final offsets = <({LayoutFragment fragment, int start, int end})>[];
    for (final fragment in sorted) {
      final trimmed = fragment.text.trim();
      if (trimmed.isEmpty) continue;
      if (textBuffer.isNotEmpty) textBuffer.write(' ');
      final start = textBuffer.length;
      textBuffer.write(trimmed);
      offsets.add((fragment: fragment, start: start, end: textBuffer.length));
    }
    final text = textBuffer.toString();

    // Estimate the body fragment height/center so smaller raised/lowered
    // fragments can be classified as superscripts/subscripts.
    final heights = <double>[
      for (final entry in offsets)
        if (entry.fragment.height > 0) entry.fragment.height,
    ];
    heights.sort();
    final medianHeight = heights.isEmpty
        ? 0.0
        : (heights.length.isOdd
              ? heights[heights.length ~/ 2]
              : (heights[heights.length ~/ 2 - 1] +
                        heights[heights.length ~/ 2]) /
                    2);
    final bodyCenters = <double>[
      for (final entry in offsets)
        if (medianHeight <= 0 ||
            entry.fragment.height >= 0.75 * medianHeight)
          entry.fragment.centerY,
    ]..sort();
    final bodyCenter = bodyCenters.isEmpty
        ? (top + bottom) / 2
        : bodyCenters[bodyCenters.length ~/ 2];

    final superSubRuns = <LayoutRunFlag>[];
    final verticalRuns = <LayoutRunFlag>[];
    var wideGaps = 0;
    LayoutFragment? previous;
    for (final entry in offsets) {
      final fragment = entry.fragment;
      final start = entry.start;
      final end = entry.end;
      if (fragment.vertical) {
        verticalRuns.add(LayoutRunFlag(start: start, end: end, kind: 1));
      } else if (medianHeight > 0 &&
          fragment.height > 0 &&
          fragment.height < 0.75 * medianHeight) {
        final delta = fragment.centerY - bodyCenter;
        if (delta < -0.14 * medianHeight) {
          superSubRuns.add(LayoutRunFlag(start: start, end: end, kind: 1));
        } else if (delta > 0.14 * medianHeight) {
          superSubRuns.add(LayoutRunFlag(start: start, end: end, kind: -1));
        }
      }
      if (previous != null && !previous.vertical && !fragment.vertical) {
        final gap = fragment.left - previous.right;
        final threshold = math.max(
          pageWidth * 0.035,
          math.max(previous.height, fragment.height) * 1.2,
        );
        if (gap > threshold) wideGaps++;
      }
      previous = fragment;
    }

    return LayoutLine(
      text: text,
      left: left,
      top: top,
      right: right,
      bottom: bottom,
      column: column,
      wideGaps: wideGaps,
      superSubRuns: superSubRuns,
      verticalRuns: verticalRuns,
    );
  }
}
