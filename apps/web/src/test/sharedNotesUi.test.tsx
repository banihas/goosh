// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../state/store';
import { SharedNotePage } from '../pages/SharedNotePage';
import { WorkspaceDetailPage } from '../pages/WorkspaceDetailPage';
import { SearchPage } from '../pages/SearchPage';
import { PublishPage } from '../pages/PublishPage';
import {
  resetWorkspacesGatewayForTests,
  setWorkspacesGatewayForTests,
  WorkspacesException,
  type WorkspaceDetail,
  type WorkspaceRole,
  type WorkspacesGateway,
  type WorkspaceSummary,
} from '../lib/workspaces';
import {
  resetSharedNotesGatewayForTests,
  setSharedNotesGatewayForTests,
} from '../lib/collab/rpc';
import {
  setSharedRealtimeProviderForTests,
  type SharedRealtimeProvider,
} from '../lib/collab/realtime';
import { deriveSharedNoteBlocks } from '../lib/collab/blocks';
import { SharedNoteSession } from '../lib/collab/session';
import {
  deleteSharedCollabDbForTests,
  getSharedNoteCache,
} from '../lib/collab/localStore';
import { upsertSharedNoteCache } from '../lib/collab/cache';
import { setSharedClientIdForTests } from '../lib/collab/clientId';
import { resetWebSearchIndexForTests } from '../lib/search/webIndex';
import { resetGooshDb } from '../lib/storage';
import type { EntitlementSummary } from '../lib/sync/entitlement';
import { DEFAULT_APP_SETTINGS } from '../types';
import { FakeRealtimeBus, FakeSharedServer } from './helpers/sharedFakes';

vi.mock('../components/SharedNoteEditor', async () => {
  const React = await import('react');
  const MockEditor = ({
    session,
    canEdit,
    label,
    onSelectionChange,
  }: {
    session: SharedNoteSession;
    canEdit: boolean;
    label: string;
    onSelectionChange?: (info: {
      anchor: number;
      head: number;
      line: number;
      selectedText: string;
    }) => void;
  }) => {
    const snapshot = React.useSyncExternalStore(
      (callback: () => void) => session.subscribe(callback),
      () => session.getSnapshot(),
      () => session.getSnapshot(),
    );
    const callbackRef = React.useRef(onSelectionChange);
    callbackRef.current = onSelectionChange;
    React.useEffect(() => {
      callbackRef.current?.({ anchor: 0, head: 0, line: 1, selectedText: '' });
    }, [session]);
    return React.createElement('textarea', {
      'aria-label': label,
      readOnly: !canEdit,
      'data-readonly': canEdit ? 'false' : 'true',
      value: snapshot.markdown,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
        if (canEdit) session.replaceLocalMarkdown(event.target.value);
      },
      onSelect: (event: React.SyntheticEvent<HTMLTextAreaElement>) => {
        const element = event.currentTarget;
        const before = element.value.slice(0, element.selectionStart);
        callbackRef.current?.({
          anchor: element.selectionStart,
          head: element.selectionEnd,
          line: before.split('\n').length,
          selectedText: element.value.slice(element.selectionStart, element.selectionEnd),
        });
      },
    });
  };
  return { SharedNoteEditor: MockEditor, default: MockEditor };
});

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const WS = '11111111-1111-4111-8111-111111111111';
const ALICE = 'alice';
const BOB = 'bob';
const NOW = Date.parse('2026-12-27T12:00:00.000Z');
const NO_REALTIME_PROVIDER: SharedRealtimeProvider = {
  createChannel: () => null,
};
const SYNC_ENTITLEMENT: EntitlementSummary = {
  hosted: true,
  tier: 'sync',
  status: 'active',
  syncEnabled: true,
  askEnabled: false,
  currentPeriodEnd: NOW + 20 * 86_400_000,
  graceUntil: null,
  canceledAt: null,
  hasBillingAccount: true,
  hasSubscription: true,
  updatedAt: NOW,
};

let roots: Root[] = [];
let containers: HTMLElement[] = [];
let sessions: SharedNoteSession[] = [];

