import type {
  DerivedTag,
  Document,
  GraphEntity,
  GraphEntityKind,
  GraphEvidenceItem,
  GraphEvidenceRecord,
  GraphRelation,
  GraphRelationKind,
  KnowledgeDocSnapshot,
  KnowledgeState,
  Link,
  StoredChapter,
} from '../../types';
import { fnv1a32 } from '../hash';
import { documentContentDigest } from '../documentMetadata';
import {
  deriveNoteChapterLayout,
  type NoteBlockSpan,
  type NoteChapterLayout,
} from '../notes';
import { normalizeKnowledgeKey } from './normalize';
import {
  effectiveDocumentTags,
  extractInlineTags,
  inlineTagsForDocument,
} from './tags';
import {
  buildDocumentNameIndex,
  parseWikilinks,
  resolveDocumentName,
  resolveWikilink,
  type DocumentNameIndex,
} from './wikilinks';

export const KNOWLEDGE_GRAPH_VERSION = 1;
export const MAX_ENTITIES_PER_DOCUMENT = 48;
export const MAX_RELATIONS_PER_DOCUMENT = 96;
export const MAX_ENTITY_EVIDENCE = 6;
export const MAX_RELATION_EVIDENCE = 8;
export const MAX_GLOBAL_ENTITY_EVIDENCE = 8;
export const MAX_GLOBAL_RELATION_EVIDENCE = 12;
const MAX_SNIPPET_LENGTH = 160;

const STOP_WORDS: Record<string, true> = {
  a: true,
  an: true,
  and: true,
  are: true,
  as: true,
  at: true,
  be: true,
  but: true,
  by: true,
  for: true,
  from: true,
  has: true,
  have: true,
  he: true,
  her: true,
  his: true,
  i: true,
  if: true,
  in: true,
  into: true,
  is: true,
  it: true,
  its: true,
  of: true,
  on: true,
  or: true,
  our: true,
  she: true,
  so: true,
  that: true,
  the: true,
  their: true,
  them: true,
  there: true,
  these: true,
  they: true,
  this: true,
  those: true,
  to: true,
  was: true,
  we: true,
  were: true,
  when: true,
  where: true,
  which: true,
  while: true,
  with: true,
  you: true,
  your: true,
};

const KIND_PRIORITY: Record<GraphEntityKind, number> = {
  document: 9,
  tag: 8,
  heading: 7,
  alias: 6,
  acronym: 5,
  person: 4,
  org: 4,
  place: 4,
  concept: 3,
  term: 2,
};

interface EntityAccumulator {
  id: string;
  normalizedName: string;
  kind: GraphEntityKind;
  displayName: string;
  displayWeight: number;
  aliases: Set<string>;
  documentIds: Set<string>;
  occurrences: number;
  evidence: Map<string, GraphEvidenceItem>;
}

interface RelationAccumulator {
  id: string;
  fromEntityId: string;
  toEntityId: string;
  kind: GraphRelationKind;
  weight: number;
  evidence: Map<string, GraphEvidenceItem>;
}

function evidenceKey(item: GraphEvidenceItem): string {
  return [
    item.documentId,
    item.chapterId ?? '',
    item.paragraphId ?? '',
    item.blockId ?? '',
    item.snippet,
  ].join('\u0000');
}

function evidenceItem(
  documentId: string,
  snippet: string,
  anchor: {
    chapterId?: string;
    paragraphId?: string;
    blockId?: string;
  } = {},
): GraphEvidenceItem {
  return {
    documentId,
    ...(anchor.chapterId ? { chapterId: anchor.chapterId } : {}),
    ...(anchor.paragraphId ? { paragraphId: anchor.paragraphId } : {}),
    ...(anchor.blockId ? { blockId: anchor.blockId } : {}),
    snippet: collapseSnippet(snippet),
  };
}

function collapseSnippet(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_SNIPPET_LENGTH) return collapsed;
  return `${collapsed.slice(0, MAX_SNIPPET_LENGTH - 1)}…`;
}

function snippetAt(
  content: string,
  start: number,
  end: number,
  radius = 60,
  maxLength = MAX_SNIPPET_LENGTH,
): string {
  const from = Math.max(0, start - radius);
  const to = Math.min(content.length, Math.max(end, start) + radius);
  const slice = content.slice(from, to).replace(/\s+/g, ' ').trim();
  const prefix = from > 0 ? '…' : '';
  const suffix = to < content.length ? '…' : '';
  const full = `${prefix}${slice}${suffix}`;
  return full.length <= maxLength ? full : `${full.slice(0, maxLength - 1)}…`;
}

function isStopwordPhrase(phrase: string): boolean {
  const words = phrase
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0) return true;
  return words.every((word) => STOP_WORDS[word] === true);
}

