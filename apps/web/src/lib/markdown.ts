import { parseWikilinkInner } from './knowledge/wikilinks';

export type MarkdownInline =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: MarkdownInline[] }
  | { type: 'emphasis'; children: MarkdownInline[] }
  | { type: 'strike'; children: MarkdownInline[] }
  | { type: 'link'; href: string | null; children: MarkdownInline[] }
  | {
      type: 'wikilink';
      target: string;
      label?: string;
      heading?: string;
      blockId?: string;
      anchor?: string;
      raw: string;
    }
  | { type: 'image'; src: string | null; alt: string; title?: string }
  | { type: 'break' };

export type MarkdownListItem = {
  text: string;
  checked?: boolean;
};

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; language: string; text: string }
  | { type: 'blockquote'; blocks: MarkdownBlock[] }
  | {
      type: 'list';
      ordered: boolean;
      start: number;
      items: MarkdownListItem[];
    }
  | {
      type: 'table';
      align: Array<'left' | 'center' | 'right' | null>;
      headers: string[];
      rows: string[][];
    }
  | { type: 'hr' };

const SAFE_LINK_SCHEME = /^(https?:|mailto:)/i;
const SAFE_IMAGE_DATA = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;
const ESCAPABLE = '\\`*_{}[]()#+-.!|>~';

export function isSafeLinkHref(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (SAFE_LINK_SCHEME.test(value)) return true;
  if (value.startsWith('//')) return false;
  if (value.startsWith('/') || value.startsWith('./') || value.startsWith('../')) {
    return true;
  }
  if (value.startsWith('#')) return true;
  // Reject protocol-relative URLs and any unknown scheme (javascript:, data:, etc.).
  return !/^[a-z][a-z0-9+.-]*:/i.test(value);
}

