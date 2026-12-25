// Room session controller (Phase 8c): wires the room gateway, the public
// capability-key realtime channel, and the follow engine. UI pages observe
// `RoomSessionState`; tests can drive it with injected gateway/realtime and
// fake timers. Never logs tokens or content.

import {
  RoomFollowEngine,
  type FollowPauseReason,
} from './follow';
import type {
  AddCommentInput,
  AddHighlightInput,
  RoomsGateway,
} from './gateway';
import {
  RoomsException,
  roomError,
  type RoomErrorCode,
} from './gateway_support';
import {
  buildRoomChannelTopic,
  getRoomRealtimeProvider,
  parseRoomPosition,
  parseRoomPresence,
  roomPresenceColor,
  roomSessionIdFor,
  type RoomRealtimeChannel,
  type RoomRealtimeProvider,
  type RoomRealtimeStatus,
} from './realtime';
import type {
  RoomComment,
  RoomGuest,
  RoomHighlight,
  RoomInfo,
  RoomJoinResult,
  RoomPosition,
  RoomPresencePayload,
  RoomRole,
  RoomSnapshot,
  RoomStateResult,
} from './types';

export type RoomSessionStatus =
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'paused'
  | 'ended'
  | 'revoked'
  | 'error';

export interface RoomSessionState {
  status: RoomSessionStatus;
  connection: RoomRealtimeStatus | 'polling' | 'closed';
  room: RoomInfo;
  role: RoomRole;
  canInteract: boolean;
  snapshot: RoomSnapshot;
  channelKey: string;
  sessionId: string;
  displayName: string;
  color: string;
  expiresAt: number;
  highlights: RoomHighlight[];
  comments: RoomComment[];
  guests: RoomGuest[];
  presence: RoomPresencePayload[];
  hostPosition: RoomPosition | null;
  following: boolean;
  followPaused: FollowPauseReason;
  inviteToken: string | null;
  joinPath: string | null;
  guestId: string | null;
  error: RoomsException | null;
  notice: string | null;
}

export interface RoomSessionOptions {
  gateway: RoomsGateway;
  initial: RoomJoinResult;
  displayName?: string;
  inviteToken?: string | null;
  joinPath?: string | null;
  realtimeProvider?: RoomRealtimeProvider | null;
  onChange?: (state: RoomSessionState) => void;
  onHostPosition?: (position: RoomPosition) => void;
  nowMs?: () => number;
  pollIntervalMs?: number;
  setIntervalImpl?: (fn: () => void, ms: number) => number;
  clearIntervalImpl?: (id: number) => void;
  sessionIdSeed?: string;
}

const MAX_PRESENCE_COUNT = 100;

export class RoomSession {
  private readonly options: RoomSessionOptions;
  private readonly gateway: RoomsGateway;
  private readonly follow: RoomFollowEngine;
  private state: RoomSessionState;
  private channel: RoomRealtimeChannel | null = null;
  private pollTimer: number | null = null;
  private refreshTimer: number | null = null;
  private refreshSeq = 0;
  private closed = false;
  private localPosition: RoomPosition | null = null;
  private readonly nowMs: () => number;

