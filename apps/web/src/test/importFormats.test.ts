// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectImportKind,
  importMarkdownText,
  parseNonPdfFile,
  parseTextPreview,
} from '../lib/import';
import {
  importMarkdownFile,
  parseMarkdownFrontmatter,
} from '../lib/import/markdownImport';
import { importTextFile, parsePlainTextContent } from '../lib/import/textImport';
import { extractHtmlContent, importHtmlFile, parseHtmlDocument } from '../lib/import/htmlImport';
import { deriveReaderToc } from '../lib/readerToc';
import type { StoredChapter, TocEntry } from '../types';
import {
  importEpubFile,
  validateZipContainer,
} from '../lib/import/epubImport';
import { importDocxFile } from '../lib/import/docxImport';
import {
  buildImageDocument,
  importImageFile,
  sniffImageMime,
} from '../lib/import/imageImport';
import {
  clipUrlToParsedDocument,
  validateClipUrl,
} from '../lib/import/urlClip';
import { ImportError, isAbortError } from '../lib/importErrors';


// jsdom's File/Blob do not implement arrayBuffer(); browsers do.
function ensureArrayBuffer(ctor: { prototype: object } | undefined): void {
  if (!ctor || 'arrayBuffer' in ctor.prototype) return;
  Object.defineProperty(ctor.prototype, 'arrayBuffer', {
    configurable: true,
    value(this: Blob) {
      const { promise, resolve, reject } = Promise.withResolvers<ArrayBuffer>();
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
      return promise;
    },
  });
}
ensureArrayBuffer(typeof Blob === 'undefined' ? undefined : Blob);
ensureArrayBuffer(typeof File === 'undefined' ? undefined : File);

function fixtureBytes(name: string): ArrayBuffer {
  const buffer = readFileSync(resolve(process.cwd(), 'src/test/fixtures', name));
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}

function fixtureFile(name: string, mimeType: string): File {
  return new File([fixtureBytes(name)], name, { type: mimeType });
}

const PNG_BYTES = new Uint8Array(fixtureBytes('sample.png'));

function imageResponse(contentType = 'image/png'): Response {
  return {
    ok: true,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-type' ? contentType : null,
    },
    arrayBuffer: async () => fixtureBytes('sample.png'),
  } as unknown as Response;
}

describe('Markdown import', () => {
  it('parses YAML frontmatter metadata and preserves wikilinks as plain text', async () => {
    const file = fixtureFile('sample.md', 'text/markdown');
    const parsed = await importMarkdownFile(file, { now: 1000 });
    expect(parsed.document.format).toBe('markdown');
    expect(parsed.document.title).toBe('Local-first Field Notes');
    expect(parsed.document.author).toBe('Ada Reader');
    expect(parsed.document.tags).toEqual(['knowledge', 'local-first', 'research']);
    expect(parsed.document.aliases).toEqual(['Field Notes', 'LF Notes']);
    expect(parsed.document.language).toBe('en');
    expect(parsed.document.content).toContain('[[Second Brain]]');
    expect(parsed.document.content).not.toContain('tags:');
    expect(parsed.document.contentHash).not.toBe('');
    expect(parsed.document.hasLocalPdf).toBe(false);
    expect(parsed.chapters.map((chapter) => chapter.title)).toEqual([
      'Field Notes',
      'Capture',
    ]);
    const finalParagraph =
      parsed.chapters[1].paragraphs[parsed.chapters[1].paragraphs.length - 1];
    expect(finalParagraph.blockId).toBe('notes-final');
    expect(parsed.summary.chapters).toBe(2);
    expect(parsed.summary.words).toBeGreaterThan(20);
  });

  it('defaults metadata when frontmatter is absent and rejects broken YAML', () => {
    const plain = parseMarkdownFrontmatter('# Heading\n\nBody text.');
    expect(plain.frontmatter.tags).toEqual([]);
    expect(plain.body).toContain('Body text.');
    expect(() => parseMarkdownFrontmatter('---\ntitle: [broken\n---\nBody')).toThrow(
      ImportError,
    );
    expect(() => parseMarkdownFrontmatter('---\ntitle: unclosed\nBody')).toThrow(
      ImportError,
    );
  });

  it('imports pasted Markdown with a title override as a note', async () => {
    const parsed = await importMarkdownText('# Draft\n\nBody copy.', {
      title: 'Custom title',
      now: 2000,
    });
    expect(parsed.document.format).toBe('markdown');
    expect(parsed.document.title).toBe('Custom title');
    expect(parsed.document.content).toContain('Body copy.');
  });
});

