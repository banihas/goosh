import {
  DEFAULT_STUDY_PROVIDER_BASE_URL,
  DEFAULT_STUDY_SETTINGS,
  type StudySettings,
} from '../../types';

export function normalizeStudyBaseUrl(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_STUDY_PROVIDER_BASE_URL;
  const trimmed = value.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_STUDY_PROVIDER_BASE_URL;
}

export function normalizeStudySettings(raw: unknown): StudySettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_STUDY_SETTINGS };
  const source = raw as Record<string, unknown>;
  return {
    providerBaseUrl: normalizeStudyBaseUrl(source.providerBaseUrl),
    model: typeof source.model === 'string' ? source.model.trim() : '',
  };
}

export function validateStudyBaseUrl(value: string): string | null {
  const normalized = normalizeStudyBaseUrl(value);
  try {
    const url = new URL(normalized);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return 'Enter a provider address that starts with http:// or https://.';
    }
    if (!url.hostname) {
      return 'Enter a provider address, such as https://openrouter.ai/api/v1.';
    }
    return null;
  } catch {
    return 'Enter a valid provider address, such as https://openrouter.ai/api/v1.';
  }
}

/** Plain-language reason generation is blocked, or null when ready. */
export function studySetupIssue(
  settings: StudySettings,
  hasKey: boolean,
): string | null {
  if (validateStudyBaseUrl(settings.providerBaseUrl)) {
    return 'Check the provider address in Settings → Study.';
  }
  if (!settings.model.trim()) {
    return 'Add a model name in Settings → Study to write questions.';
  }
  if (!hasKey) {
    return 'Add an API key in Settings → Study to write questions.';
  }
  return null;
}
