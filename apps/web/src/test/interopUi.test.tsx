// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document } from '../types';
import { DEFAULT_APP_SETTINGS } from '../types';
import { useAppStore } from '../state/store';
import {
  listDocuments,
  putDocumentDetails,
  resetGooshDb,
} from '../lib/storage';
import { resetSearchIndexForTests } from '../lib/search/api';
import { clearKnowledgeForTests } from '../lib/knowledge';
import { deriveNoteChapters } from '../lib/notes';
import { deleteSharedCollabDbForTests, putSharedNoteCache } from '../lib/collab/localStore';
import { InteropSettings } from '../components/InteropSettings';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (path: string) => `asset://${path}`,
}));

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const TINY_PNG = Uint8Array.from(atob(TINY_PNG_B64), (ch) => ch.charCodeAt(0));

function ensureArrayBuffer(ctor: { prototype: object } | undefined): void {
  if (!ctor || 'arrayBuffer' in ctor.prototype) return;
  Object.defineProperty(ctor.prototype, 'arrayBuffer', {
    configurable: true,
    value(this: Blob) {
      const { promise, resolve, reject } = Promise.withResolvers<ArrayBuffer>();
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
      return promise;
    },
  });
}
ensureArrayBuffer(typeof Blob === 'undefined' ? undefined : Blob);
ensureArrayBuffer(typeof File === 'undefined' ? undefined : File);

