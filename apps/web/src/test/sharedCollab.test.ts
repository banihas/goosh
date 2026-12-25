import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SharedNoteSession } from '../lib/collab/session';
import {
  buildSharedNoteTopic,
  setSharedRealtimeProviderForTests,
} from '../lib/collab/realtime';
import { parsePresencePayload, presenceColorForUser } from '../lib/collab/presence';
import {
  bytesToBase64,
  resetSharedNotesGatewayForTests,
} from '../lib/collab/rpc';
import {
  purgeAllSharedLocalData,
  purgeInaccessibleSharedNotes,
  upsertSharedNoteCache,
} from '../lib/collab/cache';
import {
  deleteSharedCollabDbForTests,
  getSharedNoteCache,
  listPendingSharedUpdates,
} from '../lib/collab/localStore';
import { sharedYjsDbName } from '../lib/collab/persistence';
import { searchLibrary } from '../lib/search/api';
import { resetWebSearchIndexForTests } from '../lib/search/webIndex';
import { resetGooshDb } from '../lib/storage';
import { buildStaticSite } from '../lib/publish/build';
import { buildBackupData } from '../lib/backup';
import { IndexedDbSyncRepository } from '../lib/sync/repository';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_LIBRARY_PREFS,
  type Document,
} from '../types';
import {
  FakeRealtimeBus,
  FakeSharedServer,
  type FakeUserGateway,
} from './helpers/sharedFakes';

const WS = '11111111-1111-4111-8111-111111111111';

let sessions: SharedNoteSession[] = [];
let bus: FakeRealtimeBus | null = null;

function makeSession(options: {
  server?: FakeSharedServer;
  gateway?: FakeUserGateway;
  noteId: string;
  workspaceId?: string;
  userId?: string;
  displayName?: string;
  clientId?: string;
  realtimeProvider?: FakeRealtimeBus | null;
  compactionUpdateThreshold?: number;
  compactionIdleMs?: number;
  presenceThrottleMs?: number;
  materializeDebounceMs?: number;
  retryBaseMs?: number;
  now?: () => number;
}): SharedNoteSession {
  const gateway = options.gateway ?? (options.server as FakeSharedServer).gatewayFor(options.userId ?? 'alice');
  const session = new SharedNoteSession({
    workspaceId: options.workspaceId ?? WS,
    workspaceName: 'Team Notes',
    noteId: options.noteId,
    userId: options.userId ?? 'alice',
    displayName: options.displayName ?? 'Alice',
    clientId: options.clientId ?? `client-${options.userId ?? 'alice'}`,
    gateway,
    realtimeProvider: options.realtimeProvider ?? null,
    compactionUpdateThreshold: options.compactionUpdateThreshold ?? 80,
    compactionIdleMs: options.compactionIdleMs ?? 60_000,
    presenceThrottleMs: options.presenceThrottleMs ?? 60,
    materializeDebounceMs: options.materializeDebounceMs ?? 5,
    retryBaseMs: options.retryBaseMs ?? 10,
    retryMaxMs: 40,
    ...(options.now ? { now: options.now } : {}),
  });
  sessions.push(session);
  return session;
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 2000,
): Promise<void> {
  const started = Date.now();
  while (true) {
    if (await check()) return;
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 5);
    await promise;
  }
}

function makeDocument(overrides: Partial<Document> = {}): Document {
  return {
    id: 'personal-1',
    format: 'markdown',
    title: 'Private Target',
    author: '',
    fileName: 'private.md',
    contentHash: '',
    pageCount: 0,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    content: '# Private Target\n\nPRIVATE_SECRET_BODY',
    ...overrides,
  };
}

beforeEach(async () => {
  sessions = [];
  bus = null;
  resetSharedNotesGatewayForTests();
  setSharedRealtimeProviderForTests(null);
  resetWebSearchIndexForTests();
  await resetGooshDb();
  await deleteSharedCollabDbForTests();
});

afterEach(async () => {
  for (const session of sessions) {
    await session.dispose().catch(() => undefined);
  }
  sessions = [];
  setSharedRealtimeProviderForTests(null);
  resetSharedNotesGatewayForTests();
  resetWebSearchIndexForTests();
  await deleteSharedCollabDbForTests();
  await resetGooshDb();
});

