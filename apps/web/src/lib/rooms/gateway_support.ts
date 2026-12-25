// Client-side room errors, response parsers, and guest-token storage for Goosh
// co-reading rooms (Phase 8c). Guest tokens live only in memory/sessionStorage
// keyed by room or invite and are never logged or written to localStorage.

import { fnv1a32 } from '../hash';
import type {
  RoomComment,
  RoomGuest,
  RoomHighlight,
  RoomHighlightColor,
  RoomInfo,
  RoomListEntry,
  RoomRole,
  RoomSnapshot,
} from './types';

export type RoomErrorCode =
  | 'unauthorized'
  | 'guest_required'
  | 'guest_revoked'
  | 'host_required'
  | 'not_member'
  | 'forbidden'
  | 'invite_invalid'
  | 'invite_expired'
  | 'room_closed'
  | 'room_expired'
  | 'host_inactive'
  | 'view_only'
  | 'rate_limited'
  | 'room_full'
  | 'cap_reached'
  | 'invalid_input'
  | 'invalid_display_name'
  | 'invalid_snapshot'
  | 'invalid_title'
  | 'invalid_source'
  | 'payload_too_large'
  | 'not_found'
  | 'not_configured'
  | 'storage_error'
  | 'offline'
  | 'invalid_response'
  | 'request_failed';

export class RoomsException extends Error {
  readonly code: RoomErrorCode;
  readonly status: number;

  constructor(message: string, code: RoomErrorCode, status = 0) {
    super(message);
    this.name = 'RoomsException';
    this.code = code;
    this.status = status;
  }
}

const KNOWN_CODES: Record<string, true> = {
  unauthorized: true,
  guest_required: true,
  guest_revoked: true,
  host_required: true,
  not_member: true,
  forbidden: true,
  invite_invalid: true,
  invite_expired: true,
  room_closed: true,
  room_expired: true,
  host_inactive: true,
  view_only: true,
  rate_limited: true,
  room_full: true,
  cap_reached: true,
  invalid_input: true,
  invalid_display_name: true,
  invalid_snapshot: true,
  invalid_title: true,
  invalid_source: true,
  payload_too_large: true,
  not_found: true,
  not_configured: true,
  storage_error: true,
};

export function roomErrorCode(status: number, rawCode: string): RoomErrorCode {
  const code = rawCode.trim().toLowerCase();
  if (KNOWN_CODES[code]) return code as RoomErrorCode;
  if (code === 'room_not_configured') return 'not_configured';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 410) return 'room_closed';
  if (status === 413) return 'payload_too_large';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'storage_error';
  return 'request_failed';
}

export function roomErrorMessage(error: unknown): string {
  const code =
    error instanceof RoomsException ? error.code : 'request_failed';
  switch (code) {
    case 'unauthorized':
      return 'Sign in to join this room, or check that your session is still active.';
    case 'guest_required':
      return 'Your guest session is missing or invalid. Reopen the room link to join again.';
    case 'guest_revoked':
      return 'The host removed you or turned off guest access for this room.';
    case 'host_required':
      return 'Only the room host can do that.';
    case 'not_member':
      return 'You’re not a member of this room’s workspace. Use the guest link instead.';
    case 'forbidden':
      return 'You don’t have permission to do that.';
    case 'invite_invalid':
      return 'This room link isn’t valid. Ask the host for a new link.';
    case 'invite_expired':
      return 'This room link has expired. Ask the host for a new link.';
    case 'room_closed':
      return 'This room has ended and its data was deleted.';
    case 'room_expired':
      return 'This room expired and its data was deleted.';
    case 'host_inactive':
      return 'This room is paused because the host’s Goosh Cloud subscription isn’t active. It resumes when the host renews; closing the room still works for the host.';
    case 'view_only':
      return 'You have view-only access in this room.';
    case 'rate_limited':
      return 'Too many actions in a short time. Wait a moment and try again.';
    case 'room_full':
      return 'This room is full. Try again when a guest leaves.';
    case 'cap_reached':
      return 'This room has reached its limit for shared annotations.';
    case 'invalid_input':
      return 'That request wasn’t valid. Check the content and try again.';
    case 'invalid_display_name':
      return 'Enter a display name between 1 and 40 characters.';
    case 'invalid_snapshot':
      return 'This item can’t be shared in a room. Try another document or note.';
    case 'invalid_title':
      return 'Use 1–200 characters for the room title.';
    case 'invalid_source':
      return 'Use 1–200 characters for the source label without a file path.';
    case 'payload_too_large':
      return 'That request was too large. Try again with a shorter item.';
    case 'not_found':
      return 'That room item no longer exists.';
    case 'not_configured':
      return 'Live rooms need an optional Supabase backend with room secrets configured. Local libraries stay free.';
    case 'offline':
      return 'Could not reach Goosh Cloud. Check your connection and try again.';
    case 'storage_error':
      return 'Goosh Cloud couldn’t complete that request right now. Try again in a moment.';
    case 'invalid_response':
      return 'Goosh Cloud returned an unexpected response. Try again.';
    default:
      return 'Room request failed. Refresh and try again.';
  }
}

