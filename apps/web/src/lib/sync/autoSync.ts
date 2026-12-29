/**
 * Visibility-aware background sync scheduler.
 *
 * While signed in and visible, polls every ~20 seconds and triggers an
 * immediate sync on visibility/focus/online transitions. Hidden windows pause
 * the timer. Listeners and timers are attached at most once and removed on
 * stop so hot reload and tests do not accumulate them.
 */

export const AUTO_SYNC_INTERVAL_MS = 20_000;

export interface AutoSyncDeps {
  /** True when sync is configured, signed in, and an engine is available. */
  isActive(): boolean;
  isOnline(): boolean;
  isVisible(): boolean;
  syncNow(): void | Promise<void>;
  onOnline?(): void;
  onOffline?(): void;
  intervalMs?: number;
}

export interface AutoSyncEventTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface AutoSyncEnvironment {
  window: AutoSyncEventTarget | null;
  document: AutoSyncEventTarget | null;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export function defaultAutoSyncEnvironment(): AutoSyncEnvironment {
  return {
    window: typeof window !== 'undefined' ? window : null,
    document: typeof document !== 'undefined' ? document : null,
    setInterval: (callback, ms) => globalThis.setInterval(callback, ms),
    clearInterval: (handle) =>
      globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
  };
}

export class SyncAutoPoller {
  private readonly deps: AutoSyncDeps;
  private readonly env: AutoSyncEnvironment;
  private readonly intervalMs: number;
  private timer: unknown = null;
  private running = false;

  constructor(
    deps: AutoSyncDeps,
    env: AutoSyncEnvironment = defaultAutoSyncEnvironment(),
  ) {
    this.deps = deps;
    this.env = env;
    this.intervalMs = deps.intervalMs ?? AUTO_SYNC_INTERVAL_MS;
  }

  get active(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.env.window?.addEventListener('online', this.handleOnline);
    this.env.window?.addEventListener('offline', this.handleOffline);
    this.env.window?.addEventListener('focus', this.handleFocus);
    this.env.document?.addEventListener(
      'visibilitychange',
      this.handleVisibilityChange,
    );
    this.refresh();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.clearTimer();
    this.env.window?.removeEventListener('online', this.handleOnline);
    this.env.window?.removeEventListener('offline', this.handleOffline);
    this.env.window?.removeEventListener('focus', this.handleFocus);
    this.env.document?.removeEventListener(
      'visibilitychange',
      this.handleVisibilityChange,
    );
  }

  /** Re-evaluates whether the periodic timer should run. */
  refresh(): void {
    if (!this.running) return;
    if (this.canPoll()) this.schedule();
    else this.clearTimer();
  }

  private canPoll(): boolean {
    return this.deps.isActive() && this.deps.isOnline() && this.deps.isVisible();
  }

  private schedule(): void {
    if (this.timer !== null) return;
    this.timer = this.env.setInterval(() => this.tick(), this.intervalMs);
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.env.clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    if (!this.canPoll()) {
      this.clearTimer();
      return;
    }
    this.trigger();
  }

  private trigger(): void {
    if (!this.running || !this.canPoll()) return;
    try {
      const result = this.deps.syncNow();
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch(() => undefined);
      }
    } catch {
      // syncNow records its own error state; polling continues.
    }
  }

  private readonly handleOnline = (): void => {
    try {
      this.deps.onOnline?.();
    } catch {
      // Connectivity observers are best effort.
    }
    this.refresh();
    this.trigger();
  };

  private readonly handleOffline = (): void => {
    try {
      this.deps.onOffline?.();
    } catch {
      // Connectivity observers are best effort.
    }
    this.clearTimer();
  };

  private readonly handleVisibilityChange = (): void => {
    if (!this.deps.isVisible()) {
      this.clearTimer();
      return;
    }
    this.refresh();
    this.trigger();
  };

  private readonly handleFocus = (): void => {
    if (!this.deps.isVisible()) return;
    this.refresh();
    this.trigger();
  };
}
