import 'dart:async';

import 'narration_engine.dart';

enum MediaSessionPlaybackState { none, paused, playing }

/// Platform media-session abstraction (browser Media Session API on web,
/// no-op on other platforms where audio_service handles lock-screen controls).
abstract interface class MediaSessionPlatform {
  void updateMetadata({
    required String title,
    required String artist,
    required String album,
  });

  void updatePlaybackState(MediaSessionPlaybackState state);

  void setActionHandlers({
    void Function()? onPlay,
    void Function()? onPause,
    void Function()? onStop,
    void Function()? onNext,
    void Function()? onPrevious,
    void Function(Duration position)? onSeekTo,
    void Function(Duration offset)? onSeekBackward,
    void Function(Duration offset)? onSeekForward,
  });

  void dispose();
}

/// Safe no-op used on platforms without a Media Session API.
class NoopMediaSessionPlatform implements MediaSessionPlatform {
  const NoopMediaSessionPlatform();

  @override
  void updateMetadata({
    required String title,
    required String artist,
    required String album,
  }) {}

  @override
  void updatePlaybackState(MediaSessionPlaybackState state) {}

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
  }) {}

  @override
  void dispose() {}
}

/// Bridges [NarrationEngine] state to a [MediaSessionPlatform] and proxies
/// browser/OS media actions back to the engine. Platform-independent and
/// testable with a fake [MediaSessionPlatform].
class NarrationMediaSessionController {
  NarrationMediaSessionController({
    required this.engine,
    required this.platform,
  }) {
    platform.setActionHandlers(
      onPlay: () => unawaited(engine.play()),
      onPause: () => unawaited(engine.pause()),
      onStop: () => unawaited(engine.stop()),
      onNext: () => unawaited(engine.nextSentence()),
      onPrevious: () => unawaited(engine.previousSentence()),
      onSeekTo: (position) => unawaited(engine.seekTo(position)),
      onSeekBackward: (offset) => unawaited(
        engine.seekTo(_clampPosition(engine.state.position - offset)),
      ),
      onSeekForward: (offset) =>
          unawaited(engine.seekTo(engine.state.position + offset)),
    );
    engine.stateListenable.addListener(_onState);
    _onState();
  }

  final NarrationEngine engine;
  final MediaSessionPlatform platform;

  String? _lastTitle;
  String? _lastArtist;
  String? _lastAlbum;
  MediaSessionPlaybackState? _lastPlaybackState;
  bool _disposed = false;

  static Duration _clampPosition(Duration position) =>
      position.isNegative ? Duration.zero : position;

  void _onState() {
    if (_disposed) return;
    final state = engine.state;
    if (!state.hasActiveSession) {
      if (_lastPlaybackState != MediaSessionPlaybackState.none) {
        platform.updatePlaybackState(MediaSessionPlaybackState.none);
        _lastPlaybackState = MediaSessionPlaybackState.none;
      }
      return;
    }
    final segment = state.currentSegment;
    final chapter = segment?.chapterTitle.trim() ?? '';
    final book = (state.bookTitle ?? 'Goosh').trim();
    final title = chapter.isNotEmpty
        ? chapter
        : (book.isEmpty ? 'Goosh' : book);
    final artist = state.voiceModelLabel;
    final album = book.isEmpty ? 'Goosh' : book;
    if (title != _lastTitle || artist != _lastArtist || album != _lastAlbum) {
      platform.updateMetadata(title: title, artist: artist, album: album);
      _lastTitle = title;
      _lastArtist = artist;
      _lastAlbum = album;
    }
    final playback = switch (state.status) {
      NarrationStatus.playing ||
      NarrationStatus.buffering => MediaSessionPlaybackState.playing,
      NarrationStatus.paused ||
      NarrationStatus.error => MediaSessionPlaybackState.paused,
      NarrationStatus.idle => MediaSessionPlaybackState.none,
    };
    if (playback != _lastPlaybackState) {
      platform.updatePlaybackState(playback);
      _lastPlaybackState = playback;
    }
  }

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    engine.stateListenable.removeListener(_onState);
    platform.setActionHandlers();
    platform.dispose();
  }
}
