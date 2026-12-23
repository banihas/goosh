import type {
  CharacterTiming,
  TtsProviderId,
  TtsModel,
  TtsModelPricing,
  TtsVoice,
} from '../../types';
import {
  elevenLabsListPricing,
  parseElevenLabsCatalogPricing,
  parseOpenRouterSpeechPricing,
} from './pricing';

export class TtsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TtsError';
  }
}

export class TtsInvalidKeyError extends TtsError {
  constructor(message = 'Your API key is invalid or unauthorized.') {
    super(message);
    this.name = 'TtsInvalidKeyError';
  }
}

export class TtsRateLimitError extends TtsError {
  readonly retryAfterMs: number | null;
  constructor(message: string, retryAfterMs: number | null) {
    super(message);
    this.name = 'TtsRateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

export class TtsInsufficientCreditsError extends TtsError {
  constructor(message = 'Insufficient provider credits for this request.') {
    super(message);
    this.name = 'TtsInsufficientCreditsError';
  }
}

export class TtsProviderError extends TtsError {
  constructor(message: string) {
    super(message);
    this.name = 'TtsProviderError';
  }
}

export interface TtsSynthesisResult {
  audioBytes: ArrayBuffer;
  timing: CharacterTiming | null;
  mimeType: string;
}

export function providerBaseUrl(providerId: TtsProviderId): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const configured =
    providerId === 'elevenlabs'
      ? env.VITE_ELEVENLABS_BASE_URL
      : env.VITE_OPENROUTER_BASE_URL;
  const fallback =
    providerId === 'elevenlabs'
      ? 'https://api.elevenlabs.io'
      : 'https://openrouter.ai/api/v1';
  return (configured?.trim() || fallback).replace(/\/+$/, '');
}

export function sanitizeTtsMessage(message: string, apiKey: string): string {
  if (!apiKey) return message;
  return message.split(apiKey).join('[redacted]');
}

function extractProviderMessage(body: string, apiKey: string): string {
  try {
    const decoded = JSON.parse(body) as unknown;
    if (decoded && typeof decoded === 'object') {
      const map = decoded as Record<string, unknown>;
      const error = map.error;
      if (error && typeof error === 'object') {
        const nested = (error as Record<string, unknown>).message;
        if (typeof nested === 'string' && nested.trim()) {
          return sanitizeTtsMessage(nested.trim(), apiKey);
        }
      }
      if (typeof error === 'string' && error.trim()) {
        return sanitizeTtsMessage(error.trim(), apiKey);
      }
      if (typeof map.detail === 'string' && map.detail.trim()) {
        const detail = map.detail.trim();
        try {
          const nested = JSON.parse(detail) as unknown;
          if (nested && typeof nested === 'object') {
            const msg = (nested as Record<string, unknown>).message;
            if (typeof msg === 'string' && msg.trim()) {
              return sanitizeTtsMessage(msg.trim(), apiKey);
            }
          }
        } catch {
          // Plain detail string.
        }
        return sanitizeTtsMessage(detail, apiKey);
      }
      if (map.detail && typeof map.detail === 'object') {
        const msg = (map.detail as Record<string, unknown>).message;
        if (typeof msg === 'string' && msg.trim()) {
          return sanitizeTtsMessage(msg.trim(), apiKey);
        }
      }
      if (typeof map.message === 'string' && map.message.trim()) {
        return sanitizeTtsMessage(map.message.trim(), apiKey);
      }
    }
  } catch {
    // Non-JSON error body.
  }
  return body.trim().slice(0, 300);
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^-?\d+$/.test(trimmed)) {
    return Math.max(0, Number.parseInt(trimmed, 10)) * 1000;
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - Date.now());
}

