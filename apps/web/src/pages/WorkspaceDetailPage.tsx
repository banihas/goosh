import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAppStore } from '../state/store';
import {
  EXPIRY_OPTIONS,
  formatWorkspaceDate,
  getWorkspacesGateway,
  INVITABLE_ROLE_OPTIONS,
  invitationStatusLabel,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  workspacesErrorMessage,
  WorkspacesException,
  type CreatedInvitation,
  type InvitableRole,
  type WorkspaceDetail,
  type WorkspaceInvitation,
  type WorkspaceMember,
  type WorkspaceRole,
} from '../lib/workspaces';
import { Icon } from '../components/Icons';
import { Modal } from '../components/ui';
import {
  getSharedNotesGateway,
  sharedNotesErrorMessage,
} from '../lib/collab/rpc';
import type { SharedNoteSummary } from '../lib/collab/types';
import {
  renameSharedNoteLocalCache,
  removeSharedNoteLocalData,
  upsertSharedNoteCache,
} from '../lib/collab/cache';

const NOTE_TEMPLATES: Array<{ value: string; label: string; markdown: string }> = [
  { value: 'blank', label: 'Blank note', markdown: '' },
  {
    value: 'meeting',
    label: 'Meeting notes',
    markdown: '# Meeting notes\n\n## Attendees\n\n- \n\n## Notes\n\n',
  },
  {
    value: 'research',
    label: 'Research outline',
    markdown: '# Research outline\n\n## Question\n\n## Sources\n\n## Findings\n\n',
  },
];

const ALL_ROLES: WorkspaceRole[] = ['owner', 'editor', 'commenter', 'viewer'];

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to selection fallback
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

