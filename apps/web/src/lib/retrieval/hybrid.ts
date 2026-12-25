import type {
  DocumentFormat,
  GraphEntity,
  GraphEvidenceItem,
  GraphRelation,
  GraphRelationKind,
  KnowledgeState,
} from '../../types';
import {
  buildSearchSnippet,
  filterMatchesDocument,
  noteHref,
  parseSearchQuery,
  readerHref,
} from '../search/query';
import type {
  NormalizedSearchFilters,
  SearchFilters,
  SearchQueryTerm,
  SearchResponse,
  SearchResultItem,
} from '../search/types';
import {
  foldKnowledgeText,
  normalizeKnowledgeKey,
} from '../knowledge/normalize';
import { safeRetrievalText } from './chunks';
import { normalizeVector, type VectorMatrix } from './vectors';
import type {
  GraphPath,
  GraphPathRelation,
  RelatedEntity,
  RelatedNote,
  RelatedNoteReason,
  RetrievalBackend,
  RetrievalCapabilities,
  RetrievalCapabilityReason,
  RetrievalChunk,
  RetrievalDiagnostics,
  RetrievalDocumentMeta,
  RetrievalRequest,
  RetrievalResponse,
  RetrievalResultItem,
  RetrievalSemanticState,
  RetrievalSignals,
  RrfWeights,
} from './types';

export const DEFAULT_RRF_WEIGHTS: RrfWeights = {
  lexical: 1.0,
  vector: 1.1,
  graph: 0.8,
};
export const DEFAULT_RRF_K = 60;
export const DEFAULT_RETRIEVAL_LIMIT = 10;
export const MAX_RETRIEVAL_LIMIT = 50;
export const DEFAULT_MAX_PER_DOCUMENT = 3;
export const DEFAULT_MAX_CONTEXT_CHARS = 12_000;
export const MAX_ENTITY_BOOST_STEPS = 3;
export const ENTITY_BOOST_PER_HIT = 0.05;

export const RELATION_LABELS: Record<GraphRelationKind, string> = {
  links_to: 'links to',
  has_heading: 'has heading',
  has_tag: 'has tag',
  has_alias: 'has alias',
  extracts_from: 'extracts from',
  co_occurs_with: 'co-occurs with',
  is_a: 'is a',
  refers_to: 'refers to',
  described_in: 'described in',
};

export type GraphSignalState =
  | { status: 'ready'; state: KnowledgeState }
  | { status: 'rebuilding'; state: null }
  | { status: 'missing'; state: null }
  | { status: 'error'; state: null };

export interface HybridRetrievalDeps {
  getChunk(chunkId: string): RetrievalChunk | undefined;
  getChunksForDocument(documentId: string): RetrievalChunk[];
  findChunkForAnchor(
    documentId: string,
    anchor: { paragraphId?: string; blockId?: string; chapterId?: string },
  ): RetrievalChunk | undefined;
  getVectorMatrix(): VectorMatrix | null;
  getIndexSnapshot(): {
    state: string;
    chunks: number;
    vectors: number;
    pendingChunks: number;
    semanticState: RetrievalSemanticState;
  };
  semanticCapability(): { available: boolean; reason: RetrievalCapabilityReason };
  embedQuery(text: string): Promise<Float32Array | null>;
  lexicalSearch(
    query: string,
    filters: SearchFilters,
    options: { limit: number },
  ): Promise<SearchResponse>;
  getDocumentsMeta(): Promise<RetrievalDocumentMeta[]>;
  getGraph(): Promise<GraphSignalState>;
  answersConfigured(): Promise<boolean>;
  now?(): number;
  weights?: Partial<RrfWeights>;
  rrfK?: number;
  maxPerDocument?: number;
  maxContextChars?: number;
  candidateLimit?: number;
  maxGraphSeeds?: number;
  /** Test seam: precomputed embedding for the query (skips embedQuery). */
  queryEmbedding?: Float32Array | null;
}

interface GraphCandidate {
  chunk: RetrievalChunk;
  rank: number;
  score: number;
}

interface GraphOutput {
  candidates: GraphCandidate[];
  relatedEntities: RelatedEntity[];
  relatedNotes: RelatedNote[];
  graphPaths: GraphPath[];
  matchedNames: string[];
}

/* ---------- Small helpers ---------- */

function nowMs(deps: HybridRetrievalDeps): number {
  if (deps.now) return deps.now();
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function clampLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_RETRIEVAL_LIMIT;
  }
  return Math.max(1, Math.min(MAX_RETRIEVAL_LIMIT, Math.floor(value)));
}

function isWordChar(value: string | undefined): boolean {
  return Boolean(value && /[\p{L}\p{N}]/u.test(value));
}

/** Boundary-aware phrase match on folded text (Unicode letters/digits). */
export function containsFoldedPhrase(
  foldedHaystack: string,
  foldedNeedle: string,
): boolean {
  if (!foldedNeedle) return false;
  let index = foldedHaystack.indexOf(foldedNeedle);
  while (index >= 0) {
    const before = index > 0 ? foldedHaystack[index - 1] : undefined;
    const after = foldedHaystack[index + foldedNeedle.length];
    if (!isWordChar(before) && !isWordChar(after)) return true;
    index = foldedHaystack.indexOf(foldedNeedle, index + 1);
  }
  return false;
}

function tokensFor(value: string): string[] {
  return value.match(/[\p{L}\p{N}]+/gu) ?? [];
}

