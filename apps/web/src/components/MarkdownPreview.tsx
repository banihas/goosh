import type { ReactNode } from 'react';
import type { Document } from '../types';
import {
  parseMarkdownBlocks,
  parseMarkdownInline,
  type MarkdownBlock,
  type MarkdownInline,
} from '../lib/markdown';
import { deriveNoteChapterLayout, stripTrailingBlockId } from '../lib/notes';
import {
  buildDocumentNameIndex,
  resolveWikilink,
  resolveWikilinkAnchorInMarkdown,
  type DocumentNameIndex,
  type WikilinkResolution,
} from '../lib/knowledge/wikilinks';
import { deriveSharedNoteBlocks } from '../lib/collab/blocks';

export interface WikilinkTokenInfo {
  target: string;
  label?: string;
  heading?: string;
  blockId?: string;
  anchor?: string;
}

export interface WikilinkOpenEvent {
  token: WikilinkTokenInfo;
  resolution: WikilinkResolution;
  anchorFound: boolean;
}

interface RenderContext {
  documents: Document[];
  documentsById: Map<string, Document>;
  nameIndex: DocumentNameIndex;
  anchors: Map<string, string[]>;
  sharedMode?: boolean;
  disableImages?: boolean;
  onCreateWikilink?: (
    target: string,
    token: { label?: string; anchor?: string },
  ) => void;
  onOpenWikilink?: (event: WikilinkOpenEvent) => void;
}

function normalizeBlockText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function buildAnchorMap(
  markdown: string,
  sharedMode = false,
): Map<string, string[]> {
  const anchors = new Map<string, string[]>();
  const add = (kind: string, text: string, blockId: string) => {
    const key = `${kind}\u0000${normalizeBlockText(text)}`;
    const queue = anchors.get(key);
    if (queue) queue.push(blockId);
    else anchors.set(key, [blockId]);
  };
  if (sharedMode) {
    for (const block of deriveSharedNoteBlocks(markdown)) {
      add(block.kind, block.text, block.blockId);
    }
    return anchors;
  }
  const layout = deriveNoteChapterLayout('preview', markdown, 'Note');
  for (const block of layout.blocks) add(block.kind, block.text, block.blockId);
  return anchors;
}

function takeAnchor(
  ctx: RenderContext,
  kind: string,
  text: string,
): string | undefined {
  const key = `${kind}\u0000${normalizeBlockText(text)}`;
  const queue = ctx.anchors.get(key);
  if (!queue || queue.length === 0) return undefined;
  return queue.shift();
}

function plainTextFromBlocks(blocks: MarkdownBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'heading':
        case 'paragraph':
          return block.text;
        case 'code':
          return block.text;
        case 'blockquote':
          return plainTextFromBlocks(block.blocks);
        case 'list':
          return block.items.map((item) => item.text).join('\n');
        case 'table':
          return [block.headers.join(' '), ...block.rows.map((row) => row.join(' '))].join('\n');
        case 'hr':
          return '';
      }
    })
    .filter(Boolean)
    .join('\n');
}

function wikilinkHref(
  token: WikilinkTokenInfo,
  resolution: WikilinkResolution,
  ctx: RenderContext,
): string {
  if (!resolution.documentId) return '#';
  const target = ctx.documentsById.get(resolution.documentId);
  const params = new URLSearchParams();
  if (token.heading) params.set('heading', token.heading);
  if (token.blockId) params.set('block', token.blockId);
  const query = params.toString();
  const base =
    target?.format === 'markdown'
      ? `/note/${encodeURIComponent(resolution.documentId)}`
      : `/reader/${encodeURIComponent(resolution.documentId)}`;
  return query ? `${base}?${query}` : base;
}

function anchorExists(
  token: WikilinkTokenInfo,
  target: Document | undefined,
): boolean {
  if (!token.heading && !token.blockId) return true;
  if (!target) return false;
  if (target.format !== 'markdown') return true;
  // Library state is metadata-only; without the target body we cannot verify
  // the anchor, so avoid a false "missing anchor" warning.
  if (target.content === undefined) return true;
  return resolveWikilinkAnchorInMarkdown(
    target.content ?? '',
    { heading: token.heading, blockId: token.blockId },
    target.id,
  ).found;
}

