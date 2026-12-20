import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:path/path.dart' as p;
import 'package:pdfrx/pdfrx.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/pdf_extractor.dart';
import 'package:pagevoice/features/import/sample_pdf.dart';

import 'fixtures/pdf_fixtures.dart';
import 'support/test_harness.dart';

Future<String> _writeAssetCopy(Directory tempRoot, List<int> bytes) async {
  final file = File(p.join(tempRoot.path, 'sample.pdf'));
  await file.writeAsBytes(bytes, flush: true);
  return file.path;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory tempRoot;
  late Directory pdfiumCache;

  setUpAll(() async {
    tempRoot = await Directory.systemTemp.createTemp('pagevoice_sample_test_');
    pdfiumCache = await Directory(
      p.join(tempRoot.path, 'pdfium_cache'),
    ).create(recursive: true);
    await pdfrxInitialize(tmpPath: pdfiumCache.path);
  });

  tearDownAll(() async {
    try {
      await tempRoot.delete(recursive: true);
    } catch (_) {}
  });

  test('committed sample asset matches generator and extracts rich content', () async {
    final assetFile = File(p.join('assets', 'sample.pdf'));
    expect(assetFile.existsSync(), isTrue);
    final committed = await assetFile.readAsBytes();
    final generated = samplePdfFixture().build();
    expect(committed, generated);
    expect(committed.sublist(0, 5), '%PDF-'.codeUnits);

    final bundled = await loadSamplePdfAsset();
    expect(bundled, committed);

    final path = await _writeAssetCopy(tempRoot, committed);
    final result = await PdfExtractor(renderCovers: false).extract(
      path,
      sourceFileName: kSamplePdfFileName,
    );
    expect(result.title, 'The PageVoice Field Guide');
    expect(result.author, 'PageVoice Sample Author');
    expect(result.pageCount, 7);
    expect(
      result.chapters.map((c) => c.title).toList(),
      containsAllInOrder([
        'Chapter 1: Reading on a Screen',
        'Chapter 2: Tables, Formulas, and Figures',
        'Chapter 3: Listening to Your Book',
      ]),
    );
    expect(
      result.tocEntries.map((e) => e.title).toList(),
      containsAll([
        'Introduction',
        'Finding Your Place',
        'Code, Brackets, and Links',
        'Reading a Table',
        'Figures and Captions',
        'Speech That Fits Your Device',
        'Where You Left Off',
      ]),
    );

    final allText = result.paragraphs.map((p) => p.text).join('\n');
    expect(allText, contains('The harbor opens at dawn'));
    expect(allText, contains('https://example.com/pagevoice'));
    expect(allText, contains('[1]'));
    expect(allText, contains('mc²'));
    expect(allText, contains('Table 1.'));
    expect(allText, contains('Formula 1.'));
    expect(allText, contains('prepare_notes()'));
    expect(allText, contains('python sample.py'));
    expect(allText, contains('def reading_minutes(pages, pace=1.0):'));
    expect(allText, contains('Figure 1.'));
    expect(
      result.paragraphs.any((p) => p.kind == ParagraphKind.code),
      isTrue,
    );
    // Running header/footer text is stripped from the reflowed paragraphs.
    expect(allText, isNot(contains('The PageVoice Field Guide\nThe PageVoice')));
    expect(
      result.figures.any(
        (figure) =>
            figure.kind == 'raster' &&
            figure.captionParagraphId != null &&
            figure.label.startsWith('Figure 1'),
      ),
      isTrue,
    );
  });

  test('seeder imports once, honors deletions, and skips existing libraries', () async {
    final bytes = samplePdfFixture().build();

    // Fresh install imports the sample once.
    final fresh = await TestHarness.create();
    addTearDown(fresh.dispose);
    final freshSeeder = SamplePdfSeeder(
      repository: fresh.repository,
      importService: fresh.importService,
      loadBytes: () async => bytes,
    );
    final seeded = await freshSeeder.ensureSeededIfNeeded();
    expect(seeded, isNotNull);
    expect(seeded!.title, 'The PageVoice Field Guide');
    expect(await fresh.repository.hasSamplePdfSeeded(), isTrue);
    expect(
      (await fresh.repository.getAllBooks(includeDeleted: false)).length,
      1,
    );

    // Deleting the sample does not resurrect it on the next launch.
    await fresh.repository.deleteEverywhere(seeded.bookId);
    expect(
      await fresh.repository.getAllBooks(includeDeleted: false),
      isEmpty,
    );
    final second = await SamplePdfSeeder(
      repository: fresh.repository,
      importService: fresh.importService,
      loadBytes: () async => bytes,
    ).ensureSeededIfNeeded();
    expect(second, isNull);
    expect(
      await fresh.repository.getAllBooks(includeDeleted: false),
      isEmpty,
    );

    // Existing installs with books are not seeded; the marker is set.
    final existing = await TestHarness.create();
    addTearDown(existing.dispose);
    await seedSimpleBook(
      existing,
      hash: 'existing-book',
      book: simpleBook(
        title: 'Existing Book',
        chaptersToParagraphs: {
          'Chapter One': [longParagraph('Existing', lines: 3)],
        },
      ),
    );
    final skipped = await SamplePdfSeeder(
      repository: existing.repository,
      importService: existing.importService,
      loadBytes: () async => bytes,
    ).ensureSeededIfNeeded();
    expect(skipped, isNull);
    expect(await existing.repository.hasSamplePdfSeeded(), isTrue);
    final books = await existing.repository.getAllBooks(includeDeleted: false);
    expect(books.map((b) => b.title), ['Existing Book']);

    // On-demand import works after deletion and deduplicates a second time.
    final onDemand = SamplePdfSeeder(
      repository: existing.repository,
      importService: existing.importService,
      loadBytes: () async => bytes,
    );
    final first = await onDemand.importOnDemand();
    expect(first.duplicate, isFalse);
    expect(
      (await existing.repository.getAllBooks(includeDeleted: false)).length,
      2,
    );
    final duplicate = await onDemand.importOnDemand();
    expect(duplicate.duplicate, isTrue);
    expect(
      (await existing.repository.getAllBooks(includeDeleted: false)).length,
      2,
    );
  });

  test('seeder failures are swallowed and do not throw or mark seeded', () async {
    final harness = await TestHarness.create();
    addTearDown(harness.dispose);
    final failingLoader = SamplePdfSeeder(
      repository: harness.repository,
      importService: harness.importService,
      loadBytes: () async => throw StateError('missing asset'),
    );
    expect(await failingLoader.ensureSeededIfNeeded(), isNull);
    expect(await harness.repository.hasSamplePdfSeeded(), isFalse);

    final badBytes = SamplePdfSeeder(
      repository: harness.repository,
      importService: harness.importService,
      loadBytes: () async => Uint8List.fromList([1, 2, 3]),
    );
    expect(await badBytes.ensureSeededIfNeeded(), isNull);
    expect(await harness.repository.hasSamplePdfSeeded(), isFalse);
  });
}
