import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/tts/credential_store.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/fake_narration_backend.dart';
import 'support/test_harness.dart';

class FakeTtsProvider implements TtsProvider {
  FakeTtsProvider({this.id = 'openrouter'});

  @override
  final String id;

  final List<String> synthesized = <String>[];
  final List<String?> synthesizedVoices = <String?>[];
  final List<double> concurrencySnapshots = <double>[];
  int active = 0;
  int maxConcurrent = 0;
  int modelCalls = 0;
  int voiceCalls = 0;
  Future<TtsSynthesis> Function(String text, TtsVoice? voice)? handler;
  Duration delay = Duration.zero;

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
  Future<List<TtsVoice>> voices(String apiKey, TtsModel model) async {
    voiceCalls++;
    return model.supportedVoices;
  }

  @override
  Future<TtsSynthesis> synthesize({
    required String apiKey,
    required TtsModel model,
    TtsVoice? voice,
    required String text,
  }) async {
    synthesized.add(text);
    synthesizedVoices.add(voice?.id);
    active++;
    if (active > maxConcurrent) maxConcurrent = active;
    concurrencySnapshots.add(active.toDouble());
    try {
      if (delay > Duration.zero) {
        await Future<void>.delayed(delay);
      }
      final custom = handler;
      if (custom != null) {
        return await custom(text, voice);
      }
      final bytes = Uint8List.fromList([1, 2, text.length & 0xFF]);
      return TtsSynthesis(audioBytes: bytes);
    } finally {
      active--;
    }
  }

  TtsSynthesis resultFor(String text, {CharacterTiming? timing}) {
    return TtsSynthesis(
      audioBytes: Uint8List.fromList([9, text.length & 0xFF, 8]),
      timing: timing,
    );
  }
}

List<TtsSegment> segmentsOf(List<String> texts, {int sourcePage = 1}) {
  final result = <TtsSegment>[];
  for (var i = 0; i < texts.length; i++) {
    final text = texts[i];
    result.add(
      TtsSegment(
        id: 'p${i + 1}:0-${text.length}',
        paragraphId: 'p${i + 1}',
        chapterId: i < 2 ? 'c1' : 'c2',
        chapterTitle: i < 2 ? 'Chapter One' : 'Chapter Two',
        sourcePage: sourcePage + i,
        startOffset: 0,
        endOffset: text.length,
        text: text,
      ),
    );
  }
  return result;
}

CharacterTiming timingForText(String text) {
  return CharacterTiming(
    characters: text.split(''),
    startMs: [for (var i = 0; i < text.length; i++) i * 100],
    endMs: [for (var i = 0; i < text.length; i++) i * 100 + 100],
  );
}

Future<void> waitFor(
  bool Function() condition, {
  Duration timeout = const Duration(seconds: 3),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for condition.');
    }
    await Future<void>.delayed(const Duration(milliseconds: 2));
  }
}

Future<void> settle([int ms = 20]) =>
    Future<void>.delayed(Duration(milliseconds: ms));

