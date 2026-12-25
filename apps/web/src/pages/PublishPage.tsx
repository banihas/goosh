import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { Link } from 'react-router-dom';
import type { Document } from '../types';
import { useAppStore } from '../state/store';
import { listSharedNoteCaches } from '../lib/collab/localStore';
import {
  buildHostedPublishPayload,
  buildStaticSite,
  downloadStaticSiteZip,
  getHostedPublishingGateway,
  hostedPublishingAvailability,
  hostedPublishingErrorMessage,
  loadStaticSiteInput,
  rebuildHostedPublication,
  syncHostedPublications,
  toPublishFilePayloads,
  type HostedLibrarySnapshot,
  type HostedMemberLink,
  type HostedPublication,
  type HostedSyncReport,
  type HostedVisibility,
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
type PublishTab = 'static' | 'hosted';

const VISIBILITY_OPTIONS: Array<{
  value: HostedVisibility;
  label: string;
  hint: string;
  badge: string;
}> = [
  {
    value: 'public',
    label: 'Public — anyone with link & search engines',
    hint: 'Anyone with the URL can read it, and search engines may index it.',
    badge: 'Public',
  },
  {
    value: 'unlisted',
    label: 'Unlisted — anyone with link, hidden from search engines',
    hint: 'Anyone with the URL can read it, but pages ask search engines not to index them.',
    badge: 'Unlisted',
  },
  {
    value: 'password',
    label: 'Password protected',
    hint: 'Visitors must enter a password you set before any page or file is shown.',
    badge: 'Password',
  },
  {
    value: 'members',
    label: 'Workspace members only',
    hint: 'Only people with a short-lived member link generated from your signed-in workspace can view it.',
    badge: 'Members',
  },
];

function visibilityOption(value: HostedVisibility) {
  return VISIBILITY_OPTIONS.find((option) => option.value === value) ?? VISIBILITY_OPTIONS[1];
}

function formatPublishedDate(timestamp: number | null): string {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the selection fallback
  }
  try {
    if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
      return false;
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

interface HostedRowStatus {
  state: 'rebuilding' | 'rebuilt' | 'needs_source' | 'error';
  message: string;
}

interface HostedSuccess {
  title: string;
  url: string;
  version: number;
}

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
      const contentLength =
        document.content !== undefined ? content.length : Math.max(0, document.sizeBytes ?? 0);
      bytes += contentLength * 2 + 700;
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
  const syncUi = useAppStore((s) => s.syncUi);

  const [selectedDocIds, setSelectedDocIds] = useState<Set<string>>(() => new Set());
  const [selectedCollectionIds, setSelectedCollectionIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [sharedNotes, setSharedNotes] = useState<
    Awaited<ReturnType<typeof listSharedNoteCaches>>
  >([]);
  const [selectedSharedIds, setSelectedSharedIds] = useState<Set<string>>(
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
  const [tab, setTab] = useState<PublishTab>('static');
  const [hostedSlug, setHostedSlug] = useState('');
  const [hostedVisibility, setHostedVisibility] = useState<HostedVisibility>('unlisted');
  const [hostedPassword, setHostedPassword] = useState('');
  const [hostedBusy, setHostedBusy] = useState<null | 'building' | 'publishing'>(null);
  const [hostedProgress, setHostedProgress] = useState('');
  const [hostedPublishError, setHostedPublishError] = useState<string | null>(null);
  const [hostedSuccess, setHostedSuccess] = useState<HostedSuccess | null>(null);
  const [hostedWarnings, setHostedWarnings] = useState<StaticSiteWarning[]>([]);
  const [hostedPublications, setHostedPublications] = useState<HostedPublication[]>([]);
  const [hostedLoading, setHostedLoading] = useState(false);
  const [hostedError, setHostedError] = useState<string | null>(null);
  const [hostedRowStatus, setHostedRowStatus] = useState<Record<string, HostedRowStatus>>({});
  const [hostedNotice, setHostedNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [versionsPub, setVersionsPub] = useState<HostedPublication | null>(null);
  const [versionsBusy, setVersionsBusy] = useState<number | null>(null);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [editPub, setEditPub] = useState<HostedPublication | null>(null);
  const [editVisibility, setEditVisibility] = useState<HostedVisibility>('unlisted');
  const [editPassword, setEditPassword] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [unpublishPub, setUnpublishPub] = useState<HostedPublication | null>(null);
  const [unpublishBusy, setUnpublishBusy] = useState(false);
  const [unpublishError, setUnpublishError] = useState<string | null>(null);
  const [memberLink, setMemberLink] = useState<{
    publicationId: string;
    link: HostedMemberLink;
  } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const previewSessionRef = useRef<StaticSitePreviewSession | null>(null);
  const mountedRef = useRef(true);
  const hostedRunRef = useRef(0);
  const hostedSnapshotRef = useRef<HostedLibrarySnapshot>({
    documents: [],
    collections: [],
    collectionDocuments: [],
  });
  hostedSnapshotRef.current = {
    documents,
    collections,
    collectionDocuments,
  };
  const availability = useMemo(
    () =>
      hostedPublishingAvailability({
        configured: syncUi.configured,
        hostedCloud: syncUi.hostedCloud,
        signedIn: syncUi.signedIn,
        entitlement: syncUi.entitlement,
      }),
    [syncUi.configured, syncUi.hostedCloud, syncUi.signedIn, syncUi.entitlement],
  );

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
  const selectedSharedNotes = useMemo(
    () =>
      sharedNotes
        .filter((note) => selectedSharedIds.has(note.id))
        .map((note) => ({
          id: note.id,
          workspaceId: note.workspaceId,
          workspaceName: note.workspaceName,
          title: note.title,
          markdown: note.markdown,
          updatedAt: note.updatedAt,
        })),
    [sharedNotes, selectedSharedIds],
  );
  const selectedSharedCount = selectedSharedNotes.length;
  const selectedItemCount =
    selectedDocs.length + selectedCollectionCount + selectedSharedCount;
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
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewSessionRef.current?.dispose();
      previewSessionRef.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void listSharedNoteCaches()
      .then((rows) => {
        if (!cancelled) setSharedNotes(rows);
      })
      .catch(() => {
        if (!cancelled) setSharedNotes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [syncUi.signedIn]);

  const applyHostedReport = (report: HostedSyncReport) => {
    setHostedPublications(report.publications);
    const next: Record<string, HostedRowStatus> = {};
    for (const id of report.rebuilt) {
      next[id] = { state: 'rebuilt', message: 'Rebuilt from your current library.' };
    }
    for (const id of report.needsSource) {
      next[id] = {
        state: 'needs_source',
        message: 'Needs rebuild on a device with the source files.',
      };
    }
    for (const [id, message] of Object.entries(report.errors)) {
      next[id] = { state: 'error', message };
    }
    setHostedRowStatus(next);
    if (report.rebuilt.length > 0) {
      setHostedNotice(
        `Rebuilt ${report.rebuilt.length} publication${report.rebuilt.length === 1 ? '' : 's'} from synced changes.`,
      );
    }
  };

  const refreshHosted = async () => {
    if (!availability.available) return;
    const run = ++hostedRunRef.current;
    setHostedLoading(true);
    setHostedError(null);
    try {
      const report = await syncHostedPublications(hostedSnapshotRef.current);
      if (!mountedRef.current || hostedRunRef.current !== run) return;
      applyHostedReport(report);
    } catch (error) {
      if (mountedRef.current && hostedRunRef.current === run) {
        setHostedError(hostedPublishingErrorMessage(error));
      }
    } finally {
      if (mountedRef.current && hostedRunRef.current === run) {
        setHostedLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!availability.available) {
      setHostedPublications([]);
      setHostedRowStatus({});
      setHostedLoading(false);
      setHostedNotice(null);
      return;
    }
    void refreshHosted();
    // Refresh hosted publications (and rebuild dirty ones) when the signed-in
    // entitlement or backend becomes available on page load.
  }, [
    availability.available,
    availability.reason,
    syncUi.configured,
    syncUi.signedIn,
    syncUi.hostedCloud,
    syncUi.entitlement?.syncEnabled,
  ]);

  const buildHostedSiteForSelection = async (
    onProgress: (message: string) => void,
  ): Promise<StaticSite> => {
    onProgress('Preparing your selection…');
    await yieldToUi();
    const input = await loadStaticSiteInput({
      selectedDocumentIds: [...selectedDocIds],
      selectedCollectionIds: [...selectedCollectionIds],
      selectedSharedNoteIds: [...selectedSharedIds],
      sharedNotes: selectedSharedNotes,
      documents,
      collections,
      collectionDocuments,
      siteTitle: siteTitle.trim() || undefined,
      description: siteDescription.trim() || undefined,
      onProgress: (loaded, total) =>
        onProgress(
          total > 0
            ? `Reading selected content (${loaded} of ${total})…`
            : 'Reading selected content…',
        ),
    });
    onProgress('Building pages, search index and images…');
    await yieldToUi();
    return buildStaticSite(input);
  };

  const runHostedPreview = async () => {
    if (hostedBusy || nothingSelected) return;
    setHostedPublishError(null);
    setHostedWarnings([]);
    setHostedBusy('building');
    try {
      const site = await buildHostedSiteForSelection(setHostedProgress);
      if (!mountedRef.current) return;
      setHostedWarnings(site.warnings);
      const session = createStaticSitePreview(site);
      previewSessionRef.current?.dispose();
      previewSessionRef.current = session;
      setPreview({ session, pagePath: 'index.html', hash: '', navId: 0 });
    } catch (caught) {
      if (mountedRef.current) {
        setHostedPublishError(
          caught instanceof Error
            ? caught.message
            : 'Could not build the preview. Try again.',
        );
      }
    } finally {
      if (mountedRef.current) {
        setHostedBusy(null);
        setHostedProgress('');
      }
    }
  };

  const runHostedPublish = async () => {
    if (!availability.available || hostedBusy || nothingSelected) return;
    setHostedPublishError(null);
    setHostedSuccess(null);
    setHostedWarnings([]);
    if (hostedVisibility === 'password') {
      if (!hostedPassword) {
        setHostedPublishError(
          'Enter a password (8–72 characters) for password-protected publishing.',
        );
        return;
      }
      if (hostedPassword.length < 8 || hostedPassword.length > 72) {
        setHostedPublishError('Passwords must be 8–72 characters.');
        return;
      }
    }
    setHostedBusy('publishing');
    setHostedProgress('Building your site locally…');
    try {
      const site = await buildHostedSiteForSelection(setHostedProgress);
      if (!mountedRef.current) return;
      setHostedWarnings(site.warnings);
      setHostedProgress('Uploading selected pages to your Goosh workspace…');
      const payload = buildHostedPublishPayload({
        site,
        title: siteTitle.trim() || site.manifest.title,
        description: siteDescription.trim() || site.manifest.description,
        slug: hostedSlug.trim() || undefined,
        visibility: hostedVisibility,
        password: hostedVisibility === 'password' ? hostedPassword : undefined,
        sourceDocumentIds: [...selectedDocIds],
        sourceCollectionIds: [...selectedCollectionIds],
      });
      const result = await getHostedPublishingGateway().publish(payload);
      if (!mountedRef.current) return;
      setHostedPublications((previous) => [
        result.publication,
        ...previous.filter((publication) => publication.id !== result.publication.id),
      ]);
      setHostedSuccess({
        title: result.publication.title,
        url: result.publicUrl,
        version: result.version,
      });
      setHostedPassword('');
      setHostedSlug('');
      setHostedRowStatus((previous) => {
        const next = { ...previous };
        delete next[result.publication.id];
        return next;
      });
    } catch (caught) {
      if (mountedRef.current) {
        setHostedPublishError(hostedPublishingErrorMessage(caught));
      }
    } finally {
      if (mountedRef.current) {
        setHostedBusy(null);
        setHostedProgress('');
      }
    }
  };

  const handleHostedRebuild = async (publication: HostedPublication) => {
    if (hostedRowStatus[publication.id]?.state === 'rebuilding') return;
    setHostedRowStatus((previous) => ({
      ...previous,
      [publication.id]: {
        state: 'rebuilding',
        message: 'Rebuilding from your current library…',
      },
    }));
    const outcome = await rebuildHostedPublication(
      publication,
      hostedSnapshotRef.current,
    );
    if (!mountedRef.current) return;
    if (outcome.ok) {
      setHostedPublications((previous) =>
        previous.map((item) =>
          item.id === publication.id ? outcome.result.publication : item,
        ),
      );
      setHostedRowStatus((previous) => ({
        ...previous,
        [publication.id]: {
          state: 'rebuilt',
          message: `Rebuilt as version ${outcome.result.version}.`,
        },
      }));
      setHostedNotice(
        `Rebuilt ${outcome.result.publication.title} as version ${outcome.result.version}.`,
      );
      return;
    }
    setHostedRowStatus((previous) => ({
      ...previous,
      [publication.id]: {
        state: outcome.reason === 'missing_sources' ? 'needs_source' : 'error',
        message: outcome.message,
      },
    }));
  };

  const handleRollback = async (publication: HostedPublication, version: number) => {
    if (versionsBusy !== null) return;
    setVersionsBusy(version);
    setVersionsError(null);
    try {
      const result = await getHostedPublishingGateway().rollback(publication.id, version);
      if (!mountedRef.current) return;
      setHostedPublications((previous) =>
        previous.map((item) =>
          item.id === publication.id ? result.publication : item,
        ),
      );
      setVersionsPub(result.publication);
      setHostedRowStatus((previous) => {
        const next = { ...previous };
        delete next[publication.id];
        return next;
      });
      setHostedNotice(
        `Rolled back ${result.publication.title} to version ${result.version}.`,
      );
    } catch (error) {
      if (mountedRef.current) setVersionsError(hostedPublishingErrorMessage(error));
    } finally {
      if (mountedRef.current) setVersionsBusy(null);
    }
  };

  const openEdit = (publication: HostedPublication) => {
    setEditPub(publication);
    setEditVisibility(publication.visibility);
    setEditPassword('');
    setEditError(null);
  };

  const handleEditSave = async () => {
    if (!editPub || editBusy) return;
    if (editVisibility === 'password') {
      if (!editPub.hasPassword && !editPassword) {
        setEditError(
          'Enter a password (8–72 characters) for password-protected publishing.',
        );
        return;
      }
      if (editPassword && (editPassword.length < 8 || editPassword.length > 72)) {
        setEditError('Passwords must be 8–72 characters.');
        return;
      }
    }
    setEditBusy(true);
    setEditError(null);
    try {
      const result = await getHostedPublishingGateway().update({
        publicationId: editPub.id,
        visibility: editVisibility,
        ...(editVisibility === 'password' && editPassword
          ? { password: editPassword }
          : {}),
      });
      if (!mountedRef.current) return;
      setHostedPublications((previous) =>
        previous.map((item) => (item.id === editPub.id ? result.publication : item)),
      );
      if (
        memberLink?.publicationId === editPub.id &&
        result.publication.visibility !== 'members'
      ) {
        setMemberLink(null);
      }
      setEditPub(null);
      setEditPassword('');
      setHostedNotice(`Updated visibility for ${result.publication.title}.`);
    } catch (error) {
      if (mountedRef.current) setEditError(hostedPublishingErrorMessage(error));
    } finally {
      if (mountedRef.current) setEditBusy(false);
    }
  };

  const handleUnpublish = async () => {
    if (!unpublishPub || unpublishBusy) return;
    setUnpublishBusy(true);
    setUnpublishError(null);
    const removedId = unpublishPub.id;
    const title = unpublishPub.title;
    try {
      await getHostedPublishingGateway().unpublish(removedId);
      if (!mountedRef.current) return;
      setHostedPublications((previous) =>
        previous.filter((item) => item.id !== removedId),
      );
      setHostedRowStatus((previous) => {
        const next = { ...previous };
        delete next[removedId];
        return next;
      });
      if (memberLink?.publicationId === removedId) setMemberLink(null);
      if (versionsPub?.id === removedId) setVersionsPub(null);
      setUnpublishPub(null);
      setHostedNotice(`Unpublished ${title}. Its URL now returns 404.`);
    } catch (error) {
      if (mountedRef.current) setUnpublishError(hostedPublishingErrorMessage(error));
    } finally {
      if (mountedRef.current) setUnpublishBusy(false);
    }
  };

  const handleMemberLink = async (publication: HostedPublication) => {
    setHostedError(null);
    try {
      const link = await getHostedPublishingGateway().memberLink(publication.id);
      if (!mountedRef.current) return;
      setMemberLink({ publicationId: publication.id, link });
    } catch (error) {
      if (mountedRef.current) setHostedError(hostedPublishingErrorMessage(error));
    }
  };

  const handleCopy = async (key: string, text: string) => {
    const copied = await copyTextToClipboard(text);
    if (!mountedRef.current) return;
    if (!copied) {
      setHostedError('Could not copy automatically. Select the URL and copy it.');
      return;
    }
    setCopiedKey(key);
    window.setTimeout(() => {
      if (mountedRef.current) {
        setCopiedKey((current) => (current === key ? null : current));
      }
    }, 2000);
  };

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

  const toggleSharedNote = (id: string) => {
    setSelectedSharedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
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
    setSelectedSharedIds(new Set());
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
        selectedSharedNoteIds: [...selectedSharedIds],
        sharedNotes: selectedSharedNotes,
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

  const emptyLibrary =
    liveDocuments.length === 0 && collections.length === 0 && sharedNotes.length === 0;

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

      <div
        className="publish-tabs"
        role="tablist"
        aria-label="Publishing options"
        onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
          const tabs = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
          );
          const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
          if (index < 0) return;
          let nextIndex = index;
          if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
          else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
          else if (event.key === 'Home') nextIndex = 0;
          else if (event.key === 'End') nextIndex = tabs.length - 1;
          else return;
          event.preventDefault();
          tabs[nextIndex].focus();
          tabs[nextIndex].click();
        }}
      >
        <button
          type="button"
          role="tab"
          id="publish-tab-static"
          aria-selected={tab === 'static'}
          aria-controls="publish-panel-content"
          tabIndex={tab === 'static' ? 0 : -1}
          className={`publish-tab${tab === 'static' ? ' is-active' : ''}`}
          onClick={() => setTab('static')}
        >
          Download static site
        </button>
        <button
          type="button"
          role="tab"
          id="publish-tab-hosted"
          aria-selected={tab === 'hosted'}
          aria-controls="publish-panel-content"
          tabIndex={tab === 'hosted' ? 0 : -1}
          className={`publish-tab${tab === 'hosted' ? ' is-active' : ''}`}
          onClick={() => setTab('hosted')}
        >
          Hosted web <span className="publish-tab-note">Subscription</span>
        </button>
      </div>

      <div
        id="publish-panel-content"
        role="tabpanel"
        aria-labelledby={tab === 'static' ? 'publish-tab-static' : 'publish-tab-hosted'}
      >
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
        <>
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
                    {sharedNotes.length > 0
                      ? ` · ${sharedNotes.length} shared note${sharedNotes.length === 1 ? '' : 's'}`
                      : ''}
                  </p>
                </div>
                {selectedDocIds.size > 0 ||
                selectedCollectionIds.size > 0 ||
                selectedSharedIds.size > 0 ? (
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

            {sharedNotes.length > 0 ? (
              <section className="publish-section" aria-labelledby="publish-shared-heading">
                <div className="publish-section-head">
                  <div>
                    <h2 className="section-title" id="publish-shared-heading">
                      Shared notes
                    </h2>
                    <p className="muted small">
                      Accessible shared notes cached on this device. Static export
                      only — shared notes are never uploaded to hosted publishing
                      or written into your personal library, sync, or backup.
                    </p>
                  </div>
                </div>
                <ul className="publish-list" role="list">
                  {sharedNotes.map((note) => {
                    const checked = selectedSharedIds.has(note.id);
                    return (
                      <li key={note.id} className="publish-list-item">
                        <label className={`publish-check ${checked ? 'is-checked' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSharedNote(note.id)}
                          />
                          <span className="publish-check-copy">
                            <span className="publish-item-title">{note.title}</span>
                            <span className="publish-item-meta">
                              <span className="format-badge shared-badge">Shared</span>
                              <span className="publish-item-context">
                                {note.workspaceName}
                              </span>
                            </span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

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

            {tab === 'hosted' ? (
              <section
                className="publish-section publish-hosted-settings"
                aria-labelledby="hosted-settings-heading"
              >
                <div className="publish-section-head">
                  <div>
                    <h2 className="section-title" id="hosted-settings-heading">
                      Hosted web settings
                    </h2>
                    <p className="muted small">
                      Publish this selection to a Goosh URL with its own
                      visibility, versions, and unpublish control.
                    </p>
                  </div>
                </div>
                <div className="publish-fields">
                  <label className="field-label" htmlFor="hosted-slug">
                    URL slug
                    <span className="field-hint">
                      Optional lowercase letters, numbers and hyphens. Leave
                      blank to generate one (random for unlisted and password
                      sites).
                    </span>
                  </label>
                  <div className="field">
                    <input
                      id="hosted-slug"
                      name="hostedSlug"
                      type="text"
                      value={hostedSlug}
                      maxLength={64}
                      placeholder="my-notes"
                      autoCapitalize="none"
                      spellCheck={false}
                      onChange={(event) => setHostedSlug(event.target.value)}
                    />
                  </div>
                  <label className="field-label" htmlFor="hosted-visibility">
                    Who can view it
                  </label>
                  <div className="field">
                    <select
                      id="hosted-visibility"
                      name="hostedVisibility"
                      value={hostedVisibility}
                      aria-describedby="hosted-visibility-hint"
                      onChange={(event) => {
                        const next = event.target.value as HostedVisibility;
                        setHostedVisibility(next);
                        if (next !== 'password') setHostedPassword('');
                        setHostedSuccess(null);
                      }}
                    >
                      {VISIBILITY_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p
                    className="muted small publish-visibility-hint"
                    id="hosted-visibility-hint"
                  >
                    {visibilityOption(hostedVisibility).hint}
                  </p>
                  {hostedVisibility === 'password' ? (
                    <>
                      <label className="field-label" htmlFor="hosted-password">
                        Password
                        <span className="field-hint">
                          8–72 characters. Never shown again; visitors enter it
                          before any page is served.
                        </span>
                      </label>
                      <div className="field">
                        <input
                          id="hosted-password"
                          name="hostedPassword"
                          type="password"
                          autoComplete="new-password"
                          value={hostedPassword}
                          minLength={8}
                          maxLength={72}
                          required
                          aria-describedby="hosted-visibility-hint"
                          onChange={(event) => setHostedPassword(event.target.value)}
                        />
                      </div>
                    </>
                  ) : null}
                  <p className="publish-hosted-privacy">
                    Only the selected rendered pages and images are uploaded to
                    your Goosh workspace and served at the URL below. Original
                    files, highlights, settings, and unselected items are not
                    uploaded.
                  </p>
                </div>
              </section>
            ) : null}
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
                      of{' '}
                      {liveDocuments.length + collections.length + sharedNotes.length}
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

            {tab === 'static' ? (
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
            ) : (
              <section
                className="card publish-actions-card publish-hosted-card"
                aria-labelledby="hosted-actions-heading"
              >
                <h2 className="section-title" id="hosted-actions-heading">
                  Hosted web
                </h2>
                {!availability.available ? (
                  <div className="publish-hosted-unavailable">
                    <p>{availability.message}</p>
                    <div className="publish-hosted-unavailable-actions">
                      {availability.actionHref && availability.actionLabel ? (
                        <Link
                          to={availability.actionHref}
                          className="btn btn-primary btn-sm"
                        >
                          {availability.actionLabel}
                        </Link>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setTab('static')}
                      >
                        Download static site
                      </button>
                    </div>
                    <p className="muted small">
                      Local static export stays free and works offline on this
                      device.
                    </p>
                  </div>
                ) : (
                  <>
                    <p className="muted small">{availability.message}</p>
                    <div
                      className="publish-actions-row"
                      aria-busy={hostedBusy !== null}
                    >
                      <button
                        type="button"
                        className="btn btn-tonal"
                        disabled={hostedBusy !== null || nothingSelected}
                        onClick={() => void runHostedPreview()}
                      >
                        <Icon name="book-open" size={16} />
                        Preview
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={hostedBusy !== null || nothingSelected}
                        onClick={() => void runHostedPublish()}
                      >
                        <Icon name="upload" size={16} />
                        {hostedBusy === 'publishing'
                          ? 'Publishing…'
                          : 'Publish to web'}
                      </button>
                    </div>
                    <p className="muted small" role="status" aria-live="polite">
                      {hostedBusy
                        ? hostedProgress || 'Preparing your site…'
                        : nothingSelected
                          ? 'Select at least one note, document, or collection to publish.'
                          : 'Only the selected rendered pages and images are uploaded. Preview stays local.'}
                    </p>
                    {hostedPublishError ? (
                      <div className="publish-error" role="alert">
                        <p>{hostedPublishError}</p>
                      </div>
                    ) : null}
                    {hostedSuccess ? (
                      <div className="publish-result" role="status">
                        <p>
                          <strong>Published {hostedSuccess.title}</strong> (version{' '}
                          {hostedSuccess.version})
                        </p>
                        <p>
                          <a
                            href={hostedSuccess.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {hostedSuccess.url}
                          </a>
                        </p>
                        <p className="muted small">
                          Copy the URL to share, or manage visibility, versions,
                          and unpublishing below.
                        </p>
                      </div>
                    ) : null}
                    {hostedWarnings.length > 0 ? (
                      <div className="publish-warnings" role="status">
                        <h3>Included with warnings</h3>
                        <ul>
                          {hostedWarnings.map((warning, index) => (
                            <li key={`${warning.code}-${index}`}>{warning.message}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            )}
          </aside>
        </div>
        {tab === 'hosted' && availability.available ? (
          <section
            className="publish-section publish-hosted-list"
            aria-labelledby="hosted-list-heading"
          >
            <div className="publish-section-head">
              <div>
                <h2 className="section-title" id="hosted-list-heading">
                  Published sites
                </h2>
                <p className="muted small">
                  Hosted publications in your workspaces. Synced changes
                  rebuild automatically when their source pages are on this
                  device.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={hostedLoading || hostedBusy === 'publishing'}
                onClick={() => void refreshHosted()}
              >
                <Icon name="refresh" size={16} />
                {hostedLoading ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
            {hostedError ? (
              <div className="publish-error" role="alert">
                <p>{hostedError}</p>
              </div>
            ) : null}
            {hostedNotice ? (
              <p className="publish-result" role="status">
                {hostedNotice}
              </p>
            ) : null}
            {hostedLoading && hostedPublications.length === 0 ? (
              <p className="muted small" role="status">
                Loading publications…
              </p>
            ) : hostedPublications.length === 0 ? (
              <p className="muted small">
                No hosted publications yet. Choose your pages above and use
                Publish to web.
              </p>
            ) : (
              <ul className="publish-hosted-items" role="list">
                {hostedPublications.map((publication) => {
                  const status = hostedRowStatus[publication.id];
                  const activeVersion =
                    publication.versions.find((version) => version.active) ??
                    publication.versions.find(
                      (version) => version.version === publication.activeVersion,
                    );
                  const option = visibilityOption(publication.visibility);
                  const showMemberLink =
                    publication.visibility === 'members' &&
                    memberLink?.publicationId === publication.id;
                  return (
                    <li key={publication.id} className="publish-hosted-item">
                      <div className="publish-hosted-head">
                        <div className="publish-hosted-title-wrap">
                          <h3 className="publish-hosted-title">
                            {publication.title}
                          </h3>
                          <div className="publish-hosted-badges">
                            <span
                              className={`publish-visibility-badge is-${publication.visibility}`}
                            >
                              {option.badge}
                            </span>
                            <span className="muted small">
                              Version {publication.activeVersion}
                            </span>
                            {publication.dirty ? (
                              <span className="publish-status-pill is-warning">
                                {status?.state === 'needs_source'
                                  ? 'Needs rebuild on a device with the source files'
                                  : status?.state === 'rebuilding'
                                    ? 'Rebuilding…'
                                    : 'Needs rebuild after synced changes'}
                              </span>
                            ) : (
                              <span className="publish-status-pill is-ok">
                                Up to date
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="publish-hosted-url">
                          <a
                            href={publication.publicUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {publication.publicUrl}
                          </a>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            aria-label={`Copy URL for ${publication.title}`}
                            onClick={() =>
                              void handleCopy(`url:${publication.id}`, publication.publicUrl)
                            }
                          >
                            {copiedKey === `url:${publication.id}` ? 'Copied' : 'Copy URL'}
                          </button>
                        </div>
                      </div>
                      <p className="muted small publish-hosted-meta">
                        Last published {formatPublishedDate(publication.lastBuiltAt)}
                        {activeVersion
                          ? ` · ${activeVersion.fileCount} files · ${formatBytes(activeVersion.totalBytes)}`
                          : ''}
                        {publication.visibility === 'password' && publication.hasPassword
                          ? ' · Password required'
                          : ''}
                      </p>
                      {status ? (
                        <p
                          className={`publish-hosted-status is-${status.state}`}
                          role={status.state === 'error' ? 'alert' : 'status'}
                        >
                          {status.message}
                        </p>
                      ) : null}
                      {showMemberLink && memberLink ? (
                        <div className="publish-member-link">
                          <label
                            className="field-label"
                            htmlFor={`member-link-${publication.id}`}
                          >
                            Member link
                            <span className="field-hint">
                              Expires {formatPublishedDate(memberLink.link.expiresAt)}.
                              Anyone with this link can view the publication until
                              it expires.
                            </span>
                          </label>
                          <div className="publish-member-link-row">
                            <input
                              id={`member-link-${publication.id}`}
                              type="text"
                              readOnly
                              value={memberLink.link.url}
                              onFocus={(event) => event.target.select()}
                            />
                            <button
                              type="button"
                              className="btn btn-tonal btn-sm"
                              aria-label={`Copy member link for ${publication.title}`}
                              onClick={() =>
                                void handleCopy(
                                  `member:${publication.id}`,
                                  memberLink.link.url,
                                )
                              }
                            >
                              {copiedKey === `member:${publication.id}`
                                ? 'Copied'
                                : 'Copy link'}
                            </button>
                            <a
                              className="btn btn-ghost btn-sm"
                              href={memberLink.link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Open link
                            </a>
                          </div>
                          <p className="muted small">
                            Unpublishing this site revokes the link immediately.
                          </p>
                        </div>
                      ) : null}
                      <div className="publish-hosted-actions">
                        <a
                          className="btn btn-tonal btn-sm"
                          href={publication.publicUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Open
                        </a>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={status?.state === 'rebuilding'}
                          onClick={() => void handleHostedRebuild(publication)}
                        >
                          <Icon name="refresh" size={16} />
                          {status?.state === 'rebuilding' ? 'Rebuilding…' : 'Rebuild'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            setVersionsError(null);
                            setVersionsBusy(null);
                            setVersionsPub(publication);
                          }}
                        >
                          Versions
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => openEdit(publication)}
                        >
                          <Icon name="edit" size={16} />
                          Edit visibility/password
                        </button>
                        {publication.visibility === 'members' ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => void handleMemberLink(publication)}
                          >
                            Member link
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => {
                            setUnpublishError(null);
                            setUnpublishPub(publication);
                          }}
                        >
                          <Icon name="trash" size={16} />
                          Unpublish
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}
        </>
      )}
      {emptyLibrary && tab === 'hosted' ? (
        <section
          className="publish-section publish-hosted-empty"
          aria-labelledby="hosted-empty-heading"
        >
          <h2 className="section-title" id="hosted-empty-heading">
            {availability.available ? 'Hosted web' : 'Hosted web (subscription)'}
          </h2>
          {!availability.available ? (
            <>
              <p>{availability.message}</p>
              <div className="publish-hosted-unavailable-actions">
                {availability.actionHref && availability.actionLabel ? (
                  <Link
                    to={availability.actionHref}
                    className="btn btn-primary btn-sm"
                  >
                    {availability.actionLabel}
                  </Link>
                ) : null}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setTab('static')}
                >
                  Download static site
                </button>
              </div>
              <p className="muted small">
                Local static export stays free and works offline on this device.
              </p>
            </>
          ) : (
            <p className="muted small">
              Add a note or import a document first, then choose pages to
              publish to a Goosh URL.
            </p>
          )}
        </section>
      ) : null}
      </div>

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

      <Modal
        open={versionsPub !== null}
        onClose={() => {
          if (versionsBusy === null) setVersionsPub(null);
        }}
        title={versionsPub ? `Versions — ${versionsPub.title}` : 'Versions'}
      >
        {versionsPub ? (
          <div className="publish-versions">
            <p className="muted small">
              Every publish or rebuild creates an immutable snapshot. Rolling
              back switches the live URL to the version you choose.
            </p>
            {versionsError ? (
              <div className="publish-error" role="alert">
                <p>{versionsError}</p>
              </div>
            ) : null}
            <ul className="publish-versions-list" role="list">
              {versionsPub.versions.map((version) => (
                <li
                  key={version.version}
                  className={`publish-version-row${version.active ? ' is-active' : ''}`}
                >
                  <div>
                    <strong>Version {version.version}</strong>{' '}
                    {version.active ? (
                      <span className="publish-status-pill is-ok">Current</span>
                    ) : null}
                    <div className="muted small">
                      {formatPublishedDate(version.createdAt)} · {version.fileCount}{' '}
                      files · {formatBytes(version.totalBytes)}
                    </div>
                  </div>
                  {!version.active ? (
                    <button
                      type="button"
                      className="btn btn-tonal btn-sm"
                      disabled={versionsBusy !== null}
                      onClick={() => void handleRollback(versionsPub, version.version)}
                    >
                      {versionsBusy === version.version ? 'Rolling back…' : 'Roll back'}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
            {versionsPub.versions.length === 0 ? (
              <p className="muted small">No versions are available.</p>
            ) : null}
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={versionsBusy !== null}
                onClick={() => setVersionsPub(null)}
              >
                Close
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={editPub !== null}
        onClose={() => {
          if (!editBusy) setEditPub(null);
        }}
        title="Edit visibility and password"
      >
        {editPub ? (
          <div className="publish-edit-form">
            {editError ? (
              <div className="publish-error" role="alert">
                <p>{editError}</p>
              </div>
            ) : null}
            <label className="field-label" htmlFor="edit-hosted-visibility">
              Who can view it
            </label>
            <div className="field">
              <select
                id="edit-hosted-visibility"
                name="editHostedVisibility"
                value={editVisibility}
                aria-describedby="edit-hosted-visibility-hint"
                onChange={(event) => {
                  const next = event.target.value as HostedVisibility;
                  setEditVisibility(next);
                  if (next !== 'password') setEditPassword('');
                }}
              >
                {VISIBILITY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <p
              className="muted small"
              id="edit-hosted-visibility-hint"
            >
              {visibilityOption(editVisibility).hint}
            </p>
            {editVisibility === 'password' ? (
              <>
                <label className="field-label" htmlFor="edit-hosted-password">
                  Password
                  <span className="field-hint">
                    {editPub.hasPassword
                      ? 'Leave blank to keep the current password.'
                      : 'Required when switching to password protection.'}
                  </span>
                </label>
                <div className="field">
                  <input
                    id="edit-hosted-password"
                    name="editHostedPassword"
                    type="password"
                    autoComplete="new-password"
                    value={editPassword}
                    minLength={8}
                    maxLength={72}
                    required={!editPub.hasPassword}
                    onChange={(event) => setEditPassword(event.target.value)}
                  />
                </div>
              </>
            ) : null}
            <p className="muted small">
              Switching away from password protection deletes the stored
              password and its gate attempts. Unpublishing deletes all
              versions and files.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={editBusy}
                onClick={() => setEditPub(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={editBusy}
                onClick={() => void handleEditSave()}
              >
                {editBusy ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={unpublishPub !== null}
        onClose={() => {
          if (!unpublishBusy) setUnpublishPub(null);
        }}
        title="Unpublish permanently?"
      >
        {unpublishPub ? (
          <div className="publish-unpublish-confirm">
            <p>
              This permanently removes <strong>{unpublishPub.title}</strong> and
              every version and file it published. Its URL returns 404
              immediately and nobody can view the published pages afterward.
            </p>
            {unpublishError ? (
              <div className="publish-error" role="alert">
                <p>{unpublishError}</p>
              </div>
            ) : null}
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={unpublishBusy}
                onClick={() => setUnpublishPub(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={unpublishBusy}
                onClick={() => void handleUnpublish()}
              >
                {unpublishBusy ? 'Unpublishing…' : 'Unpublish permanently'}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

export default PublishPage;
