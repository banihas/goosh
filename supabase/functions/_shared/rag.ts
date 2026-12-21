// Shared Goosh Ask (RAG) configuration, chunking, retrieval context, citation
// formatting, and OpenAI-compatible embedding/chat clients.
//
// Runs in Supabase Edge Functions (Deno) and in the Vitest mock suite (Node
// 22+): only Web APIs (fetch, crypto.subtle, TextEncoder) are used. Never
// import this module into client code: it reads provider API keys.

export const DEFAULT_MONTHLY_QUESTION_QUOTA = 500;
export const DEFAULT_EMBEDDING_DIM = 1536;
export const NO_ANSWER_MESSAGE =
  "I couldn't find that in your indexed books. Try a different wording, or index more books for Ask.";

export interface RagConfig {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  supabaseAnonKey: string;
  aiBaseUrl: string;
  aiApiKey: string;
  embeddingModel: string;
  chatModel: string;
  embeddingDim: number;
  monthlyQuestionQuota: number;
  allowSelfHosted: boolean;
  maxIngestChunks: number;
  maxChunkChars: number;
  maxBodyBytes: number;
  maxQueryChars: number;
  maxQuestionChars: number;
  embeddingBatchSize: number;
  retrievalLimit: number;
  maxContextTokens: number;
  ingestRateLimit: number;
  ingestRateWindowSeconds: number;
  queryRateLimit: number;
  queryRateWindowSeconds: number;
  askRateLimit: number;
  askRateWindowSeconds: number;
  providerTimeoutMs: number;
}

function envString(env: Record<string, string | undefined>, keys: string[]): string {
  for (const key of keys) {
    const value = (env[key] ?? '').trim();
    if (value) return value;
  }
  return '';
}

