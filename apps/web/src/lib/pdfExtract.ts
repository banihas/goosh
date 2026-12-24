import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type {
  Document,
  Figure,
  ImportErrorCode,
  ImportErrorInfo,
  ImportProgress,
  StoredChapter,
} from '../types';
import { pdfjsLib } from './pdf';
import { sha256Hex } from './hash';
import {
  buildDescription,
  buildLines,
  buildStructure,
  classifyStructural,
  computeLayoutStats,
  flattenOutlineTree,
  isCaptionText,
  layoutPage,
  removeRunningHeadersFooters,
  type ExtractedBlock,
  type LayoutLine,
  type OutlineItem,
  type TextFragment,
} from './extraction';

interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
}

interface PdfTextMarkedContent {
  type: string;
  id?: string;
}

interface PdfTextContent {
  items: Array<PdfTextItem | PdfTextMarkedContent>;
  styles: Record<string, { fontFamily?: string; fontWeight?: string | number }>;
}

const { OPS, Util } = pdfjsLib;
const PAGE_EXTRACTION_CONCURRENCY = 4;

export class ImportError extends Error {
  readonly info: ImportErrorInfo;

  constructor(info: ImportErrorInfo) {
    super(info.message);
    this.name = 'ImportError';
    this.info = info;
  }
}

function errorInfo(
  code: ImportErrorCode,
  title: string,
  message: string,
  actions: ImportErrorInfo['actions'],
): ImportErrorInfo {
  return { code, title, message, actions };
}

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof DOMException && error.name === 'AbortError'
  ) || (error instanceof Error && error.name === 'AbortError');
}

export interface ExtractOptions {
  sample?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ImportProgress) => void;
}

export interface ExtractedBook {
  book: Document;
  chapters: StoredChapter[];
  figures: Figure[];
}

interface RawImage {
  dataUrl: string;
  width: number;
  height: number;
}

interface PageData {
  pageNumber: number;
  width: number;
  height: number;
  fragments: TextFragment[];
  images: RawImage[];
  /** Kept open between the text pass and the post-validation figure pass. */
  page?: PDFPageProxy;
}

function cleanMetaString(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

function looksLikeMonospace(fontFamily: string, fontName: string): boolean {
  return /mono|courier|consolas|menlo|inconsolata|source\s*code/i.test(
    `${fontFamily} ${fontName}`,
  );
}

function looksLikeBold(fontFamily: string, fontName: string): boolean {
  return /bold|black|heavy|semibold|demi/i.test(`${fontFamily} ${fontName}`);
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Import cancelled', 'AbortError');
  }
}

/** Bounded worker pool for independent PDF.js page reads. */
async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  worker: (item: T, index: number) => Promise<R>,
  onComplete?: (completed: number, total: number) => void,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  let completed = 0;
  let failure: unknown = null;
  const run = async () => {
    while (failure === null) {
      try {
        checkAborted(signal);
      } catch (error) {
        failure = error;
        return;
      }
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        failure ??= error;
        return;
      }
      completed += 1;
      onComplete?.(completed, items.length);
    }
  };
  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    () => run(),
  );
  await Promise.all(workers);
  if (failure !== null) throw failure;
  return results;
}

function textFragmentsFromPage(
  page: PDFPageProxy,
  textContent: PdfTextContent,
  viewport: ReturnType<PDFPageProxy['getViewport']>,
): TextFragment[] {
  void page;
  const fragments: TextFragment[] = [];
  for (const item of textContent.items) {
    if (!('str' in item)) continue;
    const str = item.str;
    if (str.trim().length === 0) continue;
    const tx = Util.transform(viewport.transform, item.transform);
    const fontSize =
      Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 10;
    const vertical =
      Math.abs(tx[1]) > Math.max(0.5, fontSize * 0.08) ||
      Math.abs(tx[2]) > Math.max(0.5, fontSize * 0.08);
    const left = tx[4];
    const baseline = tx[5];
    const top = baseline - fontSize;
    const bottom = baseline;
    const width = Math.max(0, item.width || 0);
    const style = item.fontName ? textContent.styles[item.fontName] : undefined;
    const family = style?.fontFamily ?? '';
    fragments.push({
      text: str,
      left,
      top,
      right: left + width,
      bottom,
      fontSize,
      vertical,
      mono: looksLikeMonospace(family, item.fontName ?? ''),
      bold: looksLikeBold(family, item.fontName ?? '') || style?.fontWeight === 'bold',
      script: null,
    });
  }
  return fragments;
}

