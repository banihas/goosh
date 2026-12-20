import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/reader/reader_slice_widget.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/speech_settings_controller.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/fake_narration_backend.dart';
import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

Future<void> waitFor(
  bool Function() condition, {
  String reason = 'condition',
  Duration timeout = const Duration(seconds: 3),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $reason');
    }
    await Future<void>.delayed(const Duration(milliseconds: 2));
  }
}

Future<void> _pumpUntil(
  WidgetTester tester,
  bool Function() condition, {
  String reason = 'condition',
  int maxTicks = 300,
}) async {
  for (var i = 0; i < maxTicks && !condition(); i++) {
    await tester.pump(const Duration(milliseconds: 10));
  }
  expect(condition(), isTrue, reason: 'Timed out waiting for $reason');
  await tester.pump(const Duration(milliseconds: 10));
}

const _bookHash = 'system-speech-book';

Future<void> _seedBook(TestHarness harness) async {
  await seedSimpleBook(
    harness,
    hash: _bookHash,
    book: simpleBook(
      title: 'Spoken Book',
      chaptersToParagraphs: {
        'Chapter One': [
          'First sentence. Second sentence. Third sentence.',
          'Next paragraph starts here. It closes cleanly.',
        ],
        'Chapter Two': ['Last chapter line. Final sentence.'],
      },
    ),
  );
}

