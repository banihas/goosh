import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { Icon } from '../components/Icons';
import {
  getWorkspacesGateway,
  workspacesErrorMessage,
  type WorkspaceSummary,
} from '../lib/workspaces';
import { getSharedNotesGateway } from '../lib/collab/rpc';
import type { SharedNoteSummary } from '../lib/collab/types';
import {
  getRoomsGateway,
  loadRoomSnapshotForDocument,
  loadRoomSnapshotForSharedNote,
  roomErrorMessage,
  roomsAvailability,
  RoomSnapshotError,
  type CreatedRoom,
  type RoomListEntry,
  type RoomSnapshot,
} from '../lib/rooms';
import type { Document } from '../types';

interface SourceOption {
  key: string;
  group: 'library' | 'shared';
  label: string;
  detail: string;
  contentKind: 'document' | 'shared_note';
  workspaceId: string | null;
  document?: Document;
  sharedNote?: SharedNoteSummary;
}

function formatLabelForDocument(document: Document): string {
  if (document.content !== undefined) return 'Note';
  return document.format.toUpperCase();
}

function formatWords(document: Document): string {
  const words = document.wordCount;
  if (typeof words === 'number' && words > 0) {
    return `${words.toLocaleString()} words`;
  }
  if (document.content) {
    const count = document.content.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
    return `${count.toLocaleString()} words`;
  }
  return 'text extracted on open';
}