describe('shared note CRDT session', () => {
  it('converges concurrent edits from two Yjs documents via realtime and server sync', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor', bob: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Shared',
      markdown: '# Shared\n\nStart',
      createdBy: 'alice',
    });
    bus = new FakeRealtimeBus();
    const a = makeSession({
      server,
      noteId: note.id,
      userId: 'alice',
      clientId: 'client-a',
      realtimeProvider: bus,
    });
    const b = makeSession({
      server,
      noteId: note.id,
      userId: 'bob',
      displayName: 'Bob',
      clientId: 'client-b',
      realtimeProvider: bus,
    });
    await Promise.all([a.start(), b.start()]);
    await waitFor(
      () =>
        a.getSnapshot().status === 'synced' &&
        b.getSnapshot().status === 'synced' &&
        a.getSnapshot().markdown === '# Shared\n\nStart' &&
        b.getSnapshot().markdown === '# Shared\n\nStart',
    );

    a.replaceLocalMarkdown('# Shared\n\nStart A');
    b.replaceLocalMarkdown('# Shared\n\nStart B');
    await waitFor(
      () =>
        a.getSnapshot().pendingCount === 0 &&
        b.getSnapshot().pendingCount === 0 &&
        a.getSnapshot().markdown === b.getSnapshot().markdown &&
        a.getSnapshot().markdown.includes('A') &&
        a.getSnapshot().markdown.includes('B') &&
        server.markdownOf(note.id) === a.getSnapshot().markdown,
    );
    const peersA = a.getPresenceParticipants();
    const peersB = b.getPresenceParticipants();
    expect(peersA.map((p) => p.userId)).toEqual(['bob']);
    expect(peersB.map((p) => p.userId)).toEqual(['alice']);
    expect(peersA[0]?.color).toBe(presenceColorForUser('bob'));
    await Promise.all([a.close(), b.close()]);
  });

  it('keeps offline edits persisted across reload and flushes with idempotent retry', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Offline',
      markdown: 'Start',
      createdBy: 'alice',
    });
    const gateway = server.gatewayFor('alice');
    const first = makeSession({
      gateway,
      noteId: note.id,
      clientId: 'offline-client',
      retryBaseMs: 10_000,
    });
    await first.start();
    await waitFor(() => first.getSnapshot().status === 'synced');
    gateway.offline = true;
    first.replaceLocalMarkdown('Start offline edit');
    await waitFor(
      () =>
        first.getSnapshot().pendingCount === 1 &&
        first.getSnapshot().status === 'offline',
    );
    await first.close();
    expect((await listPendingSharedUpdates(note.id)).length).toBe(1);

    gateway.offline = false;
    const second = makeSession({
      gateway,
      noteId: note.id,
      clientId: 'offline-client',
      retryBaseMs: 10_000,
    });
    await second.start();
    await waitFor(
      () =>
        second.getSnapshot().pendingCount === 0 &&
        server.markdownOf(note.id) === 'Start offline edit',
    );
    expect((await listPendingSharedUpdates(note.id)).length).toBe(0);

    // Lost response after commit: retry with the same client id is a duplicate.
    gateway.dropNextAppendResponse = true;
    const beforeUpdates = server.notes.get(note.id)?.updates.length ?? 0;
    second.replaceLocalMarkdown('Start offline edit plus retry');
    await waitFor(() => (server.notes.get(note.id)?.updates.length ?? 0) > beforeUpdates);
    await second.syncNow();
    await waitFor(() => second.getSnapshot().pendingCount === 0);
    expect(server.notes.get(note.id)?.updates.length).toBe(beforeUpdates + 1);
    expect(server.markdownOf(note.id)).toBe('Start offline edit plus retry');
    await second.close();
  });

  it('applies missed server updates after reconnecting', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor', bob: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Missed',
      markdown: 'Start',
      createdBy: 'alice',
    });
    const gateway = server.gatewayFor('alice');
    const session = makeSession({ gateway, noteId: note.id, retryBaseMs: 10_000 });
    await session.start();
    await waitFor(() => session.getSnapshot().status === 'synced');
    gateway.offline = true;
    await session.syncNow();
    await waitFor(() => session.getSnapshot().status === 'offline');

    const update = server.externalUpdateFromText(note.id, 'Start from Bob');
    server.externalAppend(note.id, update, 'bob-client', 'bob');
    expect(session.getSnapshot().markdown).toBe('Start');

    gateway.offline = false;
    await session.syncNow();
    await waitFor(
      () =>
        session.getSnapshot().status === 'synced' &&
        session.getSnapshot().markdown === 'Start from Bob',
    );
    await session.close();
  });

  it('applies out-of-order and duplicate broadcasts safely and ignores own broadcasts', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor', bob: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Broadcast',
      markdown: 'Start',
      createdBy: 'alice',
    });
    bus = new FakeRealtimeBus();
    const session = makeSession({
      server,
      noteId: note.id,
      clientId: 'client-a',
      realtimeProvider: bus,
      retryBaseMs: 10_000,
    });
    await session.start();
    await waitFor(() => session.getSnapshot().status === 'synced');
    const channel = bus.channelsFor(buildSharedNoteTopic(WS, note.id))[0];
    expect(channel).toBeTruthy();

    const u1 = server.externalUpdateFromText(note.id, 'Start one');
    server.externalAppend(note.id, u1, 'bob-client', 'bob');
    const u2 = server.externalUpdateFromText(note.id, 'Start one two');

    channel.inject('update', { from: 'bob-client', update: bytesToBase64(u2) });
    channel.inject('update', { from: 'bob-client', update: bytesToBase64(u2) });
    channel.inject('update', { from: 'bob-client', update: bytesToBase64(u1) });
    await waitFor(() => session.getSnapshot().markdown === 'Start one two');

    const hacked = server.externalUpdateFromText(note.id, 'Start one two hacked');
    channel.inject('update', { from: session.clientId, update: bytesToBase64(hacked) });
    await waitFor(() => false, 40).catch(() => undefined);
    expect(session.getSnapshot().markdown).toBe('Start one two');
    expect(session.getSnapshot().pendingCount).toBe(0);
    await session.close();
  });

  it('compacts with conflict refetch/retry and handles compaction_required', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor', bob: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Compact',
      markdown: 'Start',
      createdBy: 'alice',
    });
    const session = makeSession({
      server,
      noteId: note.id,
      clientId: 'compact-client',
      compactionUpdateThreshold: 10,
      compactionIdleMs: 60_000,
    });
    await session.start();
    await waitFor(() => session.getSnapshot().status === 'synced');
    session.replaceLocalMarkdown('Start local');
    await waitFor(
      () =>
        session.getSnapshot().pendingCount === 0 &&
        (server.notes.get(note.id)?.latestSeq ?? 0) === 2,
    );

    const conflictUpdate = server.externalUpdateFromText(note.id, 'Start local external');
    server.setConflictOnce(note.id, conflictUpdate);
    const compacted = await session.compactNow({ maxAttempts: 3 });
    expect(compacted).toBe(true);
    const serverNote = server.notes.get(note.id);
    expect(serverNote?.snapshotSeq).toBe(3);
    expect(serverNote?.updates.length).toBe(0);
    expect(server.markdownOf(note.id)).toContain('local');
    expect(server.markdownOf(note.id)).toContain('external');
    expect(session.getSnapshot().snapshotSeq).toBe(3);
    expect(session.getSnapshot().markdown).toBe(server.markdownOf(note.id));
    await session.close();

    // Compaction-required cap: append #3 is rejected until a compact runs.
    const capServer = new FakeSharedServer();
    capServer.addWorkspace(WS, { alice: 'editor' });
    const capNote = capServer.seedNote({
      workspaceId: WS,
      title: 'Cap',
      markdown: 'Base',
      createdBy: 'alice',
      maxPendingUpdates: 2,
    });
    const capSession = makeSession({
      server: capServer,
      noteId: capNote.id,
      clientId: 'cap-client',
      compactionIdleMs: 60_000,
    });
    await capSession.start();
    await waitFor(() => capSession.getSnapshot().status === 'synced');
    capSession.replaceLocalMarkdown('Base A');
    await waitFor(() => capServer.notes.get(capNote.id)?.updates.length === 2);
    capSession.replaceLocalMarkdown('Base A B');
    await waitFor(
      () =>
        capSession.getSnapshot().pendingCount === 0 &&
        capServer.markdownOf(capNote.id) === 'Base A B',
      );
    expect(capServer.notes.get(capNote.id)?.snapshotSeq).toBeGreaterThanOrEqual(2);
    await capSession.close();
  });

  it('tracks presence payloads, throttles cursor updates, and cleans up on leave', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor', bob: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Presence',
      markdown: 'Hello world',
      createdBy: 'alice',
    });
    bus = new FakeRealtimeBus();
    let fakeNow = 1000;
    const now = () => fakeNow;
    const alice = makeSession({
      server,
      noteId: note.id,
      userId: 'alice',
      clientId: 'client-a',
      displayName: 'Alice',
      realtimeProvider: bus,
      presenceThrottleMs: 500,
      now,
    });
    const bob = makeSession({
      server,
      noteId: note.id,
      userId: 'bob',
      displayName: 'Bob',
      clientId: 'client-b',
      realtimeProvider: bus,
      presenceThrottleMs: 500,
      now,
    });
    await Promise.all([alice.start(), bob.start()]);
    await waitFor(
      () => alice.getSnapshot().status === 'synced' && bob.getSnapshot().status === 'synced',
    );
    await waitFor(() => alice.getPresenceParticipants().length === 1);

    const channel = bus.channelsFor(buildSharedNoteTopic(WS, note.id)).find(
      (candidate) => candidate.subscribed && candidate.trackCalls.length > 0,
    );
    expect(channel).toBeTruthy();
    fakeNow = 5000;
    alice.updateLocalCursor(1, 3);
    await waitFor(() => bob.getPresenceParticipants()[0]?.cursor?.anchor === 1);
    expect(bob.getPresenceParticipants()[0]?.cursor).toEqual({ anchor: 1, head: 3 });
    const tracksBefore = bus.channels
      .flatMap((candidate) => candidate.trackCalls)
      .filter((payload) => payload.userId === 'alice').length;
    alice.updateLocalCursor(2, 4);
    alice.updateLocalCursor(3, 5);
    await waitFor(() => false, 30).catch(() => undefined);
    const tracksAfter = bus.channels
      .flatMap((candidate) => candidate.trackCalls)
      .filter((payload) => payload.userId === 'alice').length;
    expect(tracksAfter).toBe(tracksBefore);
    const payload = bus.channels
      .flatMap((candidate) => candidate.trackCalls)
      .find((candidate) => candidate.userId === 'alice' && candidate.cursor);
    expect(payload?.displayName).toBe('Alice');
    expect(payload?.color).toBe(presenceColorForUser('alice'));
    expect(parsePresencePayload({ ...payload, color: 'url(javascript:alert(1))' })?.color).toBe(
      presenceColorForUser('alice'),
    );

    await alice.dispose();
    await waitFor(() => bob.getPresenceParticipants().length === 0);
    expect(bus.channelsFor(buildSharedNoteTopic(WS, note.id)).length).toBe(1);
    await bob.close();
  });

  it('enforces read-only/comment-only flags for viewers and commenters', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor', bob: 'commenter', carol: 'viewer' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Roles',
      markdown: 'Original',
      createdBy: 'alice',
    });
    const editor = makeSession({ server, noteId: note.id, userId: 'alice' });
    const commenter = makeSession({ server, noteId: note.id, userId: 'bob' });
    const viewer = makeSession({ server, noteId: note.id, userId: 'carol' });
    await Promise.all([editor.start(), commenter.start(), viewer.start()]);
    await waitFor(
      () =>
        editor.getSnapshot().status === 'synced' &&
        commenter.getSnapshot().status === 'synced' &&
        viewer.getSnapshot().status === 'synced',
    );
    expect(editor.getSnapshot().canEdit).toBe(true);
    expect(editor.getSnapshot().canComment).toBe(true);
    expect(commenter.getSnapshot().canEdit).toBe(false);
    expect(commenter.getSnapshot().canComment).toBe(true);
    expect(viewer.getSnapshot().canEdit).toBe(false);
    expect(viewer.getSnapshot().canComment).toBe(false);

    commenter.replaceLocalMarkdown('Commenter edit attempt');
    viewer.replaceLocalMarkdown('Viewer edit attempt');
    await waitFor(() => false, 30).catch(() => undefined);
    expect(commenter.getSnapshot().markdown).toBe('Original');
    expect(viewer.getSnapshot().markdown).toBe('Original');
    expect(server.markdownOf(note.id)).toBe('Original');

    await commenter.createComment({ body: 'Looks good', blockId: 'b1', quote: 'Original' });
    await waitFor(() => commenter.getComments().length === 1);
    expect(commenter.getComments()[0]?.authorName).toBe('User bob');
    await expect(
      viewer.createComment({ body: 'Nope', blockId: 'b1', quote: 'Original' }),
    ).rejects.toMatchObject({ code: 'commenter_required' });
    await commenter.resolveComment(commenter.getComments()[0].id, true);
    await waitFor(() => commenter.getComments()[0]?.resolved === true);
    await Promise.all([editor.close(), commenter.close(), viewer.close()]);
  });

  it('reconnects realtime after a channel error and catches up on missed updates', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor', bob: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Reconnect',
      markdown: 'Start',
      createdBy: 'alice',
    });
    const realtimeBus = new FakeRealtimeBus();
    bus = realtimeBus;
    const session = makeSession({
      server,
      noteId: note.id,
      clientId: 'reconnect-client',
      realtimeProvider: realtimeBus,
      retryBaseMs: 10,
    });
    await session.start();
    await waitFor(() => session.getSnapshot().status === 'synced');
    const first = realtimeBus.channelsFor(buildSharedNoteTopic(WS, note.id))[0];
    expect(first).toBeTruthy();

    const update = server.externalUpdateFromText(note.id, 'Start after channel error');
    server.externalAppend(note.id, update, 'bob-client', 'bob');
    first.fail('error');
    await waitFor(() => session.getSnapshot().status === 'reconnecting');
    await waitFor(
      () => realtimeBus.channelsFor(buildSharedNoteTopic(WS, note.id)).length >= 1,
    );
    await waitFor(
      () =>
        session.getSnapshot().status === 'synced' &&
        session.getSnapshot().markdown === 'Start after channel error',
    );
    await session.close();
  });

  it('materializes shared notes into local search and purges on access loss/sign-out', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Searchable Shared Note',
      markdown: '# Shared\n\nUnique xylophone passage.',
      createdBy: 'alice',
    });
    const session = makeSession({
      server,
      noteId: note.id,
      userId: 'alice',
      materializeDebounceMs: 5,
    });
    await session.start();
    await waitFor(() => session.getSnapshot().status === 'synced');
    await waitFor(async () => (await searchLibrary('xylophone')).items.length === 1);

    const found = await searchLibrary('xylophone');
    const hit = found.groups.notes[0];
    expect(hit.source).toBe('shared');
    expect(hit.workspaceName).toBe('Team Notes');
    expect(hit.href).toBe(`/workspaces/${WS}/notes/${note.id}`);
    expect(found.groups.passages).toHaveLength(0);

    await session.close();
    const removed = await purgeInaccessibleSharedNotes([
      { id: WS, kind: 'shared', hostActive: false },
    ]);
    expect(removed).toEqual([note.id]);
    expect(await getSharedNoteCache(note.id)).toBeNull();
    expect((await searchLibrary('xylophone')).items).toHaveLength(0);

    // Sign-out purge clears everything cached/indexed.
    await upsertSharedNoteCache({
      id: 'cached-note',
      workspaceId: WS,
      workspaceName: 'Team Notes',
      title: 'Cached Secret',
      markdown: 'Zyzzyva secret passage',
      createdAt: 1,
      updatedAt: 2,
      canEdit: true,
      canComment: true,
      role: 'editor',
      snapshotSeq: 0,
      latestSeq: 1,
      appliedSeq: 1,
    });
    expect((await searchLibrary('zyzzyva')).items).toHaveLength(1);
    await purgeAllSharedLocalData();
    expect(await getSharedNoteCache('cached-note')).toBeNull();
    expect((await searchLibrary('zyzzyva')).items).toHaveLength(0);
  });

  it('clears local cache/search when a note is deleted or access is revoked', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Will Delete',
      markdown: 'Deletion quokka passage',
      createdBy: 'alice',
    });
    const session = makeSession({
      server,
      noteId: note.id,
      userId: 'alice',
      materializeDebounceMs: 5,
    });
    await session.start();
    await waitFor(async () => (await searchLibrary('quokka')).items.length === 1);
    expect(await getSharedNoteCache(note.id)).not.toBeNull();

    server.deleteNote('alice', note.id);
    await session.syncNow();
    await waitFor(() => session.getSnapshot().deleted === true);
    expect(await getSharedNoteCache(note.id)).toBeNull();
    expect((await searchLibrary('quokka')).items).toHaveLength(0);
    await session.close();

    const note2 = server.seedNote({
      workspaceId: WS,
      title: 'Will Revoke',
      markdown: 'Revoked wallaby passage',
      createdBy: 'alice',
    });
    const session2 = makeSession({
      server,
      noteId: note2.id,
      userId: 'alice',
      materializeDebounceMs: 5,
    });
    await session2.start();
    await waitFor(async () => (await searchLibrary('wallaby')).items.length === 1);
    server.setRole(WS, 'alice', null);
    await session2.syncNow();
    await waitFor(() => session2.getSnapshot().denied === true);
    expect(await getSharedNoteCache(note2.id)).toBeNull();
    expect((await searchLibrary('wallaby')).items).toHaveLength(0);
    await session2.close();
  });

  it('is excluded from personal documents, backups, and sync push payloads', async () => {
    const server = new FakeSharedServer();
    server.addWorkspace(WS, { alice: 'editor' });
    const note = server.seedNote({
      workspaceId: WS,
      title: 'Shared Isolation',
      markdown: '# Shared\n\nSHARED_ISOLATION_SECRET',
      createdBy: 'alice',
    });
    const session = makeSession({ server, noteId: note.id, userId: 'alice' });
    await session.start();
    await waitFor(() => session.getSnapshot().status === 'synced');
    await waitFor(async () => (await getSharedNoteCache(note.id)) !== null);
    await session.close();

    const backup = await buildBackupData(DEFAULT_APP_SETTINGS, DEFAULT_LIBRARY_PREFS);
    expect(JSON.stringify(backup)).not.toContain('SHARED_ISOLATION_SECRET');
    expect(JSON.stringify(backup)).not.toContain('Shared Isolation');

    const repository = new IndexedDbSyncRepository();
    await repository.markAllSyncableDirty();
    const dirty = await repository.getDirtySyncedDocuments();
    expect(JSON.stringify(dirty)).not.toContain('SHARED_ISOLATION_SECRET');
    expect(dirty).toHaveLength(0);

    // The Yjs IndexedDB database name is derived deterministically from scope.
    expect(sharedYjsDbName(WS, note.id)).toContain(note.id);
  });
});

