import 'dart:async';

import 'package:audio_service/audio_service.dart';

import 'narration_engine.dart';
import 'narration_time.dart';

/// Android media notification / lock-screen handler wrapping the shared
/// [NarrationEngine]. Publishes book/chapter title, voice/model label,
/// play/pause, previous/next segment, and stop controls.
class PageVoiceAudioHandler extends BaseAudioHandler {
  PageVoiceAudioHandler(this.engine) {
    engine.stateStream.listen(_onState);
  }

  final NarrationEngine engine;
  bool _serviceStopped = false;

  @override
  Future<void> play() => engine.play();

  @override
  Future<void> pause() => engine.pause();

  @override
  Future<void> skipToNext() => engine.nextSentence();

  @override
  Future<void> skipToPrevious() => engine.previousSentence();

  @override
  Future<void> seek(Duration position) => engine.seekTo(position);

  @override
  Future<void> seekBackward(bool begin) async {
    if (begin) return;
    final target = engine.state.position - const Duration(seconds: 10);
    await engine.seekTo(target.isNegative ? Duration.zero : target);
  }

  @override
  Future<void> seekForward(bool begin) async {
    if (begin) return;
    await engine.seekTo(engine.state.position + const Duration(seconds: 10));
  }

  @override
  Future<void> stop() async {
    await engine.stop();
    await _stopService();
  }

  @override
  Future<void> onTaskRemoved() => stop();

  Future<void> _stopService() async {
    if (_serviceStopped) return;
    _serviceStopped = true;
    playbackState.add(
      playbackState.value.copyWith(
        playing: false,
        processingState: AudioProcessingState.idle,
        controls: const [],
      ),
    );
    try {
      await super.stop();
    } catch (_) {}
  }

  void _onState(NarrationState state) {
    if (!state.hasActiveSession) {
      if (state.bookId == null || state.completed) {
        unawaited(_stopService());
      } else {
        playbackState.add(
          playbackState.value.copyWith(
            playing: false,
            processingState: AudioProcessingState.idle,
            controls: const [],
          ),
        );
      }
      return;
    }
    _serviceStopped = false;
    final segment = state.currentSegment;
    final title = (segment != null && segment.chapterTitle.isNotEmpty)
        ? segment.chapterTitle
        : (state.bookTitle ?? 'Goosh');
    final estimated = estimateNarrationDuration(
      segment?.text ?? state.sentenceText ?? '',
      speed: state.speed,
    );
    final knownDuration = state.duration;
    final mediaDuration =
        (knownDuration != null && knownDuration > Duration.zero)
        ? knownDuration
        : (estimated > Duration.zero ? estimated : null);
    final item = MediaItem(
      id: '${state.bookId}-${state.segmentIndex ?? 0}',
      album: state.bookTitle ?? 'Goosh',
      title: title,
      artist: state.voiceModelLabel,
      duration: mediaDuration,
      extras: {
        'bookId': state.bookId,
        'paragraphId': segment?.paragraphId,
        'sentenceIndex': state.sentenceIndex,
        'sentenceCount': state.sentenceCount,
      },
    );
    mediaItem.add(item);
    final processingState = switch (state.status) {
      NarrationStatus.idle => AudioProcessingState.idle,
      NarrationStatus.buffering => AudioProcessingState.buffering,
      NarrationStatus.playing => AudioProcessingState.ready,
      NarrationStatus.paused => AudioProcessingState.ready,
      NarrationStatus.error => AudioProcessingState.error,
    };
    final playing = state.status == NarrationStatus.playing;
    playbackState.add(
      playbackState.value.copyWith(
        controls: [
          MediaControl.skipToPrevious,
          if (playing || state.status == NarrationStatus.buffering)
            MediaControl.pause
          else
            MediaControl.play,
          MediaControl.skipToNext,
          MediaControl.stop,
        ],
        systemActions: const <MediaAction>{
          MediaAction.seek,
          MediaAction.seekForward,
          MediaAction.seekBackward,
        },
        androidCompactActionIndices: const <int>[0, 1, 2],
        processingState: processingState,
        playing: playing,
        updatePosition: state.position,
        bufferedPosition: mediaDuration ?? Duration.zero,
        speed: state.speed,
        queueIndex: state.segmentIndex,
      ),
    );
  }
}