function normalizeQueryForEmbedding(
  raw: string,
  normalizedTerms: string[],
): string {
  const cleaned = raw
    .replace(/(?:^|\s)(?:tag|format|collection):\S+/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || normalizedTerms.join(' ');
}

function toSearchFilters(filters: RetrievalRequest['filters']): SearchFilters {
  const next: SearchFilters = {};
  if (filters?.format) next.format = filters.format;
  if (filters?.tag) next.tag = filters.tag;
  if (filters?.collection) next.collection = filters.collection;
  return next;
}

export function buildAllowedDocuments(
  metas: RetrievalDocumentMeta[],
  filters: NormalizedSearchFilters,
  documentId?: string,
): Set<string> | null {
  const hasFilters =
    Boolean(documentId) ||
    filters.format.length > 0 ||
    filters.tag.length > 0 ||
    filters.collection.length > 0;
  if (!hasFilters) return null;
  const allowed = new Set<string>();
  for (const meta of metas) {
    if (documentId && meta.id !== documentId) continue;
    if (
      !filterMatchesDocument(
        {
          format: meta.format,
          tags: meta.tags,
          collections: meta.collections,
        },
        filters,
      )
    ) {
      continue;
    }
    allowed.add(meta.id);
  }
  return allowed;
}

/* ---------- Graph candidate resolution ---------- */

function entityNameScore(
  foldedQuery: string,
  queryTokens: string[],
  key: string,
): number {
  if (!key) return 0;
  const folded = normalizeKnowledgeKey(key);
  if (!folded) return 0;
  if (foldedQuery === folded) return 4;
  if (containsFoldedPhrase(foldedQuery, folded)) {
    return 3 + Math.min(1, folded.length / 60);
  }
  const entityTokens = tokensFor(folded);
  if (entityTokens.length === 0) return 0;
  let hits = 0;
  for (const token of entityTokens) {
    if (token.length < 2) continue;
    if (
      queryTokens.some(
        (queryToken) =>
          queryToken === token ||
          (token.length >= 3 && queryToken.length >= 3 && queryToken.startsWith(token)),
      )
    ) {
      hits += 1;
    }
  }
  if (hits === 0) return 0;
  if (entityTokens.length === 1 && hits === 1 && entityTokens[0].length < 3) return 0;
  if (hits === 1 && entityTokens.length > 2) return 0;
  return (hits / entityTokens.length) * 2;
}

/** Resolves query terms against folded entity names/aliases and picks seeds. */
export function resolveGraphSeeds(
  state: KnowledgeState,
  query: string,
  normalizedTerms: string[],
  maxSeeds = 4,
): GraphEntity[] {
  const foldedQuery = normalizeKnowledgeKey(query);
  if (!foldedQuery) return [];
  const queryTokens = [
    ...new Set([...normalizedTerms, ...tokensFor(foldedQuery)].map((token) => normalizeKnowledgeKey(token))),
  ].filter(Boolean);
  const scored: Array<{ entity: GraphEntity; score: number }> = [];
  for (const entity of state.entities) {
    let best = entityNameScore(foldedQuery, queryTokens, entity.displayName);
    best = Math.max(best, entityNameScore(foldedQuery, queryTokens, entity.normalizedName));
    for (const alias of entity.aliases ?? []) {
      best = Math.max(best, entityNameScore(foldedQuery, queryTokens, alias));
    }
    if (best >= 1) scored.push({ entity, score: best });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.entity.occurrences - a.entity.occurrences ||
      a.entity.id.localeCompare(b.entity.id),
  );
  return scored.slice(0, maxSeeds).map((entry) => entry.entity);
}

export function resolveRelationHints(
  query: string,
  normalizedTerms: string[],
): Set<GraphRelationKind> {
  const foldedQuery = normalizeKnowledgeKey(query);
  const tokenSet = new Set(normalizedTerms);
  const hints = new Set<GraphRelationKind>();
  for (const [kind, label] of Object.entries(RELATION_LABELS) as Array<
    [GraphRelationKind, string]
  >) {
    const foldedLabel = foldKnowledgeText(label);
    if (containsFoldedPhrase(foldedQuery, foldedLabel)) {
      hints.add(kind);
      continue;
    }
    const labelTokens = tokensFor(foldedLabel).filter((token) => token.length >= 4);
    if (labelTokens.length > 0 && labelTokens.every((token) => tokenSet.has(token))) {
      hints.add(kind);
    }
  }
  return hints;
}

function evidenceHrefFor(
  evidence: GraphEvidenceItem,
  documentsMeta: Map<string, RetrievalDocumentMeta>,
): string {
  const meta = documentsMeta.get(evidence.documentId);
  if (meta?.format === 'markdown') return noteHref(evidence.documentId);
  return readerHref(
    evidence.documentId,
    evidence.chapterId ?? null,
    evidence.paragraphId ?? null,
  );
}

export interface GraphCandidateInput {
  state: KnowledgeState;
  query: string;
  normalizedTerms: string[];
  allowedDocuments: Set<string> | null;
  documentsMeta: Map<string, RetrievalDocumentMeta>;
  findChunkForAnchor: (
    documentId: string,
    anchor: { paragraphId?: string; blockId?: string; chapterId?: string },
  ) => RetrievalChunk | undefined;
  graphLimit: number;
  maxSeeds?: number;
}

/**
 * Phase 4 graph → local passage candidates: resolve query entities, expand
 * 1–2 hops through relations, map evidence anchors to chunks, and collect
 * related entities, notes and compact graph paths. Pure and deterministic.
 */
export function runGraphCandidates(input: GraphCandidateInput): GraphOutput {
  const {
    state,
    query,
    normalizedTerms,
    allowedDocuments,
    documentsMeta,
    findChunkForAnchor,
    graphLimit,
  } = input;
  const empty: GraphOutput = {
    candidates: [],
    relatedEntities: [],
    relatedNotes: [],
    graphPaths: [],
    matchedNames: [],
  };
  const seeds = resolveGraphSeeds(state, query, normalizedTerms, input.maxSeeds ?? 4);
  if (seeds.length === 0) return empty;
  const relationHints = resolveRelationHints(query, normalizedTerms);
  const entityById = new Map(state.entities.map((entity) => [entity.id, entity]));

  interface NodeState {
    entityId: string;
    score: number;
    depth: number;
    parentId: string | null;
    relation: GraphRelation | null;
    rootSeedId: string;
  }
  const best = new Map<string, NodeState>();
  const order: NodeState[] = [];
  for (const seed of seeds) {
    const seedScore = Math.max(
      1,
      entityNameScore(
        normalizeKnowledgeKey(query),
        normalizedTerms,
        seed.displayName,
      ),
    );
    const node: NodeState = {
      entityId: seed.id,
      score: seedScore,
      depth: 0,
      parentId: null,
      relation: null,
      rootSeedId: seed.id,
    };
    best.set(seed.id, node);
    order.push(node);
  }

  const adjacency = new Map<
    string,
    Array<{ otherId: string; relation: GraphRelation }>
  >();
  for (const relation of state.relations) {
    if (!entityById.has(relation.fromEntityId) || !entityById.has(relation.toEntityId)) {
      continue;
    }
    const fromList = adjacency.get(relation.fromEntityId) ?? [];
    fromList.push({ otherId: relation.toEntityId, relation });
    adjacency.set(relation.fromEntityId, fromList);
    const toList = adjacency.get(relation.toEntityId) ?? [];
    toList.push({ otherId: relation.fromEntityId, relation });
    adjacency.set(relation.toEntityId, toList);
  }

  const MAX_VISITED = 48;
  const frontier = [...order].sort(
    (a, b) => b.score - a.score || a.entityId.localeCompare(b.entityId),
  );
  let visited = 0;
  while (frontier.length > 0 && visited < MAX_VISITED) {
    frontier.sort(
      (a, b) => b.score - a.score || a.entityId.localeCompare(b.entityId),
    );
    const node = frontier.shift()!;
    if ((best.get(node.entityId)?.score ?? 0) > node.score) continue;
    visited += 1;
    if (node.depth >= 2) continue;
    const edges = [...(adjacency.get(node.entityId) ?? [])].sort((a, b) => {
      const wa = a.relation.weight ?? 1;
      const wb = b.relation.weight ?? 1;
      return (
        wb - wa ||
        a.relation.kind.localeCompare(b.relation.kind) ||
        a.otherId.localeCompare(b.otherId) ||
        a.relation.id.localeCompare(b.relation.id)
      );
    });
    const hops = node.depth === 0 ? 10 : 4;
    let taken = 0;
    for (const edge of edges) {
      if (taken >= hops) break;
      if (best.has(edge.otherId)) continue;
      const weight = Math.max(0.1, edge.relation.weight ?? 1);
      const hintBoost = relationHints.has(edge.relation.kind) ? 1.25 : 1;
      const hopFactor = node.depth === 0 ? 0.5 : 0.3;
      const score = node.score * weight * hintBoost * hopFactor;
      if (score < 0.05) continue;
      const next: NodeState = {
        entityId: edge.otherId,
        score,
        depth: node.depth + 1,
        parentId: node.entityId,
        relation: edge.relation,
        rootSeedId: node.rootSeedId,
      };
      best.set(edge.otherId, next);
      order.push(next);
      frontier.push(next);
      taken += 1;
    }
  }

  // Map evidence anchors to chunks and collect path/support information.
  const chunkScores = new Map<string, { chunk: RetrievalChunk; score: number }>();
  const chunkEvidenceCount = new Map<string, number>();
  const evidenceHrefCache = new Map<string, string>();

  const mapEvidence = (
    evidence: GraphEvidenceItem,
  ): RetrievalChunk | undefined => {
    if (!evidence.documentId) return undefined;
    if (
      allowedDocuments &&
      !allowedDocuments.has(evidence.documentId)
    ) {
      return undefined;
    }
    if (!documentsMeta.has(evidence.documentId)) return undefined;
    return findChunkForAnchor(evidence.documentId, {
      paragraphId: evidence.paragraphId,
      blockId: evidence.blockId,
      chapterId: evidence.chapterId,
    });
  };

  const registerEvidence = (evidence: GraphEvidenceItem[], score: number) => {
    for (const item of evidence) {
      const chunk = mapEvidence(item);
      if (!chunk) continue;
      const existing = chunkScores.get(chunk.id);
      if (!existing || score > existing.score) {
        chunkScores.set(chunk.id, { chunk, score });
      }
      chunkEvidenceCount.set(
        chunk.id,
        (chunkEvidenceCount.get(chunk.id) ?? 0) + 1,
      );
    }
  };

  for (const seed of seeds) {
    const node = best.get(seed.id);
    if (!node) continue;
    registerEvidence(seed.evidence ?? [], node.score);
  }
  for (const node of order) {
    if (!node.relation) continue;
    registerEvidence(node.relation.evidence ?? [], node.score);
  }

  // Build compact paths for the best seeds / relations.
  const graphPaths: GraphPath[] = [];
  const sortedSeeds = [...seeds].sort((a, b) => {
    const sa = best.get(a.id)?.score ?? 0;
    const sb = best.get(b.id)?.score ?? 0;
    return sb - sa || a.id.localeCompare(b.id);
  });
  const pathCandidates = order
    .filter((node) => node.depth > 0 && node.relation)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.depth - b.depth ||
        a.entityId.localeCompare(b.entityId),
    );
  for (const seed of sortedSeeds.slice(0, 3)) {
    let count = 0;
    for (const node of pathCandidates) {
      if (node.rootSeedId !== seed.id) continue;
      if (count >= 4 || graphPaths.length >= 6) break;
      const chain: NodeState[] = [];
      let current: NodeState | undefined = node;
      while (current && current.depth > 0) {
        chain.unshift(current);
        current = current.parentId ? best.get(current.parentId) : undefined;
      }
      const relations = chain
        .map((entry) => entry.relation)
        .filter((relation): relation is GraphRelation => Boolean(relation));
      if (relations.length === 0) continue;
      const entities: GraphPath['entities'] = [];
      const pushEntity = (entity: GraphEntity | undefined) => {
        if (!entity) return;
        if (entities.some((item) => item.id === entity.id)) return;
        entities.push({
          id: entity.id,
          name: entity.displayName,
          kind: entity.kind,
        });
      };
      pushEntity(entityById.get(seed.id));
      for (const relation of relations) {
        pushEntity(entityById.get(relation.fromEntityId));
        pushEntity(entityById.get(relation.toEntityId));
      }
      const evidenceSet = new Map<string, GraphEvidenceItem>();
      const mappedRelations: GraphPathRelation[] = relations.map((relation) => {
        const evidence = relation.evidence ?? [];
        for (const item of evidence) {
          const key = `${item.documentId}:${item.chapterId ?? ''}:${item.paragraphId ?? ''}:${item.blockId ?? ''}:${item.snippet}`;
          evidenceSet.set(key, item);
        }
        return {
          id: relation.id,
          kind: relation.kind,
          label: RELATION_LABELS[relation.kind] ?? relation.kind,
          fromEntityId: relation.fromEntityId,
          toEntityId: relation.toEntityId,
          fromName: entityById.get(relation.fromEntityId)?.displayName ?? relation.fromEntityId,
          toName: entityById.get(relation.toEntityId)?.displayName ?? relation.toEntityId,
          evidence,
          evidenceHrefs: evidence.map((item) => {
            const cacheKey = `${item.documentId}:${item.chapterId ?? ''}:${item.paragraphId ?? ''}:${item.blockId ?? ''}`;
            const cached = evidenceHrefCache.get(cacheKey);
            if (cached) return cached;
            const href = evidenceHrefFor(item, documentsMeta);
            evidenceHrefCache.set(cacheKey, href);
            return href;
          }),
        };
      });
      const chunkIds: string[] = [];
      for (const evidence of evidenceSet.values()) {
        const chunk = mapEvidence(evidence);
        if (chunk) chunkIds.push(chunk.id);
      }
      graphPaths.push({
        id: `path:${seed.id}:${node.entityId}`,
        seedEntityId: seed.id,
        seedName: seed.displayName,
        entities,
        relations: mappedRelations,
        resultChunkIds: [...new Set(chunkIds)].sort(),
      });
      count += 1;
    }
  }

  const candidates: GraphCandidate[] = [...chunkScores.values()]
    .map((entry) => ({
      chunk: entry.chunk,
      score:
        entry.score +
        Math.min(0.25, (chunkEvidenceCount.get(entry.chunk.id) ?? 1) * 0.05),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.chunk.id.localeCompare(b.chunk.id),
    )
    .slice(0, Math.max(0, graphLimit))
    .map((entry, index) => ({
      chunk: entry.chunk,
      score: entry.score,
      rank: index + 1,
    }));

  // Related entities: seeds plus expanded neighbours, ranked deterministically.
  const relatedEntities: RelatedEntity[] = order
    .map((node) => {
      const entity = entityById.get(node.entityId);
      if (!entity) return null;
      return {
        id: entity.id,
        name: entity.displayName,
        kind: entity.kind,
        score: node.score,
        occurrences: entity.occurrences,
        documentIds: entity.documentIds ?? [],
        evidence: entity.evidence ?? [],
      };
    })
    .filter((entry): entry is RelatedEntity => entry !== null)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.occurrences - a.occurrences ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 8);

  // Related notes/documents tied to matched entities, links and evidence.
  // Linked documents can also appear as ranked passages; keeping them here
  // surfaces the graph relationship (and its link/backlink reason) alongside
  // the passage cards.
  const noteScores = new Map<
    string,
    { documentId: string; reason: RelatedNoteReason; score: number; snippet?: string }
  >();
  const proposeNote = (
    documentId: string,
    reason: RelatedNoteReason,
    score: number,
    snippet?: string,
  ) => {
    if (!documentId) return;
    if (allowedDocuments && !allowedDocuments.has(documentId)) return;
    if (!documentsMeta.has(documentId)) return;
    const existing = noteScores.get(documentId);
    const strongerReason =
      existing?.reason === 'entity' && reason !== 'entity';
    if (!existing || score > existing.score || (score === existing.score && strongerReason)) {
      noteScores.set(documentId, { documentId, reason, score, snippet });
    }
  };
  const visitedDocumentIds = new Set<string>();
  for (const node of order) {
    const entity = entityById.get(node.entityId);
    if (entity?.kind === 'document') {
      // Document entities are keyed `ge:doc:<documentId>`; `documentIds` can
      // also carry mentioning/provenance documents, which surface as related
      // notes only through their links.
      const ownDocumentId = entity.id.startsWith('ge:doc:')
        ? entity.id.slice('ge:doc:'.length)
        : entity.documentIds?.[0];
      if (ownDocumentId) {
        visitedDocumentIds.add(ownDocumentId);
        proposeNote(ownDocumentId, 'entity', node.score);
      }
    }
    if (node.relation && entity) {
      if (
        node.relation.kind === 'links_to' ||
        node.relation.kind === 'extracts_from'
      ) {
        const reason: RelatedNoteReason =
          node.relation.kind === 'links_to' ? 'link' : 'extract';
        for (const evidence of node.relation.evidence ?? []) {
          visitedDocumentIds.add(evidence.documentId);
          proposeNote(
            evidence.documentId,
            reason,
            node.score,
            evidence.snippet,
          );
        }
      }
      const otherId =
        node.relation.fromEntityId === node.entityId
          ? node.relation.toEntityId
          : node.relation.fromEntityId;
      const other = entityById.get(otherId);
      if (other?.kind === 'document') {
        const reason: RelatedNoteReason =
          node.relation.kind === 'links_to'
            ? 'link'
            : node.relation.kind === 'extracts_from'
              ? 'extract'
              : node.relation.kind === 'refers_to' ||
                  node.relation.kind === 'described_in'
                ? 'related'
                : 'entity';
        const snippet = node.relation.evidence?.[0]?.snippet;
        const ownDocumentId = other.id.startsWith('ge:doc:')
          ? other.id.slice('ge:doc:'.length)
          : other.documentIds?.[0];
        if (ownDocumentId) {
          visitedDocumentIds.add(ownDocumentId);
          proposeNote(ownDocumentId, reason, node.score, snippet);
        }
      }
    }
  }
  for (const link of state.links) {
    if (link.targetDocumentId && visitedDocumentIds.has(link.targetDocumentId)) {
      proposeNote(link.fromDocumentId, 'backlink', 0.4, link.contextSnippet);
    }
  }
  const relatedNotes: RelatedNote[] = [...noteScores.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.documentId.localeCompare(b.documentId),
    )
    .slice(0, 6)
    .map((entry) => {
      const meta = documentsMeta.get(entry.documentId)!;
      return {
        documentId: entry.documentId,
        title: meta.title || 'Untitled',
        format: meta.format,
        reason: entry.reason,
        score: entry.score,
        href:
          meta.format === 'markdown'
            ? noteHref(entry.documentId)
            : readerHref(entry.documentId, null, null),
        ...(entry.snippet ? { snippet: entry.snippet } : {}),
      };
    });

  const matchedNames = [
    ...new Set(
      order
        .flatMap((node) => {
          const entity = entityById.get(node.entityId);
          if (!entity) return [];
          return [
            entity.displayName,
            entity.normalizedName,
            ...(entity.aliases ?? []),
          ];
        })
        .map((name) => normalizeKnowledgeKey(name))
        .filter((name) => name.length >= 3),
    ),
  ];

  return {
    candidates,
    relatedEntities,
    relatedNotes,
    graphPaths,
    matchedNames,
  };
}

/* ---------- Candidate generation ---------- */

interface LexicalCandidate {
  chunk: RetrievalChunk;
  rank: number;
  score: number;
}

function chooseDocumentChunk(
  deps: HybridRetrievalDeps,
  item: SearchResultItem,
  terms: SearchQueryTerm[],
): RetrievalChunk | undefined {
  if (item.paragraphId) {
    return deps.findChunkForAnchor(item.documentId, {
      paragraphId: item.paragraphId,
      chapterId: item.chapterId ?? undefined,
    });
  }
  const chunks = deps.getChunksForDocument(item.documentId);
  if (chunks.length === 0) return undefined;
  if (terms.length === 0) return chunks[0];
  let best: { chunk: RetrievalChunk; hits: number } | null = null;
  for (const chunk of chunks) {
    let hits = 0;
    const lowered = foldKnowledgeText(safeRetrievalText(chunk.text));
    for (const term of terms) {
      const needle = term.tokens[0];
      if (needle && lowered.includes(needle)) hits += 1;
    }
    if (hits > 0 && (!best || hits > best.hits)) {
      best = { chunk, hits };
    }
  }
  return best?.chunk ?? chunks[0];
}

function lexicalCandidatesFromResponse(
  deps: HybridRetrievalDeps,
  response: SearchResponse,
  terms: SearchQueryTerm[],
  limit: number,
): LexicalCandidate[] {
  const out: LexicalCandidate[] = [];
  const seen = new Set<string>();
  for (const item of response.items) {
    if (out.length >= limit) break;
    const chunk = chooseDocumentChunk(deps, item, terms);
    if (!chunk) continue;
    if (seen.has(chunk.id)) continue;
    seen.add(chunk.id);
    out.push({
      chunk,
      rank: out.length + 1,
      score: item.score,
    });
  }
  return out;
}

interface VectorCandidate {
  chunk: RetrievalChunk;
  rank: number;
  score: number;
}

function buildVectorCandidates(
  deps: HybridRetrievalDeps,
  queryVector: Float32Array,
  limit: number,
  allowedDocuments: Set<string> | null,
): VectorCandidate[] {
  const matrix = deps.getVectorMatrix();
  if (!matrix || matrix.rowCount === 0) return [];
  if (queryVector.length !== matrix.dim) return [];
  const hits = matrix.topK(queryVector, limit, allowedDocuments);
  const out: VectorCandidate[] = [];
  for (const hit of hits) {
    const chunk = deps.getChunk(hit.chunkId);
    if (!chunk) continue;
    out.push({
      chunk,
      rank: out.length + 1,
      score: hit.score,
    });
  }
  return out;
}

/* ---------- Fusion ---------- */

interface FusedCandidate {
  chunk: RetrievalChunk;
  signals: RetrievalSignals;
  rrfScore: number;
  score: number;
}

function cloneSignals(signals: RetrievalSignals): RetrievalSignals {
  const next: RetrievalSignals = {};
  if (signals.lexicalRank !== undefined) next.lexicalRank = signals.lexicalRank;
  if (signals.vectorRank !== undefined) next.vectorRank = signals.vectorRank;
  if (signals.graphRank !== undefined) next.graphRank = signals.graphRank;
  if (signals.lexicalScore !== undefined) next.lexicalScore = signals.lexicalScore;
  if (signals.vectorScore !== undefined) next.vectorScore = signals.vectorScore;
  if (signals.graphScore !== undefined) next.graphScore = signals.graphScore;
  return next;
}

function entityOverlapBoost(
  text: string,
  matchedNames: string[],
): { factor: number; overlap: number } {
  if (matchedNames.length === 0) return { factor: 1, overlap: 0 };
  const folded = foldKnowledgeText(text);
  let overlap = 0;
  for (const name of matchedNames) {
    if (name.length < 3) continue;
    if (folded.includes(name)) {
      overlap += 1;
      if (overlap >= MAX_ENTITY_BOOST_STEPS) break;
    }
  }
  return {
    factor: 1 + ENTITY_BOOST_PER_HIT * Math.min(overlap, MAX_ENTITY_BOOST_STEPS),
    overlap,
  };
}

function isEvidenceHrefSafe(href: string): boolean {
  return href.startsWith('/reader/') || href.startsWith('/note/');
}

/* ---------- Main local hybrid retrieval ---------- */

/**
 * Local Graph RAG retrieval:
 *  - lexical (Phase 2 search index) and vector (on-device embeddings) and graph
 *    (Phase 4 knowledge graph) candidates are generated concurrently;
 *  - lists are fused with weighted Reciprocal Rank Fusion, k = 60, weights
 *    lexical 1.0 / vector 1.1 / graph 0.8 by default;
 *  - candidates are deduped by chunk id, filtered by format/tag/collection
 *    (and optional document), then get a deterministic multiplicative entity
 *    overlap boost (max +15%) on top of the RRF score;
 *  - results are sorted by fused score then document id / chunk order / id,
 *    capped per document (default 3) and by total context characters
 *    (default 12,000) for diversity and bounded prompt context;
 *  - any unavailable or failing signal degrades cleanly and is reported in
 *    `capabilities` instead of failing the query.
 */
export async function retrieveLocalHybrid(
  request: RetrievalRequest,
  deps: HybridRetrievalDeps,
): Promise<RetrievalResponse> {
  const started = nowMs(deps);
  const query = request.query ?? '';
  const parsed = parseSearchQuery(query, toSearchFilters(request.filters));
  const documentId = request.filters?.documentId;
  const weights: RrfWeights = {
    ...DEFAULT_RRF_WEIGHTS,
    ...(deps.weights ?? {}),
  };
  const rrfK = deps.rrfK ?? DEFAULT_RRF_K;
  const limit = clampLimit(request.limit);
  const candidateLimit = Math.max(1, deps.candidateLimit ?? Math.max(limit * 3, 30));

  const semanticCapability = deps.semanticCapability();
  const graphStatePromise = deps.getGraph().catch(
    (): GraphSignalState => ({ status: 'error', state: null }),
  );
  const answersPromise = deps.answersConfigured().catch(() => false);
  const documentsMetaPromise = deps.getDocumentsMeta().catch(
    () => [] as RetrievalDocumentMeta[],
  );

  const idle = !parsed.hasText;
  const graphStateEarly = await graphStatePromise;

  let semanticAvailable = semanticCapability.available;
  let semanticReason: RetrievalCapabilityReason = semanticCapability.reason;
  let graphAvailable = graphStateEarly.status === 'ready';
  let graphReason: RetrievalCapabilityReason =
    graphStateEarly.status === 'ready'
      ? 'available'
      : graphStateEarly.status === 'rebuilding'
        ? 'graph-rebuilding'
        : graphStateEarly.status === 'error'
          ? 'graph-error'
          : 'graph-not-ready';
  let lexicalAvailable = true;
  let lexicalReason: RetrievalCapabilityReason = 'available';
  const answersConfigured = await answersPromise;

  if (idle) {
    const documentsMeta = await documentsMetaPromise;
    void documentsMeta;
    const index = deps.getIndexSnapshot();
    const capabilities: RetrievalCapabilities = {
      lexical: true,
      semantic: semanticAvailable,
      graph: graphAvailable,
      answers: answersConfigured,
      reasons: {
        lexical: 'available',
        semantic: semanticReason,
        graph: graphReason,
        answers: answersConfigured ? 'available' : 'answers-not-configured',
      },
    };
    return {
      query,
      normalizedTerms: parsed.normalizedTerms,
      filters: parsed.filters,
      idle: true,
      capabilities,
      results: [],
      relatedEntities: [],
      relatedNotes: [],
      graphPaths: [],
      total: 0,
      truncated: false,
      contextChars: 0,
      diagnostics: {
        timingMs: {
          total: nowMs(deps) - started,
          lexical: 0,
          vector: 0,
          graph: 0,
          fusion: 0,
        },
        candidates: {
          lexical: 0,
          vector: 0,
          graph: 0,
          fused: 0,
          droppedByFilters: 0,
          droppedByPerDocumentCap: 0,
          droppedByBudget: 0,
          droppedByLimit: 0,
        },
        index: {
          state: deps.getIndexSnapshot().state as RetrievalDiagnostics['index']['state'],
          chunks: index.chunks,
          vectors: index.vectors,
          pendingChunks: index.pendingChunks,
        },
        semanticState: index.semanticState,
        graphState: graphStateEarly.status,
        rrf: { weights, k: rrfK },
      },
    };
  }

  const documentsMeta = await documentsMetaPromise;
  const documentsMetaMap = new Map(documentsMeta.map((meta) => [meta.id, meta]));
  const allowedDocuments = buildAllowedDocuments(
    documentsMeta,
    parsed.filters,
    documentId,
  );
  const lexLimit = candidateLimit;
  const vectorLimit = candidateLimit;
  const graphLimit = Math.max(1, Math.min(candidateLimit, 24));

  let lexicalTime = 0;
  let vectorTime = 0;
  let graphTime = 0;

  // --- Parallel candidate generation ---
  const lexicalPromise = (async (): Promise<LexicalCandidate[]> => {
    const branchStart = nowMs(deps);
    try {
      const response = await deps.lexicalSearch(query, toSearchFilters(request.filters), {
        limit: lexLimit,
      });
      const candidates = lexicalCandidatesFromResponse(
        deps,
        response,
        parsed.terms,
        lexLimit,
      );
      return candidates;
    } catch {
      lexicalAvailable = false;
      lexicalReason = 'lexical-error';
      return [];
    } finally {
      lexicalTime = nowMs(deps) - branchStart;
    }
  })();

  const vectorPromise = (async (): Promise<{
    candidates: VectorCandidate[];
    semanticAvailable: boolean;
    semanticReason: RetrievalCapabilityReason;
  }> => {
    const branchStart = nowMs(deps);
    let available = semanticAvailable;
    let reason = semanticReason;
    const candidates: VectorCandidate[] = [];
    try {
      if (!available) {
        return { candidates, semanticAvailable: available, semanticReason: reason };
      }
      const matrix = deps.getVectorMatrix();
      if (!matrix || matrix.rowCount === 0) {
        available = false;
        reason = 'no-vectors';
        return { candidates, semanticAvailable: available, semanticReason: reason };
      }
      const embedderInput = normalizeQueryForEmbedding(
        query,
        parsed.normalizedTerms,
      );
      let queryVector: Float32Array | null;
      if (deps.queryEmbedding !== undefined) {
        queryVector = deps.queryEmbedding;
      } else {
        queryVector = await deps.embedQuery(embedderInput);
      }
      if (!queryVector) {
        available = false;
        reason = 'model-not-enabled';
        return { candidates, semanticAvailable: available, semanticReason: reason };
      }
      if (queryVector.length !== matrix.dim) {
        available = false;
        reason = 'embedding-error';
        return { candidates, semanticAvailable: available, semanticReason: reason };
      }
      candidates.push(
        ...buildVectorCandidates(
          deps,
          normalizeVector(queryVector),
          vectorLimit,
          allowedDocuments,
        ),
      );
      return { candidates, semanticAvailable: available, semanticReason: reason };
    } catch (error) {
      console.warn('Local retrieval: query embedding failed', error);
      return {
        candidates: [],
        semanticAvailable: false,
        semanticReason: 'embedding-error',
      };
    } finally {
      vectorTime = nowMs(deps) - branchStart;
    }
  })();

  const graphPromise = (async (): Promise<GraphOutput> => {
    const branchStart = nowMs(deps);
    try {
      if (!graphAvailable || !graphStateEarly.state) {
        return {
          candidates: [],
          relatedEntities: [],
          relatedNotes: [],
          graphPaths: [],
          matchedNames: [],
        };
      }
      return runGraphCandidates({
        state: graphStateEarly.state,
        query,
        normalizedTerms: parsed.normalizedTerms,
        allowedDocuments,
        documentsMeta: documentsMetaMap,
        findChunkForAnchor: (documentIdValue, anchor) =>
          deps.findChunkForAnchor(documentIdValue, anchor),
        graphLimit,
        maxSeeds: deps.maxGraphSeeds,
      });
    } catch {
      graphAvailable = false;
      graphReason = 'graph-error';
      return {
        candidates: [],
        relatedEntities: [],
        relatedNotes: [],
        graphPaths: [],
        matchedNames: [],
      };
    } finally {
      graphTime = nowMs(deps) - branchStart;
    }
  })();

  const [lexicalCandidates, vectorResult, graphOutput] = await Promise.all([
    lexicalPromise,
    vectorPromise,
    graphPromise,
  ]);
  semanticAvailable = vectorResult.semanticAvailable;
  semanticReason = vectorResult.semanticReason;

  const fusionStart = nowMs(deps);
  const byChunk = new Map<string, FusedCandidate>();
  let droppedByFilters = 0;
  const ensureCandidate = (chunk: RetrievalChunk): FusedCandidate | null => {
    if (allowedDocuments && !allowedDocuments.has(chunk.documentId)) {
      droppedByFilters += 1;
      return null;
    }
    if (!documentsMetaMap.has(chunk.documentId)) {
      droppedByFilters += 1;
      return null;
    }
    let entry = byChunk.get(chunk.id);
    if (!entry) {
      entry = {
        chunk,
        signals: {},
        rrfScore: 0,
        score: 0,
      };
      byChunk.set(chunk.id, entry);
    }
    return entry;
  };

  for (const candidate of lexicalCandidates) {
    const entry = ensureCandidate(candidate.chunk);
    if (!entry) continue;
    entry.signals.lexicalRank = candidate.rank;
    entry.signals.lexicalScore = candidate.score;
    entry.rrfScore += weights.lexical / (rrfK + candidate.rank);
  }
  if (semanticAvailable) {
    for (const candidate of vectorResult.candidates) {
      const entry = ensureCandidate(candidate.chunk);
      if (!entry) continue;
      entry.signals.vectorRank = candidate.rank;
      entry.signals.vectorScore = candidate.score;
      entry.rrfScore += weights.vector / (rrfK + candidate.rank);
    }
  }
  if (graphAvailable) {
    for (const candidate of graphOutput.candidates) {
      const entry = ensureCandidate(candidate.chunk);
      if (!entry) continue;
      entry.signals.graphRank = candidate.rank;
      entry.signals.graphScore = candidate.score;
      entry.rrfScore += weights.graph / (rrfK + candidate.rank);
    }
  }

  const fused: FusedCandidate[] = [];
  for (const entry of byChunk.values()) {
    const boost = entityOverlapBoost(entry.chunk.text, graphOutput.matchedNames);
    const signals = cloneSignals(entry.signals);
    if (boost.factor !== 1) signals.entityBoost = Number(boost.factor.toFixed(4));
    entry.signals = signals;
    entry.score = entry.rrfScore * boost.factor;
    fused.push(entry);
  }
  fused.sort(
    (a, b) =>
      b.score - a.score ||
      a.chunk.documentId.localeCompare(b.chunk.documentId) ||
      a.chunk.orderIndex - b.chunk.orderIndex ||
      a.chunk.id.localeCompare(b.chunk.id),
  );

  const maxPerDocument = Math.max(1, deps.maxPerDocument ?? DEFAULT_MAX_PER_DOCUMENT);
  const maxContextChars = Math.max(
    1000,
    deps.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS,
  );
  const perDocument = new Map<string, number>();
  let droppedByPerDocumentCap = 0;
  let droppedByBudget = 0;
  let droppedByLimit = 0;
  let contextChars = 0;
  const selected: FusedCandidate[] = [];
  for (const entry of fused) {
    if (selected.length >= limit) {
      droppedByLimit += 1;
      continue;
    }
    const docCount = perDocument.get(entry.chunk.documentId) ?? 0;
    if (docCount >= maxPerDocument) {
      droppedByPerDocumentCap += 1;
      continue;
    }
    const length = entry.chunk.text.length;
    if (selected.length > 0 && contextChars + length > maxContextChars) {
      droppedByBudget += 1;
      continue;
    }
    selected.push(entry);
    perDocument.set(entry.chunk.documentId, docCount + 1);
    contextChars += length;
  }

  const results: RetrievalResultItem[] = selected.map((entry) => {
    const chunk = entry.chunk;
    const meta = documentsMetaMap.get(chunk.documentId)!;
    const text = safeRetrievalText(chunk.text);
    const snippet = buildSearchSnippet(text, parsed.terms, 90, 190);
    const format = meta.format as DocumentFormat;
    const href =
      format === 'markdown'
        ? noteHref(chunk.documentId)
        : readerHref(
            chunk.documentId,
            chunk.chapterId || null,
            chunk.paragraphId || null,
          );
    return {
      chunkId: chunk.id,
      documentId: chunk.documentId,
      title: meta.title || 'Untitled',
      format,
      chapterId: chunk.chapterId,
      chapterTitle: chunk.chapterTitle,
      paragraphId: chunk.paragraphId,
      paragraphIds: [...chunk.paragraphIds],
      ...(chunk.blockId ? { blockId: chunk.blockId } : {}),
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      text,
      snippet: snippet.snippet,
      matches: snippet.matches,
      signals: entry.signals,
      rrfScore: entry.rrfScore,
      score: entry.score,
      href,
      tags: [...meta.tags],
    };
  });

  const graphPaths = graphAvailable
    ? graphOutput.graphPaths.map((path) => ({
        ...path,
        relations: path.relations.map((relation) => ({
          ...relation,
          evidenceHrefs: relation.evidenceHrefs.filter(isEvidenceHrefSafe),
        })),
      }))
    : [];
  const relatedEntities = graphAvailable ? graphOutput.relatedEntities : [];
  const relatedNotes = graphAvailable ? graphOutput.relatedNotes : [];

  const fusionTime = nowMs(deps) - fusionStart;
  const index = deps.getIndexSnapshot();
  const capabilities: RetrievalCapabilities = {
    lexical: lexicalAvailable,
    semantic: semanticAvailable,
    graph: graphAvailable,
    answers: answersConfigured,
    reasons: {
      lexical: lexicalReason,
      semantic: semanticReason,
      graph: graphReason,
      answers: answersConfigured ? 'available' : 'answers-not-configured',
    },
  };

  return {
    query,
    normalizedTerms: parsed.normalizedTerms,
    filters: parsed.filters,
    idle: false,
    capabilities,
    results,
    relatedEntities,
    relatedNotes,
    graphPaths,
    total: fused.length,
    truncated: selected.length < fused.length,
    contextChars,
    diagnostics: {
      timingMs: {
        total: nowMs(deps) - started,
        lexical: lexicalTime,
        vector: vectorTime,
        graph: graphTime,
        fusion: fusionTime,
      },
      candidates: {
        lexical: lexicalCandidates.length,
        vector: vectorResult.candidates.length,
        graph: graphOutput.candidates.length,
        fused: fused.length,
        droppedByFilters,
        droppedByPerDocumentCap,
        droppedByBudget,
        droppedByLimit,
      },
      index: {
        state: index.state as RetrievalDiagnostics['index']['state'],
        chunks: index.chunks,
        vectors: index.vectors,
        pendingChunks: index.pendingChunks,
      },
      semanticState: index.semanticState,
      graphState: graphStateEarly.status,
      rrf: { weights, k: rrfK },
    },
  };
}

export function createLocalRetrievalBackend(
  deps: HybridRetrievalDeps,
): RetrievalBackend {
  return {
    id: 'local',
    retrieve: (request) => retrieveLocalHybrid(request, deps),
  };
}
