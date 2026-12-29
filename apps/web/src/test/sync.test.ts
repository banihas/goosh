import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type Document,
  type Highlight,
  type ReadingPosition,
} from '../types';
import {
  deleteDocumentCascade,
  getDocument,
  getSetting,
  getSyncState,
  listDocuments,
  putDocument,
  putDocumentDetails,
  putHighlight,
  putPosition,
  resetGooshDb,
  setSetting,
  setSyncState,
} from '../lib/storage';
import { SyncEngine } from '../lib/sync/engine';
import {
  SyncAccountMismatchException,
  SyncEntitlementException,
  SyncException,
  SyncInviteRequiredException,
  type RemoteBook,
  type RemoteHighlight,
  type RemoteReadingPosition,
  type RemoteSettings,
  type SyncUser,
} from '../lib/sync/models';
import {
  IndexedDbSyncRepository,
  localBookIdForHash,
  remoteBookHash,
  remoteSettingsForPush,
} from '../lib/sync/repository';
import type { SyncAuthGateway, SyncGateway } from '../lib/sync/gateway';

class MemoryGateway implements SyncGateway {
  documents = new Map<string, RemoteBook>();
  positions = new Map<string, RemoteReadingPosition>();
  highlights = new Map<string, RemoteHighlight>();
  settings: RemoteSettings | null = null;
  covers = new Map<string, ArrayBuffer>();
  sources = new Map<string, ArrayBuffer>();
  sourceTypes = new Map<string, string>();
  uploadSourceCalls = 0;
  deletedContent: string[] = [];
  deletedCovers: string[] = [];
  deletedSources: string[] = [];

  async uploadCover(bookHash: string, bytes: ArrayBuffer): Promise<void> {
    this.covers.set(bookHash, bytes);
  }
  async downloadCover(bookHash: string): Promise<ArrayBuffer | null> {
    return this.covers.get(bookHash) ?? null;
  }
  async deleteCover(bookHash: string): Promise<void> {
    this.covers.delete(bookHash);
    this.deletedCovers.push(bookHash);
  }
  async uploadSource(
    bookHash: string,
    bytes: ArrayBuffer,
    contentType: string,
  ): Promise<void> {
    this.uploadSourceCalls++;
    this.sources.set(bookHash, bytes);
    this.sourceTypes.set(bookHash, contentType);
  }
  async downloadSource(bookHash: string): Promise<ArrayBuffer | null> {
    return this.sources.get(bookHash) ?? null;
  }
  async deleteSource(bookHash: string): Promise<void> {
    this.sources.delete(bookHash);
    this.deletedSources.push(bookHash);
  }
  async pushBooks(rows: RemoteBook[]): Promise<void> {
    for (const row of rows) this.documents.set(row.bookHash, row);
  }
  async pushReadingPositions(rows: RemoteReadingPosition[]): Promise<void> {
    for (const row of rows) this.positions.set(row.bookHash, row);
  }
  async pushHighlights(rows: RemoteHighlight[]): Promise<void> {
    for (const row of rows) this.highlights.set(row.id, row);
  }
  async pushSettings(settings: RemoteSettings): Promise<void> {
    this.settings = settings;
  }
  async pullBooks(): Promise<RemoteBook[]> {
    return [...this.documents.values()];
  }
  async pullReadingPositions(): Promise<RemoteReadingPosition[]> {
    return [...this.positions.values()];
  }
  async pullHighlights(): Promise<RemoteHighlight[]> {
    return [...this.highlights.values()];
  }
  async pullSettings(): Promise<RemoteSettings | null> {
    return this.settings;
  }
  async deleteRemoteBookContent(bookHash: string): Promise<void> {
    this.deletedContent.push(bookHash);
    this.positions.delete(bookHash);
  }
}

