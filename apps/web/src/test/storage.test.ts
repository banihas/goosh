import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  Book,
  Bookmark,
  Figure,
  Highlight,
  ReadingPosition,
  StoredChapter,
} from '../types';
import {
  DB_VERSION,
  deleteBookCascade,
  deleteBookmark,
  deleteHighlight,
  getBook,
  getChapters,
  getFigures,
  getPosition,
  getSetting,
  listBookmarks,
  listBooks,
  listHighlights,
  openGooshDb,
  putBook,
  putBookDetails,
  putBookmark,
  putHighlight,
  putPosition,
  resetGooshDb,
  restoreBookSnapshot,
  setSetting,
} from '../lib/storage';

function makeBook(id: string, overrides: Partial<Book> = {}): Book {
  const now = Date.now();
  return {
    id,
    title: `Book ${id}`,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `hash-${id}`,
    pageCount: 4,
    coverDataUrl: null,
    description: 'A local-first test book.',
    tags: ['test'],
    collection: 'Tests',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 1234,
    pdfBytes: new Uint8Array([37, 80, 68, 70]).buffer,
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    ...overrides,
  };
}

function makeChapter(bookId: string, index: number): StoredChapter {
  return {
    id: `${bookId}-c${index}`,
    bookId,
    title: `Chapter ${index}`,
    orderIndex: index,
    startPage: index + 1,
    paragraphs: [
      {
        id: `${bookId}-p${index}`,
        bookId,
        chapterId: `${bookId}-c${index}`,
        orderIndex: index,
        kind: 'body',
        text: `Paragraph ${index}`,
        sourcePage: index + 1,
      },
    ],
  };
}

function makeFigure(bookId: string, index: number): Figure {
  return {
    id: `${bookId}-f${index}`,
    bookId,
    chapterId: `${bookId}-c0`,
    orderIndex: index,
    beforeParagraphId: `${bookId}-p0`,
    sourcePage: 1,
    caption: 'Figure 1: Test',
    dataUrl: 'data:image/jpeg;base64,AAAA',
    width: 100,
    height: 80,
  };
}

function makePosition(
  bookId: string,
  kind: 'reading' | 'listening',
): ReadingPosition {
  return {
    id: `${bookId}:${kind}`,
    bookId,
    kind,
    chapterId: `${bookId}-c0`,
    paragraphId: `${bookId}-p0`,
    pageIndex: 2,
    percent: 42,
    updatedAt: Date.now(),
  };
}

function makeBookmark(bookId: string): Bookmark {
  return {
    id: `${bookId}:bm1`,
    bookId,
    chapterId: `${bookId}-c0`,
    paragraphId: `${bookId}-p0`,
    label: 'Resume here',
    chapterTitle: 'Chapter 0',
    createdAt: Date.now(),
  };
}

function makeHighlight(bookId: string): Highlight {
  return {
    id: `${bookId}:hl1`,
    bookId,
    chapterId: `${bookId}-c0`,
    paragraphId: `${bookId}-p0`,
    start: 0,
    end: 9,
    text: 'Paragraph',
    color: 'amber',
    note: 'A note',
    createdAt: Date.now(),
  };
}

beforeEach(async () => {
  await resetGooshDb();
});

describe('versioned IndexedDB schema', () => {
  it('creates every object store with the current version', async () => {
    const db = await openGooshDb();
    expect(db.version).toBe(DB_VERSION);
    expect(DB_VERSION).toBe(4);
    const stores = [
      'books',
      'chapters',
      'figures',
      'positions',
      'bookmarks',
      'highlights',
      'settings',
      'audioCache',
      'collections',
      'collectionBooks',
      'readingQueue',
      'assessments',
      'assessmentAttempts',
      'studyReviewCards',
      'studyReviewEvents',
    ] as const;
    for (const store of stores) {
      expect(db.objectStoreNames.contains(store)).toBe(true);
    }
  });
});

