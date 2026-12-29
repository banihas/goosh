// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type Document,
  type Highlight,
  type ReadingPosition,
} from '../types';
import {
  getChapters,
  getDocument,
  getHighlight,
  getPosition,
  listDocuments,
  putDocumentDetails,
  putHighlight,
  putPosition,
  resetGooshDb,
} from '../lib/storage';
import { sha256Hex } from '../lib/hash';
import { localBookIdForHash } from '../lib/sync/repository';
import { hydrateMetadataOnlyDocument } from '../lib/sync/hydration';
import type { SyncGateway } from '../lib/sync/gateway';
import { setSyncGatewayForTests, useAppStore } from '../state/store';
import { ReaderPage } from '../pages/ReaderPage';
import { resetSearchIndexForTests } from '../lib/search/api';
import { clearKnowledgeForTests } from '../lib/knowledge';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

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

function fakeHydrationGateway(
  downloadSource: (bookHash: string) => Promise<ArrayBuffer | null>,
): SyncGateway {
  return { downloadSource } as unknown as SyncGateway;
}

function placeholderDocument(
  id: string,
  contentHash: string,
  overrides: Partial<Document> = {},
): Document {
  return {
    id,
    format: 'text',
    title: 'Synced Harbor Notes',
    author: 'Ada Reader',
    fileName: 'harbor.txt',
    contentHash,
    pageCount: 0,
    coverDataUrl: null,
    description: 'Synced placeholder metadata',
    tags: ['synced'],
    collection: 'Research',
    createdAt: 1000,
    updatedAt: 2000,
    lastOpenedAt: 3000,
    listenedAt: null,
    sizeBytes: 0,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 40,
    progressChapterTitle: 'Chapter One',
    finished: false,
    sample: false,
    hasLocalPdf: false,
    dirty: false,
    deletedAt: null,
    ...overrides,
  };
}

function makeReadingPosition(documentId: string): ReadingPosition {
  return {
    id: `${documentId}:reading`,
    documentId,
    kind: 'reading',
    chapterId: 'c1',
    paragraphId: 'p1',
    pageIndex: 0,
    percent: 40,
    updatedAt: 1500,
    dirty: false,
  };
}

function makeHighlight(documentId: string): Highlight {
  return {
    id: 'hl-synced',
    documentId,
    chapterId: 'c1',
    paragraphId: 'p1',
    start: 0,
    end: 6,
    text: 'harbor',
    color: 'amber',
    note: 'Keep this synced highlight',
    createdAt: 1600,
    updatedAt: 1600,
    deletedAt: null,
    dirty: false,
  };
}

async function seedPlaceholder(): Promise<{
  doc: Document;
  bytes: ArrayBuffer;
}> {
  const bytes = fixtureBytes('sample.txt');
  const hash = await sha256Hex(bytes);
  const id = localBookIdForHash(hash);
  const doc = placeholderDocument(id, hash);
  await putDocumentDetails(doc, [], []);
  await putPosition(makeReadingPosition(id));
  await putHighlight(makeHighlight(id));
  return { doc, bytes };
}

async function wait(ms = 20) {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    window.setTimeout(resolve, ms);
    await promise;
  });
}

async function waitFor<T>(
  check: () => T | null | undefined | false,
  timeout = 4000,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - start > timeout) {
      throw new Error('Timed out waiting for hydration state');
    }
    await wait(15);
  }
}

const initial = useAppStore.getState();

function resetStore(): void {
  useAppStore.setState({
    ...initial,
    documents: [],
    hydrations: {},
    details: null,
    detailsLoading: false,
    settings: { ...DEFAULT_APP_SETTINGS },
    toasts: [],
    narration: { ...initial.narration, documentId: null, started: false },
    selectedDocumentId: null,
    zenMode: false,
  });
}

