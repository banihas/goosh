import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document } from '../types';
import {
  getChapters,
  getDocument,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import { sha256Hex } from '../lib/hash';
import { localBookIdForHash } from '../lib/sync/repository';
import { hydrateMetadataOnlyDocument } from '../lib/sync/hydration';

const { extractPdfMock } = vi.hoisted(() => ({ extractPdfMock: vi.fn() }));

vi.mock('../lib/pdfExtract', () => ({
  extractPdfDocument: extractPdfMock,
}));

function placeholderPdf(id: string, contentHash: string): Document {
  return {
    id,
    format: 'pdf',
    title: 'Synced Field Guide',
    author: 'Ada Reader',
    fileName: 'field-guide.pdf',
    contentHash,
    pageCount: 12,
    coverDataUrl: null,
    description: 'Synced placeholder metadata',
    tags: ['field'],
    collection: 'Research',
    createdAt: 1000,
    updatedAt: 2000,
    lastOpenedAt: 3000,
    listenedAt: null,
    sizeBytes: 0,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 25,
    progressChapterTitle: 'Chapter One',
    finished: false,
    sample: false,
    hasLocalPdf: false,
    dirty: false,
    deletedAt: null,
  };
}

beforeEach(async () => {
  extractPdfMock.mockReset();
  await resetGooshDb();
});

describe('PDF metadata-only hydration', () => {
  it('downloads PDF bytes, preserves placeholder metadata, and stores extracted chapters', async () => {
    const bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]).buffer;
    const hash = await sha256Hex(bytes);
    const id = localBookIdForHash(hash);
    const doc = placeholderPdf(id, hash);
    await putDocumentDetails(doc, [], []);

    extractPdfMock.mockImplementation(async (file: File) => {
      expect(file.name).toBe('field-guide.pdf');
      expect(file.size).toBe(bytes.byteLength);
      expect(await file.arrayBuffer()).toEqual(bytes);
      return {
        book: {
          ...doc,
          id,
          title: 'Extracted PDF Title',
          author: 'PDF Author',
          pageCount: 12,
          pdfBytes: bytes,
          dirty: true,
        },
        chapters: [
          {
            id: `${id}-c1`,
            documentId: id,
            title: 'Chapter One',
            orderIndex: 0,
            startPage: 1,
            paragraphs: [
              {
                id: `${id}-p1`,
                documentId: id,
                chapterId: `${id}-c1`,
                orderIndex: 0,
                kind: 'body',
                text: 'Extracted PDF chapter text.',
                sourcePage: 1,
              },
            ],
          },
        ],
        figures: [],
      };
    });

    const result = await hydrateMetadataOnlyDocument(id, {
      downloadSource: async (bookHash) => (bookHash === hash ? bytes : null),
    });
    expect(result.status).toBe('ready');
    expect(extractPdfMock).toHaveBeenCalledTimes(1);
    const stored = await getDocument(id);
    expect(stored).toMatchObject({
      id,
      format: 'pdf',
      title: 'Synced Field Guide',
      author: 'Ada Reader',
      description: 'Synced placeholder metadata',
      tags: ['field'],
      collection: 'Research',
      createdAt: 1000,
      progressPercent: 25,
      hasLocalPdf: true,
      dirty: false,
    });
    expect(stored?.pdfBytes.byteLength).toBe(bytes.byteLength);
    const chapters = await getChapters(id);
    expect(chapters).toHaveLength(1);
    expect(chapters[0].paragraphs[0].text).toBe('Extracted PDF chapter text.');
  });
});
