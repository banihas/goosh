import 'dart:async';

import 'package:pagevoice/features/tts/narration_audio_backend.dart';

class FakeNarrationAudioBackend implements NarrationAudioBackend {
  final StreamController<void> _completed =
      StreamController<void>.broadcast();
  final StreamController<Duration> _position =
      StreamController<Duration>.broadcast();

  final List<NarrationAudioSource> sources = [];
  final List<double> speeds = [];
  int playCalls = 0;
  int pauseCalls = 0;
  int stopCalls = 0;
  bool disposed = false;

  @override
  Future<void> setSource(NarrationAudioSource source) async {
    sources.add(source);
  }

  @override
  Future<void> play() async {
    playCalls++;
  }

  @override
  Future<void> pause() async {
    pauseCalls++;
  }

  @override
  Future<void> stop() async {
    stopCalls++;
  }

  @override
  Future<void> setSpeed(double speed) async {
    speeds.add(speed);
  }

  @override
  Stream<void> get completed => _completed.stream;

  @override
  Stream<Duration> get position => _position.stream;

  void completeSegment() {
    if (!_completed.isClosed) _completed.add(null);
  }

  void emitPosition(Duration position) {
    if (!_position.isClosed) _position.add(position);
  }

  @override
  Future<void> dispose() async {
    disposed = true;
    await _completed.close();
    await _position.close();
  }
}
