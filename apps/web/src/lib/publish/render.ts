import type {
  DocumentFormat,
  Figure,
  Paragraph,
  StoredChapter,
} from '../../types';
import {
  parseMarkdownBlocks,
  parseMarkdownInline,
  type MarkdownBlock,
  type MarkdownInline,
} from '../markdown';
import { fnv1a32 } from '../hash';
import { normalizeKnowledgeKey } from '../knowledge/normalize';
import { normalizeTag } from '../knowledge/tags';
import {
  resolveWikilink,
  type DocumentNameIndex,
} from '../knowledge/wikilinks';
import type { AssetRegistry } from './assets';
import type {
  SiteSearchChunk,
  StaticSiteWarning,
} from './types';
import {
  collapseWhitespace,
  compareCodePoints,
  escapeAttr,
  escapeHtml,
  relativeHref,
  sanitizeHref,
  slugifySegment,
} from './html';

export interface DocumentPageInfo {
  documentId: string;
  path: string;
  title: string;
  format: DocumentFormat;
  slug: string;
}

export interface TagPageInfo {
  name: string;
  normalized: string;
  path: string;
  count: number;
}

export interface AnchorInfo {
  /** Normalized heading text -> heading anchor id. */
  headingAnchors: Map<string, string>;
  /** Explicit block id (without ^) -> block anchor id. */
  blockAnchors: Map<string, string>;
}

export interface RenderContext {
  pagePath: string;
  documentTitle: string;
  documentKey: string;
  siteTitle: string;
  siteDescription: string;
  pagesByDocId: Map<string, DocumentPageInfo>;
  nameIndex: DocumentNameIndex;
  tagsByNormalized: Map<string, TagPageInfo>;
  anchorsByDocId: Map<string, AnchorInfo>;
  assets: AssetRegistry;
  warnings: StaticSiteWarning[];
  warningKeys: Set<string>;
  search?: SearchCollector;
}

export interface RenderState {
  mode: 'anchors' | 'render';
  slugger: AnchorSlugger;
  anchors?: AnchorInfo;
  ctx: RenderContext;
}

/** Deterministic, reference-free anchor slug generator (h-<slug>[-n]). */
export class AnchorSlugger {
  private readonly counts = new Map<string, number>();

  next(text: string): string {
    const base = slugifySegment(collapseWhitespace(text), 60) || 'section';
    const count = (this.counts.get(base) ?? 0) + 1;
    this.counts.set(base, count);
    return count === 1 ? base : `${base}-${count}`;
  }
}

/** Groups rendered text into small anchored chunks for client-side search. */
export class SearchCollector {
  private readonly chunks: SiteSearchChunk[] = [];
  private buffer = '';
  private bufferAnchor = '';
  private heading = '';

  addHeading(text: string): void {
    this.heading = collapseWhitespace(text);
  }

  addText(text: string, anchor: string): void {
    const clean = collapseWhitespace(text);
    if (!clean) return;
    if (!this.buffer) this.bufferAnchor = anchor;
    this.buffer = this.buffer ? `${this.buffer} ${clean}` : clean;
    if (this.buffer.length >= 900) this.flush();
  }

  private flush(): void {
    if (!this.buffer) return;
    this.chunks.push({
      a: this.bufferAnchor,
      h: this.heading,
      t: this.buffer.slice(0, 2000),
    });
    this.buffer = '';
    this.bufferAnchor = '';
  }

  finish(): SiteSearchChunk[] {
    this.flush();
    return this.chunks;
  }
}

const BLOCK_ID_SUFFIX = /\s+\^([A-Za-z0-9][A-Za-z0-9-]*)\s*$/;

function stripTrailingBlockId(text: string): { text: string; blockId?: string } {
  const match = text.match(BLOCK_ID_SUFFIX);
  if (!match) return { text: text.trimEnd() };
  return {
    text: text.slice(0, match.index).trimEnd(),
    blockId: match[1],
  };
}

