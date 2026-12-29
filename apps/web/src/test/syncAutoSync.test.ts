import { describe, expect, it, vi } from 'vitest';
import {
  AUTO_SYNC_INTERVAL_MS,
  SyncAutoPoller,
  type AutoSyncEnvironment,
  type AutoSyncEventTarget,
} from '../lib/sync/autoSync';

function fakeTarget() {
  const listeners = new Map<string, Set<() => void>>();
  const target: AutoSyncEventTarget = {
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  return {
    target,
    count(type?: string): number {
      if (type) return listeners.get(type)?.size ?? 0;
      let total = 0;
      for (const set of listeners.values()) total += set.size;
      return total;
    },
    fire(type: string): void {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    },
  };
}

function fakeTimersEnv() {
  const intervals = new Map<number, { callback: () => void; ms: number }>();
  let nextId = 1;
  const env: AutoSyncEnvironment = {
    window: null,
    document: null,
    setInterval(callback, ms) {
      const id = nextId++;
      intervals.set(id, { callback, ms });
      return id;
    },
    clearInterval(handle) {
      intervals.delete(handle as number);
    },
  };
  return {
    env,
    count: () => intervals.size,
    intervals: () => [...intervals.values()],
    fireAll: () => {
      for (const [, task] of [...intervals]) task.callback();
    },
  };
}

function setup(overrides: Partial<{ active: boolean; online: boolean; visible: boolean }> = {}) {
  const state = {
    active: overrides.active ?? true,
    online: overrides.online ?? true,
    visible: overrides.visible ?? true,
  };
  const windowTarget = fakeTarget();
  const documentTarget = fakeTarget();
  const timers = fakeTimersEnv();
  timers.env.window = windowTarget.target;
  timers.env.document = documentTarget.target;
  const syncNow = vi.fn();
  const onOnline = vi.fn();
  const onOffline = vi.fn();
  const poller = new SyncAutoPoller(
    {
      isActive: () => state.active,
      isOnline: () => state.online,
      isVisible: () => state.visible,
      syncNow,
      onOnline,
      onOffline,
    },
    timers.env,
  );
  return {
    poller,
    state,
    syncNow,
    onOnline,
    onOffline,
    windowTarget,
    documentTarget,
    timers,
  };
}

describe('SyncAutoPoller', () => {
  it('schedules one interval and attaches listeners once; stop removes them', () => {
    const { poller, windowTarget, documentTarget, timers, syncNow } = setup();
    expect(AUTO_SYNC_INTERVAL_MS).toBeGreaterThanOrEqual(15_000);
    expect(AUTO_SYNC_INTERVAL_MS).toBeLessThanOrEqual(30_000);

    poller.start();
    poller.start();
    expect(poller.active).toBe(true);
    expect(timers.count()).toBe(1);
    expect(timers.intervals()[0].ms).toBe(AUTO_SYNC_INTERVAL_MS);
    expect(windowTarget.count('online')).toBe(1);
    expect(windowTarget.count('offline')).toBe(1);
    expect(windowTarget.count('focus')).toBe(1);
    expect(documentTarget.count('visibilitychange')).toBe(1);
    expect(syncNow).not.toHaveBeenCalled();

    timers.fireAll();
    expect(syncNow).toHaveBeenCalledTimes(1);

    poller.stop();
    poller.stop();
    expect(poller.active).toBe(false);
    expect(timers.count()).toBe(0);
    expect(windowTarget.count()).toBe(0);
    expect(documentTarget.count()).toBe(0);

    poller.start();
    expect(timers.count()).toBe(1);
    expect(windowTarget.count('online')).toBe(1);
    expect(windowTarget.count('offline')).toBe(1);
    expect(windowTarget.count('focus')).toBe(1);
    poller.stop();
  });

  it('syncs immediately on visibility, focus, and online and pauses while hidden', () => {
    const { poller, state, windowTarget, documentTarget, timers, syncNow, onOnline, onOffline } = setup();
    poller.start();
    expect(timers.count()).toBe(1);
    expect(syncNow).not.toHaveBeenCalled();

    // Window focus triggers an immediate sync.
    windowTarget.fire('focus');
    expect(syncNow).toHaveBeenCalledTimes(1);

    // Visibility returning to visible triggers immediately.
    state.visible = false;
    documentTarget.fire('visibilitychange');
    expect(timers.count()).toBe(0);
    // Hidden focus/tick do nothing.
    windowTarget.fire('focus');
    expect(syncNow).toHaveBeenCalledTimes(1);

    state.visible = true;
    documentTarget.fire('visibilitychange');
    expect(timers.count()).toBe(1);
    expect(syncNow).toHaveBeenCalledTimes(2);

    // Online clears offline via callback and triggers an immediate sync.
    windowTarget.fire('online');
    expect(onOnline).toHaveBeenCalledTimes(1);
    expect(syncNow).toHaveBeenCalledTimes(3);

    // Offline pauses the timer and notifies the store.
    windowTarget.fire('offline');
    expect(onOffline).toHaveBeenCalledTimes(1);
    expect(timers.count()).toBe(0);
    // Online resumes it.
    windowTarget.fire('online');
    expect(timers.count()).toBe(1);
    expect(syncNow).toHaveBeenCalledTimes(4);
    poller.stop();
  });

  it('skips triggers when signed out or offline and schedules after refresh', () => {
    const { poller, state, windowTarget, documentTarget, timers, syncNow } = setup({
      active: false,
    });
    poller.start();
    expect(timers.count()).toBe(0);

    windowTarget.fire('focus');
    documentTarget.fire('visibilitychange');
    windowTarget.fire('online');
    expect(syncNow).not.toHaveBeenCalled();
    expect(timers.count()).toBe(0);

    state.active = true;
    poller.refresh();
    expect(timers.count()).toBe(1);
    documentTarget.fire('visibilitychange');
    expect(syncNow).toHaveBeenCalledTimes(1);

    // Offline status avoids scheduling and immediate triggers.
    poller.stop();
    state.online = false;
    poller.start();
    expect(timers.count()).toBe(0);
    windowTarget.fire('focus');
    expect(syncNow).toHaveBeenCalledTimes(1);

    state.online = true;
    windowTarget.fire('online');
    expect(timers.count()).toBe(1);
    expect(syncNow).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it('stops the timer if the app is hidden before the next tick', () => {
    const { poller, state, documentTarget, timers, syncNow } = setup();
    poller.start();
    expect(timers.count()).toBe(1);

    state.visible = false;
    documentTarget.fire('visibilitychange');
    expect(timers.count()).toBe(0);
    expect(syncNow).not.toHaveBeenCalled();
    poller.stop();
  });
});