interface PdfImageData {
  data?: Uint8ClampedArray | Uint8Array | { buffer: ArrayBufferLike; byteLength: number };
  width?: number;
  height?: number;
  kind?: number;
  close?: () => void;
}

interface PdfObjectStore {
  has?: (id: string) => boolean;
  get: (
    id: string,
    callback?: (data: PdfImageData) => void,
  ) => PdfImageData | null | undefined;
}

/**
 * PDF.js splits decoded image objects between the page store (`objs`) and the
 * document-wide `commonObjs` store. Large images are commonly resolved into
 * commonObjs during getOperatorList(); checking only page.objs made those
 * objects wait for the full timeout on every page.
 */
function resolvePageObject(
  page: PDFPageProxy,
  objId: string,
): Promise<PdfImageData | null> {
  const stores: PdfObjectStore[] = [];
  const pageObjects = page.objs as unknown as PdfObjectStore;
  if (pageObjects && typeof pageObjects.get === 'function') {
    stores.push(pageObjects);
  }
  const internals = page as unknown as { commonObjs?: PdfObjectStore };
  const commonObjects = internals.commonObjs;
  if (
    commonObjects &&
    typeof commonObjects.get === 'function' &&
    commonObjects !== pageObjects
  ) {
    stores.push(commonObjects);
  }
  for (const store of stores) {
    try {
      if (store.has?.(objId)) {
        const data = store.get(objId);
        if (data) return Promise.resolve(data);
      }
    } catch {
      // Fall through to the callback path.
    }
  }

  const { promise, resolve } = Promise.withResolvers<PdfImageData | null>();
  let settled = false;
  const finish = (value: PdfImageData | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(value);
  };
  const timer = setTimeout(() => finish(null), 2500);
  for (const store of stores) {
    try {
      store.get(objId, (data) => {
        if (data) finish(data);
      });
    } catch {
      // Try the remaining store or let the timeout settle.
    }
  }
  if (stores.length === 0) finish(null);
  return promise;
}

/**
 * Encodes JPEG asynchronously where possible so large covers and figures do
 * not block the main thread in canvas.toDataURL().
 */
async function encodeCanvasJpeg(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<string | null> {
  if (
    typeof canvas.toBlob === 'function' &&
    typeof FileReader !== 'undefined'
  ) {
    const blobResult = Promise.withResolvers<Blob | null>();
    try {
      canvas.toBlob((result) => blobResult.resolve(result), 'image/jpeg', quality);
    } catch {
      blobResult.resolve(null);
    }
    const blob = await blobResult.promise;
    if (blob) {
      try {
        const readResult = Promise.withResolvers<string>();
        const reader = new FileReader();
        reader.onload = () =>
          readResult.resolve(
            typeof reader.result === 'string' ? reader.result : '',
          );
        reader.onerror = () =>
          readResult.reject(reader.error ?? new Error('read failed'));
        reader.readAsDataURL(blob);
        const dataUrl = await readResult.promise;
        if (dataUrl.startsWith('data:image/')) return dataUrl;
      } catch {
        // Fall back to the synchronous encoder below.
      }
    }
  }
  return canvas.toDataURL('image/jpeg', quality);
}

async function drawToDataUrl(
  source: CanvasImageSource,
  w: number,
  h: number,
): Promise<string | null> {
  if (w < 48 || h < 48) return null;
  const aspect = w / h;
  if (aspect > 12 || aspect < 1 / 12) return null;
  const maxDim = 900;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, outW, outH);
  try {
    ctx.drawImage(source, 0, 0, outW, outH);
  } catch {
    return null;
  }
  return encodeCanvasJpeg(canvas, 0.84);
}

