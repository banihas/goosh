// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document, StoredChapter } from '../types';
import { useAppStore } from '../state/store';
import {
  addDocumentToCollection,
  getSetting,
  putCollection,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import { deriveNoteChapters } from '../lib/notes';
import { rebuildIndex, resetSearchIndexForTests } from '../lib/search/api';
import {
  clearKnowledgeForTests,
  ensureGraphReady,
} from '../lib/knowledge';
import {
  RetrievalIndexService,
} from '../lib/retrieval/service';
import {
  RetrievalModelManager,
  createDeterministicEmbedder,
  type Embedder,
  type ModelManagerLike,
  type ModelManagerSnapshot,
} from '../lib/retrieval/model';
import {
  createMemoryRetrievalStorage,
  type MemoryRetrievalStorage,
} from '../lib/retrieval/storage';
import { EMBEDDING_MODEL_SPEC } from '../lib/retrieval/modelSpec';
import {
  removeAnswerApiKey,
  ANSWER_SETTINGS_KEY,
} from '../lib/retrieval/answer';
import { setRetrievalServiceForTests } from '../lib/retrieval/api';
import { RetrievePage } from '../pages/RetrievePage';
import { SearchPage } from '../pages/SearchPage';
import { Sidebar } from '../components/Sidebar';
import { CommandPalette } from '../components/CommandPalette';
import { makeRetrievalDoc, makeRetrievalChapter } from './retrievalFixtures';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function LocationProbe() {
  const location = useLocation();
  return createElement(
    'div',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  );
}

function setNativeValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

function yieldTurn(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  // Zero-delay event-loop turn: lets timers scheduled by app code (search
  // index loading yields via setTimeout(0)) and IndexedDB callbacks run.
  setTimeout(resolve, 0);
  return promise;
}

async function flushMicrotasks(rounds = 14): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
    await yieldTurn();
  }
}

async function settled(action: () => void | Promise<void>): Promise<void> {
  await act(async () => {
    await action();
  });
  await act(async () => {
    await flushMicrotasks();
  });
}

const PDF_DOC: Document = makeRetrievalDoc('pdf-1', {
  title: 'Café Field Guide',
  format: 'pdf',
  tags: ['research'],
  aliases: ['CFG'],
  description: 'A guide to the reading room.',
});

const PDF_CHAPTERS: StoredChapter[] = [
  makeRetrievalChapter(
    'pdf-1',
    'c1',
    [
      {
        id: 'p1',
        text: 'A quiet reading room with a café menu and retrieval notes.',
        page: 1,
      },
      {
        id: 'p2',
        text: 'Cafeteria words and resume examples.',
        page: 2,
      },
    ],
    'Field Notes',
  ),
];

const NOTE_DOC: Document = makeRetrievalDoc('note-1', {
  format: 'markdown',
  title: 'Reading notes',
  fileName: 'note-1.md',
  contentHash: '',
  pageCount: 0,
  hasLocalPdf: false,
  tags: ['ideas'],
  collection: 'Reading Room',
  content: '# Reading notes\n\nA café note about the reading room.',
});

const INDEX_NOTE: Document = makeRetrievalDoc('index-1', {
  format: 'markdown',
  title: 'Index',
  fileName: 'index-1.md',
  contentHash: '',
  pageCount: 0,
  hasLocalPdf: false,
  tags: [],
  content: '# Index\n\nSee [[CFG]].',
});

class FakeModelManager implements ModelManagerLike {
  snapshot: ModelManagerSnapshot;
  embedder: Embedder | null = null;
  listeners = new Set<() => void>();
  enableCalls = 0;
  cancelCalls = 0;
  removeCalls = 0;
  enableHandler:
    | ((manager: FakeModelManager) => Promise<Embedder | null>)
    | null = null;
  private pendingResolve: ((value: Embedder | null) => void) | null = null;

  constructor() {
    this.snapshot = {
      state: 'disabled',
      cached: false,
      loadedBytes: 0,
      totalBytes: EMBEDDING_MODEL_SPEC.sizeBytes,
      progress: 0,
      device: null,
      error: null,
      modelId: EMBEDDING_MODEL_SPEC.id,
      modelVersion: EMBEDDING_MODEL_SPEC.version,
      dim: EMBEDDING_MODEL_SPEC.dim,
    };
  }

