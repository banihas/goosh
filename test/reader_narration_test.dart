import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/reader/pagination/paginator.dart';
import 'package:pagevoice/features/reader/reader_controller.dart';
import 'package:pagevoice/features/reader/reader_screen.dart';
import 'package:pagevoice/features/reader/reader_slice_widget.dart';
import 'package:pagevoice/features/tts/credential_store.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/fake_narration_backend.dart';
import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

class ReaderFakeTtsProvider implements TtsProvider {
  ReaderFakeTtsProvider({this.id = 'openrouter'});

  @override
  final String id;

  final List<String> synthesized = <String>[];
  final List<String?> usedVoices = <String?>[];
  int modelCalls = 0;
  bool failAlpha0 = false;
  Future<TtsSynthesis> Function(String text)? handler;

  @override
  Future<List<TtsModel>> models(String apiKey) async {
    modelCalls++;
    return const [
      TtsModel(
        id: 'model-a',
        name: 'Model A',
        supportedVoices: [TtsVoice(id: 'alloy', name: 'Alloy')],
      ),
    ];
  }

  @override
  Future<List<TtsVoice>> voices(String apiKey, TtsModel model) async =>
      model.supportedVoices;

  @override
  Future<TtsSynthesis> synthesize({
    required String apiKey,
    required TtsModel model,
    TtsVoice? voice,
    required String text,
  }) async {
    synthesized.add(text);
    usedVoices.add(voice?.id);
    final custom = handler;
    if (custom != null) return custom(text);
    if (failAlpha0 && text.contains('Alpha0')) {
      throw const TtsProviderException('Narration failed on Alpha0.');
    }
    return TtsSynthesis(
      audioBytes: Uint8List.fromList([1, text.length & 0xFF, 2]),
    );
  }
}

const _narrationHash = 'book-narration';

