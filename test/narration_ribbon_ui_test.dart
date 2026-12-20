import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

ExtractionResult _ribbonBook() {
  final filler = List.filled(6, 'word').join(' ');
  return simpleBook(
    title: 'Ribbon Book',
    chaptersToParagraphs: {
      'Chapter One': [
        'First sentence $filler ends here. '
            'Second sentence $filler ends here. '
            'Third sentence $filler ends here.',
        'Another paragraph one. Another paragraph two.',
      ],
      'Chapter Two': ['Last chapter sentence one. Last chapter sentence two.'],
    },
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

Future<void> _focusNodeWithLabel(
  WidgetTester tester,
  Finder descendant,
  String debugLabel,
) async {
  final candidates = <Focus>[
    ...tester.widgetList<Focus>(
      find.descendant(of: descendant, matching: find.byType(Focus)),
    ),
    ...tester.widgetList<Focus>(
      find.ancestor(of: descendant, matching: find.byType(Focus)),
    ),
  ];
  final focusWidget = candidates.firstWhere(
    (widget) => widget.focusNode?.debugLabel == debugLabel,
    orElse: () => throw StateError('No Focus with $debugLabel found'),
  );
  focusWidget.focusNode!.requestFocus();
  await tester.pump();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  late TestHarness harness;
  late FakeSystemSpeechBackend fake;

  setUp(() async {
    fake = FakeSystemSpeechBackend();
    harness = await TestHarness.create(systemSpeechBackend: fake);
    await _configureSystemTts(harness);
    await seedSimpleBook(harness, hash: 'ribbon-book', book: _ribbonBook());
  });

  tearDown(() async {
    await harness.dispose();
  });

  Future<void> pumpReader(
    WidgetTester tester, {
    Size size = const Size(420, 840),
    TargetPlatform platform = TargetPlatform.android,
    double textScale = 1.0,
  }) {
    return pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/ribbon-book',
      size: size,
      platform: platform,
      textScale: textScale,
    );
  }

  testWidgets(
    'Listening Ribbon exposes slider semantics, keyboard seeking, ribbon panel listen/pause/stop, and drag seek',
    (tester) async {
      final semantics = tester.ensureSemantics();
      await pumpReader(
        tester,
        size: const Size(1280, 860),
        platform: TargetPlatform.macOS,
      );
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final ribbon = find.byKey(const Key('listening-ribbon'));
      expect(ribbon, findsOneWidget);
      expect(find.bySemanticsLabel('Listening position'), findsOneWidget);
      final ribbonSize = tester.getSize(ribbon);
      expect(ribbonSize.width, greaterThanOrEqualTo(43.999));
      expect(ribbonSize.height, greaterThanOrEqualTo(43.999));

      // Keyboard slider semantics: arrows step sentences, Home/End go edges.
      await _focusNodeWithLabel(
        tester,
        find.byKey(const Key('listening-ribbon-track')),
        'ListeningRibbon',
      );
      final initial = container.read(readerControllerProvider('ribbon-book'));
      expect(initial.listeningSentenceCount, greaterThan(2));
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.pumpAndSettle();
      var state = container.read(readerControllerProvider('ribbon-book'));
      expect(state.listeningSentenceIndex, initial.listeningSentenceIndex + 1);
      await tester.sendKeyEvent(LogicalKeyboardKey.end);
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider('ribbon-book'));
      expect(state.listeningSentenceIndex, state.listeningSentenceCount - 1);
      await tester.sendKeyEvent(LogicalKeyboardKey.home);
      await tester.pumpAndSettle();
      state = container.read(readerControllerProvider('ribbon-book'));
      expect(state.listeningSentenceIndex, 0);

      // Tap opens the compact ribbon transport.
      final bookmark = state.narrationBookmark!;
      await tester.tap(ribbon);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('ribbon-transport-panel')), findsOneWidget);
      expect(find.text('Listen from here'), findsOneWidget);
      expect(
        find.byKey(const Key('ribbon-transport-progress')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('ribbon-play-pause')), findsOneWidget);
      expect(find.byKey(const Key('ribbon-transport-excerpt')), findsOneWidget);

      // Listen from here starts narration at the listening anchor.
      await tester.tap(find.byKey(const Key('ribbon-listen-from-here')));
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.isNotEmpty,
        reason: 'ribbon listen started narration',
      );
      expect(
        harness.engine.state.currentSegment?.paragraphId,
        bookmark.paragraphId,
      );

      // Pause/resume from the ribbon panel.
      expect(find.text('Pause'), findsOneWidget);
      await tester.tap(find.byKey(const Key('ribbon-play-pause')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.paused,
        reason: 'ribbon pause',
      );
      expect(find.text('Resume'), findsOneWidget);
      await tester.tap(find.byKey(const Key('ribbon-play-pause')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'ribbon resume',
      );

      // Stop ends the session cleanly.
      await tester.tap(find.byKey(const Key('ribbon-stop')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.idle,
        reason: 'ribbon stop',
      );
      expect(harness.engine.state.bookId, isNull);
      await tester.tap(find.byKey(const Key('ribbon-transport-close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('ribbon-transport-panel')), findsNothing);

      // Dragging along the ribbon track jumps to a corresponding sentence
      // (single-pointer alternative exists in the timeline).
      final beforeDrag = container
          .read(readerControllerProvider('ribbon-book'))
          .listeningSentenceIndex;
      await tester.drag(
        find.byKey(const Key('listening-ribbon-track')),
        const Offset(0, 240),
      );
      await tester.pumpAndSettle();
      final afterDrag = container
          .read(readerControllerProvider('ribbon-book'))
          .listeningSentenceIndex;
      expect(afterDrag, isNot(beforeDrag));
      await unmountPageVoiceApp(tester);
      semantics.dispose();
    },
  );

  testWidgets(
    'sentence gutter ticks label/start narration and expose active state and accessible targets',
    (tester) async {
      await pumpReader(tester);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final tick2 = find.byKey(const Key('sentence-tick-p000002-2'));
      final tick3 = find.byKey(const Key('sentence-tick-p000002-3'));
      expect(tick2, findsOneWidget);
      expect(tick3, findsOneWidget);
      expect(find.byTooltip('Listen from sentence 2'), findsOneWidget);
      for (final finder in [tick2, tick3]) {
        final size = tester.getSize(finder);
        expect(size.width, greaterThanOrEqualTo(43.999));
        expect(size.height, greaterThanOrEqualTo(43.999));
      }

      // Hover/focus tooltip label.
      await _focusNodeWithLabel(tester, tick2, 'Listen from sentence 2');
      await tester.pump(const Duration(milliseconds: 200));
      expect(find.text('Listen from sentence 2'), findsWidgets);

      // Tapping a tick starts narration at that exact sentence.
      await tester.tap(tick2);
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.currentSegment?.paragraphId == 'p000002' &&
            fake.speaks.isNotEmpty,
        reason: 'tick started second sentence',
      );
      expect(fake.speaks.last.text, startsWith('Second sentence'));
      final state = container.read(readerControllerProvider('ribbon-book'));
      expect(state.narrationBookmark!.paragraphId, 'p000002');
      expect(state.narrationBookmark!.startOffset, greaterThan(0));
      expect(state.narrationHighlight?.paragraphId, 'p000002');
      await tester.pump();
      final tick2Semantics = tester.getSemantics(tick2);
      expect(tick2Semantics.label, contains('Listen from sentence 2'));
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'J/K step sentences, Space toggles narration, and Clear desk hides/reveals chrome by keyboard and edges',
    (tester) async {
      await pumpReader(tester);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      // Idle J/K move the listening anchor by sentence.
      await tester.sendKeyEvent(LogicalKeyboardKey.keyK);
      await tester.pumpAndSettle();
      expect(
        container
            .read(readerControllerProvider('ribbon-book'))
            .listeningSentenceIndex,
        1,
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.keyJ);
      await tester.pumpAndSettle();
      expect(
        container
            .read(readerControllerProvider('ribbon-book'))
            .listeningSentenceIndex,
        0,
      );

      await tester.sendKeyEvent(LogicalKeyboardKey.space);
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'Space started narration',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.keyK);
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.currentSegment?.paragraphId == 'p000002',
        reason: 'K stepped to next sentence while playing',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.space);
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.paused,
        reason: 'Space paused narration',
      );
      expect(find.byKey(const Key('narration-mini-player')), findsOneWidget);

      // Clear desk via F hides top bar, footer, and transport chrome.
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-book-title')), findsNothing);
      expect(find.byKey(const Key('reader-footer-page')), findsNothing);
      expect(find.byKey(const Key('narration-mini-player')), findsNothing);
      expect(find.byKey(const Key('clear-desk-running-head')), findsOneWidget);
      expect(find.byKey(const Key('clear-desk-hint-text')), findsOneWidget);
      expect(find.byKey(const Key('listening-ribbon')), findsOneWidget);
      expect(find.byKey(const Key('sentence-gutter-p000002')), findsOneWidget);

      // Tapping the top edge reveals chrome again without leaving focus mode.
      await tester.tapAt(const Offset(210, 4));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
      expect(find.byKey(const Key('clear-desk-running-head')), findsNothing);

      // F toggles focus mode off; F again enters; Esc reveals/exits.
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-book-title')), findsNothing);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-book-title')), findsOneWidget);

      // Bottom edge reveal works as well.
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-book-title')), findsNothing);
      await tester.tapAt(const Offset(210, 836));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
      expect(find.byKey(const Key('clear-desk-running-head')), findsNothing);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'transport timeline keyboard/tap jumps, elapsed/remaining, Stop, 3x device speed, sleep, and repeat',
    (tester) async {
      await pumpReader(tester);
      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.isNotEmpty,
        reason: 'narration started',
      );
      expect(find.byKey(const Key('narration-mini-player')), findsOneWidget);
      final timeline = find.byKey(const Key('narration-timeline'));
      expect(timeline, findsOneWidget);
      final elapsed = tester
          .widget<Text>(find.byKey(const Key('transport-elapsed')))
          .data!;
      final remaining = tester
          .widget<Text>(find.byKey(const Key('transport-remaining')))
          .data!;
      expect(elapsed, isNotEmpty);
      expect(remaining, endsWith('left'));
      expect(find.textContaining('Paragraph 1 of'), findsOneWidget);
      expect(find.byKey(const Key('transport-excerpt')), findsOneWidget);

      // Keyboard slider semantics.
      await _focusNodeWithLabel(tester, timeline, 'NarrationTimeline');
      final count = harness.engine.state.sentenceCount;
      expect(count, greaterThan(2));
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
      await _pumpUntil(
        tester,
        () => harness.engine.state.sentenceIndex == 1,
        reason: 'timeline arrow right',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.end);
      await _pumpUntil(
        tester,
        () => harness.engine.state.sentenceIndex == count - 1,
        reason: 'timeline End',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.home);
      await _pumpUntil(
        tester,
        () => harness.engine.state.sentenceIndex == 0,
        reason: 'timeline Home',
      );

      // Tap-to-position jumps directly (single-pointer, never drag-only).
      final rect = tester.getRect(timeline);
      await tester.tapAt(Offset(rect.left + rect.width * 0.75, rect.center.dy));
      await _pumpUntil(
        tester,
        () => harness.engine.state.sentenceIndex > 0,
        reason: 'timeline tap jump',
      );

      // Device speed menu exposes >2x and updates playback mid-session.
      await tester.tap(find.byKey(const Key('mini-speed-menu')));
      await tester.pumpAndSettle();
      expect(find.text('2.5x speed'), findsOneWidget);
      expect(find.text('3.0x speed'), findsOneWidget);
      await tester.tap(find.text('3.0x speed'));
      await tester.pumpAndSettle();
      await _pumpUntil(
        tester,
        () => harness.engine.state.speed == 3.0,
        reason: '3x speed applied',
      );
      expect(fake.speaks.last.speed, 3.0);
      expect(find.text('3.0x'), findsOneWidget);

      // Sleep timer menu and visible active state.
      await tester.tap(find.byKey(const Key('mini-sleep-menu')));
      await tester.pumpAndSettle();
      for (final label in const [
        '5 minutes',
        '10 minutes',
        '15 minutes',
        '30 minutes',
        'End of sentence',
        'End of chapter',
      ]) {
        expect(find.text(label), findsWidgets);
      }
      await tester.tap(find.text('End of sentence').last);
      await tester.pumpAndSettle();
      expect(harness.engine.state.sleepTimer, SleepTimerMode.endOfSentence);
      expect(find.text('Sentence end'), findsOneWidget);

      // Repeat menu and visible active state.
      await tester.tap(find.byKey(const Key('mini-repeat-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Sentence').last);
      await tester.pumpAndSettle();
      expect(harness.engine.state.repeatMode, NarrationRepeatMode.sentence);
      expect(find.text('Sentence'), findsOneWidget);
      // Turn repeat and sleep back off before stopping.
      await tester.tap(find.byKey(const Key('mini-repeat-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Off').last);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('mini-sleep-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Off').last);
      await tester.pumpAndSettle();

      // Stop ends the session and hides the transport.
      await tester.tap(find.byKey(const Key('mini-stop')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.idle,
        reason: 'Stop ended narration',
      );
      expect(find.byKey(const Key('narration-mini-player')), findsNothing);
      expect(harness.engine.state.bookId, isNull);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'narrow 320px 200% text scale Clear desk and transport are wrap-safe without overflow',
    (tester) async {
      await pumpReader(tester, size: const Size(320, 640), textScale: 2.0);
      expect(tester.takeException(), isNull);
      await tester.sendKeyEvent(LogicalKeyboardKey.space);
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'started narration at 200% scale',
      );
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('narration-mini-player')), findsOneWidget);
      await tester.tap(find.byKey(const Key('mini-stop')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.idle,
        reason: 'stopped narration',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.keyF);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('clear-desk-running-head')), findsOneWidget);
      expect(find.byKey(const Key('reader-book-title')), findsNothing);
      await tester.tapAt(const Offset(160, 4));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('reader-book-title')), findsOneWidget);
      await unmountPageVoiceApp(tester);
    },
  );
}
