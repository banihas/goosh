import type { TtsProviderId } from '../../types';
import { createDeviceSecretStore } from '../secretStore';

/**
 * Per-device API key storage for narration. Keys never enter IndexedDB,
 * settings/sync payloads, exports, or logs. The encryption/keychain logic
 * lives in `createDeviceSecretStore` and the study namespace is separate.
 */

const store = createDeviceSecretStore({
  keyPrefix: 'goosh.tts.',
  keychainPrefix: 'tts',
});

function untag(providerId: TtsProviderId): string {
  return providerId === 'elevenlabs' ? 'elevenlabs' : 'openrouter';
}

export async function saveApiKey(providerId: TtsProviderId, apiKey: string): Promise<boolean> {
  if (providerId === 'system') return false;
  return store.save(untag(providerId), apiKey);
}

export async function getApiKey(providerId: TtsProviderId): Promise<string | null> {
  if (providerId === 'system') return null;
  return store.get(untag(providerId));
}

export async function hasApiKey(providerId: TtsProviderId): Promise<boolean> {
  if (providerId === 'system') return false;
  return store.has(untag(providerId));
}

export async function removeApiKey(providerId: TtsProviderId): Promise<void> {
  if (providerId === 'system') return;
  await store.remove(untag(providerId));
}

export async function clearAllApiKeys(): Promise<void> {
  await removeApiKey('openrouter');
  await removeApiKey('elevenlabs');
}
