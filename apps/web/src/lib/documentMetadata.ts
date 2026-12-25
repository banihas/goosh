import type { Document } from '../types';
import { fnv1a32 } from './hash';

/** Shared empty body for metadata-only document projections. Read-only. */
const EMPTY_PDF_BYTES = new ArrayBuffer(0);

/**
 * Stable digest of Markdown note source, used by derived indexes to detect
 * content edits without keeping every note body in memory.
 */
export function documentContentDigest(content: string | undefined): string {
  if (content === undefined || content.length === 0) return '';
  return `d${fnv1a32(content).toString(16).padStart(8, '0')}`;
}

/**
 * Projects a saved document to the lightweight metadata row used by library,
 * sidebar, search/knowledge/retrieval startup checks and incremental updates.
 * Original bytes and Markdown source stay in the `documents` record only.
 */
export function documentMetadataFromDocument(document: Document): Document {
  const { content, ...rest } = document;
  return {
    ...rest,
    pdfBytes: EMPTY_PDF_BYTES,
    ...(typeof content === 'string'
      ? { contentDigest: documentContentDigest(content) }
      : {}),
  };
}
