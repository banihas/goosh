import { fnv1a32 } from '../hash';
import {
  EMBEDDING_MODEL_SPEC,
  modelDisplaySize,
} from './modelSpec';
import { indexedDbModelCache, type ModelCacheAdapter } from './modelCache';
import { normalizeVector } from './vectors';
import type { EmbeddingModelSpec } from './types';

export { modelDisplaySize };

export interface EmbedderProgress {
  phase: 'download' | 'load';
  file?: string;
  loaded: number;
  total: number;
  progress: number;
}

export interface EmbedOptions {
  signal?: AbortSignal;
  onBatch?: (done: number, total: number) => void;
  batchSize?: number;
}

/** Injectable embedding provider: real worker or deterministic test double. */
export interface Embedder {
  readonly modelId: string;
  readonly modelVersion: string;
  readonly dim: number;
  embed(texts: string[], options?: EmbedOptions): Promise<Float32Array[]>;
  dispose(): void;
}

export interface ModelManagerSnapshot {
  state: 'disabled' | 'downloading' | 'loading' | 'enabled' | 'error';
  cached: boolean;
  loadedBytes: number;
  totalBytes: number;
  progress: number;
  device: string | null;
  error: string | null;
  modelId: string;
  modelVersion: string;
  dim: number;
}

export interface ModelManagerLike {
  getSnapshot(): ModelManagerSnapshot;
  subscribe(listener: () => void): () => void;
  detectCached(): Promise<boolean>;
  enable(options?: { allowRemote?: boolean; auto?: boolean }): Promise<Embedder | null>;
  cancel(): void;
  removeModel(): Promise<void>;
  getEmbedder(): Embedder | null;
  reportEmbedError(message: string): void;
}

/* ---------- Deterministic local test embedder ---------- */

function tokenizeForEmbedding(text: string): string[] {
  return (
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Hashed bag-of-words embedder for tests and benchmarks. Documents sharing
 * query tokens produce a positive cosine; identical text always produces the
 * identical unit vector. No network or model download is involved.
 */
export function createDeterministicEmbedder(options: {
  dim?: number;
  modelId?: string;
  modelVersion?: string;
} = {}): Embedder {
  const dim = Math.max(8, Math.floor(options.dim ?? EMBEDDING_MODEL_SPEC.dim));
  const modelId = options.modelId ?? 'test-deterministic-embedder';
  const modelVersion = options.modelVersion ?? `v1-${dim}`;
  return {
    modelId,
    modelVersion,
    dim,
    async embed(texts, embedOptions) {
      const total = texts.length;
      const vectors: Float32Array[] = [];
      for (let index = 0; index < total; index += 1) {
        if (embedOptions?.signal?.aborted) {
          const error = new Error('Embedding cancelled.');
          error.name = 'AbortError';
          throw error;
        }
        const tokens = tokenizeForEmbedding(texts[index]);
        const vector = new Float32Array(dim);
        if (tokens.length > 0) {
          const weights = new Map<string, number>();
          for (const token of tokens) {
            weights.set(token, (weights.get(token) ?? 0) + 1);
          }
          for (const [token, count] of weights) {
            const rand = mulberry32(fnv1a32(token));
            const weight = 1 + Math.log(count);
            for (let i = 0; i < dim; i += 1) {
              vector[i] += (rand() * 2 - 1) * weight;
            }
          }
        } else {
          vector[0] = 1;
        }
        vectors.push(normalizeVector(vector));
        embedOptions?.onBatch?.(index + 1, total);
      }
      return vectors;
    },
    dispose() {
      // Stateless.
    },
  };
}

/* ---------- Worker client ---------- */

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: { message?: string } | ErrorEvent) => void) | null;
}

export interface WorkerEmbedderLike extends Embedder {
  load(
    allowRemote: boolean,
    options: {
      signal?: AbortSignal;
      onProgress?: (progress: EmbedderProgress) => void;
    },
  ): Promise<{ modelId: string; modelVersion: string; dim: number; device: string }>;
}

interface PendingRequest {
  kind: 'load' | 'embed';
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: EmbedderProgress) => void;
  onBatch?: (done: number, total: number) => void;
}

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/**
 * Main-thread client for the lazy inference worker. Handles progress,
 * batched embedding, cancellation (via worker termination), and errors
 * without ever touching the model from the UI thread.
 */
