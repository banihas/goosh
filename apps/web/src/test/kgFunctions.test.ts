import { describe, expect, it } from 'vitest';
import {
  KG_FORMATS,
  buildCommunitySummaryMessages,
  buildExtractionMessages,
  buildKgAskMessages,
  buildKgCitation,
  buildKgContextChunks,
  canonicalizeEntities,
  deepLinkAnchor,
  detectCommunities,
  extractDeterministic,
  hashEmbedding,
  normalizeEntityKey,
  normalizeRelationKind,
  parseCommunitySummary,
  parseExtractionResponse,
  parseKgConfig,
  requestRerank,
  rerankLocalCandidates,
  rrfFuse,
  safeQueryText,
  sanitizeText,
} from '../../../../supabase/functions/_shared/kg.ts';
import {
  handleKgAsk,
  handleKgIngest,
  handleKgRetrieve,
} from '../../../../supabase/functions/_shared/kg_handlers.ts';
import { NO_ANSWER_MESSAGE } from '../../../../supabase/functions/_shared/rag.ts';

const ALICE = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';
const CAROL = '33333333-3333-3333-3333-333333333333';
const WS = '44444444-4444-4444-8444-444444444444';
const WS_OTHER = '55555555-5555-4555-8555-555555555555';
const NOW_MS = Date.parse('2026-12-24T12:00:00.000Z');
const PERIOD = '2026-12-01';

const KG_ENV: Record<string, string> = {
  SUPABASE_URL: 'https://project.supabase.test',
  SUPABASE_ANON_KEY: 'anon-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test-key',
  GOOSH_AI_BASE_URL: 'https://ai.example.test/v1',
  GOOSH_AI_API_KEY: 'provider-test-key',
  GOOSH_EMBEDDING_MODEL: 'mock-embed',
  GOOSH_CHAT_MODEL: 'mock-chat',
  GOOSH_KG_EXTRACTION_MODEL: 'mock-extract',
  GOOSH_KG_COMMUNITY_MODEL: 'mock-community',
  GOOSH_EMBEDDING_DIM: '4',
  GOOSH_KG_MONTHLY_QUESTION_QUOTA: '2',
  GOOSH_RAG_ALLOW_SELF_HOSTED: 'false',
};

const RERANK_ENV: Record<string, string> = {
  ...KG_ENV,
  GOOSH_KG_RERANK_MODEL: 'mock-rerank',
  GOOSH_KG_RERANK_BASE_URL: 'https://rerank.example.test/v1',
  GOOSH_KG_RERANK_API_KEY: 'rerank-test-key',
};

const config = parseKgConfig(KG_ENV);
const rerankConfig = parseKgConfig(RERANK_ENV);

const TOKENS: Record<string, { id: string; email: string }> = {
  'token-alice': { id: ALICE, email: 'alice@example.com' },
  'token-bob': { id: BOB, email: 'bob@example.com' },
  'token-carol': { id: CAROL, email: 'carol@example.com' },
};
const ALICE_AUTH = 'Bearer token-alice';
const CAROL_AUTH = 'Bearer token-carol';

type Row = Record<string, unknown>;

interface MockState {
  hostedMode: boolean;
  entitlements: Record<string, { tier: string; status: string; grace_until?: string | null }>;
  workspaceMembers: Record<string, string[]>;
  tables: Record<string, Row[]>;
  searchRows: Row[];
  searchArgs: Row[];
  communitySummaryRows: Row[];
  summaryArgs: Row[];
  summaryError: boolean;
  rateAllowed: boolean;
  rateCalls: number;
  rateArgs: Row[];
  consumeResult: Row;
  consumeArgs: Row[];
  noteRetrievalCalls: number;
  noteIngestionCalls: number;
  pruneCalls: number;
  removeArgs: Row[];
  embeddingCalls: number;
  embeddingError: 'error' | 'timeout' | null;
  chatCalls: number;
  chatError: 'error' | 'timeout' | null;
  chatBodies: Row[];
  chatAnswer: string;
  extractionResponse: string;
  communityResponse: string;
  rerankCalls: number;
  rerankError: 'error' | 'timeout' | null;
  rerankResults: Row[] | null;
  rerankBodies: Row[];
  rerankHeaders: Record<string, string>[];
  saved: Record<string, Row[]>;
  deletes: Array<{ table: string; query: string }>;
  embeddingBodies: Row[];
}

const DEFAULT_EXTRACTION = JSON.stringify({
  entities: [
    {
      name: 'Alice',
      kind: 'person',
      aliases: ['Alice Liddell'],
      description: 'A reader in the margin notes.',
      chunks: [0],
    },
    {
      name: 'Quiet Margin',
      kind: 'concept',
      aliases: [],
      description: 'A recurring idea.',
      chunks: [0],
    },
  ],
  relations: [
    {
      from: 'Alice',
      to: 'Quiet Margin',
      kind: 'uses',
      evidence: [{ chunkIndex: 0, snippet: 'Alice studies the quiet margin.' }],
    },
  ],
});

function createState(overrides: Partial<MockState> = {}): MockState {
  return {
    hostedMode: true,
    entitlements: {
      [ALICE]: { tier: 'ask', status: 'active' },
      [BOB]: { tier: 'ask', status: 'active' },
      [CAROL]: { tier: 'sync', status: 'active' },
    },
    workspaceMembers: { [WS]: [ALICE, BOB], [WS_OTHER]: [BOB] },
    tables: {
      kg_documents: [],
      kg_chunks: [],
      kg_entities: [],
      kg_relations: [],
      kg_entity_mentions: [],
      kg_evidence: [],
      kg_communities: [],
      kg_community_members: [],
      kg_index_meta: [],
      synced_index_meta: [],
      kg_usage: [],
    },
    searchRows: [],
    searchArgs: [],
    communitySummaryRows: [],
    summaryArgs: [],
    summaryError: false,
    rateAllowed: true,
    rateCalls: 0,
    rateArgs: [],
    consumeResult: {
      allowed: true,
      used: 1,
      limit: 2,
      remaining: 1,
      period_start: PERIOD,
    },
    consumeArgs: [],
    noteRetrievalCalls: 0,
    noteIngestionCalls: 0,
    pruneCalls: 0,
    removeArgs: [],
    embeddingCalls: 0,
    embeddingError: null,
    chatCalls: 0,
    chatError: null,
    chatBodies: [],
    chatAnswer: 'The book says morning light falls across the margin [1].',
    extractionResponse: DEFAULT_EXTRACTION,
    communityResponse: 'Alice and the Quiet Margin form a recurring theme.',
    rerankCalls: 0,
    rerankError: null,
    rerankResults: null,
    rerankBodies: [],
    rerankHeaders: [],
    saved: {
      kg_documents: [],
      kg_chunks: [],
      kg_entities: [],
      kg_relations: [],
      kg_entity_mentions: [],
      kg_evidence: [],
      kg_communities: [],
      kg_community_members: [],
      kg_index_meta: [],
      synced_index_meta: [],
      kg_usage: [],
    },
    deletes: [],
    embeddingBodies: [],
    ...overrides,
  };
}

