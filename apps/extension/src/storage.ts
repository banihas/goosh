import {
  DEFAULT_CLIP_SETTINGS,
  SETTINGS_STORAGE_KEY,
  settingsFromStorage,
  type ClipSettings,
} from './settings';

function cloneDefaults(): ClipSettings {
  return { ...DEFAULT_CLIP_SETTINGS, defaultTags: [...DEFAULT_CLIP_SETTINGS.defaultTags] };
}

export async function loadSettings(): Promise<ClipSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage) return cloneDefaults();
  try {
    const stored = await chrome.storage.sync.get([SETTINGS_STORAGE_KEY]);
    if (stored && stored[SETTINGS_STORAGE_KEY] !== undefined) {
      return settingsFromStorage(stored[SETTINGS_STORAGE_KEY]);
    }
  } catch {
    // Fall through to local storage when sync is unavailable.
  }
  try {
    const stored = await chrome.storage.local.get([SETTINGS_STORAGE_KEY]);
    if (stored && stored[SETTINGS_STORAGE_KEY] !== undefined) {
      return settingsFromStorage(stored[SETTINGS_STORAGE_KEY]);
    }
  } catch {
    // Local storage unavailable; defaults are safe.
  }
  return cloneDefaults();
}

export async function saveSettings(settings: ClipSettings): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage) return;
  const payload = { [SETTINGS_STORAGE_KEY]: settings };
  try {
    await chrome.storage.sync.set(payload);
  } catch {
    await chrome.storage.local.set(payload);
  }
}
