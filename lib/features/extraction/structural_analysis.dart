import 'dart:math' as math;

import 'paragraph_layout.dart';

/// Input to deterministic on-device structural classification. Geometry is in
/// normalized upright page coordinates (0..1, origin top-left).
class StructuralBlockInput {
  const StructuralBlockInput({
    required this.pageNumber,
    required this.text,
    required this.kind,
    required this.left,
    required this.top,
    required this.right,
    required this.bottom,
    this.fontSize = 0,
    this.wideGapLines = 0,
    this.lineCount = 1,
    this.leadingSuperSub = false,
  });

  final int pageNumber;
  final String text;
  final String kind;
  final double left;
  final double top;
  final double right;
  final double bottom;
  final double fontSize;
  final int wideGapLines;
  final int lineCount;
  final bool leadingSuperSub;
}

/// Normalized rectangle used to associate blocks with detected figure regions.
class NormalizedRect {
  const NormalizedRect({
    required this.left,
    required this.top,
    required this.right,
    required this.bottom,
  });

  final double left;
  final double top;
  final double right;
  final double bottom;

  double get width => right - left;
  double get height => bottom - top;
  double get area => math.max(0.0, width) * math.max(0.0, height);
  double get centerX => (left + right) / 2;
  double get centerY => (top + bottom) / 2;

  double overlapArea(NormalizedRect other) {
    final w = math.min(right, other.right) - math.max(left, other.left);
    final h = math.min(bottom, other.bottom) - math.max(top, other.top);
    if (w <= 0 || h <= 0) return 0;
    return w * h;
  }

  bool overlaps(NormalizedRect other) => overlapArea(other) > 0;

  List<dynamic> toJson() => [left, top, right, bottom];
}

/// Deterministic structural classifier for the AI Filter (PDF) tab. Uses only
/// extracted layout geometry and text patterns: repeated line evidence, margin
/// bands, caption anchors, row/column alignment and math-glyph density.
class StructuralClassifier {
  const StructuralClassifier._();

  static final RegExp _pageNumberPattern = RegExp(
    r'^(?:page\s*)?(?:\d{1,4}|[ivxlcdm]{1,7})\.?$',
    caseSensitive: false,
  );
  static final RegExp _figureCaptionPattern = RegExp(
    r'^(?:figure|fig\.?)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)\b',
    caseSensitive: false,
  );
  static final RegExp _tableCaptionPattern = RegExp(
    r'^(?:table|chart|graph)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)\b',
    caseSensitive: false,
  );
  static final RegExp _footnoteMarkerPattern = RegExp(
    r'^(?:\d{1,2}|[*\u2020\u2021\u00A7])\s+\S',
  );
  static final RegExp _mathSymbolPattern = RegExp(
    r'[=+\u2212\u00D7\u00F7\u00B1\u2213\u2264\u2265\u2260\u2248\u2211\u220F'
    r'\u222B\u221A\u221E\u2202\u2207\u03C0\u03B1\u03B2\u03B3\u03B4\u03BB'
    r'\u03BC\u03C3\u03C6\u03C9\u0394\u03A9\u2192\u2190\u2194\u21D2^_\\]',
  );

  static String _normalizeRunning(String text) => text
      .toLowerCase()
      .replaceAll(RegExp(r'\d+'), '#')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();

