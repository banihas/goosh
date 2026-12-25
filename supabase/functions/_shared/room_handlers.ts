// Server-side handlers for Goosh live co-reading rooms (Phase 8c): room
// creation, member/guest joins, state, highlights, comments, invite rotation/
// revocation, guest removal, room close, and room listing.
//
// Security invariants:
//   * Guest sessions are HMAC-signed tokens verified here and matched against a
//     live `room_guests` row; revoked guests/invites/closed/expired rooms are
//     denied even with a valid signature.
//   * All durable reads/writes use the service role; no raw invite token,
//     guest token, or secret is stored or logged.
//   * Hosted hosting requires both `workspace_host_active(workspace_id)` and
//     `collab_entitlement_active(host_id)`; self-host returns true for both.
//     Room close always works for host cleanup even after entitlement lapse.
//   * Snapshots are validated and bounded server-side; only rendered text
//     blocks are stored. Highlights/comments/rate limits are capped.

import {
  deriveRoomChannelKey,
  generateRoomInviteToken,
  hashRoomInviteToken,
  isInviteTokenFormat,
  isUuid,
  issueRoomGuestToken,
  sha256HexText,
  verifyRoomGuestToken,
} from './room_crypto.ts';
import {
  inviteActorKey,
  normalizeDisplayName,
  roomSecretsConfigured,
  sanitizeRoomTitle,
  sanitizeSourceLabel,
  type RoomConfig,
} from './room.ts';
import {
  validateCommentInput,
  validateCommentParent,
  validateHighlightInput,
  validateRoomSnapshot,
} from './room_snapshot.ts';
import {
  assertNoUnknownKeys,
  bodyGuestToken,
  buildRoomView,
  commentView,
  errorResult,
  fetchDisplayName,
  fetchRoom,
  fetchWorkspaceAndRole,
  guestContext,
  highlightView,
  hostEntitlementActive,
  loadRoomContent,
  memberContext,
  okResult,
  parseJsonObjectBody,
  purgeRoom,
  resolveAuthorization,
  resolveRoomAccess,
  restDelete,
  restGetOne,
  restGetRows,
  restInsert,
  restPatchRows,
  resultFromError,
  roomActiveGuestCount,
  roomHostActive,
  roomLifecycle,
  roomRateLimit,
  rowDateMs,
  toIso,
  workspaceHostActive,
  type CommentRow,
  type FetchLike,
  type GuestRow,
  type HighlightRow,
  type HttpResult,
  type InviteRow,
  type RoomActorContext,
  type RoomHandlerInput,
  type RoomRow,
  type WorkspaceRow,
} from './room_rest.ts';

export { parseRoomConfig } from './room.ts';
export type {
  FetchLike,
  HttpResult,
  RoomHandlerInput,
} from './room_rest.ts';

function defaultRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function preflight(config: RoomConfig): HttpResult | null {
  if (
    !config.supabaseUrl ||
    !config.supabaseServiceRoleKey ||
    !roomSecretsConfigured(config)
  ) {
    return errorResult('not_configured');
  }
  return null;
}

function memberViewerCtx(ctx: RoomActorContext) {
  return {
    userId: ctx.user?.id ?? null,
    guestId: ctx.guest?.id ?? null,
    isHost: ctx.isHost,
    workspaceRole: ctx.workspaceRole,
  };
}

async function touchGuest(
  config: RoomConfig,
  guestId: string,
  nowMs: number,
  fetchImpl: FetchLike,
): Promise<void> {
  try {
    await restPatchRows(
      config,
      `room_guests?id=eq.${encodeURIComponent(guestId)}`,
      { last_seen_at: toIso(nowMs) },
      fetchImpl,
    );
  } catch {
    // Presence/freshness is best-effort; authorization already passed.
  }
}

async function fetchRoomForHostAction(
  config: RoomConfig,
  roomId: string,
  userId: string,
  nowMs: number,
  fetchImpl: FetchLike,
  opts: { requireHostActive?: boolean } = {},
): Promise<
  | { ok: true; room: RoomRow }
  | { ok: false; result: HttpResult }
> {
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
  if (room.host_id !== userId) {
    return { ok: false, result: errorResult('host_required') };
  }
  if (opts.requireHostActive !== false) {
    if (!(await roomHostActive(config, room, fetchImpl))) {
      return { ok: false, result: errorResult('host_inactive') };
    }
  }
  return { ok: true, room };
}

