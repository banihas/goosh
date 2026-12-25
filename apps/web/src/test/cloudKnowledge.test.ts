import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Document, StoredChapter } from '../types';
import {
  buildCloudIngestRequest,
  cloudDocumentIdHashes,
  cloudKnowledgeAvailable,
  cloudKnowledgeAvailability,
  cloudKnowledgeErrorMessage,
  cloudLocalDocumentLink,
  CloudKnowledgeException,
  createCloudKnowledgeGateway,
  parseCloudAskResponse,
  parseCloudRetrieveResponse,
  type CloudIngestRequest,
} from '../lib/cloudKnowledge';
import type { SupabaseRuntimeConfig } from '../lib/sync/config';
import { resetGooshDb } from '../lib/storage';

const CONFIG: SupabaseRuntimeConfig = {
  url: 'https://project.supabase.test',
  anonKey: 'anon-test-key',
  configured: true,
  hostedCloud: true,
  askSelfHosted: false,
};

const WORKSPACE = '11111111-1111-1111-1111-111111111111';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeNote(overrides: Partial<Document> = {}): Document {
  return {
    id: 'note-1',
    format: 'markdown',
    title: 'Margin Notes',
    author: 'Ada Reader',
    fileName: 'margin-notes.md',
    contentHash: 'note-hash',
    pageCount: 0,
    coverDataUrl: null,
    description: '',
    tags: ['notes'],
    collection: 'Research',
    createdAt: 1000,
    updatedAt: 2000,
    lastOpenedAt: null,
    listenedAt: null,
    sizeBytes: 10,
    pdfBytes: new Uint8Array([80, 68, 70]).buffer,
    toc: [],
    progressPercent: 0,
    progressChapterTitle: null,
    sample: false,
    hasLocalPdf: false,
    content: '# Margin Notes\n\nSome text about [[Field Guide]].',
    ...overrides,
  };
}

const NOTE_CHAPTERS: StoredChapter[] = [
  {
    id: 'c1',
    documentId: 'note-1',
    title: 'Margin Notes',
    orderIndex: 0,
    startPage: 0,
    paragraphs: [
      {
        id: 'p1',
        documentId: 'note-1',
        chapterId: 'c1',
        orderIndex: 0,
        kind: 'body',
        text: 'Some text about [[Field Guide]].',
        sourcePage: 0,
      },
    ],
  },
];

beforeEach(async () => {
  await resetGooshDb();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cloud knowledge availability and errors', () => {
  it('explains unconfigured, signed-out, upgrade, and self-host states', () => {
    expect(
      cloudKnowledgeAvailable({
        configured: false,
        hostedCloud: true,
        askSelfHosted: false,
        signedIn: true,
        entitlement: {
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
        },
      }),
    ).toBe(false);
    const notConfigured = cloudKnowledgeAvailability({
      configured: false,
      hostedCloud: true,
      askSelfHosted: false,
      signedIn: false,
      entitlement: null,
    });
    expect(notConfigured).toMatchObject({
      available: false,
      reason: 'not_configured',
    });
    expect(notConfigured.message).toContain('local-only');

    const signedOut = cloudKnowledgeAvailability({
      configured: true,
      hostedCloud: true,
      askSelfHosted: false,
      signedIn: false,
      entitlement: null,
    });
    expect(signedOut).toMatchObject({
      available: false,
      reason: 'signed_out',
      actionHref: '/settings?section=sync',
    });

    const syncOnly = cloudKnowledgeAvailability({
      configured: true,
      hostedCloud: true,
      askSelfHosted: false,
      signedIn: true,
      entitlement: {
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
        updatedAt: null,
      },
    });
    expect(syncOnly).toMatchObject({
      available: false,
      reason: 'upgrade',
      actionHref: '/settings?section=account',
    });
    expect(syncOnly.message).toContain('Goosh Ask');

    const selfHostDisabled = cloudKnowledgeAvailability({
      configured: true,
      hostedCloud: false,
      askSelfHosted: false,
      signedIn: true,
      entitlement: null,
    });
    expect(selfHostDisabled).toMatchObject({
      available: false,
      reason: 'self_host_disabled',
    });

    const selfHostEnabled = cloudKnowledgeAvailability({
      configured: true,
      hostedCloud: false,
      askSelfHosted: true,
      signedIn: true,
      entitlement: null,
    });
    expect(selfHostEnabled).toMatchObject({
      available: true,
      reason: 'available',
    });
  });

  it('maps structured error codes to plain-language messages', () => {
    expect(
      cloudKnowledgeErrorMessage(new CloudKnowledgeException('', 'quota_exceeded')),
    ).toContain('quota resets');
    expect(
      cloudKnowledgeErrorMessage(new CloudKnowledgeException('', 'rate_limited')),
    ).toContain('Wait a moment');
    expect(
      cloudKnowledgeErrorMessage(new CloudKnowledgeException('', 'provider_timeout')),
    ).toContain('AI provider');
    expect(
      cloudKnowledgeErrorMessage(new CloudKnowledgeException('', 'ask_required')),
    ).toContain('Goosh Ask');
    expect(
      cloudKnowledgeErrorMessage(new CloudKnowledgeException('', 'workspace_forbidden')),
    ).toContain('workspace');
    expect(
      cloudKnowledgeErrorMessage(new CloudKnowledgeException('', 'unknown_code')),
    ).toContain('Cloud Graph RAG request failed');
  });
});

