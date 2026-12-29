import type { Document, DocumentFormat } from '../types';
import { isTauriRuntime, loadStoredPdf, mimeTypeForFileName } from './platform';

/** Matches the private book-sources bucket file_size_limit in migrations. */
export const MAX_SYNC_SOURCE_BYTES = 50 * 1024 * 1024;

const FORMAT_CONTENT_TYPES: Record<DocumentFormat, string> = {
  pdf: 'application/pdf',
  epub: 'application/epub+zip',
  markdown: 'text/markdown',
  html: 'text/html',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  text: 'text/plain',
  image: 'application/octet-stream',
};

const FORMAT_EXTENSIONS: Record<DocumentFormat, string> = {
  pdf: 'pdf',
  epub: 'epub',
  markdown: 'md',
  html: 'html',
  docx: 'docx',
  text: 'txt',
  image: 'img',
};

export function isSourceSyncFormat(format: DocumentFormat): boolean {
  return format !== 'markdown';
}

export function sourceContentTypeFor(
  book: Pick<Document, 'format' | 'fileName'>,
): string {
  const byName = mimeTypeForFileName(book.fileName);
  if (byName !== 'application/octet-stream') return byName;
  return FORMAT_CONTENT_TYPES[book.format] ?? 'application/octet-stream';
}

export function sourceFileNameFor(
  book: Pick<Document, 'format' | 'fileName' | 'title'>,
): string {
  if (book.fileName.trim()) return book.fileName;
  const base = book.title.trim() || 'document';
  const extension = FORMAT_EXTENSIONS[book.format] ?? 'bin';
  return `${base}.${extension}`;
}

/**
 * Loads original source bytes for a local non-Markdown document. Browser
 * documents carry bytes in `pdfBytes`; desktop stores the same bytes in the
 * app-data file store and exposes them through `pdf_load`.
 */
export async function loadLocalDocumentSource(
  book: Document,
): Promise<ArrayBuffer | null> {
  if (!isSourceSyncFormat(book.format)) return null;
  if (book.hasLocalPdf === false) return null;
  const inline = book.pdfBytes;
  if (inline instanceof ArrayBuffer && inline.byteLength > 0) return inline;
  if (!isTauriRuntime()) return null;
  try {
    const stored = await loadStoredPdf(book.id);
    return stored instanceof ArrayBuffer && stored.byteLength > 0 ? stored : null;
  } catch {
    return null;
  }
}
