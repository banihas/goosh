import type { DocumentDetails, StoredChapter } from '../types';

/** Average silent-reading pace used for shape-of-the-book time estimates. */
export const WORDS_PER_MINUTE = 220;

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function estimateReadingMinutes(text: string): number {
  const words = countWords(text);
  if (words === 0) return 0;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

function chapterWords(chapter: StoredChapter): number {
  let total = 0;
  for (const paragraph of chapter.paragraphs) {
    total += countWords(paragraph.text);
  }
  return total;
}

export function chapterReadingMinutes(chapter: StoredChapter): number {
  const words = chapterWords(chapter);
  if (words === 0) return 1;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

export function bookReadingMinutes(
  details: DocumentDetails | null,
  documentId: string,
): number | null {
  if (!details || details.documentId !== documentId || details.chapters.length === 0) {
    return null;
  }
  const words = details.chapters.reduce(
    (sum, chapter) => sum + chapterWords(chapter),
    0,
  );
  if (words === 0) return null;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

/** First readable prose paragraph of a chapter, collapsed to one snippet. */
export function chapterSnippet(
  chapter: StoredChapter,
  maxLength = 220,
): string {
  const preferred =
    chapter.paragraphs.find(
      (paragraph) =>
        (paragraph.kind === 'body' ||
          paragraph.kind === 'quote' ||
          paragraph.kind === 'listItem') &&
        paragraph.text.trim().length > 0,
    ) ?? chapter.paragraphs.find((paragraph) => paragraph.text.trim().length > 0);
  const text = (preferred?.text ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Reading progress within one chapter, when the saved position sits inside it. */
export function chapterProgressPercent(
  chapter: StoredChapter,
  details: DocumentDetails | null,
  documentId: string,
): number {
  if (!details || details.documentId !== documentId) return 0;
  const position = details.readingPosition;
  if (!position || position.chapterId !== chapter.id) return 0;
  const index = chapter.paragraphs.findIndex(
    (paragraph) => paragraph.id === position.paragraphId,
  );
  if (index < 0) return 0;
  const total = Math.max(1, chapter.paragraphs.length);
  return Math.min(100, Math.round(((index + 1) / total) * 100));
}

/** Remaining reading time for the active chapter, or null when not inside it. */
export function chapterRemainingMinutes(
  chapter: StoredChapter,
  details: DocumentDetails | null,
  documentId: string,
): number | null {
  if (!details || details.documentId !== documentId) return null;
  const position = details.readingPosition;
  if (!position || position.chapterId !== chapter.id) return null;
  const index = chapter.paragraphs.findIndex(
    (paragraph) => paragraph.id === position.paragraphId,
  );
  if (index < 0) return null;
  let words = 0;
  for (let i = index + 1; i < chapter.paragraphs.length; i += 1) {
    words += countWords(chapter.paragraphs[i].text);
  }
  if (words === 0) return 0;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}
