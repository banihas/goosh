// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '../types';
import type { ImportEntryResult } from '../lib/import/types';
import { useAppStore } from '../state/store';
import { resetGooshDb, listDocuments } from '../lib/storage';
import { resetSearchIndexForTests } from '../lib/search/api';
import { ImportPage } from '../pages/ImportPage';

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

async function wait(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms));
  });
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
      throw new Error('Timed out waiting for import navigation');
    }
    await wait(10);
  }
}

const initial = useAppStore.getState();

function resetStore(): void {
  useAppStore.setState({
    ...initial,
    documents: [],
    details: null,
    settings: { ...DEFAULT_APP_SETTINGS },
    toasts: [],
    importUi: {
      active: false,
      fileName: '',
      stage: '',
      current: 0,
      total: 0,
      error: null,
      isSample: false,
    },
  });
}

describe('ImportPage capture surface', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mount = (entry = '/import') => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    act(() => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: [entry] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/import', element: createElement(ImportPage) }),
            createElement(Route, {
              path: '/note/:documentId',
              element: createElement(LocationProbe),
            }),
            createElement(Route, {
              path: '/reader/:documentId',
              element: createElement(LocationProbe),
            }),
          ),
        ),
      );
    });
    return container;
  };

  beforeEach(async () => {
    resetStore();
    resetSearchIndexForTests();
    await resetGooshDb();
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    resetStore();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it('accepts every supported format in the file picker', () => {
    const view = mount();
    const input = view.querySelector<HTMLInputElement>('#import-files-input');
    expect(input).toBeTruthy();
    const accept = input?.getAttribute('accept') ?? '';
    for (const token of [
      '.pdf',
      '.md',
      '.txt',
      '.html',
      '.epub',
      '.docx',
      '.png',
      '.jpg',
      '.webp',
      '.gif',
      'application/epub+zip',
      'image/png',
    ]) {
      expect(accept).toContain(token);
    }
    expect(input?.multiple).toBe(true);
    expect(view.textContent).toContain('Drop files here');
  });

  it('hides URL clipping on the web and explains pasting instead', () => {
    const view = mount();
    expect(view.querySelector('#clip-url')).toBeNull();
    expect(view.textContent).toContain('URL clipping is available in the Goosh desktop app');
    expect(view.querySelector('#paste-content')).toBeTruthy();
  });

  it('shows the desktop URL clip field when running in Tauri', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {},
    });
    const view = await (async () => {
      const mountedContainer = document.createElement('div');
      document.body.appendChild(mountedContainer);
      const mounted = createRoot(mountedContainer);
      root = mounted;
      await act(async () => {
        mounted.render(
          createElement(
            MemoryRouter,
            { initialEntries: ['/import'] },
            createElement(ImportPage),
          ),
        );
        await Promise.resolve();
      });
      return mountedContainer;
    })();
    container = view;
    expect(view.querySelector('#clip-url')).toBeTruthy();
    expect(
      Array.from(view.querySelectorAll('button')).some((button) =>
        button.textContent?.includes('Clip page'),
      ),
    ).toBe(true);
  });

  it('captures pasted Markdown into an editable note with a title', async () => {
    const view = mount();
    const title = view.querySelector<HTMLInputElement>('#paste-title');
    const body = view.querySelector<HTMLTextAreaElement>('#paste-content');
    expect(title).toBeTruthy();
    expect(body).toBeTruthy();
    act(() => {
      setNativeValue(title!, 'Pasted Research');
      setNativeValue(body!, '# Pasted heading\n\nLocal-first paragraph with a quote.');
    });
    const submit = Array.from(view.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Capture paste'),
    );
    expect(submit).toBeTruthy();
    await act(async () => {
      submit!.click();
    });
    await waitFor(() =>
      /^\/note\/note_/.test(
        view.querySelector('[data-testid="location"]')?.textContent ?? '',
      ),
    );
    expect(view.querySelector('[data-testid="location"]')?.textContent).toMatch(
      /^\/note\/note_/,
    );
    const documents = await listDocuments();
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      format: 'markdown',
      title: 'Pasted Research',
      hasLocalPdf: false,
    });
    expect(documents[0].content).toContain('Local-first paragraph');
  });

  it('extracts pasted HTML into a reader document', async () => {
    const view = mount();
    const body = view.querySelector<HTMLTextAreaElement>('#paste-content');
    act(() => {
      setNativeValue(
        body!,
        '<html><head><title>Pasted Page</title></head><body><article><h1>Pasted Page</h1><p>HTML article body for clipping.</p><script>alert(1)</script></article></body></html>',
      );
    });
    const submit = Array.from(view.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Capture paste'),
    );
    await act(async () => {
      submit!.click();
    });
    await waitFor(() =>
      /^\/reader\/bk_/.test(
        view.querySelector('[data-testid="location"]')?.textContent ?? '',
      ),
    );
    expect(view.querySelector('[data-testid="location"]')?.textContent).toMatch(
      /^\/reader\/bk_/,
    );
    const documents = await listDocuments();
    expect(documents).toHaveLength(1);
    expect(documents[0].format).toBe('html');
    expect(documents[0].title).toBe('Pasted Page');
  });

  it('shows per-file queue rows with extracted summaries and open links', async () => {
    const results: ImportEntryResult[] = [
      {
        documentId: 'doc-text',
        format: 'text',
        cancelled: false,
        error: null,
        summary: { format: 'text', chapters: 2, paragraphs: 4, figures: 0, words: 120 },
      },
      {
        documentId: null,
        format: 'epub',
        cancelled: false,
        error: {
          code: 'encrypted',
          title: 'Encrypted document',
          message: 'This file is encrypted or DRM-protected.',
          actions: ['choose'],
        },
        summary: null,
      },
    ];
    let call = 0;
    useAppStore.setState({
      importFileEntry: async () => results[call++],
    });
    const view = mount();
    const input = view.querySelector<HTMLInputElement>('#import-files-input')!;
    const files = [
      new File(['hello'], 'notes.txt', { type: 'text/plain' }),
      new File(['drm'], 'locked.epub', { type: 'application/epub+zip' }),
    ];
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: files,
    });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    await wait(40);
    const rows = view.querySelectorAll('.import-queue-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('notes.txt');
    expect(rows[0].textContent).toContain('Imported');
    expect(rows[0].textContent).toContain('2 chapters · 4 blocks · 120 words');
    expect(rows[0].querySelector('a')?.getAttribute('href')).toBe('/reader/doc-text');
    expect(rows[1].textContent).toContain('locked.epub');
    expect(rows[1].textContent).toContain('Encrypted document');
    // Multiple files stay on the import page so the queue stays visible.
    expect(view.querySelector('[data-testid="location"]')).toBeNull();
  });
});
