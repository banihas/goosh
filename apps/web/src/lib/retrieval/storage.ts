import { openGooshDb } from '../storage';
import {
  isTauriRuntime,
  retrievalApplyDocumentNative,
  retrievalClearIndexNative,
  retrievalLoadIndexNative,
  retrievalRemoveDocumentNative,
  retrievalReplaceIndexNative,
} from '../platform';
import type {
  RetrievalChunk,
  RetrievalMeta,
  RetrievalVectorRow,
} from './types';

export interface RetrievalDocumentUpdate {
  /** When present, replaces all chunks for the document. */
  chunks?: RetrievalChunk[];
  upsertVectors?: RetrievalVectorRow[];
  deleteVectorIds?: string[];
  meta: RetrievalMeta;
}

export interface RetrievalIndexData {
  meta: RetrievalMeta | null;
  chunks: RetrievalChunk[];
  vectors: RetrievalVectorRow[];
}

export interface RetrievalStorage {
  loadIndex(): Promise<RetrievalIndexData>;
  replaceIndex(data: {
    meta: RetrievalMeta;
    chunks: RetrievalChunk[];
    vectors: RetrievalVectorRow[];
  }): Promise<void>;
  applyDocumentUpdate(
    documentId: string,
    update: RetrievalDocumentUpdate,
  ): Promise<void>;
  removeDocument(documentId: string, meta: RetrievalMeta): Promise<void>;
  clear(): Promise<void>;
}

export function isValidRetrievalMeta(value: unknown): value is RetrievalMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (
    typeof row.version !== 'number' ||
    typeof row.chunkerVersion !== 'number' ||
    typeof row.updatedAt !== 'number'
  ) {
    return false;
  }
  if (
    row.modelId !== null &&
    row.modelId !== undefined &&
    typeof row.modelId !== 'string'
  ) {
    return false;
  }
  if (
    row.modelDim !== null &&
    row.modelDim !== undefined &&
    typeof row.modelDim !== 'number'
  ) {
    return false;
  }
  if (!row.counts || typeof row.counts !== 'object') return false;
  const counts = row.counts as Record<string, unknown>;
  if (
    typeof counts.documents !== 'number' ||
    typeof counts.chunks !== 'number' ||
    typeof counts.embeddedChunks !== 'number'
  ) {
    return false;
  }
  if (!row.docSignatures || typeof row.docSignatures !== 'object') return false;
  return Object.values(row.docSignatures as Record<string, unknown>).every(
    (signature) => typeof signature === 'string',
  );
}

export function isValidVectorRow(value: unknown): value is RetrievalVectorRow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.chunkId === 'string' &&
    typeof row.documentId === 'string' &&
    typeof row.contentHash === 'string' &&
    typeof row.modelId === 'string' &&
    typeof row.modelVersion === 'string' &&
    typeof row.dim === 'number' &&
    row.dim > 0 &&
    typeof row.scale === 'number' &&
    Number.isFinite(row.scale) &&
    row.vector instanceof Int8Array &&
    row.vector.length === row.dim
  );
}

/* ---------- Base64 wire helpers for the desktop SQLite adapter ---------- */

export interface RetrievalWireVector
  extends Omit<RetrievalVectorRow, 'vector'> {
  vector: string;
}

export interface RetrievalWireIndex {
  meta: RetrievalMeta;
  chunks: RetrievalChunk[];
  vectors: RetrievalWireVector[];
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
}

function base64ToBytes(value: string): Uint8Array | null {
  try {
    if (typeof atob === 'function') {
      const binary = atob(value);
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(value, 'base64'));
  } catch {
    return null;
  }
}

export function encodeVectorBase64(vector: Int8Array): string {
  const bytes = new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
  return bytesToBase64(bytes);
}

export function decodeVectorBase64(value: string, dim: number): Int8Array | null {
  const bytes = base64ToBytes(value);
  if (!bytes || bytes.length !== dim) return null;
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new Int8Array(copy.buffer);
}

export function vectorRowToWire(row: RetrievalVectorRow): RetrievalWireVector {
  return {
    chunkId: row.chunkId,
    documentId: row.documentId,
    contentHash: row.contentHash,
    modelId: row.modelId,
    modelVersion: row.modelVersion,
    dim: row.dim,
    scale: row.scale,
    vector: encodeVectorBase64(row.vector),
  };
}

export function vectorRowFromWire(value: unknown): RetrievalVectorRow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.chunkId !== 'string' ||
    typeof row.documentId !== 'string' ||
    typeof row.contentHash !== 'string' ||
    typeof row.modelId !== 'string' ||
    typeof row.modelVersion !== 'string' ||
    typeof row.dim !== 'number' ||
    row.dim <= 0 ||
    typeof row.scale !== 'number' ||
    !Number.isFinite(row.scale) ||
    typeof row.vector !== 'string'
  ) {
    return null;
  }
  const vector = decodeVectorBase64(row.vector, row.dim);
  if (!vector) return null;
  return {
    chunkId: row.chunkId,
    documentId: row.documentId,
    contentHash: row.contentHash,
    modelId: row.modelId,
    modelVersion: row.modelVersion,
    dim: row.dim,
    scale: row.scale,
    vector,
  };
}

