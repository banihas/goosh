import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { DOCUMENT_FORMATS, type Document } from '../types';
import { useAppStore } from '../state/store';
import { formatLabel } from '../lib/notes';
import {
  cloudKnowledgeAvailability,
  cloudLocalDocumentLink,
  type CloudCitation,
  type CloudRetrieveResult,
} from '../lib/cloudKnowledge';
import { Icon } from './Icons';
import { CloudIndexPanel } from './CloudIndexPanel';

interface CloudFilters {
  format: string;
  tag: string;
  collection: string;
}

const EMPTY_FILTERS: CloudFilters = { format: '', tag: '', collection: '' };

function pageLabel(start: number | null, end: number | null): string {
  if (!start || start <= 0) return '';
  if (end && end > start) return `pp. ${start}–${end}`;
  return `p. ${start}`;
}

interface CloudAnswerSegment {
  type: 'text' | 'citation';
  text: string;
  citation?: CloudCitation;
}

function splitCloudAnswer(
  answer: string,
  citations: CloudCitation[],
): CloudAnswerSegment[] {
  const byNumber = new Map(citations.map((citation) => [citation.number, citation]));
  const segments: CloudAnswerSegment[] = [];
  const pattern = /\[(\d{1,3})\]/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(answer)) !== null) {
    const citation = byNumber.get(Number(match[1]));
    if (!citation) continue;
    if (match.index > cursor) {
      segments.push({ type: 'text', text: answer.slice(cursor, match.index) });
    }
    segments.push({
      type: 'citation',
      text: `[${citation.number}]`,
      citation,
    });
    cursor = match.index + match[0].length;
  }
  if (cursor < answer.length) {
    segments.push({ type: 'text', text: answer.slice(cursor) });
  }
  return segments;
}

function unavailableReasonLabel(
  reason: 'ok' | 'missing' | 'metadata_only',
): string {
  return reason === 'metadata_only'
    ? 'Metadata only — original file isn’t on this device'
    : 'Not on this device';
}

function signalLabels(item: CloudRetrieveResult): Array<{ key: string; label: string; rank: number }> {
  const out: Array<{ key: string; label: string; rank: number }> = [];
  if (item.signals.lexicalRank != null) {
    out.push({ key: 'lexical', label: 'Lexical', rank: item.signals.lexicalRank });
  }
  if (item.signals.vectorRank != null) {
    out.push({ key: 'vector', label: 'Semantic', rank: item.signals.vectorRank });
  }
  if (item.signals.graphRank != null) {
    out.push({ key: 'graph', label: 'Graph', rank: item.signals.graphRank });
  }
  if (item.signals.communityRank != null) {
    out.push({ key: 'community', label: 'Community', rank: item.signals.communityRank });
  }
  return out;
}

function resultHref(
  documents: Document[],
  item: { documentHash: string; anchor: { chapterId: string | null; paragraphId: string | null; blockId: string | null } },
): { href: string | null; available: boolean; reason: 'ok' | 'missing' | 'metadata_only' } {
  const link = cloudLocalDocumentLink(documents, item.documentHash, item.anchor);
  return { href: link.href, available: link.available, reason: link.reason };
}

