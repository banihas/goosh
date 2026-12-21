import { useEffect, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useAppStore } from '../state/store';
import type { NarrationRepeatMode } from '../types';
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
import { ActionMenu, Modal, type MenuAction } from './ui';
import { QueueDialog } from './CollectionsDialogs';

export function PlayerBar() {
  const books = useAppStore((s) => s.books);
  const narration = useAppStore((s) => s.narration);
  const settings = useAppStore((s) => s.settings);
  const queue = useAppStore((s) => s.queue);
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
  const toast = useAppStore((s) => s.toast);
  const [voiceInfoOpen, setVoiceInfoOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const update = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', update);
    update();
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  const book =
    books.find((b) => b.id === narration.bookId) ??
    books.find((b) => b.id === activeBookId) ??
    books.find((b) => b.id === selectedBookId) ??
    books[0] ??
    null;

  const providerId = narration.providerId ?? settings.tts.providerId;
  const sourceLabel = voiceSourceLabel(providerId);
  const compactSourceLabel =
    providerId === 'system'
      ? 'Device voice'
      : providerId === 'elevenlabs'
        ? 'ElevenLabs'
        : providerId === 'openrouter'
          ? 'OpenRouter'
          : 'Not configured';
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
  const progressPercent =
    totalMs > 0 ? Math.min(100, Math.max(0, (positionMs / totalMs) * 100)) : 0;

  const subtitle = !configured
    ? narration.statusMessage
    : narration.status === 'buffering'
      ? 'Preparing sentence…'
      : narration.chapterTitle
        ? `${narration.chapterTitle}${narration.sentenceCount > 0 ? ` · Sentence ${narration.sentenceIndex + 1} of ${narration.sentenceCount}` : ''}`
        : book?.progressChapterTitle ?? (book ? 'Ready to listen' : 'No book selected');

  const speedOptions = speedOptionsFor(providerId);
  const currentSpeed = narration.rate;
  const sleepLabel =
    SLEEP_TIMERS.find((mode) => mode.id === narration.sleepTimer)?.label ??
    'Off';
  const repeatActive = narration.repeatMode !== 'off';
  const sleepActive = narration.sleepTimer !== 'off';

  const repeatActions: MenuAction[] = (
    Object.keys(REPEAT_LABELS) as NarrationRepeatMode[]
  ).map((mode) => ({
    key: mode,
    label: `Repeat: ${REPEAT_LABELS[mode]}`,
    icon: narration.repeatMode === mode ? 'check' : undefined,
    onSelect: () => setRepeatMode(mode),
  }));

  const sleepActions: MenuAction[] = SLEEP_TIMERS.map((mode) => ({
    key: mode.id,
    label: `Sleep timer: ${mode.label}`,
    icon: narration.sleepTimer === mode.id ? 'check' : undefined,
    onSelect: () => setSleepTimer(mode.id),
  }));

  const speedActions: MenuAction[] = [
    ...speedOptions.map((option) => ({
      key: String(option),
      label: speedLabel(option),
      icon: currentSpeed === option ? ('check' as const) : undefined,
      onSelect: () => void setRate(option),
    })),
  ];
  if (!speedOptions.includes(currentSpeed)) {
    speedActions.push({
      key: `current-${currentSpeed}`,
      label: speedLabel(currentSpeed),
      icon: 'check',
      onSelect: () => void setRate(currentSpeed),
    });
  }

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else {
        toast('Fullscreen is not available in this browser.');
      }
    } catch {
      toast('Fullscreen is not available in this browser.');
    }
  };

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
      <div className="player-mobile-progress" aria-hidden="true">
        <span style={{ width: `${progressPercent}%` }} />
      </div>

      <div className="player-track">
        {book ? (
          <Link
            to={`/reader/${book.id}`}
            className="player-cover-btn has-tooltip"
            data-tooltip="Open book"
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
          {narration.speakingVoiceLabel ? (
            <span className="player-cast-label">{narration.speakingVoiceLabel}</span>
          ) : null}
        </div>
      </div>

      <div className="player-center">
        <div className="player-controls">
          <ActionMenu
            actions={repeatActions}
            label={`Repeat: ${REPEAT_LABELS[narration.repeatMode]}`}
            tooltip={`Repeat: ${REPEAT_LABELS[narration.repeatMode]}`}
            className={`icon-btn has-tooltip player-extra-control ${repeatActive ? 'is-active' : ''}`}
          >
            <Icon name="repeat" size={18} />
          </ActionMenu>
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
          <ActionMenu
            actions={sleepActions}
            label={`Sleep timer: ${sleepLabel}`}
            tooltip={`Sleep timer: ${sleepLabel}`}
            className={`icon-btn has-tooltip player-extra-control ${sleepActive ? 'is-active' : ''}`}
          >
            <Icon name="moon" size={18} />
          </ActionMenu>
          <button
            type="button"
            className="icon-btn has-tooltip player-extra-control"
            data-tooltip="Reading queue"
            aria-label="Open reading queue"
            aria-haspopup="dialog"
            onClick={() => setQueueOpen(true)}
          >
            <Icon name="queue" size={18} />
            {queue.length > 0 ? (
              <span className="player-badge" aria-hidden="true">
                {queue.length}
              </span>
            ) : null}
          </button>
        </div>

        <div className="player-timeline">
          <span className="player-time" aria-label="Elapsed time">
            {formatNarrationTime(positionMs)}
          </span>
          <input
            id="transport-timeline"
            name="transport-timeline"
            type="range"
            className="transport-scrubber"
            style={{ '--progress': `${progressPercent}%` } as CSSProperties}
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
        <span className="sr-only" aria-live="polite">
          {narration.playing && narration.sentenceText
            ? `Now reading: ${narration.sentenceText}`
            : ''}
        </span>
      </div>

      <div className="player-right">
        <ActionMenu
          actions={speedActions}
          label={`Playback speed ${speedLabel(currentSpeed)}`}
          tooltip={`Playback speed ${speedLabel(currentSpeed)}`}
          className="player-speed-btn has-tooltip"
        >
          <span className="player-speed-label">{speedLabel(currentSpeed)}</span>
        </ActionMenu>
        <button
          type="button"
          className="voice-chip voice-chip-btn"
          data-state={configured ? 'ready' : 'not-configured'}
          aria-label={`Voice source: ${configured ? sourceLabel : narration.statusMessage}. More info`}
          title={narration.statusMessage}
          onClick={() => setVoiceInfoOpen(true)}
        >
          <span className="voice-dot" aria-hidden="true" />
          <span className="voice-chip-label">
            {configured ? compactSourceLabel : 'Not configured'}
          </span>
        </button>
        <Link
          to="/settings?section=narration"
          className="icon-btn has-tooltip"
          data-tooltip="Narration settings"
          aria-label="Narration settings"
        >
          <Icon name="settings" size={18} />
        </Link>
        <button
          type="button"
          className="icon-btn has-tooltip"
          data-tooltip={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          aria-pressed={isFullscreen}
          onClick={() => void toggleFullscreen()}
        >
          <Icon name="maximize" size={18} />
        </button>
        <button
          type="button"
          className="icon-btn has-tooltip"
          data-tooltip="Stop narration"
          aria-label="Stop narration"
          disabled={narration.status === 'idle' || !narration.bookId}
          onClick={stopListening}
        >
          <Icon name="stop" size={18} />
        </button>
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

      <QueueDialog open={queueOpen} onClose={() => setQueueOpen(false)} />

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
