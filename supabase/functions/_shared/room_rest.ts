// Supabase REST/RPC plumbing and room-access resolution for Goosh co-reading
// rooms (Phase 8c). Service-role credentials stay server-side; guest tokens
// are verified by HMAC and matched against a live `room_guests` row.

import {
  authenticateRequest,
  readJson,
  serviceHeaders,
  type AuthenticatedUser,
} from './supabase_rest.ts';
import {
  isUuid,
  verifyRoomGuestToken,
  type GuestTokenResult,
} from './room_crypto.ts';
import {
  guestActorKey,
  isPlainRecord,
  roomErrorStatus,
  userActorKey,
  type RoomConfig,
  type RoomErrorCode,
} from './room.ts';
import type { RoomSnapshot } from './room_snapshot.ts';

export type FetchLike = typeof fetch;
export type JsonRecord = Record<string, unknown>;

export interface HttpResult {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

export interface RoomHandlerInput {
  authorization: string | null;
  guestToken?: string | null;
  bodyText: string;
  config: RoomConfig;
  nowMs?: number;
  fetchImpl?: FetchLike;
  randomBytes?: (length: number) => Uint8Array;
}

export class RoomRestError extends Error {
  readonly status: number;
  readonly sqlMessage: string;

  constructor(status: number, sqlMessage = '') {
    super(`room_rest_${status}`);
    this.name = 'RoomRestError';
    this.status = status;
    this.sqlMessage = sqlMessage;
  }
}

export function okResult(
  body: Record<string, unknown>,
  status = 200,
): HttpResult {
  return { status, body };
}

export function errorResult(
  code: RoomErrorCode,
  extra: Record<string, unknown> = {},
): HttpResult {
  return { status: roomErrorStatus(code), body: { error: code, ...extra } };
}

export function resultFromError(error: unknown): HttpResult {
  if (error instanceof RoomRestError) {
    if (error.status === 404) return errorResult('not_found');
    if (error.status === 503 || error.status >= 500) return errorResult('storage_error');
  }
  return errorResult('storage_error');
}

// ---------------------------------------------------------------------------
// Request body parsing
// ---------------------------------------------------------------------------

export function parseJsonObjectBody(
  bodyText: string,
  config: RoomConfig,
): { ok: true; body: JsonRecord } | { ok: false; result: HttpResult } {
  const bytes = new TextEncoder().encode(bodyText).byteLength;
  if (bytes > config.maxBodyBytes) {
    return { ok: false, result: errorResult('payload_too_large') };
  }
  if (!bodyText.trim()) return { ok: true, body: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { ok: false, result: errorResult('invalid_input') };
  }
  if (!isPlainRecord(parsed)) {
    return { ok: false, result: errorResult('invalid_input') };
  }
  return { ok: true, body: parsed };
}

export function assertNoUnknownKeys(
  body: JsonRecord,
  allowed: readonly string[],
): boolean {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(body)) {
    if (!allowedSet.has(key)) return false;
  }
  return true;
}

export function bodyGuestToken(
  input: RoomHandlerInput,
  body: JsonRecord,
): string | null {
  const fromHeader = input.guestToken;
  if (typeof fromHeader === 'string' && fromHeader.trim()) {
    return fromHeader.trim();
  }
  const fromBody = body.guestToken;
  if (typeof fromBody === 'string' && fromBody.trim()) {
    return fromBody.trim();
  }
  return null;
}

// ---------------------------------------------------------------------------
// REST helpers (service role)
// ---------------------------------------------------------------------------

function restUrl(config: RoomConfig, path: string): string {
  if (!config.supabaseUrl) throw new RoomRestError(500);
  return `${config.supabaseUrl}/rest/v1/${path}`;
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const parsed = asRecord(await response.json());
    return typeof parsed?.message === 'string' ? parsed.message : '';
  } catch {
    return '';
  }
}

async function restFetch(
  config: RoomConfig,
  path: string,
  init: RequestInit,
  fetchImpl: FetchLike,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(restUrl(config, path), init);
  } catch {
    throw new RoomRestError(503);
  }
  if (!response.ok) {
    const message = await readErrorMessage(response);
    throw new RoomRestError(response.status, message);
  }
  return response;
}

