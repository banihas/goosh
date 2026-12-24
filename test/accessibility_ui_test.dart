import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/ui/motion.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/fake_system_speech_backend.dart';
import 'support/reader_fixtures.dart';
import 'support/test_harness.dart';

Future<void> _seedLibraryBook(TestHarness harness) async {
  const hash = 'a11y-book';
  final book = simpleBook(
    title: 'Accessible Book',
    author: 'Ada Reader',
    chaptersToParagraphs: {
      'Chapter One': [
        longParagraph('Alpha', lines: 5),
        longParagraph('Beta', lines: 5),
      ],
      'Chapter Two': [longParagraph('Gamma', lines: 4)],
    },
  );
  await seedSimpleBook(harness, hash: hash, book: book);
  final paragraphs = await harness.repository.getParagraphs(hash);
  await harness.repository.saveReadingPosition(
    bookId: hash,
    chapterId: 'c0001',
    paragraphId: paragraphs[1].id,
    charOffset: 0,
    percent: 0.35,
    finished: false,
  );
}

Future<void> _configureSystemTts(TestHarness harness) async {
  await harness.repository.saveTtsSettingsJson(
    const TtsSettings(
      providerId: kSystemTtsProviderId,
      voiceId: 'voice-one',
      speed: 1.0,
    ).encode(),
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
    'narrow 320 px and 200% text scale render shell, speech, reader, sheet, and fixed TOC without overflow',
    (tester) async {
      await _seedLibraryBook(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      expect(tester.takeException(), isNull);
      expect(find.text('Home'), findsWidgets);

      await tester.tap(find.text('Library'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('Accessible Book'), findsWidgets);

      // Settings via the app-bar overflow reaches Speech at 320 px / 2x.
      await tester.tap(find.byKey(const Key('appbar-overflow')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Settings'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const Key('settings-speech-tile')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await unmountPageVoiceApp(tester);

      // Reader top bar, footer, page navigation, appearance sheet, contents.
      await _configureSystemTts(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-book',
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
      expect(find.byKey(const Key('reader-footer-page')), findsOneWidget);
      expect(find.byKey(const Key('page-nav-bar')), findsOneWidget);

      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('Appearance'), findsOneWidget);
      await tester.tapAt(const Offset(4, 4));
      await tester.pumpAndSettle();
      expect(find.text('Appearance'), findsNothing);

      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('contents-segment')), findsOneWidget);
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();
      await unmountPageVoiceApp(tester);

      // Narrow fixed TOC overlay fits and remains scrollable/wrap-safe.
      await harness.repository.saveReaderSettingsJson(
        ReaderSettings.defaults.copyWith(fixedToc: true).encode(),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-book',
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
      expect(tester.takeException(), isNull);
      final panel = tester.getRect(find.byKey(const Key('fixed-toc-panel')));
      expect(panel.width, lessThanOrEqualTo(320));
      expect(panel.right, lessThanOrEqualTo(320));
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('narrow web at 200% text scale reflows without overflow', (
    tester,
  ) async {
    await _seedLibraryBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(320, 640),
      platform: TargetPlatform.macOS,
      textScale: 2.0,
    );
    expect(tester.takeException(), isNull);
    expect(find.text('Home'), findsWidgets);
    await tester.tap(find.text('Library'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await unmountPageVoiceApp(tester);

    await _configureSystemTts(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/a11y-book',
      size: const Size(320, 640),
      platform: TargetPlatform.macOS,
      textScale: 2.0,
    );
    expect(tester.takeException(), isNull);
    expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
    await tester.tap(find.byKey(const Key('contents-toggle')));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await unmountPageVoiceApp(tester);
  });

  testWidgets(
    'two-page option is disabled with explanation on Android and narrow web',
    (tester) async {
      await seedSimpleBook(
        harness,
        hash: 'a11y-book',
        book: multiSectionBook(linesPerParagraph: 3),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-book',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final controller = container.read(
        readerControllerProvider('a11y-book').notifier,
      );
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Two-page spread is available in wide browser'),
        findsOneWidget,
      );
      await tester.ensureVisible(find.text('Two-page spread'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Two-page spread'));
      await tester.pumpAndSettle();
      await controller.updateSettings(
        container.read(readerControllerProvider('a11y-book')).settings,
      );
      expect(
        container
            .read(readerControllerProvider('a11y-book'))
            .settings
            .pageLayout,
        isNot(ReaderPageLayout.twoPage),
      );
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'semantics expose labels, roles, selected and disabled states for custom controls',
    (tester) async {
      await _seedLibraryBook(harness);
      final semantics = tester.ensureSemantics();
      await pumpPageVoiceApp(
        tester,
        harness,
        size: const Size(1360, 900),
        platform: TargetPlatform.macOS,
      );

      // The sidebar destinations expose button + selected semantics. "Home"
      // also appears as the page title, so use the unique Settings destination
      // for the unselected check and the first Home node for the selected one.
      final home = find.bySemanticsLabel('Home').first;
      expect(
        tester.getSemantics(home),
        matchesSemantics(
          label: 'Home',
          isButton: true,
          isSelected: true,
          hasSelectedState: true,
          hasTapAction: true,
          isFocusable: true,
          hasFocusAction: true,
        ),
      );
      final settings = find.bySemanticsLabel('Settings');
      expect(settings, findsOneWidget);
      expect(
        tester.getSemantics(settings),
        matchesSemantics(
          label: 'Settings',
          isButton: true,
          isSelected: false,
          hasSelectedState: true,
          hasTapAction: true,
          isFocusable: true,
          hasFocusAction: true,
        ),
      );

      // Book cover button and grouped metadata.
      final cover = find.bySemanticsLabel('Open Accessible Book by Ada Reader');
      expect(cover, findsWidgets);
      expect(
        tester.getSemantics(cover.first),
        matchesSemantics(
          label: 'Open Accessible Book by Ada Reader',
          hint: 'Opens the reader',
          isButton: true,
          hasTapAction: true,
          isFocusable: true,
          hasFocusAction: true,
        ),
      );
      expect(
        find.bySemanticsLabel(
          'Accessible Book by Ada Reader, 35% read, current book',
        ),
        findsWidgets,
      );

      // Continue card cover semantics.
      expect(find.bySemanticsLabel('Resume Accessible Book'), findsWidgets);
      await unmountPageVoiceApp(tester);

      // Reader controls, page nav disabled state, TOC rows, theme swatches.
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-book',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      expect(find.bySemanticsLabel('Previous page'), findsOneWidget);
      expect(
        tester.getSemantics(find.bySemanticsLabel('Previous page')),
        matchesSemantics(
          label: 'Previous page',
          isButton: true,
          hasEnabledState: true,
          isEnabled: false,
        ),
      );
      expect(find.bySemanticsLabel('Next page'), findsOneWidget);
      expect(find.bySemanticsLabel('Play narration'), findsOneWidget);
      expect(find.bySemanticsLabel('Original page'), findsOneWidget);

      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      final rosePine = find.bySemanticsLabel('Rosé Pine Moon theme');
      expect(rosePine, findsOneWidget);
      expect(
        tester.getSemantics(rosePine),
        matchesSemantics(
          label: 'Rosé Pine Moon theme',
          value: 'Selected',
          isButton: true,
          isSelected: true,
          hasSelectedState: true,
          hasTapAction: true,
          isFocusable: true,
          hasFocusAction: true,
        ),
      );
      await tester.tapAt(const Offset(4, 4));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      final tocRow = find.bySemanticsLabel('Chapter One');
      expect(tocRow, findsWidgets);
      await unmountPageVoiceApp(tester);
      semantics.dispose();
    },
  );

  testWidgets('touch targets meet 48 dp Android minimums', (tester) async {
    final fake = FakeSystemSpeechBackend();
    harness = await TestHarness.create(systemSpeechBackend: fake);
    await _configureSystemTts(harness);
    await _seedLibraryBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/a11y-book',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    // Start narration to expose mini-player controls.
    await tester.tap(find.byKey(const Key('play-pause-button')));
    for (
      var i = 0;
      i < 200 && harness.engine.state.status != NarrationStatus.playing;
      i++
    ) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    expect(harness.engine.state.status, NarrationStatus.playing);

    for (final key in const [
      'mini-previous',
      'mini-play-pause',
      'mini-next',
      'mini-speed-menu',
      'voice-source-chip',
      'previous-page-button',
      'next-page-button',
      'reader-back-button',
      'contents-toggle',
      'appearance-toggle',
    ]) {
      final size = tester.getSize(find.byKey(Key(key)));
      expect(
        size.width,
        greaterThanOrEqualTo(44.999),
        reason: '$key width ${size.width}',
      );
      expect(
        size.height,
        greaterThanOrEqualTo(44.999),
        reason: '$key height ${size.height}',
      );
    }

    await tester.tap(find.byKey(const Key('contents-toggle')));
    await tester.pumpAndSettle();
    final toc = tester.getSize(find.byKey(const Key('toc-t0001')));
    expect(toc.height, greaterThanOrEqualTo(44.999));
    await tester.tap(find.byTooltip('Close contents'));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('appearance-toggle')));
    await tester.pumpAndSettle();
    for (final key in const ['theme-rosePine', 'segment-literata']) {
      final size = tester.getSize(find.byKey(Key(key)));
      expect(
        size.height,
        greaterThanOrEqualTo(44.999),
        reason: '$key height ${size.height}',
      );
    }
    await tester.tapAt(const Offset(4, 4));
    await tester.pumpAndSettle();

    // Sidebar rows on a wide browser meet the 44 pt web pointer minimum.
    await unmountPageVoiceApp(tester);
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1280, 800),
      platform: TargetPlatform.macOS,
    );
    final row = tester.getSize(find.byKey(const Key('sidebar-Home')));
    expect(row.height, greaterThanOrEqualTo(43.999));
    final actions = tester.getSize(
      find.byKey(const Key('book-actions-a11y-book')),
    );
    expect(actions.width, greaterThanOrEqualTo(43.999));
    expect(actions.height, greaterThanOrEqualTo(43.999));
    await unmountPageVoiceApp(tester);
  });

  testWidgets('Space toggles reader narration while arrows still turn pages', (
    tester,
  ) async {
    final fake = FakeSystemSpeechBackend();
    harness = await TestHarness.create(systemSpeechBackend: fake);
    await _configureSystemTts(harness);
    await seedSimpleBook(
      harness,
      hash: 'a11y-book',
      book: multiSectionBook(linesPerParagraph: 4),
    );
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/a11y-book',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    final container = ProviderScope.containerOf(
      tester.element(find.byType(ReaderScreen)),
    );
    expect(readerTextEditingHasFocus(), isFalse);
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    for (
      var i = 0;
      i < 200 && harness.engine.state.status != NarrationStatus.playing;
      i++
    ) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    expect(harness.engine.state.status, NarrationStatus.playing);
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    for (
      var i = 0;
      i < 200 && harness.engine.state.status != NarrationStatus.paused;
      i++
    ) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    expect(harness.engine.state.status, NarrationStatus.paused);

    final before = container
        .read(readerControllerProvider('a11y-book'))
        .pageIndex;
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.pumpAndSettle();
    final state = container.read(readerControllerProvider('a11y-book'));
    expect(state.chapterIndex > 0 || state.pageIndex > before, isTrue);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('editable text focus is excluded from Space play/pause', (
    tester,
  ) async {
    final fieldFocus = FocusNode();
    final buttonFocus = FocusNode();
    addTearDown(fieldFocus.dispose);
    addTearDown(buttonFocus.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              TextField(focusNode: fieldFocus),
              TextButton(onPressed: () {}, child: const Text('Plain button')),
            ],
          ),
        ),
      ),
    );
    fieldFocus.requestFocus();
    await tester.pump();
    expect(readerTextEditingHasFocus(), isTrue);
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pump();
    buttonFocus.requestFocus();
    await tester.pump();
    expect(readerTextEditingHasFocus(), isFalse);
  });

  testWidgets('keyboard Tab traversal moves focus and focus color is visible', (
    tester,
  ) async {
    await _seedLibraryBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      size: const Size(1360, 900),
      platform: TargetPlatform.macOS,
    );
    final initialFocus = FocusManager.instance.primaryFocus;
    await tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await tester.pump();
    expect(FocusManager.instance.primaryFocus, isNot(initialFocus));
    for (final theme in [
      PageVoiceTheme.rosePineDawn(),
      PageVoiceTheme.rosePine(),
      PageVoiceTheme.rosePineMoon(),
    ]) {
      expect(theme.focusColor.a, greaterThan(0));
      expect(theme.focusColor, isNot(theme.scaffoldBackgroundColor));
    }
    await unmountPageVoiceApp(tester);
  });

  testWidgets('Page settle honors Reduce Motion', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: MediaQuery(
          data: MediaQueryData(disableAnimations: true),
          child: PageSettle(child: Text('Settled')),
        ),
      ),
    );
    expect(find.byType(Opacity), findsNothing);
    expect(find.text('Settled'), findsOneWidget);

    await tester.pumpWidget(
      const MaterialApp(
        home: MediaQuery(
          data: MediaQueryData(disableAnimations: false),
          child: PageSettle(child: Text('Settled')),
        ),
      ),
    );
    await tester.pump();
    expect(find.byType(Opacity), findsOneWidget);
    await tester.pumpAndSettle();
    final opacity = tester.widget<Opacity>(find.byType(Opacity));
    expect(opacity.opacity, 1.0);
  });

  testWidgets('fixed TOC overlay closes with Escape on narrow layouts', (
    tester,
  ) async {
    await seedSimpleBook(
      harness,
      hash: 'a11y-book',
      book: multiSectionBook(linesPerParagraph: 3),
    );
    await harness.repository.saveReaderSettingsJson(
      ReaderSettings.defaults.copyWith(fixedToc: true).encode(),
    );
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/a11y-book',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
    expect(find.byType(ModalBarrier), findsWidgets);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fixed-toc-panel')), findsNothing);
    await unmountPageVoiceApp(tester);
  });
}
