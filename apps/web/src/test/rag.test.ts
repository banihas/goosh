import { describe, expect, it } from 'vitest';
import {
  NO_ANSWER_MESSAGE,
  buildAskMessages,
  buildCitation,
  buildContextChunks,
  createChatCompletion,
  createEmbeddings,
  formatCitationLabel,
  parseCitationNumbers,
  parseRagConfig,
  periodStartUtc,
  splitTextChunks,
  type RagConfig,
} from '../../../../supabase/functions/_shared/rag.ts';
import {
  handleRagAsk,
  handleRagIngest,
  handleRagQuery,
} from '../../../../supabase/functions/_shared/rag_handlers.ts';
import {
  SupabaseRagGateway,
  RagException,
  ragErrorMessage,
} from '../lib/rag/gateway';
import {
  askAvailable,
  askNavigationVisible,
  splitAnswerCitations,
} from '../lib/rag/citations';
import { buildBookChunks } from '../lib/rag/chunk';
import type { Paragraph, StoredChapter } from '../types';
import type { EntitlementSummary } from '../lib/sync/entitlement';

const ALICE = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';
const CAROL = '33333333-3333-3333-3333-333333333333';
const NOW_MS = Date.parse('2026-12-21T12:00:00.000Z');

const RAG_ENV: Record<string, string> = {
  SUPABASE_URL: 'https://project.supabase.test',
  SUPABASE_ANON_KEY: 'anon-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  GOOSH_AI_BASE_URL: 'https://ai.example.test/v1',
  GOOSH_AI_API_KEY: 'provider-test-key',
  GOOSH_EMBEDDING_MODEL: 'mock-embed',
  GOOSH_CHAT_MODEL: 'mock-chat',
  GOOSH_EMBEDDING_DIM: '4',
  GOOSH_ASK_MONTHLY_QUOTA: '2',
  GOOSH_RAG_ALLOW_SELF_HOSTED: 'false',
};

const config: RagConfig = parseRagConfig(RAG_ENV);

