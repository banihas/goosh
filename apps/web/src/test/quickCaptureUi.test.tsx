// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickCaptureForm } from '../components/QuickCapture';
import { QUICK_CAPTURE_DRAFT_KEY, type PreparedQuickCapture } from '../lib/quickCapture';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function setNativeValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

async function tick(ms = 0) {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    window.setTimeout(resolve, ms);
    await promise;
  });
}

describe('QuickCaptureForm', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mount = (props: {
    onSave?: (prepared: PreparedQuickCapture) => Promise<void>;
    onDismiss?: () => void;
    onSaved?: () => void;
    now?: () => number;
  }) => {
    const onSave = props.onSave ?? vi.fn(async (_prepared: PreparedQuickCapture) => undefined);
    const onDismiss = props.onDismiss ?? vi.fn();
    const onSaved = props.onSaved ?? vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(QuickCaptureForm, {
          onSave,
          onDismiss,
          onSaved,
          now: props.now ?? (() => new Date(2026, 0, 2, 3, 4).getTime()),
        }),
      );
    });
    return { onSave, onDismiss, onSaved };
  };

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    vi.useRealTimers();
  });

  it('validates empty input, saves with Ctrl/Cmd+Enter, shows Saved, clears draft and calls onSaved', async () => {
    const onSave = vi.fn(async (_prepared: PreparedQuickCapture) => undefined);
    const onSaved = vi.fn();
    const { onDismiss } = mount({ onSave, onSaved });
    const saveButton = () =>
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const title = container.querySelector<HTMLInputElement>('#quick-capture-title')!;
    const body = container.querySelector<HTMLTextAreaElement>('#quick-capture-body')!;
    const tags = container.querySelector<HTMLInputElement>('#quick-capture-tags')!;

    act(() => saveButton().click());
    await tick();
    expect(onSave).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Add a title or some text',
    );

    act(() => {
      setNativeValue(title, 'My quick note');
      setNativeValue(body, '# Body\n\nHello [[Target]]');
      setNativeValue(tags, 'ideas, reading ideas');
    });
    expect(window.localStorage.getItem(QUICK_CAPTURE_DRAFT_KEY)).toContain('My quick note');

    vi.useFakeTimers();
    act(() => {
      body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      title: 'My quick note',
      content: '# Body\n\nHello [[Target]]',
      tags: ['ideas', 'reading', 'quick-capture'],
    });
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Saved');
    expect(title.value).toBe('');
    expect(body.value).toBe('');
    expect(tags.value).toBe('');
    expect(window.localStorage.getItem(QUICK_CAPTURE_DRAFT_KEY)).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('keeps content and draft on save error and retries', async () => {
    const onSave = vi
      .fn<(prepared: PreparedQuickCapture) => Promise<void>>()
      .mockRejectedValueOnce(new Error('disk is unavailable'))
      .mockResolvedValueOnce(undefined);
    mount({ onSave });
    const title = container.querySelector<HTMLInputElement>('#quick-capture-title')!;
    const body = container.querySelector<HTMLTextAreaElement>('#quick-capture-body')!;
    act(() => {
      setNativeValue(title, 'Keep me');
      setNativeValue(body, 'Important text');
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    await tick();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'disk is unavailable',
    );
    expect(title.value).toBe('Keep me');
    expect(body.value).toBe('Important text');
    expect(window.localStorage.getItem(QUICK_CAPTURE_DRAFT_KEY)).toContain('Important text');
    const retry = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(retry.textContent).toBe('Try again');
    act(() => retry.click());
    await tick();
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Saved');
  });

  it('restores a saved draft and keeps the draft when dismissed with Escape', async () => {
    window.localStorage.setItem(
      QUICK_CAPTURE_DRAFT_KEY,
      JSON.stringify({ title: 'Draft title', body: 'Draft body', tags: 'draft' }),
    );
    const onDismiss = vi.fn();
    mount({ onDismiss });
    const title = container.querySelector<HTMLInputElement>('#quick-capture-title')!;
    const body = container.querySelector<HTMLTextAreaElement>('#quick-capture-body')!;
    const tags = container.querySelector<HTMLInputElement>('#quick-capture-tags')!;
    expect(title.value).toBe('Draft title');
    expect(body.value).toBe('Draft body');
    expect(tags.value).toBe('draft');

    act(() => {
      setNativeValue(body, 'Edited body');
    });
    act(() => {
      body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    const savedDraft = JSON.parse(
      window.localStorage.getItem(QUICK_CAPTURE_DRAFT_KEY) ?? '{}',
    ) as { title?: string; body?: string };
    expect(savedDraft.title).toBe('Draft title');
    expect(savedDraft.body).toBe('Edited body');
  });

  it('derives a title from the first body line when the title field is empty', async () => {
    const onSave = vi.fn(async (_prepared: PreparedQuickCapture) => undefined);
    mount({ onSave });
    const body = container.querySelector<HTMLTextAreaElement>('#quick-capture-body')!;
    act(() => setNativeValue(body, '## First heading\n\nRest of the note'));
    act(() => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    await tick();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      title: 'First heading',
      content: '## First heading\n\nRest of the note',
      tags: ['quick-capture'],
    });
  });
});
