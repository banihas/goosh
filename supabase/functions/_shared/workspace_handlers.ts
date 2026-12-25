// Server-side handlers for Goosh shared workspaces (Phase 8a): shared
// workspace CRUD, membership/role management, expiring single-use invitation
// links, and display-name profiles. Edge function entrypoints are thin
// wrappers; the Vitest mock suite exercises these with a fake fetch.
//
// Security invariants:
//   * Every request authenticates through Supabase Auth; payloads are bounded.
//   * All shared-workspace mutations run through service-role SQL RPCs
//     (`create_shared_workspace`, `create_workspace_invitation`,
//     `revoke_workspace_invitation`, `redeem_workspace_invitation`,
//     `update_workspace_member_role`, `remove_workspace_member`,
//     `rename_shared_workspace`, `delete_shared_workspace`) that re-check
//     ownership, host entitlement, caps, roles, and last-owner protection.
//   * Raw invite tokens are generated here (32 random bytes -> base64url),
//     returned exactly once, and stored only as SHA-256 hex hashes.
//   * Member views never include emails; profiles are fetched only for the
//     members of the caller's workspace. Invitation token hashes are never
//     read back or returned.

import {
  authenticateRequest,
  readJson,
  serviceHeaders,
} from './supabase_rest.ts';
import {
  errorStatus,
  generateInviteToken,
  hashInviteToken,
  isInviteTokenFormat,
  isInvitableRole,
  isUuid,
  isWorkspaceRole,
  mapSqlError,
  normalizeDisplayName,
  normalizeEmail,
  normalizeWorkspaceName,
  parseExpiryHours,
  parseWorkspaceConfig,
  type WorkspaceConfig,
  type WorkspaceErrorCode,
  type WorkspaceRole,
} from './workspace.ts';

export { parseWorkspaceConfig };

export interface HttpResult {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

export interface WorkspaceHandlerInput {
  authorization: string | null;
  bodyText: string;
  config: WorkspaceConfig;
  nowMs?: number;
  fetchImpl?: typeof fetch;
  randomBytes?: (length: number) => Uint8Array;
}

type JsonRecord = Record<string, unknown>;

class WorkspaceRestError extends Error {
  readonly status: number;
  readonly sqlMessage: string;

