import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_LIBRARY_PREFS,
  type AppSettings,
  type Document,
  type StoredChapter,
} from '../types';
import {
  getDocument,
  listDocuments,
  getChapters,
  listBookmarks,
   listCollections,
  listHighlights,
  listReadingQueue,
  putDocument,
  putDocumentDetails,
  putBookmark,
  putCollection,
  putHighlight,
  putPosition,
  resetGooshDb,
  saveReadingQueue,
  getPosition,
} from '../lib/storage';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  backupFileName,
  exportBackupJson,
  parseBackupJson,
  restoreBackup,
} from '../lib/backup';

function makeBook(overrides: Partial<Document> = {}): Document {
  return {
    id: 'bk_abc',
    format: 'pdf',
    title: 'Backup Book',
    author: 'Ada Reader',
    fileName: 'backup.pdf',
    contentHash: 'abc123',
    pageCount: 8,
    coverDataUrl: 'data:image/jpeg;base64,AAAA',
    description: 'A book',
    tags: ['essays'],
    collection: 'Research',
    createdAt: Date.UTC(2026, 0, 1),
    updatedAt: Date.UTC(2026, 0, 1),
    lastOpenedAt: Date.UTC(2026, 0, 2),
    listenedAt: null,
    sizeBytes: 2048,
    pdfBytes: new Uint8Array([37, 80, 68, 70, 1, 2, 3]).buffer,
    toc: [],
    progressPercent: 40,
    progressChapterTitle: 'Chapter 1',
    sample: false,
    hasLocalPdf: true,
    dirty: true,
    ...overrides,
  };
}

function makeChapter(documentId: string): StoredChapter {
  return {
    id: 'c1',
    documentId,
    title: 'Chapter 1',
    orderIndex: 0,
    startPage: 1,
    paragraphs: [
      {
        id: 'p1',
        documentId,
        chapterId: 'c1',
        orderIndex: 0,
        kind: 'body',
        text: 'Hello backup world.',
        sourcePage: 1,
      },
    ],
  };
}

beforeEach(async () => {
  await resetGooshDb();
});

