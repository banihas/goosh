// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import axe from 'axe-core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document, StoredChapter } from '../types';
import { DEFAULT_APP_SETTINGS } from '../types';
import { useAppStore } from '../state/store';
import {
  listDocumentMetadata,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import { deriveNoteChapters } from '../lib/notes';
import {
  clearKnowledgeForTests,
  ensureGraphReady,
} from '../lib/knowledge';
import {
  rebuildIndex,
  resetSearchIndexForTests,
} from '../lib/search/api';
import { pageTitleFor } from '../lib/pageTitle';
import App from '../App';
import { HomePage } from '../pages/HomePage';
import { NotePage } from '../pages/NotePage';
import { ReaderPage } from '../pages/ReaderPage';
import { SearchPage } from '../pages/SearchPage';
import { RetrievePage } from '../pages/RetrievePage';
import { AskPage } from '../pages/AskPage';
import { SettingsPage } from '../pages/SettingsPage';
import { ImportPage } from '../pages/ImportPage';
import { ClipImportPage } from '../pages/ClipImportPage';
import { PublishPage } from '../pages/PublishPage';
import { WorkspacesPage } from '../pages/WorkspacesPage';
import { WorkspaceDetailPage } from '../pages/WorkspaceDetailPage';
import { SharedNotePage } from '../pages/SharedNotePage';
import { JoinWorkspacePage } from '../pages/JoinWorkspacePage';
import { RoomsPage } from '../pages/RoomsPage';
import { RoomPage } from '../pages/RoomPage';
import { ReviewPage } from '../pages/ReviewPage';
import { ProgressPage } from '../pages/ProgressPage';
import { StudyPage } from '../pages/StudyPage';
import {
  CommandPalette,
  ShortcutsDialog,
} from '../components/CommandPalette';
import { QuickCaptureDialog } from '../components/QuickCapture';
import { RoomSidePanel } from '../components/RoomSidePanel';
import { Modal } from '../components/ui';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const initial = useAppStore.getState();

const AXE_OPTIONS: axe.RunOptions = {
  runOnly: {
    type: 'tag',
    values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'],
  },
  rules: {
    // jsdom has no layout engine; contrast is audited over Rosé Pine tokens in
    // contrast.test.ts and verified live in Chrome.
    'color-contrast': { enabled: false },
  },
};

function makeDocument(
  id: string,
  title: string,
  overrides: Partial<Document> = {},
): Document {
  const format = overrides.format ?? 'pdf';
  return {
    id,
    format,
    title,
    author: format === 'markdown' ? '' : 'Ada Reader',
    fileName: `${id}.${format === 'markdown' ? 'md' : 'pdf'}`,
    contentHash: `hash-${id}`,
    pageCount: format === 'pdf' ? 4 : 0,
    coverDataUrl: null,
    description: `Synthetic ${format} description.`,
    tags: ['research'],
    collection: 'Reading Room',
    createdAt: 1000,
    updatedAt: 2000,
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
    ...overrides,
  };
}

const PDF_DOC = makeDocument('pdf-1', 'Café Field Guide');
const TEXT_DOC = makeDocument('text-1', 'Imported Field Notes', {
  format: 'text',
  fileName: 'field-notes.txt',
  hasLocalPdf: false,
});
const NOTE_DOC = makeDocument('note-1', 'Reading notes', {
  format: 'markdown',
  fileName: 'reading-notes.md',
  contentHash: '',
  pageCount: 0,
  hasLocalPdf: false,
  content:
    '# Reading notes\n\nA café note about reading room habits and [[Café Field Guide]].\n\n## Details\n\n- Keep the margin quiet.\n- Link related passages.',
});

const TEXT_CHAPTERS: StoredChapter[] = [
  {
    id: 'text-c1',
    documentId: 'text-1',
    title: 'Imported chapter',
    orderIndex: 0,
    startPage: 1,
    paragraphs: [
      {
        id: 'text-p1',
        documentId: 'text-1',
        chapterId: 'text-c1',
        orderIndex: 0,
        kind: 'heading',
        text: 'Imported chapter',
        sourcePage: 1,
      },
      {
        id: 'text-p2',
        documentId: 'text-1',
        chapterId: 'text-c1',
        orderIndex: 1,
        kind: 'body',
        text: 'Imported notes about a quiet reading room and a café menu.',
        sourcePage: 1,
      },
    ],
  },
];

const PDF_CHAPTERS: StoredChapter[] = [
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
        kind: 'heading',
        text: 'A quiet reading room',
        sourcePage: 1,
      },
      {
        id: 'p2',
        documentId: 'pdf-1',
        chapterId: 'c1',
        orderIndex: 1,
        kind: 'body',
        text: 'A quiet reading room with a café menu.',
        sourcePage: 1,
      },
    ],
  },
];

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function seedLibrary(): Promise<void> {
  await putDocumentDetails(PDF_DOC, PDF_CHAPTERS, []);
  await putDocumentDetails(TEXT_DOC, TEXT_CHAPTERS, []);
  await putDocumentDetails(
    NOTE_DOC,
    deriveNoteChapters(NOTE_DOC.id, NOTE_DOC.content ?? '', NOTE_DOC.title),
    [],
  );
}

