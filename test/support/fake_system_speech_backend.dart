import 'dart:async';

import 'package:pagevoice/features/tts/system_speech_backend.dart';
import 'package:pagevoice/features/tts/tts_models.dart';

class FakeSystemSpeechCall {
  const FakeSystemSpeechCall({
    required this.text,
    required this.voiceId,
    required this.speed,
    required this.utteranceId,
    this.pitch = 1.0,
  });

  final String text;
  final String voiceId;
  final double speed;
  final String utteranceId;
  final double pitch;
}

class FakeSystemSpeechBackend implements SystemSpeechBackend {
  FakeSystemSpeechBackend({
    this.available = true,
    this.voicesList = const [
      TtsVoice(id: 'voice-one', name: 'Voice One'),
      TtsVoice(id: 'voice-two', name: 'Voice Two'),
    ],
    this.failSpeakMessage,
  });

  bool available;
  List<TtsVoice> voicesList;
  String? failSpeakMessage;

  final List<FakeSystemSpeechCall> speaks = [];
  final List<double> speeds = [];
  int stopCalls = 0;
  int pauseCalls = 0;
  int unlockCalls = 0;
  int disposeCalls = 0;
  bool disposed = false;

  final StreamController<void> _completed = StreamController<void>.broadcast();
  final StreamController<SystemSpeechBoundary> _boundary =
      StreamController<SystemSpeechBoundary>.broadcast();
  final StreamController<String> _error = StreamController<String>.broadcast();

  @override
  Future<bool> isAvailable() async => available;

  @override
  Future<List<TtsVoice>> voices() async => List.of(voicesList);

  @override
  Future<void> speak({
    required String text,
    required String voiceId,
    required double speed,
    required String utteranceId,
    double pitch = 1.0,
  }) async {
    final failure = failSpeakMessage;
    if (failure != null) throw StateError(failure);
    speaks.add(
      FakeSystemSpeechCall(
        text: text,
        voiceId: voiceId,
        speed: speed,
        utteranceId: utteranceId,
        pitch: pitch,
      ),
    );
  }

  @override
  Future<void> stop() async {
    stopCalls++;
  }

  @override
  Future<void> pause() async {
    pauseCalls++;
  }

  @override
  Future<void> setSpeed(double speed) async {
    speeds.add(speed);
  }

  @override
  void unlock() {
    unlockCalls++;
  }

  @override
  Stream<void> get completed => _completed.stream;

  @override
  Stream<SystemSpeechBoundary> get boundary => _boundary.stream;

  @override
  Stream<String> get error => _error.stream;

  void completeUtterance() {
    if (!_completed.isClosed) _completed.add(null);
  }

  void emitBoundary(int start, int end) {
    if (!_boundary.isClosed) {
      _boundary.add(SystemSpeechBoundary(start: start, end: end));
    }
  }

  void emitError(String message) {
    if (!_error.isClosed) _error.add(message);
  }

  @override
  Future<void> dispose() async {
    if (disposed) return;
    disposed = true;
    disposeCalls++;
    await _completed.close();
    await _boundary.close();
    await _error.close();
  }
}