class FakeWorkspaceTransport implements WorkspacesGateway {
  detail: WorkspaceDetail | null = null;
  error: WorkspacesException | null = null;
  calls: Array<{ method: string; args: unknown[] }> = [];

  async getWorkspace(workspaceId: string): Promise<WorkspaceDetail> {
    this.calls.push({ method: 'getWorkspace', args: [workspaceId] });
    if (this.error) throw this.error;
    if (!this.detail) throw new WorkspacesException('Missing', 'not_found', 404);
    return {
      workspace: { ...this.detail.workspace },
      members: this.detail.members.map((member) => ({ ...member })),
      invitations: this.detail.invitations.map((invitation) => ({ ...invitation })),
    };
  }

  async createWorkspace(): Promise<WorkspaceSummary> {
    throw new WorkspacesException('nope', 'request_failed');
  }
  async listWorkspaces(): Promise<WorkspaceSummary[]> {
    return this.detail ? [this.detail.workspace] : [];
  }
  async listMembers(workspaceId: string): Promise<WorkspaceDetail> {
    return this.getWorkspace(workspaceId);
  }
  async createInvitation(): Promise<never> {
    throw new WorkspacesException('nope', 'request_failed');
  }
  async listInvitations(): Promise<never> {
    throw new WorkspacesException('nope', 'request_failed');
  }
  async revokeInvitation(): Promise<never> {
    throw new WorkspacesException('nope', 'request_failed');
  }
  async acceptInvitation(): Promise<never> {
    throw new WorkspacesException('nope', 'request_failed');
  }
  async updateMemberRole(): Promise<never> {
    throw new WorkspacesException('nope', 'request_failed');
  }
  async removeMember(): Promise<void> {
    throw new WorkspacesException('nope', 'request_failed');
  }
  async renameWorkspace(): Promise<never> {
    throw new WorkspacesException('nope', 'request_failed');
  }
  async deleteWorkspace(): Promise<void> {
    throw new WorkspacesException('nope', 'request_failed');
  }
  async updateDisplayName(): Promise<never> {
    throw new WorkspacesException('nope', 'request_failed');
  }
}

function workspaceDetail(role: WorkspaceRole, name = 'Team Notes'): WorkspaceDetail {
  return {
    workspace: {
      id: WS,
      name,
      kind: 'shared',
      ownerId: ALICE,
      role,
      isOwner: role === 'owner',
      hostActive: true,
      memberCount: 3,
      createdAt: NOW,
      updatedAt: NOW,
    },
    members: [
      { userId: ALICE, displayName: 'Alice Host', role: 'owner', isYou: true, joinedAt: NOW },
      { userId: BOB, displayName: 'Bob Editor', role: 'editor', isYou: false, joinedAt: NOW },
    ],
    invitations: [],
  };
}

function setupStore(signedIn = true, email = 'alice@example.com'): void {
  useAppStore.setState({
    documents: [],
    collections: [],
    collectionDocuments: [],
    settings: DEFAULT_APP_SETTINGS,
    syncUi: {
      ...useAppStore.getState().syncUi,
      configured: true,
      hostedCloud: true,
      signedIn,
      loading: false,
      entitlementLoading: false,
      email,
      entitlement: SYNC_ENTITLEMENT,
    },
  });
}

function setupServer(roles: Record<string, WorkspaceRole>): FakeSharedServer {
  const server = new FakeSharedServer();
  server.addWorkspace(WS, { alice: 'editor', bob: 'editor', ...roles });
  server.profiles.set(ALICE, 'Alice Host');
  server.profiles.set(BOB, 'Bob Editor');
  server.profiles.set('carol', 'Carol Commenter');
  server.profiles.set('dave', 'Dave Viewer');
  return server;
}

async function mount(
  path: string,
  routes: Array<{ path: string; element: React.ReactElement }>,
): Promise<HTMLElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(
          Routes,
          null,
          ...routes.map((route) =>
            createElement(Route, {
              key: route.path,
              path: route.path,
              element: route.element,
            }),
          ),
        ),
      ),
    );
    await Promise.resolve();
  });
  roots.push(root);
  containers.push(container);
  return container;
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 4000,
): Promise<void> {
  const started = Date.now();
  while (true) {
    if (await check()) return;
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 10);
      await promise;
    });
  }
}

