import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { Icon } from '../components/Icons';
import { RoomView } from '../components/RoomView';
import {
  RoomsException,
  defaultRoomGuestStore,
  getRoomsGateway,
  roomErrorMessage,
  type RoomErrorCode,
  type RoomJoinResult,
} from '../lib/rooms';

function joinedDisplayName(result: RoomJoinResult): string {
  if (result.viewerName) return result.viewerName;
  if (result.role === 'guest') return 'Guest';
  return result.room.hostName;
}

function rememberGuestSession(
  inviteToken: string | null,
  result: RoomJoinResult,
): void {
  if (!result.guestToken) return;
  defaultRoomGuestStore().remember({
    inviteToken,
    roomId: result.room.id,
    guestToken: result.guestToken,
    expiresAt: result.expiresAt,
  });
}

type Phase = 'checking' | 'name' | 'joining' | 'joined' | 'error';

interface JoinErrorState {
  code: RoomErrorCode;
  message: string;
  canRetry: boolean;
}

interface JoinedState {
  initial: RoomJoinResult;
  inviteToken: string | null;
  joinPath: string | null;
  displayName: string;
}

function errorState(error: unknown): JoinErrorState {
  const code = error instanceof RoomsException ? error.code : 'request_failed';
  const retryable =
    code === 'offline' ||
    code === 'storage_error' ||
    code === 'rate_limited' ||
    code === 'room_full' ||
    code === 'request_failed';
  return { code, message: roomErrorMessage(error), canRetry: retryable };
}

function errorTitle(code: RoomErrorCode): string {
  switch (code) {
    case 'invite_invalid':
      return 'This room link isn’t valid';
    case 'invite_expired':
      return 'This room link expired';
    case 'room_closed':
      return 'This room has ended';
    case 'room_expired':
      return 'This room expired';
    case 'guest_revoked':
      return 'Guest access is off';
    case 'host_inactive':
      return 'This room is paused';
    case 'room_full':
      return 'This room is full';
    case 'rate_limited':
      return 'Slow down a moment';
    case 'not_configured':
      return 'Live rooms need Goosh Cloud';
    case 'offline':
      return 'Can’t reach Goosh Cloud';
    default:
      return 'Couldn’t open this room';
  }
}

function inviteTokenLooksValid(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}

