import type { TtsProviderId } from '../../types';
import {
  isTauriRuntime,
  keychainDelete,
  keychainGet,
  keychainSet,
} from '../platform';

/**
 * Per-device API key storage. Keys never enter IndexedDB, settings/sync
 * payloads, exports, or logs. When WebCrypto is available the key is encrypted
 * with AES-GCM using a random per-browser device key before being written to
 * localStorage; otherwise it falls back to an obfuscated local value.
 */

const PREFIX = 'goosh.tts.';
const DEVICE_KEY_STORAGE = `${PREFIX}deviceKey`;

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function untag(providerId: TtsProviderId): string {
  return providerId === 'elevenlabs' ? 'elevenlabs' : 'openrouter';
}

function keyName(providerId: TtsProviderId): string {
  return `${PREFIX}${untag(providerId)}.apiKey`;
}

function keychainAccount(providerId: TtsProviderId): string {
  return `tts.${untag(providerId)}.apiKey`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
}

function base64ToBytes(value: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(value);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(value, 'base64'));
}

async function deviceKey(create: boolean): Promise<CryptoKey | null> {
  const store = storage();
  if (!store || typeof crypto === 'undefined' || !crypto.subtle) return null;
  let raw = store.getItem(DEVICE_KEY_STORAGE);
  if (!raw) {
    if (!create) return null;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    raw = bytesToBase64(bytes);
    store.setItem(DEVICE_KEY_STORAGE, raw);
  }
  try {
    return await crypto.subtle.importKey(
      'raw',
      base64ToBytes(raw) as BufferSource,
      'AES-GCM',
      false,
      ['encrypt', 'decrypt'],
    );
  } catch {
    return null;
  }
}

export async function saveApiKey(providerId: TtsProviderId, apiKey: string): Promise<boolean> {
  if (providerId === 'system') return false;
  const trimmed = apiKey.trim();
  if (!trimmed) return false;
  if (isTauriRuntime()) {
    try {
      await keychainSet(keychainAccount(providerId), trimmed);
      return true;
    } catch {
      return false;
    }
  }
  const store = storage();
  if (!store) return false;
  const key = await deviceKey(true);
  if (key) {
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        new TextEncoder().encode(trimmed) as BufferSource,
      );
      const payload = JSON.stringify({
        v: 1,
        iv: bytesToBase64(iv),
        data: bytesToBase64(new Uint8Array(ciphertext)),
      });
      store.setItem(keyName(providerId), `enc:${payload}`);
      return true;
    } catch {
      // Fall through to obfuscated storage.
    }
  }
  store.setItem(
    keyName(providerId),
    `local:${bytesToBase64(new TextEncoder().encode(trimmed))}`,
  );
  return true;
}

export async function getApiKey(providerId: TtsProviderId): Promise<string | null> {
  if (providerId === 'system') return null;
  if (isTauriRuntime()) {
    try {
      const value = await keychainGet(keychainAccount(providerId));
      const trimmed = value?.trim() ?? '';
      return trimmed || null;
    } catch {
      return null;
    }
  }
  const store = storage();
  if (!store) return null;
  const value = store.getItem(keyName(providerId));
  if (!value) return null;
  if (value.startsWith('local:')) {
    try {
      return new TextDecoder().decode(base64ToBytes(value.slice(6))).trim() || null;
    } catch {
      return null;
    }
  }
  if (value.startsWith('enc:')) {
    const key = await deviceKey(false);
    if (!key) return null;
    try {
      const parsed = JSON.parse(value.slice(4)) as {
        iv: string;
        data: string;
      };
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(parsed.iv) as BufferSource },
        key,
        base64ToBytes(parsed.data) as BufferSource,
      );
      return new TextDecoder().decode(plain).trim() || null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function hasApiKey(providerId: TtsProviderId): Promise<boolean> {
  const key = await getApiKey(providerId);
  return Boolean(key && key.trim().length > 0);
}

export async function removeApiKey(providerId: TtsProviderId): Promise<void> {
  if (providerId === 'system') return;
  if (isTauriRuntime()) {
    try {
      await keychainDelete(keychainAccount(providerId));
    } catch {
      // Deleting a missing keychain entry is not an error for callers.
    }
    return;
  }
  storage()?.removeItem(keyName(providerId));
}

export async function clearAllApiKeys(): Promise<void> {
  await removeApiKey('openrouter');
  await removeApiKey('elevenlabs');
}
