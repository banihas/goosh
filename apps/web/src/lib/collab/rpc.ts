import * as Y from 'yjs';
import { getSupabaseClient } from '../sync/gateway';
import type {
  AppendSharedUpdateResult,
  CompactSharedNoteResult,
  SharedNoteCommentCreated,
  SharedNoteCommentDeleteResult,
  SharedNoteCommentReply,
  SharedNoteCommentThread,
  SharedNoteCreated,
  SharedNoteDeleteResult,
  SharedNoteListResult,
  SharedNoteResolveResult,
  SharedNoteRole,
  SharedNoteState,
  SharedNoteSummary,
  SharedNoteTitleResult,
  SharedNoteUpdate,
} from './types';

export type SharedNoteErrorCode =
  | 'not_authenticated'
  | 'unauthorized'
  | 'not_configured'
  | 'offline'
  | 'not_member'
  | 'editor_required'
  | 'commenter_required'
  | 'forbidden'
  | 'host_inactive'
  | 'note_not_found'
  | 'comment_not_found'
  | 'workspace_not_found'
  | 'personal_workspace'
  | 'invalid_title'
  | 'invalid_markdown'
  | 'invalid_update'
  | 'invalid_client_id'
  | 'invalid_state'
  | 'invalid_through_seq'
  | 'invalid_body'
  | 'invalid_anchor'
  | 'invalid_quote'
  | 'invalid_parent'
  | 'invalid_comment'
  | 'invalid_resolved'
  | 'note_cap_reached'
  | 'compaction_required'
  | 'rate_limited'
  | 'invalid_response'
  | 'request_failed';

const KNOWN_CODES: Record<string, true> = {
  not_authenticated: true,
  unauthorized: true,
  not_configured: true,
  offline: true,
  not_member: true,
  editor_required: true,
  commenter_required: true,
  forbidden: true,
  host_inactive: true,
  note_not_found: true,
  comment_not_found: true,
  workspace_not_found: true,
  personal_workspace: true,
  invalid_title: true,
  invalid_markdown: true,
  invalid_update: true,
  invalid_client_id: true,
  invalid_state: true,
  invalid_through_seq: true,
  invalid_body: true,
  invalid_anchor: true,
  invalid_quote: true,
  invalid_parent: true,
  invalid_comment: true,
  invalid_resolved: true,
  note_cap_reached: true,
  compaction_required: true,
  rate_limited: true,
  invalid_response: true,
  request_failed: true,
};

export class SharedNotesException extends Error {
  readonly code: SharedNoteErrorCode;
  readonly status: number;

  constructor(message: string, code: SharedNoteErrorCode, status = 0) {
    super(message);
    this.name = 'SharedNotesException';
    this.code = code;
    this.status = status;
  }
}

export function sharedNoteErrorCode(raw: unknown): SharedNoteErrorCode {
  let message = '';
  if (typeof raw === 'string') {
    message = raw;
  } else if (raw && typeof raw === 'object' && 'message' in raw) {
    message = String(raw.message ?? '');
  }
  const token = message.trim().toLowerCase().split(/\s+/)[0]?.replace(/[^a-z0-9_]/g, '') ?? '';
  if (KNOWN_CODES[token]) return token as SharedNoteErrorCode;
  if (/failed to fetch|network|load failed|offline/i.test(message)) return 'offline';
  return 'request_failed';
}

