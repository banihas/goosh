// @vitest-environment jsdom
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type {
  Collection,
  CollectionDocument,
  Document,
  DocumentFormat,
  Figure,
  Paragraph,
  StoredChapter,
} from '../types';
import {
  PREVIEW_CSP,
  SITE_CSP,
  buildStaticSite,
  createStaticSitePreview,
  exportStaticZip,
  resolvePreviewPath,
  isSafeExportPath,
  safeJsonForScript,
  sanitizeHref,
  sha256Hex,
  toPublishFilePayloads,
  relativeHref,
  type StaticSite,
  type StaticSiteInput,
} from '../lib/publish';
import { StaticSiteBuildError } from '../lib/publish/types';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==';
const SVG_DATA = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+';

function makeDoc(
  id: string,
  title: string,
  format: DocumentFormat = 'markdown',
  overrides: Partial<Document> = {},
): Document {
  const base: Document = {
    id,
    format,
    title,
    author: format === 'markdown' ? '' : 'Ada Reader',
    fileName: `${id}.${format}`,
    contentHash: `hash-${id}`,
    pageCount: format === 'pdf' ? 3 : 0,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: format !== 'markdown',
    ...(format === 'markdown' ? { content: `# ${title}\n\nBody of ${title}.` } : {}),
  };
  return { ...base, ...overrides };
}

function para(
  documentId: string,
  chapterId: string,
  id: string,
  orderIndex: number,
  kind: Paragraph['kind'],
  text: string,
  blockId = id,
): Paragraph {
  return {
    id: `${documentId}:${id}`,
    documentId,
    chapterId,
    orderIndex,
    kind,
    text,
    sourcePage: 1,
    blockId,
  };
}

function chapter(
  documentId: string,
  id: string,
  title: string,
  orderIndex: number,
  paragraphs: Paragraph[],
): StoredChapter {
  return {
    id: `${documentId}-${id}`,
    documentId,
    title,
    orderIndex,
    startPage: 1,
    paragraphs,
  };
}

function figure(
  documentId: string,
  id: string,
  orderIndex: number,
  beforeParagraphId: string | null,
  caption: string,
  dataUrl: string,
): Figure {
  return {
    id: `${documentId}-${id}`,
    documentId,
    chapterId: `${documentId}-c0`,
    orderIndex,
    beforeParagraphId,
    sourcePage: 1,
    caption,
    dataUrl,
    width: 1,
    height: 1,
  };
}

function textOf(site: StaticSite, path: string): string {
  const bytes = site.files.get(path);
  if (!bytes) throw new Error(`Missing file ${path}`);
  return new TextDecoder().decode(bytes);
}

function htmlFiles(site: StaticSite): Array<[string, string]> {
  return [...site.files.keys()]
    .filter((path) => path.endsWith('.html'))
    .map((path) => [path, textOf(site, path)]);
}

function allFileText(site: StaticSite): string {
  const decoder = new TextDecoder();
  let text = JSON.stringify(site.manifest);
  for (const bytes of site.files.values()) {
    text += `\n${decoder.decode(bytes)}`;
  }
  return text;
}

function evaluateSiteScripts(
  indexScript: string,
  siteScript: string,
  html: string,
  url = 'https://site.test/search.html',
): JSDOM {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url });
  dom.window.eval(indexScript);
  dom.window.eval(siteScript);
  return dom;
}

