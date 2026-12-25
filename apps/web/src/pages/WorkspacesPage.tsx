import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAppStore } from '../state/store';
import {
  getWorkspacesGateway,
  ROLE_LABELS,
  workspacesAvailability,
  workspacesErrorMessage,
  WorkspacesException,
  type WorkspaceSummary,
} from '../lib/workspaces';
import { purgeInaccessibleSharedNotes } from '../lib/collab/cache';
import { Icon } from '../components/Icons';

export function WorkspacesPage() {
  const syncUi = useAppStore((s) => s.syncUi);
  const availability = workspacesAvailability({
    configured: syncUi.configured,
    hostedCloud: syncUi.hostedCloud,
    signedIn: syncUi.signedIn,
    entitlement: syncUi.entitlement,
  });
  const signedInConfigured = syncUi.configured && syncUi.signedIn;
  const canEditDisplayName = signedInConfigured;

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createName, setCreateName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createMessage, setCreateMessage] = useState<string | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);

  const [displayName, setDisplayName] = useState('');
  const [displayNameSaving, setDisplayNameSaving] = useState(false);
  const [displayNameError, setDisplayNameError] = useState<string | null>(null);
  const [displayNameMessage, setDisplayNameMessage] = useState<string | null>(null);

  const loadWorkspaces = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await getWorkspacesGateway().listWorkspaces();
      setWorkspaces(rows);
      await purgeInaccessibleSharedNotes(rows).catch(() => undefined);
    } catch (error) {
      setLoadError(workspacesErrorMessage(error));
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }, []);

  useEffect(() => {
    if (!signedInConfigured) {
      setWorkspaces([]);
      setLoadedOnce(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    getWorkspacesGateway()
      .listWorkspaces()
      .then((rows) => {
        if (!cancelled) {
          setWorkspaces(rows);
          void purgeInaccessibleSharedNotes(rows).catch(() => undefined);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(workspacesErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setLoadedOnce(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [signedInConfigured]);

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    const name = createName.trim();
    setCreateMessage(null);
    if (name.length < 1 || name.length > 80) {
      setCreateError(workspacesErrorMessage(new WorkspacesException('', 'invalid_name')));
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const workspace = await getWorkspacesGateway().createWorkspace(name);
      setWorkspaces((current) => {
        const next = current.filter((item) => item.id !== workspace.id);
        return [...next, workspace].sort((a, b) => {
          if (a.kind !== b.kind) return a.kind === 'personal' ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
      });
      setCreateName('');
      setCreateMessage(`Created “${workspace.name}”. Open it to invite people.`);
    } catch (error) {
      setCreateError(workspacesErrorMessage(error));
    } finally {
      setCreating(false);
    }
  };

  const submitDisplayName = async (event: FormEvent) => {
    event.preventDefault();
    if (displayNameSaving) return;
    setDisplayNameMessage(null);
    const trimmed = displayName.trim();
    if (trimmed.length < 1 || trimmed.length > 60) {
      setDisplayNameError(
        workspacesErrorMessage(new WorkspacesException('', 'invalid_display_name')),
      );
      return;
    }
    setDisplayNameSaving(true);
    setDisplayNameError(null);
    try {
      const saved = await getWorkspacesGateway().updateDisplayName(trimmed);
      setDisplayName(saved);
      setDisplayNameMessage('Display name saved.');
    } catch (error) {
      setDisplayNameError(workspacesErrorMessage(error));
    } finally {
      setDisplayNameSaving(false);
    }
  };

  const personal = workspaces.find((workspace) => workspace.kind === 'personal') ?? null;
  const shared = workspaces.filter((workspace) => workspace.kind === 'shared');

  return (
    <div className="page workspaces-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Shared workspaces</h1>
          <p className="page-subtitle">
            Collaborate with people you invite. Shared workspaces are separate
            from your personal library, and each member keeps their own local
            library on this device.
          </p>
        </div>
      </div>

      <div className="workspaces-privacy" role="note">
        <Icon name="user" size={18} />
        <div>
          <strong>Only people you invite can open a shared workspace.</strong>
          <p>
            Invite links are shown once, can be revoked, and expire. Members
            keep their own local library; shared co-editing and live rooms are
            the next Phase 8 step.
          </p>
        </div>
      </div>

      {!signedInConfigured ? (
        <section className="workspaces-gate" aria-labelledby="workspaces-gate-title">
          <h2 id="workspaces-gate-title">
            {availability.reason === 'signed_out'
              ? 'Sign in to share workspaces'
              : 'Shared workspaces need a backend'}
          </h2>
          <p>{availability.message}</p>
          {availability.reason === 'signed_out' ? (
            <p className="muted small">
              Invited friends can join with a free Goosh account once a host
              creates and shares an invite link.
            </p>
          ) : null}
          {availability.actionHref ? (
            <Link className="btn btn-primary" to={availability.actionHref}>
              {availability.actionLabel}
            </Link>
          ) : null}
        </section>
      ) : (
        <>
          {availability.available ? (
            <section className="workspaces-section" aria-labelledby="workspaces-create-title">
              <div className="workspaces-section-head">
                <div>
                  <h2 id="workspaces-create-title">Create shared workspace</h2>
                  <p className="muted small">
                    The creator becomes the owner and can invite editors,
                    commenters, and viewers.
                  </p>
                </div>
              </div>
              <form className="workspaces-form" onSubmit={(event) => void submitCreate(event)}>
                <label className="field-label" htmlFor="workspace-create-name">
                  Workspace name
                  <input
                    id="workspace-create-name"
                    className="input"
                    name="workspaceName"
                    type="text"
                    value={createName}
                    maxLength={80}
                    placeholder="Research group"
                    autoComplete="off"
                    disabled={creating}
                    onChange={(event) => {
                      setCreateName(event.target.value);
                      setCreateError(null);
                    }}
                  />
                </label>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={creating || createName.trim().length === 0}
                >
                  {creating ? 'Creating…' : 'Create shared workspace'}
                </button>
              </form>
              {createError ? (
                <p className="workspaces-error" role="alert">
                  {createError}
                </p>
              ) : null}
              {createMessage ? (
                <p className="workspaces-success" role="status">
                  {createMessage}
                </p>
              ) : null}
            </section>
          ) : (
            <section className="workspaces-gate" aria-labelledby="workspaces-gate-title">
              <h2 id="workspaces-gate-title">
                Cloud subscription needed to host shared workspaces
              </h2>
              <p>{availability.message}</p>
              <p className="muted small">
                Invited to a workspace? Shared workspaces you belong to appear
                below while the host’s plan is active.
              </p>
              {availability.actionHref ? (
                <Link className="btn btn-primary" to={availability.actionHref}>
                  {availability.actionLabel}
                </Link>
              ) : null}
            </section>
          )}

          {loading && !loadedOnce ? (
            <p className="workspaces-loading" role="status">
              Loading workspaces…
            </p>
          ) : null}
          {loadError ? (
            <div className="workspaces-error" role="alert">
              <span>{loadError}</span>
              <button
                type="button"
                className="btn btn-tonal btn-sm"
                onClick={() => void loadWorkspaces()}
              >
                Retry
              </button>
            </div>
          ) : null}

          <section className="workspaces-section" aria-labelledby="workspaces-personal-title">
            <h2 id="workspaces-personal-title">Personal workspace</h2>
            {personal ? (
              <div className="workspace-card workspace-card-personal">
                <div className="workspace-card-main">
                  <div className="workspace-card-title-row">
                    <span className="workspace-card-name">
                      {personal.name || 'Personal workspace'}
                    </span>
                    <span className="meta-chip">Personal</span>
                  </div>
                  <p className="muted small">
                    Local and private to you. Personal workspace metadata is
                    managed by your own account and isn’t shared.
                  </p>
                </div>
              </div>
            ) : (
              <p className="muted small">
                Your personal workspace is created automatically when you sign in.
              </p>
            )}
          </section>

          <section className="workspaces-section" aria-labelledby="workspaces-shared-title">
            <h2 id="workspaces-shared-title">Shared with you</h2>
            {shared.length === 0 ? (
              <p className="muted small">
                {availability.available
                  ? 'No shared workspaces yet. Create one above, or open an invite link someone sends you.'
                  : 'No shared workspaces yet. Open an invite link someone sends you to join one.'}
              </p>
            ) : (
              <ul className="workspace-list">
                {shared.map((workspace) => (
                  <li key={workspace.id}>
                    <div
                      className={`workspace-card ${workspace.hostActive ? '' : 'workspace-card-paused'}`}
                    >
                      <div className="workspace-card-main">
                        <div className="workspace-card-title-row">
                          <span className="workspace-card-name">{workspace.name}</span>
                          <span className={`role-badge role-${workspace.role}`}>
                            {ROLE_LABELS[workspace.role]}
                          </span>
                        </div>
                        <p className="muted small">
                          {workspace.memberCount} member
                          {workspace.memberCount === 1 ? '' : 's'}
                          {workspace.isOwner ? ' · You own this workspace' : ''}
                        </p>
                        {!workspace.hostActive ? (
                          <p className="workspaces-warning" role="status">
                            Host subscription paused — shared access is paused
                            for everyone until an owner renews. Local libraries
                            stay intact.
                          </p>
                        ) : null}
                      </div>
                      <Link
                        className="btn btn-tonal btn-sm"
                        to={`/workspaces/${workspace.id}`}
                        aria-label={`Open ${workspace.name}`}
                      >
                        Open
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {canEditDisplayName ? (
        <section className="workspaces-section" aria-labelledby="workspaces-profile-title">
          <h2 id="workspaces-profile-title">Your display name</h2>
          <p className="muted small">
            Shown to other members instead of your email. We never share your
            email with other members.
          </p>
          <form
            className="workspaces-form"
            onSubmit={(event) => void submitDisplayName(event)}
          >
            <label className="field-label" htmlFor="workspace-display-name">
              Display name
              <input
                id="workspace-display-name"
                className="input"
                name="displayName"
                type="text"
                value={displayName}
                maxLength={60}
                placeholder="How members see you"
                autoComplete="nickname"
                disabled={displayNameSaving}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  setDisplayNameError(null);
                  setDisplayNameMessage(null);
                }}
              />
            </label>
            <button
              type="submit"
              className="btn btn-tonal"
              disabled={displayNameSaving || displayName.trim().length === 0}
            >
              {displayNameSaving ? 'Saving…' : 'Save display name'}
            </button>
          </form>
          {displayNameError ? (
            <p className="workspaces-error" role="alert">
              {displayNameError}
            </p>
          ) : null}
          {displayNameMessage ? (
            <p className="workspaces-success" role="status">
              {displayNameMessage}
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