export function isSafeImageSrc(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (/^https?:\/\//i.test(value)) return true;
  return SAFE_IMAGE_DATA.test(value);
}

function findClosing(input: string, marker: string, from: number): number {
  let index = input.indexOf(marker, from);
  while (index >= 0) {
    if (input[index - 1] !== '\\') return index;
    index = input.indexOf(marker, index + marker.length);
  }
  return -1;
}

function parseLinkTarget(
  input: string,
  start: number,
): { url: string; end: number; title?: string } | null {
  if (input[start] !== '(') return null;
  let index = start + 1;
  while (index < input.length && /\s/.test(input[index])) index += 1;
  let url = '';
  if (input[index] === '<') {
    const close = input.indexOf('>', index + 1);
    if (close < 0) return null;
    url = input.slice(index + 1, close);
    index = close + 1;
  } else {
    let depth = 0;
    const begin = index;
    while (index < input.length) {
      const ch = input[index];
      if (ch === '\\' && index + 1 < input.length) {
        index += 2;
        continue;
      }
      if (ch === '(') depth += 1;
      if (ch === ')') {
        if (depth === 0) break;
        depth -= 1;
      }
      if (/\s/.test(ch) && depth === 0) break;
      index += 1;
    }
    url = input.slice(begin, index);
  }
  while (index < input.length && /\s/.test(input[index])) index += 1;
  let title: string | undefined;
  if (input[index] === '"' || input[index] === "'") {
    const quote = input[index];
    const close = input.indexOf(quote, index + 1);
    if (close < 0) return null;
    title = input.slice(index + 1, close);
    index = close + 1;
    while (index < input.length && /\s/.test(input[index])) index += 1;
  }
  if (input[index] !== ')') return null;
  return {
    url: url.trim(),
    end: index + 1,
    ...(title !== undefined ? { title } : {}),
  };
}

/** Parses inline Markdown (emphasis, code, links, images, hard breaks). */
export function parseMarkdownInline(input: string): MarkdownInline[] {
  const tokens: MarkdownInline[] = [];
  let text = '';
  const flush = () => {
    if (text) {
      tokens.push({ type: 'text', value: text });
      text = '';
    }
  };
  let index = 0;
  while (index < input.length) {
    const ch = input[index];

    if (ch === '\\' && index + 1 < input.length && ESCAPABLE.includes(input[index + 1])) {
      text += input[index + 1];
      index += 2;
      continue;
    }

    if (ch === '\n') {
      flush();
      tokens.push({ type: 'break' });
      index += 1;
      continue;
    }

    if (ch === '`') {
      let run = 1;
      while (input[index + run] === '`') run += 1;
      const marker = '`'.repeat(run);
      const close = findClosing(input, marker, index + run);
      if (close >= 0) {
        flush();
        let code = input.slice(index + run, close);
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim()) {
          code = code.slice(1, -1);
        }
        tokens.push({ type: 'code', value: code });
        index = close + run;
        continue;
      }
    }

    if (ch === '[' && input[index + 1] === '[' && input[index - 1] !== '\\') {
      const close = input.indexOf(']]', index + 2);
      if (close > index + 2) {
        const inner = input.slice(index + 2, close);
        if (!inner.includes('\n') && !inner.includes('[[')) {
          const parts = parseWikilinkInner(inner);
          if (parts) {
            flush();
            tokens.push({
              type: 'wikilink',
              ...parts,
              raw: input.slice(index, close + 2),
            });
            index = close + 2;
            continue;
          }
        }
      }
    }

    if (ch === '!' && input[index + 1] === '[') {
      const closeLabel = input.indexOf(']', index + 2);
      if (closeLabel > index + 2 && input[closeLabel + 1] === '(') {
        const target = parseLinkTarget(input, closeLabel + 1);
        if (target) {
          flush();
          const alt = input.slice(index + 2, closeLabel);
          tokens.push({
            type: 'image',
            alt,
            src: isSafeImageSrc(target.url) ? target.url : null,
            ...(target.title !== undefined ? { title: target.title } : {}),
          });
          index = target.end;
          continue;
        }
      }
    }

    if (ch === '[') {
      let depth = 0;
      let closeLabel = -1;
      for (let cursor = index; cursor < input.length; cursor += 1) {
        if (input[cursor] === '[') depth += 1;
        else if (input[cursor] === ']') {
          depth -= 1;
          if (depth === 0) {
            closeLabel = cursor;
            break;
          }
        }
      }
      if (closeLabel > index && input[closeLabel + 1] === '(') {
        const target = parseLinkTarget(input, closeLabel + 1);
        if (target) {
          flush();
          const label = input.slice(index + 1, closeLabel);
          tokens.push({
            type: 'link',
            href: isSafeLinkHref(target.url) ? target.url : null,
            children: parseMarkdownInline(label),
          });
          index = target.end;
          continue;
        }
      }
    }

    if (ch === '<') {
      const close = input.indexOf('>', index + 1);
      if (close > index + 1) {
        const candidate = input.slice(index + 1, close).trim();
        if (SAFE_LINK_SCHEME.test(candidate) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) {
          flush();
          const href = SAFE_LINK_SCHEME.test(candidate) ? candidate : `mailto:${candidate}`;
          tokens.push({
            type: 'link',
            href,
            children: [{ type: 'text', value: candidate }],
          });
          index = close + 1;
          continue;
        }
      }
    }

    const strongMarker =
      (input.startsWith('**', index) && '**') ||
      (input.startsWith('__', index) && '__') ||
      '';
    if (strongMarker) {
      const close = findClosing(input, strongMarker, index + 2);
      if (close > index + 2) {
        flush();
        tokens.push({
          type: 'strong',
          children: parseMarkdownInline(input.slice(index + 2, close)),
        });
        index = close + 2;
        continue;
      }
    }

    if (input.startsWith('~~', index)) {
      const close = findClosing(input, '~~', index + 2);
      if (close > index + 2) {
        flush();
        tokens.push({
          type: 'strike',
          children: parseMarkdownInline(input.slice(index + 2, close)),
        });
        index = close + 2;
        continue;
      }
    }

    if (ch === '*' || ch === '_') {
      if (input[index + 1] === ch) {
        // Handled above as strong; fall through as literal.
      } else {
        const close = findClosing(input, ch, index + 1);
        if (close > index + 1) {
          flush();
          tokens.push({
            type: 'emphasis',
            children: parseMarkdownInline(input.slice(index + 1, close)),
          });
          index = close + 1;
          continue;
        }
      }
    }

    text += ch;
    index += 1;
  }
  flush();
  return tokens;
}