/** Web IndexedDB adapter over the v8 retrieval stores. */
export const webRetrievalStorage: RetrievalStorage = {
  async loadIndex() {
    const db = await openGooshDb();
    const tx = db.transaction(
      ['retrievalChunks', 'retrievalVectors', 'retrievalMeta'],
      'readonly',
    );
    const [chunks, vectors, metaRow] = await Promise.all([
      tx.objectStore('retrievalChunks').getAll(),
      tx.objectStore('retrievalVectors').getAll(),
      tx.objectStore('retrievalMeta').get('meta'),
    ]);
    await tx.done;
    return {
      meta: metaRow?.value ?? null,
      chunks,
      vectors,
    };
  },

  async replaceIndex({ meta, chunks, vectors }) {
    const db = await openGooshDb();
    const tx = db.transaction(
      ['retrievalChunks', 'retrievalVectors', 'retrievalMeta'],
      'readwrite',
    );
    const chunkStore = tx.objectStore('retrievalChunks');
    const vectorStore = tx.objectStore('retrievalVectors');
    const metaStore = tx.objectStore('retrievalMeta');
    await Promise.all([chunkStore.clear(), vectorStore.clear(), metaStore.clear()]);
    for (const chunk of chunks) void chunkStore.put(chunk);
    for (const vector of vectors) void vectorStore.put(vector);
    void metaStore.put({ key: 'meta', value: meta });
    await tx.done;
  },

  async applyDocumentUpdate(documentId, update) {
    const db = await openGooshDb();
    const tx = db.transaction(
      ['retrievalChunks', 'retrievalVectors', 'retrievalMeta'],
      'readwrite',
    );
    const chunkStore = tx.objectStore('retrievalChunks');
    const vectorStore = tx.objectStore('retrievalVectors');
    const metaStore = tx.objectStore('retrievalMeta');
    if (update.chunks !== undefined) {
      const existing = await chunkStore
        .index('byDocument')
        .getAllKeys(documentId);
      for (const key of existing) void chunkStore.delete(key);
      for (const chunk of update.chunks) void chunkStore.put(chunk);
    }
    for (const chunkId of update.deleteVectorIds ?? []) {
      void vectorStore.delete(chunkId);
    }
    for (const vector of update.upsertVectors ?? []) {
      void vectorStore.put(vector);
    }
    void metaStore.put({ key: 'meta', value: update.meta });
    await tx.done;
  },

  async removeDocument(documentId, meta) {
    const db = await openGooshDb();
    const tx = db.transaction(
      ['retrievalChunks', 'retrievalVectors', 'retrievalMeta'],
      'readwrite',
    );
    const chunkKeys = await tx
      .objectStore('retrievalChunks')
      .index('byDocument')
      .getAllKeys(documentId);
    for (const key of chunkKeys) {
      void tx.objectStore('retrievalChunks').delete(key);
    }
    const vectorKeys = await tx
      .objectStore('retrievalVectors')
      .index('byDocument')
      .getAllKeys(documentId);
    for (const key of vectorKeys) {
      void tx.objectStore('retrievalVectors').delete(key);
    }
    void tx.objectStore('retrievalMeta').put({ key: 'meta', value: meta });
    await tx.done;
  },

  async clear() {
    const db = await openGooshDb();
    const tx = db.transaction(
      ['retrievalChunks', 'retrievalVectors', 'retrievalMeta'],
      'readwrite',
    );
    await Promise.all([
      tx.objectStore('retrievalChunks').clear(),
      tx.objectStore('retrievalVectors').clear(),
      tx.objectStore('retrievalMeta').clear(),
    ]);
    await tx.done;
  },
};

/** Desktop SQLite adapter (same contract; vectors travel as base64 blobs). */
export const tauriRetrievalStorage: RetrievalStorage = {
  async loadIndex() {
    const raw = await retrievalLoadIndexNative();
    if (!raw) return { meta: null, chunks: [], vectors: [] };
    const vectors: RetrievalVectorRow[] = [];
    for (const wire of raw.vectors ?? []) {
      const row = vectorRowFromWire(wire);
      if (row) vectors.push(row);
    }
    return {
      meta: raw.meta && isValidRetrievalMeta(raw.meta) ? raw.meta : null,
      chunks: Array.isArray(raw.chunks) ? (raw.chunks as RetrievalChunk[]) : [],
      vectors,
    };
  },

  async replaceIndex({ meta, chunks, vectors }) {
    await retrievalReplaceIndexNative({
      meta,
      chunks,
      vectors: vectors.map(vectorRowToWire),
    });
  },

  async applyDocumentUpdate(documentId, update) {
    await retrievalApplyDocumentNative(documentId, {
      ...(update.chunks !== undefined ? { chunks: update.chunks } : {}),
      ...(update.upsertVectors !== undefined
        ? { upsertVectors: update.upsertVectors.map(vectorRowToWire) }
        : {}),
      ...(update.deleteVectorIds !== undefined
        ? { deleteVectorIds: update.deleteVectorIds }
        : {}),
      meta: update.meta,
    });
  },

  async removeDocument(documentId, meta) {
    await retrievalRemoveDocumentNative(documentId, meta);
  },

  async clear() {
    await retrievalClearIndexNative();
  },
};

