import type { StaticSite, StaticSiteManifest } from './types';
import type { PublishFilePayload } from './payload';
import { toPublishFilePayloads } from './payload';
import { getSupabaseConfig, type SupabaseRuntimeConfig } from '../sync/config';
import { getSupabaseClient } from '../sync/gateway';
import type { EntitlementSummary } from '../sync/entitlement';

export type HostedVisibility = 'public' | 'unlisted' | 'password' | 'members';

export interface HostedPublicationVersion {
  version: number;
  fileCount: number;
  totalBytes: number;
  createdAt: number | null;
  active: boolean;
}

export interface HostedPublication {
  id: string;
  workspaceId: string;
  slug: string;
  title: string;
  description: string;
  visibility: HostedVisibility;
  activeVersion: number;
  dirty: boolean;
  dirtyAt: number | null;
  lastBuiltAt: number | null;
  createdAt: number | null;
  updatedAt: number | null;
  publicUrl: string;
  publicPath: string;
  hasPassword: boolean;
  sourceDocumentIds: string[];
  sourceCollectionIds: string[];
  sourceTitle: string;
  sourceDescription: string;
  versions: HostedPublicationVersion[];
}

export interface HostedSnapshotPayload {
  files: PublishFilePayload[];
  manifest: StaticSiteManifest;
  siteTitle: string;
  description: string;
  sourceDocumentIds?: string[];
  sourceCollectionIds?: string[];
}

export interface HostedPublishRequest {
  publicationId?: string;
  workspaceId?: string;
  title: string;
  description?: string;
  slug?: string;
  visibility: HostedVisibility;
  password?: string;
  snapshot: HostedSnapshotPayload;
  sourceDocumentIds?: string[];
  sourceCollectionIds?: string[];
}

export interface HostedUpdateRequest {
  publicationId: string;
  title?: string;
  description?: string;
  slug?: string;
  visibility?: HostedVisibility;
  password?: string;
}

export interface HostedPublishResult {
  publication: HostedPublication;
  version: number;
  publicUrl: string;
  publicPath: string;
  slug: string;
}

export interface HostedUnpublishResult {
  publicationId: string;
  removed: boolean;
}

export interface HostedMemberLink {
  url: string;
  token: string;
  expiresAt: number | null;
  ttlSeconds: number;
}

export interface HostedPublishingAvailabilityInput {
  configured: boolean;
  hostedCloud: boolean;
  signedIn: boolean;
  entitlement: EntitlementSummary | null;
}

export type HostedPublishingAvailabilityReason =
  | 'available'
  | 'not_configured'
  | 'signed_out'
  | 'upgrade';

export interface HostedPublishingAvailability {
  available: boolean;
  reason: HostedPublishingAvailabilityReason;
  message: string;
  actionHref: string | null;
  actionLabel: string | null;
}

/**
 * Hosted web publishing needs a configured Supabase backend and a signed-in
 * user. Hosted Goosh Cloud also requires the sync entitlement (Sync or Ask);
 * self-hosted backends include publishing for every authenticated user.
 */
export function hostedPublishingAvailability(
  input: HostedPublishingAvailabilityInput,
): HostedPublishingAvailability {
  if (!input.configured) {
    return {
      available: false,
      reason: 'not_configured',
      message:
        'Hosted web publishing needs an optional Supabase backend. Local static export stays free and works offline.',
      actionHref: null,
      actionLabel: null,
    };
  }
  if (!input.signedIn) {
    return {
      available: false,
      reason: 'signed_out',
      message:
        'Sign in under Sync & Account to publish selected notes and documents to a Goosh URL. Local static export stays free.',
      actionHref: '/settings?section=sync',
      actionLabel: 'Sign in to publish',
    };
  }
  if (!input.hostedCloud) {
    return {
      available: true,
      reason: 'available',
      message: 'Hosted web publishing is available on this self-hosted backend.',
      actionHref: null,
      actionLabel: null,
    };
  }
  if (input.entitlement?.syncEnabled) {
    return {
      available: true,
      reason: 'available',
      message: 'Hosted web publishing is active for this workspace.',
      actionHref: null,
      actionLabel: null,
    };
  }
  return {
    available: false,
    reason: 'upgrade',
    message:
      'Hosted web publishing is included with Goosh Sync and Goosh Ask. Local static export stays free.',
    actionHref: '/settings?section=account',
    actionLabel: 'See plans in Account & Billing',
  };
}

export function hostedPublishingBaseUrl(config: SupabaseRuntimeConfig): string {
  return `${config.url.replace(/\/+$/, '')}/functions/v1/pub-site`;
}

export function hostedPublicUrl(
  config: SupabaseRuntimeConfig,
  slug: string,
): string {
  return `${hostedPublishingBaseUrl(config)}/${encodeURIComponent(slug)}/`;
}