function envBool(env: Record<string, string | undefined>, key: string): boolean {
  const value = envString(env, [key]).toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

function envPositiveInt(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const raw = Number(envString(env, [key]));
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(Math.floor(raw), max);
}

export function parseRagConfig(
  env: Record<string, string | undefined>,
): RagConfig {
  return {
    supabaseUrl: envString(env, ['SUPABASE_URL']).replace(/\/+$/, ''),
    supabaseServiceRoleKey: envString(env, ['SUPABASE_SERVICE_ROLE_KEY']),
    supabaseAnonKey: envString(env, ['SUPABASE_ANON_KEY']),
    aiBaseUrl: (
      envString(env, ['GOOSH_AI_BASE_URL', 'OPENAI_BASE_URL']) ||
      'https://api.openai.com/v1'
    ).replace(/\/+$/, ''),
    aiApiKey: envString(env, ['GOOSH_AI_API_KEY', 'OPENAI_API_KEY']),
    embeddingModel:
      envString(env, ['GOOSH_EMBEDDING_MODEL']) || 'text-embedding-3-small',
    chatModel: envString(env, ['GOOSH_CHAT_MODEL']) || 'gpt-4o-mini',
    embeddingDim: envPositiveInt(env, 'GOOSH_EMBEDDING_DIM', DEFAULT_EMBEDDING_DIM, 4096),
    monthlyQuestionQuota: envPositiveInt(
      env,
      'GOOSH_ASK_MONTHLY_QUOTA',
      DEFAULT_MONTHLY_QUESTION_QUOTA,
    ),
    allowSelfHosted: envBool(env, 'GOOSH_RAG_ALLOW_SELF_HOSTED'),
    maxIngestChunks: envPositiveInt(env, 'GOOSH_RAG_MAX_CHUNKS', 500, 5000),
    maxChunkChars: envPositiveInt(env, 'GOOSH_RAG_MAX_CHUNK_CHARS', 4000, 8000),
    maxBodyBytes: envPositiveInt(env, 'GOOSH_RAG_MAX_BODY_BYTES', 1_000_000, 8_000_000),
    maxQueryChars: envPositiveInt(env, 'GOOSH_RAG_MAX_QUERY_CHARS', 500, 4000),
    maxQuestionChars: envPositiveInt(env, 'GOOSH_RAG_MAX_QUESTION_CHARS', 2000, 8000),
    embeddingBatchSize: envPositiveInt(env, 'GOOSH_RAG_EMBED_BATCH', 64, 256),
    retrievalLimit: envPositiveInt(env, 'GOOSH_RAG_RETRIEVAL_LIMIT', 12, 50),
    maxContextTokens: envPositiveInt(env, 'GOOSH_RAG_MAX_CONTEXT_TOKENS', 2500, 12000),
    ingestRateLimit: envPositiveInt(env, 'GOOSH_RAG_INGEST_RATE_LIMIT', 20, 10000),
    ingestRateWindowSeconds: envPositiveInt(
      env,
      'GOOSH_RAG_INGEST_RATE_WINDOW_SECONDS',
      60,
      86400,
    ),
    queryRateLimit: envPositiveInt(env, 'GOOSH_RAG_QUERY_RATE_LIMIT', 60, 10000),
    queryRateWindowSeconds: envPositiveInt(
      env,
      'GOOSH_RAG_QUERY_RATE_WINDOW_SECONDS',
      60,
      86400,
    ),
    askRateLimit: envPositiveInt(env, 'GOOSH_RAG_ASK_RATE_LIMIT', 20, 10000),
    askRateWindowSeconds: envPositiveInt(
      env,
      'GOOSH_RAG_ASK_RATE_WINDOW_SECONDS',
      60,
      86400,
    ),
    providerTimeoutMs: envPositiveInt(env, 'GOOSH_AI_TIMEOUT_MS', 30_000, 120_000),
  };
}

export function embeddingConfigured(config: RagConfig): boolean {
  return Boolean(
    config.aiApiKey && config.aiBaseUrl && config.embeddingModel && config.embeddingDim > 0,
  );
}

export function chatConfigured(config: RagConfig): boolean {
  return Boolean(config.aiApiKey && config.aiBaseUrl && config.chatModel);
}

export function periodStartUtc(nowMs: number): string {
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}-01`;
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `fnv-${hash.toString(16).padStart(8, '0')}`;
}

// ---------------------------------------------------------------------------
// Chunking (used when rag-ingest receives raw text instead of client chunks)
// ---------------------------------------------------------------------------

export function splitTextChunks(
  text: string,
  maxChars = 1200,
  minChars = 200,
): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];
  const limit = Math.max(200, maxChars);
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((part) => part.replace(/[ \t]+\n/g, '\n').trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    const trimmed = current.trim();
    if (trimmed) chunks.push(trimmed);
    current = '';
  };

  const pushLongParagraph = (paragraph: string) => {
    let remaining = paragraph.trim();
    while (remaining.length > limit) {
      let cut = remaining.lastIndexOf('\n', limit);
      if (cut < limit * 0.5) cut = remaining.lastIndexOf(' ', limit);
      if (cut < limit * 0.5) cut = -1;
      if (cut < 0) {
        const sentence = remaining.slice(0, limit).search(/[.!?]\s[^.!?]*$/);
        cut = sentence > 0 ? sentence + 1 : limit;
      }
      const piece = remaining.slice(0, cut).trim();
      if (piece) chunks.push(piece);
      remaining = remaining.slice(cut).trim();
    }
    if (remaining) {
      if (current && current.length + remaining.length + 1 > limit) flush();
      current = current ? `${current}\n${remaining}` : remaining;
    }
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > limit) {
      flush();
      pushLongParagraph(paragraph);
      continue;
    }
    if (current && current.length + paragraph.length + 2 > limit) {
      flush();
    }
    if (!current && paragraph.length < minChars) {
      current = paragraph;
      continue;
    }
    current = current ? `${current}\n\n${paragraph}` : paragraph;
  }
  flush();
  return chunks;
}

// ---------------------------------------------------------------------------
// Retrieval context, grounded prompt, and citations
// ---------------------------------------------------------------------------

export interface RetrievedChunk {
  chunkId?: string;
  bookId: string;
  bookHash?: string;
  title: string;
  chapterId?: string | null;
  chapterTitle?: string | null;
  paragraphId?: string | null;
  pageStart?: number | null;
  pageEnd?: number | null;
  section?: string | null;
  content: string;
  score?: number;
}

export interface ContextChunk extends RetrievedChunk {
  number: number;
}

export interface RagCitation {
  number: number;
  label: string;
  bookId: string;
  bookHash: string;
  title: string;
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  page: number | null;
  section: string | null;
  anchor: {
    bookId: string;
    chapterId: string | null;
    paragraphId: string | null;
    page: number | null;
  };
  url: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export const ASK_SYSTEM_PROMPT = [
  'You are Goosh Ask, a reading assistant that answers questions only from the numbered excerpts of the reader\'s own indexed books.',
  'Rules:',
  '1. Use ONLY the numbered excerpts below. Never use outside knowledge or general chat.',
  '2. If the excerpts do not contain enough information to answer, say you could not find it in the indexed books and do not add citations.',
  '3. Cite every factual statement with inline excerpt markers such as [1] or [1][3].',
  '4. Do not invent citation numbers, page numbers, titles, or quotes.',
  '5. Keep the answer concise and faithful to the excerpts.',
].join('\n');

export function buildContextChunks(
  chunks: RetrievedChunk[],
  maxTokens: number,
): ContextChunk[] {
  const budget = Math.max(1, maxTokens);
  const selected: ContextChunk[] = [];
  let used = 0;
  for (const chunk of chunks) {
    if (!chunk.content.trim()) continue;
    const cost = estimateTokens(chunk.content) + 24;
    if (selected.length > 0 && used + cost > budget) break;
    selected.push({ ...chunk, number: selected.length + 1 });
    used += cost;
  }
  return selected;
}

export function formatContextExcerpt(chunk: ContextChunk): string {
  const section = chunk.section || chunk.chapterTitle || 'Section';
  const page =
    typeof chunk.pageStart === 'number' && chunk.pageStart > 0
      ? `, page ${chunk.pageStart}`
      : '';
  return `[${chunk.number}] "${chunk.title}" — ${section}${page}\n${chunk.content.trim()}`;
}

export function buildAskMessages(
  question: string,
  context: ContextChunk[],
): ChatMessage[] {
  const excerpts = context.map(formatContextExcerpt).join('\n\n');
  return [
    {
      role: 'system',
      content: `${ASK_SYSTEM_PROMPT}\n\nNumbered excerpts from the reader's indexed books:\n\n${excerpts}`,
    },
    { role: 'user', content: question.trim() },
  ];
}

