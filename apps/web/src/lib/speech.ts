import type { NarrationState, NarrationUnit } from '../types';

const UNCONFIGURED_MESSAGE =
  "Device voice isn't available in this browser. Use a browser with Web Speech to listen.";

function speechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

function clampRate(rate: number): number {
  return Math.min(2.5, Math.max(0.5, Math.round(rate * 20) / 20));
}

/**
 * Device-speech narration engine (Web Speech API). Keeps sentence-unit state
 * in sync for the reader highlight and bottom player bar, and falls back to a
 * timed progression when the browser never fires boundary/end events.
 */
export class SpeechEngine {
  private units: NarrationUnit[] = [];
  private index = 0;
  private rate = 1;
  private bookId: string | null = null;
  private bookTitle: string | null = null;
  private playing = false;
  private paused = false;
  private started = false;
  private configured = speechSupported();
  private statusMessage = speechSupported()
    ? 'Device voice · offline'
    : UNCONFIGURED_MESSAGE;
  private generation = 0;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private readonly onChange: (state: NarrationState) => void;

  constructor(onChange: (state: NarrationState) => void) {
    this.onChange = onChange;
  }

  state(): NarrationState {
    const unit = this.units[this.index];
    return {
      supported: speechSupported(),
      configured: this.configured,
      statusMessage: this.statusMessage,
      bookId: this.bookId,
      bookTitle: this.bookTitle,
      chapterId: unit?.chapterId ?? null,
      chapterTitle: unit?.chapterTitle ?? null,
      unitIndex: this.index,
      unitCount: this.units.length,
      playing: this.playing,
      started: this.started,
      rate: this.rate,
      activeText: unit?.speakText ?? '',
      activeChapterTitle: unit?.chapterTitle ?? '',
    };
  }

  currentUnit(): NarrationUnit | null {
    return this.units[this.index] ?? null;
  }

  private emit(): void {
    this.onChange(this.state());
  }

  load(
    units: NarrationUnit[],
    bookId: string,
    bookTitle: string,
    startIndex = 0,
  ): void {
    this.cancelSpeech();
    this.units = units;
    this.bookId = bookId;
    this.bookTitle = bookTitle;
    this.index = Math.min(
      Math.max(0, startIndex),
      Math.max(0, units.length - 1),
    );
    this.playing = false;
    this.paused = false;
    this.started = false;
    this.configured = speechSupported();
    this.statusMessage = this.configured
      ? 'Device voice · offline'
      : UNCONFIGURED_MESSAGE;
    this.emit();
  }

  clear(): void {
    this.cancelSpeech();
    this.units = [];
    this.bookId = null;
    this.bookTitle = null;
    this.index = 0;
    this.playing = false;
    this.paused = false;
    this.started = false;
    this.emit();
  }

