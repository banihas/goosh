import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/narration_plan.dart';
import 'package:pagevoice/features/tts/pronunciation.dart';
import 'package:pagevoice/features/tts/tts_chunker.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';

import 'support/fake_narration_backend.dart';
import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

class _FakeTimer implements Timer {
  _FakeTimer(this.duration, this._callback);

  final Duration duration;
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
  final String id = 'openrouter';
  final List<String> synthesized = <String>[];
  final List<String?> synthesizedVoices = <String?>[];
  CharacterTiming Function(String text)? timingBuilder;

  @override
  Future<List<TtsModel>> models(String apiKey) async => const [
    TtsModel(
      id: 'model-a',
      name: 'Model A',
      supportedVoices: [
        TtsVoice(id: 'alloy', name: 'Alloy'),
        TtsVoice(id: 'echo', name: 'Echo'),
      ],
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
    synthesized.add(text);
    synthesizedVoices.add(voice?.id);
    return TtsSynthesis(
      audioBytes: Uint8List.fromList([5, text.length & 0xFF]),
      timing: timingBuilder?.call(text) ?? timingFor(text),
    );
  }
}

CharacterTiming timingFor(String text, {int stepMs = 100}) {
  return CharacterTiming(
    characters: text.split(''),
    startMs: [for (var i = 0; i < text.length; i++) i * stepMs],
    endMs: [for (var i = 0; i < text.length; i++) i * stepMs + stepMs],
  );
}

TtsSegment segmentFor(
  String paragraphId,
  String text, {
  String chapterId = 'c1',
}) {
  return TtsSegment(
    id: '$paragraphId:0-${text.length}',
    paragraphId: paragraphId,
    chapterId: chapterId,
    chapterTitle: chapterId == 'c1' ? 'Chapter One' : 'Chapter Two',
    sourcePage: 1,
    startOffset: 0,
    endOffset: text.length,
    text: text,
  );
}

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

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('TtsSettings audio depth preferences', () {
    test('defaults, snapping, effective pitch and JSON round-trip', () {
      const defaults = TtsSettings();
      expect(defaults.pitch, 1.0);
      expect(defaults.pauseMode, NarrationPauseMode.off);
      expect(defaults.secondaryVoiceId, '');
      expect(defaults.voiceCastMode, VoiceCastMode.off);
      expect(defaults.pronunciations, isEmpty);
      expect(defaults.hasSecondaryVoice, isFalse);

      expect(defaults.copyWith(pitch: 9).pitch, TtsSettings.maxPitch);
      expect(defaults.copyWith(pitch: 0.1).pitch, TtsSettings.minPitch);
      expect(defaults.copyWith(pitch: 1.26).pitch, 1.3);
      expect(defaults.copyWith(pitch: 0.84).pitch, 0.8);

      expect(TtsSettings.supportsPitchFor(kSystemTtsProviderId), isTrue);
      expect(TtsSettings.supportsPitchFor('openrouter'), isFalse);
      expect(
        const TtsSettings(
          providerId: kSystemTtsProviderId,
          pitch: 1.4,
        ).effectivePitchFor(kSystemTtsProviderId),
        1.4,
      );
      expect(
        const TtsSettings(pitch: 1.4).effectivePitchFor('openrouter'),
        1.0,
      );

      expect(NarrationPauseMode.off.duration, Duration.zero);
      expect(
        NarrationPauseMode.short.duration,
        const Duration(milliseconds: 250),
      );
      expect(
        NarrationPauseMode.medium.duration,
        const Duration(milliseconds: 500),
      );
      expect(NarrationPauseMode.long.duration, const Duration(seconds: 1));

      final settings = const TtsSettings().copyWith(
        providerId: kSystemTtsProviderId,
        voiceId: 'voice-one',
        speed: 1.5,
        pitch: 1.3,
        pauseMode: NarrationPauseMode.medium,
        secondaryVoiceId: 'voice-two',
        voiceCastMode: VoiceCastMode.paragraph,
        pronunciations: const [
          PronunciationEntry(id: 'p1', source: 'quay', replacement: 'key'),
          PronunciationEntry(
            id: 'p2',
            source: 'read',
            replacement: 'red',
            enabled: false,
          ),
        ],
      );
      final decoded = TtsSettings.decode(settings.encode());
      expect(decoded, settings);
      expect(decoded.pitch, 1.3);
      expect(decoded.pauseMode, NarrationPauseMode.medium);
      expect(decoded.secondaryVoiceId, 'voice-two');
      expect(decoded.voiceCastMode, VoiceCastMode.paragraph);
      expect(decoded.pronunciations, settings.pronunciations);
      expect(decoded.enabledPronunciations, [settings.pronunciations.first]);
      expect(decoded.hasSecondaryVoice, isTrue);
    });

    test('legacy and malformed JSON decode with safe defaults', () {
      final legacy = TtsSettings.decode(
        '{"providerId":"elevenlabs","modelId":"m","voiceId":"v","speed":1.5}',
      );
      expect(legacy.providerId, 'elevenlabs');
      expect(legacy.modelId, 'm');
      expect(legacy.speed, 1.5);
      expect(legacy.pitch, 1.0);
      expect(legacy.pauseMode, NarrationPauseMode.off);
      expect(legacy.voiceCastMode, VoiceCastMode.off);
      expect(legacy.pronunciations, isEmpty);

      final malformed = TtsSettings.fromJson({
        'providerId': 'bogus',
        'pitch': 99,
        'pauseMode': 'forever',
        'voiceCastMode': 'random',
        'secondaryVoiceId': 123,
        'pronunciations': [
          'not a map',
          {'id': '', 'source': 'a', 'replacement': 'b'},
          {'id': 'ok', 'source': '  Hello ', 'replacement': ' hi '},
          {'id': 'ok', 'source': 'dup', 'replacement': 'x'},
          {'id': 'disabled', 'source': 'no', 'replacement': 'yes', 'enabled': false},
        ],
      });
      expect(malformed.providerId, 'openrouter');
      expect(malformed.pitch, 2.0);
      expect(malformed.pauseMode, NarrationPauseMode.off);
      expect(malformed.voiceCastMode, VoiceCastMode.off);
      expect(malformed.secondaryVoiceId, '');
      expect(malformed.pronunciations, hasLength(2));
      expect(malformed.pronunciations.first.source, 'Hello');
      expect(malformed.pronunciations.first.replacement, 'hi');
      expect(malformed.pronunciations.last.enabled, isFalse);
    });
  });

