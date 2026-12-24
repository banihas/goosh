// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Document, Highlight, StoredChapter } from '../types';
import {
  getChapters,
  getDocument,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import {
  appendExcerptToNoteContent,
  countNoteWords,
  createNoteDocument,
  deriveNoteChapters,
  deriveNoteTitle,
  highlightExcerptMarkdown,
  noteSourceHref,
} from '../lib/notes';
import { useAppStore } from '../state/store';

const PDF_DOCUMENT: Document = {
  id: 'pdf-1',
  format: 'pdf',
  title: 'Source PDF',
  author: 'Ada Reader',
  fileName: 'source.pdf',
  contentHash: 'hash-source',
  pageCount: 4,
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
  hasLocalPdf: true,
};

const PDF_CHAPTERS: StoredChapter[] = [
  {
    id: 'c1',
    documentId: 'pdf-1',
    title: 'Chapter One',
    orderIndex: 0,
    startPage: 3,
    paragraphs: [
      {
        id: 'p1',
        documentId: 'pdf-1',
        chapterId: 'c1',
        orderIndex: 0,
        kind: 'body',
        text: 'Quoted passage continues here.',
        sourcePage: 3,
      },
    ],
  },
];

beforeEach(async () => {
  await resetGooshDb();
  useAppStore.setState({ documents: [], details: null, toasts: [] });
});

describe('note Markdown derivation', () => {
  it('maps headings to chapters and blocks to paragraphs with stable block IDs', () => {
    const markdown = [
      '# Intro',
      '',
      'First paragraph with **bold** text. ^first',
      '',
      '## Details',
      '',
      '> A quoted line',
      '',
      '- item one',
      '- item two',
      '',
      '```ts',
      'const value = 1;',
      '```',
      '',
      'Final body paragraph. ^stable-id',
    ].join('\n');
    const chapters = deriveNoteChapters('note-1', markdown, 'Fallback');
    expect(chapters.map((chapter) => chapter.title)).toEqual(['Intro', 'Details']);
    expect(chapters[0].paragraphs).toHaveLength(1);
    expect(chapters[0].paragraphs[0]).toMatchObject({
      id: 'note-1:first',
      blockId: 'first',
      kind: 'body',
      text: 'First paragraph with **bold** text.',
      sourcePage: 0,
    });
    const details = chapters[1].paragraphs;
    expect(details.map((paragraph) => paragraph.kind)).toEqual([
      'quote',
      'listItem',
      'listItem',
      'code',
      'body',
    ]);
    expect(details[0].text).toBe('A quoted line');
    expect(details[1].text).toBe('item one');
    expect(details[3].text).toContain('const value = 1;');
    expect(details[4]).toMatchObject({
      id: 'note-1:stable-id',
      blockId: 'stable-id',
      text: 'Final body paragraph.',
    });
  });

  it('tracks word count, derived title, and note document defaults', () => {
    expect(countNoteWords('# Title\n\n**Three** words here.')).toBe(4);
    expect(deriveNoteTitle('No heading\n\n# Real Title\n')).toBe('Real Title');
    const note = createNoteDocument({
      title: 'My Note',
      content: '# My Note\n\nBody text.',
      tags: ['research'],
      now: 5000,
    });
    expect(note).toMatchObject({
      format: 'markdown',
      title: 'My Note',
      author: '',
      fileName: 'my-note.md',
      pageCount: 0,
      content: '# My Note\n\nBody text.',
      wordCount: 4,
      tags: ['research'],
      hasLocalPdf: false,
    });
    expect(note.pdfBytes.byteLength).toBe(0);
  });

  it('formats excerpt blockquotes and source links', () => {
    const excerpt = highlightExcerptMarkdown(
      'Source PDF',
      'Quoted passage\nSecond line',
      'Chapter One',
      3,
    );
    expect(excerpt).toBe(
      '> Quoted passage\n> Second line\n\n— *Source PDF · Chapter One · p. 3*',
    );
    expect(appendExcerptToNoteContent('# Notes', excerpt, false)).toBe(
      `# Notes\n\n---\n\n${excerpt}`,
    );
    expect(appendExcerptToNoteContent('', excerpt, true)).toBe(excerpt);
    expect(
      noteSourceHref({
        documentId: 'pdf-1',
        chapterId: 'c1',
        paragraphId: 'p1',
        start: 0,
        end: 14,
      }),
    ).toBe('/reader/pdf-1?chapter=c1&paragraph=p1&start=0&end=14');
  });
});

describe('note store persistence', () => {
  it('creates, autosaves, tags, and persists notes with derived chapters', async () => {
    const store = useAppStore.getState();
    const id = await store.createNote({
      title: 'Research note',
      content: '# Research note\n\nHello world.',
      tags: ['research'],
    });
    let stored = await getDocument(id);
    expect(stored).toMatchObject({
      format: 'markdown',
      title: 'Research note',
      content: '# Research note\n\nHello world.',
      wordCount: 4,
      tags: ['research'],
    });
    expect((await getChapters(id)).map((chapter) => chapter.title)).toEqual([
      'Research note',
    ]);

    await useAppStore.getState().saveNote(id, {
      title: 'Updated note',
      content: '# Updated note\n\nNew body. ^block-1',
      tags: ['research', 'ideas'],
    });
    stored = await getDocument(id);
    expect(stored).toMatchObject({
      title: 'Updated note',
      content: '# Updated note\n\nNew body. ^block-1',
      tags: ['research', 'ideas'],
    });
    const chapters = await getChapters(id);
    expect(chapters[0].title).toBe('Updated note');
    expect(chapters[0].paragraphs[0]).toMatchObject({
      blockId: 'block-1',
      text: 'New body.',
    });
    expect(useAppStore.getState().documents.find((item) => item.id === id)).toMatchObject({
      title: 'Updated note',
      content: '# Updated note\n\nNew body. ^block-1',
    });
  });

  it('sends a highlight to a new note or appends to an existing note with source refs', async () => {
    await putDocumentDetails(PDF_DOCUMENT, PDF_CHAPTERS, []);
    const highlight: Highlight = {
      id: 'hl-1',
      documentId: 'pdf-1',
      chapterId: 'c1',
      paragraphId: 'p1',
      start: 0,
      end: 14,
      text: 'Quoted passage',
      color: 'amber',
      note: '',
      createdAt: 1000,
      updatedAt: 1000,
    };
    const store = useAppStore.getState();
    const noteId = await store.sendHighlightToNote({
      documentId: 'pdf-1',
      highlight,
      targetNoteId: null,
    });
    const note = await getDocument(noteId);
    expect(note).toMatchObject({
      format: 'markdown',
      title: 'Source PDF — notes',
    });
    expect(note?.content).toContain('# Source PDF — notes');
    expect(note?.content).toContain('> Quoted passage');
    expect(note?.content).toContain('— *Source PDF · Chapter One · p. 3*');
    expect(note?.sourceRefs).toEqual([
      {
        documentId: 'pdf-1',
        chapterId: 'c1',
        paragraphId: 'p1',
        start: 0,
        end: 14,
        page: 3,
      },
    ]);
    expect(noteSourceHref(note!.sourceRefs![0])).toBe(
      '/reader/pdf-1?chapter=c1&paragraph=p1&start=0&end=14',
    );
    const derived = await getChapters(noteId);
    expect(derived.flatMap((chapter) => chapter.paragraphs).some((p) => p.kind === 'quote')).toBe(
      true,
    );

    const second = await useAppStore.getState().sendHighlightToNote({
      documentId: 'pdf-1',
      highlight: { ...highlight, text: 'Second quote', start: 15, end: 27 },
      targetNoteId: noteId,
    });
    expect(second).toBe(noteId);
    const appended = await getDocument(noteId);
    expect(appended?.content).toContain('> Quoted passage');
    expect(appended?.content).toContain('> Second quote');
    expect(appended?.sourceRefs).toHaveLength(2);
    expect(appended?.sourceRefs?.[1]).toMatchObject({
      documentId: 'pdf-1',
      paragraphId: 'p1',
      start: 15,
      end: 27,
    });
  });
});