export function RoomPage({ mode }: { mode: 'member' | 'invite' }) {
  const params = useParams();
  const navigate = useNavigate();
  const syncUi = useAppStore((state) => state.syncUi);
  const gateway = getRoomsGateway();
  const inviteToken = mode === 'invite' ? params.token ?? '' : null;
  const roomId = mode === 'member' ? params.roomId ?? '' : null;

  const [phase, setPhase] = useState<Phase>('checking');
  const [error, setError] = useState<JoinErrorState | null>(null);
  const [joined, setJoined] = useState<JoinedState | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const attemptRef = useRef(0);

  const defaultName = syncUi.email ? syncUi.email.split('@')[0].slice(0, 40) : '';

  const enterNameStep = useCallback(
    (prefill?: string) => {
      setDisplayName((current) => current || prefill || defaultName);
      setPhase('name');
    },
    [defaultName],
  );

  useEffect(() => {
    if (phase === 'name') return;
    if (phase === 'joined') return;
    if (phase === 'joining') return;
    // Session restore is async on page load; wait for it before deciding
    // member vs guest vs signed-out so deep links don't flash an error.
    if (syncUi.loading) {
      setPhase('checking');
      return;
    }
    if (attemptRef.current === attempt && phase !== 'checking') return;
    attemptRef.current = attempt;

    let cancelled = false;
    setError(null);
    setPhase('checking');

    if (!syncUi.configured) {
      setError({
        code: 'not_configured',
        message: roomErrorMessage(new RoomsException('', 'not_configured')),
        canRetry: false,
      });
      setPhase('error');
      return;
    }

    if (mode === 'invite') {
      const token = inviteToken ?? '';
      if (!inviteTokenLooksValid(token)) {
        setError({
          code: 'invite_invalid',
          message: roomErrorMessage(new RoomsException('', 'invite_invalid')),
          canRetry: false,
        });
        setPhase('error');
        return;
      }
      const existingGuest = defaultRoomGuestStore().getForInvite(token);
      const run = async () => {
        try {
          if (existingGuest) {
            const result = await gateway.joinRoom({
              inviteToken: token,
              guestToken: existingGuest,
            });
            if (cancelled) return;
            rememberGuestSession(token, result);
            setJoined({
              initial: result,
              inviteToken: token,
              joinPath: result.guestToken ? `/room/${token}` : null,
              displayName: joinedDisplayName(result),
            });
            setPhase('joined');
            return;
          }
          if (syncUi.signedIn) {
            try {
              const result = await gateway.joinRoom({ inviteToken: token });
              if (cancelled) return;
              rememberGuestSession(token, result);
              setJoined({
                initial: result,
                inviteToken: token,
                joinPath: result.role === 'host' ? `/room/${token}` : null,
                displayName: joinedDisplayName(result),
              });
              setPhase('joined');
              return;
            } catch (memberError) {
              if (cancelled) return;
              if (
                memberError instanceof RoomsException &&
                memberError.code === 'invalid_display_name'
              ) {
                enterNameStep(defaultName);
                return;
              }
              throw memberError;
            }
          }
          if (cancelled) return;
          enterNameStep(defaultName);
        } catch (joinError) {
          if (cancelled) return;
          setError(errorState(joinError));
          setPhase('error');
        }
      };
      void run();
      return () => {
        cancelled = true;
      };
    }

    // Member room route: /rooms/:roomId
    if (!roomId) {
      setError({
        code: 'invalid_input',
        message: roomErrorMessage(new RoomsException('', 'invalid_input')),
        canRetry: false,
      });
      setPhase('error');
      return;
    }
    if (!syncUi.signedIn) {
      setError({
        code: 'unauthorized',
        message:
          'Sign in to join this room as a workspace member, or open the guest link the host shared with you.',
        canRetry: false,
      });
      setPhase('error');
      return;
    }
    let memberCancelled = false;
    gateway
      .joinRoom({ roomId })
      .then((result) => {
        if (memberCancelled) return;
        setJoined({
          initial: result,
          inviteToken: null,
          joinPath: null,
          displayName: joinedDisplayName(result),
        });
        setPhase('joined');
      })
      .catch((joinError: unknown) => {
        if (memberCancelled) return;
        setError(errorState(joinError));
        setPhase('error');
      });
    return () => {
      memberCancelled = true;
    };
  }, [
    mode,
    inviteToken,
    roomId,
    syncUi.configured,
    syncUi.signedIn,
    syncUi.loading,
    attempt,
    gateway,
    enterNameStep,
    defaultName,
    phase,
  ]);

  const submitGuestName = async (event: FormEvent) => {
    event.preventDefault();
    const token = inviteToken ?? '';
    const trimmed = displayName.replace(/\s+/g, ' ').trim();
    if (trimmed.length < 1 || trimmed.length > 40) {
      setNameError('Enter a display name between 1 and 40 characters.');
      return;
    }
    setNameError(null);
    setPhase('joining');
    try {
      const result = await gateway.joinRoom({
        inviteToken: token,
        displayName: trimmed,
      });
      rememberGuestSession(token, result);
      setJoined({
        initial: result,
        inviteToken: token,
        joinPath: result.guestToken ? `/room/${token}` : null,
        displayName: trimmed,
      });
      setPhase('joined');
    } catch (joinError) {
      setError(errorState(joinError));
      setPhase('error');
    }
  };

  const retry = () => {
    setJoined(null);
    setError(null);
    setPhase('checking');
    setAttempt((value) => value + 1);
  };

  if (phase === 'joined' && joined) {
    return (
      <RoomView
        gateway={gateway}
        initial={joined.initial}
        inviteToken={joined.inviteToken}
        joinPath={joined.joinPath}
        mode={mode}
        displayName={joined.displayName}
        onLeave={() => navigate('/rooms', { replace: true })}
      />
    );
  }

  if (phase === 'checking') {
    return (
      <div className="page rooms-page">
        <div className="workspaces-state" role="status" aria-live="polite">
          <div className="workspaces-state-icon" aria-hidden="true">
            <Icon name="user" size={24} />
          </div>
          <h1 className="page-title">Opening live room…</h1>
          <p>Checking the room link and your access.</p>
        </div>
      </div>
    );
  }

  if (phase === 'name' || phase === 'joining') {
    const joining = phase === 'joining';
    return (
      <div className="page rooms-page">
        <div className="workspaces-state room-join-card" aria-live="polite">
          <div className="workspaces-state-icon" aria-hidden="true">
            <Icon name="user" size={24} />
          </div>
          <h1 className="page-title">Join live room as a guest</h1>
          <p>
            Anyone with this link can join as a guest and see the room content; you don’t need an account.
          </p>
          <p className="muted small">
            Guests see a text snapshot of the item while the room is open, plus shared highlights and comments. Your display name is visible to everyone in the room.
          </p>
          {syncUi.signedIn ? (
            <p className="muted small">
              You’re signed in, but not a member of this room’s workspace, so you’ll join as a guest.
            </p>
          ) : null}
          <form className="room-name-form" onSubmit={submitGuestName}>
            <label className="room-field-label" htmlFor="room-guest-name">
              Display name
            </label>
            <input
              id="room-guest-name"
              name="display-name"
              className="room-input"
              type="text"
              autoComplete="nickname"
              maxLength={40}
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="Your name (e.g. Sam)"
              required
              disabled={joining}
              data-autofocus
            />
            {nameError ? (
              <p className="room-error" role="alert">
                {nameError}
              </p>
            ) : null}
            <div className="room-form-actions">
              <button type="submit" className="btn btn-primary" disabled={joining}>
                {joining ? 'Joining…' : 'Join as guest'}
              </button>
              <Link className="btn btn-ghost" to="/">
                Back to Goosh
              </Link>
            </div>
          </form>
        </div>
      </div>
    );
  }

  if (error) {
    const title = errorTitle(error.code);
    return (
      <div className="page rooms-page">
        <div className="workspaces-state" role="alert">
          <div className="workspaces-state-icon" aria-hidden="true">
            <Icon name="alert" size={24} />
          </div>
          <h1 className="page-title">{title}</h1>
          <p>{error.message}</p>
          {mode === 'invite' && error.code === 'invite_invalid' ? (
            <p className="muted small">
              Ask the host for a fresh guest link — rotated or closed links stop working.
            </p>
          ) : null}
          {error.code === 'guest_revoked' ? (
            <p className="muted small">
              You can reopen the link to rejoin if guest access is turned back on, or sign in as a workspace member.
            </p>
          ) : null}
          <div className="workspaces-state-actions">
            {error.canRetry ? (
              <button type="button" className="btn btn-primary" onClick={retry}>
                Try again
              </button>
            ) : null}
            {mode === 'invite' && error.code !== 'not_configured' ? (
              <button type="button" className="btn btn-ghost" onClick={retry}>
                Reopen link
              </button>
            ) : null}
            <Link className="btn btn-ghost" to="/">
              Home
            </Link>
            <Link className="btn btn-ghost" to="/rooms">
              Live rooms
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return null;
}
