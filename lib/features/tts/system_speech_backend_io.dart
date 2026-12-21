import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/services.dart';

import 'system_speech_backend.dart';
import 'tts_models.dart';

SystemSpeechBackend createPlatformSystemSpeechBackend() {
  if (!Platform.isAndroid) return UnavailableSystemSpeechBackend();
  return AndroidSystemSpeechBackend();
}

class AndroidSystemSpeechBackend implements SystemSpeechBackend {
  AndroidSystemSpeechBackend({
    MethodChannel? methodChannel,
    EventChannel? eventChannel,
  }) : _method =
           methodChannel ??
           const MethodChannel('com.pagevoice.pagevoice/system_speech'),
       _events =
           eventChannel ??
           const EventChannel('com.pagevoice.pagevoice/system_speech/events') {
    _eventSub = _events.receiveBroadcastStream().listen(
      _onEvent,
      onError: (Object _) {},
      cancelOnError: false,
    );
  }

  final MethodChannel _method;
  final EventChannel _events;
  StreamSubscription<dynamic>? _eventSub;

  final StreamController<void> _completed = StreamController<void>.broadcast();
  final StreamController<SystemSpeechBoundary> _boundary =
      StreamController<SystemSpeechBoundary>.broadcast();
  final StreamController<String> _error = StreamController<String>.broadcast();
  bool _disposed = false;

  void _onEvent(dynamic raw) {
    if (_disposed || raw is! Map) return;
    final event = Map<String, dynamic>.from(raw);
    final type = event['type'];
    if (type == 'done') {
      if (!_completed.isClosed) _completed.add(null);
    } else if (type == 'boundary') {
      final start = (event['start'] as num?)?.toInt() ?? 0;
      final end = (event['end'] as num?)?.toInt() ?? start + 1;
      if (!_boundary.isClosed) {
        _boundary.add(SystemSpeechBoundary(start: start, end: end));
      }
    } else if (type == 'error') {
      final message = event['message'];
      if (!_error.isClosed) {
        _error.add(
          message is String && message.trim().isNotEmpty
              ? message
              : 'Device speech could not read this passage.',
        );
      }
    }
  }

  @override
  Future<bool> isAvailable() async {
    if (!Platform.isAndroid) return false;
    try {
      final available = await _method.invokeMethod<bool>('isAvailable');
      return available ?? false;
    } on MissingPluginException {
      return false;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<List<TtsVoice>> voices() async {
    if (!Platform.isAndroid) return const [];
    try {
      final raw = await _method.invokeListMethod<dynamic>('getVoices');
      if (raw == null) return const [];
      final voices = <TtsVoice>[];
      for (final item in raw) {
        if (item is! Map) continue;
        final id = item['id'];
        final name = item['name'];
        if (id is! String || id.isEmpty) continue;
        voices.add(
          TtsVoice(id: id, name: name is String && name.isNotEmpty ? name : id),
        );
      }
      return voices;
    } on MissingPluginException {
      return const [];
    } catch (_) {
      return const [];
    }
  }

  @override
  Future<void> speak({
    required String text,
    required String voiceId,
    required double speed,
    required String utteranceId,
    double pitch = 1.0,
  }) async {
    if (!Platform.isAndroid) {
      throw StateError('Device speech is not available.');
    }
    try {
      await _method.invokeMethod<void>('speak', <String, Object>{
        'text': text,
        'voiceId': voiceId,
        'speed': speed.clamp(0.75, 3.0).toDouble(),
        'pitch': pitch.clamp(0.5, 2.0).toDouble(),
        'utteranceId': utteranceId,
      });
    } on PlatformException catch (error) {
      throw StateError(
        error.message?.isNotEmpty == true
            ? error.message!
            : 'Device speech could not start.',
      );
    } on MissingPluginException {
      throw StateError('Device speech is not available.');
    }
  }

  @override
  Future<void> stop() async {
    if (!Platform.isAndroid) return;
    try {
      await _method.invokeMethod<void>('stop');
    } catch (_) {}
  }

  @override
  Future<void> pause() => stop();

  @override
  Future<void> setSpeed(double speed) async {
    if (!Platform.isAndroid) return;
    try {
      await _method.invokeMethod<void>('setSpeed', <String, Object>{
        'speed': speed.clamp(0.75, 3.0).toDouble(),
      });
    } catch (_) {}
  }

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
    await _eventSub?.cancel();
    if (Platform.isAndroid) {
      try {
        await _method.invokeMethod<void>('shutdown');
      } catch (_) {}
    }
    await _completed.close();
    await _boundary.close();
    await _error.close();
  }
}
