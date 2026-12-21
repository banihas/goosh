import 'dart:convert';

import 'package:flutter/foundation.dart';

import 'pronunciation.dart';

const String kSystemTtsProviderId = 'system';

bool isSystemTtsProvider(String providerId) =>
    providerId == kSystemTtsProviderId;

/// Inter-sentence / inter-paragraph pause inserted by the narration engine at
/// sentence and paragraph boundaries. Applied at playback time for cloud audio
/// and between sentence utterances for on-device/browser speech, so it never
/// alters baked cloud audio or cache keys.
enum NarrationPauseMode {
  off('Off', 'No added pause', Duration.zero),
  short('Short', 'Short (250 ms)', Duration(milliseconds: 250)),
  medium('Medium', 'Medium (500 ms)', Duration(milliseconds: 500)),
  long('Long', 'Long (1 s)', Duration(seconds: 1));

  const NarrationPauseMode(this.label, this.detailLabel, this.duration);
  final String label;
  final String detailLabel;
  final Duration duration;

  static NarrationPauseMode decode(Object? raw) {
    if (raw is String) {
      for (final mode in values) {
        if (mode.name == raw) return mode;
      }
    }
    return NarrationPauseMode.off;
  }
}

/// Voice-cast alternation rule. Off keeps the existing single-voice default.
enum VoiceCastMode {
  off('Off'),
  paragraph('By paragraph'),
  chapter('By chapter');

  const VoiceCastMode(this.label);
  final String label;

  static VoiceCastMode decode(Object? raw) {
    if (raw is String) {
      for (final mode in values) {
        if (mode.name == raw) return mode;
      }
    }
    return VoiceCastMode.off;
  }
}

/// Persisted narration preferences (`AppSettings.ttsJson`). By construction the
/// serialized JSON contains provider/model/voice ids, speed, pitch, pause,
/// voice-cast, and pronunciation entries — API keys never enter this model or
/// SQLite.
@immutable
class TtsSettings {
  const TtsSettings({
    this.providerId = 'openrouter',
    this.modelId = '',
    this.voiceId = '',
    this.speed = 1.0,
    this.pitch = 1.0,
    this.pauseMode = NarrationPauseMode.off,
    this.secondaryVoiceId = '',
    this.voiceCastMode = VoiceCastMode.off,
    this.pronunciations = const [],
  });

