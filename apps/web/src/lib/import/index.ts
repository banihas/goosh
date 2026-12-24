import type { DocumentFormat } from '../../types';
import { sha256Hex } from '../hash';
import { ImportError, throwIfAborted } from '../importErrors';
import { parseMarkdownDocument, importMarkdownFile } from './markdownImport';
import {
  parseTextDocument,
  importTextFile,
  type ParsedTextDocument,
} from './textImport';
import { parseHtmlDocument, importHtmlFile } from './htmlImport';
import { importEpubFile } from './epubImport';
import { importDocxFile } from './docxImport';
import { importImageFile } from './imageImport';
import { MAX_TEXT_BYTES } from './blocks';
import type { ImportOptions, ParsedImport, RecognizedImage } from './types';

export type ImportKind = DocumentFormat;

const EXTENSION_KIND: Record<string, DocumentFormat> = {
  pdf: 'pdf',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  txt: 'text',
  text: 'text',
  log: 'text',
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  epub: 'epub',
  docx: 'docx',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
};

const MIME_KIND: Record<string, DocumentFormat> = {
  'application/pdf': 'pdf',
  'text/markdown': 'markdown',
  'text/x-markdown': 'markdown',
  'text/plain': 'text',
  'text/html': 'html',
  'application/xhtml+xml': 'html',
  'application/epub+zip': 'epub',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'image/gif': 'image',
};

function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = start; i < start + length && i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/** Inspects leading bytes to distinguish ZIP containers (EPUB vs DOCX) and text. */
function sniffKind(bytes: Uint8Array): DocumentFormat | null {
  if (bytes.length === 0) return null;
  const head4 = ascii(bytes, 0, 4);
  if (head4 === '%PDF') return 'pdf';
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image';
  }
  if (head4.startsWith('GIF8')) return 'image';
  if (head4 === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image';
  if (head4 === 'PK\u0003\u0004') {
    const sample = ascii(bytes, 0, Math.min(bytes.length, 65536)).toLowerCase();
    if (sample.includes('word/document.xml') || sample.includes('docprops/')) {
      return 'docx';
    }
    if (
      sample.includes('meta-inf/container.xml') ||
      sample.includes('mimetypeapplication/epub+zip') ||
      sample.includes('.opf')
    ) {
      return 'epub';
    }
    return null;
  }
  if (head4 === '\u00d0\u00cf\u0011\u00e0' || head4 === '\u00d0CF1') {
    return 'docx';
  }
  const text = new TextDecoder('utf-8')
    .decode(bytes.slice(0, Math.min(bytes.length, 2048)))
    .trimStart()
    .toLowerCase();
  if (text.startsWith('<!doctype html') || text.startsWith('<html') || text.includes('<html')) {
    return 'html';
  }
  if (text.startsWith('---') && /\n(---|\.\.\.)\s*\n/.test(text)) return 'markdown';
  if (text.startsWith('<')) return 'html';
  return 'text';
}

export async function detectImportKind(file: File): Promise<DocumentFormat> {
  const extKind = EXTENSION_KIND[extensionOf(file.name)];
  const mimeKind = MIME_KIND[file.type.toLowerCase().split(';')[0].trim()];
  if (extKind) {
    if (
      extKind === 'pdf' ||
      extKind === 'epub' ||
      extKind === 'docx' ||
      extKind === 'image'
    ) {
      const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
      const sniffed = sniffKind(head);
      if (sniffed === 'pdf' || sniffed === 'image') return sniffed;
      if (sniffed === 'epub' || sniffed === 'docx') return sniffed;
      if (extKind === 'pdf' || extKind === 'image') return extKind;
    }
    return extKind;
  }
  if (mimeKind) return mimeKind;
  const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  return sniffKind(head) ?? 'text';
}

export async function parseNonPdfFile(
  kind: Exclude<DocumentFormat, 'pdf'>,
  file: File,
  options: ImportOptions & { recognizeImage?: (file: File) => Promise<string> } = {},
): Promise<ParsedImport> {
  throwIfAborted(options.signal);
  switch (kind) {
    case 'markdown':
      return importMarkdownFile(file, options);
    case 'text':
      return importTextFile(file, options);
    case 'html':
      return importHtmlFile(file, options);
    case 'epub':
      return importEpubFile(file, options);
    case 'docx':
      return importDocxFile(file, options);
    case 'image':
      return importImageFile(file, options);
    default:
      throw new ImportError({
        code: 'unsupported',
        title: 'Unsupported file',
        message: 'Goosh imports PDF, Markdown, text, HTML, EPUB, DOCX and images.',
        actions: ['choose'],
      });
  }
}

export async function importMarkdownText(
  markdown: string,
  options: {
    title?: string;
    fileName?: string;
    now?: number;
    sourceUrl?: string;
  } = {},
): Promise<ParsedImport> {
  const bytes = new TextEncoder().encode(markdown);
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  if (buffer.byteLength > MAX_TEXT_BYTES) {
    throw new ImportError({
      code: 'too-large',
      title: 'Pasted note is too large',
      message: 'Pasted content is limited to 20 MB.',
      actions: ['choose'],
    });
  }
  const contentHash = await sha256Hex(buffer);
  const { document, chapters } = parseMarkdownDocument(markdown, {
    fileName: options.fileName ?? 'pasted-note.md',
    now: options.now,
    contentHash,
    sourceUrl: options.sourceUrl,
    titleOverride: options.title,
  });
  const paragraphs = chapters.reduce((sum, chapter) => sum + chapter.paragraphs.length, 0);
  return {
    document,
    chapters,
    figures: [],
    originalBytes: null,
    summary: {
      format: 'markdown',
      chapters: chapters.length,
      paragraphs,
      figures: 0,
      words: document.wordCount ?? 0,
    },
  };
}

export async function parseTextPreview(
  text: string,
  options: { title?: string; fileName?: string; now?: number } = {},
): Promise<ParsedTextDocument> {
  const bytes = new TextEncoder().encode(text);
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const contentHash = await sha256Hex(buffer);
  return parseTextDocument(text, {
    fileName: options.fileName ?? 'pasted-page.txt',
    now: options.now,
    contentHash,
    originalBytes: buffer,
    titleOverride: options.title,
  });
}

export { parseHtmlDocument, parseMarkdownDocument, parseTextDocument };
export type { ImportOptions, ParsedImport, RecognizedImage };
