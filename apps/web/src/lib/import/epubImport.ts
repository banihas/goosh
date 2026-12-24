import JSZip from 'jszip';
import type { Figure, StoredChapter, TocEntry } from '../../types';
import { sha256Hex } from '../hash';
import { ImportError, throwIfAborted } from '../importErrors';
import {
  bytesToDataUrl,
  cleanText,
  finalizeParsedContent,
  makeImportedDocument,
  MAX_EPUB_BYTES,
  MAX_FIGURE_BYTES,
  MAX_FIGURES,
  MAX_CHAPTERS,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
  mimeTypeFromName,
  type ImportBlock,
  type ImportChapter,
  type ParsedFigureSpec,
} from './blocks';
import { extractHtmlContent } from './htmlImport';
import type { ImportOptions, ParsedImport } from './types';

const SAFE_DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,/i;
const FONT_OBFUSCATION_ALGORITHMS = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
]);

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: MAX_ZIP_ENTRIES,
  maxEntryBytes: MAX_ZIP_ENTRY_BYTES,
  maxTotalBytes: MAX_ZIP_TOTAL_BYTES,
};

function corrupt(message: string): ImportError {
  return new ImportError({
    code: 'corrupt',
    title: "Couldn't read this archive",
    message,
    actions: ['choose'],
  });
}

function encryptedError(message = 'This file is encrypted or DRM-protected and cannot be imported.'): ImportError {
  return new ImportError({
    code: 'encrypted',
    title: 'Encrypted document',
    message,
    actions: ['choose'],
  });
}

function tooLargeError(message: string): ImportError {
  return new ImportError({
    code: 'too-large',
    title: 'Document is too large',
    message,
    actions: ['choose'],
  });
}

/**
 * Validates a ZIP container's central directory before decompression so
 * decompression bombs and encrypted entries are rejected fail-closed.
 */
export function validateZipContainer(
  bytes: Uint8Array,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): { entries: number; totalUncompressed: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEnd = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minEnd; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw corrupt('The file is not a valid EPUB/DOCX archive.');
  const totalEntries = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (totalEntries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw tooLargeError('ZIP64 archives are not supported for import.');
  }
  if (totalEntries > limits.maxEntries) {
    throw tooLargeError(`This archive contains ${totalEntries} entries; imports are limited to ${limits.maxEntries}.`);
  }
  if (cdOffset + cdSize > bytes.length) {
    throw corrupt('The archive directory is truncated or damaged.');
  }
  let offset = cdOffset;
  let entries = 0;
  let totalUncompressed = 0;
  for (let i = 0; i < totalEntries; i += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) {
      throw corrupt('The archive entry directory is damaged.');
    }
    const flags = view.getUint16(offset + 8, true);
    if (flags & 0x1) {
      throw encryptedError('This archive contains encrypted entries and cannot be imported.');
    }
    const uncompressed = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    if (uncompressed === 0xffffffff) {
      throw tooLargeError('ZIP64 entry sizes are not supported for import.');
    }
    if (uncompressed > limits.maxEntryBytes) {
      throw tooLargeError('An entry inside this archive is too large to unpack safely.');
    }
    totalUncompressed += uncompressed;
    if (totalUncompressed > limits.maxTotalBytes) {
      throw tooLargeError('This archive expands to more data than imports allow.');
    }
    entries += 1;
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, totalUncompressed };
}

function parseXml(text: string, label: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw corrupt(`${label} is not valid XML.`);
  }
  return doc;
}

function parseHtml(text: string): Document {
  return new DOMParser().parseFromString(text, 'text/html');
}

function byLocal(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagNameNS('*', localName));
}

function textOf(element: Element | null | undefined): string {
  return cleanText(element?.textContent ?? '');
}