export function parseCitationNumbers(answer: string, maxNumber: number): number[] {
  const seen = new Set<number>();
  const ordered: number[] = [];
  const pattern = /\[(\d{1,3})\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(answer)) !== null) {
    const value = Number(match[1]);
    if (!Number.isInteger(value) || value < 1 || value > maxNumber) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    ordered.push(value);
  }
  return ordered;
}

export function readerDeepLink(anchor: {
  bookId: string;
  chapterId?: string | null;
  paragraphId?: string | null;
}): string {
  const params = new URLSearchParams();
  if (anchor.chapterId) params.set('chapter', anchor.chapterId);
  if (anchor.paragraphId) params.set('paragraph', anchor.paragraphId);
  const query = params.toString();
  return `/reader/${encodeURIComponent(anchor.bookId)}${query ? `?${query}` : ''}`;
}

export function formatCitationLabel(input: {
  title: string;
  section?: string | null;
  chapterTitle?: string | null;
  page?: number | null;
}): string {
  const title = input.title.trim() || 'Untitled';
  const section = (input.section || input.chapterTitle || '').trim();
  const page =
    typeof input.page === 'number' && input.page > 0 ? `, p. ${input.page}` : '';
  return section ? `"${title}" — ${section}${page}` : `"${title}"${page}`;
}

export function buildCitation(number: number, chunk: ContextChunk): RagCitation {
  const page =
    typeof chunk.pageStart === 'number' && chunk.pageStart > 0
      ? chunk.pageStart
      : null;
  const section = chunk.section || chunk.chapterTitle || null;
  const anchor = {
    bookId: chunk.bookId,
    chapterId: chunk.chapterId ?? null,
    paragraphId: chunk.paragraphId ?? null,
    page,
  };
  return {
    number,
    label: formatCitationLabel({
      title: chunk.title,
      section,
      chapterTitle: chunk.chapterTitle,
      page,
    }),
    bookId: chunk.bookId,
    bookHash: chunk.bookHash ?? '',
    title: chunk.title,
    chapterId: anchor.chapterId,
    chapterTitle: chunk.chapterTitle ?? null,
    paragraphId: anchor.paragraphId,
    page,
    section,
    anchor,
    url: readerDeepLink(anchor),
  };
}

