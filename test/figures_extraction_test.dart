import 'dart:io';

import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';

import 'package:flutter_test/flutter_test.dart';
import 'package:path/path.dart' as p;
import 'package:pdfrx/pdfrx.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/paragraph_layout.dart';
import 'package:pagevoice/features/extraction/pdf_extractor.dart';
import 'package:pagevoice/data/book_repository.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/data/memory_book_store.dart';
import 'package:pagevoice/features/import/import_service.dart';

import 'fixtures/pdf_fixtures.dart';

late Directory _tempRoot;
late Directory _pdfiumCache;

Future<String> _writeFixture(PdfFixture fixture, String name) async {
  final dir = await Directory(
    p.join(_tempRoot.path, name.replaceAll(RegExp(r'[^a-zA-Z0-9]'), '_')),
  ).create(recursive: true);
  final file = File(p.join(dir.path, name));
  await file.writeAsBytes(fixture.build(), flush: true);
  return file.path;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() async {
    _tempRoot = await Directory.systemTemp.createTemp('pagevoice_figure_test_');
    _pdfiumCache = await Directory(
      p.join(_tempRoot.path, 'pdfium_cache'),
    ).create(recursive: true);
    await pdfrxInitialize(tmpPath: _pdfiumCache.path);
  });

  tearDownAll(() async {
    try {
      await _tempRoot.delete(recursive: true);
    } catch (_) {}
  });

  test('embedded images merge, filter decorations, and order before captions', () async {
    final path = await _writeFixture(
      embeddedFigureFixture(),
      'embedded_figures.pdf',
    );
    final result = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: 'embedded_figures.pdf',
    );

    expect(result.figures, hasLength(2));
    final first = result.figures[0];
    final second = result.figures[1];

    // Adjacent raster fragments belonging to Figure 1 merge into one figure,
    // while tiny icons, full-page backgrounds and repeated logos are filtered.
    expect(first.kind, 'raster');
    expect(first.sourcePage, 1);
    expect(first.width, closeTo(300 / 612, 0.04));
    expect(first.height, closeTo(190 / 792, 0.04));
    expect(first.intrinsicWidth, greaterThan(20));
    expect(first.intrinsicHeight, greaterThan(20));
    expect(
      first.intrinsicWidth / first.intrinsicHeight,
      closeTo(300 / 190, 0.08),
    );
    expect(first.left, closeTo(150 / 612, 0.02));
    expect(first.top, closeTo((792 - 390 - 190) / 792, 0.03));
    expect(first.imageBytes, isNotNull);
    expect(first.imageBytes!.sublist(0, 3), [0xFF, 0xD8, 0xFF]);

    expect(second.kind, 'raster');
    expect(second.sourcePage, 2);
    expect(second.width, closeTo(250 / 612, 0.03));

    // Captions remain their own paragraphs and figures insert before them.
    final firstCaption = result.paragraphs.firstWhere(
      (paragraph) => paragraph.text.startsWith('Figure 1:'),
    );
    final secondCaption = result.paragraphs.firstWhere(
      (paragraph) => paragraph.text.startsWith('Figure 2:'),
    );
    expect(firstCaption.kind, ParagraphKind.body);
    expect(secondCaption.kind, ParagraphKind.body);
    expect(first.captionParagraphId, firstCaption.id);
    expect(first.beforeParagraphId, firstCaption.id);
    expect(second.captionParagraphId, secondCaption.id);
    expect(second.beforeParagraphId, secondCaption.id);
    expect(first.id, 'f000001');
    expect(second.id, 'f000002');

    // Layout metadata classifies caption paragraphs and records geometry.
    final layouts = {
      for (final layout in result.paragraphLayouts)
        layout.paragraphId: layout.layout,
    };
    final captionLayout = layouts[firstCaption.id]!;
    expect(captionLayout.structural, contains(StructuralCategory.figureCaption));
    expect(captionLayout.spans, isNotEmpty);
    expect(captionLayout.bounds, isNotNull);
  });

  test('vector figure region renders from caption anchor without embedded raster', () async {
    final path = await _writeFixture(vectorFigureFixture(), 'vector_figure.pdf');
    final result = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: 'vector_figure.pdf',
    );

    expect(result.figures, hasLength(1));
    final figure = result.figures.single;
    expect(figure.kind, 'vector');
    expect(figure.sourcePage, 1);
    expect(figure.label, contains('Chart 1:'));
    expect(figure.imageBytes, isNotNull);
    expect(figure.imageBytes!.sublist(0, 3), [0xFF, 0xD8, 0xFF]);
    expect(figure.intrinsicWidth, greaterThan(20));
    expect(figure.intrinsicHeight, greaterThan(20));
    final caption = result.paragraphs.firstWhere(
      (paragraph) => paragraph.text.startsWith('Chart 1:'),
    );
    expect(figure.beforeParagraphId, caption.id);
    expect(figure.captionParagraphId, caption.id);

    // No page text was duplicated into the figure block.
    expect(
      result.paragraphs.where(
        (paragraph) => paragraph.text.startsWith('Chart 1:'),
      ),
      hasLength(1),
    );
  });

  test('import persists figure assets locally and re-extraction refreshes them', () async {
    final store = MemoryBookStore();
    final db = AppDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    final repository = BookRepository(db: db, store: store);
    final service = ImportService(
      repository: repository,
      store: store,
      extractor: PdfExtractor(renderCovers: false),
    );
    final bytes = embeddedFigureFixture().build();
    final imported = await service.importBytes(
      bytes,
      sourceFileName: 'embedded_figures.pdf',
    );
    final hash = imported.bookId;
    final figures = await repository.getFigures(hash);
    expect(figures, hasLength(2));
    for (final figure in figures) {
      expect(figure.imagePath, isNotNull);
      final image = await store.readFigureBytes(figure.imagePath!);
      expect(image, isNotNull);
      expect(image!.sublist(0, 3), [0xFF, 0xD8, 0xFF]);
    }
    final layouts = await repository.getParagraphLayouts(hash);
    expect(layouts, isNotEmpty);

    // Simulate an older extraction and reconcile: figure rows and bytes are
    // recreated and reading positions remain available.
    await (db.update(db.books)..where((t) => t.id.equals(hash))).write(
      const BooksCompanion(extractionVersion: Value(1)),
    );
    final reconciled = await service.reconcileExtractionIfNeeded(hash);
    expect(reconciled, isTrue);
    final refreshed = await repository.getFigures(hash);
    expect(refreshed, hasLength(2));
    expect(
      await store.readFigureBytes(refreshed.first.imagePath!),
      isNotNull,
    );
  });


  test('rotated page image bounds normalize into upright page coordinates', () async {
    final lines = <FixtureLine>[
      for (var i = 0; i < 10; i++)
        FixtureLine(
          text:
              'Rotated page line $i carries enough selectable words for extraction.',
          x: 60,
          y: 700 - i * 12,
        ),
      const FixtureLine(
        text: 'Figure 1: Rotated figure caption.',
        x: 60,
        y: 300,
      ),
    ];
    final fixture = PdfFixture(
      title: 'Rotated Figure Fixture',
      author: 'Fixture Author',
      pages: [
        FixturePage(
          rotation: 90,
          lines: lines,
          images: const [
            FixtureImage(
              x: 150,
              y: 380,
              width: 300,
              height: 200,
              pixelWidth: 120,
              pixelHeight: 80,
            ),
          ],
        ),
      ],
    );
    final path = await _writeFixture(fixture, 'rotated_figure.pdf');
    final result = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: 'rotated_figure.pdf',
    );
    final figure = result.figures.firstWhere((f) => f.kind == 'raster');
    expect(figure.sourcePage, 1);
    // 90-degree rotation maps the 612x792 portrait page to 792x612 upright.
    expect(figure.left, closeTo(380 / 792, 0.02));
    expect(figure.top, closeTo(150 / 612, 0.02));
    expect(figure.width, closeTo(200 / 792, 0.02));
    expect(figure.height, closeTo(300 / 612, 0.02));
    expect(figure.imageBytes, isNotNull);
  });

}