describe('backup export and validation', () => {
  it('exports versioned metadata without PDFs, caches or API keys', async () => {
    const book = makeBook();
    await putDocumentDetails(book, [makeChapter(book.id)], []);
    await putPosition({
      id: `${book.id}:reading`,
      documentId: book.id,
      kind: 'reading',
      chapterId: 'c1',
      paragraphId: 'p1',
      pageIndex: 0,
      percent: 40,
      updatedAt: Date.UTC(2026, 0, 3),
      finished: false,
    });
    await putHighlight({
      id: 'hl1',
      documentId: book.id,
      chapterId: 'c1',
      paragraphId: 'p1',
      start: 0,
      end: 5,
      text: 'Hello',
      color: 'amber',
      note: 'A note',
      createdAt: Date.UTC(2026, 0, 4),
    });
    await putBookmark({
      id: 'bm1',
      documentId: book.id,
      chapterId: 'c1',
      paragraphId: 'p1',
      label: 'Hello backup',
      chapterTitle: 'Chapter 1',
      createdAt: Date.UTC(2026, 0, 5),
    });
    await putCollection({
      id: 'col1',
      name: 'Research',
      createdAt: 1,
      updatedAt: 1,
    });
    await saveReadingQueue([{ documentId: book.id, position: 0, addedAt: 10 }]);
    const settings: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      reader: { ...DEFAULT_APP_SETTINGS.reader, theme: 'rose-pine-dawn', fontSize: 21 },
      tts: {
        ...DEFAULT_APP_SETTINGS.tts,
        providerId: 'openrouter',
        speed: 1.25,
      },
    };
    const json = await exportBackupJson(settings, DEFAULT_LIBRARY_PREFS, new Date('2026-01-06T00:00:00Z'));
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed.format).toBe(BACKUP_FORMAT);
    expect(parsed.version).toBe(BACKUP_VERSION);
    expect(parsed.note).toContain('PDF files, caches, and API keys are never included.');
    expect(json).not.toContain('pdfBytes');
    expect(json).not.toContain('apiKey');
    expect(json).not.toContain('data:image/jpeg');
    const data = parsed.data as Record<string, unknown>;
    expect((data.books as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: book.id,
      title: 'Backup Book',
      sourceFileName: 'backup.pdf',
    });
    expect((data.notes as Array<Record<string, unknown>>)[0]).toMatchObject({
      content: 'A note',
      highlightId: 'hl1',
    });
    expect((data.settings as Record<string, string>).ttsJson).toContain('openrouter');
    expect(
      JSON.parse((data.settings as Record<string, string>).readerJson).theme,
    ).toBe('rose-pine-dawn');
    expect(backupFileName(new Date(2026, 0, 2, 3, 4, 5))).toBe(
      'goosh-backup-20260102-030405.json',
    );
    const roundTrip = parseBackupJson(json);
    expect(roundTrip.ok).toBe(true);
    if (roundTrip.ok) {
      expect(roundTrip.backup.data.books[0]).toMatchObject({
        id: book.id,
        title: 'Backup Book',
        addedAt: Date.UTC(2026, 0, 1),
      });
      expect(roundTrip.backup.data.readingPositions[0]).toMatchObject({
        bookId: book.id,
        percent: 0.4,
      });
      expect(roundTrip.backup.data.notes[0]).toMatchObject({
        content: 'A note',
        highlightId: 'hl1',
      });
    }
  });

  it('validates malformed, wrong-version and invalid field backups with clear errors', () => {
    expect(parseBackupJson('not json')).toEqual({
      ok: false,
      errors: ['This file is not valid JSON. Choose a Goosh backup file.'],
    });
    expect(parseBackupJson('[]')).toEqual({
      ok: false,
      errors: ['This file is not a Goosh backup.'],
    });
    expect(parseBackupJson(JSON.stringify({ format: 'other' }))).toEqual({
      ok: false,
      errors: ['This file is not a Goosh backup file.'],
    });
    expect(
      parseBackupJson(JSON.stringify({ format: BACKUP_FORMAT, data: {} })),
    ).toEqual({
      ok: false,
      errors: ['The backup version is missing or invalid.'],
    });
    expect(
      parseBackupJson(
        JSON.stringify({ format: BACKUP_FORMAT, version: 4, data: {} }),
      ),
    ).toEqual({
      ok: false,
      errors: [
        'This backup uses version 4. This version of Goosh supports backup versions 1, 2, 3.',
      ],
    });
    expect(
      parseBackupJson(
        JSON.stringify({ format: BACKUP_FORMAT, version: 1, data: {} }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      parseBackupJson(
        JSON.stringify({ format: BACKUP_FORMAT, version: 2, data: {} }),
      ),
    ).toMatchObject({ ok: true, backup: { data: { reviewCards: [], reviewEvents: [] } } });
    expect(
      parseBackupJson(
        JSON.stringify({ format: BACKUP_FORMAT, version: 3, data: {} }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      parseBackupJson(JSON.stringify({ format: BACKUP_FORMAT, version: 1 })),
    ).toEqual({
      ok: false,
      errors: ['The backup is missing its data section.'],
    });
    const invalidBook = parseBackupJson(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: 1,
        data: {
          books: [
            {
              id: 'b1',
              title: 'Title',
              author: 'Author',
              pageCount: -1,
              sourceFileName: 'a.pdf',
              addedAt: 'not-a-date',
            },
          ],
        },
      }),
    );
    expect(invalidBook.ok).toBe(false);
    if (!invalidBook.ok) {
      expect(invalidBook.errors).toContain('data.books[0].pageCount is out of range.');
      expect(invalidBook.errors).toContain('data.books[0].addedAt is not a valid date.');
    }
    const badHighlight = parseBackupJson(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: 1,
        data: {
          highlights: [
            {
              id: 'h1',
              bookId: 'b1',
              chapterId: 'c1',
              paragraphId: 'p1',
              startOffset: 5,
              endOffset: 2,
              color: 'yellow',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          ],
        },
      }),
    );
    expect(badHighlight.ok).toBe(false);
    if (!badHighlight.ok) {
      expect(badHighlight.errors).toContain('highlights range is invalid.');
    }
  });

  it('strips sensitive keys from settings during validation', () => {
    const result = parseBackupJson(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: 1,
        data: {
          settings: {
            ttsJson: JSON.stringify({
              providerId: 'openrouter',
              apiKey: 'secret',
              token: 'secret2',
              nested: { password: 'secret3', keep: true },
            }),
          },
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const tts = result.backup.data.settings.ttsJson ?? '';
      expect(tts).not.toContain('secret');
      expect(tts).not.toContain('apiKey');
      expect(tts).not.toContain('password');
      expect(tts).toContain('keep');
    }
  });
});

