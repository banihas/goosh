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

/// Optional capability for browsers that support Media Session position state.
/// Implemented by the web adapter; other platforms ignore it safely.
abstract interface class MediaSessionPositionPlatform {
  void updatePositionState({
    required Duration duration,
    required Duration position,
    required double playbackRate,
  });

  void clearPositionState();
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
  Duration? _lastPositionDuration;
  Duration? _lastPosition;
  double? _lastPositionRate;
  bool _disposed = false;

  static Duration _clampPosition(Duration position) =>
      position.isNegative ? Duration.zero : position;

  void _onState() {
    if (_disposed) return;
    final state = engine.state;
    if (!state.hasActiveSession) {
      _clearPositionState();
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
    _updatePositionState(state);
  }

  void _updatePositionState(NarrationState state) {
    final candidate = platform;
    if (candidate is! MediaSessionPositionPlatform) return;
    final positionPlatform = candidate as MediaSessionPositionPlatform;
    final duration = state.duration;
    if (duration == null || duration <= Duration.zero) {
      _clearPositionState();
      return;
    }
    final position = state.position.isNegative
        ? Duration.zero
        : (state.position > duration ? duration : state.position);
    final changed =
        _lastPositionDuration != duration ||
        _lastPositionRate != state.speed ||
        _lastPosition == null ||
        (position - _lastPosition!).inMilliseconds.abs() >= 250;
    if (!changed) return;
    positionPlatform.updatePositionState(
      duration: duration,
      position: position,
      playbackRate: state.speed,
    );
    _lastPositionDuration = duration;
    _lastPosition = position;
    _lastPositionRate = state.speed;
  }

  void _clearPositionState() {
    final candidate = platform;
    if (candidate is MediaSessionPositionPlatform &&
        _lastPositionDuration != null) {
      (candidate as MediaSessionPositionPlatform).clearPositionState();
    }
    _lastPositionDuration = null;
    _lastPosition = null;
    _lastPositionRate = null;
  }

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    engine.stateListenable.removeListener(_onState);
    _clearPositionState();
    platform.setActionHandlers();
    platform.dispose();
  }
}
