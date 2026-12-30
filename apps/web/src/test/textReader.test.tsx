// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type Document,
  type Figure,
  type StoredChapter,
} from '../types';
import { useAppStore } from '../state/store';
import {
  getSetting,
  listBookmarks,
  listHighlights,
  putDocumentDetails,
  putPosition,
  resetGooshDb,
} from '../lib/storage';
import { resetSearchIndexForTests } from '../lib/search/api';
import { noteSourceHref } from '../lib/notes';
import { ReaderPage } from '../pages/ReaderPage';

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

async function wait(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms));
  });
}

async function waitFor<T>(
  check: () => T | null | undefined | false,
  timeout = 1500,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - start > timeout) {
      throw new Error('Timed out waiting for reader state');
    }
    await wait(15);
  }
}

function textDocument(): Document {
  return {
    id: 'doc-text',
    format: 'text',
    title: 'Harbor Text Guide',
    author: 'Ada Reader',
    fileName: 'harbor.txt',
    contentHash: 'hash-text',
    pageCount: 0,
    coverDataUrl: null,
    description: 'A plain text fixture.',
    tags: ['harbor'],
    collection: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 500,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    finished: false,
    sample: false,
    hasLocalPdf: true,
    dirty: true,
    deletedAt: null,
    wordCount: 20,
  };
}

function textChapters(): StoredChapter[] {
  return [
    {
      id: 'c1',
      documentId: 'doc-text',
      title: 'Arrival',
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
        {
          id: 'p2',
          documentId: 'doc-text',
          chapterId: 'c1',
          orderIndex: 1,
          kind: 'heading',
          text: 'Quayside',
          sourcePage: 0,
          blockId: 'b2',
        },
      ],
    },
    {
      id: 'c2',
      documentId: 'doc-text',
      title: 'Departure',
      orderIndex: 1,
      startPage: 0,
      paragraphs: [
        {
          id: 'p3',
          documentId: 'doc-text',
          chapterId: 'c2',
          orderIndex: 2,
          kind: 'body',
          text: 'The road leaves town at dawn for the ridge.',
          sourcePage: 0,
          blockId: 'b3',
        },
      ],
    },
  ];
}

function textFigures(): Figure[] {
  return [
    {
      id: 'f1',
      documentId: 'doc-text',
      chapterId: 'c1',
      orderIndex: 0,
      beforeParagraphId: 'p1',
      sourcePage: 0,
      caption: 'Harbor map',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      width: 10,
      height: 10,
    },
  ];
}

async function seedTextDocument(): Promise<Document> {
  const doc = textDocument();
  await putDocumentDetails(doc, textChapters(), textFigures());
  return doc;
}

const initial = useAppStore.getState();

function resetStore(documents: Document[]): void {
  useAppStore.setState({
    ...initial,
    documents,
    details: null,
    detailsLoading: false,
    settings: { ...DEFAULT_APP_SETTINGS },
    toasts: [],
    narration: { ...initial.narration, documentId: null, started: false },
    selectedDocumentId: null,
    zenMode: false,
  });
}

