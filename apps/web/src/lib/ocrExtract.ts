import type { PDFDocumentProxy } from 'pdfjs-dist';
import { pdfjsLib } from './pdf';
import { sha256Hex } from './hash';
import { ImportError, isAbortError } from './pdfExtract';
import {
  MAX_OCR_PAGES,
  OCR_COPY,
  OCR_COVER_MAX_WIDTH,
  OCR_PAGE_MAX_WIDTH,
  buildOcrDocument,
} from './ocr';

interface OcrWorkerLike {
  recognize: (image: Blob | HTMLCanvasElement | string) => Promise<{
    data?: { text?: string; confidence?: number };
  }>;
  terminate: () => Promise<unknown>;
}

interface TesseractGlobal {
  createWorker: (
    lang: string,
    oem: number,
    options: Record<string, unknown>,
  ) => Promise<OcrWorkerLike>;
}

declare global {
  interface Window {
    Tesseract?: unknown;
  }
}

function tesseractGlobal(): TesseractGlobal | null {
  if (typeof window === 'undefined') return null;
  if (!('Tesseract' in window)) return null;
  const candidate = window.Tesseract;
  if (!candidate || typeof candidate !== 'object') return null;
  if (!('createWorker' in candidate)) return null;
  if (typeof candidate.createWorker !== 'function') return null;
  return candidate as TesseractGlobal;
}

let scriptPromise: Promise<void> | null = null;

export function ocrRuntimeSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
}

function assetUrl(name: string): string {
  const base = import.meta.env.BASE_URL || '/';
  return new URL(`ocr/${name}`, new URL(base, window.location.origin)).toString();
}

function loadTesseractScript(): Promise<TesseractGlobal> {
  const existing = tesseractGlobal();
  if (existing) return Promise.resolve(existing);
  if (!ocrRuntimeSupported()) {
    return Promise.reject(new Error(OCR_COPY.unavailable));
  }
  if (!scriptPromise) {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    scriptPromise = promise;
    const script = document.createElement('script');
    script.src = assetUrl('tesseract.min.js');
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      script.remove();
      reject(new Error(OCR_COPY.unavailable));
    };
    document.head.appendChild(script);
  }
  return scriptPromise.then(() => {
    const loaded = tesseractGlobal();
    if (!loaded) throw new Error(OCR_COPY.unavailable);
    return loaded;
  });
}

let workerPromise: Promise<OcrWorkerLike> | null = null;

function getWorker(onProgress?: (ratio: number) => void): Promise<OcrWorkerLike> {
  if (workerPromise) return workerPromise;
  workerPromise = loadTesseractScript()
    .then((tesseract) =>
      tesseract.createWorker('eng', 1, {
        workerPath: assetUrl('worker.min.js'),
        corePath: assetUrl('tesseract-core-lstm.wasm.js'),
        langPath: assetUrl(''),
        workerBlobURL: false,
        cacheMethod: 'none',
        logger: (message: { progress?: number; status?: string }) => {
          if (
            message.status === 'recognizing text' &&
            typeof message.progress === 'number'
          ) {
            onProgress?.(message.progress);
          }
        },
      }),
    )
    .catch((error) => {
      workerPromise = null;
      if (error instanceof ImportError) throw error;
      throw new ImportError({
        code: 'ocr-failed',
        title: "OCR couldn't read this PDF",
        message: OCR_COPY.failed,
        actions: ['choose', 'retry'],
      });
    });
  return workerPromise;
}

async function disposeWorker(): Promise<void> {
  const current = workerPromise;
  workerPromise = null;
  if (!current) return;
  try {
    const worker = await current;
    await worker.terminate();
  } catch {
    // Ignore cleanup failures.
  }
}

export async function disposeOcrWorker(): Promise<void> {
  await disposeWorker();
}

/**
 * Runs on-device OCR on a single image (used by image document imports).
 * Reuses the shared bundled Tesseract worker; rejects with ImportError when
 * OCR is unavailable so callers can fail closed with a clear message.
 */
