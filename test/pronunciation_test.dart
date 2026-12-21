import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/pronunciation.dart';
import 'package:pagevoice/features/tts/tts_chunker.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';

import 'support/fake_narration_backend.dart';
import 'support/test_harness.dart';

class _RecordingProvider implements TtsProvider {
  _RecordingProvider();

  @override
  final String id = 'openrouter';
  final List<String> synthesized = <String>[];
  final List<String?> synthesizedVoices = <String?>[];
  Future<TtsSynthesis> Function(String text, TtsVoice? voice)? handler;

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
    synthesized.add(text);
    synthesizedVoices.add(voice?.id);
    final custom = handler;
    if (custom != null) return custom(text, voice);
    return TtsSynthesis(audioBytes: Uint8List.fromList([1, text.length & 0xFF]));
  }
}

CharacterTiming timingFor(String text, {int stepMs = 100}) {
  return CharacterTiming(
    characters: text.split(''),
    startMs: [for (var i = 0; i < text.length; i++) i * stepMs],
    endMs: [for (var i = 0; i < text.length; i++) i * stepMs + stepMs],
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

PronunciationEntry _entry(
  String source,
  String replacement, {
  String id = 'e1',
  bool enabled = true,
}) => PronunciationEntry(
  id: id,
  source: source,
  replacement: replacement,
  enabled: enabled,
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('pronounceText matching rules', () {
    test('matches whole words case-insensitively and preserves punctuation', () {
      final result = pronounceText(
        'Said ai, AI! Rain said nothing; "ai."',
        [_entry('ai', 'eye')],
      );
      expect(result.text, 'Said eye, eye! Rain said nothing; "eye."');
      expect(result.modified, isTrue);
      expect(result.replacementCount, 3);
      expect(pronounceText('Said', [_entry('ai', 'eye')]).text, 'Said');
      expect(pronounceText('aim', [_entry('ai', 'eye')]).text, 'aim');
    });

    test('multi-word phrases match across whitespace only and keep punctuation',
        () {
      final entries = [_entry('New York', 'Noo Yawk')];
      expect(
        pronounceText('Visit New   York, then New York.', entries).text,
        'Visit Noo Yawk, then Noo Yawk.',
      );
      expect(
        pronounceText('Visit New\nYork', entries).text,
        'Visit Noo Yawk',
      );
      expect(
        pronounceText('Visit New, York', entries).text,
        'Visit New, York',
      );
    });

    test('disabled entries are ignored, longest match wins, empty source ignored',
        () {
      final entries = [
        PronunciationEntry(id: 'off', source: 'cat', replacement: 'dog', enabled: false),
        _entry('New York', 'NYC', id: 'long'),
        _entry('New', 'Noo', id: 'short'),
      ];
      expect(
        pronounceText('cat New York New', entries).text,
        'cat NYC Noo',
      );
      expect(pronounceText('Hello', [_entry('   ', 'x')]).text, 'Hello');
    });

    test('identity fast-path matches original when no entry applies', () {
      final result = pronounceText('Hello world.', [_entry('planet', 'world')]);
      expect(result.modified, isFalse);
      expect(result.text, 'Hello world.');
      expect(result.originalStartForSpoken(4), 4);
      expect(result.originalSpanForSpoken(2, 5), (start: 2, end: 5));
      expect(result.spokenIndexForOriginalLocal(6), 6);
    });

    test('maps spoken characters and spans back to original words', () {
      const original = 'Hello world. Second sentence here.';
      final result = pronounceText(
        original,
        [_entry('Second', 'Sekondd')],
      );
      expect(result.text, 'Hello world. Sekondd sentence here.');
      final spokenSentence = result.text.indexOf('sentence');
      expect(result.text.substring(spokenSentence - 8, spokenSentence - 1), 'Sekondd');
      // Spoken "sentence" maps to original "sentence" (offset 20).
      expect(result.originalStartForSpoken(spokenSentence), 20);
      // Any character inside the replacement maps to the original word span.
      final replacementStart = result.text.indexOf('Sekondd');
      expect(result.originalSpanForSpoken(replacementStart, replacementStart + 7), (start: 13, end: 19));
      expect(result.originalStartForSpoken(replacementStart + 3), 13);
      expect(result.spokenIndexForOriginalLocal(20), spokenSentence);
      expect(result.spokenIndexForOriginalLocal(14), replacementStart);
    });

    test('apostrophes and hyphens stay inside word tokens', () {
      final result = pronounceText(
        "Don't re-read well-known books.",
        [_entry("don't", 'dohnt'), _entry('re-read', 'ree-reed')],
      );
      expect(result.text, 'dohnt ree-reed well-known books.');
    });
  });

  group('Engine pronunciation application', () {
    late _RecordingProvider provider;
    late TestHarness harness;

    Future<void> setUpHarness() async {
      provider = _RecordingProvider();
      harness = await TestHarness.create(ttsProviders: {'openrouter': provider});
      await harness.credentials.saveKey('openrouter', 'sk-test-key');
    }

    tearDown(() async {
      await harness.dispose();
    });

    test('applies substitutions only to synthesized text and cache keys', () async {
      await setUpHarness();
      const original = 'The cat sat. Another sentence.';
      final segment = TtsSegment(
        id: 'p1:0-${original.length}',
        paragraphId: 'p1',
        chapterId: 'c1',
        chapterTitle: 'Chapter One',
        sourcePage: 1,
        startOffset: 0,
        endOffset: original.length,
        text: original,
      );
      final entry = _entry('cat', 'kat');
      await harness.engine.start(
        bookId: 'book1',
        bookTitle: 'Book',
        segments: [segment],
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        pronunciations: [entry],
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'playing with pronunciation',
      );
      expect(provider.synthesized, ['The kat sat. Another sentence.']);
      // Displayed segment/range stay tied to the original text.
      expect(harness.engine.state.currentSegment?.text, original);
      expect(harness.engine.state.activeRange?.startOffset, 0);
      expect(harness.engine.state.activeRange?.endOffset, original.length);
      expect(
        harness.engine.state.sentenceText,
        'The cat sat.',
      );
      final entries = await harness.repository.getTtsCacheEntries();
      expect(entries, hasLength(1));
      expect(
        entries.single.cacheKey,
        ttsCacheKey(
          providerId: 'openrouter',
          modelId: 'model-a',
          voiceId: '',
          text: 'The kat sat. Another sentence.',
        ),
      );
      expect(
        entries.single.cacheKey,
        isNot(
          ttsCacheKey(
            providerId: 'openrouter',
            modelId: 'model-a',
            voiceId: '',
            text: original,
          ),
        ),
      );
      await harness.engine.stop();

      // Editing the dictionary changes the cache key and re-synthesizes.
      await harness.engine.start(
        bookId: 'book1',
        bookTitle: 'Book',
        segments: [segment],
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        pronunciations: [_entry('cat', 'khat')],
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'playing after edit',
      );
      expect(provider.synthesized, [
        'The kat sat. Another sentence.',
        'The khat sat. Another sentence.',
      ]);
      await harness.engine.stop();

      // Without entries the original v1 cache key is preserved for existing
      // cached audio compatibility.
      await harness.engine.start(
        bookId: 'book1',
        bookTitle: 'Book',
        segments: [segment],
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'playing original',
      );
      expect(provider.synthesized.last, original);
      final keys = (await harness.repository.getTtsCacheEntries())
          .map((entry) => entry.cacheKey)
          .toSet();
      expect(
        keys.contains(
          ttsCacheKey(
            providerId: 'openrouter',
            modelId: 'model-a',
            voiceId: '',
            text: original,
          ),
        ),
        isTrue,
      );
      await harness.engine.stop();
    });

    test('maps length-changing pronunciation timings back to original sentence and word', () async {
      await setUpHarness();
      const original = 'Hello world. Second sentence here.';
      const spoken = 'Hello world. Sekondd sentence here.';
      provider.handler = (text, voice) async {
        expect(text, spoken);
        return TtsSynthesis(
          audioBytes: Uint8List.fromList([7, 7]),
          timing: timingFor(text),
        );
      };
      final segment = TtsSegment(
        id: 'p1:0-${original.length}',
        paragraphId: 'p1',
        chapterId: 'c1',
        chapterTitle: 'Chapter One',
        sourcePage: 1,
        startOffset: 0,
        endOffset: original.length,
        text: original,
      );
      await harness.engine.start(
        bookId: 'book1',
        bookTitle: 'Book',
        segments: [segment],
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        pronunciations: [_entry('Second', 'Sekondd')],
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'playing timed pronunciation',
      );
      final audio = harness.audioBackend as FakeNarrationAudioBackend;
      // Inside the replacement: maps to the original word "Second".
      final replacementIndex = spoken.indexOf('Sekondd');
      audio.emitPosition(
        Duration(milliseconds: replacementIndex * 100 + 50),
      );
      await waitFor(
        () => harness.engine.state.activeWordRange?.startOffset == 13,
        reason: 'word inside replacement maps to original word',
      );
      expect(harness.engine.state.activeWordRange?.endOffset, 19);
      expect(harness.engine.state.activeRange?.startOffset, 13);
      expect(harness.engine.state.activeRange?.endOffset, original.length);

      // Inside the unchanged word "sentence" after the replacement.
      final sentenceIndex = spoken.indexOf('sentence');
      audio.emitPosition(Duration(milliseconds: sentenceIndex * 100 + 50));
      await waitFor(
        () => harness.engine.state.activeWordRange?.startOffset == 20,
        reason: 'word after replacement maps to original offset',
      );
      expect(harness.engine.state.activeWordRange?.endOffset, 28);
      expect(harness.engine.state.activeRange?.startOffset, 13);
      expect(harness.engine.state.activeRange?.endOffset, original.length);
      expect(harness.engine.state.sentenceText, 'Second sentence here.');
      // Seeking uses mapped timings and still lands on the original word.
      await harness.engine.seekTo(const Duration(milliseconds: 1650));
      expect(harness.engine.state.activeRange?.startOffset, 13);
      expect(harness.engine.state.activeWordRange?.startOffset, 13);
      expect(harness.engine.state.activeWordRange?.endOffset, 19);
      await harness.engine.stop();
    });

    test('degrades to sentence progress when alignment is missing or invalid', () async {
      await setUpHarness();
      const original = 'Alpha beta. Gamma delta.';
      const spoken = 'Alfa beta. Gamma delta.';
      provider.handler = (text, voice) async {
        return TtsSynthesis(
          audioBytes: Uint8List.fromList([1, 2]),
          // Malformed partial alignment is ignored for word/sentence timing.
          timing: CharacterTiming(
            characters: ['a', 'b'],
            startMs: [0],
            endMs: [100],
          ),
        );
      };
      final segment = TtsSegment(
        id: 'p1:0-${original.length}',
        paragraphId: 'p1',
        chapterId: 'c1',
        chapterTitle: 'Chapter One',
        sourcePage: 1,
        startOffset: 0,
        endOffset: original.length,
        text: original,
      );
      await harness.engine.start(
        bookId: 'book1',
        bookTitle: 'Book',
        segments: [segment],
        startIndex: 0,
        providerId: 'openrouter',
        model: const TtsModel(id: 'model-a', name: 'Model A'),
        pronunciations: [_entry('Alpha', 'Alfa')],
      );
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
        reason: 'playing with invalid timing',
      );
      expect(provider.synthesized, [spoken]);
      expect(harness.engine.state.activeWordRange, isNull);
      expect(harness.engine.state.activeRange?.startOffset, 0);
      expect(harness.engine.state.activeRange?.endOffset, original.length);
      final audio = harness.audioBackend as FakeNarrationAudioBackend;
      audio.emitPosition(const Duration(milliseconds: 1400));
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(harness.engine.state.activeWordRange, isNull);
      await harness.engine.stop();
    });
  });
}
