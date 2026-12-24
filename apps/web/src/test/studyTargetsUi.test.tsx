// @vitest-environment jsdom
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type Document,
  type DocumentDetails,
  type Paragraph,
  type StoredChapter,
  type TocEntry,
} from '../types';
import { useAppStore } from '../state/store';
import { ContentsStudyHeader } from '../components/ContentsStudyHeader';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function para(
  chapterId: string,
  id: string,
  text: string,
  kind: Paragraph['kind'] = 'body',
): Paragraph {
  return {
    id,
    documentId: 'b1',
    chapterId,
    orderIndex: 0,
    kind,
    text,
    sourcePage: 1,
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
  depth: number,
  orderIndex: number,
  chapterId: string,
  paragraphId: string,
): TocEntry {
  return {
    id,
    parentId: null,
    title,
    depth,
    orderIndex,
    targetChapterId: chapterId,
    targetParagraphId: paragraphId,
  };
}

function fixture() {
  const chapters = [
    chapter('c0', 'Preface', 0, [
      para('c0', 'c0p1', 'This preface explains how to read the book.'),
    ]),
    chapter('c1', 'Foundations', 1, [
      para('c1', 'c1p0', 'Foundations', 'heading'),
      para('c1', 'c1p1', 'Core foundations frame the main argument.'),
      para('c1', 'c1p2', 'Subsection A', 'heading'),
      para('c1', 'c1p3', 'Subsection A explains the first mechanism.'),
      para('c1', 'c1p4', 'Subsection B', 'heading'),
      para('c1', 'c1p5', 'Subsection B explains the second mechanism.'),
    ]),
    chapter('c2', 'Applications', 2, [
      para('c2', 'c2p0', 'Applications', 'heading'),
      para('c2', 'c2p1', 'Sorting', 'heading'),
      para('c2', 'c2p2', 'Sorting arranges records in a useful order.'),
      para('c2', 'c2p3', 'Searching', 'heading'),
      para('c2', 'c2p4', 'Searching finds a record in the arranged data.'),
    ]),
  ];
  const toc: TocEntry[] = [
    tocEntry('t0', 'Preface', 0, 0, 'c0', 'c0p1'),
    tocEntry('t1', 'Foundations', 0, 1, 'c1', 'c1p1'),
    tocEntry('t2', 'Subsection A', 1, 2, 'c1', 'c1p2'),
    tocEntry('t3', 'Subsection B', 1, 3, 'c1', 'c1p4'),
    tocEntry('t4', 'Applications', 0, 4, 'c2', 'c2p0'),
    tocEntry('t5', 'Sorting', 1, 5, 'c2', 'c2p1'),
    tocEntry('t6', 'Searching', 1, 6, 'c2', 'c2p3'),
  ];
  const now = 1;
  const book: Document = {
    id: 'b1',
    format: 'pdf',
    title: 'Study Document',
    author: 'Ada Reader',
    fileName: 'study.pdf',
    contentHash: 'hash-b1',
    pageCount: 3,
    coverDataUrl: null,
    description: 'A book for study targets.',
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
    figures: [],
    readingPosition: null,
    listeningPosition: null,
    bookmarks: [],
    highlights: [],
  };
  return { chapters, toc, book, details };
}

function buttonContaining(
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

describe('Study setup target picker', () => {
  const initial = useAppStore.getState();
  let container: HTMLDivElement;
  let root: Root | null = null;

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

  const openDialogForApplications = async () => {
    const { chapters, toc, book, details } = fixture();
    const current = useAppStore.getState();
    useAppStore.setState({
      documents: [book],
      details,
      detailsLoading: false,
      settings: {
        ...DEFAULT_APP_SETTINGS,
        ...current.settings,
        activeDocumentId: 'b1',
      },
      selectedDocumentId: 'b1',
    });
    const panel = mount(
      createElement(
        MemoryRouter,
        { initialEntries: ['/library'] },
        createElement(ContentsStudyHeader, {
          countLabel: `${toc.length} entries`,
          documentId: book.id,
          contentHash: book.contentHash,
          chapters,
          figures: details.figures,
          tocItems: toc,
          currentChapter: chapters[2],
        }),
      ),
    );
    await click(buttonContaining(panel, 'Study'));
    return panel;
  };

  it('lists chapters and sections and lets the reader choose another chapter', async () => {
    const panel = await openDialogForApplications();
    expect(panel.textContent).toContain('Questions on “Applications” only.');
    const select = panel.querySelector<HTMLSelectElement>(
      '.study-target-select',
    );
    expect(select).toBeTruthy();
    const optionLabels = Array.from(select?.options ?? []).map(
      (option) => option.textContent,
    );
    expect(optionLabels.some((label) => label?.includes('Foundations'))).toBe(
      true,
    );
    expect(optionLabels.some((label) => label?.includes('Subsection A'))).toBe(
      true,
    );
    expect(optionLabels.some((label) => label?.includes('Preface'))).toBe(false);

    const foundations = Array.from(select?.options ?? []).find(
      (option) => option.value === 'chapter:c1',
    );
    expect(foundations).toBeTruthy();
    await act(async () => {
      if (select && foundations) {
        select.value = foundations.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await Promise.resolve();
    });
    expect(panel.textContent).toContain('Questions on “Foundations” only.');
    expect(
      buttonContaining(panel, 'This chapter')?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('supports choosing a subsection and everything up to that section', async () => {
    const panel = await openDialogForApplications();
    const select = panel.querySelector<HTMLSelectElement>(
      '.study-target-select',
    );
    const subsection = Array.from(select?.options ?? []).find(
      (option) => option.value === 'section:c1:c1p2',
    );
    expect(subsection).toBeTruthy();
    await act(async () => {
      if (select && subsection) {
        select.value = subsection.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await Promise.resolve();
    });
    expect(panel.textContent).toContain(
      'Questions on the section “Subsection A” in “Foundations” only.',
    );
    expect(
      buttonContaining(panel, 'Just this section')?.getAttribute(
        'aria-pressed',
      ),
    ).toBe('true');
    expect(
      Array.from(panel.querySelectorAll('.study-choice strong')).some(
        (label) => label.textContent === 'This chapter',
      ),
    ).toBe(false);

    const upTo = buttonContaining(panel, 'Everything up to here');
    expect(upTo?.disabled).toBe(false);
    await click(upTo);
    expect(
      buttonContaining(panel, 'Everything up to here')?.getAttribute(
        'aria-pressed',
      ),
    ).toBe('true');
    expect(panel.textContent).toContain(
      'Questions on every chapter up to and including the section “Subsection A” in “Foundations”.',
    );
  });

  it('uses the chosen section as the up-to-here target for a later chapter', async () => {
    const panel = await openDialogForApplications();
    const select = panel.querySelector<HTMLSelectElement>(
      '.study-target-select',
    );
    const sorting = Array.from(select?.options ?? []).find(
      (option) => option.value === 'section:c2:c2p1',
    );
    expect(sorting).toBeTruthy();
    await act(async () => {
      if (select && sorting) {
        select.value = sorting.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await Promise.resolve();
    });
    await click(buttonContaining(panel, 'Everything up to here'));
    expect(panel.textContent).toContain(
      'Questions on every chapter up to and including the section “Sorting” in “Applications”.',
    );
  });
});