  getSnapshot(): ModelManagerSnapshot {
    return { ...this.snapshot };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  set(patch: Partial<ModelManagerSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  async detectCached(): Promise<boolean> {
    return this.snapshot.cached;
  }

  enable(): Promise<Embedder | null> {
    this.enableCalls += 1;
    if (this.enableHandler) return this.enableHandler(this);
    return Promise.resolve(null);
  }

  cancel(): void {
    this.cancelCalls += 1;
    this.snapshot = {
      ...this.snapshot,
      state: 'disabled',
      progress: 0,
      loadedBytes: 0,
      error: null,
      device: null,
    };
    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    resolve?.(null);
    for (const listener of [...this.listeners]) listener();
  }

  async removeModel(): Promise<void> {
    this.removeCalls += 1;
    this.embedder = null;
    this.snapshot = {
      ...this.snapshot,
      state: 'disabled',
      cached: false,
      progress: 0,
      loadedBytes: 0,
      error: null,
      device: null,
    };
    for (const listener of [...this.listeners]) listener();
  }

  getEmbedder(): Embedder | null {
    return this.snapshot.state === 'enabled' ? this.embedder : null;
  }

  reportEmbedError(message: string): void {
    this.embedder = null;
    this.snapshot = { ...this.snapshot, state: 'error', error: message };
    for (const listener of [...this.listeners]) listener();
  }

  holdEnable(): Promise<Embedder | null> {
    const { promise, resolve } = Promise.withResolvers<Embedder | null>();
    this.pendingResolve = resolve;
    return promise;
  }
}

function fakeCache() {
  let cached = false;
  return {
    hasCompleteModelCache: async () => cached,
    clearModelCache: async () => {
      cached = false;
    },
    setCached(value: boolean) {
      cached = value;
    },
  };
}

async function seedLibrary(): Promise<void> {
  await putDocumentDetails(PDF_DOC, PDF_CHAPTERS, []);
  await putDocumentDetails(
    NOTE_DOC,
    deriveNoteChapters(NOTE_DOC.id, NOTE_DOC.content ?? '', NOTE_DOC.title),
    [],
  );
  await putDocumentDetails(
    INDEX_NOTE,
    deriveNoteChapters(INDEX_NOTE.id, INDEX_NOTE.content ?? '', INDEX_NOTE.title),
    [],
  );
  await putCollection({
    id: 'col-reading',
    name: 'Reading Room',
    createdAt: 1,
    updatedAt: 1,
  });
  await addDocumentToCollection('col-reading', 'pdf-1');
  await addDocumentToCollection('col-reading', 'note-1');
  await rebuildIndex();
  await ensureGraphReady();
  useAppStore.setState({
    ...useAppStore.getState(),
    documents: [PDF_DOC, NOTE_DOC, INDEX_NOTE],
    collections: [
      { id: 'col-reading', name: 'Reading Room', createdAt: 1, updatedAt: 1 },
    ],
  });
}

function createEnabledService(): {
  service: RetrievalIndexService;
  storage: MemoryRetrievalStorage;
} {
  const storage = createMemoryRetrievalStorage();
  const manager = new RetrievalModelManager({
    cache: fakeCache(),
    staticEmbedder: createDeterministicEmbedder({
      dim: EMBEDDING_MODEL_SPEC.dim,
    }),
  });
  const service = new RetrievalIndexService({ storage, modelManager: manager });
  setRetrievalServiceForTests(service);
  return { service, storage };
}

function createManagedService(manager: ModelManagerLike): {
  service: RetrievalIndexService;
  storage: MemoryRetrievalStorage;
} {
  const storage = createMemoryRetrievalStorage();
  const service = new RetrievalIndexService({ storage, modelManager: manager });
  setRetrievalServiceForTests(service);
  return { service, storage };
}

describe('RetrievePage', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const renderPage = () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/retrieve'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/retrieve',
              element: createElement(RetrievePage),
            }),
            createElement(Route, {
              path: '/note/:documentId',
              element: createElement(LocationProbe),
            }),
            createElement(Route, {
              path: '/reader/:documentId',
              element: createElement(LocationProbe),
            }),
            createElement(Route, {
              path: '/',
              element: createElement(LocationProbe),
            }),
          ),
        ),
      );
    });
  };

  const runQuery = async (query: string) => {
    const input = container.querySelector<HTMLInputElement>('#retrieve-query-input');
    expect(input).toBeTruthy();
    await act(async () => {
      setNativeValue(input!, query);
    });
    const form = container.querySelector<HTMLFormElement>('.retrieve-form');
    expect(form).toBeTruthy();
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await flushMicrotasks();
    });
  };

  beforeEach(async () => {
    resetSearchIndexForTests();
    await clearKnowledgeForTests();
    await resetGooshDb();
    await removeAnswerApiKey();
    window.localStorage.clear();
    await seedLibrary();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollTo = vi.fn();
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    });
  });

  afterEach(async () => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    setRetrievalServiceForTests(null);
    setRetrievalServiceForTests(null);
    await removeAnswerApiKey();
    await clearKnowledgeForTests();
    resetSearchIndexForTests();
    await resetGooshDb();
    vi.unstubAllGlobals();
  });

  it('shows opt-in consent, download progress with cancel, error retry, then enables and removes the model', async () => {
    const manager = new FakeModelManager();
    const { service, storage } = createManagedService(manager);
    await service.ensureReady();
    await service.flush();
    renderPage();

    expect(container.textContent).toContain('Semantic off');
    expect(container.textContent).toContain('all-MiniLM-L6-v2 (quantized)');
    expect(container.textContent).toContain('23 MB');
    expect(container.textContent).toContain('once from Hugging Face');
    expect(container.textContent).toContain('never uploaded');
    expect(container.textContent).toContain('Using lexical + graph only — semantic retrieval is off.');
    const enableButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.retrieve-semantic-consent button'),
    ).find((button) => button.textContent?.includes('Enable semantic retrieval'));
    expect(enableButton).toBeTruthy();
    expect(manager.enableCalls).toBe(0);

    // Download progress + cancel.
    manager.enableHandler = (self) => {
      self.set({
        state: 'downloading',
        progress: 0.42,
        loadedBytes: 9_900_000,
        totalBytes: EMBEDDING_MODEL_SPEC.sizeBytes,
      });
      return self.holdEnable();
    };
    await settled(() => enableButton!.click());
    expect(manager.enableCalls).toBe(1);
    expect(container.textContent).toContain(
      'Downloading all-MiniLM-L6-v2 (quantized) — 42%',
    );
    const progress = container.querySelector<HTMLElement>('.retrieve-progress');
    expect(progress?.getAttribute('role')).toBe('progressbar');
    expect(progress?.getAttribute('aria-valuenow')).toBe('42');
    expect(
      container.querySelector('.retrieve-capability[data-capability="semantic"]')
        ?.textContent,
    ).toContain('Semantic downloading 42%');
    const cancelButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.retrieve-semantic-progress button'),
    ).find((button) => button.textContent?.includes('Cancel download'));
    expect(cancelButton).toBeTruthy();
    await settled(() => cancelButton!.click());
    expect(manager.cancelCalls).toBe(1);
    expect(container.textContent).toContain('Enable semantic retrieval');
    expect(container.textContent).toContain('Semantic off');

    // Error + retry.
    manager.enableHandler = async (self) => {
      self.set({ state: 'error', error: 'Could not download model weights.' });
      return null;
    };
    await settled(() =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
        .find((button) => button.textContent?.includes('Enable semantic retrieval'))!
        .click(),
    );
    const errorAlert = container.querySelector('.retrieve-semantic-error');
    expect(errorAlert?.getAttribute('role')).toBe('alert');
    expect(errorAlert?.textContent).toContain('Could not download model weights.');
    expect(container.textContent).toContain(
      'Using lexical + graph only — semantic retrieval is unavailable.',
    );
    const retryButton = Array.from(
      errorAlert!.querySelectorAll<HTMLButtonElement>('button'),
    ).find((button) => button.textContent?.trim() === 'Retry');
    expect(retryButton).toBeTruthy();
    const callsBeforeRetry = manager.enableCalls;
    await settled(() => retryButton!.click());
    expect(manager.enableCalls).toBe(callsBeforeRetry + 1);

    // Successful enable + local indexing, then Remove model clears vectors.
    manager.enableHandler = async (self) => {
      self.embedder = createDeterministicEmbedder({
        dim: EMBEDDING_MODEL_SPEC.dim,
      });
      self.set({
        state: 'enabled',
        cached: true,
        progress: 1,
        loadedBytes: EMBEDDING_MODEL_SPEC.sizeBytes,
        totalBytes: EMBEDDING_MODEL_SPEC.sizeBytes,
        device: 'wasm',
        error: null,
      });
      return self.embedder;
    };
    await act(async () => {
      Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
        .find((button) => button.textContent?.trim() === 'Retry')!
        .click();
      await flushMicrotasks();
      await service.flush();
      await flushMicrotasks();
    });
    expect(container.textContent).toContain('Semantic on');
    expect(container.textContent).not.toContain('Using lexical + graph only');
    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>('button')).some(
        (button) => button.textContent?.trim() === 'Rebuild index',
      ),
    ).toBe(true);
    expect(storage.peek().vectors.length).toBeGreaterThan(0);
    const removeButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button'),
    ).find((button) => button.textContent?.trim() === 'Remove model');
    expect(removeButton).toBeTruthy();
    await act(async () => {
      removeButton!.click();
      await flushMicrotasks();
    });
    expect(manager.removeCalls).toBe(1);
    expect(storage.peek().vectors).toEqual([]);
    expect(container.textContent).toContain('Semantic off');
    expect(container.textContent).toContain('Using lexical + graph only — semantic retrieval is off.');
  });

  it('renders ranked passages with signals, related entities, notes, graph paths, filters, and empty states', async () => {
    const { service } = createEnabledService();
    await service.ensureReady();
    await service.flush();
    renderPage();

    expect(container.textContent).toContain('Retrieve across everything you’ve stored');
    expect(container.querySelector('.retrieve-capability[data-capability="semantic"]')?.textContent).toContain('Semantic on');
    expect(container.querySelector('.retrieve-capability[data-capability="graph"]')?.textContent).toContain('Graph on');

    await runQuery('research café');
    expect(container.querySelector('.retrieve-count')?.textContent).toContain('passage');
    expect(container.querySelector('.retrieve-count')?.textContent).toContain('characters of context');
    const cards = Array.from(container.querySelectorAll<HTMLElement>('.retrieve-card'));
    expect(cards.length).toBeGreaterThan(0);
    const firstCard = cards[0];
    const titleLink = firstCard.querySelector<HTMLAnchorElement>('.retrieve-card-title');
    expect(titleLink?.getAttribute('href')).toMatch(/^\/(reader|note)\//);
    expect(firstCard.querySelector('.format-badge')?.textContent).toBeTruthy();
    expect(firstCard.querySelector('.retrieve-card-context')?.textContent).toContain('Field Notes');
    expect(firstCard.querySelector('.retrieve-card-snippet mark')).toBeTruthy();
    expect(firstCard.querySelectorAll('.retrieve-signal').length).toBeGreaterThan(0);
    expect(container.querySelector('.retrieve-signal-lexical')).toBeTruthy();
    expect(container.querySelector('.retrieve-signal-vector')).toBeTruthy();
    expect(container.querySelector('.retrieve-signal-graph')).toBeTruthy();

    // No raw HTML survives into cards or snippets.
    expect(container.innerHTML).not.toContain('<script');
    expect(container.innerHTML).not.toContain('dangerouslySetInnerHTML');

    // Deep link: PDF passage opens the reader at chapter/paragraph.
    const pdfCard = cards.find((card) =>
      card.querySelector<HTMLAnchorElement>('.retrieve-card-title')?.getAttribute('href')?.startsWith('/reader/pdf-1'),
    );
    expect(pdfCard).toBeTruthy();
    const pdfHref = pdfCard!.querySelector<HTMLAnchorElement>('.retrieve-open')!.getAttribute('href')!;
    const pdfUrl = new URL(pdfHref, 'https://goosh.local');
    expect(pdfUrl.searchParams.get('chapter')).toBe('c1');
    expect(pdfUrl.searchParams.get('paragraph')).toBe('p1');
    expect(pdfCard!.querySelector('.retrieve-card-snippet mark')?.textContent?.toLowerCase()).toContain(
      'caf',
    );

    // Related entities and notes.
    const relatedHeadings = Array.from(
      container.querySelectorAll<HTMLElement>('.retrieve-related h2'),
    ).map((heading) => heading.textContent);
    expect(relatedHeadings).toContain('Related entities');
    expect(relatedHeadings).toContain('Related notes & documents');
    const entityChips = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.retrieve-entity-chip'),
    );
    expect(entityChips.length).toBeGreaterThan(0);
    const relatedNoteLink = container.querySelector<HTMLAnchorElement>(
      '.retrieve-note-link[href="/note/index-1"]',
    );
    expect(relatedNoteLink).toBeTruthy();
    expect(relatedNoteLink?.textContent).toContain('Index');
    expect(relatedNoteLink?.textContent).toContain('wikilink');

    // Graph paths expand on click and link evidence anchors.
    const pathToggle = container.querySelector<HTMLButtonElement>('.retrieve-path-toggle');
    expect(pathToggle).toBeTruthy();
    expect(pathToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.retrieve-path-steps')).toBeNull();
    await settled(() => pathToggle!.click());
    expect(pathToggle?.getAttribute('aria-expanded')).toBe('true');
    const steps = container.querySelector('.retrieve-path-steps');
    expect(steps?.textContent).toContain('has tag');
    const evidenceLink = steps?.querySelector<HTMLAnchorElement>('.retrieve-evidence-link');
    expect(evidenceLink?.getAttribute('href')).toMatch(/^\/(reader|note)\//);

    // Clicking an entity runs a new retrieval for that entity name.
    const entityName = entityChips[0].querySelector('.retrieve-entity-name')?.textContent ?? '';
    await settled(() => entityChips[0].click());
    expect(
      container.querySelector<HTMLInputElement>('#retrieve-query-input')?.value,
    ).toBe(entityName);

    // Filters narrow results and can be cleared.
    await runQuery('research café');
    const formatSelect = container.querySelector<HTMLSelectElement>('#retrieve-filter-format')!;
    await settled(() => setNativeValue(formatSelect, 'markdown'));
    expect(
      Array.from(container.querySelectorAll<HTMLAnchorElement>('.retrieve-card-title')).every(
        (link) => link.getAttribute('href')?.startsWith('/note/'),
      ),
    ).toBe(true);
    expect(container.querySelector('.retrieve-results')?.textContent).not.toContain(
      'Field Notes',
    );
    const clearFilters = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button'),
    ).find((button) => button.textContent?.includes('Clear filters'));
    expect(clearFilters).toBeTruthy();
    await settled(() => clearFilters!.click());
    expect(container.querySelector<HTMLSelectElement>('#retrieve-filter-format')?.value).toBe('');

    // No results state (format filter excludes every seeded document).
    await settled(() =>
      setNativeValue(
        container.querySelector<HTMLSelectElement>('#retrieve-filter-format')!,
        'image',
      ),
    );
    await runQuery('zzzz truly unmatched query');
    expect(container.textContent).toContain('No passages matched');

    // Clear query returns to idle guidance.
    const clearQuery = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear retrieval query"]',
    );
    expect(clearQuery).toBeTruthy();
    await settled(() => clearQuery!.click());
    expect(container.textContent).toContain('Retrieve across everything you’ve stored');
  });

  it('keeps answers off by default, configures an endpoint, and generates cited answers only on click', async () => {
    const { service } = createEnabledService();
    await service.ensureReady();
    await service.flush();
    renderPage();

    await runQuery('research café');
    const answerSection = container.querySelector('.retrieve-answer')!;
    expect(answerSection.textContent).toContain('Answer generation is off');
    expect(
      Array.from(answerSection.querySelectorAll('button')).some(
        (button) => button.textContent?.includes('Generate answer'),
      ),
    ).toBe(false);
    const setupButton = Array.from(answerSection.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Set up answer generation'),
    );
    expect(setupButton).toBeTruthy();
    await settled(() => setupButton!.click());

    const dialog = container.querySelector('dialog[open]');
    expect(dialog).toBeTruthy();
    expect(dialog?.textContent).toContain('Stored encrypted on this device only');
    const baseUrlInput = container.querySelector<HTMLInputElement>('#retrieve-answer-base-url')!;
    const modelInput = container.querySelector<HTMLInputElement>('#retrieve-answer-model')!;
    const keyInput = container.querySelector<HTMLInputElement>('#retrieve-answer-key')!;
    await settled(() => setNativeValue(baseUrlInput, 'http://localhost:11434/v1'));
    await settled(() => setNativeValue(modelInput, 'llama3.2'));
    await settled(() => setNativeValue(keyInput, 'sk-ui-secret-key'));
    const saveButton = Array.from(
      dialog!.querySelectorAll<HTMLButtonElement>('button'),
    ).find((button) => button.textContent?.includes('Save answer settings'));
    expect(saveButton).toBeTruthy();
    await act(async () => {
      saveButton!.click();
      await flushMicrotasks(40);
    });
    expect(dialog!.textContent).toContain('Answer settings saved');
    const storedSettings = JSON.stringify(await getSetting<unknown>(ANSWER_SETTINGS_KEY, null));
    expect(storedSettings).toContain('localhost:11434');
    expect(storedSettings).not.toContain('sk-ui-secret-key');
    expect(window.localStorage.getItem('goosh.retrieve.answer.apiKey')).not.toContain(
      'sk-ui-secret-key',
    );
    const closeButton = dialog!.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]');
    await settled(() => closeButton!.click());

    // Disclosure + generate button appear only after configuring.
    expect(answerSection.textContent).toContain('Sends your question and the top');
    expect(answerSection.textContent).toContain('localhost:11434');
    expect(answerSection.textContent).toContain('llama3.2');
    expect(answerSection.textContent).toContain('Nothing is sent until you click Generate answer');
    expect(container.querySelector('.retrieve-capability[data-capability="answers"]')?.textContent).toContain(
      'Answers configured',
    );

    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      void url;
      void init;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Grounded answer [1] and unknown [9].' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(fetchMock).not.toHaveBeenCalled();

    const generateButton = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('.retrieve-answer button')).find(
        (button) => button.textContent?.includes('Generate answer'),
      );
    await act(async () => {
      generateButton()!.click();
      await flushMicrotasks(40);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [requestUrl, requestInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(requestUrl).toBe('http://localhost:11434/v1/chat/completions');
    expect((requestInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer sk-ui-secret-key',
    );
    const body = JSON.parse(String(requestInit.body)) as {
      messages: Array<{ role: string; content: string }>;
      model: string;
      stream: boolean;
    };
    expect(body.model).toBe('llama3.2');
    expect(body.stream).toBe(false);
    expect(body.messages[1].content).toBe('research café');
    expect(body.messages[0].content).toContain('[1] Café Field Guide');
    expect(String(requestInit.body)).not.toContain('sk-ui-secret-key');

    const answerText = container.querySelector('.retrieve-answer-text');
    expect(answerText?.textContent).toContain('Grounded answer');
    const citationLinks = Array.from(
      answerText?.querySelectorAll<HTMLAnchorElement>('.retrieve-citation') ?? [],
    );
    expect(citationLinks).toHaveLength(1);
    expect(citationLinks[0].textContent).toBe('[1]');
    expect(citationLinks[0].getAttribute('href')).toBe(
      cardsHrefFor(container, 'Café Field Guide'),
    );
    expect(answerText?.textContent).toContain('[9]');
    expect(
      Array.from(answerText?.querySelectorAll<HTMLAnchorElement>('.retrieve-citation') ?? []).some(
        (link) => link.textContent === '[9]',
      ),
    ).toBe(false);
    expect(container.querySelector('.retrieve-answer-citations')?.textContent).toContain(
      '[1] Café Field Guide',
    );

    // Insufficient evidence path.
    fetchMock.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'NOT_ENOUGH_EVIDENCE' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    await act(async () => {
      generateButton()!.click();
      await flushMicrotasks(40);
    });
    expect(container.querySelector('.retrieve-answer-insufficient')?.textContent).toContain(
      'Not enough evidence',
    );
    expect(container.querySelector('.retrieve-answer-text')).toBeNull();

    // Error path with retry.
    fetchMock.mockImplementationOnce(async () =>
      new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }),
    );
    await act(async () => {
      generateButton()!.click();
      await flushMicrotasks(40);
    });
    const answerError = container.querySelector('.retrieve-answer-error');
    expect(answerError?.getAttribute('role')).toBe('alert');
    expect(answerError?.textContent).toContain('server error (500)');
    expect(
      Array.from(answerError!.querySelectorAll('button')).some((button) =>
        button.textContent?.includes('Try again'),
      ),
    ).toBe(true);

    // Cancellation keeps the panel responsive.
    fetchMock.mockImplementationOnce(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const abort = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (signal?.aborted) abort();
          else signal?.addEventListener('abort', abort, { once: true });
        }),
    );
    await act(async () => {
      generateButton()!.click();
      await flushMicrotasks(20);
    });
    const cancelButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.retrieve-answer button'),
    ).find((button) => button.textContent?.trim() === 'Cancel');
    expect(cancelButton).toBeTruthy();
    expect(container.textContent).toContain('Generating answer…');
    await act(async () => {
      cancelButton!.click();
      await flushMicrotasks(20);
    });
    expect(container.querySelector('.retrieve-answer-error')).toBeNull();
    expect(generateButton()).toBeTruthy();
    expect(container.querySelector('.retrieve-answer-status')).toBeNull();
  });

  it('links to retrieval from search, the sidebar, and the command palette', async () => {
    useAppStore.setState({
      ...useAppStore.getState(),
      documents: [],
      collections: [],
    });

    // Search page link.
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/search'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/search',
              element: createElement(SearchPage),
            }),
          ),
        ),
      );
    });
    await act(async () => {
      await flushMicrotasks(20);
    });
    const searchLink = container.querySelector<HTMLAnchorElement>('a[href="/retrieve"]');
    expect(searchLink).toBeTruthy();
    expect(searchLink?.textContent).toContain('Retrieve');

    // Sidebar entry.
    act(() => root!.unmount());
    root = null;
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/retrieve'] },
          createElement(Sidebar),
        ),
      );
    });
    const moreDestinations = container.querySelector<HTMLButtonElement>(
      'button[aria-label="More destinations"]',
    );
    expect(moreDestinations?.classList.contains('active')).toBe(true);
    act(() => moreDestinations?.click());
    const navItem = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[role="menu"][aria-label="More destinations"] [role="menuitem"]',
      ),
    ).find((item) => item.textContent?.includes('Retrieve'));
    expect(navItem).toBeTruthy();

    // Command palette entry navigates to /retrieve.
    act(() => root!.unmount());
    root = null;
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '*',
              element: createElement(
                'div',
                null,
                createElement(LocationProbe),
                createElement(CommandPalette, {
                  open: true,
                  onClose: () => undefined,
                  onOpenShortcuts: () => undefined,
                }),
              ),
            }),
          ),
        ),
      );
    });
    const paletteButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.palette-row'),
    );
    const retrieveCommand = paletteButtons.find((button) =>
      button.textContent?.includes('Retrieve from library'),
    );
    expect(retrieveCommand).toBeTruthy();
    await settled(() => retrieveCommand!.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/retrieve');
  });
});

function cardsHrefFor(container: HTMLElement, title: string): string {
  const card = Array.from(container.querySelectorAll<HTMLElement>('.retrieve-card')).find(
    (item) => item.querySelector('.retrieve-card-title')?.textContent === title,
  );
  return card?.querySelector<HTMLAnchorElement>('.retrieve-card-title')?.getAttribute('href') ?? '';
}
