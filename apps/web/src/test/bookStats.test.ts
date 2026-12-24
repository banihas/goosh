import { describe, expect, it } from 'vitest';
import type { DocumentDetails, Paragraph, StoredChapter } from '../types';
import {
  bookReadingMinutes,
  chapterProgressPercent,
  chapterReadingMinutes,
  chapterRemainingMinutes,
  chapterSnippet,
  estimateReadingMinutes,
} from '../lib/bookStats';

function paragraph(id: string, text: string, kind: Paragraph['kind'] = 'body'): Paragraph {
  return {
    id,
    documentId: 'bk_test',
    chapterId: 'ch_1',
    orderIndex: 0,
    kind,
    text,
    sourcePage: 1,
  };
}

const chapter: StoredChapter = {
  id: 'ch_1',
  documentId: 'bk_test',
  title: 'Harbor',
  orderIndex: 0,
  startPage: 1,
  paragraphs: [
    paragraph('p_0', 'Harbor', 'heading'),
    paragraph('p_1', 'The harbor opens at dawn while small boats drift toward the outer pier.', 'body'),
    paragraph('p_2', Array.from({ length: 220 }, (_, i) => `word${i}`).join(' '), 'body'),
  ],
};

const details: DocumentDetails = {
  documentId: 'bk_test',
  chapters: [chapter],
  figures: [],
  readingPosition: {
    id: 'pos_1',
    documentId: 'bk_test',
    kind: 'reading',
    chapterId: 'ch_1',
    paragraphId: 'p_1',
    pageIndex: 0,
    percent: 40,
    updatedAt: 1,
  },
  listeningPosition: null,
  bookmarks: [],
  highlights: [],
};

describe('book stats helpers', () => {
  it('estimates reading minutes with a 220 wpm floor of one minute', () => {
    expect(estimateReadingMinutes('')).toBe(0);
    expect(estimateReadingMinutes('quiet harbor')).toBe(1);
    expect(estimateReadingMinutes(Array.from({ length: 440 }, () => 'w').join(' '))).toBe(2);
    expect(chapterReadingMinutes(chapter)).toBeGreaterThanOrEqual(1);
    expect(bookReadingMinutes(details, 'bk_test')).toBeGreaterThanOrEqual(1);
  });

  it('returns null book minutes when details belong to another book', () => {
    expect(bookReadingMinutes(details, 'bk_other')).toBeNull();
    expect(bookReadingMinutes(null, 'bk_test')).toBeNull();
  });

  it('extracts the first prose snippet and ellipsizes long text', () => {
    expect(chapterSnippet(chapter)).toContain('The harbor opens at dawn');
    expect(chapterSnippet(chapter, 24)).toHaveLength(24);
    expect(chapterSnippet(chapter, 24).endsWith('…')).toBe(true);
  });

  it('reports chapter progress and remaining minutes only for the active chapter', () => {
    expect(chapterProgressPercent(chapter, details, 'bk_test')).toBe(67);
    expect(chapterRemainingMinutes(chapter, details, 'bk_test')).toBe(1);
    expect(chapterProgressPercent(chapter, details, 'bk_other')).toBe(0);
    expect(
      chapterRemainingMinutes(chapter, { ...details, readingPosition: null }, 'bk_test'),
    ).toBeNull();
  });
});
