import { fnv1a32 } from '../hash';
import { deriveNoteChapterLayout, stripTrailingBlockId } from '../notes';

export type SharedBlockKind = 'heading' | 'body' | 'quote' | 'listItem' | 'code';

export interface SharedNoteBlock {
  blockId: string;
  kind: SharedBlockKind;
  text: string;
  startLine: number;
  endLine: number;
}

const ATX_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

function sharedHeadingId(text: string): string {
  return `bh${fnv1a32(`heading:${text}`).toString(16).padStart(8, '0')}`;
}

/**
 * Deterministic block anchors for shared-note comments. Paragraph/list/quote/
 * code ids come from the existing Phase 4 content-addressed layout; headings
 * get a stable content hash (or their explicit `^block-id`).
 */
export function deriveSharedNoteBlocks(markdown: string): SharedNoteBlock[] {
  const layout = deriveNoteChapterLayout('shared', markdown, 'Shared note');
  const used = new Set<string>();
  const blocks: SharedNoteBlock[] = [];

  for (const heading of layout.headings) {
    if (heading.line < 0) continue;
    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    const rawLine = lines[heading.line] ?? '';
    const match = rawLine.match(ATX_HEADING);
    if (!match) continue;
    const { text, blockId: explicit } = stripTrailingBlockId(match[2]);
    const textClean = text.trim();
    if (!textClean) continue;
    let candidate = explicit ?? sharedHeadingId(textClean);
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${explicit ?? sharedHeadingId(textClean)}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    blocks.push({
      blockId: candidate,
      kind: 'heading',
      text: textClean,
      startLine: heading.line,
      endLine: heading.line,
    });
  }

  for (const block of layout.blocks) {
    let candidate = block.blockId;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${block.blockId}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    blocks.push({
      blockId: candidate,
      kind: block.kind as SharedBlockKind,
      text: block.text,
      startLine: block.startLine,
      endLine: block.endLine,
    });
  }

  blocks.sort((a, b) => {
    if (a.startLine !== b.startLine) return a.startLine - b.startLine;
    if (a.kind !== b.kind) {
      if (a.kind === 'heading') return -1;
      if (b.kind === 'heading') return 1;
    }
    return a.blockId.localeCompare(b.blockId);
  });
  return blocks;
}

export function findSharedBlockAtLine(
  blocks: SharedNoteBlock[],
  line1Based: number,
): SharedNoteBlock | null {
  if (blocks.length === 0) return null;
  const line0 = Math.max(0, line1Based - 1);
  const direct = blocks.find(
    (block) => block.startLine <= line0 && block.endLine >= line0,
  );
  if (direct) return direct;
  let last: SharedNoteBlock | null = null;
  for (const block of blocks) {
    if (block.startLine <= line0) last = block;
    else break;
  }
  return last ?? blocks[0] ?? null;
}

export function blockQuoteSnippet(text: string, max = 180): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, Math.max(0, max - 1))}…`;
}

export function findBlockById(
  blocks: SharedNoteBlock[],
  blockId: string | null | undefined,
): SharedNoteBlock | null {
  if (!blockId) return null;
  return blocks.find((block) => block.blockId === blockId) ?? null;
}
