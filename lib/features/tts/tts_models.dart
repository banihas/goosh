import 'dart:convert';

import 'package:flutter/foundation.dart';

@immutable
class TtsVoice {
  const TtsVoice({required this.id, required this.name});

  final String id;
  final String name;

  Map<String, dynamic> toJson() => {'id': id, 'name': name};

  @override
  bool operator ==(Object other) =>
      other is TtsVoice && other.id == id && other.name == name;

  @override
  int get hashCode => Object.hash(id, name);

  @override
  String toString() => 'TtsVoice($id, $name)';
}

@immutable
class TtsModel {
  const TtsModel({
    required this.id,
    required this.name,
    this.supportedVoices = const [],
    this.supportedFormats = const ['mp3'],
    this.minSpeed,
    this.maxSpeed,
  });

  final String id;
  final String name;
  final List<TtsVoice> supportedVoices;
  final List<String> supportedFormats;
  final double? minSpeed;
  final double? maxSpeed;

  bool get supportsMp3 => supportedFormats.contains('mp3');

  bool get supportsSpeed => minSpeed != null || maxSpeed != null;

  @override
  bool operator ==(Object other) =>
      other is TtsModel &&
      other.id == id &&
      other.name == name &&
      listEquals(other.supportedVoices, supportedVoices) &&
      listEquals(other.supportedFormats, supportedFormats) &&
      other.minSpeed == minSpeed &&
      other.maxSpeed == maxSpeed;

  @override
  int get hashCode => Object.hash(
    id,
    name,
    Object.hashAll(supportedVoices),
    Object.hashAll(supportedFormats),
    minSpeed,
    maxSpeed,
  );
}

/// Character-index-to-millisecond alignment sidecar persisted next to a cached
/// MP3 for providers that return per-character timings (ElevenLabs).
@immutable
class CharacterTiming {
  const CharacterTiming({
    required this.characters,
    required this.startMs,
    required this.endMs,
  });

  final List<String> characters;
  final List<int> startMs;
  final List<int> endMs;

  bool get isValid =>
      characters.isNotEmpty &&
      characters.length == startMs.length &&
      characters.length == endMs.length;

  /// Returns the character index active at [positionMs], tolerating gaps by
  /// clamping to the last started character.
  int? activeCharacterIndex(int positionMs) {
    if (!isValid) return null;
    var candidate = 0;
    for (var i = 0; i < startMs.length; i++) {
      if (startMs[i] <= positionMs) {
        candidate = i;
        if (positionMs < endMs[i]) return i;
      } else {
        break;
      }
    }
    return candidate;
  }

  Map<String, dynamic> toJson() => {
    'characters': characters,
    'startMs': startMs,
    'endMs': endMs,
  };

  String encode() => jsonEncode(toJson());

  static CharacterTiming? decode(String? source) {
    if (source == null || source.trim().isEmpty) return null;
    try {
      final decoded = jsonDecode(source);
      if (decoded is! Map<String, dynamic>) return null;
      final chars = decoded['characters'];
      final starts = decoded['startMs'];
      final ends = decoded['endMs'];
      if (chars is! List || starts is! List || ends is! List) return null;
      final timing = CharacterTiming(
        characters: chars.map((e) => e.toString()).toList(),
        startMs: starts.whereType<num>().map((e) => e.round()).toList(),
        endMs: ends.whereType<num>().map((e) => e.round()).toList(),
      );
      return timing.isValid ? timing : null;
    } catch (_) {
      return null;
    }
  }

  /// Converts an ElevenLabs alignment object into a sidecar; returns null when
  /// alignment is missing or malformed so highlighting falls back to segments.
  static CharacterTiming? tryFromAlignment(Object? alignment) {
    if (alignment is! Map) return null;
    final rawCharacters = alignment['characters'];
    final rawStarts = alignment['character_start_times_seconds'];
    final rawEnds = alignment['character_end_times_seconds'];
    if (rawCharacters is! List || rawStarts is! List || rawEnds is! List) {
      return null;
    }
    if (rawCharacters.isEmpty ||
        rawCharacters.length != rawStarts.length ||
        rawCharacters.length != rawEnds.length) {
      return null;
    }
    final characters = <String>[];
    final starts = <int>[];
    final ends = <int>[];
    for (var i = 0; i < rawCharacters.length; i++) {
      final start = rawStarts[i];
      final end = rawEnds[i];
      if (start is! num || end is! num) return null;
      characters.add(rawCharacters[i].toString());
      starts.add((start.toDouble() * 1000).round());
      ends.add((end.toDouble() * 1000).round());
    }
    final timing = CharacterTiming(
      characters: characters,
      startMs: starts,
      endMs: ends,
    );
    return timing.isValid ? timing : null;
  }
}

@immutable
class TtsSynthesis {
  const TtsSynthesis({required this.audioBytes, this.timing});

  final Uint8List audioBytes;
  final CharacterTiming? timing;
}

/// One synthesis unit derived from a paragraph, in reading order.
@immutable
class TtsSegment {
  const TtsSegment({
    required this.id,
    required this.paragraphId,
    required this.chapterId,
    required this.chapterTitle,
    required this.sourcePage,
    required this.startOffset,
    required this.endOffset,
    required this.text,
  });

  final String id;
  final String paragraphId;
  final String chapterId;
  final String chapterTitle;
  final int sourcePage;

  /// Paragraph-relative offsets.
  final int startOffset;
  final int endOffset;
  final String text;

  @override
  bool operator ==(Object other) =>
      other is TtsSegment &&
      other.id == id &&
      other.paragraphId == paragraphId &&
      other.startOffset == startOffset &&
      other.endOffset == endOffset &&
      other.text == text;

  @override
  int get hashCode => Object.hash(id, paragraphId, startOffset, endOffset, text);
}
