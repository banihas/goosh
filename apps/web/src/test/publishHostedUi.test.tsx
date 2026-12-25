// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document } from '../types';
import { DEFAULT_APP_SETTINGS } from '../types';
import { useAppStore } from '../state/store';
import { resetGooshDb } from '../lib/storage';
import { PublishPage } from '../pages/PublishPage';
import {
  HostedPublishingException,
  type HostedMemberLink,
  type HostedPublication,
  type HostedPublishRequest,
  type HostedPublishResult,
  type HostedPublishingGateway,
  type HostedUnpublishResult,
  type HostedUpdateRequest,
} from '../lib/publish/hosted';
import {
  resetHostedPublishingSyncForTests,
  setHostedPublishingGatewayForTests,
} from '../lib/publish/hostedSync';
import type { EntitlementSummary } from '../lib/sync/entitlement';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const PUB_ID = '77777777-7777-4777-8777-777777777777';

const SYNC_ENTITLEMENT: EntitlementSummary = {
  hosted: true,
  tier: 'sync',
  status: 'active',
  syncEnabled: true,
  askEnabled: false,
  currentPeriodEnd: null,
  graceUntil: null,
  canceledAt: null,
  hasBillingAccount: true,
  hasSubscription: true,
  updatedAt: NOW,
};

const FREE_ENTITLEMENT: EntitlementSummary = {
  ...SYNC_ENTITLEMENT,
  tier: 'free',
  syncEnabled: false,
  hasBillingAccount: false,
  hasSubscription: false,
};

function makeDoc(
  id: string,
  title: string,
  content: string,
  overrides: Partial<Document> = {},
): Document {
  return {
    id,
    format: 'markdown',
    title,
    author: 'Ada Reader',
    fileName: `${id}.md`,
    contentHash: `hash-${id}`,
    pageCount: 0,
    coverDataUrl: null,
    description: '',
    tags: ['notes'],
    collection: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: content.length,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: false,
    content,
    ...overrides,
  };
}

const ALPHA = makeDoc('note-alpha', 'Alpha Note', '# Alpha Note\n\nAlpha body text.');
const BETA = makeDoc('note-beta', 'Beta Note', '# Beta Note\n\nBeta body text.');
const SECRET = makeDoc('note-secret', 'Secret Doc', '# Secret Doc\n\nTOP SECRET UNEXPORTED text.');

function makePublication(overrides: Partial<HostedPublication> = {}): HostedPublication {
  const id = overrides.id ?? PUB_ID;
  const slug = overrides.slug ?? 'hosted-alpha';
  const activeVersion = overrides.activeVersion ?? 2;
  const versions = overrides.versions ?? [
    { version: 2, fileCount: 6, totalBytes: 2400, createdAt: NOW, active: true },
    { version: 1, fileCount: 4, totalBytes: 1200, createdAt: NOW - 3600_000, active: false },
  ];
  const effectiveVersions = versions.map((version) => ({
    ...version,
    active: version.version === activeVersion,
  }));
  return {
    id,
    workspaceId: '44444444-4444-4444-8444-444444444444',
    slug,
    title: 'Hosted Alpha',
    description: 'Selected notes',
    visibility: 'public',
    activeVersion,
    dirty: false,
    dirtyAt: null,
    lastBuiltAt: NOW,
    createdAt: NOW - 3600_000,
    updatedAt: NOW,
    publicUrl: `https://project.supabase.test/functions/v1/pub-site/${slug}/`,
    publicPath: `/functions/v1/pub-site/${slug}/`,
    hasPassword: false,
    sourceDocumentIds: ['note-alpha'],
    sourceCollectionIds: [],
    sourceTitle: 'Hosted Alpha',
    sourceDescription: 'Selected notes',
    versions: effectiveVersions,
    ...overrides,
  };
}

function clonePublication(publication: HostedPublication): HostedPublication {
  return {
    ...publication,
    sourceDocumentIds: [...publication.sourceDocumentIds],
    sourceCollectionIds: [...publication.sourceCollectionIds],
    versions: publication.versions.map((version) => ({ ...version })),
  };
}

class UiFakeGateway implements HostedPublishingGateway {
  publications: HostedPublication[];
  listCalls = 0;
  publishCalls: HostedPublishRequest[] = [];
  rebuildCalls: HostedPublishRequest[] = [];
  updateCalls: HostedUpdateRequest[] = [];
  rollbackCalls: Array<{ publicationId: string; version: number }> = [];
  unpublishCalls: string[] = [];
  memberLinkCalls: string[] = [];
  publishError: unknown = null;
  rebuildError: unknown = null;
  updateError: unknown = null;
  rollbackError: unknown = null;
  unpublishError: unknown = null;
  memberLinkError: unknown = null;

