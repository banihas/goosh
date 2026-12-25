// In-memory Supabase REST/Auth mock + fixtures for Goosh co-reading room edge
// handler tests (Phase 8c). Mirrors the subset of PostgREST the room handlers
// use: equality filters, `is.null`, `gt.`, `in.(...)`, `limit`, insert, patch,
// delete with room cascade, and the room/workspace/collab RPCs.

import {
  generateRoomInviteToken,
  hashRoomInviteToken,
} from '../../../../../supabase/functions/_shared/room_crypto';
import type { RoomConfig } from '../../../../../supabase/functions/_shared/room.ts';
import {
  parseRoomConfig,
  type RoomHandlerInput,
} from '../../../../../supabase/functions/_shared/room_handlers.ts';

export const ALICE = '11111111-1111-4111-8111-111111111111';
export const BOB = '22222222-2222-4222-8222-222222222222';
export const CAROL = '33333333-3333-4333-8333-333333333333';
export const DAVE = '44444444-4444-4444-8444-444444444444';
export const ERIN = '55555555-5555-4555-8555-555555555555';
export const FRANK = '66666666-6666-4666-8666-666666666666';

export const WS_PERSONAL_ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const WS_TEAM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const WS_PERSONAL_FRANK = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const WS_OTHER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

export const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
export const NOW_ISO = new Date(NOW_MS).toISOString();

export const TOKEN_SECRET = 'unit-test-room-token-secret-0123456789abcdef';
export const CHANNEL_SECRET = 'unit-test-room-channel-secret-0123456789abcdef';

export const BASE_ENV: Record<string, string> = {
  SUPABASE_URL: 'https://project.supabase.test',
  SUPABASE_ANON_KEY: 'anon-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  GOOSH_ROOM_TOKEN_SECRET: TOKEN_SECRET,
  GOOSH_ROOM_CHANNEL_SECRET: CHANNEL_SECRET,
  GOOSH_ROOM_MAX_BODY_BYTES: '65536',
};

export const config: RoomConfig = parseRoomConfig(BASE_ENV);

export const USERS: Record<string, { id: string; email: string }> = {
  'token-alice': { id: ALICE, email: 'alice@example.com' },
  'token-bob': { id: BOB, email: 'bob@example.com' },
  'token-carol': { id: CAROL, email: 'carol@example.com' },
  'token-dave': { id: DAVE, email: 'dave@example.com' },
  'token-erin': { id: ERIN, email: 'erin@example.com' },
  'token-frank': { id: FRANK, email: 'frank@example.com' },
};

export const AUTH_ALICE = 'Bearer token-alice';
export const AUTH_BOB = 'Bearer token-bob';
export const AUTH_CAROL = 'Bearer token-carol';
export const AUTH_DAVE = 'Bearer token-dave';
export const AUTH_ERIN = 'Bearer token-erin';
export const AUTH_FRANK = 'Bearer token-frank';

export const FIXED_RANDOM = (): Uint8Array => {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i + 1;
  return bytes;
};
export const OTHER_RANDOM = (): Uint8Array => {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = 255 - i;
  return bytes;
};

export const INVITE_TOKEN = generateRoomInviteToken(FIXED_RANDOM);

export type Row = Record<string, unknown>;

export interface MockState {
  nowMs: number;
  /** false simulates a lapsed hosted entitlement (self-host is always true). */
  collabActiveByUser: Record<string, boolean>;
  workspaceActive: Record<string, boolean>;
  workspaces: Row[];
  members: Row[];
  profiles: Row[];
  rooms: Row[];
  invites: Row[];
  guests: Row[];
  highlights: Row[];
  comments: Row[];
  rateLimits: Map<string, { windowStart: number; count: number }>;
  calls: Array<{ url: string; method: string; body: unknown }>;
  idCounter: number;
  failNextRest: { status: number; message: string } | null;
}

