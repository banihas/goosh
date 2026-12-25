import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAppStore } from '../state/store';
import {
  getWorkspacesGateway,
  ROLE_LABELS,
  workspacesErrorMessage,
  WorkspacesException,
} from '../lib/workspaces';
import { MarkdownPreview } from '../components/MarkdownPreview';
import {
  SharedNoteEditor,
  type SharedSelectionInfo,
} from '../components/SharedNoteEditor';
import { SharedNoteCommentsPanel } from '../components/SharedNoteCommentsPanel';
import { Icon } from '../components/Icons';
import {
  blockQuoteSnippet,
  deriveSharedNoteBlocks,
  findBlockById,
  findSharedBlockAtLine,
} from '../lib/collab/blocks';
import { purgeSharedNotesForWorkspace } from '../lib/collab/cache';
import { getSharedNoteCache } from '../lib/collab/localStore';
import {
  getSharedActorProfile,
  SharedNotesException,
  sharedNotesErrorMessage,
} from '../lib/collab/rpc';
import { SharedNoteSession } from '../lib/collab/session';
import type {
  SharedNoteCommentThread,
  SharedNoteSessionSnapshot,
  SharedPresenceParticipant,
} from '../lib/collab/types';

type PagePhase = 'checking' | 'ready' | 'denied' | 'error';

interface AccessError {
  code: string;
  message: string;
  retryable: boolean;
}

function statusLabel(snapshot: SharedNoteSessionSnapshot): string {
  if (snapshot.deleted) return 'This note was deleted';
  if (snapshot.denied) return 'Access lost';
  switch (snapshot.status) {
    case 'loading':
      return 'Loading…';
    case 'connecting':
      return 'Connecting…';
    case 'saving':
      return 'Saving…';
    case 'offline':
      return 'Offline — edits saved locally';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'error':
      return 'Connection error';
    case 'synced':
    default:
      return 'Synced';
  }
}

function roleExplanation(snapshot: SharedNoteSessionSnapshot): string {
  if (!snapshot.canEdit && snapshot.canComment) {
    return 'Comment only: you can read the note and join comment threads, but editing the note body is disabled.';
  }
  if (!snapshot.canEdit && !snapshot.canComment) {
    return 'View only: you can read this shared note and its comments; editing and commenting are disabled.';
  }
  return 'Live co-editing is on. Changes sync to workspace members and merge after going offline.';
}

