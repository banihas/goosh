import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { StudyScope, TocEntry } from '../types';
import { useAppStore } from '../state/store';
import { BookCover } from './BookCover';
import { Icon } from './Icons';
import { AnnotationExportDialog } from './AnnotationExportDialog';
import { StudySetupDialog } from './StudySetupDialog';
import { ContentsToc } from './ContentsToc';
import {
  bookReadingMinutes,
  chapterProgressPercent,
} from '../lib/bookStats';

const SWATCH_VAR: Record<string, string> = {
  amber: 'var(--highlight-amber)',
  rose: 'var(--highlight-rose)',
  teal: 'var(--highlight-teal)',
  violet: 'var(--highlight-violet)',
};

export function RightPanel({
  collapsed = false,
  onToggleCollapsed,
}: {
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}) {
  const books = useAppStore((s) => s.books);
  const details = useAppStore((s) => s.details);
  const detailsLoading = useAppStore((s) => s.detailsLoading);
  const activeBookId = useAppStore((s) => s.settings.activeBookId);
  const selectedBookId = useAppStore((s) => s.selectedBookId);
  const narration = useAppStore((s) => s.narration);
  const collections = useAppStore((s) => s.collections);
  const collectionBooks = useAppStore((s) => s.collectionBooks);
  const queue = useAppStore((s) => s.queue);
  const loadBookDetails = useAppStore((s) => s.loadBookDetails);
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const addQueueItem = useAppStore((s) => s.addQueueItem);
  const removeQueueItem = useAppStore((s) => s.removeQueueItem);
  const removeBookmark = useAppStore((s) => s.removeBookmark);
  const navigate = useNavigate();
  const [exportOpen, setExportOpen] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [studyRequest, setStudyRequest] = useState<{
    chapterId: string;
    scope: StudyScope;
  } | null>(null);

  const targetId = activeBookId ?? selectedBookId ?? books[0]?.id ?? null;
  const book = books.find((b) => b.id === targetId) ?? null;

  useEffect(() => {
    if (!book) return;
    if (details?.bookId !== book.id && !detailsLoading) {
      void loadBookDetails(book.id);
    }
  }, [book, details?.bookId, detailsLoading, loadBookDetails]);

  useEffect(() => {
    setShowMore(false);
    setStudyRequest(null);
  }, [book?.id]);

  const activeTocId = useMemo(() => {
    if (!book || !details?.readingPosition) return null;
    const position = details.readingPosition;
    const chapter = details.chapters.find((c) => c.id === position.chapterId);
    if (!chapter) return null;
    const currentIndex = chapter.paragraphs.findIndex(
      (p) => p.id === position.paragraphId,
    );
    const target = currentIndex < 0 ? 0 : currentIndex;
    let best: TocEntry | null = null;
    let bestOrder = -1;
    for (const entry of book.toc) {
      if (entry.targetChapterId !== chapter.id) continue;
      const index = chapter.paragraphs.findIndex(
        (p) => p.id === entry.targetParagraphId,
      );
      if (index < 0 || index > target) continue;
      if (index >= bestOrder) {
        best = entry;
        bestOrder = index;
      }
    }
    if (!best) {
      best = book.toc.find((entry) => entry.targetChapterId === chapter.id) ?? null;
    }
    return best?.id ?? null;
  }, [book, details?.readingPosition, details?.chapters]);

  if (collapsed) {
    return (
      <aside
        className="right-panel is-collapsed"
        aria-label="Book context (collapsed)"
      >
        <div className="right-rail">
          {onToggleCollapsed ? (
            <button
              type="button"
              className="icon-btn has-tooltip"
              data-tooltip="Expand book context"
              aria-label="Expand book context"
              aria-expanded={false}
              onClick={onToggleCollapsed}
            >
              <Icon name="panel-open-right" />
            </button>
          ) : null}
          {book ? (
            <BookCover
              bookId={book.id}
              title={book.title}
              author={book.author}
              coverDataUrl={book.coverDataUrl}
              size="sm"
            />
          ) : null}
          <span className="right-rail-label" aria-hidden="true">
            Book
          </span>
        </div>
      </aside>
    );
  }

  if (!book) {
    return (
      <aside className="right-panel" aria-label="Book context">
        <div className="context-head">
          <span className="context-label">Book</span>
          {onToggleCollapsed ? (
            <button
              type="button"
              className="icon-btn has-tooltip"
              data-tooltip="Collapse book context"
              aria-label="Collapse book context"
              aria-expanded={true}
              onClick={onToggleCollapsed}
            >
              <Icon name="panel-close-right" />
            </button>
          ) : null}
        </div>
        <p className="muted small context-empty">
          No book selected yet. Import a PDF or choose a book to see its
          metadata, contents and annotations here.
        </p>
      </aside>
    );
  }

  const bookDetails = details?.bookId === book.id ? details : null;
  const readingPosition = bookDetails?.readingPosition ?? null;
  const bookmarks = bookDetails?.bookmarks ?? [];
  const highlights = bookDetails?.highlights ?? [];
  const chapters = bookDetails?.chapters ?? [];
  const percent = Math.round(book.progressPercent);
  const minutes = bookReadingMinutes(bookDetails, book.id);
  const playingThis = narration.playing && narration.bookId === book.id;
  const metadataOnly = book.hasLocalPdf === false;
  const inQueue = queue.some((item) => item.bookId === book.id);
  const chapterCount = chapters.length > 0 ? chapters.length : book.toc.length;
  const bookCollections = collections.filter((collection) =>
    collectionBooks.some(
      (entry) =>
        entry.collectionId === collection.id && entry.bookId === book.id,
    ),
  );

  const activeChapter = readingPosition
    ? chapters.find((chapter) => chapter.id === readingPosition.chapterId) ??
      null
    : null;
  const activeChapterProgress = activeChapter
    ? chapterProgressPercent(activeChapter, bookDetails, book.id)
    : 0;
  const studyChapter = studyRequest
    ? chapters.find((chapter) => chapter.id === studyRequest.chapterId) ?? null
    : null;

  const tocItems: TocEntry[] =
    book.toc.length > 0
      ? book.toc
      : chapters.map((chapter, index) => ({
          id: `${book.id}-fallback-${chapter.id}`,
          parentId: null,
          title: chapter.title,
          depth: 0,
          orderIndex: index,
          targetChapterId: chapter.id,
          targetParagraphId: chapter.paragraphs[0]?.id ?? '',
        }));

  const openAt = (chapterId: string, paragraphId: string) => {
    if (metadataOnly) {
      navigate('/import');
      return;
    }
    const search = new URLSearchParams({ chapter: chapterId });
    if (paragraphId) search.set('paragraph', paragraphId);
    navigate(`/reader/${book.id}?${search.toString()}`);
  };

  const descriptionLong = book.description.length > 180;
  const metaLine = [
    `${book.pageCount} page${book.pageCount === 1 ? '' : 's'}`,
    `${chapterCount} chapter${chapterCount === 1 ? '' : 's'}`,
    minutes ? `~${minutes} min read` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <aside className="right-panel" aria-label="Book context">
      <div className="context-head">
        <span className="context-label">Book</span>
        {onToggleCollapsed ? (
          <button
            type="button"
            className="icon-btn has-tooltip"
            data-tooltip="Collapse book context"
            aria-label="Collapse book context"
            aria-expanded={true}
            onClick={onToggleCollapsed}
          >
            <Icon name="panel-close-right" size={18} />
          </button>
        ) : null}
      </div>

      <section className="context-summary" aria-label={book.title}>
        <div className="context-book-head">
          <div className="context-cover">
            <BookCover
              bookId={book.id}
              title={book.title}
              author={book.author}
              coverDataUrl={book.coverDataUrl}
              size="fill"
            />
          </div>
          <div className="context-book-text">
            <h2 className="context-title">{book.title}</h2>
            <p className="context-author">{book.author}</p>
            {percent > 0 ? (
              <span className="context-progress">{percent}% read</span>
            ) : null}
          </div>
        </div>

        <p className="context-meta-line">{metaLine}</p>
        {book.tags.length > 0 || bookCollections.length > 0 ? (
          <div className="context-tags">
            {book.tags.map((tag) => (
              <span className="tag" key={tag}>
                {tag}
              </span>
            ))}
            {bookCollections.map((collection) => (
              <span className="tag tag-accent" key={collection.id}>
                {collection.name}
              </span>
            ))}
          </div>
        ) : null}

        <div className="context-actions">
          {metadataOnly ? (
            <Link to="/import" className="btn btn-primary btn-sm">
              <Icon name="upload" size={16} />
              Import PDF
            </Link>
          ) : (
            <Link to={`/reader/${book.id}`} className="btn btn-primary btn-sm">
              <Icon name="book-open" size={16} />
              {percent > 0 ? 'Resume' : 'Start reading'}
            </Link>
          )}
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => {
              if (playingThis) void togglePlay();
              else void startListening(book.id);
            }}
            disabled={!narration.configured || metadataOnly}
            title={
              metadataOnly
                ? 'Import the PDF on this device to listen.'
                : narration.configured
                  ? 'Listen with narration'
                  : narration.statusMessage
            }
          >
            <Icon name={playingThis ? 'pause' : 'headphones'} size={16} />
            {playingThis ? 'Listening' : 'Listen'}
          </button>
          <button
            type="button"
            className={`icon-btn has-tooltip context-queue-btn ${inQueue ? 'is-active' : ''}`}
            data-tooltip={inQueue ? 'In reading queue' : 'Add to reading queue'}
            aria-label={
              inQueue
                ? `Remove ${book.title} from reading queue`
                : `Add ${book.title} to reading queue`
            }
            aria-pressed={inQueue}
            onClick={() => {
              if (inQueue) void removeQueueItem(book.id);
              else void addQueueItem(book.id);
            }}
          >
            <Icon name="queue" size={18} />
          </button>
        </div>

        {metadataOnly ? (
          <p className="context-note small">
            This book was synced from another device. Its PDF is not on this
            device yet — import the same PDF to attach chapters and start
            reading.
          </p>
        ) : null}

        <p
          className={`context-description ${showMore ? 'is-expanded' : ''}`}
        >
          {book.description}
        </p>
        {descriptionLong ? (
          <button
            type="button"
            className="link-btn context-more-btn"
            aria-expanded={showMore}
            onClick={() => setShowMore((value) => !value)}
          >
            {showMore ? 'Show less' : 'Show more'}
          </button>
        ) : null}
      </section>

      <section className="context-section" aria-label="Contents">
        <div className="context-section-head">
          <h3>Contents</h3>
          <span className="section-count">
            {tocItems.length} entr{tocItems.length === 1 ? 'y' : 'ies'}
          </span>
        </div>
        {tocItems.length === 0 ? (
          <p className="muted small">This book has no contents entries yet.</p>
        ) : (
          <ContentsToc
            tocItems={tocItems}
            chapters={chapters}
            activeTocId={activeTocId}
            onNavigate={(entry) =>
              openAt(entry.targetChapterId, entry.targetParagraphId)
            }
            onStudy={(chapter, scope) =>
              setStudyRequest({ chapterId: chapter.id, scope })
            }
          />
        )}
        {activeChapter ? (
          <div className="context-current-progress">
            <div className="progress-bar" aria-hidden="true">
              <span style={{ width: `${activeChapterProgress}%` }} />
            </div>
            <span className="section-count">
              {activeChapter.title} · {activeChapterProgress}%
            </span>
          </div>
        ) : null}
      </section>

      <section className="context-section" aria-label="Annotations">
        <div className="context-section-head">
          <h3>Annotations</h3>
          <span className="section-count">
            {bookmarks.length} bookmark{bookmarks.length === 1 ? '' : 's'} ·{' '}
            {highlights.length} highlight{highlights.length === 1 ? '' : 's'}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-tonal btn-sm annotation-export-btn"
          onClick={() => setExportOpen(true)}
        >
          <Icon name="upload" size={14} />
          Export annotations
        </button>
        {bookmarks.length === 0 && highlights.length === 0 ? (
          <p className="muted small">
            No bookmarks or highlights yet. Bookmark a section or select text in
            the reader to highlight it. Bookmarks and notes stay on this device.
          </p>
        ) : (
          <div className="context-annotation-list">
            {bookmarks.map((bookmark) => (
              <div className="context-annotation-row" key={bookmark.id}>
                <button
                  type="button"
                  className="context-annotation-item"
                  onClick={() => openAt(bookmark.chapterId, bookmark.paragraphId)}
                >
                  <Icon name="bookmark" size={14} />
                  <span className="annotation-snippet">
                    <strong>{bookmark.label}</strong>
                    <br />
                    {bookmark.chapterTitle}
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove bookmark ${bookmark.label}`}
                  onClick={() => void removeBookmark(bookmark.id)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            ))}
            {highlights.map((highlight) => (
              <button
                key={highlight.id}
                type="button"
                className="context-annotation-item"
                onClick={() => openAt(highlight.chapterId, highlight.paragraphId)}
              >
                <span
                  className="annotation-swatch"
                  style={{ background: SWATCH_VAR[highlight.color] }}
                  aria-hidden="true"
                />
                <span className="annotation-snippet">
                  {highlight.text}
                  {highlight.note ? (
                    <>
                      <br />
                      <em>Note: {highlight.note}</em>
                    </>
                  ) : null}
                </span>
              </button>
            ))}
          </div>
        )}
        {readingPosition ? (
          <p className="panel-note">
            Position saved on this device at{' '}
            {activeChapter?.title ?? 'your last chapter'}.
          </p>
        ) : null}
      </section>

      <AnnotationExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        initialBookId={book.id}
      />
      {studyChapter && bookDetails ? (
        <StudySetupDialog
          open
          onClose={() => setStudyRequest(null)}
          bookId={book.id}
          contentHash={book.contentHash}
          chapters={chapters}
          figures={bookDetails.figures}
          chapter={studyChapter}
          initialScope={studyRequest?.scope ?? 'chapter'}
        />
      ) : null}
    </aside>
  );
}
