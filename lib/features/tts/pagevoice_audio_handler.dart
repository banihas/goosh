import 'dart:async';

import 'package:audio_service/audio_service.dart';

import 'narration_engine.dart';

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
  Future<void> skipToNext() => engine.next();

  @override
  Future<void> skipToPrevious() => engine.previous();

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
        : (state.bookTitle ?? 'PageVoice');
    final item = MediaItem(
      id: '${state.bookId}-${state.segmentIndex ?? 0}',
      album: state.bookTitle ?? 'PageVoice',
      title: title,
      artist: state.voiceModelLabel,
      extras: {'bookId': state.bookId},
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
        systemActions: const <MediaAction>{},
        androidCompactActionIndices: const <int>[0, 1, 2],
        processingState: processingState,
        playing: playing,
        updatePosition: Duration.zero,
        queueIndex: state.segmentIndex,
      ),
    );
  }
}