  constructor(status: number, sqlMessage = '') {
    super(`workspace_rest_${status}`);
    this.name = 'WorkspaceRestError';
    this.status = status;
    this.sqlMessage = sqlMessage;
  }
}

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function isoOrNow(value: unknown, nowMs: number): string {
  return isoOrNull(value) ?? new Date(nowMs).toISOString();
}

function errorResult(code: WorkspaceErrorCode): HttpResult {
  return { status: errorStatus(code), body: { error: code } };
}

function resultFromError(error: unknown): HttpResult {
  if (error instanceof WorkspaceRestError) {
    const mapped = mapSqlError(error.sqlMessage);
    if (mapped) return errorResult(mapped);
  }
  return errorResult('storage_error');
}

// ---------------------------------------------------------------------------
// REST helpers
// ---------------------------------------------------------------------------

function restUrl(config: WorkspaceConfig, path: string): string {
  if (!config.supabaseUrl) throw new WorkspaceRestError(500);
  return `${config.supabaseUrl}/rest/v1/${path}`;
}

async function restGet<T>(
  config: WorkspaceConfig,
  path: string,
  fetchImpl: typeof fetch,
): Promise<T> {
  let response: Response;
  try {
    response = await fetchImpl(restUrl(config, path), {
      method: 'GET',
      headers: serviceHeaders(config),
    });
  } catch {
    throw new WorkspaceRestError(503);
  }
  if (!response.ok) {
    let message = '';
    try {
      const parsed = asRecord(await response.json());
      message = asString(parsed?.message);
    } catch {
      message = '';
    }
    throw new WorkspaceRestError(response.status, message);
  }
  const data = await readJson<T>(response);
  if (data === null) throw new WorkspaceRestError(502);
  return data;
}

async function rpcCall<T>(
  config: WorkspaceConfig,
  name: string,
  args: JsonRecord,
  fetchImpl: typeof fetch,
): Promise<T> {
  let response: Response;
  try {
    response = await fetchImpl(restUrl(config, `rpc/${name}`), {
      method: 'POST',
      headers: serviceHeaders(config),
      body: JSON.stringify(args),
    });
  } catch {
    throw new WorkspaceRestError(503);
  }
  if (!response.ok) {
    let message = '';
    try {
      const parsed = asRecord(await response.json());
      message = asString(parsed?.message);
    } catch {
      message = '';
    }
    throw new WorkspaceRestError(response.status, message);
  }
  const data = await readJson<T>(response);
  if (data === null) throw new WorkspaceRestError(502);
  return data;
}

async function fetchWorkspaceHostActive(
  config: WorkspaceConfig,
  workspaceId: string,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const active = await rpcCall<unknown>(
    config,
    'workspace_host_active',
    { p_workspace_id: workspaceId },
    fetchImpl,
  );
  return active === true;
}

// Enforced in a separate RPC transaction before the main mutation so failed
// attempts (invalid/expired/revoked tokens, bad payloads) still count instead
// of rolling back with the failed mutation.
async function consumeCollabRate(
  config: WorkspaceConfig,
  userId: string,
  action: string,
  limit: number,
  windowSeconds: number,
  nowMs: number,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const allowed = await rpcCall<unknown>(
    config,
    'collab_check_rate',
    {
      p_user_id: userId,
      p_action: action,
      p_limit: limit,
      p_window_seconds: windowSeconds,
      p_now: new Date(nowMs).toISOString(),
    },
    fetchImpl,
  );
  return allowed === true;
}

// ---------------------------------------------------------------------------
// Payload + auth helpers
// ---------------------------------------------------------------------------

function payloadTooLarge(input: WorkspaceHandlerInput): boolean {
  return input.bodyText.length > input.config.maxBodyBytes;
}

function parseBody(
  bodyText: string,
  allowEmpty: boolean,
): JsonRecord | null {
  if (!bodyText.trim()) return allowEmpty ? {} : null;
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    return asRecord(parsed);
  } catch {
    return null;
  }
}

async function requireUser(
  input: WorkspaceHandlerInput,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; user: { id: string; email: string } } | { ok: false; response: HttpResult }> {
  let user: { id: string; email: string } | null;
  try {
    user = await authenticateRequest(input.authorization, input.config, fetchImpl);
  } catch {
    return { ok: false, response: errorResult('storage_error') };
  }
  if (!user) return { ok: false, response: errorResult('unauthorized') };
  return { ok: true, user };
}

// ---------------------------------------------------------------------------
// Row parsing + safe views
// ---------------------------------------------------------------------------

interface WorkspaceRow {
  id: string;
  name: string;
  kind: 'personal' | 'shared';
  ownerId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

interface MemberRow {
  workspaceId: string;
  userId: string;
  role: string;
  createdAt: string | null;
}

interface InvitationRow {
  id: string;
  workspaceId: string;
  role: string;
  email: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  acceptedAt: string | null;
}

function parseWorkspaceRow(raw: unknown): WorkspaceRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const name = asString(record.name);
  if (!isUuid(id) || !name) return null;
  const kind = record.kind === 'shared' ? 'shared' : 'personal';
  return {
    id,
    name,
    kind,
    ownerId: asNullableString(record.owner_id),
    createdAt: isoOrNull(record.created_at),
    updatedAt: isoOrNull(record.updated_at),
  };
}

function parseMemberRow(raw: unknown): MemberRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const workspaceId = asString(record.workspace_id);
  const userId = asString(record.user_id);
  const role = asString(record.role);
  if (!isUuid(workspaceId) || !isUuid(userId) || !isWorkspaceRole(role)) {
    return null;
  }
  return {
    workspaceId,
    userId,
    role,
    createdAt: isoOrNull(record.created_at),
  };
}

