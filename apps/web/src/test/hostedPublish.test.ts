// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, CollectionDocument, Document } from '../types';
import type { EntitlementSummary } from '../lib/sync/entitlement';
import type { SupabaseRuntimeConfig } from '../lib/sync/config';
import {
  HostedPublishingException,
  SupabaseHostedPublishingGateway,
  buildHostedPublishPayload,
  hostedPublishingAvailability,
  hostedPublishingErrorCode,
  hostedPublishingErrorMessage,
  type HostedPublication,
  type HostedPublishRequest,
  type HostedPublishResult,
  type HostedPublishingGateway,
} from '../lib/publish/hosted';
import {
  buildHostedStaticSite,
  hostedMissingSourceIds,
  rebuildHostedPublication,
  resetHostedPublishingSyncForTests,
  syncHostedPublications,
  type HostedLibrarySnapshot,
} from '../lib/publish/hostedSync';
import { buildStaticSite, loadStaticSiteInput } from '../lib/publish';
import { resetGooshDb } from '../lib/storage';

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const RUNTIME: SupabaseRuntimeConfig = {
  url: 'https://project.supabase.test',
  anonKey: 'anon-test-key',
  configured: true,
  hostedCloud: true,
  askSelfHosted: false,
};

const ALICE_ENTITLEMENT: EntitlementSummary = {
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

function makeNote(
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
    tags: [],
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

function makePdf(id: string, hasLocalPdf: boolean): Document {
  return {
    id,
    format: 'pdf',
    title: `PDF ${id}`,
    author: 'Ada Reader',
    fileName: `${id}.pdf`,
    contentHash: `hash-${id}`,
    pageCount: 10,
    coverDataUrl: null,
    description: '',
    tags: [],
    collection: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 100,
    pdfBytes: new ArrayBuffer(0),
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf,
  };
}

function makePublication(overrides: Partial<HostedPublication> = {}): HostedPublication {
  const id = overrides.id ?? '77777777-7777-4777-8777-777777777777';
  const slug = overrides.slug ?? 'alpha-site';
  const activeVersion = overrides.activeVersion ?? 1;
  return {
    id,
    workspaceId: '44444444-4444-4444-8444-444444444444',
    slug,
    title: 'Alpha Site',
    description: 'Selected notes',
    visibility: 'public',
    activeVersion,
    dirty: false,
    dirtyAt: null,
    lastBuiltAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    publicUrl: `https://project.supabase.test/functions/v1/pub-site/${slug}/`,
    publicPath: `/functions/v1/pub-site/${slug}/`,
    hasPassword: false,
    sourceDocumentIds: ['note-a'],
    sourceCollectionIds: [],
    sourceTitle: 'Alpha Site',
    sourceDescription: 'Selected notes',
    versions: [
      { version: activeVersion, fileCount: 4, totalBytes: 1200, createdAt: NOW, active: true },
    ],
    ...overrides,
  };
}

function snapshotWith(
  documents: Document[],
  collections: Collection[] = [],
  collectionDocuments: CollectionDocument[] = [],
): HostedLibrarySnapshot {
  return { documents, collections, collectionDocuments };
}

interface GatewayCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function serverPublicationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    workspaceId: '44444444-4444-4444-8444-444444444444',
    createdBy: '11111111-1111-1111-1111-111111111111',
    slug: 'alpha-site',
    title: 'Alpha Site',
    description: 'Selected notes',
    visibility: 'unlisted',
    activeVersion: 1,
    dirty: false,
    dirtyAt: null,
    lastBuiltAt: '2026-12-24T12:00:00.000Z',
    createdAt: '2026-12-24T11:00:00.000Z',
    updatedAt: '2026-12-24T12:00:00.000Z',
    publicUrl: 'https://project.supabase.test/functions/v1/pub-site/alpha-site/',
    publicPath: '/functions/v1/pub-site/alpha-site/',
    hasPassword: false,
    sourceDocumentIds: ['note-a', 'note-b'],
    sourceCollectionIds: ['col-1'],
    sourceTitle: 'Alpha Site',
    sourceDescription: 'Selected notes',
    versions: [
      { version: 2, fileCount: 6, totalBytes: 2400, createdAt: '2026-12-24T12:00:00.000Z', active: true },
      { version: 1, fileCount: 4, totalBytes: 1200, createdAt: '2026-12-24T11:00:00.000Z', active: false },
    ],
    ...overrides,
  };
}

