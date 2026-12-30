import {
  type CharacterTiming,
  type NarrationRange,
  type NarrationRepeatMode,
  type NarrationSentence,
  type NarrationStartTarget,
  type NarrationState,
  type NarrationStatus,
  type SleepTimerMode,
  type StoredChapter,
  type TextFilterSettings,
  type TtsProviderId,
  type TtsModel,
  type TtsSegment,
  type TtsSettings,
  type TtsVoice,
} from '../../types';
import { buildTtsSegments, originalRangesForFiltered, ttsCacheKey } from './chunking';
import {
  lookupNarration,
  synthesizeAndStore,
} from './audioCache';
import { getApiKey } from './credentials';
import { TtsError, TtsProviderError } from './providers';
import {
  PAUSE_MODES,
  SLEEP_DURATIONS_MS,
  effectivePitchFor,
  normalizeTtsSettings,
  snapPitch,
  snapSpeed,
  ttsProviderLabel,
  voiceSourceLabel,
} from './settings';
import {
  originalStartForSpoken,
  pronounceText,
  spokenIndexForOriginalLocal,
  type PronouncedText,
} from './pronunciation';
import {
  estimateCharsMs,
  estimateNarrationMs,
  sentenceBoundsAt,
  sentenceSpans,
  splitSpeechUtterances,
  wordBoundsAt,
} from './sentence';
import {
  describeSpeechError,
  isNativeSpeechActive,
  resolveSystemVoice,
  speakNativeSystemChunk,
  speechSupported,
} from './systemSpeech';

export interface NarrationLocation {
  documentId: string;
  chapterId: string;
  chapterTitle: string;
  paragraphId: string;
  index: number;
  count: number;
}

export interface NarrationEngineHooks {
  onChange: (state: NarrationState) => void;
  onLocation?: (location: NarrationLocation) => void;
  fetchImpl?: typeof fetch;
  apiKeyProvider?: (providerId: TtsProviderId) => Promise<string | null>;
  audioFactory?: (src: string) => HTMLAudioElement;
}

export interface NarrationLoadInput {
  documentId: string;
  bookTitle: string;
  chapters: StoredChapter[];
  textFilter: TextFilterSettings;
  settings: TtsSettings;
  resume?:
    | ({
        chapterId?: string | null;
        paragraphId?: string | null;
      } & NarrationStartTarget)
    | null;
}

interface PreparedClip {
  segmentIndex: number;
  localStart: number;
  segment: TtsSegment;
  effectiveText: string;
  spoken: PronouncedText;
  timing: CharacterTiming | null;
  audioBytes: ArrayBuffer;
  voice: TtsVoice | null;
  cacheKey: string;
  mimeType: string;
}

interface PreloadedAudio {
  clip: PreparedClip;
  audio: HTMLAudioElement;
  url: string | null;
}

interface SystemToken {
  tokenId: number;
  generation: number;
  sentenceIndex: number;
  sentence: NarrationSentence;
  spoken: PronouncedText;
  chunks: Array<{ start: number; end: number }>;
  chunkIndex: number;
  voice: SpeechSynthesisVoice | null;
  voiceId: string;
  nativeCancel: (() => void) | null;
  startedAt: number;
  rawLength: number;
}

