/**
 * Shared normalization for links, tags and the local knowledge graph.
 *
 * Mirrors the library-search normalization (Unicode NFD, combining marks
 * removed, lowercase) so links, tags and search agree on what is "equal".
 */

export function foldKnowledgeText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Folded, whitespace-collapsed key used for titles, aliases, tags and names. */
export function normalizeKnowledgeKey(text: string): string {
  return foldKnowledgeText(text).replace(/\s+/g, ' ').trim();
}

export interface FoldedTextMap {
  folded: string;
  /** Original UTF-16 start offset for each folded character. */
  starts: number[];
  /** Original UTF-16 end offset (exclusive) for each folded character. */
  ends: number[];
}

/** Folds text while keeping a map back to original UTF-16 offsets. */
export function foldTextWithOffsets(text: string): FoldedTextMap {
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let index = 0;
  for (const ch of text) {
    const start = index;
    const end = index + ch.length;
    index = end;
    const part = foldKnowledgeText(ch);
    for (let i = 0; i < part.length; i += 1) {
      folded += part[i];
      starts.push(start);
      ends.push(end);
    }
  }
  return { folded, starts, ends };
}

/** True when the character at `index` is escaped by an odd backslash run. */
export function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}