async function baseJoinResult(
  config: RoomConfig,
  ctx: RoomActorContext,
  nowMs: number,
  fetchImpl: FetchLike,
  guestToken: string | null,
  guestExpiresAtMs: number | null,
): Promise<Record<string, unknown>> {
  const [channelKey, bundle] = await Promise.all([
    deriveRoomChannelKey(ctx.room.id, config.channelSecret),
    loadRoomContent(config, ctx.room, ctx, nowMs, fetchImpl),
  ]);
  const viewerName = ctx.guest
    ? ctx.guest.display_name
    : ctx.user
      ? await fetchDisplayName(config, ctx.user.id, fetchImpl)
      : '';
  const result: Record<string, unknown> = {
    role: ctx.role,
    canInteract: ctx.canInteract,
    room: buildRoomView(ctx.room, bundle.hostName, nowMs),
    viewerName,
    snapshot: ctx.room.snapshot,
    channelKey,
    guestToken,
    guestId: ctx.guest?.id ?? null,
    expiresAt: guestExpiresAtMs ?? rowDateMs(ctx.room.expires_at, nowMs),
    highlights: bundle.highlights,
    comments: bundle.comments,
  };
  if (bundle.guests) result.guests = bundle.guests;
  return result;
}

// ---------------------------------------------------------------------------
// room-create
// ---------------------------------------------------------------------------

export async function handleRoomCreate(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (
      !assertNoUnknownKeys(body, [
        'workspaceId',
        'title',
        'contentKind',
        'sourceLabel',
        'snapshot',
        'followDefault',
        'guestAccessEnabled',
      ])
    ) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.workspaceId)) return errorResult('invalid_input');
    if (body.contentKind !== 'document' && body.contentKind !== 'shared_note') {
      return errorResult('invalid_input');
    }
    const title = sanitizeRoomTitle(body.title, config.maxTitleLength);
    if (!title) return errorResult('invalid_title');
    const sourceLabel = sanitizeSourceLabel(
      body.sourceLabel,
      config.maxSourceLabelLength,
    );
    if (!sourceLabel) return errorResult('invalid_source');
    if (
      body.followDefault !== undefined &&
      typeof body.followDefault !== 'boolean'
    ) {
      return errorResult('invalid_input');
    }
    if (
      body.guestAccessEnabled !== undefined &&
      typeof body.guestAccessEnabled !== 'boolean'
    ) {
      return errorResult('invalid_input');
    }
    const validation = validateRoomSnapshot(body.snapshot, {
      maxSnapshotBytes: config.maxSnapshotBytes,
      maxBlocks: config.maxBlocks,
      maxWords: config.maxWords,
      maxChapters: config.maxChapters,
      maxBlockChars: config.maxBlockChars,
      maxTitleLength: config.maxTitleLength,
    });
    if (!validation.ok) return errorResult('invalid_snapshot');

    const auth = await resolveAuthorization(
      input.authorization,
      config,
      fetchImpl,
    );
    if (auth.kind !== 'user') return errorResult('unauthorized');
    const user = auth.user;
    const workspaceId = body.workspaceId;

    const { workspace, role } = await fetchWorkspaceAndRole(
      config,
      workspaceId,
      user.id,
      fetchImpl,
    );
    if (!workspace) return errorResult('not_found');
    if (!role) return errorResult('not_member');
    const allowed =
      workspace.kind === 'personal'
        ? role === 'owner'
        : role === 'owner' || role === 'editor';
    if (!allowed) return errorResult('host_required');
    if (
      !(await roomHostActive(
        config,
        { workspace_id: workspaceId, host_id: user.id },
        fetchImpl,
      ))
    ) {
      return errorResult('host_inactive');
    }

    // Open-room cap: purge this host's expired rooms, then count the rest.
    const hostRooms = await restGetRows<{ id: string; expires_at: string }>(
      config,
      `reading_rooms?host_id=eq.${encodeURIComponent(user.id)}&status=eq.open&select=id,expires_at`,
      fetchImpl,
    );
    let activeCount = 0;
    for (const existing of hostRooms) {
      if (Date.parse(existing.expires_at) <= nowMs) {
        await purgeRoom(config, existing.id, fetchImpl);
      } else {
        activeCount += 1;
      }
    }
    if (activeCount >= config.maxOpenRoomsPerHost) {
      return errorResult('cap_reached');
    }

    const snapshot = validation.snapshot;
    const snapshotHash = await sha256HexText(JSON.stringify(snapshot));
    const expiresAtMs = nowMs + config.defaultRoomTtlHours * 60 * 60 * 1000;
    const room = await restInsert<RoomRow>(
      config,
      'reading_rooms',
      {
        workspace_id: workspaceId,
        host_id: user.id,
        title,
        content_kind: body.contentKind,
        source_label: sourceLabel,
        snapshot,
        snapshot_hash: snapshotHash,
        block_count: snapshot.blockCount,
        status: 'open',
        follow_default: body.followDefault === true,
        guest_access_enabled: body.guestAccessEnabled !== false,
        max_guests: Math.min(25, config.maxGuestsPerRoom),
        expires_at: toIso(expiresAtMs),
      },
      fetchImpl,
    );
    const random = input.randomBytes ?? defaultRandomBytes;
    const inviteToken = generateRoomInviteToken(random);
    const tokenHash = await hashRoomInviteToken(inviteToken);
    await restInsert(
      config,
      'room_invites',
      {
        room_id: room.id,
        token_hash: tokenHash,
        created_by: user.id,
        expires_at: room.expires_at,
      },
      fetchImpl,
    );
    const [hostName, channelKey] = await Promise.all([
      fetchDisplayName(config, user.id, fetchImpl),
      deriveRoomChannelKey(room.id, config.channelSecret),
    ]);
    return okResult({
      room: buildRoomView(room, hostName, nowMs),
      inviteToken,
      joinPath: `/room/${inviteToken}`,
      channelKey,
      expiresAt: rowDateMs(room.expires_at, nowMs),
    });
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// room-join
// ---------------------------------------------------------------------------