  constructor(options: RoomSessionOptions) {
    this.options = options;
    this.gateway = options.gateway;
    this.nowMs = options.nowMs ?? Date.now;
    const initial = options.initial;
    const sessionSeed =
      options.sessionIdSeed ??
      `${initial.room.id}:${initial.role}:${this.nowMs()}:${Math.random()}`;
    const sessionId = roomSessionIdFor(sessionSeed);
    const displayName = options.displayName ?? this.defaultDisplayName(initial);
    const isHost = initial.role === 'host';
    this.follow = new RoomFollowEngine({
      isHost,
      followDefault: initial.room.followDefault,
      nowMs: this.nowMs,
      onBroadcastPosition: (position) => {
        if (!this.channel || this.closed || position.mode === 'listening' || position.mode === 'reading') {
          void this.channel?.broadcast('position', {
            roomId: initial.room.id,
            role: 'host',
            sessionId: this.state.sessionId,
            position,
          });
        }
        this.patch({ hostPosition: position });
      },
      onFollowChange: (following, reason) => {
        const pause = this.follow.pause;
        this.patch({ following, followPaused: pause });
        if (reason === 'paused-by-scroll' || reason === 'resumed' || reason === 'toggle') {
          this.trackPresence();
        }
      },
      onHostPosition: (position) => {
        this.options.onHostPosition?.(position);
      },
    });
    this.state = {
      status: 'connecting',
      connection: 'closed',
      room: initial.room,
      role: initial.role,
      canInteract: initial.canInteract,
      snapshot: initial.snapshot,
      channelKey: initial.channelKey,
      sessionId,
      displayName: displayName || 'Member',
      color: roomPresenceColor(sessionId),
      expiresAt: initial.expiresAt,
      highlights: initial.highlights,
      comments: initial.comments,
      guests: initial.guests ?? [],
      presence: [],
      hostPosition: null,
      following: this.follow.following,
      followPaused: null,
      inviteToken: options.inviteToken ?? null,
      joinPath: options.joinPath ?? null,
      guestId: initial.guestId,
      error: null,
      notice: null,
    };
  }

  private defaultDisplayName(initial: RoomJoinResult): string {
    if (initial.role === 'guest') return 'Guest';
    return initial.room.hostName && initial.role === 'host'
      ? initial.room.hostName
      : 'Member';
  }

  get currentState(): RoomSessionState {
    return this.state;
  }

  get isHost(): boolean {
    return this.state.role === 'host';
  }

  private patch(update: Partial<RoomSessionState>): void {
    this.state = { ...this.state, ...update };
    this.options.onChange?.(this.state);
  }

  private presencePayload(): RoomPresencePayload {
    const position =
      this.localPosition ??
      this.follow.currentHostPosition ?? {
        mode: 'reading' as const,
        blockId: this.firstBlockId(),
        percent: 0,
      };
    return {
      sessionId: this.state.sessionId,
      role: this.state.role,
      displayName: this.state.displayName,
      color: this.state.color,
      position,
      following: this.state.following,
    };
  }

  private firstBlockId(): string {
    for (const chapter of this.state.snapshot.chapters) {
      if (chapter.blocks.length > 0) return chapter.blocks[0].id;
    }
    return 'start';
  }

  private trackPresence(): void {
    if (!this.channel || this.closed) return;
    void this.channel.track(this.presencePayload());
  }

  start(): void {
    if (this.closed) return;
    const provider = this.options.realtimeProvider ?? getRoomRealtimeProvider();
    const topic = buildRoomChannelTopic(this.state.room.id, this.state.channelKey);
    const channel = provider.createChannel(topic, {
      onStatus: (status) => {
        if (this.closed) return;
        if (status === 'subscribed') {
          const wasConnecting = this.state.connection !== 'subscribed';
          this.patch({ connection: 'subscribed' });
          this.trackPresence();
          if (this.state.status === 'connecting') this.patch({ status: 'live' });
          if (this.state.status === 'reconnecting') this.patch({ status: 'live' });
          if (wasConnecting) {
            void this.channel?.broadcast('sync-request', {
              roomId: this.state.room.id,
              sessionId: this.state.sessionId,
            });
            // Reconnect: refetch authoritative state so missed pings can't
            // leave highlights/comments stale.
            this.scheduleRefresh(0);
          }
          if (this.isHost && this.localPosition) {
            void this.channel?.broadcast('position', {
              roomId: this.state.room.id,
              role: 'host',
              sessionId: this.state.sessionId,
              position: this.localPosition,
            });
          }
        } else if (status === 'closed') {
          this.patch({ connection: 'closed' });
        } else if (status === 'error' || status === 'reconnecting') {
          this.patch({
            connection: status,
            status: this.state.status === 'live' ? 'reconnecting' : this.state.status,
          });
          // Bidirectional reconnect: poll state while realtime is unhealthy.
          this.scheduleRefresh(0);
        } else if (status === 'connecting') {
          this.patch({ connection: 'connecting' });
        }
      },
      onPresence: (payloads) => {
        if (this.closed) return;
        const seen = new Set<string>();
        const unique: RoomPresencePayload[] = [];
        for (const payload of payloads.slice(0, MAX_PRESENCE_COUNT)) {
          if (seen.has(payload.sessionId)) continue;
          seen.add(payload.sessionId);
          unique.push(payload);
        }
        unique.sort((a, b) => {
          if (a.role === 'host' && b.role !== 'host') return -1;
          if (b.role === 'host' && a.role !== 'host') return 1;
          return a.sessionId.localeCompare(b.sessionId);
        });
        this.patch({ presence: unique });
      },
      onBroadcast: (event, payload) => {
        this.handleBroadcast(event, payload);
      },
    });
    this.channel = channel;
    if (!channel) {
      this.patch({ connection: 'polling', status: 'live' });
      this.startPolling();
      return;
    }
    // Assign before subscribe so status callbacks can track presence and
    // announce sync even when a provider delivers SUBSCRIBED synchronously.
    channel.subscribe();
    this.startPolling();
  }