  static const List<double> speedOptions = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];

  /// Device/browser voices can run faster than 2x for accessibility and study
  /// use; the platform speech bridges clamp to [maxDeviceSpeed].
  static const List<double> deviceSpeedOptions = [
    0.75,
    1.0,
    1.25,
    1.5,
    1.75,
    2.0,
    2.5,
    3.0,
  ];
  static const double minSpeed = 0.75;
  static const double maxSpeed = 2.0;
  static const double maxDeviceSpeed = 3.0;

  /// Speech pitch range supported by browser speechSynthesis and Android
  /// TextToSpeech. Neutral is 1.0.
  static const double minPitch = 0.5;
  static const double maxPitch = 2.0;

  final String providerId;
  final String modelId;
  final String voiceId;
  final double speed;

  /// Pitch multiplier for engines that support it (Device/Chrome speech).
  final double pitch;
  final NarrationPauseMode pauseMode;

  /// Optional second voice for the active provider; empty means none.
  final String secondaryVoiceId;
  final VoiceCastMode voiceCastMode;

  /// Device-synced pronunciation dictionary applied only to synthesized text.
  final List<PronunciationEntry> pronunciations;

  List<PronunciationEntry> get enabledPronunciations =>
      [for (final entry in pronunciations) if (entry.enabled) entry];

  bool get hasSecondaryVoice =>
      voiceCastMode != VoiceCastMode.off && secondaryVoiceId.trim().isNotEmpty;

  /// Pitch is supported by on-device/browser speech engines; cloud providers
  /// keep the selected voice's natural pitch instead of silently ignoring it.
  static bool supportsPitchFor(String? providerId) =>
      providerId == kSystemTtsProviderId;

  /// Speed ceiling for a provider: cloud providers stay at 2x; device/browser
  /// speech supports up to 3x (engine clamps gracefully if it reports less).
  static double maxSpeedFor(String? providerId) =>
      providerId == kSystemTtsProviderId ? maxDeviceSpeed : maxSpeed;

  static List<double> speedOptionsFor(String? providerId) =>
      providerId == kSystemTtsProviderId ? deviceSpeedOptions : speedOptions;

  static double snapSpeed(double value, {String? providerId}) {
    final clamped = value.clamp(minSpeed, maxSpeedFor(providerId)).toDouble();
    return (clamped * 4).round() / 4;
  }

  static double snapPitch(double value) {
    final clamped = value.clamp(minPitch, maxPitch).toDouble();
    return ((clamped * 10).round() / 10).clamp(minPitch, maxPitch);
  }

  /// Effective pitch passed to the active engine; cloud voices stay neutral.
  double effectivePitchFor(String? providerId) =>
      supportsPitchFor(providerId) ? snapPitch(pitch) : 1.0;

  TtsSettings copyWith({
    String? providerId,
    String? modelId,
    String? voiceId,
    double? speed,
    double? pitch,
    NarrationPauseMode? pauseMode,
    String? secondaryVoiceId,
    VoiceCastMode? voiceCastMode,
    List<PronunciationEntry>? pronunciations,
  }) {
    final nextProvider = providerId ?? this.providerId;
    return TtsSettings(
      providerId: nextProvider,
      modelId: modelId ?? this.modelId,
      voiceId: voiceId ?? this.voiceId,
      speed: snapSpeed(speed ?? this.speed, providerId: nextProvider),
      pitch: snapPitch(pitch ?? this.pitch),
      pauseMode: pauseMode ?? this.pauseMode,
      secondaryVoiceId: secondaryVoiceId ?? this.secondaryVoiceId,
      voiceCastMode: voiceCastMode ?? this.voiceCastMode,
      pronunciations: pronunciations ?? this.pronunciations,
    );
  }

  Map<String, dynamic> toJson() => {
    'providerId': providerId,
    'modelId': modelId,
    'voiceId': voiceId,
    'speed': snapSpeed(speed, providerId: providerId),
    'pitch': snapPitch(pitch),
    'pauseMode': pauseMode.name,
    'secondaryVoiceId': secondaryVoiceId,
    'voiceCastMode': voiceCastMode.name,
    'pronunciations': [for (final entry in pronunciations) entry.toJson()],
  };

  factory TtsSettings.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const TtsSettings();
    final provider = json['providerId'];
    final model = json['modelId'];
    final voice = json['voiceId'];
    final rawSpeed = json['speed'];
    final rawPitch = json['pitch'];
    final rawSecondary = json['secondaryVoiceId'];
    final rawPronunciations = json['pronunciations'];
    final providerId =
        provider is String &&
            (provider == 'openrouter' ||
                provider == 'elevenlabs' ||
                provider == kSystemTtsProviderId)
        ? provider
        : 'openrouter';
    final pronunciations = <PronunciationEntry>[];
    if (rawPronunciations is List) {
      final seenIds = <String>{};
      for (final item in rawPronunciations) {
        final entry = PronunciationEntry.tryFromJson(item);
        if (entry == null) continue;
        if (!seenIds.add(entry.id)) continue;
        pronunciations.add(entry);
      }
    }
    return TtsSettings(
      providerId: providerId,
      modelId: model is String ? model : '',
      voiceId: voice is String ? voice : '',
      speed: rawSpeed is num
          ? snapSpeed(rawSpeed.toDouble(), providerId: providerId)
          : 1.0,
      pitch: rawPitch is num ? snapPitch(rawPitch.toDouble()) : 1.0,
      pauseMode: NarrationPauseMode.decode(json['pauseMode']),
      secondaryVoiceId: rawSecondary is String ? rawSecondary.trim() : '',
      voiceCastMode: VoiceCastMode.decode(json['voiceCastMode']),
      pronunciations: List.unmodifiable(pronunciations),
    );
  }

  static TtsSettings decode(String? source) {
    if (source == null || source.trim().isEmpty) return const TtsSettings();
    try {
      final decoded = jsonDecode(source);
      if (decoded is Map<String, dynamic>) {
        return TtsSettings.fromJson(decoded);
      }
    } catch (_) {
      // Fall through to defaults for malformed input.
    }
    return const TtsSettings();
  }

  String encode() => jsonEncode(toJson());

  @override
  bool operator ==(Object other) =>
      other is TtsSettings &&
      other.providerId == providerId &&
      other.modelId == modelId &&
      other.voiceId == voiceId &&
      other.speed == speed &&
      other.pitch == pitch &&
      other.pauseMode == pauseMode &&
      other.secondaryVoiceId == secondaryVoiceId &&
      other.voiceCastMode == voiceCastMode &&
      listEquals(other.pronunciations, pronunciations);

  @override
  int get hashCode => Object.hash(
    providerId,
    modelId,
    voiceId,
    speed,
    pitch,
    pauseMode,
    secondaryVoiceId,
    voiceCastMode,
    Object.hashAll(pronunciations),
  );
}
