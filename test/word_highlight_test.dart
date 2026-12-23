import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:pagevoice/features/extraction/extraction_types.dart';
import 'package:pagevoice/features/reader/pagination/paginator.dart';
import 'package:pagevoice/features/reader/reader_slice_widget.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_provider.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/ui/theme.dart';

import 'support/fake_narration_backend.dart';
import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

class _TimingProvider implements TtsProvider {
  _TimingProvider();

  @override
  final String id = 'openrouter';
  final List<String> synthesized = <String>[];
  int failNext = 0;
  CharacterTiming Function(String text)? timingBuilder;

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
    if (failNext > 0) {
      failNext--;
      throw const TtsProviderException('Temporary failure.');
    }
    final timing = timingBuilder?.call(text) ?? timingFor(text);
    return TtsSynthesis(
      audioBytes: Uint8List.fromList([3, text.length & 0xFF, 4]),
      timing: timing,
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

TtsSegment segmentFor(String paragraphId, String text, {String chapterId = 'c1'}) {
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
  setUpAll(loadTestFonts);

  test('CharacterTiming rejects partial alignment and tolerates gaps', () {
    expect(
      CharacterTiming.tryFromAlignment({
        'characters': ['a', 'b'],
        'character_start_times_seconds': [0.0],
        'character_end_times_seconds': [0.1, 0.2],
      }),
      isNull,
    );
    expect(CharacterTiming.decode('not json'), isNull);
    const timing = CharacterTiming(
      characters: ['a', 'b'],
      startMs: [0, 500],
      endMs: [100, 600],
    );
    expect(timing.isValid, isTrue);
    expect(timing.activeCharacterIndex(50), 0);
    expect(timing.activeCharacterIndex(300), 0);
    expect(timing.activeCharacterIndex(550), 1);
  });

  test('cloud timing updates word-level progress across play, pause, seek and transition', () async {
    final provider = _TimingProvider();
    final harness = await TestHarness.create(
      ttsProviders: {'openrouter': provider},
    );
    addTearDown(harness.dispose);
    await harness.credentials.saveKey('openrouter', 'sk-test-key');
    final audio = harness.audioBackend as FakeNarrationAudioBackend;
    audio.durationValue = const Duration(milliseconds: 4000);
    const firstText = 'Alpha beta gamma. Delta epsilon.';
    const secondText = 'One two. Three.';
    final segments = [
      segmentFor('p1', firstText),
      segmentFor('p2', secondText),
    ];
    await harness.engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
      voice: const TtsVoice(id: 'alloy', name: 'Alloy'),
    );
    await waitFor(
      () => harness.engine.state.status == NarrationStatus.playing,
      reason: 'playing',
    );
    // Initial word of the first sentence.
    expect(harness.engine.state.activeRange?.startOffset, 0);
    expect(harness.engine.state.activeRange?.endOffset, 17);
    expect(harness.engine.state.activeWordRange?.startOffset, 0);
    expect(harness.engine.state.activeWordRange?.endOffset, 5);

    // Word progress within the sentence.
    audio.emitPosition(const Duration(milliseconds: 650));
    await waitFor(
      () => harness.engine.state.activeWordRange?.startOffset == 6,
      reason: 'beta word',
    );
    expect(harness.engine.state.activeWordRange?.endOffset, 10);
    expect(harness.engine.state.activeRange?.startOffset, 0);
    expect(harness.engine.state.activeRange?.endOffset, 17);

    audio.emitPosition(const Duration(milliseconds: 1250));
    await waitFor(
      () => harness.engine.state.activeWordRange?.startOffset == 11,
      reason: 'gamma word',
    );
    expect(harness.engine.state.activeWordRange?.endOffset, 16);

    // Crossing whitespace into the next sentence updates both ranges.
    audio.emitPosition(const Duration(milliseconds: 1750));
    await waitFor(
      () => harness.engine.state.activeRange?.startOffset == 18,
      reason: 'second sentence',
    );
    expect(harness.engine.state.activeRange?.endOffset, 32);
    expect(harness.engine.state.activeWordRange?.startOffset, 18);
    expect(harness.engine.state.activeWordRange?.endOffset, 23);

    // Pause freezes highlight; resume continues at the same word.
    await harness.engine.pause();
    expect(harness.engine.state.status, NarrationStatus.paused);
    audio.emitPosition(const Duration(milliseconds: 1850));
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(harness.engine.state.activeWordRange?.startOffset, 18);
    await harness.engine.play();
    expect(harness.engine.state.status, NarrationStatus.playing);
    expect(harness.engine.state.activeWordRange?.startOffset, 18);

    // Seeking maps the audio position back to the matching word.
    await harness.engine.seekTo(const Duration(milliseconds: 950));
    expect(harness.engine.state.activeWordRange?.startOffset, 6);
    expect(harness.engine.state.activeWordRange?.endOffset, 10);
    expect(harness.engine.state.activeRange?.startOffset, 0);

    // Segment transition resets word progress to the new segment's first word.
    audio.completeSegment();
    await waitFor(
      () =>
          harness.engine.state.segmentIndex == 1 &&
          harness.engine.state.status == NarrationStatus.playing,
      reason: 'transition to segment 2',
    );
    expect(harness.engine.state.activeRange?.startOffset, 0);
    expect(harness.engine.state.activeRange?.endOffset, 8);
    expect(harness.engine.state.activeWordRange?.startOffset, 0);
    expect(harness.engine.state.activeWordRange?.endOffset, 3);
    await harness.engine.stop();
  });

  test('retry and timing gaps recover word highlighting without drift', () async {
    final provider = _TimingProvider();
    final harness = await TestHarness.create(
      ttsProviders: {'openrouter': provider},
    );
    addTearDown(harness.dispose);
    await harness.credentials.saveKey('openrouter', 'sk-test-key');
    final audio = harness.audioBackend as FakeNarrationAudioBackend;
    provider.failNext = 1;
    provider.timingBuilder = (text) => CharacterTiming(
      characters: text.split(''),
      // Deliberate gaps/rounding: only every other step advances.
      startMs: [for (var i = 0; i < text.length; i++) (i * 137.4).round()],
      endMs: [for (var i = 0; i < text.length; i++) (i * 137.4 + 90).round()],
    );
    final segments = [segmentFor('p1', 'One two three four.')];
    await harness.engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(
      () => harness.engine.state.status == NarrationStatus.error,
      reason: 'first attempt errors',
    );
    expect(harness.engine.state.activeWordRange, isNull);
    await harness.engine.retry();
    await waitFor(
      () => harness.engine.state.status == NarrationStatus.playing,
      reason: 'retry plays',
    );
    expect(provider.synthesized, hasLength(2));
    for (final ms in [0, 200, 300, 500, 900, 1300]) {
      audio.emitPosition(Duration(milliseconds: ms));
      await waitFor(
        () => harness.engine.state.status == NarrationStatus.playing,
      );
      final word = harness.engine.state.activeWordRange;
      if (word != null) {
        expect(word.paragraphId, 'p1');
        expect(word.startOffset, lessThan(word.endOffset));
        expect(word.endOffset, lessThanOrEqualTo(18));
      }
    }
    await harness.engine.stop();
  });

  test('providers without timings keep sentence-range fallback and null word range', () async {
    final provider = _TimingProvider()
      ..timingBuilder = (text) => const CharacterTiming(
        characters: [],
        startMs: [],
        endMs: [],
      );
    final harness = await TestHarness.create(
      ttsProviders: {'openrouter': provider},
    );
    addTearDown(harness.dispose);
    await harness.credentials.saveKey('openrouter', 'sk-test-key');
    final audio = harness.audioBackend as FakeNarrationAudioBackend;
    final segments = [segmentFor('p1', 'First one. Second two.')];
    await harness.engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: 'openrouter',
      model: const TtsModel(id: 'model-a', name: 'Model A'),
    );
    await waitFor(
      () => harness.engine.state.status == NarrationStatus.playing,
    );
    expect(harness.engine.state.activeWordRange, isNull);
    final initial = harness.engine.state.activeRange;
    expect(initial?.startOffset, 0);
    expect(initial?.endOffset, segments.first.text.length);
    audio.emitPosition(const Duration(milliseconds: 500));
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(harness.engine.state.activeWordRange, isNull);
    expect(harness.engine.state.activeRange, initial);
    await harness.engine.stop();
  });

