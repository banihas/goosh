import {
  DEFAULT_CLIP_SETTINGS,
  SettingsValidationError,
  defaultTagsToInput,
  validateClipSettings,
  type ClipSettings,
} from './settings';
import { loadSettings, saveSettings } from './storage';

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing options element #${id}`);
  return element as T;
}

const form = byId<HTMLFormElement>('settings-form');
const appUrlInput = byId<HTMLInputElement>('app-url');
const defaultTagsInput = byId<HTMLInputElement>('default-tags');
const modeSelection = byId<HTMLInputElement>('default-mode-selection');
const modeArticle = byId<HTMLInputElement>('default-mode-article');
const resetButton = byId<HTMLButtonElement>('reset-btn');
const statusElement = byId<HTMLElement>('status');

function setStatus(message: string, tone: 'idle' | 'success' | 'error' = 'idle'): void {
  statusElement.textContent = message;
  statusElement.dataset.tone = tone;
}

function renderSettings(settings: ClipSettings): void {
  appUrlInput.value = settings.gooshAppUrl;
  defaultTagsInput.value = defaultTagsToInput(settings.defaultTags);
  modeSelection.checked = settings.defaultMode === 'selection';
  modeArticle.checked = settings.defaultMode === 'article';
}

function selectedMode(): string {
  return modeArticle.checked ? 'article' : 'selection';
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  try {
    const next = validateClipSettings({
      gooshAppUrl: appUrlInput.value,
      defaultTags: defaultTagsInput.value,
      defaultMode: selectedMode(),
    });
    void saveSettings(next)
      .then(() => {
        renderSettings(next);
        setStatus('Settings saved.', 'success');
      })
      .catch((error: unknown) => {
        setStatus(
          error instanceof Error && error.message.trim()
            ? `Couldn't save settings: ${error.message}`
            : "Couldn't save settings. Try again.",
          'error',
        );
      });
  } catch (error) {
    setStatus(
      error instanceof SettingsValidationError
        ? error.message
        : 'Check the settings and try again.',
      'error',
    );
    if (error instanceof SettingsValidationError && /URL/i.test(error.message)) {
      appUrlInput.focus();
    }
  }
});

resetButton.addEventListener('click', () => {
  renderSettings({
    ...DEFAULT_CLIP_SETTINGS,
    defaultTags: [...DEFAULT_CLIP_SETTINGS.defaultTags],
  });
  setStatus('Defaults restored — choose Save settings to keep them.', 'idle');
});

void loadSettings().then((settings) => {
  renderSettings(settings);
  setStatus('', 'idle');
});