describe('repositories', () => {
  it('stores and lists books with binary PDF bytes and metadata', async () => {
    const book = makeBook('b1');
    await putBook(book);
    expect((await getBook('b1'))?.title).toBe('Book b1');
    const fetched = await getBook('b1');
    expect(new Uint8Array(fetched!.pdfBytes)).toEqual(
      new Uint8Array([37, 80, 68, 70]),
    );
    await putBook(makeBook('b2', { createdAt: book.createdAt + 10 }));
    const listed = await listBooks();
    expect(listed.map((b) => b.id)).toEqual(['b2', 'b1']);
  });

  it('stores chapters and figures per book in order', async () => {
    const book = makeBook('b1');
    await putBookDetails(
      book,
      [makeChapter('b1', 1), makeChapter('b1', 0)],
      [makeFigure('b1', 1), makeFigure('b1', 0)],
    );
    expect((await getChapters('b1')).map((c) => c.title)).toEqual([
      'Chapter 0',
      'Chapter 1',
    ]);
    expect((await getFigures('b1')).map((f) => f.id)).toEqual([
      'b1-f0',
      'b1-f1',
    ]);
  });

  it('keeps reading and listening positions separate', async () => {
    const reading = makePosition('b1', 'reading');
    const listening = { ...makePosition('b1', 'listening'), pageIndex: 9 };
    await putPosition(reading);
    await putPosition(listening);
    expect((await getPosition('b1', 'reading'))?.pageIndex).toBe(2);
    expect((await getPosition('b1', 'listening'))?.pageIndex).toBe(9);
  });

  it('adds, lists and deletes bookmarks and highlights', async () => {
    const bookmark = makeBookmark('b1');
    const highlight = makeHighlight('b1');
    await putBookmark(bookmark);
    await putHighlight(highlight);
    expect(await listBookmarks('b1')).toHaveLength(1);
    expect((await listHighlights('b1'))[0]).toMatchObject({
      text: 'Paragraph',
      color: 'amber',
      note: 'A note',
    });
    await deleteBookmark(bookmark.id);
    await deleteHighlight(highlight.id);
    expect(await listBookmarks('b1')).toHaveLength(0);
    expect(await listHighlights('b1')).toHaveLength(0);
  });

  it('persists settings as typed values', async () => {
    await setSetting('appSettings', {
      reader: { theme: 'rose-pine-dawn' },
      count: 3,
    });
    expect(await getSetting('appSettings', null)).toEqual({
      reader: { theme: 'rose-pine-dawn' },
      count: 3,
    });
    expect(await getSetting('missing', 'fallback')).toBe('fallback');
  });
});

describe('delete with undo snapshot', () => {
  it('removes a book and every related record, then restores them', async () => {
    const book = makeBook('b1');
    await putBookDetails(book, [makeChapter('b1', 0)], [makeFigure('b1', 0)]);
    await putPosition(makePosition('b1', 'reading'));
    await putPosition(makePosition('b1', 'listening'));
    await putBookmark(makeBookmark('b1'));
    await putHighlight(makeHighlight('b1'));
    await putBook(makeBook('b2'));

    const snapshot = await deleteBookCascade('b1');
    expect(snapshot).not.toBeNull();
    expect(await getBook('b1')).toBeUndefined();
    expect(await getBook('b2')).toBeDefined();
    expect(await getChapters('b1')).toEqual([]);
    expect(await getFigures('b1')).toEqual([]);
    expect(await listBookmarks('b1')).toEqual([]);
    expect(await listHighlights('b1')).toEqual([]);
    expect(await getPosition('b1', 'reading')).toBeNull();
    expect(await getPosition('b1', 'listening')).toBeNull();

    await restoreBookSnapshot(snapshot!);
    expect((await getBook('b1'))?.title).toBe('Book b1');
    expect(await getChapters('b1')).toHaveLength(1);
    expect(await getFigures('b1')).toHaveLength(1);
    expect(await listBookmarks('b1')).toHaveLength(1);
    expect(await listHighlights('b1')).toHaveLength(1);
    expect((await getPosition('b1', 'reading'))?.kind).toBe('reading');
    expect((await getPosition('b1', 'listening'))?.kind).toBe('listening');
  });

  it('returns null when deleting an unknown book', async () => {
    expect(await deleteBookCascade('missing')).toBeNull();
  });
});
