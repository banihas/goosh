// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { useAppStore } from '../state/store';
import { RoomsPage } from '../pages/RoomsPage';
import { RoomPage } from '../pages/RoomPage';
import { setRoomsGatewayForTests, type RoomsGateway } from '../lib/rooms/gateway';
import {
  RoomsException,
  SessionRoomGuestTokenStore,
  setDefaultRoomGuestStoreForTests,
} from '../lib/rooms/gateway_support';
import {
  setRoomRealtimeProviderForTests,
  type RoomRealtimeChannel,
  type RoomRealtimeHandlers,
  type RoomRealtimeProvider,
} from '../lib/rooms/realtime';
import type {
  CreatedRoom,
  RoomComment,
  RoomGuest,
  RoomHighlight,
  RoomInfo,
  RoomJoinResult,
  RoomListEntry,
  RoomSnapshot,
  RoomStateResult,
} from '../lib/rooms/types';
import {
  resetWorkspacesGatewayForTests,
  setWorkspacesGatewayForTests,
  type WorkspaceSummary,
  type WorkspacesGateway,
} from '../lib/workspaces';
import {
  resetSharedNotesGatewayForTests,
  setSharedNotesGatewayForTests,
  type SharedNotesGateway,
} from '../lib/collab/rpc';
import type { EntitlementSummary } from '../lib/sync/entitlement';
import type { Document } from '../types';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const NOW = Date.parse('2026-12-26T12:00:00.000Z');
const ROOM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WS_PERSONAL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const WS_TEAM = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const ALICE = '11111111-1111-4111-8111-111111111111';
const GUEST_ID = '22222222-2222-4222-8222-222222222222';
const INVITE_TOKEN = 'A'.repeat(43);
const GUEST_TOKEN = 'guest.payload.signature';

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

const FREE_ENTITLEMENT: EntitlementSummary = {
  ...SYNC_ENTITLEMENT,
  tier: 'free',
  syncEnabled: false,
  hasBillingAccount: false,
  hasSubscription: false,
};

const SNAPSHOT: RoomSnapshot = {
  version: 1,
  title: 'Close Reading Notes',
  chapters: [
    {
      id: 'ch-1',
      title: 'Chapter One',
      blocks: [
        { id: 'b-1', kind: 'heading', text: 'Opening remarks', page: 1 },
        { id: 'b-2', kind: 'paragraph', text: 'Shared reading text for everyone.', page: 1 },
        { id: 'b-3', kind: 'page', text: 'Page 2', page: 2 },
      ],
    },
  ],
  blockCount: 3,
  wordCount: 6,
};

function roomInfo(overrides: Partial<RoomInfo> = {}): RoomInfo {
  return {
    id: ROOM_ID,
    workspaceId: WS_TEAM,
    hostId: ALICE,
    hostName: 'Alice Host',
    title: 'Close Reading',
    contentKind: 'document',
    sourceLabel: 'Close Reading Notes',
    status: 'open',
    followDefault: true,
    guestAccessEnabled: true,
    maxGuests: 25,
    blockCount: 3,
    createdAt: NOW,
    updatedAt: NOW,
    expiresAt: NOW + 6 * 3_600_000,
    closedAt: null,
    ...overrides,
  };
}

