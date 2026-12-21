import { useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { TocEntry } from '../types';
import { useAppStore } from '../state/store';
import { BookCover } from './BookCover';
import { Icon } from './Icons';

const SWATCH_VAR: Record<string, string> = {
  amber: 'var(--highlight-amber)',
  rose: 'var(--highlight-rose)',
  teal: 'var(--highlight-teal)',
  violet: 'var(--highlight-violet)',
};

export function RightPanel() {
  const books = useAppStore((s) => s.books);
  const details = useAppStore((s) => s.details);
  const detailsLoading = useAppStore((s) => s.detailsLoading);
  const activeBookId = useAppStore((s) => s.settings.activeBookId);
  const selectedBookId = useAppStore((s) => s.selectedBookId);
  const narration = useAppStore((s) => s.narration);
  const loadBookDetails = useAppStore((s) => s.loadBookDetails);
  const startListening = useAppStore((s) => s.startListening);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const navigate = useNavigate();

  const targetId = activeBookId ?? selectedBookId ?? books[0]?.id ?? null;
  const book = books.find((b) => b.id === targetId) ?? null;

  useEffect(() => {
    if (!book) return;
    if (details?.bookId !== book.id && !detailsLoading) {
      void loadBookDetails(book.id);
    }
  }, [book, details?.bookId, detailsLoading, loadBookDetails]);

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

  if (!book) {
    return (
      <aside className="right-panel" aria-label="Book context">
        <div className="context-head">
          <span className="eyebrow">Book context</span>
        </div>
        <p className="muted small">
          No book selected yet. Import a PDF or choose a book to see its
          contents, metadata and annotations here.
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
  const playingThis = narration.playing && narration.bookId === book.id;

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
    const search = new URLSearchParams({ chapter: chapterId });
    if (paragraphId) search.set('paragraph', paragraphId);
    navigate(`/reader/${book.id}?${search.toString()}`);
  };

  return (
    <aside className="right-panel" aria-label="Book context">
      <div className="context-head">
        <span className="eyebrow">Book context</span>
        {percent > 0 ? (
          <span className="section-count">{percent}% read</span>
        ) : null}
      </div>

      <div className="context-cover">
        <BookCover
          bookId={book.id}
          title={book.title}
          author={book.author}
          coverDataUrl={book.coverDataUrl}
          size="fill"
        />
      </div>

      <div className="context-actions">
        <Link to={`/reader/${book.id}`} className="btn btn-primary btn-sm">
          <Icon name="book-open" size={16} />
          {percent > 0 ? 'Resume reading' : 'Start reading'}
        </Link>
        <button
          type="button"
          className="btn btn-tonal btn-sm"
          onClick={() => {
            if (playingThis) void togglePlay();
            else void startListening(book.id);
          }}
          disabled={!narration.configured}
          title={
            narration.configured
              ? 'Listen with device voice'
              : narration.statusMessage
          }
        >
          <Icon name={playingThis ? 'pause' : 'headphones'} size={16} />
          {playingThis ? 'Listening' : 'Listen'}
        </button>
      </div>

      <h2 className="context-title">{book.title}</h2>
      <p className="context-author">{book.author}</p>

      <div className="context-meta">
        <span className="tag">{book.pageCount} pages</span>
        <span className="tag">{book.toc.length} contents entries</span>
        {book.tags.map((tag) => (
          <span className="tag" key={tag}>
            {tag}
          </span>
        ))}
      </div>

      <p className="context-description">{book.description}</p>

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
          <div className="context-toc">
            {tocItems.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`toc-link ${entry.id === activeTocId ? 'active' : ''}`}
                data-depth={Math.min(2, entry.depth)}
                aria-current={entry.id === activeTocId ? 'location' : undefined}
                onClick={() =>
                  openAt(entry.targetChapterId, entry.targetParagraphId)
                }
              >
                {entry.title}
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="context-section" aria-label="Annotations">
        <div className="context-section-head">
          <h3>Annotations</h3>
          <span className="section-count">
            {bookmarks.length} bookmark{bookmarks.length === 1 ? '' : 's'} ·{' '}
            {highlights.length} highlight{highlights.length === 1 ? '' : 's'}
          </span>
        </div>
        {bookmarks.length === 0 && highlights.length === 0 ? (
          <p className="muted small">
            No bookmarks or highlights yet. Bookmark a section or select text in
            the reader to highlight it.
          </p>
        ) : (
          <>
            {bookmarks.slice(0, 4).map((bookmark) => (
              <button
                key={bookmark.id}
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
            ))}
            {highlights.slice(0, 5).map((highlight) => (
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
          </>
        )}
      </section>

      {readingPosition ? (
        <p className="panel-note">
          Position saved on this device at{' '}
          {chapters.find((c) => c.id === readingPosition.chapterId)?.title ??
            'your last chapter'}
          .
        </p>
      ) : null}
    </aside>
  );
}