List<TtsSegment> _segments() => const [
  TtsSegment(
    id: 'p1:0-32',
    paragraphId: 'p1',
    chapterId: 'c1',
    chapterTitle: 'Chapter One',
    sourcePage: 1,
    startOffset: 0,
    endOffset: 32,
    text: 'First sentence. Second sentence.',
  ),
  TtsSegment(
    id: 'p2:0-24',
    paragraphId: 'p2',
    chapterId: 'c1',
    chapterTitle: 'Chapter One',
    sourcePage: 1,
    startOffset: 0,
    endOffset: 24,
    text: 'Next paragraph starts here.',
  ),
];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  test('TtsSettings decodes system provider and keeps other providers', () {
    final system = TtsSettings.decode(
      const TtsSettings(
        providerId: kSystemTtsProviderId,
        voiceId: 'voice-two',
        speed: 1.5,
      ).encode(),
    );
    expect(system.providerId, kSystemTtsProviderId);
    expect(system.voiceId, 'voice-two');
    expect(system.speed, 1.5);
    expect(
      TtsSettings.fromJson({'providerId': 'bogus'}).providerId,
      'openrouter',
    );
  });

  test(
    'engine plays system segments with boundaries, pause/resume, speed, retry and completion',
    () async {
      final fake = FakeSystemSpeechBackend(
        voicesList: const [TtsVoice(id: 'voice-one', name: 'Voice One')],
      );
      final harness = await TestHarness.create(
        systemSpeechBackend: fake,
      );
      addTearDown(harness.dispose);
      final audio = harness.audioBackend as FakeNarrationAudioBackend;

      await harness.engine.start(
        bookId: 'book1',
        bookTitle: 'Spoken Book',
        segments: _segments(),
        startIndex: 0,
        providerId: kSystemTtsProviderId,
        model: const TtsModel(id: 'system', name: 'Device speech'),
        voice: const TtsVoice(id: 'voice-one', name: 'Voice One'),
        speed: 1.25,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'system speech playing',
      );
      expect(fake.speaks, hasLength(1));
      expect(fake.speaks.single.text, 'First sentence. Second sentence.');
      expect(fake.speaks.single.voiceId, 'voice-one');
      expect(fake.speaks.single.speed, 1.25);
      expect(fake.unlockCalls, 0);
      // System speech bypasses just_audio and the TTS cache entirely.
      expect(audio.sources, isEmpty);
      expect(audio.playCalls, 0);
      expect(await harness.repository.totalTtsCacheBytes(), 0);
      expect(harness.engine.state.providerId, kSystemTtsProviderId);
      expect(harness.engine.state.activeRange?.paragraphId, 'p1');
      expect(harness.engine.state.activeRange?.startOffset, 0);
      expect(harness.engine.state.activeRange?.endOffset, 32);

      // Word boundary in the second sentence refines the active range.
      fake.emitBoundary(16, 22);
      await waitFor(
        () => harness.engine.state.activeRange?.startOffset == 16,
        reason: 'sentence boundary highlight',
      );
      expect(harness.engine.state.activeRange?.endOffset, 32);

      // Pause cancels speech; resume starts from the last sentence boundary.
      final stopsBeforePause = fake.stopCalls;
      await harness.engine.pause();
      expect(harness.engine.state.status, NarrationStatus.paused);
      expect(fake.stopCalls, greaterThan(stopsBeforePause));
      await harness.engine.play();
      await waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.length == 2,
        reason: 'resumed from sentence boundary',
      );
      expect(fake.speaks.last.text, 'Second sentence.');
      expect(fake.speaks.last.speed, 1.25);
      expect(harness.engine.state.activeRange?.startOffset, 16);
      expect(harness.engine.state.activeRange?.endOffset, 32);

      // Changing speed restarts the current sentence at the new rate.
      await harness.engine.setSpeed(1.75);
      await waitFor(
        () => fake.speaks.length == 3,
        reason: 'restarted at new speed',
      );
      expect(harness.engine.state.speed, 1.75);
      expect(fake.speaks.last.speed, 1.75);
      expect(fake.speaks.last.text, 'Second sentence.');

      // Backend error surfaces with Retry and recovers.
      fake.emitError('Device speech failed to read this passage.');
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.error,
        reason: 'system error state',
      );
      expect(
        harness.engine.state.errorMessage,
        'Device speech failed to read this passage.',
      );
      await harness.engine.retry();
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'retry recovered',
      );

      // Completing the first segment advances to the second, then completes.
      fake.completeUtterance();
      await waitFor(
        () =>
            harness.engine.state.segmentIndex == 1 &&
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.length >= 5,
        reason: 'advanced to second segment',
      );
      expect(fake.speaks.last.text, 'Next paragraph starts here.');
      fake.completeUtterance();
      await waitFor(
        () => harness.engine.state.completed,
        reason: 'narration completed',
      );
      expect(harness.engine.state.status, NarrationStatus.idle);
      await harness.engine.stop();
      expect(harness.engine.state.bookId, isNull);
    },
  );

  test('engine fails cleanly when system speech is unavailable', () async {
    final fake = FakeSystemSpeechBackend(available: false);
    final harness = await TestHarness.create(systemSpeechBackend: fake);
    addTearDown(harness.dispose);
    await harness.engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: _segments(),
      startIndex: 0,
      providerId: kSystemTtsProviderId,
      model: const TtsModel(id: 'system', name: 'Device speech'),
      speed: 1.0,
    );
    await waitFor(
      () => harness.engine.state.status == NarrationStatus.error,
      reason: 'unavailable error state',
    );
    expect(harness.engine.state.errorMessage, contains('not available'));
    expect(fake.speaks, isEmpty);
  });

  testWidgets(
    'Speech settings shows available system voices and hides key/model UI',
    (tester) async {
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: kSystemTtsProviderId,
          voiceId: 'voice-one',
        ).encode(),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/speech',
        size: const Size(900, 1000),
        platform: TargetPlatform.android,
      );
      expect(find.text('Device speech'), findsOneWidget);
      expect(find.byKey(const Key('speech-system-badge')), findsOneWidget);
      expect(
        tester.widget<Text>(find.byKey(const Key('speech-system-status'))).data,
        contains('available'),
      );
      expect(find.byKey(const Key('speech-key-field')), findsNothing);
      expect(find.byKey(const Key('speech-save-key')), findsNothing);
      expect(find.byKey(const Key('speech-test-connection')), findsNothing);
      expect(find.byKey(const Key('speech-model-dropdown')), findsNothing);
      expect(find.byKey(const Key('speech-voice-dropdown')), findsOneWidget);

      await tester.tap(find.byKey(const Key('speech-voice-dropdown')));
      await tester.pumpAndSettle();
      expect(find.text('Voice Two'), findsWidgets);
      await tester.tap(find.text('Voice Two').last);
      await tester.pumpAndSettle();
      final row = await harness.repository.getSettings();
      final decoded = TtsSettings.decode(row.ttsJson);
      expect(decoded.providerId, kSystemTtsProviderId);
      expect(decoded.voiceId, 'voice-two');

      final container = ProviderScope.containerOf(
        tester.element(find.byType(MaterialApp)),
      );
      final state = container.read(speechSettingsControllerProvider);
      expect(state.systemSpeechAvailable, isTrue);
      expect(state.settings.voiceId, 'voice-two');
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'Speech settings shows unavailable system speech without changing provider',
    (tester) async {
      final harness = await TestHarness.create();
      addTearDown(harness.dispose);
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(providerId: kSystemTtsProviderId).encode(),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/settings/speech',
        size: const Size(900, 1000),
        platform: TargetPlatform.macOS,
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('speech-system-status'))).data,
        contains("isn't available"),
      );
      expect(find.text('Unavailable'), findsOneWidget);
      expect(find.byKey(const Key('speech-key-field')), findsNothing);
      expect(find.byKey(const Key('speech-model-dropdown')), findsNothing);
      final row = await harness.repository.getSettings();
      expect(
        TtsSettings.decode(row.ttsJson).providerId,
        kSystemTtsProviderId,
      );

      // Switching back to OpenRouter restores the key/model UI.
      await tester.tap(
        find.descendant(
          of: find.byKey(const Key('speech-provider-segmented')),
          matching: find.text('OpenRouter'),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('speech-key-field')), findsOneWidget);
      expect(
        TtsSettings.decode(
          (await harness.repository.getSettings()).ttsJson,
        ).providerId,
        'openrouter',
      );
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'Reader plays system speech without keys, unlocks on Play click, and highlights sentences',
    (tester) async {
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      await _seedBook(harness);
      await harness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: kSystemTtsProviderId,
          voiceId: 'voice-one',
          speed: 1.0,
        ).encode(),
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$_bookHash',
        size: const Size(420, 800),
        platform: TargetPlatform.macOS,
      );

      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final controllerState = container.read(
        readerControllerProvider(_bookHash),
      );
      expect(controllerState.narrationAvailable, isTrue);
      expect(controllerState.canStartNarration, isTrue);
      // Idle bookmark marker is visible before playback.
      final marked = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .where(
            (widget) =>
                widget.bookmarkStart != null && widget.bookmarkEnd != null,
          );
      expect(marked, isNotEmpty);

      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.isNotEmpty,
        reason: 'system narration playing',
      );
      expect(fake.unlockCalls, greaterThanOrEqualTo(1));
      expect(fake.speaks.first.voiceId, 'voice-one');
      expect(find.byKey(const Key('narration-mini-player')), findsOneWidget);
      expect(find.textContaining('Device speech'), findsWidgets);
      expect(harness.engine.state.providerId, kSystemTtsProviderId);
      // No credential key is ever consulted or persisted.
      expect(
        (await harness.repository.getSettings()).ttsJson.contains('sk-'),
        isFalse,
      );

      // Active sentence highlighting replaces the idle bookmark cue.
      final firstSegment =
          harness.engine.state.currentSegment!;
      final highlighted = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .where(
            (widget) =>
                widget.slice.paragraphId == firstSegment.paragraphId &&
                widget.narrationStart != null &&
                widget.bookmarkStart == null,
          );
      expect(highlighted, isNotEmpty);

      await tester.tap(find.byKey(const Key('mini-play-pause')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.paused,
        reason: 'paused system speech',
      );
      // Paused/idle shows the bookmark placement cue again.
      final pausedMarked = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .where(
            (widget) =>
                widget.bookmarkStart != null && widget.bookmarkEnd != null,
          );
      expect(pausedMarked, isNotEmpty);
      await unmountPageVoiceApp(tester);
    },
  );
}
