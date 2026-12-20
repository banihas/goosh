import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/app.dart' show PageVoiceApp;
import 'package:pagevoice/data/data_providers.dart';
import 'package:pagevoice/features/import/import_service.dart';
import 'package:pagevoice/features/library/book_cover.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_figure.dart';
import 'package:pagevoice/main.dart' as app;

import '../test/fixtures/pdf_fixtures.dart';

Future<void> _pumpUntil(
  WidgetTester tester,
  bool Function() condition, {
  Duration timeout = const Duration(seconds: 30),
  String reason = 'condition',
}) async {
  final deadline = DateTime.now().add(timeout);
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $reason');
    }
    await tester.pump(const Duration(milliseconds: 100));
  }
  await tester.pump();
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
    'Android: inline figure renders in reflow and Text Filter sheet works',
    (tester) async {
      await app.main();
      await tester.pumpAndSettle();
      expect(find.byType(PageVoiceApp), findsOneWidget);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(PageVoiceApp)),
      );

      final imported = await container
          .read(importServiceProvider)
          .importBytes(
            embeddedFigureFixture().build(),
            sourceFileName: 'android_figures.pdf',
          );
      final bookId = imported.bookId;
      expect(imported.duplicate || imported.title == 'Embedded Figure Fixture', isTrue);
      final figures = await container
          .read(bookRepositoryProvider)
          .getFigures(bookId);
      expect(figures, isNotEmpty);
      await tester.pumpAndSettle();

      // Open the imported book from the home cover shelf.
      final coverFinder = find.byWidgetPredicate(
        (widget) => widget is BookCover && widget.bookId == bookId,
      );
      await tester.ensureVisible(coverFinder.first);
      await tester.pumpAndSettle();
      await tester.tap(coverFinder.first);
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () => find.byKey(const Key('reader-page-view')).evaluate().isNotEmpty,
        reason: 'reader ready',
      );
      await _pumpUntil(
        tester,
        () => container.read(readerControllerProvider(bookId)).ready,
        reason: 'reader controller ready',
      );

      // Switch to the virtual page that contains the inline figure.
      final controller = container.read(
        readerControllerProvider(bookId).notifier,
      );
      final figurePage = container
          .read(readerControllerProvider(bookId))
          .pages
          .indexWhere((page) => page.any((slice) => slice.isFigure));
      expect(figurePage, greaterThanOrEqualTo(0));
      controller.onPageSettled(figurePage);
      await tester.pumpAndSettle();

      // Inline figure is rendered with its stored image bytes.
      await _pumpUntil(
        tester,
        () => find.byType(ReaderFigureBlock).evaluate().isNotEmpty,
        reason: 'inline figure block',
      );
      expect(find.byType(ReaderFigureBlock), findsWidgets);
      final figureWidget = tester.widget<ReaderFigureBlock>(
        find.byType(ReaderFigureBlock).first,
      );
      expect(figureWidget.figure.label, contains('Figure 1'));
      await _pumpUntil(
        tester,
        () => find
            .byKey(Key('figure-image-${figureWidget.figure.id}'))
            .evaluate()
            .isNotEmpty,
        reason: 'inline figure image decoded',
      );

      // Open the three-dots menu -> Text Filter -> toggle a filter.
      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      expect(find.text('Text Filter'), findsOneWidget);
      await tester.tap(find.byKey(const Key('text-filter-menu-item')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('text-filter-sheet')), findsOneWidget);
      expect(find.text('Skip Text'), findsOneWidget);
      expect(find.text('AI Filter (PDF)'), findsOneWidget);
      expect(find.text('Margins (PDF)'), findsOneWidget);
      await tester.ensureVisible(
        find.byKey(const Key('filter-round-brackets')),
      );
      await tester.tap(find.byKey(const Key('filter-round-brackets')));
      await tester.pumpAndSettle();
      final state = container.read(readerControllerProvider(bookId));
      expect(state.textFilter.skipRoundBrackets, isTrue);
      await tester.tap(find.byKey(const Key('text-filter-tab-ai-filter')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(
        find.text('Headers, footers, and footnotes'),
      );
      expect(
        find.text('Headers, footers, and footnotes'),
        findsOneWidget,
      );
      expect(find.text('Mathematical formulas'), findsOneWidget);
      await tester.tap(find.byKey(const Key('text-filter-close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('text-filter-sheet')), findsNothing);
      expect(tester.takeException(), isNull);
    },
    timeout: const Timeout(Duration(minutes: 5)),
  );
}
