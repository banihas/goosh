import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/text_layout.dart';

LayoutFragment _frag(
  String text,
  double left,
  double top, {
  double width = 40,
  double height = 10,
}) {
  return LayoutFragment(
    text: text,
    left: left,
    top: top,
    right: left + width,
    bottom: top + height,
  );
}

LayoutLine _line(
  String text,
  double top, {
  double height = 10,
  double left = 20,
  int column = 0,
}) {
  return LayoutLine(
    text: text,
    left: left,
    right: left + 100,
    top: top,
    bottom: top + height,
    column: column,
  );
}

void main() {
  group('TextLayout.normalizeRect', () {
    test('handles all four page rotations', () {
      // PDF rect at top-left: left=10, top=790, right=110, bottom=780 on a
      // 600x800 page.
      LayoutFragment norm(int turns) => TextLayout.normalizeRect(
        text: 'word',
        left: 10,
        pdfTop: 790,
        right: 110,
        pdfBottom: 780,
        pageWidth: 600,
        pageHeight: 800,
        quarterTurnsClockwise: turns,
      );

      final none = norm(0);
      expect(none.left, 10);
      expect(none.top, 10);
      expect(none.right, 110);
      expect(none.bottom, 20);

      final cw90 = norm(1);
      expect(cw90.left, 780);
      expect(cw90.top, 10);
      expect(cw90.right, 790);
      expect(cw90.bottom, 110);

      final cw180 = norm(2);
      expect(cw180.left, 490);
      expect(cw180.top, 780);
      expect(cw180.right, 590);
      expect(cw180.bottom, 790);

      final cw270 = norm(3);
      expect(cw270.left, 10);
      expect(cw270.top, 490);
      expect(cw270.right, 20);
      expect(cw270.bottom, 590);
    });
  });

  group('TextLayout.groupLines', () {
    test('reads a clean two-column page left column first', () {
      final fragments = <LayoutFragment>[];
      for (var i = 0; i < 3; i++) {
        fragments.add(_frag('Left$i', 30, 100 + i * 14.0, width: 60));
        fragments.add(_frag('Right$i', 440, 100 + i * 14.0, width: 60));
      }
      final lines = TextLayout.groupLines(fragments, 600);
      expect(lines.map((l) => l.text).toList(), [
        'Left0',
        'Left1',
        'Left2',
        'Right0',
        'Right1',
        'Right2',
      ]);
      expect(lines.map((l) => l.column).toList(), [0, 0, 0, 1, 1, 1]);
    });

    test('falls back to full-width order when a fragment crosses the band', () {
      final fragments = <LayoutFragment>[
        _frag('Left0', 30, 100, width: 60),
        _frag('Right0', 440, 100, width: 60),
        _frag('Left1', 30, 114, width: 60),
        _frag('Right1', 440, 114, width: 60),
        _frag('Left2', 30, 128, width: 60),
        _frag('Right2', 440, 128, width: 60),
        // Widest title crosses the central 40-60% band.
        _frag('A Wide Centered Title', 250, 40, width: 120),
      ];
      final lines = TextLayout.groupLines(fragments, 600);
      expect(lines.every((l) => l.column == 0), isTrue);
      expect(lines.any((l) => l.text.contains('Left0') && l.text.contains('Right0')), isTrue);
    });

    test('requires at least three lines on each side for two columns', () {
      final fragments = <LayoutFragment>[
        _frag('Left0', 30, 100, width: 60),
        _frag('Left1', 30, 114, width: 60),
        _frag('Right0', 440, 100, width: 60),
        _frag('Right1', 440, 114, width: 60),
        _frag('Right2', 440, 128, width: 60),
      ];
      final lines = TextLayout.groupLines(fragments, 600);
      expect(lines.every((l) => l.column == 0), isTrue);
    });

    test('groups words by vertical overlap and sorts top to bottom', () {
      final fragments = <LayoutFragment>[
        _frag('world', 60, 101, width: 40),
        _frag('Second', 20, 130, width: 50),
        _frag('Hello', 20, 100, width: 35),
      ];
      final lines = TextLayout.groupLines(fragments, 600);
      expect(lines.map((l) => l.text).toList(), ['Hello world', 'Second']);
    });
  });

  group('TextLayout.removeRunningHeadersFooters', () {
    Map<int, List<LayoutLine>> pagesWithHeader(int repeated) {
      return {
        for (var page = 1; page <= 5; page++)
          page: [
            _line('Running Header', 2, height: 6),
            _line('Body text on page $page', 100 + page * 0.0),
            _line('Footer', 790, height: 6),
          ],
      };
    }

    test('removes lines repeated on at least 60% of five or more pages', () {
      final cleaned = TextLayout.removeRunningHeadersFooters(
        linesByPage: pagesWithHeader(3),
        pageHeights: {for (var i = 1; i <= 5; i++) i: 800},
        pageCount: 5,
      );
      expect(
        cleaned.values.expand((l) => l).any((l) => l.text == 'Running Header'),
        isFalse,
      );
      // Footer repeated on all 5 pages is also removed.
      expect(
        cleaned.values.expand((l) => l).any((l) => l.text == 'Footer'),
        isFalse,
      );
      expect(cleaned.values.expand((l) => l).length, 5);
    });

    test('normalises page numbers when matching repeated footers', () {
      final lines = {
        for (var page = 1; page <= 5; page++)
          page: [
            _line('Body $page', 200),
            _line('Page $page', 790, height: 6),
          ],
      };
      final cleaned = TextLayout.removeRunningHeadersFooters(
        linesByPage: lines,
        pageHeights: {for (var i = 1; i <= 5; i++) i: 800},
        pageCount: 5,
      );
      expect(
        cleaned.values.expand((l) => l).any((l) => l.text.startsWith('Page ')),
        isFalse,
      );
    });

    test('keeps headers repeated on a minority of pages', () {
      final lines = {
        1: [_line('Occasional Header', 2, height: 6), _line('Body one', 200)],
        2: [_line('Occasional Header', 2, height: 6), _line('Body two', 200)],
        3: [_line('Other', 2, height: 6), _line('Body three', 200)],
        4: [_line('Other', 2, height: 6), _line('Body four', 200)],
        5: [_line('Other', 2, height: 6), _line('Body five', 200)],
      };
      // "Other" repeats on 3/5 pages and is removed; "Occasional Header" on
      // 2/5 stays.
      final cleaned = TextLayout.removeRunningHeadersFooters(
        linesByPage: lines,
        pageHeights: {for (var i = 1; i <= 5; i++) i: 800},
        pageCount: 5,
      );
      expect(
        cleaned.values.expand((l) => l).where((l) => l.text == 'Occasional Header').length,
        2,
      );
      expect(cleaned.values.expand((l) => l).any((l) => l.text == 'Other'), isFalse);
    });

    test('does not remove headers in documents shorter than five pages', () {
      final lines = {
        1: [_line('Header', 2, height: 6), _line('One', 200)],
        2: [_line('Header', 2, height: 6), _line('Two', 200)],
        3: [_line('Header', 2, height: 6), _line('Three', 200)],
      };
      final cleaned = TextLayout.removeRunningHeadersFooters(
        linesByPage: lines,
        pageHeights: {1: 800, 2: 800, 3: 800},
        pageCount: 3,
      );
      expect(
        cleaned.values.expand((l) => l).where((l) => l.text == 'Header').length,
        3,
      );
    });
  });

  group('TextLayout paragraphs and headings', () {
    LayoutPage layoutLines(List<LayoutLine> lines, {double width = 400}) {
      final fragments = <LayoutFragment>[];
      var pageNumber = 1;
      for (final line in lines) {
        pageNumber = line.column == 0 ? pageNumber : pageNumber;
        fragments.add(
          LayoutFragment(
            text: line.text,
            left: line.left,
            top: line.top,
            right: line.right,
            bottom: line.bottom,
          ),
        );
      }
      return TextLayout.layoutSinglePage(
        PageLayoutInput(
          pageNumber: pageNumber,
          width: width,
          height: 600,
          fragments: fragments,
        ),
      );
    }

    test('splits paragraphs on sentence punctuation plus uppercase start', () {
      final page = layoutLines([
        _line('First sentence ends here.', 100, height: 12),
        _line('Second sentence starts now.', 113, height: 12),
        _line('third line continues lowercase.', 126, height: 12),
      ]);
      expect(page.blocks.map((b) => b.text).toList(), [
        'First sentence ends here.',
        'Second sentence starts now. third line continues lowercase.',
      ]);
    });

    test('splits paragraphs on vertical gaps above 0.6 median spacing', () {
      final lines = <LayoutLine>[
        _line('line one without punctuation', 100, height: 12),
        _line('line two continues closely', 113, height: 12),
        _line('line three follows closely', 126, height: 12),
        _line('line four after a gap', 160, height: 12),
      ];
      final page = layoutLines(lines);
      expect(page.blocks.map((b) => b.text).toList(), [
        'line one without punctuation line two continues closely line three follows closely',
        'line four after a gap',
      ]);
    });

    test('dehyphenates line-end hyphens', () {
      final page = layoutLines([
        _line('The interna-', 100, height: 12),
        _line('tional reader keeps going', 113, height: 12),
      ]);
      expect(page.blocks.single.text, 'The international reader keeps going');
    });

    test('detects headings by estimated line height, length and period', () {
      final lines = <LayoutLine>[
        _line('A Big Heading', 10, height: 18),
        _line('Body line one with several words.', 60, height: 11),
        _line('Body line two with several words.', 75, height: 11),
        _line('Body line three with several words.', 90, height: 11),
        _line('Body line four with several words.', 105, height: 11),
        _line('Not a heading because it ends with a period.', 140, height: 18),
        _line('x' * 121, 170, height: 18),
      ];
      final page = layoutLines(lines);
      final headings = page.blocks
          .where((b) => b.kind == ParagraphKind.heading)
          .map((b) => b.text)
          .toList();
      expect(headings, ['A Big Heading']);
    });

    test('classifies list items and quotes', () {
      final page = layoutLines([
        _line('\u2022 A bullet item line', 100, height: 12),
        _line('\u201CA quoted sentence\u201D', 140, height: 12),
        _line('Ordinary body sentence.', 180, height: 12),
      ]);
      expect(page.blocks[0].kind, ParagraphKind.listItem);
      expect(page.blocks[1].kind, ParagraphKind.quote);
      expect(page.blocks[2].kind, ParagraphKind.body);
    });

    test('retains page placeholder responsibility on empty pages', () {
      final page = TextLayout.layoutSinglePage(
        const PageLayoutInput(
          pageNumber: 1,
          width: 400,
          height: 600,
          fragments: [],
        ),
      );
      expect(page.hadText, isFalse);
      expect(page.blocks, isEmpty);
    });
  });

  test('layoutDocument exposes heading blocks across pages', () {
    final inputs = <PageLayoutInput>[
      const PageLayoutInput(
        pageNumber: 1,
        width: 400,
        height: 600,
        fragments: [
          LayoutFragment(
            text: 'Chapter One',
            left: 20,
            top: 20,
            right: 160,
            bottom: 40,
          ),
          LayoutFragment(
            text: 'Body line with words.',
            left: 20,
            top: 80,
            right: 200,
            bottom: 92,
          ),
        ],
      ),
    ];
    final doc = TextLayout.layoutDocument(inputs);
    expect(doc.headingBlocks.map((b) => b.text).toList(), ['Chapter One']);
    expect(doc.pages.single.blocks.first.kind, ParagraphKind.heading);
  });

  test('preserves superscript/subscript and vertical metadata on blocks', () {
    final fragments = <LayoutFragment>[
      _frag('x', 20, 100, width: 10, height: 12),
      _frag('2', 32, 96, width: 6, height: 7),
      LayoutFragment(
        text: 'v',
        left: 45,
        top: 96,
        right: 51,
        bottom: 106,
        vertical: true,
      ),
      _frag('y', 60, 100, width: 10, height: 12),
      _frag('1', 72, 105, width: 6, height: 6),
    ];
    final page = TextLayout.layoutSinglePage(
      PageLayoutInput(
        pageNumber: 1,
        width: 400,
        height: 600,
        fragments: fragments,
      ),
    );
    final line = page.lines.single;
    expect(line.text, contains('2'));
    expect(line.superSubRuns, isNotEmpty);
    final superRun = line.superSubRuns.firstWhere(
      (run) => line.text.substring(run.start, run.end) == '2',
    );
    expect(superRun.isSuperscript, isTrue);
    final subRun = line.superSubRuns.firstWhere(
      (run) => line.text.substring(run.start, run.end) == '1',
    );
    expect(subRun.isSubscript, isTrue);
    expect(line.verticalRuns, isNotEmpty);
    expect(
      line.text.substring(
        line.verticalRuns.first.start,
        line.verticalRuns.first.end,
      ),
      'v',
    );
    final block = page.blocks.single;
    expect(block.superSubRuns, isNotEmpty);
    expect(block.verticalRuns, isNotEmpty);
    expect(block.spans, isNotEmpty);
  });

}
