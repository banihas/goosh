// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, CollectionDocument, Document } from '../types';
import { DEFAULT_APP_SETTINGS } from '../types';
import { useAppStore } from '../state/store';
import { resetGooshDb } from '../lib/storage';
import { isSafeExportPath } from '../lib/publish';
import { PublishPage } from '../pages/PublishPage';
import { Sidebar } from '../components/Sidebar';
import { LibraryPage } from '../pages/LibraryPage';
import { CommandPalette } from '../components/CommandPalette';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (path: string) => `asset://${path}`,
}));

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==';

function makeDoc(
  id: string,
  title: string,
  overrides: Partial<Document> = {},
): Document {
  return {
    id,
    format: 'markdown',
    title,
    author: '',
    fileName: `${id}.md`,
    contentHash: `hash-${id}`,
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
    ...overrides,
  };
}

const ALPHA = makeDoc('note-alpha', 'Alpha Note', {
  content: '# Alpha Note\n\nAlpha body text with [[Beta Note]] and #inline-tag.',
  tags: ['ideas', 'reading'],
});
const BETA = makeDoc('note-beta', 'Beta Note', {
  content: '# Beta Note\n\nBeta body text.',
  tags: ['ideas'],
});
const PDF_DOC = makeDoc('pdf-field', 'Field PDF', {
  format: 'pdf',
  author: 'Ada Reader',
  description: 'A PDF summary.',
  tags: ['research'],
  hasLocalPdf: true,
  sizeBytes: 4096,
  wordCount: 120,
});
const SECRET_DOC = makeDoc('doc-secret', 'Secret Doc', {
  content: 'TOP SECRET UNEXPORTED text.',
  tags: ['secret'],
});
const IMAGE_EMPTY = makeDoc('img-empty', 'Empty Scan', {
  format: 'image',
  hasLocalPdf: true,
  ocrStatus: 'empty',
});
const IMAGE_COVER = makeDoc('img-cover', 'Covered Scan', {
  format: 'image',
  hasLocalPdf: true,
  coverDataUrl: TINY_PNG,
  ocrStatus: 'text',
});

const COLLECTION_READING: Collection = {
  id: 'col-reading',
  name: 'Reading Room',
  createdAt: 1,
  updatedAt: 1,
};
const COLLECTION_ARCHIVE: Collection = {
  id: 'col-archive',
  name: 'Archive',
  createdAt: 2,
  updatedAt: 2,
};
const COLLECTION_ROWS: CollectionDocument[] = [
  { id: 'col-reading:note-alpha', collectionId: 'col-reading', documentId: 'note-alpha', addedAt: 1 },
  { id: 'col-reading:pdf-field', collectionId: 'col-reading', documentId: 'pdf-field', addedAt: 2 },
];

function LocationProbe() {
  const location = useLocation();
  return createElement('div', { 'data-testid': 'location' }, location.pathname);
}

async function tick(ms = 15): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  await promise;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for UI state');
    }
    await act(async () => {
      await tick(10);
    });
  }
}