  constructor(publications: HostedPublication[] = []) {
    this.publications = publications;
  }

  async list(): Promise<HostedPublication[]> {
    this.listCalls += 1;
    return this.publications.map(clonePublication);
  }

  async publish(request: HostedPublishRequest): Promise<HostedPublishResult> {
    this.publishCalls.push(request);
    if (this.publishError) throw this.publishError;
    const id = request.publicationId ?? PUB_ID;
    const slug = request.slug ?? 'generated-slug';
    const publication = makePublication({
      id,
      slug,
      title: request.title,
      description: request.description ?? '',
      visibility: request.visibility,
      activeVersion: 1,
      dirty: false,
      hasPassword: request.visibility === 'password' && Boolean(request.password),
      sourceDocumentIds: request.sourceDocumentIds ?? request.snapshot.sourceDocumentIds ?? [],
      sourceCollectionIds: request.sourceCollectionIds ?? request.snapshot.sourceCollectionIds ?? [],
      sourceTitle: request.snapshot.siteTitle,
      sourceDescription: request.snapshot.description,
      versions: [
        {
          version: 1,
          fileCount: request.snapshot.files.length,
          totalBytes: request.snapshot.files.reduce((sum, file) => sum + file.data.length, 0),
          createdAt: NOW,
          active: true,
        },
      ],
    });
    this.publications = [publication, ...this.publications.filter((item) => item.id !== id)];
    return {
      publication: clonePublication(publication),
      version: 1,
      publicUrl: publication.publicUrl,
      publicPath: publication.publicPath,
      slug,
    };
  }

  async rebuild(
    request: HostedPublishRequest & { publicationId: string },
  ): Promise<HostedPublishResult> {
    this.rebuildCalls.push(request);
    if (this.rebuildError) throw this.rebuildError;
    const index = this.publications.findIndex((item) => item.id === request.publicationId);
    if (index < 0) throw new HostedPublishingException('Not found', 'not_found', 404);
    const current = this.publications[index];
    const nextVersion = current.activeVersion + 1;
    const updated = makePublication({
      ...current,
      activeVersion: nextVersion,
      dirty: false,
      dirtyAt: null,
      lastBuiltAt: NOW,
      updatedAt: NOW,
      versions: [
        {
          version: nextVersion,
          fileCount: request.snapshot.files.length,
          totalBytes: request.snapshot.files.reduce((sum, file) => sum + file.data.length, 0),
          createdAt: NOW,
          active: true,
        },
        ...current.versions.map((version) => ({ ...version, active: false })),
      ],
    });
    this.publications[index] = updated;
    return {
      publication: clonePublication(updated),
      version: nextVersion,
      publicUrl: updated.publicUrl,
      publicPath: updated.publicPath,
      slug: updated.slug,
    };
  }

  async update(request: HostedUpdateRequest): Promise<HostedPublishResult> {
    this.updateCalls.push(request);
    if (this.updateError) throw this.updateError;
    const index = this.publications.findIndex((item) => item.id === request.publicationId);
    if (index < 0) throw new HostedPublishingException('Not found', 'not_found', 404);
    const current = this.publications[index];
    const visibility = request.visibility ?? current.visibility;
    const hasPassword =
      visibility === 'password' ? Boolean(request.password) || current.hasPassword : false;
    const updated: HostedPublication = {
      ...clonePublication(current),
      visibility,
      hasPassword,
      title: request.title ?? current.title,
      description: request.description ?? current.description,
      slug: request.slug ?? current.slug,
      publicUrl: `https://project.supabase.test/functions/v1/pub-site/${request.slug ?? current.slug}/`,
      updatedAt: NOW,
    };
    this.publications[index] = updated;
    return {
      publication: clonePublication(updated),
      version: updated.activeVersion,
      publicUrl: updated.publicUrl,
      publicPath: updated.publicPath,
      slug: updated.slug,
    };
  }

