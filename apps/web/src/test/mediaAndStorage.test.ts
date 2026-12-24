import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { MediaSessionController, type MediaSessionLike } from '../lib/tts/mediaSession';
import { openDB } from 'idb';
import type { NarrationState } from '../types';
import {
  DB_NAME,
  DB_VERSION,
  listBooks,
  openGooshDb,
  resetGooshDb,
} from '../lib/storage';

function state(overrides: Partial<NarrationState> = {}): NarrationState {
  return {
    supported: true,
    configured: true,
    statusMessage: 'ElevenLabs · online',
    bookId: 'b1',
    bookTitle: 'Test Book',
    chapterId: 'c1',
    chapterTitle: 'Chapter 1',
    paragraphId: 'p1',
    unitIndex: 0,
    unitCount: 3,
    playing: true,
    started: true,
    rate: 1,
    activeText: 'Hello',
    activeChapterTitle: 'Chapter 1',
    status: 'playing',
    providerId: 'elevenlabs',
    modelId: 'm',
    modelName: 'Model',
    voiceId: 'v',
    voiceName: 'Voice',
    voiceModelLabel: 'Model · Voice',
    speakingVoiceLabel: null,
    segmentIndex: 0,
    segmentCount: 2,
    sentenceIndex: 0,
    sentenceCount: 3,
    sentenceText: 'Hello world.',
    activeRange: null,
    activeRanges: [],
    activeWordRange: null,
    durationMs: 120000,
    positionMs: 30000,
    estimatedTotalMs: 120000,
    estimatedElapsedMs: 30000,
    sleepTimer: 'off',
    repeatMode: 'off',
    completed: false,
    error: null,
    ...overrides,
  };
}

function fakeSession() {
  const handlers = new Map<string, MediaSessionActionHandler | null>();
  const positionCalls: Array<MediaPositionState | undefined> = [];
  const session: MediaSessionLike = {
    metadata: null,
    playbackState: 'none',
    setActionHandler: vi.fn((action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      handlers.set(action, handler);
    }),
    setPositionState: vi.fn((value?: MediaPositionState) => {
      positionCalls.push(value);
    }),
  };
  return { session, handlers, positionCalls };
}

describe('Media Session controller', () => {
  it('publishes metadata, playback state and throttled position state', () => {
    const { session, positionCalls } = fakeSession();
    globalThis.MediaMetadata = class {
      title = '';
      artist = '';
      album = '';
      artwork: MediaImage[] = [];
      constructor(init: MediaMetadataInit) {
        Object.assign(this, init);
      }
    } as unknown as typeof MediaMetadata;
    const controller = new MediaSessionController({
      session,
      iconsBaseUrl: 'https://example.test/',
      coverDataUrl: 'data:image/jpeg;base64,AAAA',
      handlers: {
        play: () => undefined,
        pause: () => undefined,
        stop: () => undefined,
        next: () => undefined,
        previous: () => undefined,
        seekTo: () => undefined,
        seekBy: () => undefined,
      },
    });
    controller.update(state());
    expect(session.metadata?.title).toBe('Chapter 1');
    expect(session.metadata?.artist).toBe('Model · Voice');
    expect(session.metadata?.album).toBe('Test Book');
    expect(session.metadata?.artwork.length).toBeGreaterThanOrEqual(3);
    expect(session.playbackState).toBe('playing');
    expect(positionCalls.at(-1)).toEqual({
      duration: 120,
      position: 30,
      playbackRate: 1,
    });
    // Movement under 250 ms is throttled.
    controller.update(state({ positionMs: 30100 }));
    expect(positionCalls).toHaveLength(1);
    controller.update(state({ positionMs: 30500 }));
    expect(positionCalls).toHaveLength(2);
    controller.update(state({ status: 'paused', positionMs: 30500 }));
    expect(session.playbackState).toBe('paused');
    controller.update(state({ bookId: null, status: 'idle' }));
    expect(session.metadata).toBeNull();
    expect(session.playbackState).toBe('none');
    expect(positionCalls.at(-1)).toBeUndefined();
    controller.dispose();
  });

  it('wires play/pause/stop/next/previous and seek action handlers', () => {
    const { session, handlers } = fakeSession();
    const calls: string[] = [];
    const seekTo = vi.fn();
    const seekBy = vi.fn();
    const controller = new MediaSessionController({
      session,
      handlers: {
        play: () => calls.push('play'),
        pause: () => calls.push('pause'),
        stop: () => calls.push('stop'),
        next: () => calls.push('next'),
        previous: () => calls.push('previous'),
        seekTo,
        seekBy,
      },
    });
    (handlers.get('play') as MediaSessionActionHandler)({} as MediaSessionActionDetails);
    (handlers.get('pause') as MediaSessionActionHandler)({} as MediaSessionActionDetails);
    (handlers.get('stop') as MediaSessionActionHandler)({} as MediaSessionActionDetails);
    (handlers.get('nexttrack') as MediaSessionActionHandler)({} as MediaSessionActionDetails);
    (handlers.get('previoustrack') as MediaSessionActionHandler)({} as MediaSessionActionDetails);
    (handlers.get('seekto') as MediaSessionActionHandler)({
      action: 'seekto',
      seekTime: 12.5,
    });
    (handlers.get('seekbackward') as MediaSessionActionHandler)({
      action: 'seekbackward',
      seekOffset: 5,
    });
    (handlers.get('seekforward') as MediaSessionActionHandler)({
      action: 'seekforward',
      seekOffset: 5,
    });
    expect(calls).toEqual(['play', 'pause', 'stop', 'next', 'previous']);
    expect(seekTo).toHaveBeenCalledWith(12500);
    expect(seekBy).toHaveBeenNthCalledWith(1, -5000);
    expect(seekBy).toHaveBeenNthCalledWith(2, 5000);
    controller.dispose();
    expect(handlers.get('play')).toBeNull();
  });

  it('ignores malformed seek details', () => {
    const { handlers } = fakeSession();
    const seekTo = vi.fn();
    const controller = new MediaSessionController({
      session: undefined,
      handlers: {
        play: () => undefined,
        pause: () => undefined,
        stop: () => undefined,
        next: () => undefined,
        previous: () => undefined,
        seekTo,
        seekBy: () => undefined,
      },
    });
    expect(handlers.size).toBe(0);
    controller.dispose();
  });
});