export function sampleSnapshot(overrides: Row = {}): Row {
  return {
    version: 1,
    title: 'Reading Together',
    chapters: [
      {
        id: 'ch-1',
        title: 'Chapter One',
        blocks: [
          { id: 'b-1', kind: 'heading', text: 'Opening', page: 1 },
          {
            id: 'b-2',
            kind: 'paragraph',
            text: 'Shared reading text for everyone in the room.',
            page: 1,
          },
          { id: 'b-3', kind: 'page', text: 'Page 2', page: 2 },
          { id: 'b-4', kind: 'paragraph', text: 'Second chapter body.', page: 2 },
        ],
      },
    ],
    blockCount: 4,
    wordCount: 10,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function createState(overrides: Partial<MockState> = {}): MockState {
  return {
    nowMs: NOW_MS,
    collabActiveByUser: {},
    workspaceActive: {},
    workspaces: [
      { id: WS_PERSONAL_ALICE, name: 'Personal', owner_id: ALICE, kind: 'personal' },
      { id: WS_TEAM, name: 'Team Notes', owner_id: ALICE, kind: 'shared' },
      { id: WS_PERSONAL_FRANK, name: 'Personal', owner_id: FRANK, kind: 'personal' },
      { id: WS_OTHER, name: 'Other Team', owner_id: ERIN, kind: 'shared' },
    ],
    members: [
      { workspace_id: WS_TEAM, user_id: BOB, role: 'editor' },
      { workspace_id: WS_TEAM, user_id: CAROL, role: 'commenter' },
      { workspace_id: WS_TEAM, user_id: DAVE, role: 'viewer' },
    ],
    profiles: [
      { user_id: ALICE, display_name: 'Alice Host' },
      { user_id: BOB, display_name: 'Bob Editor' },
      { user_id: CAROL, display_name: 'Carol Commenter' },
      { user_id: DAVE, display_name: 'Dave Viewer' },
    ],
    rooms: [],
    invites: [],
    guests: [],
    highlights: [],
    comments: [],
    rateLimits: new Map(),
    calls: [],
    idCounter: 0,
    failNextRest: null,
    ...overrides,
  };
}

function nextUuid(state: MockState): string {
  state.idCounter += 1;
  return `90000000-0000-4000-8000-${String(state.idCounter).padStart(12, '0')}`;
}

function tableRows(state: MockState, table: string): Row[] | null {
  switch (table) {
    case 'reading_rooms':
      return state.rooms;
    case 'room_invites':
      return state.invites;
    case 'room_guests':
      return state.guests;
    case 'room_highlights':
      return state.highlights;
    case 'room_comments':
      return state.comments;
    case 'workspaces':
      return state.workspaces;
    case 'workspace_members':
      return state.members;
    case 'profiles':
      return state.profiles;
    default:
      return null;
  }
}

function matchesQuery(row: Row, params: URLSearchParams): boolean {
  for (const [key, raw] of params.entries()) {
    if (key === 'select' || key === 'order' || key === 'limit') continue;
    const value = row[key];
    if (raw.startsWith('eq.')) {
      if (String(value ?? '') !== raw.slice(3)) return false;
    } else if (raw === 'is.null') {
      if (value !== null && value !== undefined) return false;
    } else if (raw === 'not.is.null') {
      if (value === null || value === undefined) return false;
    } else if (raw.startsWith('gt.')) {
      const lhs = typeof value === 'string' ? Date.parse(value) : NaN;
      const rhs = Date.parse(raw.slice(3));
      if (!Number.isFinite(lhs) || !(lhs > rhs)) return false;
    } else if (raw.startsWith('in.(') && raw.endsWith(')')) {
      const list = raw
        .slice(4, -1)
        .split(',')
        .map((item) => item.trim());
      if (!list.includes(String(value ?? ''))) return false;
    }
  }
  return true;
}

function defaultsFor(table: string, row: Row, state: MockState): Row {
  const id = typeof row.id === 'string' && row.id ? row.id : nextUuid(state);
  switch (table) {
    case 'reading_rooms':
      return {
        id,
        status: 'open',
        follow_default: false,
        guest_access_enabled: true,
        max_guests: 25,
        closed_at: null,
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
        ...row,
      };
    case 'room_invites':
      return { id, created_at: NOW_ISO, revoked_at: null, ...row };
    case 'room_guests':
      return {
        id,
        joined_at: NOW_ISO,
        last_seen_at: NOW_ISO,
        revoked_at: null,
        ...row,
      };
    case 'room_highlights':
      return {
        id,
        start_offset: null,
        end_offset: null,
        color: 'amber',
        note: '',
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
        deleted_at: null,
        deleted_by_user_id: null,
        ...row,
      };
    case 'room_comments':
      return {
        id,
        block_id: null,
        quote: null,
        parent_id: null,
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
        deleted_at: null,
        deleted_by_user_id: null,
        ...row,
      };
    default:
      return { id, ...row };
  }
}

function cascadeDeleteRoom(state: MockState, roomId: string): void {
  state.rooms = state.rooms.filter((row) => row.id !== roomId);
  state.invites = state.invites.filter((row) => row.room_id !== roomId);
  state.guests = state.guests.filter((row) => row.room_id !== roomId);
  state.highlights = state.highlights.filter((row) => row.room_id !== roomId);
  state.comments = state.comments.filter((row) => row.room_id !== roomId);
}

function runRpc(state: MockState, name: string, args: Row): Response {
  switch (name) {
    case 'workspace_host_active': {
      const id = String(args.p_workspace_id ?? '');
      return jsonResponse(200, state.workspaceActive[id] !== false);
    }
    case 'collab_entitlement_active': {
      const id = String(args.p_user_id ?? '');
      return jsonResponse(200, state.collabActiveByUser[id] !== false);
    }
    case 'room_actor_check_rate': {
      const actor = String(args.p_actor_key ?? '');
      const action = String(args.p_action ?? '');
      const limit = Number(args.p_limit ?? 0);
      const windowSeconds = Number(args.p_window_seconds ?? 60);
      const nowMs = Date.parse(String(args.p_now ?? NOW_ISO));
      const windowStart = Math.floor(nowMs / 1000 / windowSeconds) * windowSeconds;
      const key = `${actor}|${action}`;
      const current = state.rateLimits.get(key);
      const count = current && current.windowStart === windowStart ? current.count + 1 : 1;
      state.rateLimits.set(key, { windowStart, count });
      return jsonResponse(200, count <= limit);
    }
    case 'room_active_guest_count': {
      const roomId = String(args.p_room_id ?? '');
      const nowMs = Date.parse(String(args.p_now ?? NOW_ISO));
      const count = state.guests.filter(
        (guest) =>
          guest.room_id === roomId &&
          (guest.revoked_at === null || guest.revoked_at === undefined) &&
          Date.parse(String(guest.expires_at)) > nowMs,
      ).length;
      return jsonResponse(200, count);
    }
    case 'room_purge_expired': {
      const nowMs = Date.parse(String(args.p_now ?? NOW_ISO));
      const expired = state.rooms.filter(
        (room) =>
          room.status === 'closed' || Date.parse(String(room.expires_at)) <= nowMs,
      );
      for (const room of expired) cascadeDeleteRoom(state, String(room.id));
      return jsonResponse(200, expired.length);
    }
    default:
      return jsonResponse(404, { message: `unknown_rpc_${name}` });
  }
}

export function createMockFetch(state: MockState): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.headers && !(init.headers instanceof Headers)) {
      for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
        headers[key.toLowerCase()] = value;
      }
    } else if (init?.headers instanceof Headers) {
      init.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    let parsedBody: unknown;
    if (typeof init?.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    state.calls.push({ url: rawUrl, method, body: parsedBody });

    if (url.pathname === '/auth/v1/user') {
      const match = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? '');
      const user = match ? USERS[match[1].trim()] : undefined;
      if (!user) return jsonResponse(401, { error: 'invalid_token' });
      return jsonResponse(200, { id: user.id, email: user.email });
    }

    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      return runRpc(
        state,
        url.pathname.slice('/rest/v1/rpc/'.length),
        (parsedBody as Row | undefined) ?? {},
      );
    }

    if (url.pathname.startsWith('/rest/v1/')) {
      if (state.failNextRest) {
        const fail = state.failNextRest;
        state.failNextRest = null;
        return jsonResponse(fail.status, { message: fail.message });
      }
      const table = url.pathname.slice('/rest/v1/'.length);
      const params = url.searchParams;
      const tableName = tableRows(state, table);
      if (!tableName) return jsonResponse(404, { message: 'unknown_table' });
      const limitRaw = params.get('limit');
      const limit = limitRaw ? Number(limitRaw) : Infinity;

      if (method === 'GET') {
        const rows = tableName.filter((row) => matchesQuery(row, params)).slice(0, limit);
        return jsonResponse(200, rows.map((row) => ({ ...row })));
      }
      if (method === 'POST') {
        const row = defaultsFor(table, (parsedBody as Row) ?? {}, state);
        (tableName as Row[]).push(row);
        return jsonResponse(201, [{ ...row }]);
      }
      if (method === 'PATCH') {
        const patch = (parsedBody as Row) ?? {};
        const updated: Row[] = [];
        for (const row of tableName) {
          if (!matchesQuery(row, params)) continue;
          Object.assign(row, patch);
          updated.push({ ...row });
        }
        return jsonResponse(200, updated);
      }
      if (method === 'DELETE') {
        if (table === 'reading_rooms') {
          for (const row of [...state.rooms]) {
            if (matchesQuery(row, params)) cascadeDeleteRoom(state, String(row.id));
          }
          return jsonResponse(200, []);
        }
        const remaining = tableName.filter((row) => !matchesQuery(row, params));
        if (table === 'room_invites') state.invites = remaining;
        else if (table === 'room_guests') state.guests = remaining;
        else if (table === 'room_highlights') state.highlights = remaining;
        else if (table === 'room_comments') state.comments = remaining;
        return jsonResponse(200, []);
      }
    }
    return jsonResponse(404, { error: 'unmatched_mock_route' });
  }) as typeof fetch;
}