export interface BuildHostedPayloadOptions {
  site: StaticSite;
  title?: string;
  description?: string;
  slug?: string;
  visibility: HostedVisibility;
  password?: string;
  publicationId?: string;
  workspaceId?: string;
  sourceDocumentIds?: string[];
  sourceCollectionIds?: string[];
}

/**
 * Builds the pub-publish/pub-rebuild request directly from the Phase 7a
 * static-site output: only the explicitly selected files (same preview/ZIP
 * output) plus the static manifest and selection IDs. Password is sent only
 * for password visibility; nothing else local is included.
 */
export function buildHostedPublishPayload(
  options: BuildHostedPayloadOptions,
): HostedPublishRequest {
  const { site, visibility } = options;
  const title = (options.title ?? site.manifest.title).trim() || site.manifest.title || 'Untitled site';
  const description = (options.description ?? site.manifest.description).trim();
  const payload: HostedPublishRequest = {
    title,
    description,
    visibility,
    snapshot: {
      files: toPublishFilePayloads(site),
      manifest: site.manifest,
      siteTitle: site.manifest.title,
      description: site.manifest.description,
      ...(options.sourceDocumentIds ? { sourceDocumentIds: [...options.sourceDocumentIds] } : {}),
      ...(options.sourceCollectionIds ? { sourceCollectionIds: [...options.sourceCollectionIds] } : {}),
    },
  };
  if (options.slug?.trim()) payload.slug = options.slug.trim().toLowerCase();
  if (options.publicationId) payload.publicationId = options.publicationId;
  if (options.workspaceId) payload.workspaceId = options.workspaceId;
  if (visibility === 'password' && options.password) payload.password = options.password;
  if (options.sourceDocumentIds) payload.sourceDocumentIds = [...options.sourceDocumentIds];
  if (options.sourceCollectionIds) payload.sourceCollectionIds = [...options.sourceCollectionIds];
  return payload;
}

export type HostedPublishingErrorCode =
  | 'unauthorized'
  | 'sync_required'
  | 'not_member'
  | 'slug_taken'
  | 'invalid_snapshot'
  | 'too_large'
  | 'up_to_date'
  | 'not_found'
  | 'rate_limited'
  | 'offline'
  | 'not_configured'
  | 'password_required'
  | 'invalid_password'
  | 'invalid_slug'
  | 'invalid_title'
  | 'invalid_description'
  | 'invalid_visibility'
  | 'invalid_payload'
  | 'storage_error'
  | 'invalid_response'
  | 'request_failed';

export class HostedPublishingException extends Error {
  readonly code: HostedPublishingErrorCode;
  readonly status: number;

  constructor(message: string, code: HostedPublishingErrorCode, status = 0) {
    super(message);
    this.name = 'HostedPublishingException';
    this.code = code;
    this.status = status;
  }
}

export function hostedPublishingErrorCode(
  status: number,
  rawCode: string,
): HostedPublishingErrorCode {
  const code = rawCode.trim().toLowerCase();
  switch (code) {
    case 'unauthorized':
      return 'unauthorized';
    case 'sync_required':
    case 'ask_required':
      return 'sync_required';
    case 'not_member':
    case 'workspace_forbidden':
      return 'not_member';
    case 'slug_taken':
      return 'slug_taken';
    case 'invalid_snapshot':
    case 'manifest_mismatch':
      return 'invalid_snapshot';
    case 'too_large':
    case 'payload_too_large':
      return 'too_large';
    case 'up_to_date':
      return 'up_to_date';
    case 'not_found':
    case 'version_not_found':
      return 'not_found';
    case 'rate_limited':
      return 'rate_limited';
    case 'not_configured':
    case 'publishing_not_configured':
      return 'not_configured';
    case 'password_required':
      return 'password_required';
    case 'invalid_password':
      return 'invalid_password';
    case 'invalid_slug':
      return 'invalid_slug';
    case 'invalid_title':
      return 'invalid_title';
    case 'invalid_description':
      return 'invalid_description';
    case 'invalid_visibility':
      return 'invalid_visibility';
    case 'invalid_payload':
    case 'invalid_publication':
    case 'invalid_workspace':
    case 'invalid_source_documents':
      return 'invalid_payload';
    case 'storage_error':
      return 'storage_error';
    default:
      break;
  }
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'sync_required';
  if (status === 404) return 'not_found';
  if (status === 409) return 'slug_taken';
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'storage_error';
  return 'request_failed';
}

