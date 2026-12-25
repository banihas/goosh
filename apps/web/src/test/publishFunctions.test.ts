import { describe, expect, it } from 'vitest';
import {
  GATE_TOKEN_COOKIE,
  MEMBER_TOKEN_COOKIE,
  PUBLISH_SITE_CSP,
  generatePublicationSlug,
  isSafePublishPath,
  isValidPublicationSlug,
  issueGateToken,
  issueMemberToken,
  parsePublishConfig,
  resolveSafeSitePath,
  validatePublishSnapshot,
  verifyGateToken,
  verifyMemberToken,
} from '../../../../supabase/functions/_shared/publish.ts';
import {
  handlePubList,
  handlePubMemberLink,
  handlePubPublish,
  handlePubRebuild,
  handlePubRollback,
  handlePubSite,
  handlePubUnpublish,
  handlePubUpdate,
  type PublishStorage,
  type PubSiteInput,
} from '../../../../supabase/functions/_shared/publish_handlers.ts';

const ALICE = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';
const CAROL = '33333333-3333-3333-3333-333333333333';
const WS_ALICE = '44444444-4444-4444-8444-444444444444';
const WS_BOB = '55555555-5555-4555-8555-555555555555';
const WS_TEAM = '66666666-6666-4666-8666-666666666666';
const PUB_ALICE = '77777777-7777-4777-8777-777777777777';
const PUB_BOB = '88888888-8888-4888-8888-888888888888';
const PUB_TEAM = '99999999-9999-4999-8999-999999999999';
const NOW_MS = Date.parse('2026-12-24T12:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const SECRET = 'publish-test-token-secret-at-least-32-chars';

const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://project.supabase.test',
  SUPABASE_ANON_KEY: 'anon-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  GOOSH_PUBLISH_TOKEN_SECRET: SECRET,
  GOOSH_PUBLISH_MAX_FILES: '20',
  GOOSH_PUBLISH_MAX_FILE_BYTES: '10000',
  GOOSH_PUBLISH_MAX_TOTAL_BYTES: '30000',
  GOOSH_PUBLISH_MAX_BODY_BYTES: '50000',
  GOOSH_PUBLISH_MAX_VERSIONS: '3',
  GOOSH_PUBLISH_GATE_MAX_FAILURES: '5',
  GOOSH_PUBLISH_GATE_WINDOW_SECONDS: '900',
  GOOSH_PUBLISH_MEMBER_LINK_TTL_SECONDS: '86400',
  GOOSH_PUBLISH_GATE_TTL_SECONDS: '43200',
};

const config = parsePublishConfig(ENV);
const TOKENS: Record<string, { id: string; email: string }> = {
  'token-alice': { id: ALICE, email: 'alice@example.com' },
  'token-bob': { id: BOB, email: 'bob@example.com' },
  'token-carol': { id: CAROL, email: 'carol@example.com' },
};
const ALICE_AUTH = 'Bearer token-alice';
const BOB_AUTH = 'Bearer token-bob';
const CAROL_AUTH = 'Bearer token-carol';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_BYTES = atob(PNG_BASE64).length;

type Row = Record<string, unknown>;

interface MockState {
  hostedMode: boolean;
  entitlements: Record<string, { tier: string; status: string; grace_until?: string | null }>;
  members: Record<string, string[]>;
  workspaceOwner: Record<string, string>;
  personalWorkspace: Record<string, string>;
  tables: Record<string, Row[]>;
  plainPasswords: Record<string, string>;
  calls: Array<{ url: string; path: string; method: string; body: unknown; headers: Record<string, string> }>;
  rpcCalls: Array<{ name: string; args: Row }>;
  uploadCalls: Array<{ key: string; contentType: string; byteLength: number }>;
  storageFailPutAt: number | null;
  storageFailRemove: boolean;
  storageObjects: Map<string, Uint8Array>;
}

