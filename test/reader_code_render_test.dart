import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/paragraph_layout.dart';
import 'package:pagevoice/features/reader/pagination/paginator.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_slice_widget.dart';
import 'package:pagevoice/features/reader/reader_styles.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/test_harness.dart';

const _codeText =
    'def total(items):\n'
    '    result = 0\n'
    '    for item in items:\n'
    '        result += item\n'
    '    return result';
const _inlineText =
    'Set total_count = 0 before calling compute_value(items) or run git status.';

List<TextSpan> _leafSpans(InlineSpan span) {
  final result = <TextSpan>[];
  void visit(InlineSpan current) {
    if (current is TextSpan) {
      if (current.children == null || current.children!.isEmpty) {
        result.add(current);
      } else {
        for (final child in current.children!) {
          visit(child);
        }
      }
    }
  }

  visit(span);
  return result;
}

TextSpan _rootSpan(WidgetTester tester, Finder selectableFinder) {
  final selectable = tester.widget<SelectableText>(selectableFinder);
  return selectable.textSpan!;
}

Future<void> _pumpIsolatedSlice(
  WidgetTester tester, {
  required PageSlice slice,
  required NumberedSliceArgs args,
}) async {
  final paginationStyle = paginationStyleFor(
    ReaderSettings.defaults,
    args.palette,
  );
  await tester.pumpWidget(
    MaterialApp(
      home: Material(
        color: args.palette.background,
        child: SizedBox(
          width: 360,
          child: SingleChildScrollView(
            child: ReaderSliceText(
              slice: slice,
              style: slice.blockKind == ParagraphKind.code
                  ? paginationStyle.codeStyle!
                  : paginationStyle.bodyStyle,
              palette: args.palette,
              highlights: args.highlights,
              narrationStart: args.narrationStart,
              narrationEnd: args.narrationEnd,
              onHighlight: (_, _) {},
              onRemoveHighlights: (_, _) {},
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pump();
}

class NumberedSliceArgs {
  const NumberedSliceArgs({
    required this.palette,
    this.highlights = const [],
    this.narrationStart,
    this.narrationEnd,
  });

  final ReaderPalette palette;
  final List<Highlight> highlights;
  final int? narrationStart;
  final int? narrationEnd;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  late TestHarness harness;
  setUp(() async {
    harness = await TestHarness.create();
  });
  tearDown(() async {
    await harness.dispose();
  });

  testWidgets('renders code blocks and inline spans without altering text or offsets', (
    tester,
  ) async {
    const hash = 'code-render';
    final inlineRunStart = _inlineText.indexOf('total_count');
    final highlightStart = inlineRunStart;
    final highlightEnd = inlineRunStart + 'total_count'.length;
    final result = ExtractionResult(
      title: 'Code Render Book',
      author: 'Test Author',
      pageCount: 1,
      chapters: const [
        ExtractedChapter(
          id: 'c0001',
          title: 'Chapter One',
          orderIndex: 0,
          startPage: 1,
        ),
      ],
      paragraphs: const [
        ExtractedParagraph(
          id: 'p000001',
          chapterId: 'c0001',
          orderIndex: 0,
          kind: ParagraphKind.heading,
          text: 'Chapter One',
          sourcePage: 1,
        ),
        ExtractedParagraph(
          id: 'p000002',
          chapterId: 'c0001',
          orderIndex: 1,
          kind: ParagraphKind.body,
          text: _inlineText,
          sourcePage: 1,
        ),
        ExtractedParagraph(
          id: 'p000003',
          chapterId: 'c0001',
          orderIndex: 2,
          kind: ParagraphKind.code,
          text: _codeText,
          sourcePage: 1,
        ),
      ],
      tocEntries: const [
        ExtractedTocEntry(
          id: 't0001',
          parentId: null,
          title: 'Chapter One',
          depth: 0,
          orderIndex: 0,
          targetChapterId: 'c0001',
          targetParagraphId: 'p000001',
        ),
      ],
      coverJpeg: null,
      paragraphLayouts: [
        ExtractedParagraphLayout(
          paragraphId: 'p000002',
          layout: ParagraphLayout(
            inlineCodeRuns: [
              LayoutRunFlag(start: inlineRunStart, end: highlightEnd),
              LayoutRunFlag(
                start: _inlineText.indexOf('compute_value(items)'),
                end: _inlineText.indexOf('compute_value(items)') +
                    'compute_value(items)'.length,
              ),
              LayoutRunFlag(
                start: _inlineText.indexOf('git status'),
                end: _inlineText.indexOf('git status') + 'git status'.length,
              ),
            ],
          ),
        ),
        const ExtractedParagraphLayout(
          paragraphId: 'p000003',
          layout: ParagraphLayout(lineCount: 5),
        ),
      ],
    );
    await seedSimpleBook(harness, hash: hash, book: result);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$hash',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    final container = ProviderScope.containerOf(
      tester.element(find.byType(MaterialApp)),
    );
    final controller = container.read(
      readerControllerProvider(hash).notifier,
    );
    var state = container.read(readerControllerProvider(hash));
    expect(state.ready, isTrue);

    // Code block uses the distinct styled container and monospace font.
    final codeBlockFinder = find.byKey(const Key('code-block-p000003-0'));
    expect(codeBlockFinder, findsOneWidget);
    final codeContainer = tester.widget<Container>(codeBlockFinder);
    final decoration = codeContainer.decoration! as BoxDecoration;
    expect(decoration.color, isNotNull);
    expect(decoration.borderRadius, isNotNull);
    expect(decoration.border, isNotNull);
    final codeSliceWidget = tester.widget<ReaderSliceText>(
      find.byKey(const Key('slice-p000003-0')),
    );
    expect(codeSliceWidget.slice.blockKind, ParagraphKind.code);
    expect(codeSliceWidget.slice.text, _codeText);
    expect(codeSliceWidget.slice.startOffset, 0);
    expect(codeSliceWidget.slice.endOffset, _codeText.length);
    expect(
      find.descendant(
        of: find.byKey(const Key('slice-p000003-0')),
        matching: find.byType(SelectableText),
      ),
      findsOneWidget,
    );
    final codeRoot = _rootSpan(
      tester,
      find.descendant(
        of: find.byKey(const Key('slice-p000003-0')),
        matching: find.byType(SelectableText),
      ),
    );
    expect(codeRoot.style?.fontFamily, 'RobotoMono');

    // Inline code spans carry monospace styling only on the detected ranges.
    final inlineSelectable = find.descendant(
      of: find.byKey(const Key('slice-p000002-0')),
      matching: find.byType(SelectableText),
    );
    expect(inlineSelectable, findsOneWidget);
    final inlineRoot = _rootSpan(tester, inlineSelectable);
    expect(inlineRoot.style?.fontFamily, 'Literata');
    final spans = _leafSpans(inlineRoot);
    final codeSpans = spans
        .where((s) => s.style?.fontFamily == 'RobotoMono')
        .toList();
    expect(codeSpans.map((s) => s.text).join(), 'total_countcompute_value(items)git status');
    // Calm inline code: monospace only, no gray chip behind prose.
    expect(
      codeSpans.every((s) => s.style?.backgroundColor == null),
      isTrue,
    );
    final normalSpans = spans
        .where((s) => s.style?.fontFamily != 'RobotoMono')
        .map((s) => s.text ?? '')
        .join();
    expect(normalSpans, contains('Set '));
    expect(normalSpans, contains('or run '));
    expect(normalSpans, contains('.'));

    // Highlights over inline code preserve offsets, text and monospace style.
    final highlight = await controller.addHighlight(
      paragraphId: 'p000002',
      startOffset: highlightStart,
      endOffset: highlightEnd,
    );
    expect(highlight, isNotNull);
    await tester.pumpAndSettle();
    final storedParagraphs = await harness.repository.getParagraphs(hash);
    expect(
      storedParagraphs.firstWhere((p) => p.id == 'p000002').content,
      _inlineText,
    );
    final storedHighlight = await harness.repository.getHighlight(highlight!.id);
    expect(storedHighlight!.startOffset, highlightStart);
    expect(storedHighlight.endOffset, highlightEnd);
    state = container.read(readerControllerProvider(hash));
    expect(state.highlights.single.startOffset, highlightStart);
    final afterHighlightRoot = _rootSpan(
      tester,
      find.descendant(
        of: find.byKey(const Key('slice-p000002-0')),
        matching: find.byType(SelectableText),
      ),
    );
    final highlightedSpans = _leafSpans(afterHighlightRoot)
        .where(
          (s) =>
              s.style?.fontFamily == 'RobotoMono' &&
              s.style?.backgroundColor != null,
        )
        .toList();
    expect(highlightedSpans, isNotEmpty);
    expect(
      highlightedSpans.map((s) => s.text).join(),
      contains('total_count'),
    );
    await unmountPageVoiceApp(tester);
  });

  testWidgets('narration ranges inside code blocks keep code styles and offsets', (
    tester,
  ) async {
    final palette = PageVoiceTheme.readerRosePineDawn;
    final codeSlice = PageSlice(
      paragraphId: 'c1',
      text: _codeText,
      startOffset: 0,
      endOffset: _codeText.length,
      blockKind: ParagraphKind.code,
      sourcePage: 1,
    );
    await _pumpIsolatedSlice(
      tester,
      slice: codeSlice,
      args: NumberedSliceArgs(
        palette: palette,
        narrationStart: 0,
        narrationEnd: 3,
      ),
    );
    final root = _rootSpan(tester, find.byType(SelectableText));
    final spans = _leafSpans(root);
    final narrating = spans
        .where(
          (s) =>
              s.style?.backgroundColor ==
              palette.accent.withValues(alpha: 0.26),
        )
        .toList();
    expect(narrating, isNotEmpty);
    expect(narrating.first.text, 'def');
    expect(root.style?.fontFamily, 'RobotoMono');
    expect(spans.map((s) => s.text).join(), _codeText);

    // Highlight range inside the code block overlays the code slice spans.
    final highlightedSlice = PageSlice(
      paragraphId: 'c1',
      text: _codeText,
      startOffset: 0,
      endOffset: _codeText.length,
      blockKind: ParagraphKind.code,
      sourcePage: 1,
    );
    await _pumpIsolatedSlice(
      tester,
      slice: highlightedSlice,
      args: NumberedSliceArgs(
        palette: palette,
        highlights: [
          Highlight(
            id: 'h-code',
            bookId: 'book',
            chapterId: 'c1',
            paragraphId: 'c1',
            startOffset: 15,
            endOffset: 25,
            color: 'yellow',
            createdAt: DateTime.utc(2026, 1, 1),
            updatedAt: DateTime.utc(2026, 1, 1),
            dirty: false,
          ),
        ],
      ),
    );
    final highlightRoot = _rootSpan(tester, find.byType(SelectableText));
    final highlightSpans = _leafSpans(highlightRoot);
    expect(
      highlightSpans.any(
        (s) => s.style?.backgroundColor == palette.highlight,
      ),
      isTrue,
    );
    expect(highlightSpans.map((s) => s.text).join(), _codeText);

    // Inline code with a narration range keeps monospace + narration tint.
    final inlineSlice = PageSlice(
      paragraphId: 'p2',
      text: 'Use total_count here.',
      startOffset: 0,
      endOffset: 22,
      blockKind: ParagraphKind.body,
      sourcePage: 1,
      inlineCodeRuns: const [LayoutRunFlag(start: 4, end: 15)],
    );
    await _pumpIsolatedSlice(
      tester,
      slice: inlineSlice,
      args: NumberedSliceArgs(
        palette: palette,
        narrationStart: 4,
        narrationEnd: 8,
      ),
    );
    final inlineRoot = _rootSpan(tester, find.byType(SelectableText));
    final inlineSpans = _leafSpans(inlineRoot);
    final narrationInline = inlineSpans
        .where(
          (s) =>
              (s.text ?? '').contains('tota') &&
              s.style?.backgroundColor ==
                  palette.accent.withValues(alpha: 0.26),
        )
        .toList();
    expect(narrationInline, isNotEmpty);
    expect(narrationInline.first.style?.fontFamily, 'RobotoMono');
    expect(inlineSpans.map((s) => s.text).join(), 'Use total_count here.');
  });

  testWidgets('code block styling stays legible across reader themes', (
    tester,
  ) async {
    const themeCode = 'print("hello")\n    return 1';
    final codeSlice = PageSlice(
      paragraphId: 'c1',
      text: themeCode,
      startOffset: 0,
      endOffset: themeCode.length,
      blockKind: ParagraphKind.code,
      sourcePage: 1,
    );
    for (final theme in ReaderThemeKind.values) {
      final palette = PageVoiceTheme.readerPalette(theme);
      await _pumpIsolatedSlice(
        tester,
        slice: codeSlice,
        args: NumberedSliceArgs(palette: palette),
      );
      final container = tester.widget<Container>(
        find.byKey(const Key('code-block-c1-0')),
      );
      final decoration = container.decoration! as BoxDecoration;
      final bg = decoration.color!;
      expect(bg, isNot(palette.ink));
      final root = _rootSpan(tester, find.byType(SelectableText));
      expect(root.style?.color, palette.ink);
      expect(root.style?.fontFamily, 'RobotoMono');
    }
  });
}