export function hostedPublishingErrorMessage(error: unknown): string {
  if (error instanceof HostedPublishingException) {
    switch (error.code) {
      case 'unauthorized':
        return 'Sign in under Sync & Account to publish to the web.';
      case 'sync_required':
        return 'Hosted web publishing is included with Goosh Sync and Goosh Ask. Upgrade in Settings → Account & Billing; local static export stays free.';
      case 'not_member':
        return 'This publication isn’t available in your workspace. Refresh and try again.';
      case 'slug_taken':
        return 'That URL slug is already in use. Choose another slug.';
      case 'invalid_snapshot':
        return 'The selected pages couldn’t be validated for publishing. Review the selection and try again.';
      case 'too_large':
        return 'This selection is too large for hosted publishing. Unselect some items or use Download ZIP.';
      case 'up_to_date':
        return 'This publication is already up to date.';
      case 'not_found':
        return 'That publication no longer exists. It may have been unpublished.';
      case 'rate_limited':
        return 'Too many requests. Wait a moment and try again.';
      case 'offline':
        return 'Could not reach Goosh Cloud. Check your connection and try again; local export still works.';
      case 'not_configured':
        return 'Hosted publishing isn’t configured in this build. Local static export still works.';
      case 'password_required':
        return 'Enter a password for password-protected publications.';
      case 'invalid_password':
        return 'Passwords must be 8–72 characters.';
      case 'invalid_slug':
        return 'Use 1–64 lowercase letters, numbers, and hyphens for the URL slug.';
      case 'invalid_title':
        return 'Add a title up to 160 characters.';
      case 'invalid_description':
        return 'Keep the description under 1,000 characters.';
      case 'invalid_visibility':
        return 'Choose a valid visibility option.';
      case 'invalid_payload':
        return 'That publishing request wasn’t valid. Review the selection and try again.';
      case 'storage_error':
        return 'Goosh Cloud couldn’t store the publication right now. Try again in a moment.';
      default:
        return 'Hosted publishing request failed. Try again.';
    }
  }
  if (error instanceof Error && error.message) return error.message;
  return 'Hosted publishing request failed. Try again.';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asDateMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function asVisibility(value: unknown): HostedVisibility {
  return value === 'public' ||
    value === 'unlisted' ||
    value === 'password' ||
    value === 'members'
    ? value
    : 'unlisted';
}

export function parseHostedPublication(
  raw: unknown,
  config?: SupabaseRuntimeConfig,
): HostedPublication | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id);
  const slug = asString(record.slug);
  if (!id || !slug) return null;
  const activeVersion = asNumber(record.activeVersion) ?? 1;
  const versionsRaw = Array.isArray(record.versions) ? record.versions : [];
  const versions: HostedPublicationVersion[] = [];
  for (const rawVersion of versionsRaw) {
    const version = asRecord(rawVersion);
    if (!version) continue;
    const number = asNumber(version.version);
    if (number === null || number < 1) continue;
    versions.push({
      version: number,
      fileCount: asNumber(version.fileCount) ?? 0,
      totalBytes: asNumber(version.totalBytes) ?? 0,
      createdAt: asDateMs(version.createdAt),
      active: version.active === true || number === activeVersion,
    });
  }
  versions.sort((a, b) => b.version - a.version);
  const publicPath = asString(record.publicPath, `/functions/v1/pub-site/${slug}/`);
  const publicUrl =
    asString(record.publicUrl) ||
    (config ? hostedPublicUrl(config, slug) : publicPath);
  return {
    id,
    workspaceId: asString(record.workspaceId),
    slug,
    title: asString(record.title),
    description: asString(record.description),
    visibility: asVisibility(record.visibility),
    activeVersion,
    dirty: record.dirty === true,
    dirtyAt: asDateMs(record.dirtyAt),
    lastBuiltAt: asDateMs(record.lastBuiltAt),
    createdAt: asDateMs(record.createdAt),
    updatedAt: asDateMs(record.updatedAt),
    publicUrl,
    publicPath,
    hasPassword: record.hasPassword === true,
    sourceDocumentIds: asStringArray(record.sourceDocumentIds),
    sourceCollectionIds: asStringArray(record.sourceCollectionIds),
    sourceTitle: asString(record.sourceTitle),
    sourceDescription: asString(record.sourceDescription),
    versions,
  };
}

export interface HostedPublishingGateway {
  list(): Promise<HostedPublication[]>;
  publish(request: HostedPublishRequest): Promise<HostedPublishResult>;
  rebuild(request: HostedPublishRequest & { publicationId: string }): Promise<HostedPublishResult>;
  update(request: HostedUpdateRequest): Promise<HostedPublishResult>;
  rollback(publicationId: string, version: number): Promise<HostedPublishResult>;
  unpublish(publicationId: string): Promise<HostedUnpublishResult>;
  memberLink(publicationId: string): Promise<HostedMemberLink>;
}