describe('cloud ingest request builder', () => {
  it('sends note content and extracted chunks without original bytes or local paths', async () => {
    const note = makeNote({ fileName: '/Users/private/vault/margin-notes.md' });
    const request = await buildCloudIngestRequest(note, NOTE_CHAPTERS, WORKSPACE);
    expect(request).toMatchObject({
      workspaceId: WORKSPACE,
      documentHash: 'note-hash',
      format: 'markdown',
      title: 'Margin Notes',
      author: 'Ada Reader',
      tags: ['notes'],
      content: '# Margin Notes\n\nSome text about [[Field Guide]].',
      totalChunks: 1,
      reset: true,
      final: true,
    });
    expect(request?.chunks[0]).toMatchObject({
      chunkIndex: 0,
      chapterId: 'c1',
      paragraphId: 'p1',
      chapterTitle: 'Margin Notes',
    });
    const serialized = JSON.stringify(request);
    expect(serialized).not.toContain('PDF');
    expect(serialized).not.toContain('/Users/private');
    expect(serialized).not.toContain('pdfBytes');

    const pdf = makeNote({
      id: 'pdf-1',
      format: 'pdf',
      contentHash: 'pdf-hash',
      content: undefined,
      pdfBytes: new Uint8Array([80, 68, 70]).buffer,
    });
    const pdfRequest = await buildCloudIngestRequest(
      pdf,
      NOTE_CHAPTERS.map((chapter) => ({
        ...chapter,
        documentId: 'pdf-1',
        paragraphs: chapter.paragraphs.map((p) => ({ ...p, documentId: 'pdf-1' })),
      })),
      WORKSPACE,
    );
    expect(pdfRequest?.content).toBeUndefined();
    expect(pdfRequest && 'content' in pdfRequest).toBe(false);
    expect(pdfRequest?.documentHash).toBe('pdf-hash');
  });

  it('returns null for documents without extractable text', async () => {
    const metadataOnly = makeNote({
      format: 'pdf',
      contentHash: 'meta-hash',
      content: undefined,
      hasLocalPdf: false,
    });
    expect(await buildCloudIngestRequest(metadataOnly, [], WORKSPACE)).toBeNull();
  });

  it('maps cloud document hashes to local links or metadata-only states', () => {
    const note = makeNote();
    const pdf = makeNote({
      id: 'pdf-1',
      format: 'pdf',
      contentHash: 'pdf-hash',
      hasLocalPdf: true,
    });
    const metadataOnly = makeNote({
      id: 'pdf-meta',
      format: 'pdf',
      contentHash: 'meta-hash',
      hasLocalPdf: false,
    });
    expect(cloudLocalDocumentLink([note, pdf, metadataOnly], 'note-hash')).toEqual({
      available: true,
      href: '/note/note-1',
      reason: 'ok',
      documentId: 'note-1',
    });
    expect(
      cloudLocalDocumentLink([note, pdf, metadataOnly], 'pdf-hash', {
        chapterId: 'c1',
        paragraphId: 'p1',
      }).href,
    ).toBe('/reader/pdf-1?chapter=c1&paragraph=p1');
    expect(cloudLocalDocumentLink([note, pdf, metadataOnly], 'meta-hash')).toMatchObject({
      available: false,
      href: null,
      reason: 'metadata_only',
    });
    expect(cloudLocalDocumentLink([note], 'missing-hash')).toMatchObject({
      available: false,
      href: null,
      reason: 'missing',
    });

    const hashes = cloudDocumentIdHashes(
      [note, pdf],
      [{ id: 'col-1', name: 'Research', createdAt: 1, updatedAt: 1 }],
      [{ id: 'col-1:pdf-1', collectionId: 'col-1', documentId: 'pdf-1', addedAt: 1 }],
      { collection: 'Research' },
    );
    expect(hashes).toEqual(['note-hash', 'pdf-hash']);
  });
});

