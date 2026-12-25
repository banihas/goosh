import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAppStore } from '../state/store';
import {
  askAvailable,
  splitAnswerCitations,
} from '../lib/rag/citations';
import type { Document } from '../types';
import { Icon } from '../components/Icons';
import { Modal } from '../components/ui';
import { CloudIndexPanel } from '../components/CloudIndexPanel';

type AskMode = 'search' | 'ask';

function formatIndexedDate(timestamp: number | null | undefined): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function pageLabel(result: { pageStart: number | null; pageEnd: number | null; section: string | null; chapterTitle: string | null }): string {
  const section = result.section || result.chapterTitle;
  const page =
    result.pageStart && result.pageEnd && result.pageEnd !== result.pageStart
      ? `pp. ${result.pageStart}–${result.pageEnd}`
      : result.pageStart
        ? `p. ${result.pageStart}`
        : '';
  return [section, page].filter(Boolean).join(' · ');
}

export function AskPage() {
  const sync = useAppStore((s) => s.syncUi);
  const rag = useAppStore((s) => s.ragUi);
  const documents = useAppStore((s) => s.documents);
  const refreshRagUsage = useAppStore((s) => s.refreshRagUsage);
  const indexDocumentForAsk = useAppStore((s) => s.indexDocumentForAsk);
  const removeDocumentFromAsk = useAppStore((s) => s.removeDocumentFromAsk);
  const setRagSearchQuery = useAppStore((s) => s.setRagSearchQuery);
  const searchLibraryRag = useAppStore((s) => s.searchLibraryRag);
  const setRagQuestion = useAppStore((s) => s.setRagQuestion);
  const askLibraryRag = useAppStore((s) => s.askLibraryRag);

  const [mode, setMode] = useState<AskMode>('ask');
  const [searchAttempted, setSearchAttempted] = useState(false);
  const [pendingIndexBook, setPendingIndexBook] = useState<Document | null>(null);

  const available = askAvailable({
    configured: sync.configured,
    hostedCloud: sync.hostedCloud,
    askSelfHosted: sync.askSelfHosted,
    signedIn: sync.signedIn,
    entitlement: sync.entitlement,
  });

  useEffect(() => {
    if (available) void refreshRagUsage();
  }, [available, refreshRagUsage]);

  const liveBooks = useMemo(
    () =>
      documents
        .filter((book) => (book.deletedAt ?? null) === null)
        .sort((a, b) => a.title.localeCompare(b.title)),
    [documents],
  );

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    setSearchAttempted(true);
    void searchLibraryRag();
  };

  const submitAsk = (event: FormEvent) => {
    event.preventDefault();
    void askLibraryRag();
  };

  const confirmIndex = () => {
    if (!pendingIndexBook) return;
    const documentId = pendingIndexBook.id;
    setPendingIndexBook(null);
    void indexDocumentForAsk(documentId);
  };

  if (!sync.configured) {
    return (
      <div className="page ask-page">
        <div className="page-head">
          <div>
            <h1 className="page-title">Ask your library</h1>
            <p className="page-subtitle">
              Search and ask questions across documents you choose to index.
            </p>
          </div>
        </div>
        <section className="settings-section" aria-labelledby="ask-unconfigured-title">
          <h2 id="ask-unconfigured-title">Ask isn’t configured in this build</h2>
          <p>
            Goosh works fully on this device with no backend. Library-wide Ask
            needs a Supabase backend running the Goosh Ask edge functions (hosted
            Goosh Ask, or a self-hosted deployment with your own AI provider key).
          </p>
          <p className="muted small">
            See <code>docs/rag-ask.md</code> for the self-hosted backend setup
            and AI provider configuration. Nothing leaves this device unless you
            configure a backend and explicitly opt a book in to indexing.
          </p>
        </section>
      </div>
    );
  }

  if (!sync.signedIn) {
    return (
      <div className="page ask-page">
        <div className="page-head">
          <div>
            <h1 className="page-title">Ask your library</h1>
            <p className="page-subtitle">
              Search and ask questions across documents you choose to index.
            </p>
          </div>
        </div>
        <section className="settings-section" aria-labelledby="ask-signin-title">
          <h2 id="ask-signin-title">Sign in to use Goosh Ask</h2>
          <p>
            Ask is tied to your Goosh account so your index and monthly quota
            stay private to you. Local reading stays free and unchanged.
          </p>
          <Link className="btn btn-primary btn-sm" to="/settings?section=sync">
            Sign in under Sync &amp; Account
          </Link>
        </section>
      </div>
    );
  }

  if (!available) {
    const hosted = sync.hostedCloud;
    return (
      <div className="page ask-page">
        <div className="page-head">
          <div>
            <h1 className="page-title">Ask your library</h1>
            <p className="page-subtitle">
              Search and ask questions across documents you choose to index.
            </p>
          </div>
        </div>
        <section className="settings-section ask-upgrade" aria-labelledby="ask-upgrade-title">
          <h2 id="ask-upgrade-title">Goosh Ask</h2>
          {hosted ? (
            <>
              <p>
                Goosh Ask includes everything in Goosh Sync plus library-wide
                search and cited answers across documents you choose to index, with
                an included monthly question quota.
              </p>
              <div className="settings-inline">
                <span className="tag tag-accent">$9.99 / month</span>
                <span className="tag">$99 / year</span>
              </div>
              {sync.entitlementLoading ? (
                <p className="muted small" role="status">
                  Checking your plan…
                </p>
              ) : (
                <p className="muted small">
                  Your current plan doesn’t include Ask. Upgrade under Account
                  &amp; Billing; Sync is included.
                </p>
              )}
              <Link className="btn btn-primary btn-sm" to="/settings?section=account">
                See plans in Account &amp; Billing
              </Link>
            </>
          ) : (
            <>
              <p>
                This self-hosted backend has sync configured, but Goosh Ask is
                not enabled for it yet.
              </p>
              <p className="muted small">
                Operators: deploy the <code>rag-ingest</code>,{' '}
                <code>rag-query</code>, and <code>rag-ask</code> edge functions
                plus <code>kg-ingest</code>, <code>kg-retrieve</code>, and{' '}
                <code>kg-ask</code> for cloud Graph RAG, set{' '}
                <code>GOOSH_RAG_ALLOW_SELF_HOSTED=true</code> plus your AI
                provider key, and build the web app with{' '}
                <code>VITE_GOOSH_ASK_ENABLED=true</code>. Details in{' '}
                <code>docs/rag-ask.md</code> and{' '}
                <code>docs/cloud-knowledge.md</code>.
              </p>
            </>
          )}
        </section>
      </div>
    );
  }

  const segments = rag.answer
    ? splitAnswerCitations(rag.answer.answer, rag.answer.citations)
    : [];

  return (
    <div className="page ask-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Ask your library</h1>
          <p className="page-subtitle">
            Search and ask questions across documents you choose to index. Cited
            answers open directly at the book, page, and section.
          </p>
        </div>
      </div>

      <div className="ask-layout">
        <section className="settings-section ask-privacy" aria-labelledby="ask-privacy-title">
          <h2 id="ask-privacy-title">What leaves this device</h2>
          <ul className="about-list">
            <li>
              Only documents you explicitly opt in to index have their extracted
              chapter text sent to the AI provider configured for this backend.
              PDFs themselves are never uploaded.
            </li>
            <li>
              Highlights, notes, bookmarks, reading positions, narration caches,
              and API keys are never sent by Ask.
            </li>
            <li>
              Removing a book from Ask deletes its index chunks; deleting a book
              locally or from your account also removes them.
            </li>
            <li>
              Answers come only from your indexed excerpts with inline
              citations. If nothing matches, Goosh refuses instead of giving an
              ungrounded answer.
            </li>
          </ul>
        </section>

        <section className="settings-section ask-quota" aria-labelledby="ask-quota-title">
          <h2 id="ask-quota-title">Monthly question quota</h2>
          {rag.usage ? (
            <>
              <p role="status">
                <strong>{rag.usage.remaining}</strong> of{' '}
                <strong>{rag.usage.limit}</strong> questions left this month
                {` (${rag.usage.used} used).`}
              </p>
              <p className="muted small">
                Quota period starts {rag.usage.periodStart} (UTC, calendar month).
                Search doesn’t use questions.
              </p>
            </>
          ) : rag.usageLoading ? (
            <p className="muted small" role="status">
              Loading quota usage…
            </p>
          ) : (
            <p className="muted small">
              Ask includes a monthly question quota. Usage appears here after
              your first search or question.
            </p>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={rag.usageLoading}
            onClick={() => void refreshRagUsage()}
          >
            {rag.usageLoading ? 'Refreshing…' : 'Refresh usage'}
          </button>
        </section>
      </div>

      <section className="settings-section ask-workspace" aria-labelledby="ask-workspace-title">
        <div className="ask-workspace-head">
          <h2 id="ask-workspace-title">Search or ask</h2>
          <div className="segmented" role="group" aria-label="Ask mode">
            <button
              type="button"
              aria-pressed={mode === 'ask'}
              onClick={() => setMode('ask')}
            >
              <Icon name="search" size={16} />
              Ask
            </button>
            <button
              type="button"
              aria-pressed={mode === 'search'}
              onClick={() => setMode('search')}
            >
              <Icon name="library" size={16} />
              Search
            </button>
          </div>
        </div>

        {mode === 'ask' ? (
          <div className="ask-mode-panel">
            <form className="ask-form" onSubmit={submitAsk}>
              <label className="field-label" htmlFor="ask-question">
                Question for your indexed documents
              </label>
              <div className="ask-form-row">
                <span className="field">
                  <input
                    id="ask-question"
                    type="text"
                    name="ask-question"
                    value={rag.question}
                    onChange={(event) => setRagQuestion(event.target.value)}
                    placeholder="What does the book say about…"
                    maxLength={2000}
                    autoComplete="off"
                  />
                </span>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={rag.asking}
                >
                  {rag.asking ? 'Asking…' : 'Ask'}
                </button>
              </div>
            </form>
            {rag.askError ? (
              <p className="sync-banner sync-error" role="alert">
                {rag.askError}
              </p>
            ) : null}
            {rag.answer ? (
              <article className="ask-answer" aria-live="polite">
                {rag.answer.grounded ? (
                  <p className="ask-answer-text">
                    {segments.map((segment, index) =>
                      segment.type === 'citation' && segment.citation ? (
                        <Link
                          key={`${index}-${segment.text}`}
                          to={segment.citation.url}
                          className="ask-citation-chip"
                          title={segment.citation.label}
                        >
                          {segment.text}
                        </Link>
                      ) : (
                        <span key={`${index}-text`}>{segment.text}</span>
                      ),
                    )}
                  </p>
                ) : (
                  <p className="ask-answer-text">{rag.answer.answer}</p>
                )}
                {rag.answer.citations.length > 0 ? (
                  <div className="ask-citations">
                    <h3>Sources</h3>
                    <ol>
                      {rag.answer.citations.map((citation) => (
                        <li key={`${citation.number}-${citation.bookId}-${citation.paragraphId ?? ''}`}>
                          <Link className="ask-citation-link" to={citation.url}>
                            <span className="ask-citation-label">
                              {citation.number}. {citation.label}
                            </span>
                            <span className="muted small">
                              Open in reader
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </article>
            ) : null}
            {rag.asking ? (
              <p className="muted small" role="status">
                Searching your indexed documents and drafting a cited answer…
              </p>
            ) : null}
          </div>
        ) : (
          <div className="ask-mode-panel">
            <form className="ask-form" onSubmit={submitSearch}>
              <label className="field-label" htmlFor="ask-search">
                Search your indexed documents
              </label>
              <div className="ask-form-row">
                <span className="field">
                  <input
                    id="ask-search"
                    type="search"
                    name="ask-search"
                    value={rag.searchQuery}
                    onChange={(event) => setRagSearchQuery(event.target.value)}
                    placeholder="Search passages across indexed documents"
                    maxLength={500}
                    autoComplete="off"
                  />
                </span>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={rag.searching}
                >
                  {rag.searching ? 'Searching…' : 'Search'}
                </button>
              </div>
            </form>
            {rag.searchError ? (
              <p className="sync-banner sync-error" role="alert">
                {rag.searchError}
              </p>
            ) : null}
            {rag.results.length > 0 ? (
              <div className="ask-results" role="list" aria-label="Search results">
                {rag.results.map((result) => (
                  <article
                    key={`${result.chunkId || `${result.bookId}-${result.paragraphId ?? ''}-${result.score}`}`}
                    className="ask-result"
                    role="listitem"
                  >
                    <div className="ask-result-head">
                      <strong>{result.title}</strong>
                      <span className="muted small">{pageLabel(result)}</span>
                    </div>
                    <p className="ask-result-snippet">{result.snippet}</p>
                    <Link className="btn btn-tonal btn-sm" to={result.url}>
                      Open at this passage
                    </Link>
                  </article>
                ))}
              </div>
            ) : searchAttempted && !rag.searching ? (
              <p className="muted small" role="status">
                No matches in your indexed documents. Index more documents below, or try
                a different word.
              </p>
            ) : null}
          </div>
        )}
      </section>

      <section className="settings-section ask-index" aria-labelledby="ask-index-title">
        <h2 id="ask-index-title">Indexed documents</h2>
        <p>
          Choose which documents Goosh Ask can search. Indexing a book sends text of
          this book to the AI provider configured for this backend; nothing is
          indexed until you opt in.
        </p>
        {liveBooks.length === 0 ? (
          <p className="muted small">
            Your library is empty. Import a PDF and open it once before indexing.
          </p>
        ) : (
          <div className="ask-documents" role="list" aria-label="Documents available for Ask indexing">
            {liveBooks.map((book) => {
              const state = rag.documents[book.id];
              const status = state?.status ?? 'idle';
              const busy = status === 'queued' || status === 'indexing';
              return (
                <div key={book.id} className="ask-book-row" role="listitem">
                  <div className="ask-book-meta">
                    <strong>{book.title}</strong>
                    <span className="muted small">{book.author}</span>
                    <span className="ask-book-status">
                      {status === 'indexed' ? (
                        <span className="tag">
                          Indexed{state?.chunkCount ? ` · ${state.chunkCount} chunks` : ''}
                          {state?.indexedAt ? ` · ${formatIndexedDate(state.indexedAt)}` : ''}
                        </span>
                      ) : busy ? (
                        <span className="tag" role="status">
                          {status === 'queued' ? 'Queued…' : 'Indexing…'}
                        </span>
                      ) : status === 'error' ? (
                        <span className="tag tag-error">Error</span>
                      ) : (
                        <span className="tag">Not indexed</span>
                      )}
                    </span>
                    {status === 'error' && state?.error ? (
                      <span className="muted small" role="alert">
                        {state.error}
                      </span>
                    ) : null}
                  </div>
                  <div className="settings-inline ask-book-actions">
                    {status === 'indexed' ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-tonal btn-sm"
                          disabled={busy}
                          onClick={() => setPendingIndexBook(book)}
                        >
                          Re-index
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy}
                          onClick={() => void removeDocumentFromAsk(book.id)}
                        >
                          Remove from Ask
                        </button>
                      </>
                    ) : busy ? (
                      <button type="button" className="btn btn-tonal btn-sm" disabled>
                        Working…
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => setPendingIndexBook(book)}
                        >
                          {status === 'error' ? 'Retry indexing' : 'Index for Ask'}
                        </button>
                        {status === 'error' ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => void removeDocumentFromAsk(book.id)}
                          >
                            Remove from Ask
                          </button>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <Modal
        open={pendingIndexBook !== null}
        onClose={() => setPendingIndexBook(null)}
        title="Index this book for Goosh Ask?"
      >
        <div className="modal-form">
          <p>
            This sends text of this book (<strong>{pendingIndexBook?.title}</strong>)
            to the AI provider configured for this Goosh backend so Goosh Ask
            can search it and cite passages. The PDF file itself is never
            uploaded.
          </p>
          <p className="muted small">
            You can remove the book from the Ask index at any time; removing it
            deletes its indexed chunks from the server.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setPendingIndexBook(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={confirmIndex}
            >
              Send text and index
            </button>
          </div>
        </div>
      </Modal>

      <CloudIndexPanel />
    </div>
  );
}