export function throwTtsHttpError(
  providerLabel: string,
  status: number,
  body: string,
  headers: Headers,
  apiKey: string,
): never {
  if (status === 401 || status === 403) {
    throw new TtsInvalidKeyError(
      `Your ${providerLabel} API key is invalid or unauthorized. Update it in Settings → Speech.`,
    );
  }
  if (status === 402) {
    throw new TtsInsufficientCreditsError(
      `${providerLabel} reports insufficient credits for this request. Check your ${providerLabel} billing settings.`,
    );
  }
  if (status === 429) {
    const retryAfterMs = parseRetryAfter(
      headers.get('retry-after') ?? headers.get('Retry-After'),
    );
    const suffix =
      retryAfterMs === null
        ? ' Try again shortly.'
        : ` Try again in ${Math.round(retryAfterMs / 1000)} seconds.`;
    throw new TtsRateLimitError(
      `${providerLabel} rate limit reached.${suffix}`,
      retryAfterMs,
    );
  }
  const detail = extractProviderMessage(body, apiKey);
  throw new TtsProviderError(
    sanitizeTtsMessage(
      `${providerLabel} request failed (${status}).${detail ? ` ${detail}` : ''}`,
      apiKey,
    ),
  );
}

export function timingFromAlignment(alignment: unknown): CharacterTiming | null {
  if (!alignment || typeof alignment !== 'object') return null;
  const map = alignment as Record<string, unknown>;
  const characters = map.characters;
  const starts = map.character_start_times_seconds;
  const ends = map.character_end_times_seconds;
  if (
    !Array.isArray(characters) ||
    !Array.isArray(starts) ||
    !Array.isArray(ends) ||
    characters.length === 0 ||
    characters.length !== starts.length ||
    characters.length !== ends.length
  ) {
    return null;
  }
  const startMs: number[] = [];
  const endMs: number[] = [];
  const chars: string[] = [];
  for (let i = 0; i < characters.length; i++) {
    const start = starts[i];
    const end = ends[i];
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
      return null;
    }
    chars.push(String(characters[i]));
    startMs.push(Math.round(start * 1000));
    endMs.push(Math.round(end * 1000));
  }
  return { characters: chars, startMs, endMs };
}

