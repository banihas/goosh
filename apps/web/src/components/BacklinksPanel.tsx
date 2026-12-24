import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Link as LinkRecord, UnlinkedMention } from '../types';
import { useAppStore } from '../state/store';
import {
  getBacklinks,
  getKnowledgeRevision,
  getLinks,
  getUnlinkedMentions,
  replaceMentionWithWikilink,
  subscribeKnowledge,
} from '../lib/knowledge';
import { getDocument } from '../lib/storage';

function SnippetWithMatch({
  snippet,
  needle,
}: {
  snippet: string;
  needle?: string;
}): ReactNode {
  if (!needle) return snippet;
  const lower = snippet.toLowerCase();
  const target = needle.toLowerCase();
  const index = target ? lower.indexOf(target) : -1;
  if (index < 0) return snippet;
  return (
    <>
      {snippet.slice(0, index)}
      <mark className="backlink-match">{snippet.slice(index, index + target.length)}</mark>
      {snippet.slice(index + target.length)}
    </>
  );
}

function sourceHrefFor(
  link: Pick<LinkRecord, 'fromDocumentId' | 'fromBlockId'>,
  isNote: boolean,
): string {
  const base = isNote
    ? `/note/${encodeURIComponent(link.fromDocumentId)}`
    : `/reader/${encodeURIComponent(link.fromDocumentId)}`;
  if (!isNote || !link.fromBlockId) return base;
  const params = new URLSearchParams();
  params.set('block', link.fromBlockId);
  return `${base}?${params.toString()}`;
}