const CONFLICT_KEYS: Record<string, string[]> = {
  kg_documents: ['workspace_id', 'document_hash'],
  kg_chunks: ['workspace_id', 'document_hash', 'content_hash'],
  kg_entities: ['workspace_id', 'normalized_name'],
  kg_relations: ['workspace_id', 'from_entity_id', 'to_entity_id', 'kind'],
  kg_entity_mentions: ['workspace_id', 'chunk_id', 'entity_id'],
  kg_index_meta: ['workspace_id'],
  synced_index_meta: ['workspace_id'],
  kg_usage: ['user_id', 'workspace_id', 'period_start'],
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function timeoutError(): Error {
  const error = new Error('timeout');
  error.name = 'TimeoutError';
  return error;
}

function rowMatches(row: Row, params: URLSearchParams): boolean {
  for (const [key, value] of params.entries()) {
    if (['select', 'order', 'limit', 'on_conflict', 'columns'].includes(key)) continue;
    if (value.startsWith('eq.')) {
      const expected = value.slice(3);
      if (String(row[key] ?? '') !== expected) return false;
    } else if (value === 'true') {
      if (row[key] !== true) return false;
    } else if (value === 'false') {
      if (row[key] !== false) return false;
    }
  }
  return true;
}

function upsertRow(
  state: MockState,
  table: string,
  row: Row,
  prefer: string,
  onConflict: string | null,
): void {
  const rows = state.tables[table] ?? [];
  const keys =
    onConflict && onConflict.length > 0
      ? onConflict.split(',')
      : CONFLICT_KEYS[table] ?? ['id'];
  const keyOf = (candidate: Row) =>
    keys.map((key) => String(candidate[key] ?? '')).join('|');
  const index = rows.findIndex((existing) => keyOf(existing) === keyOf(row));
  if (index >= 0) {
    if (prefer.includes('ignore-duplicates')) return;
    rows[index] = { ...rows[index], ...row };
  } else {
    rows.push(row);
  }
  state.tables[table] = rows;
  (state.saved[table] ??= []).push(row);
}

function createKgMock(state: MockState) {
  const calls: Array<{ url: string; path: string; method: string; headers: Record<string, string>; body: unknown }> = [];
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
          grace_until: null,
          ...entitlement,
        },
      ]);
    }

    if (parsed.pathname === '/rest/v1/workspace_members') {
      const wsFilter = parsed.searchParams.get('workspace_id') ?? '';
      const userFilter = parsed.searchParams.get('user_id') ?? '';
      const wsId = wsFilter.startsWith('eq.') ? wsFilter.slice(3) : '';
      const userId = userFilter.startsWith('eq.') ? userFilter.slice(3) : '';
      const members = state.workspaceMembers[wsId] ?? [];
      if (!members.includes(userId)) return jsonResponse(200, []);
      return jsonResponse(200, [{ workspace_id: wsId, user_id: userId, role: members[0] === userId ? 'owner' : 'member' }]);
    }

    if (parsed.pathname.startsWith('/rest/v1/rpc/')) {
      const name = parsed.pathname.slice('/rest/v1/rpc/'.length);
      const args = (body && typeof body === 'object' ? body : {}) as Row;
      if (name === 'kg_check_rate') {
        state.rateCalls += 1;
        state.rateArgs.push(args);
        return jsonResponse(200, state.rateAllowed);
      }
      if (name === 'kg_note_retrieval') {
        state.noteRetrievalCalls += 1;
        return jsonResponse(200, 1);
      }
      if (name === 'kg_note_ingestion') {
        state.noteIngestionCalls += 1;
        return jsonResponse(200, 1);
      }
      if (name === 'kg_consume_question') {
        state.consumeArgs.push(args);
        return jsonResponse(200, state.consumeResult);
      }
      if (name === 'kg_prune_workspace') {
        state.pruneCalls += 1;
        return jsonResponse(200, null);
      }
      if (name === 'kg_remove_document') {
        state.removeArgs.push(args);
        const wsId = String(args.p_workspace_id ?? '');
        const docHash = String(args.p_document_hash ?? '');
        const docs = state.tables.kg_documents ?? [];
        const before = docs.length;
        state.tables.kg_documents = docs.filter(
          (row) => !(row.workspace_id === wsId && row.document_hash === docHash),
        );
        state.tables.kg_chunks = (state.tables.kg_chunks ?? []).filter(
          (row) => !(row.workspace_id === wsId && row.document_hash === docHash),
        );
        state.tables.kg_entity_mentions = (state.tables.kg_entity_mentions ?? []).filter(
          (row) => !(row.workspace_id === wsId && row.document_hash === docHash),
        );
        state.tables.kg_evidence = (state.tables.kg_evidence ?? []).filter(
          (row) => !(row.workspace_id === wsId && row.document_hash === docHash),
        );
        return jsonResponse(200, {
          ok: true,
          removed: state.tables.kg_documents.length !== before,
          document_hash: docHash,
        });
      }
      if (name === 'kg_hybrid_candidates_for_user') {
        state.searchArgs.push(args);
        return jsonResponse(200, state.searchRows);
      }
      if (name === 'kg_community_summaries_for_user') {
        state.summaryArgs.push(args);
        if (state.summaryError) return jsonResponse(500, { error: 'boom' });
        return jsonResponse(200, state.communitySummaryRows);
      }
      return jsonResponse(404, { error: 'unmatched_rpc', name });
    }

    if (parsed.pathname.startsWith('/rest/v1/')) {
      const table = parsed.pathname.slice('/rest/v1/'.length);
      const rows = state.tables[table];
      if (!rows && !['kg_usage', 'kg_index_meta'].includes(table)) {
        return jsonResponse(404, { error: 'unmatched_table', table });
      }
      if (method === 'GET') {
        return jsonResponse(
          200,
          (rows ?? []).filter((row) => rowMatches(row, parsed.searchParams)),
        );
      }
      if (method === 'POST') {
        const incoming = Array.isArray(body) ? body : [body];
        const prefer = headers.prefer ?? '';
        const onConflict = parsed.searchParams.get('on_conflict');
        for (const row of incoming) {
          if (row && typeof row === 'object' && !Array.isArray(row)) {
            upsertRow(state, table, row as Row, prefer, onConflict);
          }
        }
        return jsonResponse(201, []);
      }
      if (method === 'DELETE') {
        state.deletes.push({ table, query: parsed.search.toString() });
        const existing = rows ?? [];
        state.tables[table] = existing.filter(
          (row) => !rowMatches(row, parsed.searchParams),
        );
        return new Response(null, { status: 204 });
      }
      return jsonResponse(405, { error: 'method_not_allowed' });
    }

    if (parsed.pathname === '/v1/embeddings') {
      state.embeddingCalls += 1;
      state.embeddingBodies.push((body && typeof body === 'object' ? body : {}) as Row);
      if (state.embeddingError === 'timeout') throw timeoutError();
      if (state.embeddingError === 'error') return jsonResponse(500, { error: 'boom' });
      const payload = (body && typeof body === 'object' ? body : {}) as Row;
      const inputs = Array.isArray(payload.input) ? payload.input : [];
      const dim = Number(KG_ENV.GOOSH_EMBEDDING_DIM);
      return jsonResponse(200, {
        data: inputs.map((_text, index) => ({
          index,
          embedding:
            index === 0
              ? [1, 0, 0, 0].slice(0, dim)
              : [0, 1, 0, 0].slice(0, dim),
        })),
      });
    }

    if (parsed.pathname === '/v1/chat/completions') {
      state.chatCalls += 1;
      state.chatBodies.push((body && typeof body === 'object' ? body : {}) as Row);
      if (state.chatError === 'timeout') throw timeoutError();
      if (state.chatError === 'error') return jsonResponse(500, { error: 'boom' });
      const payload = (body && typeof body === 'object' ? body : {}) as Row;
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      const system = String((messages[0] as Row | undefined)?.content ?? '');
      let content = state.chatAnswer;
      if (system.includes('extract a factual knowledge graph')) {
        content = state.extractionResponse;
      } else if (system.includes('summarize one knowledge-graph community')) {
        content = state.communityResponse;
      } else if (system.includes('Goosh Graph Ask')) {
        content = state.chatAnswer;
      }
      return jsonResponse(200, {
        choices: [{ message: { role: 'assistant', content } }],
      });
    }

    if (parsed.pathname === '/v1/rerank') {
      state.rerankCalls += 1;
      state.rerankBodies.push((body && typeof body === 'object' ? body : {}) as Row);
      state.rerankHeaders.push(headers);
      if (state.rerankError === 'timeout') throw timeoutError();
      if (state.rerankError === 'error') return jsonResponse(500, { error: 'boom' });
      if (state.rerankResults) return jsonResponse(200, { results: state.rerankResults });
      const payload = (body && typeof body === 'object' ? body : {}) as Row;
      const docs = Array.isArray(payload.documents) ? payload.documents : [];
      return jsonResponse(200, {
        results: docs.map((_doc, index) => ({
          index,
          relevance_score: 1 - index * 0.1,
        })),
      });
    }

    return jsonResponse(404, { error: 'unmatched_mock_route', path: parsed.pathname });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function seedDoc(state: MockState, overrides: Row = {}): Row {
  const row = {
    workspace_id: WS,
    document_hash: 'doc-a',
    format: 'markdown',
    title: 'Alice Book',
    author: 'Lewis',
    tags: ['fiction'],
    content_hash: 'overall-hash',
    enabled: true,
    consented_at: '2026-12-01T00:00:00.000Z',
    status: 'indexed',
    error: null,
    chunk_count: 2,
    indexed_at: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
  state.tables.kg_documents.push(row);
  return row;
}

function seedUsage(state: MockState, overrides: Row = {}): Row {
  const row = {
    user_id: ALICE,
    workspace_id: WS,
    period_start: PERIOD,
    questions_count: 0,
    retrieve_count: 0,
    ingest_count: 0,
    ...overrides,
  };
  state.tables.kg_usage.push(row);
  return row;
}

function ingestBody(overrides: Row = {}): string {
  return JSON.stringify({
    action: 'index',
    consent: true,
    workspaceId: WS,
    documentHash: 'doc-a',
    format: 'markdown',
    title: 'Alice Book',
    author: 'Lewis',
    tags: ['fiction', 'classic'],
    contentHash: 'overall-hash',
    totalChunks: 2,
    chunks: [
      {
        chunkIndex: 0,
        content: 'Alice studies the quiet margin. The Quiet Margin is a place. Alice uses the Quiet Margin.',
        contentHash: 'chunk-a-1',
        tokenCount: 12,
        pageStart: 12,
        pageEnd: 12,
        chapterId: 'c1',
        chapterTitle: 'Light on Paper',
        paragraphId: 'p1',
        blockId: 'b1',
        section: 'Light on Paper',
        anchor: { page: 12, chapterId: 'c1', paragraphId: 'p1', blockId: 'b1' },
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
        blockId: 'b9',
        section: 'Shelves',
      },
    ],
    reset: true,
    final: true,
    ...overrides,
  });
}

function searchRow(overrides: Row = {}): Row {
  return {
    chunk_id: 'chunk-uuid-1',
    document_hash: 'doc-a',
    title: 'Alice Book',
    format: 'markdown',
    tags: ['fiction'],
    chunk_index: 0,
    content: 'Alice studies the quiet margin and morning light.',
    content_hash: 'chunk-a-1',
    token_count: 10,
    chapter_id: 'c1',
    chapter_title: 'Light on Paper',
    paragraph_id: 'p1',
    block_id: 'b1',
    page_start: 12,
    page_end: 12,
    section: 'Light on Paper',
    anchor: { page: 12, chapterId: 'c1', paragraphId: 'p1', blockId: 'b1' },
    lexical_rank: 1,
    vector_rank: 2,
    graph_rank: 1,
    community_rank: null,
    lexical_score: 0.9,
    vector_score: 0.8,
    graph_score: 1.2,
    community_score: 0,
    hybrid_score: 0.05,
    matched_entities: [
      { id: 'e1', name: 'Alice', kind: 'person', score: 2 },
    ],
    graph_path: [
      {
        fromEntityId: 'e1',
        fromEntityName: 'Alice',
        toEntityId: 'e2',
        toEntityName: 'Quiet Margin',
        kind: 'uses',
        weight: 2,
      },
    ],
    community_id: null,
    community_title: null,
    community_summary: null,
    ...overrides,
  };
}

describe('KG configuration and pure helpers', () => {
  it('parses KG config with defaults and env overrides', () => {
    const defaults = parseKgConfig({});
    expect(defaults.monthlyQuestionQuota).toBe(500);
    expect(defaults.extractionModel).toBe('gpt-4o-mini');
    expect(defaults.communityModel).toBe('gpt-4o-mini');
    expect(defaults.rerankModel).toBe('');
    expect(defaults.rerankBaseUrl).toBe('https://api.openai.com/v1');
    expect(defaults.maxEntities).toBe(80);
    expect(defaults.maxRelations).toBe(120);
    expect(defaults.maxEvidence).toBe(240);
    expect(defaults.maxCommunities).toBe(24);
    expect(defaults.maxCommunitySummaryChars).toBe(1200);
    expect(defaults.maxContextTokens).toBe(2500);
    expect(defaults.maxPerDocument).toBe(3);
    expect(defaults.rrfK).toBe(60);
    expect(defaults.rrfWeights).toEqual({ lexical: 1, vector: 1, graph: 0.85, community: 0.6 });
    expect(defaults.rerankTopN).toBe(12);
    expect(defaults.ingestRateLimit).toBe(20);
    expect(defaults.retrieveRateLimit).toBe(60);
    expect(defaults.askRateLimit).toBe(20);
    expect(defaults.removeRateLimit).toBe(20);

    expect(config.monthlyQuestionQuota).toBe(2);
    expect(config.embeddingDim).toBe(4);
    expect(config.extractionModel).toBe('mock-extract');
    expect(config.communityModel).toBe('mock-community');
    expect(KG_FORMATS).toContain('markdown');

    const custom = parseKgConfig({
      GOOSH_CHAT_MODEL: 'base-chat',
      GOOSH_RAG_MAX_CONTEXT_TOKENS: '1234',
      GOOSH_KG_EXTRACTION_MODEL: 'extract-x',
      GOOSH_KG_COMMUNITY_MODEL: 'community-x',
      GOOSH_KG_RERANK_MODEL: 'rerank-x',
      GOOSH_KG_RERANK_BASE_URL: 'https://rerank.example/v1/',
      GOOSH_KG_RERANK_API_KEY: 'rerank-key',
      GOOSH_KG_MAX_ENTITIES: '5',
      GOOSH_KG_MAX_RELATIONS: '6',
      GOOSH_KG_MAX_EVIDENCE: '7',
      GOOSH_KG_MAX_COMMUNITIES: '3',
      GOOSH_KG_MAX_COMMUNITY_SUMMARY_CHARS: '200',
      GOOSH_KG_MAX_PER_DOCUMENT: '2',
      GOOSH_KG_RRF_K: '10',
      GOOSH_KG_RRF_LEXICAL: '2',
      GOOSH_KG_RRF_VECTOR: '0',
      GOOSH_KG_RRF_GRAPH: '0.5',
      GOOSH_KG_RRF_COMMUNITY: '0.25',
      GOOSH_KG_RERANK_TOP_N: '4',
      GOOSH_KG_INGEST_RATE_LIMIT: '3',
      GOOSH_KG_INGEST_RATE_WINDOW_SECONDS: '30',
      GOOSH_KG_RETRIEVE_RATE_LIMIT: '4',
      GOOSH_KG_ASK_RATE_LIMIT: '5',
      GOOSH_KG_REMOVE_RATE_LIMIT: '6',
    });
    expect(custom.extractionModel).toBe('extract-x');
    expect(custom.communityModel).toBe('community-x');
    expect(custom.rerankModel).toBe('rerank-x');
    expect(custom.rerankBaseUrl).toBe('https://rerank.example/v1');
    expect(custom.rerankApiKey).toBe('rerank-key');
    expect(custom.maxEntities).toBe(5);
    expect(custom.maxRelations).toBe(6);
    expect(custom.maxEvidence).toBe(7);
    expect(custom.maxCommunities).toBe(3);
    expect(custom.maxCommunitySummaryChars).toBe(200);
    expect(custom.maxContextTokens).toBe(1234);
    expect(custom.maxPerDocument).toBe(2);
    expect(custom.rrfK).toBe(10);
    expect(custom.rrfWeights).toEqual({ lexical: 2, vector: 0, graph: 0.5, community: 0.25 });
    expect(custom.rerankTopN).toBe(4);
    expect(custom.ingestRateLimit).toBe(3);
    expect(custom.ingestRateWindowSeconds).toBe(30);
    expect(custom.retrieveRateLimit).toBe(4);
    expect(custom.askRateLimit).toBe(5);
    expect(custom.removeRateLimit).toBe(6);
    expect(parseKgConfig({ GOOSH_CHAT_MODEL: 'base-chat' }).extractionModel).toBe('base-chat');
  });

  it('sanitizes text, queries, entity keys, and relation kinds', () => {
    expect(
      sanitizeText('<script>alert(1)</script>Hello <b>world</b>\u0000  again', 100),
    ).toBe('Hello world again');
    expect(sanitizeText('<img src=x onerror=alert(1)>Quiet margin', 9)).toBe('Quiet mar');
    expect(sanitizeText('A < B and C > D', 100)).toBe('A < B and C > D');
    expect(sanitizeText(null)).toBe('');
    expect(safeQueryText('  <b>quiet</b>   margin  ')).toBe('quiet margin');
    expect(safeQueryText('x'.repeat(700)).length).toBe(500);
    expect(safeQueryText('quiet\u0000 margin')).toBe('quiet margin');
    expect(normalizeEntityKey('  Café   d’Été!! ')).toBe('cafe d ete');
    expect(normalizeEntityKey('A'.repeat(400)).length).toBe(300);
    expect(normalizeRelationKind('Is Part Of')).toBe('is_part_of');
    expect(normalizeRelationKind('Used-By!')).toBe('used_by');
    expect(normalizeRelationKind('123')).toBe('related_to');
    expect(normalizeRelationKind('')).toBe('related_to');
    expect(normalizeRelationKind('A'.repeat(60)).length).toBe(40);
  });

  it('produces deterministic normalized hash embeddings', () => {
    const one = hashEmbedding('quiet margin morning light', 8);
    const two = hashEmbedding('quiet margin morning light', 8);
    expect(one).toEqual(two);
    expect(one).toHaveLength(8);
    expect(Math.sqrt(one.reduce((sum, value) => sum + value * value, 0))).toBeCloseTo(1, 5);
    const different = hashEmbedding('geometry shelves catalog', 8);
    expect(different).not.toEqual(one);
    const dot = one.reduce((sum, value, index) => sum + value * different[index], 0);
    expect(Math.abs(dot)).toBeLessThan(0.95);
    expect(hashEmbedding('', 4)).toEqual([0, 0, 0, 0]);
  });

  it('fuses weighted RRF ranks with deterministic tie-breaks and caps', () => {
    const candidates = [
      {
        chunkId: 'c1',
        documentHash: 'doc-a',
        title: 'A',
        content: 'alpha content',
        lexicalRank: 1,
        vectorRank: 2,
        graphRank: 1,
      },
      {
        chunkId: 'c2',
        documentHash: 'doc-b',
        title: 'B',
        content: 'beta content',
        lexicalRank: 2,
        vectorRank: 1,
      },
      {
        chunkId: 'c3',
        documentHash: 'doc-a',
        title: 'A2',
        content: 'second doc a',
        lexicalRank: 3,
      },
    ];
    const result = rrfFuse(candidates, {
      k: 60,
      weights: { lexical: 1, vector: 1, graph: 0.85, community: 0.6 },
      limit: 10,
      maxPerDocument: 1,
      maxContextChars: 1000,
    });
    expect(result.items.map((item) => item.chunkId)).toEqual(['c1', 'c2']);
    expect(result.dropped.perDocument).toBe(1);
    expect(result.items[0].rrfScore).toBeCloseTo(1 / 61 + 1 / 62 + 0.85 / 61, 10);
    expect(result.items[0].signals).toMatchObject({
      lexical: 1 / 61,
      vector: 1 / 62,
      graph: 0.85 / 61,
      community: 0,
    });
    expect(result.items[1].rrfScore).toBeCloseTo(1 / 62 + 1 / 61, 10);

    const limited = rrfFuse(candidates, {
      k: 60,
      weights: { lexical: 1, vector: 1, graph: 0.85, community: 0.6 },
      limit: 1,
      maxPerDocument: 5,
    });
    expect(limited.items).toHaveLength(1);
    expect(limited.dropped.limit).toBe(2);

    const cappedChars = rrfFuse(
      [
        { chunkId: 'a', documentHash: 'd', title: 'A', content: 'x'.repeat(30), lexicalRank: 1 },
        { chunkId: 'b', documentHash: 'e', title: 'B', content: 'y'.repeat(30), lexicalRank: 2 },
      ],
      { limit: 5, maxPerDocument: 5, maxContextChars: 40 },
    );
    expect(cappedChars.items.map((item) => item.chunkId)).toEqual(['a']);
    expect(cappedChars.dropped.contextChars).toBe(1);

    const tie = rrfFuse(
      [
        { chunkId: 'b', documentHash: 'd', title: 'B', content: 'b', lexicalRank: 1 },
        { chunkId: 'a', documentHash: 'e', title: 'A', content: 'a', lexicalRank: 1 },
      ],
      {},
    );
    expect(tie.items.map((item) => item.chunkId)).toEqual(['a', 'b']);
  });

  it('detects bounded deterministic communities and label propagation levels', () => {
    const entities = [
      { id: 'e1', name: 'Alice' },
      { id: 'e2', name: 'Quiet Margin' },
      { id: 'e3', name: 'Margins' },
      { id: 'e4', name: 'Unrelated' },
    ];
    const relations = [
      { fromEntityId: 'e1', toEntityId: 'e2', kind: 'uses', weight: 2 },
      { fromEntityId: 'e2', toEntityId: 'e3', kind: 'related_to', weight: 1 },
    ];
    const first = detectCommunities(entities, relations, { maxLevels: 2, maxCommunities: 10 });
    const second = detectCommunities(entities, relations, { maxLevels: 2, maxCommunities: 10 });
    expect(first).toEqual(second);
    const level0 = first.filter((community) => community.level === 0);
    expect(level0).toHaveLength(2);
    expect(level0[0].entityIds).toEqual(['e1', 'e2', 'e3']);
    expect(level0[1].entityIds).toEqual(['e4']);
    expect(first.some((community) => community.level === 1)).toBe(true);
    expect(first.map((community) => community.key).every((key) => key.startsWith('c'))).toBe(true);
    const bounded = detectCommunities(entities, relations, { maxLevels: 2, maxCommunities: 1 });
    expect(bounded).toHaveLength(1);
    expect(bounded[0].entityIds).toEqual(['e1', 'e2', 'e3']);
    const levelOnly = detectCommunities(entities, relations, { maxLevels: 1, maxCommunities: 10 });
    expect(levelOnly.every((community) => community.level === 0)).toBe(true);
    expect(detectCommunities([], [], {})).toEqual([]);
  });

  it('extracts deterministic entities, aliases, definition relations, and caps', () => {
    const chunks = [
      {
        content:
          '# Light on Paper\nAlice studies the Quiet Margin (QM). Alice uses the Quiet Margin.\nAlice is a researcher. HTTP is a protocol.',
      },
    ];
    const extracted = extractDeterministic(chunks, {
      maxEntities: 80,
      maxRelations: 120,
      maxEvidence: 240,
    });
    const alice = extracted.entities.find((entity) => entity.name === 'Alice');
    expect(alice).toBeTruthy();
    expect(alice?.mentionCount).toBeGreaterThanOrEqual(2);
    expect(alice?.mentions[0].chunkIndex).toBe(0);
    expect(extracted.entities.some((entity) => entity.name.includes('Quiet Margin'))).toBe(true);
    expect(extracted.entities.some((entity) => entity.name === 'Light on Paper')).toBe(true);
    expect(extracted.relations.some(
      (relation) => relation.from === 'Alice' && relation.to === 'Quiet Margin' && relation.kind === 'uses',
    )).toBe(true);
    expect(extracted.relations.some(
      (relation) => relation.from === 'Alice' && relation.to === 'researcher' && relation.kind === 'is_a',
    )).toBe(true);
    expect(extracted.relations.some(
      (relation) => relation.from === 'HTTP' && relation.to === 'protocol' && relation.kind === 'is_a',
    )).toBe(true);
    expect(extracted.relations.every((relation) => relation.evidence.length > 0)).toBe(true);
    const capped = extractDeterministic(chunks, { maxEntities: 2, maxRelations: 1, maxEvidence: 1 });
    expect(capped.entities.length).toBeLessThanOrEqual(2);
    expect(capped.relations.length).toBeLessThanOrEqual(1);
    expect(extractDeterministic('', {})).toEqual({ entities: [], relations: [] });
  });

  it('parses fenced extraction JSON, maps evidence chunks, and drops invalid rows', () => {
    const chunks = [
      { content: 'Alice studies the quiet margin and uses it.' },
      { content: 'A separate passage about shelves.' },
    ];
    const raw = [
      '```json',
      JSON.stringify({
        entities: [
          { name: 'Alice', kind: 'person', aliases: ['Al'], description: '<b>A reader</b>', chunks: [0] },
          { name: '', kind: 'bad' },
          { name: 'Quiet Margin', kind: 'concept', chunks: [0, 9] },
        ],
        relations: [
          { from: 'Alice', to: 'Quiet Margin', kind: 'Uses', evidence: [0] },
          { from: 'Alice', to: 'Ghost', kind: 'related_to', evidence: [99] },
        ],
      }),
      '```',
    ].join('\n');
    const parsed = parseExtractionResponse(raw, chunks, {
      maxEntities: 2,
      maxRelations: 1,
      maxEvidence: 10,
    });
    expect(parsed.entities).toHaveLength(2);
    expect(parsed.entities[0]).toMatchObject({
      name: 'Alice',
      normalizedName: 'alice',
      kind: 'person',
      aliases: ['Al'],
      description: 'A reader',
    });
    expect(parsed.entities[0].mentions[0].chunkIndex).toBe(0);
    expect(parsed.relations).toHaveLength(1);
    expect(parsed.relations[0]).toMatchObject({
      from: 'Alice',
      to: 'Quiet Margin',
      kind: 'uses',
    });
    expect(parsed.relations[0].evidence[0].chunkIndex).toBe(0);
    expect(parsed.relations[0].evidence[0].snippet).toContain('Alice');
    expect(parseExtractionResponse('not json', chunks, {})).toEqual({ entities: [], relations: [] });
  });

  it('canonicalizes aliases against existing entities and merges counts', () => {
    const existing = [
      {
        id: 'e1',
        normalized_name: 'artificial intelligence',
        display_name: 'Artificial Intelligence',
        kind: 'concept',
        aliases: ['AI'],
        mention_count: 3,
      },
    ];
    const extracted = [
      {
        name: 'AI',
        normalizedName: 'ai',
        kind: 'acronym',
        aliases: ['Artificial Intelligence'],
        description: 'A field of study.',
        mentionCount: 2,
        mentions: [{ chunkIndex: 0, snippet: 'AI studies...' }],
      },
      {
        name: 'Quiet Margin',
        normalizedName: 'quiet margin',
        kind: 'concept',
        aliases: [],
        description: '',
        mentionCount: 1,
        mentions: [{ chunkIndex: 0, snippet: 'quiet margin' }],
      },
    ];
    const canonical = canonicalizeEntities(extracted, existing);
    const ai = canonical.entities.find(
      (entity) => entity.normalizedName === 'artificial intelligence',
    );
    expect(ai).toMatchObject({
      existingId: 'e1',
      mentionCount: 5,
      kind: 'acronym',
      description: 'A field of study.',
    });
    expect(ai?.aliases).toContain('AI');
    expect(canonical.map.AI).toBe('artificial intelligence');
    expect(canonical.map.ai).toBe('artificial intelligence');
    expect(canonical.map['Quiet Margin']).toBe('quiet margin');
    expect(canonical.entities.some((entity) => entity.normalizedName === 'quiet margin')).toBe(true);
  });

  it('builds prompts, summaries, context chunks, citations, and deep links', () => {
    const extractionMessages = buildExtractionMessages(
      { title: 'Alice <b>Book</b>', author: 'Lewis', format: 'markdown', tags: ['fiction'] },
      [{ content: 'Alice studies the quiet margin.' }],
    );
    expect(extractionMessages[0].content).toContain('strict JSON only');
    expect(extractionMessages[1].content).toContain('[0]');
    expect(extractionMessages[1].content).toContain('Title: Alice Book');

    const communityMessages = buildCommunitySummaryMessages(
      { key: 'c0-x', level: 0, title: 'Alice, Quiet Margin', entityIds: ['e1', 'e2'] },
      [
        { id: 'e1', name: 'Alice' },
        { id: 'e2', name: 'Quiet Margin' },
      ],
      [{ fromEntityId: 'e1', toEntityId: 'e2', kind: 'uses' }],
    );
    expect(communityMessages[0].content).toContain('Use ONLY');
    expect(communityMessages[1].content).toContain('Alice -[uses]-> Quiet Margin');
    expect(parseCommunitySummary('```json\n{"summary":"<b>Hello</b> world"}\n```')).toBe(
      'Hello world',
    );
    expect(parseCommunitySummary('  "Hello"  ', 4)).toBe('Hell');
    expect(parseCommunitySummary(null)).toBe('');

    const context = buildKgContextChunks(
      [
        {
          chunkId: 'c1',
          documentHash: 'doc-a',
          title: 'Alice Book',
          chapterId: 'c1',
          chapterTitle: 'Light on Paper',
          paragraphId: 'p1',
          blockId: 'b1',
          pageStart: 12,
          section: 'Light on Paper',
          content: 'Alice studies the quiet margin.',
        },
        {
          chunkId: 'c2',
          documentHash: 'doc-a',
          title: 'Alice Book',
          content: 'x'.repeat(4000),
        },
      ],
      80,
    );
    expect(context).toHaveLength(1);
    expect(context[0].number).toBe(1);
    expect(context[0].content).toContain('quiet margin');
    const askMessages = buildKgAskMessages('What does Alice study?', context, {
      relatedEntities: [{ name: 'Alice <i>Liddell</i>', kind: 'person' }],
      communities: [{ title: 'Theme', summary: 'Alice and margins.' }],
    });
    expect(askMessages[0].content).toContain('Use ONLY the numbered excerpts');
    expect(askMessages[0].content).toContain('[1] "Alice Book" — Light on Paper, page 12');
    expect(askMessages[0].content).toContain('Related knowledge-graph entities');
    expect(askMessages[0].content).not.toContain('<i>');
    expect(askMessages[1]).toEqual({ role: 'user', content: 'What does Alice study?' });

    expect(
      deepLinkAnchor({ documentHash: 'doc a', chapterId: 'c1', paragraphId: 'p1', blockId: 'b1' }),
    ).toBe('/reader/doc%20a?chapter=c1&paragraph=p1#block-b1');
    expect(deepLinkAnchor({ documentHash: 'doc-a' })).toBe('/reader/doc-a');
    const citation = buildKgCitation(2, {
      chunkId: 'c1',
      documentHash: 'doc-a',
      title: '<b>Alice Book</b>',
      format: 'markdown',
      chapterId: 'c1',
      chapterTitle: 'Light on Paper',
      paragraphId: 'p1',
      blockId: 'b1',
      pageStart: 12,
      section: 'Light on Paper',
      content: 'passage',
    });
    expect(citation).toMatchObject({
      number: 2,
      label: '"Alice Book" — Light on Paper, p. 12',
      documentHash: 'doc-a',
      chapterId: 'c1',
      blockId: 'b1',
      page: 12,
      anchor: {
        documentHash: 'doc-a',
        chapterId: 'c1',
        paragraphId: 'p1',
        blockId: 'b1',
        page: 12,
      },
      url: '/reader/doc-a?chapter=c1&paragraph=p1#block-b1',
    });
  });

  it('reranks locally and calls the external rerank provider with safe payloads', async () => {
    const candidates = rrfFuse(
      [
        {
          chunkId: 'good',
          documentHash: 'doc-a',
          title: 'Alice Book',
          content: 'Alice studies the quiet margin and morning light.',
          lexicalRank: 1,
          vectorRank: 1,
          matchedEntities: [{ id: 'e1', name: 'Alice', kind: 'person', score: 2 }],
          vectorScore: 0.9,
          graphScore: 2,
        },
        {
          chunkId: 'bad',
          documentHash: 'doc-b',
          title: 'Shelves',
          content: 'A separate passage about geometry and shelves.',
          lexicalRank: 2,
          vectorRank: 2,
        },
      ],
      { limit: 5, maxPerDocument: 5 },
    ).items;
    const local = rerankLocalCandidates('quiet margin', candidates);
    expect(local[0].chunkId).toBe('good');
    expect(local[0].rerankScore).toBeGreaterThan(local[1].rerankScore ?? 0);
    expect(rerankLocalCandidates('quiet margin', candidates, 1)).toHaveLength(1);

    const state = createState({ rerankResults: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }] });
    const mock = createKgMock(state);
    const reranked = await requestRerank(rerankConfig, 'quiet margin', candidates, mock.fetchImpl);
    expect(reranked).toEqual([
      { index: 1, relevanceScore: 0.9 },
      { index: 0, relevanceScore: 0.1 },
    ]);
    expect(state.rerankBodies[0]).toMatchObject({
      model: 'mock-rerank',
      query: 'quiet margin',
      documents: [
        'Alice studies the quiet margin and morning light.',
        'A separate passage about geometry and shelves.',
      ],
      top_n: 2,
    });
    expect(state.rerankHeaders[0].authorization).toBe('Bearer rerank-test-key');

    await expect(requestRerank(config, 'quiet', candidates, mock.fetchImpl)).rejects.toMatchObject({
      code: 'provider_not_configured',
      status: 503,
    });
    state.rerankError = 'error';
    await expect(
      requestRerank(rerankConfig, 'quiet', candidates, mock.fetchImpl),
    ).rejects.toMatchObject({ code: 'provider_error', status: 502 });
    state.rerankError = 'timeout';
    await expect(
      requestRerank(rerankConfig, 'quiet', candidates, mock.fetchImpl),
    ).rejects.toMatchObject({ code: 'provider_timeout', status: 504 });
  });
});

