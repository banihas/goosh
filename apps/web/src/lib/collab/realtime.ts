import { getSupabaseClient } from '../sync/gateway';
import { parsePresencePayload } from './presence';
import type { SharedPresencePayload } from './types';

export type SharedRealtimeStatus = 'subscribed' | 'reconnecting' | 'closed' | 'error';

export interface SharedRealtimeHandlers {
  onStatus(status: SharedRealtimeStatus): void;
  onBroadcast(event: string, payload: unknown): void;
  onPresence(payloads: SharedPresencePayload[]): void;
}

export interface SharedRealtimeChannel {
  subscribe(): void;
  broadcast(event: string, payload: Record<string, unknown>): Promise<void>;
  track(payload: SharedPresencePayload | null): Promise<void>;
  unsubscribe(): Promise<void>;
}

export interface SharedRealtimeProvider {
  createChannel(topic: string, handlers: SharedRealtimeHandlers): SharedRealtimeChannel | null;
}

export function buildSharedNoteTopic(workspaceId: string, noteId: string): string {
  return `workspace:${workspaceId}:note:${noteId}`;
}

const BROADCAST_EVENTS = [
  'sync-request',
  'sync-reply',
  'update',
  'title',
  'comments-changed',
] as const;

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

class SupabaseSharedRealtimeChannel implements SharedRealtimeChannel {
  private readonly channel: SupabaseChannelLike;
  private readonly handlers: SharedRealtimeHandlers;

  constructor(channel: SupabaseChannelLike, handlers: SharedRealtimeHandlers) {
    this.channel = channel;
    this.handlers = handlers;
  }

  subscribe(): void {
    this.channel.subscribe((status) => {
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

  async broadcast(event: string, payload: Record<string, unknown>): Promise<void> {
    try {
      await this.channel.send({ type: 'broadcast', event, payload });
    } catch {
      // Realtime is best-effort; RPC sync + queue retry cover loss.
    }
  }

  async track(payload: SharedPresencePayload | null): Promise<void> {
    try {
      if (payload) {
        await this.channel.track(payload as unknown as Record<string, unknown>);
      } else {
        await this.channel.untrack();
      }
    } catch {
      // Presence is ephemeral.
    }
  }

  async unsubscribe(): Promise<void> {
    try {
      await this.channel.untrack();
    } catch {
      // ignore
    }
    try {
      await this.channel.unsubscribe();
    } catch {
      // ignore
    }
  }
}

export class SupabaseSharedRealtimeProvider implements SharedRealtimeProvider {
  createChannel(
    topic: string,
    handlers: SharedRealtimeHandlers,
  ): SharedRealtimeChannel | null {
    const client = getSupabaseClient();
    if (!client) return null;
    const raw = client.channel(topic, {
      config: {
        private: true,
        broadcast: { self: false },
        presence: { key: topic },
      },
    }) as unknown as SupabaseChannelLike;
    for (const event of BROADCAST_EVENTS) {
      raw.on('broadcast', { event }, (message) => {
        let payload: unknown = message;
        if (message && typeof message === 'object' && !Array.isArray(message)) {
          if ('payload' in message) payload = message.payload;
        }
        handlers.onBroadcast(event, payload);
      });
    }
    raw.on('presence', { event: 'sync' }, () => {
      const state = raw.presenceState();
      const list: SharedPresencePayload[] = [];
      for (const entries of Object.values(state)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          const parsed = parsePresencePayload(entry);
          if (parsed) list.push(parsed);
        }
      }
      handlers.onPresence(list);
    });
    return new SupabaseSharedRealtimeChannel(raw, handlers);
  }
}

let realtimeProvider: SharedRealtimeProvider | null = null;

export function getSharedRealtimeProvider(): SharedRealtimeProvider {
  if (!realtimeProvider) realtimeProvider = new SupabaseSharedRealtimeProvider();
  return realtimeProvider;
}

export function setSharedRealtimeProviderForTests(
  provider: SharedRealtimeProvider | null,
): void {
  realtimeProvider = provider;
}

export function resetSharedRealtimeProviderForTests(): void {
  realtimeProvider = null;
}
