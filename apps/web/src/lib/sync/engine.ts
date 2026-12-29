import type { AppSettings } from '../../types';
import {
  MAX_SYNC_SOURCE_BYTES,
  loadLocalDocumentSource,
  sourceContentTypeFor,
} from '../bookSource';
import type { SyncAuthGateway, SyncGateway } from './gateway';
import { inviteRequiredMessage } from './entitlement';
import {
  SyncAccountMismatchException,
  SyncEntitlementException,
  SyncInviteRequiredException,
  emptySyncResult,
  type RemoteBook,
  type RemoteHighlight,
  type RemoteReadingPosition,
  type SyncResult,
} from './models';
import {
  remoteBookHash,
  remoteSettingsForPush,
  type SyncRepository,
} from './repository';

export interface SyncEntitlementGate {
  hosted: boolean;
  syncEnabled: boolean;
  status?: string;
  inviteRequired?: boolean;
}

export interface SyncEngineDeps {
  auth: SyncAuthGateway;
  gateway: SyncGateway;
  repository: SyncRepository;
  now?: () => number;
  entitlement?: () => Promise<SyncEntitlementGate | null>;
  /** Called after pull when remote documents changed so derived indexes can refresh. */
  onRemoteDocumentsApplied?: (documentIds: string[]) => void | Promise<void>;
  /** Called after a successful sync/reconcile (e.g. hosted publish auto-rebuild). */
  onSyncComplete?: (result: SyncResult) => void | Promise<void>;
}

function dataUrlBytes(dataUrl: string): ArrayBuffer | null {
  const match = /^data:[^;]*;base64,(.*)$/i.exec(dataUrl);
  if (!match) return null;
  try {
    const binary =
      typeof atob === 'function'
        ? atob(match[1])
        : Buffer.from(match[1], 'base64').toString('binary');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  } catch {
    return null;
  }
}

function bytesToDataUrl(bytes: ArrayBuffer, mime = 'image/jpeg'): string {
  const view = new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  const base64 =
    typeof btoa === 'function' ? btoa(binary) : Buffer.from(view).toString('base64');
  return `data:${mime};base64,${base64}`;
}

export class SyncEngine {
  private deps: SyncEngineDeps;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(deps: SyncEngineDeps) {
    this.deps = deps;
  }

