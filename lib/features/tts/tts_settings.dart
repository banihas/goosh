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
  static const double minSpeed = 0.75;
  static const double maxSpeed = 2.0;

  final String providerId;
  final String modelId;
  final String voiceId;
  final double speed;

  static double snapSpeed(double value) {
    final clamped = value.clamp(minSpeed, maxSpeed).toDouble();
    return (clamped * 4).round() / 4;
  }

  TtsSettings copyWith({
    String? providerId,
    String? modelId,
    String? voiceId,
    double? speed,
  }) {
    return TtsSettings(
      providerId: providerId ?? this.providerId,
      modelId: modelId ?? this.modelId,
      voiceId: voiceId ?? this.voiceId,
      speed: speed == null ? this.speed : snapSpeed(speed),
    );
  }

  Map<String, dynamic> toJson() => {
    'providerId': providerId,
    'modelId': modelId,
    'voiceId': voiceId,
    'speed': snapSpeed(speed),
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
      speed: rawSpeed is num ? snapSpeed(rawSpeed.toDouble()) : 1.0,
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
