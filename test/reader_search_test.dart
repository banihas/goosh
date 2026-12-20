import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/data/database.dart';
import 'package:pagevoice/features/reader/book_search.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/reader/reader_slice_widget.dart';

import 'support/test_harness.dart';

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

  group('searchParagraphs', () {
    Paragraph paragraph(
      String id,
      String chapter,
      int order,
      String text, {
      String kind = 'body',
    }) {
      return Paragraph(
        bookId: 'b1',
        id: id,
        chapterId: chapter,
        orderIndex: order,
        kind: kind,
        content: text,
        sourcePage: 1,
      );
    }

    test('searches case-insensitively with bounded results and snippets', () {
      final paragraphs = [
        paragraph('p1', 'c1', 0, 'The Harbor bell rings at dawn.'),
        paragraph(
          'p2',
          'c2',
          1,
          'A long walk to the harbor, then another HARBOR appears and harbor '
              'again.',
        ),
        paragraph('p3', 'c2', 2, 'placeholder', kind: 'pagePlaceholder'),
      ];
      final all = searchParagraphs(
        paragraphs: paragraphs,
        query: 'harbor',
        chapterTitles: const {'c1': 'One', 'c2': 'Two'},
        limit: 2,
      );
      expect(all.totalCount, 4);
      expect(all.matches, hasLength(2));
      expect(all.truncated, isTrue);
      expect(all.matches.first.paragraphId, 'p1');
      expect(all.matches.first.chapterTitle, 'One');
      expect(all.matches.first.startOffset, 4);
      expect(all.matches.first.endOffset, 10);
      expect(all.matches.last.paragraphId, 'p2');
      expect(all.matches.last.chapterTitle, 'Two');
      expect(all.matches.last.snippet, contains('HARBOR'));

      final none = searchParagraphs(
        paragraphs: paragraphs,
        query: 'missing',
        chapterTitles: const {},
      );
      expect(none.totalCount, 0);
      expect(none.matches, isEmpty);
      expect(none.truncated, isFalse);

      final empty = searchParagraphs(
        paragraphs: paragraphs,
        query: '   ',
        chapterTitles: const {},
      );
      expect(empty.matches, isEmpty);
      expect(empty.totalCount, 0);
    });

    test('snippet adds ellipses and collapses whitespace', () {
      final long = '${'word ' * 30}harbor${' tail' * 30}';
      final start = long.indexOf('harbor');
      final snippet = searchSnippet(long, start, start + 6);
      expect(snippet, startsWith('…'));
      expect(snippet, endsWith('…'));
      expect(snippet, contains('harbor'));
      expect(snippet, isNot(contains('  ')));
    });
  });

  testWidgets(
    'reader search sheet shows empty/no-match states, jumps to matches, highlights without persisting, and clears',
    (tester) async {
      const hash = 'search-book';
      final book = simpleBook(
        title: 'Search Book',
        chaptersToParagraphs: {
          'Chapter One': [
            'The harbor bell rings at dawn while gulls circle the pier.',
            longParagraph('Alpha', lines: 4),
          ],
          'Chapter Two': [
            'Another harbor appears near the shore after lunch.',
            longParagraph('Bravo', lines: 4),
          ],
        },
      );
      await seedSimpleBook(harness, hash: hash, book: book);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(420, 820),
        platform: TargetPlatform.android,
      );
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final controller = container.read(
        readerControllerProvider(hash).notifier,
      );

      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Search in book'));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('in-book-search-field')), findsOneWidget);
      expect(
        find.byKey(const Key('reader-search-empty-query')),
        findsOneWidget,
      );

      await tester.enterText(
        find.byKey(const Key('in-book-search-field')),
        'not-in-book',
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-search-no-matches')), findsOneWidget);
      expect(find.textContaining('No matches'), findsOneWidget);

      await tester.enterText(
        find.byKey(const Key('in-book-search-field')),
        'HARBOR',
      );
      await tester.pumpAndSettle();
      expect(find.text('2 matches'), findsOneWidget);
      expect(find.byKey(const Key('reader-search-result-0')), findsOneWidget);
      expect(find.byKey(const Key('reader-search-result-1')), findsOneWidget);
      expect(find.byKey(const Key('reader-search-next')), findsOneWidget);

      // Jump to the second match in Chapter Two.
      await tester.tap(find.byKey(const Key('reader-search-result-1')));
      await tester.pumpAndSettle();
      var state = container.read(readerControllerProvider(hash));
      expect(state.searchHighlight, isNotNull);
      final paragraphs = await harness.repository.getParagraphs(hash);
      final chapterTwoParagraph = paragraphs.firstWhere(
        (p) => p.content.contains('Another harbor appears'),
      );
      expect(state.searchHighlight!.paragraphId, chapterTwoParagraph.id);
      expect(state.chapterIndex, 1);
      expect(state.highlights, isEmpty);
      expect(await harness.repository.getAllHighlights(bookId: hash), isEmpty);
      // The containing page is restored (its first slice anchors position).
      expect(
        state.currentSlices.any(
          (slice) =>
              slice.paragraphId == chapterTwoParagraph.id &&
              state.searchHighlight!.startOffset >= slice.startOffset &&
              state.searchHighlight!.startOffset < slice.endOffset,
        ),
        isTrue,
      );
      final saved = await harness.repository.getReadingPosition(hash);
      expect(saved, isNotNull);
      expect(saved!.paragraphId, state.currentSlices.first.paragraphId);
      expect(saved.charOffset, state.currentSlices.first.startOffset);

      final sliceWidget = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .firstWhere(
            (widget) => widget.slice.paragraphId == chapterTwoParagraph.id,
          );
      expect(sliceWidget.searchStart, state.searchHighlight!.startOffset);
      expect(sliceWidget.searchEnd, state.searchHighlight!.endOffset);

      // Next/previous cycles matches and updates the highlight; live count.
      await tester.tap(find.byKey(const Key('reader-search-previous')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      final chapterOneParagraph = paragraphs.firstWhere(
        (p) => p.content.contains('The harbor bell rings'),
      );
      expect(state.searchHighlight!.paragraphId, chapterOneParagraph.id);
      expect(state.chapterIndex, 0);
      expect(find.text('1 of 2'), findsOneWidget);

      // Clear removes query and the transient find highlight.
      await tester.tap(find.byKey(const Key('reader-search-clear')));
      await tester.pumpAndSettle();
      expect(
        container.read(readerControllerProvider(hash)).searchHighlight,
        isNull,
      );
      expect(
        find.byKey(const Key('reader-search-empty-query')),
        findsOneWidget,
      );
      expect(find.byType(ReaderSliceText), findsWidgets);
      await tester.tap(find.byKey(const Key('reader-search-close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('in-book-search-field')), findsNothing);
      controller.clearSearchHighlight();
      await unmountPageVoiceApp(tester);
    },
  );
}
