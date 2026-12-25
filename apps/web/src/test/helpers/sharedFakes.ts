import * as Y from 'yjs';
import {
  bytesToBase64,
  SharedNotesException,
  type SharedNotesGateway,
  type SharedNoteErrorCode,
} from '../../lib/collab/rpc';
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
} from '../../lib/collab/types';
import type {
  SharedRealtimeChannel,
  SharedRealtimeHandlers,
  SharedRealtimeProvider,
} from '../../lib/collab/realtime';
import type { SharedPresencePayload } from '../../lib/collab/types';

function encodeStateFromMarkdown(markdown: string): Uint8Array {
  const doc = new Y.Doc();
  const text = doc.getText('markdown');
  if (markdown) doc.transact(() => text.insert(0, markdown));
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}

function error(code: SharedNoteErrorCode): SharedNotesException {
  return new SharedNotesException(code, code);
}

interface FakeUpdate {
  seq: number;
  data: Uint8Array;
  clientId: string;
  authorId: string | null;
  createdAt: number;
}

interface FakeNote {
  id: string;
  workspaceId: string;
  title: string;
  markdown: string;
  snapshot: Uint8Array | null;
  snapshotSeq: number;
  latestSeq: number;
  updates: FakeUpdate[];
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: number;
  updatedAt: number;
  deleted: boolean;
  maxPendingUpdates: number;
  conflictOnceUpdate: Uint8Array | null;
}

interface FakeComment {
  id: string;
  noteId: string;
  workspaceId: string;
  parentId: string | null;
  blockId: string | null;
  quote: string | null;
  body: string;
  authorId: string;
  createdAt: number;
  updatedAt: number;
  resolvedAt: number | null;
  resolvedBy: string | null;
  deletedAt: number | null;
}

let globalNoteCounter = 1;
let globalCommentCounter = 1;

export class FakeSharedServer {
  readonly workspaces = new Map<string, { hostActive: boolean }>();
  readonly members = new Map<string, SharedNoteRole>();
  readonly profiles = new Map<string, string>();
  readonly notes = new Map<string, FakeNote>();
  readonly comments = new Map<string, FakeComment>();

  addWorkspace(workspaceId: string, roles: Record<string, SharedNoteRole>, hostActive = true): void {
    this.workspaces.set(workspaceId, { hostActive });
    for (const [userId, role] of Object.entries(roles)) {
      this.members.set(`${workspaceId}:${userId}`, role);
      if (!this.profiles.has(userId)) this.profiles.set(userId, `User ${userId}`);
    }
  }

  setRole(workspaceId: string, userId: string, role: SharedNoteRole | null): void {
    const key = `${workspaceId}:${userId}`;
    if (role) this.members.set(key, role);
    else this.members.delete(key);
  }

  setHostActive(workspaceId: string, active: boolean): void {
    const workspace = this.workspaces.get(workspaceId);
    if (workspace) workspace.hostActive = active;
  }

  private roleFor(workspaceId: string, actorId: string): SharedNoteRole | null {
    return this.members.get(`${workspaceId}:${actorId}`) ?? null;
  }