export async function handleRoomJoin(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (
      !assertNoUnknownKeys(body, [
        'roomId',
        'inviteToken',
        'displayName',
        'guestToken',
      ])
    ) {
      return errorResult('invalid_input');
    }
    const inviteToken =
      typeof body.inviteToken === 'string' ? body.inviteToken : null;
    const roomId = typeof body.roomId === 'string' ? body.roomId : null;
    if (!inviteToken && !roomId) return errorResult('invalid_input');
    const auth = await resolveAuthorization(
      input.authorization,
      config,
      fetchImpl,
    );
    if (auth.kind === 'invalid') return errorResult('unauthorized');
    const user = auth.kind === 'user' ? auth.user : null;
    const suppliedGuestToken = bodyGuestToken(input, body);

    if (inviteToken) {
      return await joinByInvite({
        config,
        nowMs,
        fetchImpl,
        inviteToken,
        body,
        user,
        suppliedGuestToken,
      });
    }
    return await joinByRoomId({
      config,
      nowMs,
      fetchImpl,
      roomId: roomId as string,
      user,
    });
  } catch (error) {
    return resultFromError(error);
  }
}

async function joinByRoomId(args: {
  config: RoomConfig;
  nowMs: number;
  fetchImpl: FetchLike;
  roomId: string;
  user: { id: string; email: string } | null;
}): Promise<HttpResult> {
  const { config, nowMs, fetchImpl, roomId, user } = args;
  if (!isUuid(roomId)) return errorResult('invalid_input');
  if (!user) return errorResult('unauthorized');
  const room = await fetchRoom(config, roomId, fetchImpl);
  if (!room) return errorResult('room_closed');
  const lifecycle = roomLifecycle(room, nowMs);
  if (lifecycle === 'closed') {
    await purgeRoom(config, room.id, fetchImpl);
    return errorResult('room_closed');
  }
  if (lifecycle === 'expired') {
    await purgeRoom(config, room.id, fetchImpl);
    return errorResult('room_expired');
  }
  const { role } = await fetchWorkspaceAndRole(
    config,
    room.workspace_id,
    user.id,
    fetchImpl,
  );
  if (!role) return errorResult('not_member');
  if (!(await roomHostActive(config, room, fetchImpl))) {
    return errorResult('host_inactive');
  }
  const ctx = memberContext(room, user, role);
  return okResult(
    await baseJoinResult(config, ctx, nowMs, fetchImpl, null, null),
  );
}

