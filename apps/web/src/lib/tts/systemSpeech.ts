import type { TtsVoice } from '../../types';
import {
  isTauriRuntime,
  nativeListVoices,
  nativeSpeakText,
  type NativeSpeechHandle,
} from '../platform';

type NativeSpeechState = 'unknown' | 'available' | 'unavailable';

let nativeSpeechState: NativeSpeechState = isTauriRuntime() ? 'unknown' : 'unavailable';
let nativeVoicesPromise: Promise<TtsVoice[]> | null = null;

function webSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

export function speechSupported(): boolean {
  if (isTauriRuntime() && nativeSpeechState !== 'unavailable') return true;
  return webSpeechSupported();
}

/** True when the desktop Rust TTS bridge should be used instead of Web Speech. */
export function isNativeSpeechActive(): boolean {
  return isTauriRuntime() && nativeSpeechState !== 'unavailable';
}

export async function speakNativeSystemChunk(
  text: string,
  voiceId: string,
  speed: number,
  pitch: number,
  onStart: () => void,
  onBoundary: (charIndex: number) => void,
  onEnd: () => void,
  onError: (message: string) => void,
): Promise<NativeSpeechHandle> {
  return nativeSpeakText(
    text,
    { voiceId, rate: speed, pitch },
    { onStart, onBoundary, onEnd, onError },
  );
}

export function displayVoiceName(rawName: string, lang: string): string {
  const latin = Array.from(rawName)
    .filter((ch) => (ch.codePointAt(0) ?? 0) <= 0xff)
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s|·/–—-]+$/u, '');
  const base = latin || 'Voice';
  return lang ? `${base} (${lang})` : base;
}

interface CachedVoices {
  voices: TtsVoice[];
  raw: Map<string, SpeechSynthesisVoice>;
}

let cachedVoices: CachedVoices | null = null;
let voicesPromise: Promise<CachedVoices> | null = null;

function readVoices(): CachedVoices {
  const rawList = window.speechSynthesis.getVoices();
  const sorted = [...rawList].sort(
    (a, b) =>
      Number(b.localService) - Number(a.localService) ||
      a.name.localeCompare(b.name),
  );
  const voices: TtsVoice[] = [];
  const raw = new Map<string, SpeechSynthesisVoice>();
  for (const voice of sorted) {
    const uri = voice.voiceURI?.trim() ?? '';
    const id = uri || `${voice.name}@${voice.lang}`;
    if (!id || raw.has(id)) continue;
    raw.set(id, voice);
    voices.push({ id, name: displayVoiceName(voice.name, voice.lang) });
  }
  return { voices, raw };
}

export async function loadSystemVoices(): Promise<TtsVoice[]> {
  if (isTauriRuntime() && nativeSpeechState !== 'unavailable') {
    if (!nativeVoicesPromise) {
      nativeVoicesPromise = nativeListVoices()
        .then((voices) => {
          nativeSpeechState = 'available';
          return voices;
        })
        .catch(() => {
          // Backend TTS unavailable: fall back to Web Speech if the webview has it.
          nativeSpeechState = 'unavailable';
          nativeVoicesPromise = null;
          return [];
        });
    }
    const nativeVoices = await nativeVoicesPromise;
    if (nativeVoices.length > 0 || nativeSpeechState === 'available') {
      return nativeVoices;
    }
    if (!webSpeechSupported()) return [];
  }
  if (!speechSupported()) return [];
  if (voicesPromise) return (await voicesPromise).voices;
  voicesPromise = new Promise<CachedVoices>((resolve) => {
    const settle = () => {
      const next = readVoices();
      if (next.voices.length > 0) {
        cachedVoices = next;
        resolve(next);
        return true;
      }
      return false;
    };
    if (settle()) return;
    const timer = setTimeout(() => {
      cachedVoices = readVoices();
      resolve(cachedVoices);
    }, 1500);
    const onChanged = () => {
      if (settle()) {
        clearTimeout(timer);
        window.speechSynthesis.removeEventListener('voiceschanged', onChanged);
      }
    };
    window.speechSynthesis.addEventListener('voiceschanged', onChanged);
  });
  return (await voicesPromise).voices;
}

export function resolveSystemVoice(voiceId: string): SpeechSynthesisVoice | null {
  if (!webSpeechSupported()) return null;
  if (!cachedVoices) cachedVoices = readVoices();
  if (voiceId) {
    const found = cachedVoices.raw.get(voiceId);
    if (found) return found;
    const fresh = readVoices();
    cachedVoices = fresh;
    return fresh.raw.get(voiceId) ?? null;
  }
  const voices = [...cachedVoices.raw.values()];
  if (voices.length === 0) return null;
  const english = voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
  return (
    english.find((v) => v.default) ??
    voices.find((v) => v.default) ??
    english[0] ??
    voices[0] ??
    null
  );
}

export function describeSpeechError(code: string): string {
  if (code === 'not-allowed' || code === 'not-allowed-error') {
    return 'Browser speech was blocked. Press Play again to allow audio.';
  }
  if (code === 'synthesis-unavailable') {
    return 'Browser speech synthesis is not available.';
  }
  if (code === 'language-unavailable') {
    return 'The selected voice language is not available.';
  }
  if (code === 'voice-unavailable') {
    return 'The selected voice is not available.';
  }
  if (code === 'text-too-long') {
    return 'This passage is too long for browser speech.';
  }
  if (code === 'synthesis-failed') {
    return 'Browser speech synthesis failed.';
  }
  return 'Browser speech could not read this passage.';
}
