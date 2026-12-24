import { Link, useNavigate } from 'react-router-dom';
import type { Document } from '../types';
import { useAppStore } from '../state/store';
import { BookCover } from './BookCover';
import { Icon } from './Icons';
import { ActionMenu, type MenuAction } from './ui';
import { formatLabel, isNoteDocument } from '../lib/notes';
import { FormatBadge } from './FormatBadge';

function useBookActions(
  book: Document,
  onEdit?: (book: Document) => void,
  onDelete?: (book: Document) => void,
) {
  const navigate = useNavigate();
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const deleteDocument = useAppStore((s) => s.deleteDocument);
  const narration = useAppStore((s) => s.narration);
  const queue = useAppStore((s) => s.queue);
  const addQueueItem = useAppStore((s) => s.addQueueItem);
  const removeQueueItem = useAppStore((s) => s.removeQueueItem);
  const playingThis = narration.playing && narration.documentId === book.id;
  const percent = Math.round(book.progressPercent);
  const isNote = isNoteDocument(book);
  const metadataOnly = !isNote && book.hasLocalPdf === false;
  const canListen =
    !isNote &&
    !metadataOnly &&
    !(book.format === 'image' && book.ocrStatus === 'empty');
  const inQueue = queue.some((item) => item.documentId === book.id);
  const readHref = isNote
    ? `/note/${book.id}`
    : metadataOnly
      ? '/import'
      : `/reader/${book.id}`;

  const toggleListen = () => {
    if (playingThis) void togglePlay();
    else void startListening(book.id);
  };

  const actions: MenuAction[] = [
    {
      key: 'read',
      label: isNote
        ? 'Open note'
        : metadataOnly
          ? 'Import PDF to read on this device'
          : percent > 0
            ? `Resume reading · ${percent}%`
            : 'Start reading',
      icon: isNote ? 'note' : 'book-open',
      onSelect: () => navigate(readHref),
    },
    ...(isNote
      ? []
      : ([
          {
            key: 'listen',
            label: metadataOnly
              ? 'Import PDF to listen'
              : playingThis
                ? 'Pause listening'
                : 'Listen with narration',
            icon: 'headphones',
            onSelect: toggleListen,
          },
          {
            key: 'queue',
            label: inQueue ? 'Remove from reading queue' : 'Add to reading queue',
            icon: 'queue',
            onSelect: () => {
              if (inQueue) void removeQueueItem(book.id);
              else void addQueueItem(book.id);
            },
          },
        ] as MenuAction[])),
    ...(onEdit
      ? [
          {
            key: 'edit',
            label: isNote ? 'Edit note details' : 'Edit details',
            icon: 'edit' as const,
            onSelect: () => onEdit(book),
          },
        ]
      : []),
    {
      key: 'delete',
      label: isNote
        ? 'Delete note'
        : book.format === 'pdf'
          ? 'Delete book'
          : 'Delete document',
      icon: 'trash',
      danger: true,
      onSelect: () => {
        if (onDelete) onDelete(book);
        else void deleteDocument(book.id);
      },
    },
  ];

  return {
    playingThis,
    percent,
    toggleListen,
    actions,
    metadataOnly,
    readHref,
    isNote,
    canListen,
  };
}

function listenLabel(playing: boolean, title: string) {
  return playing ? `Pause listening to ${title}` : `Listen to ${title}`;
}

