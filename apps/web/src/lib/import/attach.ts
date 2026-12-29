import type { Document, Figure, StoredChapter } from '../../types';

export interface ExtractedDocumentContent {
  book: Document;
  chapters: StoredChapter[];
  figures: Figure[];
}

/**
 * Merges freshly extracted content into a synced metadata-only placeholder,
 * keeping the placeholder id, title, metadata, progress and annotations.
 */
export function attachExtractedToPlaceholder(
  existing: Document,
  parsed: ExtractedDocumentContent,
): ExtractedDocumentContent {
  const remapped = remapExtractedToExisting(parsed, existing);
  return {
    book: {
      ...remapped.book,
      id: existing.id,
      format: existing.format,
      title: existing.title || remapped.book.title,
      author: existing.author || remapped.book.author,
      fileName: existing.fileName || remapped.book.fileName,
      description: existing.description || remapped.book.description,
      coverDataUrl: existing.coverDataUrl ?? remapped.book.coverDataUrl ?? null,
      tags: [...(existing.tags ?? [])],
      collection: existing.collection ?? remapped.book.collection ?? null,
      createdAt: existing.createdAt,
      updatedAt: existing.updatedAt,
      lastOpenedAt: existing.lastOpenedAt,
      listenedAt: existing.listenedAt,
      progressPercent: existing.progressPercent,
      progressChapterTitle: existing.progressChapterTitle,
      finished: existing.finished,
      sample: existing.sample,
      deletedAt: null,
      contentHash: existing.contentHash || remapped.book.contentHash,
      pageCount: remapped.book.pageCount || existing.pageCount,
      wordCount: remapped.book.wordCount ?? existing.wordCount,
      toc: remapped.book.toc,
      language: existing.language ?? remapped.book.language,
      ocrStatus: existing.ocrStatus ?? remapped.book.ocrStatus,
      sourceUrl: existing.sourceUrl ?? remapped.book.sourceUrl,
      hasLocalPdf: true,
      dirty: existing.dirty === true,
    },
    chapters: remapped.chapters,
    figures: remapped.figures,
  };
}

/**
 * Re-keys extracted chapters, paragraphs, figures and toc entries when a file
 * is attached to an existing placeholder document whose id differs from the
 * content-hash id produced by the importer.
 */
export function remapExtractedToExisting(
  extracted: ExtractedDocumentContent,
  existing: Pick<Document, 'id'>,
): ExtractedDocumentContent {
  if (extracted.book.id === existing.id) return extracted;
  const chapterMap = new Map<string, string>();
  const paragraphMap = new Map<string, string>();
  for (const chapter of extracted.chapters) {
    const newChapterId = `${existing.id}-${chapter.id}`;
    chapterMap.set(chapter.id, newChapterId);
    for (const paragraph of chapter.paragraphs) {
      paragraphMap.set(paragraph.id, `${existing.id}-${paragraph.id}`);
    }
  }
  const chapters = extracted.chapters.map((chapter) => ({
    ...chapter,
    id: chapterMap.get(chapter.id) ?? chapter.id,
    documentId: existing.id,
    paragraphs: chapter.paragraphs.map((paragraph) => ({
      ...paragraph,
      id: paragraphMap.get(paragraph.id) ?? paragraph.id,
      documentId: existing.id,
      chapterId: chapterMap.get(chapter.id) ?? paragraph.chapterId,
    })),
  }));
  const figures = extracted.figures.map((figure) => ({
    ...figure,
    id: `${existing.id}-${figure.id}`,
    documentId: existing.id,
    chapterId: chapterMap.get(figure.chapterId) ?? figure.chapterId,
    beforeParagraphId: figure.beforeParagraphId
      ? paragraphMap.get(figure.beforeParagraphId) ?? figure.beforeParagraphId
      : null,
  }));
  return {
    book: {
      ...extracted.book,
      id: existing.id,
      toc: extracted.book.toc.map((entry) => ({
        ...entry,
        id: `${existing.id}-${entry.id}`,
        parentId: entry.parentId ? `${existing.id}-${entry.parentId}` : null,
        targetChapterId: chapterMap.get(entry.targetChapterId) ?? entry.targetChapterId,
        targetParagraphId:
          paragraphMap.get(entry.targetParagraphId) ?? entry.targetParagraphId,
      })),
    },
    chapters,
    figures,
  };
}