const EMPTY_STATE: NarrationState = {
  supported: false,
  configured: false,
  statusMessage: 'Narration is not configured.',
  documentId: null,
  bookTitle: null,
  chapterId: null,
  chapterTitle: null,
  paragraphId: null,
  unitIndex: 0,
  unitCount: 0,
  playing: false,
  started: false,
  rate: 1,
  activeText: '',
  activeChapterTitle: '',
  status: 'idle',
  providerId: null,
  modelId: null,
  modelName: null,
  voiceId: null,
  voiceName: null,
  voiceModelLabel: 'Narration',
  speakingVoiceLabel: null,
  segmentIndex: 0,
  segmentCount: 0,
  sentenceIndex: 0,
  sentenceCount: 0,
  sentenceText: '',
  activeRange: null,
  activeRanges: [],
  activeWordRange: null,
  durationMs: null,
  positionMs: 0,
  estimatedTotalMs: 0,
  estimatedElapsedMs: 0,
  sleepTimer: 'off',
  repeatMode: 'off',
  completed: false,
  error: null,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function speechErrorCode(event: Event): string {
  if ('error' in event && typeof event.error === 'string') return event.error;
  return 'unknown';
}

function timingIsValid(timing: CharacterTiming | null): timing is CharacterTiming {
  return (
    timing !== null &&
    timing.characters.length > 0 &&
    timing.characters.length === timing.startMs.length &&
    timing.characters.length === timing.endMs.length
  );
}

function activeCharacterIndex(timing: CharacterTiming, positionMs: number): number {
  if (!timingIsValid(timing)) return 0;
  let candidate = 0;
  for (let i = 0; i < timing.startMs.length; i++) {
    if (timing.startMs[i] <= positionMs) {
      candidate = i;
      if (positionMs < timing.endMs[i]) return i;
    } else {
      break;
    }
  }
  return candidate;
}

function voiceDisplayName(voice: TtsVoice | null): string {
  const name = voice?.name?.trim() ?? '';
  if (name) return name;
  const id = voice?.id?.trim() ?? '';
  return id || 'System default';
}

export class NarrationEngine {
  private hooks: NarrationEngineHooks;
  private settings: TtsSettings;
  private credentials: Record<TtsProviderId, boolean>;

  private documentId: string | null = null;
  private bookTitle: string | null = null;
  private segments: TtsSegment[] = [];
  private sentences: NarrationSentence[] = [];
  private segmentFirstSentence: number[] = [];
  private segmentLastSentence: number[] = [];
  private paragraphOrder = new Map<string, number>();
  private chapterOrder = new Map<string, number>();

  private catalogModels: Partial<Record<TtsProviderId, TtsModel[]>> = {};
  private catalogVoices: Partial<Record<TtsProviderId, TtsVoice[]>> = {};

  private status: NarrationStatus = 'idle';
  private started = false;
  private completed = false;
  private error: string | null = null;
  private currentSentenceIndex = 0;
  private currentSegmentIndex = 0;
  private currentLocalStart = 0;
  private activeRange: NarrationRange | null = null;
  private activeRanges: NarrationRange[] = [];
  private activeWordRange: NarrationRange | null = null;
  private durationMs: number | null = null;
  private positionMs = 0;
  private sleepTimer: SleepTimerMode = 'off';
  private repeatMode: NarrationRepeatMode = 'off';

  private generation = 0;
  private audio: HTMLAudioElement | null = null;
  private audioUrl: string | null = null;
  private currentTiming: CharacterTiming | null = null;
  private currentSpoken: PronouncedText | null = null;
  private currentEffectiveText = '';
  private currentEffectiveLocalStart = 0;
  private currentAudioSegment: TtsSegment | null = null;
  private cloudTicker: ReturnType<typeof setInterval> | null = null;
  private systemTicker: ReturnType<typeof setInterval> | null = null;
  private boundaryPauseTimer: ReturnType<typeof setTimeout> | null = null;
  private advanceTimer: ReturnType<typeof setTimeout> | null = null;
  private sleepTimeout: ReturnType<typeof setTimeout> | null = null;
  private systemWatchdog: ReturnType<typeof setTimeout> | null = null;
  private systemToken: SystemToken | null = null;
  private systemTokenId = 0;
  private preloaded = new Map<string, PreloadedAudio>();
  private loadingKeys = new Set<string>();
  private lastLocationKey = '';

  constructor(hooks: NarrationEngineHooks) {
    this.hooks = hooks;
    this.settings = normalizeTtsSettings(undefined);
    this.credentials = {
      system: speechSupported(),
      openrouter: false,
      elevenlabs: false,
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => this.stop());
    }
  }

  private providerId(): TtsProviderId {
    return this.settings.providerId;
  }

  private isSystem(): boolean {
    return this.settings.providerId === 'system';
  }

  private configured(): boolean {
    if (this.isSystem()) return speechSupported();
    return this.credentials[this.settings.providerId];
  }

  private statusMessage(): string {
    if (this.error) return this.error;
    if (this.isSystem()) {
      return speechSupported()
        ? voiceSourceLabel('system')
        : "Device voice isn't available in this browser. Choose OpenRouter or ElevenLabs in Settings → Speech.";
    }
    const provider = this.settings.providerId;
    return this.credentials[provider]
      ? voiceSourceLabel(provider)
      : `${ttsProviderLabel(provider)} isn't configured. Add an API key in Settings → Speech.`;
  }

  /* ---------- Configuration ---------- */

  setCredentialStatus(status: Record<TtsProviderId, boolean>): void {
    this.credentials = { ...this.credentials, ...status };
    this.emit();
  }

  setCatalog(
    providerId: TtsProviderId,
    models: TtsModel[],
    voices: TtsVoice[],
  ): void {
    this.catalogModels[providerId] = models;
    if (voices.length > 0) this.catalogVoices[providerId] = voices;
    if (!this.audio && (this.status === 'idle' || this.status === 'paused')) {
      this.emit();
    }
  }

  setSettings(settings: TtsSettings): void {
    const previous = this.settings;
    this.settings = normalizeTtsSettings(settings);
    if (this.audio) {
      this.audio.playbackRate = this.settings.speed;
    }
    if (
      this.isSystem() &&
      previous.providerId === 'system' &&
      previous.speed !== this.settings.speed &&
      this.status === 'playing'
    ) {
      void this.beginSentence(this.currentSentenceIndex);
      return;
    }
    this.emit();
  }

  load(input: NarrationLoadInput): void {
    this.cancelAll();
    this.documentId = input.documentId;
    this.bookTitle = input.bookTitle;
    this.settings = normalizeTtsSettings(input.settings);
    this.segments = buildTtsSegments(input.documentId, input.chapters, input.textFilter);
    this.rebuildTimeline();
    this.status = 'idle';
    this.started = false;
    this.completed = false;
    this.error = null;
    this.durationMs = null;
    this.positionMs = 0;
    const index = this.findSentenceForResume(
      input.resume?.chapterId ?? null,
      input.resume?.paragraphId ?? null,
      input.resume ?? null,
    );
    this.currentSentenceIndex = index;
    this.currentSegmentIndex =
      this.sentences[index]?.segmentIndex ?? 0;
    this.currentLocalStart = this.sentences[index]?.localStart ?? 0;
    this.setSentenceActive(this.currentSentenceIndex);
    this.emit();
  }

  private rebuildTimeline(): void {
    const sentences: NarrationSentence[] = [];
    this.segmentFirstSentence = [];
    this.segmentLastSentence = [];
    this.paragraphOrder = new Map();
    this.chapterOrder = new Map();
    let nextParagraph = 0;
    let nextChapter = 0;
    this.segments.forEach((segment, segmentIndex) => {
      if (!this.paragraphOrder.has(segment.paragraphId)) {
        this.paragraphOrder.set(segment.paragraphId, nextParagraph++);
      }
      if (!this.chapterOrder.has(segment.chapterId)) {
        this.chapterOrder.set(segment.chapterId, nextChapter++);
      }
      const first = sentences.length;
      const spans = sentenceSpans(segment.text);
      if (spans.length === 0) {
        const trimmed = segment.text.trim();
        if (trimmed.length > 0) {
          const ranges = originalRangesForFiltered(segment, 0, segment.text.length);
          sentences.push({
            index: sentences.length,
            segmentIndex,
            localStart: 0,
            localEnd: segment.text.length,
            paragraphId: segment.paragraphId,
            chapterId: segment.chapterId,
            chapterTitle: segment.chapterTitle,
            startOffset: ranges[0]?.start ?? segment.startOffset,
            endOffset: ranges[ranges.length - 1]?.end ?? segment.endOffset,
            text: trimmed,
          });
        }
      } else {
        for (const span of spans) {
          const text = segment.text.slice(span.start, span.end).trim();
          if (!text) continue;
          const ranges = originalRangesForFiltered(segment, span.start, span.end);
          const startOffset =
            ranges[0]?.start ??
            clamp(
              segment.startOffset + span.start,
              segment.startOffset,
              segment.endOffset,
            );
          const endOffset =
            ranges[ranges.length - 1]?.end ??
            clamp(
              segment.startOffset + span.end,
              startOffset,
              segment.endOffset,
            );
          sentences.push({
            index: sentences.length,
            segmentIndex,
            localStart: span.start,
            localEnd: span.end,
            paragraphId: segment.paragraphId,
            chapterId: segment.chapterId,
            chapterTitle: segment.chapterTitle,
            startOffset,
            endOffset,
            text,
          });
        }
      }
      this.segmentFirstSentence[segmentIndex] = first;
      this.segmentLastSentence[segmentIndex] = Math.max(first, sentences.length - 1);
      if (sentences.length === first && this.segmentLastSentence[segmentIndex] === first) {
        this.segmentLastSentence[segmentIndex] = -1;
      }
    });
    this.sentences = sentences;
  }

  private findSentenceForResume(
    chapterId: string | null,
    paragraphId: string | null,
    target: NarrationStartTarget | null = null,
  ): number {
    if (this.sentences.length === 0) return 0;
    if (chapterId) {
      if (paragraphId) {
        const matches: number[] = [];
        for (let index = 0; index < this.sentences.length; index += 1) {
          const sentence = this.sentences[index];
          if (
            sentence.chapterId === chapterId &&
            sentence.paragraphId === paragraphId
          ) {
            matches.push(index);
          }
        }
        if (matches.length > 0) {
          if (
            target?.characterOffset !== undefined &&
            Number.isFinite(target.characterOffset)
          ) {
            const offset = Math.max(0, target.characterOffset);
            let chosen = matches[0];
            for (const index of matches) {
              const sentence = this.sentences[index];
              if (sentence.startOffset > offset) break;
              chosen = index;
              if (offset < sentence.endOffset) break;
            }
            return chosen;
          }
          if (
            target?.sentenceIndex !== undefined &&
            Number.isFinite(target.sentenceIndex)
          ) {
            const ordinal = Math.max(0, Math.floor(target.sentenceIndex));
            return matches[Math.min(matches.length - 1, ordinal)];
          }
          return matches[0];
        }
      }
      const chapterFirst = this.sentences.findIndex((s) => s.chapterId === chapterId);
      if (chapterFirst >= 0) return chapterFirst;
    }
    return 0;
  }

  /* ---------- Catalogs / voices ---------- */

  private resolveModel(): TtsModel | null {
    if (this.isSystem()) {
      return {
        id: 'system',
        name: 'Device speech',
        supportedVoices: [],
        supportedFormats: [],
      };
    }
    const provider = this.settings.providerId;
    const models = this.catalogModels[provider] ?? [];
    const found = models.find((model) => model.id === this.settings.modelId);
    if (found) return found;
    if (!this.settings.modelId.trim()) return null;
    return {
      id: this.settings.modelId,
      name: this.settings.modelId,
      supportedVoices: [],
      supportedFormats: ['mp3'],
    };
  }

  private primaryVoice(): TtsVoice | null {
    if (this.isSystem()) {
      if (!this.settings.voiceId) return { id: '', name: 'System default' };
      return { id: this.settings.voiceId, name: this.settings.voiceId };
    }
    const provider = this.settings.providerId;
    const voices = this.catalogVoices[provider] ?? [];
    if (this.settings.voiceId) {
      return (
        voices.find((voice) => voice.id === this.settings.voiceId) ?? {
          id: this.settings.voiceId,
          name: this.settings.voiceId,
        }
      );
    }
    return voices[0] ?? null;
  }

  private secondaryVoice(): TtsVoice | null {
    const mode = this.settings.voiceCastMode;
    if (mode === 'off') return null;
    const secondaryId = this.settings.secondaryVoiceId.trim();
    const primaryId = this.primaryVoice()?.id?.trim() ?? '';
    if (!secondaryId || secondaryId === primaryId) return null;
    if (this.isSystem()) return { id: secondaryId, name: secondaryId };
    const voices = this.catalogVoices[this.settings.providerId] ?? [];
    return (
      voices.find((voice) => voice.id === secondaryId) ?? {
        id: secondaryId,
        name: secondaryId,
      }
    );
  }

  private voiceForSegment(segmentIndex: number): TtsVoice | null {
    const segment = this.segments[segmentIndex];
    const primary = this.primaryVoice();
    const secondary = this.secondaryVoice();
    if (!segment || !secondary || this.settings.voiceCastMode === 'off') {
      return primary;
    }
    const order =
      this.settings.voiceCastMode === 'paragraph'
        ? this.paragraphOrder.get(segment.paragraphId)
        : this.chapterOrder.get(segment.chapterId);
    if (order !== undefined && order % 2 === 1) return secondary;
    return primary;
  }

  private speakingVoiceLabel(segmentIndex: number): string | null {
    if (this.settings.voiceCastMode === 'off' || !this.secondaryVoice()) {
      return null;
    }
    const segment = this.segments[segmentIndex];
    if (!segment) return null;
    const secondary = this.secondaryVoice();
    const order =
      this.settings.voiceCastMode === 'paragraph'
        ? this.paragraphOrder.get(segment.paragraphId)
        : this.chapterOrder.get(segment.chapterId);
    const isSecondary = Boolean(
      secondary && order !== undefined && order % 2 === 1,
    );
    const voice = isSecondary ? secondary : this.primaryVoice();
    return `${isSecondary ? 'Second voice' : 'Primary voice'} · ${voiceDisplayName(voice)}`;
  }

  /* ---------- State ---------- */

  state(): NarrationState {
    const sentence = this.sentences[this.currentSentenceIndex] ?? null;
    const segment =
      this.segments[currentSegmentIndexFrom(this.segments, sentence, this.currentSegmentIndex)] ??
      null;
    const providerId = this.documentId ? this.settings.providerId : null;
    const model = this.documentId ? this.resolveModel() : null;
    const voice =
      this.documentId && sentence
        ? this.voiceForSegment(sentence.segmentIndex)
        : this.documentId
          ? this.primaryVoice()
          : null;
    const playing = this.status === 'playing' || this.status === 'buffering';
    const voiceModelLabel =
      [model?.name?.trim(), voice ? voiceDisplayName(voice) : '']
        .filter(Boolean)
        .join(' · ') ||
      (providerId ? ttsProviderLabel(providerId) : 'Narration');
    const { totalMs, elapsedMs } = this.estimateTimes();
    return {
      ...EMPTY_STATE,
      supported: this.isSystem() ? speechSupported() : true,
      configured: this.configured(),
      statusMessage: this.statusMessage(),
      documentId: this.documentId,
      bookTitle: this.bookTitle,
      chapterId: sentence?.chapterId ?? null,
      chapterTitle: sentence?.chapterTitle ?? null,
      paragraphId: sentence?.paragraphId ?? null,
      unitIndex: this.currentSentenceIndex,
      unitCount: this.sentences.length,
      playing,
      started: this.started || (this.documentId !== null && this.status !== 'idle'),
      rate: this.settings.speed,
      activeText: sentence?.text ?? segment?.text ?? '',
      activeChapterTitle: sentence?.chapterTitle ?? '',
      status: this.status,
      providerId,
      modelId: model?.id ?? null,
      modelName: model?.name ?? null,
      voiceId: voice?.id ?? null,
      voiceName: voice ? voiceDisplayName(voice) : null,
      voiceModelLabel,
      speakingVoiceLabel: sentence
        ? this.speakingVoiceLabel(sentence.segmentIndex)
        : null,
      segmentIndex: this.currentSegmentIndex,
      segmentCount: this.segments.length,
      sentenceIndex: this.currentSentenceIndex,
      sentenceCount: this.sentences.length,
      sentenceText: sentence?.text ?? '',
      activeRange: this.activeRange,
      activeRanges: this.activeRanges,
      activeWordRange: this.activeWordRange,
      durationMs: this.durationMs,
      positionMs: this.positionMs,
      estimatedTotalMs: totalMs,
      estimatedElapsedMs: elapsedMs,
      sleepTimer: this.sleepTimer,
      repeatMode: this.repeatMode,
      completed: this.completed,
      error: this.error,
    };
  }

  private estimateTimes(): { totalMs: number; elapsedMs: number } {
    if (this.sentences.length === 0) return { totalMs: 0, elapsedMs: 0 };
    const speed = this.settings.speed || 1;
    const allChars = this.sentences.reduce((sum, s) => sum + s.text.trim().length, 0);
    let totalMs = estimateCharsMs(allChars, speed);
    const sentence = this.sentences[this.currentSentenceIndex];
    let elapsedMs = 0;
    if (this.durationMs && this.durationMs > 0 && this.currentAudioSegment) {
      let beforeChars = 0;
      let afterChars = 0;
      this.segments.forEach((segment, index) => {
        const chars = segment.text.trim().length;
        if (index < this.currentSegmentIndex) beforeChars += chars;
        else if (index > this.currentSegmentIndex) afterChars += chars;
      });
      const beforeMs = estimateCharsMs(beforeChars, speed);
      totalMs = beforeMs + this.durationMs + estimateCharsMs(afterChars, speed);
      elapsedMs = beforeMs + clamp(this.positionMs, 0, this.durationMs);
    } else if (sentence) {
      const beforeChars = this.sentences
        .slice(0, this.currentSentenceIndex)
        .reduce((sum, s) => sum + s.text.trim().length, 0);
      const sentenceMs = Math.max(1, estimateNarrationMs(sentence.text, speed));
      const fraction = clamp(this.positionMs / sentenceMs, 0, 1);
      elapsedMs = estimateCharsMs(
        beforeChars + Math.round(sentence.text.trim().length * fraction),
        speed,
      );
    }
    return {
      totalMs: Math.max(0, totalMs),
      elapsedMs: clamp(elapsedMs, 0, Math.max(0, totalMs)),
    };
  }

  currentLocation(): NarrationLocation | null {
    const sentence = this.sentences[this.currentSentenceIndex];
    if (!sentence || !this.documentId) return null;
    return {
      documentId: this.documentId,
      chapterId: sentence.chapterId,
      chapterTitle: sentence.chapterTitle,
      paragraphId: sentence.paragraphId,
      index: this.currentSentenceIndex,
      count: this.sentences.length,
    };
  }

  private emit(): void {
    const state = this.state();
    this.hooks.onChange(state);
    const location = this.currentLocation();
    if (
      location &&
      this.started &&
      (this.status === 'playing' || this.status === 'paused') &&
      location.chapterId &&
      location.paragraphId
    ) {
      const key = `${location.documentId}:${location.paragraphId}:${location.index}`;
      if (key !== this.lastLocationKey) {
        this.lastLocationKey = key;
        this.hooks.onLocation?.(location);
      }
    }
  }

  private setSentenceActive(index: number): void {
    const sentence = this.sentences[index];
    if (!sentence) {
      this.activeRanges = [];
      this.activeRange = null;
      this.activeWordRange = null;
      return;
    }
    this.activeRanges = [
      {
        paragraphId: sentence.paragraphId,
        start: sentence.startOffset,
        end: Math.max(sentence.startOffset + 1, sentence.endOffset),
      },
    ];
    this.activeRange = this.activeRanges[0];
    this.activeWordRange = null;
  }

  private rangesForSegmentLocal(
    segment: TtsSegment,
    localStart: number,
    localEnd: number,
  ): NarrationRange[] {
    const ranges = originalRangesForFiltered(segment, localStart, localEnd);
    return ranges.map((range) => ({
      paragraphId: segment.paragraphId,
      start: range.start,
      end: range.end,
    }));
  }

  private sentenceIndexForSegmentLocal(
    segmentIndex: number,
    canonicalLocal: number,
  ): number {
    const first = this.segmentFirstSentence[segmentIndex] ?? 0;
    const last = this.segmentLastSentence[segmentIndex] ?? first;
    if (last < 0) return this.currentSentenceIndex;
    for (let i = first; i <= last; i++) {
      const sentence = this.sentences[i];
      if (sentence && canonicalLocal < sentence.localEnd) return i;
    }
    return last;
  }

  /* ---------- Timers and cancellation ---------- */

  private clearTimers(): void {
    if (this.cloudTicker !== null) {
      clearInterval(this.cloudTicker);
      this.cloudTicker = null;
    }
    if (this.systemTicker !== null) {
      clearInterval(this.systemTicker);
      this.systemTicker = null;
    }
    if (this.boundaryPauseTimer !== null) {
      clearTimeout(this.boundaryPauseTimer);
      this.boundaryPauseTimer = null;
    }
    if (this.advanceTimer !== null) {
      clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
    if (this.systemWatchdog !== null) {
      clearTimeout(this.systemWatchdog);
      this.systemWatchdog = null;
    }
  }

  private clearSleep(): void {
    if (this.sleepTimeout !== null) {
      clearTimeout(this.sleepTimeout);
      this.sleepTimeout = null;
    }
  }

  private revokeUrl(url: string | null): void {
    if (!url) return;
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore.
    }
  }

  private stopAudio(): void {
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.onended = null;
        this.audio.ontimeupdate = null;
        this.audio.onloadedmetadata = null;
        this.audio.onerror = null;
        this.audio.currentTime = 0;
      } catch {
        // Ignore.
      }
      this.audio = null;
    }
    this.revokeUrl(this.audioUrl);
    this.audioUrl = null;
  }

  private clearPreloaded(): void {
    for (const entry of this.preloaded.values()) {
      try {
        entry.audio.pause();
      } catch {
        // Ignore.
      }
      this.revokeUrl(entry.url);
    }
    this.preloaded.clear();
    this.loadingKeys.clear();
  }

  private cancelSystemSpeech(): void {
    const active = this.systemToken?.nativeCancel;
    this.systemToken = null;
    this.systemTokenId++;
    if (active) {
      try {
        active();
      } catch {
        // Ignore.
      }
    }
    if (this.webSpeechAvailable()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore.
      }
    }
  }

  private cancelAll(): void {
    this.generation++;
    this.clearTimers();
    this.stopAudio();
    this.clearPreloaded();
    this.cancelSystemSpeech();
    this.currentTiming = null;
    this.currentSpoken = null;
    this.currentAudioSegment = null;
    this.currentEffectiveText = '';
    this.currentEffectiveLocalStart = 0;
  }

  /* ---------- Audio helpers ---------- */

  private createAudioElement(clip: PreparedClip): {
    audio: HTMLAudioElement;
    url: string | null;
  } {
    let url: string | null = null;
    let src: string;
    if (
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function' &&
      typeof Blob !== 'undefined'
    ) {
      url = URL.createObjectURL(
        new Blob([clip.audioBytes], { type: clip.mimeType || 'audio/mpeg' }),
      );
      src = url;
    } else {
      const bytes = new Uint8Array(clip.audioBytes);
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const base64 =
        typeof btoa === 'function'
          ? btoa(binary)
          : Buffer.from(bytes).toString('base64');
      src = `data:${clip.mimeType || 'audio/mpeg'};base64,${base64}`;
    }
    const audio = this.hooks.audioFactory
      ? this.hooks.audioFactory(src)
      : new Audio(src);
    audio.preload = 'auto';
    return { audio, url };
  }

  private async apiKeyFor(provider: TtsProviderId): Promise<string | null> {
    if (this.hooks.apiKeyProvider) return this.hooks.apiKeyProvider(provider);
    const key = await getApiKey(provider);
    return key?.trim() || null;
  }

  private async ensureAudioElementLoaded(
    audio: HTMLAudioElement,
  ): Promise<number | null> {
    const duration = audio.duration;
    if (Number.isFinite(duration) && duration > 0) {
      return Math.round(duration * 1000);
    }
    if (typeof audio.readyState === 'number' && audio.readyState >= 1) {
      return Number.isFinite(audio.duration) && audio.duration > 0
        ? Math.round(audio.duration * 1000)
        : null;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    const timer = setTimeout(resolve, 4000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    audio.addEventListener('loadedmetadata', done, { once: true });
    audio.addEventListener('canplay', done, { once: true });
    audio.addEventListener('error', done, { once: true });
    try {
      audio.load?.();
    } catch {
      done();
    }
    await promise;
    return Number.isFinite(audio.duration) && audio.duration > 0
      ? Math.round(audio.duration * 1000)
      : null;
  }

  private async prepareClip(
    segmentIndex: number,
    localStart: number,
  ): Promise<PreparedClip> {
    const segment = this.segments[segmentIndex];
    if (!segment) throw new TtsProviderError('Narration is not configured.');
    const start = clamp(localStart, 0, segment.text.length);
    const effectiveText = segment.text.slice(start);
    if (effectiveText.trim().length === 0) {
      throw new TtsProviderError('No narratable text was found for this passage.');
    }
    const spoken = pronounceText(effectiveText, this.settings.pronunciations);
    const voice = this.voiceForSegment(segmentIndex);
    const providerId = this.providerId();
    if (providerId === 'system') {
      throw new TtsProviderError('Device narration is synthesized by the browser.');
    }
    const model = this.resolveModel();
    if (!model) throw new TtsProviderError('Select a narration model first.');
    const pitch = effectivePitchFor(providerId, this.settings.pitch);
    const cacheKey = await ttsCacheKey({
      providerId,
      modelId: model.id,
      voiceId: voice?.id ?? '',
      speed: this.settings.speed,
      pitch,
      text: spoken.text,
    });
    const cached = await lookupNarration(cacheKey);
    if (cached) {
      return {
        segmentIndex,
        localStart: start,
        segment,
        effectiveText,
        spoken,
        timing: cached.timing,
        audioBytes: cached.audioBytes,
        voice,
        cacheKey,
        mimeType: 'audio/mpeg',
      };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new TtsProviderError(
        'You are offline and this passage is not downloaded. Connect to download it, or use device speech.',
      );
    }
    const apiKey = await this.apiKeyFor(providerId);
    if (!apiKey) {
      throw new TtsProviderError(
        `Add your ${ttsProviderLabel(providerId)} API key in Settings → Speech to start listening.`,
      );
    }
    const { audio } = await synthesizeAndStore({
      documentId: this.documentId ?? '',
      providerId,
      apiKey,
      model,
      voice,
      segment,
      cacheKey,
      spokenText: spoken.text,
      speed: this.settings.speed,
      pitch,
      fetchImpl: this.hooks.fetchImpl,
    });
    return {
      segmentIndex,
      localStart: start,
      segment,
      effectiveText,
      spoken,
      timing: audio.timing,
      audioBytes: audio.audioBytes,
      voice,
      cacheKey,
      mimeType: 'audio/mpeg',
    };
  }

  private preloadKey(segmentIndex: number, localStart: number): string {
    return `${segmentIndex}:${localStart}`;
  }

  private prefetchSegment(segmentIndex: number): void {
    if (segmentIndex < 0 || segmentIndex >= this.segments.length) return;
    if (this.isSystem()) return;
    const key = this.preloadKey(segmentIndex, 0);
    if (this.preloaded.has(key) || this.loadingKeys.has(key)) return;
    this.loadingKeys.add(key);
    const generation = this.generation;
    void this.prepareClip(segmentIndex, 0)
      .then((clip) => {
        this.loadingKeys.delete(key);
        if (generation !== this.generation) return;
        const { audio, url } = this.createAudioElement(clip);
        audio.load?.();
        this.preloaded.set(key, { clip, audio, url });
      })
      .catch(() => {
        this.loadingKeys.delete(key);
      });
  }

  private prefetchFollowing(segmentIndex: number): void {
    this.prefetchSegment(segmentIndex + 1);
    this.prefetchSegment(segmentIndex + 2);
  }

  /* ---------- Playback control ---------- */

  play(): void {
    if (!this.documentId || this.segments.length === 0) return;
    if (this.status === 'playing' || this.status === 'buffering') return;
    if (this.status === 'paused') {
      if (!this.isSystem() && this.audio) {
        try {
          const result = this.audio.play();
          if (result && typeof result.catch === 'function') {
            result.catch(() => this.fail('Could not start audio playback.'));
          }
          this.status = 'playing';
          this.startCloudTicker(this.generation);
          this.emit();
          return;
        } catch {
          this.fail('Could not start audio playback.');
          return;
        }
      }
      void this.beginSentence(this.currentSentenceIndex);
      return;
    }
    if (this.completed) {
      this.currentSentenceIndex = 0;
      this.completed = false;
    }
    void this.beginSentence(this.currentSentenceIndex);
  }

  pause(): void {
    if (!this.documentId) return;
    if (this.boundaryPauseTimer !== null) {
      clearTimeout(this.boundaryPauseTimer);
      this.boundaryPauseTimer = null;
      if (!this.isSystem() && this.audio) {
        try {
          this.audio.play().catch(() => undefined);
        } catch {
          // Ignore.
        }
      }
    }
    if (this.status === 'playing' || this.status === 'buffering') {
      if (this.isSystem()) {
        this.cancelAll();
        this.status = 'paused';
        this.emit();
        return;
      }
      if (this.audio) {
        try {
          this.audio.pause();
        } catch {
          // Ignore.
        }
      }
      this.clearTimers();
      this.status = 'paused';
      this.emit();
    }
  }

  toggle(): void {
    if (this.status === 'playing' || this.status === 'buffering') this.pause();
    else this.play();
  }

  stop(): void {
    this.cancelAll();
    this.clearSleep();
    this.documentId = null;
    this.bookTitle = null;
    this.segments = [];
    this.sentences = [];
    this.status = 'idle';
    this.started = false;
    this.completed = false;
    this.error = null;
    this.durationMs = null;
    this.positionMs = 0;
    this.activeRange = null;
    this.activeRanges = [];
    this.activeWordRange = null;
    this.sleepTimer = 'off';
    this.repeatMode = 'off';
    this.emit();
  }

  retry(): void {
    if (!this.documentId) return;
    void this.beginSentence(this.currentSentenceIndex);
  }

  switchToSystemVoice(): void {
    this.settings = normalizeTtsSettings({
      ...this.settings,
      providerId: 'system',
      modelId: '',
      voiceId: '',
    });
    if (!this.documentId || this.segments.length === 0) {
      this.emit();
      return;
    }
    void this.beginSentence(this.currentSentenceIndex);
  }

  setSleepTimer(mode: SleepTimerMode): void {
    this.clearSleep();
    this.sleepTimer = mode;
    const duration = SLEEP_DURATIONS_MS[mode];
    if (duration !== null && duration > 0) {
      const bound = mode;
      this.sleepTimeout = setTimeout(() => {
        this.sleepTimeout = null;
        if (this.sleepTimer !== bound) return;
        this.sleepTimer = 'off';
        if (this.status === 'playing' || this.status === 'buffering') {
          this.pause();
        }
        this.emit();
      }, duration);
    }
    this.emit();
  }

  setRepeatMode(mode: NarrationRepeatMode): void {
    this.repeatMode = mode;
    this.emit();
  }

  setSpeed(rate: number): number {
    const next = snapSpeed(this.providerId(), rate);
    this.settings = { ...this.settings, speed: next };
    if (this.audio) {
      this.audio.playbackRate = next;
    }
    if (this.isSystem() && this.status === 'playing') {
      void this.beginSentence(this.currentSentenceIndex);
    } else {
      this.emit();
    }
    return next;
  }

  nextSentence(): void {
    if (this.currentSentenceIndex + 1 >= this.sentences.length) return;
    this.jumpToSentence(this.currentSentenceIndex + 1);
  }

  previousSentence(): void {
    if (this.currentSentenceIndex <= 0) return;
    this.jumpToSentence(this.currentSentenceIndex - 1);
  }

  next(): void {
    if (this.currentSegmentIndex + 1 < this.segments.length) {
      const first = this.segmentFirstSentence[this.currentSegmentIndex + 1] ?? 0;
      this.jumpToSentence(first);
    } else {
      this.nextSentence();
    }
  }

  previous(): void {
    if (this.currentSegmentIndex > 0) {
      const first = this.segmentFirstSentence[this.currentSegmentIndex - 1] ?? 0;
      this.jumpToSentence(first);
    } else {
      this.previousSentence();
    }
  }

  jumpToSentence(target: number): void {
    if (!this.documentId || this.sentences.length === 0) return;
    const index = clamp(target, 0, this.sentences.length - 1);
    if (this.status === 'idle') {
      this.currentSentenceIndex = index;
      const sentence = this.sentences[index];
      this.currentSegmentIndex = sentence.segmentIndex;
      this.currentLocalStart = sentence.localStart;
      this.setSentenceActive(index);
      this.positionMs = 0;
      this.emit();
      return;
    }
    if (
      !this.isSystem() &&
      this.audio &&
      this.currentAudioSegment &&
      this.isSegmentIndex(index)
    ) {
      this.currentSentenceIndex = index;
      this.currentSegmentIndex = this.sentences[index].segmentIndex;
      this.currentLocalStart = this.currentEffectiveLocalStart;
      const ms = this.msForCanonicalLocal(this.sentences[index].localStart);
      try {
        this.audio.currentTime = ms / 1000;
      } catch {
        // Ignore.
      }
      this.positionMs = ms;
      this.setSentenceActive(index);
      this.updateCloudHighlight(ms);
      this.emit();
      return;
    }
    if (this.status === 'paused') {
      this.parkAtSentence(index);
      return;
    }
    void this.beginSentence(index);
  }

  private isSegmentIndex(sentenceIndex: number): boolean {
    const sentence = this.sentences[sentenceIndex];
    const segment = this.currentAudioSegment;
    return Boolean(sentence && segment && this.segments[sentence.segmentIndex] === segment);
  }

  seekTo(positionMs: number): void {
    if (!this.documentId || this.status === 'idle') return;
    const target = Math.max(0, positionMs);
    if (!this.isSystem() && this.audio && this.durationMs && this.durationMs > 0) {
      const clamped = clamp(target, 0, this.durationMs);
      try {
        this.audio.currentTime = clamped / 1000;
      } catch {
        // Ignore.
      }
      this.positionMs = clamped;
      const index = this.cloudSentenceAt(clamped, this.durationMs);
      this.currentSentenceIndex = index;
      this.setSentenceActive(index);
      this.updateCloudHighlight(clamped);
      this.emit();
      return;
    }
    const sentence = this.sentences[this.currentSentenceIndex];
    const segment = this.segments[this.currentSegmentIndex];
    if (!sentence || !segment) return;
    const effective = segment.text.slice(this.currentLocalStart);
    if (effective.length === 0) return;
    const duration =
      this.durationMs && this.durationMs > 0
        ? this.durationMs
        : estimateNarrationMs(effective, this.settings.speed);
    const fraction = clamp(target / Math.max(1, duration), 0, 1);
    const local =
      this.currentLocalStart +
      Math.min(effective.length - 1, Math.floor(fraction * effective.length));
    const index = this.sentenceIndexForSegmentLocal(this.currentSegmentIndex, local);
    if (this.status === 'playing' || this.status === 'buffering') {
      this.jumpToSentence(index);
    } else {
      this.parkAtSentence(index);
    }
  }

  /* ---------- Cloud playback ---------- */

  private async beginSentence(sentenceIndex: number): Promise<void> {
    if (this.sentences.length === 0) return;
    const index = clamp(sentenceIndex, 0, this.sentences.length - 1);
    const sentence = this.sentences[index];
    this.cancelAll();
    const generation = this.generation;
    this.currentSentenceIndex = index;
    this.currentSegmentIndex = sentence.segmentIndex;
    this.currentLocalStart = sentence.localStart;
    this.started = true;
    this.completed = false;
    this.error = null;
    this.durationMs = null;
    this.positionMs = 0;
    this.setSentenceActive(index);
    if (this.isSystem()) {
      this.speakSystemSentence(index, generation);
      return;
    }
    this.status = 'buffering';
    this.emit();
    await this.playCloudSegment(sentence.segmentIndex, sentence.localStart, generation);
  }

  private async playCloudSegment(
    segmentIndex: number,
    localStart: number,
    generation: number,
  ): Promise<void> {
    try {
      if (!this.configured()) {
        const provider = this.providerId();
        if (provider === 'system') {
          this.fail(
            'Device speech is not available on this device. Check the speech engine and voice data, or choose another voice in Settings → Speech.',
            generation,
          );
          return;
        }
      }
      const key = this.preloadKey(segmentIndex, localStart);
      let preloaded = this.preloaded.get(key);
      let clip: PreparedClip;
      if (preloaded) {
        clip = preloaded.clip;
      } else {
        clip = await this.prepareClip(segmentIndex, localStart);
      }
      if (generation !== this.generation) return;
      let audio: HTMLAudioElement;
      let url: string | null = null;
      if (preloaded) {
        audio = preloaded.audio;
        url = preloaded.url;
        this.preloaded.delete(key);
        preloaded = undefined;
      } else {
        const created = this.createAudioElement(clip);
        audio = created.audio;
        url = created.url;
      }
      this.audio = audio;
      this.audioUrl = url;
      this.currentTiming = timingIsValid(clip.timing) ? clip.timing : null;
      this.currentSpoken = clip.spoken;
      this.currentEffectiveText = clip.effectiveText;
      this.currentEffectiveLocalStart = clip.localStart;
      this.currentAudioSegment = clip.segment;
      this.currentSegmentIndex = segmentIndex;
      this.currentLocalStart = localStart;
      const duration = await this.ensureAudioElementLoaded(audio);
      if (generation !== this.generation) return;
      this.durationMs = duration;
      audio.playbackRate = this.settings.speed;
      this.bindCloudAudio(audio, generation);
      this.status = 'playing';
      this.positionMs = 0;
      this.setSentenceActive(this.currentSentenceIndex);
      this.emit();
      this.startCloudTicker(generation);
      try {
        const result = audio.play();
        if (result && typeof result.catch === 'function') {
          result.catch(() => {
            if (generation === this.generation) this.fail('Could not start audio playback.', generation);
          });
        }
      } catch {
        this.fail('Could not start audio playback.', generation);
        return;
      }
      this.prefetchFollowing(segmentIndex);
    } catch (error) {
      if (generation !== this.generation) return;
      this.fail(this.errorMessageFor(error), generation);
    }
  }

  private bindCloudAudio(audio: HTMLAudioElement, generation: number): void {
    audio.onended = () => {
      if (generation === this.generation) this.handleCloudEnded(generation);
    };
    audio.onerror = () => {
      if (generation === this.generation) this.fail('Could not play audio on this device.', generation);
    };
    audio.ontimeupdate = () => {
      if (generation === this.generation) this.tickCloud(generation);
    };
  }

  private startCloudTicker(generation: number): void {
    if (this.cloudTicker !== null) clearInterval(this.cloudTicker);
    this.cloudTicker = setInterval(() => {
      if (generation !== this.generation) return;
      this.tickCloud(generation);
    }, 150);
  }

  private resolveAudioDurationMs(audio: HTMLAudioElement): number | null {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      return Math.round(audio.duration * 1000);
    }
    return this.durationMs;
  }

  private tickCloud(generation: number): void {
    if (generation !== this.generation || !this.audio || this.status !== 'playing') return;
    const audio = this.audio;
    const duration = this.resolveAudioDurationMs(audio);
    if (duration && duration > 0) this.durationMs = duration;
    const ms = Math.max(0, Math.round(audio.currentTime * 1000));
    this.positionMs = ms;
    const nextIndex = this.cloudSentenceAt(ms, duration ?? 0);
    if (nextIndex > this.currentSentenceIndex) {
      const handled = this.handleSentenceCrossing(nextIndex);
      if (handled) return;
    } else if (nextIndex !== this.currentSentenceIndex) {
      this.currentSentenceIndex = nextIndex;
      this.setSentenceActive(nextIndex);
    }
    this.updateCloudHighlight(ms);
    this.emit();
  }

  /** Returns true when repeat/sleep rewrote playback or parked the reader. */
  private handleSentenceCrossing(nextIndex: number): boolean {
    const oldIndex = this.currentSentenceIndex;
    const oldSentence = this.sentences[oldIndex];
    const nextSentence = this.sentences[nextIndex];
    if (!oldSentence || !nextSentence) return false;
    if (this.repeatMode === 'sentence') {
      this.seekToSentence(oldIndex);
      return true;
    }
    if (
      this.repeatMode === 'paragraph' &&
      nextSentence.paragraphId !== oldSentence.paragraphId
    ) {
      this.seekToSentence(this.firstSentenceOfParagraph(oldIndex));
      return true;
    }
    if (
      this.repeatMode === 'chapter' &&
      nextSentence.chapterId !== oldSentence.chapterId
    ) {
      this.seekToSentence(this.firstSentenceOfChapter(oldIndex));
      return true;
    }
    if (this.sleepTimer === 'endOfSentence') {
      this.disarmSleep();
      this.parkAtSentence(nextIndex);
      return true;
    }
    if (
      this.sleepTimer === 'endOfChapter' &&
      nextSentence.chapterId !== oldSentence.chapterId
    ) {
      this.disarmSleep();
      this.parkAtSentence(nextIndex);
      return true;
    }
    this.currentSentenceIndex = nextIndex;
    this.setSentenceActive(nextIndex);
    const pause = PAUSE_MODES[this.settings.pauseMode].durationMs;
    if (pause > 0 && this.audio && this.boundaryPauseTimer === null) {
      this.audio.pause();
      const generation = this.generation;
      this.boundaryPauseTimer = setTimeout(() => {
        this.boundaryPauseTimer = null;
        if (generation !== this.generation) return;
        if (this.status === 'playing' && this.audio) {
          try {
            this.audio.play().catch(() => undefined);
          } catch {
            // Ignore.
          }
        }
      }, pause);
    }
    return false;
  }

  private cloudSentenceAt(ms: number, duration: number): number {
    const segment = this.currentAudioSegment;
    if (!segment) return this.currentSentenceIndex;
    const timing = this.currentTiming;
    const spoken = this.currentSpoken;
    if (timing && spoken) {
      const charIndex = activeCharacterIndex(timing, ms);
      const originalLocal = originalStartForSpoken(spoken, charIndex);
      const canonical =
        this.currentEffectiveLocalStart +
        clamp(originalLocal, 0, Math.max(0, this.currentEffectiveText.length - 1));
      return this.sentenceIndexForSegmentLocal(this.currentSegmentIndex, canonical);
    }
    if (this.currentEffectiveText.length === 0 || duration <= 0) {
      return this.currentSentenceIndex;
    }
    const fraction = clamp(ms / duration, 0, 1);
    const canonical =
      this.currentEffectiveLocalStart +
      Math.min(
        Math.max(0, this.currentEffectiveText.length - 1),
        Math.floor(fraction * this.currentEffectiveText.length),
      );
    return this.sentenceIndexForSegmentLocal(this.currentSegmentIndex, canonical);
  }

  private updateCloudHighlight(ms: number): void {
    const segment = this.currentAudioSegment;
    const timing = this.currentTiming;
    const spoken = this.currentSpoken;
    if (!segment) return;
    if (timing && spoken && this.currentEffectiveText.length > 0) {
      const charIndex = activeCharacterIndex(timing, ms);
      let local = clamp(
        originalStartForSpoken(spoken, charIndex),
        0,
        this.currentEffectiveText.length - 1,
      );
      if (!this.currentEffectiveText[local]?.trim()) {
        let forward = local;
        while (
          forward < this.currentEffectiveText.length &&
          !this.currentEffectiveText[forward]?.trim()
        ) {
          forward++;
        }
        if (forward < this.currentEffectiveText.length) {
          local = forward;
        } else {
          let back = local;
          while (back > 0 && !this.currentEffectiveText[back]?.trim()) back--;
          local = back;
        }
      }
      const bounds = sentenceBoundsAt(this.currentEffectiveText, local);
      const canonicalStart = this.currentEffectiveLocalStart + bounds.start;
      const canonicalEnd = this.currentEffectiveLocalStart + bounds.end;
      const ranges = this.rangesForSegmentLocal(segment, canonicalStart, canonicalEnd);
      if (ranges.length > 0) {
        this.activeRanges = ranges;
        this.activeRange = ranges[0];
      }
      const word = wordBoundsAt(this.currentEffectiveText, local);
      if (word) {
        const wordRanges = this.rangesForSegmentLocal(
          segment,
          this.currentEffectiveLocalStart + word.start,
          this.currentEffectiveLocalStart + word.end,
        );
        this.activeWordRange = wordRanges[0] ?? null;
      } else {
        this.activeWordRange = null;
      }
      return;
    }
    this.activeWordRange = null;
    const sentence = this.sentences[this.currentSentenceIndex];
    if (sentence) {
      this.activeRanges = [
        {
          paragraphId: sentence.paragraphId,
          start: sentence.startOffset,
          end: Math.max(sentence.startOffset + 1, sentence.endOffset),
        },
      ];
      this.activeRange = this.activeRanges[0];
    }
  }

  private msForCanonicalLocal(canonicalLocal: number): number {
    const timing = this.currentTiming;
    const spoken = this.currentSpoken;
    if (timing && spoken && this.currentEffectiveText.length > 0) {
      const effectiveLocal = canonicalLocal - this.currentEffectiveLocalStart;
      const spokenIndex = spokenIndexForOriginalLocal(spoken, effectiveLocal);
      const index = clamp(spokenIndex, 0, timing.characters.length - 1);
      return timing.startMs[index] ?? 0;
    }
    if (this.durationMs && this.durationMs > 0 && this.currentEffectiveText.length > 0) {
      const fraction = clamp(
        (canonicalLocal - this.currentEffectiveLocalStart) /
          this.currentEffectiveText.length,
        0,
        1,
      );
      return Math.round(fraction * this.durationMs);
    }
    return 0;
  }

  private seekToSentence(index: number): void {
    const sentence = this.sentences[index];
    if (!sentence) return;
    if (
      this.audio &&
      this.currentAudioSegment &&
      this.segments[sentence.segmentIndex] === this.currentAudioSegment
    ) {
      const ms = this.msForCanonicalLocal(sentence.localStart);
      try {
        this.audio.currentTime = ms / 1000;
      } catch {
        // Ignore.
      }
      this.currentSentenceIndex = index;
      this.currentLocalStart = this.currentEffectiveLocalStart;
      this.positionMs = ms;
      this.setSentenceActive(index);
      this.updateCloudHighlight(ms);
      this.emit();
      return;
    }
    if (this.status === 'paused') this.parkAtSentence(index);
    else void this.beginSentence(index);
  }

  private firstSentenceOfParagraph(index: number): number {
    const target = this.sentences[index];
    if (!target) return index;
    let i = index;
    while (i > 0 && this.sentences[i - 1]?.paragraphId === target.paragraphId) i--;
    return i;
  }

  private firstSentenceOfChapter(index: number): number {
    const target = this.sentences[index];
    if (!target) return index;
    let i = index;
    while (i > 0 && this.sentences[i - 1]?.chapterId === target.chapterId) i--;
    return i;
  }

  private handleCloudEnded(generation: number): void {
    if (generation !== this.generation || this.status !== 'playing') return;
    this.clearTimers();
    const first = this.segmentFirstSentence[this.currentSegmentIndex] ?? 0;
    const lastRaw = this.segmentLastSentence[this.currentSegmentIndex] ?? first;
    if (lastRaw >= 0 && lastRaw >= this.currentSentenceIndex) {
      this.currentSentenceIndex = lastRaw;
      this.setSentenceActive(lastRaw);
    }
    const currentIndex = this.currentSentenceIndex;
    const current = this.sentences[currentIndex];
    const nextIndex = currentIndex + 1 < this.sentences.length ? currentIndex + 1 : null;
    const next = nextIndex !== null ? this.sentences[nextIndex] : null;
    if (this.repeatMode === 'sentence') {
      this.seekToSentence(currentIndex);
      return;
    }
    if (this.repeatMode === 'paragraph' && current) {
      if (nextIndex !== null && next && next.paragraphId === current.paragraphId) {
        this.advanceAfterBoundary(nextIndex, generation);
      } else {
        const target = this.firstSentenceOfParagraph(currentIndex);
        if (
          this.audio &&
          this.currentAudioSegment &&
          this.segments[this.sentences[target].segmentIndex] === this.currentAudioSegment
        ) {
          this.seekToSentence(target);
        } else {
          this.emit();
          void this.beginSentence(target);
        }
      }
      return;
    }
    if (this.repeatMode === 'chapter' && current) {
      if (nextIndex !== null && next && next.chapterId === current.chapterId) {
        this.advanceAfterBoundary(nextIndex, generation);
      } else {
        void this.beginSentence(this.firstSentenceOfChapter(currentIndex));
      }
      return;
    }
    if (this.sleepTimer === 'endOfSentence') {
      this.disarmSleep();
      if (nextIndex !== null) this.parkAtSentence(nextIndex);
      else this.finishBook();
      return;
    }
    if (
      this.sleepTimer === 'endOfChapter' &&
      nextIndex !== null &&
      current &&
      next &&
      next.chapterId !== current.chapterId
    ) {
      this.disarmSleep();
      this.parkAtSentence(nextIndex);
      return;
    }
    if (nextIndex !== null) {
      this.advanceAfterBoundary(nextIndex, generation);
    } else {
      this.finishBook();
    }
  }

  private advanceAfterBoundary(nextIndex: number, generation: number): void {
    if (!this.sentences[nextIndex]) {
      this.finishBook();
      return;
    }
    const sentence = this.sentences[nextIndex];
    this.currentSentenceIndex = nextIndex;
    this.currentSegmentIndex = sentence.segmentIndex;
    this.currentLocalStart = sentence.localStart;
    this.setSentenceActive(nextIndex);
    this.positionMs = 0;
    this.durationMs = null;
    this.stopAudio();
    const pause = PAUSE_MODES[this.settings.pauseMode].durationMs;
    if (pause > 0) {
      this.status = 'buffering';
      this.emit();
      if (this.advanceTimer !== null) clearTimeout(this.advanceTimer);
      this.advanceTimer = setTimeout(() => {
        this.advanceTimer = null;
        if (generation !== this.generation) return;
        if (this.status !== 'buffering' && this.status !== 'playing') return;
        void this.beginSentence(nextIndex);
      }, pause);
    } else {
      void this.beginSentence(nextIndex);
    }
  }

  private parkAtSentence(index: number): void {
    if (this.sentences.length === 0) return;
    const target = clamp(index, 0, this.sentences.length - 1);
    const sentence = this.sentences[target];
    this.cancelAll();
    this.currentSentenceIndex = target;
    this.currentSegmentIndex = sentence.segmentIndex;
    this.currentLocalStart = sentence.localStart;
    this.durationMs = null;
    this.positionMs = 0;
    this.status = 'paused';
    this.started = true;
    this.error = null;
    this.completed = false;
    this.setSentenceActive(target);
    this.emit();
  }

  private finishBook(): void {
    const finishedBookId = this.documentId;
    const speed = this.settings.speed;
    this.cancelAll();
    this.clearSleep();
    this.documentId = finishedBookId;
    this.status = 'idle';
    this.started = false;
    this.completed = true;
    this.error = null;
    this.sleepTimer = 'off';
    this.sleepTimeout = null;
    this.repeatMode = 'off';
    this.durationMs = null;
    this.positionMs = 0;
    this.activeRange = null;
    this.activeRanges = [];
    this.activeWordRange = null;
    this.settings = { ...this.settings, speed };
    this.emit();
  }

  private disarmSleep(): void {
    this.clearSleep();
    this.sleepTimer = 'off';
  }

  private errorMessageFor(error: unknown): string {
    if (error instanceof TtsError) return error.message;
    if (error instanceof Error && error.message) {
      if (error.message.startsWith('Bad state: ')) {
        return error.message.slice('Bad state: '.length);
      }
      return error.message;
    }
    return 'Narration failed. Check your connection and API key in Settings → Speech.';
  }

  private fail(message: string, generation?: number): void {
    if (generation !== undefined && generation !== this.generation) return;
    this.clearTimers();
    this.stopAudio();
    this.cancelSystemSpeech();
    this.status = 'error';
    this.error = message;
    this.positionMs = 0;
    this.durationMs = null;
    this.activeWordRange = null;
    this.emit();
  }

  /* ---------- System / browser speech ---------- */

  private speakSystemSentence(index: number, generation: number): void {
    const sentence = this.sentences[index];
    if (!sentence) {
      this.finishBook();
      return;
    }
    if (!speechSupported()) {
      this.fail(
        'Device speech is not available on this device. Check the speech engine and voice data, or choose another voice in Settings → Speech.',
        generation,
      );
      return;
    }
    const segment = this.segments[sentence.segmentIndex];
    if (!segment) return;
    this.currentSentenceIndex = index;
    this.currentSegmentIndex = sentence.segmentIndex;
    this.currentLocalStart = sentence.localStart;
    this.durationMs = null;
    this.positionMs = 0;
    this.setSentenceActive(index);
    this.status = 'buffering';
    this.emit();

    const spoken = pronounceText(sentence.text, this.settings.pronunciations);
    const chunks = splitSpeechUtterances(spoken.text, 180);
    if (chunks.length === 0) {
      this.handleSystemEnded(index, generation);
      return;
    }
    const voice = this.voiceForSegment(sentence.segmentIndex);
    const resolvedVoice = resolveSystemVoice(voice?.id ?? '');
    this.cancelSystemSpeech();
    const tokenId = ++this.systemTokenId;
    const token: SystemToken = {
      tokenId,
      generation,
      sentenceIndex: index,
      sentence,
      spoken,
      chunks,
      chunkIndex: 0,
      voice: resolvedVoice,
      voiceId: voice?.id ?? '',
      nativeCancel: null,
      startedAt: Date.now(),
      rawLength: sentence.text.length,
    };
    this.systemToken = token;
    this.speakSystemChunk(token, 0);

    const estimated = estimateNarrationMs(sentence.text, this.settings.speed) + 1800;
    if (this.systemWatchdog !== null) clearTimeout(this.systemWatchdog);
    this.systemWatchdog = setTimeout(() => {
      this.systemWatchdog = null;
      if (
        this.systemToken?.tokenId === tokenId &&
        generation === this.generation &&
        (this.status === 'playing' || this.status === 'buffering')
      ) {
        this.handleSystemEnded(index, generation);
      }
    }, estimated);

    if (this.systemTicker !== null) clearInterval(this.systemTicker);
    this.systemTicker = setInterval(() => {
      if (
        this.systemToken?.tokenId !== tokenId ||
        generation !== this.generation ||
        this.status !== 'playing'
      ) {
        return;
      }
      const elapsed = (Date.now() - token.startedAt) * this.settings.speed;
      const total = Math.max(1, estimateNarrationMs(sentence.text, this.settings.speed));
      this.positionMs = clamp(elapsed, 0, total);
      this.emit();
    }, 250);
  }

  private speakSystemChunk(token: SystemToken, chunkIndex: number): void {
    if (this.systemToken?.tokenId !== token.tokenId) return;
    const chunk = token.chunks[chunkIndex];
    if (!chunk) {
      this.handleSystemEnded(token.sentenceIndex, token.generation);
      return;
    }
    token.chunkIndex = chunkIndex;
    const text = token.spoken.text.slice(chunk.start, chunk.end);
    const rate = clamp(this.settings.speed, 0.75, 3);
    const pitch = snapPitch(this.settings.pitch);
    const finishChunk = () => {
      if (this.systemToken?.tokenId !== token.tokenId) return;
      if (token.generation !== this.generation) return;
      if (chunkIndex + 1 < token.chunks.length) {
        this.speakSystemChunk(token, chunkIndex + 1);
      } else {
        this.handleSystemEnded(token.sentenceIndex, token.generation);
      }
    };
    if (isNativeSpeechActive()) {
      void speakNativeSystemChunk(
        text,
        token.voiceId,
        rate,
        pitch,
        () => {
          if (this.systemToken?.tokenId !== token.tokenId) return;
          if (token.generation !== this.generation) return;
          this.status = 'playing';
          this.emit();
        },
        (charIndex) => {
          if (this.systemToken?.tokenId !== token.tokenId) return;
          if (token.generation !== this.generation) return;
          this.applySystemBoundary(token, chunk.start + Math.max(0, charIndex));
        },
        finishChunk,
        (message) => {
          if (this.systemToken?.tokenId !== token.tokenId) return;
          if (token.generation !== this.generation) return;
          this.fail(message, token.generation);
        },
      )
        .then((handle) => {
          if (
            this.systemToken?.tokenId === token.tokenId &&
            token.generation === this.generation &&
            (this.status === 'playing' || this.status === 'buffering')
          ) {
            token.nativeCancel = handle.cancel;
          } else {
            handle.cancel();
          }
        })
        .catch((error: unknown) => {
          if (this.systemToken?.tokenId !== token.tokenId) return;
          if (token.generation !== this.generation) return;
          const message =
            error instanceof Error && error.message
              ? error.message
              : 'Native speech synthesis failed.';
          this.fail(message, token.generation);
        });
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = rate;
    utterance.pitch = pitch;
    utterance.volume = 1;
    if (token.voice) {
      utterance.voice = token.voice;
      if (token.voice.lang) utterance.lang = token.voice.lang;
    }
    utterance.onstart = () => {
      if (this.systemToken?.tokenId !== token.tokenId) return;
      if (token.generation !== this.generation) return;
      this.status = 'playing';
      this.emit();
    };
    utterance.onboundary = (event: SpeechSynthesisEvent) => {
      if (this.systemToken?.tokenId !== token.tokenId) return;
      if (token.generation !== this.generation) return;
      const charIndex =
        typeof event.charIndex === 'number' && Number.isFinite(event.charIndex)
          ? event.charIndex
          : 0;
      this.applySystemBoundary(token, chunk.start + Math.max(0, charIndex));
    };
    utterance.onend = finishChunk;
    utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
      if (this.systemToken?.tokenId !== token.tokenId) return;
      if (token.generation !== this.generation) return;
      const code = speechErrorCode(event);
      if (code === 'interrupted' || code === 'canceled') return;
      this.fail(describeSpeechError(code), token.generation);
    };
    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      this.fail('Device speech could not start.', token.generation);
    }
  }

  private applySystemBoundary(token: SystemToken, spokenIndex: number): void {
    const originalLocal = originalStartForSpoken(token.spoken, spokenIndex);
    const sentence = token.sentence;
    const segment = this.segments[sentence.segmentIndex];
    if (!segment) return;
    const canonical = clamp(
      sentence.localStart + originalLocal,
      sentence.localStart,
      Math.max(sentence.localStart, sentence.localEnd - 1),
    );
    const bounds = sentenceBoundsAt(segment.text, canonical);
    const clampedBounds = {
      start: Math.max(sentence.localStart, bounds.start),
      end: Math.min(sentence.localEnd, Math.max(bounds.start + 1, bounds.end)),
    };
    const ranges = this.rangesForSegmentLocal(
      segment,
      clampedBounds.start,
      clampedBounds.end,
    );
    if (ranges.length > 0) {
      this.activeRanges = ranges;
      this.activeRange = ranges[0];
    }
    const word = wordBoundsAt(segment.text, canonical);
    if (word) {
      const wordRanges = this.rangesForSegmentLocal(
        segment,
        Math.max(sentence.localStart, word.start),
        Math.min(sentence.localEnd, Math.max(word.start + 1, word.end)),
      );
      this.activeWordRange = wordRanges[0] ?? null;
    } else {
      this.activeWordRange = null;
    }
    this.positionMs = estimateCharsMs(
      canonical - sentence.localStart,
      this.settings.speed,
    );
    this.emit();
  }

  private webSpeechAvailable(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  private handleSystemEnded(sentenceIndex: number, generation: number): void {
    if (generation !== this.generation) return;
    if (this.status !== 'playing' && this.status !== 'buffering') return;
    this.clearTimers();
    this.systemToken = null;
    const current = this.sentences[sentenceIndex];
    const nextIndex = sentenceIndex + 1 < this.sentences.length ? sentenceIndex + 1 : null;
    const next = nextIndex !== null ? this.sentences[nextIndex] : null;
    if (this.repeatMode === 'sentence') {
      void this.beginSentence(sentenceIndex);
      return;
    }
    if (this.repeatMode === 'paragraph' && current) {
      if (nextIndex !== null && next && next.paragraphId === current.paragraphId) {
        this.advanceAfterBoundary(nextIndex, generation);
      } else {
        void this.beginSentence(this.firstSentenceOfParagraph(sentenceIndex));
      }
      return;
    }
    if (this.repeatMode === 'chapter' && current) {
      if (nextIndex !== null && next && next.chapterId === current.chapterId) {
        this.advanceAfterBoundary(nextIndex, generation);
      } else {
        void this.beginSentence(this.firstSentenceOfChapter(sentenceIndex));
      }
      return;
    }
    if (this.sleepTimer === 'endOfSentence') {
      this.disarmSleep();
      if (nextIndex !== null) this.parkAtSentence(nextIndex);
      else this.finishBook();
      return;
    }
    if (
      this.sleepTimer === 'endOfChapter' &&
      nextIndex !== null &&
      current &&
      next &&
      next.chapterId !== current.chapterId
    ) {
      this.disarmSleep();
      this.parkAtSentence(nextIndex);
      return;
    }
    if (nextIndex !== null) {
      this.advanceAfterBoundary(nextIndex, generation);
    } else {
      this.finishBook();
    }
  }
}

function currentSegmentIndexFrom(
  segments: TtsSegment[],
  sentence: NarrationSentence | null,
  fallback: number,
): number {
  if (sentence && sentence.segmentIndex >= 0 && sentence.segmentIndex < segments.length) {
    return sentence.segmentIndex;
  }
  return fallback;
}