describe('reflowed text document reader', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let scrollSpy: ReturnType<typeof vi.fn>;

  const mount = async (path: string) => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    await act(async () => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/reader/:documentId',
              element: createElement(ReaderPage),
            }),
            createElement(Route, {
              path: '/note/:documentId',
              element: createElement(LocationProbe),
            }),
          ),
        ),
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
    Object.defineProperty(HTMLDialogElement.prototype, 'open', {
      configurable: true,
      get(this: HTMLDialogElement) {
        return this.hasAttribute('open');
      },
      set(this: HTMLDialogElement, value: boolean) {
        if (value) this.setAttribute('open', '');
        else this.removeAttribute('open');
      },
    });
    scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    resetSearchIndexForTests();
    await resetGooshDb();
    resetStore([]);
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    resetStore([]);
  });

  it('reflows chapters, shows Contents, restores position, bookmarks and narrates', async () => {
    const doc = await seedTextDocument();
    await putPosition({
      id: `${doc.id}:reading`,
      documentId: doc.id,
      kind: 'reading',
      chapterId: 'c2',
      paragraphId: 'p3',
      pageIndex: 0,
      percent: 100,
      updatedAt: 1000,
      dirty: true,
    });
    resetStore([doc]);
    const view = await mount('/reader/doc-text');
    await waitFor(() => view.querySelector('[data-para-id="p3"]'));
    expect(view.querySelector('.text-reader')).toBeTruthy();
    expect(view.textContent).toContain('The harbor wakes slowly before dawn.');
    expect(view.textContent).toContain('The road leaves town at dawn for the ridge.');
    expect(view.querySelector('.text-reader-image')).toBeNull();
    const figure = view.querySelector('.reader-figure img');
    expect(figure?.getAttribute('src')).toMatch(/^data:image\/png/);
    expect(view.textContent).toContain('Harbor map');
    await waitFor(() =>
      Array.from(scrollSpy.mock.contexts).some(
        (element) =>
          (element as HTMLElement).getAttribute?.('data-para-id') === 'p3',
      ),
    );

    // Contents lists chapters and can be opened.
    const contentsButton = view.querySelector<HTMLButtonElement>(
      'button[aria-label="Contents"]',
    );
    expect(contentsButton).toBeTruthy();
    await act(async () => {
      contentsButton!.click();
    });
    const contents = await waitFor(() => view.querySelector('.text-reader-contents'));
    expect(contents.textContent).toContain('Arrival');
    expect(contents.textContent).toContain('Departure');

    // Bookmark the restored paragraph.
    const bookmarkButton = view.querySelector<HTMLButtonElement>(
      'button[aria-label="Bookmark this passage"]',
    );
    expect(bookmarkButton).toBeTruthy();
    await act(async () => {
      bookmarkButton!.click();
      await Promise.resolve();
    });
    await wait(30);
    const bookmarks = await listBookmarks(doc.id);
    expect(bookmarks).toHaveLength(1);
    expect(bookmarks[0]).toMatchObject({
      documentId: doc.id,
      chapterId: 'c2',
      paragraphId: 'p3',
    });

    // Narration control exists and active ranges highlight the paragraph.
    const listen = view.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen with narration"]',
    );
    expect(listen).toBeTruthy();
    expect(listen?.disabled).toBe(false);
    await act(async () => {
      useAppStore.setState({
        narration: {
          ...useAppStore.getState().narration,
          started: true,
          documentId: doc.id,
          chapterId: 'c1',
          paragraphId: 'p1',
          activeRanges: [{ paragraphId: 'p1', start: 0, end: 11 }],
        },
      });
    });
    const narrationSpan = view.querySelector('.reader-narration');
    expect(narrationSpan?.textContent).toBe('The harbor ');
  });

  it('creates highlights, sends them to notes, and resolves Open source deep links', async () => {
    const doc = await seedTextDocument();
    resetStore([doc]);
    const view = await mount('/reader/doc-text');
    const p1 = await waitFor(() =>
      view.querySelector<HTMLElement>('[data-para-id="p1"]'),
    );
    const textNode = p1.firstChild;
    expect(textNode).toBeTruthy();
    const range = document.createRange();
    range.setStart(textNode!, 0);
    range.setEnd(textNode!, 10);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const scroll = view.querySelector<HTMLElement>('.text-reader-scroll')!;
    await act(async () => {
      scroll.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const menu = await waitFor(() =>
      view.querySelector<HTMLElement>('[aria-label="Highlight selection"]'),
    );
    expect(menu.textContent).toContain('The harbor');
    const saveButton = Array.from(menu.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Save highlight'),
    );
    await act(async () => {
      saveButton!.click();
      await Promise.resolve();
    });
    await wait(40);
    const highlights = await listHighlights(doc.id);
    expect(highlights).toHaveLength(1);
    expect(highlights[0]).toMatchObject({
      documentId: doc.id,
      chapterId: 'c1',
      paragraphId: 'p1',
      start: 0,
      end: 10,
      text: 'The harbor',
    });
    const highlightSpan = await waitFor(() =>
      view.querySelector<HTMLElement>('.reader-highlight'),
    );
    await act(async () => {
      highlightSpan.click();
    });
    const editMenu = await waitFor(() =>
      view.querySelector<HTMLElement>('[aria-label="Edit highlight"]'),
    );
    const sendButton = Array.from(editMenu.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Send to note'),
    );
    expect(sendButton).toBeTruthy();
    await act(async () => {
      sendButton!.click();
    });
    const dialog = await waitFor(() =>
      document.querySelector<HTMLElement>('dialog[open]'),
    );
    expect(dialog.textContent).toContain('Send to note');
    const createNote = Array.from(dialog.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Create note'),
    );
    await act(async () => {
      createNote!.click();
      await Promise.resolve();
    });
    await waitFor(() =>
      /^\/note\/note_/.test(
        view.querySelector('[data-testid="location"]')?.textContent ?? '',
      ),
    );
    expect(view.querySelector('[data-testid="location"]')?.textContent).toMatch(
      /^\/note\/note_/,
    );
    const note = useAppStore
      .getState()
      .documents.find((item) => item.format === 'markdown');
    expect(note).toBeTruthy();
    expect(note?.content).toContain('> The harbor');
    expect(note?.content).toContain('Harbor Text Guide');
    const ref = note?.sourceRefs?.[0];
    expect(ref).toMatchObject({
      documentId: doc.id,
      chapterId: 'c1',
      paragraphId: 'p1',
      start: 0,
      end: 10,
    });
    const href = noteSourceHref(ref!);
    expect(href).toContain(`/reader/${doc.id}?`);
    expect(href).toContain('chapter=c1');
    expect(href).toContain('paragraph=p1');
  });

  it('opens a deep link from a note at the exact paragraph and marks the passage', async () => {
    const doc = await seedTextDocument();
    resetStore([doc]);
    const view = await mount(
      `/reader/doc-text?chapter=c1&paragraph=p1&start=0&end=10`,
    );
    await waitFor(() => view.querySelector('[data-para-id="p1"]'));
    const flash = await waitFor(() => view.querySelector('.reader-search-hit'));
    expect(flash.textContent).toBe('The harbor');
  });

  it('highlights the spoken line by default and hides it when the setting is off', async () => {
    expect(DEFAULT_APP_SETTINGS.reader.showNarrationHighlight).toBe(true);
    const doc = await seedTextDocument();
    resetStore([doc]);
    const view = await mount('/reader/doc-text');
    await waitFor(() => view.querySelector('[data-para-id="p1"]'));
    await act(async () => {
      useAppStore.setState({
        narration: {
          ...useAppStore.getState().narration,
          started: true,
          documentId: doc.id,
          chapterId: 'c1',
          paragraphId: 'p1',
          activeRanges: [{ paragraphId: 'p1', start: 0, end: 11 }],
          activeWordRange: { paragraphId: 'p1', start: 0, end: 3 },
        },
      });
    });
    await waitFor(() => view.querySelector('.reader-narration'));
    expect(
      Array.from(view.querySelectorAll('.reader-narration'))
        .map((node) => node.textContent)
        .join(''),
    ).toBe('The harbor ');
    expect(view.querySelector('.reader-narration-word')).toBeTruthy();
    const sheet = view.querySelector<HTMLElement>('.reader-sheet');
    expect(sheet?.dataset.narrationHighlight).toBe('true');

    await act(async () => {
      await useAppStore.getState().updateReaderSettings({
        showNarrationHighlight: false,
      });
    });
    expect(useAppStore.getState().settings.reader.showNarrationHighlight).toBe(
      false,
    );
    const stored = await getSetting<AppSettings>(
      'appSettings',
      DEFAULT_APP_SETTINGS,
    );
    expect(stored.reader.showNarrationHighlight).toBe(false);
    await waitFor(() => view.querySelector('.reader-narration') === null);
    expect(view.querySelector('.reader-narration-word')).toBeNull();
    expect(
      view.querySelector<HTMLElement>('.reader-sheet')?.dataset
        .narrationHighlight,
    ).toBe('false');
  });

  it('auto-scrolls and updates the current paragraph to the narrated location', async () => {
    const doc = await seedTextDocument();
    resetStore([doc]);
    const view = await mount('/reader/doc-text');
    await waitFor(() => view.querySelector('[data-para-id="p1"]'));
    scrollSpy.mockClear();
    await act(async () => {
      useAppStore.setState({
        narration: {
          ...useAppStore.getState().narration,
          started: true,
          playing: true,
          documentId: doc.id,
          chapterId: 'c2',
          paragraphId: 'p3',
          activeRanges: [{ paragraphId: 'p3', start: 0, end: 4 }],
        },
      });
    });
    await waitFor(() =>
      Array.from(scrollSpy.mock.contexts).some(
        (element) =>
          (element as HTMLElement).getAttribute?.('data-para-id') === 'p3',
      ),
    );
    expect(
      view.querySelector<HTMLElement>('[data-para-id="p3"] .reader-narration')
        ?.textContent,
    ).toBe('The ');
  });

  it('styles the spoken line with an underline and gates it with the sheet attribute', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/styles/reader.css'),
      'utf8',
    );
    expect(css).toMatch(/\.reader-narration\s*\{[^}]*text-decoration:\s*underline/);
    expect(css).toContain(
      ".reader-sheet[data-narration-highlight='false'] .reader-narration",
    );
  });

  it('starts narration from a selected sentence and from heading affordances', async () => {
    const doc = await seedTextDocument();
    resetStore([doc]);
    const calls: Array<{
      documentId: string;
      chapterId?: string | null;
      target?: {
        paragraphId?: string | null;
        sentenceIndex?: number;
        characterOffset?: number;
      };
    }> = [];
    useAppStore.setState({
      startListening: async (documentId, chapterId, target) => {
        calls.push({ documentId, chapterId, target });
      },
    });
    const view = await mount('/reader/doc-text');
    const p1 = await waitFor(() =>
      view.querySelector<HTMLElement>('[data-para-id="p1"]'),
    );
    const range = document.createRange();
    range.setStart(p1.firstChild!, 4);
    range.setEnd(p1.firstChild!, 10);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const scroll = view.querySelector<HTMLElement>('.text-reader-scroll')!;
    await act(async () => {
      scroll.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const menu = await waitFor(() =>
      view.querySelector<HTMLElement>('[aria-label="Highlight selection"]'),
    );
    const readButton = Array.from(menu.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Read from here'),
    );
    expect(readButton).toBeTruthy();
    await act(async () => {
      readButton!.click();
    });
    expect(calls[calls.length - 1]).toEqual({
      documentId: doc.id,
      chapterId: 'c1',
      target: { paragraphId: 'p1', characterOffset: 4 },
    });

    const headingButton = view.querySelector<HTMLButtonElement>(
      'button[aria-label="Read from Quayside"]',
    );
    expect(headingButton).toBeTruthy();
    await act(async () => {
      headingButton!.click();
    });
    expect(calls[calls.length - 1]).toEqual({
      documentId: doc.id,
      chapterId: 'c1',
      target: { paragraphId: 'p2', characterOffset: 0 },
    });

    const manualHeadingButton = view.querySelector<HTMLButtonElement>(
      'button[aria-label="Read from Arrival"]',
    );
    expect(manualHeadingButton).toBeTruthy();
    await act(async () => {
      manualHeadingButton!.click();
    });
    expect(calls[calls.length - 1]).toEqual({
      documentId: doc.id,
      chapterId: 'c1',
      target: { paragraphId: 'p1', characterOffset: 0 },
    });
  });

  it('startListening accepts a paragraph and character offset target', async () => {
    const doc = textDocument();
    const text = 'First sentence. Second sentence. Third sentence.';
    const chapters: StoredChapter[] = [
      {
        id: 'c1',
        documentId: doc.id,
        title: 'Arrival',
        orderIndex: 0,
        startPage: 0,
        paragraphs: [
          {
            id: 'p1',
            documentId: doc.id,
            chapterId: 'c1',
            orderIndex: 0,
            kind: 'body',
            text,
            sourcePage: 0,
            blockId: 'b1',
          },
        ],
      },
    ];
    await putDocumentDetails(doc, chapters, []);
    resetStore([doc]);
    await useAppStore
      .getState()
      .startListening(doc.id, 'c1', {
        paragraphId: 'p1',
        characterOffset: text.indexOf('Second'),
      });
    expect(useAppStore.getState().narration.paragraphId).toBe('p1');
    expect(useAppStore.getState().narration.sentenceText).toBe(
      'Second sentence.',
    );
    expect(useAppStore.getState().narration.activeRanges[0]).toMatchObject({
      paragraphId: 'p1',
      start: text.indexOf('Second'),
    });

    await useAppStore.getState().startListening(doc.id, 'c1', {
      paragraphId: 'p1',
      sentenceIndex: 2,
    });
    expect(useAppStore.getState().narration.sentenceText).toBe(
      'Third sentence.',
    );
    useAppStore.getState().stopListening();
  });

  it('shows image documents with original image and clear empty-OCR state', async () => {
    const imageDoc: Document = {
      ...textDocument(),
      id: 'doc-image',
      format: 'image',
      title: 'scan',
      fileName: 'scan.png',
      contentHash: 'hash-image',
      coverDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      ocrStatus: 'empty',
      wordCount: 1,
    };
    const chapters: StoredChapter[] = [
      {
        id: 'c1',
        documentId: 'doc-image',
        title: 'scan',
        orderIndex: 0,
        startPage: 0,
        paragraphs: [
          {
            id: 'p1',
            documentId: 'doc-image',
            chapterId: 'c1',
            orderIndex: 0,
            kind: 'pagePlaceholder',
            text: 'No text was recognized in this image. The original image is shown above.',
            sourcePage: 0,
            blockId: 'b1',
          },
        ],
      },
    ];
    await putDocumentDetails(imageDoc, chapters, []);
    resetStore([imageDoc]);
    const view = await mount('/reader/doc-image');
    await waitFor(() => view.querySelector('.text-reader-image img'));
    const img = view.querySelector('.text-reader-image img');
    expect(img?.getAttribute('src')).toBe(imageDoc.coverDataUrl);
    expect(view.textContent).toMatch(/No text was recognized in this image/i);
    const listen = view.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen with narration"]',
    );
    expect(listen?.disabled).toBe(true);
  });
});