export function roomError(
  code: RoomErrorCode,
  status = 0,
  message?: string,
): RoomsException {
  return new RoomsException(
    message ?? roomErrorMessage(new RoomsException('', code, status)),
    code,
    status,
  );
}

// ---------------------------------------------------------------------------
// Guest token storage (sessionStorage only; keyed by room or invite hash)
// ---------------------------------------------------------------------------

export interface RoomStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export interface StoredGuestSession {
  roomId: string;
  guestToken: string;
  expiresAt: number | null;
}

const STORAGE_PREFIX = 'goosh.room.guest.';

export interface RoomGuestTokenStore {
  getForInvite(inviteToken: string): string | null;
  getForRoom(roomId: string): string | null;
  remember(input: {
    inviteToken?: string | null;
    roomId: string;
    guestToken: string;
    expiresAt?: number | null;
  }): void;
  forgetInvite(inviteToken: string): void;
  forgetRoom(roomId: string): void;
  clearAll(): void;
}

export class SessionRoomGuestTokenStore implements RoomGuestTokenStore {
  private readonly storage: RoomStorageLike | null;
  private readonly memory = new Map<string, string>();
  private readonly nowMs: () => number;

  constructor(options: {
    storage?: RoomStorageLike | null;
    nowMs?: () => number;
  } = {}) {
    if ('storage' in options) {
      this.storage = options.storage ?? null;
    } else {
      try {
        this.storage =
          typeof sessionStorage !== 'undefined' ? sessionStorage : null;
      } catch {
        this.storage = null;
      }
    }
    this.nowMs = options.nowMs ?? Date.now;
  }

  private inviteKey(inviteToken: string): string {
    return `${STORAGE_PREFIX}invite.${fnv1a32(inviteToken)}`;
  }

  private roomKey(roomId: string): string {
    return `${STORAGE_PREFIX}room.${roomId}`;
  }

  private readRaw(key: string): string | null {
    try {
      const value = this.storage?.getItem(key) ?? null;
      if (value !== null) return value;
    } catch {
      // fall through to memory
    }
    return this.memory.get(key) ?? null;
  }

  private writeRaw(key: string, value: string): void {
    this.memory.set(key, value);
    try {
      this.storage?.setItem(key, value);
    } catch {
      // Session storage may be unavailable (private mode); memory still works.
    }
  }

  private removeRaw(key: string): void {
    this.memory.delete(key);
    try {
      this.storage?.removeItem(key);
    } catch {
      // ignore
    }
  }

  private parse(key: string): StoredGuestSession | null {
    const raw = this.readRaw(key);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<StoredGuestSession>;
      if (
        typeof parsed.roomId !== 'string' ||
        typeof parsed.guestToken !== 'string' ||
        !parsed.guestToken
      ) {
        this.removeRaw(key);
        return null;
      }
      const expiresAt =
        typeof parsed.expiresAt === 'number' && Number.isFinite(parsed.expiresAt)
          ? parsed.expiresAt
          : null;
      if (expiresAt !== null && expiresAt <= this.nowMs()) {
        this.removeRaw(key);
        return null;
      }
      return {
        roomId: parsed.roomId,
        guestToken: parsed.guestToken,
        expiresAt,
      };
    } catch {
      this.removeRaw(key);
      return null;
    }
  }

  getForInvite(inviteToken: string): string | null {
    return this.parse(this.inviteKey(inviteToken))?.guestToken ?? null;
  }

  getForRoom(roomId: string): string | null {
    return this.parse(this.roomKey(roomId))?.guestToken ?? null;
  }

  remember(input: {
    inviteToken?: string | null;
    roomId: string;
    guestToken: string;
    expiresAt?: number | null;
  }): void {
    const value = JSON.stringify({
      roomId: input.roomId,
      guestToken: input.guestToken,
      expiresAt: input.expiresAt ?? null,
    } satisfies StoredGuestSession);
    this.writeRaw(this.roomKey(input.roomId), value);
    if (input.inviteToken) {
      this.writeRaw(this.inviteKey(input.inviteToken), value);
    }
  }

  forgetInvite(inviteToken: string): void {
    this.removeRaw(this.inviteKey(inviteToken));
  }

  forgetRoom(roomId: string): void {
    this.removeRaw(this.roomKey(roomId));
    const keys = new Set<string>([...this.memory.keys()]);
    try {
      if (this.storage) {
        for (let i = 0; i < this.storage.length; i += 1) {
          const key = this.storage.key(i);
          if (key) keys.add(key);
        }
      }
    } catch {
      // ignore
    }
    for (const key of keys) {
      if (!key.startsWith(`${STORAGE_PREFIX}invite.`)) continue;
      const entry = this.parse(key);
      if (entry && entry.roomId === roomId) this.removeRaw(key);
    }
  }

  clearAll(): void {
    const keys = new Set<string>([...this.memory.keys()]);
    try {
      if (this.storage) {
        for (let i = 0; i < this.storage.length; i += 1) {
          const key = this.storage.key(i);
          if (key) keys.add(key);
        }
      }
    } catch {
      // ignore
    }
    for (const key of keys) {
      if (key.startsWith(STORAGE_PREFIX)) this.removeRaw(key);
    }
  }
}

