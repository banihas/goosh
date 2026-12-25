// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeClipFragment } from '@goosh/clip-format';
import { SETTINGS_STORAGE_KEY } from './settings';

const popupHtml = readFileSync('popup.html', 'utf8');

interface FakeChromeState {
  createdTabs: Array<{ url?: string; active?: boolean }>;
  injections: number;
  optionsOpened: number;
}

function installPopupDom(): void {
  const parsed = new DOMParser().parseFromString(popupHtml, 'text/html');
  document.body.innerHTML = parsed.body.innerHTML;
}

function installChrome(
  state: FakeChromeState,
  options: { executeError?: string } = {},
) {
  const fakeChrome = {
    storage: {
      sync: {
        get: async () => ({
          [SETTINGS_STORAGE_KEY]: {
            gooshAppUrl: 'http://localhost:4173',
            defaultTags: ['clip', 'default'],
            defaultMode: 'selection',
          },
        }),
        set: async () => undefined,
      },
      local: {
        get: async () => ({}),
        set: async () => undefined,
      },
    },
    tabs: {
      query: async () => [{ id: 7, url: 'https://example.com/article' }],
      create: async (properties: { url?: string; active?: boolean }) => {
        state.createdTabs.push(properties);
        return {};
      },
    },
    scripting: {
      executeScript: async (injection: {
        files?: string[];
        func?: (...args: unknown[]) => unknown;
        args?: unknown[];
      }) => {
        state.injections += 1;
        if (options.executeError) throw new Error(options.executeError);
        if (injection.files) return [];
        if (typeof injection.func === 'function') {
          return [{ result: injection.func(...(injection.args ?? [])) }];
        }
        return [];
      },
    },
    runtime: {
      openOptionsPage: async () => {
        state.optionsOpened += 1;
      },
    },
  };
  vi.stubGlobal('chrome', fakeChrome);
  return fakeChrome;
}

