import {
  webClearSharedNotes,
  webIndexSharedNote,
  webRemoveSharedNote,
} from '../search/webIndex';
import {
  clearAllPendingSharedUpdates,
  clearPendingSharedUpdates,
  deleteSharedNoteCache,
  getSharedNoteCache,
  listAllPendingSharedUpdates,
  listSharedNoteCaches,
  putSharedNoteCache,
} from './localStore';
import { deleteSharedYjsDatabase } from './persistence';
import type { SharedNoteCache, SharedNoteSummary } from './types';

export function sharedNoteCacheFromSummary(
  summary: SharedNoteSummary,
  workspaceName: string,
  markdown = '',
): SharedNoteCache {
  return {
    id: summary.id,
    workspaceId: summary.workspaceId,
    workspaceName,
    title: summary.title,
    markdown,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    canEdit: summary.canEdit,
    canComment: summary.canComment,
    role: summary.role,
    snapshotSeq: 0,
    latestSeq: 0,
    appliedSeq: 0,
  };
}

/** Persist the materialized cache and update the local lexical search index. */
export async function upsertSharedNoteCache(entry: SharedNoteCache): Promise<void> {
  await putSharedNoteCache(entry);
  await webIndexSharedNote({
    id: entry.id,
    workspaceId: entry.workspaceId,
    workspaceName: entry.workspaceName,
    title: entry.title,
    markdown: entry.markdown,
    updatedAt: entry.updatedAt,
  });
}

/** Keep the materialized cache/search title in step with a list rename. */
export async function renameSharedNoteLocalCache(
  noteId: string,
  title: string,
  updatedAt: number,
): Promise<void> {
  const cached = await getSharedNoteCache(noteId);
  if (!cached) return;
  await upsertSharedNoteCache({ ...cached, title, updatedAt });
}

export async function removeSharedNoteLocalData(
  noteId: string,
  workspaceId: string,
  options: { deleteYjs?: boolean } = {},
): Promise<void> {
  await deleteSharedNoteCache(noteId);
  await clearPendingSharedUpdates(noteId);
  if (options.deleteYjs !== false) {
    await deleteSharedYjsDatabase(workspaceId, noteId);
  }
  await webRemoveSharedNote(noteId);
}

/** Drop cached shared notes for one workspace (e.g. access lost). */
export async function purgeSharedNotesForWorkspace(
  workspaceId: string,
): Promise<string[]> {
  const cached = await listSharedNoteCaches();
  const removed: string[] = [];
  for (const note of cached) {
    if (note.workspaceId !== workspaceId) continue;
    await removeSharedNoteLocalData(note.id, note.workspaceId);
    removed.push(note.id);
  }
  return removed;
}

export interface SharedWorkspaceAccess {
  id: string;
  kind: 'personal' | 'shared' | string;
  hostActive: boolean;
}

/**
 * Drop cached shared notes (and their search entries/pending edits) whose
 * workspace is no longer shared+active in the caller's workspace list.
 */
export async function purgeInaccessibleSharedNotes(
  workspaces: SharedWorkspaceAccess[],
): Promise<string[]> {
  const accessible = new Set(
    workspaces
      .filter((workspace) => workspace.kind === 'shared' && workspace.hostActive)
      .map((workspace) => workspace.id),
  );
  const cached = await listSharedNoteCaches();
  const removed: string[] = [];
  for (const note of cached) {
    if (accessible.has(note.workspaceId)) continue;
    await removeSharedNoteLocalData(note.id, note.workspaceId);
    removed.push(note.id);
  }
  const pending = await listAllPendingSharedUpdates();
  const orphanWorkspaces = new Set<string>();
  for (const item of pending) {
    if (accessible.has(item.workspaceId)) continue;
    if (!removed.includes(item.noteId)) orphanWorkspaces.add(`${item.workspaceId}\u0000${item.noteId}`);
    await clearPendingSharedUpdates(item.noteId);
  }
  for (const key of orphanWorkspaces) {
    const [workspaceId, noteId] = key.split('\u0000');
    if (workspaceId && noteId) {
      await deleteSharedYjsDatabase(workspaceId, noteId);
      await webRemoveSharedNote(noteId);
    }
  }
  return removed;
}

/** Sign-out / account switch: clear every locally cached shared note. */
export async function purgeAllSharedLocalData(): Promise<void> {
  const cached = await listSharedNoteCaches();
  const seen = new Set<string>();
  for (const note of cached) {
    seen.add(note.id);
    await removeSharedNoteLocalData(note.id, note.workspaceId);
  }
  const pending = await listAllPendingSharedUpdates();
  for (const item of pending) {
    if (seen.has(item.noteId)) continue;
    await deleteSharedYjsDatabase(item.workspaceId, item.noteId);
    await webRemoveSharedNote(item.noteId);
  }
  await clearAllPendingSharedUpdates();
  await webClearSharedNotes();
}