async function joinByInvite(args: {
  config: RoomConfig;
  nowMs: number;
  fetchImpl: FetchLike;
  inviteToken: string;
  body: Record<string, unknown>;
  user: { id: string; email: string } | null;
  suppliedGuestToken: string | null;
}): Promise<HttpResult> {
  const {
    config,
    nowMs,
    fetchImpl,
    inviteToken,
    body,
    user,
    suppliedGuestToken,
  } = args;
  if (!isInviteTokenFormat(inviteToken)) {
    return errorResult('invite_invalid');
  }
  const tokenHash = await hashRoomInviteToken(inviteToken);
  const invite = await restGetOne<InviteRow>(
    config,
    `room_invites?token_hash=eq.${encodeURIComponent(tokenHash)}&select=*&limit=1`,
    fetchImpl,
  );
  if (!invite || invite.revoked_at) return errorResult('invite_invalid');
  if (Date.parse(invite.expires_at) <= nowMs) {
    return errorResult('invite_expired');
  }
  const room = await fetchRoom(config, invite.room_id, fetchImpl);
  if (!room) return errorResult('room_closed');
  const lifecycle = roomLifecycle(room, nowMs);
  if (lifecycle === 'closed') {
    await purgeRoom(config, room.id, fetchImpl);
    return errorResult('room_closed');
  }
  if (lifecycle === 'expired') {
    await purgeRoom(config, room.id, fetchImpl);
    return errorResult('room_expired');
  }

  if (user) {
    const { role } = await fetchWorkspaceAndRole(
      config,
      room.workspace_id,
      user.id,
      fetchImpl,
    );
    if (role) {
      if (!(await roomHostActive(config, room, fetchImpl))) {
        return errorResult('host_inactive');
      }
      const ctx = memberContext(room, user, role);
      return okResult(
        await baseJoinResult(config, ctx, nowMs, fetchImpl, null, null),
      );
    }
  }

  // Guest path.
  if (room.guest_access_enabled !== true) return errorResult('guest_revoked');
  if (!(await roomHostActive(config, room, fetchImpl))) {
    return errorResult('host_inactive');
  }

  // Resume an existing guest session (same invite/room) without creating a
  // duplicate guest row.
  if (suppliedGuestToken) {
    const verified = await verifyRoomGuestToken(suppliedGuestToken, {
      secret: config.tokenSecret,
      nowMs,
      roomId: room.id,
    });
    if (verified.ok) {
      const guest = await restGetOne<GuestRow>(
        config,
        `room_guests?id=eq.${encodeURIComponent(verified.payload.guestId)}&room_id=eq.${encodeURIComponent(room.id)}&select=*&limit=1`,
        fetchImpl,
      );
      if (
        guest &&
        !guest.revoked_at &&
        Date.parse(guest.expires_at) > nowMs
      ) {
        await touchGuest(config, guest.id, nowMs, fetchImpl);
        const ctx = guestContext(room, guest);
        return okResult(
          await baseJoinResult(
            config,
            ctx,
            nowMs,
            fetchImpl,
            suppliedGuestToken,
            Date.parse(guest.expires_at),
          ),
        );
      }
    }
  }

  const displayName = normalizeDisplayName(
    body.displayName,
    config.maxDisplayNameLength,
  );
  if (!displayName.ok) return errorResult('invalid_display_name');

  const inviteAllowed = await roomRateLimit(
    config,
    inviteActorKey(tokenHash),
    'join',
    config.joinRateLimit,
    config.joinRateWindowSeconds,
    nowMs,
    fetchImpl,
  );
  if (!inviteAllowed) return errorResult('rate_limited');

  const activeGuests = await roomActiveGuestCount(
    config,
    room.id,
    nowMs,
    fetchImpl,
  );
  const guestCap = Math.min(room.max_guests, config.maxGuestsPerRoom);
  if (activeGuests >= guestCap) return errorResult('room_full');

  const roomExpiresAt = Date.parse(room.expires_at);
  const guestExpiresAt = Math.min(
    roomExpiresAt,
    nowMs + config.guestTokenTtlHours * 60 * 60 * 1000,
  );
  if (!Number.isFinite(guestExpiresAt) || guestExpiresAt <= nowMs) {
    return errorResult('room_expired');
  }
  const guest = await restInsert<GuestRow>(
    config,
    'room_guests',
    {
      room_id: room.id,
      display_name: displayName.name,
      joined_at: toIso(nowMs),
      last_seen_at: toIso(nowMs),
      expires_at: toIso(guestExpiresAt),
    },
    fetchImpl,
  );
  const guestToken = await issueRoomGuestToken({
    secret: config.tokenSecret,
    nowMs,
    roomId: room.id,
    guestId: guest.id,
    expiresAtMs: guestExpiresAt,
  });
  const ctx = guestContext(room, guest);
  return okResult(
    await baseJoinResult(config, ctx, nowMs, fetchImpl, guestToken, guestExpiresAt),
  );
}

// ---------------------------------------------------------------------------
// room-state
// ---------------------------------------------------------------------------

