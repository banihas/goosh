import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_APP_SETTINGS, type Document } from '../types';
import {
  getDocument,
  getSetting,
  putDocumentDetails,
  resetGooshDb,
  setSyncState,
} from '../lib/storage';
import { SyncEngine } from '../lib/sync/engine';
import {
  IndexedDbSyncRepository,
  remoteBookHash,
} from '../lib/sync/repository';
import type {
  RemoteBook,
  RemoteHighlight,
  RemoteReadingPosition,
  RemoteSettings,
  SyncUser,
} from '../lib/sync/models';
import type { SyncAuthGateway, SyncGateway } from '../lib/sync/gateway';
import {
  setSyncRuntimeForTests,
  useAppStore,
} from '../state/store';

const USER: SyncUser = { id: 'user-a', email: 'a@example.com' };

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
      return 'https://pay.test/checkout';
    },
    async createPortalSession() {
      return 'https://pay.test/portal';
    },
    async deleteAccount() {},
  };
}

class MemoryGateway implements SyncGateway {
  documents = new Map<string, RemoteBook>();
  async uploadCover() {}
  async downloadCover() {
    return null;
  }
  async deleteCover() {}
  async uploadSource() {}
  async downloadSource() {
    return null;
  }
  async deleteSource() {}
  async pushBooks(rows: RemoteBook[]) {
    for (const row of rows) this.documents.set(row.bookHash, row);
  }
  async pushReadingPositions(_rows: RemoteReadingPosition[]) {}
  async pushHighlights(_rows: RemoteHighlight[]) {}
  async pushSettings(_settings: RemoteSettings) {}
  async pullBooks() {
    return [...this.documents.values()];
  }
  async pullReadingPositions() {
    return [];
  }
  async pullHighlights() {
    return [];
  }
  async pullSettings() {
    return null;
  }
  async deleteRemoteBookContent() {}
}

function makeBook(id: string, contentHash: string): Document {
  return {
    id,
    format: 'pdf',
    title: `Book ${id}`,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash,
    pageCount: 4,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: 1000,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new Uint8Array([37, 80, 68, 70]).buffer,
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    finished: false,
    sample: false,
    hasLocalPdf: true,
    dirty: false,
    deletedAt: null,
  };
}

const initial = useAppStore.getState();

async function seedDevice(books: Document[]): Promise<void> {
  await resetGooshDb();
  await setSyncState({
    userId: USER.id,
    boundEmail: USER.email,
    lastSyncedAt: null,
  });
  for (const book of books) {
    await putDocumentDetails(book, [], []);
  }
}

function installSync(gateway: MemoryGateway): SyncEngine {
  const auth = fakeAuth(USER);
  const repository = new IndexedDbSyncRepository();
  const engine = new SyncEngine({ auth, gateway, repository });
  setSyncRuntimeForTests({ auth, gateway, repository, engine });
  useAppStore.setState({
    syncUi: {
      ...useAppStore.getState().syncUi,
      configured: true,
      signedIn: true,
      offline: false,
      syncing: false,
    },
  });
  return engine;
}

beforeEach(async () => {
  useAppStore.setState(initial, true);
  setSyncRuntimeForTests({});
});

afterEach(async () => {
  setSyncRuntimeForTests({});
  useAppStore.setState(initial, true);
  await resetGooshDb();
});

describe('store sync reconciliation', () => {
  it('replaces the active document when a pull deletes it', async () => {
    const active = makeBook('book-a', 'hash-a');
    const other = makeBook('book-b', 'hash-b');
    await seedDevice([active, other]);
    await useAppStore.getState().refreshDocuments();
    await useAppStore.getState().applySettings({
      activeDocumentId: active.id,
      syncDirty: false,
    });
    await useAppStore.getState().loadDocumentDetails(active.id);
    useAppStore.setState({
      hydrations: {
        [active.id]: { status: 'ready', stage: null, error: null },
      },
    });

    const gateway = new MemoryGateway();
    gateway.documents.set(remoteBookHash(active), {
      bookHash: remoteBookHash(active),
      title: active.title,
      author: active.author,
      format: active.format,
      pageCount: active.pageCount,
      sourceFileName: active.fileName,
      addedAt: active.createdAt,
      lastOpenedAt: active.lastOpenedAt,
      deletedAt: 5000,
    });
    installSync(gateway);

    await useAppStore.getState().syncNow();

    const state = useAppStore.getState();
    expect(await getDocument(active.id)).toBeUndefined();
    expect(state.documents.map((book) => book.id)).toEqual([other.id]);
    expect(state.settings.activeDocumentId).toBe(other.id);
    expect(state.details?.documentId).toBe(other.id);
    expect(state.selectedDocumentId).toBe(other.id);
    expect(state.hydrations[active.id]).toBeUndefined();
    expect(
      (await getSetting('appSettings', DEFAULT_APP_SETTINGS)).activeDocumentId,
    ).toBe(other.id);
  });

  it('clears active document and stale details when the last book is deleted remotely', async () => {
    const active = makeBook('book-only', 'hash-only');
    await seedDevice([active]);
    await useAppStore.getState().refreshDocuments();
    await useAppStore.getState().applySettings({
      activeDocumentId: active.id,
      syncDirty: false,
    });
    await useAppStore.getState().loadDocumentDetails(active.id);

    const gateway = new MemoryGateway();
    gateway.documents.set(remoteBookHash(active), {
      bookHash: remoteBookHash(active),
      title: active.title,
      author: active.author,
      format: active.format,
      pageCount: active.pageCount,
      sourceFileName: active.fileName,
      addedAt: active.createdAt,
      lastOpenedAt: active.lastOpenedAt,
      deletedAt: 6000,
    });
    installSync(gateway);

    await useAppStore.getState().syncNow();

    const state = useAppStore.getState();
    expect(state.documents).toHaveLength(0);
    expect(state.settings.activeDocumentId).toBeNull();
    expect(state.details).toBeNull();
    expect(state.selectedDocumentId).toBeNull();
    expect(
      (await getSetting('appSettings', DEFAULT_APP_SETTINGS)).activeDocumentId,
    ).toBeNull();
  });

  it('does not start another sync while one is already running', async () => {
    const active = makeBook('book-a', 'hash-a');
    await seedDevice([active]);
    await useAppStore.getState().refreshDocuments();
    const gateway = new MemoryGateway();
    gateway.documents.set(remoteBookHash(active), {
      bookHash: remoteBookHash(active),
      title: active.title,
      author: active.author,
      format: active.format,
      pageCount: active.pageCount,
      sourceFileName: active.fileName,
      addedAt: active.createdAt,
      lastOpenedAt: active.lastOpenedAt,
      deletedAt: 7000,
    });
    installSync(gateway);
    useAppStore.setState({
      syncUi: { ...useAppStore.getState().syncUi, syncing: true },
    });

    await useAppStore.getState().syncNow();

    expect(await getDocument(active.id)).toBeDefined();
    expect(useAppStore.getState().documents).toHaveLength(1);
  });
});