describe('Plain text import', () => {
  it('derives chapters, lists, quotes and preserves original bytes', async () => {
    const file = fixtureFile('sample.txt', 'text/plain');
    const parsed = await importTextFile(file, { now: 1000 });
    expect(parsed.document.format).toBe('text');
    expect(parsed.document.title).toBe('CHAPTER 1: THE HARBOR');
    expect(parsed.chapters.map((chapter) => chapter.title)).toEqual([
      'CHAPTER 1: THE HARBOR',
      'CHAPTER 2: THE LIBRARY',
    ]);
    const kinds = parsed.chapters[1].paragraphs.map((paragraph) => paragraph.kind);
    expect(kinds).toContain('listItem');
    expect(kinds).toContain('quote');
    expect(parsed.originalBytes?.byteLength).toBe(file.size);
    expect(parsed.document.pdfBytes.byteLength).toBe(file.size);
    for (const chapter of parsed.chapters) {
      for (const paragraph of chapter.paragraphs) {
        expect(paragraph.blockId).toBeTruthy();
        expect(paragraph.id).toBe(`${parsed.document.id}:${paragraph.blockId}`);
      }
    }
    expect(parsed.summary.format).toBe('text');
  });

  it('keeps plain paragraphs and blank-line breaks', async () => {
    const parsed = parsePlainTextContent('First line\ncontinues.\n\nSecond paragraph.', 'Doc');
    expect(parsed.chapters).toHaveLength(1);
    expect(parsed.chapters[0].blocks.map((block) => block.text)).toEqual([
      'First line continues.',
      'Second paragraph.',
    ]);
    const preview = await parseTextPreview('Pasted plain text.', { title: 'Pasted' });
    expect(preview.document.title).toBe('Pasted');
  });
});

describe('HTML import', () => {
  it('strips scripts, styles and chrome and extracts article blocks', async () => {
    const html = readFileSync(resolve(process.cwd(), 'src/test/fixtures/sample.html'), 'utf8');
    const extracted = extractHtmlContent(html, {});
    expect(extracted.title).toBe('Quiet Harbor Guide');
    expect(extracted.author).toBe('Ada Reader');
    expect(extracted.tags).toEqual(['harbor', 'guide']);
    const text = JSON.stringify(extracted.chapters);
    expect(text).not.toContain('window.evil');
    expect(text).not.toContain('Sidebar chrome');
    expect(text).not.toContain('Footer chrome');
    expect(text).toContain('lighthouse');
    expect(text).toContain('Tide table');
    expect(text).toContain('06:00 | 1.2m');
    const kinds = extracted.chapters.flatMap((chapter) =>
      chapter.blocks.map((block) => block.kind),
    );
    expect(kinds).toEqual(
      expect.arrayContaining(['heading', 'body', 'listItem', 'quote', 'code', 'table']),
    );
  });

  it('downloads referenced images into local figures and falls back to alt text', async () => {
    const fetchImpl = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('images/photo.png')) return Promise.resolve(imageResponse('image/png'));
      if (url.includes('images/cover.png')) return Promise.resolve(imageResponse('image/png'));
      return Promise.reject(new Error('offline'));
    }) as typeof fetch;
    const file = fixtureFile('sample.html', 'text/html');
    const parsed = await importHtmlFile(file, {
      fetchImpl,
      baseUrl: 'https://example.test/guide/',
      now: 1000,
    });
    expect(parsed.document.format).toBe('html');
    expect(parsed.document.title).toBe('Quiet Harbor Guide');
    expect(parsed.document.author).toBe('Ada Reader');
    expect(parsed.document.coverDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
    expect(parsed.figures).toHaveLength(1);
    expect(parsed.figures[0].caption).toBe('Harbor map at low tide');
    expect(parsed.figures[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    const allText = parsed.chapters.flatMap((chapter) =>
      chapter.paragraphs.map((paragraph) => paragraph.text),
    );
    expect(allText.join('\n')).toContain('Remote diagram of the harbor');
    expect(allText.join('\n')).not.toContain('window.evil');
    expect(parsed.originalBytes?.byteLength).toBe(file.size);
    expect(parsed.summary.figures).toBe(1);
  });

  it('extracts pasted HTML without remote fetches and accepts a title override', async () => {
    const parsed = await parseHtmlDocument(
      '<html><body><h1>Clipped</h1><p>Inline article text.</p><script>bad()</script></body></html>',
      { titleOverride: 'Pasted Page', fetchImages: false, now: 500 },
    );
    expect(parsed.document.title).toBe('Pasted Page');
    expect(parsed.document.format).toBe('html');
    expect(parsed.chapters[0].paragraphs.map((p) => p.text)).toContain(
      'Inline article text.',
    );
    expect(JSON.stringify(parsed.chapters)).not.toContain('bad()');
  });

  it('rejects HTML with no readable text', async () => {
    const file = new File(['<html><body><script>only()</script></body></html>'], 'empty.html', {
      type: 'text/html',
    });
    await expect(importHtmlFile(file)).rejects.toMatchObject({
      info: { code: 'empty' },
    });
  });
});

