import { describe, expect, it } from 'vitest';
import type { DocumentDetails, Paragraph, StoredChapter } from '../types';
import {
  formatNarrationContentProgress,
  narrationContentProgress,
} from '../lib/tts/progress';

function paragraph(chapterId: string, id: string): Paragraph {
  return {
    id,
    documentId: 'b1',
    chapterId,
    orderIndex: 0,
    kind: 'body',
    text: 'Text.',
    sourcePage: 1,
  };
}

function chapter(
  id: string,
  orderIndex: number,
  paragraphIds: string[],
): StoredChapter {
  return {
    id,
    documentId: 'b1',
    title: `Chapter ${orderIndex + 1}`,
    orderIndex,
    startPage: orderIndex + 1,
    paragraphs: paragraphIds.map((paragraphId, index) => ({
      ...paragraph(id, paragraphId),
      orderIndex: index,
    })),
  };
}

const details: DocumentDetails = {
  documentId: 'b1',
  chapters: [
    chapter('c1', 0, ['c1p1', 'c1p2']),
    chapter('c2', 1, ['c2p1', 'c2p2']),
  ],
  figures: [],
  readingPosition: null,
  listeningPosition: null,
  bookmarks: [],
  highlights: [],
};

describe('narration content progress', () => {
  it('uses the whole-book sentence timeline and rounds to a whole percent', () => {
    const progress = narrationContentProgress({
      sentenceIndex: 57,
      sentenceCount: 100,
      documentId: 'b1',
      chapterId: 'c2',
      paragraphId: 'c2p1',
    });
    expect(progress).toEqual({ percent: 58, scope: 'book' });
    expect(formatNarrationContentProgress(progress!)).toBe('58% of book');
  });

  it('clamps out-of-range timeline values to 0–100%', () => {
    expect(
      narrationContentProgress({
        sentenceIndex: 500,
        sentenceCount: 100,
        documentId: 'b1',
      }),
    ).toEqual({ percent: 100, scope: 'book' });
    expect(
      narrationContentProgress({
        sentenceIndex: -5,
        sentenceCount: 100,
        documentId: 'b1',
      }),
    ).toEqual({ percent: 1, scope: 'book' });
  });

  it('falls back to whole-book paragraph position from loaded details', () => {
    expect(
      narrationContentProgress(
        {
          sentenceIndex: 0,
          sentenceCount: 0,
          documentId: 'b1',
          chapterId: 'c2',
          paragraphId: 'c2p1',
        },
        { details },
      ),
    ).toEqual({ percent: 75, scope: 'book' });
  });

  it('falls back to stored reading progress for the playing book', () => {
    expect(
      narrationContentProgress(
        {
          sentenceIndex: 0,
          sentenceCount: 0,
          documentId: 'b1',
          chapterId: null,
          paragraphId: null,
        },
        { book: { id: 'b1', progressPercent: 42 }, details: null },
      ),
    ).toEqual({ percent: 42, scope: 'book' });
  });

  it('uses a chapter percentage only when no whole-book position is available', () => {
    const chapterOnlyDetails: DocumentDetails = {
      ...details,
      readingPosition: {
        id: 'pos-c2',
        documentId: 'b1',
        kind: 'reading',
        chapterId: 'c2',
        paragraphId: 'c2p2',
        pageIndex: 1,
        percent: 0,
        updatedAt: 1,
      },
    };
    expect(
      narrationContentProgress(
        {
          sentenceIndex: 0,
          sentenceCount: 0,
          documentId: 'b1',
          chapterId: 'c2',
          paragraphId: null,
        },
        { details: chapterOnlyDetails },
      ),
    ).toEqual({ percent: 100, scope: 'chapter' });
  });

  it('returns null when no book or position data exists', () => {
    expect(
      narrationContentProgress({
        sentenceIndex: 0,
        sentenceCount: 0,
        documentId: null,
      }),
    ).toBeNull();
  });
});
