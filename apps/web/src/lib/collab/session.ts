import * as Y from 'yjs';
import {
  addPendingSharedUpdate,
  deletePendingSharedUpdate,
  clearPendingSharedUpdates,
  getSharedNoteCache,
  listPendingSharedUpdates,
  putSharedNoteCache,
} from './localStore';
import {
  removeSharedNoteLocalData,
  upsertSharedNoteCache,
} from './cache';
import { getSharedClientId } from './clientId';
import { SharedDocPersistence } from './persistence';
import {
  decodeRelativeCursor,
  encodeRelativeCursor,
  parsePresencePayload,
  presencePayloadFor,
} from './presence';
import {
  buildSharedNoteTopic,
  getSharedRealtimeProvider,
  type SharedRealtimeChannel,
  type SharedRealtimeProvider,
  type SharedRealtimeStatus,
} from './realtime';
import {
  base64ToBytes,
  bytesToBase64,
  getSharedNotesGateway,
  SharedNotesException,
  sharedNoteErrorCode,
  sharedNotesErrorMessage,
  type SharedNoteErrorCode,
  type SharedNotesGateway,
} from './rpc';
import type {
  PendingSharedUpdate,
  SharedNoteCache,
  SharedNoteCommentCreated,
  SharedNoteCommentThread,
  SharedNoteRole,
  SharedNoteSessionSnapshot,
  SharedNoteState,
  SharedNoteUpdate,
  SharedPresencePayload,
  PresenceCursor,
  SharedPresenceParticipant,
} from './types';

const REMOTE_ORIGIN = Symbol('shared-note-remote');

const ACCESS_DENIED_CODES: SharedNoteErrorCode[] = [
  'not_member',
  'editor_required',
  'commenter_required',
  'forbidden',
  'host_inactive',
  'not_authenticated',
  'unauthorized',
];

export interface SharedNoteSessionOptions {
  workspaceId: string;
  workspaceName: string;
  noteId: string;
  userId: string;
  displayName: string;
  clientId?: string;
  gateway?: SharedNotesGateway;
  realtimeProvider?: SharedRealtimeProvider | null;
  now?: () => number;
  compactionUpdateThreshold?: number;
  compactionIdleMs?: number;
  presenceThrottleMs?: number;
  materializeDebounceMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
}

export class SharedNoteSession {
  readonly doc: Y.Doc;
  readonly ytext: Y.Text;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly noteId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly clientId: string;

  private readonly gateway: SharedNotesGateway;
  private readonly realtimeProvider: SharedRealtimeProvider | null;
  private readonly now: () => number;
  private readonly compactionUpdateThreshold: number;
  private readonly compactionIdleMs: number;
  private readonly presenceThrottleMs: number;
  private readonly materializeDebounceMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly persistence = new SharedDocPersistence();

  private status: SharedNoteSessionSnapshot['status'] = 'loading';
  private title = 'Shared note';
  private role: SharedNoteRole = 'viewer';
  private canEdit = false;
  private canComment = false;
  private accessKnown = false;
  private denied = false;
  private deleted = false;
  private error: string | null = null;
  private errorCode: SharedNoteErrorCode | null = null;
  private lastSyncedAt: number | null = null;
  private snapshotSeq = 0;
  private serverLatestSeq = 0;
  private appliedSeq = 0;
  private titleUpdatedAt = 0;
  private docReady = false;

  private cache: SharedNoteCache | null = null;
  private pendingItems: PendingSharedUpdate[] = [];
  private localChain: Promise<void> = Promise.resolve();
  private flushPromise: Promise<void> | null = null;
  private flushAgain = false;
  private syncing: Promise<void> | null = null;
  private syncAgain = false;
  private syncAll: Promise<void> | null = null;
  private syncAllAgain = false;
  private compactPromise: Promise<boolean> | null = null;
  private compactAgain = false;

  private started: Promise<void> | null = null;
  private closed = false;
  private closing = false;

  private channel: SharedRealtimeChannel | null = null;
  private realtimeReady = false;
  private realtimeUnavailable = false;
  private droppingChannel = false;
  private realtimeReconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private realtimeReconnectAttempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryAttempt = 0;
  private compactionIdleTimer: ReturnType<typeof setTimeout> | undefined;
  private materializeTimer: ReturnType<typeof setTimeout> | undefined;
  private presenceTimer: ReturnType<typeof setTimeout> | undefined;
  private lastPresenceTrackedAt = 0;
  private localCursor: { anchor: string; head: string } | null = null;
  private networkOffline = false;

  private remotePresence = new Map<string, SharedPresencePayload>();
  private presenceList: SharedPresenceParticipant[] = [];
  private presenceListeners = new Set<(participants: SharedPresenceParticipant[]) => void>();

  private comments: SharedNoteCommentThread[] = [];
  private commentsPromise: Promise<SharedNoteCommentThread[]> | null = null;
  private commentsListeners = new Set<(comments: SharedNoteCommentThread[]) => void>();

