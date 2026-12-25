/// <reference types="vite/client" />
import { normalizeVector } from './vectors';
import { createModelResponseCache } from './modelCache';
import {
  EMBEDDING_MODEL_SPEC,
  MODEL_REMOTE_HOST,
  modelRemotePathTemplate,
} from './modelSpec';
import type { EmbeddingModelSpec } from './types';

/**
 * Dedicated worker that lazily imports transformers.js only when the user
 * explicitly enables semantic retrieval (or a previously cached model is
 * loaded). The initial app bundle never contains the inference runtime.
 */

interface LoadRequest {
  id: number;
  type: 'load';
  spec: EmbeddingModelSpec;
  allowRemote: boolean;
}

interface EmbedRequest {
  id: number;
  type: 'embed';
  texts: string[];
  batchSize?: number;
}

type WorkerRequest = LoadRequest | EmbedRequest;

interface FeatureExtractor {
  (texts: string[], options?: Record<string, unknown>): Promise<{
    tolist: () => unknown;
  }>;
}

const workerScope = self as unknown as {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

function post(message: unknown, transfer?: Transferable[]): void {
  workerScope.postMessage(message, transfer);
}

let extractor: FeatureExtractor | null = null;
let loadedSpec: EmbeddingModelSpec | null = null;

async function loadModel(request: LoadRequest): Promise<void> {
  const spec = request.spec ?? EMBEDDING_MODEL_SPEC;
  // Dynamic import is required here: transformers.js + ONNX Runtime are
  // multi-megabyte and must stay out of the initial bundle until the user
  // explicitly opts into the on-device model (or reloads a cached one).
  const mod = await import('@huggingface/transformers');
  const env = mod.env;
  // transformers.js rejects both flags being false. Offline cached loads keep
  // remote access off but allow the local path so cached files are served
  // from our IndexedDB cache (which is checked before any filesystem/URL read).
  env.allowLocalModels = !request.allowRemote;
  env.allowRemoteModels = request.allowRemote;
  env.useBrowserCache = false;
  env.useFSCache = false;
  env.useCustomCache = true;
  env.customCache = createModelResponseCache(spec) as never;
  env.useWasmCache = true;
  env.remoteHost = MODEL_REMOTE_HOST;
  env.remotePathTemplate = modelRemotePathTemplate(spec);
  if (!request.allowRemote) {
    // Cached reloads promise zero network traffic (model + runtime assets are
    // served from IndexedDB); block any stray transformer/runtime fetch.
    env.fetch = async () => {
      throw new Error('Cached model loading is offline-only.');
    };
  }
  if (typeof mod.LogLevel?.ERROR === 'number') {
    env.logLevel = mod.LogLevel.ERROR;
  }

  const fileProgress = new Map<string, { loaded: number; total: number }>();
  const expectedTotal = spec.sizeBytes;
  let lastProgress = -1;

  const progressCallback = (data: {
    status?: string;
    file?: string;
    loaded?: number;
    total?: number;
    progress?: number;
  }) => {
    if (!data || !data.file) return;
    if (data.status === 'progress' || data.status === 'done') {
      const total = data.total && data.total > 0 ? data.total : spec.files.find((file) => file.path === data.file)?.size ?? 0;
      const loaded =
        data.status === 'done'
          ? total
          : Math.min(data.loaded ?? 0, total || Number.MAX_SAFE_INTEGER);
      fileProgress.set(data.file, { loaded, total });
      let aggregate = 0;
      for (const entry of fileProgress.values()) {
        aggregate += entry.total > 0 ? Math.min(entry.loaded, entry.total) : entry.loaded;
      }
      const ratio = expectedTotal > 0 ? Math.min(1, aggregate / expectedTotal) : 0;
      // Throttle identical progress events to keep the UI responsive.
      if (ratio === lastProgress && data.status !== 'done') return;
      lastProgress = ratio;
      post({
        type: 'progress',
        id: request.id,
        phase: 'download',
        file: data.file,
        loaded: aggregate,
        total: expectedTotal,
        progress: ratio,
      });
    } else if (data.status === 'download' || data.status === 'initiate') {
      post({
        type: 'progress',
        id: request.id,
        phase: 'download',
        file: data.file,
        loaded: 0,
        total: expectedTotal,
        progress: 0,
      });
    }
  };

  const options = {
    dtype: spec.dtype,
    revision: spec.revision,
    progress_callback: progressCallback,
  };

  let pipe: unknown = null;
  let device = 'wasm';
  const gpuAvailable = typeof navigator !== 'undefined' && 'gpu' in navigator;
  if (gpuAvailable) {
    try {
      post({ type: 'progress', id: request.id, phase: 'load', file: '', loaded: expectedTotal, total: expectedTotal, progress: 1 });
      pipe = await mod.pipeline('feature-extraction', spec.id, {
        ...options,
        device: 'webgpu',
      });
      device = 'webgpu';
    } catch {
      pipe = null;
    }
  }
  if (!pipe) {
    post({ type: 'progress', id: request.id, phase: 'load', file: '', loaded: expectedTotal, total: expectedTotal, progress: 1 });
    pipe = await mod.pipeline('feature-extraction', spec.id, {
      ...options,
      device: 'wasm',
    });
    device = 'wasm';
  }

  extractor = pipe as FeatureExtractor;
  loadedSpec = spec;
  post({
    type: 'ready',
    id: request.id,
    modelId: spec.id,
    modelVersion: spec.version,
    dim: spec.dim,
    device,
  });
}

async function embedTexts(request: EmbedRequest): Promise<void> {
  if (!extractor || !loadedSpec) {
    throw new Error('The embedding model is not loaded.');
  }
  const dim = loadedSpec.dim;
  const batchSize = Math.max(1, Math.min(16, Math.floor(request.batchSize ?? 8)));
  const vectors: Float32Array[] = [];
  for (let start = 0; start < request.texts.length; start += batchSize) {
    const batch = request.texts.slice(start, start + batchSize);
    const output = await extractor(batch, {
      pooling: 'mean',
      normalize: true,
    });
    const list = output.tolist() as unknown;
    const rows: number[][] =
      Array.isArray(list) && Array.isArray((list as unknown[])[0])
        ? (list as number[][])
        : [list as number[]];
    if (rows.length !== batch.length) {
      throw new Error(
        `Embedding model returned ${rows.length} vectors for ${batch.length} inputs.`,
      );
    }
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== dim) {
        throw new Error(
          `Embedding model returned dimension ${Array.isArray(row) ? row.length : 0}; expected ${dim}.`,
        );
      }
      vectors.push(normalizeVector(Float32Array.from(row)));
    }
    post({
      type: 'batch',
      id: request.id,
      done: Math.min(start + batchSize, request.texts.length),
      total: request.texts.length,
    });
  }
  const buffers = vectors.map((vector) => {
    const copy = new Float32Array(vector.length);
    copy.set(vector);
    return copy.buffer;
  });
  post(
    { type: 'result', id: request.id, vectors: buffers, dim },
    buffers,
  );
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
};

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (!request || typeof request !== 'object') return;
  void (async () => {
    try {
      if (request.type === 'load') {
        await loadModel(request);
      } else if (request.type === 'embed') {
        await embedTexts(request);
      }
    } catch (error) {
      post({
        type: 'error',
        id: request.id,
        message:
          error instanceof Error && error.message
            ? error.message
            : 'The embedding model failed to load.',
      });
    }
  })();
};
