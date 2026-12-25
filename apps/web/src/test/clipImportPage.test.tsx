// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import {
  DecompressionStream as NodeDecompressionStream,
  CompressionStream as NodeCompressionStream,
} from 'node:stream/web';
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '../types';
import { useAppStore } from '../state/store';
import { listDocuments, resetGooshDb } from '../lib/storage';
import { resetSearchIndexForTests, searchLibrary } from '../lib/search/api';
import { clearKnowledgeForTests } from '../lib/knowledge';
import { buildClipFragment, type ClipPayloadV1 } from '../lib/clip/payload';
import { ClipImportPage, ImportRoute } from '../pages/ClipImportPage';

if (typeof globalThis.CompressionStream === 'undefined') {
  Object.defineProperty(globalThis, 'CompressionStream', {
    configurable: true,
    value: NodeCompressionStream,
  });
}
if (typeof globalThis.DecompressionStream === 'undefined') {
  Object.defineProperty(globalThis, 'DecompressionStream', {
    configurable: true,
    value: NodeDecompressionStream,
  });
}

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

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

function LocationProbe() {
  const location = useLocation();
  return createElement(
    'div',
    { 'data-testid': 'location' },
    `${location.pathname}${location.search}${location.hash}`,
  );
}

function NoteProbe() {
  const { documentId } = useParams<{ documentId: string }>();
  return createElement('div', { 'data-testid': 'note-route' }, documentId);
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

async function tick(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms));
  });
}

async function waitFor(
  condition: () => boolean,
  message = 'condition not met',
  timeoutMs = 1500,
): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(message);
    await tick(10);
  }
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement | null {
  return (
    Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.includes(text),
    ) ?? null
  );
}

const basePayload: ClipPayloadV1 = {
  v: 1,
  title: 'Harbor Notes',
  markdown: '# Harbor Notes\n\nA clipped paragraph with **Markdown** body for import.',
  url: 'https://example.com/articles/harbor',
  source: 'Example',
  siteName: 'Example',
  author: 'Ada Lovelace',
  publishedAt: '2024-05-01T10:00:00.000Z',
  tags: ['reading', 'clip'],
  clippedAt: '2026-12-25T08:00:00.000Z',
  selection: true,
};

const hostilePayload: ClipPayloadV1 = {
  v: 1,
  title: 'Hostile Clip',
  markdown: [
    '# Hostile Clip',
    '',
    'Visible paragraph.',
    '',
    '<script>window.__gooshXss = true</script>',
    '',
    '<iframe src="https://evil.example/embed"></iframe>',
    '',
    '<img src="https://evil.example/pixel.png" onerror="window.__gooshXss = true">',
    '',
    '[unsafe js](javascript:alert(1)) and [unsafe data](data:text/html,<script>alert(2)</script>)',
    '',
    '![Remote image](https://evil.example/remote.png)',
    '',
    '> Quoted **safe** text.',
  ].join('\n'),
  url: 'https://example.com/articles/hostile',
  clippedAt: '2026-12-25T08:00:00.000Z',
};

