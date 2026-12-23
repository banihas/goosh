import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/backup/backup_service.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/reader/annotation_export.dart';
import 'package:pagevoice/features/reader/annotation_export_service.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/test_harness.dart';

void main() {
  late TestHarness harness;
  setUp(() async {
    harness = await TestHarness.create();
  });
  tearDown(() async {
    await harness.dispose();
  });

  Future<ExtractionResult> seed(
    String hash, {
    String title = 'Book One',
    bool localPdf = true,
  }) async {
    final book = simpleBook(
      title: title,
      chaptersToParagraphs: {
        'Chapter One': ['First sentence here. Second sentence follows.'],
      },
    );
    if (!localPdf) {
      await seedSimpleBook(
        harness,
        hash: hash,
        book: book,
        metadataOnly: true,
      );
    } else {
      await seedBook(
        harness,
        hash: hash,
        title: book.title,
        author: book.author,
        chapters: book.chapters,
        paragraphs: book.paragraphs,
        tocEntries: book.tocEntries,
      );
    }
    return book;
  }

  test('collections CRUD, membership, rename, delete and orphan cleanup', () async {
    await seed('book-1');
    await seed('book-2');
    final repo = harness.repository;
    final c1 = await repo.createCollection(' Research ');
    final c2 = await repo.createCollection('To reread');
    expect(c1.name, 'Research');
    await expectLater(
      repo.createCollection('research'),
      throwsArgumentError,
    );
    await expectLater(
      repo.renameCollection(c2.id, 'RESEARCH'),
      throwsArgumentError,
    );
    await repo.renameCollection(c2.id, 'Later');

    await repo.addBookToCollection(c1.id, 'book-1');
    await repo.addBookToCollection(c1.id, 'book-1');
    await repo.addBookToCollection(c1.id, 'book-2');
    await repo.addBookToCollection('missing-collection', 'book-1');
    expect(await repo.getCollectionBookIds(c1.id), {'book-1', 'book-2'});

    await repo.removeBookFromCollection(c1.id, 'book-2');
    expect(await repo.getCollectionBookIds(c1.id), {'book-1'});

    await repo.deleteCollection(c1.id);
    expect(await repo.getCollections(), hasLength(1));
    expect(await repo.getCollectionBookIds(c1.id), isEmpty);

    await repo.addBookToCollection(c2.id, 'book-1');
    final undo = await repo.deleteEverywhere('book-1');
    expect(undo, isNotNull);
    expect(await repo.getCollectionBookIds(c2.id), isEmpty);
    await repo.undoBookDeletion(undo!);
    expect(await repo.getCollectionBookIds(c2.id), {'book-1'});
  });

  test('reading queue ordering, duplicates, deletion and undo', () async {
    await seed('b1', title: 'Alpha');
    await seed('b2', title: 'Beta');
    await seed('b3', title: 'Gamma');
    final repo = harness.repository;
    await repo.addToReadingQueue('b1');
    await repo.addToReadingQueue('b1');
    await repo.addToReadingQueue('b2');
    await repo.addToReadingQueue('b3');
    expect(await repo.getReadingQueueBookIds(), ['b1', 'b2', 'b3']);

    await repo.moveReadingQueueItem('b3', -1);
    expect(await repo.getReadingQueueBookIds(), ['b1', 'b3', 'b2']);
    await repo.moveReadingQueueItem('b1', 1);
    expect(await repo.getReadingQueueBookIds(), ['b3', 'b1', 'b2']);
    await repo.reorderReadingQueue(['b2', 'b3']);
    expect(await repo.getReadingQueueBookIds(), ['b2', 'b3', 'b1']);

    await repo.removeFromReadingQueue('b3');
    expect(await repo.getReadingQueueBookIds(), ['b2', 'b1']);
    expect(
      (await repo.getReadingQueue()).map((r) => r.position).toList(),
      [0, 1],
    );

    final undo = await repo.deleteEverywhere('b2');
    expect(await repo.getReadingQueueBookIds(), ['b1']);
    await repo.undoBookDeletion(undo!);
    expect(await repo.getReadingQueueBookIds(), ['b2', 'b1']);

    await repo.addToReadingQueue('missing');
    expect(await repo.getReadingQueueBookIds(), ['b2', 'b1']);
  });

  test('image highlights persist, normalize, restore and export', () async {
    await seed('img-book', title: 'Image Book');
    final repo = harness.repository;
    final figure = await repo.addImageHighlight(
      bookId: 'img-book',
      targetKind: 'figure',
      figureId: 'f1',
      pageNumber: 2,
      left: 0,
      top: 0,
      width: 1,
      height: 1,
      note: 'Key diagram',
    );
    final page = await repo.addImageHighlight(
      bookId: 'img-book',
      targetKind: 'page',
      pageNumber: 3,
      left: 0.7,
      top: 0.6,
      width: 0.5,
      height: 0.5,
    );
    expect(page.left + page.width, closeTo(1.0, 1e-9));
    expect(page.top + page.height, closeTo(1.0, 1e-9));
    await expectLater(
      repo.addImageHighlight(
        bookId: 'img-book',
        targetKind: 'page',
        width: 0,
        height: 0.2,
      ),
      throwsArgumentError,
    );

    final updated = await repo.updateImageHighlightNote(page.id, ' Later note ');
    expect(updated!.note, 'Later note');

    await repo.deleteImageHighlight(figure.id);
    expect(await repo.getImageHighlights('img-book'), hasLength(1));
    await repo.restoreImageHighlight(figure);
    expect(await repo.getImageHighlights('img-book'), hasLength(2));

    final data = await loadAnnotationExportData(
      repository: repo,
      bookId: 'img-book',
      now: DateTime.utc(2026, 12, 20),
    );
    expect(data.imageHighlights, hasLength(2));
    final markdown = buildAnnotationMarkdown(data);
    expect(markdown, contains('## Image highlights'));
    expect(markdown, contains('Key diagram'));
    expect(markdown, contains('Page 3'));
    final plain = buildAnnotationPlainText(data);
    expect(plain, contains('IMAGE HIGHLIGHTS'));
    expect(plain, contains('Key diagram'));
    final html = buildAnnotationHtml(data);
    expect(html, contains('Image highlights'));
    expect(html, isNot(contains('<script')));
    final json = jsonDecode(buildAnnotationJson(data)) as Map<String, dynamic>;
    expect(json['imageHighlights'], hasLength(2));
  });

  test('backup excludes PDFs, paths, sync binding and credentials; restore merges', () async {
    await seed('backup-book', title: 'Backup Book');
    final repo = harness.repository;
    await harness.store.storeCoverBytes(
      Uint8List.fromList([0xFF, 0xD8, 0xFF]),
      'backup-book',
    );
    await repo.setBookCoverPath(
      'backup-book',
      harness.store.coverPathFor('backup-book'),
    );
    final paragraphs = await repo.getParagraphs('backup-book');
    await repo.saveReadingPosition(
      bookId: 'backup-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      charOffset: 4,
      percent: 0.5,
      finished: false,
    );
    await repo.saveListeningPosition(
      bookId: 'backup-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      charOffset: 8,
      percent: 0.6,
    );
    final highlight = await repo.addHighlight(
      bookId: 'backup-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      startOffset: 0,
      endOffset: 5,
    );
    await repo.addBookmark(
      bookId: 'backup-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      charOffset: 2,
    );
    await repo.addNote(
      bookId: 'backup-book',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      startOffset: 0,
      endOffset: 5,
      content: 'My note',
    );
    await repo.addImageHighlight(
      bookId: 'backup-book',
      targetKind: 'page',
      pageNumber: 1,
      left: 0.1,
      top: 0.1,
      width: 0.4,
      height: 0.4,
      note: 'Page note',
    );
    final collection = await repo.createCollection('Favourites');
    await repo.addBookToCollection(collection.id, 'backup-book');
    await repo.addToReadingQueue('backup-book');
    await repo.saveReaderSettingsJson(
      const ReaderSettings().copyWith(theme: ReaderThemeKind.rosePineDawn).encode(),
    );
    await repo.saveTtsSettingsJson(
      '{"providerId":"openrouter","modelId":"m","voiceId":"v","speed":1.25,'
      '"apiKey":"sk-should-not-leave"}',
    );
    await repo.bindSyncUser('user-1', email: 'private@example.com');

    final json = await exportBackupJson(
      repo,
      now: DateTime.utc(2026, 12, 20, 12),
    );
    final decoded = jsonDecode(json) as Map<String, dynamic>;
    expect(decoded['format'], kBackupFormat);
    expect(decoded['version'], kBackupVersion);
    expect(json, isNot(contains('localPdfPath')));
    expect(json, isNot(contains('coverPath')));
    expect(json, isNot(contains('sk-should-not-leave')));
    expect(json, isNot(contains('apiKey')));
    expect(json, isNot(contains('private@example.com')));
    expect(json, isNot(contains('user-1')));
    final dataSection = decoded['data'] as Map<String, dynamic>;
    expect(dataSection['books'], hasLength(1));
    expect(dataSection['highlights'], hasLength(1));
    expect(dataSection['notes'], hasLength(1));
    expect(dataSection['bookmarks'], hasLength(1));
    expect(dataSection['imageHighlights'], hasLength(1));
    expect(dataSection['collections'], hasLength(1));
    expect(dataSection['readingQueue'], hasLength(1));

    final parsed = parseBackupJson(json);
    expect(parsed.isValid, isTrue, reason: parsed.errors.join(', '));
    final backup = parsed.data!;
    expect(backup.ttsJson, isNot(contains('sk-should-not-leave')));
    expect(backup.ttsJson, contains('openrouter'));

    await harness.repository.removeAllLocalData();
    await seed('local-only', title: 'Local Only');
    final restored = await restoreBackup(harness.repository, backup);
    expect(restored.booksAdded, 1);
    expect(restored.booksUpdated, 0);
    final restoredBook = await repo.getBook('backup-book');
    expect(restoredBook!.title, 'Backup Book');
    expect(restoredBook.localPdfPath, isNull);
    expect(await repo.getBook('local-only'), isNotNull);
    expect(await repo.getReadingPosition('backup-book'), isNotNull);
    expect(await repo.getListeningPosition('backup-book'), isNotNull);
    expect(await repo.getHighlight(highlight.id), isNotNull);
    expect(await repo.getBookmarks('backup-book'), hasLength(1));
    expect(await repo.getNotes('backup-book'), hasLength(1));
    expect(await repo.getImageHighlights('backup-book'), hasLength(1));
    expect(await repo.getCollections(), hasLength(1));
    expect(await repo.getCollectionBookIds(collection.id), {'backup-book'});
    expect(await repo.getReadingQueueBookIds(), ['backup-book']);
    final settings = await repo.getSettings();
    expect(
      ReaderSettings.decode(settings.readerJson).theme,
      ReaderThemeKind.rosePineDawn,
    );
    expect(settings.ttsJson, isNot(contains('sk-should-not-leave')));
  });

  test('invalid backups are rejected with actionable errors', () {
    expect(parseBackupJson('not json').isValid, isFalse);
    expect(
      parseBackupJson(
        jsonEncode({'format': 'other', 'version': 1}),
      ).errors.single,
      contains('not a Goosh backup'),
    );
    final newer = parseBackupJson(
      jsonEncode({'format': kBackupFormat, 'version': 99, 'data': {}}),
    );
    expect(newer.isValid, isFalse);
    expect(newer.errors.single, contains('version 99'));
    final badData = parseBackupJson(
      jsonEncode({
        'format': kBackupFormat,
        'version': 1,
        'data': {
          'books': [
            {'id': '', 'title': 5},
          ],
          'readingPositions': [
            {'bookId': 'b', 'percent': 2},
          ],
          'settings': {'ttsJson': 'not json'},
        },
      }),
    );
    expect(badData.isValid, isFalse);
    expect(badData.errors, isNotEmpty);
  });

  test('storage summary, cache clears and remove-all-local-data', () async {
    await seed('storage-book', title: 'Storage Book');
    final repo = harness.repository;
    await harness.store.storeCoverBytes(Uint8List(120), 'storage-book');
    await harness.store.storeTtsAudioBytes('openrouter', 'key', Uint8List(2048));
    await repo.putTtsCacheEntry(
      cacheKey: 'key',
      bookId: 'storage-book',
      providerId: 'openrouter',
      modelId: 'm',
      voiceId: 'v',
      relativeAudioPath: harness.store.relativeTtsAudioPath(
        'openrouter',
        'key',
      ),
      bytes: 2048,
    );
    await repo.storePageThumbnail(Uint8List(512), 'storage-book', 1);
    await repo.createCollection('Keep');
    await repo.addToReadingQueue('storage-book');
    await repo.bindSyncUser('u1', email: 'a@b.com');

    final summary = await repo.getStorageSummary();
    expect(summary.booksCount, 1);
    expect(summary.localBooksCount, 1);
    expect(summary.ttsEntries, 1);
    expect(summary.ttsBytes, 2048);
    expect(summary.thumbnailsBytes, 512);
    expect(summary.booksBytes, greaterThan(0));
    expect(summary.totalBytes, greaterThanOrEqualTo(2048 + 512));

    await repo.clearPageThumbnails();
    expect((await repo.getStorageSummary()).thumbnailsBytes, 0);
    await repo.clearNarrationCache();
    final afterCache = await repo.getStorageSummary();
    expect(afterCache.ttsBytes, 0);
    expect(afterCache.ttsEntries, 0);
    expect(await repo.getBook('storage-book'), isNotNull);

    await repo.removeAllLocalData();
    expect(await repo.getAllBooks(includeDeleted: true), isEmpty);
    expect(await repo.getCollections(), isEmpty);
    expect(await repo.getReadingQueueBookIds(), isEmpty);
    expect(await repo.getImageHighlights('storage-book'), isEmpty);
    expect(harness.store.blobs, isEmpty);
    final syncState = await repo.getSyncState();
    expect(syncState.userId, isNull);
    expect(syncState.boundEmail, isNull);
    expect(await repo.hasSamplePdfSeeded(), isFalse);
  });
}
