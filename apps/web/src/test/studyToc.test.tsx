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
  type Document,
  type DocumentDetails,
  type Figure,
  type Paragraph,
  type StoredChapter,
  type TocEntry,
} from '../types';
import { useAppStore } from '../state/store';
import { ContentsToc } from '../components/ContentsToc';
import { ContentsStudyHeader } from '../components/ContentsStudyHeader';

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
    documentId: 'b1',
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
    documentId: 'b1',
    title,
    orderIndex,
    startPage: orderIndex + 1,
    paragraphs: paragraphs.map((item, index) => ({ ...item, orderIndex: index })),
  };
}

function tocEntry(
  id: string,
  title: string,
  orderIndex: number,
  chapterId: string,
  paragraphId: string,
): TocEntry {
  return {
    id,
    parentId: null,
    title,
    depth: 0,
    orderIndex,
    targetChapterId: chapterId,
    targetParagraphId: paragraphId,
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
    tocEntry('t1', 'Opening Chapter', 0, 'c1', 'c1p1'),
    tocEntry('t2', 'Second Chapter', 1, 'c2', 'c2p1'),
  ];
  const now = 1;
  const book: Document = {
    id: 'b1',
    format: 'pdf',
    title: 'Study Document',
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
  const details: DocumentDetails = {
    documentId: 'b1',
    chapters,
    figures: [] as Figure[],
    readingPosition: null,
    listeningPosition: null,
    bookmarks: [],
    highlights: [],
  };
  return { chapters, toc, book, details };
}

function readingPosition(chapterId: string, paragraphId: string) {
  return {
    id: 'p1',
    documentId: 'b1',
    kind: 'reading' as const,
    chapterId,
    paragraphId,
    pageIndex: 0,
    percent: 10,
    updatedAt: 1,
  };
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
  documentId,
  contentHash,
  chapters,
  figures,
  tocItems,
  currentChapter,
  activeTocId = null,
}: {
  documentId: string;
  contentHash: string;
  chapters: StoredChapter[];
  figures: Figure[];
  tocItems: TocEntry[];
  currentChapter: StoredChapter | null;
  activeTocId?: string | null;
}) {
  const [navigations, setNavigations] = useState<string[]>([]);
  return createElement(
    'div',
    { className: 'reader-panel', role: 'dialog', 'aria-label': 'Contents' },
    createElement(ContentsStudyHeader, {
      documentId,
      contentHash,
      chapters,
      figures,
      currentChapter,
      countLabel: `${tocItems.length} entries`,
    }),
    createElement(ContentsToc, {
      tocItems,
      activeTocId,
      onNavigate: (entry: TocEntry) =>
        setNavigations((items) => [...items, entry.title]),
    }),
    createElement(
      'span',
      { 'data-testid': 'navigations' },
      navigations.join(','),
    ),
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

async function typeSearch(input: HTMLInputElement | null, value: string) {
  expect(input).toBeTruthy();
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function pressEscape(input: HTMLInputElement | null) {
  expect(input).toBeTruthy();
  await act(async () => {
    input?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
}

describe('Contents study entry points', () => {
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

  const setDesktopState = (chapterId = 'c2', paragraphId = 'c2p1') => {
    const { book, details, chapters, toc } = fixture();
    const current = useAppStore.getState();
    useAppStore.setState({
      documents: [book],
      details: {
        ...details,
        readingPosition: readingPosition(chapterId, paragraphId),
      },
      detailsLoading: false,
      settings: { ...DEFAULT_APP_SETTINGS, ...current.settings, activeDocumentId: 'b1' },
      selectedDocumentId: 'b1',
    });
    return { book, chapters, toc, details };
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

  it('contents header has no per-row study buttons and one header Study action scoped to the current chapter', async () => {
    const { book, chapters, toc, details } = setDesktopState('c2', 'c2p1');
    const panel = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/library'] },
        createElement(
          Fragment,
          null,
          createElement(LocationProbe),
          createElement(ContentsStudyHeader, {
            countLabel: `${toc.length} entries`,
            documentId: book.id,
            contentHash: book.contentHash,
            chapters,
            figures: details.figures,
            currentChapter: chapters[1],
          }),
          createElement(ContentsToc, {
            tocItems: toc,
            activeTocId: toc[1].id,
            onNavigate: () => undefined,
          }),
        ),
      ),
    );

    expect(panel.querySelectorAll('.toc-study-btn')).toHaveLength(0);
    expect(buttonByAriaLabel(panel, 'Study Opening Chapter')).toBeNull();
    expect(buttonByAriaLabel(panel, 'Study Second Chapter')).toBeTruthy();
    expect(
      buttonByAriaLabel(panel, 'Study everything up to Second Chapter'),
    ).toBeNull();

    const study = buttonByAriaLabel(panel, 'Study Second Chapter');
    expect(study?.classList.contains('contents-study-btn')).toBe(true);
    await click(study);

    expect(panel.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/library',
    );
    expect(panel.textContent).toContain('Questions on “Second Chapter” only.');
    expect(
      buttonByText(panel, 'This chapter')?.getAttribute('aria-pressed'),
    ).toBe('true');

    await click(buttonByText(panel, 'Everything up to here'));
    expect(panel.textContent).toContain(
      'Questions on every chapter up to and including “Second Chapter”.',
    );
    expect(
      buttonByText(panel, 'Everything up to here')?.getAttribute(
        'aria-pressed',
      ),
    ).toBe('true');
  });

  it('contents header disables study for front matter with a short explanation', async () => {
    const { book, chapters, toc } = fixture();
    const frontChapter = chapter('c0', 'Preface', 0, [
      para('c0', 'c0p1', 'This preface explains how to use the book.', 1),
    ]);
    const allChapters = [frontChapter, ...chapters];
    const allToc = [
      tocEntry('t0', 'Preface', 0, 'c0', 'c0p1'),
      ...toc,
    ];
    const current = useAppStore.getState();
    const details: DocumentDetails = {
      documentId: 'b1',
      chapters: allChapters,
      figures: [],
      readingPosition: readingPosition('c0', 'c0p1'),
      listeningPosition: null,
      bookmarks: [],
      highlights: [],
    };
    useAppStore.setState({
      documents: [{ ...book, toc: allToc }],
      details,
      detailsLoading: false,
      settings: { ...DEFAULT_APP_SETTINGS, ...current.settings, activeDocumentId: 'b1' },
      selectedDocumentId: 'b1',
    });
    const panel = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/library'] },
        createElement(ContentsStudyHeader, {
          countLabel: `${allToc.length} entries`,
          documentId: book.id,
          contentHash: book.contentHash,
          chapters: allChapters,
          figures: [],
          currentChapter: frontChapter,
        }),
      ),
    );

    const study = buttonByText(panel, 'Study');
    expect(study).toBeTruthy();
    expect(study?.disabled).toBe(true);
    expect(panel.textContent).toContain('Front matter isn’t studyable.');
    expect(panel.querySelector('dialog[open]')).toBeNull();
    expect(panel.querySelectorAll('.toc-study-btn')).toHaveLength(0);
  });

  it('narrow contents drawer has a single header Study action and navigates rows without study controls', async () => {
    const { chapters, toc, book } = fixture();
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          documentId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: [],
          tocItems: toc,
          currentChapter: chapters[1],
        }),
      ),
    );

    expect(drawer.querySelectorAll('.toc-study-btn')).toHaveLength(0);
    expect(buttonByAriaLabel(drawer, 'Study Opening Chapter')).toBeNull();
    const study = buttonByAriaLabel(drawer, 'Study Second Chapter');
    expect(study?.classList.contains('contents-study-btn')).toBe(true);
    expect(
      buttonByAriaLabel(drawer, 'Study everything up to Second Chapter'),
    ).toBeNull();

    await click(
      Array.from(drawer.querySelectorAll<HTMLButtonElement>('.toc-link')).find(
        (button) => button.textContent === 'Opening Chapter',
      ) ?? null,
    );
    expect(
      drawer.querySelector('[data-testid="navigations"]')?.textContent,
    ).toBe('Opening Chapter');
    expect(drawer.querySelector('dialog[open]')).toBeNull();

    await click(study);
    expect(drawer.textContent).toContain('Questions on “Second Chapter” only.');
    expect(
      buttonByText(drawer, 'This chapter')?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('narrow contents drawer disables Study for a front-matter location', () => {
    const { chapters, toc, book } = fixture();
    const preface = chapter('c0', 'Copyright', 0, [
      para('c0', 'c0p1', '© 2026 Example Press. All rights reserved.', 1),
    ]);
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          documentId: book.id,
          contentHash: book.contentHash,
          chapters: [preface, ...chapters],
          figures: [],
          tocItems: [tocEntry('t0', 'Copyright', 0, 'c0', 'c0p1'), ...toc],
          currentChapter: preface,
        }),
      ),
    );
    const study = buttonByText(drawer, 'Study');
    expect(study?.disabled).toBe(true);
    expect(drawer.textContent).toContain('Front matter isn’t studyable.');
    expect(drawer.querySelector('dialog[open]')).toBeNull();
  });

  it('filters contents entries case- and diacritic-insensitively while keeping depth and active state', async () => {
    const { chapters, book, toc } = fixture();
    const tocItems: TocEntry[] = [
      { ...toc[0], id: 'tree', title: 'B-Tree Basics', depth: 0 },
      { ...toc[0], id: 'tree-child', title: 'B+ Tree Variants', depth: 1 },
      { ...toc[1], id: 'cafe', title: 'Café Notes', depth: 1 },
      { ...toc[1], id: 'resume', title: 'Résumé Patterns', depth: 0 },
    ];
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          documentId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: [],
          tocItems,
          currentChapter: chapters[1],
          activeTocId: 'tree-child',
        }),
      ),
    );
    const search = () =>
      drawer.querySelector<HTMLInputElement>('input[type="search"]');

    expect(search()).toBeTruthy();
    expect(drawer.textContent).toContain('4 entries');
    await typeSearch(search(), 'TREE');
    expect(
      Array.from(drawer.querySelectorAll<HTMLButtonElement>('.toc-link')).map(
        (button) => button.textContent,
      ),
    ).toEqual(['B-Tree Basics', 'B+ Tree Variants']);
    expect(
      drawer.querySelector('.toc-link[data-depth="1"]')?.textContent,
    ).toBe('B+ Tree Variants');
    expect(drawer.querySelector('.toc-link.active')?.textContent).toBe(
      'B+ Tree Variants',
    );
    expect(drawer.textContent).toContain('2 of 4 entries');

    await typeSearch(search(), 'cafe');
    expect(
      Array.from(drawer.querySelectorAll<HTMLButtonElement>('.toc-link')).map(
        (button) => button.textContent,
      ),
    ).toEqual(['Café Notes']);
    expect(drawer.textContent).toContain('1 of 4 entries');

    await typeSearch(search(), 'resume');
    expect(
      Array.from(drawer.querySelectorAll<HTMLButtonElement>('.toc-link')).map(
        (button) => button.textContent,
      ),
    ).toEqual(['Résumé Patterns']);
  });

  it('clears contents search with the clear button and Escape, restoring focus and rows', async () => {
    const { chapters, book, toc } = fixture();
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          documentId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: [],
          tocItems: toc,
          currentChapter: chapters[1],
        }),
      ),
    );
    const search = () =>
      drawer.querySelector<HTMLInputElement>('input[type="search"]');

    await typeSearch(search(), 'Second');
    expect(drawer.querySelectorAll('.toc-link')).toHaveLength(1);
    expect(drawer.textContent).toContain('1 of 2 entries');

    const clear = buttonByAriaLabel(drawer, 'Clear contents search');
    await click(clear);
    expect(search()?.value).toBe('');
    expect(drawer.querySelectorAll('.toc-link')).toHaveLength(2);
    expect(drawer.textContent).toContain('2 entries');
    expect(document.activeElement).toBe(search());

    await typeSearch(search(), 'Opening');
    expect(drawer.querySelectorAll('.toc-link')).toHaveLength(1);
    await pressEscape(search());
    expect(search()?.value).toBe('');
    expect(drawer.querySelectorAll('.toc-link')).toHaveLength(2);
    expect(document.activeElement).toBe(search());
  });

  it('shows a friendly empty state when contents search matches nothing', async () => {
    const { chapters, book, toc } = fixture();
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          documentId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: [],
          tocItems: toc,
          currentChapter: chapters[1],
        }),
      ),
    );
    const search = () =>
      drawer.querySelector<HTMLInputElement>('input[type="search"]');

    await typeSearch(search(), 'zzz');
    expect(drawer.querySelectorAll('.toc-link')).toHaveLength(0);
    expect(drawer.querySelector('.contents-search-empty')?.textContent).toContain(
      'No entries match “zzz”.',
    );
    expect(drawer.textContent).toContain('0 of 2 entries');

    await click(buttonByAriaLabel(drawer, 'Clear contents search'));
    expect(drawer.querySelectorAll('.toc-link')).toHaveLength(2);
    expect(drawer.querySelector('.contents-search-empty')).toBeNull();
  });

  it('navigates from filtered contents rows and keeps the header Study action working', async () => {
    const { chapters, book, toc } = fixture();
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          documentId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: [],
          tocItems: toc,
          currentChapter: chapters[1],
        }),
      ),
    );
    const search = () =>
      drawer.querySelector<HTMLInputElement>('input[type="search"]');

    await typeSearch(search(), 'second');
    const filtered = Array.from(
      drawer.querySelectorAll<HTMLButtonElement>('.toc-link'),
    ).find((button) => button.textContent === 'Second Chapter');
    await click(filtered ?? null);
    expect(
      drawer.querySelector('[data-testid="navigations"]')?.textContent,
    ).toBe('Second Chapter');

    const study = buttonByAriaLabel(drawer, 'Study Second Chapter');
    expect(study).toBeTruthy();
    await click(study);
    expect(drawer.textContent).toContain('Questions on “Second Chapter” only.');
  });

  function nestedToc(): TocEntry[] {
    return [
      {
        id: 'ch1',
        parentId: null,
        title: 'Opening Chapter',
        depth: 0,
        orderIndex: 0,
        targetChapterId: 'c1',
        targetParagraphId: 'c1p1',
      },
      {
        id: 'sec1a',
        parentId: 'ch1',
        title: 'Opening Section',
        depth: 1,
        orderIndex: 1,
        targetChapterId: 'c1',
        targetParagraphId: 'c1p1',
      },
      {
        id: 'sec1b',
        parentId: 'ch1',
        title: 'Closing Section',
        depth: 1,
        orderIndex: 2,
        targetChapterId: 'c1',
        targetParagraphId: 'c1p1',
      },
      {
        id: 'ch2',
        parentId: null,
        title: 'Second Chapter',
        depth: 0,
        orderIndex: 3,
        targetChapterId: 'c2',
        targetParagraphId: 'c2p1',
      },
      {
        id: 'sec2a',
        parentId: 'ch2',
        title: 'Second Section A',
        depth: 1,
        orderIndex: 4,
        targetChapterId: 'c2',
        targetParagraphId: 'c2p1',
      },
    ];
  }

  function drawerTree(
    tocItems: TocEntry[],
    activeTocId: string | null,
  ): ReactElement {
    const { chapters, book } = fixture();
    return createElement(
      MemoryRouter,
      { initialEntries: ['/reader/b1'] },
      createElement(NarrowDrawerHarness, {
        documentId: book.id,
        contentHash: book.contentHash,
        chapters,
        figures: [],
        tocItems,
        currentChapter: chapters[activeTocId?.startsWith('sec2') || activeTocId === 'ch2' ? 1 : 0],
        activeTocId,
      }),
    );
  }

  it('collapses contents groups except the active chapter and auto-expands the new active group', async () => {
    const tocItems = nestedToc();
    const drawer = mount(drawerTree(tocItems, 'sec1a'));
    expect(drawer.querySelectorAll('.toc-disclosure')).toHaveLength(2);
    expect(
      buttonByAriaLabel(drawer, 'Collapse Opening Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('true');
    expect(
      buttonByAriaLabel(drawer, 'Expand Second Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('false');
    const visibleTitles = () =>
      Array.from(drawer.querySelectorAll<HTMLButtonElement>('.toc-link')).map(
        (button) => button.textContent,
      );
    expect(visibleTitles()).toEqual([
      'Opening Chapter',
      'Opening Section',
      'Closing Section',
      'Second Chapter',
    ]);
    expect(drawer.textContent).toContain('5 entries');

    await act(async () => {
      root!.render(drawerTree(tocItems, 'sec2a'));
      await Promise.resolve();
    });
    expect(
      buttonByAriaLabel(drawer, 'Expand Opening Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('false');
    expect(
      buttonByAriaLabel(drawer, 'Collapse Second Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('true');
    expect(visibleTitles()).toEqual([
      'Opening Chapter',
      'Second Chapter',
      'Second Section A',
    ]);
    expect(drawer.querySelector('.toc-link.active')?.textContent).toBe(
      'Second Section A',
    );
    expect(
      drawer.querySelector('.toc-link.active')?.getAttribute('aria-current'),
    ).toBe('location');
  });

  it('respects a manual collapse of the active group until the active entry changes', async () => {
    const tocItems = nestedToc();
    const drawer = mount(drawerTree(tocItems, 'sec1a'));
    const collapse = buttonByAriaLabel(drawer, 'Collapse Opening Chapter');
    await click(collapse);
    expect(
      buttonByAriaLabel(drawer, 'Expand Opening Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('false');
    expect(
      Array.from(drawer.querySelectorAll('.toc-link')).map((node) => node.textContent),
    ).toEqual(['Opening Chapter', 'Second Chapter']);

    // Re-rendering with the same active entry keeps the manual collapse.
    await act(async () => {
      root!.render(drawerTree(tocItems, 'sec1a'));
      await Promise.resolve();
    });
    expect(
      buttonByAriaLabel(drawer, 'Expand Opening Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('false');

    // Changing the active entry re-expands its group.
    await act(async () => {
      root!.render(drawerTree(tocItems, 'sec1b'));
      await Promise.resolve();
    });
    expect(
      buttonByAriaLabel(drawer, 'Collapse Opening Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('true');
  });

  it('keeps manual expansion of other groups while the active chapter changes', async () => {
    const tocItems = nestedToc();
    const drawer = mount(drawerTree(tocItems, 'sec1a'));
    await click(buttonByAriaLabel(drawer, 'Expand Second Chapter'));
    expect(
      buttonByAriaLabel(drawer, 'Collapse Second Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('true');
    await act(async () => {
      root!.render(drawerTree(tocItems, 'sec1b'));
      await Promise.resolve();
    });
    expect(
      buttonByAriaLabel(drawer, 'Collapse Second Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('true');
    expect(
      Array.from(drawer.querySelectorAll('.toc-link')).some(
        (node) => node.textContent === 'Second Section A',
      ),
    ).toBe(true);
  });

  it('makes matches inside collapsed groups visible while searching and restores the active-only state on clear', async () => {
    const tocItems = nestedToc();
    const drawer = mount(drawerTree(tocItems, 'sec1a'));
    const search = () =>
      drawer.querySelector<HTMLInputElement>('input[type="search"]');

    await typeSearch(search(), 'Second Section A');
    expect(
      Array.from(drawer.querySelectorAll<HTMLButtonElement>('.toc-link')).map(
        (button) => button.textContent,
      ),
    ).toEqual(['Second Section A']);
    expect(drawer.textContent).toContain('1 of 5 entries');

    await typeSearch(search(), 'Section');
    expect(
      Array.from(drawer.querySelectorAll<HTMLButtonElement>('.toc-link')).map(
        (button) => button.textContent,
      ),
    ).toEqual(['Opening Section', 'Closing Section', 'Second Section A']);
    expect(drawer.textContent).toContain('3 of 5 entries');

    await click(buttonByAriaLabel(drawer, 'Clear contents search'));
    expect(search()?.value).toBe('');
    expect(
      buttonByAriaLabel(drawer, 'Collapse Opening Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('true');
    expect(
      buttonByAriaLabel(drawer, 'Expand Second Chapter')?.getAttribute(
        'aria-expanded',
      ),
    ).toBe('false');
    expect(drawer.querySelectorAll('.toc-link')).toHaveLength(4);
    expect(drawer.textContent).toContain('5 entries');
  });

  it('renders flat chapter-only TOCs without fake disclosure controls', () => {
    const { chapters, book, toc } = fixture();
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          documentId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: [],
          tocItems: toc,
          currentChapter: chapters[1],
          activeTocId: toc[1].id,
        }),
      ),
    );
    expect(drawer.querySelectorAll('.toc-disclosure')).toHaveLength(0);
    expect(drawer.querySelectorAll('.toc-link')).toHaveLength(2);
    expect(
      drawer.querySelector('.toc-link.active')?.textContent,
    ).toBe('Second Chapter');
  });

  it('keeps a 405-entry contents list to navigation rows plus one header action', () => {
    const { chapters, book } = fixture();
    const tocItems: TocEntry[] = Array.from({ length: 405 }, (_, index) =>
      tocEntry(
        `t${index}`,
        `Section ${index + 1}`,
        index,
        'c1',
        'c1p1',
      ),
    );
    const drawer = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/reader/b1'] },
        createElement(NarrowDrawerHarness, {
          documentId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: [],
          tocItems,
          currentChapter: chapters[0],
        }),
      ),
    );
    expect(drawer.querySelectorAll('.toc-link')).toHaveLength(405);
    expect(drawer.querySelectorAll('.toc-study-btn')).toHaveLength(0);
    expect(drawer.querySelectorAll('.contents-study-btn')).toHaveLength(1);
    expect(drawer.querySelectorAll('button')).toHaveLength(406);
  });
});
