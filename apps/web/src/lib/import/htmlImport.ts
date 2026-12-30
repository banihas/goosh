import { Readability } from '@mozilla/readability';
import type {
  Document as GooshDocument,
  Figure,
  StoredChapter,
  TocEntry,
} from '../../types';
import { sha256Hex } from '../hash';
import { ImportError, throwIfAborted } from '../importErrors';
import {
  bytesToDataUrl,
  cleanText,
  finalizeParsedContent,
  makeImportedDocument,
  MAX_FIGURE_BYTES,
  MAX_FIGURES,
  MAX_HTML_BYTES,
  type ImportBlock,
  type ImportChapter,
  type ParsedContent,
  type ParsedFigureSpec,
} from './blocks';
import type { ImportOptions, ParsedImport } from './types';

const REMOVE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'iframe',
  'object',
  'embed',
  'form',
  'button',
  'input',
  'select',
  'textarea',
  'svg',
  'canvas',
  'nav',
  'header',
  'footer',
  'aside',
  'template',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[hidden]',
  '[aria-hidden="true"]',
].join(',');

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
]);

const SAFE_DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,/i;
const RELATIVE_SRC_PREFIX = 'goosh-relative:';

interface PendingImage {
  chapterIndex: number;
  beforeBlockIndex: number;
  alt: string;
  caption: string;
  /** Raw src attribute as authored (for container-relative resolution). */
  rawSrc: string | null;
  src: string | null;
  dataUrl: string | null;
}

export interface HtmlExtractOptions {
  baseUrl?: string;
  /** Split into new chapters at h1/h2 headings (true for HTML/DOCX). */
  splitChapters?: boolean;
  fallbackTitle?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Limit images fetched during extraction. */
  fetchImages?: boolean;
}

export interface ExtractedHtml {
  title: string;
  author: string;
  description: string;
  language?: string;
  tags: string[];
  coverUrl: string | null;
  chapters: ImportChapter[];
  pendingImages: PendingImage[];
}

function textOf(element: Element): string {
  return cleanText(element.textContent ?? '');
}

function chooseChapterHeadingLevel(levels: number[]): number {
  if (levels.length === 0) return 2;
  const h1Count = levels.filter((level) => level === 1).length;
  const h2Count = levels.filter((level) => level === 2).length;
  if (h1Count >= 2) return 1;
  if (h2Count > 0) return 2;
  if (h1Count === 1) return 1;
  const deeper = levels.filter((level) => level >= 3);
  return deeper.length > 0 ? Math.min(...deeper) : 2;
}

function hasBlockChildren(element: Element): boolean {
  for (const child of Array.from(element.children)) {
    if (BLOCK_TAGS.has(child.tagName.toLowerCase())) return true;
  }
  return false;
}

function parseHtmlDoc(html: string): globalThis.Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function firstMeta(doc: globalThis.Document, selectors: string[]): string {
  for (const selector of selectors) {
    const element = doc.querySelector(selector);
    const content = element?.getAttribute('content');
    if (content && content.trim()) return cleanText(content);
  }
  return '';
}

/**
 * Extracts clean article blocks from an HTML document. Uses Readability when
 * it yields an article and falls back to a sanitized body extraction that
 * removes scripts, styles and page chrome without executing anything.
 */