export function sharedNotesErrorMessage(error: unknown): string {
  let code: SharedNoteErrorCode = 'request_failed';
  if (error instanceof SharedNotesException) {
    code = error.code;
  } else if (error && typeof error === 'object' && 'code' in error) {
    const candidate = String(error.code ?? '');
    if (KNOWN_CODES[candidate]) code = candidate as SharedNoteErrorCode;
  }
  switch (code) {
    case 'unauthorized':
    case 'not_authenticated':
      return 'Sign in under Sync & Account to open shared notes.';
    case 'not_configured':
      return 'Shared notes need an optional Supabase backend. Local notes stay free and offline.';
    case 'offline':
      return 'Can’t reach Goosh Cloud right now. Local edits stay saved on this device.';
    case 'not_member':
      return 'You’re not a member of this shared workspace.';
    case 'editor_required':
      return 'Only workspace owners and editors can change shared note content.';
    case 'commenter_required':
      return 'Viewers can read this shared note but can’t comment or edit it.';
    case 'forbidden':
      return 'You don’t have permission to do that.';
    case 'host_inactive':
      return 'This shared workspace is paused because the host’s cloud subscription isn’t active.';
    case 'note_not_found':
      return 'This shared note doesn’t exist or was deleted.';
    case 'comment_not_found':
      return 'That comment no longer exists.';
    case 'workspace_not_found':
      return 'That shared workspace doesn’t exist or was deleted.';
    case 'personal_workspace':
      return 'Personal workspaces don’t use shared notes.';
    case 'invalid_title':
      return 'Use 1–200 characters for the shared note title.';
    case 'invalid_markdown':
      return 'This shared note is too large to save.';
    case 'invalid_update':
      return 'This edit couldn’t be saved because it was empty or too large.';
    case 'invalid_client_id':
      return 'This client id is too long for shared note retries.';
    case 'invalid_state':
      return 'This shared note snapshot is empty or too large.';
    case 'invalid_body':
      return 'Comments need 1–4000 characters.';
    case 'invalid_anchor':
    case 'invalid_quote':
      return 'That comment anchor is no longer valid.';
    case 'invalid_parent':
      return 'That comment thread no longer accepts replies.';
    case 'invalid_comment':
      return 'That action only works on a comment thread.';
    case 'note_cap_reached':
      return 'This workspace has reached its 200 shared note limit.';
    case 'compaction_required':
      return 'This shared note needs to compact its edit history before more edits can sync.';
    case 'rate_limited':
      return 'Too many shared note requests. Wait a moment and try again.';
    case 'invalid_response':
    case 'request_failed':
    default:
      return 'Shared note request failed. Refresh and try again.';
  }
}

export interface SharedNotesGateway {
  listSharedNotes(workspaceId: string): Promise<SharedNoteListResult>;
  createSharedNote(input: {
    workspaceId: string;
    title: string;
    markdown: string;
    clientId?: string;
  }): Promise<SharedNoteCreated>;
  getSharedNoteState(
    noteId: string,
    afterSeq?: number,
    limit?: number,
  ): Promise<SharedNoteState>;
  appendSharedNoteUpdate(
    noteId: string,
    clientId: string,
    update: Uint8Array,
  ): Promise<AppendSharedUpdateResult>;
  compactSharedNote(
    noteId: string,
    input: {
      title: string;
      markdown: string;
      state: Uint8Array;
      throughSeq: number;
    },
  ): Promise<CompactSharedNoteResult>;
  updateSharedNoteTitle(noteId: string, title: string): Promise<SharedNoteTitleResult>;
  deleteSharedNote(noteId: string): Promise<SharedNoteDeleteResult>;
  listSharedNoteComments(noteId: string): Promise<SharedNoteCommentThread[]>;
  createSharedNoteComment(input: {
    noteId: string;
    body: string;
    blockId?: string | null;
    quote?: string | null;
    parentId?: string | null;
  }): Promise<SharedNoteCommentCreated>;
  resolveSharedNoteComment(
    commentId: string,
    resolved: boolean,
  ): Promise<SharedNoteResolveResult>;
  deleteSharedNoteComment(commentId: string): Promise<SharedNoteCommentDeleteResult>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function asDateMs(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value) return fallback;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : fallback;
}

function asNullableDateMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const ms = asDateMs(value, NaN);
  return Number.isFinite(ms) ? ms : null;
}