describe('HTML chapter and nested contents extraction', () => {
  const prose = (seed: string) =>
    Array.from(
      { length: 3 },
      (_, index) =>
        `${seed} paragraph ${index + 1} carries enough prose for Readability to keep this article content intact.`,
    ).join(' ');

  it('splits h1/h2 hierarchy into chapters and nests h3 sections in the TOC', async () => {
    const html = `<html><head><title>Harbor Manual</title></head><body><nav>Menu</nav><article>
      <h1>Harbor Manual</h1>
      <h2>Chapter One: Tides</h2><p>${prose('Tides')}</p>
      <h3>Morning Tide</h3><p>${prose('Morning')}</p>
      <h3>Evening Tide</h3><p>${prose('Evening')}</p>
      <h2>Chapter Two: Currents</h2><p>${prose('Currents')}</p>
      <h3>Slack Water</h3><p>${prose('Slack')}</p>
    </article></body></html>`;
    const parsed = await parseHtmlDocument(html, { fetchImages: false });
    expect(parsed.chapters.map((chapter) => chapter.title)).toEqual([
      'Chapter One: Tides',
      'Chapter Two: Currents',
    ]);
    const topLevel = parsed.toc.filter((entry) => entry.parentId === null);
    expect(topLevel.map((entry) => entry.title)).toEqual([
      'Chapter One: Tides',
      'Chapter Two: Currents',
    ]);
    const first = topLevel[0];
    const children = parsed.toc.filter((entry) => entry.parentId === first.id);
    expect(children.map((entry) => entry.title)).toEqual([
      'Morning Tide',
      'Evening Tide',
    ]);
    expect(children.every((entry) => entry.depth === 1)).toBe(true);
    const morning = parsed.chapters[0].paragraphs.find(
      (paragraph) => paragraph.text === 'Morning Tide',
    );
    expect(children[0].targetParagraphId).toBe(morning?.id);
    expect(children[0].targetChapterId).toBe(parsed.chapters[0].id);
  });

  it('splits h3/h4-only documents on the highest available heading level', async () => {
    const html = `<html><head><title>Field Notes</title></head><body><article>
      <h3>First Section</h3><p>${prose('First')}</p>
      <h4>Detail A</h4><p>${prose('Detail A')}</p>
      <h3>Second Section</h3><h4>Detail B</h4><p>${prose('Detail B')}</p>
      <h3>Third Section</h3><p>${prose('Third')}</p>
    </article></body></html>`;
    const parsed = await parseHtmlDocument(html, { fetchImages: false });
    expect(parsed.chapters.map((chapter) => chapter.title)).toEqual([
      'First Section',
      'Second Section',
      'Third Section',
    ]);
    expect(parsed.toc.filter((entry) => entry.parentId === null).map((entry) => entry.title)).toEqual([
      'First Section',
      'Second Section',
      'Third Section',
    ]);
    const firstSection = parsed.toc.find((entry) => entry.title === 'First Section');
    const detailA = parsed.toc.find((entry) => entry.title === 'Detail A');
    expect(detailA?.parentId).toBe(firstSection?.id);
    expect(detailA?.depth).toBe(1);
    // A section that is only a heading still survives as a chapter.
    expect(parsed.chapters[1].paragraphs[0]).toMatchObject({
      kind: 'heading',
      text: 'Second Section',
    });
  });

  it('preserves nested sections and content through a Readability-style article page', async () => {
    const html = `<!DOCTYPE html><html><head><title>Long Article</title><meta name="author" content="Ann"></head><body>
      <header><h1>Site Name</h1><nav><a href="/">Home</a></nav></header>
      <div class="sidebar"><h2>Related</h2><p>Sidebar chrome</p></div>
      <main><article><h1>Long Article</h1><p>${prose('Intro')}</p>
        <h2>First Part</h2><p>${prose('First')}</p>
        <section><h3>Sub Part</h3><p>${prose('Sub')}</p></section>
        <h2>Second Part</h2><p>${prose('Second')}</p>
      </article></main>
      <footer><p>Footer chrome</p></footer></body></html>`;
    const extracted = extractHtmlContent(html, {});
    expect(extracted.title).toBe('Long Article');
    expect(extracted.author).toBe('Ann');
    const text = JSON.stringify(extracted.chapters);
    expect(text).not.toContain('Sidebar chrome');
    expect(text).not.toContain('Footer chrome');
    expect(text).toContain('Sub Part');
    expect(text).toContain('Sub paragraph 1');
    const parsed = await parseHtmlDocument(html, { fetchImages: false });
    const firstPart = parsed.toc.find((entry) => entry.title === 'First Part');
    const subPart = parsed.toc.find((entry) => entry.title === 'Sub Part');
    expect(firstPart).toBeTruthy();
    expect(subPart?.parentId).toBe(firstPart?.id);
    expect(parsed.toc.map((entry) => entry.title)).toEqual(
      expect.arrayContaining(['Long Article', 'First Part', 'Sub Part', 'Second Part']),
    );
  });

  it('keeps nested section containers and heading-only sections intact', async () => {
    const html = `<html><head><title>Nested</title></head><body>
      <article><section><h1>Title</h1><p>${prose('Opening')}</p>
      <section><h2>Part One</h2><p>${prose('Part One')}</p>
        <section><h3>Sub One</h3></section>
      </section>
      <section><h2>Part Two</h2><p>${prose('Part Two')}</p></section>
      </section></article></body></html>`;
    const parsed = await parseHtmlDocument(html, { fetchImages: false });
    const allText = parsed.chapters
      .flatMap((chapter) => chapter.paragraphs.map((paragraph) => paragraph.text))
      .join('\n');
    expect(allText).toContain('Opening paragraph 1');
    expect(allText).toContain('Part One paragraph 1');
    expect(allText).toContain('Part Two paragraph 1');
    expect(allText).toContain('Sub One');
    const partOne = parsed.toc.find((entry) => entry.title === 'Part One');
    const subOne = parsed.toc.find((entry) => entry.title === 'Sub One');
    expect(partOne).toBeTruthy();
    expect(subOne).toMatchObject({ parentId: partOne?.id, depth: 1 });
  });
});

