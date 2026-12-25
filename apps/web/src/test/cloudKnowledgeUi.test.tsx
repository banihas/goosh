// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Document } from '../types';
import { useAppStore, setCloudKnowledgeGatewayForTests } from '../state/store';
import {
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import { deriveNoteChapters } from '../lib/notes';
import { clearKnowledgeForTests } from '../lib/knowledge';
import { resetSearchIndexForTests } from '../lib/search/api';
import {
  CloudKnowledgeException,
  type CloudAskRequest,
  type CloudAskResponse,
  type CloudDocumentState,
  type CloudIndexMeta,
  type CloudIngestRequest,
  type CloudIngestResponse,
  type CloudKnowledgeGateway,
  type CloudRetrieveRequest,
  type CloudRetrieveResponse,
  type CloudStatusResponse,
} from '../lib/cloudKnowledge';
import { RetrievePage } from '../pages/RetrievePage';
import { CloudIndexPanel } from '../components/CloudIndexPanel';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const WORKSPACE = '11111111-1111-1111-1111-111111111111';

const INDEX_META: CloudIndexMeta = {
  workspaceId: WORKSPACE,
  status: 'ready',
  indexVersion: 2,
  chunkerVersion: 1,
  embeddingModel: 'cloud-embed',
  embeddingDim: 1536,
  extractionModel: 'cloud-extract',
  communityModel: 'cloud-community',
  rerankerModel: 'cloud-rerank',
  documentCount: 2,
  chunkCount: 8,
  entityCount: 5,
  relationCount: 4,
  communityCount: 1,
  builtAt: Date.parse('2026-12-24T12:00:00.000Z'),
  updatedAt: Date.parse('2026-12-24T12:00:00.000Z'),
  error: null,
};

const CLOUD_NOTE_STATE: CloudDocumentState = {
  documentHash: 'note-hash',
  format: 'markdown',
  title: 'Margin Notes',
  author: 'Ada Reader',
  tags: ['notes'],
  status: 'indexed',
  enabled: true,
  chunkCount: 4,
  consentedAt: Date.parse('2026-12-24T11:00:00.000Z'),
  indexedAt: Date.parse('2026-12-24T12:00:00.000Z'),
  error: null,
};

function makeNote(): Document {
  const content = '# Margin Notes\n\nSome text about [[Field Guide]] and quiet margins.';
  return {
    id: 'note-1',
    format: 'markdown',
    title: 'Margin Notes',
    author: 'Ada Reader',
    fileName: 'margin-notes.md',
    contentHash: 'note-hash',
    pageCount: 0,
    coverDataUrl: null,
    description: '',
    tags: ['notes'],
    collection: 'Research',
    createdAt: 1000,
    updatedAt: 2000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: content.length,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: false,
    content,
  };
}

function makeMetadataPdf(): Document {
  return {
    id: 'pdf-meta',
    format: 'pdf',
    title: 'Metadata Only Book',
    author: 'Remote Author',
    fileName: 'remote.pdf',
    contentHash: 'pdf-meta-hash',
    pageCount: 12,
    coverDataUrl: null,
    description: '',
    tags: ['reference'],
    collection: null,
    createdAt: 1000,
    updatedAt: 2000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 0,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: false,
  };
}

function retrieveResponse(mode: 'local' | 'global'): CloudRetrieveResponse {
  return {
    query: 'quiet margin',
    mode,
    results: [
      {
        chunkId: 'chunk-note',
        documentHash: 'note-hash',
        title: 'Margin Notes',
        format: 'markdown',
        tags: ['notes'],
        chapterId: 'c1',
        chapterTitle: 'Margin Notes',
        paragraphId: 'p1',
        blockId: 'b1',
        pageStart: null,
        pageEnd: null,
        section: 'Margin Notes',
        snippet: 'Some text about quiet margins.',
        score: 0.92,
        rrfScore: 0.5,
        signals: {
          lexicalRank: 1,
          vectorRank: 2,
          graphRank: 1,
          communityRank: mode === 'global' ? 1 : null,
          lexicalScore: 1,
          vectorScore: 0.8,
          graphScore: 0.7,
          communityScore: mode === 'global' ? 0.6 : 0,
        },
        anchor: {
          documentHash: 'note-hash',
          chapterId: 'c1',
          paragraphId: 'p1',
          blockId: 'b1',
          page: null,
        },
        url: '/reader/note-hash?chapter=c1&paragraph=p1',
      },
      {
        chunkId: 'chunk-pdf',
        documentHash: 'pdf-meta-hash',
        title: 'Metadata Only Book',
        format: 'pdf',
        tags: ['reference'],
        chapterId: 'c1',
        chapterTitle: 'Remote Chapter',
        paragraphId: 'p1',
        blockId: null,
        pageStart: 12,
        pageEnd: 12,
        section: 'Remote Chapter',
        snippet: 'A passage whose original PDF is not on this device.',
        score: 0.61,
        rrfScore: 0.3,
        signals: {
          lexicalRank: 2,
          vectorRank: 1,
          graphRank: null,
          communityRank: null,
          lexicalScore: 0.6,
          vectorScore: 0.7,
          graphScore: 0,
          communityScore: 0,
        },
        anchor: {
          documentHash: 'pdf-meta-hash',
          chapterId: 'c1',
          paragraphId: 'p1',
          blockId: null,
          page: 12,
        },
        url: '/reader/pdf-meta-hash?chapter=c1&paragraph=p1',
      },
    ],
    relatedEntities: [
      {
        id: 'entity-1',
        name: 'Quiet Margin',
        kind: 'concept',
        score: 0.9,
        occurrences: 3,
        documentHashes: ['note-hash'],
      },
    ],
    relations: [
      {
        id: 'rel-1',
        fromEntityId: 'entity-1',
        fromEntityName: 'Quiet Margin',
        toEntityId: 'entity-2',
        toEntityName: 'Paper',
        kind: 'related_to',
        weight: 0.75,
        evidence: [
          {
            chunkId: 'chunk-note',
            documentHash: 'note-hash',
            snippet: 'quiet margins on paper',
            anchor: {
              documentHash: 'note-hash',
              chapterId: 'c1',
              paragraphId: 'p1',
              blockId: null,
              page: null,
            },
          },
        ],
      },
    ],
    communities: [
      {
        id: 'community-1',
        level: 0,
        title: 'Paper & Light',
        summary: 'Documents connect paper, light, and margins.',
        memberCount: 4,
        score: 0.7,
        model: 'cloud-community',
        modelVersion: 'v1',
      },
    ],
    graphPaths: [
      {
        id: 'path-1',
        seedEntityId: 'entity-1',
        seedName: 'Quiet Margin',
        entities: [
          { id: 'entity-1', name: 'Quiet Margin', kind: 'concept' },
          { id: 'entity-2', name: 'Paper', kind: 'concept' },
        ],
        relations: [
          {
            id: 'rel-1',
            kind: 'related_to',
            label: 'related to',
            fromEntityId: 'entity-1',
            toEntityId: 'entity-2',
            fromName: 'Quiet Margin',
            toName: 'Paper',
            evidence: [],
          },
        ],
      },
    ],
    capabilities: {
      lexical: true,
      vector: true,
      graph: true,
      community: true,
      rerank: true,
      answers: true,
    },
    warnings: [],
    index: INDEX_META,
    usage: { used: 3, limit: 10, remaining: 7, periodStart: '2026-12-01' },
    timings: { totalMs: 32, embeddingMs: 4, retrievalMs: 12, rerankMs: 3 },
    reranker: 'provider',
  };
}

function askResponse(): CloudAskResponse {
  return {
    answer: 'Grounded answer about quiet margins [1] and unknown [9].',
    grounded: true,
    refusal: false,
    citations: [
      {
        number: 1,
        label: '"Margin Notes" — Margin Notes',
        documentHash: 'note-hash',
        title: 'Margin Notes',
        format: 'markdown',
        chapterId: 'c1',
        chapterTitle: 'Margin Notes',
        paragraphId: 'p1',
        blockId: 'b1',
        page: null,
        section: 'Margin Notes',
        anchor: {
          documentHash: 'note-hash',
          chapterId: 'c1',
          paragraphId: 'p1',
          blockId: 'b1',
          page: null,
        },
        url: '/reader/note-hash?chapter=c1&paragraph=p1',
      },
    ],
    usage: { used: 4, limit: 10, remaining: 6, periodStart: '2026-12-01' },
    mode: 'global',
    timings: { totalMs: 40, embeddingMs: 5, retrievalMs: 10, providerMs: 20 },
    index: INDEX_META,
    capabilities: {
      lexical: true,
      vector: true,
      graph: true,
      community: true,
      rerank: true,
      answers: true,
    },
    warnings: [],
  };
}

class MockCloudGateway implements CloudKnowledgeGateway {
  workspaceCalls = 0;
  statusCalls = 0;
  ingestCalls: CloudIngestRequest[] = [];
  removeCalls: Array<{ workspaceId: string; documentHash: string }> = [];
  retrieveCalls: CloudRetrieveRequest[] = [];
  askCalls: CloudAskRequest[] = [];
  statusHandler: (workspaceId: string) => Promise<CloudStatusResponse> = async (
    workspaceId,
  ) => ({
    workspaceId,
    index: INDEX_META,
    documents: [CLOUD_NOTE_STATE],
    usage: { used: 3, limit: 10, remaining: 7, periodStart: '2026-12-01' },
  });
  ingestHandler: (request: CloudIngestRequest) => Promise<CloudIngestResponse> =
    async (request) => ({
      status: 'indexed',
      documentHash: request.documentHash,
      chunkCount: request.totalChunks,
      embeddedChunks: request.totalChunks,
      entityCount: 2,
      relationCount: 1,
      communityCount: 1,
      skipped: false,
      indexedAt: Date.now(),
      warnings: [],
      index: INDEX_META,
      document: {
        documentHash: request.documentHash,
        format: request.format,
        title: request.title,
        author: request.author,
        tags: request.tags,
        status: 'indexed',
        enabled: true,
        chunkCount: request.totalChunks,
        consentedAt: Date.now(),
        indexedAt: Date.now(),
        error: null,
      },
    });
  removeHandler: (workspaceId: string, documentHash: string) => Promise<CloudIngestResponse> =
    async (_workspaceId, documentHash) => ({
      status: 'deleted',
      documentHash,
      chunkCount: 0,
      embeddedChunks: 0,
      entityCount: 0,
      relationCount: 0,
      communityCount: 0,
      skipped: false,
      indexedAt: null,
      removed: true,
      warnings: [],
      document: null,
      index: INDEX_META,
    });
  retrieveHandler: (request: CloudRetrieveRequest) => Promise<CloudRetrieveResponse> =
    async (request) => ({
      ...retrieveResponse(request.mode === 'global' ? 'global' : 'local'),
      query: request.query,
    });
  askHandler: (request: CloudAskRequest) => Promise<CloudAskResponse> = async (
    request,
  ) => ({
    ...askResponse(),
    mode: request.mode === 'global' ? 'global' : 'local',
  });

  async ensureWorkspace(): Promise<string> {
    this.workspaceCalls += 1;
    return WORKSPACE;
  }

  async status(workspaceId: string): Promise<CloudStatusResponse> {
    this.statusCalls += 1;
    return this.statusHandler(workspaceId);
  }

  async ingest(request: CloudIngestRequest): Promise<CloudIngestResponse> {
    this.ingestCalls.push(request);
    return this.ingestHandler(request);
  }

  async remove(workspaceId: string, documentHash: string): Promise<CloudIngestResponse> {
    this.removeCalls.push({ workspaceId, documentHash });
    return this.removeHandler(workspaceId, documentHash);
  }

  async retrieve(request: CloudRetrieveRequest): Promise<CloudRetrieveResponse> {
    this.retrieveCalls.push(request);
    return this.retrieveHandler(request);
  }

  async ask(request: CloudAskRequest): Promise<CloudAskResponse> {
    this.askCalls.push(request);
    return this.askHandler(request);
  }
}

const INITIAL_STORE = useAppStore.getState();
const ASK_ENTITLEMENT = {
  hosted: true,
  tier: 'ask' as const,
  status: 'active' as const,
  syncEnabled: true,
  askEnabled: true,
  currentPeriodEnd: null,
  graceUntil: null,
  canceledAt: null,
  hasBillingAccount: true,
  hasSubscription: true,
  updatedAt: null,
};

function seedStore(
  documents: Document[],
  options: {
    cloudMode?: 'local' | 'cloud';
    offline?: boolean;
    askEnabled?: boolean;
  } = {},
) {
  useAppStore.setState({
    ...INITIAL_STORE,
    documents,
    collections: [],
    collectionDocuments: [],
    toasts: [],
    syncUi: {
      ...INITIAL_STORE.syncUi,
      configured: true,
      hostedCloud: true,
      askSelfHosted: false,
      signedIn: true,
      offline: options.offline === true,
      entitlement: {
        ...ASK_ENTITLEMENT,
        askEnabled: options.askEnabled !== false,
      },
    },
    cloudUi: {
      ...INITIAL_STORE.cloudUi,
      mode: options.cloudMode ?? 'local',
      searchMode: 'local',
      workspaceId: null,
      documents: {},
      index: null,
      usage: null,
      retrieveResult: null,
      answer: null,
      query: '',
      question: '',
      retrieveError: null,
      askError: null,
      busyDocumentId: null,
    },
  });
}

async function flushMicrotasks(rounds = 14): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 0);
    await promise;
  }
}

function setNativeValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('cloud knowledge store actions', () => {
  let gateway: MockCloudGateway;

  beforeEach(async () => {
    await resetGooshDb();
    gateway = new MockCloudGateway();
    setCloudKnowledgeGatewayForTests(gateway);
    const note = makeNote();
    const pdf = makeMetadataPdf();
    await putDocumentDetails(
      note,
      deriveNoteChapters(note.id, note.content ?? '', note.title),
      [],
    );
    await putDocumentDetails(pdf, [], []);
    seedStore([note, pdf]);
  });

  afterEach(() => {
    setCloudKnowledgeGatewayForTests(null);
    useAppStore.setState(INITIAL_STORE);
  });

  it('refreshes status, indexes with consent payload, removes, retrieves, asks, and handles offline/entitlement/quota errors', async () => {
    await useAppStore.getState().refreshCloudKnowledgeStatus();
    expect(gateway.workspaceCalls).toBe(1);
    expect(gateway.statusCalls).toBe(1);
    expect(useAppStore.getState().cloudUi).toMatchObject({
      workspaceId: WORKSPACE,
      index: INDEX_META,
      usage: { remaining: 7, limit: 10 },
    });
    expect(useAppStore.getState().cloudUi.documents['note-hash']).toMatchObject({
      status: 'indexed',
      chunkCount: 4,
    });

    await useAppStore.getState().indexDocumentForCloud('note-1');
    expect(gateway.ingestCalls).toHaveLength(1);
    const ingest = gateway.ingestCalls[0];
    expect(ingest).toMatchObject({
      workspaceId: WORKSPACE,
      documentHash: 'note-hash',
      format: 'markdown',
      title: 'Margin Notes',
      tags: ['notes'],
      content: '# Margin Notes\n\nSome text about [[Field Guide]] and quiet margins.',
      reset: true,
      final: true,
    });
    expect(ingest.chunks.length).toBeGreaterThan(0);
    expect(JSON.stringify(ingest)).not.toContain('pdfBytes');
    expect(useAppStore.getState().cloudUi.documents['note-hash']).toMatchObject({
      status: 'indexed',
      chunkCount: ingest.totalChunks,
    });
    expect(useAppStore.getState().cloudUi.busyDocumentId).toBeNull();

    // Metadata-only documents cannot be indexed from this device.
    const before = gateway.ingestCalls.length;
    await useAppStore.getState().indexDocumentForCloud('pdf-meta');
    expect(gateway.ingestCalls).toHaveLength(before);
    expect(useAppStore.getState().cloudUi.documents['pdf-meta-hash']).toMatchObject({
      status: 'error',
    });
    expect(useAppStore.getState().cloudUi.documents['pdf-meta-hash']?.error).toContain(
      'no extracted text',
    );

    await useAppStore.getState().removeDocumentFromCloud('note-1');
    expect(gateway.removeCalls).toEqual([
      { workspaceId: WORKSPACE, documentHash: 'note-hash' },
    ]);
    expect(useAppStore.getState().cloudUi.documents['note-hash']).toBeUndefined();

    await useAppStore
      .getState()
      .retrieveCloud('quiet margin', { collection: 'Research', format: 'markdown' });
    expect(gateway.retrieveCalls).toHaveLength(1);
    expect(gateway.retrieveCalls[0]).toMatchObject({
      workspaceId: WORKSPACE,
      query: 'quiet margin',
      mode: 'local',
      limit: 10,
      filters: {
        format: 'markdown',
        documentHashes: ['note-hash'],
      },
    });
    expect(useAppStore.getState().cloudUi.retrieveResult?.results).toHaveLength(2);
    expect(useAppStore.getState().cloudUi.retrieveError).toBeNull();

    useAppStore.getState().setCloudSearchMode('global');
    await useAppStore.getState().askCloud('What connects?', { tag: 'notes' });
    expect(gateway.askCalls).toHaveLength(1);
    expect(gateway.askCalls[0]).toMatchObject({
      workspaceId: WORKSPACE,
      question: 'What connects?',
      mode: 'global',
      filters: { tag: 'notes' },
    });
    expect(useAppStore.getState().cloudUi.answer).toMatchObject({
      grounded: true,
      mode: 'global',
    });
    expect(useAppStore.getState().cloudUi.usage).toMatchObject({ remaining: 6 });

    // Quota errors carry usage and are mapped to plain language.
    gateway.askHandler = async () => {
      throw new CloudKnowledgeException(
        'quota',
        'quota_exceeded',
        429,
        { used: 10, limit: 10, remaining: 0, periodStart: '2026-12-01' },
      );
    };
    await useAppStore.getState().askCloud('Another question?');
    expect(useAppStore.getState().cloudUi.askError).toContain('quota resets');
    expect(useAppStore.getState().cloudUi.usage).toMatchObject({
      used: 10,
      remaining: 0,
    });

    // Offline keeps local retrieval available and never calls the gateway.
    const retrieveCallsBeforeOffline = gateway.retrieveCalls.length;
    useAppStore.setState({
      syncUi: { ...useAppStore.getState().syncUi, offline: true },
    });
    await useAppStore.getState().retrieveCloud('offline query');
    expect(gateway.retrieveCalls).toHaveLength(retrieveCallsBeforeOffline);
    expect(useAppStore.getState().cloudUi.retrieveError).toContain('offline');

    // Unentitled accounts get the clear upgrade path.
    useAppStore.setState({
      syncUi: {
        ...useAppStore.getState().syncUi,
        offline: false,
        entitlement: { ...ASK_ENTITLEMENT, askEnabled: false, tier: 'sync' },
      },
    });
    await useAppStore.getState().retrieveCloud('blocked query');
    expect(gateway.retrieveCalls).toHaveLength(retrieveCallsBeforeOffline);
    expect(useAppStore.getState().cloudUi.retrieveError).toContain('Goosh Ask');
  });
});

