import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClipPayloadError } from '@goosh/clip-format';
import type { ExtractedClip } from './extract';
import {
  buildClipPayload,
  clipDownloadFileName,
  composeClipFile,
  mergeClipTags,
  noticeText,
  pageAccessErrorMessage,
  popupErrorMessage,
  previewMetaLabel,
} from './popupLogic';
import {
  DEFAULT_CLIP_SETTINGS,
  SETTINGS_STORAGE_KEY,
  SettingsValidationError,
  buildGooshImportUrl,
  defaultTagsToInput,
  normalizeGooshAppUrl,
  sanitizeDownloadFileName,
  settingsFromStorage,
  validateClipSettings,
} from './settings';
import { loadSettings, saveSettings } from './storage';

const sampleExtraction: ExtractedClip = {
  title: 'Example Article',
  markdown: '# Example Article\n\nBody with **Markdown**.',
  url: 'https://example.com/article',
  siteName: 'Example',
  author: 'Ada',
  publishedAt: '2024-05-01T10:00:00.000Z',
  description: 'Desc',
  selection: false,
  hasSelection: false,
  notice: null,
  truncated: false,
  charCount: 48,
};

describe('Goosh URL and settings validation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists settings to chrome.storage.sync and falls back to local', async () => {
    const syncStore: Record<string, unknown> = {};
    const localStore: Record<string, unknown> = {};
    let failSync = false;
    vi.stubGlobal('chrome', {
      storage: {
        sync: {
          get: async (keys: string[]) =>
            Object.fromEntries(keys.filter((key) => key in syncStore).map((key) => [key, syncStore[key]])),
          set: async (items: Record<string, unknown>) => {
            if (failSync) throw new Error('QUOTA_BYTES');
            Object.assign(syncStore, items);
          },
        },
        local: {
          get: async (keys: string[]) =>
            Object.fromEntries(keys.filter((key) => key in localStore).map((key) => [key, localStore[key]])),
          set: async (items: Record<string, unknown>) => {
            Object.assign(localStore, items);
          },
        },
      },
    });
    expect(await loadSettings()).toEqual(DEFAULT_CLIP_SETTINGS);
    const saved = {
      gooshAppUrl: 'https://goosh.example.com',
      defaultTags: ['clip'],
      defaultMode: 'article' as const,
    };
    await saveSettings(saved);
    expect(syncStore[SETTINGS_STORAGE_KEY]).toEqual(saved);
    expect(await loadSettings()).toEqual(saved);
    failSync = true;
    await saveSettings({ ...saved, defaultTags: ['local'] });
    expect(localStore[SETTINGS_STORAGE_KEY]).toEqual({
      ...saved,
      defaultTags: ['local'],
    });
    delete syncStore[SETTINGS_STORAGE_KEY];
    expect((await loadSettings()).defaultTags).toEqual(['local']);
  });
  it('normalizes http(s) app URLs and strips trailing slashes, query and hash', () => {
    expect(normalizeGooshAppUrl('https://goosh.example.com/')).toBe(
      'https://goosh.example.com',
    );
    expect(normalizeGooshAppUrl('  https://example.com/goosh///?x=1#frag ')).toBe(
      'https://example.com/goosh',
    );
    expect(normalizeGooshAppUrl('http://localhost:5173/')).toBe(
      'http://localhost:5173',
    );
    expect(normalizeGooshAppUrl('localhost:5173')).toBe('http://localhost:5173');
    expect(normalizeGooshAppUrl('goosh.example.com')).toBe('https://goosh.example.com');
    expect(normalizeGooshAppUrl('http://127.0.0.1:4173')).toBe('http://127.0.0.1:4173');
  });

  it('rejects empty, credential, protocol-relative and non-http schemes', () => {
    for (const invalid of [
      '',
      '   ',
      'javascript:alert(1)',
      'data:text/html,<b>x</b>',
      'file:///etc/passwd',
      'ftp://example.com',
      '//example.com/path',
      'https://user:pass@example.com',
    ]) {
      expect(() => normalizeGooshAppUrl(invalid), invalid).toThrow(
        SettingsValidationError,
      );
    }
  });

  it('builds the import URL with a fragment payload and validates settings', () => {
    expect(buildGooshImportUrl('https://example.com/goosh/', '#clip=abc')).toBe(
      'https://example.com/goosh/import#clip=abc',
    );
    expect(buildGooshImportUrl('http://localhost:5173', 'clip=abc')).toBe(
      'http://localhost:5173/import#clip=abc',
    );
    const settings = validateClipSettings({
      gooshAppUrl: 'https://example.com/',
      defaultTags: 'clipping, #reading clipping, mode-tag',
      defaultMode: 'article',
    });
    expect(settings).toEqual({
      gooshAppUrl: 'https://example.com',
      defaultTags: ['clipping', 'reading', 'mode-tag'],
      defaultMode: 'article',
    });
    expect(defaultTagsToInput(settings.defaultTags)).toBe('clipping, reading, mode-tag');
    expect(
      validateClipSettings({ gooshAppUrl: 'https://example.com', defaultMode: 'selection' }),
    ).toEqual({
      gooshAppUrl: 'https://example.com',
      defaultTags: [],
      defaultMode: 'selection',
    });
    expect(() =>
      validateClipSettings({ gooshAppUrl: 'https://example.com', defaultMode: 'other' }),
    ).toThrow(SettingsValidationError);
  });

  it('falls back to defaults for corrupt stored settings', () => {
    expect(settingsFromStorage(null)).toEqual(DEFAULT_CLIP_SETTINGS);
    expect(settingsFromStorage('nonsense')).toEqual(DEFAULT_CLIP_SETTINGS);
    expect(
      settingsFromStorage({ gooshAppUrl: 'javascript:alert(1)', defaultTags: ['ok', 4] }),
    ).toEqual({
      gooshAppUrl: DEFAULT_CLIP_SETTINGS.gooshAppUrl,
      defaultTags: ['ok'],
      defaultMode: 'selection',
    });
    expect(
      settingsFromStorage({
        gooshAppUrl: 'https://goosh.example.com/',
        defaultTags: ['a', 'b'],
        defaultMode: 'article',
      }),
    ).toEqual({
      gooshAppUrl: 'https://goosh.example.com',
      defaultTags: ['a', 'b'],
      defaultMode: 'article',
    });
  });

  it('sanitizes download file names', () => {
    expect(sanitizeDownloadFileName('A: "quoted" / path? *<>|')).toBe(
      'A quoted path.md',
    );
    expect(sanitizeDownloadFileName('   ... ')).toBe('goosh-clip.md');
    expect(sanitizeDownloadFileName('x'.repeat(200)).length).toBe(83);
    expect(sanitizeDownloadFileName('line\nbreak')).toBe('line break.md');
  });
});

