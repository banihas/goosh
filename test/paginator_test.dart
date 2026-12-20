import 'package:flutter/painting.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/paragraph_layout.dart';
import 'package:pagevoice/features/reader/pagination/paginator.dart';

const _bodyStyle = TextStyle(fontSize: 16, height: 1.4);
const _headingStyle = TextStyle(
  fontSize: 22,
  height: 1.2,
  fontWeight: FontWeight.w600,
);
const _quoteStyle = TextStyle(
  fontSize: 16,
  height: 1.4,
  fontStyle: FontStyle.italic,
);
const _style = PaginationStyle(
  bodyStyle: _bodyStyle,
  headingStyle: _headingStyle,
  quoteStyle: _quoteStyle,
  paragraphSpacing: 8,
  headingSpacing: 12,
);

FlowBlock _block(
  String id,
  String text, {
  ParagraphKind kind = ParagraphKind.body,
  int sourcePage = 1,
}) {
  return FlowBlock(
    paragraphId: id,
    text: text,
    kind: kind,
    sourcePage: sourcePage,
  );
}

int _lineCount(String text, TextStyle style, double width) {
  final tp = TextPainter(
    text: TextSpan(text: text, style: style),
    textDirection: TextDirection.ltr,
    maxLines: null,
  )..layout(maxWidth: width);
  final count = tp.computeLineMetrics().length;
  tp.dispose();
  return count;
}

