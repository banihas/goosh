import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Document } from '../types';
import { useAppStore } from '../state/store';
import { formatLabel } from '../lib/notes';
import {
  cloudDocumentHash,
  cloudKnowledgeAvailability,
  type CloudDocumentState,
} from '../lib/cloudKnowledge';
import { Modal } from './ui';

function formatDate(timestamp: number | null | undefined): string {
  if (!timestamp) return '';
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatStatusLabel(status: CloudDocumentState['status'] | 'not_indexed'): string {
  switch (status) {
    case 'indexed':
      return 'Indexed';
    case 'pending':
      return 'Queued…';
    case 'indexing':
      return 'Indexing…';
    case 'error':
      return 'Error';
    default:
      return 'Not indexed';
  }
}

export function CloudIndexPanel({ headingLevel = 2 }: { headingLevel?: 2 | 3 }) {
  const sync = useAppStore((s) => s.syncUi);
  const cloud = useAppStore((s) => s.cloudUi);
  const documents = useAppStore((s) => s.documents);
  const refreshStatus = useAppStore((s) => s.refreshCloudKnowledgeStatus);
  const indexDocument = useAppStore((s) => s.indexDocumentForCloud);
  const removeDocument = useAppStore((s) => s.removeDocumentFromCloud);

  const [pendingDocument, setPendingDocument] = useState<Document | null>(null);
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

  const liveDocuments = useMemo(
    () =>
      documents
        .filter((document) => (document.deletedAt ?? null) === null)
        .sort((a, b) => a.title.localeCompare(b.title)),
    [documents],
  );

  const HeadingTag = headingLevel === 2 ? 'h2' : 'h3';

  if (!availability.available) {
    return (
      <section
        className="settings-section cloud-index-panel cloud-index-unavailable"
        aria-labelledby="cloud-index-unavailable-title"
      >
        <HeadingTag id="cloud-index-unavailable-title">
          Cloud Graph RAG index
        </HeadingTag>
        <p>{availability.message}</p>
        {availability.actionHref && availability.actionLabel ? (
          <Link className="btn btn-secondary btn-sm" to={availability.actionHref}>
            {availability.actionLabel}
          </Link>
        ) : null}
      </section>
    );
  }

  const index = cloud.index;
  const statusLine = cloud.statusLoading
    ? 'Loading cloud workspace index…'
    : cloud.statusError
      ? cloud.statusError
      : index
        ? `${index.status === 'ready' ? 'Ready' : index.status === 'error' ? 'Error' : index.status === 'indexing' ? 'Indexing' : 'Idle'} · ${index.documentCount} document${index.documentCount === 1 ? '' : 's'} · ${index.chunkCount} chunk${index.chunkCount === 1 ? '' : 's'} · ${index.entityCount} entities · ${index.relationCount} relations · ${index.communityCount} communities`
        : 'No documents indexed in this cloud workspace yet.';

  const confirmIndex = () => {
    if (!pendingDocument) return;
    const documentId = pendingDocument.id;
    setPendingDocument(null);
    void indexDocument(documentId);
  };

  return (
    <section
      className="settings-section cloud-index-panel"
      aria-labelledby="cloud-index-panel-title"
    >
      <div className="cloud-panel-head">
        <div>
          <HeadingTag id="cloud-index-panel-title">Cloud Graph RAG index</HeadingTag>
          <p className="cloud-panel-sub">
            Explicitly opt documents and Markdown notes into your synced
            workspace index. Extraction and community summaries use the AI
            provider configured on this backend; original files are never
            uploaded.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={cloud.statusLoading}
          onClick={() => void refreshStatus()}
        >
          {cloud.statusLoading ? 'Refreshing…' : 'Refresh status'}
        </button>
      </div>

      <div className="cloud-index-summary" role="status" aria-live="polite">
        <p>
          <strong>Workspace index:</strong> {statusLine}
        </p>
        {index ? (
          <p className="muted small">
            Index v{index.indexVersion} · chunker v{index.chunkerVersion}
            {index.embeddingModel
              ? ` · embeddings ${index.embeddingModel} (${index.embeddingDim}d)`
              : ''}
            {index.extractionModel
              ? ` · extraction ${index.extractionModel}`
              : ''}
            {index.communityModel
              ? ` · communities ${index.communityModel}`
              : ''}
            {index.builtAt ? ` · built ${formatDate(index.builtAt)}` : ''}
          </p>
        ) : null}
        {index?.error ? (
          <p className="sync-banner sync-error" role="alert">
            {index.error}
          </p>
        ) : null}
        {cloud.statusError ? (
          <p className="sync-banner sync-error" role="alert">
            {cloud.statusError}
          </p>
        ) : null}
      </div>

      <div className="cloud-privacy-note">
        <p>
          <strong>What is sent:</strong> extracted text chunks with document
          title, author, tags, and pages/section anchors, plus Markdown note
          source for notes. The backend embeds the chunks and extracts
          entities, relations, and community summaries for Graph RAG retrieval.
        </p>
        <p className="muted small">
          Original PDF/EPUB/DOCX/image bytes, covers, highlights, bookmarks,
          reading positions, and API keys are never part of this consent.
          Removing a document deletes its chunks, embeddings, and derived graph
          evidence from the cloud workspace.
        </p>
      </div>

      {liveDocuments.length === 0 ? (
        <p className="muted small">
          Your library is empty. Import a document or create a note first.
        </p>
      ) : (
        <div
          className="cloud-document-list"
          role="list"
          aria-label="Documents available for cloud Graph RAG indexing"
        >
          {liveDocuments.map((document) => {
            const documentHash = cloudDocumentHash(document);
            const state = cloud.documents[documentHash];
            const status = state?.status ?? 'not_indexed';
            const busy =
              cloud.busyDocumentId === document.id ||
              status === 'pending' ||
              status === 'indexing';
            const metadataOnly =
              document.format !== 'markdown' && document.hasLocalPdf === false;
            return (
              <div key={document.id} className="cloud-document-row" role="listitem">
                <div className="cloud-document-meta">
                  <strong>{document.title || 'Untitled'}</strong>
                  <span className="format-badge">{formatLabel(document.format)}</span>
                  {metadataOnly ? (
                    <span className="tag tag-warning">Needs local file</span>
                  ) : null}
                  {state?.enabled ? (
                    <span className={`tag cloud-status-${status}`}>
                      {formatStatusLabel(status)}
                      {status === 'indexed' && state.chunkCount
                        ? ` · ${state.chunkCount} chunk${state.chunkCount === 1 ? '' : 's'}`
                        : ''}
                      {state.indexedAt ? ` · ${formatDate(state.indexedAt)}` : ''}
                    </span>
                  ) : (
                    <span className="tag">Not indexed</span>
                  )}
                  {document.author ? (
                    <span className="muted small">{document.author}</span>
                  ) : null}
                  {metadataOnly ? (
                    <span className="muted small">
                      Original bytes aren’t on this device. Open or import this
                      file here before cloud indexing.
                    </span>
                  ) : null}
                  {state?.status === 'error' && state.error ? (
                    <span className="muted small cloud-doc-error" role="alert">
                      {state.error}
                    </span>
                  ) : null}
                </div>
                <div className="settings-inline cloud-document-actions">
                  {busy ? (
                    <button type="button" className="btn btn-tonal btn-sm" disabled>
                      {status === 'pending' ? 'Queued…' : 'Indexing…'}
                    </button>
                  ) : status === 'indexed' ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-tonal btn-sm"
                        disabled={metadataOnly}
                        onClick={() => setPendingDocument(document)}
                      >
                        Re-index
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void removeDocument(document.id)}
                      >
                        Remove from cloud
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={metadataOnly}
                        onClick={() => setPendingDocument(document)}
                      >
                        {status === 'error' ? 'Retry indexing' : 'Index in cloud'}
                      </button>
                      {status === 'error' ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void removeDocument(document.id)}
                        >
                          Remove from cloud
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

      <Modal
        open={pendingDocument !== null}
        onClose={() => setPendingDocument(null)}
        title="Index this document for Cloud Graph RAG?"
      >
        <div className="modal-form">
          <p>
            This sends extracted text from{' '}
            <strong>{pendingDocument?.title || 'this document'}</strong> to your
            synced workspace index and the AI provider configured for this
            backend. The backend embeds the chunks, extracts entities and
            relations, and writes community summaries for stronger retrieval
            and cited answers.
          </p>
          <p className="muted small">
            {pendingDocument?.format === 'markdown'
              ? 'Your Markdown note source and tags are included.'
              : 'Only extracted text chunks, page/section anchors, title, author, and tags are included.'}{' '}
            Original PDF/EPUB/DOCX/image bytes are never uploaded by this
            action. You can remove this document from the cloud index at any
            time; removal deletes its chunks, embeddings, and derived graph
            evidence.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setPendingDocument(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-autofocus
              onClick={confirmIndex}
            >
              Send text and index
            </button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
