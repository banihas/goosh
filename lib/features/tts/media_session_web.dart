import 'dart:async';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:web/web.dart' as web;

import 'media_session.dart';

MediaSessionPlatform createPlatformMediaSession() => WebMediaSessionPlatform();

@JS('navigator.mediaSession')
external web.MediaSession? get _mediaSession;

/// Browser Media Session API adapter. Every call is guarded so unsupported
/// browsers and missing APIs no-op safely. Also requests a screen wake lock
/// while narration is playing and releases it when paused or disposed.
class WebMediaSessionPlatform
    implements MediaSessionPlatform, MediaSessionPositionPlatform {
  WebMediaSessionPlatform() {
    try {
      _visibilityListener = ((web.Event _) {
        if (web.document.visibilityState == 'visible' && _wakeLockWanted) {
          unawaited(_requestWakeLock());
        }
      }).toJS;
      web.document.addEventListener('visibilitychange', _visibilityListener);
    } catch (_) {}
  }

  late final web.EventListener _visibilityListener;
  web.WakeLockSentinel? _wakeLock;
  bool _wakeLockWanted = false;
  bool _disposed = false;

  web.MediaSession? get _session {
    try {
      return _mediaSession;
    } catch (_) {
      return null;
    }
  }

  String _resolveAsset(String relative) {
    try {
      return Uri.parse(web.document.baseURI).resolve(relative).toString();
    } catch (_) {
      return relative;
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
      final artwork = <web.MediaImage>[
        web.MediaImage(
          src: _resolveAsset('icons/Icon-192.png'),
          sizes: '192x192',
          type: 'image/png',
        ),
        web.MediaImage(
          src: _resolveAsset('icons/Icon-512.png'),
          sizes: '512x512',
          type: 'image/png',
        ),
      ].toJS;
      session.metadata = web.MediaMetadata(
        web.MediaMetadataInit(
          title: title,
          artist: artist,
          album: album,
          artwork: artwork,
        ),
      );
    } catch (_) {
      // Older browsers can reject metadata updates; ignore safely.
    }
  }

  @override
  void updatePlaybackState(MediaSessionPlaybackState state) {
    _setWakeLockWanted(state == MediaSessionPlaybackState.playing);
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

  @override
  void updatePositionState({
    required Duration duration,
    required Duration position,
    required double playbackRate,
  }) {
    final session = _session;
    if (session == null) return;
    if (duration <= Duration.zero ||
        !playbackRate.isFinite ||
        playbackRate <= 0) {
      return;
    }
    final clamped = position.isNegative
        ? Duration.zero
        : (position > duration ? duration : position);
    try {
      session.setPositionState(
        web.MediaPositionState(
          duration: duration.inMilliseconds / 1000.0,
          playbackRate: playbackRate,
          position: clamped.inMilliseconds / 1000.0,
        ),
      );
    } catch (_) {}
  }

  @override
  void clearPositionState() {
    final session = _session;
    if (session == null) return;
    try {
      session.setPositionState();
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

  bool get _wakeLockSupported {
    try {
      final navigator = globalContext['navigator'];
      return navigator != null && (navigator as JSObject).has('wakeLock');
    } catch (_) {
      return false;
    }
  }

  void _setWakeLockWanted(bool wanted) {
    if (_wakeLockWanted == wanted) return;
    _wakeLockWanted = wanted;
    if (wanted) {
      unawaited(_requestWakeLock());
    } else {
      unawaited(_releaseWakeLock());
    }
  }

  Future<void> _requestWakeLock() async {
    if (_disposed ||
        !_wakeLockWanted ||
        _wakeLock != null ||
        !_wakeLockSupported) {
      return;
    }
    try {
      final sentinel = await web.window.navigator.wakeLock
          .request('screen')
          .toDart;
      if (_disposed || !_wakeLockWanted) {
        try {
          await sentinel.release().toDart;
        } catch (_) {}
        return;
      }
      _wakeLock = sentinel;
      sentinel.addEventListener('release', ((web.Event _) {
        if (identical(_wakeLock, sentinel)) _wakeLock = null;
      }).toJS);
    } catch (_) {
      // Unsupported, insecure context, or denied by the browser: narration
      // still works without a wake lock.
    }
  }

  Future<void> _releaseWakeLock() async {
    final sentinel = _wakeLock;
    _wakeLock = null;
    if (sentinel == null) return;
    try {
      await sentinel.release().toDart;
    } catch (_) {}
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _wakeLockWanted = false;
    unawaited(_releaseWakeLock());
    try {
      web.document.removeEventListener('visibilitychange', _visibilityListener);
    } catch (_) {}
    clearPositionState();
    final session = _session;
    if (session != null) {
      try {
        session.metadata = null;
        session.playbackState = 'none';
      } catch (_) {}
    }
    setActionHandlers();
  }
}