function safeBlockSegment(blockId: string): string {
  return blockId.replace(/[^A-Za-z0-9_-]/g, '-');
}

function autoBlockAnchor(kind: string, text: string): string {
  return `p-b${fnv1a32(`${kind}:${text}`).toString(16).padStart(8, '0')}`;
}

function recordBlockAnchor(
  state: RenderState,
  blockId: string | undefined,
  anchor: string,
): void {
  if (!state.anchors || !blockId) return;
  state.anchors.blockAnchors.set(blockId, anchor);
}

function recordHeadingAnchor(
  state: RenderState,
  headingText: string,
  anchor: string,
): void {
  if (!state.anchors) return;
  const key = normalizeKnowledgeKey(headingText);
  if (key && !state.anchors.headingAnchors.has(key)) {
    state.anchors.headingAnchors.set(key, anchor);
  }
}

export function pushWarning(
  ctx: RenderContext,
  warning: StaticSiteWarning,
): void {
  const key = `${warning.code}|${warning.pagePath ?? ''}|${warning.itemTitle ?? ''}|${warning.message}`;
  if (ctx.warningKeys.has(key)) return;
  ctx.warningKeys.add(key);
  ctx.warnings.push(warning);
}

/** Plain-text projection of parsed inline Markdown (for headings/search). */
export function inlinePlainText(tokens: MarkdownInline[]): string {
  let text = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'code':
        text += token.value;
        break;
      case 'strong':
      case 'emphasis':
      case 'strike':
      case 'link':
        text += inlinePlainText(token.children);
        break;
      case 'wikilink':
        text += token.label ?? token.target;
        break;
      case 'image':
        text += token.alt;
        break;
      case 'break':
        text += ' ';
        break;
    }
  }
  return text;
}

