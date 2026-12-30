import type { DocumentFormat, StoredChapter, TocEntry } from '../types';

function fallbackChapterToc(chapters: StoredChapter[]): TocEntry[] {
  return chapters.map((chapter, index) => ({
    id: `fallback-${chapter.id}`,
    parentId: null,
    title: chapter.title,
    depth: 0,
    orderIndex: index,
    targetChapterId: chapter.id,
    targetParagraphId: chapter.paragraphs[0]?.id ?? '',
  }));
}

function buildHeadingToc(chapters: StoredChapter[]): TocEntry[] {
  const entries: TocEntry[] = [];
  let order = 0;
  for (const chapter of chapters) {
    const chapterEntry: TocEntry = {
      id: `fallback-${chapter.id}`,
      parentId: null,
      title: chapter.title,
      depth: 0,
      orderIndex: order,
      targetChapterId: chapter.id,
      targetParagraphId: chapter.paragraphs[0]?.id ?? '',
    };
    order += 1;
    entries.push(chapterEntry);
    let matchedChapterHeading = false;
    const chapterTitleKey = chapter.title.trim().toLocaleLowerCase();
    for (const paragraph of chapter.paragraphs) {
      if (paragraph.kind !== 'heading') continue;
      const text = paragraph.text.trim();
      if (!text) continue;
      if (
        !matchedChapterHeading &&
        text.toLocaleLowerCase() === chapterTitleKey
      ) {
        matchedChapterHeading = true;
        chapterEntry.targetParagraphId = paragraph.id;
        continue;
      }
      entries.push({
        id: `fallback-${paragraph.id}`,
        parentId: chapterEntry.id,
        title: text,
        depth: 1,
        orderIndex: order,
        targetChapterId: chapter.id,
        targetParagraphId: paragraph.id,
      });
      order += 1;
    }
  }
  return entries;
}

function hasHeadingParagraphs(chapters: StoredChapter[]): boolean {
  return chapters.some((chapter) =>
    chapter.paragraphs.some(
      (paragraph) => paragraph.kind === 'heading' && paragraph.text.trim().length > 0,
    ),
  );
}

/**
 * Returns the TOC to display for a document. Stored nested TOCs (PDF, EPUB,
 * freshly imported HTML) are used verbatim. Text-format documents whose stored
 * TOC is missing or flat still expose their heading paragraphs as a nested
 * chapter/section tree without mutating stored data.
 */
export function deriveReaderToc(
  stored: TocEntry[],
  chapters: StoredChapter[],
  format: DocumentFormat,
): TocEntry[] {
  if (format === 'pdf' || format === 'epub') {
    return stored.length > 0 ? stored : fallbackChapterToc(chapters);
  }
  const hasNested = stored.some(
    (entry) => entry.parentId !== null || entry.depth > 0,
  );
  if (hasNested) return stored;
  if (!hasHeadingParagraphs(chapters)) {
    return stored.length > 0 ? stored : fallbackChapterToc(chapters);
  }
  return buildHeadingToc(chapters);
}
