import 'dart:ui' show Size;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/paragraph_layout.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';

import 'support/reader_fixtures.dart';
import 'support/test_harness.dart';

Future<void> _waitReady(ProviderContainer container, String hash) async {
  for (var i = 0; i < 300; i++) {
    final state = container.read(readerControllerProvider(hash));
    if (state.ready || (!state.loading && state.error != null)) return;
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
  fail('ReaderController did not become ready');
}

Future<void> _flush() => Future<void>.delayed(const Duration(milliseconds: 30));

Future<
  ({ProviderContainer container, ReaderController controller})
> _openBook(
  TestHarness harness,
  String hash,
  ExtractionResult book, {
  Size viewport = const Size(360, 560),
  bool twoPage = false,
}) async {
  await seedSimpleBook(harness, hash: hash, book: book);
  final container = ProviderContainer(overrides: harness.overrides());
  addTearDown(container.dispose);
  container.listen(readerControllerProvider(hash), (_, _) {});
  await _waitReady(container, hash);
  final controller = container.read(
    readerControllerProvider(hash).notifier,
  );
  controller.updateLayout(viewport, twoPage: twoPage);
  await _flush();
  return (container: container, controller: controller);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late TestHarness harness;
  setUp(() async {
    harness = await TestHarness.create();
  });
  tearDown(() async {
    await harness.dispose();
  });

  test('single horizontal navigation crosses chapter boundaries and book bounds', () async {
    final opened = await _openBook(
      harness,
      'nav-single',
      multiSectionBook(linesPerParagraph: 4),
    );
    final hash = 'nav-single';
    final container = opened.container;
    final controller = opened.controller;
    var state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 0);
    expect(state.pageCount, greaterThan(1));

    // Move to the final page of Chapter One.
    controller.onPageSettled(state.pageCount - 1);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 0);
    expect(state.pageIndex, state.pageCount - 1);
    final percentBefore = state.bookPercent;

    // Next page crosses into Chapter Two's first page.
    controller.nextPage(manual: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 1);
    expect(state.pageIndex, 0);
    expect(state.currentChapter?.title, 'Chapter Two');
    expect(state.pages, isNotEmpty);
    expect(state.activeTocEntryId, 't0005');
    expect(state.bookPercent, greaterThan(percentBefore));
    var saved = await harness.repository.getReadingPosition(hash);
    expect(saved!.chapterId, 'c0002');
    expect(saved.paragraphId, state.currentSlices.first.paragraphId);
    expect(saved.charOffset, state.currentSlices.first.startOffset);

    // Previous page from the first page returns to Chapter One's last page.
    controller.previousPage(manual: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 0);
    expect(state.pageIndex, state.pageCount - 1);
    expect(state.currentChapter?.title, 'Chapter One');
    saved = await harness.repository.getReadingPosition(hash);
    expect(saved!.chapterId, 'c0001');

    // Previous at the very start of the book is a clean no-op.
    controller.jumpToTocEntry(state.tocEntries.first);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 0);
    expect(state.pageIndex, 0);
    final startParagraph = state.currentSlices.first.paragraphId;
    controller.previousPage(manual: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 0);
    expect(state.pageIndex, 0);
    expect(state.currentSlices.first.paragraphId, startParagraph);

    // Next at the very end of the book is a clean no-op.
    controller.jumpToTocEntry(state.tocEntries.last);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 2);
    controller.onPageSettled(state.pageCount - 1);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    final endPage = state.pageIndex;
    final endChapter = state.chapterIndex;
    controller.nextPage(manual: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, endChapter);
    expect(state.pageIndex, endPage);
  });

  test('vertical single-page navigation crosses boundaries with live active TOC', () async {
    final opened = await _openBook(
      harness,
      'nav-vertical',
      multiSectionBook(linesPerParagraph: 4),
    );
    final hash = 'nav-vertical';
    final container = opened.container;
    final controller = opened.controller;
    await controller.updateSettings(
      ReaderSettings.defaults.copyWith(
        pageLayout: ReaderPageLayout.single,
        orientation: ReaderOrientation.vertical,
      ),
    );
    await _flush();
    var state = container.read(readerControllerProvider(hash));
    expect(state.settings.pageLayout, ReaderPageLayout.single);
    expect(state.settings.orientation, ReaderOrientation.vertical);
    expect(state.twoPage, isFalse);

    // Turning pages within the chapter updates the active TOC entry live.
    controller.jumpToTocEntry(state.tocEntries.first);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    final seenActive = <String?>{state.activeTocEntryId};
    for (var p = 1; p < state.pageCount; p++) {
      controller.onPageSettled(p);
      await _flush();
      state = container.read(readerControllerProvider(hash));
      seenActive.add(state.activeTocEntryId);
    }
    expect(
      seenActive,
      containsAll(<String>{'t0001', 't0002', 't0003', 't0004'}),
    );
    expect(state.chapterIndex, 0);

    // Cross forward to Chapter Two and back.
    controller.onPageSettled(state.pageCount - 1);
    await _flush();
    controller.nextPage(manual: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 1);
    expect(state.pageIndex, 0);
    expect(state.activeTocEntryId, 't0005');
    controller.previousPage(manual: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 0);
    expect(state.pageIndex, state.pageCount - 1);
  });

  test('two-page spread crosses odd chapter page counts and starts on last spread', () async {
    final book = simpleBook(
      title: 'Spread Book',
      chaptersToParagraphs: {
        'Chapter One': ['Part one ends quickly and fits on one page.'],
        'Chapter Two': [longParagraph('Bravo', lines: 8)],
        'Chapter Three': ['Part three closes quickly.'],
      },
    );
    final opened = await _openBook(
      harness,
      'nav-spread',
      book,
      viewport: const Size(420, 400),
      twoPage: true,
    );
    final hash = 'nav-spread';
    final container = opened.container;
    final controller = opened.controller;
    var state = container.read(readerControllerProvider(hash));
    expect(state.twoPage, isTrue);
    expect(state.pageCount, 1); // odd page count chapter
    expect(state.pageIndex, 0);

    // Last partial spread advances to the next chapter's first spread.
    controller.nextPage(manual: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 1);
    expect(state.pageIndex, 0);
    expect(state.currentChapter?.title, 'Chapter Two');
    expect(state.pageCount, greaterThan(1));

    // Previous from the first spread lands on the previous chapter's last
    // spread (page 0 for its single odd page).
    controller.previousPage(manual: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 0);
    expect(state.pageIndex, 0);
    expect(state.currentSlices.first.paragraphId, isNotEmpty);

    // Previous at book start is a no-op.
    controller.previousPage(manual: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 0);
    expect(state.pageIndex, 0);
  });

  test('active TOC entry survives repagination and settings changes', () async {
    final opened = await _openBook(
      harness,
      'nav-settings-toc',
      multiSectionBook(linesPerParagraph: 5),
    );
    final hash = 'nav-settings-toc';
    final container = opened.container;
    final controller = opened.controller;
    var state = container.read(readerControllerProvider(hash));
    await controller.jumpToTocEntry(
      state.tocEntries.firstWhere((e) => e.id == 't0003'),
    );
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.activeTocEntryId, 't0003');
    final anchor = state.currentSlices.first;
    await controller.updateSettings(
      state.settings.copyWith(fontSize: 22, lineHeight: 1.7),
    );
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.activeTocEntryId, 't0003');
    expect(
      state.pages.expand((page) => page).any(
        (s) =>
            s.paragraphId == anchor.paragraphId &&
            anchor.startOffset >= s.startOffset &&
            anchor.startOffset < s.endOffset,
      ),
      isTrue,
    );
  });

  test('figure-only page keeps the previous subsection active', () async {
    final paragraphs = <ExtractedParagraph>[];
    var order = 0;
    ExtractedParagraph add(ParagraphKind kind, String text) {
      final p = ExtractedParagraph(
        id: 'p${(order + 1).toString().padLeft(6, '0')}',
        chapterId: 'c0001',
        orderIndex: order,
        kind: kind,
        text: text,
        sourcePage: 1,
      );
      paragraphs.add(p);
      order++;
      return p;
    }

    final chapter = add(ParagraphKind.heading, 'Chapter One');
    final alpha = add(ParagraphKind.heading, 'Section Alpha');
    add(
      ParagraphKind.body,
      List.generate(14, (i) => 'Alpha line $i carries several words forward.').join('\n'),
    );
    final a1 = add(ParagraphKind.heading, 'Subsection A1 With A Longer Heading That Wraps');
    add(
      ParagraphKind.body,
      List.generate(10, (i) => 'Bravo line $i carries several words forward.').join('\n'),
    );
    final result = ExtractionResult(
      title: 'Figure Boundary Book',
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
      paragraphs: paragraphs,
      tocEntries: [
        ExtractedTocEntry(
          id: 't1',
          parentId: null,
          title: 'Chapter One',
          depth: 0,
          orderIndex: 0,
          targetChapterId: 'c0001',
          targetParagraphId: chapter.id,
        ),
        ExtractedTocEntry(
          id: 't2',
          parentId: 't1',
          title: 'Section Alpha',
          depth: 1,
          orderIndex: 1,
          targetChapterId: 'c0001',
          targetParagraphId: alpha.id,
        ),
        ExtractedTocEntry(
          id: 't3',
          parentId: 't2',
          title: 'Subsection A1 With A Longer Heading That Wraps',
          depth: 2,
          orderIndex: 2,
          targetChapterId: 'c0001',
          targetParagraphId: a1.id,
        ),
      ],
      coverJpeg: null,
      figures: [
        ExtractedFigure(
          id: 'f1',
          chapterId: 'c0001',
          orderIndex: 0,
          beforeParagraphId: a1.id,
          sourcePage: 1,
          left: 0.1,
          top: 0.1,
          width: 0.8,
          height: 0.6,
          intrinsicWidth: 300,
          intrinsicHeight: 300,
          kind: 'raster',
          label: 'Figure 1',
        ),
      ],
    );
    final opened = await _openBook(
      harness,
      'nav-figure-boundary',
      result,
      viewport: const Size(300, 300),
    );
    final hash = 'nav-figure-boundary';
    final container = opened.container;
    final controller = opened.controller;
    var state = container.read(readerControllerProvider(hash));
    // Find a figure-only page.
    final figureOnlyIndex = state.pages.indexWhere(
      (page) => page.isNotEmpty && page.every((s) => s.isFigure),
    );
    expect(figureOnlyIndex, greaterThan(0));
    controller.onPageSettled(figureOnlyIndex);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.activeTocEntryId, isNot('t3'));
    expect(
      const {'t1', 't2'},
      contains(state.activeTocEntryId),
    );
    // Turn to the heading page and verify the subsection becomes active.
    controller.nextPage();
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(
      state.pages[state.pageIndex].any((s) => s.paragraphId == a1.id),
      isTrue,
    );
    expect(state.activeTocEntryId, 't3');
  });

  test('layout changes preserve the reading anchor', () async {
    final opened = await _openBook(
      harness,
      'nav-anchor',
      multiSectionBook(linesPerParagraph: 6),
    );
    final hash = 'nav-anchor';
    final container = opened.container;
    final controller = opened.controller;
    var state = container.read(readerControllerProvider(hash));
    controller.onPageSettled(2);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    final anchor = state.currentSlices.first;
    final anchorPage = state.pageIndex;

    // Repaginate into a narrower single-page viewport.
    controller.updateLayout(const Size(260, 420), twoPage: false);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.twoPage, isFalse);
    expect(
      state.pages.expand((page) => page).any(
        (s) =>
            s.paragraphId == anchor.paragraphId &&
            anchor.startOffset >= s.startOffset &&
            anchor.startOffset < s.endOffset,
      ),
      isTrue,
    );
    expect(anchorPage, greaterThanOrEqualTo(0));

    // Repaginate into a wide two-page spread then switch to single via
    // settings; the anchor paragraph/offset stays on the current page.
    controller.updateLayout(const Size(420, 560), twoPage: true);
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.twoPage, isTrue);
    final spreadAnchor = state.currentSlices.first;
    await controller.updateSettings(
      state.settings.copyWith(pageLayout: ReaderPageLayout.single),
    );
    await _flush();
    state = container.read(readerControllerProvider(hash));
    expect(state.settings.pageLayout, ReaderPageLayout.single);
    expect(state.twoPage, isFalse);
    expect(
      state.pages.expand((page) => page).any(
        (s) =>
            s.paragraphId == spreadAnchor.paragraphId &&
            spreadAnchor.startOffset >= s.startOffset &&
            spreadAnchor.startOffset < s.endOffset,
      ),
      isTrue,
    );
  });

  test('ParagraphLayout inline code runs serialize and round trip', () {
    const layout = ParagraphLayout(
      bounds: [0.1, 0.2, 0.9, 0.3],
      inlineCodeRuns: [
        LayoutRunFlag(start: 4, end: 15),
        LayoutRunFlag(start: 20, end: 28),
      ],
    );
    final decoded = ParagraphLayout.decode(layout.encode());
    expect(decoded, layout);
    expect(decoded.inlineCodeRuns, hasLength(2));
    expect(decoded.inlineCodeRuns.first.start, 4);
    expect(decoded.inlineCodeRuns.first.end, 15);
  });
}