describe('kg-ingest handler', () => {
  const LLM_EXTRACTION = JSON.stringify({
    entities: [
      {
        name: 'AI',
        kind: 'acronym',
        aliases: ['Artificial Intelligence'],
        description: 'A field.',
        chunks: [0],
      },
      {
        name: 'Quiet Margin',
        kind: 'concept',
        aliases: [],
        description: 'A place of study.',
        chunks: [0],
      },
    ],
    relations: [
      {
        from: 'AI',
        to: 'Quiet Margin',
        kind: 'Uses',
        evidence: [{ chunkIndex: 0, snippet: 'AI uses the quiet margin.' }],
      },
    ],
  });

  function seedExistingGraph(state: MockState): void {
    state.tables.kg_entities.push(
      {
        id: 'entity-ai',
        workspace_id: WS,
        normalized_name: 'artificial intelligence',
        display_name: 'Artificial Intelligence',
        kind: 'concept',
        aliases: ['AI'],
        canonical_id: null,
        mention_count: 3,
        description: 'Old description.',
      },
      {
        id: 'entity-qm',
        workspace_id: WS,
        normalized_name: 'quiet margin',
        display_name: 'Quiet Margin',
        kind: 'concept',
        aliases: [],
        canonical_id: null,
        mention_count: 1,
        description: '',
      },
    );
    state.tables.kg_relations.push({
      id: 'rel-existing',
      workspace_id: WS,
      from_entity_id: 'entity-ai',
      to_entity_id: 'entity-qm',
      kind: 'uses',
      weight: 1,
      evidence: [
        {
          documentHash: 'doc-old',
          chunkId: 'old-chunk',
          snippet: 'Older evidence.',
          anchor: {},
        },
      ],
    });
  }

  it('indexes chunks, embeddings, canonical entities, relation evidence, communities, and meta', async () => {
    const state = createState({ extractionResponse: LLM_EXTRACTION });
    seedExistingGraph(state);
    const mock = createKgMock(state);
    const result = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      status: 'indexed',
      workspaceId: WS,
      documentHash: 'doc-a',
      chunkCount: 2,
      embeddedChunks: 2,
      documentCount: 1,
      entityCount: 2,
      relationCount: 1,
      communityCount: 1,
      skipped: false,
      indexedAt: '2026-12-24T12:00:00.000Z',
    });
    expect(result.body.document).toMatchObject({
      documentHash: 'doc-a',
      format: 'markdown',
      title: 'Alice Book',
      status: 'indexed',
      enabled: true,
      chunkCount: 2,
    });
    expect(result.body.index).toMatchObject({
      status: 'ready',
      chunkCount: 2,
      communityCount: 1,
    });
    expect(result.body.warnings).toEqual([]);
    expect(state.embeddingCalls).toBe(1);
    expect(state.chatCalls).toBe(2);
    expect(state.chatBodies[0].model).toBe('mock-extract');
    expect(state.chatBodies[1].model).toBe('mock-community');
    expect(state.pruneCalls).toBe(1);
    expect(state.noteIngestionCalls).toBe(1);

    expect(state.saved.kg_chunks).toHaveLength(2);
    expect(state.saved.kg_chunks[0]).toMatchObject({
      workspace_id: WS,
      document_hash: 'doc-a',
      content_hash: 'chunk-a-1',
      chunk_index: 0,
      page_start: 12,
      chapter_id: 'c1',
      block_id: 'b1',
      embedding: '[1,0,0,0]',
      embedding_model: 'mock-embed',
    });
    expect(state.saved.kg_chunks[1].embedding).toBe('[0,1,0,0]');

    const aiEntity = state.saved.kg_entities.find(
      (row) => row.normalized_name === 'artificial intelligence',
    );
    expect(aiEntity).toMatchObject({
      id: 'entity-ai',
      display_name: 'Artificial Intelligence',
      kind: 'acronym',
      aliases: ['AI'],
      mention_count: 4,
    });
    const qmEntity = state.saved.kg_entities.find(
      (row) => row.normalized_name === 'quiet margin',
    );
    expect(qmEntity?.mention_count).toBe(4);

    expect(state.saved.kg_entity_mentions).toHaveLength(2);
    expect(state.saved.kg_entity_mentions.every((row) => row.document_hash === 'doc-a')).toBe(true);
    expect(state.saved.kg_relations).toHaveLength(1);
    const relation = state.saved.kg_relations[0];
    expect(relation).toMatchObject({
      id: 'rel-existing',
      from_entity_id: 'entity-ai',
      to_entity_id: 'entity-qm',
      kind: 'uses',
      weight: 2,
    });
    const evidence = relation.evidence as Row[];
    expect(evidence).toHaveLength(2);
    expect(evidence[0].documentHash).toBe('doc-old');
    expect(evidence[1]).toMatchObject({
      documentHash: 'doc-a',
      snippet: 'AI uses the quiet margin.',
    });
    expect(state.saved.kg_evidence).toHaveLength(1);
    expect(state.saved.kg_evidence[0]).toMatchObject({
      relation_id: 'rel-existing',
      document_hash: 'doc-a',
      snippet: 'AI uses the quiet margin.',
    });
    expect(state.saved.kg_communities).toHaveLength(1);
    expect(state.saved.kg_communities[0]).toMatchObject({
      workspace_id: WS,
      level: 0,
      member_count: 2,
      model: 'mock-community',
      summary: 'Alice and the Quiet Margin form a recurring theme.',
    });
    expect(state.saved.kg_community_members.length).toBeGreaterThanOrEqual(2);
    expect(state.saved.kg_community_members.some((row) => row.entity_id === 'entity-ai')).toBe(true);
    expect(state.saved.kg_community_members.some((row) => typeof row.chunk_id === 'string')).toBe(true);

    expect(state.saved.kg_documents).toHaveLength(2);
    expect(state.saved.kg_documents[0]).toMatchObject({ status: 'indexing', enabled: true });
    expect(state.saved.kg_documents[1]).toMatchObject({
      status: 'indexed',
      enabled: true,
      content_hash: 'overall-hash',
      chunk_count: 2,
      consented_at: '2026-12-24T12:00:00.000Z',
    });
    const meta = state.saved.kg_index_meta[0];
    expect(meta).toMatchObject({
      workspace_id: WS,
      status: 'ready',
      embedding_model: 'mock-embed',
      embedding_dim: 4,
      extraction_model: 'mock-extract',
      community_model: 'mock-community',
      document_count: 1,
      chunk_count: 2,
      entity_count: 2,
      relation_count: 1,
      community_count: 1,
    });
    expect(state.saved.synced_index_meta[0]).toMatchObject({
      workspace_id: WS,
      user_id: ALICE,
      status: 'ready',
      document_count: 1,
      community_count: 1,
    });
    expect(result.body.meta).toMatchObject({
      status: 'ready',
      chunkCount: 2,
      entityCount: 2,
      relationCount: 1,
      communityCount: 1,
    });
    expect(state.deletes.some((entry) => entry.table === 'kg_chunks')).toBe(true);
    expect(state.deletes.some((entry) => entry.table === 'kg_community_members')).toBe(true);
    expect(state.deletes.some((entry) => entry.table === 'kg_communities')).toBe(true);
  });

  it('skips unchanged already-indexed documents without embedding or writing', async () => {
    const state = createState();
    seedDoc(state);
    const mock = createKgMock(state);
    const result = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      status: 'indexed',
      skipped: true,
      embeddedChunks: 0,
      chunkCount: 2,
      indexedAt: '2026-12-10T00:00:00.000Z',
    });
    expect(state.embeddingCalls).toBe(0);
    expect(state.chatCalls).toBe(0);
    expect(state.noteIngestionCalls).toBe(0);
    expect(Object.values(state.saved).every((rows) => rows.length === 0)).toBe(true);
    expect(state.rateCalls).toBe(1);
  });

  it('reuses existing chunk embeddings when reset is false and embeds only new chunks', async () => {
    const state = createState({
      extractionResponse: JSON.stringify({ entities: [], relations: [] }),
    });
    seedDoc(state, { content_hash: 'old-hash' });
    state.tables.kg_chunks.push({
      id: 'chunk-existing',
      workspace_id: WS,
      document_hash: 'doc-a',
      content_hash: 'chunk-a-1',
      embedding: '[0,0,0,1]',
      embedding_model: 'old-model',
    });
    const mock = createKgMock(state);
    const result = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody({ reset: false, contentHash: 'new-hash' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(state.embeddingCalls).toBe(1);
    expect(state.embeddingBodies[0].input).toEqual([
      'A separate passage about geometry and shelves.',
    ]);
    const reused = state.saved.kg_chunks.find((row) => row.content_hash === 'chunk-a-1');
    expect(reused).toMatchObject({
      id: 'chunk-existing',
      embedding: '[0,0,0,1]',
      embedding_model: 'old-model',
    });
    expect(state.saved.kg_chunks.some((row) => row.content_hash === 'chunk-a-2' && row.embedding === '[1,0,0,0]')).toBe(true);
    expect(state.deletes.some((entry) => entry.table === 'kg_chunks')).toBe(false);
  });

  it('falls back to deterministic embeddings, extraction, and communities when providers are unconfigured', async () => {
    const state = createState();
    const mock = createKgMock(state);
    const noAi = parseKgConfig({ ...KG_ENV, GOOSH_AI_API_KEY: '' });
    const result = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config: noAi,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body.status).toBe('indexed');
    expect(result.body.warnings).toContain('extraction_fallback');
    expect(state.embeddingCalls).toBe(0);
    expect(state.chatCalls).toBe(0);
    const firstChunk = state.saved.kg_chunks[0];
    expect(firstChunk.embedding_model).toBe('local-hash');
    const vector = JSON.parse(String(firstChunk.embedding)) as number[];
    expect(vector).toHaveLength(4);
    expect(vector.some((value) => value !== 0)).toBe(true);
    expect(
      state.saved.kg_entities.some((row) => row.normalized_name === 'alice'),
    ).toBe(true);
    expect(
      state.saved.kg_communities.every((row) => row.model === 'deterministic'),
    ).toBe(true);
    expect(state.saved.kg_index_meta[0].embedding_model).toBe('local-hash');
    expect(state.saved.kg_index_meta[0].extraction_model).toBe('deterministic');
  });

  it('falls back when LLM extraction or community summary fails, and honors timeout fallbacks', async () => {
    const state = createState({ chatError: 'error' });
    const mock = createKgMock(state);
    const result = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body.warnings).toEqual(
      expect.arrayContaining(['extraction_fallback', 'community_summary_fallback']),
    );
    expect(state.chatCalls).toBeGreaterThanOrEqual(2);
    expect(state.saved.kg_entities.some((row) => row.normalized_name === 'alice')).toBe(true);
    expect(state.saved.kg_communities.every((row) => row.model === 'deterministic')).toBe(true);

    const malformed = createState({ extractionResponse: 'not json' });
    const malformedMock = createKgMock(malformed);
    const malformedResult = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl: malformedMock.fetchImpl,
    });
    expect(malformedResult.status).toBe(200);
    expect(malformedResult.body.warnings).toContain('extraction_fallback');
  });

  it('preserves existing rows when embedding provider fails or times out before writes', async () => {
    const state = createState();
    seedDoc(state, { content_hash: 'old-hash' });
    state.tables.kg_chunks.push({
      id: 'old-chunk',
      workspace_id: WS,
      document_hash: 'doc-a',
      content_hash: 'old-chunk-hash',
      content: 'old content',
    });
    state.embeddingError = 'error';
    const mock = createKgMock(state);
    const failed = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe('provider_error');
    expect(Object.values(state.saved).every((rows) => rows.length === 0)).toBe(true);
    expect(state.tables.kg_documents).toHaveLength(1);
    expect(state.tables.kg_chunks).toHaveLength(1);
    expect(state.tables.kg_chunks[0].id).toBe('old-chunk');
    expect(state.deletes).toHaveLength(0);
    expect(state.noteIngestionCalls).toBe(0);

    state.embeddingError = 'timeout';
    const timedOut = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(timedOut.status).toBe(504);
    expect(timedOut.body.error).toBe('provider_timeout');
    expect(state.tables.kg_chunks).toHaveLength(1);
  });

  it('removes documents through the RPC, reports status, and validates payloads/gating', async () => {
    const state = createState();
    seedDoc(state);
    state.tables.kg_index_meta.push({
      workspace_id: WS,
      schema_version: 1,
      index_version: 1,
      chunker_version: 1,
      embedding_model: 'mock-embed',
      embedding_dim: 4,
      extraction_model: 'mock-extract',
      community_model: 'mock-community',
      reranker_model: null,
      status: 'ready',
      error: null,
      document_count: 1,
      chunk_count: 2,
      entity_count: 2,
      relation_count: 1,
      community_count: 1,
      built_at: '2026-12-24T12:00:00.000Z',
      updated_at: '2026-12-24T12:00:00.000Z',
    });
    state.tables.synced_index_meta.push({
      workspace_id: WS,
      user_id: ALICE,
      index_version: 1,
      chunker_version: 1,
      embedding_model: 'mock-embed',
      embedding_dim: 4,
      extraction_model: 'mock-extract',
      community_model: 'mock-community',
      status: 'ready',
      error: null,
      document_count: 1,
      chunk_count: 2,
      entity_count: 2,
      relation_count: 1,
      community_count: 1,
      built_at: '2026-12-24T12:00:00.000Z',
      updated_at: '2026-12-24T12:00:00.000Z',
    });
    seedUsage(state, { questions_count: 1, retrieve_count: 4, ingest_count: 2 });
    const mock = createKgMock(state);

    const status = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'status', workspaceId: WS }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({
      ok: true,
      workspaceId: WS,
      usage: { used: 1, limit: 2, remaining: 1, periodStart: PERIOD },
    });
    expect(status.body.index).toMatchObject({
      status: 'ready',
      chunkCount: 2,
      entityCount: 2,
      relationCount: 1,
      communityCount: 1,
      schemaVersion: 1,
    });
    expect(status.body.syncedIndex).toMatchObject({ status: 'ready', chunkCount: 2 });
    const documents = status.body.documents as Row[];
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      documentHash: 'doc-a',
      title: 'Alice Book',
      format: 'markdown',
      chunkCount: 2,
      enabled: true,
    });
    expect(state.rateCalls).toBe(0);

    state.rateAllowed = false;
    const limited = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'delete', workspaceId: WS, documentHash: 'doc-a' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('rate_limited');
    state.rateAllowed = true;

    const removed = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'remove', workspaceId: WS, documentHash: 'doc-a' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({
      ok: true,
      status: 'deleted',
      documentHash: 'doc-a',
      removed: true,
    });
    expect(state.removeArgs).toHaveLength(1);
    expect(state.removeArgs[0]).toMatchObject({
      p_workspace_id: WS,
      p_document_hash: 'doc-a',
    });

    const missingHash = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'delete', workspaceId: WS }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(missingHash.status).toBe(400);
    expect(missingHash.body.error).toBe('invalid_document_hash');

    const noConsent = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody({ consent: false }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(noConsent.status).toBe(400);
    expect(noConsent.body.error).toBe('consent_required');
    const badFormat = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody({ format: 'exe' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(badFormat.status).toBe(400);
    expect(badFormat.body.error).toBe('invalid_format');
    const tooMany = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: ingestBody(),
      config: parseKgConfig({ ...KG_ENV, GOOSH_RAG_MAX_CHUNKS: '1' }),
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toBe('too_many_chunks');
    const badWorkspace = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'status', workspaceId: 'nope' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(badWorkspace.status).toBe(400);
    expect(badWorkspace.body.error).toBe('invalid_workspace_id');
    const nonMember = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'status', workspaceId: WS_OTHER }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.error).toBe('workspace_forbidden');
    const syncUser = await handleKgIngest({
      authorization: CAROL_AUTH,
      bodyText: JSON.stringify({ action: 'status', workspaceId: WS }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(syncUser.status).toBe(403);
    expect(syncUser.body.error).toBe('ask_required');
    const unauth = await handleKgIngest({
      authorization: null,
      bodyText: JSON.stringify({ action: 'status', workspaceId: WS }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(unauth.status).toBe(401);
    expect(unauth.body.error).toBe('unauthorized');
  });

  it('enforces self-hosted gating and expired entitlement', async () => {
    const state = createState({ hostedMode: false });
    const mock = createKgMock(state);
    const denied = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'status', workspaceId: WS }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('ask_required');
    const allowConfig = parseKgConfig({ ...KG_ENV, GOOSH_RAG_ALLOW_SELF_HOSTED: 'true' });
    const allowed = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'status', workspaceId: WS }),
      config: allowConfig,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(allowed.status).toBe(200);

    state.hostedMode = true;
    state.entitlements[ALICE] = { tier: 'ask', status: 'past_due', grace_until: '2026-12-25T00:00:00.000Z' };
    const grace = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'status', workspaceId: WS }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(grace.status).toBe(200);
    state.entitlements[ALICE] = { tier: 'ask', status: 'past_due', grace_until: '2026-12-20T00:00:00.000Z' };
    const expired = await handleKgIngest({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ action: 'status', workspaceId: WS }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(expired.status).toBe(403);
  });
});