function baseInput(overrides: Partial<StaticSiteInput> = {}): StaticSiteInput {
  const alpha = makeDoc('note-a', 'Alpha Note', 'markdown', {
    author: 'Ada Writer',
    tags: ['research'],
    description: 'A field guide to the reading room.',
    aliases: ['First Note'],
    content: [
      '# Alpha Note',
      '',
      'Welcome to the **field guide** with [[Beta Note|beta]], [[Beta Note#Details]], [[Beta Note#^block-1]], [[Second Brain]] and [[Missing Note]].',
      '',
      'Inline #inline-tag and `[[Ignored]]` code.',
      '',
      '## Ideas',
      '',
      '> Reading room habits ^quote-1',
      '',
      '- First item',
      '- Second item with [safe](https://example.com/path) and [bad](javascript:alert(1))',
      '',
      '```js',
      "const ignored = '[[Code Link]] #code-tag';",
      '```',
      '',
      '| Column | Value |',
      '| --- | --- |',
      '| café | 1 |',
    ].join('\n'),
  });
  const beta = makeDoc('note-b', 'Beta Note', 'markdown', {
    tags: ['ideas'],
    aliases: ['Second Brain'],
    content: [
      '# Beta Note',
      '',
      'Linked from alpha. See [[Alpha Note]].',
      '',
      '## Details',
      '',
      'Beta body with #second-tag. ^block-1',
      '',
      'Another paragraph mentions something.',
    ].join('\n'),
  });
  const secret = makeDoc('note-secret', 'Secret Note', 'markdown', {
    tags: ['secret-tag'],
    content: '# Secret Note\n\nTOP SECRET UNEXPORTED text with [[Alpha Note]].',
  });
  const pdf = makeDoc('pdf-1', 'Field PDF', 'pdf', {
    author: 'Bob Reader',
    tags: ['research'],
    description: 'A PDF summary.',
    pdfBytes: new TextEncoder().encode('PDF-BINARY-SECRET').buffer,
  });
  const txt = makeDoc('text-1', 'Text Doc', 'text', { tags: ['plain'] });
  const html = makeDoc('html-1', 'HTML Doc', 'html', { tags: ['web'] });
  const docx = makeDoc('docx-1', 'Word Doc', 'docx', {});
  const epub = makeDoc('epub-1', 'EPUB Doc', 'epub', {});
  const image = makeDoc('image-1', 'Scanned Page', 'image', {
    coverDataUrl: TINY_PNG,
    ocrStatus: 'text',
    tags: ['scan'],
  });
  const unselectedPdf = makeDoc('pdf-unselected', 'Unselected PDF', 'pdf', {
    description: 'UNSELECTED PDF TEXT',
  });
  const chapters: Record<string, StoredChapter[]> = {
    'pdf-1': [
      chapter('pdf-1', 'c0', 'Chapter One', 0, [
        para('pdf-1', 'pdf-1-c0', 'h1', 0, 'heading', 'PDF Heading'),
        para('pdf-1', 'pdf-1-c0', 'p1', 1, 'body', 'PDF body text <with> & symbols.'),
        para('pdf-1', 'pdf-1-c0', 'l1', 2, 'listItem', 'list one'),
        para('pdf-1', 'pdf-1-c0', 'l2', 3, 'listItem', 'list two'),
        para('pdf-1', 'pdf-1-c0', 'q1', 4, 'quote', 'quoted line'),
        para('pdf-1', 'pdf-1-c0', 'k1', 5, 'code', 'const x = 1;'),
      ]),
    ],
    'text-1': [
      chapter('text-1', 'c0', 'Text Chapter', 0, [
        para('text-1', 'text-1-c0', 'p1', 0, 'body', 'Plain text body.'),
      ]),
    ],
    'html-1': [
      chapter('html-1', 'c0', 'HTML Chapter', 0, [
        para('html-1', 'html-1-c0', 'p1', 0, 'body', 'HTML article paragraph.'),
      ]),
    ],
    'docx-1': [
      chapter('docx-1', 'c0', 'Word Chapter', 0, [
        para('docx-1', 'docx-1-c0', 'p1', 0, 'body', 'Word document body.'),
      ]),
    ],
    'epub-1': [
      chapter('epub-1', 'c0', 'EPUB Chapter', 0, [
        para('epub-1', 'epub-1-c0', 'p1', 0, 'body', 'EPUB chapter body.'),
      ]),
    ],
    'image-1': [
      chapter('image-1', 'c0', 'Scanned Page', 0, [
        para('image-1', 'image-1-c0', 'p1', 0, 'heading', 'Recognized Heading'),
        para('image-1', 'image-1-c0', 'p2', 1, 'body', 'OCR recognized paragraph text.'),
      ]),
    ],
    'note-secret': [],
  };
  const figures: Record<string, Figure[]> = {
    'pdf-1': [figure('pdf-1', 'f0', 0, 'pdf-1:p1', 'Harbor map', TINY_PNG)],
  };
  const collections: Collection[] = [
    { id: 'col-1', name: 'Reading Room', createdAt: 1, updatedAt: 1 },
    { id: 'col-2', name: 'Archive', createdAt: 2, updatedAt: 2 },
  ];
  const collectionDocuments: CollectionDocument[] = [
    { id: 'col-1:note-a', collectionId: 'col-1', documentId: 'note-a', addedAt: 1 },
    { id: 'col-1:pdf-1', collectionId: 'col-1', documentId: 'pdf-1', addedAt: 2 },
    { id: 'col-1:note-secret', collectionId: 'col-1', documentId: 'note-secret', addedAt: 3 },
  ];
  return {
    selectedDocumentIds: [
      'note-a',
      'note-b',
      'pdf-1',
      'text-1',
      'html-1',
      'docx-1',
      'epub-1',
      'image-1',
    ],
    selectedCollectionIds: ['col-1', 'col-2'],
    documents: [
      alpha,
      beta,
      secret,
      pdf,
      txt,
      html,
      docx,
      epub,
      image,
      unselectedPdf,
    ],
    chapters,
    figures,
    collections,
    collectionDocuments,
    options: {
      siteTitle: 'Field Notes Site',
      description: 'Selected knowledge for guests.',
    },
    ...overrides,
  };
}

describe('publish hashing and path guards', () => {
  it('matches SHA-256 test vectors', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex('café')).toMatch(/^[a-f0-9]{64}$/);
    expect(sha256Hex('café')).not.toBe(sha256Hex('cafe'));
  });

  it('guards export paths against traversal, absolute paths and unsafe characters', () => {
    expect(isSafeExportPath('index.html')).toBe(true);
    expect(isSafeExportPath('assets/media/abc123.png')).toBe(true);
    for (const bad of [
      '',
      '../evil.html',
      'pages/../../evil.html',
      '/etc/passwd',
      'C:/evil.html',
      'C:\\evil.html',
      'pages\\note.html',
      'pages//note.html',
      'pages/./note.html',
      '.hidden/file',
      'pages/with space.html',
      'pages/note.html\u0000',
      'pages/colon:name.html',
    ]) {
      expect(isSafeExportPath(bad), bad).toBe(false);
    }
  });

  it('allowlists link schemes and escapes JSON for script embedding', () => {
    expect(sanitizeHref('https://example.com')).toEqual({
      href: 'https://example.com',
      external: true,
    });
    expect(sanitizeHref('mailto:a@b.test')).toEqual({
      href: 'mailto:a@b.test',
      external: false,
    });
    expect(sanitizeHref('#section')).toEqual({ href: '#section', external: false });
    for (const bad of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>',
      'vbscript:msgbox(1)',
      '//evil.test/x',
      '/absolute/path',
      '../relative',
      'file:///etc/passwd',
      'java\nscript:alert(1)',
    ]) {
      expect(sanitizeHref(bad), bad).toBeNull();
    }
    const json = safeJsonForScript({
      title: '</script><script>alert(1)</script>',
      sep: '\u2028\u2029',
      html: '<!-- & -->',
    });
    expect(json).not.toContain('</script>');
    expect(json).not.toContain('\u2028');
    expect(json).not.toContain('\u2029');
    expect(json).toContain('\\u003c');
    expect(JSON.parse(json)).toEqual({
      title: '</script><script>alert(1)</script>',
      sep: '\u2028\u2029',
      html: '<!-- & -->',
    });
  });

  it('computes relative links between exported pages', () => {
    expect(relativeHref('index.html', 'pages/a.html')).toBe('pages/a.html');
    expect(relativeHref('pages/a.html', 'pages/b.html')).toBe('b.html');
    expect(relativeHref('pages/a.html', 'tags/x.html')).toBe('../tags/x.html');
    expect(relativeHref('tags/x.html', 'pages/a.html')).toBe('../pages/a.html');
    expect(relativeHref('pages/a.html', 'assets/site.css')).toBe('../assets/site.css');
    expect(relativeHref('pages/a.html', 'index.html')).toBe('../index.html');
  });
});