function makeGatewayFetch(
  responder: (call: GatewayCall) => { status: number; body: unknown } | 'throw',
) {
  const calls: GatewayCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    } else if (rawHeaders) {
      for (const [key, value] of Object.entries(rawHeaders)) {
        headers[key.toLowerCase()] = value;
      }
    }
    let body: unknown = undefined;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: GatewayCall = {
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      headers,
      body,
    };
    calls.push(call);
    const outcome = responder(call);
    if (outcome === 'throw') throw new Error('network down');
    return new Response(JSON.stringify(outcome.body), {
      status: outcome.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

class FakeHostedGateway implements HostedPublishingGateway {
  publications: HostedPublication[];
  listCalls = 0;
  rebuildCalls: HostedPublishRequest[] = [];
  memberLinkCalls: string[] = [];
  rebuildErrorById = new Map<string, unknown>();

  constructor(publications: HostedPublication[]) {
    this.publications = publications;
  }

  async list(): Promise<HostedPublication[]> {
    this.listCalls += 1;
    return this.publications.map(clonePublication);
  }

  async publish(request: HostedPublishRequest): Promise<never> {
    throw new HostedPublishingException(
      `unexpected publish ${request.title}`,
      'request_failed',
    );
  }

  async rebuild(
    request: HostedPublishRequest & { publicationId: string },
  ): Promise<HostedPublishResult> {
    this.rebuildCalls.push(request);
    const error = this.rebuildErrorById.get(request.publicationId);
    if (error) throw error;
    const index = this.publications.findIndex((item) => item.id === request.publicationId);
    if (index < 0) {
      throw new HostedPublishingException('Not found', 'not_found', 404);
    }
    const current = this.publications[index];
    const nextVersion = current.activeVersion + 1;
    const updated: HostedPublication = {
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
    };
    this.publications[index] = updated;
    return {
      publication: clonePublication(updated),
      version: nextVersion,
      publicUrl: updated.publicUrl,
      publicPath: updated.publicPath,
      slug: updated.slug,
    };
  }

  async update(): Promise<never> {
    throw new Error('unused');
  }

  async rollback(): Promise<never> {
    throw new Error('unused');
  }

  async unpublish(): Promise<never> {
    throw new Error('unused');
  }

  async memberLink(publicationId: string) {
    this.memberLinkCalls.push(publicationId);
    return {
      url: `https://project.supabase.test/functions/v1/pub-site/alpha-site/?member_token=token-${publicationId}`,
      token: `token-${publicationId}`,
      expiresAt: NOW + 86_400_000,
      ttlSeconds: 86400,
    };
  }
}

function clonePublication(publication: HostedPublication): HostedPublication {
  return {
    ...publication,
    sourceDocumentIds: [...publication.sourceDocumentIds],
    sourceCollectionIds: [...publication.sourceCollectionIds],
    versions: publication.versions.map((version) => ({ ...version })),
  };
}

beforeEach(async () => {
  await resetGooshDb();
  resetHostedPublishingSyncForTests();
});

afterEach(() => {
  resetHostedPublishingSyncForTests();
  vi.restoreAllMocks();
});

describe('hosted publishing client availability and payloads', () => {
  it('gates availability by configuration, sign-in, hosted entitlement, and self-host', () => {
    const notConfigured = hostedPublishingAvailability({
      configured: false,
      hostedCloud: true,
      signedIn: false,
      entitlement: null,
    });
    expect(notConfigured).toMatchObject({ available: false, reason: 'not_configured' });
    expect(notConfigured.message).toContain('Local static export stays free');
    expect(notConfigured.actionHref).toBeNull();

    const signedOut = hostedPublishingAvailability({
      configured: true,
      hostedCloud: true,
      signedIn: false,
      entitlement: null,
    });
    expect(signedOut).toMatchObject({
      available: false,
      reason: 'signed_out',
      actionHref: '/settings?section=sync',
      actionLabel: 'Sign in to publish',
    });

    const upgrade = hostedPublishingAvailability({
      configured: true,
      hostedCloud: true,
      signedIn: true,
      entitlement: { ...ALICE_ENTITLEMENT, tier: 'free', syncEnabled: false, hasSubscription: false },
    });
    expect(upgrade).toMatchObject({
      available: false,
      reason: 'upgrade',
      actionHref: '/settings?section=account',
    });
    expect(upgrade.message).toContain('Goosh Sync and Goosh Ask');
    expect(upgrade.message).toContain('Local static export stays free');

    const available = hostedPublishingAvailability({
      configured: true,
      hostedCloud: true,
      signedIn: true,
      entitlement: ALICE_ENTITLEMENT,
    });
    expect(available).toMatchObject({ available: true, reason: 'available' });

    const selfHost = hostedPublishingAvailability({
      configured: true,
      hostedCloud: false,
      signedIn: true,
      entitlement: null,
    });
    expect(selfHost).toMatchObject({ available: true, reason: 'available' });
    expect(selfHost.message).toContain('self-hosted');
  });

  it('builds payloads from only the selected static site output and sends passwords only for password visibility', async () => {
    const documents = [
      makeNote('note-a', 'Alpha Note', '# Alpha Note\n\nAlpha body only.'),
      makeNote('note-b', 'Beta Note', '# Beta Note\n\nTOP SECRET UNEXPORTED.'),
    ];
    const input = await loadStaticSiteInput({
      selectedDocumentIds: ['note-a'],
      documents,
      siteTitle: 'Alpha Share',
      description: 'Only alpha',
    });
    const site = buildStaticSite(input);
    const payload = buildHostedPublishPayload({
      site,
      visibility: 'public',
      slug: ' Alpha-Share ',
      sourceDocumentIds: ['note-a'],
      password: 'should-not-be-sent',
    });
    expect(payload.title).toBe('Alpha Share');
    expect(payload.slug).toBe('alpha-share');
    expect(payload.visibility).toBe('public');
    expect(payload.password).toBeUndefined();
    expect(payload.sourceDocumentIds).toEqual(['note-a']);
    expect(payload.snapshot.siteTitle).toBe('Alpha Share');
    expect(payload.snapshot.manifest.files.map((entry) => entry.path)).toEqual(
      site.manifest.files.map((entry) => entry.path),
    );
    const serialized = JSON.stringify(payload);
    expect(serialized).toContain('Alpha body only.');
    expect(serialized).not.toContain('TOP SECRET');
    expect(serialized).not.toContain('should-not-be-sent');
    expect(payload.snapshot.files.length).toBe(site.files.size);

    const passwordPayload = buildHostedPublishPayload({
      site,
      visibility: 'password',
      password: 'correct horse battery',
    });
    expect(passwordPayload.password).toBe('correct horse battery');

    const rebuilt = buildHostedPublishPayload({
      site,
      visibility: 'members',
      publicationId: '77777777-7777-4777-8777-777777777777',
      sourceCollectionIds: ['col-1'],
    });
    expect(rebuilt.publicationId).toBe('77777777-7777-4777-8777-777777777777');
    expect(rebuilt.sourceCollectionIds).toEqual(['col-1']);
  });

  it('maps server error codes and messages without leaking secrets', () => {
    expect(hostedPublishingErrorCode(401, 'unauthorized')).toBe('unauthorized');
    expect(hostedPublishingErrorCode(403, 'sync_required')).toBe('sync_required');
    expect(hostedPublishingErrorCode(403, 'not_member')).toBe('not_member');
    expect(hostedPublishingErrorCode(409, 'slug_taken')).toBe('slug_taken');
    expect(hostedPublishingErrorCode(400, 'invalid_snapshot')).toBe('invalid_snapshot');
    expect(hostedPublishingErrorCode(400, 'manifest_mismatch')).toBe('invalid_snapshot');
    expect(hostedPublishingErrorCode(413, 'too_large')).toBe('too_large');
    expect(hostedPublishingErrorCode(404, 'version_not_found')).toBe('not_found');
    expect(hostedPublishingErrorCode(429, 'rate_limited')).toBe('rate_limited');
    expect(hostedPublishingErrorCode(500, 'storage_error')).toBe('storage_error');
    expect(hostedPublishingErrorMessage(new HostedPublishingException('', 'sync_required'))).toContain(
      'Goosh Sync and Goosh Ask',
    );
    expect(hostedPublishingErrorMessage(new HostedPublishingException('', 'slug_taken'))).toContain(
      'already in use',
    );
    expect(hostedPublishingErrorMessage(new HostedPublishingException('', 'offline'))).toContain(
      'Check your connection',
    );
  });
});

describe('SupabaseHostedPublishingGateway', () => {
  it('publishes with the session JWT, parses safe metadata, and never includes hashes', async () => {
    const { fetchImpl, calls } = makeGatewayFetch(() => ({
      status: 200,
      body: {
        ok: true,
        version: 1,
        slug: 'alpha-site',
        publicUrl: 'https://project.supabase.test/functions/v1/pub-site/alpha-site/',
        publicPath: '/functions/v1/pub-site/alpha-site/',
        publication: serverPublicationRow({ activeVersion: 1, versions: [
          { version: 1, fileCount: 3, totalBytes: 900, createdAt: '2026-12-24T12:00:00.000Z', active: true },
        ] }),
      },
    }));
    const gateway = new SupabaseHostedPublishingGateway({
      fetchImpl,
      getConfig: () => RUNTIME,
      getSessionToken: async () => 'session-jwt',
    });
    const result = await gateway.publish({
      title: 'Alpha Site',
      description: 'Selected notes',
      visibility: 'unlisted',
      snapshot: {
        files: [{ path: 'index.html', encoding: 'utf8', data: '<h1>Hi</h1>' }],
        manifest: {
          version: 1,
          generator: 'goosh-static-export',
          title: 'Alpha Site',
          description: 'Selected notes',
          pages: [],
          tags: [],
          collections: [],
          assets: [],
          files: [{ path: 'index.html', bytes: 11, mediaType: 'text/html; charset=utf-8' }],
        },
        siteTitle: 'Alpha Site',
        description: 'Selected notes',
      },
    });
    expect(result.version).toBe(1);
    expect(result.publication).toMatchObject({
      id: '77777777-7777-4777-8777-777777777777',
      slug: 'alpha-site',
      visibility: 'unlisted',
      activeVersion: 1,
      dirty: false,
      hasPassword: false,
      sourceDocumentIds: ['note-a', 'note-b'],
      sourceCollectionIds: ['col-1'],
    });
    expect(result.publication.lastBuiltAt).toBe(NOW);
    expect(result.publication.versions[0]).toMatchObject({
      version: 1,
      fileCount: 3,
      active: true,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://project.supabase.test/functions/v1/pub-publish');
    expect(calls[0].headers.authorization).toBe('Bearer session-jwt');
    expect(calls[0].headers.apikey).toBe('anon-test-key');
    expect(JSON.stringify(result)).not.toContain('password_hash');
  });

  it('supports list, rebuild, update, rollback, unpublish, and member links', async () => {
    const responseFor = (call: GatewayCall) => {
      if (call.url.endsWith('/pub-list')) {
        return { status: 200, body: { ok: true, publications: [serverPublicationRow()] } };
      }
      if (call.url.endsWith('/pub-member-link')) {
        return {
          status: 200,
          body: {
            ok: true,
            publicationId: '77777777-7777-4777-8777-777777777777',
            url: 'https://project.supabase.test/functions/v1/pub-site/alpha-site/?member_token=abc',
            token: 'abc',
            expiresAt: '2026-12-25T12:00:00.000Z',
            ttlSeconds: 86400,
          },
        };
      }
      if (call.url.endsWith('/pub-unpublish')) {
        return {
          status: 200,
          body: { ok: true, removed: true, publicationId: '77777777-7777-4777-8777-777777777777' },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          version: 2,
          slug: 'alpha-site',
          publicUrl: 'https://project.supabase.test/functions/v1/pub-site/alpha-site/',
          publicPath: '/functions/v1/pub-site/alpha-site/',
          publication: serverPublicationRow({ visibility: 'members', hasPassword: false }),
        },
      };
    };
    const { fetchImpl, calls } = makeGatewayFetch(responseFor);
    const gateway = new SupabaseHostedPublishingGateway({
      fetchImpl,
      getConfig: () => RUNTIME,
      getSessionToken: async () => 'session-jwt',
    });
    const listed = await gateway.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].versions.map((version) => version.version)).toEqual([2, 1]);
    expect(listed[0].versions[0].active).toBe(true);

    const request: HostedPublishRequest & { publicationId: string } = {
      publicationId: listed[0].id,
      title: 'Alpha Site',
      visibility: 'members',
      snapshot: {
        files: [{ path: 'index.html', encoding: 'utf8', data: 'x' }],
        manifest: {
          version: 1,
          generator: 'goosh-static-export',
          title: 'Alpha Site',
          description: '',
          pages: [],
          tags: [],
          collections: [],
          assets: [],
          files: [{ path: 'index.html', bytes: 1, mediaType: 'text/html; charset=utf-8' }],
        },
        siteTitle: 'Alpha Site',
        description: '',
      },
    };
    expect((await gateway.rebuild(request)).version).toBe(2);
    expect(
      (
        await gateway.update({
          publicationId: listed[0].id,
          visibility: 'password',
          password: 'secret password',
        })
      ).version,
    ).toBe(2);
    expect((await gateway.rollback(listed[0].id, 1)).publication.versions[0].version).toBe(2);
    expect(await gateway.unpublish(listed[0].id)).toEqual({
      publicationId: listed[0].id,
      removed: true,
    });
    const link = await gateway.memberLink(listed[0].id);
    expect(link).toMatchObject({
      url: 'https://project.supabase.test/functions/v1/pub-site/alpha-site/?member_token=abc',
      ttlSeconds: 86400,
    });
    expect(link.expiresAt).toBe(Date.parse('2026-12-25T12:00:00.000Z'));
    expect(calls.map((call) => call.url.split('/').pop())).toEqual([
      'pub-list',
      'pub-rebuild',
      'pub-update',
      'pub-rollback',
      'pub-unpublish',
      'pub-member-link',
    ]);
    expect(calls[4].body).toEqual({ publicationId: listed[0].id });
    expect(calls[3].body).toEqual({ publicationId: listed[0].id, version: 1 });
  });

  it('maps unauthorized, entitlement, slug, size, rate-limit, not-found, offline, and not-configured failures', async () => {
    const cases: Array<{ status: number; error: string; expected: string; expectedUrl?: string }> = [
      { status: 401, error: 'unauthorized', expected: 'unauthorized' },
      { status: 403, error: 'sync_required', expected: 'sync_required' },
      { status: 403, error: 'not_member', expected: 'not_member' },
      { status: 409, error: 'slug_taken', expected: 'slug_taken' },
      { status: 400, error: 'invalid_snapshot', expected: 'invalid_snapshot' },
      { status: 413, error: 'too_large', expected: 'too_large' },
      { status: 404, error: 'not_found', expected: 'not_found' },
      { status: 429, error: 'rate_limited', expected: 'rate_limited' },
    ];
    for (const item of cases) {
      const { fetchImpl } = makeGatewayFetch(() => ({
        status: item.status,
        body: { error: item.error },
      }));
      const gateway = new SupabaseHostedPublishingGateway({
        fetchImpl,
        getConfig: () => RUNTIME,
        getSessionToken: async () => 'session-jwt',
      });
      await expect(gateway.list()).rejects.toMatchObject({
        code: item.expected,
        status: item.status,
      });
    }

    const offline = new SupabaseHostedPublishingGateway({
      fetchImpl: (async () => {
        throw new Error('network down');
      }) as typeof fetch,
      getConfig: () => RUNTIME,
      getSessionToken: async () => 'session-jwt',
    });
    await expect(offline.list()).rejects.toMatchObject({ code: 'offline' });

    const noSession = new SupabaseHostedPublishingGateway({
      fetchImpl: (async () => {
        throw new Error('should not fetch');
      }) as typeof fetch,
      getConfig: () => RUNTIME,
      getSessionToken: async () => null,
    });
    await expect(noSession.list()).rejects.toMatchObject({ code: 'unauthorized' });

    const notConfigured = new SupabaseHostedPublishingGateway({
      getConfig: () => ({ ...RUNTIME, configured: false }),
      getSessionToken: async () => 'session-jwt',
    });
    await expect(notConfigured.list()).rejects.toMatchObject({ code: 'not_configured' });

    const invalid = new SupabaseHostedPublishingGateway({
      fetchImpl: (async () =>
        new Response(JSON.stringify({ ok: true, publication: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch,
      getConfig: () => RUNTIME,
      getSessionToken: async () => 'session-jwt',
    });
    await expect(invalid.list()).resolves.toEqual([]);
  });
});

describe('hosted auto-rebuild from synced library changes', () => {
  it('rebuilds dirty publications from the local selection, never uploads unselected docs, and does not loop when clean', async () => {
    const documents = [
      makeNote('note-a', 'Alpha Note', '# Alpha Note\n\nAlpha body only.'),
      makeNote('note-b', 'Beta Note', '# Beta Note\n\nTOP SECRET UNEXPORTED.'),
    ];
    const snapshot = snapshotWith(documents);
    const publication = makePublication({
      dirty: true,
      sourceDocumentIds: ['note-a'],
      dirtyAt: NOW,
    });
    const gateway = new FakeHostedGateway([publication]);
    const first = await syncHostedPublications(snapshot, gateway);
    expect(first.rebuilt).toEqual([publication.id]);
    expect(first.needsSource).toEqual([]);
    expect(first.errors).toEqual({});
    expect(gateway.rebuildCalls).toHaveLength(1);
    const request = gateway.rebuildCalls[0];
    expect(request.publicationId).toBe(publication.id);
    const serialized = JSON.stringify(request);
    expect(serialized).toContain('Alpha body only.');
    expect(serialized).not.toContain('TOP SECRET');
    expect(serialized).not.toContain('Beta Note');
    expect(first.publications[0]).toMatchObject({
      id: publication.id,
      dirty: false,
      activeVersion: 2,
    });
    expect(gateway.listCalls).toBe(1);

    // A second refresh sees the publication clean and does not rebuild again.
    const second = await syncHostedPublications(snapshot, gateway);
    expect(second.rebuilt).toEqual([]);
    expect(second.needsSource).toEqual([]);
    expect(gateway.rebuildCalls).toHaveLength(1);
    expect(gateway.listCalls).toBe(2);
  });

  it('leaves dirty publications needing a device with source files when docs are missing/metadata-only', async () => {
    const documents = [makePdf('pdf-meta', false)];
    const snapshot = snapshotWith(documents);
    const missing = makePublication({
      id: '10000000-0000-4000-8000-000000000001',
      slug: 'missing-docs',
      dirty: true,
      sourceDocumentIds: ['gone-doc'],
    });
    const metadataOnly = makePublication({
      id: '10000000-0000-4000-8000-000000000002',
      slug: 'metadata-only',
      dirty: true,
      sourceDocumentIds: ['pdf-meta'],
    });
    const noSelection = makePublication({
      id: '10000000-0000-4000-8000-000000000003',
      slug: 'no-selection',
      dirty: true,
      sourceDocumentIds: [],
      sourceCollectionIds: [],
    });
    const gateway = new FakeHostedGateway([missing, metadataOnly, noSelection]);
    const report = await syncHostedPublications(snapshot, gateway);
    expect(report.rebuilt).toEqual([]);
    expect(report.needsSource.sort()).toEqual(
      [missing.id, metadataOnly.id, noSelection.id].sort(),
    );
    expect(gateway.rebuildCalls).toHaveLength(0);
    expect(report.publications.every((publication) => publication.dirty)).toBe(true);
    expect(hostedMissingSourceIds(metadataOnly, snapshot)).toEqual(['pdf-meta']);
  });

  it('keeps other rebuilds going when one fails and surfaces errors non-blockingly', async () => {
    const documents = [
      makeNote('note-a', 'Alpha Note', '# Alpha Note\n\nAlpha body.'),
      makeNote('note-b', 'Beta Note', '# Beta Note\n\nBeta body.'),
    ];
    const snapshot = snapshotWith(documents);
    const failing = makePublication({
      id: '10000000-0000-4000-8000-000000000001',
      slug: 'failing',
      dirty: true,
      sourceDocumentIds: ['note-a'],
    });
    const ok = makePublication({
      id: '10000000-0000-4000-8000-000000000002',
      slug: 'ok',
      dirty: true,
      sourceDocumentIds: ['note-b'],
    });
    const gateway = new FakeHostedGateway([failing, ok]);
    gateway.rebuildErrorById.set(
      failing.id,
      new HostedPublishingException('storage failed', 'storage_error', 500),
    );
    const report = await syncHostedPublications(snapshot, gateway);
    expect(report.rebuilt).toEqual([ok.id]);
    expect(report.errors[failing.id]).toContain('couldn’t store');
    expect(report.publications.find((item) => item.id === failing.id)?.dirty).toBe(true);
    expect(report.publications.find((item) => item.id === ok.id)?.dirty).toBe(false);
    expect(gateway.rebuildCalls).toHaveLength(2);
  });

  it('coalesces concurrent triggers and refuses overlapping manual rebuilds for one publication', async () => {
    const documents = [makeNote('note-a', 'Alpha Note', '# Alpha Note\n\nAlpha body.')];
    const snapshot = snapshotWith(documents);
    const publication = makePublication({ dirty: true, sourceDocumentIds: ['note-a'] });
    const gateway = new FakeHostedGateway([publication]);
    const first = syncHostedPublications(snapshot, gateway);
    const second = syncHostedPublications(snapshot, gateway);
    expect(second).toBe(first);
    const report = await first;
    expect(report.rebuilt).toEqual([publication.id]);
    expect(gateway.rebuildCalls).toHaveLength(1);
    // One more pass ran to coalesce the second trigger; the publication was
    // already clean in that pass, so no duplicate rebuild happened.
    expect(gateway.listCalls).toBe(2);

    // Manual overlapping rebuilds for the same publication are rejected.
    const dirtyAgain = makePublication({
      id: publication.id,
      dirty: true,
      sourceDocumentIds: ['note-a'],
    });
    const manualGateway = new FakeHostedGateway([dirtyAgain]);
    const { promise: blocked, resolve: release } = Promise.withResolvers<void>();
    const { promise: started, resolve: signalStarted } = Promise.withResolvers<void>();
    manualGateway.rebuild = async (request) => {
      manualGateway.rebuildCalls.push(request);
      signalStarted();
      await blocked;
      return {
        publication: { ...dirtyAgain, dirty: false, activeVersion: 2 },
        version: 2,
        publicUrl: dirtyAgain.publicUrl,
        publicPath: dirtyAgain.publicPath,
        slug: dirtyAgain.slug,
      };
    };
    const active = rebuildHostedPublication(dirtyAgain, snapshot, manualGateway);
    const overlapping = await rebuildHostedPublication(dirtyAgain, snapshot, manualGateway);
    expect(overlapping).toMatchObject({ ok: false, reason: 'in_flight' });
    await started;
    expect(manualGateway.rebuildCalls).toHaveLength(1);
    release();
    const finished = await active;
    expect(finished.ok).toBe(true);
  });

  it('builds a rebuildable site from collections and reports missing sources cleanly', async () => {
    const alpha = makeNote('note-a', 'Alpha Note', '# Alpha Note\n\nAlpha body.');
    const beta = makeNote('note-b', 'Beta Note', '# Beta Note\n\nBeta body.');
    const collection: Collection = { id: 'col-1', name: 'Shared', createdAt: 1, updatedAt: 1 };
    const rows: CollectionDocument[] = [
      { id: 'row-1', collectionId: 'col-1', documentId: 'note-a', addedAt: 1 },
    ];
    const snapshot = snapshotWith([alpha, beta], [collection], rows);
    const pub = makePublication({
      sourceDocumentIds: ['note-a'],
      sourceCollectionIds: ['col-1'],
      dirty: true,
    });
    const built = await buildHostedStaticSite(pub, snapshot);
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.site.files.has('index.html')).toBe(true);
      expect(built.site.files.has('collections/shared.html')).toBe(true);
    }
    const missingCollection = makePublication({
      sourceDocumentIds: [],
      sourceCollectionIds: ['col-gone'],
      dirty: true,
    });
    const missing = await buildHostedStaticSite(missingCollection, snapshot);
    expect(missing).toMatchObject({
      ok: false,
      reason: 'missing_sources',
      message: 'Needs rebuild on a device with the source files.',
    });
  });
});
