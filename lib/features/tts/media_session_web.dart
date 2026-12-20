import 'dart:js_interop';

import 'media_session.dart';

MediaSessionPlatform createPlatformMediaSession() => WebMediaSessionPlatform();

@JS('MediaMetadata')
extension type _MediaMetadata._(JSObject _) implements JSObject {
  external factory _MediaMetadata(JSObject init);
}

@JS('navigator.mediaSession')
external _MediaSession? get _mediaSession;

extension type _MediaSession._(JSObject _) implements JSObject {
  external set metadata(_MediaMetadata? value);
  external set playbackState(String value);
  external void setActionHandler(String action, JSFunction? handler);
}

/// Browser Media Session API adapter. Every call is guarded so unsupported
/// browsers and missing APIs no-op safely.
class WebMediaSessionPlatform implements MediaSessionPlatform {
  _MediaSession? get _session {
    try {
      return _mediaSession;
    } catch (_) {
      return null;
    }
  }

  @override
  void updateMetadata({
    required String title,
    required String artist,
    required String album,
  }) {
    final session = _session;
    if (session == null) return;
    try {
      final init =
          <String, String>{
                'title': title,
                'artist': artist,
                'album': album,
              }.jsify()
              as JSObject;
      session.metadata = _MediaMetadata(init);
    } catch (_) {
      // Older browsers can reject metadata updates; ignore safely.
    }
  }

  @override
  void updatePlaybackState(MediaSessionPlaybackState state) {
    final session = _session;
    if (session == null) return;
    try {
      session.playbackState = switch (state) {
        MediaSessionPlaybackState.playing => 'playing',
        MediaSessionPlaybackState.paused => 'paused',
        MediaSessionPlaybackState.none => 'none',
      };
    } catch (_) {}
  }

  void _setHandler(String action, JSFunction? handler) {
    final session = _session;
    if (session == null) return;
    try {
      session.setActionHandler(action, handler);
    } catch (_) {
      // Individual unsupported actions are ignored safely.
    }
  }

  JSFunction _noArg(void Function() callback) => ((JSAny? _) {
    try {
      callback();
    } catch (_) {}
  }).toJS;

  JSFunction _seekHandler(void Function(Duration) callback, String key) =>
      ((JSAny? details) {
        try {
          final data = details?.dartify();
          if (data is! Map) return;
          final number = data[key];
          if (number is! num || number.isNaN || number.isInfinite) return;
          final ms = (number * 1000).round();
          if (ms < 0) return;
          callback(Duration(milliseconds: ms));
        } catch (_) {}
      }).toJS;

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
    _setHandler('play', onPlay == null ? null : _noArg(onPlay));
    _setHandler('pause', onPause == null ? null : _noArg(onPause));
    _setHandler('stop', onStop == null ? null : _noArg(onStop));
    _setHandler('nexttrack', onNext == null ? null : _noArg(onNext));
    _setHandler(
      'previoustrack',
      onPrevious == null ? null : _noArg(onPrevious),
    );
    _setHandler(
      'seekto',
      onSeekTo == null ? null : _seekHandler(onSeekTo, 'seekTime'),
    );
    _setHandler(
      'seekbackward',
      onSeekBackward == null
          ? null
          : _seekHandler(onSeekBackward, 'seekOffset'),
    );
    _setHandler(
      'seekforward',
      onSeekForward == null ? null : _seekHandler(onSeekForward, 'seekOffset'),
    );
  }

  @override
  void dispose() {
    final session = _session;
    if (session == null) return;
    try {
      session.metadata = null;
      session.playbackState = 'none';
    } catch (_) {}
    setActionHandlers();
  }
}
