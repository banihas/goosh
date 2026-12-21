import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/data/pdf_source.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/paragraph_layout.dart';
import 'package:pagevoice/features/reader/original_page_pane.dart';
import 'package:pagevoice/features/reader/page_rasterizer.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';

import 'support/test_harness.dart';

class _FakeRasterizer implements PdfPageRasterizer {
  _FakeRasterizer({required this.totalPages});

  final int totalPages;
  final List<int> renderedPages = [];
  final List<int> maxWidths = [];
  late final Uint8List jpeg = _sampleJpeg();

  @override
  Future<int?> pageCount(PickedPdfFile source) async => totalPages;

  @override
  Future<RasterizedPage?> renderPage(
    PickedPdfFile source,
    int pageNumber, {
    int maxWidth = 1200,
  }) async {
    renderedPages.add(pageNumber);
    maxWidths.add(maxWidth);
    return RasterizedPage(jpegBytes: jpeg, width: 120, height: 180);
  }
}

Uint8List _sampleJpeg() {
  final image = img.Image(width: 120, height: 180);
  img.fill(image, color: img.ColorRgb8(230, 220, 200));
  return Uint8List.fromList(img.encodeJpg(image));
}

Future<void> _seedLongBook(TestHarness harness) async {
  const hash = 'thumb-book';
  await harness.store.storePdfBytes(
    Uint8List.fromList(const [0x25, 0x50, 0x44, 0x46]),
    hash,
  );
  final result = ExtractionResult(
    title: 'Long Harbor Book',
    author: 'Test Author',
    pageCount: 60,
    chapters: const [
      ExtractedChapter(
        id: 'c0001',
        title: 'Chapter One',
        orderIndex: 0,
        startPage: 1,
      ),
      ExtractedChapter(
        id: 'c0002',
        title: 'Chapter Two',
        orderIndex: 1,
        startPage: 2,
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
        text: 'The first chapter opens the long harbor book.',
        sourcePage: 1,
      ),
      ExtractedParagraph(
        id: 'p000003',
        chapterId: 'c0002',
        orderIndex: 2,
        kind: ParagraphKind.heading,
        text: 'Chapter Two',
        sourcePage: 2,
      ),
      ExtractedParagraph(
        id: 'p000004',
        chapterId: 'c0002',
        orderIndex: 3,
        kind: ParagraphKind.body,
        text: 'The second chapter begins on page two.',
        sourcePage: 2,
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
      ExtractedTocEntry(
        id: 't0002',
        parentId: null,
        title: 'Chapter Two',
        depth: 0,
        orderIndex: 1,
        targetChapterId: 'c0002',
        targetParagraphId: 'p000003',
      ),
    ],
    coverJpeg: null,
  );
  await harness.repository.persistExtraction(
    hash: hash,
    result: result,
    sourceFileName: 'long_harbor.pdf',
    localPdfPath: harness.store.pdfPathFor(hash),
    extractionVersion: kExtractionVersion,
  );
}

Future<void> _seedFigureBook(TestHarness harness) async {
  const hash = 'highlight-figure-book';
  await harness.store.storePdfBytes(
    Uint8List.fromList(const [0x25, 0x50, 0x44, 0x46]),
    hash,
  );
  final imagePath = await harness.store.storeFigureBytes(
    _sampleJpeg(),
    hash,
    'f000001',
  );
  const caption = 'Figure 1: Inline figure caption.';
  final result = ExtractionResult(
    title: 'Figure Highlight Book',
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
        text: 'Text before the inline figure in reading order.',
        sourcePage: 1,
      ),
      ExtractedParagraph(
        id: 'p000003',
        chapterId: 'c0001',
        orderIndex: 2,
        kind: ParagraphKind.body,
        text: caption,
        sourcePage: 1,
      ),
      ExtractedParagraph(
        id: 'p000004',
        chapterId: 'c0001',
        orderIndex: 3,
        kind: ParagraphKind.body,
        text: 'Text after the figure caption continues the chapter.',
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
        paragraphId: 'p000003',
        layout: ParagraphLayout(
          bounds: const [0.1, 0.4, 0.9, 0.43],
          spans: [
            LayoutSpan(
              start: 0,
              end: caption.length,
              left: 0.1,
              top: 0.4,
              right: 0.9,
              bottom: 0.43,
            ),
          ],
          structural: const {StructuralCategory.figureCaption},
        ),
      ),
    ],
    figures: [
      ExtractedFigure(
        id: 'f000001',
        chapterId: 'c0001',
        orderIndex: 0,
        beforeParagraphId: 'p000003',
        sourcePage: 1,
        left: 0.2,
        top: 0.15,
        width: 0.5,
        height: 0.25,
        intrinsicWidth: 200,
        intrinsicHeight: 100,
        kind: 'raster',
        label: caption,
        captionParagraphId: 'p000003',
        relativeImagePath: imagePath,
      ),
    ],
  );
  await harness.repository.persistExtraction(
    hash: hash,
    result: result,
    sourceFileName: 'figure_harbor.pdf',
    localPdfPath: harness.store.pdfPathFor(hash),
    extractionVersion: kExtractionVersion,
  );
}