  private requireMember(workspaceId: string, actorId: string): SharedNoteRole {
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) throw error('workspace_not_found');
    const role = this.roleFor(workspaceId, actorId);
    if (!role) throw error('not_member');
    if (!workspace.hostActive) throw error('host_inactive');
    return role;
  }

  private requireEditor(note: FakeNote, actorId: string): SharedNoteRole {
    const role = this.requireMember(note.workspaceId, actorId);
    if (role !== 'owner' && role !== 'editor') throw error('editor_required');
    return role;
  }

  private requireCommenter(note: FakeNote, actorId: string): SharedNoteRole {
    const role = this.requireMember(note.workspaceId, actorId);
    if (role !== 'owner' && role !== 'editor' && role !== 'commenter') {
      throw error('commenter_required');
    }
    return role;
  }

  private requireLiveNote(noteId: string): FakeNote {
    const note = this.notes.get(noteId);
    if (!note || note.deleted) throw error('note_not_found');
    return note;
  }

  seedNote(input: {
    id?: string;
    workspaceId: string;
    title: string;
    markdown: string;
    createdBy: string;
    maxPendingUpdates?: number;
  }): FakeNote {
    const id = input.id ?? `note-${globalNoteCounter++}`;
    const now = Date.now();
    const note: FakeNote = {
      id,
      workspaceId: input.workspaceId,
      title: input.title,
      markdown: input.markdown,
      snapshot: null,
      snapshotSeq: 0,
      latestSeq: 1,
      updates: [
        {
          seq: 1,
          data: encodeStateFromMarkdown(input.markdown),
          clientId: 'seed',
          authorId: input.createdBy,
          createdAt: now,
        },
      ],
      createdBy: input.createdBy,
      updatedBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
      deleted: false,
      maxPendingUpdates: input.maxPendingUpdates ?? 500,
      conflictOnceUpdate: null,
    };
    this.notes.set(id, note);
    return note;
  }

  markdownOf(noteId: string): string {
    const note = this.notes.get(noteId);
    if (!note) return '';
    const doc = new Y.Doc();
    if (note.snapshot) Y.applyUpdate(doc, note.snapshot);
    for (const update of [...note.updates].sort((a, b) => a.seq - b.seq)) {
      Y.applyUpdate(doc, update.data);
    }
    const text = doc.getText('markdown').toString();
    doc.destroy();
    return text;
  }

  externalUpdateFromText(noteId: string, nextMarkdown: string): Uint8Array {
    const note = this.requireLiveNote(noteId);
    const doc = new Y.Doc();
    if (note.snapshot) Y.applyUpdate(doc, note.snapshot);
    for (const update of [...note.updates].sort((a, b) => a.seq - b.seq)) {
      Y.applyUpdate(doc, update.data);
    }
    const before = Y.encodeStateVector(doc);
    const text = doc.getText('markdown');
    const current = text.toString();
    let prefix = 0;
    while (prefix < current.length && prefix < nextMarkdown.length && current[prefix] === nextMarkdown[prefix]) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < current.length - prefix &&
      suffix < nextMarkdown.length - prefix &&
      current[current.length - 1 - suffix] === nextMarkdown[nextMarkdown.length - 1 - suffix]
    ) {
      suffix += 1;
    }
    const deleteCount = current.length - prefix - suffix;
    const insertText = nextMarkdown.slice(prefix, nextMarkdown.length - suffix);
    doc.transact(() => {
      if (deleteCount > 0) text.delete(prefix, deleteCount);
      if (insertText) text.insert(prefix, insertText);
    });
    const update = Y.encodeStateAsUpdate(doc, before);
    doc.destroy();
    return update;
  }

  externalAppend(noteId: string, update: Uint8Array, clientId = 'external', authorId = 'external'): number {
    const note = this.requireLiveNote(noteId);
    const seq = Math.max(note.snapshotSeq, note.latestSeq) + 1;
    const now = Date.now();
    note.updates.push({ seq, data: update, clientId, authorId, createdAt: now });
    note.latestSeq = seq;
    note.updatedAt = now;
    return seq;
  }

  setConflictOnce(noteId: string, update: Uint8Array): void {
    const note = this.requireLiveNote(noteId);
    note.conflictOnceUpdate = update;
  }

  listNotes(actorId: string, workspaceId: string): SharedNoteListResult {
    const role = this.requireMember(workspaceId, actorId);
    const notes: SharedNoteSummary[] = [...this.notes.values()]
      .filter((note) => note.workspaceId === workspaceId && !note.deleted)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((note) => ({
        id: note.id,
        workspaceId: note.workspaceId,
        title: note.title,
        createdBy: note.createdBy,
        createdByName: note.createdBy ? this.profiles.get(note.createdBy) ?? 'Member' : null,
        updatedBy: note.updatedBy,
        updatedByName: note.updatedBy ? this.profiles.get(note.updatedBy) ?? 'Member' : null,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
        role,
        canEdit: role === 'owner' || role === 'editor',
        canComment: role !== 'viewer',
      }));
    return {
      workspaceId,
      role,
      canEdit: role === 'owner' || role === 'editor',
      canComment: role !== 'viewer',
      notes,
    };
  }

  createNote(
    actorId: string,
    input: { workspaceId: string; title: string; markdown: string; clientId?: string },
  ): SharedNoteCreated {
    const role = this.requireMember(input.workspaceId, actorId);
    if (role !== 'owner' && role !== 'editor') throw error('editor_required');
    const title = input.title.trim();
    if (!title || title.length > 200) throw error('invalid_title');
    const id = `note-${globalNoteCounter++}`;
    const now = Date.now();
    const data = encodeStateFromMarkdown(input.markdown);
    const note: FakeNote = {
      id,
      workspaceId: input.workspaceId,
      title,
      markdown: input.markdown,
      snapshot: null,
      snapshotSeq: 0,
      latestSeq: 1,
      updates: [
        {
          seq: 1,
          data,
          clientId: input.clientId ?? 'create',
          authorId: actorId,
          createdAt: now,
        },
      ],
      createdBy: actorId,
      updatedBy: actorId,
      createdAt: now,
      updatedAt: now,
      deleted: false,
      maxPendingUpdates: 500,
      conflictOnceUpdate: null,
    };
    this.notes.set(id, note);
    return {
      id,
      workspaceId: input.workspaceId,
      title,
      markdown: input.markdown,
      snapshotSeq: 0,
      latestSeq: 1,
      seq: 1,
      role,
      canEdit: true,
      canComment: true,
      createdAt: now,
      updatedAt: now,
    };
  }

  getState(actorId: string, noteId: string, afterSeq = 0, limit = 300): SharedNoteState {
    const note = this.requireLiveNote(noteId);
    const role = this.requireMember(note.workspaceId, actorId);
    const latest = Math.max(
      note.snapshotSeq,
      note.latestSeq,
      ...note.updates.map((update) => update.seq),
    );
    const minSeq = Math.max(afterSeq, note.snapshotSeq);
    const filtered = [...note.updates]
      .filter((update) => update.seq > minSeq)
      .sort((a, b) => a.seq - b.seq);
    const page = filtered.slice(0, limit);
    const updates: SharedNoteUpdate[] = page.map((update) => ({
      seq: update.seq,
      data: update.data,
      clientId: update.clientId,
      authorId: update.authorId,
      createdAt: update.createdAt,
    }));
    return {
      id: note.id,
      workspaceId: note.workspaceId,
      title: note.title,
      markdown: note.markdown,
      snapshot: note.snapshot && afterSeq < note.snapshotSeq ? note.snapshot : null,
      snapshotSeq: note.snapshotSeq,
      latestSeq: latest,
      updates,
      hasMore: filtered.length > limit,
      createdBy: note.createdBy,
      updatedBy: note.updatedBy,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      role,
      canEdit: role === 'owner' || role === 'editor',
      canComment: role !== 'viewer',
    };
  }

  append(
    actorId: string,
    noteId: string,
    clientId: string,
    update: Uint8Array,
  ): AppendSharedUpdateResult {
    const note = this.requireLiveNote(noteId);
    this.requireEditor(note, actorId);
    if (!clientId || clientId.length > 80) throw error('invalid_client_id');
    if (!update || update.length < 1 || update.length > 262144) throw error('invalid_update');
    const encoded = bytesToBase64(update);
    const existing = note.updates.find(
      (item) => item.clientId === clientId && bytesToBase64(item.data) === encoded,
    );
    const latest = Math.max(note.snapshotSeq, note.latestSeq);
    if (existing) {
      return { seq: existing.seq, duplicate: true, latestSeq: latest };
    }
    if (note.updates.length >= note.maxPendingUpdates) {
      throw error('compaction_required');
    }
    const seq = latest + 1;
    const now = Date.now();
    note.updates.push({ seq, data: update, clientId, authorId: actorId, createdAt: now });
    note.latestSeq = seq;
    note.updatedBy = actorId;
    note.updatedAt = now;
    return { seq, duplicate: false, latestSeq: seq };
  }

  compact(
    actorId: string,
    noteId: string,
    input: { title: string; markdown: string; state: Uint8Array; throughSeq: number },
  ): CompactSharedNoteResult {
    const note = this.requireLiveNote(noteId);
    this.requireEditor(note, actorId);
    const latest = Math.max(note.snapshotSeq, note.latestSeq);
    if (note.conflictOnceUpdate) {
      const conflictUpdate = note.conflictOnceUpdate;
      note.conflictOnceUpdate = null;
      this.externalAppend(noteId, conflictUpdate, 'conflict-writer', 'other-user');
      return {
        ok: false,
        conflict: true,
        latestSeq: Math.max(note.snapshotSeq, note.latestSeq),
        snapshotSeq: note.snapshotSeq,
        markdown: null,
        title: null,
        updatedAt: null,
      };
    }
    if (input.throughSeq !== latest) {
      return {
        ok: false,
        conflict: true,
        latestSeq: latest,
        snapshotSeq: note.snapshotSeq,
        markdown: null,
        title: null,
        updatedAt: null,
      };
    }
    if (!input.state || input.state.length < 1) throw error('invalid_state');
    const now = Date.now();
    note.snapshot = input.state;
    note.snapshotSeq = input.throughSeq;
    note.markdown = input.markdown;
    if (input.title.trim()) note.title = input.title.trim();
    note.updates = note.updates.filter((update) => update.seq > input.throughSeq);
    note.updatedBy = actorId;
    note.updatedAt = now;
    return {
      ok: true,
      conflict: false,
      latestSeq: Math.max(note.snapshotSeq, note.latestSeq),
      snapshotSeq: note.snapshotSeq,
      markdown: note.markdown,
      title: note.title,
      updatedAt: now,
    };
  }

  updateTitle(actorId: string, noteId: string, title: string): SharedNoteTitleResult {
    const note = this.requireLiveNote(noteId);
    this.requireEditor(note, actorId);
    const clean = title.trim();
    if (!clean || clean.length > 200) throw error('invalid_title');
    note.title = clean;
    note.updatedBy = actorId;
    note.updatedAt = Date.now();
    return {
      id: note.id,
      workspaceId: note.workspaceId,
      title: note.title,
      updatedAt: note.updatedAt,
      updatedBy: actorId,
    };
  }

  deleteNote(actorId: string, noteId: string): SharedNoteDeleteResult {
    const note = this.notes.get(noteId);
    if (!note) throw error('note_not_found');
    this.requireEditor(note, actorId);
    const already = note.deleted;
    note.deleted = true;
    note.updatedAt = Date.now();
    return {
      noteId,
      workspaceId: note.workspaceId,
      deleted: true,
      alreadyDeleted: already,
    };
  }

  listComments(actorId: string, noteId: string): SharedNoteCommentThread[] {
    const note = this.requireLiveNote(noteId);
    this.requireMember(note.workspaceId, actorId);
    const live = [...this.comments.values()].filter(
      (comment) => comment.noteId === noteId && !comment.deletedAt,
    );
    const roots = live
      .filter((comment) => comment.parentId === null)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    const nameFor = (id: string | null) =>
      id ? `${this.profiles.get(id) ?? 'Member'}` : null;
    return roots.map((root) => ({
      id: root.id,
      noteId: root.noteId,
      blockId: root.blockId,
      quote: root.quote,
      body: root.body,
      authorId: root.authorId,
      authorName: nameFor(root.authorId) ?? 'Member',
      isYou: root.authorId === actorId,
      resolved: root.resolvedAt !== null,
      resolvedAt: root.resolvedAt,
      resolvedBy: root.resolvedBy,
      resolvedByName: nameFor(root.resolvedBy),
      createdAt: root.createdAt,
      updatedAt: root.updatedAt,
      replies: live
        .filter((comment) => comment.parentId === root.id)
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
        .map<SharedNoteCommentReply>((reply) => ({
          id: reply.id,
          noteId: reply.noteId,
          parentId: reply.parentId,
          body: reply.body,
          authorId: reply.authorId,
          authorName: nameFor(reply.authorId) ?? 'Member',
          isYou: reply.authorId === actorId,
          createdAt: reply.createdAt,
          updatedAt: reply.updatedAt,
        })),
    }));
  }

  createComment(
    actorId: string,
    input: {
      noteId: string;
      body: string;
      blockId?: string | null;
      quote?: string | null;
      parentId?: string | null;
    },
  ): SharedNoteCommentCreated {
    const note = this.requireLiveNote(input.noteId);
    this.requireCommenter(note, actorId);
    const body = input.body.trim();
    if (!body || body.length > 4000) throw error('invalid_body');
    let blockId = input.blockId ?? null;
    let quote = input.quote ?? null;
    if (input.parentId) {
      const parent = this.comments.get(input.parentId);
      if (!parent || parent.noteId !== input.noteId || parent.parentId !== null || parent.deletedAt) {
        throw error('invalid_parent');
      }
      blockId = parent.blockId;
      quote = parent.quote;
    }
    const now = Date.now();
    const comment: FakeComment = {
      id: `comment-${globalCommentCounter++}`,
      noteId: input.noteId,
      workspaceId: note.workspaceId,
      parentId: input.parentId ?? null,
      blockId,
      quote,
      body,
      authorId: actorId,
      createdAt: now,
      updatedAt: now,
      resolvedAt: null,
      resolvedBy: null,
      deletedAt: null,
    };
    this.comments.set(comment.id, comment);
    return {
      id: comment.id,
      noteId: comment.noteId,
      parentId: comment.parentId,
      blockId: comment.blockId,
      quote: comment.quote,
      body: comment.body,
      authorId: comment.authorId,
      authorName: this.profiles.get(actorId) ?? 'Member',
      isYou: true,
      resolved: false,
      createdAt: now,
      updatedAt: now,
    };
  }

  resolveComment(actorId: string, commentId: string, resolved: boolean): SharedNoteResolveResult {
    const comment = this.comments.get(commentId);
    if (!comment || comment.deletedAt) throw error('comment_not_found');
    const note = this.requireLiveNote(comment.noteId);
    this.requireCommenter(note, actorId);
    if (comment.parentId) throw error('invalid_comment');
    comment.resolvedAt = resolved ? Date.now() : null;
    comment.resolvedBy = resolved ? actorId : null;
    return {
      id: comment.id,
      noteId: comment.noteId,
      resolved,
      resolvedAt: comment.resolvedAt,
      resolvedBy: comment.resolvedBy,
    };
  }

  deleteComment(actorId: string, commentId: string): SharedNoteCommentDeleteResult {
    const comment = this.comments.get(commentId);
    if (!comment) throw error('comment_not_found');
    const note = this.requireLiveNote(comment.noteId);
    const role = this.requireMember(note.workspaceId, actorId);
    if (comment.authorId !== actorId && role !== 'owner' && role !== 'editor') {
      throw error('forbidden');
    }
    const already = comment.deletedAt !== null;
    let deletedReplies = 0;
    if (!already) {
      comment.deletedAt = Date.now();
      comment.body = '';
      if (!comment.parentId) {
        for (const child of this.comments.values()) {
          if (child.parentId === comment.id && !child.deletedAt) {
            child.deletedAt = Date.now();
            child.body = '';
            deletedReplies += 1;
          }
        }
      }
    }
    return {
      commentId,
      noteId: comment.noteId,
      deleted: true,
      alreadyDeleted: already,
      deletedReplies,
    };
  }

  gatewayFor(actorId: string): FakeUserGateway {
    return new FakeUserGateway(this, actorId);
  }
}

