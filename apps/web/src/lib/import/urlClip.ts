import type {
  Document,
  Figure,
  ImportSummary,
  StoredChapter,
} from '../../types';
import { sha256Hex } from '../hash';
import { ImportError, throwIfAborted } from '../importErrors';
import {
  fetchUrlForClip,
  isTauriRuntime,
  type FetchedUrlResponse,
} from '../platform';
import { MAX_HTML_BYTES, MAX_TEXT_BYTES } from './blocks';
import { parseHtmlDocument } from './htmlImport';
import { parseTextDocument } from './textImport';

export interface ClippedUrlResult {
  document: Document;
  chapters: StoredChapter[];
  figures: Figure[];
  originalBytes: ArrayBuffer;
  summary: ImportSummary;
}

export function validateClipUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ImportError({
      code: 'url-scheme',
      title: 'Enter a page URL',
      message: 'Paste an http:// or https:// address to clip a web page.',
      actions: ['choose'],
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ImportError({
      code: 'url-scheme',
      title: 'Enter a valid URL',
      message: 'Use a full http:// or https:// address, for example https://example.com/article.',
      actions: ['choose'],
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ImportError({
      code: 'url-scheme',
      title: 'Only web pages can be clipped',
      message: 'URL clipping supports http:// and https:// addresses only.',
      actions: ['choose'],
    });
  }
  if (parsed.username || parsed.password) {
    throw new ImportError({
      code: 'url-scheme',
      title: 'Remove credentials from the URL',
      message: 'URLs with embedded usernames or passwords are not supported.',
      actions: ['choose'],
    });
  }
  return parsed.toString();
}

export function clipUrlAvailable(): boolean {
  return isTauriRuntime();
}

function fileNameFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const segment = parsed.pathname.split('/').filter(Boolean).pop();
    if (segment) {
      const decoded = decodeURIComponent(segment);
      if (/\.[a-z0-9]{2,5}$/i.test(decoded)) return decoded;
      return `${decoded}.html`;
    }
    return `${parsed.hostname || 'clipped-page'}.html`;
  } catch {
    return 'clipped-page.html';
  }
}

/**
 * Desktop-only URL clipping: fetches the page through Tauri (no CORS), then
 * extracts article text through the same HTML pipeline as file imports.
 * Never runs on load; only called from an explicit user action.
 */
export async function clipUrlToParsedDocument(
  rawUrl: string,
  options: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    now?: number;
    fetchUrl?: (url: string) => Promise<FetchedUrlResponse>;
  } = {},
): Promise<ClippedUrlResult> {
  if (!isTauriRuntime() && !options.fetchUrl) {
    throw new ImportError({
      code: 'unsupported',
      title: 'URL clipping is desktop-only',
      message:
        'Paste the page content instead on the web, or use the Goosh desktop app to clip a URL.',
      actions: ['choose'],
    });
  }
  const url = validateClipUrl(rawUrl);
  throwIfAborted(options.signal);
  const fetcher = options.fetchUrl ?? fetchUrlForClip;
  let response: FetchedUrlResponse;
  try {
    response = await fetcher(url);
  } catch (error) {
    if (error instanceof ImportError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const tooLarge = /too large|size limit|too big/i.test(message);
    throw new ImportError({
      code: tooLarge ? 'url-too-large' : 'url-failed',
      title: tooLarge ? 'Page is too large to clip' : "Couldn't fetch this page",
      message: tooLarge
        ? 'The page exceeds the 5 MB clipping limit. Paste the article text instead.'
        : 'The page could not be fetched. Check the address and your connection, or paste the page content instead.',
      actions: ['choose', 'retry'],
    });
  }
  throwIfAborted(options.signal);
  const finalUrl = validateClipUrl(response.finalUrl || url);
  const contentType = response.contentType.toLowerCase().split(';')[0].trim();
  const bytes = response.bytes;
  const text = new TextDecoder('utf-8').decode(bytes);
  const contentHash = await sha256Hex(bytes);

  if (contentType.includes('html') || contentType.includes('xml') || /<html[\s>]/i.test(text) || /<!doctype html/i.test(text)) {
    if (bytes.byteLength > MAX_HTML_BYTES) {
      throw new ImportError({
        code: 'too-large',
        title: 'Page is too large to clip',
        message: 'This page exceeds the clipping size limit. Paste the article text instead.',
        actions: ['choose'],
      });
    }
    const parsed = await parseHtmlDocument(text, {
      fileName: fileNameFromUrl(finalUrl),
      baseUrl: finalUrl,
      sourceUrl: finalUrl,
      contentHash,
      originalBytes: bytes,
      now: options.now,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });
    if (parsed.chapters.every((chapter) => chapter.paragraphs.length === 0)) {
      throw new ImportError({
        code: 'empty',
        title: 'No article text found',
        message: 'This page had no extractable article text. Try another page or paste the content.',
        actions: ['choose', 'retry'],
      });
    }
    const paragraphs = parsed.chapters.reduce(
      (sum, chapter) => sum + chapter.paragraphs.length,
      0,
    );
    return {
      document: parsed.document,
      chapters: parsed.chapters,
      figures: parsed.figures,
      originalBytes: bytes,
      summary: {
        format: 'html',
        chapters: parsed.chapters.length,
        paragraphs,
        figures: parsed.figures.length,
        words: parsed.wordCount,
        sourceUrl: finalUrl,
      },
    };
  }

  if (contentType.startsWith('text/plain') || contentType === '') {
    if (bytes.byteLength > MAX_TEXT_BYTES || !text.trim()) {
      throw new ImportError({
        code: 'empty',
        title: 'Nothing to clip from this page',
        message: 'The fetched content was empty or not HTML/text. Try another address.',
        actions: ['choose', 'retry'],
      });
    }
    const parsed = parseTextDocument(text, {
      fileName: fileNameFromUrl(finalUrl).replace(/\.html$/, '.txt'),
      contentHash,
      originalBytes: bytes,
      sourceUrl: finalUrl,
      now: options.now,
    });
    const paragraphs = parsed.chapters.reduce(
      (sum, chapter) => sum + chapter.paragraphs.length,
      0,
    );
    return {
      document: parsed.document,
      chapters: parsed.chapters,
      figures: parsed.figures,
      originalBytes: bytes,
      summary: {
        format: 'text',
        chapters: parsed.chapters.length,
        paragraphs,
        figures: 0,
        words: parsed.wordCount,
        sourceUrl: finalUrl,
      },
    };
  }

  throw new ImportError({
    code: 'unsupported',
    title: 'Unsupported page type',
    message: `URL clipping supports HTML and plain-text pages (got ${contentType}). Paste the article content instead.`,
    actions: ['choose'],
  });
}

