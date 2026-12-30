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
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_READER_SETTINGS,
  type Document,
  type DocumentDetails,
  type Paragraph,
  type ReaderLayout,
  type StoredChapter,
  type TocEntry,
} from '../types';
import { useAppStore } from '../state/store';
import { ReaderPage } from '../pages/ReaderPage';
import { CommandPalette } from '../components/CommandPalette';
import {
  CONTENTS_DOCK_MIN_WIDTH,
  CONTENTS_DOCK_MIN_WIDTH_ORIGINAL,
  contentsPresentationFor,
} from '../lib/readerContents';
import { getReaderCommandHandlers } from '../lib/readerCommands';

vi.mock('../lib/pdf', () => ({
  pdfjsLib: {
    getDocument: () => ({
      promise: Promise.resolve({ destroy: async () => undefined }),
      destroy: async () => undefined,
    }),
  },
}));

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function paragraph(
  chapterId: string,
  id: string,
  text: string,
): Paragraph {
  return {
    id,
    documentId: 'b1',
    chapterId,
    orderIndex: 0,
    kind: 'body',
    text,
    sourcePage: 1,
  };
}

function buildFixture(layout: ReaderLayout = 'single') {
  const longText = 'A clearly readable paragraph of extracted prose. '.repeat(8);
  const c1Paragraphs = Array.from({ length: 12 }, (_, index) =>
    paragraph('c1', `c1p${index + 1}`, `${index + 1}. ${longText}`),
  );
  const chapters: StoredChapter[] = [
    {
      id: 'c1',
      documentId: 'b1',
      title: 'First Chapter',
      orderIndex: 0,
      startPage: 1,
      paragraphs: c1Paragraphs,
    },
    {
      id: 'c2',
      documentId: 'b1',
      title: 'Second Chapter',
      orderIndex: 1,
      startPage: 2,
      paragraphs: [paragraph('c2', 'c2p1', 'Second chapter text.')],
    },
  ];
  const toc: TocEntry[] = [
    {
      id: 't1',
      parentId: null,
      title: 'First Chapter',
      depth: 0,
      orderIndex: 0,
      targetChapterId: 'c1',
      targetParagraphId: 'c1p1',
    },
    {
      id: 't2',
      parentId: null,
      title: 'Second Chapter',
      depth: 0,
      orderIndex: 1,
      targetChapterId: 'c2',
      targetParagraphId: 'c2p1',
    },
  ];
  const book: Document = {
    id: 'b1',
    format: 'pdf',
    title: 'Geometry Document',
    author: 'Ada Reader',
    fileName: 'geometry.pdf',
    contentHash: 'hash-b1',
    pageCount: 2,
    coverDataUrl: null,
    description: 'A book for reader layout checks.',
    tags: [],
    collection: null,
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new ArrayBuffer(0),
    toc,
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
  };
  const details: DocumentDetails = {
    documentId: 'b1',
    chapters,
    figures: [],
    readingPosition: null,
    listeningPosition: null,
    bookmarks: [],
    highlights: [],
  };
  return { book, details, chapters, toc, layout };
}

function LocationProbe() {
  const location = useLocation();
  return createElement(
    'output',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  );
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
}

const initial = useAppStore.getState();

function setReaderState(layout: ReaderLayout, fixedContents = false) {
  const { book, details } = buildFixture(layout);
  useAppStore.setState({
    ...initial,
    ready: true,
    documents: [book],
    details,
    detailsLoading: false,
    settings: {
      ...DEFAULT_APP_SETTINGS,
      activeDocumentId: 'b1',
      reader: {
        ...DEFAULT_READER_SETTINGS,
        layout,
        fixedContents,
      },
    },
    selectedDocumentId: 'b1',
    zenMode: false,
    saveReadingPosition: async () => undefined,
    setZenMode: (enabled: boolean) => {
      useAppStore.setState({ zenMode: enabled });
    },
  });
  return { book, details };
}