function createState(overrides: Partial<MockState> = {}): MockState {
  return {
    hostedMode: true,
    entitlements: {
      [ALICE]: { tier: 'sync', status: 'active', grace_until: null },
      [CAROL]: { tier: 'ask', status: 'trialing', grace_until: null },
    },
    members: {
      [WS_ALICE]: [ALICE],
      [WS_BOB]: [BOB],
      [WS_TEAM]: [ALICE, BOB],
    },
    workspaceOwner: { [WS_ALICE]: ALICE, [WS_BOB]: BOB, [WS_TEAM]: ALICE },
    personalWorkspace: { [ALICE]: WS_ALICE, [BOB]: WS_BOB, [CAROL]: 'c9c9c9c9-c9c9-4c9c-8c9c-c9c9c9c9c9c9' },
    tables: {
      publications: [],
      publication_versions: [],
      publication_secrets: [],
      publication_access_attempts: [],
    },
    plainPasswords: {},
    calls: [],
    rpcCalls: [],
    uploadCalls: [],
    storageFailPutAt: null,
    storageFailRemove: false,
    storageObjects: new Map(),
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function projectRow(row: Row, select: string | null): Row {
  if (!select || select === '*') return { ...row };
  const fields = select.split(',').map((field) => field.trim()).filter(Boolean);
  const out: Row = {};
  for (const field of fields) {
    if (field in row) out[field] = row[field];
  }
  return out;
}

function matchesFilters(row: Row, params: URLSearchParams): boolean {
  for (const [key, value] of params.entries()) {
    if (['select', 'order', 'limit', 'on_conflict', 'columns'].includes(key)) continue;
    if (value.startsWith('eq.')) {
      if (String(row[key] ?? '') !== value.slice(3)) return false;
    } else if (value.startsWith('in.(') && value.endsWith(')')) {
      const list = value.slice(4, -1).split(',').filter(Boolean);
      if (!list.includes(String(row[key] ?? ''))) return false;
    } else if (value === 'true') {
      if (row[key] !== true) return false;
    } else if (value === 'false') {
      if (row[key] !== false) return false;
    }
  }
  return true;
}

function createMock(state: MockState) {
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    } else if (Array.isArray(rawHeaders)) {
      for (const [key, value] of rawHeaders) headers[key.toLowerCase()] = value;
    } else if (rawHeaders) {
      for (const [key, value] of Object.entries(rawHeaders)) headers[key.toLowerCase()] = value;
    }
    let body: unknown = undefined;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    state.calls.push({ url: rawUrl, path: parsed.pathname, method, headers, body });

    if (parsed.pathname === '/auth/v1/user') {
      const token = (headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      const user = TOKENS[token];
      return user ? jsonResponse(200, user) : jsonResponse(401, { error: 'invalid_token' });
    }

    if (parsed.pathname === '/rest/v1/billing_settings') {
      return jsonResponse(200, [{ hosted_mode: state.hostedMode }]);
    }

    if (parsed.pathname === '/rest/v1/user_entitlements') {
      const filter = parsed.searchParams.get('user_id') ?? '';
      const userId = filter.startsWith('eq.') ? filter.slice(3) : '';
      const entitlement = state.entitlements[userId];
      if (!entitlement) return jsonResponse(200, []);
      return jsonResponse(200, [
        {
          user_id: userId,
          paddle_customer_id: 'ctm_test',
          paddle_subscription_id: 'sub_test',
          ...entitlement,
        },
      ]);
    }

    if (parsed.pathname === '/rest/v1/workspace_members') {
      if (method === 'GET') {
        const wsFilter = parsed.searchParams.get('workspace_id') ?? '';
        const userFilter = parsed.searchParams.get('user_id') ?? '';
        const wsId = wsFilter.startsWith('eq.') ? wsFilter.slice(3) : '';
        const userId = userFilter.startsWith('eq.') ? userFilter.slice(3) : '';
        if (wsId && userId) {
          const members = state.members[wsId] ?? [];
          return jsonResponse(
            200,
            members.includes(userId)
              ? [{ workspace_id: wsId, user_id: userId, role: 'member' }]
              : [],
          );
        }
        if (userId) {
          const rows: Row[] = [];
          for (const [workspaceId, members] of Object.entries(state.members)) {
            if (members.includes(userId)) {
              rows.push({ workspace_id: workspaceId, user_id: userId, role: 'member' });
            }
          }
          return jsonResponse(200, rows);
        }
        return jsonResponse(200, []);
      }
    }

    if (parsed.pathname.startsWith('/rest/v1/rpc/')) {
      const name = parsed.pathname.slice('/rest/v1/rpc/'.length);
      const args = (body && typeof body === 'object' ? body : {}) as Row;
      state.rpcCalls.push({ name, args });
      if (name === 'create_personal_workspace') {
        const uid = String(args.p_user_id ?? '');
        const ws = state.personalWorkspace[uid];
        if (!ws) return jsonResponse(500, { message: 'no workspace' });
        state.members[ws] = Array.from(new Set([...(state.members[ws] ?? []), uid]));
        return jsonResponse(200, ws);
      }
      if (name === 'pub_set_password') {
        const pubId = String(args.p_publication_id ?? '');
        const password = String(args.p_password ?? '');
        if (!state.tables.publications.some((row) => row.id === pubId)) {
          return jsonResponse(400, { message: 'publication_not_found' });
        }
        if (password.length < 8 || password.length > 72) {
          return jsonResponse(400, { message: 'invalid_password' });
        }
        const existing = state.tables.publication_secrets.find(
          (row) => row.publication_id === pubId,
        );
        const secretRow = {
          publication_id: pubId,
          password_hash: 'mock-bcrypt-hash',
          updated_by: args.p_user_id ?? null,
          updated_at: NOW_ISO,
        };
        if (existing) Object.assign(existing, secretRow);
        else state.tables.publication_secrets.push(secretRow);
        state.plainPasswords[pubId] = password;
        state.tables.publication_access_attempts = state.tables.publication_access_attempts.filter(
          (row) => row.publication_id !== pubId,
        );
        return new Response(null, { status: 204 });
      }
      if (name === 'pub_delete_password') {
        const pubId = String(args.p_publication_id ?? '');
        state.tables.publication_secrets = state.tables.publication_secrets.filter(
          (row) => row.publication_id !== pubId,
        );
        state.tables.publication_access_attempts = state.tables.publication_access_attempts.filter(
          (row) => row.publication_id !== pubId,
        );
        delete state.plainPasswords[pubId];
        return new Response(null, { status: 204 });
      }
      if (name === 'pub_verify_password') {
        const pubId = String(args.p_publication_id ?? '');
        const password = String(args.p_password ?? '');
        const clientKey = String(args.p_client_key_hash ?? '');
        const now = Date.parse(String(args.p_now ?? NOW_ISO));
        const windowSeconds = Number(args.p_window_seconds ?? 900);
        const maxFailures = Number(args.p_max_failures ?? 5);
        const windowStart = new Date(
          Math.floor(now / 1000 / windowSeconds) * windowSeconds * 1000,
        ).toISOString();
        const bucket = state.tables.publication_access_attempts.find(
          (row) =>
            row.publication_id === pubId &&
            row.client_key_hash === clientKey &&
            row.window_start === windowStart,
        );
        if (Number(bucket?.count ?? 0) >= maxFailures) {
          return jsonResponse(200, { ok: false, reason: 'rate_limited' });
        }
        if (state.plainPasswords[pubId] === password) {
          state.tables.publication_access_attempts =
            state.tables.publication_access_attempts.filter(
              (row) => !(row.publication_id === pubId && row.client_key_hash === clientKey),
            );
          return jsonResponse(200, { ok: true, reason: 'allowed' });
        }
        if (bucket) bucket.count = Number(bucket.count ?? 0) + 1;
        else {
          state.tables.publication_access_attempts.push({
            publication_id: pubId,
            client_key_hash: clientKey,
            window_start: windowStart,
            count: 1,
          });
        }
        return jsonResponse(200, { ok: false, reason: 'invalid' });
      }
      if (name === 'pub_activate_version') {
        const pubId = String(args.p_publication_id ?? '');
        const version = Number(args.p_version ?? 0);
        const pubRow = state.tables.publications.find((row) => row.id === pubId);
        const versionRow = state.tables.publication_versions.find(
          (row) => row.publication_id === pubId && row.version === version,
        );
        if (!pubRow || !versionRow) return jsonResponse(200, false);
        const clearDirty = args.p_clear_dirty !== false;
        pubRow.active_version = version;
        if (clearDirty) {
          pubRow.dirty = false;
          pubRow.dirty_at = null;
          pubRow.last_built_at = args.p_now ?? NOW_ISO;
        }
        pubRow.updated_at = args.p_now ?? NOW_ISO;
        return jsonResponse(200, true);
      }
      return jsonResponse(404, { message: `unmatched_rpc_${name}` });
    }

    if (parsed.pathname.startsWith('/rest/v1/')) {
      const table = parsed.pathname.slice('/rest/v1/'.length);
      const rows = state.tables[table];
      if (!rows) return jsonResponse(404, { message: `unmatched_table_${table}` });
      const select = parsed.searchParams.get('select');
      if (method === 'GET') {
        let result = rows.filter((row) => matchesFilters(row, parsed.searchParams));
        if (parsed.searchParams.get('order')?.startsWith('version.desc')) {
          result = [...result].sort((a, b) => Number(b.version) - Number(a.version));
        } else if (parsed.searchParams.get('order')?.startsWith('updated_at.desc')) {
          result = [...result].sort(
            (a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')),
          );
        }
        const limit = Number(parsed.searchParams.get('limit') ?? '0');
        if (limit > 0) result = result.slice(0, limit);
        return jsonResponse(200, result.map((row) => projectRow(row, select)));
      }
      if (method === 'POST') {
        const incoming = Array.isArray(body) ? body : [body];
        for (const rawRow of incoming) {
          const row = { ...(rawRow as Row) };
          if (table === 'publications') {
            if (!row.id) row.id = '00000000-0000-4000-8000-0000000000aa';
            if (rows.some((existing) => existing.slug === row.slug)) {
              return jsonResponse(409, { message: 'duplicate key value violates unique constraint' });
            }
            if (row.active_version === undefined) row.active_version = 1;
            if (row.dirty === undefined) row.dirty = false;
            if (row.description === undefined) row.description = '';
            row.created_at = NOW_ISO;
            row.updated_at = NOW_ISO;
            row.last_built_at = null;
            row.dirty_at = null;
          }
          if (table === 'publication_versions') {
            if (
              rows.some(
                (existing) =>
                  existing.publication_id === row.publication_id &&
                  existing.version === row.version,
              )
            ) {
              return jsonResponse(409, { message: 'duplicate version' });
            }
            row.created_at = NOW_ISO;
          }
          rows.push(row);
        }
        return new Response(null, { status: 201 });
      }
      if (method === 'PATCH') {
        const patch = (body && typeof body === 'object' ? body : {}) as Row;
        const targets = rows.filter((row) => matchesFilters(row, parsed.searchParams));
        if (table === 'publications' && patch.slug !== undefined) {
          if (rows.some((row) => row.slug === patch.slug && !targets.includes(row))) {
            return jsonResponse(409, { message: 'duplicate slug' });
          }
        }
        for (const row of targets) Object.assign(row, patch, { updated_at: NOW_ISO });
        return new Response(null, { status: 204 });
      }
      if (method === 'DELETE') {
        const targets = rows.filter((row) => matchesFilters(row, parsed.searchParams));
        const targetIds = new Set(targets.map((row) => String(row.id ?? '')));
        state.tables[table] = rows.filter((row) => !targets.includes(row));
        if (table === 'publications') {
          state.tables.publication_versions = state.tables.publication_versions.filter(
            (row) => !targetIds.has(String(row.publication_id ?? '')),
          );
          state.tables.publication_secrets = state.tables.publication_secrets.filter(
            (row) => !targetIds.has(String(row.publication_id ?? '')),
          );
          state.tables.publication_access_attempts =
            state.tables.publication_access_attempts.filter(
              (row) => !targetIds.has(String(row.publication_id ?? '')),
            );
        }
        return new Response(null, { status: 204 });
      }
      return jsonResponse(405, { message: 'method_not_allowed' });
    }

    if (parsed.pathname.startsWith('/storage/v1/object/')) {
      return jsonResponse(404, { message: 'storage mocked through memory storage' });
    }
    return jsonResponse(404, { message: 'unmatched_route' });
  }) as typeof fetch;
  return { fetchImpl };
}

function createMemoryStorage(state: MockState): PublishStorage {
  return {
    async putObject(key, bytes, contentType) {
      if (state.storageFailPutAt !== null && state.uploadCalls.length >= state.storageFailPutAt) {
        throw new Error('upload_failed');
      }
      state.uploadCalls.push({ key, contentType, byteLength: bytes.byteLength });
      state.storageObjects.set(key, bytes);
    },
    async getObject(key) {
      const bytes = state.storageObjects.get(key);
      return bytes ? { bytes, contentType: null } : null;
    },
    async removePrefix(prefix) {
      if (state.storageFailRemove) throw new Error('remove_failed');
      for (const key of [...state.storageObjects.keys()]) {
        if (key === prefix || key.startsWith(`${prefix}/`)) {
          state.storageObjects.delete(key);
        }
      }
      for (let i = state.calls.length - 1; i >= 0; i -= 1) {
        const call = state.calls[i];
        if (call.path === '/storage/v1/object/publication-sites' && call.method === 'DELETE') {
          state.calls.splice(i, 1);
        }
      }
    },
  };
}

function makeSnapshot(overrides: Record<string, unknown> = {}) {
  const html = '<!doctype html><html><body><h1>Hello</h1></body></html>';
  const css = 'body{color:#575279}';
  const files = [
    { path: 'index.html', encoding: 'utf8', data: html },
    { path: 'assets/site.css', encoding: 'utf8', data: css },
    { path: 'assets/logo.png', encoding: 'base64', data: PNG_BASE64 },
  ];
  const htmlBytes = new TextEncoder().encode(html).length;
  const cssBytes = new TextEncoder().encode(css).length;
  const manifest = {
    version: 1,
    generator: 'goosh-static-export',
    title: 'Alice Notes',
    description: 'Selected notes',
    files: [
      { path: 'index.html', bytes: htmlBytes, mediaType: 'text/html; charset=utf-8' },
      { path: 'assets/site.css', bytes: cssBytes, mediaType: 'text/css; charset=utf-8' },
      { path: 'assets/logo.png', bytes: PNG_BYTES, mediaType: 'image/png' },
    ],
  };
  return {
    files,
    manifest,
    siteTitle: 'Alice Notes',
    description: 'Selected notes',
    ...overrides,
  };
}

function publishBody(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Alice Notes',
    description: 'Selected notes',
    visibility: 'public',
    slug: 'alice-notes',
    snapshot: makeSnapshot(),
    sourceDocumentIds: ['doc-1', 'doc-2'],
    sourceCollectionIds: ['col-1'],
    ...overrides,
  };
}

