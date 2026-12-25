// Realtime room channel (Phase 8c): public Supabase channel whose topic embeds
// an unguessable, server-derived capability key (`room:<roomId>:<channelKey>`)
// returned only after an authorized join. Only ephemeral positions, presence,
// follow state, and change pings travel here — never snapshot/highlight/
// comment bodies or tokens. Change pings trigger a `room-state` refetch.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../sync/gateway';
import { presenceColorForUser } from '../collab/presence';
import { fnv1a32 } from '../hash';
import {
  ROOM_BROADCAST_EVENTS,
  type RoomBroadcastEvent,
  type RoomPosition,
  type RoomPresencePayload,
  type RoomRole,
} from './types';

export function buildRoomChannelTopic(roomId: string, channelKey: string): string {
  return `room:${roomId}:${channelKey}`;
}

export function roomSessionIdFor(seed: string): string {
  return `s${fnv1a32(seed).toString(16).padStart(8, '0')}`;
}

export function roomPresenceColor(seed: string): string {
  return presenceColorForUser(seed);
}

export type RoomRealtimeStatus =
  | 'connecting'
  | 'subscribed'
  | 'reconnecting'
  | 'closed'
  | 'error';

export interface RoomRealtimeHandlers {
  onStatus(status: RoomRealtimeStatus): void;
  onBroadcast(event: RoomBroadcastEvent, payload: Record<string, unknown>): void;
  onPresence(payloads: RoomPresencePayload[]): void;
}

export interface RoomRealtimeChannel {
  subscribe(): void;
  broadcast(event: RoomBroadcastEvent, payload: Record<string, unknown>): Promise<void>;
  track(payload: RoomPresencePayload | null): Promise<void>;
  unsubscribe(): Promise<void>;
}

export interface RoomRealtimeProvider {
  createChannel(
    topic: string,
    handlers: RoomRealtimeHandlers,
  ): RoomRealtimeChannel | null;
}

interface SupabaseChannelLike {
  on(
    type: string,
    filter: Record<string, unknown>,
    callback: (payload: unknown) => void,
  ): SupabaseChannelLike;
  subscribe(callback?: (status: string) => void): SupabaseChannelLike;
  send(message: Record<string, unknown>): Promise<unknown> | unknown;
  track(payload: Record<string, unknown>): Promise<unknown> | unknown;
  untrack(): Promise<unknown> | unknown;
  presenceState(): Record<string, unknown>;
  unsubscribe(): Promise<unknown> | unknown;
}

const MAX_POSITION_PERCENT = 100;
const MAX_EVENT_BYTES = 1024;

export function parseRoomPosition(raw: unknown): RoomPosition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const blockId = typeof record.blockId === 'string' ? record.blockId.slice(0, 120) : '';
  if (!blockId) return null;
  const mode = record.mode === 'listening' ? 'listening' : 'reading';
  const rawPercent =
    typeof record.percent === 'number' && Number.isFinite(record.percent)
      ? record.percent
      : 0;
  const percent = Math.min(MAX_POSITION_PERCENT, Math.max(0, rawPercent));
  const page =
    typeof record.page === 'number' && Number.isFinite(record.page) && record.page > 0
      ? Math.floor(record.page)
      : undefined;
  return {
    mode,
    blockId,
    percent,
    ...(page !== undefined ? { page } : {}),
  };
}

export function parseRoomPresence(raw: unknown): RoomPresencePayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const sessionId = typeof record.sessionId === 'string' ? record.sessionId : '';
  const displayName =
    typeof record.displayName === 'string' ? record.displayName.slice(0, 40) : '';
  const role = record.role as RoomRole;
  if (
    !sessionId ||
    !displayName ||
    (role !== 'host' &&
      role !== 'participant' &&
      role !== 'viewer' &&
      role !== 'guest')
  ) {
    return null;
  }
  const position = parseRoomPosition(record.position);
  if (!position) return null;
  return {
    sessionId,
    role,
    displayName,
    color:
      typeof record.color === 'string' && record.color.startsWith('var(--')
        ? record.color
        : roomPresenceColor(sessionId),
    position,
    following: record.following === true,
  };
}