function base64ToArrayBuffer(value: string): ArrayBuffer {
  let binary: string;
  if (typeof atob === 'function') {
    binary = atob(value);
  } else {
    binary = Buffer.from(value, 'base64').toString('binary');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function numberOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function parseOpenRouterModel(raw: unknown): TtsModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  if (!id) return null;
  const name =
    typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;

  let speechParams: Record<string, unknown> | null = null;
  const modalities = item.output_modalities;
  if (Array.isArray(modalities)) {
    for (const modality of modalities) {
      if (!modality || typeof modality !== 'object') continue;
      const m = modality as Record<string, unknown>;
      const type = m.type ?? m.modality ?? m.name;
      let speech: Record<string, unknown> | null = null;
      if (type === 'speech') speech = m;
      else if (m.speech && typeof m.speech === 'object') {
        speech = m.speech as Record<string, unknown>;
      }
      if (!speech) continue;
      const params = speech.supported_parameters ?? speech.parameters;
      speechParams =
        params && typeof params === 'object'
          ? (params as Record<string, unknown>)
          : speech;
      break;
    }
  } else if (modalities && typeof modalities === 'object') {
    const m = modalities as Record<string, unknown>;
    const speech =
      m.speech && typeof m.speech === 'object'
        ? (m.speech as Record<string, unknown>)
        : null;
    if (speech) {
      const params = speech.supported_parameters ?? speech.parameters;
      speechParams =
        params && typeof params === 'object'
          ? (params as Record<string, unknown>)
          : speech;
    } else {
      speechParams = m;
    }
  }
  if (!speechParams && item.supported_parameters && typeof item.supported_parameters === 'object') {
    speechParams = item.supported_parameters as Record<string, unknown>;
  }
  if (!speechParams) return null;

  const formatSpec = speechParams.response_format;
  const formatValues =
    formatSpec && typeof formatSpec === 'object'
      ? (formatSpec as Record<string, unknown>).values
      : null;
  const formats = Array.isArray(formatValues)
    ? formatValues.map((v) => String(v).toLowerCase())
    : [];
  if (!formats.includes('mp3')) return null;

  const voices: TtsVoice[] = [];
  const voiceSpec = speechParams.voice;
  const voiceValues =
    voiceSpec && typeof voiceSpec === 'object'
      ? (voiceSpec as Record<string, unknown>).values
      : null;
  if (Array.isArray(voiceValues)) {
    for (const v of voiceValues) {
      if (typeof v === 'string' && v.trim()) {
        voices.push({ id: v, name: v });
      } else if (v && typeof v === 'object') {
        const vm = v as Record<string, unknown>;
        const vid = vm.id ?? vm.value ?? vm.name;
        if (typeof vid === 'string' && vid.trim()) {
          voices.push({
            id: vid,
            name:
              typeof vm.name === 'string' && vm.name.trim()
                ? vm.name.trim()
                : vid,
          });
        }
      }
    }
  }
  if (voices.length === 0) voices.push({ id: '', name: 'Default voice' });

  let minSpeed: number | undefined;
  let maxSpeed: number | undefined;
  const speedSpec = speechParams.speed;
  if (speedSpec && typeof speedSpec === 'object') {
    const sm = speedSpec as Record<string, unknown>;
    minSpeed = numberOrUndefined(sm.min);
    maxSpeed = numberOrUndefined(sm.max);
  }
  if (minSpeed === undefined && maxSpeed === undefined) {
    minSpeed = 0.25;
    maxSpeed = 4;
  }
  const pricing = parseOpenRouterSpeechPricing(item);
  return {
    id,
    name,
    supportedVoices: voices,
    supportedFormats: ['mp3'],
    minSpeed,
    maxSpeed,
    ...(pricing ? { pricing } : {}),
  };
}

async function providerFetch(
  providerLabel: string,
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch {
    throw new TtsProviderError(
      `Could not reach ${providerLabel}. Check your connection and try again.`,
    );
  }
}

/**
 * Fetches OpenRouter's public speech pricing catalog. The speech models
 * endpoint lists voices/parameters but omits pricing; the general models
 * endpoint exposes it with `output_modalities=speech`.
 */
export async function openRouterSpeechPricing(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, TtsModelPricing>> {
  const response = await providerFetch(
    'OpenRouter',
    `${providerBaseUrl('openrouter')}/models?output_modalities=speech`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'X-Title': 'Goosh',
      },
    },
    fetchImpl,
  );
  const text = await response.text();
  if (!response.ok) {
    throwTtsHttpError('OpenRouter', response.status, text, response.headers, apiKey);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new TtsProviderError('OpenRouter returned an unexpected pricing response.');
  }
  const items =
    decoded && typeof decoded === 'object' && !Array.isArray(decoded)
      ? (decoded as Record<string, unknown>).data
      : decoded;
  if (!Array.isArray(items)) {
    throw new TtsProviderError('OpenRouter returned an unexpected pricing response.');
  }
  const pricing: Record<string, TtsModelPricing> = {};
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const map = item as Record<string, unknown>;
    const id = typeof map.id === 'string' ? map.id.trim() : '';
    if (!id) continue;
    const parsed = parseOpenRouterSpeechPricing(map);
    if (parsed) pricing[id] = parsed;
  }
  return pricing;
}

export async function openRouterModels(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TtsModel[]> {
  const response = await providerFetch(
    'OpenRouter',
    `${providerBaseUrl('openrouter')}/audio/speech/models`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'X-Title': 'Goosh',
      },
    },
    fetchImpl,
  );
  const text = await response.text();
  if (!response.ok) {
    throwTtsHttpError('OpenRouter', response.status, text, response.headers, apiKey);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new TtsProviderError('OpenRouter returned an unexpected catalog response.');
  }
  const items =
    decoded && typeof decoded === 'object' && !Array.isArray(decoded)
      ? (decoded as Record<string, unknown>).data
      : decoded;
  if (!Array.isArray(items)) {
    throw new TtsProviderError('OpenRouter returned an unexpected catalog response.');
  }
  const models: TtsModel[] = [];
  for (const item of items) {
    const parsed = parseOpenRouterModel(item);
    if (parsed) models.push(parsed);
  }
  return models;
}

