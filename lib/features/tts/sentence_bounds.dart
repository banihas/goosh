/// Enumerates sentence spans in [text] using the same terminal punctuation
/// rules as [sentenceBoundsAt]. Leading/trailing whitespace is excluded from
/// each span; whitespace-only text yields no spans.
List<({int start, int end})> sentenceSpans(String text) {
  if (text.trim().isEmpty) return const [];
  bool isTerm(int i) {
    final c = text.codeUnitAt(i);
    return c == 0x2E || c == 0x21 || c == 0x3F || c == 0x2026;
  }

  bool isQuote(int i) {
    final c = text[i];
    return c == '"' || c == "'" || c == '\u201D' || c == '\u2019' || c == ')';
  }

  bool isWs(int i) {
    final c = text[i];
    return c == ' ' || c == '\n' || c == '\r' || c == '\t';
  }

  final spans = <({int start, int end})>[];
  final length = text.length;
  var cursor = 0;
  while (cursor < length) {
    while (cursor < length && isWs(cursor)) {
      cursor++;
    }
    if (cursor >= length) break;
    final start = cursor;
    var end = -1;
    for (var i = cursor; i < length; i++) {
      if (!isTerm(i)) continue;
      var j = i + 1;
      while (j < length && isQuote(j)) {
        j++;
      }
      if (j >= length || isWs(j)) {
        end = j;
        break;
      }
    }
    if (end < 0) {
      var tail = length;
      while (tail > start && isWs(tail - 1)) {
        tail--;
      }
      if (tail > start) spans.add((start: start, end: tail));
      break;
    }
    spans.add((start: start, end: end));
    cursor = end;
  }
  return spans;
}

/// Returns the sentence containing [charIndex] in paragraph text. Sentence
/// boundaries are terminal punctuation (`. ! ? …`) optionally followed by
/// closing quotes/brackets and whitespace or the end of the text.
({int start, int end}) sentenceBoundsAt(String text, int charIndex) {
  if (text.isEmpty) return (start: 0, end: 0);
  final idx = charIndex.clamp(0, text.length - 1);
  bool isTerm(int i) {
    final c = text.codeUnitAt(i);
    return c == 0x2E || c == 0x21 || c == 0x3F || c == 0x2026;
  }

  bool isQuote(int i) {
    final c = text[i];
    return c == '"' || c == "'" || c == '\u201D' || c == '\u2019' || c == ')';
  }

  bool isWs(int i) {
    final c = text[i];
    return c == ' ' || c == '\n' || c == '\r' || c == '\t';
  }

  var start = 0;
  for (var i = idx - 1; i >= 0; i--) {
    if (!isTerm(i)) continue;
    var j = i + 1;
    while (j < text.length && isQuote(j)) {
      j++;
    }
    if (j <= idx && (j >= text.length || isWs(j))) {
      start = j;
      while (start < idx && start < text.length && isWs(start)) {
        start++;
      }
      break;
    }
  }
  var end = text.length;
  for (var i = idx; i < text.length; i++) {
    if (!isTerm(i)) continue;
    var j = i + 1;
    while (j < text.length && isQuote(j)) {
      j++;
    }
    end = j;
    break;
  }
  if (start > idx) start = 0;
  if (end <= start) return (start: 0, end: text.length);
  return (start: start, end: end);
}