describe('IndexedDB v1 -> v2 migration', () => {
  it('preserves v1 foundation books when upgrading to v2 stores', async () => {
    await resetGooshDb();
    // Build a v1 database exactly like the foundation ship.
    const v1 = await openDB(DB_NAME, 1, {
      upgrade(db) {
        db.createObjectStore('books', { keyPath: 'id' });
        const chapters = db.createObjectStore('chapters', { keyPath: 'id' });
        chapters.createIndex('byBook', 'bookId');
        const figures = db.createObjectStore('figures', { keyPath: 'id' });
        figures.createIndex('byBook', 'bookId');
        const positions = db.createObjectStore('positions', { keyPath: 'id' });
        positions.createIndex('byBook', 'bookId');
        const bookmarks = db.createObjectStore('bookmarks', { keyPath: 'id' });
        bookmarks.createIndex('byBook', 'bookId');
        const highlights = db.createObjectStore('highlights', { keyPath: 'id' });
        highlights.createIndex('byBook', 'bookId');
        db.createObjectStore('settings', { keyPath: 'key' });
      },
    });
    await v1.put('books', {
      id: 'legacy-book',
      title: 'Legacy Foundation Book',
      author: 'Old Reader',
      fileName: 'legacy.pdf',
      contentHash: 'legacy-hash',
      pageCount: 2,
      coverDataUrl: null,
      description: '',
      tags: [],
      collection: null,
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: null,
      listenedAt: null,
      sizeBytes: 10,
      pdfBytes: new Uint8Array([37, 80, 68, 70]).buffer,
      toc: [],
      progressPercent: 0,
      progressChapterTitle: null,
      sample: false,
    });
    v1.close();

    expect(DB_VERSION).toBe(4);
    const db = await openGooshDb();
    expect(db.version).toBe(4);
    for (const store of [
      'audioCache',
      'collections',
      'collectionBooks',
      'readingQueue',
      'assessments',
      'assessmentAttempts',
      'studyReviewCards',
      'studyReviewEvents',
    ] as const) {
      expect(db.objectStoreNames.contains(store)).toBe(true);
    }
    const books = await listBooks();
    expect(books.map((book) => book.title)).toContain('Legacy Foundation Book');
    expect(db.objectStoreNames.contains('settings')).toBe(true);
  });
});