function parseInvitationRow(raw: unknown): InvitationRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const workspaceId = asString(record.workspace_id);
  const role = asString(record.role);
  if (!isUuid(id) || !isUuid(workspaceId) || !isInvitableRole(role)) {
    return null;
  }
  return {
    id,
    workspaceId,
    role,
    email: asNullableString(record.email),
    createdAt: isoOrNull(record.created_at),
    expiresAt: isoOrNull(record.expires_at),
    revokedAt: isoOrNull(record.revoked_at),
    acceptedAt: isoOrNull(record.accepted_at),
  };
}

type InvitationStatus = 'pending' | 'revoked' | 'expired' | 'accepted';

function invitationStatus(row: InvitationRow, nowMs: number): InvitationStatus {
  if (row.acceptedAt) return 'accepted';
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt && Date.parse(row.expiresAt) <= nowMs) return 'expired';
  return 'pending';
}

function safeInvitationView(row: InvitationRow, nowMs: number): JsonRecord {
  return {
    id: row.id,
    role: row.role,
    email: row.email,
    createdAt: isoOrNow(row.createdAt, nowMs),
    expiresAt: isoOrNow(row.expiresAt, nowMs),
    revokedAt: row.revokedAt,
    acceptedAt: row.acceptedAt,
    status: invitationStatus(row, nowMs),
  };
}

interface WorkspaceSummary {
  id: string;
  name: string;
  kind: 'personal' | 'shared';
  ownerId: string | null;
  role: WorkspaceRole;
  isOwner: boolean;
  hostActive: boolean;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

function buildWorkspaceSummary(
  row: WorkspaceRow,
  role: WorkspaceRole,
  hostActive: boolean,
  memberCount: number,
  nowMs: number,
): WorkspaceSummary {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    ownerId: row.ownerId,
    role,
    isOwner: role === 'owner',
    hostActive: row.kind === 'personal' ? true : hostActive,
    memberCount,
    createdAt: isoOrNow(row.createdAt, nowMs),
    updatedAt: isoOrNow(row.updatedAt, nowMs),
  };
}

const ROLE_SORT: Record<WorkspaceRole, number> = {
  owner: 0,
  editor: 1,
  commenter: 2,
  viewer: 3,
};

async function loadWorkspaceRow(
  config: WorkspaceConfig,
  workspaceId: string,
  fetchImpl: typeof fetch,
): Promise<WorkspaceRow | null> {
  const rows = await restGet<unknown[]>(
    config,
    `workspaces?id=eq.${encodeURIComponent(workspaceId)}&select=*&limit=1`,
    fetchImpl,
  );
  return Array.isArray(rows) && rows.length > 0
    ? parseWorkspaceRow(rows[0])
    : null;
}

async function loadMemberRow(
  config: WorkspaceConfig,
  workspaceId: string,
  userId: string,
  fetchImpl: typeof fetch,
): Promise<MemberRow | null> {
  const rows = await restGet<unknown[]>(
    config,
    `workspace_members?workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`,
    fetchImpl,
  );
  return Array.isArray(rows) && rows.length > 0
    ? parseMemberRow(rows[0])
    : null;
}

async function fetchWorkspaceMembers(
  config: WorkspaceConfig,
  workspaceId: string,
  fetchImpl: typeof fetch,
): Promise<MemberRow[]> {
  const rows = await restGet<unknown[]>(
    config,
    `workspace_members?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*&limit=200`,
    fetchImpl,
  );
  return (Array.isArray(rows) ? rows : [])
    .map(parseMemberRow)
    .filter((row): row is MemberRow => row !== null);
}

async function fetchProfilesForMembers(
  config: WorkspaceConfig,
  userIds: string[],
  fetchImpl: typeof fetch,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const unique = [...new Set(userIds.filter((id) => isUuid(id)))];
  if (unique.length === 0) return names;
  const rows = await restGet<unknown[]>(
    config,
    `profiles?user_id=in.(${unique.join(',')})&select=user_id,display_name&limit=200`,
    fetchImpl,
  );
  for (const raw of Array.isArray(rows) ? rows : []) {
    const record = asRecord(raw);
    if (!record) continue;
    const userId = asString(record.user_id);
    const displayName = asString(record.display_name);
    if (userId && displayName) names.set(userId, displayName);
  }
  return names;
}

