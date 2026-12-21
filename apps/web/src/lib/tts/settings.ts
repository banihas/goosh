import {
  DEFAULT_TTS_SETTINGS,
  type NarrationPauseMode,
  type NarrationRepeatMode,
  type PronunciationEntry,
  type SleepTimerMode,
  type TtsProviderId,
  type TtsSettings,
} from '../../types';

export const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2];
export const DEVICE_SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
export const MIN_SPEED = 0.75;
export const MAX_SPEED = 2;
export const MAX_DEVICE_SPEED = 3;
export const MIN_PITCH = 0.5;
export const MAX_PITCH = 2;

export const PAUSE_MODES: Record<
  NarrationPauseMode,
  { label: string; detailLabel: string; durationMs: number }
> = {
  off: { label: 'Off', detailLabel: 'No added pause', durationMs: 0 },
  short: { label: 'Short', detailLabel: 'Short (250 ms)', durationMs: 250 },
  medium: { label: 'Medium', detailLabel: 'Medium (500 ms)', durationMs: 500 },
  long: { label: 'Long', detailLabel: 'Long (1 s)', durationMs: 1000 },
};

export const SLOW_SLEEP_LABELS: Record<SleepTimerMode, string> = {
  off: 'Off',
  fiveMinutes: '5 minutes',
  tenMinutes: '10 minutes',
  fifteenMinutes: '15 minutes',
  thirtyMinutes: '30 minutes',
  endOfSentence: 'End of sentence',
  endOfChapter: 'End of chapter',
};

export const SLEEP_TIMERS: Array<{ id: SleepTimerMode; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: 'fiveMinutes', label: '5 minutes' },
  { id: 'tenMinutes', label: '10 minutes' },
  { id: 'fifteenMinutes', label: '15 minutes' },
  { id: 'thirtyMinutes', label: '30 minutes' },
  { id: 'endOfSentence', label: 'End of sentence' },
  { id: 'endOfChapter', label: 'End of chapter' },
];

export const SLEEP_DURATIONS_MS: Record<SleepTimerMode, number | null> = {
  off: null,
  fiveMinutes: 5 * 60_000,
  tenMinutes: 10 * 60_000,
  fifteenMinutes: 15 * 60_000,
  thirtyMinutes: 30 * 60_000,
  endOfSentence: null,
  endOfChapter: null,
};

export const REPEAT_LABELS: Record<NarrationRepeatMode, string> = {
  off: 'Off',
  sentence: 'Sentence',
  paragraph: 'Paragraph',
  chapter: 'Chapter',
};

export function ttsProviderLabel(providerId: TtsProviderId | string): string {
  if (providerId === 'elevenlabs') return 'ElevenLabs';
  if (providerId === 'system') return 'Device';
  return 'OpenRouter';
}

export function voiceSourceLabel(providerId: TtsProviderId | null): string {
  if (providerId === 'system') return 'Device voice · offline';
  if (providerId === 'elevenlabs') return 'ElevenLabs · online';
  if (providerId === 'openrouter') return 'OpenRouter · online';
  return 'Not configured';
}

export function voiceSourceExplanation(providerId: TtsProviderId | null): string {
  if (providerId === 'system') {
    return 'Uses your browser’s speech voices. Depending on the voice, text may be sent to the browser’s speech service; there is no Goosh fee.';
  }
  if (providerId === 'elevenlabs') {
    return 'Sends the current passage to ElevenLabs using your API key. ElevenLabs bills your account directly for usage.';
  }
  if (providerId === 'openrouter') {
    return 'Sends the current passage to OpenRouter using your API key. OpenRouter bills your account directly for usage.';
  }
  return 'Narration source information is unavailable.';
}

export function snapSpeed(providerId: TtsProviderId | string, value: number): number {
  const max = providerId === 'system' ? MAX_DEVICE_SPEED : MAX_SPEED;
  const clamped = Math.min(max, Math.max(MIN_SPEED, Number.isFinite(value) ? value : 1));
  return Math.round(clamped * 4) / 4;
}

export function snapPitch(value: number): number {
  const clamped = Math.min(MAX_PITCH, Math.max(MIN_PITCH, Number.isFinite(value) ? value : 1));
  return Math.min(MAX_PITCH, Math.max(MIN_PITCH, Math.round(clamped * 10) / 10));
}

export function supportsPitchFor(providerId: TtsProviderId | string): boolean {
  return providerId === 'system';
}

export function effectivePitchFor(
  providerId: TtsProviderId | string,
  pitch: number,
): number {
  return providerId === 'system' ? snapPitch(pitch) : 1;
}