  private cancelSpeech(): void {
    this.generation++;
    if (this.watchdog !== null) {
      clearTimeout(this.watchdog);
      this.watchdog = null;
    }
    if (speechSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore unavailable speech implementations.
      }
    }
  }

  private chooseVoice(): SpeechSynthesisVoice | null {
    if (!speechSupported()) return null;
    try {
      const voices = window.speechSynthesis.getVoices();
      if (voices.length === 0) return null;
      const english = voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
      return (
        english.find((v) => v.default) ??
        voices.find((v) => v.default) ??
        english[0] ??
        voices[0] ??
        null
      );
    } catch {
      return null;
    }
  }

  private estimateDuration(text: string): number {
    const words = Math.max(1, text.trim().split(/\s+/).length);
    return Math.max(900, (words * 270) / this.rate + 1100);
  }

  private armWatchdog(): void {
    if (this.watchdog !== null) clearTimeout(this.watchdog);
    const unit = this.units[this.index];
    if (!unit) return;
    const generation = this.generation;
    this.watchdog = setTimeout(() => {
      if (generation !== this.generation) return;
      if (!this.playing) return;
      this.advance();
    }, this.estimateDuration(unit.speakText));
  }

  private speakCurrent(): void {
    const unit = this.units[this.index];
    if (!unit) {
      this.playing = false;
      this.emit();
      return;
    }
    this.playing = true;
    this.paused = false;
    this.started = true;
    this.generation++;
    const generation = this.generation;
    if (speechSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore.
      }
      try {
        const utterance = new SpeechSynthesisUtterance(unit.speakText);
        utterance.rate = this.rate;
        utterance.lang =
          this.chooseVoice()?.lang ??
          (typeof navigator !== 'undefined' ? navigator.language : 'en-US') ??
          'en-US';
        const voice = this.chooseVoice();
        if (voice) utterance.voice = voice;
        utterance.onend = () => {
          if (generation !== this.generation) return;
          if (this.watchdog !== null) {
            clearTimeout(this.watchdog);
            this.watchdog = null;
          }
          this.advance();
        };
        utterance.onerror = (event) => {
          if (generation !== this.generation) return;
          const error = event.error;
          if (error === 'interrupted' || error === 'canceled') return;
          if (
            error === 'synthesis-unavailable' ||
            error === 'language-unavailable' ||
            error === 'voice-unavailable'
          ) {
            this.configured = false;
            this.statusMessage =
              "Device voice isn't configured on this device. Choose a different voice source later or use another browser.";
            this.playing = false;
            this.emit();
            return;
          }
          // Other errors fall back to timed progression below.
        };
        window.speechSynthesis.speak(utterance);
      } catch {
        // Fall through to timed progression so the reader highlight still
        // tracks narration in restricted environments.
      }
    }
    this.armWatchdog();
    this.emit();
  }

  private advance(): void {
    if (!this.playing) return;
    if (this.index + 1 >= this.units.length) {
      this.playing = false;
      this.paused = false;
      this.started = false;
      if (this.watchdog !== null) {
        clearTimeout(this.watchdog);
        this.watchdog = null;
      }
      this.emit();
      return;
    }
    this.index++;
    this.speakCurrent();
  }

  play(): void {
    if (!this.configured) {
      this.emit();
      return;
    }
    if (this.units.length === 0) return;
    if (this.playing) return;
    if (this.paused) {
      this.resume();
      return;
    }
    this.speakCurrent();
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    this.paused = true;
    if (this.watchdog !== null) {
      clearTimeout(this.watchdog);
      this.watchdog = null;
    }
    if (speechSupported()) {
      try {
        window.speechSynthesis.pause();
      } catch {
        // Ignore.
      }
    }
    this.emit();
  }

  resume(): void {
    if (!this.paused || this.units.length === 0) return;
    this.paused = false;
    this.playing = true;
    if (speechSupported()) {
      try {
        window.speechSynthesis.resume();
      } catch {
        // Ignore.
      }
    }
    this.armWatchdog();
    this.emit();
  }

  toggle(): void {
    if (this.playing) {
      this.pause();
    } else if (this.paused) {
      this.resume();
    } else {
      this.play();
    }
  }

  stop(): void {
    this.cancelSpeech();
    this.playing = false;
    this.paused = false;
    this.started = false;
    this.emit();
  }

  next(): void {
    if (this.units.length === 0) return;
    const wasActive = this.playing || this.paused;
    this.cancelSpeech();
    this.index = Math.min(this.units.length - 1, this.index + 1);
    if (wasActive) {
      this.speakCurrent();
    } else {
      this.emit();
    }
  }

  prev(): void {
    if (this.units.length === 0) return;
    const wasActive = this.playing || this.paused;
    this.cancelSpeech();
    this.index = Math.max(0, this.index - 1);
    if (wasActive) {
      this.speakCurrent();
    } else {
      this.emit();
    }
  }

  goTo(index: number, autoplay = true): void {
    if (this.units.length === 0) return;
    const wasActive = this.playing || this.paused;
    this.cancelSpeech();
    this.index = Math.min(this.units.length - 1, Math.max(0, index));
    if (autoplay || wasActive) {
      this.speakCurrent();
    } else {
      this.emit();
    }
  }

  setRate(rate: number): void {
    const next = clampRate(rate);
    if (next === this.rate) return;
    this.rate = next;
    if (this.playing) {
      this.speakCurrent();
    } else {
      this.emit();
    }
  }
}
