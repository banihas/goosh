import { describe, expect, it } from 'vitest';
import {
  parseWorkspaceConfig,
  type WorkspaceConfig,
} from '../../../../supabase/functions/_shared/workspace.ts';
import {
  generateInviteToken,
  hashInviteToken,
  isInviteTokenFormat,
} from '../../../../supabase/functions/_shared/workspace.ts';
import {
  handleProfileUpdate,
  handleWorkspaceCreate,
  handleWorkspaceDelete,
  handleWorkspaceDetail,
  handleWorkspaceInviteAccept,
  handleWorkspaceInviteCreate,
  handleWorkspaceInviteList,
  handleWorkspaceInviteRevoke,
  handleWorkspaceList,
  handleWorkspaceMemberRemove,
  handleWorkspaceMemberRole,
  handleWorkspaceMembersList,
  handleWorkspaceUpdate,
  type WorkspaceHandlerInput,
} from '../../../../supabase/functions/_shared/workspace_handlers.ts';
import { runWorkspaceJsonFunction } from '../../../../supabase/functions/_shared/workspace_entry.ts';

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const CAROL = '33333333-3333-4333-8333-333333333333';
const DAVE = '44444444-4444-4444-8444-444444444444';
const ERIN = '55555555-5555-4555-8555-555555555555';
const FRANK = '66666666-6666-4666-8666-666666666666';

const WS_TEAM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WS_OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const WS_PAUSED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const WS_ALICE_PERSONAL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const WS_BOB_PERSONAL = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const WS_CAROL_PERSONAL = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const WS_DAVE_PERSONAL = 'a0a0a0a0-a0a0-4a0a-8a0a-a0a0a0a0a0a0';
const WS_ERIN_PERSONAL = 'b0b0b0b0-b0b0-4b0b-8b0b-b0b0b0b0b0b0';

const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();

const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://project.supabase.test',
  SUPABASE_ANON_KEY: 'anon-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  GOOSH_COLLAB_MAX_BODY_BYTES: '8192',
};
const config: WorkspaceConfig = parseWorkspaceConfig(ENV);

const USERS: Record<string, { id: string; email: string }> = {
  'token-alice': { id: ALICE, email: 'alice@example.com' },
  'token-bob': { id: BOB, email: 'bob@example.com' },
  'token-carol': { id: CAROL, email: 'carol@example.com' },
  'token-dave': { id: DAVE, email: 'dave@example.com' },
  'token-erin': { id: ERIN, email: 'erin@example.com' },
  'token-frank': { id: FRANK, email: 'frank@example.com' },
};

const AUTH_ALICE = 'Bearer token-alice';
const AUTH_BOB = 'Bearer token-bob';
const AUTH_DAVE = 'Bearer token-dave';
const AUTH_ERIN = 'Bearer token-erin';
const AUTH_FRANK = 'Bearer token-frank';

const FIXED_RANDOM = (): Uint8Array => {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i;
  return bytes;
};
const OTHER_RANDOM = (): Uint8Array => {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = 255 - i;
  return bytes;
};
const FIXED_TOKEN = generateInviteToken(FIXED_RANDOM).token;

type Row = Record<string, unknown>;

interface MockState {
  hosted: boolean;
  collabAccess: Record<string, boolean>;
  workspaces: Row[];
  members: Row[];
  invitations: Row[];
  profiles: Row[];
  publications: Row[];
  calls: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
  }>;
  errorFor: ((rpc: string, args: Row) => string | null) | null;
  deniedRateActions: string[];
  nowMs: number;
  idCounter: number;
  sawInvitationHashSelect: boolean;
}

function nextUuid(state: MockState): string {
  state.idCounter += 1;
  return `90000000-0000-4000-8000-${String(state.idCounter).padStart(12, '0')}`;
}

function workspaceRow(
  id: string,
  name: string,
  ownerId: string,
  kind: 'personal' | 'shared',
): Row {
  return {
    id,
    name,
    owner_id: ownerId,
    kind,
    created_by: ownerId,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
  };
}

function memberRow(
  workspaceId: string,
  userId: string,
  role: string,
  offsetSeconds = 0,
): Row {
  const stamp = new Date(NOW_MS + offsetSeconds * 1000).toISOString();
  return {
    workspace_id: workspaceId,
    user_id: userId,
    role,
    created_at: stamp,
    updated_at: stamp,
  };
}

