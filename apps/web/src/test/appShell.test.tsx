// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '../types';
import { useAppStore } from '../state/store';
import App from '../App';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const initial = useAppStore.getState();

describe('App shell without the right-hand Document drawer', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mount = (ready: boolean, zenMode = false, path = '/library') => {
    useAppStore.setState({
      ...initial,
      ready,
      zenMode,
      init: async () => undefined,
      documents: [],
      details: null,
      settings: { ...DEFAULT_APP_SETTINGS },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    act(() => {
      mounted.render(
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          createElement(App),
        ),
      );
    });
    return container;
  };

  beforeEach(() => {
    HTMLElement.prototype.scrollTo = vi.fn();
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

  it('removes the Document drawer from the loading skeleton', () => {
    const view = mount(false);
    expect(view.querySelector('.skeleton-right-panel')).toBeNull();
    expect(view.querySelectorAll('.skeleton-workspace .skeleton-panel')).toHaveLength(2);
  });

  it('renders only the sidebar and main column, with no reserved right column', () => {
    const view = mount(true);
    const workspace = view.querySelector('.workspace');
    expect(workspace?.querySelector('.sidebar')).toBeTruthy();
    expect(workspace?.querySelector('.main-panel')).toBeTruthy();
    expect(view.querySelector('.right-panel')).toBeNull();
    expect(workspace?.children).toHaveLength(2);
  });

  it('flags Zen mode on the app shell so non-content chrome hides', () => {
    const view = mount(true, true, '/reader/b1');
    expect(view.querySelector('.app')?.getAttribute('data-zen')).toBe('true');
  });

  it('adds a Progress entry to the sidebar navigation', () => {
    const view = mount(true, false, '/library');
    const link = view.querySelector<HTMLAnchorElement>(
      'nav[aria-label="Primary"] a[href="/progress"]',
    );
    expect(link?.textContent).toContain('Progress');
    expect(link?.getAttribute('aria-label')).toBe('Progress');
  });

  it('adds a Search entry to the sidebar navigation', () => {
    const view = mount(true, false, '/library');
    const link = view.querySelector<HTMLAnchorElement>(
      'nav[aria-label="Primary"] a[href="/search"]',
    );
    expect(link?.textContent).toContain('Search');
    expect(link?.getAttribute('aria-label')).toBe('Search');
  });
});
