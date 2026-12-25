import type { Document } from '../../types';
import { deriveNoteChapterLayout } from '../notes';
import { isEscapedAt, normalizeKnowledgeKey } from './normalize';
import { computeMaskedMarkdown } from './tags';

export interface WikilinkParts {
  target: string;
  label?: string;
  heading?: string;
  blockId?: string;
  anchor?: string;
}

export interface ParsedWikilink extends WikilinkParts {
  raw: string;
  /** UTF-16 offsets of the whole `[[...]]` span. */
  start: number;
  end: number;
  /** UTF-16 offsets of the target portion (excluding label/anchor/whitespace). */
  targetStart: number;
  targetEnd: number;
  line: number;
}

/**
 * Parses the inside of a `[[...]]` occurrence:
 * `Target`, `Target|Label`, `Target#Heading`, `Target#^block`.
 */
export function parseWikilinkInner(inner: string): WikilinkParts | null {
  const pipe = inner.indexOf('|');
  const escapedPipe = pipe > 0 && inner[pipe - 1] === '\\';
  const targetSegmentEnd = pipe >= 0 ? (escapedPipe ? pipe - 1 : pipe) : inner.length;
  const targetSegment = inner.slice(0, targetSegmentEnd);
  const hash = targetSegment.indexOf('#');
  const target = (hash >= 0 ? targetSegment.slice(0, hash) : targetSegment).trim();
  if (!target) return null;
  const labelRaw = pipe >= 0 ? inner.slice(pipe + 1).trim() : '';
  const anchorRaw = hash >= 0 ? targetSegment.slice(hash + 1).trim() : '';
  let heading: string | undefined;
  let blockId: string | undefined;
  if (anchorRaw) {
    if (anchorRaw.startsWith('^')) {
      const candidate = anchorRaw.slice(1).trim();
      if (candidate) blockId = candidate;
    } else {
      heading = anchorRaw;
    }
  }
  return {
    target,
    ...(labelRaw ? { label: labelRaw } : {}),
    ...(heading ? { heading } : {}),
    ...(blockId ? { blockId } : {}),
    ...(anchorRaw ? { anchor: anchorRaw } : {}),
  };
}