async function fetchSafeInvitations(
  config: WorkspaceConfig,
  workspaceId: string,
  fetchImpl: typeof fetch,
): Promise<InvitationRow[]> {
  const rows = await restGet<unknown[]>(
    config,
    `workspace_invitations?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=id,workspace_id,role,email,created_by,created_at,expires_at,revoked_at,accepted_at,accepted_by&order=created_at.desc&limit=100`,
    fetchImpl,
  );
  return (Array.isArray(rows) ? rows : [])
    .map(parseInvitationRow)
    .filter((row): row is InvitationRow => row !== null);
}

interface MembershipContext {
  workspace: WorkspaceRow;
  role: WorkspaceRole;
  hostActive: boolean;
}

async function loadMembershipContext(
  config: WorkspaceConfig,
  userId: string,
  workspaceId: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; context: MembershipContext } | { ok: false; response: HttpResult }> {
  const workspace = await loadWorkspaceRow(config, workspaceId, fetchImpl);
  if (!workspace) return { ok: false, response: errorResult('not_found') };
  let role: WorkspaceRole | null = null;
  if (workspace.ownerId === userId) {
    role = 'owner';
  } else {
    const member = await loadMemberRow(config, workspaceId, userId, fetchImpl);
    if (member && isWorkspaceRole(member.role)) role = member.role;
  }
  if (!role) return { ok: false, response: errorResult('not_member') };
  let hostActive = true;
  if (workspace.kind === 'shared') {
    hostActive = await fetchWorkspaceHostActive(config, workspaceId, fetchImpl);
    if (!hostActive) return { ok: false, response: errorResult('host_inactive') };
  }
  return { ok: true, context: { workspace, role, hostActive } };
}

async function loadOwnerContext(
  config: WorkspaceConfig,
  userId: string,
  workspaceId: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; context: MembershipContext } | { ok: false; response: HttpResult }> {
  const workspace = await loadWorkspaceRow(config, workspaceId, fetchImpl);
  if (!workspace) return { ok: false, response: errorResult('not_found') };
  let role: WorkspaceRole | null = null;
  if (workspace.ownerId === userId) {
    role = 'owner';
  } else {
    const member = await loadMemberRow(config, workspaceId, userId, fetchImpl);
    if (member && isWorkspaceRole(member.role)) role = member.role;
  }
  if (!role) return { ok: false, response: errorResult('not_member') };
  if (role !== 'owner') return { ok: false, response: errorResult('owner_required') };
  if (workspace.kind !== 'shared') {
    return { ok: false, response: errorResult('personal_workspace') };
  }
  const hostActive = await fetchWorkspaceHostActive(config, workspaceId, fetchImpl);
  if (!hostActive) return { ok: false, response: errorResult('host_inactive') };
  return { ok: true, context: { workspace, role, hostActive } };
}

// ---------------------------------------------------------------------------
// workspace-list
// ---------------------------------------------------------------------------