  private handleBroadcast(event: string, payload: Record<string, unknown>): void {
    if (this.closed) return;
    if (payload.sessionId === this.state.sessionId && event === 'position') {
      return;
    }
    switch (event) {
      case 'position': {
        if (payload.role !== 'host') return;
        const position = parseRoomPosition(payload.position);
        if (!position) return;
        this.follow.receiveHostPosition(position);
        this.patch({ hostPosition: position });
        break;
      }
      case 'sync-request': {
        if (this.isHost) {
          this.follow.flushHostPosition();
          this.trackPresence();
        } else if (!this.state.hostPosition) {
          void this.channel?.broadcast('sync-request', {
            roomId: this.state.room.id,
            sessionId: this.state.sessionId,
          });
        }
        break;
      }
      case 'highlights-changed':
      case 'comments-changed':
        this.scheduleRefresh(40);
        break;
      case 'room-closed':
        this.finishWith('ended', 'room_closed');
        break;
      case 'guest-removed': {
        if (
          this.state.role === 'guest' &&
          typeof payload.guestId === 'string' &&
          payload.guestId === this.state.guestId
        ) {
          this.finishWith('revoked', 'guest_revoked');
        } else {
          this.scheduleRefresh(0);
        }
        break;
      }
      case 'follow': {
        const presenceEntry = parseRoomPresence({
          sessionId: payload.sessionId,
          role: payload.role,
          displayName: payload.displayName,
          color: payload.color,
          position: payload.position,
          following: payload.following,
        });
        if (presenceEntry) {
          const exists = this.state.presence.some(
            (item) => item.sessionId === presenceEntry.sessionId,
          );
          const presence = exists
            ? this.state.presence.map((item) =>
                item.sessionId === presenceEntry.sessionId ? presenceEntry : item,
              )
            : [...this.state.presence, presenceEntry];
          this.patch({ presence });
        }
        break;
      }
      default:
        break;
    }
  }

  private startPolling(): void {
    if (this.pollTimer !== null || this.closed) return;
    const interval = this.options.pollIntervalMs ?? 15_000;
    if (interval <= 0) return;
    const setIntervalImpl =
      this.options.setIntervalImpl ??
      ((fn: () => void, ms: number) =>
        (setInterval(fn, ms) as unknown) as number);
    this.pollTimer = setIntervalImpl(() => {
      void this.refresh();
    }, interval);
  }

  private stopPolling(): void {
    if (this.pollTimer === null) return;
    const clearIntervalImpl =
      this.options.clearIntervalImpl ??
      ((id: number) => {
        clearInterval((id as unknown) as ReturnType<typeof setInterval>);
      });
    clearIntervalImpl(this.pollTimer);
    this.pollTimer = null;
  }

