import 'dart:math' as math;

import 'package:flutter/painting.dart';

import '../../extraction/extraction_types.dart';
import '../../extraction/paragraph_layout.dart';
import '../../../ui/theme.dart'
    show kCodeFontFamily, kDisplayFontFamily, kUiFontFamily;

export '../../../ui/theme.dart' show kCodeFontFamily;

/// Padding applied around rendered code blocks. Pagination reserves the same
/// horizontal/vertical space so measured pages never overflow.
const double kCodeBlockHorizontalPadding = 10;
const double kCodeBlockVerticalPadding = 8;

/// Display style for inline code inside body prose. Keeps the base font size
/// and line height so line boxes and offset mapping never shift.
TextStyle inlineCodeTextStyle(TextStyle base) {
  return base.copyWith(
    fontFamily: kCodeFontFamily,
    fontFamilyFallback: const [kUiFontFamily, kDisplayFontFamily],
  );
}

/// An inline figure placed between reflowed text blocks.
class FlowFigure {
  const FlowFigure({
    required this.id,
    required this.label,
    required this.aspectRatio,
    required this.sourcePage,
    this.imagePath,
  });

  final String id;
  final String? imagePath;

  /// Accessible semantic label (caption text or a page-based fallback).
  final String label;

  /// Intrinsic width / height ratio; values <= 0 fall back to 1.
  final double aspectRatio;
  final int sourcePage;
}

/// One ordered block of reflowed content for a single chapter.
class FlowBlock {
  const FlowBlock({
    required this.paragraphId,
    required this.text,
    required this.kind,
    required this.sourcePage,
    this.inlineCodeRuns = const [],
    this.figure,
  });

  FlowBlock.figure({required FlowFigure figure})
    : paragraphId = figure.id,
      text = '',
      kind = ParagraphKind.body,
      sourcePage = figure.sourcePage,
      inlineCodeRuns = const [],
      figure = figure;

  final String paragraphId;
  final String text;
  final ParagraphKind kind;
  final int sourcePage;

  /// Paragraph-relative inline code ranges (display-only).
  final List<LayoutRunFlag> inlineCodeRuns;

  /// Non-null for an inline figure block (never split across slices).
  final FlowFigure? figure;

  bool get isFigure => figure != null;
}

/// A contiguous slice of one paragraph rendered on a virtual page.
class PageSlice {
  const PageSlice({
    required this.paragraphId,
    required this.text,
    required this.startOffset,
    required this.endOffset,
    required this.blockKind,
    required this.sourcePage,
    this.spacingBefore = 0,
    this.inlineCodeRuns = const [],
    this.figure,
    this.figureHeight,
  });

  final String paragraphId;

  /// Text to paint for this slice (paragraph-relative offsets [startOffset] to
  /// [endOffset], minus a trailing newline).
  final String text;
  final int startOffset;
  final int endOffset;
  final ParagraphKind blockKind;
  final int sourcePage;

  /// Vertical gap inserted before this slice on its page.
  final double spacingBefore;

  /// Paragraph-relative inline code ranges (display-only).
  final List<LayoutRunFlag> inlineCodeRuns;

  /// Non-null when this slice is a whole inline figure.
  final FlowFigure? figure;

  /// Pagination-measured height reserved for [figure] on this page.
  final double? figureHeight;

  bool get isFigure => figure != null;

  bool containsOffset(int offset) =>
      offset >= startOffset && offset < endOffset;

  @override
  String toString() =>
      'PageSlice($paragraphId[$startOffset:$endOffset] "${text.length > 24 ? '${text.substring(0, 24)}…' : text}")';
}

class PaginationStyle {
  const PaginationStyle({
    required this.bodyStyle,
    required this.headingStyle,
    required this.quoteStyle,
    this.codeStyle,
    this.inlineCodeStyle,
    this.paragraphSpacing = 12,
    this.headingSpacing = 18,
    this.codeHorizontalPadding = kCodeBlockHorizontalPadding,
    this.codeVerticalPadding = kCodeBlockVerticalPadding,
  });

