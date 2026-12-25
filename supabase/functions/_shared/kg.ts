// Shared Goosh Graph RAG configuration and pure helpers: sanitization,
// deterministic embeddings, RRF fusion, community detection, extraction
// prompts/parsers, canonicalization, context/citation formatting, and rerank.
//
// Runs in Supabase Edge Functions (Deno) and in the Vitest mock suite (Node):
// only Web APIs and the sibling rag.ts helpers are used. Never import this
// module into client code: it reads provider API keys.

import {
  RagProviderError,
  formatCitationLabel,
  parseRagConfig,
  type ChatMessage,
  type RagConfig,
} from './rag.ts';

export const KG_FORMATS = [
  'pdf',
  'epub',
  'markdown',
  'html',
  'docx',
  'text',
  'image',
] as const;

export type KgFormat = (typeof KG_FORMATS)[number];

export interface KgRrfWeights {
  lexical: number;
  vector: number;
  graph: number;
  community: number;
}

export interface KgConfig extends RagConfig {
  extractionModel: string;
  communityModel: string;
  rerankModel: string;
  rerankBaseUrl: string;
  rerankApiKey: string;
  monthlyQuestionQuota: number;
  maxEntities: number;
  maxRelations: number;
  maxEvidence: number;
  maxCommunities: number;
  maxCommunitySummaryChars: number;
  maxContextTokens: number;
  maxPerDocument: number;
  rrfK: number;
  rrfWeights: KgRrfWeights;
  rerankTopN: number;
  ingestRateLimit: number;
  ingestRateWindowSeconds: number;
  retrieveRateLimit: number;
  retrieveRateWindowSeconds: number;
  askRateLimit: number;
  askRateWindowSeconds: number;
  removeRateLimit: number;
  removeRateWindowSeconds: number;
}

function envString(env: Record<string, string | undefined>, key: string): string {
  return (env[key] ?? '').trim();
}

function envPositiveInt(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const raw = Number(envString(env, key));
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(Math.floor(raw), max);
}

function envNonNegativeNumber(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
): number {
  const rawText = envString(env, key);
  if (!rawText) return fallback;
  const raw = Number(rawText);
  if (!Number.isFinite(raw) || raw < 0) return fallback;
  return raw;
}

export function parseKgConfig(
  env: Record<string, string | undefined>,
): KgConfig {
  const base = parseRagConfig(env);
  const extractionModel =
    envString(env, 'GOOSH_KG_EXTRACTION_MODEL') || base.chatModel;
  const communityModel =
    envString(env, 'GOOSH_KG_COMMUNITY_MODEL') || base.chatModel;
  const rerankModel = envString(env, 'GOOSH_KG_RERANK_MODEL');
  return {
    ...base,
    extractionModel,
    communityModel,
    rerankModel,
    rerankBaseUrl: (
      envString(env, 'GOOSH_KG_RERANK_BASE_URL') || base.aiBaseUrl
    ).replace(/\/+$/, ''),
    rerankApiKey: envString(env, 'GOOSH_KG_RERANK_API_KEY') || base.aiApiKey,
    monthlyQuestionQuota: envPositiveInt(
      env,
      'GOOSH_KG_MONTHLY_QUESTION_QUOTA',
      base.monthlyQuestionQuota,
    ),
    maxEntities: envPositiveInt(env, 'GOOSH_KG_MAX_ENTITIES', 80, 1000),
    maxRelations: envPositiveInt(env, 'GOOSH_KG_MAX_RELATIONS', 120, 2000),
    maxEvidence: envPositiveInt(env, 'GOOSH_KG_MAX_EVIDENCE', 240, 5000),
    maxCommunities: envPositiveInt(env, 'GOOSH_KG_MAX_COMMUNITIES', 24, 200),
    maxCommunitySummaryChars: envPositiveInt(
      env,
      'GOOSH_KG_MAX_COMMUNITY_SUMMARY_CHARS',
      1200,
      8000,
    ),
    maxContextTokens: envPositiveInt(
      env,
      'GOOSH_KG_MAX_CONTEXT_TOKENS',
      base.maxContextTokens,
      12000,
    ),
    maxPerDocument: envPositiveInt(env, 'GOOSH_KG_MAX_PER_DOCUMENT', 3, 50),
    rrfK: envPositiveInt(env, 'GOOSH_KG_RRF_K', 60, 1000),
    rrfWeights: {
      lexical: envNonNegativeNumber(env, 'GOOSH_KG_RRF_LEXICAL', 1),
      vector: envNonNegativeNumber(env, 'GOOSH_KG_RRF_VECTOR', 1),
      graph: envNonNegativeNumber(env, 'GOOSH_KG_RRF_GRAPH', 0.85),
      community: envNonNegativeNumber(env, 'GOOSH_KG_RRF_COMMUNITY', 0.6),
    },
    rerankTopN: envPositiveInt(env, 'GOOSH_KG_RERANK_TOP_N', 12, 50),
    ingestRateLimit: envPositiveInt(env, 'GOOSH_KG_INGEST_RATE_LIMIT', 20, 10000),
    ingestRateWindowSeconds: envPositiveInt(
      env,
      'GOOSH_KG_INGEST_RATE_WINDOW_SECONDS',
      60,
      86400,
    ),
    retrieveRateLimit: envPositiveInt(env, 'GOOSH_KG_RETRIEVE_RATE_LIMIT', 60, 10000),
    retrieveRateWindowSeconds: envPositiveInt(
      env,
      'GOOSH_KG_RETRIEVE_RATE_WINDOW_SECONDS',
      60,
      86400,
    ),
    askRateLimit: envPositiveInt(env, 'GOOSH_KG_ASK_RATE_LIMIT', 20, 10000),
    askRateWindowSeconds: envPositiveInt(
      env,
      'GOOSH_KG_ASK_RATE_WINDOW_SECONDS',
      60,
      86400,
    ),
    removeRateLimit: envPositiveInt(env, 'GOOSH_KG_REMOVE_RATE_LIMIT', 20, 10000),
    removeRateWindowSeconds: envPositiveInt(
      env,
      'GOOSH_KG_REMOVE_RATE_WINDOW_SECONDS',
      60,
      86400,
    ),
  };
}

// ---------------------------------------------------------------------------
// Text safety, normalization, and deterministic embeddings
// ---------------------------------------------------------------------------

export function sanitizeText(raw: unknown, max = 500): string {
  if (typeof raw !== 'string' || max <= 0) return '';
  let text = raw
    .replace(/<\s*(script|style|noscript)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  let previous = '';
  while (previous !== text) {
    previous = text;
    text = text.replace(/<\/?[A-Za-z][^>]*>/g, ' ');
  }
  text = text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\u2028|\u2029/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > max) text = text.slice(0, max).trimEnd();
  return text;
}

export function safeQueryText(raw: unknown, max = 500): string {
  if (typeof raw !== 'string') return '';
  const limit = Math.max(1, Math.min(500, Math.floor(max) || 500));
  const cleaned = raw
    .replace(/<\s*(script|style|noscript)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > limit ? cleaned.slice(0, limit).trim() : cleaned;
}

export function normalizeEntityKey(name: unknown): string {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
    .trim();
}

export function normalizeRelationKind(raw: unknown): string {
  if (typeof raw !== 'string') return 'related_to';
  let value = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!value || !/^[a-z]/.test(value)) return 'related_to';
  value = value.slice(0, 40).replace(/_+$/g, '');
  return value || 'related_to';
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function hashEmbeddingTokens(text: string): string[] {
  const tokens: string[] = [];
  const normalized = text.toLowerCase().normalize('NFKC');
  const pattern = /[\p{L}\p{N}]+/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(normalized)) !== null) {
    tokens.push(match[0]);
  }
  return tokens;
}

