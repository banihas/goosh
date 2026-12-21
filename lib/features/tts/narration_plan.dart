import 'package:flutter/foundation.dart';

import 'tts_models.dart';
import 'tts_settings.dart';

/// Deterministic voice-cast resolution shared by narration playback and
/// offline downloads. Alternation is based on reading order: the first
/// distinct paragraph (or chapter) uses the primary voice, the next the
/// secondary voice, and so on. When the secondary voice is missing, empty, or
/// identical to the primary voice, every segment falls back to the primary.
@immutable
class VoiceCastPlan {
  const VoiceCastPlan._({
    required this.mode,
    required this.primary,
    required this.secondary,
    required this.paragraphOrder,
    required this.chapterOrder,
  });

  factory VoiceCastPlan.build({
    required List<TtsSegment> segments,
    required VoiceCastMode mode,
    TtsVoice? primary,
    TtsVoice? secondary,
  }) {
    final paragraphOrder = <String, int>{};
    final chapterOrder = <String, int>{};
    for (final segment in segments) {
      paragraphOrder.putIfAbsent(
        segment.paragraphId,
        () => paragraphOrder.length,
      );
      chapterOrder.putIfAbsent(segment.chapterId, () => chapterOrder.length);
    }
    final secondaryId = secondary?.id.trim() ?? '';
    final primaryId = primary?.id.trim() ?? '';
    final usableSecondary =
        mode != VoiceCastMode.off &&
            secondaryId.isNotEmpty &&
            secondaryId != primaryId
        ? secondary
        : null;
    return VoiceCastPlan._(
      mode: mode,
      primary: primary,
      secondary: usableSecondary,
      paragraphOrder: Map.unmodifiable(paragraphOrder),
      chapterOrder: Map.unmodifiable(chapterOrder),
    );
  }

  final VoiceCastMode mode;
  final TtsVoice? primary;
  final TtsVoice? secondary;
  final Map<String, int> paragraphOrder;
  final Map<String, int> chapterOrder;

  /// True when a configured secondary voice is actually alternating.
  bool get isActive => mode != VoiceCastMode.off && secondary != null;

  /// True when alternation is configured but falls back to the primary voice
  /// because the secondary selection is empty, identical, or unavailable.
  bool get fallsBackToPrimary => mode != VoiceCastMode.off && secondary == null;

  bool isSecondaryFor(TtsSegment segment) {
    if (!isActive) return false;
    final index = mode == VoiceCastMode.paragraph
        ? paragraphOrder[segment.paragraphId]
        : chapterOrder[segment.chapterId];
    return index != null && index.isOdd;
  }

  TtsVoice? voiceFor(TtsSegment segment) =>
      isSecondaryFor(segment) ? secondary : primary;

  /// Plain-language role label for the transport, or null for single-voice.
  String? roleLabelFor(TtsSegment segment) {
    if (!isActive) return null;
    return isSecondaryFor(segment) ? 'Second voice' : 'Primary voice';
  }

  static String voiceDisplayName(TtsVoice? voice) {
    final name = voice?.name.trim() ?? '';
    if (name.isNotEmpty) return name;
    final id = voice?.id.trim() ?? '';
    return id.isNotEmpty ? id : 'System default';
  }

  /// Plain-language "which voice is speaking" label for the active segment.
  String? speakingLabelFor(TtsSegment segment) {
    if (!isActive) return null;
    final role = roleLabelFor(segment) ?? 'Primary voice';
    return '$role · ${voiceDisplayName(voiceFor(segment))}';
  }
}