export function CloudRetrievePanel() {
  const sync = useAppStore((s) => s.syncUi);
  const cloud = useAppStore((s) => s.cloudUi);
  const documents = useAppStore((s) => s.documents);
  const collections = useAppStore((s) => s.collections);
  const refreshStatus = useAppStore((s) => s.refreshCloudKnowledgeStatus);
  const setMode = useAppStore((s) => s.setCloudRetrieveMode);
  const setSearchMode = useAppStore((s) => s.setCloudSearchMode);
  const setQuery = useAppStore((s) => s.setCloudQuery);
  const retrieveCloud = useAppStore((s) => s.retrieveCloud);
  const clearRetrieve = useAppStore((s) => s.clearCloudRetrieve);
  const setQuestion = useAppStore((s) => s.setCloudQuestion);
  const askCloud = useAppStore((s) => s.askCloud);

  const [filters, setFilters] = useState<CloudFilters>(EMPTY_FILTERS);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());

  const availability = cloudKnowledgeAvailability({
    configured: sync.configured,
    hostedCloud: sync.hostedCloud,
    askSelfHosted: sync.askSelfHosted,
    signedIn: sync.signedIn,
    entitlement: sync.entitlement,
  });

  useEffect(() => {
    if (availability.available) void refreshStatus();
  }, [availability.available, refreshStatus]);

  const tagOptions = useMemo(() => {
    const tags = new Map<string, string>();
    for (const document of documents) {
      for (const raw of document.tags ?? []) {
        const tag = raw.trim();
        if (!tag) continue;
        const key = tag.toLowerCase();
        if (!tags.has(key)) tags.set(key, tag);
      }
    }
    return [...tags.values()].sort((a, b) => a.localeCompare(b));
  }, [documents]);

  const collectionOptions = useMemo(() => {
    const names = new Map<string, string>();
    for (const collection of collections) {
      const name = collection.name.trim();
      if (name) names.set(name.toLowerCase(), name);
    }
    for (const document of documents) {
      const name = (document.collection ?? '').trim();
      if (name) names.set(name.toLowerCase(), name);
    }
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  }, [collections, documents]);

  const hasFilters = Boolean(filters.format || filters.tag || filters.collection);
  const offline =
    sync.offline ||
    (typeof navigator !== 'undefined' && navigator.onLine === false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void retrieveCloud(cloud.query, filters);
  };

  const submitQuestion = (event: FormEvent) => {
    event.preventDefault();
    void askCloud(cloud.question, filters);
  };

  const togglePath = (id: string) => {
    setExpandedPaths((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (!availability.available) {
    return (
      <section
        className="cloud-retrieve-unavailable"
        aria-labelledby="cloud-retrieve-unavailable-title"
      >
        <h2 id="cloud-retrieve-unavailable-title">Cloud Graph RAG (subscription)</h2>
        <p>{availability.message}</p>
        <div className="cloud-fallback-actions">
          {availability.actionHref && availability.actionLabel ? (
            <Link className="btn btn-secondary btn-sm" to={availability.actionHref}>
              {availability.actionLabel}
            </Link>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setMode('local')}
          >
            Use local retrieval
          </button>
        </div>
      </section>
    );
  }

  const result = cloud.retrieveResult;
  const usage = cloud.usage ?? cloud.answer?.usage ?? result?.usage ?? null;
  const index = cloud.index ?? result?.index ?? cloud.answer?.index ?? null;
  const segments = cloud.answer
    ? splitCloudAnswer(cloud.answer.answer, cloud.answer.citations)
    : [];

  return (
    <section className="cloud-retrieve" aria-label="Cloud Graph RAG retrieval">
      {offline ? (
        <div className="cloud-banner" role="status">
          <p>
            You’re offline. Cloud Graph RAG needs a connection; local retrieval
            on this device keeps working.
          </p>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setMode('local')}
          >
            Use local retrieval
          </button>
        </div>
      ) : null}

      <section className="cloud-panel" aria-labelledby="cloud-query-title">
        <div className="cloud-panel-head">
          <div>
            <p className="eyebrow">Cloud Graph RAG · subscription</p>
            <h2 id="cloud-query-title">Retrieve from your synced workspace</h2>
            <p className="cloud-panel-sub">
              Hybrid lexical, server-embedding, entity/relation graph, and
              community-summary signals fused across documents you explicitly
              opted in to cloud indexing.
            </p>
          </div>
        </div>

        <form className="cloud-retrieve-form" onSubmit={submit}>
          <label className="field-label" htmlFor="cloud-query-input">
            Ask your cloud workspace
          </label>
          <div className="search-input-wrap cloud-input-wrap">
            <Icon name="sparkle" size={18} />
            <input
              id="cloud-query-input"
              name="cloud-query"
              className="search-input"
              type="search"
              value={cloud.query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Try a concept, a connection, or a broad topic"
              autoComplete="off"
              spellCheck={false}
              maxLength={500}
              aria-describedby="cloud-query-hint"
            />
            {cloud.query ? (
              <button
                type="button"
                className="icon-btn search-clear"
                aria-label="Clear cloud query"
                onClick={() => {
                  clearRetrieve();
                  setExpandedPaths(new Set());
                }}
              >
                <Icon name="close" size={16} />
              </button>
            ) : null}
            <button
              type="submit"
              className="btn btn-primary cloud-retrieve-submit"
              disabled={cloud.retrieving || !cloud.query.trim() || offline}
            >
              {cloud.retrieving ? 'Retrieving…' : 'Retrieve in cloud'}
            </button>
          </div>
          <p id="cloud-query-hint" className="search-hint">
            Cloud retrieval only searches documents and notes you opted in
            below. Local retrieval stays the default and never needs an
            account.
          </p>

          <fieldset className="cloud-mode-fieldset">
            <legend>Retrieval mode</legend>
            <div className="segmented" role="group" aria-label="Cloud retrieval mode">
              <button
                type="button"
                aria-pressed={cloud.searchMode === 'local'}
                onClick={() => setSearchMode('local')}
              >
                Local passages
              </button>
              <button
                type="button"
                aria-pressed={cloud.searchMode === 'global'}
                onClick={() => setSearchMode('global')}
              >
                Global summaries
              </button>
            </div>
            <p className="muted small">
              {cloud.searchMode === 'global'
                ? 'Uses community summaries plus passages for broad, topic-level questions.'
                : 'Uses chunks, vectors, and entity/relation graph evidence for focused questions.'}
            </p>
          </fieldset>

          <div className="search-filters cloud-filters">
            <label className="search-filter" htmlFor="cloud-filter-format">
              Format
              <select
                id="cloud-filter-format"
                value={filters.format}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    format: event.target.value,
                  }))
                }
              >
                <option value="">All formats</option>
                {DOCUMENT_FORMATS.map((format) => (
                  <option key={format} value={format}>
                    {formatLabel(format)}
                  </option>
                ))}
              </select>
            </label>
            <label className="search-filter" htmlFor="cloud-filter-tag">
              Tag
              <select
                id="cloud-filter-tag"
                value={filters.tag}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    tag: event.target.value,
                  }))
                }
              >
                <option value="">All tags</option>
                {tagOptions.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))}
              </select>
            </label>
            <label className="search-filter" htmlFor="cloud-filter-collection">
              Collection
              <select
                id="cloud-filter-collection"
                value={filters.collection}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    collection: event.target.value,
                  }))
                }
              >
                <option value="">All collections</option>
                {collectionOptions.map((collection) => (
                  <option key={collection} value={collection}>
                    {collection}
                  </option>
                ))}
              </select>
            </label>
            {hasFilters ? (
              <button
                type="button"
                className="btn btn-ghost search-clear-filters"
                onClick={() => setFilters(EMPTY_FILTERS)}
              >
                Clear filters
              </button>
            ) : null}
          </div>
        </form>

        <div className="cloud-status-grid" role="status" aria-live="polite">
          <p>
            <strong>Workspace index:</strong>{' '}
            {cloud.statusLoading
              ? 'Loading…'
              : index
                ? `${index.status === 'ready' ? 'Ready' : index.status === 'error' ? 'Error' : index.status === 'indexing' ? 'Indexing' : 'Idle'} · ${index.documentCount} document${index.documentCount === 1 ? '' : 's'} · ${index.chunkCount} chunk${index.chunkCount === 1 ? '' : 's'} · ${index.entityCount} entities · ${index.relationCount} relations · ${index.communityCount} communities`
                : 'No cloud index yet — opt in a document below.'}
          </p>
          {index ? (
            <p className="muted small">
              Index v{index.indexVersion} · chunker v{index.chunkerVersion}
              {index.embeddingModel
                ? ` · embedding ${index.embeddingModel}`
                : ''}
              {result?.reranker && result.reranker !== 'none'
                ? ` · reranker ${result.reranker}`
                : ''}
            </p>
          ) : null}
          {usage ? (
            <p className="muted small">
              <strong>{usage.remaining}</strong> of <strong>{usage.limit}</strong>{' '}
              cloud Ask questions left this month ({usage.used} used, resets{' '}
              {usage.periodStart}).
            </p>
          ) : null}
          {cloud.statusError ? (
            <p className="sync-banner sync-error" role="alert">
              {cloud.statusError}
            </p>
          ) : null}
        </div>
      </section>

      {cloud.retrieveError ? (
        <div className="cloud-error" role="alert">
          <p>{cloud.retrieveError}</p>
          <div className="cloud-fallback-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={cloud.retrieving || offline}
              onClick={() => void retrieveCloud(cloud.query, filters)}
            >
              Retry cloud retrieval
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setMode('local')}
            >
              Use local retrieval
            </button>
          </div>
        </div>
      ) : null}

      {cloud.retrieving ? (
        <p className="muted small cloud-status-line" role="status">
          Retrieving from cloud Graph RAG…
        </p>
      ) : null}

      {result && !cloud.retrieving ? (
        <>
          <p className="search-count cloud-count" role="status">
            {result.results.length} cloud passage
            {result.results.length === 1 ? '' : 's'} ·{' '}
            {result.mode === 'global' ? 'global summaries' : 'local passages'} ·{' '}
            {result.reranker === 'provider'
              ? 'reranked by provider'
              : result.reranker === 'local'
                ? 'local rerank fallback'
                : 'RRF fused'}
            {result.warnings.length > 0
              ? ` · fallback: ${result.warnings.join(', ')}`
              : ''}
          </p>

          {result.results.length === 0 ? (
            <section className="cloud-empty" aria-label="No cloud results">
              <h2>No cloud passages matched “{result.query.trim()}”</h2>
              <p>
                Try another wording or mode, check the filters, or opt more
                documents into the cloud index below. Local retrieval is still
                available on this device.
              </p>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setMode('local')}
              >
                Use local retrieval
              </button>
            </section>
          ) : (
            <section aria-label="Cloud ranked passages">
              <ol className="cloud-results">
                {result.results.map((item, indexValue) => {
                  const link = resultHref(documents, item);
                  const context = [
                    item.chapterTitle || item.section,
                    pageLabel(item.pageStart, item.pageEnd),
                  ].filter(Boolean);
                  return (
                    <li key={item.chunkId || `${item.documentHash}-${indexValue}`}>
                      <article className="cloud-result-card">
                        <div className="cloud-result-head">
                          <span className="retrieve-rank" aria-hidden="true">
                            {indexValue + 1}
                          </span>
                          {link.available && link.href ? (
                            <Link to={link.href} className="cloud-result-title">
                              {item.title}
                            </Link>
                          ) : (
                            <span className="cloud-result-title">
                              {item.title}
                            </span>
                          )}
                          <span className="format-badge">
                            {formatLabel(item.format)}
                          </span>
                          {!link.available ? (
                            <span className="tag tag-warning">
                              {unavailableReasonLabel(link.reason)}
                            </span>
                          ) : null}
                        </div>
                        {context.length > 0 ? (
                          <p className="cloud-result-context">
                            {context.join(' · ')}
                          </p>
                        ) : null}
                        <p className="cloud-result-snippet">{item.snippet}</p>
                        <div className="cloud-result-foot">
                          <div
                            className="retrieve-signals"
                            aria-label="Cloud retrieval signals"
                          >
                            {signalLabels(item).map((signal) => (
                              <span
                                key={signal.key}
                                className={`retrieve-signal retrieve-signal-${signal.key}`}
                                title={`${signal.label} rank ${signal.rank}`}
                              >
                                {signal.label} #{signal.rank}
                              </span>
                            ))}
                          </div>
                          {link.available && link.href ? (
                            <Link to={link.href} className="retrieve-open">
                              Open passage
                            </Link>
                          ) : (
                            <span className="muted small">
                              Sync or import the source file on this device to
                              open it.
                            </span>
                          )}
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}

          {result.relatedEntities.length > 0 ? (
            <section className="cloud-related" aria-labelledby="cloud-entities-title">
              <h2 id="cloud-entities-title">Related entities</h2>
              <ul className="retrieve-entity-list">
                {result.relatedEntities.map((entity) => (
                  <li key={entity.id}>
                    <button
                      type="button"
                      className="retrieve-entity-chip"
                      onClick={() => {
                        setQuery(entity.name);
                        void retrieveCloud(entity.name, filters);
                      }}
                      title={`Search the cloud workspace for ${entity.name}`}
                    >
                      <span className="retrieve-entity-name">{entity.name}</span>
                      <span className="retrieve-entity-kind">{entity.kind}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {result.relations.length > 0 ? (
            <section className="cloud-related" aria-labelledby="cloud-relations-title">
              <h2 id="cloud-relations-title">Entity relations</h2>
              <ul className="cloud-relation-list">
                {result.relations.map((relation) => (
                  <li key={relation.id} className="cloud-relation-item">
                    <p>
                      <strong>{relation.fromEntityName || 'Entity'}</strong>{' '}
                      <span className="cloud-relation-kind">
                        {relation.kind.replace(/_/g, ' ')}
                      </span>{' '}
                      <strong>{relation.toEntityName || 'Entity'}</strong>
                      {relation.weight > 0 ? (
                        <span className="muted small">
                          {' '}
                          · weight {relation.weight.toFixed(2)}
                        </span>
                      ) : null}
                    </p>
                    {relation.evidence.length > 0 ? (
                      <ul className="cloud-evidence-list">
                        {relation.evidence.slice(0, 3).map((evidence, evidenceIndex) => {
                          const link = evidence.documentHash
                            ? cloudLocalDocumentLink(
                                documents,
                                evidence.documentHash,
                                evidence.anchor ?? {},
                              )
                            : null;
                          return (
                            <li key={`${relation.id}-evidence-${evidenceIndex}`}>
                              {evidence.snippet ? (
                                <span className="muted small">
                                  {evidence.snippet}
                                </span>
                              ) : null}
                              {link?.available && link.href ? (
                                <Link
                                  to={link.href}
                                  className="retrieve-evidence-link"
                                >
                                  Evidence {evidenceIndex + 1}
                                </Link>
                              ) : (
                                <span className="muted small">
                                  Evidence {evidenceIndex + 1} not on this device
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {result.communities.length > 0 ? (
            <section className="cloud-related" aria-labelledby="cloud-communities-title">
              <h2 id="cloud-communities-title">Community summaries</h2>
              <ul className="cloud-community-list">
                {result.communities.map((community) => (
                  <li key={community.id} className="cloud-community-item">
                    <div className="cloud-community-head">
                      <strong>{community.title || 'Community'}</strong>
                      <span className="tag">
                        level {community.level} · {community.memberCount} entities
                      </span>
                      {community.model ? (
                        <span className="muted small">{community.model}</span>
                      ) : null}
                    </div>
                    <p className="cloud-community-summary">
                      {community.summary || 'No summary generated yet.'}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {result.graphPaths.length > 0 ? (
            <section className="cloud-related" aria-labelledby="cloud-paths-title">
              <h2 id="cloud-paths-title">Graph paths</h2>
              <ul className="retrieve-path-list">
                {result.graphPaths.map((path) => {
                  const expanded = expandedPaths.has(path.id);
                  const contentId = `cloud-path-${path.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
                  return (
                    <li key={path.id} className="retrieve-path-item">
                      <button
                        type="button"
                        className="retrieve-path-toggle"
                        aria-expanded={expanded}
                        aria-controls={contentId}
                        onClick={() => togglePath(path.id)}
                      >
                        <span className="retrieve-path-title">
                          {path.entities.length > 0
                            ? path.entities.map((entity) => entity.name).join(' → ')
                            : path.seedName || 'Graph path'}
                        </span>
                        <span className="retrieve-path-count">
                          {path.relations.length} relation
                          {path.relations.length === 1 ? '' : 's'}
                        </span>
                        <Icon
                          name={expanded ? 'chevron-down' : 'chevron-right'}
                          size={16}
                        />
                      </button>
                      {expanded ? (
                        <div className="retrieve-path-body" id={contentId}>
                          <ol className="retrieve-path-steps">
                            {path.relations.map((relation) => (
                              <li key={relation.id} className="retrieve-path-step">
                                <span className="retrieve-path-entity">
                                  {relation.fromName}
                                </span>
                                <span className="retrieve-path-relation">
                                  {relation.label}
                                </span>
                                <span className="retrieve-path-entity">
                                  {relation.toName}
                                </span>
                              </li>
                            ))}
                          </ol>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}

      <section className="cloud-ask" aria-labelledby="cloud-ask-title">
        <div className="cloud-panel-head">
          <div>
            <h2 id="cloud-ask-title">Cited answer</h2>
            <p className="cloud-panel-sub">
              Grounded only in the cloud-indexed passages above. Unmatched
              context gets a refusal instead of an invented answer, and each
              answer uses one cloud Ask question from your monthly quota.
            </p>
          </div>
        </div>
        <form className="cloud-ask-form" onSubmit={submitQuestion}>
          <label className="field-label" htmlFor="cloud-ask-input">
            Question for your cloud workspace
          </label>
          <div className="ask-form-row">
            <span className="field">
              <input
                id="cloud-ask-input"
                type="text"
                name="cloud-ask-question"
                value={cloud.question}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder="What connects these documents?"
                maxLength={2000}
                autoComplete="off"
              />
            </span>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={cloud.asking || !cloud.question.trim() || offline}
            >
              {cloud.asking ? 'Asking…' : 'Ask cloud'}
            </button>
          </div>
        </form>
        {cloud.askError ? (
          <div className="cloud-error" role="alert">
            <p>{cloud.askError}</p>
            <div className="cloud-fallback-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={cloud.asking || offline}
                onClick={() => void askCloud(cloud.question, filters)}
              >
                Retry cloud answer
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setMode('local')}
              >
                Use local retrieval
              </button>
            </div>
          </div>
        ) : null}
        {cloud.asking ? (
          <p className="muted small" role="status">
            Retrieving cloud context and drafting a cited answer…
          </p>
        ) : null}
        {cloud.answer ? (
          <article className="cloud-answer" aria-live="polite">
            {cloud.answer.grounded ? (
              <p className="cloud-answer-text">
                {segments.map((segment, index) => {
                  if (segment.type !== 'citation' || !segment.citation) {
                    return <span key={`${index}-text`}>{segment.text}</span>;
                  }
                  const link = cloudLocalDocumentLink(
                    documents,
                    segment.citation.documentHash,
                    segment.citation.anchor,
                  );
                  return link.available && link.href ? (
                    <Link
                      key={`${index}-cite`}
                      to={link.href}
                      className="ask-citation-chip"
                      title={segment.citation.label}
                    >
                      {segment.text}
                    </Link>
                  ) : (
                    <span
                      key={`${index}-cite`}
                      className="ask-citation-chip cloud-citation-unavailable"
                      title={`${segment.citation.label} — not on this device`}
                    >
                      {segment.text}
                    </span>
                  );
                })}
              </p>
            ) : (
              <p className="cloud-answer-text">{cloud.answer.answer}</p>
            )}
            {cloud.answer.citations.length > 0 ? (
              <div className="ask-citations">
                <h3>Sources</h3>
                <ol>
                  {cloud.answer.citations.map((citation) => {
                    const link = cloudLocalDocumentLink(
                      documents,
                      citation.documentHash,
                      citation.anchor,
                    );
                    return (
                      <li key={`${citation.number}-${citation.documentHash}`}>
                        {link.available && link.href ? (
                          <Link className="ask-citation-link" to={link.href}>
                            <span className="ask-citation-label">
                              {citation.number}. {citation.label}
                            </span>
                            <span className="muted small">Open source</span>
                          </Link>
                        ) : (
                          <span className="ask-citation-link cloud-citation-unavailable">
                            <span className="ask-citation-label">
                              {citation.number}. {citation.label}
                            </span>
                            <span className="muted small">
                              {unavailableReasonLabel(
                                cloudLocalDocumentLink(
                                  documents,
                                  citation.documentHash,
                                  citation.anchor,
                                ).reason,
                              )}
                            </span>
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </div>
            ) : null}
          </article>
        ) : null}
      </section>

      <CloudIndexPanel headingLevel={3} />
    </section>
  );
}
