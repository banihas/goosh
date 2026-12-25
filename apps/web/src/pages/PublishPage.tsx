import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Document } from '../types';
import { useAppStore } from '../state/store';
import {
  buildStaticSite,
  downloadStaticSiteZip,
  loadStaticSiteInput,
  toPublishFilePayloads,
  type StaticSite,
  type StaticSiteWarning,
} from '../lib/publish';
import {
  createStaticSitePreview,
  type StaticSitePreviewSession,
} from '../lib/publish/preview';
import {
  exportStaticSiteToFolderNative,
  isTauriRuntime,
} from '../lib/platform';
import { FormatBadge } from '../components/FormatBadge';
import { Icon } from '../components/Icons';
import { Modal } from '../components/ui';

type ActionKind = 'preview' | 'zip' | 'folder';
type FormatFilter = 'all' | 'note' | 'document';

interface ExportResult {
  kind: 'preview' | 'zip' | 'folder';
  site: StaticSite;
  fileName?: string;
  directory?: string;
  fileCount?: number;
  totalBytes?: number;
}

interface PreviewState {
  session: StaticSitePreviewSession;
  pagePath: string;
  hash: string;
  navId: number;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function yieldToUi(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

function displayTitle(document: Document): string {
  return document.title.trim() || 'Untitled';
}

function sortByTitle(documents: Document[]): Document[] {
  return [...documents].sort((a, b) =>
    displayTitle(a).toLowerCase().localeCompare(displayTitle(b).toLowerCase()),
  );
}

function contextBits(document: Document): string[] {
  const bits: string[] = [];
  if (document.author.trim()) bits.push(document.author.trim());
  if (document.collection) bits.push(document.collection);
  for (const tag of (document.tags ?? []).slice(0, 3)) {
    if (tag.trim()) bits.push(`#${tag.trim()}`);
  }
  return bits;
}

function estimatedExport(selectedDocs: Document[]): { assets: number; bytes: number } {
  let assets = 0;
  let bytes = 0;
  for (const document of selectedDocs) {
    if (document.format === 'markdown') {
      const content = document.content ?? '';
      bytes += content.length * 2 + 700;
      const dataImages = content.match(/!\[[^\]]*\]\(data:image\/[^)]+\)/g) ?? [];
      assets += dataImages.length;
      for (const match of dataImages) bytes += Math.round(match.length * 0.75);
    } else {
      bytes += (document.sizeBytes ?? 0) + Math.max(0, document.wordCount ?? 0) * 6 + 900;
      if (document.format === 'image' && document.coverDataUrl) {
        assets += 1;
        bytes += Math.round(document.coverDataUrl.length * 0.75);
      }
    }
  }
  return { assets, bytes: Math.max(bytes, 512) };
}

