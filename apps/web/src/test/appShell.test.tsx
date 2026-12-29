// @vitest-environment jsdom
import 'fake-indexeddb/auto';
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
      syncUi: {
        ...initial.syncUi,
        configured: false,
        hostedCloud: false,
        askSelfHosted: false,
        signedIn: false,
        loading: false,
        entitlementLoading: false,
        email: null,
        entitlement: null,
      },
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

  it('keeps Search in the primary sidebar navigation', () => {
    const view = mount(true, false, '/library');
    const link = view.querySelector<HTMLAnchorElement>(
      'nav[aria-label="Primary"] a[href="/search"]',
    );
    expect(link?.textContent).toContain('Search');
    expect(link?.getAttribute('aria-label')).toBe('Search');
  });

  it('keeps only Home, Library and Search in the primary sidebar navigation', () => {
    const view = mount(true, false, '/library');
    const links = Array.from(
      view.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Primary"] a'),
    );
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/',
      '/library',
      '/search',
    ]);
    expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
      'Home',
      'Library',
      'Search',
    ]);
  });

  it('puts secondary destinations under the More destinations menu', () => {
    const view = mount(true, false, '/library');
    const more = view.querySelector<HTMLButtonElement>(
      'button[aria-label="More destinations"]',
    );
    expect(more).toBeTruthy();
    expect(more?.getAttribute('aria-haspopup')).toBe('menu');
    act(() => more?.click());
    const items = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[role="menu"][aria-label="More destinations"] [role="menuitem"]',
      ),
    );
    expect(items.map((item) => item.textContent)).toEqual([
      'Retrieve',
      'Publish',
      'Workspaces',
      'Rooms',
      'Reading queue',
      'Collections',
      'Review',
    ]);
  });

  it('renders Progress as a tab within Home and keeps /progress working', async () => {
    const view = mount(true, false, '/progress');
    const tabs = Array.from(
      view.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]'),
    );
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Home', 'Progress']);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('false');
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    expect(view.textContent).toContain('Progress');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  });

  it('renders the collapse toggle first in the header for expanded and collapsed states', () => {
    const view = mount(true, false, '/library');
    const expanded = Array.from(
      view.querySelectorAll('.sidebar-header-actions > *'),
    );
    expect(expanded.map((item) => item.getAttribute('aria-label'))).toEqual([
      'Collapse sidebar',
      'New note',
      'Import & capture',
    ]);
    act(() => {
      useAppStore.setState({
        settings: { ...DEFAULT_APP_SETTINGS, sidebarCollapsed: true },
      });
    });
    const collapsed = Array.from(
      view.querySelectorAll('.sidebar-header-actions > *'),
    );
    expect(collapsed.map((item) => item.getAttribute('aria-label'))).toEqual([
      'Expand sidebar',
      'New note',
      'Import & capture',
    ]);
  });
});
