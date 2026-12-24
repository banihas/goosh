// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Document, DocumentFormat } from '../types';
import { DEFAULT_APP_SETTINGS } from '../types';
import { useAppStore } from '../state/store';
import { resetGooshDb } from '../lib/storage';
import { LibraryPage } from '../pages/LibraryPage';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function makeDocument(format: DocumentFormat, id: string): Document {
  return {
    id,
    format,
    title: `Fixture ${format}`,
    author: format === 'markdown' ? '' : 'Ada Reader',
    fileName: `fixture.${format}`,
    contentHash: `hash-${id}`,
    pageCount: format === 'pdf' ? 12 : 0,
    coverDataUrl: null,
    description: `A ${format} document.`,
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
    finished: false,
    sample: false,
    hasLocalPdf: format !== 'markdown',
    dirty: false,
    deletedAt: null,
    wordCount: 50,
    ...(format === 'markdown' ? { content: '# Fixture note' } : {}),
    ...(format === 'image' ? { ocrStatus: 'text' as const } : {}),
  };
}

const initial = useAppStore.getState();

describe('Library format badges and open routes', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(async () => {
    await resetGooshDb();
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

  it('lists every format with a clear badge and format-appropriate route', () => {
    const formats: DocumentFormat[] = [
      'pdf',
      'epub',
      'markdown',
      'html',
      'docx',
      'text',
      'image',
    ];
    const documents = formats.map((format) => makeDocument(format, `id-${format}`));
    useAppStore.setState({
      ...initial,
      ready: true,
      documents,
      details: null,
      settings: { ...DEFAULT_APP_SETTINGS },
      collections: [],
      collectionDocuments: [],
      queue: [],
      toasts: [],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    act(() => {
      mounted.render(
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
    const badges = Array.from(container.querySelectorAll('.format-badge')).map(
      (badge) => badge.textContent ?? '',
    );
    for (const label of [
      'PDF',
      'EPUB',
      'Markdown note',
      'HTML',
      'Word',
      'Text',
      'Image',
    ]) {
      expect(badges.some((text) => text.includes(label))).toBe(true);
    }
    // Each badge carries an icon.
    for (const badge of Array.from(container.querySelectorAll('.format-badge'))) {
      expect(badge.querySelector('svg')).toBeTruthy();
    }
    const hrefs = Array.from(container.querySelectorAll('a')).map((link) =>
      link.getAttribute('href'),
    );
    expect(hrefs).toContain('/note/id-markdown');
    for (const format of ['pdf', 'epub', 'html', 'docx', 'text', 'image']) {
      expect(hrefs).toContain(`/reader/id-${format}`);
    }
    // Non-PDF documents show word counts rather than fake page counts.
    expect(container.textContent).not.toContain('0 pages');
  });
});