function cleanEntityName(raw: string): string {
  let value = raw
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'“”‘’([{]+/, '')
    .replace(/[\s"'“”‘’)\]}.,;:!?]+$/, '')
    .trim();
  value = value.replace(/^(?:the|a|an|this|that|these|those)\s+/i, '').trim();
  return value.length > 80 ? value.slice(0, 80).trim() : value;
}

/** Deterministic heuristic entity kind (no external NER). */
export function heuristicEntityKind(name: string): GraphEntityKind {
  const value = name.trim();
  if (/^[A-Z]{2,6}$/.test(value) && value.length >= 2) return 'acronym';
  if (
    /(?:^|\s)(?:Inc|Corp|Corporation|Company|Co|Ltd|LLC|University|Institute|College|Foundation|Association|Committee|Group|Labs?|Agency|Organization|Organisation)\.?$/.test(
      value,
    )
  ) {
    return 'org';
  }
  if (
    /(?:^|\s)(?:City|River|Mount|Mountain|Lake|Ocean|Sea|Island|Islands|Street|Avenue|Road|Park|Valley|Desert|Forest|Province|State|Country|County|Continent|Bay|Gulf|Peninsula)$/.test(
      value,
    ) ||
    /^(?:Mount|Lake|River|New|San|Santa|Los|Las|Port|Fort)\s/.test(value)
  ) {
    return 'place';
  }
  if (
    /^(?:Dr|Mr|Mrs|Ms|Prof|Professor|President|Captain|Sir|Lady|Judge|Rev)\.?\s/.test(value) ||
    /^[A-Z][a-z]+(?:\s+[A-Z]\.)+\s+[A-Z][a-z]+$/.test(value)
  ) {
    return 'person';
  }
  if (/[A-Z]/.test(value)) return 'concept';
  return 'term';
}

function addEntity(
  entities: Map<string, EntityAccumulator>,
  input: {
    id: string;
    normalizedName: string;
    displayName: string;
    kind: GraphEntityKind;
    occurrences?: number;
    aliases?: string[];
    documentIds?: string[];
    evidence?: GraphEvidenceItem[];
  },
): EntityAccumulator {
  const occurrences = input.occurrences ?? 0;
  const displayName = input.displayName.trim() || input.normalizedName;
  let existing = entities.get(input.id);
  if (!existing) {
    existing = {
      id: input.id,
      normalizedName: input.normalizedName,
      kind: input.kind,
      displayName,
      displayWeight: occurrences,
      aliases: new Set(),
      documentIds: new Set(),
      occurrences: 0,
      evidence: new Map(),
    };
    entities.set(input.id, existing);
  } else {
    if (KIND_PRIORITY[input.kind] > KIND_PRIORITY[existing.kind]) {
      existing.kind = input.kind;
    }
    if (
      occurrences > existing.displayWeight ||
      (occurrences === existing.displayWeight &&
        displayName.localeCompare(existing.displayName) < 0)
    ) {
      existing.displayName = displayName;
      existing.displayWeight = occurrences;
    }
  }
  existing.occurrences += occurrences;
  for (const alias of input.aliases ?? []) {
    const trimmed = alias.trim();
    if (trimmed) existing.aliases.add(trimmed);
  }
  for (const documentId of input.documentIds ?? []) {
    if (documentId) existing.documentIds.add(documentId);
  }
  for (const item of input.evidence ?? []) {
    existing.evidence.set(evidenceKey(item), item);
  }
  return existing;
}

function relationId(
  fromEntityId: string,
  kind: GraphRelationKind,
  toEntityId: string,
): string {
  const hash = fnv1a32(`${fromEntityId}\u0000${kind}\u0000${toEntityId}`)
    .toString(16)
    .padStart(8, '0');
  return `gr:${kind}:${hash}`;
}

function addRelation(
  relations: Map<string, RelationAccumulator>,
  fromEntityId: string,
  toEntityId: string,
  kind: GraphRelationKind,
  weight: number,
  evidence: GraphEvidenceItem[] = [],
): void {
  if (!fromEntityId || !toEntityId) return;
  const id = relationId(fromEntityId, kind, toEntityId);
  let existing = relations.get(id);
  if (!existing) {
    existing = {
      id,
      fromEntityId,
      toEntityId,
      kind,
      weight: 0,
      evidence: new Map(),
    };
    relations.set(id, existing);
  }
  existing.weight += weight;
  for (const item of evidence) {
    existing.evidence.set(evidenceKey(item), item);
  }
}

function evidenceRecordId(parts: {
  relationId?: string;
  entityId?: string;
  item: GraphEvidenceItem;
}): string {
  const hash = fnv1a32(
    [
      parts.relationId ?? '',
      parts.entityId ?? '',
      parts.item.documentId,
      parts.item.chapterId ?? '',
      parts.item.paragraphId ?? '',
      parts.item.blockId ?? '',
      parts.item.snippet,
    ].join('\u0000'),
  )
    .toString(16)
    .padStart(8, '0');
  return `ev:${hash}`;
}

function sortedEvidence(
  map: Map<string, GraphEvidenceItem>,
  limit: number,
): GraphEvidenceItem[] {
  return [...map.values()]
    .sort((a, b) => evidenceKey(a).localeCompare(evidenceKey(b)))
    .slice(0, limit);
}

/** Stable signature used to detect when a document snapshot is stale. */
export function documentSignature(
  document: Pick<
    Document,
    | 'title'
    | 'content'
    | 'contentDigest'
    | 'contentHash'
    | 'updatedAt'
    | 'tags'
    | 'aliases'
    | 'sourceRefs'
  >,
): string {
  const contentKey =
    document.contentDigest ?? documentContentDigest(document.content);
  const base = [
    document.title,
    contentKey,
    (document.tags ?? []).join('\u0001'),
    (document.aliases ?? []).join('\u0001'),
    JSON.stringify(document.sourceRefs ?? []),
    document.contentHash ?? '',
    String(document.updatedAt ?? 0),
  ].join('\u0000');
  return `k${fnv1a32(base).toString(16).padStart(8, '0')}`;
}

function lineAtOffset(text: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function locateLine(
  layout: NoteChapterLayout,
  line: number,
): { chapterId?: string; paragraphId?: string; blockId?: string } {
  for (const block of layout.blocks) {
    if (line >= block.startLine && line <= block.endLine) {
      return {
        chapterId: block.chapterId,
        paragraphId: block.paragraphId,
        blockId: block.blockId,
      };
    }
  }
  for (const heading of layout.headings) {
    if (heading.line === line) {
      return {
        chapterId: heading.chapterId,
        ...(heading.blockId ? { blockId: heading.blockId } : {}),
      };
    }
  }
  let lastBlock: NoteBlockSpan | undefined;
  for (const block of layout.blocks) {
    if (block.startLine <= line) lastBlock = block;
  }
  if (lastBlock) {
    return {
      chapterId: lastBlock.chapterId,
      paragraphId: lastBlock.paragraphId,
      blockId: lastBlock.blockId,
    };
  }
  let chapterId: string | undefined;
  for (const heading of layout.headings) {
    if (heading.line <= line) chapterId = heading.chapterId;
  }
  return chapterId ? { chapterId } : {};
}

function layoutForDocument(
  document: Document,
  chapters: StoredChapter[],
): NoteChapterLayout {
  if (document.format === 'markdown') {
    const layout = deriveNoteChapterLayout(
      document.id,
      document.content ?? '',
      document.title || 'Note',
    );
    if (layout.chapters.length > 0) return layout;
  }
  const blocks: NoteBlockSpan[] = [];
  const headings: NoteChapterLayout['headings'] = [];
  let line = 0;
  chapters.forEach((chapter, chapterIndex) => {
    headings.push({
      chapterIndex,
      chapterId: chapter.id,
      line,
      ...(chapter.paragraphs[0]?.blockId
        ? { blockId: chapter.paragraphs[0].blockId }
        : {}),
    });
    line += 1;
    for (const paragraph of chapter.paragraphs) {
      const blockId = paragraph.blockId ?? paragraph.id;
      blocks.push({
        chapterIndex,
        chapterId: chapter.id,
        paragraphId: paragraph.id,
        blockId,
        kind: paragraph.kind,
        text: paragraph.text,
        startLine: line,
        endLine: line,
      });
      line += 1;
    }
  });
  return { chapters, blocks, headings };
}

export function deriveDocumentLinks(
  document: Document,
  chapters: StoredChapter[],
  allDocuments: Document[],
  index: DocumentNameIndex = buildDocumentNameIndex(allDocuments),
  layout?: NoteChapterLayout,
): Link[] {
  const links: Link[] = [];
  const content = document.content ?? '';
  const noteLayout =
    layout ?? (document.format === 'markdown' ? layoutForDocument(document, chapters) : null);

  if (document.format === 'markdown' && content.includes('[[') && noteLayout) {
    for (const parsed of parseWikilinks(content)) {
      const resolution = resolveWikilink(parsed, index);
      const location = locateLine(noteLayout, parsed.line);
      const lineStart = content.lastIndexOf('\n', parsed.start - 1) + 1;
      const nextBreak = content.indexOf('\n', parsed.end);
      const lineEnd = nextBreak < 0 ? content.length : nextBreak;
      const rawLine = content.slice(lineStart, lineEnd);
      const snippet = snippetAt(rawLine, parsed.start - lineStart, parsed.end - lineStart, 60);
      links.push({
        id: `lk:wiki:${document.id}:${parsed.start}:${resolution.targetKey}`,
        fromDocumentId: document.id,
        ...(location.chapterId ? { fromChapterId: location.chapterId } : {}),
        ...(location.paragraphId ? { fromParagraphId: location.paragraphId } : {}),
        ...(location.blockId ? { fromBlockId: location.blockId } : {}),
        ...(resolution.documentId ? { targetDocumentId: resolution.documentId } : {}),
        targetTitle: parsed.target,
        targetKey: resolution.targetKey,
        ...(parsed.heading ? { targetHeading: parsed.heading } : {}),
        ...(parsed.blockId ? { targetBlockId: parsed.blockId } : {}),
        ...(parsed.anchor ? { anchor: parsed.anchor } : {}),
        ...(parsed.label ? { label: parsed.label } : {}),
        kind: 'wikilink',
        contextSnippet: snippet,
        ...(resolution.ambiguous ? { ambiguous: true } : {}),
        fromOffset: parsed.start,
        createdAt: document.createdAt,
        updatedAt: document.updatedAt,
      });
    }
  }

  const sourceRefs = document.sourceRefs ?? [];
  if (sourceRefs.length > 0) {
    const quoteBlocks = (noteLayout?.blocks ?? []).filter(
      (block) => block.kind === 'quote',
    );
    sourceRefs.forEach((ref, refIndex) => {
      const target = allDocuments.find((item) => item.id === ref.documentId);
      if (!target) return;
      const quote = quoteBlocks[refIndex];
      const targetTitle = target.title;
      links.push({
        id: `lk:extract:${document.id}:${ref.documentId}:${ref.chapterId}:${ref.paragraphId}:${ref.start}:${ref.end}`,
        fromDocumentId: document.id,
        ...(quote ? { fromChapterId: quote.chapterId } : {}),
        ...(quote ? { fromParagraphId: quote.paragraphId } : {}),
        ...(quote ? { fromBlockId: quote.blockId } : {}),
        targetDocumentId: ref.documentId,
        targetTitle,
        targetKey: normalizeKnowledgeKey(targetTitle),
        kind: 'extract',
        contextSnippet: quote ? collapseSnippet(quote.text) : collapseSnippet(document.title),
        targetChapterId: ref.chapterId,
        targetParagraphId: ref.paragraphId,
        start: ref.start,
        end: ref.end,
        ...(ref.page ? { page: ref.page } : {}),
        createdAt: document.createdAt,
        updatedAt: document.updatedAt,
      });
    });
  }

  links.sort(
    (a, b) =>
      (a.fromOffset ?? Number.MAX_SAFE_INTEGER) -
        (b.fromOffset ?? Number.MAX_SAFE_INTEGER) ||
      a.id.localeCompare(b.id),
  );
  return links;
}

/** Re-resolves wikilink targets against the current document set. */
export function resolveLinks(
  links: Link[],
  documents: Document[],
  index: DocumentNameIndex = buildDocumentNameIndex(documents),
): Link[] {
  const byId = new Map(documents.map((document) => [document.id, document]));
  return links
    .map((link) => {
      if (link.kind === 'extract') {
        const targetId = link.targetDocumentId;
        const target = targetId ? byId.get(targetId) : undefined;
        const { targetDocumentId: oldTarget, ...rest } = link;
        void oldTarget;
        const targetTitle = target?.title ?? link.targetTitle;
        return {
          ...rest,
          ...(target && targetId ? { targetDocumentId: targetId } : {}),
          targetTitle,
          targetKey: normalizeKnowledgeKey(targetTitle),
        };
      }
      const resolution = resolveDocumentName(link.targetTitle, index);
      const { targetDocumentId: _oldTarget, ambiguous: _oldAmbiguous, ...rest } =
        link;
      return {
        ...rest,
        ...(resolution.documentId
          ? { targetDocumentId: resolution.documentId }
          : {}),
        ...(resolution.ambiguous ? { ambiguous: true } : {}),
        targetKey: normalizeKnowledgeKey(link.targetTitle),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

interface SentenceSpan {
  text: string;
  start: number;
  end: number;
}

function splitSentences(text: string): SentenceSpan[] {
  const sentences: SentenceSpan[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const isTerminator = /[.!?。！？]/.test(ch);
    if (!isTerminator) continue;
    const next = text[i + 1];
    if (next && !/[\s"'”’)\]]/.test(next) && !/[。！？]/.test(ch)) continue;
    const segment = text.slice(start, i + 1);
    if (segment.trim()) {
      sentences.push({ text: segment, start, end: i + 1 });
    }
    start = i + 1;
  }
  if (start < text.length) {
    const segment = text.slice(start);
    if (segment.trim()) sentences.push({ text: segment, start, end: text.length });
  }
  return sentences.length > 0 ? sentences : [{ text, start: 0, end: text.length }];
}

const CAPITALIZED_SEQUENCE =
  /(?<![\p{L}\p{N}_])[\p{Lu}][\p{L}\p{N}'’-]*(?:\s+[\p{Lu}][\p{L}\p{N}'’-]*)*/gu;

function stripLeadingStopwords(phrase: string): { phrase: string; removed: number } {
  const words = phrase.split(/\s+/);
  let removeCount = 0;
  while (
    removeCount < words.length - 1 &&
    STOP_WORDS[words[removeCount].toLowerCase()] === true
  ) {
    removeCount += 1;
  }
  if (removeCount >= words.length) return { phrase: '', removed: phrase.length };
  const kept = words.slice(removeCount).join(' ');
  const removed = phrase.indexOf(kept);
  return { phrase: kept, removed: removed >= 0 ? removed : 0 };
}

function entityIdForName(normalizedName: string): string {
  return `ge:name:${normalizedName}`;
}

function documentEntityId(documentId: string): string {
  return `ge:doc:${documentId}`;
}

function aliasEntityId(documentId: string, normalizedName: string): string {
  return `ge:alias:${documentId}:${normalizedName}`;
}

interface CooccurrenceGroup {
  ids: Set<string>;
  evidence: GraphEvidenceItem;
}

/**
 * Derives one document's deterministic entity/relation graph snapshot.
 * Structure: document<->heading/tag/alias/wikilink/extract; content:
 * entity candidates, definitions, sentence/paragraph co-occurrence.
 */
export function deriveDocumentSnapshot(
  document: Document,
  chapters: StoredChapter[],
  allDocuments: Document[],
  index: DocumentNameIndex = buildDocumentNameIndex(allDocuments),
  precomputedLinks?: Link[],
  layout?: NoteChapterLayout,
): KnowledgeDocSnapshot {
  const entities = new Map<string, EntityAccumulator>();
  const relations = new Map<string, RelationAccumulator>();
  const docsById = new Map(allDocuments.map((item) => [item.id, item]));
  const noteLayout =
    layout ?? (document.format === 'markdown' ? layoutForDocument(document, chapters) : null);
  const ownEntityId = documentEntityId(document.id);
  const ownNormalizedName =
    normalizeKnowledgeKey(document.title) || document.id;
  const ownEvidence = evidenceItem(document.id, document.title || 'Untitled');
  addEntity(entities, {
    id: ownEntityId,
    normalizedName: ownNormalizedName,
    displayName: document.title || 'Untitled',
    kind: 'document',
    occurrences: 1,
    aliases: document.aliases ?? [],
    documentIds: [document.id],
    evidence: [ownEvidence],
  });

  const ensureDocumentEntity = (
    doc: Document,
    occurrences: number,
    evidence: GraphEvidenceItem[] = [],
    mentioningDocumentId: string = doc.id,
  ): string => {
    const id = documentEntityId(doc.id);
    addEntity(entities, {
      id,
      normalizedName: normalizeKnowledgeKey(doc.title) || doc.id,
      displayName: doc.title || 'Untitled',
      kind: 'document',
      occurrences,
      aliases: doc.aliases ?? [],
      documentIds: [doc.id, mentioningDocumentId],
      evidence,
    });
    return id;
  };

  const resolveNameToEntity = (
    name: string,
    kindHint: GraphEntityKind,
    occurrences: number,
    evidence: GraphEvidenceItem[],
  ): string | null => {
    const cleaned = name.trim();
    const normalized = normalizeKnowledgeKey(cleaned);
    if (!normalized) return null;
    const resolved = resolveDocumentName(cleaned, index);
    if (resolved.documentId) {
      const targetDoc = docsById.get(resolved.documentId);
      if (targetDoc) {
        return ensureDocumentEntity(targetDoc, occurrences, evidence, document.id);
      }
    }
    const id = entityIdForName(normalized);
    addEntity(entities, {
      id,
      normalizedName: normalized,
      displayName: cleaned,
      kind: kindHint,
      occurrences,
      documentIds: [document.id],
      evidence,
    });
    return id;
  };

  // Aliases are structural child entities of the document.
  const seenAliasKeys = new Set<string>();
  for (const rawAlias of document.aliases ?? []) {
    const alias = rawAlias.trim();
    const key = normalizeKnowledgeKey(alias);
    if (!alias || !key || key === ownNormalizedName || seenAliasKeys.has(key)) continue;
    seenAliasKeys.add(key);
    const aliasId = aliasEntityId(document.id, key);
    const evidence = evidenceItem(document.id, alias);
    addEntity(entities, {
      id: aliasId,
      normalizedName: key,
      displayName: alias,
      kind: 'alias',
      occurrences: 1,
      documentIds: [document.id],
      evidence: [evidence],
    });
    addRelation(relations, ownEntityId, aliasId, 'has_alias', 1, [evidence]);
  }

  // Headings/chapters.
  for (const chapter of chapters) {
    const title = chapter.title.trim();
    const normalized = normalizeKnowledgeKey(title);
    if (!title || !normalized) continue;
    const headingId = entityIdForName(normalized);
    const evidence = evidenceItem(document.id, title, {
      chapterId: chapter.id,
      paragraphId: chapter.paragraphs[0]?.id,
      blockId: chapter.paragraphs[0]?.blockId,
    });
    addEntity(entities, {
      id: headingId,
      normalizedName: normalized,
      displayName: title,
      kind: 'heading',
      occurrences: 1,
      documentIds: [document.id],
      evidence: [evidence],
    });
    addRelation(relations, ownEntityId, headingId, 'has_heading', 1, [evidence]);
  }

  // Document tags.
  for (const rawTag of document.tags ?? []) {
    const display = rawTag.trim();
    const normalized = normalizeKnowledgeKey(display);
    if (!display || !normalized) continue;
    const tagId = entityIdForName(normalized);
    const evidence = evidenceItem(document.id, `#${display.replace(/^#/, '')}`);
    addEntity(entities, {
      id: tagId,
      normalizedName: normalized,
      displayName: display,
      kind: 'tag',
      occurrences: 1,
      documentIds: [document.id],
      evidence: [evidence],
    });
    addRelation(relations, ownEntityId, tagId, 'has_tag', 1, [evidence]);
  }

  // Inline #tags (Markdown only).
  if (document.format === 'markdown') {
    const content = document.content ?? '';
    for (const occurrence of extractInlineTags(content)) {
      const normalized = occurrence.normalized;
      if (!normalized) continue;
      const line = lineAtOffset(content, occurrence.start);
      const lineStart = content.lastIndexOf('\n', occurrence.start - 1) + 1;
      const nextBreak = content.indexOf('\n', occurrence.end);
      const lineEnd = nextBreak < 0 ? content.length : nextBreak;
      const location = noteLayout ? locateLine(noteLayout, line) : {};
      const evidence = evidenceItem(
        document.id,
        snippetAt(
          content.slice(lineStart, lineEnd),
          occurrence.start - lineStart,
          occurrence.end - lineStart,
          40,
        ),
        location,
      );
      const tagId = entityIdForName(normalized);
      addEntity(entities, {
        id: tagId,
        normalizedName: normalized,
        displayName: occurrence.tag,
        kind: 'tag',
        occurrences: 1,
        documentIds: [document.id],
        evidence: [evidence],
      });
      addRelation(relations, ownEntityId, tagId, 'has_tag', 1, [evidence]);
    }
  }

  const sentenceGroups: CooccurrenceGroup[] = [];
  const paragraphGroups: CooccurrenceGroup[] = [];

  const textBlocks: Array<{
    chapterId: string;
    paragraphId: string;
    blockId?: string;
    kind: NoteBlockSpan['kind'];
    text: string;
  }> = [];
  for (const chapter of chapters) {
    for (const paragraph of chapter.paragraphs) {
      if (paragraph.kind === 'code' || paragraph.kind === 'pagePlaceholder') continue;
      const text = paragraph.text ?? '';
      if (!text.trim()) continue;
      textBlocks.push({
        chapterId: chapter.id,
        paragraphId: paragraph.id,
        ...(paragraph.blockId ? { blockId: paragraph.blockId } : {}),
        kind: paragraph.kind,
        text,
      });
    }
  }
  // Fall back to layout block text when note chapters have no paragraphs.
  if (textBlocks.length === 0 && noteLayout) {
    for (const block of noteLayout.blocks) {
      if (block.kind === 'code' || block.kind === 'pagePlaceholder') continue;
      if (!block.text.trim()) continue;
      textBlocks.push({
        chapterId: block.chapterId,
        paragraphId: block.paragraphId,
        blockId: block.blockId,
        kind: block.kind,
        text: block.text,
      });
    }
  }

  const addToSet = (set: Set<string>, id: string): void => {
    if (set.size < 16) set.add(id);
  };

  textBlocks.forEach((block) => {
    const baseEvidence = {
      chapterId: block.chapterId,
      paragraphId: block.paragraphId,
      ...(block.blockId ? { blockId: block.blockId } : {}),
    };
    const sentences = splitSentences(block.text);
    const sentenceSets = sentences.map(() => new Set<string>());
    const paragraphSet = new Set<string>();
    const setForOffset = (offset: number): Set<string> => {
      const index = sentences.findIndex(
        (sentence) => offset >= sentence.start && offset < sentence.end,
      );
      return sentenceSets[index >= 0 ? index : 0];
    };

    sentences.forEach((sentence, sentenceIndex) => {
      const set = sentenceSets[sentenceIndex];
      const sentenceEvidence = evidenceItem(
        document.id,
        snippetAt(
          block.text,
          sentence.start,
          sentence.end,
          40,
        ),
        baseEvidence,
      );

      // Capitalized name sequences.
      CAPITALIZED_SEQUENCE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = CAPITALIZED_SEQUENCE.exec(sentence.text)) !== null) {
        const { phrase, removed } = stripLeadingStopwords(match[0]);
        const cleanedPhrase = phrase.replace(/\s+/g, ' ').trim();
        if (!cleanedPhrase) continue;
        const words = cleanedPhrase.split(' ');
        if (words.length > 6) continue;
        const absoluteStart = sentence.start + match.index + removed;
        const absoluteEnd = absoluteStart + cleanedPhrase.length;
        const normalized = normalizeKnowledgeKey(cleanedPhrase);
        if (!normalized) continue;
        const known = resolveDocumentName(cleanedPhrase, index).documentId !== undefined;
        if (words.length === 1) {
          if (STOP_WORDS[cleanedPhrase.toLowerCase()] === true) continue;
          if (
            !known &&
            absoluteStart <= sentence.start + 1 &&
            !/^[A-Z]{2,6}$/.test(cleanedPhrase)
          ) {
            continue;
          }
          if (cleanedPhrase.replace(/[^\p{L}\p{N}]/gu, '').length < 2) continue;
        }
        const kind = heuristicEntityKind(cleanedPhrase);
        const mentionEvidence = evidenceItem(
          document.id,
          snippetAt(block.text, absoluteStart, absoluteEnd, 40),
          baseEvidence,
        );
        const entityId = resolveNameToEntity(
          cleanedPhrase,
          kind,
          1,
          [mentionEvidence],
        );
        if (entityId) {
          addToSet(set, entityId);
          addToSet(paragraphSet, entityId);
        }
      }

      // Deterministic definition patterns on the sentence.
      const trimmed = sentence.text.trim();
      const sentenceStartOffset = sentence.start + sentence.text.indexOf(trimmed);
      const definitionEvidence = (snippetText: string, offset: number) =>
        evidenceItem(
          document.id,
          snippetAt(block.text, offset, offset + snippetText.length, 40),
          baseEvidence,
        );

      const isAMatch = trimmed.match(
        /^(.{2,80}?)\s+(?:is|are)\s+(?:a|an)\s+([^.;,\n]{1,60})/u,
      );
      if (isAMatch) {
        const subject = cleanEntityName(isAMatch[1]);
        const object = cleanEntityName(isAMatch[2]);
        if (
          subject &&
          object &&
          !isStopwordPhrase(subject) &&
          !isStopwordPhrase(object) &&
          subject.split(' ').length <= 8 &&
          object.split(' ').length <= 6
        ) {
          const evidence = definitionEvidence(trimmed, sentenceStartOffset);
          const subjectId = resolveNameToEntity(
            subject,
            heuristicEntityKind(subject),
            1,
            [evidence],
          );
          const objectId = resolveNameToEntity(
            object,
            heuristicEntityKind(object),
            1,
            [evidence],
          );
          if (subjectId && objectId && subjectId !== objectId) {
            addRelation(relations, subjectId, objectId, 'is_a', 1, [evidence]);
            addToSet(set, subjectId);
            addToSet(set, objectId);
            addToSet(paragraphSet, subjectId);
            addToSet(paragraphSet, objectId);
          }
        }
      } else {
        const refersMatch = trimmed.match(/^(.{2,80}?)\s+refers to\s+(.+)$/u);
        const describedMatch = trimmed.match(/^(.{2,80}?)\s+[—–]\s+(.+)$/u);
        const subjectRaw = refersMatch?.[1] ?? describedMatch?.[1];
        if (subjectRaw) {
          const subject = cleanEntityName(subjectRaw);
          if (subject && !isStopwordPhrase(subject) && subject.split(' ').length <= 8) {
            const kindName = refersMatch ? 'refers_to' : 'described_in';
            const evidence = definitionEvidence(trimmed, sentenceStartOffset);
            const subjectId = resolveNameToEntity(
              subject,
              heuristicEntityKind(subject),
              1,
              [evidence],
            );
            if (subjectId) {
              addRelation(relations, subjectId, ownEntityId, kindName, 1, [evidence]);
              addToSet(set, subjectId);
              addToSet(paragraphSet, subjectId);
            }
          }
        }
      }

      void sentenceEvidence;
    });

    // Emphasis keyphrases.
    const emphasisPattern = /\*\*([^*\n]{2,80})\*\*|__([^_\n]{2,80})__/gu;
    let emphasis: RegExpExecArray | null;
    while ((emphasis = emphasisPattern.exec(block.text)) !== null) {
      const inner = (emphasis[1] ?? emphasis[2] ?? '').trim();
      if (!inner || inner.split(/\s+/).length > 6) continue;
      if (!/\p{L}/u.test(inner)) continue;
      const normalized = normalizeKnowledgeKey(inner);
      if (!normalized) continue;
      const evidence = evidenceItem(
        document.id,
        snippetAt(block.text, emphasis.index, emphasis.index + emphasis[0].length, 40),
        baseEvidence,
      );
      const entityId = resolveNameToEntity(
        inner,
        heuristicEntityKind(inner),
        1,
        [evidence],
      );
      if (entityId) {
        addToSet(setForOffset(emphasis.index), entityId);
        addToSet(paragraphSet, entityId);
      }
    }

    // List lead-ins ("Key phrase: description").
    if (block.kind === 'listItem') {
      const lead = block.text.match(/^\s*([^:\n]{2,40}):\s+/u);
      if (lead) {
        const phrase = cleanEntityName(lead[1]);
        if (
          phrase &&
          phrase.split(/\s+/).length <= 5 &&
          !isStopwordPhrase(phrase) &&
          /\p{L}/u.test(phrase)
        ) {
          const evidence = evidenceItem(
            document.id,
            snippetAt(block.text, 0, lead[0].length, 40),
            baseEvidence,
          );
          const entityId = resolveNameToEntity(
            phrase,
            heuristicEntityKind(phrase),
            1,
            [evidence],
          );
          if (entityId) {
            addToSet(setForOffset(lead.index ?? 0), entityId);
            addToSet(paragraphSet, entityId);
          }
        }
      }
    }

    sentences.forEach((sentence, sentenceIndex) => {
      sentenceGroups.push({
        ids: sentenceSets[sentenceIndex],
        evidence: evidenceItem(
          document.id,
          snippetAt(block.text, sentence.start, sentence.end, 40),
          baseEvidence,
        ),
      });
    });
    if (paragraphSet.size > 0) {
      paragraphGroups.push({
        ids: paragraphSet,
        evidence: evidenceItem(
          document.id,
          snippetAt(block.text, 0, Math.min(block.text.length, 60), 40),
          baseEvidence,
        ),
      });
    }
  });

  const addCooccurrence = (groups: CooccurrenceGroup[]): void => {
    for (const group of groups) {
      const ids = [...group.ids].sort().slice(0, 12);
      for (let i = 0; i < ids.length; i += 1) {
        for (let j = i + 1; j < ids.length; j += 1) {
          addRelation(relations, ids[i], ids[j], 'co_occurs_with', 1, [
            group.evidence,
          ]);
        }
      }
    }
  };
  addCooccurrence(sentenceGroups);
  addCooccurrence(paragraphGroups);

  // Structural links (wikilinks + extracts).
  const links =
    precomputedLinks ??
    deriveDocumentLinks(document, chapters, allDocuments, index, noteLayout ?? undefined);
  for (const link of links) {
    if (link.kind === 'wikilink' && link.targetDocumentId) {
      const targetDoc = docsById.get(link.targetDocumentId);
      if (!targetDoc) continue;
      const evidence = evidenceItem(
        document.id,
        link.contextSnippet ?? link.targetTitle,
        {
          chapterId: link.fromChapterId,
          paragraphId: link.fromParagraphId,
          blockId: link.fromBlockId,
        },
      );
      const targetId = ensureDocumentEntity(targetDoc, 1, [evidence], document.id);
      addRelation(relations, ownEntityId, targetId, 'links_to', 1, [evidence]);
    } else if (link.kind === 'extract' && link.targetDocumentId) {
      const targetDoc = docsById.get(link.targetDocumentId);
      if (!targetDoc) continue;
      const evidence = evidenceItem(
        targetDoc.id,
        link.contextSnippet ?? targetDoc.title,
        {
          chapterId: link.targetChapterId,
          paragraphId: link.targetParagraphId,
        },
      );
      const targetId = ensureDocumentEntity(targetDoc, 0, [], document.id);
      addRelation(relations, ownEntityId, targetId, 'extracts_from', 1, [evidence]);
    }
  }

  // Cap and serialize entities.
  const keptEntityIds = new Set<string>([ownEntityId]);
  const rankedEntities = [...entities.values()].sort(
    (a, b) =>
      (a.id === ownEntityId ? -1 : 0) - (b.id === ownEntityId ? -1 : 0) ||
      b.occurrences - a.occurrences ||
      a.id.localeCompare(b.id),
  );
  for (const entity of rankedEntities) {
    if (keptEntityIds.size >= MAX_ENTITIES_PER_DOCUMENT) break;
    keptEntityIds.add(entity.id);
  }
  const serializedEntities: GraphEntity[] = [...keptEntityIds]
    .map((id) => entities.get(id))
    .filter((entity): entity is EntityAccumulator => Boolean(entity))
    .map((entity) => {
      const evidence = sortedEvidence(entity.evidence, MAX_ENTITY_EVIDENCE);
      const aliases = [...entity.aliases].sort();
      const documentIds = [...entity.documentIds].sort();
      return {
        id: entity.id,
        normalizedName: entity.normalizedName,
        displayName: entity.displayName,
        kind: entity.kind,
        ...(aliases.length > 0 ? { aliases } : {}),
        ...(documentIds.length > 0 ? { documentIds } : {}),
        occurrences: entity.occurrences,
        ...(evidence.length > 0 ? { evidence } : {}),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const filteredRelations = [...relations.values()].filter(
    (relation) =>
      keptEntityIds.has(relation.fromEntityId) &&
      keptEntityIds.has(relation.toEntityId),
  );
  filteredRelations.sort(
    (a, b) => b.weight - a.weight || a.id.localeCompare(b.id),
  );
  const serializedRelations: GraphRelation[] = filteredRelations
    .slice(0, MAX_RELATIONS_PER_DOCUMENT)
    .map((relation) => ({
      id: relation.id,
      fromEntityId: relation.fromEntityId,
      toEntityId: relation.toEntityId,
      kind: relation.kind,
      weight: relation.weight,
      evidence: sortedEvidence(relation.evidence, MAX_RELATION_EVIDENCE),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    id: document.id,
    documentId: document.id,
    title: document.title,
    aliases: [...(document.aliases ?? [])].sort(),
    updatedAt: document.updatedAt,
    contentHash: documentSignature(document),
    tags: effectiveDocumentTags(document),
    inlineTags: inlineTagsForDocument(document),
    entities: serializedEntities,
    relations: serializedRelations,
  };
}

export interface MaterializeKnowledgeInput {
  documents: Document[];
  snapshots: KnowledgeDocSnapshot[];
  links: Link[];
}

/** Aggregates per-document snapshots into the global deterministic state. */
export function materializeKnowledgeState(
  input: MaterializeKnowledgeInput,
): KnowledgeState {
  const documentsById = new Map(input.documents.map((document) => [document.id, document]));
  const snapshots = [...input.snapshots].sort((a, b) =>
    a.documentId.localeCompare(b.documentId),
  );

  const entityAcc = new Map<
    string,
    {
      id: string;
      normalizedName: string;
      kind: GraphEntityKind;
      displayName: string;
      displayWeight: number;
      aliases: Set<string>;
      documentIds: Set<string>;
      occurrences: number;
      evidence: Map<string, GraphEvidenceItem>;
    }
  >();
  const relationAcc = new Map<string, RelationAccumulator>();

  for (const snapshot of snapshots) {
    for (const entity of snapshot.entities) {
      let target = entityAcc.get(entity.id);
      if (!target) {
        target = {
          id: entity.id,
          normalizedName: entity.normalizedName,
          kind: entity.kind,
          displayName: entity.displayName,
          displayWeight: -1,
          aliases: new Set(),
          documentIds: new Set(),
          occurrences: 0,
          evidence: new Map(),
        };
        entityAcc.set(entity.id, target);
      }
      if (KIND_PRIORITY[entity.kind] > KIND_PRIORITY[target.kind]) {
        target.kind = entity.kind;
      }
      const weight = entity.occurrences;
      if (entity.id.startsWith('ge:doc:')) {
        const docId = entity.id.slice('ge:doc:'.length);
        const live = documentsById.get(docId);
        if (live && target.displayWeight < Number.MAX_SAFE_INTEGER) {
          target.displayName = live.title || 'Untitled';
          target.normalizedName = normalizeKnowledgeKey(live.title) || docId;
          target.displayWeight = Number.MAX_SAFE_INTEGER;
        }
      } else if (
        weight > target.displayWeight ||
        (weight === target.displayWeight &&
          entity.displayName.localeCompare(target.displayName) < 0)
      ) {
        target.displayName = entity.displayName;
        target.displayWeight = weight;
      }
      for (const alias of entity.aliases ?? []) {
        if (alias.trim()) target.aliases.add(alias.trim());
      }
      for (const documentId of entity.documentIds ?? []) {
        target.documentIds.add(documentId);
      }
      target.occurrences += entity.occurrences;
      for (const item of entity.evidence ?? []) {
        target.evidence.set(evidenceKey(item), item);
      }
    }
    for (const relation of snapshot.relations) {
      let target = relationAcc.get(relation.id);
      if (!target) {
        target = {
          id: relation.id,
          fromEntityId: relation.fromEntityId,
          toEntityId: relation.toEntityId,
          kind: relation.kind,
          weight: 0,
          evidence: new Map(),
        };
        relationAcc.set(relation.id, target);
      }
      target.weight += relation.weight;
      for (const item of relation.evidence) {
        target.evidence.set(evidenceKey(item), item);
      }
    }
  }

  const entities: GraphEntity[] = [...entityAcc.values()]
    .map((entity) => {
      const evidence = sortedEvidence(entity.evidence, MAX_GLOBAL_ENTITY_EVIDENCE);
      const aliases = [...entity.aliases].sort();
      const documentIds = [...entity.documentIds].sort();
      return {
        id: entity.id,
        normalizedName: entity.normalizedName,
        displayName: entity.displayName,
        kind: entity.kind,
        ...(aliases.length > 0 ? { aliases } : {}),
        ...(documentIds.length > 0 ? { documentIds } : {}),
        occurrences: entity.occurrences,
        ...(evidence.length > 0 ? { evidence } : {}),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const entityIds = new Set(entities.map((entity) => entity.id));

  const relations: GraphRelation[] = [...relationAcc.values()]
    .filter(
      (relation) =>
        entityIds.has(relation.fromEntityId) && entityIds.has(relation.toEntityId),
    )
    .map((relation) => ({
      id: relation.id,
      fromEntityId: relation.fromEntityId,
      toEntityId: relation.toEntityId,
      kind: relation.kind,
      weight: relation.weight,
      evidence: sortedEvidence(relation.evidence, MAX_GLOBAL_RELATION_EVIDENCE),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const evidenceRows: GraphEvidenceRecord[] = [];
  for (const entity of entities) {
    for (const item of entity.evidence ?? []) {
      evidenceRows.push({
        id: evidenceRecordId({ entityId: entity.id, item }),
        entityId: entity.id,
        ...item,
      });
    }
  }
  for (const relation of relations) {
    for (const item of relation.evidence) {
      evidenceRows.push({
        id: evidenceRecordId({ relationId: relation.id, item }),
        relationId: relation.id,
        ...item,
      });
    }
  }
  const evidenceById = new Map<string, GraphEvidenceRecord>();
  for (const row of evidenceRows) {
    if (!evidenceById.has(row.id)) evidenceById.set(row.id, row);
  }
  const evidence = [...evidenceById.values()].sort((a, b) =>
    a.id.localeCompare(b.id),
  );

  const tagsAcc = new Map<string, DerivedTag>();
  for (const snapshot of snapshots) {
    const inlineKeys = new Set(
      (snapshot.inlineTags ?? []).map((tag) => normalizeKnowledgeKey(tag)),
    );
    const seenInDoc = new Set<string>();
    for (const rawTag of snapshot.tags ?? []) {
      const display = rawTag.trim();
      const normalized = normalizeKnowledgeKey(display);
      if (!display || !normalized || seenInDoc.has(normalized)) continue;
      seenInDoc.add(normalized);
      let tag = tagsAcc.get(normalized);
      if (!tag) {
        tag = {
          id: normalized,
          name: display,
          normalized,
          documentIds: [],
          occurrences: 0,
          inline: false,
        };
        tagsAcc.set(normalized, tag);
      }
      tag.documentIds.push(snapshot.documentId);
      if (inlineKeys.has(normalized)) tag.inline = true;
    }
  }
  const tags: DerivedTag[] = [...tagsAcc.values()]
    .map((tag) => ({
      ...tag,
      documentIds: [...new Set(tag.documentIds)].sort(),
      occurrences: new Set(tag.documentIds).size,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const links = [...input.links].sort((a, b) => a.id.localeCompare(b.id));
  const builtAt = input.documents.reduce(
    (max, document) => Math.max(max, document.updatedAt ?? 0),
    0,
  );

  return {
    version: KNOWLEDGE_GRAPH_VERSION,
    links,
    entities,
    relations,
    evidence,
    tags,
    docs: snapshots,
    meta: {
      version: KNOWLEDGE_GRAPH_VERSION,
      indexedDocuments: snapshots.length,
      totalDocuments: input.documents.length,
      entities: entities.length,
      relations: relations.length,
      links: links.length,
      tags: tags.length,
      builtAt,
    },
  };
}

export function emptyKnowledgeState(version = KNOWLEDGE_GRAPH_VERSION): KnowledgeState {
  return {
    version,
    links: [],
    entities: [],
    relations: [],
    evidence: [],
    tags: [],
    docs: [],
    meta: {
      version,
      indexedDocuments: 0,
      totalDocuments: 0,
      entities: 0,
      relations: 0,
      links: 0,
      tags: 0,
      builtAt: 0,
    },
  };
}

/** Full deterministic derivation from scratch. */
export function deriveKnowledgeState(
  documents: Document[],
  chaptersFor?: (document: Document) => StoredChapter[],
): KnowledgeState {
  const index = buildDocumentNameIndex(documents);
  const snapshots: KnowledgeDocSnapshot[] = [];
  const links: Link[] = [];
  for (const document of documents) {
    const chapters =
      document.format === 'markdown'
        ? deriveNoteChapterLayout(
            document.id,
            document.content ?? '',
            document.title || 'Note',
          ).chapters
        : (chaptersFor?.(document) ?? []);
    const layout =
      document.format === 'markdown'
        ? deriveNoteChapterLayout(
            document.id,
            document.content ?? '',
            document.title || 'Note',
          )
        : layoutForDocument(document, chapters);
    const documentLinks = deriveDocumentLinks(
      document,
      chapters,
      documents,
      index,
      layout,
    );
    links.push(...documentLinks);
    snapshots.push(
      deriveDocumentSnapshot(
        document,
        chapters,
        documents,
        index,
        documentLinks,
        layout,
      ),
    );
  }
  return materializeKnowledgeState({
    documents,
    snapshots,
    links: resolveLinks(links, documents, index),
  });
}
