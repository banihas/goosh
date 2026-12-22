import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  compareVersions,
  downloadPercent,
  formatBytes,
  isNewerVersion,
  normalizeVersion,
  readDismissedVersion,
  readLastCheck,
  shouldSilentCheck,
  type AvailableDesktopUpdate,
  type KeyValueStorage,
  type UpdaterAdapter,
} from '../lib/updates';
import { useUpdatesStore } from '../state/updates';

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function fakeUpdate(overrides: Partial<AvailableDesktopUpdate> = {}): AvailableDesktopUpdate {
  return {
    version: '0.2.0',
    notes: 'Faster imports and fixes.',
    date: '2026-12-22T00:00:00Z',
    downloadAndInstall: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    ...overrides,
  };
}

interface FakeAdapter extends UpdaterAdapter {
  check: Mock<UpdaterAdapter['check']>;
  relaunch: Mock<UpdaterAdapter['relaunch']>;
}

function fakeAdapter(update: AvailableDesktopUpdate | null): FakeAdapter {
  return {
    check: vi.fn(async () => update),
    relaunch: vi.fn(async () => {}),
  };
}

beforeEach(() => {
  useUpdatesStore.getState()._resetForTests();
});

describe('version comparison', () => {
  it('compares semantic versions including v prefixes and build metadata', () => {
    expect(compareVersions('0.2.0', '0.1.0')).toBeGreaterThan(0);
    expect(compareVersions('v0.1.0', '0.1.0')).toBe(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0+build.7')).toBe(0);
    expect(compareVersions('1.0.0', '1.0')).toBe(0);
    expect(compareVersions('0.2.0-beta.1', '0.2.0')).toBeLessThan(0);
    expect(compareVersions('0.2.0-beta.2', '0.2.0-beta.1')).toBeGreaterThan(0);
    expect(compareVersions('0.2.0-beta.10', '0.2.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('0.2.0-rc.1', '0.2.0-beta.9')).toBeGreaterThan(0);
    expect(compareVersions('not-a-version', '0.1.0')).toBe(0);
  });

  it('treats only strictly newer valid versions as updates', () => {
    expect(isNewerVersion('v0.2.0', '0.1.0')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.1.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.2.0-beta.1', '0.1.0')).toBe(true);
    expect(isNewerVersion('0.2.0-beta.1', '0.2.0')).toBe(false);
    expect(isNewerVersion('garbage', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.1.0', 'garbage')).toBe(true);
    expect(normalizeVersion(' v1.2.3 ')).toBe('1.2.3');
  });
});

describe('update check cadence and formatting', () => {
  it('runs the silent check at most once per 24h', () => {
    const now = 1_800_000_000_000;
    expect(shouldSilentCheck(null, now)).toBe(true);
    expect(shouldSilentCheck(now - 60_000, now)).toBe(false);
    expect(shouldSilentCheck(now - 24 * 60 * 60 * 1000 + 1, now)).toBe(false);
    expect(shouldSilentCheck(now - 24 * 60 * 60 * 1000, now)).toBe(true);
    expect(shouldSilentCheck(now + 60_000, now)).toBe(true);
  });

  it('formats byte progress and percentages', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(downloadPercent({ downloadedBytes: 50, totalBytes: 200 })).toBe(25);
    expect(downloadPercent({ downloadedBytes: 50 })).toBeNull();
    expect(downloadPercent({ downloadedBytes: 500, totalBytes: 200 })).toBe(100);
  });
});

describe('desktop updater state machine', () => {
  it('silently checks on launch, reports an available update, and persists cadence', async () => {
    const storage = memoryStorage();
    const update = fakeUpdate();
    const adapter = fakeAdapter(update);
    const now = 1_800_000_000_000;

    await useUpdatesStore.getState().init({
      isDesktop: true,
      currentVersion: '0.1.0',
      adapterFactory: async () => adapter,
      storage,
      now: () => now,
    });

    expect(adapter.check).toHaveBeenCalledTimes(1);
    const state = useUpdatesStore.getState();
    expect(state.supported).toBe(true);
    expect(state.status).toMatchObject({
      kind: 'available',
      version: '0.2.0',
      notes: 'Faster imports and fixes.',
    });
    expect(state.pendingUpdate).toBe(update);
    expect(readLastCheck(storage)).toBe(now);
    expect(state.dismissedVersion).toBeNull();

    // A second init in the same process is a no-op.
    await useUpdatesStore.getState().init({
      isDesktop: true,
      currentVersion: '0.1.0',
      adapterFactory: async () => adapter,
      storage,
      now: () => now,
    });
    expect(adapter.check).toHaveBeenCalledTimes(1);
  });

  it('skips the silent check when the last check is recent and respects dismissed versions', async () => {
    const now = 1_800_000_000_000;
    const storage = memoryStorage({
      'goosh.update.lastCheckAt': String(now - 60_000),
      'goosh.update.dismissedVersion': '0.2.0',
    });
    const adapter = fakeAdapter(fakeUpdate());

    await useUpdatesStore.getState().init({
      isDesktop: true,
      currentVersion: '0.1.0',
      adapterFactory: async () => adapter,
      storage,
      now: () => now,
    });
    expect(adapter.check).not.toHaveBeenCalled();
    expect(useUpdatesStore.getState().status).toEqual({ kind: 'idle' });
    expect(readDismissedVersion(storage)).toBe('0.2.0');

    // A manual check reports the update and keeps the same-version dismissal.
    await useUpdatesStore.getState().checkForUpdates();
    expect(useUpdatesStore.getState().status).toMatchObject({ kind: 'available', version: '0.2.0' });
    expect(useUpdatesStore.getState().dismissedVersion).toBe('0.2.0');
  });

  it('clears dismissal when a newer version than the dismissed one appears', async () => {
    const now = 1_800_000_000_000;
    const storage = memoryStorage({
      'goosh.update.lastCheckAt': String(now),
      'goosh.update.dismissedVersion': '0.2.0',
    });
    const adapter = fakeAdapter(fakeUpdate({ version: '0.3.0' }));
    await useUpdatesStore.getState().init({
      isDesktop: true,
      currentVersion: '0.1.0',
      adapterFactory: async () => adapter,
      storage,
      now: () => now,
    });
    await useUpdatesStore.getState().checkForUpdates();
    expect(useUpdatesStore.getState().dismissedVersion).toBeNull();
    expect(readDismissedVersion(storage)).toBeNull();
    expect(useUpdatesStore.getState().status).toMatchObject({ kind: 'available', version: '0.3.0' });
  });

  it('reports up to date and disposes the unused update resource', async () => {
    const storage = memoryStorage();
    const update = fakeUpdate({ version: '0.1.0' });
    const adapter = fakeAdapter(update);
    await useUpdatesStore.getState().init({
      isDesktop: true,
      currentVersion: '0.1.0',
      adapterFactory: async () => adapter,
      storage,
    });
    expect(update.close).toHaveBeenCalledTimes(1);
    expect(useUpdatesStore.getState().status).toMatchObject({ kind: 'up-to-date' });
    expect(useUpdatesStore.getState().pendingUpdate).toBeNull();
  });

  it('downloads with progress, becomes ready, then relaunches', async () => {
    const storage = memoryStorage();
    const observed: Array<{ kind: string; downloadedBytes?: number; totalBytes?: number }> = [];
    const update = fakeUpdate({
      downloadAndInstall: vi.fn(async (onProgress) => {
        onProgress({ downloadedBytes: 0, totalBytes: 1000 });
        onProgress({ downloadedBytes: 400, totalBytes: 1000 });
        const current = useUpdatesStore.getState().status;
        observed.push(
          current.kind === 'downloading'
            ? {
                kind: current.kind,
                downloadedBytes: current.downloadedBytes,
                totalBytes: current.totalBytes,
              }
            : { kind: current.kind },
        );
        onProgress({ downloadedBytes: 1000, totalBytes: 1000 });
      }),
    });
    const adapter = fakeAdapter(update);
    await useUpdatesStore.getState().init({
      isDesktop: true,
      currentVersion: '0.1.0',
      adapterFactory: async () => adapter,
      storage,
    });

    await useUpdatesStore.getState().installAvailableUpdate();

    expect(observed).toEqual([{ kind: 'downloading', downloadedBytes: 400, totalBytes: 1000 }]);
    expect(adapter.relaunch).toHaveBeenCalledTimes(1);
    expect(useUpdatesStore.getState().status).toEqual({ kind: 'ready', version: '0.2.0' });
    expect(useUpdatesStore.getState().pendingUpdate).toBeNull();
  });

  it('surfaces install errors and keeps the pending update for retry', async () => {
    const storage = memoryStorage();
    const update = fakeUpdate({
      downloadAndInstall: vi.fn(async () => {
        throw new Error('network dropped');
      }),
    });
    const adapter = fakeAdapter(update);
    await useUpdatesStore.getState().init({
      isDesktop: true,
      currentVersion: '0.1.0',
      adapterFactory: async () => adapter,
      storage,
    });
    await useUpdatesStore.getState().installAvailableUpdate();
    expect(adapter.relaunch).not.toHaveBeenCalled();
    expect(useUpdatesStore.getState().status).toEqual({
      kind: 'error',
      message: 'network dropped',
      context: 'install',
    });
    expect(useUpdatesStore.getState().pendingUpdate).toBe(update);
  });

  it('keeps silent check errors quiet but reports manual check errors', async () => {
    const storage = memoryStorage();
    const adapter: UpdaterAdapter = {
      check: vi.fn(async () => {
        throw new Error('404 latest.json missing');
      }),
      relaunch: vi.fn(async () => {}),
    };
    const now = 1_800_000_000_000;
    await useUpdatesStore.getState().init({
      isDesktop: true,
      currentVersion: '0.1.0',
      adapterFactory: async () => adapter,
      storage,
      now: () => now,
    });
    expect(useUpdatesStore.getState().status).toEqual({ kind: 'idle' });
    expect(readLastCheck(storage)).toBe(now);

    await useUpdatesStore.getState().checkForUpdates();
    expect(useUpdatesStore.getState().status).toEqual({
      kind: 'error',
      message: '404 latest.json missing',
      context: 'check',
    });
  });

  it('dismisses the badge for the available version only', async () => {
    const storage = memoryStorage();
    const adapter = fakeAdapter(fakeUpdate());
    await useUpdatesStore.getState().init({
      isDesktop: true,
      currentVersion: '0.1.0',
      adapterFactory: async () => adapter,
      storage,
    });
    useUpdatesStore.getState().dismissBadge();
    expect(useUpdatesStore.getState().dismissedVersion).toBe('0.2.0');
    expect(readDismissedVersion(storage)).toBe('0.2.0');
  });

  it('does not load the Tauri adapter in a plain browser', async () => {
    const factory = vi.fn(async () => fakeAdapter(null));
    await useUpdatesStore.getState().init({
      isDesktop: false,
      currentVersion: '0.1.0',
      adapterFactory: factory,
      storage: memoryStorage(),
    });
    expect(factory).not.toHaveBeenCalled();
    expect(useUpdatesStore.getState().supported).toBe(false);
    expect(useUpdatesStore.getState().status).toEqual({ kind: 'idle' });
  });
});