describe('ClipImportPage (/import clip receiver)', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mount = (entry: string, mountPath: 'app' | 'clip' = 'app') => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    act(() => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: [entry] },
          createElement(LocationProbe),
          createElement(
            Routes,
            null,
            ...(mountPath === 'app'
              ? [createElement(Route, { path: '/import', element: createElement(ImportRoute) })]
              : []),
            createElement(Route, {
              path: '/import/clip',
              element: createElement(ClipImportPage),
            }),
            createElement(Route, {
              path: '/note/:documentId',
              element: createElement(NoteProbe),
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
    await clearKnowledgeForTests();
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
    vi.restoreAllMocks();
  });

  it('keeps the existing ImportPage at /import when no clip fragment is present', () => {
    const view = mount('/import');
    expect(view.querySelector('#import-files-input')).toBeTruthy();
    expect(view.textContent).toContain('Drop files here');
    expect(view.querySelector('#clip-import-title')).toBeNull();
    expect(view.querySelector('[data-testid="location"]')?.textContent).toBe('/import');
  });

  it('decodes a compressed fragment, clears the hash, and shows the review with source/tags/preview', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const built = await buildClipFragment(basePayload);
    expect(built.compressed).toBe(true);
    const view = mount(`/import${built.fragment}`);
    await waitFor(
      () => view.querySelector('#clip-import-title') !== null,
      'clip review did not render',
    );
    const titleInput = view.querySelector<HTMLInputElement>('#clip-import-title')!;
    const tagsInput = view.querySelector<HTMLInputElement>('#clip-import-tags')!;
    expect(titleInput.value).toBe('Harbor Notes');
    expect(tagsInput.value).toBe('reading, clip');
    expect(
      view.querySelector('[data-testid="location"]')?.textContent,
    ).toBe('/import');
    const sourceLink = view.querySelector<HTMLAnchorElement>(
      '.clip-import-source a',
    )!;
    expect(sourceLink.textContent).toBe('example.com');
    expect(sourceLink.getAttribute('href')).toBe(basePayload.url);
    expect(sourceLink.getAttribute('target')).toBe('_blank');
    expect(sourceLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(view.textContent).toContain('Ada Lovelace');
    expect(view.textContent).toContain('Selection clip');
    expect(view.textContent).toContain(
      'This note stays in your personal library; nothing is sent anywhere.',
    );
    expect(view.querySelector('.clip-import-preview')?.textContent).toContain(
      'A clipped paragraph with',
    );
    expect(view.querySelectorAll('.clip-import-suggested .chip')).toHaveLength(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('renders hostile Markdown safely and never auto-fetches remote images', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const built = await buildClipFragment(hostilePayload);
    const view = mount(`/import${built.fragment}`);
    await waitFor(
      () => view.querySelector('#clip-import-title') !== null,
      'hostile clip review did not render',
    );
    const preview = view.querySelector('.clip-import-preview')!;
    expect(preview.textContent).toContain('Visible paragraph.');
    expect(preview.querySelector('script')).toBeNull();
    expect(preview.querySelector('iframe')).toBeNull();
    expect(preview.querySelector('img')).toBeNull();
    expect(view.querySelectorAll('img')).toHaveLength(0);
    const links = Array.from(preview.querySelectorAll('a'));
    for (const link of links) {
      const href = link.getAttribute('href') ?? '';
      expect(href).not.toMatch(/^(javascript|data|vbscript):/i);
    }
    expect(preview.textContent).not.toContain('javascript:alert');
    const blocked = preview.querySelectorAll('.md-link-blocked');
    expect(blocked.length).toBeGreaterThanOrEqual(2);
    const placeholders = preview.querySelectorAll('[data-image-placeholder="true"]');
    expect(placeholders).toHaveLength(1);
    expect(placeholders[0].textContent).toContain('Remote image');
    expect((window as { __gooshXss?: unknown }).__gooshXss).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('imports reviewed edits into a note with title/tags/source, searchable and guarded against double submit', async () => {
    const realCreateNote = useAppStore.getState().createNote;
    const { promise: gate, resolve: releaseGate } = Promise.withResolvers<void>();
    let createCalls = 0;
    useAppStore.setState({
      createNote: async (input) => {
        createCalls += 1;
        await gate;
        return realCreateNote(input);
      },
    });
    const built = await buildClipFragment(basePayload);
    const view = mount(`/import${built.fragment}`);
    await waitFor(
      () => view.querySelector('#clip-import-title') !== null,
      'clip review did not render',
    );
    const titleInput = view.querySelector<HTMLInputElement>('#clip-import-title')!;
    const tagsInput = view.querySelector<HTMLInputElement>('#clip-import-tags')!;
    act(() => {
      setNativeValue(titleInput, 'Edited Harbor Clip');
      setNativeValue(tagsInput, 'research, harbor');
    });
    const importButton = buttonByText(view, 'Import note')!;
    expect(importButton).toBeTruthy();
    act(() => {
      importButton.click();
      importButton.click();
    });
    await tick(20);
    expect(createCalls).toBe(1);
    releaseGate();
    await waitFor(
      () => view.textContent?.includes('Saved to your personal library') === true,
      'success state did not render',
    );
    const documents = await listDocuments();
    expect(documents).toHaveLength(1);
    const note = documents[0];
    expect(note).toMatchObject({
      format: 'markdown',
      title: 'Edited Harbor Clip',
      sourceUrl: 'https://example.com/articles/harbor',
      author: 'Ada Lovelace',
    });
    expect(note.tags).toEqual(['research', 'harbor']);
    expect(note.content).toBe(basePayload.markdown);
    const openLink = view.querySelector<HTMLAnchorElement>('a[href^="/note/"]');
    expect(openLink?.textContent).toContain('Open note');
    expect(openLink?.getAttribute('href')).toContain(encodeURIComponent(note.id));
    const search = await searchLibrary('clipped paragraph Markdown body');
    expect(search.items.some((item) => item.documentId === note.id)).toBe(true);
    expect(buttonByText(view, 'Import another')).toBeTruthy();
  });

  it('never overwrites a duplicate title: warns and imports as a copy', async () => {
    const existingId = await useAppStore
      .getState()
      .createNote({ title: 'Harbor Notes', content: 'Original note body.' });
    const built = await buildClipFragment(basePayload);
    const view = mount(`/import${built.fragment}`);
    await waitFor(
      () => view.querySelector('#clip-import-title') !== null,
      'clip review did not render',
    );
    expect(view.querySelector('.clip-import-duplicate')?.textContent).toContain(
      'Harbor Notes (2)',
    );
    const copyButton = buttonByText(view, 'Import as copy')!;
    expect(copyButton).toBeTruthy();
    await act(async () => {
      copyButton.click();
    });
    await waitFor(
      () => view.textContent?.includes('Saved to your personal library') === true,
      'copy import did not finish',
    );
    const documents = await listDocuments();
    expect(documents).toHaveLength(2);
    const original = documents.find((document) => document.id === existingId);
    expect(original?.title).toBe('Harbor Notes');
    expect(original?.content).toBe('Original note body.');
    const copied = documents.find((document) => document.id !== existingId);
    expect(copied?.title).toBe('Harbor Notes (2)');
    expect(copied?.content).toBe(basePayload.markdown);
  });

  it('shows a clear error and manual paste fallback for malformed, oversized, and missing payloads', async () => {
    const malformed = mount('/import#clip=@@not-base64@@');
    await waitFor(
      () => malformed.querySelector('#manual-clip-markdown') !== null,
      'manual fallback did not render for malformed payload',
    );
    expect(malformed.textContent).toContain('Couldn');
    expect(malformed.textContent).toContain('Open a clip from the Goosh extension');
    expect(malformed.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/import',
    );
    act(() => root?.unmount());
    container.remove();
    root = null;

    const oversized = mount(`/import#clip=${'A'.repeat(1_000_010)}`);
    await waitFor(
      () => oversized.querySelector('#manual-clip-markdown') !== null,
      'manual fallback did not render for oversized payload',
    );
    expect(oversized.textContent).toMatch(/too large/i);
    expect(oversized.querySelector('#manual-clip-markdown')).toBeTruthy();
    act(() => root?.unmount());
    container.remove();
    root = null;

    const empty = mount('/import/clip', 'clip');
    expect(empty.textContent).toContain('No clip data was found in this link');
    expect(empty.querySelector('#manual-clip-markdown')).toBeTruthy();
  });

  it('supports manually pasted Markdown with frontmatter, review, and import', async () => {
    const view = mount('/import/clip', 'clip');
    const markdown = view.querySelector<HTMLTextAreaElement>('#manual-clip-markdown')!;
    const tags = view.querySelector<HTMLInputElement>('#manual-clip-tags')!;
    act(() => {
      setNativeValue(tags, 'extra');
      setNativeValue(
        markdown,
        [
          '---',
          'title: "Frontmatter Title"',
          'tags:',
          '  - alpha',
          '  - beta',
          'author: "Manual Author"',
          '---',
          '',
          '# Pasted Heading',
          '',
          'Manual **Markdown** body.',
        ].join('\n'),
      );
    });
    const reviewButton = buttonByText(view, 'Review pasted Markdown')!;
    await act(async () => {
      reviewButton.click();
    });
    await waitFor(
      () => view.querySelector('#clip-import-title') !== null,
      'manual review did not render',
    );
    expect(
      view.querySelector<HTMLInputElement>('#clip-import-title')?.value,
    ).toBe('Frontmatter Title');
    expect(
      view.querySelector<HTMLInputElement>('#clip-import-tags')?.value,
    ).toBe('extra, alpha, beta');
    expect(view.querySelector('.clip-import-preview')?.textContent).toContain(
      'Manual Markdown body.',
    );
    expect(view.querySelector('.clip-import-preview')?.textContent).not.toContain(
      'Frontmatter Title',
    );
    const importButton = buttonByText(view, 'Import note')!;
    await act(async () => {
      importButton.click();
    });
    await waitFor(
      () => view.textContent?.includes('Saved to your personal library') === true,
      'manual import did not finish',
    );
    const documents = await listDocuments();
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      format: 'markdown',
      title: 'Frontmatter Title',
      tags: ['extra', 'alpha', 'beta'],
      author: 'Manual Author',
    });
    expect(documents[0].content).toBe('# Pasted Heading\n\nManual **Markdown** body.');
  });

  it('renders the same receiver route inside the Tauri desktop runtime', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {},
    });
    const built = await buildClipFragment(basePayload);
    const view = mount(`/import${built.fragment}`);
    await waitFor(
      () => view.querySelector('#clip-import-title') !== null,
      'desktop clip review did not render',
    );
    expect(view.querySelector('#clip-import-title')).toBeTruthy();
    expect(view.querySelector('.clip-import-preview')).toBeTruthy();
  });

  it('ships a responsive single-column fallback for the clip layout', () => {
    const css = readFileSync('src/styles/clip.css', 'utf8');
    expect(css).toMatch(/\.clip-import-layout\s*\{[^}]*grid-template-columns:/s);
    expect(css).toMatch(/@media \(max-width: 900px\)[\s\S]*\.clip-import-layout[\s\S]*grid-template-columns: minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.clip-import-chip-row \.chip\s*\{[^}]*white-space: normal/s);
  });
});
