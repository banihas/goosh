import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document, StoredChapter } from '../types';
import {
  addDocumentToCollection,
  DB_NAME,
  deleteDocumentCascade,
  openGooshDb,
  putCollection,
  putDocumentDetails,
  putDocument as storagePutDocument,
  resetGooshDb,
} from '../lib/storage';
import { deriveNoteChapters } from '../lib/notes';

const storageFault = vi.hoisted(() => ({ failOpen: false }));

vi.mock('../lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/storage')>();
  return {
    ...actual,
    openGooshDb: async () => {
      if (storageFault.failOpen) {
        throw new Error('QuotaExceededError: storage is full');
      }
      return actual.openGooshDb();
    },
  };
});
import {
  flushSearchIndex,
  getSearchIndexStatus,
  indexDocument,
  rebuildIndex,
  removeDocument,
  resetSearchIndexForTests,
  searchLibrary,
} from '../lib/search/api';
import {
  buildSearchSnippet,
  parseSearchQuery,
  readerHref,
  tokenizeSearchTextWithOffsets,
  noteHref,
} from '../lib/search/query';

function makeDoc(
  id: string,
  title: string,
  overrides: Partial<Document> = {},
): Document {
  return {
    id,
    format: 'pdf',
    title,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `hash-${id}`,
    pageCount: 2,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 10,
    updatedAt: 20,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: true,
    ...overrides,
  };
}

function makeChapter(
  documentId: string,
  id: string,
  title: string,
  paragraphs: Array<{ id: string; text: string; kind?: 'body' | 'heading' | 'pagePlaceholder' }>,
  orderIndex = 0,
): StoredChapter {
  return {
    id,
    documentId,
    title,
    orderIndex,
    startPage: 1,
    paragraphs: paragraphs.map((paragraph, index) => ({
      id: paragraph.id,
      documentId,
      chapterId: id,
      orderIndex: index,
      kind: paragraph.kind ?? 'body',
      text: paragraph.text,
      sourcePage: 1,
    })),
  };
}

function makeNote(
  id: string,
  title: string,
  content: string,
  overrides: Partial<Document> = {},
): Document {
  return makeDoc(id, title, {
    format: 'markdown',
    author: '',
    fileName: `${id}.md`,
    contentHash: '',
    pageCount: 0,
    pdfBytes: new ArrayBuffer(0),
    hasLocalPdf: false,
    content,
    ...overrides,
  });
}

async function seedLibrary() {
  await putDocumentDetails(
    makeDoc('pdf-1', 'Café Field Guide', {
      tags: ['research', 'ideas'],
      collection: 'Reading Room',
    }),
    [
      makeChapter('pdf-1', 'c1', 'First Chapter', [
        {
          id: 'p1',
          text: 'A quiet reading room with a café menu and café notes.',
        },
        {
          id: 'p2',
          text: 'Cafeteria words and naive résumé examples.',
        },
        {
          id: 'p-placeholder',
          text: 'Page placeholder café',
          kind: 'pagePlaceholder',
        },
      ]),
    ],
    [],
  );
  const note = makeNote(
    'note-1',
    'Research notes',
    '# Research notes\n\nA café note with reading room plans.\n\n## Details\n\nCafeteria and resume notes.',
    { tags: ['ideas'], collection: 'Reading Room' },
  );
  await putDocumentDetails(
    note,
    deriveNoteChapters(note.id, note.content ?? '', note.title),
    [],
  );
  await putDocumentDetails(
    makeDoc('pdf-2', 'Other Book', { tags: ['history'] }),
    [
      makeChapter('pdf-2', 'c2', 'Unrelated', [
        { id: 'p9', text: 'Nothing matches here at all.' },
      ]),
    ],
    [],
  );
}

beforeEach(async () => {
  resetSearchIndexForTests();
  await resetGooshDb();
});