function asRole(value: unknown): SharedNoteRole {
  return value === 'owner' ||
    value === 'editor' ||
    value === 'commenter' ||
    value === 'viewer'
    ? value
    : 'viewer';
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('\\x') ? hex.slice(2) : hex;
  const bytes = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function toPgBytea(bytes: Uint8Array): string {
  return `\\x${bytesToHex(bytes)}`;
}

function parseUpdate(raw: unknown): SharedNoteUpdate | null {
  const record = asRecord(raw);
  if (!record) return null;
  const seq = asNumber(record.seq, -1);
  const data = asString(record.data);
  if (seq < 0 || !data) return null;
  try {
    return {
      seq,
      data: base64ToBytes(data),
      clientId: asString(record.clientId ?? record.client_id),
      authorId: asNullableString(record.authorId ?? record.author_id),
      createdAt: asDateMs(record.createdAt ?? record.created_at),
    };
  } catch {
    return null;
  }
}

function parseSummary(raw: unknown): SharedNoteSummary | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const workspaceId = asString(record.workspaceId ?? record.workspace_id);
  if (!id || !workspaceId) return null;
  return {
    id,
    workspaceId,
    title: asString(record.title, 'Shared note'),
    createdBy: asNullableString(record.createdBy ?? record.created_by),
    createdByName: asNullableString(record.createdByName ?? record.created_by_name),
    updatedBy: asNullableString(record.updatedBy ?? record.updated_by),
    updatedByName: asNullableString(record.updatedByName ?? record.updated_by_name),
    createdAt: asDateMs(record.createdAt ?? record.created_at),
    updatedAt: asDateMs(record.updatedAt ?? record.updated_at),
    role: asRole(record.role),
    canEdit: asBoolean(record.canEdit ?? record.can_edit),
    canComment: asBoolean(record.canComment ?? record.can_comment),
  };
}

function parseReply(raw: unknown): SharedNoteCommentReply | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  if (!id) return null;
  return {
    id,
    noteId: asString(record.noteId ?? record.note_id),
    parentId: asNullableString(record.parentId ?? record.parent_id),
    body: asString(record.body),
    authorId: asNullableString(record.authorId ?? record.author_id),
    authorName: asString(record.authorName ?? record.author_name, 'Member'),
    isYou: asBoolean(record.isYou ?? record.is_you),
    createdAt: asDateMs(record.createdAt ?? record.created_at),
    updatedAt: asDateMs(record.updatedAt ?? record.updated_at),
  };
}

function parseThread(raw: unknown): SharedNoteCommentThread | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  if (!id) return null;
  const replies = (Array.isArray(record.replies) ? record.replies : [])
    .map(parseReply)
    .filter((reply): reply is SharedNoteCommentReply => reply !== null);
  return {
    id,
    noteId: asString(record.noteId ?? record.note_id),
    blockId: asNullableString(record.blockId ?? record.block_id),
    quote: asNullableString(record.quote),
    body: asString(record.body),
    authorId: asNullableString(record.authorId ?? record.author_id),
    authorName: asString(record.authorName ?? record.author_name, 'Member'),
    isYou: asBoolean(record.isYou ?? record.is_you),
    resolved: asBoolean(record.resolved),
    resolvedAt: asNullableDateMs(record.resolvedAt ?? record.resolved_at),
    resolvedBy: asNullableString(record.resolvedBy ?? record.resolved_by),
    resolvedByName: asNullableString(record.resolvedByName ?? record.resolved_by_name),
    createdAt: asDateMs(record.createdAt ?? record.created_at),
    updatedAt: asDateMs(record.updatedAt ?? record.updated_at),
    replies,
  };
}

function parseState(raw: unknown): SharedNoteState {
  const record = asRecord(raw);
  if (!record) throw invalidResponse();
  const id = asString(record.id);
  const workspaceId = asString(record.workspaceId ?? record.workspace_id);
  if (!id || !workspaceId) throw invalidResponse();
  const snapshotRaw = asNullableString(record.snapshot);
  let snapshot: Uint8Array | null = null;
  if (snapshotRaw) {
    try {
      snapshot = base64ToBytes(snapshotRaw);
    } catch {
      throw invalidResponse();
    }
  }
  const updates = (Array.isArray(record.updates) ? record.updates : [])
    .map(parseUpdate)
    .filter((update): update is SharedNoteUpdate => update !== null);
  return {
    id,
    workspaceId,
    title: asString(record.title, 'Shared note'),
    markdown: asString(record.markdown),
    snapshot,
    snapshotSeq: Math.max(0, asNumber(record.snapshotSeq ?? record.snapshot_seq)),
    latestSeq: Math.max(0, asNumber(record.latestSeq ?? record.latest_seq)),
    updates,
    hasMore: asBoolean(record.hasMore ?? record.has_more),
    createdBy: asNullableString(record.createdBy ?? record.created_by),
    updatedBy: asNullableString(record.updatedBy ?? record.updated_by),
    createdAt: asDateMs(record.createdAt ?? record.created_at),
    updatedAt: asDateMs(record.updatedAt ?? record.updated_at),
    role: asRole(record.role),
    canEdit: asBoolean(record.canEdit ?? record.can_edit),
    canComment: asBoolean(record.canComment ?? record.can_comment),
  };
}

