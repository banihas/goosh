import type { NarrationState } from '../../types';

export interface MediaSessionActionHandlers {
  play: () => void;
  pause: () => void;
  stop: () => void;
  next: () => void;
  previous: () => void;
  seekTo: (positionMs: number) => void;
  seekBy: (offsetMs: number) => void;
}

export interface MediaSessionLike {
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  setActionHandler: (
    action: MediaSessionAction,
    handler: MediaSessionActionHandler | null,
  ) => void;
  setPositionState?: (state?: MediaPositionState) => void;
}

export interface MediaSessionControllerOptions {
  session?: MediaSessionLike | null;
  handlers: MediaSessionActionHandlers;
  coverDataUrl?: string | null;
  iconsBaseUrl?: string;
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
  released?: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
}

function defaultSession(): MediaSessionLike | null {
  if (typeof navigator === 'undefined') return null;
  if (!('mediaSession' in navigator)) return null;
  const session = navigator.mediaSession;
  if (!session) return null;
  return session as unknown as MediaSessionLike;
}

export class MediaSessionController {
  private session: MediaSessionLike | null;
  private handlers: MediaSessionActionHandlers;
  private iconsBaseUrl: string;
  private coverDataUrl: string | null;
  private lastMetadataKey = '';
  private lastPlaybackState: MediaSessionPlaybackState = 'none';
  private lastPositionMs: number | null = null;
  private lastDurationMs: number | null = null;
  private lastRate: number | null = null;
  private wakeLock: WakeLockSentinelLike | null = null;
  private wakeLockWanted = false;
  private visibilityHandler: (() => void) | null = null;

  constructor(options: MediaSessionControllerOptions) {
    this.session = options.session === undefined ? defaultSession() : options.session;
    this.handlers = options.handlers;
    this.iconsBaseUrl = options.iconsBaseUrl ?? '';
    this.coverDataUrl = options.coverDataUrl ?? null;
    this.bindActions();
    this.bindWakeLock();
  }

  private bindActions(): void {
    const session = this.session;
    if (!session) return;
    const safe = (fn: () => void) => {
      try {
        fn();
      } catch {
        // Media keys should never crash narration.
      }
    };
    safe(() => session.setActionHandler('play', () => safe(this.handlers.play)));
    safe(() => session.setActionHandler('pause', () => safe(this.handlers.pause)));
    safe(() => session.setActionHandler('stop', () => safe(this.handlers.stop)));
    safe(() => session.setActionHandler('nexttrack', () => safe(this.handlers.next)));
    safe(() =>
      session.setActionHandler('previoustrack', () => safe(this.handlers.previous)),
    );
    safe(() =>
      session.setActionHandler('seekto', (details) => {
        const time = readDetailNumber(details, 'seekTime');
        if (time !== null) safe(() => this.handlers.seekTo(Math.round(time * 1000)));
      }),
    );
    safe(() =>
      session.setActionHandler('seekbackward', (details) => {
        const offset = readDetailNumber(details, 'seekOffset') ?? 10;
        safe(() => this.handlers.seekBy(-Math.round(offset * 1000)));
      }),
    );
    safe(() =>
      session.setActionHandler('seekforward', (details) => {
        const offset = readDetailNumber(details, 'seekOffset') ?? 10;
        safe(() => this.handlers.seekBy(Math.round(offset * 1000)));
      }),
    );
  }

