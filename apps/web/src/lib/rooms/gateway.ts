// Room gateway: typed edge-function client for Goosh co-reading rooms
// (Phase 8c). Guest calls carry `X-Room-Guest-Token` (never logged). All
// durable state is fetched here; realtime carries only ephemeral events.

import type { SupabaseRuntimeConfig } from '../sync/config';
import { getSupabaseConfig } from '../sync/config';
import { getSupabaseClient } from '../sync/gateway';
import {
  RoomsException,
  asDateMs,
  asRecord,
  asRole,
  asString,
  buildRoomJoinPath,
  defaultRoomGuestStore,
  parseRoomComments,
  parseRoomGuests,
  parseRoomHighlight,
  parseRoomHighlights,
  parseRoomInfo,
  parseRoomListEntry,
  parseRoomSnapshot,
  roomError,
  type RoomErrorCode,
  type RoomGuestTokenStore,
} from './gateway_support';
import type {
  CreatedRoom,
  RoomComment,
  RoomHighlight,
  RoomHighlightColor,
  RoomJoinResult,
  RoomListEntry,
  RoomSnapshot,
  RoomStateResult,
} from './types';

export interface CreateRoomInput {
  workspaceId: string;
  title: string;
  contentKind: 'document' | 'shared_note';
  sourceLabel: string;
  snapshot: RoomSnapshot;
  followDefault?: boolean;
  guestAccessEnabled?: boolean;
}

export interface JoinRoomInput {
  roomId?: string;
  inviteToken?: string;
  displayName?: string;
  guestToken?: string | null;
}

export interface AddHighlightInput {
  blockId: string;
  quote: string;
  startOffset?: number | null;
  endOffset?: number | null;
  color?: RoomHighlightColor;
  note?: string;
}

export interface AddCommentInput {
  blockId?: string | null;
  quote?: string | null;
  parentId?: string | null;
  body: string;
}

export interface RoomsGateway {
  createRoom(input: CreateRoomInput): Promise<CreatedRoom>;
  listRooms(): Promise<RoomListEntry[]>;
  joinRoom(input: JoinRoomInput): Promise<RoomJoinResult>;
  getState(roomId: string): Promise<RoomStateResult>;
  addHighlight(roomId: string, input: AddHighlightInput): Promise<RoomHighlight>;
  deleteHighlight(roomId: string, highlightId: string): Promise<void>;
  addComment(roomId: string, input: AddCommentInput): Promise<RoomComment>;
  deleteComment(roomId: string, commentId: string): Promise<void>;
  rotateInvite(roomId: string): Promise<{ inviteToken: string; joinPath: string; expiresAt: number }>;
  revokeInvite(roomId: string): Promise<{ guestAccessEnabled: boolean }>;
  removeGuest(roomId: string, guestId: string): Promise<void>;
  closeRoom(roomId: string): Promise<void>;
  forgetGuestSession?(roomId: string): void;
}

export interface RoomsGatewayDeps {
  fetchImpl?: typeof fetch;
  getConfig?: () => SupabaseRuntimeConfig;
  getSessionToken?: () => Promise<string | null>;
  guestStore?: RoomGuestTokenStore;
}

function parseJoinResult(raw: unknown): RoomJoinResult | null {
  const record = asRecord(raw);
  if (!record) return null;
  const role = asRole(record.role);
  const room = parseRoomInfo(record.room);
  const snapshot = parseRoomSnapshot(record.snapshot);
  const channelKey = asString(record.channelKey);
  const expiresAt = asDateMs(record.expiresAt);
  if (!role || !room || !snapshot || !channelKey || expiresAt === null) return null;
  return {
    role,
    canInteract: record.canInteract === true,
    room,
    ...(typeof record.viewerName === 'string' && record.viewerName
      ? { viewerName: record.viewerName.slice(0, 80) }
      : {}),
    snapshot,
    channelKey,
    guestToken:
      typeof record.guestToken === 'string' && record.guestToken
        ? record.guestToken
        : null,
    guestId:
      typeof record.guestId === 'string' && record.guestId
        ? record.guestId
        : null,
    expiresAt,
    highlights: parseRoomHighlights(record.highlights),
    comments: parseRoomComments(record.comments),
    guests: parseRoomGuests(record.guests),
  };
}

function parseStateResult(raw: unknown): RoomStateResult | null {
  const record = asRecord(raw);
  if (!record) return null;
  const role = asRole(record.role);
  const room = parseRoomInfo(record.room);
  const snapshot = parseRoomSnapshot(record.snapshot);
  const channelKey = asString(record.channelKey);
  const expiresAt = asDateMs(record.expiresAt);
  if (!role || !room || !snapshot || !channelKey || expiresAt === null) return null;
  return {
    room,
    role,
    canInteract: record.canInteract === true,
    hostActive: record.hostActive === true,
    followDefault: record.followDefault === true || room.followDefault,
    snapshot,
    channelKey,
    expiresAt,
    highlights: parseRoomHighlights(record.highlights),
    comments: parseRoomComments(record.comments),
    guests: parseRoomGuests(record.guests),
  };
}