export async function restGetRows<T>(
  config: RoomConfig,
  path: string,
  fetchImpl: FetchLike,
): Promise<T[]> {
  const response = await restFetch(
    config,
    path,
    { method: 'GET', headers: serviceHeaders(config) },
    fetchImpl,
  );
  const data = await readJson<T[]>(response);
  if (!Array.isArray(data)) throw new RoomRestError(502);
  return data;
}

export async function restGetOne<T>(
  config: RoomConfig,
  path: string,
  fetchImpl: FetchLike,
): Promise<T | null> {
  const rows = await restGetRows<T>(config, path, fetchImpl);
  return rows.length > 0 ? rows[0] : null;
}

export async function restInsert<T>(
  config: RoomConfig,
  table: string,
  row: JsonRecord,
  fetchImpl: FetchLike,
): Promise<T> {
  const response = await restFetch(
    config,
    table,
    {
      method: 'POST',
      headers: serviceHeaders(config, {
        Prefer: 'return=representation',
      }),
      body: JSON.stringify(row),
    },
    fetchImpl,
  );
  const data = await readJson<T[]>(response);
  if (!Array.isArray(data) || data.length === 0) throw new RoomRestError(502);
  return data[0];
}

export async function restPatchRows<T>(
  config: RoomConfig,
  path: string,
  patch: JsonRecord,
  fetchImpl: FetchLike,
): Promise<T[]> {
  const response = await restFetch(
    config,
    path,
    {
      method: 'PATCH',
      headers: serviceHeaders(config, {
        Prefer: 'return=representation',
      }),
      body: JSON.stringify(patch),
    },
    fetchImpl,
  );
  const data = await readJson<T[]>(response);
  return Array.isArray(data) ? data : [];
}

export async function restDelete(
  config: RoomConfig,
  path: string,
  fetchImpl: FetchLike,
): Promise<void> {
  await restFetch(
    config,
    path,
    { method: 'DELETE', headers: serviceHeaders(config) },
    fetchImpl,
  );
}

export async function roomRpc<T>(
  config: RoomConfig,
  name: string,
  args: JsonRecord,
  fetchImpl: FetchLike,
): Promise<T> {
  const response = await restFetch(
    config,
    `rpc/${name}`,
    {
      method: 'POST',
      headers: serviceHeaders(config),
      body: JSON.stringify(args),
    },
    fetchImpl,
  );
  const data = await readJson<T>(response);
  if (data === null) throw new RoomRestError(502);
  return data;
}

// ---------------------------------------------------------------------------
// Row shapes from PostgREST
// ---------------------------------------------------------------------------

export interface RoomRow {
  id: string;
  workspace_id: string;
  host_id: string;
  title: string;
  content_kind: 'document' | 'shared_note';
  source_label: string;
  snapshot: RoomSnapshot;
  snapshot_hash: string;
  block_count: number;
  status: 'open' | 'closed';
  follow_default: boolean;
  guest_access_enabled: boolean;
  max_guests: number;
  expires_at: string;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface InviteRow {
  id: string;
  room_id: string;
  token_hash: string;
  created_by: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export interface GuestRow {
  id: string;
  room_id: string;
  display_name: string;
  joined_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  expires_at: string;
}

export interface HighlightRow {
  id: string;
  room_id: string;
  block_id: string;
  quote: string;
  start_offset: number | null;
  end_offset: number | null;
  color: string;
  note: string;
  author_user_id: string | null;
  author_guest_id: string | null;
  author_name: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by_user_id: string | null;
}

export interface CommentRow {
  id: string;
  room_id: string;
  block_id: string | null;
  quote: string | null;
  parent_id: string | null;
  body: string;
  author_user_id: string | null;
  author_guest_id: string | null;
  author_name: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by_user_id: string | null;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  owner_id: string | null;
  kind: 'personal' | 'shared';
}

function asRecord(value: unknown): JsonRecord | null {
  return isPlainRecord(value) ? value : null;
}

function isoMs(value: unknown, fallbackMs: number): number {
  if (typeof value !== 'string') return fallbackMs;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : fallbackMs;
}

export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

export function rowDateMs(value: unknown, nowMs: number): number {
  return isoMs(value, nowMs);
}

// ---------------------------------------------------------------------------
// Identity, workspace, entitlement, and rate helpers
// ---------------------------------------------------------------------------

export type AuthResolution =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'user'; user: AuthenticatedUser };

export async function resolveAuthorization(
  authorization: string | null,
  config: RoomConfig,
  fetchImpl: FetchLike,
): Promise<AuthResolution> {
  if (!authorization || !authorization.trim()) return { kind: 'none' };
  const user = await authenticateRequest(authorization, config, fetchImpl);
  if (!user) return { kind: 'invalid' };
  return { kind: 'user', user };
}

export async function fetchDisplayName(
  config: RoomConfig,
  userId: string,
  fetchImpl: FetchLike,
): Promise<string> {
  try {
    const rows = await restGetRows<{ display_name?: string }>(
      config,
      `profiles?user_id=eq.${encodeURIComponent(userId)}&select=display_name&limit=1`,
      fetchImpl,
    );
    const raw = rows[0]?.display_name;
    if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 80);
  } catch {
    // Fall through to the generic name.
  }
  return 'Member';
}

