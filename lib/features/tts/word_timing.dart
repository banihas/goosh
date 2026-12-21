import 'package:flutter/foundation.dart';

/// One word-like token in text. Word tokens are runs of letters/digits with
/// internal apostrophes or hyphens; punctuation and whitespace separate tokens.
@immutable
class TextWordToken {
  const TextWordToken({
    required this.start,
    required this.end,
    required this.text,
  });

  final int start;
  final int end;
  final String text;

  @override
  bool operator ==(Object other) =>
      other is TextWordToken &&
      other.start == start &&
      other.end == end &&
      other.text == text;

  @override
  int get hashCode => Object.hash(start, end, text);
}

bool _isWordCodeUnit(int c) {
  if (c >= 0x30 && c <= 0x39) return true; // 0-9
  if (c >= 0x41 && c <= 0x5A) return true; // A-Z
  if (c >= 0x61 && c <= 0x7A) return true; // a-z
  if (c >= 0x00C0 && c <= 0x02FF) return true; // Latin extended
  if (c >= 0x0370 && c <= 0x052F) return true; // Greek / Cyrillic
  if (c >= 0x0590 && c <= 0x06FF) return true; // Hebrew / Arabic
  if (c >= 0x0900 && c <= 0x0DFF) return true; // Indic scripts
  if (c >= 0x1E00 && c <= 0x1FFF) return true; // Latin extended additional
  if (c >= 0x3040 && c <= 0x30FF) return true; // Hiragana / Katakana
  if (c >= 0x4E00 && c <= 0x9FFF) return true; // CJK ideographs
  return false;
}

bool _isInnerJoin(int c) =>
    c == 0x27 || // '
    c == 0x2019 || // ’
    c == 0x2D; // -

/// Splits [text] into whole-word tokens in reading order.
List<TextWordToken> tokenizeWords(String text) {
  final tokens = <TextWordToken>[];
  var i = 0;
  final length = text.length;
  while (i < length) {
    if (!_isWordCodeUnit(text.codeUnitAt(i))) {
      i++;
      continue;
    }
    final start = i;
    i++;
    while (i < length) {
      final unit = text.codeUnitAt(i);
      if (_isWordCodeUnit(unit)) {
        i++;
        continue;
      }
      if (_isInnerJoin(unit) &&
          i + 1 < length &&
          _isWordCodeUnit(text.codeUnitAt(i + 1))) {
        i += 2;
        continue;
      }
      break;
    }
    tokens.add(
      TextWordToken(start: start, end: i, text: text.substring(start, i)),
    );
  }
  return tokens;
}

/// Word bounds around [charIndex] in [text], or null when [text] has no words.
/// Whitespace/punctuation positions snap to the next word (or the previous word
/// at the end of the text) so highlight progress never flickers off while an
/// engine timing lands on a separator.
({int start, int end})? wordBoundsAt(String text, int charIndex) {
  if (text.isEmpty) return null;
  final tokens = tokenizeWords(text);
  if (tokens.isEmpty) return null;
  final index = charIndex.clamp(0, text.length - 1);
  for (final token in tokens) {
    if (index >= token.start && index < token.end) {
      return (start: token.start, end: token.end);
    }
  }
  for (final token in tokens) {
    if (token.start >= index) return (start: token.start, end: token.end);
  }
  final last = tokens.last;
  return (start: last.start, end: last.end);
}
