// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  type Document,
  type NarrationState,
} from '../types';
import { useAppStore } from '../state/store';
import { PlayerBar } from '../components/PlayerBar';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function bookFixture(): Document {
  return {
    id: 'b1',
    format: 'pdf',
    title: 'Database Internals',
    author: 'Alex Petrov',
    fileName: 'database-internals.pdf',
    contentHash: 'hash-b1',
    pageCount: 400,
    coverDataUrl: null,
    description: 'A book about storage engines.',
    tags: [],
    collection: null,
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
  };
}

const initial = useAppStore.getState();

function setNarration(overrides: Partial<NarrationState>) {
  useAppStore.setState({
    documents: [bookFixture()],
    details: null,
    queue: [],
    selectedDocumentId: 'b1',
    settings: { ...DEFAULT_APP_SETTINGS, activeDocumentId: 'b1' },
    narration: {
      ...initial.narration,
      ...overrides,
    },
  });
}

describe('PlayerBar', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mount = () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    act(() => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/library'] },
          createElement(PlayerBar),
        ),
      );
    });
    return container;
  };

  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.removeAttribute('open');
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'open', {
      configurable: true,
      get(this: HTMLDialogElement) {
        return this.hasAttribute('open');
      },
      set(this: HTMLDialogElement, value: boolean) {
        if (value) this.setAttribute('open', '');
        else this.removeAttribute('open');
      },
    });
    useAppStore.setState(initial, true);
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState(initial, true);
  });

  it('shows whole-book percentage in the subtitle, updates live, and never shows a sentence count', () => {
    setNarration({
      supported: true,
      configured: true,
      statusMessage: 'OpenRouter · online',
      documentId: 'b1',
      bookTitle: 'Database Internals',
      chapterId: 'c2',
      chapterTitle: '2. B-Tree Basics',
      sentenceIndex: 57,
      sentenceCount: 100,
      unitIndex: 57,
      unitCount: 100,
      speakingVoiceLabel: null,
      providerId: 'openrouter',
      status: 'playing',
      voiceModelLabel: 'OpenAI · Alloy',
    });
    const view = mount();
    const subtitle = () =>
      view.querySelector('.player-subtitle')?.textContent ?? '';

    expect(subtitle()).toBe('2. B-Tree Basics · 58% of book');
    expect(view.textContent).not.toContain('Sentence 58');

    act(() => {
      useAppStore.setState({
        narration: {
          ...useAppStore.getState().narration,
          chapterId: 'c3',
          chapterTitle: '3. File Formats',
          sentenceIndex: 99,
          sentenceCount: 100,
          unitIndex: 99,
          unitCount: 100,
        },
      });
    });
    expect(subtitle()).toBe('3. File Formats · 100% of book');
    expect(view.textContent).not.toContain('Sentence 100');
  });

  it('removes the provider chip from the player bar and opens voice-source info from More', async () => {
    setNarration({
      supported: true,
      configured: true,
      statusMessage: 'OpenRouter · online',
      documentId: 'b1',
      bookTitle: 'Database Internals',
      chapterId: 'c2',
      chapterTitle: '2. B-Tree Basics',
      sentenceIndex: 57,
      sentenceCount: 100,
      providerId: 'openrouter',
      status: 'paused',
      voiceModelLabel: 'OpenAI · Alloy',
    });
    const view = mount();

    expect(view.querySelector('.voice-chip')).toBeNull();
    expect(view.querySelector('.player-right .voice-chip')).toBeNull();
    expect(view.querySelector('.player-right')?.textContent).not.toContain(
      'OpenRouter',
    );
    expect(
      view.querySelector('button[aria-label^="Voice source"]'),
    ).toBeNull();

    const more = view.querySelector<HTMLButtonElement>(
      'button[aria-label="More player options"]',
    );
    expect(more).toBeTruthy();
    await act(async () => {
      more?.click();
      await Promise.resolve();
    });
    const menu = document.body.querySelector('[role="menu"]');
    expect(menu).toBeTruthy();
    expect(menu?.textContent).toContain('Voice source: OpenRouter · online');
    const voiceItem = Array.from(
      menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    ).find((item) => item.textContent?.includes('Voice source'));
    expect(voiceItem).toBeTruthy();

    await act(async () => {
      voiceItem?.click();
      await Promise.resolve();
    });
    const dialog = document.body.querySelector('dialog[open]');
    expect(dialog).toBeTruthy();
    expect(dialog?.textContent).toContain('OpenRouter · online');
    expect(dialog?.textContent).toContain('Current voice: OpenAI · Alloy');
    expect(dialog?.textContent).toContain(
      'Sends the current passage to OpenRouter using your API key.',
    );
  });

  it('keeps not-configured voice-source status reachable from More', async () => {
    setNarration({
      supported: true,
      configured: false,
      statusMessage:
        "OpenRouter isn't configured. Add an API key in Settings → Speech.",
      documentId: 'b1',
      bookTitle: 'Database Internals',
      providerId: 'openrouter',
      status: 'idle',
    });
    const view = mount();
    expect(view.querySelector('.voice-chip')).toBeNull();

    const more = view.querySelector<HTMLButtonElement>(
      'button[aria-label="More player options"]',
    );
    await act(async () => {
      more?.click();
      await Promise.resolve();
    });
    const menu = document.body.querySelector('[role="menu"]');
    expect(menu?.textContent).toContain('Voice source: Not configured');
    const voiceItem = Array.from(
      menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    ).find((item) => item.textContent?.includes('Voice source'));
    await act(async () => {
      voiceItem?.click();
      await Promise.resolve();
    });
    const dialog = document.body.querySelector('dialog[open]');
    expect(dialog?.textContent).toContain('Voice source not configured');
    expect(dialog?.textContent).toContain(
      "OpenRouter isn't configured. Add an API key in Settings → Speech.",
    );
    expect(dialog?.textContent).not.toContain('Current voice:');
  });
});