describe('popup clipboard/Save payload logic', () => {
  it('builds a payload with defaults, selection flag, tags, and metadata', () => {
    const payload = buildClipPayload({
      extraction: { ...sampleExtraction, selection: true },
      title: '  Custom Title  ',
      tags: 'Reading, #clipping, reading',
      clippedAt: '2026-12-25T08:00:00.000Z',
    });
    expect(payload).toEqual({
      v: 1,
      title: 'Custom Title',
      markdown: sampleExtraction.markdown,
      url: 'https://example.com/article',
      source: 'Example',
      siteName: 'Example',
      author: 'Ada',
      publishedAt: '2024-05-01T10:00:00.000Z',
      tags: ['Reading', 'clipping'],
      clippedAt: '2026-12-25T08:00:00.000Z',
      selection: true,
    });
    const fallbackTitle = buildClipPayload({
      extraction: sampleExtraction,
      title: '   ',
      tags: ['one'],
      clippedAt: '2026-12-25T08:00:00.000Z',
    });
    expect(fallbackTitle.title).toBe('Example Article');
    expect(fallbackTitle.tags).toEqual(['one']);
    expect('selection' in fallbackTitle).toBe(false);
  });

  it('composes the downloadable Markdown with frontmatter and body', () => {
    const file = composeClipFile({
      extraction: sampleExtraction,
      title: 'Custom Title',
      tags: 'reading',
      clippedAt: '2026-12-25T08:00:00.000Z',
    });
    expect(file).toContain('title: "Custom Title"\n');
    expect(file).toContain('source: "https://example.com/article"\n');
    expect(file).toContain('clipped: "2026-12-25T08:00:00.000Z"\n');
    expect(file).toContain('tags:\n  - "reading"\n');
    expect(file).toContain('author: "Ada"\n');
    expect(file).toContain('publishedAt: "2024-05-01T10:00:00.000Z"\n');
    expect(file.endsWith('---\n\n# Example Article\n\nBody with **Markdown**.\n')).toBe(
      true,
    );
    expect(clipDownloadFileName('Custom Title')).toBe('Custom Title.md');
    expect(
      previewMetaLabel(
        buildClipPayload({
          extraction: sampleExtraction,
          title: 'T',
          tags: ['a', 'b'],
          clippedAt: '2026-12-25T08:00:00.000Z',
        }),
      ),
    ).toContain('2 tags');
    expect(mergeClipTags(['One', 'two'], ['two', 'three'])).toEqual([
      'One',
      'two',
      'three',
    ]);
  });

  it('maps too-large and page-access errors to actionable copy', () => {
    expect(
      popupErrorMessage(
        new ClipPayloadError('too-large', 'Clip payload is too large.'),
        'save',
      ),
    ).toContain('Download .md or Copy Markdown');
    expect(popupErrorMessage(new Error('Error: boom'), 'clip')).toBe('boom');
    expect(
      pageAccessErrorMessage(new Error('Cannot access a chrome:// URL')),
    ).toContain("Goosh can't read this page");
    expect(
      pageAccessErrorMessage(new Error('The extensions gallery cannot be scripted.')),
    ).toContain("Goosh can't read this page");
    expect(pageAccessErrorMessage(new Error('No active tab'))).toContain(
      'No active tab',
    );
    expect(
      noticeText({ ...sampleExtraction, notice: 'Fallback notice', truncated: true }),
    ).toBe('Fallback notice This clip was truncated at the size limit.');
  });
});