describe('buildStaticSite selection, formats, links, tags and collections', () => {
  it('renders selected content and excludes every unselected item and private field', () => {
    const site = buildStaticSite(baseInput());
    const keys = [...site.files.keys()];
    expect(keys).toContain('index.html');
    expect(keys).toContain('search.html');
    expect(keys).toContain('404.html');
    expect(keys).toContain('assets/site.css');
    expect(keys).toContain('assets/site.js');
    expect(keys).toContain('assets/search-index.js');
    expect(keys).toContain('pages/alpha-note.html');
    expect(keys).toContain('pages/beta-note.html');
    expect(keys).toContain('pages/field-pdf.html');
    expect(keys).toContain('pages/text-doc.html');
    expect(keys).toContain('pages/html-doc.html');
    expect(keys).toContain('pages/word-doc.html');
    expect(keys).toContain('pages/epub-doc.html');
    expect(keys).toContain('pages/scanned-page.html');
    expect(keys.some((key) => key.startsWith('tags/'))).toBe(true);
    expect(keys).toContain('collections/reading-room.html');
    expect(keys).toContain('collections/archive.html');
    expect(keys.some((key) => key.startsWith('assets/media/'))).toBe(true);

    const everything = allFileText(site);
    expect(everything).not.toContain('Secret Note');
    expect(everything).not.toContain('TOP SECRET UNEXPORTED');
    expect(everything).not.toContain('secret-tag');
    expect(everything).not.toContain('Unselected PDF');
    expect(everything).not.toContain('UNSELECTED PDF TEXT');
    expect(everything).not.toContain('PDF-BINARY-SECRET');
    expect(everything).not.toContain('note-secret');
    expect(everything).not.toContain('pdf-unselected');
    expect(site.files.has('pages/secret-note.html')).toBe(false);

    expect(site.stats).toMatchObject({
      noteCount: 2,
      documentCount: 6,
      collectionCount: 2,
      tagCount: 7,
      searchEntries: 8,
    });
    expect(site.stats.pageCount).toBe(3 + 8 + 7 + 2);
    expect(site.stats.fileCount).toBe(site.files.size);
    expect(site.stats.totalBytes).toBeGreaterThan(1000);
    expect(site.manifest.title).toBe('Field Notes Site');
    expect(site.manifest.description).toBe('Selected knowledge for guests.');
    expect(site.manifest.generator).toBe('goosh-static-export');
    expect(JSON.stringify(site.manifest)).not.toContain('note-a');
    expect(JSON.stringify(site.manifest)).not.toContain('pdf-1');
    expect(site.warnings.map((warning) => warning.code)).toEqual(['empty-collection']);
  });

  it('renders safe Markdown, resolved wikilinks/anchors, backlinks and tag chips', () => {
    const site = buildStaticSite(baseInput());
    const alpha = textOf(site, 'pages/alpha-note.html');
    expect(alpha).toContain('<h1 class="doc-title">Alpha Note</h1>');
    expect(alpha).toContain('<strong>field guide</strong>');
    expect(alpha).toContain('href="beta-note.html"');
    expect(alpha).toContain('href="beta-note.html#h-details"');
    expect(alpha).toContain('href="beta-note.html#p-block-1"');
    // Alias resolution.
    expect(alpha).toContain('href="beta-note.html">Second Brain</a>');
    // Unresolved link is plain text, never a dead anchor.
    expect(alpha).toContain('Missing Note');
    expect(alpha).not.toMatch(/href="[^"]*missing/i);
    // Code spans and fences do not become wikilinks/tags/backlinks.
    expect(alpha).toContain('<code>[[Ignored]]</code>');
    expect(alpha).not.toContain('href="ignored.html"');
    expect(alpha).toContain('#code-tag');
    expect(alpha).not.toContain('href="../tags/code-tag.html"');
    // Inline tag links to the generated tag page.
    expect(alpha).toContain('href="../tags/inline-tag.html"');
    // Safe external link is kept, unsafe javascript: link becomes plain text.
    expect(alpha).toContain(
      '<a href="https://example.com/path" rel="noopener noreferrer">safe</a>',
    );
    expect(alpha).toContain('bad');
    expect(alpha).not.toContain('javascript:');
    // Blockquote, list, table and block anchor.
    expect(alpha).toContain('<blockquote>');
    expect(alpha).toContain('<li id="p-');
    expect(alpha).toContain('<table');
    expect(alpha).toContain('café');
    expect(alpha).toContain('id="p-quote-1"');
    // Tag chips and collection chip.
    expect(alpha).toContain('href="../tags/research.html"');
    expect(alpha).toContain('href="../collections/reading-room.html"');
    // Backlinks from Beta Note.
    expect(alpha).toContain('<section class="backlinks"');
    expect(alpha).toContain('Beta Note');
    expect(alpha).toContain('Linked from alpha');

    const beta = textOf(site, 'pages/beta-note.html');
    expect(beta).toContain('id="h-details"');
    expect(beta).toContain('id="p-block-1"');
    expect(beta).toContain('href="../tags/second-tag.html"');
    expect(beta).toContain('Alpha Note');
    expect(beta).toContain('Welcome to the');
    expect(beta).toContain('href="alpha-note.html"');

    const code = textOf(site, 'pages/text-doc.html');
    expect(code).toContain('<h2 id="h-text-chapter">Text Chapter</h2>');
    expect(code).toContain('<p id="p-p1">Plain text body.</p>');
  });

  it('renders every document format and copies/dedupes figures and image assets', () => {
    const site = buildStaticSite(baseInput());
    const pdf = textOf(site, 'pages/field-pdf.html');
    expect(pdf).toContain('PDF body text &lt;with&gt; &amp; symbols.');
    expect(pdf).toContain('By Bob Reader');
    expect(pdf).toContain('<h3 id="h-pdf-heading"');
    expect(pdf).toContain('<ul>');
    expect(pdf).toContain('<li id="p-l1">list one</li>');
    expect(pdf).toContain('<blockquote>');
    expect(pdf).toContain('<pre id="p-k1"><code>const x = 1;</code></pre>');
    expect(pdf).toContain('<figcaption>Harbor map</figcaption>');
    expect(pdf).toMatch(/<img src="\.\.\/assets\/media\/[a-f0-9]+\.png" alt="Harbor map"/);

    const txt = textOf(site, 'pages/text-doc.html');
    expect(txt).toContain('Plain text body.');
    const html = textOf(site, 'pages/html-doc.html');
    expect(html).toContain('HTML article paragraph.');
    const docx = textOf(site, 'pages/word-doc.html');
    expect(docx).toContain('Word document body.');
    const epub = textOf(site, 'pages/epub-doc.html');
    expect(epub).toContain('EPUB chapter body.');
    const image = textOf(site, 'pages/scanned-page.html');
    expect(image).toContain('OCR recognized paragraph text.');
    expect(image).toContain('Recognized Heading');
    expect(image).toMatch(/<img src="\.\.\/assets\/media\/[a-f0-9]+\.png" alt="Scanned Page"/);
    expect(image).toContain('id="p-p2"');

    const mediaKeys = [...site.files.keys()].filter((key) =>
      key.startsWith('assets/media/'),
    );
    expect(mediaKeys).toHaveLength(1);
    expect(site.manifest.assets).toHaveLength(1);
    expect(site.manifest.assets[0].references).toBe(2);
    expect(site.manifest.assets[0].bytes).toBeGreaterThan(0);
    // Original binary PDF bytes are never exported.
    expect(allFileText(site)).not.toContain('PDF-BINARY-SECRET');
  });

  it('generates tag and collection pages listing only explicitly selected members', () => {
    const site = buildStaticSite(baseInput());
    const tagResearch = textOf(site, 'tags/research.html');
    expect(tagResearch).toContain('Field PDF');
    expect(tagResearch).toContain('Alpha Note');
    expect(tagResearch).not.toContain('Secret Note');
    expect(site.manifest.tags.find((tag) => tag.normalized === 'research')?.count).toBe(2);

    const collection = textOf(site, 'collections/reading-room.html');
    expect(collection).toContain('Alpha Note');
    expect(collection).toContain('Field PDF');
    expect(collection).not.toContain('Secret Note');
    expect(collection).not.toContain('Beta Note');
    expect(site.manifest.collections.find((entry) => entry.name === 'Reading Room')?.selectedCount).toBe(2);

    const archive = textOf(site, 'collections/archive.html');
    expect(archive).toContain('No documents from this collection are included in this export.');
    expect(site.warnings.some((warning) => warning.code === 'empty-collection')).toBe(true);
    expect(site.manifest.collections.find((entry) => entry.name === 'Archive')?.selectedCount).toBe(0);

    const home = textOf(site, 'index.html');
    expect(home).toContain('Field Notes Site');
    expect(home).toContain('Selected knowledge for guests.');
    expect(home).toContain('href="pages/alpha-note.html"');
    expect(home).toContain('href="tags/research.html"');
    expect(home).toContain('href="collections/reading-room.html"');
    expect(home).toContain('href="search.html"');
  });

  it('derives normalized tags, style collisions and deterministic page order', () => {
    const first = makeDoc('a-first', 'Same Title', 'markdown', {
      content: '# Same Title\n\nBody one.',
      tags: ['C++', 'Café'],
    });
    const second = makeDoc('b-second', 'Same Title', 'markdown', {
      content: '# Same Title\n\nBody two.',
      tags: ['C#', 'cafe'],
    });
    const third = makeDoc('c-third', 'Café', 'markdown', {
      content: '# Café\n\nUnicode title.',
      tags: ['Café'],
    });
    const input: StaticSiteInput = {
      selectedDocumentIds: ['c-third', 'a-first', 'b-second'],
      documents: [second, third, first],
      chapters: {},
      figures: {},
    };
    const site = buildStaticSite(input);
    const pagePaths = site.manifest.pages
      .filter((page) => page.kind === 'note' || page.kind === 'document')
      .map((page) => page.path);
    expect(new Set(pagePaths).size).toBe(3);
    for (const path of pagePaths) expect(isSafeExportPath(path)).toBe(true);
    // Two docs titled "Same Title" both receive a deterministic hash suffix.
    expect(pagePaths.filter((path) => path.startsWith('pages/same-title-'))).toHaveLength(2);
    expect(pagePaths).toContain('pages/cafe.html');
    // C++ and C# normalize to slugs that collide, resolved deterministically.
    const tagPaths = site.manifest.tags.map((tag) => tag.path);
    expect(new Set(tagPaths).size).toBe(tagPaths.length);
    // Café and cafe are the same normalized tag.
    const cafeTag = site.manifest.tags.find((tag) => tag.normalized === 'cafe');
    expect(cafeTag?.count).toBe(3);
    // Duplicate headings produce unique deterministic anchors.
    expect(textOf(site, 'pages/same-title-' + sha256Hex('a-first').slice(0, 8) + '.html')).toContain('id="h-same-title"');

    const again = buildStaticSite({
      ...input,
      selectedDocumentIds: ['b-second', 'c-third', 'a-first'],
      documents: [first, third, second],
    });
    expect(JSON.stringify(again.manifest)).toBe(JSON.stringify(site.manifest));
    expect([...again.files.keys()]).toEqual([...site.files.keys()]);
    for (const [path, bytes] of site.files) {
      expect(Buffer.from(again.files.get(path) ?? []).equals(Buffer.from(bytes))).toBe(true);
    }
  });

  it('reports duplicates, missing and deleted selections without leaking a partial mystery export', () => {
    const deleted = makeDoc('deleted-1', 'Deleted Note', 'markdown', {
      deletedAt: 1234,
      content: 'DELETED CONTENT',
    });
    const site = buildStaticSite({
      selectedDocumentIds: ['note-a', 'note-a', 'missing-1', 'deleted-1'],
      selectedCollectionIds: ['missing-col', 'missing-col'],
      documents: [makeDoc('note-a', 'Alpha Note', 'markdown', { content: 'Kept content.' }), deleted],
      chapters: {},
      figures: {},
      collections: [],
    });
    const codes = site.warnings.map((warning) => warning.code);
    expect(codes).toContain('duplicate-selection');
    expect(codes).toContain('missing-document');
    expect(codes).toContain('deleted-document');
    expect(codes).toContain('missing-collection');
    expect(allFileText(site)).not.toContain('Deleted Note');
    expect(allFileText(site)).not.toContain('DELETED CONTENT');
    expect(allFileText(site)).not.toContain('missing-1');
    expect([...site.files.keys()].filter((path) => path.startsWith('pages/'))).toHaveLength(1);

    expect(() =>
      buildStaticSite({
        selectedDocumentIds: [],
        selectedCollectionIds: [],
        documents: [],
        chapters: {},
      }),
    ).toThrowError(StaticSiteBuildError);
    expect(() =>
      buildStaticSite({
        selectedDocumentIds: ['missing'],
        documents: [],
        chapters: {},
      }),
    ).toThrowError(/None of the selected items/);
  });
});