describe('Contents presentation geometry', () => {
  it('docks only when the reader container can hold Contents beside the sheet', () => {
    expect(contentsPresentationFor(CONTENTS_DOCK_MIN_WIDTH - 1, false)).toBe(
      'full',
    );
    expect(contentsPresentationFor(CONTENTS_DOCK_MIN_WIDTH, false)).toBe(
      'docked',
    );
    expect(
      contentsPresentationFor(CONTENTS_DOCK_MIN_WIDTH_ORIGINAL - 1, true),
    ).toBe('full');
    expect(
      contentsPresentationFor(CONTENTS_DOCK_MIN_WIDTH_ORIGINAL, true),
    ).toBe('docked');
  });
});

describe('Reader Contents and Zen mode', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mount = (element: React.ReactElement) => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    act(() => {
      mounted.render(element);
    });
    return container;
  };

  const renderReader = async (includePalette = false) => {
    const tree = createElement(
      MemoryRouter,
      { initialEntries: ['/reader/b1'] },
      createElement(LocationProbe),
      createElement(
        Routes,
        null,
        createElement(Route, {
          path: '/reader/:documentId',
          element: createElement(ReaderPage),
        }),
      ),
      includePalette
        ? createElement(CommandPalette, {
            open: true,
            onClose: () => undefined,
            onOpenShortcuts: () => undefined,
          })
        : null,
    );
    let mounted: HTMLElement;
    await act(async () => {
      mounted = mount(tree);
      await Promise.resolve();
    });
    return mounted!;
  };

  const buttonByLabel = (scope: ParentNode, label: string) =>
    scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

  const buttonByText = (scope: ParentNode, text: string) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.includes(text),
    ) ?? null;

  const click = async (button: HTMLButtonElement | null) => {
    expect(button).toBeTruthy();
    await act(async () => {
      button?.click();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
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
    HTMLElement.prototype.scrollIntoView = vi.fn();
    setViewportWidth(1440);
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState(initial, true);
  });

  it.each(['single', 'two-page'] as const)(
    'keeps Contents in-flow without overlaying the %s reading sheet',
    async (layout) => {
      setReaderState(layout);
      setViewportWidth(1440);
      const view = await renderReader();

      await click(buttonByLabel(view, 'Contents'));
      const page = view.querySelector<HTMLElement>('.reader-page');
      const body = view.querySelector<HTMLElement>('.reader-body');
      const sheet = view.querySelector<HTMLElement>('.reader-sheet');
      const pane = view.querySelector<HTMLElement>(
        '.reader-contents-pane[aria-label="Contents"]',
      );
      expect(page?.dataset.contentsMode).toBe('docked');
      expect(body?.dataset.contents).toBe('open');
      expect(pane).toBeTruthy();
      expect(view.querySelector('.reader-panel[aria-label="Contents"]')).toBeNull();
      expect(sheet?.dataset.layout).toBe(layout);
      expect(pane?.querySelector('.toc-link.active')).toBeTruthy();

      await click(buttonByText(pane!, 'Second Chapter'));
      expect(view.querySelector('[data-testid="location"]')?.textContent).toContain(
        'chapter=c2',
      );
      expect(view.querySelector('.reader-contents-pane')).toBeTruthy();
    },
  );

  it('offers Read from here for a PDF selection and its chapter heading', async () => {
    setReaderState('continuous');
    const calls: unknown[] = [];
    useAppStore.setState({
      startListening: async (...args: unknown[]) => {
        calls.push(args);
      },
    });
    const view = await renderReader();
    const paragraph = view.querySelector<HTMLElement>(
      '[data-para-id="c1p1"]',
    );
    expect(paragraph).toBeTruthy();
    const range = document.createRange();
    range.setStart(paragraph!.firstChild!, 3);
    range.setEnd(paragraph!.firstChild!, 10);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const scroll = view.querySelector<HTMLElement>('.reader-main-scroll')!;
    await act(async () => {
      scroll.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const menu = view.querySelector<HTMLElement>(
      '[aria-label="Highlight selection"]',
    );
    expect(menu).toBeTruthy();
    const readButton = Array.from(menu!.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Read from here'),
    );
    expect(readButton).toBeTruthy();
    await click(readButton!);
    expect(calls[calls.length - 1]).toEqual([
      'b1',
      'c1',
      { paragraphId: 'c1p1', characterOffset: 3 },
    ]);

    const headingButton = view.querySelector<HTMLButtonElement>(
      'button[aria-label="Read from First Chapter"]',
    );
    expect(headingButton).toBeTruthy();
    await click(headingButton);
    expect(calls[calls.length - 1]).toEqual([
      'b1',
      'c1',
      { paragraphId: 'c1p1', characterOffset: 0 },
    ]);
  });

  it('uses a dedicated full-width Contents view on narrow containers', async () => {
    setReaderState('single');
    setViewportWidth(800);
    const view = await renderReader();

    await click(buttonByLabel(view, 'Contents'));
    const page = view.querySelector<HTMLElement>('.reader-page');
    const body = view.querySelector<HTMLElement>('.reader-body');
    expect(page?.dataset.contentsMode).toBe('full');
    expect(body?.dataset.contents).toBe('open');
    expect(view.querySelector('.reader-panel[aria-label="Contents"]')).toBeNull();
    expect(view.querySelector('.reader-contents-pane[aria-label="Contents"]')).toBeTruthy();

    await click(buttonByText(view, 'Second Chapter'));
    expect(view.querySelector('[data-testid="location"]')?.textContent).toContain(
      'chapter=c2',
    );
    expect(view.querySelector('.reader-contents-pane')).toBeNull();
    expect(view.querySelector<HTMLElement>('.reader-body')?.dataset.contents).toBe(
      'closed',
    );
  });

  it('keeps pinned Contents coherent and closable', async () => {
    setReaderState('single', true);
    setViewportWidth(1440);
    const view = await renderReader();

    const pane = view.querySelector<HTMLElement>(
      '.reader-contents-pane[aria-label="Contents"]',
    );
    expect(pane).toBeTruthy();
    expect(view.querySelector<HTMLElement>('.reader-page')?.dataset.contentsMode).toBe(
      'docked',
    );

    await click(buttonByLabel(view, 'Close contents'));
    expect(view.querySelector('.reader-contents-pane')).toBeNull();
    expect(useAppStore.getState().settings.reader.fixedContents).toBe(false);
  });

  it('enters Zen mode from the reader control and exits with Escape', async () => {
    setReaderState('single');
    const view = await renderReader();

    await click(buttonByLabel(view, 'Enter Zen mode'));
    expect(useAppStore.getState().zenMode).toBe(true);
    expect(view.querySelector<HTMLElement>('.reader-page')?.dataset.zen).toBe(
      'true',
    );
    expect(buttonByLabel(view, 'Exit Zen mode')).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(useAppStore.getState().zenMode).toBe(false);
    expect(view.querySelector('.reader-zen-bar')).toBeNull();
  });

  it('uses F to enter Zen mode and keeps page-turn keys and wheel navigation working', async () => {
    setReaderState('single');
    const view = await renderReader();

    expect(view.querySelector('.reader-page-indicator')?.textContent).toContain(
      'Page 1 of',
    );
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'f', bubbles: true }),
      );
    });
    expect(useAppStore.getState().zenMode).toBe(true);

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    });
    expect(view.querySelector('.reader-page-indicator')?.textContent).toContain(
      'Page 2 of',
    );

    const scroller = view.querySelector<HTMLDivElement>('.reader-main-scroll');
    expect(scroller).toBeTruthy();
    await act(async () => {
      scroller!.dispatchEvent(
        new WheelEvent('wheel', {
          deltaX: 60,
          deltaY: 0,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(view.querySelector('.reader-page-indicator')?.textContent).toContain(
      'Page 3 of',
    );
  });

  it('exits Zen mode from the command palette command', async () => {
    setReaderState('single');
    const view = await renderReader(true);

    await click(buttonByLabel(view, 'Enter Zen mode'));
    expect(useAppStore.getState().zenMode).toBe(true);

    const exitCommand = buttonByText(view, 'Exit Zen mode');
    expect(exitCommand).toBeTruthy();
    const settled = Promise.withResolvers<void>();
    await act(async () => {
      exitCommand?.click();
      setTimeout(settled.resolve, 0);
      await settled.promise;
    });
    expect(useAppStore.getState().zenMode).toBe(false);
  });

  it('registers a Zen toggle command instead of a duplicate focus mode', async () => {
    setReaderState('single');
    await renderReader();
    const handlers = getReaderCommandHandlers();
    expect(handlers?.toggleZenMode).toBeTypeOf('function');
    expect(handlers && 'toggleClearDesk' in handlers).toBe(false);
  });
});