let defaultGuestStore: SessionRoomGuestTokenStore | null = null;

export function defaultRoomGuestStore(): SessionRoomGuestTokenStore {
  if (!defaultGuestStore) defaultGuestStore = new SessionRoomGuestTokenStore();
  return defaultGuestStore;
}

export function setDefaultRoomGuestStoreForTests(
  store: SessionRoomGuestTokenStore | null,
): void {
  defaultGuestStore = store;
}

// ---------------------------------------------------------------------------
// Response parsing (defensive; malformed payloads become invalid_response)
// ---------------------------------------------------------------------------

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function asDateMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function asBool(value: unknown): boolean {
  return value === true;
}

export function asRole(value: unknown): RoomRole | null {
  return value === 'host' ||
    value === 'participant' ||
    value === 'viewer' ||
    value === 'guest'
    ? value
    : null;
}

function asHighlightColor(value: unknown): RoomHighlightColor {
  return value === 'amber' ||
    value === 'rose' ||
    value === 'teal' ||
    value === 'violet'
    ? value
    : 'amber';
}

function asAuthorRole(value: unknown): 'host' | 'member' | 'guest' {
  return value === 'host' || value === 'guest' ? value : 'member';
}

function asBlockKind(value: unknown): RoomSnapshot['chapters'][number]['blocks'][number]['kind'] {
  return value === 'heading' ||
    value === 'paragraph' ||
    value === 'quote' ||
    value === 'list' ||
    value === 'code' ||
    value === 'page'
    ? value
    : 'paragraph';
}

export function parseRoomSnapshot(raw: unknown): RoomSnapshot | null {
  const record = asRecord(raw);
  if (!record) return null;
  if (!Array.isArray(record.chapters)) return null;
  const chapters: RoomSnapshot['chapters'] = [];
  for (const rawChapter of record.chapters) {
    const chapter = asRecord(rawChapter);
    if (!chapter || !Array.isArray(chapter.blocks)) return null;
    const blocks: RoomSnapshot['chapters'][number]['blocks'] = [];
    for (const rawBlock of chapter.blocks) {
      const block = asRecord(rawBlock);
      if (!block) return null;
      const id = asString(block.id);
      if (!id) return null;
      const page = asNumber(block.page, 0);
      blocks.push({
        id,
        kind: asBlockKind(block.kind),
        text: asString(block.text),
        ...(page > 0 ? { page } : {}),
      });
    }
    chapters.push({
      id: asString(chapter.id),
      title: asString(chapter.title),
      blocks,
    });
  }
  const version = record.version === 1 ? 1 : 1;
  return {
    version,
    title: asString(record.title, 'Room'),
    chapters,
    blockCount: asNumber(record.blockCount, 0),
    wordCount: asNumber(record.wordCount, 0),
  };
}