export function sanitizeBroadcastPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (
      key === 'snapshot' ||
      key === 'guestToken' ||
      key === 'channelKey' ||
      key === 'token' ||
      key === 'inviteToken' ||
      key === 'body' ||
      key === 'quote' ||
      key === 'note' ||
      key === 'highlights' ||
      key === 'comments'
    ) {
      continue;
    }
    if (typeof value === 'string') safe[key] = value.slice(0, 240);
    else if (typeof value === 'number' && Number.isFinite(value)) safe[key] = value;
    else if (typeof value === 'boolean') safe[key] = value;
    else if (
      key === 'position' &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      const position = parseRoomPosition(value);
      if (position) safe.position = position;
    }
  }
  const encoded = JSON.stringify(safe);
  if (encoded.length > MAX_EVENT_BYTES) {
    return { roomId: safe.roomId, truncated: true };
  }
  return safe;
}

const realtimeTopicFor = (topic: string) => `realtime:${topic}`;

function waitMs(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/**
 * RealtimeClient.channel(topic) reuses any existing channel with the same
 * topic, and adding presence/broadcast callbacks after subscribe() throws.
 * React StrictMode (and fast route remounts) re-run effects before the old
 * channel's async leave completes, so creation waits until the previous
 * channel is removed before binding callbacks. Broadcasts/tracks queued
 * meanwhile are replayed once ready.
 */
class SupabaseRoomRealtimeChannel implements RoomRealtimeChannel {
  private readonly client: SupabaseClient;
  private readonly topic: string;
  private readonly handlers: RoomRealtimeHandlers;
  private raw: SupabaseChannelLike | null = null;
  private subscribeRequested = false;
  private closed = false;
  private pendingTrack: RoomPresencePayload | null = null;
  private hasPendingTrack = false;
  private pendingBroadcasts: Array<{
    event: RoomBroadcastEvent;
    payload: Record<string, unknown>;
  }> = [];

  constructor(client: SupabaseClient, topic: string, handlers: RoomRealtimeHandlers) {
    this.client = client;
    this.topic = topic;
    this.handlers = handlers;
    void this.initialize();
  }

  private async initialize(): Promise<void> {
    try {
      const realtimeTopic = realtimeTopicFor(this.topic);
      const deadline = Date.now() + 2500;
      while (!this.closed) {
        const existing = this.client
          .getChannels()
          .filter((channel) => channel.topic === realtimeTopic);
        if (existing.length === 0) break;
        for (const channel of existing) {
          try {
            void this.client.removeChannel(channel);
          } catch {
            // fall through to the next wait cycle
          }
        }
        if (Date.now() >= deadline) break;
        await waitMs(25);
      }
      if (this.closed) return;
      const raw = this.client.channel(this.topic, {
        config: {
          private: false,
          broadcast: { self: false },
          presence: { key: this.topic },
        },
      }) as unknown as SupabaseChannelLike;
      for (const event of ROOM_BROADCAST_EVENTS) {
        raw.on('broadcast', { event }, (message) => {
          let payload: unknown = message;
          if (message && typeof message === 'object' && !Array.isArray(message)) {
            if ('payload' in message) payload = message.payload;
          }
          const record =
            payload && typeof payload === 'object' && !Array.isArray(payload)
              ? (payload as Record<string, unknown>)
              : {};
          this.handlers.onBroadcast(event, record);
        });
      }
      raw.on('presence', { event: 'sync' }, () => {
        const state = raw.presenceState();
        const list: RoomPresencePayload[] = [];
        for (const entries of Object.values(state)) {
          if (!Array.isArray(entries)) continue;
          for (const entry of entries) {
            const parsed = parseRoomPresence(entry);
            if (parsed) list.push(parsed);
          }
        }
        this.handlers.onPresence(list);
      });
      this.raw = raw;
      if (this.hasPendingTrack) {
        this.hasPendingTrack = false;
        const pending = this.pendingTrack;
        this.pendingTrack = null;
        await this.sendTrack(pending);
      }
      const queued = this.pendingBroadcasts;
      this.pendingBroadcasts = [];
      for (const item of queued) await this.sendBroadcast(item.event, item.payload);
      if (this.subscribeRequested) this.doSubscribe();
    } catch {
      if (!this.closed) this.handlers.onStatus('error');
    }
  }

  private doSubscribe(): void {
    const raw = this.raw;
    if (!raw) return;
    raw.subscribe((status) => {
      if (this.closed) return;
      const normalized = status.toUpperCase();
      if (normalized === 'SUBSCRIBED') this.handlers.onStatus('subscribed');
      else if (normalized === 'CHANNEL_ERROR' || normalized === 'TIMED_OUT') {
        this.handlers.onStatus('error');
      } else if (normalized === 'CLOSED') this.handlers.onStatus('closed');
      else if (normalized === 'JOINING' || normalized === 'RECONNECTING') {
        this.handlers.onStatus('reconnecting');
      }
    });
  }

  subscribe(): void {
    this.subscribeRequested = true;
    this.doSubscribe();
  }

  private async sendBroadcast(
    event: RoomBroadcastEvent,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.raw) return;
    try {
      await this.raw.send({
        type: 'broadcast',
        event,
        payload: sanitizeBroadcastPayload(payload),
      });
    } catch {
      // Realtime is ephemeral; state polling covers missed pings.
    }
  }

  async broadcast(
    event: RoomBroadcastEvent,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (this.closed) return;
    if (!this.raw) {
      if (this.pendingBroadcasts.length < 8) {
        this.pendingBroadcasts.push({ event, payload });
      }
      return;
    }
    await this.sendBroadcast(event, payload);
  }

  private async sendTrack(payload: RoomPresencePayload | null): Promise<void> {
    if (!this.raw) return;
    try {
      if (payload) {
        await this.raw.track(payload as unknown as Record<string, unknown>);
      } else {
        await this.raw.untrack();
      }
    } catch {
      // Presence is ephemeral.
    }
  }

  async track(payload: RoomPresencePayload | null): Promise<void> {
    if (this.closed) return;
    if (!this.raw) {
      this.pendingTrack = payload;
      this.hasPendingTrack = true;
      return;
    }
    await this.sendTrack(payload);
  }

  async unsubscribe(): Promise<void> {
    this.closed = true;
    this.pendingBroadcasts = [];
    this.hasPendingTrack = false;
    const raw = this.raw;
    this.raw = null;
    if (!raw) return;
    try {
      await raw.untrack();
    } catch {
      // ignore
    }
    try {
      await raw.unsubscribe();
    } catch {
      // ignore
    }
  }
}

export class SupabaseRoomRealtimeProvider implements RoomRealtimeProvider {
  createChannel(
    topic: string,
    handlers: RoomRealtimeHandlers,
  ): RoomRealtimeChannel | null {
    const client = getSupabaseClient();
    if (!client) return null;
    return new SupabaseRoomRealtimeChannel(client, topic, handlers);
  }
}

let roomRealtimeProvider: RoomRealtimeProvider | null = null;

export function getRoomRealtimeProvider(): RoomRealtimeProvider {
  if (!roomRealtimeProvider) roomRealtimeProvider = new SupabaseRoomRealtimeProvider();
  return roomRealtimeProvider;
}

export function setRoomRealtimeProviderForTests(
  provider: RoomRealtimeProvider | null,
): void {
  roomRealtimeProvider = provider;
}

export function resetRoomRealtimeProviderForTests(): void {
  roomRealtimeProvider = null;
}