export function BacklinksPanel({ documentId }: { documentId: string }) {
  const documents = useAppStore((state) => state.documents);
  const revision = useSyncExternalStore(
    subscribeKnowledge,
    getKnowledgeRevision,
    getKnowledgeRevision,
  );
  const [incoming, setIncoming] = useState<LinkRecord[] | null>(null);
  const [outgoing, setOutgoing] = useState<LinkRecord[]>([]);
  const [mentions, setMentions] = useState<UnlinkedMention[]>([]);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [creatingTarget, setCreatingTarget] = useState<string | null>(null);

  const documentsById = useMemo(
    () => new Map(documents.map((document) => [document.id, document])),
    [documents],
  );

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      getBacklinks(documentId),
      getLinks(documentId),
      getUnlinkedMentions(documentId, { limit: 25 }),
    ]).then(([backlinks, links, foundMentions]) => {
      if (cancelled) return;
      setIncoming(backlinks);
      setOutgoing(links);
      setMentions(foundMentions);
    });
    return () => {
      cancelled = true;
    };
  }, [documentId, revision, documents]);

  const wikilinkGroups = useMemo(() => {
    const groups = new Map<string, LinkRecord[]>();
    for (const link of incoming ?? []) {
      if (link.kind === 'extract') continue;
      const list = groups.get(link.fromDocumentId);
      if (list) list.push(link);
      else groups.set(link.fromDocumentId, [link]);
    }
    return [...groups.entries()]
      .map(([sourceId, links]) => ({
        documentId: sourceId,
        title: documentsById.get(sourceId)?.title ?? 'Unknown note',
        links,
      }))
      .sort(
        (a, b) =>
          a.title.localeCompare(b.title) || a.documentId.localeCompare(b.documentId),
      );
  }, [incoming, documentsById]);

  const extracts = useMemo(
    () => (incoming ?? []).filter((link) => link.kind === 'extract'),
    [incoming],
  );

  const unresolved = useMemo(
    () =>
      outgoing.filter(
        (link) => link.kind !== 'extract' && !link.targetDocumentId,
      ),
    [outgoing],
  );

  const handleLinkMention = async (mention: UnlinkedMention) => {
    setLinkingId(mention.id);
    try {
      const source =
        (await getDocument(mention.documentId)) ??
        documents.find((document) => document.id === mention.documentId);
      const target = documents.find(
        (document) => document.id === mention.targetDocumentId,
      );
      if (!source || !target) return;
      const replacement = replaceMentionWithWikilink(
        source.content ?? '',
        mention,
        target.title,
      );
      if (!replacement.changed) return;
      await useAppStore.getState().saveNote(mention.documentId, {
        content: replacement.content,
      });
    } finally {
      setLinkingId(null);
    }
  };

  const handleCreateFromLink = async (link: LinkRecord) => {
    const title = link.targetTitle.trim();
    if (!title) return;
    setCreatingTarget(link.id);
    try {
      await useAppStore.getState().createNote({ title });
    } finally {
      setCreatingTarget(null);
    }
  };

  const loading = incoming === null;

  return (
    <section className="backlinks-panel" aria-label="Backlinks and mentions">
      <h2 className="backlinks-title">Backlinks</h2>
      {loading ? (
        <p className="muted small" role="status">
          Loading links…
        </p>
      ) : null}

      {!loading && wikilinkGroups.length === 0 && extracts.length === 0 ? (
        <p className="muted small">No notes link to this document yet.</p>
      ) : null}

      {wikilinkGroups.length > 0 ? (
        <div className="backlinks-group">
          <h3 className="backlinks-subtitle">Linked from notes</h3>
          <ul className="backlink-list">
            {wikilinkGroups.map((group) => (
              <li key={group.documentId} className="backlink-source">
                <h4 className="backlink-source-title">
                  <Link to={`/note/${encodeURIComponent(group.documentId)}`}>
                    {group.title}
                  </Link>
                </h4>
                <ul className="backlink-snippets">
                  {group.links.map((link) => (
                    <li key={link.id}>
                      <Link
                        className="backlink-snippet-link"
                        to={sourceHrefFor(
                          link,
                          documentsById.get(group.documentId)?.format === 'markdown',
                        )}
                      >
                        <SnippetWithMatch
                          snippet={link.contextSnippet ?? link.targetTitle}
                          needle={link.label ?? link.targetTitle}
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {extracts.length > 0 ? (
        <div className="backlinks-group">
          <h3 className="backlinks-subtitle">Quoted in notes</h3>
          <ul className="backlink-list">
            {extracts.map((link) => {
              const source = documentsById.get(link.fromDocumentId);
              return (
                <li key={link.id} className="backlink-extract">
                  <div className="backlink-extract-body">
                    <span className="backlink-source-title">
                      {source?.title ?? 'Unknown note'}
                    </span>
                    {link.contextSnippet ? (
                      <span className="backlink-extract-snippet">
                        {link.contextSnippet}
                      </span>
                    ) : null}
                  </div>
                  <Link
                    to={`/note/${encodeURIComponent(link.fromDocumentId)}`}
                    className="btn btn-tonal btn-sm"
                  >
                    Open note
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {mentions.length > 0 ? (
        <div className="backlinks-group">
          <h3 className="backlinks-subtitle">Unlinked mentions</h3>
          <ul className="backlink-list">
            {mentions.map((mention) => (
              <li key={mention.id} className="backlink-mention">
                <div className="backlink-mention-body">
                  <span className="backlink-source-title">
                    {mention.documentTitle}
                  </span>
                  <span className="backlink-mention-snippet">
                    <SnippetWithMatch
                      snippet={mention.contextSnippet}
                      needle={mention.matchedText}
                    />
                  </span>
                </div>
                <div className="backlink-mention-actions">
                  <Link
                    to={`/note/${encodeURIComponent(mention.documentId)}`}
                    className="btn btn-ghost btn-sm"
                  >
                    Open
                  </Link>
                  <button
                    type="button"
                    className="btn btn-tonal btn-sm"
                    aria-label={`Link mention of ${mention.matchedText} in ${mention.documentTitle}`}
                    disabled={linkingId === mention.id}
                    onClick={() => void handleLinkMention(mention)}
                  >
                    {linkingId === mention.id ? 'Linking…' : 'Link'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {unresolved.length > 0 ? (
        <div className="backlinks-group">
          <h3 className="backlinks-subtitle">Unresolved links in this note</h3>
          <ul className="backlink-list">
            {unresolved.map((link) => (
              <li key={link.id} className="backlink-unresolved">
                <span className="backlink-unresolved-title">
                  {link.targetTitle}
                </span>
                <button
                  type="button"
                  className="btn btn-tonal btn-sm"
                  aria-label={`Create note ${link.targetTitle}`}
                  disabled={creatingTarget === link.id}
                  onClick={() => void handleCreateFromLink(link)}
                >
                  {creatingTarget === link.id ? 'Creating…' : 'Create note'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export default BacklinksPanel;