void main() {
  late TestHarness harness;
  late FakeTtsProvider provider;
  late MemoryTtsCredentialStore credentials;
  late FakeNarrationAudioBackend audio;
  late NarrationEngine engine;

  Future<void> setup({
    String providerId = 'openrouter',
    bool withKey = true,
    Map<String, TtsProvider>? extraProviders,
  }) async {
    provider = FakeTtsProvider(id: providerId);
    credentials = MemoryTtsCredentialStore();
    if (withKey) {
      await credentials.saveKey(providerId, 'sk-secret-engine-key');
    }
    final providers = <String, TtsProvider>{
      providerId: provider,
      ...?extraProviders,
    };
    harness = await TestHarness.create(
      ttsProviders: providers,
      credentials: credentials,
    );
    audio = harness.audioBackend as FakeNarrationAudioBackend;
    engine = harness.engine;
  }

  tearDown(() async {
    await harness.dispose();
  });

  test('start without a key fails cleanly and no provider request runs', () async {
    await setup(withKey: false);
    final segments = segmentsOf(['First.', 'Second.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
      voice: const TtsVoice(id: 'alloy', name: 'Alloy'),
    );
    expect(engine.state.status, NarrationStatus.error);
    expect(engine.state.errorMessage, contains('Settings → Speech'));
    expect(engine.state.errorMessage, contains('OpenRouter'));
    expect(provider.synthesized, isEmpty);
    expect(audio.sources, isEmpty);
    // Failure text never embeds any stored key.
    final stored = await credentials.readKey('openrouter');
    expect(stored, isNull);
  });

  test('starting uses a key from secure storage without persisting it', () async {
    await setup();
    final segments = segmentsOf(['First segment.', 'Second segment.']);
    final done = Completer<void>();
    provider.handler = (text, voice) async {
      if (text == 'First segment.' && !done.isCompleted) done.complete();
      return provider.resultFor(text);
    };
    await engine.start(
      bookId: 'book1',
      bookTitle: 'My Book',
      segments: segments,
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
    await done.future;
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    expect(engine.state.bookId, 'book1');
    expect(engine.state.bookTitle, 'My Book');
    expect(engine.state.currentSegment, segments.first);
    expect(engine.state.segmentIndex, 0);
    expect(engine.state.segmentCount, 2);
    expect(engine.state.speed, 1.25);
    expect(engine.state.activeRange, isNotNull);
    expect(audio.sources, hasLength(1));
    expect(audio.playCalls, 1);
    expect(audio.speeds.last, 1.25);
    expect(provider.synthesized, contains('First segment.'));

    // No key in persisted settings row or cached entry metadata.
    final settings = await harness.repository.getSettings();
    expect(settings.ttsJson.contains('sk-secret-engine-key'), isFalse);
    final entries = await harness.repository.getTtsCacheEntries();
    for (final entry in entries) {
      expect(entry.toString().contains('sk-secret-engine-key'), isFalse);
    }
    await engine.stop();
    await settle();
    final settingsAfterStop = await harness.repository.getSettings();
    expect(settingsAfterStop.ttsJson.contains('sk-secret-engine-key'), isFalse);
  });

  test('prefetches only next two segments with one worker', () async {
    await setup();
    provider.delay = const Duration(milliseconds: 15);
    final segments = segmentsOf(['Zero.', 'One.', 'Two.', 'Three.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
      voice: const TtsVoice(id: 'alloy', name: 'Alloy'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    // Current plus next two finish; the fourth is never prefetched.
    await waitFor(() => provider.synthesized.length >= 3);
    await settle(60);
    expect(provider.synthesized, ['Zero.', 'One.', 'Two.']);
    expect(provider.maxConcurrent, 1);
    for (final snapshot in provider.concurrencySnapshots) {
      expect(snapshot, 1);
    }
    final segmentCount = (await harness.repository.getTtsCacheEntries()).length;
    expect(segmentCount, 3);
  });

  test('completion advances through cached segments and finishes the book', () async {
    await setup();
    final segments = segmentsOf(['First.', 'Second.', 'Third.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
      voice: const TtsVoice(id: 'alloy', name: 'Alloy'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    await waitFor(() => provider.synthesized.length == 3);

    audio.completeSegment();
    await waitFor(() => engine.state.segmentIndex == 1);
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    expect(engine.state.currentSegment, segments[1]);
    expect(provider.synthesized.where((t) => t == 'Second.').length, 1);
    expect(audio.sources, hasLength(2));

    audio.completeSegment();
    await waitFor(() => engine.state.segmentIndex == 2);
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    expect(engine.state.currentSegment, segments[2]);
    expect(audio.sources, hasLength(3));

    audio.completeSegment();
    await waitFor(() => engine.state.completed);
    expect(engine.state.status, NarrationStatus.idle);
    expect(engine.state.bookId, 'book1');
    expect(engine.state.hasActiveSession, isFalse);
    expect(audio.stopCalls, greaterThanOrEqualTo(2));
  });

  test('immediate completion before prefetch finishes still advances', () async {
    await setup();
    final segments = segmentsOf(['Zero.', 'One.', 'Two.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    // Complete immediately while the first segment's prefetch tasks have only
    // just been scheduled.
    audio.completeSegment();
    await waitFor(
      () =>
          engine.state.segmentIndex == 1 &&
          engine.state.status == NarrationStatus.playing,
    );
    audio.completeSegment();
    await waitFor(
      () =>
          engine.state.segmentIndex == 2 &&
          engine.state.status == NarrationStatus.playing,
    );
    audio.completeSegment();
    await waitFor(() => engine.state.completed);
    expect(engine.state.status, NarrationStatus.idle);
  });

  test('speed changes apply to the player and reuse cache', () async {
    await setup();
    final segments = segmentsOf(['First.', 'Second.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
      voice: const TtsVoice(id: 'alloy', name: 'Alloy'),
      speed: 1.0,
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    await waitFor(() => provider.synthesized.length == 2);
    final callsBefore = provider.synthesized.length;

    await engine.setSpeed(1.75);
    expect(engine.state.speed, 1.75);
    expect(audio.speeds.last, 1.75);
    await settle();
    expect(provider.synthesized.length, callsBefore);
    final settings = await harness.repository.getSettings();
    expect(TtsSettings.decode(settings.ttsJson).speed, 1.75);

    await engine.setSpeed(3.0);
    expect(engine.state.speed, 2.0);
    expect(audio.speeds.last, 2.0);

    audio.completeSegment();
    await waitFor(() => engine.state.segmentIndex == 1);
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    expect(provider.synthesized.length, callsBefore);
    await engine.stop();
  });

  test('pause and play resume without synthesizing again', () async {
    await setup();
    final segments = segmentsOf(['First.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    final synthCalls = provider.synthesized.length;
    final playCalls = audio.playCalls;

    await engine.pause();
    expect(engine.state.status, NarrationStatus.paused);
    expect(audio.pauseCalls, 1);
    await engine.play();
    expect(engine.state.status, NarrationStatus.playing);
    expect(audio.playCalls, playCalls + 1);
    expect(provider.synthesized.length, synthCalls);
    await engine.stop();
  });

  test('synthesis failure pauses with message and retry recovers', () async {
    await setup();
    var attempts = 0;
    provider.handler = (text, voice) async {
      attempts++;
      if (attempts == 1) {
        throw const TtsProviderException('Network is unreachable.');
      }
      return provider.resultFor(text);
    };
    final segments = segmentsOf(['First.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.error);
    expect(engine.state.errorMessage, 'Network is unreachable.');
    expect(engine.state.currentSegment, segments.first);
    expect(audio.sources, isEmpty);

    await engine.retry();
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    expect(engine.state.errorMessage, isNull);
    expect(audio.sources, hasLength(1));
    expect(attempts, 2);
    await engine.stop();
  });

  test('cached segments play offline while uncached segments fail cleanly', () async {
    await setup();
    final segments = segmentsOf(['Cached.', 'Uncached.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    await waitFor(() => provider.synthesized.length == 2);
    await engine.stop();

    // Simulate offline: every fresh synthesis fails, cache remains.
    provider.handler = (text, voice) async {
      throw const TtsProviderException('Offline: no network.');
    };
    final beforeCalls = provider.synthesized.length;
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    expect(engine.state.currentSegment, segments.first);
    expect(provider.synthesized.length, beforeCalls);

    audio.completeSegment();
    await waitFor(() => engine.state.segmentIndex == 1);
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    expect(engine.state.currentSegment, segments[1]);
    expect(provider.synthesized.length, beforeCalls);
    await engine.stop();

    // Clear the cache: uncached synthesis fails with the concrete message.
    await harness.ttsCache.clearAll();
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 1,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.error);
    expect(engine.state.errorMessage, 'Offline: no network.');
    expect(engine.state.currentSegment, segments[1]);
  });

  test('jump to next reuses an in-flight prefetch without duplicate synthesis', () async {
    await setup();
    final gate = Completer<void>();
    provider.handler = (text, voice) async {
      if (text == 'One.') {
        await gate.future;
      }
      return provider.resultFor(text);
    };
    final segments = segmentsOf(['Zero.', 'One.', 'Two.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    // Prefetch of "One." is now in flight and gated.
    await waitFor(() => provider.synthesized.contains('One.'));

    final nextFuture = engine.next();
    await settle();
    gate.complete();
    await nextFuture;
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    expect(engine.state.segmentIndex, 1);
    expect(engine.state.currentSegment, segments[1]);
    expect(provider.synthesized.where((t) => t == 'One.').length, 1);
    expect(audio.sources.last.bytes, provider.resultFor('One.').audioBytes);
    await engine.stop();
  });

  test('stop cancels queued prefetch and clears the session', () async {
    await setup();
    final gate = Completer<void>();
    provider.handler = (text, voice) async {
      if (text == 'One.') {
        await gate.future;
      }
      return provider.resultFor(text);
    };
    final segments = segmentsOf(['Zero.', 'One.', 'Two.', 'Three.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    await waitFor(() => provider.synthesized.contains('One.'));
    await engine.stop();
    expect(engine.state.status, NarrationStatus.idle);
    expect(engine.state.hasActiveSession, isFalse);
    expect(engine.state.bookId, isNull);
    gate.complete();
    await settle(80);
    expect(provider.synthesized, isNot(contains('Three.')));
    expect(provider.synthesized.where((t) => t == 'Two.').length, lessThanOrEqualTo(1));
    expect(engine.state.status, NarrationStatus.idle);
  });

  test('prefetch failure does not disturb current playback', () async {
    await setup();
    provider.handler = (text, voice) async {
      if (text == 'Bad.') {
        throw const TtsProviderException('Prefetch failed.');
      }
      return provider.resultFor(text);
    };
    final segments = segmentsOf(['Good.', 'Bad.']);
    await engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(() => engine.state.status == NarrationStatus.playing);
    await waitFor(() => provider.synthesized.contains('Bad.'));
    await settle();
    expect(engine.state.status, NarrationStatus.playing);
    expect(engine.state.errorMessage, isNull);

    audio.completeSegment();
    await waitFor(() => engine.state.status == NarrationStatus.error);
    expect(engine.state.errorMessage, 'Prefetch failed.');
    expect(engine.state.currentSegment, segments[1]);
  });

  group('ElevenLabs position-to-sentence highlighting', () {
    test('maps player position through alignment to active sentence', () async {
      await setup(providerId: 'elevenlabs');
      const firstSentence = 'Hello world.';
      const secondSentence = 'Second sentence here.';
      const text = '$firstSentence $secondSentence';
      final secondStart = firstSentence.length + 1;
      final timing = timingForText(text);
      provider.handler = (t, voice) async {
        return provider.resultFor(t, timing: timing);
      };
      final segments = segmentsOf([text]);
      await engine.start(
        bookId: 'book1',
        bookTitle: 'Book',
        segments: segments,
        startIndex: 0,
        providerId: 'elevenlabs',
        model: const TtsModel(id: 'em', name: 'Eleven Model'),
        voice: const TtsVoice(id: 'v1', name: 'Voice'),
      );
      await waitFor(() => engine.state.status == NarrationStatus.playing);

      // Initial position maps to the first sentence.
      var range = engine.state.activeRange!;
      expect(range.paragraphId, 'p1');
      expect(range.endOffset, firstSentence.length);
      expect(text.substring(range.startOffset, range.endOffset), firstSentence);

      // Position at the whitespace between sentences skips forward to the
      // next sentence.
      final spaceMs = firstSentence.length * 100 + 50;
      audio.emitPosition(Duration(milliseconds: spaceMs));
      await waitFor(
        () => engine.state.activeRange?.startOffset == secondStart,
      );
      range = engine.state.activeRange!;
      expect(range.paragraphId, 'p1');
      expect(range.endOffset, text.length);
      expect(
        text.substring(range.startOffset, range.endOffset),
        secondSentence,
      );

      // Position 150ms → character 1, back inside the first sentence.
      audio.emitPosition(const Duration(milliseconds: 150));
      await waitFor(() => engine.state.activeRange?.startOffset == 0);
      range = engine.state.activeRange!;
      expect(range.endOffset, firstSentence.length);
      expect(range.paragraphId, 'p1');
      expect(text.substring(range.startOffset, range.endOffset), firstSentence);
      await engine.stop();
    });

    test('missing alignment highlights the whole segment and ignores position', () async {
      await setup(providerId: 'elevenlabs');
      const text = 'A sentence. Another sentence.';
      provider.handler = (t, voice) async => provider.resultFor(t);
      await engine.start(
        bookId: 'book1',
        bookTitle: 'Book',
        segments: segmentsOf([text]),
        startIndex: 0,
        providerId: 'elevenlabs',
        model: const TtsModel(id: 'em', name: 'Eleven Model'),
        voice: const TtsVoice(id: 'v1', name: 'Voice'),
      );
      await waitFor(() => engine.state.status == NarrationStatus.playing);
      final initialRange = engine.state.activeRange!;
      expect(initialRange.startOffset, 0);
      expect(initialRange.endOffset, text.length);
      audio.emitPosition(const Duration(milliseconds: 1500));
      await settle();
      expect(engine.state.activeRange, initialRange);
      await engine.stop();
    });
  });
}