function lineNumberAt(text: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Parses `[[wikilinks]]` in Markdown source, skipping fenced and inline code.
 * Offsets refer to the original source string.
 */
export function parseWikilinks(markdown: string): ParsedWikilink[] {
  if (!markdown || !markdown.includes('[[')) return [];
  const masked = computeMaskedMarkdown(markdown, { maskUrls: false });
  const links: ParsedWikilink[] = [];
  let index = 0;
  while (index < masked.length) {
    const open = masked.indexOf('[[', index);
    if (open < 0) break;
    if (isEscapedAt(markdown, open)) {
      index = open + 1;
      continue;
    }
    const close = masked.indexOf(']]', open + 2);
    if (close < 0) break;
    const inner = markdown.slice(open + 2, close);
    if (inner.includes('\n') || inner.includes('[[')) {
      index = open + 1;
      continue;
    }
    const parts = parseWikilinkInner(inner);
    if (!parts) {
      index = close + 2;
      continue;
    }
    const innerStart = open + 2;
    const pipe = inner.indexOf('|');
    const escapedPipe = pipe > 0 && inner[pipe - 1] === '\\';
    const targetSegmentEnd = pipe >= 0 ? (escapedPipe ? pipe - 1 : pipe) : inner.length;
    const targetSegment = inner.slice(0, targetSegmentEnd);
    const hash = targetSegment.indexOf('#');
    const targetPortion = hash >= 0 ? targetSegment.slice(0, hash) : targetSegment;
    const leading = (targetPortion.match(/^\s*/) ?? [''])[0].length;
    const targetStart = innerStart + leading;
    const targetEnd = targetStart + parts.target.length;
    links.push({
      ...parts,
      raw: markdown.slice(open, close + 2),
      start: open,
      end: close + 2,
      targetStart,
      targetEnd,
      line: lineNumberAt(markdown, open),
    });
    index = close + 2;
  }
  return links;
}

export type DocumentNameSource = Pick<Document, 'id' | 'title'> & {
  aliases?: string[];
  createdAt?: number;
  /** Source filename/path; Obsidian links can target the filename stem. */
  fileName?: string;
};

export interface DocumentNameIndex {
  /** Folded title/alias -> deterministic candidate document ids. */
  names: Map<string, string[]>;
  documents: Map<string, DocumentNameSource>;
}

export function buildDocumentNameIndex(
  documents: DocumentNameSource[],
): DocumentNameIndex {
  const buckets = new Map<string, string[]>();
  const byId = new Map<string, DocumentNameSource>();
  const ordered = [...documents].sort(
    (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id.localeCompare(b.id),
  );
  for (const document of ordered) {
    byId.set(document.id, document);
    const keys = new Set<string>();
    const titleKey = normalizeKnowledgeKey(document.title);
    if (titleKey) keys.add(titleKey);
    for (const alias of document.aliases ?? []) {
      const aliasKey = normalizeKnowledgeKey(alias);
      if (aliasKey) keys.add(aliasKey);
    }
    const fileName = (document.fileName ?? '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\.\//, '');
    if (fileName) {
      const withoutExtension = fileName.replace(/\.(md|markdown)$/i, '');
      const baseStem = withoutExtension.split('/').pop() ?? '';
      for (const candidate of [withoutExtension, baseStem]) {
        const key = normalizeKnowledgeKey(candidate);
        if (key) keys.add(key);
      }
    }
    for (const key of keys) {
      const list = buckets.get(key);
      if (list) {
        if (!list.includes(document.id)) list.push(document.id);
      } else {
        buckets.set(key, [document.id]);
      }
    }
  }
  return { names: buckets, documents: byId };
}

export interface DocumentNameResolution {
  documentId?: string;
  candidates: string[];
  ambiguous: boolean;
}

export function resolveDocumentName(
  name: string,
  index: DocumentNameIndex,
): DocumentNameResolution {
  const key = normalizeKnowledgeKey(name);
  const candidates = key ? (index.names.get(key) ?? []) : [];
  if (candidates.length === 0) {
    return { candidates: [], ambiguous: false };
  }
  return {
    documentId: candidates[0],
    candidates: [...candidates],
    ambiguous: candidates.length > 1,
  };
}

export interface WikilinkResolution {
  status: 'resolved' | 'ambiguous' | 'unresolved';
  documentId?: string;
  targetTitle: string;
  targetKey: string;
  candidates: string[];
  ambiguous: boolean;
  anchor?: string;
  heading?: string;
  blockId?: string;
}

export function resolveWikilink(
  link: Pick<ParsedWikilink, 'target' | 'heading' | 'blockId' | 'anchor'>,
  index: DocumentNameIndex,
): WikilinkResolution {
  const resolution = resolveDocumentName(link.target, index);
  const targetKey = normalizeKnowledgeKey(link.target);
  const status: WikilinkResolution['status'] =
    resolution.candidates.length === 0
      ? 'unresolved'
      : resolution.ambiguous
        ? 'ambiguous'
        : 'resolved';
  return {
    status,
    ...(resolution.documentId ? { documentId: resolution.documentId } : {}),
    targetTitle: link.target,
    targetKey,
    candidates: resolution.candidates,
    ambiguous: resolution.ambiguous,
    ...(link.anchor ? { anchor: link.anchor } : {}),
    ...(link.heading ? { heading: link.heading } : {}),
    ...(link.blockId ? { blockId: link.blockId } : {}),
  };
}

/**
 * Resolves a heading/block anchor inside a Markdown document.
 */
export function resolveWikilinkAnchorInMarkdown(
  markdown: string,
  anchor: { heading?: string; blockId?: string },
  documentId?: string,
): { heading?: string; blockId?: string; found: boolean } {
  const layout = deriveNoteChapterLayout(documentId ?? 'preview', markdown, '');
  const blockIds = new Set(layout.blocks.map((block) => block.blockId));
  for (const heading of layout.headings) {
    if (heading.blockId) blockIds.add(heading.blockId);
  }
  const headingList = layout.chapters.map((chapter) =>
    normalizeKnowledgeKey(chapter.title),
  );
  if (anchor.blockId) {
    return { blockId: anchor.blockId, found: blockIds.has(anchor.blockId) };
  }
  if (anchor.heading) {
    const wanted = normalizeKnowledgeKey(anchor.heading);
    const found = headingList.some((title) => title === wanted);
    return { heading: anchor.heading, found };
  }
  return { found: true };
}

/**
 * Rewrites the target portion of inbound wikilinks on rename, preserving
 * labels, anchors and spacing. Code fences/spans are never touched.
 */
export function rewriteWikilinksForRename(
  markdown: string,
  oldTitle: string,
  newTitle: string,
): { content: string; changed: number } {
  const oldKey = normalizeKnowledgeKey(oldTitle);
  const replacement = newTitle.trim();
  if (!oldKey || !replacement || !markdown.includes('[[')) {
    return { content: markdown, changed: 0 };
  }
  const links = parseWikilinks(markdown);
  let content = markdown;
  let changed = 0;
  for (let i = links.length - 1; i >= 0; i -= 1) {
    const link = links[i];
    if (normalizeKnowledgeKey(link.target) !== oldKey) continue;
    if (markdown.slice(link.targetStart, link.targetEnd) === replacement) continue;
    content =
      content.slice(0, link.targetStart) + replacement + content.slice(link.targetEnd);
    changed += 1;
  }
  return { content, changed };
}

/** Rewrites every inbound wikilink across a set of Markdown notes. */
export function rewriteInboundWikilinks(
  documents: Array<Pick<Document, 'id' | 'title' | 'content'>>,
  oldTitle: string,
  newTitle: string,
): Array<{ documentId: string; content: string }> {
  const changed: Array<{ documentId: string; content: string }> = [];
  for (const document of documents) {
    const content = document.content ?? '';
    if (!content.includes('[[')) continue;
    const result = rewriteWikilinksForRename(content, oldTitle, newTitle);
    if (result.changed > 0) {
      changed.push({ documentId: document.id, content: result.content });
    }
  }
  return changed;
}