export class FakeUserGateway implements SharedNotesGateway {
  offline = false;
  dropNextAppendResponse = false;
  readonly calls: Array<{ method: string; args: unknown[] }> = [];
  private readonly server: FakeSharedServer;
  private readonly actorId: string;

  constructor(server: FakeSharedServer, actorId: string) {
    this.server = server;
    this.actorId = actorId;
  }

  private guard(): void {
    if (this.offline) throw error('offline');
  }

  private record(method: string, args: unknown[]): void {
    this.calls.push({ method, args });
  }

  async listSharedNotes(workspaceId: string): Promise<SharedNoteListResult> {
    this.guard();
    this.record('listSharedNotes', [workspaceId]);
    return this.server.listNotes(this.actorId, workspaceId);
  }

  async createSharedNote(input: {
    workspaceId: string;
    title: string;
    markdown: string;
    clientId?: string;
  }): Promise<SharedNoteCreated> {
    this.guard();
    this.record('createSharedNote', [input]);
    return this.server.createNote(this.actorId, input);
  }

  async getSharedNoteState(
    noteId: string,
    afterSeq = 0,
    limit = 300,
  ): Promise<SharedNoteState> {
    this.guard();
    this.record('getSharedNoteState', [noteId, afterSeq, limit]);
    return this.server.getState(this.actorId, noteId, afterSeq, limit);
  }

