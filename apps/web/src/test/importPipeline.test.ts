// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS, type Document } from '../types';
import { useAppStore } from '../state/store';
import {
  getChapters,
  getDocument,
  getFigures,
  listDocuments,
  resetGooshDb,
} from '../lib/storage';
import { resetSearchIndexForTests, searchLibrary } from '../lib/search/api';
import {
  buildBackupData,
  exportBackupJson,
  parseBackupJson,
  restoreBackup,
} from '../lib/backup';
import { DEFAULT_LIBRARY_PREFS } from '../types';
import {
  ALL_EXPORT_SECTIONS,
  buildAnnotationExportData,
  buildAnnotationMarkdown,
} from '../lib/annotations';

function ensureArrayBuffer(ctor: { prototype: object } | undefined): void {
  if (!ctor || 'arrayBuffer' in ctor.prototype) return;
  Object.defineProperty(ctor.prototype, 'arrayBuffer', {
    configurable: true,
    value(this: Blob) {
      const { promise, resolve: done, reject } =
        Promise.withResolvers<ArrayBuffer>();
      const reader = new FileReader();
      reader.onload = () => done(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
      return promise;
    },
  });
}
ensureArrayBuffer(typeof Blob === 'undefined' ? undefined : Blob);
ensureArrayBuffer(typeof File === 'undefined' ? undefined : File);

function fixtureBytes(name: string): ArrayBuffer {
  const buffer = readFileSync(resolve(process.cwd(), 'src/test/fixtures', name));
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}

function fixtureFile(name: string, mimeType: string): File {
  return new File([fixtureBytes(name)], name, { type: mimeType });
}

const PNG_BYTES = fixtureBytes('sample.png');
const initial = useAppStore.getState();

function resetStore(): void {
  useAppStore.setState({
    ...initial,
    documents: [],
    details: null,
    detailsLoading: false,
    settings: { ...DEFAULT_APP_SETTINGS },
    libraryPrefs: { ...DEFAULT_LIBRARY_PREFS },
    collections: [],
    collectionDocuments: [],
    queue: [],
    toasts: [],
    selectedDocumentId: null,
    zenMode: false,
    importUi: {
      active: false,
      fileName: '',
      stage: '',
      current: 0,
      total: 0,
      error: null,
      isSample: false,
    },
  });
}

function mockImageFetch() {
  const fakeResponse = {
    ok: true,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-type' ? 'image/png' : null,
    },
    arrayBuffer: async () => PNG_BYTES,
  };
  const mock = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes('photo.png') || url.includes('cover.png')) {
      return fakeResponse as unknown as Response;
    }
    throw new Error('offline');
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

const recognizeImage = async () => 'HELLO HARBOR\n\nSecond line of OCR text.';

