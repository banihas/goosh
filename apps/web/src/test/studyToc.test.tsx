// @vitest-environment jsdom
import {
  act,
  createElement,
  Fragment,
  useState,
  type ReactElement,
} from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type Book,
  type BookDetails,
  type Figure,
  type Paragraph,
  type StoredChapter,
  type StudyScope,
  type TocEntry,
} from '../types';
import { useAppStore } from '../state/store';
import { RightPanel } from '../components/RightPanel';
import { ContentsToc } from '../components/ContentsToc';
import { StudySetupDialog } from '../components/StudySetupDialog';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function para(
  chapterId: string,
  id: string,
  text: string,
  sourcePage = 1,
): Paragraph {
  return {
    id,
    bookId: 'b1',
    chapterId,
    orderIndex: 0,
    kind: 'body',
    text,
    sourcePage,
  };
}

function chapter(
  id: string,
  title: string,
  orderIndex: number,
  paragraphs: Paragraph[],
): StoredChapter {
  return {
    id,
    bookId: 'b1',
    title,
    orderIndex,
    startPage: orderIndex + 1,
    paragraphs: paragraphs.map((item, index) => ({ ...item, orderIndex: index })),
  };
}

function fixture() {
  const chapters = [
    chapter('c1', 'Opening Chapter', 0, [
      para('c1', 'c1p1', 'Opening idea.', 1),
    ]),
    chapter('c2', 'Second Chapter', 1, [
      para('c2', 'c2p1', 'Second idea.', 2),
    ]),
  ];
  const toc: TocEntry[] = [
    {
      id: 't1',
      parentId: null,
      title: 'Opening Chapter',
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
  const now = 1;
  const book: Book = {
    id: 'b1',
    title: 'Study Book',
    author: 'Ada Reader',
    fileName: 'study.pdf',
    contentHash: 'hash-b1',
    pageCount: 2,
    coverDataUrl: null,
    description: 'A book for study controls.',
    tags: [],
    collection: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new ArrayBuffer(0),
    toc,
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
  };
  const details: BookDetails = {
    bookId: 'b1',
    chapters,
    figures: [] as Figure[],
    readingPosition: null,
    listeningPosition: null,
    bookmarks: [],
    highlights: [],
  };
  return { chapters, toc, book, details };
}

function LocationProbe() {
  const location = useLocation();
  return createElement(
    'output',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}`,
  );
}

function NarrowDrawerHarness({
  bookId,
  contentHash,
  chapters,
  figures,
  tocItems,
}: {
  bookId: string;
  contentHash: string;
  chapters: StoredChapter[];
  figures: Figure[];
  tocItems: TocEntry[];
}) {
  const [request, setRequest] = useState<{
    chapter: StoredChapter;
    scope: StudyScope;
  } | null>(null);
  const [navigations, setNavigations] = useState<string[]>([]);
  return createElement(
    'div',
    { className: 'reader-panel', role: 'dialog', 'aria-label': 'Contents' },
    createElement(ContentsToc, {
      tocItems,
      chapters,
      activeTocId: null,
      onNavigate: (entry) =>
        setNavigations((items) => [...items, entry.title]),
      onStudy: (targetChapter, scope) =>
        setRequest({ chapter: targetChapter, scope }),
    }),
    createElement('span', { 'data-testid': 'navigations' }, navigations.join(',')),
    request
      ? createElement(StudySetupDialog, {
          open: true,
          onClose: () => setRequest(null),
          bookId,
          contentHash,
          chapters,
          figures,
          chapter: request.chapter,
          initialScope: request.scope,
        })
      : null,
  );
}

function buttonByAriaLabel(
  container: HTMLElement,
  label: string,
): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
}

function buttonByText(
  container: HTMLElement,
  text: string,
): HTMLButtonElement | null {
  return (
    Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes(text),
    ) ?? null
  );
}

async function click(button: HTMLButtonElement | null) {
  expect(button).toBeTruthy();
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
}

describe('TOC study entry points', () => {
  const initial = useAppStore.getState();
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mount = (element: ReactElement) => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    act(() => {
      mounted.render(element);
    });
    return container;
  };

  const setDesktopState = () => {
    const { book, details } = fixture();
    const current = useAppStore.getState();
    useAppStore.setState({
      books: [book],
      details,
      detailsLoading: false,
      settings: { ...DEFAULT_APP_SETTINGS, ...current.settings, activeBookId: 'b1' },
      selectedBookId: 'b1',
    });
  };

  beforeEach(() => {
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
    useAppStore.setState(initial, true);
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

  it('desktop context panel shows chapter study actions and pre-sets Everything up to here', async () => {
    setDesktopState();
    const panel = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/library'] },
        createElement(
          Fragment,
          null,
          createElement(LocationProbe),
          createElement(RightPanel),
        ),
      ),
    );

    expect(buttonByAriaLabel(panel, 'Study Opening Chapter')).toBeTruthy();
    expect(
      buttonByAriaLabel(panel, 'Study everything up to Opening Chapter'),
    ).toBeNull();
    const studySecond = buttonByAriaLabel(panel, 'Study Second Chapter');
    const upToSecond = buttonByAriaLabel(
      panel,
      'Study everything up to Second Chapter',
    );
    expect(studySecond).toBeTruthy();
    expect(upToSecond).toBeTruthy();
    expect(studySecond?.title).toContain('Second Chapter');
    expect(upToSecond?.title).toContain('Second Chapter');

    await click(upToSecond);
    expect(panel.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/library',
    );
    expect(panel.textContent).toContain(
      'Questions on every chapter up to and including “Second Chapter”.',
    );
    const upToChoice = buttonByText(panel, 'Everything up to here');
    expect(upToChoice?.getAttribute('aria-pressed')).toBe('true');
    expect(panel.textContent).toContain('“Second Chapter” and earlier chapters.');
  });

  it('desktop context panel Study action targets that chapter without navigating', async () => {
    setDesktopState();
    const panel = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/library'] },
        createElement(
          Fragment,
          null,
          createElement(LocationProbe),
          createElement(RightPanel),
        ),
      ),
    );

    await click(buttonByAriaLabel(panel, 'Study Second Chapter'));
    expect(panel.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/library',
    );
    expect(panel.textContent).toContain('Questions on “Second Chapter” only.');
    const thisChapterChoice = buttonByText(panel, 'This chapter');
    expect(thisChapterChoice?.getAttribute('aria-pressed')).toBe('true');
  });

  it('narrow contents drawer opens targeted study setup and does not navigate rows', async () => {
    const { chapters, toc, book } = fixture();
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          bookId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: [],
          tocItems: toc,
        }),
      ),
    );

    expect(buttonByAriaLabel(drawer, 'Study Opening Chapter')).toBeTruthy();
    expect(
      buttonByAriaLabel(drawer, 'Study everything up to Opening Chapter'),
    ).toBeNull();
    const upToSecond = buttonByAriaLabel(
      drawer,
      'Study everything up to Second Chapter',
    );
    expect(upToSecond).toBeTruthy();

    await click(upToSecond);
    expect(
      drawer.querySelector('[data-testid="navigations"]')?.textContent,
    ).toBe('');
    expect(drawer.textContent).toContain(
      'Questions on every chapter up to and including “Second Chapter”.',
    );
    expect(
      buttonByText(drawer, 'Everything up to here')?.getAttribute(
        'aria-pressed',
      ),
    ).toBe('true');
    expect(
      buttonByAriaLabel(drawer, 'Study everything up to Second Chapter')?.title,
    ).toContain('Second Chapter');
  });

  it('narrow contents drawer Study action targets the chosen chapter', async () => {
    const { chapters, toc, book } = fixture();
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          bookId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: [],
          tocItems: toc,
        }),
      ),
    );

    await click(buttonByAriaLabel(drawer, 'Study Second Chapter'));
    expect(
      drawer.querySelector('[data-testid="navigations"]')?.textContent,
    ).toBe('');
    expect(drawer.textContent).toContain('Questions on “Second Chapter” only.');
    expect(
      buttonByText(drawer, 'This chapter')?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('handles contents entries without a mapped chapter target gracefully', async () => {
    const { chapters } = fixture();
    const unmappedToc: TocEntry[] = [
      {
        id: 't-fallback',
        parentId: null,
        title: 'Unmapped Entry',
        depth: 0,
        orderIndex: 0,
        targetChapterId: 'missing-chapter',
        targetParagraphId: 'c2p1',
      },
    ];
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          bookId: 'b1',
          contentHash: 'hash-b1',
          chapters,
          figures: [],
          tocItems: unmappedToc,
        }),
      ),
    );
    await click(buttonByAriaLabel(drawer, 'Study Second Chapter'));
    expect(drawer.textContent).toContain('Questions on “Second Chapter” only.');
    expect(
      drawer.querySelector('[data-testid="navigations"]')?.textContent,
    ).toBe('');
  });
});
