import { IndexeddbPersistence } from 'y-indexeddb';
import type * as Y from 'yjs';

export function sharedYjsDbName(workspaceId: string, noteId: string): string {
  return `goosh-shared-yjs-${workspaceId}-${noteId}`;
}

/**
 * Local Yjs document persistence for one shared note. Offline edits survive
 * reloads; destroying the handle flushes and closes without deleting data.
 */
export class SharedDocPersistence {
  private instance: IndexeddbPersistence | null = null;

  async bind(workspaceId: string, noteId: string, doc: Y.Doc): Promise<void> {
    if (this.instance) return;
    const persistence = new IndexeddbPersistence(
      sharedYjsDbName(workspaceId, noteId),
      doc,
    );
    this.instance = persistence;
    await persistence.whenSynced;
  }

  async destroy(): Promise<void> {
    const instance = this.instance;
    this.instance = null;
    if (!instance) return;
    try {
      await instance.destroy();
    } catch {
      // Closing persistence is best effort; the stored state remains.
    }
  }

  /** Remove the IndexedDB database for this note. */
  async clear(workspaceId: string, noteId: string): Promise<void> {
    const instance = this.instance;
    this.instance = null;
    if (instance) {
      try {
        await instance.clearData();
      } catch {
        // fall through to database deletion
      }
      try {
        await instance.destroy();
      } catch {
        // ignore
      }
    }
    await deleteSharedYjsDatabase(workspaceId, noteId);
  }
}

export async function deleteSharedYjsDatabase(
  workspaceId: string,
  noteId: string,
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const name = sharedYjsDbName(workspaceId, noteId);
  const { promise, resolve } = Promise.withResolvers<void>();
  try {
    const request = indexedDB.deleteDatabase(name);
    const done = () => resolve();
    request.onsuccess = done;
    request.onerror = done;
    request.onblocked = done;
  } catch {
    resolve();
  }
  await promise;
}
