// Follow engine + position throttle for Goosh co-reading rooms (Phase 8c).
// The host broadcasts reading/listening positions (throttled ~200 ms with a
// trailing flush). Followers scroll to the host's block/percent with reduced
// motion respected; manual follower scrolling pauses follow until Resume.

import type { RoomPosition } from './types';

export const ROOM_POSITION_THROTTLE_MS = 200;

export interface ThrottledTask<T> {
  push(value: T): void;
  flush(): void;
  cancel(): void;
}

export function createThrottle<T>(
  send: (value: T) => void,
  intervalMs = ROOM_POSITION_THROTTLE_MS,
  options: { nowMs?: () => number; schedule?: (fn: () => void, ms: number) => number; cancel?: (id: number) => void } = {},
): ThrottledTask<T> {
  const nowMs = options.nowMs ?? Date.now;
  const schedule =
    options.schedule ??
    ((fn: () => void, ms: number) =>
      (setTimeout(fn, ms) as unknown) as number);
  const cancel =
    options.cancel ??
    ((id: number) => {
      clearTimeout((id as unknown) as ReturnType<typeof setTimeout>);
    });
  let lastSent = Number.NEGATIVE_INFINITY;
  let pending: T | null = null;
  let timer: number | null = null;
  let hasPending = false;

  const flush = () => {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
    if (!hasPending) return;
    const value = pending as T;
    pending = null;
    hasPending = false;
    lastSent = nowMs();
    send(value);
  };

  const push = (value: T) => {
    pending = value;
    hasPending = true;
    const elapsed = nowMs() - lastSent;
    if (elapsed >= intervalMs) {
      flush();
      return;
    }
    if (timer === null) {
      timer = schedule(flush, Math.max(1, intervalMs - elapsed));
    }
  };

  const cancelPending = () => {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
    pending = null;
    hasPending = false;
  };

  return { push, flush, cancel: cancelPending };
}

export interface FollowEngineOptions {
  isHost: boolean;
  followDefault: boolean;
  nowMs?: () => number;
  schedule?: (fn: () => void, ms: number) => number;
  cancel?: (id: number) => void;
  onBroadcastPosition?: (position: RoomPosition) => void;
  onFollowChange?: (following: boolean, reason: 'initial' | 'toggle' | 'paused-by-scroll' | 'resumed' | 'host-left' | 'stopped') => void;
  onHostPosition?: (position: RoomPosition, source: 'host' | 'follower') => void;
}

export type FollowPauseReason = 'user-scroll' | 'manual' | null;

export class RoomFollowEngine {
  private readonly options: FollowEngineOptions;
  private readonly throttle: ThrottledTask<RoomPosition>;
  private hostPosition: RoomPosition | null = null;
  private followingFlag: boolean;
  private pauseReason: FollowPauseReason = null;
  private stopped = false;
  lastSentAt = 0;

  constructor(options: FollowEngineOptions) {
    this.options = options;
    this.followingFlag = !options.isHost && options.followDefault;
    this.throttle = createThrottle(
      (position) => {
        this.lastSentAt = this.nowMs();
        this.options.onBroadcastPosition?.(position);
      },
      ROOM_POSITION_THROTTLE_MS,
      {
        nowMs: options.nowMs,
        schedule: options.schedule,
        cancel: options.cancel,
      },
    );
  }

  private nowMs(): number {
    return (this.options.nowMs ?? Date.now)();
  }

  get following(): boolean {
    return this.followingFlag;
  }

  get pause(): FollowPauseReason {
    return this.pauseReason;
  }

  get currentHostPosition(): RoomPosition | null {
    return this.hostPosition;
  }

  /** Host path: throttled broadcast of the host's live reading/listening position. */
  reportHostPosition(position: RoomPosition): void {
    if (!this.options.isHost || this.stopped) return;
    this.throttle.push(position);
  }

  flushHostPosition(): void {
    if (!this.options.isHost || this.stopped) return;
    this.throttle.flush();
  }

  /** Follower path: apply the host's position if still following. */
  receiveHostPosition(position: RoomPosition): void {
    if (this.stopped) return;
    this.hostPosition = position;
    if (this.options.isHost) return;
    if (this.followingFlag) {
      this.options.onHostPosition?.(position, 'follower');
    }
  }

  /** Follower scrolled manually: pause follow and expose Resume. */
  handleFollowerScroll(): void {
    if (this.stopped || this.options.isHost) return;
    if (!this.followingFlag) return;
    this.followingFlag = false;
    this.pauseReason = 'user-scroll';
    this.options.onFollowChange?.(false, 'paused-by-scroll');
  }

  setFollowing(next: boolean): void {
    if (this.stopped || this.options.isHost) return;
    if (this.followingFlag === next) return;
    this.followingFlag = next;
    this.pauseReason = next ? null : 'manual';
    this.options.onFollowChange?.(next, next ? 'resumed' : 'toggle');
    if (next && this.hostPosition) {
      this.options.onHostPosition?.(this.hostPosition, 'follower');
    }
  }

  toggleFollowing(): void {
    this.setFollowing(!this.followingFlag);
  }

  /** Host ended sharing / left: followers stop following with a clear reason. */
  handleHostLeft(): void {
    if (this.stopped) return;
    if (this.followingFlag) {
      this.followingFlag = false;
      this.pauseReason = 'manual';
      this.options.onFollowChange?.(false, 'host-left');
    }
    this.hostPosition = null;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.throttle.cancel();
    if (this.followingFlag) {
      this.followingFlag = false;
      this.pauseReason = 'manual';
      this.options.onFollowChange?.(false, 'stopped');
    }
  }
}

/** Pick the element to scroll to for a follower: block anchor + percent. */
export function resolveFollowScrollTarget(options: {
  container: { scrollHeight: number; clientHeight: number } | null;
  blockElement: { offsetTop: number; offsetHeight: number } | null;
  percent: number;
  blockPage?: number | null;
}): number | null {
  const { container, blockElement, percent } = options;
  if (!container) return null;
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  if (maxScroll === 0) return 0;
  if (blockElement) {
    const withinBlock = Math.min(1, Math.max(0, percent / 100));
    const blockTarget =
      blockElement.offsetHeight > 0
        ? blockElement.offsetTop + blockElement.offsetHeight * withinBlock
        : blockElement.offsetTop;
    const centered = blockTarget - container.clientHeight * 0.32;
    return Math.min(maxScroll, Math.max(0, Math.round(centered)));
  }
  return Math.min(maxScroll, Math.max(0, Math.round((percent / 100) * maxScroll)));
}

export function prefersReducedMotionNow(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}
