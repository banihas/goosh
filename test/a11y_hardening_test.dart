import 'dart:ui' show SemanticsFlag, Tristate;

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/config/app_config.dart';
import 'package:pagevoice/features/reader/reader_settings.dart';
import 'package:pagevoice/features/tts/narration_crossfade.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/narration_timeline.dart';
import 'package:pagevoice/features/sync/sync_controller.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/ui/controls.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/fake_sync.dart';
import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

Future<void> _seedAccessibleBook(
  TestHarness harness, {
  String hash = 'a11y-hardening',
}) async {
  final book = simpleBook(
    title: 'Accessible Book',
    author: 'Ada Reader',
    chaptersToParagraphs: {
      'Chapter One': [
        longParagraph('Alpha', lines: 8),
        'First sentence here. Second sentence follows. Third sentence closes.',
      ],
      'Chapter Two': [longParagraph('Bravo', lines: 6)],
    },
  );
  await seedSimpleBook(harness, hash: hash, book: book);
  final paragraphs = await harness.repository.getParagraphs(hash);
  await harness.repository.saveReadingPosition(
    bookId: hash,
    chapterId: paragraphs[1].chapterId,
    paragraphId: paragraphs[1].id,
    charOffset: 0,
    percent: 0.25,
    finished: false,
  );
  await harness.repository.saveListeningPosition(
    bookId: hash,
    chapterId: paragraphs[2].chapterId,
    paragraphId: paragraphs[2].id,
    charOffset: 8,
    percent: 0.42,
  );
}

Future<void> _configureSystemTts(TestHarness harness) {
  return harness.repository.saveTtsSettingsJson(
    const TtsSettings(
      providerId: kSystemTtsProviderId,
      voiceId: 'voice-one',
      speed: 1.0,
    ).encode(),
  );
}

Future<void> _pumpUntil(
  WidgetTester tester,
  bool Function() condition, {
  String reason = 'condition',
  int maxTicks = 400,
}) async {
  for (var i = 0; i < maxTicks && !condition(); i++) {
    await tester.pump(const Duration(milliseconds: 10));
  }
  expect(condition(), isTrue, reason: 'Timed out waiting for $reason');
  await tester.pump(const Duration(milliseconds: 10));
}