export function SharedNotePage() {
  const { workspaceId = '', noteId = '' } = useParams();
  const navigate = useNavigate();
  const syncUi = useAppStore((s) => s.syncUi);
  const canQuery = syncUi.configured && syncUi.signedIn;

  const [phase, setPhase] = useState<PagePhase>('checking');
  const [phaseError, setPhaseError] = useState<AccessError | null>(null);
  const [workspaceName, setWorkspaceName] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [session, setSession] = useState<SharedNoteSession | null>(null);
  const [snapshot, setSnapshot] = useState<SharedNoteSessionSnapshot | null>(null);
  const [presence, setPresence] = useState<SharedPresenceParticipant[]>([]);
  const [comments, setComments] = useState<SharedNoteCommentThread[]>([]);

  const [titleDraft, setTitleDraft] = useState('');
  const [titleBusy, setTitleBusy] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [titleMessage, setTitleMessage] = useState<string | null>(null);

  const [previewMarkdown, setPreviewMarkdown] = useState('');
  const [selection, setSelection] = useState<{ line: number; selectedText: string } | null>(
    null,
  );
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);

  const previewRef = useRef<HTMLDivElement>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!canQuery) return;
    let cancelled = false;
    setPhase('checking');
    setPhaseError(null);
    setSession(null);
    setSnapshot(null);
    void (async () => {
      const cached = await getSharedNoteCache(noteId).catch(() => null);
      try {
        const detail = await getWorkspacesGateway().getWorkspace(workspaceId);
        if (cancelled) return;
        setWorkspaceName(detail.workspace.name);
        setPhase('ready');
      } catch (error) {
        if (cancelled) return;
        const code = error instanceof WorkspacesException ? error.code : 'request_failed';
        if (
          code === 'host_inactive' ||
          code === 'not_member' ||
          code === 'not_found' ||
          code === 'personal_workspace' ||
          code === 'owner_required'
        ) {
          await purgeSharedNotesForWorkspace(workspaceId).catch(() => undefined);
          if (cancelled) return;
          setPhase('denied');
          setPhaseError({
            code,
            message: workspacesErrorMessage(error),
            retryable: false,
          });
          return;
        }
        if (cached && cached.workspaceId === workspaceId) {
          setWorkspaceName(cached.workspaceName || 'Shared workspace');
          setPhase('ready');
          return;
        }
        setPhase('error');
        setPhaseError({
          code,
          message: workspacesErrorMessage(error),
          retryable: true,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canQuery, workspaceId, noteId, reloadKey]);

  useEffect(() => {
    if (phase !== 'ready') return;
    let cancelled = false;
    let created: SharedNoteSession | null = null;
    let cleanup: (() => void) | null = null;
    void (async () => {
      const profile = await getSharedActorProfile().catch(() => null);
      if (cancelled) return;
      const emailLocal = (syncUi.email ?? '').split('@')[0] ?? '';
      const displayName = profile?.displayName || emailLocal || 'You';
      const userId = profile?.userId || syncUi.email || 'local-user';
      const next = new SharedNoteSession({
        workspaceId,
        workspaceName: workspaceName || 'Shared workspace',
        noteId,
        userId,
        displayName,
      });
      created = next;
      if (cancelled) {
        void next.dispose();
        return;
      }
      const unsubscribeSnapshot = next.subscribe((value) => setSnapshot(value));
      const unsubscribePresence = next.subscribePresence((value) => setPresence(value));
      const unsubscribeComments = next.subscribeComments((value) => setComments(value));
      cleanup = () => {
        unsubscribeSnapshot();
        unsubscribePresence();
        unsubscribeComments();
        void next.close();
      };
      setSession(next);
      setSnapshot(next.getSnapshot());
      setPresence(next.getPresenceParticipants());
      setComments(next.getComments());
      setPreviewMarkdown(next.getSnapshot().markdown);
      setTitleDraft(next.getSnapshot().title);
      setSelection(null);
      setSelectedBlockId(null);
      void next.start();
    })();
    return () => {
      cancelled = true;
      if (cleanup) cleanup();
      else if (created) void created.dispose();
    };
  }, [phase, workspaceId, workspaceName, noteId, syncUi.email]);

  useEffect(() => {
    if (!snapshot) return;
    setTitleDraft(snapshot.title);
  }, [snapshot?.title]);

  useEffect(() => {
    if (!snapshot) return;
    const timer = setTimeout(() => setPreviewMarkdown(snapshot.markdown), 180);
    return () => clearTimeout(timer);
  }, [snapshot?.markdown]);

  useEffect(() => {
    return () => {
      clearTimeout(highlightTimer.current);
    };
  }, []);

  const blocks = useMemo(
    () => deriveSharedNoteBlocks(snapshot?.markdown ?? ''),
    [snapshot?.markdown],
  );

  const selectedBlock = useMemo(() => {
    if (blocks.length === 0) return null;
    if (selectedBlockId) {
      const exact = findBlockById(blocks, selectedBlockId);
      if (exact) return exact;
    }
    if (selection) {
      const atLine = findSharedBlockAtLine(blocks, selection.line);
      if (atLine) return atLine;
    }
    return blocks[0] ?? null;
  }, [blocks, selectedBlockId, selection]);

  const selectedQuote =
    selection?.selectedText.trim() || (selectedBlock ? blockQuoteSnippet(selectedBlock.text) : null);

  const handleSelectionChange = useCallback(
    (info: SharedSelectionInfo) => {
      setSelection({ line: info.line, selectedText: info.selectedText });
      const block = findSharedBlockAtLine(blocks, info.line);
      if (block) setSelectedBlockId(block.blockId);
    },
    [blocks],
  );

  const jumpToBlock = (blockId: string) => {
    const container = previewRef.current;
    if (!container) return;
    const elements = Array.from(
      container.querySelectorAll<HTMLElement>('[data-block-id]'),
    );
    const target = elements.find(
      (element) => element.getAttribute('data-block-id') === blockId,
    );
    if (!target) return;
    for (const element of elements) {
      element.classList.remove('shared-block-highlight');
    }
    target.classList.add('shared-block-highlight');
    target.scrollIntoView?.({ block: 'center' });
    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => {
      target.classList.remove('shared-block-highlight');
    }, 1800);
  };

  const saveTitle = async (event: FormEvent) => {
    event.preventDefault();
    if (!session || titleBusy) return;
    const trimmed = titleDraft.trim();
    if (trimmed.length < 1 || trimmed.length > 200) {
      setTitleError(sharedNotesErrorMessage(new SharedNotesException('', 'invalid_title')));
      return;
    }
    setTitleBusy(true);
    setTitleError(null);
    setTitleMessage(null);
    try {
      await session.rename(trimmed);
      setTitleMessage('Title saved.');
    } catch (caught) {
      setTitleError(sharedNotesErrorMessage(caught));
    } finally {
      setTitleBusy(false);
    }
  };

  const backLink = (
    <Link className="btn btn-tonal" to="/workspaces">
      Back to workspaces
    </Link>
  );

  if (!syncUi.configured) {
    return (
      <div className="page workspaces-page">
        <div className="workspaces-state" role="note">
          <h1 className="page-title">Shared note</h1>
          <p>
            {sharedNotesErrorMessage(new SharedNotesException('', 'not_configured'))}
          </p>
          {backLink}
        </div>
      </div>
    );
  }

  if (!syncUi.signedIn) {
    return (
      <div className="page workspaces-page">
        <div className="workspaces-state" role="note">
          <h1 className="page-title">Sign in to open this shared note</h1>
          <p>{sharedNotesErrorMessage(new SharedNotesException('', 'unauthorized'))}</p>
          <div className="workspaces-state-actions">
            <Link className="btn btn-primary" to="/settings?section=sync">
              Sign in
            </Link>
            <Link className="btn btn-ghost" to="/workspaces">
              Back to workspaces
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'checking') {
    return (
      <div className="page workspaces-page">
        <p role="status">Loading shared note…</p>
      </div>
    );
  }

  if (phase === 'denied' || phase === 'error') {
    const paused = phaseError?.code === 'host_inactive';
    const denied = phaseError?.code === 'not_member';
    const heading =
      paused
        ? 'Workspace paused'
        : denied
          ? 'You don’t have access to this shared note'
          : phaseError?.code === 'not_found'
            ? 'Shared note not found'
            : 'Couldn’t open this shared note';
    return (
      <div className="page workspaces-page">
        <div className="workspaces-state" role={paused ? 'status' : 'alert'}>
          <h1 className="page-title">{heading}</h1>
          <p>{phaseError?.message}</p>
          {paused ? (
            <p className="muted small">
              Access returns when an owner renews the host subscription. Each member’s
              local library stays on their device.
            </p>
          ) : null}
          <div className="workspaces-state-actions">
            {phaseError?.retryable ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setReloadKey((value) => value + 1)}
              >
                Retry
              </button>
            ) : null}
            <Link className="btn btn-tonal" to="/workspaces">
              Back to workspaces
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!session || !snapshot) {
    return (
      <div className="page workspaces-page">
        <p role="status">Loading shared note…</p>
      </div>
    );
  }

  if (snapshot.deleted) {
    return (
      <div className="page workspaces-page">
        <div className="workspaces-state" role="status">
          <h1 className="page-title">This note was deleted</h1>
          <p>
            This shared note was deleted by a workspace editor, so it’s no longer
            available. Its local cache and search entry were removed.
          </p>
          <div className="workspaces-state-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => navigate(`/workspaces/${encodeURIComponent(workspaceId)}`)}
            >
              Back to workspace
            </button>
            <Link className="btn btn-ghost" to="/workspaces">
              Back to workspaces
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (snapshot.denied) {
    return (
      <div className="page workspaces-page">
        <div className="workspaces-state" role="alert">
          <h1 className="page-title">You no longer have access to this shared note</h1>
          <p>
            {snapshot.error ??
              sharedNotesErrorMessage(new SharedNotesException('', 'not_member'))}
          </p>
          <p className="muted small">
            Cached shared-note data was cleared from this device.
          </p>
          <div className="workspaces-state-actions">
            <Link className="btn btn-tonal" to="/workspaces">
              Back to workspaces
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const statusText = statusLabel(snapshot);
  const explanation = roleExplanation(snapshot);

  return (
    <div className="page workspaces-page workspace-detail-page shared-note-page">
      <nav className="shared-note-breadcrumb" aria-label="Breadcrumb">
        <Link className="link-btn" to="/workspaces">
          Shared workspaces
        </Link>
        <span aria-hidden="true">/</span>
        <Link className="link-btn" to={`/workspaces/${encodeURIComponent(workspaceId)}`}>
          {workspaceName || 'Workspace'}
        </Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">{snapshot.title || 'Shared note'}</span>
      </nav>

      <div className="page-head shared-note-head">
        <div className="shared-note-title-row">
          {snapshot.canEdit ? (
            <form className="shared-note-title-form" onSubmit={(event) => void saveTitle(event)}>
              <label className="field-label" htmlFor="shared-note-title">
                Shared note title
                <input
                  id="shared-note-title"
                  className="input shared-note-title-input"
                  name="sharedNoteTitle"
                  type="text"
                  value={titleDraft}
                  maxLength={200}
                  disabled={titleBusy}
                  onChange={(event) => setTitleDraft(event.target.value)}
                />
              </label>
              <button
                type="submit"
                className="btn btn-tonal"
                disabled={
                  titleBusy ||
                  titleDraft.trim().length === 0 ||
                  titleDraft.trim() === snapshot.title
                }
              >
                {titleBusy ? 'Saving…' : 'Save title'}
              </button>
            </form>
          ) : (
            <h1 className="page-title">{snapshot.title || 'Shared note'}</h1>
          )}
          <span className={`role-badge role-${snapshot.role}`}>
            {ROLE_LABELS[snapshot.role]}
          </span>
          {!snapshot.canEdit ? (
            <span className="meta-chip shared-note-readonly-badge">
              {snapshot.canComment ? 'Comment only' : 'View only'}
            </span>
          ) : null}
        </div>

        <div className="shared-note-status-row">
          <span className="shared-status" data-status={snapshot.status} role="status" aria-live="polite">
            {statusText}
          </span>
          {snapshot.lastSyncedAt ? (
            <span className="muted small">
              Last saved {new Date(snapshot.lastSyncedAt).toLocaleTimeString()}
            </span>
          ) : null}
          <span className="muted small">
            {snapshot.peerCount === 0
              ? 'Only you here'
              : `${snapshot.peerCount} peer${snapshot.peerCount === 1 ? '' : 's'} here`}
          </span>
          {snapshot.status === 'offline' || snapshot.status === 'error' ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void session.retry()}
            >
              Retry sync
            </button>
          ) : null}
        </div>
      </div>

      {titleError ? (
        <p className="workspaces-error" role="alert">
          {titleError}
        </p>
      ) : null}
      {titleMessage ? (
        <p className="workspaces-success" role="status">
          {titleMessage}
        </p>
      ) : null}

      <div className="workspaces-privacy shared-note-privacy" role="note">
        <Icon name="user" size={18} />
        <div>
          <strong>Shared workspace note</strong>
          <p>
            {explanation} Only members of {workspaceName || 'this workspace'} can open
            it, and its content never enters a personal library or backup.
          </p>
        </div>
      </div>

      {presence.length > 0 ? (
        <div className="shared-presence-bar" aria-label="People in this note">
          <span className="muted small">Here now:</span>
          <ul className="shared-presence-list">
            {presence.map((participant) => (
              <li
                key={participant.clientId}
                className="shared-presence-chip"
                aria-label={`${participant.displayName} is in this note`}
              >
                <span
                  className="shared-presence-avatar"
                  aria-hidden="true"
                  style={{ '--presence-color': participant.color } as CSSProperties}
                >
                  {(participant.displayName.trim()[0] ?? '?').toUpperCase()}
                </span>
                <span>{participant.displayName}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="shared-note-stage">
        <section className="shared-note-editor-pane" aria-labelledby="shared-note-editor-title">
          <div className="shared-note-pane-head">
            <h2 id="shared-note-editor-title">Markdown</h2>
            {!snapshot.canEdit ? (
              <span className="muted small">
                {snapshot.canComment
                  ? 'Comment only — editing is disabled.'
                  : 'View only — editing and commenting are disabled.'}
              </span>
            ) : null}
          </div>
          <SharedNoteEditor
            session={session}
            canEdit={snapshot.canEdit}
            label="Shared note Markdown editor"
            participants={presence}
            onSelectionChange={handleSelectionChange}
          />
        </section>

        <section className="shared-note-preview-pane" aria-labelledby="shared-note-preview-title">
          <div className="shared-note-pane-head">
            <h2 id="shared-note-preview-title">Preview</h2>
            <span className="muted small">Read-only rendered Markdown</span>
          </div>
          <div ref={previewRef} className="shared-note-preview">
            <MarkdownPreview
              markdown={previewMarkdown}
              documents={[]}
              sharedBlockIds
              emptyLabel="Nothing to preview yet."
            />
          </div>
        </section>
      </div>

      <SharedNoteCommentsPanel
        session={session}
        comments={comments}
        canComment={snapshot.canComment}
        canEdit={snapshot.canEdit}
        blocks={blocks}
        selectedBlock={selectedBlock}
        selectedQuote={selectedQuote}
        onJumpToBlock={jumpToBlock}
      />
    </div>
  );
}

export default SharedNotePage;
