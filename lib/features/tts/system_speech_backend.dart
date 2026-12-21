import 'dart:async';

import 'package:flutter/foundation.dart';

import 'tts_models.dart';

/// Character range within the text passed to [SystemSpeechBackend.speak].
@immutable
class SystemSpeechBoundary {
  const SystemSpeechBoundary({required this.start, required this.end});

  final int start;
  final int end;
}

/// Platform speech synthesis (browser SpeechSynthesis on web, Android
/// TextToSpeech on native). Protocol is segment-based: the engine passes one
/// narration segment at a time and advances when [completed] fires.
abstract interface class SystemSpeechBackend {
  Future<bool> isAvailable();

  Future<List<TtsVoice>> voices();

  /// Speaks [text] as a single utterance, cancelling any active utterance.
  /// [pitch] is a 1.0-neutral multiplier clamped by each platform engine.
  Future<void> speak({
    required String text,
    required String voiceId,
    required double speed,
    required String utteranceId,
    double pitch = 1.0,
  });

  /// Cancels active speech immediately. Used on pause/stop/jump/dispose.
  Future<void> stop();

  /// Legacy hook for platforms with native pause; engines may stop instead.
  Future<void> pause();

  Future<void> setSpeed(double speed);

  /// Establishes browser/user-gesture permission for speech on the current
  /// click before any async work. No-op on platforms without this restriction.
  void unlock();

  /// Fires when the active utterance finishes naturally.
  Stream<void> get completed;

  /// Word/sentence boundary events relative to the spoken [text].
  Stream<SystemSpeechBoundary> get boundary;

  /// Human-readable playback errors that should surface as narration errors.
  Stream<String> get error;

  Future<void> dispose();
}

/// Backend used in tests or on platforms without a system speech engine.
class UnavailableSystemSpeechBackend implements SystemSpeechBackend {
  final StreamController<void> _completed = StreamController<void>.broadcast();
  final StreamController<SystemSpeechBoundary> _boundary =
      StreamController<SystemSpeechBoundary>.broadcast();
  final StreamController<String> _error = StreamController<String>.broadcast();
  bool _disposed = false;

  @override
  Future<bool> isAvailable() async => false;

  @override
  Future<List<TtsVoice>> voices() async => const [];

  @override
  Future<void> speak({
    required String text,
    required String voiceId,
    required double speed,
    required String utteranceId,
    double pitch = 1.0,
  }) async {
    throw StateError('Device speech is not available on this platform.');
  }

  @override
  Future<void> stop() async {}

  @override
  Future<void> pause() async {}

  @override
  Future<void> setSpeed(double speed) async {}

  @override
  void unlock() {}

  @override
  Stream<void> get completed => _completed.stream;

  @override
  Stream<SystemSpeechBoundary> get boundary => _boundary.stream;

  @override
  Stream<String> get error => _error.stream;

  @override
  Future<void> dispose() async {
    if (_disposed) return;
    _disposed = true;
    await _completed.close();
    await _boundary.close();
    await _error.close();
  }
}
