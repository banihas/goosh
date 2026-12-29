import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  isTauriRuntime,
  keychainDelete,
  keychainGet,
  keychainSet,
} from '../platform';
import { resolveDocumentFormat } from '../bookSource';
import { getSupabaseConfig, type SupabaseRuntimeConfig } from './config';
import { parseEntitlement, type EntitlementSummary } from './entitlement';
import {
  SyncAuthException,
  SyncException,
  type RemoteAnnotationKind,
  type RemoteBook,
  type RemoteHighlight,
  type RemoteReadingPosition,
  type RemoteSettings,
  type RemoteSyncedAnnotation,
  type RemoteSyncedCollection,
  type RemoteSyncedCollectionDocument,
  type RemoteSyncedDocument,
  type RemoteSyncedIndexMeta,
  type RemoteSyncedLink,
  type SyncUser,
} from './models';

export interface SyncInvite {
  email: string;
  createdAt: string | null;
}

export interface SyncInviteAdminState {
  admins: string[];
  invites: SyncInvite[];
}

export interface EmailChangeStep {
  pending: boolean;
  user: SyncUser | null;
}

export interface SyncAuthGateway {
  configured: boolean;
  currentUser(): Promise<SyncUser | null>;
  authStateChanges(listener: (user: SyncUser | null) => void): () => void;
  sendOtp(email: string): Promise<void>;
  verifyOtp(email: string, code: string): Promise<SyncUser>;
  signInWithPassword(email: string, password: string): Promise<SyncUser>;
  requestPasswordReset(email: string): Promise<void>;
  completePasswordReset(
    email: string,
    code: string,
    newPassword: string,
  ): Promise<SyncUser>;
  updatePassword(newPassword: string): Promise<void>;
  changeEmail(newEmail: string): Promise<EmailChangeStep>;
  confirmEmailChange(newEmail: string, code: string): Promise<EmailChangeStep>;
  getDisplayName(): Promise<string>;
  updateDisplayName(displayName: string): Promise<string>;
  listSyncInvites(): Promise<SyncInviteAdminState>;
  addSyncInvite(email: string): Promise<SyncInvite>;
  revokeSyncInvite(email: string): Promise<void>;
  signOut(): Promise<void>;
  getEntitlement(): Promise<EntitlementSummary | null>;
  createCheckout(
    plan: 'sync' | 'ask',
    interval: 'month' | 'year',
  ): Promise<string>;
  createPortalSession(): Promise<string>;
  deleteAccount(): Promise<void>;
}

export interface SyncGateway {
  uploadCover(bookHash: string, bytes: ArrayBuffer): Promise<void>;
  downloadCover(bookHash: string): Promise<ArrayBuffer | null>;
  deleteCover(bookHash: string): Promise<void>;
  uploadSource(
    bookHash: string,
    bytes: ArrayBuffer,
    contentType: string,
  ): Promise<void>;
  downloadSource(bookHash: string): Promise<ArrayBuffer | null>;
  deleteSource(bookHash: string): Promise<void>;
  pushBooks(rows: RemoteBook[]): Promise<void>;
  pushReadingPositions(rows: RemoteReadingPosition[]): Promise<void>;
  pushHighlights(rows: RemoteHighlight[]): Promise<void>;
  pushSettings(settings: RemoteSettings): Promise<void>;
  pullBooks(): Promise<RemoteBook[]>;
  pullReadingPositions(): Promise<RemoteReadingPosition[]>;
  pullHighlights(): Promise<RemoteHighlight[]>;
  pullSettings(): Promise<RemoteSettings | null>;
  deleteRemoteBookContent(bookHash: string): Promise<void>;
  /** Workspace-scoped knowledge sync (optional for older test doubles). */
  ensureWorkspace?(): Promise<string>;
  pushSyncedDocuments?(rows: RemoteSyncedDocument[]): Promise<void>;
  pullSyncedDocuments?(): Promise<RemoteSyncedDocument[]>;
  pushSyncedLinks?(rows: RemoteSyncedLink[]): Promise<void>;
  pullSyncedLinks?(): Promise<RemoteSyncedLink[]>;
  pushSyncedAnnotations?(rows: RemoteSyncedAnnotation[]): Promise<void>;
  pullSyncedAnnotations?(): Promise<RemoteSyncedAnnotation[]>;
  pushSyncedCollections?(rows: RemoteSyncedCollection[]): Promise<void>;
  pullSyncedCollections?(): Promise<RemoteSyncedCollection[]>;
  pushSyncedCollectionDocuments?(
    rows: RemoteSyncedCollectionDocument[],
  ): Promise<void>;
  pullSyncedCollectionDocuments?(): Promise<RemoteSyncedCollectionDocument[]>;
  pushSyncedIndexMeta?(meta: RemoteSyncedIndexMeta): Promise<void>;
  pullSyncedIndexMeta?(): Promise<RemoteSyncedIndexMeta | null>;
}

let clientInstance: SupabaseClient | null = null;
let clientConfigKey = '';

/**
 * Desktop session storage backed by the OS keychain. Supabase accepts async
 * storage methods, so session tokens never touch localStorage or SQLite.
 */
const keychainSessionStorage = {
  async getItem(key: string): Promise<string | null> {
    try {
      return await keychainGet(key);
    } catch {
      return null;
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    await keychainSet(key, value);
  },
  async removeItem(key: string): Promise<void> {
    try {
      await keychainDelete(key);
    } catch {
      // Removing a missing keychain entry is harmless on sign-out.
    }
  },
};

export function getSupabaseClient(): SupabaseClient | null {
  const config = getSupabaseConfig();
  if (!config.configured) return null;
  const key = `${config.url}\u0000${config.anonKey}`;
  if (!clientInstance || clientConfigKey !== key) {
    clientInstance = createClient(config.url, config.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: 'goosh.supabase.auth',
        ...(isTauriRuntime() ? { storage: keychainSessionStorage } : {}),
      },
    });
    clientConfigKey = key;
  }
  return clientInstance;
}

function toSyncUser(user: { id?: string; email?: string | null } | null | undefined): SyncUser | null {
  if (!user || typeof user.id !== 'string' || !user.id) return null;
  return { id: user.id, email: typeof user.email === 'string' ? user.email : '' };
}