  static double _median(List<double> values) {
    if (values.isEmpty) return 0;
    final sorted = [...values]..sort();
    final mid = sorted.length ~/ 2;
    if (sorted.length.isOdd) return sorted[mid];
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  static double _numericRatio(String text) {
    final tokens = text
        .split(RegExp(r'\s+'))
        .where((token) => token.isNotEmpty)
        .toList();
    if (tokens.isEmpty) return 0;
    var numeric = 0;
    for (final token in tokens) {
      final cleaned = token.replaceAll(RegExp(r'[^0-9A-Za-z%.,+-]'), '');
      if (cleaned.isNotEmpty && RegExp(r'\d').hasMatch(cleaned)) numeric++;
    }
    return numeric / tokens.length;
  }

  static bool _looksLikeMath(String text) {
    final trimmed = text.trim();
    if (trimmed.isEmpty || trimmed.length > 260) return false;
    final nonSpace = trimmed.replaceAll(RegExp(r'\s+'), '');
    if (nonSpace.isEmpty) return false;
    final matches = _mathSymbolPattern.allMatches(nonSpace).length;
    if (matches < 2) return false;
    final ratio = matches / nonSpace.length;
    if (ratio < 0.12) return false;
    // Equations usually contain little prose. Reject long prose blocks with a
    // stray plus sign or equals sign.
    final letters = RegExp(r'[A-Za-z]').allMatches(nonSpace).length;
    final digitAndSymbols = nonSpace.length - letters;
    return digitAndSymbols >= letters * 0.5 || ratio >= 0.25;
  }

  /// Classifies all blocks of a document. Returns one set per input block in
  /// the same order.
  static List<Set<StructuralCategory>> classify(
    List<StructuralBlockInput> blocks, {
    Map<int, List<NormalizedRect>> figureRectsByPage = const {},
  }) {
    if (blocks.isEmpty) return const [];
    final pageCount = blocks.map((b) => b.pageNumber).toSet().length;
    final medianBodyFont = _median([
      for (final block in blocks)
        if (block.kind == 'body' && block.fontSize > 0) block.fontSize,
    ]);
    final repeatedPages = <String, Set<int>>{};
    for (final block in blocks) {
      final inBand = block.top <= 0.14 || block.bottom >= 0.86;
      if (!inBand) continue;
      final key = _normalizeRunning(block.text);
      if (key.isEmpty) continue;
      repeatedPages.putIfAbsent(key, () => <int>{}).add(block.pageNumber);
    }
    final repeatedThreshold = math.max(2, (pageCount * 0.5).ceil());
    final repeated = {
      for (final entry in repeatedPages.entries)
        if (entry.value.length >= repeatedThreshold) entry.key,
    };

    final pageBlockIndices = <int, List<int>>{};
    for (var i = 0; i < blocks.length; i++) {
      pageBlockIndices
          .putIfAbsent(blocks[i].pageNumber, () => <int>[])
          .add(i);
    }

    final results = List<Set<StructuralCategory>>.generate(
      blocks.length,
      (_) => <StructuralCategory>{},
    );

    for (var i = 0; i < blocks.length; i++) {
      final block = blocks[i];
      final trimmed = block.text.trim();
      final categories = results[i];
      if (trimmed.isEmpty) continue;
      final inHeaderBand = block.top <= 0.13;
      final inFooterBand = block.bottom >= 0.87;
      final inExtremeBand = block.top <= 0.08 || block.bottom >= 0.92;
      final shortText = trimmed.length <= 120;
      final normalized = _normalizeRunning(trimmed);
      final pageNumber = shortText && _pageNumberPattern.hasMatch(trimmed);
      final repeatedLine =
          shortText && (inHeaderBand || inFooterBand) && repeated.contains(normalized);
      final smallFont =
          medianBodyFont > 0 &&
          block.fontSize > 0 &&
          block.fontSize <= 0.82 * medianBodyFont;

      // Headers, footers, page numbers and footnotes.
      final headerFooter =
          (inHeaderBand || inFooterBand) &&
          (pageNumber || repeatedLine || smallFont) &&
          !(block.kind == 'heading' && !repeatedLine && !pageNumber && !smallFont);
      final footerBandForFootnote = block.bottom >= 0.78;
      final footnote =
          footerBandForFootnote &&
          shortText &&
          (block.leadingSuperSub ||
              ((smallFont || inExtremeBand) &&
                  _footnoteMarkerPattern.hasMatch(trimmed)));
      if (headerFooter || footnote) {
        categories.add(StructuralCategory.headerFooterFootnote);
      }

      // Caption anchors (independent from the figure/table blocks they label).
      final figureCaption = _figureCaptionPattern.hasMatch(trimmed);
      final tableCaption = _tableCaptionPattern.hasMatch(trimmed);
      if (figureCaption) categories.add(StructuralCategory.figureCaption);
      if (tableCaption) {
        categories.add(StructuralCategory.tableChartGraphCaption);
      }

      // Text blocks vertically/geometrically inside a detected figure region.
      final figureRects = figureRectsByPage[block.pageNumber] ?? const [];
      final blockRect = NormalizedRect(
        left: block.left,
        top: block.top,
        right: block.right,
        bottom: block.bottom,
      );
      if (blockRect.area > 0 && !figureCaption && !tableCaption) {
        for (final rect in figureRects) {
          if (rect.area <= 0) continue;
          final overlap = blockRect.overlapArea(rect);
          if (overlap >= blockRect.area * 0.6) {
            categories.add(StructuralCategory.figureImage);
            break;
          }
        }
      }

      // Table/chart/graph-like blocks: row/column alignment or a table-like
      // numeric grid next to a table caption.
      final numericRatio = _numericRatio(trimmed);
      var tableLike =
          block.kind == 'body' &&
          block.lineCount >= 2 &&
          (block.wideGapLines >= 2 ||
              (block.wideGapLines >= 1 && numericRatio >= 0.35) ||
              (block.lineCount >= 3 &&
                  numericRatio >= 0.55 &&
                  block.wideGapLines >= 1));
      if (!tableLike && block.kind == 'body' && block.lineCount >= 2) {
        final siblings = pageBlockIndices[block.pageNumber] ?? const [];
        for (final otherIndex in siblings) {
          if (otherIndex == i) continue;
          final other = blocks[otherIndex];
          final otherCaption = _tableCaptionPattern.hasMatch(other.text.trim());
          if (!otherCaption) continue;
          final verticalGap = other.top >= block.bottom
              ? other.top - block.bottom
              : block.top - other.bottom;
          if (verticalGap >= -0.01 && verticalGap <= 0.08) {
            if (block.wideGapLines >= 1 || numericRatio >= 0.3) {
              tableLike = true;
              break;
            }
          }
        }
      }
      if (tableLike && !tableCaption && !headerFooter) {
        categories.add(StructuralCategory.tableChartGraph);
      }

      // Display formulas.
      if (block.kind == 'body' && _looksLikeMath(trimmed)) {
        categories.add(StructuralCategory.mathFormula);
      }
    }
    return results;
  }
}