function renderInline(
  tokens: MarkdownInline[],
  keyPrefix: string,
  ctx: RenderContext,
): ReactNode[] {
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
        return <strong key={key}>{renderInline(token.children, key, ctx)}</strong>;
      case 'emphasis':
        return <em key={key}>{renderInline(token.children, key, ctx)}</em>;
      case 'strike':
        return <del key={key}>{renderInline(token.children, key, ctx)}</del>;
      case 'link':
        if (!token.href) {
          return (
            <span key={key} className="md-link-blocked">
              {renderInline(token.children, key, ctx)}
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
            {renderInline(token.children, key, ctx)}
          </a>
        );
      case 'wikilink': {
        const info: WikilinkTokenInfo = {
          target: token.target,
          ...(token.label ? { label: token.label } : {}),
          ...(token.heading ? { heading: token.heading } : {}),
          ...(token.blockId ? { blockId: token.blockId } : {}),
          ...(token.anchor ? { anchor: token.anchor } : {}),
        };
        const resolution = resolveWikilink(info, ctx.nameIndex);
        const targetDoc = resolution.documentId
          ? ctx.documentsById.get(resolution.documentId)
          : undefined;
        const anchorFound = anchorExists(info, targetDoc);
        const display =
          token.label ??
          (token.anchor ? `${token.target}#${token.anchor}` : token.target);
        if (resolution.status === 'unresolved') {
          return (
            <span
              key={key}
              className="md-wikilink md-wikilink-unresolved"
              data-wikilink-status="unresolved"
            >
              <span className="md-wikilink-label">{display}</span>
              {ctx.onCreateWikilink ? (
                <button
                  type="button"
                  className="md-wikilink-create"
                  aria-label={`Create note ${token.target}`}
                  onClick={() =>
                    ctx.onCreateWikilink?.(token.target, {
                      ...(token.label ? { label: token.label } : {}),
                      ...(token.anchor ? { anchor: token.anchor } : {}),
                    })
                  }
                >
                  Create note
                </button>
              ) : null}
            </span>
          );
        }
        const className = [
          'md-wikilink',
          resolution.ambiguous ? 'md-wikilink-ambiguous' : '',
          !anchorFound ? 'md-wikilink-missing-anchor' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const candidateTitles = resolution.candidates
          .map((id) => ctx.documentsById.get(id)?.title)
          .filter((title): title is string => Boolean(title));
        const title = resolution.ambiguous
          ? `Matches ${resolution.candidates.length} notes (${candidateTitles.join(', ')}); opening ${targetDoc?.title ?? resolution.documentId}`
          : !anchorFound
            ? `Anchor not found in ${targetDoc?.title ?? token.target}`
            : token.anchor
              ? `${token.target}#${token.anchor}`
              : undefined;
        return (
          <a
            key={key}
            href={wikilinkHref(info, resolution, ctx)}
            className={className}
            data-wikilink-status={resolution.status}
            data-wikilink-ambiguous={resolution.ambiguous ? 'true' : undefined}
            data-wikilink-anchor={anchorFound ? undefined : 'missing'}
            title={title}
            onClick={(event) => {
              if (!ctx.onOpenWikilink) return;
              event.preventDefault();
              ctx.onOpenWikilink({ token: info, resolution, anchorFound });
            }}
          >
            {display}
            {resolution.ambiguous ? (
              <span className="md-wikilink-flag" aria-hidden="true">
                {' '}
                ambiguous
              </span>
            ) : null}
            {!anchorFound ? (
              <span className="md-wikilink-flag" aria-hidden="true">
                {' '}
                missing anchor
              </span>
            ) : null}
          </a>
        );
      }
      case 'image':
        if (ctx.disableImages) {
          return (
            <span
              key={key}
              className="md-image-blocked md-image-placeholder"
              data-image-placeholder="true"
            >
              {token.alt ? `[image: ${token.alt}]` : '[image]'}
            </span>
          );
        }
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
            title={token.title}
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        );
      case 'break':
        return <br key={key} />;
    }
  });
}