export function extractHtmlContent(
  html: string,
  options: HtmlExtractOptions = {},
): ExtractedHtml {
  const splitChapters = options.splitChapters !== false;
  const doc = parseHtmlDoc(html);
  const docTitle = cleanText(doc.title ?? '');
  const metaAuthor = firstMeta(doc, [
    'meta[name="author"]',
    'meta[property="article:author"]',
    'meta[name="byl"]',
  ]);
  const metaDescription = firstMeta(doc, [
    'meta[name="description"]',
    'meta[property="og:description"]',
  ]);
  const language =
    cleanText(doc.documentElement.getAttribute('lang') ?? '') ||
    cleanText(doc.documentElement.getAttribute('xml:lang') ?? '') ||
    firstMeta(doc, ['meta[http-equiv="content-language"]']) ||
    undefined;
  const ogImage = firstMeta(doc, [
    'meta[property="og:image"]',
    'meta[name="twitter:image"]',
  ]);
  const keywords = firstMeta(doc, ['meta[name="keywords"]']);
  const tags = keywords
    ? keywords
        .split(',')
        .map((tag) => cleanText(tag))
        .filter(Boolean)
    : [];

  // Keep relative image sources intact through Readability's URL rewrite:
  // they are resolved later against an explicit base (URL clips) or the
  // containing archive (EPUB), never against the app's own origin.
  doc.querySelectorAll('img').forEach((img) => {
    const raw =
      img.getAttribute('src') ??
      img.getAttribute('data-src') ??
      img.getAttribute('data-original') ??
      '';
    const trimmed = raw.trim();
    if (
      trimmed &&
      !/^[a-z][a-z0-9+.-]*:/i.test(trimmed) &&
      !trimmed.startsWith('//')
    ) {
      img.setAttribute('src', `${RELATIVE_SRC_PREFIX}${trimmed}`);
      img.removeAttribute('data-src');
      img.removeAttribute('data-original');
    }
  });

  let articleTitle = '';
  let byline = '';
  let excerpt = '';
  let articleLanguage = '';
  let root: Element | null = null;

  const sanitizedBodyRoot = (): Element | null => {
    const bodyClone = doc.body?.cloneNode(true) as HTMLElement | undefined;
    if (!bodyClone) return null;
    const articleCandidate =
      bodyClone.querySelector('article') ??
      bodyClone.querySelector('main') ??
      bodyClone.querySelector('[role="main"]');
    const candidate =
      articleCandidate && textOf(articleCandidate).length > 120
        ? articleCandidate
        : bodyClone;
    candidate
      .querySelectorAll(REMOVE_SELECTORS)
      .forEach((element) => element.remove());
    return candidate;
  };

  // Readability works on a clone; keep the original doc for metadata/fallback.
  try {
    const clone = doc.cloneNode(true) as globalThis.Document;
    const article = new Readability(clone).parse();
    if (article?.content && (article.textContent ?? '').trim().length > 0) {
      const contentDoc = parseHtmlDoc(article.content);
      root = contentDoc.body;
      articleTitle = cleanText(article.title ?? '');
      byline = cleanText(article.byline ?? article.siteName ?? '');
      excerpt = cleanText(article.excerpt ?? '');
      articleLanguage = cleanText(article.lang ?? '');
    }
  } catch (error) {
    console.warn('Readability failed; using sanitized body extraction', error);
  }

  const useFallback = !root || (root.textContent ?? '').trim().length === 0;

  if (useFallback) {
    root = sanitizedBodyRoot();
  }
  if (root) {
    root.querySelectorAll(REMOVE_SELECTORS).forEach((element) => element.remove());
  }

  // Readability sometimes strips semantic headings from an article; keep the
  // sanitized body when it is the only source that still carries headings.
  if (
    root &&
    !useFallback &&
    root.querySelectorAll('h1,h2,h3,h4,h5,h6').length === 0
  ) {
    const fallbackRoot = sanitizedBodyRoot();
    if (
      fallbackRoot &&
      textOf(fallbackRoot).length > 0 &&
      fallbackRoot.querySelectorAll('h1,h2,h3,h4,h5,h6').length > 0
    ) {
      root = fallbackRoot;
    }
  }

  const title =
    articleTitle ||
    docTitle ||
    (root ? cleanText(root.querySelector('h1')?.textContent ?? '') : '') ||
    options.fallbackTitle ||
    'Untitled page';
  const author = metaAuthor || byline.replace(/^by\s+/i, '');

  const fallbackTitle = title || options.fallbackTitle || 'Untitled page';
  const chapters: ImportChapter[] = [];
  const pendingImages: PendingImage[] = [];
  let current: ImportChapter = { title: fallbackTitle, blocks: [] };
  chapters.push(current);

  const headingLevels = root
    ? Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6'))
        .filter((element) => textOf(element).length > 0)
        .map((element) => Number(element.tagName.toLowerCase().slice(1)))
    : [];
  const chapterHeadingLevel = chooseChapterHeadingLevel(headingLevels);

  const startChapter = (chapterTitle: string) => {
    if (!splitChapters) return;
    if (current.blocks.length > 0) {
      current = { title: chapterTitle.trim() || fallbackTitle, blocks: [] };
      chapters.push(current);
    } else {
      current.title = chapterTitle.trim() || current.title;
    }
  };

  const pushBlock = (block: ImportBlock) => {
    if (block.text.trim()) current.blocks.push(block);
  };

  const imageSourceOf = (img: Element): string | null => {
    const raw =
      img.getAttribute('src') ??
      img.getAttribute('data-src') ??
      img.getAttribute('data-original') ??
      '';
    let trimmed = raw.trim();
    if (trimmed.startsWith(RELATIVE_SRC_PREFIX)) {
      trimmed = trimmed.slice(RELATIVE_SRC_PREFIX.length);
    }
    return trimmed.length > 0 ? trimmed : null;
  };

  const resolveUrl = (raw: string): string | null => {
    try {
      // Relative URLs only resolve when a base is known (URL clip, or HTML
      // with an explicit base); containers like EPUB resolve their own paths.
      if (!options.baseUrl && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
      const url = options.baseUrl ? new URL(raw, options.baseUrl) : new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'data:') {
        return null;
      }
      return url.toString();
    } catch {
      return null;
    }
  };

  const queueImage = (img: Element, caption = '') => {
    const rawSrc = imageSourceOf(img);
    if (!rawSrc) return;
    const alt = cleanText(img.getAttribute('alt') ?? '');
    let dataUrl: string | null = null;
    let resolved: string | null = null;
    if (SAFE_DATA_IMAGE.test(rawSrc)) {
      dataUrl = rawSrc;
    } else {
      resolved = resolveUrl(rawSrc);
    }
    if (!dataUrl && !resolved && /^[a-z][a-z0-9+.-]*:/i.test(rawSrc)) return;
    pendingImages.push({
      chapterIndex: chapters.length - 1,
      beforeBlockIndex: current.blocks.length,
      alt,
      caption: caption || alt || cleanText(img.getAttribute('title') ?? ''),
      rawSrc,
      src: resolved,
      dataUrl,
    });
  };

  const collectImagesIn = (element: Element, caption = '') => {
    element.querySelectorAll('img').forEach((img) => queueImage(img, caption));
  };

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = cleanText(node.textContent ?? '');
      if (text) pushBlock({ kind: 'body', text });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();

    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
      const level = Number(tag.slice(1));
      const text = textOf(element);
      if (!text) return;
      if (splitChapters && level === chapterHeadingLevel) {
        startChapter(text);
      } else if (splitChapters && level < chapterHeadingLevel) {
        if (current.blocks.length === 0) {
          // A leading title above the chapter level is represented by the
          // document's title instead of becoming a one-heading chapter.
          current.title = text;
          return;
        }
      } else if (
        current.blocks.length === 0 &&
        current.title === fallbackTitle
      ) {
        current.title = text;
      }
      pushBlock({ kind: 'heading', level, text });
      return;
    }

    if (tag === 'p') {
      collectImagesIn(element);
      const text = textOf(element);
      if (text) pushBlock({ kind: 'body', text });
      return;
    }

    if (tag === 'blockquote') {
      collectImagesIn(element);
      const text = cleanText(
        Array.from(element.querySelectorAll('p, li'))
          .map((item) => item.textContent ?? '')
          .join('\n'),
      ) || textOf(element);
      if (text) pushBlock({ kind: 'quote', text });
      return;
    }

    if (tag === 'pre') {
      const code = (element.textContent ?? '').replace(/\s+$/g, '');
      if (code.trim()) pushBlock({ kind: 'code', text: code });
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(element.querySelectorAll('li'));
      for (const item of items) {
        const clone = item.cloneNode(true) as Element;
        clone.querySelectorAll('ul, ol').forEach((nested) => nested.remove());
        collectImagesIn(clone);
        const text = textOf(clone);
        if (text) pushBlock({ kind: 'listItem', text });
      }
      return;
    }

    if (tag === 'table') {
      const rows: string[] = [];
      const caption = cleanText(element.querySelector('caption')?.textContent ?? '');
      element.querySelectorAll('tr').forEach((row) => {
        const cells = Array.from(row.querySelectorAll('th, td'))
          .map((cell) => textOf(cell))
          .filter(Boolean);
        if (cells.length > 0) rows.push(cells.join(' | '));
      });
      if (rows.length > 0) {
        pushBlock({
          kind: 'table',
          text: `${caption ? `${caption}\n` : ''}${rows.join('\n')}`,
        });
        return;
      }
    }

    if (tag === 'figure') {
      const caption = cleanText(element.querySelector('figcaption')?.textContent ?? '');
      const images = Array.from(element.querySelectorAll('img'));
      if (images.length > 0) {
        images.forEach((img) => queueImage(img, caption));
        const text = cleanText(
          Array.from(element.children)
            .filter((child) => child.tagName.toLowerCase() !== 'img' && child.tagName.toLowerCase() !== 'figcaption')
            .map((child) => child.textContent ?? '')
            .join(' '),
        );
        if (text) pushBlock({ kind: 'body', text });
        return;
      }
    }

    if (tag === 'img') {
      queueImage(element);
      return;
    }

    if (tag === 'br' || tag === 'hr') return;

    if (tag === 'div' || tag === 'section' || tag === 'article' || tag === 'main' || tag === 'span' || tag === 'body' || tag === 'li' || tag === 'dt' || tag === 'dd') {
      if (!hasBlockChildren(element) && !element.querySelector('img')) {
        const text = textOf(element);
        if (text) pushBlock({ kind: 'body', text });
        collectImagesIn(element);
        return;
      }
      for (const child of Array.from(element.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          const text = cleanText(child.textContent ?? '');
          if (text) pushBlock({ kind: 'body', text });
        } else {
          walk(child);
        }
      }
      return;
    }

    for (const child of Array.from(element.childNodes)) walk(child);
  };

  if (root) {
    for (const child of Array.from(root.childNodes)) walk(child);
  } else {
    const bodyText = cleanText(doc.body?.textContent ?? '');
    if (bodyText) pushBlock({ kind: 'body', text: bodyText });
  }

  // Keep every chapter that carries content, including headings only; drop
  // truly empty buckets while preserving a single empty fallback chapter.
  const cleanedChapters = chapters.filter(
    (chapter, index) =>
      chapter.blocks.length > 0 || (chapters.length === 1 && index === 0),
  );
  const chapterIndexMap = new Map<ImportChapter, number>();
  cleanedChapters.forEach((chapter, index) => chapterIndexMap.set(chapter, index));
  let nextChapterIndex = 0;
  for (const chapter of chapters) {
    if (chapterIndexMap.has(chapter)) {
      chapterIndexMap.set(chapter, nextChapterIndex);
      nextChapterIndex += 1;
    }
  }
  const remappedImages = pendingImages
    .map((image) => {
      const original = chapters[image.chapterIndex];
      const mapped = original ? chapterIndexMap.get(original) : undefined;
      if (mapped === undefined) return null;
      return { ...image, chapterIndex: mapped };
    })
    .filter((image): image is PendingImage => image !== null);

  return {
    title,
    author,
    description: metaDescription || excerpt,
    language: language || articleLanguage || undefined,
    tags,
    coverUrl: ogImage ? resolveUrl(ogImage) : null,
    chapters: cleanedChapters.length > 0 ? cleanedChapters : [{ title: fallbackTitle, blocks: [] }],
    pendingImages: remappedImages,
  };
}