  async appendSharedNoteUpdate(
    noteId: string,
    clientId: string,
    update: Uint8Array,
  ): Promise<AppendSharedUpdateResult> {
    this.guard();
    this.record('appendSharedNoteUpdate', [noteId, clientId, update.length]);
    const result = this.server.append(this.actorId, noteId, clientId, update);
    if (this.dropNextAppendResponse) {
      this.dropNextAppendResponse = false;
      throw error('offline');
    }
    return result;
  }

  async compactSharedNote(
    noteId: string,
    input: { title: string; markdown: string; state: Uint8Array; throughSeq: number },
  ): Promise<CompactSharedNoteResult> {
    this.guard();
    this.record('compactSharedNote', [noteId, input.throughSeq]);
    return this.server.compact(this.actorId, noteId, input);
  }

  async updateSharedNoteTitle(noteId: string, title: string): Promise<SharedNoteTitleResult> {
    this.guard();
    this.record('updateSharedNoteTitle', [noteId, title]);
    return this.server.updateTitle(this.actorId, noteId, title);
  }

  async deleteSharedNote(noteId: string): Promise<SharedNoteDeleteResult> {
    this.guard();
    this.record('deleteSharedNote', [noteId]);
    return this.server.deleteNote(this.actorId, noteId);
  }