describe('PublishPage', () => {
  const initial = useAppStore.getState();
  let container: HTMLDivElement;
  let root: Root | null = null;
  let objectUrlCounter = 0;
  let clickedAnchors: Array<{ download: string; href: string }> = [];
  let blobSizes: number[] = [];
  const originalCreateObjectUrl = URL.createObjectURL;
  const originalRevokeObjectUrl = URL.revokeObjectURL;
  const originalAnchorClick = HTMLAnchorElement.prototype.click;
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;

  function renderWith(element: ReactElement, path = '/publish') {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          element,
        ),
      );
    });
  }

  function renderPage(
    documents: Document[],
    collections: Collection[] = [],
    collectionDocuments: CollectionDocument[] = [],
  ) {
    useAppStore.setState({
      ...initial,
      ready: true,
      documents,
      collections,
      collectionDocuments,
      details: null,
      settings: { ...DEFAULT_APP_SETTINGS },
      queue: [],
      toasts: [],
      zenMode: false,
    });
    renderWith(createElement(PublishPage));
  }

  function text(): string {
    return container.textContent ?? '';
  }

  function buttonByText(pattern: RegExp | string): HTMLButtonElement {
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
    const button = buttons.find((candidate) => {
      const copy = `${candidate.textContent ?? ''} ${candidate.getAttribute('aria-label') ?? ''}`;
      return typeof pattern === 'string' ? copy.includes(pattern) : pattern.test(copy);
    });
    if (!button) throw new Error(`Button not found: ${String(pattern)}`);
    return button;
  }

  function checkboxFor(labelText: string): HTMLInputElement {
    const labels = [...container.querySelectorAll<HTMLLabelElement>('label.publish-check')];
    const label = labels.find((candidate) =>
      candidate.textContent?.includes(labelText),
    );
    if (!label) throw new Error(`Checkbox not found: ${labelText}`);
    const input = label.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!input) throw new Error(`Checkbox input missing: ${labelText}`);
    return input;
  }

  function click(element: HTMLElement) {
    act(() => {
      element.click();
    });
  }

  function summaryValue(label: string): string {
    const rows = [...container.querySelectorAll('.publish-summary-list > div')];
    const row = rows.find((candidate) =>
      candidate.querySelector('dt')?.textContent?.includes(label),
    );
    return row?.querySelector('dd')?.textContent?.trim() ?? '';
  }

  async function setInputValue(
    input: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) {
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  beforeEach(async () => {
    await resetGooshDb();
    useAppStore.setState(initial, true);
    invokeMock.mockReset();
    objectUrlCounter = 0;
    clickedAnchors = [];
    blobSizes = [];
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn((blob: Blob) => {
        objectUrlCounter += 1;
        blobSizes.push(blob.size);
        return `blob:publish-test-${objectUrlCounter}`;
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    HTMLAnchorElement.prototype.click = function clickAnchor(this: HTMLAnchorElement) {
      clickedAnchors.push({ download: this.download, href: this.href });
    };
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
        this.dispatchEvent(new Event('close'));
      },
    });
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    useAppStore.setState(initial, true);
  });

  afterAll(() => {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: originalCreateObjectUrl,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: originalRevokeObjectUrl,
    });
    HTMLAnchorElement.prototype.click = originalAnchorClick;
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: originalShowModal,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: originalClose,
    });
  });

  it('shows an empty-library state with a link to import', () => {
    renderPage([], [], []);
    expect(text()).toContain('Nothing to publish yet');
    expect(text()).toContain('Only what you select is included');
    const importLink = container.querySelector<HTMLAnchorElement>('a[href="/import"]');
    expect(importLink?.textContent).toContain('Import');
    expect(container.querySelector('.publish-layout')).toBeNull();
    expect(text()).not.toContain('Download ZIP');
  });

  it('selects notes, documents and collections, updates the summary and supports filters', async () => {
    renderPage(
      [ALPHA, BETA, PDF_DOC, SECRET_DOC],
      [COLLECTION_READING, COLLECTION_ARCHIVE],
      COLLECTION_ROWS,
    );

    // Privacy copy.
    expect(text()).toContain('Highlights, annotations, reading positions, study data');
    expect(text()).toContain('Anyone with the exported site can read it');
    expect(text()).toContain('no account, server, or network connection');

    // Labelled fields.
    expect(container.querySelector('label[for="publish-site-title"]')).toBeTruthy();
    expect(container.querySelector('label[for="publish-site-description"]')).toBeTruthy();
    expect(container.querySelector('label[for="publish-filter"]')).toBeTruthy();
    const titleInput = container.querySelector<HTMLInputElement>('#publish-site-title')!;
    expect(titleInput.placeholder).toBe('My knowledge site');
    await setInputValue(titleInput, 'My Field Site');
    expect(titleInput.value).toBe('My Field Site');

    // Nothing selected: actions disabled and warning shown.
    expect(buttonByText('Preview').disabled).toBe(true);
    expect(buttonByText('Download ZIP').disabled).toBe(true);
    expect(text()).toContain('Select at least one note, document, or collection to publish.');
    expect(
      [...container.querySelectorAll('button')].some((button) =>
        button.textContent?.includes('Save to folder'),
      ),
    ).toBe(false);
    expect(text()).toContain('Save to folder is available in the desktop app');
    expect(summaryValue('Selected items')).toBe('0 of 6');
    expect(summaryValue('Notes')).toBe('0');
    expect(summaryValue('Documents')).toBe('0');
    expect(summaryValue('Collection pages')).toBe('0');

    // Grouped checklist: notes, documents, collections with clear context.
    expect(checkboxFor('Alpha Note')).toBeTruthy();
    expect(checkboxFor('Field PDF')).toBeTruthy();
    expect(checkboxFor('Secret Doc')).toBeTruthy();
    expect(text()).toContain('#ideas');
    expect(text()).toContain('PDF');

    // Select a note.
    click(checkboxFor('Alpha Note'));
    expect(checkboxFor('Alpha Note').checked).toBe(true);
    expect(summaryValue('Notes')).toBe('1');
    expect(summaryValue('Documents')).toBe('0');
    expect(summaryValue('Selected items')).toBe('1 of 6');
    expect(buttonByText('Preview').disabled).toBe(false);
    expect(buttonByText('Download ZIP').disabled).toBe(false);

    // Collection selection adds a landing page without implicitly including members.
    click(checkboxFor('Reading Room'));
    expect(summaryValue('Collection pages')).toBe('1');
    expect(summaryValue('Selected items')).toBe('2 of 6');
    expect(text()).toContain('1 of 2 member documents selected');
    expect(checkboxFor('Field PDF').checked).toBe(false);

    // Explicitly selecting all collection members checks those documents and updates the count.
    click(buttonByText('Select all 2 members of Reading Room'));
    expect(checkboxFor('Alpha Note').checked).toBe(true);
    expect(checkboxFor('Field PDF').checked).toBe(true);
    expect(summaryValue('Notes')).toBe('1');
    expect(summaryValue('Documents')).toBe('1');
    expect(text()).toContain('2 of 2 member documents selected');
    expect(buttonByText(/All members selected|All members of Reading Room are selected/).disabled).toBe(true);
    expect(text()).toContain('Estimated size');
    expect(text()).toContain('Estimated images');

    // Empty collection is selectable and clearly indicates zero members.
    expect(text()).toContain('0 of 0 member documents selected');
    expect(buttonByText('No members').disabled).toBe(true);

    // Per-group select-all / clear and the search/kind filters.
    click(container.querySelector<HTMLButtonElement>('[aria-label="Clear shown notes"]')!);
    expect(checkboxFor('Alpha Note').checked).toBe(false);
    expect(summaryValue('Notes')).toBe('0');
    click(container.querySelector<HTMLButtonElement>('[aria-label="Select all shown notes"]')!);
    expect(checkboxFor('Alpha Note').checked).toBe(true);
    expect(checkboxFor('Beta Note').checked).toBe(true);
    expect(checkboxFor('Secret Doc').checked).toBe(true);
    expect(summaryValue('Notes')).toBe('3');

    const filterInput = container.querySelector<HTMLInputElement>('#publish-filter')!;
    await setInputValue(filterInput, 'pdf');
    expect(() => checkboxFor('Alpha Note')).toThrow();
    expect(checkboxFor('Field PDF')).toBeTruthy();
    expect(text()).not.toContain('Notes 2 of');
    await setInputValue(filterInput, 'no-such-title');
    expect(text()).toContain('No notes or documents match your filter.');
    click(buttonByText('Clear filter'));
    expect(container.querySelector<HTMLInputElement>('#publish-filter')!.value).toBe('');
    expect(checkboxFor('Alpha Note')).toBeTruthy();

    click(buttonByText('Documents'));
    expect(() => checkboxFor('Alpha Note')).toThrow();
    expect(checkboxFor('Field PDF')).toBeTruthy();
    click(buttonByText('All'));
    expect(checkboxFor('Alpha Note')).toBeTruthy();

    // Clear selection resets everything.
    click(buttonByText('Clear selection'));
    expect(summaryValue('Selected items')).toBe('0 of 6');
    expect(buttonByText('Download ZIP').disabled).toBe(true);
  });

  it('previews the exact generated site inside a sandboxed iframe and routes internal links', async () => {
    renderPage([ALPHA, BETA, PDF_DOC, SECRET_DOC], [COLLECTION_READING], COLLECTION_ROWS);
    await setInputValue(container.querySelector<HTMLInputElement>('#publish-site-title')!, 'Field Notes Site');
    click(checkboxFor('Alpha Note'));
    click(checkboxFor('Beta Note'));
    await act(async () => {
      buttonByText('Preview').click();
      await tick(30);
    });
    await waitFor(() => container.querySelector('iframe.publish-preview-frame') !== null);
    const iframe = container.querySelector<HTMLIFrameElement>('iframe.publish-preview-frame')!;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.title).toBe('Exported static site preview');
    const doc = iframe.getAttribute('srcdoc') ?? '';
    expect(doc).toContain('Field Notes Site');
    expect(doc).toContain('Alpha Note');
    expect(text()).toContain('Sandboxed preview of the exact generated site.');
    expect(text()).toContain('no access to your library, settings, or accounts');
    expect(doc).toContain('data:text/css;charset=utf-8;base64,');
    expect(doc).toContain('data:text/javascript;charset=utf-8;base64,');
    expect(doc).toContain('script-src \'self\' data:');
    expect(doc).toContain('name="goosh-preview-page" content="index.html"');
    expect(doc).toContain('href="pages/alpha-note.html"');
    expect(doc).not.toContain('Secret Doc');
    expect(doc).not.toContain('TOP SECRET');
    expect(text()).toContain('Preview opened in a sandboxed frame.');

    // Simulated helper navigation message switches the iframe to the routed page.
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'goosh-preview', type: 'navigate', path: 'pages/alpha-note.html', hash: '' },
        }),
      );
    });
    await waitFor(() => {
      const next = container.querySelector<HTMLIFrameElement>('iframe.publish-preview-frame');
      return (next?.getAttribute('srcdoc') ?? '').includes('name="goosh-preview-page" content="pages/alpha-note.html"');
    });
    const alphaDoc = container.querySelector<HTMLIFrameElement>('iframe.publish-preview-frame')!.getAttribute('srcdoc') ?? '';
    expect(alphaDoc).toContain('Alpha body text');
    expect(alphaDoc).toContain('href="beta-note.html"');
    expect(alphaDoc).not.toContain('Secret Doc');

    // Unknown messages and paths fall back safely without breaking the preview.
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { source: 'other', type: 'navigate', path: 'x' } }));
      window.dispatchEvent(new MessageEvent('message', { data: { source: 'goosh-preview', type: 'navigate', path: '../evil.html' } }));
    });
    await waitFor(() => {
      const next = container.querySelector<HTMLIFrameElement>('iframe.publish-preview-frame');
      return (next?.getAttribute('srcdoc') ?? '').includes('Page not found');
    });
    expect(
      container.querySelector<HTMLIFrameElement>('iframe.publish-preview-frame')!.getAttribute('srcdoc'),
    ).not.toContain('<script>alert');

    // Closing the modal disposes the preview session.
    click(buttonByText('Close preview'));
    expect(container.querySelector('iframe.publish-preview-frame')).toBeNull();
    expect(text()).not.toContain('Sandboxed preview of the exact generated site.');
  });

  it('downloads a ZIP and reports the built file count and warnings', async () => {
    renderPage([ALPHA, PDF_DOC, IMAGE_EMPTY, SECRET_DOC], [], []);
    await setInputValue(container.querySelector<HTMLInputElement>('#publish-site-title')!, 'Field Notes Site');
    click(checkboxFor('Alpha Note'));
    click(checkboxFor('Field PDF'));
    await act(async () => {
      buttonByText('Download ZIP').click();
      await tick(40);
    });
    await waitFor(() => text().includes('Downloaded field-notes-site.zip'));
    expect(clickedAnchors).toHaveLength(1);
    expect(clickedAnchors[0].download).toBe('field-notes-site.zip');
    expect(clickedAnchors[0].href).toContain('blob:publish-test-');
    expect(blobSizes.some((size) => size > 500)).toBe(true);
    expect(text()).toContain('unzip and host anywhere, or open index.html from disk');
    // Buttons return to enabled after completion.
    expect(buttonByText('Download ZIP').disabled).toBe(false);

    // Selecting the imageless image document surfaces a clear warning beside the result.
    click(checkboxFor('Empty Scan'));
    await act(async () => {
      buttonByText('Download ZIP').click();
      await tick(40);
    });
    await waitFor(() => text().includes('Included with warnings'));
    expect(text()).toContain('This image document has no stored image in your local library.');
    expect(text()).toContain('Downloaded field-notes-site.zip');
  });

  it('gates Save to folder on desktop, writes the file map and retries after an error', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    let exportedArgs: Record<string, unknown> | undefined;
    let shouldFail = false;
    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'db_get_figures' || command === 'db_get_chapters') return [];
      if (command === 'export_static_site') {
        if (shouldFail) throw new Error('disk full');
        exportedArgs = args;
        return {
          directory: '/Users/test/exported-site',
          fileCount: 14,
          totalBytes: 4096,
          files: ['index.html', 'assets/site.css'],
        };
      }
      throw new Error(`Unexpected invoke: ${command}`);
    });
    renderPage([ALPHA, IMAGE_COVER], [COLLECTION_READING], [
      { id: 'col-reading:note-alpha', collectionId: 'col-reading', documentId: 'note-alpha', addedAt: 1 },
    ]);
    const saveButton = buttonByText('Save to folder');
    expect(saveButton).toBeTruthy();
    expect(text()).not.toContain('Save to folder is available in the desktop app');
    click(checkboxFor('Alpha Note'));
    click(checkboxFor('Covered Scan'));
    await act(async () => {
      saveButton.click();
      await tick(50);
    });
    await waitFor(() => text().includes('Saved to /Users/test/exported-site'));
    expect(text()).toContain('14 files');
    expect(text()).toContain('4 KB');
    expect(exportedArgs).toBeTruthy();
    const filesInput = exportedArgs?.filesInput as Array<{
      path: string;
      encoding: string;
      data: string;
    }>;
    expect(Array.isArray(filesInput)).toBe(true);
    expect(filesInput.every((entry) => isSafeExportPath(entry.path))).toBe(true);
    const indexEntry = filesInput.find((entry) => entry.path === 'index.html');
    expect(indexEntry?.encoding).toBe('utf8');
    expect(indexEntry?.data).toContain('<!doctype html>');
    const mediaEntry = filesInput.find((entry) => entry.path.startsWith('assets/media/'));
    expect(mediaEntry?.encoding).toBe('base64');
    expect(mediaEntry?.data.length).toBeGreaterThan(20);
    expect(filesInput.some((entry) => entry.data.includes('Secret'))).toBe(false);

    // Error state with retry.
    shouldFail = true;
    await act(async () => {
      buttonByText('Save to folder').click();
      await tick(50);
    });
    await waitFor(() => container.querySelector('.publish-error') !== null);
    expect(container.querySelector('.publish-error')?.textContent).toContain('disk full');
    expect(buttonByText('Try again')).toBeTruthy();
    shouldFail = false;
    await act(async () => {
      buttonByText('Try again').click();
      await tick(50);
    });
    await waitFor(() => container.querySelector('.publish-error') === null && text().includes('Saved to /Users/test/exported-site'));
  });

  it('is discoverable from the sidebar, Library header and command palette', async () => {
    useAppStore.setState({
      ...initial,
      ready: true,
      documents: [ALPHA],
      collections: [],
      collectionDocuments: [],
      details: null,
      settings: { ...DEFAULT_APP_SETTINGS },
      queue: [],
      toasts: [],
      zenMode: false,
    });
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
            createElement(Route, { path: '/library', element: createElement(LibraryPage) }),
          ),
        ),
      );
    });
    const libraryPublish = container.querySelector<HTMLAnchorElement>('a[href="/publish"]');
    expect(libraryPublish?.textContent).toContain('Publish');

    if (root) {
      act(() => root!.unmount());
    }
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/library'] },
          createElement(Sidebar),
        ),
      );
    });
    const moreDestinations = container.querySelector<HTMLButtonElement>(
      'button[aria-label="More destinations"]',
    );
    expect(moreDestinations).toBeTruthy();
    act(() => moreDestinations?.click());
    const sidebarPublish = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[role="menu"][aria-label="More destinations"] [role="menuitem"]',
      ),
    ).find((item) => item.textContent?.includes('Publish'));
    expect(sidebarPublish).toBeTruthy();

    if (root) {
      act(() => root!.unmount());
    }
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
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
    const rows = [...container.querySelectorAll<HTMLButtonElement>('.palette-row')];
    const publishCommand = rows.find((row) =>
      row.textContent?.includes('Publish a static site'),
    );
    expect(publishCommand).toBeTruthy();
    await act(async () => {
      publishCommand!.click();
      await tick(20);
    });
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/publish');
  });
});