describe('synced metadata-only book hydration', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mountReader = async (documentId: string) => {
    await useAppStore.getState().refreshDocuments();
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    await act(async () => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: [`/reader/${documentId}`] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/reader/:documentId',
              element: createElement(ReaderPage),
            }),
            createElement(Route, {
              path: '/import',
              element: createElement('div', null, 'Import page'),
            }),
            createElement(Route, {
              path: '/library',
              element: createElement('div', null, 'Library page'),
            }),
          ),
        ),
      );
      await Promise.resolve();
    });
    return container;
  };

  beforeEach(async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })),
    });
    HTMLElement.prototype.scrollIntoView = vi.fn();
    resetSearchIndexForTests();
    await clearKnowledgeForTests();
    await resetGooshDb();
    resetStore();
    setSyncGatewayForTests(null);
  });

  afterEach(async () => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    setSyncGatewayForTests(null);
    resetStore();
    await clearKnowledgeForTests();
    resetSearchIndexForTests();
  });

  it('downloads and extracts a synced text book into the same placeholder document and opens the reader', async () => {
    const { doc, bytes } = await seedPlaceholder();
    setSyncGatewayForTests(
      fakeHydrationGateway(async (hash) => (hash === doc.contentHash ? bytes : null)),
    );

    const view = await mountReader(doc.id);
    await waitFor(() => view.querySelector('.text-reader'));
    await waitFor(() => view.textContent?.includes('The harbor opened before dawn'));

    expect(view.textContent).toContain('The harbor opened before dawn');
    expect(view.textContent).not.toContain('Opening');
    expect(view.textContent).not.toContain('no readable chapters');

    const documents = await listDocuments();
    expect(documents).toHaveLength(1);
    const stored = await getDocument(doc.id);
    expect(stored).toMatchObject({
      id: doc.id,
      format: 'text',
      title: 'Synced Harbor Notes',
      author: 'Ada Reader',
      description: 'Synced placeholder metadata',
      tags: ['synced'],
      collection: 'Research',
      createdAt: 1000,
      progressPercent: 40,
      hasLocalPdf: true,
      dirty: false,
    });
    expect(stored?.pdfBytes.byteLength).toBe(bytes.byteLength);
    expect(stored?.sizeBytes).toBe(bytes.byteLength);
    expect((await getChapters(doc.id)).length).toBeGreaterThan(0);
    expect((await getPosition(doc.id, 'reading'))?.percent).toBe(40);
    expect((await getHighlight('hl-synced'))?.note).toBe(
      'Keep this synced highlight',
    );
    expect(useAppStore.getState().hydrations[doc.id]).toMatchObject({
      status: 'ready',
      error: null,
    });
  });

  it('shows an actionable failure state when the synced source file is missing', async () => {
    const { doc } = await seedPlaceholder();
    setSyncGatewayForTests(fakeHydrationGateway(async () => null));

    const view = await mountReader(doc.id);
    const alert = await waitFor(() => view.querySelector('[role="alert"]'));
    expect(alert.textContent).toContain('No synced source file for this book');
    expect(alert.textContent).toContain('Import the original file');
    expect(alert.textContent).not.toContain('Opening your book');
    expect(alert.textContent).not.toContain('no readable chapters');
    const importLink = Array.from(alert.querySelectorAll('a')).find(
      (link) => link.getAttribute('href') === '/import',
    );
    expect(importLink).toBeTruthy();

    const stored = await getDocument(doc.id);
    expect(stored?.hasLocalPdf).toBe(false);
    expect((await getChapters(doc.id)).length).toBe(0);
    expect(await listDocuments()).toHaveLength(1);
    expect(useAppStore.getState().hydrations[doc.id]).toMatchObject({
      status: 'error',
      error: { code: 'source-missing' },
    });
  });

  it('shows parse failures with retry/import actions and keeps the placeholder intact', async () => {
    const bytes = new TextEncoder().encode('   \n').buffer as ArrayBuffer;
    const hash = await sha256Hex(bytes);
    const id = localBookIdForHash(hash);
    const doc = placeholderDocument(id, hash);
    await putDocumentDetails(doc, [], []);
    setSyncGatewayForTests(fakeHydrationGateway(async () => bytes));

    const view = await mountReader(doc.id);
    const alert = await waitFor(() => view.querySelector('[role="alert"]'));
    expect(alert.textContent).toContain('This text file is empty');
    expect(alert.textContent).toContain('Import the original file');
    expect(
      Array.from(alert.querySelectorAll('a')).some(
        (link) => link.getAttribute('href') === '/import',
      ),
    ).toBe(true);
    expect((await getDocument(doc.id))?.hasLocalPdf).toBe(false);
    expect((await getChapters(doc.id)).length).toBe(0);
  });

  it('attaches an imported original file to the existing metadata-only placeholder', async () => {
    const { doc, bytes } = await seedPlaceholder();
    resetStore();
    await useAppStore.getState().refreshDocuments();
    const file = new File([bytes], 'harbor.txt', { type: 'text/plain' });
    const result = await useAppStore.getState().importFileEntry(file);
    expect(result.error).toBeNull();
    expect(result.documentId).toBe(doc.id);
    expect(await listDocuments()).toHaveLength(1);
    const stored = await getDocument(doc.id);
    expect(stored).toMatchObject({
      id: doc.id,
      title: 'Synced Harbor Notes',
      hasLocalPdf: true,
      format: 'text',
    });
    expect((await getChapters(doc.id)).length).toBeGreaterThan(0);
    expect((await getPosition(doc.id, 'reading'))?.percent).toBe(40);
    expect((await getHighlight('hl-synced'))?.note).toBe(
      'Keep this synced highlight',
    );
  });

  it('rejects oversized source files before extraction and leaves the placeholder untouched', async () => {
    const { doc, bytes } = await seedPlaceholder();
    const result = await hydrateMetadataOnlyDocument(doc.id, {
      downloadSource: async () => bytes,
      maxSourceBytes: 32,
    });
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.error.code).toBe('source-too-large');
      expect(result.error.message).toContain('Import the original file');
    }
    expect((await getDocument(doc.id))?.hasLocalPdf).toBe(false);
    expect((await getChapters(doc.id)).length).toBe(0);
  });
});