  final TextStyle bodyStyle;
  final TextStyle headingStyle;
  final TextStyle quoteStyle;
  final TextStyle? codeStyle;
  final TextStyle? inlineCodeStyle;
  final double paragraphSpacing;
  final double headingSpacing;
  final double codeHorizontalPadding;
  final double codeVerticalPadding;
}

class PaginationResult {
  const PaginationResult({required this.pages});

  /// Each page is an ordered list of slices.
  final List<List<PageSlice>> pages;

  int get pageCount => pages.length;

  bool get isEmpty => pages.isEmpty;

  int? pageForAnchor(String paragraphId, int charOffset) {
    int? paragraphPage;
    for (var p = 0; p < pages.length; p++) {
      for (final slice in pages[p]) {
        if (slice.paragraphId != paragraphId) continue;
        paragraphPage ??= p;
        if (charOffset >= slice.startOffset &&
            (charOffset < slice.endOffset ||
                (charOffset == slice.startOffset &&
                    slice.startOffset == slice.endOffset))) {
          return p;
        }
      }
    }
    return paragraphPage;
  }

  int? pageForParagraph(String paragraphId) {
    for (var p = 0; p < pages.length; p++) {
      for (final slice in pages[p]) {
        if (slice.paragraphId == paragraphId) return p;
      }
    }
    return null;
  }
}

class _LineChunk {
  const _LineChunk({
    required this.startOffset,
    required this.endOffset,
    required this.height,
  });

  final int startOffset;
  final int endOffset;
  final double height;
}

class _BlockLayout {
  _BlockLayout({required this.block, required this.style, required this.lines});

  final FlowBlock block;
  final TextStyle style;
  final List<_LineChunk> lines;

  FlowFigure? get figure => block.figure;

  double get height => lines.fold<double>(0, (sum, line) => sum + line.height);
}

/// Pure pagination: turns a chapter's [FlowBlock]s into virtual pages using
/// [TextPainter] line metrics. Headings stay with the next two body lines and
/// splits avoid one-line widows/orphans.
class Paginator {
  const Paginator();

  /// Character-measure helper: the reading column is capped at 70 characters
  /// (at 0.5em average advance) and kept at 32 characters when the viewport is
  /// wide enough.
  static double measureWidth({
    required double viewportWidth,
    required double fontSize,
    double minChars = 32,
    double maxChars = 70,
  }) {
    final charWidth = fontSize * 0.5;
    final minWidth = minChars * charWidth;
    final maxWidth = maxChars * charWidth;
    if (viewportWidth <= minWidth) return math.max(0, viewportWidth);
    return math.min(viewportWidth, maxWidth);
  }

  /// Responsive rendered height of an inline figure: fits the column width,
  /// caps tall figures at a sensible fraction of the page, and reserves the
  /// exact height used by pagination (preserving the intrinsic aspect ratio).
  static double figureHeightFor(
    FlowFigure figure, {
    required double width,
    required double pageHeight,
  }) {
    final availableWidth = math.max(1.0, width);
    final aspect = figure.aspectRatio > 0 ? figure.aspectRatio : 1.0;
    final naturalHeight = availableWidth / aspect;
    final maxHeight = math.max(60.0, math.min(pageHeight * 0.62, 460.0));
    final capped = math.min(naturalHeight, maxHeight);
    if (pageHeight > 0) return math.min(capped, pageHeight * 0.9);
    return capped;
  }