function textOf(container: HTMLElement): string {
  return container.textContent ?? '';
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement | null {
  return (
    Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
      (button.textContent ?? '').trim().includes(text),
    ) ?? null
  );
}

function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

function setControlValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

async function click(element: Element | null): Promise<void> {
  if (!element) throw new Error('Expected element to click');
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

async function changeValue(
  element: HTMLInputElement | HTMLTextAreaElement | null,
  value: string,
): Promise<void> {
  if (!element) throw new Error('Expected input');
  await act(async () => {
    setControlValue(element, value);
    await Promise.resolve();
  });
}

beforeEach(async () => {
  roots = [];
  containers = [];
  sessions = [];
  setSharedClientIdForTests('ui-client');
  resetWebSearchIndexForTests();
  resetSharedNotesGatewayForTests();
  resetWorkspacesGatewayForTests();
  setSharedRealtimeProviderForTests(NO_REALTIME_PROVIDER);
  await deleteSharedCollabDbForTests();
  await resetGooshDb();
  setupStore();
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
    },
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(async () => {
  for (const root of roots) {
    await act(async () => root.unmount());
  }
  roots = [];
  for (const container of containers) container.remove();
  containers = [];
  for (const session of sessions) {
    await session.dispose().catch(() => undefined);
  }
  sessions = [];
  setSharedRealtimeProviderForTests(NO_REALTIME_PROVIDER);
  resetSharedNotesGatewayForTests();
  resetWorkspacesGatewayForTests();
  setSharedClientIdForTests(null);
  resetWebSearchIndexForTests();
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 15);
    await promise;
  });
  await deleteSharedCollabDbForTests();
  await resetGooshDb();
});

async function createSession(
  server: FakeSharedServer,
  noteId: string,
  options: {
    actor?: string;
    userId?: string;
    displayName?: string;
    clientId?: string;
    realtimeProvider?: FakeRealtimeBus | null;
  } = {},
): Promise<SharedNoteSession> {
  const session = new SharedNoteSession({
    workspaceId: WS,
    workspaceName: 'Team Notes',
    noteId,
    userId: options.userId ?? options.actor ?? ALICE,
    displayName: options.displayName ?? 'Bob Editor',
    clientId: options.clientId ?? 'headless-client',
    gateway: server.gatewayFor(options.actor ?? BOB),
    realtimeProvider: options.realtimeProvider ?? null,
    materializeDebounceMs: 5,
    compactionIdleMs: 60_000,
    retryBaseMs: 10,
  });
  sessions.push(session);
  await session.start();
  return session;
}