function createState(overrides: Partial<MockState> = {}): MockState {
  const state: MockState = {
    hosted: true,
    collabAccess: {
      [ALICE]: true,
      [BOB]: false,
      [CAROL]: true,
      [DAVE]: false,
      [ERIN]: false,
    },
    workspaces: [
      workspaceRow(WS_ALICE_PERSONAL, 'Personal workspace', ALICE, 'personal'),
      workspaceRow(WS_BOB_PERSONAL, 'Personal workspace', BOB, 'personal'),
      workspaceRow(WS_CAROL_PERSONAL, 'Personal workspace', CAROL, 'personal'),
      workspaceRow(WS_DAVE_PERSONAL, 'Personal workspace', DAVE, 'personal'),
      workspaceRow(WS_ERIN_PERSONAL, 'Personal workspace', ERIN, 'personal'),
      workspaceRow(WS_TEAM, 'Team Notes', ALICE, 'shared'),
      workspaceRow(WS_OTHER, 'Carol Studio', CAROL, 'shared'),
      workspaceRow(WS_PAUSED, 'Dave Paused', DAVE, 'shared'),
    ],
    members: [
      memberRow(WS_ALICE_PERSONAL, ALICE, 'owner'),
      memberRow(WS_BOB_PERSONAL, BOB, 'owner'),
      memberRow(WS_CAROL_PERSONAL, CAROL, 'owner'),
      memberRow(WS_DAVE_PERSONAL, DAVE, 'owner'),
      memberRow(WS_ERIN_PERSONAL, ERIN, 'owner'),
      memberRow(WS_TEAM, ALICE, 'owner'),
      memberRow(WS_TEAM, BOB, 'editor', 1),
      memberRow(WS_TEAM, CAROL, 'viewer', 2),
      memberRow(WS_OTHER, CAROL, 'owner'),
      memberRow(WS_PAUSED, DAVE, 'owner'),
      memberRow(WS_PAUSED, BOB, 'viewer', 3),
    ],
    invitations: [],
    profiles: [
      {
        user_id: ALICE,
        display_name: 'Alice Host',
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
      },
      {
        user_id: BOB,
        display_name: 'Bob Builder',
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
      },
      {
        user_id: CAROL,
        display_name: 'Carol Member',
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
      },
      {
        user_id: DAVE,
        display_name: 'Dave Guest',
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
      },
      {
        user_id: ERIN,
        display_name: 'Erin Free',
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
      },
      {
        user_id: FRANK,
        display_name: 'Frank Free',
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
      },
    ],
    publications: [],
    calls: [],
    errorFor: null,
    deniedRateActions: [],
    nowMs: NOW_MS,
    idCounter: 0,
    sawInvitationHashSelect: false,
    ...overrides,
  };
  return state;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function projectRow(row: Row, select: string | null): Row {
  if (!select || select === '*') return { ...row };
  const fields = select
    .split(',')
    .map((field) => field.trim())
    .filter(Boolean);
  const out: Row = {};
  for (const field of fields) {
    if (field in row) out[field] = row[field];
  }
  return out;
}

function matchesQuery(row: Row, params: URLSearchParams): boolean {
  for (const [key, value] of params.entries()) {
    if (['select', 'order', 'limit', 'on_conflict', 'columns'].includes(key)) continue;
    if (value.startsWith('eq.')) {
      if (String(row[key] ?? '') !== value.slice(3)) return false;
    } else if (value.startsWith('in.(') && value.endsWith(')')) {
      const list = value
        .slice(4, -1)
        .split(',')
        .filter(Boolean);
      if (!list.includes(String(row[key] ?? ''))) return false;
    }
  }
  return true;
}

function sanitizeName(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function rpcError(code: string): Response {
  return jsonResponse(400, { message: code });
}

function isOwner(
  state: MockState,
  workspace: Row,
  userId: string,
): boolean {
  if (workspace.owner_id === userId) return true;
  return state.members.some(
    (member) =>
      member.workspace_id === workspace.id &&
      member.user_id === userId &&
      member.role === 'owner',
  );
}

function hostActive(state: MockState, workspaceId: string): boolean {
  const workspace = state.workspaces.find((item) => item.id === workspaceId);
  if (!workspace) return false;
  if (!state.hosted) return true;
  if (state.collabAccess[String(workspace.owner_id)] === true) return true;
  return state.members.some(
    (member) =>
      member.workspace_id === workspaceId &&
      member.role === 'owner' &&
      state.collabAccess[String(member.user_id)] === true,
  );
}

function invitationView(row: Row, nowMs: number): Row {
  const revokedAt = (row.revoked_at as string | null) ?? null;
  const acceptedAt = (row.accepted_at as string | null) ?? null;
  const expiresAt = String(row.expires_at);
  const status = acceptedAt
    ? 'accepted'
    : revokedAt
      ? 'revoked'
      : Date.parse(expiresAt) <= nowMs
        ? 'expired'
        : 'pending';
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    role: row.role,
    email: row.email ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    expires_at: row.expires_at,
    revoked_at: revokedAt,
    accepted_at: acceptedAt,
    accepted_by: row.accepted_by ?? null,
    status,
  };
}

function runRpc(state: MockState, name: string, args: Row): Response {
  if (state.errorFor) {
    const forced = state.errorFor(name, args);
    if (forced) return rpcError(forced);
  }
  const nowMs = args.p_now ? Date.parse(String(args.p_now)) : state.nowMs;
  const nowIso = new Date(Number.isFinite(nowMs) ? nowMs : state.nowMs).toISOString();

  if (name === 'workspace_host_active') {
    return jsonResponse(200, hostActive(state, String(args.p_workspace_id)));
  }

  if (name === 'collab_check_rate') {
    const action = String(args.p_action ?? '');
    return jsonResponse(
      200,
      !state.deniedRateActions.includes(action) &&
        typeof args.p_limit === 'number' &&
        args.p_limit > 0 &&
        typeof args.p_window_seconds === 'number' &&
        args.p_window_seconds > 0,
    );
  }

  if (name === 'create_shared_workspace') {
    const userId = String(args.p_user_id);
    if (state.hosted && state.collabAccess[userId] !== true) {
      return rpcError('collab_required');
    }
    const nameValue = sanitizeName(String(args.p_name ?? ''));
    if (nameValue.length < 1 || nameValue.length > 80) {
      return rpcError('invalid_name');
    }
    const owned = state.workspaces.filter(
      (item) => item.owner_id === userId && item.kind === 'shared',
    ).length;
    if (owned >= 10) return rpcError('workspace_cap_reached');
    const row = {
      id: nextUuid(state),
      name: nameValue,
      owner_id: userId,
      kind: 'shared',
      created_by: userId,
      created_at: nowIso,
      updated_at: nowIso,
    };
    state.workspaces.push(row);
    state.members.push(memberRow(row.id, userId, 'owner'));
    return jsonResponse(200, row);
  }

  if (name === 'rename_shared_workspace') {
    const workspace = state.workspaces.find(
      (item) => item.id === args.p_workspace_id,
    );
    if (!workspace) return rpcError('workspace_not_found');
    if (workspace.kind !== 'shared') return rpcError('personal_workspace');
    if (!isOwner(state, workspace, String(args.p_actor_id))) return rpcError('not_owner');
    if (!hostActive(state, String(workspace.id))) return rpcError('host_inactive');
    const nameValue = sanitizeName(String(args.p_name ?? ''));
    if (nameValue.length < 1 || nameValue.length > 80) return rpcError('invalid_name');
    workspace.name = nameValue;
    workspace.updated_at = nowIso;
    return jsonResponse(200, workspace);
  }

  if (name === 'create_workspace_invitation') {
    const workspace = state.workspaces.find(
      (item) => item.id === args.p_workspace_id,
    );
    if (!workspace) return rpcError('workspace_not_found');
    if (workspace.kind !== 'shared') return rpcError('personal_workspace');
    if (!isOwner(state, workspace, String(args.p_actor_id))) return rpcError('not_owner');
    if (!hostActive(state, String(workspace.id))) return rpcError('host_inactive');
    const role = String(args.p_role ?? '');
    if (!['editor', 'commenter', 'viewer'].includes(role)) return rpcError('invalid_role');
    const tokenHash = String(args.p_token_hash ?? '');
    if (!/^[0-9a-f]{64}$/.test(tokenHash)) return rpcError('invite_invalid');
    const expiresAt = args.p_expires_at ? String(args.p_expires_at) : '';
    if (
      !expiresAt ||
      Date.parse(expiresAt) <= nowMs ||
      Date.parse(expiresAt) > nowMs + 30 * 24 * 3600 * 1000
    ) {
      return rpcError('invalid_expiry');
    }
    const pending = state.invitations.filter(
      (item) =>
        item.workspace_id === workspace.id &&
        !item.accepted_at &&
        !item.revoked_at &&
        Date.parse(String(item.expires_at)) > nowMs,
    ).length;
    if (pending >= 20) return rpcError('pending_invite_cap_reached');
    const row: Row = {
      id: nextUuid(state),
      workspace_id: workspace.id,
      token_hash: tokenHash,
      role,
      email: args.p_email ?? null,
      created_by: args.p_actor_id,
      created_at: nowIso,
      expires_at: expiresAt,
      revoked_at: null,
      accepted_at: null,
      accepted_by: null,
    };
    state.invitations.push(row);
    return jsonResponse(200, invitationView(row, nowMs));
  }

  if (name === 'revoke_workspace_invitation') {
    const workspace = state.workspaces.find(
      (item) => item.id === args.p_workspace_id,
    );
    if (!workspace) return rpcError('workspace_not_found');
    if (!isOwner(state, workspace, String(args.p_actor_id))) return rpcError('not_owner');
    if (!hostActive(state, String(workspace.id))) return rpcError('host_inactive');
    const invitation = state.invitations.find(
      (item) =>
        item.id === args.p_invitation_id && item.workspace_id === workspace.id,
    );
    if (!invitation) return rpcError('invite_invalid');
    if (invitation.accepted_at) return rpcError('invite_used');
    if (!invitation.revoked_at) invitation.revoked_at = nowIso;
    return jsonResponse(200, invitationView(invitation, nowMs));
  }

  if (name === 'redeem_workspace_invitation') {
    const invitation = state.invitations.find(
      (item) => item.token_hash === args.p_token_hash,
    );
    if (!invitation) return rpcError('invite_invalid');
    const workspace = state.workspaces.find(
      (item) => item.id === invitation.workspace_id,
    );
    if (!workspace || workspace.kind !== 'shared') return rpcError('invite_invalid');
    if (!hostActive(state, String(workspace.id))) return rpcError('host_inactive');
    const existing = state.members.find(
      (item) =>
        item.workspace_id === workspace.id && item.user_id === args.p_user_id,
    );
    if (existing) {
      return jsonResponse(200, {
        workspace_id: workspace.id,
        workspace_name: workspace.name,
        role: existing.role,
        already_member: true,
      });
    }
    if (invitation.revoked_at) return rpcError('invite_revoked');
    if (invitation.accepted_at) return rpcError('invite_used');
    if (Date.parse(String(invitation.expires_at)) <= nowMs) {
      return rpcError('invite_expired');
    }
    if (
      invitation.email &&
      String(invitation.email).toLowerCase() !==
        String(args.p_user_email ?? '').trim().toLowerCase()
    ) {
      return rpcError('email_mismatch');
    }
    const count = state.members.filter(
      (item) => item.workspace_id === workspace.id,
    ).length;
    if (count >= 50) return rpcError('member_cap_reached');
    state.members.push(
      memberRow(String(workspace.id), String(args.p_user_id), String(invitation.role)),
    );
    invitation.accepted_at = nowIso;
    invitation.accepted_by = args.p_user_id;
    return jsonResponse(200, {
      workspace_id: workspace.id,
      workspace_name: workspace.name,
      role: invitation.role,
      already_member: false,
    });
  }

  if (name === 'update_workspace_member_role') {
    const workspace = state.workspaces.find(
      (item) => item.id === args.p_workspace_id,
    );
    if (!workspace) return rpcError('workspace_not_found');
    if (workspace.kind !== 'shared') return rpcError('personal_workspace');
    if (!isOwner(state, workspace, String(args.p_actor_id))) return rpcError('not_owner');
    if (!hostActive(state, String(workspace.id))) return rpcError('host_inactive');
    const role = String(args.p_role);
    if (!['owner', 'editor', 'commenter', 'viewer'].includes(role)) {
      return rpcError('invalid_role');
    }
    const target = state.members.find(
      (item) =>
        item.workspace_id === workspace.id && item.user_id === args.p_target_id,
    );
    if (!target) return rpcError('member_not_found');
    if (target.role === 'owner' && role !== 'owner') {
      const owners = state.members.filter(
        (item) => item.workspace_id === workspace.id && item.role === 'owner',
      );
      if (owners.length <= 1) return rpcError('last_owner');
      if (workspace.owner_id === args.p_target_id) {
        const next = owners.find((item) => item.user_id !== args.p_target_id);
        if (next) workspace.owner_id = next.user_id;
      }
    }
    target.role = role;
    target.updated_at = nowIso;
    return jsonResponse(200, target);
  }

  if (name === 'remove_workspace_member') {
    const workspace = state.workspaces.find(
      (item) => item.id === args.p_workspace_id,
    );
    if (!workspace) return rpcError('workspace_not_found');
    if (workspace.kind !== 'shared') return rpcError('personal_workspace');
    if (
      args.p_actor_id !== args.p_target_id &&
      !isOwner(state, workspace, String(args.p_actor_id))
    ) {
      return rpcError('not_owner');
    }
    if (!hostActive(state, String(workspace.id))) return rpcError('host_inactive');
    const target = state.members.find(
      (item) =>
        item.workspace_id === workspace.id && item.user_id === args.p_target_id,
    );
    if (!target) return rpcError('member_not_found');
    if (target.role === 'owner') {
      const owners = state.members.filter(
        (item) => item.workspace_id === workspace.id && item.role === 'owner',
      );
      if (owners.length <= 1) return rpcError('last_owner');
      if (workspace.owner_id === args.p_target_id) {
        const next = owners.find((item) => item.user_id !== args.p_target_id);
        if (next) workspace.owner_id = next.user_id;
      }
    }
    state.members = state.members.filter(
      (item) =>
        !(
          item.workspace_id === workspace.id && item.user_id === args.p_target_id
        ),
    );
    return jsonResponse(200, {
      workspace_id: workspace.id,
      user_id: args.p_target_id,
      removed: true,
      owner_id: workspace.owner_id,
    });
  }

  if (name === 'delete_shared_workspace') {
    const workspace = state.workspaces.find(
      (item) => item.id === args.p_workspace_id,
    );
    if (!workspace) return rpcError('workspace_not_found');
    if (workspace.kind !== 'shared') return rpcError('personal_workspace');
    if (!isOwner(state, workspace, String(args.p_actor_id))) return rpcError('not_owner');
    if (!hostActive(state, String(workspace.id))) return rpcError('host_inactive');
    if (state.publications.some((item) => item.workspace_id === workspace.id)) {
      return rpcError('publications_exist');
    }
    state.workspaces = state.workspaces.filter((item) => item.id !== workspace.id);
    state.members = state.members.filter(
      (item) => item.workspace_id !== workspace.id,
    );
    state.invitations = state.invitations.filter(
      (item) => item.workspace_id !== workspace.id,
    );
    return jsonResponse(200, { workspace_id: workspace.id, deleted: true });
  }

  if (name === 'update_display_name_for_user') {
    const nameValue = sanitizeName(String(args.p_name ?? ''));
    if (nameValue.length < 1 || nameValue.length > 60) {
      return rpcError('invalid_display_name');
    }
    const existing = state.profiles.find(
      (item) => item.user_id === args.p_user_id,
    );
    if (existing) {
      existing.display_name = nameValue;
      existing.updated_at = nowIso;
    } else {
      state.profiles.push({
        user_id: args.p_user_id,
        display_name: nameValue,
        created_at: nowIso,
        updated_at: nowIso,
      });
    }
    return jsonResponse(200, nameValue);
  }

  return jsonResponse(404, { message: 'unknown_rpc' });
}

function createMockFetch(state: MockState): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl);
    const method = (
      init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')
    ).toUpperCase();
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders) {
      if (rawHeaders instanceof Headers) {
        rawHeaders.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
      } else if (Array.isArray(rawHeaders)) {
        for (const [key, value] of rawHeaders) headers[key.toLowerCase()] = value;
      } else {
        for (const [key, value] of Object.entries(rawHeaders)) {
          headers[key.toLowerCase()] = value;
        }
      }
    }
    let parsedBody: unknown;
    if (typeof init?.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    state.calls.push({ url: rawUrl, method, headers, body: parsedBody });

    if (url.pathname === '/auth/v1/user') {
      const match = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? '');
      const user = match ? USERS[match[1].trim()] : undefined;
      if (!user) return jsonResponse(401, { error: 'invalid_token' });
      return jsonResponse(200, { id: user.id, email: user.email });
    }

    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const rpcName = url.pathname.slice('/rest/v1/rpc/'.length);
      const args = (parsedBody as Row | undefined) ?? {};
      return runRpc(state, rpcName, args);
    }

    if (url.pathname.startsWith('/rest/v1/')) {
      const table = url.pathname.slice('/rest/v1/'.length);
      const params = url.searchParams;
      const select = params.get('select');
      const tables: Record<string, Row[]> = {
        workspaces: state.workspaces,
        workspace_members: state.members,
        workspace_invitations: state.invitations,
        profiles: state.profiles,
      };
      const rows = tables[table];
      if (!rows) return jsonResponse(404, { message: 'unknown_table' });
      if (table === 'workspace_invitations' && select?.includes('token_hash')) {
        state.sawInvitationHashSelect = true;
      }
      const filtered = rows
        .filter((row) => matchesQuery(row, params))
        .map((row) => {
          const projected = projectRow(row, select);
          if (table === 'workspace_invitations') delete projected.token_hash;
          return projected;
        });
      return jsonResponse(200, filtered);
    }

    return jsonResponse(404, { error: 'unmatched mock route' });
  }) as typeof fetch;
}