describe('shared query normalization and tokenizer', () => {
  it('parses diacritics, phrases, AND terms, filters and hostile punctuation safely', () => {
    const parsed = parseSearchQuery(
      'Café AND (foo-bar) "Reading Room" tag:Research format:md',
    );
    expect(parsed.hasText).toBe(true);
    expect(parsed.filters.tag).toEqual(['research']);
    expect(parsed.filters.format).toEqual(['markdown']);
    expect(parsed.terms.filter((term) => term.kind === 'term').map((term) => term.tokens[0])).toEqual([
      'cafe',
      'and',
      'foo',
      'bar',
    ]);
    expect(parsed.terms).toContainEqual({
      kind: 'phrase',
      tokens: ['reading', 'room'],
    });
    expect(parseSearchQuery('   ').isIdle).toBe(true);
    const filterOnly = parseSearchQuery('format:markdown tag:ideas');
    expect(filterOnly.hasText).toBe(false);
    expect(filterOnly.isIdle).toBe(false);
    expect(parseSearchQuery('"tag:not-filter"').filters.tag).toEqual([]);
    const operators = parseSearchQuery('OR NOT NEAR * - " ( cafe*');
    expect(operators.hasText).toBe(true);
    expect(operators.normalizedTerms).toContain('cafe');
    expect(parseSearchQuery('***').hasText).toBe(false);
    expect(parseSearchQuery('***').isIdle).toBe(false);
    const explicit = parseSearchQuery('cafe', { collection: '"Reading Room"', format: 'pdf' });
    expect(explicit.filters.collection).toEqual(['reading room']);
    expect(explicit.filters.format).toEqual(['pdf']);
  });

  it('folds diacritics with UTF-16 offsets and builds safe plain-text snippets', () => {
    const text = 'The Café 東京 résumé';
    const tokens = tokenizeSearchTextWithOffsets(text);
    expect(tokens.map((token) => token.value)).toEqual(['the', 'cafe', '東京', 'resume']);
    expect(text.slice(tokens[1].start, tokens[1].end)).toBe('Café');
    expect(text.slice(tokens[3].start, tokens[3].end)).toBe('résumé');

    const long = `${'a '.repeat(50)}Café reading room ${'b '.repeat(60)}`;
    const snippet = buildSearchSnippet(long, [
      { kind: 'phrase', tokens: ['reading', 'room'] },
    ]);
    expect(snippet.snippet).toContain('reading room');
    expect(snippet.snippet.startsWith('…')).toBe(true);
    expect(snippet.matches).toHaveLength(1);
    const marked = snippet.snippet.slice(
      snippet.matches[0].start,
      snippet.matches[0].end,
    );
    expect(marked).toBe('reading room');
    expect(snippet.firstStart).not.toBeNull();
    expect(snippet.firstEnd).not.toBeNull();
    const empty = buildSearchSnippet('hello', [
      { kind: 'term', tokens: ['missing'] },
    ]);
    expect(empty.matches).toEqual([]);
  });

  it('produces reader deep links compatible with chapter/paragraph/start/end and note links', () => {
    const href = readerHref('pdf-1', 'c 1', 'p/1', 4, 9);
    const url = new URL(href, 'https://goosh.local');
    expect(url.pathname).toBe('/reader/pdf-1');
    expect(url.searchParams.get('chapter')).toBe('c 1');
    expect(url.searchParams.get('paragraph')).toBe('p/1');
    expect(url.searchParams.get('start')).toBe('4');
    expect(url.searchParams.get('end')).toBe('9');
    expect(readerHref('pdf-1', null, null)).toBe('/reader/pdf-1');
    expect(noteHref('note-1')).toBe('/note/note-1');
  });
});