export async function openRouterSynthesize(options: {
  apiKey: string;
  model: TtsModel;
  voice: TtsVoice | null;
  text: string;
  fetchImpl?: typeof fetch;
}): Promise<TtsSynthesisResult> {
  const { apiKey, model, voice, text } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const body: Record<string, unknown> = {
    model: model.id,
    input: text,
    response_format: 'mp3',
  };
  if (voice && voice.id) body.voice = voice.id;
  if (model.minSpeed !== undefined || model.maxSpeed !== undefined) {
    body.speed = 1;
  }
  const response = await providerFetch(
    'OpenRouter',
    `${providerBaseUrl('openrouter')}/audio/speech`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'X-Title': 'Goosh',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    fetchImpl,
  );
  if (!response.ok) {
    const errorText = await response.text();
    throwTtsHttpError('OpenRouter', response.status, errorText, response.headers, apiKey);
  }
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  const buffer = await response.arrayBuffer();
  if (contentType.includes('json') || contentType.startsWith('text/')) {
    const textBody = new TextDecoder().decode(buffer);
    const detail = extractProviderMessage(textBody, apiKey);
    throw new TtsProviderError(
      `OpenRouter did not return audio.${
        detail ? ` ${detail}` : ' Check the selected model and voice.'
      }`,
    );
  }
  if (buffer.byteLength === 0) {
    throw new TtsProviderError('OpenRouter returned no audio data.');
  }
  const prefix = new TextDecoder('utf-8', { fatal: false })
    .decode(buffer.slice(0, 32))
    .trimStart();
  if (
    prefix.startsWith('{') ||
    prefix.startsWith('http://') ||
    prefix.startsWith('https://')
  ) {
    throw new TtsProviderError(
      'OpenRouter returned a JSON or URL response instead of MP3 audio.',
    );
  }
  return { audioBytes: buffer, timing: null, mimeType: 'audio/mpeg' };
}

export async function elevenLabsModels(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TtsModel[]> {
  const response = await providerFetch(
    'ElevenLabs',
    `${providerBaseUrl('elevenlabs')}/v1/models`,
    {
      method: 'GET',
      headers: { 'xi-api-key': apiKey },
    },
    fetchImpl,
  );
  const text = await response.text();
  if (!response.ok) {
    throwTtsHttpError('ElevenLabs', response.status, text, response.headers, apiKey);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new TtsProviderError('ElevenLabs returned an unexpected models response.');
  }
  if (!Array.isArray(decoded)) {
    throw new TtsProviderError('ElevenLabs returned an unexpected models response.');
  }
  const models: TtsModel[] = [];
  for (const item of decoded) {
    if (!item || typeof item !== 'object') continue;
    const map = item as Record<string, unknown>;
    if (map.can_do_text_to_speech !== true) continue;
    const rawId = map.model_id ?? map.id;
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id) continue;
    const name =
      typeof map.name === 'string' && map.name.trim() ? map.name.trim() : id;
    const pricing = parseElevenLabsCatalogPricing(map);
    models.push({
      id,
      name,
      supportedVoices: [],
      supportedFormats: ['mp3'],
      ...(pricing ? { pricing } : {}),
    });
  }
  return models;
}

export async function elevenLabsVoices(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TtsVoice[]> {
  const voices: TtsVoice[] = [];
  const seen = new Set<string>();
  let nextToken = '';
  for (let page = 0; page < 100; page++) {
    const params = new URLSearchParams({ page_size: '100' });
    if (nextToken) params.set('next_page_token', nextToken);
    const response = await providerFetch(
      'ElevenLabs',
      `${providerBaseUrl('elevenlabs')}/v2/voices?${params.toString()}`,
      {
        method: 'GET',
        headers: { 'xi-api-key': apiKey },
      },
      fetchImpl,
    );
    const text = await response.text();
    if (!response.ok) {
      throwTtsHttpError('ElevenLabs', response.status, text, response.headers, apiKey);
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(text);
    } catch {
      throw new TtsProviderError('ElevenLabs returned an unexpected voices response.');
    }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw new TtsProviderError('ElevenLabs returned an unexpected voices response.');
    }
    const map = decoded as Record<string, unknown>;
    const list = map.voices;
    if (Array.isArray(list)) {
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const vm = item as Record<string, unknown>;
        const rawId = vm.voice_id ?? vm.id;
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        voices.push({
          id,
          name:
            typeof vm.name === 'string' && vm.name.trim()
              ? vm.name.trim()
              : id,
        });
      }
    }
    const hasMore = map.has_more === true;
    nextToken =
      typeof map.next_page_token === 'string' ? map.next_page_token : '';
    if (!hasMore || !nextToken) break;
  }
  return voices;
}