beforeEach(async () => {
  mockImageFetch();
  resetSearchIndexForTests();
  await resetGooshDb();
  resetStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('multi-format import pipeline', () => {
  it('imports every new format, stores rows and indexes search immediately', async () => {
    const store = useAppStore.getState();
    const md = await store.importFileEntry(fixtureFile('sample.md', 'text/markdown'));
    expect(md.documentId).toBeTruthy();
    expect(md.format).toBe('markdown');
    expect(md.summary).toMatchObject({ format: 'markdown', chapters: 2 });

    const txt = await store.importFileEntry(fixtureFile('sample.txt', 'text/plain'));
    expect(txt.format).toBe('text');
    const html = await store.importFileEntry(fixtureFile('sample.html', 'text/html'));
    expect(html.format).toBe('html');
    expect(html.summary?.figures).toBe(1);
    const epub = await store.importFileEntry(
      fixtureFile('sample.epub', 'application/epub+zip'),
    );
    expect(epub.format).toBe('epub');
    expect(epub.summary?.figures).toBe(1);
    const docx = await store.importFileEntry(
      fixtureFile(
        'sample.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    );
    expect(docx.format).toBe('docx');
    const image = await store.importFileEntry(fixtureFile('sample.png', 'image/png'), {
      recognizeImage,
    });
    expect(image.format).toBe('image');
    expect(image.summary?.ocr).toBe('text');

    const documents = await listDocuments();
    expect(documents.map((document) => document.format).sort()).toEqual([
      'docx',
      'epub',
      'html',
      'image',
      'markdown',
      'text',
    ]);
    const textDoc = await getDocument(txt.documentId!);
    expect(textDoc?.wordCount).toBeGreaterThan(10);
    expect(textDoc?.pageCount).toBe(0);
    expect(textDoc?.hasLocalPdf).toBe(true);
    const textChapters = await getChapters(txt.documentId!);
    expect(textChapters.length).toBeGreaterThan(0);
    const htmlFigures = await getFigures(html.documentId!);
    expect(htmlFigures).toHaveLength(1);
    expect(htmlFigures[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    const epubDoc = await getDocument(epub.documentId!);
    expect(epubDoc?.title).toBe('Signal & Noise');
    expect(epubDoc?.toc.length).toBeGreaterThan(0);
    const imageDoc = await getDocument(image.documentId!);
    expect(imageDoc?.ocrStatus).toBe('text');
    expect(imageDoc?.coverDataUrl?.startsWith('data:image/png;base64,')).toBe(true);

    // Search finds each imported format and returns the correct route.
    const queries: Array<[string, string, string]> = [
      ['user-initiated', md.documentId!, '/note/'],
      ['breakwater', txt.documentId!, '/reader/'],
      ['lighthouse', html.documentId!, '/reader/'],
      ['ridge', epub.documentId!, '/reader/'],
      ['reflowed', docx.documentId!, '/reader/'],
      ['ocr', image.documentId!, '/reader/'],
    ];
    for (const [query, documentId, hrefPrefix] of queries) {
      const response = await searchLibrary(query);
      const item = response.items.find((result) => result.documentId === documentId);
      expect(item, `expected ${query} to find ${documentId}`).toBeTruthy();
      expect(item?.href.startsWith(hrefPrefix)).toBe(true);
    }
    // Search index survives a reload of the persisted record.
    resetSearchIndexForTests();
    const reloaded = await searchLibrary('unmistakable');
    expect(reloaded.items.some((item) => item.documentId === epub.documentId)).toBe(true);
  });

  it('fails closed for corrupt, encrypted and duplicate files with no leftovers', async () => {
    const store = useAppStore.getState();
    const before = await listDocuments();
    const corrupt = await store.importFileEntry({
      name: 'corrupt.epub',
      size: 30,
      type: 'application/epub+zip',
      slice: () => ({ arrayBuffer: async () => fixtureBytes('corrupt.epub') }),
      arrayBuffer: async () => fixtureBytes('corrupt.epub'),
    } as unknown as File);
    expect(corrupt.documentId).toBeNull();
    expect(corrupt.error?.code).toBe('corrupt');
    expect(await listDocuments()).toHaveLength(before.length);
    const encrypted = await store.importFileEntry(
      fixtureFile('encrypted.epub', 'application/epub+zip'),
    );
    expect(encrypted.documentId).toBeNull();
    expect(encrypted.error?.code).toBe('encrypted');
    expect(await listDocuments()).toHaveLength(before.length);
    const response = await searchLibrary('signal');
    expect(response.items).toHaveLength(0);

    const imported = await store.importFileEntry(fixtureFile('sample.md', 'text/markdown'));
    expect(imported.documentId).toBeTruthy();
    const duplicate = await store.importFileEntry(
      fixtureFile('sample.md', 'text/markdown'),
    );
    expect(duplicate.documentId).toBeNull();
    expect(duplicate.error?.code).toBe('duplicate');
    expect(duplicate.error?.existingDocumentId).toBe(imported.documentId);
    expect(await listDocuments()).toHaveLength(before.length + 1);
  });

  it('cancels an in-flight import without leaving a partial document', async () => {
    const store = useAppStore.getState();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<string>();
    const importing = store.importFileEntry(fixtureFile('sample.png', 'image/png'), {
      recognizeImage: async () => {
        started.resolve();
        return pending.promise;
      },
    });
    await started.promise;
    useAppStore.getState().cancelImport();
    pending.resolve('LATE TEXT');
    const result = await importing;
    expect(result.cancelled).toBe(true);
    expect(result.documentId).toBeNull();
    expect(await listDocuments()).toHaveLength(0);
    expect(await listChaptersSafe()).toHaveLength(0);
  });

  it('reports unsupported and empty inputs clearly', async () => {
    const store = useAppStore.getState();
    const emptyText = new File(['   '], 'empty.txt', { type: 'text/plain' });
    const empty = await store.importFileEntry(emptyText);
    expect(empty.documentId).toBeNull();
    expect(empty.error?.code).toBe('empty');
    const webClip = await store.clipUrl('https://example.com/article');
    expect(webClip.documentId).toBeNull();
    expect(webClip.error?.code).toBe('unsupported');
    expect(webClip.error?.message).toContain('desktop');
  });

  it('exports annotations for new text documents compatibly', async () => {
    const store = useAppStore.getState();
    const txt = await store.importFileEntry(fixtureFile('sample.txt', 'text/plain'));
    expect(txt.documentId).toBeTruthy();
    const details = await store.loadDocumentDetails(txt.documentId!);
    expect(details).toBeTruthy();
    const chapter = details!.chapters[0];
    const paragraph = chapter.paragraphs[0];
    const start = paragraph.text.indexOf('harbor');
    await store.addHighlight({
      documentId: txt.documentId!,
      chapterId: chapter.id,
      paragraphId: paragraph.id,
      start,
      end: start + 6,
      text: 'harbor',
      color: 'amber',
      note: 'Opening image',
    });
    await store.addBookmark({
      documentId: txt.documentId!,
      chapterId: chapter.id,
      paragraphId: paragraph.id,
      label: 'Arrival passage',
      chapterTitle: chapter.title,
    });
    await store.saveReadingPosition({
      id: `${txt.documentId}:reading`,
      documentId: txt.documentId!,
      kind: 'reading',
      chapterId: chapter.id,
      paragraphId: paragraph.id,
      pageIndex: 0,
      percent: 25,
      updatedAt: 1000,
      dirty: true,
    });
    await useAppStore.getState().loadDocumentDetails(txt.documentId!);
    const refreshed = useAppStore.getState().details!;
    const book = (await getDocument(txt.documentId!))!;
    const data = buildAnnotationExportData(book, refreshed, 5000);
    expect(data.highlights).toHaveLength(1);
    expect(data.highlights[0]).toMatchObject({
      chapter: chapter.title,
      text: 'harbor',
      note: 'Opening image',
    });
    expect(data.notes).toHaveLength(1);
    expect(data.bookmarks).toHaveLength(1);
    const markdown = buildAnnotationMarkdown(data, ALL_EXPORT_SECTIONS);
    expect(markdown).toContain('CHAPTER 1: THE HARBOR');
    expect(markdown).toContain('> harbor');
    expect(markdown).toContain('Opening image');
    expect(markdown).toContain('Arrival passage');
  });

  it('round-trips new formats through backup and cascades deletes', async () => {
    const store = useAppStore.getState();
    const md = await store.importFileEntry(fixtureFile('sample.md', 'text/markdown'));
    const txt = await store.importFileEntry(fixtureFile('sample.txt', 'text/plain'));
    const html = await store.importFileEntry(fixtureFile('sample.html', 'text/html'));
    const epub = await store.importFileEntry(
      fixtureFile('sample.epub', 'application/epub+zip'),
    );
    const docx = await store.importFileEntry(
      fixtureFile(
        'sample.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    );
    const image = await store.importFileEntry(fixtureFile('sample.png', 'image/png'), {
      recognizeImage,
    });

    const data = await buildBackupData(DEFAULT_APP_SETTINGS, DEFAULT_LIBRARY_PREFS);
    expect(data.books).toHaveLength(6);
    const epubStored = await getDocument(epub.documentId!);
    expect(epubStored?.pdfBytes.byteLength).toBeGreaterThan(0);
    const epubBackup = data.books.find((book) => book.id === epub.documentId);
    expect(epubBackup?.format).toBe('epub');
    expect(epubBackup?.sourceBase64?.length).toBeGreaterThan(0);
    expect(epubBackup?.chapters?.length).toBe(2);
    expect(epubBackup?.figures?.[0]?.dataUrl.startsWith('data:image/png')).toBe(true);
    expect(epubBackup?.coverDataUrl?.startsWith('data:image/png')).toBe(true);
    const htmlBackup = data.books.find((book) => book.id === html.documentId);
    expect(htmlBackup?.chapters?.length).toBeGreaterThan(0);
    expect(data.books.find((book) => book.id === md.documentId)?.content).toContain(
      '[[Second Brain]]',
    );

    const json = await exportBackupJson(DEFAULT_APP_SETTINGS, DEFAULT_LIBRARY_PREFS);
    const parsed = parseBackupJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const backups = parsed.backup.data.books;
    expect(backups.map((book) => book.format).sort()).toEqual([
      'docx',
      'epub',
      'html',
      'image',
      'markdown',
      'text',
    ]);

    // Simulate restoring into a fresh device.
    resetSearchIndexForTests();
    await resetGooshDb();
    resetStore();
    const restored = await restoreBackup(parsed.backup);
    expect(restored.summary.booksAdded).toBe(6);
    const restoredDocs = await listDocuments();
    expect(restoredDocs).toHaveLength(6);
    const restoredEpub = await getDocument(epub.documentId!);
    expect(restoredEpub?.format).toBe('epub');
    expect(restoredEpub?.coverDataUrl?.startsWith('data:image/png')).toBe(true);
    expect((await getChapters(epub.documentId!)).length).toBe(2);
    expect((await getFigures(epub.documentId!)).length).toBe(1);
    expect((await getChapters(txt.documentId!)).length).toBeGreaterThan(0);
    expect((await getFigures(html.documentId!)).length).toBe(1);
    expect((await getDocument(image.documentId!))?.ocrStatus).toBe('text');
    expect((await getDocument(docx.documentId!))?.title).toBe('Word Document Guide');
    const restoredMd = await getDocument(md.documentId!);
    expect(restoredMd?.content).toContain('[[Second Brain]]');
    expect(restoredMd?.format).toBe('markdown');

    // Deleting a document removes its chapters, figures and search rows.
    resetSearchIndexForTests();
    await useAppStore.getState().refreshDocuments();
    const searchBefore = await searchLibrary('ridge');
    expect(
      searchBefore.items.some((item) => item.documentId === epub.documentId),
    ).toBe(true);
    await useAppStore.getState().deleteDocument(epub.documentId!);
    expect(await getDocument(epub.documentId!)).toBeUndefined();
    expect(await getChapters(epub.documentId!)).toHaveLength(0);
    expect(await getFigures(epub.documentId!)).toHaveLength(0);
    const searchAfter = await searchLibrary('ridge');
    expect(
      searchAfter.items.some((item) => item.documentId === epub.documentId),
    ).toBe(false);
  });
});

async function listChaptersSafe(): Promise<unknown[]> {
  const docs = await listDocuments();
  const chapters: unknown[] = [];
  for (const doc of docs as Document[]) {
    chapters.push(...(await getChapters(doc.id)));
  }
  return chapters;
}
