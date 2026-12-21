import type { PronunciationEntry } from '../../types';
import { tokenizeWords, type WordToken } from './sentence';

export interface PronouncedText {
  original: string;
  text: string;
  modified: boolean;
  replacementCount: number;
  /** Spoken index -> original index mappings (only meaningful when modified). */
  starts: number[];
  ends: number[];
}

function identity(original: string): PronouncedText {
  return {
    original,
    text: original,
    modified: false,
    replacementCount: 0,
    starts: [],
    ends: [],
  };
}

function lowerTokens(raw: string): string[] {
  return tokenizeWords(raw).map((token) => token.text.toLowerCase());
}

export function pronounceText(
  original: string,
  entries: PronunciationEntry[],
): PronouncedText {
  if (original.length === 0 || entries.length === 0) return identity(original);
  const candidates: Array<{
    entry: PronunciationEntry;
    tokens: string[];
    order: number;
  }> = [];
  entries.forEach((entry, index) => {
    if (!entry.enabled) return;
    const source = entry.source.trim();
    if (!source) return;
    const tokens = lowerTokens(source);
    if (tokens.length === 0) return;
    candidates.push({ entry: { ...entry, source, replacement: entry.replacement.trim() }, tokens, order: index });
  });
  if (candidates.length === 0) return identity(original);
  candidates.sort(
    (a, b) =>
      b.tokens.length - a.tokens.length ||
      b.entry.source.length - a.entry.source.length ||
      a.order - b.order,
  );

  const tokens = tokenizeWords(original);
  if (tokens.length === 0) return identity(original);

  let out = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let cursor = 0;
  let replacementCount = 0;

  const appendOriginal = (from: number, to: number) => {
    if (to <= from) return;
    out += original.slice(from, to);
    for (let i = from; i < to; i++) {
      starts.push(i);
      ends.push(i + 1);
    }
  };

  const matchesAt = (tokenIndex: number, candidate: typeof candidates[number]): boolean => {
    const n = candidate.tokens.length;
    if (tokenIndex + n > tokens.length) return false;
    for (let k = 0; k < n; k++) {
      if (tokens[tokenIndex + k].text.toLowerCase() !== candidate.tokens[k]) {
        return false;
      }
    }
    for (let k = 1; k < n; k++) {
      const gap = original
        .slice(tokens[tokenIndex + k - 1].end, tokens[tokenIndex + k].start)
        .trim();
      if (gap.length > 0) return false;
    }
    return true;
  };

  let tokenIndex = 0;
  while (tokenIndex < tokens.length) {
    const candidate = candidates.find((c) => matchesAt(tokenIndex, c));
    if (!candidate) {
      tokenIndex++;
      continue;
    }
    const first: WordToken = tokens[tokenIndex];
    const last: WordToken = tokens[tokenIndex + candidate.tokens.length - 1];
    appendOriginal(cursor, first.start);
    const matchText = original.slice(first.start, last.end);
    if (candidate.entry.replacement === matchText) {
      appendOriginal(first.start, last.end);
    } else {
      out += candidate.entry.replacement;
      for (let i = 0; i < candidate.entry.replacement.length; i++) {
        starts.push(first.start);
        ends.push(last.end);
      }
      replacementCount++;
    }
    cursor = last.end;
    tokenIndex += candidate.tokens.length;
  }
  appendOriginal(cursor, original.length);

  if (replacementCount === 0) return identity(original);
  return {
    original,
    text: out,
    modified: true,
    replacementCount,
    starts,
    ends,
  };
}

export function originalStartForSpoken(p: PronouncedText, spokenIndex: number): number {
  if (!p.modified) {
    return Math.min(Math.max(0, spokenIndex), p.original.length);
  }
  if (p.text.length === 0) return 0;
  return p.starts[Math.min(Math.max(0, spokenIndex), p.text.length - 1)] ?? 0;
}

export function originalEndForSpoken(p: PronouncedText, spokenIndex: number): number {
  if (!p.modified) {
    return Math.min(Math.max(0, spokenIndex), p.original.length);
  }
  if (p.text.length === 0) return 0;
  return p.ends[Math.min(Math.max(0, spokenIndex), p.text.length - 1)] ?? p.original.length;
}

export function originalSpanForSpoken(
  p: PronouncedText,
  spokenStart: number,
  spokenEnd: number,
): { start: number; end: number } {
  const start = Math.min(Math.max(0, spokenStart), p.text.length);
  const end = Math.min(Math.max(start, spokenEnd), p.text.length);
  if (end <= start) {
    const point = originalStartForSpoken(p, start);
    return { start: point, end: point };
  }
  if (!p.modified) return { start, end };
  return {
    start: p.starts[start] ?? 0,
    end: p.ends[end - 1] ?? p.original.length,
  };
}

export function spokenIndexForOriginalLocal(
  p: PronouncedText,
  originalLocal: number,
): number {
  const target = Math.min(Math.max(0, originalLocal), p.original.length);
  if (!p.modified || target >= p.original.length) {
    return Math.min(Math.max(0, target), p.text.length);
  }
  for (let i = 0; i < p.ends.length; i++) {
    if (p.ends[i] > target) return i;
  }
  return p.text.length;
}