export async function handleRoomState(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (!assertNoUnknownKeys(body, ['roomId', 'guestToken'])) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.roomId)) return errorResult('invalid_input');
    const access = await resolveRoomAccess({
      config,
      authorization: input.authorization,
      guestToken: bodyGuestToken(input, body),
      roomId: body.roomId,
      nowMs,
      fetchImpl,
    });
    if (!access.ok) return access.result;
    const ctx = access.ctx;
    const allowed = await roomRateLimit(
      config,
      ctx.actorKey,
      'state',
      config.stateRateLimit,
      config.stateRateWindowSeconds,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return errorResult('rate_limited');
    if (ctx.guest) {
      await touchGuest(config, ctx.guest.id, nowMs, fetchImpl);
    }
    const [channelKey, bundle] = await Promise.all([
      deriveRoomChannelKey(ctx.room.id, config.channelSecret),
      loadRoomContent(config, ctx.room, ctx, nowMs, fetchImpl),
    ]);
    const result: Record<string, unknown> = {
      room: buildRoomView(ctx.room, bundle.hostName, nowMs),
      role: ctx.role,
      canInteract: ctx.canInteract,
      hostActive: true,
      followDefault: ctx.room.follow_default === true,
      snapshot: ctx.room.snapshot,
      channelKey,
      highlights: bundle.highlights,
      comments: bundle.comments,
      expiresAt: rowDateMs(ctx.room.expires_at, nowMs),
    };
    if (bundle.guests) result.guests = bundle.guests;
    return okResult(result);
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// Highlights
// ---------------------------------------------------------------------------

export async function handleRoomHighlightCreate(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (
      !assertNoUnknownKeys(body, [
        'roomId',
        'blockId',
        'quote',
        'startOffset',
        'endOffset',
        'color',
        'note',
        'guestToken',
      ])
    ) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.roomId)) return errorResult('invalid_input');
    const access = await resolveRoomAccess({
      config,
      authorization: input.authorization,
      guestToken: bodyGuestToken(input, body),
      roomId: body.roomId,
      nowMs,
      fetchImpl,
    });
    if (!access.ok) return access.result;
    const ctx = access.ctx;
    if (!ctx.canInteract) return errorResult('view_only');
    const allowed = await roomRateLimit(
      config,
      ctx.actorKey,
      'highlight',
      config.highlightRateLimit,
      config.highlightRateWindowSeconds,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return errorResult('rate_limited');
    const validation = validateHighlightInput(
      {
        blockId: body.blockId,
        quote: body.quote,
        startOffset: body.startOffset,
        endOffset: body.endOffset,
        color: body.color,
        note: body.note,
      },
      ctx.room.snapshot,
      {
        maxQuoteLength: config.maxQuoteLength,
        maxNoteLength: config.maxNoteLength,
      },
    );
    if (!validation.ok) return errorResult('invalid_input');

    const existing = await restGetRows<{ id: string }>(
      config,
      `room_highlights?room_id=eq.${encodeURIComponent(ctx.room.id)}&deleted_at=is.null&select=id`,
      fetchImpl,
    );
    if (existing.length >= config.maxHighlightsPerRoom) {
      return errorResult('cap_reached');
    }

    const authorName = ctx.guest
      ? ctx.guest.display_name
      : await fetchDisplayName(config, ctx.user!.id, fetchImpl);
    const value = validation.value;
    const row = await restInsert<HighlightRow>(
      config,
      'room_highlights',
      {
        room_id: ctx.room.id,
        block_id: value.blockId,
        quote: value.quote,
        start_offset: value.startOffset,
        end_offset: value.endOffset,
        color: value.color,
        note: value.note,
        author_user_id: ctx.user?.id ?? null,
        author_guest_id: ctx.guest?.id ?? null,
        author_name: authorName.slice(0, 80),
      },
      fetchImpl,
    );
    return okResult({
      highlight: highlightView(
        row,
        ctx.room.host_id,
        memberViewerCtx(ctx),
        nowMs,
      ),
    });
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleRoomHighlightDelete(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (
      !assertNoUnknownKeys(body, ['roomId', 'highlightId', 'guestToken'])
    ) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.roomId) || !isUuid(body.highlightId)) {
      return errorResult('invalid_input');
    }
    const access = await resolveRoomAccess({
      config,
      authorization: input.authorization,
      guestToken: bodyGuestToken(input, body),
      roomId: body.roomId,
      nowMs,
      fetchImpl,
    });
    if (!access.ok) return access.result;
    const ctx = access.ctx;
    if (!ctx.canInteract && !ctx.isHost) return errorResult('view_only');
    const row = await restGetOne<HighlightRow>(
      config,
      `room_highlights?id=eq.${encodeURIComponent(body.highlightId)}&room_id=eq.${encodeURIComponent(ctx.room.id)}&select=*&limit=1`,
      fetchImpl,
    );
    if (!row) return errorResult('not_found');
    const viewer = memberViewerCtx(ctx);
    const view = highlightView(row, ctx.room.host_id, viewer, nowMs);
    if (!view.canDelete) return errorResult('forbidden');
    if (row.deleted_at) return okResult({ deleted: true, id: row.id });
    await restPatchRows(
      config,
      `room_highlights?id=eq.${encodeURIComponent(row.id)}&room_id=eq.${encodeURIComponent(ctx.room.id)}`,
      {
        deleted_at: toIso(nowMs),
        deleted_by_user_id: ctx.user?.id ?? null,
      },
      fetchImpl,
    );
    return okResult({ deleted: true, id: row.id });
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