  private bindWakeLock(): void {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    this.visibilityHandler = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        if (this.wakeLockWanted) void this.requestWakeLock();
      }
    };
    try {
      document.addEventListener('visibilitychange', this.visibilityHandler);
    } catch {
      // Ignore non-DOM test environments.
    }
  }

  private async requestWakeLock(): Promise<void> {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    if (this.wakeLock) return;
    try {
      const wakeLock = (navigator as unknown as {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      }).wakeLock;
      if (!wakeLock) return;
      const sentinel = await wakeLock.request('screen');
      this.wakeLock = sentinel;
      const release = () => {
        if (this.wakeLock === sentinel) this.wakeLock = null;
      };
      sentinel.addEventListener?.('release', release);
    } catch {
      // Wakelock refusals are non-fatal.
    }
  }

  private async releaseWakeLock(): Promise<void> {
    const current = this.wakeLock;
    this.wakeLock = null;
    if (!current) return;
    try {
      await current.release();
    } catch {
      // Ignore.
    }
  }

  private setWakeLockWanted(wanted: boolean): void {
    this.wakeLockWanted = wanted;
    if (wanted) void this.requestWakeLock();
    else void this.releaseWakeLock();
  }

  setCover(coverDataUrl: string | null): void {
    this.coverDataUrl = coverDataUrl;
    this.lastMetadataKey = '';
  }

  update(state: NarrationState): void {
    const session = this.session;
    if (!session) return;
    const active = Boolean(state.documentId);
    if (!active) {
      if (this.lastMetadataKey !== '') {
        session.metadata = null;
        this.lastMetadataKey = '';
      }
      if (this.lastPlaybackState !== 'none') {
        session.playbackState = 'none';
        this.lastPlaybackState = 'none';
      }
      this.clearPositionState();
      this.setWakeLockWanted(false);
      return;
    }

    const chapter = state.chapterTitle?.trim() ?? '';
    const book = state.bookTitle?.trim() || 'Goosh';
    const title = chapter || book;
    const artist = state.voiceModelLabel || 'Goosh narration';
    const album = book;
    const metadataKey = `${title}\u0000${artist}\u0000${album}\u0000${this.coverDataUrl ?? ''}`;
    if (metadataKey !== this.lastMetadataKey && typeof MediaMetadata !== 'undefined') {
      try {
        const artwork: MediaImage[] = [];
        if (this.coverDataUrl) {
          artwork.push({
            src: this.coverDataUrl,
            sizes: '512x512',
            type: this.coverDataUrl.startsWith('data:image/png')
              ? 'image/png'
              : 'image/jpeg',
          });
        }
        const base = this.iconsBaseUrl || (typeof document !== 'undefined' ? document.baseURI : '');
        const resolve = (path: string) => {
          try {
            return new URL(path, base).toString();
          } catch {
            return `/${path}`;
          }
        };
        artwork.push(
          { src: resolve('icons/Icon-192.png'), sizes: '192x192', type: 'image/png' },
          { src: resolve('icons/Icon-512.png'), sizes: '512x512', type: 'image/png' },
        );
        session.metadata = new MediaMetadata({ title, artist, album, artwork });
        this.lastMetadataKey = metadataKey;
      } catch {
        // Ignore metadata failures.
      }
    }

    const playbackState: MediaSessionPlaybackState =
      state.status === 'playing' || state.status === 'buffering'
        ? 'playing'
        : state.status === 'paused' || state.status === 'error'
          ? 'paused'
          : 'none';
    if (playbackState !== this.lastPlaybackState) {
      try {
        session.playbackState = playbackState;
      } catch {
        // Ignore.
      }
      this.lastPlaybackState = playbackState;
    }
    this.setWakeLockWanted(playbackState === 'playing');

    if (session.setPositionState) {
      const durationMs = state.durationMs;
      if (!durationMs || durationMs <= 0) {
        this.clearPositionState();
      } else {
        const positionMs = Math.min(Math.max(0, state.positionMs), durationMs);
        const rate = state.rate > 0 && Number.isFinite(state.rate) ? state.rate : 1;
        const shouldUpdate =
          this.lastPositionMs === null ||
          this.lastDurationMs !== durationMs ||
          this.lastRate !== rate ||
          Math.abs(positionMs - this.lastPositionMs) >= 250;
        if (shouldUpdate) {
          try {
            session.setPositionState({
              duration: durationMs / 1000,
              position: positionMs / 1000,
              playbackRate: rate,
            });
          } catch {
            // Ignore position-state failures.
          }
          this.lastPositionMs = positionMs;
          this.lastDurationMs = durationMs;
          this.lastRate = rate;
        }
      }
    }
  }

  private clearPositionState(): void {
    if (!this.session?.setPositionState) return;
    try {
      this.session.setPositionState();
    } catch {
      // Ignore.
    }
    this.lastPositionMs = null;
    this.lastDurationMs = null;
    this.lastRate = null;
  }

  dispose(): void {
    this.setWakeLockWanted(false);
    if (this.visibilityHandler) {
      try {
        document.removeEventListener('visibilitychange', this.visibilityHandler);
      } catch {
        // Ignore.
      }
      this.visibilityHandler = null;
    }
    const session = this.session;
    if (session) {
      try {
        session.metadata = null;
        session.playbackState = 'none';
        for (const action of [
          'play',
          'pause',
          'stop',
          'nexttrack',
          'previoustrack',
          'seekto',
          'seekbackward',
          'seekforward',
        ] as MediaSessionAction[]) {
          session.setActionHandler(action, null);
        }
      } catch {
        // Ignore.
      }
    }
    this.session = null;
  }
}

function readDetailNumber(details: MediaSessionActionDetails, key: string): number | null {
  if (!details || typeof details !== 'object') return null;
  if (!(key in details)) return null;
  const value = (details as unknown as Record<string, unknown>)[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}