interface MockCall {
  url: string;
  path: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

interface MockState {
  hostedMode: boolean;
  entitlements: Record<string, { tier: string; status: string; grace_until?: string | null }>;
  existingDocument: Record<string, unknown> | null;
  chunkHashes: string[];
  searchRows: Array<Record<string, unknown>>;
  usageRow: Record<string, unknown> | null;
  rateAllowed: boolean;
  consumeResult: Record<string, unknown>;
  embeddingError: boolean;
  chatError: boolean;
  chatAnswer: string;
  wrongEmbeddingDim: boolean;
  savedChunks: Array<Record<string, unknown>>;
  savedDocuments: Array<Record<string, unknown>>;
  chunkDeletes: string[];
  documentDeletes: string[];
  embeddingCalls: number;
  chatCalls: number;
  lastChatBody: Record<string, unknown> | null;
  rateCalls: number;
  searchArgs: Array<Record<string, unknown>>;
  consumeArgs: Array<Record<string, unknown>>;
  noteIngestionCalls: number;
}

function createMockState(overrides: Partial<MockState> = {}): MockState {
  return {
    hostedMode: true,
    entitlements: {
      [ALICE]: { tier: 'ask', status: 'active' },
      [BOB]: { tier: 'ask', status: 'active' },
      [CAROL]: { tier: 'sync', status: 'active' },
    },
    existingDocument: null,
    chunkHashes: [],
    searchRows: [],
    usageRow: { questions_count: 0, ingestions_count: 0 },
    rateAllowed: true,
    consumeResult: {
      allowed: true,
      used: 1,
      limit: 2,
      remaining: 1,
      period_start: '2026-12-01',
    },
    embeddingError: false,
    chatError: false,
    chatAnswer: 'Grounded answer [1].',
    wrongEmbeddingDim: false,
    savedChunks: [],
    savedDocuments: [],
    chunkDeletes: [],
    documentDeletes: [],
    embeddingCalls: 0,
    chatCalls: 0,
    lastChatBody: null,
    rateCalls: 0,
    searchArgs: [],
    consumeArgs: [],
    noteIngestionCalls: 0,
    ...overrides,
  };
}

const TOKENS: Record<string, { id: string; email: string }> = {
  'token-alice': { id: ALICE, email: 'alice@example.com' },
  'token-bob': { id: BOB, email: 'bob@example.com' },
  'token-carol': { id: CAROL, email: 'carol@example.com' },
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createRagMock(state: MockState) {
  const calls: MockCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(url);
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
    calls.push({ url, path: parsed.pathname, method, headers, body });

    if (parsed.pathname === '/auth/v1/user') {
      const token = (headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      const user = TOKENS[token];
      if (!user) return jsonResponse(401, { error: 'invalid_token' });
      return jsonResponse(200, user);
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

    if (parsed.pathname === '/rest/v1/rpc/rag_check_rate') {
      state.rateCalls += 1;
      return jsonResponse(200, state.rateAllowed);
    }

    if (parsed.pathname === '/rest/v1/rpc/rag_search_chunks') {
      state.searchArgs.push((body ?? {}) as Record<string, unknown>);
      return jsonResponse(200, state.searchRows);
    }

    if (parsed.pathname === '/rest/v1/rpc/rag_consume_question') {
      state.consumeArgs.push((body ?? {}) as Record<string, unknown>);
      return jsonResponse(200, state.consumeResult);
    }

    if (parsed.pathname === '/rest/v1/rpc/rag_note_ingestion') {
      state.noteIngestionCalls += 1;
      return jsonResponse(200, 1);
    }

    if (parsed.pathname === '/rest/v1/rag_documents') {
      if (method === 'GET') {
        const doc = state.existingDocument;
        if (!doc) return jsonResponse(200, []);
        const filter = parsed.searchParams.get('book_id') ?? '';
        const userFilter = parsed.searchParams.get('user_id') ?? '';
        if (
          (filter !== `eq.${String(doc.book_id)}`) ||
          (userFilter !== `eq.${String(doc.user_id)}`)
        ) {
          return jsonResponse(200, []);
        }
        return jsonResponse(200, [doc]);
      }
      if (method === 'POST') {
        const rows = Array.isArray(body) ? body : [body];
        for (const row of rows) {
          if (row && typeof row === 'object') {
            state.savedDocuments.push(row as Record<string, unknown>);
          }
        }
        if (rows[0] && typeof rows[0] === 'object') {
          state.existingDocument = rows[0] as Record<string, unknown>;
        }
        return jsonResponse(201, []);
      }
      if (method === 'DELETE') {
        state.documentDeletes.push(url);
        return new Response(null, { status: 204 });
      }
    }

    if (parsed.pathname === '/rest/v1/rag_chunks') {
      if (method === 'GET') {
        return jsonResponse(
          200,
          state.chunkHashes.map((hash) => ({ content_hash: hash })),
        );
      }
      if (method === 'POST') {
        const rows = Array.isArray(body) ? body : [body];
        for (const row of rows) {
          if (row && typeof row === 'object') {
            state.savedChunks.push(row as Record<string, unknown>);
          }
        }
        return jsonResponse(201, []);
      }
      if (method === 'DELETE') {
        state.chunkDeletes.push(url);
        return new Response(null, { status: 204 });
      }
    }

    if (parsed.pathname === '/rest/v1/rag_usage') {
      return jsonResponse(200, state.usageRow ? [state.usageRow] : []);
    }

    if (parsed.pathname === '/v1/embeddings') {
      state.embeddingCalls += 1;
      if (state.embeddingError) return jsonResponse(500, { error: 'boom' });
      const payload = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
      const inputs = Array.isArray(payload.input) ? payload.input : [];
      const dim = state.wrongEmbeddingDim ? 3 : 4;
      return jsonResponse(200, {
        data: inputs.map((_text, index) => ({
          index,
          embedding: index === 0 ? [1, 0, 0, 0].slice(0, dim) : [0, 1, 0, 0].slice(0, dim),
        })),
      });
    }

    if (parsed.pathname === '/v1/chat/completions') {
      state.chatCalls += 1;
      state.lastChatBody =
        body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
      if (state.chatError) return jsonResponse(500, { error: 'boom' });
      return jsonResponse(200, {
        choices: [{ message: { role: 'assistant', content: state.chatAnswer } }],
      });
    }

    return jsonResponse(404, { error: 'unmatched_mock_route', path: parsed.pathname });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function ingestBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    action: 'index',
    consent: true,
    bookId: 'alice-book',
    bookHash: 'book-hash-a',
    title: 'Alice Book',
    contentHash: 'overall-hash',
    totalChunks: 2,
    chunks: [
      {
        chunkIndex: 0,
        content: 'Alice mentions the quiet margin and morning light.',
        contentHash: 'chunk-a-1',
        tokenCount: 9,
        pageStart: 12,
        pageEnd: 12,
        chapterId: 'c1',
        chapterTitle: 'Light on Paper',
        paragraphId: 'p1',
        section: 'Light on Paper',
      },
      {
        chunkIndex: 1,
        content: 'A separate passage about geometry and shelves.',
        contentHash: 'chunk-a-2',
        tokenCount: 8,
        pageStart: 40,
        pageEnd: 40,
        chapterId: 'c2',
        chapterTitle: 'Shelves',
        paragraphId: 'p9',
        section: 'Shelves',
      },
    ],
    ...overrides,
  });
}

function searchRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chunk_id: 'chunk-uuid-1',
    book_id: 'alice-book',
    book_hash: 'book-hash-a',
    book_title: 'Alice Book',
    chapter_id: 'c1',
    chapter_title: 'Light on Paper',
    paragraph_id: 'p1',
    page_start: 12,
    page_end: 12,
    section: 'Light on Paper',
    content: 'Alice mentions the quiet margin and morning light in chapter one.',
    content_hash: 'chunk-a-1',
    token_count: 9,
    anchor: { page: 12, chapterId: 'c1', paragraphId: 'p1' },
    vector_score: 0.91,
    keyword_score: 0.6,
    score: 0.9,
    ...overrides,
  };
}

const ALICE_AUTH = 'Bearer token-alice';
const CAROL_AUTH = 'Bearer token-carol';

