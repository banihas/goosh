import { useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  blockQuoteSnippet,
  findBlockById,
  type SharedNoteBlock,
} from '../lib/collab/blocks';
import { sharedNotesErrorMessage } from '../lib/collab/rpc';
import type { SharedNoteSession } from '../lib/collab/session';
import type {
  SharedNoteCommentReply,
  SharedNoteCommentThread,
} from '../lib/collab/types';

type CommentFilter = 'all' | 'open' | 'resolved';

function formatCommentTime(ms: number): string {
  if (!ms) return 'just now';
  const diff = Date.now() - ms;
  if (diff >= 0 && diff < 60_000) return 'just now';
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(ms).toLocaleDateString();
}

export function SharedNoteCommentsPanel({
  session,
  comments,
  canComment,
  canEdit,
  blocks,
  selectedBlock,
  selectedQuote,
  onJumpToBlock,
}: {
  session: SharedNoteSession;
  comments: SharedNoteCommentThread[];
  canComment: boolean;
  canEdit: boolean;
  blocks: SharedNoteBlock[];
  selectedBlock: SharedNoteBlock | null;
  selectedQuote: string | null;
  onJumpToBlock: (blockId: string) => void;
}) {
  const [filter, setFilter] = useState<CommentFilter>('all');
  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const visibleThreads = comments.filter((thread) => {
    if (filter === 'open') return !thread.resolved;
    if (filter === 'resolved') return thread.resolved;
    return true;
  });

  const submitNew = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || busy) return;
    setBusy('new');
    setError(null);
    try {
      await session.createComment({
        body: trimmed,
        blockId: selectedBlock?.blockId ?? null,
        quote:
          selectedQuote ??
          (selectedBlock ? blockQuoteSnippet(selectedBlock.text) : null),
      });
      setBody('');
    } catch (caught) {
      setError(sharedNotesErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  };

  const submitReply = async (event: FormEvent, threadId: string) => {
    event.preventDefault();
    const trimmed = replyBody.trim();
    if (!trimmed || busy) return;
    setBusy(`reply-${threadId}`);
    setError(null);
    try {
      await session.replyToThread(threadId, trimmed);
      setReplyBody('');
      setReplyTo(null);
    } catch (caught) {
      setError(sharedNotesErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  };

  const resolveThread = async (thread: SharedNoteCommentThread, resolved: boolean) => {
    setBusy(`resolve-${thread.id}`);
    setError(null);
    try {
      await session.resolveComment(thread.id, resolved);
    } catch (caught) {
      setError(sharedNotesErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  };

  const deleteComment = async (commentId: string) => {
    setBusy(`delete-${commentId}`);
    setError(null);
    try {
      await session.deleteComment(commentId);
    } catch (caught) {
      setError(sharedNotesErrorMessage(caught));
    } finally {
      setBusy(null);
    }
  };

  const onReplyKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    threadId: string,
  ) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      const form = event.currentTarget.closest('form');
      if (form) form.requestSubmit();
      void threadId;
    }
  };

  const onNewKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.closest('form')?.requestSubmit();
    }
  };

  const renderReply = (reply: SharedNoteCommentReply) => (
    <li key={reply.id} className="shared-comment-reply">
      <div className="shared-comment-meta">
        <span className="shared-comment-author">{reply.authorName}</span>
        {reply.isYou ? <span className="meta-chip">You</span> : null}
        <time dateTime={new Date(reply.createdAt).toISOString()}>
          {formatCommentTime(reply.createdAt)}
        </time>
      </div>
      <p className="shared-comment-body">{reply.body}</p>
      {canEdit || reply.isYou ? (
        <button
          type="button"
          className="btn btn-ghost btn-sm shared-comment-delete"
          disabled={busy !== null}
          aria-label={`Delete reply by ${reply.authorName}`}
          onClick={() => void deleteComment(reply.id)}
        >
          {busy === `delete-${reply.id}` ? 'Deleting…' : 'Delete'}
        </button>
      ) : null}
    </li>
  );

  return (
    <section
      className="shared-comments-panel"
      aria-labelledby="shared-comments-title"
    >
      <div className="shared-comments-head">
        <h2 id="shared-comments-title">Comments</h2>
        <label className="small shared-comments-filter">
          Show
          <select
            className="workspace-select"
            value={filter}
            aria-label="Filter comments"
            onChange={(event) => setFilter(event.target.value as CommentFilter)}
          >
            <option value="all">All</option>
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
          </select>
        </label>
      </div>

      {error ? (
        <p className="workspaces-error" role="alert">
          {error}
        </p>
      ) : null}

      {canComment ? (
        <form className="shared-comment-form" onSubmit={(event) => void submitNew(event)}>
          <p className="shared-comment-target muted small">
            {selectedBlock ? (
              <>
                Commenting on block: “
                {blockQuoteSnippet(selectedBlock.text, 100)}”
              </>
            ) : (
              'Select text or place the cursor on a block to anchor your comment.'
            )}
          </p>
          <label className="field-label" htmlFor="shared-new-comment">
            Add a comment
            <textarea
              id="shared-new-comment"
              className="input shared-comment-input"
              value={body}
              rows={3}
              maxLength={4000}
              disabled={busy === 'new'}
              placeholder="Write a plain-text comment…"
              onChange={(event) => setBody(event.target.value)}
              onKeyDown={onNewKeyDown}
            />
          </label>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy === 'new' || body.trim().length === 0}
          >
            {busy === 'new' ? 'Posting…' : 'Add comment'}
          </button>
        </form>
      ) : (
        <p className="muted small shared-comments-readonly">
          Viewers can read comments but can’t post, reply, resolve, or delete them.
        </p>
      )}

      {visibleThreads.length === 0 ? (
        <p className="muted small shared-comments-empty">
          {comments.length === 0
            ? 'No comments yet.'
            : 'No comments match this filter.'}
        </p>
      ) : (
        <ul className="shared-comment-list">
          {visibleThreads.map((thread) => {
            const block = findBlockById(blocks, thread.blockId);
            const anchorChanged = Boolean(thread.blockId && !block);
            const quote =
              thread.quote ??
              (block ? blockQuoteSnippet(block.text) : '') ??
              '';
            const canDeleteRoot = canEdit || thread.isYou;
            return (
              <li key={thread.id} className="shared-comment-thread">
                {thread.blockId ? (
                  anchorChanged || !block ? (
                    <div className="shared-comment-anchor is-changed">
                      <span className="shared-comment-quote">
                        {quote ? `“${quote}”` : 'Block anchor'}
                      </span>
                      <span className="shared-comment-anchor-flag">
                        Anchor changed
                      </span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="shared-comment-anchor"
                      onClick={() => onJumpToBlock(thread.blockId as string)}
                      title="Jump to anchored block"
                    >
                      <span className="shared-comment-quote">
                        “{quote || blockQuoteSnippet(block.text)}”
                      </span>
                    </button>
                  )
                ) : (
                  <div className="shared-comment-anchor is-unaligned">
                    <span className="shared-comment-quote">
                      {quote || 'Note-level comment'}
                    </span>
                  </div>
                )}

                <div className="shared-comment-card">
                  <div className="shared-comment-meta">
                    <span className="shared-comment-author">{thread.authorName}</span>
                    {thread.isYou ? <span className="meta-chip">You</span> : null}
                    {thread.resolved ? (
                      <span className="meta-chip shared-comment-resolved">Resolved</span>
                    ) : null}
                    <time dateTime={new Date(thread.createdAt).toISOString()}>
                      {formatCommentTime(thread.createdAt)}
                    </time>
                  </div>
                  <p className="shared-comment-body">{thread.body}</p>
                  <div className="shared-comment-actions">
                    {canComment ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy !== null}
                          onClick={() =>
                            setReplyTo((current) =>
                              current === thread.id ? null : thread.id,
                            )
                          }
                        >
                          {replyTo === thread.id ? 'Cancel reply' : 'Reply'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy !== null}
                          aria-pressed={thread.resolved}
                          onClick={() =>
                            void resolveThread(thread, !thread.resolved)
                          }
                        >
                          {busy === `resolve-${thread.id}`
                            ? 'Saving…'
                            : thread.resolved
                              ? 'Reopen'
                              : 'Resolve'}
                        </button>
                      </>
                    ) : null}
                    {canDeleteRoot ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busy !== null}
                        aria-label={`Delete thread by ${thread.authorName}`}
                        onClick={() => void deleteComment(thread.id)}
                      >
                        {busy === `delete-${thread.id}` ? 'Deleting…' : 'Delete'}
                      </button>
                    ) : null}
                  </div>

                  {replyTo === thread.id && canComment ? (
                    <form
                      className="shared-comment-reply-form"
                      onSubmit={(event) => void submitReply(event, thread.id)}
                    >
                      <label
                        className="field-label"
                        htmlFor={`shared-reply-${thread.id}`}
                      >
                        Reply to {thread.authorName}
                        <textarea
                          id={`shared-reply-${thread.id}`}
                          className="input shared-comment-input"
                          value={replyBody}
                          rows={2}
                          maxLength={4000}
                          disabled={busy === `reply-${thread.id}`}
                          onChange={(event) => setReplyBody(event.target.value)}
                          onKeyDown={(event) => onReplyKeyDown(event, thread.id)}
                        />
                      </label>
                      <div className="shared-comment-actions">
                        <button
                          type="submit"
                          className="btn btn-primary btn-sm"
                          disabled={
                            busy === `reply-${thread.id}` ||
                            replyBody.trim().length === 0
                          }
                        >
                          {busy === `reply-${thread.id}` ? 'Posting…' : 'Post reply'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            setReplyTo(null);
                            setReplyBody('');
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : null}

                  {thread.replies.length > 0 ? (
                    <ul className="shared-comment-replies">
                      {thread.replies.map(renderReply)}
                    </ul>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default SharedNoteCommentsPanel;
