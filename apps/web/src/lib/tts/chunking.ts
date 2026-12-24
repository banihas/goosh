import type {
  StoredChapter,
  TextFilterSettings,
  TtsOffsetSpan,
  TtsSegment,
} from '../../types';
import { filterParagraphText } from '../textFilter';
import { splitTextOffsets } from './sentence';

export const MAX_TTS_SEGMENT_CHARS = 1200;

export function originalRangesForFiltered(
  segment: TtsSegment,
  filteredStart: number,
  filteredEnd: number,
): Array<{ start: number; end: number }> {
  const len = segment.text.length;
  const start = Math.max(0, Math.min(len, filteredStart));
  const end = Math.max(0, Math.min(len, filteredEnd));
  if (end <= start) return [];
  if (segment.offsetSpans.length === 0) {
    return [
      {
        start: segment.startOffset + start,
        end: segment.startOffset + end,
      },
    ];
  }
  const ranges: Array<{ start: number; end: number }> = [];
  for (const span of segment.offsetSpans) {
    if (span.originalEnd <= span.originalStart) continue;
    const a = Math.max(start, span.filteredStart);
    const b = Math.min(end, span.filteredEnd);
    if (b <= a) continue;
    const filteredLength = span.filteredEnd - span.filteredStart;
    const originalLength = span.originalEnd - span.originalStart;
    let origA: number;
    let origB: number;
    if (filteredLength === originalLength) {
      origA = span.originalStart + (a - span.filteredStart);
      origB = span.originalStart + (b - span.filteredStart);
    } else {
      origA = span.originalStart;
      origB = span.originalEnd;
    }
    if (origB <= origA) continue;
    const last = ranges[ranges.length - 1];
    if (last && last.end === origA) last.end = origB;
    else ranges.push({ start: origA, end: origB });
  }
  return ranges;
}

function spansForSplit(
  runs: Array<{ filteredStart: number; filteredEnd: number; originalStart: number; originalEnd: number }>,
  splitStart: number,
  splitEnd: number,
): TtsOffsetSpan[] {
  const spans: TtsOffsetSpan[] = [];
  for (const run of runs) {
    if (run.originalEnd <= run.originalStart) continue;
    const a = Math.max(splitStart, run.filteredStart);
    const b = Math.min(splitEnd, run.filteredEnd);
    if (b <= a) continue;
    spans.push({
      filteredStart: a - splitStart,
      filteredEnd: b - splitStart,
      originalStart: run.originalStart,
      originalEnd: run.originalEnd,
    });
  }
  return spans;
}

/**
 * Build narration segments from chapters, respecting the Text Filter output.
 * Segment ids stay deterministic so cache keys and resume positions are stable.
 */
export function buildTtsSegments(
  documentId: string,
  chapters: StoredChapter[],
  textFilter: TextFilterSettings,
): TtsSegment[] {
  const segments: TtsSegment[] = [];
  const orderedChapters = [...chapters].sort((a, b) => a.orderIndex - b.orderIndex);
  for (const chapter of orderedChapters) {
    const paragraphs = [...chapter.paragraphs].sort(
      (a, b) => a.orderIndex - b.orderIndex,
    );
    for (const paragraph of paragraphs) {
      if (paragraph.kind === 'pagePlaceholder') continue;
      const filtered = filterParagraphText(
        paragraph.text,
        paragraph.layout ?? {},
        textFilter,
      );
      if (filtered.text.trim().length === 0) continue;
      const ranges = splitTextOffsets(filtered.text, MAX_TTS_SEGMENT_CHARS);
      for (const range of ranges) {
        const text = filtered.text.slice(range.start, range.end);
        if (text.trim().length === 0) continue;
        const offsetSpans = spansForSplit(filtered.runs, range.start, range.end);
        segments.push({
          id: `${paragraph.id}:${range.start}-${range.end}`,
          documentId,
          paragraphId: paragraph.id,
          chapterId: chapter.id,
          chapterTitle: chapter.title,
          sourcePage: paragraph.sourcePage,
          startOffset: range.start,
          endOffset: range.end,
          text,
          offsetSpans,
        });
      }
    }
  }
  return segments;
}

/**
 * Content-addressed narration cache key.
 * Includes provider, model, voice, speed, pitch, format and the spoken
 * (pronunciation-applied, Text Filter output) text.
 */
export async function ttsCacheKey(input: {
  providerId: string;
  modelId: string;
  voiceId: string | null;
  speed: number;
  pitch: number;
  text: string;
}): Promise<string> {
  const payload = `v1\n${input.providerId}\n${input.modelId}\n${input.voiceId ?? ''}\n${input.speed}\n${input.pitch}\nmp3\n${input.text}`;
  const data = new TextEncoder().encode(payload);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic non-crypto fallback (e.g. insecure LAN contexts).
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const byte of data) {
    h1 = Math.imul(h1 ^ byte, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + byte, 0x85ebca6b) >>> 0;
  }
  return `fallback-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** Build a lookup map from paragraph id to its filter output for previews. */
export function filteredTextByParagraph(
  chapters: StoredChapter[],
  textFilter: TextFilterSettings,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const chapter of chapters) {
    for (const paragraph of chapter.paragraphs) {
      map.set(
        paragraph.id,
        filterParagraphText(paragraph.text, paragraph.layout ?? {}, textFilter)
          .text,
      );
    }
  }
  return map;
}