export async function elevenLabsSynthesize(options: {
  apiKey: string;
  model: TtsModel;
  voice: TtsVoice | null;
  text: string;
  fetchImpl?: typeof fetch;
}): Promise<TtsSynthesisResult> {
  const { apiKey, model, voice, text } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const voiceId = voice?.id?.trim() ?? '';
  if (!voiceId) {
    throw new TtsProviderError(
      'Select an ElevenLabs voice in Settings → Speech before playing.',
    );
  }
  const response = await providerFetch(
    'ElevenLabs',
    `${providerBaseUrl('elevenlabs')}/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=mp3_44100_128`,
    {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text, model_id: model.id }),
    },
    fetchImpl,
  );
  const rawText = await response.text();
  if (!response.ok) {
    throwTtsHttpError('ElevenLabs', response.status, rawText, response.headers, apiKey);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawText);
  } catch {
    throw new TtsProviderError('ElevenLabs returned an unexpected synthesis response.');
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    throw new TtsProviderError('ElevenLabs returned an unexpected synthesis response.');
  }
  const map = decoded as Record<string, unknown>;
  const base64 = map.audio_base64;
  if (typeof base64 !== 'string' || base64.length === 0) {
    throw new TtsProviderError('ElevenLabs returned no audio data.');
  }
  let audioBytes: ArrayBuffer;
  try {
    audioBytes = base64ToArrayBuffer(base64);
  } catch {
    throw new TtsProviderError('ElevenLabs returned invalid audio data.');
  }
  if (audioBytes.byteLength === 0) {
    throw new TtsProviderError('ElevenLabs returned no audio data.');
  }
  const timing =
    timingFromAlignment(map.alignment) ??
    timingFromAlignment(map.normalized_alignment);
  return { audioBytes, timing, mimeType: 'audio/mpeg' };
}

export async function synthesizeCloud(options: {
  providerId: TtsProviderId;
  apiKey: string;
  model: TtsModel;
  voice: TtsVoice | null;
  text: string;
  fetchImpl?: typeof fetch;
}): Promise<TtsSynthesisResult> {
  if (options.providerId === 'elevenlabs') return elevenLabsSynthesize(options);
  if (options.providerId === 'openrouter') return openRouterSynthesize(options);
  throw new TtsProviderError('Device narration does not use a cloud provider.');
}

export async function loadModels(
  providerId: TtsProviderId,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TtsModel[]> {
  if (providerId === 'elevenlabs') {
    const models = await elevenLabsModels(apiKey, fetchImpl);
    return models.map((model) => {
      if (model.pricing) return model;
      const pricing = elevenLabsListPricing(model);
      return pricing ? { ...model, pricing } : model;
    });
  }
  if (providerId === 'openrouter') {
    const [models, prices] = await Promise.all([
      openRouterModels(apiKey, fetchImpl),
      openRouterSpeechPricing(apiKey, fetchImpl).catch(() => null),
    ]);
    if (!prices) return models;
    return models.map((model) => {
      if (model.pricing) return model;
      const pricing = prices[model.id];
      return pricing ? { ...model, pricing } : model;
    });
  }
  return [];
}

export async function loadVoices(
  providerId: TtsProviderId,
  apiKey: string,
  model: TtsModel,
  fetchImpl: typeof fetch = fetch,
): Promise<TtsVoice[]> {
  if (providerId === 'elevenlabs') return elevenLabsVoices(apiKey, fetchImpl);
  return model.supportedVoices;
}
