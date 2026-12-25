const CLIENT_ID_KEY = 'goosh-shared-client-id';

let memoryClientId = '';

function generateClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `web-${crypto.randomUUID()}`;
  }
  const random = Math.random().toString(36).slice(2);
  const random2 = Math.random().toString(36).slice(2);
  return `web-${Date.now().toString(36)}-${random}${random2}`;
}

function readStorage(storage: Storage | null): string | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(CLIENT_ID_KEY);
    return value && value.length > 0 && value.length <= 80 ? value : null;
  } catch {
    return null;
  }
}

function writeStorage(storage: Storage | null, value: string): void {
  if (!storage) return;
  try {
    storage.setItem(CLIENT_ID_KEY, value);
  } catch {
    // Storage can be unavailable (private mode/quota); memory fallback holds.
  }
}

/**
 * Stable client id used for idempotent update retries and realtime echo
 * filtering. Per-tab (sessionStorage) when available, then per-device
 * (localStorage), then in-memory for the lifetime of the JS realm.
 */
export function getSharedClientId(): string {
  if (memoryClientId) return memoryClientId;
  let session: Storage | null = null;
  let local: Storage | null = null;
  try {
    if (typeof sessionStorage !== 'undefined') session = sessionStorage;
  } catch {
    session = null;
  }
  try {
    if (typeof localStorage !== 'undefined') local = localStorage;
  } catch {
    local = null;
  }
  const existing = readStorage(session) ?? readStorage(local);
  const next = existing ?? generateClientId();
  writeStorage(session, next);
  if (!existing) writeStorage(local, next);
  memoryClientId = next;
  return next;
}

export function setSharedClientIdForTests(clientId: string | null): void {
  memoryClientId = clientId ?? '';
}