function seedPublication(
  state: MockState,
  overrides: {
    id?: string;
    workspaceId?: string;
    createdBy?: string;
    slug?: string;
    title?: string;
    visibility?: string;
    activeVersion?: number;
    dirty?: boolean;
    password?: string;
    versions?: Array<{ version: number; prefix?: string; files?: string[] }>;
  } = {},
) {
  const id = overrides.id ?? PUB_ALICE;
  const workspaceId = overrides.workspaceId ?? WS_ALICE;
  const visibility = overrides.visibility ?? 'public';
  const activeVersion = overrides.activeVersion ?? 1;
  const row: Row = {
    id,
    workspace_id: workspaceId,
    created_by: overrides.createdBy ?? ALICE,
    title: overrides.title ?? 'Alice Notes',
    description: 'Selected notes',
    slug: overrides.slug ?? 'alice-notes',
    visibility,
    active_version: activeVersion,
    dirty: overrides.dirty ?? false,
    dirty_at: overrides.dirty ? NOW_ISO : null,
    last_built_at: NOW_ISO,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
  };
  state.tables.publications.push(row);
  const versions = overrides.versions ?? [{ version: activeVersion }];
  for (const version of versions) {
    const prefix = version.prefix ?? `${workspaceId}/${id}/${version.version}`;
    const manifest = {
      schema: 1,
      generator: 'goosh-hosted-publish',
      title: 'Alice Notes',
      description: 'Selected notes',
      fileCount: 1,
      totalBytes: 13,
      files: [
        { path: 'index.html', bytes: 13, mediaType: 'text/html; charset=utf-8', sha256: 'a'.repeat(64) },
      ],
    };
    state.tables.publication_versions.push({
      id: `${id}-v${version.version}`,
      publication_id: id,
      version: version.version,
      file_count: 1,
      total_bytes: 13,
      manifest,
      storage_prefix: prefix,
      source_document_ids: ['doc-1'],
      source_collection_ids: ['col-1'],
      source_title: 'Alice Notes',
      source_description: 'Selected notes',
      created_by: overrides.createdBy ?? ALICE,
      created_at: NOW_ISO,
    });
    state.storageObjects.set(
      `${prefix}/index.html`,
      new TextEncoder().encode('<h1>Version</h1>'),
    );
    if (version.files?.includes('404.html')) {
      state.storageObjects.set(
        `${prefix}/404.html`,
        new TextEncoder().encode('<h1>Site 404</h1>'),
      );
      (state.tables.publication_versions.at(-1)!.manifest as Row).files = [
        ...((state.tables.publication_versions.at(-1)!.manifest as Row).files as Row[]),
        { path: '404.html', bytes: 18, mediaType: 'text/html; charset=utf-8', sha256: 'b'.repeat(64) },
      ];
    }
  }
  if (overrides.password !== undefined) {
    state.tables.publication_secrets.push({
      publication_id: id,
      password_hash: 'mock-bcrypt-hash',
    });
    state.plainPasswords[id] = overrides.password;
  }
  return row;
}

function siteInput(overrides: Partial<PubSiteInput> = {}): PubSiteInput {
  const slug = overrides.slug ?? 'alice-notes';
  return {
    method: 'GET',
    slug,
    path: '',
    basePath: `/functions/v1/pub-site/${slug}`,
    query: '',
    headers: {},
    config,
    nowMs: NOW_MS,
    fetchImpl: createMock(createState()).fetchImpl,
    storage: createMemoryStorage(createState()),
    ...overrides,
  };
}

function bodyText(value: unknown): string {
  return JSON.stringify(value);
}

function callArgs(state: MockState, name: string): Row[] {
  return state.rpcCalls.filter((call) => call.name === name).map((call) => call.args);
}

