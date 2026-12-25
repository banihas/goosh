import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RoomsException,
  SessionRoomGuestTokenStore,
  buildRoomJoinUrl,
  roomErrorMessage,
  type RoomStorageLike,
} from '../lib/rooms/gateway_support';
import { SupabaseRoomsGateway as RoomsGatewayImpl } from '../lib/rooms/gateway';
import { RoomSession, type RoomSessionState } from '../lib/rooms/session';
import {
  buildRoomChannelTopic,
  type RoomRealtimeChannel,
  type RoomRealtimeHandlers,
  type RoomRealtimeProvider,
  type RoomRealtimeStatus,
} from '../lib/rooms/realtime';
import type {
  RoomBroadcastEvent,
  RoomComment,
  RoomGuest,
  RoomHighlight,
  RoomInfo,
  RoomJoinResult,
  RoomPosition,
  RoomPresencePayload,
  RoomSnapshot,
} from '../lib/rooms/types';
import type { RoomsGateway } from '../lib/rooms/gateway';
import type { SupabaseRuntimeConfig } from '../lib/sync/config';

const ROOM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_ROOM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const HOST_ID = '11111111-1111-4111-8111-111111111111';
const GUEST_ID = '22222222-2222-4222-8222-222222222222';
const GUEST_TOKEN = 'payload.signature';
const INVITE_TOKEN = 'B'.repeat(43);

const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');

const SNAPSHOT: RoomSnapshot = {
  version: 1,
  title: 'Shared Book',
  chapters: [
    {
      id: 'ch-1',
      title: 'Chapter 1',
      blocks: [
        { id: 'b-1', kind: 'heading', text: 'Hello', page: 1 },
        { id: 'b-2', kind: 'paragraph', text: 'Shared reading text.', page: 1 },
      ],
    },
  ],
  blockCount: 2,
  wordCount: 3,
};

function roomInfo(overrides: Partial<RoomInfo> = {}): RoomInfo {
  return {
    id: ROOM_ID,
    workspaceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    hostId: HOST_ID,
    hostName: 'Alice Host',
    title: 'Shared Book',
    contentKind: 'document',
    sourceLabel: 'Shared Book',
    status: 'open',
    followDefault: true,
    guestAccessEnabled: true,
    maxGuests: 25,
    blockCount: 2,
    createdAt: NOW_MS,
    updatedAt: NOW_MS,
    expiresAt: NOW_MS + 6 * 3_600_000,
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
    createdAt: NOW_MS,
    updatedAt: NOW_MS,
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
    body: 'Great point',
    deleted: false,
    authorName: 'Sam',
    authorRole: 'guest',
    isYou: false,
    canDelete: false,
    createdAt: NOW_MS,
    updatedAt: NOW_MS,
    ...overrides,
  };
}

function hostJoin(overrides: Partial<RoomJoinResult> = {}): RoomJoinResult {
  return {
    role: 'host',
    canInteract: true,
    room: roomInfo(),
    snapshot: SNAPSHOT,
    channelKey: 'channel-key-test',
    guestToken: null,
    guestId: null,
    expiresAt: NOW_MS + 6 * 3_600_000,
    highlights: [],
    comments: [],
    guests: [],
    ...overrides,
  };
}

function guestJoin(overrides: Partial<RoomJoinResult> = {}): RoomJoinResult {
  return hostJoin({
    role: 'guest',
    canInteract: true,
    guestToken: GUEST_TOKEN,
    guestId: GUEST_ID,
    ...overrides,
  });
}

class FakeStorage implements RoomStorageLike {
  private readonly map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  keys() {
    return [...this.map.keys()];
  }
}

interface FakeChannelRecord {
  topic: string;
  handlers: RoomRealtimeHandlers;
  broadcasts: Array<{ event: string; payload: Record<string, unknown> }>;
  tracked: Array<RoomPresencePayload | null>;
  subscribed: boolean;
  unsubscribed: boolean;
}

