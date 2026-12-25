export type SharedNoteRole = 'owner' | 'editor' | 'commenter' | 'viewer';

export type SharedNoteConnectionStatus =
  | 'loading'
  | 'connecting'
  | 'synced'
  | 'saving'
  | 'offline'
  | 'reconnecting'
  | 'error';

export interface SharedNoteSummary {
  id: string;
  workspaceId: string;
  title: string;
  createdBy: string | null;
  createdByName: string | null;
  updatedBy: string | null;
  updatedByName: string | null;
  createdAt: number;
  updatedAt: number;
  role: SharedNoteRole;
  canEdit: boolean;
  canComment: boolean;
}

export interface SharedNoteListResult {
  workspaceId: string;
  role: SharedNoteRole;
  canEdit: boolean;
  canComment: boolean;
  notes: SharedNoteSummary[];
}

export interface SharedNoteUpdate {
  seq: number;
  data: Uint8Array;
  clientId: string;
  authorId: string | null;
  createdAt: number;
}

export interface SharedNoteState {
  id: string;
  workspaceId: string;
  title: string;
  markdown: string;
  snapshot: Uint8Array | null;
  snapshotSeq: number;
  latestSeq: number;
  updates: SharedNoteUpdate[];
  hasMore: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: number;
  updatedAt: number;
  role: SharedNoteRole;
  canEdit: boolean;
  canComment: boolean;
}

export interface SharedNoteCreated {
  id: string;
  workspaceId: string;
  title: string;
  markdown: string;
  snapshotSeq: number;
  latestSeq: number;
  seq: number;
  role: SharedNoteRole;
  canEdit: boolean;
  canComment: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AppendSharedUpdateResult {
  seq: number;
  duplicate: boolean;
  latestSeq: number;
}

export interface CompactSharedNoteResult {
  ok: boolean;
  conflict: boolean;
  latestSeq: number | null;
  snapshotSeq: number | null;
  markdown: string | null;
  title: string | null;
  updatedAt: number | null;
}

export interface SharedNoteTitleResult {
  id: string;
  workspaceId: string;
  title: string;
  updatedAt: number;
  updatedBy: string | null;
}

export interface SharedNoteDeleteResult {
  noteId: string;
  workspaceId: string;
  deleted: boolean;
  alreadyDeleted: boolean;
}

export interface SharedNoteCommentReply {
  id: string;
  noteId: string;
  parentId: string | null;
  body: string;
  authorId: string | null;
  authorName: string;
  isYou: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SharedNoteCommentThread {
  id: string;
  noteId: string;
  blockId: string | null;
  quote: string | null;
  body: string;
  authorId: string | null;
  authorName: string;
  isYou: boolean;
  resolved: boolean;
  resolvedAt: number | null;
  resolvedBy: string | null;
  resolvedByName: string | null;
  createdAt: number;
  updatedAt: number;
  replies: SharedNoteCommentReply[];
}

export interface SharedNoteCommentCreated {
  id: string;
  noteId: string;
  parentId: string | null;
  blockId: string | null;
  quote: string | null;
  body: string;
  authorId: string | null;
  authorName: string;
  isYou: boolean;
  resolved: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SharedNoteResolveResult {
  id: string;
  noteId: string;
  resolved: boolean;
  resolvedAt: number | null;
  resolvedBy: string | null;
}

export interface SharedNoteCommentDeleteResult {
  commentId: string;
  noteId: string;
  deleted: boolean;
  alreadyDeleted: boolean;
  deletedReplies: number;
}

/** Locally persisted read-only materialized copy of an accessible shared note. */
export interface SharedNoteCache {
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  markdown: string;
  createdAt: number;
  updatedAt: number;
  canEdit: boolean;
  canComment: boolean;
  role: SharedNoteRole;
  snapshotSeq: number;
  latestSeq: number;
  /** Highest server sequence this client has applied/acknowledged. */
  appliedSeq: number;
}

export interface PendingSharedUpdate {
  id?: number;
  noteId: string;
  workspaceId: string;
  clientId: string;
  update: Uint8Array;
  createdAt: number;
  attempts: number;
}

export interface PresenceCursor {
  anchor: number;
  head: number;
}

export interface SharedPresenceParticipant {
  clientId: string;
  userId: string;
  displayName: string;
  color: string;
  cursor: PresenceCursor | null;
}

/** Raw presence payload exchanged over the private Supabase Realtime channel. */
export interface SharedPresencePayload {
  clientId: string;
  userId: string;
  displayName: string;
  color: string;
  cursor: { anchor: string; head: string } | null;
  updatedAt: number;
}

export interface SharedNoteSessionSnapshot {
  status: SharedNoteConnectionStatus;
  title: string;
  markdown: string;
  role: SharedNoteRole;
  canEdit: boolean;
  canComment: boolean;
  peerCount: number;
  pendingCount: number;
  offline: boolean;
  deleted: boolean;
  denied: boolean;
  error: string | null;
  errorCode: string | null;
  lastSyncedAt: number | null;
  snapshotSeq: number;
  latestSeq: number;
}
