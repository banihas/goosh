import { Link, useNavigate } from 'react-router-dom';
import type { Book } from '../types';
import { useAppStore } from '../state/store';
import { BookCover } from './BookCover';
import { Icon } from './Icons';
import { ActionMenu, type MenuAction } from './ui';

function useBookActions(book: Book, onEdit?: (book: Book) => void) {
  const navigate = useNavigate();
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const deleteBook = useAppStore((s) => s.deleteBook);
  const narration = useAppStore((s) => s.narration);
  const queue = useAppStore((s) => s.queue);
  const addQueueItem = useAppStore((s) => s.addQueueItem);
  const removeQueueItem = useAppStore((s) => s.removeQueueItem);
  const playingThis = narration.playing && narration.bookId === book.id;
  const percent = Math.round(book.progressPercent);
  const metadataOnly = book.hasLocalPdf === false;
  const inQueue = queue.some((item) => item.bookId === book.id);
  const readHref = metadataOnly ? '/import' : `/reader/${book.id}`;

  const toggleListen = () => {
    if (playingThis) void togglePlay();
    else void startListening(book.id);
  };

  const actions: MenuAction[] = [
    {
      key: 'read',
      label: metadataOnly
        ? 'Import PDF to read on this device'
        : percent > 0
          ? `Resume reading · ${percent}%`
          : 'Start reading',
      icon: 'book-open',
      onSelect: () => navigate(readHref),
    },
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
    ...(onEdit
      ? [
          {
            key: 'edit',
            label: 'Edit details',
            icon: 'edit' as const,
            onSelect: () => onEdit(book),
          },
        ]
      : []),
    {
      key: 'delete',
      label: 'Delete book',
      icon: 'trash',
      danger: true,
      onSelect: () => void deleteBook(book.id),
    },
  ];

  return { playingThis, percent, toggleListen, actions, metadataOnly, readHref };
}

function listenLabel(playing: boolean, title: string) {
  return playing ? `Pause listening to ${title}` : `Listen to ${title}`;
}

export function BookCard({
  book,
  onEdit,
  showTags = true,
}: {
  book: Book;
  onEdit?: (book: Book) => void;
  showTags?: boolean;
}) {
  const activeBookId = useAppStore((s) => s.settings.activeBookId);
  const { playingThis, percent, toggleListen, actions, metadataOnly, readHref } = useBookActions(book, onEdit);
  const isCurrent = book.id === activeBookId;

  return (
    <article className={`book-card ${isCurrent ? 'is-current' : ''}`}>
      <div className="book-card-cover">
        <BookCover
          bookId={book.id}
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
              : `Open ${book.title} by ${book.author}`
          }
        />
        <button
          type="button"
          className="play-circle book-card-play"
          aria-label={listenLabel(playingThis, book.title)}
          title={playingThis ? 'Pause' : 'Listen'}
          onClick={toggleListen}
          disabled={metadataOnly}
        >
          <Icon name={playingThis ? 'pause' : 'play'} size={18} />
        </button>
      </div>
      <div className="book-card-body">
        <Link to={readHref} className="book-card-title">
          {book.title}
        </Link>
        <span className="book-card-author">{book.author}</span>
        {showTags && book.tags.length > 0 ? (
          <div className="book-card-tags">
            {book.tags.slice(0, 3).map((tag) => (
              <span className="tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {percent > 0 ? (
        <div className="book-card-progress">
          <div className="progress-bar">
            <span style={{ width: `${percent}%` }} />
          </div>
          <span>{isCurrent ? `Current · ${percent}%` : `${percent}%`}</span>
        </div>
      ) : null}
      {isCurrent ? (
        <span className="current-badge">
          <Icon name="check" size={12} />
          Current{percent > 0 ? ` · ${percent}% read` : ''}
        </span>
      ) : null}
      <div className="book-card-foot">
        <Link
          to={readHref}
          className="book-card-read"
          aria-label={
            metadataOnly
              ? `Import PDF for ${book.title}`
              : `${percent > 0 ? 'Resume' : 'Read'} ${book.title}`
          }
        >
          <Icon name="book-open" size={14} />
          {metadataOnly ? 'Import' : percent > 0 ? 'Resume' : 'Read'}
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
}: {
  book: Book;
  index: number;
  mode: 'queue' | 'listening' | 'library';
  onEdit?: (book: Book) => void;
}) {
  const activeBookId = useAppStore((s) => s.settings.activeBookId);
  const narration = useAppStore((s) => s.narration);
  const queue = useAppStore((s) => s.queue);
  const moveQueueItem = useAppStore((s) => s.moveQueueItem);
  const { playingThis, percent, toggleListen, actions, metadataOnly, readHref } = useBookActions(book, onEdit);
  const isCurrent = book.id === activeBookId;
  const queueIndex = queue.findIndex((item) => item.bookId === book.id);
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
    narration.bookId === book.id && narration.chapterTitle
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
          bookId={book.id}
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
          <span>{book.author}</span>
          <span className="dot" aria-hidden="true">
            ·
          </span>
          {mode === 'listening' ? (
            <span>{listeningChapter}</span>
          ) : (
            <span>
              {book.pageCount} pages
              {percent > 0 ? ` · ${percent}% read` : ''}
            </span>
          )}
          {isCurrent ? (
            <>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <span className="current-badge">
                <Icon name="check" size={12} />
                Current
                {percent > 0 ? ` · ${percent}% read` : ''}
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
          aria-label={`${percent > 0 ? 'Resume' : 'Read'} ${book.title}`}
        >
          {metadataOnly ? 'Import' : percent > 0 ? 'Resume' : 'Read'}
        </Link>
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
          disabled={metadataOnly}
        >
          <Icon name={playingThis ? 'pause' : 'play'} size={18} />
        </button>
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