export function parseRoomInfo(raw: unknown): RoomInfo | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const title = asString(record.title);
  if (!id || !title) return null;
  return {
    id,
    workspaceId: asString(record.workspaceId),
    hostId: asString(record.hostId),
    hostName: asString(record.hostName, 'Host'),
    title,
    contentKind:
      record.contentKind === 'shared_note' ? 'shared_note' : 'document',
    sourceLabel: asString(record.sourceLabel, title),
    status: record.status === 'closed' ? 'closed' : 'open',
    followDefault: asBool(record.followDefault),
    guestAccessEnabled: asBool(record.guestAccessEnabled),
    maxGuests: asNumber(record.maxGuests, 25),
    blockCount: asNumber(record.blockCount, 0),
    createdAt: asDateMs(record.createdAt) ?? 0,
    updatedAt: asDateMs(record.updatedAt) ?? 0,
    expiresAt: asDateMs(record.expiresAt) ?? 0,
    closedAt: asDateMs(record.closedAt),
  };
}

export function parseRoomHighlight(raw: unknown): RoomHighlight | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const blockId = asString(record.blockId);
  const quote = asString(record.quote);
  if (!id || !blockId || !quote) return null;
  const startOffset = record.startOffset;
  const endOffset = record.endOffset;
  return {
    id,
    roomId: asString(record.roomId),
    blockId,
    quote,
    startOffset:
      typeof startOffset === 'number' && Number.isFinite(startOffset)
        ? startOffset
        : null,
    endOffset:
      typeof endOffset === 'number' && Number.isFinite(endOffset)
        ? endOffset
        : null,
    color: asHighlightColor(record.color),
    note: asString(record.note),
    authorName: asString(record.authorName, 'Guest'),
    authorRole: asAuthorRole(record.authorRole),
    isYou: asBool(record.isYou),
    canDelete: asBool(record.canDelete),
    createdAt: asDateMs(record.createdAt) ?? 0,
    updatedAt: asDateMs(record.updatedAt) ?? 0,
  };
}

export function parseRoomComment(raw: unknown): RoomComment | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  if (!id) return null;
  return {
    id,
    roomId: asString(record.roomId),
    blockId:
      typeof record.blockId === 'string' && record.blockId
        ? record.blockId
        : null,
    quote: typeof record.quote === 'string' ? record.quote : null,
    parentId:
      typeof record.parentId === 'string' && record.parentId
        ? record.parentId
        : null,
    body: asString(record.body, '[deleted]'),
    deleted: asBool(record.deleted),
    authorName: asString(record.authorName),
    authorRole: asAuthorRole(record.authorRole),
    isYou: asBool(record.isYou),
    canDelete: asBool(record.canDelete),
    createdAt: asDateMs(record.createdAt) ?? 0,
    updatedAt: asDateMs(record.updatedAt) ?? 0,
  };
}

export function parseRoomGuest(raw: unknown): RoomGuest | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const displayName = asString(record.displayName);
  if (!id || !displayName) return null;
  return {
    id,
    displayName,
    joinedAt: asDateMs(record.joinedAt) ?? 0,
    lastSeenAt: asDateMs(record.lastSeenAt) ?? 0,
    expiresAt: asDateMs(record.expiresAt) ?? 0,
  };
}

function parseList<T>(
  raw: unknown,
  parser: (value: unknown) => T | null,
): T[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(parser)
    .filter((value): value is T => value !== null);
}

export function parseRoomHighlights(raw: unknown): RoomHighlight[] {
  return parseList(raw, parseRoomHighlight);
}

export function parseRoomComments(raw: unknown): RoomComment[] {
  return parseList(raw, parseRoomComment);
}

export function parseRoomGuests(raw: unknown): RoomGuest[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return parseList(raw, parseRoomGuest);
}

export function parseRoomListEntry(raw: unknown): RoomListEntry | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const title = asString(record.title);
  if (!id || !title) return null;
  return {
    id,
    title,
    workspaceId: asString(record.workspaceId),
    workspaceName: asString(record.workspaceName, 'Workspace'),
    hostId: asString(record.hostId),
    hostName: asString(record.hostName, 'Host'),
    isHost: asBool(record.isHost),
    role: asString(record.role, 'viewer'),
    contentKind:
      record.contentKind === 'shared_note' ? 'shared_note' : 'document',
    sourceLabel: asString(record.sourceLabel, title),
    blockCount: asNumber(record.blockCount, 0),
    followDefault: asBool(record.followDefault),
    guestAccessEnabled: asBool(record.guestAccessEnabled),
    createdAt: asDateMs(record.createdAt) ?? 0,
    expiresAt: asDateMs(record.expiresAt) ?? 0,
  };
}

export function buildRoomJoinPath(token: string): string {
  return `/room/${encodeURIComponent(token)}`;
}

export function buildRoomJoinUrl(token: string, origin?: string): string {
  const path = buildRoomJoinPath(token);
  const base =
    origin ??
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : '');
  return base ? `${base.replace(/\/+$/, '')}${path}` : path;
}
