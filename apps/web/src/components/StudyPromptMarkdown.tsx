import type { ReactNode } from 'react';

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      nodes.push(
        <code key={`${keyPrefix}-${index}`} className="study-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      nodes.push(
        <strong key={`${keyPrefix}-${index}`}>{token.slice(2, -2)}</strong>,
      );
    }
    index += 1;
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

interface MarkdownBlock {
  kind: 'paragraph' | 'list' | 'ordered' | 'code';
  text: string;
  language?: string;
}

function parseBlocks(content: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim().startsWith('```')) {
      const language = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({
        kind: 'code',
        text: codeLines.join('\n'),
        ...(language ? { language } : {}),
      });
      continue;
    }
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const isBullet = /^\s*[-*]\s+/.test(line);
    const isOrdered = /^\s*\d+[.)]\s+/.test(line);
    if (isBullet || isOrdered) {
      const collected: string[] = [];
      const matcher = isBullet ? /^\s*[-*]\s+/ : /^\s*\d+[.)]\s+/;
      while (index < lines.length && lines[index].trim()) {
        const current = lines[index];
        if (matcher.test(current)) {
          collected.push(current.replace(matcher, ''));
        } else if (/^\s+/.test(current) && collected.length > 0) {
          collected[collected.length - 1] += ` ${current.trim()}`;
        } else {
          break;
        }
        index += 1;
      }
      blocks.push({
        kind: isBullet ? 'list' : 'ordered',
        text: collected.join('\n'),
      });
      continue;
    }
    const paragraphLines: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !lines[index].trim().startsWith('```') &&
      !/^\s*[-*]\s+/.test(lines[index]) &&
      !/^\s*\d+[.)]\s+/.test(lines[index])
    ) {
      paragraphLines.push(lines[index].trim());
      index += 1;
    }
    blocks.push({ kind: 'paragraph', text: paragraphLines.join(' ') });
  }
  return blocks;
}

/**
 * Small Markdown-friendly renderer for generated coding prompts. It renders
 * React text nodes only — no HTML injection — and supports paragraphs, lists,
 * fenced code blocks, inline code, and bold text.
 */
export function StudyPromptMarkdown({ content }: { content: string }) {
  const blocks = parseBlocks(content);
  if (blocks.length === 0) return null;
  return (
    <div className="study-markdown">
      {blocks.map((block, blockIndex) => {
        if (block.kind === 'code') {
          return (
            <pre className="study-code-block" key={`block-${blockIndex}`}>
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.kind === 'list' || block.kind === 'ordered') {
          const items = block.text.split('\n').filter(Boolean);
          const ListTag = block.kind === 'ordered' ? 'ol' : 'ul';
          return (
            <ListTag key={`block-${blockIndex}`}>
              {items.map((item, itemIndex) => (
                <li key={`item-${blockIndex}-${itemIndex}`}>
                  {renderInline(item, `inline-${blockIndex}-${itemIndex}`)}
                </li>
              ))}
            </ListTag>
          );
        }
        return (
          <p key={`block-${blockIndex}`}>
            {renderInline(block.text, `inline-${blockIndex}`)}
          </p>
        );
      })}
    </div>
  );
}