export async function handleWorkspaceList(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  if (parseBody(input.bodyText, true) === null) {
    return errorResult('invalid_payload');
  }
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  const user = auth.user;
  try {
    const [membershipRows, ownedRows] = await Promise.all([
      restGet<unknown[]>(
        input.config,
        `workspace_members?user_id=eq.${encodeURIComponent(user.id)}&select=workspace_id,user_id,role&limit=500`,
        fetchImpl,
      ),
      restGet<unknown[]>(
        input.config,
        `workspaces?owner_id=eq.${encodeURIComponent(user.id)}&select=*&limit=100`,
        fetchImpl,
      ),
    ]);

    const membershipRole = new Map<string, string>();
    for (const raw of Array.isArray(membershipRows) ? membershipRows : []) {
      const record = asRecord(raw);
      const workspaceId = asString(record?.workspace_id);
      const role = asString(record?.role);
      if (isUuid(workspaceId) && isWorkspaceRole(role)) {
        membershipRole.set(workspaceId, role);
      }
    }

    const workspaceMap = new Map<string, WorkspaceRow>();
    for (const raw of Array.isArray(ownedRows) ? ownedRows : []) {
      const row = parseWorkspaceRow(raw);
      if (row) workspaceMap.set(row.id, row);
    }

    const missingIds = [...membershipRole.keys()].filter(
      (id) => !workspaceMap.has(id),
    );
    if (missingIds.length > 0) {
      const rows = await restGet<unknown[]>(
        input.config,
        `workspaces?id=in.(${missingIds.join(',')})&select=*&limit=200`,
        fetchImpl,
      );
      for (const raw of Array.isArray(rows) ? rows : []) {
        const row = parseWorkspaceRow(raw);
        if (row) workspaceMap.set(row.id, row);
      }
    }

    const rows = [...workspaceMap.values()].filter(
      (row) => membershipRole.has(row.id) || row.ownerId === user.id,
    );
    if (rows.length === 0) {
      return { status: 200, body: { ok: true, workspaces: [] } };
    }

    const workspaceIds = rows.map((row) => row.id);
    const allMembers = await restGet<unknown[]>(
      input.config,
      `workspace_members?workspace_id=in.(${workspaceIds.join(',')})&select=workspace_id,user_id,role&limit=5000`,
      fetchImpl,
    );
    const counts = new Map<string, number>();
    for (const raw of Array.isArray(allMembers) ? allMembers : []) {
      const record = asRecord(raw);
      const workspaceId = asString(record?.workspace_id);
      if (!isUuid(workspaceId)) continue;
      counts.set(workspaceId, (counts.get(workspaceId) ?? 0) + 1);
    }

    const workspaces: WorkspaceSummary[] = [];
    for (const row of rows) {
      let role: WorkspaceRole = row.ownerId === user.id
        ? 'owner'
        : (membershipRole.get(row.id) as WorkspaceRole | undefined) ?? 'viewer';
      if (row.ownerId === user.id) role = 'owner';
      let hostActive = true;
      if (row.kind === 'shared') {
        hostActive = await fetchWorkspaceHostActive(
          input.config,
          row.id,
          fetchImpl,
        );
      }
      workspaces.push(
        buildWorkspaceSummary(
          row,
          role,
          hostActive,
          Math.max(1, counts.get(row.id) ?? 1),
          nowMs,
        ),
      );
    }
    workspaces.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'personal' ? -1 : 1;
      return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    });
    return { status: 200, body: { ok: true, workspaces } };
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// workspace-create
// ---------------------------------------------------------------------------