class FakeRealtimeProvider implements RoomRealtimeProvider {
  channels: FakeChannelRecord[] = [];

  createChannel(topic: string, handlers: RoomRealtimeHandlers): RoomRealtimeChannel {
    const record: FakeChannelRecord = {
      topic,
      handlers,
      broadcasts: [],
      tracked: [],
      subscribed: false,
      unsubscribed: false,
    };
    this.channels.push(record);
    return {
      subscribe: () => {
        record.subscribed = true;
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
    const record = this.channels[this.channels.length - 1];
    if (!record) throw new Error('no channel created');
    return record;
  }

  emitStatus(status: RoomRealtimeStatus) {
    this.last().handlers.onStatus(status);
  }

  emitBroadcast(event: RoomBroadcastEvent, payload: Record<string, unknown>) {
    this.last().handlers.onBroadcast(event, payload);
  }

  emitPresence(payloads: RoomPresencePayload[]) {
    this.last().handlers.onPresence(payloads);
  }
}

function createFakeGateway(initialState: {
  room?: RoomInfo;
  highlights?: RoomHighlight[];
  comments?: RoomComment[];
  guests?: RoomGuest[];
} = {}): RoomsGateway & {
  state: {
    room: RoomInfo;
    highlights: RoomHighlight[];
    comments: RoomComment[];
    guests: RoomGuest[];
    role: 'host' | 'participant' | 'viewer' | 'guest';
  };
  calls: string[];
} {
  const state = {
    room: initialState.room ?? roomInfo(),
    highlights: initialState.highlights ?? [],
    comments: initialState.comments ?? [],
    guests: initialState.guests ?? [],
    role: 'host' as 'host' | 'participant' | 'viewer' | 'guest',
  };
  const calls: string[] = [];
  const gateway = {
    state,
    calls,
    async createRoom() {
      calls.push('create');
      return {
        room: state.room,
        inviteToken: INVITE_TOKEN,
        joinPath: `/room/${INVITE_TOKEN}`,
        channelKey: 'k',
        expiresAt: state.room.expiresAt,
      };
    },
    async listRooms() {
      calls.push('list');
      return [];
    },
    async joinRoom() {
      calls.push('join');
      return hostJoin();
    },
    async getState() {
      calls.push('state');
      return {
        room: state.room,
        role: state.role,
        canInteract: state.role !== 'viewer',
        hostActive: true,
        followDefault: state.room.followDefault,
        snapshot: SNAPSHOT,
        channelKey: 'k',
        expiresAt: state.room.expiresAt,
        highlights: [...state.highlights],
        comments: [...state.comments],
        guests: [...state.guests],
      };
    },
    async addHighlight(_roomId: string, input: { blockId: string; quote: string }) {
      calls.push('addHighlight');
      const highlight = makeHighlight({
        id: 'h-new',
        blockId: input.blockId,
        quote: input.quote,
        isYou: true,
        canDelete: true,
        authorName: 'Me',
      });
      state.highlights.push(highlight);
      return highlight;
    },
    async deleteHighlight(_roomId: string, highlightId: string) {
      calls.push('deleteHighlight');
      state.highlights = state.highlights.filter((item) => item.id !== highlightId);
    },
    async addComment(_roomId: string, input: { body: string; blockId?: string | null; parentId?: string | null }) {
      calls.push('addComment');
      const comment = makeComment({
        id: 'c-new',
        body: input.body,
        blockId: input.blockId ?? null,
        parentId: input.parentId ?? null,
        isYou: true,
        canDelete: true,
        authorRole: 'host',
        authorName: 'Alice Host',
      });
      state.comments.push(comment);
      return comment;
    },
    async deleteComment(_roomId: string, commentId: string) {
      calls.push('deleteComment');
      state.comments = state.comments.map((item) =>
        item.id === commentId ? { ...item, deleted: true, body: '[deleted]' } : item,
      );
    },
    async rotateInvite() {
      calls.push('rotate');
      const next = 'C'.repeat(43);
      return { inviteToken: next, joinPath: `/room/${next}`, expiresAt: state.room.expiresAt };
    },
    async revokeInvite() {
      calls.push('revoke');
      return { guestAccessEnabled: false };
    },
    async removeGuest(_roomId: string, guestId: string) {
      calls.push('removeGuest');
      state.guests = state.guests.filter((guest) => guest.id !== guestId);
    },
    async closeRoom() {
      calls.push('close');
    },
    forgetGuestSession(_roomId: string) {
      calls.push('forgetGuest');
    },
  };
  return gateway;
}

describe('SessionRoomGuestTokenStore', () => {
  it('stores guest tokens in session storage keyed by hashed invite and room, never raw', () => {
    const storage = new FakeStorage();
    const store = new SessionRoomGuestTokenStore({ storage, nowMs: () => NOW_MS });
    store.remember({
      inviteToken: INVITE_TOKEN,
      roomId: ROOM_ID,
      guestToken: GUEST_TOKEN,
      expiresAt: NOW_MS + 3_600_000,
    });
    expect(store.getForInvite(INVITE_TOKEN)).toBe(GUEST_TOKEN);
    expect(store.getForRoom(ROOM_ID)).toBe(GUEST_TOKEN);
    const keys = storage.keys();
    expect(keys.length).toBe(2);
    for (const key of keys) {
      expect(key).not.toContain(INVITE_TOKEN);
      expect(key).not.toContain(GUEST_TOKEN);
    }
    expect(buildRoomJoinUrl(GUEST_TOKEN, 'https://app.example')).toBe(
      'https://app.example/room/payload.signature',
    );
    expect(storage.getItem(keys[0])).toContain(GUEST_TOKEN);
    // Clearing a room clears invite keys pointing at it too.
    store.forgetRoom(ROOM_ID);
    expect(store.getForInvite(INVITE_TOKEN)).toBeNull();
    expect(store.getForRoom(ROOM_ID)).toBeNull();
    expect(storage.keys()).toEqual([]);
  });

  it('expires stored guest tokens and clears all room entries', () => {
    const storage = new FakeStorage();
    let now = NOW_MS;
    const store = new SessionRoomGuestTokenStore({ storage, nowMs: () => now });
    store.remember({
      inviteToken: INVITE_TOKEN,
      roomId: ROOM_ID,
      guestToken: GUEST_TOKEN,
      expiresAt: NOW_MS + 1000,
    });
    store.remember({
      roomId: OTHER_ROOM,
      guestToken: 'other.token',
      expiresAt: null,
    });
    now += 2000;
    expect(store.getForInvite(INVITE_TOKEN)).toBeNull();
    expect(store.getForRoom(ROOM_ID)).toBeNull();
    expect(store.getForRoom(OTHER_ROOM)).toBe('other.token');
    store.clearAll();
    expect(storage.keys()).toEqual([]);
    // Corrupt entries are discarded.
    storage.setItem('goosh.room.guest.x', '{bad');
    expect(store.getForRoom('goosh.room.guest.x')).toBeNull();
  });
});

describe('SupabaseRoomsGateway', () => {
  const runtimeConfig: SupabaseRuntimeConfig = {
    configured: true,
    url: 'https://proj.supabase.test',
    anonKey: 'anon-key',
    hostedCloud: true,
    askSelfHosted: false,
  };

  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps edge errors into typed room errors and offline', async () => {
    const storage = new FakeStorage();
    const guestStore = new SessionRoomGuestTokenStore({ storage, nowMs: () => NOW_MS });
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('room-join')) {
        return new Response(JSON.stringify({ error: 'invite_invalid' }), { status: 404 });
      }
      if (url.includes('room-state')) {
        return new Response(JSON.stringify({ error: 'host_inactive' }), { status: 403 });
      }
      throw new Error('network down');
    }) as typeof fetch;
    const gateway = new RoomsGatewayImpl({
      getConfig: () => runtimeConfig,
      getSessionToken: async () => null,
      fetchImpl,
      guestStore,
    });
    await expect(gateway.joinRoom({ inviteToken: INVITE_TOKEN })).rejects.toMatchObject({
      code: 'invite_invalid',
      status: 404,
    });
    guestStore.remember({ roomId: ROOM_ID, guestToken: GUEST_TOKEN, expiresAt: null });
    await expect(gateway.getState(ROOM_ID)).rejects.toMatchObject({
      code: 'host_inactive',
      status: 403,
    });
    const offlineGateway = new RoomsGatewayImpl({
      getConfig: () => runtimeConfig,
      getSessionToken: async () => 'member-token',
      fetchImpl: (async () => {
        throw new Error('network down');
      }) as typeof fetch,
      guestStore,
    });
    await expect(offlineGateway.listRooms()).rejects.toMatchObject({ code: 'offline' });
  });

  it('sends guest tokens in headers, stores returned tokens, and clears them on close/revocation', async () => {
    const storage = new FakeStorage();
    const guestStore = new SessionRoomGuestTokenStore({ storage, nowMs: () => NOW_MS });
    const requests: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    let failWith: { status: number; error: string } | null = null;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      requests.push({ url, headers, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (failWith) {
        return new Response(JSON.stringify({ error: failWith.error }), { status: failWith.status });
      }
      if (url.includes('room-join')) {
        return new Response(
          JSON.stringify({
            role: 'guest',
            canInteract: true,
            room: roomInfo(),
            snapshot: SNAPSHOT,
            channelKey: 'k',
            guestToken: GUEST_TOKEN,
            guestId: GUEST_ID,
            expiresAt: NOW_MS + 3_600_000,
            highlights: [makeHighlight()],
            comments: [makeComment()],
          }),
          { status: 200 },
        );
      }
      if (url.includes('room-highlight-create')) {
        return new Response(JSON.stringify({ highlight: makeHighlight({ id: 'h-2' }) }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ closed: true, roomId: ROOM_ID }), { status: 200 });
    }) as typeof fetch;
    const gateway = new RoomsGatewayImpl({
      getConfig: () => runtimeConfig,
      getSessionToken: async () => null,
      fetchImpl,
      guestStore,
    });
    const joined = await gateway.joinRoom({ inviteToken: INVITE_TOKEN, displayName: 'Sam' });
    expect(joined.role).toBe('guest');
    expect(joined.guestToken).toBe(GUEST_TOKEN);
    expect(guestStore.getForInvite(INVITE_TOKEN)).toBe(GUEST_TOKEN);
    expect(requests[0].headers.apikey).toBe('anon-key');
    expect(requests[0].headers.Authorization).toBeUndefined();

    await gateway.addHighlight(ROOM_ID, { blockId: 'b-2', quote: 'reading' });
    expect(requests[1].headers['X-Room-Guest-Token']).toBe(GUEST_TOKEN);
    expect(requests[1].body).toMatchObject({ roomId: ROOM_ID, blockId: 'b-2', quote: 'reading' });

    failWith = { status: 403, error: 'guest_revoked' };
    await expect(gateway.getState(ROOM_ID)).rejects.toMatchObject({ code: 'guest_revoked' });
    expect(guestStore.getForRoom(ROOM_ID)).toBeNull();

    // Host close clears any stored session for the room.
    failWith = null;
    guestStore.remember({ roomId: ROOM_ID, guestToken: GUEST_TOKEN, expiresAt: null });
    const hostGateway = new RoomsGatewayImpl({
      getConfig: () => runtimeConfig,
      getSessionToken: async () => 'member-token',
      fetchImpl,
      guestStore,
    });
    await hostGateway.closeRoom(ROOM_ID);
    expect(guestStore.getForRoom(ROOM_ID)).toBeNull();
  });

  it('requires a member session for member-only calls and reports not_configured', async () => {
    const guestStore = new SessionRoomGuestTokenStore({
      storage: new FakeStorage(),
      nowMs: () => NOW_MS,
    });
    const fetchImpl = (async () => new Response('{}', { status: 200 })) as typeof fetch;
    const gateway = new RoomsGatewayImpl({
      getConfig: () => runtimeConfig,
      getSessionToken: async () => null,
      fetchImpl,
      guestStore,
    });
    await expect(gateway.listRooms()).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(gateway.createRoom({
      workspaceId: 'w',
      title: 't',
      contentKind: 'document',
      sourceLabel: 's',
      snapshot: SNAPSHOT,
    })).rejects.toMatchObject({ code: 'unauthorized' });
    const unconfigured = new RoomsGatewayImpl({
      getConfig: () => ({
        configured: false,
        url: '',
        anonKey: '',
        hostedCloud: true,
        askSelfHosted: false,
      }),
      getSessionToken: async () => 'member-token',
      fetchImpl,
      guestStore,
    });
    await expect(unconfigured.listRooms()).rejects.toMatchObject({ code: 'not_configured' });
    expect(roomErrorMessage(new RoomsException('', 'room_full'))).toMatch(/full/i);
  });
});