export function BookCard({
  book,
  onEdit,
  onDelete,
}: {
  book: Document;
  onEdit?: (book: Document) => void;
  onDelete?: (book: Document) => void;
}) {
  const activeDocumentId = useAppStore((s) => s.settings.activeDocumentId);
  const {
    playingThis,
    percent,
    toggleListen,
    actions,
    metadataOnly,
    readHref,
    isNote,
    canListen,
  } = useBookActions(book, onEdit, onDelete);
  const isCurrent = book.id === activeDocumentId;

  return (
    <article className={`book-card ${isCurrent ? 'is-current' : ''}`}>
      <div className="book-card-cover">
        <BookCover
          documentId={book.id}
          title={book.title}
          author={book.author}
          coverDataUrl={book.coverDataUrl}
          size="fill"
        />
        <Link
          to={readHref}
          className="book-card-cover-link"
          aria-label={
            metadataOnly
              ? `Import PDF for ${book.title}`
              : `Open ${book.title}${book.author ? ` by ${book.author}` : ''}`
          }
        />
        {isNote ? null : (
          <button
            type="button"
            className="play-circle book-card-play"
            aria-label={listenLabel(playingThis, book.title)}
            title={playingThis ? 'Pause' : 'Listen'}
            onClick={toggleListen}
            disabled={!canListen}
          >
            <Icon name={playingThis ? 'pause' : 'play'} size={18} />
          </button>
        )}
      </div>
      <div className="book-card-body">
        <Link to={readHref} className="book-card-title">
          {book.title}
        </Link>
        <span className="book-card-author">
          {isNote || !book.author
            ? `${book.wordCount ?? 0} words`
            : book.author}
        </span>
        <FormatBadge format={book.format} />
        {isCurrent || percent > 0 ? (
          <span className="book-card-status">
            {isCurrent ? 'Current' : null}
            {isCurrent && percent > 0 ? ' · ' : null}
            {percent > 0 ? `${percent}% read` : null}
          </span>
        ) : null}
      </div>
      {percent > 0 ? (
        <div className="book-card-progress">
          <div
            className="progress-bar"
            role="progressbar"
            aria-label={`Reading progress for ${book.title}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <span style={{ width: `${percent}%` }} />
          </div>
        </div>
      ) : null}
      <div className="book-card-foot">
        <Link
          to={readHref}
          className="book-card-read"
          aria-label={
            metadataOnly
              ? `Import PDF for ${book.title}`
              : isNote
                ? `Open note ${book.title}`
                : `${percent > 0 ? 'Resume' : 'Read'} ${book.title}`
          }
        >
          <Icon name={isNote ? 'note' : 'book-open'} size={14} />
          {isNote ? 'Open' : metadataOnly ? 'Import' : percent > 0 ? 'Resume' : 'Read'}
        </Link>
        <div className="book-card-actions">
          <ActionMenu
            actions={actions}
            label={`More actions for ${book.title}`}
            tooltip="More"
            className="icon-btn has-tooltip"
          >
            <Icon name="more" size={18} />
          </ActionMenu>
        </div>
      </div>
    </article>
  );
}

export function BookRow({
  book,
  index,
  mode,
  onEdit,
  onDelete,
}: {
  book: Document;
  index: number;
  mode: 'queue' | 'listening' | 'library';
  onEdit?: (book: Document) => void;
  onDelete?: (book: Document) => void;
}) {
  const activeDocumentId = useAppStore((s) => s.settings.activeDocumentId);
  const narration = useAppStore((s) => s.narration);
  const queue = useAppStore((s) => s.queue);
  const moveQueueItem = useAppStore((s) => s.moveQueueItem);
  const {
    playingThis,
    percent,
    toggleListen,
    actions,
    metadataOnly,
    readHref,
    isNote,
    canListen,
  } = useBookActions(book, onEdit, onDelete);
  const isCurrent = book.id === activeDocumentId;
  const queueIndex = queue.findIndex((item) => item.documentId === book.id);
  const rowActions: MenuAction[] =
    mode === 'queue' && queueIndex >= 0
      ? [
          {
            key: 'queue-earlier',
            label: 'Move earlier in queue',
            icon: 'arrow-up',
            onSelect: () => void moveQueueItem(book.id, -1),
          },
          {
            key: 'queue-later',
            label: 'Move later in queue',
            icon: 'arrow-down',
            onSelect: () => void moveQueueItem(book.id, 1),
          },
          ...actions,
        ]
      : actions;
  const listeningChapter =
    narration.documentId === book.id && narration.chapterTitle
      ? narration.chapterTitle
      : book.listenedAt
        ? 'Resume listening'
        : 'Ready for device narration';

  return (
    <div
      className={`track-row ${isCurrent ? 'is-current' : ''}`}
      role="listitem"
    >
      <span className="track-index" aria-hidden="true">
        {mode === 'listening' ? (
          <Icon name="headphones" size={16} />
        ) : (
          index + 1
        )}
      </span>
      <div className="track-cover">
        <BookCover
          documentId={book.id}
          title={book.title}
          author={book.author}
          coverDataUrl={book.coverDataUrl}
          size="fill"
        />
      </div>
      <div className="track-body">
        <Link to={readHref} className="track-title">
          {book.title}
        </Link>
        <div className="track-meta">
          <FormatBadge format={book.format} />
          {isNote ? (
            <>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <span>{book.wordCount ?? 0} words</span>
            </>
          ) : (
            <>
              <span>{book.author || formatLabel(book.format)}</span>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              {mode === 'listening' ? (
                <span>{listeningChapter}</span>
              ) : book.pageCount > 0 ? (
                <span>
                  {book.pageCount} pages
                  {percent > 0 ? ` · ${percent}% read` : ''}
                </span>
              ) : (
                <span>
                  {book.wordCount ?? 0} words
                  {percent > 0 ? ` · ${percent}% read` : ''}
                </span>
              )}
            </>
          )}
          {isCurrent ? (
            <>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <span className="current-badge">
                <Icon name="check" size={12} />
                Current
              </span>
            </>
          ) : null}
        </div>
        {mode !== 'listening' ? (
          <p className="track-desc">{book.description}</p>
        ) : null}
        {mode !== 'listening' && percent > 0 ? (
          <div className="track-progress-row">
            <div
              className="progress-bar"
              role="progressbar"
              aria-label={`Reading progress for ${book.title}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <span style={{ width: `${percent}%` }} />
            </div>
            <span>{book.progressChapterTitle ?? 'In progress'}</span>
          </div>
        ) : null}
      </div>
      <div className="track-actions">
        {mode === 'queue' ? (
          <div
            className="queue-move-btns"
            role="group"
            aria-label={`Reorder ${book.title} in reading queue`}
          >
            <button
              type="button"
              className="icon-btn has-tooltip"
              data-tooltip="Move earlier"
              aria-label={`Move ${book.title} earlier in the queue`}
              disabled={index <= 0}
              onClick={() => void moveQueueItem(book.id, -1)}
            >
              <Icon name="arrow-up" size={16} />
            </button>
            <button
              type="button"
              className="icon-btn has-tooltip"
              data-tooltip="Move later"
              aria-label={`Move ${book.title} later in the queue`}
              disabled={index >= queue.length - 1}
              onClick={() => void moveQueueItem(book.id, 1)}
            >
              <Icon name="arrow-down" size={16} />
            </button>
          </div>
        ) : null}
        <Link
          to={readHref}
          className="btn btn-ghost btn-sm queue-read-btn"
          aria-label={
            isNote
              ? `Open note ${book.title}`
              : `${percent > 0 ? 'Resume' : 'Read'} ${book.title}`
          }
        >
          {isNote ? 'Open' : metadataOnly ? 'Import' : percent > 0 ? 'Resume' : 'Read'}
        </Link>
        {isNote ? null : (
          <button
            type="button"
            className="play-circle"
            aria-label={listenLabel(playingThis, book.title)}
            title={
              metadataOnly
                ? 'Import the PDF on this device to listen.'
                : playingThis
                  ? 'Pause'
                  : 'Listen'
            }
            onClick={toggleListen}
            disabled={!canListen}
          >
            <Icon name={playingThis ? 'pause' : 'play'} size={18} />
          </button>
        )}
        <ActionMenu
          actions={rowActions}
          label={`More actions for ${book.title}`}
          tooltip="More"
          className="icon-btn has-tooltip"
        >
          <Icon name="more" size={18} />
        </ActionMenu>
      </div>
    </div>
  );
}
