// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document, NoteSourceRef, StoredChapter } from '../types';
import { useAppStore } from '../state/store';
import {
  getChapters,
  getDocument,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import { deriveNoteChapters } from '../lib/notes';
import {
  clearKnowledgeForTests,
  updateDocumentKnowledge,
} from '../lib/knowledge';
import { resetSearchIndexForTests } from '../lib/search/api';
import { NotePage } from '../pages/NotePage';
import { SearchPage } from '../pages/SearchPage';
import { TextDocumentReader } from '../components/TextDocumentReader';

vi.mock('../components/NoteMarkdownEditor', async () => {
  const React = await import('react');
  const MockEditor = ({
    value,
    onChange,
    label,
  }: {
    value: string;
    onChange: (value: string) => void;
    label: string;
  }) =>
    React.createElement('textarea', {
      'aria-label': label,
      value,
      onChange: (event: { target: { value: string } }) =>
        onChange(event.target.value),
    });
  return { default: MockEditor, NoteMarkdownEditor: MockEditor };
});

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function LocationProbe() {
  const location = useLocation();
  return createElement(
    'div',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  );
}

function makeDocument(
  id: string,
  overrides: Partial<Document> = {},
): Document {
  return {
    id,
    format: 'markdown',
    title: `Note ${id}`,
    author: '',
    fileName: `${id}.md`,
    contentHash: '',
    pageCount: 0,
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
    hasLocalPdf: false,
    content: '',
    ...overrides,
  };
}

async function seedNote(
  id: string,
  title: string,
  content: string,
  overrides: Partial<Document> = {},
): Promise<Document> {
  const document = makeDocument(id, { title, content, ...overrides });
  await putDocumentDetails(
    document,
    deriveNoteChapters(document.id, content, title),
    [],
  );
  await updateDocumentKnowledge(document.id);
  return document;
}

async function wait(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms));
  });
}

async function waitFor<T>(
  check: () => T | null | undefined | false,
  timeout = 1800,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - start > timeout) {
      throw new Error('Timed out waiting for UI state');
    }
    await wait(15);
  }
}

function setDocuments(documents: Document[]) {
  useAppStore.setState({
    documents,
    details: null,
    toasts: [],
    settings: { ...useAppStore.getState().settings },
  });
}

