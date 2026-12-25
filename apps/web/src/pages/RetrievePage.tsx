import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { Link } from 'react-router-dom';
import {
  DOCUMENT_FORMATS,
  type DocumentFormat,
} from '../types';
import { useAppStore } from '../state/store';
import { formatLabel } from '../lib/notes';
import { effectiveDocumentTags } from '../lib/knowledge/tags';
import {
  ensureGraphReady,
  getGraphStatusSnapshot,
  subscribeKnowledge,
} from '../lib/knowledge';
import { normalizeFilterValue } from '../lib/search/query';
import type { SearchFilters } from '../lib/search/types';
import {
  cancelSemanticDownload,
  cancelSemanticIndexing,
  enableSemanticRetrieval,
  ensureRetrievalIndex,
  getRetrievalStatus,
  indexPendingRetrieval,
  rebuildRetrievalIndex,
  removeSemanticModel,
  retrieve,
  subscribeRetrievalStatus,
} from '../lib/retrieval/api';
import { modelDisplaySize } from '../lib/retrieval/modelSpec';
import {
  DEFAULT_ANSWER_PROVIDER_SETTINGS,
  INSUFFICIENT_EVIDENCE_MESSAGE,
  answerDisclosureText,
  answerErrorMessage,
  generateGroundedAnswer,
  getAnswerApiKey,
  hasAnswerApiKey,
  isAnswerSettingsConfigured,
  loadAnswerSettings,
  selectAnswerPassages,
  type AnswerProviderSettings,
  type AnswerResult,
} from '../lib/retrieval/answer';
import type {
  RelatedNoteReason,
  RetrievalResponse,
  RetrievalSemanticState,
  RetrievalStatusSnapshot,
} from '../lib/retrieval/types';
import { HighlightedSnippet } from '../components/HighlightedSnippet';
import { RetrieveAnswerSettingsDialog } from '../components/RetrieveAnswerSettingsDialog';
import { CloudRetrievePanel } from '../components/CloudRetrievePanel';
import { Icon } from '../components/Icons';

const DEBOUNCE_MS = 240;

interface FilterState {
  format: string;
  tag: string;
  collection: string;
}

const EMPTY_FILTERS: FilterState = { format: '', tag: '', collection: '' };

const NOTE_REASON_LABELS: Record<RelatedNoteReason, string> = {
  entity: 'matched entity',
  link: 'wikilink',
  backlink: 'backlink',
  extract: 'extract',
  mention: 'mention',
  related: 'related',
};

