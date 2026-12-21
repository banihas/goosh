import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:material_ui/material_ui.dart';
import 'package:path/path.dart' as p;
import 'package:pdfrx/pdfrx.dart';
import 'package:pagevoice/data/pdf_source.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/pdf_extractor.dart';
import 'package:pagevoice/features/import/file_picker_service.dart';
import 'package:pagevoice/features/import/import_service.dart';
import 'package:pagevoice/features/ocr/ocr_engine.dart';
import 'package:pagevoice/features/ocr/ocr_extractor.dart';
import 'package:pagevoice/features/reader/book_search.dart';
import 'package:pagevoice/features/reader/page_rasterizer.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_slice_widget.dart';
import 'package:pagevoice/features/tts/text_filter_settings.dart';
import 'package:pagevoice/features/tts/tts_chunker.dart';

import 'fixtures/scanned_pdf_fixture.dart';
import 'support/test_harness.dart';

Uint8List _sampleJpeg() {
  final image = img.Image(width: 40, height: 60);
  img.fill(image, color: img.ColorRgb8(120, 120, 120));
  return Uint8List.fromList(img.encodeJpg(image));
}

class _FakeRasterizer implements PdfPageRasterizer {
  _FakeRasterizer({this.pages = 2, this.gate});

  final int pages;
  Completer<void>? gate;
  final List<int> renderedPages = [];
  int renderCalls = 0;
  int? failOnPage;
  final Uint8List jpeg = _sampleJpeg();

  @override
  Future<int?> pageCount(PickedPdfFile source) async => pages;

  @override
  Future<RasterizedPage?> renderPage(
    PickedPdfFile source,
    int pageNumber, {
    int maxWidth = 160,
  }) async {
    renderCalls++;
    if (gate != null) await gate!.future;
    if (failOnPage == pageNumber) return null;
    renderedPages.add(pageNumber);
    return RasterizedPage(jpegBytes: jpeg, width: 40, height: 60);
  }
}

class _FakeOcrEngine implements OcrEngine {
  _FakeOcrEngine({
    this.available = true,
    Map<int, String>? texts,
    this.gate,
  }) : texts = texts ?? const {};

  bool available;
  Map<int, String> texts;
  Completer<void>? gate;
  Object? error;
  int? errorOnPage;
  int calls = 0;

  @override
  String get id => 'fake-ocr';

  @override
  String get label => 'Fake on-device OCR';

  @override
  String get note => 'Deterministic fake OCR engine for tests.';

  @override
  Future<bool> isAvailable() async => available;

  @override
  Future<OcrRecognizedPage> recognizePage(
    Uint8List imageBytes, {
    int pageNumber = 1,
    void Function(double progress)? onProgress,
  }) async {
    calls++;
    onProgress?.call(0.5);
    if (gate != null) await gate!.future;
    if (error != null && (errorOnPage == null || errorOnPage == pageNumber)) {
      throw error!;
    }
    return OcrRecognizedPage(text: texts[pageNumber] ?? '');
  }

  @override
  Future<void> dispose() async {}
}

class _ThrowingScannedExtractor extends PdfExtractor {
  _ThrowingScannedExtractor() : super(renderCovers: false);

  @override
  Future<ExtractionResult> extractSource(
    PickedPdfFile source, {
    required String sourceFileName,
    void Function(ExtractionProgress progress)? onProgress,
  }) async {
    onProgress?.call(
      const ExtractionProgress(stage: 'Reading pages', page: 2, pageCount: 2),
    );
    throw const ScannedPdfException(pageCount: 2);
  }
}

class _FakePicker implements PdfFilePicker {
  _FakePicker(this.file);

  final PickedPdfFile? file;

  @override
  Future<PickedPdfFile?> pickPdf() async => file;
}

