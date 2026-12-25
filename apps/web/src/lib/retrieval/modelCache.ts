import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { sha256Hex } from '../hash';
import {
  EMBEDDING_MODEL_SPEC,
  expectedModelFiles,
  type ModelFileExpectation,
} from './modelSpec';
import type { EmbeddingModelSpec } from './types';

export const MODEL_DB_NAME = 'goosh-retrieval-model';
const MODEL_DB_VERSION = 1;

export interface CachedModelFile {
  url: string;
  bytes: ArrayBuffer;
  size: number;
  /** Expected sha256 for pinned model files; null for derived runtime assets. */
  sha256: string | null;
  updatedAt: number;
}

interface ModelDbSchema extends DBSchema {
  files: { key: string; value: CachedModelFile };
}

let modelDbPromise: Promise<IDBPDatabase<ModelDbSchema>> | null = null;

function openModelDb(): Promise<IDBPDatabase<ModelDbSchema>> {
  if (!modelDbPromise) {
    modelDbPromise = openDB<ModelDbSchema>(MODEL_DB_NAME, MODEL_DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('files')) {
          db.createObjectStore('files', { keyPath: 'url' });
        }
      },
    }).catch((error) => {
      modelDbPromise = null;
      throw error;
    });
  }
  return modelDbPromise;
}

export async function getCachedModelFile(
  url: string,
): Promise<CachedModelFile | undefined> {
  const db = await openModelDb();
  return db.get('files', url);
}

export async function putCachedModelFile(file: CachedModelFile): Promise<void> {
  const db = await openModelDb();
  await db.put('files', file);
}

export async function deleteCachedModelFile(url: string): Promise<void> {
  const db = await openModelDb();
  await db.delete('files', url);
}

export async function clearCachedModelFiles(): Promise<void> {
  if (modelDbPromise) {
    const db = await modelDbPromise.catch(() => null);
    if (db) db.close();
    modelDbPromise = null;
  }
  if (typeof indexedDB === 'undefined') return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const request = indexedDB.deleteDatabase(MODEL_DB_NAME);
  request.onsuccess = () => resolve();
  request.onerror = () => resolve();
  request.onblocked = () => resolve();
  await promise;
}

/** Test helper: drops the cached promise without touching persistent rows. */
export function resetModelCacheHandleForTests(): void {
  if (modelDbPromise) {
    void modelDbPromise.then((db) => db.close()).catch(() => undefined);
  }
  modelDbPromise = null;
}

function expectationForUrl(
  url: string,
  spec: EmbeddingModelSpec,
): ModelFileExpectation | undefined {
  return expectedModelFiles(spec).find((file) => file.url === url);
}

function contentTypeForUrl(url: string): string {
  if (url.endsWith('.json')) return 'application/json';
  if (url.endsWith('.mjs') || url.endsWith('.js')) return 'text/javascript';
  if (url.endsWith('.wasm')) return 'application/wasm';
  return 'application/octet-stream';
}

/**
 * True only when every pinned model file exists locally with the expected
 * byte size. Content hashes are verified when the files are read for loading,
 * so local cache corruption is detected before inference.
 */
export async function hasCompleteModelCache(
  spec: EmbeddingModelSpec = EMBEDDING_MODEL_SPEC,
): Promise<boolean> {
  try {
    for (const file of expectedModelFiles(spec)) {
      const cached = await getCachedModelFile(file.url);
      if (!cached || cached.size !== file.size || cached.bytes.byteLength !== file.size) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Web Cache-compatible interface consumed by transformers.js. Model files are
 * verified (size + pinned SHA-256) before being persisted; corrupt entries are
 * evicted instead of being served.
 */
export function createModelResponseCache(
  spec: EmbeddingModelSpec = EMBEDDING_MODEL_SPEC,
): {
  match(request: string): Promise<Response | undefined>;
  put(
    request: string,
    response: Response,
    progressCallback?: (data: {
      progress: number;
      loaded: number;
      total: number;
    }) => void,
  ): Promise<void>;
  delete(request: string): Promise<boolean>;
} {
  return {
    async match(request: string) {
      const cached = await getCachedModelFile(request);
      if (!cached) return undefined;
      const expected = expectationForUrl(request, spec);
      if (expected) {
        let intact =
          cached.size === expected.size &&
          cached.bytes.byteLength === expected.size;
        if (intact) {
          try {
            intact = (await sha256Hex(cached.bytes)) === expected.sha256;
          } catch {
            intact = false;
          }
        }
        if (!intact) {
          await deleteCachedModelFile(request);
          return undefined;
        }
      }
      return new Response(cached.bytes.slice(0), {
        status: 200,
        headers: {
          'content-length': String(cached.size),
          'content-type': contentTypeForUrl(request),
        },
      });
    },
    async put(request, response) {
      const buffer = await response.arrayBuffer();
      const expected = expectationForUrl(request, spec);
      if (expected) {
        if (buffer.byteLength !== expected.size) {
          throw new Error(
            `Model file ${expected.path} was ${buffer.byteLength} bytes, expected ${expected.size}.`,
          );
        }
        const digest = await sha256Hex(buffer);
        if (digest !== expected.sha256) {
          throw new Error(
            `Model file ${expected.path} failed its integrity check.`,
          );
        }
      }
      await putCachedModelFile({
        url: request,
        bytes: buffer,
        size: buffer.byteLength,
        sha256: expected?.sha256 ?? null,
        updatedAt: Date.now(),
      });
    },
    async delete(request) {
      try {
        await deleteCachedModelFile(request);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export interface ModelCacheAdapter {
  hasCompleteModelCache(): Promise<boolean>;
  clearModelCache(): Promise<void>;
}

export const indexedDbModelCache: ModelCacheAdapter = {
  hasCompleteModelCache: () => hasCompleteModelCache(),
  clearModelCache: clearCachedModelFiles,
};