export async function handleWorkspaceCreate(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;

  const name = normalizeWorkspaceName(body.name, input.config.maxNameLength);
  if (!name) return errorResult('invalid_name');

  try {
    const created = await rpcCall<unknown>(
      input.config,
      'create_shared_workspace',
      { p_user_id: auth.user.id, p_name: name },
      fetchImpl,
    );
    const record = asRecord(created);
    if (!record) return errorResult('storage_error');
    const row: WorkspaceRow = {
      id: asString(record.id),
      name: asString(record.name),
      kind: 'shared',
      ownerId: asNullableString(record.owner_id),
      createdAt: isoOrNull(record.created_at),
      updatedAt: isoOrNull(record.updated_at),
    };
    if (!isUuid(row.id)) return errorResult('storage_error');
    const workspace = buildWorkspaceSummary(
      row,
      'owner',
      true,
      1,
      nowMs,
    );
    return { status: 200, body: { ok: true, workspace, role: 'owner' } };
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// workspace-detail / workspace-members-list
// ---------------------------------------------------------------------------

async function buildDetailResponse(
  input: WorkspaceHandlerInput,
  context: MembershipContext,
  user: { id: string },
  includeInvitations: boolean,
  fetchImpl: typeof fetch,
): Promise<HttpResult> {
  const nowMs = input.nowMs ?? Date.now();
  const { workspace, role } = context;
  const members = await fetchWorkspaceMembers(
    input.config,
    workspace.id,
    fetchImpl,
  );
  const profileNames = await fetchProfilesForMembers(
    input.config,
    members.map((member) => member.userId),
    fetchImpl,
  );
  const memberViews = members
    .map((member) => ({
      userId: member.userId,
      displayName: profileNames.get(member.userId) ?? 'Member',
      role: member.role as WorkspaceRole,
      isYou: member.userId === user.id,
      joinedAt: isoOrNow(member.createdAt, nowMs),
    }))
    .sort((a, b) => {
      const byRole = ROLE_SORT[a.role] - ROLE_SORT[b.role];
      return (
        byRole ||
        a.displayName.localeCompare(b.displayName) ||
        a.userId.localeCompare(b.userId)
      );
    });
  const summary = buildWorkspaceSummary(
    workspace,
    role,
    context.hostActive,
    Math.max(1, memberViews.length),
    nowMs,
  );
  const body: JsonRecord = {
    ok: true,
    workspace: summary,
    members: memberViews,
  };
  if (includeInvitations && role === 'owner' && workspace.kind === 'shared') {
    const invitations = await fetchSafeInvitations(
      input.config,
      workspace.id,
      fetchImpl,
    );
    body.invitations = invitations
      .filter((invitation) => !invitation.acceptedAt)
      .map((invitation) => safeInvitationView(invitation, nowMs));
  }
  return { status: 200, body };
}

export async function handleWorkspaceDetail(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  if (!isUuid(body.workspaceId)) return errorResult('invalid_workspace');
  try {
    const loaded = await loadMembershipContext(
      input.config,
      auth.user.id,
      body.workspaceId.trim(),
      fetchImpl,
    );
    if (!loaded.ok) return loaded.response;
    return buildDetailResponse(
      input,
      loaded.context,
      auth.user,
      true,
      fetchImpl,
    );
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleWorkspaceMembersList(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  if (!isUuid(body.workspaceId)) return errorResult('invalid_workspace');
  try {
    const loaded = await loadMembershipContext(
      input.config,
      auth.user.id,
      body.workspaceId.trim(),
      fetchImpl,
    );
    if (!loaded.ok) return loaded.response;
    return buildDetailResponse(
      input,
      loaded.context,
      auth.user,
      false,
      fetchImpl,
    );
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// workspace-invite-create
// ---------------------------------------------------------------------------

export async function handleWorkspaceInviteCreate(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  try {
    const allowed = await consumeCollabRate(
      input.config,
      auth.user.id,
      'invite_create',
      60,
      3600,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return errorResult('rate_limited');
  } catch (error) {
    return resultFromError(error);
  }
  if (!isUuid(body.workspaceId)) return errorResult('invalid_workspace');
  if (!isInvitableRole(body.role)) return errorResult('invalid_role');
  const emailResult = normalizeEmail(body.email);
  if (!emailResult.ok) return errorResult('invalid_email');
  const expiryHours = parseExpiryHours(body.expiresInHours, input.config);
  if (expiryHours === null) return errorResult('invalid_expiry');

  let token: string;
  let tokenHash: string;
  try {
    const generated = generateInviteToken(input.randomBytes);
    token = generated.token;
    tokenHash = await hashInviteToken(token);
  } catch {
    return errorResult('storage_error');
  }
  const expiresAt = new Date(
    nowMs + expiryHours * 60 * 60 * 1000,
  ).toISOString();

  try {
    const created = await rpcCall<unknown>(
      input.config,
      'create_workspace_invitation',
      {
        p_workspace_id: body.workspaceId.trim(),
        p_actor_id: auth.user.id,
        p_token_hash: tokenHash,
        p_role: body.role,
        p_email: emailResult.email,
        p_expires_at: expiresAt,
        p_now: new Date(nowMs).toISOString(),
      },
      fetchImpl,
    );
    const record = asRecord(created);
    if (!record) return errorResult('storage_error');
    const invitation: InvitationRow = {
      id: asString(record.id),
      workspaceId: body.workspaceId.trim(),
      role: asString(record.role),
      email: asNullableString(record.email),
      createdAt: isoOrNull(record.created_at),
      expiresAt: isoOrNull(record.expires_at),
      revokedAt: isoOrNull(record.revoked_at),
      acceptedAt: isoOrNull(record.accepted_at),
    };
    if (!isUuid(invitation.id) || !isInvitableRole(invitation.role)) {
      return errorResult('storage_error');
    }
    return {
      status: 200,
      body: {
        ok: true,
        invitation: safeInvitationView(invitation, nowMs),
        token,
        joinPath: `/join/${token}`,
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// workspace-invite-list / workspace-invite-revoke
// ---------------------------------------------------------------------------

export async function handleWorkspaceInviteList(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  if (!isUuid(body.workspaceId)) return errorResult('invalid_workspace');
  try {
    const loaded = await loadOwnerContext(
      input.config,
      auth.user.id,
      body.workspaceId.trim(),
      fetchImpl,
    );
    if (!loaded.ok) return loaded.response;
    const rows = await fetchSafeInvitations(
      input.config,
      loaded.context.workspace.id,
      fetchImpl,
    );
    const invitations = rows
      .filter((row) => !row.acceptedAt)
      .map((row) => safeInvitationView(row, nowMs));
    return { status: 200, body: { ok: true, invitations } };
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleWorkspaceInviteRevoke(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  if (!isUuid(body.workspaceId)) return errorResult('invalid_workspace');
  if (!isUuid(body.invitationId)) return errorResult('invite_invalid');
  try {
    const revoked = await rpcCall<unknown>(
      input.config,
      'revoke_workspace_invitation',
      {
        p_workspace_id: body.workspaceId.trim(),
        p_actor_id: auth.user.id,
        p_invitation_id: body.invitationId.trim(),
        p_now: new Date(nowMs).toISOString(),
      },
      fetchImpl,
    );
    const record = asRecord(revoked);
    if (!record) return errorResult('storage_error');
    const row: InvitationRow = {
      id: asString(record.id),
      workspaceId: body.workspaceId.trim(),
      role: asString(record.role),
      email: asNullableString(record.email),
      createdAt: isoOrNull(record.created_at),
      expiresAt: isoOrNull(record.expires_at),
      revokedAt: isoOrNull(record.revoked_at),
      acceptedAt: isoOrNull(record.accepted_at),
    };
    return {
      status: 200,
      body: {
        ok: true,
        invitation: safeInvitationView(row, nowMs),
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// workspace-invite-accept
// ---------------------------------------------------------------------------

export async function handleWorkspaceInviteAccept(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  try {
    const allowed = await consumeCollabRate(
      input.config,
      auth.user.id,
      'invite_accept',
      30,
      3600,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return errorResult('rate_limited');
  } catch (error) {
    return resultFromError(error);
  }
  if (!isInviteTokenFormat(body.token)) {
    return errorResult('invite_invalid');
  }
  let tokenHash: string;
  try {
    tokenHash = await hashInviteToken(body.token);
  } catch {
    return errorResult('storage_error');
  }
  try {
    const redeemed = await rpcCall<unknown>(
      input.config,
      'redeem_workspace_invitation',
      {
        p_token_hash: tokenHash,
        p_user_id: auth.user.id,
        p_user_email: auth.user.email,
        p_now: new Date(nowMs).toISOString(),
      },
      fetchImpl,
    );
    const record = asRecord(redeemed);
    if (!record) return errorResult('storage_error');
    const workspaceId = asString(record.workspace_id);
    const workspaceName = asString(record.workspace_name);
    const role = asString(record.role);
    if (!isUuid(workspaceId) || !isWorkspaceRole(role)) {
      return errorResult('storage_error');
    }
    return {
      status: 200,
      body: {
        ok: true,
        workspace: {
          id: workspaceId,
          name: workspaceName,
          kind: 'shared',
        },
        role,
        alreadyMember: record.already_member === true,
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// workspace-member-role / workspace-member-remove
// ---------------------------------------------------------------------------

export async function handleWorkspaceMemberRole(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  if (!isUuid(body.workspaceId)) return errorResult('invalid_workspace');
  if (!isUuid(body.userId)) return errorResult('invalid_user');
  if (!isWorkspaceRole(body.role)) return errorResult('invalid_role');
  try {
    const updated = await rpcCall<unknown>(
      input.config,
      'update_workspace_member_role',
      {
        p_workspace_id: body.workspaceId.trim(),
        p_actor_id: auth.user.id,
        p_target_id: body.userId.trim(),
        p_role: body.role,
      },
      fetchImpl,
    );
    const record = asRecord(updated);
    if (!record) return errorResult('storage_error');
    const role = asString(record.role);
    const userId = asString(record.user_id, body.userId.trim());
    if (!isWorkspaceRole(role)) return errorResult('storage_error');
    return {
      status: 200,
      body: {
        ok: true,
        member: {
          workspaceId: body.workspaceId.trim(),
          userId,
          role,
          isYou: userId === auth.user.id,
          updatedAt: isoOrNull(record.updated_at),
        },
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleWorkspaceMemberRemove(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  if (!isUuid(body.workspaceId)) return errorResult('invalid_workspace');
  const targetRaw = body.userId === undefined ? auth.user.id : body.userId;
  if (!isUuid(targetRaw)) return errorResult('invalid_user');
  const targetId = targetRaw.trim();
  try {
    const removed = await rpcCall<unknown>(
      input.config,
      'remove_workspace_member',
      {
        p_workspace_id: body.workspaceId.trim(),
        p_actor_id: auth.user.id,
        p_target_id: targetId,
      },
      fetchImpl,
    );
    if (!asRecord(removed)) return errorResult('storage_error');
    return {
      status: 200,
      body: {
        ok: true,
        workspaceId: body.workspaceId.trim(),
        userId: targetId,
        removed: true,
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// workspace-update / workspace-delete
// ---------------------------------------------------------------------------

export async function handleWorkspaceUpdate(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  if (!isUuid(body.workspaceId)) return errorResult('invalid_workspace');
  const name = normalizeWorkspaceName(body.name, input.config.maxNameLength);
  if (!name) return errorResult('invalid_name');
  try {
    const updated = await rpcCall<unknown>(
      input.config,
      'rename_shared_workspace',
      {
        p_workspace_id: body.workspaceId.trim(),
        p_actor_id: auth.user.id,
        p_name: name,
      },
      fetchImpl,
    );
    const record = asRecord(updated);
    if (!record) return errorResult('storage_error');
    const row: WorkspaceRow = {
      id: asString(record.id),
      name: asString(record.name),
      kind: 'shared',
      ownerId: asNullableString(record.owner_id),
      createdAt: isoOrNull(record.created_at),
      updatedAt: isoOrNull(record.updated_at),
    };
    if (!isUuid(row.id)) return errorResult('storage_error');
    return {
      status: 200,
      body: {
        ok: true,
        workspace: buildWorkspaceSummary(row, 'owner', true, 1, nowMs),
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleWorkspaceDelete(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  if (!isUuid(body.workspaceId)) return errorResult('invalid_workspace');
  try {
    const deleted = await rpcCall<unknown>(
      input.config,
      'delete_shared_workspace',
      {
        p_workspace_id: body.workspaceId.trim(),
        p_actor_id: auth.user.id,
      },
      fetchImpl,
    );
    if (!asRecord(deleted)) return errorResult('storage_error');
    return {
      status: 200,
      body: {
        ok: true,
        workspaceId: body.workspaceId.trim(),
        deleted: true,
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// profile-update
// ---------------------------------------------------------------------------

export async function handleProfileUpdate(
  input: WorkspaceHandlerInput,
): Promise<HttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (payloadTooLarge(input)) return errorResult('payload_too_large');
  const body = parseBody(input.bodyText, false);
  if (!body) return errorResult('invalid_payload');
  const auth = await requireUser(input, fetchImpl);
  if (!auth.ok) return auth.response;
  const rawName = body.displayName ?? body.name;
  const displayName = normalizeDisplayName(
    rawName,
    input.config.maxDisplayNameLength,
  );
  if (!displayName) return errorResult('invalid_display_name');
  try {
    const updated = await rpcCall<unknown>(
      input.config,
      'update_display_name_for_user',
      { p_user_id: auth.user.id, p_name: displayName },
      fetchImpl,
    );
    return {
      status: 200,
      body: {
        ok: true,
        displayName: typeof updated === 'string' && updated ? updated : displayName,
      },
    };
  } catch (error) {
    return resultFromError(error);
  }
}
