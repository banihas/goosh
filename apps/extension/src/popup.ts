import {
  buildClipFragment,
  formatClipTags,
  splitClipTags,
} from '@goosh/clip-format';
import type { ClipMode, ExtractedClip } from './extract';
import {
  buildClipPayload,
  clipDownloadFileName,
  composeClipFile,
  noticeText,
  pageAccessErrorMessage,
  popupErrorMessage,
  previewMetaLabel,
  type ClipDraftInput,
} from './popupLogic';
import {
  DEFAULT_CLIP_SETTINGS,
  buildGooshImportUrl,
  type ClipSettings,
} from './settings';
import { loadSettings } from './storage';

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing popup element #${id}`);
  return element as T;
}

const loadingState = byId<HTMLElement>('loading-state');
const errorState = byId<HTMLElement>('error-state');
const errorMessage = byId<HTMLElement>('error-message');
const retryButton = byId<HTMLButtonElement>('retry-btn');
const errorSettingsButton = byId<HTMLButtonElement>('error-settings-btn');
const clipState = byId<HTMLElement>('clip-state');
const noticeElement = byId<HTMLElement>('notice');
const selectionHint = byId<HTMLElement>('selection-hint');
const modeSelection = byId<HTMLInputElement>('mode-selection');
const modeArticle = byId<HTMLInputElement>('mode-article');
const titleInput = byId<HTMLInputElement>('title');
const tagsInput = byId<HTMLInputElement>('tags');
const previewDetails = byId<HTMLDetailsElement>('preview-details');
const previewElement = byId<HTMLElement>('preview');
const previewMeta = byId<HTMLElement>('preview-meta');
const saveButton = byId<HTMLButtonElement>('save-btn');
const downloadButton = byId<HTMLButtonElement>('download-btn');
const copyButton = byId<HTMLButtonElement>('copy-btn');
const statusElement = byId<HTMLElement>('status');
const openOptionsButton = byId<HTMLButtonElement>('open-options');
const sourceLine = byId<HTMLElement>('source-line');

let settings: ClipSettings = { ...DEFAULT_CLIP_SETTINGS, defaultTags: [] };
let extraction: ExtractedClip | null = null;
let currentMode: ClipMode = 'selection';
let clippedAt = new Date().toISOString();
let loading = false;
let sending = false;

function setStatus(message: string, tone: 'idle' | 'success' | 'error' = 'idle'): void {
  statusElement.textContent = message;
  statusElement.dataset.tone = tone;
}

function showOnly(state: 'loading' | 'error' | 'clip'): void {
  loadingState.hidden = state !== 'loading';
  errorState.hidden = state !== 'error';
  clipState.hidden = state !== 'clip';
}

function setModeInputs(mode: ClipMode): void {
  modeSelection.checked = mode === 'selection';
  modeArticle.checked = mode === 'article';
  currentMode = mode;
}

function currentDraft(): ClipDraftInput | null {
  if (!extraction) return null;
  return {
    extraction,
    title: titleInput.value,
    tags: tagsInput.value,
    clippedAt,
  };
}

function refreshPreview(): void {
  const draft = currentDraft();
  if (!draft) return;
  const payload = buildClipPayload(draft);
  previewElement.textContent = composeClipFile(draft);
  previewMeta.textContent = previewMetaLabel(payload);
}

function showError(message: string): void {
  errorMessage.textContent = message;
  showOnly('error');
}

async function openOptions(): Promise<void> {
  try {
    await chrome.runtime.openOptionsPage();
  } catch {
    window.open('options.html', '_blank', 'noopener');
  }
}

function validateExtraction(value: unknown): ExtractedClip {
  if (!value || typeof value !== 'object') {
    throw new Error('The page extractor returned no clip.');
  }
  const record: Record<string, unknown> = Object.fromEntries(
    Object.entries(value),
  );
  if (typeof record.markdown !== 'string' || !record.markdown.trim()) {
    throw new Error('This page has no readable article text or selection.');
  }
  return {
    title: typeof record.title === 'string' ? record.title : '',
    markdown: record.markdown,
    url: typeof record.url === 'string' ? record.url : null,
    siteName: typeof record.siteName === 'string' ? record.siteName : '',
    author: typeof record.author === 'string' ? record.author : '',
    publishedAt: typeof record.publishedAt === 'string' ? record.publishedAt : '',
    description: typeof record.description === 'string' ? record.description : '',
    selection: record.selection === true,
    hasSelection: record.hasSelection === true,
    notice: typeof record.notice === 'string' ? record.notice : null,
    truncated: record.truncated === true,
    charCount:
      typeof record.charCount === 'number'
        ? record.charCount
        : record.markdown.length,
  };
}