function mapAuthError(error: unknown, verify: boolean): string {
  if (error && typeof error === 'object') {
    const map = error as Record<string, unknown>;
    const status = typeof map.status === 'number' ? map.status : Number(map.status ?? 0);
    const code = typeof map.code === 'string' ? map.code : '';
    if (status === 429 || code.toLowerCase().includes('rate')) {
      return 'Too many requests. Wait a moment and try again.';
    }
  }
  return verify
    ? 'That sign-in code is invalid or has expired. Request a new code and try again.'
    : 'Could not send a sign-in code. Check the email address and try again.';
}

export interface SupabaseAuthGatewayDeps {
  getClient?: () => SupabaseClient | null;
  config?: SupabaseRuntimeConfig;
  fetchImpl?: typeof fetch;
}

export class SupabaseAuthGateway implements SyncAuthGateway {
  readonly configured: boolean;
  private readonly getClientImpl: () => SupabaseClient | null;
  private readonly config: SupabaseRuntimeConfig;
  private readonly fetchImpl: typeof fetch | undefined;

  constructor(deps: SupabaseAuthGatewayDeps = {}) {
    this.getClientImpl = deps.getClient ?? getSupabaseClient;
    this.config = deps.config ?? getSupabaseConfig();
    this.fetchImpl = deps.fetchImpl;
    this.configured = this.config.configured;
  }

  private requireClient(): SupabaseClient {
    const client = this.getClientImpl();
    if (!client) throw new SyncAuthException('Supabase sync is not configured.');
    return client;
  }

  async currentUser(): Promise<SyncUser | null> {
    const client = this.getClientImpl();
    if (!client) return null;
    try {
      const { data } = await client.auth.getSession();
      return toSyncUser(data.session?.user ?? null);
    } catch {
      return null;
    }
  }

