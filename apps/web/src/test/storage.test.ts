import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  Document,
  Bookmark,
  Figure,
  Highlight,
  ReadingPosition,
  StoredChapter,
} from '../types';
import {
  DB_VERSION,
  deleteDocumentCascade,
  deleteBookmark,
  deleteHighlight,
  getDocument,
  getChapters,
  getFigures,
  getPosition,
  getSetting,
  listBookmarks,
  listDocuments,
  listHighlights,
  openGooshDb,
  putDocument,
  putDocumentDetails,
  putBookmark,
  putHighlight,
  putPosition,
  resetGooshDb,
  restoreDocumentSnapshot,
  setSetting,
 } from '../lib/storage';
import { deriveNoteChapters } from '../lib/notes';

function makeBook(id: string, overrides: Partial<Document> = {}): Document {
  const now = Date.now();
  return {
    id,
    format: 'pdf',
    title: `Document ${id}`,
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

function makeChapter(documentId: string, index: number): StoredChapter {
  return {
    id: `${documentId}-c${index}`,
    documentId,
    title: `Chapter ${index}`,
    orderIndex: index,
    startPage: index + 1,
    paragraphs: [
      {
        id: `${documentId}-p${index}`,
        documentId,
        chapterId: `${documentId}-c${index}`,
        orderIndex: index,
        kind: 'body',
        text: `Paragraph ${index}`,
        sourcePage: index + 1,
      },
    ],
  };
}

function makeFigure(documentId: string, index: number): Figure {
  return {
    id: `${documentId}-f${index}`,
    documentId,
    chapterId: `${documentId}-c0`,
    orderIndex: index,
    beforeParagraphId: `${documentId}-p0`,
    sourcePage: 1,
    caption: 'Figure 1: Test',
    dataUrl: 'data:image/jpeg;base64,AAAA',
    width: 100,
    height: 80,
  };
}

function makePosition(
  documentId: string,
  kind: 'reading' | 'listening',
): ReadingPosition {
  return {
    id: `${documentId}:${kind}`,
    documentId,
    kind,
    chapterId: `${documentId}-c0`,
    paragraphId: `${documentId}-p0`,
    pageIndex: 2,
    percent: 42,
    updatedAt: Date.now(),
  };
}

function makeBookmark(documentId: string): Bookmark {
  return {
    id: `${documentId}:bm1`,
    documentId,
    chapterId: `${documentId}-c0`,
    paragraphId: `${documentId}-p0`,
    label: 'Resume here',
    chapterTitle: 'Chapter 0',
    createdAt: Date.now(),
  };
}

function makeHighlight(documentId: string): Highlight {
  return {
    id: `${documentId}:hl1`,
    documentId,
    chapterId: `${documentId}-c0`,
    paragraphId: `${documentId}-p0`,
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
    expect(DB_VERSION).toBe(9);
    const stores = [
      'documents',
      'documentMeta',
      'chapters',
      'figures',
      'positions',
      'bookmarks',
      'highlights',
      'settings',
      'audioCache',
      'collections',
      'collectionDocuments',
      'readingQueue',
      'assessments',
      'assessmentAttempts',
      'studyReviewCards',
      'studyReviewEvents',
      'searchIndex',
      'links',
      'graphEntities',
      'graphRelations',
      'graphEvidence',
      'graphTags',
      'graphDocs',
      'graphMeta',
    ] as const;
    for (const store of stores) {
      expect(db.objectStoreNames.contains(store)).toBe(true);
    }
  });
});