function fakeAuth(user: SyncUser | null): SyncAuthGateway {
  return {
    configured: true,
    async currentUser() {
      return user;
    },
    authStateChanges() {
      return () => undefined;
    },
    async sendOtp() {},
    async verifyOtp() {
      if (!user) throw new Error('no user');
      return user;
    },
    async signInWithPassword() {
      if (!user) throw new Error('no user');
      return user;
    },
    async requestPasswordReset() {},
    async completePasswordReset() {
      if (!user) throw new Error('no user');
      return user;
    },
    async updatePassword() {},
    async changeEmail() {
      return { pending: true, user: null };
    },
    async confirmEmailChange() {
      return { pending: false, user };
    },
    async getDisplayName() {
      return 'Reader';
    },
    async updateDisplayName(name: string) {
      return name;
    },
    async listSyncInvites() {
      return { admins: [], invites: [] };
    },
    async addSyncInvite(email: string) {
      return { email, createdAt: null };
    },
    async revokeSyncInvite() {},
    async signOut() {},
    async getEntitlement() {
      return null;
    },
    async createCheckout() {
      return 'https://pay.paddle.test/checkout';
    },
    async createPortalSession() {
      return 'https://portal.paddle.test/overview';
    },
    async deleteAccount() {},
  };
}

function makeBook(id: string, overrides: Partial<Document> = {}): Document {
  return {
    id,
    format: 'pdf',
    title: `Document ${id}`,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `hash-${id}`,
    pageCount: 10,
    coverDataUrl: null,
    description: 'Test book',
    tags: ['essays'],
    collection: 'Research',
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: 2000,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new Uint8Array([37, 80, 68, 70]).buffer,
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: true,
    ...overrides,
  };
}

function makePosition(documentId: string, overrides: Partial<ReadingPosition> = {}): ReadingPosition {
  return {
    id: `${documentId}:reading`,
    documentId,
    kind: 'reading',
    chapterId: 'c1',
    paragraphId: 'p1',
    pageIndex: 1,
    percent: 40,
    updatedAt: 3000,
    finished: false,
    dirty: true,
    ...overrides,
  };
}

function makeHighlight(documentId: string, overrides: Partial<Highlight> = {}): Highlight {
  return {
    id: 'hl1',
    documentId,
    chapterId: 'c1',
    paragraphId: 'p1',
    start: 0,
    end: 5,
    text: 'Hello',
    color: 'amber',
    note: 'A local note',
    createdAt: 4000,
    updatedAt: 4000,
    deletedAt: null,
    dirty: true,
    ...overrides,
  };
}

const settingsWithDirty = (): AppSettings => ({
  ...DEFAULT_APP_SETTINGS,
  syncDirty: true,
});

beforeEach(async () => {
  await resetGooshDb();
});

