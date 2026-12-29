import type {
  Document,
  ImportErrorInfo,
  ImportProgress,
  StoredChapter,
  Figure,
} from '../../types';
import { getDocument, putDocumentDetails } from '../storage';
import { extractPdfDocument } from '../pdfExtract';
import { parseNonPdfFile } from '../import';
import { attachExtractedToPlaceholder } from '../import/attach';
import { ImportError } from '../importErrors';
import { isTauriRuntime, storeImportedBytes } from '../platform';
import {
  MAX_SYNC_SOURCE_BYTES,
  sourceContentTypeFor,
  sourceFileNameFor,
} from '../bookSource';
import { remoteBookHash } from './repository';

export interface HydrationDeps {
  downloadSource(bookHash: string): Promise<ArrayBuffer | null>;
  /** Record that the remote copy exists so the next sync does not re-upload it. */
  markSourceUploaded?(bookHash: string): Promise<void>;
  onProgress?(progress: ImportProgress): void;
  now?(): number;
  /** Test seam for exercising the size-limit failure with small fixtures. */
  maxSourceBytes?: number;
}

export type HydrationResult =
  | { status: 'ready'; document: Document }
  | { status: 'error'; error: ImportErrorInfo };

function sourceMissingError(): ImportErrorInfo {
  return {
    code: 'source-missing',
    title: 'No synced source file for this book',
    message:
      'This device only has book metadata and Goosh Sync has no original file to download. It may have been added by an older version before source-file sync. Import the original file on this device to read it here.',
    actions: ['choose'],
  };
}

function sourceTooLargeError(bytes: number, limit: number): ImportErrorInfo {
  const sizeMb = Math.max(1, Math.round(bytes / (1024 * 1024)));
  const limitMb = Math.max(1, Math.round(limit / (1024 * 1024)));
  return {
    code: 'source-too-large',
    title: 'Synced book is too large to open here',
    message: `The synced source file is ${sizeMb} MB, above the ${limitMb} MB cloud-sync limit. Import the original file on this device to read it here.`,
    actions: ['choose'],
  };
}

function downloadFailureError(error: unknown): ImportErrorInfo {
  const message = error instanceof Error ? error.message : '';
  if (/sign in|not configured|session/i.test(message)) {
    return {
      code: 'source-download-failed',
      title: 'Sign in to download this synced book',
      message:
        'This book is stored in Goosh Sync, but this device is not signed in. Sign in from Settings → Sync & Account, or import the original file on this device.',
      actions: ['retry', 'choose'],
    };
  }
  return {
    code: 'source-download-failed',
    title: "Couldn't download this synced book",
    message:
      message && /network|offline|fetch|timeout/i.test(message)
        ? 'Check your connection and try again, or import the original file on this device.'
        : 'The source file could not be downloaded from Goosh Sync. Try again, or import the original file on this device.',
    actions: ['retry', 'choose'],
  };
}

function extractionFailureError(error: unknown): ImportErrorInfo {
  if (error instanceof ImportError) return error.info;
  if (
    error &&
    typeof error === 'object' &&
    'info' in error &&
    error.info &&
    typeof error.info === 'object'
  ) {
    return error.info as ImportErrorInfo;
  }
  return {
    code: 'failed',
    title: "Couldn't prepare this synced book",
    message:
      'The synced file could not be extracted on this device. Try again, or import the original file to read it here.',
    actions: ['retry', 'choose'],
  };
}

function saveFailureError(): ImportErrorInfo {
  return {
    code: 'failed',
    title: "Couldn't save this synced book",
    message:
      'The downloaded file could not be saved on this device. Check available storage and try again.',
    actions: ['retry', 'choose'],
  };
}

function unsupportedFormatError(format: Document['format']): ImportErrorInfo {
  return {
    code: 'source-unsupported',
    title: 'This format can’t be prepared here yet',
    message: `Goosh Sync can’t turn this ${format.toUpperCase()} file into readable chapters on this device. Import the original file to read it here.`,
    actions: ['choose'],
  };
}

