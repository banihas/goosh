import type { StoredChapter, TocEntry } from '../../types';

export interface ResolvedTocChapter {
  chapter: StoredChapter;
  index: number;
  hasPriorChapters: boolean;
}

export type TocChapterTarget = Pick<
  TocEntry,
  'targetChapterId' | 'targetParagraphId'
>;

/**
 * Maps a contents entry to the chapter used for a chapter check. Falls back
 * from the target chapter to the chapter containing the target paragraph, then
 * to the first chapter with readable text.
 */
export function resolveTocStudyChapter(
  entry: TocChapterTarget | null | undefined,
  chapters: StoredChapter[],
): ResolvedTocChapter | null {
  if (!entry || chapters.length === 0) return null;
  let chapter = chapters.find(
    (candidate) => candidate.id === entry.targetChapterId,
  );
  if (!chapter && entry.targetParagraphId) {
    chapter = chapters.find((candidate) =>
      candidate.paragraphs.some(
        (paragraph) => paragraph.id === entry.targetParagraphId,
      ),
    );
  }
  if (!chapter) {
    chapter =
      chapters.find((candidate) =>
        candidate.paragraphs.some(
          (paragraph) =>
            paragraph.kind !== 'pagePlaceholder' &&
            paragraph.text.trim().length > 0,
        ),
      ) ?? chapters[0];
  }
  if (!chapter) return null;
  const index = Math.max(
    0,
    chapters.findIndex((candidate) => candidate.id === chapter.id),
  );
  return { chapter, index, hasPriorChapters: index > 0 };
}
