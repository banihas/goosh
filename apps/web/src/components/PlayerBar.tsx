import { Link } from 'react-router-dom';
import { useAppStore } from '../state/store';
import { BookCover } from './BookCover';
import { Icon } from './Icons';

const RATES = [0.75, 1, 1.25, 1.5, 2];

function formatRate(rate: number): string {
  return `${Number.isInteger(rate) ? rate : rate.toFixed(2).replace(/0$/, '')}×`;
}

export function PlayerBar() {
  const books = useAppStore((s) => s.books);
  const narration = useAppStore((s) => s.narration);
  const activeBookId = useAppStore((s) => s.settings.activeBookId);
  const selectedBookId = useAppStore((s) => s.selectedBookId);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const nextSentence = useAppStore((s) => s.nextSentence);
  const prevSentence = useAppStore((s) => s.prevSentence);
  const setRate = useAppStore((s) => s.setRate);

  const book =
    books.find((b) => b.id === narration.bookId) ??
    books.find((b) => b.id === activeBookId) ??
    books.find((b) => b.id === selectedBookId) ??
    books[0] ??
    null;

  const configured = narration.configured;
  const canPlay = Boolean(book) && configured;
  const canStep = configured && narration.unitCount > 0;
  const subtitle = !configured
    ? 'Device voice not configured'
    : narration.chapterTitle ??
      book?.progressChapterTitle ??
      (book ? 'Ready to listen' : 'No book selected');

  const nextRate = () => {
    const index = RATES.indexOf(narration.rate);
    const next = RATES[(index + 1) % RATES.length];
    setRate(next);
  };

  const progressPercent =
    narration.unitCount > 0
      ? Math.min(
          100,
          Math.round(
            ((narration.unitIndex + (narration.playing ? 0.5 : 1)) /
              narration.unitCount) *
              100,
          ),
        )
      : 0;

  const cover =
    book !== null ? (
      <BookCover
        bookId={book.id}
        title={book.title}
        author={book.author}
        coverDataUrl={book.coverDataUrl}
        size="fill"
      />
    ) : (
      <div className="cover cover-fill" aria-hidden="true" />
    );

  return (
    <footer className="player-bar" aria-label="Narration player">
      <div className="player-track">
        {book ? (
          <Link
            to={`/reader/${book.id}`}
            className="player-cover-btn"
            aria-label={`Open ${book.title}`}
          >
            {cover}
          </Link>
        ) : (
          <div className="player-cover-btn">{cover}</div>
        )}
        <div className="player-text">
          {book ? (
            <Link to={`/reader/${book.id}`} className="player-title">
              {book.title}
            </Link>
          ) : (
            <span className="player-title">Nothing playing</span>
          )}
          <span className="player-subtitle">{subtitle}</span>
        </div>
      </div>

      <div className="player-center">
        <div className="player-controls">
          <button
            type="button"
            className="icon-btn has-tooltip"
            data-tooltip="Previous sentence"
            aria-label="Previous sentence"
            disabled={!canStep}
            onClick={prevSentence}
          >
            <Icon name="skip-back" size={18} />
          </button>
          <button
            type="button"
            className="player-play"
            aria-label={
              !configured
                ? 'Play narration — device voice not configured'
                : narration.playing
                  ? 'Pause narration'
                  : 'Play narration'
            }
            title={!configured ? narration.statusMessage : undefined}
            disabled={!canPlay}
            onClick={() => void togglePlay()}
          >
            <Icon name={narration.playing ? 'pause' : 'play'} size={20} />
          </button>
          <button
            type="button"
            className="icon-btn has-tooltip"
            data-tooltip="Next sentence"
            aria-label="Next sentence"
            disabled={!canStep}
            onClick={nextSentence}
          >
            <Icon name="skip-forward" size={18} />
          </button>
        </div>
        <div className="player-progress">
          <span>
            {narration.unitCount > 0
              ? `${narration.unitIndex + 1} / ${narration.unitCount}`
              : '0 / 0'}
          </span>
          <div className="player-progress-track" aria-hidden="true">
            <div
              className="player-progress-fill"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <span className="sr-only" aria-live="polite">
            {narration.playing && narration.activeText
              ? `Now reading: ${narration.activeText}`
              : ''}
          </span>
        </div>
      </div>

      <div className="player-right">
        <button
          type="button"
          className="speed-btn has-tooltip"
          data-tooltip="Playback speed"
          aria-label={`Playback speed ${formatRate(narration.rate)}`}
          onClick={nextRate}
        >
          {formatRate(narration.rate)}
        </button>
        <span
          className="voice-chip"
          data-state={configured ? 'ready' : 'not-configured'}
          role="status"
          aria-label={`Voice source: ${narration.statusMessage}`}
          title={narration.statusMessage}
        >
          <span className="voice-dot" aria-hidden="true" />
          {configured ? 'Device voice · offline' : 'Not configured'}
        </span>
      </div>
    </footer>
  );
}
