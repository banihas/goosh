// Materialize a shared note's current Markdown for building a room snapshot.
// Uses the shared-notes gateway state (compacted snapshot + pending updates)
// and replays it into a scratch Y.Doc; falls back to the compacted Markdown.
// Hosts can only do this for notes in workspaces they can access; the RPC
// enforces membership.

import * as Y from 'yjs';
import { getSharedNotesGateway } from '../collab/rpc';
import type { SharedNoteState } from '../collab/types';
import {
  buildRoomSnapshotFromSharedNote,
  RoomSnapshotError,
} from './snapshot';
import type { RoomSnapshot } from './types';

export function materializeSharedNoteMarkdown(state: SharedNoteState): string {
  if (state.snapshot || state.updates.length > 0) {
    try {
      const doc = new Y.Doc();
      if (state.snapshot) Y.applyUpdate(doc, state.snapshot);
      for (const update of [...state.updates].sort((a, b) => a.seq - b.seq)) {
        Y.applyUpdate(doc, update.data);
      }
      const text = doc.getText('markdown').toString();
      doc.destroy();
      if (text.trim()) return text;
    } catch {
      // Fall through to the compacted markdown.
    }
  }
  return state.markdown ?? '';
}

export async function loadRoomSnapshotForSharedNote(note: {
  id: string;
  title: string;
}): Promise<RoomSnapshot> {
  const state = await getSharedNotesGateway().getSharedNoteState(note.id);
  if (!state) {
    throw new RoomSnapshotError(
      'That shared note is no longer available.',
      'empty',
    );
  }
  const markdown = materializeSharedNoteMarkdown(state);
  return buildRoomSnapshotFromSharedNote({
    title: state.title || note.title,
    markdown,
  });
}