describe('Text-format TOC derivation', () => {
  function paragraph(
    chapterId: string,
    id: string,
    kind: 'body' | 'heading',
    text: string,
    orderIndex: number,
  ) {
    return {
      id,
      documentId: 'doc-text',
      chapterId,
      orderIndex,
      kind,
      text,
      sourcePage: 0,
    };
  }

  it('derives chapter sections from heading paragraphs when stored TOC is flat', () => {
    const chapters: StoredChapter[] = [
      {
        id: 'c1',
        documentId: 'doc-text',
        title: 'Arrival',
        orderIndex: 0,
        startPage: 0,
        paragraphs: [
          paragraph('c1', 'p1', 'body', 'Intro text.', 0),
          paragraph('c1', 'p2', 'heading', 'Quayside', 1),
          paragraph('c1', 'p3', 'body', 'Dock details.', 2),
          paragraph('c1', 'p4', 'heading', 'Tides', 3),
        ],
      },
      {
        id: 'c2',
        documentId: 'doc-text',
        title: 'Departure',
        orderIndex: 1,
        startPage: 0,
        paragraphs: [
          paragraph('c2', 'p5', 'heading', 'Departure', 4),
          paragraph('c2', 'p6', 'body', 'Road details.', 5),
        ],
      },
    ];
    const flat: TocEntry[] = [
      {
        id: 't1',
        parentId: null,
        title: 'Arrival',
        depth: 0,
        orderIndex: 0,
        targetChapterId: 'c1',
        targetParagraphId: 'p1',
      },
      {
        id: 't2',
        parentId: null,
        title: 'Departure',
        depth: 0,
        orderIndex: 1,
        targetChapterId: 'c2',
        targetParagraphId: 'p5',
      },
    ];
    const derived = deriveReaderToc(flat, chapters, 'text');
    expect(derived[0]).toMatchObject({
      id: 'fallback-c1',
      parentId: null,
      title: 'Arrival',
      depth: 0,
      targetParagraphId: 'p1',
    });
    const sections = derived.filter((entry) => entry.parentId === 'fallback-c1');
    expect(sections.map((entry) => entry.title)).toEqual(['Quayside', 'Tides']);
    expect(sections.every((entry) => entry.depth === 1)).toBe(true);
    expect(sections[0].targetParagraphId).toBe('p2');
    expect(derived.filter((entry) => entry.parentId === 'fallback-c2')).toHaveLength(0);
    // Stored TOC object is left untouched.
    expect(flat.every((entry) => entry.parentId === null && entry.depth === 0)).toBe(true);
  });
});