export class WorkerEmbedder implements WorkerEmbedderLike {
  readonly modelId: string;
  readonly modelVersion: string;
  readonly dim: number;
  private worker: WorkerLike | null = null;
  private pending = new Map<number, PendingRequest>();
  private nextRequestId = 1;
  private loaded = false;
  private disposed = false;
  private readonly spec: EmbeddingModelSpec;
  private readonly workerFactory: () => WorkerLike;

  constructor(options: {
    spec?: EmbeddingModelSpec;
    workerFactory?: () => WorkerLike;
  } = {}) {
    this.spec = options.spec ?? EMBEDDING_MODEL_SPEC;
    this.modelId = this.spec.id;
    this.modelVersion = this.spec.version;
    this.dim = this.spec.dim;
    this.workerFactory = options.workerFactory ?? defaultWorkerFactory;
  }

  private ensureWorker(): WorkerLike {
    if (this.worker && !this.disposed) return this.worker;
    const worker = this.workerFactory();
    worker.onmessage = (event: MessageEvent) => {
      this.handleMessage(event.data as Record<string, unknown>);
    };
    worker.onerror = (event) => {
      const message =
        (event as { message?: string }).message ||
        'The embedding worker crashed.';
      this.failAll(new Error(message));
    };
    this.worker = worker;
    this.disposed = false;
    return worker;
  }

  private handleMessage(message: Record<string, unknown>): void {
    const id = typeof message?.id === 'number' ? message.id : -1;
    const pending = this.pending.get(id);
    switch (message?.type) {
      case 'progress': {
        if (!pending) return;
        pending.onProgress?.({
          phase: message.phase === 'load' ? 'load' : 'download',
          file: typeof message.file === 'string' ? message.file : undefined,
          loaded: Number(message.loaded ?? 0),
          total: Number(message.total ?? 0),
          progress: Number(message.progress ?? 0),
        });
        return;
      }
      case 'batch': {
        if (!pending) return;
        pending.onBatch?.(Number(message.done ?? 0), Number(message.total ?? 0));
        return;
      }
      case 'ready': {
        if (!pending) return;
        this.pending.delete(id);
        this.loaded = true;
        pending.resolve({
          modelId: String(message.modelId ?? this.spec.id),
          modelVersion: String(message.modelVersion ?? this.spec.version),
          dim: Number(message.dim ?? this.spec.dim),
          device: String(message.device ?? 'wasm'),
        });
        return;
      }
      case 'result': {
        if (!pending) return;
        this.pending.delete(id);
        const buffers = Array.isArray(message.vectors)
          ? (message.vectors as ArrayBuffer[])
          : [];
        pending.resolve(
          buffers.map((buffer) => new Float32Array(buffer)),
        );
        return;
      }
      case 'error': {
        if (!pending) return;
        this.pending.delete(id);
        pending.reject(
          new Error(
            typeof message.message === 'string' && message.message.trim()
              ? message.message
              : 'The embedding model failed.',
          ),
        );
        return;
      }
      default:
        return;
    }
  }

  private failAll(error: Error): void {
    const queued = [...this.pending.values()];
    this.pending.clear();
    for (const entry of queued) entry.reject(error);
  }