  private snapshotListeners = new Set<(snapshot: SharedNoteSessionSnapshot) => void>();
  private snapshot: SharedNoteSessionSnapshot;
  private closePromise: Promise<void> | null = null;

  private readonly onOnline = () => {
    if (this.closed || this.closing) return;
    this.networkOffline = false;
    this.retryAttempt = 0;
    void this.syncNow();
    this.ensureRealtime();
  };

  private readonly onOffline = () => {
    if (this.closed || this.closing) return;
    this.networkOffline = true;
    this.setStatus('offline');
    this.emitSnapshot();
  };

  constructor(options: SharedNoteSessionOptions) {
    this.workspaceId = options.workspaceId;
    this.workspaceName = options.workspaceName;
    this.noteId = options.noteId;
    this.userId = options.userId;
    this.displayName = options.displayName;
    this.clientId = options.clientId ?? getSharedClientId();
    this.gateway = options.gateway ?? getSharedNotesGateway();
    this.realtimeProvider =
      'realtimeProvider' in options
        ? options.realtimeProvider ?? null
        : getSharedRealtimeProvider();
    this.now = options.now ?? (() => Date.now());
    this.compactionUpdateThreshold = options.compactionUpdateThreshold ?? 80;
    this.compactionIdleMs = options.compactionIdleMs ?? 5000;
    this.presenceThrottleMs = options.presenceThrottleMs ?? 60;
    this.materializeDebounceMs = options.materializeDebounceMs ?? 250;
    this.retryBaseMs = options.retryBaseMs ?? 1000;
    this.retryMaxMs = options.retryMaxMs ?? 15000;
    this.doc = new Y.Doc();
    this.ytext = this.doc.getText('markdown');
    this.networkOffline =
      typeof navigator !== 'undefined' && navigator.onLine === false;
    this.snapshot = this.buildSnapshot();
  }

  private buildSnapshot(): SharedNoteSessionSnapshot {
    return {
      status: this.status,
      title: this.title,
      markdown: this.docReady
        ? this.ytext.toString()
        : this.cache?.markdown ?? '',
      role: this.role,
      canEdit: this.canEdit,
      canComment: this.canComment,
      peerCount: this.presenceList.length,
      pendingCount: this.pendingItems.length,
      offline: this.networkOffline,
      deleted: this.deleted,
      denied: this.denied,
      error: this.error,
      errorCode: this.errorCode,
      lastSyncedAt: this.lastSyncedAt,
      snapshotSeq: this.snapshotSeq,
      latestSeq: this.serverLatestSeq,
    };
  }

  getSnapshot(): SharedNoteSessionSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snapshot: SharedNoteSessionSnapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  getPresenceParticipants(): SharedPresenceParticipant[] {
    return this.presenceList;
  }

  subscribePresence(
    listener: (participants: SharedPresenceParticipant[]) => void,
  ): () => void {
    this.presenceListeners.add(listener);
    return () => this.presenceListeners.delete(listener);
  }

  getComments(): SharedNoteCommentThread[] {
    return this.comments;
  }

  subscribeComments(
    listener: (comments: SharedNoteCommentThread[]) => void,
  ): () => void {
    this.commentsListeners.add(listener);
    return () => this.commentsListeners.delete(listener);
  }