describe('shared notes workspace UI', () => {
  it('lists shared notes, creates one and opens the note route', async () => {
    const server = setupServer({ alice: 'owner', bob: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Launch Plan',
      markdown: '# Launch Plan\n\nBody',
      createdBy: BOB,
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('owner');
    setWorkspacesGatewayForTests(workspaces);
    setSharedNotesGatewayForTests(server.gatewayFor(ALICE));
    const container = await mount(`/workspaces/${WS}`, [
      { path: '/workspaces/:workspaceId', element: createElement(WorkspaceDetailPage) },
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    await waitFor(() => textOf(container).includes('Launch Plan'));
    expect(textOf(container)).toContain('Shared notes');
    const link = Array.from(container.querySelectorAll<HTMLAnchorElement>('a')).find(
      (anchor) => anchor.textContent?.includes('Launch Plan'),
    );
    expect(link?.getAttribute('href')).toBe(`/workspaces/${WS}/notes/${note.id}`);

    const titleInput = container.querySelector<HTMLInputElement>('#shared-note-new-title');
    await changeValue(titleInput, 'New Shared Note');
    await click(buttonByText(container, 'Create shared note'));
    await waitFor(() => server.notes.size === 2);
    await waitFor(() =>
      Array.from(container.querySelectorAll<HTMLInputElement>('input')).some(
        (input) => input.value === 'New Shared Note',
      ),
    );
    expect(server.notes.size).toBe(2);
  });

  it('renames and deletes shared notes from the workspace list with confirmations', async () => {
    const server = setupServer({ alice: 'owner' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Launch Plan',
      markdown: 'Body',
      createdBy: ALICE,
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('owner');
    setWorkspacesGatewayForTests(workspaces);
    setSharedNotesGatewayForTests(server.gatewayFor(ALICE));
    const container = await mount(`/workspaces/${WS}`, [
      { path: '/workspaces/:workspaceId', element: createElement(WorkspaceDetailPage) },
    ]);
    await waitFor(() => textOf(container).includes('Launch Plan'));

    await click(buttonByLabel(container, 'Rename shared note Launch Plan'));
    const renameInput = container.querySelector<HTMLInputElement>('#shared-note-rename-title');
    expect(renameInput).not.toBeNull();
    await changeValue(renameInput, 'Renamed Plan');
    await click(buttonByText(container, 'Save title'));
    await waitFor(() => server.notes.get(note.id)?.title === 'Renamed Plan');
    await waitFor(() => textOf(container).includes('Renamed Plan'));

    await click(buttonByLabel(container, 'Delete shared note Renamed Plan'));
    await waitFor(() => textOf(container).includes('Delete shared note'));
    await click(buttonByText(container, 'Delete shared note'));
    await waitFor(() => server.notes.get(note.id)?.deleted === true);
    await waitFor(() => container.querySelector('a.shared-note-link') === null);
    expect(await getSharedNoteCache(note.id)).toBeNull();
  });

  it('shows shared note lists read-only for viewers and commenters', async () => {
    const server = setupServer({ alice: 'viewer', bob: 'commenter' });
    server.seedNote({
      workspaceId: WS,
      title: 'Read Only Note',
      markdown: 'Body',
      createdBy: BOB,
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('viewer');
    setWorkspacesGatewayForTests(workspaces);
    setSharedNotesGatewayForTests(server.gatewayFor(ALICE));
    const container = await mount(`/workspaces/${WS}`, [
      { path: '/workspaces/:workspaceId', element: createElement(WorkspaceDetailPage) },
    ]);
    await waitFor(() => textOf(container).includes('Read Only Note'));
    expect(container.querySelector('#shared-note-new-title')).toBeNull();
    expect(container.querySelector('button[aria-label^="Rename shared note"]')).toBeNull();
    expect(container.querySelector('button[aria-label^="Delete shared note"]')).toBeNull();
    expect(textOf(container)).toContain('read-only access');
  });
});

describe('shared note editor UI', () => {
  it('edits live, saves titles, converges remote edits and shows presence', async () => {
    const server = setupServer({});
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Draft',
      markdown: '# Draft\n\nInitial body',
      createdBy: ALICE,
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('editor');
    setWorkspacesGatewayForTests(workspaces);
    const gateway = server.gatewayFor(ALICE);
    setSharedNotesGatewayForTests(gateway);
    const bus = new FakeRealtimeBus();
    setSharedRealtimeProviderForTests(bus);
    const bob = await createSession(server, note.id, {
      actor: BOB,
      clientId: 'bob-ui',
      realtimeProvider: bus,
    });

    const container = await mount(`/workspaces/${WS}/notes/${note.id}`, [
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    await waitFor(() => {
      const editor = container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Shared note Markdown editor"]',
      );
      return editor?.value === '# Draft\n\nInitial body' && textOf(container).includes('Synced');
    });
    await waitFor(() => textOf(container).includes('Bob Editor'));

    const editor = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Shared note Markdown editor"]',
    );
    await changeValue(editor, '# Draft\n\nEdited locally');
    await waitFor(() => server.markdownOf(note.id).includes('Edited locally'));

    const titleInput = container.querySelector<HTMLInputElement>('#shared-note-title');
    await changeValue(titleInput, 'Renamed Draft');
    await click(buttonByText(container, 'Save title'));
    await waitFor(() => server.notes.get(note.id)?.title === 'Renamed Draft');

    bob.replaceLocalMarkdown('# Draft\n\nEdited locally\n\nFrom Bob');
    await waitFor(() =>
      (container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Shared note Markdown editor"]',
      )?.value ?? '').includes('From Bob'),
    );
    await waitFor(() => textOf(container).includes('From Bob'));

    await bob.rename('Remote Title');
    await waitFor(() => server.notes.get(note.id)?.title === 'Remote Title');
    await waitFor(() => container.querySelector<HTMLInputElement>('#shared-note-title')?.value === 'Remote Title');

    // Preview is debounced and rendered as read-only Markdown.
    await waitFor(() =>
      Array.from(container.querySelectorAll('.shared-note-preview .markdown-preview p')).some(
        (paragraph) => paragraph.textContent?.includes('From Bob'),
      ),
    );
    await bob.close();
  });

  it('supports comments create/reply/resolve/delete for commenters', async () => {
    const server = setupServer({ alice: 'commenter', bob: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Comment Target',
      markdown: '# Heading\n\nFirst paragraph with detail.\n\nSecond paragraph.',
      createdBy: BOB,
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('commenter');
    setWorkspacesGatewayForTests(workspaces);
    setSharedNotesGatewayForTests(server.gatewayFor(ALICE));
    const container = await mount(`/workspaces/${WS}/notes/${note.id}`, [
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    await waitFor(() => {
      const editor = container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Shared note Markdown editor"]',
      );
      return editor?.readOnly === true && textOf(container).includes('Comment only');
    });

    const commentInput = container.querySelector<HTMLTextAreaElement>('#shared-new-comment');
    await changeValue(commentInput, 'Nice heading');
    await click(buttonByText(container, 'Add comment'));
    await waitFor(() => textOf(container).includes('Nice heading'));
    await waitFor(() => server.listComments(ALICE, note.id).length === 1);
    const created = server.listComments(ALICE, note.id)[0];
    expect(created.blockId).toBe(deriveSharedNoteBlocks('# Heading\n\nFirst paragraph with detail.\n\nSecond paragraph.')[0].blockId);

    await click(buttonByText(container, 'Reply'));
    const replyInput = container.querySelector<HTMLTextAreaElement>(
      `textarea#shared-reply-${created.id}`,
    );
    await changeValue(replyInput, 'Thanks, agreed');
    await click(buttonByText(container, 'Post reply'));
    await waitFor(() => textOf(container).includes('Thanks, agreed'));

    await click(buttonByText(container, 'Resolve'));
    await waitFor(() => server.listComments(ALICE, note.id)[0]?.resolved === true);
    await waitFor(() => textOf(container).includes('Reopen'));

    await click(buttonByLabel(container, 'Delete thread by Alice Host'));
    await waitFor(() => server.listComments(ALICE, note.id).length === 0);
    await waitFor(() => !textOf(container).includes('Nice heading'));
  });

  it('shows anchor-changed fallback and jumps/highlights anchored blocks', async () => {
    const server = setupServer({ alice: 'editor' });
    const markdown = '# Heading\n\nFirst paragraph.\n\nSecond paragraph.';
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Anchors',
      markdown,
      createdBy: ALICE,
    });
    const blocks = deriveSharedNoteBlocks(markdown);
    const second = blocks.find((block) => block.text === 'Second paragraph.');
    expect(second).toBeTruthy();
    server.createComment(ALICE, {
      noteId: note.id,
      body: 'Valid anchor thread',
      blockId: second?.blockId ?? null,
      quote: 'Second paragraph.',
    });
    server.createComment(ALICE, {
      noteId: note.id,
      body: 'Stale anchor thread',
      blockId: 'missing-block-id',
      quote: 'Old quoted text',
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('editor');
    setWorkspacesGatewayForTests(workspaces);
    setSharedNotesGatewayForTests(server.gatewayFor(ALICE));
    const container = await mount(`/workspaces/${WS}/notes/${note.id}`, [
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    await waitFor(() => textOf(container).includes('Stale anchor thread'));
    expect(textOf(container)).toContain('Anchor changed');
    expect(textOf(container)).toContain('Old quoted text');

    await waitFor(() =>
      Array.from(container.querySelectorAll('.markdown-preview p')).some(
        (p) => p.textContent === 'Second paragraph.',
      ),
    );
    const validButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button.shared-comment-anchor'),
    ).find((button) => button.textContent?.includes('Second paragraph.'));
    await click(validButton ?? null);
    const target = container.querySelector<HTMLElement>(
      `.markdown-preview [data-block-id="${second?.blockId}"]`,
    );
    expect(target?.classList.contains('shared-block-highlight')).toBe(true);
  });

  it('gates viewers to read-only and hides comment actions', async () => {
    const server = setupServer({ alice: 'viewer', bob: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Viewer Note',
      markdown: '# Viewer\n\nRead me',
      createdBy: BOB,
    });
    server.createComment(BOB, {
      noteId: note.id,
      body: 'Existing thread',
      blockId: deriveSharedNoteBlocks('# Viewer\n\nRead me')[0].blockId,
      quote: 'Viewer',
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('viewer');
    setWorkspacesGatewayForTests(workspaces);
    setSharedNotesGatewayForTests(server.gatewayFor(ALICE));
    const container = await mount(`/workspaces/${WS}/notes/${note.id}`, [
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    await waitFor(() => {
      const editor = container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Shared note Markdown editor"]',
      );
      return editor?.readOnly === true && textOf(container).includes('View only');
    });
    await waitFor(() => textOf(container).includes('Existing thread'));
    expect(textOf(container)).toContain('Existing thread');
    expect(container.querySelector('#shared-new-comment')).toBeNull();
    expect(buttonByText(container, 'Reply')).toBeNull();
    expect(buttonByText(container, 'Resolve')).toBeNull();
    expect(buttonByText(container, 'Delete')).toBeNull();
    expect(textOf(container)).toContain('Viewers can read comments');
  });

  it('shows offline status, keeps local edits, and syncs after retry', async () => {
    const server = setupServer({ alice: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Offline UI',
      markdown: 'Online body',
      createdBy: ALICE,
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('editor');
    setWorkspacesGatewayForTests(workspaces);
    const gateway = server.gatewayFor(ALICE);
    setSharedNotesGatewayForTests(gateway);
    const container = await mount(`/workspaces/${WS}/notes/${note.id}`, [
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    await waitFor(() => textOf(container).includes('Synced'));
    gateway.offline = true;
    const editor = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Shared note Markdown editor"]',
    );
    await changeValue(editor, 'Offline body edit');
    await waitFor(() => textOf(container).includes('Offline — edits saved locally'));
    expect(server.markdownOf(note.id)).toBe('Online body');
    gateway.offline = false;
    await click(buttonByText(container, 'Retry sync'));
    await waitFor(() => textOf(container).includes('Synced'));
    await waitFor(() => server.markdownOf(note.id) === 'Offline body edit');
  });

  it('handles deleted notes and access loss while open', async () => {
    const server = setupServer({ alice: 'editor' });
    const deletedNote = server.seedNote({
      workspaceId: WS,
      title: 'Soon Deleted',
      markdown: 'Body',
      createdBy: ALICE,
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('editor');
    setWorkspacesGatewayForTests(workspaces);
    setSharedNotesGatewayForTests(server.gatewayFor(ALICE));
    const container = await mount(`/workspaces/${WS}/notes/${deletedNote.id}`, [
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    await waitFor(() => textOf(container).includes('Synced'));
    await waitFor(async () => (await getSharedNoteCache(deletedNote.id)) !== null);
    server.deleteNote(ALICE, deletedNote.id);
    const editor = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Shared note Markdown editor"]',
    );
    await changeValue(editor, 'Trigger append after delete');
    await waitFor(() => textOf(container).includes('This note was deleted'));
    expect(await getSharedNoteCache(deletedNote.id)).toBeNull();
  });

  it('shows denied state and clears cache when membership is revoked while open', async () => {
    const server = setupServer({ alice: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Revoked note',
      markdown: 'Body',
      createdBy: ALICE,
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.detail = workspaceDetail('editor');
    setWorkspacesGatewayForTests(workspaces);
    setSharedNotesGatewayForTests(server.gatewayFor(ALICE));
    const container = await mount(`/workspaces/${WS}/notes/${note.id}`, [
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    await waitFor(() => textOf(container).includes('Synced'));
    await waitFor(async () => (await getSharedNoteCache(note.id)) !== null);
    server.setRole(WS, ALICE, null);
    const editor = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Shared note Markdown editor"]',
    );
    await changeValue(editor, 'Trigger append after revoke');
    await waitFor(() => textOf(container).includes('You no longer have access'));
    expect(await getSharedNoteCache(note.id)).toBeNull();
  });

  it('shows sign-in prompt, host-paused state, and purges cache on access denial', async () => {
    setupStore(false);
    const signedOut = await mount(`/workspaces/${WS}/notes/n1`, [
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    expect(textOf(signedOut)).toContain('Sign in to open this shared note');

    setupStore(true);
    await upsertSharedNoteCache({
      id: 'cached-n1',
      workspaceId: WS,
      workspaceName: 'Team Notes',
      title: 'Cached Note',
      markdown: 'Cached body',
      createdAt: 1,
      updatedAt: 2,
      canEdit: true,
      canComment: true,
      role: 'editor',
      snapshotSeq: 0,
      latestSeq: 1,
      appliedSeq: 1,
    });
    const workspaces = new FakeWorkspaceTransport();
    workspaces.error = new WorkspacesException(
      'This shared workspace is paused.',
      'host_inactive',
      403,
    );
    setWorkspacesGatewayForTests(workspaces);
    const paused = await mount(`/workspaces/${WS}/notes/cached-n1`, [
      {
        path: '/workspaces/:workspaceId/notes/:noteId',
        element: createElement(SharedNotePage),
      },
    ]);
    await waitFor(() => textOf(paused).includes('Workspace paused'));
    expect(await getSharedNoteCache('cached-n1')).toBeNull();
  });
});

describe('shared notes in search and publish selection', () => {
  it('shows shared search hits with a Shared badge and workspace label', async () => {
    setupStore();
    await upsertSharedNoteCache({
      id: 'shared-search-1',
      workspaceId: WS,
      workspaceName: 'Team Notes',
      title: 'Shared Search Note',
      markdown: 'A unique narwhal passage for search.',
      createdAt: 1,
      updatedAt: 2,
      canEdit: false,
      canComment: true,
      role: 'commenter',
      snapshotSeq: 0,
      latestSeq: 1,
      appliedSeq: 1,
    });
    const container = await mount('/search', [
      { path: '/search', element: createElement(SearchPage) },
    ]);
    await waitFor(() =>
      container.querySelector<HTMLInputElement>('#library-search-input') !== null,
    );
    const input = container.querySelector<HTMLInputElement>('#library-search-input');
    await changeValue(input, 'narwhal');
    await waitFor(() => textOf(container).includes('Shared Search Note'));
    const link = Array.from(container.querySelectorAll<HTMLAnchorElement>('a')).find((anchor) =>
      anchor.textContent?.includes('Shared Search Note'),
    );
    expect(link?.getAttribute('href')).toBe(`/workspaces/${WS}/notes/shared-search-1`);
    expect(textOf(container)).toContain('Shared');
    expect(textOf(container)).toContain('Team Notes');
  });

  it('lists accessible shared notes in the static publish selection', async () => {
    setupStore();
    await upsertSharedNoteCache({
      id: 'shared-publish-1',
      workspaceId: WS,
      workspaceName: 'Team Notes',
      title: 'Publishable Shared Note',
      markdown: '# Publishable\n\nShared export body.',
      createdAt: 1,
      updatedAt: 2,
      canEdit: true,
      canComment: true,
      role: 'editor',
      snapshotSeq: 0,
      latestSeq: 1,
      appliedSeq: 1,
    });
    const container = await mount('/publish', [
      { path: '/publish', element: createElement(PublishPage) },
    ]);
    await waitFor(() => textOf(container).includes('Publishable Shared Note'));
    expect(textOf(container)).toContain('Shared notes');
    expect(textOf(container)).toContain('Team Notes');
    const label = Array.from(container.querySelectorAll('label.publish-check')).find(
      (element) => element.textContent?.includes('Publishable Shared Note'),
    );
    const checkbox =
      label?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? null;
    expect(checkbox).not.toBeNull();
    await click(checkbox);
    await waitFor(() => checkbox?.checked === true);
    await waitFor(() =>
      Array.from(container.querySelectorAll('dd')).some(
        (element) => element.textContent?.replace(/\s+/g, ' ').trim() === '1 of 1',
      ),
    );
  });
});