describe('web persisted search index', () => {
  it('upgrades a v5 library to v8 with a search index store, knowledge and retrieval tables, keeping existing documents', async () => {
    const v5 = await openDB(DB_NAME, 5, {
      upgrade(db) {
        db.createObjectStore('documents', { keyPath: 'id' });
      },
    });
    await v5.put('documents', makeDoc('v5-doc', 'Preserved v5 Document'));
    v5.close();
    const db = await openGooshDb();
    expect(db.version).toBe(9);
    expect(db.objectStoreNames.contains('searchIndex')).toBe(true);
    expect(db.objectStoreNames.contains('links')).toBe(true);
    expect(db.objectStoreNames.contains('graphEntities')).toBe(true);
    const preserved = await db.get('documents', 'v5-doc');
    expect(preserved?.title).toBe('Preserved v5 Document');
  });

  it('indexes PDFs and Markdown notes with shared query semantics', async () => {
    await seedLibrary();
    await rebuildIndex();
    const status = getSearchIndexStatus();
    expect(status.state).toBe('ready');
    expect(status.indexedDocuments).toBe(3);

    const cafe = await searchLibrary('CAFE');
    expect(cafe.idle).toBe(false);
    expect(cafe.groups.notes).toHaveLength(1);
    expect(cafe.groups.notes[0]).toMatchObject({
      documentId: 'note-1',
      format: 'markdown',
      href: '/note/note-1',
    });
    expect(cafe.groups.notes[0].snippet.toLowerCase()).toContain('caf');
    expect(cafe.groups.notes[0].snippet).not.toContain('<');
    expect(cafe.groups.passages.length).toBeGreaterThanOrEqual(2);
    const p1 = cafe.groups.passages.find((item) => item.paragraphId === 'p1');
    expect(p1).toBeTruthy();
    expect(p1!.snippet).toContain('café');
    expect(p1!.matches.length).toBeGreaterThan(0);
    const marked = p1!.matches
      .map((range) => p1!.snippet.slice(range.start, range.end))
      .join('|')
      .toLowerCase();
    expect(marked).toContain('café');
    expect(p1!.href.startsWith('/reader/pdf-1?')).toBe(true);
    const passageUrl = new URL(p1!.href, 'https://goosh.local');
    expect(passageUrl.pathname).toBe('/reader/pdf-1');
    expect(passageUrl.searchParams.get('chapter')).toBe('c1');
    expect(passageUrl.searchParams.get('paragraph')).toBe('p1');
    expect(Number(passageUrl.searchParams.get('start'))).toBeGreaterThanOrEqual(0);
    expect(Number(passageUrl.searchParams.get('end'))).toBeGreaterThan(
      Number(passageUrl.searchParams.get('start')),
    );
    expect(cafe.items.every((item) => item.paragraphId !== 'p-placeholder')).toBe(true);
    const p1Index = cafe.groups.passages.findIndex((item) => item.paragraphId === 'p1');
    const p2Index = cafe.groups.passages.findIndex((item) => item.paragraphId === 'p2');
    expect(p1Index).toBeGreaterThanOrEqual(0);
    expect(p2Index).toBeGreaterThanOrEqual(0);
    expect(p1Index).toBeLessThan(p2Index);
    expect(cafe.groups.passages[p1Index].score).toBeGreaterThan(
      cafe.groups.passages[p2Index].score,
    );

    // Diacritic-insensitive, prefix matching.
    const resume = await searchLibrary('resume');
    expect(resume.items.some((item) => item.documentId === 'pdf-1')).toBe(true);
    const prefix = await searchLibrary('caf');
    expect(prefix.items.some((item) => item.documentId === 'pdf-1')).toBe(true);
    expect(prefix.items.some((item) => item.documentId === 'note-1')).toBe(true);

    // Phrases and AND semantics.
    const phrase = await searchLibrary('"reading room"');
    expect(phrase.items.some((item) => item.documentId === 'note-1')).toBe(true);
    expect(phrase.items.some((item) => item.documentId === 'pdf-1')).toBe(true);
    const wrongPhrase = await searchLibrary('"room reading"');
    expect(wrongPhrase.items).toEqual([]);
    const both = await searchLibrary('cafe reading');
    expect(both.items.some((item) => item.documentId === 'note-1')).toBe(true);
    expect(both.items.some((item) => item.paragraphId === 'p1')).toBe(true);
    const missing = await searchLibrary('cafe quantum');
    expect(missing.items).toEqual([]);

    // User operators/punctuation never error or act as operators.
    for (const query of [
      'AND',
      'OR',
      'NOT',
      'NEAR',
      '*',
      '-',
      '(',
      '"',
      'cafe*',
      '-cafe',
      '(cafe)',
      'AND OR NOT NEAR * - "',
      'cafe AND quantum',
    ]) {
      const result = await searchLibrary(query);
      expect(result.idle).toBe(false);
    }
    expect((await searchLibrary('cafe AND quantum')).items).toEqual([]);
    expect((await searchLibrary('-cafe')).items.some((item) => item.documentId === 'pdf-1')).toBe(true);
    expect((await searchLibrary('"cafe')).items.some((item) => item.documentId === 'pdf-1')).toBe(true);
    expect((await searchLibrary('***')).items).toEqual([]);
  });

  it('filters by format, tag and collection; empty queries are idle; filters alone list documents', async () => {
    await seedLibrary();
    await rebuildIndex();

    expect((await searchLibrary('   ')).idle).toBe(true);
    const filterOnly = await searchLibrary('format:markdown');
    expect(filterOnly.idle).toBe(false);
    expect(filterOnly.groups.notes.map((item) => item.documentId)).toEqual(['note-1']);
    expect(filterOnly.groups.passages).toEqual([]);

    const tagOnly = await searchLibrary('tag:history');
    expect(tagOnly.groups.documents.map((item) => item.documentId)).toEqual(['pdf-2']);

    const collectionOnly = await searchLibrary('collection:"Reading Room"');
    expect(collectionOnly.items.map((item) => item.documentId).sort()).toEqual([
      'note-1',
      'pdf-1',
    ]);

    const pdfOnly = await searchLibrary('cafe format:pdf');
    expect(pdfOnly.groups.notes).toEqual([]);
    expect(pdfOnly.groups.passages.every((item) => item.format === 'pdf')).toBe(true);

    const explicit = await searchLibrary('cafe', {
      format: 'markdown',
      tag: 'ideas',
      collection: 'Reading Room',
    });
    expect(explicit.groups.notes).toHaveLength(1);
    expect(explicit.groups.passages).toEqual([]);

    const limited = await searchLibrary('cafe', undefined, { limit: 1 });
    expect(limited.total).toBe(1);
    expect(limited.truncated).toBe(true);
  });

  it('persists the index and reloads it without rebuilding', async () => {
    await seedLibrary();
    await rebuildIndex();
    const db = await openGooshDb();
    const stored = (await db.get('searchIndex', 'library')) as {
      version: number;
      miniSearch: unknown;
      documents: unknown[];
    };
    expect(stored.version).toBe(1);
    expect(stored.documents).toHaveLength(3);
    expect(stored.miniSearch).toBeTruthy();

    resetSearchIndexForTests();
    expect(getSearchIndexStatus().state).toBe('idle');
    const result = await searchLibrary('café');
    expect(result.items.length).toBeGreaterThan(0);
    const second = await searchLibrary('reading room');
    expect(second.items.length).toBeGreaterThan(0);
    // Stored record was loaded, not rewritten.
    const after = (await db.get('searchIndex', 'library')) as { builtAt: number };
    const before = stored as unknown as { builtAt: number };
    expect(after.builtAt).toBe(before.builtAt);
  });

  it('rebuilds on version mismatch and on corrupt/missing index records', async () => {
    await seedLibrary();
    await rebuildIndex();
    const db = await openGooshDb();
    const stored = (await db.get('searchIndex', 'library')) as Record<string, unknown>;

    await db.put('searchIndex', { ...stored, version: 999 });
    resetSearchIndexForTests();
    const afterMismatch = await searchLibrary('cafe');
    expect(afterMismatch.items.length).toBeGreaterThan(0);
    const rebuilt = (await db.get('searchIndex', 'library')) as { version: number };
    expect(rebuilt.version).toBe(1);

    await db.put('searchIndex', {
      key: 'library',
      version: 1,
      builtAt: 1,
      miniSearch: { not: 'a minisearch index' },
      documents: [],
    });
    resetSearchIndexForTests();
    const afterCorrupt = await searchLibrary('cafe');
    expect(afterCorrupt.items.length).toBeGreaterThan(0);

    await db.put('searchIndex', { key: 'library', version: 1, miniSearch: 'bad', documents: [] });
    resetSearchIndexForTests();
    const afterMalformed = await searchLibrary('cafe');
    expect(afterMalformed.items.length).toBeGreaterThan(0);

    await db.delete('searchIndex', 'library');
    resetSearchIndexForTests();
    const afterMissing = await searchLibrary('cafe');
    expect(afterMissing.items.length).toBeGreaterThan(0);
  });

  it('reconciles stale or missing documents when loading the persisted index', async () => {
    await seedLibrary();
    await rebuildIndex();
    const db = await openGooshDb();
    await db.delete('searchIndex', 'library');
    await rebuildIndex();
    // Remove a document from storage without updating the search index.
    await deleteDocumentCascade('pdf-2');
    const stale = (await db.get('searchIndex', 'library')) as {
      documents: Array<{ id: string }>;
    };
    expect(stale.documents.some((doc) => doc.id === 'pdf-2')).toBe(true);
    resetSearchIndexForTests();
    const result = await searchLibrary('nothing matches');
    expect(result.items).toEqual([]);
    const reconciled = (await db.get('searchIndex', 'library')) as {
      documents: Array<{ id: string }>;
    };
    expect(reconciled.documents.some((doc) => doc.id === 'pdf-2')).toBe(false);

    // Update a stored document directly (e.g. restored backup or sync) and
    // verify the load-time reconciliation re-indexes changed metadata.
    await storagePutDocument(
      makeDoc('pdf-1', 'Recovered Café Atlas', {
        tags: ['research'],
        collection: 'Reading Room',
        updatedAt: 999,
      }),
    );
    resetSearchIndexForTests();
    const atlas = await searchLibrary('atlas');
    expect(atlas.groups.documents.some((item) => item.documentId === 'pdf-1')).toBe(true);
  });

  it('supports incremental add, edit, delete and collection updates without duplicates', async () => {
    await seedLibrary();
    await rebuildIndex();

    const note2 = makeNote(
      'note-2',
      'Fresh Note',
      '# Fresh Note\n\nA brand new quokka observation.',
      { tags: ['field'] },
    );
    await putDocumentDetails(note2, deriveNoteChapters(note2.id, note2.content ?? '', note2.title), []);
    await indexDocument('note-2');
    const added = await searchLibrary('quokka');
    expect(added.groups.notes.map((item) => item.documentId)).toEqual(['note-2']);

    // Edit replaces indexed text without leaving duplicates.
    const edited = { ...note2, content: '# Fresh Note\n\nReplaced by wombat words.', updatedAt: 50 };
    await putDocumentDetails(edited, deriveNoteChapters(edited.id, edited.content ?? '', edited.title), []);
    await indexDocument('note-2');
    expect((await searchLibrary('quokka')).items).toEqual([]);
    const replaced = await searchLibrary('wombat');
    expect(replaced.groups.notes.filter((item) => item.documentId === 'note-2')).toHaveLength(1);

    // Metadata and collection updates.
    await storagePutDocument({ ...edited, title: 'Edited Atlas', tags: ['updated'], updatedAt: 60 });
    await indexDocument('note-2');
    expect((await searchLibrary('atlas')).groups.notes.some((item) => item.documentId === 'note-2')).toBe(true);
    expect((await searchLibrary('tag:updated')).groups.notes.some((item) => item.documentId === 'note-2')).toBe(true);
    await putCollection({ id: 'col-2', name: 'Research Shelf', createdAt: 1, updatedAt: 1 });
    await addDocumentToCollection('col-2', 'note-2');
    await indexDocument('note-2');
    expect(
      (await searchLibrary('collection:"Research Shelf"')).items.some(
        (item) => item.documentId === 'note-2',
      ),
    ).toBe(true);

    // Delete removes every searchable row.
    await deleteDocumentCascade('note-2');
    await removeDocument('note-2');
    expect((await searchLibrary('wombat')).items).toEqual([]);
    expect((await searchLibrary('collection:"Research Shelf"')).items).toEqual([]);
    expect(getSearchIndexStatus().indexedDocuments).toBe(3);
  });

  it('surfaces storage failures as retryable index status without crashing', async () => {
    await seedLibrary();
    await rebuildIndex();
    storageFault.failOpen = true;
    try {
      const note = makeNote('note-3', 'Quota Note', '# Quota Note\n\nUnique axolotl text.');
      await putDocumentDetails(
        note,
        deriveNoteChapters(note.id, note.content ?? '', note.title),
        [],
      );
      await indexDocument('note-3');
      // Persistence is debounced; the in-memory index updates immediately and
      // the checkpoint surfaces the storage failure without throwing.
      await flushSearchIndex();
      const status = getSearchIndexStatus();
      expect(status.state).toBe('error');
      expect(status.error).toContain('retry');
      // In-memory search still works for the session and never throws.
      const result = await searchLibrary('axolotl');
      expect(result.groups.notes.some((item) => item.documentId === 'note-3')).toBe(true);
    } finally {
      storageFault.failOpen = false;
    }
    await rebuildIndex();
    expect(getSearchIndexStatus().state).toBe('ready');
  });
});