function applyHydratedDocument(
  existing: Document,
  parsed: {
    book: Document;
    chapters: StoredChapter[];
    figures: Figure[];
  },
  bytes: ArrayBuffer,
  fileName: string,
): {
  document: Document;
  chapters: StoredChapter[];
  figures: Figure[];
} {
  const attached = attachExtractedToPlaceholder(existing, parsed);
  return {
    document: {
      ...attached.book,
      fileName: attached.book.fileName || fileName,
      sizeBytes: bytes.byteLength,
      pdfBytes: isTauriRuntime() ? new ArrayBuffer(0) : bytes,
    },
    chapters: attached.chapters,
    figures: attached.figures,
  };
}

/**
 * Fetches the synced source file for a metadata-only placeholder, runs the
 * existing format extractor, and updates the SAME document id with chapters,
 * figures and source bytes. Reading position, highlights, bookmarks and
 * metadata rows are left untouched.
 */
export async function hydrateMetadataOnlyDocument(
  documentId: string,
  deps: HydrationDeps,
): Promise<HydrationResult> {
  const existing = await getDocument(documentId);
  if (!existing) {
    return {
      status: 'error',
      error: {
        code: 'failed',
        title: 'Document not found',
        message: 'This book is not in the local library anymore.',
        actions: ['back'],
      },
    };
  }
  if (existing.format === 'markdown' || existing.hasLocalPdf !== false) {
    return { status: 'ready', document: existing };
  }
  if (
    !['pdf', 'epub', 'html', 'docx', 'text', 'image'].includes(existing.format)
  ) {
    return { status: 'error', error: unsupportedFormatError(existing.format) };
  }

  const bookHash = remoteBookHash(existing);
  let bytes: ArrayBuffer | null;
  try {
    bytes = await deps.downloadSource(bookHash);
  } catch (error) {
    return { status: 'error', error: downloadFailureError(error) };
  }
  if (!bytes || bytes.byteLength === 0) {
    return { status: 'error', error: sourceMissingError() };
  }
  const limit = deps.maxSourceBytes ?? MAX_SYNC_SOURCE_BYTES;
  if (bytes.byteLength > limit) {
    return { status: 'error', error: sourceTooLargeError(bytes.byteLength, limit) };
  }

  const fileName = sourceFileNameFor(existing);
  const file = new File([bytes], fileName, {
    type: sourceContentTypeFor(existing),
  });

  let parsed: {
    book: Document;
    chapters: StoredChapter[];
    figures: Figure[];
  };
  try {
    if (existing.format === 'pdf') {
      parsed = await extractPdfDocument(file, {
        onProgress: deps.onProgress,
      });
    } else {
      const imported = await parseNonPdfFile(existing.format, file, {
        onProgress: deps.onProgress,
        now: deps.now?.() ?? Date.now(),
      });
      parsed = {
        book: imported.document,
        chapters: imported.chapters,
        figures: imported.figures,
      };
    }
  } catch (error) {
    return { status: 'error', error: extractionFailureError(error) };
  }
  if (parsed.chapters.length === 0) {
    return {
      status: 'error',
      error: {
        code: 'empty',
        title: 'No readable text was found',
        message:
          'The synced file did not produce any readable chapters on this device. Import the original file to try another extraction path.',
        actions: ['choose'],
      },
    };
  }

  const hydrated = applyHydratedDocument(existing, parsed, bytes, fileName);
  try {
    if (isTauriRuntime()) {
      await storeImportedBytes(existing.id, bytes, hydrated.document.fileName);
    }
    await putDocumentDetails(
      hydrated.document,
      hydrated.chapters,
      hydrated.figures,
    );
  } catch {
    return { status: 'error', error: saveFailureError() };
  }

  try {
    await deps.markSourceUploaded?.(bookHash);
  } catch {
    // Best effort: a missing mark only means one redundant upload later.
  }
  const stored = await getDocument(existing.id);
  return { status: 'ready', document: stored ?? hydrated.document };
}
