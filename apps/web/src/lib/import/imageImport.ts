import type { Document, Figure, StoredChapter, TocEntry } from '../../types';
import { sha256Hex } from '../hash';
import { ImportError, throwIfAborted } from '../importErrors';
import { ocrTextToParagraphs } from '../ocr';
import { recognizeImageText } from '../ocrExtract';
import {
  bytesToDataUrl,
  finalizeParsedContent,
  makeImportedDocument,
  MAX_IMAGE_BYTES,
  type ImportBlock,
} from './blocks';
import type { ImportOptions, ParsedImport } from './types';

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
export const IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
];

export function sniffImageMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export interface ParsedImageDocument {
  document: Document;
  chapters: StoredChapter[];
  figures: Figure[];
  toc: TocEntry[];
  wordCount: number;
}

/**
 * Builds an image document from raw image bytes and recognized text.
 * Empty OCR still produces a readable image document with a clear state.
 */
export function buildImageDocument(input: {
  fileName: string;
  bytes: ArrayBuffer;
  mimeType: string;
  contentHash: string;
  text: string;
  now?: number;
}): ParsedImageDocument {
  const id = `bk_${input.contentHash.slice(0, 20)}`;
  const title = input.fileName.replace(/\.[^.]+$/, '').trim() || 'Image';
  const dataUrl = bytesToDataUrl(new Uint8Array(input.bytes), input.mimeType);
  const recognized = input.text.replace(/\r\n?/g, '\n').trim();
  const blocks: ImportBlock[] = [];
  let ocrStatus: 'text' | 'empty' = 'empty';
  if (recognized) {
    const paragraphs = ocrTextToParagraphs(recognized);
    for (const paragraph of paragraphs) {
      if (!paragraph) continue;
      const letters = paragraph.replace(/[^A-Za-z]/g, '');
      const isHeading =
        paragraph.length <= 80 &&
        letters.length >= 3 &&
        letters === letters.toUpperCase() &&
        !/[.!?]$/.test(paragraph);
      blocks.push(
        isHeading
          ? { kind: 'heading', level: 2, text: paragraph }
          : { kind: 'body', text: paragraph },
      );
    }
    if (blocks.length > 0) ocrStatus = 'text';
  }
  if (blocks.length === 0) {
    blocks.push({
      kind: 'pagePlaceholder',
      text: 'No text was recognized in this image. The original image is shown above.',
    });
  }
  const finalized = finalizeParsedContent(id, {
    chapters: [{ title, blocks }],
    figureSpecs: [],
  });
  const document = makeImportedDocument({
    id,
    format: 'image',
    title,
    fileName: input.fileName,
    contentHash: input.contentHash,
    coverDataUrl: dataUrl,
    sizeBytes: input.bytes.byteLength,
    pageCount: 0,
    toc: finalized.toc,
    wordCount: finalized.wordCount,
    pdfBytes: input.bytes,
    now: input.now,
    ocrStatus,
  });
  return {
    document,
    chapters: finalized.chapters,
    figures: finalized.figures,
    toc: finalized.toc,
    wordCount: finalized.wordCount,
  };
}

export async function importImageFile(
  file: File,
  options: ImportOptions = {},
): Promise<ParsedImport> {
  throwIfAborted(options.signal);
  if (file.size > MAX_IMAGE_BYTES) {
    throw new ImportError({
      code: 'too-large',
      title: 'Image is too large',
      message: 'Image imports are limited to 20 MB. Resize the image and try again.',
      actions: ['choose'],
    });
  }
  const buffer = await file.arrayBuffer();
  throwIfAborted(options.signal);
  const bytes = new Uint8Array(buffer);
  const mimeType = sniffImageMime(bytes);
  if (!mimeType) {
    throw new ImportError({
      code: 'unsupported',
      title: 'Unsupported image',
      message: 'Goosh imports PNG, JPEG, WebP or GIF images for on-device OCR.',
      actions: ['choose'],
    });
  }
  const contentHash = await sha256Hex(buffer);
  throwIfAborted(options.signal);
  options.onProgress?.({
    stage: 'Running on-device OCR on image',
    current: 0,
    total: 1,
  });
  let text = '';
  try {
    const recognizer =
      options.recognizeImage ?? ((image: File) => recognizeImageText(image));
    text = await recognizer(file);
  } catch (error) {
    throwIfAborted(options.signal);
    if (error instanceof ImportError) throw error;
    throw new ImportError({
      code: 'ocr-failed',
      title: "OCR couldn't read this image",
      message: 'On-device OCR failed while reading this image. Try again or choose another file.',
      actions: ['choose', 'retry'],
    });
  }
  throwIfAborted(options.signal);
  options.onProgress?.({ stage: 'Building image document', current: 1, total: 1 });

  const built = buildImageDocument({
    fileName: file.name,
    bytes: buffer,
    mimeType,
    contentHash,
    text,
    now: options.now,
  });
  const paragraphs = built.chapters.reduce(
    (sum, chapter) => sum + chapter.paragraphs.length,
    0,
  );
  return {
    document: built.document,
    chapters: built.chapters,
    figures: built.figures,
    originalBytes: buffer,
    summary: {
      format: 'image',
      chapters: built.chapters.length,
      paragraphs,
      figures: 0,
      words: built.wordCount,
      ocr: built.document.ocrStatus ?? (text.trim() ? 'text' : 'empty'),
    },
  };
}