function makeDoc(id: string, title: string, overrides: Partial<Document> = {}): Document {
  return {
    id,
    format: 'markdown',
    title,
    author: '',
    fileName: `${id}.md`,
    contentHash: '',
    pageCount: 0,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: false,
    ...overrides,
  };
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

async function tick(ms = 10) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms));
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out waiting for UI state: ${container?.textContent ?? ''}`);
    }
    await tick(15);
  }
}

let container: HTMLDivElement;
let root: Root | null = null;
const initial = useAppStore.getState();
const originalCreateObjectUrl = URL.createObjectURL;
const originalRevokeObjectUrl = URL.revokeObjectURL;
const originalAnchorClick = HTMLAnchorElement.prototype.click;
let downloadedNames: string[] = [];
let requestedBlobSizes: number[] = [];

function render(documents: Document[]) {
  useAppStore.setState({
    ...initial,
    ready: true,
    documents,
    details: null,
    settings: { ...DEFAULT_APP_SETTINGS },
    toasts: [],
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(createElement(InteropSettings));
  });
}

function buttonByText(pattern: RegExp | string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => {
    const copy = `${candidate.textContent ?? ''} ${candidate.getAttribute('aria-label') ?? ''}`;
    return typeof pattern === 'string' ? copy.includes(pattern) : pattern.test(copy);
  });
  if (!button) throw new Error(`Button not found: ${String(pattern)}`);
  return button;
}

async function importZip(zip: JSZip) {
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const input = container.querySelector<HTMLInputElement>('#vault-import-file');
  expect(input).toBeTruthy();
  const file = new File([bytes as BlobPart], 'vault.zip', { type: 'application/zip' });
  Object.defineProperty(input!, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input!.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

const sampleZip = (withNotes = true) => {
  const zip = new JSZip();
  if (withNotes) {
    zip.file(
      'Notes/Alpha.md',
      '---\ntitle: Alpha\ntags: [imported]\n---\n# Alpha\n\nLinks [[Beta]] and #inline-tag.\n\n![[img.png]]',
    );
    zip.file('Notes/Beta.md', '# Beta\n\nBeta body.');
    zip.file('Shared Note.md', '# Shared Note\n\nShared collision.');
  }
  zip.file('img.png', TINY_PNG);
  zip.file('Broken.md', '---\ntitle: [broken\n---\nBody');
  zip.file('.obsidian/app.json', '{"private":true}');
  return zip;
};

describe('InteropSettings UI', () => {
  beforeEach(async () => {
    await resetGooshDb();
    resetSearchIndexForTests();
    await clearKnowledgeForTests();
    await deleteSharedCollabDbForTests();
    invokeMock.mockReset();
    downloadedNames = [];
    requestedBlobSizes = [];
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn((blob: Blob) => {
        requestedBlobSizes.push(blob.size);
        return `blob:interop-${requestedBlobSizes.length}`;
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    HTMLAnchorElement.prototype.click = function clickAnchor(this: HTMLAnchorElement) {
      downloadedNames.push(this.download);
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
  });

  it('imports a ZIP through conflict policy selection and reports summary counts', async () => {
    const existing = makeDoc('existing-alpha', 'Alpha', {
      content: '# Alpha\n\nExisting personal note.',
      fileName: 'alpha-existing.md',
    });
    await putDocumentDetails(
      existing,
      deriveNoteChapters(existing.id, existing.content ?? '', existing.title),
      [],
    );
    await putSharedNoteCache({
      id: 'shared-1',
      workspaceId: 'ws-1',
      workspaceName: 'Team',
      title: 'Shared Note',
      markdown: '# Shared Note',
      createdAt: 1,
      updatedAt: 1,
      canEdit: true,
      canComment: true,
      role: 'editor',
      snapshotSeq: 0,
      latestSeq: 0,
      appliedSeq: 0,
    });
    render([existing]);

    expect(container.textContent).toContain('Import Obsidian vault');
    expect(container.textContent).toContain('Quick capture');
    expect(buttonByText('Import Obsidian vault (ZIP)')).toBeTruthy();

    await importZip(sampleZip());
    await waitFor(() => container.textContent?.includes('Import Obsidian vault?') ?? false);
    expect(container.textContent).toContain('3 Markdown notes found');
    expect(container.textContent).toContain('2 conflicts with existing notes');
    expect(container.textContent).toContain('Alpha');
    expect(container.textContent).toContain('Shared Note');
    expect(container.textContent).toContain('Same title as an existing note');
    expect(container.textContent).toContain('Same title as a shared note');

    const skipRadio = container.querySelector<HTMLInputElement>(
      'input[name="vault-conflict-policy"][value="skip"]',
    );
    expect(skipRadio?.checked).toBe(true);
    const copyRadio = container.querySelector<HTMLInputElement>(
      'input[name="vault-conflict-policy"][value="copy"]',
    );
    act(() => copyRadio?.click());
    expect(copyRadio?.checked).toBe(true);
    act(() => buttonByText(/^Import 3 notes/).click());

    await waitFor(() => container.textContent?.includes('Import complete') ?? false);
    expect(container.textContent).toContain('1 new, 2 as copy, 0 overwritten');
    expect(container.textContent).toContain('1 referenced image attached');
    expect(container.textContent).toContain('1 error');
    expect(container.textContent).toContain('Broken.md');
    expect(container.textContent).toContain('Errors (1)');

    await waitFor(() => (useAppStore.getState().documents.length ?? 0) === 4);
    const docs = await listDocuments();
    expect(docs.map((doc) => doc.title).sort()).toEqual([
      'Alpha',
      'Alpha (2)',
      'Beta',
      'Shared Note (2)',
    ]);
    expect(docs.find((doc) => doc.id === existing.id)?.content).toContain(
      'Existing personal note.',
    );
    const importedAlpha = docs.find((doc) => doc.title === 'Alpha (2)');
    expect(importedAlpha?.tags).toContain('imported');
    expect(importedAlpha?.content).toContain('data:image/png;base64,');
  });

  it('shows a clear error for an empty vault ZIP with no Markdown notes', async () => {
    render([]);
    await importZip(sampleZip(false));
    await waitFor(() => container.textContent?.includes('No Markdown notes found') ?? false);
    expect(container.textContent).toContain('No Markdown notes found in this vault');
    expect(container.textContent).toContain('Files not imported');
    expect(container.textContent).toContain('.obsidian/app.json');
    expect(container.querySelector('input[name="vault-conflict-policy"]')).toBeNull();
  });

  it('exports only selected personal notes on the web and shows the summary', async () => {
    const alpha = makeDoc('note-alpha', 'Alpha Note', {
      content: `# Alpha Note\n\nUnique alpha marker.\n\n![Pixel](data:image/png;base64,${TINY_PNG_B64} "Attachments/img.png")`,
      tags: ['ideas'],
      fileName: 'Projects/Alpha Note.md',
    });
    const beta = makeDoc('note-beta', 'Beta Note', {
      content: `# Beta Note\n\nUnique beta marker. Link [[Alpha Note]].`,
      fileName: 'Beta Note.md',
    });
    const pdf = makeDoc('pdf-1', 'Field PDF', { format: 'pdf', fileName: 'field.pdf' });
    render([alpha, beta, pdf]);

    const checkboxes = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(checkboxes).toHaveLength(3);
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(true);
    expect(checkboxes[2].checked).toBe(false);
    expect(container.textContent).toContain('2 Markdown notes will be exported');

    // Uncheck Beta so only Alpha exports.
    act(() => checkboxes[1].click());
    expect(container.textContent).toContain('1 Markdown note will be exported');
    act(() => buttonByText('Export Obsidian vault (ZIP)').click());
    await waitFor(() => container.textContent?.includes('Vault exported') ?? false);
    expect(container.textContent).toContain('1 note');
    expect(container.textContent).toContain('1 attachment');
    expect(container.textContent).toContain('Projects/Alpha Note.md');
    expect(container.textContent).toContain('Attachments/img.png');
    expect(container.textContent).not.toContain('Beta Note.md');
    expect(downloadedNames).toEqual(['goosh-vault.zip']);
    expect(requestedBlobSizes[0]).toBeGreaterThan(0);
  });

  it('skips selected non-Markdown documents and reports them in the export summary', async () => {
    const note = makeDoc('note-a', 'Alpha', { content: '# Alpha' });
    const pdf = makeDoc('pdf-a', 'Field PDF', { format: 'pdf', fileName: 'field.pdf' });
    render([note, pdf]);
    const pdfCheckbox = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][1];
    act(() => pdfCheckbox.click());
    expect(container.textContent).toContain('1 non-Markdown selection will be skipped');
    act(() => buttonByText('Export Obsidian vault (ZIP)').click());
    await waitFor(() => container.textContent?.includes('Vault exported') ?? false);
    expect(container.textContent).toContain('1 note');
    expect(container.textContent).toContain('1 skipped');
    expect(container.textContent).toContain('Field PDF (PDF): Only Markdown notes export');
  });

  it('uses native folder controls on desktop and writes through the guarded command', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {},
    });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'quick_capture_status') {
        return {
          accelerator: 'CommandOrControl+Shift+Space',
          defaultAccelerator: 'CommandOrControl+Shift+Space',
          registered: true,
          error: null,
          platform: 'macos',
          available: true,
        };
      }
      if (command === 'export_vault_folder') {
        return {
          directory: '/Users/ada/Documents/Goosh Vault',
          folderName: 'Goosh Vault',
          fileCount: 1,
          totalBytes: 30,
          files: ['Alpha.md'],
        };
      }
      return null;
    });
    render([makeDoc('note-a', 'Alpha', { content: '# Alpha\n\nBody' })]);
    await waitFor(() => container.textContent?.includes('Global shortcut active') ?? false);
    expect(container.textContent).toContain('Import Obsidian vault folder');
    expect(container.querySelector('#vault-import-file')).toBeNull();
    expect(buttonByText('Export Obsidian vault to folder')).toBeTruthy();
    act(() => buttonByText('Export Obsidian vault to folder').click());
    await waitFor(() => container.textContent?.includes('Vault exported') ?? false);
    expect(container.textContent).toContain('/Users/ada/Documents/Goosh Vault');
    expect(invokeMock).toHaveBeenCalledWith(
      'export_vault_folder',
      expect.objectContaining({ filesInput: expect.any(Array) }),
    );
  });

  it('validates and updates the desktop global shortcut in Settings', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {},
    });
    let accelerator = 'CommandOrControl+Shift+Space';
    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'quick_capture_status') {
        return {
          accelerator,
          defaultAccelerator: 'CommandOrControl+Shift+Space',
          registered: true,
          error: null,
          platform: 'macos',
          available: true,
        };
      }
      if (command === 'quick_capture_set_shortcut') {
        const requested = String(args?.accelerator ?? '');
        if (requested === 'Shift+Space') {
          throw 'Could not register “Shift+Space” (invalid). The previous shortcut is still active.';
        }
        accelerator = requested;
        return {
          accelerator,
          defaultAccelerator: 'CommandOrControl+Shift+Space',
          registered: true,
          error: null,
          platform: 'macos',
          available: true,
        };
      }
      if (command === 'quick_capture_reset_shortcut') {
        accelerator = 'CommandOrControl+Shift+Space';
        return {
          accelerator,
          defaultAccelerator: 'CommandOrControl+Shift+Space',
          registered: true,
          error: null,
          platform: 'macos',
          available: true,
        };
      }
      return null;
    });
    render([]);
    await waitFor(() => container.textContent?.includes('Global shortcut active') ?? false);
    const input = container.querySelector<HTMLInputElement>('#quick-capture-shortcut')!;
    expect(input.value).toBe('CommandOrControl+Shift+Space');
    act(() => setNativeValue(input, 'Shift+Space'));
    act(() => buttonByText('Apply shortcut').click());
    await waitFor(() => container.textContent?.includes('previous shortcut is still active') ?? false);
    expect(invokeMock).toHaveBeenCalledWith('quick_capture_set_shortcut', {
      accelerator: 'Shift+Space',
    });
    expect(input.value).toBe('CommandOrControl+Shift+Space');

    act(() => setNativeValue(input, 'CommandOrControl+Shift+N'));
    act(() => buttonByText('Apply shortcut').click());
    await waitFor(() => container.textContent?.includes('Global shortcut saved') ?? false);
    expect(input.value).toBe('CommandOrControl+Shift+N');
    expect(container.textContent).toContain('Global shortcut active: Cmd + Shift + N');

    act(() => buttonByText('Reset to default').click());
    await waitFor(() => container.textContent?.includes('Global shortcut reset') ?? false);
    expect(input.value).toBe('CommandOrControl+Shift+Space');
  });

  it('can cancel a large import after progress starts', async () => {
    const zip = new JSZip();
    for (let index = 0; index < 30; index += 1) {
      zip.file(`Notes/Note ${index}.md`, `# Note ${index}\n\nBody ${index}.`);
    }
    render([]);
    await importZip(zip);
    await waitFor(() => container.textContent?.includes('Import Obsidian vault?') ?? false);
    act(() => buttonByText(/^Import 30 notes/).click());
    await waitFor(() => container.textContent?.includes('Saving') ?? false);
    const cancel = buttonByText('Cancel import');
    act(() => cancel.click());
    await waitFor(() => container.textContent?.includes('Import cancelled') ?? false);
    const docs = await listDocuments();
    expect(docs.length).toBeLessThan(30);
    expect(docs.length).toBeGreaterThan(0);
  });
});