export async function handleRoomCommentCreate(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (
      !assertNoUnknownKeys(body, [
        'roomId',
        'blockId',
        'quote',
        'parentId',
        'body',
        'guestToken',
      ])
    ) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.roomId)) return errorResult('invalid_input');
    const access = await resolveRoomAccess({
      config,
      authorization: input.authorization,
      guestToken: bodyGuestToken(input, body),
      roomId: body.roomId,
      nowMs,
      fetchImpl,
    });
    if (!access.ok) return access.result;
    const ctx = access.ctx;
    if (!ctx.canInteract) return errorResult('view_only');
    const allowed = await roomRateLimit(
      config,
      ctx.actorKey,
      'comment',
      config.commentRateLimit,
      config.commentRateWindowSeconds,
      nowMs,
      fetchImpl,
    );
    if (!allowed) return errorResult('rate_limited');
    const existing = await restGetRows<{ id: string }>(
      config,
      `room_comments?room_id=eq.${encodeURIComponent(ctx.room.id)}&deleted_at=is.null&select=id`,
      fetchImpl,
    );
    if (existing.length >= config.maxCommentsPerRoom) {
      return errorResult('cap_reached');
    }
    const validation = validateCommentInput(
      {
        blockId: body.blockId,
        quote: body.quote,
        parentId: body.parentId,
        body: body.body,
      },
      ctx.room.snapshot,
      {
        maxCommentLength: config.maxCommentLength,
        maxCommentQuoteLength: config.maxCommentQuoteLength,
      },
    );
    if (!validation.ok) return errorResult('invalid_input');
    const value = validation.value;
    if (value.parentId) {
      const parent = await restGetOne<CommentRow>(
        config,
        `room_comments?id=eq.${encodeURIComponent(value.parentId)}&select=*&limit=1`,
        fetchImpl,
      );
      if (
        !validateCommentParent(
          parent as unknown as Record<string, unknown> | null,
          ctx.room.id,
        )
      ) {
        return errorResult('invalid_input');
      }
      if (body.blockId === undefined || body.blockId === null) {
        value.blockId = parent!.block_id ?? null;
      }
      if (body.quote === undefined || body.quote === null) {
        value.quote = parent!.quote ?? null;
      }
    }
    const authorName = ctx.guest
      ? ctx.guest.display_name
      : await fetchDisplayName(config, ctx.user!.id, fetchImpl);
    const row = await restInsert<CommentRow>(
      config,
      'room_comments',
      {
        room_id: ctx.room.id,
        block_id: value.blockId,
        quote: value.quote,
        parent_id: value.parentId,
        body: value.body,
        author_user_id: ctx.user?.id ?? null,
        author_guest_id: ctx.guest?.id ?? null,
        author_name: authorName.slice(0, 80),
      },
      fetchImpl,
    );
    return okResult({
      comment: commentView(row, ctx.room.host_id, memberViewerCtx(ctx), nowMs),
    });
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleRoomCommentDelete(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (!assertNoUnknownKeys(body, ['roomId', 'commentId', 'guestToken'])) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.roomId) || !isUuid(body.commentId)) {
      return errorResult('invalid_input');
    }
    const access = await resolveRoomAccess({
      config,
      authorization: input.authorization,
      guestToken: bodyGuestToken(input, body),
      roomId: body.roomId,
      nowMs,
      fetchImpl,
    });
    if (!access.ok) return access.result;
    const ctx = access.ctx;
    if (!ctx.canInteract && !ctx.isHost) return errorResult('view_only');
    const row = await restGetOne<CommentRow>(
      config,
      `room_comments?id=eq.${encodeURIComponent(body.commentId)}&room_id=eq.${encodeURIComponent(ctx.room.id)}&select=*&limit=1`,
      fetchImpl,
    );
    if (!row) return errorResult('not_found');
    // Deleted comments hide their author/body in views, so evaluate delete
    // permission against the live row shape (idempotent for author/host).
    const permissionRow = row.deleted_at
      ? { ...row, deleted_at: null, deleted_by_user_id: null }
      : row;
    const view = commentView(
      permissionRow,
      ctx.room.host_id,
      memberViewerCtx(ctx),
      nowMs,
    );
    if (!view.canDelete) return errorResult('forbidden');
    if (row.deleted_at) return okResult({ deleted: true, id: row.id });
    await restPatchRows(
      config,
      `room_comments?id=eq.${encodeURIComponent(row.id)}&room_id=eq.${encodeURIComponent(ctx.room.id)}`,
      {
        deleted_at: toIso(nowMs),
        deleted_by_user_id: ctx.user?.id ?? null,
      },
      fetchImpl,
    );
    return okResult({ deleted: true, id: row.id });
  } catch (error) {
    return resultFromError(error);
  }
}