function inline(text: string, keyPrefix: string, ctx: RenderContext): ReactNode[] {
  return renderInline(parseMarkdownInline(text), keyPrefix, ctx);
}

function renderBlocks(
  blocks: MarkdownBlock[],
  keyPrefix: string,
  ctx: RenderContext,
): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (block.type) {
      case 'heading': {
        const { text, blockId: explicitId } = stripTrailingBlockId(block.text);
        const blockId =
          explicitId ??
          (ctx.sharedMode ? takeAnchor(ctx, 'heading', text) : undefined);
        const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        return (
          <Tag key={key} data-block-id={blockId}>
            {inline(text, key, ctx)}
          </Tag>
        );
      }
      case 'paragraph': {
        const { text, blockId: explicitId } = stripTrailingBlockId(block.text);
        const blockId = explicitId ?? takeAnchor(ctx, 'body', text);
        return (
          <p key={key} data-block-id={blockId} tabIndex={blockId ? -1 : undefined}>
            {inline(text, key, ctx)}
          </p>
        );
      }
      case 'code': {
        const blockId = ctx.sharedMode
          ? takeAnchor(ctx, 'code', block.text)
          : undefined;
        return (
          <pre
            key={key}
            className="md-code-block"
            data-block-id={blockId}
            tabIndex={0}
          >
            <code className={block.language ? `language-${block.language}` : undefined}>
              {block.text}
            </code>
          </pre>
        );
      }
      case 'blockquote': {
        const rawText = plainTextFromBlocks(block.blocks);
        const { text, blockId: explicitId } = stripTrailingBlockId(rawText);
        const blockId = explicitId ?? takeAnchor(ctx, 'quote', text);
        return (
          <blockquote
            key={key}
            data-block-id={blockId}
            tabIndex={blockId ? -1 : undefined}
          >
            {renderBlocks(block.blocks, key, ctx)}
          </blockquote>
        );
      }
      case 'list': {
        const items = block.items.map((item, itemIndex) => {
          const itemKey = `${key}-i${itemIndex}`;
          const { text, blockId: explicitId } = stripTrailingBlockId(item.text);
          const blockId = explicitId ?? takeAnchor(ctx, 'listItem', text);
          const content = inline(text, itemKey, ctx);
          if (item.checked !== undefined) {
            return (
              <li
                key={itemKey}
                className="md-task-item"
                data-block-id={blockId}
                tabIndex={blockId ? -1 : undefined}
              >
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
          return (
            <li
              key={itemKey}
              data-block-id={blockId}
              tabIndex={blockId ? -1 : undefined}
            >
              {content}
            </li>
          );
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
                      {inline(header, `${key}-h${column}`, ctx)}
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
                        {inline(cell, `${key}-r${rowIndex}-c${column}`, ctx)}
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
  documents = [],
  onCreateWikilink,
  onOpenWikilink,
  sharedBlockIds = false,
  disableImages = false,
}: {
  markdown: string;
  emptyLabel?: string;
  documents?: Document[];
  onCreateWikilink?: (
    target: string,
    token: { label?: string; anchor?: string },
  ) => void;
  onOpenWikilink?: (event: WikilinkOpenEvent) => void;
  /** Use deterministic shared-note anchors for every block (comments). */
  sharedBlockIds?: boolean;
  /** Render remote images as inert alt-text placeholders (never fetches). */
  disableImages?: boolean;
}) {
  const blocks = parseMarkdownBlocks(markdown);
  if (blocks.length === 0) {
    return <p className="md-empty muted">{emptyLabel}</p>;
  }
  const liveDocuments = documents.filter((document) => (document.deletedAt ?? null) === null);
  const ctx: RenderContext = {
    documents: liveDocuments,
    documentsById: new Map(liveDocuments.map((document) => [document.id, document])),
    nameIndex: buildDocumentNameIndex(liveDocuments),
    anchors: buildAnchorMap(markdown, sharedBlockIds),
    sharedMode: sharedBlockIds,
    disableImages,
    onCreateWikilink,
    onOpenWikilink,
  };
  return (
    <div className="markdown-preview">
      {renderBlocks(blocks, 'md', ctx)}
    </div>
  );
}

export default MarkdownPreview;