describe('shared note static export', () => {
  it('exports only selected shared notes as isolated read-only Markdown pages', () => {
    const personal = makeDocument();
    const sharedSelected = {
      id: 'shared-a',
      workspaceId: WS,
      workspaceName: 'Team Notes',
      title: 'Team Guide',
      markdown:
        '# Team Guide\n\nShared body content\n\n[[Private Target]] and [private](/note/personal-1)\n\n#inline-tag',
      updatedAt: 10,
    };
    const sharedUnselected = {
      id: 'shared-b',
      workspaceId: WS,
      workspaceName: 'Team Notes',
      title: 'Unselected Shared',
      markdown: 'UNSELECTEDSHAREDSECRET',
      updatedAt: 11,
    };
    const site = buildStaticSite({
      selectedDocumentIds: [],
      selectedSharedNoteIds: ['shared-a'],
      documents: [personal],
      sharedNotes: [sharedSelected, sharedUnselected],
    });

    expect(site.files.has('shared/team-guide.html')).toBe(true);
    expect([...site.files.keys()].some((path) => path.startsWith('pages/'))).toBe(false);
    const html = new TextDecoder().decode(site.files.get('shared/team-guide.html'));
    expect(html).toContain('Shared note');
    expect(html).toContain('Team Notes');
    expect(html).toContain('Shared body content');
    expect(html).not.toContain('PRIVATE_SECRET_BODY');
    expect(html).not.toContain('personal-1.html');
    expect(html).not.toContain('js-not-resolved');
    expect(site.manifest.pages.find((page) => page.kind === 'shared')?.workspaceName).toBe(
      'Team Notes',
    );
    expect(site.stats.sharedNoteCount).toBe(1);
    expect(site.stats.noteCount).toBe(0);

    const allText = [...site.files.values()]
      .map((bytes) => new TextDecoder().decode(bytes))
      .join('\n');
    expect(allText).toContain('Shared body content');
    expect(allText).not.toContain('UNSELECTEDSHAREDSECRET');
    expect(allText).not.toContain('PRIVATESECRETBODY');
  });

  it('allows a selection containing only shared notes', () => {
    const site = buildStaticSite({
      selectedDocumentIds: [],
      selectedSharedNoteIds: ['only-shared'],
      sharedNotes: [
        {
          id: 'only-shared',
          workspaceId: WS,
          workspaceName: 'Team Notes',
          title: 'Only Shared',
          markdown: 'Only shared body',
          updatedAt: 1,
        },
      ],
      documents: [],
    });
    expect(site.files.has('shared/only-shared.html')).toBe(true);
    expect(site.manifest.pages.some((page) => page.kind === 'shared')).toBe(true);
    expect(site.warnings).toHaveLength(0);
  });
});