// ---------------------------------------------------------------------------
// Host controls: invite rotate/revoke, guest remove, close, list
// ---------------------------------------------------------------------------

export async function handleRoomInviteRotate(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (!assertNoUnknownKeys(body, ['roomId'])) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.roomId)) return errorResult('invalid_input');
    const auth = await resolveAuthorization(
      input.authorization,
      config,
      fetchImpl,
    );
    if (auth.kind !== 'user') return errorResult('unauthorized');
    const found = await fetchRoomForHostAction(
      config,
      body.roomId,
      auth.user.id,
      nowMs,
      fetchImpl,
    );
    if (!found.ok) return found.result;
    const room = found.room;
    await restPatchRows(
      config,
      `reading_rooms?id=eq.${encodeURIComponent(room.id)}`,
      { guest_access_enabled: true },
      fetchImpl,
    );
    await restPatchRows(
      config,
      `room_invites?room_id=eq.${encodeURIComponent(room.id)}&revoked_at=is.null`,
      { revoked_at: toIso(nowMs) },
      fetchImpl,
    );
    const inviteToken = generateRoomInviteToken(
      input.randomBytes ?? defaultRandomBytes,
    );
    const tokenHash = await hashRoomInviteToken(inviteToken);
    await restInsert(
      config,
      'room_invites',
      {
        room_id: room.id,
        token_hash: tokenHash,
        created_by: auth.user.id,
        expires_at: room.expires_at,
      },
      fetchImpl,
    );
    const hostName = await fetchDisplayName(config, room.host_id, fetchImpl);
    return okResult({
      inviteToken,
      joinPath: `/room/${inviteToken}`,
      room: buildRoomView(
        { ...room, guest_access_enabled: true },
        hostName,
        nowMs,
      ),
      expiresAt: rowDateMs(room.expires_at, nowMs),
    });
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleRoomInviteRevoke(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (!assertNoUnknownKeys(body, ['roomId'])) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.roomId)) return errorResult('invalid_input');
    const auth = await resolveAuthorization(
      input.authorization,
      config,
      fetchImpl,
    );
    if (auth.kind !== 'user') return errorResult('unauthorized');
    const found = await fetchRoomForHostAction(
      config,
      body.roomId,
      auth.user.id,
      nowMs,
      fetchImpl,
    );
    if (!found.ok) return found.result;
    const room = found.room;
    await restPatchRows(
      config,
      `reading_rooms?id=eq.${encodeURIComponent(room.id)}`,
      { guest_access_enabled: false },
      fetchImpl,
    );
    await restPatchRows(
      config,
      `room_invites?room_id=eq.${encodeURIComponent(room.id)}&revoked_at=is.null`,
      { revoked_at: toIso(nowMs) },
      fetchImpl,
    );
    await restPatchRows(
      config,
      `room_guests?room_id=eq.${encodeURIComponent(room.id)}&revoked_at=is.null`,
      { revoked_at: toIso(nowMs) },
      fetchImpl,
    );
    return okResult({
      revoked: true,
      roomId: room.id,
      guestAccessEnabled: false,
    });
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleRoomGuestRemove(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (!assertNoUnknownKeys(body, ['roomId', 'guestId'])) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.roomId) || !isUuid(body.guestId)) {
      return errorResult('invalid_input');
    }
    const auth = await resolveAuthorization(
      input.authorization,
      config,
      fetchImpl,
    );
    if (auth.kind !== 'user') return errorResult('unauthorized');
    const found = await fetchRoomForHostAction(
      config,
      body.roomId,
      auth.user.id,
      nowMs,
      fetchImpl,
    );
    if (!found.ok) return found.result;
    await restPatchRows(
      config,
      `room_guests?id=eq.${encodeURIComponent(body.guestId)}&room_id=eq.${encodeURIComponent(found.room.id)}`,
      { revoked_at: toIso(nowMs) },
      fetchImpl,
    );
    return okResult({ removed: true, guestId: body.guestId });
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleRoomClose(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  const body = parsed.body;
  try {
    if (!assertNoUnknownKeys(body, ['roomId'])) {
      return errorResult('invalid_input');
    }
    if (!isUuid(body.roomId)) return errorResult('invalid_input');
    const auth = await resolveAuthorization(
      input.authorization,
      config,
      fetchImpl,
    );
    if (auth.kind !== 'user') return errorResult('unauthorized');
    const room = await fetchRoom(config, body.roomId, fetchImpl);
    // Idempotent cleanup: a missing room is already closed/purged.
    if (!room) return okResult({ closed: true, roomId: body.roomId });
    if (room.host_id !== auth.user.id) return errorResult('host_required');
    // No host-active gate: closing a room always works for cleanup.
    await restDelete(
      config,
      `reading_rooms?id=eq.${encodeURIComponent(room.id)}`,
      fetchImpl,
    );
    return okResult({ closed: true, roomId: room.id });
  } catch (error) {
    return resultFromError(error);
  }
}

