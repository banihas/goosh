import 'dart:math' as math;

import 'extraction_types.dart';

/// A word-like fragment in upright page coordinates (origin top-left, y grows
/// downwards), independent of the PDF backend.
class LayoutFragment {
  const LayoutFragment({
    required this.text,
    required this.left,
    required this.top,
    required this.right,
    required this.bottom,
  });

  final String text;
  final double left;
  final double top;
  final double right;
  final double bottom;

  double get width => right - left;
  double get height => bottom - top;
  double get centerX => (left + right) / 2;
  double get centerY => (top + bottom) / 2;

  LayoutFragment copyWith({double? left, double? top, double? right, double? bottom}) {
    return LayoutFragment(
      text: text,
      left: left ?? this.left,
      top: top ?? this.top,
      right: right ?? this.right,
      bottom: bottom ?? this.bottom,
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
  });

  final String text;
  final double left;
  final double top;
  final double right;
  final double bottom;

  /// 0 for full-width or left-column lines, 1 for right-column lines.
  final int column;

  double get width => right - left;
  double get height => bottom - top;
}

class LayoutBlock {
  const LayoutBlock({
    required this.text,
    required this.kind,
    required this.top,
    required this.bottom,
  });

  final String text;
  final ParagraphKind kind;
  final double top;
  final double bottom;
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
      final leftLines = _groupColumn(leftWords, column: 0);
      final rightLines = _groupColumn(rightWords, column: 1);
      if (leftLines.length >= 3 && rightLines.length >= 3) {
        return [...leftLines, ...rightLines];
      }
    }
    return _groupColumn(words, column: 0);
  }

  static List<LayoutLine> _groupColumn(
    List<LayoutFragment> words, {
    required int column,
  }) {
    if (words.isEmpty) return const [];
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
        groups.add(_LineAccumulator(word));
      }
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
          ),
        );
      }
      buffer = null;
      paraTop = null;
      paraBottom = null;
      paraLineHeight = null;
      previousLine = null;
    }

    for (final line in lines) {
      final trimmed = line.text.trim();
      if (trimmed.isEmpty) continue;

      if (isHeadingLine(line, medianLineHeight)) {
        flush();
        blocks.add(
          LayoutBlock(
            text: trimmed,
            kind: ParagraphKind.heading,
            top: line.top,
            bottom: line.bottom,
          ),
        );
        continue;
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
      } else {
        final prevText = buffer.toString();
        final hyphenJoin =
            (prevText.endsWith('-') ||
                prevText.endsWith('\u2010') ||
                prevText.endsWith('\u00AD')) &&
            _startsLowercaseLetter(trimmed);
        if (hyphenJoin) {
          final cut = prevText.substring(0, prevText.length - 1);
          buffer!
            ..clear()
            ..write(cut)
            ..write(trimmed);
        } else {
          buffer!
            ..write(' ')
            ..write(trimmed);
        }
        // Keep paraLineHeight as an average of estimated body line heights.
        paraLineHeight = (paraLineHeight! + lineFontHeight) / 2;
        paraBottom = line.bottom;
      }
      previousLine = line;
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
  _LineAccumulator(LayoutFragment first) {
    fragments.add(first);
    left = first.left;
    right = first.right;
    top = first.top;
    bottom = first.bottom;
  }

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
    final text = sorted.map((f) => f.text.trim()).where((t) => t.isNotEmpty).join(' ');
    return LayoutLine(
      text: text,
      left: left,
      top: top,
      right: right,
      bottom: bottom,
      column: column,
    );
  }
}
