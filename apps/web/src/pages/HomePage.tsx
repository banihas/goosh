import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Book, BookDetails, StoredChapter } from '../types';
import { useAppStore } from '../state/store';
import { BookCover, BrandMark } from '../components/BookCover';
import { BookCard, BookRow } from '../components/BookItems';
import { Icon } from '../components/Icons';
import { ActionMenu, type MenuAction } from '../components/ui';
import { BookMetadataDialog } from '../components/BookMetadataDialog';
import { CollectionsManagerDialog, QueueDialog } from '../components/CollectionsDialogs';
import { voiceSourceLabel } from '../lib/tts/settings';
import {
  bookReadingMinutes,
  chapterProgressPercent,
  chapterReadingMinutes,
  chapterRemainingMinutes,
  chapterSnippet,
} from '../lib/bookStats';

function ChapterRow({
  book,
  chapter,
  index,
  details,
  activeChapterId,
  metadataOnly,
}: {
  book: Book;
  chapter: StoredChapter;
  index: number;
  details: BookDetails | null;
  activeChapterId: string | null;
  metadataOnly: boolean;
}) {
  const navigate = useNavigate();
  const narration = useAppStore((s) => s.narration);
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);

  const playingThis =
    narration.playing &&
    narration.bookId === book.id &&
    narration.chapterId === chapter.id;
  const isCurrent = activeChapterId === chapter.id;
  const progress = chapterProgressPercent(chapter, details, book.id);
  const remaining = chapterRemainingMinutes(chapter, details, book.id);
  const minutes = chapterReadingMinutes(chapter);
  const snippet = chapterSnippet(chapter);
  const href = metadataOnly
    ? '/import'
    : `/reader/${book.id}?chapter=${encodeURIComponent(chapter.id)}`;
  const canListen = narration.configured && !metadataOnly;

  const listen = () => {
    if (!canListen) return;
    if (playingThis) void togglePlay();
    else void startListening(book.id, chapter.id);
  };

  const actions: MenuAction[] = [
    {
      key: 'read',
      label: metadataOnly ? 'Import PDF to read on this device' : 'Read chapter',
      icon: 'book-open',
      onSelect: () => navigate(href),
    },
    {
      key: 'listen',
      label: metadataOnly
        ? 'Import PDF to listen'
        : playingThis
          ? 'Pause listening'
          : 'Listen from this chapter',
      icon: 'headphones',
      onSelect: listen,
    },
  ];

  return (
    <article
      className={`chapter-row ${isCurrent ? 'is-current' : ''}`}
      role="listitem"
    >
      <span className="chapter-number" aria-hidden="true">
        {String(index + 1).padStart(2, '0')}
      </span>
      <div className="chapter-body">
        <Link to={href} className="chapter-title">
          {chapter.title}
        </Link>
        <div className="chapter-meta">
          <span>{book.author}</span>
          <span className="dot" aria-hidden="true">
            ·
          </span>
          <span>
            {chapter.paragraphs.length} paragraph
            {chapter.paragraphs.length === 1 ? '' : 's'}
          </span>
          <span className="dot" aria-hidden="true">
            ·
          </span>
          <span>
            {remaining !== null
              ? remaining === 0
                ? 'End of chapter'
                : `~${remaining} min left`
              : `~${minutes} min read`}
          </span>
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
        {snippet ? <p className="chapter-snippet">{snippet}</p> : null}
        {progress > 0 ? (
          <div className="chapter-progress">
            <div
              className="progress-bar"
              role="progressbar"
              aria-label={`Reading progress in ${chapter.title}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
            >
              <span style={{ width: `${progress}%` }} />
            </div>
            <span>{progress}%</span>
          </div>
        ) : null}
      </div>
      <div className="chapter-actions">
        <button
          type="button"
          className="play-circle chapter-play"
          aria-label={
            playingThis
              ? `Pause narration in ${chapter.title}`
              : `Listen from ${chapter.title}`
          }
          title={
            metadataOnly
              ? 'Import the PDF on this device to listen.'
              : narration.configured
                ? undefined
                : narration.statusMessage
          }
          onClick={listen}
          disabled={!canListen}
        >
          <Icon name={playingThis ? 'pause' : 'play'} size={16} />
        </button>
        <ActionMenu
          actions={actions}
          label={`More actions for ${chapter.title}`}
          tooltip="More"
          className="icon-btn has-tooltip"
        >
          <Icon name="more" size={18} />
        </ActionMenu>
      </div>
    </article>
  );
}

export function HomePage() {
  const books = useAppStore((s) => s.books);
  const details = useAppStore((s) => s.details);
  const settings = useAppStore((s) => s.settings);
  const narration = useAppStore((s) => s.narration);
  const queue = useAppStore((s) => s.queue);
  const importUi = useAppStore((s) => s.importUi);
  const importSample = useAppStore((s) => s.importSample);
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const deleteBook = useAppStore((s) => s.deleteBook);
  const location = useLocation();
  const [editingBook, setEditingBook] = useState<Book | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [collectionsOpen, setCollectionsOpen] = useState(false);

  useEffect(() => {
    if (location.hash === '#queue') {
      const element = document.getElementById('queue');
      element?.scrollIntoView({ block: 'start' });
    }
    const params = new URLSearchParams(location.search);
    if (params.get('queue') === '1') setQueueOpen(true);
    if (params.get('collections') === '1') setCollectionsOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.hash, location.key, location.search, books.length]);

  const sortedBooks = useMemo(
    () =>
      [...books].sort(
        (a, b) =>
          (b.lastOpenedAt ?? b.updatedAt) - (a.lastOpenedAt ?? a.updatedAt) ||
          b.createdAt - a.createdAt,
      ),
    [books],
  );

  const listeningBooks = useMemo(
    () =>
      [...books].sort(
        (a, b) =>
          (b.listenedAt ?? 0) - (a.listenedAt ?? 0) ||
          a.title.localeCompare(b.title),
      ),
    [books],
  );

  const queuedBooks = useMemo(() => {
    const byId = new Map(books.map((book) => [book.id, book]));
    return queue
      .map((item) => byId.get(item.bookId))
      .filter((book): book is Book => Boolean(book));
  }, [books, queue]);

  if (books.length === 0) {
    return (
      <div className="page">
        <div className="empty-state">
          <BrandMark className="brand-mark" />
          <h1 className="page-title">
            {importUi.active ? 'Preparing your sample book' : 'Your reading room is quiet'}
          </h1>
          <p>
            {importUi.active
              ? 'Goosh is extracting reflowed chapters from the bundled sample PDF on this device.'
              : 'Import a text-based PDF to reflow chapters, highlight passages, and listen with your device voice. Everything stays on this device.'}
          </p>
          {!importUi.active ? (
            <div className="empty-actions">
              <Link to="/import" className="btn btn-primary">
                <Icon name="upload" size={18} />
                Import a PDF
              </Link>
              <button
                type="button"
                className="btn btn-tonal"
                onClick={() => void importSample()}
              >
                Try sample PDF
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const currentBook =
    books.find((book) => book.id === settings.activeBookId) ??
    sortedBooks[0] ??
    null;
  if (!currentBook) return null;

  const currentDetails =
    details && details.bookId === currentBook.id ? details : null;
  const chapters = currentDetails?.chapters ?? [];
  const listeningBook =
    books.find((book) => book.id === settings.activeBookId) ??
    listeningBooks[0] ??
    null;
  const percent = Math.round(currentBook.progressPercent);
  const minutes = bookReadingMinutes(currentDetails, currentBook.id);
  const chapterCount = chapters.length || currentBook.toc.length;
  const currentChapter =
    currentDetails?.readingPosition?.chapterId
      ? chapters.find(
          (chapter) =>
            chapter.id === currentDetails.readingPosition?.chapterId,
        )?.title
      : null;
  const chapterLabel =
    currentChapter ?? currentBook.progressChapterTitle ?? null;
  const playingCurrent =
    narration.playing && narration.bookId === currentBook.id;
  const listeningPlaying =
    listeningBook !== null &&
    narration.playing &&
    narration.bookId === listeningBook.id;
  const metadataOnly = currentBook.hasLocalPdf === false;
  const providerId = narration.providerId ?? settings.tts.providerId;
  const sourceLabel = voiceSourceLabel(providerId);
  const activeChapterId =
    narration.started &&
    narration.bookId === currentBook.id &&
    narration.chapterId
      ? narration.chapterId
      : currentDetails?.readingPosition?.chapterId ?? null;

  const heroActions: MenuAction[] = [
    {
      key: 'edit',
      label: 'Edit details',
      icon: 'edit',
      onSelect: () => setEditingBook(currentBook),
    },
    {
      key: 'delete',
      label: 'Delete book',
      icon: 'trash',
      danger: true,
      onSelect: () => void deleteBook(currentBook.id),
    },
  ];

  return (
    <div className="page home-page">
      <div className="home-greeting">
        <div>
          <h1>Your reading room</h1>
          <p>
            {books.length} book{books.length === 1 ? '' : 's'} · saved on this
            device · narration{' '}
            {narration.configured ? sourceLabel : 'not configured'}
          </p>
        </div>
        <div className="empty-actions">
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => setCollectionsOpen(true)}
          >
            <Icon name="collections" size={16} />
            Collections
          </button>
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => setQueueOpen(true)}
          >
            <Icon name="queue" size={16} />
            Reading queue
          </button>
          <Link to="/import" className="btn btn-tonal btn-sm">
            <Icon name="plus" size={16} />
            Import PDF
          </Link>
        </div>
      </div>

      <section className="hero" aria-label="Featured book">
        <div className="hero-cover">
          <BookCover
            bookId={currentBook.id}
            title={currentBook.title}
            author={currentBook.author}
            coverDataUrl={currentBook.coverDataUrl}
            size="fill"
          />
        </div>
        <div className="hero-body">
          <span className="eyebrow hero-eyebrow">
            <Icon name="book-open" size={14} />
            Book · {percent > 0 ? 'Continue reading' : 'Start reading'}
          </span>
          <h2 className="hero-title">{currentBook.title}</h2>
          <span className="hero-author">{currentBook.author}</span>
          <div className="hero-meta" aria-label="Book details">
            <span className="meta-chip">{currentBook.pageCount} pages</span>
            <span className="meta-chip">
              {chapterCount} chapter{chapterCount === 1 ? '' : 's'}
            </span>
            {minutes ? (
              <span className="meta-chip">~{minutes} min read</span>
            ) : null}
            {percent > 0 ? (
              <span className="meta-chip meta-chip-accent">
                {percent}% read
              </span>
            ) : null}
            <span className="meta-chip meta-chip-accent">
              {narration.configured ? sourceLabel : 'Narration not configured'}
            </span>
          </div>
          <div className="hero-progress-line">
            {percent > 0 ? (
              <>
                <div
                  className="progress-bar"
                  role="progressbar"
                  aria-label={`Reading progress for ${currentBook.title}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                >
                  <span style={{ width: `${percent}%` }} />
                </div>
                <span>
                  {chapterLabel ? `${chapterLabel} · ` : ''}
                  {percent}% read
                </span>
              </>
            ) : (
              <span>
                Start from the beginning
              </span>
            )}
          </div>
          <div className="hero-actions">
            <Link
              to={metadataOnly ? '/import' : `/reader/${currentBook.id}`}
              className="btn btn-primary"
            >
              <Icon name={metadataOnly ? 'upload' : 'book-open'} size={18} />
              {metadataOnly
                ? 'Import PDF'
                : percent > 0
                  ? 'Resume reading'
                  : 'Start reading'}
            </Link>
            <button
              type="button"
              className="btn btn-tonal"
              disabled={!narration.configured || metadataOnly}
              title={
                metadataOnly
                  ? 'Import the PDF on this device to listen.'
                  : narration.configured
                    ? undefined
                    : narration.statusMessage
              }
              onClick={() => {
                if (playingCurrent) void togglePlay();
                else void startListening(currentBook.id);
              }}
            >
              <Icon name={playingCurrent ? 'pause' : 'headphones'} size={18} />
              {playingCurrent ? 'Pause listening' : 'Listen'}
            </button>
            <ActionMenu
              actions={heroActions}
              label={`More actions for ${currentBook.title}`}
              tooltip="More"
              className="icon-btn has-tooltip hero-more"
            >
              <Icon name="more" />
            </ActionMenu>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="continue-listening-title">
        <div className="section-head">
          <h2 className="section-title" id="continue-listening-title">
            Continue listening
          </h2>
          <span
            className="voice-chip"
            data-state={narration.configured ? 'ready' : 'not-configured'}
            role="status"
            title={narration.statusMessage}
          >
            <span className="voice-dot" aria-hidden="true" />
            {narration.configured ? sourceLabel : 'Not configured'}
          </span>
        </div>
        <div className="continue-listening card">
          <div className="continue-listening-cover">
            {listeningBook ? (
              <BookCover
                bookId={listeningBook.id}
                title={listeningBook.title}
                author={listeningBook.author}
                coverDataUrl={listeningBook.coverDataUrl}
                size="fill"
              />
            ) : null}
          </div>
          <div className="continue-listening-body">
            <span className="eyebrow">
              {narration.configured ? sourceLabel : 'Narration'}
            </span>
            <strong>
              {listeningBook ? listeningBook.title : 'Choose a book to listen'}
            </strong>
            <span className="muted small">
              {!narration.configured
                ? narration.statusMessage
                : narration.started &&
                    narration.bookId === listeningBook?.id &&
                    narration.chapterTitle
                  ? `${narration.chapterTitle} · sentence ${narration.sentenceIndex + 1} of ${narration.sentenceCount}`
                  : listeningBook?.progressChapterTitle
                    ? `Continue from ${listeningBook.progressChapterTitle}`
                    : 'Sentence-by-sentence playback with highlighting, word timing, and speed control.'}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!narration.configured || !listeningBook}
            title={narration.configured ? undefined : narration.statusMessage}
            onClick={() => {
              if (!listeningBook) return;
              if (listeningPlaying) void togglePlay();
              else void startListening(listeningBook.id);
            }}
          >
            <Icon name={listeningPlaying ? 'pause' : 'play'} size={18} />
            {listeningPlaying ? 'Pause' : 'Listen'}
          </button>
        </div>
      </section>

      {chapters.length > 0 ? (
        <section className="section" aria-labelledby="chapters-title">
          <div className="section-head">
            <div>
              <h2 className="section-title" id="chapters-title">
                All chapters
              </h2>
              <p className="section-subtitle">
                {chapters.length} chapter{chapters.length === 1 ? '' : 's'} in{' '}
                {currentBook.title}
              </p>
            </div>
            <Link
              to={metadataOnly ? '/import' : `/reader/${currentBook.id}`}
              className="section-link"
            >
              Open reader
              <Icon name="arrow-right" size={14} />
            </Link>
          </div>
          <div
            className="chapter-list"
            role="list"
            aria-label={`Chapters in ${currentBook.title}`}
          >
            {chapters.map((chapter, index) => (
              <ChapterRow
                key={chapter.id}
                book={currentBook}
                chapter={chapter}
                index={index}
                details={currentDetails}
                activeChapterId={activeChapterId}
                metadataOnly={metadataOnly}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section className="section" id="queue" aria-labelledby="queue-title">
        <div className="section-head">
          <h2 className="section-title" id="queue-title">
            Reading queue
          </h2>
          <div className="settings-inline">
            <button
              type="button"
              className="link-btn"
              onClick={() => setQueueOpen(true)}
            >
              Manage queue
            </button>
            <Link to="/library" className="section-link">
              Show all
              <Icon name="arrow-right" size={14} />
            </Link>
          </div>
        </div>
        {queuedBooks.length === 0 ? (
          <div className="card queue-empty">
            <p className="muted small">
              No books queued yet. Add books from Library or Home to plan what to
              read next.
            </p>
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              onClick={() => setQueueOpen(true)}
            >
              <Icon name="queue" size={16} />
              Manage queue
            </button>
          </div>
        ) : (
          <div className="track-list" role="list" aria-label="Reading queue">
            {queuedBooks.map((book, index) => (
              <BookRow
                key={book.id}
                book={book}
                index={index}
                mode="queue"
                onEdit={setEditingBook}
              />
            ))}
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="listening-list-title">
        <div className="section-head">
          <h2 className="section-title" id="listening-list-title">
            Listening list
          </h2>
          <span className="muted small">Narrated on this device</span>
        </div>
        <div className="track-list" role="list" aria-label="Listening list">
          {listeningBooks.map((book, index) => (
            <BookRow
              key={book.id}
              book={book}
              index={index}
              mode="listening"
              onEdit={setEditingBook}
            />
          ))}
        </div>
      </section>

      <section className="section" aria-labelledby="shelf-title">
        <div className="section-head">
          <h2 className="section-title" id="shelf-title">
            Your library shelf
          </h2>
          <Link to="/library" className="section-link">
            Open library
            <Icon name="arrow-right" size={14} />
          </Link>
        </div>
        <div className="book-grid">
          {sortedBooks.map((book) => (
            <BookCard key={book.id} book={book} onEdit={setEditingBook} />
          ))}
        </div>
      </section>

      <BookMetadataDialog
        book={editingBook}
        open={editingBook !== null}
        onClose={() => setEditingBook(null)}
      />
      <QueueDialog open={queueOpen} onClose={() => setQueueOpen(false)} />
      <CollectionsManagerDialog
        open={collectionsOpen}
        onClose={() => setCollectionsOpen(false)}
      />
    </div>
  );
}