Future<void> _seedNarrationBook(TestHarness harness) async {
  final book = simpleBook(
    title: 'Narrated Book',
    chaptersToParagraphs: {
      'Chapter One': [
        longParagraph('Alpha0', lines: 18),
        longParagraph('Alpha1', lines: 14),
      ],
      'Chapter Two': [longParagraph('Bravo', lines: 8)],
    },
  );
  await seedSimpleBook(harness, hash: _narrationHash, book: book);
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

Finder _renderedTextContaining(String text) {
  return find.byWidgetPredicate((widget) {
    if (widget is Text) {
      final value = widget.data ?? widget.textSpan?.toPlainText() ?? '';
      return value.contains(text);
    }
    return false;
  });
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadTestFonts);

  late TestHarness harness;
  late ReaderFakeTtsProvider provider;
  late MemoryTtsCredentialStore credentials;
  late FakeNarrationAudioBackend audio;

  setUp(() async {
    provider = ReaderFakeTtsProvider();
    harness = await TestHarness.create(ttsProviders: {'openrouter': provider});
    credentials = harness.credentials as MemoryTtsCredentialStore;
    audio = harness.audioBackend as FakeNarrationAudioBackend;
  });

  tearDown(() async {
    await harness.dispose();
  });

  Future<void> configureNarration({bool withKey = true}) async {
    await harness.repository.saveTtsSettingsJson(
      const TtsSettings(
        providerId: 'openrouter',
        modelId: 'model-a',
        voiceId: 'alloy',
        speed: 1.0,
      ).encode(),
    );
    if (withKey) {
      await credentials.saveKey('openrouter', 'sk-reader-narration-secret');
    }
  }

  testWidgets(
    'narration starts from reader, highlights, follows, and Listen from here works',
    (tester) async {
      await configureNarration();
      await _seedNarrationBook(harness);
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$_narrationHash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      expect(find.byKey(const Key('narration-mini-player')), findsNothing);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ReaderScreen)),
      );
      final initialPageIndex = container
          .read(readerControllerProvider(_narrationHash))
          .pageIndex;

      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'narration playing',
      );
      expect(provider.modelCalls, greaterThanOrEqualTo(1));
      expect(provider.synthesized, isNotEmpty);
      expect(provider.synthesized.first, 'Chapter One');
      expect(audio.sources, isNotEmpty);
      expect(find.byKey(const Key('narration-mini-player')), findsOneWidget);
      expect(find.text('Model A · Alloy'), findsOneWidget);
      expect(find.textContaining('Paragraph 1 of'), findsOneWidget);
      // Voice-source chip names the active provider and online state; its
      // info dialog explains what leaves the device.
      expect(find.byKey(const Key('voice-source-chip')), findsOneWidget);
      expect(find.text('OpenRouter · online'), findsOneWidget);
      await tester.tap(find.byKey(const Key('voice-source-chip')));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Sends the current passage to OpenRouter'),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const Key('voice-source-info-close')));
      await tester.pumpAndSettle();
      expect(find.text('1.0x'), findsOneWidget);
      expect(
        _renderedTextContaining('sk-reader-narration-secret'),
        findsNothing,
      );
      expect(
        (await harness.repository.getSettings()).ttsJson.contains(
          'sk-reader-narration-secret',
        ),
        isFalse,
      );

      // Active segment highlight is rendered on the visible slice.
      final activeParagraph = harness.engine.state.currentSegment!.paragraphId;
      final highlighted = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .where(
            (widget) =>
                widget.slice.paragraphId == activeParagraph &&
                widget.narrationStart != null &&
                widget.narrationEnd != null,
          )
          .toList();
      expect(highlighted, isNotEmpty);

      // Playback speed menu applies to the player and persists.
      await tester.tap(find.byKey(const Key('mini-speed-menu')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('1.5x speed'));
      await tester.pumpAndSettle();
      expect(harness.engine.state.speed, 1.5);
      expect(audio.speeds.last, 1.5);
      expect(find.text('1.5x'), findsOneWidget);
      final rowAfterSpeed = await harness.repository.getSettings();
      expect(TtsSettings.decode(rowAfterSpeed.ttsJson).speed, 1.5);

      // Manual page turn keeps audio running but clears auto-follow.
      final playingBeforeTurn = audio.playCalls;
      await tester.drag(
        find.byKey(const Key('reader-page-view')),
        const Offset(-380, 0),
      );
      await tester.pumpAndSettle();
      final afterTurn = container.read(
        readerControllerProvider(_narrationHash),
      );
      expect(afterTurn.autoFollow, isFalse);
      expect(find.byKey(const Key('follow-narration-chip')), findsOneWidget);
      expect(harness.engine.state.status, NarrationStatus.playing);
      expect(audio.playCalls, playingBeforeTurn);

      // Follow narration chip returns to the active segment's page.
      await tester.tap(find.byKey(const Key('follow-narration-chip')));
      await tester.pumpAndSettle();
      final afterFollow = container.read(
        readerControllerProvider(_narrationHash),
      );
      expect(afterFollow.autoFollow, isTrue);
      expect(afterFollow.pageIndex, initialPageIndex);
      expect(find.byKey(const Key('follow-narration-chip')), findsNothing);

      // Next segment control advances and keeps highlighting the active range.
      await tester.tap(find.byKey(const Key('mini-next')));
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.segmentIndex == 1 &&
            harness.engine.state.status == NarrationStatus.playing,
        reason: 'second segment playing',
      );
      expect(find.textContaining('Paragraph 2 of'), findsOneWidget);
      final secondParagraph = harness.engine.state.currentSegment!.paragraphId;
      final secondHighlight = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .where(
            (widget) =>
                widget.slice.paragraphId == secondParagraph &&
                widget.narrationStart != null,
          );
      expect(secondHighlight, isNotEmpty);

      // Previous segment returns to the cached first segment.
      await tester.tap(find.byKey(const Key('mini-previous')));
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.segmentIndex == 0 &&
            harness.engine.state.status == NarrationStatus.playing,
        reason: 'first segment playing',
      );

      // Pause and resume via mini-player controls.
      await tester.tap(find.byKey(const Key('mini-play-pause')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.paused,
        reason: 'paused',
      );
      await tester.tap(find.byKey(const Key('mini-play-pause')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'resumed',
      );

      // "Listen from here" callback provided to visible slices starts
      // narration at that slice's paragraph/offset.
      final sliceWidget = tester
          .widgetList<ReaderSliceText>(find.byType(ReaderSliceText))
          .firstWhere(
            (widget) =>
                widget.onListenFromHere != null && widget.slice.text.isNotEmpty,
          );
      sliceWidget.onListenFromHere!(1);
      await _pumpUntil(
        tester,
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.currentSegment?.paragraphId ==
                sliceWidget.slice.paragraphId,
        reason: 'listen from here playing',
      );
      expect(
        container.read(readerControllerProvider(_narrationHash)).autoFollow,
        isTrue,
      );

      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('Play without a key opens Settings → Speech', (tester) async {
    await configureNarration(withKey: false);
    await _seedNarrationBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_narrationHash',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    expect(harness.engine.state.status, NarrationStatus.idle);
    await tester.tap(find.byKey(const Key('play-pause-button')));
    await tester.pumpAndSettle();
    expect(find.text('Speech'), findsOneWidget);
    expect(find.text('No key saved'), findsOneWidget);
    expect(find.byKey(const Key('speech-key-field')), findsOneWidget);
    expect(harness.engine.state.status, NarrationStatus.idle);
    expect(provider.synthesized, isEmpty);
    expect(provider.modelCalls, 0);
    await unmountPageVoiceApp(tester);
  });

  testWidgets('synthesis error shows Retry in mini-player and recovers', (
    tester,
  ) async {
    await configureNarration();
    provider.failAlpha0 = true;
    await _seedNarrationBook(harness);
    await pumpPageVoiceApp(
      tester,
      harness,
      initialLocation: '/reader/$_narrationHash',
      size: const Size(420, 800),
      platform: TargetPlatform.android,
    );
    await tester.tap(find.byKey(const Key('play-pause-button')));
    await _pumpUntil(
      tester,
      () => harness.engine.state.status == NarrationStatus.playing,
      reason: 'first segment playing',
    );

    await tester.tap(find.byKey(const Key('mini-next')));
    await _pumpUntil(
      tester,
      () => harness.engine.state.status == NarrationStatus.error,
      reason: 'error state',
    );
    expect(harness.engine.state.errorMessage, 'Narration failed on Alpha0.');
    expect(find.text('Narration failed on Alpha0.'), findsOneWidget);
    expect(find.byKey(const Key('mini-retry')), findsOneWidget);
    expect(find.textContaining('sk-reader-narration-secret'), findsNothing);

    provider.failAlpha0 = false;
    await tester.tap(find.byKey(const Key('mini-retry')));
    await _pumpUntil(
      tester,
      () => harness.engine.state.status == NarrationStatus.playing,
      reason: 'retry playing',
    );
    expect(harness.engine.state.errorMessage, isNull);
    expect(find.byKey(const Key('mini-retry')), findsNothing);
    expect(find.byKey(const Key('narration-mini-player')), findsOneWidget);
    await unmountPageVoiceApp(tester);
  });

  testWidgets(
    'cloud failure offers inline Retry and Use device voice fallback',
    (tester) async {
      final fakeSystem = FakeSystemSpeechBackend();
      final cloud = ReaderFakeTtsProvider()..failAlpha0 = true;
      final fallbackHarness = await TestHarness.create(
        ttsProviders: {'openrouter': cloud},
        systemSpeechBackend: fakeSystem,
      );
      addTearDown(fallbackHarness.dispose);
      await fallbackHarness.repository.saveTtsSettingsJson(
        const TtsSettings(
          providerId: 'openrouter',
          modelId: 'model-a',
          voiceId: 'alloy',
          speed: 1.0,
        ).encode(),
      );
      await (fallbackHarness.credentials as MemoryTtsCredentialStore).saveKey(
        'openrouter',
        'sk-fallback-secret',
      );
      await seedSimpleBook(
        fallbackHarness,
        hash: _narrationHash,
        book: simpleBook(
          title: 'Narrated Book',
          chaptersToParagraphs: {
            'Chapter One': [longParagraph('Alpha0', lines: 8)],
          },
        ),
      );
      await pumpPageVoiceApp(
        tester,
        fallbackHarness,
        initialLocation: '/reader/$_narrationHash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () => fallbackHarness.engine.state.status == NarrationStatus.playing,
        reason: 'first cloud segment playing',
      );
      // The chapter heading plays first; advance to the paragraph that fails.
      await tester.tap(find.byKey(const Key('mini-next')));
      await _pumpUntil(
        tester,
        () => fallbackHarness.engine.state.status == NarrationStatus.error,
        reason: 'cloud error state',
      );
      expect(find.text('OpenRouter · online'), findsOneWidget);
      expect(find.byKey(const Key('mini-retry')), findsOneWidget);
      expect(find.byKey(const Key('mini-use-device-voice')), findsOneWidget);
      expect(find.text('Use device voice'), findsOneWidget);

      await tester.tap(find.byKey(const Key('mini-use-device-voice')));
      await _pumpUntil(
        tester,
        () =>
            fallbackHarness.engine.state.status == NarrationStatus.playing &&
            fakeSystem.speaks.isNotEmpty,
        reason: 'fell back to device voice',
      );
      expect(fallbackHarness.engine.state.providerId, kSystemTtsProviderId);
      expect(find.text('Device voice · offline'), findsOneWidget);
      final saved = await fallbackHarness.repository.getSettings();
      expect(
        TtsSettings.decode(saved.ttsJson).providerId,
        kSystemTtsProviderId,
      );
      expect(saved.ttsJson.contains('sk-fallback-secret'), isFalse);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets(
    'finishing narration updates listening position without overwriting reading',
    (tester) async {
      await configureNarration();
      await _seedNarrationBook(harness);
      final seeded = await harness.repository.getParagraphs(_narrationHash);
      final firstParagraph = seeded.first;
      await harness.repository.saveReadingPosition(
        bookId: _narrationHash,
        chapterId: firstParagraph.chapterId,
        paragraphId: firstParagraph.id,
        charOffset: 0,
        percent: 0.15,
        finished: false,
      );
      await pumpPageVoiceApp(
        tester,
        harness,
        initialLocation: '/reader/$_narrationHash',
        size: const Size(420, 800),
        platform: TargetPlatform.android,
      );
      await tester.tap(find.byKey(const Key('play-pause-button')));
      await _pumpUntil(
        tester,
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'narration playing',
      );
      await tester.runAsync(() async {
        for (var i = 0; i < 20 && !harness.engine.state.completed; i++) {
          final beforeIndex = harness.engine.state.segmentIndex;
          if (harness.engine.state.status != NarrationStatus.playing) break;
          audio.completeSegment();
          final deadline = DateTime.now().add(const Duration(seconds: 3));
          while (!harness.engine.state.completed &&
              harness.engine.state.status != NarrationStatus.error &&
              !(harness.engine.state.status == NarrationStatus.playing &&
                  harness.engine.state.segmentIndex != beforeIndex)) {
            if (DateTime.now().isAfter(deadline)) {
              fail('Timed out advancing narration after segment $beforeIndex.');
            }
            await Future<void>.delayed(const Duration(milliseconds: 2));
          }
          if (harness.engine.state.status == NarrationStatus.error) {
            fail('Narration error: ${harness.engine.state.errorMessage}');
          }
        }
      });
      expect(harness.engine.state.completed, isTrue);
      final listening = await tester.runAsync(() async {
        final deadline = DateTime.now().add(const Duration(seconds: 3));
        while (true) {
          final position = await harness.repository.getListeningPosition(
            _narrationHash,
          );
          if (position?.paragraphId == seeded.last.id ||
              DateTime.now().isAfter(deadline)) {
            return position;
          }
          await Future<void>.delayed(const Duration(milliseconds: 2));
        }
      });
      expect(listening, isNotNull);
      expect(listening!.percent, greaterThan(0.9));
      expect(listening.paragraphId, seeded.last.id);
      final reading = await harness.repository.getReadingPosition(
        _narrationHash,
      );
      expect(reading, isNotNull);
      expect(reading!.finished, isFalse);
      expect(reading.percent, 0.15);
      expect(reading.paragraphId, firstParagraph.id);
      await unmountPageVoiceApp(tester);
    },
  );

  testWidgets('ReaderSliceText splits spans for the active narration range', (
    tester,
  ) async {
    const palette = PageVoiceTheme.readerRosePineDawn;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ReaderSliceText(
            slice: const PageSlice(
              paragraphId: 'p1',
              text: 'Hello world',
              startOffset: 0,
              endOffset: 11,
              blockKind: ParagraphKind.body,
              sourcePage: 1,
            ),
            style: const TextStyle(fontFamily: 'Literata', fontSize: 18),
            palette: palette,
            highlights: const [],
            narrationStart: 0,
            narrationEnd: 5,
            onHighlight: (_, _) {},
            onRemoveHighlights: (_, _) {},
          ),
        ),
      ),
    );
    final selectable = tester.widget<SelectableText>(
      find.byType(SelectableText),
    );
    final root = selectable.textSpan as TextSpan;
    final spans = root.children!.cast<TextSpan>().toList();
    expect(spans.map((s) => s.text).toList(), ['Hello', ' world']);
    expect(
      spans[0].style?.backgroundColor,
      palette.accent.withValues(alpha: 0.26),
    );
    expect(spans[1].style?.backgroundColor, isNull);
  });
}
