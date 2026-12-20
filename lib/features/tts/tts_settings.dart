import 'dart:convert';

import 'package:flutter/foundation.dart';

const String kSystemTtsProviderId = 'system';

bool isSystemTtsProvider(String providerId) =>
    providerId == kSystemTtsProviderId;

/// Persisted narration preferences (`AppSettings.ttsJson`). By construction the
/// serialized JSON contains only provider/model/voice ids and speed — API keys
/// never enter this model or SQLite.
@immutable
class TtsSettings {
  const TtsSettings({
    this.providerId = 'openrouter',
    this.modelId = '',
    this.voiceId = '',
    this.speed = 1.0,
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

  final String providerId;
  final String modelId;
  final String voiceId;
  final double speed;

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

  TtsSettings copyWith({
    String? providerId,
    String? modelId,
    String? voiceId,
    double? speed,
  }) {
    final nextProvider = providerId ?? this.providerId;
    return TtsSettings(
      providerId: nextProvider,
      modelId: modelId ?? this.modelId,
      voiceId: voiceId ?? this.voiceId,
      speed: snapSpeed(speed ?? this.speed, providerId: nextProvider),
    );
  }

  Map<String, dynamic> toJson() => {
    'providerId': providerId,
    'modelId': modelId,
    'voiceId': voiceId,
    'speed': snapSpeed(speed, providerId: providerId),
  };

  factory TtsSettings.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const TtsSettings();
    final provider = json['providerId'];
    final model = json['modelId'];
    final voice = json['voiceId'];
    final rawSpeed = json['speed'];
    final providerId =
        provider is String &&
            (provider == 'openrouter' ||
                provider == 'elevenlabs' ||
                provider == kSystemTtsProviderId)
        ? provider
        : 'openrouter';
    return TtsSettings(
      providerId: providerId,
      modelId: model is String ? model : '',
      voiceId: voice is String ? voice : '',
      speed: rawSpeed is num
          ? snapSpeed(rawSpeed.toDouble(), providerId: providerId)
          : 1.0,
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
      other.speed == speed;

  @override
  int get hashCode => Object.hash(providerId, modelId, voiceId, speed);
}
