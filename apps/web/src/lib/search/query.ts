import {
  emptySearchFilters,
  type NormalizedSearchFilters,
  type ParsedSearchQuery,
  type SearchFilters,
  type SearchMatchRange,
  type SearchQueryTerm,
  type SearchResultItem,
  type SearchResponse,
} from './types';

/**
 * Search normalization shared with `crates/goosh-core/src/search.rs`:
 * Unicode NFD, combining marks removed, lowercase.
 */
export function normalizeSearchText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function normalizeFilterValue(value: string): string {
  return normalizeSearchText(value)
    .replace(/["']/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}

function normalizeFormatValue(value: string): string {
  const normalized = normalizeFilterValue(value);
  if (normalized === 'md' || normalized === 'note' || normalized === 'markdown-note') {
    return 'markdown';
  }
  return normalized;
}

export interface SearchToken {
  /** Diacritic-folded lowercase token value. */
  value: string;
  /** UTF-16 offset in the original text. */
  start: number;
  /** UTF-16 offset in the original text. */
  end: number;
}

/** Folds one Unicode code point for search comparison. */
export function foldSearchChar(ch: string): string {
  return ch.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

function isMarkChar(ch: string): boolean {
  return /\p{M}/u.test(ch);
}

function isTokenFold(folded: string): boolean {
  return folded.length > 0 && /^[\p{L}\p{N}]+$/u.test(folded);
}

/**
 * Tokenizes text into Unicode letter/number runs with original UTF-16
 * offsets. Combines are folded, so `Café` yields `cafe` with the span of the
 * original word.
 */
export function tokenizeSearchTextWithOffsets(text: string): SearchToken[] {
  const tokens: SearchToken[] = [];
  let current: SearchToken | null = null;
  let offset = 0;
  for (const ch of text) {
    const start = offset;
    const end = offset + ch.length;
    offset = end;
    const folded = foldSearchChar(ch);
    if (folded.length === 0) {
      if (current && isMarkChar(ch)) current.end = end;
      continue;
    }
    if (isTokenFold(folded)) {
      if (!current) current = { value: folded, start, end };
      else {
        current.value += folded;
        current.end = end;
      }
    } else if (current) {
      tokens.push(current);
      current = null;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

export function tokenizeSearchText(text: string): string[] {
  return tokenizeSearchTextWithOffsets(text).map((token) => token.value);
}

interface ScannedPiece {
  text: string;
  quoted: boolean;
  filterKey?: 'format' | 'tag' | 'collection';
}

function scanQuery(raw: string): ScannedPiece[] {
  const pieces: ScannedPiece[] = [];
  const n = raw.length;
  const isSpace = (ch: string) => /\s/u.test(ch);
  let i = 0;

  while (i < n) {
    while (i < n && isSpace(raw[i])) i += 1;
    if (i >= n) break;

    const prefix = raw.slice(i).match(/^(tag|format|collection):/i);
    if (prefix) {
      const key = prefix[1].toLowerCase() as 'tag' | 'format' | 'collection';
      i += prefix[0].length;
      let value = '';
      if (raw[i] === '"') {
        const close = raw.indexOf('"', i + 1);
        if (close !== -1) {
          value = raw.slice(i + 1, close);
          i = close + 1;
        } else {
          let j = i + 1;
          while (j < n && !isSpace(raw[j])) j += 1;
          value = raw.slice(i + 1, j);
          i = j;
        }
      } else {
        let j = i;
        while (j < n && !isSpace(raw[j])) j += 1;
        value = raw.slice(i, j);
        i = j;
      }
      pieces.push({ text: value, quoted: true, filterKey: key });
      continue;
    }

    if (raw[i] === '"') {
      const close = raw.indexOf('"', i + 1);
      if (close !== -1) {
        pieces.push({ text: raw.slice(i + 1, close), quoted: true });
        i = close + 1;
        continue;
      }
      // Unmatched quote: treat it as ordinary punctuation in a plain term.
    }

    let j = i;
    while (j < n && !isSpace(raw[j])) j += 1;
    pieces.push({ text: raw.slice(i, j), quoted: false });
    i = j;
  }
  return pieces;
}

function pushUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) list.push(value);
}

export function emptyNormalizedFilters(): NormalizedSearchFilters {
  return emptySearchFilters();
}

export function mergeFilters(
  explicit?: SearchFilters,
  target: NormalizedSearchFilters = emptySearchFilters(),
): NormalizedSearchFilters {
  if (!explicit) return target;
  const formats = explicit.format;
  if (formats !== undefined) {
    for (const raw of Array.isArray(formats) ? formats : [formats]) {
      const value = normalizeFormatValue(String(raw));
      pushUnique(target.format, value);
    }
  }
  const tags = explicit.tag;
  if (tags !== undefined) {
    for (const raw of Array.isArray(tags) ? tags : [tags]) {
      pushUnique(target.tag, normalizeFilterValue(String(raw)));
    }
  }
  const collections = explicit.collection;
  if (collections !== undefined) {
    for (const raw of Array.isArray(collections) ? collections : [collections]) {
      pushUnique(target.collection, normalizeFilterValue(String(raw)));
    }
  }
  return target;
}

/**
 * Parses a user query into normalized terms and filters. Quotes group exact
 * phrases when balanced; every other punctuation mark and FTS-style operator
 * is ordinary text and can never produce a query syntax error.
 */
export function parseSearchQuery(
  raw: string,
  explicitFilters?: SearchFilters,
): ParsedSearchQuery {
  const filters = mergeFilters(explicitFilters);
  const terms: SearchQueryTerm[] = [];

  for (const piece of scanQuery(raw)) {
    if (piece.filterKey) {
      const value =
        piece.filterKey === 'format'
          ? normalizeFormatValue(piece.text)
          : normalizeFilterValue(piece.text);
      pushUnique(filters[piece.filterKey], value);
      continue;
    }
    const tokens = tokenizeSearchText(piece.text);
    if (tokens.length === 0) continue;
    if (piece.quoted) {
      terms.push({ kind: 'phrase', tokens });
    } else {
      // Punctuation splits a bare term into independent prefix terms, each
      // combined with AND semantics.
      for (const token of tokens) {
        terms.push({ kind: 'term', tokens: [token] });
      }
    }
  }

  const hasFilters =
    filters.format.length > 0 ||
    filters.tag.length > 0 ||
    filters.collection.length > 0;
  return {
    raw,
    terms,
    filters,
    hasText: terms.length > 0,
    isIdle: raw.trim().length === 0 && !hasFilters,
    normalizedTerms: terms.flatMap((term) => term.tokens),
  };
}

export interface TokenMatch {
  /** Token index range [tokenStart, tokenEnd) in the token array. */
  tokenStart: number;
  tokenEnd: number;
  /** UTF-16 original span. */
  start: number;
  end: number;
}

/** Finds every occurrence of a query term in a token stream. */
export function findTermMatches(
  tokens: SearchToken[],
  term: SearchQueryTerm,
): TokenMatch[] {
  const matches: TokenMatch[] = [];
  if (term.tokens.length === 0) return matches;

  if (term.kind === 'term') {
    const needle = term.tokens[0];
    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i].value.startsWith(needle)) {
        matches.push({
          tokenStart: i,
          tokenEnd: i + 1,
          start: tokens[i].start,
          end: tokens[i].end,
        });
      }
    }
    return matches;
  }

  const length = term.tokens.length;
  for (let i = 0; i + length <= tokens.length; i += 1) {
    let ok = true;
    for (let j = 0; j < length; j += 1) {
      if (tokens[i + j].value !== term.tokens[j]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    matches.push({
      tokenStart: i,
      tokenEnd: i + length,
      start: tokens[i].start,
      end: tokens[i + length - 1].end,
    });
    i += length - 1;
  }
  return matches;
}

export function textMatchesAllTerms(
  text: string,
  terms: SearchQueryTerm[],
): boolean {
  const tokens = tokenizeSearchTextWithOffsets(text);
  return terms.every((term) => findTermMatches(tokens, term).length > 0);
}

interface EmittedChar {
  ch: string;
  origStart: number;
  origEnd: number;
}

function mergeRanges(ranges: SearchMatchRange[]): SearchMatchRange[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );
  const merged: SearchMatchRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

export interface SnippetResult {
  snippet: string;
  matches: SearchMatchRange[];
  /** Original UTF-16 span of the first match in the source text. */
  firstStart: number | null;
  firstEnd: number | null;
}

/**
 * Builds a plain-text snippet around the earliest match with safe ranges
 * relative to the snippet. Whitespace is collapsed; no HTML is produced.
 */
export function buildSearchSnippet(
  text: string,
  terms: SearchQueryTerm[],
  contextBefore = 40,
  contextAfter = 90,
): SnippetResult {
  const tokens = tokenizeSearchTextWithOffsets(text);
  const allMatches: TokenMatch[] = [];
  for (const term of terms) {
    allMatches.push(...findTermMatches(tokens, term));
  }
  if (allMatches.length === 0) {
    const collapsed = text.replace(/\s+/g, ' ').trim();
    const limited =
      collapsed.length > contextBefore + contextAfter
        ? `${collapsed.slice(0, contextBefore + contextAfter)}…`
        : collapsed;
    return { snippet: limited, matches: [], firstStart: null, firstEnd: null };
  }

  allMatches.sort((a, b) => a.start - b.start || a.end - b.end);
  const focus = allMatches[0];
  const textLength = text.length;
  const windowStart = Math.max(0, focus.start - contextBefore);
  const windowEnd = Math.min(textLength, focus.end + contextAfter);

  // Collapse whitespace into single spaces while remembering original spans.
  const emitted: EmittedChar[] = [];
  let offset = windowStart;
  for (const ch of text.slice(windowStart, windowEnd)) {
    const origStart = offset;
    const origEnd = offset + ch.length;
    offset = origEnd;
    if (/\s/u.test(ch)) {
      if (emitted.length > 0 && emitted[emitted.length - 1].ch !== ' ') {
        emitted.push({ ch: ' ', origStart, origEnd });
      }
    } else {
      emitted.push({ ch, origStart, origEnd });
    }
  }
  while (emitted.length > 0 && emitted[emitted.length - 1].ch === ' ') {
    emitted.pop();
  }
  while (emitted.length > 0 && emitted[0].ch === ' ') {
    emitted.shift();
  }

  const prefix = windowStart > 0 ? '…' : '';
  const suffix = windowEnd < textLength ? '…' : '';
  const snippet = `${prefix}${emitted.map((item) => item.ch).join('')}${suffix}`;

  const ranges: SearchMatchRange[] = [];
  for (const match of allMatches) {
    if (match.end <= windowStart || match.start >= windowEnd) continue;
    let firstIndex = -1;
    let lastIndex = -1;
    for (let i = 0; i < emitted.length; i += 1) {
      const item = emitted[i];
      if (item.ch === ' ') continue;
      if (item.origEnd > match.start && firstIndex < 0) firstIndex = i;
      if (item.origStart < match.end) lastIndex = i;
    }
    if (firstIndex < 0 || lastIndex < firstIndex) continue;
    ranges.push({
      start: prefix.length + firstIndex,
      end: prefix.length + lastIndex + 1,
    });
  }

  return {
    snippet,
    matches: mergeRanges(ranges),
    firstStart: focus.start,
    firstEnd: focus.end,
  };
}

export function readerHref(
  documentId: string,
  chapterId: string | null,
  paragraphId: string | null,
  start?: number | null,
  end?: number | null,
): string {
  const base = `/reader/${encodeURIComponent(documentId)}`;
  if (!chapterId && !paragraphId) return base;
  const parts: string[] = [];
  if (chapterId) parts.push(`chapter=${encodeURIComponent(chapterId)}`);
  if (paragraphId) parts.push(`paragraph=${encodeURIComponent(paragraphId)}`);
  if (
    typeof start === 'number' &&
    typeof end === 'number' &&
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    start >= 0 &&
    end > start
  ) {
    parts.push(`start=${start}`);
    parts.push(`end=${end}`);
  }
  return parts.length > 0 ? `${base}?${parts.join('&')}` : base;
}

export function noteHref(documentId: string): string {
  return `/note/${encodeURIComponent(documentId)}`;
}

export function resultHrefFor(
  documentId: string,
  format: string,
  chapterId: string | null,
  paragraphId: string | null,
  start?: number | null,
  end?: number | null,
): string {
  if (format === 'markdown') return noteHref(documentId);
  return readerHref(documentId, chapterId, paragraphId, start, end);
}

export function filterMatchesDocument(
  document: {
    format: string;
    tags: string[];
    collections: string[];
  },
  filters: NormalizedSearchFilters,
): boolean {
  if (
    filters.format.length > 0 &&
    !filters.format.includes(normalizeFormatValue(document.format))
  ) {
    return false;
  }
  if (filters.tag.length > 0) {
    const tags = new Set(document.tags.map((tag) => normalizeFilterValue(tag)));
    for (const tag of filters.tag) {
      if (!tags.has(tag)) return false;
    }
  }
  if (filters.collection.length > 0) {
    const collections = new Set(
      document.collections.map((name) => normalizeFilterValue(name)),
    );
    if (!filters.collection.some((name) => collections.has(name))) {
      return false;
    }
  }
  return true;
}

export function sortAndLimitItems(
  items: SearchResultItem[],
  limit: number,
): { groups: SearchResponse['groups']; selected: SearchResultItem[]; truncated: boolean } {
  const sorted = [...items].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.title !== b.title) return a.title.localeCompare(b.title);
    const aOrder = a.paragraphId ?? '';
    const bOrder = b.paragraphId ?? '';
    return aOrder.localeCompare(bOrder);
  });
  const selected = sorted.slice(0, limit);
  const groups: SearchResponse['groups'] = {
    notes: [],
    documents: [],
    passages: [],
  };
  for (const item of selected) {
    if (item.group === 'note') groups.notes.push(item);
    else if (item.group === 'document') groups.documents.push(item);
    else groups.passages.push(item);
  }
  return { groups, selected, truncated: sorted.length > selected.length };
}

export function clampSearchLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return 50;
  return Math.max(1, Math.min(200, Math.floor(limit)));
}