export interface HostedPublishingGatewayDeps {
  fetchImpl?: typeof fetch;
  getConfig?: () => SupabaseRuntimeConfig;
  getSessionToken?: () => Promise<string | null>;
}

export class SupabaseHostedPublishingGateway implements HostedPublishingGateway {
  private readonly deps: HostedPublishingGatewayDeps;

  constructor(deps: HostedPublishingGatewayDeps = {}) {
    this.deps = deps;
  }

  private config(): SupabaseRuntimeConfig {
    return (this.deps.getConfig ?? getSupabaseConfig)();
  }

  private async sessionToken(): Promise<string | null> {
    if (this.deps.getSessionToken) return this.deps.getSessionToken();
    const client = getSupabaseClient();
    if (!client) return null;
    try {
      const { data } = await client.auth.getSession();
      return data.session?.access_token ?? null;
    } catch {
      return null;
    }
  }

  private async invoke(
    functionName: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const config = this.config();
    if (!config.configured) {
      throw new HostedPublishingException(
        hostedPublishingErrorMessage(
          new HostedPublishingException('', 'not_configured'),
        ),
        'not_configured',
      );
    }
    const token = await this.sessionToken();
    if (!token) {
      throw new HostedPublishingException(
        hostedPublishingErrorMessage(
          new HostedPublishingException('', 'unauthorized'),
        ),
        'unauthorized',
        401,
      );
    }
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${config.url}/functions/v1/${functionName}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          apikey: config.anonKey,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new HostedPublishingException(
        hostedPublishingErrorMessage(new HostedPublishingException('', 'offline')),
        'offline',
      );
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = asRecord(await response.json());
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const code = hostedPublishingErrorCode(
        response.status,
        asString(parsed?.error),
      );
      const error = new HostedPublishingException(
        hostedPublishingErrorMessage(new HostedPublishingException('', code)),
        code,
        response.status,
      );
      throw error;
    }
    if (!parsed) {
      throw new HostedPublishingException(
        'Hosted publishing returned an invalid response.',
        'invalid_response',
        502,
      );
    }
    return parsed;
  }

  private parseResult(
    data: Record<string, unknown>,
    config: SupabaseRuntimeConfig,
  ): HostedPublishResult {
    const publication = parseHostedPublication(data.publication, config);
    if (!publication) {
      throw new HostedPublishingException(
        'Hosted publishing returned an invalid response.',
        'invalid_response',
        502,
      );
    }
    const version = asNumber(data.version) ?? publication.activeVersion;
    return {
      publication,
      version,
      publicUrl: asString(data.publicUrl) || publication.publicUrl,
      publicPath: asString(data.publicPath) || publication.publicPath,
      slug: asString(data.slug) || publication.slug,
    };
  }

  async list(): Promise<HostedPublication[]> {
    const config = this.config();
    const data = await this.invoke('pub-list', {});
    const rows = Array.isArray(data.publications) ? data.publications : [];
    return rows
      .map((row) => parseHostedPublication(row, config))
      .filter((row): row is HostedPublication => row !== null);
  }

  async publish(request: HostedPublishRequest): Promise<HostedPublishResult> {
    const config = this.config();
    const data = await this.invoke('pub-publish', { ...request });
    return this.parseResult(data, config);
  }

  async rebuild(
    request: HostedPublishRequest & { publicationId: string },
  ): Promise<HostedPublishResult> {
    const config = this.config();
    const data = await this.invoke('pub-rebuild', { ...request });
    return this.parseResult(data, config);
  }

  async update(request: HostedUpdateRequest): Promise<HostedPublishResult> {
    const config = this.config();
    const data = await this.invoke('pub-update', { ...request });
    return this.parseResult(data, config);
  }

  async rollback(
    publicationId: string,
    version: number,
  ): Promise<HostedPublishResult> {
    const config = this.config();
    const data = await this.invoke('pub-rollback', { publicationId, version });
    return this.parseResult(data, config);
  }

  async unpublish(publicationId: string): Promise<HostedUnpublishResult> {
    const data = await this.invoke('pub-unpublish', { publicationId });
    return {
      publicationId: asString(data.publicationId, publicationId),
      removed: data.removed === true,
    };
  }

  async memberLink(publicationId: string): Promise<HostedMemberLink> {
    const data = await this.invoke('pub-member-link', { publicationId });
    const url = asString(data.url);
    const token = asString(data.token);
    if (!url || !token) {
      throw new HostedPublishingException(
        'Hosted publishing returned an invalid response.',
        'invalid_response',
        502,
      );
    }
    return {
      url,
      token,
      expiresAt: asDateMs(data.expiresAt),
      ttlSeconds: asNumber(data.ttlSeconds) ?? 0,
    };
  }
}