describe('sync engine push and pull', () => {
  it('pushes dirty documents, progress, highlights, settings and covers before pulling', async () => {
    const repo = new IndexedDbSyncRepository();
    const auth = fakeAuth({ id: 'user-a', email: 'a@example.com' });
    const gateway = new MemoryGateway();
    const book = makeBook('b1', {
      coverDataUrl: 'data:image/jpeg;base64,/9j/',
      dirty: true,
    });
    await putDocumentDetails(book, [], []);
    await putPosition(makePosition('b1'));
    await putHighlight(makeHighlight('b1'));
    await setSetting('appSettings', settingsWithDirty());

    const engine = new SyncEngine({
      auth,
      gateway,
      repository: repo,
      now: () => 5000,
    });
    const result = await engine.syncOnce();
    expect(result.outcome).toBe('synced');
    expect(result.pushedBooks).toBe(1);
    expect(result.pushedReadingPositions).toBe(1);
    expect(result.pushedHighlights).toBe(1);
    expect(result.pushedSettings).toBe(1);
    expect(gateway.documents.get('hash-b1')).toMatchObject({
      title: 'Document b1',
      deletedAt: null,
      author: 'Ada Reader',
    });
    expect(gateway.covers.has('hash-b1')).toBe(true);
    expect(gateway.positions.get('hash-b1')).toMatchObject({
      percent: 0.4,
      finished: false,
    });
    expect(gateway.highlights.get('hl1')).toMatchObject({
      startOffset: 0,
      endOffset: 5,
      color: 'amber',
      deletedAt: null,
    });
    expect(gateway.settings?.ttsJson).not.toContain('apiKey');
    expect(gateway.settings?.readerJson).not.toContain('readingRuler');
    expect((await repo.getSyncState()).userId).toBe('user-a');
    expect((await repo.getSyncState()).lastSyncedAt).toBe(5000);
    expect((await repo.getDirtyBooks())).toHaveLength(0);
    expect((await repo.isSettingsDirty())).toBe(false);
  });

  it('uploads source files for live non-Markdown documents once and skips notes', async () => {
    const repo = new IndexedDbSyncRepository();
    const auth = fakeAuth({ id: 'user-a', email: 'a@example.com' });
    const gateway = new MemoryGateway();
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]).buffer;
    const textBytes = new TextEncoder().encode('Harbor notes for sync.').buffer as ArrayBuffer;
    const pdf = makeBook('b1', { dirty: true, pdfBytes, sizeBytes: pdfBytes.byteLength });
    const text = makeBook('t1', {
      format: 'text',
      fileName: 'field-notes.txt',
      contentHash: 'hash-text',
      pdfBytes: textBytes,
      sizeBytes: textBytes.byteLength,
      dirty: true,
    });
    const note = makeBook('n1', {
      format: 'markdown',
      fileName: 'marginalia.md',
      contentHash: 'hash-note',
      hasLocalPdf: false,
      pdfBytes: new ArrayBuffer(0),
      dirty: true,
      content: '# Marginalia',
    });
    await putDocumentDetails(pdf, [], []);
    await putDocumentDetails(text, [], []);
    await putDocumentDetails(note, [], []);

    const engine = new SyncEngine({ auth, gateway, repository: repo, now: () => 5000 });
    const result = await engine.syncOnce();
    expect(result.pushedSources).toBe(2);
    expect(result.sourceWarnings).toEqual([]);
    expect(gateway.sources.has('hash-b1')).toBe(true);
    expect(gateway.sourceTypes.get('hash-b1')).toBe('application/pdf');
    expect(gateway.sources.has('hash-text')).toBe(true);
    expect(gateway.sourceTypes.get('hash-text')).toBe('text/plain');
    expect(new TextDecoder().decode(gateway.sources.get('hash-text')!)).toContain('Harbor');
    expect(gateway.sources.has('hash-note')).toBe(false);
    expect(await repo.getUploadedSourceHashes()).toEqual(
      expect.arrayContaining(['hash-b1', 'hash-text']),
    );

    // Source uploads are tracked, so clean re-syncs do not re-upload them.
    const second = await engine.syncOnce();
    expect(second.pushedSources).toBe(0);
    expect(gateway.uploadSourceCalls).toBe(2);
  });

  it('uploads original bytes for an existing clean local document when remote rows predate source sync', async () => {
    const repo = new IndexedDbSyncRepository();
    await repo.bindSyncUser('user-a', 'a@example.com');
    const auth = fakeAuth({ id: 'user-a', email: 'a@example.com' });
    const gateway = new MemoryGateway();
    const bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]).buffer;
    const book = makeBook('b1', {
      dirty: false,
      pdfBytes: bytes,
      sizeBytes: bytes.byteLength,
      hasLocalPdf: true,
    });
    await putDocumentDetails(book, [], []);

    const engine = new SyncEngine({ auth, gateway, repository: repo, now: () => 6000 });
    const result = await engine.syncOnce();
    expect(result.pushedBooks).toBe(0);
    expect(result.pushedSources).toBe(1);
    expect(gateway.sources.has('hash-b1')).toBe(true);
    expect(gateway.uploadSourceCalls).toBe(1);
    const second = await engine.syncOnce();
    expect(second.pushedSources).toBe(0);
    expect(gateway.uploadSourceCalls).toBe(1);
  });

  it('notifies onSyncComplete after a successful sync and ignores observer failures', async () => {
    const auth = fakeAuth({ id: 'user-a', email: 'a@example.com' });
    const gateway = new MemoryGateway();
    const repo = new IndexedDbSyncRepository();
    const completed: number[] = [];
    const engine = new SyncEngine({
      auth,
      gateway,
      repository: repo,
      now: () => 7000,
      onSyncComplete: (result) => {
        completed.push(result.lastSyncedAt ?? -1);
      },
    });
    const result = await engine.syncOnce();
    expect(result.outcome).toBe('synced');
    expect(completed).toEqual([7000]);

    const throwing = new SyncEngine({
      auth,
      gateway,
      repository: new IndexedDbSyncRepository(),
      onSyncComplete: () => {
        throw new Error('hosted refresh failed');
      },
    });
    const stillSynced = await throwing.syncOnce();
    expect(stillSynced.outcome).toBe('synced');

    const signedOutCalls: number[] = [];
    const signedOut = new SyncEngine({
      auth: fakeAuth(null),
      gateway,
      repository: new IndexedDbSyncRepository(),
      onSyncComplete: () => {
        signedOutCalls.push(1);
      },
    });
    const notSignedIn = await signedOut.syncOnce();
    expect(notSignedIn.outcome).toBe('notSignedIn');
    expect(signedOutCalls).toEqual([]);
  });

  it('pulls a synced library to a second empty client as metadata-only documents', async () => {
    const auth = fakeAuth({ id: 'user-a', email: 'a@example.com' });
    const gateway = new MemoryGateway();
    const repoA = new IndexedDbSyncRepository();
    const book = makeBook('b1', {
      coverDataUrl: 'data:image/jpeg;base64,/9j/',
      dirty: true,
    });
    await putDocumentDetails(book, [], []);
    await putPosition(makePosition('b1'));
    await putHighlight(makeHighlight('b1'));
    await setSetting('appSettings', settingsWithDirty());
    const engineA = new SyncEngine({ auth, gateway, repository: repoA });
    await engineA.syncOnce();

    // Simulate a fresh device by wiping local IndexedDB and reusing the cloud.
    await resetGooshDb();
    const repoB = new IndexedDbSyncRepository();
    const engineB = new SyncEngine({ auth, gateway, repository: repoB });
    const result = await engineB.syncOnce();
    expect(result.pulledBooks).toBe(1);
    expect(result.pulledReadingPositions).toBe(1);
    expect(result.pulledHighlights).toBe(1);
    expect(result.downloadedCovers).toBe(1);
    const documents = await listDocuments();
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      id: localBookIdForHash('hash-b1'),
      format: 'pdf',
      title: 'Document b1',
      hasLocalPdf: false,
      dirty: false,
    });
    expect(documents[0].coverDataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(documents[0].pdfBytes.byteLength).toBe(0);
    const pulledSettings = await getSetting<AppSettings>('appSettings', DEFAULT_APP_SETTINGS);
    expect(pulledSettings.reader.theme).toBe(DEFAULT_APP_SETTINGS.reader.theme);
  });

  it('pushes tombstones and deletes remote progress and covers', async () => {
    const repo = new IndexedDbSyncRepository();
    const auth = fakeAuth({ id: 'user-a', email: 'a@example.com' });
    const gateway = new MemoryGateway();
    const book = makeBook('b1', {
      coverDataUrl: 'data:image/jpeg;base64,/9j/',
      dirty: true,
    });
    await putDocumentDetails(book, [], []);
    await putPosition(makePosition('b1'));
    const engine = new SyncEngine({ auth, gateway, repository: repo });
    await engine.syncOnce();
    expect(gateway.positions.has('hash-b1')).toBe(true);

    // Delete everywhere keeps a tombstone row while local content is removed.
    const snapshot = await deleteDocumentCascade('b1');
    expect(snapshot).not.toBeNull();
    await putDocument({
      ...snapshot!.document,
      deletedAt: 9000,
      dirty: true,
      pdfBytes: new ArrayBuffer(0),
      coverDataUrl: null,
      hasLocalPdf: false,
    });
    expect(await listDocuments()).toHaveLength(0);

    const result = await engine.syncOnce();
    expect(result.pushedBooks).toBe(1);
    expect(gateway.documents.get('hash-b1')?.deletedAt).toBe(9000);
    expect(gateway.deletedContent).toContain('hash-b1');
    expect(gateway.deletedCovers).toContain('hash-b1');
    expect(gateway.deletedSources).toContain('hash-b1');
    expect(gateway.sources.has('hash-b1')).toBe(false);
    expect(gateway.positions.has('hash-b1')).toBe(false);
    expect((await repo.getDirtyBooks())).toHaveLength(0);
  });

  it('refuses to link a device bound to another account', async () => {
    const repo = new IndexedDbSyncRepository();
    await setSyncState({ userId: 'user-a', boundEmail: 'a@example.com', lastSyncedAt: null });
    const gateway = new MemoryGateway();
    const engine = new SyncEngine({
      auth: fakeAuth({ id: 'user-b', email: 'b@example.com' }),
      gateway,
      repository: repo,
    });
    await expect(engine.syncOnce()).rejects.toBeInstanceOf(
      SyncAccountMismatchException,
    );
    await expect(engine.syncOnce()).rejects.toThrow(
      'Goosh is linked to a@example.com. Remove local app data to use another account.',
    );
    expect((await getSyncState()).userId).toBe('user-a');
  });

  it('pauses sync with a clear error when the hosted entitlement is inactive', async () => {
    const repo = new IndexedDbSyncRepository();
    const gateway = new MemoryGateway();
    const book = makeBook('b1', { dirty: true });
    await putDocumentDetails(book, [], []);
    const engine = new SyncEngine({
      auth: fakeAuth({ id: 'user-a', email: 'a@example.com' }),
      gateway,
      repository: repo,
      entitlement: async () => ({
        hosted: true,
        syncEnabled: false,
        status: 'cancelled',
      }),
    });
    await expect(engine.syncOnce()).rejects.toBeInstanceOf(
      SyncEntitlementException,
    );
    await expect(engine.syncOnce()).rejects.toThrow(
      'Goosh Sync is not active for this account.',
    );
    expect(gateway.documents.size).toBe(0);
    expect(gateway.covers.size).toBe(0);
    expect(await listDocuments()).toHaveLength(1);
    expect((await repo.getDirtyBooks())).toHaveLength(1);

    // Past-due grace expiry gets the renewal-specific message.
    const pastDue = new SyncEngine({
      auth: fakeAuth({ id: 'user-a', email: 'a@example.com' }),
      gateway,
      repository: repo,
      entitlement: async () => ({
        hosted: true,
        syncEnabled: false,
        status: 'past_due',
      }),
    });
    await expect(pastDue.syncOnce()).rejects.toThrow(/grace period has ended/);
  });

  it('pauses sync with an invite-required error and keeps local dirty data', async () => {
    const repo = new IndexedDbSyncRepository();
    const gateway = new MemoryGateway();
    const book = makeBook('b1', { dirty: true });
    await putDocumentDetails(book, [], []);
    await putPosition(makePosition('b1'));
    await putHighlight(makeHighlight('b1'));
    const engine = new SyncEngine({
      auth: fakeAuth({ id: 'user-a', email: 'a@example.com' }),
      gateway,
      repository: repo,
      entitlement: async () => ({
        hosted: false,
        syncEnabled: false,
        inviteRequired: true,
        status: 'active',
      }),
    });
    await expect(engine.syncOnce()).rejects.toBeInstanceOf(
      SyncInviteRequiredException,
    );
    await expect(engine.syncOnce()).rejects.toThrow(/invite-only/i);
    expect(gateway.documents.size).toBe(0);
    expect(gateway.covers.size).toBe(0);
    expect(await listDocuments()).toHaveLength(1);
    expect((await getDocument('b1'))?.title).toBe('Document b1');
    expect(await repo.getDirtyBooks()).toHaveLength(1);
    expect(await repo.getDirtyReadingPositions()).toHaveLength(1);
    expect(await repo.getDirtyHighlights()).toHaveLength(1);
  });

  it('keeps local rows and dirty flags when a push fails (local-first)', async () => {
    const repo = new IndexedDbSyncRepository();
    const gateway = new MemoryGateway();
    gateway.pushBooks = async () => {
      throw new SyncException('offline');
    };
    const book = makeBook('b1', { dirty: true, title: 'Local title' });
    await putDocumentDetails(book, [], []);
    const engine = new SyncEngine({
      auth: fakeAuth({ id: 'user-a', email: 'a@example.com' }),
      gateway,
      repository: repo,
    });
    await expect(engine.syncOnce()).rejects.toThrow('offline');
    expect((await getDocument('b1'))?.title).toBe('Local title');
    expect(await repo.getDirtyBooks()).toHaveLength(1);
    expect(gateway.documents.size).toBe(0);
  });

  it('syncs normally when the hosted entitlement is active or self-hosted', async () => {
    const repo = new IndexedDbSyncRepository();
    const gateway = new MemoryGateway();
    const book = makeBook('b1', { dirty: true });
    await putDocumentDetails(book, [], []);
    const hosted = new SyncEngine({
      auth: fakeAuth({ id: 'user-a', email: 'a@example.com' }),
      gateway,
      repository: repo,
      entitlement: async () => ({
        hosted: true,
        syncEnabled: true,
        status: 'active',
      }),
    });
    const result = await hosted.syncOnce();
    expect(result.outcome).toBe('synced');
    expect(gateway.documents.has('hash-b1')).toBe(true);

    await resetGooshDb();
    const selfHostedGateway = new MemoryGateway();
    const selfHosted = new SyncEngine({
      auth: fakeAuth({ id: 'user-a', email: 'a@example.com' }),
      gateway: selfHostedGateway,
      repository: new IndexedDbSyncRepository(),
      entitlement: async () => ({
        hosted: false,
        syncEnabled: true,
        status: 'active',
      }),
    });
    expect((await selfHosted.syncOnce()).outcome).toBe('synced');
  });

  it('returns notSignedIn when there is no session and binds first account', async () => {
    const repo = new IndexedDbSyncRepository();
    const gateway = new MemoryGateway();
    const signedOut = new SyncEngine({
      auth: fakeAuth(null),
      gateway,
      repository: repo,
    });
    expect((await signedOut.syncOnce()).outcome).toBe('notSignedIn');

    const signedIn = new SyncEngine({
      auth: fakeAuth({ id: 'user-a', email: 'a@example.com' }),
      gateway,
      repository: repo,
    });
    await signedIn.syncOnce();
    const state = await getSyncState();
    expect(state.userId).toBe('user-a');
    expect(state.boundEmail).toBe('a@example.com');
  });
});

