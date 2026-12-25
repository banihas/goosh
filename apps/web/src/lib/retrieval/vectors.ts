import type { RetrievalVectorRow } from './types';

export const VECTOR_QUANT_MAX = 127;

/**
 * L2-normalizes a vector in place-safe fashion (returns a new array when the
 * input is not already a standalone copy). Zero vectors stay zero.
 */
export function normalizeVector(vector: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < vector.length; i += 1) sum += vector[i] * vector[i];
  if (!Number.isFinite(sum) || sum <= 0) return new Float32Array(vector.length);
  const inv = 1 / Math.sqrt(sum);
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) out[i] = vector[i] * inv;
  return out;
}

/**
 * Symmetric per-vector int8 quantization of a unit-normalized embedding.
 * Cosine similarity against a unit-normalized query stays proportional to the
 * dot product after multiplying back by `scale`.
 */
export function quantizeVector(normalized: Float32Array): {
  vector: Int8Array;
  scale: number;
} {
  let maxAbs = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const abs = Math.abs(normalized[i]);
    if (abs > maxAbs) maxAbs = abs;
  }
  const vector = new Int8Array(normalized.length);
  if (maxAbs <= 0 || !Number.isFinite(maxAbs)) return { vector, scale: 0 };
  const scale = maxAbs / VECTOR_QUANT_MAX;
  for (let i = 0; i < normalized.length; i += 1) {
    const q = Math.round(normalized[i] / scale);
    vector[i] = q > VECTOR_QUANT_MAX ? VECTOR_QUANT_MAX : q < -VECTOR_QUANT_MAX ? -VECTOR_QUANT_MAX : q;
  }
  return { vector, scale };
}

export function dequantizeVector(vector: Int8Array, scale: number): Float32Array {
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) out[i] = vector[i] * scale;
  return out;
}

/** Dot product of a unit query vector with one quantized stored vector. */
export function dotQuantizedRow(
  query: Float32Array,
  data: Int8Array,
  rowIndex: number,
  dim: number,
  scale: number,
): number {
  const offset = rowIndex * dim;
  let sum = 0;
  for (let i = 0; i < dim; i += 1) {
    sum += query[i] * data[offset + i];
  }
  return sum * scale;
}

export interface VectorMatrixEntry {
  chunkId: string;
  documentId: string;
  score: number;
  rank: number;
}

/**
 * Compact column-major-ish matrix of quantized vectors used for warm query
 * scoring without per-vector object allocation. Rows are deterministically
 * ordered by chunk id.
 */
export class VectorMatrix {
  readonly dim: number;
  readonly modelId: string;
  readonly modelVersion: string;
  readonly rowCount: number;
  readonly chunkIds: readonly string[];
  readonly documentIds: readonly string[];
  readonly contentHashes: readonly string[];
  readonly data: Int8Array;
  readonly scales: Float32Array;
  private readonly rowIndex: Map<string, number>;

  private constructor(
    rows: Array<{
      chunkId: string;
      documentId: string;
      contentHash: string;
      scale: number;
      vector: Int8Array;
    }>,
    dim: number,
    modelId: string,
    modelVersion: string,
  ) {
    this.dim = dim;
    this.modelId = modelId;
    this.modelVersion = modelVersion;
    this.rowCount = rows.length;
    this.chunkIds = rows.map((row) => row.chunkId);
    this.documentIds = rows.map((row) => row.documentId);
    this.contentHashes = rows.map((row) => row.contentHash);
    this.scales = new Float32Array(rows.length);
    this.data = new Int8Array(rows.length * dim);
    this.rowIndex = new Map();
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      this.scales[i] = row.scale;
      this.data.set(row.vector.subarray(0, dim), i * dim);
      this.rowIndex.set(row.chunkId, i);
    }
  }

  static fromRows(
    rows: RetrievalVectorRow[],
    dim: number,
    modelId: string,
    modelVersion: string,
  ): VectorMatrix {
    const valid = rows
      .filter(
        (row) =>
          row.dim === dim &&
          row.modelId === modelId &&
          row.modelVersion === modelVersion &&
          row.vector.byteLength === dim,
      )
      .sort((a, b) => a.chunkId.localeCompare(b.chunkId))
      .map((row) => ({
        chunkId: row.chunkId,
        documentId: row.documentId,
        contentHash: row.contentHash,
        scale: row.scale,
        vector: row.vector,
      }));
    return new VectorMatrix(valid, dim, modelId, modelVersion);
  }

  score(rowIndex: number, normalizedQuery: Float32Array): number {
    return dotQuantizedRow(
      normalizedQuery,
      this.data,
      rowIndex,
      this.dim,
      this.scales[rowIndex],
    );
  }

  getRow(rowIndex: number): RetrievalVectorRow | null {
    if (rowIndex < 0 || rowIndex >= this.rowCount) return null;
    const start = rowIndex * this.dim;
    return {
      chunkId: this.chunkIds[rowIndex],
      documentId: this.documentIds[rowIndex],
      contentHash: this.contentHashes[rowIndex],
      modelId: this.modelId,
      modelVersion: this.modelVersion,
      dim: this.dim,
      scale: this.scales[rowIndex],
      vector: this.data.slice(start, start + this.dim),
    };
  }

  getRowIndex(chunkId: string): number {
    return this.rowIndex.get(chunkId) ?? -1;
  }

  /**
   * Deterministic top-K by cosine-like dot product. Ties break by chunk id.
   * Non-positive scores are dropped so unrelated vectors never surface.
   */
  topK(
    normalizedQuery: Float32Array,
    k: number,
    allowedDocuments?: Set<string> | null,
  ): VectorMatrixEntry[] {
    if (k <= 0 || this.rowCount === 0 || normalizedQuery.length !== this.dim) {
      return [];
    }
    const best: Array<{ index: number; chunkId: string; score: number }> = [];
    const insert = (entry: { index: number; chunkId: string; score: number }) => {
      // Keep descending score, ascending chunk id for deterministic ties.
      let lo = 0;
      let hi = best.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const current = best[mid];
        if (
          current.score > entry.score ||
          (current.score === entry.score &&
            current.chunkId.localeCompare(entry.chunkId) < 0)
        ) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      best.splice(lo, 0, entry);
      if (best.length > k) best.pop();
    };
    for (let row = 0; row < this.rowCount; row += 1) {
      if (allowedDocuments && !allowedDocuments.has(this.documentIds[row])) {
        continue;
      }
      // Cheap rejection against the current worst candidate when full.
      const score = this.score(row, normalizedQuery);
      if (!Number.isFinite(score) || score <= 0) continue;
      if (best.length === k) {
        const worst = best[best.length - 1];
        if (
          score < worst.score ||
          (score === worst.score &&
            this.chunkIds[row].localeCompare(worst.chunkId) >= 0)
        ) {
          continue;
        }
      }
      insert({
        index: row,
        chunkId: this.chunkIds[row],
        score,
      });
    }
    return best.map((entry, index) => ({
      chunkId: entry.chunkId,
      documentId: this.documentIds[entry.index],
      score: entry.score,
      rank: index + 1,
    }));
  }
}