export async function fetchWorkspaceAndRole(
  config: RoomConfig,
  workspaceId: string,
  userId: string,
  fetchImpl: FetchLike,
): Promise<{ workspace: WorkspaceRow | null; role: string | null }> {
  const workspace = await restGetOne<WorkspaceRow>(
    config,
    `workspaces?id=eq.${encodeURIComponent(workspaceId)}&select=id,name,owner_id,kind&limit=1`,
    fetchImpl,
  );
  if (!workspace) return { workspace: null, role: null };
  if (workspace.owner_id === userId) return { workspace, role: 'owner' };
  const member = await restGetOne<{ role?: string }>(
    config,
    `workspace_members?workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(userId)}&select=role&limit=1`,
    fetchImpl,
  );
  const role =
    typeof member?.role === 'string' &&
    ['owner', 'editor', 'commenter', 'viewer'].includes(member.role)
      ? member.role
      : null;
  return { workspace, role };
}

export async function workspaceHostActive(
  config: RoomConfig,
  workspaceId: string,
  fetchImpl: FetchLike,
): Promise<boolean> {
  return roomRpc<boolean>(
    config,
    'workspace_host_active',
    { p_workspace_id: workspaceId },
    fetchImpl,
  );
}

export async function hostEntitlementActive(
  config: RoomConfig,
  hostId: string,
  fetchImpl: FetchLike,
): Promise<boolean> {
  return roomRpc<boolean>(
    config,
    'collab_entitlement_active',
    { p_user_id: hostId },
    fetchImpl,
  );
}

export async function roomHostActive(
  config: RoomConfig,
  room: Pick<RoomRow, 'workspace_id' | 'host_id'>,
  fetchImpl: FetchLike,
): Promise<boolean> {
  const [workspaceActive, entitlementActive] = await Promise.all([
    workspaceHostActive(config, room.workspace_id, fetchImpl),
    hostEntitlementActive(config, room.host_id, fetchImpl),
  ]);
  return workspaceActive === true && entitlementActive === true;
}

export async function roomRateLimit(
  config: RoomConfig,
  actorKey: string,
  action: string,
  limit: number,
  windowSeconds: number,
  nowMs: number,
  fetchImpl: FetchLike,
): Promise<boolean> {
  const allowed = await roomRpc<boolean>(
    config,
    'room_actor_check_rate',
    {
      p_actor_key: actorKey,
      p_action: action,
      p_limit: limit,
      p_window_seconds: windowSeconds,
      p_now: toIso(nowMs),
    },
    fetchImpl,
  );
  return allowed === true;
}

export async function roomActiveGuestCount(
  config: RoomConfig,
  roomId: string,
  nowMs: number,
  fetchImpl: FetchLike,
): Promise<number> {
  const count = await roomRpc<number>(
    config,
    'room_active_guest_count',
    { p_room_id: roomId, p_now: toIso(nowMs) },
    fetchImpl,
  );
  return typeof count === 'number' && count >= 0 ? Math.floor(count) : 0;
}

export async function purgeRoom(
  config: RoomConfig,
  roomId: string,
  fetchImpl: FetchLike,
): Promise<void> {
  try {
    await restDelete(
      config,
      `reading_rooms?id=eq.${encodeURIComponent(roomId)}`,
      fetchImpl,
    );
  } catch {
    // Expiry/close cleanup is best effort; the caller still denies access.
  }
}