describe('publish pure helpers and configuration', () => {
  it('parses publish config with defaults and env overrides', () => {
    const defaults = parsePublishConfig({});
    expect(defaults.tokenSecret).toBe('');
    expect(defaults.maxFiles).toBe(800);
    expect(defaults.maxVersions).toBe(10);
    expect(defaults.gateMaxFailures).toBe(5);
    expect(defaults.gateWindowSeconds).toBe(900);
    expect(defaults.memberLinkTtlSeconds).toBe(86400);
    expect(defaults.gateCookieTtlSeconds).toBe(43200);
    expect(defaults.passwordMinLength).toBe(8);
    expect(defaults.passwordMaxLength).toBe(72);
    expect(defaults.publicBaseUrl).toBeNull();

    const custom = parsePublishConfig({
      ...ENV,
      GOOSH_PUBLISH_MAX_FILES: 'not-a-number',
      GOOSH_PUBLISH_MAX_VERSIONS: '0',
      GOOSH_PUBLISH_GATE_MAX_FAILURES: '7',
      GOOSH_PUBLISH_PUBLIC_BASE_URL: 'https://goosh.example/p/',
    });
    expect(custom.maxFiles).toBe(800);
    expect(custom.maxVersions).toBe(10);
    expect(custom.gateMaxFailures).toBe(7);
    expect(custom.publicBaseUrl).toBe('https://goosh.example/p');
  });

  it('validates slugs, reserved words, and generates safe random slugs', () => {
    expect(isValidPublicationSlug('alice-notes-2')).toBe(true);
    expect(isValidPublicationSlug('a')).toBe(true);
    expect(isValidPublicationSlug('UpperCase')).toBe(false);
    expect(isValidPublicationSlug('has_underscore')).toBe(false);
    expect(isValidPublicationSlug('-leading')).toBe(false);
    expect(isValidPublicationSlug('trailing-')).toBe(false);
    expect(isValidPublicationSlug('double--hyphen')).toBe(false);
    expect(isValidPublicationSlug('api')).toBe(false);
    expect(isValidPublicationSlug('a'.repeat(65))).toBe(false);

    const random = generatePublicationSlug('Secret Notes', 'unlisted', () => 0.25);
    expect(random).toMatch(/^s-[a-z0-9]{20}$/);
    expect(random).not.toContain('secret');
    const password = generatePublicationSlug('Secret Notes', 'password', () => 0.5);
    expect(password).toMatch(/^s-[a-z0-9]{20}$/);
    const publicSlug = generatePublicationSlug('API', 'public', () => 0.5);
    expect(publicSlug).toMatch(/^api-site-[a-z0-9]{6}$/);
    expect(isValidPublicationSlug(publicSlug)).toBe(true);
    const fallback = generatePublicationSlug('!!!', 'members', () => 0.1);
    expect(fallback).toMatch(/^site-[a-z0-9]{6}$/);
  });

  it('resolves safe site paths and rejects traversal/encoded separators', () => {
    expect(resolveSafeSitePath('')).toBe('index.html');
    expect(resolveSafeSitePath('/')).toBe('index.html');
    expect(resolveSafeSitePath('assets/site.css')).toBe('assets/site.css');
    expect(resolveSafeSitePath('docs/')).toBe('docs/index.html');
    expect(resolveSafeSitePath('..%2Fsecret.txt')).toBeNull();
    expect(resolveSafeSitePath('%2e%2e/index.html')).toBeNull();
    expect(resolveSafeSitePath('assets%2Fsite.css')).toBeNull();
    expect(resolveSafeSitePath('assets\\site.css')).toBeNull();
    expect(resolveSafeSitePath('..')).toBeNull();
    expect(resolveSafeSitePath('.hidden')).toBeNull();
    expect(resolveSafeSitePath('/etc/passwd')).toBe('etc/passwd');
    expect(resolveSafeSitePath('a//b')).toBeNull();
    expect(isSafePublishPath('assets/logo.png')).toBe(true);
    expect(isSafePublishPath('../index.html')).toBe(false);
  });

  it('validates snapshots: manifest match, paths, types, encodings, and size caps', async () => {
    const limits = { maxFiles: 20, maxFileBytes: 10000, maxTotalBytes: 30000 };
    const ok = await validatePublishSnapshot(makeSnapshot(), limits, 'Fallback', 'Desc');
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.fileCount).toBe(3);
    expect(ok.files.map((file) => file.path)).toEqual([
      'assets/logo.png',
      'assets/site.css',
      'index.html',
    ]);
    expect(ok.manifest.files.map((file) => file.path)).toEqual([
      'assets/logo.png',
      'assets/site.css',
      'index.html',
    ]);
    expect(JSON.stringify(ok.manifest)).not.toContain('Hello');
    expect(ok.files[0].sha256).toMatch(/^[0-9a-f]{64}$/);

    const withoutManifest = makeSnapshot();
    delete (withoutManifest as Record<string, unknown>).manifest;
    expect((await validatePublishSnapshot(withoutManifest, limits)).ok).toBe(true);

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ files: [] }, 'missing_files'],
      [{ files: [{ path: '../index.html', encoding: 'utf8', data: 'x' }] }, 'unsafe_path'],
      [{ files: [{ path: '/index.html', encoding: 'utf8', data: 'x' }] }, 'unsafe_path'],
      [{ files: [{ path: 'index\\html', encoding: 'utf8', data: 'x' }] }, 'unsafe_path'],
      [{ files: [{ path: 'index.html', encoding: 'base64', data: '***' }] }, 'invalid_encoding'],
      [{ files: [{ path: 'index.pdf', encoding: 'utf8', data: 'x' }] }, 'disallowed_type'],
      [
        {
          files: [
            { path: 'index.html', encoding: 'utf8', data: 'x' },
            { path: 'index.html', encoding: 'utf8', data: 'y' },
          ],
        },
        'duplicate_path',
      ],
      [{ files: [{ path: 'styles.css', encoding: 'utf8', data: 'x' }] }, 'missing_index'],
      [{ files: [{ path: 'index.html', encoding: 'utf8', data: 'x' }], manifest: { files: [] } }, 'manifest_mismatch'],
      [
        {
          files: [{ path: 'index.html', encoding: 'utf8', data: 'x' }],
          manifest: { files: [{ path: 'index.html', bytes: 2, mediaType: 'text/html; charset=utf-8' }] },
        },
        'manifest_mismatch',
      ],
    ];
    for (const [override, reason] of cases) {
      const base = makeSnapshot();
      const result = await validatePublishSnapshot(
        { ...base, ...override, manifest: (override as Row).manifest ?? (('files' in override) ? undefined : base.manifest) },
        limits,
      );
      expect(result.ok, reason).toBe(false);
      if (!result.ok) expect(result.reason).toBe(reason);
    }

    const tooMany = await validatePublishSnapshot(makeSnapshot(), {
      maxFiles: 1,
      maxFileBytes: 10000,
      maxTotalBytes: 30000,
    });
    expect(tooMany).toMatchObject({ ok: false, error: 'too_large', reason: 'too_many_files' });
    const tooLarge = await validatePublishSnapshot(makeSnapshot(), {
      maxFiles: 20,
      maxFileBytes: 10,
      maxTotalBytes: 30000,
    });
    expect(tooLarge).toMatchObject({ ok: false, error: 'too_large' });
    const totalTooLarge = await validatePublishSnapshot(makeSnapshot(), {
      maxFiles: 20,
      maxFileBytes: 10000,
      maxTotalBytes: 20,
    });
    expect(totalTooLarge).toMatchObject({ ok: false, error: 'too_large' });
  });

  it('signs/verifies member and gate tokens with expiry, scope, and tamper rejection', async () => {
    const member = await issueMemberToken({
      secret: SECRET,
      nowMs: NOW_MS,
      ttlSeconds: 3600,
      publicationId: PUB_TEAM,
      workspaceId: WS_TEAM,
      userId: ALICE,
    });
    const valid = await verifyMemberToken(member, {
      secret: SECRET,
      nowMs: NOW_MS + 1000,
      publicationId: PUB_TEAM,
      workspaceId: WS_TEAM,
    });
    expect(valid?.pub).toBe(PUB_TEAM);
    expect(valid?.uid).toBe(ALICE);
    expect(await verifyMemberToken(member, {
      secret: SECRET,
      nowMs: NOW_MS + 3_700_000,
      publicationId: PUB_TEAM,
      workspaceId: WS_TEAM,
    })).toBeNull();
    expect(await verifyMemberToken(member, {
      secret: SECRET,
      nowMs: NOW_MS + 1000,
      publicationId: PUB_ALICE,
      workspaceId: WS_TEAM,
    })).toBeNull();
    expect(await verifyMemberToken(member, {
      secret: SECRET,
      nowMs: NOW_MS + 1000,
      publicationId: PUB_TEAM,
      workspaceId: WS_ALICE,
    })).toBeNull();
    expect(await verifyMemberToken(`${member.slice(0, -2)}xx`, {
      secret: SECRET,
      nowMs: NOW_MS + 1000,
      publicationId: PUB_TEAM,
      workspaceId: WS_TEAM,
    })).toBeNull();
    expect(await verifyMemberToken(member, {
      secret: '',
      nowMs: NOW_MS + 1000,
      publicationId: PUB_TEAM,
      workspaceId: WS_TEAM,
    })).toBeNull();

    const gate = await issueGateToken({
      secret: SECRET,
      nowMs: NOW_MS,
      ttlSeconds: 600,
      publicationId: PUB_BOB,
    });
    expect(await verifyGateToken(gate, {
      secret: SECRET,
      nowMs: NOW_MS + 1000,
      publicationId: PUB_BOB,
    })).not.toBeNull();
    expect(await verifyGateToken(gate, {
      secret: SECRET,
      nowMs: NOW_MS + 601_000,
      publicationId: PUB_BOB,
    })).toBeNull();
    expect(await verifyGateToken(gate, {
      secret: SECRET,
      nowMs: NOW_MS + 1000,
      publicationId: PUB_ALICE,
    })).toBeNull();
    expect(await verifyGateToken(`${gate}x`, {
      secret: SECRET,
      nowMs: NOW_MS + 1000,
      publicationId: PUB_BOB,
    })).toBeNull();
  });
});