export function speedOptionsFor(providerId: TtsProviderId | string): number[] {
  return providerId === 'system' ? DEVICE_SPEED_OPTIONS : SPEED_OPTIONS;
}

export function speedLabel(speed: number): string {
  const text = Number.isInteger(speed)
    ? speed.toFixed(1)
    : speed.toFixed(2).replace(/0$/, '');
  return `${text}×`;
}

function parseProvider(value: unknown): TtsProviderId {
  return value === 'elevenlabs' || value === 'system' || value === 'openrouter'
    ? value
    : 'system';
}

function parsePause(value: unknown): NarrationPauseMode {
  return value === 'off' ||
    value === 'short' ||
    value === 'medium' ||
    value === 'long'
    ? value
    : 'off';
}

function parseCast(value: unknown): TtsSettings['voiceCastMode'] {
  return value === 'off' || value === 'paragraph' || value === 'chapter'
    ? value
    : 'off';
}

function parsePronunciations(raw: unknown): PronunciationEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PronunciationEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const source = item as Record<string, unknown>;
    const id = typeof source.id === 'string' ? source.id.trim() : '';
    const word = typeof source.source === 'string' ? source.source.trim() : '';
    if (!id || !word || typeof source.replacement !== 'string') continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      source: word,
      replacement: source.replacement.trim(),
      enabled: typeof source.enabled === 'boolean' ? source.enabled : true,
    });
  }
  return out;
}

export function normalizeTtsSettings(raw: unknown): TtsSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_TTS_SETTINGS, pronunciations: [] };
  }
  const source = raw as Record<string, unknown>;
  const providerId = parseProvider(source.providerId);
  const speed =
    typeof source.speed === 'number'
      ? snapSpeed(providerId, source.speed)
      : 1;
  const pitch =
    typeof source.pitch === 'number' ? snapPitch(source.pitch) : 1;
  return {
    providerId,
    modelId: typeof source.modelId === 'string' ? source.modelId : '',
    voiceId: typeof source.voiceId === 'string' ? source.voiceId : '',
    speed,
    pitch,
    pauseMode: parsePause(source.pauseMode),
    secondaryVoiceId:
      typeof source.secondaryVoiceId === 'string'
        ? source.secondaryVoiceId.trim()
        : '',
    voiceCastMode: parseCast(source.voiceCastMode),
    pronunciations: parsePronunciations(source.pronunciations),
  };
}

/** Synced serialization: never includes API keys. */
export function ttsSettingsToJson(settings: TtsSettings): string {
  const normalized = normalizeTtsSettings(settings);
  return JSON.stringify({
    providerId: normalized.providerId,
    modelId: normalized.modelId,
    voiceId: normalized.voiceId,
    speed: snapSpeed(normalized.providerId, normalized.speed),
    pitch: snapPitch(normalized.pitch),
    pauseMode: normalized.pauseMode,
    secondaryVoiceId: normalized.secondaryVoiceId,
    voiceCastMode: normalized.voiceCastMode,
    pronunciations: normalized.pronunciations.map((entry) => ({
      id: entry.id,
      source: entry.source,
      replacement: entry.replacement,
      enabled: entry.enabled,
    })),
  });
}

export function ttsSettingsFromJson(raw: string | null | undefined): TtsSettings {
  if (!raw || raw.trim().length === 0) {
    return { ...DEFAULT_TTS_SETTINGS, pronunciations: [] };
  }
  try {
    return normalizeTtsSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TTS_SETTINGS, pronunciations: [] };
  }
}

export function validatePronunciation(
  entries: PronunciationEntry[],
  source: string,
  replacement: string,
  editingId?: string,
): { error: string | null; trimmedSource: string; trimmedReplacement: string } {
  const trimmedSource = source.trim();
  const trimmedReplacement = replacement.trim();
  if (!trimmedSource) {
    return {
      error: 'Enter a word or phrase to replace.',
      trimmedSource,
      trimmedReplacement,
    };
  }
  if (!trimmedReplacement) {
    return {
      error: 'Enter how the word or phrase should be pronounced.',
      trimmedSource,
      trimmedReplacement,
    };
  }
  const duplicate = entries.some(
    (entry) =>
      entry.id !== editingId &&
      entry.source.toLowerCase() === trimmedSource.toLowerCase(),
  );
  if (duplicate) {
    return {
      error: `An entry for “${trimmedSource}” already exists.`,
      trimmedSource,
      trimmedReplacement,
    };
  }
  return { error: null, trimmedSource, trimmedReplacement };
}
