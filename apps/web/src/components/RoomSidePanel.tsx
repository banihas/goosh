import {
  useMemo,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type {
  RoomComment,
  RoomHighlight,
  RoomHighlightColor,
  RoomRole,
} from '../lib/rooms';
import type { RoomReaderSelection } from './RoomReader';

const HIGHLIGHT_COLORS: Array<{ value: RoomHighlightColor; label: string }> = [
  { value: 'amber', label: 'Amber' },
  { value: 'rose', label: 'Rose' },
  { value: 'teal', label: 'Teal' },
  { value: 'violet', label: 'Violet' },
];

function roleBadge(role: string): string | null {
  if (role === 'host') return 'Host';
  if (role === 'guest') return 'Guest';
  return null;
}

export interface RoomSidePanelProps {
  role: RoomRole;
  canInteract: boolean;
  activeBlockId: string | null;
  activeBlockLabel: string;
  snapshotBlockExists: (blockId: string) => boolean;
  highlights: RoomHighlight[];
  comments: RoomComment[];
  selection: RoomReaderSelection | null;
  onClearSelection: () => void;
  onShareHighlight: (input: {
    blockId: string;
    quote: string;
    startOffset: number;
    endOffset: number;
    color: RoomHighlightColor;
    note: string;
  }) => Promise<void>;
  onDeleteHighlight: (highlightId: string) => Promise<void>;
  onJumpToBlock: (blockId: string) => void;
  onAddComment: (input: {
    blockId: string | null;
    quote: string | null;
    parentId: string | null;
    body: string;
  }) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
}

export function RoomSidePanel(props: RoomSidePanelProps) {
  const {
    role,
    canInteract,
    activeBlockId,
    activeBlockLabel,
    snapshotBlockExists,
    highlights,
    comments,
    selection,
    onClearSelection,
    onShareHighlight,
    onDeleteHighlight,
    onJumpToBlock,
    onAddComment,
    onDeleteComment,
  } = props;
  const [color, setColor] = useState<RoomHighlightColor>('amber');
  const [note, setNote] = useState('');
  const [highlightBusy, setHighlightBusy] = useState(false);
  const [highlightError, setHighlightError] = useState<string | null>(null);
  const [highlightMessage, setHighlightMessage] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [replyTo, setReplyTo] = useState<RoomComment | null>(null);
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [showAllComments, setShowAllComments] = useState(false);
  const [tab, setTab] = useState<'discussion' | 'highlights'>('discussion');

  const shareHighlight = async (event: FormEvent) => {
    event.preventDefault();
    if (!selection || highlightBusy || !canInteract) return;
    setHighlightBusy(true);
    setHighlightError(null);
    setHighlightMessage(null);
    try {
      await onShareHighlight({
        blockId: selection.blockId,
        quote: selection.quote,
        startOffset: selection.startOffset,
        endOffset: selection.endOffset,
        color,
        note: note.trim(),
      });
      setNote('');
      setHighlightMessage('Highlight shared.');
      onClearSelection();
    } catch (error) {
      setHighlightError(error instanceof Error ? error.message : 'Couldn’t share that highlight.');
    } finally {
      setHighlightBusy(false);
    }
  };

  const submitComment = async (event: FormEvent) => {
    event.preventDefault();
    if (commentBusy || !canInteract) return;
    const body = commentDraft.trim();
    if (!body) {
      setCommentError('Write a comment first.');
      return;
    }
    setCommentBusy(true);
    setCommentError(null);
    try {
      if (replyTo) {
        await onAddComment({
          blockId: replyTo.blockId,
          quote: null,
          parentId: replyTo.id,
          body,
        });
      } else {
        await onAddComment({
          blockId: activeBlockId,
          quote: selection && selection.blockId === activeBlockId ? selection.quote : null,
          parentId: null,
          body,
        });
      }
      setCommentDraft('');
      setReplyTo(null);
    } catch (error) {
      setCommentError(error instanceof Error ? error.message : 'Couldn’t post that comment.');
    } finally {
      setCommentBusy(false);
    }
  };

  const { roots, repliesByParent } = useMemo(() => {
    const rootList: RoomComment[] = [];
    const byParent = new Map<string, RoomComment[]>();
    const liveParentIds = new Set<string>();
    for (const comment of comments) {
      if (!comment.parentId) continue;
      if (!comment.deleted) liveParentIds.add(comment.parentId);
      const list = byParent.get(comment.parentId) ?? [];
      list.push(comment);
      byParent.set(comment.parentId, list);
    }
    for (const comment of comments) {
      if (comment.parentId) continue;
      if (comment.deleted && !liveParentIds.has(comment.id)) continue;
      rootList.push(comment);
    }
    return { roots: rootList, repliesByParent: byParent };
  }, [comments]);

  const visibleRoots = useMemo(() => {
    return roots.filter((comment) => {
      if (showAllComments) return true;
      if (comment.blockId === null) return true;
      if (!activeBlockId) return true;
      return comment.blockId === activeBlockId;
    });
  }, [roots, showAllComments, activeBlockId]);

  const sortedHighlights = useMemo(
    () => [...highlights].sort((a, b) => b.createdAt - a.createdAt),
    [highlights],
  );

  const blockTitle = (blockId: string | null) => {
    if (!blockId) return 'General';
    return snapshotBlockExists(blockId) ? `Block ${blockId}` : 'Deleted block';
  };

  return (
    <aside className="room-side" aria-label="Room discussion and highlights">
      <div
        className="room-side-tabs"
        role="tablist"
        aria-label="Room panels"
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
          id="room-tab-discussion"
          aria-selected={tab === 'discussion'}
          aria-controls="room-panel-discussion"
          tabIndex={tab === 'discussion' ? 0 : -1}
          className={`room-side-tab ${tab === 'discussion' ? 'is-active' : ''}`}
          onClick={() => setTab('discussion')}
        >
          Discussion
          <span className="room-count">{roots.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="room-tab-highlights"
          aria-selected={tab === 'highlights'}
          aria-controls="room-panel-highlights"
          tabIndex={tab === 'highlights' ? 0 : -1}
          className={`room-side-tab ${tab === 'highlights' ? 'is-active' : ''}`}
          onClick={() => setTab('highlights')}
        >
          Highlights
          <span className="room-count">{highlights.length}</span>
        </button>
      </div>

      {tab === 'discussion' ? (
        <div
          className="room-side-body"
          id="room-panel-discussion"
          role="tabpanel"
          aria-labelledby="room-tab-discussion"
        >
          <p className="room-side-context muted small">
            Discussing: <strong>{activeBlockLabel || 'General'}</strong>
            <button
              type="button"
              className="room-linkish"
              onClick={() => setShowAllComments((value) => !value)}
            >
              {showAllComments ? 'Show current block only' : 'Show all blocks'}
            </button>
          </p>

          {!canInteract ? (
            <p className="room-readonly-note" role="note">
              You have view-only access in this room. You can follow along but can’t add comments or highlights.
            </p>
          ) : (
            <form className="room-comment-form" onSubmit={submitComment}>
              {replyTo ? (
                <div className="room-reply-banner">
                  <span>
                    Replying to <strong>{replyTo.authorName || 'a participant'}</strong>
                  </span>
                  <button
                    type="button"
                    className="room-linkish"
                    onClick={() => setReplyTo(null)}
                  >
                    Cancel reply
                  </button>
                </div>
              ) : null}
              <label className="room-field-label" htmlFor="room-comment-input">
                {replyTo ? 'Your reply' : `Comment on ${activeBlockLabel || 'the room'}`}
              </label>
              <textarea
                id="room-comment-input"
                name="room-comment"
                className="room-textarea"
                rows={3}
                maxLength={2000}
                value={commentDraft}
                onChange={(event) => setCommentDraft(event.target.value)}
                placeholder={
                  role === 'guest'
                    ? 'Add a comment as a guest…'
                    : 'Add a comment for everyone in the room…'
                }
              />
              {commentError ? (
                <p className="room-error" role="alert">
                  {commentError}
                </p>
              ) : null}
              <div className="room-form-actions">
                <button
                  type="submit"
                  className="btn btn-primary btn-small"
                  disabled={commentBusy || !commentDraft.trim()}
                >
                  {commentBusy ? 'Posting…' : replyTo ? 'Post reply' : 'Post comment'}
                </button>
              </div>
            </form>
          )}

          <div className="room-comment-list">
            {visibleRoots.length === 0 ? (
              <p className="muted small room-empty">
                No comments here yet. Select a block or start the discussion.
              </p>
            ) : (
              visibleRoots.map((root) => (
                <article
                  key={root.id}
                  className={`room-comment ${root.deleted ? 'is-deleted' : ''}`}
                  data-testid={`room-comment-${root.id}`}
                >
                  <header className="room-comment-head">
                    <span className="room-comment-author">
                      {root.deleted ? 'Deleted comment' : root.authorName || 'Participant'}
                    </span>
                    {!root.deleted && roleBadge(root.authorRole) ? (
                      <span className={`room-role-badge room-role-${root.authorRole}`}>
                        {roleBadge(root.authorRole)}
                      </span>
                    ) : null}
                    {root.blockId ? (
                      <button
                        type="button"
                        className="room-block-anchor"
                        onClick={() => onJumpToBlock(root.blockId!)}
                      >
                        {blockTitle(root.blockId)}
                      </button>
                    ) : (
                      <span className="room-block-anchor is-static">General</span>
                    )}
                    <span className="room-comment-time muted small">
                      {root.createdAt ? new Date(root.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                    </span>
                  </header>
                  {root.quote ? (
                    <blockquote className="room-comment-quote">{root.quote}</blockquote>
                  ) : null}
                  <p className="room-comment-body">
                    {root.deleted ? 'This comment was deleted.' : root.body}
                  </p>
                  {!root.deleted ? (
                    <div className="room-comment-actions">
                      {canInteract ? (
                        <button
                          type="button"
                          className="room-linkish"
                          onClick={() => setReplyTo(root)}
                        >
                          Reply
                        </button>
                      ) : null}
                      {root.canDelete ? (
                        <button
                          type="button"
                          className="room-linkish room-danger-link"
                          onClick={() => void onDeleteComment(root.id)}
                        >
                          Delete
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {(repliesByParent.get(root.id) ?? []).map((reply) => (
                    <article
                      key={reply.id}
                      className="room-comment-reply"
                      data-testid={`room-comment-${reply.id}`}
                    >
                      <header className="room-comment-head">
                        <span className="room-comment-author">
                          {reply.authorName || 'Participant'}
                        </span>
                        {roleBadge(reply.authorRole) ? (
                          <span className={`room-role-badge room-role-${reply.authorRole}`}>
                            {roleBadge(reply.authorRole)}
                          </span>
                        ) : null}
                        <span className="room-comment-time muted small">
                          {reply.createdAt ? new Date(reply.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                        </span>
                      </header>
                      <p className="room-comment-body">{reply.body}</p>
                      {reply.canDelete ? (
                        <div className="room-comment-actions">
                          <button
                            type="button"
                            className="room-linkish room-danger-link"
                            onClick={() => void onDeleteComment(reply.id)}
                          >
                            Delete
                          </button>
                        </div>
                      ) : null}
                    </article>
                  ))}
                </article>
              ))
            )}
          </div>
        </div>
      ) : (
        <div
          className="room-side-body"
          id="room-panel-highlights"
          role="tabpanel"
          aria-labelledby="room-tab-highlights"
        >
          {!canInteract ? (
            <p className="room-readonly-note" role="note">
              View-only access: highlights are visible but can’t be added or removed.
            </p>
          ) : (
            <form className="room-comment-form" onSubmit={shareHighlight}>
              <p className="room-field-label">
                {selection
                  ? 'Share your selected highlight'
                  : 'Select text in the reader or press Highlight on a block'}
              </p>
              {selection ? (
                <blockquote className="room-selection-preview">{selection.quote}</blockquote>
              ) : null}
              <fieldset className="room-color-picker">
                <legend className="room-field-label">Color</legend>
                {HIGHLIGHT_COLORS.map((item) => (
                  <label key={item.value} className={`room-color-option room-color-${item.value}`}>
                    <input
                      type="radio"
                      name="highlight-color"
                      value={item.value}
                      checked={color === item.value}
                      onChange={() => setColor(item.value)}
                    />
                    <span>{item.label}</span>
                  </label>
                ))}
              </fieldset>
              <label className="room-field-label" htmlFor="room-highlight-note">
                Note (optional)
              </label>
              <textarea
                id="room-highlight-note"
                name="highlight-note"
                className="room-textarea"
                rows={2}
                maxLength={1000}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Why does this passage matter?"
              />
              {highlightError ? (
                <p className="room-error" role="alert">
                  {highlightError}
                </p>
              ) : null}
              {highlightMessage ? (
                <p className="room-success" role="status">
                  {highlightMessage}
                </p>
              ) : null}
              <div className="room-form-actions">
                <button
                  type="submit"
                  className="btn btn-primary btn-small"
                  disabled={!selection || highlightBusy}
                >
                  {highlightBusy ? 'Sharing…' : 'Share highlight'}
                </button>
                {selection ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => {
                      onClearSelection();
                      setHighlightError(null);
                    }}
                  >
                    Clear selection
                  </button>
                ) : null}
              </div>
            </form>
          )}

          <div className="room-highlight-list">
            {sortedHighlights.length === 0 ? (
              <p className="muted small room-empty">
                No shared highlights yet.
              </p>
            ) : (
              sortedHighlights.map((highlight) => (
                <article
                  key={highlight.id}
                  className={`room-highlight-card room-highlight-card-${highlight.color}`}
                  data-testid={`room-highlight-${highlight.id}`}
                >
                  <button
                    type="button"
                    className="room-highlight-jump"
                    onClick={() => onJumpToBlock(highlight.blockId)}
                  >
                    <span className={`room-highlight-swatch room-color-${highlight.color}`} aria-hidden="true" />
                    {blockTitle(highlight.blockId)}
                  </button>
                  <blockquote className="room-highlight-quote">{highlight.quote}</blockquote>
                  {highlight.note ? (
                    <p className="room-highlight-note">{highlight.note}</p>
                  ) : null}
                  <footer className="room-comment-head">
                    <span className="room-comment-author">
                      {highlight.isYou ? 'You' : highlight.authorName}
                    </span>
                    {roleBadge(highlight.authorRole) ? (
                      <span className={`room-role-badge room-role-${highlight.authorRole}`}>
                        {roleBadge(highlight.authorRole)}
                      </span>
                    ) : null}
                    {highlight.canDelete ? (
                      <button
                        type="button"
                        className="room-linkish room-danger-link"
                        onClick={() => void onDeleteHighlight(highlight.id)}
                      >
                        Delete
                      </button>
                    ) : null}
                  </footer>
                </article>
              ))
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