double _lineHeight(TextStyle style) {
  final tp = TextPainter(
    text: TextSpan(text: 'Line', style: style),
    textDirection: TextDirection.ltr,
    maxLines: null,
  )..layout(maxWidth: 1000);
  final height = tp.computeLineMetrics().first.height;
  tp.dispose();
  return height;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('measureWidth keeps the column between 32 and 70 characters', () {
    expect(Paginator.measureWidth(viewportWidth: 2000, fontSize: 18), 70 * 9);
    expect(Paginator.measureWidth(viewportWidth: 500, fontSize: 18), 500);
    expect(Paginator.measureWidth(viewportWidth: 100, fontSize: 18), 100);
    expect(Paginator.measureWidth(viewportWidth: 400, fontSize: 16), 400);
    // 32 chars * 8px = 256; a 300px viewport uses 300, not less than 256.
    expect(Paginator.measureWidth(viewportWidth: 300, fontSize: 16), 300);
  });

  test('paginates a long chapter with contiguous paragraph-relative offsets', () {
    final text = List.filled(90, 'alpha').join(' ');
    final result = const Paginator().paginate(
      blocks: [_block('p000001', text)],
      viewportSize: const Size(320, 240),
      style: _style,
    );
    expect(result.pageCount, greaterThan(1));
    final allSlices = result.pages.expand((p) => p).toList();
    expect(allSlices.first.startOffset, 0);
    for (var i = 1; i < allSlices.length; i++) {
      expect(allSlices[i].startOffset, allSlices[i - 1].endOffset);
    }
    expect(allSlices.last.endOffset, text.length);
    for (final slice in allSlices) {
      expect(slice.paragraphId, 'p000001');
      expect(slice.text, isNotEmpty);
      expect(
        text.substring(slice.startOffset, slice.startOffset + slice.text.length),
        slice.text,
      );
    }
  });

  test('maps anchors to pages before and after resize and font changes', () {
    final paragraphs = <FlowBlock>[
      _block(
        'p1',
        List.filled(50, 'alpha').join(' '),
        kind: ParagraphKind.body,
      ),
      _block('p2', 'Chapter Heading', kind: ParagraphKind.heading),
      _block(
        'p3',
        List.filled(60, 'bravo').join(' '),
        kind: ParagraphKind.body,
      ),
    ];
    const paginator = Paginator();
    final first = paginator.paginate(
      blocks: paragraphs,
      viewportSize: const Size(320, 260),
      style: _style,
    );
    expect(first.pageCount, greaterThan(2));
    final midPage = first.pageCount ~/ 2;
    final anchorSlice = first.pages[midPage].first;
    final anchor = (anchorSlice.paragraphId, anchorSlice.startOffset);

    void expectAnchorPreserved(PaginationResult result) {
      final page = result.pageForAnchor(anchor.$1, anchor.$2);
      expect(page, isNotNull);
      final slices = result.pages[page!];
      final match = slices.where(
        (s) =>
            s.paragraphId == anchor.$1 &&
            anchor.$2 >= s.startOffset &&
            anchor.$2 < s.endOffset,
      );
      expect(match, isNotEmpty, reason: 'anchor not contained after repagination');
    }

    // Narrower viewport.
    final resized = paginator.paginate(
      blocks: paragraphs,
      viewportSize: const Size(220, 220),
      style: _style,
    );
    expectAnchorPreserved(resized);

    // Larger font / line height.
    final largerStyle = PaginationStyle(
      bodyStyle: _bodyStyle.copyWith(fontSize: 20, height: 1.6),
      headingStyle: _headingStyle.copyWith(fontSize: 26),
      quoteStyle: _quoteStyle.copyWith(fontSize: 20),
      paragraphSpacing: 10,
      headingSpacing: 14,
    );
    final largerFont = paginator.paginate(
      blocks: paragraphs,
      viewportSize: const Size(320, 260),
      style: largerStyle,
    );
    expectAnchorPreserved(largerFont);

    // fallback to paragraph-level mapping.
    final fallbackPage = resized.pageForParagraph('p2');
    expect(fallbackPage, isNotNull);
    expect(resized.pages[fallbackPage!].any((s) => s.paragraphId == 'p2'), isTrue);
  });

  test('keeps headings with the next two body lines', () {
    final filler = List.generate(8, (i) => 'Filler line $i here').join('\n');
    final heading = _block(
      'h1',
      'Heading Title',
      kind: ParagraphKind.heading,
    );
    final bodyText = List.generate(6, (i) => 'Body line $i here').join('\n');
    final body = _block('b1', bodyText);
    const width = 320.0;
    final bodyLine = _lineHeight(_bodyStyle);
    final headingLine = _lineHeight(_headingStyle);
    // Room for the 8 filler lines plus heading + one body line, but not two.
    final pageHeight =
        8 * bodyLine + headingLine + _style.headingSpacing + bodyLine * 1.5;
    for (var height = pageHeight; height < pageHeight + 160; height += 23) {
      final result = const Paginator().paginate(
        blocks: [_block('f1', filler), heading, body],
        viewportSize: Size(width, height),
        style: _style,
      );
      for (var p = 0; p < result.pageCount; p++) {
        final slices = result.pages[p];
        for (var s = 0; s < slices.length; s++) {
          final slice = slices[s];
          if (slice.paragraphId != 'h1') continue;
          // Heading must be a whole block slice and not the last slice on the
          // page when more content follows.
          expect(slice.startOffset, 0);
          expect(slice.endOffset, 'Heading Title'.length);
          if (p < result.pageCount - 1) {
            expect(
              s < slices.length - 1,
              isTrue,
              reason: 'heading stranded at page bottom (height=$height)',
            );
            final next = slices[s + 1];
            if (next.paragraphId == 'b1' && next.startOffset == 0) {
              final lines = _lineCount(next.text, _bodyStyle, width);
              expect(
                lines,
                greaterThanOrEqualTo(2),
                reason: 'heading kept with fewer than two body lines',
              );
            }
          }
        }
      }
    }
  });

  test('avoids one-line widows and orphans when splitting', () {
    final text = List.generate(7, (i) => 'Line $i').join('\n');
    expect(_lineCount(text, _bodyStyle, 320), 7);
    final lineHeight = _lineHeight(_bodyStyle);
    final result = const Paginator().paginate(
      blocks: [_block('p1', text)],
      viewportSize: Size(320, lineHeight * 3 + 0.5),
      style: _style,
    );
    final counts = [
      for (final page in result.pages)
        _lineCount(
          page.map((s) => s.text).join('\n'),
          _bodyStyle,
          320,
        ),
    ];
    expect(result.pageCount, 3);
    expect(counts, [3, 2, 2]);
    expect(counts.every((c) => c >= 2), isTrue);
  });

  test('moves a two-line paragraph rather than leaving one line behind', () {
    final filler = List.generate(4, (i) => 'Filler $i').join('\n');
    final lineHeight = _lineHeight(_bodyStyle);
    final pageHeight = lineHeight * 4 + _style.paragraphSpacing + lineHeight * 1.5;
    final result = const Paginator().paginate(
      blocks: [
        _block('f1', filler),
        _block('p2', 'First line\nSecond line'),
      ],
      viewportSize: Size(320, pageHeight),
      style: _style,
    );
    // The two-line paragraph moves to the next page whole instead of leaving
    // a single line at the bottom of the first page.
    final p2Page = result.pageForParagraph('p2')!;
    expect(p2Page, 1);
    final p2Slice = result.pages[p2Page].single;
    expect(p2Slice.paragraphId, 'p2');
    expect(p2Slice.startOffset, 0);
    expect(p2Slice.endOffset, 'First line\nSecond line'.length);
    expect(result.pages.first.every((s) => s.paragraphId == 'f1'), isTrue);
  });

  test('preserves source pages and block kinds on slices', () {
    final result = const Paginator().paginate(
      blocks: [
        _block('h', 'Title', kind: ParagraphKind.heading, sourcePage: 3),
        _block(
          'q',
          'A quoted sentence.',
          kind: ParagraphKind.quote,
          sourcePage: 4,
        ),
        _block('l', '• item', kind: ParagraphKind.listItem, sourcePage: 4),
      ],
      viewportSize: const Size(320, 400),
      style: _style,
    );
    final slices = result.pages.expand((p) => p).toList();
    expect(slices.map((s) => s.paragraphId).toList(), ['h', 'q', 'l']);
    expect(slices.map((s) => s.blockKind).toList(), [
      ParagraphKind.heading,
      ParagraphKind.quote,
      ParagraphKind.listItem,
    ]);
    expect(slices.map((s) => s.sourcePage).toList(), [3, 4, 4]);
    expect(slices[0].spacingBefore, 0);
    expect(slices[1].spacingBefore, greaterThan(0));
  });

  test('figure blocks stay whole, reserve measured height and do not overflow', () {
    final figure = FlowFigure(
      id: 'f000001',
      imagePath: 'figures/book/f000001.jpg',
      label: 'Figure 1: Wide diagram',
      aspectRatio: 2.0,
      sourcePage: 1,
    );
    final filler = List.generate(3, (i) => 'Filler line $i').join('\n');
    final result = const Paginator().paginate(
      blocks: [
        _block('p1', filler),
        FlowBlock.figure(figure: figure),
        _block('p2', 'Figure 1: Caption paragraph.'),
      ],
      viewportSize: const Size(320, 300),
      style: _style,
    );
    final figureSlices = result.pages
        .expand((page) => page)
        .where((slice) => slice.isFigure)
        .toList();
    expect(figureSlices, hasLength(1));
    final slice = figureSlices.single;
    expect(slice.figure?.id, 'f000001');
    expect(slice.figureHeight, isNotNull);
    expect(
      slice.figureHeight,
      closeTo(
        Paginator.figureHeightFor(
          figure,
          width: 320,
          pageHeight: 300,
        ),
        0.01,
      ),
    );
    expect(slice.figureHeight, lessThanOrEqualTo(300));
    // The caption follows the figure in reading order.
    final captionPage = result.pageForParagraph('p2');
    final figurePage = result.pages.indexWhere(
      (page) => page.any((s) => s.isFigure),
    );
    expect(captionPage, isNotNull);
    expect(figurePage, lessThanOrEqualTo(captionPage!));
    // No virtual page exceeds the viewport height.
    for (final page in result.pages) {
      final bodyLine = _lineHeight(_bodyStyle);
      var used = 0.0;
      for (final s in page) {
        used += s.spacingBefore;
        if (s.isFigure) {
          used += s.figureHeight ?? 0;
        } else {
          used += _lineCount(s.text, _bodyStyle, 320) * bodyLine;
        }
      }
      expect(used, lessThanOrEqualTo(300 + 0.5));
    }
  });

  test('code blocks stay whole when they fit and preserve line breaks', () {
    final filler = List.generate(8, (i) => 'Filler line $i here').join('\n');
    final code = List.generate(
      6,
      (i) => i == 0 ? 'def total(items):' : '    total += items[$i]',
    ).join('\n');
    final bodyLine = _lineHeight(_bodyStyle);
    final codeLine = _lineHeight(const TextStyle(fontFamily: 'RobotoMono', fontSize: 14, height: 1.4));
    // Fits the filler or the code block alone, but not both together.
    final pageHeight = bodyLine * 8 + codeLine * 2;
    final style = PaginationStyle(
      bodyStyle: _bodyStyle,
      headingStyle: _headingStyle,
      quoteStyle: _quoteStyle,
      codeStyle: const TextStyle(fontFamily: 'RobotoMono', fontSize: 14, height: 1.4),
    );
    final result = const Paginator().paginate(
      blocks: [_block('f1', filler), _block('c1', code, kind: ParagraphKind.code)],
      viewportSize: Size(320, pageHeight),
      style: style,
    );
    expect(result.pageCount, 2);
    expect(result.pages.first.every((s) => s.paragraphId == 'f1'), isTrue);
    final codePage = result.pages[1];
    expect(codePage, hasLength(1));
    final slice = codePage.single;
    expect(slice.paragraphId, 'c1');
    expect(slice.blockKind, ParagraphKind.code);
    expect(slice.text, code);
    expect(slice.startOffset, 0);
    expect(slice.endOffset, code.length);
    expect(slice.text.split('\n').every((l) => l.isNotEmpty), isTrue);
    // Measured height fits the page including code padding.
    final measured = codeLine * 6 + kCodeBlockVerticalPadding * 2;
    expect(measured, lessThanOrEqualTo(pageHeight + 0.5));
  });

  test('tall code blocks split only at line boundaries without overflow', () {
    final lines = List.generate(
      26,
      (i) => i % 3 == 0 ? 'def line$i(value):' : '    result$i = value + $i',
    );
    final code = lines.join('\n');
    const codeStyle = TextStyle(
      fontFamily: 'RobotoMono',
      fontSize: 14,
      height: 1.4,
    );
    const width = 220.0;
    const pageHeight = 130.0;
    final style = PaginationStyle(
      bodyStyle: _bodyStyle,
      headingStyle: _headingStyle,
      quoteStyle: _quoteStyle,
      codeStyle: codeStyle,
    );
    final result = const Paginator().paginate(
      blocks: [_block('c1', code, kind: ParagraphKind.code)],
      viewportSize: const Size(width, pageHeight),
      style: style,
    );
    expect(result.pageCount, greaterThan(1));
    final slices = result.pages.expand((page) => page).toList();
    expect(slices.every((s) => s.blockKind == ParagraphKind.code), isTrue);
    expect(slices.first.startOffset, 0);
    for (var i = 1; i < slices.length; i++) {
      expect(slices[i].startOffset, slices[i - 1].endOffset);
    }
    expect(slices.last.endOffset, code.length);
    for (final slice in slices) {
      final sliceLines = slice.text.split('\n');
      for (final line in sliceLines) {
        expect(lines, contains(line), reason: 'split midline: $line');
      }
    }
    // Reconstruct the whole block from slices.
    final reconstructed = slices.map((s) => s.text).join('\n');
    expect(reconstructed, code);
    // Every page's measured content (wrapped at code width minus padding)
    // stays within the viewport height.
    final codeLineCount = _lineCount(code.split('\n').first, codeStyle, width - 2 * kCodeBlockHorizontalPadding);
    expect(codeLineCount, greaterThanOrEqualTo(1));
    for (final page in result.pages) {
      var used = 0.0;
      for (final slice in page) {
        used += slice.spacingBefore;
        used += _lineCount(slice.text, codeStyle, width - 2 * kCodeBlockHorizontalPadding) *
                _lineHeight(codeStyle) +
            kCodeBlockVerticalPadding * 2;
      }
      expect(used, lessThanOrEqualTo(pageHeight + 0.5));
    }
  });

  test('inline code runs propagate to slices without changing text or offsets', () {
    final text = List.filled(30, 'set total_count before calling compute_value(items)').join(' ');
    final runStart = text.indexOf('total_count');
    final run = LayoutRunFlag(
      start: runStart,
      end: runStart + 'total_count'.length,
    );
    final block = FlowBlock(
      paragraphId: 'p1',
      text: text,
      kind: ParagraphKind.body,
      sourcePage: 1,
      inlineCodeRuns: [run],
    );
    final result = const Paginator().paginate(
      blocks: [block],
      viewportSize: const Size(600, 220),
      style: _style,
    );
    expect(result.pageCount, greaterThan(1));
    final slices = result.pages.expand((page) => page).toList();
    expect(slices.every((s) => s.inlineCodeRuns.length == 1), isTrue);
    expect(slices.every((s) => s.inlineCodeRuns.single == run), isTrue);
    expect(slices.first.startOffset, 0);
    for (var i = 1; i < slices.length; i++) {
      expect(slices[i].startOffset, slices[i - 1].endOffset);
    }
    expect(slices.last.endOffset, text.length);
    for (final slice in slices) {
      expect(
        text.substring(slice.startOffset, slice.startOffset + slice.text.length),
        slice.text,
      );
    }
  });

  test('tall figures are capped at a sensible height and preserve aspect', () {
    final tall = FlowFigure(
      id: 'f-tall',
      label: 'Tall figure',
      aspectRatio: 0.25,
      sourcePage: 1,
    );
    final height = Paginator.figureHeightFor(
      tall,
      width: 320,
      pageHeight: 800,
    );
    expect(height, greaterThan(60));
    expect(height, lessThan(800));
    expect(height, lessThanOrEqualTo(460 + 0.01));
  });

}