export async function recognizeImageText(
  image: Blob | string,
  options: {
    signal?: AbortSignal;
    onProgress?: (ratio: number) => void;
  } = {},
): Promise<string> {
  const { signal, onProgress } = options;
  checkAborted(signal);
  if (!ocrRuntimeSupported()) {
    throw new ImportError({
      code: 'ocr-failed',
      title: 'On-device OCR unavailable',
      message: OCR_COPY.unavailable,
      actions: ['choose'],
    });
  }
  const worker = await getWorker(onProgress);
  checkAborted(signal);
  try {
    const result = await worker.recognize(image);
    checkAborted(signal);
    return result.data?.text?.trim() ?? '';
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (error instanceof ImportError) throw error;
    await disposeWorker();
    throw new ImportError({
      code: 'ocr-failed',
      title: "OCR couldn't read this image",
      message: 'On-device OCR failed while reading this image. Try again or choose another file.',
      actions: ['choose', 'retry'],
    });
  }
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error('Import cancelled');
    error.name = 'AbortError';
    throw error;
  }
}

async function renderPage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  maxWidth: number,
  mimeType: 'image/jpeg' | 'image/png',
  quality = 0.86,
): Promise<{ dataUrl: string; blob?: Blob } | null> {
  const page = await doc.getPage(pageNumber);
  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2.5, maxWidth / Math.max(1, baseViewport.width));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: context, viewport }).promise;
    const dataUrl = canvas.toDataURL(mimeType, quality);
    if (mimeType === 'image/jpeg') {
      const { promise, resolve } = Promise.withResolvers<Blob | null>();
      canvas.toBlob((value) => resolve(value), mimeType, quality);
      const blob = await promise;
      return { dataUrl, blob: blob ?? undefined };
    }
    return { dataUrl };
  } finally {
    page.cleanup();
  }
}

export interface OcrExtractOptions {
  onProgress?: (progress: { stage: string; current: number; total: number }) => void;
  signal?: AbortSignal;
}