const TAG_IN_TEXT = /(^|[\s(])#([\p{L}_][\p{L}\p{N}_\-/]*)/gu;

function renderTextToken(raw: string, ctx: RenderContext): string {
  const escaped = escapeHtml(raw);
  if (!escaped.includes('#')) return escaped;
  return escaped.replace(TAG_IN_TEXT, (whole, prefix: string, tag: string) => {
    const info = ctx.tagsByNormalized.get(normalizeTag(tag));
    if (!info) return whole;
    return `${prefix}<a class="tag-link" href="${escapeAttr(relativeHref(ctx.pagePath, info.path))}">#${escapeHtml(tag)}</a>`;
  });
}

function renderImageToken(
  token: Extract<MarkdownInline, { type: 'image' }>,
  ctx: RenderContext,
): string {
  const alt = token.alt || 'Image';
  if (!token.src) {
    pushWarning(ctx, {
      code: 'embedded-image-skipped',
      message: 'Skipped an embedded image that is not a safe local raster image.',
      pagePath: ctx.pagePath,
      itemTitle: ctx.documentTitle,
    });
    return `<span class="image-fallback">${escapeHtml(alt)}</span>`;
  }
  if (/^https?:/i.test(token.src)) {
    pushWarning(ctx, {
      code: 'remote-image-skipped',
      message: `Skipped a remote image${token.alt ? ` “${token.alt}”` : ''} so the export stays offline.`,
      pagePath: ctx.pagePath,
      itemTitle: ctx.documentTitle,
    });
    return `<span class="image-fallback">${escapeHtml(alt)}</span>`;
  }
  if (!token.src.startsWith('data:')) {
    return `<span class="image-fallback">${escapeHtml(alt)}</span>`;
  }
  const asset = ctx.assets.addDataUrl(token.src, {
    documentKey: ctx.documentKey,
    documentTitle: ctx.documentTitle,
    pagePath: ctx.pagePath,
    label: token.alt || 'embedded image',
  });
  if (!asset) {
    return `<span class="image-fallback">${escapeHtml(alt)}</span>`;
  }
  return `<img src="${escapeAttr(relativeHref(ctx.pagePath, asset.path))}" alt="${escapeAttr(token.alt)}" loading="lazy" decoding="async">`;
}

export function renderInline(tokens: MarkdownInline[], ctx: RenderContext): string {
  let html = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
        html += renderTextToken(token.value, ctx);
        break;
      case 'code':
        html += `<code>${escapeHtml(token.value)}</code>`;
        break;
      case 'strong':
        html += `<strong>${renderInline(token.children, ctx)}</strong>`;
        break;
      case 'emphasis':
        html += `<em>${renderInline(token.children, ctx)}</em>`;
        break;
      case 'strike':
        html += `<del>${renderInline(token.children, ctx)}</del>`;
        break;
      case 'link': {
        const label = renderInline(token.children, ctx);
        const safe = token.href ? sanitizeHref(token.href) : null;
        if (!safe) {
          html += label;
          break;
        }
        html += `<a href="${escapeAttr(safe.href)}"${safe.external ? ' rel="noopener noreferrer"' : ''}>${label || escapeHtml(safe.href)}</a>`;
        break;
      }
      case 'wikilink': {
        const resolution = resolveWikilink(
          {
            target: token.target,
            heading: token.heading,
            blockId: token.blockId,
            anchor: token.anchor,
          },
          ctx.nameIndex,
        );
        const target = resolution.documentId
          ? ctx.pagesByDocId.get(resolution.documentId)
          : undefined;
        if (!target) {
          html += escapeHtml(token.label ?? token.target);
          break;
        }
        let fragment = '';
        if (token.blockId) {
          fragment =
            ctx.anchorsByDocId.get(target.documentId)?.blockAnchors.get(token.blockId) ??
            '';
        } else if (token.heading) {
          fragment =
            ctx.anchorsByDocId
              .get(target.documentId)
              ?.headingAnchors.get(normalizeKnowledgeKey(token.heading)) ?? '';
        }
        const href =
          relativeHref(ctx.pagePath, target.path) + (fragment ? `#${fragment}` : '');
        html += `<a class="wikilink" href="${escapeAttr(href)}">${escapeHtml(token.label ?? token.target)}</a>`;
        break;
      }
      case 'image':
        html += renderImageToken(token, ctx);
        break;
      case 'break':
        html += '<br>';
        break;
    }
  }
  return html;
}