Map<int, String> _pageTexts() => {
  1:
      'SCANNED HARBOR NOTES\n'
      'The morning light crossed the quiet harbor at dawn.\n'
      'Gulls circled above the old stone pier.\n'
      'The water reflected the early sky.',
  2:
      'CHAPTER TWO\n'
      'A careful reader notices each idea.\n'
      'Narration follows the printed text.\n'
      'Highlights keep the reading place intact.',
};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async {
    await loadTestFonts();
    final tempRoot = await Directory.systemTemp.createTemp('goosh_ocr_test_');
    final cache = await Directory(
      p.join(tempRoot.path, 'pdfium_cache'),
    ).create(recursive: true);
    await pdfrxInitialize(tmpPath: cache.path);
  });

  late TestHarness harness;
  setUp(() async {
    harness = await TestHarness.create();
  });
  tearDown(() async {
    await harness.dispose();
  });

  ImportService ocrService(
    _FakeRasterizer rasterizer,
    _FakeOcrEngine engine, {
    PdfExtractor? extractor,
  }) {
    return ImportService(
      repository: harness.repository,
      store: harness.store,
      extractor: extractor ?? _ThrowingScannedExtractor(),
      ocrExtractor: OcrExtractor(rasterizer: rasterizer, engine: engine),
    );
  }

  test('scanned PDF fixture is detected with no text layer and page count', () async {
    final bytes = scannedOcrPdfBytes();
    await expectLater(
      PdfExtractor(renderCovers: false).extractSource(
        PickedPdfFile(name: 'scanned_harbor.pdf', bytes: bytes),
        sourceFileName: 'scanned_harbor.pdf',
      ),
      throwsA(
        isA<ScannedPdfException>().having((e) => e.pageCount, 'pageCount', 2),
      ),
    );
    // The fixture is a real image-only PDF and rasterizes into page images.
    final rasterizer = PdfrxPageRasterizer();
    final source = PickedPdfFile(name: 'scanned_harbor.pdf', bytes: bytes);
    expect(await rasterizer.pageCount(source), 2);
    final rendered = await rasterizer.renderPage(source, 1, maxWidth: 200);
    expect(rendered, isNotNull);
    expect(rendered!.jpegBytes, isNotEmpty);
    expect(rendered.width, 200);
    await rasterizer.dispose();
  });

  test('OCR pipeline imports pages, chapters, paragraphs, search and narration', () async {
    final rasterizer = _FakeRasterizer();
    final engine = _FakeOcrEngine(texts: _pageTexts());
    final service = ocrService(rasterizer, engine);
    await expectLater(
      service.importBytes(
        scannedOcrPdfBytes(),
        sourceFileName: 'scanned_harbor.pdf',
      ),
      throwsA(isA<ScannedPdfException>()),
    );

    final ocrProgress = <ImportProgress>[];
    final imported = await service.importWithOcr(
      PickedPdfFile(name: 'scanned_harbor.pdf', bytes: scannedOcrPdfBytes()),
      onProgress: ocrProgress.add,
    );
    expect(imported.duplicate, isFalse);
    expect(imported.pageCount, 2);
    expect(imported.title, 'Scanned Harbor Notes');
    expect(
      ocrProgress.where((p) => p.ocr).any((p) => p.page == 1 && p.pageCount == 2),
      isTrue,
    );
    final hash = imported.bookId;
    final book = await harness.repository.getBook(hash);
    expect(book, isNotNull);
    expect(book!.localPdfPath, isNotNull);
    expect(await harness.store.hasCover(hash), isTrue);
    final chapters = await harness.repository.getChapters(hash);
    expect(chapters.map((c) => c.title).toList(), [
      'SCANNED HARBOR NOTES',
      'CHAPTER TWO',
    ]);
    final paragraphs = await harness.repository.getParagraphs(hash);
    expect(
      paragraphs.any((p) => p.content.contains('morning light crossed')),
      isTrue,
    );
    expect(
      paragraphs.any((p) => p.content.contains('Narration follows')),
      isTrue,
    );
    // Search over OCR text.
    final search = searchParagraphs(
      paragraphs: paragraphs,
      query: 'careful reader',
      chapterTitles: {for (final c in chapters) c.id: c.title},
    );
    expect(search.matches, hasLength(1));
    expect(search.matches.single.chapterTitle, 'CHAPTER TWO');
    // Narration segments build from OCR output.
    final segments = buildTtsSegments(
      paragraphs: paragraphs,
      chapterTitlesById: {for (final c in chapters) c.id: c.title},
      layouts: const {},
      textFilter: TextFilterSettings.defaults,
    );
    expect(segments, isNotEmpty);
    expect(
      segments.any((s) => s.text.contains('The morning light')),
      isTrue,
    );
    expect(
      segments.any((s) => s.text.contains('Narration follows')),
      isTrue,
    );

    // Reader renders and paginates OCR output.
    final container = ProviderContainer(overrides: harness.overrides());
    addTearDown(container.dispose);
    container.listen(readerControllerProvider(hash), (_, _) {});
    for (var i = 0; i < 300; i++) {
      if (container.read(readerControllerProvider(hash)).ready) break;
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    final state = container.read(readerControllerProvider(hash));
    expect(state.ready, isTrue);
    expect(state.settings.fontFamily, isNotEmpty);
    expect(state.chapters, hasLength(2));
    expect(state.tocEntries, hasLength(2));
  });

  test('OCR cancellation leaves no partial rows or blobs', () async {
    final gate = Completer<void>();
    final rasterizer = _FakeRasterizer();
    final engine = _FakeOcrEngine(texts: _pageTexts(), gate: gate);
    final service = ocrService(rasterizer, engine);
    final token = ImportCancellationToken();
    final future = service.importWithOcr(
      PickedPdfFile(name: 'scanned_harbor.pdf', bytes: scannedOcrPdfBytes()),
      cancelToken: token,
    );
    while (engine.calls == 0) {
      await Future<void>.delayed(const Duration(milliseconds: 2));
    }
    token.cancel();
    gate.complete();
    await expectLater(future, throwsA(isA<ImportCancelledException>()));
    expect(await harness.repository.getAllBooks(includeDeleted: true), isEmpty);
    expect(harness.store.blobs, isEmpty);
  });

  test('OCR errors, page limits, no-text and unavailable engines clean up', () async {
    // Engine failure on page 2 cleans up partial assets.
    final errorRasterizer = _FakeRasterizer();
    final errorEngine = _FakeOcrEngine(texts: _pageTexts())
      ..error = const OcrFailedException()
      ..errorOnPage = 2;
    final errorService = ocrService(errorRasterizer, errorEngine);
    await expectLater(
      errorService.importWithOcr(
        PickedPdfFile(name: 'scan.pdf', bytes: scannedOcrPdfBytes()),
      ),
      throwsA(isA<OcrFailedException>()),
    );
    expect(await harness.repository.getAllBooks(includeDeleted: true), isEmpty);
    expect(harness.store.blobs, isEmpty);

    // Renderer failure.
    final renderRasterizer = _FakeRasterizer(pages: 1)..failOnPage = 1;
    final renderEngine = _FakeOcrEngine(texts: _pageTexts());
    await expectLater(
      ocrService(
        renderRasterizer,
        renderEngine,
      ).importWithOcr(PickedPdfFile(name: 'scan.pdf', bytes: Uint8List(8))),
      throwsA(isA<OcrNoTextException>()),
    );
    expect(await harness.repository.getAllBooks(includeDeleted: true), isEmpty);
    expect(harness.store.blobs, isEmpty);

    // Page limit is enforced before rendering.
    final limitRasterizer = _FakeRasterizer(pages: OcrExtractor.maxOcrPages + 1);
    final limitEngine = _FakeOcrEngine(texts: _pageTexts());
    await expectLater(
      ocrService(
        limitRasterizer,
        limitEngine,
      ).importWithOcr(PickedPdfFile(name: 'scan.pdf', bytes: Uint8List(8))),
      throwsA(
        isA<OcrPageLimitException>().having(
          (e) => e.maxPages,
          'maxPages',
          OcrExtractor.maxOcrPages,
        ),
      ),
    );
    expect(limitRasterizer.renderCalls, 0);
    expect(await harness.repository.getAllBooks(includeDeleted: true), isEmpty);

    // Empty OCR output.
    final emptyService = ocrService(_FakeRasterizer(), _FakeOcrEngine());
    await expectLater(
      emptyService.importWithOcr(
        PickedPdfFile(name: 'scan.pdf', bytes: Uint8List(8)),
      ),
      throwsA(isA<OcrNoTextException>()),
    );
    expect(harness.store.blobs, isEmpty);

    // Unavailable engine reports capability and rejects OCR gracefully.
    final unavailable = ocrService(
      _FakeRasterizer(),
      _FakeOcrEngine(available: false, texts: _pageTexts()),
    );
    expect((await unavailable.ocrCapability()).available, isFalse);
    await expectLater(
      unavailable.importWithOcr(
        PickedPdfFile(name: 'scan.pdf', bytes: Uint8List(8)),
      ),
      throwsA(isA<OcrUnavailableException>()),
    );
    expect(harness.store.blobs, isEmpty);
  });

  testWidgets('import dialog offers OCR, shows OCR progress, and opens OCR output', (
    tester,
  ) async {
    final gate = Completer<void>();
    final rasterizer = _FakeRasterizer(gate: gate);
    final engine = _FakeOcrEngine(texts: _pageTexts(), gate: gate);
    final service = ocrService(rasterizer, engine);
    final picker = _FakePicker(
      PickedPdfFile(name: 'scanned_harbor.pdf', bytes: scannedOcrPdfBytes()),
    );
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1000, 800),
      platform: TargetPlatform.macOS,
      extraOverrides: [
        importServiceProvider.overrideWithValue(service),
        pdfFilePickerProvider.overrideWithValue(picker),
      ],
    );
    await tester.tap(find.text('Import PDF').first);
    await tester.pump();
    await tester.pump();
    expect(find.text('Importing PDF'), findsOneWidget);
    // Wait for scanned detection + OCR offer.
    for (var i = 0; i < 100; i++) {
      await tester.pump(const Duration(milliseconds: 10));
      if (find.byKey(const Key('import-run-ocr')).evaluate().isNotEmpty) break;
    }
    expect(find.byKey(const Key('import-ocr-offer')), findsOneWidget);
    expect(find.byKey(const Key('import-ocr-title')), findsOneWidget);
    expect(find.textContaining('Fake on-device OCR'), findsWidgets);
    expect(find.byKey(const Key('import-run-ocr')), findsOneWidget);
    expect(find.byKey(const Key('import-choose-another')), findsOneWidget);
    expect(find.byKey(const Key('import-back')), findsOneWidget);

    await tester.tap(find.byKey(const Key('import-run-ocr')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.textContaining('OCR page'), findsWidgets);
    gate.complete();
    for (var i = 0; i < 300; i++) {
      await tester.pump(const Duration(milliseconds: 20));
      if (find.byKey(const Key('reader-book-title')).evaluate().isNotEmpty) {
        break;
      }
    }
    expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
    expect(find.text('Scanned Harbor Notes'), findsWidgets);
    for (var i = 0; i < 100; i++) {
      if (find.byType(ReaderSliceText).evaluate().isNotEmpty) break;
      await tester.pump(const Duration(milliseconds: 20));
    }
    final renderedText = tester
        .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
        .map((widget) => widget.slice.text)
        .join('\n');
    expect(renderedText, contains('SCANNED HARBOR NOTES'));
    expect(renderedText, contains('The morning light crossed'));
    expect(renderedText, contains('Gulls circled above the old stone pier.'));
    final book = await harness.repository.getAllBooks(includeDeleted: false);
    expect(book, hasLength(1));
    expect(book.single.title, 'Scanned Harbor Notes');
    await unmountPageVoiceApp(tester);
  });

  testWidgets('OCR UI cancel and error recovery', (tester) async {
    final gate = Completer<void>();
    final rasterizer = _FakeRasterizer(gate: gate);
    final engine = _FakeOcrEngine(texts: _pageTexts(), gate: gate);
    final service = ocrService(rasterizer, engine);
    final picker = _FakePicker(
      PickedPdfFile(name: 'scanned_harbor.pdf', bytes: scannedOcrPdfBytes()),
    );
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1000, 800),
      platform: TargetPlatform.macOS,
      extraOverrides: [
        importServiceProvider.overrideWithValue(service),
        pdfFilePickerProvider.overrideWithValue(picker),
      ],
    );
    await tester.tap(find.text('Import PDF').first);
    for (var i = 0; i < 100; i++) {
      await tester.pump(const Duration(milliseconds: 10));
      if (find.byKey(const Key('import-run-ocr')).evaluate().isNotEmpty) break;
    }
    await tester.tap(find.byKey(const Key('import-run-ocr')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.byKey(const Key('import-cancel')), findsOneWidget);
    await tester.tap(find.byKey(const Key('import-cancel')));
    await tester.pumpAndSettle();
    expect(find.text('Importing PDF'), findsNothing);
    gate.complete();
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pump();
    expect(await harness.repository.getAllBooks(includeDeleted: true), isEmpty);
    expect(harness.store.blobs, isEmpty);
    await unmountPageVoiceApp(tester);

    // Error state with Retry / Choose another / Back recovery.
    final errorEngine = _FakeOcrEngine(texts: _pageTexts())
      ..error = const OcrFailedException();
    final errorService = ocrService(_FakeRasterizer(), errorEngine);
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1000, 800),
      platform: TargetPlatform.macOS,
      extraOverrides: [
        importServiceProvider.overrideWithValue(errorService),
        pdfFilePickerProvider.overrideWithValue(picker),
      ],
    );
    await tester.tap(find.text('Import PDF').first);
    for (var i = 0; i < 100; i++) {
      await tester.pump(const Duration(milliseconds: 10));
      if (find.byKey(const Key('import-run-ocr')).evaluate().isNotEmpty) break;
    }
    await tester.tap(find.byKey(const Key('import-run-ocr')));
    for (var i = 0; i < 200; i++) {
      await tester.pump(const Duration(milliseconds: 10));
      if (find.byKey(const Key('import-error-title')).evaluate().isNotEmpty) {
        break;
      }
    }
    expect(find.text("OCR couldn't read this PDF"), findsOneWidget);
    expect(find.byKey(const Key('import-choose-another')), findsOneWidget);
    expect(find.byKey(const Key('import-back')), findsOneWidget);
    expect(find.byKey(const Key('import-retry')), findsOneWidget);
    errorEngine.error = null;
    await tester.tap(find.byKey(const Key('import-retry')));
    for (var i = 0; i < 300; i++) {
      await tester.pump(const Duration(milliseconds: 20));
      if (find.byKey(const Key('reader-book-title')).evaluate().isNotEmpty) {
        break;
      }
    }
    expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });
}