  PaginationResult paginate({
    required List<FlowBlock> blocks,
    required Size viewportSize,
    required PaginationStyle style,
  }) {
    if (blocks.isEmpty || viewportSize.width <= 0 || viewportSize.height <= 0) {
      return const PaginationResult(pages: []);
    }

    final layouts = <_BlockLayout>[];
    for (final block in blocks) {
      final blockStyle = _styleFor(block.kind, style);
      if (block.isFigure) {
        layouts.add(
          _BlockLayout(block: block, style: blockStyle, lines: const []),
        );
        continue;
      }
      final isCodeBlock = block.kind == ParagraphKind.code;
      final layoutWidth = isCodeBlock
          ? math.max(24.0, viewportSize.width - 2 * style.codeHorizontalPadding)
          : viewportSize.width;
      final tp = _layout(
        block.text,
        blockStyle,
        layoutWidth,
        inlineCodeRuns: isCodeBlock ? const [] : block.inlineCodeRuns,
        inlineStyle: style.inlineCodeStyle ?? inlineCodeTextStyle(blockStyle),
      );
      try {
        layouts.add(
          _BlockLayout(
            block: block,
            style: blockStyle,
            lines: _extractLines(tp, block.text),
          ),
        );
      } finally {
        tp.dispose();
      }
    }

    final pages = <List<PageSlice>>[];
    var current = <PageSlice>[];
    var used = 0.0;
    final pageHeight = viewportSize.height;
    ParagraphKind? previousKind;

    void newPage() {
      if (current.isNotEmpty) {
        pages.add(current);
        current = <PageSlice>[];
        used = 0;
      }
      previousKind = null;
    }

    double gapFor(ParagraphKind kind) {
      if (current.isEmpty) return 0;
      final prev = previousKind;
      if (prev == ParagraphKind.heading || kind == ParagraphKind.heading) {
        return style.headingSpacing;
      }
      return style.paragraphSpacing;
    }

    PageSlice sliceFor(
      _BlockLayout layout,
      int startLine,
      int endLine, {
      double spacingBefore = 0,
    }) {
      final start = layout.lines[startLine].startOffset;
      final end = layout.lines[endLine].endOffset;
      var text = layout.block.text.substring(start, end);
      if (text.endsWith('\n')) {
        text = text.substring(0, text.length - 1);
      }
      return PageSlice(
        paragraphId: layout.block.paragraphId,
        text: text,
        startOffset: start,
        endOffset: end,
        blockKind: layout.block.kind,
        sourcePage: layout.block.sourcePage,
        spacingBefore: spacingBefore,
        inlineCodeRuns: layout.block.inlineCodeRuns,
      );
    }

    double linesHeight(_BlockLayout layout, int startLine, int endLine) {
      var h = 0.0;
      for (var i = startLine; i <= endLine; i++) {
        h += layout.lines[i].height;
      }
      return h;
    }

    for (var blockIndex = 0; blockIndex < layouts.length; blockIndex++) {
      final layout = layouts[blockIndex];
      final figure = layout.figure;
      if (figure != null) {
        final figureHeight = figureHeightFor(
          figure,
          width: viewportSize.width,
          pageHeight: pageHeight,
        );
        var gap = gapFor(ParagraphKind.body);
        if (current.isNotEmpty &&
            used + gap + figureHeight > pageHeight + 0.01) {
          newPage();
          gap = 0;
        }
        current.add(
          PageSlice(
            paragraphId: figure.id,
            text: '',
            startOffset: 0,
            endOffset: 0,
            blockKind: ParagraphKind.body,
            sourcePage: figure.sourcePage,
            spacingBefore: gap,
            figure: figure,
            figureHeight: figureHeight,
          ),
        );
        used += gap + figureHeight;
        previousKind = null;
        continue;
      }
      final total = layout.lines.length;
      if (total == 0) continue;

      if (layout.block.kind == ParagraphKind.code) {
        final vpad = style.codeVerticalPadding * 2;
        final fullHeight = linesHeight(layout, 0, total - 1) + vpad;
        if (fullHeight <= pageHeight) {
          var gap = gapFor(ParagraphKind.code);
          if (current.isNotEmpty &&
              used + gap + fullHeight > pageHeight + 0.01) {
            newPage();
            gap = 0;
          }
          current.add(sliceFor(layout, 0, total - 1, spacingBefore: gap));
          used += gap + fullHeight;
          previousKind = ParagraphKind.code;
          continue;
        }
        // Taller than a page: split only at logical (newline) line
        // boundaries; a single soft-wrapped visual line never splits across
        // pages unless it alone exceeds a whole page.
        bool endsLogicalLine(int index) {
          final end = layout.lines[index].endOffset;
          final source = layout.block.text;
          if (end >= source.length) return true;
          return end > 0 && source.codeUnitAt(end - 1) == 0x0A;
        }

        var codeLine = 0;
        while (codeLine < total) {
          final sliceGap = gapFor(ParagraphKind.code);
          final remaining = pageHeight - used - sliceGap - vpad;
          var fitHeight = 0.0;
          var fitCount = 0;
          var lastLogicalFit = 0;
          for (var i = codeLine; i < total; i++) {
            final lineH = layout.lines[i].height;
            if (fitHeight + lineH <= remaining + 0.01) {
              fitHeight += lineH;
              fitCount++;
              if (endsLogicalLine(i)) lastLogicalFit = fitCount;
            } else {
              break;
            }
          }
          final linesLeft = total - codeLine;
          if (fitCount < linesLeft && lastLogicalFit > 0) {
            fitCount = lastLogicalFit;
            fitHeight = linesHeight(layout, codeLine, codeLine + fitCount - 1);
          }
          if (fitCount == 0) {
            if (current.isNotEmpty) {
              newPage();
              continue;
            }
            fitCount = 1;
            fitHeight = layout.lines[codeLine].height;
          }
          current.add(
            sliceFor(
              layout,
              codeLine,
              codeLine + fitCount - 1,
              spacingBefore: sliceGap,
            ),
          );
          used += sliceGap + fitHeight + vpad;
          previousKind = ParagraphKind.code;
          codeLine += fitCount;
          if (codeLine < total) newPage();
        }
        continue;
      }

      final isHeading = layout.block.kind == ParagraphKind.heading;

      if (isHeading) {
        // Keep headings with the next two body lines.
        var needed = linesHeight(layout, 0, total - 1);
        var gap = gapFor(layout.block.kind);
        if (blockIndex + 1 < layouts.length) {
          final next = layouts[blockIndex + 1];
          final nextCount = math.min(2, next.lines.length);
          if (nextCount > 0) {
            needed += style.headingSpacing;
            needed += linesHeight(next, 0, nextCount - 1);
          }
        }
        if (current.isNotEmpty && used + gap + needed > pageHeight) {
          newPage();
          gap = 0;
        }
        final headingHeight = linesHeight(layout, 0, total - 1);
        if (used + gap + headingHeight <= pageHeight + 0.01) {
          current.add(sliceFor(layout, 0, total - 1, spacingBefore: gap));
          used += gap + headingHeight;
          previousKind = layout.block.kind;
          continue;
        }
        // Heading taller than a page: fall through to line splitting.
      }

      var lineCursor = 0;
      while (lineCursor < total) {
        var gap = gapFor(layout.block.kind);
        final remaining = pageHeight - used - gap;
        // Count how many remaining lines fit on this page.
        var fitHeight = 0.0;
        var fitCount = 0;
        for (var i = lineCursor; i < total; i++) {
          final lineH = layout.lines[i].height;
          if (fitHeight + lineH <= remaining + 0.01) {
            fitHeight += lineH;
            fitCount++;
          } else {
            break;
          }
        }

        final linesLeft = total - lineCursor;
        if (fitCount >= linesLeft) {
          current.add(
            sliceFor(layout, lineCursor, total - 1, spacingBefore: gap),
          );
          used += gap + fitHeight;
          previousKind = layout.block.kind;
          break;
        }

        // Split point is within the paragraph.
        var take = fitCount;
        final pageHasContent = current.isNotEmpty;

        // Avoid a one-line widow at the bottom of the current page.
        if (take == 1 && pageHasContent && linesLeft > 1) {
          take = 0;
        }
        // Avoid a one-line orphan at the top of the next page by moving
        // another line to the next page (2+2 instead of 3+1). When only three
        // lines remain and two fit, a 2+1 split is unavoidable.
        if (take > 0 && linesLeft - take == 1 && linesLeft >= 4) {
          take -= 1;
        }
        // A single remaining line on a non-empty page must move the whole
        // block to the next page; on an empty page it must still progress.
        if (take == 0 && !pageHasContent) {
          take = 1;
        }

        if (take == 0) {
          newPage();
          continue;
        }

        current.add(
          sliceFor(
            layout,
            lineCursor,
            lineCursor + take - 1,
            spacingBefore: gap,
          ),
        );
        used += gap + linesHeight(layout, lineCursor, lineCursor + take - 1);
        previousKind = layout.block.kind;
        lineCursor += take;
        if (lineCursor < total) {
          newPage();
        }
      }
    }

    if (current.isNotEmpty) {
      pages.add(current);
    }
    return PaginationResult(pages: pages);
  }

