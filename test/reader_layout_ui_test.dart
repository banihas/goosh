import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/reader_fixtures.dart';
import 'support/test_harness.dart';

String _textOf(WidgetTester tester, String key) {
  return tester.widget<Text>(find.byKey(ValueKey(key))).data!;
}

Future<ProviderContainer> _container(WidgetTester tester) async {
  return ProviderScope.containerOf(tester.element(find.byType(MaterialApp)));
}

Future<void> _settleDb(WidgetTester tester) async {
  await tester.pump(const Duration(milliseconds: 20));
  await tester.pump(const Duration(milliseconds: 20));
}

Future<void> _seedReader(
  TestHarness harness,
  String hash, {
  int linesPerParagraph = 4,
}) async {
  await seedSimpleBook(
    harness,
    hash: hash,
    book: multiSectionBook(linesPerParagraph: linesPerParagraph),
  );
}

Future<void> _dismissAppearance(WidgetTester tester) async {
  await tester.tapAt(const Offset(6, 6));
  await tester.pumpAndSettle();
  expect(find.text('Appearance'), findsNothing);
}

bool _anchorContained(ReaderState state, String paragraphId, int offset) {
  return state.currentSlices.any(
    (s) =>
        s.paragraphId == paragraphId &&
        offset >= s.startOffset &&
        (offset < s.endOffset || offset == s.startOffset),
  );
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
    'appearance controls persist single page on wide viewport and preserve anchor',
    (tester) async {
      const hash = 'layout-wide-single';
      await _seedReader(harness, hash, linesPerParagraph: 6);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(1280, 860),
        platform: TargetPlatform.macOS,
      );
      final container = await _container(tester);
      var state = container.read(readerControllerProvider(hash));
      expect(state.settings.pageLayout, ReaderPageLayout.auto);
      expect(state.twoPage, isTrue);
      expect(find.byKey(const ValueKey('reader-page-right-0')), findsOneWidget);

      await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.pageIndex, 2);
      final anchor = state.currentSlices.first;

      // Open appearance and verify the new controls exist.
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('page-layout-segment')), findsOneWidget);
      expect(find.byKey(const Key('orientation-segment')), findsOneWidget);
      expect(find.byKey(const Key('fixed-toc-switch')), findsOneWidget);

      await tester.tap(find.text('Single page'));
      await tester.pumpAndSettle();
      await _settleDb(tester);
      await _dismissAppearance(tester);
      await tester.pumpAndSettle();

      state = container.read(readerControllerProvider(hash));
      expect(state.settings.pageLayout, ReaderPageLayout.single);
      expect(state.twoPage, isFalse);
      expect(
        find.byWidgetPredicate((widget) {
          final key = widget.key;
          return key is ValueKey<String> &&
              key.value.startsWith('reader-page-right-');
        }),
        findsNothing,
      );
      expect(
        find.byKey(ValueKey('reader-page-left-${state.pageIndex}')),
        findsOneWidget,
      );
      expect(
        _anchorContained(state, anchor.paragraphId, anchor.startOffset),
        isTrue,
      );

      final row = await harness.repository.getSettings();
      expect(row.readerJson, contains('"pageLayout":"single"'));
      await unmountPageVoiceApp(tester);

      // Persistence across a fresh app launch.
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(1280, 860),
        platform: TargetPlatform.macOS,
      );
      final container2 = await _container(tester);
      final restored = container2.read(readerControllerProvider(hash));
      expect(restored.settings.pageLayout, ReaderPageLayout.single);
      expect(restored.twoPage, isFalse);
      expect(
        find.byWidgetPredicate((widget) {
          final key = widget.key;
          return key is ValueKey<String> &&
              key.value.startsWith('reader-page-right-');
        }),
        findsNothing,
      );
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('vertical single page progresses with swipe, keys and wheel', (
    tester,
  ) async {
    const hash = 'layout-vertical';
    await _seedReader(harness, hash, linesPerParagraph: 4);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$hash',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    final container = await _container(tester);
    await tester.tap(find.byKey(const Key('appearance-toggle')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Single page'));
    await tester.tap(find.text('Vertical'));
    await tester.pumpAndSettle();
    await _settleDb(tester);
    await _dismissAppearance(tester);
    await tester.pumpAndSettle();

    var state = container.read(readerControllerProvider(hash));
    expect(state.settings.pageLayout, ReaderPageLayout.single);
    expect(state.settings.orientation, ReaderOrientation.vertical);
    expect(state.twoPage, isFalse);
    final pageView = tester.widget<PageView>(
      find.byKey(const Key('reader-page-view')),
    );
    expect(pageView.scrollDirection, Axis.vertical);
    final totalPages = state.pageCount;
    expect(totalPages, greaterThan(1));
    expect(_textOf(tester, 'reader-footer-page'), 'Page 1 of $totalPages');

    // Vertical swipe up advances, swipe down returns.
    await tester.drag(
      find.byKey(const Key('reader-page-view')),
      const Offset(0, -380),
    );
    await tester.pumpAndSettle();
    expect(_textOf(tester, 'reader-footer-page'), 'Page 2 of $totalPages');
    await tester.drag(
      find.byKey(const Key('reader-page-view')),
      const Offset(0, 380),
    );
    await tester.pumpAndSettle();
    expect(_textOf(tester, 'reader-footer-page'), 'Page 1 of $totalPages');

    // ArrowDown/ArrowUp navigate in vertical mode.
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pumpAndSettle();
    expect(_textOf(tester, 'reader-footer-page'), 'Page 2 of $totalPages');
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
    await tester.pumpAndSettle();
    expect(_textOf(tester, 'reader-footer-page'), 'Page 1 of $totalPages');

    // Wheel/trackpad scroll advances down.
    final center = tester.getCenter(find.byKey(const Key('reader-page-view')));
    tester.binding.handlePointerEvent(
      PointerScrollEvent(
        position: center,
        scrollDelta: const Offset(0, 90),
        timeStamp: const Duration(milliseconds: 1000),
      ),
    );
    await tester.pumpAndSettle();
    expect(_textOf(tester, 'reader-footer-page'), 'Page 2 of $totalPages');
    state = container.read(readerControllerProvider(hash));
    expect(state.pageIndex, 1);

    await unmountPageVoiceApp(tester);
  });

  testWidgets('footer shows current subsection and omits duplicates', (
    tester,
  ) async {
    const hash = 'layout-footer';
    await _seedReader(harness, hash, linesPerParagraph: 4);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$hash',
      size: const Size(360, 720),
      platform: TargetPlatform.android,
    );
    final container = await _container(tester);

    // At chapter start the active entry equals the chapter title: no duplicate.
    expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter One');
    expect(find.byKey(const Key('reader-footer-subsection')), findsNothing);
    expect(find.byKey(const Key('reader-footer-page')), findsOneWidget);
    expect(find.byKey(const Key('reader-footer-percent')), findsOneWidget);
    final footerPageRect = tester.getRect(
      find.byKey(const Key('reader-footer-page')),
    );
    final footerPercentRect = tester.getRect(
      find.byKey(const Key('reader-footer-percent')),
    );
    expect(footerPageRect.right, lessThanOrEqualTo(360));
    expect(footerPercentRect.right, lessThanOrEqualTo(360));

    final controller = container.read(readerControllerProvider(hash).notifier);
    var state = container.read(readerControllerProvider(hash));
    await controller.jumpToTocEntry(
      state.tocEntries.firstWhere((e) => e.id == 't0003'),
    );
    await tester.pumpAndSettle();
    expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter One');
    expect(_textOf(tester, 'reader-footer-subsection'), 'Subsection A1');
    expect(
      tester.getRect(find.byKey(const Key('reader-footer-percent'))).right,
      lessThanOrEqualTo(360),
    );

    // Clicking a subsection in the Contents sheet lands at its target and
    // immediately updates the footer and active entry.
    await tester.tap(find.byKey(const Key('contents-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('toc-t0004')), findsOneWidget);
    await tester.tap(find.byKey(const Key('toc-t0004')));
    await tester.pumpAndSettle();
    state = container.read(readerControllerProvider(hash));
    expect(state.activeTocEntryId, 't0004');
    expect(_textOf(tester, 'reader-footer-subsection'), 'Section Beta');
    expect(
      state.currentSlices.any(
        (s) => s.paragraphId == state.tocEntries[3].targetParagraphId,
      ),
      isTrue,
    );

    // Jumping back to the chapter entry removes the duplicated subsection.
    await controller.jumpToTocEntry(
      state.tocEntries.firstWhere((e) => e.id == 't0001'),
    );
    await tester.pumpAndSettle();
    state = container.read(readerControllerProvider(hash));
    expect(state.activeTocEntryId, 't0001');
    expect(find.byKey(const Key('reader-footer-subsection')), findsNothing);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('contents highlights only the active TOC entry', (tester) async {
    const hash = 'layout-active-toc';
    await _seedReader(harness, hash, linesPerParagraph: 4);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$hash',
      size: const Size(420, 800),
      platform: TargetPlatform.macOS,
    );
    final container = await _container(tester);
    final controller = container.read(readerControllerProvider(hash).notifier);
    var state = container.read(readerControllerProvider(hash));
    await controller.jumpToTocEntry(
      state.tocEntries.firstWhere((e) => e.id == 't0003'),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('contents-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('toc-row-t0003')), findsOneWidget);
    final palette = PageVoiceTheme.readerPalette(state.settings.theme);
    final activeColor = palette.accent.withValues(alpha: 0.12);
    Material rowMaterial(String id) =>
        tester.widget<Material>(find.byKey(Key('toc-row-$id')));
    expect(rowMaterial('t0003').color, activeColor);
    expect(rowMaterial('t0001').color, Colors.transparent);
    expect(rowMaterial('t0002').color, Colors.transparent);
    expect(rowMaterial('t0004').color, Colors.transparent);
    // Ancestors are bold but not falsely highlighted.
    Text tocText(String id) => tester.widget<Text>(
      find.descendant(
        of: find.byKey(Key('toc-$id')),
        matching: find.byType(Text),
      ),
    );
    expect(tocText('t0002').style?.fontWeight, FontWeight.w600);
    expect(tocText('t0001').style?.fontWeight, FontWeight.w600);
    expect(tocText('t0004').style?.fontWeight, FontWeight.w400);
    expect(tocText('t0003').style?.color, palette.accent);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('fixed floating TOC on wide browser reserves space and persists', (
    tester,
  ) async {
    const hash = 'layout-fixed-wide';
    await _seedReader(harness, hash, linesPerParagraph: 4);
    await harness.repository.saveReaderSettingsJson(
      ReaderSettings.defaults.copyWith(fixedToc: true).encode(),
    );
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$hash',
      size: const Size(1280, 860),
      platform: TargetPlatform.macOS,
    );
    final container = await _container(tester);
    final controller = container.read(readerControllerProvider(hash).notifier);
    var state = container.read(readerControllerProvider(hash));
    expect(state.settings.fixedToc, isTrue);
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
    expect(find.byKey(const Key('contents-segment')), findsOneWidget);
    final panelRect = tester.getRect(find.byKey(const Key('fixed-toc-panel')));
    final pageViewRect = tester.getRect(
      find.byKey(const Key('reader-page-view')),
    );
    expect(panelRect.width, 320);
    expect(pageViewRect.left, greaterThanOrEqualTo(panelRect.right - 0.5));

    // Active highlight works inside the fixed panel and remains open on click.
    state = container.read(readerControllerProvider(hash));
    final target = state.tocEntries.firstWhere((e) => e.id == 't0003');
    await controller.jumpToTocEntry(target);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
    final palette = PageVoiceTheme.readerPalette(state.settings.theme);
    expect(
      tester.widget<Material>(find.byKey(const Key('toc-row-t0003'))).color,
      palette.accent.withValues(alpha: 0.12),
    );
    expect(_textOf(tester, 'reader-footer-subsection'), 'Subsection A1');

    // Tapping an entry in the fixed panel jumps and keeps it visible.
    await tester.tap(find.byKey(const Key('toc-t0005')));
    await tester.pumpAndSettle();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, 1);
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
    expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter Two');

    // Reader remains usable while the panel stays pinned across turns.
    final pageBefore = state.pageIndex;
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.pumpAndSettle();
    state = container.read(readerControllerProvider(hash));
    expect(state.chapterIndex, greaterThanOrEqualTo(1));
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
    expect(state.pageIndex != pageBefore || state.chapterIndex > 1, isTrue);

    // The contents control hides/shows the fixed panel (pref stays enabled).
    await tester.tap(find.byKey(const Key('contents-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fixed-toc-panel')), findsNothing);
    await tester.tap(find.byKey(const Key('contents-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
    expect(
      container.read(readerControllerProvider(hash)).settings.fixedToc,
      isTrue,
    );

    // Close control hides it and anchor stays stable across width reflow.
    state = container.read(readerControllerProvider(hash));
    final anchor = state.currentSlices.first;
    await tester.tap(find.byTooltip('Close contents'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fixed-toc-panel')), findsNothing);
    state = container.read(readerControllerProvider(hash));
    expect(
      _anchorContained(state, anchor.paragraphId, anchor.startOffset),
      isTrue,
    );
    await unmountPageVoiceApp(tester);
  });

  testWidgets('fixed floating TOC works responsively on narrow Android', (
    tester,
  ) async {
    const hash = 'layout-fixed-narrow';
    await _seedReader(harness, hash, linesPerParagraph: 4);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$hash',
      size: const Size(420, 760),
      platform: TargetPlatform.android,
    );
    final container = await _container(tester);
    expect(find.byKey(const Key('fixed-toc-panel')), findsNothing);

    // Opt in through the Appearance sheet.
    await tester.tap(find.byKey(const Key('appearance-toggle')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('fixed-toc-switch')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('fixed-toc-switch')));
    await tester.pumpAndSettle();
    await _settleDb(tester);
    await _dismissAppearance(tester);
    await tester.pumpAndSettle();
    expect(
      container.read(readerControllerProvider(hash)).settings.fixedToc,
      isTrue,
    );
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
    expect(find.byKey(const Key('reader-page-view')), findsOneWidget);
    final panelRect = tester.getRect(find.byKey(const Key('fixed-toc-panel')));
    expect(panelRect.left, greaterThanOrEqualTo(0));
    expect(panelRect.right, lessThanOrEqualTo(420));

    // Active entry and clicking work inside the floating panel.
    final controller = container.read(readerControllerProvider(hash).notifier);
    var state = container.read(readerControllerProvider(hash));
    await controller.jumpToTocEntry(
      state.tocEntries.firstWhere((e) => e.id == 't0003'),
    );
    await tester.pumpAndSettle();
    state = container.read(readerControllerProvider(hash));
    expect(state.activeTocEntryId, 't0003');
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);

    // While the narrow fixed TOC overlay is modal, focus moves inside the
    // panel and background chrome is unreachable.
    expect(
      FocusManager.instance.primaryFocus?.debugLabel,
      isNot('ContentsToggle'),
    );

    // The panel's close control restores focus to the invoking toggle, and
    // the reader continues normally.
    await tester.tap(find.byKey(const Key('contents-close-button')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fixed-toc-panel')), findsNothing);
    expect(FocusManager.instance.primaryFocus?.debugLabel, 'ContentsToggle');
    state = container.read(readerControllerProvider(hash));
    final totalPages = state.pageCount;
    final currentPage = state.pageIndex;
    await tester.drag(
      find.byKey(const Key('reader-page-view')),
      const Offset(-380, 0),
    );
    await tester.pumpAndSettle();
    state = container.read(readerControllerProvider(hash));
    expect(state.pageIndex, greaterThan(currentPage));
    expect(totalPages, greaterThan(1));
    await tester.tap(find.byKey(const Key('contents-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
    expect(
      FocusManager.instance.primaryFocus?.debugLabel,
      isNot('ContentsToggle'),
    );
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fixed-toc-panel')), findsNothing);
    expect(FocusManager.instance.primaryFocus?.debugLabel, 'ContentsToggle');
    await unmountPageVoiceApp(tester);

    // Reopening the app restores the opted-in floating panel.
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$hash',
      size: const Size(420, 760),
      platform: TargetPlatform.android,
    );
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
    expect(find.byKey(const Key('reader-page-view')), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });

  testWidgets(
    'swipe crosses chapter boundaries in horizontal and vertical modes',
    (tester) async {
      const hash = 'layout-swipe-cross';
      await _seedReader(harness, hash, linesPerParagraph: 4);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      var container = await _container(tester);
      var controller = container.read(readerControllerProvider(hash).notifier);
      var state = container.read(readerControllerProvider(hash));
      controller.onPageSettled(state.pageCount - 1);
      await tester.pumpAndSettle();
      expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter One');

      // Horizontal swipe at the chapter end advances into Chapter Two.
      await tester.drag(
        find.byKey(const Key('reader-page-view')),
        const Offset(-380, 0),
      );
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 1);
      expect(state.pageIndex, 0);
      expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter Two');
      expect(
        _textOf(tester, 'reader-footer-page'),
        'Page 1 of ${state.pageCount}',
      );

      // Vertical single page swipe also crosses boundaries both ways.
      await controller.updateSettings(
        state.settings.copyWith(
          pageLayout: ReaderPageLayout.single,
          orientation: ReaderOrientation.vertical,
        ),
      );
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      controller.onPageSettled(state.pageCount - 1);
      await tester.pumpAndSettle();
      expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter Two');
      await tester.drag(
        find.byKey(const Key('reader-page-view')),
        const Offset(0, -380),
      );
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 2);
      expect(state.pageIndex, 0);
      expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter Three');
      await tester.drag(
        find.byKey(const Key('reader-page-view')),
        const Offset(0, 380),
      );
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 1);
      expect(state.pageIndex, state.pageCount - 1);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'page navigation buttons toggle, persist, cross chapters, and disable at bounds',
    (tester) async {
      const hash = 'layout-page-nav';
      await _seedReader(harness, hash, linesPerParagraph: 4);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      final container = await _container(tester);
      var controller = container.read(readerControllerProvider(hash).notifier);
      var state = container.read(readerControllerProvider(hash));
      expect(state.settings.pageNavButtons, isTrue);
      expect(find.byKey(const Key('page-nav-bar')), findsOneWidget);
      expect(find.byKey(const Key('previous-page-button')), findsOneWidget);
      expect(find.byKey(const Key('next-page-button')), findsOneWidget);
      expect(
        find.byWidgetPredicate(
          (widget) => widget is Tooltip && widget.message == 'Previous page',
        ),
        findsOneWidget,
      );
      expect(
        find.byWidgetPredicate(
          (widget) => widget is Tooltip && widget.message == 'Next page',
        ),
        findsOneWidget,
      );

      // Buttons sit outside the reading view and footer info (no overlap).
      final pageViewRect = tester.getRect(
        find.byKey(const Key('reader-page-view')),
      );
      final navRect = tester.getRect(find.byKey(const Key('page-nav-bar')));
      final footerRect = tester.getRect(
        find.byKey(const Key('reader-footer-page')),
      );
      expect(navRect.top, greaterThanOrEqualTo(pageViewRect.bottom - 0.5));
      expect(footerRect.top, greaterThanOrEqualTo(navRect.bottom - 0.5));

      // At book start Previous is disabled and Next advances pages.
      expect(
        tester
            .widget<IconButton>(find.byKey(const Key('previous-page-button')))
            .onPressed,
        isNull,
      );
      expect(
        tester
            .widget<IconButton>(find.byKey(const Key('next-page-button')))
            .onPressed,
        isNotNull,
      );
      await tester.tap(find.byKey(const Key('next-page-button')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.pageIndex, 1);
      expect(
        _textOf(tester, 'reader-footer-page'),
        'Page 2 of ${state.pageCount}',
      );
      expect(
        tester
            .widget<IconButton>(find.byKey(const Key('previous-page-button')))
            .onPressed,
        isNotNull,
      );

      // Buttons cross chapter boundaries in both directions.
      controller = container.read(readerControllerProvider(hash).notifier);
      state = container.read(readerControllerProvider(hash));
      controller.onPageSettled(state.pageCount - 1);
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 0);
      expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter One');
      await tester.tap(find.byKey(const Key('next-page-button')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 1);
      expect(state.pageIndex, 0);
      expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter Two');
      await tester.tap(find.byKey(const Key('previous-page-button')));
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 0);
      expect(state.pageIndex, state.pageCount - 1);

      // At the final page of the last chapter Next is disabled.
      controller = container.read(readerControllerProvider(hash).notifier);
      state = container.read(readerControllerProvider(hash));
      await controller.jumpToTocEntry(state.tocEntries.last);
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      controller.onPageSettled(state.pageCount - 1);
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, state.chapters.length - 1);
      expect(
        tester
            .widget<IconButton>(find.byKey(const Key('next-page-button')))
            .onPressed,
        isNull,
      );

      // Appearance switch hides the buttons and persists device-locally.
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      expect(find.text('Page navigation buttons'), findsOneWidget);
      await tester.ensureVisible(
        find.byKey(const Key('page-nav-buttons-switch')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('page-nav-buttons-switch')));
      await tester.pumpAndSettle();
      await _settleDb(tester);
      await _dismissAppearance(tester);
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.settings.pageNavButtons, isFalse);
      expect(find.byKey(const Key('page-nav-bar')), findsNothing);
      final row = await harness.repository.getSettings();
      expect(row.readerJson, contains('"pageNavButtons":false'));
      expect(row.dirty, isTrue);
      await unmountPageVoiceApp(tester);

      // Restored after relaunch.
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      expect(
        (await _container(tester))
            .read(readerControllerProvider(hash))
            .settings
            .pageNavButtons,
        isFalse,
      );
      expect(find.byKey(const Key('page-nav-bar')), findsNothing);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'two-page wide spread crosses chapters and returns to last spread',
    (tester) async {
      const hash = 'layout-wide-cross';
      await _seedReader(harness, hash, linesPerParagraph: 5);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$hash',
        size: const Size(1280, 860),
        platform: TargetPlatform.macOS,
      );
      final container = await _container(tester);
      final controller = container.read(
        readerControllerProvider(hash).notifier,
      );
      var state = container.read(readerControllerProvider(hash));
      expect(state.twoPage, isTrue);
      final firstChapterPages = state.pageCount;
      controller.onPageSettled((firstChapterPages - 1) ~/ 2);
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 0);
      expect(state.pageIndex, ((firstChapterPages - 1) ~/ 2) * 2);

      // Drag from the final partial spread enters Chapter Two page 1.
      await tester.drag(
        find.byKey(const Key('reader-page-view')),
        const Offset(-600, 0),
      );
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 1);
      expect(state.pageIndex, 0);
      expect(_textOf(tester, 'reader-footer-chapter'), 'Chapter Two');
      expect(find.byKey(const ValueKey('reader-page-left-0')), findsOneWidget);

      // Drag back returns to the previous chapter's last spread start.
      await tester.drag(
        find.byKey(const Key('reader-page-view')),
        const Offset(600, 0),
      );
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider(hash));
      expect(state.chapterIndex, 0);
      expect(state.pageIndex, ((firstChapterPages - 1) ~/ 2) * 2);
      final lastSpreadIndex = (firstChapterPages - 1) ~/ 2;
      expect(
        find.byKey(ValueKey('reader-page-left-$lastSpreadIndex')),
        findsOneWidget,
      );
      await unmountPageVoiceApp(tester);
    },
  );
}