export class SupabaseRoomsGateway implements RoomsGateway {
  private readonly deps: RoomsGatewayDeps;
  private readonly guestStore: RoomGuestTokenStore;

  constructor(deps: RoomsGatewayDeps = {}) {
    this.deps = deps;
    this.guestStore = deps.guestStore ?? defaultRoomGuestStore();
  }

  private config(): SupabaseRuntimeConfig {
    return (this.deps.getConfig ?? getSupabaseConfig)();
  }

  private async sessionToken(): Promise<string | null> {
    if (this.deps.getSessionToken) return this.deps.getSessionToken();
    const client = getSupabaseClient();
    if (!client) return null;
    try {
      const { data } = await client.auth.getSession();
      return data.session?.access_token ?? null;
    } catch {
      return null;
    }
  }

  private async invoke(
    functionName: string,
    body: Record<string, unknown>,
    options: {
      member?: boolean;
      guestToken?: string | null;
    } = {},
  ): Promise<Record<string, unknown>> {
    const config = this.config();
    if (!config.configured) throw roomError('not_configured');
    const member = options.member !== false;
    const memberToken = member ? await this.sessionToken() : null;
    if (member && !memberToken) throw roomError('unauthorized', 401);
    if (!member && !options.guestToken && !memberToken) {
      // Still allow the call: invite-only joins carry no session.
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      apikey: config.anonKey,
    };
    if (memberToken) headers.Authorization = `Bearer ${memberToken}`;
    if (options.guestToken) headers['X-Room-Guest-Token'] = options.guestToken;
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${config.url}/functions/v1/${functionName}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
    } catch {
      throw roomError('offline');
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = asRecord(await response.json());
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const rawCode = asString(parsed?.error);
      const code = rawCode
        ? (rawCode as RoomErrorCode)
        : response.status === 429
          ? 'rate_limited'
          : response.status === 404
            ? 'not_found'
            : response.status >= 500
              ? 'storage_error'
              : 'request_failed';
      throw roomError(code, response.status);
    }
    if (!parsed) {
      throw new RoomsException('Goosh Cloud returned an unexpected response.', 'invalid_response', 502);
    }
    return parsed;
  }

  private guestTokenFor(roomId?: string, inviteToken?: string): string | null {
    if (inviteToken) {
      const byInvite = this.guestStore.getForInvite(inviteToken);
      if (byInvite) return byInvite;
    }
    if (roomId) return this.guestStore.getForRoom(roomId);
    return null;
  }

  private async invokeForRoom(
    functionName: string,
    roomId: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const guestToken = this.guestStore.getForRoom(roomId);
    const memberToken = await this.sessionToken();
    if (!memberToken && !guestToken) throw roomError('guest_required', 401);
    try {
      return await this.invoke(functionName, { ...body, roomId }, {
        member: Boolean(memberToken),
        guestToken,
      });
    } catch (error) {
      if (error instanceof RoomsException) {
        if (
          error.code === 'room_closed' ||
          error.code === 'room_expired' ||
          error.code === 'guest_revoked'
        ) {
          this.guestStore.forgetRoom(roomId);
        }
      }
      throw error;
    }
  }

  forgetGuestSession(roomId: string): void {
    this.guestStore.forgetRoom(roomId);
  }

  async createRoom(input: CreateRoomInput): Promise<CreatedRoom> {
    const payload: Record<string, unknown> = {
      workspaceId: input.workspaceId,
      title: input.title,
      contentKind: input.contentKind,
      sourceLabel: input.sourceLabel,
      snapshot: input.snapshot,
    };
    if (input.followDefault !== undefined) payload.followDefault = input.followDefault;
    if (input.guestAccessEnabled !== undefined) {
      payload.guestAccessEnabled = input.guestAccessEnabled;
    }
    const data = await this.invoke('room-create', payload);
    const room = parseRoomInfo(data.room);
    const inviteToken = asString(data.inviteToken);
    const channelKey = asString(data.channelKey);
    const expiresAt = asDateMs(data.expiresAt) ?? room?.expiresAt ?? 0;
    if (!room || !inviteToken || !channelKey) {
      throw new RoomsException('Goosh Cloud returned an unexpected response.', 'invalid_response', 502);
    }
    return {
      room,
      inviteToken,
      joinPath: asString(data.joinPath) || buildRoomJoinPath(inviteToken),
      channelKey,
      expiresAt,
    };
  }

  async listRooms(): Promise<RoomListEntry[]> {
    const data = await this.invoke('room-list', {});
    if (!Array.isArray(data.rooms)) return [];
    return data.rooms
      .map(parseRoomListEntry)
      .filter((item): item is RoomListEntry => item !== null);
  }

  async joinRoom(input: JoinRoomInput): Promise<RoomJoinResult> {
    const body: Record<string, unknown> = {};
    if (input.roomId) body.roomId = input.roomId;
    if (input.inviteToken) body.inviteToken = input.inviteToken;
    if (input.displayName !== undefined) body.displayName = input.displayName;
    const existingGuest =
      input.guestToken ??
      this.guestTokenFor(input.roomId, input.inviteToken) ??
      undefined;
    if (existingGuest) body.guestToken = existingGuest;
    const memberToken = await this.sessionToken();
    const data = await this.invoke('room-join', body, {
      member: Boolean(memberToken),
      guestToken: existingGuest,
    });
    const result = parseJoinResult(data);
    if (!result) {
      throw new RoomsException('Goosh Cloud returned an unexpected response.', 'invalid_response', 502);
    }
    if (result.guestToken) {
      this.guestStore.remember({
        inviteToken: input.inviteToken ?? null,
        roomId: result.room.id,
        guestToken: result.guestToken,
        expiresAt: result.expiresAt,
      });
    }
    return result;
  }

  async getState(roomId: string): Promise<RoomStateResult> {
    const data = await this.invokeForRoom('room-state', roomId, {});
    const result = parseStateResult(data);
    if (!result) {
      throw new RoomsException('Goosh Cloud returned an unexpected response.', 'invalid_response', 502);
    }
    return result;
  }

  async addHighlight(roomId: string, input: AddHighlightInput): Promise<RoomHighlight> {
    const body: Record<string, unknown> = {
      blockId: input.blockId,
      quote: input.quote,
    };
    if (input.startOffset !== undefined && input.startOffset !== null) {
      body.startOffset = input.startOffset;
    }
    if (input.endOffset !== undefined && input.endOffset !== null) {
      body.endOffset = input.endOffset;
    }
    if (input.color) body.color = input.color;
    if (input.note) body.note = input.note;
    const data = await this.invokeForRoom('room-highlight-create', roomId, body);
    const highlight = parseRoomHighlight(data.highlight);
    if (!highlight) {
      throw new RoomsException('Goosh Cloud returned an unexpected response.', 'invalid_response', 502);
    }
    return highlight;
  }

  async deleteHighlight(roomId: string, highlightId: string): Promise<void> {
    await this.invokeForRoom('room-highlight-delete', roomId, { highlightId });
  }

  async addComment(roomId: string, input: AddCommentInput): Promise<RoomComment> {
    const body: Record<string, unknown> = { body: input.body };
    if (input.blockId) body.blockId = input.blockId;
    if (input.quote) body.quote = input.quote;
    if (input.parentId) body.parentId = input.parentId;
    const data = await this.invokeForRoom('room-comment-create', roomId, body);
    const record = asRecord(data.comment);
    const comment = record ? parseCommentRecord(record) : null;
    if (!comment) {
      throw new RoomsException('Goosh Cloud returned an unexpected response.', 'invalid_response', 502);
    }
    return comment;
  }

  async deleteComment(roomId: string, commentId: string): Promise<void> {
    await this.invokeForRoom('room-comment-delete', roomId, { commentId });
  }

  async rotateInvite(
    roomId: string,
  ): Promise<{ inviteToken: string; joinPath: string; expiresAt: number }> {
    const data = await this.invoke('room-invite-rotate', { roomId });
    const inviteToken = asString(data.inviteToken);
    if (!inviteToken) {
      throw new RoomsException('Goosh Cloud returned an unexpected response.', 'invalid_response', 502);
    }
    return {
      inviteToken,
      joinPath: asString(data.joinPath) || buildRoomJoinPath(inviteToken),
      expiresAt: asDateMs(data.expiresAt) ?? 0,
    };
  }

  async revokeInvite(roomId: string): Promise<{ guestAccessEnabled: boolean }> {
    const data = await this.invoke('room-invite-revoke', { roomId });
    return { guestAccessEnabled: data.guestAccessEnabled === true };
  }

  async removeGuest(roomId: string, guestId: string): Promise<void> {
    await this.invoke('room-guest-remove', { roomId, guestId });
  }

  async closeRoom(roomId: string): Promise<void> {
    await this.invoke('room-close', { roomId });
    this.guestStore.forgetRoom(roomId);
  }
}

function parseCommentRecord(record: Record<string, unknown>): RoomComment | null {
  const parsed = parseRoomComments([record]);
  return parsed[0] ?? null;
}

let defaultRoomsGateway: RoomsGateway | null = null;

export function getRoomsGateway(): RoomsGateway {
  if (!defaultRoomsGateway) defaultRoomsGateway = new SupabaseRoomsGateway();
  return defaultRoomsGateway;
}

export function setRoomsGatewayForTests(gateway: RoomsGateway | null): void {
  defaultRoomsGateway = gateway;
}