export function buildSnippet(
  content: string,
  query: string,
  maxLength = 320,
): string {
  const collapsed = content.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) return collapsed;
  const needle = query.trim().toLowerCase();
  const index = needle ? collapsed.toLowerCase().indexOf(needle) : -1;
  if (index < 0) return `${collapsed.slice(0, maxLength).trimEnd()}…`;
  const start = Math.max(0, index - Math.floor(maxLength * 0.35));
  const end = Math.min(collapsed.length, start + maxLength);
  return `${start > 0 ? '…' : ''}${collapsed.slice(start, end).trim()}${end < collapsed.length ? '…' : ''}`;
}

// ---------------------------------------------------------------------------
// OpenAI-compatible provider clients (embeddings + chat)
// ---------------------------------------------------------------------------

export class RagProviderError extends Error {
  readonly code: 'provider_not_configured' | 'provider_error' | 'provider_timeout';
  readonly status: number;

  constructor(
    code: 'provider_not_configured' | 'provider_error' | 'provider_timeout',
    status: number,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'RagProviderError';
    this.code = code;
    this.status = status;
  }
}

function providerSignal(timeoutMs: number): AbortSignal | undefined {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(timeoutMs);
    }
  } catch {
    // Fall through to no signal.
  }
  return undefined;
}

async function providerJson(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    const name =
      error && typeof error === 'object' && 'name' in error
        ? String(error.name ?? '')
        : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new RagProviderError('provider_timeout', 504);
    }
    throw new RagProviderError('provider_error', 502);
  }
  if (!response.ok) {
    throw new RagProviderError('provider_error', 502);
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new RagProviderError('provider_error', 502);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RagProviderError('provider_error', 502);
  }
  return parsed as Record<string, unknown>;
}

export async function createEmbeddings(
  config: RagConfig,
  inputs: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<number[][]> {
  if (inputs.length === 0) return [];
  if (!embeddingConfigured(config)) {
    throw new RagProviderError('provider_not_configured', 503);
  }
  const payload = await providerJson(
    `${config.aiBaseUrl}/embeddings`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.aiApiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ model: config.embeddingModel, input: inputs }),
      signal: providerSignal(config.providerTimeoutMs),
    },
    fetchImpl,
  );
  const data = payload.data;
  if (!Array.isArray(data) || data.length !== inputs.length) {
    throw new RagProviderError('provider_error', 502);
  }
  const indexed = data.map((entry, fallbackIndex) => {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const index =
      typeof record.index === 'number' && Number.isInteger(record.index)
        ? record.index
        : fallbackIndex;
    return { index, embedding: record.embedding };
  });
  indexed.sort((a, b) => a.index - b.index);
  return indexed.map(({ embedding }) => {
    if (!Array.isArray(embedding) || embedding.length !== config.embeddingDim) {
      throw new RagProviderError('provider_error', 502);
    }
    for (const value of embedding) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new RagProviderError('provider_error', 502);
      }
    }
    return embedding as number[];
  });
}

export async function createChatCompletion(
  config: RagConfig,
  messages: ChatMessage[],
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (!chatConfigured(config)) {
    throw new RagProviderError('provider_not_configured', 503);
  }
  const payload = await providerJson(
    `${config.aiBaseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.aiApiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        model: config.chatModel,
        messages,
        temperature: 0.1,
        max_tokens: 900,
      }),
      signal: providerSignal(config.providerTimeoutMs),
    },
    fetchImpl,
  );
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new RagProviderError('provider_error', 502);
  }
  const first = choices[0] as Record<string, unknown> | null;
  const message =
    first && first.message && typeof first.message === 'object'
      ? (first.message as Record<string, unknown>)
      : null;
  const content = message && typeof message.content === 'string' ? message.content.trim() : '';
  if (!content) throw new RagProviderError('provider_error', 502);
  return content;
}