async function setStoreFromStorage(): Promise<void> {
  const documents = await listDocumentMetadata();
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
    init: async () => undefined,
  });
}

async function mount(
  element: ReturnType<typeof createElement>,
  path = '/',
): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  const mounted = createRoot(container);
  root = mounted;
  await act(async () => {
    mounted.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        element,
      ),
    );
  });
  // Flush effects/timers/microtasks used by page loaders.
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  return container;
}

async function mountRoute(
  path: string,
  routePath: string,
  element: ReturnType<typeof createElement>,
): Promise<HTMLDivElement> {
  return mount(
    createElement(
      Routes,
      null,
      createElement(Route, { path: routePath, element }),
    ),
    path,
  );
}

async function expectNoAxeViolations(element: HTMLElement, label: string): Promise<void> {
  const results = await axe.run(element, AXE_OPTIONS);
  const violations = results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    nodes: violation.nodes.map((node) => ({
      target: node.target.join(' '),
      summary: node.failureSummary?.split('\n').slice(0, 3).join(' | '),
    })),
  }));
  expect(violations, `${label}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
}

beforeEach(async () => {
  HTMLElement.prototype.scrollTo = vi.fn();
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
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ measureText: () => ({ width: 0 }), font: '' }),
  });
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  });
  await resetGooshDb();
  resetSearchIndexForTests();
  await clearKnowledgeForTests();
  useAppStore.setState(initial, true);
});

afterEach(() => {
  if (root) {
    const mounted = root;
    root = null;
    act(() => mounted.unmount());
  }
  container?.remove();
  container = null;
  useAppStore.setState(initial, true);
});

describe('automated accessibility audit (axe-core, WCAG 2.2 AA)', () => {
  it('app shell, sidebar, top bar, library and toasts', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    useAppStore.setState({
      toasts: [
        {
          id: 'toast-1',
          message: 'Saved locally',
          tone: 'success',
        },
      ],
    });
    const view = await mount(createElement(App), '/library');
    await expectNoAxeViolations(view, 'App shell + Library');
  });

  it('note editor and preview', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    await ensureGraphReady();
    const view = await mountRoute('/note/note-1', '/note/:documentId', createElement(NotePage));
    expect(view.textContent).toContain('Reading notes');
    await expectNoAxeViolations(view, 'NotePage');
  });

  it('search page idle and with results', async () => {
    await seedLibrary();
    await rebuildIndex();
    await setStoreFromStorage();
    const idle = await mountRoute('/search', '/search', createElement(SearchPage));
    await expectNoAxeViolations(idle, 'SearchPage idle');
    act(() => {
      root?.unmount();
      root = null;
    });
    container?.remove();
    container = null;
    const results = await mountRoute(
      '/search',
      '/search',
      createElement(SearchPage),
    );
    const input = results.querySelector<HTMLInputElement>('#library-search-input');
    expect(input).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      setter?.call(input, 'café');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
    }
    await expectNoAxeViolations(results, 'SearchPage results');
  });

  it('home, reader text document, ask, review, progress and study routes', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    await useAppStore.getState().loadDocumentDetails('text-1');
    const routes: Array<{
      path: string;
      route: string;
      element: ReturnType<typeof createElement>;
      label: string;
      text?: string;
    }> = [
      { path: '/', route: '/', element: createElement(HomePage), label: 'HomePage' },
      {
        path: '/reader/text-1',
        route: '/reader/:documentId',
        element: createElement(ReaderPage),
        label: 'ReaderPage (text)',
        text: 'Imported',
      },
      { path: '/ask', route: '/ask', element: createElement(AskPage), label: 'AskPage' },
      {
        path: '/review',
        route: '/review',
        element: createElement(ReviewPage),
        label: 'ReviewPage',
      },
      {
        path: '/progress',
        route: '/progress',
        element: createElement(ProgressPage),
        label: 'ProgressPage',
      },
      {
        path: '/study/assessment-1',
        route: '/study/:assessmentId',
        element: createElement(StudyPage),
        label: 'StudyPage',
      },
    ];
    for (const entry of routes) {
      const view = await mountRoute(entry.path, entry.route, entry.element);
      if (entry.text) expect(view.textContent).toContain(entry.text);
      await expectNoAxeViolations(view, entry.label);
      if (root) {
        const mounted = root;
        root = null;
        act(() => mounted.unmount());
      }
      container?.remove();
      container = null;
    }
  });

  it('workspace, shared note, join and room entry gates', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    const routes: Array<{
      path: string;
      route: string;
      element: ReturnType<typeof createElement>;
      label: string;
    }> = [
      {
        path: '/workspaces/ws-1',
        route: '/workspaces/:workspaceId',
        element: createElement(WorkspaceDetailPage),
        label: 'WorkspaceDetailPage gate',
      },
      {
        path: '/workspaces/ws-1/notes/note-1',
        route: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
        label: 'SharedNotePage gate',
      },
      {
        path: '/join/token-1',
        route: '/join/:token',
        element: createElement(JoinWorkspacePage),
        label: 'JoinWorkspacePage gate',
      },
      {
        path: '/room/token-1',
        route: '/room/:token',
        element: createElement(RoomPage, { mode: 'invite' }),
        label: 'RoomPage invite gate',
      },
      {
        path: '/rooms/room-1',
        route: '/rooms/:roomId',
        element: createElement(RoomPage, { mode: 'member' }),
        label: 'RoomPage member gate',
      },
    ];
    for (const entry of routes) {
      const view = await mountRoute(entry.path, entry.route, entry.element);
      await expectNoAxeViolations(view, entry.label);
      if (root) {
        const mounted = root;
        root = null;
        act(() => mounted.unmount());
      }
      container?.remove();
      container = null;
    }
  });

  it('retrieve page', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    const view = await mountRoute('/retrieve', '/retrieve', createElement(RetrievePage));
    await expectNoAxeViolations(view, 'RetrievePage');
  });

  it('settings sections including vault & capture', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    const appearance = await mountRoute(
      '/settings?section=appearance',
      '/settings',
      createElement(SettingsPage),
    );
    await expectNoAxeViolations(appearance, 'Settings appearance');
    act(() => {
      root?.unmount();
      root = null;
    });
    container?.remove();
    container = null;
    const interop = await mountRoute(
      '/settings?section=interop',
      '/settings',
      createElement(SettingsPage),
    );
    await expectNoAxeViolations(interop, 'Settings Vault & Capture');
  });

  it('import and clip import receivers', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    const importView = await mountRoute('/import', '/import', createElement(ImportPage));
    await expectNoAxeViolations(importView, 'ImportPage');
    act(() => {
      root?.unmount();
      root = null;
    });
    container?.remove();
    container = null;
    const clipView = await mountRoute(
      '/import/clip',
      '/import/clip',
      createElement(ClipImportPage),
    );
    await expectNoAxeViolations(clipView, 'ClipImportPage');
  });

  it('publish page (static shell and hosted tab)', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    const view = await mountRoute('/publish', '/publish', createElement(PublishPage));
    await expectNoAxeViolations(view, 'PublishPage static');
    const hostedTab = Array.from(view.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (tab) => tab.textContent?.includes('Hosted'),
    );
    expect(hostedTab).toBeTruthy();
    act(() => {
      hostedTab?.click();
    });
    await expectNoAxeViolations(view, 'PublishPage hosted');
  });

  it('workspaces and rooms entry surfaces', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    const workspaces = await mountRoute(
      '/workspaces',
      '/workspaces',
      createElement(WorkspacesPage),
    );
    await expectNoAxeViolations(workspaces, 'WorkspacesPage');
    act(() => {
      root?.unmount();
      root = null;
    });
    container?.remove();
    container = null;
    const rooms = await mountRoute('/rooms', '/rooms', createElement(RoomsPage));
    await expectNoAxeViolations(rooms, 'RoomsPage');
  });

  it('command palette, shortcuts and quick capture dialogs', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    const palette = await mount(
      createElement(CommandPalette, {
        open: true,
        onClose: () => undefined,
        onOpenShortcuts: () => undefined,
      }),
    );
    await expectNoAxeViolations(document.body, 'CommandPalette');
    act(() => {
      root?.unmount();
      root = null;
    });
    palette.remove();
    container = null;

    const shortcuts = await mount(
      createElement(ShortcutsDialog, { open: true, onClose: () => undefined }),
    );
    await expectNoAxeViolations(document.body, 'ShortcutsDialog');
    act(() => {
      root?.unmount();
      root = null;
    });
    shortcuts.remove();
    container = null;

    const quickCapture = await mount(
      createElement(QuickCaptureDialog, {
        open: true,
        onClose: () => undefined,
        onSave: async () => undefined,
      }),
    );
    await expectNoAxeViolations(document.body, 'QuickCaptureDialog');
    expect(quickCapture).toBeTruthy();
  });

  it('room side panel tabs and controls', async () => {
    const view = await mount(
      createElement(RoomSidePanel, {
        role: 'guest',
        canInteract: true,
        activeBlockId: null,
        activeBlockLabel: '',
        snapshotBlockExists: () => true,
        highlights: [],
        comments: [],
        selection: null,
        onClearSelection: () => undefined,
        onShareHighlight: async () => undefined,
        onDeleteHighlight: async () => undefined,
        onJumpToBlock: () => undefined,
        onAddComment: async () => undefined,
        onDeleteComment: async () => undefined,
      }),
    );
    await expectNoAxeViolations(view, 'RoomSidePanel');
  });
});

describe('route titles and accessibility behavior', () => {
  it('derives document titles for static and document routes', () => {
    expect(pageTitleFor('/')).toBe('Home · Goosh');
    expect(pageTitleFor('/library')).toBe('Library · Goosh');
    expect(pageTitleFor('/settings')).toBe('Settings · Goosh');
    expect(pageTitleFor('/rooms')).toBe('Live rooms · Goosh');
    expect(pageTitleFor('/note/note-1', [NOTE_DOC])).toBe('Reading notes · Goosh');
    expect(pageTitleFor('/reader/pdf-1', [PDF_DOC])).toBe('Café Field Guide · Goosh');
    expect(pageTitleFor('/note/missing', [NOTE_DOC])).toBe('Note · Goosh');
  });

  it('traps focus in CommandPalette and restores focus after Escape', async () => {
    await seedLibrary();
    await setStoreFromStorage();
    const trigger = document.createElement('button');
    trigger.textContent = 'Open palette';
    document.body.appendChild(trigger);
    trigger.focus();
    const onClose = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const mounted = createRoot(host);
    const renderPalette = async (open: boolean) => {
      await act(async () => {
        mounted.render(
          createElement(
            MemoryRouter,
            { initialEntries: ['/'] },
            createElement(CommandPalette, {
              open,
              onClose,
              onOpenShortcuts: () => undefined,
            }),
          ),
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    };
    await renderPalette(true);
    const dialog = host.querySelector<HTMLDialogElement>('dialog.palette-dialog');
    const input = host.querySelector<HTMLInputElement>('#palette-search');
    const closeButton = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Close command palette"]',
    );
    expect(dialog).toBeTruthy();
    expect(input).toBeTruthy();
    expect(closeButton).toBeTruthy();
    expect(document.activeElement).toBe(input);

    await act(async () => {
      input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(closeButton);

    await act(async () => {
      closeButton?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(input);

    await act(async () => {
      input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await renderPalette(false);
    expect(document.activeElement).toBe(trigger);
    mounted.unmount();
    host.remove();
    trigger.remove();
  });

  it('traps focus in Modal and restores it to the opener on close', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'Open';
    document.body.appendChild(trigger);
    trigger.focus();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const mounted = createRoot(host);
    await act(async () => {
      mounted.render(
        createElement(Modal, {
          open: true,
          onClose: () => undefined,
          title: 'Example dialog',
          children: createElement('button', { type: 'button' }, 'Inside action'),
        }),
      );
    });
    const dialog = host.querySelector('dialog');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    const heading = dialog?.querySelector('h2');
    expect(heading?.textContent).toBe('Example dialog');
    expect(host.contains(document.activeElement)).toBe(true);
    await act(async () => {
      mounted.render(
        createElement(Modal, {
          open: false,
          onClose: () => undefined,
          title: 'Example dialog',
          children: createElement('button', { type: 'button' }, 'Inside action'),
        }),
      );
    });
    expect(document.activeElement).toBe(trigger);
    act(() => mounted.unmount());
    host.remove();
    trigger.remove();
  });
});