function renderMarkdownBlocks(blocks: MarkdownBlock[], state: RenderState): string {
  const { ctx } = state;
  let html = '';
  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const stripped = stripTrailingBlockId(block.text);
        const tokens = parseMarkdownInline(stripped.text);
        const plain = collapseWhitespace(inlinePlainText(tokens)) || collapseWhitespace(stripped.text);
        const anchor = `h-${state.slugger.next(plain || 'section')}`;
        recordHeadingAnchor(state, plain, anchor);
        const blockAnchor = stripped.blockId
          ? `p-${safeBlockSegment(stripped.blockId)}`
          : undefined;
        recordBlockAnchor(state, stripped.blockId, blockAnchor ?? anchor);
        if (state.mode === 'render') {
          const tag = `h${Math.min(6, block.level + 1)}`;
          const nested = blockAnchor
            ? `<span id="${escapeAttr(blockAnchor)}" class="anchor-target"></span>`
            : '';
          html += `<${tag} id="${escapeAttr(anchor)}">${nested}${renderInline(tokens, ctx)}</${tag}>\n`;
          ctx.search?.addHeading(plain);
          ctx.search?.addText(plain, anchor);
        }
        break;
      }
      case 'paragraph': {
        const stripped = stripTrailingBlockId(block.text);
        const anchor = stripped.blockId
          ? `p-${safeBlockSegment(stripped.blockId)}`
          : autoBlockAnchor('body', stripped.text);
        recordBlockAnchor(state, stripped.blockId, anchor);
        if (state.mode === 'render') {
          const tokens = parseMarkdownInline(stripped.text);
          html += `<p id="${escapeAttr(anchor)}">${renderInline(tokens, ctx)}</p>\n`;
          ctx.search?.addText(inlinePlainText(tokens) || stripped.text, anchor);
        }
        break;
      }
      case 'code': {
        const anchor = autoBlockAnchor('code', block.text);
        if (state.mode === 'render') {
          const language = block.language.replace(/[^A-Za-z0-9_+-]/g, '');
          const cls = language ? ` class="language-${language}"` : '';
          html += `<pre id="${escapeAttr(anchor)}"><code${cls}>${escapeHtml(block.text)}</code></pre>\n`;
          ctx.search?.addText(block.text, anchor);
        }
        break;
      }
      case 'blockquote': {
        if (state.mode === 'render') {
          html += `<blockquote>\n${renderMarkdownBlocks(block.blocks, state)}</blockquote>\n`;
        } else {
          renderMarkdownBlocks(block.blocks, state);
        }
        break;
      }
      case 'list': {
        let itemsHtml = '';
        for (const item of block.items) {
          const stripped = stripTrailingBlockId(item.text);
          const anchor = stripped.blockId
            ? `p-${safeBlockSegment(stripped.blockId)}`
            : autoBlockAnchor('list-item', stripped.text);
          recordBlockAnchor(state, stripped.blockId, anchor);
          if (state.mode === 'render') {
            const tokens = parseMarkdownInline(stripped.text);
            const task =
              item.checked !== undefined
                ? `<input type="checkbox" disabled${item.checked ? ' checked' : ''} aria-label="${item.checked ? 'Completed task' : 'Incomplete task'}">`
                : '';
            const cls = item.checked !== undefined ? ' class="task-item"' : '';
            itemsHtml += `<li id="${escapeAttr(anchor)}"${cls}>${task}${renderInline(tokens, ctx)}</li>\n`;
            ctx.search?.addText(inlinePlainText(tokens) || stripped.text, anchor);
          }
        }
        if (state.mode === 'render') {
          const tag = block.ordered ? 'ol' : 'ul';
          const start =
            block.ordered && Number.isFinite(block.start) && block.start !== 1
              ? ` start="${Math.max(0, Math.min(1_000_000, Math.trunc(block.start)))}"`
              : '';
          html += `<${tag}${start}>\n${itemsHtml}</${tag}>\n`;
        }
        break;
      }
      case 'table': {
        const anchor = autoBlockAnchor(
          'table',
          `${block.headers.join('|')}\n${block.rows.map((row) => row.join('|')).join('\n')}`,
        );
        if (state.mode === 'render') {
          const headerCells = block.headers
            .map((cell, index) => {
              const align = block.align[index];
              const cls =
                align === 'center'
                  ? ' class="align-center"'
                  : align === 'right'
                    ? ' class="align-right"'
                    : '';
              return `<th scope="col"${cls}>${renderInline(parseMarkdownInline(cell), ctx)}</th>`;
            })
            .join('');
          const rows = block.rows
            .map((row) => {
              const cells = row
                .map((cell, index) => {
                  const align = block.align[index];
                  const cls =
                    align === 'center'
                      ? ' class="align-center"'
                      : align === 'right'
                        ? ' class="align-right"'
                        : '';
                  return `<td${cls}>${renderInline(parseMarkdownInline(cell), ctx)}</td>`;
                })
                .join('');
              return `<tr>${cells}</tr>`;
            })
            .join('\n');
          html += `<div class="table-wrap"><table id="${escapeAttr(anchor)}"><thead><tr>${headerCells}</tr></thead><tbody>${rows}</tbody></table></div>\n`;
          ctx.search?.addText(
            [block.headers.join(' '), ...block.rows.map((row) => row.join(' '))].join(' '),
            anchor,
          );
        }
        break;
      }
      case 'hr':
        if (state.mode === 'render') html += '<hr>\n';
        break;
    }
  }
  return html;
}


export function renderMarkdownContent(markdown: string, state: RenderState): string {
  const blocks = parseMarkdownBlocks(markdown);
  return renderMarkdownBlocks(blocks, state);
}