function setNativeValue(element: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

async function waitFor(condition: () => boolean, label: string): Promise<void> {
  for (let turn = 0; turn < 200; turn += 1) {
    if (condition()) return;
    await Promise.resolve();
  }
  throw new Error(`Condition not met: ${label}`);
}

const baseExtraction = {
  title: 'Mock Article',
  markdown: '# Mock Article\n\nA paragraph from the page.',
  url: 'https://example.com/article',
  siteName: 'Example',
  author: 'Ada',
  publishedAt: '2024-05-01T10:00:00.000Z',
  description: 'Desc',
  selection: true,
  hasSelection: true,
  notice: null,
  truncated: false,
  charCount: 41,
};

describe('popup controller', () => {
  beforeEach(() => {
    vi.resetModules();
    installPopupDom();
    // jsdom has no CompressionStream; Save to Goosh exercises the z=0
    // fallback here. Gzip round-trips are covered in payload.test.ts.
    vi.stubGlobal('CompressionStream', undefined);
    vi.stubGlobal('DecompressionStream', undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, '__gooshExtractClip');
  });

  it('extracts, previews, sends a decodable fragment, downloads, copies, switches mode, and opens options', async () => {
    const state: FakeChromeState = {
      createdTabs: [],
      injections: 0,
      optionsOpened: 0,
    };
    installChrome(state);
    Object.defineProperty(globalThis, '__gooshExtractClip', {
      configurable: true,
      writable: true,
      value: (mode: string) => ({
        ...baseExtraction,
        title: mode === 'article' ? 'Article Mode Title' : 'Mock Article',
        selection: mode === 'selection',
        hasSelection: mode === 'selection',
      }),
    });

    await import('./popup');
    await waitFor(
      () => document.querySelector<HTMLInputElement>('#title')?.value === 'Mock Article',
      'popup extraction',
    );
    expect(document.querySelector<HTMLElement>('#loading-state')?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('#error-state')?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('#clip-state')?.hidden).toBe(false);
    expect(state.injections).toBe(2);
    expect(document.querySelector<HTMLInputElement>('#tags')?.value).toBe(
      'clip, default',
    );
    expect(document.querySelector('#preview')?.textContent).toContain(
      'title: "Mock Article"',
    );
    expect(document.querySelector('#preview')?.textContent).toContain(
      'source: "https://example.com/article"',
    );
    expect(document.querySelector('#preview')?.textContent).toContain(
      'A paragraph from the page.',
    );

    const titleInput = document.querySelector<HTMLInputElement>('#title')!;
    const tagsInput = document.querySelector<HTMLInputElement>('#tags')!;
    setNativeValue(titleInput, 'Custom Clip Title');
    setNativeValue(tagsInput, 'reading, custom');
    expect(document.querySelector('#preview')?.textContent).toContain(
      'title: "Custom Clip Title"',
    );
    expect(document.querySelector('#preview')?.textContent).toContain(
      '  - "custom"',
    );

    const clipboardWrite = vi.fn(async () => undefined);
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWrite },
    });
    document.querySelector<HTMLButtonElement>('#copy-btn')?.click();
    await waitFor(
      () => document.querySelector('#status')?.textContent?.includes('Copied') === true,
      'copy status',
    );
    expect(clipboardWrite).toHaveBeenCalledWith(
      expect.stringContaining('title: "Custom Clip Title"'),
    );

    const createObjectURL = vi.fn(() => 'blob:mock-clip');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectURL,
    });
    const downloadSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.download).toBe('Custom Clip Title.md');
      });
    document.querySelector<HTMLButtonElement>('#download-btn')?.click();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(downloadSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('#status')?.textContent).toContain(
      'Downloaded Custom Clip Title.md',
    );

    document.querySelector<HTMLButtonElement>('#save-btn')?.click();
    await waitFor(() => state.createdTabs.length === 1, 'Save to Goosh tab');
    const targetUrl = state.createdTabs[0].url ?? '';
    expect(targetUrl.startsWith('http://localhost:4173/import#clip=')).toBe(true);
    const payload = await decodeClipFragment(`#${targetUrl.split('#')[1]}`);
    expect(payload).toMatchObject({
      v: 1,
      title: 'Custom Clip Title',
      markdown: baseExtraction.markdown,
      url: baseExtraction.url,
      tags: ['reading', 'custom'],
      author: 'Ada',
      selection: true,
    });
    expect(payload.clippedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await waitFor(
      () => document.querySelector('#status')?.textContent?.includes('Opened Goosh') === true,
      'sent confirmation',
    );

    const articleRadio = document.querySelector<HTMLInputElement>('#mode-article')!;
    articleRadio.checked = true;
    articleRadio.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(
      () => document.querySelector<HTMLInputElement>('#title')?.value === 'Article Mode Title',
      'article mode extraction',
    );
    expect(document.querySelector<HTMLElement>('#selection-hint')?.hidden).toBe(false);

    document.querySelector<HTMLButtonElement>('#open-options')?.click();
    await waitFor(() => state.optionsOpened === 1, 'options open');
  });

  it('shows an actionable error for restricted pages and keeps settings reachable', async () => {
    const state: FakeChromeState = {
      createdTabs: [],
      injections: 0,
      optionsOpened: 0,
    };
    installChrome(state, { executeError: 'Cannot access a chrome:// URL' });
    await import('./popup');
    await waitFor(
      () => document.querySelector<HTMLElement>('#error-state')?.hidden === false,
      'error state',
    );
    expect(document.querySelector('#error-message')?.textContent).toContain(
      "Goosh can't read this page",
    );
    expect(document.querySelector<HTMLElement>('#clip-state')?.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('#loading-state')?.hidden).toBe(true);
    expect(state.injections).toBeGreaterThan(0);
    document.querySelector<HTMLButtonElement>('#error-settings-btn')?.click();
    await waitFor(() => state.optionsOpened === 1, 'error settings action');
  });

  it('explains oversized Save to Goosh payloads and suggests offline fallbacks', async () => {
    const state: FakeChromeState = {
      createdTabs: [],
      injections: 0,
      optionsOpened: 0,
    };
    installChrome(state);
    // 250,000 astral code points = 500,000 JS chars and ~1 MB UTF-8; without
    // compression its base64url payload exceeds the 1,000,000-character cap.
    const hugeMarkdown = '😀'.repeat(250_000);
    expect(hugeMarkdown.length).toBe(500_000);
    Object.defineProperty(globalThis, '__gooshExtractClip', {
      configurable: true,
      writable: true,
      value: () => ({
        ...baseExtraction,
        markdown: hugeMarkdown,
        charCount: hugeMarkdown.length,
      }),
    });
    vi.stubGlobal('CompressionStream', undefined);
    vi.stubGlobal('DecompressionStream', undefined);
    await import('./popup');
    await waitFor(
      () => document.querySelector<HTMLInputElement>('#title')?.value === 'Mock Article',
      'large clip extraction',
    );
    document.querySelector<HTMLButtonElement>('#save-btn')?.click();
    await waitFor(
      () =>
        document.querySelector<HTMLElement>('#status')?.dataset.tone === 'error',
      'size error status',
    );
    expect(state.createdTabs).toHaveLength(0);
    expect(document.querySelector('#status')?.textContent).toMatch(
      /too large.*Download \.md or Copy Markdown/i,
    );
  });
});
