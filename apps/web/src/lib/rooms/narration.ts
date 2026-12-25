// Room Listen control (Phase 8c): reads snapshot blocks sequentially using the
// browser's system speech synthesis (the same engine `systemSpeech.ts` uses
// under the hood) and reports listening position so followers highlight and
// follow the host. Falls back with a clear message when speech is unavailable.

import type { RoomSnapshotBlock } from './types';

export interface RoomSpeechUtteranceLike {
  text: string;
  lang: string;
  rate: number;
  onstart: (() => void) | null;
  onboundary: ((event: { charIndex?: number }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
}

export interface RoomSpeechAdapter {
  supported(): boolean;
  speak(utterance: RoomSpeechUtteranceLike): void;
  cancel(): void;
  pause(): void;
  resume(): void;
  paused(): boolean;
  speaking(): boolean;
  createUtterance(text: string): RoomSpeechUtteranceLike;
}

export function browserRoomSpeech(): RoomSpeechAdapter {
  const synth =
    typeof window !== 'undefined' && 'speechSynthesis' in window
      ? window.speechSynthesis
      : null;
  const Utterance =
    typeof window !== 'undefined' && 'SpeechSynthesisUtterance' in window
      ? window.SpeechSynthesisUtterance
      : null;
  return {
    supported: () => Boolean(synth && Utterance),
    speak: (utterance) => {
      synth?.speak(utterance as unknown as SpeechSynthesisUtterance);
    },
    cancel: () => {
      try {
        synth?.cancel();
      } catch {
        // ignore
      }
    },
    pause: () => {
      try {
        synth?.pause();
      } catch {
        // ignore
      }
    },
    resume: () => {
      try {
        synth?.resume();
      } catch {
        // ignore
      }
    },
    paused: () => Boolean(synth?.paused),
    speaking: () => Boolean(synth?.speaking),
    createUtterance: (text) => {
      if (!Utterance) {
        return {
          text,
          lang: 'en-US',
          rate: 1,
          onstart: null,
          onboundary: null,
          onend: null,
          onerror: null,
        };
      }
      return new Utterance(text) as unknown as RoomSpeechUtteranceLike;
    },
  };
}

export interface RoomListeningProgress {
  blockId: string;
  blockIndex: number;
  percent: number;
  page?: number;
  speaking: boolean;
}

export interface RoomNarratorOptions {
  speech?: RoomSpeechAdapter;
  onProgress: (progress: RoomListeningProgress) => void;
  onUnsupported?: (message: string) => void;
  onFinished?: () => void;
  onError?: (message: string) => void;
  rate?: number;
}

const UNSUPPORTED_MESSAGE =
  'Listen isn’t available in this browser (system speech is unsupported). Reading-position sharing still works.';

export class RoomNarrator {
  private readonly speech: RoomSpeechAdapter;
  private blocks: RoomSnapshotBlock[] = [];
  private index = 0;
  private generation = 0;
  private active = false;
  private readonly options: RoomNarratorOptions;

  constructor(options: RoomNarratorOptions) {
    this.options = options;
    this.speech = options.speech ?? browserRoomSpeech();
  }

  get isSupported(): boolean {
    return this.speech.supported();
  }

  get isSpeaking(): boolean {
    return this.active;
  }

  /** Start (or restart) reading from `startIndex` (first non-page block). */
  start(blocks: RoomSnapshotBlock[], startIndex = 0): boolean {
    this.stop();
    if (!this.speech.supported()) {
      this.options.onUnsupported?.(UNSUPPORTED_MESSAGE);
      return false;
    }
    const playable = blocks.filter((block) => block.kind !== 'page' && block.text.trim());
    if (playable.length === 0) {
      this.options.onUnsupported?.('This room has no text to read aloud.');
      return false;
    }
    this.blocks = blocks;
    const anchor = blocks[startIndex];
    const anchorIndex = anchor ? playable.findIndex((block) => block.id === anchor.id) : 0;
    this.index = anchorIndex > 0 ? anchorIndex : 0;
    this.generation += 1;
    this.active = true;
    this.speakPlayable(playable, this.generation);
    return true;
  }

  private speakPlayable(playable: RoomSnapshotBlock[], generation: number): void {
    const block = playable[this.index];
    if (!block || generation !== this.generation || !this.active) {
      this.finish(generation);
      return;
    }
    const utterance = this.speech.createUtterance(block.text);
    utterance.lang = 'en-US';
    utterance.rate = this.options.rate ?? 1;
    utterance.onstart = () => {
      if (generation !== this.generation) return;
      this.options.onProgress({
        blockId: block.id,
        blockIndex: this.blocks.findIndex((item) => item.id === block.id),
        percent: 0,
        page: block.page,
        speaking: true,
      });
    };
    utterance.onboundary = (event) => {
      if (generation !== this.generation) return;
      const charIndex = Math.max(0, event.charIndex ?? 0);
      const percent =
        block.text.length > 0
          ? Math.min(100, Math.round((charIndex / block.text.length) * 100))
          : 0;
      this.options.onProgress({
        blockId: block.id,
        blockIndex: this.blocks.findIndex((item) => item.id === block.id),
        percent,
        page: block.page,
        speaking: true,
      });
    };
    utterance.onend = () => {
      if (generation !== this.generation || !this.active) return;
      this.index += 1;
      this.speakPlayable(playable, generation);
    };
    utterance.onerror = (event) => {
      if (generation !== this.generation) return;
      if (event?.error === 'interrupted' || event?.error === 'canceled') return;
      this.active = false;
      this.generation += 1;
      this.options.onError?.('System speech stopped unexpectedly. Try Listen again.');
    };
    this.speech.speak(utterance);
  }

  private finish(generation: number): void {
    if (generation !== this.generation) return;
    this.active = false;
    this.options.onFinished?.();
  }

  pause(): void {
    if (!this.active || !this.speech.supported()) return;
    if (this.speech.speaking() && !this.speech.paused()) this.speech.pause();
  }

  resume(): void {
    if (!this.active || !this.speech.supported()) return;
    if (this.speech.paused()) this.speech.resume();
  }

  stop(): void {
    if (!this.active && !this.speech.supported()) return;
    this.active = false;
    this.generation += 1;
    try {
      this.speech.cancel();
    } catch {
      // ignore
    }
  }
}