export async function handleRoomList(
  input: RoomHandlerInput,
): Promise<HttpResult> {
  const config = input.config;
  const nowMs = input.nowMs ?? Date.now();
  const fetchImpl = input.fetchImpl ?? fetch;
  const pre = preflight(config);
  if (pre) return pre;
  const parsed = parseJsonObjectBody(input.bodyText, config);
  if (!parsed.ok) return parsed.result;
  if (!assertNoUnknownKeys(parsed.body, [])) {
    return errorResult('invalid_input');
  }
  try {
    const auth = await resolveAuthorization(
      input.authorization,
      config,
      fetchImpl,
    );
    if (auth.kind !== 'user') return errorResult('unauthorized');
    const uid = auth.user.id;

    const [workspaces, memberships] = await Promise.all([
      restGetRows<WorkspaceRow>(
        config,
        'workspaces?select=id,name,owner_id,kind',
        fetchImpl,
      ),
      restGetRows<{ workspace_id: string; role: string }>(
        config,
        `workspace_members?user_id=eq.${encodeURIComponent(uid)}&select=workspace_id,role`,
        fetchImpl,
      ),
    ]);
    const accessibility = new Map<string, { name: string; role: string }>();
    for (const workspace of workspaces) {
      const membership = memberships.find(
        (item) => item.workspace_id === workspace.id,
      );
      if (workspace.owner_id === uid) {
        accessibility.set(workspace.id, {
          name: workspace.name,
          role: 'owner',
        });
      } else if (
        membership &&
        ['owner', 'editor', 'commenter', 'viewer'].includes(membership.role)
      ) {
        accessibility.set(workspace.id, {
          name: workspace.name,
          role: membership.role,
        });
      }
    }
    const ids = [...accessibility.keys()];
    if (ids.length === 0) return okResult({ rooms: [] });

    const rooms = await restGetRows<RoomRow>(
      config,
      `reading_rooms?status=eq.open&workspace_id=in.(${ids
        .map((id) => encodeURIComponent(id))
        .join(',')})&order=created_at.asc&select=*`,
      fetchImpl,
    );

    const workspaceActiveCache = new Map<string, boolean>();
    const hostActiveCache = new Map<string, boolean>();
    const hostNameCache = new Map<string, string>();
    const items: Record<string, unknown>[] = [];
    for (const room of rooms) {
      const lifecycle = roomLifecycle(room, nowMs);
      if (lifecycle !== 'open') {
        if (lifecycle === 'expired') await purgeRoom(config, room.id, fetchImpl);
        continue;
      }
      let workspaceActive = workspaceActiveCache.get(room.workspace_id);
      if (workspaceActive === undefined) {
        workspaceActive = await workspaceHostActive(
          config,
          room.workspace_id,
          fetchImpl,
        );
        workspaceActiveCache.set(room.workspace_id, workspaceActive);
      }
      if (!workspaceActive) continue;
      let hostActive = hostActiveCache.get(room.host_id);
      if (hostActive === undefined) {
        hostActive = await hostEntitlementActive(
          config,
          room.host_id,
          fetchImpl,
        );
        hostActiveCache.set(room.host_id, hostActive);
      }
      if (!hostActive) continue;
      let hostName = hostNameCache.get(room.host_id);
      if (hostName === undefined) {
        hostName = await fetchDisplayName(config, room.host_id, fetchImpl);
        hostNameCache.set(room.host_id, hostName);
      }
      const access = accessibility.get(room.workspace_id);
      if (!access) continue;
      items.push({
        id: room.id,
        title: room.title,
        workspaceId: room.workspace_id,
        workspaceName: access.name,
        hostId: room.host_id,
        hostName,
        isHost: room.host_id === uid,
        role: access.role,
        contentKind: room.content_kind,
        sourceLabel: room.source_label,
        blockCount: room.block_count,
        followDefault: room.follow_default === true,
        guestAccessEnabled: room.guest_access_enabled === true,
        createdAt: rowDateMs(room.created_at, nowMs),
        expiresAt: rowDateMs(room.expires_at, nowMs),
      });
    }
    return okResult({ rooms: items });
  } catch (error) {
    return resultFromError(error);
  }
}