function pageLabel(pageStart: number, pageEnd: number): string {
  if (!pageStart || pageStart <= 0) return '';
  if (pageEnd > pageStart) return `pp. ${pageStart}–${pageEnd}`;
  return `p. ${pageStart}`;
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function semanticReasonCopy(
  reason: string,
  state: RetrievalSemanticState,
): string {
  switch (reason) {
    case 'model-not-enabled':
      return 'semantic retrieval is off.';
    case 'model-downloading':
      return 'the embedding model is still preparing.';
    case 'model-error':
      return 'the embedding model is unavailable.';
    case 'embedding-error':
      return 'the query embedding failed.';
    case 'indexing':
      return 'semantic passages are still indexing.';
    case 'no-vectors':
      return 'no semantic passages are indexed yet.';
    default:
      if (state === 'disabled') return 'semantic retrieval is off.';
      if (state === 'downloading' || state === 'loading') {
        return 'the embedding model is still preparing.';
      }
      if (state === 'indexing') return 'semantic passages are still indexing.';
      if (state === 'error') return 'the embedding model is unavailable.';
      return 'semantic retrieval is unavailable.';
  }
}

function fallbackNoticeText(
  status: RetrievalStatusSnapshot,
  response: RetrievalResponse | null,
  graphStatus: string,
): string | null {
  const state = status.semantic.state;
  if (response && !response.idle) {
    const { capabilities } = response;
    if (capabilities.semantic && capabilities.graph) return null;
    if (!capabilities.semantic && capabilities.graph) {
      return `Using lexical + graph only — ${semanticReasonCopy(
        capabilities.reasons.semantic,
        state,
      )}`;
    }
    if (capabilities.semantic && !capabilities.graph) {
      const graphCopy =
        capabilities.reasons.graph === 'graph-rebuilding'
          ? 'the knowledge graph is still rebuilding.'
          : 'the knowledge graph is unavailable.';
      return `Using lexical + semantic only — ${graphCopy}`;
    }
    return 'Using lexical retrieval only — semantic and graph signals are unavailable.';
  }
  const semanticOn = state === 'enabled' && status.index.pendingChunks === 0;
  const graphOn =
    graphStatus === 'ready' || graphStatus === 'building' || graphStatus === 'idle';
  if (semanticOn && graphOn) return null;
  if (!semanticOn && graphOn) {
    if (state === 'downloading' || state === 'loading') {
      return 'Using lexical + graph only while the embedding model prepares.';
    }
    if (state === 'indexing' || (state === 'enabled' && status.index.pendingChunks > 0)) {
      return 'Using lexical + graph only while semantic passages index.';
    }
    if (state === 'error') {
      return 'Using lexical + graph only — semantic retrieval is unavailable.';
    }
    return 'Using lexical + graph only — semantic retrieval is off.';
  }
  if (semanticOn && !graphOn) {
    return 'Using lexical + semantic only — the knowledge graph isn’t ready.';
  }
  return 'Using lexical retrieval only — semantic and graph signals are unavailable.';
}

function ProgressBar({ value, label }: { value: number; label: string }) {
  const pct = Math.round(clampProgress(value) * 100);
  return (
    <div
      className="retrieve-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <span className="retrieve-progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

function resultAnchorId(index: number): string {
  return `retrieve-answer-source-${index}`;
}

export function RetrievePage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const answerAbortRef = useRef<AbortController | null>(null);
  const status = useSyncExternalStore(
    subscribeRetrievalStatus,
    getRetrievalStatus,
    getRetrievalStatus,
  );
  const [graphState, setGraphState] = useState(() => getGraphStatusSnapshot().state);
  const documents = useAppStore((state) => state.documents);
  const collections = useAppStore((state) => state.collections);
  const cloudMode = useAppStore((state) => state.cloudUi.mode);
  const setCloudMode = useAppStore((state) => state.setCloudRetrieveMode);

  const [queryInput, setQueryInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [response, setResponse] = useState<RetrievalResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());

  const [answerSettings, setAnswerSettings] = useState<AnswerProviderSettings>(
    DEFAULT_ANSWER_PROVIDER_SETTINGS,
  );
  const [answerKeyPresent, setAnswerKeyPresent] = useState(false);
  const [answerSettingsOpen, setAnswerSettingsOpen] = useState(false);
  const [answerResult, setAnswerResult] = useState<AnswerResult | null>(null);
  const [answerLoading, setAnswerLoading] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);

  useEffect(() => {
    void ensureRetrievalIndex();
    void ensureGraphReady();
    return subscribeKnowledge(() => {
      setGraphState(getGraphStatusSnapshot().state);
    });
  }, []);

  useEffect(() => {
    let active = true;
    void loadAnswerSettings().then((settings) => {
      if (active) setAnswerSettings(settings);
    });
    void hasAnswerApiKey().then((present) => {
      if (active) setAnswerKeyPresent(present);
    });
    return () => {
      active = false;
      answerAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedQuery(queryInput),
      DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  const activeFilters = useMemo<SearchFilters>(() => {
    const next: SearchFilters = {};
    if (filters.format) next.format = filters.format;
    if (filters.tag) next.tag = filters.tag;
    if (filters.collection) next.collection = filters.collection;
    return next;
  }, [filters]);

  const hasFilters = Boolean(
    filters.format || filters.tag || filters.collection,
  );
  const trimmedDebounced = debouncedQuery.trim();
  const pendingDebounce = queryInput !== debouncedQuery;
  const hasActiveSearch = trimmedDebounced.length > 0;

  useEffect(() => {
    if (!hasActiveSearch) {
      setResponse(null);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let active = true;
    setSearching(true);
    setSearchError(null);
    retrieve({ query: debouncedQuery, filters: activeFilters, limit: 10 })
      .then((next) => {
        if (!active) return;
        setResponse(next);
        setSearching(false);
        setExpandedPaths(new Set());
        setAnswerResult(null);
        setAnswerError(null);
      })
      .catch(() => {
        if (!active) return;
        setSearching(false);
        setSearchError('Retrieval couldn’t run. Try again.');
      });
    return () => {
      active = false;
    };
  }, [debouncedQuery, activeFilters, hasActiveSearch, retryNonce]);

  const tagOptions = useMemo(() => {
    const tags = new Map<string, string>();
    for (const document of documents) {
      for (const raw of effectiveDocumentTags(document)) {
        const tag = raw.trim();
        if (!tag) continue;
        const key = normalizeFilterValue(tag);
        if (!tags.has(key)) tags.set(key, tag);
      }
    }
    return [...tags.values()].sort((a, b) => a.localeCompare(b));
  }, [documents]);

  const collectionOptions = useMemo(() => {
    const names = new Map<string, string>();
    const add = (raw: string | null | undefined) => {
      const name = raw?.trim();
      if (!name) return;
      const key = name.toLowerCase();
      if (!names.has(key)) names.set(key, name);
    };
    for (const collection of collections) add(collection.name);
    for (const document of documents) add(document.collection);
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  }, [collections, documents]);

  const clearQuery = () => {
    setQueryInput('');
    setDebouncedQuery('');
    setResponse(null);
    setSearchError(null);
    setAnswerResult(null);
    setAnswerError(null);
    inputRef.current?.focus();
  };

  const clearFilters = () => {
    setFilters(EMPTY_FILTERS);
    inputRef.current?.focus();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = queryInput.trim();
    if (!trimmed) {
      inputRef.current?.focus();
      return;
    }
    if (trimmed === debouncedQuery.trim()) {
      setRetryNonce((value) => value + 1);
    } else {
      setDebouncedQuery(queryInput);
    }
  };

  const semantic = status.semantic;
  const model = status.model;
  const semanticPct = Math.round(clampProgress(semantic.download.progress) * 100);
  const embedPct = Math.round(clampProgress(semantic.embed.progress) * 100);
  const answerConfigured =
    isAnswerSettingsConfigured(answerSettings) ||
    Boolean(response?.capabilities.answers);

  const graphStateForLabel = response
    ? response.capabilities.graph
      ? 'ready'
      : 'unavailable'
    : graphState;
  const graphLabel =
    graphStateForLabel === 'ready'
      ? 'Graph on'
      : graphStateForLabel === 'building' ||
          graphStateForLabel === 'stale' ||
          graphStateForLabel === 'idle'
        ? 'Graph rebuilding…'
        : graphStateForLabel === 'error'
          ? 'Graph error'
          : 'Graph off';
  const graphTone =
    graphStateForLabel === 'ready'
      ? 'is-on'
      : graphStateForLabel === 'building' ||
          graphStateForLabel === 'stale' ||
          graphStateForLabel === 'idle'
        ? 'is-pending'
        : 'is-off';

  const lexicalOn = response ? response.capabilities.lexical : true;
  const semanticLabel =
    semantic.state === 'disabled'
      ? 'Semantic off'
      : semantic.state === 'downloading'
        ? `Semantic downloading ${semanticPct}%`
        : semantic.state === 'loading'
          ? 'Semantic loading…'
          : semantic.state === 'indexing'
            ? `Semantic indexing ${semantic.embed.embeddedChunks}/${semantic.embed.totalChunks}`
            : semantic.state === 'enabled' && semantic.embed.pendingChunks > 0
              ? `Semantic on · ${semantic.embed.pendingChunks} pending`
              : semantic.state === 'enabled'
                ? 'Semantic on'
                : 'Semantic error';
  const semanticTone =
    semantic.state === 'enabled' && semantic.embed.pendingChunks === 0
      ? 'is-on'
      : semantic.state === 'downloading' ||
          semantic.state === 'loading' ||
          semantic.state === 'indexing' ||
          (semantic.state === 'enabled' && semantic.embed.pendingChunks > 0)
        ? 'is-pending'
        : semantic.state === 'error'
          ? 'is-error'
          : 'is-off';

  const fallbackNotice = fallbackNoticeText(status, response, graphState);
  const busy = searching || pendingDebounce;
  const countLabel = !hasActiveSearch
    ? ''
    : busy
      ? 'Retrieving passages…'
      : response && !response.idle
        ? `${response.results.length} passage${
            response.results.length === 1 ? '' : 's'
          }${
            response.truncated ? ' (showing the top ranked matches)' : ''
          } · ${response.contextChars.toLocaleString()} characters of context for “${trimmedDebounced}”`
        : '';

  const answerSources = useMemo(
    () => (response && response.results.length > 0 ? selectAnswerPassages(response.results) : []),
    [response],
  );

  const openAnswerSettings = () => setAnswerSettingsOpen(true);

  const runAnswer = async () => {
    if (!response || response.results.length === 0) return;
    answerAbortRef.current?.abort();
    const controller = new AbortController();
    answerAbortRef.current = controller;
    setAnswerLoading(true);
    setAnswerError(null);
    setAnswerResult(null);
    try {
      const apiKey = await getAnswerApiKey();
      const result = await generateGroundedAnswer(
        {
          question: response.query.trim() || trimmedDebounced,
          results: response.results,
          settings: answerSettings,
          apiKey,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setAnswerResult(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      setAnswerError(answerErrorMessage(error));
    } finally {
      if (answerAbortRef.current === controller) {
        answerAbortRef.current = null;
        setAnswerLoading(false);
      }
    }
  };

  const cancelAnswer = () => {
    answerAbortRef.current?.abort();
    answerAbortRef.current = null;
    setAnswerLoading(false);
  };

  const togglePath = (pathId: string) => {
    setExpandedPaths((current) => {
      const next = new Set(current);
      if (next.has(pathId)) next.delete(pathId);
      else next.add(pathId);
      return next;
    });
  };

  const runEntityQuery = (name: string) => {
    setQueryInput(name);
    setDebouncedQuery(name);
    inputRef.current?.focus();
  };

  const semanticAction = () => {
    void enableSemanticRetrieval();
  };

  return (
    <div className="page retrieve-page">
      <header className="page-head retrieve-head">
        <div>
          <p className="eyebrow">
            {cloudMode === 'cloud' ? 'Cloud Graph RAG' : 'Local Graph RAG'}
          </p>
          <h1 className="page-title">
            {cloudMode === 'cloud'
              ? 'Retrieve from your cloud workspace'
              : 'Retrieve from your library'}
          </h1>
          <p className="page-subtitle">
            {cloudMode === 'cloud'
              ? 'Server-side hybrid retrieval across documents and notes you opted into your synced workspace, with graph evidence, community summaries, and cited answers. Local offline retrieval stays one click away.'
              : 'Ranked passages fused from lexical search, optional on-device embeddings, and your knowledge graph — with related entities, notes, and graph paths. Everything stays on this device.'}
          </p>
        </div>
      </header>

      <div
        className="retrieve-mode-switch"
        role="group"
        aria-label="Retrieval source"
      >
        <button
          type="button"
          className="retrieve-mode-btn"
          aria-pressed={cloudMode === 'local'}
          onClick={() => setCloudMode('local')}
        >
          <Icon name="book-open" size={16} />
          On this device
        </button>
        <button
          type="button"
          className="retrieve-mode-btn"
          aria-pressed={cloudMode === 'cloud'}
          onClick={() => setCloudMode('cloud')}
        >
          <Icon name="sparkle" size={16} />
          Cloud Graph RAG (subscription)
        </button>
      </div>

      {cloudMode === 'cloud' ? (
        <CloudRetrievePanel />
      ) : (
        <>
      <section className="search-panel retrieve-panel" aria-label="Retrieve passages">
        <form className="retrieve-form" onSubmit={submit}>
          <label
            className="field-label search-label"
            htmlFor="retrieve-query-input"
          >
            Ask your library
          </label>
          <div className="search-input-wrap retrieve-input-wrap">
            <Icon name="sparkle" size={18} />
            <input
              ref={inputRef}
              id="retrieve-query-input"
              name="retrieve-query"
              className="search-input retrieve-input"
              type="search"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="Try how two ideas connect, a concept, or a question"
              autoComplete="off"
              spellCheck={false}
              aria-describedby="retrieve-hint"
            />
            {queryInput ? (
              <button
                type="button"
                className="icon-btn search-clear"
                aria-label="Clear retrieval query"
                onClick={clearQuery}
              >
                <Icon name="close" size={16} />
              </button>
            ) : null}
            <button
              type="submit"
              className="btn btn-primary retrieve-submit"
              disabled={!queryInput.trim()}
            >
              Retrieve
            </button>
          </div>
          <p id="retrieve-hint" className="search-hint">
            Lexical, semantic, and graph candidates are generated locally and
            fused by Reciprocal Rank Fusion. Inline filters like{' '}
            <code>tag:research</code>, <code>format:markdown</code>, or{' '}
            <code>collection:Reading</code> also work.
          </p>
          <div className="search-filters retrieve-filters">
            <label className="search-filter" htmlFor="retrieve-filter-format">
              Format
              <select
                id="retrieve-filter-format"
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
            <label className="search-filter" htmlFor="retrieve-filter-tag">
              Tag
              <select
                id="retrieve-filter-tag"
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
            <label className="search-filter" htmlFor="retrieve-filter-collection">
              Collection
              <select
                id="retrieve-filter-collection"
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
                onClick={clearFilters}
              >
                Clear filters
              </button>
            ) : null}
          </div>
        </form>
      </section>

      <section
        className="retrieve-status"
        aria-label="Retrieval capabilities and local index status"
      >
        <div className="retrieve-capabilities" role="status" aria-live="polite">
          <span
            className={`retrieve-capability ${lexicalOn ? 'is-on' : 'is-error'}`}
            data-capability="lexical"
          >
            <span className="retrieve-dot" aria-hidden="true" />
            {lexicalOn ? 'Lexical on' : 'Lexical error'}
          </span>
          <span
            className={`retrieve-capability ${semanticTone}`}
            data-capability="semantic"
          >
            <span className="retrieve-dot" aria-hidden="true" />
            {semanticLabel}
          </span>
          <span
            className={`retrieve-capability ${graphTone}`}
            data-capability="graph"
          >
            <span className="retrieve-dot" aria-hidden="true" />
            {graphLabel}
          </span>
          <span
            className={`retrieve-capability ${
              answerConfigured ? 'is-on' : 'is-off'
            }`}
            data-capability="answers"
          >
            <span className="retrieve-dot" aria-hidden="true" />
            {answerConfigured ? 'Answers configured' : 'Answers off'}
          </span>
        </div>

        {semantic.state === 'disabled' ? (
          <div className="retrieve-semantic-consent">
            <p className="retrieve-privacy">
              <strong>Semantic retrieval is off.</strong> Enable it to download{' '}
              <strong>{model?.name ?? semantic.model.name}</strong> (
              {modelDisplaySize(model?.sizeBytes ?? semantic.model.sizeBytes)})
              once from Hugging Face. After that, embeddings are computed and
              searched entirely on this device — offline, with no account. Your
              documents, vectors, and queries are never uploaded.
            </p>
            <div className="retrieve-status-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={semanticAction}
              >
                Enable semantic retrieval
              </button>
            </div>
          </div>
        ) : null}

        {semantic.state === 'downloading' ? (
          <div className="retrieve-semantic-progress">
            <p>
              Downloading {model?.name ?? semantic.model.name} — {semanticPct}% (
              {Math.round(semantic.download.loadedBytes / 1_048_576)} /{' '}
              {Math.round(semantic.download.totalBytes / 1_048_576)} MB). This
              download happens once; inference stays on this device.
            </p>
            <ProgressBar value={semantic.download.progress} label="Model download progress" />
            <div className="retrieve-status-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={cancelSemanticDownload}
              >
                Cancel download
              </button>
            </div>
          </div>
        ) : null}

        {semantic.state === 'loading' ? (
          <div className="retrieve-semantic-progress">
            <p>Loading {model?.name ?? semantic.model.name} on this device…</p>
            <div className="retrieve-status-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={cancelSemanticDownload}
              >
                Cancel loading
              </button>
            </div>
          </div>
        ) : null}

        {semantic.state === 'indexing' ? (
          <div className="retrieve-semantic-progress">
            <p>
              Indexing semantic passages — {semantic.embed.embeddedChunks} /{' '}
              {semantic.embed.totalChunks} ({embedPct}%). You can keep using
              lexical and graph retrieval while this runs.
            </p>
            <ProgressBar value={semantic.embed.progress} label="Semantic indexing progress" />
            <div className="retrieve-status-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={cancelSemanticIndexing}
              >
                Cancel indexing
              </button>
            </div>
          </div>
        ) : null}

        {semantic.state === 'error' ? (
          <div className="retrieve-inline-error retrieve-semantic-error" role="alert">
            <p>
              Semantic retrieval couldn’t start:{' '}
              {semantic.error || 'the embedding model is unavailable.'} Lexical
              and graph retrieval still work.
            </p>
            <div className="retrieve-status-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={semanticAction}
              >
                Retry
              </button>
              {semantic.modelCached ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void removeSemanticModel()}
                >
                  Remove model
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {semantic.state === 'enabled' ? (
          <div className="retrieve-semantic-ready">
            <p className="retrieve-semantic-summary">
              Semantic on · {model?.name ?? semantic.model.name}
              {semantic.device ? ` · ${semantic.device}` : ''} ·{' '}
              {semantic.embed.embeddedChunks}/{semantic.embed.totalChunks}{' '}
              passages embedded locally
            </p>
            {semantic.embed.pendingChunks > 0 ? (
              <p className="retrieve-pending-note">
                {semantic.embed.pendingChunks} passage
                {semantic.embed.pendingChunks === 1 ? '' : 's'} still need
                embeddings. Retrieval currently falls back gracefully until they
                finish.
              </p>
            ) : null}
            <div className="retrieve-status-actions">
              {semantic.embed.pendingChunks > 0 ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={indexPendingRetrieval}
                >
                  Index pending passages
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void rebuildRetrievalIndex()}
              >
                Rebuild index
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void removeSemanticModel()}
              >
                Remove model
              </button>
            </div>
          </div>
        ) : null}

        {semantic.warning ? (
          <p className="retrieve-warning" role="status">
            {semantic.warning}
          </p>
        ) : null}

        {status.index.error ? (
          <div className="retrieve-inline-error" role="alert">
            <p>{status.index.error}</p>
            <div className="retrieve-status-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void rebuildRetrievalIndex()}
              >
                Rebuild index
              </button>
            </div>
          </div>
        ) : null}

        {fallbackNotice ? (
          <p className="retrieve-fallback" role="status">
            {fallbackNotice}
          </p>
        ) : null}
      </section>

      <p className="search-count retrieve-count" aria-live="polite" role="status">
        {countLabel}
      </p>

      {searchError ? (
        <div className="search-inline-error retrieve-inline-error" role="alert">
          <p>{searchError}</p>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setRetryNonce((value) => value + 1)}
          >
            Retry retrieval
          </button>
        </div>
      ) : null}

      {!hasActiveSearch && !searching ? (
        <section className="search-empty retrieve-empty">
          <h2>Retrieve across everything you’ve stored</h2>
          <p>
            Enters a question or topic to get ranked passages from your notes
            and documents, fused from lexical match, on-device semantic
            similarity, and knowledge-graph connections.
          </p>
          <ul className="retrieve-empty-list">
            <li>Lexical and graph retrieval work offline with no account.</li>
            <li>
              Semantic retrieval runs on this device after an explicit,
              one-time model download.
            </li>
            <li>
              Optional answers stay off until you configure an endpoint and
              click Generate answer.
            </li>
          </ul>
        </section>
      ) : null}

      {hasActiveSearch &&
      !searching &&
      !searchError &&
      response &&
      response.results.length === 0 ? (
        <section className="search-empty retrieve-empty">
          <h2>No passages matched “{response.query.trim()}”</h2>
          <p>
            Try a shorter query, fewer filters, or enable semantic retrieval to
            match by meaning when exact words are missing.
          </p>
          {hasFilters ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={clearFilters}
            >
              Clear filters
            </button>
          ) : null}
        </section>
      ) : null}

      {response && response.results.length > 0 ? (
        <section aria-label="Ranked passages" className="retrieve-results-section">
          <ol className="retrieve-results">
            {response.results.map((item, index) => {
              const page = pageLabel(item.pageStart, item.pageEnd);
              const contextParts = [item.chapterTitle, page].filter(Boolean);
              return (
                <li key={item.chunkId} id={resultAnchorId(index)}>
                  <article className="retrieve-card">
                    <div className="retrieve-card-head">
                      <span className="retrieve-rank" aria-hidden="true">
                        {index + 1}
                      </span>
                      <Link to={item.href} className="retrieve-card-title">
                        {item.title}
                      </Link>
                      <span className="format-badge">
                        {formatLabel(item.format)}
                      </span>
                    </div>
                    {contextParts.length > 0 ? (
                      <p className="retrieve-card-context">
                        {contextParts.join(' · ')}
                      </p>
                    ) : null}
                    <p className="retrieve-card-snippet">
                      <HighlightedSnippet
                        snippet={item.snippet}
                        matches={item.matches}
                      />
                    </p>
                    <div className="retrieve-card-foot">
                      <div
                        className="retrieve-signals"
                        aria-label="Retrieval signals"
                      >
                        {item.signals.lexicalRank !== undefined ? (
                          <span
                            className="retrieve-signal retrieve-signal-lexical"
                            title={`Lexical rank ${item.signals.lexicalRank}`}
                          >
                            Lexical
                          </span>
                        ) : null}
                        {item.signals.vectorRank !== undefined ? (
                          <span
                            className="retrieve-signal retrieve-signal-vector"
                            title={`Semantic rank ${item.signals.vectorRank}`}
                          >
                            Semantic
                          </span>
                        ) : null}
                        {item.signals.graphRank !== undefined ? (
                          <span
                            className="retrieve-signal retrieve-signal-graph"
                            title={`Graph rank ${item.signals.graphRank}`}
                          >
                            Graph
                          </span>
                        ) : null}
                      </div>
                      <Link to={item.href} className="retrieve-open">
                        Open passage
                      </Link>
                    </div>
                  </article>
                </li>
              );
            })}
          </ol>

          {response.relatedEntities.length > 0 ||
          response.relatedNotes.length > 0 ? (
            <section className="retrieve-related" aria-label="Related knowledge">
              {response.relatedEntities.length > 0 ? (
                <div className="retrieve-related-group">
                  <h2>Related entities</h2>
                  <ul className="retrieve-entity-list">
                    {response.relatedEntities.map((entity) => (
                      <li key={entity.id}>
                        <button
                          type="button"
                          className="retrieve-entity-chip"
                          onClick={() => runEntityQuery(entity.name)}
                          title={`Search for ${entity.name}`}
                        >
                          <span className="retrieve-entity-name">{entity.name}</span>
                          <span className="retrieve-entity-kind">{entity.kind}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {response.relatedNotes.length > 0 ? (
                <div className="retrieve-related-group">
                  <h2>Related notes &amp; documents</h2>
                  <ul className="retrieve-note-list">
                    {response.relatedNotes.map((note) => (
                      <li key={note.documentId}>
                        <Link to={note.href} className="retrieve-note-link">
                          <span className="retrieve-note-title">{note.title}</span>
                          <span className="retrieve-note-meta">
                            {formatLabel(note.format as DocumentFormat)} ·{' '}
                            {NOTE_REASON_LABELS[note.reason] ?? note.reason}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}

          {response.graphPaths.length > 0 ? (
            <section className="retrieve-paths" aria-label="Graph paths">
              <h2>Graph paths</h2>
              <ul className="retrieve-path-list">
                {response.graphPaths.map((path) => {
                  const expanded = expandedPaths.has(path.id);
                  const contentId = `retrieve-path-${path.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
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
                          {path.entities.map((entity) => entity.name).join(' → ')}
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
                                {relation.evidenceHrefs.length > 0 ? (
                                  <span className="retrieve-path-evidence">
                                    {relation.evidenceHrefs.map((href, index) => (
                                      <Link
                                        key={`${href}-${index}`}
                                        to={href}
                                        className="retrieve-evidence-link"
                                      >
                                        Evidence {index + 1}
                                      </Link>
                                    ))}
                                  </span>
                                ) : null}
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
        </section>
      ) : null}

      <section
        className="retrieve-answer"
        aria-labelledby="retrieve-answer-title"
      >
        <div className="retrieve-answer-head">
          <div>
            <h2 id="retrieve-answer-title">
              Answer <span className="retrieve-answer-optional">optional</span>
            </h2>
            <p className="retrieve-answer-sub">
              Off by default. Uses only the passages above and one of your
              configured endpoints.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={openAnswerSettings}
          >
            Answer settings
          </button>
        </div>

        {!answerConfigured ? (
          <div className="retrieve-answer-off">
            <p>
              Answer generation is off. Add a local model server or an
              OpenAI-compatible endpoint you control to generate cited answers
              from retrieved passages. Retrieval works fully without it.
            </p>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={openAnswerSettings}
            >
              Set up answer generation
            </button>
          </div>
        ) : answerSources.length === 0 ? (
          <p className="retrieve-answer-hint">
            {hasActiveSearch && !busy
              ? 'No passages to answer from yet. Try a broader query first.'
              : 'Retrieve some passages first — answers are grounded only in the passages shown above.'}
          </p>
        ) : (
          <div className="retrieve-answer-panel">
            <p className="retrieve-disclosure">
              {answerDisclosureText(answerSources, answerSettings)}
            </p>
            <div className="retrieve-answer-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={answerLoading}
                onClick={() => void runAnswer()}
              >
                {answerLoading ? 'Generating answer…' : 'Generate answer'}
              </button>
              {answerLoading ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={cancelAnswer}
                >
                  Cancel
                </button>
              ) : null}
              {!answerLoading && answerResult ? (
                <span className="retrieve-answer-meta">
                  Generated by {answerResult.model} at{' '}
                  {answerResult.destinationHost} from{' '}
                  {answerResult.sentPassageCount} passage
                  {answerResult.sentPassageCount === 1 ? '' : 's'}.
                </span>
              ) : null}
            </div>
            {answerLoading ? (
              <p className="retrieve-answer-status" role="status" aria-live="polite">
                Waiting for {answerSettings.model || 'the configured model'} at{' '}
                {answerSettings.baseUrl.replace(/^https?:\/\//, '')}…
              </p>
            ) : null}
            {answerError ? (
              <div className="retrieve-inline-error retrieve-answer-error" role="alert">
                <p>{answerError}</p>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void runAnswer()}
                >
                  Try again
                </button>
              </div>
            ) : null}
            {answerResult ? (
              <div
                className="retrieve-answer-body"
                role="region"
                aria-label="Generated answer"
                aria-live="polite"
              >
                {answerResult.insufficientEvidence ? (
                  <p className="retrieve-answer-insufficient">
                    {answerResult.message ?? INSUFFICIENT_EVIDENCE_MESSAGE}
                  </p>
                ) : (
                  <p className="retrieve-answer-text">
                    {answerResult.segments.map((segment, index) =>
                      segment.type === 'text' ? (
                        <span key={index}>{segment.text}</span>
                      ) : (
                        <Link
                          key={index}
                          to={segment.citation.href}
                          className="retrieve-citation"
                          aria-label={`Citation ${segment.citation.index}: ${segment.citation.title}`}
                        >
                          [{segment.citation.index}]
                        </Link>
                      ),
                    )}
                  </p>
                )}
                {answerResult.citations.length > 0 ? (
                  <ul className="retrieve-answer-citations" aria-label="Answer sources">
                    {answerResult.citations.map((citation) => (
                      <li key={citation.index}>
                        <Link to={citation.href} className="retrieve-citation-source">
                          [{citation.index}] {citation.title}
                          {citation.chapterTitle ? ` · ${citation.chapterTitle}` : ''}
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </section>

      <RetrieveAnswerSettingsDialog
        open={answerSettingsOpen}
        onClose={() => setAnswerSettingsOpen(false)}
        settings={answerSettings}
        keyPresent={answerKeyPresent}
        onSaved={(settings, keyPresent) => {
          setAnswerSettings(settings);
          setAnswerKeyPresent(keyPresent);
          setAnswerResult(null);
          setAnswerError(null);
        }}
        onKeyPresenceChange={setAnswerKeyPresent}
      />
        </>
      )}
    </div>
  );
}

export default RetrievePage;
