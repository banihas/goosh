// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document } from '../types';
import { QuickCaptureStandalone } from '../components/QuickCapture';
import {
  emitQuickCaptureSaved,
  quickCaptureHideNative,
} from '../lib/platform';
import { saveQuickCapturePrepared } from '../lib/quickCapture';

vi.mock('../lib/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/platform')>();
  return {
    ...actual,
    isTauriRuntime: () => true,
    quickCaptureHideNative: vi.fn(async () => undefined),
    emitQuickCaptureSaved: vi.fn(),
  };
});

vi.mock('../lib/quickCapture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/quickCapture')>();
  return {
    ...actual,
    saveQuickCapturePrepared: vi.fn(async (prepared: { title: string }) => ({
      document: { id: 'note_saved', title: prepared.title } as Document,
      title: prepared.title,
      documentId: 'note_saved',
    })),
  };
});

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}


describe('QuickCaptureStandalone bridge', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    vi.mocked(emitQuickCaptureSaved).mockClear();
    vi.mocked(quickCaptureHideNative).mockClear();
    vi.mocked(saveQuickCapturePrepared).mockClear();
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
  });

  it('saves through the capture bridge, notifies the main window, and hides after Saved', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(QuickCaptureStandalone));
    });
    expect(container.querySelector('h1')?.textContent).toBe('Quick capture');
    const body = container.querySelector<HTMLTextAreaElement>('#quick-capture-body')!;
    const title = container.querySelector<HTMLInputElement>('#quick-capture-title')!;
    act(() => {
      setNativeValue(title, 'Standalone note');
      setNativeValue(body, 'Captured offline from the desktop window.');
    });
    vi.useFakeTimers();
    act(() => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(saveQuickCapturePrepared).toHaveBeenCalledTimes(1);
    expect(vi.mocked(saveQuickCapturePrepared).mock.calls[0][0]).toMatchObject({
      title: 'Standalone note',
      content: 'Captured offline from the desktop window.',
      tags: ['quick-capture'],
    });
    expect(emitQuickCaptureSaved).toHaveBeenCalledWith('note_saved');
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Saved');
    expect(quickCaptureHideNative).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(quickCaptureHideNative).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('hides the window on Escape and keeps the draft', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(QuickCaptureStandalone));
    });
    const body = container.querySelector<HTMLTextAreaElement>('#quick-capture-body')!;
    act(() => setNativeValue(body, 'Unfinished draft'));
    act(() => {
      body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(quickCaptureHideNative).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('goosh.quickCaptureDraft.v1')).toContain(
      'Unfinished draft',
    );
    expect(saveQuickCapturePrepared).not.toHaveBeenCalled();
  });
});
