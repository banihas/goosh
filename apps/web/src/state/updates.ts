import { create } from 'zustand';
import {
  bundledAppVersion,
  createTauriUpdaterAdapter,
  errorMessage,
  isNewerVersion,
  normalizeVersion,
  readDismissedVersion,
  readLastCheck,
  safeLocalStorage,
  shouldSilentCheck,
  writeDismissedVersion,
  writeLastCheck,
  type AvailableDesktopUpdate,
  type KeyValueStorage,
  type UpdateStatus,
  type UpdaterAdapter,
} from '../lib/updates';
import { isTauriRuntime } from '../lib/platform';

export interface InitUpdatesOptions {
  isDesktop?: boolean;
  currentVersion?: string;
  adapterFactory?: () => Promise<UpdaterAdapter>;
  storage?: KeyValueStorage | null;
  now?: () => number;
}

interface UpdatesStore {
  initialized: boolean;
  supported: boolean;
  currentVersion: string;
  status: UpdateStatus;
  dismissedVersion: string | null;
  pendingUpdate: AvailableDesktopUpdate | null;
  adapter: UpdaterAdapter | null;
  storage: KeyValueStorage | null;
  now: () => number;
  init: (options?: InitUpdatesOptions) => Promise<void>;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  installAvailableUpdate: () => Promise<void>;
  restartToUpdate: () => Promise<void>;
  dismissBadge: () => void;
  _resetForTests: () => void;
}

const initialState = {
  initialized: false,
  supported: false,
  currentVersion: bundledAppVersion(),
  status: { kind: 'idle' } as UpdateStatus,
  dismissedVersion: null as string | null,
  pendingUpdate: null as AvailableDesktopUpdate | null,
  adapter: null as UpdaterAdapter | null,
  storage: null as KeyValueStorage | null,
  now: () => Date.now(),
};

export const useUpdatesStore = create<UpdatesStore>((set, get) => ({
  ...initialState,

  async init(options = {}) {
    if (get().initialized) return;
    const isDesktop = options.isDesktop ?? isTauriRuntime();
    const storage = options.storage === undefined ? safeLocalStorage() : options.storage;
    const now = options.now ?? (() => Date.now());
    set({
      initialized: true,
      supported: isDesktop,
      currentVersion: options.currentVersion ?? bundledAppVersion(),
      storage,
      now,
      dismissedVersion: readDismissedVersion(storage),
    });

    if (!isDesktop) return;

    let adapter: UpdaterAdapter;
    try {
      adapter = await (options.adapterFactory ?? createTauriUpdaterAdapter)();
    } catch (error) {
      set({
        status: { kind: 'error', message: errorMessage(error), context: 'check' },
      });
      return;
    }
    set({ adapter });

    const lastCheck = readLastCheck(storage);
    if (shouldSilentCheck(lastCheck, now())) {
      await get().checkForUpdates({ silent: true });
    }
  },

  async checkForUpdates(options = {}) {
    const { adapter, currentVersion, storage, supported } = get();
    if (!supported || !adapter) return;
    const silent = options.silent === true;
    if (!silent) set({ status: { kind: 'checking' } });

    try {
      const update = await adapter.check();
      const checkedAt = get().now();
      writeLastCheck(storage, checkedAt);
      if (update && isNewerVersion(update.version, currentVersion)) {
        const version = normalizeVersion(update.version);
        const dismissed = get().dismissedVersion;
        if (dismissed && dismissed !== version) writeDismissedVersion(storage, null);
        set({
          pendingUpdate: update,
          dismissedVersion: dismissed === version ? dismissed : null,
          status: {
            kind: 'available',
            version,
            notes: update.notes,
            date: update.date,
          },
        });
      } else {
        if (update?.close) await update.close();
        set({
          pendingUpdate: null,
          status: { kind: 'up-to-date', checkedAt },
        });
      }
    } catch (error) {
      // A silent check on launch must not interrupt the reader; the manual
      // button reports failures with the GitHub Releases fallback link.
      if (silent) {
        writeLastCheck(storage, get().now());
        set({ status: { kind: 'idle' } });
      } else {
        set({
          status: { kind: 'error', message: errorMessage(error), context: 'check' },
        });
      }
    }
  },

  async installAvailableUpdate() {
    const { adapter, pendingUpdate } = get();
    if (!adapter || !pendingUpdate) return;
    const version = normalizeVersion(pendingUpdate.version);
    set({
      status: {
        kind: 'downloading',
        version,
        downloadedBytes: 0,
        totalBytes: undefined,
      },
    });
    try {
      await pendingUpdate.downloadAndInstall((progress) => {
        const current = get().status;
        if (current.kind !== 'downloading') return;
        set({
          status: {
            kind: 'downloading',
            version,
            downloadedBytes: progress.downloadedBytes,
            totalBytes: progress.totalBytes ?? current.totalBytes,
          },
        });
      });
      set({
        pendingUpdate: null,
        status: { kind: 'ready', version },
      });
      await get().restartToUpdate();
    } catch (error) {
      set({
        status: { kind: 'error', message: errorMessage(error), context: 'install' },
      });
    }
  },

  async restartToUpdate() {
    const { adapter } = get();
    if (!adapter) return;
    try {
      await adapter.relaunch();
    } catch {
      // Keep the ready state; the UI exposes a Restart now button to retry.
    }
  },

  dismissBadge() {
    const { status, storage } = get();
    if (status.kind !== 'available') return;
    set({ dismissedVersion: status.version });
    writeDismissedVersion(storage, status.version);
  },

  _resetForTests() {
    set({ ...initialState, currentVersion: bundledAppVersion(), now: () => Date.now() });
  },
}));
