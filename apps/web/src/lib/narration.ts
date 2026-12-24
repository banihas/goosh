import type {
  NarrationUnit,
  ParagraphLayout,
  StoredChapter,
  TextFilterSettings,
} from '../types';
import { filterParagraphText, originalRange } from './textFilter';

const SENTENCE_PATTERN = /[^.!?\n]+(?:[.!?]+["'\u201D\u2019)\]]*|(?=\n)|$)/g;

/**
 * Splits filtered paragraph text into sentence units that keep their mapping
 * back to the original paragraph offsets so highlighting and bookmarks stay
 * aligned with the displayed text. Paragraphs excluded by Text Filter toggles
 * are omitted from narration and highlighting.
 */
export function buildNarrationUnits(
  documentId: string,
  chapters: StoredChapter[],
  settings: TextFilterSettings,
): NarrationUnit[] {
  const units: NarrationUnit[] = [];
  for (const chapter of chapters) {
    for (const paragraph of chapter.paragraphs) {
      if (paragraph.kind === 'pagePlaceholder') continue;
      const layout = paragraph.layout ?? {};
      const filtered = filterParagraphText(paragraph.text, layout, settings);
      if (filtered.text.trim().length === 0) continue;
      SENTENCE_PATTERN.lastIndex = 0;
      for (const match of filtered.text.matchAll(SENTENCE_PATTERN)) {
        const raw = match[0];
        if (raw.trim().length === 0) continue;
        const filteredStart = match.index ?? 0;
        let lead = 0;
        while (lead < raw.length && /\s/.test(raw[lead])) lead++;
        let trail = 0;
        while (trail < raw.length - lead && /\s/.test(raw[raw.length - 1 - trail])) {
          trail++;
        }
        const speakText = raw.slice(lead, raw.length - trail);
        if (speakText.length === 0) continue;
        const fStart = filteredStart + lead;
        const fEnd = filteredStart + raw.length - trail;
        const mapped = originalRange(filtered, fStart, fEnd);
        const originalStart = mapped ? mapped.start : 0;
        const originalEnd = mapped
          ? Math.max(mapped.end, mapped.start + 1)
          : paragraph.text.length;
        units.push({
          index: units.length,
          documentId,
          chapterId: chapter.id,
          chapterTitle: chapter.title,
          paragraphId: paragraph.id,
          speakText,
          displayText: speakText,
          originalStart: Math.min(originalStart, Math.max(0, paragraph.text.length - 1)),
          originalEnd: Math.min(
            Math.max(originalEnd, originalStart + 1),
            paragraph.text.length,
          ),
        });
      }
    }
  }
  return units;
}

/** Sentence ranges for a single paragraph (used by the reader highlight and
 * the Text Filter preview). */
export function sentenceRangesForParagraph(
  text: string,
  settings: TextFilterSettings,
  layout: ParagraphLayout,
): Array<{ start: number; end: number; filtered: string }> {
  const filtered = filterParagraphText(text, layout, settings);
  if (filtered.text.trim().length === 0) return [];
  const result: Array<{ start: number; end: number; filtered: string }> = [];
  SENTENCE_PATTERN.lastIndex = 0;
  for (const match of filtered.text.matchAll(SENTENCE_PATTERN)) {
    const raw = match[0];
    if (raw.trim().length === 0) continue;
    const filteredStart = match.index ?? 0;
    const mapped = originalRange(
      filtered,
      filteredStart,
      filteredStart + raw.length,
    );
    if (!mapped) continue;
    result.push({
      start: mapped.start,
      end: mapped.end,
      filtered: raw.trim(),
    });
  }
  return result;
}
