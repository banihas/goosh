import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  RetrievalModelManager,
  WorkerEmbedder,
  createDeterministicEmbedder,
  type WorkerEmbedderLike,
  type WorkerLike,
} from '../lib/retrieval/model';
import {
  clearCachedModelFiles,
  createModelResponseCache,
  hasCompleteModelCache,
  putCachedModelFile,
  resetModelCacheHandleForTests,
} from '../lib/retrieval/modelCache';
import {
  EMBEDDING_MODEL_SPEC,
  MODEL_REMOTE_HOST,
  expectedModelFiles,
  modelDisplaySize,
  modelFileUrl,
  modelRemotePathTemplate,
} from '../lib/retrieval/modelSpec';
import { sha256Hex } from '../lib/hash';
import type { EmbeddingModelSpec } from '../lib/retrieval/types';

async function tick(): Promise<void> {
  // Flush the handful of chained microtasks used by the async cache/load mocks
  // without binding the test to wall-clock time.
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

class MockWorker implements WorkerLike {
  posted: Array<Record<string, unknown>> = [];
  terminated = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: { message?: string } | ErrorEvent) => void) | null = null;

  postMessage(message: unknown): void {
    this.posted.push(message as Record<string, unknown>);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(data: Record<string, unknown>): void {
    this.onmessage?.({ data } as MessageEvent);
  }

  crash(message: string): void {
    this.onerror?.({ message });
  }
}

function vectorBuffer(values: number[]): ArrayBuffer {
  const vec = new Float32Array(values);
  return vec.buffer;
}