bool _focusInsideType(Type type) {
  final focusContext = FocusManager.instance.primaryFocus?.context;
  if (focusContext == null) return false;
  var found = false;
  if (focusContext.widget.runtimeType == type) return true;
  focusContext.visitAncestorElements((element) {
    if (element.widget.runtimeType == type) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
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
    'forced RTL shell, library, settings, speech, and reader render without overflow',
    (tester) async {
      await _seedAccessibleBook(harness);
      await _configureSystemTts(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        size: const Size(1280, 800),
        platform: TargetPlatform.macOS,
        textDirection: TextDirection.rtl,
      );
      expect(tester.takeException(), isNull);
      // The sidebar spine sits on the start (right) edge in RTL.
      final sidebar = tester.getRect(find.byKey(const Key('sidebar-spine')));
      expect(sidebar.right, closeTo(1280, 1));
      expect(find.byKey(const Key('continue-reading-row')), findsOneWidget);
      expect(find.byKey(const Key('continue-listening-row')), findsOneWidget);
      for (final key in const [
        'continue-resume-reading',
        'continue-resume-listening',
      ]) {
        final rect = tester.getRect(find.byKey(Key(key)));
        expect(rect.left, greaterThanOrEqualTo(0));
        expect(rect.right, lessThanOrEqualTo(1280));
      }

      await tester.tap(find.byKey(const Key('sidebar-Library')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('Library'), findsWidgets);

      await tester.tap(find.byKey(const Key('sidebar-Settings')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const Key('settings-speech-tile')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const Key('speech-back-button')));
      await tester.pumpAndSettle();
      await unmountPageVoiceApp(tester);

      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-hardening',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
        textDirection: TextDirection.rtl,
      );
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
      // Listening ribbon anchors to the end (left) edge in RTL.
      final ribbon = tester.getRect(find.byKey(const Key('listening-ribbon')));
      expect(ribbon.left, closeTo(0, 1));
      // Reading text aligns to start rather than hard-coded left.
      final selectable = tester.widgetList<SelectableText>(
        find.byType(SelectableText),
      );
      expect(selectable, isNotEmpty);
      expect(
        selectable.every(
          (widget) =>
              widget.textAlign == null ||
              widget.textAlign == TextAlign.start ||
              widget.textAlign == TextAlign.center,
        ),
        isTrue,
      );

      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('contents-segment')), findsOneWidget);
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.byKey(const Key('reading-ruler-switch')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.text('Appearance'), findsNothing);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'narrow 320 px at 200% text scale keeps overlays and controls wrap-safe',
    (tester) async {
      await _seedAccessibleBook(harness);
      await _configureSystemTts(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      expect(tester.takeException(), isNull);
      final readingRow = tester.getRect(
        find.byKey(const Key('continue-resume-reading')),
      );
      final listeningRow = tester.getRect(
        find.byKey(const Key('continue-resume-listening')),
      );
      for (final rect in [readingRow, listeningRow]) {
        expect(rect.left, greaterThanOrEqualTo(0));
        expect(rect.right, lessThanOrEqualTo(320));
      }
      await unmountPageVoiceApp(tester);

      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-hardening',
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      expect(tester.takeException(), isNull);

      // Appearance sheet: every control scroll-reachable with no overflow.
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      for (final key in const [
        'font-size-slider',
        'line-height-slider',
        'reading-mode-segment',
        'paragraph-spacing-slider',
        'measure-chars-slider',
        'reading-ruler-switch',
      ]) {
        await tester.ensureVisible(find.byKey(Key(key)));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull, reason: key);
      }
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.text('Appearance'), findsNothing);
      expect(
        FocusManager.instance.primaryFocus?.debugLabel,
        'AppearanceToggle',
      );

      // Search sheet.
      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reader-search-menu-item')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.enterText(
        find.byKey(const Key('in-book-search-field')),
        'sentence',
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('reader-search-result-0')), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('in-book-search-field')), findsNothing);

      // Export sheet.
      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reader-export-menu-item')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.byKey(const Key('export-save-button')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('export-preview')), findsNothing);

      // Text Filter sheet and the segmented tab control at 2x text scale.
      await tester.tap(find.byKey(const Key('reader-more-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('text-filter-menu-item')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('text-filter-sheet')), findsOneWidget);
      await tester.tap(find.byKey(const Key('text-filter-tab-margins')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(
        find.byKey(const Key('margin-bottom-control')),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const Key('text-filter-close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('text-filter-sheet')), findsNothing);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'library dialogs and ribbon transport fit 320 px at 200% scale and restore focus',
    (tester) async {
      await _seedAccessibleBook(harness);
      await _configureSystemTts(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/library',
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const Key('book-actions-a11y-hardening')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('book-action-edit')));
      await tester.pumpAndSettle();
      expect(find.text('Edit book details'), findsOneWidget);
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('metadata-save')), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.text('Edit book details'), findsNothing);
      await unmountPageVoiceApp(tester);

      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-hardening',
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      await tester.tap(find.byKey(const Key('listening-ribbon')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('ribbon-transport-panel')), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.byKey(const Key('ribbon-play-pause')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('ribbon-transport-panel')), findsNothing);
      expect(FocusManager.instance.primaryFocus?.debugLabel, 'ListeningRibbon');
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'speech settings and sync screens fit 320 px at 200% text scale',
    (tester) async {
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/speech',
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
      );
      expect(tester.takeException(), isNull);
      await tester.scrollUntilVisible(
        find.byKey(const Key('speech-clear-cache')),
        400,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('Clear narration cache'), findsOneWidget);
      await unmountPageVoiceApp(tester);

      final gateway = FakeSyncGateway();
      final auth = FakeSyncAuthGateway();
      addTearDown(auth.dispose);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/sync',
        size: const Size(320, 640),
        platform: TargetPlatform.android,
        textScale: 2.0,
        config: const AppConfig(
          supabaseUrl: 'http://127.0.0.1:54321',
          supabaseAnonKey: 'test-anon-key',
        ),
        extraOverrides: [
          syncAuthGatewayProvider.overrideWithValue(auth),
          syncGatewayProvider.overrideWithValue(gateway),
          syncDebounceDurationProvider.overrideWithValue(
            const Duration(milliseconds: 120),
          ),
        ],
      );
      expect(tester.takeException(), isNull);
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.scrollUntilVisible(
        find.byKey(const Key('sync-send-code')),
        400,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'contents overlays trap focus, hide background semantics, close on Escape, and restore focus',
    (tester) async {
      await _seedAccessibleBook(harness);
      await harness.repository.saveReaderSettingsJson(
        ReaderSettings.defaults.copyWith(fixedToc: true).encode(),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-hardening',
        size: const Size(420, 760),
        platform: TargetPlatform.android,
      );
      final semantics = tester.ensureSemantics();
      expect(find.byKey(const Key('fixed-toc-panel')), findsOneWidget);
      expect(
        FocusManager.instance.primaryFocus?.nearestScope?.debugLabel,
        'ContentsOverlay',
      );
      // Background reader controls are removed from the semantics tree.
      expect(find.semantics.byLabel('Play narration').evaluate(), isEmpty);
      expect(find.semantics.byLabel('Contents').evaluate(), isNotEmpty);
      for (var i = 0; i < 12; i++) {
        await tester.sendKeyEvent(LogicalKeyboardKey.tab);
        await tester.pump();
        expect(
          FocusManager.instance.primaryFocus?.nearestScope?.debugLabel,
          'ContentsOverlay',
        );
      }
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('fixed-toc-panel')), findsNothing);
      expect(FocusManager.instance.primaryFocus?.debugLabel, 'ContentsToggle');
      expect(find.semantics.byLabel('Play narration').evaluate(), isNotEmpty);
      semantics.dispose();
      await unmountPageVoiceApp(tester);

      // Wide desktop contents overlay behaves as a focus-trapped modal too.
      await harness.repository.saveReaderSettingsJson(
        ReaderSettings.defaults.encode(),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-hardening',
        size: const Size(1280, 820),
        platform: TargetPlatform.macOS,
      );
      final desktopSemantics = tester.ensureSemantics();
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      expect(
        FocusManager.instance.primaryFocus?.nearestScope?.debugLabel,
        'ContentsOverlay',
      );
      expect(find.semantics.byLabel('Play narration').evaluate(), isEmpty);
      for (var i = 0; i < 10; i++) {
        await tester.sendKeyEvent(LogicalKeyboardKey.tab);
        await tester.pump();
        expect(
          FocusManager.instance.primaryFocus?.nearestScope?.debugLabel,
          'ContentsOverlay',
        );
      }
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(FocusManager.instance.primaryFocus?.debugLabel, 'ContentsToggle');
      expect(find.semantics.byLabel('Play narration').evaluate(), isNotEmpty);
      desktopSemantics.dispose();
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'modal sheets and dialogs trap focus, close on Escape, and restore focus',
    (tester) async {
      await _seedAccessibleBook(harness);
      await _configureSystemTts(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/a11y-hardening',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      await tester.tap(find.byKey(const Key('appearance-toggle')));
      await tester.pumpAndSettle();
      expect(find.text('Appearance'), findsOneWidget);
      for (var i = 0; i < 8; i++) {
        await tester.sendKeyEvent(LogicalKeyboardKey.tab);
        await tester.pump();
        expect(
          FocusManager.instance.primaryFocus?.debugLabel,
          isNot('ContentsToggle'),
        );
      }
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.text('Appearance'), findsNothing);
      expect(
        FocusManager.instance.primaryFocus?.debugLabel,
        'AppearanceToggle',
      );

      // Note editor dialog from Contents: focus stays in the dialog and Escape
      // dismisses it without saving.
      await tester.tap(find.byKey(const Key('contents-toggle')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Notes'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('add-note-button')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('note-editor-field')), findsOneWidget);
      for (var i = 0; i < 6; i++) {
        await tester.sendKeyEvent(LogicalKeyboardKey.tab);
        await tester.pump();
        expect(_focusInsideType(AlertDialog), isTrue);
      }
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('note-editor-field')), findsNothing);
      await tester.tap(find.byTooltip('Close contents'));
      await tester.pumpAndSettle();
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('reader exposes paragraph text and headings through semantics', (
    tester,
  ) async {
    await _seedAccessibleBook(harness);
    final semantics = tester.ensureSemantics();
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/a11y-hardening',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    expect(
      tester.getSize(find.byKey(const Key('reader-chapter-title'))).width,
      greaterThan(80),
      reason: 'phone width should stack actions so the chapter title fits',
    );
    expect(
      find.semantics.byLabel(RegExp('Alpha sentence number 0')).evaluate(),
      isNotEmpty,
    );
    expect(find.semantics.byLabel('Chapter One').evaluate(), isNotEmpty);
    final headings = find.semantics
        .byFlag(SemanticsFlag.isHeader)
        .evaluate()
        .map((node) => node.label)
        .toList();
    expect(headings, contains('Chapter One'));
    // Custom icon buttons and ribbon/tick controls stay keyboard-focusable
    // in the semantics tree (and therefore in Flutter web's DOM tab order).
    for (final label in const [
      'Play narration',
      'Original page',
      'Clear desk',
      'Contents',
      'Next page',
      'Listening position',
      'Listen from sentence 1',
    ]) {
      final nodes = find.semantics.byLabel(label).evaluate();
      expect(nodes, isNotEmpty, reason: '$label node');
      expect(
        nodes.any(
          (node) =>
              node.getSemanticsData().flagsCollection.isFocused !=
              Tristate.none,
        ),
        isTrue,
        reason: '$label should be focusable',
      );
    }
    semantics.dispose();
    await unmountPageVoiceApp(tester);
  });

  testWidgets('narration state changes are announced through one live region', (
    tester,
  ) async {
    final fake = FakeSystemSpeechBackend();
    harness = await TestHarness.create(systemSpeechBackend: fake);
    await _configureSystemTts(harness);
    await _seedAccessibleBook(harness);
    final semantics = tester.ensureSemantics();
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/a11y-hardening',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    await tester.tap(find.byKey(const Key('play-pause-button')));
    await _pumpUntil(
      tester,
      () => harness.engine.state.status == NarrationStatus.playing,
      reason: 'narration started',
    );
    await tester.pump(const Duration(milliseconds: 20));
    expect(
      find.semantics.byLabel(RegExp(r'^Narration playing')).evaluate(),
      hasLength(1),
    );
    await tester.tap(find.byKey(const Key('play-pause-button')));
    await _pumpUntil(
      tester,
      () => harness.engine.state.status == NarrationStatus.paused,
      reason: 'narration paused',
    );
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.semantics.byLabel('Narration paused').evaluate(), hasLength(1));
    await tester.tap(find.byKey(const Key('mini-stop')));
    await _pumpUntil(
      tester,
      () => harness.engine.state.status == NarrationStatus.idle,
      reason: 'narration stopped',
    );
    await tester.pump(const Duration(milliseconds: 20));
    expect(
      find.semantics.byLabel('Narration stopped').evaluate(),
      hasLength(1),
    );
    semantics.dispose();
    await unmountPageVoiceApp(tester);
  });

  testWidgets('timeline mirrors tap and arrow direction under RTL', (
    tester,
  ) async {
    var jumped = -1;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Directionality(
            textDirection: TextDirection.rtl,
            child: StatefulBuilder(
              builder: (context, setState) {
                return SizedBox(
                  width: 300,
                  height: 80,
                  child: NarrationTimeline(
                    sentenceCount: 5,
                    sentenceIndex: jumped < 0 ? 0 : jumped,
                    onJumpToSentence: (index) => setState(() => jumped = index),
                  ),
                );
              },
            ),
          ),
        ),
      ),
    );
    final rect = tester.getRect(find.byType(NarrationTimeline));
    // In RTL the timeline starts at the right edge, so tapping 25% from the
    // left maps to ~75% progress (index 3 of 4).
    await tester.tapAt(Offset(rect.left + rect.width * 0.25, rect.center.dy));
    await tester.pump();
    expect(jumped, 3);
  });

  testWidgets('PageVoiceFocusRing paints around a focused descendant', (
    tester,
  ) async {
    final focusNode = FocusNode();
    addTearDown(focusNode.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: PageVoiceFocusRing(
              child: TextButton(
                focusNode: focusNode,
                onPressed: () {},
                child: const Text('Action'),
              ),
            ),
          ),
        ),
      ),
    );
    Iterable<CustomPaint> paints() => tester.widgetList<CustomPaint>(
      find.descendant(
        of: find.byType(PageVoiceFocusRing),
        matching: find.byType(CustomPaint),
      ),
    );
    expect(paints().any((paint) => paint.foregroundPainter != null), isFalse);
    focusNode.requestFocus();
    await tester.pump();
    expect(paints().any((paint) => paint.foregroundPainter != null), isTrue);
  });

  testWidgets(
    'Reduce Motion resolves dialog animation and narration crossfade to instant cuts',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: MediaQuery(
            data: const MediaQueryData(disableAnimations: true),
            child: Builder(
              builder: (context) {
                expect(PageVoiceMotion.reduced(context), isTrue);
                final style = PageVoiceMotion.dialogAnimationStyle(context);
                expect(style, isNotNull);
                expect(style!.duration, Duration.zero);
                return const SizedBox.shrink();
              },
            ),
          ),
        ),
      );
      expect(tester.takeException(), isNull);

      await tester.pumpWidget(
        MaterialApp(
          home: MediaQuery(
            data: const MediaQueryData(disableAnimations: false),
            child: Builder(
              builder: (context) {
                expect(PageVoiceMotion.reduced(context), isFalse);
                expect(PageVoiceMotion.dialogAnimationStyle(context), isNull);
                return const SizedBox.shrink();
              },
            ),
          ),
        ),
      );
      expect(tester.takeException(), isNull);

      Widget crossfade({required bool reduced, required String text}) =>
          MaterialApp(
            home: MediaQuery(
              data: MediaQueryData(disableAnimations: reduced),
              child: Scaffold(
                body: NarrationCrossfadeText(
                  text: text,
                  duration: const Duration(milliseconds: 160),
                  style: const TextStyle(),
                ),
              ),
            ),
          );

      await tester.pumpWidget(crossfade(reduced: true, text: 'first'));
      await tester.pumpWidget(crossfade(reduced: true, text: 'second'));
      await tester.pump();
      expect(find.text('second'), findsOneWidget);
      expect(find.text('first'), findsNothing);

      await tester.pumpWidget(crossfade(reduced: false, text: 'first'));
      await tester.pumpAndSettle();
      await tester.pumpWidget(crossfade(reduced: false, text: 'second'));
      await tester.pump();
      expect(find.text('second'), findsOneWidget);
      expect(find.text('first'), findsOneWidget);
      await tester.pumpAndSettle();
      expect(find.text('first'), findsNothing);
    },
  );
}
