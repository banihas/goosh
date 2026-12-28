import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Document, DocumentDetails, StoredChapter } from '../types';
import { useAppStore } from '../state/store';
import { formatLabel } from '../lib/notes';
import { BookCover, BrandMark } from '../components/BookCover';
import { BookCard, BookRow } from '../components/BookItems';
import { Icon } from '../components/Icons';
import { ActionMenu, type MenuAction } from '../components/ui';
import { BookMetadataDialog } from '../components/BookMetadataDialog';
import { CollectionsManagerDialog, QueueDialog } from '../components/CollectionsDialogs';
import { ReviewDueCard } from '../components/ReviewDueCard';
import { ProgressPage } from './ProgressPage';
import {
  bookReadingMinutes,
  chapterReadingMinutes,
  chapterRemainingMinutes,
} from '../lib/bookStats';

function ChapterRow({
  book,
  chapter,
  index,
  details,
  activeChapterId,
  metadataOnly,
}: {
  book: Document;
  chapter: StoredChapter;
  index: number;
  details: DocumentDetails | null;
  activeChapterId: string | null;
  metadataOnly: boolean;
}) {
  const navigate = useNavigate();
  const narration = useAppStore((s) => s.narration);
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);

  const playingThis =
    narration.playing &&
    narration.documentId === book.id &&
    narration.chapterId === chapter.id;
  const isCurrent = activeChapterId === chapter.id;
  const remaining = chapterRemainingMinutes(chapter, details, book.id);
  const minutes = chapterReadingMinutes(chapter);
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
              ? 'Import this document on this device to listen.'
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

type HomeTab = 'home' | 'progress';

