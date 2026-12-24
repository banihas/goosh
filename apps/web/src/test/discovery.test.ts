import { describe, expect, it } from 'vitest';
import { filterPaletteCommands, type PaletteCommand } from '../lib/commandPalette';
import { searchParagraphs, searchSnippet } from '../lib/bookSearch';
import {
  buildOcrDocument,
  endsSentence,
  ocrTextToParagraphs,
  OCR_COPY,
  MAX_OCR_PAGES,
} from '../lib/ocr';
import {
  buildAnnotationExportData,
  buildAnnotationJson,
  buildAnnotationMarkdown,
  annotationExportFileName,
  escapeHtmlText,
  escapeMarkdownInline,
} from '../lib/annotations';
import type {
  Document,
  DocumentDetails,
  Paragraph,
} from '../types';

function command(
  id: string,
  group: string,
  label: string,
  extra: Partial<PaletteCommand> = {},
): PaletteCommand {
  return { id, group, label, keywords: [], onRun: () => undefined, ...extra };
}

describe('command palette filtering', () => {
  const commands = [
    command('go-home', 'Go to', 'Go to Home', { keywords: ['navigate', 'start'] }),
    command('reader-search', 'Reader', 'Search in this book', {
      keywords: ['find text'],
      shortcut: '/',
    }),
    command('book-1', 'Documents', 'Open Deep Work', { subtitle: 'Cal Newport' }),
    command('library-queue', 'Library', 'Open reading queue', {
      subtitle: 'Up next',
      keywords: ['queue', 'reorder'],
    }),
    command('help-shortcuts', 'Help', 'Keyboard shortcuts', {
      keywords: ['keys', 'help'],
    }),
  ];

  it('returns all commands in group order for empty queries', () => {
    expect(filterPaletteCommands(commands, '   ').map((c) => c.id)).toEqual([
      'go-home',
      'reader-search',
      'book-1',
      'library-queue',
      'help-shortcuts',
    ]);
  });

  it('requires every token to match across label, subtitle, group, shortcut and keywords', () => {
    expect(filterPaletteCommands(commands, 'deep cal').map((c) => c.id)).toEqual([
      'book-1',
    ]);
    expect(filterPaletteCommands(commands, 'find /').map((c) => c.id)).toEqual([
      'reader-search',
    ]);
    expect(filterPaletteCommands(commands, 'help keys').map((c) => c.id)).toEqual([
      'help-shortcuts',
    ]);
    expect(filterPaletteCommands(commands, 'queue reorder').map((c) => c.id)).toEqual([
      'library-queue',
    ]);
    expect(filterPaletteCommands(commands, 'nothing matches')).toEqual([]);
  });
});

describe('in-book search', () => {
  const paragraphs: Paragraph[] = [
    {
      id: 'p1',
      documentId: 'b1',
      chapterId: 'c1',
      orderIndex: 0,
      kind: 'body',
      text: 'The quay was quiet. A second quay appeared later.',
      sourcePage: 1,
    },
    {
      id: 'p2',
      documentId: 'b1',
      chapterId: 'c1',
      orderIndex: 1,
      kind: 'pagePlaceholder',
      text: 'Page 2 quay',
      sourcePage: 2,
    },
    {
      id: 'p3',
      documentId: 'b1',
      chapterId: 'c2',
      orderIndex: 2,
      kind: 'body',
      text: 'Another quay in chapter two.',
      sourcePage: 3,
    },
  ];
  const titles = new Map([
    ['c1', 'One'],
    ['c2', 'Two'],
  ]);

  it('finds non-overlapping case-insensitive matches and skips placeholders', () => {
    const result = searchParagraphs({
      paragraphs,
      query: '  QUAY ',
      chapterTitles: titles,
    });
    expect(result.totalCount).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.matches.map((match) => match.paragraphId)).toEqual(['p1', 'p1', 'p3']);
    expect(result.matches[0]).toMatchObject({
      chapterTitle: 'One',
      startOffset: 4,
      endOffset: 8,
    });
    expect(result.matches[0].snippet).toContain('quay');
  });

  it('truncates matches at the limit while reporting totalCount', () => {
    const result = searchParagraphs({
      paragraphs,
      query: 'quay',
      chapterTitles: titles,
      limit: 2,
    });
    expect(result.matches).toHaveLength(2);
    expect(result.totalCount).toBe(3);
    expect(result.truncated).toBe(true);
  });

  it('builds collapsed snippets with ellipses at boundaries', () => {
    const text = `${'a'.repeat(50)}   hello world   ${'b'.repeat(90)}`;
    const snippet = searchSnippet(text, 53, 58);
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect(snippet).toContain('hello');
  });
});