describe('repositories', () => {
  it('stores and lists documents with binary PDF bytes and metadata', async () => {
    const book = makeBook('b1');
    await putDocument(book);
    expect((await getDocument('b1'))?.title).toBe('Document b1');
    const fetched = await getDocument('b1');
    expect(new Uint8Array(fetched!.pdfBytes)).toEqual(
      new Uint8Array([37, 80, 68, 70]),
    );
    await putDocument(makeBook('b2', { createdAt: book.createdAt + 10 }));
    const listed = await listDocuments();
    expect(listed.map((b) => b.id)).toEqual(['b2', 'b1']);
  });

  it('stores chapters and figures per book in order', async () => {
    const book = makeBook('b1');
    await putDocumentDetails(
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
    await putDocumentDetails(book, [makeChapter('b1', 0)], [makeFigure('b1', 0)]);
    await putPosition(makePosition('b1', 'reading'));
    await putPosition(makePosition('b1', 'listening'));
    await putBookmark(makeBookmark('b1'));
    await putHighlight(makeHighlight('b1'));
    await putDocument(makeBook('b2'));

    const snapshot = await deleteDocumentCascade('b1');
    expect(snapshot).not.toBeNull();
    expect(await getDocument('b1')).toBeUndefined();
    expect(await getDocument('b2')).toBeDefined();
    expect(await getChapters('b1')).toEqual([]);
    expect(await getFigures('b1')).toEqual([]);
    expect(await listBookmarks('b1')).toEqual([]);
    expect(await listHighlights('b1')).toEqual([]);
    expect(await getPosition('b1', 'reading')).toBeNull();
    expect(await getPosition('b1', 'listening')).toBeNull();

    await restoreDocumentSnapshot(snapshot!);
    expect((await getDocument('b1'))?.title).toBe('Document b1');
    expect(await getChapters('b1')).toHaveLength(1);
    expect(await getFigures('b1')).toHaveLength(1);
    expect(await listBookmarks('b1')).toHaveLength(1);
    expect(await listHighlights('b1')).toHaveLength(1);
    expect((await getPosition('b1', 'reading'))?.kind).toBe('reading');
    expect((await getPosition('b1', 'listening'))?.kind).toBe('listening');
  });

  it('returns null when deleting an unknown book', async () => {
    expect(await deleteDocumentCascade('missing')).toBeNull();
  });
});

describe('markdown notes', () => {
  it('persists note documents, content, tags, and derived chapters', async () => {
    const now = Date.UTC(2026, 0, 10);
    const note: Document = {
      ...makeBook('note-1'),
      format: 'markdown',
      title: 'Research notes',
      author: '',
      fileName: 'research-notes.md',
      contentHash: '',
      pageCount: 0,
      pdfBytes: new ArrayBuffer(0),
      hasLocalPdf: false,
      content: '# Research notes\n\nA paragraph with **bold** text. ^para-1\n\n## Details\n\nDetail paragraph.',
      wordCount: 6,
      tags: ['research', 'ideas'],
      createdAt: now,
      updatedAt: now,
    };
    await putDocumentDetails(
      note,
      deriveNoteChapters(note.id, note.content ?? '', note.title),
      [],
    );
    const stored = await getDocument(note.id);
    expect(stored).toMatchObject({
      id: 'note-1',
      format: 'markdown',
      title: 'Research notes',
      content: note.content,
      wordCount: 6,
      tags: ['research', 'ideas'],
    });
    expect((await listDocuments()).map((item) => item.id)).toContain('note-1');
    const chapters = await getChapters(note.id);
    expect(chapters).toHaveLength(2);
    expect(chapters[0].title).toBe('Research notes');
    expect(chapters[0].paragraphs[0]).toMatchObject({
      blockId: 'para-1',
      documentId: 'note-1',
      kind: 'body',
    });
    expect(chapters[0].paragraphs[0].text).toBe('A paragraph with **bold** text.');

    const updated: Document = {
      ...stored!,
      content: '# Research notes\n\nUpdated body.',
      wordCount: 5,
      tags: ['updated'],
      updatedAt: now + 1000,
    };
    await putDocumentDetails(
      updated,
      deriveNoteChapters(updated.id, updated.content ?? '', updated.title),
      [],
    );
    expect(await getDocument(note.id)).toMatchObject({
      content: '# Research notes\n\nUpdated body.',
      tags: ['updated'],
    });
    expect(await getChapters(note.id)).toHaveLength(1);
    expect((await getChapters(note.id))[0].paragraphs[0].text).toBe('Updated body.');

    const snapshot = await deleteDocumentCascade(note.id);
    expect(snapshot?.document.content).toBe('# Research notes\n\nUpdated body.');
    await restoreDocumentSnapshot(snapshot!);
    expect((await getDocument(note.id))?.format).toBe('markdown');
    expect((await getChapters(note.id))[0].paragraphs[0].text).toBe('Updated body.');
  });
});