  enqueue(): Promise<SyncResult> {
    const run = this.tail.then(
      () => this.syncOnce(),
      () => this.syncOnce(),
    );
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async syncOnce(): Promise<SyncResult> {
    const { auth, gateway, repository } = this.deps;
    const now = this.deps.now ? this.deps.now() : Date.now();
    const user = await auth.currentUser();
    if (!user) return emptySyncResult('notSignedIn');
    const state = await repository.getSyncState();
    if (state.userId !== null && state.userId !== user.id) {
      const linked = state.boundEmail || user.email;
      throw new SyncAccountMismatchException(
        `Goosh is linked to ${linked}. Remove local app data to use another account.`,
      );
    }
    if (this.deps.entitlement) {
      const gate = await this.deps.entitlement();
      if (gate && !gate.syncEnabled) {
        if (gate.inviteRequired || !gate.hosted) {
          throw new SyncInviteRequiredException(inviteRequiredMessage());
        }
        throw new SyncEntitlementException(
          gate.status === 'past_due'
            ? 'Your Goosh Sync grace period has ended. Renew in Settings → Account & Billing to resume sync. Your local library is unchanged.'
            : 'Goosh Sync is not active for this account. Your local library is unchanged; see Settings → Account & Billing to upgrade.',
        );
      }
    }
    if (state.userId === null) {
      // First account on this device: push any library/progress/annotations
      // created before sync was configured, then bind the account.
      await repository.markAllSyncableDirty();
      await repository.bindSyncUser(user.id, user.email);
    }

    const result = emptySyncResult('synced', now);
    const hasKnowledge =
      typeof gateway.ensureWorkspace === 'function' &&
      typeof gateway.pushSyncedDocuments === 'function' &&
      typeof gateway.pullSyncedDocuments === 'function' &&
      typeof gateway.pushSyncedAnnotations === 'function' &&
      typeof gateway.pullSyncedAnnotations === 'function' &&
      typeof gateway.pushSyncedLinks === 'function' &&
      typeof gateway.pullSyncedLinks === 'function' &&
      typeof gateway.pushSyncedCollections === 'function' &&
      typeof gateway.pullSyncedCollections === 'function' &&
      typeof gateway.pushSyncedCollectionDocuments === 'function' &&
      typeof gateway.pullSyncedCollectionDocuments === 'function';

    let workspaceId: string | null = null;
    if (hasKnowledge) {
      const previousWorkspaceId = await repository.getWorkspaceId();
      workspaceId = await gateway.ensureWorkspace!();
      result.workspaceId = workspaceId;
      if (previousWorkspaceId !== workspaceId) {
        await repository.setWorkspaceId(workspaceId);
        if (previousWorkspaceId === null) {
          await repository.markAllSyncableDirty();
        }
      }
    }

    const dirtyBooks = await repository.getDirtyBooks();
    const dirtySyncedDocuments = hasKnowledge
      ? await repository.getDirtySyncedDocuments()
      : [];
    const dirtySyncedAnnotations = hasKnowledge
      ? await repository.getDirtySyncedAnnotations()
      : [];
    const dirtySyncedLinks = hasKnowledge
      ? await repository.getDirtySyncedLinks()
      : [];
    const dirtyCollections = hasKnowledge
      ? await repository.getDirtySyncedCollections()
      : null;
    const localIndexMeta =
      hasKnowledge &&
      typeof gateway.pushSyncedIndexMeta === 'function' &&
      workspaceId
        ? await repository.getLocalIndexMeta(workspaceId)
        : null;

    // 1. Covers for dirty, live documents.
    for (const book of dirtyBooks) {
      if ((book.deletedAt ?? null) !== null) continue;
      if (!book.coverDataUrl) continue;
      const bytes = dataUrlBytes(book.coverDataUrl);
      if (bytes && bytes.byteLength > 0) {
        await gateway.uploadCover(remoteBookHash(book), bytes);
      }
    }

    // 1b. Source files for live, non-Markdown documents. Covers existing
    // metadata-only rows from before source sync as well as new local imports.
    const sourceCandidates = await repository.getSourceUploadCandidates();
    const uploadedSourceHashes = new Set(await repository.getUploadedSourceHashes());
    for (const book of sourceCandidates) {
      const hash = remoteBookHash(book);
      if (uploadedSourceHashes.has(hash) && book.dirty !== true) continue;
      if (book.sizeBytes > MAX_SYNC_SOURCE_BYTES) {
        result.sourceWarnings.push(
          `“${book.title}” is larger than the 50 MB cloud-sync limit and its source file was not uploaded.`,
        );
        continue;
      }
      const bytes = await loadLocalDocumentSource(book);
      if (!bytes || bytes.byteLength === 0) continue;
      if (bytes.byteLength > MAX_SYNC_SOURCE_BYTES) {
        result.sourceWarnings.push(
          `“${book.title}” is larger than the 50 MB cloud-sync limit and its source file was not uploaded.`,
        );
        continue;
      }
      await gateway.uploadSource(hash, bytes, sourceContentTypeFor(book));
      await repository.markSourceUploaded(hash);
      uploadedSourceHashes.add(hash);
      result.pushedSources++;
    }

    // 2. Push each group; dirty flags clear only after every successful push.
    const dirtyPositions = await repository.getDirtyReadingPositions();
    const dirtyHighlights = await repository.getDirtyHighlights();
    const settingsDirty = await repository.isSettingsDirty();

    if (dirtyBooks.length > 0) {
      const rows: RemoteBook[] = dirtyBooks.map((book) => ({
        bookHash: remoteBookHash(book),
        title: book.title,
        author: book.author,
        format: book.format,
        pageCount: book.pageCount,
        sourceFileName: book.fileName,
        addedAt: book.createdAt,
        lastOpenedAt: book.lastOpenedAt,
        deletedAt: book.deletedAt ?? null,
      }));
      await gateway.pushBooks(rows);
      result.pushedBooks = rows.length;
    }

    const positionRows: RemoteReadingPosition[] = dirtyPositions.map(
      ({ position, book }) => ({
        bookHash: remoteBookHash(book),
        chapterId: position.chapterId,
        paragraphId: position.paragraphId,
        charOffset: position.charOffset ?? 0,
        percent: Math.min(1, Math.max(0, position.percent / 100)),
        finished: position.finished === true,
      }),
    );
    if (positionRows.length > 0) {
      await gateway.pushReadingPositions(positionRows);
      result.pushedReadingPositions = positionRows.length;
    }

    const highlightRows: RemoteHighlight[] = dirtyHighlights.map(
      ({ highlight, book }) => ({
        id: highlight.id,
        bookHash: remoteBookHash(book),
        chapterId: highlight.chapterId,
        paragraphId: highlight.paragraphId,
        startOffset: highlight.start,
        endOffset: highlight.end,
        color: highlight.color,
        createdAt: highlight.createdAt,
        deletedAt: highlight.deletedAt ?? null,
      }),
    );
    if (highlightRows.length > 0) {
      await gateway.pushHighlights(highlightRows);
      result.pushedHighlights = highlightRows.length;
    }

    let pushedSettings = false;
    if (settingsDirty) {
      const settings: AppSettings = await repository.getSettingsForPush();
      const push = remoteSettingsForPush(settings);
      await gateway.pushSettings({
        readerJson: push.readerJson,
        ttsJson: push.ttsJson,
      });
      pushedSettings = true;
      result.pushedSettings = 1;
    }

    if (hasKnowledge) {
      if (dirtySyncedDocuments.length > 0) {
        await gateway.pushSyncedDocuments!(dirtySyncedDocuments);
        result.pushedDocuments = dirtySyncedDocuments.length;
      }
      if (dirtySyncedAnnotations.length > 0) {
        await gateway.pushSyncedAnnotations!(dirtySyncedAnnotations);
        result.pushedAnnotations = dirtySyncedAnnotations.length;
      }
      if (dirtySyncedLinks.length > 0) {
        await gateway.pushSyncedLinks!(dirtySyncedLinks);
        result.pushedLinks = dirtySyncedLinks.length;
      }
      if (dirtyCollections && dirtyCollections.collections.length > 0) {
        await gateway.pushSyncedCollections!(dirtyCollections.collections);
        result.pushedCollections = dirtyCollections.collections.length;
      }
      if (
        dirtyCollections &&
        dirtyCollections.collectionDocuments.length > 0
      ) {
        await gateway.pushSyncedCollectionDocuments!(
          dirtyCollections.collectionDocuments,
        );
        result.pushedCollectionDocuments =
          dirtyCollections.collectionDocuments.length;
      }
      if (localIndexMeta && typeof gateway.pushSyncedIndexMeta === 'function') {
        await gateway.pushSyncedIndexMeta(localIndexMeta);
      }
    }

    for (const book of dirtyBooks) {
      if ((book.deletedAt ?? null) !== null) {
        const hash = remoteBookHash(book);
        await gateway.deleteRemoteBookContent(hash);
        await gateway.deleteSource(hash);
        try {
          await gateway.deleteCover(hash);
        } catch {
          // Cover deletion is best effort.
        }
        await repository.unmarkSourceUploaded(hash);
      }
    }
    if (dirtyBooks.length > 0) {
      await repository.clearBooksDirty(dirtyBooks.map((book) => book.id));
    }
    if (dirtyPositions.length > 0) {
      await repository.clearReadingPositionsDirty(
        dirtyPositions.map(({ position }) => position.id),
      );
    }
    if (dirtyHighlights.length > 0) {
      await repository.clearHighlightsDirty(
        dirtyHighlights.map(({ highlight }) => highlight.id),
      );
    }
    if (pushedSettings) await repository.clearSettingsDirty();
    if (hasKnowledge) {
      if (dirtySyncedAnnotations.length > 0) {
        await repository.commitSyncedAnnotations(dirtySyncedAnnotations);
      }
      if (dirtySyncedLinks.length > 0) {
        await repository.commitSyncedLinks(dirtySyncedLinks);
      }
      if (dirtyCollections) {
        await repository.commitSyncedCollections(
          dirtyCollections.collections,
          dirtyCollections.collectionDocuments,
        );
      }
    }

    // 3. Pull remote changes. Local-dirty rows always win and are counted.
    const derivedDocumentIds = new Set<string>();
    const remoteBooks = await gateway.pullBooks();
    const tombstoned = new Set<string>();
    for (const remote of remoteBooks) {
      const applied = await repository.applyRemoteBook(remote);
      if (applied === 'skippedDirty') {
        result.conflicts++;
        continue;
      }
      if (remote.deletedAt !== null || applied === 'tombstoned') {
        tombstoned.add(remote.bookHash);
        await repository.unmarkSourceUploaded(remote.bookHash);
        continue;
      }
      if (applied === 'applied') {
        result.pulledBooks++;
        const local = await repository.findBookByHash(remote.bookHash);
        if (local) derivedDocumentIds.add(local.id);
        if (await repository.isMetadataOnlyBook(remote.bookHash)) {
          try {
            const bytes = await gateway.downloadCover(remote.bookHash);
            if (bytes && bytes.byteLength > 0) {
              await repository.applyRemoteCover(
                remote.bookHash,
                bytesToDataUrl(bytes, 'image/jpeg'),
              );
              result.downloadedCovers++;
            }
          } catch {
            // Cover download failure does not fail the whole sync.
          }
        }
      }
    }

    if (hasKnowledge) {
      const remoteSyncedDocuments = await gateway.pullSyncedDocuments!();
      for (const remote of remoteSyncedDocuments) {
        const applied = await repository.applyRemoteSyncedDocument(remote);
        if (applied === 'skippedDirty') {
          result.conflicts++;
          continue;
        }
        if (applied === 'tombstoned') {
          tombstoned.add(remote.documentHash);
          await repository.unmarkSourceUploaded(remote.documentHash);
          continue;
        }
        if (applied === 'applied') {
          result.pulledDocuments++;
          const local = await repository.findBookByHash(remote.documentHash);
          if (local) derivedDocumentIds.add(local.id);
        }
      }

      const remoteAnnotations = await gateway.pullSyncedAnnotations!();
      for (const remote of remoteAnnotations) {
        if (tombstoned.has(remote.documentHash)) continue;
        const applied = await repository.applyRemoteSyncedAnnotation(remote);
        if (applied) result.pulledAnnotations++;
      }

      const remoteLinks = await gateway.pullSyncedLinks!();
      for (const remote of remoteLinks) {
        const applied = await repository.applyRemoteSyncedLink(remote);
        if (applied) result.pulledLinks++;
      }

      const remoteCollections = await gateway.pullSyncedCollections!();
      for (const remote of remoteCollections) {
        const applied = await repository.applyRemoteSyncedCollection(remote);
        if (applied) result.pulledCollections++;
      }

      const remoteCollectionDocuments =
        await gateway.pullSyncedCollectionDocuments!();
      for (const remote of remoteCollectionDocuments) {
        const applied = await repository.applyRemoteSyncedCollectionDocument(remote);
        if (applied) result.pulledCollectionDocuments++;
      }

      if (typeof gateway.pullSyncedIndexMeta === 'function') {
        const remoteIndexMeta = await gateway.pullSyncedIndexMeta();
        if (remoteIndexMeta) {
          await repository.applyRemoteSyncedIndexMeta(remoteIndexMeta);
          result.remoteIndexMeta = remoteIndexMeta;
        }
      }
    }

    const remotePositions = await gateway.pullReadingPositions();
    for (const remote of remotePositions) {
      if (tombstoned.has(remote.bookHash)) continue;
      if (await repository.isReadingPositionDirty(remote.bookHash)) {
        result.conflicts++;
        continue;
      }
      const applied = await repository.applyRemoteReadingPosition(remote);
      if (applied) {
        result.pulledReadingPositions++;
        const local = await repository.findBookByHash(remote.bookHash);
        if (local) derivedDocumentIds.add(local.id);
      }
    }

    const remoteHighlights = await gateway.pullHighlights();
    for (const remote of remoteHighlights) {
      if (tombstoned.has(remote.bookHash)) continue;
      if (await repository.isHighlightDirty(remote.id)) {
        result.conflicts++;
        continue;
      }
      const applied = await repository.applyRemoteHighlight(remote);
      if (applied) result.pulledHighlights++;
    }

    const remoteSettings = await gateway.pullSettings();
    if (remoteSettings) {
      if (await repository.isSettingsDirty()) {
        result.conflicts++;
      } else {
        await repository.applyRemoteSettings(remoteSettings);
      }
    }

    if (derivedDocumentIds.size > 0) {
      result.pulledDocumentIds = [...derivedDocumentIds];
      if (this.deps.onRemoteDocumentsApplied) {
        await this.deps.onRemoteDocumentsApplied(result.pulledDocumentIds);
      }
    }

    await repository.setLastSyncedAt(now);
    result.lastSyncedAt = now;
    if (this.deps.onSyncComplete) {
      try {
        await this.deps.onSyncComplete(result);
      } catch {
        // Post-sync observers (e.g. hosted publishing refreshes) are
        // non-blocking; a failure must never fail or retry the sync itself.
      }
    }
    return result;
  }
}
