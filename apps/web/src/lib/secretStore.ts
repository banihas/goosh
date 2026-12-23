import {
  isTauriRuntime,
  keychainDelete,
  keychainGet,
  keychainSet,
} from './platform';

/**
 * Per-device secret storage shared by narration and study settings.
 *
 * Each namespace keeps its own localStorage prefix and OS keychain prefix so
 * keys never collide. Secrets never enter IndexedDB, settings/sync payloads,
 * exports, or logs. When WebCrypto is available the value is encrypted with
 * AES-GCM using a random per-browser device key before being written to
 * localStorage; otherwise it falls back to an obfuscated local value. In Tauri
 * the OS keychain is used instead.
 */

export interface DeviceSecretNamespace {
  /** localStorage key prefix, for example `goosh.tts.` or `goosh.study.`. */
  keyPrefix: string;
  /** OS keychain account prefix, for example `tts` or `study`. */
  keychainPrefix: string;
}

export interface DeviceSecretStore {
  readonly keyPrefix: string;
  readonly keychainPrefix: string;
  /** localStorage key for one tagged secret (empty tag means the namespace's single key). */
  storageKey(tag?: string): string;
  keychainAccount(tag?: string): string;
  save(tag: string, secret: string): Promise<boolean>;
  get(tag: string): Promise<string | null>;
  has(tag: string): Promise<boolean>;
  remove(tag: string): Promise<void>;
}

function browserStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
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

export function createDeviceSecretStore(
  namespace: DeviceSecretNamespace,
): DeviceSecretStore {
  const { keyPrefix, keychainPrefix } = namespace;
  const deviceKeyStorage = `${keyPrefix}deviceKey`;

  const storageKey = (tag = ''): string =>
    tag ? `${keyPrefix}${tag}.apiKey` : `${keyPrefix}apiKey`;
  const keychainAccount = (tag = ''): string =>
    tag ? `${keychainPrefix}.${tag}.apiKey` : `${keychainPrefix}.apiKey`;

  async function deviceKey(create: boolean): Promise<CryptoKey | null> {
    const store = browserStorage();
    if (!store || typeof crypto === 'undefined' || !crypto.subtle) return null;
    let raw = store.getItem(deviceKeyStorage);
    if (!raw) {
      if (!create) return null;
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      raw = bytesToBase64(bytes);
      store.setItem(deviceKeyStorage, raw);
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

  async function save(tag: string, secret: string): Promise<boolean> {
    const trimmed = secret.trim();
    if (!trimmed) return false;
    const account = keychainAccount(tag);
    if (isTauriRuntime()) {
      try {
        await keychainSet(account, trimmed);
        return true;
      } catch {
        return false;
      }
    }
    const store = browserStorage();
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
        store.setItem(storageKey(tag), `enc:${payload}`);
        return true;
      } catch {
        // Fall through to obfuscated storage.
      }
    }
    store.setItem(
      storageKey(tag),
      `local:${bytesToBase64(new TextEncoder().encode(trimmed))}`,
    );
    return true;
  }

  async function get(tag: string): Promise<string | null> {
    const account = keychainAccount(tag);
    if (isTauriRuntime()) {
      try {
        const value = await keychainGet(account);
        const trimmed = value?.trim() ?? '';
        return trimmed || null;
      } catch {
        return null;
      }
    }
    const store = browserStorage();
    if (!store) return null;
    const value = store.getItem(storageKey(tag));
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

  async function has(tag: string): Promise<boolean> {
    const key = await get(tag);
    return Boolean(key && key.trim().length > 0);
  }

  async function remove(tag: string): Promise<void> {
    const account = keychainAccount(tag);
    if (isTauriRuntime()) {
      try {
        await keychainDelete(account);
      } catch {
        // Deleting a missing keychain entry is not an error for callers.
      }
      return;
    }
    browserStorage()?.removeItem(storageKey(tag));
  }

  return {
    keyPrefix,
    keychainPrefix,
    storageKey,
    keychainAccount,
    save,
    get,
    has,
    remove,
  };
}
