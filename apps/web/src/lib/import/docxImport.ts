import JSZip from 'jszip';
import * as mammoth from 'mammoth';
import { sha256Hex } from '../hash';
import { ImportError, throwIfAborted } from '../importErrors';
import {
  cleanText,
  MAX_DOCX_BYTES,
} from './blocks';
import { parseHtmlDocument, type HtmlDocumentResult } from './htmlImport';
import { validateZipContainer } from './epubImport';
import type { ImportOptions, ParsedImport } from './types';

export interface DocxMetadata {
  title: string;
  author: string;
  language?: string;
  description: string;
}

function parseXmlDocument(text: string): globalThis.Document | null {
  try {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return null;
    return doc;
  } catch {
    return null;
  }
}

function firstLocalText(doc: globalThis.Document, localName: string): string {
  const element = doc.getElementsByTagNameNS('*', localName)[0];
  return cleanText(element?.textContent ?? '');
}

export async function readDocxMetadata(zip: JSZip): Promise<DocxMetadata> {
  const entry =
    zip.file('docProps/core.xml') ??
    zip.file('docProps/Core.xml') ??
    Object.values(zip.files).find(
      (file) => !file.dir && file.name.toLowerCase() === 'docprops/core.xml',
    );
  if (!entry) return { title: '', author: '', description: '' };
  try {
    const xml = await entry.async('string');
    const doc = parseXmlDocument(xml);
    if (!doc) return { title: '', author: '', description: '' };
    const language = firstLocalText(doc, 'language');
    return {
      title: firstLocalText(doc, 'title'),
      author: firstLocalText(doc, 'creator'),
      ...(language ? { language } : {}),
      description: firstLocalText(doc, 'description'),
    };
  } catch {
    return { title: '', author: '', description: '' };
  }
}

function docxOleError(): ImportError {
  return new ImportError({
    code: 'encrypted',
    title: 'Password-protected Word document',
    message:
      'Password-protected or legacy .doc files cannot be imported. Save the file as an unprotected .docx and try again.',
    actions: ['choose'],
  });
}

export async function convertDocxToHtml(
  bytes: ArrayBuffer,
  zip: JSZip,
): Promise<string> {
  const hasDocument = Object.keys(zip.files).some(
    (name) => name.toLowerCase() === 'word/document.xml',
  );
  if (!hasDocument) {
    throw new ImportError({
      code: 'corrupt',
      title: "Couldn't read this Word document",
      message: 'The .docx package is missing its main document part.',
      actions: ['choose'],
    });
  }
  // Node's Buffer global is absent in browsers but lets Vitest use the Node
  // unzip path; mammoth's browser build ignores the extra property.
  const globalWithBuffer: typeof globalThis & {
    Buffer?: { from(input: ArrayBuffer): unknown };
  } = globalThis;
  const nodeBuffer = globalWithBuffer.Buffer;
  const input: { arrayBuffer: ArrayBuffer; buffer?: unknown } = {
    arrayBuffer: bytes,
    ...(nodeBuffer ? { buffer: nodeBuffer.from(bytes) } : {}),
  };
  let result: { value: string };
  try {
    result = await mammoth.convertToHtml(input);
  } catch {
    throw new ImportError({
      code: 'corrupt',
      title: "Couldn't read this Word document",
      message: 'The .docx file is damaged or uses unsupported content.',
      actions: ['choose'],
    });
  }
  if (!result.value.trim()) {
    throw new ImportError({
      code: 'empty',
      title: 'No readable text found',
      message: 'This Word document has no extractable text. Choose another file.',
      actions: ['choose'],
    });
  }
  return result.value;
}

export async function importDocxFile(
  file: File,
  options: ImportOptions = {},
): Promise<ParsedImport> {
  throwIfAborted(options.signal);
  if (file.size > MAX_DOCX_BYTES) {
    throw new ImportError({
      code: 'too-large',
      title: 'Word document is too large',
      message: 'DOCX imports are limited to 40 MB. Choose a smaller file.',
      actions: ['choose'],
    });
  }
  const buffer = await file.arrayBuffer();
  throwIfAborted(options.signal);
  const bytes = new Uint8Array(buffer);
  const header = new TextDecoder('latin1').decode(bytes.slice(0, 8));
  if (header.startsWith('\u00d0\u00cf\u0011\u00e0') || header.startsWith('\u00d0CF11E0')) {
    throw docxOleError();
  }
  if (header.slice(0, 2) !== 'PK') {
    throw new ImportError({
      code: 'corrupt',
      title: "Couldn't read this Word document",
      message: 'This file is not a valid .docx package.',
      actions: ['choose'],
    });
  }
  validateZipContainer(bytes);
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: false });
  } catch {
    throw new ImportError({
      code: 'corrupt',
      title: "Couldn't read this Word document",
      message: 'The .docx package is damaged and could not be unpacked.',
      actions: ['choose'],
    });
  }
  if (
    Object.keys(zip.files).some((name) =>
      /^encryptedPackage$/i.test(name.split('/').pop() ?? ''),
    )
  ) {
    throw docxOleError();
  }
  throwIfAborted(options.signal);
  const metadata = await readDocxMetadata(zip);
  const html = await convertDocxToHtml(buffer, zip);
  throwIfAborted(options.signal);
  const contentHash = await sha256Hex(buffer);
  let parsed: HtmlDocumentResult;
  try {
    parsed = await parseHtmlDocument(html, {
      fileName: file.name,
      titleOverride: metadata.title || undefined,
      contentHash,
      originalBytes: buffer,
      now: options.now,
      signal: options.signal,
      fetchImages: false,
    });
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError({
      code: 'corrupt',
      title: "Couldn't read this Word document",
      message: 'The converted document could not be parsed.',
      actions: ['choose'],
    });
  }
  if (parsed.chapters.every((chapter) => chapter.paragraphs.length === 0)) {
    throw new ImportError({
      code: 'empty',
      title: 'No readable text found',
      message: 'This Word document has no extractable text. Choose another file.',
      actions: ['choose'],
    });
  }
  const document = {
    ...parsed.document,
    format: 'docx' as const,
    fileName: file.name,
    title: metadata.title || parsed.document.title,
    author: metadata.author || parsed.document.author,
    ...(metadata.language ? { language: metadata.language } : {}),
    ...(metadata.description ? { description: metadata.description } : {}),
    coverDataUrl: parsed.document.coverDataUrl ?? parsed.figures[0]?.dataUrl ?? null,
  };
  const paragraphs = parsed.chapters.reduce(
    (sum, chapter) => sum + chapter.paragraphs.length,
    0,
  );
  return {
    document,
    chapters: parsed.chapters,
    figures: parsed.figures,
    originalBytes: buffer,
    summary: {
      format: 'docx',
      chapters: parsed.chapters.length,
      paragraphs,
      figures: parsed.figures.length,
      words: parsed.wordCount,
    },
  };
}