describe('OCR text helpers', () => {
  it('recognizes sentence endings through closing punctuation', () => {
    expect(endsSentence('Done.')).toBe(true);
    expect(endsSentence('Done."')).toBe(true);
    expect(endsSentence('Done!')).toBe(true);
    expect(endsSentence('Done')).toBe(false);
  });

  it('joins hyphenated line breaks and splits headings and paragraphs', () => {
    const paragraphs = ocrTextToParagraphs(
      'CHAPTER ONE\n\nThis is a long sen-\ntence that ends here. Next sentence!\nALL CAPS HEADING\nBody continues\n\n\tNew   paragraph',
    );
    expect(paragraphs).toEqual([
      'CHAPTER ONE',
      'This is a long sentence that ends here. Next sentence!',
      'ALL CAPS HEADING',
      'Body continues',
      'New paragraph',
    ]);
  });

  it('builds chapters, headings, placeholders and a TOC from page texts', () => {
    const file = new File([new Uint8Array([37, 80, 68, 70])], 'scan.pdf', {
      type: 'application/pdf',
    });
    const result = buildOcrDocument({
      file,
      contentHash: 'abcdef0123456789abcdef',
      pageTexts: ['THE BEGINNING\nThis is the first page of the scan.', null, 'Page three text.'],
      title: '',
      author: '',
      coverDataUrl: 'data:image/jpeg;base64,AAAA',
      sizeBytes: 1000,
    });
    expect(result.book.title).toBe('scan');
    expect(result.book.pageCount).toBe(3);
    expect(result.book.coverDataUrl).toBe('data:image/jpeg;base64,AAAA');
    expect(result.chapters).toHaveLength(3);
    expect(result.chapters[0].title).toBe('THE BEGINNING');
    expect(result.chapters[0].paragraphs[0].kind).toBe('heading');
    expect(result.chapters[1].paragraphs[0].kind).toBe('pagePlaceholder');
    expect(result.chapters[2].paragraphs[0].text).toBe('Page 3');
    expect(result.book.toc).toHaveLength(2);
    expect(result.book.toc[0].title).toBe('THE BEGINNING');
    expect(result.book.toc[1].title).toBe('Page 3');
    expect(MAX_OCR_PAGES).toBe(120);
    expect(OCR_COPY.pageLimit(130)).toContain('limited to the first 120 pages');
  });
});

describe('annotation export', () => {
  const book: Document = {
    id: 'b1',
    format: 'pdf',
    title: 'My Document',
    author: 'Ada Reader',
    fileName: 'my-book.pdf',
    contentHash: 'hash',
    pageCount: 4,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: 2,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 50,
    progressChapterTitle: 'Chapter 1',
    sample: false,
  };
  const details: DocumentDetails = {
    documentId: 'b1',
    chapters: [
      {
        id: 'c1',
        documentId: 'b1',
        title: 'Chapter 1',
        orderIndex: 0,
        startPage: 1,
        paragraphs: [
          {
            id: 'p1',
            documentId: 'b1',
            chapterId: 'c1',
            orderIndex: 0,
            kind: 'body',
            text: 'A highlighted sentence with a note.',
            sourcePage: 1,
          },
        ],
      },
    ],
    figures: [],
    readingPosition: {
      id: 'b1:reading',
      documentId: 'b1',
      kind: 'reading',
      chapterId: 'c1',
      paragraphId: 'p1',
      pageIndex: 0,
      percent: 50,
      finished: false,
      updatedAt: 5,
    },
    listeningPosition: null,
    bookmarks: [
      {
        id: 'bm1',
        documentId: 'b1',
        chapterId: 'c1',
        paragraphId: 'p1',
        label: 'Saved here',
        chapterTitle: 'Chapter 1',
        createdAt: Date.UTC(2026, 0, 3),
      },
    ],
    highlights: [
      {
        id: 'hl1',
        documentId: 'b1',
        chapterId: 'c1',
        paragraphId: 'p1',
        start: 0,
        end: 12,
        text: 'A highlighted',
        color: 'amber',
        note: 'Remember this *clause*',
        createdAt: Date.UTC(2026, 0, 2),
        updatedAt: Date.UTC(2026, 0, 4),
      },
    ],
  };

  it('serializes Markdown and JSON with highlights, notes, bookmarks and positions', () => {
    const data = buildAnnotationExportData(book, details, Date.UTC(2026, 0, 5));
    const markdown = buildAnnotationMarkdown(data);
    expect(markdown).toContain('# My Document');
    expect(markdown).toContain('_By Ada Reader_');
    expect(markdown).toContain('## Highlights');
    expect(markdown).toContain('> A highlighted');
    expect(markdown).toContain('## Notes');
    expect(markdown).toContain('Remember this \\*clause\\*');
    expect(markdown).toContain('## Bookmarks');
    expect(markdown).toContain('**Chapter 1** Saved here');
    expect(markdown).toContain('- Reading: Chapter 1 (50%)');
    const json = JSON.parse(buildAnnotationJson(data)) as Record<string, unknown>;
    expect(json).toMatchObject({
      format: 'goosh.annotations',
      version: 1,
      book: { title: 'My Document', author: 'Ada Reader' },
    });
    expect((json.highlights as unknown[]).length).toBe(1);
    expect((json.notes as Array<Record<string, unknown>>)[0]).toMatchObject({
      text: 'Remember this *clause*',
      context: 'A highlighted sentence with a note.',
    });
    expect((json.bookmarks as unknown[]).length).toBe(1);
  });

  it('builds safe filenames and escapes inline Markdown/HTML', () => {
    expect(annotationExportFileName('My Book: A <Story>!', 'markdown')).toBe(
      'my-book-a-story-annotations.md',
    );
    expect(annotationExportFileName('   ', 'json')).toBe(
      'goosh-annotations-annotations.json',
    );
    expect(escapeMarkdownInline('  a *b*  [link]  ', true)).toBe(
      'a \\*b\\* \\[link\\]',
    );
    expect(escapeHtmlText('<script>"&\'')).toBe(
      '&lt;script&gt;&quot;&amp;&#39;',
    );
  });
});