export async function fetchRoom(
  config: RoomConfig,
  roomId: string,
  fetchImpl: FetchLike,
): Promise<RoomRow | null> {
  return restGetOne<RoomRow>(
    config,
    `reading_rooms?id=eq.${encodeURIComponent(roomId)}&select=*&limit=1`,
    fetchImpl,
  );
}

export type RoomLifecycle = 'open' | 'closed' | 'expired';

export function roomLifecycle(
  room: Pick<RoomRow, 'status' | 'closed_at' | 'expires_at'>,
  nowMs: number,
): RoomLifecycle {
  if (room.status === 'closed' || room.closed_at) return 'closed';
  const expires = Date.parse(room.expires_at);
  if (Number.isFinite(expires) && expires <= nowMs) return 'expired';
  return 'open';
}

// ---------------------------------------------------------------------------
// Room view + actor context
// ---------------------------------------------------------------------------

export type RoomRole = 'host' | 'participant' | 'viewer' | 'guest';

export interface RoomActorContext {
  room: RoomRow;
  user: AuthenticatedUser | null;
  guest: GuestRow | null;
  workspaceRole: string | null;
  role: RoomRole;
  canInteract: boolean;
  isHost: boolean;
  actorKey: string;
}

export interface PublicRoomView {
  id: string;
  workspaceId: string;
  hostId: string;
  hostName: string;
  title: string;
  contentKind: 'document' | 'shared_note';
  sourceLabel: string;
  status: 'open' | 'closed';
  followDefault: boolean;
  guestAccessEnabled: boolean;
  maxGuests: number;
  blockCount: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  closedAt: number | null;
}

export function buildRoomView(
  room: RoomRow,
  hostName: string,
  nowMs: number,
): PublicRoomView {
  return {
    id: room.id,
    workspaceId: room.workspace_id,
    hostId: room.host_id,
    hostName,
    title: room.title,
    contentKind: room.content_kind,
    sourceLabel: room.source_label,
    status: room.status,
    followDefault: room.follow_default === true,
    guestAccessEnabled: room.guest_access_enabled === true,
    maxGuests: room.max_guests,
    blockCount: room.block_count,
    createdAt: rowDateMs(room.created_at, nowMs),
    updatedAt: rowDateMs(room.updated_at, nowMs),
    expiresAt: rowDateMs(room.expires_at, nowMs),
    closedAt: room.closed_at ? rowDateMs(room.closed_at, nowMs) : null,
  };
}

export function memberContext(
  room: RoomRow,
  user: AuthenticatedUser,
  workspaceRole: string,
): RoomActorContext {
  const isHost = room.host_id === user.id;
  const canInteract =
    isHost || ['owner', 'editor', 'commenter'].includes(workspaceRole);
  const role: RoomRole = isHost
    ? 'host'
    : workspaceRole === 'viewer'
      ? 'viewer'
      : 'participant';
  return {
    room,
    user,
    guest: null,
    workspaceRole,
    role,
    canInteract,
    isHost,
    actorKey: userActorKey(user.id),
  };
}

export function guestContext(room: RoomRow, guest: GuestRow): RoomActorContext {
  return {
    room,
    user: null,
    guest,
    workspaceRole: null,
    role: 'guest',
    canInteract: true,
    isHost: false,
    actorKey: guestActorKey(guest.id),
  };
}

export type RoomAccessResult =
  | { ok: true; ctx: RoomActorContext }
  | { ok: false; result: HttpResult };