export function hashEmbedding(text: string, dim = 1536): number[] {
  const size = Math.max(1, Math.floor(dim) || 1);
  const vector = new Array<number>(size).fill(0);
  const tokens = hashEmbeddingTokens(typeof text === 'string' ? text : '');
  if (tokens.length === 0) return vector;
  for (const token of tokens) {
    const hash = fnv1a(token);
    const index = hash % size;
    const sign = (hash >>> 16) & 1 ? 1 : -1;
    vector[index] += sign;
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (norm === 0) {
    vector[fnv1a(tokens.join(' ')) % size] = 1;
    return vector;
  }
  return vector.map((value) => value / norm);
}

function stableHash(text: string): string {
  const first = fnv1a(text);
  const second = fnv1a(`${text}#salt`);
  return `${first.toString(16).padStart(8, '0')}${second
    .toString(16)
    .padStart(8, '0')}`;
}

// ---------------------------------------------------------------------------
// Weighted Reciprocal Rank Fusion
// ---------------------------------------------------------------------------

export interface KgMatchedEntity {
  id?: string;
  name?: string;
  displayName?: string;
  kind?: string;
  score?: number;
}

export interface KgGraphStep {
  fromEntityId?: string;
  fromEntityName?: string;
  toEntityId?: string;
  toEntityName?: string;
  kind?: string;
  weight?: number;
}

export interface KgCandidate {
  chunkId: string;
  documentHash: string;
  title: string;
  format?: string;
  tags?: string[];
  chunkIndex?: number;
  content: string;
  contentHash?: string;
  tokenCount?: number;
  chapterId?: string | null;
  chapterTitle?: string | null;
  paragraphId?: string | null;
  blockId?: string | null;
  pageStart?: number | null;
  pageEnd?: number | null;
  section?: string | null;
  anchor?: Record<string, unknown>;
  lexicalRank?: number | null;
  vectorRank?: number | null;
  graphRank?: number | null;
  communityRank?: number | null;
  lexicalScore?: number;
  vectorScore?: number;
  graphScore?: number;
  communityScore?: number;
  matchedEntities?: KgMatchedEntity[];
  graphPath?: KgGraphStep[];
  communityId?: string | null;
  communityTitle?: string | null;
  communitySummary?: string | null;
}

export interface KgSignalContributions {
  lexical: number;
  vector: number;
  graph: number;
  community: number;
}

export interface KgFusedCandidate extends KgCandidate {
  rrfScore: number;
  signals: KgSignalContributions;
  rerankScore?: number;
}

export interface KgRrfOptions {
  k?: number;
  weights?: Partial<KgRrfWeights>;
  limit?: number;
  maxPerDocument?: number;
  maxContextChars?: number;
}

export interface KgRrfResult {
  items: KgFusedCandidate[];
  dropped: {
    perDocument: number;
    contextChars: number;
    limit: number;
  };
  considered: number;
}

const KG_SIGNALS = ['lexical', 'vector', 'graph', 'community'] as const;

function validRank(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : null;
}

export function rrfFuse(
  candidates: KgCandidate[],
  options: KgRrfOptions = {},
): KgRrfResult {
  const k = Math.max(1, Math.floor(options.k ?? 60));
  const weights: KgRrfWeights = {
    lexical: options.weights?.lexical ?? 1,
    vector: options.weights?.vector ?? 1,
    graph: options.weights?.graph ?? 0.85,
    community: options.weights?.community ?? 0.6,
  };
  const limit = Math.max(1, Math.floor(options.limit ?? 12));
  const maxPerDocument = Math.max(
    1,
    Math.floor(options.maxPerDocument ?? 3),
  );
  const maxContextChars = Math.max(0, Math.floor(options.maxContextChars ?? 0));

  const unique = new Map<string, KgCandidate>();
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const key =
      candidate.chunkId ||
      `${candidate.documentHash}:${candidate.contentHash ?? candidate.chunkIndex ?? ''}`;
    if (!key) continue;
    if (!unique.has(key)) {
      unique.set(key, candidate);
      continue;
    }
    const existing = unique.get(key) as KgCandidate;
    const merged: KgCandidate = { ...existing };
    for (const signal of KG_SIGNALS) {
      const rankKey = `${signal}Rank` as const;
      const a = validRank(existing[rankKey]);
      const b = validRank(candidate[rankKey]);
      if (b !== null && (a === null || b < a)) merged[rankKey] = b;
      const scoreKey = `${signal}Score` as const;
      const aScore = existing[scoreKey];
      const bScore = candidate[scoreKey];
      if (
        typeof bScore === 'number' &&
        Number.isFinite(bScore) &&
        (typeof aScore !== 'number' || !Number.isFinite(aScore) || bScore > aScore)
      ) {
        merged[scoreKey] = bScore;
      }
    }
    if (
      (!merged.graphPath || merged.graphPath.length === 0) &&
      candidate.graphPath &&
      candidate.graphPath.length > 0
    ) {
      merged.graphPath = candidate.graphPath;
    }
    if (
      (!merged.matchedEntities || merged.matchedEntities.length === 0) &&
      candidate.matchedEntities &&
      candidate.matchedEntities.length > 0
    ) {
      merged.matchedEntities = candidate.matchedEntities;
    }
    unique.set(key, merged);
  }

  const scored: KgFusedCandidate[] = [];
  for (const [key, candidate] of unique) {
    const signals: KgSignalContributions = {
      lexical: 0,
      vector: 0,
      graph: 0,
      community: 0,
    };
    let rrfScore = 0;
    for (const signal of KG_SIGNALS) {
      const rank = validRank(candidate[`${signal}Rank`]);
      if (rank === null) continue;
      const contribution = weights[signal] / (k + rank);
      signals[signal] = contribution;
      rrfScore += contribution;
    }
    scored.push({ ...candidate, chunkId: candidate.chunkId || key, rrfScore, signals });
  }

  scored.sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
    return a.chunkId.localeCompare(b.chunkId);
  });

  const dropped = { perDocument: 0, contextChars: 0, limit: 0 };
  const perDocumentCounts = new Map<string, number>();
  const capped: KgFusedCandidate[] = [];
  let usedChars = 0;
  for (const item of scored) {
    const docKey = item.documentHash || '';
    const docCount = perDocumentCounts.get(docKey) ?? 0;
    if (docCount >= maxPerDocument) {
      dropped.perDocument += 1;
      continue;
    }
    const contentChars = typeof item.content === 'string' ? item.content.length : 0;
    if (
      maxContextChars > 0 &&
      capped.length > 0 &&
      usedChars + contentChars > maxContextChars
    ) {
      dropped.contextChars += 1;
      continue;
    }
    perDocumentCounts.set(docKey, docCount + 1);
    usedChars += contentChars;
    capped.push(item);
  }
  const items = capped.slice(0, limit);
  dropped.limit = Math.max(0, capped.length - items.length);
  return { items, dropped, considered: unique.size };
}

// ---------------------------------------------------------------------------
// Communities
// ---------------------------------------------------------------------------

export interface KgCommunityEntity {
  id?: string;
  name?: string;
  displayName?: string;
  normalizedName?: string;
  kind?: string;
  description?: string | null;
  aliases?: string[];
}

export interface KgCommunityRelation {
  fromEntityId?: string;
  toEntityId?: string;
  from?: string;
  to?: string;
  kind?: string;
  weight?: number;
}

export interface KgCommunity {
  key: string;
  level: number;
  title: string;
  entityIds: string[];
}

export interface KgCommunityOptions {
  maxLevels?: number;
  maxCommunities?: number;
}

function communityTitle(
  entityIds: string[],
  entityById: Map<string, KgCommunityEntity>,
): string {
  const names = entityIds
    .map((id) => {
      const entity = entityById.get(id);
      const raw = entity
        ? entity.displayName || entity.name || entity.normalizedName || id
        : id;
      return sanitizeText(raw, 80);
    })
    .filter(Boolean)
    .slice(0, 3);
  if (names.length === 0) return 'Community';
  const title = names.join(', ');
  return title.length > 160 ? title.slice(0, 160).trimEnd() : title;
}

