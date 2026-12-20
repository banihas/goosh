import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/paragraph_layout.dart';
import 'package:pagevoice/features/reader/pagination/paginator.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_figure.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/reader/reader_slice_widget.dart';

import 'support/test_harness.dart';

const _figureBookHash = 'book-figures';

Uint8List _samplePng() {
  final image = img.Image(width: 40, height: 20);
  img.fill(image, color: img.ColorRgb8(180, 90, 40));
  return Uint8List.fromList(img.encodePng(image));
}

Future<void> _seedFigureBook(
  TestHarness harness, {
  bool storeImage = true,
  String hash = _figureBookHash,
}) async {
  final pdfPath = harness.store.pdfPathFor(hash);
  await harness.store.storePdfBytes(
    Uint8List.fromList(const [0x25, 0x50, 0x44, 0x46]),
    hash,
  );
  String? imagePath;
  if (storeImage) {
    imagePath = await harness.store.storeFigureBytes(
      _samplePng(),
      hash,
      'f000001',
    );
  }
  const caption = 'Figure 1: Inline figure caption.';
  final captionStart = 'Figure 1: Inline figure caption.'.length;
  final result = ExtractionResult(
    title: 'Figure Book',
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
              end: captionStart,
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
    sourceFileName: 'figure_book.pdf',
    localPdfPath: pdfPath,
    extractionVersion: kExtractionVersion,
  );
}

Future<ProviderContainer> _container(WidgetTester tester) async {
  return ProviderScope.containerOf(tester.element(find.byType(ReaderScreen)));
}

Future<void> _settle(WidgetTester tester) async {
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

  testWidgets('inline figure renders before its caption in narrow reflow', (
    tester,
  ) async {
    await _seedFigureBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_figureBookHash',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    await _settle(tester);

    expect(find.byKey(const Key('figure-f000001')), findsOneWidget);
    expect(find.byKey(const Key('figure-image-f000001')), findsOneWidget);
    expect(find.byType(ReaderFigureBlock), findsOneWidget);
    // Accessible semantic label is present.
    expect(
      find.bySemanticsLabel('Figure 1: Inline figure caption.'),
      findsWidgets,
    );

    // The figure block is ordered before the caption paragraph slice.
    final container = await _container(tester);
    final state = container.read(readerControllerProvider(_figureBookHash));
    final slices = state.pages.expand((page) => page).toList();
    final figureIndex = slices.indexWhere((slice) => slice.isFigure);
    final captionIndex = slices.indexWhere(
      (slice) => slice.paragraphId == 'p000003',
    );
    expect(figureIndex, greaterThanOrEqualTo(0));
    expect(captionIndex, greaterThan(figureIndex));
    final figureSlice = slices[figureIndex];
    expect(figureSlice.figureHeight, isNotNull);
    expect(figureSlice.figureHeight, closeTo(PaginationStyleTestHelper.figureHeight(200 / 100, 420, 800), 80));

    final figureBottom = tester.getBottomLeft(
      find.byKey(const Key('figure-f000001')),
    );
    final captionWidget = tester
        .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
        .firstWhere((widget) => widget.slice.paragraphId == 'p000003');
    expect(captionWidget.slice.text, 'Figure 1: Inline figure caption.');
    final captionTop = tester.getTopLeft(
      find.byKey(
        Key('slice-p000003-${captionWidget.slice.startOffset}'),
      ),
    );
    expect(captionTop.dy, greaterThanOrEqualTo(figureBottom.dy - 0.5));

    // Figure is not duplicated across pages.
    final figureCount = slices.where((slice) => slice.isFigure).length;
    expect(figureCount, 1);

    await unmountPageVoiceApp(tester);
  });

  testWidgets('wide two-page spread renders figures within the column', (
    tester,
  ) async {
    await _seedFigureBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_figureBookHash',
      size: const Size(1280, 860),
      platform: TargetPlatform.macOS,
    );
    await _settle(tester);
    final container = await _container(tester);
    final state = container.read(readerControllerProvider(_figureBookHash));
    expect(state.twoPage, isTrue);
    expect(find.byKey(const Key('figure-f000001')), findsOneWidget);
    final figureBox = tester.getSize(find.byKey(const Key('figure-f000001')));
    expect(figureBox.width, greaterThan(0));
    expect(figureBox.height, lessThanOrEqualTo(860));
    expect(tester.takeException(), isNull);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('missing figure bytes degrade gracefully without crashing', (
    tester,
  ) async {
    await _seedFigureBook(harness, storeImage: false);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_figureBookHash',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    await _settle(tester);
    expect(find.byKey(const Key('figure-f000001')), findsOneWidget);
    expect(find.byKey(const Key('figure-placeholder-f000001')), findsOneWidget);
    expect(find.byKey(const Key('figure-image-f000001')), findsNothing);
    expect(tester.takeException(), isNull);
    await unmountPageVoiceApp(tester);
  });
}

class PaginationStyleTestHelper {
  static double figureHeight(double aspect, double width, double pageHeight) {
    return Paginator.figureHeightFor(
      FlowFigure(
        id: 'f',
        label: 'f',
        aspectRatio: aspect,
        sourcePage: 1,
      ),
      width: width,
      pageHeight: pageHeight,
    );
  }
}