function normalizeZipPath(path: string): string {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function zipDirname(path: string): string {
  const normalized = normalizeZipPath(path);
  const index = normalized.lastIndexOf('/');
  return index <= 0 ? '' : normalized.slice(0, index);
}

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function resolveZipPath(basePath: string, href: string): { path: string; fragment: string } {
  const [beforeHash, ...rest] = href.split('#');
  const fragment = rest.join('#');
  const clean = beforeHash.split('?')[0];
  const decoded = decodePath(clean);
  if (decoded.startsWith('/')) return { path: normalizeZipPath(decoded), fragment };
  const dir = basePath ? zipDirname(basePath) : '';
  return {
    path: normalizeZipPath(dir ? `${dir}/${decoded}` : decoded),
    fragment,
  };
}

function findZipEntry(zip: JSZip, path: string): JSZip.JSZipObject | null {
  const normalized = normalizeZipPath(path);
  const direct = zip.file(normalized) ?? zip.file(decodePath(normalized));
  if (direct) return direct;
  const lower = normalized.toLowerCase();
  for (const name of Object.keys(zip.files)) {
    if (name.toLowerCase() === lower && !zip.files[name].dir) return zip.files[name];
  }
  return null;
}

interface ManifestItem {
  id: string;
  href: string;
  path: string;
  mediaType: string;
  properties: string[];
}

interface TocItem {
  path: string;
  fragment: string;
  title: string;
  depth: number;
}

interface SpineChapter {
  path: string;
  title: string;
  blocks: ImportBlock[];
  images: Array<{
    beforeBlockIndex: number;
    caption: string;
    alt: string;
    dataUrl: string | null;
    rawSrc: string | null;
    external: boolean;
  }>;
}

function parseNavDocument(html: string, navPath: string): TocItem[] {
  const doc = parseHtml(html);
  const navs = Array.from(doc.getElementsByTagName('nav'));
  const tocNav =
    navs.find((nav) => {
      const type =
        nav.getAttribute('epub:type') ??
        nav.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ??
        '';
      return /(^|\s)toc(\s|$)/i.test(type);
    }) ?? navs[0];
  if (!tocNav) return [];
  const out: TocItem[] = [];

  const walkList = (list: Element, depth: number) => {
    for (const child of Array.from(list.children)) {
      if (child.tagName.toLowerCase() !== 'li') continue;
      const anchor = Array.from(child.children).find(
        (element) => element.tagName.toLowerCase() === 'a',
      );
      if (anchor) {
        const href = anchor.getAttribute('href') ?? '';
        const title = textOf(anchor);
        if (href && title) {
          const resolved = resolveZipPath(navPath, href);
          out.push({
            path: resolved.path,
            fragment: resolved.fragment,
            title,
            depth: Math.min(6, depth),
          });
        }
      }
      const nested = Array.from(child.children).find((element) => {
        const tag = element.tagName.toLowerCase();
        return tag === 'ol' || tag === 'ul';
      });
      if (nested) walkList(nested, depth + 1);
    }
  };

  const topList = Array.from(tocNav.children).find((element) => {
    const tag = element.tagName.toLowerCase();
    return tag === 'ol' || tag === 'ul';
  });
  if (topList) walkList(topList, 0);
  return out;
}

function parseNcxDocument(xml: string, ncxPath: string): TocItem[] {
  const doc = parseXml(xml, 'EPUB table of contents');
  const out: TocItem[] = [];
  const navPoints = byLocal(doc, 'navPoint');
  for (const point of navPoints) {
    const label = byLocal(point, 'text')[0];
    const content = byLocal(point, 'content')[0];
    const src = content?.getAttribute('src') ?? '';
    const title = textOf(label);
    if (!src || !title) continue;
    const resolved = resolveZipPath(ncxPath, src);
    let depth = 0;
    let parent = point.parentElement;
    while (parent) {
      if (parent.localName === 'navPoint') depth += 1;
      parent = parent.parentElement;
    }
    out.push({
      path: resolved.path,
      fragment: resolved.fragment,
      title,
      depth: Math.min(6, depth),
    });
  }
  return out;
}

async function readCoverDataUrl(
  zip: JSZip,
  manifest: ManifestItem[],
  opfDoc: Document,
  opfPath: string,
): Promise<string | null> {
  let coverItem = manifest.find((item) =>
    item.properties.includes('cover-image'),
  );
  if (!coverItem) {
    const metaCover = byLocal(opfDoc, 'meta').find(
      (meta) => (meta.getAttribute('name') ?? '').toLowerCase() === 'cover',
    );
    const coverId = metaCover?.getAttribute('content');
    if (coverId) coverItem = manifest.find((item) => item.id === coverId);
  }
  if (!coverItem) {
    const guideRefs = byLocal(opfDoc, 'reference');
    const coverRef = guideRefs.find((ref) =>
      /(^|\s)cover(\s|$)/i.test(ref.getAttribute('type') ?? ''),
    );
    const href = coverRef?.getAttribute('href');
    if (href) {
      const resolved = resolveZipPath(opfPath, href);
      coverItem = manifest.find((item) => item.path === resolved.path);
      if (!coverItem) {
        const entry = findZipEntry(zip, resolved.path);
        if (entry && /\.(png|jpe?g|webp|gif)$/i.test(resolved.path)) {
          const bytes = new Uint8Array(await entry.async('arraybuffer'));
          if (bytes.byteLength <= MAX_FIGURE_BYTES) {
            return bytesToDataUrl(bytes, mimeTypeFromName(resolved.path));
          }
        }
      }
    }
  }
  if (!coverItem || !coverItem.mediaType.startsWith('image/')) return null;
  if (coverItem.path.toLowerCase().endsWith('.svg')) return null;
  const entry = findZipEntry(zip, coverItem.path);
  if (!entry) return null;
  const bytes = new Uint8Array(await entry.async('arraybuffer'));
  if (bytes.byteLength > MAX_FIGURE_BYTES) return null;
  return bytesToDataUrl(
    bytes,
    coverItem.mediaType || mimeTypeFromName(coverItem.path),
  );
}

async function resolveChapterImage(
  zip: JSZip,
  chapterPath: string,
  image: SpineChapter['images'][number],
): Promise<{ dataUrl: string; mime: string } | null> {
  if (image.dataUrl && SAFE_DATA_IMAGE.test(image.dataUrl)) {
    return { dataUrl: image.dataUrl, mime: 'image/*' };
  }
  if (!image.rawSrc || image.external) return null;
  const resolved = resolveZipPath(chapterPath, image.rawSrc);
  if (!/\.(png|jpe?g|webp|gif)$/i.test(resolved.path)) return null;
  const entry = findZipEntry(zip, resolved.path);
  if (!entry) return null;
  const bytes = new Uint8Array(await entry.async('arraybuffer'));
  if (bytes.byteLength > MAX_FIGURE_BYTES) return null;
  return {
    dataUrl: bytesToDataUrl(bytes, mimeTypeFromName(resolved.path)),
    mime: mimeTypeFromName(resolved.path),
  };
}

async function extractEpubChapters(
  zip: JSZip,
  spinePaths: Array<{ path: string; title: string }>,
  options: { signal?: AbortSignal; bookTitle: string },
): Promise<{
  chapters: ImportChapter[];
  figureSpecs: ParsedFigureSpec[];
  chapterPaths: string[];
}> {
  const chapters: ImportChapter[] = [];
  const figureSpecs: ParsedFigureSpec[] = [];
  const chapterPaths: string[] = [];
  let imageCount = 0;
  for (let index = 0; index < spinePaths.length; index += 1) {
    throwIfAborted(options.signal);
    if (chapters.length >= MAX_CHAPTERS) break;
    const spine = spinePaths[index];
    const entry = findZipEntry(zip, spine.path);
    if (!entry) continue;
    const xhtml = await entry.async('string');
    const extracted = extractHtmlContent(xhtml, {
      splitChapters: false,
      fallbackTitle: spine.title || options.bookTitle,
    });
    const blocks = [...(extracted.chapters[0]?.blocks ?? [])];
    if (blocks.length === 0) continue;
    const chapterIndex = chapters.length;
    const firstHeading = blocks.find(
      (block) => block.kind === 'heading' && block.text.trim(),
    );
    const title =
      spine.title.trim() ||
      firstHeading?.text.trim() ||
      extracted.title.trim() ||
      `${options.bookTitle} — Section ${chapterIndex + 1}`;
    chapters.push({ title, blocks });
    chapterPaths.push(spine.path);

    const altBlocks: ImportBlock[] = [];
    for (const pending of extracted.pendingImages) {
      const external =
        (Boolean(pending.src) && !SAFE_DATA_IMAGE.test(pending.rawSrc ?? '')) ||
        (pending.rawSrc ?? '').startsWith('//');
      if (imageCount >= MAX_FIGURES) {
        if (pending.alt) altBlocks.push({ kind: 'body', text: pending.alt });
        continue;
      }
      const resolved = await resolveChapterImage(zip, spine.path, {
        beforeBlockIndex: pending.beforeBlockIndex,
        caption: pending.caption,
        alt: pending.alt,
        dataUrl: pending.dataUrl,
        rawSrc: pending.rawSrc,
        external,
      });
      if (resolved) {
        figureSpecs.push({
          chapterIndex,
          beforeBlockIndex: pending.beforeBlockIndex,
          caption: pending.caption || pending.alt,
          dataUrl: resolved.dataUrl,
          width: 0,
          height: 0,
        });
        imageCount += 1;
      } else if (pending.alt) {
        altBlocks.push({ kind: 'body', text: pending.alt });
      }
    }
    if (altBlocks.length > 0) {
      // Keep fallback alt text inside the chapter rather than dropping images silently.
      chapters[chapterIndex].blocks = [...blocks, ...altBlocks];
    }
    if ((index + 1) % 4 === 0) {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    }
  }
  return { chapters, figureSpecs, chapterPaths };
}

export function parseEpubMetadata(opfXml: string): {
  title: string;
  authors: string[];
  language?: string;
  description: string;
  tags: string[];
} {
  const doc = parseXml(opfXml, 'EPUB package document');
  const title = textOf(byLocal(doc, 'title')[0]);
  const authors = byLocal(doc, 'creator')
    .map((element) => textOf(element))
    .filter(Boolean);
  const language = textOf(byLocal(doc, 'language')[0]) || undefined;
  const description = textOf(byLocal(doc, 'description')[0]);
  const tags = byLocal(doc, 'subject')
    .map((element) => textOf(element))
    .filter(Boolean);
  return { title, authors, language, description, tags };
}

export async function importEpubFile(
  file: File,
  options: ImportOptions = {},
): Promise<ParsedImport> {
  throwIfAborted(options.signal);
  if (file.size > MAX_EPUB_BYTES) {
    throw new ImportError({
      code: 'too-large',
      title: 'EPUB is too large',
      message: 'EPUB imports are limited to 80 MB. Choose a smaller file.',
      actions: ['choose'],
    });
  }
  const buffer = await file.arrayBuffer();
  throwIfAborted(options.signal);
  const bytes = new Uint8Array(buffer);
  const header = new TextDecoder('latin1').decode(bytes.slice(0, 4));
  if (header !== 'PK\u0003\u0004' && header !== 'PK\u0005\u0006') {
    throw corrupt('This file is not a valid EPUB archive.');
  }
  validateZipContainer(bytes);

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: false });
  } catch {
    throw corrupt('This EPUB is damaged and could not be unpacked.');
  }
  const entryCount = Object.keys(zip.files).length;
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw tooLargeError('This EPUB contains too many entries to import safely.');
  }

  // DRM / content encryption check (font obfuscation is allowed).
  const encryptionEntry =
    findZipEntry(zip, 'META-INF/encryption.xml') ?? findZipEntry(zip, 'META-INF/rights.xml');
  if (encryptionEntry) {
    if (encryptionEntry.name.toLowerCase().endsWith('rights.xml')) {
      throw encryptedError();
    }
    const encryptionXml = await encryptionEntry.async('string');
    const algorithms = Array.from(
      encryptionXml.matchAll(/Algorithm\s*=\s*["']([^"']+)["']/gi),
    ).map((match) => match[1]);
    const hasEncryptedData = /<EncryptedData[\s>]/i.test(encryptionXml);
    if (
      hasEncryptedData &&
      (algorithms.length === 0 ||
        algorithms.some((algorithm) => !FONT_OBFUSCATION_ALGORITHMS.has(algorithm)))
    ) {
      throw encryptedError();
    }
  }

  const containerEntry = findZipEntry(zip, 'META-INF/container.xml');
  let opfPath = '';
  if (containerEntry) {
    const containerXml = await containerEntry.async('string');
    const containerDoc = parseXml(containerXml, 'EPUB container');
    const rootfile = byLocal(containerDoc, 'rootfile')[0];
    opfPath = normalizeZipPath(rootfile?.getAttribute('full-path') ?? '');
  }
  if (!opfPath) {
    const candidates = Object.keys(zip.files).filter(
      (name) => name.toLowerCase().endsWith('.opf') && !zip.files[name].dir,
    );
    opfPath = candidates[0] ?? '';
  }
  if (!opfPath) throw corrupt('This EPUB is missing its package document.');
  const opfEntry = findZipEntry(zip, opfPath);
  if (!opfEntry) throw corrupt('This EPUB package document is missing.');
  const opfXml = await opfEntry.async('string');
  const opfDoc = parseXml(opfXml, 'EPUB package document');
  const metadata = parseEpubMetadata(opfXml);

  const manifest: ManifestItem[] = byLocal(opfDoc, 'item').map((item) => {
    const href = item.getAttribute('href') ?? '';
    const resolved = resolveZipPath(opfPath, href);
    return {
      id: item.getAttribute('id') ?? '',
      href,
      path: resolved.path,
      mediaType: (item.getAttribute('media-type') ?? '').toLowerCase(),
      properties: (item.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean),
    };
  });

  const spineElement = byLocal(opfDoc, 'spine')[0];
  if (!spineElement) throw corrupt('This EPUB has no spine.');
  const manifestById = new Map(manifest.map((item) => [item.id, item]));
  const spineItems: ManifestItem[] = [];
  for (const itemref of byLocal(spineElement, 'itemref')) {
    if ((itemref.getAttribute('linear') ?? 'yes').toLowerCase() === 'no') continue;
    const item = manifestById.get(itemref.getAttribute('idref') ?? '');
    if (!item) continue;
    if (
      item.mediaType &&
      !item.mediaType.includes('html') &&
      !item.mediaType.includes('xml')
    ) {
      continue;
    }
    if (!/\.(x?html?|htm)$/i.test(item.path)) continue;
    spineItems.push(item);
  }
  if (spineItems.length === 0) throw corrupt('This EPUB has no readable chapters.');

  // Table of contents: EPUB3 nav document, else EPUB2 NCX.
  let tocItems: TocItem[] = [];
  const navItem = manifest.find((item) => item.properties.includes('nav'));
  if (navItem) {
    const navEntry = findZipEntry(zip, navItem.path);
    if (navEntry) {
      tocItems = parseNavDocument(await navEntry.async('string'), navItem.path);
    }
  }
  if (tocItems.length === 0) {
    const ncxItem =
      manifest.find(
        (item) => item.mediaType === 'application/x-dtbncx+xml',
      ) ??
      manifestById.get(spineElement.getAttribute('toc') ?? '');
    if (ncxItem) {
      const ncxEntry = findZipEntry(zip, ncxItem.path);
      if (ncxEntry) {
        tocItems = parseNcxDocument(await ncxEntry.async('string'), ncxItem.path);
      }
    }
  }
  const tocTitleByPath = new Map<string, string>();
  for (const item of tocItems) {
    if (!tocTitleByPath.has(item.path)) tocTitleByPath.set(item.path, item.title);
  }

  const coverDataUrl = await readCoverDataUrl(zip, manifest, opfDoc, opfPath);
  const { chapters, figureSpecs, chapterPaths } = await extractEpubChapters(
    zip,
    spineItems.map((item) => ({
      path: item.path,
      title: tocTitleByPath.get(item.path) ?? '',
    })),
    { signal: options.signal, bookTitle: metadata.title || file.name.replace(/\.epub$/i, '') },
  );
  if (chapters.length === 0) {
    throw new ImportError({
      code: 'empty',
      title: 'No readable text found',
      message: 'This EPUB has no extractable chapter text. Choose another file.',
      actions: ['choose'],
    });
  }

  const contentHash = await sha256Hex(buffer);
  const id = `bk_${contentHash.slice(0, 20)}`;
  const finalized = finalizeParsedContent(id, { chapters, figureSpecs });
  const chapterPathByIndex = new Map<number, string>();
  chapterPaths.forEach((path, index) => chapterPathByIndex.set(index, path));

  let toc: TocEntry[] = finalized.toc;
  if (tocItems.length > 0) {
    const chapterByPath = new Map<string, number>();
    for (const [index, path] of chapterPathByIndex) chapterByPath.set(path, index);
    const custom: TocEntry[] = [];
    let order = 0;
    for (const item of tocItems) {
      const targetIndex = chapterByPath.get(item.path);
      if (targetIndex === undefined) continue;
      const chapter = finalized.chapters[targetIndex];
      if (!chapter) continue;
      custom.push({
        id: `${id}-t${order + 1}`,
        parentId: null,
        title: item.title,
        depth: item.depth,
        orderIndex: order,
        targetChapterId: chapter.id,
        targetParagraphId: chapter.paragraphs[0]?.id ?? '',
      });
      order += 1;
    }
    if (custom.length > 0) toc = custom;
  }

  const title =
    metadata.title ||
    tocItems[0]?.title ||
    file.name.replace(/\.epub$/i, '') ||
    'Untitled EPUB';
  const document = makeImportedDocument({
    id,
    format: 'epub',
    title,
    author: metadata.authors.join(', '),
    fileName: file.name,
    contentHash,
    coverDataUrl,
    description: metadata.description,
    tags: metadata.tags,
    language: metadata.language,
    sizeBytes: buffer.byteLength,
    toc,
    wordCount: finalized.wordCount,
    pdfBytes: buffer,
    now: options.now,
  });

  const paragraphs = finalized.chapters.reduce(
    (sum, chapter) => sum + chapter.paragraphs.length,
    0,
  );
  const resultChapters: StoredChapter[] = finalized.chapters;
  const resultFigures: Figure[] = finalized.figures;
  return {
    document,
    chapters: resultChapters,
    figures: resultFigures,
    originalBytes: buffer,
    summary: {
      format: 'epub',
      chapters: resultChapters.length,
      paragraphs,
      figures: resultFigures.length,
      words: finalized.wordCount,
    },
  };
}