export function handlerInput(
  state: MockState,
  auth: string | null,
  body: unknown,
  extras: Partial<RoomHandlerInput> = {},
): RoomHandlerInput {
  return {
    authorization: auth,
    bodyText: typeof body === 'string' ? body : JSON.stringify(body ?? {}),
    config,
    nowMs: state.nowMs,
    fetchImpl: createMockFetch(state),
    randomBytes: FIXED_RANDOM,
    ...extras,
  };
}

/** Create an open room row directly (optionally with an invite) for a state. */
export async function seedRoom(
  state: MockState,
  options: {
    roomId?: string;
    workspaceId?: string;
    hostId?: string;
    status?: 'open' | 'closed';
    expiresAtMs?: number;
    guestAccessEnabled?: boolean;
    maxGuests?: number;
    followDefault?: boolean;
    inviteToken?: string | null;
    inviteExpiresAtMs?: number;
    inviteRevoked?: boolean;
  } = {},
): Promise<{ roomId: string; inviteToken: string | null; inviteHash: string | null }> {
  state.idCounter += 1;
  const roomId = options.roomId ?? `70000000-0000-4000-8000-${String(state.idCounter).padStart(12, '0')}`;
  const snapshot = sampleSnapshot();
  const { validateRoomSnapshot } = await import(
    '../../../../../supabase/functions/_shared/room_snapshot.ts'
  );
  const validation = validateRoomSnapshot(snapshot, {
    maxSnapshotBytes: config.maxSnapshotBytes,
    maxBlocks: config.maxBlocks,
    maxWords: config.maxWords,
    maxChapters: config.maxChapters,
    maxBlockChars: config.maxBlockChars,
    maxTitleLength: config.maxTitleLength,
  });
  if (!validation.ok) throw new Error('bad fixture snapshot');
  state.rooms.push({
    id: roomId,
    workspace_id: options.workspaceId ?? WS_TEAM,
    host_id: options.hostId ?? ALICE,
    title: 'Reading Together',
    content_kind: 'document',
    source_label: 'Reading Together',
    snapshot: validation.snapshot,
    snapshot_hash: 'a'.repeat(64),
    block_count: validation.snapshot.blockCount,
    status: options.status ?? 'open',
    follow_default: options.followDefault ?? true,
    guest_access_enabled: options.guestAccessEnabled ?? true,
    max_guests: options.maxGuests ?? 25,
    expires_at: new Date(options.expiresAtMs ?? NOW_MS + 12 * 3_600_000).toISOString(),
    closed_at: options.status === 'closed' ? NOW_ISO : null,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
  });
  let inviteToken: string | null = null;
  let inviteHash: string | null = null;
  if (options.inviteToken !== null) {
    inviteToken = options.inviteToken ?? INVITE_TOKEN;
    inviteHash = await hashRoomInviteToken(inviteToken);
    state.invites.push({
      id: `71000000-0000-4000-8000-${String(state.idCounter).padStart(12, '0')}`,
      room_id: roomId,
      token_hash: inviteHash,
      created_by: options.hostId ?? ALICE,
      created_at: NOW_ISO,
      expires_at: new Date(
        options.inviteExpiresAtMs ?? NOW_MS + 12 * 3_600_000,
      ).toISOString(),
      revoked_at: options.inviteRevoked ? NOW_ISO : null,
    });
  }
  return { roomId, inviteToken, inviteHash };
}
