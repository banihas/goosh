import type { TtsModel, TtsProviderId, TtsVoice } from '../../types';
import { getApiKey } from './credentials';
import { synthesizeCloud, TtsError } from './providers';
import { ttsProviderLabel } from './settings';
import {
  describeSpeechError,
  isNativeSpeechActive,
  resolveSystemVoice,
  speakNativeSystemChunk,
  speechSupported,
} from './systemSpeech';

interface ActivePreview {
  cancel: () => void;
}

let activePreview: ActivePreview | null = null;
let previewGeneration = 0;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function voicePreviewSample(voiceName: string): string {
  const name = voiceName.trim() || 'this voice';
  return `This is a sample of ${name}.`;
}

/** Stops whichever voice sample is currently playing or being synthesized. */
export function stopVoicePreview(): void {
  previewGeneration += 1;
  const active = activePreview;
  activePreview = null;
  active?.cancel();
}

export interface SystemVoicePreviewOptions {
  voiceId: string;
  voiceName: string;
  speed?: number;
  pitch?: number;
}

/** Speaks a short sample with the selected device voice (Web Speech or native). */
export function previewSystemVoice(
  options: SystemVoicePreviewOptions,
): Promise<void> {
  stopVoicePreview();
  const generation = previewGeneration;
  if (!speechSupported()) {
    return Promise.reject(
      new Error('Device speech is not available in this browser.'),
    );
  }
  const sample = voicePreviewSample(options.voiceName);
  const rate = clamp(options.speed ?? 1, 0.75, 3);
  const pitch = clamp(options.pitch ?? 1, 0.5, 2);
  const { promise, resolve, reject } = Promise.withResolvers<void>();

  let settled = false;
  let cancelled = false;
  let nativeCancel: (() => void) | null = null;
  let preview: ActivePreview;

  const finish = (error?: Error) => {
    if (settled) return;
    settled = true;
    if (activePreview === preview) activePreview = null;
    if (error) reject(error);
    else resolve();
  };

  preview = {
    cancel: () => {
      cancelled = true;
      if (nativeCancel) nativeCancel();
      if (
        !isNativeSpeechActive() &&
        typeof window !== 'undefined' &&
        'speechSynthesis' in window
      ) {
        window.speechSynthesis.cancel();
      }
      finish();
    },
  };

  if (previewGeneration !== generation) {
    finish();
    return promise;
  }
  activePreview = preview;

  if (isNativeSpeechActive()) {
    speakNativeSystemChunk(
      sample,
      options.voiceId,
      rate,
      pitch,
      () => {},
      () => {},
      () => finish(),
      (message) => finish(new Error(message || 'Native speech preview failed.')),
    )
      .then((handle) => {
        if (cancelled || settled || activePreview !== preview) {
          handle.cancel();
          return;
        }
        nativeCancel = handle.cancel;
      })
      .catch((error: unknown) => {
        finish(
          error instanceof Error && error.message
            ? error
            : new Error('Native speech preview failed.'),
        );
      });
    return promise;
  }

  const utterance = new SpeechSynthesisUtterance(sample);
  utterance.rate = rate;
  utterance.pitch = pitch;
  utterance.volume = 1;
  const voice = resolveSystemVoice(options.voiceId);
  if (voice) {
    utterance.voice = voice;
    if (voice.lang) utterance.lang = voice.lang;
  }
  utterance.onend = () => finish();
  utterance.onerror = (event: Event) => {
    if (cancelled || settled) return;
    let code = 'unknown';
    if ('error' in event && typeof event.error === 'string') {
      code = event.error;
    }
    if (code === 'interrupted' || code === 'canceled') {
      finish();
      return;
    }
    finish(new Error(describeSpeechError(code)));
  };
  try {
    window.speechSynthesis.speak(utterance);
  } catch {
    finish(new Error('Device speech could not start.'));
  }
  return promise;
}

export interface CloudVoicePreviewOptions {
  providerId: TtsProviderId;
  model: TtsModel;
  voice: TtsVoice | null;
  voiceName: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

/** Synthesizes and plays a short sample with the current cloud provider key. */
export async function previewCloudVoice(
  options: CloudVoicePreviewOptions,
): Promise<void> {
  stopVoicePreview();
  const generation = previewGeneration;
  if (options.providerId === 'system') {
    throw new Error('Device speech does not use a cloud provider.');
  }
  const providerLabel = ttsProviderLabel(options.providerId);
  const apiKey = (
    options.apiKey ??
    (await getApiKey(options.providerId)) ??
    ''
  ).trim();
  if (!apiKey) {
    throw new Error(`Add your ${providerLabel} API key to preview this voice.`);
  }
  if (!options.voice) {
    throw new Error('Select a voice before previewing.');
  }

  let audioBytes: ArrayBuffer;
  let mimeType: string;
  try {
    const result = await synthesizeCloud({
      providerId: options.providerId,
      apiKey,
      model: options.model,
      voice: options.voice,
      text: voicePreviewSample(options.voiceName),
      fetchImpl: options.fetchImpl,
    });
    audioBytes = result.audioBytes;
    mimeType = result.mimeType;
  } catch (error) {
    if (error instanceof TtsError) throw error;
    throw new Error(`Could not preview this voice with ${providerLabel}.`);
  }

  if (previewGeneration !== generation) return;

  const blob = new Blob([audioBytes], { type: mimeType || 'audio/mpeg' });
  let url: string;
  try {
    url = URL.createObjectURL(blob);
  } catch {
    throw new Error('Could not prepare the voice preview audio.');
  }

  const { promise, resolve, reject } = Promise.withResolvers<void>();
  let settled = false;
  let preview: ActivePreview;
  let audio: HTMLAudioElement;

  const releaseUrl = () => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore object URL cleanup failures.
    }
  };

  const finish = (error?: Error) => {
    if (settled) return;
    settled = true;
    if (activePreview === preview) activePreview = null;
    releaseUrl();
    if (error) reject(error);
    else resolve();
  };

  try {
    audio = new Audio(url);
  } catch {
    releaseUrl();
    reject(new Error('Could not prepare the voice preview audio.'));
    return promise;
  }

  preview = {
    cancel: () => {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch {
        // Ignore playback teardown failures.
      }
      finish();
    },
  };

  if (previewGeneration !== generation) {
    releaseUrl();
    finish();
    return promise;
  }
  activePreview = preview;

  audio.onended = () => finish();
  audio.onerror = () => finish(new Error('Voice preview playback failed.'));
  try {
    const played = audio.play();
    if (played && typeof played.catch === 'function') {
      played.catch(() =>
        finish(new Error('Voice preview playback could not start.')),
      );
    }
  } catch {
    finish(new Error('Voice preview playback could not start.'));
  }
  return promise;
}
