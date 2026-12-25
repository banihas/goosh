import { searchLibrary } from '../search/api';
import {
  ensureGraphReady,
  getDefaultKnowledgeService,
} from '../knowledge';
import { isAnswerConfigured } from './answer';
import {
  createLocalRetrievalBackend,
  type GraphSignalState,
  type HybridRetrievalDeps,
} from './hybrid';
import { RetrievalIndexService } from './service';
import type {
  RetrievalBackend,
  RetrievalRequest,
  RetrievalResponse,
  RetrievalStatusSnapshot,
} from './types';

let defaultService: RetrievalIndexService | null = null;
let defaultBackend: RetrievalBackend | null = null;
let defaultBackendService: RetrievalIndexService | null = null;

export function getDefaultRetrievalService(): RetrievalIndexService {
  if (!defaultService) defaultService = new RetrievalIndexService();
  return defaultService;
}

/**
 * Test seam: replace the singleton retrieval service (for deterministic
 * embedders, memory storage, or scripted model-download states). Pass null to
 * restore the real IndexedDB/worker-backed default.
 */
export function setRetrievalServiceForTests(
  service: RetrievalIndexService | null,
): void {
  if (defaultService && defaultService !== service) defaultService.dispose();
  defaultService = service;
  defaultBackend = null;
  defaultBackendService = null;
}

export function getRetrievalStatus(): RetrievalStatusSnapshot {
  return getDefaultRetrievalService().getStatus();
}

export function subscribeRetrievalStatus(listener: () => void): () => void {
  return getDefaultRetrievalService().subscribe(listener);
}

export async function ensureRetrievalIndex(): Promise<void> {
  try {
    await getDefaultRetrievalService().ensureReady();
  } catch {
    // Status exposes any failure; retrieval hooks never break app startup.
  }
}

export async function updateRetrievalDocument(documentId: string): Promise<void> {
  try {
    await getDefaultRetrievalService().updateDocument(documentId);
  } catch {
    // The service records the failure on its status snapshot.
  }
}

export function requestRetrievalDocumentUpdate(documentId: string): void {
  void getDefaultRetrievalService().ensureReady().then(
    () => updateRetrievalDocument(documentId),
    () => undefined,
  );
}

export async function removeDocumentRetrieval(documentId: string): Promise<void> {
  try {
    await getDefaultRetrievalService().removeDocument(documentId);
  } catch {
    // Derived data: a later reconcile removes stale rows.
  }
}

export function requestRetrievalDocumentRemoval(documentId: string): void {
  void getDefaultRetrievalService().ensureReady().then(
    () => removeDocumentRetrieval(documentId),
    () => undefined,
  );
}

export async function rebuildRetrievalIndex(): Promise<void> {
  try {
    await getDefaultRetrievalService().rebuild();
  } catch {
    // Status exposes rebuild failures.
  }
}

export async function clearRetrievalIndex(): Promise<void> {
  try {
    await getDefaultRetrievalService().clear();
  } catch {
    // Wipe flows continue even if derived rows cannot be cleared.
  }
}

/** Removes derived retrieval rows, vectors, and the cached embedding model. */
export async function clearRetrievalData(): Promise<void> {
  try {
    await getDefaultRetrievalService().clear();
  } catch {
    // Continue with model cleanup.
  }
  try {
    await getDefaultRetrievalService().removeModel();
  } catch {
    // Status exposes remaining errors.
  }
}

export async function enableSemanticRetrieval(): Promise<RetrievalStatusSnapshot> {
  return getDefaultRetrievalService().enableSemantic();
}

export function cancelSemanticDownload(): void {
  getDefaultRetrievalService().cancelSemanticDownload();
}

export function cancelSemanticIndexing(): void {
  getDefaultRetrievalService().cancelIndexing();
}

export async function removeSemanticModel(): Promise<void> {
  try {
    await getDefaultRetrievalService().removeModel();
  } catch {
    // Status exposes remaining errors.
  }
}

export function indexPendingRetrieval(): void {
  getDefaultRetrievalService().indexPending();
}

/* ---------- Graph wiring ---------- */

export async function readGraphSignalState(): Promise<GraphSignalState> {
  const service = getDefaultKnowledgeService();
  try {
    const status = await service.graphStatus();
    if (status.state === 'ready' || status.state === 'stale') {
      const state = await service.getState();
      if (state && state.entities.length >= 0) {
        return { status: 'ready', state };
      }
      return { status: 'rebuilding', state: null };
    }
    if (status.state === 'idle') {
      // First visit before the background build starts: nudge it and proceed
      // without graph candidates for this query.
      void ensureGraphReady();
      return { status: 'rebuilding', state: null };
    }
    if (status.state === 'error') return { status: 'error', state: null };
    if (status.state === 'building') return { status: 'rebuilding', state: null };
    return { status: 'missing', state: null };
  } catch {
    return { status: 'error', state: null };
  }
}

/* ---------- Local backend ---------- */

export function createLocalRetrievalDeps(
  service: RetrievalIndexService,
  overrides: Partial<HybridRetrievalDeps> = {},
): HybridRetrievalDeps {
  return {
    getChunk: (chunkId) => service.getChunk(chunkId),
    getChunksForDocument: (documentId) => service.getChunksForDocument(documentId),
    findChunkForAnchor: (documentId, anchor) =>
      service.findChunkForAnchor(documentId, anchor),
    getVectorMatrix: () => service.getVectorMatrix(),
    getIndexSnapshot: () => {
      const status = service.getStatus();
      return {
        state: status.index.state,
        chunks: status.index.chunks,
        vectors: service.getVectorCount(),
        pendingChunks: status.index.pendingChunks,
        semanticState: status.semantic.state,
      };
    },
    semanticCapability: () => service.semanticCapability(),
    embedQuery: (text) => service.embedQuery(text),
    lexicalSearch: (query, filters, options) =>
      searchLibrary(query, filters, options),
    getDocumentsMeta: () => service.getDocumentsMeta(),
    getGraph: () => readGraphSignalState(),
    answersConfigured: () => isAnswerConfigured(),
    ...overrides,
  };
}

export function retrieveLocal(request: RetrievalRequest): Promise<RetrievalResponse> {
  const service = getDefaultRetrievalService();
  if (!defaultBackend || defaultBackendService !== service) {
    defaultBackend = createLocalRetrievalBackend(createLocalRetrievalDeps(service));
    defaultBackendService = service;
  }
  return defaultBackend.retrieve(request);
}

/** Typed backend contract (local now; a synced cloud backend can implement it). */
export async function retrieve(request: RetrievalRequest): Promise<RetrievalResponse> {
  await ensureRetrievalIndex();
  return retrieveLocal(request);
}

export type {
  RetrievalBackend,
  RetrievalRequest,
  RetrievalResponse,
  RetrievalStatusSnapshot,
};
export { createLocalRetrievalBackend };