  async listSharedNoteComments(noteId: string): Promise<SharedNoteCommentThread[]> {
    this.guard();
    this.record('listSharedNoteComments', [noteId]);
    return this.server.listComments(this.actorId, noteId);
  }

  async createSharedNoteComment(input: {
    noteId: string;
    body: string;
    blockId?: string | null;
    quote?: string | null;
    parentId?: string | null;
  }): Promise<SharedNoteCommentCreated> {
    this.guard();
    this.record('createSharedNoteComment', [input]);
    return this.server.createComment(this.actorId, input);
  }

  async resolveSharedNoteComment(
    commentId: string,
    resolved: boolean,
  ): Promise<SharedNoteResolveResult> {
    this.guard();
    this.record('resolveSharedNoteComment', [commentId, resolved]);
    return this.server.resolveComment(this.actorId, commentId, resolved);
  }

  async deleteSharedNoteComment(commentId: string): Promise<SharedNoteCommentDeleteResult> {
    this.guard();
    this.record('deleteSharedNoteComment', [commentId]);
    return this.server.deleteComment(this.actorId, commentId);
  }
}

export class FakeRealtimeChannel implements SharedRealtimeChannel {
  readonly topic: string;
  readonly handlers: SharedRealtimeHandlers;
  readonly bus: FakeRealtimeBus;
  subscribed = false;
  unsubscribed = false;
  presence: SharedPresencePayload | null = null;
  trackCalls: SharedPresencePayload[] = [];
  untrackCalls = 0;
  broadcastLog: Array<{ event: string; payload: Record<string, unknown> }> = [];

