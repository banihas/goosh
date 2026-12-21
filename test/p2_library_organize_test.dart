import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/test_harness.dart';

Future<void> _tapVisible(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  await tester.tap(finder);
  await tester.pumpAndSettle();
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
    await seedSimpleBook(
      harness,
      hash: 'org-b1',
      book: simpleBook(
        title: 'Alpha Book',
        author: 'Ada Author',
        chaptersToParagraphs: {
          'One': [longParagraph('Alpha', lines: 3)],
        },
      ),
    );
    await seedSimpleBook(
      harness,
      hash: 'org-b2',
      book: simpleBook(
        title: 'Beta Book',
        author: 'Grace Writer',
        chaptersToParagraphs: {
          'One': [longParagraph('Beta', lines: 3)],
        },
      ),
    );
    await seedSimpleBook(
      harness,
      hash: 'org-b3',
      book: simpleBook(
        title: 'Gamma Book',
        author: 'Linus Reader',
        chaptersToParagraphs: {
          'One': [longParagraph('Gamma', lines: 3)],
        },
      ),
    );
    final paragraphs = await harness.repository.getParagraphs('org-b3');
    await harness.repository.saveReadingPosition(
      bookId: 'org-b3',
      chapterId: 'c0001',
      paragraphId: paragraphs[1].id,
      charOffset: 0,
      percent: 1,
      finished: true,
    );
  }

  testWidgets(
    'collections create/rename/add/filter/delete and membership badges',
    (tester) async {
      await seedLibrary();
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/library',
        size: const Size(1280, 900),
        platform: TargetPlatform.macOS,
      );
      expect(find.text('3 books'), findsOneWidget);
      await _tapVisible(
        tester,
        find.byKey(const Key('library-collections-button')),
      );
      expect(find.text('Collections'), findsWidgets);
      expect(find.byKey(const Key('collections-empty')), findsOneWidget);

      await tester.enterText(
        find.byKey(const Key('collection-name-field')),
        'Research',
      );
      await tester.tap(find.byKey(const Key('collection-create-button')));
      await tester.pumpAndSettle();
      final collections = await harness.repository.getCollections();
      expect(collections.map((c) => c.name), ['Research']);
      final researchId = collections.single.id;
      expect(find.byKey(Key('collection-row-$researchId')), findsOneWidget);

      // Add two books to the collection.
      await tester.tap(find.byKey(Key('collection-books-$researchId')));
      await tester.pumpAndSettle();
      expect(find.text('Books in Research'), findsOneWidget);
      await tester.tap(find.byKey(const Key('collection-book-checkbox-org-b1')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('collection-book-checkbox-org-b2')));
      await tester.pumpAndSettle();
      expect(
        await harness.repository.getCollectionBookIds(researchId),
        {'org-b1', 'org-b2'},
      );
      await tester.tap(find.byKey(const Key('collection-books-close')));
      await tester.pumpAndSettle();

      // Rename collection.
      await tester.tap(find.byKey(Key('collection-rename-$researchId')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('collection-rename-field')),
        'Favourites',
      );
      await tester.tap(find.byKey(const Key('collection-rename-save')));
      await tester.pumpAndSettle();
      expect(
        (await harness.repository.getCollections()).single.name,
        'Favourites',
      );

      // Close manager and filter the library via the collection dropdown.
      await tester.tap(find.byKey(const Key('collections-close-button')));
      await tester.pumpAndSettle();
      expect(
        find.byKey(const Key('book-collections-org-b1')),
        findsOneWidget,
      );
      expect(find.text('Favourites'), findsWidgets);
      await tester.tap(
        find.byKey(const Key('library-collection-filter-dropdown')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(Key('library-collection-$researchId')));
      await tester.pumpAndSettle();
      expect(find.text('2 of 3 books'), findsOneWidget);
      expect(find.text('Gamma Book'), findsNothing);
      // Search composes with the collection filter.
      await tester.enterText(
        find.byKey(const Key('library-search-field')),
        'beta',
      );
      await tester.pumpAndSettle();
      expect(find.text('1 of 3 books'), findsOneWidget);
      expect(find.text('Beta Book'), findsWidgets);
      expect(find.text('Alpha Book'), findsNothing);
      await tester.tap(find.byKey(const Key('library-search-clear')));
      await tester.pumpAndSettle();
      expect(find.text('2 of 3 books'), findsOneWidget);

      // Deleting the selected collection clears the filter and keeps books.
      await _tapVisible(
        tester,
        find.byKey(const Key('library-collections-button')),
      );
      await tester.tap(find.byKey(Key('collection-delete-$researchId')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('collection-delete-confirm')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('collections-close-button')));
      await tester.pumpAndSettle();
      expect(await harness.repository.getCollections(), isEmpty);
      expect(find.text('3 books'), findsOneWidget);
      expect(find.byKey(const Key('book-collections-org-b1')), findsNothing);
      expect(
        (await harness.repository.getLibraryPrefs()).collectionId,
        isNull,
      );
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'reading queue add/reorder/remove/resume next, badges, Home card and persistence',
    (tester) async {
      await seedLibrary();
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/library',
        size: const Size(1280, 900),
        platform: TargetPlatform.macOS,
      );
      await _tapVisible(tester, find.byKey(const Key('library-queue-button')));
      expect(find.byKey(const Key('reading-queue-empty')), findsOneWidget);
      await tester.tap(find.byKey(const Key('queue-add-books-button')));
      await tester.pumpAndSettle();
      expect(find.text('Add books to queue'), findsWidgets);
      await tester.tap(find.byKey(const Key('queue-book-checkbox-org-b1')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('queue-book-checkbox-org-b2')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('queue-book-checkbox-org-b3')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('queue-add-books-close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('queue-item-org-b1')), findsOneWidget);
      expect(find.byKey(const Key('queue-item-org-b3')), findsOneWidget);
      expect(
        await harness.repository.getReadingQueueBookIds(),
        ['org-b1', 'org-b2', 'org-b3'],
      );

      // Accessible up/down reordering.
      await tester.tap(find.byKey(const Key('queue-down-org-b1')));
      await tester.pumpAndSettle();
      expect(
        await harness.repository.getReadingQueueBookIds(),
        ['org-b2', 'org-b1', 'org-b3'],
      );
      await tester.tap(find.byKey(const Key('queue-up-org-b3')));
      await tester.pumpAndSettle();
      expect(
        await harness.repository.getReadingQueueBookIds(),
        ['org-b2', 'org-b3', 'org-b1'],
      );
      await tester.tap(find.byKey(const Key('queue-remove-org-b3')));
      await tester.pumpAndSettle();
      expect(
        await harness.repository.getReadingQueueBookIds(),
        ['org-b2', 'org-b1'],
      );
      await tester.tap(find.byKey(const Key('reading-queue-close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('book-queue-org-b2')), findsOneWidget);
      expect(find.text('Up next #1'), findsOneWidget);

      // Home shows Up next without displacing Continue, and Resume next opens
      // the first queued book.
      await tester.tap(find.byKey(const Key('sidebar-Home')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('home-up-next-card')), findsOneWidget);
      expect(find.text('UP NEXT · 1 OF 2'), findsOneWidget);
      expect(find.text('Resume next'), findsOneWidget);
      await tester.tap(find.byKey(const Key('home-queue-resume')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
      expect(find.text('Beta Book'), findsWidgets);

      // Queue persists across restart.
      await unmountPageVoiceApp(tester);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/',
        size: const Size(1280, 900),
        platform: TargetPlatform.macOS,
      );
      expect(find.byKey(const Key('home-up-next-card')), findsOneWidget);
      expect(
        await harness.repository.getReadingQueueBookIds(),
        ['org-b2', 'org-b1'],
      );
      await unmountPageVoiceApp(tester);
    },
  );
}

