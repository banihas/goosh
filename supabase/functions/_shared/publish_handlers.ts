// Server-side handlers for Goosh hosted web publishing (Phase 7b).
// Edge entrypoints are thin wrappers; Vitest exercises these with injected
// auth/REST/Storage/RPC mocks and no real network.

import {
  isEntitlementActive,
  type EntitlementRow,
} from './paddle.ts';
import {
  authenticateRequest,
  deleteStorageObjectsByPrefix,
  fetchEntitlementByUserId,
  readJson,
  serviceHeaders,
} from './supabase_rest.ts';
import {
  asFiniteInt,
  asRecord,
  asString,
  gateCookiePath,
  generatePublicationSlug,
  isPublishVisibility,
  isSafePublishPath,
  isValidPublicationSlug,
  issueGateToken,
  issueMemberToken,
  mediaTypeForPublishPath,
  normalizePublicationSlug,
  parseJsonRecord,
  parsePublishConfig,
  publicSitePath,
  publicSiteUrl,
  PUBLICATION_BUCKET,
  PUBLISH_SITE_CSP,
  GATE_TOKEN_COOKIE,
  MEMBER_TOKEN_COOKIE,
  resolveSafeSitePath,
  sha256HexText,
  validatePublishSnapshot,
  validateSourceIds,
  verifyGateToken,
  verifyMemberToken,
  type PublishConfig,
  type PublishVisibility,
} from './publish.ts';

export { parsePublishConfig };

