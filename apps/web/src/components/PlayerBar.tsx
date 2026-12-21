import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAppStore } from '../state/store';
import type { NarrationRepeatMode, SleepTimerMode } from '../types';
import {
  REPEAT_LABELS,
  SLEEP_TIMERS,
  speedLabel,
  speedOptionsFor,
  voiceSourceExplanation,
  voiceSourceLabel,
} from '../lib/tts/settings';
import {
  formatNarrationRemaining,
  formatNarrationTime,
} from '../lib/tts/sentence';
import { BookCover } from './BookCover';
import { Icon } from './Icons';
import { Modal } from './ui';

export function PlayerBar() {
  const books = useAppStore((s) => s.books);
  const narration = useAppStore((s) => s.narration);
  const settings = useAppStore((s) => s.settings);
  const activeBookId = useAppStore((s) => s.settings.activeBookId);
  const selectedBookId = useAppStore((s) => s.selectedBookId);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const nextSentence = useAppStore((s) => s.nextSentence);
  const prevSentence = useAppStore((s) => s.prevSentence);
  const setRate = useAppStore((s) => s.setRate);
  const seekTo = useAppStore((s) => s.seekTo);
  const setSleepTimer = useAppStore((s) => s.setSleepTimer);
  const setRepeatMode = useAppStore((s) => s.setRepeatMode);
  const stopListening = useAppStore((s) => s.stopListening);
  const retryNarration = useAppStore((s) => s.retryNarration);
  const useDeviceVoice = useAppStore((s) => s.useDeviceVoice);
  const [voiceInfoOpen, setVoiceInfoOpen] = useState(false);

  const book =
    books.find((b) => b.id === narration.bookId) ??
    books.find((b) => b.id === activeBookId) ??
    books.find((b) => b.id === selectedBookId) ??
    books[0] ??
    null;

  const providerId = narration.providerId ?? settings.tts.providerId;
  const sourceLabel = voiceSourceLabel(providerId);
  const configured = narration.configured;
  const canPlay = Boolean(book) && configured && book?.hasLocalPdf !== false;
  const canStep = configured && narration.sentenceCount > 0;
  const totalMs =
    narration.durationMs && narration.durationMs > 0
      ? narration.durationMs
      : narration.estimatedTotalMs;
  const positionMs =
    narration.durationMs && narration.durationMs > 0
      ? Math.min(narration.positionMs, narration.durationMs)
      : narration.estimatedElapsedMs;
  const remainingMs = Math.max(0, totalMs - positionMs);

  const subtitle = !configured
    ? narration.statusMessage
    : narration.status === 'buffering'
      ? 'Preparing sentence…'
      : narration.chapterTitle
        ? `${narration.chapterTitle}${narration.sentenceCount > 0 ? ` · Sentence ${narration.sentenceIndex + 1} of ${narration.sentenceCount}` : ''}`
        : book?.progressChapterTitle ?? (book ? 'Ready to listen' : 'No book selected');

  const excerpt =
    narration.sentenceText.trim() ||
    narration.activeText.trim() ||
    (book ? 'Select play to start narration.' : 'Nothing playing');

  const speedOptions = speedOptionsFor(providerId);
  const currentSpeed = narration.rate;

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
          <span className="player-excerpt">{excerpt}</span>
          {narration.speakingVoiceLabel ? (
            <span className="player-cast-label">{narration.speakingVoiceLabel}</span>
          ) : null}
        </div>
      </div>

      <div className="player-center">
        <div className="player-controls">
          <button
            type="button"
            className="icon-btn has-tooltip"
            data-tooltip="Previous sentence"
            aria-label="Previous sentence"
            disabled={!canStep || narration.sentenceIndex <= 0}
            onClick={prevSentence}
          >
            <Icon name="skip-back" size={18} />
          </button>
          <button
            type="button"
            className="player-play"
            aria-label={
              !configured
                ? 'Play narration — not configured'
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
            disabled={!canStep || narration.sentenceIndex >= narration.sentenceCount - 1}
            onClick={nextSentence}
          >
            <Icon name="skip-forward" size={18} />
          </button>
          <button
            type="button"
            className="icon-btn has-tooltip"
            data-tooltip="Stop narration"
            aria-label="Stop narration"
            disabled={narration.status === 'idle' || !narration.bookId}
            onClick={stopListening}
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="player-timeline">
          <span className="player-time" aria-label="Elapsed time">
            {formatNarrationTime(positionMs)}
          </span>
          <input
            type="range"
            className="transport-scrubber"
            min={0}
            max={Math.max(1, Math.round(totalMs))}
            step={250}
            value={Math.min(Math.round(positionMs), Math.max(1, Math.round(totalMs)))}
            disabled={!canStep}
            aria-label="Narration timeline"
            aria-valuetext={`${formatNarrationTime(positionMs)} elapsed, ${formatNarrationRemaining(remainingMs)}`}
            onChange={(event) => seekTo(Number(event.target.value))}
          />
          <span className="player-time" aria-label="Remaining time">
            {formatNarrationRemaining(remainingMs)}
          </span>
        </div>
        <div className="player-progress">
          <span>
            {narration.sentenceCount > 0
              ? `${narration.sentenceIndex + 1} / ${narration.sentenceCount}`
              : '0 / 0'}
          </span>
          <span className="sr-only" aria-live="polite">
            {narration.playing && narration.sentenceText
              ? `Now reading: ${narration.sentenceText}`
              : ''}
          </span>
        </div>
        {narration.status === 'error' ? (
          <div className="transport-error" role="alert">
            <span>{narration.error ?? 'Narration failed.'}</span>
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              onClick={retryNarration}
            >
              Retry
            </button>
            {providerId !== 'system' ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void useDeviceVoice()}
              >
                Use device voice
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="player-right">
        <div className="player-select-group">
          <label className="sr-only" htmlFor="transport-sleep">
            Sleep timer
          </label>
          <select
            id="transport-sleep"
            className="transport-select"
            aria-label={`Sleep timer: ${SLEEP_TIMERS.find((m) => m.id === narration.sleepTimer)?.label ?? 'Off'}`}
            value={narration.sleepTimer}
            onChange={(event) =>
              setSleepTimer(event.target.value as SleepTimerMode)
            }
          >
            {SLEEP_TIMERS.map((mode) => (
              <option key={mode.id} value={mode.id}>
                Sleep: {mode.label}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="transport-repeat">
            Repeat mode
          </label>
          <select
            id="transport-repeat"
            className="transport-select"
            aria-label={`Repeat: ${REPEAT_LABELS[narration.repeatMode]}`}
            value={narration.repeatMode}
            onChange={(event) =>
              setRepeatMode(event.target.value as NarrationRepeatMode)
            }
          >
            {(Object.keys(REPEAT_LABELS) as NarrationRepeatMode[]).map((mode) => (
              <option key={mode} value={mode}>
                Repeat: {REPEAT_LABELS[mode]}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="transport-speed">
            Playback speed
          </label>
          <select
            id="transport-speed"
            className="transport-select"
            aria-label={`Playback speed ${speedLabel(currentSpeed)}`}
            value={currentSpeed}
            onChange={(event) => void setRate(Number(event.target.value))}
          >
            {speedOptions.map((option) => (
              <option key={option} value={option}>
                {speedLabel(option)}
              </option>
            ))}
            {!speedOptions.includes(currentSpeed) ? (
              <option value={currentSpeed}>{speedLabel(currentSpeed)}</option>
            ) : null}
          </select>
        </div>
        <button
          type="button"
          className="voice-chip voice-chip-btn"
          data-state={configured ? 'ready' : 'not-configured'}
          aria-label={`Voice source: ${configured ? sourceLabel : narration.statusMessage}. More info`}
          title={narration.statusMessage}
          onClick={() => setVoiceInfoOpen(true)}
        >
          <span className="voice-dot" aria-hidden="true" />
          {configured ? sourceLabel : 'Not configured'}
        </button>
      </div>

      <Modal
        open={voiceInfoOpen}
        onClose={() => setVoiceInfoOpen(false)}
        title={configured ? sourceLabel : 'Voice source not configured'}
      >
        <div className="modal-form">
          <p>
            {configured
              ? voiceSourceExplanation(providerId)
              : narration.statusMessage}
          </p>
          {narration.voiceModelLabel && configured ? (
            <p className="muted small">Current voice: {narration.voiceModelLabel}</p>
          ) : null}
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setVoiceInfoOpen(false)}
            >
              Close
            </button>
          </div>
        </div>
      </Modal>
    </footer>
  );
}