async function imageObjectToDataUrl(
  image: PdfImageData,
): Promise<RawImage | null> {
  if (!image) return null;
  const w = image.width ?? 0;
  const h = image.height ?? 0;
  if (w < 48 || h < 48) return null;

  // ImageBitmap / canvas-like decoded image.
  if (typeof image.close === 'function' && image.data === undefined) {
    const dataUrl = await drawToDataUrl(
      image as unknown as CanvasImageSource,
      w,
      h,
    );
    return dataUrl ? { dataUrl, width: w, height: h } : null;
  }

  const rawData = image.data;
  if (!rawData) return null;
  const bytes =
    rawData instanceof Uint8ClampedArray || rawData instanceof Uint8Array
      ? rawData
      : new Uint8Array(rawData.buffer, 0, rawData.byteLength);

  // Encoded JPEG/PNG (paintJpegXObject or inline images).
  const isJpeg = bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
  const isPng =
    bytes.length > 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47;
  if (isJpeg || isPng) {
    try {
      const blob = new Blob([bytes.slice()], {
        type: isJpeg ? 'image/jpeg' : 'image/png',
      });
      const bitmap = await createImageBitmap(blob);
      const dataUrl = await drawToDataUrl(bitmap, bitmap.width, bitmap.height);
      bitmap.close();
      return dataUrl
        ? { dataUrl, width: bitmap.width, height: bitmap.height }
        : null;
    } catch {
      return null;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const pixels = w * h;
  try {
    if (bytes.length === pixels * 4) {
      const rgba = new Uint8ClampedArray(pixels * 4);
      rgba.set(bytes.subarray(0, pixels * 4));
      ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
    } else if (bytes.length === pixels * 3) {
      const rgba = new Uint8ClampedArray(pixels * 4);
      for (let i = 0, j = 0; i < pixels * 3; i += 3, j += 4) {
        rgba[j] = bytes[i];
        rgba[j + 1] = bytes[i + 1];
        rgba[j + 2] = bytes[i + 2];
        rgba[j + 3] = 255;
      }
      ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
    } else if (bytes.length === Math.ceil(w / 8) * h) {
      // 1-bit image mask: black bits on white.
      const rgba = new Uint8ClampedArray(pixels * 4);
      const rowBytes = Math.ceil(w / 8);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const bit = (bytes[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
          const v = bit ? 0 : 255;
          const j = (y * w + x) * 4;
          rgba[j] = v;
          rgba[j + 1] = v;
          rgba[j + 2] = v;
          rgba[j + 3] = 255;
        }
      }
      ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
    } else {
      return null;
    }
  } catch {
    return null;
  }
  const dataUrl = await drawToDataUrl(canvas, w, h);
  return dataUrl ? { dataUrl, width: w, height: h } : null;
}

async function extractPageImages(
  page: PDFPageProxy,
  limit: number,
): Promise<RawImage[]> {
  const images: RawImage[] = [];
  if (limit <= 0) return images;
  const opList = await page.getOperatorList().catch(() => null);
  if (!opList) return images;
  const imageOps = new Set<number>([
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
  ]);
  const seenObjects = new Set<string>();
  const seenUrls = new Set<string>();
  for (let i = 0; i < opList.fnArray.length && images.length < limit; i++) {
    const fn = opList.fnArray[i];
    if (!imageOps.has(fn)) continue;
    const args = opList.argsArray[i] as unknown[];
    let image: PdfImageData | null = null;
    if (fn === OPS.paintInlineImageXObject) {
      const first = args[0];
      if (first && typeof first === 'object') image = first as PdfImageData;
    } else {
      const objId = args[0];
      if (typeof objId !== 'string' || seenObjects.has(objId)) continue;
      seenObjects.add(objId);
      image = await resolvePageObject(page, objId);
    }
    if (!image) continue;
    const raw = await imageObjectToDataUrl(image);
    if (!raw || seenUrls.has(raw.dataUrl)) continue;
    seenUrls.add(raw.dataUrl);
    images.push(raw);
  }
  return images;
}

async function renderCover(page: PDFPageProxy): Promise<string | null> {
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2.2, 560 / Math.max(1, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    return await encodeCanvasJpeg(canvas, 0.82);
  } catch {
    return null;
  }
}

async function flattenOutline(
  doc: PDFDocumentProxy,
): Promise<OutlineItem[]> {
  const raw = await doc.getOutline().catch(() => null);
  if (!raw || raw.length === 0) return [];
  const resolved = new Map<unknown, number | null>();
  const resolve = (dest: unknown): number | null => resolved.get(dest) ?? null;
  const tree = raw as Array<{ title: string; dest: unknown; items?: unknown[] }>;

  // Pre-resolve destinations in parallel, bounded per node.
  const walkDestinations = async (
    nodes: Array<{ title: string; dest: unknown; items?: unknown[] }>,
  ): Promise<void> => {
    for (const node of nodes) {
      if (node.dest !== undefined && node.dest !== null) {
        resolved.set(node.dest, await resolveDestination(doc, node.dest));
      }
      if (Array.isArray(node.items) && node.items.length > 0) {
        await walkDestinations(
          node.items as Array<{ title: string; dest: unknown; items?: unknown[] }>,
        );
      }
    }
  };
  await walkDestinations(tree);
  return flattenOutlineTree(tree, resolve);
}

async function resolveDestination(
  doc: PDFDocumentProxy,
  dest: unknown,
): Promise<number | null> {
  try {
    let explicit: unknown = dest;
    if (typeof dest === 'string') {
      explicit = await doc.getDestination(dest);
    }
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const target = explicit[0];
    if (typeof target === 'number') return target + 1;
    if (target && typeof target === 'object') {
      const index = await doc.getPageIndex(target as never);
      return index + 1;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Extracts a text-based PDF into deterministic chapters, paragraphs, figures,
 * and a contents tree. Rejects password-protected and scanned PDFs with plain
 * language recovery info.
 */
export async function extractPdfDocument(
  file: File,
  options: ExtractOptions = {},
): Promise<ExtractedBook> {
  const { onProgress } = options;
  onProgress?.({ stage: 'Reading file', current: 0, total: 1 });
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const header = new TextDecoder('latin1').decode(bytes.slice(0, 5));
  if (header !== '%PDF-') {
    throw new ImportError(
      errorInfo(
        'not-pdf',
        'Not a PDF file',
        'Only PDF files can be imported into Goosh. Choose a .pdf file.',
        ['choose'],
      ),
    );
  }
  const contentHash = await sha256Hex(buffer);
  const documentId = `bk_${contentHash.slice(0, 20)}`;

  checkAborted(options.signal);
  onProgress?.({ stage: 'Opening PDF', current: 0, total: 1 });
  const loadingTask = pdfjsLib.getDocument({
    data: bytes.slice(0),
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
  });
  let doc: PDFDocumentProxy;
  try {
    doc = await loadingTask.promise;
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'PasswordException') {
      throw new ImportError(
        errorInfo(
          'password',
          'Password-protected PDF',
          'This PDF is password-protected. Remove its password and try again.',
          ['choose'],
        ),
      );
    }
    throw new ImportError(
      errorInfo(
        'failed',
        "Couldn't read this PDF",
        'It may be damaged or use an unsupported format. Try the file again or choose another PDF.',
        ['choose', 'retry'],
      ),
    );
  }

  try {
    const pageCount = doc.numPages;
    if (pageCount <= 0) {
      throw new ImportError(
        errorInfo(
          'failed',
          "Couldn't read this PDF",
          'The PDF has no pages. Choose another file.',
          ['choose'],
        ),
      );
    }
    onProgress?.({ stage: 'Reading metadata', current: 0, total: pageCount });
    let title = '';
    let author = '';
    let subject = '';
    try {
      const meta = await doc.getMetadata();
      const info = meta.info as unknown as Record<string, unknown>;
      title = cleanMetaString(info.Title);
      author = cleanMetaString(info.Author);
      subject = cleanMetaString(info.Subject);
    } catch {
      // Metadata is optional.
    }

    const outline = await flattenOutline(doc);
    checkAborted(options.signal);

    const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);
    const pageDataList: PageData[] = await mapWithConcurrency(
      pageNumbers,
      PAGE_EXTRACTION_CONCURRENCY,
      options.signal,
      async (pageNumber) => {
        checkAborted(options.signal);
        const page = await doc.getPage(pageNumber);
        try {
          const viewport = page.getViewport({ scale: 1 });
          const textContent = await page.getTextContent();
          checkAborted(options.signal);
          return {
            pageNumber,
            width: viewport.width,
            height: viewport.height,
            fragments: textFragmentsFromPage(page, textContent, viewport),
            images: [] as RawImage[],
            page,
          };
        } catch (error) {
          page.cleanup();
          throw error;
        }
      },
      (completed) => {
        onProgress?.({
          stage: 'Extracting text',
          current: completed,
          total: pageCount,
        });
      },
    );
    let totalTextChars = 0;
    let textPages = 0;
    for (const page of pageDataList) {
      const pageChars = page.fragments.reduce(
        (sum, f) => sum + f.text.trim().length,
        0,
      );
      totalTextChars += pageChars;
      if (pageChars >= 12) textPages++;
    }

    if (
      totalTextChars < Math.max(30, pageCount * 8) ||
      textPages === 0 ||
      (textPages / pageCount < 0.25 && totalTextChars < pageCount * 60)
    ) {
      throw new ImportError({
        ...errorInfo(
          'scanned',
          'Scanned PDF detected',
          'This looks like a scanned or image-only PDF. You can read it with on-device OCR, or choose a text-based PDF.',
          ['ocr', 'choose', 'back'],
        ),
        ocrPageCount: pageCount,
      });
    }

    checkAborted(options.signal);

    // Extract figures only after the scanned-PDF check succeeds: rejected
    // image-only imports no longer pay for operator-list/image work on every
    // page, and the cover is rendered only for documents that are kept.
    const perPageImageBudget = 4;
    let totalImages = 0;
    let cover: string | null = null;
    for (const pageRecord of pageDataList) {
      const pageNumber = pageRecord.pageNumber;
      const limit = Math.min(perPageImageBudget, 24 - totalImages);
      if (pageNumber !== 1 && limit <= 0) continue;
      checkAborted(options.signal);
      onProgress?.({
        stage: 'Extracting figures',
        current: pageNumber,
        total: pageCount,
      });
      const page = pageRecord.page;
      if (!page) continue;
      try {
        if (pageNumber === 1) cover = await renderCover(page);
        if (limit > 0) {
          const images = await extractPageImages(page, limit);
          totalImages += images.length;
          pageRecord.images = images;
        }
      } finally {
        pageRecord.page = undefined;
        page.cleanup();
      }
    }
    checkAborted(options.signal);

    onProgress?.({ stage: 'Building chapters', current: pageCount, total: pageCount });

    const rawLinesByPage = new Map<number, LayoutLine[]>();
    const pageHeights = new Map<number, number>();
    const pageWidths = new Map<number, number>();
    for (const page of pageDataList) {
      rawLinesByPage.set(
        page.pageNumber,
        buildLines(page.fragments, page.width, page.height),
      );
      pageHeights.set(page.pageNumber, page.height);
      pageWidths.set(page.pageNumber, page.width);
    }
    const cleanedLines = removeRunningHeadersFooters(
      rawLinesByPage,
      pageHeights,
      pageCount,
    );
    const stats = computeLayoutStats(cleanedLines);
    const blocks: ExtractedBlock[] = [];
    for (const page of pageDataList) {
      const lines = cleanedLines.get(page.pageNumber) ?? [];
      blocks.push(
        ...layoutPage(
          lines,
          page.pageNumber,
          page.width,
          page.height,
          stats,
        ),
      );
    }
    if (blocks.length === 0) {
      throw new ImportError({
        ...errorInfo(
          'insufficient',
          'Not enough text — OCR available',
          "This PDF doesn't contain enough selectable text to import. You can try on-device OCR, or choose a text-based PDF.",
          ['ocr', 'choose', 'back'],
        ),
        ocrPageCount: pageCount,
      });
    }

    const structural = classifyStructural(blocks, pageCount);
    blocks.forEach((block, index) => {
      const categories = structural[index];
      if (categories.length > 0) {
        block.layout = { ...block.layout, structural: categories };
      }
    });

    const structure = buildStructure(blocks, outline, documentId);
    title = title || file.name.replace(/\.pdf$/i, '') || 'Untitled';
    author = author || 'Unknown author';

    // Figures: place each image before a caption on the same page when one
    // exists, otherwise before the first paragraph on that page.
    const figures: Figure[] = [];
    let figureOrder = 0;
    for (const page of pageDataList) {
      if (page.images.length === 0) continue;
      const chapter =
        structure.chapters.find((c) =>
          c.paragraphs.some((p) => p.sourcePage === page.pageNumber),
        ) ?? structure.chapters[structure.chapters.length - 1];
      if (!chapter) continue;
      const pageParagraphs = chapter.paragraphs.filter(
        (p) => p.sourcePage === page.pageNumber,
      );
      const caption = pageParagraphs.find((p) => isCaptionText(p.text));
      for (const image of page.images) {
        const before = caption?.id ?? pageParagraphs[0]?.id ?? null;
        figures.push({
          id: `${documentId}-f${figureOrder}`,
          documentId,
          chapterId: chapter.id,
          orderIndex: figureOrder,
          beforeParagraphId: before,
          sourcePage: page.pageNumber,
          caption: caption?.text ?? '',
          dataUrl: image.dataUrl,
          width: image.width,
          height: image.height,
        });
        figureOrder++;
      }
    }

    const now = Date.now();
    const book: Document = {
      id: documentId,
      format: 'pdf',
      title,
      author,
      fileName: file.name,
      contentHash,
      pageCount,
      coverDataUrl: cover,
      description: subject || buildDescription(blocks, `${title} by ${author}.`),
      tags: [],
      collection: null,
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null,
      listenedAt: null,
      sizeBytes: file.size,
      pdfBytes: buffer,
      toc: structure.toc,
      progressPercent: 0,
      progressChapterTitle: null,
      sample: Boolean(options.sample),
    };

    onProgress?.({ stage: 'Ready', current: pageCount, total: pageCount });
    return { book, chapters: structure.chapters, figures };
  } finally {
    try {
      await doc.destroy();
    } catch {
      // Already destroyed.
    }
  }
}