  async rollback(publicationId: string, version: number): Promise<HostedPublishResult> {
    this.rollbackCalls.push({ publicationId, version });
    if (this.rollbackError) throw this.rollbackError;
    const index = this.publications.findIndex((item) => item.id === publicationId);
    if (index < 0) throw new HostedPublishingException('Not found', 'not_found', 404);
    const current = this.publications[index];
    const target = current.versions.find((item) => item.version === version);
    if (!target) throw new HostedPublishingException('Missing', 'not_found', 404);
    const updated = makePublication({
      ...current,
      activeVersion: version,
      versions: current.versions.map((item) => ({
        ...item,
        active: item.version === version,
      })),
    });
    this.publications[index] = updated;
    return {
      publication: clonePublication(updated),
      version,
      publicUrl: updated.publicUrl,
      publicPath: updated.publicPath,
      slug: updated.slug,
    };
  }

  async unpublish(publicationId: string): Promise<HostedUnpublishResult> {
    this.unpublishCalls.push(publicationId);
    if (this.unpublishError) throw this.unpublishError;
    const before = this.publications.length;
    this.publications = this.publications.filter((item) => item.id !== publicationId);
    return { publicationId, removed: this.publications.length !== before };
  }

  async memberLink(publicationId: string): Promise<HostedMemberLink> {
    this.memberLinkCalls.push(publicationId);
    if (this.memberLinkError) throw this.memberLinkError;
    const publication = this.publications.find((item) => item.id === publicationId);
    const slug = publication?.slug ?? 'hosted';
    return {
      url: `https://project.supabase.test/functions/v1/pub-site/${slug}/?member_token=member-token`,
      token: 'member-token',
      expiresAt: NOW + 86_400_000,
      ttlSeconds: 86400,
    };
  }
}

