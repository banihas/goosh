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
