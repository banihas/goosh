import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAppStore } from '../state/store';
import {
  getWorkspacesGateway,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  workspacesErrorMessage,
  WorkspacesException,
  type AcceptInvitationResult,
} from '../lib/workspaces';
import { Icon } from '../components/Icons';

type JoinState =
  | { status: 'idle' }
  | { status: 'accepting' }
  | { status: 'done'; result: AcceptInvitationResult }
  | { status: 'error'; message: string };

export function JoinWorkspacePage() {
  const { token = '' } = useParams();
  const syncUi = useAppStore((s) => s.syncUi);
  const [state, setState] = useState<JoinState>({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);
  const lastAttempt = useRef<string | null>(null);

  const configured = syncUi.configured;
  const signedIn = syncUi.signedIn;

  useEffect(() => {
    if (!configured || !signedIn) return;
    if (!token) {
      setState({
        status: 'error',
        message: workspacesErrorMessage(new WorkspacesException('', 'invite_invalid')),
      });
      return;
    }
    const key = `${token}:${attempt}`;
    if (lastAttempt.current === key) return;
    lastAttempt.current = key;
    let cancelled = false;
    setState({ status: 'accepting' });
    getWorkspacesGateway()
      .acceptInvitation(token)
      .then((result) => {
        if (!cancelled) setState({ status: 'done', result });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({ status: 'error', message: workspacesErrorMessage(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [configured, signedIn, token, attempt]);

  const retry = () => {
    lastAttempt.current = null;
    setAttempt((value) => value + 1);
  };

  return (
    <div className="page workspaces-page join-page">
      <div className="workspaces-state" aria-live="polite">
        <div className="workspaces-state-icon" aria-hidden="true">
          <Icon name="user" size={24} />
        </div>

        {!configured ? (
          <>
            <h1 className="page-title">Shared workspace invite</h1>
            <p>
              {workspacesErrorMessage(new WorkspacesException('', 'not_configured'))}
            </p>
            <Link className="btn btn-tonal" to="/">
              Back to Goosh
            </Link>
          </>
        ) : !signedIn ? (
          <>
            <h1 className="page-title">Join a shared workspace</h1>
            <p>
              A free Goosh account is all you need to join a shared workspace.
              Sign in or create an account under Sync &amp; Account, then reopen
              this invite link to accept it.
            </p>
            <div className="workspaces-state-actions">
              <Link className="btn btn-primary" to="/settings?section=sync">
                Sign in to join
              </Link>
              <Link className="btn btn-ghost" to="/workspaces">
                Shared workspaces
              </Link>
            </div>
          </>
        ) : state.status === 'accepting' || state.status === 'idle' ? (
          <>
            <h1 className="page-title">Joining shared workspace…</h1>
            <p role="status">Checking your invite link and adding you as a member.</p>
          </>
        ) : state.status === 'done' ? (
          <>
            <h1 className="page-title">
              {state.result.alreadyMember
                ? `You’re already in ${state.result.workspace.name}`
                : `You joined ${state.result.workspace.name}`}
            </h1>
            <p>
              {state.result.alreadyMember
                ? `Your existing role is ${ROLE_LABELS[state.result.role]}.`
                : `You’ve been added as ${ROLE_LABELS[state.result.role]}.`}
            </p>
            <p className="muted small">{ROLE_DESCRIPTIONS[state.result.role]}</p>
            <div className="workspaces-state-actions">
              <Link
                className="btn btn-primary"
                to={`/workspaces/${state.result.workspace.id}`}
              >
                Open workspace
              </Link>
              <Link className="btn btn-ghost" to="/workspaces">
                All shared workspaces
              </Link>
            </div>
          </>
        ) : (
          <>
            <h1 className="page-title">Couldn’t join this workspace</h1>
            <p role="alert">{state.message}</p>
            <p className="muted small">
              No workspace data was added. Ask an owner for a new invite link if
              this one can’t be used.
            </p>
            <div className="workspaces-state-actions">
              <button type="button" className="btn btn-primary" onClick={retry}>
                Try again
              </button>
              <Link className="btn btn-ghost" to="/workspaces">
                Back to workspaces
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