export function WorkspaceDetailPage() {
  const { workspaceId = '' } = useParams();
  const navigate = useNavigate();
  const syncUi = useAppStore((s) => s.syncUi);
  const canQuery = syncUi.configured && syncUi.signedIn;

  const [detail, setDetail] = useState<WorkspaceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ code: string; message: string } | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [renameName, setRenameName] = useState('');
  const [inviteRole, setInviteRole] = useState<InvitableRole>('viewer');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteExpiry, setInviteExpiry] = useState(168);
  const [createdInvite, setCreatedInvite] = useState<CreatedInvitation | null>(null);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed' | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const [sharedNotes, setSharedNotes] = useState<SharedNoteSummary[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [notesCanEdit, setNotesCanEdit] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteTemplate, setNewNoteTemplate] = useState('blank');
  const [newNoteBusy, setNewNoteBusy] = useState(false);
  const [newNoteError, setNewNoteError] = useState<string | null>(null);
  const [renameNote, setRenameNote] = useState<SharedNoteSummary | null>(null);
  const [renameNoteTitle, setRenameNoteTitle] = useState('');
  const [renameNoteBusy, setRenameNoteBusy] = useState(false);
  const [renameNoteError, setRenameNoteError] = useState<string | null>(null);
  const [deleteNote, setDeleteNote] = useState<SharedNoteSummary | null>(null);
  const [deleteNoteBusy, setDeleteNoteBusy] = useState(false);
  const [deleteNoteError, setDeleteNoteError] = useState<string | null>(null);

  const refreshSharedNotes = useCallback(async () => {
    if (!workspaceId || !canQuery) {
      setSharedNotes([]);
      setNotesCanEdit(false);
      return;
    }
    setNotesLoading(true);
    setNotesError(null);
    try {
      const result = await getSharedNotesGateway().listSharedNotes(workspaceId);
      setSharedNotes(result.notes);
      setNotesCanEdit(result.canEdit);
    } catch (error) {
      setSharedNotes([]);
      setNotesCanEdit(false);
      setNotesError(sharedNotesErrorMessage(error));
    } finally {
      setNotesLoading(false);
    }
  }, [workspaceId, canQuery]);

  const refresh = useCallback(
    async (showLoading = false) => {
      if (!workspaceId || !canQuery) {
        setLoading(false);
        return;
      }
      if (showLoading) setLoading(true);
      setLoadError(null);
      try {
        const next = await getWorkspacesGateway().getWorkspace(workspaceId);
        setDetail(next);
        setRenameName(next.workspace.name);
      } catch (error) {
        const code = error instanceof WorkspacesException ? error.code : 'request_failed';
        setDetail(null);
        setLoadError({ code, message: workspacesErrorMessage(error) });
      } finally {
        if (showLoading) setLoading(false);
      }
    },
    [workspaceId, canQuery],
  );

  useEffect(() => {
    if (!canQuery) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void refresh(true);
  }, [canQuery, refresh]);

  const runAction = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setActionError(null);
    setActionMessage(null);
    try {
      await action();
    } catch (error) {
      setActionError(workspacesErrorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (detail) void refreshSharedNotes();
    else {
      setSharedNotes([]);
      setNotesCanEdit(false);
    }
    // Refresh the list when the workspace detail first loads for this id.
  }, [detail?.workspace.id, refreshSharedNotes]);

  const submitCreateSharedNote = async (event: FormEvent) => {
    event.preventDefault();
    if (newNoteBusy) return;
    const title = newNoteTitle.trim();
    if (title.length < 1 || title.length > 200) {
      setNewNoteError('Use 1–200 characters for the shared note title.');
      return;
    }
    setNewNoteBusy(true);
    setNewNoteError(null);
    try {
      const markdown =
        NOTE_TEMPLATES.find((template) => template.value === newNoteTemplate)?.markdown ?? '';
      const created = await getSharedNotesGateway().createSharedNote({
        workspaceId,
        title,
        markdown,
      });
      const workspaceLabel = detail?.workspace.name ?? 'Shared workspace';
      await upsertSharedNoteCache({
        id: created.id,
        workspaceId,
        workspaceName: workspaceLabel,
        title: created.title,
        markdown: created.markdown,
        createdAt: created.createdAt,
        updatedAt: created.updatedAt,
        canEdit: created.canEdit,
        canComment: created.canComment,
        role: created.role,
        snapshotSeq: created.snapshotSeq,
        latestSeq: created.latestSeq,
        appliedSeq: 0,
      }).catch(() => undefined);
      setNewNoteTitle('');
      navigate(`/workspaces/${encodeURIComponent(workspaceId)}/notes/${encodeURIComponent(created.id)}`);
    } catch (error) {
      setNewNoteError(sharedNotesErrorMessage(error));
    } finally {
      setNewNoteBusy(false);
    }
  };

  const openRenameSharedNote = (note: SharedNoteSummary) => {
    setRenameNote(note);
    setRenameNoteTitle(note.title);
    setRenameNoteError(null);
  };

  const submitRenameSharedNote = async (event: FormEvent) => {
    event.preventDefault();
    if (!renameNote || renameNoteBusy) return;
    const title = renameNoteTitle.trim();
    if (title.length < 1 || title.length > 200) {
      setRenameNoteError('Use 1–200 characters for the shared note title.');
      return;
    }
    setRenameNoteBusy(true);
    setRenameNoteError(null);
    try {
      const result = await getSharedNotesGateway().updateSharedNoteTitle(
        renameNote.id,
        title,
      );
      await renameSharedNoteLocalCache(
        renameNote.id,
        result.title,
        result.updatedAt,
      ).catch(() => undefined);
      await refreshSharedNotes();
      setActionMessage(`Renamed “${renameNote.title}”.`);
      setRenameNote(null);
    } catch (error) {
      setRenameNoteError(sharedNotesErrorMessage(error));
    } finally {
      setRenameNoteBusy(false);
    }
  };

  const submitDeleteSharedNote = async () => {
    if (!deleteNote || deleteNoteBusy) return;
    setDeleteNoteBusy(true);
    setDeleteNoteError(null);
    try {
      await getSharedNotesGateway().deleteSharedNote(deleteNote.id);
      await removeSharedNoteLocalData(deleteNote.id, workspaceId).catch(
        () => undefined,
      );
      await refreshSharedNotes();
      setActionMessage(`Deleted shared note “${deleteNote.title}”.`);
      setDeleteNote(null);
    } catch (error) {
      setDeleteNoteError(sharedNotesErrorMessage(error));
    } finally {
      setDeleteNoteBusy(false);
    }
  };

  const submitRename = async (event: FormEvent) => {
    event.preventDefault();
    const name = renameName.trim();
    if (name.length < 1 || name.length > 80) {
      setActionError(
        workspacesErrorMessage(new WorkspacesException('', 'invalid_name')),
      );
      return;
    }
    await runAction('rename', async () => {
      await getWorkspacesGateway().renameWorkspace(workspaceId, name);
      await refresh(false);
      setActionMessage('Workspace renamed.');
    });
  };

  const changeRole = async (member: WorkspaceMember, role: WorkspaceRole) => {
    await runAction(`role-${member.userId}`, async () => {
      await getWorkspacesGateway().updateMemberRole(workspaceId, member.userId, role);
      await refresh(false);
      setActionMessage(
        `${member.displayName} is now ${ROLE_LABELS[role].toLowerCase()}.`,
      );
    });
  };

  const removeMember = async (member: WorkspaceMember) => {
    await runAction(`remove-${member.userId}`, async () => {
      await getWorkspacesGateway().removeMember(workspaceId, member.userId);
      if (member.isYou) {
        navigate('/workspaces');
        return;
      }
      await refresh(false);
      setActionMessage(`Removed ${member.displayName}.`);
    });
  };

  const submitInvite = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedEmail = inviteEmail.trim();
    if (trimmedEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
      setActionError(
        workspacesErrorMessage(new WorkspacesException('', 'invalid_email')),
      );
      return;
    }
    await runAction('invite-create', async () => {
      const created = await getWorkspacesGateway().createInvitation({
        workspaceId,
        role: inviteRole,
        email: trimmedEmail || undefined,
        expiresInHours: inviteExpiry,
      });
      setCreatedInvite(created);
      setCopyStatus(null);
      setInviteEmail('');
      await refresh(false);
      setActionMessage('Invite link created. Copy it now — it is shown once.');
    });
  };

  const revokeInvitation = async (invitation: WorkspaceInvitation) => {
    await runAction(`revoke-${invitation.id}`, async () => {
      await getWorkspacesGateway().revokeInvitation(workspaceId, invitation.id);
      await refresh(false);
      setActionMessage('Invite link revoked.');
    });
  };

  const confirmDelete = async () => {
    if (busy) return;
    setBusy('delete');
    setActionError(null);
    setActionMessage(null);
    try {
      await getWorkspacesGateway().deleteWorkspace(workspaceId);
      setDeleteOpen(false);
      navigate('/workspaces');
    } catch (error) {
      setDeleteOpen(false);
      setActionError(workspacesErrorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const copyInvite = async () => {
    if (!createdInvite) return;
    const copied = await copyTextToClipboard(createdInvite.joinUrl);
    setCopyStatus(copied ? 'copied' : 'failed');
  };

  if (!syncUi.configured) {
    return (
      <div className="page workspaces-page">
        <div className="workspaces-state" role="note">
          <h1 className="page-title">Shared workspace</h1>
          <p>{workspacesErrorMessage(new WorkspacesException('', 'not_configured'))}</p>
          <Link className="btn btn-tonal" to="/workspaces">
            Back to workspaces
          </Link>
        </div>
      </div>
    );
  }

  if (!syncUi.signedIn) {
    return (
      <div className="page workspaces-page">
        <div className="workspaces-state" role="note">
          <h1 className="page-title">Sign in to open this workspace</h1>
          <p>
            {workspacesErrorMessage(new WorkspacesException('', 'unauthorized'))}
          </p>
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

  if (loading && !detail) {
    return (
      <div className="page workspaces-page">
        <p role="status">Loading shared workspace…</p>
      </div>
    );
  }

  if (loadError && !detail) {
    const paused = loadError.code === 'host_inactive';
    const heading =
      paused
        ? 'Workspace paused'
        : loadError.code === 'not_member'
          ? 'You don’t have access to this workspace'
          : loadError.code === 'not_found'
            ? 'Workspace not found'
            : 'Couldn’t open this workspace';
    return (
      <div className="page workspaces-page">
        <div className="workspaces-state" role={paused ? 'status' : 'alert'}>
          <h1 className="page-title">{heading}</h1>
          <p>{loadError.message}</p>
          {paused ? (
            <p className="muted small">
              Each member’s local library stays on their device. Access returns
              when an owner renews the host subscription.
            </p>
          ) : null}
          <div className="workspaces-state-actions">
            {!paused && loadError.code !== 'not_member' && loadError.code !== 'not_found' ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void refresh(true)}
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

  if (!detail) {
    return (
      <div className="page workspaces-page">
        <div className="workspaces-state">
          <p>Shared workspace unavailable.</p>
          <Link className="btn btn-tonal" to="/workspaces">
            Back to workspaces
          </Link>
        </div>
      </div>
    );
  }

  const { workspace, members, invitations } = detail;
  const isOwner = workspace.role === 'owner';
  const ownerCount = members.filter((member) => member.role === 'owner').length;
  const self = members.find((member) => member.isYou) ?? null;
  const isLastOwner = workspace.role === 'owner' && ownerCount <= 1;
  const pendingInvitations = invitations.filter((invitation) => invitation.status !== 'accepted');

  return (
    <div className="page workspaces-page workspace-detail-page">
      <div className="workspace-detail-top">
        <Link className="link-btn" to="/workspaces">
          <Icon name="arrow-left" size={16} />
          Shared workspaces
        </Link>
      </div>

      <div className="page-head">
        <div>
          <h1 className="page-title">{workspace.name}</h1>
          <p className="page-subtitle">
            Shared workspace · {workspace.memberCount} member
            {workspace.memberCount === 1 ? '' : 's'}
          </p>
        </div>
        <div className="workspace-head-actions">
          <Link className="btn btn-tonal btn-sm" to="/rooms">
            <Icon name="book-open" size={14} /> Live rooms
          </Link>
          <span className={`role-badge role-${workspace.role}`}>
            Your role: {ROLE_LABELS[workspace.role]}
          </span>
        </div>
      </div>

      <div className="workspaces-privacy" role="note">
        <Icon name="user" size={18} />
        <div>
          <strong>Only people you invite can open this workspace.</strong>
          <p>
            {ROLE_DESCRIPTIONS[workspace.role]} Each member keeps their own local
            library; we never show member emails to each other.
          </p>
        </div>
      </div>

      {actionError ? (
        <p className="workspaces-error" role="alert">
          {actionError}
        </p>
      ) : null}
      {actionMessage ? (
        <p className="workspaces-success" role="status">
          {actionMessage}
        </p>
      ) : null}

      <section className="workspaces-section shared-notes-section" aria-labelledby="shared-notes-title">
        <div className="workspaces-section-head">
          <div>
            <h2 id="shared-notes-title">Shared notes</h2>
            <p className="muted small">
              Co-edited notes live only in this shared workspace. Members with
              owner or editor roles can edit and comment; commenters can add
              comments; viewers read only.
            </p>
          </div>
        </div>

        {notesError ? (
          <p className="workspaces-error" role="alert">
            {notesError}
          </p>
        ) : null}

        {notesCanEdit || workspace.role === 'owner' || workspace.role === 'editor' ? (
          <form className="workspaces-form shared-note-create-form" onSubmit={(event) => void submitCreateSharedNote(event)}>
            <label className="field-label" htmlFor="shared-note-new-title">
              New shared note title
              <input
                id="shared-note-new-title"
                className="input"
                name="sharedNoteTitle"
                type="text"
                value={newNoteTitle}
                maxLength={200}
                placeholder="e.g. Launch plan"
                disabled={newNoteBusy}
                onChange={(event) => setNewNoteTitle(event.target.value)}
              />
            </label>
            <label className="field-label" htmlFor="shared-note-new-template">
              Starting template
              <select
                id="shared-note-new-template"
                className="workspace-select"
                value={newNoteTemplate}
                disabled={newNoteBusy}
                onChange={(event) => setNewNoteTemplate(event.target.value)}
              >
                {NOTE_TEMPLATES.map((template) => (
                  <option key={template.value} value={template.value}>
                    {template.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={newNoteBusy || newNoteTitle.trim().length === 0}
            >
              {newNoteBusy ? 'Creating…' : 'Create shared note'}
            </button>
          </form>
        ) : null}
        {newNoteError ? (
          <p className="workspaces-error" role="alert">
            {newNoteError}
          </p>
        ) : null}

        {notesLoading && sharedNotes.length === 0 ? (
          <p className="muted small" role="status">
            Loading shared notes…
          </p>
        ) : sharedNotes.length === 0 ? (
          <p className="muted small">
            {notesCanEdit || workspace.role === 'owner' || workspace.role === 'editor'
              ? 'No shared notes yet. Create the first one above.'
              : 'No shared notes in this workspace yet.'}
          </p>
        ) : (
          <ul className="shared-note-list">
            {sharedNotes.map((note) => (
              <li key={note.id} className="shared-note-row">
                <div className="shared-note-main">
                  <div className="shared-note-title-line">
                    <Link
                      className="shared-note-link"
                      to={`/workspaces/${encodeURIComponent(workspaceId)}/notes/${encodeURIComponent(note.id)}`}
                    >
                      {note.title}
                    </Link>
                    <span className="format-badge shared-badge">Shared</span>
                  </div>
                  <span className="muted small">
                    Updated {formatWorkspaceDate(note.updatedAt)}
                    {note.updatedByName ? ` by ${note.updatedByName}` : ''}
                    {note.updatedBy && !note.updatedByName ? ' by a workspace member' : ''}
                  </span>
                </div>
                {notesCanEdit || workspace.role === 'owner' || workspace.role === 'editor' ? (
                  <div className="shared-note-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={`Rename shared note ${note.title}`}
                      onClick={() => openRenameSharedNote(note)}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      aria-label={`Delete shared note ${note.title}`}
                      onClick={() => {
                        setDeleteNote(note);
                        setDeleteNoteError(null);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {!notesCanEdit && workspace.role !== 'owner' && workspace.role !== 'editor' ? (
          <p className="muted small shared-notes-readonly-hint">
            {workspace.role === 'commenter'
              ? 'You can comment inside shared notes; only owners and editors can create, rename, or delete them.'
              : 'You have read-only access to shared notes; only owners and editors can change them.'}
          </p>
        ) : null}
      </section>

      {isOwner ? (
        <section className="workspaces-section" aria-labelledby="workspace-rename-title">
          <h2 id="workspace-rename-title">Workspace name</h2>
          <form className="workspaces-form" onSubmit={(event) => void submitRename(event)}>
            <label className="field-label" htmlFor="workspace-rename-input">
              Name
              <input
                id="workspace-rename-input"
                className="input"
                name="workspaceName"
                type="text"
                value={renameName}
                maxLength={80}
                disabled={busy === 'rename'}
                onChange={(event) => setRenameName(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="btn btn-tonal"
              disabled={busy === 'rename' || renameName.trim().length === 0}
            >
              {busy === 'rename' ? 'Saving…' : 'Save name'}
            </button>
          </form>
        </section>
      ) : null}

      <section className="workspaces-section" aria-labelledby="workspace-members-title">
        <div className="workspaces-section-head">
          <div>
            <h2 id="workspace-members-title">Members ({members.length})</h2>
            <p className="muted small">
              {isOwner
                ? 'Owners can change roles or remove members. A workspace always needs at least one owner.'
                : 'Only workspace owners can change roles or remove members.'}
            </p>
          </div>
        </div>
        <ul className="workspace-member-list">
          {members.map((member) => {
            const roleBusy = busy === `role-${member.userId}`;
            const removeBusy = busy === `remove-${member.userId}`;
            return (
              <li key={member.userId} className="workspace-member-row">
                <div className="workspace-member-main">
                  <span className="workspace-member-name">{member.displayName}</span>
                  {member.isYou ? <span className="meta-chip">You</span> : null}
                  {!isOwner ? (
                    <span className={`role-badge role-${member.role}`}>
                      {ROLE_LABELS[member.role]}
                    </span>
                  ) : null}
                </div>
                {isOwner ? (
                  <div className="workspace-member-actions">
                    <label className="sr-only" htmlFor={`member-role-${member.userId}`}>
                      Role for {member.displayName}
                    </label>
                    <select
                      id={`member-role-${member.userId}`}
                      className="workspace-select"
                      value={member.role}
                      disabled={roleBusy || busy !== null}
                      aria-label={`Role for ${member.displayName}`}
                      onChange={(event) =>
                        void changeRole(member, event.target.value as WorkspaceRole)
                      }
                    >
                      {ALL_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {ROLE_LABELS[role]}
                        </option>
                      ))}
                    </select>
                    {!member.isYou ? (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={removeBusy || busy !== null}
                        aria-label={`Remove ${member.displayName}`}
                        onClick={() => void removeMember(member)}
                      >
                        {removeBusy ? 'Removing…' : 'Remove'}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        {self && !isLastOwner ? (
          <div className="workspace-member-leave">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy === `remove-${self.userId}`}
              onClick={() => void removeMember(self)}
            >
              {busy === `remove-${self.userId}` ? 'Leaving…' : 'Leave workspace'}
            </button>
          </div>
        ) : isLastOwner ? (
          <p className="muted small">
            You’re the only owner. Promote another member to owner before leaving.
          </p>
        ) : null}
      </section>

      {isOwner ? (
        <section className="workspaces-section" aria-labelledby="workspace-invite-title">
          <div className="workspaces-section-head">
            <div>
              <h2 id="workspace-invite-title">Invite people</h2>
              <p className="muted small">
                Invite links are single-use, expire, and can be revoked. Raw
                links are shown once and stored only as hashes.
              </p>
            </div>
          </div>
          <form className="workspaces-form workspaces-invite-form" onSubmit={(event) => void submitInvite(event)}>
            <label className="field-label" htmlFor="workspace-invite-role">
              Role
              <select
                id="workspace-invite-role"
                className="workspace-select"
                value={inviteRole}
                disabled={busy === 'invite-create'}
                onChange={(event) => setInviteRole(event.target.value as InvitableRole)}
              >
                {INVITABLE_ROLE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label} — {option.description}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted small workspaces-invite-hint">
              {INVITABLE_ROLE_OPTIONS.find((option) => option.value === inviteRole)?.description}
            </p>
            <label className="field-label" htmlFor="workspace-invite-email">
              Email (optional)
              <input
                id="workspace-invite-email"
                className="input"
                name="inviteEmail"
                type="email"
                value={inviteEmail}
                placeholder="Bind this link to one email"
                autoComplete="off"
                disabled={busy === 'invite-create'}
                onChange={(event) => setInviteEmail(event.target.value)}
              />
            </label>
            <label className="field-label" htmlFor="workspace-invite-expiry">
              Expires
              <select
                id="workspace-invite-expiry"
                className="workspace-select"
                value={inviteExpiry}
                disabled={busy === 'invite-create'}
                onChange={(event) => setInviteExpiry(Number(event.target.value))}
              >
                {EXPIRY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy === 'invite-create'}
            >
              {busy === 'invite-create' ? 'Creating…' : 'Create invite link'}
            </button>
          </form>

          {createdInvite ? (
            <div className="workspace-invite-created" role="status">
              <p className="workspaces-warning">
                <strong>This link is shown once.</strong> Copy it now and send it
                to {createdInvite.invitation.email ?? 'the person you’re inviting'}.
                Goosh can’t show it again — revoke it and create a new link if it’s lost.
              </p>
              <label className="field-label" htmlFor="workspace-created-invite-link">
                One-time invite link ({ROLE_LABELS[createdInvite.invitation.role]})
                <input
                  id="workspace-created-invite-link"
                  className="input"
                  type="text"
                  readOnly
                  value={createdInvite.joinUrl}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </label>
              <div className="workspace-invite-created-actions">
                <button
                  type="button"
                  className="btn btn-tonal"
                  onClick={() => void copyInvite()}
                >
                  Copy invite link
                </button>
                {copyStatus === 'copied' ? (
                  <span className="muted small" role="status">
                    Copied.
                  </span>
                ) : copyStatus === 'failed' ? (
                  <span className="workspaces-error" role="alert">
                    Couldn’t copy automatically — select the link and copy it.
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="workspace-pending-invites">
            <h3>Pending invitations</h3>
            {pendingInvitations.length === 0 ? (
              <p className="muted small">
                No pending invites. Links are shown only when created; revoke and
                recreate one if it was lost.
              </p>
            ) : (
              <ul className="workspace-invite-list">
                {pendingInvitations.map((invitation) => (
                  <li key={invitation.id} className="workspace-invite-row">
                    <div className="workspace-invite-main">
                      <span className={`role-badge role-${invitation.role}`}>
                        {ROLE_LABELS[invitation.role]}
                      </span>
                      <span>{invitation.email ?? 'Anyone with the link'}</span>
                      <span className={`invite-status invite-status-${invitation.status}`}>
                        {invitationStatusLabel(invitation.status)}
                      </span>
                    </div>
                    <span className="muted small">
                      {invitation.status === 'pending'
                        ? `Expires ${formatWorkspaceDate(invitation.expiresAt)}`
                        : invitation.status === 'expired'
                          ? `Expired ${formatWorkspaceDate(invitation.expiresAt)}`
                          : `Was due ${formatWorkspaceDate(invitation.expiresAt)}`}
                    </span>
                    {invitation.status === 'pending' ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busy === `revoke-${invitation.id}` || busy !== null}
                        aria-label={`Revoke invite for ${invitation.email ?? invitation.role}`}
                        onClick={() => void revokeInvitation(invitation)}
                      >
                        {busy === `revoke-${invitation.id}` ? 'Revoking…' : 'Revoke'}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ) : (
        <section className="workspaces-section" aria-labelledby="workspace-invite-readonly-title">
          <h2 id="workspace-invite-readonly-title">Invitations</h2>
          <p className="muted small">
            Only workspace owners can invite people or revoke invite links.
          </p>
        </section>
      )}

      {isOwner ? (
        <section className="workspaces-section workspaces-danger-zone" aria-labelledby="workspace-delete-title">
          <h2 id="workspace-delete-title">Delete workspace</h2>
          <p className="muted small">
            Delete this shared workspace for everyone. Hosted publications must
            be unpublished first; each member’s local library stays intact.
          </p>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => setDeleteOpen(true)}
          >
            Delete shared workspace
          </button>
        </section>
      ) : null}

      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Delete shared workspace"
      >
        <div className="modal-form">
          <p>
            Delete “{workspace.name}” for everyone? This removes all{' '}
            {members.length} member{members.length === 1 ? '' : 's'} and revokes
            every pending invite link. Shared data in this workspace is removed;
            each member’s local library stays on their device.
          </p>
          <p className="muted small">
            Workspaces with hosted publications can’t be deleted until those
            publications are unpublished and removed.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setDeleteOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              data-autofocus
              disabled={busy === 'delete'}
              onClick={() => void confirmDelete()}
            >
              {busy === 'delete' ? 'Deleting…' : 'Delete workspace'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={renameNote !== null}
        onClose={() => setRenameNote(null)}
        title="Rename shared note"
      >
        <form className="modal-form" onSubmit={(event) => void submitRenameSharedNote(event)}>
          <label className="field-label" htmlFor="shared-note-rename-title">
            Shared note title
            <input
              id="shared-note-rename-title"
              className="input"
              name="sharedNoteRenameTitle"
              type="text"
              value={renameNoteTitle}
              maxLength={200}
              disabled={renameNoteBusy}
              onChange={(event) => setRenameNoteTitle(event.target.value)}
            />
          </label>
          {renameNoteError ? (
            <p className="workspaces-error" role="alert">
              {renameNoteError}
            </p>
          ) : null}
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setRenameNote(null)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={renameNoteBusy || renameNoteTitle.trim().length === 0}
            >
              {renameNoteBusy ? 'Saving…' : 'Save title'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={deleteNote !== null}
        onClose={() => setDeleteNote(null)}
        title="Delete shared note"
      >
        <div className="modal-form">
          <p>
            Delete “{deleteNote?.title ?? 'this note'}” for everyone in this
            workspace? Its edit history and comments stop being available, and
            cached copies are cleared from each device when refreshed.
          </p>
          {deleteNoteError ? (
            <p className="workspaces-error" role="alert">
              {deleteNoteError}
            </p>
          ) : null}
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setDeleteNote(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={deleteNoteBusy}
              onClick={() => void submitDeleteSharedNote()}
            >
              {deleteNoteBusy ? 'Deleting…' : 'Delete shared note'}
            </button>
          </div>
        </div>
      </Modal>

    </div>
  );
}
