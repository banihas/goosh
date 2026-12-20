import 'dart:typed_data';

import 'package:audio_service/audio_service.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/tts/credential_store.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/pagevoice_audio_handler.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/fake_narration_backend.dart';
import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

class HandlerFakeProvider implements TtsProvider {
  @override
  String get id => 'openrouter';

  final List<String> texts = <String>[];

  @override
  Future<List<TtsModel>> models(String apiKey) async => const [
    TtsModel(
      id: 'model-a',
      name: 'Model A',
      supportedVoices: [TtsVoice(id: 'alloy', name: 'Alloy')],
    ),
  ];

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
    texts.add(text);
    return TtsSynthesis(
      audioBytes: Uint8List.fromList([3, text.length & 0xFF, 4]),
    );
  }
}

Future<void> waitFor(
  bool Function() condition, {
  String reason = 'condition',
}) async {
  final deadline = DateTime.now().add(const Duration(seconds: 3));
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $reason');
    }
    await Future<void>.delayed(const Duration(milliseconds: 2));
  }
}

void main() {
  late TestHarness harness;
  late HandlerFakeProvider provider;
  late FakeNarrationAudioBackend audio;
  late PageVoiceAudioHandler handler;

  setUp(() async {
    provider = HandlerFakeProvider();
    harness = await TestHarness.create(ttsProviders: {'openrouter': provider});
    final credentials = harness.credentials as MemoryTtsCredentialStore;
    await credentials.saveKey('openrouter', 'sk-handler-secret');
    audio = harness.audioBackend as FakeNarrationAudioBackend;
    handler = PageVoiceAudioHandler(harness.engine);
  });

  tearDown(() async {
    await harness.dispose();
  });

  List<TtsSegment> segments() => const [
    TtsSegment(
      id: 'p1:0-12',
      paragraphId: 'p1',
      chapterId: 'c1',
      chapterTitle: 'Chapter One',
      sourcePage: 1,
      startOffset: 0,
      endOffset: 12,
      text: 'First part.',
    ),
    TtsSegment(
      id: 'p2:0-13',
      paragraphId: 'p2',
      chapterId: 'c1',
      chapterTitle: 'Chapter One',
      sourcePage: 2,
      startOffset: 0,
      endOffset: 13,
      text: 'Second part.',
    ),
  ];

  test(
    'publishes media item and controls, proxies actions, stops service',
    () async {
      await harness.engine.start(
        bookId: 'book1',
        bookTitle: 'My Book',
        segments: segments(),
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(
          id: 'model-a',
          name: 'Model A',
          supportedVoices: [TtsVoice(id: 'alloy', name: 'Alloy')],
        ),
        voice: const TtsVoice(id: 'alloy', name: 'Alloy'),
        speed: 1.0,
      );
      await waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            handler.mediaItem.value != null,
        reason: 'playing and media item published',
      );

      final item = handler.mediaItem.value!;
      expect(item.id, 'book1-0');
      expect(item.title, 'Chapter One');
      expect(item.album, 'My Book');
      expect(item.artist, 'Model A · Alloy');
      expect(item.extras?['bookId'], 'book1');

      var playback = handler.playbackState.value;
      expect(playback.playing, isTrue);
      expect(playback.processingState, AudioProcessingState.ready);
      expect(playback.queueIndex, 0);
      expect(playback.androidCompactActionIndices, [0, 1, 2]);
      expect(playback.controls.map((c) => c.action).toList(), [
        MediaControl.skipToPrevious.action,
        MediaControl.pause.action,
        MediaControl.skipToNext.action,
        MediaControl.stop.action,
      ]);

      await handler.pause();
      await waitFor(
        () => !handler.playbackState.value.playing,
        reason: 'paused state published',
      );
      expect(harness.engine.state.status, NarrationStatus.paused);
      expect(audio.pauseCalls, 1);
      playback = handler.playbackState.value;
      expect(
        playback.controls.map((c) => c.action).toList(),
        contains(MediaControl.play.action),
      );

      await handler.play();
      await waitFor(
        () =>
            handler.playbackState.value.playing &&
            harness.engine.state.status == NarrationStatus.playing,
        reason: 'resumed state published',
      );
      expect(audio.playCalls, greaterThanOrEqualTo(2));

      await handler.skipToNext();
      await waitFor(
        () =>
            harness.engine.state.segmentIndex == 1 &&
            harness.engine.state.status == NarrationStatus.playing &&
            handler.mediaItem.value?.id == 'book1-1',
        reason: 'next segment published',
      );
      expect(handler.mediaItem.value!.title, 'Chapter One');
      expect(handler.playbackState.value.queueIndex, 1);

      await handler.skipToPrevious();
      await waitFor(
        () =>
            harness.engine.state.segmentIndex == 0 &&
            harness.engine.state.status == NarrationStatus.playing,
        reason: 'previous segment playing',
      );
      expect(handler.playbackState.value.queueIndex, 0);
      expect(audio.sources.length, greaterThanOrEqualTo(3));

      await handler.stop();
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.idle,
        reason: 'engine idle after stop',
      );
      await Future<void>.delayed(const Duration(milliseconds: 20));
      playback = handler.playbackState.value;
      expect(playback.playing, isFalse);
      expect(playback.processingState, AudioProcessingState.idle);
      expect(playback.controls, isEmpty);
      expect(audio.stopCalls, greaterThanOrEqualTo(2));
    },
  );

  test('onTaskRemoved stops engine and service', () async {
    await harness.engine.start(
      bookId: 'book1',
      bookTitle: 'My Book',
      segments: segments(),
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
      speed: 1.0,
    );
    await waitFor(
      () => harness.engine.state.status == NarrationStatus.playing,
      reason: 'playing',
    );
    expect(handler.playbackState.value.playing, isTrue);
    await handler.onTaskRemoved();
    await waitFor(
      () => harness.engine.state.status == NarrationStatus.idle,
      reason: 'idle after task removed',
    );
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(
      handler.playbackState.value.processingState,
      AudioProcessingState.idle,
    );
    expect(handler.playbackState.value.controls, isEmpty);
    expect(harness.engine.state.bookId, isNull);
  });

  test(
    'publishes real duration and progress and maps seek/seek-forward/backward',
    () async {
      audio.durationValue = const Duration(seconds: 12);
      await harness.engine.start(
        bookId: 'book1',
        bookTitle: 'My Book',
        segments: segments(),
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(
          id: 'model-a',
          name: 'Model A',
          supportedVoices: [TtsVoice(id: 'alloy', name: 'Alloy')],
        ),
        voice: const TtsVoice(id: 'alloy', name: 'Alloy'),
        speed: 1.25,
      );
      await waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            handler.mediaItem.value?.duration == const Duration(seconds: 12),
        reason: 'playing with real duration',
      );
      final item = handler.mediaItem.value!;
      expect(item.duration, const Duration(seconds: 12));
      expect(item.extras?['sentenceCount'], 2);
      var playback = handler.playbackState.value;
      expect(
        playback.systemActions,
        containsAll(<MediaAction>[
          MediaAction.seek,
          MediaAction.seekForward,
          MediaAction.seekBackward,
        ]),
      );
      expect(playback.speed, 1.25);

      audio.emitPosition(const Duration(seconds: 3));
      await waitFor(
        () =>
            handler.playbackState.value.updatePosition ==
            const Duration(seconds: 3),
        reason: 'progress published',
      );

      await handler.seek(const Duration(seconds: 5));
      await waitFor(
        () =>
            audio.seeks.isNotEmpty &&
            audio.seeks.last == const Duration(seconds: 5) &&
            harness.engine.state.position == const Duration(seconds: 5),
        reason: 'seek applied to player',
      );
      playback = handler.playbackState.value;
      expect(playback.updatePosition, const Duration(seconds: 5));

      await handler.seekForward(false);
      await waitFor(
        () => audio.seeks.last == const Duration(seconds: 12),
        reason: 'seek forward clamped to duration',
      );
      await handler.seekBackward(false);
      await waitFor(
        () => audio.seeks.last == const Duration(seconds: 2),
        reason: 'seek backward moved 10 seconds back',
      );
      await handler.stop();
    },
  );

  test('system TTS publishes estimated duration/progress and sentence seek mapping', () async {
    final fakeSpeech = FakeSystemSpeechBackend();
    final systemHarness = await TestHarness.create(
      systemSpeechBackend: fakeSpeech,
    );
    addTearDown(systemHarness.dispose);
    final systemHandler = PageVoiceAudioHandler(systemHarness.engine);
    const text = 'First sentence. Second sentence.';
    await systemHarness.engine.start(
      bookId: 'book-sys',
      bookTitle: 'Spoken Book',
      segments: const [
        TtsSegment(
          id: 'p1:0-31',
          paragraphId: 'p1',
          chapterId: 'c1',
          chapterTitle: 'Chapter One',
          sourcePage: 1,
          startOffset: 0,
          endOffset: 31,
          text: text,
        ),
      ],
      startIndex: 0,
      providerId: kSystemTtsProviderId,
      model: const TtsModel(id: 'system', name: 'Device speech'),
      speed: 1.0,
    );
    await waitFor(
      () => systemHarness.engine.state.status == NarrationStatus.playing,
      reason: 'system playing',
    );
    final item = systemHandler.mediaItem.value;
    expect(item, isNotNull);
    expect(item!.duration, isNotNull);
    expect(item.duration!, greaterThan(Duration.zero));
    expect(systemHandler.playbackState.value.playing, isTrue);
    expect(
      systemHandler.playbackState.value.systemActions,
      contains(MediaAction.seek),
    );
    expect(systemHandler.playbackState.value.updatePosition, Duration.zero);

    // Boundary progress updates the published media position for system TTS.
    fakeSpeech.emitBoundary(16, 22);
    await waitFor(
      () => systemHandler.playbackState.value.updatePosition > Duration.zero,
      reason: 'estimated progress published',
    );

    // Seeking with no audio stream maps deterministically to a sentence.
    await systemHarness.engine.seekTo(const Duration(seconds: 2));
    await waitFor(
      () =>
          systemHarness.engine.state.status == NarrationStatus.playing &&
          systemHarness.engine.state.sentenceIndex == 1 &&
          fakeSpeech.speaks.last.text == 'Second sentence.',
      reason: 'system seek jumped to sentence',
    );
    await systemHandler.stop();
  });
}