async function fetchBinaryWithLimit(
  url: string,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal; maxBytes: number; allowImageOnly?: boolean },
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const fetchImpl = options.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!fetchImpl) return null;
  try {
    const response = await fetchImpl(url, { signal: options.signal, redirect: 'follow' });
    if (!response.ok) return null;
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (options.allowImageOnly && contentType && !contentType.startsWith('image/')) return null;
    const lengthHeader = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(lengthHeader) && lengthHeader > options.maxBytes) return null;
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > options.maxBytes) return null;
    return { bytes: new Uint8Array(buffer), contentType };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return null;
  }
}

function mimeForImage(contentType: string, src: string): string {
  if (contentType.startsWith('image/')) return contentType;
  const lower = src.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

function insertHtmlFiguresAndFallbacks(
  extracted: ExtractedHtml,
  figureSpecs: ParsedFigureSpec[],
  fallbacks: Array<{ chapterIndex: number; beforeBlockIndex: number; text: string }>,
): ParsedContent {
  const chapters: ImportChapter[] = [];
  for (let chapterIndex = 0; chapterIndex < extracted.chapters.length; chapterIndex += 1) {
    const original = extracted.chapters[chapterIndex];
    const blocks: ImportBlock[] = [];
    const figuresHere = figureSpecs
      .filter((figure) => figure.chapterIndex === chapterIndex)
      .sort((a, b) => (a.beforeBlockIndex ?? -1) - (b.beforeBlockIndex ?? -1));
    const fallbacksHere = fallbacks.filter((item) => item.chapterIndex === chapterIndex);
    let figureCursor = 0;
    let fallbackCursor = 0;
    const flushAt = (index: number) => {
      while (
        fallbackCursor < fallbacksHere.length &&
        fallbacksHere[fallbackCursor].beforeBlockIndex <= index
      ) {
        blocks.push({ kind: 'body', text: fallbacksHere[fallbackCursor].text });
        fallbackCursor += 1;
      }
      while (
        figureCursor < figuresHere.length &&
        (figuresHere[figureCursor].beforeBlockIndex ?? 0) <= index
      ) {
        // Figure placement is handled by figureSpecs referencing this index;
        // advancing the cursor keeps the emitted block list stable.
        figureCursor += 1;
      }
    };
    for (let index = 0; index < original.blocks.length; index += 1) {
      flushAt(index);
      blocks.push(original.blocks[index]);
    }
    flushAt(original.blocks.length);
    while (fallbackCursor < fallbacksHere.length) {
      blocks.push({ kind: 'body', text: fallbacksHere[fallbackCursor].text });
      fallbackCursor += 1;
    }
    chapters.push({ title: original.title, blocks });
  }
  return { chapters, figureSpecs };
}

export interface HtmlDocumentResult {
  document: GooshDocument;
  chapters: StoredChapter[];
  figures: Figure[];
  toc: TocEntry[];
  wordCount: number;
  originalBytes: ArrayBuffer | null;
}

export async function parseHtmlDocument(
  html: string,
  options: {
    fileName?: string;
    baseUrl?: string;
    sourceUrl?: string;
    titleOverride?: string;
    splitChapters?: boolean;
    originalBytes?: ArrayBuffer;
    contentHash?: string;
    now?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    fetchImages?: boolean;
  } = {},
): Promise<HtmlDocumentResult> {
  throwIfAborted(options.signal);
  const fallbackTitle = (options.fileName ?? 'page.html').replace(/\.[^.]+$/, '');
  const extracted = extractHtmlContent(html, {
    baseUrl: options.baseUrl,
    splitChapters: options.splitChapters,
    fallbackTitle,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
  });

  const figureSpecs: ParsedFigureSpec[] = [];
  const fallbacks: Array<{ chapterIndex: number; beforeBlockIndex: number; text: string }> = [];
  const shouldFetch = options.fetchImages !== false;
  let fetchedCount = 0;

  for (const pending of extracted.pendingImages) {
    throwIfAborted(options.signal);
    if (pending.dataUrl && SAFE_DATA_IMAGE.test(pending.dataUrl)) {
      if (figureSpecs.length < MAX_FIGURES) {
        figureSpecs.push({
          chapterIndex: pending.chapterIndex,
          beforeBlockIndex: pending.beforeBlockIndex,
          caption: pending.caption,
          dataUrl: pending.dataUrl,
          width: 0,
          height: 0,
        });
      }
      continue;
    }
    if (!pending.src) {
      if (pending.alt) {
        fallbacks.push({
          chapterIndex: pending.chapterIndex,
          beforeBlockIndex: pending.beforeBlockIndex,
          text: pending.alt,
        });
      }
      continue;
    }
    if (!shouldFetch || figureSpecs.length >= MAX_FIGURES) {
      if (pending.alt) {
        fallbacks.push({
          chapterIndex: pending.chapterIndex,
          beforeBlockIndex: pending.beforeBlockIndex,
          text: pending.alt,
        });
      }
      continue;
    }
    const fetched = await fetchBinaryWithLimit(pending.src, {
      fetchImpl: options.fetchImpl,
      signal: options.signal,
      maxBytes: MAX_FIGURE_BYTES,
      allowImageOnly: true,
    });
    if (!fetched) {
      if (pending.alt) {
        fallbacks.push({
          chapterIndex: pending.chapterIndex,
          beforeBlockIndex: pending.beforeBlockIndex,
          text: pending.alt,
        });
      }
      continue;
    }
    figureSpecs.push({
      chapterIndex: pending.chapterIndex,
      beforeBlockIndex: pending.beforeBlockIndex,
      caption: pending.caption,
      dataUrl: bytesToDataUrl(fetched.bytes, mimeForImage(fetched.contentType, pending.src)),
      width: 0,
      height: 0,
    });
    fetchedCount += 1;
    if (fetchedCount % 4 === 0) {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    }
  }

  let coverDataUrl: string | null = null;
  if (extracted.coverUrl && options.fetchImages !== false) {
    const fetched = await fetchBinaryWithLimit(extracted.coverUrl, {
      fetchImpl: options.fetchImpl,
      signal: options.signal,
      maxBytes: Math.min(MAX_FIGURE_BYTES, 2 * 1024 * 1024),
      allowImageOnly: true,
    }).catch(() => null);
    if (fetched) {
      coverDataUrl = bytesToDataUrl(
        fetched.bytes,
        mimeForImage(fetched.contentType, extracted.coverUrl),
      );
    }
  }
  if (!coverDataUrl && figureSpecs.length > 0) coverDataUrl = figureSpecs[0].dataUrl;

  const content = insertHtmlFiguresAndFallbacks(extracted, figureSpecs, fallbacks);
  const contentHash = options.contentHash ?? (await sha256Hex(new TextEncoder().encode(html).buffer));
  const id = `bk_${contentHash.slice(0, 20)}`;
  const finalized = finalizeParsedContent(id, content);
  const title = options.titleOverride?.trim() || extracted.title || fallbackTitle || 'Untitled page';
  const originalBytes =
    options.originalBytes ??
    (new TextEncoder().encode(html).buffer as ArrayBuffer);
  const document = makeImportedDocument({
    id,
    format: 'html',
    title,
    author: extracted.author,
    fileName: options.fileName?.trim() || 'page.html',
    contentHash,
    coverDataUrl,
    description: extracted.description,
    tags: extracted.tags,
    language: extracted.language,
    sourceUrl: options.sourceUrl,
    sizeBytes: originalBytes.byteLength,
    toc: finalized.toc,
    wordCount: finalized.wordCount,
    pdfBytes: originalBytes,
    now: options.now,
  });
  return {
    document,
    chapters: finalized.chapters,
    figures: finalized.figures,
    toc: finalized.toc,
    wordCount: finalized.wordCount,
    originalBytes,
  };
}

export async function importHtmlFile(
  file: File,
  options: ImportOptions = {},
): Promise<ParsedImport> {
  throwIfAborted(options.signal);
  if (file.size > MAX_HTML_BYTES) {
    throw new ImportError({
      code: 'too-large',
      title: 'HTML file is too large',
      message: 'HTML imports are limited to 20 MB. Save the article separately and try again.',
      actions: ['choose'],
    });
  }
  const buffer = await file.arrayBuffer();
  throwIfAborted(options.signal);
  const html = new TextDecoder('utf-8').decode(buffer);
  const contentHash = await sha256Hex(buffer);
  const parsed = await parseHtmlDocument(html, {
    fileName: file.name,
    contentHash,
    originalBytes: buffer,
    now: options.now,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    baseUrl: options.baseUrl,
  });
  if (parsed.chapters.every((chapter) => chapter.paragraphs.length === 0)) {
    throw new ImportError({
      code: 'empty',
      title: 'No readable text found',
      message: 'This HTML file has no article text to extract. Choose another file.',
      actions: ['choose'],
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
    originalBytes: parsed.originalBytes,
    summary: {
      format: 'html',
      chapters: parsed.chapters.length,
      paragraphs,
      figures: parsed.figures.length,
      words: parsed.wordCount,
    },
  };
}

export function buildPastedHtmlBytes(html: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(html);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
}

export async function parsePastedHtml(
  html: string,
  options: {
    title?: string;
    now?: number;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<HtmlDocumentResult> {
  const bytes = buildPastedHtmlBytes(html);
  const contentHash = await sha256Hex(bytes);
  return parseHtmlDocument(html, {
    fileName: 'pasted-page.html',
    titleOverride: options.title,
    contentHash,
    originalBytes: bytes,
    now: options.now,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
  });
}

export { finalizeParsedContent };
