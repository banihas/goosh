import type { AppSettings } from '../../types';
import type { SyncAuthGateway, SyncGateway } from './gateway';
import {
  SyncAccountMismatchException,
  SyncEntitlementException,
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
}

export interface SyncEngineDeps {
  auth: SyncAuthGateway;
  gateway: SyncGateway;
  repository: SyncRepository;
  now?: () => number;
  entitlement?: () => Promise<SyncEntitlementGate | null>;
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
      if (gate && gate.hosted && !gate.syncEnabled) {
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

    const dirtyBooks = await repository.getDirtyBooks();
    // 1. Covers for dirty, live documents.
    for (const book of dirtyBooks) {
      if ((book.deletedAt ?? null) !== null) continue;
      if (!book.coverDataUrl) continue;
      const bytes = dataUrlBytes(book.coverDataUrl);
      if (bytes && bytes.byteLength > 0) {
        await gateway.uploadCover(remoteBookHash(book), bytes);
      }
    }

    // 2. Push each group; dirty flags clear only after a successful push.
    if (dirtyBooks.length > 0) {
      const rows: RemoteBook[] = dirtyBooks.map((book) => ({
        bookHash: remoteBookHash(book),
        title: book.title,
        author: book.author,
        pageCount: book.pageCount,
        sourceFileName: book.fileName,
        addedAt: book.createdAt,
        lastOpenedAt: book.lastOpenedAt,
        deletedAt: book.deletedAt ?? null,
      }));
      await gateway.pushBooks(rows);
      for (const book of dirtyBooks) {
        if ((book.deletedAt ?? null) !== null) {
          const hash = remoteBookHash(book);
          await gateway.deleteRemoteBookContent(hash);
          try {
            await gateway.deleteCover(hash);
          } catch {
            // Cover deletion is best effort.
          }
        }
      }
      await repository.clearBooksDirty(dirtyBooks.map((book) => book.id));
      result.pushedBooks = rows.length;
    }

    const dirtyPositions = await repository.getDirtyReadingPositions();
    if (dirtyPositions.length > 0) {
      const rows: RemoteReadingPosition[] = dirtyPositions.map(
        ({ position, book }) => ({
          bookHash: remoteBookHash(book),
          chapterId: position.chapterId,
          paragraphId: position.paragraphId,
          charOffset: position.charOffset ?? 0,
          percent: Math.min(1, Math.max(0, position.percent / 100)),
          finished: position.finished === true,
        }),
      );
      await gateway.pushReadingPositions(rows);
      await repository.clearReadingPositionsDirty(
        dirtyPositions.map(({ position }) => position.id),
      );
      result.pushedReadingPositions = rows.length;
    }

    const dirtyHighlights = await repository.getDirtyHighlights();
    if (dirtyHighlights.length > 0) {
      const rows: RemoteHighlight[] = dirtyHighlights.map(({ highlight, book }) => ({
        id: highlight.id,
        bookHash: remoteBookHash(book),
        chapterId: highlight.chapterId,
        paragraphId: highlight.paragraphId,
        startOffset: highlight.start,
        endOffset: highlight.end,
        color: highlight.color,
        createdAt: highlight.createdAt,
        deletedAt: highlight.deletedAt ?? null,
      }));
      await gateway.pushHighlights(rows);
      await repository.clearHighlightsDirty(
        dirtyHighlights.map(({ highlight }) => highlight.id),
      );
      result.pushedHighlights = rows.length;
    }

    if (await repository.isSettingsDirty()) {
      const settings: AppSettings = await repository.getSettingsForPush();
      const push = remoteSettingsForPush(settings);
      await gateway.pushSettings({
        readerJson: push.readerJson,
        ttsJson: push.ttsJson,
      });
      await repository.clearSettingsDirty();
      result.pushedSettings = 1;
    }

    // 3. Pull remote changes. Local-dirty rows always win and are counted.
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
        continue;
      }
      if (applied === 'applied') {
        result.pulledBooks++;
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

    const remotePositions = await gateway.pullReadingPositions();
    for (const remote of remotePositions) {
      if (tombstoned.has(remote.bookHash)) continue;
      if (await repository.isReadingPositionDirty(remote.bookHash)) {
        result.conflicts++;
        continue;
      }
      const applied = await repository.applyRemoteReadingPosition(remote);
      if (applied) result.pulledReadingPositions++;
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

    await repository.setLastSyncedAt(now);
    result.lastSyncedAt = now;
    return result;
  }
}
