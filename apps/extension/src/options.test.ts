// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTINGS_STORAGE_KEY } from './settings';

const optionsHtml = readFileSync('options.html', 'utf8');

function installOptionsDom(): void {
  const parsed = new DOMParser().parseFromString(optionsHtml, 'text/html');
  document.body.innerHTML = parsed.body.innerHTML;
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

describe('options controller', () => {
  const setCalls: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    vi.resetModules();
    setCalls.length = 0;
    installOptionsDom();
    vi.stubGlobal('chrome', {
      storage: {
        sync: {
          get: async () => ({
            [SETTINGS_STORAGE_KEY]: {
              gooshAppUrl: 'https://goosh.example.com/',
              defaultTags: ['reading', 'clip'],
              defaultMode: 'article',
            },
          }),
          set: async (items: Record<string, unknown>) => {
            setCalls.push(items);
          },
        },
        local: {
          get: async () => ({}),
          set: async () => undefined,
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads saved settings, validates URL/mode/tags, persists changes, and resets defaults', async () => {
    await import('./options');
    const urlInput = document.querySelector<HTMLInputElement>('#app-url')!;
    await waitFor(() => urlInput.value === 'https://goosh.example.com', 'initial load');
    expect(
      document.querySelector<HTMLInputElement>('#default-tags')?.value,
    ).toBe('reading, clip');
    expect(
      document.querySelector<HTMLInputElement>('#default-mode-article')?.checked,
    ).toBe(true);

    setNativeValue(urlInput, 'javascript:alert(1)');
    document
      .querySelector<HTMLButtonElement>('button[type="submit"]')
      ?.click();
    expect(document.querySelector('#status')?.textContent).toContain(
      'http:// or https://',
    );
    expect(setCalls).toHaveLength(0);

    setNativeValue(urlInput, 'goosh.local:8080/goosh/');
    setNativeValue(
      document.querySelector<HTMLInputElement>('#default-tags')!,
      'clip, #research, reading',
    );
    document
      .querySelector<HTMLInputElement>('#default-mode-selection')
      ?.click();
    document
      .querySelector<HTMLButtonElement>('button[type="submit"]')
      ?.click();
    await waitFor(() => setCalls.length === 1, 'settings save');
    expect(setCalls[0][SETTINGS_STORAGE_KEY]).toEqual({
      gooshAppUrl: 'https://goosh.local:8080/goosh',
      defaultTags: ['clip', 'research', 'reading'],
      defaultMode: 'selection',
    });
    await waitFor(
      () =>
        document.querySelector<HTMLElement>('#status')?.dataset.tone ===
        'success',
      'save success status',
    );
    expect(document.querySelector('#status')?.textContent).toBe('Settings saved.');

    document.querySelector<HTMLButtonElement>('#reset-btn')?.click();
    expect(urlInput.value).toBe('http://localhost:5173');
    expect(
      document.querySelector<HTMLInputElement>('#default-tags')?.value,
    ).toBe('');
    expect(
      document.querySelector<HTMLInputElement>('#default-mode-selection')?.checked,
    ).toBe(true);
    expect(document.querySelector('#status')?.textContent).toContain(
      'Defaults restored',
    );
  });
});
