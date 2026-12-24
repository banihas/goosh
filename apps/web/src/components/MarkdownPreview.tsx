import type { ReactNode } from 'react';
import {
  parseMarkdownBlocks,
  parseMarkdownInline,
  type MarkdownBlock,
  type MarkdownInline,
} from '../lib/markdown';

function renderInline(tokens: MarkdownInline[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (token.type) {
      case 'text':
        return token.value;
      case 'code':
        return (
          <code key={key} className="md-inline-code">
            {token.value}
          </code>
        );
      case 'strong':
        return <strong key={key}>{renderInline(token.children, key)}</strong>;
      case 'emphasis':
        return <em key={key}>{renderInline(token.children, key)}</em>;
      case 'strike':
        return <del key={key}>{renderInline(token.children, key)}</del>;
      case 'link':
        if (!token.href) {
          return (
            <span key={key} className="md-link-blocked">
              {renderInline(token.children, key)}
            </span>
          );
        }
        return (
          <a
            key={key}
            href={token.href}
            target={token.href.startsWith('http') ? '_blank' : undefined}
            rel={token.href.startsWith('http') ? 'noopener noreferrer' : undefined}
          >
            {renderInline(token.children, key)}
          </a>
        );
      case 'image':
        if (!token.src) {
          return (
            <span key={key} className="md-image-blocked">
              {token.alt}
            </span>
          );
        }
        return (
          <img
            key={key}
            src={token.src}
            alt={token.alt}
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        );
      case 'break':
        return <br key={key} />;
    }
  });
}

function inline(text: string, keyPrefix: string): ReactNode[] {
  return renderInline(parseMarkdownInline(text), keyPrefix);
}

function renderBlocks(blocks: MarkdownBlock[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (block.type) {
      case 'heading': {
        const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        return <Tag key={key}>{inline(block.text, key)}</Tag>;
      }
      case 'paragraph':
        return <p key={key}>{inline(block.text, key)}</p>;
      case 'code':
        return (
          <pre key={key} className="md-code-block" tabIndex={0}>
            <code className={block.language ? `language-${block.language}` : undefined}>
              {block.text}
            </code>
          </pre>
        );
      case 'blockquote':
        return (
          <blockquote key={key}>
            {renderBlocks(block.blocks, key)}
          </blockquote>
        );
      case 'list': {
        const items = block.items.map((item, itemIndex) => {
          const itemKey = `${key}-i${itemIndex}`;
          const content = inline(item.text, itemKey);
          if (item.checked !== undefined) {
            return (
              <li key={itemKey} className="md-task-item">
                <input
                  type="checkbox"
                  checked={item.checked}
                  readOnly
                  disabled
                  aria-label={item.checked ? 'Completed task' : 'Incomplete task'}
                />
                <span>{content}</span>
              </li>
            );
          }
          return <li key={itemKey}>{content}</li>;
        });
        return block.ordered ? (
          <ol key={key} start={block.start !== 1 ? block.start : undefined}>
            {items}
          </ol>
        ) : (
          <ul key={key}>{items}</ul>
        );
      }
      case 'table':
        return (
          <div key={key} className="md-table-wrap" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  {block.headers.map((header, column) => (
                    <th
                      key={`${key}-h${column}`}
                      style={block.align[column] ? { textAlign: block.align[column] ?? undefined } : undefined}
                    >
                      {inline(header, `${key}-h${column}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={`${key}-r${rowIndex}`}>
                    {row.map((cell, column) => (
                      <td
                        key={`${key}-r${rowIndex}-c${column}`}
                        style={
                          block.align[column]
                            ? { textAlign: block.align[column] ?? undefined }
                            : undefined
                        }
                      >
                        {inline(cell, `${key}-r${rowIndex}-c${column}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'hr':
        return <hr key={key} />;
    }
  });
}

export function MarkdownPreview({
  markdown,
  emptyLabel = 'Nothing to preview yet.',
}: {
  markdown: string;
  emptyLabel?: string;
}) {
  const blocks = parseMarkdownBlocks(markdown);
  if (blocks.length === 0) {
    return <p className="md-empty muted">{emptyLabel}</p>;
  }
  return (
    <div className="markdown-preview">
      {renderBlocks(blocks, 'md')}
    </div>
  );
}

export default MarkdownPreview;
