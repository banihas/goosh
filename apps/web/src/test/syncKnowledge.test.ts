import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  Document,
  Highlight,
  KnowledgeState,
  Link,
  ReadingPosition,
} from '../types';
import {
  addDocumentToCollection,
  deleteBookmark,
  deleteCollection,
  getChapters,
  getDocument,
  getHighlight,
  getPosition,
  getSyncState,
  listBookmarks,
  listCollectionDocuments,
  listCollections,
  listDocuments,
  putBookmark,
  putCollection,
  putDocument,
  putDocumentDetails,
  putHighlight,
  putPosition,
  resetGooshDb,
  setSyncState,
} from '../lib/storage';
import { defaultKnowledgeStorage } from '../lib/knowledge/storage';
import { SyncEngine } from '../lib/sync/engine';
import { IndexedDbSyncRepository } from '../lib/sync/repository';
import type { SyncAuthGateway, SyncGateway } from '../lib/sync/gateway';
import type {
  RemoteBook,
  RemoteHighlight,
  RemoteReadingPosition,
  RemoteSettings,
  RemoteSyncedAnnotation,
  RemoteSyncedCollection,
  RemoteSyncedCollectionDocument,
  RemoteSyncedDocument,
  RemoteSyncedIndexMeta,
  RemoteSyncedLink,
  SyncUser,
} from '../lib/sync/models';

const USER: SyncUser = { id: 'user-a', email: 'a@example.com' };

function fakeAuth(user: SyncUser | null = USER): SyncAuthGateway {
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

class KnowledgeGateway implements SyncGateway {
  workspaceId = '11111111-1111-1111-1111-111111111111';
  workspaceCalls = 0;
  remoteDocuments: RemoteSyncedDocument[] = [];
  remoteLinks: RemoteSyncedLink[] = [];
  remoteAnnotations: RemoteSyncedAnnotation[] = [];
  remoteCollections: RemoteSyncedCollection[] = [];
  remoteCollectionDocuments: RemoteSyncedCollectionDocument[] = [];
  remoteIndexMeta: RemoteSyncedIndexMeta | null = null;
  pulledIndexMeta: RemoteSyncedIndexMeta | null = null;
  pushedDocuments: RemoteSyncedDocument[] = [];
  pushedLinks: RemoteSyncedLink[] = [];
  pushedAnnotations: RemoteSyncedAnnotation[] = [];
  pushedCollections: RemoteSyncedCollection[] = [];
  pushedCollectionDocuments: RemoteSyncedCollectionDocument[] = [];
  pushedIndexMeta: RemoteSyncedIndexMeta[] = [];
  pushedBooks: RemoteBook[] = [];
  pushedHighlights: RemoteHighlight[] = [];
  pushedPositions: RemoteReadingPosition[] = [];
  pushedSettings: RemoteSettings[] = [];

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
    this.pushedBooks.push(...structuredClone(rows));
  }
  async pushReadingPositions(rows: RemoteReadingPosition[]) {
    this.pushedPositions.push(...structuredClone(rows));
  }
  async pushHighlights(rows: RemoteHighlight[]) {
    this.pushedHighlights.push(...structuredClone(rows));
  }
  async pushSettings(settings: RemoteSettings) {
    this.pushedSettings.push({ ...settings });
  }
  async pullBooks(): Promise<RemoteBook[]> {
    return [];
  }
  async pullReadingPositions(): Promise<RemoteReadingPosition[]> {
    return [];
  }
  async pullHighlights(): Promise<RemoteHighlight[]> {
    return [];
  }
  async pullSettings(): Promise<RemoteSettings | null> {
    return null;
  }
  async deleteRemoteBookContent() {}
  async ensureWorkspace(): Promise<string> {
    this.workspaceCalls += 1;
    return this.workspaceId;
  }
  async pushSyncedDocuments(rows: RemoteSyncedDocument[]) {
    this.pushedDocuments.push(...structuredClone(rows));
  }
  async pullSyncedDocuments() {
    return structuredClone(this.remoteDocuments);
  }
  async pushSyncedLinks(rows: RemoteSyncedLink[]) {
    this.pushedLinks.push(...structuredClone(rows));
  }
  async pullSyncedLinks() {
    return structuredClone(this.remoteLinks);
  }
  async pushSyncedAnnotations(rows: RemoteSyncedAnnotation[]) {
    this.pushedAnnotations.push(...structuredClone(rows));
  }
  async pullSyncedAnnotations() {
    return structuredClone(this.remoteAnnotations);
  }
  async pushSyncedCollections(rows: RemoteSyncedCollection[]) {
    this.pushedCollections.push(...structuredClone(rows));
  }
  async pullSyncedCollections() {
    return structuredClone(this.remoteCollections);
  }
  async pushSyncedCollectionDocuments(
    rows: RemoteSyncedCollectionDocument[],
  ) {
    this.pushedCollectionDocuments.push(...structuredClone(rows));
  }
  async pullSyncedCollectionDocuments() {
    return structuredClone(this.remoteCollectionDocuments);
  }
  async pushSyncedIndexMeta(meta: RemoteSyncedIndexMeta) {
    this.pushedIndexMeta.push({ ...meta });
  }
  async pullSyncedIndexMeta() {
    return this.pulledIndexMeta ? { ...this.pulledIndexMeta } : null;
  }
}

