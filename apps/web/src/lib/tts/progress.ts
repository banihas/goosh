import type { Document, DocumentDetails } from '../../types';
import { chapterProgressPercent } from '../bookStats';

export type NarrationProgressScope = 'book' | 'chapter';

export interface NarrationContentProgress {
  percent: number;
  scope: NarrationProgressScope;
}

export interface NarrationProgressSource {
  sentenceIndex: number;
  sentenceCount: number;
  unitIndex?: number;
  unitCount?: number;
  documentId?: string | null;
  chapterId?: string | null;
  paragraphId?: string | null;
}

export function clampContentPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function timelinePercent(index: number, total: number): number {
  const safeTotal = Math.max(1, total);
  const safeIndex = Math.min(Math.max(index, 0), safeTotal - 1);
  return clampContentPercent(((safeIndex + 1) / safeTotal) * 100);
}

function bookParagraphPercent(
  details: DocumentDetails,
  chapterId: string | null | undefined,
  paragraphId: string | null | undefined,
): number | null {
  if (!chapterId || !paragraphId) return null;
  let total = 0;
  let current = -1;
  for (const chapter of details.chapters) {
    for (const paragraph of chapter.paragraphs) {
      if (chapter.id === chapterId && paragraph.id === paragraphId) {
        current = total;
      }
      total += 1;
    }
  }
  if (total <= 0 || current < 0) return null;
  return clampContentPercent(((current + 1) / total) * 100);
}

/**
 * Content progress for the narration transport. The engine timeline spans
 * every chapter in the loaded book, so sentenceIndex/sentenceCount is a
 * whole-book position that updates as sentences and chapters advance.
 * Loaded chapter details and stored reading progress provide whole-book
 * fallbacks; a chapter-only percentage is used only when no whole-book
 * position is available.
 */
export function narrationContentProgress(
  narration: NarrationProgressSource,
  options: {
    book?: Pick<Document, 'id' | 'progressPercent'> | null;
    details?: DocumentDetails | null;
  } = {},
): NarrationContentProgress | null {
  if (narration.sentenceCount > 0) {
    return {
      percent: timelinePercent(narration.sentenceIndex, narration.sentenceCount),
      scope: 'book',
    };
  }
  if (narration.unitCount !== undefined && narration.unitCount > 0) {
    return {
      percent: timelinePercent(narration.unitIndex ?? 0, narration.unitCount),
      scope: 'book',
    };
  }

  const details =
    options.details && options.details.documentId === narration.documentId
      ? options.details
      : null;
  if (details) {
    const paragraphPercent = bookParagraphPercent(
      details,
      narration.chapterId,
      narration.paragraphId,
    );
    if (paragraphPercent !== null) {
      return { percent: paragraphPercent, scope: 'book' };
    }
  }

  if (narration.documentId) {
    const storedPercent =
      options.book && options.book.id === narration.documentId
        ? options.book.progressPercent
        : details?.readingPosition?.percent ?? 0;
    if (Number.isFinite(storedPercent) && storedPercent > 0) {
      return { percent: clampContentPercent(storedPercent), scope: 'book' };
    }
  }

  if (details && narration.chapterId) {
    const chapter = details.chapters.find(
      (item) => item.id === narration.chapterId,
    );
    if (chapter) {
      const chapterPercent = chapterProgressPercent(
        chapter,
        details,
        details.documentId,
      );
      if (chapterPercent > 0) {
        return { percent: chapterPercent, scope: 'chapter' };
      }
    }
  }

  return narration.documentId ? { percent: 0, scope: 'book' } : null;
}

export function formatNarrationContentProgress(
  progress: NarrationContentProgress,
): string {
  return `${progress.percent}% of ${progress.scope}`;
}