/** Runs Tesseract.js OCR on rendered PDF pages and builds a reflowed book. */
export async function extractPdfWithOcr(
  file: File,
  options: OcrExtractOptions = {},
): Promise<{
  book: Awaited<ReturnType<typeof buildOcrDocument>>['book'];
  chapters: Awaited<ReturnType<typeof buildOcrDocument>>['chapters'];
  figures: Awaited<ReturnType<typeof buildOcrDocument>>['figures'];
}> {
  const { onProgress, signal } = options;
  try {
    checkAborted(signal);
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const header = new TextDecoder('latin1').decode(bytes.slice(0, 5));
    if (header !== '%PDF-') {
      throw new ImportError({
        code: 'not-pdf',
        title: 'Not a PDF file',
        message: 'Only PDF files can be imported into Goosh. Choose a .pdf file.',
        actions: ['choose'],
      });
    }
    const contentHash = await sha256Hex(buffer);
    checkAborted(signal);
    onProgress?.({ stage: 'Reading pages', current: 0, total: 1 });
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
        throw new ImportError({
          code: 'password',
          title: 'Password-protected PDF',
          message: OCR_COPY.password,
          actions: ['choose'],
        });
      }
      throw new ImportError({
        code: 'failed',
        title: "Couldn't read this PDF",
        message: 'It may be damaged or use an unsupported format. Try the file again or choose another PDF.',
        actions: ['choose', 'retry'],
      });
    }
    try {
      const pageCount = doc.numPages;
      if (pageCount <= 0) {
        throw new ImportError({
          code: 'failed',
          title: "Couldn't read this PDF",
          message: 'The PDF has no pages. Choose another file.',
          actions: ['choose'],
        });
      }
      if (pageCount > MAX_OCR_PAGES) {
        throw new ImportError({
          code: 'ocr-page-limit',
          title: 'Too many pages for OCR',
          message: OCR_COPY.pageLimit(pageCount),
          actions: ['choose'],
          ocrPageCount: pageCount,
        });
      }
      let title = '';
      let author = '';
      try {
        const meta = await doc.getMetadata();
        const info = meta.info as unknown as Record<string, unknown>;
        title = typeof info.Title === 'string' ? info.Title.trim() : '';
        author = typeof info.Author === 'string' ? info.Author.trim() : '';
      } catch {
        // Metadata is optional.
      }
      if (!ocrRuntimeSupported()) {
        throw new ImportError({
          code: 'ocr-failed',
          title: 'On-device OCR unavailable',
          message: OCR_COPY.unavailable,
          actions: ['choose'],
        });
      }
      const pageTexts: Array<string | null> = [];
      let pageProgress = 0;
      const worker = await getWorker((ratio) => {
        const current = pageProgress + ratio;
        onProgress?.({
          stage: `Running on-device OCR: page ${Math.min(MAX_OCR_PAGES, Math.max(1, pageProgress + 1))} of ${pageCount}`,
          current,
          total: pageCount,
        });
      });
      for (let page = 1; page <= pageCount; page++) {
        checkAborted(signal);
        pageProgress = page - 1;
        onProgress?.({
          stage: `Running on-device OCR: page ${page} of ${pageCount}`,
          current: page - 1,
          total: pageCount,
        });
        const rendered = await renderPage(
          doc,
          page,
          OCR_PAGE_MAX_WIDTH,
          'image/jpeg',
          0.86,
        );
        checkAborted(signal);
        if (!rendered) {
          pageTexts.push(null);
          continue;
        }
        try {
          const result = await worker.recognize(rendered.blob ?? rendered.dataUrl);
          checkAborted(signal);
          const text = result.data?.text?.trim() ?? '';
          pageTexts.push(text.length > 0 ? text : null);
        } catch (error) {
          if (error instanceof ImportError) throw error;
          await disposeWorker();
          throw new ImportError({
            code: 'ocr-failed',
            title: "OCR couldn't read this PDF",
            message: OCR_COPY.failed,
            actions: ['choose', 'retry'],
          });
        }
        onProgress?.({
          stage: 'Building chapters',
          current: page,
          total: pageCount,
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      checkAborted(signal);
      if (pageTexts.every((text) => !text || text.trim().length === 0)) {
        throw new ImportError({
          code: 'ocr-no-text',
          title: 'No readable text found',
          message: OCR_COPY.noText,
          actions: ['choose', 'retry'],
        });
      }
      onProgress?.({ stage: 'Building chapters', current: pageCount, total: pageCount });
      let coverDataUrl: string | null = null;
      try {
        const cover = await renderPage(doc, 1, OCR_COVER_MAX_WIDTH, 'image/jpeg', 0.82);
        coverDataUrl = cover?.dataUrl ?? null;
      } catch {
        coverDataUrl = null;
      }
      const documentBuild = buildOcrDocument({
        file,
        contentHash,
        pageTexts,
        title,
        author,
        coverDataUrl,
        sizeBytes: buffer.byteLength,
      });
      return documentBuild;
    } finally {
      try {
        await doc.destroy();
      } catch {
        // Ignore.
      }
    }
  } catch (error) {
    if (isAbortError(error)) {
      await disposeWorker();
      throw error;
    }
    if (error instanceof ImportError) throw error;
    const message = error instanceof Error ? error.message : OCR_COPY.failed;
    if (message === OCR_COPY.noText) {
      throw new ImportError({
        code: 'ocr-no-text',
        title: 'No readable text found',
        message: OCR_COPY.noText,
        actions: ['choose', 'retry'],
      });
    }
    throw new ImportError({
      code: 'ocr-failed',
      title: "OCR couldn't read this PDF",
      message: OCR_COPY.failed,
      actions: ['choose', 'retry'],
    });
  }
}