function HomeTabs({ active }: { active: HomeTab }) {
  const navigate = useNavigate();
  const selectTab = (tab: HomeTab) => {
    navigate(tab === 'progress' ? '/progress' : '/');
  };

  return (
    <div
      className="settings-tabs home-tabs"
      role="tablist"
      aria-label="Home sections"
      onKeyDown={(event) => {
        const tabs = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
        );
        const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
        if (index < 0) return;
        let nextIndex = index;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') {
          nextIndex = (index - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') nextIndex = 0;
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
        id="home-tab-home"
        aria-selected={active === 'home'}
        aria-controls="home-panel-home"
        tabIndex={active === 'home' ? 0 : -1}
        className={`settings-tab${active === 'home' ? ' is-active' : ''}`}
        onClick={() => selectTab('home')}
      >
        <Icon name="home" size={16} />
        <span>Home</span>
      </button>
      <button
        type="button"
        role="tab"
        id="home-tab-progress"
        aria-selected={active === 'progress'}
        aria-controls="home-panel-progress"
        tabIndex={active === 'progress' ? 0 : -1}
        className={`settings-tab${active === 'progress' ? ' is-active' : ''}`}
        onClick={() => selectTab('progress')}
      >
        <Icon name="grid" size={16} />
        <span>Progress</span>
      </button>
    </div>
  );
}

function HomeFrame({
  active,
  home,
}: {
  active: HomeTab;
  home: ReactNode;
}) {
  return (
    <div
      className={`page home-page${active === 'progress' ? ' is-progress' : ''}`}
    >
      <HomeTabs active={active} />
      <div
        id="home-panel-home"
        role="tabpanel"
        aria-labelledby="home-tab-home"
        hidden={active !== 'home'}
      >
        {active === 'home' ? home : null}
      </div>
      <div
        id="home-panel-progress"
        role="tabpanel"
        aria-labelledby="home-tab-progress"
        hidden={active !== 'progress'}
      >
        {active === 'progress' ? <ProgressPage embedded /> : null}
      </div>
    </div>
  );
}

export function HomePage() {
  const documents = useAppStore((s) => s.documents);
  const details = useAppStore((s) => s.details);
  const settings = useAppStore((s) => s.settings);
  const narration = useAppStore((s) => s.narration);
  const queue = useAppStore((s) => s.queue);
  const importUi = useAppStore((s) => s.importUi);
  const importSample = useAppStore((s) => s.importSample);
  const createNote = useAppStore((s) => s.createNote);
  const navigate = useNavigate();
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const deleteDocument = useAppStore((s) => s.deleteDocument);
  const location = useLocation();
  const [editingBook, setEditingBook] = useState<Document | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [collectionsOpen, setCollectionsOpen] = useState(false);
  const activeTab: HomeTab =
    location.pathname === '/progress' ? 'progress' : 'home';

  useEffect(() => {
    if (location.hash === '#queue') {
      const element = document.getElementById('queue');
      element?.scrollIntoView({ block: 'start' });
    }
    const params = new URLSearchParams(location.search);
    if (params.get('queue') === '1') setQueueOpen(true);
    if (params.get('collections') === '1') setCollectionsOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.hash, location.key, location.search, documents.length]);

  const sortedBooks = useMemo(
    () =>
      documents
        .filter((document) => document.format !== 'markdown')
        .sort(
          (a, b) =>
            (b.lastOpenedAt ?? b.updatedAt) - (a.lastOpenedAt ?? a.updatedAt) ||
            b.createdAt - a.createdAt,
        ),
    [documents],
  );

  const queuedBooks = useMemo(() => {
    const byId = new Map(documents.map((book) => [book.id, book]));
    return queue
      .map((item) => byId.get(item.documentId))
      .filter((book): book is Document => Boolean(book));
  }, [documents, queue]);

  if (activeTab === 'progress') {
    return <HomeFrame active="progress" home={null} />;
  }

  if (documents.length === 0) {
    return (
      <HomeFrame
        active="home"
        home={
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
                  Import or capture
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
        }
      />
    );
  }

  const activeReadingDocument = documents.find(
    (item) => item.id === settings.activeDocumentId && item.format !== 'markdown',
  );
  const currentBook =
    activeReadingDocument ?? sortedBooks[0] ?? null;
  if (!currentBook) {
    return (
      <HomeFrame
        active="home"
        home={
          <div className="empty-state">
            <BrandMark className="brand-mark" />
            <h1 className="page-title">Your reading room is quiet</h1>
            <p>
              You have {documents.length} note{documents.length === 1 ? '' : 's'} in
              your Library. Import or capture to feature a book here, or keep writing.
            </p>
            <div className="empty-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void createNote({}).then((id) => navigate(`/note/${id}`));
                }}
              >
                <Icon name="note" size={18} />
                New note
              </button>
              <Link to="/import" className="btn btn-tonal">
                <Icon name="upload" size={18} />
                Import or capture
              </Link>
              <Link to="/library" className="link-btn">
                Open Library
              </Link>
            </div>
          </div>
        }
      />
    );
  }

  const otherBooks = documents.filter((book) => book.id !== currentBook.id);
  const currentDetails =
    details && details.documentId === currentBook.id ? details : null;
  const chapters = currentDetails?.chapters ?? [];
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
    narration.playing && narration.documentId === currentBook.id;
  const metadataOnly = currentBook.hasLocalPdf === false;
  const activeChapterId =
    narration.started &&
    narration.documentId === currentBook.id &&
    narration.chapterId
      ? narration.chapterId
      : currentDetails?.readingPosition?.chapterId ?? null;
  const metaLine = [
    currentBook.pageCount > 0
      ? `${currentBook.pageCount} page${currentBook.pageCount === 1 ? '' : 's'}`
      : `${formatLabel(currentBook.format)} · ${currentBook.wordCount ?? 0} words`,
    chapterCount > 0
      ? `${chapterCount} chapter${chapterCount === 1 ? '' : 's'}`
      : null,
    minutes ? `~${minutes} min read` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const heroActions: MenuAction[] = [
    {
      key: 'edit',
      label: 'Edit details',
      icon: 'edit',
      onSelect: () => setEditingBook(currentBook),
    },
    {
      key: 'delete',
      label: currentBook.format === 'pdf' ? 'Delete book' : 'Delete document',
      icon: 'trash',
      danger: true,
      onSelect: () => void deleteDocument(currentBook.id),
    },
  ];

  return (
    <HomeFrame
      active="home"
      home={
        <>
          <div className="home-greeting">
            <div>
              <h1>Your reading room</h1>
              <p>
                {documents.length} document{documents.length === 1 ? '' : 's'} · saved on this
                device
              </p>
            </div>
          </div>

      <section className="hero" aria-label="Featured book">
        <div className="hero-cover">
          <BookCover
            documentId={currentBook.id}
            title={currentBook.title}
            author={currentBook.author}
            coverDataUrl={currentBook.coverDataUrl}
            size="fill"
          />
        </div>
        <div className="hero-body">
          <h2 className="hero-title">{currentBook.title}</h2>
          <span className="hero-author">{currentBook.author}</span>
          <p className="hero-meta-line">{metaLine}</p>
          {percent > 0 ? (
            <div className="hero-progress-line">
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
            </div>
          ) : null}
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
                  ? 'Import this document on this device to listen.'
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

      <ReviewDueCard />

      {chapters.length > 0 ? (
        <section className="section" aria-labelledby="chapters-title">
          <div className="section-head">
            <div>
              <h2 className="section-title" id="chapters-title">
                Chapters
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
          <button
            type="button"
            className="link-btn"
            onClick={() => setQueueOpen(true)}
          >
            Manage queue
          </button>
        </div>
        {queuedBooks.length === 0 ? (
          <p className="section-empty muted small">
            Nothing queued yet. Add documents from Library to plan what to read
            next.
          </p>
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

      {otherBooks.length > 0 ? (
        <section className="section" aria-labelledby="shelf-title">
          <div className="section-head">
            <h2 className="section-title" id="shelf-title">
              More in your library
            </h2>
            <Link to="/library" className="section-link">
              Open library
              <Icon name="arrow-right" size={14} />
            </Link>
          </div>
          <div className="book-grid">
            {otherBooks.map((book) => (
              <BookCard key={book.id} book={book} onEdit={setEditingBook} />
            ))}
          </div>
        </section>
      ) : null}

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
        </>
      }
    />
  );
}
