export type RoomRole = 'host' | 'participant' | 'viewer' | 'guest';
export type RoomBlockKind =
  | 'heading'
  | 'paragraph'
  | 'quote'
  | 'list'
  | 'code'
  | 'page';
export type RoomHighlightColor = 'amber' | 'rose' | 'teal' | 'violet';
export type RoomAuthorRole = 'host' | 'member' | 'guest';

export interface RoomSnapshotBlock {
  id: string;
  kind: RoomBlockKind;
  text: string;
  page?: number;
}

export interface RoomSnapshotChapter {
  id: string;
  title: string;
  blocks: RoomSnapshotBlock[];
}

export interface RoomSnapshot {
  version: 1;
  title: string;
  chapters: RoomSnapshotChapter[];
  blockCount: number;
  wordCount: number;
}

export interface RoomInfo {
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

export interface RoomListEntry {
  id: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  hostId: string;
  hostName: string;
  isHost: boolean;
  role: string;
  contentKind: 'document' | 'shared_note';
  sourceLabel: string;
  blockCount: number;
  followDefault: boolean;
  guestAccessEnabled: boolean;
  createdAt: number;
  expiresAt: number;
}

export interface RoomHighlight {
  id: string;
  roomId: string;
  blockId: string;
  quote: string;
  startOffset: number | null;
  endOffset: number | null;
  color: RoomHighlightColor;
  note: string;
  authorName: string;
  authorRole: RoomAuthorRole;
  isYou: boolean;
  canDelete: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface RoomComment {
  id: string;
  roomId: string;
  blockId: string | null;
  quote: string | null;
  parentId: string | null;
  body: string;
  deleted: boolean;
  authorName: string;
  authorRole: RoomAuthorRole;
  isYou: boolean;
  canDelete: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface RoomGuest {
  id: string;
  displayName: string;
  joinedAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface RoomJoinResult {
  role: RoomRole;
  canInteract: boolean;
  room: RoomInfo;
  viewerName?: string;
  snapshot: RoomSnapshot;
  channelKey: string;
  guestToken: string | null;
  guestId: string | null;
  expiresAt: number;
  highlights: RoomHighlight[];
  comments: RoomComment[];
  guests?: RoomGuest[];
}

export interface RoomStateResult {
  room: RoomInfo;
  role: RoomRole;
  canInteract: boolean;
  hostActive: boolean;
  followDefault: boolean;
  snapshot: RoomSnapshot;
  channelKey: string;
  expiresAt: number;
  highlights: RoomHighlight[];
  comments: RoomComment[];
  guests?: RoomGuest[];
}

export interface CreatedRoom {
  room: RoomInfo;
  inviteToken: string;
  joinPath: string;
  channelKey: string;
  expiresAt: number;
}

export interface RotatedInvite {
  inviteToken: string;
  joinPath: string;
  room: RoomInfo;
  expiresAt: number;
}

export interface RoomPosition {
  sessionId?: string;
  role?: RoomRole;
  mode: 'reading' | 'listening';
  blockId: string;
  percent: number;
  page?: number;
  at?: number;
}

export interface RoomPresencePayload {
  sessionId: string;
  role: RoomRole;
  displayName: string;
  color: string;
  position: RoomPosition;
  following: boolean;
}

export const ROOM_BROADCAST_EVENTS = [
  'position',
  'sync-request',
  'highlights-changed',
  'comments-changed',
  'room-closed',
  'guest-removed',
  'follow',
] as const;
export type RoomBroadcastEvent = (typeof ROOM_BROADCAST_EVENTS)[number];