describe('backup restore', () => {
  it('restores metadata-only books, annotations, collections, queue and settings', async () => {
    const exported = (
      await exportBackupJson(
        {
          ...DEFAULT_APP_SETTINGS,
          reader: { ...DEFAULT_APP_SETTINGS.reader, theme: 'rose-pine-dawn' },
        },
        { sort: 'title', filter: 'reading', collectionId: null },
      )
    ).replace('rose-pine-dawn', 'night');
    await resetGooshDb();
    const parsed = parseBackupJson(exported);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // Add fields to verify restore mapping.
    parsed.backup.data.books = [
      {
        id: 'remote-book',
        title: 'Remote Book',
        author: 'Ada Reader',
        pageCount: 8,
        sourceFileName: 'remote.pdf',
        addedAt: Date.UTC(2026, 0, 1),
        lastOpenedAt: null,
        contentHash: 'abc123',
        description: 'Restored',
        tags: ['essays'],
        collection: 'Research',
      },
    ];
    parsed.backup.data.readingPositions = [
      {
        bookId: 'remote-book',
        chapterId: 'c1',
        paragraphId: 'p1',
        charOffset: 0,
        percent: 0.4,
        finished: false,
        updatedAt: Date.UTC(2026, 0, 3),
      },
    ];
    parsed.backup.data.highlights = [
      {
        id: 'hl1',
        bookId: 'remote-book',
        chapterId: 'c1',
        paragraphId: 'p1',
        startOffset: 0,
        endOffset: 5,
        color: 'yellow',
        createdAt: Date.UTC(2026, 0, 4),
        updatedAt: Date.UTC(2026, 0, 4),
        text: 'Hello',
      },
    ];
    parsed.backup.data.notes = [
      {
        id: 'note-hl1',
        bookId: 'remote-book',
        chapterId: 'c1',
        paragraphId: 'p1',
        startOffset: 0,
        endOffset: 5,
        content: 'Restored note',
        createdAt: Date.UTC(2026, 0, 4),
        updatedAt: Date.UTC(2026, 0, 4),
        highlightId: 'hl1',
      },
    ];
    parsed.backup.data.bookmarks = [
      {
        id: 'bm1',
        bookId: 'remote-book',
        chapterId: 'c1',
        paragraphId: 'p1',
        charOffset: 0,
        createdAt: Date.UTC(2026, 0, 5),
        label: 'Saved spot',
        chapterTitle: 'Chapter 1',
      },
    ];
    parsed.backup.data.collections = [
      {
        id: 'col1',
        name: 'Research',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    parsed.backup.data.collectionBooks = [
      { collectionId: 'col1', bookId: 'remote-book', addedAt: 2 },
    ];
    parsed.backup.data.readingQueue = [
      { bookId: 'remote-book', position: 0, addedAt: 3 },
    ];

    const result = await restoreBackup(parsed.backup);
    expect(result.summary).toMatchObject({
      booksAdded: 1,
      readingPositions: 1,
      highlights: 1,
      notes: 1,
      bookmarks: 1,
      collections: 1,
      collectionMemberships: 1,
      queueEntries: 1,
      settingsUpdated: true,
    });
    const books = await listDocuments();
    expect(books).toHaveLength(1);
    expect(books[0]).toMatchObject({
      title: 'Remote Book',
      hasLocalPdf: false,
      dirty: true,
    });
    expect(books[0].pdfBytes.byteLength).toBe(0);
    expect((await getDocument(books[0].id))?.hasLocalPdf).toBe(false);
    expect(await getChapters(books[0].id)).toEqual([]);
    const position = await getPosition(books[0].id, 'reading');
    expect(position).toMatchObject({ chapterId: 'c1', paragraphId: 'p1', percent: 40 });
    const highlights = await listHighlights(books[0].id);
    expect(highlights).toHaveLength(1);
    expect(highlights[0]).toMatchObject({
      id: 'hl1',
      color: 'amber',
      note: 'Restored note',
      start: 0,
      end: 5,
    });
    const bookmarks = await listBookmarks(books[0].id);
    expect(bookmarks[0]).toMatchObject({ label: 'Saved spot', chapterTitle: 'Chapter 1' });
    expect((await listCollections())[0].name).toBe('Research');
    expect((await listReadingQueue())[0].documentId).toBe(books[0].id);
    // Legacy Night in the backup migrates to Rosé Pine while keeping settings.
    expect(result.settings?.reader?.theme).toBe('rose-pine');
    expect(result.libraryPrefs?.sort).toBe('title');
  });

  it('updates matching local books while keeping local PDFs and covers', async () => {
    const local = makeBook({ id: 'bk_abc', title: 'Old title', hasLocalPdf: true });
    await putDocument(local);
    const parsed = parseBackupJson(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: 1,
        data: {
          books: [
            {
              id: 'bk_abc',
              title: 'New title',
              author: 'New author',
              pageCount: 12,
              sourceFileName: 'new.pdf',
              addedAt: '2026-01-01T00:00:00Z',
              lastOpenedAt: null,
              contentHash: 'abc123',
            },
          ],
        },
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const result = await restoreBackup(parsed.backup);
    expect(result.summary.booksUpdated).toBe(1);
    const updated = await getDocument('bk_abc');
    expect(updated).toMatchObject({
      title: 'New title',
      author: 'New author',
      hasLocalPdf: true,
      dirty: true,
    });
    expect(new Uint8Array(updated!.pdfBytes)).toEqual(new Uint8Array([37, 80, 68, 70, 1, 2, 3]));
    expect(updated!.coverDataUrl).toBe(local.coverDataUrl);
  });
});

describe('backup notes and formats', () => {
  it('round-trips markdown notes, formats, and source refs', async () => {
    const pdf = makeBook({ id: 'pdf-1', title: 'Source PDF' });
    await putDocument(pdf);
    const note: Document = {
      ...makeBook({ id: 'note-1' }),
      format: 'markdown',
      title: 'Reading notes',
      author: '',
      fileName: 'reading-notes.md',
      contentHash: '',
      pageCount: 0,
      pdfBytes: new ArrayBuffer(0),
      hasLocalPdf: false,
      content: '# Reading notes\n\n> Quoted passage\n\n— *Source PDF*',
      wordCount: 5,
      tags: ['notes', 'research'],
      sourceRefs: [
        {
          documentId: 'pdf-1',
          chapterId: 'c1',
          paragraphId: 'p1',
          start: 0,
          end: 6,
          page: 2,
        },
      ],
    };
    await putDocument(note);

    const json = await exportBackupJson(DEFAULT_APP_SETTINGS, DEFAULT_LIBRARY_PREFS, new Date('2026-02-01T00:00:00Z'));
    const parsed = parseBackupJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const exportedNote = parsed.backup.data.books.find((item) => item.id === 'note-1');
    expect(exportedNote).toMatchObject({
      format: 'markdown',
      content: note.content,
      tags: ['notes', 'research'],
    });
    expect(exportedNote?.sourceRefs).toEqual([
      {
        documentId: 'pdf-1',
        chapterId: 'c1',
        paragraphId: 'p1',
        start: 0,
        end: 6,
        page: 2,
      },
    ]);
    expect(parsed.backup.data.books.find((item) => item.id === 'pdf-1')?.format).toBe('pdf');

    await resetGooshDb();
    const restored = await restoreBackup(parsed.backup);
    expect(restored.summary.booksAdded).toBe(2);
    const storedNote = await getDocument('note-1');
    expect(storedNote).toMatchObject({
      format: 'markdown',
      title: 'Reading notes',
      content: note.content,
      wordCount: 5,
      tags: ['notes', 'research'],
      sourceRefs: note.sourceRefs,
    });
    expect((await getDocument('pdf-1'))?.format).toBe('pdf');
  });

  it('imports legacy backups without format as pdf documents', async () => {
    const legacy = parseBackupJson(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: 2,
        data: {
          books: [
            {
              id: 'legacy-pdf',
              title: 'Legacy PDF',
              author: 'Ada',
              pageCount: 3,
              sourceFileName: 'legacy.pdf',
              addedAt: '2026-01-01T00:00:00.000Z',
              lastOpenedAt: null,
            },
          ],
        },
      }),
    );
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) return;
    expect(legacy.backup.data.books[0].format).toBeUndefined();
    await restoreBackup(legacy.backup);
    expect(await getDocument('legacy-pdf')).toMatchObject({
      format: 'pdf',
      title: 'Legacy PDF',
      pageCount: 3,
    });
  });
});

describe('backup narration highlight setting', () => {
  it('round-trips the setting and defaults legacy backups to on', async () => {
    const settings: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      reader: {
        ...DEFAULT_APP_SETTINGS.reader,
        showNarrationHighlight: false,
      },
    };
    const json = await exportBackupJson(
      settings,
      DEFAULT_LIBRARY_PREFS,
      new Date('2026-01-06T00:00:00Z'),
    );
    const raw = JSON.parse(json) as {
      data: { settings: { readerJson: string } };
    };
    expect(
      JSON.parse(raw.data.settings.readerJson).showNarrationHighlight,
    ).toBe(false);
    const parsed = parseBackupJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const restored = await restoreBackup(parsed.backup);
    expect(restored.settings?.reader?.showNarrationHighlight).toBe(false);

    const legacy = parseBackupJson(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: 1,
        data: {
          settings: {
            readerJson: JSON.stringify({ theme: 'rose-pine' }),
          },
        },
      }),
    );
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) return;
    const legacyRestored = await restoreBackup(legacy.backup);
    expect(legacyRestored.settings?.reader?.showNarrationHighlight).toBe(true);
  });
});
