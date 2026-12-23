import { createDeviceSecretStore } from '../secretStore';

/**
 * Study API key storage, separate from narration keys. Web uses encrypted
 * device-local storage (same pattern as narration); Tauri uses the OS keychain
 * under the `study.apiKey` account. The key is never written to IndexedDB,
 * settings, backups, sync payloads, logs, or the DOM after save.
 */

export const STUDY_KEY_PREFIX = 'goosh.study.';
export const STUDY_KEYCHAIN_ACCOUNT = 'study.apiKey';

const store = createDeviceSecretStore({
  keyPrefix: STUDY_KEY_PREFIX,
  keychainPrefix: 'study',
});

export const STUDY_API_KEY_STORAGE_KEY = store.storageKey();
export const STUDY_DEVICE_KEY_STORAGE_KEY = `${STUDY_KEY_PREFIX}deviceKey`;

export async function saveStudyApiKey(apiKey: string): Promise<boolean> {
  return store.save('', apiKey);
}

export async function getStudyApiKey(): Promise<string | null> {
  return store.get('');
}

export async function hasStudyApiKey(): Promise<boolean> {
  return store.has('');
}

export async function removeStudyApiKey(): Promise<void> {
  await store.remove('');
}