  private send(
    kind: 'load' | 'embed',
    payload: Record<string, unknown>,
    options: {
      signal?: AbortSignal;
      onProgress?: (progress: EmbedderProgress) => void;
      onBatch?: (done: number, total: number) => void;
    },
  ): Promise<unknown> {
    if (this.disposed) {
      return Promise.reject(abortError('The embedding model was removed.'));
    }
    if (options.signal?.aborted) {
      return Promise.reject(abortError('Cancelled.'));
    }
    const worker = this.ensureWorker();
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const onAbort = () => {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      pending.reject(abortError('Cancelled.'));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    this.pending.set(id, {
      kind,
      resolve: (value) => {
        options.signal?.removeEventListener('abort', onAbort);
        resolve(value);
      },
      reject: (error) => {
        options.signal?.removeEventListener('abort', onAbort);
        reject(error);
      },
      onProgress: options.onProgress,
      onBatch: options.onBatch,
    });
    worker.postMessage({ ...payload, id, type: kind });
    return promise;
  }

  async load(
    allowRemote: boolean,
    options: {
      signal?: AbortSignal;
      onProgress?: (progress: EmbedderProgress) => void;
    } = {},
  ): Promise<{ modelId: string; modelVersion: string; dim: number; device: string }> {
    const result = (await this.send(
      'load',
      { spec: this.spec, allowRemote },
      options,
    )) as { modelId: string; modelVersion: string; dim: number; device: string };
    this.loaded = true;
    return result;
  }

  async embed(texts: string[], options: EmbedOptions = {}): Promise<Float32Array[]> {
    if (!this.loaded) throw new Error('The embedding model is not loaded.');
    if (texts.length === 0) return [];
    const vectors = (await this.send(
      'embed',
      { texts, batchSize: options.batchSize ?? 8 },
      options,
    )) as Float32Array[];
    return vectors;
  }

  /** Terminates the worker immediately, cancelling any in-flight load/embed. */
  dispose(): void {
    this.disposed = true;
    this.loaded = false;
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
    this.failAll(abortError('The embedding worker was stopped.'));
  }
}

function defaultWorkerFactory(): WorkerLike {
  return new Worker(new URL('./embed.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

/* ---------- Model lifecycle manager ---------- */

export interface ModelManagerOptions {
  spec?: EmbeddingModelSpec;
  /** Creates the lazy worker embedder; tests inject a mock worker. */
  embedderFactory?: () => WorkerEmbedderLike;
  /** Already-loaded embedder (fast path for deterministic tests). */
  staticEmbedder?: Embedder;
  cache?: ModelCacheAdapter;
}

export class RetrievalModelManager implements ModelManagerLike {
  private readonly spec: EmbeddingModelSpec;
  private readonly cache: ModelCacheAdapter;
  private readonly embedderFactory: () => WorkerEmbedderLike;
  private readonly staticEmbedder: Embedder | null;
  private snapshot: ModelManagerSnapshot;
  private listeners = new Set<() => void>();
  private embedder: Embedder | null = null;
  private activeWorker: WorkerEmbedderLike | null = null;
  private enablePromise: Promise<Embedder | null> | null = null;
  private cancelRequested = false;

  constructor(options: ModelManagerOptions = {}) {
    this.spec = options.spec ?? EMBEDDING_MODEL_SPEC;
    this.cache = options.cache ?? indexedDbModelCache;
    this.staticEmbedder = options.staticEmbedder ?? null;
    this.embedderFactory =
      options.embedderFactory ??
      (() => new WorkerEmbedder({ spec: this.spec }));
    this.snapshot = {
      state: options.staticEmbedder ? 'enabled' : 'disabled',
      cached: Boolean(options.staticEmbedder),
      loadedBytes: options.staticEmbedder ? this.spec.sizeBytes : 0,
      totalBytes: this.spec.sizeBytes,
      progress: options.staticEmbedder ? 1 : 0,
      device: options.staticEmbedder ? 'wasm' : null,
      error: null,
      modelId: this.spec.id,
      modelVersion: this.spec.version,
      dim: this.spec.dim,
    };
    this.embedder = options.staticEmbedder ?? null;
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

  private publish(patch: Partial<ModelManagerSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  async detectCached(): Promise<boolean> {
    if (this.staticEmbedder) {
      this.publish({ cached: true });
      return true;
    }
    let cached = false;
    try {
      cached = await this.cache.hasCompleteModelCache();
    } catch {
      cached = false;
    }
    if (this.snapshot.cached !== cached) this.publish({ cached });
    return cached;
  }

  async enable(options: { allowRemote?: boolean; auto?: boolean } = {}): Promise<Embedder | null> {
    if (this.snapshot.state === 'enabled' && this.embedder) return this.embedder;
    if (this.enablePromise) return this.enablePromise;
    const allowRemote = options.allowRemote ?? true;
    const auto = options.auto ?? false;
    this.enablePromise = this.enableInternal(allowRemote, auto);
    try {
      return await this.enablePromise;
    } finally {
      this.enablePromise = null;
    }
  }

  private async enableInternal(
    allowRemote: boolean,
    auto: boolean,
  ): Promise<Embedder | null> {
    this.cancelRequested = false;
    if (this.staticEmbedder) {
      this.embedder = this.staticEmbedder;
      this.publish({
        state: 'enabled',
        cached: true,
        loadedBytes: this.spec.sizeBytes,
        totalBytes: this.spec.sizeBytes,
        progress: 1,
        device: 'wasm',
        error: null,
      });
      return this.embedder;
    }
    if (!auto) {
      // Reflect the user's click immediately, before any cache probe yields.
      this.publish({
        state: 'downloading',
        loadedBytes: 0,
        totalBytes: this.spec.sizeBytes,
        progress: 0,
        device: null,
        error: null,
      });
    }
    const cached = await this.detectCached();
    if (this.cancelRequested) {
      this.cancelRequested = false;
      this.publish({ state: 'disabled', progress: 0, loadedBytes: 0, error: null });
      return null;
    }
    if (auto && !cached) return null;
    const effectiveAllowRemote = allowRemote && !(auto && cached);
    const startingFromCache = cached && !effectiveAllowRemote;
    this.publish({
      state: startingFromCache ? 'loading' : 'downloading',
      loadedBytes: startingFromCache ? this.spec.sizeBytes : 0,
      totalBytes: this.spec.sizeBytes,
      progress: startingFromCache ? 1 : 0,
      device: null,
      error: null,
    });
    const worker = this.embedderFactory();
    this.activeWorker = worker;
    try {
      const info = await worker.load(effectiveAllowRemote, {
        onProgress: (progress) => {
          if (this.cancelRequested) return;
          this.publish({
            state: progress.phase === 'load' ? 'loading' : 'downloading',
            loadedBytes:
              progress.phase === 'load'
                ? this.spec.sizeBytes
                : Math.max(0, Math.min(this.spec.sizeBytes, progress.loaded)),
            totalBytes: this.spec.sizeBytes,
            progress:
              progress.phase === 'load'
                ? 1
                : Math.max(0, Math.min(1, progress.progress)),
            error: null,
          });
        },
      });
      if (this.cancelRequested) {
        worker.dispose();
        this.activeWorker = null;
        this.publish({ state: 'disabled', progress: 0, loadedBytes: 0, error: null });
        return null;
      }
      this.embedder = worker;
      this.activeWorker = null;
      this.publish({
        state: 'enabled',
        cached: true,
        loadedBytes: this.spec.sizeBytes,
        totalBytes: this.spec.sizeBytes,
        progress: 1,
        device: info.device,
        error: null,
      });
      return worker;
    } catch (error) {
      worker.dispose();
      this.activeWorker = null;
      if (this.cancelRequested) {
        this.cancelRequested = false;
        this.publish({
          state: 'disabled',
          progress: 0,
          loadedBytes: 0,
          error: null,
        });
        return null;
      }
      const message =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : 'The embedding model could not be loaded.';
      this.publish({
        state: 'error',
        error: message,
        device: null,
      });
      return null;
    }
  }

  /** Cancels an in-flight download or load; the cache keeps completed files. */
  cancel(): void {
    this.cancelRequested = true;
    if (this.activeWorker) {
      this.activeWorker.dispose();
      this.activeWorker = null;
    }
    this.publish({
      state: 'disabled',
      loadedBytes: 0,
      progress: 0,
      device: null,
      error: null,
    });
  }

  async removeModel(): Promise<void> {
    this.cancelRequested = true;
    if (this.activeWorker) {
      this.activeWorker.dispose();
      this.activeWorker = null;
    }
    if (this.embedder) {
      this.embedder.dispose();
      this.embedder = null;
    }
    try {
      await this.cache.clearModelCache();
    } catch {
      // Clearing a cache that cannot be opened is already empty.
    }
    this.cancelRequested = false;
    this.publish({
      state: 'disabled',
      cached: false,
      loadedBytes: 0,
      totalBytes: this.spec.sizeBytes,
      progress: 0,
      device: null,
      error: null,
    });
  }

  getEmbedder(): Embedder | null {
    return this.snapshot.state === 'enabled' ? this.embedder : null;
  }

  reportEmbedError(message: string): void {
    const worker = this.embedder;
    this.embedder = null;
    if (worker) worker.dispose();
    this.publish({
      state: 'error',
      error: message || 'Embedding failed.',
      device: null,
    });
  }
}