describe('pub-publish / pub-rebuild handlers', () => {
  it('publishes a create snapshot: uploads only selected files, stores hashed manifest, clears dirty, returns safe URL', async () => {
    const state = createState();
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);
    const result = await handlePubPublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText(publishBody()),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(result.status).toBe(200);
    const pub = result.body.publication as Row;
    expect(result.body.ok).toBe(true);
    expect(result.body.version).toBe(1);
    expect(result.body.slug).toBe('alice-notes');
    expect(result.body.publicUrl).toBe(
      'https://project.supabase.test/functions/v1/pub-site/alice-notes/',
    );
    expect(result.body.publicPath).toBe('/functions/v1/pub-site/alice-notes/');
    expect(pub.visibility).toBe('public');
    expect(pub.dirty).toBe(false);
    expect(pub.hasPassword).toBe(false);
    expect(pub.sourceDocumentIds).toEqual(['doc-1', 'doc-2']);
    expect(pub.sourceCollectionIds).toEqual(['col-1']);
    expect(JSON.stringify(result.body)).not.toContain('Hello');
    expect(JSON.stringify(result.body)).not.toContain('logo.png');

    expect(state.uploadCalls.map((call) => call.key)).toEqual([
      `${WS_ALICE}/${String(pub.id)}/1/assets/logo.png`,
      `${WS_ALICE}/${String(pub.id)}/1/assets/site.css`,
      `${WS_ALICE}/${String(pub.id)}/1/index.html`,
    ]);
    expect(state.uploadCalls.find((c) => c.key.endsWith('.png'))?.contentType).toBe('image/png');
    const versionRow = state.tables.publication_versions[0];
    const manifest = versionRow.manifest as Row;
    expect(JSON.stringify(manifest)).not.toContain('Hello');
    expect(JSON.stringify(manifest)).not.toContain(PNG_BASE64);
    expect((manifest.files as Row[]).every((entry) => typeof entry.sha256 === 'string')).toBe(true);
    expect(state.tables.publications[0].active_version).toBe(1);
    expect(state.tables.publications[0].dirty).toBe(false);
    expect(callArgs(state, 'pub_activate_version')[0]).toMatchObject({
      p_publication_id: pub.id,
      p_version: 1,
      p_clear_dirty: true,
    });
  });

  it('enforces auth, hosted sync entitlement, self-host free access, membership, and payload validation', async () => {
    const state = createState();
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);

    const unauth = await handlePubPublish({
      authorization: null,
      bodyText: bodyText(publishBody()),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(unauth).toEqual({ status: 401, body: { error: 'unauthorized' } });

    // Bob is a hosted free user (no entitlement) -> 403 sync_required.
    const free = await handlePubPublish({
      authorization: BOB_AUTH,
      bodyText: bodyText(publishBody()),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(free).toEqual({ status: 403, body: { error: 'sync_required' } });

    // Alice must be a member of an explicitly requested workspace.
    const nonMember = await handlePubPublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText(publishBody({ workspaceId: WS_BOB })),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(nonMember).toEqual({ status: 403, body: { error: 'not_member' } });

    // Self-hosted: authenticated Bob can publish for free.
    const selfHost = createState({ hostedMode: false });
    const selfHostMock = createMock(selfHost);
    const selfHostStorage = createMemoryStorage(selfHost);
    const okSelfHost = await handlePubPublish({
      authorization: BOB_AUTH,
      bodyText: bodyText(publishBody({ slug: 'bob-notes', workspaceId: WS_BOB, title: 'Bob Notes' })),
      config,
      nowMs: NOW_MS,
      fetchImpl: selfHostMock.fetchImpl,
      storage: selfHostStorage,
    });
    expect(okSelfHost.status).toBe(200);
    expect(selfHost.tables.publications[0].workspace_id).toBe(WS_BOB);

    // Team workspace member publishes into team workspace.
    const team = await handlePubPublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText(publishBody({ slug: 'team-notes', workspaceId: WS_TEAM, title: 'Team Notes' })),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(team.status).toBe(200);
    expect((team.body.publication as Row).workspaceId).toBe(WS_TEAM);

    // Body over configured limit -> 413 too_large before work.
    const huge = await handlePubPublish({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ ...publishBody(), padding: 'x'.repeat(60000) }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(huge).toEqual({ status: 413, body: { error: 'too_large' } });

    const badCases: Array<[Record<string, unknown>, number, string]> = [
      [{ title: '' }, 400, 'invalid_title'],
      [{ title: 'x'.repeat(161) }, 400, 'invalid_title'],
      [{ visibility: 'secret' }, 400, 'invalid_visibility'],
      [{ slug: 'api' }, 400, 'invalid_slug'],
      [{ slug: 'Has_Underscore' }, 400, 'invalid_slug'],
      [{ visibility: 'password' }, 400, 'password_required'],
      [{ visibility: 'password', password: 'short' }, 400, 'invalid_password'],
      [{ snapshot: { files: [] } }, 400, 'invalid_snapshot'],
      [{ snapshot: makeSnapshot({ files: [{ path: '../x.html', encoding: 'utf8', data: 'x' }] }) }, 400, 'invalid_snapshot'],
      [{ snapshot: { ...makeSnapshot(), files: [{ path: 'a.pdf', encoding: 'utf8', data: 'x' }], manifest: undefined } }, 400, 'invalid_snapshot'],
      [{ snapshot: makeSnapshot({ manifest: { files: [] } }) }, 400, 'invalid_snapshot'],
      [{ sourceDocumentIds: ['x'.repeat(300)] }, 400, 'invalid_snapshot'],
      [{ description: 'x'.repeat(1001) }, 400, 'invalid_description'],
    ];
    for (const [override, status, error] of badCases) {
      const res = await handlePubPublish({
        authorization: ALICE_AUTH,
        bodyText: bodyText(publishBody(override)),
        config,
        nowMs: NOW_MS,
        fetchImpl,
        storage,
      });
      expect(res.status, `${error}`).toBe(status);
      expect(res.body.error, `${error}`).toBe(error);
    }
    expect(state.tables.publications.filter((row) => row.slug === 'team-notes')).toHaveLength(1);

    // Duplicate slug on create -> 409 slug_taken.
    const duplicate = await handlePubPublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText(publishBody({ slug: 'team-notes', title: 'Team Notes' })),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(duplicate).toEqual({ status: 409, body: { error: 'slug_taken' } });
  });

  it('hashes passwords via RPC, never returns/logs them, and swaps visibility secrets safely', async () => {
    const state = createState();
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);
    const password = 'correct horse battery';
    const result = await handlePubPublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText(
        publishBody({
          slug: 'secret-notes',
          visibility: 'password',
          password,
          snapshot: makeSnapshot({ siteTitle: 'Secret Notes' }),
          title: 'Secret Notes',
        }),
      ),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(result.status).toBe(200);
    const pub = result.body.publication as Row;
    expect(pub.visibility).toBe('password');
    expect(pub.hasPassword).toBe(true);
    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain(password);
    expect(serialized).not.toContain('mock-bcrypt-hash');
    expect(serialized).not.toContain('password_hash');
    const setCalls = callArgs(state, 'pub_set_password');
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0].p_password).toBe(password);
    expect(state.tables.publication_secrets[0].password_hash).toBe('mock-bcrypt-hash');
    expect(state.tables.publication_secrets[0].password_hash).not.toBe(password);

    // Switching away from password deletes the secret.
    const updated = await handlePubUpdate({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: pub.id, visibility: 'unlisted' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(updated.status).toBe(200);
    expect((updated.body.publication as Row).visibility).toBe('unlisted');
    expect((updated.body.publication as Row).hasPassword).toBe(false);
    expect(state.tables.publication_secrets).toHaveLength(0);
    expect(callArgs(state, 'pub_delete_password')).toHaveLength(1);

    // Switching back to password without a password is rejected.
    const missing = await handlePubUpdate({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: pub.id, visibility: 'password', password: '' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(missing).toEqual({ status: 400, body: { error: 'password_required' } });

    // Setting a new password, then an update that leaves it blank keeps it.
    const setAgain = await handlePubUpdate({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: pub.id, visibility: 'password', password: 'new password 1' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(setAgain.status).toBe(200);
    expect((setAgain.body.publication as Row).hasPassword).toBe(true);
    const before = callArgs(state, 'pub_set_password').length;
    const kept = await handlePubUpdate({
      authorization: ALICE_AUTH,
      bodyText: bodyText({
        publicationId: pub.id,
        visibility: 'password',
        title: 'Renamed Secret',
        slug: 'renamed-secret',
      }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(kept.status).toBe(200);
    expect(callArgs(state, 'pub_set_password')).toHaveLength(before);
    expect((kept.body.publication as Row).title).toBe('Renamed Secret');
    expect((kept.body.publication as Row).slug).toBe('renamed-secret');
    expect(callArgs(state, 'pub_delete_password')).toHaveLength(1);
  });

  it('generates unguessable slugs for unlisted/password and title slugs for public/members', async () => {
    const state = createState();
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);
    const unlisted = await handlePubPublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText(publishBody({ slug: undefined, visibility: 'unlisted', title: 'Private Mind' })),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
      randomSource: () => 0.42,
    });
    expect(unlisted.status).toBe(200);
    expect(String(unlisted.body.slug)).toMatch(/^s-[a-z0-9]{20}$/);
    const members = await handlePubPublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText(publishBody({ slug: undefined, visibility: 'members', title: 'Team Handbook' })),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
      randomSource: () => 0.42,
    });
    expect(members.status).toBe(200);
    expect(String(members.body.slug)).toMatch(/^team-handbook-[a-z0-9]{6}$/);
  });

  it('rebuilds versions, activates atomically, prunes old versions, and rolls back without clearing dirty', async () => {
    const state = createState();
    seedPublication(state, { versions: [{ version: 1, files: ['404.html'] }] });
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);
    const first = await handlePubRebuild({
      authorization: ALICE_AUTH,
      bodyText: bodyText({
        publicationId: PUB_ALICE,
        title: 'Alice Notes v2',
        visibility: 'unlisted',
        snapshot: makeSnapshot(),
        sourceDocumentIds: ['doc-2'],
      }),
      config,
      nowMs: NOW_MS + 1000,
      fetchImpl,
      storage,
    });
    expect(first.status).toBe(200);
    expect(first.body.version).toBe(2);
    const view = first.body.publication as Row;
    expect(view.activeVersion).toBe(2);
    expect(view.title).toBe('Alice Notes v2');
    expect(view.visibility).toBe('unlisted');
    expect(view.dirty).toBe(false);
    expect(view.versions).toHaveLength(2);
    expect(state.tables.publications[0].active_version).toBe(2);
    expect(state.tables.publications[0].dirty).toBe(false);
    const activate = callArgs(state, 'pub_activate_version').at(-1)!;
    expect(activate.p_version).toBe(2);
    expect(activate.p_clear_dirty).toBe(true);

    // Third and fourth rebuilds exceed maxVersions=3 -> only latest 3 kept.
    for (const version of [3, 4]) {
      const result = await handlePubRebuild({
        authorization: ALICE_AUTH,
        bodyText: bodyText({
          publicationId: PUB_ALICE,
          snapshot: makeSnapshot({ siteTitle: `Alice Notes v${version}` }),
          sourceDocumentIds: ['doc-2'],
        }),
        config,
        nowMs: NOW_MS + version * 1000,
        fetchImpl,
        storage,
      });
      expect(result.status).toBe(200);
      expect(result.body.version).toBe(version);
    }
    const remainingVersions = state.tables.publication_versions
      .filter((row) => row.publication_id === PUB_ALICE)
      .map((row) => row.version)
      .sort();
    expect(remainingVersions).toEqual([2, 3, 4]);
    expect([...state.storageObjects.keys()].some((key) => key.includes(`/${PUB_ALICE}/1/`))).toBe(false);

    // Rollback switches the pointer without clearing dirty.
    state.tables.publications[0].dirty = true;
    state.tables.publications[0].dirty_at = NOW_ISO;
    const rollback = await handlePubRollback({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE, version: 2 }),
      config,
      nowMs: NOW_MS + 9000,
      fetchImpl,
      storage,
    });
    expect(rollback.status).toBe(200);
    expect(rollback.body.version).toBe(2);
    expect((rollback.body.publication as Row).activeVersion).toBe(2);
    expect(state.tables.publications[0].active_version).toBe(2);
    expect(state.tables.publications[0].dirty).toBe(true);
    const rollbackCall = callArgs(state, 'pub_activate_version').at(-1)!;
    expect(rollbackCall.p_clear_dirty).toBe(false);

    const badVersion = await handlePubRollback({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE, version: 99 }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(badVersion).toEqual({ status: 404, body: { error: 'version_not_found' } });
    const badInput = await handlePubRollback({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE, version: 'two' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(badInput.status).toBe(400);
  });

  it('rolls back uploads/rows on failure and keeps the previous active version intact', async () => {
    const state = createState();
    const { fetchImpl } = createMock(state);
    const failingStorage = createMemoryStorage(state);
    state.storageFailPutAt = 1;
    const failedCreate = await handlePubPublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText(publishBody()),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage: failingStorage,
    });
    expect(failedCreate).toEqual({ status: 500, body: { error: 'storage_error' } });
    expect(state.tables.publications).toHaveLength(0);
    expect(state.tables.publication_versions).toHaveLength(0);
    expect(state.storageObjects.size).toBe(0);

    state.storageFailPutAt = null;
    const seeded = createState();
    seedPublication(seeded, { versions: [{ version: 1 }, { version: 2 }], activeVersion: 2 });
    const seededMock = createMock(seeded);
    const rebuildStorage = createMemoryStorage(seeded);
    seeded.storageFailPutAt = 1;
    const failedRebuild = await handlePubRebuild({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE, snapshot: makeSnapshot() }),
      config,
      nowMs: NOW_MS,
      fetchImpl: seededMock.fetchImpl,
      storage: rebuildStorage,
    });
    expect(failedRebuild).toEqual({ status: 500, body: { error: 'storage_error' } });
    expect(seeded.tables.publications[0].active_version).toBe(2);
    expect(
      seeded.tables.publication_versions.filter((row) => row.publication_id === PUB_ALICE),
    ).toHaveLength(2);
    expect([...seeded.storageObjects.keys()].some((key) => key.includes(`/${PUB_ALICE}/3/`))).toBe(false);
  });
});

