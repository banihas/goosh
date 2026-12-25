import type { EmbeddingModelSpec } from './types';

/**
 * Pinned on-device embedding model (transformers.js, int8 ONNX).
 *
 * Chosen because MiniLM-class sentence embeddings are compact (~23 MB q8),
 * 384-dimensional, fast on WASM/WebGPU, and run fully offline once cached.
 * File hashes are verified before a download is written to the local model
 * cache; any mismatch fails the load instead of caching corrupt weights.
 */
export const EMBEDDING_MODEL_SPEC: EmbeddingModelSpec = {
  id: 'Xenova/all-MiniLM-L6-v2',
  name: 'all-MiniLM-L6-v2 (quantized)',
  revision: '751bff37182d3f1213fa05d7196b954e230abad9',
  version: 'minilm-l6-v2-q8-384',
  dim: 384,
  dtype: 'q8',
  license: 'Apache-2.0',
  sizeBytes: 23_685_047,
  files: [
    {
      path: 'config.json',
      size: 650,
      sha256:
        '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7',
    },
    {
      path: 'tokenizer.json',
      size: 711_661,
      sha256:
        'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
    },
    {
      path: 'tokenizer_config.json',
      size: 366,
      sha256:
        '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
    },
    {
      path: 'onnx/model_quantized.onnx',
      size: 22_972_370,
      sha256:
        'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
    },
  ],
};

export const MODEL_REMOTE_HOST = 'https://huggingface.co/';

/**
 * transformers.js v4 discovers pipeline files without propagating `revision`,
 * so pin the revision in the remote path template itself. Every request then
 * resolves to the pinned commit regardless of the caller's revision option.
 */
export function modelRemotePathTemplate(
  spec: EmbeddingModelSpec = EMBEDDING_MODEL_SPEC,
): string {
  return `{model}/resolve/${encodeURIComponent(spec.revision)}/`;
}

export function modelFileUrl(
  file: string,
  spec: EmbeddingModelSpec = EMBEDDING_MODEL_SPEC,
): string {
  return `${MODEL_REMOTE_HOST}${spec.id}/resolve/${encodeURIComponent(spec.revision)}/${file}`;
}

export interface ModelFileExpectation {
  path: string;
  url: string;
  size: number;
  sha256: string;
}

export function expectedModelFiles(
  spec: EmbeddingModelSpec = EMBEDDING_MODEL_SPEC,
): ModelFileExpectation[] {
  return spec.files.map((file) => ({
    path: file.path,
    url: modelFileUrl(file.path, spec),
    size: file.size,
    sha256: file.sha256,
  }));
}

export function modelDisplaySize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}
