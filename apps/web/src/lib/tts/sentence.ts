const TERMINATORS = new Set(['.', '!', '?', '\u2026']);
const CLOSERS = new Set(['"', "'", '\u201D', '\u2019', ')']);

function isSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t';
}

function isBreakSpace(ch: string | undefined): boolean {
  return isSpace(ch) || ch === '\u00A0';
}

export interface TextOffset {
  start: number;
  end: number;
}

/** Sentence spans without leading/trailing whitespace. */
export function sentenceSpans(text: string): TextOffset[] {
  const spans: TextOffset[] = [];
  const len = text.length;
  let cursor = 0;
  while (cursor < len && isSpace(text[cursor])) cursor++;
  if (cursor >= len) return spans;

  while (cursor < len) {
    const start = cursor;
    let i = cursor;
    let found = false;
    while (i < len) {
      if (TERMINATORS.has(text[i])) {
        let j = i + 1;
        while (j < len && CLOSERS.has(text[j])) j++;
        if (j >= len || isSpace(text[j])) {
          spans.push({ start, end: j });
          cursor = j;
          found = true;
          break;
        }
      }
      i++;
    }
    if (!found) {
      let tail = len;
      while (tail > start && isSpace(text[tail - 1])) tail--;
      if (tail > start) spans.push({ start, end: tail });
      break;
    }
    while (cursor < len && isSpace(text[cursor])) cursor++;
  }
  return spans;
}

/** Sentence bounds that contain (or follow) charIndex. */
export function sentenceBoundsAt(text: string, charIndex: number): TextOffset {
  const len = text.length;
  if (len === 0) return { start: 0, end: 0 };
  const idx = Math.min(Math.max(0, charIndex), len - 1);

  let start = 0;
  for (let k = idx - 1; k >= 0; k--) {
    if (TERMINATORS.has(text[k])) {
      let j = k + 1;
      while (j < len && CLOSERS.has(text[j])) j++;
      if (j <= idx && (j >= len || isSpace(text[j]))) {
        let s = j;
        while (s < idx && isSpace(text[s])) s++;
        start = s;
        break;
      }
    }
  }

  let end = len;
  for (let k = idx; k < len; k++) {
    if (TERMINATORS.has(text[k])) {
      let j = k + 1;
      while (j < len && CLOSERS.has(text[j])) j++;
      end = j;
      break;
    }
  }
  if (start > idx) start = 0;
  if (end <= start) return { start: 0, end: len };
  return { start, end };
}

function lastSentenceBreak(text: string, start: number, limitEnd: number): number {
  for (let i = limitEnd - 1; i >= start; i--) {
    if (TERMINATORS.has(text[i])) {
      let j = i + 1;
      while (j < text.length && j < limitEnd + 8 && CLOSERS.has(text[j])) j++;
      if (j >= text.length || isBreakSpace(text[j])) {
        return j > limitEnd ? limitEnd : j;
      }
    }
  }
  return -1;
}

function lastWordBreak(text: string, start: number, limitEnd: number): number {
  for (let i = limitEnd - 1; i > start; i--) {
    if (isBreakSpace(text[i])) return i;
  }
  return -1;
}

/** Split text into ranges of at most maxChars, preferring sentence then word boundaries. */
export function splitTextOffsets(
  text: string,
  maxChars = 1200,
): TextOffset[] {
  if (text.trim().length === 0) return [];
  if (text.length <= maxChars) return [{ start: 0, end: text.length }];
  const ranges: TextOffset[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    while (cursor < text.length && isBreakSpace(text[cursor])) cursor++;
    if (cursor >= text.length) break;
    const hardEnd = Math.min(text.length, cursor + maxChars);
    let end = hardEnd;
    if (hardEnd < text.length) {
      const sentence = lastSentenceBreak(text, cursor, hardEnd);
      if (sentence > cursor) {
        end = sentence;
      } else {
        const word = lastWordBreak(text, cursor, hardEnd);
        if (word > cursor) end = word;
      }
    }
    while (end > cursor && isBreakSpace(text[end - 1])) end--;
    if (end <= cursor) end = Math.min(text.length, cursor + maxChars);
    ranges.push({ start: cursor, end });
    cursor = end;
  }
  return ranges;
}