export async function resolveRoomAccess(input: {
  config: RoomConfig;
  authorization: string | null;
  guestToken: string | null;
  roomId: string;
  nowMs: number;
  fetchImpl: FetchLike;
}): Promise<RoomAccessResult> {
  const { config, authorization, guestToken, roomId, nowMs, fetchImpl } = input;
  if (!isUuid(roomId)) return { ok: false, result: errorResult('invalid_input') };
  const room = await fetchRoom(config, roomId, fetchImpl);
  if (!room) return { ok: false, result: errorResult('room_closed') };
  const lifecycle = roomLifecycle(room, nowMs);
  if (lifecycle === 'closed') {
    await purgeRoom(config, room.id, fetchImpl);
    return { ok: false, result: errorResult('room_closed') };
  }
  if (lifecycle === 'expired') {
    await purgeRoom(config, room.id, fetchImpl);
    return { ok: false, result: errorResult('room_expired') };
  }

  const auth = await resolveAuthorization(authorization, config, fetchImpl);
  if (auth.kind === 'invalid') {
    return { ok: false, result: errorResult('unauthorized') };
  }

  let sawUser = false;
  if (auth.kind === 'user') {
    sawUser = true;
    const { role } = await fetchWorkspaceAndRole(
      config,
      room.workspace_id,
      auth.user.id,
      fetchImpl,
    );
    if (role) {
      if (!(await roomHostActive(config, room, fetchImpl))) {
        return { ok: false, result: errorResult('host_inactive') };
      }
      return { ok: true, ctx: memberContext(room, auth.user, role) };
    }
  }

  if (guestToken) {
    const verified = await verifyRoomGuestToken(guestToken, {
      secret: config.tokenSecret,
      nowMs,
      roomId: room.id,
    });
    if (!verified.ok) {
      if (verified.reason === 'missing_secret') {
        return { ok: false, result: errorResult('not_configured') };
      }
      if (verified.reason === 'expired') {
        return { ok: false, result: errorResult('guest_revoked') };
      }
      return { ok: false, result: errorResult('guest_required') };
    }
    const guest = await restGetOne<GuestRow>(
      config,
      `room_guests?id=eq.${encodeURIComponent(verified.payload.guestId)}&room_id=eq.${encodeURIComponent(room.id)}&select=*&limit=1`,
      fetchImpl,
    );
    if (!guest) return { ok: false, result: errorResult('guest_revoked') };
    if (guest.revoked_at) return { ok: false, result: errorResult('guest_revoked') };
    if (Date.parse(guest.expires_at) <= nowMs) {
      return { ok: false, result: errorResult('guest_revoked') };
    }
    if (room.guest_access_enabled !== true) {
      return { ok: false, result: errorResult('guest_revoked') };
    }
    if (!(await roomHostActive(config, room, fetchImpl))) {
      return { ok: false, result: errorResult('host_inactive') };
    }
    return { ok: true, ctx: guestContext(room, guest) };
  }

  if (sawUser) return { ok: false, result: errorResult('not_member') };
  return { ok: false, result: errorResult('unauthorized') };
}

// ---------------------------------------------------------------------------
// Highlight/comment views + room content bundle
// ---------------------------------------------------------------------------

export type AuthorRole = 'host' | 'member' | 'guest';

function authorRoleFor(row: {
  author_user_id: string | null;
  author_guest_id: string | null;
}, hostId: string): AuthorRole {
  if (row.author_guest_id) return 'guest';
  if (row.author_user_id && row.author_user_id === hostId) return 'host';
  return 'member';
}

function isYouFor(
  row: { author_user_id: string | null; author_guest_id: string | null },
  ctx: { userId: string | null; guestId: string | null },
): boolean {
  if (ctx.guestId) return row.author_guest_id === ctx.guestId;
  if (ctx.userId) return row.author_user_id === ctx.userId;
  return false;
}

function canModerate(
  row: { author_user_id: string | null; author_guest_id: string | null },
  ctx: {
    userId: string | null;
    guestId: string | null;
    isHost: boolean;
    workspaceRole: string | null;
  },
): boolean {
  if (isYouFor(row, ctx)) return true;
  if (ctx.isHost) return true;
  if (
    row.author_user_id !== null &&
    (ctx.workspaceRole === 'owner' || ctx.workspaceRole === 'editor')
  ) {
    return true;
  }
  return false;
}

export function highlightView(
  row: HighlightRow,
  hostId: string,
  ctx: {
    userId: string | null;
    guestId: string | null;
    isHost: boolean;
    workspaceRole: string | null;
  },
  nowMs: number,
): Record<string, unknown> {
  return {
    id: row.id,
    roomId: row.room_id,
    blockId: row.block_id,
    quote: row.quote,
    startOffset: row.start_offset,
    endOffset: row.end_offset,
    color: row.color,
    note: row.note ?? '',
    authorName: row.author_name,
    authorRole: authorRoleFor(row, hostId),
    isYou: isYouFor(row, ctx),
    canDelete: canModerate(row, ctx),
    createdAt: rowDateMs(row.created_at, nowMs),
    updatedAt: rowDateMs(row.updated_at, nowMs),
  };
}

