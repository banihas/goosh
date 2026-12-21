import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  isTauriRuntime,
  keychainDelete,
  keychainGet,
  keychainSet,
} from '../platform';
import { getSupabaseConfig } from './config';
import { parseEntitlement, type EntitlementSummary } from './entitlement';
import {
  SyncAuthException,
  SyncException,
  type RemoteBook,
  type RemoteHighlight,
  type RemoteReadingPosition,
  type RemoteSettings,
  type SyncUser,
} from './models';

export interface SyncAuthGateway {
  configured: boolean;
  currentUser(): Promise<SyncUser | null>;
  authStateChanges(listener: (user: SyncUser | null) => void): () => void;
  sendOtp(email: string): Promise<void>;
  verifyOtp(email: string, code: string): Promise<SyncUser>;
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
  pushBooks(rows: RemoteBook[]): Promise<void>;
  pushReadingPositions(rows: RemoteReadingPosition[]): Promise<void>;
  pushHighlights(rows: RemoteHighlight[]): Promise<void>;
  pushSettings(settings: RemoteSettings): Promise<void>;
  pullBooks(): Promise<RemoteBook[]>;
  pullReadingPositions(): Promise<RemoteReadingPosition[]>;
  pullHighlights(): Promise<RemoteHighlight[]>;
  pullSettings(): Promise<RemoteSettings | null>;
  deleteRemoteBookContent(bookHash: string): Promise<void>;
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

export class SupabaseAuthGateway implements SyncAuthGateway {
  readonly configured: boolean;

  constructor() {
    this.configured = getSupabaseConfig().configured;
  }

  private requireClient(): SupabaseClient {
    const client = getSupabaseClient();
    if (!client) throw new SyncAuthException('Supabase sync is not configured.');
    return client;
  }

  async currentUser(): Promise<SyncUser | null> {
    const client = getSupabaseClient();
    if (!client) return null;
    try {
      const { data } = await client.auth.getSession();
      return toSyncUser(data.session?.user ?? null);
    } catch {
      return null;
    }
  }

  authStateChanges(listener: (user: SyncUser | null) => void): () => void {
    const client = getSupabaseClient();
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

  async signOut(): Promise<void> {
    const client = getSupabaseClient();
    if (!client) return;
    try {
      await client.auth.signOut();
    } catch {
      // Local state is always cleared; offline sign-out still succeeds.
    }
  }

  async getEntitlement(): Promise<EntitlementSummary | null> {
    const client = getSupabaseClient();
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
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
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

export class SupabaseSyncGateway implements SyncGateway {
  private readonly userIdProvider: () => Promise<string | null>;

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
    const payload = rows.map((row) => ({
      user_id: userId,
      book_hash: row.bookHash,
      title: row.title,
      author: row.author,
      page_count: row.pageCount,
      source_file_name: row.sourceFileName,
      added_at: new Date(row.addedAt).toISOString(),
      last_opened_at: isoOrNull(row.lastOpenedAt),
      deleted_at: isoOrNull(row.deletedAt),
    }));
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
      const row = asRecord(raw);
      if (!row) continue;
      const bookHash = asString(row.book_hash);
      if (!bookHash) continue;
      out.push({
        bookHash,
        title: asString(row.title),
        author: asString(row.author),
        pageCount: Math.round(asNumber(row.page_count, 0)),
        sourceFileName: asString(row.source_file_name),
        addedAt: asDateMs(row.added_at, 0) ?? 0,
        lastOpenedAt: asDateMs(row.last_opened_at, null),
        deletedAt: asDateMs(row.deleted_at, null),
        updatedAt: asDateMs(row.updated_at, null) ?? undefined,
      });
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
}