export function RoomsPage() {
  const navigate = useNavigate();
  const syncUi = useAppStore((state) => state.syncUi);
  const documents = useAppStore((state) => state.documents);
  const availability = roomsAvailability({
    configured: syncUi.configured,
    hostedCloud: syncUi.hostedCloud,
    signedIn: syncUi.signedIn,
    entitlement: syncUi.entitlement,
  });
  const signedInConfigured = syncUi.configured && syncUi.signedIn;
  const gateway = getRoomsGateway();

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [sharedNotes, setSharedNotes] = useState<
    Array<{ workspace: WorkspaceSummary; note: SharedNoteSummary }>
  >([]);
  const [rooms, setRooms] = useState<RoomListEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);

  const [sourceKey, setSourceKey] = useState('');
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [followDefault, setFollowDefault] = useState(true);
  const [guestAccessEnabled, setGuestAccessEnabled] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedRoom | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const personalWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.kind === 'personal') ?? null,
    [workspaces],
  );

  const sources = useMemo<SourceOption[]>(() => {
    const list: SourceOption[] = [];
    const activeDocs = documents
      .filter((document) => !document.deletedAt)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    for (const document of activeDocs) {
      list.push({
        key: `doc:${document.id}`,
        group: 'library',
        label: document.title || 'Untitled',
        detail: `${formatLabelForDocument(document)} · ${formatWords(document)}`,
        contentKind: 'document',
        workspaceId: personalWorkspace?.id ?? null,
        document,
      });
    }
    for (const entry of sharedNotes) {
      list.push({
        key: `note:${entry.note.id}`,
        group: 'shared',
        label: entry.note.title || 'Untitled note',
        detail: `${entry.workspace.name} · shared note`,
        contentKind: 'shared_note',
        workspaceId: entry.workspace.id,
        sharedNote: entry.note,
      });
    }
    return list;
  }, [documents, sharedNotes, personalWorkspace]);

  const selectedSource = sources.find((source) => source.key === sourceKey) ?? null;

  const loadData = useCallback(async () => {
    if (!signedInConfigured) return;
    setLoading(true);
    setLoadError(null);
    try {
      const workspaceGateway = getWorkspacesGateway();
      const list = await workspaceGateway.listWorkspaces();
      setWorkspaces(list);
      const sharedGateway = getSharedNotesGateway();
      const hostableShared = list.filter(
        (workspace) =>
          workspace.kind === 'shared' &&
          workspace.hostActive &&
          (workspace.role === 'owner' || workspace.role === 'editor'),
      );
      const noteEntries: Array<{ workspace: WorkspaceSummary; note: SharedNoteSummary }> = [];
      for (const workspace of hostableShared) {
        try {
          const result = await sharedGateway.listSharedNotes(workspace.id);
          for (const note of result.notes) {
            noteEntries.push({ workspace, note });
          }
        } catch {
          // A single inaccessible workspace shouldn't block room creation.
        }
      }
      setSharedNotes(noteEntries);
      try {
        const roomList = await gateway.listRooms();
        setRooms(roomList);
      } catch (roomError) {
        setLoadError(roomErrorMessage(roomError));
      }
    } catch (error) {
      setLoadError(workspacesErrorMessage(error));
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }, [signedInConfigured, gateway]);

  useEffect(() => {
    if (!signedInConfigured) {
      setWorkspaces([]);
      setSharedNotes([]);
      setRooms([]);
      setLoadedOnce(false);
      return;
    }
    void loadData();
  }, [signedInConfigured, loadData]);

  useEffect(() => {
    if (!selectedSource || titleTouched) return;
    setTitle(selectedSource.label.slice(0, 200));
  }, [sourceKey, selectedSource, titleTouched]);

  const ensurePersonalWorkspace = async (): Promise<string> => {
    if (personalWorkspace) return personalWorkspace.id;
    const gatewayWorkspaces = getWorkspacesGateway();
    const list = await gatewayWorkspaces.listWorkspaces();
    setWorkspaces(list);
    const personal = list.find((workspace) => workspace.kind === 'personal');
    if (!personal) throw new Error('Couldn’t find your personal workspace.');
    return personal.id;
  };

  const buildSnapshotForSource = async (source: SourceOption): Promise<RoomSnapshot> => {
    if (source.contentKind === 'shared_note' && source.sharedNote) {
      return loadRoomSnapshotForSharedNote({
        id: source.sharedNote.id,
        title: source.sharedNote.title,
      });
    }
    if (source.document) {
      if (source.document.format === 'image' && !source.document.content) {
        try {
          return await loadRoomSnapshotForDocument(source.document);
        } catch (error) {
          if (error instanceof RoomSnapshotError) {
            throw new Error(
              'This image isn’t available for rooms yet (no OCR text to share).',
            );
          }
          throw error;
        }
      }
      return loadRoomSnapshotForDocument(source.document);
    }
    throw new Error('Choose a document, note, or shared note to share.');
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (creating || !selectedSource) return;
    setCreateError(null);
    setCreated(null);
    setCopiedLink(false);
    const roomTitle = title.trim();
    if (roomTitle.length < 1 || roomTitle.length > 200) {
      setCreateError('Use 1–200 characters for the room title.');
      return;
    }
    setCreating(true);
    try {
      const workspaceId =
        selectedSource.workspaceId ?? (await ensurePersonalWorkspace());
      const snapshot = await buildSnapshotForSource(selectedSource);
      const result = await gateway.createRoom({
        workspaceId,
        title: roomTitle,
        contentKind: selectedSource.contentKind,
        sourceLabel: selectedSource.label.slice(0, 200),
        snapshot,
        followDefault,
        guestAccessEnabled,
      });
      setCreated(result);
      setTitleTouched(false);
      setSourceKey('');
      setTitle('');
      try {
        setRooms(await gateway.listRooms());
      } catch {
        // list refresh is best-effort; the created room is shown below.
      }
    } catch (error) {
      if (error instanceof RoomSnapshotError) {
        setCreateError(error.message);
      } else if (
        error instanceof Error &&
        !('code' in error) &&
        error.message &&
        !error.message.startsWith('room_')
      ) {
        setCreateError(error.message);
      } else {
        setCreateError(roomErrorMessage(error));
      }
    } finally {
      setCreating(false);
    }
  };

  const copyGuestLink = async () => {
    if (!created) return;
    const url = `${window.location.origin}${created.joinPath}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Link is visible in the input; copying is best-effort.
    }
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 3000);
  };

  const librarySources = sources.filter((source) => source.group === 'library');
  const sharedSources = sources.filter((source) => source.group === 'shared');
  const guestUrl = created
    ? `${typeof window !== 'undefined' ? window.location.origin : ''}${created.joinPath}`
    : '';
  const description =
    selectedSource
      ? `${selectedSource.detail}`
      : 'Pick one document, note, or shared note to share as a text snapshot.';

  return (
    <div className="page rooms-page rooms-list-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Live rooms</h1>
          <p className="page-subtitle">
            Read together in real time. The host shares one item as a text-only
            snapshot; workspace members and guests with the link follow along,
            highlight, and discuss while the room is open.
          </p>
        </div>
      </div>

      <div className="workspaces-privacy" role="note">
        <Icon name="user" size={18} />
        <div>
          <strong>Rooms are explicit and temporary.</strong>
          <p>
            You choose exactly one source to share. Guests will see a text
            snapshot of this item while the room is open; original files,
            highlights, and other library items are not shared; closing the room
            deletes it. Guests join with a link and a display name — no account
            needed.
          </p>
        </div>
      </div>

      {!syncUi.configured ? (
        <section className="workspaces-gate" aria-labelledby="rooms-gate-title">
          <h2 id="rooms-gate-title">Live rooms need a backend</h2>
          <p>{availability.message}</p>
        </section>
      ) : null}

      {syncUi.configured && !syncUi.signedIn ? (
        <section className="workspaces-gate" aria-labelledby="rooms-gate-title">
          <h2 id="rooms-gate-title">Sign in to host a live room</h2>
          <p>{availability.message}</p>
          <p className="muted small">
            Joining a room from a guest link doesn’t require an account.
          </p>
          <div className="workspaces-state-actions">
            <Link className="btn btn-primary" to="/settings?section=sync">
              Sign in to host
            </Link>
            <Link className="btn btn-ghost" to="/">
              Back to Goosh
            </Link>
          </div>
        </section>
      ) : null}

      {signedInConfigured && !availability.available ? (
        <section className="workspaces-gate" aria-labelledby="rooms-entitlement-title">
          <h2 id="rooms-entitlement-title">
            Cloud subscription needed to host live rooms
          </h2>
          <p>{availability.message}</p>
          <p className="muted small">
            Guests and free signed-in members can still join rooms by link or
            from a workspace. Self-hosted Goosh servers include live rooms.
          </p>
          {availability.actionHref ? (
            <Link className="btn btn-primary" to={availability.actionHref}>
              {availability.actionLabel}
            </Link>
          ) : null}
        </section>
      ) : null}

      {signedInConfigured && availability.available ? (
        <section className="workspaces-section" aria-labelledby="rooms-create-title">
          <div className="workspaces-section-head">
            <div>
              <h2 id="rooms-create-title">Start a live room</h2>
              <p className="muted small">
                Choose one source and explicitly start sharing. Nothing is
                shared until you create the room.
              </p>
            </div>
          </div>
          <form className="rooms-create-form" onSubmit={(event) => void submitCreate(event)}>
            <label className="field-label" htmlFor="room-source">
              Source
              <select
                id="room-source"
                name="roomSource"
                className="input"
                value={sourceKey}
                onChange={(event) => {
                  setSourceKey(event.target.value);
                  setTitleTouched(false);
                  setCreateError(null);
                }}
                disabled={creating}
              >
                <option value="">Choose a document, note, or shared note…</option>
                {librarySources.length > 0 ? (
                  <optgroup label="My documents & notes">
                    {librarySources.map((source) => (
                      <option key={source.key} value={source.key}>
                        {source.label} — {source.detail}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {sharedSources.length > 0 ? (
                  <optgroup label="Shared notes">
                    {sharedSources.map((source) => (
                      <option key={source.key} value={source.key}>
                        {source.label} — {source.detail}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </label>
            <p className="muted small rooms-source-detail" data-testid="rooms-source-detail">
              {description}
              {selectedSource?.document && selectedSource.document.format === 'image'
                ? ' Image documents use OCR text only, or can’t be shared if there’s none.'
                : ''}
            </p>

            <label className="field-label" htmlFor="room-title">
              Room title
              <input
                id="room-title"
                name="roomTitle"
                className="input"
                type="text"
                maxLength={200}
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                  setTitleTouched(true);
                  setCreateError(null);
                }}
                placeholder="What are you reading together?"
                disabled={creating}
              />
            </label>

            <div className="rooms-create-options">
              <label className="rooms-checkbox">
                <input
                  type="checkbox"
                  name="followDefault"
                  checked={followDefault}
                  onChange={(event) => setFollowDefault(event.target.checked)}
                  disabled={creating}
                />
                <span>Newcomers follow the host’s position by default</span>
              </label>
              <label className="rooms-checkbox">
                <input
                  type="checkbox"
                  name="guestAccessEnabled"
                  checked={guestAccessEnabled}
                  onChange={(event) => setGuestAccessEnabled(event.target.checked)}
                  disabled={creating}
                />
                <span>Allow guests with the link (no account needed)</span>
              </label>
            </div>

            <div className="rooms-privacy-disclosure" role="note">
              <Icon name="info" size={16} />
              <p>
                Guests will see a text snapshot of this item while the room is
                open; original files, highlights, and other library items are not
                shared; closing the room deletes it.
              </p>
            </div>

            {createError ? (
              <p className="workspaces-error" role="alert">
                {createError}
              </p>
            ) : null}

            <div className="room-form-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={creating || !selectedSource || title.trim().length === 0}
              >
                {creating ? 'Creating room…' : 'Create live room'}
              </button>
            </div>
          </form>

          {created ? (
            <div className="rooms-created" role="status" aria-live="polite">
              <h3>Your room is live: {created.room.title}</h3>
              <p className="muted small">
                Share this guest link once — it can be rotated later from the
                host controls. Raw links are only shown when created or rotated.
              </p>
              <label className="field-label" htmlFor="room-created-link">
                Guest link
                <input
                  id="room-created-link"
                  className="input room-link-input"
                  type="text"
                  readOnly
                  value={guestUrl}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </label>
              <div className="room-form-actions">
                <button type="button" className="btn btn-tonal" onClick={() => void copyGuestLink()}>
                  <Icon name="user" size={14} /> {copiedLink ? 'Copied' : 'Copy guest link'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => navigate(`/rooms/${created.room.id}`)}
                >
                  Open room
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {signedInConfigured ? (
        <section className="workspaces-section" aria-labelledby="rooms-active-title">
          <div className="workspaces-section-head">
            <div>
              <h2 id="rooms-active-title">Open rooms</h2>
              <p className="muted small">
                Rooms you host or open rooms in your workspaces while the host’s
                plan is active.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              onClick={() => void loadData()}
              disabled={loading}
            >
              <Icon name="refresh" size={14} /> Refresh
            </button>
          </div>
          {loading && !loadedOnce ? (
            <p role="status" className="muted small">
              Loading rooms…
            </p>
          ) : null}
          {loadError ? (
            <div className="workspaces-error" role="alert">
              <span>{loadError}</span>
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                onClick={() => void loadData()}
              >
                Retry
              </button>
            </div>
          ) : null}
          {rooms.length === 0 && loadedOnce && !loadError ? (
            <p className="muted small">
              No open rooms yet. Start one above, or open a guest link someone
              shared with you.
            </p>
          ) : null}
          <ul className="rooms-active-list">
            {rooms.map((room) => (
              <li key={room.id} className="rooms-active-card" data-testid={`room-card-${room.id}`}>
                <div className="rooms-active-main">
                  <div className="rooms-active-title-row">
                    <strong>{room.title}</strong>
                    {room.isHost ? (
                      <span className="meta-chip">Host</span>
                    ) : (
                      <span className="meta-chip">{room.role}</span>
                    )}
                    {!room.guestAccessEnabled ? (
                      <span className="meta-chip">Guests off</span>
                    ) : null}
                  </div>
                  <p className="muted small">
                    {room.workspaceName} · hosted by {room.hostName} ·{' '}
                    {room.blockCount.toLocaleString()} blocks · ends{' '}
                    {new Date(room.expiresAt).toLocaleString([], {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </p>
                </div>
                <Link className="btn btn-primary btn-sm" to={`/rooms/${room.id}`}>
                  Open
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