function plainTextHtml(text: string): string {
  return escapeHtml(text).replace(/\n/g, '<br>');
}

function sortedChapters(chapters: StoredChapter[]): StoredChapter[] {
  return [...chapters].sort(
    (a, b) => a.orderIndex - b.orderIndex || compareCodePoints(a.id, b.id),
  );
}

function sortedParagraphs(paragraphs: Paragraph[]): Paragraph[] {
  return [...paragraphs].sort(
    (a, b) => a.orderIndex - b.orderIndex || compareCodePoints(a.id, b.id),
  );
}

function sortedFigures(figures: Figure[]): Figure[] {
  return [...figures].sort(
    (a, b) => a.orderIndex - b.orderIndex || compareCodePoints(a.id, b.id),
  );
}

function renderFigure(
  figure: Figure,
  figureIndex: number,
  state: RenderState,
): string {
  if (state.mode !== 'render') return '';
  const { ctx } = state;
  const anchor = `figure-${figureIndex}`;
  const caption = figure.caption.trim();
  const asset = figure.dataUrl
    ? ctx.assets.addDataUrl(figure.dataUrl, {
        documentKey: ctx.documentKey,
        documentTitle: ctx.documentTitle,
        pagePath: ctx.pagePath,
        label: caption || 'Figure',
      })
    : null;
  if (caption) ctx.search?.addText(caption, anchor);
  if (!asset) {
    if (!caption) return '';
    return `<figure id="${escapeAttr(anchor)}"><figcaption>${escapeHtml(caption)}</figcaption></figure>\n`;
  }
  const src = relativeHref(ctx.pagePath, asset.path);
  const alt = caption || 'Figure';
  return `<figure id="${escapeAttr(anchor)}"><img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" loading="lazy" decoding="async">${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>\n`;
}