describe('sync repository apply-remote conflict rules', () => {
  it('local dirty rows win and remote rows are skipped', async () => {
    const repo = new IndexedDbSyncRepository();
    const book = makeBook('b1', { dirty: true, title: 'Local title' });
    await putDocument(book);
    const status = await repo.applyRemoteBook({
      bookHash: remoteBookHash(book),
      title: 'Remote title',
      author: 'Remote',
      pageCount: 99,
      sourceFileName: 'remote.pdf',
      addedAt: 1000,
      lastOpenedAt: null,
      deletedAt: null,
    });
    expect(status).toBe('skippedDirty');
    expect((await getDocument('b1'))?.title).toBe('Local title');

    await putPosition(makePosition('b1', { percent: 70, dirty: true }));
    expect(
      await repo.applyRemoteReadingPosition({
        bookHash: remoteBookHash(book),
        chapterId: 'c2',
        paragraphId: 'p2',
        charOffset: 0,
        percent: 0.1,
        finished: false,
      }),
    ).toBe(false);
    expect(await repo.isReadingPositionDirty(remoteBookHash(book))).toBe(true);

    await putHighlight(makeHighlight('b1', { dirty: true, start: 2, end: 8 }));
    expect(
      await repo.applyRemoteHighlight({
        id: 'hl1',
        bookHash: remoteBookHash(book),
        chapterId: 'c2',
        paragraphId: 'p2',
        startOffset: 0,
        endOffset: 4,
        color: 'blue',
        createdAt: 5000,
        deletedAt: null,
      }),
    ).toBe(false);
    expect(await repo.isHighlightDirty('hl1')).toBe(true);

    await setSetting('appSettings', { ...DEFAULT_APP_SETTINGS, syncDirty: true });
    expect(
      await repo.applyRemoteSettings({
        readerJson: JSON.stringify({ theme: 'night', fontSize: 22 }),
        ttsJson: JSON.stringify({ providerId: 'system' }),
      }),
    ).toBe(false);
  });

  it('applies remote rows when local rows are clean and preserves device-local reader prefs', async () => {
    const repo = new IndexedDbSyncRepository();
    const book = makeBook('b1', { dirty: false });
    await putDocument(book);
    const status = await repo.applyRemoteBook({
      bookHash: remoteBookHash(book),
      title: 'Remote title',
      author: 'Remote Author',
      pageCount: 20,
      sourceFileName: 'remote.pdf',
      addedAt: 1000,
      lastOpenedAt: 2000,
      deletedAt: null,
    });
    expect(status).toBe('applied');
    expect((await getDocument('b1'))?.title).toBe('Remote title');
    await putPosition(makePosition('b1', { dirty: false }));
    expect(
      await repo.applyRemoteReadingPosition({
        bookHash: remoteBookHash(book),
        chapterId: 'c3',
        paragraphId: 'p3',
        charOffset: 5,
        percent: 0.8,
        finished: true,
      }),
    ).toBe(true);
    await putHighlight(makeHighlight('b1', { dirty: false, text: 'Local text', note: 'Local note' }));
    expect(
      await repo.applyRemoteHighlight({
        id: 'hl1',
        bookHash: remoteBookHash(book),
        chapterId: 'c3',
        paragraphId: 'p3',
        startOffset: 1,
        endOffset: 6,
        color: 'yellow',
        createdAt: 3000,
        deletedAt: null,
      }),
    ).toBe(true);
    const localSettings: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      reader: { ...DEFAULT_APP_SETTINGS.reader, layout: 'two-page', ruler: true },
      syncDirty: false,
    };
    await setSetting('appSettings', localSettings);
    expect(
      await repo.applyRemoteSettings({
        readerJson: JSON.stringify({ theme: 'sepia', fontSize: 21, lineHeight: 1.8 }),
        ttsJson: JSON.stringify({ providerId: 'system', speed: 1.25, pitch: 1.1 }),
      }),
    ).toBe(true);
    const merged = await getSetting<AppSettings>('appSettings', DEFAULT_APP_SETTINGS);
    // Legacy Sepia migrates to Rosé Pine Dawn; local layout prefs are kept.
    expect(merged.reader.theme).toBe('rose-pine-dawn');
    expect(merged.reader.fontSize).toBe(21);
    expect(merged.reader.layout).toBe('two-page');
    expect(merged.reader.ruler).toBe(true);
    expect(merged.tts.speed).toBe(1.25);
    expect(merged.tts.pitch).toBe(1.1);
    expect(remoteSettingsForPush(merged).readerJson).not.toContain('readingRuler');
  });
});