describe('cloud knowledge UI', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let gateway: MockCloudGateway;

  const render = (element: ReactElement, path = '/retrieve') => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/retrieve', element }),
            createElement(Route, {
              path: '/note/:documentId',
              element: createElement('div', null, 'note route'),
            }),
            createElement(Route, {
              path: '/reader/:documentId',
              element: createElement('div', null, 'reader route'),
            }),
            createElement(Route, {
              path: '/settings',
              element: createElement('div', null, 'settings route'),
            }),
          ),
        ),
      );
    });
  };

  beforeEach(async () => {
    await resetGooshDb();
    await clearKnowledgeForTests();
    resetSearchIndexForTests();
    gateway = new MockCloudGateway();
    setCloudKnowledgeGatewayForTests(gateway);
    HTMLElement.prototype.scrollIntoView = () => undefined;
    HTMLElement.prototype.scrollTo = () => undefined;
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
    setCloudKnowledgeGatewayForTests(null);
    useAppStore.setState(INITIAL_STORE);
    await clearKnowledgeForTests();
    resetSearchIndexForTests();
    await resetGooshDb();
  });

  it('renders cloud retrieval, citations, shared metadata-only states, modes, and local fallback', async () => {
    seedStore([makeNote(), makeMetadataPdf()], { cloudMode: 'cloud' });
    render(createElement(RetrievePage));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(gateway.statusCalls).toBe(1);

    const queryInput = container.querySelector<HTMLInputElement>('#cloud-query-input');
    expect(queryInput).toBeTruthy();
    expect(queryInput?.getAttribute('maxlength')).toBe('500');
    await act(async () => {
      setNativeValue(queryInput!, 'quiet margin');
    });
    const form = container.querySelector<HTMLFormElement>('.cloud-retrieve-form');
    expect(form).toBeTruthy();
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });

    expect(gateway.retrieveCalls[0]).toMatchObject({
      query: 'quiet margin',
      mode: 'local',
    });
    const cards = Array.from(container.querySelectorAll<HTMLElement>('.cloud-result-card'));
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector<HTMLAnchorElement>('.cloud-result-title')?.getAttribute('href')).toBe(
      '/note/note-1',
    );
    expect(cards[0].textContent).toContain('Lexical #1');
    expect(cards[0].textContent).toContain('Semantic #2');
    expect(cards[0].textContent).toContain('Graph #1');
    const metadataCard = cards[1];
    expect(metadataCard.textContent).toContain('Metadata only');
    expect(metadataCard.querySelector('a.cloud-result-title')).toBeNull();
    expect(metadataCard.querySelector('a[href*="pdf-meta-hash"]')).toBeNull();
    expect(metadataCard.textContent).toContain('Sync or import the source file');

    expect(container.textContent).toContain('Quiet Margin');
    expect(container.textContent).toContain('Entity relations');
    expect(container.textContent).toContain('related to');
    expect(container.textContent).toContain('Community summaries');
    expect(container.textContent).toContain('Documents connect paper, light, and margins.');
    expect(container.textContent).toContain('7');
    expect(container.textContent).toContain('10 cloud Ask questions');
    expect(container.textContent).not.toContain('<script');

    const pathToggle = container.querySelector<HTMLButtonElement>('.retrieve-path-toggle');
    expect(pathToggle).toBeTruthy();
    await act(async () => {
      pathToggle!.click();
    });
    expect(container.querySelector('.retrieve-path-steps')?.textContent).toContain(
      'related to',
    );

    const globalButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.segmented button'),
    ).find((button) => button.textContent?.includes('Global summaries'));
    expect(globalButton?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      globalButton!.click();
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });
    expect(gateway.retrieveCalls.at(-1)?.mode).toBe('global');

    const askInput = container.querySelector<HTMLInputElement>('#cloud-ask-input');
    expect(askInput).toBeTruthy();
    await act(async () => {
      setNativeValue(askInput!, 'What connects these notes?');
    });
    const askForm = container.querySelector<HTMLFormElement>('.cloud-ask-form');
    await act(async () => {
      askForm!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushMicrotasks();
    });
    expect(gateway.askCalls[0]).toMatchObject({
      question: 'What connects these notes?',
      mode: 'global',
    });
    const answer = container.querySelector('.cloud-answer');
    expect(answer?.textContent).toContain('Grounded answer about quiet margins');
    expect(answer?.textContent).toContain('[9]');
    const citationLink = answer?.querySelector<HTMLAnchorElement>('.ask-citation-chip');
    expect(citationLink?.getAttribute('href')).toBe('/note/note-1');
    expect(citationLink?.textContent).toBe('[1]');
    expect(answer?.textContent).toContain('Sources');

    // Offline fallback keeps cloud state clear and local retrieval reachable.
    await act(async () => {
      useAppStore.setState({
        syncUi: { ...useAppStore.getState().syncUi, offline: true },
      });
    });
    expect(container.querySelector('.cloud-banner')?.textContent).toContain('offline');
    const bannerFallback = container.querySelector<HTMLButtonElement>(
      '.cloud-banner button',
    );
    expect(bannerFallback).toBeTruthy();
    await act(async () => {
      bannerFallback!.click();
    });
    expect(useAppStore.getState().cloudUi.mode).toBe('local');
    expect(container.textContent).toContain('Retrieve from your library');
    expect(container.querySelector('#retrieve-query-input')).toBeTruthy();
  });

  it('shows an upgrade path for unentitled accounts in cloud mode and lets users switch back locally', async () => {
    seedStore([makeNote()], { cloudMode: 'cloud', askEnabled: false });
    render(createElement(RetrievePage));
    await act(async () => {
      await flushMicrotasks();
    });
    const unavailable = container.querySelector('.cloud-retrieve-unavailable');
    expect(unavailable?.textContent).toContain('Goosh Ask');
    const planLink = unavailable?.querySelector<HTMLAnchorElement>('a');
    expect(planLink?.getAttribute('href')).toBe('/settings?section=account');
    const localButton = Array.from(
      unavailable?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((button) => button.textContent?.includes('Use local retrieval'));
    expect(localButton).toBeTruthy();
    await act(async () => {
      localButton!.click();
    });
    expect(useAppStore.getState().cloudUi.mode).toBe('local');
    expect(container.querySelector('#retrieve-query-input')).toBeTruthy();
    expect(container.querySelector('.retrieve-mode-btn[aria-pressed="true"]')?.textContent).toContain(
      'On this device',
    );
  });

  it('requires explicit per-document consent before cloud indexing and supports remove/retry', async () => {
    let indexed = false;
    const defaultIngest = gateway.ingestHandler.bind(gateway);
    const defaultRemove = gateway.removeHandler.bind(gateway);
    gateway.statusHandler = async (workspaceId) => ({
      workspaceId,
      index: INDEX_META,
      documents: indexed ? [CLOUD_NOTE_STATE] : [],
      usage: null,
    });
    gateway.ingestHandler = async (request) => {
      indexed = true;
      return defaultIngest(request);
    };
    gateway.removeHandler = async (workspaceId, documentHash) => {
      indexed = false;
      return defaultRemove(workspaceId, documentHash);
    };
    const note = makeNote();
    const pdf = makeMetadataPdf();
    await putDocumentDetails(
      note,
      deriveNoteChapters(note.id, note.content ?? '', note.title),
      [],
    );
    await putDocumentDetails(pdf, [], []);
    seedStore([note, pdf]);
    render(createElement(CloudIndexPanel, null), '/retrieve');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(gateway.statusCalls).toBe(1);

    const rows = Array.from(container.querySelectorAll<HTMLElement>('.cloud-document-row'));
    expect(rows).toHaveLength(2);
    const pdfRow = rows.find((row) => row.textContent?.includes('Metadata Only Book'));
    expect(pdfRow?.textContent).toContain('Needs local file');
    const pdfIndexButton = Array.from(
      pdfRow?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((button) => button.textContent?.includes('Index in cloud'));
    expect(pdfIndexButton?.disabled).toBe(true);

    const noteRow = rows.find((row) => row.textContent?.includes('Margin Notes'));
    const indexButton = Array.from(
      noteRow?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((button) => button.textContent?.includes('Index in cloud'));
    expect(indexButton).toBeTruthy();
    await act(async () => {
      indexButton!.click();
    });
    const dialog = container.querySelector<HTMLDialogElement>('dialog[open]');
    expect(dialog?.textContent).toContain('Index this document for Cloud Graph RAG?');
    expect(dialog?.textContent).toContain('Original PDF/EPUB/DOCX/image bytes are never uploaded');
    expect(gateway.ingestCalls).toHaveLength(0);
    const confirm = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((button) => button.textContent?.includes('Send text and index'));
    expect(confirm).toBeTruthy();
    await act(async () => {
      confirm!.click();
      await flushMicrotasks();
    });
    expect(gateway.ingestCalls).toHaveLength(1);
    expect(container.textContent).toContain('Indexed');

    const removeButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cloud-document-row button'),
    ).find((button) => button.textContent?.includes('Remove from cloud'));
    expect(removeButton).toBeTruthy();
    await act(async () => {
      removeButton!.click();
      await flushMicrotasks();
    });
    expect(gateway.removeCalls[0]).toEqual({
      workspaceId: WORKSPACE,
      documentHash: 'note-hash',
    });
    expect(container.textContent).toContain('Not indexed');

    // Provider failure surfaces an error and a retry path.
    gateway.statusHandler = async (workspaceId) => ({
      workspaceId,
      index: INDEX_META,
      documents: [],
      usage: null,
    });
    gateway.ingestHandler = async () => {
      throw new CloudKnowledgeException('provider', 'provider_error', 502);
    };
    await act(async () => {
      await useAppStore.getState().refreshCloudKnowledgeStatus();
      await flushMicrotasks();
    });
    const retryIndexButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cloud-document-row button'),
    ).find((button) => button.textContent?.includes('Index in cloud'));
    await act(async () => {
      retryIndexButton!.click();
    });
    const dialog2 = container.querySelector<HTMLDialogElement>('dialog[open]');
    const confirm2 = Array.from(
      dialog2?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((button) => button.textContent?.includes('Send text and index'));
    await act(async () => {
      confirm2!.click();
      await flushMicrotasks();
    });
    expect(container.textContent).toContain('AI provider didn’t respond');
    expect(container.textContent).toContain('Retry indexing');
  });
});