describe('pub-update / pub-list / pub-unpublish / pub-member-link', () => {
  it('lists only entitled member workspaces with safe metadata and no secrets or manifests', async () => {
    const state = createState();
    seedPublication(state, { id: PUB_ALICE, workspaceId: WS_ALICE, slug: 'alice-notes' });
    seedPublication(state, {
      id: PUB_BOB,
      workspaceId: WS_BOB,
      createdBy: BOB,
      slug: 'bob-notes',
      visibility: 'password',
      password: 'bob password',
    });
    seedPublication(state, {
      id: PUB_TEAM,
      workspaceId: WS_TEAM,
      createdBy: ALICE,
      slug: 'team-notes',
      visibility: 'members',
      dirty: true,
    });
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);

    const aliceList = await handlePubList({
      authorization: ALICE_AUTH,
      bodyText: '',
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(aliceList.status).toBe(200);
    const alicePubs = aliceList.body.publications as Row[];
    expect(alicePubs.map((pub) => pub.slug).sort()).toEqual(['alice-notes', 'team-notes']);
    expect(JSON.stringify(aliceList.body)).not.toContain('bob password');
    expect(JSON.stringify(aliceList.body)).not.toContain('mock-bcrypt-hash');
    expect(JSON.stringify(aliceList.body)).not.toContain('storage_prefix');
    expect(JSON.stringify(aliceList.body)).not.toContain('manifest');
    const team = alicePubs.find((pub) => pub.slug === 'team-notes')!;
    expect(team.dirty).toBe(true);
    expect(team.dirtyAt).toBe(NOW_ISO);
    expect(team.sourceDocumentIds).toEqual(['doc-1']);

    const bobList = await handlePubList({
      authorization: BOB_AUTH,
      bodyText: '',
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(bobList.status).toBe(403);

    const selfHostState = createState({ hostedMode: false });
    seedPublication(selfHostState, { workspaceId: WS_BOB, id: PUB_BOB, slug: 'bob-selfhost' });
    const selfHost = createMock(selfHostState);
    const selfList = await handlePubList({
      authorization: BOB_AUTH,
      bodyText: '',
      config,
      nowMs: NOW_MS,
      fetchImpl: selfHost.fetchImpl,
      storage: createMemoryStorage(selfHostState),
    });
    expect(selfList.status).toBe(200);
    expect((selfList.body.publications as Row[]).map((pub) => pub.slug)).toEqual(['bob-selfhost']);

    const nonMember = await handlePubList({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ workspaceId: WS_BOB }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(nonMember).toEqual({ status: 403, body: { error: 'not_member' } });
  });

  it('updates metadata/visibility with duplicate-slug and non-member protection', async () => {
    const state = createState();
    seedPublication(state, { id: PUB_ALICE, slug: 'alice-notes' });
    seedPublication(state, {
      id: PUB_TEAM,
      workspaceId: WS_TEAM,
      slug: 'team-notes',
      visibility: 'members',
    });
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);
    const dup = await handlePubUpdate({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE, slug: 'team-notes' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(dup).toEqual({ status: 409, body: { error: 'slug_taken' } });
    const bobUpdate = await handlePubUpdate({
      authorization: BOB_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE, title: 'Hacked' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    // Bob is not entitled -> sync_required before membership.
    expect(bobUpdate).toEqual({ status: 403, body: { error: 'sync_required' } });

    const carolState = createState();
    seedPublication(carolState, { id: PUB_ALICE, workspaceId: WS_ALICE });
    const carolMock = createMock(carolState);
    const nonMember = await handlePubUpdate({
      authorization: CAROL_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE, title: 'Nope' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: carolMock.fetchImpl,
      storage: createMemoryStorage(carolState),
    });
    expect(nonMember).toEqual({ status: 403, body: { error: 'not_member' } });
  });

  it('unpublishes: purges storage + rows, is idempotent, and blocks storage failure/non-members', async () => {
    const state = createState();
    seedPublication(state, { id: PUB_ALICE, versions: [{ version: 1 }, { version: 2 }], activeVersion: 2, password: 'password one' });
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);
    storage.removePrefix = async (prefix) => {
      state.calls.push({ url: 'storage', path: '/storage/v1/object/publication-sites', method: 'DELETE', body: { prefix }, headers: {} });
      if (state.storageFailRemove) throw new Error('remove_failed');
      for (const key of [...state.storageObjects.keys()]) {
        if (key.startsWith(`${prefix}/`)) state.storageObjects.delete(key);
      }
    };
    state.storageFailRemove = true;
    const failed = await handlePubUnpublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(failed).toEqual({ status: 500, body: { error: 'storage_error' } });
    expect(state.tables.publications).toHaveLength(1);

    state.storageFailRemove = false;
    const removed = await handlePubUnpublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(removed).toEqual({
      status: 200,
      body: { ok: true, removed: true, publicationId: PUB_ALICE, slug: 'alice-notes' },
    });
    expect(state.tables.publications).toHaveLength(0);
    expect(state.tables.publication_versions).toHaveLength(0);
    expect(state.tables.publication_secrets).toHaveLength(0);
    expect(state.storageObjects.size).toBe(0);
    const prefixCall = state.calls.find((call) => call.path === '/storage/v1/object/publication-sites');
    expect(prefixCall?.body).toEqual({ prefix: `${WS_ALICE}/${PUB_ALICE}` });

    const repeat = await handlePubUnpublish({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
      storage,
    });
    expect(repeat).toEqual({ status: 200, body: { ok: true, removed: false, publicationId: PUB_ALICE } });

    const state2 = createState();
    seedPublication(state2, { id: PUB_ALICE, workspaceId: WS_ALICE });
    const mock2 = createMock(state2);
    const nonMember = await handlePubUnpublish({
      authorization: CAROL_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock2.fetchImpl,
      storage: createMemoryStorage(state2),
    });
    expect(nonMember).toEqual({ status: 403, body: { error: 'not_member' } });
    expect(state2.tables.publications).toHaveLength(1);
  });

  it('issues short-lived signed member links only for members publications by members', async () => {
    const state = createState();
    seedPublication(state, {
      id: PUB_TEAM,
      workspaceId: WS_TEAM,
      slug: 'team-notes',
      visibility: 'members',
    });
    const { fetchImpl } = createMock(state);
    const result = await handlePubMemberLink({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_TEAM }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    const url = String(result.body.url);
    expect(url.startsWith('https://project.supabase.test/functions/v1/pub-site/team-notes/?member_token=')).toBe(true);
    const token = String(result.body.token);
    const verified = await verifyMemberToken(token, {
      secret: SECRET,
      nowMs: NOW_MS + 1000,
      publicationId: PUB_TEAM,
      workspaceId: WS_TEAM,
    });
    expect(verified?.uid).toBe(ALICE);
    expect(result.body.ttlSeconds).toBe(86400);
    expect(result.body.expiresAt).toBe(new Date(NOW_MS + 86400_000).toISOString());
    expect(JSON.stringify(result.body)).not.toContain(SECRET);

    const notMembers = await handlePubMemberLink({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(notMembers.status).toBe(404); // not seeded
    seedPublication(state, { id: PUB_ALICE, slug: 'alice-public', visibility: 'public' });
    const wrongVisibility = await handlePubMemberLink({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_ALICE }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(wrongVisibility).toEqual({ status: 400, body: { error: 'invalid_visibility' } });

    const noSecret = await handlePubMemberLink({
      authorization: ALICE_AUTH,
      bodyText: bodyText({ publicationId: PUB_TEAM }),
      config: { ...config, tokenSecret: '' },
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(noSecret).toEqual({ status: 503, body: { error: 'publishing_not_configured' } });

    const nonMember = await handlePubMemberLink({
      authorization: CAROL_AUTH,
      bodyText: bodyText({ publicationId: PUB_TEAM }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(nonMember).toEqual({ status: 403, body: { error: 'not_member' } });
  });
});

describe('pub-site handler', () => {
  it('serves active-version files with strict CSP/security headers for public sites and denies traversal/old versions', async () => {
    const state = createState();
    seedPublication(state, {
      id: PUB_ALICE,
      slug: 'alice-notes',
      visibility: 'public',
      versions: [
        { version: 1, prefix: `${WS_ALICE}/${PUB_ALICE}/1` },
        { version: 2, prefix: `${WS_ALICE}/${PUB_ALICE}/2`, files: ['404.html'] },
      ],
      activeVersion: 2,
    });
    state.storageObjects.set(
      `${WS_ALICE}/${PUB_ALICE}/2/index.html`,
      new TextEncoder().encode('<h1>Active v2</h1>'),
    );
    state.storageObjects.set(
      `${WS_ALICE}/${PUB_ALICE}/1/index.html`,
      new TextEncoder().encode('<h1>Old v1</h1>'),
    );
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);

    const root = await handlePubSite({
      ...siteInput(),
      fetchImpl,
      storage,
    });
    expect(root.status).toBe(200);
    expect(root.headers['Content-Security-Policy']).toBe(PUBLISH_SITE_CSP);
    expect(root.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(root.headers['Referrer-Policy']).toBe('no-referrer');
    expect(root.headers['X-Frame-Options']).toBe('DENY');
    expect(root.headers['Cache-Control']).toBe('private, max-age=0');
    expect(root.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect(root.headers['X-Robots-Tag']).toBeUndefined();
    expect(new TextDecoder().decode(root.body as Uint8Array)).toBe('<h1>Active v2</h1>');

    const explicit = await handlePubSite({
      ...siteInput(),
      path: 'index.html',
      fetchImpl,
      storage,
    });
    expect(explicit.status).toBe(200);

    const head = await handlePubSite({
      ...siteInput(),
      method: 'HEAD',
      fetchImpl,
      storage,
    });
    expect(head.status).toBe(200);
    expect(head.body).toBe('');
    expect(head.headers['Content-Length']).toBe(String(new TextEncoder().encode('<h1>Active v2</h1>').length));

    const old = await handlePubSite({
      ...siteInput(),
      path: 'index.html',
      fetchImpl,
      storage,
    });
    expect(old.status).toBe(200);

    // Unknown file serves the site 404.html with status 404.
    const notFound = await handlePubSite({
      ...siteInput(),
      path: 'missing.html',
      fetchImpl,
      storage,
    });
    expect(notFound.status).toBe(404);
    expect(new TextDecoder().decode(notFound.body as Uint8Array)).toContain('Site 404');

    // Traversal / encoded separators never reach Storage and return 404.
    for (const unsafe of ['..%2Findex.html', '%2e%2e/index.html', 'assets%2Flogo.png', '..', 'a\\b']) {
      const res = await handlePubSite({
        ...siteInput(),
        path: unsafe,
        fetchImpl,
        storage,
      });
      expect(res.status, unsafe).toBe(404);
    }

    const post = await handlePubSite({
      ...siteInput(),
      method: 'POST',
      path: 'index.html',
      fetchImpl,
      storage,
    });
    expect(post.status).toBe(405);
    expect(post.headers.Allow).toBe('GET, HEAD');

    const missingPub = await handlePubSite({
      ...siteInput({ slug: 'missing-site' }),
      fetchImpl,
      storage,
    });
    expect(missingPub.status).toBe(404);
    expect(missingPub.body).toBe('Not found');

    const missingObjectState = createState();
    seedPublication(missingObjectState, { id: PUB_ALICE, slug: 'alice-notes' });
    const missingObject = await handlePubSite({
      ...siteInput(),
      fetchImpl: createMock(missingObjectState).fetchImpl,
      storage: createMemoryStorage(missingObjectState),
    });
    // storage contains seeded index.html in seedPublication; remove it.
    missingObjectState.storageObjects.clear();
    const gone = await handlePubSite({
      ...siteInput(),
      fetchImpl: createMock(missingObjectState).fetchImpl,
      storage: createMemoryStorage(missingObjectState),
    });
    expect(missingObject.status).toBe(200);
    expect(gone.status).toBe(404);
  });

  it('adds X-Robots-Tag: noindex, nofollow for unlisted sites', async () => {
    const state = createState();
    seedPublication(state, { id: PUB_ALICE, slug: 'quiet-notes', visibility: 'unlisted' });
    const { fetchImpl } = createMock(state);
    const res = await handlePubSite({
      ...siteInput({ slug: 'quiet-notes' }),
      fetchImpl,
      storage: createMemoryStorage(state),
    });
    expect(res.status).toBe(200);
    expect(res.headers['X-Robots-Tag']).toBe('noindex, nofollow');
    expect(res.headers['Content-Security-Policy']).toBe(PUBLISH_SITE_CSP);
  });

  it('gates password sites with signed cookies, verifies via RPC with hashed client keys, and rate-limits', async () => {
    const state = createState();
    seedPublication(state, {
      id: PUB_BOB,
      workspaceId: WS_BOB,
      createdBy: BOB,
      slug: 'bob-secret',
      visibility: 'password',
      password: 'correct horse battery',
    });
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);
    const slug = 'bob-secret';

    const gateGet = await handlePubSite({
      ...siteInput({ slug }),
      fetchImpl,
      storage,
    });
    expect(gateGet.status).toBe(200);
    const gateHtml = String(gateGet.body);
    expect(gateHtml).toContain('Protected page');
    expect(gateHtml).toContain('name="password"');
    expect(gateHtml).toContain('action="/functions/v1/pub-site/bob-secret/__gate"');
    expect(gateHtml).not.toContain('Alice Notes');
    expect(gateHtml).not.toContain('index.html');
    expect(gateGet.headers['Content-Security-Policy']).toContain("default-src 'none'");
    expect(gateGet.headers['Content-Security-Policy']).toContain("form-action 'self'");
    expect(gateGet.headers['Cache-Control']).toBe('private, no-store');
    expect(gateGet.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(gateGet.headers['X-Robots-Tag']).toBe('noindex, nofollow');

    const wrong = await handlePubSite({
      ...siteInput({ slug }),
      method: 'POST',
      path: '__gate',
      bodyText: 'password=wrong-password&next=index.html',
      clientKey: '203.0.113.9',
      fetchImpl,
      storage,
    });
    expect(wrong.status).toBe(401);
    expect(String(wrong.body)).toContain('Incorrect password');
    expect(String(wrong.body)).not.toContain('wrong-password');
    const verifyCalls = callArgs(state, 'pub_verify_password');
    expect(verifyCalls).toHaveLength(1);
    expect(verifyCalls[0].p_client_key_hash).not.toContain('203.0.113.9');
    expect(String(verifyCalls[0].p_client_key_hash)).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyCalls[0].p_max_failures).toBe(5);
    expect(verifyCalls[0].p_window_seconds).toBe(900);

    // 4 more wrong attempts -> 5 recorded; 6th returns 429.
    for (let i = 0; i < 4; i += 1) {
      const res = await handlePubSite({
        ...siteInput({ slug }),
        method: 'POST',
        path: '__gate',
        bodyText: 'password=wrong-password&next=',
        clientKey: '203.0.113.9',
        fetchImpl,
        storage,
      });
      expect(res.status).toBe(401);
    }
    const limited = await handlePubSite({
      ...siteInput({ slug }),
      method: 'POST',
      path: '__gate',
      bodyText: 'password=correct horse battery&next=',
      clientKey: '203.0.113.9',
      fetchImpl,
      storage,
    });
    expect(limited.status).toBe(429);
    expect(String(limited.body)).toContain('Too many attempts');

    const success = await handlePubSite({
      ...siteInput({ slug }),
      method: 'POST',
      path: '__gate',
      bodyText: 'password=correct+horse+battery&next=assets%2Fsite.css',
      clientKey: '198.51.100.7',
      fetchImpl,
      storage,
    });
    expect(success.status).toBe(303);
    expect(success.headers.Location).toBe('/functions/v1/pub-site/bob-secret/assets/site.css');
    const setCookie = success.headers['Set-Cookie'];
    expect(setCookie).toContain(`${GATE_TOKEN_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/functions/v1/pub-site/bob-secret');
    expect(setCookie).toContain('Max-Age=43200');
    expect(setCookie).not.toContain('correct horse battery');
    const cookieValue = setCookie.split(';')[0].split('=')[1];
    expect(await verifyGateToken(cookieValue, {
      secret: SECRET,
      nowMs: NOW_MS,
      publicationId: PUB_BOB,
    })).not.toBeNull();

    const allowed = await handlePubSite({
      ...siteInput({ slug }),
      headers: { cookie: `${GATE_TOKEN_COOKIE}=${cookieValue}` },
      fetchImpl,
      storage,
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers['Content-Security-Policy']).toBe(PUBLISH_SITE_CSP);
    expect(allowed.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect(allowed.headers['X-Robots-Tag']).toBe('noindex, nofollow');

    // Tampered, expired, and cross-publication cookies fall back to the gate.
    const tampered = await handlePubSite({
      ...siteInput({ slug }),
      headers: { cookie: `${GATE_TOKEN_COOKIE}=${cookieValue}x` },
      fetchImpl,
      storage,
    });
    expect(tampered.status).toBe(200);
    expect(String(tampered.body)).toContain('Protected page');
    const expired = await handlePubSite({
      ...siteInput({ slug }),
      nowMs: NOW_MS + 43_200_000 + 1000,
      headers: { cookie: `${GATE_TOKEN_COOKIE}=${cookieValue}` },
      fetchImpl,
      storage,
    });
    expect(String(expired.body)).toContain('Protected page');
    const wrongPubToken = await issueGateToken({
      secret: SECRET,
      nowMs: NOW_MS,
      ttlSeconds: 600,
      publicationId: PUB_ALICE,
    });
    const crossPub = await handlePubSite({
      ...siteInput({ slug }),
      headers: { cookie: `${GATE_TOKEN_COOKIE}=${wrongPubToken}` },
      fetchImpl,
      storage,
    });
    expect(String(crossPub.body)).toContain('Protected page');

    // Missing token secret fails closed (no site content).
    const noSecret = await handlePubSite({
      ...siteInput({ slug, config: { ...config, tokenSecret: '' } }),
      fetchImpl,
      storage,
    });
    expect(noSecret.status).toBe(503);
    expect(String(noSecret.body)).not.toContain('Active v2');

    const nonPasswordGate = await handlePubSite({
      ...siteInput(),
      method: 'POST',
      path: '__gate',
      bodyText: 'password=x',
      fetchImpl,
      storage,
    });
    expect(nonPasswordGate.status).toBe(404);
  });

  it('gates members-only sites with signed member links/cookies and rejects tampered/expired/missing tokens', async () => {
    const state = createState();
    seedPublication(state, {
      id: PUB_TEAM,
      workspaceId: WS_TEAM,
      slug: 'team-notes',
      visibility: 'members',
    });
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);
    const token = await issueMemberToken({
      secret: SECRET,
      nowMs: NOW_MS,
      ttlSeconds: 3600,
      publicationId: PUB_TEAM,
      workspaceId: WS_TEAM,
      userId: ALICE,
    });

    const unauth = await handlePubSite({
      ...siteInput({ slug: 'team-notes' }),
      fetchImpl,
      storage,
    });
    expect(unauth.status).toBe(401);
    expect(String(unauth.body)).toContain('Members only');
    expect(String(unauth.body)).not.toContain('Version');
    expect(String(unauth.body)).not.toContain('index.html');
    expect(unauth.headers['Content-Security-Policy']).toContain("default-src 'none'");
    expect(unauth.headers['X-Robots-Tag']).toBe('noindex, nofollow');

    const query = `?member_token=${encodeURIComponent(token)}`;
    const queryAccess = await handlePubSite({
      ...siteInput({ slug: 'team-notes', query }),
      fetchImpl,
      storage,
    });
    expect(queryAccess.status).toBe(303);
    expect(queryAccess.headers.Location).toBe('/functions/v1/pub-site/team-notes/');
    const setCookie = queryAccess.headers['Set-Cookie'];
    expect(setCookie).toContain(`${MEMBER_TOKEN_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/functions/v1/pub-site/team-notes');
    expect(setCookie).not.toContain(SECRET);

    const cookieAccess = await handlePubSite({
      ...siteInput({ slug: 'team-notes' }),
      headers: { cookie: `${MEMBER_TOKEN_COOKIE}=${token}` },
      fetchImpl,
      storage,
    });
    expect(cookieAccess.status).toBe(200);
    expect(cookieAccess.headers['Content-Security-Policy']).toBe(PUBLISH_SITE_CSP);
    expect(cookieAccess.headers['X-Robots-Tag']).toBe('noindex, nofollow');
    expect(new TextDecoder().decode(cookieAccess.body as Uint8Array)).toBe('<h1>Version</h1>');

    const headerAccess = await handlePubSite({
      ...siteInput({ slug: 'team-notes' }),
      headers: { 'x-goosh-member-token': token },
      fetchImpl,
      storage,
    });
    expect(headerAccess.status).toBe(200);

    const tampered = await handlePubSite({
      ...siteInput({ slug: 'team-notes', query: `?member_token=${encodeURIComponent(token)}x` }),
      fetchImpl,
      storage,
    });
    expect(tampered.status).toBe(401);
    const expiredToken = await issueMemberToken({
      secret: SECRET,
      nowMs: NOW_MS,
      ttlSeconds: 60,
      publicationId: PUB_TEAM,
      workspaceId: WS_TEAM,
      userId: ALICE,
    });
    const expired = await handlePubSite({
      ...siteInput({ slug: 'team-notes' }),
      nowMs: NOW_MS + 61_000,
      headers: { cookie: `${MEMBER_TOKEN_COOKIE}=${expiredToken}` },
      fetchImpl,
      storage,
    });
    expect(expired.status).toBe(401);
    const wrongPub = await issueMemberToken({
      secret: SECRET,
      nowMs: NOW_MS,
      ttlSeconds: 3600,
      publicationId: PUB_ALICE,
      workspaceId: WS_TEAM,
      userId: ALICE,
    });
    const wrongPubRes = await handlePubSite({
      ...siteInput({ slug: 'team-notes' }),
      headers: { cookie: `${MEMBER_TOKEN_COOKIE}=${wrongPub}` },
      fetchImpl,
      storage,
    });
    expect(wrongPubRes.status).toBe(401);

    const noSecret = await handlePubSite({
      ...siteInput({ slug: 'team-notes', config: { ...config, tokenSecret: '' } }),
      fetchImpl,
      storage,
    });
    expect(noSecret.status).toBe(503);
    expect(String(noSecret.body)).not.toContain('Version');
  });

  it('returns 404 for removed publications and unknown methods/slugs, and hides storage errors', async () => {
    const state = createState();
    const { fetchImpl } = createMock(state);
    const storage = createMemoryStorage(state);
    const missing = await handlePubSite({ ...siteInput(), fetchImpl, storage });
    expect(missing.status).toBe(404);
    expect(missing.body).toBe('Not found');
    expect(missing.headers['Content-Security-Policy']).toBe(PUBLISH_SITE_CSP);
    expect(missing.headers['X-Content-Type-Options']).toBe('nosniff');

    const badSlug = await handlePubSite({ ...siteInput({ slug: '..' }), fetchImpl, storage });
    expect(badSlug.status).toBe(404);
    seedPublication(state, { id: PUB_ALICE, slug: 'alice-notes' });
    const put = await handlePubSite({ ...siteInput(), method: 'PUT', fetchImpl, storage });
    expect(put.status).toBe(405);
    expect(put.headers.Allow).toBe('GET, HEAD');

    // Manifest with unsafe path is ignored (fail closed).
    const badState = createState();
    seedPublication(badState, { id: PUB_ALICE, slug: 'bad-manifest' });
    const badVersion = badState.tables.publication_versions[0];
    (badVersion.manifest as Row).files = [
      { path: '../secret.txt', bytes: 1, mediaType: 'text/plain; charset=utf-8' },
    ];
    const badRes = await handlePubSite({
      ...siteInput({ slug: 'bad-manifest' }),
      fetchImpl: createMock(badState).fetchImpl,
      storage: createMemoryStorage(badState),
    });
    expect(badRes.status).toBe(404);
  });
});

