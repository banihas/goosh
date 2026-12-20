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

/// Maps a segment-local filtered text range back to paragraph-relative original
/// offsets. Zero-length original ranges represent synthesized whitespace.
@immutable
class TtsOffsetSpan {
  const TtsOffsetSpan({
    required this.filteredStart,
    required this.filteredEnd,
    required this.originalStart,
    required this.originalEnd,
  });

  final int filteredStart;
  final int filteredEnd;
  final int originalStart;
  final int originalEnd;

  bool get isGap => originalEnd <= originalStart;

  @override
  bool operator ==(Object other) =>
      other is TtsOffsetSpan &&
      other.filteredStart == filteredStart &&
      other.filteredEnd == filteredEnd &&
      other.originalStart == originalStart &&
      other.originalEnd == originalEnd;

  @override
  int get hashCode =>
      Object.hash(filteredStart, filteredEnd, originalStart, originalEnd);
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
    this.offsetSpans = const [],
  });

  final String id;
  final String paragraphId;
  final String chapterId;
  final String chapterTitle;
  final int sourcePage;

  /// Paragraph-relative original offsets covered by this segment (first kept to
  /// last kept character when filters removed text).
  final int startOffset;
  final int endOffset;

  /// Filtered narration text sent to TTS.
  final String text;

  /// Segment-local filtered-to-original offset map. Empty means identity:
  /// segment-local offset `i` maps to `startOffset + i`.
  final List<TtsOffsetSpan> offsetSpans;

  List<({int start, int end})> originalRangesForFiltered(
    int filteredStart,
    int filteredEnd,
  ) {
    if (filteredEnd <= filteredStart) return const [];
    if (offsetSpans.isEmpty) {
      final length = text.length;
      final a = startOffset + filteredStart.clamp(0, length);
      final b = startOffset + filteredEnd.clamp(0, length);
      return b > a ? [(start: a, end: b)] : const [];
    }
    final ranges = <({int start, int end})>[];
    for (final span in offsetSpans) {
      if (span.isGap) continue;
      final a = filteredStart < span.filteredStart
          ? span.filteredStart
          : filteredStart;
      final b = filteredEnd > span.filteredEnd
          ? span.filteredEnd
          : filteredEnd;
      if (b <= a) continue;
      final spanFilteredLength = span.filteredEnd - span.filteredStart;
      final spanOriginalLength = span.originalEnd - span.originalStart;
      final useOffset = spanOriginalLength == spanFilteredLength;
      final origA = useOffset
          ? span.originalStart + (a - span.filteredStart)
          : span.originalStart;
      final origB = useOffset
          ? span.originalStart + (b - span.filteredStart)
          : span.originalEnd;
      if (origB <= origA) continue;
      if (ranges.isNotEmpty && ranges.last.end == origA) {
        ranges[ranges.length - 1] = (start: ranges.last.start, end: origB);
      } else {
        ranges.add((start: origA, end: origB));
      }
    }
    return ranges;
  }

  bool containsOriginalOffset(int charOffset) {
    if (offsetSpans.isEmpty) {
      return charOffset >= startOffset && charOffset < endOffset;
    }
    for (final span in offsetSpans) {
      if (span.isGap) continue;
      if (charOffset >= span.originalStart && charOffset < span.originalEnd) {
        return true;
      }
    }
    return false;
  }

  @override
  bool operator ==(Object other) =>
      other is TtsSegment &&
      other.id == id &&
      other.paragraphId == paragraphId &&
      other.startOffset == startOffset &&
      other.endOffset == endOffset &&
      other.text == text &&
      listEquals(other.offsetSpans, offsetSpans);

  @override
  int get hashCode => Object.hash(
    id,
    paragraphId,
    startOffset,
    endOffset,
    text,
    Object.hashAll(offsetSpans),
  );
}
