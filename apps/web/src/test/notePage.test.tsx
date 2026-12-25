// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import type { Document, StoredChapter } from '../types';
import { useAppStore } from '../state/store';
import {
  getDocument,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import { NotePage } from '../pages/NotePage';
import { LibraryPage } from '../pages/LibraryPage';

// Async factory: vi.mock is hoisted, so React must be imported after hoisting.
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

const SOURCE_DOCUMENT: Document = {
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

const NOTE: Document = {
  ...SOURCE_DOCUMENT,
  id: 'note-1',
  format: 'markdown',
  title: 'Research note',
  author: '',
  fileName: 'research-note.md',
  contentHash: '',
  pageCount: 0,
  hasLocalPdf: false,
  content: '# Research note\n\n> Quoted passage here.',
  wordCount: 5,
  tags: ['research'],
  sourceRefs: [
    {
      documentId: 'pdf-1',
      chapterId: 'c1',
      paragraphId: 'p1',
      start: 0,
      end: 14,
      page: 3,
    },
  ],
};

async function wait(ms: number) {
  const { promise, resolve } = Promise.withResolvers<void>();
  window.setTimeout(resolve, ms);
  await promise;
}

async function waitFor<T>(
  check: () => T | null | undefined | false,
  timeout = 2000,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - start > timeout) {
      throw new Error('Timed out waiting for note navigation');
    }
    await act(async () => {
      await wait(10);
    });
  }
}

function setNativeValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('NotePage', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(async () => {
    await resetGooshDb();
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    });
    await putDocumentDetails(SOURCE_DOCUMENT, PDF_CHAPTERS, []);
    await putDocumentDetails(NOTE, [], []);
    useAppStore.setState({
      documents: [NOTE, SOURCE_DOCUMENT],
      details: null,
      toasts: [],
    });
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState({ documents: [], details: null, toasts: [] });
  });

  it('edits, previews, autosaves, tags, and opens the source passage', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/note/note-1'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/note/:documentId',
              element: createElement(NotePage),
            }),
            createElement(Route, {
              path: '/reader/:documentId',
              element: createElement('div', null, 'Reader route'),
            }),
            createElement(Route, {
              path: '/library',
              element: createElement('div', null, 'Library route'),
            }),
          ),
        ),
      );
    });

    const titleInput = container.querySelector<HTMLInputElement>('#note-title');
    expect(titleInput?.value).toBe('Research note');
    const tagsInput = container.querySelector<HTMLInputElement>('#note-tags');
    expect(tagsInput?.value).toBe('research');

    const sourceLink = Array.from(container.querySelectorAll('a')).find(
      (link) => link.textContent?.includes('Open source'),
    );
    expect(sourceLink?.getAttribute('href')).toBe(
      '/reader/pdf-1?chapter=c1&paragraph=p1&start=0&end=14',
    );

    const previewButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Preview',
    );
    expect(previewButton).toBeTruthy();
    act(() => {
      previewButton!.click();
    });
    expect(container.querySelector('.markdown-preview h1')?.textContent).toBe(
      'Research note',
    );
    expect(container.querySelector('.markdown-preview blockquote')).toBeTruthy();
    const writeButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Write',
    );
    act(() => {
      writeButton!.click();
    });

    const editor = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label^="Markdown editor"]',
    );
    expect(editor).toBeTruthy();
    act(() => {
      setNativeValue(titleInput!, 'Renamed note');
      setNativeValue(tagsInput!, 'research, ideas');
      setNativeValue(editor!, '# Renamed note\n\nUpdated body.');
    });
    expect(container.textContent).toContain('Unsaved changes');
    await act(async () => {
      await wait(780);
    });
    expect(container.textContent).toContain('Saved locally');
    const saved = await getDocument('note-1');
    expect(saved).toMatchObject({
      title: 'Renamed note',
      content: '# Renamed note\n\nUpdated body.',
      tags: ['research', 'ideas'],
    });
    expect(saved?.wordCount).toBe(4);
  });

  it('confirms before deleting the note', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/note/note-1'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/note/:documentId',
              element: createElement(NotePage),
            }),
            createElement(Route, {
              path: '/library',
              element: createElement('div', null, 'Library route'),
            }),
          ),
        ),
      );
    });
    const deleteButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Delete',
    );
    expect(deleteButton).toBeTruthy();
    act(() => {
      deleteButton!.click();
    });
    expect(await getDocument('note-1')).toBeTruthy();
    const confirmButton = Array.from(
      document.querySelectorAll<HTMLButtonElement>('dialog[open] button'),
    ).find((button) => button.textContent?.trim() === 'Delete note');
    expect(confirmButton).toBeTruthy();
    await act(async () => {
      confirmButton!.click();
      await wait(40);
    });
    expect(await getDocument('note-1')).toBeUndefined();
    expect(container.textContent).toContain('Library route');
  });
});

describe('LibraryPage notes', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(async () => {
    await resetGooshDb();
    await putDocumentDetails(SOURCE_DOCUMENT, PDF_CHAPTERS, []);
    await putDocumentDetails(NOTE, [], []);
    useAppStore.setState({
      documents: [NOTE, SOURCE_DOCUMENT],
      details: null,
      toasts: [],
      libraryPrefs: { sort: 'added', filter: 'all', collectionId: null },
    });
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState({ documents: [], details: null, toasts: [] });
  });

  it('lists notes alongside books with a format indicator and creates new notes', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/library'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/library',
              element: createElement(LibraryPage),
            }),
            createElement(Route, {
              path: '/note/:documentId',
              element: createElement('div', null, 'Note route'),
            }),
          ),
        ),
      );
    });
    expect(container.textContent).toContain('Research note');
    expect(container.textContent).toContain('Source PDF');
    const badges = Array.from(container.querySelectorAll('.format-badge')).map(
      (badge) => badge.textContent,
    );
    expect(badges).toEqual(expect.arrayContaining(['Markdown note', 'PDF']));
    const noteHref = Array.from(container.querySelectorAll('a'))
      .map((link) => link.getAttribute('href'))
      .find((href) => href === '/note/note-1');
    expect(noteHref).toBe('/note/note-1');

    const newNoteButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('New note'),
    );
    expect(newNoteButton).toBeTruthy();
    await act(async () => {
      newNoteButton!.click();
      await Promise.resolve();
    });
    await waitFor(() => container.textContent?.includes('Note route'));
    expect(container.textContent).toContain('Note route');
    expect(useAppStore.getState().documents.some((item) => item.format === 'markdown' && item.id !== 'note-1')).toBe(true);
  });
});
