// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document, StoredChapter } from '../types';
import { useAppStore } from '../state/store';
import {
  putCollection,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import {
  rebuildIndex,
  resetSearchIndexForTests,
} from '../lib/search/api';
import { setSearchIndexStatus } from '../lib/search/status';
import { deriveNoteChapters } from '../lib/notes';
import { DEFAULT_APP_SETTINGS } from '../types';
import { SearchPage } from '../pages/SearchPage';
import { CommandPalette } from '../components/CommandPalette';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function makeDoc(
  id: string,
  title: string,
  overrides: Partial<Document> = {},
): Document {
  return {
    id,
    format: 'pdf',
    title,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `hash-${id}`,
    pageCount: 2,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 10,
    updatedAt: 20,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: true,
    ...overrides,
  };
}

const PDF_DOC = makeDoc('pdf-1', 'Café Field Guide', {
  tags: ['research'],
  collection: 'Reading Room',
});
const NOTE_DOC = makeDoc('note-1', 'Reading notes', {
  format: 'markdown',
  author: '',
  fileName: 'reading-notes.md',
  contentHash: '',
  pageCount: 0,
  hasLocalPdf: false,
  content: '# Reading notes\n\nA café note about reading room habits.',
  tags: ['ideas'],
  collection: 'Reading Room',
});
const OTHER_DOC = makeDoc('pdf-2', 'History Book', {
  tags: ['history'],
  collection: 'Archive',
});

const CHAPTERS: StoredChapter[] = [
  {
    id: 'c1',
    documentId: 'pdf-1',
    title: 'First Chapter',
    orderIndex: 0,
    startPage: 1,
    paragraphs: [
      {
        id: 'p1',
        documentId: 'pdf-1',
        chapterId: 'c1',
        orderIndex: 0,
        kind: 'body',
        text: 'A quiet reading room with a café menu.',
        sourcePage: 1,
      },
      {
        id: 'p2',
        documentId: 'pdf-1',
        chapterId: 'c1',
        orderIndex: 1,
        kind: 'body',
        text: 'Cafeteria words and resume examples.',
        sourcePage: 2,
      },
    ],
  },
];

function LocationProbe() {
  const location = useLocation();
  return createElement(
    'div',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  );
}

function wait(ms: number) {
  const { promise, resolve } = Promise.withResolvers<void>();
  window.setTimeout(resolve, ms);
  return promise;
}

function setNativeValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

function renderRoutes(container: HTMLElement, initial = '/search') {
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [initial] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: '/search', element: createElement(SearchPage) }),
          createElement(Route, { path: '/note/:documentId', element: createElement(LocationProbe) }),
          createElement(Route, { path: '/reader/:documentId', element: createElement(LocationProbe) }),
          createElement(Route, { path: '/', element: createElement(LocationProbe) }),
        ),
      ),
    );
  });
  return root;
}

async function typeQuery(container: HTMLElement, value: string) {
  const input = container.querySelector<HTMLInputElement>('#library-search-input');
  expect(input).toBeTruthy();
  await act(async () => {
    setNativeValue(input!, value);
  });
  await act(async () => {
    await wait(360);
  });
}