export function detectCommunities(
  entities: KgCommunityEntity[],
  relations: KgCommunityRelation[],
  options: KgCommunityOptions = {},
): KgCommunity[] {
  const maxLevels = Math.max(1, Math.floor(options.maxLevels ?? 2));
  const maxCommunities = Math.max(1, Math.floor(options.maxCommunities ?? 24));
  const entityById = new Map<string, KgCommunityEntity>();
  for (const entity of entities) {
    if (!entity || typeof entity.id !== 'string' || !entity.id) continue;
    if (!entityById.has(entity.id)) entityById.set(entity.id, entity);
  }
  const ids = Array.from(entityById.keys()).sort();
  if (ids.length === 0) return [];

  const neighborWeights = new Map<string, Map<string, number>>();
  for (const id of ids) neighborWeights.set(id, new Map());
  for (const relation of relations) {
    const from = relation.fromEntityId || relation.from || '';
    const to = relation.toEntityId || relation.to || '';
    if (!from || !to || from === to) continue;
    if (!entityById.has(from) || !entityById.has(to)) continue;
    const weight =
      typeof relation.weight === 'number' &&
      Number.isFinite(relation.weight) &&
      relation.weight >= 0
        ? relation.weight
        : 1;
    if (weight === 0) continue;
    const fromNeighbors = neighborWeights.get(from) as Map<string, number>;
    fromNeighbors.set(to, (fromNeighbors.get(to) ?? 0) + weight);
    const toNeighbors = neighborWeights.get(to) as Map<string, number>;
    toNeighbors.set(from, (toNeighbors.get(from) ?? 0) + weight);
  }

  const components: string[][] = [];
  const seen = new Set<string>();
  for (const start of ids) {
    if (seen.has(start)) continue;
    const queue = [start];
    const component: string[] = [];
    seen.add(start);
    while (queue.length > 0) {
      const current = queue.shift() as string;
      component.push(current);
      const neighbors = Array.from(neighborWeights.get(current)?.keys() ?? []).sort();
      for (const neighbor of neighbors) {
        if (!seen.has(neighbor)) {
          seen.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
    component.sort();
    components.push(component);
  }

  const level0: KgCommunity[] = components.map((entityIds) => ({
    key: `c0-${stableHash(entityIds.join('|'))}`,
    level: 0,
    title: communityTitle(entityIds, entityById),
    entityIds,
  }));

  const level1: KgCommunity[] = [];
  if (maxLevels >= 2 && ids.length > 1) {
    const labels = new Map<string, string>();
    for (const id of ids) labels.set(id, id);
    const maxPasses = Math.min(12, ids.length);
    for (let pass = 0; pass < maxPasses; pass += 1) {
      let changed = false;
      for (const id of ids) {
        const neighbors = neighborWeights.get(id);
        if (!neighbors || neighbors.size === 0) continue;
        const votes = new Map<string, number>();
        for (const [neighbor, weight] of neighbors) {
          const label = labels.get(neighbor) ?? neighbor;
          votes.set(label, (votes.get(label) ?? 0) + weight);
        }
        let bestLabel = labels.get(id) as string;
        let bestWeight = -1;
        for (const [label, weight] of votes) {
          if (
            weight > bestWeight ||
            (weight === bestWeight && label < bestLabel)
          ) {
            bestLabel = label;
            bestWeight = weight;
          }
        }
        if (bestLabel !== labels.get(id)) {
          labels.set(id, bestLabel);
          changed = true;
        }
      }
      if (!changed) break;
    }
    const groups = new Map<string, string[]>();
    for (const id of ids) {
      const label = labels.get(id) ?? id;
      const group = groups.get(label) ?? [];
      group.push(id);
      groups.set(label, group);
    }
    for (const group of groups.values()) {
      const entityIds = group.sort();
      level1.push({
        key: `c1-${stableHash(entityIds.join('|'))}`,
        level: 1,
        title: communityTitle(entityIds, entityById),
        entityIds,
      });
    }
  }

  const sortCommunities = (list: KgCommunity[]): KgCommunity[] =>
    list.sort((a, b) => {
      if (b.entityIds.length !== a.entityIds.length) {
        return b.entityIds.length - a.entityIds.length;
      }
      return a.key.localeCompare(b.key);
    });
  sortCommunities(level0);
  sortCommunities(level1);
  const combined: KgCommunity[] = [];
  if (maxLevels >= 2) {
    // Interleave levels in bounded output while keeping level 0 first when capped.
    const maxPerLevel = maxCommunities;
    combined.push(...level0.slice(0, maxPerLevel));
    combined.push(...level1.slice(0, Math.max(0, maxCommunities - combined.length)));
  } else {
    combined.push(...level0.slice(0, maxCommunities));
  }
  return combined.slice(0, maxCommunities).sort((a, b) => {
    if (a.level !== b.level) return a.level - b.level;
    if (b.entityIds.length !== a.entityIds.length) {
      return b.entityIds.length - a.entityIds.length;
    }
    return a.key.localeCompare(b.key);
  });
}

// ---------------------------------------------------------------------------
// Deterministic + LLM knowledge extraction
// ---------------------------------------------------------------------------

export interface KgExtractedMention {
  chunkIndex: number;
  snippet: string;
}

export interface KgExtractedEntity {
  name: string;
  normalizedName: string;
  kind: string;
  aliases: string[];
  description: string;
  mentionCount: number;
  mentions: KgExtractedMention[];
}

export interface KgExtractedRelation {
  from: string;
  to: string;
  kind: string;
  weight: number;
  evidence: KgExtractedMention[];
}

export interface KgExtraction {
  entities: KgExtractedEntity[];
  relations: KgExtractedRelation[];
}

export interface KgExtractionCaps {
  maxEntities: number;
  maxRelations: number;
  maxEvidence: number;
}

export interface KgExtractionChunk {
  content: string;
  chapterTitle?: string | null;
}

const DEFAULT_EXTRACTION_CAPS: KgExtractionCaps = {
  maxEntities: 80,
  maxRelations: 120,
  maxEvidence: 240,
};

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'because', 'been', 'being', 'but',
  'by', 'can', 'could', 'did', 'do', 'does', 'each', 'every', 'for', 'from',
  'had', 'has', 'have', 'he', 'her', 'here', 'him', 'his', 'how', 'i', 'if',
  'in', 'into', 'is', 'it', 'its', 'many', 'may', 'me', 'might', 'more', 'most',
  'must', 'my', 'no', 'nor', 'not', 'of', 'on', 'or', 'our', 'she', 'should',
  'so', 'some', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these',
  'they', 'this', 'those', 'through', 'to', 'us', 'very', 'was', 'we', 'were',
  'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'whose', 'why',
  'will', 'with', 'would', 'yet', 'you', 'your',
]);

function withCaps(caps?: Partial<KgExtractionCaps>): KgExtractionCaps {
  return {
    maxEntities: Math.max(
      1,
      Math.floor(caps?.maxEntities ?? DEFAULT_EXTRACTION_CAPS.maxEntities),
    ),
    maxRelations: Math.max(
      1,
      Math.floor(caps?.maxRelations ?? DEFAULT_EXTRACTION_CAPS.maxRelations),
    ),
    maxEvidence: Math.max(
      1,
      Math.floor(caps?.maxEvidence ?? DEFAULT_EXTRACTION_CAPS.maxEvidence),
    ),
  };
}

function normalizeExtractionChunks(
  textOrChunks: string | KgExtractionChunk[],
): KgExtractionChunk[] {
  if (typeof textOrChunks === 'string') {
    return [{ content: textOrChunks }];
  }
  if (!Array.isArray(textOrChunks)) return [];
  return textOrChunks.map((chunk) => ({
    content:
      chunk && typeof chunk.content === 'string'
        ? chunk.content
        : typeof (chunk as unknown) === 'string'
          ? String(chunk)
          : '',
    chapterTitle:
      chunk && typeof chunk.chapterTitle === 'string' ? chunk.chapterTitle : null,
  }));
}

function cleanEntityName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'“”‘’()[\]{}:;,.!?-]+/, '')
    .replace(/[\s"'“”‘’()[\]{}:;,.!?-]+$/, '')
    .replace(/['’]s$/i, '')
    .trim()
    .slice(0, 200);
}

function stripEdgeStopwords(raw: string): string {
  const words = raw.trim().split(/\s+/).filter(Boolean);
  while (words.length > 0 && STOPWORDS.has(words[0].toLowerCase())) words.shift();
  while (words.length > 1 && STOPWORDS.has(words[words.length - 1].toLowerCase())) {
    words.pop();
  }
  return cleanEntityName(words.join(' '));
}

function isStopwordPhrase(name: string): boolean {
  const words = name.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  return words.every((word) => STOPWORDS.has(word));
}

function snippetAround(content: string, position: number, maxLength = 280): string {
  if (!content) return '';
  const safePos = Math.max(0, Math.min(position, content.length));
  const start = Math.max(0, safePos - Math.floor(maxLength / 2));
  const slice = content.slice(start, start + maxLength * 2);
  return sanitizeText(slice, maxLength);
}

function countOccurrences(haystackLower: string, needleLower: string): number {
  if (!needleLower) return 0;
  let count = 0;
  let from = 0;
  while (from < haystackLower.length) {
    const index = haystackLower.indexOf(needleLower, from);
    if (index < 0) break;
    count += 1;
    from = index + Math.max(1, needleLower.length);
  }
  return count;
}

interface DeterministicEntity {
  name: string;
  normalizedName: string;
  kind: string;
  aliases: Set<string>;
  description: string;
  mentionCount: number;
  mentions: KgExtractedMention[];
}

interface DeterministicRelation {
  fromKey: string;
  toKey: string;
  kind: string;
  weight: number;
  evidence: KgExtractedMention[];
}

export function extractDeterministic(
  textOrChunks: string | KgExtractionChunk[],
  capsInput?: Partial<KgExtractionCaps>,
): KgExtraction {
  const caps = withCaps(capsInput);
  const chunks = normalizeExtractionChunks(textOrChunks);
  const entities = new Map<string, DeterministicEntity>();
  const aliasToEntity = new Map<string, string>();
  const relations = new Map<string, DeterministicRelation>();
  const maxScanEntities = Math.max(caps.maxEntities * 4, caps.maxEntities + 20);
  const maxMentionsPerEntity = Math.min(caps.maxEvidence, 64);

  const registerAlias = (alias: string, canonicalKey: string) => {
    const aliasKey = normalizeEntityKey(alias);
    if (!aliasKey || aliasKey === canonicalKey) return;
    if (!aliasToEntity.has(aliasKey)) aliasToEntity.set(aliasKey, canonicalKey);
  };

  const addCandidate = (
    rawName: string,
    kind: string,
    chunkIndex: number,
    content: string,
    position: number,
    alias?: string,
  ): string | null => {
    const name = cleanEntityName(rawName);
    const normalizedName = normalizeEntityKey(name);
    if (!name || !normalizedName || name.length < 2) return null;
    if (isStopwordPhrase(name)) return null;
    let entity = entities.get(normalizedName);
    if (!entity) {
      if (entities.size >= maxScanEntities) return null;
      entity = {
        name,
        normalizedName,
        kind: normalizeRelationKind(kind) === 'related_to' ? 'concept' : kind,
        aliases: new Set(),
        description: '',
        mentionCount: 0,
        mentions: [],
      };
      entities.set(normalizedName, entity);
    } else if (entity.kind === 'concept' && kind && kind !== 'concept') {
      entity.kind = kind;
    }
    const cleanAlias = cleanEntityName(alias ?? '');
    if (cleanAlias && normalizeEntityKey(cleanAlias) !== normalizedName) {
      entity.aliases.add(cleanAlias);
      registerAlias(cleanAlias, normalizedName);
    }
    entity.mentionCount += 1;
    if (entity.mentions.length < maxMentionsPerEntity) {
      const snippet =
        snippetAround(content, position) || sanitizeText(content, 280);
      entity.mentions.push({ chunkIndex, snippet });
    }
    return normalizedName;
  };

  const addRelation = (
    fromKey: string,
    toKey: string,
    kind: string,
    chunkIndex: number,
    snippet: string,
    weight = 1,
  ) => {
    if (!fromKey || !toKey || fromKey === toKey) return;
    if (!entities.has(fromKey) || !entities.has(toKey)) return;
    const normalizedKind = normalizeRelationKind(kind);
    const key = `${fromKey}|${toKey}|${normalizedKind}`;
    let relation = relations.get(key);
    if (!relation) {
      if (relations.size >= caps.maxRelations * 4) return;
      relation = {
        fromKey,
        toKey,
        kind: normalizedKind,
        weight: 0,
        evidence: [],
      };
      relations.set(key, relation);
    }
    relation.weight += weight;
    const cleanSnippet = sanitizeText(snippet, 280);
    if (
      relation.evidence.length < Math.min(caps.maxEvidence, 16) &&
      !relation.evidence.some(
        (entry) =>
          entry.chunkIndex === chunkIndex && entry.snippet === cleanSnippet,
      )
    ) {
      relation.evidence.push({ chunkIndex, snippet: cleanSnippet });
    }
  };

  const findEntityInText = (text: string): string | null => {
    const normalized = normalizeEntityKey(text);
    if (normalized && entities.has(normalized)) return normalized;
    if (normalized && aliasToEntity.has(normalized)) {
      return aliasToEntity.get(normalized) as string;
    }
    const lower = text.toLowerCase();
    let best: { key: string; length: number } | null = null;
    for (const [key, entity] of entities) {
      const candidates = [entity.name, ...entity.aliases];
      for (const candidate of candidates) {
        const needle = candidate.toLowerCase();
        if (needle && lower.includes(needle)) {
          if (!best || needle.length > best.length) {
            best = { key, length: needle.length };
          }
        }
      }
    }
    return best ? best.key : null;
  };

  const ensureEndpoint = (
    rawText: string,
    chunkIndex: number,
    content: string,
    position: number,
  ): string | null => {
    let text = cleanEntityName(rawText);
    text = text.replace(/^(?:the|a|an)\s+/i, '');
    text = text.replace(/\s+(?:that|which|who)$/i, '');
    if (!text || isStopwordPhrase(text)) return null;
    const normalized = normalizeEntityKey(text);
    if (normalized && entities.has(normalized)) return normalized;
    if (normalized && aliasToEntity.has(normalized)) {
      return aliasToEntity.get(normalized) as string;
    }
    const existing = findEntityInText(text);
    if (existing) return existing;
    if (normalized.length < 2 || normalized.length > 300) return null;
    if (text.split(/\s+/).length > 8) return null;
    return addCandidate(text, 'concept', chunkIndex, content, position);
  };

  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
    const content = chunks[chunkIndex].content ?? '';
    if (!content.trim()) continue;
    const chapterTitle = cleanEntityName(chunks[chunkIndex].chapterTitle ?? '');
    if (chapterTitle) {
      addCandidate(chapterTitle, 'heading', chunkIndex, content, 0);
    }

    const headingPattern = /^\s{0,3}#{1,6}\s+(.+)$/gm;
    let headingMatch: RegExpExecArray | null;
    while ((headingMatch = headingPattern.exec(content)) !== null) {
      const heading = stripEdgeStopwords(
        headingMatch[1].replace(/[*_`~]/g, ' ').replace(/\s+/g, ' '),
      );
      if (heading) {
        addCandidate(heading, 'heading', chunkIndex, content, headingMatch.index);
      }
    }

    const aliasPattern =
      /\b([A-Z][\p{L}\p{N}'’-]*(?:\s+[A-Z][\p{L}\p{N}'’-]*){0,4})\s*\(\s*([A-Z][A-Z0-9]{1,7})\s*\)/gu;
    let aliasMatch: RegExpExecArray | null;
    while ((aliasMatch = aliasPattern.exec(content)) !== null) {
      const fullName = stripEdgeStopwords(aliasMatch[1]);
      const acronym = cleanEntityName(aliasMatch[2]);
      if (fullName) {
        addCandidate(
          fullName,
          'concept',
          chunkIndex,
          content,
          aliasMatch.index,
          acronym,
        );
      }
      if (acronym && acronym.length >= 2) {
        addCandidate(
          acronym,
          'acronym',
          chunkIndex,
          content,
          aliasMatch.index,
          fullName,
        );
      }
    }

    const acronymPattern = /\b[A-Z][A-Z0-9]{1,7}\b/g;
    let acronymMatch: RegExpExecArray | null;
    while ((acronymMatch = acronymPattern.exec(content)) !== null) {
      const acronym = acronymMatch[0];
      if (isStopwordPhrase(acronym)) continue;
      addCandidate(acronym, 'acronym', chunkIndex, content, acronymMatch.index);
    }

    const phrasePattern =
      /\b[A-Z][\p{L}\p{N}'’-]*(?:\s+(?:(?:of|the|and|for|de|la|del|van|von)\s+)?[A-Z][\p{L}\p{N}'’-]*){0,4}\b/gu;
    let phraseMatch: RegExpExecArray | null;
    while ((phraseMatch = phrasePattern.exec(content)) !== null) {
      const raw = phraseMatch[0];
      if (raw.length < 2 || /^[A-Z0-9]+$/.test(raw)) continue;
      const phrase = stripEdgeStopwords(raw);
      if (!phrase || phrase.length < 2) continue;
      addCandidate(phrase, 'concept', chunkIndex, content, phraseMatch.index);
    }
  }

  const sentencePattern = /[^.!?\n]+[.!?]?/g;
  const definitionPatterns: Array<{ kind: string; regex: RegExp }> = [
    {
      kind: 'part_of',
      regex: /^(.{2,80}?)\s+(?:is\s+(?:a\s+)?part\s+of|belongs\s+to)\s+(.{2,80})$/i,
    },
    {
      kind: 'is_a',
      regex: /^(.{2,80}?)\s+is\s+(?:a|an)\s+(.{2,80})$/i,
    },
    {
      kind: 'uses',
      regex: /^(.{2,80}?)\s+uses?\s+(.{2,80})$/i,
    },
  ];

  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
    const content = chunks[chunkIndex].content ?? '';
    if (!content.trim()) continue;
    let sentenceMatch: RegExpExecArray | null;
    sentencePattern.lastIndex = 0;
    while ((sentenceMatch = sentencePattern.exec(content)) !== null) {
      const sentenceRaw = sentenceMatch[0].trim();
      if (sentenceRaw.length < 4) continue;
      const sentenceSnippet =
        snippetAround(content, sentenceMatch.index) ||
        sanitizeText(sentenceRaw, 280);
      const clauses = sentenceRaw
        .split(/;|\s+and\s+|,\s+/i)
        .map((clause) => clause.trim())
        .filter((clause) => clause.length >= 3);
      for (const clause of clauses) {
        const trimmed = clause.replace(/[.!?]+$/, '').trim();
        for (const { kind, regex } of definitionPatterns) {
          const match = regex.exec(trimmed);
          if (!match) continue;
          const leftKey = ensureEndpoint(
            match[1],
            chunkIndex,
            content,
            sentenceMatch.index,
          );
          const rightKey = ensureEndpoint(
            match[2],
            chunkIndex,
            content,
            sentenceMatch.index,
          );
          if (leftKey && rightKey && leftKey !== rightKey) {
            addRelation(
              leftKey,
              rightKey,
              kind,
              chunkIndex,
              sentenceSnippet,
            );
          }
          break;
        }
      }

      const lowerSentence = sentenceRaw.toLowerCase();
      const present: Array<{ key: string; position: number }> = [];
      for (const [key, entity] of entities) {
        if (entity.mentionCount === 0) continue;
        let earliest = -1;
        for (const candidate of [entity.name, ...entity.aliases]) {
          const needle = candidate.toLowerCase();
          if (!needle) continue;
          const index = lowerSentence.indexOf(needle);
          if (index >= 0 && (earliest < 0 || index < earliest)) earliest = index;
        }
        if (earliest >= 0) present.push({ key, position: earliest });
      }
      present.sort((a, b) =>
        a.position !== b.position
          ? a.position - b.position
          : a.key.localeCompare(b.key),
      );
      const limited = present.slice(0, 6);
      for (let i = 0; i < limited.length; i += 1) {
        for (let j = i + 1; j < limited.length; j += 1) {
          addRelation(
            limited[i].key,
            limited[j].key,
            'related_to',
            chunkIndex,
            sentenceSnippet,
          );
        }
      }
    }
  }

  const finalEntities = Array.from(entities.values())
    .filter((entity) => entity.mentionCount > 0)
    .sort((a, b) => {
      if (b.mentionCount !== a.mentionCount) {
        return b.mentionCount - a.mentionCount;
      }
      return a.normalizedName.localeCompare(b.normalizedName);
    })
    .slice(0, caps.maxEntities);
  const finalEntityByKey = new Map(
    finalEntities.map((entity) => [entity.normalizedName, entity]),
  );

  let evidenceBudget = caps.maxEvidence;
  const finalRelations: KgExtractedRelation[] = [];
  const sortedRelations = Array.from(relations.values()).sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    const aKey = `${a.fromKey}|${a.toKey}|${a.kind}`;
    const bKey = `${b.fromKey}|${b.toKey}|${b.kind}`;
    return aKey.localeCompare(bKey);
  });
  for (const relation of sortedRelations) {
    if (finalRelations.length >= caps.maxRelations || evidenceBudget <= 0) break;
    const fromEntity = finalEntityByKey.get(relation.fromKey);
    const toEntity = finalEntityByKey.get(relation.toKey);
    if (!fromEntity || !toEntity) continue;
    const evidence = relation.evidence.slice(0, evidenceBudget);
    if (evidence.length === 0) continue;
    evidenceBudget -= evidence.length;
    finalRelations.push({
      from: fromEntity.name,
      to: toEntity.name,
      kind: relation.kind,
      weight: Math.max(1, relation.weight),
      evidence,
    });
  }

  return {
    entities: finalEntities.map((entity) => ({
      name: entity.name,
      normalizedName: entity.normalizedName,
      kind: entity.kind || 'concept',
      aliases: Array.from(entity.aliases).sort(),
      description: entity.description,
      mentionCount: entity.mentionCount,
      mentions: entity.mentions,
    })),
    relations: finalRelations,
  };
}

function coerceChunkList(
  chunks: unknown,
): Array<{ content: string; chunkIndex: number }> {
  if (!Array.isArray(chunks)) return [];
  return chunks.map((chunk, index) => ({
    content:
      typeof chunk === 'string'
        ? chunk
        : chunk && typeof (chunk as Record<string, unknown>).content === 'string'
          ? String((chunk as Record<string, unknown>).content)
          : '',
    chunkIndex: index,
  }));
}

function parseIndexList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const indexes: number[] = [];
  for (const entry of raw) {
    if (typeof entry === 'number' && Number.isInteger(entry)) {
      indexes.push(entry);
    } else if (entry && typeof entry === 'object') {
      const record = entry as Record<string, unknown>;
      const candidate =
        typeof record.chunkIndex === 'number'
          ? record.chunkIndex
          : typeof record.index === 'number'
            ? record.index
            : null;
      if (candidate !== null && Number.isInteger(candidate)) {
        indexes.push(candidate);
      }
    }
  }
  return indexes;
}

function normalizeEntityKind(raw: unknown): string {
  if (typeof raw !== 'string') return 'concept';
  const kind = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return kind || 'concept';
}

export function parseExtractionResponse(
  raw: string,
  chunks: KgExtractionChunk[],
  capsInput?: Partial<KgExtractionCaps>,
): KgExtraction {
  const caps = withCaps(capsInput);
  if (typeof raw !== 'string') return { entities: [], relations: [] };
  let text = raw.trim();
  if (!text) return { entities: [], relations: [] };
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(text);
  if (fenced) text = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { entities: [], relations: [] };
  }
  const root =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  if (!root) return { entities: [], relations: [] };
  const chunkList = coerceChunkList(chunks);
  const chunkAt = (index: number): { content: string; chunkIndex: number } | null =>
    Number.isInteger(index) && index >= 0 && index < chunkList.length
      ? chunkList[index]
      : null;

  interface ParsedEntity {
    name: string;
    normalizedName: string;
    kind: string;
    aliases: string[];
    description: string;
    mentionCount: number;
    mentions: KgExtractedMention[];
  }
  const entityMap = new Map<string, ParsedEntity>();
  const rawEntities = Array.isArray(root.entities) ? root.entities : [];
  for (const rawEntity of rawEntities) {
    if (!rawEntity || typeof rawEntity !== 'object' || Array.isArray(rawEntity)) {
      continue;
    }
    const record = rawEntity as Record<string, unknown>;
    const rawName =
      typeof record.name === 'string'
        ? record.name
        : typeof record.displayName === 'string'
          ? record.displayName
          : typeof record.display_name === 'string'
            ? record.display_name
            : '';
    const name = cleanEntityName(rawName);
    const normalizedName =
      normalizeEntityKey(typeof record.normalizedName === 'string'
        ? record.normalizedName
        : typeof record.normalized_name === 'string'
          ? record.normalized_name
          : name);
    if (!name || !normalizedName) continue;
    const aliases = new Set<string>();
    if (Array.isArray(record.aliases)) {
      for (const alias of record.aliases) {
        const cleanAlias = cleanEntityName(alias);
        const aliasKey = normalizeEntityKey(cleanAlias);
        if (cleanAlias && aliasKey && aliasKey !== normalizedName) {
          aliases.add(cleanAlias);
        }
      }
    }
    const evidenceIndexes = new Set<number>([
      ...parseIndexList(record.mentions),
      ...parseIndexList(record.evidence),
      ...parseIndexList(record.chunkIndexes),
      ...parseIndexList(record.chunks),
    ]);
    const mentions: KgExtractedMention[] = [];
    let occurrenceCount = 0;
    const searchTerms = [name, ...aliases]
      .map((term) => term.toLowerCase())
      .filter(Boolean);
    for (let chunkPos = 0; chunkPos < chunkList.length; chunkPos += 1) {
      const content = chunkList[chunkPos].content;
      const lower = content.toLowerCase();
      let occurrences = 0;
      for (const term of searchTerms) {
        occurrences += countOccurrences(lower, term);
      }
      occurrenceCount += occurrences;
      if (evidenceIndexes.has(chunkPos) || occurrences >= 1) {
        const firstIndex = Math.max(
          0,
          ...searchTerms.map((term) => lower.indexOf(term)),
        );
        mentions.push({
          chunkIndex: chunkPos,
          snippet:
            snippetAround(content, firstIndex) || sanitizeText(content, 280),
        });
      }
    }
    if (mentions.length === 0) {
      for (const index of evidenceIndexes) {
        const chunk = chunkAt(index);
        if (!chunk) continue;
        mentions.push({
          chunkIndex: index,
          snippet: sanitizeText(chunk.content, 280),
        });
      }
    }
    const providedCount = record.mentionCount ?? record.mention_count;
    const mentionCount =
      typeof providedCount === 'number' &&
      Number.isFinite(providedCount) &&
      providedCount >= 0
        ? Math.floor(providedCount)
        : Math.max(occurrenceCount, mentions.length);
    const existing = entityMap.get(normalizedName);
    const description =
      typeof record.description === 'string'
        ? sanitizeText(record.description, 1000)
        : '';
    if (existing) {
      existing.mentionCount += mentionCount;
      for (const alias of aliases) if (!existing.aliases.includes(alias)) existing.aliases.push(alias);
      if (!existing.description && description) existing.description = description;
      for (const mention of mentions) {
        if (
          existing.mentions.length < Math.min(caps.maxEvidence, 64) &&
          !existing.mentions.some(
            (entry) =>
              entry.chunkIndex === mention.chunkIndex &&
              entry.snippet === mention.snippet,
          )
        ) {
          existing.mentions.push(mention);
        }
      }
    } else {
      entityMap.set(normalizedName, {
        name,
        normalizedName,
        kind: normalizeEntityKind(record.kind),
        aliases: Array.from(aliases),
        description,
        mentionCount,
        mentions: mentions.slice(0, Math.min(caps.maxEvidence, 64)),
      });
    }
  }
  const entities = Array.from(entityMap.values()).slice(0, caps.maxEntities);

  const relationMap = new Map<string, KgExtractedRelation>();
  const rawRelations = Array.isArray(root.relations) ? root.relations : [];
  for (const rawRelation of rawRelations) {
    if (
      !rawRelation ||
      typeof rawRelation !== 'object' ||
      Array.isArray(rawRelation)
    ) {
      continue;
    }
    const record = rawRelation as Record<string, unknown>;
    const fromRaw =
      typeof record.from === 'string'
        ? record.from
        : typeof record.fromEntity === 'string'
          ? record.fromEntity
          : typeof record.source === 'string'
            ? record.source
            : '';
    const toRaw =
      typeof record.to === 'string'
        ? record.to
        : typeof record.toEntity === 'string'
          ? record.toEntity
          : typeof record.target === 'string'
            ? record.target
            : '';
    const from = cleanEntityName(fromRaw);
    const to = cleanEntityName(toRaw);
    if (!from || !to) continue;
    if (normalizeEntityKey(from) === normalizeEntityKey(to)) continue;
    const kind = normalizeRelationKind(record.kind);
    const rawWeight = record.weight;
    const weight =
      typeof rawWeight === 'number' && Number.isFinite(rawWeight) && rawWeight > 0
        ? rawWeight
        : 1;
    const evidence: KgExtractedMention[] = [];
    const addEvidence = (chunkIndex: number, snippet: string) => {
      if (evidence.length >= Math.min(caps.maxEvidence, 16)) return;
      const clean = sanitizeText(snippet, 280);
      if (
        !clean ||
        evidence.some(
          (entry) => entry.chunkIndex === chunkIndex && entry.snippet === clean,
        )
      ) {
        return;
      }
      evidence.push({ chunkIndex, snippet: clean });
    };
    const rawEvidence = Array.isArray(record.evidence) ? record.evidence : [];
    for (const entry of rawEvidence) {
      const index =
        typeof entry === 'number'
          ? entry
          : entry && typeof entry === 'object'
            ? typeof (entry as Record<string, unknown>).chunkIndex === 'number'
              ? Number((entry as Record<string, unknown>).chunkIndex)
              : typeof (entry as Record<string, unknown>).index === 'number'
                ? Number((entry as Record<string, unknown>).index)
                : -1
            : -1;
      if (!Number.isInteger(index) || index < 0 || index >= chunkList.length) {
        continue;
      }
      const chunk = chunkList[index];
      const providedSnippet =
        entry && typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).snippet === 'string'
          ? String((entry as Record<string, unknown>).snippet)
          : '';
      if (providedSnippet) {
        addEvidence(index, providedSnippet);
      } else {
        const lower = chunk.content.toLowerCase();
        const position = lower.indexOf(from.toLowerCase());
        addEvidence(
          index,
          snippetAround(chunk.content, Math.max(0, position)) ||
            sanitizeText(chunk.content, 280),
        );
      }
    }
    if (evidence.length === 0) {
      for (let chunkPos = 0; chunkPos < chunkList.length; chunkPos += 1) {
        const content = chunkList[chunkPos].content;
        const lower = content.toLowerCase();
        const fromPos = lower.indexOf(from.toLowerCase());
        const toPos = lower.indexOf(to.toLowerCase());
        if (fromPos >= 0 && toPos >= 0) {
          addEvidence(
            chunkPos,
            snippetAround(content, Math.min(fromPos, toPos)) ||
              sanitizeText(content, 280),
          );
          break;
        }
      }
    }
    if (evidence.length === 0) continue;
    const key = `${normalizeEntityKey(from)}|${normalizeEntityKey(to)}|${kind}`;
    const existing = relationMap.get(key);
    if (existing) {
      existing.weight += weight;
      for (const item of evidence) {
        if (
          existing.evidence.length < Math.min(caps.maxEvidence, 16) &&
          !existing.evidence.some(
            (entry) =>
              entry.chunkIndex === item.chunkIndex &&
              entry.snippet === item.snippet,
          )
        ) {
          existing.evidence.push(item);
        }
      }
    } else {
      relationMap.set(key, { from, to, kind, weight, evidence });
    }
  }

  let evidenceBudget = caps.maxEvidence;
  const relations: KgExtractedRelation[] = [];
  for (const relation of relationMap.values()) {
    if (relations.length >= caps.maxRelations || evidenceBudget <= 0) break;
    const evidence = relation.evidence.slice(0, evidenceBudget);
    if (evidence.length === 0) continue;
    evidenceBudget -= evidence.length;
    relations.push({ ...relation, evidence });
  }
  return { entities, relations };
}

// ---------------------------------------------------------------------------
// Canonicalization against existing workspace entities
// ---------------------------------------------------------------------------

export interface KgExistingEntity {
  id?: string | null;
  normalizedName?: string;
  normalized_name?: string;
  name?: string;
  displayName?: string;
  display_name?: string;
  kind?: string;
  aliases?: string[];
  description?: string | null;
  mentionCount?: number;
  mention_count?: number;
  canonicalId?: string | null;
  canonical_id?: string | null;
}

export interface KgCanonicalEntity {
  name: string;
  normalizedName: string;
  kind: string;
  aliases: string[];
  description: string;
  mentionCount: number;
  mentions: KgExtractedMention[];
  existingId: string | null;
}

export interface KgCanonicalization {
  entities: KgCanonicalEntity[];
  map: Record<string, string>;
}

function existingEntityKey(entity: KgExistingEntity): string {
  return normalizeEntityKey(
    entity.normalizedName ??
      entity.normalized_name ??
      entity.displayName ??
      entity.display_name ??
      entity.name ??
      '',
  );
}

function entityAliases(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const aliases: string[] = [];
  for (const alias of raw) {
    const clean = cleanEntityName(alias);
    if (clean && !aliases.some((item) => item.toLowerCase() === clean.toLowerCase())) {
      aliases.push(clean);
    }
  }
  return aliases;
}

export function canonicalizeEntities(
  extracted: KgExtractedEntity[] | { entities: KgExtractedEntity[] },
  existingEntities: KgExistingEntity[] = [],
): KgCanonicalization {
  const extractedEntities = Array.isArray(extracted)
    ? extracted
    : Array.isArray(extracted?.entities)
      ? extracted.entities
      : [];
  const existingList = Array.isArray(existingEntities) ? existingEntities : [];
  const existingById = new Map<string, KgExistingEntity>();
  for (const entity of existingList) {
    if (entity?.id) existingById.set(entity.id, entity);
  }
  const keyToExisting = new Map<string, KgExistingEntity>();
  for (const entity of existingList) {
    const canonicalRef =
      entity.canonicalId ?? entity.canonical_id ?? null;
    const canonical =
      canonicalRef && existingById.has(canonicalRef)
        ? (existingById.get(canonicalRef) as KgExistingEntity)
        : entity;
    const canonicalKey = existingEntityKey(canonical);
    if (!canonicalKey) continue;
    const keys = new Set<string>([
      canonicalKey,
      existingEntityKey(entity),
      ...entityAliases(entity.aliases).map(normalizeEntityKey),
    ]);
    for (const key of keys) {
      if (key && !keyToExisting.has(key)) keyToExisting.set(key, canonical);
    }
  }

  const canonicalMap = new Map<string, KgCanonicalEntity>();
  const localKeyToCanonical = new Map<string, string>();
  const outgoingMap: Record<string, string> = {};
  const rememberMap = (raw: string, canonicalKey: string) => {
    const trimmed = raw.trim();
    if (trimmed) outgoingMap[trimmed] = canonicalKey;
    const normalized = normalizeEntityKey(raw);
    if (normalized) outgoingMap[normalized] = canonicalKey;
  };

  const ensureCanonicalRecord = (
    canonicalKey: string,
    existing: KgExistingEntity | null,
    rawName: string,
  ): KgCanonicalEntity => {
    const current = canonicalMap.get(canonicalKey);
    if (current) return current;
    const existingKey = existing ? existingEntityKey(existing) : '';
    const displayName = cleanEntityName(
      existing?.displayName ??
        existing?.display_name ??
        existing?.name ??
        rawName,
    ) || canonicalKey;
    const aliases = existing
      ? entityAliases(existing.aliases)
      : [];
    const record: KgCanonicalEntity = {
      name: displayName,
      normalizedName: canonicalKey || existingKey,
      kind: normalizeEntityKind(existing?.kind),
      aliases,
      description:
        typeof existing?.description === 'string'
          ? sanitizeText(existing.description, 1000)
          : '',
      mentionCount: Math.max(
        0,
        Math.floor(
          existing?.mentionCount ?? existing?.mention_count ?? 0,
        ),
      ),
      mentions: [],
      existingId: existing?.id ?? null,
    };
    canonicalMap.set(record.normalizedName, record);
    localKeyToCanonical.set(record.normalizedName, record.normalizedName);
    for (const alias of record.aliases) {
      const aliasKey = normalizeEntityKey(alias);
      if (aliasKey && !localKeyToCanonical.has(aliasKey)) {
        localKeyToCanonical.set(aliasKey, record.normalizedName);
      }
      rememberMap(alias, record.normalizedName);
    }
    rememberMap(record.name, record.normalizedName);
    return record;
  };

  for (const extractedEntity of extractedEntities) {
    if (!extractedEntity || typeof extractedEntity !== 'object') continue;
    const rawName = cleanEntityName(extractedEntity.name ?? '');
    const normalizedName =
      normalizeEntityKey(extractedEntity.normalizedName ?? '') ||
      normalizeEntityKey(rawName);
    if (!rawName || !normalizedName) continue;
    const incomingAliases = entityAliases(extractedEntity.aliases);
    const lookupKeys = [
      normalizedName,
      ...incomingAliases.map(normalizeEntityKey),
      normalizeEntityKey(rawName),
    ].filter(Boolean);
    let canonicalKey: string | null = null;
    let existingMatch: KgExistingEntity | null = null;
    for (const key of lookupKeys) {
      if (localKeyToCanonical.has(key)) {
        canonicalKey = localKeyToCanonical.get(key) as string;
        break;
      }
      if (keyToExisting.has(key)) {
        existingMatch = keyToExisting.get(key) as KgExistingEntity;
        canonicalKey = existingEntityKey(existingMatch) || null;
        break;
      }
    }
    if (!canonicalKey) canonicalKey = normalizedName;
    const record = ensureCanonicalRecord(
      canonicalKey,
      existingMatch,
      rawName,
    );
    if (record.normalizedName !== canonicalKey) {
      // Existing canonical display key wins; align local canonical key.
      canonicalKey = record.normalizedName;
    }
    localKeyToCanonical.set(canonicalKey, record.normalizedName);

    if (rawName && normalizeEntityKey(rawName) !== record.normalizedName) {
      if (
        !record.aliases.some(
          (alias) => alias.toLowerCase() === rawName.toLowerCase(),
        ) &&
        record.aliases.length < 24
      ) {
        record.aliases.push(rawName);
      }
    }
    for (const alias of incomingAliases) {
      const aliasKey = normalizeEntityKey(alias);
      if (aliasKey) localKeyToCanonical.set(aliasKey, record.normalizedName);
      rememberMap(alias, record.normalizedName);
      if (
        aliasKey &&
        aliasKey !== record.normalizedName &&
        !record.aliases.some(
          (item) => item.toLowerCase() === alias.toLowerCase(),
        ) &&
        record.aliases.length < 24
      ) {
        record.aliases.push(alias);
      }
    }
    if (extractedEntity.kind) {
      const incomingKind = normalizeEntityKind(extractedEntity.kind);
      if (
        record.kind === 'concept' ||
        incomingKind !== 'concept' ||
        !record.existingId
      ) {
        record.kind = incomingKind;
      }
    }
    const incomingDescription = sanitizeText(
      extractedEntity.description ?? '',
      1000,
    );
    if (
      incomingDescription &&
      (!record.description ||
        incomingDescription.length > record.description.length)
    ) {
      record.description = incomingDescription;
    }
    const incomingMentions = Array.isArray(extractedEntity.mentions)
      ? extractedEntity.mentions
      : [];
    const cleanedMentions: KgExtractedMention[] = [];
    for (const mention of incomingMentions) {
      if (!mention || typeof mention !== 'object') continue;
      const chunkIndex = Number(mention.chunkIndex);
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0) continue;
      const snippet = sanitizeText(mention.snippet ?? '', 280);
      if (
        cleanedMentions.some(
          (item) =>
            item.chunkIndex === chunkIndex && item.snippet === snippet,
        )
      ) {
        continue;
      }
      cleanedMentions.push({ chunkIndex, snippet });
      if (record.mentions.length < 64) {
        if (
          !record.mentions.some(
            (item) =>
              item.chunkIndex === chunkIndex && item.snippet === snippet,
          )
        ) {
          record.mentions.push({ chunkIndex, snippet });
        }
      }
    }
    const providedCount =
      typeof extractedEntity.mentionCount === 'number' &&
      Number.isFinite(extractedEntity.mentionCount) &&
      extractedEntity.mentionCount >= 0
        ? Math.floor(extractedEntity.mentionCount)
        : cleanedMentions.length;
    record.mentionCount += providedCount;
    rememberMap(rawName, record.normalizedName);
    rememberMap(extractedEntity.normalizedName ?? rawName, record.normalizedName);
    for (const alias of record.aliases) {
      rememberMap(alias, record.normalizedName);
    }
  }

  const entities = Array.from(canonicalMap.values())
    .map((entity) => ({
      ...entity,
      name: sanitizeText(entity.name, 200) || entity.normalizedName,
      aliases: entity.aliases.map((alias) => sanitizeText(alias, 120)).filter(Boolean),
      description: sanitizeText(entity.description, 1000),
      kind: normalizeEntityKind(entity.kind),
    }))
    .sort((a, b) => a.normalizedName.localeCompare(b.normalizedName));

  return { entities, map: outgoingMap };
}

// ---------------------------------------------------------------------------
// Extraction and community summary prompts
// ---------------------------------------------------------------------------

export interface KgDocumentMeta {
  documentHash?: string;
  title?: string;
  author?: string;
  format?: string;
  tags?: string[];
}

export function buildExtractionMessages(
  document: KgDocumentMeta,
  chunks: KgExtractionChunk[],
): ChatMessage[] {
  const title = sanitizeText(document.title ?? '', 300) || 'Untitled';
  const author = sanitizeText(document.author ?? '', 200);
  const format = sanitizeText(document.format ?? '', 40);
  const tags = Array.isArray(document.tags)
    ? document.tags
        .map((tag) => sanitizeText(tag, 60))
        .filter(Boolean)
        .slice(0, 20)
        .join(', ')
    : '';
  const metadata = [
    `Title: ${title}`,
    author ? `Author: ${author}` : '',
    format ? `Format: ${format}` : '',
    tags ? `Tags: ${tags}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const excerpts = chunks
    .map((chunk, index) => {
      const content = sanitizeText(chunk.content ?? '', 4000);
      const chapter =
        chunk.chapterTitle && chunk.chapterTitle.trim()
          ? ` (${sanitizeText(chunk.chapterTitle, 160)})`
          : '';
      return `[${index}]${chapter}\n${content}`;
    })
    .join('\n\n');
  const system = [
    'You extract a factual knowledge graph from book excerpts.',
    'Return strict JSON only (no markdown, no commentary) with this shape:',
    '{"entities":[{"name":"...","kind":"concept|person|place|org|work|acronym|other","aliases":["..."],"description":"...","chunks":[0]}],"relations":[{"from":"Entity Name","to":"Entity Name","kind":"is_a|part_of|uses|related_to|...","evidence":[0]}]}',
    'Rules:',
    '1. Use only facts explicitly supported by the excerpts.',
    '2. Entity names must be short, canonical names; aliases list alternate names.',
    '3. Relation kinds are lowercase snake_case; evidence lists excerpt indexes (0-based).',
    '4. Never invent facts, entities, or relations not present in the excerpts.',
    '5. Keep the list focused and bounded.',
  ].join('\n');
  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `${metadata}\n\nNumbered excerpts:\n\n${excerpts}`,
    },
  ];
}

export function buildCommunitySummaryMessages(
  community: KgCommunity | { key?: string; level?: number; title?: string; entityIds?: string[] },
  entities: KgCommunityEntity[],
  relations: KgCommunityRelation[],
): ChatMessage[] {
  const memberIds = new Set(
    Array.isArray(community.entityIds) ? community.entityIds : [],
  );
  const relevantEntities = entities.filter(
    (entity) =>
      !memberIds.size || (entity.id && memberIds.has(entity.id)),
  );
  const names = new Map<string, string>();
  for (const entity of relevantEntities) {
    if (entity.id) {
      names.set(
        entity.id,
        sanitizeText(
          entity.displayName || entity.name || entity.normalizedName || entity.id,
          120,
        ),
      );
    }
  }
  const relevantRelations = relations.filter((relation) => {
    const from = relation.fromEntityId || relation.from || '';
    const to = relation.toEntityId || relation.to || '';
    if (memberIds.size && (!memberIds.has(from) || !memberIds.has(to))) {
      return false;
    }
    return Boolean(from && to);
  });
  const title = sanitizeText(community.title ?? '', 160) || 'Community';
  const entityLines = relevantEntities
    .slice(0, 60)
    .map((entity) => {
      const name = sanitizeText(
        entity.displayName || entity.name || entity.normalizedName || 'Entity',
        120,
      );
      const kind = entity.kind ? ` (${sanitizeText(entity.kind, 40)})` : '';
      const description = entity.description
        ? `: ${sanitizeText(entity.description, 240)}`
        : '';
      return `- ${name}${kind}${description}`;
    })
    .join('\n');
  const relationLines = relevantRelations
    .slice(0, 80)
    .map((relation) => {
      const from = names.get(relation.fromEntityId || relation.from || '') || sanitizeText(relation.from || '', 120);
      const to = names.get(relation.toEntityId || relation.to || '') || sanitizeText(relation.to || '', 120);
      const kind = normalizeRelationKind(relation.kind);
      return `- ${from} -[${kind}]-> ${to}`;
    })
    .join('\n');
  const system = [
    'You summarize one knowledge-graph community from a reader\'s indexed books.',
    'Use ONLY the provided entities and relations. Do not invent facts.',
    'Write 2-4 concise plain-text sentences (no HTML, no markdown, no citation markers).',
  ].join('\n');
  const user = [
    `Community: ${title}`,
    entityLines ? `Entities:\n${entityLines}` : 'Entities: (none)',
    relationLines ? `Relations:\n${relationLines}` : 'Relations: (none)',
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export function parseCommunitySummary(raw: unknown, maxLength = 1200): string {
  if (typeof raw !== 'string') return '';
  const limit = Math.max(1, Math.floor(maxLength) || 1200);
  let text = raw.trim();
  if (!text) return '';
  const fenced = /^```(?:\w+)?\s*([\s\S]*?)```$/i.exec(text);
  if (fenced) text = fenced[1].trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const candidate =
          record.summary ?? record.text ?? record.description ?? record.title;
        if (typeof candidate === 'string') text = candidate;
      }
    } catch {
      // Keep raw text.
    }
  }
  text = text.replace(/^["'“”]+|["'“”]+$/g, '');
  return sanitizeText(text, limit);
}

// ---------------------------------------------------------------------------
// Context excerpts, grounded prompt, citations, and deep links
// ---------------------------------------------------------------------------

export interface KgAnchorInput {
  documentHash: string;
  chapterId?: string | null;
  paragraphId?: string | null;
  blockId?: string | null;
}

export function deepLinkAnchor(anchor: KgAnchorInput): string {
  const params = new URLSearchParams();
  if (anchor.chapterId) params.set('chapter', anchor.chapterId);
  if (anchor.paragraphId) params.set('paragraph', anchor.paragraphId);
  const query = params.toString();
  const hash = anchor.blockId
    ? `#block-${encodeURIComponent(anchor.blockId)}`
    : '';
  return `/reader/${encodeURIComponent(anchor.documentHash)}${query ? `?${query}` : ''}${hash}`;
}

export interface KgCitation {
  number: number;
  label: string;
  documentHash: string;
  title: string;
  format: string | null;
  chapterId: string | null;
  chapterTitle: string | null;
  paragraphId: string | null;
  blockId: string | null;
  page: number | null;
  section: string | null;
  anchor: {
    documentHash: string;
    chapterId: string | null;
    paragraphId: string | null;
    blockId: string | null;
    page: number | null;
  };
  url: string;
}

export function buildKgCitation(
  number: number,
  chunk: KgCandidate,
): KgCitation {
  const title = sanitizeText(chunk.title, 300) || 'Untitled';
  const page =
    typeof chunk.pageStart === 'number' &&
    Number.isFinite(chunk.pageStart) &&
    chunk.pageStart > 0
      ? Math.floor(chunk.pageStart)
      : null;
  const section = sanitizeText(chunk.section ?? '', 200) || null;
  const chapterTitle = sanitizeText(chunk.chapterTitle ?? '', 200) || null;
  const chapterId =
    typeof chunk.chapterId === 'string' && chunk.chapterId
      ? sanitizeText(chunk.chapterId, 200)
      : null;
  const paragraphId =
    typeof chunk.paragraphId === 'string' && chunk.paragraphId
      ? sanitizeText(chunk.paragraphId, 200)
      : null;
  const blockId =
    typeof chunk.blockId === 'string' && chunk.blockId
      ? sanitizeText(chunk.blockId, 200)
      : null;
  const anchorInput = {
    documentHash: chunk.documentHash,
    chapterId,
    paragraphId,
    blockId,
  };
  const label = formatCitationLabel({
    title,
    section,
    chapterTitle,
    page,
  });
  return {
    number,
    label,
    documentHash: chunk.documentHash,
    title,
    format:
      typeof chunk.format === 'string' && chunk.format
        ? sanitizeText(chunk.format, 40)
        : null,
    chapterId,
    chapterTitle,
    paragraphId,
    blockId,
    page,
    section,
    anchor: { ...anchorInput, page },
    url: deepLinkAnchor(anchorInput),
  };
}

export interface KgContextChunk extends KgCandidate {
  number: number;
}

function estimateKgChunkTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function buildKgContextChunks(
  chunks: KgCandidate[],
  maxTokens: number,
): KgContextChunk[] {
  const budget = Math.max(1, Math.floor(maxTokens) || 1);
  const selected: KgContextChunk[] = [];
  let used = 0;
  for (const chunk of Array.isArray(chunks) ? chunks : []) {
    if (!chunk || typeof chunk.content !== 'string') continue;
    const content = sanitizeText(chunk.content, 8000);
    if (!content) continue;
    const cost = estimateKgChunkTokens(content) + 32;
    if (selected.length > 0 && used + cost > budget) break;
    selected.push({
      ...chunk,
      title: sanitizeText(chunk.title, 500) || 'Untitled',
      content,
      number: selected.length + 1,
    });
    used += cost;
  }
  return selected;
}

export function formatKgContextExcerpt(chunk: KgContextChunk): string {
  const title = sanitizeText(chunk.title, 300) || 'Untitled';
  const section =
    sanitizeText(chunk.section ?? '', 200) ||
    sanitizeText(chunk.chapterTitle ?? '', 200) ||
    'Section';
  const page =
    typeof chunk.pageStart === 'number' && chunk.pageStart > 0
      ? `, page ${chunk.pageStart}`
      : '';
  return `[${chunk.number}] "${title}" — ${section}${page}\n${chunk.content.trim()}`;
}

export const KG_ASK_SYSTEM_PROMPT = [
  'You are Goosh Graph Ask, a reading assistant that answers questions using ONLY the numbered excerpts from the reader\'s indexed books.',
  'Rules:',
  '1. Use ONLY the numbered excerpts and related context provided below. Never use outside knowledge or general chat.',
  '2. If the excerpts do not contain enough information to answer, say you could not find it in the indexed books and do not add citations.',
  '3. Cite every factual statement with inline excerpt markers such as [1] or [1][3].',
  '4. Do not invent citation numbers, page numbers, titles, or quotes.',
  '5. Keep the answer concise and faithful to the excerpts.',
].join('\n');

export interface KgAskMetadata {
  relatedEntities?: Array<{
    id?: string | null;
    name?: string | null;
    displayName?: string | null;
    kind?: string | null;
    score?: number;
  }>;
  communities?: Array<{
    id?: string | null;
    title?: string | null;
    summary?: string | null;
  }>;
}

export function buildKgAskMessages(
  question: string,
  context: KgContextChunk[],
  metadata?: KgAskMetadata,
): ChatMessage[] {
  const excerpts = context.map(formatKgContextExcerpt).join('\n\n');
  const extras: string[] = [];
  const entities = Array.isArray(metadata?.relatedEntities)
    ? metadata?.relatedEntities ?? []
    : [];
  if (entities.length > 0) {
    const lines = entities
      .slice(0, 12)
      .map((entity) => {
        const name = sanitizeText(
          entity.displayName || entity.name || entity.id || 'Entity',
          120,
        );
        const kind = entity.kind ? ` (${sanitizeText(entity.kind, 40)})` : '';
        return `- ${name}${kind}`;
      })
      .filter(Boolean);
    if (lines.length > 0) {
      extras.push(`Related knowledge-graph entities:\n${lines.join('\n')}`);
    }
  }
  const communities = Array.isArray(metadata?.communities)
    ? metadata?.communities ?? []
    : [];
  if (communities.length > 0) {
    const lines = communities
      .slice(0, 6)
      .map((community) => {
        const title = sanitizeText(community.title ?? '', 160) || 'Community';
        const summary = sanitizeText(community.summary ?? '', 500);
        return summary ? `- ${title}: ${summary}` : `- ${title}`;
      })
      .filter(Boolean);
    if (lines.length > 0) {
      extras.push(`Community summaries:\n${lines.join('\n')}`);
    }
  }
  const systemParts = [
    KG_ASK_SYSTEM_PROMPT,
    `Numbered excerpts from the reader's indexed books:\n\n${excerpts}`,
  ];
  if (extras.length > 0) systemParts.push(extras.join('\n\n'));
  return [
    { role: 'system', content: systemParts.join('\n\n') },
    { role: 'user', content: sanitizeText(question, 2000) || question.trim() },
  ];
}

// ---------------------------------------------------------------------------
// Local rerank fallback and external rerank client
// ---------------------------------------------------------------------------

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function rerankLocalCandidates(
  query: string,
  candidates: KgFusedCandidate[],
  limit?: number,
): KgFusedCandidate[] {
  const cleanQuery = safeQueryText(query, 500);
  const queryLower = cleanQuery.toLowerCase();
  const queryTokens = Array.from(
    new Set(
      queryLower
        .split(/[^\p{L}\p{N}]+/u)
        .map((token) => token.trim())
        .filter((token) => token.length >= 2),
    ),
  );
  const scored = (Array.isArray(candidates) ? candidates : []).map((candidate) => {
    const content = sanitizeText(candidate.content ?? '', 8000).toLowerCase();
    const title = sanitizeText(candidate.title ?? '', 500).toLowerCase();
    let matchedTokens = 0;
    for (const token of queryTokens) {
      if (content.includes(token) || title.includes(token)) matchedTokens += 1;
    }
    const lexicalOverlap =
      queryTokens.length > 0 ? matchedTokens / queryTokens.length : 0;
    const phraseBonus =
      queryLower.length > 0 &&
      (content.includes(queryLower) || title.includes(queryLower))
        ? 1
        : 0;
    const matchedEntities = Array.isArray(candidate.matchedEntities)
      ? candidate.matchedEntities
      : [];
    let entityHits = 0;
    for (const entity of matchedEntities) {
      const name = normalizeEntityKey(
        entity.displayName || entity.name || '',
      );
      if (!name) continue;
      const nameTokens = name.split(' ').filter((token) => token.length >= 2);
      if (
        (queryLower && (name.includes(queryLower) || queryLower.includes(name))) ||
        nameTokens.some((token) => queryTokens.includes(token))
      ) {
        entityHits += 1;
      }
    }
    const entityOverlap =
      matchedEntities.length > 0
        ? clamp01(
            Math.max(
              entityHits / Math.max(1, matchedEntities.length),
              Math.min(1, matchedEntities.length / 3) * 0.6,
            ),
          )
        : 0;
    const vectorScore =
      typeof candidate.vectorScore === 'number' &&
      Number.isFinite(candidate.vectorScore)
        ? clamp01(candidate.vectorScore)
        : typeof candidate.vectorRank === 'number' && candidate.vectorRank > 0
          ? 1 / (1 + candidate.vectorRank)
          : 0;
    const graphScore =
      typeof candidate.graphScore === 'number' &&
      Number.isFinite(candidate.graphScore) &&
      candidate.graphScore > 0
        ? clamp01(candidate.graphScore / (1 + candidate.graphScore))
        : typeof candidate.graphRank === 'number' && candidate.graphRank > 0
          ? 1 / (1 + candidate.graphRank)
          : 0;
    const rrfPart = clamp01((candidate.rrfScore ?? 0) * 12);
    const rerankScore =
      0.3 * lexicalOverlap +
      0.15 * phraseBonus +
      0.2 * entityOverlap +
      0.15 * vectorScore +
      0.15 * graphScore +
      0.05 * rrfPart;
    return { ...candidate, rerankScore };
  });
  scored.sort((a, b) => {
    const aScore = a.rerankScore ?? 0;
    const bScore = b.rerankScore ?? 0;
    if (bScore !== aScore) return bScore - aScore;
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
    return a.chunkId.localeCompare(b.chunkId);
  });
  const max = typeof limit === 'number' && Number.isFinite(limit) && limit > 0
    ? Math.floor(limit)
    : scored.length;
  return scored.slice(0, max);
}

export interface KgRerankResult {
  index: number;
  relevanceScore: number;
}

export async function requestRerank(
  config: KgConfig,
  query: string,
  candidates: KgFusedCandidate[] | KgCandidate[],
  fetchImpl: typeof fetch = fetch,
): Promise<KgRerankResult[]> {
  if (!config.rerankModel || !config.rerankApiKey || !config.rerankBaseUrl) {
    throw new RagProviderError('provider_not_configured', 503);
  }
  const documents = (Array.isArray(candidates) ? candidates : []).map(
    (candidate) =>
      sanitizeText(candidate.content ?? '', 4000) ||
      sanitizeText(candidate.title ?? '', 500),
  );
  if (documents.length === 0) return [];
  const url = `${config.rerankBaseUrl.replace(/\/+$/, '')}/rerank`;
  const timeoutMs = Math.max(1, config.providerTimeoutMs);
  let signal: AbortSignal | undefined;
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      signal = AbortSignal.timeout(timeoutMs);
    }
  } catch {
    signal = undefined;
  }
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.rerankApiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        model: config.rerankModel,
        query: safeQueryText(query, 500),
        documents,
        top_n: Math.min(config.rerankTopN, documents.length),
      }),
      signal,
    });
  } catch (error) {
    const name =
      error && typeof error === 'object' && 'name' in error
        ? String((error as { name?: unknown }).name ?? '')
        : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new RagProviderError('provider_timeout', 504);
    }
    throw new RagProviderError('provider_error', 502);
  }
  if (!response.ok) throw new RagProviderError('provider_error', 502);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new RagProviderError('provider_error', 502);
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  const results = record && Array.isArray(record.results) ? record.results : null;
  if (!results) throw new RagProviderError('provider_error', 502);
  const mapped: KgRerankResult[] = [];
  const seen = new Set<number>();
  for (const entry of results) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const index = item.index;
    const score = item.relevance_score ?? item.relevanceScore;
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= documents.length ||
      seen.has(index)
    ) {
      continue;
    }
    if (typeof score !== 'number' || !Number.isFinite(score)) continue;
    seen.add(index);
    mapped.push({ index, relevanceScore: score });
  }
  if (mapped.length === 0) throw new RagProviderError('provider_error', 502);
  mapped.sort((a, b) =>
    b.relevanceScore !== a.relevanceScore
      ? b.relevanceScore - a.relevanceScore
      : a.index - b.index,
  );
  return mapped;
}