/** Split a passage into browser speech utterances of at most maxChars. */
export function splitSpeechUtterances(text: string, maxChars = 180): TextOffset[] {
  if (text.trim().length === 0) return [];
  if (text.length <= maxChars) return [{ start: 0, end: text.length }];
  const out: TextOffset[] = [];
  const trimEnd = (start: number, end: number) => {
    let e = end;
    while (e > start && isBreakSpace(text[e - 1])) e--;
    return e;
  };
  const emitRange = (rawStart: number, rawEnd: number) => {
    let start = rawStart;
    while (start < rawEnd && isBreakSpace(text[start])) start++;
    let end = trimEnd(start, rawEnd);
    if (end <= start) return;
    while (end - start > maxChars) {
      let split = start + maxChars;
      const space = text.lastIndexOf(' ', split);
      if (space > start) split = space;
      const pieceEnd = trimEnd(start, split);
      if (pieceEnd > start) out.push({ start, end: pieceEnd });
      start = split;
      while (start < end && isBreakSpace(text[start])) start++;
    }
    if (end > start) out.push({ start, end });
  };

  const spans = sentenceSpans(text);
  if (spans.length === 0) {
    emitRange(0, text.length);
    return out;
  }
  let batchStart = -1;
  let batchEnd = -1;
  const flush = () => {
    if (batchStart >= 0) emitRange(batchStart, batchEnd);
    batchStart = -1;
    batchEnd = -1;
  };
  for (const span of spans) {
    if (batchStart < 0) {
      batchStart = span.start;
      batchEnd = span.end;
      continue;
    }
    const candidateEnd = trimEnd(batchStart, span.end);
    if (candidateEnd - batchStart <= maxChars) {
      batchEnd = span.end;
    } else {
      flush();
      batchStart = span.start;
      batchEnd = span.end;
    }
  }
  flush();
  if (out.length > 0 && out[out.length - 1].end < text.length) {
    emitRange(out[out.length - 1].end, text.length);
  } else if (out.length === 0) {
    emitRange(0, text.length);
  }
  return out;
}

/* ---------- Word tokens ---------- */

function isWordCode(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x00c0 && code <= 0x02ff) ||
    (code >= 0x0370 && code <= 0x052f) ||
    (code >= 0x0590 && code <= 0x06ff) ||
    (code >= 0x0900 && code <= 0x0dff) ||
    (code >= 0x1e00 && code <= 0x1fff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x4e00 && code <= 0x9fff)
  );
}

function isJoinChar(text: string, index: number): boolean {
  const ch = text[index];
  if (ch !== "'" && ch !== '\u2019' && ch !== '-') return false;
  const next = text.charCodeAt(index + 1);
  return Number.isFinite(next) && isWordCode(next);
}

export interface WordToken {
  text: string;
  start: number;
  end: number;
}

export function tokenizeWords(text: string): WordToken[] {
  const tokens: WordToken[] = [];
  let i = 0;
  const len = text.length;
  while (i < len) {
    let code = text.charCodeAt(i);
    if (!isWordCode(code)) {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < len) {
      code = text.charCodeAt(i);
      if (isWordCode(code)) {
        i++;
      } else if (isJoinChar(text, i)) {
        i += 2;
      } else {
        break;
      }
    }
    tokens.push({ text: text.slice(start, i), start, end: i });
  }
  return tokens;
}

export function wordBoundsAt(text: string, charIndex: number): TextOffset | null {
  if (text.length === 0) return null;
  const tokens = tokenizeWords(text);
  if (tokens.length === 0) return null;
  for (const token of tokens) {
    if (charIndex >= token.start && charIndex < token.end) {
      return { start: token.start, end: token.end };
    }
  }
  const next = tokens.find((token) => token.start >= charIndex);
  if (next) return { start: next.start, end: next.end };
  const last = tokens[tokens.length - 1];
  return { start: last.start, end: last.end };
}

/* ---------- Timing estimates ---------- */

export const ESTIMATED_CHARS_PER_SECOND = 15;

export function estimateNarrationMs(text: string, speed = 1): number {
  const chars = text.trim().length;
  if (chars <= 0) return 0;
  const effective = speed > 0 ? speed : 1;
  return Math.max(1, Math.round((chars / (ESTIMATED_CHARS_PER_SECOND * effective)) * 1000));
}

export function estimateCharsMs(chars: number, speed = 1): number {
  if (chars <= 0) return 0;
  const effective = speed > 0 ? speed : 1;
  return Math.max(0, Math.round((chars / (ESTIMATED_CHARS_PER_SECOND * effective)) * 1000));
}

export function formatNarrationTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatNarrationRemaining(ms: number): string {
  return `${formatNarrationTime(Math.max(0, ms))} left`;
}
