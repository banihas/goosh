import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/features/extraction/paragraph_layout.dart';
import 'package:pagevoice/features/extraction/structural_analysis.dart';
import 'package:pagevoice/features/tts/narration_text_filter.dart';
import 'package:pagevoice/features/tts/text_filter_settings.dart';
import 'package:pagevoice/features/tts/tts_chunker.dart';

Paragraph _para({
  required String id,
  required String content,
  int orderIndex = 0,
  String kind = 'body',
}) {
  return Paragraph(
    bookId: 'book1',
    id: id,
    chapterId: 'c1',
    orderIndex: orderIndex,
    kind: kind,
    content: content,
    sourcePage: 1,
  );
}

void main() {
  group('TextFilterSettings', () {
    test('defaults are all off and zero margins', () {
      const defaults = TextFilterSettings.defaults;
      expect(defaults.skipRoundBrackets, isFalse);
      expect(defaults.skipSquareBrackets, isFalse);
      expect(defaults.skipCurlyBrackets, isFalse);
      expect(defaults.skipUrls, isFalse);
      expect(defaults.skipSuperscriptsSubscripts, isFalse);
      expect(defaults.skipVerticalText, isFalse);
      expect(defaults.skipHeadersFootersFootnotes, isFalse);
      expect(defaults.skipFiguresImages, isFalse);
      expect(defaults.skipFigureCaptions, isFalse);
      expect(defaults.skipTablesChartsGraphs, isFalse);
      expect(defaults.skipTableChartGraphCaptions, isFalse);
      expect(defaults.skipMathFormulas, isFalse);
      expect(defaults.marginTop, 0);
      expect(defaults.marginBottom, 0);
      expect(defaults.marginLeft, 0);
      expect(defaults.marginRight, 0);
      expect(defaults.isDefault, isTrue);
    });

    test('JSON round-trip persists and clamps margins to 0-45', () {
      const settings = TextFilterSettings(
        skipRoundBrackets: true,
        skipUrls: true,
        skipFigureCaptions: true,
        skipMathFormulas: true,
        marginTop: 12.5,
        marginBottom: 45,
        marginLeft: 0,
        marginRight: 3,
      );
      expect(TextFilterSettings.decode(settings.encode()), settings);
      final clamped = TextFilterSettings.fromJson({
        'marginTop': 90,
        'marginLeft': -5,
      });
      expect(clamped.marginTop, 45);
      expect(clamped.marginLeft, 0);
      expect(TextFilterSettings.decode('nonsense'), TextFilterSettings.defaults);
    });
  });

  group('Skip Text', () {
    final layout = ParagraphLayout.empty;

    test('round brackets exclude nested content and keep unmatched safely', () {
      const text =
          'Alpha (outer (inner) still) omega [keep] unmatched ( open.';
      final result = filterParagraphText(
        text: text,
        layout: layout,
        settings: const TextFilterSettings(skipRoundBrackets: true),
      );
      expect(result.text, 'Alpha omega [keep] unmatched ( open.');
    });

    test('brackets span line and sentence boundaries and square/curly work', () {
      const text =
          'Before (across\nlines. And sentence) after [square {nested} ok] done.';
      final round = filterParagraphText(
        text: text,
        layout: layout,
        settings: const TextFilterSettings(skipRoundBrackets: true),
      );
      expect(round.text, 'Before after [square {nested} ok] done.');
      final all = filterParagraphText(
        text: text,
        layout: layout,
        settings: const TextFilterSettings(
          skipRoundBrackets: true,
          skipSquareBrackets: true,
          skipCurlyBrackets: true,
        ),
      );
      expect(all.text, 'Before after done.');
    });

    test('URLs skip complete forms without trailing punctuation or words', () {
      const text =
          'Read https://example.com/a/b?x=1, or visit www.example.org/test. '
          'Then continue.';
      final result = filterParagraphText(
        text: text,
        layout: layout,
        settings: const TextFilterSettings(skipUrls: true),
      );
      expect(result.text, isNot(contains('http')));
      expect(result.text, isNot(contains('www.')));
      expect(result.text, contains('Then continue.'));
      expect(result.text, isNot(contains('  ')));
      expect(result.text, 'Read, or visit. Then continue.');
    });

    test('superscripts, subscripts and Unicode fallback are skipped', () {
      const text = 'Water H₂O and x2 end.';
      final result = filterParagraphText(
        text: text,
        layout: const ParagraphLayout(
          superSubRuns: [LayoutRunFlag(start: 15, end: 16, kind: 1)],
        ),
        settings: const TextFilterSettings(
          skipSuperscriptsSubscripts: true,
        ),
      );
      expect(result.text, 'Water HO and x end.');
    });

    test('vertical spans and vertical blocks are skipped', () {
      const text = 'Normal text vertical part end.';
      final spans = filterParagraphText(
        text: text,
        layout: const ParagraphLayout(
          verticalRuns: [LayoutRunFlag(start: 12, end: 20, kind: 1)],
        ),
        settings: const TextFilterSettings(skipVerticalText: true),
      );
      expect(spans.text, 'Normal text part end.');
      final block = filterParagraphText(
        text: text,
        layout: const ParagraphLayout(vertical: true),
        settings: const TextFilterSettings(skipVerticalText: true),
      );
      expect(block.text, isEmpty);
    });

    test('combined bracket and URL filters keep surrounding words', () {
      const text =
          'Alpha (skip this aside) beta https://example.com/demo end.';
      final result = filterParagraphText(
        text: text,
        layout: ParagraphLayout.empty,
        settings: const TextFilterSettings(
          skipRoundBrackets: true,
          skipUrls: true,
        ),
      );
      expect(result.text, 'Alpha beta end.');
    });

    test('filtered whitespace is cleaned and empty paragraphs skip', () {
      const text = 'Keep (remove) this.';
      final cleaned = filterParagraphText(
        text: text,
        layout: layout,
        settings: const TextFilterSettings(skipRoundBrackets: true),
      );
      expect(cleaned.text, 'Keep this.');
      expect(cleaned.text, isNot(contains('  ')));
      final empty = filterParagraphText(
        text: ' (only brackets) ',
        layout: layout,
        settings: const TextFilterSettings(skipRoundBrackets: true),
      );
      expect(empty.text, isEmpty);
      final segments = buildTtsSegments(
        paragraphs: [_para(id: 'p1', content: ' (only brackets) ')],
        chapterTitlesById: const {'c1': 'One'},
        textFilter: const TextFilterSettings(skipRoundBrackets: true),
      );
      expect(segments, isEmpty);
    });
  });

  group('Structural AI Filter classification', () {
    StructuralBlockInput block({
      required String text,
      int page = 1,
      String kind = 'body',
      double left = 0.1,
      double top = 0.3,
      double right = 0.9,
      double bottom = 0.45,
      double fontSize = 11,
      int wideGapLines = 0,
      int lineCount = 1,
      bool leadingSuperSub = false,
    }) {
      return StructuralBlockInput(
        pageNumber: page,
        text: text,
        kind: kind,
        left: left,
        top: top,
        right: right,
        bottom: bottom,
        fontSize: fontSize,
        wideGapLines: wideGapLines,
        lineCount: lineCount,
        leadingSuperSub: leadingSuperSub,
      );
    }

    test('detects each structural category independently', () {
      final blocks = [
        block(text: 'Running Header', top: 0.03, bottom: 0.06, fontSize: 9),
        block(text: 'Running Header', page: 2, top: 0.03, bottom: 0.06, fontSize: 9),
        block(text: 'Page 2', page: 2, top: 0.92, bottom: 0.95, fontSize: 9),
        block(
          text: 'Figure 1: Harbor map.',
          page: 1,
          top: 0.6,
          bottom: 0.63,
        ),
        block(
          text: 'A raster label inside the figure.',
          page: 1,
          left: 0.2,
          top: 0.3,
          right: 0.6,
          bottom: 0.4,
        ),
        block(
          text: 'Table 2: Annual totals.',
          page: 1,
          top: 0.7,
          bottom: 0.73,
        ),
        block(
          text: 'Region 2024 2025\nNorth  12   18',
          page: 1,
          top: 0.75,
          bottom: 0.8,
          wideGapLines: 2,
          lineCount: 2,
        ),
        block(
          text: 'x^2 + y^2 = r^2',
          page: 1,
          top: 0.5,
          bottom: 0.53,
        ),
        block(
          text: '1 A short footnote at the page bottom.',
          page: 1,
          top: 0.9,
          bottom: 0.92,
          fontSize: 8,
          leadingSuperSub: true,
        ),
      ];
      final result = StructuralClassifier.classify(
        blocks,
        figureRectsByPage: const {
          1: [
            NormalizedRect(left: 0.15, top: 0.25, right: 0.7, bottom: 0.55),
          ],
        },
      );
      expect(result[0], contains(StructuralCategory.headerFooterFootnote));
      expect(result[1], contains(StructuralCategory.headerFooterFootnote));
      expect(result[2], contains(StructuralCategory.headerFooterFootnote));
      expect(result[3], contains(StructuralCategory.figureCaption));
      expect(result[4], contains(StructuralCategory.figureImage));
      expect(result[5], contains(StructuralCategory.tableChartGraphCaption));
      expect(result[6], contains(StructuralCategory.tableChartGraph));
      expect(result[7], contains(StructuralCategory.mathFormula));
      expect(result[8], contains(StructuralCategory.headerFooterFootnote));
    });

    test('ordinary body paragraphs and headings stay unclassified', () {
      final result = StructuralClassifier.classify([
        block(
          text: 'The report explains how figures and tables support the narrative '
              'and why careful layout analysis keeps false positives low.',
          top: 0.12,
          bottom: 0.28,
          lineCount: 3,
          fontSize: 11,
        ),
        block(
          text: 'Chapter Heading',
          top: 0.08,
          bottom: 0.11,
          kind: 'heading',
          fontSize: 22,
        ),
        block(
          text: 'The sample value was 1 + 2 = 3 in the ordinary paragraph.',
          top: 0.4,
          bottom: 0.45,
          lineCount: 2,
          fontSize: 11,
        ),
      ]);
      expect(result[0], isEmpty);
      expect(result[1], isEmpty);
      expect(result[2], isEmpty);
    });

    test('AI toggles are independent for figure and table captions', () {
      const captionLayout = ParagraphLayout(
        structural: {StructuralCategory.figureCaption},
      );
      const tableCaptionLayout = ParagraphLayout(
        structural: {StructuralCategory.tableChartGraphCaption},
      );
      expect(
        isParagraphExcludedByAiFilters(
          captionLayout,
          const TextFilterSettings(skipFigureCaptions: true),
        ),
        isTrue,
      );
      expect(
        isParagraphExcludedByAiFilters(
          captionLayout,
          const TextFilterSettings(skipFiguresImages: true),
        ),
        isFalse,
      );
      expect(
        isParagraphExcludedByAiFilters(
          tableCaptionLayout,
          const TextFilterSettings(skipTableChartGraphCaptions: true),
        ),
        isTrue,
      );
      expect(
        isParagraphExcludedByAiFilters(
          tableCaptionLayout,
          const TextFilterSettings(skipTablesChartsGraphs: true),
        ),
        isFalse,
      );
    });
  });

  group('Margins (PDF)', () {
    const layout = ParagraphLayout(
      bounds: [0.05, 0.05, 0.95, 0.95],
      spans: [
        LayoutSpan(
          start: 0,
          end: 8,
          left: 0.05,
          top: 0.03,
          right: 0.9,
          bottom: 0.08,
        ),
        LayoutSpan(
          start: 9,
          end: 15,
          left: 0.05,
          top: 0.45,
          right: 0.3,
          bottom: 0.5,
        ),
        LayoutSpan(
          start: 16,
          end: 21,
          left: 0.7,
          top: 0.45,
          right: 0.95,
          bottom: 0.5,
        ),
        LayoutSpan(
          start: 22,
          end: 29,
          left: 0.05,
          top: 0.92,
          right: 0.9,
          bottom: 0.98,
        ),
      ],
    );
    const text = 'Top line middle right bottom';

    test('top and bottom percent margins exclude outside lines', () {
      final top = filterParagraphText(
        text: text,
        layout: layout,
        settings: const TextFilterSettings(marginTop: 20),
      );
      expect(top.text, isNot(contains('Top')));
      expect(top.text, contains('middle'));
      expect(top.text, contains('bottom'));
      final bottom = filterParagraphText(
        text: text,
        layout: layout,
        settings: const TextFilterSettings(marginBottom: 20),
      );
      expect(bottom.text, contains('Top'));
      expect(bottom.text, isNot(contains('bottom')));
    });

    test('left and right percent margins exclude independently', () {
      final left = filterParagraphText(
        text: text,
        layout: layout,
        settings: const TextFilterSettings(marginLeft: 20),
      );
      expect(left.text, isNot(contains('middle')));
      expect(left.text, contains('right'));
      final right = filterParagraphText(
        text: text,
        layout: layout,
        settings: const TextFilterSettings(marginRight: 20),
      );
      expect(right.text, contains('middle'));
      expect(right.text, isNot(contains('right')));
      final zero = filterParagraphText(
        text: text,
        layout: layout,
        settings: TextFilterSettings.defaults,
      );
      expect(zero.text, text);
    });
  });

  group('Filtered narration pipeline and offset mapping', () {
    const text = 'Hello (skip) world.';
    final layouts = {
      'p1': ParagraphLayout.empty,
      'p2': const ParagraphLayout(
        structural: {StructuralCategory.figureCaption},
      ),
    };

    test('filtered text and original offset map skip excluded spans', () {
      final filtered = filterParagraphText(
        text: text,
        layout: ParagraphLayout.empty,
        settings: const TextFilterSettings(skipRoundBrackets: true),
      );
      expect(filtered.text, 'Hello world.');
      final ranges = filtered.originalRanges(0, filtered.text.length);
      expect(ranges, [(start: 0, end: 5), (start: 13, end: 19)]);
      // Offset inside the skipped "(skip)" span advances to the next kept text.
      expect(filtered.filteredOffsetForOriginal(8), 6);
      expect(filtered.originalOffsetForFiltered(6), 13);
    });

    test('segments carry filtered text, maps and changed cache keys', () {
      final paragraphs = [
        _para(id: 'p1', content: text),
        _para(id: 'p2', content: 'Figure 1: Caption text.'),
      ];
      final unfiltered = buildTtsSegments(
        paragraphs: paragraphs,
        chapterTitlesById: const {'c1': 'One'},
        layouts: layouts,
      );
      final filtered = buildTtsSegments(
        paragraphs: paragraphs,
        chapterTitlesById: const {'c1': 'One'},
        layouts: layouts,
        textFilter: const TextFilterSettings(
          skipRoundBrackets: true,
          skipFigureCaptions: true,
        ),
      );
      expect(unfiltered.map((s) => s.text).toList(), [
        'Hello (skip) world.',
        'Figure 1: Caption text.',
      ]);
      expect(filtered, hasLength(1));
      final segment = filtered.single;
      expect(segment.text, 'Hello world.');
      expect(segment.startOffset, 0);
      expect(segment.endOffset, 19);
      expect(segment.containsOriginalOffset(8), isFalse);
      expect(segment.containsOriginalOffset(14), isTrue);
      expect(
        segment.originalRangesForFiltered(0, segment.text.length),
        [(start: 0, end: 5), (start: 13, end: 19)],
      );
      final baseKey = ttsCacheKey(
        providerId: 'openrouter',
        modelId: 'm',
        voiceId: 'v',
        text: unfiltered.first.text,
      );
      final filteredKey = ttsCacheKey(
        providerId: 'openrouter',
        modelId: 'm',
        voiceId: 'v',
        text: segment.text,
      );
      expect(filteredKey, isNot(baseKey));
    });

    test('changing AI toggles updates segments without re-extraction', () {
      final paragraphs = [
        _para(id: 'p1', orderIndex: 0, content: 'Body text stays.'),
        _para(id: 'p2', orderIndex: 1, content: 'Figure 1: A caption.'),
      ];
      final kept = buildTtsSegments(
        paragraphs: paragraphs,
        chapterTitlesById: const {'c1': 'One'},
        layouts: layouts,
      );
      final skipped = buildTtsSegments(
        paragraphs: paragraphs,
        chapterTitlesById: const {'c1': 'One'},
        layouts: layouts,
        textFilter: const TextFilterSettings(skipFigureCaptions: true),
      );
      expect(kept.map((s) => s.text), [
        'Body text stays.',
        'Figure 1: A caption.',
      ]);
      expect(skipped.map((s) => s.text), ['Body text stays.']);
    });
  });
}
