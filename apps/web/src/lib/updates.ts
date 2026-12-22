/**
 * Desktop (Tauri) in-app updates and the shared update state helpers.
 *
 * The Tauri plugins are loaded lazily from `createTauriUpdaterAdapter()` so
 * plain browser builds and unit tests never touch Tauri internals.
 */

export const RELEASES_LATEST_URL = 'https://github.com/banihas/goosh/releases/latest';

/** Version compiled into the web bundle from `apps/web/package.json`. */
export function bundledAppVersion(): string {
  return typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '0.0.0';
}
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const UPDATE_LAST_CHECK_KEY = 'goosh.update.lastCheckAt';
export const UPDATE_DISMISSED_KEY = 'goosh.update.dismissedVersion';

export interface UpdateInfo {
  version: string;
  notes?: string;
  date?: string;
}

export interface DownloadProgress {
  downloadedBytes: number;
  totalBytes?: number;
}

export interface AvailableDesktopUpdate extends UpdateInfo {
  downloadAndInstall(onProgress: (progress: DownloadProgress) => void): Promise<void>;
  close?: () => Promise<void>;
}

export interface UpdaterAdapter {
  check(): Promise<AvailableDesktopUpdate | null>;
  relaunch(): Promise<void>;
}

export type UpdateStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; checkedAt: number }
  | { kind: 'available'; version: string; notes?: string; date?: string }
  | {
      kind: 'downloading';
      version: string;
      downloadedBytes: number;
      totalBytes?: number;
    }
  | { kind: 'ready'; version: string }
  | { kind: 'error'; message: string; context: 'check' | 'install' };

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function safeLocalStorage(): KeyValueStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

interface ParsedVersion {
  core: number[];
  prerelease: string[];
}

function parseVersion(raw: string): ParsedVersion | null {
  const trimmed = raw.trim().replace(/^v/i, '').split('+')[0] ?? '';
  const [corePart, ...preParts] = trimmed.split('-');
  if (!corePart) return null;
  const core = corePart.split('.').map((part) => Number(part));
  if (core.length === 0 || core.some((part) => !Number.isInteger(part) || part < 0)) {
    return null;
  }
  const prerelease = preParts.length > 0 ? preParts.join('-').split('.') : [];
  return { core, prerelease };
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      return Number(left) < Number(right) ? -1 : 1;
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

/** Compares two semantic versions (with optional leading `v`). Returns 0 for
 * unparseable input so callers never mistake garbage for an update. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  const length = Math.max(left.core.length, right.core.length);
  for (let index = 0; index < length; index += 1) {
    const l = left.core[index] ?? 0;
    const r = right.core[index] ?? 0;
    if (l !== r) return l < r ? -1 : 1;
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const parsedCandidate = parseVersion(candidate);
  if (!parsedCandidate) return false;
  const parsedCurrent = parseVersion(current);
  if (!parsedCurrent) return true;
  return compareVersions(candidate, current) > 0;
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

export function shouldSilentCheck(
  lastCheckAt: number | null,
  now: number,
  intervalMs = UPDATE_CHECK_INTERVAL_MS,
): boolean {
  if (lastCheckAt === null || !Number.isFinite(lastCheckAt) || lastCheckAt <= 0) {
    return true;
  }
  if (lastCheckAt > now) return true;
  return now - lastCheckAt >= intervalMs;
}

export function readLastCheck(storage: KeyValueStorage | null): number | null {
  if (!storage) return null;
  const raw = storage.getItem(UPDATE_LAST_CHECK_KEY);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function writeLastCheck(storage: KeyValueStorage | null, value: number): void {
  storage?.setItem(UPDATE_LAST_CHECK_KEY, String(value));
}

export function readDismissedVersion(storage: KeyValueStorage | null): string | null {
  if (!storage) return null;
  const value = storage.getItem(UPDATE_DISMISSED_KEY);
  return value && value.trim() ? value.trim() : null;
}

export function writeDismissedVersion(
  storage: KeyValueStorage | null,
  version: string | null,
): void {
  if (!storage) return;
  if (!version) storage.removeItem(UPDATE_DISMISSED_KEY);
  else storage.setItem(UPDATE_DISMISSED_KEY, version);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function downloadPercent(progress: DownloadProgress): number | null {
  if (!progress.totalBytes || progress.totalBytes <= 0) return null;
  const ratio = progress.downloadedBytes / progress.totalBytes;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    for (const key of ['message', 'error', 'reason']) {
      if (typeof record[key] === 'string' && record[key]) return record[key] as string;
    }
  }
  return 'Something went wrong while updating.';
}

interface TauriDownloadEvent {
  event: 'Started' | 'Progress' | 'Finished';
  data?: { contentLength?: number; chunkLength?: number };
}

/** Loads the Tauri updater/process plugins lazily and adapts them to the
 * updater state machine. Never call this outside a Tauri runtime. */
export async function createTauriUpdaterAdapter(): Promise<UpdaterAdapter> {
  const [updater, processPlugin] = await Promise.all([
    import('@tauri-apps/plugin-updater'),
    import('@tauri-apps/plugin-process'),
  ]);

  return {
    async check() {
      const update = await updater.check();
      if (!update) return null;
      return {
        version: update.version,
        notes: update.body,
        date: update.date,
        async downloadAndInstall(onProgress) {
          let downloadedBytes = 0;
          let totalBytes: number | undefined;
          await update.downloadAndInstall((event: TauriDownloadEvent) => {
            if (event.event === 'Started') {
              totalBytes = event.data?.contentLength;
              onProgress({ downloadedBytes, totalBytes });
            } else if (event.event === 'Progress') {
              downloadedBytes += event.data?.chunkLength ?? 0;
              onProgress({ downloadedBytes, totalBytes });
            } else {
              onProgress({ downloadedBytes, totalBytes });
            }
          });
        },
        async close() {
          try {
            await update.close();
          } catch {
            // Releasing the resource is best-effort.
          }
        },
      };
    },
    async relaunch() {
      await processPlugin.relaunch();
    },
  };
}
