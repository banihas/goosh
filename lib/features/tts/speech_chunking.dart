import 'sentence_bounds.dart';

/// Splits [text] into short utterance chunks (default <=180 chars, well under
/// Chrome's ~15-second speechSynthesis cutoff) at sentence boundaries first,
/// then word boundaries. Offsets are relative to [text] and exclude trailing
/// whitespace. Short text stays a single chunk.
List<({int start, int end})> splitSpeechUtterances(
  String text, {
  int maxChars = 180,
}) {
  if (text.trim().isEmpty) return const [];
  if (text.length <= maxChars) return [(start: 0, end: text.length)];
  final result = <({int start, int end})>[];
  final sentences = sentenceSpans(text);
  int cursor = 0;
  int skipWs(int index) {
    var i = index;
    while (i < text.length && _isWs(text[i])) {
      i++;
    }
    return i;
  }

  int trailingTrim(int start, int end) {
    var i = end;
    while (i > start && _isWs(text[i - 1])) {
      i--;
    }
    return i;
  }

  void emitRange(int rawStart, int rawEnd) {
    var start = skipWs(rawStart);
    var end = trailingTrim(start, rawEnd);
    if (end <= start) return;
    // Split over-long single sentences at word boundaries.
    while (end - start > maxChars) {
      var split = start + maxChars;
      final space = text.lastIndexOf(RegExp(r'\s'), split);
      if (space > start) {
        split = space;
      }
      final pieceEnd = trailingTrim(start, split);
      if (pieceEnd > start) {
        result.add((start: start, end: pieceEnd));
      }
      start = skipWs(split);
    }
    if (end > start) result.add((start: start, end: end));
    cursor = rawEnd;
  }

  if (sentences.isEmpty) {
    emitRange(0, text.length);
    return result;
  }
  var batchStart = sentences.first.start;
  var batchEnd = sentences.first.end;
  for (var i = 1; i < sentences.length; i++) {
    final sentence = sentences[i];
    final candidateStart = skipWs(batchStart);
    final candidateEnd = trailingTrim(candidateStart, sentence.end);
    if (candidateEnd - candidateStart <= maxChars) {
      batchEnd = sentence.end;
    } else {
      emitRange(batchStart, batchEnd);
      batchStart = sentence.start;
      batchEnd = sentence.end;
    }
  }
  emitRange(batchStart, batchEnd);
  // Include any trailing characters not covered by sentence spans (for
  // malformed/partial input) without duplicating covered text.
  final pieceStart = skipWs(cursor);
  final pieceEnd = trailingTrim(pieceStart, text.length);
  if (pieceEnd > pieceStart) emitRange(pieceStart, pieceEnd);
  return result;
}

bool _isWs(String ch) =>
    ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t' || ch == '\u00A0';