export function commentView(
  row: CommentRow,
  hostId: string,
  ctx: {
    userId: string | null;
    guestId: string | null;
    isHost: boolean;
    workspaceRole: string | null;
  },
  nowMs: number,
): Record<string, unknown> {
  const deleted = Boolean(row.deleted_at);
  return {
    id: row.id,
    roomId: row.room_id,
    blockId: row.block_id ?? null,
    quote: row.quote ?? null,
    parentId: row.parent_id ?? null,
    body: deleted ? '[deleted]' : row.body,
    deleted,
    authorName: deleted ? '' : row.author_name,
    authorRole: deleted ? 'member' : authorRoleFor(row, hostId),
    isYou: deleted ? false : isYouFor(row, ctx),
    canDelete: deleted ? false : canModerate(row, ctx),
    createdAt: rowDateMs(row.created_at, nowMs),
    updatedAt: rowDateMs(row.updated_at, nowMs),
  };
}

export interface RoomContentBundle {
  hostName: string;
  highlights: Record<string, unknown>[];
  comments: Record<string, unknown>[];
  guests?: Record<string, unknown>[];
}

export async function loadRoomContent(
  config: RoomConfig,
  room: RoomRow,
  ctx: RoomActorContext,
  nowMs: number,
  fetchImpl: FetchLike,
): Promise<RoomContentBundle> {
  const viewer = {
    userId: ctx.user?.id ?? null,
    guestId: ctx.guest?.id ?? null,
    isHost: ctx.isHost,
    workspaceRole: ctx.workspaceRole,
  };
  const [hostName, highlightRows, commentRows, guestRows] = await Promise.all([
    fetchDisplayName(config, room.host_id, fetchImpl),
    restGetRows<HighlightRow>(
      config,
      `room_highlights?room_id=eq.${encodeURIComponent(room.id)}&deleted_at=is.null&order=created_at.asc&select=*`,
      fetchImpl,
    ),
    restGetRows<CommentRow>(
      config,
      `room_comments?room_id=eq.${encodeURIComponent(room.id)}&order=created_at.asc&select=*`,
      fetchImpl,
    ),
    ctx.isHost
      ? restGetRows<GuestRow>(
          config,
          `room_guests?room_id=eq.${encodeURIComponent(room.id)}&revoked_at=is.null&expires_at=gt.${encodeURIComponent(toIso(nowMs))}&order=joined_at.asc&select=id,display_name,joined_at,last_seen_at,expires_at,revoked_at`,
          fetchImpl,
        )
      : Promise.resolve([] as GuestRow[]),
  ]);

  const highlights = highlightRows
    .filter((row) => !row.deleted_at)
    .map((row) => highlightView(row, room.host_id, viewer, nowMs));

  const rowById = new Map(commentRows.map((row) => [row.id, row]));
  const live = commentRows.filter((row) => !row.deleted_at);
  const included = new Map<string, CommentRow>();
  for (const row of live) included.set(row.id, row);
  // Keep tombstoned parents that still have live replies so threads remain.
  for (const row of live) {
    if (!row.parent_id) continue;
    const parent = rowById.get(row.parent_id);
    if (parent && parent.deleted_at && !included.has(parent.id)) {
      included.set(parent.id, parent);
    }
  }
  const comments = [...included.values()]
    .sort((a, b) => {
      const at = Date.parse(a.created_at);
      const bt = Date.parse(b.created_at);
      if (at !== bt) return at - bt;
      return a.id.localeCompare(b.id);
    })
    .map((row) => commentView(row, room.host_id, viewer, nowMs));

  const bundle: RoomContentBundle = { hostName, highlights, comments };
  if (ctx.isHost) {
    bundle.guests = guestRows.map((guest) => ({
      id: guest.id,
      displayName: guest.display_name,
      joinedAt: rowDateMs(guest.joined_at, nowMs),
      lastSeenAt: rowDateMs(guest.last_seen_at, nowMs),
      expiresAt: rowDateMs(guest.expires_at, nowMs),
    }));
  }
  return bundle;
}

export type { GuestTokenResult };