describe('knowledge UI: notes, previews, backlinks and reader links', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mount = async (entries: string[], routes: ReactNode) => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    await act(async () => {
      mounted.render(
        createElement(MemoryRouter, { initialEntries: entries }, routes),
      );
      await Promise.resolve();
    });
    return container;
  };

  beforeEach(async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })),
    });
    Object.defineProperty(window, 'requestAnimationFrame', {
      configurable: true,
      writable: true,
      value: (callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      },
    });
    Object.defineProperty(window, 'cancelAnimationFrame', {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.removeAttribute('open');
      },
    });
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
    await clearKnowledgeForTests();
    await resetGooshDb();
    resetSearchIndexForTests();
    useAppStore.setState({
      documents: [],
      details: null,
      toasts: [],
      settings: { ...useAppStore.getState().settings },
      libraryPrefs: { ...useAppStore.getState().libraryPrefs },
    });
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
  });

  it('renders resolved, ambiguous and unresolved wikilinks and creates notes on demand', async () => {
    const target = await seedNote(
      'note-b',
      'Target Note',
      '# Target Note\n\n## Details\n\nBody text. ^block-b',
    );
    const duplicate = await seedNote(
      'note-dup',
      'Duplicate',
      '# Duplicate\n\nFirst duplicate.',
      { createdAt: 500 },
    );
    const duplicate2 = await seedNote(
      'note-dup-2',
      'Duplicate',
      '# Duplicate\n\nSecond duplicate.',
      { createdAt: 600 },
    );
    const source = await seedNote(
      'note-a',
      'Source Note',
      '# Source Note\n\nSee [[Target Note|Resolved Label]] and [[Target Note#^block-b]].\n\n[[Duplicate]] and [[Brand New Page]].',
    );
    setDocuments([source, target, duplicate, duplicate2]);
    await mount(
      ['/note/note-a'],
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/note/:documentId',
          element: createElement(NotePage),
        }),
      ),
    );
    const previewButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Preview',
    );
    await act(async () => {
      previewButton!.click();
    });
    await waitFor(() => container.querySelector('.md-wikilink'));
    const resolved = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a.md-wikilink'),
    ).find((link) => link.textContent?.includes('Resolved Label'));
    expect(resolved).toBeTruthy();
    expect(resolved?.getAttribute('href')).toBe('/note/note-b');
    expect(resolved?.getAttribute('data-wikilink-status')).toBe('resolved');

    const anchored = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a.md-wikilink'),
    ).find((link) => link.textContent?.includes('Target Note#^block-b'));
    expect(anchored?.getAttribute('href')).toBe('/note/note-b?block=block-b');

    const ambiguous = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a.md-wikilink'),
    ).find((link) => link.textContent?.includes('Duplicate'));
    expect(ambiguous?.getAttribute('data-wikilink-status')).toBe('ambiguous');
    expect(ambiguous?.getAttribute('data-wikilink-ambiguous')).toBe('true');
    expect(ambiguous?.textContent).toContain('ambiguous');

    const unresolved = container.querySelector('.md-wikilink-unresolved');
    expect(unresolved?.textContent).toContain('Brand New Page');
    const createButton = unresolved?.querySelector<HTMLButtonElement>(
      'button.md-wikilink-create',
    );
    expect(createButton?.getAttribute('aria-label')).toBe('Create note Brand New Page');
    await act(async () => {
      createButton!.click();
      await wait(40);
    });
    const created = await waitFor(() =>
      useAppStore
        .getState()
        .documents.find((document) => document.title === 'Brand New Page'),
    );
    expect(created.format).toBe('markdown');
    // The unresolved link in the original note is preserved with its label.
    const original = await getDocument('note-a');
    expect(original?.content).toContain('[[Brand New Page]]');
    await waitFor(() =>
      container.querySelector<HTMLInputElement>('#note-title')?.value ===
      'Brand New Page',
    );
  });

  it('focuses block and heading anchors or reports missing anchors', async () => {
    const target = await seedNote(
      'note-b',
      'Target Note',
      '# Target Note\n\n## Details\n\nBody text. ^block-b',
    );
    setDocuments([target]);
    await mount(
      ['/note/note-b?block=block-b'],
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/note/:documentId',
          element: createElement(NotePage),
        }),
      ),
    );
    const focused = await waitFor(() =>
      container.querySelector<HTMLElement>('.md-anchor-target'),
    );
    expect(focused.getAttribute('data-block-id')).toBe('block-b');

    act(() => root?.unmount());
    root = null;
    container.remove();
    await mount(
      ['/note/note-b?heading=Details'],
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/note/:documentId',
          element: createElement(NotePage),
        }),
      ),
    );
    const heading = await waitFor(() =>
      container.querySelector<HTMLElement>('.md-anchor-target'),
    );
    expect(heading.tagName).toBe('H2');
    expect(heading.textContent).toBe('Details');

    act(() => root?.unmount());
    root = null;
    container.remove();
    await mount(
      ['/note/note-b?block=missing-block'],
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/note/:documentId',
          element: createElement(NotePage),
        }),
      ),
    );
    await waitFor(() =>
      container.textContent?.includes('Block “missing-block” wasn’t found'),
    );
  });

  it('shows backlinks, groups snippets and links unlinked mentions', async () => {
    const target = await seedNote(
      'note-target',
      'Research Note',
      '# Research Note\n\nTarget body.',
    );
    const linker = await seedNote(
      'note-linker',
      'Linking Note',
      '# Linking Note\n\nA sentence that links [[Research Note]].',
    );
    const mentioner = await seedNote(
      'note-mention',
      'Mention Note',
      '# Mention Note\n\nThis mentions Research Note without a link.',
    );
    setDocuments([target, linker, mentioner, ...useAppStore.getState().documents]);
    await mount(
      ['/note/note-target'],
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/note/:documentId',
          element: createElement(NotePage),
        }),
      ),
    );
    const panel = await waitFor(() =>
      container.querySelector('.backlinks-panel'),
    );
    await waitFor(() => panel.textContent?.includes('Linking Note'));
    expect(panel.textContent).toContain('Linked from notes');
    expect(panel.textContent).toContain('Research Note');
    const snippetLink = panel.querySelector<HTMLAnchorElement>(
      '.backlink-snippet-link',
    );
    expect(snippetLink?.getAttribute('href')).toContain('/note/note-linker');
    expect(snippetLink?.querySelector('mark')?.textContent).toBe('Research Note');

    await waitFor(() => panel.textContent?.includes('Unlinked mentions'));
    expect(panel.textContent).toContain('Mention Note');
    const linkButton = Array.from(panel.querySelectorAll('button')).find(
      (button) =>
        button.getAttribute('aria-label') ===
        'Link mention of Research Note in Mention Note',
    );
    expect(linkButton).toBeTruthy();
    await act(async () => {
      linkButton!.click();
      await wait(60);
    });
    await waitFor(() =>
      useAppStore
        .getState()
        .documents.find((document) => document.id === 'note-mention')
        ?.content?.includes('[[Research Note]]'),
    );
    const updatedMention = await getDocument('note-mention');
    expect(updatedMention?.content).toContain(
      'This mentions [[Research Note]] without a link.',
    );
    await waitFor(() =>
      panel.textContent?.includes('Linked from notes') &&
      panel.textContent?.includes('Mention Note'),
    );
    expect(useAppStore.getState().documents.some((doc) => doc.id === 'note-mention')).toBe(
      true,
    );
  });

  it('shows inline tags in the note UI and inline tag options in search filters', async () => {
    const note = await seedNote(
      'note-tag',
      'Tagged Note',
      '# Tagged Note\n\nBody with #inline-tag and #café.',
    );
    setDocuments([note]);
    await mount(
      ['/note/note-tag'],
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/note/:documentId',
          element: createElement(NotePage),
        }),
      ),
    );
    const chips = Array.from(
      container.querySelectorAll('.note-inline-tag'),
    ).map((chip) => chip.textContent);
    expect(chips).toEqual(['#inline-tag', '#café']);

    act(() => root?.unmount());
    root = null;
    container.remove();
    await mount(
      ['/search'],
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/search',
          element: createElement(SearchPage),
        }),
      ),
    );
    const options = Array.from(
      container.querySelectorAll<HTMLOptionElement>('.search-filters option'),
    ).map((option) => option.value);
    expect(options).toContain('inline-tag');
    expect(options).toContain('café');
    await wait(30);
  });

  it('opens linked notes from the text reader and navigates to the quoting note', async () => {
    const readerDocument = makeDocument('doc-text', {
      format: 'text',
      title: 'Reader Text Guide',
      fileName: 'reader.txt',
      hasLocalPdf: true,
      sizeBytes: 500,
    });
    const chapters: StoredChapter[] = [
      {
        id: 'c1',
        documentId: 'doc-text',
        title: 'Chapter One',
        orderIndex: 0,
        startPage: 0,
        paragraphs: [
          {
            id: 'p1',
            documentId: 'doc-text',
            chapterId: 'c1',
            orderIndex: 0,
            kind: 'body',
            text: 'The harbor wakes slowly before dawn.',
            sourcePage: 0,
            blockId: 'b1',
          },
        ],
      },
    ];
    await putDocumentDetails(readerDocument, chapters, []);
    const sourceRef: NoteSourceRef = {
      documentId: 'doc-text',
      chapterId: 'c1',
      paragraphId: 'p1',
      start: 0,
      end: 14,
      page: 2,
    };
    const note = makeDocument('note-quote', {
      title: 'Reader Quote Note',
      content: '# Reader Quote Note\n\n> The harbor wakes slowly before dawn.\n\n— *Reader Text Guide*',
      sourceRefs: [sourceRef],
    });
    await putDocumentDetails(
      note,
      deriveNoteChapters(note.id, note.content ?? '', note.title),
      [],
    );
    await updateDocumentKnowledge(note.id);
    useAppStore.setState({
      documents: [readerDocument, note],
      details: {
        documentId: 'doc-text',
        chapters,
        figures: [],
        readingPosition: null,
        listeningPosition: null,
        bookmarks: [],
        highlights: [],
      },
      toasts: [],
      settings: { ...useAppStore.getState().settings },
    });
    await mount(
      ['/reader/doc-text'],
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/reader/:documentId',
          element: createElement(TextDocumentReader, { book: readerDocument }),
        }),
        createElement(Route, {
          path: '/note/:documentId',
          element: createElement(LocationProbe),
        }),
      ),
    );
    const linkedNotesButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Linked notes"]',
    );
    expect(linkedNotesButton).toBeTruthy();
    expect(linkedNotesButton?.getAttribute('aria-haspopup')).toBe('dialog');
    await act(async () => {
      linkedNotesButton!.click();
    });
    await waitFor(() =>
      document.body.textContent?.includes('Reader Quote Note'),
    );
    const dialog = document.body.querySelector<HTMLDialogElement>('dialog[open]');
    expect(dialog).toBeTruthy();
    expect(dialog?.textContent).toContain('This passage');
    const openNote = Array.from(
      dialog?.querySelectorAll<HTMLAnchorElement>('a') ?? [],
    ).find((link) => link.textContent?.includes('Open note'));
    expect(openNote?.getAttribute('href')).toBe('/note/note-quote');
    await act(async () => {
      openNote!.click();
      await wait(20);
    });
    await waitFor(() =>
      container.querySelector('[data-testid="location"]')?.textContent ===
      '/note/note-quote',
    );
  });

  it('keeps chapter titles stable when a note has empty heading sections', async () => {
    const note = makeDocument('note-headings', {
      title: 'Headings Only',
      content: '# Headings Only\n\n## Empty One\n\n## Empty Two\n\nBody.',
    });
    await putDocumentDetails(
      note,
      deriveNoteChapters(note.id, note.content ?? '', note.title),
      [],
    );
    const chapters = await getChapters('note-headings');
    expect(chapters.map((chapter) => chapter.title)).toEqual([
      'Headings Only',
      'Empty One',
      'Empty Two',
    ]);
  });
});
