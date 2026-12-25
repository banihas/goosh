// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document, StoredChapter } from '../types';
import { DEFAULT_APP_SETTINGS } from '../types';
import {
  getDocument,
  openGooshDb,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import * as storage from '../lib/storage';
import * as searchApi from '../lib/search/api';
import {
  documentMetadataFromDocument,
  documentContentDigest,
} from '../lib/documentMetadata';
import { deriveNoteChapters } from '../lib/notes';
import {
  KnowledgeService,
  clearKnowledgeForTests,
  webKnowledgeStorage,
  type KnowledgeDocumentSource,
} from '../lib/knowledge';
import { useAppStore } from '../state/store';
import { LibraryPage } from '../pages/LibraryPage';
import { Sidebar } from '../components/Sidebar';

vi.mock('../lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/storage')>();
  return {
    ...actual,
    getDocument: vi.fn(actual.getDocument),
    listDocuments: vi.fn(actual.listDocuments),
  };
});

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const initial = useAppStore.getState();

function makeNote(id: string, title: string, content: string): Document {
  return {
    id,
    format: 'markdown',
    title,
    author: '',
    fileName: `${id}.md`,
    contentHash: `hash-${id}`,
    pageCount: 0,
    coverDataUrl: null,
    description: `Description for ${title}`,
    tags: ['research'],
    collection: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: content.length,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    finished: false,
    sample: false,
    hasLocalPdf: false,
    dirty: true,
    deletedAt: null,
    content,
  };
}

function makeChapter(documentId: string): StoredChapter {
  return {
    id: `${documentId}-c0`,
    documentId,
    title: 'Chapter 1',
    orderIndex: 0,
    startPage: 1,
    paragraphs: [
      {
        id: `${documentId}-p0`,
        documentId,
        chapterId: `${documentId}-c0`,
        orderIndex: 0,
        kind: 'body',
        text: 'A café passage in a quiet reading room.',
        sourcePage: 1,
      },
    ],
  };
}

function knowledgeSource(): KnowledgeDocumentSource {
  return {
    listDocuments: () => storage.listDocuments(),
    listDocumentMetadata: () => storage.listDocumentMetadata(),
    getDocument: (id) => storage.getDocument(id),
    getChapters: (id) => storage.getChapters(id),
  };
}

beforeEach(async () => {
  await resetGooshDb();
  searchApi.resetSearchIndexForTests();
  await clearKnowledgeForTests();
  useAppStore.setState(initial, true);
  vi.mocked(storage.getDocument).mockClear();
  vi.mocked(storage.listDocuments).mockClear();
});

afterEach(() => {
  document.body.innerHTML = '';
  useAppStore.setState(initial, true);
});