export function renderStoredContent(
  chaptersInput: StoredChapter[],
  figuresInput: Figure[],
  state: RenderState,
): string {
  const { ctx } = state;
  const chapters = sortedChapters(chaptersInput);
  const figures = sortedFigures(figuresInput);
  const chapterIds = new Set(chapters.map((chapter) => chapter.id));
  const figuresByChapter = new Map<string, Figure[]>();
  const orphanFigures: Figure[] = [];
  for (const figure of figures) {
    if (chapterIds.has(figure.chapterId)) {
      const list = figuresByChapter.get(figure.chapterId);
      if (list) list.push(figure);
      else figuresByChapter.set(figure.chapterId, [figure]);
    } else {
      orphanFigures.push(figure);
    }
  }
  let html = '';
  let figureCounter = 1;

  for (const chapter of chapters) {
    const chapterTitle = collapseWhitespace(chapter.title) || 'Untitled section';
    const slug = state.slugger.next(chapterTitle);
    const headingAnchor = `h-${slug}`;
    recordHeadingAnchor(state, chapterTitle, headingAnchor);
    if (state.mode === 'render') {
      html += `<h2 id="${escapeAttr(headingAnchor)}">${escapeHtml(chapterTitle)}</h2>\n`;
      ctx.search?.addHeading(chapterTitle);
      ctx.search?.addText(chapterTitle, headingAnchor);
    }

    const chapterFigures = figuresByChapter.get(chapter.id) ?? [];
    const paragraphs = sortedParagraphs(chapter.paragraphs);
    const paragraphIds = new Set(paragraphs.map((paragraph) => paragraph.id));
    const beforeParagraph = new Map<string, Figure[]>();
    const atChapterEnd: Figure[] = [];
    for (const figure of chapterFigures) {
      if (figure.beforeParagraphId && paragraphIds.has(figure.beforeParagraphId)) {
        const list = beforeParagraph.get(figure.beforeParagraphId);
        if (list) list.push(figure);
        else beforeParagraph.set(figure.beforeParagraphId, [figure]);
      } else {
        atChapterEnd.push(figure);
      }
    }

    const emitFigures = (list: Figure[] | undefined): void => {
      if (!list || state.mode !== 'render') return;
      for (const figure of list) {
        html += renderFigure(figure, figureCounter, state);
        figureCounter += 1;
      }
    };

    let index = 0;
    while (index < paragraphs.length) {
      const paragraph = paragraphs[index];
      if (paragraph.kind === 'listItem') {
        const group: Paragraph[] = [];
        while (index < paragraphs.length && paragraphs[index].kind === 'listItem') {
          group.push(paragraphs[index]);
          index += 1;
        }
        for (const item of group) emitFigures(beforeParagraph.get(item.id));
        if (state.mode === 'render') {
          let items = '';
          for (const item of group) {
            const blockId = item.blockId;
            const anchor = blockId
              ? `p-${safeBlockSegment(blockId)}`
              : autoBlockAnchor('listItem', item.text);
            recordBlockAnchor(state, blockId, anchor);
            if (item.text.trim()) {
              items += `<li id="${escapeAttr(anchor)}">${plainTextHtml(item.text)}</li>\n`;
              ctx.search?.addText(item.text, anchor);
            }
          }
          if (items) html += `<ul>\n${items}</ul>\n`;
        } else {
          for (const item of group) {
            const anchor = item.blockId
              ? `p-${safeBlockSegment(item.blockId)}`
              : autoBlockAnchor('listItem', item.text);
            recordBlockAnchor(state, item.blockId, anchor);
          }
        }
        continue;
      }
      emitFigures(beforeParagraph.get(paragraph.id));
      index += 1;

      const text = paragraph.text;
      const trimmed = text.trim();
      if (!trimmed && paragraph.kind !== 'pagePlaceholder') continue;

      if (paragraph.kind === 'heading') {
        const plain = collapseWhitespace(trimmed);
        const blockIdAnchor = paragraph.blockId
          ? `p-${safeBlockSegment(paragraph.blockId)}`
          : undefined;
        const anchor = `h-${state.slugger.next(plain || 'section')}`;
        recordHeadingAnchor(state, plain, anchor);
        recordBlockAnchor(state, paragraph.blockId, blockIdAnchor ?? anchor);
        if (state.mode === 'render') {
          const nested = blockIdAnchor
            ? `<span id="${escapeAttr(blockIdAnchor)}" class="anchor-target"></span>`
            : '';
          html += `<h3 id="${escapeAttr(anchor)}">${nested}${escapeHtml(trimmed)}</h3>\n`;
          ctx.search?.addHeading(plain);
          ctx.search?.addText(plain, anchor);
        }
        continue;
      }

      const anchor = paragraph.blockId
        ? `p-${safeBlockSegment(paragraph.blockId)}`
        : autoBlockAnchor(paragraph.kind, text);
      recordBlockAnchor(state, paragraph.blockId, anchor);
      if (state.mode !== 'render') continue;

      switch (paragraph.kind) {
        case 'quote':
          html += `<blockquote><p id="${escapeAttr(anchor)}">${plainTextHtml(trimmed)}</p></blockquote>\n`;
          break;
        case 'code':
          html += `<pre id="${escapeAttr(anchor)}"><code>${escapeHtml(text)}</code></pre>\n`;
          break;
        case 'pagePlaceholder':
          html += `<p id="${escapeAttr(anchor)}" class="placeholder">${plainTextHtml(trimmed)}</p>\n`;
          break;
        default:
          html += `<p id="${escapeAttr(anchor)}">${plainTextHtml(trimmed)}</p>\n`;
          break;
      }
      ctx.search?.addText(trimmed, anchor);
    }

    if (atChapterEnd.length > 0) {
      emitFigures(atChapterEnd);
    }
  }

  if (orphanFigures.length > 0) {
    for (const figure of orphanFigures) {
      if (state.mode === 'render') {
        html += renderFigure(figure, figureCounter, state);
        figureCounter += 1;
      }
    }
  }

  return html;
}