  static TextStyle _styleFor(ParagraphKind kind, PaginationStyle style) {
    switch (kind) {
      case ParagraphKind.heading:
        return style.headingStyle;
      case ParagraphKind.quote:
        return style.quoteStyle;
      case ParagraphKind.code:
        return style.codeStyle ??
            style.bodyStyle.copyWith(
              fontFamily: kCodeFontFamily,
              letterSpacing: 0,
            );
      case ParagraphKind.body:
      case ParagraphKind.listItem:
      case ParagraphKind.pagePlaceholder:
        return style.bodyStyle;
    }
  }

  static TextPainter _layout(
    String text,
    TextStyle style,
    double width, {
    List<LayoutRunFlag> inlineCodeRuns = const [],
    TextStyle? inlineStyle,
  }) {
    TextSpan span;
    if (inlineCodeRuns.isEmpty) {
      span = TextSpan(text: text, style: style);
    } else {
      final boundaries = <int>{0, text.length};
      for (final run in inlineCodeRuns) {
        boundaries
          ..add(run.start.clamp(0, text.length))
          ..add(run.end.clamp(0, text.length));
      }
      final sorted = boundaries.toList()..sort();
      final codeStyle = inlineStyle ?? inlineCodeTextStyle(style);
      final children = <InlineSpan>[];
      for (var i = 0; i + 1 < sorted.length; i++) {
        final a = sorted[i];
        final b = sorted[i + 1];
        if (b <= a) continue;
        final inCode = inlineCodeRuns.any(
          (run) => run.start <= a && run.end >= b,
        );
        children.add(
          TextSpan(
            text: text.substring(a, b),
            style: inCode ? codeStyle : null,
          ),
        );
      }
      span = TextSpan(style: style, children: children);
    }
    final tp = TextPainter(
      text: span,
      textDirection: TextDirection.ltr,
      maxLines: null,
      textWidthBasis: TextWidthBasis.parent,
    );
    tp.layout(maxWidth: width);
    return tp;
  }