  constructor(topic: string, handlers: SharedRealtimeHandlers, bus: FakeRealtimeBus) {
    this.topic = topic;
    this.handlers = handlers;
    this.bus = bus;
  }

  subscribe(): void {
    queueMicrotask(() => {
      if (this.unsubscribed) return;
      this.subscribed = true;
      this.handlers.onStatus('subscribed');
    });
  }

  async broadcast(event: string, payload: Record<string, unknown>): Promise<void> {
    this.broadcastLog.push({ event, payload });
    this.bus.deliver(this, event, payload);
  }

  async track(payload: SharedPresencePayload | null): Promise<void> {
    if (payload) {
      this.presence = payload;
      this.trackCalls.push(payload);
    } else {
      this.presence = null;
      this.untrackCalls += 1;
    }
    this.bus.presenceChanged(this);
  }

  async unsubscribe(): Promise<void> {
    this.unsubscribed = true;
    this.subscribed = false;
    this.presence = null;
    this.bus.presenceChanged(this);
  }

  inject(event: string, payload: unknown): void {
    this.handlers.onBroadcast(event, payload);
  }

  fail(status: 'error' | 'closed' | 'reconnecting' | 'subscribed'): void {
    this.handlers.onStatus(status);
  }
}

export class FakeRealtimeBus implements SharedRealtimeProvider {
  readonly channels: FakeRealtimeChannel[] = [];

  createChannel(
    topic: string,
    handlers: SharedRealtimeHandlers,
  ): SharedRealtimeChannel {
    const channel = new FakeRealtimeChannel(topic, handlers, this);
    this.channels.push(channel);
    return channel;
  }

  deliver(sender: FakeRealtimeChannel, event: string, payload: Record<string, unknown>): void {
    for (const channel of this.channels) {
      if (channel === sender || channel.topic !== sender.topic || channel.unsubscribed) continue;
      queueMicrotask(() => {
        if (!channel.unsubscribed) channel.handlers.onBroadcast(event, payload);
      });
    }
  }

  presenceChanged(changed: FakeRealtimeChannel): void {
    const channels = this.channels.filter(
      (channel) => channel.topic === changed.topic && !channel.unsubscribed,
    );
    const payloads = channels
      .map((channel) => channel.presence)
      .filter((payload): payload is SharedPresencePayload => payload !== null);
    for (const channel of channels) {
      queueMicrotask(() => {
        if (!channel.unsubscribed) channel.handlers.onPresence([...payloads]);
      });
    }
  }

  channelsFor(topic: string): FakeRealtimeChannel[] {
    return this.channels.filter((channel) => channel.topic === topic && !channel.unsubscribed);
  }
}

export function updateFromTextEdit(
  server: FakeSharedServer,
  noteId: string,
  nextMarkdown: string,
): Uint8Array {
  return server.externalUpdateFromText(noteId, nextMarkdown);
}