  test('system speech boundary events update word progress within and across sentences', () async {
    final fake = FakeSystemSpeechBackend();
    final harness = await TestHarness.create(systemSpeechBackend: fake);
    addTearDown(harness.dispose);
    const text = 'First sentence. Second word here.';
    final segments = [segmentFor('p1', text)];
    await harness.engine.start(
      bookId: 'book1',
      bookTitle: 'Book',
      segments: segments,
      startIndex: 0,
      providerId: kSystemTtsProviderId,
      model: const TtsModel(id: 'system', name: 'Device speech'),
      voice: const TtsVoice(id: 'voice-one', name: 'Voice One'),
    );
    await waitFor(
      () => harness.engine.state.status == NarrationStatus.playing,
    );
    // Whole remaining segment until the first boundary arrives.
    expect(harness.engine.state.activeRange?.startOffset, 0);
    expect(harness.engine.state.activeRange?.endOffset, text.length);
    expect(harness.engine.state.activeWordRange, isNull);

    fake.emitBoundary(0, 5);
    await waitFor(
      () => harness.engine.state.activeWordRange?.startOffset == 0,
      reason: 'first word',
    );
    expect(harness.engine.state.activeWordRange?.endOffset, 5);
    expect(harness.engine.state.activeRange?.endOffset, 15);

    fake.emitBoundary(6, 14);
    await waitFor(
      () => harness.engine.state.activeWordRange?.startOffset == 6,
      reason: 'second word',
    );
    expect(harness.engine.state.activeWordRange?.endOffset, 14);
    expect(harness.engine.state.activeRange?.startOffset, 0);

    fake.emitBoundary(16, 22);
    await waitFor(
      () => harness.engine.state.activeRange?.startOffset == 16,
      reason: 'second sentence',
    );
    expect(harness.engine.state.activeRange?.endOffset, text.length);
    expect(harness.engine.state.activeWordRange?.startOffset, 16);
    expect(harness.engine.state.activeWordRange?.endOffset, 22);

    // A boundary spanning a sentence during a resume trims word range to the
    // active sentence.
    fake.emitBoundary(22, 27);
    await waitFor(
      () => harness.engine.state.activeWordRange?.startOffset == 23,
      reason: 'next word after whitespace',
    );
    expect(harness.engine.state.activeWordRange?.endOffset, 27);
    await harness.engine.stop();
  });

  testWidgets('ReaderSliceText renders distinct word, sentence and user highlights', (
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
            narrationEnd: 11,
            narrationWordStart: 6,
            narrationWordEnd: 11,
            onHighlight: (_, _) {},
            onRemoveHighlights: (_, _) {},
          ),
        ),
      ),
    );
    final selectable = tester.widget<SelectableText>(
      find.byType(SelectableText),
    );
    final root = selectable.textSpan!;
    final spans = root.children!.cast<TextSpan>().toList();
    expect(spans.length, 2);
    expect(spans[0].text, 'Hello ');
    expect(spans[1].text, 'world');
    final sentenceBg = palette.accent.withValues(alpha: 0.26);
    final wordBg = palette.accent.withValues(alpha: 0.36);
    expect(spans[0].style?.backgroundColor, sentenceBg);
    expect(spans[1].style?.backgroundColor, wordBg);
    expect(spans[1].style?.backgroundColor, isNot(sentenceBg));
    expect(spans[1].style?.backgroundColor, isNot(palette.highlight));
    expect(spans[1].style?.decoration, TextDecoration.underline);
    expect(spans[0].style?.decoration, isNot(TextDecoration.underline));
  });
}