describe('buildStaticSite assets, caps and warnings', () => {
  it('caps per-image and per-document assets, skips unsupported and remote images', () => {
    const note = makeDoc('note-img', 'Image Note', 'markdown', {
      content: [
        '# Image Note',
        '',
        `![First embedded](${TINY_PNG})`,
        '',
        `![Second embedded](${TINY_PNG})`,
        '',
        '![Remote](https://evil.test/track.png)',
        '',
        `![Vector](${SVG_DATA})`,
      ].join('\n'),
    });
    const svgSite = buildStaticSite({
      selectedDocumentIds: ['note-img'],
      documents: [note],
      chapters: {},
      options: { maxAssetsPerDocument: 1, maxAssetBytes: 1024 },
    });
    expect(svgSite.manifest.assets).toHaveLength(1);
    expect(svgSite.warnings.some((w) => w.code === 'asset-limit')).toBe(true);
    expect(svgSite.warnings.some((w) => w.code === 'remote-image-skipped')).toBe(true);
    expect(svgSite.warnings.some((w) => w.code === 'embedded-image-skipped')).toBe(true);
    const html = textOf(svgSite, 'pages/image-note.html');
    expect(html).toContain('First embedded');
    expect(html).not.toContain('https://evil.test');
    expect(html).not.toContain('data:image/svg');
    expect(html).not.toMatch(/<img[^>]*src="https?:/);
    expect(html).not.toContain('<img src="data:');

    const svgOnly = buildStaticSite({
      selectedDocumentIds: ['note-img'],
      documents: [
        makeDoc('note-img', 'Image Note', 'markdown', {
          content: `![Vector](${SVG_DATA})`,
        }),
      ],
      chapters: {},
    });
    expect(svgOnly.manifest.assets).toHaveLength(0);
    expect(svgOnly.warnings.some((w) => w.code === 'embedded-image-skipped')).toBe(true);
    expect(textOf(svgOnly, 'pages/image-note.html')).toContain('Vector');
  });

  it('skips images over the configured byte cap', () => {
    const site = buildStaticSite({
      selectedDocumentIds: ['note-big'],
      documents: [
        makeDoc('note-big', 'Big Note', 'markdown', {
          content: `# Big\n\n![Huge](${TINY_PNG})`,
        }),
      ],
      chapters: {},
      options: { maxAssetBytes: 4 },
    });
    expect(site.manifest.assets).toHaveLength(0);
    expect(site.warnings.some((warning) => warning.code === 'asset-too-large')).toBe(true);
    expect(textOf(site, 'pages/big-note.html')).toContain('Huge');
  });

  it('warns about missing chapters and missing image data without breaking the page', () => {
    const pdf = makeDoc('pdf-empty', 'Empty PDF', 'pdf');
    const image = makeDoc('img-empty', 'Empty Scan', 'image');
    const site = buildStaticSite({
      selectedDocumentIds: ['pdf-empty', 'img-empty'],
      documents: [pdf, image],
      chapters: {},
      figures: {},
    });
    expect(site.warnings.some((warning) => warning.code === 'missing-chapters')).toBe(true);
    expect(site.warnings.some((warning) => warning.code === 'missing-image')).toBe(true);
    expect(textOf(site, 'pages/empty-pdf.html')).toContain('No readable text content is available');
    expect(textOf(site, 'pages/empty-scan.html')).toContain('Empty Scan');
  });
});

describe('buildStaticSite XSS hardening and CSP', () => {
  const payloadTitle = '</script><script>alert("title")</script><img src=x onerror=alert(1)>';
  const payloadText = '\u2028\u2029';

  function payloadSite(): StaticSite {
    const note = makeDoc('xss-note', payloadTitle, 'markdown', {
      author: '"><img src=x onerror=alert(1)>',
      description: '<script>alert("desc")</script>',
      tags: ['<img src=x onerror=alert(1)>', 'tag<script>alert(1)</script>'],
      content: [
        `# ${payloadTitle}`,
        '',
        'Raw HTML <script>alert("raw")</script> and <img src=x onerror=alert(2)> stays text.',
        '',
        '[js](javascript:alert(1)) [data](data:text/html;base64,PHNjcmlwdD4=) [proto](//evil.test/x) [ok](https://ok.test/x)',
        '',
        '![bad](javascript:alert(1)) ![svg](data:image/svg+xml;base64,PHN2Zz4=)',
        '',
        'Heading <svg/onload=alert(1)>',
        '',
        '| Cell | Value |',
        '| --- | --- |',
        '| <script>alert("cell")</script> | <img src=x onerror=alert(3)> |',
        '',
        '```html',
        '</script><script>alert("code")</script>' + payloadText,
        '```',
        '',
        'U+2028 line separator: ' + payloadText,
        '',
        '[[Beta#Heading <b>]] [[Beta|<img src=x onerror=alert(4)>]]',
      ].join('\n'),
    });
    const beta = makeDoc('xss-beta', 'Beta', 'markdown', {
      content: '# Beta\n\n## Heading <b>\n\nSafe.',
    });
    const image = makeDoc('xss-image', 'Image <script>alert(5)</script>', 'image', {
      coverDataUrl: TINY_PNG,
    });
    const input: StaticSiteInput = {
      selectedDocumentIds: ['xss-note', 'xss-beta', 'xss-image'],
      documents: [note, beta, image],
      chapters: {
        'xss-image': [
          chapter('xss-image', 'c0', '<img src=x onerror=alert(6)>', 0, [
            para('xss-image', 'xss-image-c0', 'p1', 0, 'body', 'OCR <script>alert(7)</script>'),
          ]),
        ],
      },
      figures: {},
      collections: [
        { id: 'xss-col', name: '<script>alert("collection")</script>', createdAt: 1, updatedAt: 1 },
      ],
      selectedCollectionIds: ['xss-col'],
      options: {
        siteTitle: '"><script>alert("site")</script>',
        description: '</title><script>alert("site-desc")</script>',
      },
    };
    return buildStaticSite(input);
  }

  it('escapes payloads everywhere, emits no inline or event-handler code, and keeps strict CSP', () => {
    const site = payloadSite();
    const pages = htmlFiles(site);
    expect(pages.length).toBeGreaterThan(5);
    for (const [path, html] of pages) {
      expect(html, path).toContain(
        `<meta http-equiv="Content-Security-Policy" content="${SITE_CSP}">`,
      );
      const parsed = new JSDOM(html);
      const doc = parsed.window.document;
      // No inline scripts or inline styles/stylesheets.
      const scripts = [...doc.querySelectorAll('script')];
      for (const script of scripts) {
        const src = script.getAttribute('src') ?? '';
        expect(src, path).toMatch(/^(\.\.\/)?assets\/(site|search-index)\.js$/);
        expect(script.textContent ?? '', path).toBe('');
      }
      expect(doc.querySelectorAll('style')).toHaveLength(0);
      for (const element of [...doc.querySelectorAll('*')]) {
        expect(element.hasAttribute('style'), `${path}: ${element.tagName}`).toBe(false);
        for (const attribute of [...element.attributes]) {
          expect(attribute.name, `${path}: ${element.tagName}`).not.toMatch(/^on/i);
        }
      }
      for (const link of [...doc.querySelectorAll('link[href]')]) {
        expect(link.getAttribute('href') ?? '', path).toMatch(
          /^((\.\.\/)?assets\/(site\.css|favicon\.svg))$/,
        );
      }
      // No remote or unsafe resource fetches or link schemes.
      for (const element of [...doc.querySelectorAll('[src], [href]')]) {
        const value = element.getAttribute('src') ?? element.getAttribute('href') ?? '';
        expect(value, `${path}: ${value}`).not.toMatch(/^\s*(javascript|data|vbscript|file):/i);
        expect(value, `${path}: ${value}`).not.toMatch(/^\/\//);
        if (/^\s*https?:/i.test(value)) {
          expect(element.tagName, path).toBe('A');
          expect(value, path).toBe('https://ok.test/x');
        }
      }
      expect(html, path).toContain('&lt;script&gt;');
      expect(html, path).not.toContain('<script>alert');
      expect(html, path).not.toContain('<img src=x');
      expect(html, path).not.toContain('<svg/onload');
    }
    const noteHtml = textOf(site, 'pages/' + site.manifest.pages.find((page) =>
      page.title.includes('alert("title")'),
    )!.path.split('/').pop()!);
    expect(noteHtml).toContain('href="https://ok.test/x" rel="noopener noreferrer"');
    expect(noteHtml).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(noteHtml).not.toContain('href="javascript:');
    expect(noteHtml).not.toContain('href="data:');
    expect(noteHtml).not.toContain('href="//evil.test');
    // Even a malicious wikilink label cannot inject an image/event handler.
    expect(noteHtml).not.toMatch(/<img[^>]*onerror/i);

    const css = textOf(site, 'assets/site.css');
    expect(css).not.toMatch(/url\s*\(\s*['"]?https?:/i);
    expect(css).not.toContain('@import');
    const js = textOf(site, 'assets/site.js');
    expect(js).not.toMatch(/\b(fetch|XMLHttpRequest|importScripts|WebSocket)\b/);
    expect(js).not.toMatch(/https?:\/\//);
  });

  it('escapes the embedded search index and round-trips payloads without script breakout', () => {
    const site = payloadSite();
    const indexScript = textOf(site, 'assets/search-index.js');
    expect(indexScript).not.toContain('</script>');
    expect(indexScript).not.toContain('\u2028');
    expect(indexScript).not.toContain('\u2029');
    expect(indexScript).toContain('\\u003c');
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      runScripts: 'outside-only',
    });
    let executed = false;
    dom.window.alert = () => {
      executed = true;
    };
    dom.window.eval(indexScript);
    const index = (dom.window as unknown as { GOOSH_SITE_INDEX: { entries: Array<{ t: string; c: Array<{ t: string }> }> } })
      .GOOSH_SITE_INDEX;
    expect(index.entries.length).toBe(3);
    expect(index.entries.some((entry) => entry.t === payloadTitle)).toBe(true);
    expect(index.entries.some((entry) => entry.t === 'Beta')).toBe(true);
    expect(executed).toBe(false);
  });
});

describe('embedded search index and client search JavaScript', () => {
  it('writes anchors, headings, tags and urls into the search index', () => {
    const site = buildStaticSite(baseInput());
    const indexScript = textOf(site, 'assets/search-index.js');
    expect(indexScript).toContain('GOOSH_SITE_INDEX');
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      runScripts: 'outside-only',
    });
    dom.window.eval(indexScript);
    const index = (dom.window as unknown as {
      GOOSH_SITE_INDEX: {
        entries: Array<{
          u: string;
          t: string;
          g: string[];
          c: Array<{ a: string; h: string; t: string }>;
        }>;
      };
    }).GOOSH_SITE_INDEX;
    const alpha = index.entries.find((entry) => entry.t === 'Alpha Note');
    expect(alpha).toBeTruthy();
    expect(alpha?.u).toBe('pages/alpha-note.html');
    expect(alpha?.g).toContain('research');
    expect(alpha?.g).toContain('inline-tag');
    expect(alpha?.c.some((chunk) => chunk.h === 'Ideas')).toBe(true);
    expect(
      alpha?.c.some(
        (chunk) =>
          chunk.t.includes('Reading room habits') && /^(h-|p-)/.test(chunk.a),
      ),
    ).toBe(true);
    expect(alpha?.c.map((chunk) => chunk.t).join(' ')).toContain('field guide');
  });

  it('searches offline with case/diacritic folding, prefix, phrase, AND, snippets and keyboard navigation', () => {
    const site = buildStaticSite(baseInput());
    const searchHtml = textOf(site, 'search.html');
    const indexScript = textOf(site, 'assets/search-index.js');
    const siteScript = textOf(site, 'assets/site.js');
    const dom = evaluateSiteScripts(indexScript, siteScript, searchHtml);
    const { document, KeyboardEvent, Event } = dom.window;
    const input = document.querySelector<HTMLInputElement>('[data-site-search-input]');
    const status = document.querySelector<HTMLElement>('[data-site-search-status]');
    const results = document.querySelector<HTMLElement>('[data-site-search-results]');
    expect(input).toBeTruthy();
    expect(status).toBeTruthy();
    expect(results).toBeTruthy();

    // Idle state.
    expect(status?.textContent).toContain('Type a word or phrase');

    const typeQuery = (query: string) => {
      input!.value = query;
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const api = (dom.window as unknown as {
      GooshSiteSearch: {
        fold: (value: string) => string;
        search: (query: string, limit?: number) => {
          idle: boolean;
          total: number;
          results: Array<{
            url: string;
            title: string;
            titleParts: Array<{ t: string; m: boolean }>;
            snippetParts: Array<{ t: string; m: boolean }>;
          }>;
        };
      };
    }).GooshSiteSearch;
    expect(api.fold('CAFÉ')).toBe('cafe');

    // Case + diacritic folding.
    typeQuery('CAFE');
    expect(status?.textContent).toContain('1 result');
    expect(results?.textContent).toContain('Alpha Note');
    // Highlight preserves source casing/diacritics inside <mark> DOM nodes.
    const highlighted = results?.querySelector('mark')?.textContent ?? '';
    expect(api.fold(highlighted)).toBe('cafe');
    expect(highlighted.toLowerCase()).toBe('café');

    // Prefix match.
    typeQuery('read');
    expect(status?.textContent).toMatch(/[1-9]\d* result/);
    expect(results?.textContent).toContain('Alpha Note');

    // Phrase match (exact words in order).
    typeQuery('"reading room"');
    expect(status?.textContent).toMatch(/[1-9]\d* result/);
    expect(results?.textContent).toContain('Alpha Note');

    // AND across terms.
    typeQuery('field guide');
    expect(results?.textContent).toContain('Alpha Note');
    expect(results?.textContent).not.toContain('Field PDF');
    typeQuery('field guide png');
    expect(status?.textContent).toContain('No results');

    // No results state.
    typeQuery('zzzznotfound');
    expect(status?.textContent).toContain('No results for');
    expect(results?.textContent).toContain('Try fewer words');

    // Result links include stable anchors and keyboard navigation works.
    typeQuery('reading room');
    const links = results!.querySelectorAll<HTMLAnchorElement>('.search-result-title');
    expect(links.length).toBeGreaterThan(0);
    expect(links[0].getAttribute('href')).toMatch(/^pages\/.+\.html#/);
    input!.focus();
    input!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    expect(document.activeElement).toBe(links[0]);
    links[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    expect(document.activeElement).toBe(links[1] ?? links[0]);
    (links[1] ?? links[0]).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
    );
    if (links.length > 1) {
      expect(document.activeElement).toBe(links[0]);
      links[0].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
      );
    }
    expect(document.activeElement).toBe(input);

    // Query parameter initializes input and results.
    const domWithQuery = evaluateSiteScripts(
      indexScript,
      siteScript,
      searchHtml,
      'https://site.test/search.html?q=linked',
    );
    const input2 = domWithQuery.window.document.querySelector<HTMLInputElement>(
      '[data-site-search-input]',
    );
    expect(input2?.value).toBe('linked');
    expect(
      domWithQuery.window.document.querySelector('[data-site-search-status]')?.textContent,
    ).toContain('1 result');
    expect(
      domWithQuery.window.document.querySelector('[data-site-search-results]')?.textContent,
    ).toContain('Beta Note');
  });

  it('leaves a static all-pages fallback in search.html for JavaScript-disabled navigation', () => {
    const site = buildStaticSite(baseInput());
    const search = textOf(site, 'search.html');
    expect(search).toContain('<noscript>');
    expect(search).toContain('href="pages/alpha-note.html"');
    expect(search).toContain('href="pages/field-pdf.html"');
    expect(search).toContain('name="q"');
  });
});

describe('sandboxed preview session', () => {
  it('rewrites assets to data URLs and keeps page links relative for the helper router', () => {
    const site = buildStaticSite(baseInput());
    const preview = createStaticSitePreview(site);
    expect(preview.paths()).toContain('index.html');
    expect(preview.paths()).toContain('pages/alpha-note.html');
    expect(preview.paths()).toContain('search.html');
    expect(resolvePreviewPath('search.html', 'pages/alpha-note.html')).toBe('pages/alpha-note.html');
    expect(resolvePreviewPath('pages/alpha-note.html', '../index.html')).toBe('index.html');
    expect(resolvePreviewPath('pages/alpha-note.html', 'beta-note.html')).toBe('pages/beta-note.html');

    const home = preview.pageFor('index.html');
    expect(home).toContain('name="goosh-preview-page" content="index.html"');
    expect(home).toContain(PREVIEW_CSP);
    expect(home).not.toContain(`content="${SITE_CSP}"`);
    expect(home).toContain('href="data:text/css;charset=utf-8;base64,');
    expect(home).toContain('src="data:text/javascript;charset=utf-8;base64,');
    expect(home).not.toContain('href="assets/site.css"');
    expect(home).toContain('href="pages/alpha-note.html"');
    expect(home).not.toContain('Secret Note');

    const alpha = preview.pageFor('pages/alpha-note.html');
    expect(alpha).toContain('name="goosh-preview-page" content="pages/alpha-note.html"');
    expect(alpha).toContain('href="beta-note.html"');
    const pdf = preview.pageFor('pages/field-pdf.html');
    expect(pdf).toContain('src="data:image/png;base64,');
    expect(pdf).not.toContain('src="../assets/media/');

    const search = preview.pageFor('search.html');
    expect(search).toContain('script-src');
    expect(search).not.toContain('src="assets/site.js"');
    expect(search).toContain('src="data:text/javascript;charset=utf-8;base64,');

    preview.dispose();
    expect(preview.pageFor('index.html')).toContain('Page not found');
    expect(() => createStaticSitePreview(site)).not.toThrow();
  });
});

describe('ZIP packaging and desktop payloads', () => {
  it('exports a valid deterministic ZIP with index.html at the root and no private entries', async () => {
    const site = buildStaticSite(baseInput());
    const zipBytes = await exportStaticZip(site);
    expect(zipBytes).toBeInstanceOf(Uint8Array);
    const zip = await JSZip.loadAsync(zipBytes);
    const names = Object.keys(zip.files).sort();
    expect(names).toContain('index.html');
    expect(names).toContain('search.html');
    expect(names).toContain('404.html');
    expect(names).toContain('pages/alpha-note.html');
    expect(names).toContain('assets/site.css');
    expect(names).toContain('assets/site.js');
    expect(names).toContain('assets/search-index.js');
    expect(names.some((name) => name.startsWith('assets/media/'))).toBe(true);
    expect(names.every((name) => !name.startsWith('/') && !name.includes('..'))).toBe(true);
    expect(names.filter((name) => name.endsWith('/'))).toHaveLength(0);
    expect(names).toEqual([...site.files.keys()].sort());
    const indexText = await zip.file('index.html')?.async('string');
    expect(indexText).toBe(textOf(site, 'index.html'));
    const mediaName = names.find((name) => name.startsWith('assets/media/'))!;
    const mediaBytes = await zip.file(mediaName)?.async('uint8array');
    expect(Buffer.from(mediaBytes ?? []).equals(Buffer.from(site.files.get(mediaName)!))).toBe(true);
    const allZipText = (await Promise.all(names.map((name) => zip.file(name)?.async('string')))).join('\n');
    expect(allZipText).not.toContain('Secret Note');
    expect(allZipText).not.toContain('TOP SECRET');

    const again = await exportStaticZip(buildStaticSite(baseInput()));
    expect(Buffer.from(again).equals(Buffer.from(zipBytes))).toBe(true);
  });

  it('serializes text as UTF-8 and raster images as base64 for folder export', () => {
    const site = buildStaticSite(baseInput());
    const payloads = toPublishFilePayloads(site);
    expect(payloads.map((entry) => entry.path)).toEqual([...site.files.keys()]);
    const index = payloads.find((entry) => entry.path === 'index.html');
    expect(index?.encoding).toBe('utf8');
    expect(index?.data).toContain('<!doctype html>');
    const media = payloads.find((entry) => entry.path.startsWith('assets/media/'));
    expect(media?.encoding).toBe('base64');
    expect(media?.data.length).toBeGreaterThan(10);
    expect(() =>
      toPublishFilePayloads({
        ...site,
        files: new Map([['../evil.html', new Uint8Array([1])]]),
      }),
    ).toThrowError(/unsafe path/i);
  });

});