describe('PublishPage hosted web UI', () => {
  const initial = useAppStore.getState();
  let container: HTMLDivElement;
  let root: Root | null = null;
  let clipboardCalls: string[] = [];
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  function syncUiFor(mode: 'available' | 'unconfigured' | 'signed-out' | 'upgrade' | 'self-host') {
    if (mode === 'unconfigured') {
      return {
        ...initial.syncUi,
        configured: false,
        signedIn: false,
        hostedCloud: false,
        entitlement: null,
      };
    }
    if (mode === 'signed-out') {
      return {
        ...initial.syncUi,
        configured: true,
        hostedCloud: true,
        signedIn: false,
        entitlement: null,
      };
    }
    if (mode === 'upgrade') {
      return {
        ...initial.syncUi,
        configured: true,
        hostedCloud: true,
        signedIn: true,
        entitlement: FREE_ENTITLEMENT,
      };
    }
    if (mode === 'self-host') {
      return {
        ...initial.syncUi,
        configured: true,
        hostedCloud: false,
        signedIn: true,
        entitlement: null,
      };
    }
    return {
      ...initial.syncUi,
      configured: true,
      signedIn: true,
      hostedCloud: true,
      entitlement: SYNC_ENTITLEMENT,
    };
  }

  function renderPage(
    documents: Document[],
    options: {
      mode?: 'available' | 'unconfigured' | 'signed-out' | 'upgrade' | 'self-host';
      tab?: 'static' | 'hosted';
    } = {},
  ) {
    if (root) {
      const previous = root;
      root = null;
      act(() => previous.unmount());
      container?.remove();
    }
    useAppStore.setState({
      ...initial,
      ready: true,
      documents,
      collections: [],
      collectionDocuments: [],
      details: null,
      settings: { ...DEFAULT_APP_SETTINGS },
      queue: [],
      toasts: [],
      zenMode: false,
      syncUi: syncUiFor(options.mode ?? 'available'),
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/publish'] },
          createElement(PublishPage),
        ),
      );
    });
    if (options.tab === 'hosted') {
      click(buttonByRole('tab', /Hosted web/));
    }
  }

  function text(): string {
    return container.textContent ?? '';
  }

  function buttonByText(pattern: RegExp | string, scope: ParentNode = container): HTMLButtonElement {
    const buttons = [...scope.querySelectorAll<HTMLButtonElement>('button')];
    const button = buttons.find((candidate) => {
      const copy = `${candidate.textContent ?? ''} ${candidate.getAttribute('aria-label') ?? ''}`;
      return typeof pattern === 'string' ? copy.includes(pattern) : pattern.test(copy);
    });
    if (!button) throw new Error(`Button not found: ${String(pattern)}`);
    return button;
  }

  function buttonByRole(role: string, pattern?: RegExp): HTMLButtonElement {
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
    const button = buttons.find((candidate) => {
      if (candidate.getAttribute('role') !== role) return false;
      return pattern ? pattern.test(candidate.textContent ?? '') : true;
    });
    if (!button) throw new Error(`Role button not found: ${role}`);
    return button;
  }

  function checkboxFor(labelText: string): HTMLInputElement {
    const labels = [...container.querySelectorAll<HTMLLabelElement>('label.publish-check')];
    const label = labels.find((candidate) => candidate.textContent?.includes(labelText));
    if (!label) throw new Error(`Checkbox not found: ${labelText}`);
    const input = label.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!input) throw new Error(`Checkbox input missing: ${labelText}`);
    return input;
  }

  function click(element: HTMLElement) {
    act(() => {
      element.click();
    });
  }

  async function setInputValue(
    input: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) {
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function setSelectValue(select: HTMLSelectElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(select, value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
    await vi.waitFor(
      () => {
        if (!predicate()) throw new Error('waiting for UI state');
      },
      { timeout: timeoutMs, interval: 5 },
    );
  }

  beforeEach(async () => {
    await resetGooshDb();
    resetHostedPublishingSyncForTests();
    useAppStore.setState(initial, true);
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new Event('close'));
      },
    });
    clipboardCalls = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (value: string) => {
          clipboardCalls.push(value);
        }),
      },
    });
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState(initial, true);
    resetHostedPublishingSyncForTests();
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as unknown as Record<string, unknown>).clipboard;
  });

  afterAll(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: originalShowModal,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: originalClose,
    });
  });

  it('shows concise gating for unconfigured, signed-out, and unentitled accounts while static export stays usable', () => {
    const gateway = new UiFakeGateway();
    setHostedPublishingGatewayForTests(gateway);
    renderPage([ALPHA], { mode: 'unconfigured', tab: 'hosted' });
    expect(text()).toContain('Hosted web publishing needs an optional Supabase backend');
    expect(text()).toContain('Local static export stays free');
    expect(container.querySelector('a[href="/settings?section=sync"]')).toBeNull();
    expect(text()).not.toContain('Publish to web');
    expect(gateway.listCalls).toBe(0);

    renderPage([ALPHA], { mode: 'signed-out', tab: 'hosted' });
    expect(text()).toContain('Sign in under Sync & Account');
    const signInLink = container.querySelector<HTMLAnchorElement>(
      'a[href="/settings?section=sync"]',
    );
    expect(signInLink?.textContent).toContain('Sign in to publish');
    expect(gateway.listCalls).toBe(0);

    renderPage([ALPHA], { mode: 'upgrade', tab: 'hosted' });
    expect(text()).toContain('included with Goosh Sync and Goosh Ask');
    expect(text()).toContain('Local static export stays free');
    const upgradeLink = container.querySelector<HTMLAnchorElement>(
      'a[href="/settings?section=account"]',
    );
    expect(upgradeLink?.textContent).toContain('See plans');

    // Static export tab stays fully usable when hosting is unavailable.
    renderPage([ALPHA], { mode: 'signed-out', tab: 'static' });
    click(checkboxFor('Alpha Note'));
    expect(buttonByText('Preview').disabled).toBe(false);
    expect(buttonByText('Download ZIP').disabled).toBe(false);
    expect(text()).toContain('Everything runs on this device');

    // Even with an empty library, the hosted tab explains how to sign in.
    renderPage([], { mode: 'signed-out', tab: 'hosted' });
    expect(container.querySelector('.publish-layout')).toBeNull();
    expect(text()).toContain('Sign in under Sync & Account');
    expect(
      container.querySelector<HTMLAnchorElement>('a[href="/settings?section=sync"]')
        ?.textContent,
    ).toContain('Sign in to publish');
  });

  it('enables self-hosted publishing for any signed-in user without billing', () => {
    const gateway = new UiFakeGateway();
    setHostedPublishingGatewayForTests(gateway);
    renderPage([ALPHA], { mode: 'self-host', tab: 'hosted' });
    expect(text()).toContain('Hosted web publishing is available on this self-hosted backend');
    expect(buttonByText(/Publish to web/).disabled).toBe(true); // nothing selected
    click(checkboxFor('Alpha Note'));
    expect(buttonByText(/Publish to web/).disabled).toBe(false);
  });

  it('builds preview and publish payloads from only the selected documents, then shows the live URL', async () => {
    const gateway = new UiFakeGateway();
    setHostedPublishingGatewayForTests(gateway);
    renderPage([ALPHA, BETA, SECRET], { tab: 'hosted' });
    click(checkboxFor('Alpha Note'));
    const titleInput = container.querySelector<HTMLInputElement>('#publish-site-title')!;
    await setInputValue(titleInput, 'Hosted Alpha');
    const descInput = container.querySelector<HTMLTextAreaElement>('#publish-site-description')!;
    await setInputValue(descInput, 'Only alpha');
    const slugInput = container.querySelector<HTMLInputElement>('#hosted-slug')!;
    await setInputValue(slugInput, 'hosted-alpha');
    const visibility = container.querySelector<HTMLSelectElement>('#hosted-visibility')!;
    expect(visibility.querySelector('option[value="public"]')?.textContent).toBe(
      'Public — anyone with link & search engines',
    );
    expect(visibility.querySelector('option[value="unlisted"]')?.textContent).toBe(
      'Unlisted — anyone with link, hidden from search engines',
    );
    expect(visibility.querySelector('option[value="password"]')?.textContent).toBe(
      'Password protected',
    );
    expect(visibility.querySelector('option[value="members"]')?.textContent).toBe(
      'Workspace members only',
    );
    expect(text()).toContain(
      'Only the selected rendered pages and images are uploaded to your Goosh workspace',
    );
    expect(text()).toContain('Original files, highlights, settings, and unselected items are not uploaded');
    await setSelectValue(visibility, 'public');

    click(buttonByText('Preview'));
    await waitFor(() => container.querySelector('iframe.publish-preview-frame') !== null);
    const iframe = container.querySelector<HTMLIFrameElement>('iframe.publish-preview-frame')!;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    const doc = iframe.getAttribute('srcdoc') ?? '';
    expect(doc).toContain('Alpha Note');
    expect(doc).toContain('pages/alpha-note.html');
    expect(doc).not.toContain('Beta Note');
    expect(doc).not.toContain('TOP SECRET');
    click(buttonByText('Close preview'));

    click(buttonByText('Publish to web'));
    await waitFor(() => gateway.publishCalls.length === 1);
    const request = gateway.publishCalls[0];
    expect(request.title).toBe('Hosted Alpha');
    expect(request.description).toBe('Only alpha');
    expect(request.slug).toBe('hosted-alpha');
    expect(request.visibility).toBe('public');
    expect(request.password).toBeUndefined();
    expect(request.sourceDocumentIds).toEqual(['note-alpha']);
    expect(request.sourceCollectionIds).toEqual([]);
    const serialized = JSON.stringify(request);
    expect(serialized).toContain('Alpha body text.');
    expect(serialized).not.toContain('Beta body text.');
    expect(serialized).not.toContain('TOP SECRET');
    expect(request.snapshot.manifest.files.every((file) => file.path !== 'pages/beta-note.html')).toBe(
      true,
    );
    await waitFor(() => text().includes('Published Hosted Alpha'));
    const liveLink = container.querySelector<HTMLAnchorElement>(
      'a[href="https://project.supabase.test/functions/v1/pub-site/hosted-alpha/"]',
    );
    expect(liveLink?.textContent).toBe(
      'https://project.supabase.test/functions/v1/pub-site/hosted-alpha/',
    );
    expect(liveLink?.getAttribute('target')).toBe('_blank');
    expect(liveLink?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector<HTMLInputElement>('#hosted-slug')?.value).toBe('');
  });

  it('requires a password for password-protected publishing, never echoes it, and clears it after success', async () => {
    const gateway = new UiFakeGateway();
    setHostedPublishingGatewayForTests(gateway);
    renderPage([ALPHA], { tab: 'hosted' });
    click(checkboxFor('Alpha Note'));
    await setInputValue(container.querySelector<HTMLInputElement>('#publish-site-title')!, 'Hosted Alpha');
    const visibility = container.querySelector<HTMLSelectElement>('#hosted-visibility')!;
    await setSelectValue(visibility, 'password');
    const passwordInput = container.querySelector<HTMLInputElement>('#hosted-password')!;
    expect(passwordInput.type).toBe('password');
    expect(passwordInput.required).toBe(true);
    expect(text()).toContain('Visitors must enter a password');
    click(buttonByText('Publish to web'));
    expect(gateway.publishCalls).toHaveLength(0);
    expect(container.querySelector('.publish-error')?.textContent).toContain(
      'Enter a password (8–72 characters)',
    );
    await setInputValue(passwordInput, 'short');
    click(buttonByText('Publish to web'));
    expect(gateway.publishCalls).toHaveLength(0);
    expect(container.querySelector('.publish-error')?.textContent).toContain(
      'Passwords must be 8–72 characters',
    );
    const password = 'correct horse battery';
    await setInputValue(passwordInput, password);
    click(buttonByText('Publish to web'));
    await waitFor(() => gateway.publishCalls.length === 1);
    expect(gateway.publishCalls[0].visibility).toBe('password');
    expect(gateway.publishCalls[0].password).toBe(password);
    expect(gateway.publishCalls[0].slug).toBeUndefined();
    await waitFor(() => text().includes('Published Hosted Alpha'));
    expect(container.querySelector<HTMLInputElement>('#hosted-password')?.value).toBe('');
    expect(text()).not.toContain(password);
    expect(text()).toContain('Password required');
  });

  it('surfaces publish errors and validation failures without losing the selection', async () => {
    const gateway = new UiFakeGateway();
    gateway.publishError = new HostedPublishingException('', 'slug_taken', 409);
    setHostedPublishingGatewayForTests(gateway);
    renderPage([ALPHA], { tab: 'hosted' });
    click(checkboxFor('Alpha Note'));
    await setInputValue(container.querySelector<HTMLInputElement>('#hosted-slug')!, 'taken');
    click(buttonByText('Publish to web'));
    await waitFor(() => container.querySelector('.publish-error') !== null);
    expect(container.querySelector('.publish-error')?.textContent).toContain(
      'already in use',
    );
    expect(checkboxFor('Alpha Note').checked).toBe(true);
    expect(container.querySelector<HTMLInputElement>('#hosted-slug')?.value).toBe('taken');
  });

  it('lists publications, copies/opens URLs, edits visibility/password, manages versions/rollback, and unpublishes with confirmation', async () => {
    const gateway = new UiFakeGateway([
      makePublication({
        visibility: 'members',
        versions: [
          { version: 2, fileCount: 6, totalBytes: 2400, createdAt: NOW, active: true },
          { version: 1, fileCount: 4, totalBytes: 1200, createdAt: NOW - 3600_000, active: false },
        ],
      }),
    ]);
    setHostedPublishingGatewayForTests(gateway);
    renderPage([ALPHA], { tab: 'hosted' });
    await waitFor(() => text().includes('Hosted Alpha'));

    // Full URL is clickable + copyable.
    const row = container.querySelector<HTMLLIElement>('.publish-hosted-item')!;
    expect(row.querySelector('.publish-visibility-badge')?.textContent).toBe('Members');
    expect(row.textContent).toContain('Version 2');
    const copyUrlButton = buttonByText('Copy URL', row);
    click(copyUrlButton);
    await waitFor(() => clipboardCalls.includes(
      'https://project.supabase.test/functions/v1/pub-site/hosted-alpha/',
    ));
    await waitFor(() => Boolean(buttonByText('Copied', row)));
    const openLinks = [...row.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(
      (anchor) => anchor.textContent === 'Open',
    );
    expect(openLinks[0]?.getAttribute('href')).toBe(
      'https://project.supabase.test/functions/v1/pub-site/hosted-alpha/',
    );
    expect(openLinks[0]?.getAttribute('target')).toBe('_blank');

    // Member link generation/copy/open for members-only publications.
    click(buttonByText('Member link', row));
    await waitFor(() => container.querySelector('.publish-member-link') !== null);
    const memberInput = container.querySelector<HTMLInputElement>(
      '.publish-member-link input',
    )!;
    expect(memberInput.value).toContain('?member_token=member-token');
    expect(memberInput.readOnly).toBe(true);
    const openMember = container.querySelector<HTMLAnchorElement>('.publish-member-link a');
    expect(openMember?.textContent).toContain('Open link');
    expect(openMember?.getAttribute('target')).toBe('_blank');
    click(buttonByText('Copy link'));
    await waitFor(() => clipboardCalls.includes(
      'https://project.supabase.test/functions/v1/pub-site/hosted-alpha/?member_token=member-token',
    ));

    // Versions modal + rollback.
    click(buttonByText('Versions', row));
    await waitFor(() => text().includes('Versions — Hosted Alpha'));
    const versionRows = [...container.querySelectorAll<HTMLLIElement>('.publish-version-row')];
    expect(versionRows).toHaveLength(2);
    expect(versionRows[0].textContent).toContain('Current');
    const rollbackButton = buttonByText('Roll back', versionRows[1]);
    click(rollbackButton);
    await waitFor(() => gateway.rollbackCalls.length === 1);
    expect(gateway.rollbackCalls[0]).toEqual({ publicationId: PUB_ID, version: 1 });
    await waitFor(() => text().includes('Rolled back Hosted Alpha to version 1'));
    await waitFor(() => container.querySelectorAll('.publish-version-row')[1]?.textContent?.includes('Current') === true);
    click(buttonByText('Close'));
    await waitFor(() => container.querySelector('dialog.modal[open]') === null);
    const currentRow = container.querySelector<HTMLLIElement>('.publish-hosted-item')!;

    // Edit visibility/password modal: validation, save, and no password echo.
    click(buttonByText('Edit visibility/password', currentRow));
    await waitFor(() => container.querySelector('#edit-hosted-visibility') !== null);
    const editVisibility = container.querySelector<HTMLSelectElement>('#edit-hosted-visibility')!;
    await setSelectValue(editVisibility, 'password');
    const editPassword = container.querySelector<HTMLInputElement>('#edit-hosted-password')!;
    expect(editPassword.required).toBe(true);
    click(buttonByText('Save changes'));
    expect(gateway.updateCalls).toHaveLength(0);
    expect(container.querySelector('.publish-edit-form .publish-error')?.textContent).toContain(
      'Enter a password',
    );
    await setInputValue(editPassword, 'edit password 1');
    click(buttonByText('Save changes'));
    await waitFor(() => gateway.updateCalls.length === 1);
    expect(gateway.updateCalls[0]).toEqual({
      publicationId: PUB_ID,
      visibility: 'password',
      password: 'edit password 1',
    });
    await waitFor(() => text().includes('Updated visibility for Hosted Alpha'));
    expect(text()).toContain('Password');
    expect(text()).not.toContain('edit password 1');
    expect(container.querySelector('#edit-hosted-password')).toBeNull();
    // Reopening the editor never echoes the stored password.
    click(buttonByText('Edit visibility/password', container.querySelector('.publish-hosted-item')!));
    await waitFor(() => container.querySelector('#edit-hosted-password') !== null);
    expect(container.querySelector<HTMLInputElement>('#edit-hosted-password')?.value).toBe('');
    expect(text()).toContain('Leave blank to keep the current password');
    click(buttonByText('Cancel'));

    // Unpublish requires confirmation and removes the row + member link.
    const removeRow = container.querySelector<HTMLLIElement>('.publish-hosted-item')!;
    click(buttonByText('Unpublish', removeRow));
    await waitFor(() => text().includes('Unpublish permanently?'));
    expect(text()).toContain('permanently removes');
    expect(text()).toContain('returns 404');
    click(buttonByText('Cancel'));
    expect(gateway.unpublishCalls).toHaveLength(0);
    click(buttonByText('Unpublish', container.querySelector('.publish-hosted-item')!));
    await waitFor(() => text().includes('Unpublish permanently?'));
    click(buttonByText('Unpublish permanently'));
    await waitFor(() => gateway.unpublishCalls.length === 1);
    expect(gateway.unpublishCalls[0]).toBe(PUB_ID);
    await waitFor(() => text().includes('Unpublished Hosted Alpha. Its URL now returns 404.'));
    expect(container.querySelector('.publish-hosted-item')).toBeNull();
    expect(container.querySelector('.publish-member-link')).toBeNull();
  });

  it('auto-rebuilds dirty publications on page load, leaves missing sources dirty, and rebuilds manually once sources arrive', async () => {
    const dirtyMissing = makePublication({
      id: '10000000-0000-4000-8000-000000000001',
      slug: 'dirty-missing',
      title: 'Dirty Missing',
      dirty: true,
      dirtyAt: NOW,
      sourceDocumentIds: ['note-alpha', 'note-missing'],
    });
    const cleanUnchanged = makePublication({
      id: '10000000-0000-4000-8000-000000000002',
      slug: 'clean-site',
      title: 'Clean Site',
      dirty: false,
      sourceDocumentIds: ['note-alpha'],
    });
    const gateway = new UiFakeGateway([dirtyMissing, cleanUnchanged]);
    setHostedPublishingGatewayForTests(gateway);
    renderPage([ALPHA], { tab: 'hosted' });
    await waitFor(() => gateway.listCalls === 1);
    await waitFor(() => text().includes('Needs rebuild on a device with the source files.'));
    expect(gateway.rebuildCalls).toHaveLength(0);
    const dirtyRow = container.querySelectorAll<HTMLLIElement>('.publish-hosted-item')[0];
    expect(dirtyRow.textContent).toContain('Dirty Missing');
    expect(dirtyRow.textContent).toContain('Needs rebuild on a device with the source files');
    expect(container.querySelectorAll('.publish-hosted-item')[1].textContent).toContain(
      'Up to date',
    );

    // Once the missing source is available locally, manual Rebuild succeeds.
    act(() => {
      useAppStore.setState({
        documents: [
          ALPHA,
          makeDoc('note-missing', 'Missing Note', '# Missing Note\n\nNow local.'),
        ],
      });
    });
    click(buttonByText('Rebuild', dirtyRow));
    await waitFor(() => gateway.rebuildCalls.length === 1);
    const request = gateway.rebuildCalls[0];
    expect(request.publicationId).toBe(dirtyMissing.id);
    expect(JSON.stringify(request)).toContain('Now local.');
    await waitFor(() => text().includes('Rebuilt Dirty Missing as version'));
    const rebuiltRow = container.querySelectorAll<HTMLLIElement>('.publish-hosted-item')[0];
    expect(rebuiltRow.textContent).toContain('Up to date');
    expect(rebuiltRow.textContent).toContain('Version 3');
  });

  it('auto-rebuilds dirty publications when page load finds local sources, without rebuilding clean ones', async () => {
    const dirty = makePublication({
      id: '10000000-0000-4000-8000-000000000001',
      slug: 'dirty-local',
      title: 'Dirty Local',
      dirty: true,
      dirtyAt: NOW,
      sourceDocumentIds: ['note-alpha'],
    });
    const clean = makePublication({
      id: '10000000-0000-4000-8000-000000000002',
      slug: 'clean-local',
      title: 'Clean Local',
      dirty: false,
      sourceDocumentIds: ['note-alpha'],
    });
    const gateway = new UiFakeGateway([dirty, clean]);
    setHostedPublishingGatewayForTests(gateway);
    renderPage([ALPHA], { tab: 'hosted' });
    await waitFor(() => gateway.rebuildCalls.length === 1);
    expect(gateway.rebuildCalls[0].publicationId).toBe(dirty.id);
    expect(JSON.stringify(gateway.rebuildCalls[0])).toContain('Alpha body text.');
    await waitFor(() => text().includes('Rebuilt from your current library'));
    await waitFor(() => text().includes('Rebuilt 1 publication from synced changes'));
    const rows = [...container.querySelectorAll<HTMLLIElement>('.publish-hosted-item')];
    const dirtyRow = rows.find((row) => row.textContent?.includes('Dirty Local'))!;
    const cleanRow = rows.find((row) => row.textContent?.includes('Clean Local'))!;
    expect(dirtyRow.textContent).toContain('Up to date');
    expect(dirtyRow.textContent).toContain('Version 3');
    expect(cleanRow.textContent).toContain('Up to date');
    expect(gateway.rebuildCalls).toHaveLength(1);
  });

  it('renders labelled controls, keyboard/accessible tabs and dialogs in the hosted workflow', async () => {
    const gateway = new UiFakeGateway([makePublication()]);
    setHostedPublishingGatewayForTests(gateway);
    renderPage([ALPHA], { tab: 'hosted' });
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs).toHaveLength(2);
    expect(tabs[0].getAttribute('aria-selected')).toBe('false');
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(tabs[1].getAttribute('aria-controls')).toBe('publish-panel-content');
    const tabpanel = container.querySelector('#publish-panel-content');
    expect(tabpanel?.getAttribute('role')).toBe('tabpanel');
    expect(tabpanel?.getAttribute('aria-labelledby')).toBe('publish-tab-hosted');

    // Every hosted form control has an associated label.
    expect(container.querySelector('label[for="hosted-slug"]')).toBeTruthy();
    expect(container.querySelector('label[for="hosted-visibility"]')).toBeTruthy();
    const visibility = container.querySelector<HTMLSelectElement>('#hosted-visibility')!;
    expect(visibility.getAttribute('aria-describedby')).toBe('hosted-visibility-hint');
    await setSelectValue(visibility, 'password');
    expect(container.querySelector('label[for="hosted-password"]')).toBeTruthy();
    expect(container.querySelector('label[for="hosted-password"]')?.textContent).toContain(
      '8–72 characters',
    );

    await waitFor(() => container.querySelector('.publish-hosted-item') !== null);
    click(buttonByText('Versions'));
    const dialog = container.querySelector<HTMLDialogElement>('dialog.modal[open]');
    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy();
    expect(buttonByText('Close dialog')).toBeTruthy();
    click(buttonByText('Close dialog'));
    await waitFor(() => container.querySelector('dialog.modal[open]') === null);
  });
});