describe('web search benchmark', () => {
  it('answers warm queries under 100 ms on ~1k documents / realistic paragraphs', async () => {
    const filler =
      'The reading room stays quiet while research notes accumulate across chapters and pages.';
    for (let index = 0; index < 1000; index += 1) {
      const docId = `doc-${index}`;
      const chapters: StoredChapter[] = [0, 1].map((chapterIndex) => {
        const chapterId = `${docId}-c${chapterIndex}`;
        return makeChapter(
          docId,
          chapterId,
          `Chapter ${chapterIndex}`,
          [0, 1, 2, 3].map((paragraphIndex) => ({
            id: `${docId}-p${chapterIndex}-${paragraphIndex}`,
            text:
              index % 50 === 0 && paragraphIndex === 0
                ? `Unique benchmark term ${index} café résumé reading room note ${filler}`
                : `Paragraph ${paragraphIndex} of volume ${index}: ${filler} extra token${index}p${paragraphIndex}`,
          })),
          chapterIndex,
        );
      });
      await putDocumentDetails(
        makeDoc(docId, `Knowledge Volume ${index}`, { tags: ['benchmark'] }),
        chapters,
        [],
      );
    }
    await rebuildIndex();
    expect(getSearchIndexStatus().indexedDocuments).toBe(1000);
    await searchLibrary('reading room');
    const queries = [
      '"reading room"',
      'cafe resume',
      'unique benchmark term 500',
      'knowledge volume 42',
      'reading AND room',
      'caf',
    ];
    const started = performance.now();
    const runs = 20;
    for (let index = 0; index < runs; index += 1) {
      const result = await searchLibrary(queries[index % queries.length], undefined, {
        limit: 50,
      });
      expect(result.items.length).toBeGreaterThan(0);
    }
    const averageMs = (performance.now() - started) / runs;
    console.log(`web MiniSearch warm search average: ${averageMs.toFixed(2)} ms`);
    expect(averageMs).toBeLessThan(100);
  }, 30_000);
});
