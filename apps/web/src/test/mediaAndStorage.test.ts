import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { MediaSessionController, type MediaSessionLike } from '../lib/tts/mediaSession';
import { openDB } from 'idb';
import type { NarrationState } from '../types';
import {
  DB_NAME,
  DB_VERSION,
  getCachedAudio,
  getChapters,
  getDocument,
  getPosition,
  getSetting,
  listBookmarks,
  listCollectionDocuments,
  listDocuments,
  listHighlights,
  listReadingQueue,
  openGooshDb,
  resetGooshDb,
} from '../lib/storage';

function state(overrides: Partial<NarrationState> = {}): NarrationState {
  return {
    supported: true,
    configured: true,
    statusMessage: 'ElevenLabs · online',
    documentId: 'b1',
    bookTitle: 'Test Document',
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
    expect(session.metadata?.album).toBe('Test Document');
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
    controller.update(state({ documentId: null, status: 'idle' }));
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

describe('IndexedDB v4 -> v5 migration', () => {
  it('preserves v4 library rows and maps bookId to documentId', async () => {
    await resetGooshDb();
    const v4 = await openDB(DB_NAME, 4, {
      upgrade(db) {
        db.createObjectStore('books', { keyPath: 'id' });
        const withBookIndex = (name: string, keyPath = 'id') => {
          const store = db.createObjectStore(name, { keyPath });
          store.createIndex('byBook', 'bookId');
          return store;
        };
        withBookIndex('chapters');
        withBookIndex('figures');
        withBookIndex('positions');
        withBookIndex('bookmarks');
        withBookIndex('highlights');
        withBookIndex('audioCache', 'cacheKey');
        db.createObjectStore('settings', { keyPath: 'key' });
        db.createObjectStore('collections', { keyPath: 'id' });
        const collectionBooks = db.createObjectStore('collectionBooks', {
          keyPath: 'id',
        });
        collectionBooks.createIndex('byBook', 'bookId');
        collectionBooks.createIndex('byCollection', 'collectionId');
        db.createObjectStore('readingQueue', { keyPath: 'bookId' });
        const attempts = withBookIndex('assessmentAttempts');
        attempts.createIndex('byAssessment', 'assessmentId');
        const cards = withBookIndex('studyReviewCards');
        cards.createIndex('byAssessment', 'assessmentId');
        cards.createIndex('byDue', 'dueAt');
        const events = withBookIndex('studyReviewEvents');
        events.createIndex('byCard', 'cardId');
        withBookIndex('assessments');
      },
    });
    const legacyBook = {
      id: 'legacy-book',
      title: 'Legacy Foundation Document',
      author: 'Old Reader',
      fileName: 'legacy.pdf',
      contentHash: 'legacy-hash',
      pageCount: 2,
      coverDataUrl: null,
      description: 'Kept through migration',
      tags: ['old'],
      collection: 'Research',
      createdAt: 1,
      updatedAt: 2,
      lastOpenedAt: 3,
      listenedAt: null,
      sizeBytes: 10,
      pdfBytes: new Uint8Array([37, 80, 68, 70]).buffer,
      toc: [],
      progressPercent: 42,
      progressChapterTitle: 'Chapter 1',
      sample: false,
    };
    await v4.put('books', legacyBook);
    await v4.put('chapters', {
      id: 'c1',
      bookId: 'legacy-book',
      title: 'Chapter 1',
      orderIndex: 0,
      startPage: 1,
      paragraphs: [
        {
          id: 'p1',
          bookId: 'legacy-book',
          chapterId: 'c1',
          orderIndex: 0,
          kind: 'body',
          text: 'Migrated paragraph.',
          sourcePage: 1,
        },
      ],
    });
    await v4.put('figures', {
      id: 'f1',
      bookId: 'legacy-book',
      chapterId: 'c1',
      orderIndex: 0,
      beforeParagraphId: 'p1',
      sourcePage: 1,
      caption: 'Figure',
      dataUrl: 'data:image/png;base64,AAAA',
      width: 10,
      height: 10,
    });
    await v4.put('positions', {
      id: 'legacy-book:reading',
      bookId: 'legacy-book',
      kind: 'reading',
      chapterId: 'c1',
      paragraphId: 'p1',
      pageIndex: 1,
      percent: 42,
      updatedAt: 4,
    });
    await v4.put('bookmarks', {
      id: 'bm1',
      bookId: 'legacy-book',
      chapterId: 'c1',
      paragraphId: 'p1',
      label: 'Saved spot',
      chapterTitle: 'Chapter 1',
      createdAt: 5,
    });
    await v4.put('highlights', {
      id: 'hl1',
      bookId: 'legacy-book',
      chapterId: 'c1',
      paragraphId: 'p1',
      start: 0,
      end: 9,
      text: 'Migrated',
      color: 'rose',
      note: 'Keep this annotation',
      createdAt: 6,
      updatedAt: 7,
    });
    await v4.put('audioCache', {
      cacheKey: 'tts-1',
      bookId: 'legacy-book',
      providerId: 'system',
      modelId: '',
      voiceId: '',
      audioBytes: new Uint8Array([1, 2, 3]).buffer,
      timing: null,
      bytes: 3,
      createdAt: 8,
    });
    await v4.put('collections', {
      id: 'col1',
      name: 'Research',
      createdAt: 9,
      updatedAt: 9,
    });
    await v4.put('collectionBooks', {
      id: 'col1:legacy-book',
      collectionId: 'col1',
      bookId: 'legacy-book',
      addedAt: 10,
    });
    await v4.put('readingQueue', {
      bookId: 'legacy-book',
      position: 0,
      addedAt: 11,
    });
    await v4.put('assessments', {
      id: 'a1',
      bookId: 'legacy-book',
      createdAt: 12,
    });
    await v4.put('assessmentAttempts', {
      id: 'att1',
      assessmentId: 'a1',
      bookId: 'legacy-book',
      createdAt: 13,
      updatedAt: 13,
    });
    await v4.put('studyReviewCards', {
      id: 'rc1',
      bookId: 'legacy-book',
      assessmentId: 'a1',
      dueAt: 14,
    });
    await v4.put('studyReviewEvents', {
      id: 're1',
      bookId: 'legacy-book',
      cardId: 'rc1',
      createdAt: 15,
    });
    await v4.put('settings', {
      key: 'appSettings',
      value: { activeBookId: 'legacy-book', sidebarCollapsed: true },
    });
    v4.close();

    expect(DB_VERSION).toBe(9);
    const db = await openGooshDb();
    expect(db.version).toBe(9);
    const storeNames = db.objectStoreNames as unknown as DOMStringList;
    expect(storeNames.contains('documents')).toBe(true);
    expect(storeNames.contains('books')).toBe(false);
    expect(storeNames.contains('collectionDocuments')).toBe(true);
    expect(storeNames.contains('collectionBooks')).toBe(false);
    expect(storeNames.contains('searchIndex')).toBe(true);
    expect(storeNames.contains('links')).toBe(true);
    expect(storeNames.contains('graphEntities')).toBe(true);
    expect(storeNames.contains('graphRelations')).toBe(true);
    expect(storeNames.contains('graphEvidence')).toBe(true);
    expect(storeNames.contains('graphTags')).toBe(true);
    expect(storeNames.contains('graphDocs')).toBe(true);
    expect(storeNames.contains('graphMeta')).toBe(true);

    const documents = await listDocuments();
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      id: 'legacy-book',
      format: 'pdf',
      title: 'Legacy Foundation Document',
      tags: ['old'],
      collection: 'Research',
      progressPercent: 42,
      progressChapterTitle: 'Chapter 1',
    });
    expect(new Uint8Array(documents[0].pdfBytes)).toEqual(
      new Uint8Array([37, 80, 68, 70]),
    );
    const chapters = await getChapters('legacy-book');
    expect(chapters).toHaveLength(1);
    expect(chapters[0].documentId).toBe('legacy-book');
    expect(chapters[0].paragraphs[0]).toMatchObject({
      id: 'p1',
      documentId: 'legacy-book',
      text: 'Migrated paragraph.',
    });
    expect((await getPosition('legacy-book', 'reading'))?.pageIndex).toBe(1);
    expect((await listBookmarks('legacy-book'))[0]).toMatchObject({
      documentId: 'legacy-book',
      label: 'Saved spot',
    });
    expect((await listHighlights('legacy-book'))[0]).toMatchObject({
      documentId: 'legacy-book',
      note: 'Keep this annotation',
      color: 'rose',
    });
    expect((await listCollectionDocuments('col1'))[0]).toMatchObject({
      collectionId: 'col1',
      documentId: 'legacy-book',
    });
    expect((await listReadingQueue())[0]).toMatchObject({
      documentId: 'legacy-book',
      position: 0,
    });
    expect(await getCachedAudio('tts-1')).toMatchObject({
      documentId: 'legacy-book',
      bytes: 3,
    });
    expect(await getSetting('appSettings', null)).toEqual({
      activeDocumentId: 'legacy-book',
      sidebarCollapsed: true,
    });
    for (const store of [
      'assessments',
      'assessmentAttempts',
      'studyReviewCards',
      'studyReviewEvents',
    ] as const) {
      const rows = (await db.getAll(store)) as unknown as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(1);
      expect(rows[0].documentId).toBe('legacy-book');
      expect(rows[0].bookId).toBeUndefined();
    }
    expect(await getDocument('legacy-book')).toMatchObject({
      format: 'pdf',
      title: 'Legacy Foundation Document',
    });
  });
});