describe('kg-retrieve handler', () => {
  function seedIndexAndUsage(state: MockState, questions = 1): void {
    state.tables.kg_index_meta.push({
      workspace_id: WS,
      schema_version: 1,
      index_version: 1,
      chunker_version: 1,
      embedding_model: 'mock-embed',
      embedding_dim: 4,
      extraction_model: 'mock-extract',
      community_model: 'mock-community',
      reranker_model: null,
      status: 'ready',
      error: null,
      document_count: 2,
      chunk_count: 5,
      entity_count: 3,
      relation_count: 2,
      community_count: 1,
      built_at: '2026-12-24T11:00:00.000Z',
      updated_at: '2026-12-24T11:00:00.000Z',
    });
    seedUsage(state, { questions_count: questions, retrieve_count: 1, ingest_count: 1 });
  }

  function secondRow(): Row {
    return searchRow({
      chunk_id: 'chunk-uuid-2',
      document_hash: 'doc-b',
      title: 'Second Book',
      content: 'Geometry and shelves in a separate passage.',
      content_hash: 'chunk-b-1',
      lexical_rank: 2,
      vector_rank: 1,
      graph_rank: null,
      matched_entities: [{ id: 'e3', name: 'Geometry', kind: 'concept', score: 1 }],
      graph_path: [],
      chapter_id: 'c2',
      chapter_title: 'Shelves',
      paragraph_id: 'p2',
      block_id: 'b2',
      page_start: 40,
      page_end: 40,
      section: 'Shelves',
    });
  }

  it('fuses lexical, vector, and graph signals and returns anchored citations', async () => {
    const state = createState({ searchRows: [searchRow(), secondRow()] });
    seedIndexAndUsage(state);
    const mock = createKgMock(state);
    const result = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet margin', limit: 5 }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(state.embeddingCalls).toBe(1);
    expect(state.searchArgs).toHaveLength(1);
    expect(state.searchArgs[0]).toMatchObject({
      p_user_id: ALICE,
      p_workspace_id: WS,
      p_query_text: 'quiet margin',
      p_query_embedding: '[1,0,0,0]',
      p_mode: 'local',
      p_limit: 5,
      p_format: null,
      p_tag: null,
      p_document_hashes: null,
    });
    expect(state.summaryArgs).toHaveLength(0);
    expect(state.noteRetrievalCalls).toBe(1);
    expect(result.body).toMatchObject({
      ok: true,
      workspaceId: WS,
      query: 'quiet margin',
      mode: 'local',
      requestedMode: 'local',
      reranker: 'local',
      rerankModel: null,
      warnings: [],
    });
    const results = result.body.results as Row[];
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      chunkId: 'chunk-uuid-1',
      documentHash: 'doc-a',
      title: 'Alice Book',
      format: 'markdown',
      chapterId: 'c1',
      chapterTitle: 'Light on Paper',
      paragraphId: 'p1',
      blockId: 'b1',
      pageStart: 12,
      section: 'Light on Paper',
      url: '/reader/doc-a?chapter=c1&paragraph=p1#block-b1',
      ranks: { lexical: 1, vector: 2, graph: 1, community: null },
      citation: {
        number: 1,
        label: '"Alice Book" — Light on Paper, p. 12',
        url: '/reader/doc-a?chapter=c1&paragraph=p1#block-b1',
        anchor: {
          documentHash: 'doc-a',
          chapterId: 'c1',
          paragraphId: 'p1',
          blockId: 'b1',
          page: 12,
        },
      },
    });
    expect(String(results[0].snippet)).toContain('quiet margin');
    expect(results[0].rrfScore).toBeCloseTo(1 / 61 + 1 / 62 + 0.85 / 61, 10);
    expect((results[0].signals as Row).lexical).toBeCloseTo(1 / 61, 10);
    expect((results[0].signals as Row).graph).toBeCloseTo(0.85 / 61, 10);
    expect(typeof results[0].rerankScore).toBe('number');
    expect(results[1]).toMatchObject({
      chunkId: 'chunk-uuid-2',
      documentHash: 'doc-b',
      title: 'Second Book',
      url: '/reader/doc-b?chapter=c2&paragraph=p2#block-b2',
    });
    expect(results[1].rrfScore).toBeCloseTo(1 / 62 + 1 / 61, 10);
    expect(result.body.relatedEntities).toEqual([
      {
        id: 'e1',
        name: 'Alice',
        kind: 'person',
        score: 2,
        occurrences: 1,
        documentHashes: ['doc-a'],
      },
      {
        id: 'e3',
        name: 'Geometry',
        kind: 'concept',
        score: 1,
        occurrences: 1,
        documentHashes: ['doc-b'],
      },
    ]);
    expect(result.body.relations).toEqual([
      {
        fromEntityId: 'e1',
        fromEntityName: 'Alice',
        toEntityId: 'e2',
        toEntityName: 'Quiet Margin',
        kind: 'uses',
        weight: 2,
      },
    ]);
    const paths = result.body.graphPaths as Row[];
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatchObject({
      chunkId: 'chunk-uuid-1',
      documentHash: 'doc-a',
      seedEntityId: 'e1',
      seedEntityName: 'Alice',
    });
    expect(result.body.communities).toEqual([]);
    expect(result.body.capabilities).toEqual({
      lexical: true,
      vector: true,
      graph: true,
      community: false,
      answers: true,
      rerank: false,
    });
    expect(result.body.index).toMatchObject({
      status: 'ready',
      documentCount: 2,
      chunkCount: 5,
      entityCount: 3,
      relationCount: 2,
      communityCount: 1,
    });
    expect(result.body.usage).toEqual({
      used: 1,
      limit: 2,
      remaining: 1,
      periodStart: PERIOD,
    });
    const timings = result.body.timings as Row;
    expect(typeof timings.embedMs).toBe('number');
    expect(typeof timings.retrieveMs).toBe('number');
    expect(typeof timings.rerankMs).toBe('number');
    expect(typeof timings.totalMs).toBe('number');
  });

  it('applies filters, ignores unsupported collection with a warning, and caps limits', async () => {
    const state = createState({ searchRows: [searchRow()] });
    seedIndexAndUsage(state);
    const mock = createKgMock(state);
    const result = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({
        workspaceId: WS,
        query: 'quiet margin',
        limit: 99,
        filters: {
          format: 'markdown',
          tag: 'fiction',
          documentHashes: ['doc-a', 'doc-a'],
          collection: 'shelf-1',
        },
      }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(state.searchArgs[0]).toMatchObject({
      p_limit: 12,
      p_format: 'markdown',
      p_tag: 'fiction',
      p_document_hashes: ['doc-a'],
    });
    expect(result.body.warnings).toContain('collection_filter_unsupported');
    expect(result.body.filters).toEqual({
      format: 'markdown',
      tag: 'fiction',
      documentHashes: ['doc-a'],
    });

    const invalid = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({
        workspaceId: WS,
        query: 'quiet',
        filters: { format: ['pdf', 'epub'] },
      }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('invalid_filters');
  });

  it('resolves auto mode to global with summaries and local without community', async () => {
    const communityRow = searchRow({
      chunk_id: 'chunk-uuid-3',
      document_hash: 'doc-c',
      title: 'Community Book',
      content: 'Themes of light and margins across the book.',
      lexical_rank: 3,
      vector_rank: 3,
      graph_rank: null,
      community_rank: 1,
      community_id: 'comm-1',
      community_title: '<b>Themes</b>',
      community_summary: '<script>x</script>About light',
    });
    const state = createState({
      searchRows: [searchRow(), communityRow],
      communitySummaryRows: [
        {
          id: 'comm-1',
          level: 0,
          title: 'Themes <i>of light</i>',
          summary: '<b>About light</b> and margins.',
          member_count: 3,
          score: 2.5,
          model: 'mock-community',
          model_version: '1',
          updated_at: '2026-12-24T11:00:00.000Z',
        },
      ],
    });
    seedIndexAndUsage(state);
    const mock = createKgMock(state);
    const globalResult = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({
        workspaceId: WS,
        query: 'summarize the main themes',
        mode: 'auto',
      }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(globalResult.status).toBe(200);
    expect(globalResult.body.mode).toBe('global');
    expect(globalResult.body.requestedMode).toBe('auto');
    expect(state.summaryArgs).toHaveLength(1);
    expect(state.summaryArgs[0]).toMatchObject({
      p_user_id: ALICE,
      p_workspace_id: WS,
      p_query_text: 'summarize the main themes',
      p_limit: 5,
    });
    const communities = globalResult.body.communities as Row[];
    expect(communities[0]).toMatchObject({
      id: 'comm-1',
      level: 0,
      title: 'Themes of light',
      summary: 'About light and margins.',
      memberCount: 3,
      score: 2.5,
      model: 'mock-community',
    });
    expect((globalResult.body.capabilities as Row).community).toBe(true);
    const results = globalResult.body.results as Row[];
    const communityResult = results.find((row) => row.chunkId === 'chunk-uuid-3');
    expect(communityResult).toMatchObject({
      communityId: 'comm-1',
      communityTitle: 'Themes',
      communitySummary: 'About light',
      ranks: { community: 1 },
    });

    const localState = createState({
      searchRows: [
        searchRow({
          community_rank: 1,
          community_id: 'comm-1',
          community_title: 'Themes',
          community_summary: 'About',
        }),
      ],
    });
    seedIndexAndUsage(localState);
    const localMock = createKgMock(localState);
    const localResult = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({
        workspaceId: WS,
        query: 'quiet margin',
        mode: 'auto',
      }),
      config,
      nowMs: NOW_MS,
      fetchImpl: localMock.fetchImpl,
    });
    expect(localResult.status).toBe(200);
    expect(localResult.body.mode).toBe('local');
    expect(localState.summaryArgs).toHaveLength(0);
    expect(localResult.body.communities).toEqual([]);
    expect((localResult.body.capabilities as Row).community).toBe(false);
    const localResults = localResult.body.results as Row[];
    expect(localResults[0].ranks).toMatchObject({ community: null });
    expect((localResults[0].signals as Row).community).toBe(0);
  });

  it('honors configured RRF weights and per-document caps', async () => {
    const graphRow = searchRow({
      chunk_id: 'chunk-graph',
      document_hash: 'doc-graph',
      title: 'Graph Book',
      content: 'A passage only connected by graph edges.',
      lexical_rank: null,
      vector_rank: null,
      graph_rank: 1,
      graph_score: 3,
    });
    const lexicalRow = searchRow({
      chunk_id: 'chunk-lex',
      document_hash: 'doc-lex',
      title: 'Lexical Book',
      content: 'A passage matching lexical words.',
      lexical_rank: 1,
      vector_rank: null,
      graph_rank: null,
    });
    const state = createState({ searchRows: [lexicalRow, graphRow] });
    seedIndexAndUsage(state);
    const mock = createKgMock(state);
    const weightedConfig = parseKgConfig({
      ...KG_ENV,
      GOOSH_KG_RRF_LEXICAL: '0.1',
      GOOSH_KG_RRF_VECTOR: '0.1',
      GOOSH_KG_RRF_GRAPH: '5',
      GOOSH_KG_RRF_COMMUNITY: '0.1',
    });
    const weighted = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet margin', rerank: false }),
      config: weightedConfig,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(weighted.status).toBe(200);
    expect(weighted.body.reranker).toBe('none');
    const weightedResults = weighted.body.results as Row[];
    expect(weightedResults[0].chunkId).toBe('chunk-graph');
    expect(weightedResults[0].rrfScore).toBeCloseTo(5 / 61, 10);
    expect((weightedResults[0].signals as Row).graph).toBeCloseTo(5 / 61, 10);

    const cappedState = createState({
      searchRows: [
        searchRow({ chunk_id: 'chunk-a1', lexical_rank: 1 }),
        searchRow({ chunk_id: 'chunk-a2', lexical_rank: 2, content: 'Second chunk same doc.' }),
      ],
    });
    seedIndexAndUsage(cappedState);
    const cappedMock = createKgMock(cappedState);
    const capped = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet margin', limit: 5, rerank: false }),
      config: parseKgConfig({ ...KG_ENV, GOOSH_KG_MAX_PER_DOCUMENT: '1' }),
      nowMs: NOW_MS,
      fetchImpl: cappedMock.fetchImpl,
    });
    expect(capped.status).toBe(200);
    expect(capped.body.results).toHaveLength(1);
    expect((capped.body.results as Row[])[0].chunkId).toBe('chunk-a1');
  });

  it('uses the external reranker when configured and falls back locally on failure', async () => {
    const state = createState({
      searchRows: [searchRow(), secondRow()],
      rerankResults: [
        { index: 1, relevance_score: 0.99 },
        { index: 0, relevance_score: 0.1 },
      ],
    });
    seedIndexAndUsage(state);
    const mock = createKgMock(state);
    const result = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet margin' }),
      config: rerankConfig,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body.reranker).toBe('provider');
    expect(result.body.rerankModel).toBe('mock-rerank');
    expect(state.rerankCalls).toBe(1);
    expect(state.rerankBodies[0]).toMatchObject({
      model: 'mock-rerank',
      query: 'quiet margin',
    });
    expect(state.rerankHeaders[0].authorization).toBe('Bearer rerank-test-key');
    const results = result.body.results as Row[];
    expect(results[0]).toMatchObject({
      chunkId: 'chunk-uuid-2',
      rerankScore: 0.99,
    });
    expect(results[1].chunkId).toBe('chunk-uuid-1');
    expect((result.body.capabilities as Row).rerank).toBe(true);

    state.rerankError = 'error';
    const fallback = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet margin' }),
      config: rerankConfig,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(fallback.status).toBe(200);
    expect(fallback.body.reranker).toBe('local');
    expect(fallback.body.rerankModel).toBeNull();
    expect(fallback.body.warnings).toContain('reranker_fallback');
    expect(typeof (fallback.body.results as Row[])[0].rerankScore).toBe('number');
  });

  it('degrades vector search on embedding provider errors and hashes queries when unconfigured', async () => {
    const state = createState({ searchRows: [searchRow({ vector_rank: null })] });
    seedIndexAndUsage(state);
    const mock = createKgMock(state);
    state.embeddingError = 'error';
    const failed = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet margin' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(failed.status).toBe(200);
    expect(failed.body.warnings).toContain('embedding_provider_error');
    expect(state.searchArgs[0].p_query_embedding).toBeNull();
    state.embeddingError = 'timeout';
    const timedOut = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet margin' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(timedOut.status).toBe(200);
    expect(timedOut.body.warnings).toContain('embedding_provider_timeout');

    const hashState = createState({ searchRows: [searchRow()] });
    seedIndexAndUsage(hashState);
    const hashMock = createKgMock(hashState);
    const noAi = parseKgConfig({ ...KG_ENV, GOOSH_AI_API_KEY: '' });
    const hashed = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet margin' }),
      config: noAi,
      nowMs: NOW_MS,
      fetchImpl: hashMock.fetchImpl,
    });
    expect(hashed.status).toBe(200);
    expect(hashState.embeddingCalls).toBe(0);
    const vector = JSON.parse(String(hashState.searchArgs[0].p_query_embedding)) as number[];
    expect(vector).toHaveLength(4);
    expect(Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))).toBeCloseTo(1, 5);
  });

  it('validates requests, gates access, and tolerates missing community summaries', async () => {
    const state = createState({ searchRows: [searchRow()], summaryError: true });
    seedIndexAndUsage(state);
    const mock = createKgMock(state);
    const summaryFailure = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'summarize themes', mode: 'global' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(summaryFailure.status).toBe(200);
    expect(summaryFailure.body.warnings).toContain('community_summaries_unavailable');

    const invalidQuery = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: '   ' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(invalidQuery.status).toBe(400);
    expect(invalidQuery.body.error).toBe('invalid_query');
    const invalidMode = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet', mode: 'weird' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(invalidMode.status).toBe(400);
    expect(invalidMode.body.error).toBe('invalid_mode');
    const badWorkspace = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: 'bad', query: 'quiet' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(badWorkspace.status).toBe(400);
    expect(badWorkspace.body.error).toBe('invalid_workspace_id');
    const nonMember = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS_OTHER, query: 'quiet' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.error).toBe('workspace_forbidden');
    const syncUser = await handleKgRetrieve({
      authorization: CAROL_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(syncUser.status).toBe(403);

    state.rateAllowed = false;
    const limited = await handleKgRetrieve({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, query: 'quiet' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('rate_limited');
  });
});

describe('kg-ask handler', () => {
  function seedAskState(state: MockState, questions = 0): void {
    state.tables.kg_index_meta.push({
      workspace_id: WS,
      schema_version: 1,
      index_version: 1,
      chunker_version: 1,
      embedding_model: 'mock-embed',
      embedding_dim: 4,
      extraction_model: 'mock-extract',
      community_model: 'mock-community',
      reranker_model: null,
      status: 'ready',
      error: null,
      document_count: 1,
      chunk_count: 2,
      entity_count: 2,
      relation_count: 1,
      community_count: 1,
      built_at: '2026-12-24T11:00:00.000Z',
      updated_at: '2026-12-24T11:00:00.000Z',
    });
    seedUsage(state, { questions_count: questions, retrieve_count: 0, ingest_count: 0 });
  }

  it('answers only from context, keeps unknown markers literal, maps valid citations, and consumes quota', async () => {
    const state = createState({
      searchRows: [searchRow()],
      chatAnswer:
        'The <b>book</b> says <script>alert(1)</script>morning light [1][9].',
      consumeResult: {
        allowed: true,
        used: 1,
        limit: 2,
        remaining: 1,
        period_start: PERIOD,
      },
    });
    seedAskState(state, 0);
    const mock = createKgMock(state);
    const result = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({
        workspaceId: WS,
        question: 'What does the book say about morning light?',
        mode: 'global',
        filters: { collection: 'shelf-1' },
      }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      answer: 'The book says morning light [1][9].',
      grounded: true,
      refusal: false,
      mode: 'global',
      workspaceId: WS,
      usage: { used: 1, limit: 2, remaining: 1, periodStart: PERIOD },
    });
    expect(result.body.warnings).toContain('collection_filter_unsupported');
    const citations = result.body.citations as Row[];
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({
      number: 1,
      label: '"Alice Book" — Light on Paper, p. 12',
      url: '/reader/doc-a?chapter=c1&paragraph=p1#block-b1',
    });
    expect(state.chatCalls).toBe(1);
    expect(state.embeddingCalls).toBe(1);
    expect(state.summaryArgs).toHaveLength(1);
    expect(state.noteRetrievalCalls).toBe(0);
    expect(state.chatBodies[0].model).toBe('mock-chat');
    const messages = state.chatBodies[0].messages as Array<{ role: string; content: string }>;
    expect(messages[0].content).toContain('Use ONLY the numbered excerpts');
    expect(messages[0].content).toContain('[1] "Alice Book" — Light on Paper, page 12');
    expect(state.consumeArgs).toHaveLength(1);
    expect(state.consumeArgs[0]).toMatchObject({
      p_user_id: ALICE,
      p_workspace_id: WS,
      p_period_start: PERIOD,
      p_quota: 2,
    });
    expect(result.body.index).toMatchObject({ status: 'ready', chunkCount: 2 });
    expect((result.body.capabilities as Row).answers).toBe(true);
    expect(result.body.reranker).toBe('local');
    const timings = result.body.timings as Row;
    expect(typeof timings.chatMs).toBe('number');
    expect(typeof timings.totalMs).toBe('number');
    expect(typeof timings.embedMs).toBe('number');
  });

  it('refuses without calling the model or consuming quota on missing context', async () => {
    const state = createState({ searchRows: [] });
    seedAskState(state, 0);
    const mock = createKgMock(state);
    const result = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({
        workspaceId: WS,
        question: 'What is not indexed?',
      }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      answer: NO_ANSWER_MESSAGE,
      grounded: false,
      refusal: true,
      reason: 'no_context',
      citations: [],
      usage: { used: 0, limit: 2, remaining: 2, periodStart: PERIOD },
    });
    expect(state.chatCalls).toBe(0);
    expect(state.consumeArgs).toHaveLength(0);
    expect(state.embeddingCalls).toBe(1);
    expect(state.noteRetrievalCalls).toBe(0);
  });

  it('refuses ungrounded or invalid-only citations and unknown markers alone do not ground', async () => {
    const state = createState({
      searchRows: [searchRow()],
      chatAnswer: 'Some general chat without citations.',
    });
    seedAskState(state, 0);
    const mock = createKgMock(state);
    const uncited = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'Answer from context?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(uncited.status).toBe(200);
    expect(uncited.body).toMatchObject({
      grounded: false,
      refusal: true,
      reason: 'ungrounded',
      answer: NO_ANSWER_MESSAGE,
      citations: [],
    });
    expect(state.consumeArgs).toHaveLength(0);

    state.chatAnswer = 'Only invalid citations [9] and [0].';
    const invalid = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'Answer from context?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(invalid.body).toMatchObject({
      grounded: false,
      refusal: true,
      reason: 'ungrounded',
    });
    expect(state.consumeArgs).toHaveLength(0);
  });

  it('enforces the monthly quota before retrieval and during atomic consumption', async () => {
    const state = createState({ searchRows: [searchRow()] });
    seedAskState(state, 2);
    const mock = createKgMock(state);
    const exhausted = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'Over quota?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(exhausted.status).toBe(429);
    expect(exhausted.body.error).toBe('quota_exceeded');
    expect(exhausted.body.usage).toEqual({
      used: 2,
      limit: 2,
      remaining: 0,
      periodStart: PERIOD,
    });
    expect(state.embeddingCalls).toBe(0);
    expect(state.chatCalls).toBe(0);
    expect(state.searchArgs).toHaveLength(0);
    expect(state.consumeArgs).toHaveLength(0);

    const raceState = createState({
      searchRows: [searchRow()],
      chatAnswer: 'Grounded [1].',
      consumeResult: {
        allowed: false,
        used: 2,
        limit: 2,
        remaining: 0,
        period_start: PERIOD,
      },
    });
    seedAskState(raceState, 1);
    const raceMock = createKgMock(raceState);
    const raced = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'Race quota?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: raceMock.fetchImpl,
    });
    expect(raced.status).toBe(429);
    expect(raced.body.error).toBe('quota_exceeded');
    expect(raced.body.usage).toEqual({
      used: 2,
      limit: 2,
      remaining: 0,
      periodStart: PERIOD,
    });
    expect(raceState.consumeArgs).toHaveLength(1);
    expect(raceState.chatCalls).toBe(1);
  });

  it('maps provider errors/timeouts without consuming quota and never leaks keys', async () => {
    const state = createState({ searchRows: [searchRow()] });
    seedAskState(state, 0);
    const mock = createKgMock(state);
    state.chatError = 'error';
    const failed = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'Will fail?' }),
      config: rerankConfig,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe('provider_error');
    expect(state.consumeArgs).toHaveLength(0);
    const serializedFailure = JSON.stringify(failed.body);
    for (const secret of [
      'provider-test-key',
      'service-test-key',
      'rerank-test-key',
      'mock-rerank',
    ]) {
      expect(serializedFailure).not.toContain(secret);
    }

    state.chatError = 'timeout';
    const timedOut = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'Timeout?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(timedOut.status).toBe(504);
    expect(timedOut.body.error).toBe('provider_timeout');
    expect(state.consumeArgs).toHaveLength(0);

    state.chatError = null;
    const noKey = parseKgConfig({ ...KG_ENV, GOOSH_AI_API_KEY: '' });
    const notConfigured = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'No chat key?' }),
      config: noKey,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(notConfigured.status).toBe(503);
    expect(notConfigured.body.error).toBe('provider_not_configured');
    expect(state.consumeArgs).toHaveLength(0);

    state.chatAnswer = 'Grounded answer [1].';
    const success = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'Safe response?' }),
      config: rerankConfig,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(success.status).toBe(200);
    expect(success.body.grounded).toBe(true);
    const serializedSuccess = JSON.stringify(success.body);
    for (const secret of [
      'provider-test-key',
      'service-test-key',
      'rerank-test-key',
    ]) {
      expect(serializedSuccess).not.toContain(secret);
    }
  });

  it('enforces rate limits, workspace gating, and input validation', async () => {
    const state = createState({ searchRows: [searchRow()] });
    seedAskState(state, 0);
    const mock = createKgMock(state);

    const badQuestion = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: '   ' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(badQuestion.status).toBe(400);
    expect(badQuestion.body.error).toBe('invalid_question');
    const badWorkspace = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: 'nope', question: 'Hi?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(badWorkspace.status).toBe(400);
    expect(badWorkspace.body.error).toBe('invalid_workspace_id');
    const nonMember = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS_OTHER, question: 'Hi?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.error).toBe('workspace_forbidden');
    const syncUser = await handleKgAsk({
      authorization: CAROL_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'Hi?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(syncUser.status).toBe(403);
    expect(syncUser.body.error).toBe('ask_required');

    state.rateAllowed = false;
    const limited = await handleKgAsk({
      authorization: ALICE_AUTH,
      bodyText: JSON.stringify({ workspaceId: WS, question: 'Hi?' }),
      config,
      nowMs: NOW_MS,
      fetchImpl: mock.fetchImpl,
    });
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('rate_limited');
    expect(state.rateArgs[state.rateArgs.length - 1]).toMatchObject({
      p_action: 'ask',
      p_workspace_id: WS,
    });
  });
});