describe('RoomSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('wires the capability channel, presence, and host position broadcasts', async () => {
    const provider = new FakeRealtimeProvider();
    const gateway = createFakeGateway();
    const states: RoomSessionState[] = [];
    const session = new RoomSession({
      gateway,
      initial: hostJoin(),
      realtimeProvider: provider,
      displayName: 'Alice Host',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      onChange: (state) => states.push(state),
      sessionIdSeed: 'host-seed',
    });
    session.start();
    const channel = provider.last();
    expect(channel.topic).toBe(buildRoomChannelTopic(ROOM_ID, 'channel-key-test'));
    expect(channel.subscribed).toBe(true);
    expect(session.currentState.status).toBe('connecting');
    provider.emitStatus('subscribed');
    expect(session.currentState.status).toBe('live');
    expect(session.currentState.connection).toBe('subscribed');
    expect(channel.broadcasts.some((item) => item.event === 'sync-request')).toBe(true);
    expect(channel.tracked.at(-1)?.role).toBe('host');

    session.reportPosition({ mode: 'reading', blockId: 'b-1', percent: 0 });
    expect(
      channel.broadcasts.filter((item) => item.event === 'position').length,
    ).toBeGreaterThanOrEqual(1);
    const positionEvents = channel.broadcasts.filter((item) => item.event === 'position');
    expect(positionEvents.at(-1)?.payload).toMatchObject({
      roomId: ROOM_ID,
      role: 'host',
      position: { mode: 'reading', blockId: 'b-1', percent: 0 },
    });
    expect(JSON.stringify(positionEvents)).not.toContain('Shared reading text');

    session.reportPosition({ mode: 'listening', blockId: 'b-2', percent: 40 });
    vi.advanceTimersByTime(250);
    const listening = channel.broadcasts.filter((item) => item.event === 'position').at(-1);
    expect(listening?.payload.position).toMatchObject({
      mode: 'listening',
      blockId: 'b-2',
      percent: 40,
    });
    session.leave();
    expect(provider.last().unsubscribed).toBe(true);
  });

  it('follows the host position, pauses on manual scroll, and resumes', async () => {
    const provider = new FakeRealtimeProvider();
    const gateway = createFakeGateway();
    const applied: RoomPosition[] = [];
    const session = new RoomSession({
      gateway,
      initial: guestJoin({ role: 'participant', guestToken: null, guestId: null, canInteract: true }),
      realtimeProvider: provider,
      displayName: 'Bob',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      onHostPosition: (position) => applied.push(position),
      sessionIdSeed: 'follower-seed',
    });
    session.start();
    provider.emitStatus('subscribed');
    expect(session.currentState.following).toBe(true);
    provider.emitBroadcast('position', {
      roomId: ROOM_ID,
      role: 'host',
      position: { mode: 'reading', blockId: 'b-2', percent: 25 },
    });
    expect(applied).toEqual([{ mode: 'reading', blockId: 'b-2', percent: 25 }]);
    expect(session.currentState.hostPosition?.blockId).toBe('b-2');

    session.handleUserScroll();
    expect(session.currentState.following).toBe(false);
    expect(session.currentState.followPaused).toBe('user-scroll');
    provider.emitBroadcast('position', {
      roomId: ROOM_ID,
      role: 'host',
      position: { mode: 'reading', blockId: 'b-1', percent: 50 },
    });
    expect(applied).toHaveLength(1);

    session.resumeFollow();
    expect(session.currentState.following).toBe(true);
    expect(session.currentState.followPaused).toBeNull();
    expect(applied).toHaveLength(2);
    expect(applied[1]).toEqual({ mode: 'reading', blockId: 'b-1', percent: 50 });

    provider.emitBroadcast('position', {
      role: 'member',
      position: { mode: 'reading', blockId: 'b-1', percent: 10 },
    });
    expect(applied).toHaveLength(2);
    session.leave();
  });

  it('refetches state on change pings, debounces, and drops deleted content', async () => {
    const provider = new FakeRealtimeProvider();
    const gateway = createFakeGateway({ highlights: [makeHighlight()] });
    const session = new RoomSession({
      gateway,
      initial: guestJoin(),
      realtimeProvider: provider,
      displayName: 'Sam',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      sessionIdSeed: 'guest-seed',
    });
    session.start();
    provider.emitStatus('subscribed');
    const before = gateway.calls.filter((call) => call === 'state').length;
    provider.emitBroadcast('highlights-changed', { roomId: ROOM_ID, sessionId: 'other' });
    provider.emitBroadcast('comments-changed', { roomId: ROOM_ID, sessionId: 'other' });
    await vi.advanceTimersByTimeAsync(60);
    expect(gateway.calls.filter((call) => call === 'state').length).toBe(before + 1);

    gateway.state.comments = [makeComment({ id: 'c-2', body: 'New reply' })];
    provider.emitBroadcast('comments-changed', { roomId: ROOM_ID });
    await vi.advanceTimersByTimeAsync(60);
    expect(session.currentState.comments.map((item) => item.id)).toEqual(['c-2']);
    session.leave();
  });

  it('mutations update local state and broadcast change pings without content', async () => {
    const provider = new FakeRealtimeProvider();
    const gateway = createFakeGateway();
    const session = new RoomSession({
      gateway,
      initial: hostJoin(),
      realtimeProvider: provider,
      displayName: 'Alice Host',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      sessionIdSeed: 'host-2',
    });
    session.start();
    provider.emitStatus('subscribed');
    const channel = provider.last();
    const highlight = await session.addHighlight({
      blockId: 'b-2',
      quote: 'reading',
      startOffset: 7,
      endOffset: 14,
      color: 'teal',
      note: 'private note',
    });
    expect(highlight.id).toBe('h-new');
    expect(session.currentState.highlights).toHaveLength(1);
    const highlightPing = channel.broadcasts.find((item) => item.event === 'highlights-changed');
    expect(highlightPing?.payload).toEqual({ roomId: ROOM_ID, sessionId: session.currentState.sessionId });

    await session.addComment({ blockId: 'b-2', body: 'Hello room' });
    expect(session.currentState.comments[0].body).toBe('Hello room');
    await session.deleteComment('c-new');
    expect(session.currentState.comments[0].deleted).toBe(true);
    await session.deleteHighlight(highlight.id);
    expect(session.currentState.highlights).toHaveLength(0);
    const allBroadcasts = JSON.stringify(channel.broadcasts);
    expect(allBroadcasts).not.toContain('Hello room');
    expect(allBroadcasts).not.toContain('private note');
    expect(allBroadcasts).not.toContain('reading');
    session.leave();
  });

  it('handles room-closed, own guest removal, and host inactive pause', async () => {
    const provider = new FakeRealtimeProvider();
    const gateway = createFakeGateway({
      guests: [{ id: GUEST_ID, displayName: 'Sam', joinedAt: NOW_MS, lastSeenAt: NOW_MS, expiresAt: NOW_MS + 1 }],
    });
    gateway.state.role = 'guest';
    const guestSession = new RoomSession({
      gateway,
      initial: guestJoin(),
      realtimeProvider: provider,
      displayName: 'Sam',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      sessionIdSeed: 'guest-removal',
    });
    guestSession.start();
    provider.emitStatus('subscribed');
    provider.emitBroadcast('guest-removed', { guestId: 'someone-else', roomId: ROOM_ID });
    await vi.advanceTimersByTimeAsync(60);
    expect(guestSession.currentState.status).toBe('live');
    provider.emitBroadcast('guest-removed', { guestId: GUEST_ID, roomId: ROOM_ID });
    expect(guestSession.currentState.status).toBe('revoked');
    expect(guestSession.currentState.canInteract).toBe(false);
    expect(provider.last().unsubscribed).toBe(true);

    const hostProvider = new FakeRealtimeProvider();
    const hostSession = new RoomSession({
      gateway,
      initial: hostJoin(),
      realtimeProvider: hostProvider,
      displayName: 'Alice Host',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      sessionIdSeed: 'host-close',
    });
    hostSession.start();
    hostProvider.emitStatus('subscribed');
    hostProvider.emitBroadcast('room-closed', { roomId: ROOM_ID });
    expect(hostSession.currentState.status).toBe('ended');
    expect(hostSession.currentState.notice).toMatch(/ended/i);
    expect(hostSession.currentState.error?.code).toBe('room_closed');

    // Host entitlement lapses: refresh maps host_inactive -> paused.
    const pausedGateway = createFakeGateway();
    pausedGateway.getState = async () => {
      throw new RoomsException('', 'host_inactive', 403);
    };
    const pausedSession = new RoomSession({
      gateway: pausedGateway,
      initial: hostJoin(),
      realtimeProvider: new FakeRealtimeProvider(),
      displayName: 'Alice Host',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      sessionIdSeed: 'paused',
    });
    pausedSession.start();
    await pausedSession.refresh();
    expect(pausedSession.currentState.status).toBe('paused');
    expect(pausedSession.currentState.canInteract).toBe(false);
    expect(pausedSession.currentState.notice).toMatch(/paused/i);
    pausedSession.leave();
  });

  it('reconnects with a state refresh and re-announces host position', async () => {
    const provider = new FakeRealtimeProvider();
    const gateway = createFakeGateway();
    const session = new RoomSession({
      gateway,
      initial: hostJoin(),
      realtimeProvider: provider,
      displayName: 'Alice Host',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      sessionIdSeed: 'reconnect',
    });
    session.start();
    provider.emitStatus('subscribed');
    session.reportPosition({ mode: 'reading', blockId: 'b-2', percent: 10 });
    const stateCallsBefore = gateway.calls.filter((call) => call === 'state').length;
    provider.emitStatus('error');
    expect(session.currentState.connection).toBe('error');
    expect(session.currentState.status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(20);
    expect(gateway.calls.filter((call) => call === 'state').length).toBe(stateCallsBefore + 1);
    provider.emitStatus('subscribed');
    await vi.advanceTimersByTimeAsync(20);
    expect(session.currentState.status).toBe('live');
    const channel = provider.last();
    const positions = channel.broadcasts.filter((item) => item.event === 'position');
    expect(positions.at(-1)?.payload.position).toMatchObject({ blockId: 'b-2', percent: 10 });
    session.leave();
  });

  it('host controls rotate/revoke/remove guest/close and guest leave clears token', async () => {
    const provider = new FakeRealtimeProvider();
    const gateway = createFakeGateway({
      guests: [{ id: GUEST_ID, displayName: 'Sam', joinedAt: NOW_MS, lastSeenAt: NOW_MS, expiresAt: NOW_MS + 1 }],
    });
    const session = new RoomSession({
      gateway,
      initial: hostJoin(),
      realtimeProvider: provider,
      inviteToken: INVITE_TOKEN,
      joinPath: `/room/${INVITE_TOKEN}`,
      displayName: 'Alice Host',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      sessionIdSeed: 'host-ops',
    });
    session.start();
    provider.emitStatus('subscribed');
    const rotated = await session.rotateInvite();
    expect(rotated.inviteToken).toBe('C'.repeat(43));
    expect(session.currentState.inviteToken).toBe('C'.repeat(43));
    expect(session.currentState.inviteToken).not.toBe(INVITE_TOKEN);

    await session.removeGuest(GUEST_ID);
    expect(session.currentState.guests).toHaveLength(0);
    expect(provider.last().broadcasts.some((item) => item.event === 'guest-removed')).toBe(true);

    await session.revokeInvite();
    expect(session.currentState.inviteToken).toBeNull();
    expect(session.currentState.room.guestAccessEnabled).toBe(false);

    await session.closeRoom();
    expect(session.currentState.status).toBe('ended');
    expect(provider.last().broadcasts.some((item) => item.event === 'room-closed')).toBe(true);
    expect(provider.last().unsubscribed).toBe(true);

    const guestProvider = new FakeRealtimeProvider();
    const guestGateway = createFakeGateway();
    const guestSession = new RoomSession({
      gateway: guestGateway,
      initial: guestJoin(),
      realtimeProvider: guestProvider,
      displayName: 'Sam',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      sessionIdSeed: 'guest-leave',
    });
    guestSession.start();
    // Unmount cleanup keeps the tab session token for reloads.
    guestSession.leave();
    expect(guestGateway.calls).not.toContain('forgetGuest');
    // Explicit Leave clears the guest token.
    guestSession.leave({ forgetGuest: true });
    expect(guestGateway.calls).toContain('forgetGuest');
  });

  it('falls back to polling when realtime is unavailable and refreshes', async () => {
    const gateway = createFakeGateway({ highlights: [makeHighlight()] });
    const session = new RoomSession({
      gateway,
      initial: hostJoin(),
      realtimeProvider: { createChannel: () => null },
      displayName: 'Alice Host',
      pollIntervalMs: 1000,
      nowMs: () => Date.now(),
      sessionIdSeed: 'polling',
    });
    session.start();
    expect(session.currentState.connection).toBe('polling');
    expect(session.currentState.status).toBe('live');
    const before = gateway.calls.filter((call) => call === 'state').length;
    await vi.advanceTimersByTimeAsync(1050);
    expect(gateway.calls.filter((call) => call === 'state').length).toBeGreaterThan(before);
    session.leave();
  });

  it('keeps presence deduplicated and sorted with host first', () => {
    const provider = new FakeRealtimeProvider();
    const gateway = createFakeGateway();
    const session = new RoomSession({
      gateway,
      initial: hostJoin(),
      realtimeProvider: provider,
      displayName: 'Alice Host',
      pollIntervalMs: 0,
      nowMs: () => Date.now(),
      sessionIdSeed: 'presence',
    });
    session.start();
    provider.emitPresence([
      {
        sessionId: 'g1',
        role: 'guest',
        displayName: 'Sam',
        color: 'var(--success)',
        position: { mode: 'reading', blockId: 'b-1', percent: 0 },
        following: true,
      },
      {
        sessionId: 'h1',
        role: 'host',
        displayName: 'Alice',
        color: 'var(--accent-text)',
        position: { mode: 'reading', blockId: 'b-1', percent: 0 },
        following: false,
      },
      {
        sessionId: 'g1',
        role: 'guest',
        displayName: 'Sam',
        color: 'var(--success)',
        position: { mode: 'reading', blockId: 'b-1', percent: 0 },
        following: true,
      },
    ]);
    expect(session.currentState.presence.map((item) => item.sessionId)).toEqual(['h1', 'g1']);
    session.leave();
  });
});