Future<void> _settle(WidgetTester tester) async {
  await tester.pump(const Duration(milliseconds: 30));
  await tester.pump(const Duration(milliseconds: 30));
  await tester.pump(const Duration(milliseconds: 30));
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

  test('page thumbnail cache stores, reads and clears locally', () async {
    await _seedLongBook(harness);
    expect(await harness.repository.readPageThumbnail('thumb-book', 1), isNull);
    final bytes = _sampleJpeg();
    await harness.repository.storePageThumbnail(bytes, 'thumb-book', 1);
    expect(await harness.repository.readPageThumbnail('thumb-book', 1), bytes);
    await harness.repository.clearPageThumbnails();
    expect(await harness.repository.readPageThumbnail('thumb-book', 1), isNull);
  });

  testWidgets(
    'Contents Pages grid lazily renders, jumps, and original page picks regions',
    (tester) async {
      await _seedLongBook(harness);
      final rasterizer = _FakeRasterizer(totalPages: 60);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/thumb-book',
        size: const Size(430, 900),
        platform: TargetPlatform.android,
        extraOverrides: [
          pageRasterizerProvider.overrideWithValue(rasterizer),
          originalPageContentBuilderProvider.overrideWithValue(
            (context, bookId, targetPage, palette) => Center(
              child: Text(
                'original page $targetPage',
                key: Key('fake-original-page-$targetPage'),
              ),
            ),
          ),
        ],
      );
      await _settle(tester);
      expect(find.byKey(const Key('reader-chapter-title')), findsOneWidget);

      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Pages').last);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('page-thumbnail-grid')), findsOneWidget);
      expect(find.byKey(const Key('page-thumb-1')), findsOneWidget);
      expect(find.bySemanticsLabel(RegExp(r'Page 1.*current page')), findsOneWidget);

      await _settle(tester);
      // Only visible tiles generate thumbnails; the 60-page book stays bounded.
      expect(rasterizer.renderedPages, isNotEmpty);
      expect(rasterizer.renderedPages.length, lessThan(30));
      expect(rasterizer.maxWidths.every((width) => width == 160), isTrue);
      expect(
        await harness.repository.readPageThumbnail('thumb-book', 1),
        isNotNull,
      );

      await tester.tap(find.byKey(const Key('page-thumb-2')));
      await tester.pumpAndSettle();
      final container = ProviderScope.containerOf(
        tester.element(find.byKey(const Key('reader-chapter-title'))),
      );
      final state = container.read(readerControllerProvider('thumb-book'));
      expect(state.tocEntries[1].targetParagraphId, 'p000003');
      expect(state.originalPageVisible, isFalse);
      final paragraphs = await harness.repository.getParagraphs('thumb-book');
      final secondChapterParagraph = paragraphs.firstWhere(
        (p) => p.id == 'p000003',
      );
      expect(secondChapterParagraph.chapterId, 'c0002');

      // Original page view: page picker + rectangular page-region highlight.
      await tester.tap(find.byKey(const Key('original-page-toggle')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('fake-original-page-2')), findsOneWidget);

      await tester.tap(find.byKey(const Key('original-pages-button')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('page-thumbnail-grid')), findsOneWidget);
      await tester.tap(find.byKey(const Key('page-thumb-3')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('fake-original-page-3')), findsOneWidget);

      await tester.tap(find.byKey(const Key('original-highlight-region')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('page-region-selection')), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('page-region-note')),
        'Map corner',
      );
      await tester.ensureVisible(find.byKey(const Key('page-region-save')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('page-region-save')));
      await tester.pumpAndSettle();
      expect(
        find.byKey(const Key('page-highlight-count-badge')),
        findsOneWidget,
      );
      expect(find.text('1 image highlight on this page'), findsOneWidget);

      var highlights = await harness.repository.getImageHighlights('thumb-book');
      expect(highlights, hasLength(1));
      expect(highlights.single.targetKind, 'page');
      expect(highlights.single.pageNumber, 3);
      expect(highlights.single.note, 'Map corner');

      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Images').last);
      await tester.pumpAndSettle();
      expect(
        find.byKey(Key('image-highlight-row-${highlights.single.id}')),
        findsOneWidget,
      );
      final highlightId = highlights.single.id;
      await tester.tap(
        find.byKey(Key('image-highlight-delete-$highlightId')),
      );
      await tester.pumpAndSettle();
      expect(
        await harness.repository.getImageHighlights('thumb-book'),
        isEmpty,
      );
      // Close the sheet so the snackbar Undo action is reachable, then undo.
      await tester.tap(find.byKey(const Key('contents-close-button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('image-highlight-undo-action')));
      await tester.pumpAndSettle();
      highlights = await harness.repository.getImageHighlights('thumb-book');
      expect(highlights, hasLength(1));
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Images').last);
      await tester.pumpAndSettle();
      await tester.tap(
        find.byKey(Key('image-highlight-delete-$highlightId')),
      );
      await tester.pumpAndSettle();
      expect(
        await harness.repository.getImageHighlights('thumb-book'),
        isEmpty,
      );
      await tester.tap(find.byKey(const Key('contents-close-button')));
      await tester.pumpAndSettle();
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'figure highlight note, overlay, edit and delete round-trip',
    (tester) async {
      await _seedFigureBook(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/highlight-figure-book',
        size: const Size(420, 900),
        platform: TargetPlatform.android,
      );
      await _settle(tester);
      expect(find.byKey(const Key('figure-f000001')), findsOneWidget);

      await tester.tap(find.byKey(const Key('figure-highlight-f000001')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('figure-highlight-dialog')), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('image-highlight-note-field')),
        'Detail of the harbor',
      );
      await tester.tap(find.byKey(const Key('figure-highlight-save')));
      await tester.pumpAndSettle();
      expect(
        find.byKey(const Key('figure-highlight-overlay-f000001')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('figure-highlight-f000001')), findsNothing);

      var highlights = await harness.repository.getImageHighlights(
        'highlight-figure-book',
      );
      expect(highlights, hasLength(1));
      expect(highlights.single.targetKind, 'figure');
      expect(highlights.single.figureId, 'f000001');
      expect(highlights.single.note, 'Detail of the harbor');

      // Accessible list entry in Contents > Images opens note editor; save edit.
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Images').last);
      await tester.pumpAndSettle();
      final row = find.byKey(
        Key('image-highlight-row-${highlights.single.id}'),
      );
      expect(row, findsOneWidget);
      await tester.tap(
        find.byKey(Key('image-highlight-edit-${highlights.single.id}')),
      );
      await tester.pumpAndSettle();
      expect(
        find.byKey(const Key('image-highlight-note-dialog')),
        findsOneWidget,
      );
      await tester.enterText(
        find.byKey(const Key('image-highlight-note-edit-field')),
        'Edited harbor detail',
      );
      await tester.tap(find.byKey(const Key('image-highlight-note-save')));
      await tester.pumpAndSettle();
      highlights = await harness.repository.getImageHighlights(
        'highlight-figure-book',
      );
      expect(highlights.single.note, 'Edited harbor detail');
      expect(find.textContaining('Edited harbor detail'), findsOneWidget);

      await tester.tap(
        find.byKey(Key('image-highlight-delete-${highlights.single.id}')),
      );
      await tester.pumpAndSettle();
      expect(
        await harness.repository.getImageHighlights('highlight-figure-book'),
        isEmpty,
      );
      expect(
        find.byKey(const Key('figure-highlight-f000001')),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const Key('contents-close-button')));
      await tester.pumpAndSettle();
      await unmountPageVoiceApp(tester);
    },
  );
}
