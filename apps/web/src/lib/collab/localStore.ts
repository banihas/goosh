import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { PendingSharedUpdate, SharedNoteCache } from './types';

export const SHARED_COLLAB_DB_NAME = 'goosh-shared-coediting';
const SHARED_COLLAB_DB_VERSION = 1;

interface SharedCollabDbSchema extends DBSchema {
  notes: {
    key: string;
    value: SharedNoteCache;
  };
  pending: {
    key: number;
    value: PendingSharedUpdate;
    indexes: { byNote: string };
  };
}

let dbPromise: Promise<IDBPDatabase<SharedCollabDbSchema>> | null = null;

function openSharedCollabDb(): Promise<IDBPDatabase<SharedCollabDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<SharedCollabDbSchema>(
      SHARED_COLLAB_DB_NAME,
      SHARED_COLLAB_DB_VERSION,
      {
        upgrade(db) {
          if (!db.objectStoreNames.contains('notes')) {
            db.createObjectStore('notes', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('pending')) {
            const store = db.createObjectStore('pending', {
              keyPath: 'id',
              autoIncrement: true,
            });
            store.createIndex('byNote', 'noteId');
          }
        },
      },
    );
  }
  return dbPromise;
}

export async function closeSharedCollabDb(): Promise<void> {
  if (!dbPromise) return;
  try {
    const db = await dbPromise;
    db.close();
  } catch {
    // best effort
  }
  dbPromise = null;
}

export async function deleteSharedCollabDbForTests(): Promise<void> {
  await closeSharedCollabDb();
  await deleteDB(SHARED_COLLAB_DB_NAME);
}

export async function putSharedNoteCache(cache: SharedNoteCache): Promise<void> {
  const db = await openSharedCollabDb();
  await db.put('notes', cache);
}

export async function getSharedNoteCache(
  noteId: string,
): Promise<SharedNoteCache | null> {
  const db = await openSharedCollabDb();
  return (await db.get('notes', noteId)) ?? null;
}

export async function listSharedNoteCaches(): Promise<SharedNoteCache[]> {
  const db = await openSharedCollabDb();
  const rows = await db.getAll('notes');
  return rows.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

export async function deleteSharedNoteCache(noteId: string): Promise<void> {
  const db = await openSharedCollabDb();
  await db.delete('notes', noteId);
}

export async function addPendingSharedUpdate(
  input: Omit<PendingSharedUpdate, 'id' | 'attempts'> & { attempts?: number },
): Promise<PendingSharedUpdate> {
  const db = await openSharedCollabDb();
  const record: Omit<PendingSharedUpdate, 'id'> = {
    noteId: input.noteId,
    workspaceId: input.workspaceId,
    clientId: input.clientId,
    update: input.update,
    createdAt: input.createdAt,
    attempts: input.attempts ?? 0,
  };
  const id = await db.add('pending', record as PendingSharedUpdate);
  return { ...record, id: Number(id) };
}

export async function listPendingSharedUpdates(
  noteId: string,
): Promise<PendingSharedUpdate[]> {
  const db = await openSharedCollabDb();
  const rows = await db.getAllFromIndex('pending', 'byNote', noteId);
  return rows.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
}

export async function listAllPendingSharedUpdates(): Promise<PendingSharedUpdate[]> {
  const db = await openSharedCollabDb();
  return db.getAll('pending');
}

export async function updatePendingSharedUpdate(
  item: PendingSharedUpdate,
): Promise<void> {
  if (item.id === undefined) return;
  const db = await openSharedCollabDb();
  await db.put('pending', item);
}

export async function deletePendingSharedUpdate(id: number | undefined): Promise<void> {
  if (id === undefined) return;
  const db = await openSharedCollabDb();
  await db.delete('pending', id);
}

export async function clearPendingSharedUpdates(noteId: string): Promise<void> {
  const db = await openSharedCollabDb();
  const tx = db.transaction('pending', 'readwrite');
  const index = tx.store.index('byNote');
  const keys = await index.getAllKeys(noteId);
  for (const key of keys) await tx.store.delete(key);
  await tx.done;
}

export async function clearAllPendingSharedUpdates(): Promise<void> {
  const db = await openSharedCollabDb();
  await db.clear('pending');
}
