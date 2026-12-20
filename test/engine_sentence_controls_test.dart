import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/tts/credential_store.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/speech_chunking.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/fake_narration_backend.dart';
import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

class _FakeTimer implements Timer {
  _FakeTimer(this._callback);

  final void Function() _callback;
  bool _active = true;
  bool get canceled => !_active;

  @override
  void cancel() {
    _active = false;
  }

  @override
  bool get isActive => _active;

  @override
  int get tick => 0;

  void fire() {
    if (_active) {
      _active = false;
      _callback();
    }
  }
}

class _CloudProvider implements TtsProvider {
  @override
  String get id => 'openrouter';

  final List<String> texts = [];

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
      audioBytes: Uint8List.fromList([1, text.length & 0xFF]),
    );
  }
}

Future<void> _waitFor(bool Function() condition, {String reason = ''}) async {
  final deadline = DateTime.now().add(const Duration(seconds: 3));
  while (!condition()) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $reason');
    }
    await Future<void>.delayed(const Duration(milliseconds: 2));
  }
}

const _segments = [
  TtsSegment(
    id: 'p1:0-30',
    paragraphId: 'p1',
    chapterId: 'c1',
    chapterTitle: 'Chapter One',
    sourcePage: 1,
    startOffset: 0,
    endOffset: 30,
    text: 'First sentence. Second sentence.',
  ),
  TtsSegment(
    id: 'p2:0-15',
    paragraphId: 'p2',
    chapterId: 'c2',
    chapterTitle: 'Chapter Two',
    sourcePage: 2,
    startOffset: 0,
    endOffset: 15,
    text: 'Third sentence.',
  ),
];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'sentence timeline steps across and within segments and preserves pause',
    () async {
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: _segments,
        startIndex: 0,
        providerId: kSystemTtsProviderId,
        model: const TtsModel(id: 'system', name: 'Device speech'),
        speed: 1.0,
      );
      await _waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'playing',
      );
      expect(harness.engine.state.sentenceCount, 3);
      expect(harness.engine.state.sentenceIndex, 0);
      expect(harness.engine.state.sentenceText, 'First sentence.');
      expect(harness.engine.sentences, hasLength(3));
      expect(harness.engine.sentences[1].startOffset, 16);

      await harness.engine.nextSentence();
      await _waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.sentenceIndex == 1 &&
            fake.speaks.last.text == 'Second sentence.',
        reason: 'second sentence playing',
      );
      expect(harness.engine.state.segmentIndex, 0);

      await harness.engine.nextSentence();
      await _waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.sentenceIndex == 2 &&
            fake.speaks.last.text == 'Third sentence.',
        reason: 'third sentence in next segment',
      );
      expect(harness.engine.state.segmentIndex, 1);

      await harness.engine.previousSentence();
      await _waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            harness.engine.state.sentenceIndex == 1 &&
            fake.speaks.last.text == 'Second sentence.',
        reason: 'previous sentence',
      );

      await harness.engine.pause();
      expect(harness.engine.state.status, NarrationStatus.paused);
      await harness.engine.jumpToSentence(2);
      expect(harness.engine.state.status, NarrationStatus.paused);
      expect(harness.engine.state.sentenceIndex, 2);
      final speaksBeforeResume = fake.speaks.length;
      await harness.engine.play();
      await _waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.length == speaksBeforeResume + 1 &&
            fake.speaks.last.text == 'Third sentence.',
        reason: 'paused jump resumed at target',
      );
      await harness.engine.stop();
    },
  );

  test(
    'timed sleep timer pauses deterministically and disarms older timers',
    () async {
      final timers = <_FakeTimer>[];
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(
        systemSpeechBackend: fake,
        timerFactory: (duration, callback) {
          final timer = _FakeTimer(callback);
          timers.add(timer);
          return timer;
        },
      );
      addTearDown(harness.dispose);
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: _segments,
        startIndex: 0,
        providerId: kSystemTtsProviderId,
        model: const TtsModel(id: 'system', name: 'Device speech'),
        speed: 1.0,
      );
      await _waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
      );
      await harness.engine.setSleepTimer(SleepTimerMode.fiveMinutes);
      expect(timers, hasLength(1));
      expect(harness.engine.state.sleepTimer, SleepTimerMode.fiveMinutes);
      await harness.engine.setSleepTimer(SleepTimerMode.tenMinutes);
      expect(timers.first.canceled, isTrue);
      expect(harness.engine.state.sleepTimer, SleepTimerMode.tenMinutes);
      timers.last.fire();
      await _waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.paused &&
            harness.engine.state.sleepTimer == SleepTimerMode.off,
        reason: 'timer paused narration',
      );
      await harness.engine.stop();
    },
  );

  test(
    'sleep at end of sentence and end of chapter parks paused at boundary',
    () async {
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: _segments,
        startIndex: 0,
        providerId: kSystemTtsProviderId,
        model: const TtsModel(id: 'system', name: 'Device speech'),
        speed: 1.0,
      );
      await _waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
      );
      await harness.engine.setSleepTimer(SleepTimerMode.endOfSentence);
      fake.emitBoundary(16, 22);
      await _waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.paused &&
            harness.engine.state.sleepTimer == SleepTimerMode.off,
        reason: 'end of sentence park',
      );
      expect(harness.engine.state.sentenceIndex, 1);
      await harness.engine.play();
      await _waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.last.text == 'Second sentence.',
        reason: 'resume at next sentence',
      );

      await harness.engine.setSleepTimer(SleepTimerMode.endOfChapter);
      fake.completeUtterance();
      await _waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.paused &&
            harness.engine.state.sleepTimer == SleepTimerMode.off,
        reason: 'end of chapter park',
      );
      expect(harness.engine.state.segmentIndex, 1);
      expect(harness.engine.state.sentenceIndex, 2);
      await harness.engine.play();
      await _waitFor(
        () =>
            harness.engine.state.status == NarrationStatus.playing &&
            fake.speaks.last.text == 'Third sentence.',
        reason: 'resume next chapter',
      );
      await harness.engine.stop();
    },
  );

  test('repeat sentence restarts the active sentence and repeat paragraph loops paragraph', () async {
    final fake = FakeSystemSpeechBackend();
    final harness = await TestHarness.create(systemSpeechBackend: fake);
    addTearDown(harness.dispose);
    await harness.engine.start(
      bookId: 'book',
      bookTitle: 'Book',
      segments: _segments,
      startIndex: 0,
      providerId: kSystemTtsProviderId,
      model: const TtsModel(id: 'system', name: 'Device speech'),
      speed: 1.0,
    );
    await _waitFor(
      () => harness.engine.state.status == NarrationStatus.playing,
    );
    await harness.engine.setRepeatMode(NarrationRepeatMode.sentence);
    expect(harness.engine.state.repeatMode, NarrationRepeatMode.sentence);
    final speaksBefore = fake.speaks.length;
    fake.emitBoundary(16, 22);
    await _waitFor(
      () => fake.speaks.length > speaksBefore,
      reason: 'repeat sentence restarted',
    );
    expect(fake.speaks.last.text, 'First sentence. Second sentence.');
    expect(harness.engine.state.sentenceIndex, 0);

    await harness.engine.setRepeatMode(NarrationRepeatMode.paragraph);
    final speaksBeforeParagraph = fake.speaks.length;
    fake.completeUtterance();
    await _waitFor(
      () => fake.speaks.length > speaksBeforeParagraph,
      reason: 'repeat paragraph restarted',
    );
    expect(fake.speaks.last.text, 'First sentence. Second sentence.');
    expect(harness.engine.state.segmentIndex, 0);
    await harness.engine.setRepeatMode(NarrationRepeatMode.off);
    await harness.engine.stop();
  });

  test('cloud timing with audio duration supports seek, scrub and sentence progress', () async {
    final provider = _CloudProvider();
    final harness = await TestHarness.create(
      ttsProviders: {'openrouter': provider},
    );
    addTearDown(harness.dispose);
    await (harness.credentials as MemoryTtsCredentialStore).saveKey(
      'openrouter',
      'sk-test',
    );
    final audio = harness.audioBackend as FakeNarrationAudioBackend;
    audio.durationValue = const Duration(seconds: 10);
    await harness.engine.start(
      bookId: 'book',
      bookTitle: 'Book',
      segments: const [
        TtsSegment(
          id: 'p1:0-31',
          paragraphId: 'p1',
          chapterId: 'c1',
          chapterTitle: 'Chapter One',
          sourcePage: 1,
          startOffset: 0,
          endOffset: 31,
          text: 'First sentence. Second sentence.',
        ),
      ],
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
      speed: 1.0,
    );
    await _waitFor(
      () => harness.engine.state.status == NarrationStatus.playing,
      reason: 'cloud playing',
    );
    expect(harness.engine.state.duration, const Duration(seconds: 10));
    expect(harness.engine.estimatedTotalDuration, greaterThan(Duration.zero));

    audio.emitPosition(const Duration(seconds: 8));
    await _waitFor(
      () => harness.engine.state.sentenceIndex == 1,
      reason: 'sentence progressed from audio position',
    );
    expect(
      harness.engine.state.activeRange?.startOffset,
      0,
      reason: 'untimed cloud keeps whole-segment highlight',
    );
    expect(
      harness.engine.estimatedElapsed,
      greaterThan(const Duration(seconds: 4)),
    );

    await harness.engine.seekTo(const Duration(seconds: 20));
    expect(audio.seeks.last, const Duration(seconds: 10));
    expect(harness.engine.state.position, const Duration(seconds: 10));

    await harness.engine.jumpToSentence(0);
    expect(audio.seeks.last, Duration.zero);
    expect(harness.engine.state.sentenceIndex, 0);
    expect(harness.engine.state.status, NarrationStatus.playing);
    await harness.engine.stop();
  });

  test('device speeds extend to 3x and clamp per provider', () async {
    expect(TtsSettings.speedOptionsFor(kSystemTtsProviderId), contains(3.0));
    expect(TtsSettings.speedOptionsFor(kSystemTtsProviderId), contains(2.5));
    expect(TtsSettings.speedOptionsFor('openrouter'), isNot(contains(3.0)));
    expect(TtsSettings.snapSpeed(9, providerId: kSystemTtsProviderId), 3.0);
    expect(TtsSettings.snapSpeed(3.0, providerId: 'openrouter'), 2.0);
    final decoded = TtsSettings.decode(
      const TtsSettings(providerId: kSystemTtsProviderId, speed: 3.0).encode(),
    );
    expect(decoded.speed, 3.0);
    expect(decoded.copyWith(providerId: 'openrouter').speed, 2.0);
    expect(TtsSettings.decode('{"providerId":"system","speed":9}').speed, 3.0);

    final fake = FakeSystemSpeechBackend();
    final harness = await TestHarness.create(systemSpeechBackend: fake);
    addTearDown(harness.dispose);
    await harness.engine.start(
      bookId: 'book',
      bookTitle: 'Book',
      segments: _segments,
      startIndex: 0,
      providerId: kSystemTtsProviderId,
      model: const TtsModel(id: 'system', name: 'Device speech'),
      speed: 3.0,
    );
    await _waitFor(
      () => harness.engine.state.status == NarrationStatus.playing,
    );
    expect(harness.engine.state.speed, 3.0);
    expect(fake.speaks.first.speed, 3.0);
    await harness.engine.stop();
  });

  test('web speech utterance chunking keeps chunks short and ordered', () {
    final sentence =
        'This is a reasonably long sentence that should still fit comfortably inside one chunk. ';
    final text = List.generate(12, (i) => '$sentence Sentence $i.').join(' ');
    final chunks = splitSpeechUtterances(text);
    expect(chunks.length, greaterThan(1));
    for (final chunk in chunks) {
      expect(chunk.end - chunk.start, lessThanOrEqualTo(180));
      final piece = text.substring(chunk.start, chunk.end);
      expect(piece.trim(), piece);
    }
    // Chunks are ordered, non-overlapping, and cover the text content.
    for (var i = 1; i < chunks.length; i++) {
      expect(chunks[i].start, greaterThanOrEqualTo(chunks[i - 1].end));
    }
    final covered = chunks
        .map((c) => text.substring(c.start, c.end))
        .join(' ')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();
    expect(covered, text.replaceAll(RegExp(r'\s+'), ' ').trim());

    final single = splitSpeechUtterances('Short line.');
    expect(single, [(start: 0, end: 11)]);
    final noSpaces = splitSpeechUtterances('x' * 400, maxChars: 100);
    expect(noSpaces.length, 4);
    expect(noSpaces.every((c) => c.end - c.start <= 100), isTrue);
  });
}
