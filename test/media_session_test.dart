import 'package:flutter_test/flutter_test.dart';
import 'package:pagevoice/config/platform_info.dart';
import 'package:pagevoice/features/tts/media_session.dart';
import 'package:pagevoice/features/tts/narration_engine.dart';
import 'package:pagevoice/features/tts/tts_models.dart';
import 'package:pagevoice/features/tts/tts_settings.dart';
import 'package:pagevoice/features/tts/voice_source.dart';

import 'support/fake_system_speech_backend.dart';
import 'support/test_harness.dart';

class _FakeMediaSessionPlatform implements MediaSessionPlatform {
  String? title;
  String? artist;
  String? album;
  final List<MediaSessionPlaybackState> states = [];
  bool disposed = false;
  bool handlersCleared = false;

  void Function()? onPlay;
  void Function()? onPause;
  void Function()? onStop;
  void Function()? onNext;
  void Function()? onPrevious;
  void Function(Duration)? onSeekTo;
  void Function(Duration)? onSeekBackward;
  void Function(Duration)? onSeekForward;

  @override
  void updateMetadata({
    required String title,
    required String artist,
    required String album,
  }) {
    this.title = title;
    this.artist = artist;
    this.album = album;
  }

  @override
  void updatePlaybackState(MediaSessionPlaybackState state) {
    states.add(state);
  }

  @override
  void setActionHandlers({
    void Function()? onPlay,
    void Function()? onPause,
    void Function()? onStop,
    void Function()? onNext,
    void Function()? onPrevious,
    void Function(Duration position)? onSeekTo,
    void Function(Duration offset)? onSeekBackward,
    void Function(Duration offset)? onSeekForward,
  }) {
    handlersCleared =
        onPlay == null &&
        onPause == null &&
        onStop == null &&
        onNext == null &&
        onPrevious == null &&
        onSeekTo == null &&
        onSeekBackward == null &&
        onSeekForward == null;
    this.onPlay = onPlay;
    this.onPause = onPause;
    this.onStop = onStop;
    this.onNext = onNext;
    this.onPrevious = onPrevious;
    this.onSeekTo = onSeekTo;
    this.onSeekBackward = onSeekBackward;
    this.onSeekForward = onSeekForward;
  }

  @override
  void dispose() {
    disposed = true;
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
    id: 'p1:0-31',
    paragraphId: 'p1',
    chapterId: 'c1',
    chapterTitle: 'Chapter One',
    sourcePage: 1,
    startOffset: 0,
    endOffset: 31,
    text: 'First sentence. Second sentence.',
  ),
  TtsSegment(
    id: 'p2:0-25',
    paragraphId: 'p2',
    chapterId: 'c2',
    chapterTitle: 'Chapter Two',
    sourcePage: 2,
    startOffset: 0,
    endOffset: 25,
    text: 'Third sentence continues.',
  ),
];

void main() {
  test('media session controller publishes metadata/playback state and proxies actions', () async {
    final fakeSpeech = FakeSystemSpeechBackend();
    final harness = await TestHarness.create(systemSpeechBackend: fakeSpeech);
    addTearDown(harness.dispose);
    final platform = _FakeMediaSessionPlatform();
    final controller = NarrationMediaSessionController(
      engine: harness.engine,
      platform: platform,
    );
    addTearDown(controller.dispose);
    expect(platform.onPlay, isNotNull);
    expect(platform.onPause, isNotNull);
    expect(platform.onNext, isNotNull);
    expect(platform.onPrevious, isNotNull);
    expect(platform.onStop, isNotNull);
    expect(platform.onSeekTo, isNotNull);
    expect(platform.onSeekBackward, isNotNull);
    expect(platform.onSeekForward, isNotNull);

    await harness.engine.start(
      bookId: 'book',
      bookTitle: 'My Book',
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
    expect(platform.title, 'Chapter One');
    expect(platform.album, 'My Book');
    expect(platform.artist, 'Device speech');
    expect(platform.states.last, MediaSessionPlaybackState.playing);

    platform.onPause!();
    await _waitFor(
      () => harness.engine.state.status == NarrationStatus.paused,
      reason: 'paused via media action',
    );
    await _waitFor(
      () => platform.states.last == MediaSessionPlaybackState.paused,
      reason: 'paused state published',
    );

    platform.onPlay!();
    await _waitFor(
      () => harness.engine.state.status == NarrationStatus.playing,
      reason: 'played via media action',
    );
    expect(platform.states.last, MediaSessionPlaybackState.playing);

    platform.onNext!();
    await _waitFor(
      () => harness.engine.state.sentenceIndex == 1,
      reason: 'next sentence via media action',
    );
    platform.onPrevious!();
    await _waitFor(
      () => harness.engine.state.sentenceIndex == 0,
      reason: 'previous sentence via media action',
    );

    final speaksBeforeSeek = fakeSpeech.speaks.length;
    platform.onSeekTo!(const Duration(seconds: 2));
    await _waitFor(
      () =>
          harness.engine.state.sentenceIndex == 1 &&
          fakeSpeech.speaks.length > speaksBeforeSeek,
      reason: 'seekto mapped to sentence',
    );

    platform.onStop!();
    await _waitFor(
      () =>
          harness.engine.state.status == NarrationStatus.idle &&
          platform.states.last == MediaSessionPlaybackState.none,
      reason: 'stop cleared media session',
    );

    controller.dispose();
    expect(platform.disposed, isTrue);
    expect(platform.handlersCleared, isTrue);
  });

  test('no-op media session platform is safe to construct and drive', () async {
    final harness = await TestHarness.create();
    addTearDown(harness.dispose);
    final controller = NarrationMediaSessionController(
      engine: harness.engine,
      platform: const NoopMediaSessionPlatform(),
    );
    expect(() => controller.dispose(), returnsNormally);
  });

  test(
    'voice-source labels and explanations cover device and cloud sources',
    () {
      debugWebOverride = false;
      addTearDown(() => debugWebOverride = null);
      expect(voiceSourceLabel(kSystemTtsProviderId), 'Device voice · offline');
      expect(voiceSourceLabel('elevenlabs'), 'ElevenLabs · online');
      expect(voiceSourceLabel('openrouter'), 'OpenRouter · online');
      expect(
        voiceSourceExplanation(kSystemTtsProviderId),
        contains('never leaves'),
      );
      debugWebOverride = true;
      expect(voiceSourceLabel(kSystemTtsProviderId), 'Chrome · online');
      expect(
        voiceSourceExplanation(kSystemTtsProviderId),
        contains('browser’s speech service'),
      );
      expect(
        voiceSourceExplanation('elevenlabs'),
        contains('ElevenLabs bills'),
      );
      expect(
        voiceSourceExplanation('openrouter'),
        contains('OpenRouter bills'),
      );
    },
  );
}