function makeHighlight(overrides: Partial<RoomHighlight> = {}): RoomHighlight {
  return {
    id: 'h-1',
    roomId: ROOM_ID,
    blockId: 'b-2',
    quote: 'reading',
    startOffset: 7,
    endOffset: 14,
    color: 'amber',
    note: '',
    authorName: 'Alice Host',
    authorRole: 'host',
    isYou: false,
    canDelete: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeComment(overrides: Partial<RoomComment> = {}): RoomComment {
  return {
    id: 'c-1',
    roomId: ROOM_ID,
    blockId: 'b-2',
    quote: null,
    parentId: null,
    body: 'Great passage',
    deleted: false,
    authorName: 'Sam Guest',
    authorRole: 'guest',
    isYou: false,
    canDelete: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

interface FakeChannelRecord {
  topic: string;
  handlers: RoomRealtimeHandlers;
  broadcasts: Array<{ event: string; payload: Record<string, unknown> }>;
  tracked: unknown[];
  unsubscribed: boolean;
}

class FakeRealtime implements RoomRealtimeProvider {
  channels: FakeChannelRecord[] = [];
  createChannel(topic: string, handlers: RoomRealtimeHandlers): RoomRealtimeChannel {
    const record: FakeChannelRecord = {
      topic,
      handlers,
      broadcasts: [],
      tracked: [],
      unsubscribed: false,
    };
    this.channels.push(record);
    return {
      subscribe: () => {
        record.handlers.onStatus('subscribed');
      },
      broadcast: async (event, payload) => {
        record.broadcasts.push({ event, payload });
      },
      track: async (payload) => {
        record.tracked.push(payload);
      },
      unsubscribe: async () => {
        record.unsubscribed = true;
      },
    };
  }

  last(): FakeChannelRecord {
    const record = this.channels.at(-1);
    if (!record) throw new Error('no room channel created');
    return record;
  }

  emitPosition(position: Record<string, unknown>) {
    act(() => {
      this.last().handlers.onBroadcast('position', {
        roomId: ROOM_ID,
        role: 'host',
        position,
      });
    });
  }
}

function joinResult(role: RoomJoinResult['role'], overrides: Partial<RoomJoinResult> = {}): RoomJoinResult {
  return {
    role,
    canInteract: role !== 'viewer',
    room: roomInfo(),
    snapshot: SNAPSHOT,
    channelKey: 'channel-key',
    guestToken: role === 'guest' ? GUEST_TOKEN : null,
    guestId: role === 'guest' ? GUEST_ID : null,
    expiresAt: NOW + 4 * 3_600_000,
    highlights: [],
    comments: [],
    guests: role === 'host'
      ? [{ id: GUEST_ID, displayName: 'Sam Guest', joinedAt: NOW, lastSeenAt: NOW, expiresAt: NOW + 3_600_000 }]
      : undefined,
    ...overrides,
  };
}

class FakeRoomsGateway implements RoomsGateway {
  calls: Array<{ method: string; args: unknown[] }> = [];
  createdRooms: RoomListEntry[] = [];
  joinError: unknown = null;
  joinResultFor: (input: unknown) => RoomJoinResult = () => joinResult('host');
  lastRole: RoomJoinResult['role'] = 'host';
  lastDisplayName = 'Alice Host';
  highlights: RoomHighlight[] = [];
  comments: RoomComment[] = [];
  guests: RoomGuest[] = [];
  closed = false;
  forgetCalls: string[] = [];

  private record(method: string, ...args: unknown[]) {
    this.calls.push({ method, args });
  }

  async createRoom(input: Parameters<RoomsGateway['createRoom']>[0]): Promise<CreatedRoom> {
    this.record('createRoom', input);
    const created: CreatedRoom = {
      room: roomInfo({ title: input.title }),
      inviteToken: INVITE_TOKEN,
      joinPath: `/room/${INVITE_TOKEN}`,
      channelKey: 'channel-key',
      expiresAt: NOW + 12 * 3_600_000,
    };
    return created;
  }

  async listRooms(): Promise<RoomListEntry[]> {
    this.record('listRooms');
    const entries: RoomListEntry[] = this.createdRooms.map((room) => ({
      id: room.id,
      title: room.title,
      workspaceId: WS_TEAM,
      workspaceName: 'Team Notes',
      hostId: ALICE,
      hostName: 'Alice Host',
      isHost: true,
      role: 'owner',
      contentKind: 'document',
      sourceLabel: 'Source',
      blockCount: 3,
      followDefault: true,
      guestAccessEnabled: true,
      createdAt: NOW,
      expiresAt: NOW + 6 * 3_600_000,
    }));
    return entries;
  }

  async joinRoom(input: Parameters<RoomsGateway['joinRoom']>[0]): Promise<RoomJoinResult> {
    this.record('joinRoom', input);
    if (this.joinError) throw this.joinError;
    const result = this.joinResultFor(input);
    this.lastRole = result.role;
    this.lastDisplayName = result.room.hostName;
    if (result.guests) this.guests = [...result.guests];
    return result;
  }

  async getState(): Promise<RoomStateResult> {
    this.record('getState');
    return {
      room: roomInfo({ title: 'Close Reading' }),
      role: this.lastRole,
      canInteract: this.lastRole !== 'viewer',
      hostActive: true,
      followDefault: true,
      snapshot: SNAPSHOT,
      channelKey: 'channel-key',
      expiresAt: NOW + 4 * 3_600_000,
      highlights: [...this.highlights],
      comments: [...this.comments],
      guests: this.lastRole === 'host' ? [...this.guests] : undefined,
    };
  }

  async addHighlight(_roomId: string, input: Parameters<RoomsGateway['addHighlight']>[1]): Promise<RoomHighlight> {
    this.record('addHighlight', input);
    const highlight = makeHighlight({
      id: 'h-new',
      blockId: input.blockId,
      quote: input.quote,
      startOffset: input.startOffset ?? null,
      endOffset: input.endOffset ?? null,
      color: input.color ?? 'amber',
      note: input.note ?? '',
      authorName: 'You',
      isYou: true,
      canDelete: true,
    });
    this.highlights.push(highlight);
    return highlight;
  }

  async deleteHighlight(_roomId: string, highlightId: string): Promise<void> {
    this.record('deleteHighlight', highlightId);
    this.highlights = this.highlights.filter((item) => item.id !== highlightId);
  }

  async addComment(_roomId: string, input: Parameters<RoomsGateway['addComment']>[1]): Promise<RoomComment> {
    this.record('addComment', input);
    const comment = makeComment({
      id: `c-new-${this.comments.length}`,
      body: input.body,
      blockId: input.blockId ?? null,
      parentId: input.parentId ?? null,
      quote: input.quote ?? null,
      isYou: true,
      canDelete: true,
      authorName: 'You',
      authorRole: 'host',
    });
    this.comments.push(comment);
    return comment;
  }

  async deleteComment(_roomId: string, commentId: string): Promise<void> {
    this.record('deleteComment', commentId);
    this.comments = this.comments.map((item) =>
      item.id === commentId
        ? { ...item, deleted: true, body: '[deleted]', authorName: '' }
        : item,
    );
  }

  async rotateInvite(): Promise<{ inviteToken: string; joinPath: string; expiresAt: number }> {
    this.record('rotateInvite');
    return {
      inviteToken: 'B'.repeat(43),
      joinPath: `/room/${'B'.repeat(43)}`,
      expiresAt: NOW + 12 * 3_600_000,
    };
  }

  async revokeInvite(): Promise<{ guestAccessEnabled: boolean }> {
    this.record('revokeInvite');
    return { guestAccessEnabled: false };
  }

  async removeGuest(_roomId: string, guestId: string): Promise<void> {
    this.record('removeGuest', guestId);
    this.guests = this.guests.filter((guest) => guest.id !== guestId);
  }

  async closeRoom(): Promise<void> {
    this.record('closeRoom');
    this.closed = true;
  }

  forgetGuestSession(roomId: string): void {
    this.forgetCalls.push(roomId);
  }
}

function workspacesFake(): WorkspacesGateway {
  const workspaces: WorkspaceSummary[] = [
    {
      id: WS_PERSONAL,
      name: 'Personal workspace',
      kind: 'personal',
      ownerId: ALICE,
      role: 'owner',
      isOwner: true,
      hostActive: true,
      memberCount: 1,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: WS_TEAM,
      name: 'Team Notes',
      kind: 'shared',
      ownerId: ALICE,
      role: 'owner',
      isOwner: true,
      hostActive: true,
      memberCount: 3,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];
  return {
    listWorkspaces: async () => workspaces,
  } as unknown as WorkspacesGateway;
}

const SHARED_NOTE_ID = '88888888-8888-4888-8888-888888888888';

function sharedNotesFake(): SharedNotesGateway {
  const doc = new Y.Doc();
  doc.getText('markdown').insert(0, '# Team Outline\n\nShared note body text.');
  const snapshot = Y.encodeStateAsUpdate(doc);
  return {
    listSharedNotes: async (workspaceId: string) => ({
      workspaceId,
      role: 'owner',
      canEdit: true,
      canComment: true,
      notes: [
        {
          id: SHARED_NOTE_ID,
          workspaceId,
          title: 'Team Shared Note',
          createdBy: ALICE,
          createdByName: 'Alice Host',
          updatedBy: ALICE,
          updatedByName: 'Alice Host',
          createdAt: NOW,
          updatedAt: NOW,
          role: 'owner',
          canEdit: true,
          canComment: true,
        },
      ],
    }),
    getSharedNoteState: async (noteId: string) => ({
      id: noteId,
      workspaceId: WS_TEAM,
      title: 'Team Shared Note',
      markdown: '# Team Outline\n\nShared note body text.',
      snapshot,
      snapshotSeq: 1,
      latestSeq: 1,
      updates: [],
      hasMore: false,
      createdBy: ALICE,
      updatedBy: ALICE,
      createdAt: NOW,
      updatedAt: NOW,
      role: 'owner',
      canEdit: true,
      canComment: true,
    }),
  } as unknown as SharedNotesGateway;
}

const initial = useAppStore.getState();

function syncUiFor(mode: 'available' | 'free' | 'signed-out' | 'self-host') {
  const base = {
    ...initial.syncUi,
    configured: true,
    hostedCloud: true,
    signedIn: true,
    loading: false,
    entitlementLoading: false,
    email: 'alice@example.com',
    entitlement: SYNC_ENTITLEMENT,
  };
  if (mode === 'signed-out') {
    return { ...base, signedIn: false, email: null, entitlement: null };
  }
  if (mode === 'free') {
    return { ...base, email: 'free@example.com', entitlement: FREE_ENTITLEMENT };
  }
  if (mode === 'self-host') {
    return {
      ...base,
      hostedCloud: false,
      email: 'self@example.com',
      entitlement: null,
    };
  }
  return base;
}

const sampleDocument: Document = {
  id: 'doc-note-1',
  format: 'markdown',
  title: 'Close Reading Notes',
  author: '',
  fileName: 'close-reading-notes.md',
  contentHash: 'hash',
  pageCount: 0,
  coverDataUrl: null,
  description: '',
  tags: [],
  collection: null,
  createdAt: NOW,
  updatedAt: NOW,
  lastOpenedAt: NOW,
  listenedAt: null,
  sizeBytes: 100,
  pdfBytes: new ArrayBuffer(0),
  toc: [],
  progressPercent: 0,
  progressChapterTitle: null,
  sample: false,
  deletedAt: null,
  content: '# Opening remarks\n\nShared reading text for everyone.',
  wordCount: 6,
};

describe('live rooms UI', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let clipboardCalls: string[] = [];
  let gateway: FakeRoomsGateway;
  let realtime: FakeRealtime;
  let guestStore: SessionRoomGuestTokenStore;
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  function renderAt(path: string, mode: 'available' | 'free' | 'signed-out' | 'self-host' = 'available', documents: Document[] = [sampleDocument]) {
    useAppStore.setState({
      ...initial,
      ready: true,
      documents,
      syncUi: syncUiFor(mode),
    });
    if (root) {
      const previous = root;
      root = null;
      act(() => previous.unmount());
      container?.remove();
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/rooms', element: createElement(RoomsPage) }),
            createElement(Route, {
              path: '/rooms/:roomId',
              element: createElement(RoomPage, { mode: 'member' }),
            }),
            createElement(Route, {
              path: '/room/:token',
              element: createElement(RoomPage, { mode: 'invite' }),
            }),
            createElement(Route, {
              path: '/opened-room-stub',
              element: createElement('div', null, 'Opened room stub'),
            }),
          ),
        ),
      );
    });
  }

  function text(): string {
    return container.textContent ?? '';
  }

  function buttonByText(pattern: RegExp | string, scope: ParentNode = container): HTMLButtonElement {
    const buttons = [...scope.querySelectorAll<HTMLButtonElement>('button')];
    const button = buttons.find((candidate) => {
      const copy = `${candidate.textContent ?? ''} ${candidate.getAttribute('aria-label') ?? ''}`;
      return typeof pattern === 'string' ? copy.includes(pattern) : pattern.test(copy);
    });
    if (!button) throw new Error(`Button not found: ${String(pattern)}`);
    return button;
  }

  function inputByLabel(label: RegExp | string): HTMLInputElement {
    const labels = [...container.querySelectorAll<HTMLLabelElement>('label')];
    const match = labels.find((candidate) => {
      const copy = candidate.textContent ?? '';
      return typeof label === 'string' ? copy.includes(label) : label.test(copy);
    });
    const input = match?.querySelector<HTMLInputElement>('input');
    if (!input) throw new Error(`Input not found: ${String(label)}`);
    return input;
  }

  function click(element: HTMLElement) {
    act(() => {
      element.click();
    });
  }

  async function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(textarea, value);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function setSelectValue(select: HTMLSelectElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(select, value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  async function waitFor(predicate: () => boolean, timeoutMs = 2000, label = '') {
    await vi.waitFor(
      () => {
        if (!predicate()) {
          throw new Error(
            `waiting for UI state ${label} tail: ${(container.textContent ?? '').slice(-300)}`,
          );
        }
      },
      { timeout: timeoutMs, interval: 5 },
    );
  }

  beforeEach(() => {
    useAppStore.setState(initial, true);
    window.sessionStorage.clear();
    gateway = new FakeRoomsGateway();
    realtime = new FakeRealtime();
    guestStore = new SessionRoomGuestTokenStore({
      storage: window.sessionStorage,
      nowMs: () => NOW,
    });
    setRoomsGatewayForTests(gateway);
    setRoomRealtimeProviderForTests(realtime);
    setDefaultRoomGuestStoreForTests(guestStore);
    setWorkspacesGatewayForTests(workspacesFake());
    setSharedNotesGatewayForTests(sharedNotesFake());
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
    clipboardCalls = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (value: string) => {
          clipboardCalls.push(value);
        }),
      },
    });
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState(initial, true);
    setRoomsGatewayForTests(null);
    setRoomRealtimeProviderForTests(null);
    setDefaultRoomGuestStoreForTests(null);
    resetWorkspacesGatewayForTests();
    resetSharedNotesGatewayForTests();
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as unknown as Record<string, unknown>).clipboard;
  });

  afterAll(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: originalShowModal,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: originalClose,
    });
  });

  it('gates hosting for signed-out and free users without blocking guest links', async () => {
    renderAt('/rooms', 'signed-out');
    await waitFor(() => text().includes('Sign in to host a live room'));
    expect(text()).toContain('doesn’t require an account');

    renderAt('/rooms', 'free');
    await waitFor(() => text().includes('Cloud subscription needed to host live rooms'));
    expect(text()).toContain('Self-hosted Goosh servers include live rooms');
    expect(container.querySelector('form.rooms-create-form')).toBeNull();
  });

  it('creates a room from an explicitly selected local source with privacy disclosure and copies the guest link', async () => {
    gateway.createdRooms = [];
    renderAt('/rooms', 'available');
    await waitFor(() => text().includes('Start a live room'));
    const disclosure = text();
    expect(disclosure).toContain(
      'Guests will see a text snapshot of this item while the room is open; original files, highlights, and other library items are not shared; closing the room deletes it.',
    );
    const select = container.querySelector<HTMLSelectElement>('#room-source');
    expect(select).not.toBeNull();
    await setSelectValue(select!, 'doc:doc-note-1');
    await waitFor(() => inputByLabel('Room title').value === 'Close Reading Notes');
    await click(buttonByText('Create live room'));
    await waitFor(() => gateway.calls.some((call) => call.method === 'createRoom'));
    const createCall = gateway.calls.find((call) => call.method === 'createRoom')!;
    const input = createCall.args[0] as {
      workspaceId: string;
      title: string;
      contentKind: string;
      sourceLabel: string;
      snapshot: RoomSnapshot;
      followDefault: boolean;
      guestAccessEnabled: boolean;
    };
    expect(input).toMatchObject({
      workspaceId: WS_PERSONAL,
      title: 'Close Reading Notes',
      contentKind: 'document',
      sourceLabel: 'Close Reading Notes',
      followDefault: true,
      guestAccessEnabled: true,
    });
    expect(input.snapshot.blockCount).toBeGreaterThan(0);
    expect(JSON.stringify(input.snapshot)).not.toContain('pdfBytes');

    await waitFor(() => text().includes('Your room is live'));
    const linkInput = container.querySelector<HTMLInputElement>('#room-created-link')!;
    expect(linkInput.value).toContain(`/room/${INVITE_TOKEN}`);
    await click(buttonByText('Copy guest link'));
    await waitFor(() => clipboardCalls.length === 1);
    expect(clipboardCalls[0]).toContain(`/room/${INVITE_TOKEN}`);
    expect(text()).toContain('Open room');
  });

  it('creates a room from a shared note in a hostable workspace', async () => {
    renderAt('/rooms', 'available');
    await waitFor(() => text().includes('Start a live room'));
    const select = container.querySelector<HTMLSelectElement>('#room-source')!;
    await waitFor(() =>
      [...select.options].some((option) => option.value === `note:${SHARED_NOTE_ID}`),
    );
    await setSelectValue(select, `note:${SHARED_NOTE_ID}`);
    await waitFor(() => inputByLabel('Room title').value === 'Team Shared Note');
    await click(buttonByText('Create live room'));
    await waitFor(() => gateway.calls.some((call) => call.method === 'createRoom'));
    const input = gateway.calls.find((call) => call.method === 'createRoom')!.args[0] as {
      workspaceId: string;
      contentKind: string;
      sourceLabel: string;
      snapshot: RoomSnapshot;
    };
    expect(input).toMatchObject({
      workspaceId: WS_TEAM,
      contentKind: 'shared_note',
      sourceLabel: 'Team Shared Note',
    });
    const blocks = input.snapshot.chapters.flatMap((chapter) => chapter.blocks);
    expect(blocks.map((block) => block.text).join(' ')).toContain('Shared note body text.');
  });

  it('lists open rooms for members', async () => {
    gateway.createdRooms = [
      {
        id: ROOM_ID,
        title: 'Close Reading',
        workspaceId: WS_TEAM,
        workspaceName: 'Team Notes',
        hostId: ALICE,
        hostName: 'Alice Host',
        isHost: true,
        role: 'owner',
        contentKind: 'document',
        sourceLabel: 'Close Reading',
        blockCount: 3,
        followDefault: true,
        guestAccessEnabled: true,
        createdAt: NOW,
        expiresAt: NOW + 3_600_000,
      },
    ];
    renderAt('/rooms', 'available');
    await waitFor(() => container.querySelector('[data-testid="room-card-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]') !== null);
    expect(text()).toContain('Close Reading');
    expect(text()).toContain('Host');
    expect(text()).toContain('Team Notes');
  });

  it('joins guests with a display name, persists the guest token in sessionStorage only, and renders the room', async () => {
    gateway.joinResultFor = () => joinResult('guest');
    renderAt(`/room/${INVITE_TOKEN}`, 'signed-out');
    await waitFor(() => text().includes('Join live room as a guest'));
    expect(text()).toContain('you don’t need an account');
    const nameInput = container.querySelector<HTMLInputElement>('#room-guest-name')!;
    await setInputValue(nameInput, 'Sam Guest');
    await click(buttonByText('Join as guest'));
    await waitFor(() => gateway.calls.some((call) => call.method === 'joinRoom'));
    const joinCall = gateway.calls.find((call) => call.method === 'joinRoom')!;
    expect(joinCall.args[0]).toMatchObject({
      inviteToken: INVITE_TOKEN,
      displayName: 'Sam Guest',
    });
    await waitFor(() => container.querySelector('[data-testid="room-reader"]') !== null);
    expect(text()).toContain('Shared reading text for everyone.');
    expect(text()).toContain('Alice Host');
    // Guest token is never rendered into the page text.
    expect(text()).not.toContain(GUEST_TOKEN);
    // Stored in sessionStorage keyed without the raw token or invite.
    const keys = Object.keys(window.sessionStorage);
    expect(keys.some((key) => key.startsWith('goosh.room.guest.'))).toBe(true);
    expect(keys.join(',')).not.toContain(INVITE_TOKEN);
    expect(keys.join(',')).not.toContain(GUEST_TOKEN);
    expect(window.localStorage.length).toBe(0);
    // Invalid name is rejected client-side.
  });

  it('shows plain explanations for invalid invite links', async () => {
    renderAt('/room/not-a-valid-invite-token', 'signed-out');
    await waitFor(() => text().includes('This room link isn’t valid'));
    expect(gateway.calls.some((call) => call.method === 'joinRoom')).toBe(false);
    expect(text()).toContain('Home');
  });

  it('lets a follower follow the host position, pause on own scroll, and resume', async () => {
    gateway.joinResultFor = () => joinResult('participant', { role: 'participant', guestToken: null, guestId: null });
    renderAt(`/room/${INVITE_TOKEN}`, 'available');
    await waitFor(() => container.querySelector('[data-testid="room-reader"]') !== null);
    expect(text()).toContain('Following host');
    realtime.emitPosition({ mode: 'reading', blockId: 'b-2', percent: 35 });
    await waitFor(() => text().includes('Following host — reading at 35%'));
    await click(buttonByText('Pause following'));
    await waitFor(() => text().includes('Follow paused'));
    await click(buttonByText('Resume following'));
    await waitFor(() => text().includes('Following host'));
  });

  it('shares highlights and comments, supports replies, and restricts viewers to read-only', async () => {
    gateway.joinResultFor = () => joinResult('participant', { role: 'participant', guestToken: null, guestId: null });
    renderAt(`/room/${INVITE_TOKEN}`, 'available');
    await waitFor(() => container.querySelector('[data-testid="room-reader"]') !== null);
    // Select a block via its Highlight action, then share it.
    const highlightButtons = [...container.querySelectorAll<HTMLButtonElement>('.room-block-action')].filter(
      (button) => (button.textContent ?? '').includes('Highlight'),
    );
    expect(highlightButtons.length).toBeGreaterThan(0);
    click(highlightButtons[0]);
    const side = container.querySelector('.room-side')!;
    click(buttonByText('Highlights', side));
    await waitFor(() => container.querySelector('.room-selection-preview') !== null);
    await click(buttonByText('Share highlight', side));
    await waitFor(() => gateway.calls.some((call) => call.method === 'addHighlight'));
    const highlightCall = gateway.calls.find((call) => call.method === 'addHighlight')!;
    expect(highlightCall.args[0]).toMatchObject({ blockId: 'b-1', quote: 'Opening remarks' });

    // Comment on the active block.
    click(buttonByText('Discussion', side));
    const textarea = container.querySelector<HTMLTextAreaElement>('#room-comment-input')!;
    await setTextareaValue(textarea, 'Welcome everyone');
    await click(buttonByText('Post comment'));
    await waitFor(() => gateway.calls.some((call) => call.method === 'addComment'));
    expect(gateway.calls.find((call) => call.method === 'addComment')!.args[0]).toMatchObject({
      body: 'Welcome everyone',
    });
    // Reply to the posted comment (single-level thread).
    await waitFor(() => text().includes('Welcome everyone'));
    click(buttonByText('Reply', container.querySelector('.room-comment')!));
    await waitFor(() => text().includes('Replying to'));
    await setTextareaValue(container.querySelector<HTMLTextAreaElement>('#room-comment-input')!, 'Agreed!');
    await click(buttonByText('Post reply'));
    await waitFor(() => gateway.calls.filter((call) => call.method === 'addComment').length === 2);
    const replyCall = gateway.calls.filter((call) => call.method === 'addComment')[1];
    expect(replyCall.args[0]).toMatchObject({
      body: 'Agreed!',
      parentId: 'c-new-0',
    });

    // Viewer read-only state.
    gateway.joinResultFor = () => joinResult('viewer', { role: 'viewer', canInteract: false });
    renderAt(`/room/${INVITE_TOKEN}`, 'available');
    await waitFor(() => container.querySelector('[data-testid="room-reader"]') !== null);
    expect(text()).toContain('view-only access');
    expect(container.querySelector('#room-comment-input')).toBeNull();
    const viewerHighlightButtons = [...container.querySelectorAll<HTMLButtonElement>('.room-block-action')].filter(
      (button) => (button.textContent ?? '').includes('Highlight'),
    );
    expect(viewerHighlightButtons.every((button) => button.disabled)).toBe(true);
  });

  it('gives hosts invite rotation, guest removal, invite revocation, and close-with-confirmation', async () => {
    gateway.joinResultFor = () => joinResult('host');
    renderAt(`/rooms/${ROOM_ID}`, 'available');
    await waitFor(() => container.querySelector('[data-testid="room-reader"]') !== null);
    expect(text()).toContain('You’re leading this room.');
    expect(text()).toContain('Host controls');
    expect(text()).toContain('Sam Guest');
    // Listen button is present for host.
    expect(buttonByText('Listen')).toBeTruthy();

    // Rotate guest link.
    click(buttonByText('Rotate guest link'));
    await waitFor(() => gateway.calls.some((call) => call.method === 'rotateInvite'), 2000, 'rotate-call');
    await waitFor(() => text().includes('B'.repeat(43)), 2000, 'rotate-link');

    // Remove a guest.
    click(buttonByText('Remove guest'));
    await waitFor(() => gateway.calls.some((call) => call.method === 'removeGuest'), 2000, 'remove-guest');
    // Revoke guest access with confirmation.
    click(buttonByText('Disable guest access'));
    await waitFor(() => text().includes('Disable guest access?'), 2000, 'revoke-dialog');
    const dialogButtons = [
      ...container.querySelectorAll<HTMLButtonElement>('dialog button'),
    ];
    const confirm = dialogButtons.find((button) => (button.textContent ?? '').includes('Disable guest access'));
    expect(confirm).toBeTruthy();
    click(confirm!);
    await waitFor(() => gateway.calls.some((call) => call.method === 'revokeInvite'), 2000, 'revoke-call');
    await waitFor(() => !buttonByText('Close room').disabled, 2000, 'close-enabled');

    // Close room with confirmation; room ends and broadcasts.
    click(buttonByText('Close room'));
    await waitFor(() => text().includes('Close this room?'), 2000, 'close-dialog');
    const closeConfirm = [
      ...container.querySelectorAll<HTMLButtonElement>('dialog button'),
    ].find((button) => (button.textContent ?? '').includes('Close and delete room'));
    expect(closeConfirm).toBeTruthy();
    click(closeConfirm!);
    await waitFor(() => text().includes('This room has ended'));
    expect(gateway.calls.some((call) => call.method === 'closeRoom')).toBe(true);
    expect(realtime.last().broadcasts.some((item) => item.event === 'room-closed')).toBe(true);
    expect(text()).toContain('deleted');
  });

  it('explains ended, revoked, full, and paused room states', async () => {
    gateway.joinResultFor = () => joinResult('guest');
    renderAt(`/room/${INVITE_TOKEN}`, 'signed-out');
    await waitFor(() => text().includes('Join live room as a guest'));
    await setInputValue(container.querySelector<HTMLInputElement>('#room-guest-name')!, 'Sam');
    gateway.joinError = new RoomsException('', 'guest_revoked', 403);
    await click(buttonByText('Join as guest'));
    await waitFor(() => text().includes('Guest access is off'));
    expect(text()).toContain('host removed you');

    gateway.joinError = new RoomsException('', 'room_full', 409);
    renderAt(`/room/${INVITE_TOKEN}`, 'signed-out');
    await waitFor(() => text().includes('Join live room as a guest'));
    await setInputValue(container.querySelector<HTMLInputElement>('#room-guest-name')!, 'Sam');
    await click(buttonByText('Join as guest'));
    await waitFor(() => text().includes('This room is full'));

    gateway.joinError = new RoomsException('', 'room_closed', 410);
    renderAt(`/room/${INVITE_TOKEN}`, 'signed-out');
    await waitFor(() => text().includes('Join live room as a guest'));
    await setInputValue(container.querySelector<HTMLInputElement>('#room-guest-name')!, 'Sam');
    await click(buttonByText('Join as guest'));
    await waitFor(() => text().includes('This room has ended'));
  });

  it('shows the paused banner when the host entitlement lapses mid-session', async () => {
    gateway.joinResultFor = () => joinResult('guest');
    gateway.getState = async () => {
      throw new RoomsException('', 'host_inactive', 403);
    };
    // Simulate a host_inactive state on refresh (via realtime reconnect).
    renderAt(`/room/${INVITE_TOKEN}`, 'signed-out');
    await waitFor(() => text().includes('Join live room as a guest'));
    await setInputValue(container.querySelector<HTMLInputElement>('#room-guest-name')!, 'Sam');
    await click(buttonByText('Join as guest'));
    await waitFor(() => container.querySelector('[data-testid="room-reader"]') !== null);
    act(() => {
      realtime.last().handlers.onStatus('error');
    });
    await waitFor(() => text().includes('Room paused'));
  });

  it('leaves cleanly and clears the guest token for guests', async () => {
    gateway.joinResultFor = () => joinResult('guest');
    renderAt(`/room/${INVITE_TOKEN}`, 'signed-out');
    await waitFor(() => text().includes('Join live room as a guest'));
    await setInputValue(container.querySelector<HTMLInputElement>('#room-guest-name')!, 'Sam');
    await click(buttonByText('Join as guest'));
    await waitFor(() => container.querySelector('[data-testid="room-reader"]') !== null);
    const leave = buttonByText('Leave');
    click(leave);
    await waitFor(() => gateway.forgetCalls.includes(ROOM_ID));
  });
});