  group('Pitch on system speech', () {
    test('engine forwards clamped pitch on initial speech and speed restarts', () async {
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      final segments = [segmentFor('p1', 'First sentence. Second sentence.')];
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: segments,
        startIndex: 0,
        providerId: kSystemTtsProviderId,
        model: const TtsModel(id: 'system', name: 'Device speech'),
        voice: const TtsVoice(id: 'voice-one', name: 'Voice One'),
        speed: 1.0,
        pitch: 1.4,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'system speech playing',
      );
      expect(fake.speaks, hasLength(1));
      expect(fake.speaks.first.pitch, closeTo(1.4, 0.001));
      expect(fake.speaks.first.voiceId, 'voice-one');

      await harness.engine.setSpeed(1.75);
      await waitFor(
        () => fake.speaks.length == 2,
        reason: 'restart at new speed',
      );
      expect(fake.speaks.last.pitch, closeTo(1.4, 0.001));
      expect(fake.speaks.last.speed, 1.75);
      await harness.engine.stop();
    });

    test('engine clamps out-of-range pitch to 0.5-2.0', () async {
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: [segmentFor('p1', 'Hello.')],
        startIndex: 0,
        providerId: kSystemTtsProviderId,
        model: const TtsModel(id: 'system', name: 'Device speech'),
        pitch: 9,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
      );
      expect(fake.speaks.single.pitch, 2.0);
      await harness.engine.stop();
    });
  });

  group('Pause scheduling', () {
    test('cloud sentence boundary pause schedules 250ms silence and resumes', () async {
      final timers = <_FakeTimer>[];
      final provider = _CloudProvider();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
        timerFactory: (duration, callback) {
          final timer = _FakeTimer(duration, callback);
          timers.add(timer);
          return timer;
        },
      );
      addTearDown(harness.dispose);
      await harness.credentials.saveKey('openrouter', 'sk-test');
      final audio = harness.audioBackend as FakeNarrationAudioBackend;
      audio.durationValue = const Duration(milliseconds: 2500);
      const text = 'One two. Three four.';
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: [segmentFor('p1', text)],
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        voice: const TtsVoice(id: 'alloy', name: 'Alloy'),
        pauseMode: NarrationPauseMode.short,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'playing',
      );
      final pausesBefore = audio.pauseCalls;
      // Position inside the first sentence: no pause scheduled.
      audio.emitPosition(const Duration(milliseconds: 550));
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(timers, isEmpty);
      expect(audio.pauseCalls, pausesBefore);

      // Crossing into the second sentence pauses audio for 250ms.
      audio.emitPosition(const Duration(milliseconds: 950));
      await waitFor(
        () => timers.isNotEmpty,
        reason: 'sentence boundary pause timer',
      );
      expect(harness.engine.state.sentenceIndex, 1);
      expect(timers.single.duration, const Duration(milliseconds: 250));
      expect(audio.pauseCalls, pausesBefore + 1);
      final playsBefore = audio.playCalls;
      timers.single.fire();
      await waitFor(() => audio.playCalls == playsBefore + 1);
      expect(harness.engine.state.status, NarrationStatus.playing);

      // Manual pause cancels a pending boundary pause and prevents resume.
      audio.emitPosition(const Duration(milliseconds: 150));
      await Future<void>.delayed(const Duration(milliseconds: 20));
      audio.emitPosition(const Duration(milliseconds: 950));
      await waitFor(() => timers.length == 2, reason: 'second boundary pause');
      await harness.engine.pause();
      expect(timers.last.canceled, isTrue);
      expect(harness.engine.state.status, NarrationStatus.paused);
      final playsAfterPause = audio.playCalls;
      timers.last.fire();
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(audio.playCalls, playsAfterPause);
      expect(harness.engine.state.status, NarrationStatus.paused);
      await harness.engine.play();
      expect(harness.engine.state.status, NarrationStatus.playing);
      await harness.engine.stop();
    });

    test('cloud paragraph transition waits for the configured pause', () async {
      final timers = <_FakeTimer>[];
      final provider = _CloudProvider();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
        timerFactory: (duration, callback) {
          final timer = _FakeTimer(duration, callback);
          timers.add(timer);
          return timer;
        },
      );
      addTearDown(harness.dispose);
      await harness.credentials.saveKey('openrouter', 'sk-test');
      final audio = harness.audioBackend as FakeNarrationAudioBackend;
      audio.durationValue = const Duration(milliseconds: 1200);
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: [
          segmentFor('p1', 'First paragraph.'),
          segmentFor('p2', 'Second paragraph.'),
        ],
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        pauseMode: NarrationPauseMode.medium,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
      );
      expect(audio.sources, hasLength(1));
      audio.completeSegment();
      await waitFor(() => timers.isNotEmpty, reason: 'paragraph pause timer');
      expect(timers.single.duration, const Duration(milliseconds: 500));
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(audio.sources, hasLength(1));
      timers.single.fire();
      await waitFor(
        () =>
            harness.engine.state.segmentIndex == 1 &&
            harness.engine.state.status == NarrationStatus.playing,
        reason: 'second paragraph starts after pause',
      );
      expect(audio.sources, hasLength(2));
      await harness.engine.stop();
    });

    test('system speech speaks sentence by sentence with configured pause', () async {
      final timers = <_FakeTimer>[];
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(
        systemSpeechBackend: fake,
        timerFactory: (duration, callback) {
          final timer = _FakeTimer(duration, callback);
          timers.add(timer);
          return timer;
        },
      );
      addTearDown(harness.dispose);
      const text = 'First sentence. Second sentence.';
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: [segmentFor('p1', text)],
        startIndex: 0,
        providerId: kSystemTtsProviderId,
        model: const TtsModel(id: 'system', name: 'Device speech'),
        pauseMode: NarrationPauseMode.short,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
      );
      expect(fake.speaks, hasLength(1));
      expect(fake.speaks.single.text, 'First sentence.');
      expect(harness.engine.state.activeRange?.startOffset, 0);
      expect(harness.engine.state.activeRange?.endOffset, 15);

      fake.completeUtterance();
      await waitFor(() => timers.isNotEmpty, reason: 'system pause timer');
      expect(timers.single.duration, const Duration(milliseconds: 250));
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(fake.speaks, hasLength(1));
      timers.single.fire();
      await waitFor(
        () => fake.speaks.length == 2,
        reason: 'second sentence speaks after pause',
      );
      expect(fake.speaks.last.text, 'Second sentence.');
      expect(harness.engine.state.sentenceIndex, 1);
      expect(harness.engine.state.activeRange?.startOffset, 16);
      expect(harness.engine.state.activeRange?.endOffset, 32);

      fake.completeUtterance();
      await waitFor(
        () => harness.engine.state.completed,
        reason: 'book completes',
      );
      await harness.engine.stop();
    });

    test('system pause can be cancelled by manual pause without auto-advance', () async {
      final timers = <_FakeTimer>[];
      final fake = FakeSystemSpeechBackend();
      final harness = await TestHarness.create(
        systemSpeechBackend: fake,
        timerFactory: (duration, callback) {
          final timer = _FakeTimer(duration, callback);
          timers.add(timer);
          return timer;
        },
      );
      addTearDown(harness.dispose);
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: [segmentFor('p1', 'First. Second.')],
        startIndex: 0,
        providerId: kSystemTtsProviderId,
        model: const TtsModel(id: 'system', name: 'Device speech'),
        pauseMode: NarrationPauseMode.long,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
      );
      fake.completeUtterance();
      await waitFor(() => timers.isNotEmpty);
      expect(timers.single.duration, const Duration(seconds: 1));
      await harness.engine.pause();
      expect(timers.single.canceled, isTrue);
      timers.single.fire();
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(fake.speaks, hasLength(1));
      expect(harness.engine.state.status, NarrationStatus.paused);
      await harness.engine.stop();
    });
  });

  group('Voice cast alternation', () {
    const primary = TtsVoice(id: 'alloy', name: 'Alloy');
    const secondary = TtsVoice(id: 'echo', name: 'Echo');
    final chapterOneA = segmentFor('p1', 'One.', chapterId: 'c1');
    final chapterOneB = segmentFor('p2', 'Two.', chapterId: 'c1');
    final chapterTwoA = segmentFor('p3', 'Three.', chapterId: 'c2');
    final chapterTwoB = segmentFor('p4', 'Four.', chapterId: 'c2');

    test('maps paragraphs and chapters deterministically with fallbacks', () {
      final segments = [chapterOneA, chapterOneB, chapterTwoA, chapterTwoB];
      final byParagraph = VoiceCastPlan.build(
        segments: segments,
        mode: VoiceCastMode.paragraph,
        primary: primary,
        secondary: secondary,
      );
      expect(byParagraph.isActive, isTrue);
      expect(byParagraph.fallsBackToPrimary, isFalse);
      expect(
        segments.map((s) => byParagraph.voiceFor(s)?.id).toList(),
        ['alloy', 'echo', 'alloy', 'echo'],
      );
      expect(
        byParagraph.speakingLabelFor(chapterOneB),
        'Second voice · Echo',
      );
      expect(byParagraph.speakingLabelFor(chapterOneA), 'Primary voice · Alloy');

      final byChapter = VoiceCastPlan.build(
        segments: segments,
        mode: VoiceCastMode.chapter,
        primary: primary,
        secondary: secondary,
      );
      expect(
        segments.map((s) => byChapter.voiceFor(s)?.id).toList(),
        ['alloy', 'alloy', 'echo', 'echo'],
      );

      final off = VoiceCastPlan.build(
        segments: segments,
        mode: VoiceCastMode.off,
        primary: primary,
        secondary: secondary,
      );
      expect(off.isActive, isFalse);
      expect(off.speakingLabelFor(chapterOneA), isNull);

      final missing = VoiceCastPlan.build(
        segments: segments,
        mode: VoiceCastMode.paragraph,
        primary: primary,
        secondary: null,
      );
      expect(missing.isActive, isFalse);
      expect(missing.fallsBackToPrimary, isTrue);
      expect(segments.every((s) => missing.voiceFor(s) == primary), isTrue);

      final duplicate = VoiceCastPlan.build(
        segments: segments,
        mode: VoiceCastMode.paragraph,
        primary: primary,
        secondary: primary,
      );
      expect(duplicate.isActive, isFalse);
      expect(duplicate.fallsBackToPrimary, isTrue);

      final systemDefault = VoiceCastPlan.build(
        segments: segments,
        mode: VoiceCastMode.paragraph,
        primary: null,
        secondary: const TtsVoice(id: 'voice-two', name: 'Voice Two'),
      );
      expect(systemDefault.voiceFor(chapterOneA), isNull);
      expect(systemDefault.voiceFor(chapterOneB)?.id, 'voice-two');

      expect(VoiceCastPlan.voiceDisplayName(null), 'System default');
      expect(
        VoiceCastPlan.voiceDisplayName(const TtsVoice(id: '', name: '')),
        'System default',
      );
    });

    test('engine alternates cloud voices by paragraph and keeps cast-aware cache keys', () async {
      final provider = _CloudProvider();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
      );
      addTearDown(harness.dispose);
      await harness.credentials.saveKey('openrouter', 'sk-test');
      final audio = harness.audioBackend as FakeNarrationAudioBackend;
      audio.durationValue = const Duration(milliseconds: 1000);
      final segments = [
        segmentFor('p1', 'First paragraph.'),
        segmentFor('p2', 'Second paragraph.'),
        segmentFor('p3', 'Third paragraph.'),
      ];
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: segments,
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        voice: primary,
        secondaryVoice: secondary,
        voiceCastMode: VoiceCastMode.paragraph,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'cast playing',
      );
      await waitFor(
        () => provider.synthesized.length == 3,
        reason: 'prefetch all paragraph clips',
      );
      expect(provider.synthesizedVoices, ['alloy', 'echo', 'alloy']);
      expect(harness.engine.state.speakingVoiceLabel, 'Primary voice · Alloy');
      expect(harness.engine.state.voiceName, 'Alloy');

      // Cache entries are keyed with each paragraph's active cast voice.
      final entries = await harness.repository.getTtsCacheEntries();
      final keys = entries.map((entry) => entry.cacheKey).toSet();
      expect(
        keys,
        containsAll([
          ttsCacheKey(
            providerId: 'openrouter',
            modelId: 'model-a',
            voiceId: 'alloy',
            text: 'First paragraph.',
          ),
          ttsCacheKey(
            providerId: 'openrouter',
            modelId: 'model-a',
            voiceId: 'echo',
            text: 'Second paragraph.',
          ),
          ttsCacheKey(
            providerId: 'openrouter',
            modelId: 'model-a',
            voiceId: 'alloy',
            text: 'Third paragraph.',
          ),
        ]),
      );
      expect(
        keys.contains(
          ttsCacheKey(
            providerId: 'openrouter',
            modelId: 'model-a',
            voiceId: 'alloy',
            text: 'Second paragraph.',
          ),
        ),
        isFalse,
      );

      audio.completeSegment();
      await waitFor(
        () =>
            harness.engine.state.segmentIndex == 1 &&
            harness.engine.state.status == NarrationStatus.playing,
        reason: 'second paragraph active',
      );
      expect(harness.engine.state.speakingVoiceLabel, 'Second voice · Echo');
      expect(harness.engine.state.voiceName, 'Echo');
      expect(harness.engine.state.voiceId, 'echo');
      await harness.engine.stop();
    });

    test('engine alternates by chapter and falls back cleanly without a secondary voice', () async {
      final provider = _CloudProvider();
      final harness = await TestHarness.create(
        ttsProviders: {'openrouter': provider},
      );
      addTearDown(harness.dispose);
      await harness.credentials.saveKey('openrouter', 'sk-test');
      final segments = [
        segmentFor('p1', 'Chapter one first.', chapterId: 'c1'),
        segmentFor('p2', 'Chapter two first.', chapterId: 'c2'),
        segmentFor('p3', 'Chapter two second.', chapterId: 'c2'),
      ];
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: segments,
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        voice: primary,
        secondaryVoice: secondary,
        voiceCastMode: VoiceCastMode.chapter,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
      );
      await waitFor(() => provider.synthesized.length == 3);
      expect(provider.synthesizedVoices, ['alloy', 'echo', 'echo']);
      await harness.engine.stop();

      // Missing/invalid secondary falls back to primary with no cast label.
      final fallbackProvider = _CloudProvider();
      final fallback = await TestHarness.create(
        ttsProviders: {'openrouter': fallbackProvider},
      );
      addTearDown(fallback.dispose);
      await fallback.credentials.saveKey('openrouter', 'sk-test');
      await fallback.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: segments.take(2).toList(),
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        voice: primary,
        secondaryVoice: null,
        voiceCastMode: VoiceCastMode.paragraph,
      );
      await waitFor(
        () => fallback.engine.state.status == NarrationStatus.playing,
      );
      await waitFor(() => fallbackProvider.synthesized.length == 2);
      expect(fallbackProvider.synthesizedVoices, ['alloy', 'alloy']);
      expect(fallback.engine.state.speakingVoiceLabel, isNull);
      await fallback.engine.stop();
    });

    test('system voice cast passes alternating voice ids to device speech', () async {
      final fake = FakeSystemSpeechBackend(
        voicesList: const [
          TtsVoice(id: 'voice-one', name: 'Voice One'),
          TtsVoice(id: 'voice-two', name: 'Voice Two'),
        ],
      );
      final harness = await TestHarness.create(systemSpeechBackend: fake);
      addTearDown(harness.dispose);
      await harness.engine.start(
        bookId: 'book',
        bookTitle: 'Book',
        segments: [
          segmentFor('p1', 'First paragraph.'),
          segmentFor('p2', 'Second paragraph.'),
        ],
        startIndex: 0,
        providerId: kSystemTtsProviderId,
        model: const TtsModel(id: 'system', name: 'Device speech'),
        voice: const TtsVoice(id: 'voice-one', name: 'Voice One'),
        secondaryVoice: const TtsVoice(id: 'voice-two', name: 'Voice Two'),
        voiceCastMode: VoiceCastMode.paragraph,
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
      );
      expect(fake.speaks.single.voiceId, 'voice-one');
      expect(harness.engine.state.speakingVoiceLabel, 'Primary voice · Voice One');
      fake.completeUtterance();
      await waitFor(
        () =>
            fake.speaks.length == 2 &&
            harness.engine.state.status == NarrationStatus.playing,
        reason: 'second paragraph speaks with second voice',
      );
      expect(fake.speaks.last.voiceId, 'voice-two');
      expect(harness.engine.state.speakingVoiceLabel, 'Second voice · Voice Two');
      await harness.engine.stop();
    });
  });
}
