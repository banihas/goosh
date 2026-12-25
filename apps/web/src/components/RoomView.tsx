import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router-dom';
import { Icon } from './Icons';
import { Modal } from './ui';
import { RoomReader, type RoomReaderHandle, type RoomReaderSelection } from './RoomReader';
import { RoomSidePanel } from './RoomSidePanel';
import {
  RoomNarrator,
  RoomSession,
  buildRoomJoinUrl,
  flattenRoomBlocks,
  getRoomRealtimeProvider,
  roomErrorMessage,
  type RoomHighlightColor,
  type RoomJoinResult,
  type RoomSessionState,
  type RoomsGateway,
} from '../lib/rooms';

export interface RoomViewProps {
  gateway: RoomsGateway;
  initial: RoomJoinResult;
  inviteToken: string | null;
  joinPath: string | null;
  mode: 'member' | 'invite';
  displayName?: string;
  nowMs?: () => number;
  pollIntervalMs?: number;
  onLeave: () => void;
}

function formatTime(ms: number): string {
  if (!ms) return '';
  const date = new Date(ms);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatExpiry(ms: number): string {
  if (!ms) return '';
  const date = new Date(ms);
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function connectionLabel(state: RoomSessionState): string {
  if (state.status === 'paused') return 'Paused';
  if (state.connection === 'subscribed') return 'Live';
  if (state.connection === 'polling') return 'Live (polling)';
  if (state.connection === 'reconnecting') return 'Reconnecting…';
  if (state.connection === 'connecting') return 'Connecting…';
  return 'Live';
}

export function RoomView(props: RoomViewProps) {
  const {
    gateway,
    initial,
    inviteToken: initialInviteToken,
    joinPath: initialJoinPath,
    mode,
    displayName,
    nowMs,
    pollIntervalMs,
    onLeave,
  } = props;
  const [state, setState] = useState<RoomSessionState | null>(null);
  const sessionRef = useRef<RoomSession | null>(null);
  const readerRef = useRef<RoomReaderHandle>(null);
  const narratorRef = useRef<RoomNarrator | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [selection, setSelection] = useState<RoomReaderSelection | null>(null);
  const [listening, setListening] = useState(false);
  const [listeningBlockId, setListeningBlockId] = useState<string | null>(null);
  const [speechMessage, setSpeechMessage] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(initialInviteToken);
  const [joinPath, setJoinPath] = useState<string | null>(initialJoinPath);
  const [copied, setCopied] = useState<string | null>(null);
  const [modal, setModal] = useState<'close' | 'revoke' | null>(null);
  const [hostActionError, setHostActionError] = useState<string | null>(null);
  const [hostActionBusy, setHostActionBusy] = useState(false);

  const snapshot = initial.snapshot;
  const blockLabel = useMemo(() => {
    const map = new Map<string, string>();
    snapshot.chapters.forEach((chapter) => {
      chapter.blocks.forEach((block) => {
        map.set(block.id, `${chapter.title} · ${block.page ? `p. ${block.page} · ` : ''}${block.text.slice(0, 40)}${block.text.length > 40 ? '…' : ''}`);
      });
    });
    return map;
  }, [snapshot]);

  useEffect(() => {
    // Initial active block = first non-page block.
    const blocks = flattenRoomBlocks(snapshot);
    const first = blocks.find((block) => block.kind !== 'page') ?? blocks[0];
    if (first) setActiveBlockId(first.id);
  }, [snapshot]);

  useEffect(() => {
    let session: RoomSession | null = null;
    const created = new RoomSession({
      gateway,
      initial,
      displayName,
      inviteToken: initialInviteToken,
      joinPath: initialJoinPath,
      realtimeProvider: getRoomRealtimeProvider(),
      pollIntervalMs,
      nowMs,
      onChange: (next) => setState(next),
      onHostPosition: (position) => {
        if (!session || !session.currentState.following) return;
        readerRef.current?.scrollToBlock(position.blockId, position.percent, true);
      },
    });
    session = created;
    sessionRef.current = created;
    setState(created.currentState);
    created.start();
    return () => {
      created.leave();
      if (sessionRef.current === created) sessionRef.current = null;
    };
  }, [gateway, initial, displayName, initialInviteToken, initialJoinPath, nowMs, pollIntervalMs]);

  useEffect(() => {
    if (!state) return;
    setInviteToken(state.inviteToken);
    setJoinPath(state.joinPath);
  }, [state?.inviteToken, state?.joinPath]);

  useEffect(
    () => () => {
      narratorRef.current?.stop();
      narratorRef.current = null;
    },
    [],
  );

  const reportReadingPosition = useCallback(() => {
    const session = sessionRef.current;
    if (!session || !session.isHost || listening) return;
    const position = readerRef.current?.getVisiblePosition();
    if (!position) return;
    session.reportPosition({ mode: 'reading', ...position });
  }, [listening]);

  const handleUserScroll = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    if (session.isHost) {
      reportReadingPosition();
    } else if (session.currentState.following) {
      session.handleUserScroll();
    }
  }, [reportReadingPosition]);

  const handleActiveBlockChange = useCallback(
    (blockId: string) => {
      setActiveBlockId(blockId);
      const session = sessionRef.current;
      if (session?.isHost && !listening) {
        session.reportPosition({ mode: 'reading', blockId, percent: 0 });
      }
    },
    [listening],
  );

  const jumpToBlock = useCallback((blockId: string) => {
    setActiveBlockId(blockId);
    readerRef.current?.scrollToBlock(blockId, 0, true);
  }, []);

  const stopListening = useCallback(() => {
    narratorRef.current?.stop();
    setListening(false);
    setListeningBlockId(null);
  }, []);

  const toggleListen = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    if (listening) {
      stopListening();
      const position = readerRef.current?.getVisiblePosition();
      if (position) session.reportPosition({ mode: 'reading', ...position });
      return;
    }
    setSpeechMessage(null);
    const blocks = flattenRoomBlocks(snapshot);
    const anchorId = activeBlockId ?? readerRef.current?.getVisiblePosition()?.blockId;
    const startIndex = Math.max(
      0,
      blocks.findIndex((block) => block.id === anchorId),
    );
    const narrator = new RoomNarrator({
      onProgress: (progress) => {
        setListeningBlockId(progress.blockId);
        session.reportPosition({
          mode: 'listening',
          blockId: progress.blockId,
          percent: progress.percent,
          ...(progress.page ? { page: progress.page } : {}),
        });
        readerRef.current?.scrollToBlock(progress.blockId, progress.percent, true);
      },
      onFinished: () => {
        setListening(false);
        setListeningBlockId(null);
        const position = readerRef.current?.getVisiblePosition();
        if (position) session.reportPosition({ mode: 'reading', ...position });
      },
      onUnsupported: (message) => {
        setListening(false);
        setSpeechMessage(message);
      },
      onError: (message) => {
        setListening(false);
        setSpeechMessage(message);
      },
    });
    narratorRef.current = narrator;
    const started = narrator.start(blocks, startIndex);
    if (started) {
      setListening(true);
    }
  }, [activeBlockId, listening, snapshot, stopListening]);

  const shareHighlight = useCallback(
    async (input: {
      blockId: string;
      quote: string;
      startOffset: number;
      endOffset: number;
      color: RoomHighlightColor;
      note: string;
    }) => {
      const session = sessionRef.current;
      if (!session) return;
      try {
        await session.addHighlight(input);
      } catch (error) {
        throw new Error(roomErrorMessage(error));
      }
    },
    [],
  );

  const deleteHighlight = useCallback(async (highlightId: string) => {
    const session = sessionRef.current;
    if (!session) return;
    await session.deleteHighlight(highlightId).catch(() => undefined);
  }, []);

  const addComment = useCallback(
    async (input: {
      blockId: string | null;
      quote: string | null;
      parentId: string | null;
      body: string;
    }) => {
      const session = sessionRef.current;
      if (!session) return;
      try {
        await session.addComment(input);
      } catch (error) {
        throw new Error(roomErrorMessage(error));
      }
    },
    [],
  );

  const deleteComment = useCallback(async (commentId: string) => {
    const session = sessionRef.current;
    if (!session) return;
    await session.deleteComment(commentId).catch(() => undefined);
  }, []);

  const copyInviteLink = useCallback(async () => {
    if (!inviteToken) return;
    const url = buildRoomJoinUrl(inviteToken, window.location.origin);
    try {
      await navigator.clipboard.writeText(url);
      setCopied('Guest link copied.');
    } catch {
      setCopied(url);
    }
    window.setTimeout(() => setCopied(null), 4000);
  }, [inviteToken]);

  const rotateInvite = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || hostActionBusy) return;
    setHostActionBusy(true);
    setHostActionError(null);
    try {
      const rotated = await session.rotateInvite();
      setInviteToken(rotated.inviteToken);
      setJoinPath(rotated.joinPath);
      setCopied('New guest link created. The previous link no longer works.');
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(
            buildRoomJoinUrl(rotated.inviteToken, window.location.origin),
          );
          setCopied('New guest link copied. The previous link no longer works.');
        } catch {
          // link still shown in the host controls
        }
      }
    } catch (error) {
      setHostActionError(roomErrorMessage(error));
    } finally {
      setHostActionBusy(false);
    }
  }, [hostActionBusy]);

  const revokeGuestAccess = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || hostActionBusy) return;
    setHostActionBusy(true);
    setHostActionError(null);
    try {
      await session.revokeInvite();
      setInviteToken(null);
      setJoinPath(null);
      setModal(null);
    } catch (error) {
      setHostActionError(roomErrorMessage(error));
    } finally {
      setHostActionBusy(false);
    }
  }, [hostActionBusy]);

  const removeGuest = useCallback(async (guestId: string) => {
    const session = sessionRef.current;
    if (!session) return;
    setHostActionError(null);
    try {
      await session.removeGuest(guestId);
    } catch (error) {
      setHostActionError(roomErrorMessage(error));
    }
  }, []);

  const closeRoom = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || hostActionBusy) return;
    setHostActionBusy(true);
    setHostActionError(null);
    try {
      stopListening();
      await session.closeRoom();
      setModal(null);
    } catch (error) {
      setHostActionError(roomErrorMessage(error));
    } finally {
      setHostActionBusy(false);
    }
  }, [hostActionBusy, stopListening]);

  const handleLeave = useCallback(() => {
    stopListening();
    sessionRef.current?.leave({ forgetGuest: true });
    onLeave();
  }, [onLeave, stopListening]);

  if (!state) {
    return (
      <div className="page rooms-page">
        <p role="status">Joining room…</p>
      </div>
    );
  }

  if (state.status === 'ended' || state.status === 'revoked') {
    const ended = state.status === 'ended';
    return (
      <div className="page rooms-page">
        <div className="workspaces-state" role="alert">
          <div className="workspaces-state-icon" aria-hidden="true">
            <Icon name={ended ? 'clock' : 'alert'} size={24} />
          </div>
          <h1 className="page-title">{ended ? 'This room has ended' : 'Access to this room ended'}</h1>
          <p>
            {ended
              ? 'The host closed this room or it expired. Its snapshot, highlights, comments, and guest sessions were deleted.'
              : 'The host removed you, turned off guest access, or rotated the room link.'}
          </p>
          <div className="workspaces-state-actions">
            <Link className="btn btn-primary" to="/">
              Back to Goosh
            </Link>
            {mode === 'invite' ? (
              <Link className="btn btn-ghost" to="/rooms">
                Live rooms
              </Link>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  const isHost = state.role === 'host';
  const paused = state.status === 'paused';
  const guestLink = joinPath
    ? `${window.location.origin}${joinPath}`
    : inviteToken
      ? buildRoomJoinUrl(inviteToken, window.location.origin)
      : null;
  const activeLabel = activeBlockId ? blockLabel.get(activeBlockId) ?? 'Selected block' : '';
  const hostPosition = state.hostPosition;
  const following = state.following;
  const followPaused = state.followPaused !== null;

  return (
    <div className="page rooms-page room-page">
      <header className="room-header">
        <div className="room-header-main">
          <div className="room-header-title-row">
            <span className={`room-status-pill ${paused ? 'is-paused' : 'is-live'}`}>
              <span className="room-status-dot" aria-hidden="true" />
              {paused ? 'Paused' : 'Live'}
            </span>
            <h1 className="room-title">{state.room.title}</h1>
          </div>
          <p className="room-meta muted small">
            Hosted by <strong>{state.room.hostName}</strong> · Source: {state.room.sourceLabel} ·{' '}
            {state.room.contentKind === 'shared_note' ? 'Shared note' : 'Document / note snapshot'}
            {state.expiresAt ? ` · Ends ${formatExpiry(state.expiresAt)}` : ''}
          </p>
        </div>
        <div className="room-header-actions">
          <span className="room-connection muted small" role="status" aria-live="polite">
            {connectionLabel(state)}
          </span>
          {isHost && guestLink ? (
            <button type="button" className="btn btn-tonal btn-small" onClick={() => void copyInviteLink()}>
              <Icon name="user" size={14} /> Copy guest link
            </button>
          ) : null}
          <button type="button" className="btn btn-ghost btn-small" onClick={handleLeave}>
            Leave
          </button>
        </div>
      </header>

      {copied ? (
        <p className="room-inline-notice" role="status">
          {copied}
        </p>
      ) : null}
      {paused ? (
        <div className="room-banner room-banner-paused" role="alert">
          <Icon name="alert" size={16} />
          <div>
            <strong>Room paused.</strong>{' '}
            {state.notice ??
              'The host’s Goosh Cloud subscription isn’t active right now. New joins and changes are blocked; host close still works for cleanup.'}
          </div>
        </div>
      ) : null}
      {state.error && !paused ? (
        <p className="room-error" role="alert">
          {roomErrorMessage(state.error)}
        </p>
      ) : null}

      <section className="room-presence" aria-label="People in this room">
        <h2 className="room-section-label">In the room</h2>
        <ul className="room-presence-list">
          {state.presence.length === 0 ? (
            <li className="room-presence-empty muted small">Just you so far — share the link to invite people.</li>
          ) : (
            state.presence.map((person) => (
              <li
                key={person.sessionId}
                className="room-presence-chip"
                title={`${person.displayName} (${person.role})`}
              >
                <span
                  className="room-avatar"
                  style={{ background: person.color }}
                  aria-hidden="true"
                >
                  {(person.displayName || '?').slice(0, 1).toUpperCase()}
                </span>
                <span className="room-presence-name">{person.displayName}</span>
                {person.role === 'host' ? (
                  <span className="room-role-badge room-role-host">Host</span>
                ) : person.role === 'guest' ? (
                  <span className="room-role-badge room-role-guest">Guest</span>
                ) : person.role === 'viewer' ? (
                  <span className="room-role-badge">View only</span>
                ) : null}
                {person.sessionId === state.sessionId ? (
                  <span className="muted small">(you)</span>
                ) : null}
              </li>
            ))
          )}
        </ul>
      </section>

      {!isHost ? (
        <div className="room-banner room-banner-follow" role="region" aria-label="Follow host">
          <div className="room-follow-copy">
            <Icon name="book-open" size={16} />
            <span>
              {following
                ? `Following host${hostPosition ? ` — ${hostPosition.mode === 'listening' ? 'listening' : 'reading'} at ${Math.round(hostPosition.percent)}%` : ''}`
                : followPaused
                  ? 'Follow paused — you’re reading on your own.'
                  : 'Follow host is off.'}
            </span>
          </div>
          <div className="room-follow-actions">
            {following ? (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => sessionRef.current?.pauseFollow()}
              >
                Pause following
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-small"
                onClick={() => {
                  sessionRef.current?.resumeFollow();
                  if (hostPosition) {
                    readerRef.current?.scrollToBlock(hostPosition.blockId, hostPosition.percent, true);
                  }
                }}
              >
                {followPaused ? 'Resume following' : 'Follow host'}
              </button>
            )}
            {hostPosition && !following ? (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => readerRef.current?.scrollToBlock(hostPosition.blockId, hostPosition.percent, true)}
              >
                Jump to host
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="room-banner room-banner-host" role="region" aria-label="Host controls">
          <div className="room-follow-copy">
            <Icon name="book-open" size={16} />
            <span>
              You’re leading this room.{' '}
              {listening ? 'Listening mode is broadcasting your position.' : 'Followers see your live reading position.'}
            </span>
          </div>
          <div className="room-host-listen">
            <button
              type="button"
              className="btn btn-tonal btn-small"
              onClick={toggleListen}
              aria-pressed={listening}
            >
              <Icon name={listening ? 'pause' : 'volume'} size={14} />{' '}
              {listening ? 'Stop listening' : 'Listen'}
            </button>
          </div>
          {speechMessage ? (
            <p className="room-inline-notice" role="status">
              {speechMessage}
            </p>
          ) : null}
        </div>
      )}

      <div className="room-layout">
        <div className="room-layout-main">
          <RoomReader
            ref={readerRef}
            snapshot={state.snapshot}
            highlights={state.highlights}
            canInteract={state.canInteract}
            listeningBlockId={listeningBlockId}
            hostBlockId={hostPosition?.blockId ?? null}
            activeBlockId={activeBlockId}
            onActiveBlockChange={handleActiveBlockChange}
            onSelection={setSelection}
            onUserScroll={handleUserScroll}
          />
        </div>
        <RoomSidePanel
          role={state.role}
          canInteract={state.canInteract}
          activeBlockId={activeBlockId}
          activeBlockLabel={activeLabel}
          snapshotBlockExists={(blockId) => blockLabel.has(blockId)}
          highlights={state.highlights}
          comments={state.comments}
          selection={selection}
          onClearSelection={() => setSelection(null)}
          onShareHighlight={shareHighlight}
          onDeleteHighlight={deleteHighlight}
          onJumpToBlock={jumpToBlock}
          onAddComment={addComment}
          onDeleteComment={deleteComment}
        />
      </div>

      {isHost ? (
        <section className="room-host-panel" aria-label="Host room controls">
          <h2 className="room-section-label">Host controls</h2>
          {hostActionError ? (
            <p className="room-error" role="alert">
              {hostActionError}
            </p>
          ) : null}
          <p className="muted small">
            Guests only see this text snapshot and the shared highlights/comments while the room is open. Closing the room permanently deletes all room data.
          </p>
          <div className="room-host-actions">
            <button
              type="button"
              className="btn btn-tonal btn-small"
              onClick={() => void rotateInvite()}
              disabled={hostActionBusy}
            >
              <Icon name="rotate" size={14} /> Rotate guest link
            </button>
            {guestLink ? (
              <code className="room-guest-link" data-testid="room-guest-link">
                {guestLink}
              </code>
            ) : (
              <span className="muted small">
                No active guest link is shown here (it’s only returned once). Rotate to create a new link.
              </span>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => setModal('revoke')}
              disabled={hostActionBusy || !state.room.guestAccessEnabled}
            >
              Disable guest access
            </button>
            <button
              type="button"
              className="btn btn-danger btn-small"
              onClick={() => setModal('close')}
              disabled={hostActionBusy}
            >
              <Icon name="trash" size={14} /> Close room
            </button>
          </div>
          <h3 className="room-section-label">Guests</h3>
          {state.guests.length === 0 ? (
            <p className="muted small">No guests have joined yet.</p>
          ) : (
            <ul className="room-guest-list">
              {state.guests.map((guest) => (
                <li key={guest.id} className="room-guest-row" data-testid={`room-guest-${guest.id}`}>
                  <span className="room-guest-name">{guest.displayName}</span>
                  <span className="muted small">joined {formatTime(guest.joinedAt)}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small room-danger-link"
                    onClick={() => void removeGuest(guest.id)}
                  >
                    Remove guest
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      <Modal
        open={modal === 'close'}
        onClose={() => setModal(null)}
        title="Close this room?"
      >
        <p>
          Everyone will be disconnected and all room data — the text snapshot, guest link, guests, shared highlights, and comments — is permanently deleted.
        </p>
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setModal(null)}
            disabled={hostActionBusy}
          >
            Keep room open
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void closeRoom()}
            disabled={hostActionBusy}
            data-autofocus
          >
            {hostActionBusy ? 'Closing…' : 'Close and delete room'}
          </button>
        </div>
      </Modal>

      <Modal
        open={modal === 'revoke'}
        onClose={() => setModal(null)}
        title="Disable guest access?"
      >
        <p>
          New guests won’t be able to join, the current guest link stops working, and everyone currently in the room as a guest is removed. Members of the workspace can keep using the room.
        </p>
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setModal(null)}
            disabled={hostActionBusy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void revokeGuestAccess()}
            disabled={hostActionBusy}
            data-autofocus
          >
            {hostActionBusy ? 'Disabling…' : 'Disable guest access'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