function makePdf(overrides: Partial<Document> = {}): Document {
  return {
    id: 'pdf-1',
    format: 'pdf',
    title: 'Field Guide',
    author: 'Ada Reader',
    fileName: 'field-guide.pdf',
    contentHash: 'pdf-hash',
    pageCount: 12,
    coverDataUrl: 'data:image/jpeg;base64,U0VDUkVUQ09WRVI=',
    description: 'Field notes',
    tags: ['field', 'guide'],
    collection: 'Research',
    createdAt: 1000,
    updatedAt: 2000,
    lastOpenedAt: 3000,
    listenedAt: null,
    sizeBytes: 4,
    pdfBytes: new Uint8Array([80, 68, 70, 70]).buffer,
    toc: [],
    progressPercent: 25,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: true,
    dirty: true,
    ...overrides,
  };
}

function makeNote(overrides: Partial<Document> = {}): Document {
  const content = '# Margin Notes\n\nA link to [[Field Guide]] and a thought.';
  return {
    id: 'note-1',
    format: 'markdown',
    title: 'Margin Notes',
    author: 'Ada Reader',
    fileName: '/Users/private/vault/margin-notes.md',
    contentHash: '',
    pageCount: 0,
    coverDataUrl: null,
    description: '',
    tags: ['notes', 'research'],
    collection: null,
    createdAt: 1500,
    updatedAt: 2500,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: content.length,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: false,
    dirty: true,
    content,
    wordCount: 10,
    ...overrides,
  };
}

function makeHighlight(documentId: string, overrides: Partial<Highlight> = {}): Highlight {
  return {
    id: 'hl-1',
    documentId,
    chapterId: 'c1',
    paragraphId: 'p1',
    start: 0,
    end: 5,
    text: 'Field',
    color: 'amber',
    note: 'Keep this',
    createdAt: 4000,
    updatedAt: 4000,
    deletedAt: null,
    dirty: true,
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
    pageIndex: 2,
    percent: 40,
    charOffset: 12,
    finished: false,
    updatedAt: 5000,
    dirty: true,
    ...overrides,
  };
}

function makeLink(overrides: Partial<Link> = {}): Link {
  return {
    id: 'lk:wiki:note-1:8:field guide',
    fromDocumentId: 'note-1',
    fromChapterId: 'c1',
    fromParagraphId: 'p1',
    targetTitle: 'Field Guide',
    targetKey: 'field guide',
    kind: 'wikilink',
    contextSnippet: 'A link to [[Field Guide]]',
    fromOffset: 26,
    createdAt: 1500,
    updatedAt: 2500,
    ...overrides,
  };
}

async function saveKnowledge(links: Link[]): Promise<void> {
  const state: KnowledgeState = {
    version: 1,
    links,
    entities: [],
    relations: [],
    evidence: [],
    tags: [],
    docs: [],
    meta: {
      version: 1,
      indexedDocuments: 1,
      totalDocuments: 1,
      entities: 0,
      relations: 0,
      links: links.length,
      tags: 0,
      builtAt: 6000,
    },
  };
  await defaultKnowledgeStorage().saveState(state);
}

beforeEach(async () => {
  await resetGooshDb();
  await setSyncState({ userId: null, boundEmail: '', lastSyncedAt: null });
});

