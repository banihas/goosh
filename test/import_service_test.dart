import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:idb_shim/idb_client_memory.dart' show newIdbFactoryMemory;
import 'package:path/path.dart' as p;
import 'package:pdfrx/pdfrx.dart';
import 'package:pagevoice/data/book_repository.dart';
import 'package:pagevoice/data/book_store_io.dart';
import 'package:pagevoice/data/book_store_web.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/data/memory_book_store.dart';
import 'package:pagevoice/data/pdf_source.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/pdf_extractor.dart';
import 'package:pagevoice/features/import/import_service.dart';

import 'fixtures/pdf_fixtures.dart';

late Directory _tempRoot;
late Directory _pdfiumCache;

Future<String> _writeFixture(PdfFixture fixture, String name) async {
  final file = File(p.join(_tempRoot.path, name));
  await file.writeAsBytes(fixture.build(), flush: true);
  return file.path;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUpAll(() async {
    _tempRoot = await Directory.systemTemp.createTemp('pagevoice_import_test_');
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

  group('ImportService', () {
    late AppDatabase db;
    late MemoryBookStore store;
    late BookRepository repository;
    late ImportService service;

    setUp(() {
      db = AppDatabase(NativeDatabase.memory());
      store = MemoryBookStore();
      repository = BookRepository(db: db, store: store);
      service = ImportService(
        repository: repository,
        store: store,
        extractor: PdfExtractor(renderCovers: false),
      );
    });

    tearDown(() async {
      await db.close();
    });

    test('imports PDF bytes, deduplicates, and stores extracted rows', () async {
      final bytes = outlineThreeChaptersFixture().build();
      final hash = sha256.convert(bytes).toString();
      final stages = <String>[];
      final first = await service.importBytes(
        bytes,
        sourceFileName: 'outline_three_chapters.pdf',
        onProgress: (progress) => stages.add(progress.stage),
      );
      expect(first.duplicate, isFalse);
      expect(first.bookId, hash);
      expect(first.title, 'Fixture Outline Book');
      expect(first.pageCount, 4);
      expect(stages, containsAll(['Copying', 'Reading pages', 'Building chapters', 'Done']));

      final book = await repository.getBook(hash);
      expect(book, isNotNull);
      expect(book!.localPdfPath, isNotNull);
      expect(book.coverPath, isNull); // covers disabled for speed
      expect(book.extractionVersion, kExtractionVersion);
      expect(book.dirty, isTrue);
      expect(await store.hasPdf(hash), isTrue);
      final chapters = await repository.getChapters(hash);
      expect(chapters.map((c) => c.title).toList(), [
        'Front matter',
        'Chapter One',
        'Chapter Two',
        'Chapter Three',
      ]);
      expect((await repository.getTocEntries(hash)).length, 7);

      // Duplicate import opens the existing book and does not re-extract.
      final duplicate = await service.importBytes(
        bytes,
        sourceFileName: 'outline_three_chapters.pdf',
      );
      expect(duplicate.duplicate, isTrue);
      expect(duplicate.bookId, hash);
      expect(duplicate.title, 'Fixture Outline Book');
      expect(duplicate.pageCount, 4);
    });

    test('rejected image-only PDFs leave no book row or orphaned PDF', () async {
      final bytes = imageOnlyFixture().build();
      final hash = sha256.convert(bytes).toString();
      await expectLater(
        service.importBytes(bytes, sourceFileName: 'image_only.pdf'),
        throwsA(isA<ScannedPdfException>()),
      );
      expect(await repository.getBook(hash), isNull);
      expect(await store.hasPdf(hash), isFalse);
    });

    test(
      'cancelled import cleans up partial PDF, extracted rows, and assets',
      () async {
        final bytes = outlineThreeChaptersFixture().build();
        final hash = sha256.convert(bytes).toString();
        final token = ImportCancellationToken();
        var cancelled = false;
        await expectLater(
          service.importBytes(
            bytes,
            sourceFileName: 'outline_three_chapters.pdf',
            cancelToken: token,
            onProgress: (progress) {
              if (!cancelled && progress.stage == 'Reading pages') {
                cancelled = true;
                token.cancel();
              }
            },
          ),
          throwsA(isA<ImportCancelledException>()),
        );
        expect(cancelled, isTrue);
        expect(await repository.getBook(hash), isNull);
        expect(await repository.getParagraphs(hash), isEmpty);
        expect(await repository.getChapters(hash), isEmpty);
        expect(await store.hasPdf(hash), isFalse);
        expect(
          store.blobs.keys.where((key) => key.contains(hash)),
          isEmpty,
          reason: 'no PDF, cover, or figure blobs for cancelled import',
        );
        expect(await repository.totalTtsCacheBytes(), 0);
      },
    );

    test('pre-cancelled token rejects before touching storage', () async {
      final bytes = outlineThreeChaptersFixture().build();
      final token = ImportCancellationToken()..cancel();
      await expectLater(
        service.importBytes(
          bytes,
          sourceFileName: 'outline_three_chapters.pdf',
          cancelToken: token,
        ),
        throwsA(isA<ImportCancelledException>()),
      );
      expect(store.blobs, isEmpty);
      expect(await repository.getAllBooks(includeDeleted: true), isEmpty);
    });

    test('non-PDF file names are rejected before storage', () async {
      await expectLater(
        service.importBytes(
          Uint8List.fromList([1, 2, 3]),
          sourceFileName: 'notes.txt',
        ),
        throwsA(isA<NotPdfFileException>()),
      );
      expect(store.blobs, isEmpty);
    });

    test('metadata-only cloud book attaches local PDF and keeps progress', () async {
      final bytes = outlineThreeChaptersFixture().build();
      final hash = sha256.convert(bytes).toString();
      await repository.applyRemoteBook(
        id: hash,
        title: 'Cloud Outline',
        author: 'Cloud Author',
        pageCount: 4,
        sourceFileName: 'outline.pdf',
        addedAt: DateTime.now().toUtc(),
      );
      await repository.saveReadingPosition(
        bookId: hash,
        chapterId: 'c0002',
        paragraphId: 'p000007',
        charOffset: 12,
        percent: 0.5,
        finished: false,
      );

      final result = await service.importBytes(
        bytes,
        sourceFileName: 'outline.pdf',
      );
      expect(result.duplicate, isFalse);
      expect(result.bookId, hash);
      final book = await repository.getBook(hash);
      expect(book!.localPdfPath, isNotNull);
      expect(await store.hasPdf(hash), isTrue);
      // Progress preserved exactly.
      final position = await repository.getReadingPosition(hash);
      expect(position, isNotNull);
      expect(position!.chapterId, 'c0002');
      expect(position.paragraphId, 'p000007');
      expect(position.charOffset, 12);
      expect(position.percent, 0.5);
      // Extraction rows now exist.
      expect((await repository.getParagraphs(hash)).length, greaterThan(20));
    });

    test('re-extraction on version mismatch remaps position instead of resetting', () async {
      final bytes = outlineThreeChaptersFixture().build();
      final imported = await service.importBytes(
        bytes,
        sourceFileName: 'outline_three_chapters.pdf',
      );
      final hash = imported.bookId;
      await repository.saveReadingPosition(
        bookId: hash,
        chapterId: 'c0002',
        paragraphId: 'p000010',
        charOffset: 6,
        percent: 0.4,
        finished: false,
      );
      // Simulate an older stored extraction version.
      await (db.update(db.books)..where((t) => t.id.equals(hash))).write(
        const BooksCompanion(extractionVersion: Value(0)),
      );

      final reconciled = await service.reconcileExtractionIfNeeded(hash);
      expect(reconciled, isTrue);
      final book = await repository.getBook(hash);
      expect(book!.extractionVersion, kExtractionVersion);
      final position = await repository.getReadingPosition(hash);
      expect(position, isNotNull);
      expect(position!.paragraphId, 'p000010');
      expect(position.chapterId, 'c0002');
      expect(position.charOffset, 6);
      expect(position.percent, 0.4);
      expect(position.finished, isFalse);
    });
  });

  test('IoBookStore streams file hashing, copies atomically, and keeps duplicate', () async {
    final dir = await Directory(
      p.join(_tempRoot.path, 'io_store'),
    ).create(recursive: true);
    final store = IoBookStore(dir.path);
    await store.ensureBaseDirectories();
    final db = AppDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    final repository = BookRepository(db: db, store: store);
    final service = ImportService(
      repository: repository,
      store: store,
      extractor: PdfExtractor(renderCovers: false),
    );

    final sourcePath = await _writeFixture(
      outlineThreeChaptersFixture(),
      'io_outline.pdf',
    );
    final bytes = await File(sourcePath).readAsBytes();
    final expectedHash = sha256.convert(bytes).toString();
    var progressUpdates = 0;
    final progress = await store.hashPdfSource(
      PickedPdfFile(name: 'io_outline.pdf', path: sourcePath),
      onProgress: (processed, total) {
        progressUpdates++;
        expect(total, bytes.length);
      },
    );
    expect(progress, expectedHash);
    expect(progressUpdates, greaterThan(0));

    final result = await service.importPath(
      sourcePath,
      sourceFileName: 'io_outline.pdf',
    );
    expect(result.bookId, expectedHash);
    final storedPath = store.pdfPathFor(expectedHash);
    expect(File(storedPath).existsSync(), isTrue);
    expect(await store.hasPdf(expectedHash), isTrue);
    expect(File(sourcePath).existsSync(), isTrue);
    // No temporary copy left behind on duplicate import.
    final duplicate = await service.importPath(
      sourcePath,
      sourceFileName: 'io_outline.pdf',
    );
    expect(duplicate.duplicate, isTrue);
    final leftovers = Directory(store.booksDirectory)
        .listSync()
        .where((e) => e.path.endsWith('.tmp'))
        .toList();
    expect(leftovers, isEmpty);
    // Cover/TTS blobs round-trip through IO store.
    final coverKey = await store.storeCoverBytes(
      Uint8List.fromList([0xFF, 0xD8, 0xFF, 0xD9]),
      expectedHash,
    );
    expect(coverKey, store.coverPathFor(expectedHash));
    expect(await store.readCoverBytes(expectedHash), [0xFF, 0xD8, 0xFF, 0xD9]);
    final ttsRel = await store.storeTtsAudioBytes(
      'openrouter',
      'cache1',
      Uint8List.fromList([1, 2, 3, 4]),
    );
    expect(ttsRel, 'tts/openrouter/cache1.mp3');
    expect(await store.readTtsAudioBytes(ttsRel), [1, 2, 3, 4]);
    final alignRel = await store.storeTtsAlignmentBytes(
      'openrouter',
      'cache1',
      Uint8List.fromList('{"ok":true}'.codeUnits),
    );
    expect(await store.readTtsAlignmentJson(alignRel), '{"ok":true}');
    await store.deleteProviderTtsCache('openrouter');
    expect(await store.readTtsAudioBytes(ttsRel), isNull);
    await store.deletePdf(expectedHash);
    expect(await store.hasPdf(expectedHash), isFalse);
  });

  test('WebBookStore persists blobs through IndexedDB key layout', () async {
    final store = WebBookStore(factory: newIdbFactoryMemory());
    await store.ensureBaseDirectories();
    final pdf = Uint8List.fromList(List.generate(64, (i) => i));
    final key = await store.storePdfBytes(pdf, 'abc123');
    expect(key, 'books/abc123.pdf');
    expect(store.pdfPathFor('abc123'), 'books/abc123.pdf');
    expect(await store.hasPdf('abc123'), isTrue);
    expect(await store.readPdfBytes('abc123'), pdf);
    final source = await store.resolvePdfSource('abc123', name: 'book.pdf');
    expect(source.bytes, pdf);
    expect(source.path, isNull);

    final coverKey = await store.storeCoverBytes(
      Uint8List.fromList([9, 8, 7]),
      'abc123',
    );
    expect(coverKey, 'covers/abc123.jpg');
    expect(await store.readCoverBytes('abc123'), [9, 8, 7]);

    final audio = await store.storeTtsAudioBytes(
      'elevenlabs',
      'k1',
      Uint8List.fromList([5, 5, 5]),
    );
    final alignment = await store.storeTtsAlignmentBytes(
      'elevenlabs',
      'k1',
      Uint8List.fromList('{"chars":[]}'.codeUnits),
    );
    expect(audio, 'tts/elevenlabs/k1.mp3');
    expect(await store.readTtsAudioBytes(audio), [5, 5, 5]);
    expect(await store.readTtsAlignmentJson(alignment), '{"chars":[]}');

    await store.clearAllTtsFiles();
    expect(await store.readTtsAudioBytes(audio), isNull);
    expect(await store.readTtsAlignmentJson(alignment), isNull);
    expect(await store.hasPdf('abc123'), isTrue);

    await store.deleteCover('abc123');
    expect(await store.readCoverBytes('abc123'), isNull);
    await store.deletePdf('abc123');
    expect(await store.hasPdf('abc123'), isFalse);
  });

  group('remapPosition', () {
    test('picks nearest paragraph text on the same source page and clamps offset', () {
      final remap = remapPosition(
        oldParagraphText: 'The quick brown fox jumps over the lazy dog.',
        oldSourcePage: 2,
        oldCharOffset: 500,
        newParagraphs: const [
          PositionParagraph(
            id: 'p1',
            chapterId: 'c1',
            text: 'A completely different paragraph about something else.',
            sourcePage: 2,
          ),
          PositionParagraph(
            id: 'p2',
            chapterId: 'c1',
            text: 'The quick brown fox jumps over the lazy dog.',
            sourcePage: 2,
          ),
        ],
      );
      expect(remap.paragraphId, 'p2');
      expect(remap.chapterId, 'c1');
      expect(remap.charOffset, 44);
    });

    test('falls back to all pages when the source page has no candidates', () {
      final remap = remapPosition(
        oldParagraphText: 'Chapter Two heading',
        oldSourcePage: 99,
        oldCharOffset: 3,
        newParagraphs: const [
          PositionParagraph(
            id: 'p1',
            chapterId: 'c1',
            text: 'Other text entirely here.',
            sourcePage: 1,
          ),
          PositionParagraph(
            id: 'p2',
            chapterId: 'c2',
            text: 'Chapter Two heading',
            sourcePage: 3,
          ),
        ],
      );
      expect(remap.paragraphId, 'p2');
      expect(remap.chapterId, 'c2');
      expect(remap.charOffset, 3);
    });
  });
}