describe('SearchPage', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(async () => {
    resetSearchIndexForTests();
    await resetGooshDb();
    await putDocumentDetails(PDF_DOC, CHAPTERS, []);
    await putDocumentDetails(
      NOTE_DOC,
      deriveNoteChapters(NOTE_DOC.id, NOTE_DOC.content ?? '', NOTE_DOC.title),
      [],
    );
    await putDocumentDetails(OTHER_DOC, [], []);
    await putCollection({ id: 'col-1', name: 'Reading Room', createdAt: 1, updatedAt: 1 });
    await rebuildIndex();
    useAppStore.setState({
      ...useAppStore.getState(),
      settings: { ...DEFAULT_APP_SETTINGS },
      documents: [PDF_DOC, NOTE_DOC, OTHER_DOC],
      collections: [{ id: 'col-1', name: 'Reading Room', createdAt: 1, updatedAt: 1 }],
      details: null,
    });
    HTMLElement.prototype.scrollIntoView = vi.fn();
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
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    resetSearchIndexForTests();
  });

  it('shows idle guidance, searches notes and passages, highlights safely, and updates the live count', async () => {
    root = renderRoutes(container);
    expect(container.textContent).toContain('Search across every note and PDF');
    expect(container.querySelector('#library-search-input')?.getAttribute('aria-describedby')).toBe(
      'library-search-hint',
    );
    expect(container.querySelector('.search-count')?.getAttribute('aria-live')).toBe('polite');

    await typeQuery(container, 'café');
    const count = container.querySelector('.search-count');
    expect(count?.textContent).toContain('result');
    expect(count?.textContent).toContain('café');
    const groupTitles = Array.from(container.querySelectorAll('.search-group-title')).map((node) =>
      node.textContent,
    );
    expect(groupTitles.some((title) => title?.startsWith('Notes'))).toBe(true);
    expect(groupTitles.some((title) => title?.startsWith('Passages'))).toBe(true);

    const noteLink = container.querySelector<HTMLAnchorElement>(
      'a.search-result[href="/note/note-1"]',
    );
    expect(noteLink).toBeTruthy();
    expect(noteLink?.querySelector('.format-badge')?.textContent).toBe('Markdown note');
    const passageLink = Array.from(container.querySelectorAll<HTMLAnchorElement>('a.search-result')).find(
      (link) => link.getAttribute('href')?.startsWith('/reader/pdf-1?'),
    );
    expect(passageLink).toBeTruthy();
    const passageUrl = new URL(passageLink!.getAttribute('href')!, 'https://goosh.local');
    expect(passageUrl.searchParams.get('chapter')).toBe('c1');
    expect(passageUrl.searchParams.get('paragraph')).toBe('p1');
    expect(passageUrl.searchParams.get('start')).toBeTruthy();
    expect(passageUrl.searchParams.get('end')).toBeTruthy();
    expect(passageLink!.querySelector('mark')?.textContent?.toLowerCase()).toContain('caf');
    expect(passageLink!.innerHTML).not.toContain('dangerouslySetInnerHTML');
  });

  it('opens a note hit at /note/:documentId and a passage hit at the reader deep link', async () => {
    root = renderRoutes(container);
    await typeQuery(container, 'café');

    const noteLink = container.querySelector<HTMLAnchorElement>(
      'a.search-result[href="/note/note-1"]',
    );
    act(() => {
      noteLink!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/note/note-1',
    );

    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container.innerHTML = '';
    root = renderRoutes(container);
    await typeQuery(container, 'café');
    const passageLink = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a.search-result'),
    ).find((link) => link.getAttribute('href')?.startsWith('/reader/pdf-1?'));
    expect(passageLink).toBeTruthy();
    act(() => {
      passageLink!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    const location = container.querySelector('[data-testid="location"]')?.textContent ?? '';
    const url = new URL(location, 'https://goosh.local');
    expect(url.pathname).toBe('/reader/pdf-1');
    expect(url.searchParams.get('chapter')).toBe('c1');
    expect(url.searchParams.get('paragraph')).toBe('p1');
    expect(Number(url.searchParams.get('start'))).toBeGreaterThanOrEqual(0);
    expect(Number(url.searchParams.get('end'))).toBeGreaterThan(
      Number(url.searchParams.get('start')),
    );
  });

  it('navigates results with arrow keys and Enter', async () => {
    root = renderRoutes(container);
    await typeQuery(container, 'cafe');
    const links = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a.search-result'),
    );
    expect(links.length).toBeGreaterThan(1);
    expect(links[0].classList.contains('is-selected')).toBe(true);
    const input = container.querySelector<HTMLInputElement>('#library-search-input')!;

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(links[1].classList.contains('is-selected')).toBe(true);
    const targetHref = links[1].getAttribute('href')!;

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe(
      targetHref,
    );
  });

  it('applies format, tag and collection filters and supports filter-only queries', async () => {
    root = renderRoutes(container);
    await typeQuery(container, 'café');

    const formatSelect = container.querySelector<HTMLSelectElement>(
      '.search-filter select',
    )!;
    expect(formatSelect).toBeTruthy();
    await act(async () => {
      setNativeValue(formatSelect, 'markdown');
    });
    await act(async () => {
      await wait(30);
    });
    expect(Array.from(container.querySelectorAll('.search-group-title')).map((n) => n.textContent)).toEqual([
      'Notes1',
    ]);

    const tagSelect = container.querySelectorAll<HTMLSelectElement>('.search-filter select')[1];
    await act(async () => {
      setNativeValue(tagSelect, 'ideas');
    });
    await act(async () => {
      await wait(30);
    });
    expect(container.querySelectorAll('a.search-result')).toHaveLength(1);

    await act(async () => {
      setNativeValue(formatSelect, '');
      setNativeValue(tagSelect, '');
    });
    await typeQuery(container, 'tag:history');
    expect(container.querySelectorAll('a.search-result')).toHaveLength(1);
    expect(container.querySelector('a.search-result')?.textContent).toContain('History Book');

    await typeQuery(container, 'zzz-no-match');
    expect(container.textContent).toContain('No matches found');

    const clear = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear search query"]',
    );
    expect(clear).toBeTruthy();
    await act(async () => {
      clear!.click();
    });
    await act(async () => {
      await wait(30);
    });
    expect(container.textContent).toContain('Search across every note and PDF');
  });

  it('shows quiet indexing and error/retry states without hiding the page', async () => {
    root = renderRoutes(container);
    act(() => {
      setSearchIndexStatus({ state: 'indexing', indexedDocuments: 1, totalDocuments: 3 });
    });
    expect(container.textContent).toContain('Indexing your library');
    expect(container.querySelector('.search-index-status')?.getAttribute('role')).toBe('status');

    act(() => {
      setSearchIndexStatus({
        state: 'error',
        error: 'The local search index couldn’t be saved. Free space and retry.',
      });
    });
    const alert = container.querySelector('.search-index-error');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('Free space and retry');
    const retry = Array.from(alert!.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Retry indexing'),
    );
    expect(retry).toBeTruthy();
    await act(async () => {
      retry!.click();
      await wait(80);
    });
    expect(container.querySelector('.search-index-error')).toBeNull();
  });
});

describe('Command palette search entry', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    useAppStore.setState({
      ...useAppStore.getState(),
      documents: [],
      collections: [],
    });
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
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
  });

  it('opens /search from the Search library command while keeping existing commands', async () => {
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/'] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '*',
              element: createElement(
                'div',
                null,
                createElement(LocationProbe),
                createElement(CommandPalette, {
                  open: true,
                  onClose: () => undefined,
                  onOpenShortcuts: () => undefined,
                }),
              ),
            }),
          ),
        ),
      );
    });
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('.palette-row'));
    const searchCommand = buttons.find((button) =>
      button.textContent?.includes('Search library'),
    );
    expect(searchCommand).toBeTruthy();
    expect(
      buttons.some((button) => button.textContent?.includes('Filter library list')),
    ).toBe(true);
    expect(buttons.some((button) => button.textContent?.includes('Import & capture'))).toBe(true);

    await act(async () => {
      searchCommand!.click();
      await wait(20);
    });
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/search');
  });
});