export function PublishPage() {
  const documents = useAppStore((s) => s.documents);
  const collections = useAppStore((s) => s.collections);
  const collectionDocuments = useAppStore((s) => s.collectionDocuments);

  const [selectedDocIds, setSelectedDocIds] = useState<Set<string>>(() => new Set());
  const [selectedCollectionIds, setSelectedCollectionIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [siteTitle, setSiteTitle] = useState('');
  const [siteDescription, setSiteDescription] = useState('');
  const [filterQuery, setFilterQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [busy, setBusy] = useState<null | 'building' | 'zipping' | 'folder'>(null);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<StaticSiteWarning[]>([]);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [lastAction, setLastAction] = useState<ActionKind | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const previewSessionRef = useRef<StaticSitePreviewSession | null>(null);

  const desktop = isTauriRuntime();
  const liveDocuments = useMemo(
    () => documents.filter((document) => (document.deletedAt ?? null) === null),
    [documents],
  );
  const selectedDocs = useMemo(
    () => liveDocuments.filter((document) => selectedDocIds.has(document.id)),
    [liveDocuments, selectedDocIds],
  );

  const collectionMembers = useMemo(() => {
    const result = new Map<string, Document[]>();
    const rowsByCollection = new Map<string, Set<string>>();
    for (const row of collectionDocuments) {
      const set = rowsByCollection.get(row.collectionId);
      if (set) set.add(row.documentId);
      else rowsByCollection.set(row.collectionId, new Set([row.documentId]));
    }
    for (const collection of collections) {
      const ids = new Set<string>(rowsByCollection.get(collection.id) ?? []);
      for (const document of liveDocuments) {
        if (document.collection && document.collection === collection.name) {
          ids.add(document.id);
        }
      }
      result.set(
        collection.id,
        sortByTitle(liveDocuments.filter((document) => ids.has(document.id))),
      );
    }
    return result;
  }, [collections, collectionDocuments, liveDocuments]);

  const selectedCollectionList = useMemo(
    () => collections.filter((collection) => selectedCollectionIds.has(collection.id)),
    [collections, selectedCollectionIds],
  );
  const selectedCollectionCount = selectedCollectionList.length;
  const selectedItemCount = selectedDocs.length + selectedCollectionCount;
  const nothingSelected = selectedItemCount === 0;
  const notesTotal = liveDocuments.filter((document) => document.format === 'markdown').length;
  const documentsTotal = liveDocuments.length - notesTotal;

  const filteredDocs = useMemo(() => {
    const query = filterQuery.trim().toLowerCase();
    return liveDocuments.filter((document) => {
      if (formatFilter === 'note' && document.format !== 'markdown') return false;
      if (formatFilter === 'document' && document.format === 'markdown') return false;
      if (!query) return true;
      const haystack = [
        document.title,
        document.author,
        document.description ?? '',
        document.collection ?? '',
        ...(document.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [liveDocuments, formatFilter, filterQuery]);

  const filteredNotes = useMemo(
    () => sortByTitle(filteredDocs.filter((document) => document.format === 'markdown')),
    [filteredDocs],
  );
  const filteredDocuments = useMemo(
    () => sortByTitle(filteredDocs.filter((document) => document.format !== 'markdown')),
    [filteredDocs],
  );

  const estimate = useMemo(() => estimatedExport(selectedDocs), [selectedDocs]);
  const selectedNotesCount = selectedDocs.filter((document) => document.format === 'markdown').length;
  const selectedDocumentsCount = selectedDocs.length - selectedNotesCount;

  useEffect(() => {
    return () => {
      previewSessionRef.current?.dispose();
      previewSessionRef.current = null;
    };
  }, []);

  const previewOpen = preview !== null;
  useEffect(() => {
    if (!previewOpen) return;
    const onMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (!data || typeof data !== 'object') return;
      const record = data as Record<string, unknown>;
      if (record.source !== 'goosh-preview' || record.type !== 'navigate') return;
      const requested = typeof record.path === 'string' ? record.path : '';
      const hash = typeof record.hash === 'string' ? record.hash : '';
      setPreview((current) => {
        if (!current) return current;
        const known = current.session.paths();
        const nextPath = known.includes(requested) ? requested : '404.html';
        return { ...current, pagePath: nextPath, hash, navId: current.navId + 1 };
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [previewOpen]);

  const toggleDocument = (id: string) => {
    setSelectedDocIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const setDocumentsSelected = (ids: string[], selected: boolean) => {
    setSelectedDocIds((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const toggleCollection = (id: string) => {
    setSelectedCollectionIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectCollectionMembers = (collectionId: string) => {
    const members = collectionMembers.get(collectionId) ?? [];
    setDocumentsSelected(
      members.map((document) => document.id),
      true,
    );
    setSelectedCollectionIds((previous) => {
      const next = new Set(previous);
      next.add(collectionId);
      return next;
    });
  };

  const clearSelection = () => {
    setSelectedDocIds(new Set());
    setSelectedCollectionIds(new Set());
    setResult(null);
    setWarnings([]);
    setError(null);
  };

  const closePreview = () => {
    previewSessionRef.current?.dispose();
    previewSessionRef.current = null;
    setPreview(null);
  };

  const handlePreviewLoad = () => {
    if (!preview || !preview.hash) return;
    iframeRef.current?.contentWindow?.postMessage(
      { source: 'goosh-preview', type: 'scroll', hash: preview.hash },
      '*',
    );
  };

  const runAction = async (action: ActionKind) => {
    if (busy) return;
    if (nothingSelected) return;
    setLastAction(action);
    setError(null);
    setWarnings([]);
    setResult(null);
    setBusy('building');
    setProgress('Preparing your selection…');
    try {
      await yieldToUi();
      const input = await loadStaticSiteInput({
        selectedDocumentIds: [...selectedDocIds],
        selectedCollectionIds: [...selectedCollectionIds],
        documents,
        collections,
        collectionDocuments,
        siteTitle: siteTitle.trim() || undefined,
        description: siteDescription.trim() || undefined,
        onProgress: (loaded, total) =>
          setProgress(
            total > 0
              ? `Reading selected content (${loaded} of ${total})…`
              : 'Reading selected content…',
          ),
      });
      setProgress('Building pages, search index and images…');
      await yieldToUi();
      const site = buildStaticSite(input);
      setWarnings(site.warnings);

      if (action === 'preview') {
        const session = createStaticSitePreview(site);
        previewSessionRef.current?.dispose();
        previewSessionRef.current = session;
        setPreview({ session, pagePath: 'index.html', hash: '', navId: 0 });
        setResult({ kind: 'preview', site });
        setBusy(null);
        setProgress('');
        return;
      }

      if (action === 'zip') {
        setBusy('zipping');
        setProgress('Packing and preparing the download…');
        await yieldToUi();
        const fileName = await downloadStaticSiteZip(site);
        setResult({ kind: 'zip', site, fileName });
        return;
      }

      if (!desktop) {
        setError(
          'Saving to a folder is only available in the desktop app. Use Download ZIP on the web.',
        );
        return;
      }
      setBusy('folder');
      setProgress('Choose a folder in the dialog…');
      await yieldToUi();
      const outcome = await exportStaticSiteToFolderNative(
        toPublishFilePayloads(site),
      );
      if (outcome.status === 'saved') {
        setResult({
          kind: 'folder',
          site,
          directory: outcome.directory,
          fileCount: outcome.fileCount,
          totalBytes: outcome.totalBytes,
        });
      } else if (outcome.status === 'cancelled') {
        setWarnings([]);
        setProgress('Folder export cancelled.');
      } else {
        setError(
          'Saving to a folder is only available in the desktop app. Use Download ZIP on the web.',
        );
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not build the site. Try again.',
      );
    } finally {
      setBusy(null);
    }
  };

  const renderGroup = (
    key: string,
    heading: string,
    items: Document[],
    groupLabel: string,
  ): ReactNode => {
    const shownIds = items.map((document) => document.id);
    const selectedShown = shownIds.filter((id) => selectedDocIds.has(id)).length;
    if (items.length === 0) return null;
    return (
      <section
        key={key}
        className="publish-group"
        aria-labelledby={`publish-group-${key}`}
      >
        <div className="publish-group-head">
          <h3 id={`publish-group-${key}`} className="publish-group-title">
            {heading}{' '}
            <span className="muted small">
              {selectedShown} of {items.length} selected
            </span>
          </h3>
          <div className="publish-group-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setDocumentsSelected(shownIds, true)}
              aria-label={`Select all shown ${groupLabel}`}
            >
              Select all shown
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setDocumentsSelected(shownIds, false)}
              aria-label={`Clear shown ${groupLabel}`}
            >
              Clear shown
            </button>
          </div>
        </div>
        <ul className="publish-list" role="list">
          {items.map((document) => {
            const checked = selectedDocIds.has(document.id);
            const context = contextBits(document);
            return (
              <li key={document.id} className="publish-list-item">
                <label className={`publish-check ${checked ? 'is-checked' : ''}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleDocument(document.id)}
                  />
                  <span className="publish-check-copy">
                    <span className="publish-item-title">
                      {displayTitle(document)}
                    </span>
                    <span className="publish-item-meta">
                      <FormatBadge format={document.format} />
                      {context.length > 0 ? (
                        <span className="publish-item-context">
                          {context.join(' · ')}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </section>
    );
  };

  const emptyLibrary = liveDocuments.length === 0 && collections.length === 0;

  return (
    <div className="page publish-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Publish a static site</h1>
          <p className="page-subtitle">
            Choose notes, documents, and collections to export as a
            self-contained website. Anyone can host it on any static host;
            guests need no Goosh account.
          </p>
        </div>
        <div className="empty-actions">
          <Link to="/library" className="btn btn-ghost btn-sm">
            <Icon name="library" size={16} />
            Library
          </Link>
        </div>
      </div>

      <section className="publish-privacy" aria-label="What is included in an export">
        <Icon name="info" size={18} />
        <div>
          <strong>Only what you select is included.</strong>
          <p>
            Exported pages contain selected titles, text, tags and referenced
            images. Highlights, annotations, reading positions, study data,
            settings, backups, API keys and other local paths never leave this
            device. Everything is built locally with no account, server, or
            network connection. Anyone with the exported site can read it.
          </p>
        </div>
      </section>

      {emptyLibrary ? (
        <div className="empty-state">
          <Icon name="upload" size={28} />
          <h2>Nothing to publish yet</h2>
          <p>
            Add a note or import a PDF, Markdown, text, HTML, EPUB, DOCX or
            image document first, then return here to choose what to share.
          </p>
          <div className="empty-actions">
            <Link to="/import" className="btn btn-primary">
              <Icon name="plus" size={16} />
              Import &amp; capture
            </Link>
            <Link to="/library" className="btn btn-tonal">
              Open Library
            </Link>
          </div>
        </div>
      ) : (
        <div className="publish-layout">
          <div className="publish-panel">
            <section className="publish-section" aria-labelledby="publish-selection-heading">
              <div className="publish-section-head">
                <div>
                  <h2 className="section-title" id="publish-selection-heading">
                    Choose what to publish
                  </h2>
                  <p className="muted small">
                    {liveDocuments.length} item{liveDocuments.length === 1 ? '' : 's'} in
                    your library · {notesTotal} note{notesTotal === 1 ? '' : 's'} ·{' '}
                    {documentsTotal} document{documentsTotal === 1 ? '' : 's'}
                  </p>
                </div>
                {selectedDocIds.size > 0 || selectedCollectionIds.size > 0 ? (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={clearSelection}
                  >
                    Clear selection
                  </button>
                ) : null}
              </div>

              <div className="publish-selection-toolbar">
                <label className="publish-filter-field" htmlFor="publish-filter">
                  <span className="sr-only">Filter by title, author, tag or collection</span>
                  <Icon name="search" size={16} />
                  <input
                    id="publish-filter"
                    name="publishFilter"
                    type="search"
                    value={filterQuery}
                    onChange={(event) => setFilterQuery(event.target.value)}
                    placeholder="Filter by title, author, tag or collection"
                  />
                </label>
                <div
                  className="publish-filter-chips"
                  role="group"
                  aria-label="Filter by kind"
                >
                  {(
                    [
                      ['all', 'All'],
                      ['note', 'Notes'],
                      ['document', 'Documents'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className="chip chip-sm"
                      aria-pressed={formatFilter === value}
                      onClick={() => setFormatFilter(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredDocs.length === 0 ? (
                <p className="publish-none" role="status">
                  No notes or documents match your filter.{' '}
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      setFilterQuery('');
                      setFormatFilter('all');
                    }}
                  >
                    Clear filter
                  </button>
                </p>
              ) : (
                <>
                  {renderGroup('notes', 'Notes', filteredNotes, 'notes')}
                  {renderGroup('documents', 'Documents', filteredDocuments, 'documents')}
                </>
              )}
            </section>

            {collections.length > 0 ? (
              <section className="publish-section" aria-labelledby="publish-collections-heading">
                <div className="publish-section-head">
                  <div>
                    <h2 className="section-title" id="publish-collections-heading">
                      Collections
                    </h2>
                    <p className="muted small">
                      A selected collection adds its own landing page. Its
                      member documents are included only if you select them too.
                    </p>
                  </div>
                </div>
                <ul className="publish-list" role="list">
                  {collections.map((collection) => {
                    const members = collectionMembers.get(collection.id) ?? [];
                    const memberIds = members.map((document) => document.id);
                    const selectedMembers = memberIds.filter((id) =>
                      selectedDocIds.has(id),
                    ).length;
                    const allMembersSelected =
                      memberIds.length > 0 && selectedMembers === memberIds.length;
                    const checked = selectedCollectionIds.has(collection.id);
                    return (
                      <li key={collection.id} className="publish-list-item publish-collection-row">
                        <label className={`publish-check ${checked ? 'is-checked' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCollection(collection.id)}
                          />
                          <span className="publish-check-copy">
                            <span className="publish-item-title">{collection.name}</span>
                            <span className="publish-item-meta">
                              <span className="muted small">
                                {selectedMembers} of {memberIds.length} member document
                                {memberIds.length === 1 ? '' : 's'} selected
                              </span>
                            </span>
                          </span>
                        </label>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={memberIds.length === 0 || allMembersSelected}
                          onClick={() => selectCollectionMembers(collection.id)}
                          aria-label={
                            allMembersSelected
                              ? `All members of ${collection.name} are selected`
                              : `Select all ${memberIds.length} members of ${collection.name}`
                          }
                        >
                          {memberIds.length === 0
                            ? 'No members'
                            : allMembersSelected
                              ? 'All members selected'
                              : `Select all ${memberIds.length} member${memberIds.length === 1 ? '' : 's'}`}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            <section className="publish-section" aria-labelledby="publish-site-heading">
              <div className="publish-section-head">
                <div>
                  <h2 className="section-title" id="publish-site-heading">
                    Site details
                  </h2>
                  <p className="muted small">
                    Shown in the exported header, home page and page titles.
                  </p>
                </div>
              </div>
              <div className="publish-fields">
                <label className="field-label" htmlFor="publish-site-title">
                  Site title
                  <span className="field-hint">Leave blank to use “My knowledge site”.</span>
                </label>
                <div className="field">
                  <input
                    id="publish-site-title"
                    name="siteTitle"
                    type="text"
                    value={siteTitle}
                    maxLength={120}
                    placeholder="My knowledge site"
                    onChange={(event) => setSiteTitle(event.target.value)}
                  />
                </div>
                <label className="field-label" htmlFor="publish-site-description">
                  Description
                  <span className="field-hint">Optional short summary for the home page and meta tags.</span>
                </label>
                <div className="field">
                  <textarea
                    id="publish-site-description"
                    name="siteDescription"
                    rows={3}
                    value={siteDescription}
                    maxLength={400}
                    placeholder="Selected notes and documents worth sharing."
                    onChange={(event) => setSiteDescription(event.target.value)}
                  />
                </div>
              </div>
            </section>
          </div>

          <aside className="publish-side" aria-label="Export summary and actions">
            <section className="card publish-summary-card" aria-labelledby="publish-summary-heading">
              <h2 className="section-title" id="publish-summary-heading">
                Export summary
              </h2>
              <dl className="publish-summary-list">
                <div>
                  <dt>Selected items</dt>
                  <dd>
                    {selectedItemCount}
                    <span className="muted small">
                      {' '}
                      of {liveDocuments.length + collections.length}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>Notes</dt>
                  <dd>{selectedNotesCount}</dd>
                </div>
                <div>
                  <dt>Documents</dt>
                  <dd>{selectedDocumentsCount}</dd>
                </div>
                <div>
                  <dt>Collection pages</dt>
                  <dd>{selectedCollectionCount}</dd>
                </div>
                <div>
                  <dt>Estimated images</dt>
                  <dd>{estimate.assets}</dd>
                </div>
                <div>
                  <dt>Estimated size</dt>
                  <dd>≈ {formatBytes(estimate.bytes)}</dd>
                </div>
              </dl>
              <p className="muted small publish-summary-note">
                Exact page, file and image counts appear after the site is
                built. Preview and downloads always reflect exactly the
                selected items.
              </p>
            </section>

            <section className="card publish-actions-card" aria-labelledby="publish-actions-heading">
              <h2 className="section-title" id="publish-actions-heading">
                Preview and export
              </h2>
              <div
                className="publish-actions-row"
                aria-busy={busy !== null}
              >
                <button
                  type="button"
                  className="btn btn-tonal"
                  disabled={busy !== null || nothingSelected}
                  onClick={() => void runAction('preview')}
                >
                  <Icon name="book-open" size={16} />
                  Preview
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy !== null || nothingSelected}
                  onClick={() => void runAction('zip')}
                >
                  <Icon name="upload" size={16} />
                  {busy === 'zipping' ? 'Preparing ZIP…' : 'Download ZIP'}
                </button>
                {desktop ? (
                  <button
                    type="button"
                    className="btn btn-tonal"
                    disabled={busy !== null || nothingSelected}
                    onClick={() => void runAction('folder')}
                  >
                    <Icon name="grid" size={16} />
                    {busy === 'folder' ? 'Saving…' : 'Save to folder'}
                  </button>
                ) : null}
              </div>
              {!desktop ? (
                <p className="muted small">
                  Save to folder is available in the desktop app. On the web,
                  download the ZIP and unpack it anywhere.
                </p>
              ) : null}
              <p className="muted small" role="status" aria-live="polite">
                {busy
                  ? progress || 'Building your site…'
                  : nothingSelected
                    ? 'Select at least one note, document, or collection to publish.'
                    : 'Everything runs on this device. No account or network connection is needed.'}
              </p>

              {error ? (
                <div className="publish-error" role="alert">
                  <p>{error}</p>
                  {lastAction ? (
                    <button
                      type="button"
                      className="btn btn-tonal btn-sm"
                      disabled={busy !== null}
                      onClick={() => void runAction(lastAction)}
                    >
                      Try again
                    </button>
                  ) : null}
                </div>
              ) : null}

              {warnings.length > 0 ? (
                <div className="publish-warnings" role="status">
                  <h3>Included with warnings</h3>
                  <ul>
                    {warnings.map((warning, index) => (
                      <li key={`${warning.code}-${index}`}>{warning.message}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {result ? (
                <div className="publish-result" role="status">
                  {result.kind === 'preview' ? (
                    <>
                      <p>
                        <strong>Preview opened in a sandboxed frame.</strong>
                      </p>
                      <p className="muted small">
                        {result.site.stats.fileCount} generated files ·{' '}
                        {result.site.stats.pageCount} HTML pages ·{' '}
                        {formatBytes(result.site.stats.totalBytes)}
                      </p>
                    </>
                  ) : null}
                  {result.kind === 'zip' ? (
                    <>
                      <p>
                        <strong>Downloaded {result.fileName}</strong>
                      </p>
                      <p className="muted small">
                        {result.site.stats.fileCount} files ·{' '}
                        {result.site.stats.pageCount} HTML pages ·{' '}
                        {result.site.stats.assetCount} image asset
                        {result.site.stats.assetCount === 1 ? '' : 's'} ·{' '}
                        {formatBytes(result.site.stats.totalBytes)} · unzip and host
                        anywhere, or open index.html from disk.
                      </p>
                    </>
                  ) : null}
                  {result.kind === 'folder' ? (
                    <>
                      <p>
                        <strong>Saved to {result.directory}</strong>
                      </p>
                      <p className="muted small">
                        {result.fileCount} files · {formatBytes(result.totalBytes ?? 0)}{' '}
                        written. Open index.html from that folder or upload it to any
                        static host.
                      </p>
                    </>
                  ) : null}
                </div>
              ) : null}
            </section>
          </aside>
        </div>
      )}

      <Modal open={preview !== null} onClose={closePreview} title="Site preview">
        <div className="publish-preview">
          <p className="muted small">
            Sandboxed preview of the exact generated site. It runs offline with
            no access to your library, settings, or accounts.
          </p>
          {preview ? (
            <iframe
              key={`${preview.pagePath}-${preview.navId}`}
              ref={iframeRef}
              className="publish-preview-frame"
              title="Exported static site preview"
              sandbox="allow-scripts"
              srcDoc={preview.session.pageFor(preview.pagePath)}
              onLoad={handlePreviewLoad}
            />
          ) : null}
          <div className="modal-actions">
            <button type="button" className="btn btn-primary" onClick={closePreview}>
              Close preview
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default PublishPage;