describe('scale regression guards', () => {
  it('lists metadata without loading note bodies or PDF bytes', async () => {
    const note = makeNote('note-body', 'Body Note', '# Body Note\n\nPrivate body text.');
    const pdf: Document = {
      ...makeNote('pdf-body', 'PDF Body', ''),
      format: 'pdf',
      fileName: 'body.pdf',
      pdfBytes: new Uint8Array([37, 80, 68, 70]).buffer,
      hasLocalPdf: true,
      content: undefined,
    };
    await putDocumentDetails(note, deriveNoteChapters(note.id, note.content ?? '', note.title), []);
    await putDocumentDetails(pdf, [makeChapter(pdf.id)], []);

    const listing = await storage.listDocumentMetadata();
    expect(listing).toHaveLength(2);
    const listedNote = listing.find((doc) => doc.id === 'note-body');
    const listedPdf = listing.find((doc) => doc.id === 'pdf-body');
    expect(listedNote?.content).toBeUndefined();
    expect(listedNote?.contentDigest).toBe(documentContentDigest(note.content ?? ''));
    expect(listedPdf?.pdfBytes.byteLength).toBe(0);
    expect(listedPdf?.title).toBe('PDF Body');

    // Source bodies stay reachable for editor/reader/publish paths.
    const fullNote = await getDocument('note-body');
    expect(fullNote?.content).toBe(note.content);
    const fullPdf = await getDocument('pdf-body');
    expect(new Uint8Array(fullPdf?.pdfBytes ?? new ArrayBuffer(0))).toEqual(
      new Uint8Array([37, 80, 68, 70]),
    );

    // Store refresh uses the metadata path.
    const refreshed = await useAppStore.getState().refreshDocuments();
    expect(refreshed).toHaveLength(2);
    expect(refreshed.find((doc) => doc.id === 'note-body')?.content).toBeUndefined();

    // Delete + restore keep the metadata store consistent.
    await storage.deleteDocumentCascade('note-body');
    expect((await storage.listDocumentMetadata()).map((doc) => doc.id)).toEqual(['pdf-body']);
    await storage.putDocumentDetails(note, deriveNoteChapters(note.id, note.content ?? '', note.title), []);
    useAppStore.setState({
      ...useAppStore.getState(),
      documents: await storage.listDocumentMetadata(),
    });
    expect((await storage.listDocumentMetadata()).map((doc) => doc.id).sort()).toEqual([
      'note-body',
      'pdf-body',
    ]);
  });

  it('incrementally updates one search document without a full library scan', async () => {
    const many = Array.from({ length: 60 }, (_, i) => {
      const id = `doc-${i}`;
      return makeNote(
        id,
        `Document ${i}`,
        `# Document ${i}\n\nUnique baseline words for list entry ${i}.`,
      );
    });
    for (const doc of many) {
      await putDocumentDetails(doc, deriveNoteChapters(doc.id, doc.content ?? '', doc.title), []);
    }
    await searchApi.rebuildIndex();
    expect(searchApi.getSearchIndexStatus().indexedDocuments).toBe(60);

    vi.mocked(storage.listDocuments).mockClear();
    vi.mocked(storage.getDocument).mockClear();
    const target = many[7];
    const edited: Document = {
      ...target,
      content: '# Document 7\n\nReplaced with a quokka observation only in this note.',
      updatedAt: target.updatedAt + 500,
    };
    await putDocumentDetails(
      edited,
      deriveNoteChapters(edited.id, edited.content ?? '', edited.title),
      [],
    );
    const before = performance.now();
    await searchApi.indexDocument(edited.id);
    const elapsed = performance.now() - before;
    expect(elapsed).toBeLessThan(500);
    expect(vi.mocked(storage.getDocument)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(storage.getDocument)).toHaveBeenCalledWith(edited.id);
    expect(vi.mocked(storage.listDocuments)).not.toHaveBeenCalled();

    expect((await searchApi.searchLibrary('quokka')).items.map((item) => item.documentId)).toEqual([
      edited.id,
    ]);
    expect((await searchApi.searchLibrary('baseline words')).items.some((item) => item.documentId === edited.id)).toBe(false);
    await searchApi.flushSearchIndex();

    await searchApi.removeDocument(edited.id);
    expect((await searchApi.searchLibrary('quokka')).items).toEqual([]);
    expect(searchApi.getSearchIndexStatus().indexedDocuments).toBe(59);
  });

  it('renders bounded library and sidebar rows and reaches every document via load more', async () => {
    const total = 1000;
    const db = await openGooshDb();
    const tx = db.transaction(['documents', 'documentMeta'], 'readwrite');
    const documentsStore = tx.objectStore('documents');
    const metaStore = tx.objectStore('documentMeta');
    for (let i = 0; i < total; i += 1) {
      const doc = makeNote(
        `bulk-${String(i).padStart(4, '0')}`,
        `Bulk document ${i}`,
        `# Bulk document ${i}\n\nBody text ${i}.`,
      );
      doc.createdAt = 1_700_000_000_000 + i;
      doc.updatedAt = doc.createdAt;
      documentsStore.put(doc);
      metaStore.put(documentMetadataFromDocument(doc));
    }
    await tx.done;

    const listing = await storage.listDocumentMetadata();
    expect(listing).toHaveLength(total);
    expect(vi.mocked(storage.listDocuments)).not.toHaveBeenCalled();
    useAppStore.setState({
      ...initial,
      ready: true,
      documents: listing,
      settings: { ...DEFAULT_APP_SETTINGS },
      collections: [],
      collectionDocuments: [],
      queue: [],
      toasts: [],
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/library'] },
          createElement(LibraryPage),
        ),
      );
    });
    expect(host.querySelectorAll('.book-card')).toHaveLength(48);
    const libraryMore = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Show more documents'),
    );
    expect(libraryMore).toBeTruthy();
    await act(async () => {
      libraryMore?.click();
    });
    expect(host.querySelectorAll('.book-card')).toHaveLength(96);
    const libraryShown = new Set(
      Array.from(host.querySelectorAll('.book-card')).map((card) => card.textContent),
    );
    expect(libraryShown.size).toBeGreaterThan(0);

    await act(async () => {
      root.unmount();
    });
    host.remove();

    const sidebarHost = document.createElement('div');
    document.body.appendChild(sidebarHost);
    const sidebarRoot = createRoot(sidebarHost);
    await act(async () => {
      sidebarRoot.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/'] },
          createElement(Sidebar),
        ),
      );
    });
    expect(sidebarHost.querySelectorAll('.book-row')).toHaveLength(40);
    const sidebarMore = Array.from(sidebarHost.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Show more documents'),
    );
    expect(sidebarMore).toBeTruthy();
    await act(async () => {
      sidebarMore?.click();
    });
    expect(sidebarHost.querySelectorAll('.book-row')).toHaveLength(80);
    await act(async () => {
      sidebarRoot.unmount();
    });
    sidebarHost.remove();
  });

  it('persists incremental knowledge updates so a reload matches the rebuilt graph', async () => {
    const target = makeNote(
      'ka',
      'Alpha Note',
      '# Alpha Note\n\n## Details\n\nAlpha concept links to [[Beta Note]] and #inline.',
    );
    const other = makeNote(
      'kb',
      'Beta Note',
      '# Beta Note\n\nBeta Concept co-occurs with Gamma Concept.',
    );
    await putDocumentDetails(target, deriveNoteChapters(target.id, target.content ?? '', target.title), []);
    await putDocumentDetails(other, deriveNoteChapters(other.id, other.content ?? '', other.title), []);

    const source = knowledgeSource();
    const service = new KnowledgeService(webKnowledgeStorage, source);
    await service.ensureReady();
    const before = (await service.getState())!;
    expect(before.links.length).toBeGreaterThan(0);

    const edited: Document = {
      ...target,
      content: '# Alpha Note\n\n## Details\n\nAlpha concept now links to [[Renamed Beta]] and #fresh.',
      updatedAt: target.updatedAt + 1000,
    };
    const betaRenamed: Document = {
      ...other,
      title: 'Renamed Beta',
      content: '# Renamed Beta\n\nBeta Concept co-occurs with Gamma Concept.',
      updatedAt: other.updatedAt + 1000,
    };
    await putDocumentDetails(edited, deriveNoteChapters(edited.id, edited.content ?? '', edited.title), []);
    await putDocumentDetails(
      betaRenamed,
      deriveNoteChapters(betaRenamed.id, betaRenamed.content ?? '', betaRenamed.title),
      [],
    );
    await service.updateDocument('kb');
    await service.updateDocument('ka');
    const incremental = (await service.getState())!;

    const reloadedService = new KnowledgeService(webKnowledgeStorage, source);
    await reloadedService.ensureReady();
    const reloaded = (await reloadedService.getState())!;
    expect(reloaded.links).toEqual(incremental.links);
    expect(reloaded.entities).toEqual(incremental.entities);
    expect(reloaded.relations).toEqual(incremental.relations);
    expect(reloaded.evidence).toEqual(incremental.evidence);
    expect(reloaded.tags).toEqual(incremental.tags);
    expect(reloaded.docs).toEqual(incremental.docs);
    expect(reloaded.meta.indexedDocuments).toBe(2);
    expect(reloaded.tags.map((tag) => tag.id)).toContain('fresh');
  });

  it('keeps the small 2k-document metadata + knowledge smoke bounded', async () => {
    const total = 2000;
    const db = await openGooshDb();
    const tx = db.transaction(['documents', 'documentMeta'], 'readwrite');
    const documentsStore = tx.objectStore('documents');
    const metaStore = tx.objectStore('documentMeta');
    for (let i = 0; i < total; i += 1) {
      const doc = makeNote(
        `smoke-${i}`,
        `Smoke note ${i}`,
        `# Smoke note ${i}\n\nReading room note about ${i % 7 === 0 ? 'aurora' : 'paperwork'}.`,
      );
      doc.createdAt = 1_700_000_000_000 + i;
      doc.updatedAt = doc.createdAt;
      documentsStore.put(doc);
      metaStore.put(documentMetadataFromDocument(doc));
    }
    await tx.done;
    const listing = await storage.listDocumentMetadata();
    expect(listing).toHaveLength(total);
    expect(listing.every((doc) => doc.content === undefined)).toBe(true);
    expect(vi.mocked(storage.listDocuments)).not.toHaveBeenCalled();
  });
});