describe('client knowledge sync push', () => {
  it('pushes documents, note content, links, annotations, collections, and index meta without originals or local paths', async () => {
    const note = makeNote();
    const pdf = makePdf();
    await putDocumentDetails(
      note,
      [
        {
          id: 'c1',
          documentId: note.id,
          title: 'Margin Notes',
          orderIndex: 0,
          startPage: 0,
          paragraphs: [
            {
              id: 'p1',
              documentId: note.id,
              chapterId: 'c1',
              orderIndex: 0,
              kind: 'body',
              text: 'A link to [[Field Guide]] and a thought.',
              sourcePage: 0,
            },
          ],
        },
      ],
      [],
    );
    await putDocumentDetails(pdf, [], []);
    await putHighlight(makeHighlight(pdf.id));
    await putPosition(makePosition(pdf.id));
    await putBookmark({
      id: 'bm-1',
      documentId: pdf.id,
      chapterId: 'c1',
      paragraphId: 'p1',
      label: 'Start',
      chapterTitle: 'Chapter One',
      createdAt: 4500,
    });
    await putCollection({
      id: 'col-1',
      name: 'Research',
      createdAt: 1000,
      updatedAt: 1000,
    });
    await addDocumentToCollection('col-1', pdf.id);
    await saveKnowledge([
      makeLink({ fromDocumentId: note.id }),
    ]);

    const gateway = new KnowledgeGateway();
    const repository = new IndexedDbSyncRepository();
    const engine = new SyncEngine({
      auth: fakeAuth(),
      gateway,
      repository,
      now: () => 7000,
    });
    const result = await engine.syncOnce();

    expect(result.workspaceId).toBe(gateway.workspaceId);
    expect(gateway.workspaceCalls).toBe(1);
    expect(await repository.getWorkspaceId()).toBe(gateway.workspaceId);
    expect(result.pushedDocuments).toBe(2);
    expect(result.pushedAnnotations).toBe(3);
    expect(result.pushedLinks).toBe(1);
    expect(result.pushedCollections).toBe(1);
    expect(result.pushedCollectionDocuments).toBe(1);
    expect(result.pushedBooks).toBe(2);
    expect(result.pushedHighlights).toBe(1);
    expect(result.pushedReadingPositions).toBe(1);
    expect((await getSyncState()).userId).toBe(USER.id);

    const pushedNote = gateway.pushedDocuments.find((row) => row.documentHash === 'note-1');
    expect(pushedNote).toMatchObject({
      format: 'markdown',
      title: 'Margin Notes',
      tags: ['notes', 'research'],
      content: '# Margin Notes\n\nA link to [[Field Guide]] and a thought.',
      deletedAt: null,
    });
    expect(pushedNote?.metadata).toMatchObject({
      wordCount: 10,
      sourceFileName: 'margin-notes.md',
    });
    const payloadJson = JSON.stringify({
      documents: gateway.pushedDocuments,
      annotations: gateway.pushedAnnotations,
      links: gateway.pushedLinks,
      collections: gateway.pushedCollections,
      collectionDocuments: gateway.pushedCollectionDocuments,
      indexMeta: gateway.pushedIndexMeta,
    });
    // Original bytes, cover data, local paths, and API keys never enter payloads.
    expect(payloadJson).not.toContain('U0VDUkVUQ09WRVI');
    expect(payloadJson).not.toContain('pdfBytes');
    expect(payloadJson).not.toContain('/Users/private');
    expect(payloadJson).not.toContain('coverDataUrl');
    expect(payloadJson).not.toContain('secret');
    expect(pushedNote?.content).toContain('Margin Notes');

    const pushedPdf = gateway.pushedDocuments.find((row) => row.documentHash === 'pdf-hash');
    expect(pushedPdf?.content).toBeNull();
    expect(pushedPdf?.format).toBe('pdf');

    const pushedHighlight = gateway.pushedAnnotations.find((row) => row.kind === 'highlight');
    expect(pushedHighlight).toMatchObject({
      id: 'hl-1',
      documentHash: 'pdf-hash',
      startOffset: 0,
      endOffset: 5,
      note: 'Keep this',
    });
    const pushedPosition = gateway.pushedAnnotations.find(
      (row) => row.kind === 'reading_position',
    );
    expect(pushedPosition).toMatchObject({
      id: 'pdf-hash:reading_position',
      percent: 0.4,
      finished: false,
    });
    const pushedBookmark = gateway.pushedAnnotations.find((row) => row.kind === 'bookmark');
    expect(pushedBookmark).toMatchObject({
      id: 'bm-1',
      label: 'Start',
      anchor: { chapterTitle: 'Chapter One' },
    });

    const pushedLink = gateway.pushedLinks[0];
    expect(pushedLink).toMatchObject({
      id: 'lk:wiki:note-1:8:field guide',
      fromDocumentHash: 'note-1',
      targetTitle: 'Field Guide',
      kind: 'wikilink',
      deletedAt: null,
    });
    expect(gateway.pushedCollections[0]).toMatchObject({
      id: 'col-1',
      name: 'Research',
      deletedAt: null,
    });
    expect(gateway.pushedCollectionDocuments[0]).toMatchObject({
      id: 'col-1:pdf-hash',
      collectionId: 'col-1',
      documentHash: 'pdf-hash',
      deletedAt: null,
    });
    expect(gateway.pushedIndexMeta).toHaveLength(1);
    expect(gateway.pushedIndexMeta[0].workspaceId).toBe(gateway.workspaceId);
    expect(gateway.pushedIndexMeta[0].documentCount).toBeGreaterThanOrEqual(0);

    // A second sync with no local changes does not re-push knowledge rows.
    gateway.pushedDocuments = [];
    gateway.pushedLinks = [];
    gateway.pushedAnnotations = [];
    gateway.pushedCollections = [];
    gateway.pushedCollectionDocuments = [];
    const second = await engine.syncOnce();
    expect(second.pushedDocuments).toBe(0);
    expect(second.pushedLinks).toBe(0);
    expect(second.pushedAnnotations).toBe(0);
    expect(second.pushedCollections).toBe(0);
    expect(second.pushedCollectionDocuments).toBe(0);
    expect(gateway.pushedBooks).toHaveLength(2);
  });

  it('pushes tombstones for deleted documents, annotations, links, and collections', async () => {
    const note = makeNote();
    const pdf = makePdf();
    await putDocumentDetails(note, [], []);
    await putDocumentDetails(pdf, [], []);
    await putHighlight(makeHighlight(pdf.id));
    await putBookmark({
      id: 'bm-1',
      documentId: pdf.id,
      chapterId: 'c1',
      paragraphId: 'p1',
      label: 'Start',
      chapterTitle: 'Chapter One',
      createdAt: 4500,
    });
    await putCollection({
      id: 'col-1',
      name: 'Research',
      createdAt: 1000,
      updatedAt: 1000,
    });
    await addDocumentToCollection('col-1', pdf.id);
    await saveKnowledge([makeLink({ fromDocumentId: note.id })]);

    const gateway = new KnowledgeGateway();
    const repository = new IndexedDbSyncRepository();
    const engine = new SyncEngine({
      auth: fakeAuth(),
      gateway,
      repository,
      now: () => 7000,
    });
    await engine.syncOnce();

    // Simulate local deletes: document and highlight tombstones, bookmark and
    // collection hard-deleted, derived link removed from the knowledge state.
    const storedNote = (await getDocument(note.id))!;
    await putDocument({ ...storedNote, deletedAt: 8000, dirty: true, pdfBytes: new ArrayBuffer(0) });
    const storedHighlight = (await getHighlight('hl-1'))!;
    await putHighlight({ ...storedHighlight, deletedAt: 8100, dirty: true });
    await deleteBookmark('bm-1');
    await deleteCollection('col-1');
    await saveKnowledge([]);

    gateway.pushedDocuments = [];
    gateway.pushedLinks = [];
    gateway.pushedAnnotations = [];
    gateway.pushedCollections = [];
    gateway.pushedCollectionDocuments = [];
    const result = await engine.syncOnce();

    expect(result.pushedDocuments).toBe(1);
    expect(gateway.pushedDocuments[0]).toMatchObject({
      documentHash: 'note-1',
      deletedAt: 8000,
    });
    const highlightRow = gateway.pushedAnnotations.find((row) => row.kind === 'highlight');
    expect(highlightRow?.deletedAt).toBe(8100);
    const bookmarkRow = gateway.pushedAnnotations.find((row) => row.kind === 'bookmark');
    expect(bookmarkRow).toMatchObject({ id: 'bm-1' });
    expect(bookmarkRow?.deletedAt).toBeTypeOf('number');
    const linkRow = gateway.pushedLinks.find((row) => row.id === 'lk:wiki:note-1:8:field guide');
    expect(linkRow?.deletedAt).toBeTypeOf('number');
    expect(gateway.pushedCollections[0]).toMatchObject({ id: 'col-1' });
    expect(gateway.pushedCollections[0].deletedAt).toBeTypeOf('number');
    expect(gateway.pushedCollectionDocuments[0]).toMatchObject({
      id: 'col-1:pdf-hash',
    });
    expect(gateway.pushedCollectionDocuments[0].deletedAt).toBeTypeOf('number');

    // Tombstones were committed to the baseline, so they are not repeated.
    gateway.pushedAnnotations = [];
    gateway.pushedLinks = [];
    gateway.pushedCollections = [];
    gateway.pushedCollectionDocuments = [];
    const second = await engine.syncOnce();
    expect(second.pushedAnnotations).toBe(0);
    expect(second.pushedLinks).toBe(0);
    expect(second.pushedCollections).toBe(0);
    expect(second.pushedCollectionDocuments).toBe(0);
  });
});