function isFenceStart(line: string): boolean {
  return /^\s*(```+|~~~+)/.test(line);
}

function isHeadingStart(line: string): boolean {
  return /^\s{0,3}#{1,6}\s+/.test(line);
}

function isHr(line: string): boolean {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function isBlockquoteStart(line: string): boolean {
  return /^\s{0,3}>\s?/.test(line);
}

function listMatch(line: string): { ordered: boolean; marker: string; text: string } | null {
  const match = line.match(/^(\s{0,3})([-+*]|\d+[.)])\s+(.*)$/);
  if (!match) return null;
  const marker = match[2];
  return {
    ordered: /\d/.test(marker),
    marker,
    text: match[3],
  };
}

function splitTableRow(line: string): string[] {
  let value = line.trim();
  if (value.startsWith('|')) value = value.slice(1);
  if (value.endsWith('|')) value = value.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '\\' && value[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (value[i] === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += value[i];
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlign(line: string): Array<'left' | 'center' | 'right' | null> | null {
  if (!line.includes('-')) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const align: Array<'left' | 'center' | 'right' | null> = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell.replace(/\s/g, ''))) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    align.push(left && right ? 'center' : left ? 'left' : right ? 'right' : null);
  }
  return align;
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index];
  return (
    isFenceStart(line) ||
    isHeadingStart(line) ||
    isHr(line) ||
    isBlockquoteStart(line) ||
    listMatch(line) !== null ||
    (line.includes('|') &&
      index + 1 < lines.length &&
      parseTableAlign(lines[index + 1]) !== null)
  );
}

/** Parses a Markdown document into renderer-friendly blocks. */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = line.match(/^\s*(```+|~~~+)\s*([\w-]*)/);
    if (fence) {
      const marker = fence[1][0];
      const language = fence[2] ?? '';
      const code: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index];
        if (
          candidate.trim().startsWith(marker.repeat(3)) &&
          candidate.trim().replace(/[`~]/g, '') === ''
        ) {
          index += 1;
          break;
        }
        code.push(candidate);
        index += 1;
      }
      blocks.push({ type: 'code', language, text: code.join('\n') });
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: Math.min(6, heading[1].length) as 1 | 2 | 3 | 4 | 5 | 6,
        text: heading[2],
      });
      index += 1;
      continue;
    }

    if (isHr(line)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    if (isBlockquoteStart(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const current = lines[index];
        if (!isBlockquoteStart(current)) break;
        quoteLines.push(current.replace(/^\s{0,3}>\s?/, ''));
        index += 1;
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseMarkdownBlocks(quoteLines.join('\n')),
      });
      continue;
    }

    if (line.includes('|') && index + 1 < lines.length) {
      const align = parseTableAlign(lines[index + 1]);
      if (align) {
        const headers = splitTableRow(line);
        index += 2;
        const rows: string[][] = [];
        while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
          const cells = splitTableRow(lines[index]);
          while (cells.length < headers.length) cells.push('');
          rows.push(cells.slice(0, headers.length));
          index += 1;
        }
        const normalizedAlign = headers.map((_, column) => align[column] ?? null);
        blocks.push({ type: 'table', align: normalizedAlign, headers, rows });
        continue;
      }
    }

    const firstItem = listMatch(line);
    if (firstItem) {
      const ordered = firstItem.ordered;
      const start = Number.parseInt(firstItem.marker, 10) || 1;
      const items: MarkdownListItem[] = [];
      while (index < lines.length) {
        const item = listMatch(lines[index]);
        if (!item || item.ordered !== ordered) break;
        let text = item.text;
        let checked: boolean | undefined;
        const task = text.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) {
          checked = task[1].toLowerCase() === 'x';
          text = task[2];
        }
        const continuation: string[] = [text];
        index += 1;
        while (index < lines.length) {
          const next = lines[index];
          if (!next.trim() || listMatch(next) || startsBlock(lines, index)) break;
          if (/^\s{2,}/.test(next)) {
            continuation.push(next.trim());
            index += 1;
            continue;
          }
          break;
        }
        items.push({ text: continuation.join('\n'), ...(checked !== undefined ? { checked } : {}) });
        if (index < lines.length && !lines[index].trim()) {
          let lookahead = index;
          while (lookahead < lines.length && !lines[lookahead].trim()) lookahead += 1;
          const nextItem = lookahead < lines.length ? listMatch(lines[lookahead]) : null;
          if (nextItem && nextItem.ordered === ordered) {
            index = lookahead;
            continue;
          }
          break;
        }
      }
      blocks.push({ type: 'list', ordered, start, items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index];
      if (!current.trim()) break;
      if (paragraphLines.length > 0 && startsBlock(lines, index)) break;
      paragraphLines.push(current);
      index += 1;
    }
    blocks.push({ type: 'paragraph', text: paragraphLines.join('\n') });
  }

  return blocks;
}