  private scheduleRefresh(delayMs: number): void {
    if (this.closed) return;
    if (delayMs <= 0) {
      void this.refresh();
      return;
    }
    if (this.refreshTimer !== null) return;
    this.refreshTimer = (setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, delayMs) as unknown) as number;
  }

  private applyState(result: RoomStateResult): void {
    const nextRoom = result.room;
    const status: RoomSessionStatus =
      this.state.status === 'paused' ? 'live' : this.state.status;
    this.patch({
      room: nextRoom,
      role: result.role,
      canInteract: result.canInteract,
      snapshot: result.snapshot,
      channelKey: result.channelKey,
      expiresAt: result.expiresAt,
      highlights: result.highlights,
      comments: result.comments,
      guests: result.guests ?? this.state.guests,
      status: status === 'connecting' ? 'live' : status,
      error: null,
      notice: null,
    });
    // Channel key is deterministic per room, so the existing channel stays.
  }

  private mapFatal(error: unknown): boolean {
    if (!(error instanceof RoomsException)) return false;
    switch (error.code) {
      case 'room_closed':
      case 'room_expired':
        this.finishWith('ended', error.code);
        return true;
      case 'guest_revoked':
        this.finishWith('revoked', 'guest_revoked');
        return true;
      case 'host_inactive':
        this.patch({
          status: 'paused',
          canInteract: false,
          error,
          notice:
            'Paused: the host’s Goosh Cloud subscription isn’t active right now. Existing room content stays visible; new joins and changes are blocked until it resumes.',
        });
        return true;
      case 'not_member':
      case 'unauthorized':
      case 'guest_required':
        this.finishWith('revoked', error.code);
        return true;
      default:
        return false;
    }
  }

  async refresh(): Promise<void> {
    if (this.closed) return;
    if (this.state.status === 'ended' || this.state.status === 'revoked') return;
    const seq = (this.refreshSeq += 1);
    try {
      const result = await this.gateway.getState(this.state.room.id);
      if (this.closed || seq !== this.refreshSeq) return;
      this.applyState(result);
    } catch (error) {
      if (this.closed || seq !== this.refreshSeq) return;
      if (this.mapFatal(error)) return;
      this.patch({
        error: error instanceof RoomsException ? error : roomError('offline'),
        connection: this.state.connection === 'subscribed' ? 'polling' : this.state.connection,
      });
    }
  }

  /** Host: report current reading/listening position (throttled broadcast). */
  reportPosition(position: RoomPosition): void {
    if (this.closed) return;
    this.localPosition = position;
    if (this.isHost) {
      this.follow.reportHostPosition(position);
      this.patch({ hostPosition: position });
      this.trackPresence();
    } else {
      this.trackPresence();
    }
  }

  flushPosition(): void {
    this.follow.flushHostPosition();
  }

  /** Follower manually scrolled: pause follow, keep Resume visible. */
  handleUserScroll(): void {
    if (this.closed) return;
    this.follow.handleFollowerScroll();
  }

  resumeFollow(): void {
    if (this.closed) return;
    this.follow.setFollowing(true);
    this.patch({ following: true, followPaused: null });
  }

  pauseFollow(): void {
    if (this.closed) return;
    this.follow.setFollowing(false);
    this.patch({ following: false, followPaused: this.follow.pause });
  }

  toggleFollow(): void {
    if (this.closed) return;
    if (this.state.following) this.pauseFollow();
    else this.resumeFollow();
  }

  async addHighlight(input: AddHighlightInput): Promise<RoomHighlight> {
    const highlight = await this.gateway.addHighlight(this.state.room.id, input);
    if (this.closed) return highlight;
    this.patch({ highlights: [...this.state.highlights, highlight] });
    void this.channel?.broadcast('highlights-changed', {
      roomId: this.state.room.id,
      sessionId: this.state.sessionId,
    });
    return highlight;
  }

  async deleteHighlight(highlightId: string): Promise<void> {
    await this.gateway.deleteHighlight(this.state.room.id, highlightId);
    if (this.closed) return;
    this.patch({
      highlights: this.state.highlights.filter((item) => item.id !== highlightId),
    });
    void this.channel?.broadcast('highlights-changed', {
      roomId: this.state.room.id,
      sessionId: this.state.sessionId,
    });
  }

  async addComment(input: AddCommentInput): Promise<RoomComment> {
    const comment = await this.gateway.addComment(this.state.room.id, input);
    if (this.closed) return comment;
    this.patch({ comments: [...this.state.comments, comment] });
    void this.channel?.broadcast('comments-changed', {
      roomId: this.state.room.id,
      sessionId: this.state.sessionId,
    });
    return comment;
  }

  async deleteComment(commentId: string): Promise<void> {
    await this.gateway.deleteComment(this.state.room.id, commentId);
    if (this.closed) return;
    this.patch({
      comments: this.state.comments.map((item) =>
        item.id === commentId || item.parentId === commentId
          ? {
              ...item,
              body: item.id === commentId ? '[deleted]' : item.body,
              deleted: true,
              canDelete: false,
              isYou: false,
              authorName: '',
            }
          : item,
      ),
    });
    void this.channel?.broadcast('comments-changed', {
      roomId: this.state.room.id,
      sessionId: this.state.sessionId,
    });
  }

  async rotateInvite(): Promise<{ inviteToken: string; joinPath: string }> {
    const rotated = await this.gateway.rotateInvite(this.state.room.id);
    if (!this.closed) {
      this.patch({
        inviteToken: rotated.inviteToken,
        joinPath: rotated.joinPath,
        room: { ...this.state.room, guestAccessEnabled: true },
      });
    }
    return rotated;
  }

  async revokeInvite(): Promise<void> {
    await this.gateway.revokeInvite(this.state.room.id);
    if (this.closed) return;
    this.patch({
      inviteToken: null,
      joinPath: null,
      room: { ...this.state.room, guestAccessEnabled: false },
      guests: [],
    });
  }

  async removeGuest(guestId: string): Promise<void> {
    await this.gateway.removeGuest(this.state.room.id, guestId);
    if (this.closed) return;
    this.patch({
      guests: this.state.guests.filter((guest) => guest.id !== guestId),
      presence: this.state.presence.filter(
        (entry) => entry.role !== 'guest' || entry.sessionId !== guestId,
      ),
    });
    void this.channel?.broadcast('guest-removed', {
      roomId: this.state.room.id,
      guestId,
      sessionId: this.state.sessionId,
    });
  }

  async closeRoom(): Promise<void> {
    try {
      await this.gateway.closeRoom(this.state.room.id);
    } finally {
      if (!this.closed) {
        void this.channel?.broadcast('room-closed', {
          roomId: this.state.room.id,
          sessionId: this.state.sessionId,
        });
        this.finishWith('ended', 'room_closed');
      }
    }
  }

  private finishWith(status: RoomSessionStatus, code: RoomErrorCode): void {
    if (this.closed) return;
    this.closed = true;
    this.follow.stop();
    this.stopPolling();
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer as unknown as ReturnType<typeof setTimeout>);
      this.refreshTimer = null;
    }
    const channel = this.channel;
    this.channel = null;
    if (channel) void channel.unsubscribe();
    if (this.state.role === 'guest') {
      this.gateway.forgetGuestSession?.(this.state.room.id);
    }
    this.patch({
      status,
      connection: 'closed',
      canInteract: false,
      error: roomError(code),
      notice:
        status === 'ended'
          ? 'This room has ended. Its data was deleted.'
          : 'You no longer have access to this room.',
    });
  }

  /**
   * Leave the room view: untrack presence and close the channel. The guest
   * token is only forgotten on an explicit leave (`forgetGuest: true`) so
   * reloads and React StrictMode remounts keep the tab session alive.
   */
  leave(options: { forgetGuest?: boolean } = {}): void {
    if (this.closed) {
      if (options.forgetGuest && this.state.role === 'guest') {
        this.gateway.forgetGuestSession?.(this.state.room.id);
      }
      return;
    }
    this.closed = true;
    this.follow.stop();
    this.stopPolling();
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer as unknown as ReturnType<typeof setTimeout>);
      this.refreshTimer = null;
    }
    const channel = this.channel;
    this.channel = null;
    if (channel) void channel.unsubscribe();
    this.patch({ connection: 'closed' });
    if (options.forgetGuest === true && this.state.role === 'guest') {
      this.gateway.forgetGuestSession?.(this.state.room.id);
    }
  }

  /** Force an ended state (used by invite revocation/close detection). */
  markEnded(code: RoomErrorCode = 'room_closed'): void {
    this.finishWith(code === 'guest_revoked' ? 'revoked' : 'ended', code);
  }
}