export interface HttpResult {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

export interface PublishStorageObject {
  bytes: Uint8Array;
  contentType: string | null;
}

export interface PublishStorage {
  putObject(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  getObject(key: string): Promise<PublishStorageObject | null>;
  removePrefix(prefix: string): Promise<void>;
}

export interface PublishHandlerInput {
  authorization: string | null;
  bodyText: string;
  config: PublishConfig;
  nowMs?: number;
  fetchImpl?: typeof fetch;
  storage?: PublishStorage;
  randomSource?: () => number;
}

export interface PubSiteInput {
  method: string;
  slug: string;
  /** Raw path after the slug, without leading slash (may contain % escapes). */
  path: string;
  /** Public URL path of the publication, e.g. /functions/v1/pub-site/<slug>. */
  basePath: string;
  query?: string;
  headers: Record<string, string | undefined>;
  bodyText?: string;
  clientKey?: string;
  config: PublishConfig;
  nowMs?: number;
  fetchImpl?: typeof fetch;
  storage?: PublishStorage;
}

export interface PubSiteResult {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array | string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(raw: unknown): raw is string {
  return typeof raw === 'string' && UUID_PATTERN.test(raw.trim());
}

class PublishRestError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(`publish_rest_${status}`);
    this.name = 'PublishRestError';
    this.status = status;
    this.detail = detail;
  }
}

async function readBodyJson<T>(response: Response): Promise<T | null> {
  return readJson<T>(response);
}

function restUrl(config: PublishConfig, path: string): string {
  return `${config.supabaseUrl}/rest/v1/${path}`;
}

async function restGet<T>(
  config: PublishConfig,
  path: string,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(restUrl(config, path), {
    method: 'GET',
    headers: serviceHeaders(config),
  });
  if (!response.ok) {
    let detail = '';
    try {
      detail = await response.text();
    } catch {
      detail = '';
    }
    throw new PublishRestError(response.status, detail);
  }
  const data = await readBodyJson<T>(response);
  if (data === null) throw new PublishRestError(response.status, 'empty_body');
  return data;
}

async function restWrite(
  config: PublishConfig,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  prefer: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const response = await fetchImpl(restUrl(config, path), {
    method,
    headers: serviceHeaders(config, { Prefer: prefer }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    let detail = '';
    try {
      detail = await response.text();
    } catch {
      detail = '';
    }
    throw new PublishRestError(response.status, detail);
  }
}

async function rpcCall<T>(
  config: PublishConfig,
  name: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(`${config.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: serviceHeaders(config),
    body: JSON.stringify(args),
  });
  if (!response.ok) {
    let detail = '';
    try {
      detail = await response.text();
    } catch {
      detail = '';
    }
    throw new PublishRestError(response.status, detail);
  }
  if (response.status === 204) return null as T;
  return (await readBodyJson<T>(response)) as T;
}

function encodeStorageKey(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function createPublishStorage(
  config: PublishConfig,
  fetchImpl: typeof fetch = fetch,
): PublishStorage {
  return {
    async putObject(key, bytes, contentType): Promise<void> {
      const response = await fetchImpl(
        `${config.supabaseUrl}/storage/v1/object/${PUBLICATION_BUCKET}/${encodeStorageKey(key)}`,
        {
          method: 'POST',
          headers: serviceHeaders(config, {
            'Content-Type': contentType,
            'x-upsert': 'true',
            Accept: 'application/json',
          }),
          body: bytes as unknown as BodyInit,
        },
      );
      if (!response.ok) {
        throw new PublishRestError(response.status, 'storage_put');
      }
    },
    async getObject(key): Promise<PublishStorageObject | null> {
      const response = await fetchImpl(
        `${config.supabaseUrl}/storage/v1/object/${PUBLICATION_BUCKET}/${encodeStorageKey(key)}`,
        {
          method: 'GET',
          headers: serviceHeaders(config, { Accept: '*/*' }),
        },
      );
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new PublishRestError(response.status, 'storage_get');
      }
      const buffer = await response.arrayBuffer();
      return {
        bytes: new Uint8Array(buffer),
        contentType: response.headers.get('content-type'),
      };
    },
    async removePrefix(prefix): Promise<void> {
      await deleteStorageObjectsByPrefix(
        config,
        PUBLICATION_BUCKET,
        prefix,
        fetchImpl,
      );
    },
  };
}

async function safeRemovePrefix(
  storage: PublishStorage,
  prefix: string,
): Promise<void> {
  try {
    await storage.removePrefix(prefix);
  } catch {
    // Storage cleanup triggers still remove DB rows; retries/retention purge
    // are the safety net for raw backend objects.
  }
}

// ---------------------------------------------------------------------------
// Access and workspace helpers
// ---------------------------------------------------------------------------

interface PublishAccess {
  userId: string;
  email: string;
  hosted: boolean;
}

async function fetchHostedMode(
  config: PublishConfig,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const rows = await restGet<unknown[]>(
    config,
    'billing_settings?id=eq.true&select=hosted_mode&limit=1',
    fetchImpl,
  );
  if (!Array.isArray(rows) || rows.length === 0) return false;
  return asRecord(rows[0])?.hosted_mode === true;
}

async function requirePublishAccess(
  input: PublishHandlerInput,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; access: PublishAccess } | { ok: false; response: HttpResult }> {
  const { config, nowMs = Date.now() } = input;
  let user: { id: string; email: string } | null;
  try {
    user = await authenticateRequest(input.authorization, config, fetchImpl);
  } catch {
    return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
  }
  if (!user) {
    return { ok: false, response: { status: 401, body: { error: 'unauthorized' } } };
  }
  let hosted = true;
  try {
    hosted = await fetchHostedMode(config, fetchImpl);
  } catch {
    return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
  }
  if (hosted) {
    let entitlement: EntitlementRow | null;
    try {
      entitlement = await fetchEntitlementByUserId(config, user.id, fetchImpl);
    } catch {
      return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
    }
    if (
      !entitlement ||
      (entitlement.tier !== 'sync' && entitlement.tier !== 'ask') ||
      !isEntitlementActive(entitlement, nowMs)
    ) {
      return { ok: false, response: { status: 403, body: { error: 'sync_required' } } };
    }
  }
  return {
    ok: true,
    access: { userId: user.id, email: user.email, hosted },
  };
}

async function isWorkspaceMember(
  config: PublishConfig,
  workspaceId: string,
  userId: string,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const rows = await restGet<unknown[]>(
    config,
    `workspace_members?workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(userId)}&select=role&limit=1`,
    fetchImpl,
  );
  return Array.isArray(rows) && rows.length > 0;
}

async function resolveCreateWorkspace(
  input: PublishHandlerInput,
  access: PublishAccess,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; workspaceId: string } | { ok: false; response: HttpResult }> {
  const raw = body.workspaceId;
  if (raw !== undefined && raw !== null && raw !== '') {
    if (!isUuid(raw)) {
      return { ok: false, response: { status: 400, body: { error: 'invalid_workspace' } } };
    }
    let member = false;
    try {
      member = await isWorkspaceMember(input.config, raw.trim(), access.userId, fetchImpl);
    } catch {
      return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
    }
    if (!member) {
      return { ok: false, response: { status: 403, body: { error: 'not_member' } } };
    }
    return { ok: true, workspaceId: raw.trim() };
  }
  try {
    const created = await rpcCall<unknown>(
      input.config,
      'create_personal_workspace',
      { p_user_id: access.userId },
      fetchImpl,
    );
    if (isUuid(created)) return { ok: true, workspaceId: created.trim() };
  } catch {
    // fall through to error envelope
  }
  return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
}

interface PublicationRow {
  id: string;
  workspace_id: string;
  created_by: string | null;
  title: string;
  description: string;
  slug: string;
  visibility: PublishVisibility;
  active_version: number;
  dirty: boolean;
  dirty_at: string | null;
  last_built_at: string | null;
  created_at: string;
  updated_at: string;
}

interface PublicationVersionRow {
  publication_id?: string;
  version: number;
  file_count: number;
  total_bytes: number;
  created_at: string;
  source_document_ids?: unknown;
  source_collection_ids?: unknown;
  source_title?: string;
  source_description?: string;
  storage_prefix?: string;
  manifest?: unknown;
}

function parsePublicationRow(raw: unknown): PublicationRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const workspaceId = asString(record.workspace_id);
  const slug = asString(record.slug);
  const visibility = record.visibility;
  if (!isUuid(id) || !isUuid(workspaceId) || !slug || !isPublishVisibility(visibility)) {
    return null;
  }
  const activeVersion = asFiniteInt(record.active_version);
  if (activeVersion === null || activeVersion < 1) return null;
  return {
    id,
    workspace_id: workspaceId,
    created_by: typeof record.created_by === 'string' ? record.created_by : null,
    title: asString(record.title),
    description: asString(record.description),
    slug,
    visibility,
    active_version: activeVersion,
    dirty: record.dirty === true,
    dirty_at: typeof record.dirty_at === 'string' ? record.dirty_at : null,
    last_built_at: typeof record.last_built_at === 'string' ? record.last_built_at : null,
    created_at: asString(record.created_at),
    updated_at: asString(record.updated_at),
  };
}

function parseVersionRow(raw: unknown): PublicationVersionRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const version = asFiniteInt(record.version);
  if (version === null || version < 1) return null;
  const fileCount = asFiniteInt(record.file_count) ?? 0;
  const totalBytes = asFiniteInt(record.total_bytes) ?? 0;
  return {
    publication_id:
      typeof record.publication_id === 'string' ? record.publication_id : undefined,
    version,
    file_count: Math.max(0, fileCount),
    total_bytes: Math.max(0, totalBytes),
    created_at: asString(record.created_at),
    source_document_ids: record.source_document_ids,
    source_collection_ids: record.source_collection_ids,
    source_title: asString(record.source_title),
    source_description: asString(record.source_description),
    storage_prefix: typeof record.storage_prefix === 'string' ? record.storage_prefix : undefined,
    manifest: record.manifest,
  };
}

function stringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string');
}

async function loadPublicationRow(
  config: PublishConfig,
  publicationId: string,
  fetchImpl: typeof fetch,
): Promise<PublicationRow | null> {
  const rows = await restGet<unknown[]>(
    config,
    `publications?id=eq.${encodeURIComponent(publicationId)}&select=*&limit=1`,
    fetchImpl,
  );
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return parsePublicationRow(rows[0]);
}

async function loadOwnedPublication(
  input: PublishHandlerInput,
  access: PublishAccess,
  rawPublicationId: unknown,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; pub: PublicationRow } | { ok: false; response: HttpResult }> {
  if (!isUuid(rawPublicationId)) {
    return { ok: false, response: { status: 400, body: { error: 'invalid_publication' } } };
  }
  let pub: PublicationRow | null;
  try {
    pub = await loadPublicationRow(input.config, rawPublicationId.trim(), fetchImpl);
  } catch {
    return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
  }
  if (!pub) {
    return { ok: false, response: { status: 404, body: { error: 'not_found' } } };
  }
  let member = false;
  try {
    member = await isWorkspaceMember(
      input.config,
      pub.workspace_id,
      access.userId,
      fetchImpl,
    );
  } catch {
    return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
  }
  if (!member) {
    return { ok: false, response: { status: 403, body: { error: 'not_member' } } };
  }
  return { ok: true, pub };
}

async function hasPublicationSecret(
  config: PublishConfig,
  publicationId: string,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const rows = await restGet<unknown[]>(
    config,
    `publication_secrets?publication_id=eq.${encodeURIComponent(publicationId)}&select=publication_id&limit=1`,
    fetchImpl,
  );
  return Array.isArray(rows) && rows.length > 0;
}

async function slugExists(
  config: PublishConfig,
  slug: string,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const rows = await restGet<unknown[]>(
    config,
    `publications?slug=eq.${encodeURIComponent(slug)}&select=id&limit=1`,
    fetchImpl,
  );
  return Array.isArray(rows) && rows.length > 0;
}

async function nextVersionNumber(
  config: PublishConfig,
  publicationId: string,
  fetchImpl: typeof fetch,
): Promise<number> {
  const rows = await restGet<unknown[]>(
    config,
    `publication_versions?publication_id=eq.${encodeURIComponent(publicationId)}&select=version&order=version.desc&limit=1`,
    fetchImpl,
  );
  if (!Array.isArray(rows) || rows.length === 0) return 1;
  const latest = asFiniteInt(asRecord(rows[0])?.version) ?? 0;
  return latest + 1;
}

function newUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (token) => {
    const value = Math.floor(Math.random() * 16);
    const nibble = token === 'x' ? value : (value & 0x3) | 0x8;
    return nibble.toString(16);
  });
}

// ---------------------------------------------------------------------------
// Publication views (safe metadata only; never manifests' contents or hashes)
// ---------------------------------------------------------------------------

async function fetchVersionsForPublications(
  config: PublishConfig,
  publicationIds: string[],
  fetchImpl: typeof fetch,
): Promise<Map<string, PublicationVersionRow[]>> {
  const map = new Map<string, PublicationVersionRow[]>();
  if (publicationIds.length === 0) return map;
  const rows = await restGet<unknown[]>(
    config,
    `publication_versions?publication_id=in.(${publicationIds.join(',')})&select=publication_id,version,file_count,total_bytes,created_at,source_document_ids,source_collection_ids,source_title,source_description&order=version.desc&limit=2000`,
    fetchImpl,
  );
  for (const raw of Array.isArray(rows) ? rows : []) {
    const row = parseVersionRow(raw);
    if (!row || !row.publication_id) continue;
    const list = map.get(row.publication_id) ?? [];
    list.push(row);
    map.set(row.publication_id, list);
  }
  for (const list of map.values()) list.sort((a, b) => b.version - a.version);
  return map;
}

async function fetchSecretPublicationIds(
  config: PublishConfig,
  publicationIds: string[],
  fetchImpl: typeof fetch,
): Promise<Set<string>> {
  if (publicationIds.length === 0) return new Set();
  const rows = await restGet<unknown[]>(
    config,
    `publication_secrets?publication_id=in.(${publicationIds.join(',')})&select=publication_id&limit=1000`,
    fetchImpl,
  );
  const set = new Set<string>();
  for (const raw of Array.isArray(rows) ? rows : []) {
    const record = asRecord(raw);
    const id = asString(record?.publication_id);
    if (id) set.add(id);
  }
  return set;
}

function buildPublicationView(
  config: PublishConfig,
  pub: PublicationRow,
  versions: PublicationVersionRow[],
  hasPassword: boolean,
): Record<string, unknown> {
  const active =
    versions.find((version) => version.version === pub.active_version) ?? null;
  return {
    id: pub.id,
    workspaceId: pub.workspace_id,
    createdBy: pub.created_by,
    slug: pub.slug,
    title: pub.title,
    description: pub.description,
    visibility: pub.visibility,
    activeVersion: pub.active_version,
    dirty: pub.dirty,
    dirtyAt: pub.dirty_at,
    lastBuiltAt: pub.last_built_at,
    createdAt: pub.created_at,
    updatedAt: pub.updated_at,
    publicUrl: publicSiteUrl(config, pub.slug),
    publicPath: publicSitePath(pub.slug),
    hasPassword,
    sourceDocumentIds: stringArray(active?.source_document_ids),
    sourceCollectionIds: stringArray(active?.source_collection_ids),
    sourceTitle: active?.source_title ?? '',
    sourceDescription: active?.source_description ?? '',
    versions: versions.map((version) => ({
      version: version.version,
      fileCount: version.file_count,
      totalBytes: version.total_bytes,
      createdAt: version.created_at,
      active: version.version === pub.active_version,
    })),
  };
}

async function loadPublicationView(
  config: PublishConfig,
  publicationId: string,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown> | null> {
  const pub = await loadPublicationRow(config, publicationId, fetchImpl);
  if (!pub) return null;
  const [versionsMap, secrets] = await Promise.all([
    fetchVersionsForPublications(config, [pub.id], fetchImpl),
    fetchSecretPublicationIds(config, [pub.id], fetchImpl),
  ]);
  return buildPublicationView(config, pub, versionsMap.get(pub.id) ?? [], secrets.has(pub.id));
}

function minimalPublicationView(
  config: PublishConfig,
  fields: {
    id: string;
    workspaceId: string;
    createdBy: string;
    title: string;
    description: string;
    slug: string;
    visibility: PublishVisibility;
    activeVersion: number;
    lastBuiltAt: string;
    hasPassword: boolean;
    sourceDocumentIds: string[];
    sourceCollectionIds: string[];
    sourceTitle: string;
    sourceDescription: string;
    versions?: PublicationVersionRow[];
  },
): Record<string, unknown> {
  const versions = fields.versions ?? [];
  return {
    id: fields.id,
    workspaceId: fields.workspaceId,
    createdBy: fields.createdBy,
    slug: fields.slug,
    title: fields.title,
    description: fields.description,
    visibility: fields.visibility,
    activeVersion: fields.activeVersion,
    dirty: false,
    dirtyAt: null,
    lastBuiltAt: fields.lastBuiltAt,
    createdAt: fields.lastBuiltAt,
    updatedAt: fields.lastBuiltAt,
    publicUrl: publicSiteUrl(config, fields.slug),
    publicPath: publicSitePath(fields.slug),
    hasPassword: fields.hasPassword,
    sourceDocumentIds: fields.sourceDocumentIds,
    sourceCollectionIds: fields.sourceCollectionIds,
    sourceTitle: fields.sourceTitle,
    sourceDescription: fields.sourceDescription,
    versions: versions.map((version) => ({
      version: version.version,
      fileCount: version.file_count,
      totalBytes: version.total_bytes,
      createdAt: version.created_at,
      active: version.version === fields.activeVersion,
    })),
  };
}

// ---------------------------------------------------------------------------
// Publish / rebuild / update
// ---------------------------------------------------------------------------

interface ParsedMetadata {
  title: string;
  description: string;
  visibility: PublishVisibility;
  slug: string;
  password: string | undefined;
  hasSecret: boolean;
}

async function parseMetadata(
  input: PublishHandlerInput,
  body: Record<string, unknown>,
  existing: PublicationRow | null,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; metadata: ParsedMetadata } | { ok: false; response: HttpResult }> {
  const config = input.config;
  let title: string;
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') {
      return { ok: false, response: { status: 400, body: { error: 'invalid_title' } } };
    }
    title = body.title.trim();
    if (title.length < 1 || title.length > 160) {
      return { ok: false, response: { status: 400, body: { error: 'invalid_title' } } };
    }
  } else if (existing) {
    title = existing.title;
  } else {
    return { ok: false, response: { status: 400, body: { error: 'invalid_title' } } };
  }

  let description: string;
  if (body.description !== undefined) {
    if (typeof body.description !== 'string' || body.description.length > 1000) {
      return { ok: false, response: { status: 400, body: { error: 'invalid_description' } } };
    }
    description = body.description.trim();
  } else {
    description = existing?.description ?? '';
  }

  let visibility: PublishVisibility;
  if (body.visibility !== undefined) {
    if (!isPublishVisibility(body.visibility)) {
      return { ok: false, response: { status: 400, body: { error: 'invalid_visibility' } } };
    }
    visibility = body.visibility;
  } else if (existing) {
    visibility = existing.visibility;
  } else {
    return { ok: false, response: { status: 400, body: { error: 'invalid_visibility' } } };
  }

  let slug: string;
  const rawSlug = body.slug;
  if (rawSlug !== undefined && rawSlug !== null && rawSlug !== '') {
    if (typeof rawSlug !== 'string') {
      return { ok: false, response: { status: 400, body: { error: 'invalid_slug' } } };
    }
    slug = normalizePublicationSlug(rawSlug);
    if (!isValidPublicationSlug(slug)) {
      return { ok: false, response: { status: 400, body: { error: 'invalid_slug' } } };
    }
    if (!existing || slug !== existing.slug) {
      try {
        if (await slugExists(config, slug, fetchImpl)) {
          return { ok: false, response: { status: 409, body: { error: 'slug_taken' } } };
        }
      } catch {
        return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
      }
    }
  } else if (existing) {
    slug = existing.slug;
  } else {
    try {
      let candidate = generatePublicationSlug(title, visibility, input.randomSource);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        if (!(await slugExists(config, candidate, fetchImpl))) break;
        candidate = generatePublicationSlug(title, visibility, input.randomSource);
      }
      slug = candidate;
    } catch {
      return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
    }
  }

  let password: string | undefined;
  const rawPassword = body.password;
  if (rawPassword !== undefined && rawPassword !== null && rawPassword !== '') {
    if (typeof rawPassword !== 'string') {
      return { ok: false, response: { status: 400, body: { error: 'invalid_password' } } };
    }
    if (
      rawPassword.length < config.passwordMinLength ||
      rawPassword.length > config.passwordMaxLength
    ) {
      return { ok: false, response: { status: 400, body: { error: 'invalid_password' } } };
    }
    password = rawPassword;
  } else if (rawPassword !== undefined && rawPassword !== null && typeof rawPassword !== 'string') {
    return { ok: false, response: { status: 400, body: { error: 'invalid_password' } } };
  }

  let hasSecret = false;
  if (existing) {
    try {
      hasSecret = await hasPublicationSecret(config, existing.id, fetchImpl);
    } catch {
      return { ok: false, response: { status: 500, body: { error: 'storage_error' } } };
    }
  }

  if (visibility === 'password') {
    if (!password && !hasSecret) {
      return { ok: false, response: { status: 400, body: { error: 'password_required' } } };
    }
  } else {
    password = undefined;
  }

  return { ok: true, metadata: { title, description, visibility, slug, password, hasSecret } };
}

async function applyPasswordChange(
  config: PublishConfig,
  publicationId: string,
  userId: string,
  metadata: ParsedMetadata,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; hasPassword: boolean } | { ok: false }> {
  try {
    if (metadata.visibility === 'password' && metadata.password) {
      await rpcCall(
        config,
        'pub_set_password',
        {
          p_publication_id: publicationId,
          p_password: metadata.password,
          p_user_id: userId,
        },
        fetchImpl,
      );
      return { ok: true, hasPassword: true };
    }
    if (metadata.visibility !== 'password' && metadata.hasSecret) {
      await rpcCall(
        config,
        'pub_delete_password',
        { p_publication_id: publicationId },
        fetchImpl,
      );
      return { ok: true, hasPassword: false };
    }
    return { ok: true, hasPassword: metadata.visibility === 'password' && metadata.hasSecret };
  } catch {
    return { ok: false };
  }
}

function mapMetadataWriteError(error: unknown): HttpResult {
  if (error instanceof PublishRestError && error.status === 409) {
    return { status: 409, body: { error: 'slug_taken' } };
  }
  return { status: 500, body: { error: 'storage_error' } };
}

async function pruneOldVersions(
  config: PublishConfig,
  storage: PublishStorage,
  publicationId: string,
  workspaceId: string,
  activeVersion: number,
  fetchImpl: typeof fetch,
): Promise<void> {
  let versions: PublicationVersionRow[] = [];
  try {
    const rows = await restGet<unknown[]>(
      config,
      `publication_versions?publication_id=eq.${encodeURIComponent(publicationId)}&select=version&order=version.desc&limit=500`,
      fetchImpl,
    );
    versions = (Array.isArray(rows) ? rows : [])
      .map((raw) => parseVersionRow(raw))
      .filter((row): row is PublicationVersionRow => row !== null);
  } catch {
    return;
  }
  const keep = new Set<number>();
  keep.add(activeVersion);
  for (const version of versions.slice(0, config.maxVersions)) keep.add(version.version);
  const obsolete = versions.filter((version) => !keep.has(version.version));
  for (const version of obsolete) {
    const prefix = `${workspaceId}/${publicationId}/${version.version}`;
    await safeRemovePrefix(storage, prefix);
    try {
      await restWrite(
        config,
        'DELETE',
        `publication_versions?publication_id=eq.${encodeURIComponent(publicationId)}&version=eq.${version.version}`,
        undefined,
        'return=minimal',
        fetchImpl,
      );
    } catch {
      // Leftover version rows are private and cleaned on the next rebuild;
      // never fail a successful publish because retention cleanup raced.
    }
  }
}

async function publishVersion(
  input: PublishHandlerInput,
  requirePublicationId: boolean,
): Promise<HttpResult> {
  const config = input.config;
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (input.bodyText.length > config.maxBodyBytes) {
    return { status: 413, body: { error: 'too_large' } };
  }
  const accessResult = await requirePublishAccess(input, fetchImpl);
  if (!accessResult.ok) return accessResult.response;
  const access = accessResult.access;
  const body = parseJsonRecord(input.bodyText);
  if (!body) return { status: 400, body: { error: 'invalid_payload' } };

  let existing: PublicationRow | null = null;
  const rawPublicationId = body.publicationId;
  if (rawPublicationId !== undefined && rawPublicationId !== null && rawPublicationId !== '') {
    const owned = await loadOwnedPublication(input, access, rawPublicationId, fetchImpl);
    if (!owned.ok) return owned.response;
    existing = owned.pub;
  } else if (requirePublicationId) {
    return { status: 400, body: { error: 'invalid_publication' } };
  }

  let workspaceId: string;
  if (existing) {
    workspaceId = existing.workspace_id;
  } else {
    const resolved = await resolveCreateWorkspace(input, access, body, fetchImpl);
    if (!resolved.ok) return resolved.response;
    workspaceId = resolved.workspaceId;
  }

  const metaResult = await parseMetadata(input, body, existing, fetchImpl);
  if (!metaResult.ok) return metaResult.response;
  const metadata = metaResult.metadata;

  const snapshotResult = await validatePublishSnapshot(
    body.snapshot,
    {
      maxFiles: config.maxFiles,
      maxTotalBytes: config.maxTotalBytes,
      maxFileBytes: config.maxFileBytes,
    },
    metadata.title,
    metadata.description,
  );
  if (!snapshotResult.ok) {
    return {
      status: snapshotResult.error === 'too_large' ? 413 : 400,
      body: { error: snapshotResult.error, reason: snapshotResult.reason },
    };
  }

  const rawSnapshot = asRecord(body.snapshot);
  const docIds = validateSourceIds(
    body.sourceDocumentIds ?? rawSnapshot?.sourceDocumentIds,
    config.maxSourceDocuments,
  );
  if (!docIds.ok) {
    return { status: 400, body: { error: 'invalid_snapshot', reason: 'invalid_source_documents' } };
  }
  const colIds = validateSourceIds(
    body.sourceCollectionIds ?? rawSnapshot?.sourceCollectionIds,
    config.maxSourceCollections,
  );
  if (!colIds.ok) {
    return { status: 400, body: { error: 'invalid_snapshot', reason: 'invalid_source_collections' } };
  }

  const storage = input.storage ?? createPublishStorage(config, fetchImpl);
  const targetId = existing?.id ?? newUuid();
  let nextVersion = 1;
  if (existing) {
    try {
      nextVersion = await nextVersionNumber(config, existing.id, fetchImpl);
    } catch {
      return { status: 500, body: { error: 'storage_error' } };
    }
  }
  const storagePrefix = `${workspaceId}/${targetId}/${nextVersion}`;

  try {
    for (const file of snapshotResult.files) {
      await storage.putObject(
        `${storagePrefix}/${file.path}`,
        file.bytes,
        file.mediaType,
      );
    }
  } catch {
    await safeRemovePrefix(storage, storagePrefix);
    return { status: 500, body: { error: 'storage_error' } };
  }

  const versionRow = {
    publication_id: targetId,
    version: nextVersion,
    file_count: snapshotResult.fileCount,
    total_bytes: snapshotResult.totalBytes,
    manifest: snapshotResult.manifest,
    storage_prefix: storagePrefix,
    source_document_ids: docIds.ids,
    source_collection_ids: colIds.ids,
    source_title: (snapshotResult.siteTitle || metadata.title).slice(0, 160),
    source_description: (snapshotResult.description || metadata.description).slice(0, 1000),
    created_by: access.userId,
  };

  async function deleteVersionRowBestEffort(): Promise<void> {
    try {
      await restWrite(
        config,
        'DELETE',
        `publication_versions?publication_id=eq.${encodeURIComponent(targetId)}&version=eq.${nextVersion}`,
        undefined,
        'return=minimal',
        fetchImpl,
      );
    } catch {
      // Cleanup is best-effort; a leftover version is not active.
    }
  }

  if (!existing) {
    try {
      await restWrite(
        config,
        'POST',
        'publications',
        {
          id: targetId,
          workspace_id: workspaceId,
          created_by: access.userId,
          title: metadata.title,
          description: metadata.description,
          slug: metadata.slug,
          visibility: metadata.visibility,
          active_version: 1,
          dirty: true,
        },
        'return=minimal',
        fetchImpl,
      );
    } catch (error) {
      await safeRemovePrefix(storage, storagePrefix);
      if (error instanceof PublishRestError && error.status === 409) {
        return { status: 409, body: { error: 'slug_taken' } };
      }
      return { status: 500, body: { error: 'storage_error' } };
    }
    try {
      await restWrite(
        config,
        'POST',
        'publication_versions',
        versionRow,
        'return=minimal',
        fetchImpl,
      );
    } catch (error) {
      await safeRemovePrefix(storage, storagePrefix);
      try {
        await restWrite(
          config,
          'DELETE',
          `publications?id=eq.${encodeURIComponent(targetId)}`,
          undefined,
          'return=minimal',
          fetchImpl,
        );
      } catch {
        // ignore cleanup failure
      }
      if (error instanceof PublishRestError && error.status === 409) {
        return { status: 409, body: { error: 'slug_taken' } };
      }
      return { status: 500, body: { error: 'storage_error' } };
    }
    if (metadata.visibility === 'password' && metadata.password) {
      const passwordResult = await applyPasswordChange(
        config,
        targetId,
        access.userId,
        metadata,
        fetchImpl,
      );
      if (!passwordResult.ok) {
        await safeRemovePrefix(storage, storagePrefix);
        try {
          await restWrite(
            config,
            'DELETE',
            `publications?id=eq.${encodeURIComponent(targetId)}`,
            undefined,
            'return=minimal',
            fetchImpl,
          );
        } catch {
          // ignore cleanup failure
        }
        return { status: 500, body: { error: 'storage_error' } };
      }
    }
    let activated = false;
    try {
      const result = await rpcCall<unknown>(
        config,
        'pub_activate_version',
        {
          p_publication_id: targetId,
          p_version: 1,
          p_now: nowIso,
          p_clear_dirty: true,
        },
        fetchImpl,
      );
      activated = result === true;
    } catch {
      activated = false;
    }
    if (!activated) {
      await safeRemovePrefix(storage, storagePrefix);
      try {
        await restWrite(
          config,
          'DELETE',
          `publications?id=eq.${encodeURIComponent(targetId)}`,
          undefined,
          'return=minimal',
          fetchImpl,
        );
      } catch {
        // ignore cleanup failure
      }
      return { status: 500, body: { error: 'storage_error' } };
    }
  } else {
    const previous = existing;
    try {
      await restWrite(
        config,
        'POST',
        'publication_versions',
        versionRow,
        'return=minimal',
        fetchImpl,
      );
    } catch (error) {
      await safeRemovePrefix(storage, storagePrefix);
      if (error instanceof PublishRestError && error.status === 409) {
        return { status: 409, body: { error: 'slug_taken' } };
      }
      return { status: 500, body: { error: 'storage_error' } };
    }

    const patch: Record<string, unknown> = {};
    if (metadata.title !== previous.title) patch.title = metadata.title;
    if (metadata.description !== previous.description) patch.description = metadata.description;
    if (metadata.slug !== previous.slug) patch.slug = metadata.slug;
    if (metadata.visibility !== previous.visibility) patch.visibility = metadata.visibility;
    if (Object.keys(patch).length > 0) {
      try {
        await restWrite(
          config,
          'PATCH',
          `publications?id=eq.${encodeURIComponent(targetId)}`,
          patch,
          'return=minimal',
          fetchImpl,
        );
      } catch (error) {
        await deleteVersionRowBestEffort();
        await safeRemovePrefix(storage, storagePrefix);
        return mapMetadataWriteError(error);
      }
    }

    let activated = false;
    try {
      const result = await rpcCall<unknown>(
        config,
        'pub_activate_version',
        {
          p_publication_id: targetId,
          p_version: nextVersion,
          p_now: nowIso,
          p_clear_dirty: true,
        },
        fetchImpl,
      );
      activated = result === true;
    } catch {
      activated = false;
    }
    if (!activated) {
      await deleteVersionRowBestEffort();
      await safeRemovePrefix(storage, storagePrefix);
      if (Object.keys(patch).length > 0) {
        try {
          await restWrite(
            config,
            'PATCH',
            `publications?id=eq.${encodeURIComponent(targetId)}`,
            {
              title: previous.title,
              description: previous.description,
              slug: previous.slug,
              visibility: previous.visibility,
            },
            'return=minimal',
            fetchImpl,
          );
        } catch {
          // best effort metadata restore
        }
      }
      return { status: 500, body: { error: 'storage_error' } };
    }

    const passwordResult = await applyPasswordChange(
      config,
      targetId,
      access.userId,
      metadata,
      fetchImpl,
    );
    if (!passwordResult.ok) {
      return { status: 500, body: { error: 'storage_error' } };
    }
  }

  await pruneOldVersions(
    config,
    storage,
    targetId,
    workspaceId,
    nextVersion,
    fetchImpl,
  );

  let view: Record<string, unknown> | null = null;
  try {
    view = await loadPublicationView(config, targetId, fetchImpl);
  } catch {
    view = null;
  }
  if (!view) {
    view = minimalPublicationView(config, {
      id: targetId,
      workspaceId,
      createdBy: access.userId,
      title: metadata.title,
      description: metadata.description,
      slug: metadata.slug,
      visibility: metadata.visibility,
      activeVersion: nextVersion,
      lastBuiltAt: nowIso,
      hasPassword: metadata.visibility === 'password',
      sourceDocumentIds: docIds.ids,
      sourceCollectionIds: colIds.ids,
      sourceTitle: (snapshotResult.siteTitle || metadata.title).slice(0, 160),
      sourceDescription: (snapshotResult.description || metadata.description).slice(0, 1000),
    });
  }
  return {
    status: 200,
    body: {
      ok: true,
      version: nextVersion,
      slug: asString(view.slug),
      publicUrl: asString(view.publicUrl),
      publicPath: asString(view.publicPath),
      publication: view,
    },
  };
}

export async function handlePubPublish(input: PublishHandlerInput): Promise<HttpResult> {
  return publishVersion(input, false);
}

export async function handlePubRebuild(input: PublishHandlerInput): Promise<HttpResult> {
  return publishVersion(input, true);
}

export async function handlePubUpdate(input: PublishHandlerInput): Promise<HttpResult> {
  const config = input.config;
  const fetchImpl = input.fetchImpl ?? fetch;
  if (input.bodyText.length > config.maxBodyBytes) {
    return { status: 413, body: { error: 'too_large' } };
  }
  const accessResult = await requirePublishAccess(input, fetchImpl);
  if (!accessResult.ok) return accessResult.response;
  const access = accessResult.access;
  const body = parseJsonRecord(input.bodyText);
  if (!body) return { status: 400, body: { error: 'invalid_payload' } };
  const owned = await loadOwnedPublication(input, access, body.publicationId, fetchImpl);
  if (!owned.ok) return owned.response;
  const existing = owned.pub;

  const metaResult = await parseMetadata(input, body, existing, fetchImpl);
  if (!metaResult.ok) return metaResult.response;
  const metadata = metaResult.metadata;

  const patch: Record<string, unknown> = {};
  if (metadata.title !== existing.title) patch.title = metadata.title;
  if (metadata.description !== existing.description) patch.description = metadata.description;
  if (metadata.slug !== existing.slug) patch.slug = metadata.slug;
  if (metadata.visibility !== existing.visibility) patch.visibility = metadata.visibility;
  if (Object.keys(patch).length > 0) {
    try {
      await restWrite(
        config,
        'PATCH',
        `publications?id=eq.${encodeURIComponent(existing.id)}`,
        patch,
        'return=minimal',
        fetchImpl,
      );
    } catch (error) {
      return mapMetadataWriteError(error);
    }
  }
  const passwordResult = await applyPasswordChange(
    config,
    existing.id,
    access.userId,
    metadata,
    fetchImpl,
  );
  if (!passwordResult.ok) {
    return { status: 500, body: { error: 'storage_error' } };
  }
  let view: Record<string, unknown> | null = null;
  try {
    view = await loadPublicationView(config, existing.id, fetchImpl);
  } catch {
    view = null;
  }
  if (!view) {
    return { status: 500, body: { error: 'storage_error' } };
  }
  return {
    status: 200,
    body: {
      ok: true,
      version: asFiniteInt(view.activeVersion) ?? existing.active_version,
      slug: asString(view.slug),
      publicUrl: asString(view.publicUrl),
      publicPath: asString(view.publicPath),
      publication: view,
    },
  };
}

// ---------------------------------------------------------------------------
// Rollback / list / unpublish / member link
// ---------------------------------------------------------------------------

export async function handlePubRollback(input: PublishHandlerInput): Promise<HttpResult> {
  const config = input.config;
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (input.bodyText.length > config.maxBodyBytes) {
    return { status: 413, body: { error: 'too_large' } };
  }
  const accessResult = await requirePublishAccess(input, fetchImpl);
  if (!accessResult.ok) return accessResult.response;
  const access = accessResult.access;
  const body = parseJsonRecord(input.bodyText);
  if (!body) return { status: 400, body: { error: 'invalid_payload' } };
  const owned = await loadOwnedPublication(input, access, body.publicationId, fetchImpl);
  if (!owned.ok) return owned.response;
  const pub = owned.pub;
  const version = asFiniteInt(body.version);
  if (version === null || version < 1) {
    return { status: 400, body: { error: 'invalid_payload' } };
  }
  try {
    const rows = await restGet<unknown[]>(
      config,
      `publication_versions?publication_id=eq.${encodeURIComponent(pub.id)}&version=eq.${version}&select=version&limit=1`,
      fetchImpl,
    );
    if (!Array.isArray(rows) || rows.length === 0) {
      return { status: 404, body: { error: 'version_not_found' } };
    }
    const activated = await rpcCall<unknown>(
      config,
      'pub_activate_version',
      {
        p_publication_id: pub.id,
        p_version: version,
        p_now: nowIso,
        p_clear_dirty: false,
      },
      fetchImpl,
    );
    if (activated !== true) {
      return { status: 404, body: { error: 'version_not_found' } };
    }
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }
  let view: Record<string, unknown> | null = null;
  try {
    view = await loadPublicationView(config, pub.id, fetchImpl);
  } catch {
    view = null;
  }
  if (!view) return { status: 500, body: { error: 'storage_error' } };
  return {
    status: 200,
    body: {
      ok: true,
      version: asFiniteInt(view.activeVersion) ?? version,
      slug: asString(view.slug),
      publicUrl: asString(view.publicUrl),
      publicPath: asString(view.publicPath),
      publication: view,
    },
  };
}

export async function handlePubList(input: PublishHandlerInput): Promise<HttpResult> {
  const config = input.config;
  const fetchImpl = input.fetchImpl ?? fetch;
  const accessResult = await requirePublishAccess(input, fetchImpl);
  if (!accessResult.ok) return accessResult.response;
  const access = accessResult.access;
  const body = input.bodyText.trim() ? parseJsonRecord(input.bodyText) : {};
  if (!body) return { status: 400, body: { error: 'invalid_payload' } };

  let workspaceIds: string[] = [];
  try {
    const rawWorkspace = body.workspaceId;
    if (rawWorkspace !== undefined && rawWorkspace !== null && rawWorkspace !== '') {
      if (!isUuid(rawWorkspace)) {
        return { status: 400, body: { error: 'invalid_workspace' } };
      }
      const ws = rawWorkspace.trim();
      if (!(await isWorkspaceMember(config, ws, access.userId, fetchImpl))) {
        return { status: 403, body: { error: 'not_member' } };
      }
      workspaceIds = [ws];
    } else {
      const memberships = await restGet<unknown[]>(
        config,
        `workspace_members?user_id=eq.${encodeURIComponent(access.userId)}&select=workspace_id&limit=1000`,
        fetchImpl,
      );
      const seen = new Set<string>();
      for (const raw of Array.isArray(memberships) ? memberships : []) {
        const id = asString(asRecord(raw)?.workspace_id);
        if (isUuid(id) && !seen.has(id)) {
          seen.add(id);
          workspaceIds.push(id);
        }
      }
    }
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }
  if (workspaceIds.length === 0) {
    return { status: 200, body: { ok: true, publications: [] } };
  }

  try {
    const rows = await restGet<unknown[]>(
      config,
      `publications?workspace_id=in.(${workspaceIds.join(',')})&select=*&order=updated_at.desc&limit=200`,
      fetchImpl,
    );
    const pubs = (Array.isArray(rows) ? rows : [])
      .map((raw) => parsePublicationRow(raw))
      .filter((row): row is PublicationRow => row !== null);
    if (pubs.length === 0) {
      return { status: 200, body: { ok: true, publications: [] } };
    }
    const ids = pubs.map((pub) => pub.id);
    const [versionsMap, secrets] = await Promise.all([
      fetchVersionsForPublications(config, ids, fetchImpl),
      fetchSecretPublicationIds(config, ids, fetchImpl),
    ]);
    const publications = pubs.map((pub) =>
      buildPublicationView(config, pub, versionsMap.get(pub.id) ?? [], secrets.has(pub.id)),
    );
    return { status: 200, body: { ok: true, publications } };
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }
}

export async function handlePubUnpublish(input: PublishHandlerInput): Promise<HttpResult> {
  const config = input.config;
  const fetchImpl = input.fetchImpl ?? fetch;
  if (input.bodyText.length > config.maxBodyBytes) {
    return { status: 413, body: { error: 'too_large' } };
  }
  const accessResult = await requirePublishAccess(input, fetchImpl);
  if (!accessResult.ok) return accessResult.response;
  const access = accessResult.access;
  const body = parseJsonRecord(input.bodyText);
  if (!body) return { status: 400, body: { error: 'invalid_payload' } };
  if (!isUuid(body.publicationId)) {
    return { status: 400, body: { error: 'invalid_publication' } };
  }
  const publicationId = body.publicationId.trim();
  let pub: PublicationRow | null;
  try {
    pub = await loadPublicationRow(config, publicationId, fetchImpl);
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }
  if (!pub) {
    return {
      status: 200,
      body: { ok: true, removed: false, publicationId },
    };
  }
  try {
    if (!(await isWorkspaceMember(config, pub.workspace_id, access.userId, fetchImpl))) {
      return { status: 403, body: { error: 'not_member' } };
    }
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }
  const storage = input.storage ?? createPublishStorage(config, fetchImpl);
  const prefix = `${pub.workspace_id}/${pub.id}`;
  try {
    await storage.removePrefix(prefix);
  } catch {
    return { status: 500, body: { error: 'storage_error' } };
  }
  try {
    await restWrite(
      config,
      'DELETE',
      `publications?id=eq.${encodeURIComponent(pub.id)}`,
      undefined,
      'return=minimal',
      fetchImpl,
    );
  } catch (error) {
    if (!(error instanceof PublishRestError && error.status === 404)) {
      return { status: 500, body: { error: 'storage_error' } };
    }
  }
  return {
    status: 200,
    body: {
      ok: true,
      removed: true,
      publicationId: pub.id,
      slug: pub.slug,
    },
  };
}

export async function handlePubMemberLink(input: PublishHandlerInput): Promise<HttpResult> {
  const config = input.config;
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  if (input.bodyText.length > config.maxBodyBytes) {
    return { status: 413, body: { error: 'too_large' } };
  }
  const accessResult = await requirePublishAccess(input, fetchImpl);
  if (!accessResult.ok) return accessResult.response;
  const access = accessResult.access;
  const body = parseJsonRecord(input.bodyText);
  if (!body) return { status: 400, body: { error: 'invalid_payload' } };
  const owned = await loadOwnedPublication(input, access, body.publicationId, fetchImpl);
  if (!owned.ok) return owned.response;
  const pub = owned.pub;
  if (pub.visibility !== 'members') {
    return { status: 400, body: { error: 'invalid_visibility' } };
  }
  if (!config.tokenSecret) {
    return { status: 503, body: { error: 'publishing_not_configured' } };
  }
  const ttlSeconds = config.memberLinkTtlSeconds;
  let token: string;
  try {
    token = await issueMemberToken({
      secret: config.tokenSecret,
      nowMs,
      ttlSeconds,
      publicationId: pub.id,
      workspaceId: pub.workspace_id,
      userId: access.userId,
    });
  } catch {
    return { status: 503, body: { error: 'publishing_not_configured' } };
  }
  const expiresAt = new Date((Math.floor(nowMs / 1000) + ttlSeconds) * 1000).toISOString();
  const baseUrl = publicSiteUrl(config, pub.slug);
  return {
    status: 200,
    body: {
      ok: true,
      publicationId: pub.id,
      workspaceId: pub.workspace_id,
      slug: pub.slug,
      visibility: pub.visibility,
      url: `${baseUrl}?member_token=${encodeURIComponent(token)}`,
      token,
      expiresAt,
      ttlSeconds,
    },
  };
}

// ---------------------------------------------------------------------------
// Public site serving + visibility gates
// ---------------------------------------------------------------------------

function htmlEscape(value: string): string {
  return String(value)
    .replace(/\u0000/g, '')
    .replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        default:
          return '&#39;';
      }
    });
}

function baseSecurityHeaders(): Record<string, string> {
  return {
    'Content-Security-Policy': PUBLISH_SITE_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'private, max-age=0',
  };
}

function randomNonce(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function plainTextResult(status: number, text: string, extra: Record<string, string> = {}): PubSiteResult {
  return {
    status,
    headers: {
      ...baseSecurityHeaders(),
      'Content-Type': 'text/plain; charset=utf-8',
      ...extra,
    },
    body: text,
  };
}

function genericNotFound(): PubSiteResult {
  return plainTextResult(404, 'Not found');
}

function methodNotAllowed(allow: string): PubSiteResult {
  return plainTextResult(405, 'Method not allowed', { Allow: allow });
}

const GATE_STYLE = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
  font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; line-height: 1.5;
  background: #faf4ed; color: #575279; }
main { width: min(100%, 420px); padding: 24px; border: 1px solid #dfdad9;
  border-radius: 14px; background: #fffaf3; }
h1 { margin: 0 0 8px; font-size: 1.35rem; color: #575279; }
p { margin: 0 0 16px; }
label { display: block; margin-bottom: 6px; font-weight: 600; }
input[type="password"] { width: 100%; min-height: 44px; padding: 8px 12px; margin-bottom: 16px;
  border: 1px solid #9893a5; border-radius: 9px; font-size: 1rem; background: #fffaf3; color: #575279; }
button { min-height: 44px; padding: 8px 18px; border: 0; border-radius: 999px;
  background: #ebbcba; color: #191724; font-weight: 700; font-size: 1rem; cursor: pointer; }
[role="alert"] { color: #b4637a; font-weight: 600; }
@media (prefers-color-scheme: dark) {
  body { background: #191724; color: #e0def4; }
  main { background: #1f1d2e; border-color: #403d52; }
  h1 { color: #e0def4; }
  input[type="password"] { background: #26233a; color: #e0def4; border-color: #6e6a86; }
  button { background: #ebbcda; color: #191724; }
}
`;

function renderGatePage(
  basePath: string,
  next: string,
  message: string,
  nonce: string,
): string {
  const action = `${basePath}/__gate`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Protected page</title>
<style nonce="${htmlEscape(nonce)}">${GATE_STYLE}</style>
</head>
<body>
<main>
<h1>Protected page</h1>
<p>Enter the password to view this site.</p>
${message ? `<p role="alert">${htmlEscape(message)}</p>` : ''}
<form method="post" action="${htmlEscape(action)}">
<input type="hidden" name="next" value="${htmlEscape(next)}">
<label for="goosh-pub-password">Password</label>
<input id="goosh-pub-password" name="password" type="password" autocomplete="current-password" required autofocus>
<button type="submit">Continue</button>
</form>
</main>
</body>
</html>`;
}

function renderMemberNotice(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Members only</title>
<style nonce="${htmlEscape(nonce)}">${GATE_STYLE}</style>
</head>
<body>
<main>
<h1>Members only</h1>
<p>This publication is available to workspace members. Sign in to your Goosh workspace and open the member link shared from it.</p>
</main>
</body>
</html>`;
}

function gateResponse(
  status: number,
  basePath: string,
  next: string,
  message: string,
  extra: Record<string, string> = {},
): PubSiteResult {
  const nonce = randomNonce();
  const csp = `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
  return {
    status,
    headers: {
      ...baseSecurityHeaders(),
      'Content-Security-Policy': csp,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      ...extra,
    },
    body: renderGatePage(basePath, next, message, nonce),
  };
}

function memberNotice(): PubSiteResult {
  const nonce = randomNonce();
  const csp = `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`;
  return {
    status: 401,
    headers: {
      ...baseSecurityHeaders(),
      'Content-Security-Policy': csp,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
    body: renderMemberNotice(nonce),
  };
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

function headerValue(
  headers: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function gateNextPath(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/^\/+/, '');
  if (!trimmed || trimmed.length > 500) return '';
  if (trimmed.includes('://') || trimmed.includes('\\') || trimmed.includes('\0')) return '';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return '';
  if (trimmed.split('/').some((segment) => segment === '..' || segment === '.')) return '';
  if (!/^[A-Za-z0-9._~!$&'()*+,;=:@%/-]+$/.test(trimmed)) return '';
  return trimmed;
}

function cleanSiteRedirectLocation(
  basePath: string,
  rawPath: string,
  rawQuery: string | undefined,
): string {
  const safePath = gateNextPath(rawPath);
  const params = new URLSearchParams(rawQuery ? rawQuery.replace(/^\?/, '') : '');
  params.delete('member_token');
  const qs = params.toString();
  return `${basePath}/${safePath}${qs ? `?${qs}` : ''}`;
}

function manifestFileMap(
  rawManifest: unknown,
): Map<string, { path: string; mediaType: string; bytes: number }> | null {
  const manifest = asRecord(rawManifest);
  if (!manifest || !Array.isArray(manifest.files)) return null;
  const map = new Map<string, { path: string; mediaType: string; bytes: number }>();
  for (const rawEntry of manifest.files) {
    const entry = asRecord(rawEntry);
    if (!entry || typeof entry.path !== 'string' || !isSafePublishPath(entry.path)) {
      return null;
    }
    const mediaType =
      typeof entry.mediaType === 'string'
        ? entry.mediaType
        : (mediaTypeForPublishPath(entry.path) ?? '');
    if (!mediaType) return null;
    const bytes = asFiniteInt(entry.bytes) ?? 0;
    map.set(entry.path, { path: entry.path, mediaType, bytes: Math.max(0, bytes) });
  }
  return map;
}

interface SitePublicationRow {
  id: string;
  workspace_id: string;
  slug: string;
  visibility: PublishVisibility;
  active_version: number;
}

async function loadSitePublication(
  config: PublishConfig,
  slug: string,
  fetchImpl: typeof fetch,
): Promise<{
  pub: SitePublicationRow;
  version: PublicationVersionRow;
} | null> {
  if (!isValidPublicationSlug(slug)) return null;
  try {
    const rows = await restGet<unknown[]>(
      config,
      `publications?slug=eq.${encodeURIComponent(slug)}&select=id,workspace_id,slug,visibility,active_version&limit=1`,
      fetchImpl,
    );
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const pubRow = asRecord(rows[0]);
    if (!pubRow) return null;
    const id = asString(pubRow.id);
    const workspaceId = asString(pubRow.workspace_id);
    const visibility = pubRow.visibility;
    const activeVersion = asFiniteInt(pubRow.active_version);
    if (!isUuid(id) || !isUuid(workspaceId) || !isPublishVisibility(visibility)) return null;
    if (activeVersion === null || activeVersion < 1) return null;
    const versionRows = await restGet<unknown[]>(
      config,
      `publication_versions?publication_id=eq.${encodeURIComponent(id)}&version=eq.${activeVersion}&select=version,file_count,total_bytes,created_at,storage_prefix,manifest&limit=1`,
      fetchImpl,
    );
    if (!Array.isArray(versionRows) || versionRows.length === 0) return null;
    const version = parseVersionRow(versionRows[0]);
    if (!version || !version.storage_prefix) return null;
    return {
      pub: {
        id,
        workspace_id: workspaceId,
        slug: asString(pubRow.slug, slug),
        visibility,
        active_version: activeVersion,
      },
      version,
    };
  } catch {
    return null;
  }
}

export async function handlePubSite(input: PubSiteInput): Promise<PubSiteResult> {
  const config = input.config;
  const fetchImpl = input.fetchImpl ?? fetch;
  const nowMs = input.nowMs ?? Date.now();
  const method = (input.method || 'GET').toUpperCase();
  const slug = input.slug;
  const basePath = input.basePath || `/functions/v1/pub-site/${slug}`;
  const rawPath = input.path || '';

  if (!isValidPublicationSlug(slug)) return genericNotFound();

  const loaded = await loadSitePublication(config, slug, fetchImpl);
  if (!loaded) return genericNotFound();
  const pub = loaded.pub;
  const version = loaded.version;

  // Password gate form endpoint.
  if (rawPath === '__gate') {
    if (method !== 'POST') return methodNotAllowed('POST');
    if (pub.visibility !== 'password') return genericNotFound();
    if (!config.tokenSecret) return plainTextResult(503, 'Password access is unavailable.');
    const bodyText = input.bodyText ?? '';
    if (bodyText.length > 4096) return plainTextResult(413, 'Request too large');
    let params: URLSearchParams;
    try {
      params = new URLSearchParams(bodyText);
    } catch {
      return plainTextResult(400, 'Invalid request');
    }
    const password = params.get('password') ?? '';
    const nextRaw = params.get('next') ?? '';
    const redirectNext = gateNextPath(nextRaw);
    let clientKeyHash: string;
    try {
      clientKeyHash = await sha256HexText(
        `${config.tokenSecret}:${input.clientKey || 'unknown'}`,
      );
    } catch {
      return plainTextResult(500, 'Password access is unavailable.');
    }
    let verdict: Record<string, unknown> | null = null;
    try {
      const rawVerdict = await rpcCall<unknown>(
        config,
        'pub_verify_password',
        {
          p_publication_id: pub.id,
          p_password: password,
          p_client_key_hash: clientKeyHash,
          p_now: new Date(nowMs).toISOString(),
          p_window_seconds: config.gateWindowSeconds,
          p_max_failures: config.gateMaxFailures,
        },
        fetchImpl,
      );
      verdict = asRecord(rawVerdict);
    } catch {
      return gateResponse(500, basePath, redirectNext, 'Password check is temporarily unavailable.');
    }
    const reason = asString(verdict?.reason);
    if (reason === 'rate_limited') {
      return gateResponse(
        429,
        basePath,
        redirectNext,
        'Too many attempts. Wait a few minutes and try again.',
        { 'Retry-After': String(Math.max(60, config.gateWindowSeconds)) },
      );
    }
    if (verdict?.ok !== true) {
      return gateResponse(401, basePath, redirectNext, 'Incorrect password. Try again.');
    }
    let token: string;
    try {
      token = await issueGateToken({
        secret: config.tokenSecret,
        nowMs,
        ttlSeconds: config.gateCookieTtlSeconds,
        publicationId: pub.id,
      });
    } catch {
      return plainTextResult(503, 'Password access is unavailable.');
    }
    const location = `${basePath}/${redirectNext}`;
    return {
      status: 303,
      headers: {
        ...baseSecurityHeaders(),
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'private, no-store',
        Location: location,
        'Set-Cookie': `${GATE_TOKEN_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=${gateCookiePath(slug)}; Max-Age=${config.gateCookieTtlSeconds}`,
      },
      body: '',
    };
  }

  if (method !== 'GET' && method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD');
  }

  const cookies = parseCookies(headerValue(input.headers, 'cookie'));
  let robotsNoindex = pub.visibility !== 'public';

  if (pub.visibility === 'password') {
    if (!config.tokenSecret) return plainTextResult(503, 'Password access is unavailable.');
    const token = cookies[GATE_TOKEN_COOKIE];
    const verified = await verifyGateToken(token, {
      secret: config.tokenSecret,
      nowMs,
      publicationId: pub.id,
    });
    if (!verified) {
      return gateResponse(
        200,
        basePath,
        gateNextPath(rawPath),
        '',
      );
    }
  } else if (pub.visibility === 'members') {
    if (!config.tokenSecret) {
      return plainTextResult(503, 'Members access is unavailable.');
    }
    const query = new URLSearchParams((input.query ?? '').replace(/^\?/, ''));
    const queryToken = query.get('member_token');
    const cookieToken = cookies[MEMBER_TOKEN_COOKIE];
    const headerToken = headerValue(input.headers, 'x-goosh-member-token');
    const tokenOptions = {
      secret: config.tokenSecret,
      nowMs,
      publicationId: pub.id,
      workspaceId: pub.workspace_id,
    };
    if (queryToken) {
      const verified = await verifyMemberToken(queryToken, tokenOptions);
      if (!verified) return memberNotice();
      const nowSec = Math.floor(nowMs / 1000);
      const maxAge = Math.max(1, verified.exp - nowSec);
      const location = cleanSiteRedirectLocation(basePath, rawPath, input.query);
      return {
        status: 303,
        headers: {
          ...baseSecurityHeaders(),
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'private, no-store',
          'X-Robots-Tag': 'noindex, nofollow',
          Location: location,
          'Set-Cookie': `${MEMBER_TOKEN_COOKIE}=${queryToken}; HttpOnly; Secure; SameSite=Lax; Path=${gateCookiePath(slug)}; Max-Age=${maxAge}`,
        },
        body: '',
      };
    }
    const verified = await verifyMemberToken(cookieToken ?? headerToken ?? '', tokenOptions);
    if (!verified) {
      return memberNotice();
    }
    robotsNoindex = true;
  }
  if (pub.visibility === 'unlisted') robotsNoindex = true;

  const fileMap = manifestFileMap(version.manifest);
  if (!fileMap || fileMap.size === 0) return genericNotFound();

  const filePath = resolveSafeSitePath(rawPath);
  const notFoundForSite = async (): Promise<PubSiteResult> => {
    const notFoundEntry = fileMap.get('404.html');
    if (!notFoundEntry) return genericNotFound();
    return serveFile(
      config,
      version,
      notFoundEntry,
      input.storage,
      fetchImpl,
      method,
      robotsNoindex,
      404,
    );
  };
  if (!filePath) return notFoundForSite();
  const entry = fileMap.get(filePath);
  if (!entry) return notFoundForSite();
  return serveFile(
    config,
    version,
    entry,
    input.storage,
    fetchImpl,
    method,
    robotsNoindex,
    200,
  );
}

async function serveFile(
  config: PublishConfig,
  version: PublicationVersionRow,
  entry: { path: string; mediaType: string; bytes: number },
  injectedStorage: PublishStorage | undefined,
  fetchImpl: typeof fetch,
  method: string,
  robotsNoindex: boolean,
  status: number,
): Promise<PubSiteResult> {
  const storage = injectedStorage ?? createPublishStorage(config, fetchImpl);
  let object: PublishStorageObject | null;
  try {
    object = await storage.getObject(`${version.storage_prefix}/${entry.path}`);
  } catch {
    return plainTextResult(502, 'Site temporarily unavailable');
  }
  if (!object) return plainTextResult(404, 'Not found');
  const mediaType = mediaTypeForPublishPath(entry.path) ?? entry.mediaType;
  const headers: Record<string, string> = {
    ...baseSecurityHeaders(),
    'Content-Type': mediaType,
    'Content-Length': String(object.bytes.byteLength),
  };
  if (robotsNoindex) headers['X-Robots-Tag'] = 'noindex, nofollow';
  return {
    status,
    headers,
    body: method === 'HEAD' ? '' : object.bytes,
  };
}