describe('RAG configuration, chunking, and prompt helpers', () => {
  it('parses provider, quota, and limit configuration with fallbacks', () => {
    expect(config.monthlyQuestionQuota).toBe(2);
    expect(config.embeddingDim).toBe(4);
    expect(config.embeddingModel).toBe('mock-embed');
    expect(config.chatModel).toBe('mock-chat');
    expect(config.allowSelfHosted).toBe(false);
    const defaults = parseRagConfig({});
    expect(defaults.monthlyQuestionQuota).toBe(500);
    expect(defaults.embeddingDim).toBe(1536);
    expect(defaults.aiBaseUrl).toBe('https://api.openai.com/v1');
    const fallback = parseRagConfig({
      OPENAI_BASE_URL: 'https://compat.example/v1/',
      OPENAI_API_KEY: 'compat-key',
      GOOSH_ASK_MONTHLY_QUOTA: '42',
      GOOSH_RAG_ALLOW_SELF_HOSTED: 'true',
    });
    expect(fallback.aiBaseUrl).toBe('https://compat.example/v1');
    expect(fallback.aiApiKey).toBe('compat-key');
    expect(fallback.monthlyQuestionQuota).toBe(42);
    expect(fallback.allowSelfHosted).toBe(true);
    expect(periodStartUtc(NOW_MS)).toBe('2026-12-01');
  });

  it('splits long text deterministically within the chunk size', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ${'word '.repeat(12).trim()}.`).join(
      '\n\n',
    );
    const chunks = splitTextChunks(text, 300);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(300);
      expect(chunk.length).toBeGreaterThan(0);
    }
    expect(splitTextChunks(text, 300)).toEqual(chunks);
    expect(splitTextChunks('   ', 300)).toEqual([]);
    expect(splitTextChunks('One short paragraph.', 300)).toEqual(['One short paragraph.']);
  });

  it('builds book chunks with page/section anchors and stable hashes', async () => {
    const paragraph = (overrides: Partial<Paragraph>): Paragraph => ({
      id: 'p1',
      documentId: 'book-1',
      chapterId: 'c1',
      orderIndex: 0,
      kind: 'body',
      text: 'Some paragraph text.',
      sourcePage: 1,
      ...overrides,
    });
    const chapters: StoredChapter[] = [
      {
        id: 'c1',
        documentId: 'book-1',
        title: 'Chapter One',
        orderIndex: 0,
        startPage: 3,
        paragraphs: [
          paragraph({ id: 'p0', kind: 'pagePlaceholder', text: '', sourcePage: 3 }),
          paragraph({ id: 'p1', text: 'First paragraph about light.', sourcePage: 3, orderIndex: 1 }),
          paragraph({ id: 'p2', text: 'Second paragraph about margins.', sourcePage: 4, orderIndex: 2 }),
        ],
      },
      {
        id: 'c2',
        documentId: 'book-1',
        title: 'Long Chapter',
        orderIndex: 1,
        startPage: 10,
        paragraphs: [
          paragraph({
            id: 'p3',
            chapterId: 'c2',
            text: Array.from({ length: 80 }, (_, i) => `sentence${i}`).join(' '),
            sourcePage: 10,
          }),
        ],
      },
    ];
    const book = { id: 'book-1', title: 'Test Book', contentHash: 'hash-1' };
    const plan = await buildBookChunks(book, chapters, { maxChars: 300 });
    expect(plan.chunks.length).toBeGreaterThan(1);
    expect(plan.chunks[0]).toMatchObject({
      chunkIndex: 0,
      chapterId: 'c1',
      chapterTitle: 'Chapter One',
      paragraphId: 'p1',
      section: 'Chapter One',
      pageStart: 3,
    });
    expect(plan.chunks[0].content).toContain('First paragraph about light.');
    const secondChapterChunk = plan.chunks.find((chunk) => chunk.chapterId === 'c2');
    expect(secondChapterChunk).toBeTruthy();
    expect(secondChapterChunk?.pageStart).toBe(10);
    expect(secondChapterChunk?.paragraphId).toBe('p3');
    for (const chunk of plan.chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(300);
      expect(chunk.contentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(chunk.tokenCount).toBeGreaterThan(0);
    }
    const again = await buildBookChunks(book, chapters, { maxChars: 300 });
    expect(again).toEqual(plan);
    const empty = await buildBookChunks(book, [], {});
    expect(empty).toEqual({ contentHash: '', chunks: [] });
  });

  it('renders grounded prompts and citations and parses citation markers', () => {
    const chunks = buildContextChunks(
      [
        {
          bookId: 'alice-book',
          bookHash: 'book-hash-a',
          title: 'Alice Book',
          chapterId: 'c1',
          chapterTitle: 'Light on Paper',
          paragraphId: 'p1',
          pageStart: 12,
          pageEnd: 12,
          section: 'Light on Paper',
          content: 'Alice mentions the quiet margin and morning light.',
        },
        {
          bookId: 'alice-book',
          title: 'Alice Book',
          content: 'Second excerpt.',
          pageStart: 20,
          chapterId: 'c2',
          paragraphId: 'p2',
        },
      ],
      2000,
    );
    expect(chunks.map((chunk) => chunk.number)).toEqual([1, 2]);
    const messages = buildAskMessages('What does Alice mention?', chunks);
    const system = messages[0].content;
    expect(system).toContain('Use ONLY the numbered excerpts');
    expect(system).toContain('[1] "Alice Book" — Light on Paper, page 12');
    expect(system).toContain('Second excerpt.');
    expect(messages[1]).toEqual({ role: 'user', content: 'What does Alice mention?' });

    const tinyBudget = buildContextChunks(
      [
        { bookId: 'a', title: 'A', content: 'short one' },
        { bookId: 'b', title: 'B', content: 'x'.repeat(4000) },
      ],
      50,
    );
    expect(tinyBudget.length).toBe(1);

    expect(parseCitationNumbers('Claim [1], more [2][1], junk [9] [0] [x].', 2)).toEqual([1, 2]);
    expect(parseCitationNumbers('No sources here.', 3)).toEqual([]);
    const citation = buildCitation(1, chunks[0]);
    expect(citation).toMatchObject({
      number: 1,
      bookId: 'alice-book',
      title: 'Alice Book',
      page: 12,
      section: 'Light on Paper',
      anchor: { bookId: 'alice-book', chapterId: 'c1', paragraphId: 'p1', page: 12 },
      url: '/reader/alice-book?chapter=c1&paragraph=p1',
    });
    expect(formatCitationLabel({ title: 'Alice Book', section: 'Light on Paper', page: 12 })).toBe(
      '"Alice Book" — Light on Paper, p. 12',
    );
  });

  it('formats OpenAI-compatible embedding and chat calls and provider errors', async () => {
    const state = createMockState();
    const mock = createRagMock(state);
    const vectors = await createEmbeddings(config, ['one', 'two'], mock.fetchImpl);
    expect(vectors).toEqual([
      [1, 0, 0, 0],
      [0, 1, 0, 0],
    ]);
    expect(mock.calls[0].headers.authorization).toBe('Bearer provider-test-key');
    expect(mock.calls[0].body).toMatchObject({ model: 'mock-embed', input: ['one', 'two'] });

    const answer = await createChatCompletion(
      config,
      [{ role: 'user', content: 'hi' }],
      mock.fetchImpl,
    );
    expect(answer).toBe('Grounded answer [1].');
    expect(state.lastChatBody).toMatchObject({ model: 'mock-chat' });

    state.wrongEmbeddingDim = true;
    await expect(createEmbeddings(config, ['one'], mock.fetchImpl)).rejects.toMatchObject({
      code: 'provider_error',
      status: 502,
    });
    state.embeddingError = true;
    await expect(createEmbeddings(config, ['one'], mock.fetchImpl)).rejects.toMatchObject({
      code: 'provider_error',
      status: 502,
    });
    await expect(
      createEmbeddings(parseRagConfig({ ...RAG_ENV, GOOSH_AI_API_KEY: '' }), ['one'], mock.fetchImpl),
    ).rejects.toMatchObject({ code: 'provider_not_configured', status: 503 });
  });
});

describe('Goosh Ask availability and citation rendering', () => {
  const entitlement = (overrides: Partial<EntitlementSummary> = {}): EntitlementSummary => ({
    hosted: true,
    tier: 'ask',
    status: 'active',
    syncEnabled: true,
    askEnabled: true,
    currentPeriodEnd: null,
    graceUntil: null,
    canceledAt: null,
    hasBillingAccount: true,
    hasSubscription: true,
    updatedAt: null,
    ...overrides,
  });

  it('requires ask entitlement on hosted and explicit auth plus flag on self-host', () => {
    const base = {
      configured: true,
      hostedCloud: true,
      askSelfHosted: false,
      signedIn: true,
      entitlement: entitlement(),
    };
    expect(askAvailable(base)).toBe(true);
    expect(
      askAvailable({ ...base, entitlement: entitlement({ tier: 'sync', askEnabled: false }) }),
    ).toBe(false);
    expect(askAvailable({ ...base, signedIn: false })).toBe(false);
    expect(askAvailable({ ...base, configured: false })).toBe(false);
    expect(
      askAvailable({
        ...base,
        hostedCloud: false,
        askSelfHosted: true,
        entitlement: null,
      }),
    ).toBe(true);
    expect(
      askAvailable({
        ...base,
        hostedCloud: false,
        askSelfHosted: false,
        entitlement: null,
      }),
    ).toBe(false);
    expect(askNavigationVisible({ configured: false, hostedCloud: true, askSelfHosted: true })).toBe(
      false,
    );
    expect(askNavigationVisible({ configured: true, hostedCloud: false, askSelfHosted: true })).toBe(
      true,
    );
    expect(askNavigationVisible({ configured: true, hostedCloud: false, askSelfHosted: false })).toBe(
      false,
    );
  });

  it('splits answers into clickable citation segments and keeps unknown markers as text', () => {
    const citation = {
      number: 1,
      label: '"Book" — Ch, p. 2',
      bookId: 'b1',
      bookHash: 'h1',
      title: 'Book',
      chapterId: 'c1',
      chapterTitle: 'Ch',
      paragraphId: 'p1',
      page: 2,
      section: 'Ch',
      anchor: { bookId: 'b1', chapterId: 'c1', paragraphId: 'p1', page: 2 },
      url: '/reader/b1?chapter=c1&paragraph=p1',
    };
    const segments = splitAnswerCitations('Answer [1] plus [2] text.', [citation]);
    expect(segments).toEqual([
      { type: 'text', text: 'Answer ' },
      { type: 'citation', text: '[1]', citation },
      { type: 'text', text: ' plus [2] text.' },
    ]);
  });
});

describe('rag-ingest handler', () => {
  it('indexes client chunks with batched mock embeddings and metadata', async () => {
    const state = createMockState();
    const { fetchImpl } = createRagMock(state);
    const result = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody({ userId: BOB, reset: true }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      status: 'indexed',
      bookId: 'alice-book',
      chunkCount: 2,
      embeddedChunks: 2,
      skipped: false,
    });
    expect(state.embeddingCalls).toBe(1);
    expect(state.savedChunks).toHaveLength(2);
    expect(state.savedChunks[0]).toMatchObject({
      user_id: ALICE,
      book_id: 'alice-book',
      content_hash: 'chunk-a-1',
      page_start: 12,
      chapter_id: 'c1',
      section: 'Light on Paper',
      embedding: '[1,0,0,0]',
    });
    expect(state.savedDocuments).toHaveLength(2);
    expect(state.savedDocuments[0]).toMatchObject({
      user_id: ALICE,
      book_id: 'alice-book',
      status: 'indexing',
      enabled: true,
    });
    expect(state.savedDocuments[1]).toMatchObject({
      user_id: ALICE,
      book_id: 'alice-book',
      book_hash: 'book-hash-a',
      title: 'Alice Book',
      content_hash: 'overall-hash',
      chunk_count: 2,
      enabled: true,
      status: 'indexed',
    });
    expect(state.chunkDeletes).toHaveLength(1);
    expect(state.noteIngestionCalls).toBe(1);
  });

  it('batches embeddings when a request has more chunks than the batch size', async () => {
    const state = createMockState();
    const { fetchImpl } = createRagMock(state);
    const result = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody({ reset: true }),
      config: parseRagConfig({ ...RAG_ENV, GOOSH_RAG_EMBED_BATCH: '1' }),
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(state.embeddingCalls).toBe(2);
    expect(state.savedChunks).toHaveLength(2);
    // Each single-item batch is embedded independently by the mock provider.
    expect(state.savedChunks[0].embedding).toBe('[1,0,0,0]');
    expect(state.savedChunks[1].embedding).toBe('[1,0,0,0]');
  });

  it('is idempotent when the document content hash and chunk count match', async () => {
    const state = createMockState({
      existingDocument: {
        user_id: ALICE,
        book_id: 'alice-book',
        book_hash: 'book-hash-a',
        title: 'Alice Book',
        content_hash: 'overall-hash',
        chunk_count: 2,
        enabled: true,
        status: 'indexed',
        consented_at: '2026-12-01T00:00:00.000Z',
        last_indexed_at: '2026-12-10T00:00:00.000Z',
      },
    });
    const { fetchImpl } = createRagMock(state);
    const result = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody({ reset: true }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      status: 'indexed',
      skipped: true,
      embeddedChunks: 0,
      chunkCount: 2,
    });
    expect(state.embeddingCalls).toBe(0);
    expect(state.savedChunks).toHaveLength(0);
    expect(state.chunkDeletes).toHaveLength(0);
    expect(state.noteIngestionCalls).toBe(0);
  });

  it('accepts raw text, chunks it server-side, and hashes contents', async () => {
    const state = createMockState();
    const { fetchImpl } = createRagMock(state);
    const result = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({
        action: 'index',
        consent: true,
        bookId: 'text-book',
        title: 'Plain Book',
        text: `${'First paragraph. '.repeat(20)}\n\n${'Second paragraph. '.repeat(20)}`,
      }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body.status).toBe('indexed');
    expect(state.savedChunks.length).toBeGreaterThan(0);
    const first = state.savedChunks[0];
    expect(first.book_id).toBe('text-book');
    expect(first.content).toContain('First paragraph');
    expect(first.page_start).toBe(1);
    expect(first.chapter_id).toBe('text');
    expect(first.section).toBe('Plain Book');
    expect(typeof first.content_hash).toBe('string');
    expect(String(first.content_hash)).toMatch(/^[0-9a-f]{64}$/);
    const savedDoc = state.savedDocuments[state.savedDocuments.length - 1];
    expect(savedDoc.enabled).toBe(true);
    expect(savedDoc.chunk_count).toBe(state.savedChunks.length);
    expect(savedDoc.status).toBe('indexed');
  });

  it('deletes a book index on delete action and counts rate-limited calls', async () => {
    const state = createMockState();
    const { fetchImpl } = createRagMock(state);
    const deleted = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'delete', bookId: 'alice-book' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ ok: true, status: 'deleted', bookId: 'alice-book' });
    expect(state.chunkDeletes).toHaveLength(1);
    expect(state.documentDeletes).toHaveLength(1);
    expect(state.embeddingCalls).toBe(0);

    state.rateAllowed = false;
    const limited = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('rate_limited');
  });

  it('gates by Ask entitlement, supports self-host mode, and validates payloads', async () => {
    const state = createMockState();
    const { fetchImpl } = createRagMock(state);
    const syncUser = await handleRagIngest({
      authorization: CAROL_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(syncUser.status).toBe(403);
    expect(syncUser.body.error).toBe('ask_required');

    const unauth = await handleRagIngest({
      authorization: null,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(unauth.status).toBe(401);

    // Self-hosted deployment: hosted_mode=false; denied by default, allowed
    // only when GOOSH_RAG_ALLOW_SELF_HOSTED=true.
    state.hostedMode = false;
    const selfHostedDenied = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(selfHostedDenied.status).toBe(403);
    const allowConfig = parseRagConfig({ ...RAG_ENV, GOOSH_RAG_ALLOW_SELF_HOSTED: 'true' });
    const selfHostedAllowed = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config: allowConfig,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(selfHostedAllowed.status).toBe(200);

    state.hostedMode = true;
    const invalidPayload = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: 'not json',
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(invalidPayload.status).toBe(400);
    const invalidBook = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody({ bookId: '' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(invalidBook.status).toBe(400);
    expect(invalidBook.body.error).toBe('invalid_book_id');
    const missingConsent = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody({ consent: false }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(missingConsent.status).toBe(400);
    expect(missingConsent.body.error).toBe('consent_required');
    const missingChunks = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ consent: true, bookId: 'alice-book' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(missingChunks.status).toBe(400);
    expect(missingChunks.body.error).toBe('missing_chunks');
    const tooLarge = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ consent: true, bookId: 'alice-book', text: 'x'.repeat(2000) }),
      config: parseRagConfig({ ...RAG_ENV, GOOSH_RAG_MAX_BODY_BYTES: '100' }),
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(tooLarge.status).toBe(413);
    const tooMany = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config: parseRagConfig({ ...RAG_ENV, GOOSH_RAG_MAX_CHUNKS: '1' }),
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toBe('too_many_chunks');
  });

  it('handles missing and failing providers without mutating stored chunks', async () => {
    const state = createMockState();
    const { fetchImpl } = createRagMock(state);
    const noKey = parseRagConfig({ ...RAG_ENV, GOOSH_AI_API_KEY: '' });
    const notConfigured = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config: noKey,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(notConfigured.status).toBe(503);
    expect(notConfigured.body.error).toBe('provider_not_configured');

    state.embeddingError = true;
    const failed = await handleRagIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe('provider_error');
    expect(state.savedChunks).toHaveLength(0);
    expect(state.savedDocuments).toHaveLength(0);
    expect(state.chunkDeletes).toHaveLength(0);
  });
});

describe('rag-query handler', () => {
  it('embeds the query, returns ranked snippets with anchors and usage', async () => {
    const state = createMockState({
      searchRows: [
        searchRow(),
        searchRow({
          chunk_id: 'chunk-uuid-2',
          content: 'Geometry and shelves in a different passage about quiet.',
          content_hash: 'chunk-a-2',
          chapter_id: 'c2',
          chapter_title: 'Shelves',
          paragraph_id: 'p9',
          page_start: 40,
          page_end: 40,
          section: 'Shelves',
          score: 0.4,
          vector_score: 0.2,
          keyword_score: 0.5,
        }),
      ],
      usageRow: { questions_count: 1, ingestions_count: 2 },
    });
    const { fetchImpl } = createRagMock(state);
    const result = await handleRagQuery({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ query: 'quiet margin', limit: 5 }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(state.embeddingCalls).toBe(1);
    expect(state.searchArgs).toHaveLength(1);
    expect(state.searchArgs[0]).toMatchObject({
      p_query_embedding: '[1,0,0,0]',
      p_query_text: 'quiet margin',
      p_user_id: ALICE,
      p_limit: 5,
    });
    const results = result.body.results as Array<Record<string, unknown>>;
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      chunkId: 'chunk-uuid-1',
      bookId: 'alice-book',
      title: 'Alice Book',
      chapterId: 'c1',
      paragraphId: 'p1',
      pageStart: 12,
      section: 'Light on Paper',
      score: 0.9,
      anchor: { bookId: 'alice-book', chapterId: 'c1', paragraphId: 'p1', page: 12 },
      url: '/reader/alice-book?chapter=c1&paragraph=p1',
    });
    expect(String(results[0].snippet)).toContain('quiet margin');
    expect(results[1]).toMatchObject({
      url: '/reader/alice-book?chapter=c2&paragraph=p9',
      pageStart: 40,
    });
    expect(result.body.usage).toEqual({
      used: 1,
      limit: 2,
      remaining: 1,
      periodStart: '2026-12-01',
    });
  });

  it('falls back to keyword-only search when no embedding provider is configured', async () => {
    const state = createMockState({ searchRows: [searchRow()] });
    const { fetchImpl } = createRagMock(state);
    const result = await handleRagQuery({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ query: 'quiet margin', bookIds: ['alice-book'] }),
      config: parseRagConfig({ ...RAG_ENV, GOOSH_AI_API_KEY: '' }),
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(state.embeddingCalls).toBe(0);
    expect(state.searchArgs[0]).toMatchObject({
      p_query_embedding: null,
      p_query_text: 'quiet margin',
      p_book_ids: ['alice-book'],
    });
  });

  it('returns usage only without embedding, and enforces gating/limits/errors', async () => {
    const state = createMockState({ usageRow: { questions_count: 2, ingestions_count: 1 } });
    const { fetchImpl } = createRagMock(state);
    const usage = await handleRagQuery({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ usageOnly: true }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(usage.status).toBe(200);
    expect(usage.body.usage).toEqual({
      used: 2,
      limit: 2,
      remaining: 0,
      periodStart: '2026-12-01',
    });
    expect(state.embeddingCalls).toBe(0);
    expect(state.searchArgs).toHaveLength(0);

    state.rateAllowed = false;
    const limited = await handleRagQuery({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ query: 'quiet' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(limited.status).toBe(429);
    state.rateAllowed = true;

    const gated = await handleRagQuery({
      authorization: CAROL_AUTH,
      bodyText: JSON.stringify({ query: 'quiet' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(gated.status).toBe(403);

    const empty = await handleRagQuery({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ query: '   ' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe('invalid_query');

    state.embeddingError = true;
    const failed = await handleRagQuery({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ query: 'quiet' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe('provider_error');
  });
});

describe('rag-ask handler', () => {
  function askConfig(overrides: Record<string, string> = {}): RagConfig {
    return parseRagConfig({ ...RAG_ENV, ...overrides });
  }

  it('returns a grounded answer with citations, anchors, and quota usage', async () => {
    const state = createMockState({
      searchRows: [searchRow(), searchRow({ chunk_id: 'chunk-uuid-2', paragraph_id: 'p2', page_start: 14, content: 'Morning light and shelves.' })],
      usageRow: { questions_count: 0, ingestions_count: 0 },
      consumeResult: { allowed: true, used: 1, limit: 2, remaining: 1, period_start: '2026-12-01' },
      chatAnswer: 'The book says morning light falls across the margin [1][2].',
    });
    const { fetchImpl } = createRagMock(state);
    const result = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: 'What does the book say about morning light?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      answer: 'The book says morning light falls across the margin [1][2].',
      grounded: true,
      refusal: false,
    });
    expect(result.body.usage).toEqual({
      used: 1,
      limit: 2,
      remaining: 1,
      periodStart: '2026-12-01',
    });
    const citations = result.body.citations as Array<Record<string, unknown>>;
    expect(citations).toHaveLength(2);
    expect(citations[0]).toMatchObject({
      number: 1,
      bookId: 'alice-book',
      title: 'Alice Book',
      label: '"Alice Book" — Light on Paper, p. 12',
      page: 12,
      anchor: { bookId: 'alice-book', chapterId: 'c1', paragraphId: 'p1', page: 12 },
      url: '/reader/alice-book?chapter=c1&paragraph=p1',
    });
    expect(citations[1]).toMatchObject({ number: 2, url: '/reader/alice-book?chapter=c1&paragraph=p2' });
    expect(state.embeddingCalls).toBe(1);
    expect(state.chatCalls).toBe(1);
    expect(state.consumeArgs).toHaveLength(1);
    expect(state.consumeArgs[0]).toMatchObject({
      p_user_id: ALICE,
      p_period_start: '2026-12-01',
      p_quota: 2,
    });
    const messages = state.lastChatBody?.messages;
    expect(Array.isArray(messages)).toBe(true);
    const systemMessage = (messages as Array<{ role: string; content: string }>)[0];
    expect(systemMessage.role).toBe('system');
    expect(systemMessage.content).toContain('Use ONLY the numbered excerpts');
    expect(systemMessage.content).toContain('[1] "Alice Book"');
  });

  it('refuses without calling the model when no context is retrieved', async () => {
    const state = createMockState({ searchRows: [] });
    const { fetchImpl } = createRagMock(state);
    const result = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: 'Unanswerable?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      answer: NO_ANSWER_MESSAGE,
      grounded: false,
      refusal: true,
      reason: 'no_context',
      citations: [],
    });
    expect(state.chatCalls).toBe(0);
    expect(state.consumeArgs).toHaveLength(0);
  });

  it('turns uncited or invalidly cited model output into a refusal without quota', async () => {
    const state = createMockState({
      searchRows: [searchRow()],
      chatAnswer: 'Here is some general chat without sources.',
    });
    const { fetchImpl } = createRagMock(state);
    const result = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: 'Answer from context?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      grounded: false,
      refusal: true,
      reason: 'ungrounded',
      answer: NO_ANSWER_MESSAGE,
      citations: [],
    });
    expect(state.consumeArgs).toHaveLength(0);

    state.chatAnswer = 'Only invalid citation [9].';
    const invalid = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: 'Answer from context?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(invalid.body).toMatchObject({ grounded: false, refusal: true, reason: 'ungrounded' });
    expect(state.consumeArgs).toHaveLength(0);
  });

  it('enforces the monthly question quota before and during consumption', async () => {
    const state = createMockState({
      searchRows: [searchRow()],
      usageRow: { questions_count: 2, ingestions_count: 0 },
    });
    const { fetchImpl } = createRagMock(state);
    const exhausted = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: 'Over quota?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(exhausted.status).toBe(429);
    expect(exhausted.body.error).toBe('quota_exceeded');
    expect(exhausted.body.usage).toEqual({
      used: 2,
      limit: 2,
      remaining: 0,
      periodStart: '2026-12-01',
    });
    expect(state.embeddingCalls).toBe(0);
    expect(state.chatCalls).toBe(0);
    expect(state.consumeArgs).toHaveLength(0);

    // Race: peek passes but the atomic consume denies.
    state.usageRow = { questions_count: 1, ingestions_count: 0 };
    state.consumeResult = {
      allowed: false,
      used: 2,
      limit: 2,
      remaining: 0,
      period_start: '2026-12-01',
    };
    const raced = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: 'Race quota?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(raced.status).toBe(429);
    expect(raced.body.error).toBe('quota_exceeded');
    expect(raced.body.usage).toMatchObject({ used: 2, remaining: 0 });
    expect(state.consumeArgs).toHaveLength(1);
  });

  it('gates Ask entitlement, validates input, and handles provider failures', async () => {
    const state = createMockState({ searchRows: [searchRow()] });
    const { fetchImpl } = createRagMock(state);

    const syncUser = await handleRagAsk({
      authorization: CAROL_AUTH,
      bodyText: JSON.stringify({ question: 'Hello?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(syncUser.status).toBe(403);
    expect(syncUser.body.error).toBe('ask_required');

    const invalid = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: '' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('invalid_question');

    const notConfigured = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: 'Hello?' }),
      config: askConfig({ GOOSH_AI_API_KEY: '' }),
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(notConfigured.status).toBe(503);
    expect(notConfigured.body.error).toBe('provider_not_configured');

    state.embeddingError = true;
    const embeddingFailure = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: 'Hello?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(embeddingFailure.status).toBe(502);
    expect(state.chatCalls).toBe(0);
    expect(state.consumeArgs).toHaveLength(0);

    state.embeddingError = false;
    state.chatError = true;
    const chatFailure = await handleRagAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ question: 'Hello?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl,
    });
    expect(chatFailure.status).toBe(502);
    expect(chatFailure.body.error).toBe('provider_error');
    expect(state.consumeArgs).toHaveLength(0);
  });
});

describe('SupabaseRagGateway client', () => {
  const clientConfig = {
    url: 'https://project.supabase.test',
    anonKey: 'anon-key',
    configured: true,
    hostedCloud: true,
    askSelfHosted: false,
  };

  function gatewayWith(
    handler: (url: string, init?: RequestInit) => { status: number; body: unknown },
  ) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init });
      const result = handler(url, init);
      return jsonResponse(result.status, result.body);
    }) as typeof fetch;
    const gateway = new SupabaseRagGateway({
      fetchImpl,
      getSessionToken: async () => 'session-token',
      getConfig: () => clientConfig,
    });
    return { gateway, calls };
  }

  it('invokes edge functions with the session token and apikey and parses responses', async () => {
    const { gateway, calls } = gatewayWith((url) => {
      if (url.endsWith('/rag-query')) {
        return {
          status: 200,
          body: {
            query: 'quiet',
            results: [
              {
                chunkId: 'c1',
                bookId: 'b1',
                bookHash: 'h1',
                title: 'Book',
                chapterId: 'ch1',
                paragraphId: 'p1',
                pageStart: 5,
                section: 'Ch',
                snippet: 'quiet snippet',
                score: 0.8,
                anchor: { bookId: 'b1', chapterId: 'ch1', paragraphId: 'p1', page: 5 },
                url: '/reader/b1?chapter=ch1&paragraph=p1',
              },
            ],
            usage: { used: 1, limit: 500, remaining: 499, periodStart: '2026-12-01' },
          },
        };
      }
      if (url.endsWith('/rag-ask')) {
        return {
          status: 200,
          body: {
            answer: 'Answer [1]',
            grounded: true,
            refusal: false,
            citations: [
              {
                number: 1,
                label: '"Book" — Ch, p. 5',
                bookId: 'b1',
                bookHash: 'h1',
                title: 'Book',
                chapterId: 'ch1',
                paragraphId: 'p1',
                page: 5,
                section: 'Ch',
                anchor: { bookId: 'b1', chapterId: 'ch1', paragraphId: 'p1', page: 5 },
                url: '/reader/b1?chapter=ch1&paragraph=p1',
              },
            ],
            usage: { used: 2, limit: 500, remaining: 498, periodStart: '2026-12-01' },
          },
        };
      }
      if (url.endsWith('/rag-ingest')) {
        return {
          status: 200,
          body: {
            status: 'indexed',
            bookId: 'b1',
            chunkCount: 3,
            embeddedChunks: 3,
            skipped: false,
            indexedAt: '2026-12-21T12:00:00.000Z',
          },
        };
      }
      return { status: 404, body: {} };
    });

    const search = await gateway.search({ query: 'quiet' });
    expect(search.results).toHaveLength(1);
    expect(search.results[0]).toMatchObject({
      bookId: 'b1',
      snippet: 'quiet snippet',
      url: '/reader/b1?chapter=ch1&paragraph=p1',
    });
    expect(search.usage?.remaining).toBe(499);

    const ask = await gateway.ask({ question: 'What?' });
    expect(ask).toMatchObject({ answer: 'Answer [1]', grounded: true, refusal: false });
    expect(ask.citations[0].label).toBe('"Book" — Ch, p. 5');

    const ingest = await gateway.ingestBook({
      bookId: 'b1',
      bookHash: 'h1',
      title: 'Book',
      contentHash: 'overall',
      chunks: [
        {
          chunkIndex: 0,
          content: 'text',
          contentHash: 'hash',
          tokenCount: 1,
          pageStart: 1,
          pageEnd: 1,
          chapterId: 'ch1',
          chapterTitle: 'Ch',
          paragraphId: 'p1',
          section: 'Ch',
        },
      ],
      totalChunks: 3,
      reset: true,
      final: true,
    });
    expect(ingest).toMatchObject({
      status: 'indexed',
      chunkCount: 3,
      skipped: false,
      indexedAt: Date.parse('2026-12-21T12:00:00.000Z'),
    });

    expect(calls.length).toBe(3);
    for (const call of calls) {
      expect(call.url).toContain('/functions/v1/');
      const headers = new Headers(call.init?.headers);
      expect(headers.get('Authorization')).toBe('Bearer session-token');
      expect(headers.get('apikey')).toBe('anon-key');
    }
    const ingestBodySent = JSON.parse(String(calls[2].init?.body)) as Record<string, unknown>;
    expect(ingestBodySent).toMatchObject({
      action: 'index',
      consent: true,
      bookId: 'b1',
      totalChunks: 3,
      reset: true,
      final: true,
    });
  });

  it('parses usage and surfaces quota/unauthorized errors with usage', async () => {
    const { gateway } = gatewayWith((url) => {
      if (url.endsWith('/rag-query')) {
        return {
          status: 200,
          body: { usage: { used: 3, limit: 10, remaining: 7, periodStart: '2026-12-01' } },
        };
      }
      return {
        status: 429,
        body: {
          error: 'quota_exceeded',
          usage: { used: 10, limit: 10, remaining: 0, periodStart: '2026-12-01' },
        },
      };
    });
    expect(await gateway.getUsage()).toEqual({
      used: 3,
      limit: 10,
      remaining: 7,
      periodStart: '2026-12-01',
    });
    await expect(gateway.ask({ question: 'What?' })).rejects.toMatchObject({
      code: 'quota_exceeded',
      status: 429,
      usage: { used: 10, remaining: 0 },
    });
    try {
      await gateway.search({ query: 'x' });
    } catch (error) {
      expect(error).toBeInstanceOf(RagException);
      expect(error instanceof RagException ? ragErrorMessage(error) : '').toContain('used all');
    }
  });

  it('fails closed when not configured or signed out', async () => {
    const { gateway } = gatewayWith(() => ({ status: 200, body: {} }));
    const unconfigured = new SupabaseRagGateway({
      fetchImpl: async () => jsonResponse(200, {}),
      getSessionToken: async () => 'token',
      getConfig: () => ({ ...clientConfig, configured: false }),
    });
    await expect(unconfigured.search({ query: 'x' })).rejects.toMatchObject({
      code: 'not_configured',
    });
    const signedOut = new SupabaseRagGateway({
      fetchImpl: async () => jsonResponse(200, {}),
      getSessionToken: async () => null,
      getConfig: () => clientConfig,
    });
    await expect(signedOut.getUsage()).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(gateway.getUsage()).resolves.toBeNull();
  });
});