function invalidResponse(): SharedNotesException {
  return new SharedNotesException(
    sharedNotesErrorMessage(new SharedNotesException('', 'invalid_response')),
    'invalid_response',
    502,
  );
}

export class SupabaseSharedNotesGateway implements SharedNotesGateway {
  private async client() {
    const client = getSupabaseClient();
    if (!client) {
      throw new SharedNotesException(
        sharedNotesErrorMessage(new SharedNotesException('', 'not_configured')),
        'not_configured',
      );
    }
    return client;
  }

  private async actorId(): Promise<string> {
    const client = await this.client();
    try {
      const { data } = await client.auth.getSession();
      const id = data.session?.user?.id;
      if (!id) {
        throw new SharedNotesException(
          sharedNotesErrorMessage(new SharedNotesException('', 'unauthorized')),
          'unauthorized',
          401,
        );
      }
      return id;
    } catch (error) {
      if (error instanceof SharedNotesException) throw error;
      throw new SharedNotesException(
        sharedNotesErrorMessage(new SharedNotesException('', 'offline')),
        'offline',
      );
    }
  }

  private async rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const client = await this.client();
    let result: { data: unknown; error: unknown };
    try {
      result = await client.rpc(name, args);
    } catch (error) {
      throw new SharedNotesException(
        sharedNotesErrorMessage(error),
        sharedNoteErrorCode(error),
      );
    }
    if (result.error) {
      const code = sharedNoteErrorCode(result.error);
      let postgrestCode = '';
      if (result.error && typeof result.error === 'object' && 'code' in result.error) {
        postgrestCode = String(result.error.code ?? '');
      }
      throw new SharedNotesException(
        sharedNotesErrorMessage(new SharedNotesException('', code)),
        code,
        postgrestCode === 'PGRST301' ? 401 : 0,
      );
    }
    if (result.data === null || result.data === undefined) throw invalidResponse();
    return result.data;
  }

  async listSharedNotes(workspaceId: string): Promise<SharedNoteListResult> {
    const actor = await this.actorId();
    const data = asRecord(
      await this.rpc('list_shared_notes', {
        p_workspace_id: workspaceId,
        p_actor_id: actor,
      }),
    );
    if (!data) throw invalidResponse();
    const notes = (Array.isArray(data.notes) ? data.notes : [])
      .map(parseSummary)
      .filter((note): note is SharedNoteSummary => note !== null);
    return {
      workspaceId: asString(data.workspaceId ?? data.workspace_id, workspaceId),
      role: asRole(data.role),
      canEdit: asBoolean(data.canEdit ?? data.can_edit),
      canComment: asBoolean(data.canComment ?? data.can_comment),
      notes,
    };
  }

  async createSharedNote(input: {
    workspaceId: string;
    title: string;
    markdown: string;
    clientId?: string;
  }): Promise<SharedNoteCreated> {
    const actor = await this.actorId();
    const doc = new Y.Doc();
    const text = doc.getText('markdown');
    if (input.markdown) {
      doc.transact(() => text.insert(0, input.markdown));
    }
    const update = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    const data = asRecord(
      await this.rpc('create_shared_note', {
        p_workspace_id: input.workspaceId,
        p_actor_id: actor,
        p_title: input.title,
        p_initial_update: toPgBytea(update),
        p_initial_markdown: input.markdown,
        p_client_id: input.clientId ?? null,
      }),
    );
    if (!data) throw invalidResponse();
    const id = asString(data.id);
    if (!id) throw invalidResponse();
    return {
      id,
      workspaceId: asString(data.workspaceId ?? data.workspace_id, input.workspaceId),
      title: asString(data.title, input.title),
      markdown: asString(data.markdown, input.markdown),
      snapshotSeq: asNumber(data.snapshotSeq ?? data.snapshot_seq),
      latestSeq: asNumber(data.latestSeq ?? data.latest_seq),
      seq: asNumber(data.seq),
      role: asRole(data.role),
      canEdit: asBoolean(data.canEdit ?? data.can_edit),
      canComment: asBoolean(data.canComment ?? data.can_comment),
      createdAt: asDateMs(data.createdAt ?? data.created_at),
      updatedAt: asDateMs(data.updatedAt ?? data.updated_at),
    };
  }

  async getSharedNoteState(
    noteId: string,
    afterSeq = 0,
    limit = 300,
  ): Promise<SharedNoteState> {
    const actor = await this.actorId();
    const data = await this.rpc('get_shared_note_state', {
      p_note_id: noteId,
      p_actor_id: actor,
      p_after_seq: afterSeq,
      p_limit: limit,
    });
    return parseState(data);
  }

  async appendSharedNoteUpdate(
    noteId: string,
    clientId: string,
    update: Uint8Array,
  ): Promise<AppendSharedUpdateResult> {
    const actor = await this.actorId();
    const data = asRecord(
      await this.rpc('append_shared_note_update', {
        p_note_id: noteId,
        p_actor_id: actor,
        p_client_id: clientId,
        p_update: toPgBytea(update),
      }),
    );
    if (!data) throw invalidResponse();
    return {
      seq: asNumber(data.seq),
      duplicate: asBoolean(data.duplicate),
      latestSeq: asNumber(data.latestSeq ?? data.latest_seq, asNumber(data.seq)),
    };
  }

  async compactSharedNote(
    noteId: string,
    input: {
      title: string;
      markdown: string;
      state: Uint8Array;
      throughSeq: number;
    },
  ): Promise<CompactSharedNoteResult> {
    const actor = await this.actorId();
    const data = asRecord(
      await this.rpc('compact_shared_note', {
        p_note_id: noteId,
        p_actor_id: actor,
        p_title: input.title,
        p_markdown: input.markdown,
        p_state: toPgBytea(input.state),
        p_through_seq: input.throughSeq,
      }),
    );
    if (!data) throw invalidResponse();
    return {
      ok: asBoolean(data.ok),
      conflict: asBoolean(data.conflict) || data.error === 'conflict',
      latestSeq:
        data.latestSeq !== undefined || data.latest_seq !== undefined
          ? asNumber(data.latestSeq ?? data.latest_seq)
          : null,
      snapshotSeq:
        data.snapshotSeq !== undefined || data.snapshot_seq !== undefined
          ? asNumber(data.snapshotSeq ?? data.snapshot_seq)
          : null,
      markdown: typeof data.markdown === 'string' ? data.markdown : null,
      title: typeof data.title === 'string' ? data.title : null,
      updatedAt:
        data.updatedAt !== undefined || data.updated_at !== undefined
          ? asDateMs(data.updatedAt ?? data.updated_at)
          : null,
    };
  }

  async updateSharedNoteTitle(
    noteId: string,
    title: string,
  ): Promise<SharedNoteTitleResult> {
    const actor = await this.actorId();
    const data = asRecord(
      await this.rpc('update_shared_note_title', {
        p_note_id: noteId,
        p_actor_id: actor,
        p_title: title,
      }),
    );
    if (!data) throw invalidResponse();
    return {
      id: asString(data.id, noteId),
      workspaceId: asString(data.workspaceId ?? data.workspace_id),
      title: asString(data.title, title),
      updatedAt: asDateMs(data.updatedAt ?? data.updated_at),
      updatedBy: asNullableString(data.updatedBy ?? data.updated_by),
    };
  }

  async deleteSharedNote(noteId: string): Promise<SharedNoteDeleteResult> {
    const actor = await this.actorId();
    const data = asRecord(
      await this.rpc('delete_shared_note', {
        p_note_id: noteId,
        p_actor_id: actor,
      }),
    );
    if (!data) throw invalidResponse();
    return {
      noteId: asString(data.noteId ?? data.note_id, noteId),
      workspaceId: asString(data.workspaceId ?? data.workspace_id),
      deleted: asBoolean(data.deleted),
      alreadyDeleted: asBoolean(data.alreadyDeleted ?? data.already_deleted),
    };
  }

  async listSharedNoteComments(noteId: string): Promise<SharedNoteCommentThread[]> {
    const actor = await this.actorId();
    const data = asRecord(
      await this.rpc('list_shared_note_comments', {
        p_note_id: noteId,
        p_actor_id: actor,
      }),
    );
    if (!data) throw invalidResponse();
    return (Array.isArray(data.threads) ? data.threads : [])
      .map(parseThread)
      .filter((thread): thread is SharedNoteCommentThread => thread !== null);
  }

  async createSharedNoteComment(input: {
    noteId: string;
    body: string;
    blockId?: string | null;
    quote?: string | null;
    parentId?: string | null;
  }): Promise<SharedNoteCommentCreated> {
    const actor = await this.actorId();
    const data = asRecord(
      await this.rpc('create_shared_note_comment', {
        p_note_id: input.noteId,
        p_actor_id: actor,
        p_body: input.body,
        p_block_id: input.blockId ?? null,
        p_quote: input.quote ?? null,
        p_parent_id: input.parentId ?? null,
      }),
    );
    if (!data) throw invalidResponse();
    const id = asString(data.id);
    if (!id) throw invalidResponse();
    return {
      id,
      noteId: asString(data.noteId ?? data.note_id, input.noteId),
      parentId: asNullableString(data.parentId ?? data.parent_id),
      blockId: asNullableString(data.blockId ?? data.block_id),
      quote: asNullableString(data.quote),
      body: asString(data.body),
      authorId: asNullableString(data.authorId ?? data.author_id),
      authorName: asString(data.authorName ?? data.author_name, 'Member'),
      isYou: asBoolean(data.isYou ?? data.is_you),
      resolved: asBoolean(data.resolved),
      createdAt: asDateMs(data.createdAt ?? data.created_at),
      updatedAt: asDateMs(data.updatedAt ?? data.updated_at),
    };
  }

  async resolveSharedNoteComment(
    commentId: string,
    resolved: boolean,
  ): Promise<SharedNoteResolveResult> {
    const actor = await this.actorId();
    const data = asRecord(
      await this.rpc('resolve_shared_note_comment', {
        p_comment_id: commentId,
        p_actor_id: actor,
        p_resolved: resolved,
      }),
    );
    if (!data) throw invalidResponse();
    return {
      id: asString(data.id, commentId),
      noteId: asString(data.noteId ?? data.note_id),
      resolved: asBoolean(data.resolved),
      resolvedAt: asNullableDateMs(data.resolvedAt ?? data.resolved_at),
      resolvedBy: asNullableString(data.resolvedBy ?? data.resolved_by),
    };
  }

  async deleteSharedNoteComment(
    commentId: string,
  ): Promise<SharedNoteCommentDeleteResult> {
    const actor = await this.actorId();
    const data = asRecord(
      await this.rpc('delete_shared_note_comment', {
        p_comment_id: commentId,
        p_actor_id: actor,
      }),
    );
    if (!data) throw invalidResponse();
    return {
      commentId: asString(data.commentId ?? data.comment_id, commentId),
      noteId: asString(data.noteId ?? data.note_id),
      deleted: asBoolean(data.deleted),
      alreadyDeleted: asBoolean(data.alreadyDeleted ?? data.already_deleted),
      deletedReplies: asNumber(data.deletedReplies ?? data.deleted_replies),
    };
  }
}