describe('EPUB import', () => {
  it('reads spine chapters, TOC, metadata, cover and inline images', async () => {
    const file = fixtureFile('sample.epub', 'application/epub+zip');
    const parsed = await importEpubFile(file, { now: 1000 });
    expect(parsed.document.format).toBe('epub');
    expect(parsed.document.title).toBe('Signal & Noise');
    expect(parsed.document.author).toBe('Ada Lumen');
    expect(parsed.document.language).toBe('en');
    expect(parsed.document.tags).toEqual(['signals']);
    expect(parsed.document.coverDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
    expect(parsed.chapters.map((chapter) => chapter.title)).toEqual([
      'First Signal',
      'Second Signal',
    ]);
    expect(parsed.document.toc.map((entry) => entry.title)).toEqual([
      'First Signal',
      'Second Signal',
    ]);
    expect(parsed.chapters[0].paragraphs.map((p) => p.text).join(' ')).toContain(
      'first signal arrived at dawn',
    );
    expect(parsed.figures).toHaveLength(1);
    expect(parsed.figures[0].caption).toBe('Signal diagram');
    expect(parsed.figures[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(JSON.stringify(parsed.chapters)).not.toContain('never run');
    expect(parsed.originalBytes?.byteLength).toBe(file.size);
    expect(parsed.document.pdfBytes.byteLength).toBe(file.size);
    expect(parsed.summary.chapters).toBe(2);
    expect(parsed.summary.figures).toBe(1);
  });

  it('rejects encrypted and corrupt EPUBs with clear errors', async () => {
    await expect(
      importEpubFile(fixtureFile('encrypted.epub', 'application/epub+zip')),
    ).rejects.toMatchObject({ info: { code: 'encrypted' } });
    await expect(
      importEpubFile(fixtureFile('corrupt.epub', 'application/epub+zip')),
    ).rejects.toMatchObject({ info: { code: 'corrupt' } });
  });

  it('enforces ZIP entry and uncompressed-size limits before unpacking', () => {
    const bytes = new Uint8Array(fixtureBytes('sample.epub'));
    expect(validateZipContainer(bytes).entries).toBeGreaterThan(0);
    expect(() =>
      validateZipContainer(bytes, {
        maxEntries: 2,
        maxEntryBytes: 1024 * 1024,
        maxTotalBytes: 10 * 1024 * 1024,
      }),
    ).toThrow(ImportError);
    expect(() =>
      validateZipContainer(bytes, {
        maxEntries: 100,
        maxEntryBytes: 10,
        maxTotalBytes: 10 * 1024 * 1024,
      }),
    ).toThrow(ImportError);
    expect(() =>
      validateZipContainer(bytes, {
        maxEntries: 100,
        maxEntryBytes: 1024 * 1024,
        maxTotalBytes: 20,
      }),
    ).toThrow(ImportError);
  });
});

describe('DOCX import', () => {
  it('converts to blocks through mammoth and extracts metadata and images', async () => {
    const file = fixtureFile('sample.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const parsed = await importDocxFile(file, { now: 1000 });
    expect(parsed.document.format).toBe('docx');
    expect(parsed.document.title).toBe('Word Document Guide');
    expect(parsed.document.author).toBe('Ada Writer');
    expect(parsed.document.hasLocalPdf).toBe(true);
    const allText = parsed.chapters
      .flatMap((chapter) => chapter.paragraphs.map((paragraph) => paragraph.text))
      .join('\n');
    expect(allText).toContain('reflowed paragraphs');
    expect(allText).toContain('local-first capture');
    expect(parsed.chapters[0].title).toBe('Word Document Guide');
    expect(parsed.figures.length).toBeGreaterThanOrEqual(1);
    expect(parsed.figures[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(parsed.originalBytes?.byteLength).toBe(file.size);
    expect(parsed.summary.format).toBe('docx');
  });

  it('reports password-protected or malformed docx cleanly', async () => {
    const legacy = new File(
      [new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
      'protected.docx',
      { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    );
    await expect(importDocxFile(legacy)).rejects.toMatchObject({
      info: { code: 'encrypted' },
    });
    const broken = new File(['not a zip'], 'broken.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    await expect(importDocxFile(broken)).rejects.toMatchObject({
      info: { code: 'corrupt' },
    });
  });
});

describe('Image OCR import', () => {
  it('recognizes image text on-device with an injected recognizer', async () => {
    expect(sniffImageMime(PNG_BYTES)).toBe('image/png');
    const file = fixtureFile('sample.png', 'image/png');
    const parsed = await importImageFile(file, {
      recognizeImage: async () => 'HELLO WORLD\n\nSecond line of OCR text.\n\nALL CAPS HEADING',
      now: 1000,
    });
    expect(parsed.document.format).toBe('image');
    expect(parsed.document.title).toBe('sample');
    expect(parsed.document.ocrStatus).toBe('text');
    expect(parsed.document.coverDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
    expect(parsed.chapters).toHaveLength(1);
    const paragraphTexts = parsed.chapters[0].paragraphs.map((p) => p.text);
    expect(paragraphTexts.join(' ')).toContain('Second line of OCR text.');
    expect(parsed.chapters[0].paragraphs.some((p) => p.kind === 'heading')).toBe(true);
    expect(parsed.summary.ocr).toBe('text');
    expect(parsed.originalBytes?.byteLength).toBe(file.size);
  });

  it('keeps an image document with a clear state when OCR finds no text', async () => {
    const file = fixtureFile('sample.png', 'image/png');
    const parsed = await importImageFile(file, {
      recognizeImage: async () => '   ',
      now: 1000,
    });
    expect(parsed.document.format).toBe('image');
    expect(parsed.document.ocrStatus).toBe('empty');
    const paragraph = parsed.chapters[0].paragraphs[0];
    expect(paragraph.text).toMatch(/No text was recognized/i);
    expect(parsed.summary.ocr).toBe('empty');
    const built = buildImageDocument({
      fileName: 'photo.png',
      bytes: fixtureBytes('sample.png'),
      mimeType: 'image/png',
      contentHash: 'hash-photo',
      text: '',
    });
    expect(built.document.ocrStatus).toBe('empty');
  });

  it('rejects non-image bytes and oversized images', async () => {
    const fake = new File(['not an image'], 'fake.png', { type: 'image/png' });
    await expect(importImageFile(fake)).rejects.toMatchObject({
      info: { code: 'unsupported' },
    });
    const huge = new File([new Uint8Array(20 * 1024 * 1024 + 1)], 'huge.png', {
      type: 'image/png',
    });
    await expect(importImageFile(huge)).rejects.toMatchObject({
      info: { code: 'too-large' },
    });
  });
});

describe('format dispatcher and URL clipping', () => {
  it('detects formats by extension, MIME and content sniffing', async () => {
    expect(await detectImportKind(fixtureFile('sample.md', ''))).toBe('markdown');
    expect(await detectImportKind(fixtureFile('sample.txt', ''))).toBe('text');
    expect(await detectImportKind(fixtureFile('sample.html', ''))).toBe('html');
    expect(await detectImportKind(fixtureFile('sample.epub', ''))).toBe('epub');
    expect(await detectImportKind(fixtureFile('sample.docx', ''))).toBe('docx');
    expect(await detectImportKind(fixtureFile('sample.png', ''))).toBe('image');
    const mysteryPng = new File([fixtureBytes('sample.png')], 'mystery.bin');
    expect(await detectImportKind(mysteryPng)).toBe('image');
    const mysteryHtml = new File(['<!DOCTYPE html><html><body>Hi</body></html>'], 'mystery');
    expect(await detectImportKind(mysteryHtml)).toBe('html');
    const pdf = new File(['%PDF-1.7\nbody'], 'unknown.bin');
    expect(await detectImportKind(pdf)).toBe('pdf');
  });

  it('dispatches non-PDF files through parseNonPdfFile and honours cancellation', async () => {
    const parsed = await parseNonPdfFile('markdown', fixtureFile('sample.md', 'text/markdown'));
    expect(parsed.document.format).toBe('markdown');
    const controller = new AbortController();
    controller.abort();
    try {
      await parseNonPdfFile('text', fixtureFile('sample.txt', 'text/plain'), {
        signal: controller.signal,
      });
      throw new Error('expected abort');
    } catch (error) {
      expect(isAbortError(error)).toBe(true);
    }
  });

  it('validates clip URLs and rejects non-http schemes', () => {
    expect(validateClipUrl('https://example.com/article')).toBe(
      'https://example.com/article',
    );
    expect(() => validateClipUrl('file:///etc/passwd')).toThrow(ImportError);
    expect(() => validateClipUrl('javascript:alert(1)')).toThrow(ImportError);
    expect(() => validateClipUrl('https://user:pass@example.com')).toThrow(
      ImportError,
    );
    expect(() => validateClipUrl('')).toThrow(ImportError);
  });

  it('clips HTML pages with a mocked desktop fetch and stores the source URL', async () => {
    const html = '<html><head><title>Clip Me</title></head><body><article><h1>Clip Me</h1><p>Fetched article body.</p></article></body></html>';
    const bytes = new TextEncoder().encode(html).buffer as ArrayBuffer;
    const result = await clipUrlToParsedDocument('https://example.com/post', {
      now: 1000,
      fetchUrl: async () => ({
        finalUrl: 'https://example.com/post',
        contentType: 'text/html; charset=utf-8',
        bytes,
      }),
      fetchImpl: (() => Promise.reject(new Error('no remote images'))) as typeof fetch,
    });
    expect(result.document.format).toBe('html');
    expect(result.document.sourceUrl).toBe('https://example.com/post');
    expect(result.document.title).toBe('Clip Me');
    expect(result.summary.sourceUrl).toBe('https://example.com/post');
    expect(result.chapters[0].paragraphs.map((p) => p.text)).toContain(
      'Fetched article body.',
    );
  });

  it('surfaces fetch failures and refuses URL clipping on the web', async () => {
    await expect(
      clipUrlToParsedDocument('https://example.com/x', {
        fetchUrl: async () => {
          throw new Error('The page is too large to clip (limit 5 MB).');
        },
      }),
    ).rejects.toMatchObject({ info: { code: 'url-too-large' } });
    await expect(
      clipUrlToParsedDocument('https://example.com/x', {
        fetchUrl: async () => {
          throw new Error('connection refused');
        },
      }),
    ).rejects.toMatchObject({ info: { code: 'url-failed' } });
    await expect(
      clipUrlToParsedDocument('https://example.com/x'),
    ).rejects.toMatchObject({
      info: { code: 'unsupported', message: expect.stringContaining('desktop') },
    });
  });
});