/* ---------- In-memory adapter for tests and parity checks ---------- */

type StoredIndex =
  | { valid: true; meta: RetrievalMeta | null; chunks: Map<string, RetrievalChunk>; vectors: Map<string, RetrievalVectorRow> }
  | { valid: false; raw: unknown };

export interface MemoryRetrievalStorage extends RetrievalStorage {
  failNextSaves: number;
  failNextLoads: number;
  failNextUpdates: number;
  peek(): { meta: RetrievalMeta | null; chunks: RetrievalChunk[]; vectors: RetrievalVectorRow[] };
  replaceRaw(value: unknown): void;
  corruptVectors(documentId: string): void;
}

export function createMemoryRetrievalStorage(
  initial: RetrievalIndexData | null = null,
): MemoryRetrievalStorage {
  let stored: StoredIndex = initial
    ? {
        valid: true,
        meta: initial.meta ? structuredClone(initial.meta) : null,
        chunks: new Map(initial.chunks.map((chunk) => [chunk.id, structuredClone(chunk)])),
        vectors: new Map(
          initial.vectors.map((row) => [
            row.chunkId,
            structuredClone(row),
          ]),
        ),
      }
    : { valid: true, meta: null, chunks: new Map(), vectors: new Map() };

  const ensureValid = () => {
    if (!stored.valid) throw new Error('simulated corpus corruption');
    return stored;
  };
  const adapter: MemoryRetrievalStorage = {
    failNextSaves: 0,
    failNextLoads: 0,
    failNextUpdates: 0,
    async loadIndex() {
      if (adapter.failNextLoads > 0) {
        adapter.failNextLoads -= 1;
        throw new Error('simulated retrieval load failure');
      }
      if (!stored.valid) {
        // Invalid raw data is returned as-is so the service exercises its
        // corruption rebuild path.
        return {
          meta: null,
          chunks: [],
          vectors: [],
        };
      }
      return {
        meta: stored.meta ? structuredClone(stored.meta) : null,
        chunks: [...stored.chunks.values()].map((chunk) => structuredClone(chunk)),
        vectors: [...stored.vectors.values()].map((row) => structuredClone(row)),
      };
    },
    async replaceIndex(data) {
      if (adapter.failNextSaves > 0) {
        adapter.failNextSaves -= 1;
        throw new Error('simulated retrieval save failure');
      }
      stored = {
        valid: true,
        meta: structuredClone(data.meta),
        chunks: new Map(data.chunks.map((chunk) => [chunk.id, structuredClone(chunk)])),
        vectors: new Map(
          data.vectors.map((row) => [row.chunkId, structuredClone(row)]),
        ),
      };
    },
    async applyDocumentUpdate(documentId, update) {
      if (adapter.failNextUpdates > 0) {
        adapter.failNextUpdates -= 1;
        throw new Error('simulated retrieval update failure');
      }
      const current = ensureValid();
      if (update.chunks !== undefined) {
        for (const [id, chunk] of current.chunks) {
          if (chunk.documentId === documentId) current.chunks.delete(id);
        }
        for (const chunk of update.chunks) {
          current.chunks.set(chunk.id, structuredClone(chunk));
        }
      }
      for (const id of update.deleteVectorIds ?? []) {
        current.vectors.delete(id);
      }
      for (const row of update.upsertVectors ?? []) {
        current.vectors.set(row.chunkId, structuredClone(row));
      }
      current.meta = structuredClone(update.meta);
    },
    async removeDocument(documentId, meta) {
      const current = ensureValid();
      for (const [id, chunk] of current.chunks) {
        if (chunk.documentId === documentId) current.chunks.delete(id);
      }
      for (const [id, row] of current.vectors) {
        if (row.documentId === documentId) current.vectors.delete(id);
      }
      current.meta = structuredClone(meta);
    },
    async clear() {
      stored = { valid: true, meta: null, chunks: new Map(), vectors: new Map() };
    },
    peek() {
      if (!stored.valid) return { meta: null, chunks: [], vectors: [] };
      return {
        meta: stored.meta ? structuredClone(stored.meta) : null,
        chunks: [...stored.chunks.values()].map((chunk) => structuredClone(chunk)),
        vectors: [...stored.vectors.values()].map((row) => structuredClone(row)),
      };
    },
    replaceRaw(value) {
      stored = { valid: false, raw: value };
    },
    corruptVectors(documentId) {
      if (!stored.valid) return;
      for (const row of stored.vectors.values()) {
        if (row.documentId === documentId) {
          row.vector = new Int8Array(row.dim + 3);
        }
      }
    },
  };
  return adapter;
}

export function defaultRetrievalStorage(): RetrievalStorage {
  return isTauriRuntime() ? tauriRetrievalStorage : webRetrievalStorage;
}