/** Current signed-in user id + display name for presence/actor fallback. */
export async function getSharedActorProfile(): Promise<{
  userId: string;
  displayName: string;
} | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data } = await client.auth.getSession();
    const user = data.session?.user;
    if (!user?.id) return null;
    const metadata = user.user_metadata ?? {};
    const rawName =
      typeof metadata.full_name === 'string'
        ? metadata.full_name
        : typeof metadata.name === 'string'
          ? metadata.name
          : typeof metadata.display_name === 'string'
            ? metadata.display_name
            : '';
    const emailLocal = (user.email ?? '').split('@')[0] ?? '';
    const displayName =
      (rawName || emailLocal || 'Member').trim().slice(0, 60) || 'Member';
    return { userId: user.id, displayName };
  } catch {
    return null;
  }
}

let sharedNotesGateway: SharedNotesGateway | null = null;

export function getSharedNotesGateway(): SharedNotesGateway {
  if (!sharedNotesGateway) sharedNotesGateway = new SupabaseSharedNotesGateway();
  return sharedNotesGateway;
}

export function setSharedNotesGatewayForTests(gateway: SharedNotesGateway | null): void {
  sharedNotesGateway = gateway;
}

export function resetSharedNotesGatewayForTests(): void {
  sharedNotesGateway = null;
}