async function runExtraction(mode: ClipMode): Promise<void> {
  if (loading) return;
  loading = true;
  setModeInputs(mode);
  setStatus('');
  showOnly('loading');
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab?.id) {
      throw new Error('No active tab found. Open a web page, then click the extension again.');
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['extractor.js'],
      });
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (requestedMode: string) => {
          const scope: unknown = globalThis;
          if (
            scope &&
            typeof scope === 'object' &&
            '__gooshExtractClip' in scope &&
            typeof scope.__gooshExtractClip === 'function'
          ) {
            return scope.__gooshExtractClip(requestedMode);
          }
          throw new Error('The Goosh extractor failed to load on this page.');
        },
        args: [mode],
      });
      const result = validateExtraction(results[0]?.result);
      extraction = result;
      clippedAt = new Date().toISOString();
      titleInput.value = result.title;
      tagsInput.value = formatClipTags(settings.defaultTags);
      const notes = noticeText(result);
      noticeElement.textContent = notes;
      noticeElement.hidden = !notes;
      selectionHint.hidden = result.hasSelection;
      selectionHint.textContent =
        'No text is selected on this page — Article mode is used.';
      sourceLine.textContent = result.url
        ? `${result.siteName || 'Page'} · ${result.url}`
        : result.siteName || 'Current page';
      sourceLine.title = result.url ?? '';
      setStatus('');
      refreshPreview();
      showOnly('clip');
    } catch (error) {
      showError(pageAccessErrorMessage(error));
    }
  } catch (error) {
    showError(pageAccessErrorMessage(error));
  } finally {
    loading = false;
  }
}

async function saveToGoosh(): Promise<void> {
  if (sending || !extraction) return;
  const draft = currentDraft();
  if (!draft) return;
  sending = true;
  saveButton.disabled = true;
  setStatus('');
  try {
    const payload = buildClipPayload(draft);
    const built = await buildClipFragment(payload);
    const target = buildGooshImportUrl(settings.gooshAppUrl, built.fragment);
    await chrome.tabs.create({ url: target, active: true });
    setStatus('Opened Goosh in a new tab — review and import your clip there.', 'success');
  } catch (error) {
    setStatus(popupErrorMessage(error, 'save'), 'error');
  } finally {
    sending = false;
    saveButton.disabled = false;
  }
}

function downloadMarkdown(): void {
  const draft = currentDraft();
  if (!draft) return;
  try {
    const content = composeClipFile(draft);
    const fileName = clipDownloadFileName(buildClipPayload(draft).title);
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Downloaded ${fileName}.`, 'success');
  } catch (error) {
    setStatus(popupErrorMessage(error, 'save'), 'error');
  }
}

async function copyMarkdown(): Promise<void> {
  const draft = currentDraft();
  if (!draft) return;
  const content = composeClipFile(draft);
  try {
    let copied = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(content);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      const textarea = document.createElement('textarea');
      textarea.value = content;
      textarea.setAttribute('readonly', '');
      textarea.className = 'clipboard-fallback';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      textarea.remove();
    }
    if (!copied) {
      setStatus(
        "Couldn't copy automatically. Use Download .md or select the preview text and copy it.",
        'error',
      );
      return;
    }
    setStatus('Copied Markdown to the clipboard.', 'success');
  } catch (error) {
    setStatus(popupErrorMessage(error, 'save'), 'error');
  }
}

modeSelection.addEventListener('change', () => {
  if (modeSelection.checked) void runExtraction('selection');
});
modeArticle.addEventListener('change', () => {
  if (modeArticle.checked) void runExtraction('article');
});
retryButton.addEventListener('click', () => void runExtraction(currentMode));
errorSettingsButton.addEventListener('click', () => void openOptions());
openOptionsButton.addEventListener('click', () => void openOptions());
titleInput.addEventListener('input', () => {
  setStatus('');
  refreshPreview();
});
tagsInput.addEventListener('input', () => {
  setStatus('');
  refreshPreview();
});
saveButton.addEventListener('click', () => void saveToGoosh());
downloadButton.addEventListener('click', () => downloadMarkdown());
copyButton.addEventListener('click', () => void copyMarkdown());
previewDetails.addEventListener('toggle', () => {
  if (previewDetails.open) refreshPreview();
});

// Keep the tag preview honest if a user pastes comma/space-separated values.
tagsInput.addEventListener('blur', () => {
  tagsInput.value = formatClipTags(splitClipTags(tagsInput.value));
  refreshPreview();
});

void (async () => {
  try {
    settings = await loadSettings();
  } catch {
    settings = { ...DEFAULT_CLIP_SETTINGS, defaultTags: [] };
  }
  await runExtraction(settings.defaultMode);
})();