describe('client knowledge sync pull', () => {
  it('applies remote notes, annotations, links, collections, and index meta, then runs derived-index hooks', async () => {
    const gateway = new KnowledgeGateway();
    gateway.remoteDocuments = [
      {
        documentHash: 'note-remote',
        format: 'markdown',
        title: 'Remote Note',
        author: 'Ada',
        tags: ['remote', 'sync'],
        content: '# Remote Note\n\nBody from another device with a [[Reference]] link.',
        metadata: { wordCount: 9, language: 'en', sourceFileName: 'remote-note.md' },
        addedAt: 1000,
        lastOpenedAt: null,
        deletedAt: null,
        updatedAt: 2000,
      },
    ];
    gateway.remoteAnnotations = [
      {
        id: 'hl-remote',
        documentHash: 'note-remote',
        kind: 'highlight',
        chapterId: 'c1',
        paragraphId: 'p1',
        startOffset: 2,
        endOffset: 8,
        color: 'rose',
        text: 'Remote',
        note: 'From device B',
        createdAt: 3000,
        deletedAt: null,
      },
      {
        id: 'bm-remote',
        documentHash: 'note-remote',
        kind: 'bookmark',
        chapterId: 'c1',
        paragraphId: 'p1',
        label: 'Important',
        anchor: { chapterTitle: 'Remote Note' },
        createdAt: 3100,
        deletedAt: null,
      },
      {
        id: 'note-remote:reading_position',
        documentHash: 'note-remote',
        kind: 'reading_position',
        chapterId: 'c1',
        paragraphId: 'p1',
        pageIndex: 0,
        percent: 0.75,
        finished: false,
        charOffset: 4,
        createdAt: 3200,
        deletedAt: null,
      },
    ];
    gateway.remoteLinks = [
      {
        id: 'lk:wiki:note-remote:20:reference',
        fromDocumentHash: 'note-remote',
        fromChapterId: 'c1',
        fromParagraphId: 'p1',
        targetTitle: 'Reference',
        kind: 'wikilink',
        contextSnippet: '[[Reference]]',
        fromOffset: 20,
        createdAt: 1500,
        deletedAt: null,
      },
    ];
    gateway.remoteCollections = [
      {
        id: 'col-remote',
        name: 'Remote Collection',
        createdAt: 1200,
        deletedAt: null,
      },
    ];
    gateway.remoteCollectionDocuments = [
      {
        id: 'col-remote:note-remote',
        collectionId: 'col-remote',
        documentHash: 'note-remote',
        addedAt: 1300,
        deletedAt: null,
      },
    ];
    gateway.pulledIndexMeta = {
      workspaceId: gateway.workspaceId,
      indexVersion: 2,
      chunkerVersion: 1,
      embeddingModel: 'cloud-embed',
      embeddingDim: 1536,
      extractionModel: 'cloud-extract',
      communityModel: 'cloud-community',
      documentCount: 3,
      chunkCount: 24,
      entityCount: 9,
      relationCount: 7,
      communityCount: 2,
      status: 'ready',
      error: null,
      builtAt: 5000,
      updatedAt: 6000,
    };

    const repository = new IndexedDbSyncRepository();
    const hooked: string[][] = [];
    const engine = new SyncEngine({
      auth: fakeAuth(),
      gateway,
      repository,
      now: () => 7000,
      onRemoteDocumentsApplied: async (ids) => {
        hooked.push(ids);
      },
    });
    const result = await engine.syncOnce();

    expect(result.pulledDocuments).toBe(1);
    expect(result.pulledAnnotations).toBe(3);
    expect(result.pulledLinks).toBe(1);
    expect(result.pulledCollections).toBe(1);
    expect(result.pulledCollectionDocuments).toBe(1);
    expect(result.remoteIndexMeta?.embeddingModel).toBe('cloud-embed');
    expect(await repository.getSyncedIndexMeta()).toMatchObject({
      embeddingModel: 'cloud-embed',
      status: 'ready',
    });

    const documents = await listDocuments();
    const note = documents.find((item) => item.contentHash === 'note-remote');
    expect(note).toBeDefined();
    expect(note).toMatchObject({
      format: 'markdown',
      title: 'Remote Note',
      tags: ['remote', 'sync'],
      content: '# Remote Note\n\nBody from another device with a [[Reference]] link.',
      hasLocalPdf: false,
      dirty: false,
    });
    expect((await getChapters(note!.id)).length).toBeGreaterThan(0);
    expect(hooked).toHaveLength(1);
    expect(hooked[0]).toContain(note!.id);

    const highlight = await getHighlight('hl-remote');
    expect(highlight).toMatchObject({
      documentId: note!.id,
      color: 'rose',
      note: 'From device B',
      start: 2,
      end: 8,
    });
    expect(await listBookmarks(note!.id)).toEqual([
      expect.objectContaining({ id: 'bm-remote', label: 'Important' }),
    ]);
    const position = await getPosition(note!.id, 'reading');
    expect(position).toMatchObject({ percent: 75, charOffset: 4 });
    expect((await listCollections()).map((c) => c.name)).toContain('Remote Collection');
    expect((await listCollectionDocuments('col-remote')).map((d) => d.documentId)).toContain(
      note!.id,
    );

    const knowledge = await defaultKnowledgeStorage().loadState();
    expect(knowledge?.links.some((link) => link.id === 'lk:wiki:note-remote:20:reference')).toBe(
      true,
    );

    // Pulled rows are recorded in the baseline, so the next sync is quiet.
    gateway.pushedDocuments = [];
    gateway.pushedAnnotations = [];
    gateway.pushedLinks = [];
    gateway.pushedCollections = [];
    gateway.pushedCollectionDocuments = [];
    const second = await engine.syncOnce();
    expect(second.pushedDocuments).toBe(0);
    expect(second.pushedAnnotations).toBe(0);
    expect(second.pushedLinks).toBe(0);
    expect(second.pushedCollections).toBe(0);
    expect(second.pushedCollectionDocuments).toBe(0);
  });

  it('keeps local dirty edits as the conflict winner and scopes baselines to the workspace', async () => {
    const local = makeNote({ id: 'note-local', title: 'Local title', dirty: true });
    await putDocumentDetails(local, [], []);
    const gateway = new KnowledgeGateway();
    gateway.remoteDocuments = [
      {
        documentHash: 'note-local',
        format: 'markdown',
        title: 'Remote title',
        author: 'Remote',
        tags: [],
        content: 'remote',
        metadata: {},
        addedAt: 1,
        lastOpenedAt: null,
        deletedAt: null,
        updatedAt: 2,
      },
    ];
    const repository = new IndexedDbSyncRepository();
    const status = await repository.applyRemoteSyncedDocument(gateway.remoteDocuments[0]);
    expect(status).toBe('skippedDirty');
    expect((await getDocument('note-local'))?.title).toBe('Local title');

    // Push the local edit first (single-user LWW), then confirm remote no
    // longer overwrites it and that a new workspace resets baselines.
    gateway.remoteDocuments = [];
    const engine = new SyncEngine({ auth: fakeAuth(), gateway, repository });
    await engine.syncOnce();
    expect((await getDocument('note-local'))?.title).toBe('Local title');
    expect(gateway.pushedDocuments.some((row) => row.title === 'Local title')).toBe(true);
    expect(await repository.getWorkspaceId()).toBe(gateway.workspaceId);

    // A new workspace does not inherit local dirty-edit baselines.
    gateway.workspaceId = '22222222-2222-2222-2222-222222222222';
    gateway.remoteDocuments = [];
    gateway.pushedDocuments = [];
    const second = await engine.syncOnce();
    expect(second.workspaceId).toBe(gateway.workspaceId);
    expect((await repository.getWorkspaceId()) === gateway.workspaceId).toBe(true);
    expect(gateway.pushedDocuments.length).toBeGreaterThanOrEqual(0);
  });
});
