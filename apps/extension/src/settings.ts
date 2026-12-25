import { formatClipTags, normalizeClipTags, splitClipTags } from '@goosh/clip-format';
import type { ClipMode } from './extract';

export const SETTINGS_STORAGE_KEY = 'gooshClipSettingsV1';
export const DEFAULT_GOOSH_APP_URL = 'http://localhost:5173';

export interface ClipSettings {
  gooshAppUrl: string;
  defaultTags: string[];
  defaultMode: ClipMode;
}

export const DEFAULT_CLIP_SETTINGS: ClipSettings = {
  gooshAppUrl: DEFAULT_GOOSH_APP_URL,
  defaultTags: [],
  defaultMode: 'selection',
};

export class SettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsValidationError';
  }
}

/**
 * Accepts http/https URLs only, normalizes a trailing slash, strips query and
 * hash, and rejects credentials and non-web schemes (javascript:, file:, data:).
 * A bare host defaults to https://; localhost defaults to http://.
 */
export function normalizeGooshAppUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new SettingsValidationError('Enter your Goosh app URL.');
  }
  if (trimmed.startsWith('//')) {
    throw new SettingsValidationError(
      'Enter a full http:// or https:// URL, for example https://goosh.example.com.',
    );
  }
  let candidate = trimmed;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(candidate);
  if (local) {
    candidate = `http://${candidate}`;
  } else if (/^[a-zA-Z0-9.-]+:\d+(?:[/?#]|$)/.test(candidate)) {
    candidate = `https://${candidate}`;
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new SettingsValidationError(
      'Enter a valid URL, for example https://goosh.example.com.',
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SettingsValidationError('Goosh app URL must use http:// or https://.');
  }
  if (!parsed.hostname) {
    throw new SettingsValidationError(
      'Enter a valid URL, for example https://goosh.example.com.',
    );
  }
  if (parsed.username || parsed.password) {
    throw new SettingsValidationError('Remove the username and password from the URL.');
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

export function buildGooshImportUrl(appUrl: string, fragment: string): string {
  const base = normalizeGooshAppUrl(appUrl);
  const hash = fragment.startsWith('#') ? fragment : `#${fragment}`;
  return `${base}/import${hash}`;
}

/** Validates form/storage values and returns normalized settings. */
export function validateClipSettings(input: {
  gooshAppUrl: unknown;
  defaultTags?: unknown;
  defaultMode?: unknown;
}): ClipSettings {
  const gooshAppUrl = normalizeGooshAppUrl(
    typeof input.gooshAppUrl === 'string' ? input.gooshAppUrl : '',
  );
  const rawTags = Array.isArray(input.defaultTags)
    ? input.defaultTags.filter((tag): tag is string => typeof tag === 'string')
    : typeof input.defaultTags === 'string'
      ? splitClipTags(input.defaultTags)
      : [];
  const defaultMode: ClipMode =
    input.defaultMode === 'article'
      ? 'article'
      : input.defaultMode === 'selection' || input.defaultMode === undefined
        ? 'selection'
        : (() => {
            throw new SettingsValidationError('Choose Selection or Article as the default mode.');
          })();
  return {
    gooshAppUrl,
    defaultTags: normalizeClipTags(
      rawTags.flatMap((tag) => splitClipTags(tag)),
    ),
    defaultMode,
  };
}

export function defaultTagsToInput(tags: string[]): string {
  return formatClipTags(tags);
}

/** Parses persisted settings, falling back to defaults on corrupt data. */
export function settingsFromStorage(value: unknown): ClipSettings {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_CLIP_SETTINGS, defaultTags: [] };
  }
  const record = value as Record<string, unknown>;
  try {
    return validateClipSettings({
      gooshAppUrl:
        typeof record.gooshAppUrl === 'string'
          ? record.gooshAppUrl
          : DEFAULT_CLIP_SETTINGS.gooshAppUrl,
      defaultTags: record.defaultTags,
      defaultMode: record.defaultMode,
    });
  } catch {
    try {
      return validateClipSettings({
        gooshAppUrl: DEFAULT_CLIP_SETTINGS.gooshAppUrl,
        defaultTags: record.defaultTags,
        defaultMode: record.defaultMode,
      });
    } catch {
      return { ...DEFAULT_CLIP_SETTINGS, defaultTags: [] };
    }
  }
}

export function sanitizeDownloadFileName(title: string, extension = 'md'): string {
  const base = title
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const safe = (base || 'goosh-clip').slice(0, 80).trim().replace(/[.\s]+$/g, '');
  return `${safe || 'goosh-clip'}.${extension}`;
}