function handlerInput(
  state: MockState,
  auth: string | null,
  body: unknown,
  extras: Partial<WorkspaceHandlerInput> = {},
): WorkspaceHandlerInput {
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

describe('shared workspace edge function handlers', () => {
  it('wraps JSON functions with CORS, OPTIONS, and 405 handling', async () => {
    const options = await runWorkspaceJsonFunction(
      new Request('https://example.test/functions/v1/workspace-list', {
        method: 'OPTIONS',
      }),
      handleWorkspaceList,
      ENV,
    );
    expect(options.status).toBe(200);
    expect(options.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const get = await runWorkspaceJsonFunction(
      new Request('https://example.test/functions/v1/workspace-list', {
        method: 'GET',
      }),
      handleWorkspaceList,
      ENV,
    );
    expect(get.status).toBe(405);
    expect((await get.json()) as Row).toEqual({ error: 'method_not_allowed' });
  });

  it('rejects missing or invalid auth and oversized/invalid payloads', async () => {
    const state = createState();
    const anon = await handleWorkspaceList(handlerInput(state, null, {}));
    expect(anon.status).toBe(401);
    expect(anon.body).toEqual({ error: 'unauthorized' });

    const badToken = await handleWorkspaceCreate(
      handlerInput(state, 'Bearer nope', { name: 'Team' }),
    );
    expect(badToken.status).toBe(401);

    const invalidJson = await handleWorkspaceCreate(
      handlerInput(state, AUTH_ALICE, '{not json'),
    );
    expect(invalidJson.status).toBe(400);
    expect(invalidJson.body).toEqual({ error: 'invalid_payload' });

    const huge = await handleWorkspaceCreate(
      handlerInput(state, AUTH_ALICE, { name: 'x'.repeat(9000) }),
    );
    expect(huge.status).toBe(413);
    expect(huge.body).toEqual({ error: 'payload_too_large' });

    const notObject = await handleWorkspaceCreate(
      handlerInput(state, AUTH_ALICE, '[]'),
    );
    expect(notObject.status).toBe(400);
    expect(notObject.body).toEqual({ error: 'invalid_payload' });
  });

  it('creates shared workspaces with hosted entitlement gating, validation, caps, and self-host parity', async () => {
    const state = createState();
    const free = await handleWorkspaceCreate(
      handlerInput(state, AUTH_BOB, { name: 'Bob Team' }),
    );
    expect(free.status).toBe(403);
    expect(free.body).toEqual({ error: 'collab_required' });

    const badName = await handleWorkspaceCreate(
      handlerInput(state, AUTH_ALICE, { name: '  <b> </b>  ' }),
    );
    expect(badName.status).toBe(400);
    expect(badName.body).toEqual({ error: 'invalid_name' });

    const tooLong = await handleWorkspaceCreate(
      handlerInput(state, AUTH_ALICE, { name: 'a'.repeat(81) }),
    );
    expect(tooLong.body).toEqual({ error: 'invalid_name' });

    const created = await handleWorkspaceCreate(
      handlerInput(state, AUTH_ALICE, { name: '  <b>Research</b> Team  ' }),
    );
    expect(created.status).toBe(200);
    expect(created.body.ok).toBe(true);
    expect(created.body.role).toBe('owner');
    const workspace = created.body.workspace as Row;
    expect(workspace).toMatchObject({
      name: 'Research Team',
      kind: 'shared',
      ownerId: ALICE,
      role: 'owner',
      isOwner: true,
      hostActive: true,
      memberCount: 1,
    });
    expect(JSON.stringify(created.body)).not.toContain('token');

    // Owned-shared cap: 10 existing shared workspaces -> error.
    state.errorFor = (rpc) =>
      rpc === 'create_shared_workspace' ? 'workspace_cap_reached' : null;
    const capped = await handleWorkspaceCreate(
      handlerInput(state, AUTH_ALICE, { name: 'Eleventh' }),
    );
    expect(capped.status).toBe(409);
    expect(capped.body).toEqual({ error: 'workspace_cap_reached' });
    state.errorFor = (rpc) => (rpc === 'create_shared_workspace' ? 'rate_limited' : null);
    const limited = await handleWorkspaceCreate(
      handlerInput(state, AUTH_ALICE, { name: 'Limited' }),
    );
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: 'rate_limited' });
    state.errorFor = null;

    // Self-host parity: free user can create with hosted_mode off.
    const selfHost = createState({ hosted: false });
    const selfHostCreated = await handleWorkspaceCreate(
      handlerInput(selfHost, AUTH_BOB, { name: 'Self Host Team' }),
    );
    expect(selfHostCreated.status).toBe(200);
    expect((selfHostCreated.body.workspace as Row).kind).toBe('shared');
  });

  it('lists only the caller’s personal and shared workspaces with safe metadata and host state', async () => {
    const state = createState();
    const aliceList = await handleWorkspaceList(handlerInput(state, AUTH_ALICE, {}));
    expect(aliceList.status).toBe(200);
    const aliceRows = aliceList.body.workspaces as Row[];
    expect(aliceRows.map((row) => row.id).sort()).toEqual(
      [WS_ALICE_PERSONAL, WS_TEAM].sort(),
    );
    const team = aliceRows.find((row) => row.id === WS_TEAM)!;
    expect(team).toMatchObject({
      kind: 'shared',
      role: 'owner',
      isOwner: true,
      hostActive: true,
      memberCount: 3,
    });
    expect(JSON.stringify(aliceList.body)).not.toContain('@example.com');
    expect(JSON.stringify(aliceList.body)).not.toContain('token_hash');

    const bobList = await handleWorkspaceList(handlerInput(state, AUTH_BOB, {}));
    const bobRows = bobList.body.workspaces as Row[];
    expect(bobRows.map((row) => row.id).sort()).toEqual(
      [WS_BOB_PERSONAL, WS_TEAM, WS_PAUSED].sort(),
    );
    const paused = bobRows.find((row) => row.id === WS_PAUSED)!;
    expect(paused.hostActive).toBe(false);
    expect(paused.role).toBe('viewer');
    const bobTeam = bobRows.find((row) => row.id === WS_TEAM)!;
    expect(bobTeam.role).toBe('editor');
    expect(bobRows.some((row) => row.id === WS_ALICE_PERSONAL)).toBe(false);

    const erinList = await handleWorkspaceList(handlerInput(state, AUTH_ERIN, {}));
    expect((erinList.body.workspaces as Row[]).map((row) => row.id)).toEqual([
      WS_ERIN_PERSONAL,
    ]);

    // Self-hosted list never marks shared workspaces paused.
    const selfHost = createState({ hosted: false });
    const selfHostList = await handleWorkspaceList(handlerInput(selfHost, AUTH_BOB, {}));
    const selfHostRows = selfHostList.body.workspaces as Row[];
    expect(selfHostRows.every((row) => row.hostActive === true)).toBe(true);
  });

  it('returns workspace detail with deduped safe members and owner-only invitation metadata', async () => {
    const state = createState();
    state.invitations.push({
      id: '10000000-0000-4000-8000-000000000001',
      workspace_id: WS_TEAM,
      token_hash: 'a'.repeat(64),
      role: 'editor',
      email: 'invitee@example.com',
      created_by: ALICE,
      created_at: NOW_ISO,
      expires_at: new Date(NOW_MS + 3600_000).toISOString(),
      revoked_at: null,
      accepted_at: null,
      accepted_by: null,
    });
    state.invitations.push({
      id: '10000000-0000-4000-8000-000000000002',
      workspace_id: WS_TEAM,
      token_hash: 'b'.repeat(64),
      role: 'viewer',
      email: null,
      created_by: ALICE,
      created_at: NOW_ISO,
      expires_at: new Date(NOW_MS + 3600_000).toISOString(),
      revoked_at: null,
      accepted_at: NOW_ISO,
      accepted_by: BOB,
    });

    const ownerDetail = await handleWorkspaceDetail(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM }),
    );
    expect(ownerDetail.status).toBe(200);
    expect(ownerDetail.body.workspace).toMatchObject({
      id: WS_TEAM,
      name: 'Team Notes',
      role: 'owner',
      hostActive: true,
    });
    const members = ownerDetail.body.members as Row[];
    expect(members.map((member) => member.userId).sort()).toEqual(
      [ALICE, BOB, CAROL].sort(),
    );
    for (const member of members) {
      expect(Object.keys(member).sort()).toEqual(
        ['displayName', 'isYou', 'joinedAt', 'role', 'userId'].sort(),
      );
      expect(JSON.stringify(member)).not.toContain('@example.com');
    }
    expect(members.find((member) => member.userId === BOB)).toMatchObject({
      displayName: 'Bob Builder',
      role: 'editor',
      isYou: false,
    });
    const invitations = ownerDetail.body.invitations as Row[];
    expect(invitations).toHaveLength(1);
    expect(invitations[0]).toMatchObject({
      id: '10000000-0000-4000-8000-000000000001',
      role: 'editor',
      email: 'invitee@example.com',
      status: 'pending',
    });
    expect(JSON.stringify(ownerDetail.body)).not.toContain('a'.repeat(64));
    expect(JSON.stringify(ownerDetail.body)).not.toContain('token_hash');
    expect(state.sawInvitationHashSelect).toBe(false);

    // Member non-owner gets members but no invitations; only workspace members'
    // profiles are fetched.
    const memberDetail = await handleWorkspaceDetail(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_TEAM }),
    );
    expect(memberDetail.status).toBe(200);
    expect(memberDetail.body.invitations).toBeUndefined();
    expect(memberDetail.body.workspace).toMatchObject({ role: 'editor', isOwner: false });
    const profileCall = state.calls.find((call) =>
      call.url.includes('/rest/v1/profiles?'),
    );
    expect(profileCall?.url).toContain(ALICE);
    expect(profileCall?.url).toContain(BOB);
    expect(profileCall?.url).toContain(CAROL);
    expect(profileCall?.url).not.toContain(ERIN);

    // Non-member and missing workspace are denied without details.
    const nonMember = await handleWorkspaceDetail(
      handlerInput(state, AUTH_ERIN, { workspaceId: WS_TEAM }),
    );
    expect(nonMember.status).toBe(403);
    expect(nonMember.body).toEqual({ error: 'not_member' });
    const missing = await handleWorkspaceDetail(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: '99999999-9999-4999-8999-999999999999',
      }),
    );
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'not_found' });
    const invalid = await handleWorkspaceDetail(
      handlerInput(state, AUTH_ALICE, { workspaceId: 'nope' }),
    );
    expect(invalid.body).toEqual({ error: 'invalid_workspace' });

    // Host lapse pauses detail for everyone, including free invited members.
    const pausedDetail = await handleWorkspaceDetail(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_PAUSED }),
    );
    expect(pausedDetail.status).toBe(403);
    expect(pausedDetail.body).toEqual({ error: 'host_inactive' });
  });

  it('lists members without invitations and denies non-members', async () => {
    const state = createState();
    state.invitations.push({
      id: '10000000-0000-4000-8000-000000000001',
      workspace_id: WS_TEAM,
      token_hash: 'a'.repeat(64),
      role: 'editor',
      email: 'invitee@example.com',
      created_by: ALICE,
      created_at: NOW_ISO,
      expires_at: new Date(NOW_MS + 3600_000).toISOString(),
      revoked_at: null,
      accepted_at: null,
      accepted_by: null,
    });
    const ownerMembers = await handleWorkspaceMembersList(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM }),
    );
    expect(ownerMembers.status).toBe(200);
    expect(ownerMembers.body.members).toHaveLength(3);
    expect(ownerMembers.body.invitations).toBeUndefined();

    const outsider = await handleWorkspaceMembersList(
      handlerInput(state, AUTH_ERIN, { workspaceId: WS_TEAM }),
    );
    expect(outsider.status).toBe(403);
    expect(outsider.body).toEqual({ error: 'not_member' });

    const paused = await handleWorkspaceMembersList(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_PAUSED }),
    );
    expect(paused.status).toBe(403);
    expect(paused.body).toEqual({ error: 'host_inactive' });
  });

  it('creates owner-only expiring invite links: raw token once, SHA-256 hash stored only', async () => {
    const state = createState();
    const tokenHash = await hashInviteToken(FIXED_TOKEN);

    const created = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        role: 'editor',
        email: '  NEW.Person@Example.com ',
      }),
    );
    expect(created.status).toBe(200);
    expect(created.body.ok).toBe(true);
    expect(created.body.token).toBe(FIXED_TOKEN);
    expect(isInviteTokenFormat(created.body.token)).toBe(true);
    expect(created.body.token).toHaveLength(43);
    expect(created.body.joinPath).toBe(`/join/${FIXED_TOKEN}`);
    const invitation = created.body.invitation as Row;
    expect(invitation).toMatchObject({
      role: 'editor',
      email: 'new.person@example.com',
      status: 'pending',
    });
    expect(invitation.expiresAt).toBe(
      new Date(NOW_MS + 168 * 3600 * 1000).toISOString(),
    );
    expect(JSON.stringify(created.body)).not.toContain(tokenHash);
    expect(JSON.stringify(created.body)).not.toContain('token_hash');
    // Stored row holds only the digest, never the raw token.
    expect(state.invitations).toHaveLength(1);
    expect(state.invitations[0].token_hash).toBe(tokenHash);
    expect(state.invitations[0].token_hash).not.toBe(FIXED_TOKEN);
    expect(await hashInviteToken(String(state.invitations[0].token_hash))).not.toBe(
      tokenHash,
    );
    // No invitation GET ever asks for token_hash.
    expect(state.sawInvitationHashSelect).toBe(false);

    // Distinct random bytes produce distinct tokens (entropy seam).
    const second = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        role: 'viewer',
        expiresInHours: 24,
      }, { randomBytes: OTHER_RANDOM }),
    );
    expect(second.status).toBe(200);
    expect(second.body.token).not.toBe(FIXED_TOKEN);
    expect((second.body.invitation as Row).email).toBeNull();
    expect((second.body.invitation as Row).expiresAt).toBe(
      new Date(NOW_MS + 24 * 3600 * 1000).toISOString(),
    );

    // Validation: role, email, expiry bounds, workspace, auth.
    const badRole = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM, role: 'owner' }),
    );
    expect(badRole.body).toEqual({ error: 'invalid_role' });
    const badEmail = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        role: 'editor',
        email: 'not-an-email',
      }),
    );
    expect(badEmail.body).toEqual({ error: 'invalid_email' });
    for (const expiresInHours of [0, 721, 1.5, '7']) {
      const badExpiry = await handleWorkspaceInviteCreate(
        handlerInput(state, AUTH_ALICE, {
          workspaceId: WS_TEAM,
          role: 'editor',
          expiresInHours,
        }),
      );
      expect(badExpiry.status).toBe(400);
      expect(badExpiry.body).toEqual({ error: 'invalid_expiry' });
    }
    const badWorkspace = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, { workspaceId: 'nope', role: 'editor' }),
    );
    expect(badWorkspace.body).toEqual({ error: 'invalid_workspace' });

    // Owner-only + host + cap/rate error mapping.
    const nonOwner = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_TEAM, role: 'editor' }),
    );
    expect(nonOwner.status).toBe(403);
    expect(nonOwner.body).toEqual({ error: 'owner_required' });

    const paused = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_DAVE, { workspaceId: WS_PAUSED, role: 'viewer' }),
    );
    expect(paused.status).toBe(403);
    expect(paused.body).toEqual({ error: 'host_inactive' });

    state.errorFor = (rpc) =>
      rpc === 'create_workspace_invitation' ? 'pending_invite_cap_reached' : null;
    const capped = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM, role: 'viewer' }),
    );
    expect(capped.status).toBe(409);
    expect(capped.body).toEqual({ error: 'pending_invite_cap_reached' });
    state.errorFor = (rpc) =>
      rpc === 'create_workspace_invitation' ? 'rate_limited' : null;
    const limited = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM, role: 'viewer' }),
    );
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: 'rate_limited' });
    state.errorFor = null;

    // The pre-check rate limit runs before validation so failed attempts count.
    state.deniedRateActions = ['invite_create'];
    const preLimited = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, { workspaceId: 'bad', role: 'owner' }),
    );
    expect(preLimited.status).toBe(429);
    expect(preLimited.body).toEqual({ error: 'rate_limited' });
    state.deniedRateActions = [];
  });

  it('lists and revokes invitations owner-only with safe metadata and idempotent revoke', async () => {
    const state = createState();
    const created = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        role: 'viewer',
        email: 'guest@example.com',
      }),
    );
    const id = String((created.body.invitation as Row).id);

    const ownerList = await handleWorkspaceInviteList(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM }),
    );
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.invitations).toHaveLength(1);
    const listed = (ownerList.body.invitations as Row[])[0];
    expect(listed).toMatchObject({
      id,
      role: 'viewer',
      email: 'guest@example.com',
      status: 'pending',
    });
    expect(JSON.stringify(ownerList.body)).not.toContain(
      await hashInviteToken(FIXED_TOKEN),
    );
    expect(JSON.stringify(ownerList.body)).not.toContain('token_hash');

    const nonOwnerList = await handleWorkspaceInviteList(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_TEAM }),
    );
    expect(nonOwnerList.status).toBe(403);
    expect(nonOwnerList.body).toEqual({ error: 'owner_required' });

    const nonOwnerRevoke = await handleWorkspaceInviteRevoke(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_TEAM, invitationId: id }),
    );
    expect(nonOwnerRevoke.status).toBe(403);
    expect(nonOwnerRevoke.body).toEqual({ error: 'owner_required' });

    const revoked = await handleWorkspaceInviteRevoke(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM, invitationId: id }),
    );
    expect(revoked.status).toBe(200);
    expect(revoked.body.invitation).toMatchObject({
      id,
      status: 'revoked',
    });
    expect((revoked.body.invitation as Row).revokedAt).toBe(NOW_ISO);
    const again = await handleWorkspaceInviteRevoke(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM, invitationId: id }),
    );
    expect(again.status).toBe(200);
    expect((again.body.invitation as Row).status).toBe('revoked');

    const invalidId = await handleWorkspaceInviteRevoke(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM, invitationId: 'x' }),
    );
    expect(invalidId.body).toEqual({ error: 'invite_invalid' });

    const paused = await handleWorkspaceInviteList(
      handlerInput(state, AUTH_DAVE, { workspaceId: WS_PAUSED }),
    );
    expect(paused.status).toBe(403);
    expect(paused.body).toEqual({ error: 'host_inactive' });
  });

  it('accepts invites as free accounts, stays single-use, and maps every invite error generically', async () => {
    const state = createState();
    const created = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        role: 'commenter',
      }),
    );
    const token = String(created.body.token);
    const hash = await hashInviteToken(token);

    // Bob is hosted free (no collab entitlement) and can still accept.
    const accepted = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_BOB, { token }),
    );
    expect(accepted.status).toBe(200);
    expect(accepted.body).toEqual({
      ok: true,
      workspace: { id: WS_TEAM, name: 'Team Notes', kind: 'shared' },
      role: 'editor',
      alreadyMember: true,
    });
    // Bob was already a seeded member of WS_TEAM; an existing membership is
    // idempotent and keeps the existing role (not the invite's commenter role).
    expect(JSON.stringify(accepted.body)).not.toContain(token);
    expect(JSON.stringify(accepted.body)).not.toContain(hash);

    // Erin is not a member; a fresh invite is redeemed once.
    const created2 = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        role: 'commenter',
      }, { randomBytes: OTHER_RANDOM }),
    );
    const token2 = String(created2.body.token);
    const hash2 = await hashInviteToken(token2);
    const accepted2 = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_ERIN, { token: token2 }),
    );
    expect(accepted2.status).toBe(200);
    expect(accepted2.body).toMatchObject({
      ok: true,
      role: 'commenter',
      alreadyMember: false,
      workspace: { id: WS_TEAM, name: 'Team Notes', kind: 'shared' },
    });
    expect(JSON.stringify(accepted2.body)).not.toContain(token2);
    expect(JSON.stringify(accepted2.body)).not.toContain(hash2);
    const stored = state.invitations.find(
      (item) => item.token_hash === hash2,
    );
    expect(stored?.accepted_by).toBe(ERIN);
    expect(stored?.accepted_at).toBe(NOW_ISO);

    // Re-accepting as the same member is idempotent.
    const again = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_ERIN, { token: token2 }),
    );
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      role: 'commenter',
      alreadyMember: true,
    });

    // Used by a different account -> invite_used.
    const usedByOther = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_DAVE, { token: token2 }),
    );
    expect(usedByOther.status).toBe(409);
    expect(usedByOther.body).toEqual({ error: 'invite_used' });

    // Malformed and unknown tokens are generic invite_invalid, never echoed.
    for (const badToken of ['short', 'a'.repeat(43)]) {
      const response = await handleWorkspaceInviteAccept(
        handlerInput(state, AUTH_BOB, { token: badToken }),
      );
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: 'invite_invalid' });
      expect(JSON.stringify(response.body)).not.toContain(badToken);
    }

    // Expired, revoked, email-mismatch, member-cap, host inactive, rate limit.
    const createdExpired = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        role: 'viewer',
      }, { randomBytes: () => Uint8Array.from({ length: 32 }, () => 7) }),
    );
    const expiredHash = await hashInviteToken(String(createdExpired.body.token));
    const expiredRow = state.invitations.find((item) => item.token_hash === expiredHash)!;
    expiredRow.expires_at = new Date(NOW_MS - 1000).toISOString();
    const expired = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_FRANK, { token: createdExpired.body.token }),
    );
    expect(expired.body).toEqual({ error: 'invite_expired' });

    const createdRevoked = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        role: 'viewer',
      }, { randomBytes: () => Uint8Array.from({ length: 32 }, () => 9) }),
    );
    const revokedToken = String(createdRevoked.body.token);
    await handleWorkspaceInviteRevoke(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        invitationId: (createdRevoked.body.invitation as Row).id,
      }),
    );
    const revoked = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_FRANK, { token: revokedToken }),
    );
    expect(revoked.body).toEqual({ error: 'invite_revoked' });

    const createdEmail = await handleWorkspaceInviteCreate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        role: 'viewer',
        email: 'dave@example.com',
      }, { randomBytes: () => Uint8Array.from({ length: 32 }, () => 11) }),
    );
    const mismatch = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_FRANK, { token: createdEmail.body.token }),
    );
    expect(mismatch.status).toBe(403);
    expect(mismatch.body).toEqual({ error: 'email_mismatch' });
    const matched = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_DAVE, { token: createdEmail.body.token }),
    );
    expect(matched.status).toBe(200);
    expect(matched.body).toMatchObject({ role: 'viewer', alreadyMember: false });

    state.errorFor = (rpc) =>
      rpc === 'redeem_workspace_invitation' ? 'member_cap_reached' : null;
    const cap = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_ERIN, { token }),
    );
    expect(cap.status).toBe(409);
    expect(cap.body).toEqual({ error: 'member_cap_reached' });
    state.errorFor = (rpc) =>
      rpc === 'redeem_workspace_invitation' ? 'rate_limited' : null;
    const limited = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_ERIN, { token }),
    );
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: 'rate_limited' });
    state.errorFor = (rpc) =>
      rpc === 'redeem_workspace_invitation' ? 'host_inactive' : null;
    const paused = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_ERIN, { token }),
    );
    expect(paused.status).toBe(403);
    expect(paused.body).toEqual({ error: 'host_inactive' });
    state.errorFor = null;

    // Paused workspace invite is blocked through real host state.
    const pausedToken = 'A'.repeat(43);
    const pausedHash = await hashInviteToken(pausedToken);
    state.invitations.push({
      id: nextUuid(state),
      workspace_id: WS_PAUSED,
      token_hash: pausedHash,
      role: 'viewer',
      email: null,
      created_by: DAVE,
      created_at: NOW_ISO,
      expires_at: new Date(NOW_MS + 3600_000).toISOString(),
      revoked_at: null,
      accepted_at: null,
      accepted_by: null,
    });
    const pausedRedeem = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_ERIN, { token: pausedToken }),
    );
    expect(pausedRedeem.status).toBe(403);
    expect(pausedRedeem.body).toEqual({ error: 'host_inactive' });

    // Rate limit is checked before token validation so malformed probes count.
    state.deniedRateActions = ['invite_accept'];
    const preLimited = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_ERIN, { token: 'short' }),
    );
    expect(preLimited.status).toBe(429);
    expect(preLimited.body).toEqual({ error: 'rate_limited' });
    state.deniedRateActions = [];

    // Self-host parity: a free hosted-off account redeems an invite too.
    const selfHost = createState({ hosted: false });
    selfHost.invitations.push({
      id: nextUuid(selfHost),
      workspace_id: WS_TEAM,
      token_hash: await hashInviteToken('C'.repeat(43)),
      role: 'viewer',
      email: null,
      created_by: ALICE,
      created_at: NOW_ISO,
      expires_at: new Date(NOW_MS + 3600_000).toISOString(),
      revoked_at: null,
      accepted_at: null,
      accepted_by: null,
    });
    const selfHostAccept = await handleWorkspaceInviteAccept(
      handlerInput(selfHost, AUTH_ERIN, { token: 'C'.repeat(43) }),
    );
    expect(selfHostAccept.status).toBe(200);
    expect(selfHostAccept.body).toMatchObject({ role: 'viewer', alreadyMember: false });

    // Free-slot token: unknown 43-char token stays generic and unlogged.
    const unknown = await handleWorkspaceInviteAccept(
      handlerInput(state, AUTH_BOB, { token: 'Z'.repeat(43) }),
    );
    expect(unknown.status).toBe(400);
    expect(unknown.body).toEqual({ error: 'invite_invalid' });
    expect(JSON.stringify(unknown.body)).not.toContain('Z'.repeat(43));
  });

  it('changes roles owner-only, preserves the last owner, and reassigns the primary owner', async () => {
    const state = createState();
    // Bob becomes an entitled owner below so the workspace stays host-active
    // after the primary owner (Alice) is demoted.
    state.collabAccess[BOB] = true;
    // Owner promotes Bob to owner, then demotes Alice (primary owner).
    const promoted = await handleWorkspaceMemberRole(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        userId: BOB,
        role: 'owner',
      }),
    );
    expect(promoted.status).toBe(200);
    expect(promoted.body.member).toMatchObject({
      workspaceId: WS_TEAM,
      userId: BOB,
      role: 'owner',
      isYou: false,
    });

    const demotedSelf = await handleWorkspaceMemberRole(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        userId: ALICE,
        role: 'editor',
      }),
    );
    expect(demotedSelf.status).toBe(200);
    expect(demotedSelf.body.member).toMatchObject({
      userId: ALICE,
      role: 'editor',
      isYou: true,
    });
    expect(state.workspaces.find((item) => item.id === WS_TEAM)?.owner_id).toBe(BOB);

    // Bob is now last owner -> cannot be demoted or removed.
    const lastDemote = await handleWorkspaceMemberRole(
      handlerInput(state, AUTH_BOB, {
        workspaceId: WS_TEAM,
        userId: BOB,
        role: 'viewer',
      }),
    );
    expect(lastDemote.status).toBe(409);
    expect(lastDemote.body).toEqual({ error: 'last_owner' });
    const lastRemove = await handleWorkspaceMemberRemove(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_TEAM, userId: BOB }),
    );
    expect(lastRemove.status).toBe(409);
    expect(lastRemove.body).toEqual({ error: 'last_owner' });

    // Non-owner denied; member-not-found and invalid ids mapped.
    const nonOwner = await handleWorkspaceMemberRole(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        userId: CAROL,
        role: 'editor',
      }),
    );
    expect(nonOwner.status).toBe(403);
    expect(nonOwner.body).toEqual({ error: 'owner_required' });
    const missingMember = await handleWorkspaceMemberRole(
      handlerInput(state, AUTH_BOB, {
        workspaceId: WS_TEAM,
        userId: ERIN,
        role: 'viewer',
      }),
    );
    expect(missingMember.status).toBe(404);
    expect(missingMember.body).toEqual({ error: 'member_not_found' });
    const invalidRole = await handleWorkspaceMemberRole(
      handlerInput(state, AUTH_BOB, {
        workspaceId: WS_TEAM,
        userId: CAROL,
        role: 'member',
      }),
    );
    expect(invalidRole.body).toEqual({ error: 'invalid_role' });
    const invalidUser = await handleWorkspaceMemberRole(
      handlerInput(state, AUTH_BOB, {
        workspaceId: WS_TEAM,
        userId: 'nope',
        role: 'viewer',
      }),
    );
    expect(invalidUser.body).toEqual({ error: 'invalid_user' });

    // Host inactive blocks management.
    state.collabAccess[BOB] = false;
    const paused = await handleWorkspaceMemberRole(
      handlerInput(state, AUTH_BOB, {
        workspaceId: WS_TEAM,
        userId: CAROL,
        role: 'editor',
      }),
    );
    expect(paused.status).toBe(403);
    expect(paused.body).toEqual({ error: 'host_inactive' });
  });

  it('removes members owner-only, supports self-leave, and defaults missing target to self', async () => {
    const state = createState();
    const removed = await handleWorkspaceMemberRemove(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM, userId: CAROL }),
    );
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({
      ok: true,
      workspaceId: WS_TEAM,
      userId: CAROL,
      removed: true,
    });
    expect(
      state.members.some(
        (member) => member.workspace_id === WS_TEAM && member.user_id === CAROL,
      ),
    ).toBe(false);

    // Self-leave (omitted userId defaults to caller) as non-owner editor.
    const left = await handleWorkspaceMemberRemove(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_TEAM }),
    );
    expect(left.status).toBe(200);
    expect(left.body.userId).toBe(BOB);

    // Non-owner cannot remove someone else.
    state.members.push(memberRow(WS_TEAM, BOB, 'viewer'));
    const nonOwner = await handleWorkspaceMemberRemove(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_TEAM, userId: ALICE }),
    );
    expect(nonOwner.status).toBe(403);
    expect(nonOwner.body).toEqual({ error: 'owner_required' });

    // Last owner cannot leave.
    const lastOwner = await handleWorkspaceMemberRemove(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM }),
    );
    expect(lastOwner.status).toBe(409);
    expect(lastOwner.body).toEqual({ error: 'last_owner' });
  });

  it('renames and deletes shared workspaces owner-only with personal/publication guards', async () => {
    const state = createState();
    const renamed = await handleWorkspaceUpdate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_TEAM,
        name: '  <b>Renamed</b> Team  ',
      }),
    );
    expect(renamed.status).toBe(200);
    expect((renamed.body.workspace as Row).name).toBe('Renamed Team');

    const badName = await handleWorkspaceUpdate(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM, name: '  ' }),
    );
    expect(badName.body).toEqual({ error: 'invalid_name' });
    const nonOwner = await handleWorkspaceUpdate(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_TEAM, name: 'Hack' }),
    );
    expect(nonOwner.status).toBe(403);
    expect(nonOwner.body).toEqual({ error: 'owner_required' });
    const personal = await handleWorkspaceUpdate(
      handlerInput(state, AUTH_ALICE, {
        workspaceId: WS_ALICE_PERSONAL,
        name: 'Personal Rename',
      }),
    );
    expect(personal.status).toBe(400);
    expect(personal.body).toEqual({ error: 'personal_workspace' });
    const paused = await handleWorkspaceUpdate(
      handlerInput(state, AUTH_DAVE, { workspaceId: WS_PAUSED, name: 'Nope' }),
    );
    expect(paused.status).toBe(403);
    expect(paused.body).toEqual({ error: 'host_inactive' });

    // Delete guards.
    const personalDelete = await handleWorkspaceDelete(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_ALICE_PERSONAL }),
    );
    expect(personalDelete.status).toBe(400);
    expect(personalDelete.body).toEqual({ error: 'personal_workspace' });
    const nonOwnerDelete = await handleWorkspaceDelete(
      handlerInput(state, AUTH_BOB, { workspaceId: WS_TEAM }),
    );
    expect(nonOwnerDelete.status).toBe(403);
    expect(nonOwnerDelete.body).toEqual({ error: 'owner_required' });

    state.invitations.push({
      id: nextUuid(state),
      workspace_id: WS_TEAM,
      token_hash: await hashInviteToken(FIXED_TOKEN),
      role: 'viewer',
      email: null,
      created_by: ALICE,
      created_at: NOW_ISO,
      expires_at: new Date(NOW_MS + 3600_000).toISOString(),
      revoked_at: null,
      accepted_at: null,
      accepted_by: null,
    });
    state.publications.push({
      id: '20000000-0000-4000-8000-000000000001',
      workspace_id: WS_TEAM,
      slug: 'team-notes',
    });
    const blocked = await handleWorkspaceDelete(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM }),
    );
    expect(blocked.status).toBe(409);
    expect(blocked.body).toEqual({ error: 'publications_exist' });
    state.publications = [];

    const deleted = await handleWorkspaceDelete(
      handlerInput(state, AUTH_ALICE, { workspaceId: WS_TEAM }),
    );
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({
      ok: true,
      workspaceId: WS_TEAM,
      deleted: true,
    });
    expect(state.workspaces.some((item) => item.id === WS_TEAM)).toBe(false);
    expect(state.members.some((item) => item.workspace_id === WS_TEAM)).toBe(false);
    expect(state.invitations.some((item) => item.workspace_id === WS_TEAM)).toBe(false);
    expect(state.workspaces.some((item) => item.id === WS_ALICE_PERSONAL)).toBe(true);
  });

  it('updates only the caller’s display name with sanitization and length validation', async () => {
    const state = createState();
    const updated = await handleProfileUpdate(
      handlerInput(state, AUTH_BOB, { displayName: '  <b>Ada</b>\n Lovelace  ' }),
    );
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({ ok: true, displayName: 'Ada Lovelace' });
    expect(
      state.profiles.find((profile) => profile.user_id === BOB)?.display_name,
    ).toBe('Ada Lovelace');
    const rpcCall = state.calls.find((call) =>
      call.url.endsWith('/rpc/update_display_name_for_user'),
    );
    expect(rpcCall?.body).toEqual({ p_user_id: BOB, p_name: 'Ada Lovelace' });

    // Attempts to target another user are ignored; only the caller updates.
    const spoofed = await handleProfileUpdate(
      handlerInput(state, AUTH_BOB, {
        displayName: 'Bobby',
        userId: ALICE,
      }),
    );
    expect(spoofed.status).toBe(200);
    expect(
      state.profiles.find((profile) => profile.user_id === ALICE)?.display_name,
    ).toBe('Alice Host');

    const empty = await handleProfileUpdate(
      handlerInput(state, AUTH_BOB, { displayName: '   ' }),
    );
    expect(empty.status).toBe(400);
    expect(empty.body).toEqual({ error: 'invalid_display_name' });
    const tooLong = await handleProfileUpdate(
      handlerInput(state, AUTH_BOB, { displayName: 'x'.repeat(61) }),
    );
    expect(tooLong.body).toEqual({ error: 'invalid_display_name' });
    const missing = await handleProfileUpdate(
      handlerInput(state, AUTH_BOB, { displayName: 42 }),
    );
    expect(missing.body).toEqual({ error: 'invalid_display_name' });
    const unauth = await handleProfileUpdate(
      handlerInput(state, null, { displayName: 'Nobody' }),
    );
    expect(unauth.status).toBe(401);
  });

  it('maps unknown storage failures to safe envelopes without leaking internals', async () => {
    const state = createState();
    state.errorFor = (rpc) =>
      rpc === 'create_shared_workspace' ? 'some_internal_constraint' : null;
    const error = await handleWorkspaceCreate(
      handlerInput(state, AUTH_ALICE, { name: 'Team' }),
    );
    expect(error.status).toBe(500);
    expect(error.body).toEqual({ error: 'storage_error' });
    expect(Object.keys(error.body)).toEqual(['error']);

    const offline = await handleWorkspaceList(
      handlerInput(state, AUTH_ALICE, {}, {
        fetchImpl: (async () => {
          throw new Error('network down');
        }) as typeof fetch,
      }),
    );
    expect(offline.status).toBe(500);
    expect(offline.body).toEqual({ error: 'storage_error' });
  });
});