describe('deterministic test embedder', () => {
  it('produces deterministic normalized vectors with token overlap similarity', async () => {
    const embedder = createDeterministicEmbedder({ dim: 48 });
    const texts = [
      'graph retrieval notes about embeddings',
      'graph retrieval notes about embeddings',
      'graph retrieval passages and vectors',
      'banana smoothie recipe with yogurt',
    ];
    const first = await embedder.embed(texts);
    const second = await embedder.embed(texts);
    expect(first).toEqual(second);
    expect(first[0]).toEqual(first[1]);
    for (const vector of first) {
      expect(vector).toHaveLength(48);
      const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
      expect(norm).toBeCloseTo(1, 4);
    }
    const dot = (a: Float32Array, b: Float32Array) =>
      a.reduce((sum, value, index) => sum + value * b[index], 0);
    expect(dot(first[0], first[2])).toBeGreaterThan(dot(first[0], first[3]));
    expect(embedder.modelId).toBe('test-deterministic-embedder');
    expect(embedder.dim).toBe(48);
  });

  it('respects abort signals and reports batch progress', async () => {
    const embedder = createDeterministicEmbedder({ dim: 16 });
    const progress: Array<[number, number]> = [];
    await embedder.embed(['one', 'two', 'three'], {
      onBatch: (done, total) => progress.push([done, total]),
    });
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      embedder.embed(['four'], { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('worker embedder protocol', () => {
  it('loads the pinned model with progress and returns normalized batch vectors', async () => {
    const worker = new MockWorker();
    const embedder = new WorkerEmbedder({ workerFactory: () => worker });
    const progress: Array<{ phase: string; progress: number }> = [];
    const loadPromise = embedder.load(true, {
      onProgress: (event) => progress.push({ phase: event.phase, progress: event.progress }),
    });
    expect(worker.posted[0]).toMatchObject({
      type: 'load',
      allowRemote: true,
      spec: EMBEDDING_MODEL_SPEC,
    });
    const loadId = worker.posted[0].id as number;
    worker.emit({ type: 'progress', id: loadId, phase: 'download', loaded: 10, total: 20, progress: 0.5 });
    worker.emit({ type: 'progress', id: loadId, phase: 'load', loaded: 20, total: 20, progress: 1 });
    worker.emit({ type: 'ready', id: loadId, modelId: EMBEDDING_MODEL_SPEC.id, modelVersion: EMBEDDING_MODEL_SPEC.version, dim: 384, device: 'wasm' });
    await expect(loadPromise).resolves.toMatchObject({
      modelId: EMBEDDING_MODEL_SPEC.id,
      dim: 384,
      device: 'wasm',
    });
    expect(progress).toEqual([
      { phase: 'download', progress: 0.5 },
      { phase: 'load', progress: 1 },
    ]);

    const batches: Array<[number, number]> = [];
    const embedPromise = embedder.embed(['a', 'b'], {
      onBatch: (done, total) => batches.push([done, total]),
    });
    const request = worker.posted[1];
    expect(request).toMatchObject({ type: 'embed', texts: ['a', 'b'] });
    const requestId = request.id as number;
    worker.emit({ type: 'batch', id: requestId, done: 1, total: 2 });
    worker.emit({
      type: 'result',
      id: requestId,
      dim: 2,
      vectors: [vectorBuffer([1, 0]), vectorBuffer([0, 1])],
    });
    const vectors = await embedPromise;
    expect(vectors).toHaveLength(2);
    expect(Array.from(vectors[0])).toEqual([1, 0]);
    expect(Array.from(vectors[1])).toEqual([0, 1]);
    expect(batches).toEqual([[1, 2]]);
    expect(embedder.modelId).toBe(EMBEDDING_MODEL_SPEC.id);
    expect(embedder.dim).toBe(384);
  });

  it('surfaces worker errors, abort signals, and disposal as rejections', async () => {
    const worker = new MockWorker();
    const embedder = new WorkerEmbedder({ workerFactory: () => worker });
    const loadPromise = embedder.load(true);
    const loadId = worker.posted[0].id as number;
    worker.emit({ type: 'error', id: loadId, message: 'download failed' });
    await expect(loadPromise).rejects.toThrow('download failed');

    // Worker crashes reject all in-flight requests.
    const second = embedder.load(true);
    const secondId = worker.posted[1].id as number;
    worker.crash('worker crashed');
    await expect(second).rejects.toThrow('worker crashed');
    expect(secondId).toBeGreaterThan(loadId);

    // Cancellation via AbortSignal rejects only that request.
    const third = embedder.load(true);
    await expect(embedder.embed(['x'])).rejects.toThrow('not loaded');

    // Dispose terminates the worker immediately and rejects pending calls.
    const fourth = embedder.load(true);
    embedder.dispose();
    await expect(fourth).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminated).toBe(true);
    await expect(third).rejects.toBeTruthy();

    const abortWorker = new MockWorker();
    const abortEmbedder = new WorkerEmbedder({ workerFactory: () => abortWorker });
    const pendingLoad = abortEmbedder.load(true);
    const abortId = abortWorker.posted[0].id as number;
    abortWorker.emit({ type: 'ready', id: abortId, modelId: 'm', modelVersion: 'v', dim: 4, device: 'wasm' });
    await pendingLoad;
    const controller = new AbortController();
    const embedPending = abortEmbedder.embed(['hello'], { signal: controller.signal });
    controller.abort();
    await expect(embedPending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

function fakeWorkerEmbedder(options: {
  cache?: { hasCompleteModelCache(): Promise<boolean>; clearModelCache(): Promise<void> };
} = {}): {
  worker: WorkerEmbedderLike & { disposed: boolean; allowRemote: boolean | null };
  emitProgress: (progress: { phase: 'download' | 'load'; loaded: number; total: number; progress: number }) => void;
  resolveLoad: () => void;
  rejectLoad: (message: string) => void;
} {
  let resolveLoad: (() => void) | null = null;
  let rejectLoad: ((error: Error) => void) | null = null;
  let onProgress: ((progress: { phase: 'download' | 'load'; loaded: number; total: number; progress: number }) => void) | null = null;
  const worker: WorkerEmbedderLike & { disposed: boolean; allowRemote: boolean | null } = {
    modelId: EMBEDDING_MODEL_SPEC.id,
    modelVersion: EMBEDDING_MODEL_SPEC.version,
    dim: EMBEDDING_MODEL_SPEC.dim,
    disposed: false,
    allowRemote: null,
    async load(allowRemote, loadOptions) {
      worker.allowRemote = allowRemote;
      onProgress = loadOptions.onProgress ?? null;
      const { promise, resolve, reject } = Promise.withResolvers<{
        modelId: string;
        modelVersion: string;
        dim: number;
        device: string;
      }>();
      resolveLoad = () =>
        resolve({
          modelId: EMBEDDING_MODEL_SPEC.id,
          modelVersion: EMBEDDING_MODEL_SPEC.version,
          dim: EMBEDDING_MODEL_SPEC.dim,
          device: 'wasm',
        });
      rejectLoad = reject;
      void options;
      return promise;
    },
    async embed(texts) {
      return texts.map(() => new Float32Array([1, 0, 0, 0]));
    },
    dispose() {
      worker.disposed = true;
      rejectLoad?.(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
    },
  };
  return {
    worker,
    emitProgress: (progress) => onProgress?.(progress),
    resolveLoad: () => resolveLoad?.(),
    rejectLoad: (message) => rejectLoad?.(new Error(message)),
  };
}

describe('retrieval model manager', () => {
  it('never downloads automatically, reports progress, and clears cache on removal', async () => {
    let cleared = 0;
    let cached = false;
    const cache = {
      hasCompleteModelCache: async () => cached,
      clearModelCache: async () => {
        cleared += 1;
        cached = false;
      },
    };
    let created = 0;
    let fake = fakeWorkerEmbedder({ cache });
    const manager = new RetrievalModelManager({
      cache,
      embedderFactory: () => {
        created += 1;
        return fake.worker;
      },
    });
    expect(manager.getSnapshot()).toMatchObject({
      state: 'disabled',
      cached: false,
      progress: 0,
      modelId: EMBEDDING_MODEL_SPEC.id,
      dim: EMBEDDING_MODEL_SPEC.dim,
    });
    const updates: string[] = [];
    manager.subscribe(() => updates.push(manager.getSnapshot().state));

    // Auto load with no cached model does nothing and never constructs a worker.
    expect(await manager.enable({ allowRemote: false, auto: true })).toBeNull();
    expect(created).toBe(0);
    expect(manager.getSnapshot().state).toBe('disabled');

    const enablePromise = manager.enable();
    expect(manager.getSnapshot().state).toBe('downloading');
    await tick();
    expect(fake.worker.allowRemote).toBe(true);
    fake.emitProgress({ phase: 'download', loaded: 100, total: 1000, progress: 0.1 });
    expect(manager.getSnapshot()).toMatchObject({ state: 'downloading', progress: 0.1, loadedBytes: 100 });
    fake.emitProgress({ phase: 'load', loaded: 1000, total: 1000, progress: 1 });
    expect(manager.getSnapshot().state).toBe('loading');
    fake.resolveLoad();
    const embedder = await enablePromise;
    expect(embedder).toBe(fake.worker);
    expect(manager.getSnapshot()).toMatchObject({
      state: 'enabled',
      cached: true,
      progress: 1,
      device: 'wasm',
      error: null,
    });
    expect(created).toBe(1);
    // Second enable returns the loaded embedder without recreating it.
    expect(await manager.enable()).toBe(fake.worker);
    expect(created).toBe(1);
    expect(updates).toContain('downloading');
    expect(updates).toContain('loading');
    expect(updates).toContain('enabled');

    await manager.removeModel();
    expect(cleared).toBe(1);
    expect(fake.worker.disposed).toBe(true);
    expect(manager.getEmbedder()).toBeNull();
    expect(manager.getSnapshot()).toMatchObject({
      state: 'disabled',
      cached: false,
      progress: 0,
      error: null,
    });

    // Auto load from a complete cache never allows remote downloads.
    cached = true;
    fake = fakeWorkerEmbedder({ cache });
    const cachedManager = new RetrievalModelManager({
      cache,
      embedderFactory: () => fake.worker,
    });
    expect(await cachedManager.detectCached()).toBe(true);
    const cachedLoad = cachedManager.enable({ allowRemote: false, auto: true });
    await tick();
    expect(fake.worker.allowRemote).toBe(false);
    fake.resolveLoad();
    expect(await cachedLoad).not.toBeNull();
    expect(cachedManager.getSnapshot().state).toBe('enabled');
  });

  it('handles cancellation and load failures without crashing', async () => {
    const cache = {
      hasCompleteModelCache: async () => false,
      clearModelCache: async () => undefined,
    };
    const failing = fakeWorkerEmbedder();
    const manager = new RetrievalModelManager({
      cache,
      embedderFactory: () => failing.worker,
    });
    const failingEnable = manager.enable();
    await tick();
    failing.rejectLoad('network unavailable while downloading weights');
    expect(await failingEnable).toBeNull();
    expect(failing.worker.disposed).toBe(true);
    expect(manager.getSnapshot()).toMatchObject({
      state: 'error',
      error: 'network unavailable while downloading weights',
    });

    const cancelling = fakeWorkerEmbedder();
    const cancelManager = new RetrievalModelManager({
      cache,
      embedderFactory: () => cancelling.worker,
    });
    const cancelPromise = cancelManager.enable();
    expect(cancelManager.getSnapshot().state).toBe('downloading');
    await tick();
    cancelManager.cancel();
    await tick();
    expect(cancelManager.getSnapshot()).toMatchObject({
      state: 'disabled',
      progress: 0,
      error: null,
    });
    expect(cancelling.worker.disposed).toBe(true);
    expect(await cancelPromise).toBeNull();
  });

  it('reports embed errors and exposes the model descriptor helpers', () => {
    const cache = {
      hasCompleteModelCache: async () => false,
      clearModelCache: async () => undefined,
    };
    const manager = new RetrievalModelManager({
      cache,
      staticEmbedder: createDeterministicEmbedder({ dim: 8 }),
    });
    expect(manager.getSnapshot().state).toBe('enabled');
    manager.reportEmbedError('dimension mismatch');
    expect(manager.getSnapshot()).toMatchObject({
      state: 'error',
      error: 'dimension mismatch',
    });
    expect(manager.getEmbedder()).toBeNull();
    expect(modelDisplaySize(EMBEDDING_MODEL_SPEC.sizeBytes)).toBe('23 MB');
    expect(EMBEDDING_MODEL_SPEC.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(EMBEDDING_MODEL_SPEC.dim).toBe(384);
    // transformers.js v4 drops `revision` while discovering pipeline files,
    // so the pinned revision lives inside the remote path template itself.
    const template = modelRemotePathTemplate();
    expect(template).toContain(EMBEDDING_MODEL_SPEC.revision);
    expect(template).not.toContain('{revision}');
    expect(
      `${MODEL_REMOTE_HOST}${template.replace('{model}', EMBEDDING_MODEL_SPEC.id)}config.json`,
    ).toBe(modelFileUrl('config.json'));
    expect(modelFileUrl('onnx/model_quantized.onnx')).toContain(
      `/resolve/${EMBEDDING_MODEL_SPEC.revision}/onnx/model_quantized.onnx`,
    );
    for (const file of expectedModelFiles()) {
      expect(file.url).toContain(EMBEDDING_MODEL_SPEC.revision);
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('model file cache verification', () => {
  beforeEach(async () => {
    resetModelCacheHandleForTests();
    await clearCachedModelFiles();
  });

  it('verifies pinned size and sha256 before caching and evicts corrupt entries', async () => {
    const payload = new TextEncoder().encode('tiny model config');
    const buffer = payload.buffer.slice(
      payload.byteOffset,
      payload.byteOffset + payload.byteLength,
    ) as ArrayBuffer;
    const sha = await sha256Hex(buffer);
    const spec: EmbeddingModelSpec = {
      id: 'test/tiny-model',
      name: 'Tiny Test Model',
      revision: 'rev-1',
      version: 'tiny-v1',
      dim: 4,
      dtype: 'q8',
      license: 'MIT',
      sizeBytes: buffer.byteLength,
      files: [{ path: 'config.json', size: buffer.byteLength, sha256: sha }],
    };
    const expected = expectedModelFiles(spec)[0];
    expect(await hasCompleteModelCache(spec)).toBe(false);
    const cache = createModelResponseCache(spec);

    // Wrong bytes are rejected and not cached.
    await expect(
      cache.put(expected.url, new Response(new Uint8Array([1, 2, 3]))),
    ).rejects.toThrow(/integrity check|bytes/i);
    expect(await hasCompleteModelCache(spec)).toBe(false);

    // Correct bytes are cached and readable offline.
    await cache.put(expected.url, new Response(buffer.slice(0)));
    expect(await hasCompleteModelCache(spec)).toBe(true);
    const matched = await cache.match(expected.url);
    expect(matched).toBeTruthy();
    expect(await matched!.text()).toBe('tiny model config');

    // Corrupt an entry directly in the cache store; match evicts it.
    await putCachedModelFile({
      url: expected.url,
      bytes: new ArrayBuffer(4),
      size: 4,
      sha256: sha,
      updatedAt: 1,
    });
    expect(await cache.match(expected.url)).toBeUndefined();
    expect(await hasCompleteModelCache(spec)).toBe(false);

    await cache.put(expected.url, new Response(buffer.slice(0)));
    expect(await cache.delete(expected.url)).toBe(true);
    expect(await hasCompleteModelCache(spec)).toBe(false);

    // Default spec cache reports incomplete when nothing is stored.
    expect(await hasCompleteModelCache()).toBe(false);
  });
});
