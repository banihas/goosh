import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/data/pdf_source.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/extraction/pdf_extractor.dart';
import 'package:pagevoice/features/import/file_picker_service.dart';
import 'package:pagevoice/features/library/book_tile.dart';
import 'package:pagevoice/features/library/library_prefs.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';

import 'support/test_harness.dart';

class _FakeRecoverExtractor extends PdfExtractor {
  _FakeRecoverExtractor(this.result) : super(renderCovers: false);

  final ExtractionResult result;

  @override
  Future<ExtractionResult> extractSource(
    PickedPdfFile source, {
    required String sourceFileName,
    void Function(ExtractionProgress progress)? onProgress,
  }) async {
    return result;
  }
}

class _FakeCoverPicker implements CoverImagePicker {
  _FakeCoverPicker(this.bytes);

  final Uint8List bytes;

  @override
  Future<Uint8List?> pickImage() async => bytes;
}

Uint8List _sampleJpeg() {
  final image = img.Image(width: 40, height: 60);
  img.fill(image, color: img.ColorRgb8(180, 60, 30));
  return Uint8List.fromList(img.encodeJpg(image));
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

  Future<void> seedLibrary() async {
    final reading = simpleBook(
      title: 'Zeta Reading',
      author: 'Maya Author',
      chaptersToParagraphs: {
        'Chapter One': [longParagraph('Alpha', lines: 4)],
      },
    );
    await seedSimpleBook(harness, hash: 'book-reading', book: reading);
    final paragraphs = await harness.repository.getParagraphs('book-reading');
    await harness.repository.saveReadingPosition(
      bookId: 'book-reading',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      charOffset: 0,
      percent: 0.42,
      finished: false,
    );
    final finished = simpleBook(
      title: 'Alpha Finished',
      author: 'Zed Writer',
      chaptersToParagraphs: {
        'Ending': [longParagraph('Omega', lines: 3)],
      },
    );
    await seedSimpleBook(harness, hash: 'book-finished', book: finished);
    final finishedParagraphs = await harness.repository.getParagraphs(
      'book-finished',
    );
    await harness.repository.saveReadingPosition(
      bookId: 'book-finished',
      chapterId: 'c0001',
      paragraphId: finishedParagraphs.last.id,
      charOffset: 0,
      percent: 1,
      finished: true,
    );
    await seedBook(
      harness,
      hash: 'book-cloud',
      title: 'Middle Cloud',
      author: 'Cloud Author',
      chapters: const [],
      paragraphs: const [],
      metadataOnly: true,
    );
  }

  test('library prefs filter and sort search over title and author', () async {
    await seedLibrary();
    final entries = await harness.repository.watchLibrary().first;
    expect(entries, hasLength(3));

    final cloud = filterAndSortLibrary(
      entries,
      prefs: LibraryPrefs.defaults,
      query: 'CLOUD',
    );
    expect(cloud.map((e) => e.book.title), ['Middle Cloud']);

    final byAuthor = filterAndSortLibrary(
      entries,
      prefs: const LibraryPrefs(sort: LibrarySort.author),
      query: 'maya',
    );
    expect(byAuthor.map((e) => e.book.title), ['Zeta Reading']);

    final finished = filterAndSortLibrary(
      entries,
      prefs: const LibraryPrefs(filter: LibraryFilter.finished),
    );
    expect(finished.map((e) => e.book.title), ['Alpha Finished']);

    final reading = filterAndSortLibrary(
      entries,
      prefs: const LibraryPrefs(filter: LibraryFilter.reading),
    );
    expect(reading.map((e) => e.book.title), ['Zeta Reading']);

    final byTitle = filterAndSortLibrary(
      entries,
      prefs: const LibraryPrefs(sort: LibrarySort.title),
    );
    expect(byTitle.map((e) => e.book.title), [
      'Alpha Finished',
      'Middle Cloud',
      'Zeta Reading',
    ]);

    final unfinishedFirst = filterAndSortLibrary(
      entries,
      prefs: const LibraryPrefs(sort: LibrarySort.unfinished),
    );
    expect(unfinishedFirst.last.book.title, 'Alpha Finished');

    // Preferences round-trip and persist device-locally.
    const prefs = LibraryPrefs(
      sort: LibrarySort.title,
      filter: LibraryFilter.reading,
    );
    await harness.repository.saveLibraryPrefs(prefs);
    expect(await harness.repository.getLibraryPrefs(), prefs);
    final row = await harness.repository.getSettings();
    expect(row.libraryJson, contains('"sort":"title"'));
    expect(row.libraryJson, contains('"filter":"reading"'));
  });

  test('metadata edits survive extraction reconcile after version bumps',
      () async {
    final result = simpleBook(
      title: 'Extracted Title',
      author: 'Extracted Author',
      chaptersToParagraphs: {
        'Chapter One': [longParagraph('Alpha', lines: 3)],
      },
    );
    final localHarness = await TestHarness.create(
      extractor: _FakeRecoverExtractor(result),
    );
    addTearDown(localHarness.dispose);
    const hash = 'reconcile-meta';
    await localHarness.store.storePdfBytes(
      Uint8List.fromList(const [1, 2, 3]),
      hash,
    );
    await localHarness.repository.persistExtraction(
      hash: hash,
      result: result,
      sourceFileName: 'meta.pdf',
      localPdfPath: localHarness.store.pdfPathFor(hash),
      extractionVersion: 3,
    );
    await localHarness.repository.updateBookMetadata(
      bookId: hash,
      title: 'Reader Edited Title',
      author: 'Reader Edited Author',
    );
    final container = ProviderContainer(overrides: localHarness.overrides());
    addTearDown(container.dispose);
    container.listen(readerControllerProvider(hash), (_, _) {});
    for (var i = 0; i < 300; i++) {
      if (container.read(readerControllerProvider(hash)).ready) break;
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    final state = container.read(readerControllerProvider(hash));
    expect(state.ready, isTrue);
    expect(state.book!.title, 'Reader Edited Title');
    expect(state.book!.author, 'Reader Edited Author');
    final stored = await localHarness.repository.getBook(hash);
    expect(stored!.title, 'Reader Edited Title');
    expect(stored.author, 'Reader Edited Author');
    expect(stored.extractionVersion, kExtractionVersion);
    expect(stored.dirty, isTrue);
  });

  test('metadata edit updates synced fields and validates title', () async {
    await seedLibrary();
    await expectLater(
      harness.repository.updateBookMetadata(
        bookId: 'book-reading',
        title: '   ',
        author: 'Anyone',
      ),
      throwsArgumentError,
    );
    var mutations = 0;
    final sub = harness.repository.mutations.listen((_) => mutations++);
    addTearDown(sub.cancel);
    await harness.repository.updateBookMetadata(
      bookId: 'book-reading',
      title: '  Renamed Book  ',
      author: '  New Author ',
    );
    final book = await harness.repository.getBook('book-reading');
    expect(book!.title, 'Renamed Book');
    expect(book.author, 'New Author');
    expect(book.dirty, isTrue);
    expect(mutations, greaterThan(0));
  });

  test(
    'book removal and delete undo restore content, progress and sync state',
    () async {
      await seedLibrary();
      final paragraphs = await harness.repository.getParagraphs('book-reading');
      final highlight = await harness.repository.addHighlight(
        bookId: 'book-reading',
        chapterId: 'c0001',
        paragraphId: paragraphs[1].id,
        startOffset: 0,
        endOffset: 5,
      );
      final bookmark = await harness.repository.addBookmark(
        bookId: 'book-reading',
        chapterId: 'c0001',
        paragraphId: paragraphs[1].id,
        charOffset: 3,
      );
      final note = await harness.repository.addNote(
        bookId: 'book-reading',
        chapterId: 'c0001',
        paragraphId: paragraphs[1].id,
        startOffset: 0,
        endOffset: 5,
        content: 'Remember this',
      );
      await harness.repository.saveListeningPosition(
        bookId: 'book-reading',
        chapterId: 'c0001',
        paragraphId: paragraphs[1].id,
        charOffset: 2,
        percent: 0.4,
      );

      // Local removal restores PDF/content; progress and annotations are kept.
      final localUndo = await harness.repository.removeLocalBookData(
        'book-reading',
      );
      expect(localUndo, isNotNull);
      expect(await harness.store.hasPdf('book-reading'), isFalse);
      expect(await harness.repository.getParagraphs('book-reading'), isEmpty);
      await harness.repository.undoBookDeletion(localUndo!);
      expect(await harness.store.hasPdf('book-reading'), isTrue);
      expect(
        (await harness.repository.getParagraphs('book-reading')).length,
        paragraphs.length,
      );
      expect(
        (await harness.repository.getBook('book-reading'))!.localPdfPath,
        isNotNull,
      );

      // Delete everywhere tombstones everything; undo restores all records.
      final deleteUndo = await harness.repository.deleteEverywhere(
        'book-reading',
      );
      expect(deleteUndo, isNotNull);
      final tombstone = await harness.repository.getBook('book-reading');
      expect(tombstone!.deletedAt, isNotNull);
      expect(
        await harness.repository.getReadingPosition('book-reading'),
        isNull,
      );
      expect(await harness.repository.getBookmarks('book-reading'), isEmpty);
      expect(await harness.repository.getNotes('book-reading'), isEmpty);
      expect(await harness.repository.getHighlight(highlight.id), isNull);

      await harness.repository.undoBookDeletion(deleteUndo!);
      final restored = await harness.repository.getBook('book-reading');
      expect(restored!.deletedAt, isNull);
      expect(restored.dirty, isTrue);
      expect(restored.localPdfPath, isNotNull);
      expect(await harness.store.hasPdf('book-reading'), isTrue);
      expect(
        (await harness.repository.getParagraphs('book-reading')).length,
        paragraphs.length,
      );
      final restoredPosition = await harness.repository.getReadingPosition(
        'book-reading',
      );
      expect(restoredPosition, isNotNull);
      expect(restoredPosition!.percent, 0.42);
      expect(restoredPosition.dirty, isTrue);
      final restoredHighlight = await harness.repository.getHighlight(
        highlight.id,
      );
      expect(restoredHighlight!.deletedAt, isNull);
      expect(restoredHighlight.dirty, isTrue);
      expect(
        (await harness.repository.getBookmarks('book-reading')).single.id,
        bookmark.id,
      );
      expect(
        (await harness.repository.getNotes('book-reading')).single.id,
        note.id,
      );
      expect(
        (await harness.repository.getListeningPosition('book-reading'))!
            .percent,
        0.4,
      );
    },
  );

  testWidgets(
    'library search, sort, filter, empty state, metadata edit, cover and undo',
    (tester) async {
      await seedLibrary();
      final jpeg = _sampleJpeg();
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/library',
        size: const Size(1360, 900),
        platform: TargetPlatform.macOS,
        extraOverrides: [
          coverImagePickerProvider.overrideWithValue(_FakeCoverPicker(jpeg)),
        ],
      );
      expect(find.text('3 books'), findsOneWidget);
      List<String> gridTitles() => tester
          .widgetList<BookTile>(find.byType(BookTile))
          .map((tile) => tile.entry.book.title)
          .toList();

      // Search by author (case-insensitive) and clear.
      await tester.enterText(
        find.byKey(const Key('library-search-field')),
        'MAYA',
      );
      await tester.pumpAndSettle();
      expect(gridTitles(), ['Zeta Reading']);
      expect(find.text('1 of 3 books'), findsOneWidget);
      await tester.tap(find.byKey(const Key('library-search-clear')));
      await tester.pumpAndSettle();
      expect(gridTitles(), hasLength(3));

      // Status filter + no-match empty state with clear action.
      await tester.tap(find.byKey(const Key('segment-completed')));
      await tester.pumpAndSettle();
      expect(gridTitles(), ['Alpha Finished']);
      await tester.enterText(
        find.byKey(const Key('library-search-field')),
        'no-such-book',
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('library-no-match')), findsOneWidget);
      expect(find.textContaining('No books match'), findsOneWidget);
      await tester.tap(find.byKey(const Key('library-clear-filters')));
      await tester.pumpAndSettle();
      expect(gridTitles(), hasLength(3));

      // Sort by title and persist preference.
      await tester.tap(find.byKey(const Key('library-sort-dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Title A-Z').last);
      await tester.pumpAndSettle();
      expect(gridTitles(), ['Alpha Finished', 'Middle Cloud', 'Zeta Reading']);
      final prefsRow = await harness.repository.getSettings();
      expect(prefsRow.libraryJson, contains('"sort":"title"'));

      // Metadata edit validation and persistence.
      final readingTile = find.ancestor(
        of: find.text('Zeta Reading').first,
        matching: find.byType(BookTile),
      );
      await tester.tap(
        find.descendant(
          of: readingTile,
          matching: find.byKey(const Key('book-actions-book-reading')),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Edit details'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('metadata-title-field')),
        '  ',
      );
      await tester.tap(find.byKey(const Key('metadata-save')));
      await tester.pumpAndSettle();
      expect(find.text('Title is required.'), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('metadata-title-field')),
        'Edited Reading',
      );
      await tester.enterText(
        find.byKey(const Key('metadata-author-field')),
        'Edited Author',
      );
      await tester.tap(find.byKey(const Key('metadata-save')));
      await tester.pumpAndSettle();
      final edited = await harness.repository.getBook('book-reading');
      expect(edited!.title, 'Edited Reading');
      expect(edited.author, 'Edited Author');
      expect(edited.dirty, isTrue);
      expect(find.text('Edited Reading'), findsWidgets);
      expect(find.text('Edited Author'), findsWidgets);

      // Cover replacement stores a bounded local JPEG and can be removed.
      final editedTile = find.ancestor(
        of: find.text('Edited Reading').first,
        matching: find.byType(BookTile),
      );
      await tester.tap(
        find.descendant(
          of: editedTile,
          matching: find.byKey(const Key('book-actions-book-reading')),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Change cover'));
      await tester.pumpAndSettle();
      expect(await harness.store.hasCover('book-reading'), isTrue);
      expect(
        (await harness.repository.getBook('book-reading'))!.coverPath,
        isNotNull,
      );
      await tester.tap(
        find.descendant(
          of: editedTile,
          matching: find.byKey(const Key('book-actions-book-reading')),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Remove cover'));
      await tester.pumpAndSettle();
      expect(await harness.store.hasCover('book-reading'), isFalse);
      expect(
        (await harness.repository.getBook('book-reading'))!.coverPath,
        isNull,
      );

      // Undo delete everywhere restores the record in the UI and database.
      await tester.tap(
        find.descendant(
          of: editedTile,
          matching: find.byKey(const Key('book-actions-book-reading')),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Delete everywhere'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Delete everywhere'));
      await tester.pumpAndSettle();
      expect(
        (await harness.repository.getBook('book-reading'))!.deletedAt,
        isNotNull,
      );
      expect(find.text('Edited Reading'), findsNothing);
      await tester.tap(find.text('Undo'));
      await tester.pumpAndSettle();
      expect(
        (await harness.repository.getBook('book-reading'))!.deletedAt,
        isNull,
      );
      expect(find.text('Edited Reading'), findsWidgets);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('home shelf reflects shared search and filter controls', (
    tester,
  ) async {
    await seedLibrary();
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1280, 860),
      platform: TargetPlatform.macOS,
    );
    await tester.enterText(
      find.byKey(const Key('library-search-field')),
      'cloud',
    );
    await tester.pumpAndSettle();
    expect(find.text('Results'), findsOneWidget);
    expect(find.text('Middle Cloud'), findsWidgets);
    expect(find.text('Zeta Reading'), findsNothing);
    await tester.tap(find.byKey(const Key('segment-completed')));
    await tester.pumpAndSettle();
    // Combined query + filter yields no match on the shelf.
    expect(find.byKey(const Key('library-no-match')), findsOneWidget);
    await tester.tap(find.byKey(const Key('library-clear-filters')));
    await tester.pumpAndSettle();
    expect(find.text('Recent'), findsOneWidget);
    expect(find.text('Zeta Reading'), findsWidgets);
    await unmountPageVoiceApp(tester);
  });
}