describe('cloud knowledge gateway transport', () => {
  it('invokes kg-ingest with consent, workspace, and chunks; parses status', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const headers = new Headers(init?.headers);
      calls.push({ url, body, auth: headers.get('authorization') });
      if (body.action === 'status') {
        return jsonResponse(200, {
          ok: true,
          workspaceId: WORKSPACE,
          index: {
            workspace_id: WORKSPACE,
            status: 'ready',
            index_version: 2,
            chunker_version: 1,
            embedding_model: 'cloud-embed',
            embedding_dim: 1536,
            extraction_model: 'cloud-extract',
            community_model: 'cloud-community',
            document_count: 1,
            chunk_count: 4,
            entity_count: 3,
            relation_count: 2,
            community_count: 1,
            built_at: '2026-12-24T12:00:00.000Z',
          },
          documents: [
            {
              document_hash: 'note-hash',
              format: 'markdown',
              title: 'Margin Notes',
              enabled: true,
              status: 'indexed',
              chunk_count: 4,
              consented_at: '2026-12-24T11:00:00.000Z',
              indexed_at: '2026-12-24T12:00:00.000Z',
            },
          ],
          usage: {
            used: 1,
            limit: 5,
            remaining: 4,
            periodStart: '2026-12-01',
          },
        });
      }
      if (body.action === 'delete') {
        return jsonResponse(200, {
          ok: true,
          status: 'deleted',
          documentHash: 'note-hash',
          removed: true,
        });
      }
      return jsonResponse(200, {
        ok: true,
        status: 'indexed',
        documentHash: 'note-hash',
        chunkCount: 1,
        embeddedChunks: 1,
        entityCount: 2,
        relationCount: 1,
        communityCount: 1,
        skipped: false,
        indexedAt: '2026-12-24T12:00:00.000Z',
        warnings: ['extraction_fallback'],
        document: {
          documentHash: 'note-hash',
          format: 'markdown',
          title: 'Margin Notes',
          author: 'Ada Reader',
          tags: ['notes'],
          status: 'indexed',
          enabled: true,
          chunkCount: 1,
          consentedAt: '2026-12-24T11:00:00.000Z',
          indexedAt: '2026-12-24T12:00:00.000Z',
          error: null,
        },
      });
    });
    const gateway = createCloudKnowledgeGateway({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConfig: () => CONFIG,
      getSessionToken: async () => 'token-123',
      ensureWorkspace: async () => WORKSPACE,
    });

    const status = await gateway.status(WORKSPACE);
    expect(status.index).toMatchObject({
      workspaceId: WORKSPACE,
      status: 'ready',
      indexVersion: 2,
      embeddingModel: 'cloud-embed',
      chunkCount: 4,
      entityCount: 3,
      communityCount: 1,
    });
    expect(status.documents[0]).toMatchObject({
      documentHash: 'note-hash',
      format: 'markdown',
      status: 'indexed',
      chunkCount: 4,
    });
    expect(status.usage).toMatchObject({ used: 1, limit: 5, remaining: 4 });

    const request: CloudIngestRequest = {
      workspaceId: WORKSPACE,
      documentHash: 'note-hash',
      format: 'markdown',
      title: 'Margin Notes',
      author: 'Ada Reader',
      tags: ['notes'],
      contentHash: 'overall-hash',
      content: '# Margin Notes',
      chunks: [
        {
          chunkIndex: 0,
          content: 'Some text about Field Guide.',
          contentHash: 'chunk-hash',
          tokenCount: 6,
          chapterId: 'c1',
          chapterTitle: 'Margin Notes',
          paragraphId: 'p1',
        },
      ],
      totalChunks: 1,
      reset: true,
      final: true,
    };
    const ingest = await gateway.ingest(request);
    expect(ingest).toMatchObject({
      status: 'indexed',
      documentHash: 'note-hash',
      chunkCount: 1,
      entityCount: 2,
      communityCount: 1,
      skipped: false,
      warnings: ['extraction_fallback'],
    });
    expect(ingest.document?.status).toBe('indexed');

    const removed = await gateway.remove(WORKSPACE, 'note-hash');
    expect(removed).toMatchObject({ status: 'deleted', removed: true });

    const ingestCall = calls[1];
    expect(ingestCall.url).toBe('https://project.supabase.test/functions/v1/kg-ingest');
    expect(ingestCall.auth).toBe('Bearer token-123');
    expect(ingestCall.body).toMatchObject({
      action: 'index',
      consent: true,
      workspaceId: WORKSPACE,
      documentHash: 'note-hash',
      format: 'markdown',
      contentHash: 'overall-hash',
      content: '# Margin Notes',
      totalChunks: 1,
    });
    expect(calls[2].body).toMatchObject({
      action: 'delete',
      workspaceId: WORKSPACE,
      documentHash: 'note-hash',
    });
  });

  it('maps edge error bodies to exceptions with usage and code', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(429, {
        error: 'quota_exceeded',
        usage: { used: 5, limit: 5, remaining: 0, periodStart: '2026-12-01' },
      }),
    );
    const gateway = createCloudKnowledgeGateway({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConfig: () => CONFIG,
      getSessionToken: async () => 'token-123',
      ensureWorkspace: async () => WORKSPACE,
    });
    await expect(
      gateway.ask({
        workspaceId: WORKSPACE,
        question: 'What is this about?',
        mode: 'local',
      }),
    ).rejects.toMatchObject({
      name: 'CloudKnowledgeException',
      code: 'quota_exceeded',
      status: 429,
      usage: { used: 5, limit: 5, remaining: 0, periodStart: '2026-12-01' },
    });

    const network = createCloudKnowledgeGateway({
      fetchImpl: (async () => {
        throw new TypeError('offline');
      }) as unknown as typeof fetch,
      getConfig: () => CONFIG,
      getSessionToken: async () => 'token-123',
      ensureWorkspace: async () => WORKSPACE,
    });
    await expect(network.status(WORKSPACE)).rejects.toMatchObject({
      code: 'network_error',
    });

    const unauthorized = createCloudKnowledgeGateway({
      fetchImpl: (async () =>
        jsonResponse(401, { error: 'unauthorized' })) as unknown as typeof fetch,
      getConfig: () => CONFIG,
      getSessionToken: async () => null,
      ensureWorkspace: async () => WORKSPACE,
    });
    await expect(unauthorized.status(WORKSPACE)).rejects.toMatchObject({
      code: 'unauthorized',
      status: 401,
    });
  });

  it('parses retrieve and ask responses including citations, communities, and warnings', async () => {
    const retrieveRaw = {
      ok: true,
      query: 'quiet margin',
      mode: 'global',
      results: [
        {
          chunkId: 'chunk-1',
          documentHash: 'note-hash',
          title: 'Margin Notes',
          format: 'markdown',
          tags: ['notes'],
          chapterId: 'c1',
          chapterTitle: 'Margin Notes',
          paragraphId: 'p1',
          blockId: 'b1',
          pageStart: 2,
          pageEnd: 3,
          section: 'Margin Notes',
          snippet: 'A passage about the quiet margin.',
          score: 0.9,
          rrfScore: 0.4,
          signals: {
            lexicalRank: 1,
            vectorRank: 2,
            graphRank: 3,
            communityRank: 1,
            lexicalScore: 1,
            vectorScore: 0.8,
            graphScore: 0.6,
            communityScore: 0.5,
          },
          anchor: { documentHash: 'note-hash', chapterId: 'c1', paragraphId: 'p1', page: 2 },
          url: '/reader/note-hash?chapter=c1&paragraph=p1',
        },
      ],
      relatedEntities: [
        {
          id: 'entity-1',
          name: 'Quiet Margin',
          kind: 'concept',
          score: 0.8,
          occurrences: 2,
          documentHashes: ['note-hash'],
        },
      ],
      relations: [
        {
          id: 'rel-1',
          fromEntityId: 'entity-1',
          fromEntityName: 'Quiet Margin',
          toEntityId: 'entity-2',
          toEntityName: 'Paper',
          kind: 'related_to',
          weight: 0.7,
          evidence: [
            {
              chunkId: 'chunk-1',
              documentHash: 'note-hash',
              snippet: 'Evidence snippet',
              anchor: { documentHash: 'note-hash', chapterId: 'c1', paragraphId: 'p1', page: 2 },
            },
          ],
        },
      ],
      communities: [
        {
          id: 'community-1',
          level: 0,
          title: 'Paper & Light',
          summary: 'A community summary.',
          memberCount: 3,
          score: 0.5,
          model: 'cloud-community',
          modelVersion: 'v1',
        },
      ],
      graphPaths: [
        {
          id: 'path-1',
          seedEntityId: 'entity-1',
          seedName: 'Quiet Margin',
          entities: [
            { id: 'entity-1', name: 'Quiet Margin', kind: 'concept' },
            { id: 'entity-2', name: 'Paper', kind: 'concept' },
          ],
          relations: [
            {
              id: 'rel-1',
              kind: 'related_to',
              label: 'related to',
              fromEntityId: 'entity-1',
              toEntityId: 'entity-2',
              fromName: 'Quiet Margin',
              toName: 'Paper',
              evidence: [],
            },
          ],
        },
      ],
      capabilities: {
        lexical: true,
        vector: true,
        graph: true,
        community: true,
        rerank: false,
        answers: true,
      },
      warnings: ['reranker_fallback'],
      index: {
        workspaceId: WORKSPACE,
        status: 'ready',
        indexVersion: 2,
        chunkerVersion: 1,
        embeddingModel: 'cloud-embed',
        embeddingDim: 1536,
        extractionModel: 'cloud-extract',
        communityModel: 'cloud-community',
        rerankerModel: '',
        documentCount: 1,
        chunkCount: 4,
        entityCount: 3,
        relationCount: 2,
        communityCount: 1,
        builtAt: '2026-12-24T12:00:00.000Z',
        updatedAt: '2026-12-24T12:00:00.000Z',
      },
      usage: { used: 1, limit: 5, remaining: 4, periodStart: '2026-12-01' },
      timings: { totalMs: 42, embeddingMs: 5, retrievalMs: 12, rerankMs: 0 },
      reranker: 'local',
    };
    const parsed = parseCloudRetrieveResponse(retrieveRaw);
    expect(parsed.results[0]).toMatchObject({
      chunkId: 'chunk-1',
      documentHash: 'note-hash',
      title: 'Margin Notes',
      signals: {
        lexicalRank: 1,
        vectorRank: 2,
        graphRank: 3,
        communityRank: 1,
      },
    });
    expect(parsed.relatedEntities[0]).toMatchObject({
      name: 'Quiet Margin',
      documentHashes: ['note-hash'],
    });
    expect(parsed.relations[0].evidence[0].snippet).toBe('Evidence snippet');
    expect(parsed.communities[0].summary).toBe('A community summary.');
    expect(parsed.graphPaths[0].relations[0].toName).toBe('Paper');
    expect(parsed.mode).toBe('global');
    expect(parsed.warnings).toEqual(['reranker_fallback']);
    expect(parsed.reranker).toBe('local');
    expect(parsed.usage).toMatchObject({ remaining: 4 });

    const ask = parseCloudAskResponse({
      ok: true,
      answer: 'The margin stays quiet [1] and unknown [9].',
      grounded: true,
      refusal: false,
      citations: [
        {
          number: 1,
          label: '"Margin Notes" — p. 2',
          documentHash: 'note-hash',
          title: 'Margin Notes',
          format: 'markdown',
          chapterId: 'c1',
          paragraphId: 'p1',
          page: 2,
          anchor: { documentHash: 'note-hash', chapterId: 'c1', paragraphId: 'p1', page: 2 },
          url: '/reader/note-hash?chapter=c1&paragraph=p1',
        },
      ],
      usage: { used: 2, limit: 5, remaining: 3, periodStart: '2026-12-01' },
      mode: 'global',
      timings: { totalMs: 30, embeddingMs: 4, retrievalMs: 10, providerMs: 16 },
      capabilities: { lexical: true, vector: true, graph: true, community: true, rerank: false, answers: true },
      warnings: [],
    });
    expect(ask.answer).toContain('[9]');
    expect(ask.citations).toHaveLength(1);
    expect(ask.citations[0]).toMatchObject({
      number: 1,
      documentHash: 'note-hash',
      title: 'Margin Notes',
    });
    expect(ask.usage).toMatchObject({ used: 2, remaining: 3 });
    expect(ask.mode).toBe('global');
    expect(ask.capabilities?.community).toBe(true);
  });

  it('normalizes edge handler shapes (nested ranks/scores, step paths, relations without ids, meta and chat timings)', () => {
    const retrieve = parseCloudRetrieveResponse({
      ok: true,
      query: 'quiet margin',
      mode: 'global',
      results: [
        {
          chunkId: 'chunk-edge',
          documentHash: 'note-hash',
          title: 'Margin Notes',
          format: 'markdown',
          tags: ['notes'],
          chunkIndex: 0,
          snippet: 'Quiet margins.',
          score: 0.4,
          rrfScore: 0.4,
          ranks: { lexical: 1, vector: 2, graph: 1, community: null },
          scores: { lexical: 1, vector: 0.8, graph: 0.7, community: 0 },
          signals: { lexical: 0.4, vector: 0.3, graph: 0.2, community: 0 },
          chapterId: 'c1',
          chapterTitle: 'Margin Notes',
          paragraphId: 'p1',
          blockId: null,
          pageStart: null,
          pageEnd: null,
          section: 'Margin Notes',
          anchor: { documentHash: 'note-hash', chapterId: 'c1', paragraphId: 'p1', pageStart: null },
          url: '/reader/note-hash?chapter=c1&paragraph=p1',
        },
      ],
      relatedEntities: [{ id: null, name: 'Quiet Margin', kind: 'concept', score: 0.75 }],
      relations: [
        {
          fromEntityId: 'entity-1',
          fromEntityName: 'Quiet Margin',
          toEntityId: 'entity-2',
          toEntityName: 'Paper',
          kind: 'related_to',
          weight: 0.65,
        },
      ],
      graphPaths: [
        {
          chunkId: 'chunk-edge',
          documentHash: 'note-hash',
          seedEntityId: 'entity-1',
          seedEntityName: 'Quiet Margin',
          steps: [
            {
              fromEntityId: 'entity-1',
              fromEntityName: 'Quiet Margin',
              toEntityId: 'entity-2',
              toEntityName: 'Paper',
              kind: 'related_to',
              weight: 0.65,
            },
          ],
        },
      ],
      communities: [
        {
          id: null,
          level: null,
          title: 'Paper & Light',
          summary: 'Community summary.',
          memberCount: null,
          score: 0.5,
          model: 'cloud-community',
          modelVersion: 'v1',
        },
      ],
      capabilities: {
        lexical: true,
        vector: true,
        graph: true,
        community: true,
        answers: true,
        rerank: true,
      },
      reranker: 'provider',
      warnings: [],
      timings: { embedMs: 7, retrieveMs: 11, rerankMs: 2, totalMs: 20 },
      index: {
        workspaceId: WORKSPACE,
        status: 'ready',
        indexVersion: 1,
        chunkerVersion: 1,
        embeddingModel: 'cloud-embed',
        embeddingDim: 1536,
        extractionModel: 'cloud-extract',
        communityModel: 'cloud-community',
        rerankerModel: 'cloud-rerank',
        status2: 'ignored',
        documentCount: 1,
        chunkCount: 1,
        entityCount: 2,
        relationCount: 1,
        communityCount: 1,
        builtAt: '2026-12-24T12:00:00.000Z',
        updatedAt: null,
        error: null,
      },
      usage: { used: 2, limit: 10, remaining: 8, periodStart: '2026-12-01' },
    });
    expect(retrieve.results[0].signals).toEqual({
      lexicalRank: 1,
      vectorRank: 2,
      graphRank: 1,
      communityRank: null,
      lexicalScore: 1,
      vectorScore: 0.8,
      graphScore: 0.7,
      communityScore: 0,
    });
    expect(retrieve.relatedEntities[0].id).toBe('Quiet Margin');
    expect(retrieve.relations[0]).toMatchObject({
      fromEntityName: 'Quiet Margin',
      toEntityName: 'Paper',
      kind: 'related_to',
    });
    expect(retrieve.relations[0].id).toContain('related_to');
    expect(retrieve.graphPaths[0].relations).toHaveLength(1);
    expect(retrieve.graphPaths[0].entities.map((entity) => entity.name)).toEqual([
      'Quiet Margin',
      'Paper',
    ]);
    expect(retrieve.communities[0].id).toContain('Paper & Light');
    expect(retrieve.timings).toMatchObject({
      embeddingMs: 7,
      retrievalMs: 11,
      rerankMs: 2,
      totalMs: 20,
    });
    expect(retrieve.index).toMatchObject({
      workspaceId: WORKSPACE,
      embeddingModel: 'cloud-embed',
      rerankerModel: 'cloud-rerank',
    });

    const ask = parseCloudAskResponse({
      ok: true,
      answer: 'Grounded [1].',
      grounded: true,
      refusal: false,
      citations: [
        {
          number: 1,
          label: '"Margin Notes" — Margin Notes',
          documentHash: 'note-hash',
          title: 'Margin Notes',
          format: 'markdown',
          chapterId: 'c1',
          paragraphId: 'p1',
          blockId: null,
          page: null,
          section: 'Margin Notes',
          anchor: { documentHash: 'note-hash', chapterId: 'c1', paragraphId: 'p1' },
          url: '/reader/note-hash?chapter=c1&paragraph=p1',
        },
      ],
      usage: { used: 3, limit: 10, remaining: 7, periodStart: '2026-12-01' },
      mode: 'global',
      timings: { totalMs: 33, embedMs: 5, retrieveMs: 9, rerankMs: 1, chatMs: 12 },
      index: { workspaceId: WORKSPACE, status: 'ready', embeddingModel: 'cloud-embed' },
      capabilities: {
        lexical: true,
        vector: true,
        graph: true,
        community: true,
        answers: true,
        rerank: true,
      },
      warnings: [],
    });
    expect(ask.timings).toMatchObject({
      totalMs: 33,
      embeddingMs: 5,
      retrievalMs: 9,
      providerMs: 12,
    });
    expect(ask.citations[0].format).toBe('markdown');
  });
});
