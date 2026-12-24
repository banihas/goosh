import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import type { Link as LinkRecord } from '../types';
import { useAppStore } from '../state/store';
import {
  getBacklinks,
  getKnowledgeRevision,
  subscribeKnowledge,
} from '../lib/knowledge';

export function LinkedNotesPanel({
  documentId,
  chapterId,
  paragraphId,
}: {
  documentId: string;
  chapterId?: string | null;
  paragraphId?: string | null;
}) {
  const documents = useAppStore((state) => state.documents);
  const revision = useSyncExternalStore(
    subscribeKnowledge,
    getKnowledgeRevision,
    getKnowledgeRevision,
  );
  const [links, setLinks] = useState<LinkRecord[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getBacklinks(documentId).then((backlinks) => {
      if (!cancelled) setLinks(backlinks);
    });
    return () => {
      cancelled = true;
    };
  }, [documentId, revision]);

  const documentsById = useMemo(
    () => new Map(documents.map((document) => [document.id, document])),
    [documents],
  );

  const ordered = useMemo(() => {
    if (!links) return [];
    const contextRank = (link: LinkRecord): number => {
      if (link.kind !== 'extract') return 3;
      if (chapterId && link.targetChapterId === chapterId) {
        if (!paragraphId || link.targetParagraphId === paragraphId) return 0;
        return 1;
      }
      return 2;
    };
    return links
      .filter((link) => link.kind === 'extract' || link.kind === 'wikilink')
      .sort(
        (a, b) =>
          contextRank(a) - contextRank(b) ||
          a.fromDocumentId.localeCompare(b.fromDocumentId) ||
          a.id.localeCompare(b.id),
      );
  }, [links, chapterId, paragraphId]);

  const badgeFor = (link: LinkRecord): string | null => {
    if (link.kind !== 'extract' || !chapterId) return null;
    if (link.targetChapterId !== chapterId) return null;
    if (!paragraphId || link.targetParagraphId === paragraphId) {
      return 'This passage';
    }
    return 'This chapter';
  };

  if (!links) {
    return (
      <p className="muted small" role="status">
        Loading linked notes…
      </p>
    );
  }
  if (ordered.length === 0) {
    return (
      <p className="linked-notes-empty muted">
        No notes link to this document yet. Highlight a passage and choose
        “Send to note” to quote it in a note.
      </p>
    );
  }

  return (
    <ul className="linked-notes-list" aria-label="Notes linked to this document">
      {ordered.map((link) => {
        const source = documentsById.get(link.fromDocumentId);
        const badge = badgeFor(link);
        return (
          <li key={link.id} className="linked-note-item">
            <div className="linked-note-body">
              <div className="linked-note-head">
                <span className="linked-note-title">
                  {source?.title ?? 'Unknown note'}
                </span>
                {badge ? (
                  <span className="linked-note-badge">{badge}</span>
                ) : link.kind === 'wikilink' ? (
                  <span className="linked-note-badge">Wikilink</span>
                ) : null}
              </div>
              {link.contextSnippet ? (
                <p className="linked-note-snippet">{link.contextSnippet}</p>
              ) : null}
            </div>
            <Link
              to={`/note/${encodeURIComponent(link.fromDocumentId)}`}
              className="btn btn-tonal btn-sm linked-note-open"
              aria-label={`Open note ${source?.title ?? link.fromDocumentId}`}
            >
              Open note
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export default LinkedNotesPanel;
