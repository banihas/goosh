import 'package:flutter/foundation.dart';

import 'word_timing.dart';

/// One user-managed pronunciation substitution. [source] is matched against
/// the original filtered narration text (whole words, case-insensitive) and
/// [replacement] is what the speech engine actually receives. Displayed text,
/// highlights, bookmarks, notes, and sync never contain the replacement.
@immutable
class PronunciationEntry {
  const PronunciationEntry({
    required this.id,
    required this.source,
    required this.replacement,
    this.enabled = true,
  });

  final String id;
  final String source;
  final String replacement;
  final bool enabled;

  PronunciationEntry copyWith({
    String? source,
    String? replacement,
    bool? enabled,
  }) {
    return PronunciationEntry(
      id: id,
      source: source ?? this.source,
      replacement: replacement ?? this.replacement,
      enabled: enabled ?? this.enabled,
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'source': source,
    'replacement': replacement,
    'enabled': enabled,
  };

  static PronunciationEntry? tryFromJson(Object? raw) {
    if (raw is! Map) return null;
    final id = raw['id'];
    final source = raw['source'];
    final replacement = raw['replacement'];
    if (id is! String ||
        id.trim().isEmpty ||
        source is! String ||
        source.trim().isEmpty ||
        replacement is! String) {
      return null;
    }
    final enabled = raw['enabled'];
    return PronunciationEntry(
      id: id,
      source: source.trim(),
      replacement: replacement.trim(),
      enabled: enabled is bool ? enabled : true,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is PronunciationEntry &&
      other.id == id &&
      other.source == source &&
      other.replacement == replacement &&
      other.enabled == enabled;

  @override
  int get hashCode => Object.hash(id, source, replacement, enabled);
}

/// Text prepared for speech synthesis with a mapping back to the original
/// filtered text. Each spoken character maps to the span of the original text
/// it came from; replacement characters all map to the matched source word or
/// phrase.
@immutable
class PronouncedText {
  const PronouncedText._({
    required this.text,
    required this.originalText,
    required this.modified,
    required this.replacementCount,
    this.originalStarts,
    this.originalEnds,
  });

  final String text;
  final String originalText;
  final bool modified;
  final int replacementCount;
  final List<int>? originalStarts;
  final List<int>? originalEnds;

  factory PronouncedText.identity(String originalText) => PronouncedText._(
    text: originalText,
    originalText: originalText,
    modified: false,
    replacementCount: 0,
  );

  int _clampSpoken(int index) {
    if (text.isEmpty) return 0;
    if (index < 0) return 0;
    if (index >= text.length) return text.length - 1;
    return index;
  }

  /// Original-text offset where the spoken character at [spokenIndex] starts.
  int originalStartForSpoken(int spokenIndex) {
    if (!modified) return spokenIndex.clamp(0, originalText.length);
    if (text.isEmpty) return 0;
    return originalStarts![_clampSpoken(spokenIndex)];
  }

  /// Exclusive original-text offset where the spoken character at
  /// [spokenIndex] ends.
  int originalEndForSpoken(int spokenIndex) {
    if (!modified) return spokenIndex.clamp(0, originalText.length);
    if (text.isEmpty) return 0;
    return originalEnds![_clampSpoken(spokenIndex)];
  }

  /// Maps a spoken [spokenStart, spokenEnd) range back to the original text.
  ({int start, int end}) originalSpanForSpoken(
    int spokenStart,
    int spokenEnd,
  ) {
    final start = spokenStart.clamp(0, text.length);
    final end = spokenEnd.clamp(0, text.length);
    if (end <= start) {
      final point = originalStartForSpoken(start);
      return (start: point, end: point);
    }
    if (!modified) return (start: start, end: end);
    return (
      start: originalStarts![start],
      end: originalEnds![end - 1],
    );
  }

  /// First spoken character at or after [originalLocal] in the original text.
  int spokenIndexForOriginalLocal(int originalLocal) {
    final target = originalLocal.clamp(0, originalText.length);
    if (!modified || target >= originalText.length) {
      return target.clamp(0, text.length);
    }
    final ends = originalEnds!;
    for (var i = 0; i < ends.length; i++) {
      if (ends[i] > target) return i;
    }
    return text.length;
  }
}

class _PreparedEntry {
  _PreparedEntry(this.tokens, this.entry, this.order);

  final List<String> tokens;
  final PronunciationEntry entry;
  final int order;
}

/// Applies enabled [entries] to [original] for speech synthesis only.
///
/// Matching rules:
/// * Whole words are matched case-insensitively; "ai" does not match "said".
/// * Multi-word sources match a run of whole words separated only by
///   whitespace in the text (any whitespace run, including line breaks).
/// * Punctuation adjacent to a match is preserved outside the replacement.
///   Punctuation inside a source separates words, matching the token rules
///   above rather than literal punctuation.
/// * Longer token sequences win over shorter ones; entry order breaks ties.
PronouncedText pronounceText(
  String original,
  List<PronunciationEntry> entries,
) {
  if (original.isEmpty || entries.isEmpty) {
    return PronouncedText.identity(original);
  }
  final enabled = <_PreparedEntry>[];
  for (var i = 0; i < entries.length; i++) {
    final entry = entries[i];
    if (!entry.enabled) continue;
    final source = entry.source.trim();
    if (source.isEmpty) continue;
    final tokens = tokenizeWords(source).map((t) => t.text.toLowerCase()).toList();
    if (tokens.isEmpty) continue;
    enabled.add(_PreparedEntry(tokens, entry, i));
  }
  if (enabled.isEmpty) return PronouncedText.identity(original);
  enabled.sort((a, b) {
    final lengthCompare = b.tokens.length.compareTo(a.tokens.length);
    if (lengthCompare != 0) return lengthCompare;
    final sourceCompare = b.entry.source.length.compareTo(a.entry.source.length);
    if (sourceCompare != 0) return sourceCompare;
    return a.order.compareTo(b.order);
  });

  final words = tokenizeWords(original);
  if (words.isEmpty) return PronouncedText.identity(original);
  final lowered = [for (final word in words) word.text.toLowerCase()];

  final out = StringBuffer();
  final starts = <int>[];
  final ends = <int>[];
  var copiedUntil = 0;
  var replacements = 0;
  var tokenIndex = 0;

  void copyRange(int start, int end) {
    if (end <= start) return;
    out.write(original.substring(start, end));
    for (var i = start; i < end; i++) {
      starts.add(i);
      ends.add(i + 1);
    }
  }

  bool matchesAt(int wordIndex, List<String> sourceTokens) {
    if (wordIndex + sourceTokens.length > words.length) return false;
    for (var j = 0; j < sourceTokens.length; j++) {
      if (lowered[wordIndex + j] != sourceTokens[j]) return false;
    }
    for (var j = 1; j < sourceTokens.length; j++) {
      final gap = original.substring(
        words[wordIndex + j - 1].end,
        words[wordIndex + j].start,
      );
      if (gap.trim().isNotEmpty) return false;
    }
    return true;
  }

  while (tokenIndex < words.length) {
    _PreparedEntry? matched;
    for (final candidate in enabled) {
      if (matchesAt(tokenIndex, candidate.tokens)) {
        matched = candidate;
        break;
      }
    }
    if (matched == null) {
      tokenIndex++;
      continue;
    }
    final start = words[tokenIndex].start;
    final end = words[tokenIndex + matched.tokens.length - 1].end;
    copyRange(copiedUntil, start);
    final originalMatch = original.substring(start, end);
    final replacement = matched.entry.replacement;
    if (replacement == originalMatch) {
      copyRange(start, end);
    } else {
      out.write(replacement);
      for (var i = 0; i < replacement.length; i++) {
        starts.add(start);
        ends.add(end);
      }
      replacements++;
    }
    copiedUntil = end;
    tokenIndex += matched.tokens.length;
  }
  copyRange(copiedUntil, original.length);

  if (replacements == 0) return PronouncedText.identity(original);
  return PronouncedText._(
    text: out.toString(),
    originalText: original,
    modified: true,
    replacementCount: replacements,
    originalStarts: List.unmodifiable(starts),
    originalEnds: List.unmodifiable(ends),
  );
}

/// Convenience wrapper for callers that only need the spoken string.
String spokenText(String original, List<PronunciationEntry> entries) =>
    pronounceText(original, entries).text;
