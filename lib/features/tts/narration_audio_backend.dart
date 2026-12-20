import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:just_audio/just_audio.dart';

import '../../config/platform_info.dart';

class NarrationAudioSource {
  const NarrationAudioSource({required this.bytes, this.filePath});

  final Uint8List bytes;
  final String? filePath;
}

/// Playback boundary used by [NarrationEngine]. Android plays cached files
/// through just_audio's native path; web plays cached MP3 bytes via a data URI
/// through just_audio's web path.
abstract interface class NarrationAudioBackend {
  Future<void> setSource(NarrationAudioSource source);
  Future<void> play();
  Future<void> pause();
  Future<void> stop();
  Future<void> setSpeed(double speed);

  /// Known duration of the loaded source, or null when the platform cannot
  /// report one. Used for elapsed/remaining time and timeline/media progress.
  Future<Duration?> getDuration();

  /// Seeks within the loaded source. Backends that cannot seek may no-op.
  Future<void> seek(Duration position);
  Stream<void> get completed;
  Stream<Duration> get position;
  Future<void> dispose();
}

class JustAudioNarrationBackend implements NarrationAudioBackend {
  JustAudioNarrationBackend({AudioPlayer? player})
    : _player = player ?? AudioPlayer();

  final AudioPlayer _player;

  @override
  Stream<void> get completed => _player.processingStateStream
      .where((state) => state == ProcessingState.completed)
      .map((_) {});

  @override
  Stream<Duration> get position => _player.positionStream;

  @override
  Future<void> setSource(NarrationAudioSource source) async {
    final path = source.filePath;
    if (!isWebTarget && path != null && path.isNotEmpty) {
      await _player.setAudioSource(AudioSource.uri(Uri.file(path)));
    } else {
      final dataUri = Uri.parse(
        'data:audio/mpeg;base64,${base64Encode(source.bytes)}',
      );
      await _player.setAudioSource(AudioSource.uri(dataUri));
    }
  }

  @override
  Future<void> play() async {
    // AudioPlayer.play() completes when playback pauses/stops/completes; do
    // not await it here so the engine can continue handling state changes.
    unawaited(_player.play());
  }

  @override
  Future<void> pause() => _player.pause();

  @override
  Future<void> stop() => _player.stop();

  @override
  Future<void> setSpeed(double speed) => _player.setSpeed(speed);

  @override
  Future<Duration?> getDuration() async => _player.duration;

  @override
  Future<void> seek(Duration position) => _player.seek(position);

  @override
  Future<void> dispose() => _player.dispose();
}