  static List<_LineChunk> _extractLines(TextPainter tp, String text) {
    if (text.isEmpty) return const [];
    final metrics = tp.computeLineMetrics();
    if (metrics.isEmpty) {
      return [
        _LineChunk(startOffset: 0, endOffset: text.length, height: tp.height),
      ];
    }

    // Resolve each visual line's text range from the caret position at the
    // start and end of the line's vertical center. This handles both soft
    // wraps and explicit newlines (where getLineBoundary can merge lines).
    final rawStarts = <int>[];
    final rawEnds = <int>[];
    var yTop = 0.0;
    for (final metric in metrics) {
      final yMid = yTop + metric.height / 2;
      yTop += metric.height;
      rawStarts.add(
        tp.getPositionForOffset(Offset(0, yMid)).offset.clamp(0, text.length),
      );
      rawEnds.add(
        tp
            .getPositionForOffset(Offset(tp.width + 4, yMid))
            .offset
            .clamp(0, text.length),
      );
    }

    final chunks = <_LineChunk>[];
    var cursor = 0;
    for (var i = 0; i < metrics.length; i++) {
      final start = i == 0 ? 0 : cursor;
      var end = rawEnds[i];
      if (end < start) end = start;
      // Include the newline/gap between this line and the next in this
      // chunk so slice offsets stay contiguous.
      if (i + 1 < metrics.length && rawStarts[i + 1] > end) {
        end = rawStarts[i + 1];
      }
      if (end <= start && start < text.length) {
        end = math.min(text.length, start + 1);
      }
      end = end.clamp(start, text.length);
      chunks.add(
        _LineChunk(
          startOffset: start,
          endOffset: end,
          height: metrics[i].height,
        ),
      );
      cursor = end;
    }
    if (chunks.isNotEmpty && cursor < text.length) {
      final last = chunks.removeLast();
      chunks.add(
        _LineChunk(
          startOffset: last.startOffset,
          endOffset: text.length,
          height: last.height,
        ),
      );
    }
    return chunks;
  }
}