  authStateChanges(listener: (user: SyncUser | null) => void): () => void {
    const client = this.getClientImpl();
    if (!client) return () => undefined;
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      listener(toSyncUser(session?.user ?? null));
    });
    return () => data.subscription.unsubscribe();
  }

  async sendOtp(email: string): Promise<void> {
    const client = this.requireClient();
    try {
      const { error } = await client.auth.signInWithOtp({ email });
      if (error) throw new SyncAuthException(mapAuthError(error, false));
    } catch (error) {
      if (error instanceof SyncAuthException) throw error;
      throw new SyncAuthException(
        'Could not send a sign-in code. Check your connection and email.',
      );
    }
  }

  async verifyOtp(email: string, code: string): Promise<SyncUser> {
    const client = this.requireClient();
    try {
      const { data, error } = await client.auth.verifyOtp({
        email,
        token: code,
        type: 'email',
      });
      if (error) throw new SyncAuthException(mapAuthError(error, true));
      const user = toSyncUser(data.user);
      if (!user) {
        throw new SyncAuthException(
          'Could not verify that code. Request a new code and try again.',
        );
      }
      return user;
    } catch (error) {
      if (error instanceof SyncAuthException) throw error;
      throw new SyncAuthException(
        'Could not verify that code. Check your connection and try again.',
      );
    }
  }

  async signInWithPassword(email: string, password: string): Promise<SyncUser> {
    const client = this.requireClient();
    try {
      const { data, error } = await client.auth.signInWithPassword({
        email,
        password,
      });
      if (error) throw new SyncAuthException(mapPasswordSignInError(error));
      const user = toSyncUser(data.user);
      if (!user) {
        throw new SyncAuthException(
          'Could not sign in. Check your connection and try again.',
        );
      }
      return user;
    } catch (error) {
      if (error instanceof SyncAuthException) throw error;
      throw new SyncAuthException(
        'Could not sign in. Check your connection and try again.',
      );
    }
  }

  async requestPasswordReset(email: string): Promise<void> {
    const client = this.requireClient();
    try {
      const { error } = await client.auth.resetPasswordForEmail(email);
      if (error) throw new SyncAuthException(mapPasswordResetError(error));
    } catch (error) {
      if (error instanceof SyncAuthException) throw error;
      throw new SyncAuthException(
        'Could not send a password reset code. Check your connection and try again.',
      );
    }
  }

  async completePasswordReset(
    email: string,
    code: string,
    newPassword: string,
  ): Promise<SyncUser> {
    const client = this.requireClient();
    try {
      const { data, error } = await client.auth.verifyOtp({
        email,
        token: code,
        type: 'recovery',
      });
      if (error) throw new SyncAuthException(mapRecoveryCodeError(error));
      const user = toSyncUser(data.user);
      if (!user) {
        throw new SyncAuthException(
          'That recovery code is invalid or has expired. Request a new code and try again.',
        );
      }
      const { error: updateError } = await client.auth.updateUser({
        password: newPassword,
      });
      if (updateError) {
        throw new SyncAuthException(mapPasswordUpdateError(updateError));
      }
      return user;
    } catch (error) {
      if (error instanceof SyncAuthException) throw error;
      throw new SyncAuthException(
        'Could not reset your password. Check your connection and try again.',
      );
    }
  }

  async updatePassword(newPassword: string): Promise<void> {
    const client = this.requireClient();
    try {
      const { error } = await client.auth.updateUser({ password: newPassword });
      if (error) throw new SyncAuthException(mapPasswordUpdateError(error));
    } catch (error) {
      if (error instanceof SyncAuthException) throw error;
      throw new SyncAuthException(
        'Could not update your password. Check your connection and try again.',
      );
    }
  }

  async changeEmail(newEmail: string): Promise<EmailChangeStep> {
    const client = this.requireClient();
    try {
      const { data, error } = await client.auth.updateUser({ email: newEmail });
      if (error) throw new SyncAuthException(mapEmailChangeError(error));
      const user = toSyncUser(data.user);
      const applied =
        user !== null && user.email.toLowerCase() === newEmail.toLowerCase();
      return { pending: !applied, user: applied ? user : null };
    } catch (error) {
      if (error instanceof SyncAuthException) throw error;
      throw new SyncAuthException(
        'Could not change your email. Check your connection and try again.',
      );
    }
  }

  async confirmEmailChange(
    newEmail: string,
    code: string,
  ): Promise<EmailChangeStep> {
    const client = this.requireClient();
    try {
      const { data, error } = await client.auth.verifyOtp({
        email: newEmail,
        token: code,
        type: 'email_change',
      });
      if (error) throw new SyncAuthException(mapEmailChangeConfirmError(error));
      const user = toSyncUser(data.user);
      // With Secure Email Change enabled, the first accepted code returns no
      // user/session and Supabase expects a second code from the other inbox.
      return user
        ? { pending: false, user }
        : { pending: true, user: null };
    } catch (error) {
      if (error instanceof SyncAuthException) throw error;
      throw new SyncAuthException(
        'Could not confirm your email change. Check your connection and try again.',
      );
    }
  }

  async getDisplayName(): Promise<string> {
    const client = this.getClientImpl();
    if (!client) return '';
    const user = await this.currentUser();
    if (!user) return '';
    try {
      const { data, error } = await client
        .from('profiles')
        .select('display_name')
        .eq('user_id', user.id)
        .maybeSingle();
      if (error) throw error;
      const record = asRecord(data);
      return record && typeof record.display_name === 'string'
        ? record.display_name
        : '';
    } catch {
      throw new SyncException('Could not load your profile. Try again.');
    }
  }

  async updateDisplayName(displayName: string): Promise<string> {
    const data = await this.invokeFunction('profile-update', { displayName });
    const name = asString(data.displayName);
    if (!name) {
      throw new SyncException('Goosh Cloud returned an unexpected response. Try again.');
    }
    return name;
  }

  async listSyncInvites(): Promise<SyncInviteAdminState> {
    const data = await this.invokeFunction('sync-invite-list', {});
    const admins = (Array.isArray(data.admins) ? data.admins : [])
      .filter((item): item is string => typeof item === 'string')
      .map((email) => email.toLowerCase());
    const invites = (Array.isArray(data.invites) ? data.invites : [])
      .map((item) => {
        const record = asRecord(item);
        const email = asString(record?.email).toLowerCase();
        if (!email) return null;
        const createdAt = asString(record?.createdAt);
        return { email, createdAt: createdAt || null };
      })
      .filter((item): item is SyncInvite => item !== null);
    return { admins, invites };
  }

  async addSyncInvite(email: string): Promise<SyncInvite> {
    const data = await this.invokeFunction('sync-invite-add', { email });
    const record = asRecord(data.invite);
    const saved = asString(record?.email).toLowerCase() || email;
    const createdAt = asString(record?.createdAt);
    return { email: saved, createdAt: createdAt || null };
  }

  async revokeSyncInvite(email: string): Promise<void> {
    await this.invokeFunction('sync-invite-revoke', { email });
  }

  async signOut(): Promise<void> {
    const client = this.getClientImpl();
    if (!client) return;
    try {
      await client.auth.signOut();
    } catch {
      // Local state is always cleared; offline sign-out still succeeds.
    }
  }

  async getEntitlement(): Promise<EntitlementSummary | null> {
    const client = this.getClientImpl();
    if (!client) return null;
    const { data, error } = await client.rpc('get_my_entitlement');
    if (error) {
      throw new SyncException('Could not load your plan and sync status.');
    }
    return parseEntitlement(data);
  }

  async createCheckout(
    plan: 'sync' | 'ask',
    interval: 'month' | 'year',
  ): Promise<string> {
    const client = this.requireClient();
    const { data, error } = await client.functions.invoke('create-checkout', {
      body: { plan, interval },
    });
    if (error) {
      throw new SyncException(
        'Could not start checkout. Check your connection and try again.',
      );
    }
    const record = asRecord(data);
    const url = record && typeof record.url === 'string' ? record.url : '';
    if (!/^https?:\/\//.test(url)) {
      throw new SyncException('Checkout did not return a valid link. Try again.');
    }
    return url;
  }

  async createPortalSession(): Promise<string> {
    const client = this.requireClient();
    const { data, error } = await client.functions.invoke('customer-portal', {
      body: {},
    });
    if (error) {
      throw new SyncException(
        'Could not open the subscription portal. Check your connection and try again.',
      );
    }
    const record = asRecord(data);
    const url = record && typeof record.url === 'string' ? record.url : '';
    if (!/^https?:\/\//.test(url)) {
      throw new SyncException('The subscription portal did not return a valid link.');
    }
    return url;
  }

  async deleteAccount(): Promise<void> {
    const client = this.requireClient();
    const { error } = await client.functions.invoke('delete-account', {
      body: {},
    });
    if (error) {
      throw new SyncException(
        'Could not delete your account. Check your connection and try again.',
      );
    }
  }

  private async invokeFunction(
    functionName: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.config.configured) {
      throw new SyncException('Supabase sync is not configured.');
    }
    const client = this.getClientImpl();
    if (!client) {
      throw new SyncException('Supabase sync is not configured.');
    }
    let token = '';
    try {
      const { data } = await client.auth.getSession();
      token = data.session?.access_token ?? '';
    } catch {
      token = '';
    }
    if (!token) {
      throw new SyncAuthException('Sign in to manage your Goosh account.');
    }
    const fetchImpl = this.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(`${this.config.url}/functions/v1/${functionName}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          apikey: this.config.anonKey,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new SyncException(
        'Could not reach Goosh Cloud. Check your connection and try again.',
      );
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = asRecord(await response.json());
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const code = asString(parsed?.error).trim().toLowerCase();
      throw new SyncException(syncFunctionErrorMessage(response.status, code));
    }
    if (!parsed) {
      throw new SyncException('Goosh Cloud returned an unexpected response. Try again.');
    }
    return parsed;
  }
}

function mapPasswordSignInError(error: unknown): string {
  const map = asRecord(error) ?? {};
  const status = typeof map.status === 'number' ? map.status : Number(map.status ?? 0);
  const code = String(map.code ?? '').toLowerCase();
  if (status === 429 || code.includes('rate')) {
    return 'Too many attempts. Wait a moment and try again.';
  }
  if (code === 'email_not_confirmed') {
    return 'Confirm your email address before signing in.';
  }
  if (code === 'invalid_credentials' || status === 400) {
    return 'Incorrect email or password. Try again or use an email sign-in code.';
  }
  return 'Could not sign in. Check your connection and try again.';
}

function mapPasswordResetError(error: unknown): string {
  const map = asRecord(error) ?? {};
  const status = typeof map.status === 'number' ? map.status : Number(map.status ?? 0);
  const code = String(map.code ?? '').toLowerCase();
  if (status === 429 || code.includes('rate')) {
    return 'Too many requests. Wait a moment and try again.';
  }
  if (code === 'user_not_found' || status === 404) {
    return 'If that email has a Goosh account, a reset code is on its way.';
  }
  return 'Could not send a password reset code. Check your connection and try again.';
}

function mapRecoveryCodeError(error: unknown): string {
  const map = asRecord(error) ?? {};
  const status = typeof map.status === 'number' ? map.status : Number(map.status ?? 0);
  const code = String(map.code ?? '').toLowerCase();
  if (status === 429 || code.includes('rate')) {
    return 'Too many attempts. Wait a moment and try again.';
  }
  return 'That recovery code is invalid or has expired. Request a new code and try again.';
}

function mapPasswordUpdateError(error: unknown): string {
  const map = asRecord(error) ?? {};
  const status = typeof map.status === 'number' ? map.status : Number(map.status ?? 0);
  const code = String(map.code ?? '').toLowerCase();
  if (status === 429 || code.includes('rate')) {
    return 'Too many attempts. Wait a moment and try again.';
  }
  if (code === 'weak_password') {
    return 'Choose a stronger password with at least 8 characters.';
  }
  if (code === 'same_password') {
    return 'Choose a password different from your current password.';
  }
  if (code === 'reauthentication_needed') {
    return 'For security, sign in again before changing your password.';
  }
  return 'Could not update your password. Check your connection and try again.';
}

function mapEmailChangeError(error: unknown): string {
  const map = asRecord(error) ?? {};
  const status = typeof map.status === 'number' ? map.status : Number(map.status ?? 0);
  const code = String(map.code ?? '').toLowerCase();
  if (status === 429 || code.includes('rate')) {
    return 'Too many attempts. Wait a moment and try again.';
  }
  if (code === 'email_exists' || code === 'email_conflict') {
    return 'That email address is already in use.';
  }
  if (code === 'email_address_invalid' || code === 'validation_failed') {
    return 'Enter a valid email address.';
  }
  return 'Could not change your email. Check your connection and try again.';
}

function mapEmailChangeConfirmError(error: unknown): string {
  const map = asRecord(error) ?? {};
  const status = typeof map.status === 'number' ? map.status : Number(map.status ?? 0);
  const code = String(map.code ?? '').toLowerCase();
  if (status === 429 || code.includes('rate')) {
    return 'Too many attempts. Wait a moment and try again.';
  }
  return 'That confirmation code is invalid or has expired. Request a new code and try again.';
}

function syncFunctionErrorMessage(status: number, code: string): string {
  switch (code) {
    case 'unauthorized':
      return 'Sign in to manage your Goosh account.';
    case 'admin_required':
      return 'Only cloud-sync admins can manage invites.';
    case 'invalid_email':
      return 'Enter a valid email address.';
    case 'admin_protected':
      return 'That email is protected as the cloud-sync admin and can’t be removed here.';
    case 'last_sync_admin':
      return 'Cloud sync needs at least one admin account.';
    case 'invite_not_found':
      return 'That invite is no longer active. Refresh and try again.';
    case 'invalid_display_name':
      return 'Use 1–60 characters for your display name.';
    case 'payload_too_large':
      return 'That request was too large. Try again with shorter text.';
    case 'rate_limited':
      return 'Too many requests. Wait a moment and try again.';
    case 'invalid_payload':
      return 'That request was invalid. Refresh and try again.';
    default:
      if (status === 401) return 'Sign in to manage your Goosh account.';
      if (status === 403) return 'Only cloud-sync admins can manage invites.';
      if (status === 429) return 'Too many requests. Wait a moment and try again.';
      return 'Goosh Cloud couldn’t complete that request. Try again in a moment.';
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Maps a remote book row to the Supabase `books` payload. */
export function remoteBookPushPayload(
  userId: string,
  row: RemoteBook,
): Record<string, unknown> {
  return {
    user_id: userId,
    book_hash: row.bookHash,
    title: row.title,
    author: row.author,
    format: row.format,
    page_count: row.pageCount,
    source_file_name: row.sourceFileName,
    added_at: new Date(row.addedAt).toISOString(),
    last_opened_at: isoOrNull(row.lastOpenedAt),
    deleted_at: isoOrNull(row.deletedAt),
  };
}

/** Reads a remote `books` row, backfilling legacy rows without `format`. */
export function remoteBookFromRow(raw: unknown): RemoteBook | null {
  const row = asRecord(raw);
  if (!row) return null;
  const bookHash = asString(row.book_hash);
  if (!bookHash) return null;
  const sourceFileName = asString(row.source_file_name);
  return {
    bookHash,
    title: asString(row.title),
    author: asString(row.author),
    format: resolveDocumentFormat(row.format, sourceFileName),
    pageCount: Math.round(asNumber(row.page_count, 0)),
    sourceFileName,
    addedAt: asDateMs(row.added_at, 0) ?? 0,
    lastOpenedAt: asDateMs(row.last_opened_at, null),
    deletedAt: asDateMs(row.deleted_at, null),
    updatedAt: asDateMs(row.updated_at, null) ?? undefined,
  };
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asBool(value: unknown): boolean {
  return value === true;
}

function asDateMs(value: unknown, fallback: number | null = null): number | null {
  if (typeof value !== 'string' || !value) return fallback;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function isoOrNull(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined) return null;
  return new Date(ms).toISOString();
}

const SYNC_PAGE_SIZE = 500;

function isoOrNow(ms: number | null | undefined): string {
  return new Date(ms ?? Date.now()).toISOString();
}

function parseTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function parseMetadata(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseIndexStatus(value: unknown): RemoteSyncedIndexMeta['status'] {
  return value === 'indexing' || value === 'ready' || value === 'error'
    ? value
    : 'idle';
}

function parseAnnotationKind(value: unknown): RemoteAnnotationKind {
  return value === 'bookmark' ||
    value === 'reading_position' ||
    value === 'listening_position'
    ? value
    : 'highlight';
}

function parseLinkKind(value: unknown): 'wikilink' | 'mention' | 'extract' {
  return value === 'mention' || value === 'extract' ? value : 'wikilink';
}

function rowToRemoteDocument(raw: unknown): RemoteSyncedDocument | null {
  const row = asRecord(raw);
  if (!row) return null;
  const documentHash = asString(row.document_hash);
  if (!documentHash) return null;
  const format = asString(row.format, 'pdf');
  return {
    documentHash,
    format: (
      ['pdf', 'epub', 'markdown', 'html', 'docx', 'text', 'image'].includes(format)
        ? format
        : 'pdf'
    ) as RemoteSyncedDocument['format'],
    title: asString(row.title),
    author: asString(row.author),
    tags: parseTags(row.tags),
    content: typeof row.content === 'string' ? row.content : null,
    metadata: parseMetadata(row.metadata),
    addedAt: asDateMs(row.added_at, 0) ?? 0,
    lastOpenedAt: asDateMs(row.last_opened_at, null),
    deletedAt: asDateMs(row.deleted_at, null),
    updatedAt: asDateMs(row.updated_at, null) ?? undefined,
  };
}

function rowToRemoteLink(raw: unknown): RemoteSyncedLink | null {
  const row = asRecord(raw);
  if (!row) return null;
  const id = asString(row.id);
  const fromDocumentHash = asString(row.from_document_hash);
  if (!id || !fromDocumentHash) return null;
  return {
    id,
    fromDocumentHash,
    fromChapterId: asNullableString(row.from_chapter_id),
    fromParagraphId: asNullableString(row.from_paragraph_id),
    fromBlockId: asNullableString(row.from_block_id),
    targetDocumentHash: asNullableString(row.target_document_hash),
    targetTitle: asString(row.target_title),
    targetHeading: asNullableString(row.target_heading),
    targetBlockId: asNullableString(row.target_block_id),
    anchor: asNullableString(row.anchor),
    label: asNullableString(row.label),
    kind: parseLinkKind(row.kind),
    contextSnippet: asNullableString(row.context_snippet),
    fromOffset: asNullableNumber(row.from_offset),
    targetChapterId: asNullableString(row.target_chapter_id),
    targetParagraphId: asNullableString(row.target_paragraph_id),
    startOffset: asNullableNumber(row.start_offset),
    endOffset: asNullableNumber(row.end_offset),
    page: asNullableNumber(row.page),
    createdAt: asDateMs(row.created_at, 0) ?? 0,
    deletedAt: asDateMs(row.deleted_at, null),
    updatedAt: asDateMs(row.updated_at, null) ?? undefined,
  };
}

function rowToRemoteAnnotation(raw: unknown): RemoteSyncedAnnotation | null {
  const row = asRecord(raw);
  if (!row) return null;
  const id = asString(row.id);
  const documentHash = asString(row.document_hash);
  if (!id || !documentHash) return null;
  return {
    id,
    documentHash,
    kind: parseAnnotationKind(row.kind),
    chapterId: asNullableString(row.chapter_id),
    paragraphId: asNullableString(row.paragraph_id),
    pageIndex: asNullableNumber(row.page_index),
    startOffset: asNullableNumber(row.start_offset),
    endOffset: asNullableNumber(row.end_offset),
    color: asNullableString(row.color),
    text: asNullableString(row.text),
    note: asNullableString(row.note),
    label: asNullableString(row.label),
    percent: asNullableNumber(row.percent),
    finished: asBool(row.finished),
    charOffset: asNullableNumber(row.char_offset),
    anchor: parseMetadata(row.anchor),
    createdAt: asDateMs(row.created_at, 0) ?? 0,
    deletedAt: asDateMs(row.deleted_at, null),
    updatedAt: asDateMs(row.updated_at, null) ?? undefined,
  };
}

function rowToRemoteCollection(raw: unknown): RemoteSyncedCollection | null {
  const row = asRecord(raw);
  if (!row) return null;
  const id = asString(row.id);
  if (!id) return null;
  return {
    id,
    name: asString(row.name),
    createdAt: asDateMs(row.created_at, 0) ?? 0,
    deletedAt: asDateMs(row.deleted_at, null),
    updatedAt: asDateMs(row.updated_at, null) ?? undefined,
  };
}

function rowToRemoteCollectionDocument(
  raw: unknown,
): RemoteSyncedCollectionDocument | null {
  const row = asRecord(raw);
  if (!row) return null;
  const id = asString(row.id);
  const collectionId = asString(row.collection_id);
  const documentHash = asString(row.document_hash);
  if (!id || !collectionId || !documentHash) return null;
  return {
    id,
    collectionId,
    documentHash,
    addedAt: asDateMs(row.added_at, 0) ?? 0,
    deletedAt: asDateMs(row.deleted_at, null),
    updatedAt: asDateMs(row.updated_at, null) ?? undefined,
  };
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function rowToRemoteIndexMeta(raw: unknown): RemoteSyncedIndexMeta | null {
  const row = asRecord(raw);
  if (!row) return null;
  const workspaceId = asString(row.workspace_id);
  if (!workspaceId) return null;
  return {
    workspaceId,
    indexVersion: Math.round(asNumber(row.index_version, 1)),
    chunkerVersion: Math.round(asNumber(row.chunker_version, 1)),
    embeddingModel: asString(row.embedding_model),
    embeddingDim: Math.round(asNumber(row.embedding_dim, 0)),
    extractionModel: asString(row.extraction_model),
    communityModel: asString(row.community_model),
    documentCount: Math.round(asNumber(row.document_count, 0)),
    chunkCount: Math.round(asNumber(row.chunk_count, 0)),
    entityCount: Math.round(asNumber(row.entity_count, 0)),
    relationCount: Math.round(asNumber(row.relation_count, 0)),
    communityCount: Math.round(asNumber(row.community_count, 0)),
    status: parseIndexStatus(row.status),
    error: asNullableString(row.error),
    builtAt: asDateMs(row.built_at, null),
    updatedAt: asDateMs(row.updated_at, null) ?? undefined,
  };
}

export class SupabaseSyncGateway implements SyncGateway {
  private readonly userIdProvider: () => Promise<string | null>;
  private workspaceId: string | null = null;

  constructor(userIdProvider: () => Promise<string | null>) {
    this.userIdProvider = userIdProvider;
  }

  private async context(): Promise<{ client: SupabaseClient; userId: string }> {
    const client = getSupabaseClient();
    if (!client) throw new SyncException('Supabase sync is not configured.');
    const userId = await this.userIdProvider();
    if (!userId) throw new SyncException('Sign in to sync your library.');
    return { client, userId };
  }

  private coverPath(userId: string, bookHash: string): string {
    return `${userId}/${bookHash}.jpg`;
  }

  private sourcePath(userId: string, bookHash: string): string {
    return `${userId}/${bookHash}`;
  }

  async uploadSource(
    bookHash: string,
    bytes: ArrayBuffer,
    contentType: string,
  ): Promise<void> {
    const { client, userId } = await this.context();
    const { error } = await client.storage
      .from('book-sources')
      .upload(this.sourcePath(userId, bookHash), bytes, {
        upsert: true,
        contentType: contentType || 'application/octet-stream',
      });
    if (error) {
      throw new SyncException('Could not upload a book source file to sync.');
    }
  }

  async downloadSource(bookHash: string): Promise<ArrayBuffer | null> {
    const { client, userId } = await this.context();
    const { data, error } = await client.storage
      .from('book-sources')
      .download(this.sourcePath(userId, bookHash));
    if (error) {
      const status = String((error as unknown as Record<string, unknown>).status ?? '');
      if (status === '404' || status === '400' || status === '403') return null;
      throw new SyncException('Could not download a book source file from sync.');
    }
    if (!data) return null;
    return data.arrayBuffer();
  }

  async deleteSource(bookHash: string): Promise<void> {
    const { client, userId } = await this.context();
    const { error } = await client.storage
      .from('book-sources')
      .remove([this.sourcePath(userId, bookHash)]);
    if (error) {
      const status = String((error as unknown as Record<string, unknown>).status ?? '');
      if (status !== '404') {
        throw new SyncException('Could not delete a book source file from sync.');
      }
    }
  }

  async uploadCover(bookHash: string, bytes: ArrayBuffer): Promise<void> {
    const { client, userId } = await this.context();
    const { error } = await client.storage
      .from('book-covers')
      .upload(this.coverPath(userId, bookHash), bytes, {
        upsert: true,
        contentType: 'image/jpeg',
      });
    if (error) throw new SyncException('Could not upload a book cover to sync.');
  }

  async downloadCover(bookHash: string): Promise<ArrayBuffer | null> {
    const { client, userId } = await this.context();
    const { data, error } = await client.storage
      .from('book-covers')
      .download(this.coverPath(userId, bookHash));
    if (error) {
      const status = String((error as unknown as Record<string, unknown>).status ?? '');
      if (status === '404' || status === '400' || status === '403') return null;
      throw new SyncException('Could not download a book cover from sync.');
    }
    if (!data) return null;
    return data.arrayBuffer();
  }

  async deleteCover(bookHash: string): Promise<void> {
    try {
      const { client, userId } = await this.context();
      await client.storage
        .from('book-covers')
        .remove([this.coverPath(userId, bookHash)]);
    } catch {
      // Cover cleanup is best effort.
    }
  }

  async pushBooks(rows: RemoteBook[]): Promise<void> {
    if (rows.length === 0) return;
    const { client, userId } = await this.context();
    const payload = rows.map((row) => remoteBookPushPayload(userId, row));
    const { error } = await client
      .from('books')
      .upsert(payload, { onConflict: 'user_id,book_hash' });
    if (error) throw new SyncException('Could not upload books to sync.');
  }

  async pushReadingPositions(rows: RemoteReadingPosition[]): Promise<void> {
    if (rows.length === 0) return;
    const { client, userId } = await this.context();
    const payload = rows.map((row) => ({
      user_id: userId,
      book_hash: row.bookHash,
      chapter_id: row.chapterId,
      paragraph_id: row.paragraphId,
      char_offset: row.charOffset,
      percent: Math.min(1, Math.max(0, row.percent)),
      finished: row.finished,
    }));
    const { error } = await client
      .from('reading_progress')
      .upsert(payload, { onConflict: 'user_id,book_hash' });
    if (error) throw new SyncException('Could not upload reading progress to sync.');
  }

  async pushHighlights(rows: RemoteHighlight[]): Promise<void> {
    if (rows.length === 0) return;
    const { client, userId } = await this.context();
    const payload = rows.map((row) => ({
      user_id: userId,
      id: row.id,
      book_hash: row.bookHash,
      chapter_id: row.chapterId,
      paragraph_id: row.paragraphId,
      start_offset: row.startOffset,
      end_offset: row.endOffset,
      color: row.color,
      created_at: new Date(row.createdAt).toISOString(),
      deleted_at: isoOrNull(row.deletedAt),
    }));
    const { error } = await client
      .from('highlights')
      .upsert(payload, { onConflict: 'user_id,id' });
    if (error) throw new SyncException('Could not upload highlights to sync.');
  }

  async pushSettings(settings: RemoteSettings): Promise<void> {
    const { client, userId } = await this.context();
    const { error } = await client.from('user_settings').upsert(
      {
        user_id: userId,
        reader_json: settings.readerJson,
        tts_json: settings.ttsJson,
      },
      { onConflict: 'user_id' },
    );
    if (error) throw new SyncException('Could not upload settings to sync.');
  }

  async pullBooks(): Promise<RemoteBook[]> {
    const { client, userId } = await this.context();
    const { data, error } = await client
      .from('books')
      .select('*')
      .eq('user_id', userId);
    if (error) throw new SyncException('Could not download books from sync.');
    const list = Array.isArray(data) ? data : [];
    const out: RemoteBook[] = [];
    for (const raw of list) {
      const book = remoteBookFromRow(raw);
      if (book) out.push(book);
    }
    return out;
  }

  async pullReadingPositions(): Promise<RemoteReadingPosition[]> {
    const { client, userId } = await this.context();
    const { data, error } = await client
      .from('reading_progress')
      .select('*')
      .eq('user_id', userId);
    if (error) throw new SyncException('Could not download reading progress from sync.');
    const list = Array.isArray(data) ? data : [];
    const out: RemoteReadingPosition[] = [];
    for (const raw of list) {
      const row = asRecord(raw);
      if (!row) continue;
      const bookHash = asString(row.book_hash);
      if (!bookHash) continue;
      out.push({
        bookHash,
        chapterId: asString(row.chapter_id),
        paragraphId: asString(row.paragraph_id),
        charOffset: Math.round(asNumber(row.char_offset, 0)),
        percent: asNumber(row.percent, 0),
        finished: asBool(row.finished),
        updatedAt: asDateMs(row.updated_at, null) ?? undefined,
      });
    }
    return out;
  }

  async pullHighlights(): Promise<RemoteHighlight[]> {
    const { client, userId } = await this.context();
    const { data, error } = await client
      .from('highlights')
      .select('*')
      .eq('user_id', userId);
    if (error) throw new SyncException('Could not download highlights from sync.');
    const list = Array.isArray(data) ? data : [];
    const out: RemoteHighlight[] = [];
    for (const raw of list) {
      const row = asRecord(raw);
      if (!row) continue;
      const id = asString(row.id);
      const bookHash = asString(row.book_hash);
      if (!id || !bookHash) continue;
      out.push({
        id,
        bookHash,
        chapterId: asString(row.chapter_id),
        paragraphId: asString(row.paragraph_id),
        startOffset: Math.round(asNumber(row.start_offset, 0)),
        endOffset: Math.round(asNumber(row.end_offset, 0)),
        color: asString(row.color, 'yellow') || 'yellow',
        createdAt: asDateMs(row.created_at, Date.now()) ?? Date.now(),
        deletedAt: asDateMs(row.deleted_at, null),
        updatedAt: asDateMs(row.updated_at, null) ?? undefined,
      });
    }
    return out;
  }

  async pullSettings(): Promise<RemoteSettings | null> {
    const { client, userId } = await this.context();
    const { data, error } = await client
      .from('user_settings')
      .select('*')
      .eq('user_id', userId)
      .limit(1);
    if (error) throw new SyncException('Could not download settings from sync.');
    const first = Array.isArray(data) ? asRecord(data[0] ?? null) : null;
    if (!first) return null;
    return {
      readerJson: asString(first.reader_json, '{}') || '{}',
      ttsJson: asString(first.tts_json, '{}') || '{}',
      updatedAt: asDateMs(first.updated_at, null) ?? undefined,
    };
  }

  async deleteRemoteBookContent(bookHash: string): Promise<void> {
    const { client, userId } = await this.context();
    const positions = await client
      .from('reading_progress')
      .delete()
      .eq('user_id', userId)
      .eq('book_hash', bookHash);
    if (positions.error) {
      throw new SyncException('Could not delete synced progress for this book.');
    }
    const highlights = await client
      .from('highlights')
      .delete()
      .eq('user_id', userId)
      .eq('book_hash', bookHash);
    if (highlights.error) {
      throw new SyncException('Could not delete synced highlights for this book.');
    }
  }

  /* ---------- Workspace-scoped knowledge sync ---------- */

  async ensureWorkspace(): Promise<string> {
    if (this.workspaceId) return this.workspaceId;
    const { client, userId } = await this.context();
    try {
      const { data, error } = await client.rpc('ensure_personal_workspace');
      if (!error && typeof data === 'string' && data.length > 0) {
        this.workspaceId = data;
        return data;
      }
    } catch {
      // Fall through to workspace lookup for older deployments.
    }
    const { data, error } = await client
      .from('workspaces')
      .select('id')
      .eq('owner_id', userId)
      .limit(1);
    if (error) {
      throw new SyncException('Could not resolve your workspace for sync.');
    }
    const row = Array.isArray(data) ? asRecord(data[0] ?? null) : null;
    const id = asString(row?.id);
    if (!id) throw new SyncException('Could not resolve your workspace for sync.');
    this.workspaceId = id;
    return id;
  }

  private async workspaceContext(): Promise<{
    client: SupabaseClient;
    userId: string;
    workspaceId: string;
  }> {
    const { client, userId } = await this.context();
    const workspaceId = await this.ensureWorkspace();
    return { client, userId, workspaceId };
  }

  async pushSyncedDocuments(rows: RemoteSyncedDocument[]): Promise<void> {
    if (rows.length === 0) return;
    const { client, userId, workspaceId } = await this.workspaceContext();
    const payload = rows.map((row) => ({
      workspace_id: workspaceId,
      user_id: userId,
      document_hash: row.documentHash,
      format: row.format,
      title: row.title,
      author: row.author,
      tags: row.tags,
      content: row.content,
      metadata: row.metadata,
      added_at: isoOrNow(row.addedAt),
      last_opened_at: isoOrNull(row.lastOpenedAt),
      deleted_at: isoOrNull(row.deletedAt),
    }));
    for (let start = 0; start < payload.length; start += SYNC_PAGE_SIZE) {
      const { error } = await client
        .from('synced_documents')
        .upsert(payload.slice(start, start + SYNC_PAGE_SIZE), {
          onConflict: 'workspace_id,document_hash',
        });
      if (error) throw new SyncException('Could not upload documents to knowledge sync.');
    }
  }

  async pullSyncedDocuments(): Promise<RemoteSyncedDocument[]> {
    const { client, workspaceId } = await this.workspaceContext();
    const { data, error } = await client
      .from('synced_documents')
      .select('*')
      .eq('workspace_id', workspaceId);
    if (error) throw new SyncException('Could not download documents from knowledge sync.');
    return (Array.isArray(data) ? data : [])
      .map(rowToRemoteDocument)
      .filter((row): row is RemoteSyncedDocument => row !== null);
  }

  async pushSyncedLinks(rows: RemoteSyncedLink[]): Promise<void> {
    if (rows.length === 0) return;
    const { client, userId, workspaceId } = await this.workspaceContext();
    const payload = rows.map((row) => ({
      workspace_id: workspaceId,
      user_id: userId,
      id: row.id,
      from_document_hash: row.fromDocumentHash,
      from_chapter_id: row.fromChapterId ?? null,
      from_paragraph_id: row.fromParagraphId ?? null,
      from_block_id: row.fromBlockId ?? null,
      target_document_hash: row.targetDocumentHash ?? null,
      target_title: row.targetTitle,
      target_heading: row.targetHeading ?? null,
      target_block_id: row.targetBlockId ?? null,
      anchor: row.anchor ?? null,
      label: row.label ?? null,
      kind: row.kind,
      context_snippet: row.contextSnippet ?? null,
      from_offset: row.fromOffset ?? null,
      target_chapter_id: row.targetChapterId ?? null,
      target_paragraph_id: row.targetParagraphId ?? null,
      start_offset: row.startOffset ?? null,
      end_offset: row.endOffset ?? null,
      page: row.page ?? null,
      created_at: isoOrNow(row.createdAt),
      deleted_at: isoOrNull(row.deletedAt),
    }));
    for (let start = 0; start < payload.length; start += SYNC_PAGE_SIZE) {
      const { error } = await client
        .from('synced_links')
        .upsert(payload.slice(start, start + SYNC_PAGE_SIZE), {
          onConflict: 'workspace_id,id',
        });
      if (error) throw new SyncException('Could not upload links to knowledge sync.');
    }
  }

  async pullSyncedLinks(): Promise<RemoteSyncedLink[]> {
    const { client, workspaceId } = await this.workspaceContext();
    const { data, error } = await client
      .from('synced_links')
      .select('*')
      .eq('workspace_id', workspaceId);
    if (error) throw new SyncException('Could not download links from knowledge sync.');
    return (Array.isArray(data) ? data : [])
      .map(rowToRemoteLink)
      .filter((row): row is RemoteSyncedLink => row !== null);
  }

  async pushSyncedAnnotations(rows: RemoteSyncedAnnotation[]): Promise<void> {
    if (rows.length === 0) return;
    const { client, userId, workspaceId } = await this.workspaceContext();
    const payload = rows.map((row) => ({
      workspace_id: workspaceId,
      user_id: userId,
      id: row.id,
      document_hash: row.documentHash,
      kind: row.kind,
      chapter_id: row.chapterId ?? null,
      paragraph_id: row.paragraphId ?? null,
      page_index: row.pageIndex ?? null,
      start_offset: row.startOffset ?? null,
      end_offset: row.endOffset ?? null,
      color: row.color ?? null,
      text: row.text ?? null,
      note: row.note ?? null,
      label: row.label ?? null,
      percent: row.percent ?? null,
      finished: row.finished === true,
      char_offset: row.charOffset ?? null,
      anchor: row.anchor ?? {},
      created_at: isoOrNow(row.createdAt),
      deleted_at: isoOrNull(row.deletedAt),
    }));
    for (let start = 0; start < payload.length; start += SYNC_PAGE_SIZE) {
      const { error } = await client
        .from('synced_annotations')
        .upsert(payload.slice(start, start + SYNC_PAGE_SIZE), {
          onConflict: 'workspace_id,id',
        });
      if (error) {
        throw new SyncException('Could not upload annotations to knowledge sync.');
      }
    }
  }

  async pullSyncedAnnotations(): Promise<RemoteSyncedAnnotation[]> {
    const { client, workspaceId } = await this.workspaceContext();
    const { data, error } = await client
      .from('synced_annotations')
      .select('*')
      .eq('workspace_id', workspaceId);
    if (error) {
      throw new SyncException('Could not download annotations from knowledge sync.');
    }
    return (Array.isArray(data) ? data : [])
      .map(rowToRemoteAnnotation)
      .filter((row): row is RemoteSyncedAnnotation => row !== null);
  }

  async pushSyncedCollections(rows: RemoteSyncedCollection[]): Promise<void> {
    if (rows.length === 0) return;
    const { client, userId, workspaceId } = await this.workspaceContext();
    const payload = rows.map((row) => ({
      workspace_id: workspaceId,
      user_id: userId,
      id: row.id,
      name: row.name,
      created_at: isoOrNow(row.createdAt),
      deleted_at: isoOrNull(row.deletedAt),
    }));
    for (let start = 0; start < payload.length; start += SYNC_PAGE_SIZE) {
      const { error } = await client
        .from('synced_collections')
        .upsert(payload.slice(start, start + SYNC_PAGE_SIZE), {
          onConflict: 'workspace_id,id',
        });
      if (error) {
        throw new SyncException('Could not upload collections to knowledge sync.');
      }
    }
  }

  async pullSyncedCollections(): Promise<RemoteSyncedCollection[]> {
    const { client, workspaceId } = await this.workspaceContext();
    const { data, error } = await client
      .from('synced_collections')
      .select('*')
      .eq('workspace_id', workspaceId);
    if (error) {
      throw new SyncException('Could not download collections from knowledge sync.');
    }
    return (Array.isArray(data) ? data : [])
      .map(rowToRemoteCollection)
      .filter((row): row is RemoteSyncedCollection => row !== null);
  }

  async pushSyncedCollectionDocuments(
    rows: RemoteSyncedCollectionDocument[],
  ): Promise<void> {
    if (rows.length === 0) return;
    const { client, userId, workspaceId } = await this.workspaceContext();
    const payload = rows.map((row) => ({
      workspace_id: workspaceId,
      user_id: userId,
      id: row.id,
      collection_id: row.collectionId,
      document_hash: row.documentHash,
      added_at: isoOrNow(row.addedAt),
      deleted_at: isoOrNull(row.deletedAt),
    }));
    for (let start = 0; start < payload.length; start += SYNC_PAGE_SIZE) {
      const { error } = await client
        .from('synced_collection_documents')
        .upsert(payload.slice(start, start + SYNC_PAGE_SIZE), {
          onConflict: 'workspace_id,id',
        });
      if (error) {
        throw new SyncException(
          'Could not upload collection documents to knowledge sync.',
        );
      }
    }
  }

  async pullSyncedCollectionDocuments(): Promise<
    RemoteSyncedCollectionDocument[]
  > {
    const { client, workspaceId } = await this.workspaceContext();
    const { data, error } = await client
      .from('synced_collection_documents')
      .select('*')
      .eq('workspace_id', workspaceId);
    if (error) {
      throw new SyncException(
        'Could not download collection documents from knowledge sync.',
      );
    }
    return (Array.isArray(data) ? data : [])
      .map(rowToRemoteCollectionDocument)
      .filter((row): row is RemoteSyncedCollectionDocument => row !== null);
  }

  async pushSyncedIndexMeta(meta: RemoteSyncedIndexMeta): Promise<void> {
    const { client, userId, workspaceId } = await this.workspaceContext();
    const { error } = await client.from('synced_index_meta').upsert(
      {
        workspace_id: workspaceId,
        user_id: userId,
        index_version: meta.indexVersion,
        chunker_version: meta.chunkerVersion,
        embedding_model: meta.embeddingModel,
        embedding_dim: meta.embeddingDim,
        extraction_model: meta.extractionModel,
        community_model: meta.communityModel,
        document_count: meta.documentCount,
        chunk_count: meta.chunkCount,
        entity_count: meta.entityCount,
        relation_count: meta.relationCount,
        community_count: meta.communityCount,
        status: meta.status,
        error: meta.error,
        built_at: isoOrNull(meta.builtAt),
      },
      { onConflict: 'workspace_id' },
    );
    if (error) {
      throw new SyncException('Could not upload index metadata to knowledge sync.');
    }
  }

  async pullSyncedIndexMeta(): Promise<RemoteSyncedIndexMeta | null> {
    const { client, workspaceId } = await this.workspaceContext();
    const { data, error } = await client
      .from('synced_index_meta')
      .select('*')
      .eq('workspace_id', workspaceId)
      .limit(1);
    if (error) {
      throw new SyncException('Could not download index metadata from knowledge sync.');
    }
    return Array.isArray(data) ? rowToRemoteIndexMeta(data[0] ?? null) : null;
  }
}