  private emitSnapshot(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of [...this.snapshotListeners]) listener(this.snapshot);
  }

  private setStatus(status: SharedNoteSessionSnapshot['status']): void {
    if (this.status === status) return;
    this.status = status;
    this.emitSnapshot();
  }

  private emitPresence(): void {
    const resolved: SharedPresenceParticipant[] = [];
    for (const payload of this.remotePresence.values()) {
      if (payload.clientId === this.clientId) continue;
      const cursor: PresenceCursor | null = decodeRelativeCursor(
        this.doc,
        this.ytext,
        payload.cursor,
      );
      resolved.push({
        clientId: payload.clientId,
        userId: payload.userId,
        displayName: payload.displayName,
        color: payload.color,
        cursor,
      });
    }
    resolved.sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName) ||
        a.clientId.localeCompare(b.clientId),
    );
    this.presenceList = resolved;
    for (const listener of [...this.presenceListeners]) listener(resolved);
    if (this.snapshot.peerCount !== resolved.length) this.emitSnapshot();
  }

  private emitComments(): void {
    for (const listener of [...this.commentsListeners]) listener(this.comments);
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  start(): Promise<void> {
    if (this.started) return this.started;
    this.started = this.startInternal();
    return this.started;
  }

  private async startInternal(): Promise<void> {
    try {
      this.cache = await this.loadCache();
      if (this.cache) {
        this.title = this.cache.title;
        this.role = this.cache.role;
        this.canEdit = this.cache.canEdit;
        this.canComment = this.cache.canComment;
        this.snapshotSeq = this.cache.snapshotSeq;
        this.serverLatestSeq = this.cache.latestSeq;
        this.appliedSeq = this.cache.appliedSeq;
        this.lastSyncedAt = this.cache.updatedAt || null;
        this.accessKnown = true;
        this.emitSnapshot();
      }

      await this.persistence.bind(this.workspaceId, this.noteId, this.doc);
      this.docReady = true;
      this.pendingItems = await listPendingSharedUpdates(this.noteId);
      this.doc.on('update', this.onDocUpdate);

      if (typeof window !== 'undefined') {
        window.addEventListener('online', this.onOnline);
        window.addEventListener('offline', this.onOffline);
      }

      if (this.networkOffline) {
        this.status = 'offline';
      } else {
        this.status = 'connecting';
      }
      this.emitSnapshot();
      this.emitPresence();
      this.scheduleMaterialize();

      if (!this.networkOffline) {
        this.ensureRealtime();
        await this.syncNow();
      }
    } catch (error) {
      this.handleError(error, true);
    }
  }

  private async loadCache(): Promise<SharedNoteCache | null> {
    try {
      return await getSharedNoteCache(this.noteId);
    } catch {
      return null;
    }
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (this.closed || this.closing) return;
    const isRemote = origin === REMOTE_ORIGIN;
    if (!isRemote) {
      if (this.accessKnown && !this.canEdit) return;
      void this.enqueueLocalUpdate(update);
      this.sendBroadcast('update', { update: bytesToBase64(update) });
      this.setStatus(this.isOffline() ? 'offline' : 'saving');
      this.armCompactionIdle();
    }
    this.scheduleMaterialize();
    this.emitPresence();
    this.emitSnapshot();
  };

  private enqueueLocalUpdate(update: Uint8Array): void {
    this.localChain = this.localChain
      .then(async () => {
        if (this.closed) return;
        const item = await addPendingSharedUpdate({
          noteId: this.noteId,
          workspaceId: this.workspaceId,
          clientId: this.clientId,
          update,
          createdAt: this.now(),
        });
        this.pendingItems.push(item);
        this.emitSnapshot();
        await this.flushPending();
      })
      .catch((error) => {
        this.handleError(error, false);
      });
  }

  private scheduleMaterialize(): void {
    clearTimeout(this.materializeTimer);
    this.materializeTimer = setTimeout(() => {
      this.materializeTimer = undefined;
      void this.materializeNow();
    }, this.materializeDebounceMs);
  }

  private async materializeNow(): Promise<void> {
    if (this.closed || this.deleted || this.denied) return;
    if (!this.docReady) return;
    const cache: SharedNoteCache = {
      id: this.noteId,
      workspaceId: this.workspaceId,
      workspaceName: this.workspaceName,
      title: this.title || 'Shared note',
      markdown: this.ytext.toString(),
      createdAt: this.cache?.createdAt ?? this.now(),
      updatedAt: this.now(),
      canEdit: this.canEdit,
      canComment: this.canComment,
      role: this.role,
      snapshotSeq: this.snapshotSeq,
      latestSeq: this.serverLatestSeq,
      appliedSeq: this.appliedSeq,
    };
    this.cache = cache;
    try {
      await upsertSharedNoteCache(cache);
    } catch (error) {
      console.warn('Could not persist shared note cache', error);
    }
  }

  private persistCacheMetadata(): void {
    if (!this.cache) return;
    this.cache = {
      ...this.cache,
      title: this.title || 'Shared note',
      updatedAt: this.now(),
      canEdit: this.canEdit,
      canComment: this.canComment,
      role: this.role,
      snapshotSeq: this.snapshotSeq,
      latestSeq: this.serverLatestSeq,
      appliedSeq: this.appliedSeq,
    };
    void putSharedNoteCache(this.cache).catch(() => undefined);
  }

  // -------------------------------------------------------------------------
  // Server sync + pending queue
  // -------------------------------------------------------------------------

  private isOffline(): boolean {
    return (
      this.networkOffline ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    );
  }

  private adoptStateMeta(state: SharedNoteState): void {
    this.title = state.title || this.title;
    this.role = state.role;
    this.canEdit = state.canEdit;
    this.canComment = state.canComment;
    this.accessKnown = true;
    this.snapshotSeq = Math.max(this.snapshotSeq, state.snapshotSeq);
    this.serverLatestSeq = Math.max(this.serverLatestSeq, state.latestSeq);
  }

  private async runSyncFromServer(): Promise<void> {
    let after = this.appliedSeq;
    for (let page = 0; page < 50; page += 1) {
      if (this.closed || this.closing) return;
      const state = await this.gateway.getSharedNoteState(
        this.noteId,
        after,
        300,
      );
      this.adoptStateMeta(state);
      if (state.snapshot) {
        Y.applyUpdate(this.doc, state.snapshot, REMOTE_ORIGIN);
        this.snapshotSeq = Math.max(this.snapshotSeq, state.snapshotSeq);
        this.appliedSeq = Math.max(this.appliedSeq, state.snapshotSeq);
      }
      for (const update of state.updates as SharedNoteUpdate[]) {
        Y.applyUpdate(this.doc, update.data, REMOTE_ORIGIN);
        this.appliedSeq = Math.max(this.appliedSeq, update.seq);
      }
      this.snapshotSeq = Math.max(this.snapshotSeq, state.snapshotSeq);
      this.serverLatestSeq = Math.max(
        this.serverLatestSeq,
        state.latestSeq,
        this.snapshotSeq,
      );
      if (state.hasMore) {
        const last = state.updates[state.updates.length - 1];
        const next = last ? last.seq : this.appliedSeq;
        if (next <= after) break;
        after = next;
        continue;
      }
      this.appliedSeq = Math.max(
        this.appliedSeq,
        state.latestSeq,
        state.snapshotSeq,
      );
      break;
    }
    this.lastSyncedAt = this.now();
    this.persistCacheMetadata();
    await this.materializeNow();
    this.emitPresence();
    this.emitSnapshot();
  }

  private syncFromServer(): Promise<void> {
    if (this.syncing) {
      this.syncAgain = true;
      return this.syncing;
    }
    const run = this.runSyncFromServer().finally(() => {
      this.syncing = null;
      if (this.syncAgain && !this.closed && !this.closing) {
        this.syncAgain = false;
        void this.syncFromServer().catch((error) => this.handleError(error, false));
      }
    });
    this.syncing = run;
    return run;
  }

  private async runFlush(): Promise<void> {
    while (!this.closed && this.pendingItems.length > 0) {
      if (this.isOffline()) {
        this.setStatus('offline');
        return;
      }
      const item = this.pendingItems[0];
      if (!item) return;
      try {
        this.setStatus('saving');
        const result = await this.gateway.appendSharedNoteUpdate(
          this.noteId,
          item.clientId,
          item.update,
        );
        if (item.id !== undefined) await deletePendingSharedUpdate(item.id);
        this.pendingItems = this.pendingItems.filter((entry) => entry.id !== item.id);
        this.appliedSeq = Math.max(this.appliedSeq, result.seq);
        this.serverLatestSeq = Math.max(
          this.serverLatestSeq,
          result.latestSeq ?? result.seq,
        );
        this.lastSyncedAt = this.now();
        this.persistCacheMetadata();
        this.scheduleMaterialize();
        this.emitSnapshot();
      } catch (error) {
        const code = errorCodeOf(error);
        if (code === 'compaction_required') {
          const compacted = await this.compactNow({ maxAttempts: 2 });
          if (compacted) continue;
          this.scheduleRetry();
          return;
        }
        if (code === 'note_not_found') {
          await this.handleDeleted();
          return;
        }
        if (ACCESS_DENIED_CODES.includes(code)) {
          await this.handleDenied(code);
          return;
        }
        this.errorCode = code;
        this.error = sharedNotesErrorMessage(error);
        this.setStatus('offline');
        this.scheduleRetry();
        return;
      }
    }
    if (this.pendingItems.length === 0 && !this.denied && !this.deleted) {
      this.maybeSyncedStatus();
      this.scheduleCompactionIfNeeded();
      this.armCompactionIdle();
    }
    this.emitSnapshot();
  }

  private flushPending(): Promise<void> {
    if (this.flushPromise) {
      this.flushAgain = true;
      return this.flushPromise;
    }
    const run = this.runFlush().finally(() => {
      this.flushPromise = null;
      if (this.flushAgain && !this.closed && !this.closing) {
        this.flushAgain = false;
        void this.flushPending();
      }
    });
    this.flushPromise = run;
    return run;
  }

  async syncNow(): Promise<void> {
    if (this.closed || this.closing || this.deleted || this.denied) return;
    if (this.syncAll) {
      this.syncAllAgain = true;
      return this.syncAll;
    }
    if (this.isOffline()) {
      this.setStatus('offline');
      return;
    }
    const run = (async () => {
      try {
        await this.localChain.catch(() => undefined);
        await this.syncFromServer();
        if (this.deleted || this.denied) return;
        await this.flushPending();
        if (this.deleted || this.denied) return;
        await this.loadComments();
        this.maybeSyncedStatus();
        this.scheduleCompactionIfNeeded();
        this.armCompactionIdle();
      } catch (error) {
        this.handleError(error, true);
      } finally {
        this.syncAll = null;
        if (this.syncAllAgain && !this.closed && !this.closing) {
          this.syncAllAgain = false;
          void this.syncNow();
        }
      }
    })();
    this.syncAll = run;
    return run;
  }

  /** Manual retry from the error/offline status button. */
  retry(): Promise<void> {
    this.retryAttempt = 0;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    if (this.retryReconnectDue()) this.ensureRealtime();
    return this.syncNow();
  }

  private retryReconnectDue(): boolean {
    return !this.channel && !this.realtimeUnavailable && !this.realtimeReady;
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.closed || this.closing) return;
    this.retryAttempt += 1;
    const delay = Math.min(
      this.retryBaseMs * 2 ** Math.max(0, this.retryAttempt - 1),
      this.retryMaxMs,
    );
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.syncNow();
    }, delay);
  }

  // -------------------------------------------------------------------------
  // Compaction
  // -------------------------------------------------------------------------

  private scheduleCompactionIfNeeded(): void {
    if (!this.canEdit || this.deleted || this.denied) return;
    if (
      this.serverLatestSeq - this.snapshotSeq >=
      this.compactionUpdateThreshold
    ) {
      void this.compactNow();
    }
  }

  private armCompactionIdle(): void {
    clearTimeout(this.compactionIdleTimer);
    this.compactionIdleTimer = undefined;
    if (!this.canEdit || this.deleted || this.denied) return;
    if (this.serverLatestSeq <= this.snapshotSeq) return;
    this.compactionIdleTimer = setTimeout(() => {
      this.compactionIdleTimer = undefined;
      void this.compactNow({ maxAttempts: 2 });
    }, this.compactionIdleMs);
  }

  private clearCompactionTimers(): void {
    clearTimeout(this.compactionIdleTimer);
    this.compactionIdleTimer = undefined;
  }

  compactNow(options: { maxAttempts?: number } = {}): Promise<boolean> {
    if (this.compactPromise) {
      this.compactAgain = true;
      return this.compactPromise;
    }
    const run = this.runCompact(options.maxAttempts ?? 3).finally(() => {
      this.compactPromise = null;
      if (this.compactAgain && !this.closed && !this.closing) {
        this.compactAgain = false;
        const remaining =
          this.serverLatestSeq - this.snapshotSeq >= this.compactionUpdateThreshold;
        if (remaining) void this.compactNow();
      }
    });
    this.compactPromise = run;
    return run;
  }

  private async runCompact(maxAttempts: number): Promise<boolean> {
    if (
      !this.canEdit ||
      this.deleted ||
      this.denied ||
      this.closed ||
      this.closing ||
      this.isOffline()
    ) {
      return false;
    }
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (this.closed || this.closing || this.deleted || this.denied) return false;
      const throughSeq = this.serverLatestSeq;
      if (throughSeq <= this.snapshotSeq) return false;
      const state = Y.encodeStateAsUpdate(this.doc);
      const markdown = this.ytext.toString();
      try {
        const result = await this.gateway.compactSharedNote(this.noteId, {
          title: this.title,
          markdown,
          state,
          throughSeq,
        });
        if (result.conflict) {
          this.serverLatestSeq = Math.max(
            this.serverLatestSeq,
            result.latestSeq ?? this.serverLatestSeq,
          );
          await this.syncFromServer();
          continue;
        }
        if (result.ok) {
          if (result.title && result.title.trim()) {
            this.title = result.title;
            this.titleUpdatedAt = result.updatedAt ?? this.now();
          }
          this.snapshotSeq = Math.max(
            this.snapshotSeq,
            result.snapshotSeq ?? throughSeq,
          );
          this.serverLatestSeq = Math.max(
            this.serverLatestSeq,
            result.latestSeq ?? throughSeq,
          );
          this.appliedSeq = Math.max(this.appliedSeq, this.snapshotSeq);
          this.lastSyncedAt = this.now();
          this.clearCompactionTimers();
          this.persistCacheMetadata();
          await this.materializeNow();
          this.emitSnapshot();
          return true;
        }
      } catch (error) {
        const code = errorCodeOf(error);
        if (code === 'note_not_found') {
          await this.handleDeleted();
          return false;
        }
        if (ACCESS_DENIED_CODES.includes(code)) {
          await this.handleDenied(code);
          return false;
        }
        this.errorCode = code;
        this.error = sharedNotesErrorMessage(error);
        if (this.isOffline()) this.setStatus('offline');
        else this.setStatus('reconnecting');
        this.scheduleRetry();
        this.emitSnapshot();
        return false;
      }
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Title + local edits
  // -------------------------------------------------------------------------

  async rename(title: string): Promise<string> {
    if (!this.canEdit) {
      throw new SharedNotesException(
        sharedNotesErrorMessage(
          new SharedNotesException('', 'editor_required'),
        ),
        'editor_required',
      );
    }
    const result = await this.gateway.updateSharedNoteTitle(this.noteId, title);
    this.title = result.title;
    this.titleUpdatedAt = result.updatedAt || this.now();
    this.persistCacheMetadata();
    await this.materializeNow();
    this.sendBroadcast('title', {
      title: result.title,
      updatedAt: this.titleUpdatedAt,
    });
    this.emitSnapshot();
    return result.title;
  }

  /**
   * Replace the whole local Markdown (used by tests and fallback editor
   * mocks). Uses a minimal prefix/suffix diff so Yjs records a real edit.
   */
  replaceLocalMarkdown(next: string): void {
    if (this.closed || this.closing) return;
    if (this.accessKnown && !this.canEdit) return;
    const current = this.ytext.toString();
    if (current === next) return;
    let prefix = 0;
    const max = Math.min(current.length, next.length);
    while (prefix < max && current[prefix] === next[prefix]) prefix += 1;
    let suffix = 0;
    while (
      suffix < max - prefix &&
      current[current.length - 1 - suffix] === next[next.length - 1 - suffix]
    ) {
      suffix += 1;
    }
    const deleteCount = current.length - prefix - suffix;
    const insertText = next.slice(prefix, next.length - suffix);
    this.doc.transact(() => {
      if (deleteCount > 0) this.ytext.delete(prefix, deleteCount);
      if (insertText) this.ytext.insert(prefix, insertText);
    }, 'shared-local');
  }

  // -------------------------------------------------------------------------
  // Comments
  // -------------------------------------------------------------------------

  loadComments(): Promise<SharedNoteCommentThread[]> {
    if (this.deleted || this.denied) return Promise.resolve(this.comments);
    if (this.commentsPromise) return this.commentsPromise;
    const run = (async () => {
      try {
        const comments = await this.gateway.listSharedNoteComments(this.noteId);
        this.comments = comments;
        this.emitComments();
      } catch (error) {
        const code = errorCodeOf(error);
        if (code === 'note_not_found') {
          await this.handleDeleted();
        } else if (ACCESS_DENIED_CODES.includes(code)) {
          await this.handleDenied(code);
        }
      } finally {
        this.commentsPromise = null;
      }
      return this.comments;
    })();
    this.commentsPromise = run;
    return run;
  }

  private async refreshCommentsAndBroadcast(): Promise<void> {
    await this.loadComments();
    this.sendBroadcast('comments-changed', {});
  }

  createComment(input: {
    body: string;
    blockId?: string | null;
    quote?: string | null;
    parentId?: string | null;
  }): Promise<SharedNoteCommentCreated> {
    return this.gateway
      .createSharedNoteComment({
        noteId: this.noteId,
        body: input.body,
        blockId: input.blockId ?? null,
        quote: input.quote ?? null,
        parentId: input.parentId ?? null,
      })
      .then(async (created) => {
        await this.refreshCommentsAndBroadcast();
        return created;
      });
  }

  replyToThread(threadId: string, body: string): Promise<SharedNoteCommentCreated> {
    return this.createComment({ body, parentId: threadId });
  }

  async resolveComment(commentId: string, resolved: boolean): Promise<void> {
    await this.gateway.resolveSharedNoteComment(commentId, resolved);
    await this.refreshCommentsAndBroadcast();
  }

  async deleteComment(commentId: string): Promise<void> {
    await this.gateway.deleteSharedNoteComment(commentId);
    await this.refreshCommentsAndBroadcast();
  }

  // -------------------------------------------------------------------------
  // Presence + Realtime
  // -------------------------------------------------------------------------

  updateLocalCursor(anchorIndex: number, headIndex: number): void {
    if (this.closed || this.closing) return;
    if (!this.docReady) return;
    const total = this.ytext.length;
    const anchor = Math.max(0, Math.min(total, anchorIndex));
    const head = Math.max(0, Math.min(total, headIndex));
    this.localCursor = encodeRelativeCursor(this.ytext, anchor, head);
    const elapsed = this.now() - this.lastPresenceTrackedAt;
    if (elapsed >= this.presenceThrottleMs) {
      this.trackPresenceNow();
    } else if (!this.presenceTimer) {
      this.presenceTimer = setTimeout(() => {
        this.presenceTimer = undefined;
        this.trackPresenceNow();
      }, this.presenceThrottleMs - elapsed);
    }
  }

  private trackPresenceNow(): void {
    if (this.closed || this.closing) return;
    this.lastPresenceTrackedAt = this.now();
    if (!this.channel || !this.realtimeReady) return;
    const payload = presencePayloadFor({
      clientId: this.clientId,
      userId: this.userId,
      displayName: this.displayName,
      cursor: this.localCursor,
    });
    void this.channel.track(payload);
  }

  private sendBroadcast(event: string, payload: Record<string, unknown>): void {
    if (!this.channel || !this.realtimeReady || this.closed || this.closing) return;
    void this.channel.broadcast(event, { from: this.clientId, ...payload });
  }

  private ensureRealtime(): void {
    if (
      this.closed ||
      this.closing ||
      this.denied ||
      this.deleted ||
      this.isOffline() ||
      this.channel ||
      this.realtimeUnavailable ||
      !this.realtimeProvider
    ) {
      if (!this.realtimeProvider) this.maybeSyncedStatus();
      return;
    }
    const topic = buildSharedNoteTopic(this.workspaceId, this.noteId);
    let created: SharedRealtimeChannel | null = null;
    try {
      created = this.realtimeProvider.createChannel(topic, {
        onStatus: (status) => this.handleRealtimeStatus(status),
        onBroadcast: (event, payload) => this.handleBroadcast(event, payload),
        onPresence: (payloads) => this.handlePresence(payloads),
      });
    } catch {
      created = null;
    }
    if (!created) {
      this.realtimeUnavailable = true;
      this.maybeSyncedStatus();
      return;
    }
    this.channel = created;
    this.realtimeReady = false;
    created.subscribe();
  }

  private handleRealtimeStatus(status: SharedRealtimeStatus): void {
    if (this.closed || this.closing || this.droppingChannel) return;
    if (status === 'subscribed') {
      this.realtimeReady = true;
      this.realtimeReconnectAttempt = 0;
      if (this.realtimeReconnectTimer) {
        clearTimeout(this.realtimeReconnectTimer);
        this.realtimeReconnectTimer = undefined;
      }
      this.lastPresenceTrackedAt = 0;
      this.trackPresenceNow();
      this.sendBroadcast('sync-request', {
        stateVector: bytesToBase64(Y.encodeStateVector(this.doc)),
      });
      this.maybeSyncedStatus();
      void this.syncNow();
      return;
    }
    if (status === 'reconnecting') {
      this.realtimeReady = false;
      this.setStatus(this.isOffline() ? 'offline' : 'reconnecting');
      return;
    }
    if (status === 'error' || status === 'closed') {
      this.realtimeReady = false;
      const oldChannel = this.channel;
      this.channel = null;
      if (oldChannel) {
        this.droppingChannel = true;
        void oldChannel.unsubscribe().finally(() => {
          this.droppingChannel = false;
        });
      }
      if (this.isOffline()) {
        this.setStatus('offline');
      } else {
        this.setStatus('reconnecting');
        this.scheduleRealtimeReconnect();
      }
      this.emitSnapshot();
    }
  }

  private scheduleRealtimeReconnect(): void {
    if (
      this.realtimeReconnectTimer ||
      this.closed ||
      this.closing ||
      this.denied ||
      this.deleted ||
      this.isOffline()
    ) {
      return;
    }
    this.realtimeReconnectAttempt += 1;
    const delay = Math.min(
      this.retryBaseMs * 2 ** Math.max(0, this.realtimeReconnectAttempt - 1),
      this.retryMaxMs,
    );
    this.realtimeReconnectTimer = setTimeout(() => {
      this.realtimeReconnectTimer = undefined;
      this.ensureRealtime();
    }, delay);
  }

  private handlePresence(payloads: SharedPresencePayload[]): void {
    if (this.closed || this.closing) return;
    const next = new Map<string, SharedPresencePayload>();
    for (const raw of payloads) {
      const parsed = parsePresencePayload(raw);
      if (!parsed) continue;
      if (parsed.clientId === this.clientId) continue;
      next.set(parsed.clientId, parsed);
    }
    this.remotePresence = next;
    this.emitPresence();
  }

  private handleBroadcast(event: string, raw: unknown): void {
    if (this.closed || this.closing) return;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const payload = raw as Record<string, unknown>;
    const from = typeof payload.from === 'string' ? payload.from : '';
    if (from && from === this.clientId) return;

    if (event === 'sync-request') {
      const vectorRaw = typeof payload.stateVector === 'string' ? payload.stateVector : '';
      if (!vectorRaw) return;
      try {
        const vector = base64ToBytes(vectorRaw);
        const diff = Y.encodeStateAsUpdate(this.doc, vector);
        this.sendBroadcast('sync-reply', {
          to: from,
          update: bytesToBase64(diff),
        });
      } catch {
        // Malformed peer state vector; ignore.
      }
      return;
    }
    if (event === 'sync-reply' || event === 'update') {
      const updateRaw = typeof payload.update === 'string' ? payload.update : '';
      if (!updateRaw || updateRaw.length > 400000) return;
      try {
        Y.applyUpdate(this.doc, base64ToBytes(updateRaw), REMOTE_ORIGIN);
      } catch {
        return;
      }
      this.scheduleMaterialize();
      this.emitPresence();
      this.emitSnapshot();
      return;
    }
    if (event === 'title') {
      const nextTitle = typeof payload.title === 'string' ? payload.title.trim() : '';
      if (!nextTitle || nextTitle.length > 200) return;
      const updatedAt =
        typeof payload.updatedAt === 'number' && Number.isFinite(payload.updatedAt)
          ? payload.updatedAt
          : this.now();
      if (updatedAt < this.titleUpdatedAt) return;
      this.title = nextTitle;
      this.titleUpdatedAt = updatedAt;
      this.persistCacheMetadata();
      this.scheduleMaterialize();
      this.emitSnapshot();
      return;
    }
    if (event === 'comments-changed') {
      void this.loadComments();
    }
  }

  // -------------------------------------------------------------------------
  // Error handling / local purge
  // -------------------------------------------------------------------------

  private async clearLocalSharedState(): Promise<void> {
    this.pendingItems = [];
    this.remotePresence = new Map();
    this.emitPresence();
    try {
      await removeSharedNoteLocalData(this.noteId, this.workspaceId, {
        deleteYjs: false,
      });
    } catch {
      // best effort
    }
    try {
      await clearPendingSharedUpdates(this.noteId);
    } catch {
      // best effort
    }
    try {
      await this.persistence.clear(this.workspaceId, this.noteId);
    } catch {
      // best effort
    }
    this.cache = null;
  }

  private async handleDeleted(): Promise<void> {
    if (this.deleted) return;
    this.deleted = true;
    this.errorCode = 'note_not_found';
    this.error = sharedNotesErrorMessage(
      new SharedNotesException('', 'note_not_found'),
    );
    this.status = 'error';
    this.clearCompactionTimers();
    await this.clearLocalSharedState();
    this.emitSnapshot();
  }

  private async handleDenied(code: SharedNoteErrorCode): Promise<void> {
    if (this.denied) return;
    this.denied = true;
    this.errorCode = code;
    this.error = sharedNotesErrorMessage(new SharedNotesException('', code));
    this.status = 'error';
    this.clearCompactionTimers();
    await this.clearLocalSharedState();
    this.emitSnapshot();
  }

  private handleError(error: unknown, fromSync: boolean): void {
    if (this.closed || this.closing) return;
    const code = errorCodeOf(error);
    if (code === 'note_not_found') {
      void this.handleDeleted();
      return;
    }
    if (ACCESS_DENIED_CODES.includes(code)) {
      void this.handleDenied(code);
      return;
    }
    this.errorCode = code;
    this.error = sharedNotesErrorMessage(error);
    if (this.isOffline()) {
      this.setStatus('offline');
    } else if (fromSync && this.status !== 'offline') {
      this.setStatus('offline');
    }
    this.emitSnapshot();
    if (!this.deleted && !this.denied) this.scheduleRetry();
  }

  private maybeSyncedStatus(): void {
    if (this.closed || this.closing || this.deleted || this.denied) return;
    if (this.pendingItems.length > 0) {
      this.setStatus(this.isOffline() ? 'offline' : 'saving');
      return;
    }
    if (this.isOffline()) {
      this.setStatus('offline');
      return;
    }
    if (this.channel && !this.realtimeReady) {
      this.setStatus(
        this.status === 'loading' || this.status === 'connecting'
          ? 'connecting'
          : 'reconnecting',
      );
      return;
    }
    if (this.lastSyncedAt !== null) this.setStatus('synced');
    this.emitSnapshot();
  }

  // -------------------------------------------------------------------------
  // Cleanup
  // -------------------------------------------------------------------------

  private clearTimers(): void {
    clearTimeout(this.retryTimer);
    clearTimeout(this.realtimeReconnectTimer);
    clearTimeout(this.compactionIdleTimer);
    clearTimeout(this.materializeTimer);
    clearTimeout(this.presenceTimer);
    this.retryTimer = undefined;
    this.realtimeReconnectTimer = undefined;
    this.compactionIdleTimer = undefined;
    this.materializeTimer = undefined;
    this.presenceTimer = undefined;
  }

  private detachListeners(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('offline', this.onOffline);
    }
    if (this.docReady) {
      this.doc.off('update', this.onDocUpdate);
      this.docReady = false;
    }
  }

  private async teardown(): Promise<void> {
    this.clearTimers();
    this.detachListeners();
    const channel = this.channel;
    this.channel = null;
    this.realtimeReady = false;
    if (channel) {
      this.droppingChannel = true;
      try {
        await channel.unsubscribe();
      } catch {
        // ignore
      }
      this.droppingChannel = false;
    }
    try {
      await this.persistence.destroy();
    } catch {
      // ignore
    }
    try {
      this.doc.destroy();
    } catch {
      // ignore
    }
    this.closed = true;
  }

  /** Flush pending updates, attempt idle compaction if needed, then clean up. */
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = (async () => {
      if (this.closed) return;
      this.clearTimers();
      if (!this.denied && !this.deleted && !this.isOffline()) {
        try {
          await this.localChain;
          await this.flushPending();
          if (
            this.canEdit &&
            this.serverLatestSeq > this.snapshotSeq &&
            this.pendingItems.length === 0
          ) {
            await this.compactNow({ maxAttempts: 1 });
          }
        } catch {
          // Pending edits remain persisted for the next session.
        }
      }
      this.closing = true;
      await this.teardown();
    })();
    return this.closePromise;
  }

  /** Immediate cleanup without network I/O (e.g. forced sign-out). */
  async dispose(): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    await this.teardown();
  }
}

function errorCodeOf(error: unknown): SharedNoteErrorCode {
  if (error instanceof SharedNotesException) return error.code;
  return sharedNoteErrorCode(error);
}
