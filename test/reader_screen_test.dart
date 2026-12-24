import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/reader/original_page_pane.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';

import 'support/test_harness.dart';

Override _originalPageStub() {
  return originalPageContentBuilderProvider.overrideWithValue(
    (context, pdfPath, targetPage, palette) => Center(
      child: Text('PDF page $targetPage', key: const Key('pdf-stub-page')),
    ),
  );
}

String _textOf(WidgetTester tester, String key) {
  return tester.widget<Text>(find.byKey(ValueKey(key))).data!;
}

Future<void> _settleDb(WidgetTester tester) async {
  await tester.pump(const Duration(milliseconds: 20));
  await tester.pump(const Duration(milliseconds: 20));
}

Future<ProviderContainer> _readerContainer(WidgetTester tester) async {
  return ProviderScope.containerOf(tester.element(find.byType(ReaderScreen)));
}

const _readerHash = 'book-reader';

Future<void> _seedReaderBook(
  TestHarness harness, {
  int bodyParagraphs = 3,
}) async {
  final book = simpleBook(
    title: 'Reader Book',
    chaptersToParagraphs: {
      'Chapter One': [
        for (var i = 0; i < bodyParagraphs; i++)
          longParagraph('Alpha$i', lines: 18),
      ],
      'Chapter Two': [
        longParagraph('Bravo0', lines: 8),
        longParagraph('Bravo1', lines: 8),
      ],
    },
  );
  await seedSimpleBook(harness, hash: _readerHash, book: book);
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

  testWidgets(
    'Android reader: swipe, footer, highlights, contents, original, appearance',
    (tester) async {
      await _seedReaderBook(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$_readerHash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
        extraOverrides: [_originalPageStub()],
      );

      expect(find.byKey(const Key('reader-page-view')), findsOneWidget);
      expect(_textOf(tester, 'reader-book-title'), 'Reader Book');
      expect(_textOf(tester, 'reader-chapter-title'), 'Chapter One');
      final firstFooter = _textOf(tester, 'reader-footer-page');
      expect(firstFooter, startsWith('Page 1 of '));
      final totalPages = int.parse(firstFooter.split(' of ').last);
      expect(totalPages, greaterThan(2));
      expect(find.byKey(const Key('reader-footer-chapter')), findsOneWidget);

      // Touch swipe turns to the next page and persists the reading position.
      await tester.drag(
        find.byKey(const Key('reader-page-view')),
        const Offset(-380, 0),
      );
      await tester.pumpAndSettle();
      expect(_textOf(tester, 'reader-footer-page'), 'Page 2 of $totalPages');
      await _settleDb(tester);
      final container = await _readerContainer(tester);
      final stateAfterSwipe = container.read(
        readerControllerProvider(_readerHash),
      );
      final saved = await harness.repository.getReadingPosition(_readerHash);
      expect(saved, isNotNull);
      final firstSlice = stateAfterSwipe.currentSlices.first;
      expect(saved!.paragraphId, firstSlice.paragraphId);
      expect(saved.charOffset, firstSlice.startOffset);
      // Listening anchor stays where it was; reading ahead never moves it.
      final listening = await harness.repository.getListeningPosition(
        _readerHash,
      );
      expect(listening, isNotNull);
      expect(
        stateAfterSwipe.narrationBookmark!.paragraphId,
        listening!.paragraphId,
      );
      expect(
        stateAfterSwipe.narrationBookmark!.startOffset,
        listening.charOffset,
      );

      // Contents sheet: nested TOC rows and jump to Chapter Two.
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('toc-t0001')), findsOneWidget);
      expect(find.byKey(const Key('toc-t0002')), findsOneWidget);
      await tester.tap(find.byKey(const Key('toc-t0002')));
      await tester.pumpAndSettle();
      expect(_textOf(tester, 'reader-chapter-title'), 'Chapter Two');
      expect(find.byKey(const Key('toc-t0002')), findsNothing);
      final afterToc = container.read(readerControllerProvider(_readerHash));
      expect(afterToc.chapterIndex, 1);
      expect(_textOf(tester, 'reader-footer-page'), startsWith('Page 1 of '));

      // Android original-page toggle replaces the reflowed pane and offers a
      // Reading view button.
      await tester.tap(find.byKey(const Key('original-page-toggle')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('pdf-stub-page')), findsOneWidget);
      expect(find.text('PDF page 2'), findsOneWidget);
      expect(find.byKey(const Key('reader-page-view')), findsNothing);
      expect(find.byKey(const Key('reading-view-button')), findsOneWidget);
      await tester.tap(find.byKey(const Key('reading-view-button')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-page-view')), findsOneWidget);
      expect(find.byKey(const Key('pdf-stub-page')), findsNothing);

      // Appearance sheet: controls and instant theme persistence.
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      expect(find.text('Appearance'), findsOneWidget);
      expect(find.byKey(const Key('appearance-reset')), findsOneWidget);
      expect(find.byKey(const Key('font-family-segment')), findsOneWidget);
      expect(find.byKey(const Key('font-size-slider')), findsOneWidget);
      expect(find.byKey(const Key('line-height-slider')), findsOneWidget);
      expect(find.byKey(const Key('theme-rosePine')), findsOneWidget);
      expect(find.byKey(const Key('theme-rosePineMoon')), findsOneWidget);
      expect(find.byKey(const Key('theme-rosePineDawn')), findsOneWidget);
      // Fresh settings default to Rosé Pine Moon; all three themes remain
      // selectable and persist immediately.
      await tester.tap(find.byKey(const Key('theme-rosePine')));
      await tester.pumpAndSettle();
      await _settleDb(tester);
      final pineRow = await harness.repository.getSettings();
      expect(
        (jsonDecode(pineRow.readerJson) as Map<String, dynamic>)['theme'],
        'rose-pine',
      );
      expect(pineRow.dirty, isTrue);
      await tester.tap(find.byKey(const Key('theme-rosePineMoon')));
      await tester.pumpAndSettle();
      await _settleDb(tester);
      final settingsRow = await harness.repository.getSettings();
      final decoded =
          jsonDecode(settingsRow.readerJson) as Map<String, dynamic>;
      expect(decoded['theme'], 'rose-pine-moon');
      expect(settingsRow.dirty, isTrue);
      // Rosé Pine Moon keeps dark chrome; Rosé Pine Dawn switches the whole
      // app chrome (not just the reading sheet) to light.
      expect(
        Theme.of(
          tester.element(find.byKey(const Key('theme-rosePineDawn'))),
        ).brightness,
        Brightness.dark,
      );
      await tester.tap(find.byKey(const Key('theme-rosePineDawn')));
      await tester.pumpAndSettle();
      await _settleDb(tester);
      expect(
        Theme.of(
          tester.element(find.byKey(const Key('theme-rosePineDawn'))),
        ).brightness,
        Brightness.light,
      );
      final dawnRow = await harness.repository.getSettings();
      expect(
        (jsonDecode(dawnRow.readerJson) as Map<String, dynamic>)['theme'],
        'rose-pine-dawn',
      );
      // Dismiss the modal sheet.
      await tester.tapAt(const Offset(8, 8));
      await tester.pumpAndSettle();
      expect(find.text('Appearance'), findsNothing);

      // Highlight add, highlights panel row, and delete (tombstone).
      final current = container.read(readerControllerProvider(_readerHash));
      final slice = current.currentSlices.first;
      final controller = container.read(
        readerControllerProvider(_readerHash).notifier,
      );
      final highlight = await controller.addHighlight(
        paragraphId: slice.paragraphId,
        startOffset: slice.startOffset,
        endOffset: slice.startOffset + 5,
      );
      expect(highlight, isNotNull);
      await tester.pumpAndSettle();
      expect(
        container.read(readerControllerProvider(_readerHash)).highlights,
        hasLength(1),
      );

      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Highlights'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(ValueKey('highlight-row-${highlight!.id}')),
        findsOneWidget,
      );
      await tester.tap(find.byTooltip('Remove highlight'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(ValueKey('highlight-row-${highlight.id}')),
        findsNothing,
      );
      expect(
        container.read(readerControllerProvider(_readerHash)).highlights,
        isEmpty,
      );
      final tombstone = await harness.repository.getHighlight(highlight.id);
      expect(tombstone!.deletedAt, isNotNull);
      expect(tombstone.dirty, isTrue);
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();

      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('macOS wide reader: two-page spread and keyboard navigation', (
    tester,
  ) async {
    await _seedReaderBook(harness, bodyParagraphs: 5);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_readerHash',
      size: const Size(1280, 860),
      platform: TargetPlatform.macOS,
      extraOverrides: [_originalPageStub()],
    );
    final container = await _readerContainer(tester);
    final state = container.read(readerControllerProvider(_readerHash));
    expect(state.twoPage, isTrue);
    expect(state.pageCount, greaterThanOrEqualTo(6));
    expect(find.byKey(const ValueKey('reader-page-left-0')), findsOneWidget);
    expect(find.byKey(const ValueKey('reader-page-right-0')), findsOneWidget);

    final footer = _textOf(tester, 'reader-footer-page');
    expect(footer, 'Page 1 of ${state.pageCount}');

    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.pumpAndSettle();
    expect(
      _textOf(tester, 'reader-footer-page'),
      'Page 3 of ${state.pageCount}',
    );

    await tester.sendKeyEvent(LogicalKeyboardKey.pageDown);
    await tester.pumpAndSettle();
    expect(
      _textOf(tester, 'reader-footer-page'),
      'Page 5 of ${state.pageCount}',
    );

    await tester.sendKeyEvent(LogicalKeyboardKey.arrowLeft);
    await tester.pumpAndSettle();
    expect(
      _textOf(tester, 'reader-footer-page'),
      'Page 3 of ${state.pageCount}',
    );

    await tester.sendKeyEvent(LogicalKeyboardKey.pageUp);
    await tester.pumpAndSettle();
    expect(
      _textOf(tester, 'reader-footer-page'),
      'Page 1 of ${state.pageCount}',
    );

    await unmountPageVoiceApp(tester);
  });

  testWidgets('macOS split original-page pane takes 45% beside reflowed view', (
    tester,
  ) async {
    await _seedReaderBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_readerHash',
      size: const Size(1280, 860),
      platform: TargetPlatform.macOS,
      extraOverrides: [_originalPageStub()],
    );
    await tester.tap(find.byKey(const Key('original-page-toggle')));
    await tester.pumpAndSettle();
    final splitFinder = find.byKey(const Key('original-page-split'));
    expect(splitFinder, findsOneWidget);
    expect(find.byKey(const Key('reader-page-view')), findsOneWidget);
    expect(find.text('PDF page 1'), findsOneWidget);
    expect(find.byKey(const Key('reading-view-button')), findsNothing);
    expect(tester.getSize(splitFinder).width, closeTo(1280 * 0.45, 1.0));

    // Reflowed pane remains active in split view (footer still present).
    expect(find.byKey(const Key('reader-footer-page')), findsOneWidget);

    await tester.tap(find.byKey(const Key('original-page-toggle')));
    await tester.pumpAndSettle();
    expect(splitFinder, findsNothing);
    expect(find.byKey(const Key('pdf-stub-page')), findsNothing);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('narrow macOS window replaces reading pane with original page', (
    tester,
  ) async {
    await _seedReaderBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_readerHash',
      size: const Size(820, 720),
      platform: TargetPlatform.macOS,
      extraOverrides: [_originalPageStub()],
    );
    final container = await _readerContainer(tester);
    expect(
      container.read(readerControllerProvider(_readerHash)).twoPage,
      isFalse,
    );
    await tester.tap(find.byKey(const Key('original-page-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('pdf-stub-page')), findsOneWidget);
    expect(find.byKey(const Key('reader-page-view')), findsNothing);
    expect(find.byKey(const Key('reading-view-button')), findsOneWidget);
    await tester.tap(find.byKey(const Key('reading-view-button')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('reader-page-view')), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('reader shows a clear error for metadata-only books', (
    tester,
  ) async {
    await seedBook(
      harness,
      hash: _readerHash,
      title: 'Cloud Book',
      chapters: const [],
      paragraphs: const [],
      metadataOnly: true,
    );
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_readerHash',
      size: const Size(820, 720),
      platform: TargetPlatform.macOS,
    );
    expect(find.textContaining("isn't on this device"), findsOneWidget);
    expect(find.text('Back to library'), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });
}
